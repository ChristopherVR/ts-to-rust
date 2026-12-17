// Classes extending the built-in `Promise` (`class Tracked<T> extends Promise<T>`).
//
// Node.js constructs the subclass for every `then`, `catch` and `finally` on its objects (the
// species constructor, through NewPromiseCapability), and treats an object of it as a thenable
// wherever a promise is resolved with it: `await`, an async function's `return`,
// `Promise.resolve`, the combinators and a resolving function call its `then` in a
// NewPromiseResolveThenableJob, which constructs the subclass again. That takes two jobs more
// than for a built-in promise.
//
// The class is written as a class of its own around a compiled promise (`#tsr_p`), which the
// compiler's support for class thenables then treats as JavaScript treats the subclass:
//
// - `then(onfulfilled, onrejected)` constructs the class (with an executor, as
//   NewPromiseCapability does) and forwards both callbacks to the inner promise: `await`,
//   returns, resolving functions and combinators call it in a job, as Node.js does.
// - A call `p.then(f)`, `p.catch(r)` or `p.finally(f)` constructs the class first, then
//   registers the callbacks on the inner promise, and the constructed object takes the promise
//   that registration made (`__tsr_adopt`). So each callback runs in the job it runs in Node.js,
//   and a callback returning a thenable is adopted through its `then`. `finally` follows the
//   spec's thenFinally and catchFinally, which construct the class twice more per settlement.
// - `Tracked.resolve(v)` and `Tracked.reject(r)` construct the class and settle it.
// - `static get [Symbol.species]() { return Promise; }` makes `then`, `catch` and `finally`
//   make built-in promises, as in JavaScript.
//
// The constructor must pass its executor straight to `super(executor)`: the executor the class
// is constructed with for `then` then only records the resolving functions, which nothing else
// sees. What cannot be exact fails at conversion: an object of the class where a built-in
// `Promise` is expected (`instanceof Promise`, a `Promise<T>` parameter or variable), other
// static members of Promise, classes extending the class, and a constructor or field
// initializer that could see the object before it is a promise.
import ts from 'typescript';
import { emitNode, emitParts } from './source-edits.mjs';

const K = ts.SyntaxKind;
const INNER = '#tsr_p';
const NOOP = '() => {}';
const PROMISE_STATICS = new Set(['all', 'allSettled', 'any', 'race', 'withResolvers', 'try']);
const COMBINATORS = new Set(['any', 'race']);

export function hasPromiseSubclasses(text) {
  return /\bextends\s+Promise\b|\b__tsr_derive\b/u.test(text);
}

