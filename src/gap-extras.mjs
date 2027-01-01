// What the lowering does for the arrays src/gap-arrays.mjs lets have gaps.
//
// Their element type is written `T | __TsrGap`, where `__TsrGap` is `void`: the lowering reads
// `void` in a union as `undefined`, and output tells a gap from a stored `undefined` by it. What
// such an array holds beside its elements (plain properties, which of its `undefined` elements are
// stored) is kept by native/src/gap_extras.rs, found by the array's identity and reached through
// the functions declared here, which the helpers of src/gap-helpers.mjs call.
import ts from 'typescript';

const V = 'T | __TsrGap';
// Each function: its operation (`WeakOp` of native/src/ir.rs), its declaration and its result.
const OPERATIONS = {
  __tsrGapPut: ['gapput', `(a: readonly (${V})[], key: number, v: ${V}): void`, 'void'],
  __tsrGapRead: ['gapread', `(a: readonly (${V})[], key: number): T | undefined`],
  __tsrGapDrop: ['gapdrop', `(a: readonly (${V})[], key: number): void`, 'void'],
  __tsrGapKeys: ['gapkeys', `(a: readonly (${V})[]): number[]`, 'array<f64>'],
  __tsrGapMark: ['gapmark', `(a: readonly (${V})[], at: number): void`, 'void'],
  __tsrGapUnmark: ['gapunmark', `(a: readonly (${V})[], at: number): void`, 'void'],
  __tsrGapMarked: ['gapmarked', `(a: readonly (${V})[], at: number): boolean`, 'bool'],
  __tsrGapMarks: ['gapmarks', `(a: readonly (${V})[]): number[]`, 'array<f64>'],
};
export const isGapOperation = name => Object.hasOwn(OPERATIONS, name);
export const GAP_OPERATIONS = Object.keys(OPERATIONS);
export const declareGapOperation = name => `declare function ${name}<T>${OPERATIONS[name][1]};`;

// Whether a function is a helper that changes no array but the new one it gives.
export const readsGaps = declaration => ts.isFunctionDeclaration(declaration)
  && /^__tsr(Get|Dense|Keys|Values|Entries|Has|Concat|Reversed|With|Widen|Optional|Stored|Slice)[0-9G]/u.test(declaration.name?.text ?? '');

export function createGapExtras(ctx) {
  const { fail, failShared, expression, coerce, owned } = ctx;
  const found = new Map();
  const written = text => {
    if (!found.has(text)) found.set(text, ctx.sourceFiles().some(file => file.text.includes(text)));
    return found.get(text);
  };

  // Whether the elements an array type gives by index may be gaps.
  function holdsGaps(type) {
    if (!written('type __TsrGap = void;')) return false;
    const element = type.checker?.getIndexTypeOfType(type, ts.IndexKind.Number);
    return Boolean(element?.isUnion() && element.types.some(part => part.flags & ts.TypeFlags.Void));
  }
  // Whether arrays that may have gaps may hold more than their elements.
  const keepsExtras = () => written('declare function __tsrGap');

  // Whether `node` is such an array given to the console or `structuredClone`, which show or copy
  // what it holds beside them.
  function shown(node) {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const call = node.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(node)) return false;
    const callee = call.expression;
    return (ts.isIdentifier(callee) ? callee.text === 'structuredClone' : ts.isPropertyAccessExpression(callee)
      && ts.isIdentifier(callee.expression) && callee.expression.text === 'console') && holdsGaps(ctx.checker.getTypeAtLocation(node));
  }

  // A call of one of the functions above, or undefined for any other call.
  function lower(node, locals) {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !isGapOperation(node.expression.text)) return undefined;
    const [op, , result] = OPERATIONS[node.expression.text];
    const [target, ...rest] = node.arguments;
    const array = expression(target, locals);
    const held = ctx.sharedCollectionOf(array.type);
    if (!held) {
      if (!ctx.elementOf(array.type)) fail(target, `an array that may have gaps is held as ${array.type}`);
      failShared(target, array.type, 'the plain properties and stored undefined elements of an array are kept by its identity');
    }
    const element = ctx.elementOf(held.items.type);
    const args = rest.map((arg, i) => i === 0 ? coerce(expression(arg, locals), 'f64', arg) : coerce(owned(expression(arg, locals), arg), element, arg));
    return { type: result ?? element, ir: { kind: 'weakcall', op, args: [array.ir, ...args] } };
  }
  return { holdsGaps, keepsExtras, shown, lower };
}
