// Generators and the iteration protocol (see docs/language/generators.md).
//
// A generator object, and any other iterator or iterable the program uses (`Iterable<T>`,
// `IterableIterator<T>`, `Iterator<T>`), is `gen<T>`: a shared handle to a resumable body. A
// generator function returns a `generator` IR expression whose body the emitter runs as a Rust
// `async` block, one `yield` per `next()` (native/src/emitter/generators.rs). An array used
// where an iterable is expected becomes an iterator over a copy of its elements.
//
// A generator's body runs later, from `next()`, so it owns copies of its arguments (as an async
// function does). JavaScript would share an array, record or byte array argument with the
// caller, so a copy is exact only when nothing can change the original while the generator is
// alive: such an argument must be fresh, module data, or a local nothing changes, and a
// parameter of the calling function only when the generator cannot outlive that call.
import ts from 'typescript';
import { DYN } from './dynamic.mjs';
import { promisedOf } from './promises.mjs';
import { assignedWithin, constantPerIteration, madeInIteration } from './captures.mjs';

const K = ts.SyntaxKind;

// `a;b<c;d>;e` split at the semicolons outside angle brackets.
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '<') depth++;
    else if (text[index] === '>') depth--;
    else if (text[index] === ';' && !depth) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// `gen<T>` (or `agen<T>` for an async generator) yields T, returns nothing and is sent nothing;
// `gen<T;R;N>` returns R and is sent N by `next(value)`, each `void`/`unit` or an optional (a
// done generator gives `undefined`, and `next()` sends it).
function generatorParts(type) {
  const match = /^(a?gen)<(.*)>$/u.exec(type ?? '');
  if (!match) return undefined;
  const [yields, returns = 'void', sent = 'unit'] = splitTop(match[2]);
  return { yields, returns, sent, async: match[1] === 'agen' };
}
const generatorType = ({ yields, returns = 'void', sent = 'unit', async = false }) => {
  const base = async ? 'agen' : 'gen';
  return returns === 'void' && sent === 'unit' ? `${base}<${yields}>` : `${base}<${yields};${returns};${sent}>`;
};
const yieldedOf = type => {
  const parts = generatorParts(type);
  return parts && !parts.async ? parts.yields : undefined;
};
// `step<T;R>`: an iterator result (`IteratorResult<T, R>`) that a plain optional cannot hold.
const stepOf = type => {
  const match = /^step<(.*)>$/u.exec(type ?? '');
  if (!match) return undefined;
  const [yields, returns] = splitTop(match[1]);
  return { yields, returns };
};
// Library types compiled as iterators.
const ITERATORS = new Set(['Generator', 'Iterable', 'IterableIterator', 'Iterator', 'IteratorObject',
  'ArrayIterator', 'MapIterator', 'SetIterator', 'StringIterator', 'URLSearchParamsIterator']);
const ASYNC_ITERATORS = new Set(['AsyncGenerator', 'AsyncIterable', 'AsyncIterableIterator', 'AsyncIterator',
  'AsyncIteratorObject']);
const RESULTS = new Set(['IteratorYieldResult', 'IteratorReturnResult']);

export { yieldedOf, generatorParts, generatorType, stepOf };

