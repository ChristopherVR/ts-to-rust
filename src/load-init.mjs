// Module code with load-time effects: `console.log`, the clock, `process.env`, `node:fs`, loops
// filling state, closures made by factories, errors thrown while loading. Compile-time evaluation
// (src/const-eval.mjs) cannot reproduce these, so such a program is lowered with its module code
// run by the compiled program instead: an `init()` function that runs the top-level code of every
// module once, in the order Node.js evaluates them, and assigns each module binding where its
// declaration stands. Every export runs it first (see docs/language/module-data.md).
import ts from 'typescript';
import { createUnchangedConstants } from './unchanged-constants.mjs';
import { createLoadEffects } from './load-effects.mjs';
import { madeFunctions } from './made-functions.mjs';

const K = ts.SyntaxKind;

/** The IR name of the function holding the load code (the emitter makes it run once). */
export const LOAD = '__tsr_load';
/** The IR function assigning the module binding `name` (the emitter provides it). */
export const loadSetter = name => '__tsr_set_' + name;
// The function running the code of module `number` when an import() loads it.
export const importRun = number => '__tsr_import_run_' + number;
// The parts of the load that are functions of their own (native/src/emitter/load.rs).
const PART = '__tsr_load_part';
// The IR nodes of a value from which its binding is set by a part.
const LARGE = 200;

// Scheduling globals compile-time evaluation models where Node.js fixes the order.
const SCHEDULING = new Set(['Promise', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval',
  'clearImmediate', 'queueMicrotask']);

// The globals compile-time evaluation has: ECMAScript's own (and the encoders). Code naming any
// other global (`console`, `process`, `fetch`, `URL`, timers) does something compiled module data
// cannot; `Promise` needs the event loop, and `WebAssembly` is not there.
// (A list, not a realm: the browser playground has no `node:vm`.)
const ECMASCRIPT = new Set(('AggregateError Array ArrayBuffer AsyncDisposableStack Atomics BigInt BigInt64Array BigUint64Array '
  + 'Boolean DataView Date DisposableStack Error EvalError FinalizationRegistry Float16Array Float32Array Float64Array Function '
  + 'Infinity Int16Array Int32Array Int8Array Intl Iterator JSON Map Math NaN Number Object Proxy RangeError ReferenceError '
  + 'Reflect RegExp Set SharedArrayBuffer String SuppressedError Symbol SyntaxError TextDecoder TextEncoder TypeError URIError '
  + 'Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet decodeURI decodeURIComponent encodeURI '
  + 'encodeURIComponent escape eval globalThis isFinite isNaN parseFloat parseInt undefined unescape').split(' '));

// Whether `node` reads the clock or a random number: the values of compile time would differ.
function ambientCall(node, isGlobal) {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && isGlobal(node.expression)) {
    const owner = node.expression.text;
    return owner === 'Math' && node.name.text === 'random' || owner === 'Date' && node.name.text === 'now';
  }
  if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression)
      && node.expression.text === 'Date' && isGlobal(node.expression)) {
    return ts.isCallExpression(node) || !node.arguments?.length;
  }
  return false;
}

const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
const declares = statement => Boolean(statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword));

/**
 * Whether the entry module is the program itself rather than a library: it exports no value, so
 * running it is all there is to do, and its `import.meta.main` is true. A module with exports
 * is compiled to be imported (by Rust code), where `main` is false.
 */
export function scriptEntry(source, checker) {
  const symbol = checker.getSymbolAtLocation(source);
  return !symbol || !checker.getExportsOfModule(symbol).some(element =>
    (element.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(element) : element).flags & ts.SymbolFlags.Value);
}

