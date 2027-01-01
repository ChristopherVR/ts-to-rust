// Tuples whose length is not fixed (see docs/language/arrays.md#optional-and-rest-tuple-elements).
//
// A tuple with an optional element (`[start: number, end?: number]`), a rest element beside other
// element types (`[string, ...number[]]`), or a union of tuples (`[ok: true, value: number] |
// [ok: false]`) is held as an array of the union of its element types: its length is the number
// of elements it has, and an element it has that is `undefined` differs from one it lacks, as in
// JavaScript. A read at a position takes the type TypeScript gives that position. (Tuples with
// only required elements stay records, and tuples of one element type stay arrays.)
//
// A tuple with only required elements is held so too when the program writes an element of a
// tuple with its element types (`e[1] = 2` of `[string, number]`), which a record cannot take,
// or gives one where a tuple of this kind is expected (`[number, number]` as
// `[number, number?]`): both names then see one array.
//
// The position types hold only while nothing moves elements, so changes that would
// (`pop`, `splice`, a write far past the end, ...) fail at conversion, as does handing such a
// tuple on as an array another function could change.
import ts from 'typescript';

const K = ts.SyntaxKind;
// Methods that change an array. A tuple of one element type keeps its position types through
// those of the second set, which add elements of that type.
const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
const ADDING = new Set(['push', 'unshift']);

