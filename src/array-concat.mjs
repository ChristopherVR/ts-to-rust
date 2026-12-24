// `items.concat(more, item)`: a new array of the elements of `items`, then those of each argument
// that is an array, and each other argument itself. JavaScript reads the arrays after every
// argument is evaluated, so an argument that runs code is only taken where that code cannot
// change an array already named.
import ts from 'typescript';

export function createArrayConcat(ctx) {
  const { checker, fail, isPure, stripParens, elementOf, unshared, valueType, safeValueType, expression, readShared,
    owned, coerce, consumeShared } = ctx;
  const F = ts.TypeFlags;
  let count = 0;

  // Whether an argument is an array (whose elements are added), or never one. Undefined for a
  // value whose type does not tell.
  function spreads(node) {
    const type = checker.getTypeAtLocation(node);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.some(part => part.flags & (F.Any | F.Unknown | F.TypeParameter | F.NonPrimitive))) return undefined;
    const arrays = parts.filter(part => checker.isArrayLikeType(part));
    if (!arrays.length) return parts.some(part => part.flags & F.Object && !part.getProperties().length) ? undefined : false;
    return arrays.length === parts.length ? true : undefined;
  }

  // Whether evaluating an argument runs no code that could change anything.
  function quiet(node) {
    node = stripParens(node);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => quiet(ts.isSpreadElement(item) ? item.expression : item));
    // `String(pure)`, `names.join(', ')` and `JSON.stringify(data)` run no code of the program.
    if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.every(quiet)) {
      const callee = node.expression;
      const type = at => checker.getTypeAtLocation(at);
      if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
        if (callee.name.text === 'join') return isPure(callee.expression) && checker.isArrayType(type(callee.expression)) && plain(type(callee.expression));
        return callee.getText() === 'JSON.stringify' && node.arguments.length === 1 && plain(type(node.arguments[0]));
      }
      return ts.isIdentifier(callee) && callee.text === 'String' && node.arguments.length === 1 && !(type(node.arguments[0]).flags & ts.TypeFlags.Object)
        && plain(type(node.arguments[0]));
    }
    return isPure(node);
  }

  // Whether a value of `type` is data alone: strings, numbers, booleans, and arrays and objects of
  // the program's interfaces holding those, without a function or an accessor among them.
  function plain(type, seen = new Set()) {
    if (seen.has(type)) return true;
    seen.add(type);
    const F = ts.TypeFlags;
    if (type.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.Undefined | F.Null)) return true;
    if (type.isUnion()) return type.types.every(part => plain(part, seen));
    if (checker.isArrayType(type) || checker.isTupleType(type)) return checker.getTypeArguments(type).every(part => plain(part, seen));
    return Boolean(type.flags & F.Object) && !type.getCallSignatures().length && !(type.symbol?.flags & ts.SymbolFlags.Class)
      && !checker.getIndexInfosOfType(type).length
      && checker.getPropertiesOfType(type).every(property => !(property.flags & (ts.SymbolFlags.Accessor | ts.SymbolFlags.Method))
        && plain(checker.getTypeOfSymbol(property), seen));
  }

  // Whether running `later` may change the array `node` names: it names the same variable, or
  // the variable is one a closure uses, or the array is held by an object.
  function changes(later, node) {
    if (quiet(later)) return false;
    node = stripParens(node);
    if (ts.isArrayLiteralExpression(node) || ts.isCallExpression(node)) return false;
    if (!ts.isIdentifier(node)) return true;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    const owner = declaration && ts.findAncestor(declaration, ts.isFunctionLike);
    if (!owner) return true;
    let found = false;
    (function scan(at, nested) {
      if (found) return;
      if (ts.isIdentifier(at) && at.text === node.text && checker.getSymbolAtLocation(at) === symbol
          && (nested || at.pos >= later.pos && at.end <= later.end)) found = true;
      ts.forEachChild(at, child => scan(child, nested || child !== owner && ts.isFunctionLike(child)));
    })(owner, false);
    return found;
  }

  // The call `target.concat(...)` of an array, or undefined when it is another `concat`.
  function lower(node, target, locals) {
    const own = unshared(safeValueType(checker.getTypeAtLocation(target.expression)) ?? '');
    if (!elementOf(own)) return undefined;
    const type = unshared(valueType(checker.getTypeAtLocation(node)));
    if (!elementOf(type)) return undefined;
    const inputs = [{ node: target.expression, spread: true }];
    for (const argument of node.arguments) {
      if (ts.isSpreadElement(argument)) return fail(argument, 'concat of spread arguments is unsupported; add the arrays with [...a, ...b]');
      const spread = spreads(argument);
      if (spread === undefined) return fail(argument, 'concat of a value that may or may not be an array is unsupported');
      inputs.push({ node: argument, spread });
    }
    const parts = [];
    const bindings = [];
    inputs.forEach((input, index) => {
      const later = inputs.slice(index + 1).filter(other => !quiet(other.node));
      // (What runs code is evaluated before the arrays above are read.)
      const early = later.length > 0 || !quiet(input.node);
      const literal = stripParens(input.node);
      if (input.spread && ts.isArrayLiteralExpression(literal) && !literal.elements.length) return;
      if (input.spread && index && ts.isArrayLiteralExpression(literal) && !literal.elements.some(ts.isOmittedExpression)) {
        const ir = ctx.arrayElements(literal.elements, type, locals);
        return void parts.push(early ? bound(ir) : ir);
      }
      let value = expression(input.node, locals);
      if (!input.spread) {
        let ir = coerce(owned(value, input.node), elementOf(type), input.node);
        if (early) ir = bound(ir);
        return void parts.push({ kind: 'arrayliteral', type, items: [ir] });
      }
      // The code of a later argument may change a shared array through any other name: its
      // handle is taken now, and its elements are read when every argument has run.
      const held = later.length ? consumeShared(value) : value;
      if (held !== value) {
        const handle = value.ir.kind === 'variable' ? { kind: 'copy', name: value.ir.name } : value.ir;
        value = consumeShared({ type: value.type, ir: bound(handle) });
      } else {
        if (later.some(other => changes(other.node, input.node))) {
          fail(input.node, 'concat with an argument that may change the array is unsupported; evaluate the argument first');
        }
        value = readShared(value, input.node);
      }
      const element = elementOf(value.type);
      if (!element) fail(input.node, `concat of ${value.type} is unsupported`);
      if (value.type !== type) {
        const name = '__tsr_concat_item' + count++;
        parts.push({ kind: 'arraycallback', op: 'map', input: value.ir, callback: { type: elementOf(type), element: name,
          body: [{ kind: 'return', value: coerce({ type: element, ir: { kind: 'variable', name } }, elementOf(type), input.node) }] } });
      } else parts.push(value.ir);
    });
    function bound(ir) {
      const name = '__tsr_concat' + count++;
      bindings.push({ name, value: ir });
      return { kind: 'variable', name };
    }
    const made = parts.length ? { kind: 'arrayconcat', type, parts } : { kind: 'arrayliteral', type, items: [] };
    return { type, ir: bindings.reduceRight((then, { name, value }) => ({ kind: 'bind', name, value, then }), made) };
  }

  return { lower };
}