/** The top-level code of `module` that runs when it loads: statements, initializers and static members. */
export function loadCode(module) {
  const code = [];
  for (const statement of module.statements) {
    if (declares(statement) || ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement)
        || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
        || ts.isExportDeclaration(statement) || ts.isModuleDeclaration(statement) || ts.isEmptyStatement(statement)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.initializer && !ts.isArrowFunction(declaration.initializer)
            && !ts.isFunctionExpression(declaration.initializer)) code.push(declaration.initializer);
      }
    } else if (ts.isClassDeclaration(statement)) {
      for (const member of statement.members) {
        if (ts.isPropertyDeclaration(member) && isStatic(member) && member.initializer) code.push(member.initializer);
        else if (ts.isClassStaticBlockDeclaration(member)) code.push(member.body);
      }
    } else if (ts.isExportAssignment(statement)) code.push(statement.expression);
    else if (!ts.isEnumDeclaration(statement)) code.push(statement);
  }
  return code;
}

/**
 * The first place where code that runs while the modules load does something compile-time
 * evaluation cannot reproduce: uses a host API, reads the clock or a random number, or throws
 * (`{ node, scheduling: false }`). Where it only starts asynchronous work, which compile-time
 * evaluation may still follow, `{ node, scheduling: true }`. `effects`: src/load-effects.mjs.
 * `all`: every module that code may run (`modules`: those whose own code to follow).
 * `errors: false`: an Error a module binding holds is no such effect (`init()` makes it).
 * `made` (src/made-functions.mjs), if given: a function the code only makes does nothing yet.
 */
export function findLoadEffect({ modules, all = modules, checker, effects, canonical, made, errors = true, only = modules.keys() }) {
  const isGlobal = identifier => {
    let symbol = checker.getSymbolAtLocation(identifier);
    if (ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier) {
      symbol = checker.getShorthandAssignmentValueSymbol(identifier.parent);
    }
    symbol = canonical(symbol);
    return Boolean(symbol?.declarations?.length) && symbol.declarations.every(declaration => {
      const file = declaration.getSourceFile();
      return !all.has(file) && file.isDeclarationFile;
    });
  };
  const namesValue = node => {
    const parent = node.parent;
    return !(ts.isPropertyAccessExpression(parent) && parent.name === node
      || ts.isPropertyAssignment(parent) && parent.name === node
      || ts.isBindingElement(parent) && parent.propertyName === node
      || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)
      || ts.isQualifiedName(parent) || ts.isLabeledStatement(parent)
      || ts.isBreakOrContinueStatement(parent)
      || (ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent)
        || ts.isSetAccessorDeclaration(parent)) && parent.name === node);
  };
  let found;
  let scheduled;
  const visit = node => {
    if (found) return;
    if (ts.isIdentifier(node)) {
      if (node.parent && namesValue(node) && node.text !== 'undefined' && isGlobal(node) && !ECMASCRIPT.has(node.text)) {
        // (Compile-time evaluation runs `process.nextTick` too; the rest of `process` it lacks.)
        const tick = node.text === 'process' && ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'nextTick';
        if (SCHEDULING.has(node.text) || tick) scheduled ??= node;
        else found = node;
      }
    } else if (ts.isAwaitExpression(node)) scheduled ??= node;
    // An Error a module binding holds (`const NOT_FOUND = new Error(...)`) is one object, which
    // compile-time module data cannot be.
    else if (errors && ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /^(?:Type|Range|Syntax|Reference|Eval|URI)?Error$/u.test(node.expression.text)
        && isGlobal(node.expression) && ts.isVariableDeclaration(node.parent) && ts.isSourceFile(node.parent.parent.parent.parent)) found = node;
    else if (ambientCall(node, isGlobal) || ts.isThrowStatement(node) && ts.isSourceFile(node.parent)) found = node;
  };
  const seen = new Set();
  for (let next = [...only].flatMap(loadCode); next.length; next = made?.called() ?? []) {
    for (const code of next) {
      const { asynchronous } = effects.reach(code, visit, made, seen);
      scheduled ??= asynchronous;
      if (found) return { node: found, scheduling: false };
    }
  }
  return scheduled && { node: scheduled, scheduling: true };
}

/**
 * The modules the program only takes types from (`import type { C }`), each after those it
 * imports: Node.js runs none of them, unless a caller that has a `C` loaded its module. Their code
 * can run in `init()` after the program's own where that cannot be told: it only computes data of
 * these modules. Undefined where it may do something else. `order`: the modules that run.
 */
