// Async functions and promises (see docs/language/async.md).
//
// An async function becomes a function returning `promise<T>` whose body is one `async` IR
// expression: the emitter runs it as a Rust `async` block on the embedded event loop, eagerly up
// to its first `await`, as JavaScript does. Callbacks that run later (`then`, `catch`,
// `finally`, `queueMicrotask`, `setTimeout`) and async arrows are `detached`: they own copies
// of what they capture, which is exact only when nothing changes those locals, so captures of
// locals that change anywhere in the enclosing function fail closed.
import ts from 'typescript';
import { isNodeDeclarationFile } from './host.mjs';

const K = ts.SyntaxKind;
const promisedOf = type => /^promise<(.*)>$/u.exec(type ?? '')?.[1];
const ERRORS = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError'];
// Globals the host platform layer (src/host.mjs) does not provide yet.
const HOST_GLOBALS = new Set(['fetch', 'Worker', 'SharedWorker', 'DecompressionStream', 'CompressionStream',
  'XMLHttpRequest', 'WebSocket', 'OffscreenCanvas', 'createImageBitmap', 'requestAnimationFrame', 'Blob', 'FileReader',
  'Response', 'Request', 'ReadableStream', 'WritableStream', 'TransformStream', 'BroadcastChannel', 'MessageChannel']);
// Timer and job APIs whose scheduling is not modelled yet.
const UNSUPPORTED_SCHEDULING = new Set(['requestIdleCallback']);
// Timers: their calls return the timer's id.
const TIMERS = new Set(['setTimeout', 'setInterval', 'setImmediate']);

export { promisedOf };

