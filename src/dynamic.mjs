// Dynamically typed values, front end (see docs/language/dynamic-values.md).
//
// Where TypeScript gives a value no static shape (`unknown`, `object`, `Record<string,
// unknown>`, arrays of them, `JSON.parse` results), it lowers to `dyn`: a tagged JavaScript
// value (undefined, null, boolean, number, string, array or plain object) whose arrays and
// objects are shared handles, as in JavaScript (native/src/dyn_value.rs). Operations on it
// lower to `dyn` IR operations (native/src/emitter/dynamic.rs). Where TypeScript narrows a
// dynamic value to a static type (`typeof x === 'string'`, a user type guard, `x as number`),
// the read takes that type (`unbox`, which panics on a value of another kind, as a cast that
// lies would go wrong in JavaScript); static values flowing into a dynamic place are boxed.
// Static lanes are untouched: only values TypeScript itself leaves untyped are dynamic.
import ts from 'typescript';
import { perConversion } from './conversion-state.mjs';

const K = ts.SyntaxKind;
export const DYN = 'dyn';
const PRIMITIVES = ['f64', 'bool', 'text'];
// The objects a dynamic value holds as they are, compared by identity.
const COMPARED = ['class', 'record', 'date', 'map', 'set', 'collection', 'typed'];

const textIr = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)) });
const dyn = (op, args = [], extra = {}) => ({ kind: 'dyn', op, args, ...extra });
const optionalOf = type => type === 'f64' ? 'optionalnumber' : type === 'text' ? 'optionaltext' : `optional<${type}>`;
const varIr = name => ({ kind: 'variable', name });
const bindIr = (name, value, then, effects = []) => ({ kind: 'bind', name, value, ...(effects.length ? { effects } : {}), then });
const condIr = (test, yes, no) => ({ kind: 'conditional', test, yes, no });
const numLit = value => ({ kind: 'literal', type: 'f64', value: String(value) });
const boolLit = value => ({ kind: 'literal', type: 'bool', value: value ? 'true' : 'false' });

const NUMERIC_COMPOUND_OPS = new Map([
  [K.MinusEqualsToken, '-'],
  [K.AsteriskEqualsToken, '*'],
  [K.SlashEqualsToken, '/'],
  [K.PercentEqualsToken, '%'],
  [K.AmpersandEqualsToken, '&'],
  [K.BarEqualsToken, '|'],
  [K.CaretEqualsToken, '^'],
  [K.LessThanLessThanEqualsToken, '<<'],
  [K.GreaterThanGreaterThanEqualsToken, '>>'],
  [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>'],
]);

// Parameters TypeScript types as a string that may hold `undefined` all the same (a capture that
// took no part, in a `replace` callback): where JavaScript accepts any value, they are read as
// `any`, the value they hold; elsewhere as the string, which stops the program without one.
const missing = perConversion(WeakSet);
export const readsMissing = (symbol, node) => missing.has(symbol) && readsAny(node);
function readsAny(node) {
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent)) [node, parent] = [parent, parent.parent];
  if (ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent)) return true;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent)) return parent.expression === node;
  if (ts.isConditionalExpression(parent)) return parent.condition === node || readsAny(parent);
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === K.ExclamationToken;
  if (ts.isArrowFunction(parent)) return parent.body === node && ts.isCallExpression(parent.parent);
  if (ts.isCallExpression(parent)) return ts.isIdentifier(parent.expression) && ['String', 'Boolean'].includes(parent.expression.text);
  return ts.isBinaryExpression(parent) && ([K.PlusToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
    K.ExclamationEqualsToken].includes(parent.operatorToken.kind)
    || parent.left === node && [K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken].includes(parent.operatorToken.kind));
}