export function findCallerModules({ modules, order, imports, loadedLater, checker, effects, canonical }) {
  const seen = new Set(order);
  const extra = [];
  const add = module => {
    if (seen.has(module)) return;
    seen.add(module);
    imports(module).forEach(add);
    extra.push(module);
  };
  [...modules.keys()].forEach(add);
  if (!extra.some(module => loadCode(module).length)) return [];
  // (`new Map([['sha1', verifier('sha1')]])`: a function the code only makes uses nothing yet.)
  if (extra.some(loadedLater) || findLoadEffect({ modules, checker, effects, canonical, only: extra,
    made: madeFunctions({ checker, modules, canonical }) })) return undefined;
  const own = new Set(extra);
  const made = madeFunctions({ checker, modules, canonical });
  const walked = new Set();
  for (let next = extra.flatMap(loadCode); next.length; next = made.called()) {
    for (const code of next) {
      for (const [declaration, kind] of effects.reach(code, undefined, made, walked).references) {
        // (The locals of a function are new each time it runs.)
        if (ts.isVariableDeclaration(declaration) && !ts.isSourceFile(declaration.parent.parent.parent)) continue;
        if (!own.has(declaration.getSourceFile()) && !['copy', 'read'].includes(kind)) return undefined;
      }
    }
  }
  return extra;
}

/**
 * A program with exports: Node.js runs what the module code left pending (a timer, an unawaited
 * promise, a callback of I/O) after the code importing it, which `init()` cannot do. The first
 * place where module code may leave such work, or undefined.
 */