export function lowerPromiseSubclasses({ program, checker, files, fail, edits }) {
  const isLibrary = node => program.isSourceFileDefaultLibrary(node.getSourceFile());
  const libraryOnly = symbol => Boolean(symbol?.declarations?.length) && symbol.declarations.every(isLibrary);
  const aliased = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const extendsClause = node => node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
  const isPromise = expression => ts.isIdentifier(expression) && expression.text === 'Promise'
    && libraryOnly(checker.getSymbolAtLocation(expression));

  // ---- The classes.
  const classes = new Map();
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassLike(node)) {
        const heritage = extendsClause(node);
        if (heritage && isPromise(heritage.expression)) {
          if (!ts.isClassDeclaration(node) || !node.name || !ts.isSourceFile(node.parent)) {
            fail(heritage, 'a class extending Promise must be a named class declared at module level');
          }
          classes.set(checker.getSymbolAtLocation(node.name), { node, heritage, file });
        } else if (ts.isClassDeclaration(node) && node.name && node.members.some(member => ts.isMethodDeclaration(member)
            && member.name && ts.isIdentifier(member.name) && member.name.text === '__tsr_derive')) {
          // A class this rewrite wrote: TypeScript typed the results of then, catch and finally
          // as built-in promises, so a call on one of them is found once they have the class's type.
          classes.set(checker.getSymbolAtLocation(node.name), { node, file, written: true, speciesPromise: false,
            typeParameter: node.typeParameters[0].name.text, statics: new Set() });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!classes.size) return false;
  const classOfType = type => {
    if (!type) return undefined;
    const symbol = type.symbol ?? type.aliasSymbol;
    return symbol && classes.get(symbol);
  };
  const mentions = type => {
    if (classOfType(type)) return true;
    if (type.isUnion() || type.isIntersection()) return type.types.some(mentions);
    return false;
  };

  for (const info of classes.values()) {
    if (info.written) continue;
    const { node, heritage } = info;
    const name = node.name.text;
    const parameter = node.typeParameters?.length === 1 ? node.typeParameters[0] : undefined;
    const argument = heritage.typeArguments?.length === 1 ? heritage.typeArguments[0] : undefined;
    if (!node.typeParameters && argument) {
      // `class N extends Promise<number>`: then constructs N for whatever value its callbacks
      // return, so the class is written generic in its value, `N<__TSR_T = number>`, and `N`
      // still names the objects holding numbers.
      info.valueDefault = argument.getText(info.file);
    } else if (!parameter || parameter.default || !argument || !ts.isTypeReferenceNode(argument) || argument.typeArguments
        || !ts.isIdentifier(argument.typeName) || argument.typeName.text !== parameter.name.text) {
      fail(heritage, `${name} must be generic in its value, as class ${name}<T> extends Promise<T>, or name one value type, as class ${name} extends Promise<number>: its then constructs ${name} for the value its callbacks return`);
    }
    if (node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword || ts.isDecorator(modifier))) {
      fail(node.name, `an abstract or decorated class extending Promise is unsupported`);
    }
    info.typeParameter = info.valueDefault ? '__TSR_T' : parameter.name.text;
    info.statics = new Set();
    info.speciesPromise = false;
    for (const member of node.members) {
      const key = member.name && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name) ? member.name.text : undefined);
      const isStatic = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
      if (member.name && ts.isComputedPropertyName(member.name)) {
        const expression = member.name.expression;
        const species = ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
          && expression.expression.text === 'Symbol' && expression.name.text === 'species';
        if (species && isStatic && ts.isGetAccessorDeclaration(member)) {
          const statements = member.body?.statements ?? [];
          const returned = statements.length === 1 && ts.isReturnStatement(statements[0]) && statements[0].expression;
          if (returned && isPromise(returned)) {
            info.speciesPromise = true;
            info.species = member;
            continue;
          }
        }
        fail(member.name, `${name}: computed members other than static get [Symbol.species]() { return Promise; } are unsupported in a class extending Promise`);
      }
      if (key && (['then', 'catch', 'finally'].includes(key) && !isStatic || /^#?__tsr/u.test(key) || key === INNER)) {
        fail(member.name, `${name}: overriding ${key} of Promise is unsupported`);
      }
      if (key && isStatic && (['resolve', 'reject'].includes(key) || PROMISE_STATICS.has(key))) {
        fail(member.name, `${name}: redefining the static ${key} of Promise is unsupported`);
      }
      if (ts.isPropertyDeclaration(member) && !isStatic && member.initializer) {
        // A field initializer runs after super(executor), once the object is a promise.
        (function visit(child) {
          if (child.kind === K.ThisKeyword) fail(child, `${name}: a field initializer of a class extending Promise cannot use this`);
          if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) ts.forEachChild(child, visit);
        })(member.initializer);
        if (!ts.isIdentifier(member.name)) fail(member.name, `${name}: fields of a class extending Promise need plain names`);
      }
    }
    const ctor = node.members.find(ts.isConstructorDeclaration);
    if (ctor) {
      const [executor, ...others] = ctor.parameters;
      if (!executor || others.length || !ts.isIdentifier(executor.name) || executor.dotDotDotToken || executor.initializer
          || ts.getModifiers(executor)?.length) {
        fail(ctor, `${name}: the constructor of a class extending Promise must take its executor alone and pass it to super(executor)`);
      }
      const statements = ctor.body?.statements ?? [];
      const at = statements.findIndex(statement => ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
        && statement.expression.expression.kind === K.SuperKeyword);
      const call = at >= 0 && statements[at].expression;
      const executorSymbol = checker.getSymbolAtLocation(executor.name);
      if (!call || call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0])
          || checker.getSymbolAtLocation(call.arguments[0]) !== executorSymbol) {
        fail(ctor, `${name}: the constructor of a class extending Promise must pass its executor unchanged to super(executor) (its then constructs ${name} with an executor that records the resolving functions)`);
      }
      // The object the constructor makes for then is never settled through its executor: it
      // takes the promise then made instead, so the constructor must not let it escape.
      statements.forEach((statement, index) => (function visit(child) {
        if (ts.isIdentifier(child) && child !== executor.name && checker.getSymbolAtLocation(child) === executorSymbol
            && child !== call.arguments[0]) {
          fail(child, `${name}: the constructor may only pass its executor to super(executor)`);
        }
        if (child.kind === K.ThisKeyword) {
          if (index < at) fail(child, `${name}: this before super(executor)`);
          const parent = child.parent;
          if (!ts.isPropertyAccessExpression(parent) || parent.expression !== child || ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
            fail(child, `${name}: the constructor of a class extending Promise may only read and write fields of this (the objects then makes must not escape before they hold their promise)`);
          }
        }
        if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) ts.forEachChild(child, visit);
      })(statement));
      info.ctor = { ctor, executor: executor.name.text, at };
    }
  }

  // ---- Uses of the classes and their objects.
  const stableReceiver = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    if (ts.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
    // A field (no getter runs): reading it twice reads the same object.
    const symbol = checker.getSymbolAtLocation(node.name);
    return Boolean(symbol && symbol.flags & ts.SymbolFlags.Property && !(symbol.flags & ts.SymbolFlags.Accessor)
      && symbol.declarations?.every(decl => ts.isPropertyDeclaration(decl) || ts.isParameter(decl)))
      && stableReceiver(node.expression);
  };
  const thenable = type => Boolean(type && (checker.getPromisedTypeOfPromise?.(type) || type.getProperty?.('then')
    || (type.isUnion() && type.types.some(thenable))));
  const promisedText = (call, node) => {
    const type = checker.getTypeAtLocation(call);
    const value = ['Promise', 'PromiseLike'].includes(type.symbol?.name) && libraryOnly(type.symbol) ? checker.getTypeArguments(type)[0]
      : classOfType(type) ? checker.getTypeArguments(type)[0] : undefined;
    if (!value) fail(node, 'the value type of this promise is unknown');
    return checker.typeToString(value, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
  };
  // `C.all(values)` and the other combinators, called with `this` the class: what the array holds
  // decides how each value becomes an object of the class (PromiseResolve(C, value)): an object of
  // the class itself is used as it is ('own'); a built-in promise ('promises') or a value that is
  // no thenable ('values') is resolved into a new object. Their results are arrays (`V[]`).
  const combinatorCall = (call, info, key) => {
    const name = info.node.name.text;
    const argument = call.arguments[0];
    const type = checker.getTypeAtLocation(argument);
    if (!checker.isArrayType(type) && !checker.isTupleType(type)) fail(argument, `${name}.${key} takes an array`);
    const elements = checker.isTupleType(type) ? checker.getTypeArguments(type) : [checker.getTypeArguments(type)[0]];
    const parts = elements.flatMap(element => element.isUnion() ? element.types : [element]);
    const format = value => checker.typeToString(value, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
    const valueOf = (is, kind) => {
      if (!parts.length || !parts.every(is)) return undefined;
      const values = new Set(parts.map(part => format(checker.getTypeArguments(part)[0])));
      if (values.size !== 1) fail(argument, `${name}.${key} of ${kind} with different value types is unsupported`);
      return [...values][0];
    };
    const own = valueOf(part => classOfType(part) === info, `objects of ${name}`);
    if (own) return { kind: 'own', value: own };
    if (parts.some(mentions)) fail(argument, `${name}.${key} of an array mixing objects of ${name} with other values is unsupported`);
    const promises = valueOf(part => part.symbol?.name === 'Promise' && libraryOnly(part.symbol) && part.objectFlags & ts.ObjectFlags.Reference, 'promises');
    if (promises) return { kind: 'promises', value: promises };
    if (parts.some(thenable)) fail(argument, `${name}.${key} of an array mixing promises or thenables with other values is unsupported`);
    if (elements.length !== 1) fail(argument, `${name}.${key} of a tuple of values is unsupported (pass an array)`);
    return { kind: 'values', value: format(elements[0]) };
  };
  const helpers = [];
  const callRewrites = [];
  for (const file of files) {
    (function visit(node) {
      if (ts.isHeritageClause(node)) {
        // A class extending a class that extends Promise.
        const type = node.types[0] && checker.getTypeAtLocation(node.types[0].expression);
        const symbol = node.types[0] && aliased(checker.getSymbolAtLocation(node.types[0].expression));
        if (node.token === K.ExtendsKeyword && symbol && classes.has(symbol)) {
          fail(node, `extending ${symbol.name}, a class extending Promise, is unsupported`);
        }
        void type;
      }
      if (ts.isNewExpression(node)) {
        const symbol = aliased(checker.getSymbolAtLocation(node.expression));
        if (symbol && classes.has(symbol) && !ts.findAncestor(node, ts.isFunctionLike)) {
          fail(node, `an object of ${symbol.name}, a class extending Promise, made while the modules load is unsupported (make it in a function)`);
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && isPromise(node.right)
          && mentions(checker.getTypeAtLocation(node.left))) {
        fail(node, 'instanceof Promise of an object of a class extending Promise is unsupported: the object is not a compiled promise');
      }
      if (ts.isExpression(node) && !ts.isTypeNode(node) && classOfType(checker.getTypeAtLocation(node))) {
        // Where a built-in Promise is expected, an object of the class cannot go.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const contextual = !ts.isPropertyAccessExpression(outer.parent) && checker.getContextualType(outer);
        const parts = contextual ? (contextual.isUnion() ? contextual.types : [contextual]) : [];
        if (parts.some(part => part.symbol?.name === 'Promise' && libraryOnly(part.symbol))
            && !parts.some(part => classOfType(part))) {
          fail(node, `an object of ${classOfType(checker.getTypeAtLocation(node)).node.name.text}, a class extending Promise, cannot be given where a Promise is expected: it is not a compiled promise (type it as the class or as PromiseLike)`);
        }
      }
      if (ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name)) {
        const key = node.name.text;
        // Static members of Promise read through the class.
        const owner = aliased(checker.getSymbolAtLocation(node.expression));
        const info = owner && classes.get(owner);
        if (info && ts.isIdentifier(node.expression)) {
          if (PROMISE_STATICS.has(key) || ['resolve', 'reject'].includes(key)) {
            const call = node.parent;
            if (!['resolve', 'reject', 'all', 'allSettled'].includes(key) && !COMBINATORS.has(key) || !ts.isCallExpression(call) || call.expression !== node
                || call.arguments.length > 1 || call.arguments.some(ts.isSpreadElement) || COMBINATORS.has(key) && call.arguments.length !== 1) {
              fail(node, `${owner.name}.${key} is unsupported (only ${owner.name}.resolve(value), ${owner.name}.reject(reason) and ${owner.name}.any and race of an array are)`);
            }
            if (['all', 'allSettled'].includes(key)) {
              fail(node, `${owner.name}.${key} is unsupported: its result is an object of ${owner.name} holding an array, which the class's constructor cannot pass through its executor (use Promise.${key})`);
            }
            if (COMBINATORS.has(key) && !info.written) {
              // Before this rewrite TypeScript types the objects then, catch, finally, resolve and
              // reject make as built-in promises: the call is written once they have the class's type.
              if (info.speciesPromise) fail(node, `${owner.name}.${key} of a class whose species is Promise is unsupported`);
            } else if (COMBINATORS.has(key)) {
              const combinator = combinatorCall(call, info, key);
              const helper = `__tsr_${info.node.name.text}_${key}_${helpers.length}`;
              helpers.push({ file, text: combinatorText(info, key, combinator, helper) });
              callRewrites.push({ node: call, text: emit => `${helper}(${emit(call.arguments[0])})` });
            } else if (key === 'resolve' && call.arguments[0] && classOfType(checker.getTypeAtLocation(call.arguments[0])) === info) {
              // PromiseResolve returns an object of the class itself.
              callRewrites.push({ node: call, text: emit => emit(call.arguments[0]) });
            } else {
              const value = promisedText(call, node);
              info.statics.add(key);
              callRewrites.push({ node: call, text: emit => `__tsr_${info.node.name.text}_${key}<${value}>(${call.arguments.map(emit).join(', ')})` });
            }
          }
        }
        // then, catch and finally of an object of the class.
        const receiverType = checker.getTypeAtLocation(node.expression);
        const receiver = classOfType(receiverType);
        if (['then', 'catch', 'finally'].includes(key) && (receiver || mentions(receiverType))) {
          if (!receiver) fail(node, `${key} of a value that may be an object of a class extending Promise is unsupported (narrow it first)`);
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node) {
            fail(node, `${key} of an object of ${receiver.node.name.text} must be called`);
          }
          if (node.questionDotToken || call.questionDotToken) fail(node, `optional calls of ${key} are unsupported`);
          if (call.arguments.some(ts.isSpreadElement)) fail(call, `spread arguments to ${key} are unsupported`);
          callRewrites.push({ node: call, receiver, key, access: node });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  // ---- Rewrite.
  const rewritten = new Map(callRewrites.map(item => [item.node, item]));
  function rewrite(node) {
    const item = rewritten.get(node);
    if (!item) return undefined;
    if (item.text) return item.text(child => emitNode(child, rewrite));
    const { receiver, key, access } = item;
    const call = node;
    const target = access.expression;
    const recv = emitNode(target, rewrite);
    const args = call.arguments.map(argument => emitNode(argument, rewrite));
    const name = receiver.node.name.text;
    if (receiver.speciesPromise) {
      // The species is Promise: then, catch and finally make built-in promises.
      return `${recv}.__tsr_inner().${key}(${args.join(', ')})`;
    }
    const value = promisedText(call, access.name);
    if (!stableReceiver(target)) {
      if (key !== 'then' || args.length !== 1) {
        fail(access.name, `${key} of an object of ${name}, a class extending Promise, needs the object in a variable or field (const p = ...; p.${key}(...))`);
      }
      const callback = call.arguments[0];
      const signature = checker.getSignaturesOfType(checker.getTypeAtLocation(callback), ts.SignatureKind.Call)[0];
      if (!signature || thenable(signature.getReturnType())) {
        fail(callback, `a then callback returning a promise, on an object of ${name} not held by a variable or field, is unsupported (keep the object in a const first)`);
      }
      return `${recv}.__tsr_then<${value}>(${args[0]})`;
    }
    if (key === 'finally') {
      if (args.length !== 1) fail(call, 'finally takes one callback');
      const callback = call.arguments[0];
      const stripped = ts.isParenthesizedExpression(callback) ? callback.expression : callback;
      if (!ts.isArrowFunction(stripped) && !ts.isFunctionExpression(stripped) && !ts.isIdentifier(stripped)) {
        fail(callback, `the finally callback of an object of ${name} must be a function or a name`);
      }
      const signature = checker.getSignaturesOfType(checker.getTypeAtLocation(callback), ts.SignatureKind.Call)[0];
      if (!signature || thenable(signature.getReturnType())) {
        fail(callback, `a finally callback returning a promise, on an object of ${name}, is unsupported`);
      }
      // thenFinally and catchFinally: PromiseResolve(C, onFinally()) constructs the class, and its
      // then (constructing it again) returns the value, or throws the reason.
      const callbackText = `const onFinally = ${args[0]}; onFinally`;
      return `${recv}.__tsr_derive<${value}>().__tsr_adopt(${recv}.__tsr_inner().then(`
        + `(value) => { ${callbackText}(); return ${recv}.__tsr_resolved<boolean>().__tsr_then<${value}>(() => value); }, `
        + `(reason: unknown) => { ${callbackText}(); return ${recv}.__tsr_resolved<boolean>().__tsr_then<${value}>(() => { throw reason; }); }))`;
    }
    return `${recv}.__tsr_derive<${value}>().__tsr_adopt(${recv}.__tsr_inner().${key}(${args.join(', ')}))`;
  }

  for (const file of files) {
    const list = edits.get(file);
    // Calls outside the classes (the classes' own bodies are written whole below).
    const inside = node => [...classes.values()].some(info => !info.written && info.file === file && node.pos >= info.node.pos && node.end <= info.node.end);
    for (const item of callRewrites) {
      if (item.node.getSourceFile() !== file || inside(item.node)) continue;
      if (callRewrites.some(other => other !== item && other.node.getSourceFile() === file
        && other.node.pos <= item.node.pos && other.node.end >= item.node.end && other.node !== item.node && !inside(other.node))) continue;
      list.push({ start: item.node.getStart(file), end: item.node.end, text: rewrite(item.node) });
    }
  }
  let changed = callRewrites.length > 0;
  for (const { file, text } of helpers) {
    changed = true;
    edits.get(file).push({ start: file.end, end: file.end, text });
  }
  for (const info of classes.values()) {
    if (info.written) continue;
    changed = true;
    const { node, file } = info;
    // Each member written from the class's own keeps its position, for diagnostics.
    const parts = [...classText(info), { text: staticsText(info) }];
    edits.get(file).push({ start: node.getStart(file), end: node.end, text: parts.map(part => part.text).join(''), parts });
  }
  return changed;

  // `C.resolve(value)` and `C.reject(reason)`: NewPromiseCapability(C), then settle it. Module
  // functions, so the argument is evaluated before the class is constructed.
  function staticsText(info) {
    const name = info.node.name.text;
    const exported = info.node.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
    return [...info.statics].sort().map(key => key === 'resolve'
      ? `\n${exported}function __tsr_${name}_resolve<__TSR_U>(value: __TSR_U): ${name}<__TSR_U> {\n  const made = new ${name}<__TSR_U>(${NOOP});\n  return made.__tsr_adopt(new Promise<__TSR_U>(resolve => resolve(value)));\n}`
      : `\n${exported}function __tsr_${name}_reject<__TSR_U>(reason: unknown): ${name}<__TSR_U> {\n  const made = new ${name}<__TSR_U>(${NOOP});\n  return made.__tsr_adopt(new Promise<__TSR_U>((_, reject) => reject(reason)));\n}`).join('');
  }

  // `C.all(items)` and the other combinators with `this` the class C, as the spec runs them: the
  // capability is constructed first (NewPromiseCapability(C)); then for each item in order,
  // PromiseResolve(C, item) (an object of the class as it is, else a new object resolved with the
  // item, which for a promise takes a job to call its then) and its then, which constructs the
  // class again and registers on the object's promise, as the built-in combinator registers on
  // the same promises.
  function combinatorText(info, key, { kind, value }, helper) {
    const name = info.node.name.text;
    const result = { all: `${value}[]`, allSettled: `PromiseSettledResult<${value}>[]`, any: value, race: value }[key];
    const input = kind === 'own' ? `readonly ${name}<${value}>[]` : kind === 'promises' ? `readonly Promise<${value}>[]` : `readonly ${value}[]`;
    const each = {
      own: 'const derived = item.__tsr_derive<V>();\n    void derived;\n    inners.push(item.__tsr_inner());',
      promises: `const resolved = new ${name}<V>(${NOOP});\n    const wrapped = new Promise<V>(resolve => resolve(item));\n    const derived = new ${name}<V>(${NOOP});\n    void resolved;\n    void derived;\n    inners.push(wrapped);`,
      values: `const resolved = new ${name}<V>(${NOOP});\n    const derived = new ${name}<V>(${NOOP});\n    void resolved;\n    void derived;\n    inners.push(item);`,
    }[kind].replaceAll('<V>', `<${value}>`);
    return `\nfunction ${helper}(items: ${input}): ${name}<${result}> {\n  const made = new ${name}<${result}>(${NOOP});\n`
      + `  const inners: ${kind === 'values' ? value : `Promise<${value}>`}[] = [];\n  for (const item of items) {\n    ${each}\n  }\n`
      + `  return made.__tsr_adopt(Promise.${key}(inners));\n}\n`;
  }

  function classText(info) {
    const { node, file } = info;
    const name = node.name.text;
    const T = info.typeParameter;
    const executorType = `(resolve: (value: ${T}) => void, reject: (reason: unknown) => void) => void`;
    const modifiers = (node.modifiers ?? []).map(modifier => modifier.getText(file)).join(' ');
    const implemented = (node.heritageClauses ?? []).filter(clause => clause.token === K.ImplementsKeyword)
      .map(clause => emitNode(clause, rewrite)).join(' ');
    const members = [];
    const fieldInits = [];
    for (const member of node.members) {
      if (member === info.species) continue;
      if (ts.isConstructorDeclaration(member)) continue;
      const isStatic = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
      if (ts.isPropertyDeclaration(member) && !isStatic && member.initializer) {
        // Initialized after the promise is made, as after super(executor).
        const type = member.type ? member.type.getText(file)
          : checker.typeToString(checker.getTypeAtLocation(member.name), member, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
        const prefix = (member.modifiers ?? []).map(modifier => modifier.getText(file)).join(' ');
        const optional = member.questionToken ? '?' : member.exclamationToken ? '!' : '';
        members.push([{ text: `${prefix ? prefix + ' ' : ''}${member.name.text}${optional}: ${type};`, origin: member.getStart(file) }]);
        fieldInits.push(`this.${member.name.text} = ${emitNode(member.initializer, rewrite)};`);
        continue;
      }
      members.push(emitParts(member, child => child === member ? undefined : rewrite(child)));
    }
    const executorName = info.ctor?.executor ?? '__tsr_executor';
    const make = `this.${INNER} = new Promise<${T}>((resolve, reject) => { ${executorName}(value => resolve(value), reason => reject(reason)); });`;
    let ctorText;
    if (info.ctor) {
      const { ctor, executor, at } = info.ctor;
      const statements = ctor.body.statements.map(statement => emitNode(statement, rewrite));
      const before = statements.slice(0, at);
      const after = statements.slice(at + 1);
      ctorText = `constructor(${executor}: ${executorType}) {\n    ${[...before, make, ...fieldInits, ...after].join('\n    ')}\n  }`;
    } else {
      ctorText = `constructor(__tsr_executor: ${executorType}) {\n    ${[make, ...fieldInits].join('\n    ')}\n  }`;
    }
    const species = info.speciesPromise ? '' : `const made = new ${name}<${T}>(${NOOP}); void made;\n    `;
    // Generic members are compiled only where they are called.
    const generated = [
      `${INNER}: Promise<${T}>;`,
      ctorText,
      // await, async returns, resolving functions and combinators call this in a job.
      `then<__TSR_R1 = ${T}, __TSR_R2 = never>(onfulfilled?: ((value: ${T}) => __TSR_R1 | PromiseLike<__TSR_R1>) | null, onrejected?: ((reason: any) => __TSR_R2 | PromiseLike<__TSR_R2>) | null): PromiseLike<__TSR_R1 | __TSR_R2> {\n    ${species}return this.${INNER}.then(onfulfilled, onrejected);\n  }`,
      `get [Symbol.toStringTag](): string { return 'Promise'; }`,
      `__tsr_inner(): Promise<${T}> { return this.${INNER}; }`,
    ];
    if (!info.speciesPromise) {
      generated.push(
        // Typed as Promise's, for the calls the rewrite finds once results have the class's type.
        `catch<__TSR_R = never>(onrejected?: ((reason: any) => __TSR_R | PromiseLike<__TSR_R>) | null): Promise<${T} | __TSR_R> { return this.${INNER}.catch(onrejected); }`,
        `finally<__TSR_X = never>(onfinally?: (() => void) | null): Promise<${T}> { return this.${INNER}.finally(onfinally); }`,
        `__tsr_derive<__TSR_U>(): ${name}<__TSR_U> { return new ${name}<__TSR_U>(${NOOP}); }`,
        `__tsr_adopt(promise: Promise<${T}>): ${name}<${T}> { this.${INNER} = promise; return this; }`,
        `__tsr_then<__TSR_U>(onfulfilled: (value: ${T}) => __TSR_U): ${name}<__TSR_U> {\n    const next = new ${name}<__TSR_U>(${NOOP});\n    next.${INNER} = this.${INNER}.then(value => onfulfilled(value));\n    return next;\n  }`,
        // PromiseResolve(C, undefined) in thenFinally and catchFinally (its value, which only the
        // object's then sees, is never read).
        `__tsr_resolved<__TSR_X>(): ${name}<boolean> {\n    const made = new ${name}<boolean>(${NOOP});\n    made.${INNER} = Promise.resolve(true);\n    return made;\n  }`);
    }
    const parameters = info.valueDefault ? `__TSR_T = ${info.valueDefault}` : node.typeParameters[0].getText(file);
    const head = `${modifiers ? modifiers + ' ' : ''}class ${name}<${parameters}>${implemented ? ' ' + implemented : ''} {\n  ${generated.join('\n  ')}`;
    return [{ text: head }, ...members.flatMap(member => [{ text: '\n  ' }, ...member]), { text: '\n}' }];
  }
}