export function createGeneratorLowering(ctx) {
  const { checker, fail, isDefaultLibrary } = ctx;
  const F = ts.TypeFlags;

  function libraryDeclared(symbol) {
    return Boolean(symbol?.declarations?.length)
      && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()));
  }

  const libraryNamed = (type, names) => {
    const symbol = type?.getSymbol?.() ?? type?.symbol;
    return Boolean(symbol && names.has(symbol.name) && libraryDeclared(symbol));
  };

  // What an iterator of the value type `inner` is: `gen<inner>`, or '' when it cannot be one.
  function iteratorOf(inner) {
    if (!inner || ['bytes', 'dataview', 'unit', 'nullunit', 'void'].includes(inner) || ctx.hasFn(inner)
        || inner.startsWith('mut<') || inner.includes('resolver<')) return '';
    return `gen<${inner}>`;
  }

  // A completion type that holds nothing: `void`, `undefined`, `any`, `unknown` or `never`.
  const empty = type => !type || Boolean(type.flags & (F.Void | F.Undefined | F.Any | F.Unknown | F.Never));

  // What a generator returns or is sent (`TReturn`, `TNext`): `none` ('void' or 'unit') when
  // it holds nothing, else an optional (a done generator gives `undefined`, and `next()` without
  // an argument sends it); '' when unsupported.
  function completionType(type, none) {
    if (empty(type)) return none;
    const owned = ctx.ownedType(type);
    if (!owned || !iteratorOf(owned)) return '';
    if (ctx.definedOf(owned) || owned.startsWith('nullish<')) return owned;
    return ctx.optionalOf(owned);
  }

  // `TNext` as TypeScript gives it when it is not declared: any value may be sent.
  const anySent = type => Boolean(type && type.flags & (F.Any | F.Unknown));

  // Whether the program sends or receives a value through a generator typed that way; its
  // generators are then sent dynamic values.
  let sending;
  function dynamicSent() {
    if (sending !== undefined) return sending;
    sending = false;
    const untyped = fn => {
      const signature = fn && checker.getSignatureFromDeclaration(fn);
      const type = signature && checker.getReturnTypeOfSignature(signature);
      return Boolean(type && libraryNamed(type, new Set(['Generator', 'AsyncGenerator'])))
        && anySent(checker.getTypeArguments(type)?.[2]);
    };
    for (const file of ctx.sourceFiles()) {
      (function scan(node) {
        if (sending) return;
        if (ts.isYieldExpression(node) && !node.asteriskToken) {
          let used = node;
          while (ts.isParenthesizedExpression(used.parent)) used = used.parent;
          if (!ts.isExpressionStatement(used.parent) && untyped(enclosingGenerator(node))) sending = true;
        } else if (ts.isCallExpression(node) && node.arguments.length && ts.isPropertyAccessExpression(node.expression)
            && node.expression.name.text === 'next') {
          const type = checker.getTypeAtLocation(node.expression.expression);
          if (libraryNamed(type, new Set(['Generator', 'AsyncGenerator'])) && anySent(checker.getTypeArguments(type)?.[2])) sending = true;
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    return sending;
  }

  // The result type of `next()`: an iterator result (`step<T;R>`), never the bare value,
  // which would be told apart from the `{ value, done }` object Node.js has.
  function resultType(yields, returns) {
    return `step<${yields};${returns}>`;
  }

  // `Generator<T, R, N>`, `Iterable<T>`, ... → `gen<..>` ('' when unsupported); an iterator
  // result (`IteratorResult<T, R>`) → its result type; undefined for other types.
  function valueType(type) {
    const isAsync = libraryNamed(type, ASYNC_ITERATORS);
    if (isAsync || libraryNamed(type, ITERATORS)) {
      const [value, returned, sent] = checker.getTypeArguments(type) ?? [];
      if (!value) return '';
      const yields = iteratorOf(ctx.ownedType(value)) && ctx.ownedType(value);
      const returns = completionType(returned, 'void');
      const next = libraryNamed(type, new Set(['Generator', 'AsyncGenerator'])) && anySent(sent) && dynamicSent()
        ? 'dyn' : completionType(sent, 'unit');
      if (!yields || !returns || !next || isAsync && yields.includes('promise<')) return '';
      return generatorType({ yields, returns, sent: next, async: isAsync });
    }
    const result = resultOf(type);
    if (result) {
      if (result.unsupported) return '';
      const inner = result.value && ctx.ownedType(result.value);
      if (!inner || !iteratorOf(inner)) return '';
      return resultType(inner, result.returnType ?? 'void');
    }
    return undefined;
  }

  // `IteratorResult<T, R>` (or one of its members, once narrowed): the yielded type, the
  // returned type (`returnType`, a completion type), and whether it can be a yield result or a
  // return result.
  function resultOf(type) {
    const parts = type?.isUnion?.() ? type.types : [type];
    if (!type || !parts.every(part => libraryNamed(part, RESULTS))) return undefined;
    const yielded = parts.find(part => (part.getSymbol?.() ?? part.symbol).name === 'IteratorYieldResult');
    const returned = parts.find(part => (part.getSymbol?.() ?? part.symbol).name === 'IteratorReturnResult');
    const returnType = returned ? completionType(checker.getTypeArguments(returned)?.[0], 'void') : undefined;
    if (returnType === '') return { unsupported: true };
    return { value: yielded && checker.getTypeArguments(yielded)?.[0], yields: Boolean(yielded), returns: Boolean(returned), returnType };
  }

  const isGenerator = fnNode => Boolean(fnNode?.asteriskToken);

  // The body of a generator function returning `result` (`gen<..>`, or `agen<..>` for an async
  // generator): a `generator` block.
  function body(fnNode, scope, result, prefix = []) {
    const isAsync = Boolean(fnNode.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword));
    const parts = generatorParts(result);
    if (!parts || parts.async !== isAsync) {
      fail(fnNode.type ?? fnNode, isAsync ? 'an async generator must return an AsyncGenerator, AsyncIterable or AsyncIterator of a supported type'
        : 'a generator must return a Generator, Iterable or Iterator of a supported type');
    }
    const lowered = ctx.lowerList(fnNode.body.statements, scope, parts.returns);
    if (parts.returns === 'void' && lowered.at(-1)?.kind === 'return') {
      // A final return is redundant, but an awaited void result can still
      // suspend, run thenable callbacks or reject the last request.
      const { value } = lowered.pop();
      if (value.kind !== 'void') lowered.push({ kind: 'expr', value });
    }
    return { kind: 'generator', type: result, body: [...prefix, ...lowered], owns: true };
  }

  // The generator type of the generator function a node is in.
  function bodyType(node) {
    const fn = enclosingGenerator(node);
    if (!fn) fail(node, 'yield is only supported directly inside a generator function');
    const parts = generatorParts(ctx.valueType(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn))));
    if (!parts) fail(node, 'unsupported generator type');
    return parts;
  }

  // The generator function a `yield` belongs to.
  function enclosingGenerator(node) {
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    return isGenerator(fn) ? fn : undefined;
  }

  // `yield value;` and `yield* iterable;` as statements; undefined for anything else.
  function statement(node, locals) {
    if (ts.isCallExpression(node)) {
      // `iterator.next(value);` and the like, for their effect.
      const value = expression(node, locals);
      return value && ['gennext', 'genresume'].includes(value.ir.kind) ? [{ kind: 'expr', value: value.ir }] : undefined;
    }
    if (!ts.isYieldExpression(node)) return undefined;
    const { yields } = bodyType(node);
    if (node.asteriskToken) return [{ kind: 'yieldfrom', input: delegated(node, locals).ir }];
    return [{ kind: 'yield', value: yielded(node, locals) }];
  }

  // The value a `yield` gives out: in an async generator, awaited first.
  function yielded(node, locals) {
    const { yields, async } = bodyType(node);
    if (!node.expression) {
      const value = ctx.coerce({ type: 'undefined', ir: null }, yields, node);
      return async ? { kind: 'await', value, fresh: true } : value;
    }
    const value = async ? ctx.awaitOperand(node.expression, locals, yields) : ctx.expression(node.expression, locals);
    const inner = async && promisedOf(value.type);
    if (inner) return ctx.coerce({ type: inner, ir: { kind: 'await', value: value.ir, fresh: true } }, yields, node.expression);
    const coerced = ctx.coerce(ctx.owned(value, node.expression), yields, node.expression);
    return async ? { kind: 'await', value: coerced, fresh: true } : coerced;
  }

  // `return value` in an async generator awaits the value first; undefined elsewhere.
  function asyncReturn(node, locals, result) {
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (!isGenerator(fn) || !fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) || !node.expression) return undefined;
    const value = ctx.awaitOperand(node.expression, locals, ctx.definedOf(result) ?? result);
    const inner = promisedOf(value.type);
    const awaited = inner
      ? { type: inner, ir: { kind: 'await', value: value.ir, fresh: true } }
      : { type: value.type, ir: { kind: 'await', value: ctx.owned(value, node.expression).ir, fresh: true } };
    // `return yield* inner` of an iterator returning nothing (or `return undefined`) in a
    // generator returning nothing: the value is evaluated, then `undefined` is awaited.
    if (result === 'void' && !inner && ['undefined', 'unit', 'void'].includes(awaited.type)) {
      const unit = { kind: 'literal', type: 'unit', value: 'undefined' };
      return [...awaited.ir.value ? [{ kind: 'expr', value: awaited.ir.value }] : [],
        { kind: 'expr', value: { kind: 'await', value: unit, fresh: true } }, { kind: 'return', value: { kind: 'void' } }];
    }
    return ctx.coerce(awaited, result, node.expression);
  }

  // Strings are immutable. URLSearchParams must retain the original list.
  function iterableInput(value, node) {
    if (value.type === 'host<urlsearchparams>') return paramsIterator(value);
    if (ctx.collectionType(node)) return collectionInput(value, node);
    return value.type === 'text'
      ? { type: 'array<text>', ir: { kind: 'textop', op: 'codepoints', input: value.ir, args: [] } }
      : value;
  }

  // Async-from-sync awaits a done result too. A completed iterator can
  // subsequently return undefined even when the promise fulfills with T.
  function asyncCompletion(parts) {
    if (!parts || parts.async) return;
    const value = promisedOf(ctx.definedOf(parts.returns) ?? '');
    if (value) return value === 'void' || ctx.definedOf(value) ? value : ctx.optionalOf(value);
  }

  // What `for await` iterates, as an async iterator: an async iterator itself, or an array or
  // sync iterator of values or promises (an async-from-sync iterator, whose values are
  // awaited). An array is copied when the loop starts, exact only while nothing can change it.
  function asyncIterable(value, node) {
    value = iterableInput(value, node);
    const parts = generatorParts(value.type);
    if (parts?.async) return iterate(value);
    const element = ctx.elementOf(value.type) ?? parts?.yields;
    if (!element) fail(node, `for await needs an async iterable, an array or an iterable, got ${value.type}`);
    if (ctx.elementOf(value.type)) checkCopied(node, 'for await over an array');
    const yields = promisedOf(element) ?? element;
    // A loop discards the completion, but a promised value from next() or
    // return() must settle before the async-from-sync wrapper can discard it.
    const returns = asyncCompletion(parts);
    const type = generatorType({ yields, returns, sent: returns && parts.sent, async: true });
    return { type, ir: { kind: 'genasyncfrom', input: iterate(value).ir } };
  }

  // Only private, directly called module functions have a closed set of
  // arguments. Passing the function as a value would add unknown callers.
  function generatorArguments(param) {
    const fn = param.parent;
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !ts.isSourceFile(fn.parent)
        || !ts.isExternalModule(fn.parent) || param.dotDotDotToken) return false;
    const symbol = checker.getSymbolAtLocation(fn.name);
    const module = checker.getSymbolAtLocation(fn.parent);
    if (!symbol || !module || checker.getExportsOfModule(module).some(item =>
      (item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item) === symbol)) return false;
    const index = fn.parameters.indexOf(param);
    let calls = 0;
    function unknown(node) {
      if (ts.isTypeNode(node)) return false;
      if (ts.isIdentifier(node) && node !== fn.name && ctx.referenced(node) === symbol) {
        let callee = node;
        while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
        const call = callee.parent;
        if (!ts.isCallExpression(call) || call.expression !== callee || call.arguments.some(ts.isSpreadElement)
            || checker.getResolvedSignature(call)?.declaration !== fn) return true;
        calls++;
        const input = call.arguments[index] ?? param.initializer;
        return !input || !fromGeneratorCall(input);
      }
      return ts.forEachChild(node, unknown);
    }
    return !unknown(fn.parent) && calls > 0;
  }

  // Check every possible assignment, including writes in nested functions.
  // A pattern, loop target or compound assignment isn't a plain rebind.
  function generatorWrites(owner, decl, symbol) {
    let assigned = false;
    function unknown(node) {
      if (ts.isTypeNode(node)) return false;
      if (ts.isIdentifier(node) && node !== decl.name && ts.isAssignmentTarget(node) && ctx.referenced(node) === symbol) {
        let left = node;
        while (ts.isParenthesizedExpression(left.parent)) left = left.parent;
        const write = left.parent;
        assigned = true;
        return !ts.isBinaryExpression(write) || write.left !== left || write.operatorToken.kind !== K.EqualsToken
          || !fromGeneratorCall(write.right);
      }
      return ts.forEachChild(node, unknown);
    }
    return !unknown(owner) && (ts.isParameter(decl) || Boolean(decl.initializer) || assigned);
  }

  // Trace only the provenance of a stored iterator. Delegation still uses
  // the original handle, including any earlier next() calls on that handle.
  const generatorBindings = new Map();
  function fromGeneratorCall(node) {
    const source = ctx.stripParens(node);
    if (ts.isCallExpression(source)) return isGenerator(checker.getResolvedSignature(source)?.declaration);
    if (ts.isConditionalExpression(source)) return fromGeneratorCall(source.whenTrue) && fromGeneratorCall(source.whenFalse);
    if (!ts.isIdentifier(source)) return false;
    const symbol = checker.getSymbolAtLocation(source);
    const decl = symbol?.valueDeclaration;
    if (!decl || !(ts.isParameter(decl) || ts.isVariableDeclaration(decl)
        && ts.isVariableStatement(decl.parent.parent) && decl.parent.flags & ts.NodeFlags.BlockScoped)
        || !ts.isIdentifier(decl.name)) return false;
    const owner = ts.getContainingFunction(decl);
    if (!owner) return false;
    if (generatorBindings.has(decl)) return generatorBindings.get(decl);
    generatorBindings.set(decl, false); // Cyclic aliases cannot prove their own origin.
    const known = (!decl.initializer || fromGeneratorCall(decl.initializer))
      && (!ts.isParameter(decl) || generatorArguments(decl))
      && (ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const
        ? Boolean(decl.initializer) : generatorWrites(owner, decl, symbol));
    generatorBindings.set(decl, known);
    return known;
  }

  // Whether the value sent to a generator is one of a wider union the delegate is sent.
  function widens(from, to) {
    // Any value: the delegate has an undeclared `TNext`.
    if (to === 'dyn') {
      const value = ctx.definedOf(from) ?? from;
      return (ctx.unionAt(value)?.members ?? [value]).every(member => ['f64', 'text', 'bool', 'unit', 'dyn'].includes(member));
    }
    const [value, wider] = [ctx.definedOf(from), ctx.definedOf(to)];
    const members = wider && ctx.unionAt(wider)?.members;
    return Boolean(value && members) && (ctx.unionAt(value)?.members ?? [value]).every(member => members.includes(member));
  }

  // Whether `yield* expression` delegates to a generator that a `return(value)` passes through
  // unchanged: a call of a generator function (every method of that name) with no `return` or
  // `yield` inside a `finally` block, delegating only to such calls, arrays and strings.
  const passing = new Map();
  function passesReturn(expression) {
    const node = ctx.stripParens(expression);
    const type = checker.getTypeAtLocation(node);
    if (checker.isArrayType(type) || checker.isTupleType(type) || type.flags & F.StringLike) return true;
    if (!ts.isCallExpression(node)) return false;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (!declaration?.asteriskToken || !declaration.body) return false;
    if (!ts.isMethodDeclaration(declaration)) return passesThrough(declaration);
    // An override could be the method called.
    const name = declaration.name.getText();
    return ctx.sourceFiles().every(file => {
      let all = true;
      (function scan(child) {
        if (!all) return;
        if ((ts.isMethodDeclaration(child) || ts.isPropertyAssignment(child) || ts.isPropertyDeclaration(child))
            && child.name.getText() === name && !(ts.isMethodDeclaration(child) && child.asteriskToken
              && (!child.body || passesThrough(child)))) all = false;
        else ts.forEachChild(child, scan);
      })(file);
      return all;
    });
  }
  function passesThrough(fn) {
    if (passing.has(fn)) return passing.get(fn);
    // A recursive delegation passes a return on if the rest of the body does.
    passing.set(fn, true);
    let passes = true;
    (function scan(node, cleaning) {
      if (!passes || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (cleaning && (ts.isReturnStatement(node) || ts.isYieldExpression(node))) passes = false;
      else if (ts.isYieldExpression(node) && node.asteriskToken && !passesReturn(node.expression)) passes = false;
      else if (ts.isTryStatement(node)) {
        scan(node.tryBlock, cleaning);
        if (node.catchClause) scan(node.catchClause, cleaning);
        if (node.finallyBlock) scan(node.finallyBlock, true);
      } else ts.forEachChild(node, child => scan(child, cleaning));
    })(fn.body, false);
    // (What was found to pass while this function was assumed to is not known to.)
    if (!passes) for (const [other, known] of passing) if (known) passing.delete(other);
    passing.set(fn, passes);
    return passes;
  }

  // The iterator (or array) a `yield*` delegates to.
  function delegated(node, locals) {
    const { yields, returns, sent, async } = bodyType(node);
    let input = sharedArrayIterator(iterableInput(ctx.owned(ctx.expression(node.expression, locals), node.expression), node.expression));
    const source = async && ctx.asyncClassIterator(input, node.expression, true);
    if (source) input = source.methods ? asyncAdapter(source.iterator, source.methods) : source.iterator;
    // In an async generator, an array or sync iterator goes through an async-from-sync
    // iterator, which awaits each value: of values or of promises of them.
    const awaited = type => async && promisedOf(type ?? '') || type;
    if (awaited(ctx.elementOf(input.type)) === yields) {
      if (async) checkCopied(node.expression, 'yield* over an array');
      return input;
    }
    input = iterate(input);
    let inner = generatorParts(input.type);
    if (async && inner && !inner.async) {
      const completion = asyncCompletion(inner);
      if (returns !== 'void' && completion) {
        // A hand-written return method could inspect the raw argument, which
        // is not a promise. Only a generator can carry it opaquely.
        if (!fromGeneratorCall(node.expression)) {
          fail(node.expression, 'yield* with a typed return and a promised completion needs a direct sync generator call or a binding whose assignments and arguments all come from sync generators');
        }
      }
      inner = { ...inner, yields: awaited(inner.yields), returns: completion ?? inner.returns, async: true };
    }
    if (!inner || inner.async !== async || inner.yields !== yields) {
      fail(node.expression, `yield* needs an iterator or array of ${yields}, got ${input.type}`);
    }
    // `return(value)` passes through the delegate, and `value` has this generator's type.
    if (returns !== 'void' && inner.returns !== 'void' && inner.returns !== returns && !passesReturn(node.expression)) {
      fail(node.expression, `yield* of an iterator returning ${inner.returns} in a generator returning ${returns} needs a call of a generator function that cannot override or suspend a return() (no return or yield in a finally block)`);
    }
    if (inner.sent !== 'unit' && sent !== 'unit' && inner.sent !== sent && !widens(sent, inner.sent)) {
      fail(node.expression, `yield* of an iterator sent ${inner.sent} in a generator sent ${sent} is unsupported`);
    }
    return input;
  }

  // `yield value` and `yield* iterator` whose value is used.
  function yieldValue(node, locals) {
    const { sent, async } = bodyType(node);
    let value;
    if (node.asteriskToken) {
      const input = delegated(node, locals);
      const inner = generatorParts(input.type);
      const result = inner ? (async && asyncCompletion(inner) || inner.returns) : 'void';
      value = { type: result === 'void' ? 'unit' : result, ir: { kind: 'yieldfrom', input: input.ir } };
    } else {
      if (sent === 'unit') {
        fail(node, 'the value of yield is unsupported where the generator type sends nothing (declare Generator<T, TReturn, TNext>)');
      }
      value = { type: sent, ir: { kind: 'yield', value: yielded(node, locals) } };
    }
    // TypeScript types the value without `undefined` when TNext (or TReturn) excludes it,
    // though `next()` without an argument (or a done iterator) gives `undefined`: unwrapping it
    // then panics.
    const expected = ctx.valueType(ctx.typeAt(node));
    if (expected && expected === ctx.definedOf(value.type)) return { type: expected, ir: { kind: 'unwrap', value: value.ir } };
    return value;
  }

  // Whether a statement yields (not counting functions nested in it).
  function yieldsIn(node) {
    let found = false;
    (function scan(child) {
      if (found || ts.isFunctionLike(child)) return;
      if (ts.isYieldExpression(child)) found = true;
      else ts.forEachChild(child, scan);
    })(node);
    return found;
  }

  // Whether `loop` is a `for...of` of a generator body that yields inside it.
  function suspendsInside(loop) {
    return ts.isForOfStatement(loop) && Boolean(enclosingGenerator(loop)) && yieldsIn(loop.statement);
  }

  // Whether nothing in the program changes an array in place that could be the one `node` gives:
  // then a copy of it reads the same as the array itself. An array of an element type assignable
  // to or from this one (a wider or narrower view of the same array) counts.
  const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
  let mutatedElements;
  function neverChanged(node) {
    const elementOfType = type => {
      const defined = type && checker.getNonNullableType(type);
      return defined && (checker.isArrayType(defined) ? checker.getTypeArguments(defined)[0] : undefined);
    };
    const element = elementOfType(ctx.typeAt(node));
    if (!element) return false;
    if (!mutatedElements) {
      mutatedElements = [];
      const note = receiver => {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
        const parts = type.isUnion() ? type.types : [type];
        for (const part of parts) {
          if (checker.isArrayType(part)) mutatedElements.push(checker.getTypeArguments(part)[0]);
          else if (part.flags & (F.Any | F.Unknown)) mutatedElements.push(part);
        }
      };
      for (const file of ctx.sourceFiles()) {
        (function scan(child) {
          if (ts.isPropertyAccessExpression(child)) {
            const parent = child.parent;
            if (MUTATORS.has(child.name.text) && ts.isCallExpression(parent) && parent.expression === child
                || child.name.text === 'length' && ts.isAssignmentTarget(child)) note(child.expression);
          } else if (ts.isElementAccessExpression(child)
              && (ts.isAssignmentTarget(child) || ts.isDeleteExpression(child.parent))) {
            note(child.expression);
          }
          ts.forEachChild(child, scan);
        })(file);
      }
    }
    return !mutatedElements.some(other => checker.isTypeAssignableTo(element, other) || checker.isTypeAssignableTo(other, element));
  }

  // A loop over a collection in a generator body: when the collection is a field or module
  // state and the body yields, code running while the generator is suspended could change it,
  // which JavaScript's live iteration would see (the compiled loop reads it once).
  function checkSuspendedLoop(loop, input) {
    if (!enclosingGenerator(loop) || ctx.readsLive(loop)) return;
    let ir = input.ir;
    while (ir && ['unwrap', 'group', 'some'].includes(ir.kind)) ir = ir.value;
    if (ir?.kind !== 'load' || !yieldsIn(loop.statement) || neverChanged(loop.expression)) return;
    // As a shared handle the collection is read live, as JavaScript reads it.
    const message = 'iterating a field or module state across a yield is unsupported (JavaScript would see changes made while the generator is suspended); iterate a copy (for example [...x])';
    ctx.failShared(loop.expression, ctx.shareableKind(input.type), message);
  }

  // Whether a value of this compiler type holds an iterator (also inside records).
  function containsIterator(type, seen = new Set()) {
    if (!type) return false;
    if (type.includes('gen<')) return true;
    for (const [, name] of type.matchAll(/record<([A-Za-z0-9_]+)>/gu)) {
      if (seen.has(name)) continue;
      seen.add(name);
      if ((ctx.recordFields(`record<${name}>`) ?? []).some(field => containsIterator(field.type, seen))) return true;
    }
    return false;
  }

  // Whether the program has fields or module state that can hold iterators (class fields and
  // module variables whose types contain one).
  let storage;
  function iteratorStorage() {
    storage ??= ctx.sourceFiles().some(file => {
      let found = false;
      (function scan(node) {
        if (found) return;
        const holder = ts.isPropertyDeclaration(node) && ts.isClassLike(node.parent)
          || ts.isVariableDeclaration(node) && ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent);
        // (A function's own type, of a module function written as an arrow, holds nothing.)
        const type = holder ? ctx.ownedType(checker.getTypeAtLocation(node.name)) ?? '' : '';
        if (!/^(fn|func)</u.test(type) && containsIterator(type)) found = true;
        ts.forEachChild(node, scan);
      })(file);
      return found;
    });
    return storage;
  }

  // Whether an iterator in this function may be stored where it outlives it: passed to a
  // call, assigned, or put in an object or array literal (only where the program has fields
  // or module state that can hold iterators).
  function mayStore(fnNode) {
    if (!iteratorStorage()) return false;
    let stores = false;
    const holds = node => containsIterator(ctx.valueType(checker.getTypeAtLocation(node)) ?? '');
    (function scan(node) {
      if (stores) return;
      const parent = node.parent;
      if (ts.isExpression(node) && parent && holds(node) && (
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)
        || ts.isBinaryExpression(parent) && parent.right === node && parent.operatorToken.kind === K.EqualsToken
        || ts.isPropertyAssignment(parent) && parent.initializer === node || ts.isShorthandPropertyAssignment(parent)
        || ts.isArrayLiteralExpression(parent))) {
        stores = true;
        return;
      }
      ts.forEachChild(node, scan);
    })(fnNode);
    return stores;
  }

  // Whether a generator made here could outlive the function being lowered (and see a
  // parameter's original change later): the function returns iterators or function values,
  // may store them in a collection parameter, a field or module state, or a closure in it
  // uses an iterator.
  function mayOutlive(fnNode) {
    if (!fnNode || isGenerator(fnNode) || fnNode.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) return false;
    const signature = ts.isFunctionLike(fnNode) && checker.getSignatureFromDeclaration(fnNode);
    if (!signature) return true;
    const result = ctx.valueType(checker.getReturnTypeOfSignature(signature)) ?? '';
    if (containsIterator(result) || /fn<|func<|promise</u.test(result)) return true;
    if (fnNode.parameters?.some(param => {
      const type = ctx.valueType(checker.getTypeAtLocation(param)) ?? '';
      return /^(array|dict|map)</u.test(type) && containsIterator(type);
    })) return true;
    let closes = false;
    (function scan(node) {
      if (closes) return;
      if (node !== fnNode && ts.isFunctionLike(node)) {
        (function uses(inner) {
          if (closes) return;
          if (ts.isIdentifier(inner) && containsIterator(ctx.valueType(checker.getTypeAtLocation(inner)) ?? '')) closes = true;
          ts.forEachChild(inner, uses);
        })(node);
        return;
      }
      ts.forEachChild(node, scan);
    })(fnNode);
    return closes || mayStore(fnNode);
  }

  // Whether the function being lowered changes `symbol` (a local or parameter).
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

  // A value an iterator keeps a copy of (a generator's argument, an array used as an iterable):
  // it must not change while the iterator is alive. `what` names the copying operation.
  function checkCopied(node, what) {
    const type = ctx.valueType(ctx.typeAt(node));
    // (A record whose fields change is one object, held by a handle: a copy of it is it.)
    if (!type || !(ctx.isComposite(type) || type === 'bytes' || type === 'dataview') || ctx.sharedRecord(type)) return;
    let base = ctx.stripParens(node);
    while (ts.isNonNullExpression(base) || ts.isAsExpression(base) || ts.isSatisfiesExpression(base)) base = ctx.stripParens(base.expression);
    if (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
      if (ctx.dataRoot(base)) return;
      // As a shared handle the field's collection is the iterator's too, as in JavaScript.
      const message = `${what} keeps a copy of this value, which JavaScript would share with the field it is read from; pass a copy (for example [...x])`;
      const kind = ctx.shareableKind(type);
      if (kind) ctx.failShared(node, kind, message);
      fail(node, message);
    }
    if (!ts.isIdentifier(base)) return;
    const symbol = ctx.referenced(base);
    const declaration = symbol?.valueDeclaration;
    const fn = ctx.currentFunction();
    const inside = declaration && fn && declaration.pos >= fn.pos && declaration.end <= fn.end;
    if (!inside) {
      if (ctx.dataRoot(base)) return;
      fail(node, `${what} keeps a copy of this value, which JavaScript would share; pass a copy (for example [...x])`);
    }
    // As a shared handle the collection is the caller's own, as JavaScript passes it.
    const refuse = message => {
      const kind = ctx.shareableKind(type);
      if (kind) ctx.failShared(node, kind, message);
      fail(node, message);
    };
    if (changes(symbol, { type })) refuse(`${what} keeps a copy of ${base.text}, which changes later; pass a copy (for example [...x])`);
    if (ts.isParameter(declaration) && declaration.parent === fn && mayOutlive(fn)) {
      refuse(`${what} keeps a copy of the parameter ${base.text}, which its caller may still change; pass a copy (for example [...x])`);
    }
  }

  // What a generator function written inside another function captures: its body runs
  // later, from next(), and keeps copies, exact only while the originals cannot change. (A
  // local that the body, or code after the generator function, changes is shared with it
  // through a cell.)
  function checkCaptures(fnNode, locals) {
    const fn = ctx.currentFunction();
    (function scan(node) {
      if (ts.isIdentifier(node)) {
        const symbol = ctx.referenced(node);
        const local = symbol && locals.get(symbol);
        if (local && !local.cell && !local.caught) {
          if (ctx.hasFn(local.type)) fail(node, `a generator cannot capture the function value ${node.text}`);
          // Borrowed bytes would be a copy: the program's byte arrays are shared handles instead.
          if (local.type === 'bytes' || local.type === 'dataview') {
            ctx.failShared(node, ctx.shareableKind(local.type), `a generator cannot capture the borrowed bytes ${node.text}`);
          }
          // A shared handle changed in place (not assigned again) is the same collection.
          const changed = ctx.sharedHandle(local.type) ? assignedWithin(ctx.currentFunction(), symbol, ctx.referenced)
            : changes(symbol, local);
          if (changed && !(madeInIteration(symbol, fnNode) && constantPerIteration(symbol, ctx.referenced))) {
            // A collection changed in place is shared as a handle.
            const kind = ctx.shareableKind(local.type);
            const message = `a generator cannot capture ${node.text}, which changes (JavaScript would share the variable)`;
            if (kind && !assignedWithin(ctx.currentFunction(), symbol, ctx.referenced)) ctx.failShared(node, kind, message);
            fail(node, message);
          }
          const declaration = symbol.valueDeclaration;
          if ((ctx.isComposite(local.type) || ctx.hasFn(local.type)) && !ctx.sharedHandle(local.type) && declaration
              && ts.isParameter(declaration) && declaration.parent === fn && mayOutlive(fn)) {
            const kind = ctx.shareableKind(local.type);
            const message = `a generator cannot capture the parameter ${node.text}: its caller may change it later`;
            if (kind) ctx.failShared(node, kind, message);
            fail(node, message);
          }
        }
      }
      ts.forEachChild(node, scan);
    })(fnNode.body);
  }

  // `(function* () { ... })()`: a generator made where it is written.
  function immediate(node, fnNode, locals) {
    let recursive = false;
    const selfSymbol = fnNode.name && checker.getSymbolAtLocation(fnNode.name);
    if (selfSymbol) {
      (function scan(child) {
        if (recursive) return;
        if (ts.isIdentifier(child) && child !== fnNode.name && ctx.referenced(child) === selfSymbol) {
          recursive = true;
        }
        ts.forEachChild(child, scan);
      })(fnNode);
    }
    if (recursive) {
      const fnType = ctx.valueType(checker.getTypeAtLocation(fnNode));
      const selfType = fnType?.startsWith('fn<') && !fnType.slice(3, -1).includes('fn<')
        ? 'func<' + fnType.slice(3) : undefined;
      if (!selfType) fail(fnNode, 'unsupported generator function signature');
      const selfName = `__tsr_gen_self${adapters++}`;
      const inner = new Map(locals);
      inner.set(selfSymbol, { name: selfName, type: selfType, mutable: false });
      checkArguments(node);
      const called = ctx.immediateCall(fnNode, node, inner);
      let funcNode;
      let cur = called.ir;
      while (cur?.kind === 'bind') {
        if (cur.value?.kind === 'func') { funcNode = cur.value; break; }
        cur = cur.then;
      }
      if (!funcNode && cur?.kind === 'callfunc' && cur.callee?.kind === 'func') funcNode = cur.callee;
      if (!funcNode || funcNode.value?.kind !== 'closure') {
        fail(fnNode, 'a generator expression referencing its own name must be a plain closure');
      }
      funcNode.recursive = true;
      funcNode.value.body.unshift({
        kind: 'let',
        name: selfName,
        type: funcNode.type,
        mutable: false,
        value: { kind: 'funcself', type: funcNode.type },
      });
      return called;
    }
    if (fnNode.parameters.length || node.arguments.length) {
      checkArguments(node);
      return ctx.immediateCall(fnNode, node, locals);
    }
    const type = ctx.valueType(ctx.typeAt(node));
    if (!generatorParts(type)) fail(node, 'unsupported generator type: ' + checker.typeToString(ctx.typeAt(node)));
    checkCaptures(fnNode, locals);
    const ir = ctx.withFunction(fnNode, () => body(fnNode, new Map(locals), type));
    return { type, ir: { ...ir, owns: false } };
  }

  // The arguments of a call of a generator function, which its body keeps.
  function checkArguments(node) {
    const signature = checker.getResolvedSignature(node);
    if (!isGenerator(signature?.declaration)) return;
    for (const arg of node.arguments) checkCopied(arg, 'a generator');
  }

  // An array, Map or Set where an iterator is expected: an iterator over a copy. A
  // generator returning or sent values where an iterator returning and sent nothing is
  // expected: an adapter forwarding to it (another object, though, to `===`).
  function fromArray(value, target, node) {
    const yields = yieldedOf(target);
    if (!yields || target !== generatorType({ yields })) return undefined;
    if (ctx.mapOf(value.type) || ctx.setOf(value.type)) {
      const iterator = collectionInput(value, node);
      // A Set's values are an array already; a Map's entries are collected once (the Map
      // cannot change: see collectionInput).
      const set = ctx.setOf(value.type);
      if (iterator.type === target) {
        return repeated(set ? `array<${set}>` : `array<${yields}>`,
          set ? iterator.ir.input : { kind: 'gendrain', input: iterator.ir });
      }
    }
    if (ctx.elementOf(value.type) === yields) {
      checkCopied(node, 'an iterator over an array');
      return repeated(value.type, value.ir);
    }
    // A shared Map or Set where an `Iterable` is expected.
    const keyed = ctx.sharedItems(value.type) ?? '';
    if (ctx.mapOf(keyed) || ctx.setOf(keyed)) {
      const name = `__tsr_source${loops++}`;
      const made = sharedKeyedIterator({ type: value.type, ir: { kind: 'variable', name } }, ctx.setOf(keyed) ? 'values' : 'entries', node);
      if (made.type === target) return { kind: 'geniterable', name, type: value.type, value: value.ir, make: made.ir };
    }
    // A shared array: each iteration reads it live, as JavaScript's array iterator does.
    if (ctx.elementOf(ctx.sharedItems(value.type) ?? '') === yields) {
      const name = `__tsr_source${loops++}`;
      const made = sharedArrayIterator({ type: value.type, ir: { kind: 'variable', name } });
      if (yieldedOf(made.type) === yields) {
        return { kind: 'geniterable', name, type: value.type, value: value.ir, make: made.ir };
      }
    }
    if (yieldedOf(value.type) === yields && value.type !== target) return { kind: 'generase', input: value.ir };
    return undefined;
  }

  // An array where an `Iterable` is expected: every iteration reads it from the start.
  function repeated(type, value) {
    const name = `__tsr_source${loops++}`;
    return { kind: 'geniterable', name, type, value, make: { kind: 'genfromarray', input: { kind: 'variable', name } } };
  }

  // An object whose `[Symbol.iterator]()` makes each iterator, converted to an `Iterable`:
  // `make` gives the iterator of the object held in a variable.
  function reiterable(value, make) {
    const name = `__tsr_source${loops++}`;
    return { kind: 'geniterable', name, type: value.type, value: value.ir,
      make: make({ type: value.type, ir: { kind: 'variable', name } }).ir };
  }

  // An object with a `[Symbol.asyncIterator]()` method where an `AsyncIterable` is expected:
  // its async iterator, made anew for each iteration unless the object is its own.
  function fromAsyncClass(value, target, node, ownIterator) {
    if (!generatorParts(target)?.async) return undefined;
    const make = held => {
      const source = ctx.asyncClassIterator(held, node);
      return source && (source.methods ? asyncAdapter(source.iterator, source.methods) : source.iterator);
    };
    const iterator = make(value);
    if (iterator?.type !== target) return undefined;
    return ownIterator ? iterator.ir : reiterable(value, make);
  }

  // An iterator over a shared array, which reads it live as JavaScript's array iterator does
  // (and like it has no `return()` or `throw()`, and stays done).
  function sharedArrayIterator(value) {
    const element = ctx.elementOf(ctx.sharedItems(value.type) ?? '');
    if (!element || ctx.definedOf(element) || element.startsWith('nullish<')) return value;
    const id = adapters++;
    const [handle, index] = [`__tsr_array${id}`, `__tsr_index${id}`];
    const at = `__tsr_item${id}`;
    const number = text => ({ kind: 'literal', type: 'f64', value: text });
    const cell = { kind: 'variable', name: index };
    const item = { kind: 'variable', name: at };
    const set = next => ({ kind: 'expr', value: { kind: 'cellset', cell, value: next } });
    const body = [
      { kind: 'let', name: at, type: `optional<${element}>`, mutable: false, value: { kind: 'arrayat',
        input: { kind: 'load', target: { kind: 'field', object: { kind: 'variable', name: handle }, field: 'items' } },
        index: { kind: 'cellget', cell } } },
      // (Past the end of any array once it has been done.)
      { kind: 'if', test: { kind: 'isundefined', value: item, negate: false }, yes: [set(number('1e300'))],
        no: [set({ kind: 'binary', op: '+', left: { kind: 'cellget', cell }, right: number('1') })] },
      { kind: 'return', value: item },
    ];
    const type = generatorType({ yields: element });
    const next = { kind: 'func', type: `func<optional<${element}>>`,
      value: { kind: 'closure', type: `fn<optional<${element}>>`, params: [], body } };
    return { type, ir: { kind: 'bind', name: handle, value: value.ir, then: {
      kind: 'bind', name: index, value: { kind: 'cellnew', value: number('0') },
      then: { kind: 'genmethods', type, next, return: null, throw: null } } } };
  }

  // An iterator over a shared Map or Set, which reads it live as JavaScript's does (entries added
  // are visited, deleted ones skipped, and it has no `return()` or `throw()`). `part` is what each
  // step gives. Undefined for other values.
  function sharedKeyedIterator(value, part, node) {
    const type = ctx.sharedItems(value.type) ?? '';
    const map = ctx.mapOf(type);
    const key = map ? map[0] : ctx.setOf(type);
    if (!key) return undefined;
    const held = part === 'keys' || !map && part !== 'entries' ? [key] : part === 'values' ? [map[1]] : [key, map?.[1] ?? key];
    if (held.some(item => ctx.isCollection(ctx.definedOf(item) ?? item) || ctx.hasFn(item) || ['bytes', 'dataview'].includes(item))) {
      fail(node, 'an iterator over a Map or Set that other code can change needs keys and values other than arrays, dictionaries, Maps, Sets and functions; iterate a copy (for example [...x])');
    }
    const id = adapters++;
    const [handle, made, k, v, item] = ['handle', 'made', 'key', 'value', 'item'].map(name => `__tsr_${name}${id}`);
    const names = held.length === 1 ? [held[0] === key && (part === 'keys' || !map) ? k : v] : map ? [k, v] : [k, k];
    const yields = held.length === 1 ? held[0]
      : held[0] === held[1] ? `array<${key}>` : ctx.tupleFromFields(held.map((field, index) => ({ name: '_' + index, type: field })));
    if (ctx.definedOf(yields) || yields?.startsWith('nullish<')) fail(node, 'an iterator over optional values of a Map or Set that other code can change is unsupported; iterate a copy (for example [...x])');
    const fields = names.map(name => ({ kind: 'variable', name }));
    const step = held.length === 1 ? fields[0]
      : { kind: held[0] === held[1] ? 'arrayliteral' : 'recordliteral', type: yields, [held[0] === held[1] ? 'items' : 'fields']: fields };
    const type_ = generatorType({ yields });
    const loop = { kind: 'forofmap', live: true, input: { kind: 'load', target: { kind: 'field', object: { kind: 'variable', name: handle }, field: 'items' } },
      ...(names.includes(k) ? { key: k } : {}), ...(names.includes(v) ? { value: v } : {}),
      body: held.length > 1 ? [{ kind: 'yield', value: step }]
        : [{ kind: 'let', name: item, type: yields, mutable: false, value: step }, { kind: 'yield', value: { kind: 'variable', name: item } }] };
    const next = { kind: 'func', type: `func<${ctx.optionalOf(yields)}>`, value: { kind: 'closure', type: `fn<${ctx.optionalOf(yields)}>`, params: [],
      body: [
        { kind: 'let', name: item, type: ctx.optionalOf(yields), mutable: false, value: { kind: 'gennext', input: { kind: 'variable', name: made } } },
        { kind: 'return', value: { kind: 'variable', name: item } }] } };
    return { type: type_, ir: { kind: 'bind', name: handle, value: value.ir, then: { kind: 'bind', name: made,
      value: { kind: 'generator', type: type_, body: [loop], owns: false },
      then: { kind: 'genmethods', type: type_, next, return: null, throw: null } } } };
  }
  // The handle of the shared Map or Set `node` names, or undefined.
  function sharedKeyed(node, locals) {
    const type = ctx.valueType(ctx.typeAt(node));
    const items = type && ctx.sharedItems(type);
    return items && (ctx.mapOf(items) || ctx.setOf(items)) ? ctx.handle(node, locals) : undefined;
  }

  // The iterator a loop or a delegation reads (`[Symbol.iterator]()` of the value).
  function iterate(value) {
    const parts = generatorParts(value.type);
    return parts ? { ...value, ir: { kind: 'geniterate', input: value.ir } } : value;
  }

  // `const [a, b] = iterator`: the values the pattern takes, as an array (every value, for a
  // rest element); then the iterator's `return()`, unless it was done first. JavaScript runs a
  // default between two steps, so a default that does anything is refused.
  function takeValues(pattern, value) {
    const parts = generatorParts(value.type);
    for (const item of pattern.elements) {
      if (!ts.isOmittedExpression(item) && item.initializer && !ctx.isPure(item.initializer)) {
        fail(item.initializer, 'a default in a pattern bound to an iterator must not call or change anything (JavaScript evaluates it between the steps)');
      }
    }
    const input = iterate(value).ir;
    const rest = pattern.elements.some(item => !ts.isOmittedExpression(item) && item.dotDotDotToken);
    return { type: `array<${parts.yields}>`, ir: rest ? { kind: 'gendrain', input }
      : { kind: 'gentake', input, count: pattern.elements.length } };
  }

  // Generator expressions: `yield` used as a value, `iterator.next(value)`,
  // `iterator.return(value)`, `iterator.throw(error)`, `result.done`, `result.value`; undefined
  // for anything else.
  function expression(node, locals) {
    if (ts.isYieldExpression(node)) return yieldValue(node, locals);
    if (ts.isObjectLiteralExpression(node)) return resultLiteral(node, locals);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const called = ctx.stripParens(callee);
      if (ts.isFunctionExpression(called) && called.asteriskToken) return immediate(node, called, locals);
      const collection = collectionIterator(node, locals);
      if (collection) return collection;
      if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && !node.questionDotToken
          && ['next', 'return', 'throw'].includes(callee.name.text)) {
        const receiverType = ctx.typeAt(callee.expression);
        if (libraryNamed(receiverType, ITERATORS) || libraryNamed(receiverType, ASYNC_ITERATORS)
            || generatorParts(ctx.valueType(receiverType) ?? '')) {
          return resume(node, callee.name.text, locals);
        }
      }
      checkArguments(node);
      return undefined;
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ['done', 'value'].includes(node.name.text)) {
      const result = resultOf(ctx.typeAt(node.expression));
      if (!result) return undefined;
      if (result.unsupported) fail(node, 'unsupported iterator result type');
      const step = ctx.expression(node.expression, locals);
      const parts = stepOf(step.type);
      if (parts) return stepRead(node, step, parts, result);
      const optional = ctx.definedOf(step.type) !== undefined;
      if (node.name.text === 'done') {
        if (!optional) return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: 'false' } };
        return { type: 'bool', ir: { kind: 'isundefined', value: step.ir, negate: false } };
      }
      if (!optional) return step;
      // Narrowed to a yield result (`if (r.done) continue;`): the value is there.
      if (!result.returns) return { type: ctx.definedOf(step.type), ir: { kind: 'unwrap', value: step.ir } };
      return step;
    }
    return undefined;
  }

  // An async method without a return annotation can infer an anonymous record type.
  // The iterator context still specifies the representation its result needs.
  const methodResults = new WeakMap();

  // Promise.resolve({ done, value }) can infer an anonymous record even if
  // the enclosing next/return method promises an IteratorResult.
  function resolvedResult(call, locals) {
    return resultLiteral(ctx.stripParens(call.arguments[0]), locals, call);
  }

  // `{ value, done }` where an iterator result is expected (the `next()` of an iterator written
  // by hand): undefined for other object literals. Evaluate the properties in source order
  // even when a computed done flag means the value will be discarded.
  function resultLiteral(node, locals, resolveCall) {
    let contextual = checker.getContextualType(node);
    // Returned from an async function (`async next()`): its promise's result type.
    let parent = (resolveCall ?? node).parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    let fn = ts.isReturnStatement(parent) || ts.isArrowFunction(parent) ? parent : undefined;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const expected = methodResults.get(fn);
    if (resolveCall && !expected) return undefined;
    if (fn?.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) && !fn.asteriskToken) {
      const signature = checker.getSignatureFromDeclaration(fn);
      const awaited = signature && checker.getAwaitedType(checker.getReturnTypeOfSignature(signature));
      if (awaited && resultOf(awaited)) contextual = awaited;
    }
    if (!expected && (!contextual || !resultOf(contextual))) return undefined;
    const type = expected ?? valueType(contextual);
    if (!type) fail(node, 'unsupported iterator result type: ' + checker.typeToString(contextual));
    const parts = { done: undefined, value: undefined };
    for (const property of node.properties) {
      const name = (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && ts.isIdentifier(property.name)
        ? property.name.text : undefined;
      if (!name || !(name in parts) || parts[name]) fail(property, 'an iterator result literal takes `value` and `done` properties only');
      parts[name] = property;
    }
    const read = property => {
      if (ts.isShorthandPropertyAssignment(property)) {
        const local = locals.get(checker.getShorthandAssignmentValueSymbol(property));
        if (!local) fail(property, 'a shorthand property must name a local');
        const variable = { kind: 'variable', name: local.name };
        return ctx.owned({ type: local.type, ir: local.cell ? { kind: 'cellget', cell: variable } : variable }, property.name);
      }
      return ctx.owned(ctx.expression(property.initializer, locals), property.initializer);
    };
    const valueNode = parts.value && (ts.isShorthandPropertyAssignment(parts.value) ? parts.value.name : ctx.stripParens(parts.value.initializer));
    const isUndefined = !valueNode || ts.isIdentifier(valueNode) && valueNode.text === 'undefined' && !locals.get(checker.getSymbolAtLocation(valueNode));
    const pure = isUndefined || ts.isIdentifier(valueNode) || ts.isLiteralExpression(valueNode)
      || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(valueNode.kind);
    const doneNode = parts.done && (ts.isShorthandPropertyAssignment(parts.done) ? parts.done.name : ctx.stripParens(parts.done.initializer));
    const done = !doneNode || doneNode.kind === K.FalseKeyword ? false : doneNode.kind === K.TrueKeyword ? true : undefined;
    const step = stepOf(type);
    const yields = step ? step.yields : ctx.definedOf(type);
    const returns = step ? step.returns : 'void';
    let saved;
    const value = () => saved ?? read(parts.value);
    const yielded = () => {
      if (isUndefined && !ctx.definedOf(yields) && !yields.startsWith('nullish<')) fail(node, 'an iterator result that is not done needs a value');
      return isUndefined ? ctx.coerce({ type: 'undefined', ir: null }, yields, node) : ctx.coerce(value(), yields, parts.value);
    };
    const returned = () => {
      if (returns === 'void') {
        if (!pure && !saved) fail(parts.value, 'the value of a done iterator result whose type returns nothing is dropped: it must be a name or a literal');
        return null;
      }
      return isUndefined ? null : ctx.coerce(value(), returns, parts.value);
    };
    const make = isDone => {
      if (step) return { kind: 'stepnew', type, done: isDone, value: isDone ? returned() : yielded() };
      if (isDone) {
        returned();
        return { kind: 'undefined', type };
      }
      return { kind: 'some', value: yielded() };
    };
    if (done !== undefined) return { type, ir: make(done) };
    const test = read(parts.done);
    if (test.type !== 'bool') fail(parts.done, 'done must be a boolean');
    const choose = test => ({ kind: 'conditional', test, yes: make(true), no: make(false) });
    if (isUndefined || pure && (!ts.isIdentifier(valueNode) || parts.done.pos < parts.value.pos)) return { type, ir: choose(test.ir) };
    const item = read(parts.value);
    const fresh = base => {
      while ([...locals.values()].some(local => local.name === base)) base += '_';
      return base;
    };
    const name = fresh('__tsr_result_value');
    saved = { type: item.type, ir: { kind: 'variable', name } };
    const bind = test => ({ kind: 'bind', name, value: item.ir, then: choose(test) });
    if (parts.value.pos < parts.done.pos) return { type, ir: bind(test.ir) };
    const flag = fresh('__tsr_result_done');
    return { type, ir: { kind: 'bind', name: flag, value: test.ir, then: bind({ kind: 'variable', name: flag }) } };
  }

  // An object written by hand used as an iterator: an adapter generator calling its `next()`
  // (a method whose result `next` types) until it is done, and its `return()` method (`close`,
  // if it has one) when the adapter is closed early, as IteratorClose does.
  let adapters = 0;
  function adapter(source, next, close, node) {
    const id = adapters++;
    const object = `__tsr_object${id}`;
    const stepName = `__tsr_result${id}`;
    const open = `__tsr_opened${id}`;
    const step = stepOf(next.result);
    const yields = step ? step.yields : ctx.definedOf(next.result);
    if (!yields) fail(node, 'unsupported iterator result type');
    const type = generatorType({ yields });
    const result = { kind: 'variable', name: stepName };
    const call = fn => ({ kind: 'call', name: fn.name, args: [{ kind: 'variable', name: object }, ...fn.args ?? []] });
    const flag = value => ({ kind: 'assign', name: open, op: '=', value: { kind: 'literal', type: 'bool', value: String(value) } });
    const loop = { kind: 'for', init: [], update: [], body: [
      ...close ? [flag(false)] : [],
      { kind: 'let', name: stepName, type: next.result, mutable: false, value: call(next) },
      { kind: 'if', test: step ? { kind: 'stepdone', input: result } : { kind: 'isundefined', value: result, negate: false },
        yes: [{ kind: 'break' }] },
      ...close ? [flag(true)] : [],
      { kind: 'yield', value: step ? { kind: 'stepvalue', input: result, part: 'yield' } : { kind: 'unwrap', value: result } },
    ] };
    const body = close
      ? [{ kind: 'let', name: open, type: 'bool', mutable: true, value: { kind: 'literal', type: 'bool', value: 'false' } },
        { kind: 'try', body: [loop], finally: [{ kind: 'if', test: { kind: 'variable', name: open }, yes: [{ kind: 'expr', value: call(close) }] }] }]
      : [loop];
    return { type, ir: { kind: 'generator', type, body, owns: false, bind: { name: object, type: source.type, value: source.ir } } };
  }

  // How util.inspect shows an iterator result: `{ value, done }`, in that order, which is the
  // order of generators', array iterators' and collection iterators' results. An object literal
  // of the program that writes `done` first, or no `value`, would show another one.
  let reordered;
  function resultLiteralsInOrder() {
    reordered ??= ctx.sourceFiles().some(file => {
      let found = false;
      (function scan(node) {
        if (found) return;
        if (ts.isObjectLiteralExpression(node)) {
          const names = node.properties.map(property => property.name && (ts.isIdentifier(property.name)
            || ts.isStringLiteral(property.name)) ? property.name.text : undefined);
          if (names.includes('done') && names.indexOf('value') !== names.indexOf('done') - 1) {
            const contextual = checker.getContextualType(node);
            const members = contextual?.isUnion?.() ? contextual.types : contextual ? [contextual] : [];
            if (members.some(member => libraryNamed(member, RESULTS))) found = true;
          }
        }
        ts.forEachChild(node, scan);
      })(file);
      return found;
    });
    return !reordered;
  }
  function stepShape(type, irType, node, shape) {
    const parts = stepOf(irType);
    const members = type.isUnion() ? type.types : [type];
    const argument = name => {
      const member = members.find(item => (item.getSymbol?.() ?? item.symbol)?.name === name);
      return member && checker.getTypeArguments(member)?.[0];
    };
    const yielded = argument('IteratorYieldResult');
    const returned = argument('IteratorReturnResult');
    if (!yielded || !members.every(member => libraryNamed(member, RESULTS))) {
      fail(node, 'console output and util.inspect of this iterator result are unsupported');
    }
    if (!resultLiteralsInOrder()) {
      fail(node, 'console output and util.inspect of an iterator result are unsupported in a program with a result literal that does not write value, then done');
    }
    return { t: 'step', v: shape(yielded, parts.yields, node),
      ...parts.returns === 'void' ? {} : { r: shape(returned, parts.returns, node) } };
  }

  // `const { value, done } = iterator.next()`: the result is read once, then each name from it
  // as the property read would be.
  function stepPattern(pattern, expr, locals, bind) {
    const parts = stepOf(expr.type);
    const statements = [];
    let source = expr.ir;
    if (source.kind !== 'variable') {
      const name = '__tsr_step_value' + loops++;
      statements.push({ kind: 'let', name, type: expr.type, mutable: false, value: source });
      locals.set(Symbol(name), { name, type: expr.type, mutable: false });
      source = { kind: 'variable', name };
    }
    for (const item of pattern.elements) {
      const key = item.propertyName ?? item.name;
      if (item.dotDotDotToken || item.initializer || !ts.isIdentifier(key) || !['value', 'done'].includes(key.text)) {
        fail(item, 'an iterator result is destructured into value and done, without defaults or a rest');
      }
      let read;
      if (key.text === 'done') read = { type: 'bool', ir: { kind: 'stepdone', input: source } };
      else {
        const value = (part, type) => ({ type, ir: { kind: 'stepvalue', input: source, part } });
        if (parts.returns === 'void') {
          if (ctx.definedOf(parts.yields) || parts.yields.startsWith('nullish<')) fail(item, 'the value of this iterator result may be undefined here; read it after checking done');
          read = value('option', ctx.optionalOf(parts.yields));
        } else if (parts.yields === parts.returns) read = value('value', parts.yields);
        else if (parts.returns === ctx.optionalOf(parts.yields)) read = value('either', parts.returns);
        else fail(item, 'the value of this iterator result has two types; check done first');
      }
      statements.push(...bind(item.name, read));
    }
    return statements;
  }

  // `result.done` and `result.value` of an iterator result (`step<T;R>`). TypeScript narrows
  // the result by `done`; `value` of a result that may be either needs one type for both.
  function stepRead(node, step, parts, result) {
    if (node.name.text === 'done') return { type: 'bool', ir: { kind: 'stepdone', input: step.ir } };
    // After completion next() returns undefined even when TReturn excludes it.
    // String conversion can represent this without asserting a defined value.
    const parent = node.parent;
    const stringified = ts.isTemplateSpan(parent)
      || ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
        && parent.expression.text === 'String' && libraryDeclared(checker.getSymbolAtLocation(parent.expression));
    const read = (part, type) => ({ type, ir: { kind: 'stepvalue', input: step.ir, part } });
    let value;
    if (result.yields && !result.returns) value = read('yield', parts.yields);
    else if (result.returns && !result.yields) {
      if (parts.returns === 'void') fail(node, 'the value of a done iterator result is undefined here');
      value = read('return', parts.returns);
    } else if (parts.yields === parts.returns) value = read('value', parts.yields);
    else if (parts.returns === ctx.optionalOf(parts.yields)) value = read('either', parts.returns);
    else if (parts.returns === 'void' && !ctx.definedOf(parts.yields) && !parts.yields.startsWith('nullish<')) {
      value = read('option', ctx.optionalOf(parts.yields));
    } else {
      // Read the step once, then tag just the selected variant. A second
      // read of an expression like it.next() would advance the iterator.
      let expected = ctx.valueType(ctx.typeAt(node));
      if (!ctx.unionAt(expected) || parts.returns === 'void') {
        fail(node, 'unsupported iterator result union; check done first');
      }
      if (!ctx.definedOf(expected) && stringified) {
        expected = ctx.optionalOf(expected);
      }
      const name = '__tsr_step_value' + loops++;
      const input = { kind: 'variable', name };
      const yielded = { type: parts.yields, ir: { kind: 'stepvalue', input, part: 'yield' } };
      let returned = { type: parts.returns, ir: { kind: 'stepvalue', input, part: 'return' } };
      if (!ctx.definedOf(expected) && ctx.definedOf(parts.returns)) {
        returned = { type: ctx.definedOf(parts.returns), ir: { kind: 'unwrap', value: returned.ir } };
      }
      return { type: expected, ir: { kind: 'bind', name, value: step.ir,
        then: { kind: 'conditional', test: { kind: 'stepdone', input },
          yes: ctx.coerce(returned, expected, node), no: ctx.coerce(yielded, expected, node) } } };
    }
    // A returned value typed without `undefined` (a done generator gives `undefined`).
    const expected = ctx.valueType(ctx.typeAt(node));
    if (!stringified && expected && expected === ctx.definedOf(value.type)) return { type: expected, ir: { kind: 'unwrap', value: value.ir } };
    return value;
  }

  // `iterator.next(value)`, `.return(value)`, `.throw(error)` of a generator object.
  function resume(node, method, locals) {
    const callee = node.expression;
    if (node.arguments.length > 1) fail(node, `${method}() takes one argument`);
    let [arg] = node.arguments;
    // `undefined` is what no argument sends.
    if (arg && method !== 'throw' && ts.isIdentifier(ctx.stripParens(arg)) && ctx.stripParens(arg).text === 'undefined'
        && !locals.get(checker.getSymbolAtLocation(ctx.stripParens(arg)))) arg = undefined;
    const input = iteratorOperand(callee.expression, locals);
    const parts = generatorParts(input.type);
    const type = ctx.valueType(ctx.typeAt(node));
    const expected = resultType(parts.yields, parts.returns);
    if (!type || type !== (parts.async ? `promise<${expected}>` : expected)) {
      fail(node, 'unsupported iterator result type: ' + checker.typeToString(ctx.typeAt(node)));
    }
    if (method === 'next' && !arg && !parts.async && type === ctx.optionalOf(parts.yields)) {
      return { type, ir: { kind: 'gennext', input: input.ir } };
    }
    if (method !== 'next' && input.ir.kind === 'genfromarray') fail(node, `${method}() of a collection iterator is unsupported`);
    const ir = { kind: 'genresume', input: input.ir, method, type };
    if (method === 'throw') {
      if (!arg) fail(node, 'throw() needs an error');
      ir.value = ctx.errorValue(arg, locals);
    } else if (arg) {
      const target = method === 'next' ? parts.sent : parts.returns;
      if (method === 'return' && parts.async && libraryNamed(ctx.typeAt(callee.expression), new Set(['AsyncGenerator']))
          && ctx.valueType(ctx.typeAt(arg))?.startsWith('promise<')) {
        const value = ctx.owned(ctx.expression(arg, locals), arg);
        ir.value = value.type === `promise<${ctx.definedOf(target)}>`
          ? value.ir : ctx.coerce(value, `promise<${target}>`, arg);
        return { type, ir };
      }
      if (target === 'unit' || target === 'void') {
        fail(arg, `${method}(value) of an iterator whose type ${method === 'next' ? 'sends' : 'returns'} nothing is unsupported (declare Generator<T, TReturn, TNext>)`);
      }
      ir.value = ctx.coerce(ctx.owned(ctx.expression(arg, locals), arg), target, arg);
    }
    return { type, ir };
  }

  // Delegate directly through the same method table as an iterator literal. A
  // wrapper generator would add extra awaits and change the order of queued jobs.
  function asyncAdapter(iterator, methods) {
    const { next, awaited, yields, node } = methods;
    const returns = stepOf(awaited)?.returns ?? 'void';
    const sent = next.args.length ? 'unit' : next.params[0] ?? 'unit';
    const type = generatorType({ yields, returns, sent, async: true });
    const name = `__tsr_delegate${adapters++}`;
    const method = (fn, key, input) => {
      if (!fn) return undefined;
      if (promisedOf(fn.result) !== awaited) fail(node, `a delegated async iterator's ${key}() must return a promise of the same IteratorResult as next()`);
      const forward = fn.params.length && !fn.args.length;
      const params = forward ? [{ name: '__tsr_argument' }] : [];
      const args = [{ kind: 'variable', name }, ...fn.args];
      if (forward) {
        const argument = { kind: 'variable', name: params[0].name };
        if (key === 'throw') args.push(throwArgument(argument, fn.params[0], node));
        else if (fn.params[0] === input) args.push(argument);
        else fail(node, `unsupported delegated async iterator ${key}() parameter`);
      }
      const signature = forward ? `${fn.result};${input}` : fn.result;
      const body = [{ kind: 'return', value: { kind: 'call', name: fn.name, args } }];
      return { kind: 'func', type: `func<${signature}>`, value: { kind: 'closure', type: `fn<${signature}>`, params, body } };
    };
    const then = { kind: 'genmethods', type, next: method(next, 'next', sent),
      return: method(methods.close, 'return', returns) ?? null, throw: method(methods.throw, 'throw', 'error') };
    return { type, ir: { kind: 'bind', name, value: iterator.ir, then } };
  }

  // The method table receives the thrown value in its exception representation.
  // Class parameters use ordinary dynamic values. Only undefined selects a default.
  function throwArgument(reason, target, node) {
    const value = { kind: 'errorpart', part: 'data', value: reason };
    if (target === DYN) return value;
    if (target !== ctx.optionalOf(DYN)) fail(node, 'a delegated class iterator throw() parameter must be unknown');
    const test = { kind: 'binary', op: '===', left: { kind: 'errorpart', part: 'typeof', value: reason },
      right: { kind: 'textliteral', units: Array.from('undefined', c => c.charCodeAt(0)) } };
    return { kind: 'conditional', test, yes: { kind: 'undefined', type: target }, no: { kind: 'some', value } };
  }

  // An object literal with its own `next()` and optional `return()` and `throw()`, and a
  // `[Symbol.iterator]() { return this; }`, where an iterator of `type` is expected: each
  // request calls its method (owned function values, which share the locals they change).
  function objectIterator(node, locals, type) {
    const parts = generatorParts(type);
    const key = parts.async ? 'asyncIterator' : 'iterator';
    const symbol = '@@' + key;
    const methods = new Map();
    for (const property of node.properties) {
      const name = property.name && (ts.isIdentifier(property.name) ? property.name.text
        : ts.isComputedPropertyName(property.name) && ts.isPropertyAccessExpression(property.name.expression)
          && ts.isIdentifier(property.name.expression.expression) && property.name.expression.expression.text === 'Symbol'
          && property.name.expression.name.text === key ? symbol : undefined);
      const fnNode = ts.isMethodDeclaration(property) ? property
        : ts.isPropertyAssignment(property) && (ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer))
          ? property.initializer : undefined;
      if (!['next', 'return', 'throw', symbol].includes(name) || !fnNode || methods.has(name)) {
        fail(property, `an iterator object literal has only next(), return(), throw() and [Symbol.${key}]() methods (state lives in locals)`);
      }
      if (fnNode.asteriskToken || (!parts.async || name === symbol) && fnNode.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) {
        fail(property, `an iterator's ${name === symbol ? '[Symbol.' + key + ']' : name}() must be a plain method`);
      }
      methods.set(name, fnNode);
    }
    if (!methods.has('next')) fail(node, 'an iterator object literal needs a next() method');
    const self = methods.get(symbol);
    if (self && !(ts.isMethodDeclaration(self) && !self.parameters.length && self.body?.statements.length === 1 && ts.isReturnStatement(self.body.statements[0])
        && self.body.statements[0].expression?.kind === K.ThisKeyword)) {
      fail(self, `an iterator object literal's [Symbol.${key}]() must return this`);
    }
    const result = resultType(parts.yields, parts.returns);
    const output = parts.async ? `promise<${result}>` : result;
    const method = name => {
      const fnNode = methods.get(name);
      if (!fnNode) return undefined;
      const [param, extra] = fnNode.parameters;
      const input = name === 'throw' ? 'error' : name === 'next' ? parts.sent : parts.returns;
      if (extra || param && (param.dotDotDotToken || !ts.isIdentifier(param.name))) {
        fail(extra ?? param, `an iterator's ${name}() takes at most one named parameter`);
      }
      if (param && (input === 'unit' || input === 'void')) {
        fail(param, `declare the iterator's ${name === 'next' ? 'TNext' : 'TReturn'} type to receive a ${name}() argument`);
      }
      if (param && name === 'throw' && (param.initializer || !(ctx.typeAt(param.name).flags & (F.Unknown | F.Any)))) {
        fail(param, 'an iterator throw() reason must be unknown or any without a default');
      }
      const fnType = param ? `fn<${output};${input}>` : `fn<${output}>`;
      if (!parts.async) return ctx.ownedClosure(fnNode, locals, fnType);
      methodResults.set(fnNode, result);
      try {
        return ctx.ownedClosure(fnNode, locals, fnType, true);
      } finally {
        methodResults.delete(fnNode);
      }
    };
    const next = method('next');
    const close = method('return');
    return { type, ir: { kind: 'genmethods', type, next, return: close ?? null, throw: method('throw') } };
  }

  // `entries()` of an array, Map or Set: an iterator over copies of its `[key, value]` tuples
  // (`[index, element]`, `[value, value]` of a Set), taken when it is made (exact only while
  // nothing can change the collection).
  // A typed array (or Uint8Array bytes) type, which iterates its elements as numbers or bigints.
  function typedSequence(type) {
    return type === 'bytes' || /^typed<(?:u8c?|i8|[ui](?:16|32|64)|f(?:16|32|64))>$/u.test(type ?? '');
  }

  function entries(node, locals, immediate = false) {
    const receiverNode = node.expression.expression;
    const receiver = ctx.collectionType(receiverNode) || ctx.valueType(ctx.typeAt(receiverNode));
    const typed = !ctx.collectionType(receiverNode) && typedSequence(receiver);
    if (!ctx.collectionType(receiverNode) && !ctx.elementOf(receiver) && !typed) return undefined;
    const type = ctx.valueType(ctx.typeAt(node));
    const entry = type && yieldedOf(type);
    // A tuple record, or an array when both are of one type.
    const fields = entry && (ctx.tupleOf(entry) ?? (ctx.elementOf(entry) && [0, 1]));
    if (!fields || fields.length !== 2 || type !== generatorType({ yields: entry })) {
      fail(node, `unsupported entries() iterator type: ${checker.typeToString(ctx.typeAt(node))}`);
    }
    if (!immediate) checkCopied(receiverNode, 'an entries() iterator');
    const input = ctx.expression(receiverNode, locals);
    // A typed array's entries are those of an array of its elements (numbers or bigints).
    const ir = typed ? { kind: 'typedtoarray', input: input.ir } : input.ir;
    return { type, ir: { kind: 'genentries', input: ir, entry } };
  }

  // The default Map iterator produces the same tuple shapes as entries().
  // A Set's default iterator yields its values, once each.
  function collectionInput(input, node, immediate = false) {
    const live = !immediate && sharedKeyedIterator(input, ctx.setOf(ctx.sharedItems(input.type) ?? '') ? 'values' : 'entries', node);
    if (live) return live;
    const type = ctx.mapOf(input.type) || ctx.setOf(input.type) ? input.type : ctx.collectionType(node);
    if (!immediate) checkCopied(node, 'a collection iterator');
    const element = ctx.setOf(type);
    if (element) {
      return { type: generatorType({ yields: element }),
        ir: { kind: 'genfromarray', input: { kind: 'mapkeys', input: input.ir } } };
    }
    const [key, value] = ctx.mapOf(type);
    if (value === 'bytes' || value === 'dataview' || ctx.hasFn(value)) fail(node, 'unsupported Map entry tuple value: ' + value);
    const entry = key === value ? 'array<' + key + '>'
      : ctx.tupleFromFields([{ name: '_0', type: key }, { name: '_1', type: value }]);
    return { type: generatorType({ yields: entry }), ir: { kind: 'genentries', input: input.ir, entry } };
  }

  function paramsIterator(input, method = 'entries') {
    const entry = method === 'entries' ? 'array<text>' : 'text';
    const ir = { kind: 'genentries', input: input.ir, entry };
    if (method !== 'entries') ir.part = method;
    return { type: generatorType({ yields: entry }), ir };
  }

  // `array.values()`, `array.keys()`, `map.keys()`, `map.values()`, `set.values()` as iterator
  // objects (outside for...of and spread, which read them directly): an iterator over a copy
  // of the values, exact only while nothing can change the collection (JavaScript's iterators
  // see changes made while they are alive). Undefined for other calls.
  function collectionIterator(node, locals) {
    const callee = node.expression;
    if (ts.isElementAccessExpression(callee) && !callee.questionDotToken && !node.questionDotToken && !node.arguments.length) {
      const key = ctx.stripParens(callee.argumentExpression);
      if (ts.isPropertyAccessExpression(key) && key.name.text === 'asyncIterator' && key.expression.getText() === 'Symbol'
          && generatorParts(ctx.valueType(ctx.typeAt(callee.expression)) ?? '')?.async) {
        return iterate(ctx.expression(callee.expression, locals));
      }
      if (ts.isPropertyAccessExpression(key) && key.name.text === 'iterator' && ts.isIdentifier(key.expression)
          && key.expression.text === 'Symbol' && libraryDeclared(checker.getSymbolAtLocation(key.expression))) {
        if (ctx.valueType(ctx.typeAt(callee.expression)) === 'host<urlsearchparams>') {
          return paramsIterator(ctx.expression(callee.expression, locals));
        }
        if (ctx.collectionType(callee.expression)) {
          return collectionInput(sharedKeyed(callee.expression, locals) ?? ctx.expression(callee.expression, locals), callee.expression);
        }
        const receiver = ctx.valueType(ctx.typeAt(callee.expression)) ?? '';
        // `array[Symbol.iterator]()` is what `values()` gives.
        if (ctx.elementOf(ctx.sharedItems(receiver) ?? '')) {
          const live = sharedArrayIterator(ctx.handle(callee.expression, locals));
          return yieldedOf(live.type) ? live : undefined;
        }
        if (ctx.elementOf(receiver)) {
          const value = ctx.expression(callee.expression, locals);
          checkCopied(callee.expression, 'an array iterator');
          return { type: generatorType({ yields: ctx.elementOf(value.type) }), ir: { kind: 'genfromarray', input: value.ir } };
        }
        const parts = generatorParts(receiver);
        if (parts && !parts.async) {
          const value = ctx.expression(callee.expression, locals);
          if (!ctx.elementOf(value.type)) return iterate(value);
          checkCopied(callee.expression, 'an iterator over an array');
          return { type: generatorType(parts), ir: { kind: 'genfromarray', input: value.ir } };
        }
      }
    }
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || node.questionDotToken || node.arguments.length
        || !['keys', 'values', 'entries'].includes(callee.name.text)) return undefined;
    const method = callee.name.text;
    const receiver = ctx.valueType(ctx.typeAt(callee.expression));
    if (receiver === 'host<urlsearchparams>') return paramsIterator(ctx.expression(callee.expression, locals), method);
    const keyed = sharedKeyed(callee.expression, locals);
    if (keyed) return sharedKeyedIterator(keyed, method, callee.expression);
    if (method === 'entries') return entries(node, locals);
    let array;
    if (ctx.collectionType(callee.expression)) {
      array = ctx.iterableArray(node, locals);
    } else if (method === 'values' && ctx.elementOf(ctx.sharedItems(receiver) ?? '')) {
      // A shared array's `values()` reads it live, as JavaScript's iterator does.
      const live = sharedArrayIterator(ctx.handle(callee.expression, locals));
      return yieldedOf(live.type) ? live : undefined;
    } else if (ctx.elementOf(receiver)) {
      const input = ctx.expression(callee.expression, locals);
      array = method === 'values' ? input
        : { type: 'array<f64>', ir: { kind: 'arrayrange', length: { kind: 'arraylength', input: input.ir } } };
    } else if (typedSequence(receiver)) {
      // A typed array's `keys()` and `values()`: its indexes, or its elements as numbers (bigints).
      const input = ctx.expression(callee.expression, locals);
      const element = /^typed<[ui]64>$/u.test(input.type) ? 'bigint' : 'f64';
      array = method === 'values' ? { type: `array<${element}>`, ir: { kind: 'typedtoarray', input: input.ir } }
        : { type: 'array<f64>', ir: { kind: 'arrayrange', length: { kind: 'arraylength', input: input.ir } } };
    } else return undefined;
    checkCopied(callee.expression, `a ${method}() iterator`);
    const type = generatorType({ yields: ctx.elementOf(array.type) });
    const expected = ctx.valueType(ctx.typeAt(node));
    if (expected !== type) fail(node, `unsupported iterator type: ${checker.typeToString(ctx.typeAt(node))}`);
    return { type, ir: { kind: 'genfromarray', input: array.ir } };
  }

  // An iterator operand: a generator object, or `map.keys()` / `map.values()` / `set.values()`
  // read at once (a copy of the keys is exact only while nothing can change the collection).
  function iteratorOperand(node, locals) {
    const bare = ctx.stripParens(node);
    if (ts.isCallExpression(bare) && ts.isPropertyAccessExpression(bare.expression) && !bare.arguments.length
        && ['keys', 'values'].includes(bare.expression.name.text) && ctx.collectionType(bare.expression.expression)) {
      const array = ctx.iterableArray(bare, locals);
      return { type: `gen<${ctx.elementOf(array.type)}>`, ir: { kind: 'genfromarray', input: array.ir } };
    }
    const input = ctx.expression(node, locals);
    if (!generatorParts(input.type)) fail(node, 'expected an iterator');
    return input;
  }

  // `for await (const x of object) body` over an async iterator written by hand: each step
  // awaits what its `next()` returns (no async-from-sync wrapping: the value is not awaited
  // again); leaving early awaits `return()` (ignoring its failure when the body threw).
  function forAwaitMethods(source, methods, step, body) {
    if (promisedOf(methods.next.result) && (!methods.close || methods.close.result === methods.next.result)) {
      return forOf(asyncAdapter(source, methods), step, body);
    }
    const id = loops++;
    const object = `__tsr_iter${id}`;
    const open = `__tsr_open${id}`;
    const caught = `__tsr_left${id}`;
    const resultName = `__tsr_result${id}`;
    const call = fn => ({ kind: 'await', fresh: true,
      value: { kind: 'call', name: fn.name, args: [{ kind: 'variable', name: object }, ...fn.args] } });
    const flag = value => ({ kind: 'assign', name: open, op: '=', value: { kind: 'literal', type: 'bool', value: String(value) } });
    const isStep = /^step</u.test(methods.awaited);
    const result = { kind: 'variable', name: resultName };
    const close = methods.close ? [{ kind: 'expr', value: call(methods.close) }] : [];
    const isOpen = { kind: 'variable', name: open };
    const flags = value => close.length ? [flag(value)] : [];
    const loop = { kind: 'for', init: [], update: [], body: [
      ...flags(false),
      { kind: 'let', name: resultName, type: methods.awaited, mutable: false, value: call(methods.next) },
      { kind: 'if', test: isStep ? { kind: 'stepdone', input: result } : { kind: 'isundefined', value: result, negate: false },
        yes: [{ kind: 'break' }] },
      ...flags(true),
      { kind: 'let', name: step.name, type: methods.yields, mutable: step.mutable,
        value: isStep ? { kind: 'stepvalue', input: result, part: 'yield' } : { kind: 'unwrap', value: result } },
      ...body,
    ] };
    return [
      { kind: 'let', name: object, type: source.type, mutable: false, value: source.ir },
      ...close.length ? [{ kind: 'let', name: open, type: 'bool', mutable: true, value: { kind: 'literal', type: 'bool', value: 'false' } },
        { kind: 'try', body: [loop],
        catch: { name: caught, body: [
          { kind: 'if', test: isOpen, yes: [flag(false), { kind: 'try', body: close, catch: { body: [] } }] },
          { kind: 'rethrow', name: caught },
        ] },
        finally: [{ kind: 'if', test: isOpen, yes: close }] }] : [loop],
    ];
  }

  // `for (const x of iterator) body`: the loop runs `next()` until it is done and calls
  // `return()` when the body leaves early (break, return or a throw), as IteratorClose does.
  // A throw from the body wins over one from `return()`.
  let loops = 0;
  function forOf(input, step, body) {
    const id = loops++;
    const iter = `__tsr_iter${id}`;
    const open = `__tsr_open${id}`;
    const caught = `__tsr_left${id}`;
    const flag = value => ({ kind: 'assign', name: open, op: '=', value: { kind: 'literal', type: 'bool', value: String(value) } });
    const close = { kind: 'expr', value: { kind: 'genreturn', input: { kind: 'variable', name: iter } } };
    const isOpen = { kind: 'variable', name: open };
    return [
      { kind: 'let', name: iter, type: input.type, mutable: false, value: iterate(input).ir },
      { kind: 'let', name: open, type: 'bool', mutable: true, value: { kind: 'literal', type: 'bool', value: 'false' } },
      { kind: 'try',
        body: [{ kind: 'for', init: [], update: [], body: [flag(false), { kind: 'genstep', iter, ...step }, flag(true), ...body] }],
        catch: { name: caught, body: [
          { kind: 'if', test: isOpen, yes: [flag(false), { kind: 'try', body: [close], catch: { body: [] } }] },
          { kind: 'rethrow', name: caught },
        ] },
        finally: [{ kind: 'if', test: isOpen, yes: [close] }] },
    ];
  }

  return { takeValues, stepShape, stepPattern, valueType, body, statement, expression, suspendsInside, fromArray, fromAsyncClass, reiterable, iterate, forOf, adapter, asyncReturn, asyncIterable, entries, objectIterator, forAwaitMethods, checkArguments, checkCaptures,
    isGenerator, resultOf, resolvedResult, containsIterator, paramsIterator, collectionInput,
    checkSuspendedLoop };
}
