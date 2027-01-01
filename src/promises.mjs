// Async functions and promises (see docs/language/async.md).
//
// An async function becomes a function returning `promise<T>` whose body is one `async` IR
// expression: the emitter runs it as a Rust `async` block on the embedded event loop, eagerly up
// to its first `await`, as JavaScript does. Callbacks that run later (`then`, `catch`,
// `finally`, `queueMicrotask`, `setTimeout`) and async arrows are `detached`: they own copies
// of what they capture, which is exact only when nothing changes those locals, so captures of
// locals that change anywhere in the enclosing function fail closed.
import ts from 'typescript';
import { DYN } from './dynamic.mjs';
import { createAnyCallbacks } from './any-callbacks.mjs';
import { DIRECT_VALUE, IS_DIRECT } from './direct-results.mjs';

const K = ts.SyntaxKind;
const promisedOf = type => /^promise<(.*)>$/u.exec(type ?? '')?.[1];
const ERRORS = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError'];
const ALL_ERRORS = [...ERRORS, 'AggregateError', 'SuppressedError'];
// Globals the host platform layer (src/host.mjs) does not provide yet.
const HOST_GLOBALS = new Set(['Worker', 'SharedWorker', 'DecompressionStream', 'CompressionStream',
  'XMLHttpRequest', 'WebSocket', 'createImageBitmap', 'requestAnimationFrame', 'FileReader',
  'ReadableStream', 'WritableStream', 'TransformStream', 'BroadcastChannel', 'MessageChannel']);
// Timer and job APIs whose scheduling is not modelled yet.
const UNSUPPORTED_SCHEDULING = new Set(['requestIdleCallback']);
// Timers: their calls return the timer's id.
const TIMERS = new Set(['setTimeout', 'setInterval', 'setImmediate']);

export { promisedOf };
// Why a value typed `void` has no conversion to `undefined` (see `undefinedOnly`).
const VOID_VALUE = 'a value typed void that may not be undefined (a function typed () => void can return anything) is'
  + ' unsupported where its value is kept; call a function of the program that returns nothing, or return undefined after the call';

