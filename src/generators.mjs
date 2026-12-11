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

const K = ts.SyntaxKind;
const yieldedOf = type => /^gen<(.*)>$/u.exec(type ?? '')?.[1];
// Library types compiled as iterators.
const ITERATORS = new Set(['Generator', 'Iterable', 'IterableIterator', 'Iterator', 'IteratorObject',
  'ArrayIterator', 'MapIterator', 'SetIterator', 'StringIterator']);
const RESULTS = new Set(['IteratorYieldResult', 'IteratorReturnResult']);

export { yieldedOf };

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

  // A completion value an iterator may return: compiled generators never return one.
  const noReturnValue = type => !type || Boolean(type.flags & (F.Void | F.Undefined | F.Any | F.Unknown));

  // `Generator<T>`, `Iterable<T>`, ... → `gen<T>` ('' when unsupported); an iterator result
  // (`IteratorResult<T>`) → `optional<T>` (undefined once done); undefined for other types.
  function valueType(type) {
    if (libraryNamed(type, ITERATORS)) {
      const [value, returned] = checker.getTypeArguments(type) ?? [];
      if (!value || !noReturnValue(returned)) return '';
      return iteratorOf(ctx.ownedType(value));
    }
    const result = resultOf(type);
    if (result) {
      const inner = result.value && ctx.ownedType(result.value);
      if (!inner || ctx.definedOf(inner) || inner.startsWith('nullish<') || !iteratorOf(inner)) return '';
      return ctx.optionalOf(inner);
    }
    return undefined;
  }

  // `IteratorResult<T, R>` (or one of its members, once narrowed): the yielded type, and
  // whether it can be a yield result or a return result.
  function resultOf(type) {
    const parts = type?.isUnion?.() ? type.types : [type];
    if (!type || !parts.every(part => libraryNamed(part, RESULTS))) return undefined;
    const yielded = parts.find(part => (part.getSymbol?.() ?? part.symbol).name === 'IteratorYieldResult');
    const returned = parts.find(part => (part.getSymbol?.() ?? part.symbol).name === 'IteratorReturnResult');
    if (returned && !noReturnValue(checker.getTypeArguments(returned)?.[0])) return { unsupported: true };
    return { value: yielded && checker.getTypeArguments(yielded)?.[0], yields: Boolean(yielded), returns: Boolean(returned) };
  }

  const isGenerator = fnNode => Boolean(fnNode?.asteriskToken);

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

  // The body of a generator function returning `result` (`gen<T>`): a `generator` block.
  function body(fnNode, scope, result, prefix = []) {
    if (fnNode.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) fail(fnNode, 'async generators are unsupported');
    const yields = yieldedOf(result);
    if (!yields) fail(fnNode.type ?? fnNode, 'a generator must return a Generator, Iterable or Iterator of a supported type');
    for (const statement of returnsOf(fnNode.body)) {
      if (statement.expression) fail(statement, 'a generator returning a value is unsupported (only `return;`)');
    }
    const lowered = ctx.lowerList(fnNode.body.statements, scope, 'void');
    if (lowered.at(-1)?.kind === 'return') lowered.pop();
    return { kind: 'generator', yields, body: [...prefix, ...lowered], owns: true };
  }

  // The generator function a `yield` belongs to.
  function enclosingGenerator(node) {
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    return isGenerator(fn) ? fn : undefined;
  }

  // `yield value;` and `yield* iterable;` as statements; undefined for anything else.
  function statement(node, locals) {
    if (!ts.isYieldExpression(node)) return undefined;
    const fn = enclosingGenerator(node);
    if (!fn) fail(node, 'yield is only supported directly inside a generator function');
    const result = ctx.valueType(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)));
    const yields = yieldedOf(result);
    if (!yields) fail(node, 'unsupported generator type');
    if (node.asteriskToken) {
      const input = ctx.owned(ctx.expression(node.expression, locals), node.expression);
      if (yieldedOf(input.type) === yields) return [{ kind: 'yieldfrom', input: input.ir }];
      if (ctx.elementOf(input.type) === yields) return [{ kind: 'yieldfrom', input: input.ir }];
      fail(node.expression, `yield* needs an iterator or array of ${yields}, got ${input.type}`);
    }
    if (!node.expression) {
      return [{ kind: 'yield', value: ctx.coerce({ type: 'undefined', ir: null }, yields, node) }];
    }
    const value = ctx.coerce(ctx.owned(ctx.expression(node.expression, locals), node.expression), yields, node.expression);
    return [{ kind: 'yield', value }];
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

  // A loop over a collection in a generator body: when the collection is a field or module
  // state and the body yields, code running while the generator is suspended could change it,
  // which JavaScript's live iteration would see (the compiled loop reads it once).
  function checkSuspendedLoop(loop, input) {
    if (!enclosingGenerator(loop)) return;
    let ir = input;
    while (ir && ['unwrap', 'group', 'some'].includes(ir.kind)) ir = ir.value;
    if (ir?.kind !== 'load' || !yieldsIn(loop.statement)) return;
    fail(loop.expression, 'iterating a field or module state across a yield is unsupported (JavaScript would see changes made while the generator is suspended); iterate a copy (for example [...x])');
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

  // Whether a generator made here could outlive the function being lowered (and see a
  // parameter's original change later): the function returns iterators or function values,
  // may store them in a collection parameter, or a closure in it uses an iterator. (Fields and
  // module state cannot hold iterators.)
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
    return closes;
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
    if (!type || !(ctx.isComposite(type) || type === 'bytes' || type === 'dataview')) return;
    let base = ctx.stripParens(node);
    while (ts.isNonNullExpression(base) || ts.isAsExpression(base) || ts.isSatisfiesExpression(base)) base = ctx.stripParens(base.expression);
    if (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
      if (ctx.dataRoot(base)) return;
      fail(node, `${what} keeps a copy of this value, which JavaScript would share with the field it is read from; pass a copy (for example [...x])`);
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
    if (changes(symbol, { type })) fail(node, `${what} keeps a copy of ${base.text}, which changes later; pass a copy (for example [...x])`);
    if (ts.isParameter(declaration) && declaration.parent === fn && mayOutlive(fn)) {
      fail(node, `${what} keeps a copy of the parameter ${base.text}, which its caller may still change; pass a copy (for example [...x])`);
    }
  }

  // The arguments of a call of a generator function, which its body keeps.
  function checkArguments(node) {
    const signature = checker.getResolvedSignature(node);
    if (!isGenerator(signature?.declaration)) return;
    for (const arg of node.arguments) checkCopied(arg, 'a generator');
  }

  // An array (or a Set's values) where an iterator is expected: an iterator over a copy.
  function fromArray(value, target, node) {
    const yields = yieldedOf(target);
    if (!yields || ctx.elementOf(value.type) !== yields) return undefined;
    checkCopied(node, 'an iterator over an array');
    return { kind: 'genfromarray', input: value.ir };
  }

  // Generator expressions: `iterator.next()`, `result.done`, `result.value`; undefined for
  // anything else.
  function expression(node, locals) {
    if (ts.isYieldExpression(node)) {
      fail(node, 'yield is only supported as a statement (the value next(value) sends is unsupported)');
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && !node.questionDotToken
          && ['next', 'return', 'throw'].includes(callee.name.text)) {
        const receiverType = ctx.typeAt(callee.expression);
        if (libraryNamed(receiverType, ITERATORS) || yieldedOf(ctx.valueType(receiverType) ?? '')) {
          const method = callee.name.text;
          if (method === 'throw') fail(node, 'iterator.throw() is unsupported');
          if (method === 'return') fail(node, 'iterator.return() is only supported where for...of calls it');
          if (node.arguments.length) fail(node, 'next() with an argument is unsupported');
          const input = iteratorOperand(callee.expression, locals);
          const yields = yieldedOf(input.type);
          if (ctx.definedOf(yields) || yields.startsWith('nullish<')) {
            fail(node, 'next() of an iterator of optional values is unsupported');
          }
          return { type: ctx.optionalOf(yields), ir: { kind: 'gennext', input: input.ir } };
        }
      }
      checkArguments(node);
      return undefined;
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ['done', 'value'].includes(node.name.text)) {
      const result = resultOf(ctx.typeAt(node.expression));
      if (!result) return undefined;
      if (result.unsupported) fail(node, 'iterators that return a value are unsupported');
      const step = ctx.expression(node.expression, locals);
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
    if (!yieldedOf(input.type)) fail(node, 'expected an iterator');
    return input;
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
      { kind: 'let', name: iter, type: input.type, mutable: false, value: input.ir },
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

  return { valueType, body, statement, expression, fromArray, forOf, checkArguments, isGenerator, resultOf, containsIterator, checkSuspendedLoop };
}