export function findLoadLeftover({ modules, checker, canonical, effects }) {
  const thenable = type => Boolean(type.isUnion() ? type.types.some(thenable) : type.getProperty('then'));
  const promises = type => thenable(type) || checker.isArrayLikeType(type) && thenable(checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? type);
  // The expression whose value is `node`'s: through parentheses, assertions and choices.
  const outward = node => {
    for (;;) {
      const parent = node.parent;
      if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)
          || ts.isNonNullExpression(parent) || ts.isConditionalExpression(parent) && parent.condition !== node
          || ts.isBinaryExpression(parent) && parent.right === node && [K.QuestionQuestionToken, K.BarBarToken,
            K.AmpersandAmpersandToken].includes(parent.operatorToken.kind)) node = parent;
      else return node;
    }
  };
  // Whether the function around `node` hands a promise it returns on to its caller.
  const returnsPromise = node => {
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const signature = fn && checker.getSignatureFromDeclaration(fn);
    // A callback's caller sees what the parameter it is passed to says it returns.
    const expected = fn && ts.isExpression(fn) ? checker.getContextualType(fn)?.getCallSignatures() ?? [] : [];
    return Boolean(signature && thenable(signature.getReturnType())
      && expected.every(contextual => thenable(contextual.getReturnType())
        || contextual.getReturnType().flags & ts.TypeFlags.TypeParameter));
  };
  const chains = call => ts.isPropertyAccessExpression(call.expression) && ['then', 'catch', 'finally'].includes(call.expression.name.text);
  const combinator = (call, names) => ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
    && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === 'Promise'
    && names.includes(call.expression.name.text);
  // Whether the module code waits for the promise (or promises) `node` makes.
  const awaited = node => {
    const value = outward(node);
    const parent = value.parent;
    if (ts.isAwaitExpression(parent)) return true;
    if (ts.isVariableDeclaration(parent) && parent.initializer === value) return awaitedBelow(parent);
    // Returned: the caller's call is looked at too.
    if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent) && parent.body === value) return returnsPromise(value);
    if (ts.isPropertyAccessExpression(parent) && parent.expression === value && ts.isCallExpression(parent.parent)
        && chains(parent.parent)) return awaited(parent.parent);
    if (ts.isSpreadElement(parent)) return ts.isArrayLiteralExpression(parent.parent) && awaited(parent.parent);
    if (ts.isArrayLiteralExpression(parent)) return awaited(parent);
    return ts.isCallExpression(parent) && combinator(parent, ['all', 'allSettled', 'resolve']) && awaited(parent);
  };
  // `const p = load(); ... await p;`: a later top-level statement of the module waits for the
  // promise, so the module has not finished while the work is pending. (A rejection nothing has
  // handled by then ends the process there as in Node.js.)
  const awaitedBelow = declaration => {
    const list = declaration.parent;
    if (!ts.isIdentifier(declaration.name) || !(list.flags & ts.NodeFlags.Const) || !ts.isSourceFile(list.parent.parent)) return false;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const holds = node => {
      node = ts.skipOuterExpressions(node);
      if (ts.isIdentifier(node)) return checker.getSymbolAtLocation(node) === symbol;
      if (ts.isArrayLiteralExpression(node)) return node.elements.some(holds);
      return ts.isCallExpression(node) && combinator(node, ['all', 'allSettled']) && node.arguments.length === 1 && holds(node.arguments[0]);
    };
    // An `await` the statement always reaches.
    const waits = node => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
      if (ts.isAwaitExpression(node) && holds(node.expression)) return true;
      if (ts.isConditionalExpression(node)) return waits(node.condition);
      if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.QuestionQuestionEqualsToken,
        K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind)) return waits(node.left);
      if (ts.isCallExpression(node) && node.questionDotToken) return waits(node.expression);
      return Boolean(ts.forEachChild(node, waits));
    };
    const statements = list.parent.parent.statements;
    const reached = statement => ts.isTryStatement(statement) ? Boolean(statement.tryBlock.statements[0]) && reached(statement.tryBlock.statements[0])
      : (ts.isExpressionStatement(statement) || ts.isVariableStatement(statement)) && waits(statement);
    return statements.slice(statements.indexOf(list.parent) + 1).some(reached);
  };
  const hostDeclaration = call => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    const file = declaration?.getSourceFile();
    return file && !modules.has(file) && file.isDeclarationFile && !/[\\/]lib\.(es|decorators)[^\\/]*$/u.test(file.fileName)
      ? file.fileName : undefined;
  };
  const calledName = call => ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text
    : ts.isIdentifier(call.expression) ? call.expression.text : undefined;
  // A timer in a promise's executor whose callback settles that promise: waiting for the promise
  // waits for the timer.
  const settlingTimer = call => {
    let executor = call.parent;
    while (executor && !ts.isFunctionLike(executor)) executor = executor.parent;
    if (!executor || !ts.isNewExpression(executor.parent) || executor.parent.arguments?.[0] !== executor
        || executor.parent.expression.getText() !== 'Promise') return false;
    const resolvers = executor.parameters.filter(p => ts.isIdentifier(p.name)).map(p => checker.getSymbolAtLocation(p.name));
    const isResolver = node => ts.isIdentifier(node) && resolvers.includes(checker.getSymbolAtLocation(node));
    const callback = call.arguments[0];
    if (!callback) return false;
    if (isResolver(callback)) return true;
    let settles = false;
    (function scan(node) {
      if (ts.isCallExpression(node) && isResolver(node.expression)) settles = true;
      ts.forEachChild(node, scan);
    })(callback);
    return settles;
  };
  // The function `node` is in, and whether `node` runs at most once: in a
  // top-level statement, outside loops and functions.
  const enclosing = node => {
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    return fn;
  };
  const once = node => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent) || ts.isIterationStatement(parent, false) || ts.isClassLike(parent)) return false;
    }
    return true;
  };
  let listeners = 0;
  let warning;
  let found;
  const visit = node => {
    if (found || !(ts.isCallExpression(node) || ts.isNewExpression(node)) || node.expression.kind === K.ImportKeyword) return;
    const name = calledName(node);
    const host = hostDeclaration(node);
    const report = what => { found = { node, what }; };
    if (combinator(node, ['race', 'any'])) return report(`Promise.${name} leaves the promises that lose pending`);
    if (promises(checker.getTypeAtLocation(node))) {
      if (!awaited(node)) report('this promise is not awaited');
      return;
    }
    if (['setTimeout', 'setImmediate'].includes(name) && ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (!settlingTimer(node)) report(`this ${name} is not one an awaited promise settles from`);
      return;
    }
    // An emitter warns in a next tick when an event gets more than 10 listeners.
    if (/^__tsr(?:On\d+|SetMax)$/u.test(name ?? '')) {
      if (name === '__tsrSetMax' || !once(node)) listeners = Infinity;
      listeners++;
    }
    if (name === 'nextTick' && enclosing(node)?.name?.text === '__tsrEmitterWarning') {
      warning = node;
      return;
    }
    if (['setInterval', 'queueMicrotask'].includes(name) && host || name === 'nextTick' && host) return report(`${name} leaves work pending`);
    const callbacks = (node.arguments ?? []).map(argument => checker.getTypeAtLocation(argument).getCallSignatures());
    // An async function handed to anything but a promise chain or `map` runs unawaited. (A
    // function of the program is looked into instead.)
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!(declaration && modules.has(declaration.getSourceFile()))
        && callbacks.some(signatures => signatures.some(signature => thenable(signature.getReturnType())))
        && !chains(node) && !['map', 'flatMap'].includes(name)) return report('this runs an async function without awaiting it');
    if (!host) return;
    if (['listen', 'createServer', 'createReadStream', 'createWriteStream', 'connect', 'request', 'watch', 'spawn', 'exec', 'execFile', 'fork']
      .includes(name)) return report(`${name} leaves work pending`);
    // (`console` and EventEmitter call what they are given at once or not at all, as `forEach`
    // of a host collection such as URLSearchParams does.)
    if (callbacks.some(signatures => signatures.length) && name !== 'forEach' && !/[\\/](events|console)\.d\.ts$/u.test(host)) {
      report('the host may call this after the modules have loaded');
    }
  };
  // A function the load only makes (a method of an object a factory returns) leaves nothing.
  const made = madeFunctions({ checker, modules, canonical });
  const code = [...modules.keys()].flatMap(loadCode);
  const seen = new Set();
  for (let next = code; next.length && !found; next = made.called()) {
    for (const root of next) if (!found) effects.reach(root, visit, made, seen);
  }
  if (warning && listeners > 10) found ??= { node: warning, what: 'the warning about more than 10 listeners of an event leaves work pending' };
  return found;
}