export function createDynamic(ctx) {
  const { checker, fail } = ctx;
  const F = ts.TypeFlags;
  // Locals bound to dynamic values whose checked type is `any` (items of an `any[]`).
  const marked = new Set();
  let tempId = 0;
  const fresh = prefix => `__tsr_dyn_${prefix}_${++tempId}`;

  // Whether a type (or all non-nullish members of a union) is an array type.
  function isArrayLikeType(type) {
    if (!type) return false;
    if (checker.isArrayType(type)) return true;
    // Array.isArray(record) narrows to Record<string, unknown> & any[].
    if (type.isIntersection()) return type.types.some(isArrayLikeType);
    if (type.isUnion()) {
      const nonNull = type.types.filter(part => !(part.flags & (F.Undefined | F.Null | F.Void)));
      return nonNull.length > 0 && nonNull.every(isArrayLikeType);
    }
    return false;
  }

  // Whether a `dyn` value converts to a string under ECMAScript ToPrimitive (for `+`):
  // strings, functions, and non-null objects/arrays.
  const isStringLikeIr = name => ({
    kind: 'binary', op: '||',
    left: {
      kind: 'binary', op: '||',
      left: dyn('typeis', [varIr(name)], { name: 'string' }),
      right: dyn('typeis', [varIr(name)], { name: 'function' }),
    },
    right: {
      kind: 'binary', op: '&&',
      left: dyn('typeis', [varIr(name)], { name: 'object' }),
      right: { kind: 'unary', op: '!', value: dyn('isnullish', [varIr(name)]) },
    },
  });

  // An object type with a string index and also named properties, or indexes of keys of a pattern
  // (`{ [attr: `@_${string}`]: string; '#text'?: string; [child: string]: unknown }`): what the string
  // index holds, every property holds. (Not a class, whose instances have methods of their own.)
  function openObject(type, indexes = checker.getIndexInfosOfType(type)) {
    return indexes.some(index => index.keyType.flags & F.String)
      && indexes.every(index => index.keyType.flags & (F.String | F.Number | F.TemplateLiteral | F.StringMapping | F.ESSymbol))
      && !(type.symbol?.flags & ts.SymbolFlags.Class)
      && checker.getPropertiesOfType(type).every(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)));
  }

  // Plain data that holds itself through arrays and string indexes (`type Json = null | string |
  // Json[] | { [key: string]: Json }`): no struct describes it, so its values are dynamic.
  const holding = new Map();
  function selfHolding(type) {
    if (holding.has(type)) return holding.get(type);
    const path = new Set();
    const reaches = part => {
      if (part === type && path.size) return true;
      if (path.has(part) || path.size > 40) return false;
      path.add(part);
      if (part.isUnion()) return part.types.some(reaches);
      if (!(part.flags & F.Object)) return false;
      if (checker.isArrayType(part)) return reaches(checker.getTypeArguments(part)[0]);
      if (checker.isTupleType(part) || part.getCallSignatures().length || part.getConstructSignatures().length) return false;
      const indexes = checker.getIndexInfosOfType(part);
      if (checker.getPropertiesOfType(part).length && !openObject(part, indexes)) return false;
      return indexes.some(index => reaches(index.type));
    };
    const found = (type.isUnion() || Boolean(type.flags & F.Object)) && reaches(type);
    holding.set(type, found);
    return found;
  }

  // Whether a checked type is dynamic: `unknown`, `object`, an object type that is only a string
  // (or number) index of dynamic values, an array of dynamic values, or a union with such a
  // member (a dynamic value holds `undefined`, `null` and primitives itself).
  function isDynamic(type, depth = 0) {
    if (!type || depth > 8) return false;
    if (type.flags & (F.Unknown | F.NonPrimitive)) return true;
    if (selfHolding(type) || ctx.held.holds(type)) return true;
    if (type.isUnion()) {
      return type.types.some(part => !(part.flags & (F.Undefined | F.Null | F.Void)) && isDynamic(part, depth + 1));
    }
    // `Record<string, unknown> & { _: string[] }`: an open object, some of whose properties are typed.
    if (type.isIntersection()) {
      return type.types.every(part => part.flags & F.Object && !checker.isArrayType(part) && !checker.isTupleType(part)
        && !part.getCallSignatures().length && !part.getConstructSignatures().length && !(part.symbol?.flags & ts.SymbolFlags.Class))
        && type.types.some(part => checker.getIndexInfosOfType(part).length && isDynamic(part, depth + 1));
    }
    if (!(type.flags & F.Object)) return false;
    if (checker.isArrayType(type)) {
      const [element] = checker.getTypeArguments(type);
      // (Written `any[]`. What TypeScript has yet to find the elements of, `const out = []`, is another any.)
      return element === checker.getAnyType() || isDynamic(element, depth + 1);
    }
    // `{}` without a declaration: what TypeScript narrows `unknown` to once it is neither
    // `undefined` nor `null` (an annotation or an object literal `{}` has a symbol).
    if (!type.symbol && !type.aliasSymbol && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length
        && !type.getConstructSignatures().length && !checker.getIndexInfosOfType(type).length) return true;
    if (checker.isTupleType(type)) return false;
    const indexes = checker.getIndexInfosOfType(type);
    // (`Record<string, any>` holds values of any type, as `Record<string, unknown>` does. What the
    // pattern `{ a, ...rest }` expects of the value it takes apart has such an index too, which nobody wrote.)
    const dynamicValues = index => Boolean(index.type.flags & F.Any) && !type.pattern || isDynamic(index.type, depth + 1);
    if (!type.getCallSignatures().length && !type.getConstructSignatures().length && openObject(type, indexes)
        && indexes.some(index => index.keyType.flags & F.String && dynamicValues(index))) return true;
    if (indexes.some(index => index.keyType.flags & (F.String | F.Number))
        && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length
        && !type.getConstructSignatures().length) {
      return indexes.every(index => index.keyType.flags & (F.String | F.Number | F.ESSymbol) && dynamicValues(index));
    }
    return false;
  }

  // `any` (or `any[]`, what `Array.isArray` narrows `unknown` to) of a value that was dynamic.
  const anyLike = type => Boolean(type.flags & F.Any) || checker.isArrayType(type) && anyLike(checker.getTypeArguments(type)[0])
    || type.isIntersection() && type.types.some(anyLike);
  const VIEW_RESULTS = new Set(['at', 'concat', 'copyWithin', 'fill', 'pop', 'reverse', 'shift', 'slice', 'sort', 'splice', 'toSorted']);
  const ANY_RESULTS = new Set(['at', 'concat', 'copyWithin', 'every', 'fill', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
    'flatMap', 'map', 'pop', 'reduce', 'reverse', 'shift', 'slice', 'some', 'sort', 'splice', 'toSorted']);
  function declaredDynamic(node) {
    node = ctx.stripParens(node);
    while (ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)
        || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isDynamic(ctx.typeAt(node.expression))) return true;
      node = node.expression;
    }
    if (node.kind === K.ThisKeyword && ctx.dynamicThis()) return true;
    // Calls whose `any` results are dynamic values.
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      // What an array method of a dynamic `any` value gives.
      if (ts.isPropertyAccessExpression(callee) && ANY_RESULTS.has(callee.name.text)
          && checker.getTypeAtLocation(callee.expression).flags & F.Any && isDynamicNode(callee.expression)) return true;
      // What a function of the program declared to return `any` gives.
      const signature = checker.getTypeAtLocation(node).flags & F.Any && checker.getResolvedSignature(node);
      if (signature?.declaration?.body && signature.declaration.type?.kind === K.AnyKeyword) return true;
      // What a function held by an `any` value gives.
      if (checker.getTypeAtLocation(callee).flags & F.Any && isDynamicNode(callee) && (ts.isIdentifier(callee)
          || ts.isElementAccessExpression(callee) || ts.isPropertyAccessExpression(callee) && (!LIBRARY_METHODS.has(callee.name.text) || ctx.declaresMember(callee.name.text)))) return true;
      return builtinName(node.expression, 'JSON', ['parse']) || builtinName(node.expression, 'Object', ['values', 'entries'])
        && node.arguments.length === 1 && isDynamicNode(node.arguments[0]);
    }
    const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
    return Boolean(symbol?.valueDeclaration) && (marked.has(symbol) || isDynamic(checker.getTypeOfSymbol(symbol)));
  }
  // A catch binding (`catch (error)`) is lowered by the error lowering, not as a dynamic value.
  function caught(node, locals) {
    node = ctx.stripParens(node);
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isAsExpression(node)
        || ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    const local = ts.isIdentifier(node) && locals?.get(checker.getSymbolAtLocation(node));
    return Boolean(local?.caught || local?.type === 'error');
  }
  const dynamicIn = (node, locals) => ctx.reasonView(node, locals) || isDynamicNode(node) && !caught(node, locals);

  // Whether an expression is dynamic: by its checked type, or `any` of a dynamic value.
  function isDynamicNode(node) {
    const type = ctx.typeAt(node);
    return ctx.valueType(type) === DYN || anyLike(type) && (declaredDynamic(node) || givesDynamic(node)) || dynamicEntries(node)
      || mappedView(node) || view(node);
  }
  // The value of an assignment to a dynamic value's property, and a choice of a dynamic value
  // (`(rows[key] = rows[key] || []).push(row)`).
  function givesDynamic(node) {
    node = ctx.stripParens(node);
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].some(isDynamicNode);
    if (!ts.isBinaryExpression(node)) return false;
    const op = node.operatorToken.kind;
    const target = ctx.stripParens(node.left);
    if (op === K.EqualsToken) return (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) && isDynamicNode(target.expression);
    return [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken].includes(op) && [node.left, node.right].some(isDynamicNode);
  }
  // These consumers can read the sparse result directly even when TypeScript
  // infers a primitive array. A static array passed across a typed boundary
  // still needs its declared element representation.
  function mappedView(node) {
    const call = ctx.stripParens(node);
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)
        || call.expression.name.text !== 'map') return false;
    const receiver = call.expression.expression;
    if (!checker.isArrayType(checker.getTypeAtLocation(receiver)) || !isDynamicNode(receiver)) return false;
    const type = checker.getTypeAtLocation(call);
    if (anyLike(type) || isDynamic(type)) return true;
    if (!checker.isArrayType(type) || !unboxable(ctx.valueType(checker.getTypeArguments(type)[0]))) return false;
    let parent = call.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (ts.isPropertyAccessExpression(parent) && ctx.stripParens(parent.expression) === call) {
      return ARRAY_READS.has(parent.name.text) || parent.name.text === 'length';
    }
    return ts.isCallExpression(parent) && parent.arguments.length > 0 && ctx.stripParens(parent.arguments[0]) === call
      && (builtinName(parent.expression, 'Object', ['keys', 'values', 'entries', 'hasOwn'])
        || builtinName(parent.expression, 'JSON', ['stringify']));
  }
  // A dynamic value TypeScript types as a record, class or array of them (`data as Config`, a
  // local bound to one, a property of one): it stays dynamic, a view of the same object, so
  // its properties are read from it when used (a missing one is `undefined`, and reading
  // through it throws JavaScript's TypeError), and a change through any alias is seen by all.
  // Reads TypeScript types as primitives are read out of it (`unbox`).
  function view(node) {
    node = ctx.stripParens(node);
    // (An object whose method is called is read out, and must be one of its class.)
    if (ctx.calledObject(node)) return false;
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      // Narrowed to a primitive (a type guard), it is read out as one; `instanceof` reads
      // out a class instance or a Date.
      return Boolean(symbol && marked.has(symbol)) && !primitive(node) && !object(node);
    }
    if (ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)
        || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      // A member of a value narrowed to a primitive (`item.toUpperCase` after a guard) is static.
      const member = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
      if (ts.isPropertyAccessExpression(node) && ctx.erasedField(node) === DYN) return !primitive(node);
      return isDynamicNode(node.expression) && !primitive(node) && !(member && primitive(node.expression));
    }
    // What a method of an interface compiled as one type for all its instances gives.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ctx.funcOf(ctx.erasedField(node.expression) ?? '')?.result === DYN) return !primitive(node);
    // What a method gives of a dynamic array's own elements.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && VIEW_RESULTS.has(node.expression.name.text)
        && isArrayLikeType(checker.getTypeAtLocation(node.expression.expression))) {
      return isDynamicNode(node.expression.expression) && !primitive(node);
    }
    return false;
  }
  // Whether a node's checked type is one a dynamic value is read out as (a primitive, or an
  // optional or union of them).
  function object(node) {
    const type = ctx.valueType(ctx.typeAt(node));
    return type !== undefined && type !== DYN && (ctx.hosts.narrowable(type, node) || Boolean(ctx.narrowedReason({}, node)));
  }
  function primitive(node) {
    const type = ctx.valueType(ctx.typeAt(node));
    return type !== undefined && type !== DYN && unboxable(type);
  }
  // `Object.values` and `Object.entries` of a dynamic value: a dynamic array, whatever static
  // type TypeScript gives it (`[string, unknown][]`).
  function dynamicEntries(node) {
    node = ctx.stripParens(node);
    return ts.isCallExpression(node) && builtinName(node.expression, 'Object', ['values', 'entries'])
      && node.arguments.length === 1 && isDynamicNode(node.arguments[0]);
  }

  // Which empty value an optional static type's `None` is: `null` when its checked type has
  // `null` and not `undefined`.
  function nullEmpty(type) {
    const parts = type.isUnion() ? type.types : [type];
    return parts.some(part => part.flags & F.Null) && !parts.some(part => part.flags & (F.Undefined | F.Void));
  }

  // Static types a dynamic value can be read as, and static values that can become dynamic.
  function unboxable(type) {
    if (PRIMITIVES.includes(type) || type === 'unit') return true;
    const inner = ctx.nullishOf(type) ?? ctx.definedOf(type);
    if (inner) return PRIMITIVES.includes(inner) || Boolean(ctx.unionOf(inner)?.every(member => PRIMITIVES.includes(member)));
    return Boolean(ctx.unionOf(type)?.every(member => PRIMITIVES.includes(member)));
  }
  function boxable(type) {
    if (type === DYN || PRIMITIVES.includes(type) || type === 'unit' || type === 'nullunit' || type === 'symbol') return true;
    const inner = ctx.nullishOf(type) ?? ctx.definedOf(type);
    if (inner) return boxable(inner);
    const members = ctx.unionOf(type);
    if (members) return members.every(boxable);
    const element = ctx.elementOf(type);
    if (element) return boxable(element);
    if (ctx.boxedError({ type })) return true;
    // An object the dynamic value holds as it is (src/instance-dynamic.mjs).
    return ctx.hosts.isHost(type) && ctx.hosts.kindOf(type) !== 'collection';
  }

  // The checked type of a value of the compiled type `type`, written as `node`. That of
  // `source as Record<string, unknown>` is the type `source` has, which the value was made as.
  function writtenType(type, node) {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      if (!ts.isParenthesizedExpression(node) && ctx.valueType(checker.getTypeAtLocation(node)) === type) break;
      node = node.expression;
    }
    return checker.getTypeAtLocation(node);
  }

  // Types whose empty value depends on what a type parameter stands for (`T`, `Events[K]`).
  const GENERIC = F.TypeParameter | F.IndexedAccess | F.Conditional;
  // A static value where a dynamic one is expected.
  function box(value, node, declared) {
    if (value.type === DYN) return value;
    if (value.type === 'error') return { type: DYN, ir: { kind: 'errorpart', value: value.ir, part: 'data' } };
    if (value.type === 'undefined') return { type: DYN, ir: dyn(value.null ? 'null' : 'undefined') };
    const error = ctx.boxedError(value, node);
    if (error) return error;
    // A function is held as an owned value.
    if (value.type?.startsWith('fn<')) value = ctx.ownedFunction(value, node);
    // A Map or Set becomes a shared one (the lowering restarts); other objects are noted. (A
    // new one is still a plain value here: it becomes the handle first.)
    if (ctx.hosts.sharedType(value.type)) value = ctx.coerce(value, ctx.hosts.sharedType(value.type), node);
    if (node) ctx.hosts.register(value.type, declared ?? writtenType(value.type, node), node);
    if (!boxable(value.type)) {
      const boxed = node && ctx.held.needing([value.type], () => ctx.boxRecords(value, node, declared));
      if (boxed) return boxed;
      fail(node, `a ${value.type} value cannot become a dynamically typed value`);
    }
    // An array becomes a new dynamic array: the static one must not be used again.
    if (node && (ctx.elementOf(value.type) || ctx.unionOf(value.type) || ctx.unionOf(ctx.definedOf(value.type)))) {
      value = ctx.owned(value, node);
    }
    const nullish = value.type === 'nullunit' || (node && ctx.definedOf(value.type)
      && (ctx.emptyTypeAt(node).flags & GENERIC ? !ctx.nullishOf(value.type) && ctx.nullEmpty(value.type, ctx.emptyTypeAt(node))
        : nullEmpty(ctx.emptyTypeAt(node))));
    // (Which empty value the elements of an array have is told by their checked type.)
    let inner = ctx.elementOf(value.type);
    while (ctx.elementOf(inner)) inner = ctx.elementOf(inner);
    const shape = node && ctx.definedOf(inner) && !ctx.nullishOf(inner) ? { shape: ctx.shapeOf(checker.getTypeAtLocation(node), value.type, node) } : {};
    const ir = dyn('box', [value.ir], { ...nullish ? { null: true } : {}, ...shape });
    if (unboxable(value.type)) primitives.add(ir);
    return { type: DYN, ir };
  }
  // Whether an operand is a primitive made dynamic, `undefined` or `null`.
  const primitives = new WeakSet();
  const boxedPrimitive = ir => ir?.kind === 'dyn' && (['undefined', 'null'].includes(ir.op) || primitives.has(ir));

  // A dynamic value read as the static `target` TypeScript gives it.
  function unbox(value, target, node, declared = node && checker.getTypeAtLocation(node), narrowed = false) {
    if (target === DYN) return value;
    if (!unboxable(target) && !narrowed) {
      const claimed = ctx.claim(value, target, node, declared && !(declared.flags & (F.Any | F.Unknown | F.Never)) ? declared : undefined);
      if (claimed) return claimed;
      ctx.held.needing([target], () => fail(node, `a dynamically typed value cannot be used as ${target}: only primitives (and optionals and unions of them) `
        + 'are read out of a dynamic value; a record or array type keeps it dynamic only in locals, property reads and callbacks '
        + '(keep it unknown or Record<string, unknown> where it is passed or returned)'));
    }
    const extra = { type: target };
    if (ctx.definedOf(target) && !ctx.nullishOf(target) && declared
        && (declared.flags & GENERIC ? ctx.nullEmpty(target, declared) : nullEmpty(declared))) extra.null = true;
    return { type: target, ir: dyn('unbox', [value.ir], extra) };
  }

  // A dynamic value read where TypeScript narrowed it to a static type.
  function narrow(value, node) {
    if (value.type !== DYN || !node || !ts.isExpression(node)) return value;
    const parent = node.parent;
    if (parent && ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)) {
      return value;
    }
    const declared = checker.getTypeAtLocation(node);
    if (declared.flags & F.Any) return value;
    const target = ctx.valueType(declared);
    if (!target || target === DYN) return value;
    const object = !unboxable(target) && ctx.hosts.narrowable(target, node);
    // (An Error is held as a caught value is.)
    if (!unboxable(target) && !object) return ctx.narrowedReason(value, node) ?? value;
    if (object && ctx.unionOf(target)) return ctx.hosts.readUnion(value, target, node);
    return unbox(value, target, node, declared, object);
  }

  const lower = (node, locals) => ctx.expression(node, locals);
  const dynamicOf = (node, locals) => box(lower(node, locals), node);

  // The key of a property read: a string, or a number (converted to a string as JavaScript
  // does).
  function keyOf(node, locals) {
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isPrivateIdentifier(node.name)) fail(node, 'private names of dynamically typed values are unsupported');
      return { op: 'get', ir: textIr(node.name.text) };
    }
    const key = lower(node.argumentExpression, locals);
    if (key.type === 'text' || key.type === 'symbol') return { op: 'get', ir: key.ir };
    if (key.type === 'f64') return { op: 'getat', ir: key.ir };
    // (An `any` key is converted to a string, as JavaScript converts it.)
    if (key.type === DYN) return { op: 'get', ir: dyn('text', [key.ir]) };
    fail(node.argumentExpression, 'a key of a dynamically typed value must be a string or a number');
  }

  // A static optional prefix can already be guarded by the main lowering.
  function pendingChain(node) {
    while (node?.flags & ts.NodeFlags.OptionalChain) {
      if (node.questionDotToken) return !ctx.plainLink(node);
      node = node.expression;
    }
    return false;
  }

  // Keep the rest of a continuous chain inside each guard. Once a read has
  // produced undefined we cannot tell a missing key from a skipped access.
  function withReceiver(link, locals, use, deleting = false) {
    const base = link.expression;
    if (pendingChain(base)) {
      if (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
        if (!dynamicIn(base.expression, locals)) return undefined;
        return withReceiver(base, locals, receiver => guard(receiver, base.questionDotToken, undefined, ir => {
          const key = keyOf(base, locals);
          return use(dyn(key.op, [ir, key.ir]));
        }, deleting), deleting);
      }
      if (ts.isCallExpression(base)) return call(base, locals, use, deleting);
      if (ts.isNonNullExpression(base)) return withReceiver(base, locals, use, deleting);
    }
    const receiver = lower(base, locals);
    return receiver.type === DYN ? use(receiver.ir) : undefined;
  }

  // A fresh nested literal in thrown data or a spread belongs to the same
  // dynamic graph, even if its inferred element type includes a record union.
  function dataReason(node, locals) {
    node = ctx.stripParens(node);
    if (ts.isObjectLiteralExpression(node)) return objectLiteral(node, locals, true);
    if (ts.isArrayLiteralExpression(node)) return arrayLiteral(node, locals, true);
    return dynamicOf(node, locals);
  }

  // What `...(test && { key: value })` or `...(test ? { a } : { b })` adds to a dynamic object: the
  // literal chosen, or nothing (a falsy value has no properties to copy).
  function spreadSource(node, locals) {
    node = ctx.stripParens(node);
    const and = ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken;
    if (!and && !ts.isConditionalExpression(node)) return dataReason(node, locals);
    const arms = (and ? [node.right] : [node.whenTrue, node.whenFalse]).map(ctx.stripParens);
    const given = arm => ts.isObjectLiteralExpression(arm) || ts.isIdentifier(arm) && arm.text === 'undefined';
    if (!arms.every(given) || !arms.some(ts.isObjectLiteralExpression)) return dataReason(node, locals);
    const test = ctx.condition(and ? node.left : node.condition, locals).ir;
    if (test.kind === 'literal') return dataReason(node, locals);
    return { type: DYN, ir: condIr(test, dataReason(arms[0], locals).ir, and ? dyn('undefined') : dataReason(arms[1], locals).ir) };
  }

  function objectLiteral(node, locals, reason = false) {
    const args = [];
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        args.push(dyn('spread', [spreadSource(property.expression, locals).ir]));
      } else if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
        let key;
        const name = property.name;
        if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) key = textIr(name.text);
        else if (ts.isNumericLiteral(name)) key = textIr(String(Number(name.text)));
        else if (ts.isComputedPropertyName(name)) {
          const computed = lower(name.expression, locals);
          if (computed.type === 'text' || computed.type === 'symbol') key = computed.ir;
          else if (computed.type === 'f64') key = { kind: 'numbertext', value: computed.ir };
          else fail(name, 'a computed key of a dynamically typed object must be a string or a number');
        } else fail(name, 'unsupported property name in a dynamically typed object');
        if (name.text === '__proto__' && ts.isPropertyAssignment(property)) {
          fail(name, '__proto__ in an object literal sets its prototype, which dynamically typed objects do not model');
        }
        const valueNode = ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer;
        const value = ts.isShorthandPropertyAssignment(property)
          ? ctx.shorthandValue(property, locals) : reason ? dataReason(valueNode, locals) : lower(valueNode, locals);
        args.push(key, box(value, valueNode).ir);
      } else {
        fail(property, 'a dynamically typed object literal supports plain properties and spreads (no methods or accessors)');
      }
    }
    return { type: DYN, ir: dyn('object', args) };
  }

  function arrayLiteral(node, locals, reason = false) {
    const items = node.elements.map(item => {
      if (ts.isOmittedExpression(item)) return dyn('hole');
      if (ts.isSpreadElement(item)) return dyn('spread', [spreadToDynArray(item, locals)]);
      return (reason ? dataReason(item, locals) : dynamicOf(item, locals)).ir;
    });
    return { type: DYN, ir: dyn('array', items) };
  }

  const builtinName = (callee, object, names) => ts.isPropertyAccessExpression(callee) && !callee.questionDotToken
    && ts.isIdentifier(callee.expression) && callee.expression.text === object && ctx.builtin(callee.expression)
    && names.includes(callee.name.text);

  // Lower a spread element `...expr` into an `array<dyn>` IR expression.
  function spreadToDynArray(arg, locals) {
    const source = ctx.stripParens(arg.expression);
    // (A Map, a Set, an iterator: its values, as a static spread takes them.)
    const held = !ts.isArrayLiteralExpression(source) && !isDynamicNode(source) ? ctx.valueType(ctx.typeAt(source)) : undefined;
    const iterated = held && held !== DYN && held !== 'text' && !ctx.elementOf(held) && ctx.iterable(held);
    const value = ts.isArrayLiteralExpression(source) ? arrayLiteral(source, locals, true)
      : iterated ? ctx.iterableArray(source, locals) : lower(arg.expression, locals);
    const item = iterated ? checker.getTypeArguments(ctx.typeAt(source))[0] : undefined;
    const listed = item ? checker.createArrayType(item) : undefined;
    if (value.type === DYN) {
      const message = ts.isCallExpression(source)
        ? (calleeText(source.expression) ?? 'value') + ' is not a function or its return value is not iterable'
        : (calleeText(source) ?? 'value') + ' is not iterable';
      return dyn('iterate', [value.ir], { name: message });
    }
    const element = ctx.elementOf(value.type);
    if (element === DYN) return value.ir;
    // Boxing a nested collection makes a copy. Apply the same ownership
    // checks as a direct conversion so no later use can observe the copy.
    if (element && !unboxable(element) && element !== 'nullunit') {
      return dyn('snapshot', [box(value, arg.expression, listed).ir]);
    }
    if (element && boxable(element)) {
      const elName = fresh('el');
      const declared = listed ?? checker.getTypeAtLocation(arg.expression);
      const elemType = checker.isArrayType(declared) ? checker.getTypeArguments(declared)[0] : undefined;
      ctx.hosts.register(element, elemType, arg.expression);
      const nullish = element === 'nullunit' || (ctx.definedOf(element) && elemType && nullEmpty(elemType));
      return {
        kind: 'arraycallback', op: 'map', input: value.ir,
        callback: {
          element: elName, type: DYN,
          body: [{ kind: 'return', value: dyn('box', [varIr(elName)], nullish ? { null: true } : {}) }],
        },
      };
    }
    if (value.type === 'text') {
      const elName = fresh('el');
      return {
        kind: 'arraycallback', op: 'map',
        input: { kind: 'textop', op: 'codepoints', input: value.ir },
        callback: {
          element: elName, type: DYN,
          body: [{ kind: 'return', value: dyn('box', [varIr(elName)]) }],
        },
      };
    }
    fail(arg, 'a dynamically typed array spread must be an array or string');
  }

  // Collect call arguments (possibly containing spreads) into a single `array<dyn>` IR expression.
  function argsToDynArray(args, locals) {
    const dynArrayType = ctx.arrayOf(DYN);
    const parts = [];
    let chunk = [];
    const flush = () => {
      if (chunk.length) {
        parts.push({ kind: 'arrayliteral', type: dynArrayType, items: chunk });
        chunk = [];
      }
    };
    for (const arg of args) {
      if (ts.isSpreadElement(arg)) {
        flush();
        parts.push(spreadToDynArray(arg, locals));
      } else {
        chunk.push(dataReason(arg, locals).ir);
      }
    }
    flush();
    if (!parts.length) return { kind: 'arrayliteral', type: dynArrayType, items: [] };
    if (parts.length === 1) return parts[0];
    return { kind: 'arrayconcat', type: dynArrayType, parts };
  }

  // The arguments of a rest parameter that is dynamic, in a new array.
  const gather = (args, locals) => ({ type: DYN, ir: dyn('box', [argsToDynArray(args, locals)]) });

  // Optional property and optional call tests share one evaluation of the receiver.
  function guard(receiverIr, optionalProp, optionalMethod, evaluate, deleting) {
    if (!optionalProp && !optionalMethod) return evaluate(receiverIr);
    const recvName = fresh('recv');
    const result = evaluate(varIr(recvName));
    if (!result) return undefined;
    const wrap = !deleting && result.type !== DYN && !ctx.definedOf(result.type);
    const type = wrap ? optionalOf(result.type) : result.type;
    const empty = deleting ? boolLit(true) : type === DYN ? dyn('undefined') : { kind: 'undefined', type, annotated: true };
    let body = wrap ? { kind: 'some', value: result.ir } : result.ir;
    if (optionalMethod) {
      body = condIr(dyn('isnullish', [dyn('get', [varIr(recvName), textIr(optionalMethod)])]), empty, body);
    }
    if (optionalProp) {
      body = condIr(dyn('isnullish', [varIr(recvName)]), empty, body);
    }
    return { type, ir: bindIr(recvName, receiverIr, body) };
  }

  // Lower `recv.push(...args)` (0, 1, multiple, or spread arguments).
  function pushCall(receiverIr, args, locals) {
    if (args.length === 1 && !ts.isSpreadElement(args[0])) {
      return { type: 'f64', ir: dyn('push', [receiverIr, dynamicOf(args[0], locals).ir]) };
    }
    return { type: 'f64', ir: dyn('pushmany', [receiverIr, argsToDynArray(args, locals)]) };
  }

  // Lower a supported non-mutating array method when arguments include a spread.
  function spreadArrayRead(name, receiverIr, args, locals) {
    if (name === 'concat') {
      const build = recvRef => {
        const itemsIr = argsToDynArray(args, locals);
        const accName = fresh('acc');
        const elName = fresh('el');
        return {
          type: DYN,
          ir: {
            kind: 'arraycallback', op: 'reduce',
            input: itemsIr,
            initial: dyn('concat', [recvRef]),
            callback: {
              accumulator: accName, element: elName, type: DYN,
              body: [{ kind: 'return', value: dyn('concat', [varIr(accName), varIr(elName)]) }],
            },
          },
        };
      };
      if (receiverIr.kind === 'variable') return build(receiverIr);
      const recvName = fresh('recv');
      return { type: DYN, ir: bindIr(recvName, receiverIr, build(varIr(recvName)).ir) };
    }
    const build = recvRef => {
      const argsName = fresh('args');
      const argsIr = argsToDynArray(args, locals);
      const lenIr = { kind: 'arraylength', input: varIr(argsName) };
      const argAt = index => dyn('fromoptional', [{ kind: 'arrayat', input: varIr(argsName), index: numLit(index) }]);
      const hasArg = index => ({ kind: 'binary', op: '>', left: lenIr, right: numLit(index) });
      const omitted = dyn('undefined');
      if (name === 'join') {
        const a0 = fresh('a0');
        return {
          type: 'text',
          ir: bindIr(argsName, argsIr, bindIr(a0, argAt(0),
            condIr(dyn('typeis', [varIr(a0)], { name: 'undefined' }),
              dyn('join', [recvRef, omitted]),
              dyn('join', [recvRef, dyn('text', [varIr(a0)])])))),
        };
      }
      if (name === 'flat') {
        return {
          type: DYN,
          ir: bindIr(argsName, argsIr, dyn('flat', [recvRef, argAt(0)])),
        };
      }
      if (name === 'at') {
        return {
          type: DYN,
          ir: bindIr(argsName, argsIr, dyn('at', [recvRef,
            condIr(hasArg(0), dyn('number', [argAt(0)]), { kind: 'nonfinite', value: 'nan' })])),
        };
      }
      if (name === 'indexOf' || name === 'lastIndexOf' || name === 'includes') {
        const op = name.toLowerCase();
        const type = name === 'includes' ? 'bool' : 'f64';
        return {
          type,
          ir: bindIr(argsName, argsIr,
            condIr(hasArg(1),
              dyn(op, [recvRef, argAt(0), dyn('number', [argAt(1)])]),
              dyn(op, [recvRef, argAt(0), omitted]))),
        };
      }
      // `slice`: omitted or `undefined` start/end are defaults.
      const s0 = fresh('s0');
      const s1 = fresh('s1');
      const hasStart = { kind: 'unary', op: '!', value: dyn('typeis', [varIr(s0)], { name: 'undefined' }) };
      const hasEnd = { kind: 'unary', op: '!', value: dyn('typeis', [varIr(s1)], { name: 'undefined' }) };
      return {
        type: DYN,
        ir: bindIr(argsName, argsIr, bindIr(s0, argAt(0), bindIr(s1, argAt(1),
          condIr(hasStart,
            condIr(hasEnd,
              dyn('slice', [recvRef, dyn('number', [varIr(s0)]), dyn('number', [varIr(s1)])]),
              dyn('slice', [recvRef, dyn('number', [varIr(s0)]), omitted])),
            condIr(hasEnd,
              dyn('slice', [recvRef, omitted, dyn('number', [varIr(s1)])]),
              dyn('slice', [recvRef, omitted, omitted])))))),
      };
    };
    if (receiverIr.kind === 'variable') return build(receiverIr);
    const recvName = fresh('recv');
    const inner = build(varIr(recvName));
    return { type: inner.type, ir: bindIr(recvName, receiverIr, inner.ir) };
  }

  function call(node, locals, continuation, deleting = false) {
    const callee = node.expression;
    const args = node.arguments;
    const one = () => {
      if (args.length !== 1 || ts.isSpreadElement(args[0])) fail(node, 'expected one argument');
      return args[0];
    };
    const anyDynamic = args.some(arg => !ts.isSpreadElement(arg) && dynamicIn(arg, locals));
    if (builtinName(callee, 'Array', ['isArray']) && anyDynamic) {
      // (A copy of a function compiled for a static argument holds it with its type.)
      const value = lower(one(), locals);
      return value.type === DYN ? { type: 'bool', ir: dyn('isarray', [value.ir]) } : undefined;
    }
    if (builtinName(callee, 'Number', ['isFinite', 'isInteger', 'isSafeInteger', 'isNaN']) && anyDynamic) {
      const value = lower(one(), locals);
      if (value.type === DYN) return { type: 'bool', ir: dyn(callee.name.text.toLowerCase(), [value.ir]) };
      return undefined;
    }
    if (builtinName(callee, 'Object', ['keys', 'values', 'entries', 'getOwnPropertySymbols']) && anyDynamic) {
      const value = lower(one(), locals);
      if (value.type !== DYN) return undefined;
      const name = callee.name.text;
      if (name === 'getOwnPropertySymbols') {
        const type = ctx.arrayOf('symbol');
        return { type, ir: dyn('keys', [value.ir], { type }) };
      }
      if (name === 'keys') return { type: ctx.arrayOf('text'), ir: dyn('keys', [value.ir]) };
      // A fresh array (of `[key, value]` arrays for entries).
      return { type: DYN, ir: dyn(name, [value.ir]) };
    }
    if (builtinName(callee, 'Object', ['hasOwn']) && args.length === 2 && dynamicIn(args[0], locals)) {
      const value = lower(args[0], locals);
      const key = lower(args[1], locals);
      if (value.type !== DYN) return undefined;
      if (key.type === 'f64') return { type: 'bool', ir: dyn('hasown', [value.ir, { kind: 'numbertext', value: key.ir }]) };
      if (!['text', 'symbol'].includes(key.type)) fail(args[1], 'Object.hasOwn of a dynamically typed value needs a string, number or symbol key');
      return { type: 'bool', ir: dyn('hasown', [value.ir, key.ir]) };
    }
    if (ts.isIdentifier(callee) && ['String', 'Number', 'Boolean'].includes(callee.text) && ctx.builtin(callee)
        && args.length === 1 && anyDynamic) {
      const value = lower(one(), locals);
      if (value.type !== DYN) return undefined;
      const op = { String: 'text', Number: 'number', Boolean: 'truthy' }[callee.text];
      return { type: { text: 'text', number: 'f64', truthy: 'bool' }[op], ir: dyn(op, [value.ir], op === 'text' ? { name: 'String' } : {}) };
    }
    if ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) && dynamicIn(callee.expression, locals)) {
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const invoke = makeCall => withReceiver(callee, locals, receiver =>
        // A link the main lowering already guards (see `optionalChain`) reads as a plain one.
        guard(receiver, callee.questionDotToken && !ctx.plainLink(callee), node.questionDotToken && name, ir => {
          const result = makeCall(ir);
          if (!continuation) return result;
          // A primitive result (`e?.toString().length`): the chain goes on through it as a
          // dynamic value, the same string, number or boolean.
          if (result.type !== DYN && !PRIMITIVES.includes(result.type)) return undefined;
          return continuation(box(result).ir);
        }, deleting), deleting);
      if (name === 'push') {
        return invoke(recvIr => pushCall(recvIr, args, locals));
      }
      // Of an `any` receiver, the value is tested for having the method when it is called.
      const unknown = Boolean(name) && isAny(callee.expression);
      if (ARRAY_CHANGES.has(name) && (unknown || isArrayLikeType(checker.getTypeAtLocation(callee.expression)))) {
        return invoke(received => {
          const recvIr = unknown ? expectMethod('expectarray', received, callee) : received;
          if (name === 'pop' || name === 'shift' || name === 'reverse') {
            if (args.length) fail(node, name + ' takes no arguments');
            return { type: DYN, ir: dyn(name, [recvIr]) };
          }
          return { type: name === 'unshift' ? 'f64' : DYN,
            ir: dyn(name.toLowerCase(), [recvIr, argsToDynArray(args, locals)]) };
        });
      }
      if ((name === 'sort' || name === 'toSorted') && (unknown || isArrayLikeType(checker.getTypeAtLocation(callee.expression)))) {
        return invoke(received => {
          const recvIr = unknown ? expectMethod('expectarray', received, callee) : received;
          return sorted(name === 'sort' ? recvIr : dyn('box', [dyn('snapshot', [recvIr])]), node, locals);
        });
      }
      if (name === 'hasOwnProperty' || name === 'toString') {
        // V8 names the callee in the TypeError of an own property that is not a function.
        const printed = calleeText(callee);
        const extra = printed === undefined ? {} : { name: printed };
        if (name === 'toString') {
          if (args.length) fail(node, 'toString of a dynamically typed value takes no arguments');
          return invoke(recvIr => ({ type: 'text', ir: dyn('calltostring', [recvIr], extra) }));
        }
        return invoke(recvIr => {
          const key = lower(one(), locals);
          if (key.type === 'f64') return { type: 'bool', ir: dyn('hasownproperty', [recvIr, { kind: 'numbertext', value: key.ir }], extra) };
          if (!['text', 'symbol'].includes(key.type)) fail(args[0], 'hasOwnProperty of a dynamically typed value needs a string, number or symbol key');
          return { type: 'bool', ir: dyn('hasownproperty', [recvIr, key.ir], extra) };
        });
      }
      // Array methods without callbacks, on the array itself.
      if (name && ARRAY_READS.has(name) && (unknown || isArrayLikeType(checker.getTypeAtLocation(callee.expression)))) {
        return invoke(received => {
          // (Strings have these methods too, but `join` and `flat`.)
          const recvIr = unknown ? expectMethod(name === 'join' || name === 'flat' ? 'expectarray' : 'expectsequence', received, callee) : received;
          if (args.some(arg => ts.isSpreadElement(arg))) return spreadArrayRead(name, recvIr, args, locals);
          const omitted = dyn('undefined');
          // A number argument; an omitted one is `undefined`, and `undefined` passed is 0 (NaN).
          const position = arg => {
            if (!arg) return omitted;
            const value = lower(arg, locals);
            if (value.type === 'undefined') return { kind: 'nonfinite', value: 'nan' };
            if (value.type !== 'f64') fail(arg, `the index argument of ${name} must be a number`);
            return value.ir;
          };
          const most = { join: 1, indexOf: 2, lastIndexOf: 2, includes: 2, slice: 2, at: 1, flat: 1 }[name];
          if (most !== undefined && args.length > most) fail(node, `too many arguments for ${name}`);
          if (name === 'flat') {
            return { type: DYN, ir: dyn('flat', [recvIr, args[0] ? dynamicOf(args[0], locals).ir : omitted]) };
          }
          if (name === 'join') {
            let separator = omitted;
            if (args[0]) {
              const value = lower(args[0], locals);
              if (value.type === 'text') separator = value.ir;
              else if (value.type !== 'undefined') fail(args[0], 'the separator of join must be a string');
            }
            return { type: 'text', ir: dyn('join', [recvIr, separator]) };
          }
          if (name === 'indexOf' || name === 'lastIndexOf' || name === 'includes') {
            if (!args.length) fail(node, `${name} needs a value to search for`);
            const from = args[1] ? position(args[1]) : omitted;
            return { type: name === 'includes' ? 'bool' : 'f64', ir: dyn(name.toLowerCase(), [recvIr, dynamicOf(args[0], locals).ir, from]) };
          }
          if (name === 'slice') {
            // `undefined` arguments of slice are the defaults.
            const bound = arg => arg && lower(arg, locals).type === 'undefined' ? omitted : position(arg);
            return { type: DYN, ir: dyn('slice', [recvIr, bound(args[0]), bound(args[1])]) };
          }
          if (name === 'at') return { type: DYN, ir: dyn('at', [recvIr, args[0] ? position(args[0]) : { kind: 'nonfinite', value: 'nan' }]) };
          return { type: DYN, ir: dyn('concat', [recvIr, ...args.map(arg => dynamicOf(arg, locals).ir)]) };
        });
      }
      // A method of an array TypeScript proved (`Array.isArray`) taking a callback, or a
      // string or number method of an `any` value: the static call, on the value tested.
      if (snapshot(callee.expression) || checkedReceiver(callee.expression)) return undefined;
      // A function the program put there: read, then called with the arguments.
      const library = LIBRARY_METHODS.has(name);
      if (!name && isAny(callee.expression) && !node.questionDotToken && !callee.questionDotToken) {
        calls.set('', node);
        calls.set('[]', node);
        return invoke(recvIr => {
          const held = fresh('callee');
          const key = lower(callee.argumentExpression, locals);
          if (key.type !== 'text') fail(callee.argumentExpression, 'calling an element of a dynamically typed value needs a string key');
          return { type: DYN, ir: bindIr(held, dyn('method', [recvIr, key.ir]), calledWith(varIr(held), callee, args, locals)) };
        });
      }
      if (name && unknown && (!library || ctx.declaresMember(name))) {
        calls.set(name, node);
        return invoke(recvIr => {
          const held = fresh('callee');
          return { type: DYN, ir: bindIr(held, dyn(library || ctx.declaresMember(name) ? 'method' : 'get', [recvIr, textIr(name)], library ? {} : { name: 'own' }), calledWith(varIr(held), callee, args, locals)) };
        });
      }
      fail(node, 'calling this method of a dynamically typed value is unsupported (narrow it to a static type first)');
    }
    // `callback(error, result)` of an `any` value.
    if (isAny(callee) && dynamicIn(callee, locals) && !node.questionDotToken && !ts.isCallExpression(ctx.stripParens(callee))) {
      const value = lower(callee, locals);
      if (value.type !== DYN) return undefined;
      calls.set('', node);
      const held = fresh('callee');
      return { type: DYN, ir: bindIr(held, value.ir, calledWith(varIr(held), callee, args, locals)) };
    }
    return undefined;
  }
  // The names the program calls dynamic values by (`''`: the value itself), and where.
  const calls = new Map();
  // Methods of the values the library makes, which are no functions the program put there.
  const LIBRARY_METHODS = new Set([...Object.getOwnPropertyNames(Object.prototype), ...Object.getOwnPropertyNames(Function.prototype),
    ...[Array, String, Number, Map, Set, Date, RegExp, Promise, Uint8Array].flatMap(made => Object.getOwnPropertyNames(made.prototype))]);
  const calledWith = (value, callee, args, locals) => {
    const printed = calleeText(callee);
    return dyn('call', [value, gather([...args], locals).ir], printed === undefined ? {} : { name: printed });
  };

  // `array.sort(compare)`: the elements but holes and `undefined`, sorted, then the `undefined`s and
  // the holes, written back into the array.
  function sorted(receiver, node, locals) {
    const [compare] = node.arguments;
    if (node.arguments.length > 1 || compare && ts.isSpreadElement(compare)) fail(node, 'sort takes one comparator');
    const [array, items, length] = [fresh('array'), fresh('items'), fresh('length')];
    const type = ctx.arrayOf(DYN);
    const only = negate => {
      const element = fresh('el');
      const test = dyn('typeis', [varIr(element)], { name: 'undefined' });
      return { kind: 'arraycallback', op: 'filter', input: varIr(items),
        callback: { element, type: 'bool', body: [{ kind: 'return', value: negate ? { kind: 'unary', op: '!', value: test } : test }] } };
    };
    let callback;
    if (compare && !(ts.isIdentifier(compare) && compare.text === 'undefined')) callback = ctx.comparator(compare, locals, DYN);
    else {
      // Without one, by their strings.
      const [element, other] = [fresh('el'), fresh('other')];
      const less = (left, right) => ({ kind: 'binary', op: '<', left: dyn('text', [varIr(left)]), right: dyn('text', [varIr(right)]) });
      callback = { element, other, type: 'f64', body: [{ kind: 'return', value: condIr(less(element, other), numLit(-1), condIr(less(other, element), numLit(1), numLit(0))) }] };
    }
    const written = { kind: 'arrayconcat', type, parts: [{ kind: 'arraysort', input: only(true), callback }, only(false)] };
    return { type: DYN, ir: bindIr(array, receiver, bindIr(length, { kind: 'arraylength', input: dyn('snapshot', [varIr(array)]) },
      bindIr(items, dyn('present', [varIr(array)]), dyn('reorder', [varIr(array), written, varIr(length)])))) };
  }

  const isAny = node => Boolean(checker.getTypeAtLocation(node).flags & F.Any);
  // A receiver typed `any` of a method only arrays have that takes a callback.
  const anyArray = node => isAny(node) && snapshot(node);
  const expectMethod = (op, value, callee) => {
    const printed = calleeText(callee);
    return dyn(op, [value], { name: callee.name.text + (printed === undefined ? '' : '\n' + printed) });
  };
  const TEXT_METHODS = new Set(['charAt', 'charCodeAt', 'codePointAt', 'endsWith', 'startsWith', 'localeCompare', 'match',
    'matchAll', 'normalize', 'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll', 'search', 'split', 'substring', 'substr',
    'toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'trim', 'trimStart', 'trimEnd', 'isWellFormed',
    'toWellFormed']);
  const NUMBER_METHODS = new Set(['toFixed', 'toPrecision', 'toExponential']);
  // The receiver of a string or number method, typed `any`: how it is tested.
  function checkedReceiver(node) {
    const access = node.parent;
    const call = access?.parent;
    if (!access || !ts.isPropertyAccessExpression(access) || access.expression !== node || !call || !ts.isCallExpression(call)
        || call.expression !== access || call.questionDotToken || access.questionDotToken || !isAny(node)) return undefined;
    const name = access.name.text;
    if (TEXT_METHODS.has(name)) return { type: 'text', check: value => expectMethod('expecttext', value, access) };
    if (NUMBER_METHODS.has(name)) return { type: 'f64', check: value => expectMethod('expectnumber', value, access) };
    return undefined;
  }
  // The elements an array method taking a callback reads of the dynamic value `node` lowered to.
  function elements(value, node) {
    return dyn('snapshot', [isAny(node) ? expectMethod('expectarray', value, node.parent) : value]);
  }
  const ARRAY_CHANGES = new Set(['pop', 'shift', 'unshift', 'reverse', 'fill', 'copyWithin', 'splice']);
  // Array methods that read the array without changing it: without callbacks (run by the
  // runtime), and with callbacks (run by the static array lane over the array in place).
  const ARRAY_READS = new Set(['at', 'concat', 'flat', 'includes', 'indexOf', 'join', 'lastIndexOf', 'slice']);
  const READING_METHODS = new Set([...ARRAY_READS, 'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
    'flatMap', 'forEach', 'map', 'reduce', 'some']);
  // Whether `node` is the dynamic array receiver of an array method taking a callback, which
  // reads its elements in place (its length once, each element when its turn comes, as
  // JavaScript does, so a callback may change the array).
  function snapshot(node) {
    const access = node.parent;
    const call = access?.parent;
    if (!access || !ts.isPropertyAccessExpression(access) || access.expression !== node || ARRAY_READS.has(access.name.text)
        || !READING_METHODS.has(access.name.text) || !call || !ts.isCallExpression(call) || call.expression !== access
        || call.questionDotToken || access.questionDotToken
        || !checker.isArrayType(checker.getTypeAtLocation(node)) && !isAny(node)) return false;
    return true;
  }
  // An expression as V8's CallPrinter prints a callee in "x is not a function": names, `this`,
  // property reads (a string literal key as `.key`), element reads of names and numbers,
  // calls as `f(...)`; type assertions and parentheses vanish. Undefined for other forms.
  function calleeText(node) {
    node = ctx.stripParens(node);
    while (ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression?.(node) || ts.isParenthesizedExpression(node)) {
      node = node.expression;
    }
    if (ts.isIdentifier(node)) return node.text;
    if (node.kind === K.ThisKeyword) return 'this';
    const base = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node))
      && calleeText(node.expression);
    if (!base) return undefined;
    const dot = node.questionDotToken ? '?.' : '.';
    if (ts.isPropertyAccessExpression(node)) return ts.isPrivateIdentifier(node.name) ? undefined : base + dot + node.name.text;
    if (ts.isCallExpression(node)) return base + (node.questionDotToken ? '?.' : '') + '(...)';
    const key = ctx.stripParens(node.argumentExpression);
    const open = node.questionDotToken ? '?.[' : '[';
    if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) return base + dot + key.text;
    if (ts.isNumericLiteral(key)) return base + open + String(Number(key.text)) + ']';
    if (ts.isIdentifier(key)) return base + open + key.text + ']';
    return undefined;
  }

  // `value.constructor === Object` (`Array`, `String`, `Number`, `Boolean`).
  function constructorTest(node, locals) {
    const op = node.operatorToken.kind;
    if (op !== K.EqualsEqualsEqualsToken && op !== K.ExclamationEqualsEqualsToken) return undefined;
    for (const [read, other] of [[node.left, node.right], [node.right, node.left]]) {
      const access = ctx.stripParens(read);
      const name = ctx.stripParens(other);
      if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'constructor' || access.questionDotToken
          || !dynamicIn(access.expression, locals)) continue;
      if (!ts.isIdentifier(name) || !['Object', 'Array', 'String', 'Number', 'Boolean'].includes(name.text) || !ctx.builtin(name)) {
        fail(node, 'the constructor of a dynamically typed value can only be compared with Object, Array, String, Number or Boolean');
      }
      const receiver = lower(access.expression, locals);
      if (receiver.type !== DYN) return undefined;
      const ir = dyn('constructoris', [receiver.ir], { name: name.text });
      return { type: 'bool', ir: op === K.ExclamationEqualsEqualsToken ? { kind: 'unary', op: '!', value: ir } : ir };
    }
    return undefined;
  }

  const ARITHMETIC = new Map([[K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%'],
    [K.AsteriskAsteriskToken, '**']]);
  const RELATIONAL = new Map([[K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'],
    [K.GreaterThanEqualsToken, '>=']]);
  const arithmetic = (op, left, right) => op === '**' ? { kind: 'pow', left, right } : { kind: 'binary', op, left, right };
  // `left += right` and the like of a local, where the local or the value is dynamic.
  function compoundAssign(op, local, value, node) {
    const read = { kind: 'variable', name: local.name };
    if (local.type !== DYN && value.type !== DYN) return undefined;
    if (local.type !== DYN && local.type !== 'f64') return undefined;
    const held = local.type === DYN ? read : dyn('box', [read]);
    const given = value.type === DYN ? value.ir : box(value, node).ir;
    if (op === '+=') {
      const sum = { type: DYN, ir: dyn('add', [held, given]) };
      // (A number variable takes a number: anything else stops the program.)
      return local.type === DYN ? sum.ir : unbox(sum, 'f64', node).ir;
    }
    const result = arithmetic(op.slice(0, -1), dyn('numeric', [held]), dyn('numeric', [given]));
    return local.type === DYN ? dyn('box', [result]) : result;
  }

  // `left op right` where a side is dynamic.
  // Whether `a ?? b`, `a || b`, `a && b` or `c ? a : b` gives a dynamic value of one of its operands.
  const CHOICES = [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken];
  function choosesDynamic(node, locals) {
    const bare = ctx.stripParens(node);
    const arms = ts.isBinaryExpression(bare) && CHOICES.includes(bare.operatorToken.kind) ? [bare.left, bare.right]
      : ts.isConditionalExpression(bare) ? [bare.whenTrue, bare.whenFalse] : [];
    return anyLike(ctx.typeAt(bare)) && arms.some(arm => dynamicIn(arm, locals) || choosesDynamic(arm, locals));
  }

  function binary(node, locals) {
    const op = node.operatorToken.kind;
    const leftDynamic = dynamicIn(node.left, locals) || choosesDynamic(node.left, locals);
    const rightDynamic = dynamicIn(node.right, locals) || choosesDynamic(node.right, locals);
    if (op === K.InKeyword && rightDynamic) {
      const object = lower(node.right, locals);
      if (object.type !== DYN) return undefined;
      const key = lower(node.left, locals);
      if (key.type === 'f64') return { type: 'bool', ir: dyn('has', [object.ir, { kind: 'numbertext', value: key.ir }]) };
      if (!['text', 'symbol'].includes(key.type)) fail(node.left, 'the key of `in` must be a string, number or symbol');
      return { type: 'bool', ir: dyn('has', [object.ir, key.ir]) };
    }
    if (op === K.InstanceOfKeyword && leftDynamic) {
      const value = lower(node.left, locals);
      if (value.type !== DYN) return undefined;
      const right = ctx.stripParens(node.right);
      if (ts.isIdentifier(right) && right.text === 'Array' && ctx.builtin(right)) return { type: 'bool', ir: dyn('isarray', [value.ir]) };
      return ctx.hosts.instanceTest(node, value, locals);
    }
    const constructorIs = constructorTest(node, locals);
    if (constructorIs) return constructorIs;
    if (!leftDynamic && !rightDynamic) return undefined;
    const strict = op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken;
    const loose = op === K.EqualsEqualsToken || op === K.ExclamationEqualsToken;
    if (strict || loose) {
      const negate = op === K.ExclamationEqualsEqualsToken || op === K.ExclamationEqualsToken;
      const left = lower(node.left, locals);
      const right = lower(node.right, locals);
      if (left.type !== DYN && right.type !== DYN) return undefined;
      let ir;
      if (loose && (left.type === 'undefined' || right.type === 'undefined')) {
        // A nullish literal never triggers object coercion.
        ir = dyn('isnullish', [left.type === DYN ? left.ir : right.ir]);
      } else {
        for (const [side, sideNode] of [[left, node.left], [right, node.right]]) {
          // (An object a dynamic value holds as it is compares by identity.)
          const members = ctx.unionOf(side.type) ?? [ctx.definedOf(side.type) ?? ctx.nullishOf(side.type) ?? side.type];
          if (side.type !== DYN && side.type !== 'undefined' && side.type !== 'error' && !unboxable(side.type) && !ctx.boxedError({ type: side.type })
              && !members.every(member => PRIMITIVES.includes(member) || member === 'symbol' || COMPARED.includes(ctx.hosts.kindOf(member)) || /^(?:bytes$|typed<)/u.test(member))) {
            // (A record without identity: the program is lowered again with one.)
            ctx.wantIdentity(side.type, checker.getTypeAtLocation(sideNode));
            fail(sideNode, `comparing a dynamically typed value with ${side.type} is unsupported`);
          }
        }
        ir = dyn(loose ? 'looseequals' : 'equals', [box(left, node.left).ir, box(right, node.right).ir]);
      }
      return { type: 'bool', ir: negate ? { kind: 'unary', op: '!', value: ir } : ir };
    }
    if (op === K.PlusToken || ARITHMETIC.has(op) || RELATIONAL.has(op)) {
      const left = lower(node.left, locals);
      const right = lower(node.right, locals);
      if (left.type !== DYN && right.type !== DYN) return undefined;
      const both = () => [box(left, node.left).ir, box(right, node.right).ir];
      if (op === K.PlusToken) return { type: DYN, ir: dyn('add', both()) };
      if (RELATIONAL.has(op)) return { type: 'bool', ir: dyn('compare', both(), { name: RELATIONAL.get(op) }) };
      const [a, b] = both().map(side => dyn('numeric', [side]));
      return { type: 'f64', ir: arithmetic(ARITHMETIC.get(op), a, b) };
    }
    const choice = { [K.QuestionQuestionToken]: 'coalesce', [K.BarBarToken]: 'or', [K.AmpersandAmpersandToken]: 'and' }[op];
    if (choice) {
      const left = lower(node.left, locals);
      // `data.tags ?? []`: the fallback literal is a dynamic value too.
      const fallback = ctx.stripParens(node.right);
      const literal = left.type === DYN && (ts.isArrayLiteralExpression(fallback) || ts.isObjectLiteralExpression(fallback));
      const right = literal ? dataReason(fallback, locals) : lower(node.right, locals);
      if (left.type !== DYN && right.type !== DYN) return undefined;
      return { type: DYN, ir: dyn(choice, [box(left, node.left).ir, box(right, node.right).ir]) };
    }
    return undefined;
  }

  // Lowers an expression that involves a dynamic value, or returns undefined.
  function expression(node, locals) {
    // `value as unknown as T` of a static value: JavaScript keeps the value as it is, so it can
    // only be read as the type it already has.
    if (ts.isAsExpression(node) && !isDynamic(checker.getTypeAtLocation(node))) {
      const inner = ctx.stripParens(node.expression);
      if (ts.isAsExpression(inner) && isDynamic(checker.getTypeAtLocation(inner)) && !isDynamicNode(inner.expression)) {
        if (ctx.valueType(checker.getTypeAtLocation(inner.expression)) !== ctx.valueType(checker.getTypeAtLocation(node))) {
          fail(node, 'a cast through unknown to another type is unsupported: JavaScript would keep the '
            + checker.typeToString(checker.getTypeAtLocation(inner.expression)) + ' value');
        }
        // Back to the type it has: the value as it is, never a dynamic value in between.
        return lower(inner.expression, locals);
      }
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && dynamicIn(node.expression, locals)) {
      return withReceiver(node, locals, receiver => {
        const key = keyOf(node, locals);
        return { type: DYN, ir: dyn(key.op, [receiver, key.ir], node.questionDotToken ? { null: true } : {}) };
      });
    }
    if (ts.isCallExpression(node)) return call(node, locals);
    if (ts.isDeleteExpression(node)) return deleteExpr(node, locals);
    if (ts.isPrefixUnaryExpression(node) && (node.operator === K.MinusToken || node.operator === K.PlusToken)
        && dynamicIn(node.operand, locals)) {
      const value = lower(node.operand, locals);
      if (value.type !== DYN) return undefined;
      const number = dyn('numeric', [value.ir]);
      return { type: 'f64', ir: node.operator === K.PlusToken ? number : { kind: 'unary', op: '-', value: number } };
    }
    if (ts.isTypeOfExpression(node) && dynamicIn(node.expression, locals)) {
      const value = lower(node.expression, locals);
      return value.type === DYN ? { type: 'text', ir: dyn('typeof', [value.ir]) } : undefined;
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
      return incrementExpr(node, locals);
    }
    if (ts.isBinaryExpression(node)) {
      if (ts.isAssignmentOperator(node.operatorToken.kind)) return assignExpr(node, locals);
      return binary(node, locals);
    }
    if ((ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)) && dynamicLiteral(node)) {
      return ts.isObjectLiteralExpression(node) ? objectLiteral(node, locals) : arrayLiteral(node, locals);
    }
    return undefined;
  }

  // Whether an object or array literal makes a dynamic value: one expected where a dynamic value
  // is, or (with no type expected, as inside a literal typed `unknown`) a property or element of
  // a dynamic literal.
  function dynamicLiteral(node) {
    // `Object.keys({ a: 1 })` lists the literal's own fields: it needs no dynamic value.
    const call = node.parent;
    if (ts.isObjectLiteralExpression(node) && ts.isCallExpression(call) && call.arguments[0] === node
        && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'keys'
        && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === 'Object') return false;
    const contextual = checker.getContextualType(node);
    if (contextual && contextual.flags & F.Any) return writtenAny(node);
    const expected = contextual ? ctx.valueType(contextual) : ctx.valueType(checker.getTypeAtLocation(node));
    if (expected === DYN) return true;
    if (contextual) return false;
    // (`{ ...options }` of an `any` value.)
    if (ts.isObjectLiteralExpression(node) && checker.getTypeAtLocation(node).flags & F.Any) return true;
    let parent = node.parent;
    while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (parent && ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)) return dynamicLiteral(parent.parent);
    if (parent && ts.isArrayLiteralExpression(parent)) return dynamicLiteral(parent);
    return false;
  }

  // Whether the `any` a literal meets is one the program wrote, so that the literal is a dynamic
  // value. An `any` parameter of an ambient function (`JSON.stringify`, `console.table`, the one
  // src/node-util.mjs declares for `util.inspect`) takes a value of any compiled type, and a
  // function without a return type returns the type of its literal: there the literal keeps its
  // own type, as do those inside it.
  function writtenAny(node) {
    let outer = node;
    let host = node.parent;
    while (ts.isParenthesizedExpression(host) || ts.isPropertyAssignment(host) || ts.isObjectLiteralExpression(host)
        || ts.isArrayLiteralExpression(host) || ts.isConditionalExpression(host) && host.condition !== outer) {
      outer = host;
      host = host.parent;
    }
    if ((ts.isCallExpression(host) || ts.isNewExpression(host)) && host.arguments?.includes(outer)) {
      // A call of an `any` value has no declaration; its arguments are dynamic.
      if (checker.getTypeAtLocation(host.expression).flags & F.Any) return true;
      const declaration = checker.getResolvedSignature(host)?.declaration;
      // What `rows.reduce((groups: any, row) => …, {})` starts with is the callback's `any`.
      if (ts.isPropertyAccessExpression(host.expression) && /^reduce(?:Right)?$/u.test(host.expression.name.text)
          && host.arguments[1] === outer && checker.getTypeAtLocation(host).flags & F.Any) return true;
      return Boolean(declaration) && !(declaration.flags & ts.NodeFlags.Ambient);
    }
    if (ts.isArrowFunction(host) && host.body === outer) return Boolean(host.type);
    if (ts.isReturnStatement(host)) return Boolean(ts.findAncestor(host, ts.isFunctionLike)?.type);
    return true;
  }

  // `typeof value === 'word'` of a dynamic value.
  function typeofTest(value, word, equal) {
    const ir = dyn('typeis', [value.ir], { name: word });
    return { type: 'bool', ir: equal ? ir : { kind: 'unary', op: '!', value: ir } };
  }

  // A write of an Error's own `name`, `message`, `stack`, `cause` or `errors` (`e.message = 'y'`):
  // the compiled Error keeps them as values of its own, which every copy of it holds, so the
  // write could not reach the other references JavaScript shares the object with.
  const ERROR_OWN = new Set(['name', 'message', 'stack', 'cause', 'errors']);
  function errorOwnWrite(target) {
    const key = ts.isPropertyAccessExpression(target) ? target.name.text
      : ts.isStringLiteralLike(ctx.stripParens(target.argumentExpression)) ? ctx.stripParens(target.argumentExpression).text : undefined;
    if (!ERROR_OWN.has(key) || ctx.valueType(checker.getTypeAtLocation(target.expression)) !== 'error') return;
    fail(target, `writing an Error's ${key} is unsupported (the compiled Error holds its ${key} as a value, so other references to it would not see the change); make a new Error`);
  }

  // Helper to evaluate receiver and (for element access) key once for an assignment/update.
  function withTarget(target, locals, build) {
    errorOwnWrite(target);
    const receiver = lower(target.expression, locals);
    if (receiver.type !== DYN) return undefined;
    const key = keyOf(target, locals);
    const setOp = key.op === 'get' ? 'set' : 'setat';
    const recvName = fresh('recv');
    if (ts.isPropertyAccessExpression(target)) {
      const inner = build(varIr(recvName), key.ir, key.op, setOp);
      return { type: inner.type, ir: bindIr(recvName, receiver.ir, inner.ir) };
    }
    const keyName = fresh('key');
    const inner = build(varIr(recvName), varIr(keyName), key.op, setOp);
    return { type: inner.type, ir: bindIr(recvName, receiver.ir, bindIr(keyName, key.ir, inner.ir)) };
  }

  // `value.key op= rhs` / `value[key] op= rhs` (including simple `=`, compound arithmetic/bitwise,
  // `+=`, and short-circuiting `&&=`, `||=`, `??=`).
  function assignExpr(node, locals) {
    const target = ctx.stripParens(node.left);
    if (!(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) || !dynamicIn(target.expression, locals)) {
      return undefined;
    }
    if (target.questionDotToken || target.flags & ts.NodeFlags.OptionalChain) fail(target, 'an optional chain cannot be assigned');
    const op = node.operatorToken.kind;
    // An assignment made as a statement gives a value nothing reads.
    const result = name => ts.isExpressionStatement(node.parent) ? dyn('undefined') : varIr(name);
    if (op === K.EqualsToken) {
      return withTarget(target, locals, (recvRef, keyRef, _getOp, setOp) => {
        const nextName = fresh('val');
        return {
          type: DYN,
          ir: bindIr(nextName, dynamicOf(node.right, locals).ir, result(nextName), [dyn(setOp, [recvRef, keyRef, varIr(nextName)])]),
        };
      });
    }
    return withTarget(target, locals, (recvRef, keyRef, getOp, setOp) => {
      const curName = fresh('cur');
      const curRead = dyn(getOp, [recvRef, keyRef]);
      // Short-circuiting logical assignments: only evaluate RHS and write when condition holds.
      if (op === K.AmpersandAmpersandEqualsToken || op === K.BarBarEqualsToken || op === K.QuestionQuestionEqualsToken) {
        const test = op === K.QuestionQuestionEqualsToken ? dyn('isnullish', [varIr(curName)])
          : op === K.AmpersandAmpersandEqualsToken ? dyn('truthy', [varIr(curName)])
          : { kind: 'unary', op: '!', value: dyn('truthy', [varIr(curName)]) };
        const nextName = fresh('val');
        const writeBranch = bindIr(nextName, dynamicOf(node.right, locals).ir, varIr(nextName),
          [dyn(setOp, [recvRef, keyRef, varIr(nextName)])]);
        return { type: DYN, ir: bindIr(curName, curRead, condIr(test, writeBranch, varIr(curName))) };
      }
      const rhs = lower(node.right, locals);
      const nextName = fresh('val');
      if (op === K.PlusEqualsToken) {
        const rhsName = fresh('rhs');
        let rhsBindIr;
        let computedIr;
        if (rhs.type === 'text') {
          rhsBindIr = rhs.ir;
          computedIr = dyn('box', [{ kind: 'textconcat', left: dyn('text', [varIr(curName)]), right: varIr(rhsName) }]);
        } else if (rhs.type === 'f64') {
          rhsBindIr = rhs.ir;
          computedIr = condIr(isStringLikeIr(curName),
            dyn('box', [{ kind: 'textconcat', left: dyn('text', [varIr(curName)]), right: { kind: 'numbertext', value: varIr(rhsName) } }]),
            dyn('box', [{ kind: 'binary', op: '+', left: dyn('number', [varIr(curName)]), right: varIr(rhsName) }]));
        } else {
          rhsBindIr = box(rhs, node.right).ir;
          const eitherString = { kind: 'binary', op: '||', left: isStringLikeIr(curName), right: isStringLikeIr(rhsName) };
          computedIr = condIr(eitherString,
            dyn('box', [{ kind: 'textconcat', left: dyn('text', [varIr(curName)]), right: dyn('text', [varIr(rhsName)]) }]),
            dyn('box', [{ kind: 'binary', op: '+', left: dyn('number', [varIr(curName)]), right: dyn('number', [varIr(rhsName)]) }]));
        }
        return {
          type: DYN,
          ir: bindIr(curName, curRead, bindIr(rhsName, rhsBindIr,
            bindIr(nextName, computedIr, result(nextName), [dyn(setOp, [recvRef, keyRef, varIr(nextName)])]))),
        };
      }
      const binOp = NUMERIC_COMPOUND_OPS.get(op);
      if (!binOp && op !== K.AsteriskAsteriskEqualsToken) {
        fail(node, 'compound assignment to a property of a dynamically typed value is unsupported');
      }
      const rhsName = fresh('rhs');
      const rhsIsNum = rhs.type === 'f64';
      const rhsBindIr = rhsIsNum ? rhs.ir : box(rhs, node.right).ir;
      const leftNum = dyn('number', [varIr(curName)]);
      const rightNum = rhsIsNum ? varIr(rhsName) : dyn('number', [varIr(rhsName)]);
      const numericIr = op === K.AsteriskAsteriskEqualsToken
        ? { kind: 'pow', left: leftNum, right: rightNum }
        : { kind: 'binary', op: binOp, left: leftNum, right: rightNum };
      return {
        type: DYN,
        ir: bindIr(curName, curRead, bindIr(rhsName, rhsBindIr,
          bindIr(nextName, dyn('box', [numericIr]), result(nextName), [dyn(setOp, [recvRef, keyRef, varIr(nextName)])]))),
      };
    });
  }

  // `++value.key`, `--value.key`, `value.key++`, `value.key--` (and element access).
  function incrementExpr(node, locals) {
    const target = ctx.stripParens(node.operand);
    if (!(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) || !dynamicIn(target.expression, locals)) {
      return undefined;
    }
    if (target.questionDotToken || target.flags & ts.NodeFlags.OptionalChain) fail(target, 'an optional chain cannot be assigned');
    const prefix = ts.isPrefixUnaryExpression(node);
    const op = node.operator === K.PlusPlusToken ? '+' : '-';
    return withTarget(target, locals, (recvRef, keyRef, getOp, setOp) => {
      const oldName = fresh('old');
      const newName = fresh('new');
      return {
        type: 'f64',
        ir: bindIr(oldName, dyn('number', [dyn(getOp, [recvRef, keyRef])]),
          bindIr(newName, { kind: 'binary', op, left: varIr(oldName), right: numLit(1) },
            prefix ? varIr(newName) : varIr(oldName),
            [dyn(setOp, [recvRef, keyRef, dyn('box', [varIr(newName)])])])),
      };
    });
  }

  // Statements that change a dynamic value: `value.key = item`, `value[key] op= item`, `value.key++`.
  function update(node, locals) {
    // Handle mutations before the static array statement paths (especially reverse).
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && (ARRAY_CHANGES.has(node.expression.name.text) || node.expression.name.text === 'push' || node.expression.name.text === 'sort')
        && dynamicIn(node.expression.expression, locals)) {
      const mutation = call(node, locals);
      if (mutation) return [{ kind: 'expr', value: mutation.ir }];
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
      const inc = incrementExpr(node, locals);
      return inc ? [{ kind: 'expr', value: inc.ir }] : undefined;
    }
    if (!ts.isBinaryExpression(node) || !ts.isAssignmentOperator(node.operatorToken.kind)) return undefined;
    if (node.operatorToken.kind === K.EqualsToken) {
      const target = ctx.stripParens(node.left);
      if (!(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) || !dynamicIn(target.expression, locals)) {
        return undefined;
      }
      if (target.questionDotToken || target.flags & ts.NodeFlags.OptionalChain) fail(target, 'an optional chain cannot be assigned');
      errorOwnWrite(target);
      const receiver = lower(target.expression, locals);
      if (receiver.type !== DYN) return undefined;
      const key = keyOf(target, locals);
      const value = dynamicOf(node.right, locals);
      return [{ kind: 'expr', value: dyn(key.op === 'get' ? 'set' : 'setat', [receiver.ir, key.ir, value.ir]) }];
    }
    const assigned = assignExpr(node, locals);
    return assigned ? [{ kind: 'expr', value: assigned.ir }] : undefined;
  }

  // `delete value[key]` / `delete value.key` / `delete value?.[key]` / `delete value?.key`.
  function deleteExpr(node, locals) {
    const target = ctx.stripParens(node.expression);
    if (!(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) || !dynamicIn(target.expression, locals)) {
      return undefined;
    }
    return withReceiver(target, locals, receiver => guard(receiver, target.questionDotToken, undefined, ir => {
      const key = keyOf(target, locals);
      const keyIr = key.op === 'get' ? key.ir : { kind: 'numbertext', value: key.ir };
      return { type: 'bool', ir: dyn('delete', [ir, keyIr]) };
    }, true), true);
  }

  // `delete value[key]` / `delete value.key` as a statement.
  function deletion(node, locals) {
    const expr = deleteExpr(node, locals);
    return expr ? [{ kind: 'expr', value: expr.ir }] : undefined;
  }

  // `for (const item of value)` over a dynamic array: the length is read again before every
  // step, so items pushed by the body are visited, as in JavaScript.
  // `counted`: the name each step's index is bound to (`array.entries()`).
  function forOf(input, binding, body, counter, counted) {
    const variable = name => ({ kind: 'variable', name });
    // `[key, value]` destructuring: the elements of each item, by index.
    const unpacked = (binding.parts ?? []).map((part, index) => part && { kind: 'let', name: part.name, type: DYN,
      mutable: binding.mutable, value: dyn('getat', [variable(binding.name), { kind: 'literal', type: 'f64', value: String(index) }]) })
      .filter(Boolean);
    return [{ kind: 'for',
      init: [{ kind: 'let', name: counter.array, type: DYN, mutable: false, value: input.ir },
        { kind: 'let', name: counter.index, type: 'f64', mutable: true, value: { kind: 'literal', type: 'f64', value: '0' } }],
      update: [],
      body: [
        { kind: 'if', test: dyn('done', [variable(counter.array), variable(counter.index)]), yes: [{ kind: 'break' }] },
        { kind: 'let', name: binding.name, type: DYN, mutable: binding.mutable,
          value: dyn('item', [variable(counter.array), variable(counter.index)]) },
        ...counted ? [{ kind: 'let', name: counted, type: 'f64', mutable: false, value: variable(counter.index) }] : [],
        { kind: 'assign', name: counter.index, op: '+=', value: { kind: 'literal', type: 'f64', value: '1' } },
        ...unpacked,
        ...body,
      ] }];
  }

  // The statements of `const { a, b: { c }, d = 1, ...rest } = value` (and of parameters, callback
  // parameters and loop variables so written) for a dynamic value: each name reads its property,
  // in order. `source`: the expression V8 names in its TypeError when the value is `undefined` or
  // `null` ('' for an argument). A pattern inside a pattern reads as a property read does.
  function objectPattern(pattern, value, source, locals, { bind, hold }) {
    const [first] = pattern.elements;
    if (!first) fail(pattern, 'an empty pattern of a dynamically typed value is unsupported');
    const keyName = item => {
      const key = item.propertyName ?? item.name;
      return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : ts.isNumericLiteral(key) ? String(Number(key.text)) : undefined;
    };
    const plain = !first.dotDotDotToken && !first.initializer && ts.isIdentifier(first.name) && keyName(first) !== undefined;
    if (!plain && source !== undefined && (first.dotDotDotToken || keyName(first) === undefined)) {
      fail(first, 'the first element of a pattern of a dynamically typed value must name a property');
    }
    const { statements, ir } = hold(plain && source !== undefined ? dyn('destructure', [value.ir], { name: keyName(first)
      + (source === null ? '' : '\n' + source) }) : value.ir, value.ir.kind === 'variable' && !(plain && source !== undefined));
    const taken = [];
    for (const item of pattern.elements) {
      if (item.dotDotDotToken) {
        // The other properties, in a new object.
        const copy = hold(dyn('object', [dyn('spread', [ir])]), false);
        statements.push(...copy.statements, ...taken.map(key => ({ kind: 'expr', value: dyn('delete', [copy.ir, key]) })),
          ...bind(item.name, { type: DYN, ir: copy.ir }));
        continue;
      }
      const name = keyName(item);
      if (name === undefined) fail(item, 'a computed key in a pattern of a dynamically typed value is unsupported');
      taken.push(textIr(name));
      const read = dyn('get', [ir, textIr(name)]);
      statements.push(...bind(item.name, patternDefault(item, read, locals)));
    }
    return statements;
  }
  // A property or element with a default, which applies when it is `undefined`.
  function patternDefault(item, read, locals) {
    if (!item.initializer) return { type: DYN, ir: read };
    const name = fresh('part');
    const fallback = ctx.stripParens(item.initializer);
    const given = ts.isArrayLiteralExpression(fallback) || ts.isObjectLiteralExpression(fallback) ? dataReason(fallback, locals) : lower(fallback, locals);
    return { type: DYN, ir: bindIr(name, read, condIr(dyn('typeis', [varIr(name)], { name: 'undefined' }), box(given, item.initializer).ir, varIr(name))) };
  }
  // `const [a, , b = 1, ...rest] = value`.
  function arrayPattern(pattern, value, source, locals, { bind, hold }) {
    const items = hold(dyn('elements', [value.ir], source ? { name: source } : {}), false, ctx.arrayOf(DYN));
    const statements = items.statements;
    pattern.elements.forEach((item, position) => {
      if (ts.isOmittedExpression(item)) return;
      if (item.dotDotDotToken) {
        statements.push(...bind(item.name, { type: DYN,
          ir: dyn('box', [{ kind: 'arrayslice', input: items.ir, start: numLit(position) }]) }));
        return;
      }
      const read = dyn('fromoptional', [{ kind: 'arrayat', input: items.ir, index: numLit(position) }]);
      statements.push(...bind(item.name, patternDefault(item, read, locals)));
    });
    return statements;
  }
  // How V8 names what a pattern takes apart: the text of a name, property reads or a call; null
  // where that is not modelled.
  const patternSource = node => calleeText(node) ?? null;

  // `Object.is(a, b)` of dynamic values.
  function sameValue(left, right) {
    const [a, b] = [fresh('is'), fresh('is')];
    const number = name => dyn('typeis', [varIr(name)], { name: 'number' });
    const read = name => dyn('unbox', [varIr(name)], { type: 'f64' });
    return bindIr(a, left, bindIr(b, right, condIr({ kind: 'binary', op: '&&', left: number(a), right: number(b) },
      { kind: 'samevalue', left: read(a), right: read(b) }, dyn('equals', [varIr(a), varIr(b)]))));
  }

  return { calls, gather, objectPattern, arrayPattern, patternSource, sameValue, boxable, boxedPrimitive, viewable: target => target !== DYN && !unboxable(target) && !/^fn</u.test(target), snapshot, anyArray, compoundAssign, checkedReceiver, elements, isDynamic, isDynamicNode, mark: symbol => marked.add(symbol), markMissing: symbol => missing.add(symbol), box, unbox, narrow, unboxable, expression, typeofTest, update, deletion, forOf,
    dataReason, calleeText,
    fromOptional: ir => dyn('fromoptional', [ir]), truthy: value => ({ type: 'bool', ir: dyn('truthy', [value.ir]) }),
    text: (value, string) => dyn('text', [value.ir], string ? { name: 'String' } : {}), parse: (text, reviver) => ({ type: DYN, ir: dyn('parse', reviver ? [text.ir, reviver] : [text.ir]) }) };
}
