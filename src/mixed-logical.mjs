// `||`, `&&` and `??` whose operands have different kinds (`count || 'none'`, `name || 0`,
// `ok && total`, `n ?? 'unset'`). TypeScript types the result as a union of the operands, which
// compiled code holds as a union value: the left operand is evaluated once, its truthiness (or
// emptiness, for `??`) chooses the operand, and only the chosen one is converted to the union.
import ts from 'typescript';

const K = ts.SyntaxKind;

export function createMixedLogical({ valueType, checker, definedOf, nullishOf, unionAt, coerce, falsyValue,
  condition, expression, chainValues, stripParens, nextName }) {
  // The union the checker types `node` with, when it has one the compiler holds.
  function resultUnion(node) {
    const type = valueType(checker.getTypeAtLocation(node));
    return type && unionAt(type) && !nullishOf(type) ? type : undefined;
  }

  function lower(node, left, right, locals) {
    const operator = node.operatorToken.kind;
    const type = resultUnion(node);
    if (!type || nullishOf(left.type)) return undefined;
    // A name is read again for the chosen branch; any other operand is evaluated into a local.
    const bare = stripParens(node.left);
    const named = ts.isIdentifier(bare);
    const name = '__tsr_mixed' + nextName();
    const held = named ? left : { type: left.type, ir: { kind: 'variable', name } };
    const bind = then => ({ type, ir: named ? then : { kind: 'bind', name, value: left.ir, then } });
    const defined = () => definedOf(held.type)
      ? { type: definedOf(held.type), ir: { kind: 'unwrap', value: held.ir } } : held;
    if (operator === K.QuestionQuestionToken) {
      if (!definedOf(left.type)) return undefined;
      return bind({ kind: 'conditional', test: { kind: 'isundefined', value: held.ir, negate: false },
        yes: coerce(right, type, node.right), no: coerce(defined(), type, node.left) });
    }
    // The truthiness of the operand's value, whatever expression produced it.
    if (!named) chainValues.set(node.left, held);
    let test;
    try { test = condition(node.left, locals).ir; }
    finally { if (!named) chainValues.delete(node.left); }
    const other = coerce(right, type, node.right);
    if (operator === K.BarBarToken) {
      return bind({ kind: 'conditional', test, yes: coerce(defined(), type, node.left), no: other });
    }
    return bind({ kind: 'conditional', test, yes: other, no: falsyValue(held, type, node.left) });
  }

  return { lower };
}