export function createPromiseLowering(ctx) {
  const { checker, fail, isDefaultLibrary, scheduler } = ctx;

  // A handle may be passed to a different function before refresh(). Only programs
  // that use refresh need to retain copies of completed timeout callbacks.
  let refreshable = false;
  const timeouts = [];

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

  const anyCallbacks = createAnyCallbacks({ checker, builtin: ctx.builtin, isPromiseType, classMembers: ctx.classMembers });

  // A non-callable data field named "then" is an ordinary value.
  function isThenable(type) {
    // A PromiseLike no class of the program implements holds only promises.
    if (!type || isPromiseType(type) || ctx.promiseOnly?.(type)) return false;
    if (type.isUnion?.()) return type.types.some(isThenable);
    if (!(type.flags & ts.TypeFlags.Object)) return type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ? true : false;
    const member = checker.getTypeOfPropertyOfType(type, 'then');
    const callable = part => part.isUnion?.() ? part.types.some(callable)
      : Boolean(part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || part.getCallSignatures().length);
    return member && callable(member);
  }

  // Awaited<T> keeps a receiver whose then may be absent. The checker's
  // getAwaitedType can drop that branch when T is a union.
  function optionalThen(type) {
    if (type.isUnion?.()) return type.types.some(optionalThen);
    const member = checker.getTypeOfPropertyOfType(type, 'then');
    return member?.isUnion?.() && member.types.some(t => !t.getCallSignatures().length)
      && member.types.some(t => t.getCallSignatures().length);
  }

  // A call of a union of handlers supplies callbacks usable by every branch.
  // Combine the primitive inputs of each callback. Shorter handlers ignore
  // the additional argument.
  function commonHandler(functions) {
    const inputs = [new Set(), new Set()];
    for (const fn of functions) {
      const signature = ctx.fnOf(ctx.valueType(fn));
      if (signature?.result !== 'void' || ![1, 2].includes(signature.params.length)) return;
      for (const [index, param] of signature.params.entries()) {
        const callback = ctx.funcOf(param);
        if (callback?.result !== 'void' || callback.params.length !== 1) return;
        const [input] = callback.params;
        const union = ctx.unionAt(input);
        if (union && union.type !== input) return;
        for (const member of union?.members ?? [input]) {
          if (!ctx.unionPrimitives.includes(member)) return;
          inputs[index].add(member);
        }
      }
    }
    const params = inputs.filter(types => types.size).map(types => {
      const value = types.size === 1 ? [...types][0] : ctx.unionType([...types]);
      return `func<void;${value}>`;
    });
    return `fn<void;${params.join(';')}>`;
  }

  // A stored handler keeps the signature it was compiled with. Adapt each
  // callback to the subset of values that handler can supply, retaining the
  // original identities even if either side saves a function for later.
  function widenHandler(value, target, node) {
    const from = ctx.funcOf(value.type);
    const to = ctx.funcOf(target);
    if (!from || !to || from.result !== 'void' || to.result !== 'void'
        || !from.params.length || from.params.length > to.params.length || to.params.length > 2) return;
    const input = type => {
      const callback = ctx.funcOf(type);
      if (callback?.result !== 'void' || callback.params.length !== 1) return;
      const [arg] = callback.params;
      const union = ctx.unionAt(arg);
      if (union && union.type !== arg) return;
      const members = union?.members ?? [arg];
      if (members.every(member => ctx.unionPrimitives.includes(member))) return { arg, members };
    };
    const outputs = to.params.map(input);
    const inputs = from.params.map(input);
    if (outputs.some(output => !output) || inputs.some((entry, i) =>
      !entry || entry.members.some(member => !outputs[i].members.includes(member)))) return;
    const variable = name => ({ kind: 'variable', name });
    const adapter = (type, identity, params, args) => ({
      kind: 'func', type, identity, value: { kind: 'closure', type: ctx.fnFromFunc(type), params,
        body: [{ kind: 'expr', value: { kind: 'callfunc', callee: variable(identity), args } }] }
    });
    const name = ctx.receiverName();
    const params = outputs.map(() => ({ name: ctx.receiverName() }));
    const args = inputs.map(({ arg }, i) => {
      const callback = params[i].name;
      if (arg === outputs[i].arg) return variable(callback);
      const param = { name: ctx.receiverName() };
      const wider = ctx.coerce({ type: arg, ir: variable(param.name) }, outputs[i].arg, node);
      return adapter(from.params[i], callback, [param], [wider]);
    });
    return { type: target, ir: { kind: 'bind', name, value: value.ir, then: adapter(target, name, params, args) } };
  }

  // Promise resolution only needs to distinguish a callable from a non-callable.
  // Keep ordinary reads of supported optional getters unchanged. For mixed
  // signatures with no value representation, use this projection only for lookup.
  const projectedGetters = new WeakMap();
  function getterResult(decl, type) {
    if (!ts.isGetAccessorDeclaration(decl) || decl.name.text !== 'then' || !type?.isUnion()
        || decl.modifiers?.some(mod => mod.kind === K.StaticKeyword)) return;
    const functions = type.types.filter(part => part.getCallSignatures().length);
    const F = ts.TypeFlags;
    const plain = F.NumberLike | F.StringLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Null | F.Undefined;
    const nonCallable = part => part.flags & plain || part.flags & F.Object
      && !part.getCallSignatures().length && !part.getConstructSignatures().length;
    if (!functions.length || !type.types.every(part => functions.includes(part) || nonCallable(part))) return;
    const fn = functions.length === 1 ? ctx.valueType(functions[0]) : commonHandler(functions);
    if (!ctx.fnOf(fn)) return;
    const tag = part => part.flags & F.NumberLike ? 'number' : part.flags & F.StringLike ? 'string'
      : part.flags & F.BooleanLike ? 'boolean' : part.flags & F.BigIntLike ? 'bigint'
        : part.flags & F.ESSymbolLike ? 'symbol' : part.flags & F.Undefined ? 'undefined' : 'object';
    projectedGetters.set(decl, new Set(type.types.filter(nonCallable).map(tag)));
    return `optional<${fn}>`;
  }

  const acceptsUndefined = type => type === 'void' || Boolean(ctx.definedOf(type)) || Boolean(type?.startsWith('nullish<'));
  const bareReturns = new WeakSet();
  const BARE_RETURN_MARKER = ts.factory.createToken(K.UndefinedKeyword);

  function getterReturn(node, locals, result) {
    if (bareReturns.has(node)) {
      const inner = promisedOf(result);
      const value = inner === 'void' ? { kind: 'void' } : { kind: 'undefined', type: inner };
      return [{ kind: 'return', value: { kind: 'promisevalue', value } }];
    }
    const getter = ctx.currentFunction();
    if (!getter || !ts.isGetAccessorDeclaration(getter)) return;
    const callable = ctx.unionAt(result)?.members.find(ctx.funcOf);
    const projected = projectedGetters.has(getter);
    const type = getter.name.text === 'then' && checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(getter));
    const merged = type && type.isUnion() && type.types.filter(part => part.getCallSignatures().length).length > 1;
    if (!callable && !merged && !projected || ts.findAncestor(node, ts.isFunctionLike) !== getter) return;
    function branch(expression) {
      const bare = ctx.stripParens(expression);
      if (ts.isConditionalExpression(bare)) {
        const test = ctx.condition(bare.condition, locals);
        return [{ kind: 'if', test: test.ir, yes: branch(bare.whenTrue), no: branch(bare.whenFalse) }];
      }
      const type = ctx.typeAt(bare);
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) fail(bare, 'a then getter branch needs a known callable or non-callable type');
      const value = merged && (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare))
        ? ctx.handlerClosure(bare, locals, ctx.fnFromFunc(callable ?? ctx.definedOf(result) ?? result))
        : ctx.expression(bare, locals);
      if (!projected || type.getCallSignatures().length || type.isUnion?.() && type.types.some(part => part.getCallSignatures().length)) {
        return [{ kind: 'return', value: ctx.coerce(ctx.returned(value, bare), result, bare) }];
      }
      // Only callability matters. Even an object with its own then method
      // is discarded here, after its constructor and initializers run.
      const missing = { kind: 'undefined', type: result };
      if (!value.ir || ['literal', 'textliteral', 'void'].includes(value.ir.kind)) return [{ kind: 'return', value: missing }];
      return [{ kind: 'return', value: { kind: 'bind', name: ctx.receiverName(), value: value.ir, then: missing } }];
    }
    return branch(node.expression);
  }

  function checkGetterRead(node, getter) {
    const tags = projectedGetters.get(getter);
    if (!tags) return;
    let parent = node.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (!ts.isTypeOfExpression(parent)) fail(node, 'a mixed then getter can only be read by promise resolution or typeof');
    return tags;
  }

  // The projection preserves exactly one bit. A typeof query is valid when
  // all non-callable alternatives give the same answer to that query.
  function getterTypeof(value, subject, emit) {
    const answers = new Set([...value.thenTags].map(emit));
    if (answers.size !== 1) fail(subject, 'typeof cannot distinguish these non-callable then getter alternatives');
    const [no] = answers;
    const yes = emit('function');
    if (yes === no) return { kind: 'bind', name: ctx.receiverName(), value: value.ir, then: yes };
    const test = { kind: 'isundefined', value: value.ir, negate: true };
    if (yes.type === 'bool') return { ...test, negate: yes.value === 'true' };
    return { kind: 'conditional', test, yes, no };
  }

  // `Promise<T>` → `promise<T>` (`promise<void>` for `Promise<void>`); '' when T has no promise.
  function valueType(type) {
    if (!isPromiseType(type)) return undefined;
    let [argument] = checker.getTypeArguments(type) ?? [];
    // Inferred Promise<Thenable> (e.g. from .then) actually fulfills with
    // the recursively awaited value, never with the original receiver.
    if (argument && isThenable(argument) && !optionalThen(argument)) argument = checker.getAwaitedType(argument);
    if (!argument) return '';
    // A promise that never fulfills (`Promise<never>`, from `Promise.reject`) holds no value.
    // (`void | undefined`, from `task().catch(error => onError?.(error))`, is no value either.)
    if ((argument.isUnion() ? argument.types : [argument]).every(part =>
      part.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never))) return 'promise<void>';
    if (argument.flags & ts.TypeFlags.Any) return 'promise<dyn>';
    // A promise keeps its fulfillment after the resolving call has returned.
    // (A function is held as an owned function value.)
    const owned = ctx.ownedType(argument);
    const inner = ctx.fnOf(owned) ? ctx.toFunc(owned) : owned;
    // A type parameter instantiated with `undefined` or `void` (`X<undefined>` of a generic class).
    if (inner === 'unit' || inner === 'void') return 'promise<void>';
    return inner && holdable(inner) ? `promise<${inner}>` : '';
  }

  // Whether a promise can hold a value of the compiler type.
  function holdable(inner) {
    if (ctx.funcOf(inner)) return true;
    return !(['bytes', 'dataview', 'unit'].includes(inner) || ctx.hasFn(inner) || inner.startsWith('mut<')
      || inner.includes('promise<') || inner.includes('resolver<'));
  }

  // A plain value where a promise is expected (an async body that also returns promises): a
  // promise already resolved with it.
  function coerce(value, target, node) {
    const inner = promisedOf(target);
    const union = ctx.unionAt(ctx.definedOf(value.type) ?? value.type);
    if (union && node && !ts.isFunctionLike(node) && union.members.some(promisedOf) && eitherPromise(ctx.typeAt(node))) {
      // A value or a promise of one, where only one of them would do.
      if (inner) return eitherAdopted(value, union, target, node);
      if (!ctx.unionAt(ctx.definedOf(target) ?? target)?.members.some(promisedOf) && target !== 'dyn') fail(node, `a value that may be a promise used as ${target}`);
    }
    if (!inner) return undefined;
    // `Promise.reject(error)` is a promise of any type.
    if (value.ir?.kind === 'promisereject') return { ...value.ir, type: target };
    if (promisedOf(value.type)) return adoptedReturns.has(node) ? promiseView(value, target, node) : undefined;
    // `return find(name)?.text()`: the promise, or one that holds `undefined`.
    const pending = ctx.definedOf(value.type);
    if (promisedOf(pending ?? '') && adoptedReturns.has(node) && !(checker.getTypeAtLocation(node).types ?? []).some(part => part.flags & ts.TypeFlags.Null)
        && (inner === 'void' || ctx.definedOf(inner) || ctx.nullishOf(inner))) {
      const name = ctx.receiverName();
      const input = { kind: 'variable', name };
      const given = { type: pending, ir: { kind: 'unwrap', value: input } };
      const set = pending === target ? given.ir : promiseView(given, target, node);
      if (set) {
        return { kind: 'bind', name, value: value.ir, then: { kind: 'conditional', test: { kind: 'isundefined', value: input, negate: false },
          yes: { kind: 'promisevalue', value: inner === 'void' ? { kind: 'void' } : { kind: 'undefined', type: inner, annotated: true } }, no: set } };
      }
    }
    if (inner === 'void') {
      if (value.ir?.kind !== 'void' && !(value.type === 'undefined' && !value.null) && value.type !== 'unit') {
        fail(node, `expected ${target}, got ${value.type}`);
      }
      return { kind: 'promisevalue', value: { kind: 'void' } };
    }
    return { kind: 'promisevalue', value: ctx.coerce(value, inner, node) };
  }

  // A promise where a promise of a wider type is expected (`const p: Promise<number |
  // undefined> = load()`): JavaScript uses the very same promise, so this is a view of it
  // (`Promise::seen_as`) converting the value each reaction receives. Only conversions that
  // keep the value's identity qualify: of primitives and class instances, and into an
  // optional. Undefined for any other pair.
  function seenAs(value, target, node, selected = false) {
    const from = promisedOf(value.type);
    const to = promisedOf(target);
    if (!from || !to || from === to || from === 'void' || to === 'void') return undefined;
    const plain = type => /^(f64|text|bool|bigint|symbol|undefined|optionalnumber|optionaltext)$/u.test(type)
      || /^(optional|nullish)<(f64|text|bool|bigint|symbol)>$/u.test(type);
    const optional = [`optional<${from}>`, `nullish<${from}>`, from === 'f64' ? 'optionalnumber' : from === 'text' ? 'optionaltext' : ''].includes(to);
    // Other values (records, arrays) convert where nothing else holds the promise, and the view
    // converts them once, so each reaction receives the same object.
    // (A union whose every member is a primitive or an object held by a handle.)
    const present = ctx.nullishOf(from) ?? ctx.definedOf(from) ?? from;
    const handle = member => /^(?:class<[^<>]*>|date|host<(?:buffer|arraybuffer|view_\w+)>)$/u.test(member);
    const handles = ctx.unionOf(present)?.every(member => plain(member) || handle(member));
    const once = !(plain(from) || handle(from) || optional || handles);
    if (once && !selected && !(node && freshPromise(node))) return undefined;
    // (A result chosen by a type parameter may be an array the package keeps: a shared handle.)
    if (selected && ctx.isCollection(to)) {
      ctx.failShared(node, ctx.shareableKind(to), 'an array a promise fulfills with cannot be read as one kind of several, as JavaScript would share it');
    }
    const name = ctx.receiverName();
    const checked = node && checker.getAwaitedType(ctx.typeAt(node));
    // (A value only the view holds: it moves into the converted one.)
    const ir = once && ctx.isCollection(from) ? { kind: 'copy', name } : { kind: 'variable', name };
    const converted = ctx.coerce({ type: from, ir, checked, moved: once }, to, node);
    return { kind: 'promisethen', type: target, input: value.ir, seen: true, once,
      fulfilled: { kind: 'detached', params: [{ name, type: from }], result: to, body: [{ kind: 'return', value: converted }] } };
  }

  // Whether nothing but this expression holds the promise it gives, or the value that promise
  // fulfills with: a call of an async function (every method of that name) returning new
  // objects, or a `const` of one used only here.
  const freshFunctions = new Map();
  function freshPromise(node) {
    const bare = ctx.stripParens(node);
    if (ts.isIdentifier(bare)) {
      const symbol = checker.getSymbolAtLocation(bare);
      const declaration = symbol?.valueDeclaration;
      const owner = declaration && ts.getContainingFunction(declaration);
      if (!owner || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)
          || !declaration.initializer || usesOf(owner, declaration).length !== 1) return false;
      // A use in a loop or closure the declaration is outside of runs more than once.
      for (let at = bare; at !== declaration.parent.parent.parent; at = at.parent) {
        if (ts.isFunctionLike(at) || ts.isIterationStatement(at, false)) return false;
      }
      return freshPromise(declaration.initializer);
    }
    if (!ts.isCallExpression(bare)) return false;
    const callee = ctx.stripParens(bare.expression);
    if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) return freshFunction(callee);
    const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    const resolved = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = resolved?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isFunctionDeclaration(declaration)) return freshFunction(checker.getResolvedSignature(bare)?.declaration ?? declaration);
    if (ts.isVariableDeclaration(declaration)) {
      return Boolean(declaration.parent.flags & ts.NodeFlags.Const) && freshFunction(declaration.initializer);
    }
    if (!ts.isMethodDeclaration(declaration)) return false;
    // An override could be the method called.
    const name = declaration.name.getText();
    return ctx.sourceFiles().every(file => {
      let all = true;
      (function scan(child) {
        if (!all) return;
        if ((ts.isMethodDeclaration(child) || ts.isPropertyAssignment(child) || ts.isPropertyDeclaration(child))
            && child.name.getText() === name && !(ts.isMethodDeclaration(child) && freshFunction(child))) all = false;
        else ts.forEachChild(child, scan);
      })(file);
      return all;
    });
  }

  function usesOf(owner, declaration) {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const uses = [];
    (function scan(child) {
      if (ts.isIdentifier(child) && child !== declaration.name
          && (ts.isShorthandPropertyAssignment(child.parent)
            ? checker.getShorthandAssignmentValueSymbol(child.parent) : checker.getSymbolAtLocation(child)) === symbol) {
        uses.push(child);
      }
      ts.forEachChild(child, scan);
    })(owner);
    return uses;
  }

  // Whether every value an async function returns is new: a literal, a fresh promise's value, or
  // a local it only fills (`const items = []; items.push(x); return items;`).
  function freshFunction(fn) {
    if (!fn?.body || !isAsync(fn)) return false;
    if (freshFunctions.has(fn)) return freshFunctions.get(fn);
    freshFunctions.set(fn, true); // A recursive call is fresh if the other returns are.
    const fresh = node => {
      const value = ctx.stripParens(node);
      if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)
          || ts.isLiteralExpression(value) || ts.isTemplateExpression(value)
          || value.kind === K.NullKeyword || ts.isIdentifier(value) && value.text === 'undefined') return true;
      if (ts.isConditionalExpression(value)) return fresh(value.whenTrue) && fresh(value.whenFalse);
      if (ts.isAwaitExpression(value)) return freshPromise(value.expression);
      if (ts.isCallExpression(value)) return freshPromise(value);
      if (!ts.isIdentifier(value)) return false;
      const symbol = checker.getSymbolAtLocation(value);
      const declaration = symbol?.valueDeclaration;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
          || !(declaration.parent.flags & ts.NodeFlags.Const) || ts.getContainingFunction(declaration) !== fn
          || !fresh(declaration.initializer)) return false;
      return usesOf(fn, declaration).every(use => ts.getContainingFunction(use) === fn
        && (ts.isReturnStatement(use.parent)
          || (ts.isPropertyAccessExpression(use.parent) || ts.isElementAccessExpression(use.parent))
            && use.parent.expression === use));
    };
    let all = !ts.isBlock(fn.body) ? fresh(fn.body) : true;
    if (ts.isBlock(fn.body)) {
      (function scan(child) {
        if (!all || ts.isFunctionLike(child) || ts.isClassLike(child)) return;
        if (ts.isReturnStatement(child)) all = !child.expression || fresh(child.expression);
        else ts.forEachChild(child, scan);
      })(fn.body);
    }
    freshFunctions.set(fn, all);
    return all;
  }

  // Whether a type is a value or a promise (`number | Promise<number>`).
  function eitherPromise(type) {
    return Boolean(type?.isUnion?.()) && type.types.some(isPromiseType) && !type.types.every(isPromiseType);
  }

  // Such a value, returned where promises are adopted: its promise, or one that holds the value
  // and takes no job more than the value would.
  function eitherAdopted(value, union, target, node) {
    const name = ctx.receiverName();
    const input = { kind: 'variable', name };
    const optional = value.type !== union.type;
    const held = optional ? { kind: 'unwrap', value: input } : input;
    const arm = type => {
      const ir = { kind: 'union', op: 'get', value: held, type };
      if (!promisedOf(type)) return { kind: 'promisevalue', value: ctx.coerce({ type, ir }, promisedOf(target), node) };
      return type === target ? ir : promiseView({ type, ir }, target, node) ?? fail(node, `returning a value that may be a promise as ${target} is unsupported`);
    };
    let then = union.members.slice(0, -1).reduceRight((no, type) => ({ kind: 'conditional',
      test: { kind: 'union', op: 'is', value: held, type }, yes: arm(type), no }), arm(union.members.at(-1)));
    if (optional) {
      if (value.type !== `optional<${union.type}>` || ctx.definedOf(promisedOf(target)) === undefined) {
        fail(node, `returning a value that may be a promise as ${target} is unsupported`);
      }
      then = { kind: 'conditional', test: { kind: 'isundefined', value: input, negate: false },
        yes: { kind: 'promisevalue', value: { kind: 'undefined', type: promisedOf(target) } }, no: then };
    }
    return { kind: 'bind', name, value: value.ir, then };
  }

  // The values a `then` or `catch` handler returns where the derived promise holds a wider
  // value than they promise: only adopted, so a view of them (`promiseView`) is returned.
  const adoptedReturns = new WeakSet();

  // `value`, a promise a handler returns, seen as `target`, a promise of a wider value
  // (`load().catch(async (e: Error) => e.message.length)` of a `Promise<string>`): the derived
  // promise adopts `value` itself, with the same jobs, and passes its value on converted.
  function promiseView(value, target, node) {
    const from = promisedOf(value.type);
    const to = promisedOf(target);
    if (!from || !to || from === to || to === 'void') return undefined;
    if (from === 'void') {
      // `async () => {}` where a `T | void` is expected: a promise of `undefined`.
      if (!acceptsUndefined(to)) return undefined;
      if (!(ts.isFunctionLike(node) ? returnsUndefined(node, new Set()) : fulfillsUndefined(node))) fail(node, VOID_VALUE);
      return { kind: 'promisethen', type: target, input: value.ir, view: true, fulfilled: { kind: 'detached', params: [], result: to,
        body: [{ kind: 'return', value: ctx.coerce({ type: 'undefined', ir: null }, to, node) }] } };
    }
    const name = ctx.receiverName();
    const checked = checker.getAwaitedType(ts.isFunctionLike(node) ? returnTypeOf(node) : ctx.typeAt(node));
    const converted = ctx.coerce({ type: from, ir: { kind: 'variable', name }, checked }, to, node);
    return { kind: 'promisethen', type: target, input: value.ir, view: true,
      fulfilled: { kind: 'detached', params: [{ name, type: from }], result: to, body: [{ kind: 'return', value: converted }] } };
  }

  // `return c ? load() : { a: 1 }` of a promise in one arm and a value in the other, as
  // `if (c) return load(); else return { a: 1 };`.
  function mixedArms(node, locals, result) {
    node = ctx.stripParens(node);
    if (!ts.isConditionalExpression(node)) return undefined;
    const kinds = arm => {
      arm = ctx.stripParens(arm);
      return ts.isConditionalExpression(arm) ? [...kinds(arm.whenTrue), ...kinds(arm.whenFalse)] : [isPromiseType(ctx.typeAt(arm))];
    };
    const found = kinds(node);
    if (!found.includes(true) || !found.includes(false)) return undefined;
    const lower = arm => {
      const bare = ctx.stripParens(arm);
      if (ts.isConditionalExpression(bare)) {
        const test = ctx.condition(bare.condition, locals);
        if (test.type !== 'bool') fail(bare.condition, 'conditional requires a boolean test');
        return { kind: 'conditional', test: test.ir, yes: lower(bare.whenTrue), no: lower(bare.whenFalse) };
      }
      adoptedReturns.add(arm);
      return returnedThenable(arm, locals, result) ?? ctx.coerce(ctx.returned(ctx.expression(arm, locals), arm), result, arm);
    };
    return lower(node);
  }

  // The values a function that adopts what it returns returns (see `adoptedReturns`).
  function markAdoptedReturns(fnNode) {
    const values = ts.isBlock(fnNode.body) ? returnsOf(fnNode.body).map(statement => statement.expression) : [fnNode.body];
    for (const value of values) if (value) adoptedReturns.add(value);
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
    // A computed import contributes any to the tuple, so even arithmetic
    // on a selected export can be typed as any. A declared primitive handler
    // result is checked by lowering its returns and needs no adoption job.
    if (ctx.importGroups.has(fnNode.parameters[0]) && returnTypeOf(fnNode).flags & ts.TypeFlags.Primitive) return false;
    const promised = node => {
      node = ctx.stripParens(node);
      if (ts.isConditionalExpression(node) && isAsync(fnNode)) return promised(node.whenTrue) || promised(node.whenFalse);
      return isPromiseType(ctx.typeAt(node)) || isThenable(ctx.typeAt(node)) || eitherPromise(ctx.typeAt(node));
    };
    if (!ts.isBlock(fnNode.body)) return promised(fnNode.body);
    return returnsOf(fnNode.body).some(statement => statement.expression && promised(statement.expression));
  }

  // The statements of a body lowered to return `result`.
  function bodyStatements(fnNode, scope, result) {
    const body = fnNode.body;
    if (ts.isBlock(body)) {
      const inner = promisedOf(result);
      const bares = inner ? returnsOf(body).filter(statement => !statement.expression) : [];
      if (bares.length) {
        if (!acceptsUndefined(inner)) fail(bares[0], 'expected a return value');
        for (const statement of bares) {
          bareReturns.add(statement);
          statement.expression = BARE_RETURN_MARKER;
        }
      }
      try {
        const lowered = ctx.lowerList(body.statements, scope, result);
        if (result === 'void' && lowered.at(-1)?.kind === 'return') lowered.pop();
        return lowered;
      } finally {
        for (const statement of bares) {
          statement.expression = undefined;
          bareReturns.delete(statement);
        }
      }
    }
    if (result === 'void') return ctx.updateIr(body, scope);
    // `id => cache[id] ??= load(id)`: the assignment, then the value.
    const settled = ctx.settleLogical(body, scope);
    if (settled.length) return [...settled, { kind: 'return', value: ctx.coerce(ctx.returned(ctx.expression(body, scope), body), result, body) }];
    const adopted = returnedThenable(body, scope, result);
    if (adopted) return [{ kind: 'return', value: adopted }];
    if (promisedOf(result) === 'void' && !isPromiseType(ctx.typeAt(body)) && !eitherPromise(ctx.typeAt(body))) {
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
    if (adopt) markAdoptedReturns(fnNode);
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

  // Whether the function being lowered assigns a local's name again (`x = ...`, `x++`), rather
  // than only changing what it holds.
  function assignedAgain(symbol) {
    let written = false;
    (function scan(node) {
      if (written) return;
      if (ts.isIdentifier(node) && ctx.referenced(node) === symbol && ts.isAssignmentTarget(node)) written = true;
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
          // Borrowed bytes would be a copy: the program's byte arrays are shared handles instead.
          if (local.type === 'bytes' || local.type === 'dataview') {
            ctx.failShared(node, ctx.shareableKind(local.type), `${what} cannot capture the borrowed bytes ${node.text}`);
          }
          // Stored closures (including iterator methods) share reassigned locals via cells.
          const reassigned = !local.cell && local.mutable && assignedAgain(symbol) && !iterationBinding(symbol, local, fnNode);
          // A value changed in place (not assigned again) is seen by every closure where it is
          // held by a handle (a dynamic object or array is one); else its kind must become one.
          const changed = ctx.pushedArrays().has(symbol) || !local.cell && local.mutable && changes(symbol, local);
          const shared = ctx.sharedHandle(local.type) || local.type.startsWith('class<') || ctx.sharedRecord(local.type)
            || (ctx.definedOf(local.type) ?? local.type) === DYN;
          if (reassigned || changed && !shared && !iterationBinding(symbol, local, fnNode)) {
            const kind = !reassigned ? ctx.shareableKind(local.type) : undefined;
            ctx.failShared(node, kind, `${what} cannot capture ${node.text}, which changes (JavaScript would share the variable)`);
          }
          // (The streams runtime's chunk parameters hold chunks it owns; see `streamsRuntimeCall`.)
          if (local.parameter && ctx.isComposite(local.type) && !ctx.sharedRecord(local.type) && !isAsync(ctx.currentFunction()) && !streamsRuntime(fnNode)) {
            // Held by a shared handle, the callback and the caller see the same object.
            // (An object no code of the program changes, down to its fields, may as well be a copy.)
            const kind = changeableKind(local.type);
            if (kind) ctx.failShared(node, kind === true ? undefined : kind, `${what} cannot capture the parameter ${node.text}: its caller may change it later`);
          }
        }
      }
      ts.forEachChild(node, scan);
    })(fnNode.body);
  }

  // The collection kind in a value that code may change without the value's holder seeing it (`true`
  // for one that cannot be a shared handle), or undefined where nothing in it changes. (An object
  // whose fields the program writes is a handle: see `findSharedRecords` in src/transpile.mjs.)
  function changeableKind(type, seen = new Set()) {
    type = ctx.definedOf(type) ?? ctx.nullishOf(type) ?? type;
    if (seen.has(type) || ctx.sharedHandle(type) || ctx.sharedRecord(type)) return undefined;
    seen.add(type);
    if (/^record</u.test(type)) {
      for (const field of ctx.recordFields(type)) {
        const kind = changeableKind(field.type, seen);
        if (kind) return kind;
      }
      return undefined;
    }
    const union = ctx.unionAt(type);
    if (union) return union.members.map(member => changeableKind(member, seen)).find(Boolean);
    if (type === DYN || ctx.funcOf(type) || type.startsWith('class<') || ctx.unionPrimitives.includes(type)) return undefined;
    return ctx.shareableKind(type) ?? true;
  }

  // A composite argument to an async call is copied into its promise: it must be a fresh value
  // or a local nothing changes (JavaScript would share it).
  function checkAsyncArguments(args, locals) {
    for (const arg of args) {
      // Where JavaScript shares what the call would copy, the program's collections of this
      // kind are held as shared handles instead (a handle is not composite).
      const refuse = (message, kind = ctx.shareableKind(ctx.valueType(ctx.typeAt(arg)))) => ctx.failShared(arg, kind === true ? undefined : kind, message);
      // A module namespace passes its module's number.
      if (ctx.namespaceArgument(arg)) continue;
      const type = ctx.valueType(ctx.typeAt(arg));
      // An async function owns a copy of its Uint8Array arguments too.
      // (An object whose fields change is held by a handle: the call shares it.)
      if (!type || !ctx.isComposite(type) && type !== 'bytes' || ctx.sharedRecord(type)) continue;
      let base = ctx.stripParens(arg);
      while (ts.isNonNullExpression(base) || ts.isAsExpression(base)) base = ctx.stripParens(base.expression);
      if (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
        // (An object no code of the program changes, down to its fields, may as well be a copy.)
        const kind = changeableKind(type);
        if (ctx.dataRoot(base) || !kind) continue;
        refuse('an async call copies this argument, which JavaScript would share with the field it is read from; pass a copy (for example [...x])', kind);
      }
      if (!ts.isIdentifier(base)) continue;
      const symbol = checker.getSymbolAtLocation(base);
      const local = symbol && locals.get(symbol);
      if (!local) {
        if (ctx.dataRoot(base)) continue;
        refuse('an async call copies this argument, which JavaScript would share; pass a copy (for example [...x])');
      }
      const kind = local.parameter && !isAsync(ctx.currentFunction()) && changeableKind(type);
      if (kind) refuse('an async call copies this parameter, which its caller may still change; pass a copy (for example [...x])', kind);
      if (local.mutable && changes(symbol, local) || ctx.pushedArrays().has(symbol)) {
        refuse('an async call copies this argument, which changes later; pass a copy (for example [...x])');
      }
    }
  }

  // Keep the original primitive or error object through every rejection and adoption.
  let symbolReason = false;
  function primitiveReason(type, value) {
    if (type === 'symbol') symbolReason = true;
    ctx.notePrimitiveReason();
    return { kind: 'primitivereason', value };
  }

  function errorOptionsCause(optNode, locals) {
    if (!optNode || ctx.isUndefined(optNode)) return undefined;
    const obj = ctx.stripParens(optNode);
    if (ts.isConditionalExpression(obj)) {
      const test = ctx.condition(obj.condition, locals).ir;
      const toOpt = branch => {
        const value = errorOptionsCause(branch, locals);
        if (!value) return { kind: 'undefined', type: 'optional<error>' };
        return value.optional ? value.ir : { kind: 'some', value };
      };
      return { optional: true, ir: { kind: 'conditional', test, yes: toOpt(obj.whenTrue), no: toOpt(obj.whenFalse) } };
    }
    if (ctx.isErrorOptions(checker.getTypeAtLocation(obj)) && !ts.isObjectLiteralExpression(obj)) {
      return { optional: true, ir: ctx.expression(obj, locals).ir };
    }
    if (!ts.isObjectLiteralExpression(obj)) fail(optNode, 'Error options must be an object literal');
    let cause;
    for (const prop of obj.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;
        if (key !== 'cause') fail(prop, 'only the `cause` Error option is supported');
        cause = errorValue(prop.initializer, locals, 'cause');
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        if (prop.name.text !== 'cause') fail(prop, 'only the `cause` Error option is supported');
        // (The name of a shorthand property stands for the property; its value is the binding.)
        const scope = new Map(locals);
        const binding = locals.get(checker.getShorthandAssignmentValueSymbol(prop));
        if (binding) scope.set(checker.getSymbolAtLocation(prop.name), binding);
        cause = errorValue(prop.name, scope, 'cause');
      } else {
        fail(prop, 'only the `cause` Error option is supported');
      }
    }
    return cause;
  }

  // `new Error(...)`, or `Error(...)`, which makes the same error.
  function newError(bare, locals) {
    if (!(ts.isNewExpression(bare) || ts.isCallExpression(bare) && !bare.questionDotToken) || !ts.isIdentifier(bare.expression)
        || !ALL_ERRORS.includes(bare.expression.text) || !ctx.builtin(bare.expression)) return undefined;
    const args = bare.arguments ?? [];
    if (bare.expression.text === 'AggregateError') {
      if (args.length < 1 || args.length > 3) fail(bare, 'AggregateError takes errors, an optional message and optional options');
      const errsNode = ctx.stripParens(args[0]);
      let errorsIr;
      if (ts.isArrayLiteralExpression(errsNode)) {
        const items = errsNode.elements.map(el => {
          if (ts.isSpreadElement(el)) fail(el, 'spread in AggregateError errors is unsupported');
          return errorValue(el, locals, 'throw');
        });
        errorsIr = { kind: 'arrayliteral', type: 'array<error>', items };
      } else {
        const lowered = ctx.expression(errsNode, locals);
        if (lowered.type !== 'array<error>') fail(args[0], 'AggregateError errors must be an array of errors');
        // The constructor makes its own array of the elements.
        errorsIr = { kind: 'arrayconcat', type: 'array<error>', parts: [lowered.ir] };
      }
      const message = args.length >= 2 && !ctx.isUndefined(args[1])
        ? ctx.expression(args[1], locals)
        : { type: 'text', ir: { kind: 'textliteral', units: [] } };
      if (message.type !== 'text') fail(args[1], 'error message must be a string');
      const cause = args.length >= 3 ? errorOptionsCause(args[2], locals) : undefined;
      const causeIr = cause?.optional ? cause.ir : cause;
      return { kind: 'newerror', name: 'AggregateError', message: message.ir, errors: errorsIr, ...(causeIr ? { cause: causeIr } : {}),
        ...omitted(args[1]) };
    }
    if (bare.expression.text === 'SuppressedError') {
      // `new SuppressedError(error, suppressed, message?)`.
      if (args.length < 2 || args.length > 3 || args.some(ts.isSpreadElement)) {
        fail(bare, 'SuppressedError takes an error, a suppressed error and an optional message');
      }
      const items = [errorValue(args[0], locals, 'throw'), errorValue(args[1], locals, 'throw')];
      const message = args.length === 3 && !ctx.isUndefined(args[2])
        ? ctx.expression(args[2], locals)
        : { type: 'text', ir: { kind: 'textliteral', units: [] } };
      if (message.type !== 'text') fail(args[2], 'error message must be a string');
      return { kind: 'newerror', name: 'SuppressedError', message: message.ir,
        errors: { kind: 'arrayliteral', type: 'array<error>', items }, ...omitted(args[2]) };
    }
    if (args.length > 2) fail(bare, 'Error constructor takes at most a message and options');
    const message = args.length >= 1 && !ctx.isUndefined(args[0])
      ? ctx.expression(args[0], locals)
      : { type: 'text', ir: { kind: 'textliteral', units: [] } };
    if (message.type === 'optionaltext' && args.length === 1) {
      // A message that may be undefined: the error then has no own one.
      const name = ctx.receiverName();
      const given = { kind: 'variable', name };
      const made = { kind: 'newerror', name: bare.expression.text };
      return { kind: 'bind', name, value: message.ir, then: { kind: 'conditional', test: { kind: 'isundefined', value: given, negate: false },
        yes: { ...made, message: { kind: 'textliteral', units: [] }, omitted: true }, no: { ...made, message: { kind: 'unwrap', value: given } } } };
    }
    if (message.type !== 'text') fail(args[0], 'error message must be a string');
    const cause = args.length >= 2 ? errorOptionsCause(args[1], locals) : undefined;
    const causeIr = cause?.optional ? cause.ir : cause;
    const coded = nodeErrorCode(bare);
    if (coded) {
      const [plain, code] = coded;
      return { kind: 'newerror', name: `${plain ? 'PlainCoded' : 'Coded'}:${code}:${bare.expression.text}`, message: message.ir };
    }
    return { kind: 'newerror', name: bare.expression.text, message: message.ir, ...(causeIr ? { cause: causeIr } : {}), ...omitted(args[0]) };
  }

  // The constructor defines an own `message` only when it is given one that is not undefined.
  const omitted = message => !message || ctx.isUndefined(message) ? { omitted: true } : {};

  // The streams runtime (src/streams-runtime.ts) makes Node.js's internal errors in functions
  // named for their code (`__tsrError_ERR_INVALID_STATE`): the error they build has that code,
  // shown in its string (`TypeError [ERR_INVALID_STATE]: ...`). One built in a function named
  // `__tsrPlainError_<code>` has the code without showing it, as Node.js's WebIDL errors. A
  // numbered suffix (`__tsrError_ERR_INVALID_STATE_2`) tells apart functions of one code.
  // Returns [plain, code], or undefined.
  function nodeErrorCode(node) {
    let top = node;
    while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
    const match = ts.isFunctionDeclaration(top) && /^__tsr(Plain)?Error_(ERR_[A-Z_]+?|ABORT_ERR)(?:_\d+)?$/u.exec(top.name?.text ?? '');
    return match ? [Boolean(match[1]), match[2]] : undefined;
  }

  function errorValue(node, locals, operation = 'reject') {
    if (!node || ctx.isUndefined(node)) {
      ctx.notePrimitiveReason();
      return { kind: 'primitivereason', value: { kind: 'void' }, null: Boolean(node && ctx.stripParens(node).kind === K.NullKeyword) };
    }
    const bare = ctx.stripParens(node);
    // `throw c ? error : null`: each arm is a reason of its own.
    if (ts.isConditionalExpression(bare) && ctx.valueType(ctx.typeAt(bare)) !== 'error') {
      const test = ctx.condition(bare.condition, locals);
      if (test.type === 'bool') {
        return { kind: 'conditional', test: test.ir, yes: errorValue(bare.whenTrue, locals, operation),
          no: errorValue(bare.whenFalse, locals, operation) };
      }
    }
    // `throw wrap?.(error) ?? error`: the Error, or where there is none the other reason.
    if (ts.isBinaryExpression(bare) && bare.operatorToken.kind === K.QuestionQuestionToken
        && ctx.definedOf(ctx.valueType(ctx.typeAt(bare.left)) ?? '') === 'error' && !ctx.nullishOf(ctx.valueType(ctx.typeAt(bare.left)))) {
      const left = ctx.expression(bare.left, locals);
      if (ctx.definedOf(left.type) === 'error' && !ctx.nullishOf(left.type)) {
        const name = ctx.receiverName();
        const held = { kind: 'variable', name };
        return { kind: 'bind', name, value: left.ir, then: { kind: 'conditional', test: { kind: 'isundefined', value: held, negate: false },
          yes: errorValue(bare.right, locals, operation), no: { kind: 'unwrap', value: held } } };
      }
    }
    const forwarded = ctx.rejectionReason(bare, locals);
    if (forwarded) return forwarded;
    const dom = ctx.domException?.(bare, locals);
    if (dom) return { kind: 'newerror', name: dom.name, message: dom.message };
    const built = newError(bare, locals);
    if (built) return built;
    const type = ctx.valueType(ctx.typeAt(bare));
    if (type === 'error') {
      const value = ctx.expression(bare, locals);
      // (`e as Error` of an `unknown` value: the reason is the value itself, whatever it is.)
      return value.type === 'dyn' ? primitiveReason(value.type, value.ir) : value.ir;
    }
    // `Error | undefined` (or `| null`) given where a reason is: the Error, or the empty value.
    const optional = ctx.optionalError(bare, locals);
    if (optional) return optional;
    if (['text', 'f64', 'bool', 'bigint', 'symbol'].includes(type)) {
      return primitiveReason(type, ctx.expression(bare, locals).ir);
    }
    if (ctx.dataReasonType(type, bare, locals)) {
      const value = ctx.dataReason(bare, locals);
      return primitiveReason(value.type, value.ir);
    }
    if (ctx.fnOf(type) || ctx.funcOf(type)) return ctx.functionReason(bare, locals, operation);
    if (type?.startsWith('class<')) {
      const value = ctx.expression(bare, locals);
      if (!ctx.errorRoot() || value.type !== `class<${ctx.errorRoot().name}>`) return ctx.instanceReason(node, value, operation);
      return { kind: 'errorobject', value: value.ir };
    }
    const subject = operation === 'throw' ? 'a thrown value' : 'a rejection reason';
    fail(node, subject + ' must be a string, number, boolean, null, undefined, bigint, symbol, a caught reason or an Error');
  }

  // Whether a function expression reads its own name (which nothing else can see).
  function ownNameRead(fnNode) {
    const symbol = fnNode.name && checker.getSymbolAtLocation(fnNode.name);
    const reads = node => ts.isIdentifier(node) && node !== fnNode.name && node.text === fnNode.name.text
      && checker.getSymbolAtLocation(node) === symbol || ts.forEachChild(node, reads);
    return Boolean(fnNode.name && reads(fnNode));
  }

  function plainFunction(fnNode, what, allowRest = false, method = false) {
    fnNode = ctx.stripParens(fnNode);
    if (!(method && ts.isMethodDeclaration(fnNode)) && !ts.isArrowFunction(fnNode) && !(ts.isFunctionExpression(fnNode) && !ownNameRead(fnNode))) {
      fail(fnNode, `${what} must be an arrow function or a function expression that does not refer to itself by name`);
    }
    if (fnNode.asteriskToken || fnNode.typeParameters?.length) fail(fnNode, `${what} cannot be a generator or generic`);
    if (fnNode.parameters.some(param => !ts.isIdentifier(param.name) && !ctx.importGroups.has(param) || param.initializer || param.dotDotDotToken && !allowRest
        || param.questionToken)) {
      fail(fnNode, `${what} parameters must be plain names`);
    }
    return fnNode;
  }

  function returnTypeOf(fnNode) {
    const signature = checker.getSignatureFromDeclaration(fnNode);
    return signature && checker.getReturnTypeOfSignature(signature);
  }

  // The dynamic value a callback's parameter typed `any` holds.
  function anyValue(fnNode, param, value, what) {
    const received = anyCallbacks.receivedType(fnNode);
    const refuse = reason => fail(param, `${what} parameter typed any cannot hold this value`
      + `${received ? ' (' + checker.typeToString(received.type) + ')' : ''}: ${reason}; annotate the parameter with the value's type`);
    if (!received) {
      if (!ctx.dynamicPrimitive(value.type) || ctx.definedOf(value.type)) refuse('only strings, numbers and booleans can be read as any here');
      return ctx.coerce(value, 'dyn', param);
    }
    let boxed;
    try {
      boxed = ctx.boxCopy(value, received.type, param);
    } catch (error) {
      // An error with details of its own asks for another lowering.
      if (Object.keys(error).length) throw error;
    }
    if (!boxed) {
      refuse('only strings, numbers, booleans, and records and arrays of them that the program does not share and change can be read as any');
    }
    // (A dynamic value holds a class instance or a Date itself: nothing is copied.)
    if (!ctx.dynamicPrimitive(value.type) && !ctx.dynamicHeld(value.type)) {
      const problem = anyCallbacks.copyProblem(fnNode, param, received);
      if (problem) refuse(`the callback ${problem}, and JavaScript would share the object`);
    }
    return boxed;
  }

  // A callback that runs later: `{ kind: 'detached', params, result, body }`. `params` are the
  // value types it receives ('error' for a rejection reason); `result` what it returns, or
  // `adoptAs` (a promise type) when it returns promises.
  function detached(fnNode, locals, params, result, what, adoptAs, allowRest = false) {
    const passed = resolverValue(fnNode, locals, params, result, adoptAs);
    if (passed) return passed;
    fnNode = plainFunction(fnNode, what, allowRest);
    if (fnNode.parameters.length > params.length) fail(fnNode.parameters[params.length], `${what} takes too many parameters`);
    checkCaptures(fnNode, locals, what);
    const scope = new Map(locals);
    // A value of a kind the program shares, from a promise of the plain kind (a host result, a
    // new value): the callback holds it in a new handle.
    const wrapped = [];
    // import().then(m => ...) receives a static namespace. The promise carries
    // only the time of settlement and the callback reads live module bindings.
    const declared = fnNode.parameters.filter(param => {
      const symbol = checker.getSymbolAtLocation(param.name);
      return !ctx.namespaceImports.has(symbol) || ctx.namespaceImports.get(symbol)?.choices;
    }).map((param, index) => {
      const type = params[index];
      if (ctx.namespaceImports.get(checker.getSymbolAtLocation(param.name))?.choices) {
        return { name: ctx.bindLocal(param.name, { type, mutable: false }, scope).name, type };
      }
      if (ctx.importGroups.has(param)) {
        if (ts.isIdentifier(param.name)) return { name: ctx.bindLocal(param.name, { type, mutable: false }, scope).name, type };
        const name = ctx.receiverName();
        wrapped.push(...ctx.tuplePattern(param.name, { type, ir: { kind: 'variable', name } }, false, scope, ctx.importGroups.get(param).slots));
        return { name, type };
      }
      if (type === 'error') {
        return { name: ctx.bindLocal(param.name, { type: 'caught', caught: true }, scope).name, type: 'error' };
      }
      const actual = ctx.valueType(checker.getTypeAtLocation(param.name));
      // Host reads deliver owned byte vectors. Other reactions can still see
      // the same promise result, so the callback only borrows those bytes.
      if (actual === 'bytes' && type === 'typed<u8>') {
        return { name: ctx.bindLocal(param.name, { type, mutable: false, parameter: true }, scope).name, type };
      }
      if (actual !== type && actual && ctx.sharedHandle(actual) && ctx.unshared(actual) === type) {
        const name = `__tsr_plain_${index}`;
        const bound = ctx.bindLocal(param.name, { type: actual, mutable: false }, scope).name;
        wrapped.push({ kind: 'let', name: bound, type: actual, mutable: false,
          value: ctx.newHandle({ kind: 'variable', name }, actual) });
        return { name, type };
      }
      // `(value: any) => ...`: the callback reads the value as a dynamic one.
      if (actual !== type && param.type?.kind === ts.SyntaxKind.AnyKeyword) {
        const name = `__tsr_plain_${index}`;
        const bound = ctx.bindLocal(param.name, { type: 'dyn', mutable: false }, scope).name;
        wrapped.push({ kind: 'let', name: bound, type: 'dyn', mutable: false,
          value: anyValue(fnNode, param, { type, ir: { kind: 'variable', name } }, what) });
        return { name, type };
      }
      if (actual !== type) fail(param, `${what} parameter has type ${actual ?? 'unsupported'}, expected ${type}`);
      const { name } = ctx.bindLocal(param.name, { type, mutable: false }, scope);
      const assigned = ctx.assignedParameter(fnNode, param, scope);
      if (assigned) wrapped.push(assigned.statement);
      return { name: assigned?.input ?? name, type };
    });
    let returns = result;
    if (isAsync(fnNode)) {
      const type = valueType(returnTypeOf(fnNode));
      if (!type) fail(fnNode, `unsupported async ${what}`);
      // A handler promising a narrower value than the derived promise holds: a view of its
      // promise.
      const widened = adoptAs && type !== adoptAs && promisedOf(adoptAs) !== 'void'
        && (promisedOf(type) !== 'void' || acceptsUndefined(promisedOf(adoptAs)));
      if (!widened && (adoptAs ? type !== adoptAs : type !== result && result !== 'void')) fail(fnNode, `${what} result type does not match`);
      let ir = ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, type, wrapped, false));
      if (widened) {
        ir = promiseView({ type, ir }, adoptAs, fnNode);
        return { kind: 'detached', params: declared, result: adoptAs, body: [{ kind: 'return', value: ir }] };
      }
      // A callback whose result is ignored (a timer's) discards the promise.
      const body = result === 'void' && !adoptAs ? [{ kind: 'expr', value: ir }] : [{ kind: 'return', value: ir }];
      return { kind: 'detached', params: declared, result: adoptAs ? type : result, body };
    }
    if (adoptAs) {
      returns = adoptAs;
      markAdoptedReturns(fnNode);
    }
    const body = [...wrapped, ...ctx.withFunction(fnNode, () => bodyStatements(fnNode, scope, returns))];
    return { kind: 'detached', params: declared, result: returns, body };
  }

  // A capability has one promise and two functions sharing its settlement
  // flag. The fields can be destructured or read from a local const.
  function withResolvers(decl, locals) {
    if (!decl.initializer) return;
    const call = ctx.stripParens(decl.initializer);
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)
        || call.expression.name.text !== 'withResolvers' || !isPromiseGlobal(call.expression.expression)) return;
    const type = valueType(checker.getTypeOfPropertyOfType(ctx.typeAt(call), 'promise'));
    if (!type || call.arguments.length) fail(call, 'Promise.withResolvers needs a supported promise type');
    const resolver = 'resolver<' + promisedOf(type) + '>';
    const fields = new Map();
    const bound = { promise: [], resolve: [], reject: [] };
    let packet;
    if (ts.isIdentifier(decl.name)) {
      packet = ctx.bindLocal(decl.name, { type, mutable: false, capability: fields }, locals);
    } else if (ts.isObjectBindingPattern(decl.name)) {
      for (const part of decl.name.elements) {
        const prop = part.propertyName ?? part.name;
        const key = ts.isIdentifier(prop) || ts.isStringLiteralLike(prop) ? prop.text
          : ts.isComputedPropertyName(prop) && ts.isStringLiteralLike(ctx.stripParens(prop.expression))
            ? ctx.stripParens(prop.expression).text : undefined;
        if (!ts.isIdentifier(part.name) || part.dotDotDotToken
            || !['promise', 'resolve', 'reject'].includes(key)) fail(part, 'unsupported Promise.withResolvers binding');
        const value = key === 'promise' ? { type } : { type: resolver, resolver: key };
        bound[key].push(ctx.bindLocal(part.name, { ...value, mutable: false }, locals));
      }
    } else fail(decl.name, 'expected a Promise.withResolvers binding');
    const name = packet?.name ?? bound.promise[0]?.name ?? ctx.receiverName();
    const statements = [{ kind: 'let', name, type, mutable: false, value: { kind: 'promisenew', type, body: [] } }];
    for (const extra of bound.promise.slice(1)) {
      statements.push({ kind: 'let', name: extra.name, type, mutable: false, value: { kind: 'variable', name } });
    }
    for (const key of ['resolve', 'reject']) {
      if (packet) {
        const entry = { name: ctx.receiverName(), type: resolver, resolver: key };
        fields.set(key, entry);
        bound[key].push(entry);
      }
      for (const entry of bound[key]) {
        statements.push({ kind: 'let', name: entry.name, type: resolver, mutable: false,
          value: { kind: 'resolverof', value: { kind: 'variable', name } } });
      }
    }
    if (packet) {
      // `const { promise, resolve } = d` and `queue.push(d.resolve)`.
      const symbol = checker.getSymbolAtLocation(decl.name);
      const reads = referencesTo(symbol, ctx.currentFunction() ?? decl.getSourceFile())
        .filter(use => ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use);
      for (const [key, entry] of fields) {
        if (key === 'promise') continue;
        statements.push(...resolverFunction(entry, reads.map(use => use.parent).filter(use => use.name.text === key), locals));
      }
    } else {
      for (const part of decl.name.elements) {
        const symbol = checker.getSymbolAtLocation(part.name);
        const entry = locals.get(symbol);
        if (entry?.resolver) statements.push(...resolverFunction(entry, referencesTo(symbol, ctx.currentFunction() ?? decl.getSourceFile()), locals));
      }
    }
    return statements;
  }

  function capability(node, locals) {
    if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return;
    const local = locals.get(checker.getSymbolAtLocation(node.expression));
    if (local?.capability) return local;
  }

  function resolverLocal(node, locals) {
    return ts.isIdentifier(node) ? locals.get(checker.getSymbolAtLocation(node))
      : capability(node, locals)?.capability.get(node.name.text);
  }

  // Whether this reference to a resolving function is one of the forms lowered in place: a
  // call, or a callback of a scheduling function or of a promise.
  function calledResolver(node) {
    let use = node;
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
    const parent = use.parent;
    if (!ts.isCallExpression(parent)) return false;
    if (parent.expression === use) return true;
    const callee = parent.expression;
    if (parent.arguments[0] === use && (isGlobalCall(parent, 'setTimeout') || isGlobalCall(parent, 'setInterval')
        || isGlobalCall(parent, 'setImmediate') || isGlobalCall(parent, 'queueMicrotask') || isNextTick(callee))) return true;
    return parent.arguments.includes(use) && ts.isPropertyAccessExpression(callee) && ['then', 'catch'].includes(callee.name.text)
      && isPromiseType(checker.getNonNullableType(checker.getTypeAtLocation(callee.expression)));
  }

  // A resolving function used as a value (`release = resolve`, `waiting.push(resolve)`): a
  // function value that settles the promise, made once where the resolving function is, so that
  // every read is the same function. `uses`: the references to it. Returns its statement, if
  // any, and records its name on the resolver's local.
  function resolverFunction(local, uses, locals) {
    const values = uses.filter(use => !calledResolver(use));
    if (!values.length) return [];
    const reject = local.resolver === 'reject';
    const promised = promisedOf(local.type.replace(/^resolver</u, 'promise<'));
    const typeOf = use => {
      let node = use;
      while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
      const expected = checker.getContextualType(node);
      let type = expected && ctx.valueType(checker.getNonNullableType(expected));
      type = ctx.definedOf(type) ?? type;
      return type && (ctx.funcOf(type) ? type : ctx.toFunc(type));
    };
    const type = typeOf(values[0]);
    const signature = type && ctx.funcOf(type);
    const what = 'resolve and reject can only be called, passed as a callback or stored as a function returning nothing of one value';
    if (!signature || signature.result !== 'void' || signature.params.length > 1) fail(values[0], what);
    for (const use of values.slice(1)) {
      if (typeOf(use) !== type) fail(use, 'a resolving function stored as two different function types would be two functions; give both the same type');
    }
    const [param] = signature.params;
    const name = ctx.receiverName();
    const input = { kind: 'variable', name: name + '_value' };
    const settled = { kind: 'settle', name: local.name, reject };
    if (reject) {
      if (param === undefined) settled.value = errorValue(undefined, locals);
      else if (param === 'error') settled.value = input;
      else if (['text', 'f64', 'bool', 'bigint', 'symbol'].includes(param)) settled.value = primitiveReason(param, input);
      else if (ctx.errorRoot() && param === `class<${ctx.errorRoot().name}>`) settled.value = { kind: 'errorobject', value: input };
      else fail(values[0], 'a stored reject function needs a reason typed as an Error, a primitive or nothing');
    } else if (param === undefined) {
      if (!acceptsUndefined(promised)) fail(values[0], 'a resolve function taking no value needs a Promise<void>');
      if (promised !== 'void') settled.value = { kind: 'undefined', type: promised };
    } else if (promised !== 'void') {
      settled.value = param === promised || promisedOf(param) === promised ? input
        : ctx.coerce({ type: param, ir: input }, promised, values[0]);
    }
    local.valueName = name;
    local.valueType = type;
    return [{ kind: 'let', name, type, mutable: false, value: { kind: 'func', type, value: {
      kind: 'closure', type: ctx.fnFromFunc(type), params: param === undefined ? [] : [{ name: input.name }],
      body: [{ kind: 'expr', value: settled }] } } }];
  }

  // The references to `symbol` within `scope`, other than its declaration.
  function referencesTo(symbol, scope) {
    const uses = [];
    (function scan(node) {
      if (ts.isIdentifier(node) && ctx.referenced(node) === symbol && node.parent.name !== node
          || ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node && ctx.referenced(node) === symbol) uses.push(node);
      ts.forEachChild(node, scan);
    })(scope);
    return uses;
  }

  // Timers and nextTick can pass a settlement value. queueMicrotask has no arguments.
  function resolverValue(node, locals, params, result, adoptAs) {
    const bare = ctx.stripParens(node);
    const local = resolverLocal(bare, locals);
    if (!local?.resolver) return undefined;
    if (result !== 'void' || adoptAs) {
      fail(bare, 'resolve and reject can only be called, or passed as a timer or microtask callback');
    }
    const promised = promisedOf(local.type.replace(/^resolver</u, 'promise<'));
    const reject = local.resolver === 'reject';
    if (params.length) {
      if (params.length !== 1 || (reject ? !['text', 'f64', 'bool', 'bigint', 'symbol', 'error'].includes(params[0])
        : params[0] !== promised && promisedOf(params[0]) !== promised)) {
        fail(bare, reject ? 'a scheduled reject needs one string, number, boolean, bigint or symbol' : 'a scheduled resolve needs a matching value or promise');
      }
      const name = '__tsr_job_value';
      const arg = { kind: 'variable', name };
      return { kind: 'detached', params: [{ name, type: params[0] }], result: 'void',
        body: [{ kind: 'expr', value: { kind: 'settle', name: local.name, reject,
          value: !reject ? arg : params[0] === 'error' ? { kind: 'caughterror', name } : primitiveReason(params[0], arg) } }] };
    }
    if (reject) {
      return { kind: 'detached', params: [], result: 'void',
        body: [{ kind: 'expr', value: { kind: 'settle', name: local.name, reject: true, value: errorValue(undefined, locals) } }] };
    }
    if (!acceptsUndefined(promised)) {
      fail(bare, 'a resolve function passed as a callback resolves with undefined; this needs a Promise<void>');
    }
    const ir = promised === 'void' ? undefined : { kind: 'undefined', type: promised };
    return { kind: 'detached', params: [], result: 'void',
      body: [{ kind: 'expr', value: { kind: 'settle', name: local.name, reject: false, ...(ir && { value: ir }) } }] };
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
  // `new Promise<never>(...)` (through parentheses): the expression, or undefined.
  function neverPromise(node) {
    const bare = ctx.stripParens(node);
    if (!ts.isNewExpression(bare) || !isPromiseGlobal(bare.expression)) return undefined;
    const awaited = checker.getAwaitedType(ctx.typeAt(bare));
    return awaited && awaited.flags & ts.TypeFlags.Never ? bare : undefined;
  }

  function newPromise(node, locals, as) {
    const [executor, ...rest] = node.arguments ?? [];
    const type = as ?? (discardedPromise(node, executor) || valueType(ctx.typeAt(node)));
    if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
    if (!executor || rest.length) fail(node, 'new Promise takes one executor function');
    const fnNode = plainFunction(executor, 'a Promise executor');
    if (isAsync(fnNode)) {
      checkCaptures(fnNode, locals, 'an async Promise executor');
      return ctx.withFunction(fnNode, () => executorBody(fnNode, locals, type));
    }
    return executorBody(fnNode, locals, type);
  }

  // A literal consisting solely of a method has no creation-time effects.
  // Store the definition, not a promise: every assimilation invokes it anew.
  const definitions = new WeakMap();
  function thenMethod(node) {
    const literal = ctx.stripParens(node);
    if (ts.isIdentifier(literal)) return definitions.get(ctx.referenced(literal));
    if (!ts.isObjectLiteralExpression(literal) || literal.properties.length !== 1) return;
    const [prop] = literal.properties;
    if (prop.name?.text !== 'then') return;
    if (ts.isMethodDeclaration(prop)) return prop;
    if (ts.isPropertyAssignment(prop) && (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer))) return prop.initializer;
  }

  function defineThenable(decl) {
    if (!ts.isIdentifier(decl.name) || !decl.initializer) return false;
    const method = thenMethod(decl.initializer);
    if (!method) return false;
    // A representable method record can also escape through an argument or
    // alias. Keep the binding so each lookup shares its actual closure.
    if (ctx.thenBinding(decl.name)) return false;
    definitions.set(checker.getSymbolAtLocation(decl.name), method);
    return true;
  }

  // Evaluate the receiver now. Dispatch its method with fresh resolving
  // functions in the job, so overrides and intervening field writes are visible.
  function boundThenable(node, receiver, binding, type, inner, defer, source = ctx.typeAt(node), seen = new Set()) {
    if (binding.params.length > 2 || binding.rest) fail(node, 'unsupported then method signature');
    if (seen.has(source)) fail(node, 'recursive thenable assimilation is unsupported');
    seen.add(source);
    const name = ctx.receiverName();
    const job = { kind: 'promisenew', type, thenable: defer };
    const args = [{ kind: 'variable', name }];
    if (binding.promise) {
      // `then(resolve, reject)` runs the body up to its promise and forwards both resolving
      // functions to that promise's then, in this job: one reaction later the value settles.
      const forwarded = promisedOf(binding.promise.result);
      if (!forwarded || isThenable(checker.getAwaitedType(source))) fail(node, 'unsupported promise-forwarding then result');
      job.resolve = name + '_resolve';
      job.reject = name + '_reject';
      const value = name + '_value', reason = name + '_reason';
      const settle = (target, reject, settled) => ({ kind: 'detached', params: [{ name: reject ? reason : value, type: reject ? 'error' : forwarded }],
        result: 'void', body: [{ kind: 'expr', value: { kind: 'settle', name: target, reject, value: settled } }] });
      job.body = [{ kind: 'expr', value: { kind: 'promisethen', type: 'promise<void>',
        // Both resolving functions are passed: the promise method's callback tags (src/class-rewrite.mjs).
        input: { kind: 'call', name: binding.promise.name, args: [...args, ...[0, 1].map(() => ({ kind: 'literal', type: 'f64', value: '2' }))] },
        fulfilled: settle(job.resolve, false, ctx.coerce({ type: forwarded, ir: { kind: 'variable', name: value } }, inner, node)),
        rejected: settle(job.reject, true, { kind: 'caughterror', name: reason }) } }];
      return { type, ir: { kind: 'bind', name, value: receiver, then: job } };
    }
    if (binding.optionalLookup) {
      // A non-callable then fulfills with the receiver itself. Keep the
      // original handle even if a later read would produce a function.
      job.plain = ctx.coerce({ type: ctx.valueType(source), ir: args[0] }, inner, node);
    }
    for (const [index, param] of binding.params.entries()) {
      const signature = ctx.fnOf(param) ?? ctx.funcOf(param);
      if (!signature || signature.result !== 'void' || signature.params.length > 1) fail(node, 'unsupported then callback signature');
      const reject = index === 1;
      const target = reject ? 'reject' : 'resolve';
      const resolver = job[target] = name + '_' + target;
      const argument = resolver + '_value';
      const [input] = signature.params;
      const value = { kind: 'variable', name: argument };
      const settle = { kind: 'settle', name: resolver, reject };
      if (reject) {
        const union = ctx.unionAt(input);
        if (input?.startsWith('class<') && input === `class<${ctx.errorRoot()?.name}>`) {
          settle.value = { kind: 'errorobject', value };
        } else if (union && union.type === input && union.members.every(type => ctx.unionPrimitives.includes(type))) {
          const reason = type => primitiveReason(type, { kind: 'union', op: 'get', type, value });
          settle.value = union.members.slice(0, -1).reduceRight((no, type) => ({
            kind: 'conditional', test: { kind: 'union', op: 'is', type, value }, yes: reason(type), no
          }), reason(union.members.at(-1)));
        } else {
          if (input && !ctx.unionPrimitives.includes(input)) fail(node, 'unsupported then rejection type');
          settle.value = primitiveReason(input, input ? value : { kind: 'void' });
        }
      } else {
        if (binding.optionalLookup) {
          // A callback accepting the receiver would need another fresh lookup
          // on each resolution. Do not treat a recursive thenable as plain data.
          if (input === ctx.valueType(source)) fail(node, 'recursive thenable assimilation is unsupported');
          const accepted = ctx.unionAt(inner)?.members;
          if (!input || !(ctx.unionAt(input)?.members ?? [input]).every(type => accepted?.includes(type))) {
            fail(node, 'an optional then getter needs a promise result including the receiver and callback value');
          }
          settle.value = ctx.coerce({ type: input, ir: value }, inner, node);
        } else if ((input ?? 'void') === inner || promisedOf(input) === inner) {
          if (input) settle.value = value;
        } else {
          // A resolving callback can itself take a thenable. Build a deferred
          // lookup for its argument so a second settlement never reads it.
          const method = checker.getTypeOfPropertyOfType(source, 'then');
          const firstParam = type => type?.getCallSignatures()[0]?.parameters[0];
          const callback = firstParam(method);
          const parameter = callback && firstParam(checker.getTypeOfSymbol(callback));
          const nested = parameter && checker.getTypeOfSymbol(parameter);
          const next = nested && isThenable(nested) && ctx.thenBinding(node, nested);
          if (!next || ctx.valueType(nested) !== input) fail(node, 'unsupported then fulfillment type');
          settle.value = boundThenable(node, value, next, type, inner, true, nested, seen).ir;
        }
      }
      const closure = { kind: 'closure', type: ctx.fnFromFunc(param) ?? param,
        params: input ? [{ name: argument }] : [], body: [{ kind: 'expr', value: settle }] };
      args.push(ctx.funcOf(param) ? { kind: 'func', type: param, value: closure } : closure);
    }
    // An always-throwing then method has no successful return path. Mark the
    // call as diverging so the executor does not append an unreachable Ok(()).
    const invoke = value => ({ kind: 'expr', value: binding.result === 'never'
      ? { kind: 'diverge', value, type: 'void' } : value });
    if (binding.lookup) {
      const callable = name + '_then';
      job.getter = true;
      job.body = [
        { kind: 'let', name: callable, type: binding.type, mutable: false, value: binding.lookup(args[0]) },
        invoke({ kind: 'callfunc', callee: { kind: 'variable', name: callable }, args: args.slice(1) })
      ];
    } else {
      job.body = [invoke({ kind: 'call', name: binding.name, args })];
    }
    return { type, ir: { kind: 'bind', name, value: receiver, then: job } };
  }

  // `Awaited<T>` of a type parameter of generic code (a class extending Promise awaiting its own
  // objects): the value type T stands for, when that is not itself a promise or thenable.
  function awaitedParameter(awaited) {
    const [argument] = awaited.aliasSymbol?.name === 'Awaited' ? awaited.aliasTypeArguments ?? [] : [];
    if (!argument || !(argument.flags & ts.TypeFlags.TypeParameter)) return undefined;
    const value = ctx.valueType(argument);
    return value && !/promise<|class<|dyn|func</u.test(value) ? value : undefined;
  }

  const compiling = new Set();
  function assimilate(node, locals, defer = false, expected, discarded = false) {
    if (!isThenable(ctx.typeAt(node))) return;
    // A PromiseLike assertion changes the static interface, never the object
    // whose then property JavaScript actually reads.
    let actual = ctx.stripParens(node);
    while (ts.isAsExpression(actual) || ts.isTypeAssertionExpression(actual)) actual = ctx.stripParens(actual.expression);
    if (actual !== node && isThenable(ctx.typeAt(actual))) node = actual;
    const method = thenMethod(node);
    const binding = !method && ctx.thenBinding(node);
    if (!method && !binding) return likeValue(node, locals, defer);
    const awaited = checker.getAwaitedType(ctx.typeAt(node));
    let inner = binding?.optionalLookup ? expected ?? ctx.valueType(ctx.typeAt(node))
      : awaited && (awaited.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined) ? 'void' : ctx.valueType(awaited) ?? awaitedParameter(awaited));
    if (binding?.optionalLookup && discarded && !ctx.unionAt(inner)) {
      // A discarded result has no uses typed as just the receiver. Infer
      // the receiver and possible callback values from the getter's signature.
      const callback = binding.params[0];
      const input = (ctx.fnOf(callback) ?? ctx.funcOf(callback))?.params[0];
      const values = ctx.unionAt(input)?.members ?? [input];
      if (values.every(value => ctx.unionPrimitives.includes(value))) {
        inner = ctx.unionType([...values, ctx.valueType(ctx.typeAt(node))]);
      }
    }
    if (!inner) fail(node, 'unsupported thenable result');
    if (binding) return boundThenable(node, ctx.expression(node, locals).ir, binding, `promise<${inner}>`, inner, defer);
    const fn = plainFunction(method, 'a then method', false, true);
    if (!ts.isArrowFunction(fn)) {
      (function scan(child) {
        if (child.kind === K.ThisKeyword) fail(child, 'thenable methods using this are unsupported');
        ts.forEachChild(child, scan);
      })(fn.body);
    }
    checkCaptures(fn, locals, 'a then method');
    if (compiling.has(fn)) fail(node, 'recursive thenable assimilation is unsupported');
    compiling.add(fn);
    try {
      const value = ctx.withFunction(fn, () => executorBody(fn, locals, `promise<${inner}>`));
      value.ir.thenable = defer;
      return value;
    } finally {
      compiling.delete(fn);
    }
  }

  function returnedThenable(node, locals, result) {
    const arms = promisedOf(result) && mixedArms(node, locals, result);
    if (arms) return arms;
    if (!promisedOf(result) || !isThenable(ctx.typeAt(node))) return;
    const adopted = assimilate(node, locals, true, promisedOf(result));
    if (!adopted) fail(node, 'returning an unsupported thenable');
    return ctx.coerce(adopted, result, node);
  }

  function executorBody(fnNode, locals, type) {
    if (fnNode.parameters.length > 2) fail(fnNode.parameters[2], 'a Promise executor takes resolve and reject');
    const scope = new Map(locals);
    const resolver = `resolver<${promisedOf(type)}>`;
    const [resolve, reject] = fnNode.parameters.map((param, index) =>
      ctx.bindLocal(param.name, { type: resolver, resolver: index ? 'reject' : 'resolve', mutable: false }, scope).name);
    // A resolving function used as a value is a function value made before the body.
    const functions = fnNode.parameters.flatMap(param => {
      const symbol = checker.getSymbolAtLocation(param.name);
      return resolverFunction(scope.get(symbol), referencesTo(symbol, fnNode.body), scope);
    });
    // Executor and then method return values are ignored. An async body runs
    // independently and may call a resolving function after a suspension.
    let body;
    if (isAsync(fnNode)) {
      const result = valueType(returnTypeOf(fnNode));
      if (!result) fail(fnNode, 'unsupported async executor or then method result');
      body = [{ kind: 'expr', value: asyncBody(fnNode, scope, result, [], false) }];
    } else {
      body = bodyStatements(fnNode, scope, 'void');
    }
    const ir = { kind: 'promisenew', type, body: [...functions, ...body] };
    if (resolve) ir.resolve = resolve;
    if (reject) ir.reject = reject;
    return { type, ir };
  }

  // Even a void argument runs before settlement checks AlreadyResolved.
  function voidArgument(value) {
    return value.type === 'void' && value.ir?.kind !== 'void' ? value.ir : undefined;
  }

  // `resolve(value)` / `reject(error)`.
  function settle(node, local, locals) {
    const value = promisedOf(local.type.replace(/^resolver</u, 'promise<'));
    if (node.arguments.length > 1) fail(node, 'resolve and reject take one argument');
    const [arg] = node.arguments;
    if (local.resolver === 'reject') {
      return { type: 'void', ir: { kind: 'settle', name: local.name, reject: true, value: errorValue(arg, locals) } };
    }
    if (!arg) {
      if (!acceptsUndefined(value)) fail(node, 'resolve needs a value');
      const ir = value === 'void' ? undefined : { kind: 'undefined', type: value };
      return { type: 'void', ir: { kind: 'settle', name: local.name, reject: false, ...(ir && { value: ir }) } };
    }
    const argType = ctx.typeAt(arg);
    const lowered = isThenable(argType) ? assimilate(arg, locals, true, value) : ctx.expression(arg, locals);
    if (!lowered) fail(arg, 'resolving with an unsupported thenable');
    const ir = promisedOf(lowered.type) ? lowered.ir : value === 'void' ? voidArgument(lowered)
      : ctx.coerce(ctx.owned(lowered, arg), value, arg);
    return { type: 'void', ir: { kind: 'settle', name: local.name, reject: false, value: ir } };
  }

  // Whether the expression `node`, typed `void`, is sure to be `undefined`. A function typed
  // `() => void` may return anything (`const log: () => void = () => 5`), so a `void` read as
  // the `undefined` of a `T | void` needs the code that makes it: calls of functions and methods
  // of the program that return nothing. `seen`: the functions being proved (a recursive call
  // returns what the rest returns).
  function undefinedOnly(node, seen = new Set()) {
    node = ctx.stripParens(node);
    if (ts.isVoidExpression(node) || ctx.isUndefined(node)) return true;
    if (checker.getTypeAtLocation(node).flags === ts.TypeFlags.Undefined) return true;
    if (ts.isConditionalExpression(node)) return undefinedOnly(node.whenTrue, seen) && undefinedOnly(node.whenFalse, seen);
    if (ts.isAwaitExpression(node)) return fulfillsUndefined(node.expression, seen);
    return ts.isCallExpression(node) && !node.questionDotToken && calleesReturnUndefined(node, false, seen);
  }

  // The same for what the promise `node` fulfills with.
  function fulfillsUndefined(node, seen = new Set()) {
    node = ctx.stripParens(node);
    if (!ts.isCallExpression(node) || node.questionDotToken) return false;
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
      const method = callee.name.text;
      if (isPromiseGlobal(callee.expression)) {
        return method === 'reject' || method === 'resolve' && node.arguments.every(arg => undefinedOnly(arg, seen));
      }
      if (['then', 'catch', 'finally'].includes(method) && isPromiseType(ctx.typeAt(callee.expression))) {
        const passes = () => fulfillsUndefined(callee.expression, seen);
        const handler = arg => arg && !ctx.isUndefined(arg) && ctx.stripParens(arg);
        const [first, second] = node.arguments;
        const returns = fn => (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && returnsUndefined(fn, seen);
        if (method === 'finally') return passes();
        const fulfilled = method === 'then' && handler(first);
        const rejected = handler(method === 'then' ? second : first);
        return (fulfilled ? returns(fulfilled) : passes()) && (!rejected || returns(rejected));
      }
    }
    return calleesReturnUndefined(node, true, seen);
  }

  const VOID_GLOBALS = new Set(['clearTimeout', 'clearInterval', 'clearImmediate']);
  const VOID_METHODS = new Map([
    ['AbortController', new Set(['abort'])],
    ['Headers', new Set(['append', 'delete', 'set'])],
    ['URLSearchParams', new Set(['append', 'delete', 'set', 'sort'])],
    ['FormData', new Set(['append', 'delete', 'set'])],
  ]);

  function calleesReturnUndefined(call, async, seen) {
    const callee = ctx.stripParens(call.expression);
    if (ts.isIdentifier(callee)) {
      if (!async && VOID_GLOBALS.has(callee.text) && (ctx.builtin(callee) || scheduler(callee))) return true;
      let symbol = checker.getSymbolAtLocation(callee);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol?.valueDeclaration;
      if (!declaration || symbol.declarations.length !== 1) return false;
      const fn = !ts.isVariableDeclaration(declaration) ? declaration
        : ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const && declaration.initializer && ctx.stripParens(declaration.initializer);
      return Boolean(fn) && (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
        && isAsync(fn) === async && returnsUndefined(fn, seen);
    }
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (!async && ts.isIdentifier(callee.expression) && callee.expression.text === 'console' && ctx.builtin(callee.expression)) return true;
    const declaration = checker.getResolvedSignature(call)?.declaration;
    if (!async && declaration && isDefaultLibrary(declaration.getSourceFile())) {
      const owner = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression)).symbol?.name;
      if (owner && VOID_METHODS.get(owner)?.has(callee.name.text)) return true;
    }
    if (!declaration || !ts.isMethodDeclaration(declaration) || !ts.isClassLike(declaration.parent)) return false;
    // The instance may be of a subclass, whose method may return something.
    const members = ctx.classMembers(callee.name.text);
    return members.length > 0 && members.every(member => ts.isMethodDeclaration(member) && isAsync(member) === async && returnsUndefined(member, seen));
  }

  function returnsUndefined(fn, seen) {
    if (seen.has(fn)) return true;
    if (!fn.body || fn.asteriskToken) return false;
    seen.add(fn);
    const returned = isAsync(fn) ? node => undefinedOnly(node, seen) || fulfillsUndefined(node, seen) : node => undefinedOnly(node, seen);
    return ts.isBlock(fn.body) ? returnsOf(fn.body).every(statement => !statement.expression || returned(statement.expression))
      : returned(fn.body);
  }

  // `promise.then(..)`, `.catch(..)`, `.finally(..)`.
  function promiseMethod(node, locals) {
    const access = node.expression;
    const method = access.name.text;
    const input = ctx.expression(access.expression, locals);
    const value = promisedOf(input.type);
    if (!value) fail(access.expression, 'expected a promise');
    // An identity arrow on an import promise returns the same namespace,
    // but still creates a new promise and consumes one reaction job.
    const linked = ctx.storedImports.has(node) || ctx.importGroups.has(node);
    if (linked && (method === 'then' || !node.arguments.length)) {
      return { type: input.type, ir: { kind: 'promisethen', type: input.type, input: input.ir } };
    }
    const present = argument => argument && !(ts.isIdentifier(argument) && argument.text === 'undefined')
      && argument.kind !== K.NullKeyword;
    if (method === 'finally') {
      if (node.arguments.length > 1) fail(node, 'finally takes one callback');
      if (!present(node.arguments[0])) {
        return { type: input.type, ir: { kind: 'promisethen', type: input.type, input: input.ir } };
      }
      const ret = returnTypeOf(plainFunction(node.arguments[0], 'a finally callback'));
      const awaited = isThenable(ret) && checker.getAwaitedType(ret);
      const inner = awaited && (awaited.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined) ? 'void' : ctx.valueType(awaited));
      const result = isPromiseType(ret) ? valueType(ret) : inner ? `promise<${inner}>`
        : ret.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never | ts.TypeFlags.Undefined) ? 'void' : ctx.valueType(ret);
      if (!result) fail(node.arguments[0], 'unsupported finally callback result');
      const callback = detached(node.arguments[0], locals, [], result, 'a finally callback');
      return { type: input.type, ir: { kind: 'promisefinally', input: input.ir, callback } };
    }
    // `then` of a PromiseLike value that can only be a promise makes a PromiseLike (a promise).
    const made = ctx.typeAt(node);
    const type = linked ? input.type : valueType(made) ?? (ctx.promiseOnly?.(made) ? ctx.valueType(made) : undefined);
    if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
    const result = promisedOf(type);
    const [first, second, ...rest] = node.arguments;
    if (rest.length || method === 'catch' && second) fail(node, `${method} takes too many arguments`);
    const callbacks = method === 'catch' ? [undefined, first] : [first, second];
    // Every callback returns the value (or every one returns a promise, adopted).
    // A resolving function passed as a callback returns nothing.
    const adopt = callbacks.some(callback => present(callback) && !resolverLocal(ctx.stripParens(callback), locals)?.resolver
      && (adopts(plainFunction(callback, `a ${method} callback`)) || isAsync(ctx.stripParens(callback))));
    // A direct rejection has no fulfillment to pass through. Give it the
    // recovery type without inserting another reaction into the queue.
    const source = !present(callbacks[0]) && input.ir.kind === 'promisereject'
      ? { ...input.ir, type } : input.ir;
    const ir = { kind: 'promisethen', type, input: source };
    if (present(callbacks[0])) ir.fulfilled = detached(callbacks[0], locals, [value], result, `a ${method} callback`, adopt ? type : undefined);
    if (present(callbacks[1])) ir.rejected = detached(callbacks[1], locals, ['error'], result, `a ${method} callback`, adopt ? type : undefined);
    // `load().catch(e => e.message.length)` of a `Promise<string>` is a `Promise<string | number>`:
    // the fulfillment JavaScript passes on (in the same reaction) becomes the wider value.
    if (!ir.fulfilled && value !== result && source === input.ir) {
      const passed = { kind: 'variable', name: '__tsr_passed' };
      if (value === 'void' && !fulfillsUndefined(access.expression)) fail(access.expression, VOID_VALUE);
      const wider = value === 'void' ? ctx.coerce({ type: 'undefined', ir: null }, result, node)
        : ctx.coerce({ type: value, ir: passed, checked: checker.getAwaitedType(ctx.typeAt(access.expression)) }, result, node);
      ir.fulfilled = { kind: 'detached', params: value === 'void' ? [] : [{ name: '__tsr_passed', type: value }], result: adopt ? type : result,
        body: [{ kind: 'return', value: adopt ? { kind: 'promisevalue', value: wider } : wider }] };
    }
    return { type, ir };
  }

  // Preserve the original promise (and its reaction queue) on the pending
  // branch. The direct object needs a resolved promise only for resolve().
  function settleUnion(value, node, awaiting) {
    const union = ctx.unionAt(value.type);
    const pending = union?.members.find(promisedOf);
    if (!pending) return;
    if (union.type !== value.type) fail(node, 'narrow a nullable promise union before settling it');
    const result = ctx.valueType(ctx.typeAt(node));
    if (!result || !awaiting && !promisedOf(result)) fail(node, 'unsupported promise union fulfillment type');
    // (What tests before this leave of the value: `if (data instanceof Packed) return; await data`.)
    const operand = awaiting ? node.expression : node.arguments[0];
    const left = ctx.valueType(ctx.typeAt(operand));
    const kinds = ctx.unionAt(left)?.members ?? [left === 'bytes' ? 'typed<u8>' : left];
    const members = kinds.length && kinds.every(type => union.members.includes(type)) ? kinds : union.members;
    // (The bytes themselves come out, not a copy.)
    const owned = members.map(type => /^typed<(.*)>$/u.exec(type)?.[1]).filter(Boolean);
    if (owned.length) ctx.needsViews(node, owned, 'a value or a promise of one that can be a typed array is unsupported here');
    const name = ctx.receiverName();
    const input = { kind: 'variable', name };
    const branch = type => {
      const ir = { kind: 'union', op: 'get', value: input, type };
      // (The same promise, seen as one of all the values the result can hold.)
      if (!awaiting && type === pending) {
        return result === pending ? ir : seenAs({ type, ir }, result, node) ?? fail(node, 'unsupported promise union fulfillment type');
      }
      if (!awaiting) return { kind: 'promiseof', value: ctx.coerce({ type, ir }, promisedOf(result), node) };
      return ctx.coerce({ type: promisedOf(type) ?? type, ir: { kind: 'await', value: ir, fresh: false } }, result, node);
    };
    // A saved then getter may include several ordinary alternatives. Await
    // exactly the selected value and preserve all other handles unchanged.
    const then = members.slice(0, -1).reduceRight((no, type) => ({ kind: 'conditional',
      test: { kind: 'union', op: 'is', value: input, type }, yes: branch(type), no }), branch(members.at(-1)));
    return { type: result, ir: { kind: 'bind', name, value: value.ir, then } };
  }

  function tupleItem(element, locals) {
    const item = isThenable(ctx.typeAt(element)) ? assimilate(element, locals, true) : ctx.expression(element, locals);
    if (!item) fail(element, 'unsupported thenable');
    if (item.type === 'undefined') {
      const type = item.null ? 'nullunit' : 'unit';
      return { type, ir: ctx.coerce(item, type, element) };
    }
    return promisedOf(item.type) ? item : ctx.owned(item, element);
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
    if (name === 'try') {
      const [fn, ...rest] = node.arguments;
      if (!fn) fail(node, 'Promise.try needs a callback');
      const type = valueType(ctx.typeAt(node));
      if (!type) fail(node, 'unsupported Promise.try result');
      const target = plainFunction(fn, 'a Promise.try callback', true);
      const adopt = isAsync(target) || adopts(target);
      const ir = callbackCall(node, locals, 'Promise.try', fn, rest, { kind: 'promisetry' }, promisedOf(type), adopt ? type : undefined);
      return { type, ir };
    }
    if (name === 'resolve') {
      const [arg, ...rest] = node.arguments;
      if (rest.length) fail(node, 'Promise.resolve takes one value');
      if (!arg) return { type: 'promise<void>', ir: { kind: 'promiseof', value: { kind: 'void' } } };
      if (ts.isObjectLiteralExpression(ctx.stripParens(arg))) {
        const result = ctx.resolvedResult(node, locals);
        if (result) return { type: `promise<${result.type}>`, ir: { kind: 'promiseof', value: result.ir } };
      }
      const source = ctx.typeAt(arg);
      let value;
      if (isThenable(source)) {
        // The inferred Promise<Source> drops what an optional callback may
        // produce. A surrounding Promise<Source | T> provides both outcomes.
        let expected = promisedOf(valueType(ctx.typeAt(node)));
        if (!node.typeArguments && optionalThen(source) && !ctx.unionAt(expected)) {
          const contextual = checker.getContextualType(node);
          const target = contextual && promisedOf(valueType(contextual));
          if (target && ctx.unionAt(target)) expected = target;
        }
        const parent = node.parent;
        const handler = ts.isPropertyAccessExpression(parent) && parent.name.text === 'then'
          && ts.isCallExpression(parent.parent) && parent.parent.expression === parent && parent.parent.arguments[0];
        const discarded = ts.isExpressionStatement(parent) || handler
          && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && !handler.parameters.length;
        value = assimilate(arg, locals, false, expected, discarded);
      } else {
        value = ctx.expression(arg, locals);
      }
      if (!value) fail(arg, 'Promise.resolve of an unsupported thenable');
      if (promisedOf(value.type)) return value;
      const settled = settleUnion(value, node, false);
      if (settled) return settled;
      let type = valueType(ctx.typeAt(node));
      // Where a promise of a wider value is expected (`Promise<unknown>`, a union), this new
      // promise holds the wider type: TypeScript infers the argument's own type.
      const expected = !node.typeArguments && checker.getContextualType(node);
      const wider = expected && promisedOf(valueType(expected));
      if (wider && wider !== promisedOf(type) && (wider === 'dyn' || ctx.unionAt(wider))) type = `promise<${wider}>`;
      if (!type) fail(node, 'unsupported promise type');
      if (promisedOf(type) === 'void') return { type, ir: { kind: 'promiseof', value: voidArgument(value) ?? { kind: 'void' } } };
      return { type, ir: { kind: 'promiseof', value: ctx.coerce(ctx.owned(value, arg), promisedOf(type), arg) } };
    }
    if (name === 'reject') {
      if (node.arguments.length > 1) fail(node, 'Promise.reject takes at most one reason');
      const type = resultType();
      return { type, ir: { kind: 'promisereject', type, error: errorValue(node.arguments[0], locals) } };
    }
    if (name === 'all' || name === 'allSettled' || name === 'race' || name === 'any') {
      if (node.arguments.length !== 1) fail(node, `Promise.${name} takes one array`);
      const [arg] = node.arguments;
      const settled = name === 'allSettled';
      const literal = ctx.stripParens(arg);
      // Both combinators fulfill immediately with [] for an empty tuple. There is
      // no result element type to infer and no settlement record to construct.
      if (settled && ts.isArrayLiteralExpression(literal) && !literal.elements.length && !node.typeArguments?.length) {
        const type = 'promise<array<unit>>';
        const input = { kind: 'arrayliteral', type: 'array<promise<unit>>', items: [] };
        return { type, ir: { kind: 'promisecombine', op: 'all', type, input } };
      }
      let type = valueType(ctx.typeAt(node));
      if (!type) fail(node, 'unsupported promise type: ' + checker.typeToString(ctx.typeAt(node)));
      let result = promisedOf(type);
      // `unknown[]` values are one dynamic value; the values gathered are an array of them.
      if (name === 'all' && result === 'dyn' && checker.isArrayType(checker.getAwaitedType(ctx.typeAt(node)))) {
        result = 'array<dyn>';
        type = 'promise<array<dyn>>';
      }
      // An array result whose kind the program shares: the gathered array goes into a new handle.
      const handle = (name === 'all' || settled) && ctx.sharedHandle(result) ? /^class<(.*)>$/u.exec(result)?.[1] : undefined;
      if (handle) result = ctx.unshared(result);
      if ((name === 'all' || settled) && result.startsWith('record<')) {
        if (!ts.isArrayLiteralExpression(literal) || literal.elements.some(ts.isSpreadElement)) {
          fail(arg, `Promise.${name} of a tuple needs an array literal`);
        }
        const items = literal.elements.map(element => tupleItem(element, locals).ir);
        return { type, ir: { kind: 'promisealltuple', type, items, settled } };
      }
      const element = settled ? ctx.settledType(ctx.elementOf(result))
        : name === 'all' ? ctx.elementOf(result) : result;
      if (!element) fail(node, `unsupported Promise.${name} result`);
      // `Promise.all` of promises of nothing fulfills with an array of `undefined`s (`unit`).
      const promiseOf = name === 'all' && element === 'unit' ? 'promise<void>' : `promise<${element}>`;
      let input;
      if (ts.isArrayLiteralExpression(literal) && !literal.elements.some(ts.isSpreadElement)) {
        const items = literal.elements.map(item => {
          // A `new Promise<never>(...)` only rejects: it is a promise of the element type.
          const never = neverPromise(item);
          if (never) return newPromise(never, locals, promiseOf).ir;
          const value = isThenable(ctx.typeAt(item)) ? assimilate(item, locals, true, element) : ctx.expression(item, locals);
          if (!value) fail(item, 'unsupported thenable');
          if (value.type === promiseOf) return value.ir;
          if (value.ir?.kind === 'promisereject') return { ...value.ir, type: promiseOf };
          if (settled && element === 'void' && value.type === 'undefined' && !value.null) {
            return { kind: 'promiseof', value: { kind: 'void' } };
          }
          if (promiseOf === 'promise<void>' && value.type === 'undefined' && !value.null) {
            return { kind: 'promiseof', value: { kind: 'void' } };
          }
          return { kind: 'promiseof', value: ctx.coerce(ctx.owned(value, item), element, item) };
        });
        input = { kind: 'arrayliteral', type: `array<${promiseOf}>`, items };
      } else {
        const value = ctx.expression(arg, locals);
        const items = ctx.elementOf(value.type);
        const item = ctx.typeAt(arg).getNumberIndexType?.();
        const like = isThenable(item) && items && ctx.unionAt(items)?.members.some(promisedOf);
        if (like) {
          // PromiseLike elements: each a promise or an instance of the program's thenable
          // classes, adopted as the combinator reaches it.
          const local = ctx.receiverName();
          const job = promiseOrThenable(arg, { type: items, ir: { kind: 'variable', name: local } }, true, item);
          if (!job || job.type !== `promise<${element}>`) fail(arg, 'unsupported thenable array');
          input = { kind: 'arraycallback', op: 'map', input: value.ir,
            callback: { element: local, type: job.type, body: [{ kind: 'return', value: job.ir }] } };
        } else if (isThenable(item)) {
          const binding = ctx.thenBinding(arg, item);
          if (!items || !binding) fail(arg, 'unsupported thenable array');
          const local = ctx.receiverName();
          const job = boundThenable(arg, { kind: 'variable', name: local }, binding, promiseOf, element, true, item);
          input = { kind: 'arraycallback', op: 'map', input: value.ir,
            callback: { element: local, type: job.type, body: [{ kind: 'return', value: job.ir }] } };
        } else {
          if (items !== promiseOf && items !== element) fail(arg, `Promise.${name} needs an array of promises of ${element}`);
          input = value.ir;
        }
      }
      return { type, ir: { kind: 'promisecombine', op: name, type, input, ...(handle ? { handle } : {}) } };
    }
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
    const tick = isNextTick(callee);
    const name = tick ? 'process.nextTick' : callee.text;
    const [fn, ...args] = node.arguments;
    if (!fn || ts.isSpreadElement(fn)) fail(node, `${name} needs an explicit callback`);
    const immediate = name === 'setImmediate';
    const delay = tick || immediate ? undefined : args.shift();
    const ir = tick ? { kind: 'queuemicrotask', tick } : { kind: 'settimeout', immediate, repeat: name === 'setInterval',
      delay: { kind: 'literal', type: 'f64', value: '0' } };
    if (delay && !(ts.isIdentifier(delay) && delay.text === 'undefined' && !locals.has(checker.getSymbolAtLocation(delay)))) {
      if (ts.isSpreadElement(delay)) fail(delay, `${name} needs an explicit delay before spread arguments`);
      const value = ctx.expression(delay, locals);
      if (value.type !== 'f64') fail(delay, 'a timer delay must be a number');
      ir.delay = value.ir;
    }
    if (name === 'setTimeout') {
      if (refreshable) ir.refreshable = true;
      else timeouts.push(ir);
    }
    return callbackCall(node, locals, name, fn, args, ir);
  }

  // Promise.try invokes its callback immediately. Timers and ticks retain the
  // same argument list for later, so they also need the async ownership checks.
  function callbackCall(node, locals, name, fn, args, ir, result = 'void', adoptAs) {
    const scheduled = ir.kind !== 'promisetry';
    const parameters = ctx.stripParens(fn).parameters;
    const rest = parameters?.at(-1);
    let gathered;
    if (rest?.dotDotDotToken) {
      const fixed = parameters.length - 1;
      if (args.length < fixed || args.slice(0, fixed).some(ts.isSpreadElement)) {
        fail(node, `${name} needs explicit arguments before a rest parameter`);
      }
      const type = ctx.valueType(ctx.typeAt(rest.name));
      if (!['f64', 'bool', 'text', 'bigint'].includes(ctx.elementOf(type))) {
        fail(rest, `a ${name} rest parameter needs an array of primitive values`);
      }
      gathered = { type, ir: ctx.arrayElements(args.splice(fixed), type, locals) };
    }
    // A tuple spread expands to several reads. Bind its source and earlier arguments
    // in order so even a call producing a tuple runs exactly once, after the delay.
    const bindings = [];
    const fixedArgs = args.flatMap(arg => {
      const literal = ts.isSpreadElement(arg) && ctx.stripParens(arg.expression);
      return literal && ts.isArrayLiteralExpression(literal) ? [...literal.elements] : [arg];
    });
    const spread = fixedArgs.some(ts.isSpreadElement);
    const hold = value => {
      if (!spread) return value;
      let name = '__tsr_job_arg' + bindings.length;
      while ([...locals.values()].some(local => local.name === name)) name += '_';
      bindings.push({ kind: 'bind', name, value });
      return { kind: 'variable', name };
    };
    if (ir.delay) ir.delay = hold(ir.delay);
    const values = [];
    for (const arg of fixedArgs) {
      if (ts.isOmittedExpression(arg)) fail(arg, `array holes are unsupported in ${name} arguments`);
      if (!ts.isSpreadElement(arg)) {
        if (scheduled) checkAsyncArguments([arg], locals);
        const value = ctx.owned(ctx.expression(arg, locals), arg);
        if (scheduled && (!value.ir || ['bytes', 'dataview', 'void'].includes(value.type) || ctx.hasFn(value.type))) {
          fail(arg, `unsupported ${name} argument`);
        }
        const snapshot = spread && ctx.elementOf(value.type) ? { kind: 'arrayconcat', type: value.type, parts: [value.ir] } : value.ir;
        values.push({ type: value.type, ir: hold(snapshot) });
        continue;
      }
      const tuple = ctx.typeAt(arg.expression);
      if (!checker.isTupleType(tuple) || tuple.target.hasRestElement || tuple.target.minLength !== tuple.target.fixedLength) {
        fail(arg, `${name} spread needs a fixed tuple or a callback rest parameter`);
      }
      const source = ctx.expression(arg.expression, locals);
      const fields = ctx.tupleOf(source.type);
      const element = ctx.elementOf(source.type);
      const input = hold(element ? { kind: 'arrayconcat', type: source.type, parts: [source.ir] } : source.ir);
      for (let i = 0; i < tuple.target.fixedLength; i++) {
        const type = fields ? fields[i].type : element;
        if (!type || ctx.isComposite(type) || ctx.hasFn(type) || ctx.definedOf(type)) {
          fail(arg, `unsupported ${name} tuple element`);
        }
        values.push({ type, ir: fields ? { kind: 'field', input, name: fields[i].name }
          : { kind: 'unwrap', value: { kind: 'arrayat', input, index: { kind: 'literal', type: 'f64', value: String(i) } } } });
      }
    }
    if (gathered) values.push(gathered);
    ir.callback = detached(fn, locals, values.map(value => value.type), result, `a ${name} callback`, adoptAs, Boolean(gathered));
    ir.args = values.map(value => value.ir);
    return bindings.reduceRight((then, binding) => ({ ...binding, then }), ir);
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

  // `process.nextTick` of Node.js's `process` (from @types/node or the compiler's declarations).
  function isNextTick(node) {
    return ts.isPropertyAccessExpression(node) && node.name.text === 'nextTick' && ts.isIdentifier(node.expression)
      && node.expression.text === 'process' && scheduler(node.expression);
  }

  function isGlobalCall(node, name) {
    return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name
      && scheduler(node.expression);
  }

  // A parameter captured here needs an owned closure even if it is only
  // called. The callback can run after the enclosing invocation returns.
  function runsLater(fn) {
    if (isAsync(fn)) return true;
    let node = fn;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const call = node.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(node)) return false;
    const callee = call.expression;
    return isNextTick(callee) || isGlobalCall(call, 'queueMicrotask')
      || ts.isIdentifier(callee) && TIMERS.has(callee.text) && scheduler(callee)
      || ts.isPropertyAccessExpression(callee) && ['then', 'catch', 'finally'].includes(callee.name.text)
        // Class declarations scan parameters before typeAt exists. Only the symbol matters.
        && isPromiseType(checker.getNonNullableType(checker.getTypeAtLocation(callee.expression)));
  }

  // Whether any object or class of the program has a member named `then`.
  let thenDefined;
  function definesThen() {
    if (thenDefined !== undefined) return thenDefined;
    const named = name => name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === 'then'
      || Boolean(name) && ts.isComputedPropertyName(name)
        // (A well-known symbol is no string key.)
        && !(ts.isPropertyAccessExpression(name.expression) && name.expression.expression.getText() === 'Symbol');
    thenDefined = ctx.sourceFiles().some(file => {
      let found = false;
      (function scan(node) {
        if (found) return;
        if ((ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)
              || ts.isShorthandPropertyAssignment(node) || ts.isGetAccessorDeclaration(node)) && named(node.name)
            || ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken
              && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'then') found = true;
        else ts.forEachChild(node, scan);
      })(file);
      return found;
    });
    return thenDefined;
  }

  // Both explicit await and an async generator's implicit awaits read then
  // immediately and queue its invocation before suspending the body.
  // Await results of a new promise made by assimilating a thenable.
  const assimilated = new WeakSet();
  function awaitOperand(node, locals, expected) {
    const adopted = assimilate(node, locals, false, expected);
    if (adopted) {
      // A PromiseLike value that is a promise is awaited itself, so it is not fresh.
      if (!likeResults.has(adopted)) assimilated.add(adopted);
      return adopted;
    }
    if (!isThenable(ctx.typeAt(node))) return ctx.expression(node, locals);
    // Package thenables are already assimilated by the interop boundary.
    let value;
    try {
      value = ctx.expression(node, locals);
    } catch {
      value = undefined;
    }
    const either = value && promiseOrThenable(node, value);
    if (either) return either;
    // A dynamic value is data: it holds no promise, and no thenable where the program defines none.
    if (value?.type === 'dyn' && !definesThen()) return value;
    // Nor does a primitive an `unknown` parameter was given in this copy of the function.
    if (['f64', 'text', 'bool', 'bigint', 'symbol'].includes(value?.type)) return value;
    // (An `unknown` given `null` or `undefined` is still an `unknown`, which holds which it was.)
    if (value?.type === 'undefined') return { type: 'dyn', ir: ctx.coerce(value, 'dyn', node) };
    if (!promisedOf(value?.type)) fail(node, 'awaiting a thenable that is not a Promise is unsupported');
    return value;
  }

  // A `PromiseLike<T>` expression (or a union naming the promise and a thenable class) as
  // PromiseResolve makes it: see `promiseOrThenable`. Undefined for any other expression.
  const likeResults = new WeakSet();
  function likeValue(node, locals, defer) {
    const type = ctx.typeAt(node);
    const parts = type.isUnion() ? type.types : [type];
    if (!parts.some(part => ctx.promiseLikeRoots?.(part)) && !(parts.some(isPromiseType) && parts.length === 2)) return;
    const value = ctx.expression(node, locals);
    const either = value && promiseOrThenable(node, value, defer);
    if (either) likeResults.add(either);
    return either;
  }

  // A value that is a promise or an instance of one of the program's thenable classes (a
  // `PromiseLike<T>`, held as a union of the promise and the classes' root): the promise
  // itself, or a new promise that calls the instance's then in a job, as PromiseResolve does.
  // `defer` leaves the lookup of then to whoever adopts the new promise (a combinator, the
  // resolving function or an async function's return), as Node reads it there.
  function promiseOrThenable(node, value, defer = false, source = ctx.typeAt(node)) {
    const union = ctx.unionAt(value.type);
    const pending = union?.members.find(promisedOf);
    const objects = union?.members.filter(member => member.startsWith('class<'));
    if (!pending || !objects.length || union.members.length !== objects.length + 1 || union.type !== value.type) return;
    const parts = source.isUnion() ? source.types : [source];
    const thenable = parts.find(part => !isPromiseType(part) && isThenable(part)) ?? source;
    // A PromiseLike value: the roots of the classes it may hold. Otherwise (`Promise<T> | C`)
    // the one class named.
    const roots = ctx.promiseLikeRoots?.(thenable) ?? [{ type: objects[0], instance: thenable }];
    if (roots.length !== objects.length || roots.some(root => !objects.includes(root.type))) return;
    const awaited = checker.getAwaitedType(source);
    const inner = awaited && ctx.valueType(awaited);
    if (!inner || promisedOf(pending) !== inner) fail(node, 'unsupported thenable result');
    const type = `promise<${inner}>`;
    const name = ctx.receiverName();
    const input = { kind: 'variable', name };
    const adopted = [];
    for (const root of roots) {
      const binding = ctx.thenBinding(node, root.instance);
      if (!binding) return;
      adopted.push(boundThenable(node, { kind: 'union', op: 'get', value: input, type: root.type }, binding, type, inner, defer, root.instance).ir);
    }
    // Is it the promise, else each root's instance in turn (the last needs no test).
    const tests = [pending, ...roots.slice(0, -1).map(root => root.type)];
    const branches = [{ kind: 'union', op: 'get', value: input, type: pending }, ...adopted];
    const then = tests.reduceRight((no, test, index) => ({ kind: 'conditional',
      test: { kind: 'union', op: 'is', value: input, type: test }, yes: branches[index], no }), branches.at(-1));
    return { type, ir: { kind: 'bind', name, value: value.ir, then } };
  }

  // Whether a function returning a value or a promise of it returned the value, and that value
  // (src/direct-results.mjs writes both).
  function directResult(node, locals) {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || ![IS_DIRECT, DIRECT_VALUE].includes(node.expression.text)) return undefined;
    const [argument] = node.arguments;
    const value = ctx.expression(argument, locals);
    // (`void | Promise<void>` is held as a promise that may be missing.)
    if (promisedOf(ctx.definedOf(value.type)) && node.expression.text === IS_DIRECT) {
      return { type: 'bool', ir: { kind: 'isundefined', value: value.ir, negate: false } };
    }
    if (!promisedOf(value.type)) fail(argument, 'this result of a value or a promise of it is unsupported');
    const take = node.expression.text === DIRECT_VALUE;
    return { type: take ? promisedOf(value.type) : 'bool', ir: { kind: 'promisedirect', value: value.ir, take } };
  }

  // Promise expressions; undefined for anything else.
  function expression(node, locals) {
    const direct = directResult(node, locals);
    if (direct) return direct;
    if (ts.isAwaitExpression(node)) {
      let fn = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      // (A top-level `await` of module code that `init()` runs is in its async function.)
      if (!isAsync(fn) && !(!fn && ctx.moduleAwait())) fail(node, 'await is only supported directly inside an async function');
      const value = awaitOperand(node.expression, locals);
      // `await null;` / `await undefined;` for its pause alone: one promise job.
      if (!value.ir && ts.isExpressionStatement(node.parent)) {
        return { type: 'void', ir: { kind: 'await', value: { kind: 'void' }, fresh: true } };
      }
      const operand = ctx.stripParens(node.expression);
      const settled = settleUnion(value, node, true);
      if (settled) return settled;
      // `await p` of a `Promise<T> | undefined`: the promise when it is set, else `undefined` (one
      // job either way, as for a promise or a plain value).
      const held = promisedOf(ctx.definedOf(value.type) ?? '');
      if (held) {
        const name = ctx.receiverName();
        const input = { kind: 'variable', name };
        const awaited = { kind: 'await', value: { kind: 'unwrap', value: input }, fresh: false };
        // (A promise that itself may give `undefined` gives the same type.)
        const missing = (ctx.definedOf(held) || ctx.nullishOf(held)) && ctx.valueType(ctx.typeAt(node)) === held;
        const type = held === 'void' ? 'void' : missing ? held : ctx.optionalOf(held);
        const empty = held === 'void' ? { kind: 'await', value: { kind: 'void' }, fresh: true }
          : { kind: 'await', value: { kind: 'undefined', type, annotated: missing }, fresh: true };
        return { type, ir: { kind: 'bind', name, value: value.ir, then: { kind: 'conditional',
          test: { kind: 'isundefined', value: input, negate: false }, yes: empty,
          no: held === 'void' || missing ? awaited : { kind: 'some', value: awaited } } } };
      }
      const inner = promisedOf(value.type);
      const fresh = assimilated.has(value)
        || !(ts.isIdentifier(operand) || ts.isPropertyAccessExpression(operand) || ts.isElementAccessExpression(operand));
      if (inner) return { type: inner, ir: { kind: 'await', value: value.ir, fresh } };
      // `await null` / `await undefined`: a job for nothing.
      if (value.type === 'undefined') return { type: 'undefined', ir: { kind: 'await', value: { kind: 'void' }, fresh: true } };
      return { type: value.type, ir: { kind: 'await', value: ctx.owned(value, node.expression).ir ?? value.ir, fresh: true } };
    }
    const head = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression : node;
    if (ts.isIdentifier(head) && (HOST_GLOBALS.has(head.text) || UNSUPPORTED_SCHEDULING.has(head.text)) && ctx.builtin(head)) {
      if (HOST_GLOBALS.has(head.text)) fail(head, `${head.text} is not provided by the host platform layer yet`);
      fail(head, `${head.text} is unsupported`);
    }
    if (isNextTick(node)) fail(node, 'process.nextTick can only be called as a statement, with one callback');
    if (ts.isNewExpression(node) && isPromiseGlobal(node.expression)) return newPromise(node, locals);
    const packet = capability(node, locals);
    if (packet && node.name.text === 'promise') return { type: packet.type, ir: { kind: 'variable', name: packet.name } };
    const stored = packet?.capability.get(node.name.text);
    if (stored?.valueName) return { type: stored.valueType, ir: { kind: 'variable', name: stored.valueName } };
    if (ts.isIdentifier(node) && locals.get(checker.getSymbolAtLocation(node))?.capability) {
      fail(node, 'only promise, resolve and reject reads on a Promise.withResolvers binding are supported');
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = node.expression;
    const local = resolverLocal(callee, locals);
    if (local?.resolver) return settle(node, local, locals);
    if (ts.isIdentifier(callee)) {
      if (callee.text === 'queueMicrotask' && ctx.builtin(callee)) fail(node, 'queueMicrotask can only be called as a statement');
      if (TIMERS.has(callee.text) && scheduler(callee)) return { type: 'f64', ir: scheduling(node, locals) };
      if (['clearTimeout', 'clearInterval', 'clearImmediate'].includes(callee.text) && scheduler(callee)) return clearTimer(node, locals);
    }
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && !node.questionDotToken
        && ['ref', 'unref', 'hasRef', 'refresh'].includes(callee.name.text) && scheduler(callee.name)) {
      const receiver = ctx.typeAt(callee.expression);
      const handle = receiver.aliasSymbol?.name ?? receiver.getSymbol()?.name;
      if (['NodeTimeoutHandle', 'NodeImmediateHandle', 'Timeout', 'Immediate'].includes(handle)) {
        if (node.arguments.length) fail(node, 'timer handle methods take no arguments');
        const value = ctx.expression(callee.expression, locals);
        if (value.type !== 'f64') fail(callee, 'unsupported timer handle');
        const method = callee.name.text;
        const immediate = handle === 'NodeImmediateHandle' || handle === 'Immediate';
        if (method === 'refresh' && !refreshable) {
          refreshable = true;
          for (const timeout of timeouts) timeout.refreshable = true;
          timeouts.length = 0;
        }
        const op = { ref: 'timerRef', unref: 'timerUnref', refresh: 'timerRefresh',
          hasRef: immediate ? 'immediateHasRef' : 'timerHasRef' }[method];
        return { type: method === 'hasRef' ? 'bool' : 'f64', ir: { kind: 'host', op, args: [value.ir] } };
      }
    }
    if (ts.isPropertyAccessExpression(callee) && isPromiseGlobal(callee.expression)) return promiseStatic(node, locals);
    if (ts.isPropertyAccessExpression(callee) && ['then', 'catch', 'finally'].includes(callee.name.text)
        && !ctx.optionalLink(callee)) {
      const receiver = ctx.typeAt(callee.expression);
      if (isPromiseType(receiver) || callee.name.text === 'then' && ctx.promiseOnly?.(receiver)) return promiseMethod(node, locals);
      if (callee.name.text === 'then' && isThenable(receiver) && !ctx.thenBinding(callee.expression)) {
        fail(node, 'direct calls on this thenable are unsupported');
      }
    }
    // A host operation (`crypto.subtle.digest(...)`) copies its arguments when called.
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const host = declaration && isDefaultLibrary(declaration.getSourceFile());
    if (isPromiseType(ctx.typeAt(node)) && !host && !streamsRuntimeCall(node, declaration)) checkAsyncArguments(node.arguments, locals);
    return undefined;
  }

  // A call inside the streams runtime (src/streams-runtime.ts) to one of its functions, or to an
  // underlying source's or sink's function: the chunks it passes on are ones it owns and never
  // changes (the program's own calls are checked where it makes them).
  function streamsRuntimeCall(node, declaration) {
    return Boolean(declaration && streamsRuntime(declaration) && streamsRuntime(node));
  }
  // Whether `node` is in a declaration of the streams runtime, whose names start with `__tsr`.
  function streamsRuntime(node) {
    let top = node;
    while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
    return (ts.isFunctionDeclaration(top) || ts.isClassDeclaration(top) || ts.isInterfaceDeclaration(top))
      && /^__[Tt]sr/u.test(top.name?.text ?? '');
  }

  // Statements: `await x;`, `void promise;`, scheduling calls and promise operations for
  // their effect. Undefined for anything else.
  function statement(node, locals) {
    if (ts.isVoidExpression(node)) {
      const value = expression(ctx.stripParens(node.expression), locals) ?? ctx.expression(node, locals);
      return value.ir ? [{ kind: 'expr', value: value.ir }] : [];
    }
    if (isGlobalCall(node, 'queueMicrotask') || isGlobalCall(node, 'setTimeout') || isGlobalCall(node, 'setInterval')
        || isGlobalCall(node, 'setImmediate') || ts.isCallExpression(node) && isNextTick(node.expression)) {
      return [{ kind: 'expr', value: scheduling(node, locals) }];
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
    // `() => void | Promise<void>`: the function always returns its promise.
    const optional = ctx.definedOf(result);
    if (promisedOf(optional)) {
      const value = ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, optional, [], false));
      return [{ kind: 'return', value: { kind: 'some', value } }];
    }
    if (!promisedOf(result)) fail(fnNode, 'an async callback must be used where a Promise is expected');
    return [{ kind: 'return', value: ctx.withFunction(fnNode, () => asyncBody(fnNode, scope, result, [], false)) }];
  }

  return { isAsync, valueType, coerce, seenAs, asyncBody, asyncCallback, expression, statement, isPromiseType, errorValue, errorOptionsCause, newError,
    getterResult, getterReturn, checkGetterRead, getterTypeof, commonHandler, widenHandler, tupleItem,
    undefinedOnly, voidValue: VOID_VALUE, defineThenable, returnedThenable, awaitOperand, runsLater, withResolvers, isNextTick, hasSymbolReason: () => symbolReason, detached };
}