export function createPromiseLowering(ctx) {
  const { checker, fail, isDefaultLibrary } = ctx;

  const isAsync = node => Boolean(node?.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword));

  function libraryDeclared(symbol) {
    return Boolean(symbol?.declarations?.length)
      && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()));
  }

  // The standard `Promise<T>` interface (not a user class or a structural thenable).
  function isPromiseType(type) {
    const symbol = type?.getSymbol?.() ?? type?.symbol;
    return symbol?.name === 'Promise' && libraryDeclared(symbol);
  }

  // A value with a `then` member that is not a standard promise: awaiting or resolving with it
  // calls that method, which is not compiled.
  function isThenable(type) {
    if (!type || isPromiseType(type)) return false;
    if (type.isUnion?.()) return type.types.some(isThenable);
    if (!(type.flags & ts.TypeFlags.Object)) return type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ? true : false;
    return Boolean(checker.getPropertyOfType(type, 'then'));
  }

  // `Promise<T>` → `promise<T>` (`promise<void>` for `Promise<void>`); '' when T has no promise.
  function valueType(type) {
    if (!isPromiseType(type)) return undefined;
    const [argument] = checker.getTypeArguments(type) ?? [];
    if (!argument) return '';
    // A promise that never fulfills (`Promise<never>`, from `Promise.reject`) holds no value.
    if (argument.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) return 'promise<void>';
    const inner = ctx.valueType(argument);
    if (!inner || ['bytes', 'dataview', 'unit', 'nullunit'].includes(inner) || ctx.hasFn(inner) || inner.startsWith('mut<')
        || inner.includes('promise<') || inner.includes('resolver<')) return '';
    return `promise<${inner}>`;
  }

  // A plain value where a promise is expected (an async body that also returns promises): a
  // promise already resolved with it.
  function coerce(value, target, node) {
    const inner = promisedOf(target);
    if (!inner) return undefined;
    // `Promise.reject(error)` is a promise of any type.
    if (value.ir?.kind === 'promisereject') return { ...value.ir, type: target };
    if (promisedOf(value.type)) return undefined;
    if (inner === 'void') {
      if (value.ir?.kind !== 'void') fail(node, `expected ${target}, got ${value.type}`);
      return { kind: 'promisevalue', value: { kind: 'void' } };
    }
    return { kind: 'promisevalue', value: ctx.coerce(value, inner, node) };
  }

  // The return statements of a function body (not of functions nested in it).
  function returnsOf(body) {
    const found = [];
    (function scan(node) {
      if (ts.isFunctionLike(node) && node !== body) return;
      if (ts.isReturnStatement(node)) found.push(node);
      ts.forEachChild(node, scan);
    })(body);
    return found;
  }

  // Whether a body returns promises (then every returned value is adopted as a promise).
  function adopts(fnNode) {
    if (!ts.isBlock(fnNode.body)) return isPromiseType(ctx.typeAt(fnNode.body));
    let adopt = false;
    for (const statement of returnsOf(fnNode.body)) {
      if (!statement.expression) continue;
      const type = ctx.typeAt(statement.expression);
      if (isPromiseType(type)) adopt = true;
      else if (isThenable(type)) fail(statement, 'returning a thenable that is not a Promise from an async function is unsupported');
    }
    if (adopt) {
      const bare = returnsOf(fnNode.body).find(statement => !statement.expression);
      if (bare) fail(bare, 'a bare `return;` in an async function that also returns a promise is unsupported');
    }
    return adopt;
  }

  // The statements of a body lowered to return `result`.
  function bodyStatements(fnNode, scope, result) {
    const body = fnNode.body;
    if (ts.isBlock(body)) {
      const lowered = ctx.lowerList(body.statements, scope, result);
      if (result === 'void' && lowered.at(-1)?.kind === 'return') lowered.pop();
      return lowered;
    }
    if (result === 'void') return ctx.updateIr(body, scope);
    if (promisedOf(result) === 'void' && !isPromiseType(ctx.typeAt(body))) {
      return [...ctx.updateIr(body, scope), { kind: 'return', value: { kind: 'promisevalue', value: { kind: 'void' } } }];
    }
    return [{ kind: 'return', value: ctx.coerce(ctx.returned(ctx.expression(body, scope), body), result, body) }];
  }

  // The body of an async function, method or arrow returning `promise<T>`: an `async` block.
  // `owns`: the whole function's body, which owns the function's parameters.
  function asyncBody(fnNode, scope, result, prefix = [], owns = true) {
    if (fnNode.asteriskToken) fail(fnNode, 'async generators are unsupported');
    const inner = promisedOf(result);
    if (!inner) fail(fnNode.type ?? fnNode, 'an async function must return a Promise of a supported type');
    const adopt = adopts(fnNode);
    const body = [...prefix, ...bodyStatements(fnNode, scope, adopt ? result : inner)];
    return { kind: 'async', result: inner, body, adopt, owns };
  }

  // Whether a local is changed anywhere in the function being lowered.
  function changes(symbol, local) {
    if (ctx.pushedArrays().has(symbol)) return true;
    let written = false;
    (function scan(node) {
      if (written) return;
      if (ts.isIdentifier(node) && ctx.referenced(node) === symbol && ctx.isWriteSite(node, local)) written = true;
      ts.forEachChild(node, scan);
    })(ctx.currentFunction());
    return written;
  }

  // A `for (let i = ...; ...; i++)` variable captured in the loop's body: each iteration has
  // its own binding (the update changes the next iteration's), so a copy taken in the body is
  // exact when the body does not change it.
  function iterationBinding(symbol, local, fnNode) {
    const declaration = symbol.valueDeclaration;
    const loop = declaration && ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
      && ts.isForStatement(declaration.parent.parent) && declaration.parent.parent.initializer === declaration.parent
      && declaration.parent.flags & ts.NodeFlags.Let ? declaration.parent.parent : undefined;
    if (!loop || fnNode.pos < loop.statement.pos || fnNode.end > loop.statement.end) return false;
    let written = false;
    (function scan(node) {
      if (written) return;
      if (ts.isIdentifier(node) && ctx.referenced(node) === symbol && ctx.isWriteSite(node, local)) written = true;
      ts.forEachChild(node, scan);
    })(loop.statement);
    return !written;
  }

  // A body that runs later reads copies of the outer locals it uses: they must not change.
  function checkCaptures(fnNode, locals, what) {
    (function scan(node) {
      if (ts.isIdentifier(node)) {
        const symbol = ctx.referenced(node);
        const local = symbol && locals.get(symbol);
        if (local && !local.caught && !local.resolver) {
          if (ctx.hasFn(local.type)) fail(node, `${what} cannot capture the function value ${node.text}`);
          if (local.type === 'bytes' || local.type === 'dataview') fail(node, `${what} cannot capture the borrowed bytes ${node.text}`);
          const reassigned = local.mutable && changes(symbol, local) && !iterationBinding(symbol, local, fnNode);
          if (reassigned || ctx.pushedArrays().has(symbol) && !ctx.sharedHandle(local.type)) {
            // A collection changed in place (not assigned again) is shared by every closure as
            // a handle; a reassigned variable is not.
            const kind = !reassigned ? ctx.shareableKind(local.type) : undefined;
            ctx.failShared(node, kind, `${what} cannot capture ${node.text}, which changes (JavaScript would share the variable)`);
          }
          if (local.parameter && ctx.isComposite(local.type) && !isAsync(ctx.currentFunction())) {
            fail(node, `${what} cannot capture the parameter ${node.text}: its caller may change it later`);
          }
        }
      }
      ts.forEachChild(node, scan);
    })(fnNode.body);
  }

  // A composite argument to an async call is copied into its promise: it must be a fresh value
  // or a local nothing changes (JavaScript would share it).
  function checkAsyncArguments(args, locals) {
    for (const arg of args) {
      const type = ctx.valueType(ctx.typeAt(arg));
      // An async function owns a copy of its Uint8Array arguments too.
      if (!type || !ctx.isComposite(type) && type !== 'bytes') continue;
      let base = ctx.stripParens(arg);
      while (ts.isNonNullExpression(base) || ts.isAsExpression(base)) base = ctx.stripParens(base.expression);
      if (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
        if (ctx.dataRoot(base)) continue;
        fail(arg, 'an async call copies this argument, which JavaScript would share with the field it is read from; pass a copy (for example [...x])');
      }
      if (!ts.isIdentifier(base)) continue;
      const symbol = checker.getSymbolAtLocation(base);
      const local = symbol && locals.get(symbol);
      if (!local) {
        if (ctx.dataRoot(base)) continue;
        fail(arg, 'an async call copies this argument, which JavaScript would share; pass a copy (for example [...x])');
      }
      if (local.parameter && !isAsync(ctx.currentFunction())) {
        fail(arg, 'an async call copies this parameter, which its caller may still change; pass a copy (for example [...x])');
      }
      if (local.mutable && changes(symbol, local) || ctx.pushedArrays().has(symbol)) {
        fail(arg, 'an async call copies this argument, which changes later; pass a copy (for example [...x])');
      }
    }
  }

  // An error value: `new Error(message)`, a caught error or an object of a class extending Error.
  function errorValue(node, locals) {
    const bare = ctx.stripParens(node);
    if (ts.isIdentifier(bare)) {
      const local = locals.get(checker.getSymbolAtLocation(bare));
      if (local?.caught) return { kind: 'caughterror', name: local.name };
    }
    const dom = ctx.domException?.(bare, locals);
    if (dom) return { kind: 'newerror', name: dom.name, message: dom.message };
    if (ts.isNewExpression(bare) && ts.isIdentifier(bare.expression) && ERRORS.includes(bare.expression.text)
        && ctx.builtin(bare.expression)) {
      const args = bare.arguments ?? [];
      if (args.length > 1) fail(bare, 'error options such as `cause` are unsupported');
      const message = args.length ? ctx.expression(args[0], locals) : { type: 'text', ir: { kind: 'textliteral', units: [] } };
      if (message.type !== 'text') fail(args[0], 'error message must be a string');
      return { kind: 'newerror', name: bare.expression.text, message: message.ir };
    }
    const type = ctx.valueType(ctx.typeAt(bare));
    if (type?.startsWith('class<')) {
      const value = ctx.expression(bare, locals);
      if (!ctx.errorRoot() || value.type !== `class<${ctx.errorRoot().name}>`) {
        fail(node, 'only objects of classes extending Error can be rejection reasons');
      }
      return { kind: 'errorobject', value: value.ir };
    }
    fail(node, 'a rejection reason must be `new Error(message)` (or another built-in error), a caught error or an Error object');
  }

  function plainFunction(fnNode, what) {
    fnNode = ctx.stripParens(fnNode);
    if (!ts.isArrowFunction(fnNode) && !(ts.isFunctionExpression(fnNode) && !fnNode.name)) {
      fail(fnNode, `${what} must be an arrow function or an anonymous function expression`);
    }
    if (fnNode.asteriskToken || fnNode.typeParameters?.length) fail(fnNode, `${what} cannot be a generator or generic`);
    if (fnNode.parameters.some(param => !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken
        || param.questionToken)) {
      fail(fnNode, `${what} parameters must be plain names`);
    }
    return fnNode;
  }

  function returnTypeOf(fnNode) {
    const signature = checker.getSignatureFromDeclaration(fnNode);
    return signature && checker.getReturnTypeOfSignature(signature);
  }

  // A callback that runs later: `{ kind: 'detached', params, result, body }`. `params` are the
  // value types it receives ('error' for a rejection reason); `result` what it returns, or
  // `adoptAs` (a promise type) when it returns promises.
  function detached(fnNode, locals, params, result, what, adoptAs) {
    const passed = resolverValue(fnNode, locals, params, result, adoptAs);
    if (passed) return passed;
    fnNode = plainFunction(fnNode, what);
    if (fnNode.parameters.length > params.length) fail(fnNode.parameters[params.length], `${what} takes too many parameters`);
    checkCaptures(fnNode, locals, what);
    const scope = new Map(locals);
    // A value of a kind the program shares, from a promise of the plain kind (a host result, a
    // new value): the callback holds it in a new handle.
    const wrapped = [];
    const declared = fnNode.parameters.map((param, index) => {
      const type = params[index];
      if (type === 'error') {
        return { name: ctx.bindLocal(param.name, { type: 'caught', caught: true }, scope).name, type: 'error' };
      }
      const actual = ctx.valueType(checker.getTypeAtLocation(param.name));
      if (actual !== type && actual && ctx.sharedHandle(actual) && ctx.unshared(actual) === type) {
        const name = `__tsr_plain_${index}`;
        const bound = ctx.bindLocal(param.name, { type: actual, mutable: false }, scope).name;
        wrapped.push({ kind: 'let', name: bound, type: actual, mutable: false,
          value: ctx.newHandle({ kind: 'variable', name }, actual) });
        return { name, type };
      }
      if (actual !== type) fail(param, `${what} parameter has type ${actual ?? 'unsupported'}, expected ${type}`);
      return { name: ctx.bindLocal(param.name, { type, mutable: false }, scope).name, type };
    });
    let returns = result;
    if (isAsync(fnNode)) {
      const type = valueType(returnTypeOf(fnNode));
      if (!type) fail(fnNode, `unsupported async ${what}`);
      if (adoptAs ? type !== adoptAs : type !== result && result !== 'void') fail(fnNode, `${what} result type does not match`);
      const ir = ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, type, wrapped, false));
      // A callback whose result is ignored (a timer's) discards the promise.
      const body = result === 'void' && !adoptAs ? [{ kind: 'expr', value: ir }] : [{ kind: 'return', value: ir }];
      return { kind: 'detached', params: declared, result: adoptAs ? type : result, body };
    }
    if (adoptAs) returns = adoptAs;
    const body = [...wrapped, ...ctx.withFunction(fnNode, () => bodyStatements(fnNode, scope, returns))];
    return { kind: 'detached', params: declared, result: returns, body };
  }

  // Timers and microtasks call a resolver without arguments. nextTick can pass a value.
  function resolverValue(node, locals, params, result, adoptAs) {
    const bare = ctx.stripParens(node);
    const local = ts.isIdentifier(bare) && locals.get(checker.getSymbolAtLocation(bare));
    if (!local?.resolver) return undefined;
    if (result !== 'void' || adoptAs) {
      fail(bare, 'resolve and reject can only be called, or passed as a timer or microtask callback');
    }
    const promised = promisedOf(local.type.replace(/^resolver</u, 'promise<'));
    if (params.length) {
      if (local.resolver === 'reject' || params.length !== 1 || params[0] !== promised && promisedOf(params[0]) !== promised) {
        fail(bare, 'process.nextTick needs resolve and a matching value or promise');
      }
      const name = '__tsr_tick_value';
      return { kind: 'detached', params: [{ name, type: params[0] }], result: 'void',
        body: [{ kind: 'expr', value: { kind: 'settle', name: local.name, reject: false, value: { kind: 'variable', name } } }] };
    }
    if (local.resolver === 'reject') fail(bare, 'reject passed as a callback rejects with undefined, which is unsupported');
    if (promised !== 'void') {
      fail(bare, 'a resolve function passed as a callback resolves with undefined; this needs a Promise<void>');
    }
    return { kind: 'detached', params: [], result: 'void',
      body: [{ kind: 'expr', value: { kind: 'settle', name: local.name, reject: false } }] };
  }

  // `await new Promise(resolve => setTimeout(resolve, ms));` as a statement: the checker types
  // the promise `Promise<unknown>`, but nothing reads its value and the executor only ever
  // calls `resolve()` without an argument (or passes it as a timer or microtask callback), so
  // it is a `Promise<void>`.
  function discardedPromise(node, executor) {
    const parent = node.parent;
    const promised = ctx.typeAt(node).getSymbol()?.name === 'Promise' && checker.getTypeArguments?.(ctx.typeAt(node))?.[0];
    if (!promised || !(promised.flags & ts.TypeFlags.Unknown) || !ts.isAwaitExpression(parent)
        || !ts.isExpressionStatement(parent.parent)) return undefined;
    const fnNode = executor && ctx.stripParens(executor);
    if (!fnNode || !(ts.isArrowFunction(fnNode) || ts.isFunctionExpression(fnNode)) || fnNode.parameters.length !== 1
        || !ts.isIdentifier(fnNode.parameters[0].name)) return undefined;
    const symbol = checker.getSymbolAtLocation(fnNode.parameters[0].name);
    let valued = false;
    (function scan(child) {
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && ctx.referenced(child.expression) === symbol
          && child.arguments.length) valued = true;
      ts.forEachChild(child, scan);
    })(fnNode.body);
    return valued ? undefined : 'promise<void>';
  }

  // `new Promise((resolve, reject) => { ... })`: the executor runs at once.
  function newPromise(node, locals) {
    const [executor, ...rest] = node.arguments ?? [];
    const type = discardedPromise(node, executor) || valueType(ctx.typeAt(node));
    if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
    if (!executor || rest.length) fail(node, 'new Promise takes one executor function');
    const fnNode = plainFunction(executor, 'a Promise executor');
    if (isAsync(fnNode)) fail(fnNode, 'an async Promise executor is unsupported');
    if (fnNode.parameters.length > 2) fail(fnNode.parameters[2], 'a Promise executor takes resolve and reject');
    const scope = new Map(locals);
    const resolver = `resolver<${promisedOf(type)}>`;
    const [resolve, reject] = fnNode.parameters.map((param, index) =>
      ctx.bindLocal(param.name, { type: resolver, resolver: index ? 'reject' : 'resolve', mutable: false }, scope).name);
    // Resolving functions may only be called (or captured by callbacks that call them).
    for (const param of fnNode.parameters) {
      const symbol = checker.getSymbolAtLocation(param.name);
      (function scan(child) {
        if (ts.isIdentifier(child) && child !== param.name && ctx.referenced(child) === symbol
            && !(ts.isCallExpression(child.parent) && child.parent.expression === child)
            && !(ts.isCallExpression(child.parent) && child.parent.arguments[0] === child
              && (isGlobalCall(child.parent, 'setTimeout') || isGlobalCall(child.parent, 'setImmediate')
                || isGlobalCall(child.parent, 'queueMicrotask') || isNextTick(child.parent.expression)))) {
          fail(child, 'resolve and reject can only be called, or passed as a timer or microtask callback');
        }
        ts.forEachChild(child, scan);
      })(fnNode.body);
    }
    const body = bodyStatements(fnNode, scope, 'void');
    const ir = { kind: 'promisenew', type, body };
    if (resolve) ir.resolve = resolve;
    if (reject) ir.reject = reject;
    return { type, ir };
  }

  // `resolve(value)` / `reject(error)`.
  function settle(node, local, locals) {
    const value = promisedOf(local.type.replace(/^resolver</u, 'promise<'));
    if (node.arguments.length > 1) fail(node, 'resolve and reject take one argument');
    const [arg] = node.arguments;
    if (local.resolver === 'reject') {
      if (!arg) fail(node, 'reject needs an error');
      return { type: 'void', ir: { kind: 'settle', name: local.name, reject: true, value: errorValue(arg, locals) } };
    }
    if (!arg) {
      if (value !== 'void') fail(node, 'resolve needs a value');
      return { type: 'void', ir: { kind: 'settle', name: local.name, reject: false } };
    }
    const argType = ctx.typeAt(arg);
    if (isThenable(argType)) fail(arg, 'resolving with a thenable that is not a Promise is unsupported');
    const lowered = ctx.expression(arg, locals);
    if (value === 'void' && !promisedOf(lowered.type)) {
      return { type: 'void', ir: { kind: 'settle', name: local.name, reject: false } };
    }
    const ir = promisedOf(lowered.type) ? lowered.ir : ctx.coerce(ctx.owned(lowered, arg), value, arg);
    return { type: 'void', ir: { kind: 'settle', name: local.name, reject: false, value: ir } };
  }

  // `promise.then(..)`, `.catch(..)`, `.finally(..)`.
  function promiseMethod(node, locals) {
    const access = node.expression;
    const method = access.name.text;
    const input = ctx.expression(access.expression, locals);
    const value = promisedOf(input.type);
    if (!value) fail(access.expression, 'expected a promise');
    if (method === 'finally') {
      if (node.arguments.length !== 1) fail(node, 'finally takes one callback');
      const ret = returnTypeOf(plainFunction(node.arguments[0], 'a finally callback'));
      const result = isPromiseType(ret) ? valueType(ret) : 'void';
      if (!result) fail(node.arguments[0], 'unsupported finally callback result');
      const callback = detached(node.arguments[0], locals, [], result, 'a finally callback');
      return { type: input.type, ir: { kind: 'promisefinally', input: input.ir, callback } };
    }
    const type = valueType(ctx.typeAt(node));
    if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
    const result = promisedOf(type);
    const [first, second, ...rest] = node.arguments;
    if (rest.length || method === 'catch' && second) fail(node, `${method} takes too many arguments`);
    const callbacks = method === 'catch' ? [undefined, first] : [first, second];
    const present = argument => argument && !(ts.isIdentifier(argument) && argument.text === 'undefined')
      && argument.kind !== K.NullKeyword;
    // Every callback returns the value (or every one returns a promise, adopted).
    const adopt = callbacks.some(callback => present(callback) && adopts(plainFunction(callback, `a ${method} callback`))
      || present(callback) && isAsync(ctx.stripParens(callback)));
    const ir = { kind: 'promisethen', type, input: input.ir };
    if (present(callbacks[0])) ir.fulfilled = detached(callbacks[0], locals, [value], result, `a ${method} callback`, adopt ? type : undefined);
    if (present(callbacks[1])) ir.rejected = detached(callbacks[1], locals, ['error'], result, `a ${method} callback`, adopt ? type : undefined);
    return { type, ir };
  }

  // `Promise.resolve`, `Promise.reject`, `Promise.all`, `Promise.race`, `Promise.any`.
  function promiseStatic(node, locals) {
    const name = node.expression.name.text;
    const resultType = () => {
      const type = valueType(ctx.typeAt(node));
      if (type) return type;
      const contextual = checker.getContextualType(node);
      return (contextual && valueType(contextual)) || 'promise<void>';
    };
    if (name === 'resolve') {
      const [arg, ...rest] = node.arguments;
      if (rest.length) fail(node, 'Promise.resolve takes one value');
      if (!arg) return { type: 'promise<void>', ir: { kind: 'promiseof', value: { kind: 'void' } } };
      if (isThenable(ctx.typeAt(arg))) fail(arg, 'Promise.resolve of a thenable that is not a Promise is unsupported');
      const value = ctx.expression(arg, locals);
      if (promisedOf(value.type)) return value;
      const type = valueType(ctx.typeAt(node));
      if (!type) fail(node, 'unsupported promise type');
      if (promisedOf(type) === 'void') return { type, ir: { kind: 'promiseof', value: { kind: 'void' } } };
      return { type, ir: { kind: 'promiseof', value: ctx.coerce(ctx.owned(value, arg), promisedOf(type), arg) } };
    }
    if (name === 'reject') {
      if (node.arguments.length !== 1) fail(node, 'Promise.reject takes one error');
      const type = resultType();
      return { type, ir: { kind: 'promisereject', type, error: errorValue(node.arguments[0], locals) } };
    }
    if (name === 'all' || name === 'race' || name === 'any') {
      if (node.arguments.length !== 1) fail(node, `Promise.${name} takes one array`);
      const [arg] = node.arguments;
      const type = valueType(ctx.typeAt(node));
      if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
      const result = promisedOf(type);
      const literal = ctx.stripParens(arg);
      if (name === 'all' && result.startsWith('record<')) {
        if (!ts.isArrayLiteralExpression(literal) || literal.elements.some(ts.isSpreadElement)) {
          fail(arg, 'Promise.all of a tuple needs an array literal');
        }
        const items = literal.elements.map(element => {
          if (isThenable(ctx.typeAt(element))) fail(element, 'thenables that are not Promises are unsupported');
          const item = ctx.expression(element, locals);
          return promisedOf(item.type) ? item.ir : ctx.owned(item, element).ir;
        });
        return { type, ir: { kind: 'promisealltuple', type, items } };
      }
      const element = name === 'all' ? ctx.elementOf(result) : result;
      if (!element) fail(node, `unsupported Promise.${name} result`);
      let input;
      if (ts.isArrayLiteralExpression(literal) && !literal.elements.some(ts.isSpreadElement)) {
        const items = literal.elements.map(item => {
          if (isThenable(ctx.typeAt(item))) fail(item, 'thenables that are not Promises are unsupported');
          const value = ctx.expression(item, locals);
          if (value.type === `promise<${element}>`) return value.ir;
          if (value.ir.kind === 'promisereject') return { ...value.ir, type: `promise<${element}>` };
          return { kind: 'promiseof', value: ctx.coerce(ctx.owned(value, item), element, item) };
        });
        input = { kind: 'arrayliteral', type: `array<promise<${element}>>`, items };
      } else {
        const value = ctx.expression(arg, locals);
        const items = ctx.elementOf(value.type);
        if (items !== `promise<${element}>` && items !== element) fail(arg, `Promise.${name} needs an array of promises of ${element}`);
        if (isThenable(ctx.typeAt(arg).getNumberIndexType?.())) fail(arg, 'thenables that are not Promises are unsupported');
        input = value.ir;
      }
      return { type, ir: { kind: 'promisecombine', op: name, type, input } };
    }
    if (name === 'allSettled') fail(node, 'Promise.allSettled is unsupported');
    fail(node, `Promise.${name} is unsupported`);
  }

  function isPromiseGlobal(node) {
    return ts.isIdentifier(node) && node.text === 'Promise' && ctx.builtin(node);
  }

  // Calls a statement makes for their effect: timers and microtasks.
  function scheduling(node, locals) {
    const callee = node.expression;
    if (callee.text === 'queueMicrotask') {
      if (node.arguments.length !== 1) fail(node, 'queueMicrotask takes one callback');
      return { kind: 'queuemicrotask', callback: detached(node.arguments[0], locals, [], 'void', 'a queueMicrotask callback') };
    }
    if (callee.text === 'setImmediate') {
      if (node.arguments.length !== 1) fail(node, 'setImmediate takes one callback (extra arguments are unsupported)');
      return { kind: 'settimeout', immediate: true, delay: { kind: 'literal', type: 'f64', value: '0' },
        callback: detached(node.arguments[0], locals, [], 'void', 'a setImmediate callback') };
    }
    const [callback, delay, ...rest] = node.arguments;
    const name = callee.text;
    if (!callback || rest.length) fail(node, `${name} takes a callback and a delay (extra arguments are unsupported)`);
    let delayIr = { kind: 'literal', type: 'f64', value: '0' };
    if (delay) {
      const value = ctx.expression(delay, locals);
      if (value.type !== 'f64') fail(delay, 'a timer delay must be a number');
      delayIr = value.ir;
    }
    return { kind: 'settimeout', callback: detached(callback, locals, [], 'void', `a ${name} callback`), delay: delayIr,
      repeat: name === 'setInterval' };
  }

  // `clearTimeout(handle)` / `clearInterval(handle)` of a timer id (or undefined or null).
  function clearTimer(node, locals) {
    const name = node.expression.text;
    if (node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement)) fail(node, `${name} takes one timer`);
    const handle = node.arguments[0];
    const optional = name === 'clearImmediate' ? 'clearOptionalImmediate' : 'clearOptionalTimer';
    const nothing = { type: 'void', ir: { kind: 'host', op: optional, args: [{ kind: 'undefined', type: 'optionalnumber' }] } };
    if (!handle || ts.isIdentifier(handle) && handle.text === 'undefined' || handle.kind === K.NullKeyword) return nothing;
    const value = ctx.expression(handle, locals);
    if (value.type === 'f64') {
      if (name === 'clearImmediate') return { type: 'void', ir: { kind: 'host', op: optional, args: [ctx.coerce(value, 'optionalnumber', handle)] } };
      return { type: 'void', ir: { kind: 'host', op: 'clearTimer', args: [value.ir] } };
    }
    if (value.type === 'optionalnumber') return { type: 'void', ir: { kind: 'host', op: optional, args: [value.ir] } };
    fail(handle, `${name} takes a timer handle (or undefined), got ${value.type}`);
  }

  // A global of the default library, or of Node.js's declarations (`setImmediate`).
  function scheduler(identifier) {
    if (ctx.builtin(identifier)) return true;
    const declarations = checker.getSymbolAtLocation(identifier)?.declarations;
    return Boolean(declarations?.length) && declarations.every(decl => isNodeDeclarationFile(decl.getSourceFile()));
  }

  // `process.nextTick` of Node.js's `process` (from @types/node or the compiler's declarations).
  function isNextTick(node) {
    return ts.isPropertyAccessExpression(node) && node.name.text === 'nextTick' && ts.isIdentifier(node.expression)
      && node.expression.text === 'process' && scheduler(node.expression);
  }

  function isGlobalCall(node, name) {
    return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name
      && scheduler(node.expression);
  }

  // Promise expressions; undefined for anything else.
  function expression(node, locals) {
    if (ts.isAwaitExpression(node)) {
      let fn = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      if (!isAsync(fn)) fail(node, 'await is only supported directly inside an async function');
      const type = ctx.typeAt(node.expression);
      // A thenable is awaited only as a promise (a package's thenable, which the interop
      // boundary resolves into one).
      let value;
      if (isThenable(type)) {
        try {
          value = ctx.expression(node.expression, locals);
        } catch {
          value = undefined;
        }
        if (!promisedOf(value?.type)) fail(node.expression, 'awaiting a thenable that is not a Promise is unsupported');
      }
      const operand = ctx.stripParens(node.expression);
      value ??= ctx.expression(node.expression, locals);
      const inner = promisedOf(value.type);
      const fresh = !(ts.isIdentifier(operand) || ts.isPropertyAccessExpression(operand) || ts.isElementAccessExpression(operand));
      if (inner) return { type: inner, ir: { kind: 'await', value: value.ir, fresh } };
      return { type: value.type, ir: { kind: 'await', value: ctx.owned(value, node.expression).ir ?? value.ir, fresh: true } };
    }
    const head = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression : node;
    if (ts.isIdentifier(head) && (HOST_GLOBALS.has(head.text) || UNSUPPORTED_SCHEDULING.has(head.text)) && ctx.builtin(head)) {
      if (HOST_GLOBALS.has(head.text)) fail(head, `${head.text} is not provided by the host platform layer yet`);
      fail(head, `${head.text} is unsupported`);
    }
    if (isNextTick(node)) fail(node, 'process.nextTick can only be called as a statement, with one callback');
    if (ts.isNewExpression(node) && isPromiseGlobal(node.expression)) return newPromise(node, locals);
    if (!ts.isCallExpression(node)) return undefined;
    const callee = node.expression;
    if (ts.isIdentifier(callee)) {
      const local = locals.get(checker.getSymbolAtLocation(callee));
      if (local?.resolver) return settle(node, local, locals);
      if (callee.text === 'queueMicrotask' && ctx.builtin(callee)) fail(node, 'queueMicrotask can only be called as a statement');
      if (TIMERS.has(callee.text) && scheduler(callee)) return { type: 'f64', ir: scheduling(node, locals) };
      if (['clearTimeout', 'clearInterval', 'clearImmediate'].includes(callee.text) && scheduler(callee)) return clearTimer(node, locals);
    }
    if (ts.isPropertyAccessExpression(callee) && isPromiseGlobal(callee.expression)) return promiseStatic(node, locals);
    if (ts.isPropertyAccessExpression(callee) && ['then', 'catch', 'finally'].includes(callee.name.text)
        && !callee.questionDotToken) {
      const receiver = ctx.typeAt(callee.expression);
      if (isPromiseType(receiver)) return promiseMethod(node, locals);
      if (callee.name.text === 'then' && isThenable(receiver)) fail(node, 'thenables that are not Promises are unsupported');
    }
    // A host operation (`crypto.subtle.digest(...)`) copies its arguments when called.
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const host = declaration && isDefaultLibrary(declaration.getSourceFile());
    if (isPromiseType(ctx.typeAt(node)) && !host) checkAsyncArguments(node.arguments, locals);
    return undefined;
  }

  // Statements: `await x;`, `void promise;`, scheduling calls and promise operations for
  // their effect. Undefined for anything else.
  function statement(node, locals) {
    if (ts.isVoidExpression(node)) {
      const value = expression(ctx.stripParens(node.expression), locals) ?? ctx.expression(node.expression, locals);
      if (!promisedOf(value.type) && value.ir.kind !== 'call' && value.ir.kind !== 'invoke') {
        fail(node, '`void` is supported for promises and calls only');
      }
      return [{ kind: 'expr', value: value.ir }];
    }
    if (isGlobalCall(node, 'queueMicrotask') || isGlobalCall(node, 'setTimeout') || isGlobalCall(node, 'setInterval')
        || isGlobalCall(node, 'setImmediate')) {
      return [{ kind: 'expr', value: scheduling(node, locals) }];
    }
    // Evaluate arguments now, even those ignored by the callback, and deliver them next tick.
    if (ts.isCallExpression(node) && isNextTick(node.expression)) {
      const [fn, ...args] = node.arguments;
      if (!fn || node.arguments.some(ts.isSpreadElement)) fail(node, 'process.nextTick needs a callback and explicit arguments');
      checkAsyncArguments(args, locals);
      const values = args.map(arg => {
        const value = ctx.owned(ctx.expression(arg, locals), arg);
        if (!value.ir || ['bytes', 'dataview', 'void'].includes(value.type) || ctx.hasFn(value.type)) {
          fail(arg, 'unsupported process.nextTick argument');
        }
        return value;
      });
      const callback = detached(fn, locals, values.map(value => value.type), 'void', 'a process.nextTick callback');
      return [{ kind: 'expr', value: { kind: 'queuemicrotask', tick: true, callback, args: values.map(value => value.ir) } }];
    }
    if (ts.isAwaitExpression(node) || ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const value = expression(node, locals);
      if (value) return [{ kind: 'expr', value: value.ir }];
    }
    return undefined;
  }

  // An async arrow passed where a callback runs at once (`items.map(async x => ...)`): its
  // body is a detached `async` block returning `result` (a promise type).
  function asyncCallback(fnNode, scope, locals, result) {
    checkCaptures(fnNode, locals, 'an async callback');
    if (result === 'void') {
      // `forEach(async x => ...)`: each promise is discarded.
      const type = valueType(returnTypeOf(fnNode));
      if (!type) fail(fnNode, 'unsupported async callback result');
      return [{ kind: 'expr', value: ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, type, [], false)) }];
    }
    if (!promisedOf(result)) fail(fnNode, 'an async callback must be used where a Promise is expected');
    return [{ kind: 'return', value: ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, result, [], false)) }];
  }

  return { isAsync, valueType, coerce, asyncBody, asyncCallback, expression, statement, isPromiseType, errorValue };
}