// The tuples of a program whose elements it writes, and where it gives a tuple, or an array, to a place
// of some type, each pair of types once. They are the program's whatever is found to be shared, so that
// every lowering of it takes them from here.
const uses = new WeakMap();
function tupleUses(checker, sourceFiles) {
  if (uses.has(checker)) return uses.get(checker);
  const written = new Set(), flows = [], places = new Map();
  for (const file of sourceFiles()) {
    (function visit(node) {
      const assigned = ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment
        && node.operatorToken.kind <= K.LastAssignment ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand : undefined;
      const target = assigned && ts.skipParentheses(assigned);
      if (target && ts.isElementAccessExpression(target)) written.add(checker.getNonNullableType(checker.getTypeAtLocation(target.expression)));
      // (A literal is built as what it is given to, and a spread copies.)
      if (ts.isExpression(node) && !ts.isSpreadElement(node.parent) && !ts.isArrayLiteralExpression(ts.skipParentheses(node))) {
        const expected = checker.getContextualType(node);
        const actual = expected && checker.getNonNullableType(checker.getTypeAtLocation(node));
        if (actual && (checker.isArrayType(actual) || checker.isTupleType(actual))) {
          // (The last of a pair is the one that counts.)
          if (!places.has(actual)) places.set(actual, new Map());
          const earlier = places.get(actual).get(expected);
          if (earlier !== undefined) flows[earlier] = undefined;
          places.get(actual).set(expected, flows.length);
          flows.push([expected, actual]);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  uses.set(checker, { written, flows: flows.filter(Boolean) });
  return uses.get(checker);
}

export function createTupleArrays({ checker, fail, ownedType, rooted, toFunc, hasFn, typeAt, optionsAt, mayBeEmpty, stripParens,
  unionAt, unionNarrowed, elementOf, elementRead, definedOf, nullishOf, optionalOf, arrayOf, valueType, coerce,
  sourceFiles }) {
  const required = flag => Boolean(flag & ts.ElementFlags.Required);
  const open = tuple => tuple.target.elementFlags.some(flag => !required(flag));
  // The tuples whose element types are being compiled: a tuple type that holds itself
  // (`type Chain = [number, Chain?]`) has no compiled form here.
  const compiling = new Set();
  const guarded = (type, make) => {
    if (compiling.has(type)) return undefined;
    compiling.add(type);
    try {
      return make();
    } finally {
      compiling.delete(type);
    }
  };
  // Whether the element types differ, `undefined` aside.
  const mixed = tuple => guarded(tuple, () => new Set(checker.getTypeArguments(tuple)
    .map(item => rooted(ownedType(checker.getNonNullableType(item))))).size > 1) ?? true;

  // The element types of a tuple, which decide its representation: literal types as their base
  // types, so that `['a', 1]` and `[string, number]` are one kind.
  const signature = tuple => checker.getTypeArguments(tuple)
    .map(item => checker.typeToString(checker.getBaseTypeOfLiteralType(item), undefined, ts.TypeFormatFlags.NoTruncation))
    .join(', ');
  const closedTuple = type => type && checker.isTupleType(type) && !open(type);
  const differing = tuple => new Set(checker.getTypeArguments(tuple).map(item => checker.typeToString(
    checker.getNonNullableType(checker.getBaseTypeOfLiteralType(item))))).size > 1;

  // The closed tuples held as arrays although they need not be (see above): `written`, the
  // signatures of the mixed tuples whose elements the program writes, and `widened`, the
  // signatures of those given where a tuple held here is expected, with that type.
  let choices;
  function chosen() {
    if (choices) return choices;
    choices = { written: new Set(), widened: new Map() };
    const { written, flows: [...flows] } = tupleUses(checker, sourceFiles);
    for (const type of written) if (closedTuple(type) && differing(type)) choices.written.add(signature(type));
    // A flow into an element of an array or Map is one into its tuples too.
    while (flows.length) {
      const [expected, actual, depth = 0] = flows.pop();
      if (!expected || !actual || depth > 3) continue;
      const wanted = checker.getNonNullableType(expected);
      const given = checker.getNonNullableType(actual);
      if (wanted === given) continue;
      if (checker.isArrayType(wanted) && checker.isArrayType(given)) {
        flows.push([checker.getTypeArguments(wanted)[0], checker.getTypeArguments(given)[0], depth + 1]);
        continue;
      }
      if (!closedTuple(given)) continue;
      const targets = (wanted.isUnion() ? wanted.types : [wanted]).filter(part => checker.isTupleType(part));
      if (targets.some(part => signature(part) === signature(given) && !open(part))) continue;
      // (A rest tuple of one element type is a plain array, as such a required one is.)
      const target = targets.find(part => heldOpen(part) && part.target.minLength <= given.target.fixedLength);
      if (target && !choices.widened.has(signature(given))) {
        choices.widened.set(signature(given), wanted.isUnion() ? wanted : target);
      }
    }
    return choices;
  }
  const chosenClosed = tuple => chosen().widened.has(signature(tuple))
    || differing(tuple) && chosen().written.has(signature(tuple));

  // Whether an open tuple is held here: one of one element type with a rest element is a plain
  // array.
  const heldOpen = tuple => open(tuple)
    && (tuple.target.elementFlags.some(flag => flag & ts.ElementFlags.Optional) || mixed(tuple));

  // The tuples a type stands for, when it is held as an array here; else undefined.
  function parts(type) {
    if (!type) return undefined;
    if (type.isUnion()) {
      const all = type.types;
      if (all.length < 2 || !all.every(part => checker.isTupleType(part))) return undefined;
      // (Tuples of one shape, such as the rows of an `as const` table, stay one record.)
      const shapes = all.some(open) ? undefined : guarded(type,
        () => new Set(all.map(part => checker.getTypeArguments(part).map(item => rooted(ownedType(item))).join(';'))));
      return !shapes || shapes.size > 1 || all.some(chosenClosed) ? all : undefined;
    }
    if (!checker.isTupleType(type)) return undefined;
    if (!open(type)) return chosenClosed(type) ? [type] : undefined;
    return heldOpen(type) ? [type] : undefined;
  }
  const held = type => Boolean(parts(type));
  // The tuple type of an expression or pattern, `undefined` and `null` aside: the narrowed type,
  // or else the declared type of a name narrowed to one member of a union of tuples.
  const heldAt = node => {
    const type = typeAt(node);
    if (type && held(checker.getNonNullableType(type))) return checker.getNonNullableType(type);
    const symbol = checker.getSymbolAtLocation(node);
    const declared = symbol && checker.getNonNullableType(checker.getTypeOfSymbol(symbol));
    return declared && held(declared) ? declared : undefined;
  };

  // The compiled type of a type held here, `null` for one that cannot be held, else undefined.
  function compiled(type) {
    if (!held(type)) return undefined;
    // (A required tuple given where an optional one is expected is that array.)
    if (checker.isTupleType(type) && !open(type)) {
      const wider = chosen().widened.get(signature(type));
      if (wider && wider !== type) return compiled(wider) ?? null;
    }
    const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    const item = element && guarded(type, () => toFunc(ownedType(element)));
    return item && item !== 'bytes' && item !== 'dataview' && !hasFn(item) ? arrayOf(item) : null;
  }

  // Whether every value of the tuple has an element at `index`.
  const present = (tuple, index) => Number.isInteger(index) && index >= 0
    && (parts(tuple) ?? [tuple]).every(part => index < part.target.minLength);
  const literalIndex = node => {
    node = stripParens(node);
    return ts.isNumericLiteral(node) ? Number(node.text) : undefined;
  };

  // `value` as `target`, a type the tuple's positions prove it has.
  function as(value, target, node) {
    if (!target || value.type === target) return value;
    if (nullishOf(value.type)) return { type: target, ir: coerce(value, target, node) };
    if (definedOf(value.type) && !definedOf(target) && !nullishOf(target)) {
      return as({ type: definedOf(value.type), ir: { kind: 'unwrap', value: value.ir } }, target, node);
    }
    // (A function element of a union is held as an owned function value.)
    if (unionAt(value.type)?.members.includes(toFunc(target))) target = toFunc(target);
    if (unionAt(value.type)) return { type: target, ir: unionNarrowed(value, target, node) };
    return { type: target, ir: coerce(value, target, node) };
  }

  // An element read `tuple[i]`, as the type TypeScript gives it there.
  function read(node, value) {
    const tuple = value?.type && heldAt(node.expression);
    if (!tuple) return value;
    const index = literalIndex(node.argumentExpression);
    const at = typeAt(node);
    let target = valueType(at);
    if (!target) return value;
    // With noUncheckedIndexedAccess off, a read that may be past the end is typed as present.
    const narrowed = checker.getNonNullableType(typeAt(node.expression));
    if (index !== undefined && !present(checker.isTupleType(narrowed) ? narrowed : tuple, index) && !mayBeEmpty(at)
        && !optionsAt(node).noUncheckedIndexedAccess) {
      target = definedOf(target) || nullishOf(target) ? target : optionalOf(target);
    }
    return as(value, target, node);
  }

  // `const [a, b = 1, ...rest] = tuple` of the held `source` (a variable) of array type `type`.
  // `bind(name, value)` declares a name or a nested pattern; `lower` compiles a default.
  function pattern(decl, source, type, { bind, lower, temporary }) {
    const tuple = checker.getNonNullableType(checker.getTypeAtLocation(decl.name));
    const statements = [];
    decl.name.elements.forEach((item, position) => {
      if (ts.isOmittedExpression(item)) return;
      if (item.propertyName) fail(item, 'unsupported array binding element');
      const declared = valueType(checker.getTypeAtLocation(item.name));
      if (!declared) fail(item, 'unsupported destructured binding type');
      const index = { kind: 'literal', type: 'f64', value: String(position) };
      if (item.dotDotDotToken) {
        let value = { type, ir: { kind: 'arrayslice', input: source, start: index } };
        if (declared !== type) {
          const element = elementOf(declared);
          if (!element) fail(item, `a rest element of type ${declared} is unsupported`);
          // The rest has the narrower element type of the rest positions.
          const name = temporary();
          const narrowed = as({ type: elementOf(type), ir: { kind: 'variable', name } }, element, item);
          value = { type: declared, ir: { kind: 'arraycallback', op: 'map', input: value.ir,
            callback: { type: element, element: name, body: [{ kind: 'return', value: narrowed.ir }] } } };
        }
        statements.push(...bind(item.name, value, declared));
        return;
      }
      const value = { type: elementRead(type), ir: { kind: 'arrayat', input: source, index } };
      const there = present(tuple, position);
      if (item.initializer) {
        // Past the end, or `undefined`, the element takes the default; `??` would also take it
        // for `null`.
        if (nullishOf(value.type) || admitsNull(checker.getIndexTypeOfType(tuple, ts.IndexKind.Number))) {
          fail(item, 'a default for a tuple element that may be null is unsupported');
        }
        if (definedOf(declared) || nullishOf(declared)) fail(item, 'a default that may be undefined is unsupported');
        if (!definedOf(value.type)) fail(item, 'unsupported destructured binding type');
        const fallback = coerce(lower(item.initializer), declared, item.initializer);
        const left = as(value, optionalOf(declared), item);
        statements.push(...bind(item.name, { type: declared, ir: { kind: 'bytefallback', left: left.ir, right: fallback } }, declared));
        return;
      }
      if (!there && !definedOf(declared) && !nullishOf(declared)) {
        fail(item, 'destructured tuple element may be missing (JavaScript then reads undefined), but its checked type '
          + 'excludes undefined; give it a default value or check the length');
      }
      statements.push(...bind(item.name, as(value, declared, item), declared));
    });
    return statements;
  }

  const admitsNull = type => Boolean(type && (type.isUnion() ? type.types : [type]).some(part => part.flags & ts.TypeFlags.Null));

  // A spread of the tuple into fixed parameters: the values of its positions, each read by
  // `element(index)`; undefined when the tuple has a rest element.
  function positions(tuple) {
    const all = parts(tuple);
    if (all.length > 1 || all[0].target.hasRestElement) return undefined;
    return checker.getTypeArguments(all[0]).map((type, index) => ({
      type: valueType(present(tuple, index) ? type : checker.getNullableType(type, ts.TypeFlags.Undefined)) }));
  }
  const fixedOnly = tuple => present(tuple, parts(tuple)[0].target.fixedLength - 1);

  // Refuses what would move a held tuple's elements away from their position types.
  function check(sourceFile) {
    (function walk(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const tuple = MUTATORS.has(method) && heldAt(node.expression.expression);
        if (tuple && !(ADDING.has(method) && parts(tuple).length === 1 && !mixed(tuple))) {
          fail(node, `${method} of a tuple with optional or rest elements is unsupported: it would move elements between positions`);
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) {
        checkTarget(stripParens(node.left));
      }
      if (ts.isDeleteExpression(node)) {
        const target = stripParens(node.expression);
        if (ts.isElementAccessExpression(target) && heldAt(target.expression)) fail(node, 'delete of a tuple element is unsupported');
      }
      if (ts.isExpression(node)) checkHandedOn(node);
      ts.forEachChild(node, walk);
    })(sourceFile);
  }
  function checkTarget(left) {
    if (ts.isPropertyAccessExpression(left) && left.name.text === 'length' && heldAt(left.expression)) {
      fail(left, 'setting the length of a tuple with optional or rest elements is unsupported');
    }
    if (!ts.isElementAccessExpression(left)) return;
    const tuple = heldAt(left.expression);
    if (!tuple) return;
    const index = literalIndex(left.argumentExpression);
    // (A position at most the minimum length is there already, or is the next one.)
    if (index === undefined || !parts(tuple).every(part => index <= part.target.minLength)) {
      fail(left, 'a tuple with optional or rest elements is written at a literal index no further than its required elements');
    }
  }
  function checkHandedOn(node) {
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)
        && !ts.isCallExpression(node)) return;
    const context = checker.getContextualType(node);
    if (!context) return;
    const target = checker.getNonNullableType(context);
    if (!checker.isArrayType(target) || target.symbol?.name !== 'Array') return;
    if (checker.getTypeArguments(target)[0].flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
    if (ts.isSpreadElement(node.parent) || !heldAt(node)) return;
    fail(node, 'a tuple with optional or rest elements cannot be given where an array that can change is expected; '
      + 'use a readonly array type or pass a copy ([...tuple])');
  }

  // The tuple a binding pattern takes apart, when this module compiles it: held here, or one
  // member of a union of tuples that narrowing chose.
  const patternTuple = (name, type) => {
    if (heldAt(name)) return true;
    const whole = typeAt(name);
    return Boolean(whole && checker.isTupleType(checker.getNonNullableType(whole)) && unionAt(elementOf(type)));
  };

  return { held, compiled, read, pattern, patternTuple, positions, fixedOnly, check, heldAt, as };
}
