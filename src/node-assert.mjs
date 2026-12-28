// node:assert (see docs/language/host-apis.md#node-js-assert-nodeassert), written as plain
// TypeScript before the program is lowered: each assertion as a test that throws an Error named
// AssertionError with Node.js's message (src/node-assert-runtime.ts has Node.js's diffs).
// Comparisons go through node:util's isDeepStrictEqual and inspect (src/node-util.mjs).
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { moduleImports } from './node-modules-rewrite.mjs';

const K = ts.SyntaxKind;
const MODULES = new Set(['node:assert', 'assert', 'node:assert/strict', 'assert/strict']);
const METHODS = new Set(['ok', 'equal', 'notEqual', 'strictEqual', 'notStrictEqual', 'deepEqual', 'notDeepEqual', 'deepStrictEqual',
  'notDeepStrictEqual', 'fail', 'ifError', 'match', 'doesNotMatch', 'throws', 'rejects', 'doesNotThrow', 'doesNotReject']);
const RUNTIME = readFileSync(new URL('./node-assert-runtime.ts', import.meta.url), 'utf8').split(/^\/\/ @part (\w+)\n/mu);
const PARTS = new Map();
for (let i = 1; i < RUNTIME.length; i += 2) PARTS.set(RUNTIME[i], RUNTIME[i + 1].trimEnd());
const INSPECT = '{ compact: false, depth: 1000, maxArrayLength: null, sorted: true, breakLength: 128 }';
const BUILTIN_ERRORS = ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError'];