/**
 * Whether an initializer is made of literals alone (and constants made of them, `staticName`):
 * building it when first used cannot be told from building it as the module loads.
 */
export function literalInitializer(node, staticName) {
  if (!node) return true;
  const literal = value => literalInitializer(value, staticName);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) return literal(node.expression);
  if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node)
      || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword || node.kind === K.NullKeyword) return true;
  if (ts.isIdentifier(node)) return ['undefined', 'NaN', 'Infinity'].includes(node.text) || staticName(node);
  if (ts.isPrefixUnaryExpression(node)) {
    return [K.MinusToken, K.PlusToken, K.ExclamationToken, K.TildeToken].includes(node.operator) && literal(node.operand);
  }
  if (ts.isBinaryExpression(node)) {
    return !ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.InstanceOfKeyword
      && node.operatorToken.kind !== K.InKeyword && literal(node.left) && literal(node.right);
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => literal(span.expression));
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(element => !ts.isSpreadElement(element) && literal(element));
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(property => ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)
      && literal(property.initializer));
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Map', 'Set'].includes(node.expression.text)) {
    return (node.arguments ?? []).every(literal);
  }
  return false;
}

/**
 * The load code of a program lowered with `init()`: module bindings the load assigns, and the
 * statements of each module in the order Node.js runs them. `imported`: modules only `import()`
 * loads (`closedImports`), which run first: nothing tells when they do. `late`: those that run then.
 */