export function lowerAssert({ program, checker, files, file, fail, override, textOf, helper }) {
  const { statements, bindings } = moduleImports(file, checker, MODULES, fail);
  if (!statements.length) return;
  const strictModule = module => module.endsWith('/strict');
  // What a reference names: { namespace, strict } (the assert function and its methods) or
  // { method, strict }.
  const meaning = node => {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const binding = symbol && bindings.get(symbol);
      if (!binding) return undefined;
      if (binding.namespace || binding.name === 'default') return { namespace: true, strict: strictModule(binding.module) };
      if (binding.name === 'strict') return { namespace: true, strict: true };
      if (METHODS.has(binding.name)) return { method: binding.name, strict: strictModule(binding.module) };
      fail(binding.element ?? node, `node:assert's ${binding.name} is not supported`);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const base = meaning(node.expression);
      if (!base?.namespace) return undefined;
      const name = node.name.text;
      if (name === 'strict') return { namespace: true, strict: true };
      if (METHODS.has(name)) return { method: name, strict: base.strict };
      fail(node, `assert.${name} is not supported`);
    }
    return undefined;
  };
  for (const [symbol, binding] of bindings) {
    if (binding.name && binding.name !== 'default' && binding.name !== 'strict' && !METHODS.has(binding.name)) {
      fail(binding.element ?? symbol.declarations[0], `node:assert's ${binding.name} is not supported`);
    }
  }

  // Whether any code of the program can read the message of a thrown error.
  let observable;
  const messagesObservable = () => observable ??= [...files].some(other => {
    if (other.isDeclarationFile || program.isSourceFileDefaultLibrary(other)) return false;
    let found = false;
    (function look(node) {
      if (found) return;
      if (ts.isCatchClause(node) && node.variableDeclaration) found = true;
      else if (ts.isStringLiteralLike(node) && /^(?:uncaughtException|unhandledRejection|error)$/u.test(node.text)) found = true;
      else if (ts.isPropertyAccessExpression(node) && ['catch', 'allSettled', 'any'].includes(node.name.text)) found = true;
      else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'then' && node.arguments.length > 1) found = true;
      else ts.forEachChild(node, look);
    })(other);
    return found;
  });

  const need = name => {
    if (name === 'equalDiff') {
      need('colors');
      need('myers');
    }
    if (name === 'unequal') need('colors');
    helper(`__tsrAssert_${name}`, PARTS.get(name));
  };
  const error = () => need('error');
  const util = () => helper('__tsrAssertUtil', "import { inspect as __tsrInspect, isDeepStrictEqual as __tsrSameDeep } from 'node:util';");

  // ---- types ----

  const widened = node => {
    let type = checker.getTypeAtLocation(node);
    if (type.flags & ts.TypeFlags.Literal && !type.isUnion()) type = checker.getBaseTypeOfLiteralType(type);
    else if (type.flags & ts.TypeFlags.BooleanLiteral) type = checker.getBooleanType();
    return type;
  };
  const typeText = (type, at) => checker.typeToString(type, at, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
  const parts = type => type.isUnion() ? type.types : [type];
  const EMPTY = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void;
  const PRIMITIVE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
    | ts.TypeFlags.ESSymbolLike | EMPTY;
  const shape = (type, at) => {
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) fail(at, 'give the compared value a type');
    const all = parts(type);
    const objects = all.filter(part => !(part.flags & PRIMITIVE));
    if (objects.length && all.some(part => part.flags & PRIMITIVE && !(part.flags & EMPTY))) {
      fail(at, `comparing a value of type ${typeText(type, at)}, which may be an object or a primitive, is unsupported`);
    }
    return {
      object: objects.length > 0,
      nullable: all.some(part => part.flags & EMPTY),
      undefinedToo: all.some(part => part.flags & ts.TypeFlags.Undefined), nullToo: all.some(part => part.flags & ts.TypeFlags.Null),
      strings: all.every(part => part.flags & ts.TypeFlags.StringLike),
      someString: all.some(part => part.flags & ts.TypeFlags.StringLike),
      number: all.some(part => part.flags & ts.TypeFlags.NumberLike),
    };
  };
  const isError = type => {
    const symbol = type?.symbol;
    if (!symbol) return false;
    if (symbol.name === 'Error' || symbol.name.endsWith('Error')) return true;
    return (checker.getBaseTypes?.(type.target ?? type) ?? []).some(isError);
  };
  const stringType = type => parts(type).every(part => part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Undefined));
  const errorType = type => parts(type).every(part => isError(part));

  // The `message` argument: { kind: 'none' | 'string' | 'error', text, pure }.
  const messageOf = node => {
    if (!node) return { kind: 'none', text: 'undefined', pure: true };
    const type = checker.getTypeAtLocation(node);
    const pure = isPure(node);
    if (stringType(type)) return { kind: 'string', text: textOf(node), pure };
    if (errorType(type)) return { kind: 'error', text: textOf(node), pure };
    fail(node, 'an assertion message must be a string or an Error');
  };
  const isPure = node => {
    const bare = ts.skipParentheses(node);
    if (ts.isStringLiteralLike(bare) || ts.isNumericLiteral(bare) || ts.isIdentifier(bare)) return true;
    if (ts.isPropertyAccessExpression(bare)) return isPure(bare.expression);
    if (ts.isTemplateExpression(bare)) return bare.templateSpans.every(span => isPure(span.expression));
    if (ts.isBinaryExpression(bare) && bare.operatorToken.kind === K.PlusToken) return isPure(bare.left) && isPure(bare.right);
    return false;
  };

  // The source of a call as Node.js reads it from a TypeScript file: its types blanked.
  const sourceText = call => {
    const start = call.getStart(file);
    const chars = [...file.text.slice(start, call.end)];
    const blank = (from, to) => {
      for (let i = from; i < to; i++) if (!/\s/u.test(chars[i - start])) chars[i - start] = ' ';
    };
    (function look(node) {
      if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) blank(node.expression.end, node.end);
      if (ts.isNonNullExpression(node)) blank(node.expression.end, node.end);
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.typeArguments) {
        blank(node.typeArguments.pos - 1, node.typeArguments.end + 1);
      }
      if (ts.isParameter(node) && node.type) blank(node.name.end, node.type.end);
      ts.forEachChild(node, look);
    })(call);
    return chars.join('');
  };

  // ---- rewrite ----

  const specialized = new Map();
  const specialize = (key, make) => {
    let name = specialized.get(key);
    if (!name) {
      name = `__tsrAssert${specialized.size}`;
      specialized.set(key, name);
      helper(name, make(name));
    }
    return name;
  };

  const statementOf = call => {
    let at = call;
    while (ts.isParenthesizedExpression(at.parent) || ts.isAwaitExpression(at.parent)) at = at.parent;
    if (ts.isArrowFunction(at.parent) && at.parent.body === at) return at;
    return ts.isExpressionStatement(at.parent) ? at.parent : undefined;
  };

  (function visit(node) {
    if (ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const target = meaning(node);
      if (target && !ts.isImportSpecifier(node.parent) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
        fail(node, 'node:assert\'s functions must be called directly');
      }
    }
    if (!ts.isCallExpression(node)) return;
    const target = meaning(node.expression);
    if (!target) return;
    if (node.questionDotToken || node.arguments.some(ts.isSpreadElement)) fail(node, 'optional calls and spread arguments of assertions are unsupported');
    let method = target.namespace ? 'ok' : target.method;
    if (target.strict) {
      method = { equal: 'strictEqual', notEqual: 'notStrictEqual', deepEqual: 'deepStrictEqual', notDeepEqual: 'notDeepStrictEqual' }[method] ?? method;
    }
    call(node, method);
  })(file);

  function call(node, method) {
    const args = [...node.arguments];
    error();
    if (method === 'fail') {
      if (args.length > 1) fail(node, 'assert.fail with more than a message is deprecated and unsupported');
      const message = messageOf(args[0]);
      if (message.kind === 'error') {
        const name = specialize(`failError`, id => `function ${id}(error: Error): never {\n  throw error;\n}`);
        override(node, () => `${name}(${message.text})`);
      } else {
        const name = specialize('fail', id => `function ${id}(message: string | undefined): never {\n  throw __tsrAssertionError(message ?? 'Failed');\n}`);
        override(node, () => `${name}(${message.text})`);
      }
      return;
    }
    const awaited = ts.isAwaitExpression(node.parent);
    if (method === 'rejects' || method === 'doesNotReject') {
      if (!awaited) fail(node, `await assert.${method}(...): its promise is otherwise unused`);
    } else if (awaited) fail(node, `assert.${method} returns nothing to await`);
    // Checks written out as statements stand for a call that is a statement (or an arrow
    // function's whole body).
    const block = body => {
      const statement = statementOf(node);
      if (!statement) fail(node, `assert.${method} must be called as a statement`);
      override(statement, () => `{ ${body()} }`);
    };
    switch (method) {
      case 'ok': return okCall(node, args, block);
      case 'throws': case 'rejects': case 'doesNotThrow': case 'doesNotReject': return throwsCall(node, method, args, block);
      case 'ifError': {
        if (args.length !== 1) fail(node, 'assert.ifError takes a value');
        const type = checker.getTypeAtLocation(args[0]);
        const found = parts(type).filter(part => !(part.flags & EMPTY));
        if (!found.every(isError)) fail(args[0], 'assert.ifError of values other than Errors, null and undefined is unsupported');
        return block(() => found.length
          // Errors are truthy, and comparing one with null would make it a rejection reason.
          ? `const __tsrValue = ${textOf(args[0])}; if (__tsrValue) { throw __tsrAssertionError('ifError got unwanted exception: ' + (__tsrValue.message.length === 0 ? __tsrValue.name : __tsrValue.message)); }`
          : `void ${textOf(args[0])};`);
      }
      case 'match': case 'doesNotMatch': {
        if (args.length < 2 || args.length > 3) fail(node, `assert.${method} takes a string, a regular expression and a message`);
        util();
        const message = messageOf(args[2]);
        const not = method === 'doesNotMatch';
        const name = specialize(`${method}:${message.kind}`, id => `function ${id}(value: string, pattern: RegExp, message: ${message.kind === 'error' ? 'Error' : 'string | undefined'}): void {
  if (${not ? '' : '!'}pattern.test(value)) {
    ${message.kind === 'error' ? 'throw message;' : `throw __tsrAssertionError(message ?? \`The input ${not ? 'was expected to not' : 'did not'} match the regular expression \${String(pattern)}. Input:\\n\\n\${__tsrInspect(value)}\\n\`);`}
  }
}`);
        return override(node, () => `${name}(${textOf(args[0])}, ${textOf(args[1])}, ${message.text})`);
      }
      default: return compareCall(node, method, args);
    }
  }

  function okCall(node, args, block) {
    if (!args.length) {
      return block(() => "throw __tsrAssertionError('No value argument passed to `assert.ok()`');");
    }
    if (args.length > 2) fail(node, 'assert takes a value and a message');
    const message = messageOf(args[1]);
    let thrown;
    if (message.kind === 'error') thrown = () => `throw ${message.text};`;
    else if (message.kind === 'string') {
      const optional = parts(checker.getTypeAtLocation(args[1])).some(part => part.flags & ts.TypeFlags.Undefined);
      if (optional) fail(args[1], 'an assertion message must be a string or an Error, not possibly undefined');
      thrown = () => `throw __tsrAssertionError(${message.text});`;
    } else {
      let text = sourceText(node);
      if (text.includes('\n')) {
        if (messagesObservable()) fail(node, 'give this multi-line assertion a message: Node.js makes one from its source text, which the program can read');
        text = text.split('\n')[0];
      }
      thrown = () => `throw __tsrAssertionError(${JSON.stringify(`The expression evaluated to a falsy value:\n\n  ${text}\n`)});`;
    }
    const value = () => textOf(args[0]);
    if (message.pure) return block(() => `if (!(${value()})) { ${thrown()} }`);
    return block(() => `const __tsrValue = ${value()}; const __tsrMessage = ${message.text}; if (!__tsrValue) { ${thrown().replace(message.text, '__tsrMessage')} }`);
  }

  function compareCall(node, method, args) {
    if (args.length < 2 || args.length > 3) fail(node, `assert.${method} takes two values and a message`);
    const message = messageOf(args[2]);
    const [actualNode, expectedNode] = args;
    let actual = widened(actualNode);
    const expected = widened(expectedNode);
    if (!checker.isTypeAssignableTo(expected, actual)) {
      if (checker.isTypeAssignableTo(actual, expected)) actual = expected;
      else fail(node, `assert.${method} of ${typeText(widened(actualNode), node)} and ${typeText(expected, node)} is unsupported: compare values of one type`);
    }
    const left = shape(actual, actualNode);
    const text = typeText(actual, node);
    const deep = method === 'deepStrictEqual' || method === 'notDeepStrictEqual';
    if (method === 'deepEqual') fail(node, 'legacy assert.deepEqual is unsupported: use assert.deepStrictEqual');
    if (method === 'notDeepEqual') fail(node, 'legacy assert.notDeepEqual is unsupported: use assert.notDeepStrictEqual');
    const messageParam = message.kind === 'error' ? 'Error' : 'string | undefined';
    const key = `${method}:${text}:${message.kind}`;
    const present = name => [left.undefinedToo ? `${name} !== undefined` : '', left.nullToo ? `${name} !== null` : ''].filter(Boolean);
    const objects = left.object ? [...present('actual'), ...present('expected')].join(' && ') || 'true' : 'false';
    const strings = left.strings ? 'true' : left.someString ? "typeof actual === 'string' && typeof expected === 'string'" : 'false';
    const quoted = left.strings ? '2' : left.someString ? "(typeof actual === 'string' ? 1 : 0) + (typeof expected === 'string' ? 1 : 0)" : '0';
    const zeros = left.number && !left.object ? 'actual === 0 && expected === 0' : 'false';
    let body;
    if (method === 'equal' || method === 'notEqual') {
      if (left.object || left.undefinedToo && left.nullToo) fail(node, `legacy assert.${method} of ${text} is unsupported: use assert.strictEqual`);
      util();
      need('loose');
      const same = left.number && !left.strings ? '(actual === expected || Number.isNaN(actual) && Number.isNaN(expected))' : 'actual === expected';
      const failed = method === 'equal' ? `!${same.startsWith('(') ? same : `(${same})`}` : same;
      body = `if (${failed}) {
    ${message.kind === 'error' ? 'throw message;' : `throw __tsrAssertionError(message ?? __tsrLoose(__tsrInspect(actual, ${INSPECT}), __tsrInspect(expected, ${INSPECT}), '${method === 'equal' ? '==' : '!='}'));`}
  }`;
    } else {
      util();
      // Object.is: === but for NaN and the zeros.
      const identical = !left.number ? '(actual === expected)' : !left.nullable && !left.someString ? 'Object.is(actual, expected)'
        : "(typeof actual === 'number' && typeof expected === 'number' ? Object.is(actual, expected) : actual === expected)";
      const same = deep ? '__tsrSameDeep(actual, expected)' : identical;
      const negated = method === 'notStrictEqual' || method === 'notDeepStrictEqual';
      if (negated) {
        need('unequal');
        const operator = deep ? "'notDeepStrictEqual'" : left.object ? (left.nullable ? `${present('actual').join(' && ')} ? 'notStrictEqualObject' : 'notStrictEqual'` : "'notStrictEqualObject'") : "'notStrictEqual'";
        body = `if (${same}) {
    ${message.kind === 'error' ? 'throw message;' : `throw __tsrAssertionError(message ?? __tsrUnequal(__tsrInspect(actual, ${INSPECT}), ${operator}));`}
  }`;
      } else {
        need('equalDiff');
        body = `if (!${same}) {
    ${message.kind === 'error' ? 'throw message;' : `throw __tsrAssertionError(__tsrEqualDiff(__tsrInspect(actual, ${INSPECT}), __tsrInspect(expected, ${INSPECT}), message, '${method}', ${objects}, ${strings}, ${quoted}, ${zeros}));`}
  }`;
      }
    }
    const name = specialize(key, id => `function ${id}(actual: ${text}, expected: ${text}, message: ${messageParam}): void {
  ${body}
}`);
    override(node, () => `${name}(${textOf(actualNode)}, ${textOf(expectedNode)}, ${message.text})`);
  }

  // Whether everything the program throws or rejects a promise with is an Error: a `throw`
  // of another value is a rethrow of a caught one.
  function onlyErrorsThrown() {
    return [...files].every(other => {
      if (other.isDeclarationFile || program.isSourceFileDefaultLibrary(other)) return true;
      let only = true;
      const rejecters = new Set();
      const caught = node => {
        const declaration = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
        return !!declaration && ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent);
      };
      const error = node => !!node && errorType(checker.getTypeAtLocation(node));
      (function look(node) {
        if (ts.isThrowStatement(node) && !error(node.expression) && !caught(node.expression)) only = false;
        else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Promise') {
          const executor = node.arguments?.[0];
          if (executor && (!ts.isArrowFunction(executor) && !ts.isFunctionExpression(executor))) only = false;
          const reject = executor?.parameters?.[1]?.name;
          if (reject) rejecters.add(checker.getSymbolAtLocation(reject));
        } else if (ts.isIdentifier(node) && !ts.isParameter(node.parent) && rejecters.has(checker.getSymbolAtLocation(node))) {
          if (!(ts.isCallExpression(node.parent) && node.parent.expression === node && error(node.parent.arguments[0]))) only = false;
        } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'reject' && node.expression.getText(other) === 'Promise') {
          if (!(ts.isCallExpression(node.parent) && node.parent.expression === node && error(node.parent.arguments[0]))) only = false;
        }
        if (only) ts.forEachChild(node, look);
      })(other);
      return only;
    });
  }

  // The name of the class of a caught Error, as `error.constructor.name` gives it.
  function classNames() {
    const found = [];
    for (const other of files) {
      if (other.isDeclarationFile || program.isSourceFileDefaultLibrary(other)) continue;
      (function look(node) {
        if (ts.isClassDeclaration(node) && node.name && node.parent === other
            && errorType(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(node.name)))) {
          if (other !== file) fail(node, 'assert.throws with a class matcher and Error classes of other modules is unsupported without a message');
          let depth = 0;
          let at = checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(node.name));
          while (at) { depth++; at = checker.getBaseTypes(at)?.[0]; }
          found.push({ name: node.name.text, depth });
        }
        ts.forEachChild(node, look);
      })(other);
    }
    found.sort((a, b) => b.depth - a.depth);
    return [...found.map(item => item.name), ...BUILTIN_ERRORS];
  }

  // `assert.throws(fn, matcher?, message?)` and its relatives, inline.
  function throwsCall(node, method, args, block) {
    const rejecting = method === 'rejects' || method === 'doesNotReject';
    const negated = method === 'doesNotThrow' || method === 'doesNotReject';
    const [fn, second, third] = args;
    if (!fn || args.length > 3) fail(node, `assert.${method} takes a function${rejecting ? ' or a promise' : ''}, a matcher and a message`);
    let matcher = second;
    let messageNode = third;
    if (second && !third && parts(checker.getTypeAtLocation(second)).every(part => part.flags & ts.TypeFlags.StringLike)) {
      matcher = undefined;
      messageNode = second;
    }
    if (negated && matcher) fail(matcher, `assert.${method} with a matcher is unsupported`);
    const message = messageOf(messageNode);
    if (message.kind === 'error') fail(messageNode, `the message of assert.${method} must be a string`);
    if (!message.pure) fail(messageNode, `the message of assert.${method} must be a literal or a name`);
    const given = message.kind === 'string' ? message.text : undefined;
    // The body of the function, run where the call stands.
    const body = () => {
      const bare = ts.skipParentheses(fn);
      if ((ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) && !bare.parameters.length && !bare.asteriskToken) {
        let returns = false;
        (function look(inner) {
          if (ts.isReturnStatement(inner)) returns = true;
          else if (!ts.isFunctionLike(inner)) ts.forEachChild(inner, look);
        })(bare.body);
        const isAsync = bare.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword);
        if (!rejecting && !isAsync) {
          if (!ts.isBlock(bare.body)) return `${textOf(bare.body)};`;
          // Its statements, not a nested block: the emitter sees what follows a `throw`.
          if (!returns) return bare.body.statements.map(textOf).join(' ');
        }
      }
      const promise = rejecting && !checker.getTypeAtLocation(fn).getCallSignatures().length;
      return `${rejecting ? 'await ' : ''}${promise ? textOf(fn) : `(${textOf(fn)})()`};`;
    };
    const kind = rejecting ? 'rejection' : 'exception';
    let detail = '';
    let check = '';
    if (negated) {
      const unwanted = `Got unwanted ${kind}`;
      const suffix = given ? ` + ': ' + ${given}` : " + '.'";
      return block(() => `try { ${body()} } catch (__tsrError) { throw __tsrAssertionError(${JSON.stringify(unwanted)}${suffix} + '\\nActual message: "' + (__tsrError instanceof Error ? __tsrError.message : 'undefined') + '"'); }`);
    }
    if (matcher) {
      const bare = ts.skipParentheses(matcher);
      const type = checker.getTypeAtLocation(bare);
      if (ts.isIdentifier(bare) && type.getConstructSignatures().length) {
        const name = bare.text;
        detail = ` (${name})`;
        const instance = type.getConstructSignatures()[0].getReturnType();
        if (!errorType(instance)) fail(matcher, `assert.${method} takes Error classes, regular expressions and objects of name and message`);
        if (name === 'Error' && !onlyErrorsThrown()) fail(matcher, `assert.${method} with Error in a program that throws other values is unsupported`);
        let thrown;
        if (given) thrown = () => `throw __tsrAssertionError(${given});`;
        else {
          const names = classNames();
          const actual = names.reduceRight((rest, item) => `__tsrError instanceof ${item} ? '${item}' : ${rest}`, "'Error'");
          if (!onlyErrorsThrown()) fail(matcher, `give assert.${method} a message: the program throws values that are not Errors`);
          thrown = () => `if (__tsrError instanceof Error) { throw __tsrAssertionError('The error is expected to be an instance of "${name}". Received "' + (${actual}) + '"' + (__tsrError.message ? '\\n\\nError message:\\n\\n' + __tsrError.message : '')); }`;
        }
        check = () => `if (!(__tsrError instanceof ${name})) { ${thrown()} }`;
      } else if (type.symbol?.name === 'RegExp') {
        util();
        const pattern = () => textOf(bare);
        if (!isPure(bare) && !ts.isRegularExpressionLiteral(bare)) fail(matcher, 'name the regular expression of assert.throws in a variable or write it in the call');
        check = () => `const __tsrShown = String(__tsrError); if (!${pattern()}.test(__tsrShown)) { throw __tsrAssertionError(${given ?? `'The input did not match the regular expression ' + String(${pattern()}) + '. Input:\\n\\n' + __tsrInspect(__tsrShown) + '\\n'`}); }`;
      } else if (ts.isObjectLiteralExpression(bare)) {
        util();
        need('equalDiff');
        if (!onlyErrorsThrown()) fail(matcher, `assert.${method} with an object matcher in a program that throws values other than Errors is unsupported`);
        const keys = [];
        for (const prop of bare.properties) {
          const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
          if (!ts.isPropertyAssignment(prop) || (key !== 'name' && key !== 'message')) fail(prop, 'an object matcher may name name and message');
          const value = prop.initializer;
          const regex = checker.getTypeAtLocation(value).symbol?.name === 'RegExp';
          if (!regex && !parts(checker.getTypeAtLocation(value)).every(part => part.flags & ts.TypeFlags.StringLike)) fail(value, 'a matcher value must be a string or a regular expression');
          if (!isPure(value) && !ts.isRegularExpressionLiteral(value)) fail(value, 'name the matcher value in a variable or write it in the call');
          keys.push({ key, value, regex });
          if (key === 'name' && ts.isStringLiteralLike(value)) detail = ` (${value.text})`;
        }
        keys.sort((a, b) => a.key < b.key ? -1 : 1);
        if (!keys.length) fail(matcher, 'an empty matcher object is unsupported');
        check = () => {
          const mismatch = keys.map(({ key, value, regex }) => regex ? `!${textOf(value)}.test(__tsrError.${key})` : `__tsrError.${key} !== ${textOf(value)}`).join(' || ');
          const lines = side => keys.map(({ key, value, regex }) => {
            const own = `__tsrError.${key}`;
            // As in Node.js, a matching regular expression shows the value it matched.
            const shown = side === 'actual' ? `__tsrInspect(${own})` : !regex ? `__tsrInspect(${textOf(value)})`
              : `(${textOf(value)}.test(${own}) ? __tsrInspect(${own}) : String(${textOf(value)}))`;
            return `'  ${key}: ' + ${shown}`;
          }).join(" + ',\\n' + ");
          return `if (__tsrError instanceof Error && (${mismatch})) { throw __tsrAssertionError(__tsrEqualDiff('Comparison {\\n' + ${lines('actual')} + '\\n}', 'Comparison {\\n' + ${lines('expected')} + '\\n}', ${given ?? 'undefined'}, 'deepStrictEqual', true, false, 0, false)); }`;
        };
      } else {
        fail(matcher, `assert.${method} takes Error classes, regular expressions and objects of name and message (not validation functions)`);
      }
    }
    const missing = `Missing expected ${kind}${detail}`;
    const suffix = given ? ` + ': ' + ${given}` : " + '.'";
    return block(() => `let __tsrThrew = false; try { ${body()} } catch (${check ? '__tsrError' : ''}) { __tsrThrew = true; ${check ? check() : ''} } if (!__tsrThrew) { throw __tsrAssertionError(${JSON.stringify(missing)}${suffix}); }`
      .replace('catch () {', 'catch {'));
  }

  for (const statement of statements) override(statement, () => '');
}