export function createLoadPlan({ modules, order, imported, late, imports, waiting, commonjs, fail }) {
  // Bindings (module constants, state and static fields) the load assigns, by declaration.
  const deferred = new Map();
  // A CommonJS module runs what it requires where the require stands, not before its own code.
  for (const module of [...imported, ...order].filter(commonjs)) {
    let started = false;
    for (const statement of module.statements) {
      if (started && (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly
          || ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly && ts.isExternalModuleReference(statement.moduleReference))) {
        fail(statement, 'a CommonJS module that runs code before requiring this one is unsupported in a program whose modules '
          + 'run in init(): move the import first');
      }
      started ||= loadCode({ statements: [statement] }).length > 0;
    }
  }
  // Node.js evaluates a module that does not import a module still awaiting while that one waits,
  // and the load runs them one after another: refused where the order would show.
  const awaits = new Set([...waiting].map(statement => statement.getSourceFile()));
  for (const [index, module] of order.entries()) {
    if (!awaits.has(module)) continue;
    const dependsOn = (from, seen = new Set()) => from === module
      || !seen.has(from) && seen.add(from) && imports(from).some(next => dependsOn(next, seen));
    const unrelated = order.slice(index + 1).find(later => loadCode(later).length && !dependsOn(later));
    if (unrelated) {
      fail(unrelated, 'this module does not import a module with a top-level await that is evaluated before it, so Node.js '
        + 'runs it while that one waits, which is unsupported in a program whose modules run in init()');
    }
  }
  return {
    deferred,
    imported,
    late,
    /** `binding`'s value comes from the load. */
    defer(declaration, binding) {
      deferred.set(declaration, binding);
    },
    /**
     * The body of `__tsr_load`. `lower` holds the lowering's functions: `statement(node)` for a
     * top-level statement, `assign(declaration, binding)` for a binding's declaration and
     * `member(node)` for a static member. `list`: that of these modules alone.
     */
    body(lower, list) {
      const body = [];
      for (const module of list ?? [...imported, ...order]) {
        for (const statement of module.statements) {
          if (declares(statement) || ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement)
              || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
              || ts.isExportDeclaration(statement) || ts.isModuleDeclaration(statement) || ts.isEmptyStatement(statement)
              || ts.isEnumDeclaration(statement)) continue;
          const lowered = [];
          if (ts.isVariableStatement(statement)) {
            if (statement.declarationList.flags & ts.NodeFlags.Using) {
              fail(statement, 'a module-level using declaration in a program whose modules run in init() is unsupported');
            }
            for (const declaration of statement.declarationList.declarations) lowered.push(...lower.declaration(declaration));
          } else if (ts.isClassDeclaration(statement)) {
            for (const member of statement.members) {
              if (ts.isClassStaticBlockDeclaration(member) || isStatic(member) && ts.isPropertyDeclaration(member)) {
                lowered.push(...lower.member(statement, member));
              }
            }
          } else if (ts.isExportAssignment(statement)) {
            lowered.push(...lower.exportDefault(statement));
          } else lowered.push(...lower.statement(statement));
          body.push(...lowered);
          // Nothing runs after a top-level `throw`.
          if (lower.diverges(lowered)) return finish(body);
        }
      }
      return finish(body);
    },
  };
  function finish(body) {
    for (const module of modules.keys()) {
      if (!order.includes(module) && !imported.includes(module) && !late.has(module) && loadCode(module).length) {
        fail(module, 'unsupported top-level syntax or module side effect: only an import whose names are unused (which tsc and esbuild drop) loads this module, so init() cannot run its code');
      }
    }
    return body;
  }
}

/**
 * The modules only `import()` loads (`targets`: `importedOrder` of src/modules.mjs), in an order
 * they can run in. Node.js runs their code when the first `import()` of them settles, and not at
 * all without one. `init()` runs it before everything else, which cannot be told apart where the
 * code only makes values of those modules: it uses no host API, clock or random number, throws
 * nothing, and of a module something else loads too it uses only what nothing changes
 * (src/unchanged-constants.mjs). `late`: the others, by the module an `import()` names, which run when
 * it loads them (`importRun`), with the modules that import one of them, and those that use what one of
 * them may have changed. Code of a CommonJS module cannot run then, and fails.
 */
export function closedImports({ targets, staticModules, checker, canonical, isLibrary, evaluate, requests, commonjs, fail }) {
  const order = [];
  const loadedBy = new Map();
  const reaches = new Map();
  for (const { target, modules } of targets) {
    for (const module of modules) {
      if (staticModules.has(module)) continue;
      if (!order.includes(module)) order.push(module);
      if (!loadedBy.has(module)) loadedBy.set(module, new Set());
      loadedBy.get(module).add(target);
    }
  }
  const sameLoad = (one, other) => loadedBy.get(one)?.size === loadedBy.get(other)?.size
    && [...loadedBy.get(one)].every(target => loadedBy.get(other).has(target));
  const unchanged = createUnchangedConstants({ checker, modules: new Set([...staticModules, ...order]), canonical, isLibrary });
  // The modules that run when an `import()` loads them, as what they do can be told, with why.
  const late = new Map();
  const refuse = (node, why) => {
    try {
      fail(node, `code of a module that only import() loads ${why}, which is unsupported in a program whose modules `
        + 'run in init(): Node.js runs it when the import() loads the module');
    } catch (error) {
      // (When code runs is the same however it is written.)
      error.settled = true;
      throw error;
    }
  };
  const runningOf = list => list.filter(module => !staticModules.has(module) && loadCode(module).length);
  // Adds the modules of a load that have to run late. `strict`: one of them does, so that code which uses what
  // another module of the same load may have changed has to run in its turn.
  const check = ({ target, modules: list }, strict) => {
    const running = runningOf(list).filter(module => !late.has(module));
    if (!running.length) return;
    const defer = (module, node, why) => { if (!late.has(module)) late.set(module, { node, why }); };
    // (Load code reaches the objects of the modules it imports alone.)
    const modules = new Map(list.map((module, index) => [module, index]));
    const effects = createLoadEffects({ checker, modules, canonical });
    const effectOf = some => findLoadEffect({ modules: new Map(some.map(module => [module, 0])), all: modules, checker, canonical, effects,
      made: madeFunctions({ checker, modules, canonical }), errors: false });
    if (effectOf(running)) {
      for (const module of running) {
        const effect = effectOf([module]);
        if (effect) defer(module, effect.node, 'does something the outside can see (a host API, the clock, a random number, an error or asynchronous work)');
      }
    }
    for (const module of running) {
      const other = owner => owner !== module && modules.has(owner) && (strict || !sameLoad(owner, module));
      // (What a module takes apart, `export const { list } = made`, is no single constant.)
      const seen = new Set();
      const taken = node => {
        const element = ts.isIdentifier(node) && canonical(checker.getSymbolAtLocation(node))?.valueDeclaration;
        if (!element || !ts.isBindingElement(element) || !other(element.getSourceFile())) return;
        let holder = element;
        while (holder && !ts.isVariableDeclaration(holder) && !ts.isFunctionLike(holder)) holder = holder.parent;
        if (holder && ts.isVariableDeclaration(holder) && ts.isSourceFile(holder.parent.parent.parent)) {
          defer(module, node, `uses ${element.name.getText()} of a module something else loads`);
        }
      };
      // (`new Map([['sha1', verifier('sha1')]])`: a function the code only makes uses nothing yet.)
      const made = madeFunctions({ checker, modules, canonical });
      const runs = [];
      for (let next = loadCode(module); next.length; next = made.called()) {
        for (const code of next) runs.push([code, effects.reach(code, taken, made, seen).references]);
      }
      for (const [code, references] of runs) {
        for (const [declaration] of references) {
          const owner = declaration.getSourceFile();
          // (The locals of a function are new each time it runs.)
          if (ts.isVariableDeclaration(declaration) && !ts.isSourceFile(declaration.parent.parent.parent)) continue;
          const constant = ts.isPropertyDeclaration(declaration) ? declaration.modifiers?.some(modifier => modifier.kind === K.ReadonlyKeyword)
            : (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
          if (!other(owner)
              || constant && checker.getTypeAtLocation(declaration).flags & ts.TypeFlags.Primitive && literalInitializer(declaration.initializer, () => false)) continue;
          // (`init()` runs the code of a module the program loads itself after this.)
          if (constant && !staticModules.has(owner) && unchanged(declaration)) continue;
          defer(module, code, `uses ${declaration.name.getText()} of a module something else loads`);
        }
      }
    }
    fails({ target, modules: list }, defer);
  };
  // Defers the modules whose code throws as it runs here, or may. Those that do not load one of them are run apart.
  const ran = new Set();
  const fails = ({ target, modules: list }, defer) => {
    for (let root = target; root;) {
      const files = root === target ? list : reached(root, list);
      const { error, file } = evaluate(root, new Set(files));
      const threw = error && file && files.find(module => module.fileName === file);
      if (!error) for (const module of files) ran.add(module);
      else if (threw && !staticModules.has(threw)) defer(threw, threw, `could not be shown to run without an error (${error})`);
      else for (const module of files) if (!ran.has(module) && !staticModules.has(module)) defer(module, root, `could not be shown to run without an error (${error})`);
      // (What imports a late one is late, whatever it does.)
      root = runningOf(list).findLast(module => !ran.has(module) && !reached(module, list).some(other => late.has(other)));
    }
  };
  for (const entry of targets) check(entry, false);
  for (let size = 0; size !== late.size;) {
    size = late.size;
    for (const entry of targets) {
      if (!entry.modules.some(module => late.has(module))) continue;
      check(entry, true);
      // (One that imports a late one runs after it: `modules` has what each imports before it, cycles aside.)
      for (let more = true; more;) {
        more = false;
        for (const module of runningOf(entry.modules)) {
          const first = !late.has(module) && reached(module, entry.modules).find(other => late.has(other));
          if (!first) continue;
          late.set(module, late.get(first));
          more = true;
        }
      }
    }
  }
  for (const [module, { node, why }] of late) if (commonjs(module)) refuse(node, why);
  return { order: order.filter(module => !late.has(module)),
    late: new Map(targets.map(({ target, modules }) => [target, runningOf(modules).filter(module => late.has(module))]).filter(([, running]) => running.length)) };

  // The modules `module` loads, directly or not.
  function reached(module, among) {
    if (!reaches.has(module)) {
      const seen = new Set([module]);
      for (const next of seen) for (const other of requests(next)) seen.add(other);
      reaches.set(module, seen);
    }
    return among.filter(other => reaches.get(module).has(other));
  }
}

/**
 * Moves the large values the load assigns into functions of their own. A Rust function holds stack
 * for the temporaries of its every statement at once, so one function making all the tables of a
 * program ran out of the 2 MB a thread has.
 */
export function splitLoad(items) {
  const parts = [];
  for (const item of items) if (item.kind === 'function' && (item.name === LOAD || item.name.startsWith(importRun('')))) splitItem(item, parts);
  items.push(...parts);
}
function splitItem(load, parts) {
  const [first] = load.body;
  const body = first?.kind === 'return' && first.value.kind === 'async' ? first.value.body : load.body;
  const locals = new Set(body.filter(statement => statement.kind !== 'expr').map(statement => statement.name).filter(Boolean));
  for (const statement of body) {
    const { value } = statement;
    if (statement.kind !== 'expr' || value.kind !== 'call' || !value.name.startsWith(loadSetter(''))) continue;
    let nodes = 0, fixed = false;
    const pending = [value.args];
    while (pending.length && !fixed) {
      const item = pending.pop();
      if (typeof item === 'string') fixed = locals.has(item);
      else if (item && typeof item === 'object') {
        nodes += 1;
        fixed = item.kind === 'await' || item.kind === 'yield' || item.kind === 'yieldfrom';
        for (const inner of Object.values(item)) pending.push(inner);
      }
    }
    if (fixed || nodes < LARGE) continue;
    const name = PART + (parts.length + 1);
    parts.push({ ...load, name, params: [], result: 'void', exported: false, body: [{ kind: 'expr', value }] });
    statement.value = { kind: 'call', name, args: [] };
  }
}
