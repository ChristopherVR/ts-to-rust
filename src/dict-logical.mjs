// `dict[key] ??= value` (`||=`, `&&=`) on a string-keyed dictionary held by a local, module state
// or a field: the key runs once, the entry is read, and the value runs and is stored only when
// the assignment assigns. A memo of promises (`cache[id] ??= load(id)`) is the common case.
//
// The statements run before the statement that uses the value, which then reads the entry (see
// `settleLogical` in src/transpile.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;

export function createDictLogical(ctx) {
  const { checker, fail, stripParens, q, isPure, dictOf, expression, coerce, owned } = ctx;
  let count = 0;

  // The element or property access the assignment writes, past `!`.
  function entryOf(node) {
    let left = stripParens(node);
    while (ts.isNonNullExpression(left)) left = stripParens(left.expression);
    return (ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) && !q(left) ? left : undefined;
  }

  // The dictionary an access writes to: how to store an entry in it. Undefined for anything
  // other than a plain dictionary (which other lowerings handle).
  function store(receiver, locals) {
    const node = stripParens(receiver);
    if (ts.isIdentifier(node)) {
      const local = locals.get(checker.getSymbolAtLocation(node));
      if (local) {
        if (!dictOf(local.type) || local.cell) return undefined;
        if (local.parameter && !local.changes) fail(node, 'dictionary parameters are borrowed read-only; copy into a local first');
        return { type: dictOf(local.type), write: (key, value) => ({ kind: 'dictset', name: local.name, key, value }) };
      }
      const state = ctx.stateBinding(node);
      if (!state || !dictOf(state.type)) return undefined;
      return { type: dictOf(state.type), write: (key, value) => ({ kind: 'expr',
        value: { kind: 'mutate', target: { kind: 'static', name: state.irName }, op: 'dictset', args: [key, value] } }) };
    }
    if (!ts.isPropertyAccessExpression(node) || q(node) || node.expression.kind !== K.ThisKeyword && !isPure(node.expression)) return undefined;
    const member = ctx.memberAt(node);
    if (!member || !['field', 'static'].includes(member.kind) || !dictOf(member.type)) return undefined;
    const initializing = ctx.ctorFieldLocal(node.expression, member);
    return { type: dictOf(member.type), write: (key, value) => initializing
      ? { kind: 'dictset', name: initializing, key, value }
      : { kind: 'expr', value: { kind: 'mutate', target: ctx.fieldTarget(node, member, locals), op: 'dictset', args: [key, value] } } };
  }

  // The statements of `d[key] op= right`, or undefined when `d` is not a plain dictionary.
  function statements(node, locals) {
    const access = entryOf(node.left);
    if (!access) return undefined;
    const target = store(access.expression, locals);
    if (!target) return undefined;
    const result = [];
    let key;
    if (ts.isPropertyAccessExpression(access)) {
      const name = access.name.text;
      key = { type: 'text', ir: { kind: 'textliteral', units: Array.from({ length: name.length }, (_, i) => name.charCodeAt(i)) } };
    } else {
      const argument = access.argumentExpression;
      key = expression(argument, locals);
      if (key.type !== 'text' && key.type !== 'f64') fail(argument, 'dictionary keys must be strings or numbers');
      if (!isPure(argument)) {
        // The key runs once: the read and the write use its value.
        const name = '__tsr_dict_key' + count++;
        locals.set(Symbol(name), { name, type: key.type, mutable: false });
        result.push({ kind: 'let', name, type: key.type, mutable: false, value: key.ir });
        key = { type: key.type, ir: { kind: 'variable', name } };
        // (The read of the value, after these statements, uses it too.)
        ctx.chainValues.set(argument, key);
      }
    }
    let read = expression(access, locals);
    // A missing key reads as `undefined`, whatever the checker narrowed the entry to.
    if (read.ir?.kind === 'unwrap') read = { type: ctx.optionalOf(read.type), ir: read.ir.value };
    const test = ctx.logicalCondition(node.operatorToken.kind, read, access);
    if (ctx.constantOf(test) === false) return result;
    const text = key.type === 'f64' ? { kind: 'numbertext', value: key.ir } : key.ir;
    const assign = [target.write(text, coerce(owned(expression(node.right, locals), node.right), target.type, node.right))];
    return ctx.constantOf(test) === true ? [...result, ...assign] : [...result, { kind: 'if', test, yes: assign }];
  }

  // The value of a settled `d[key] op= right`: the entry, as the assignment's type.
  function value(node, locals) {
    const access = entryOf(node.left);
    let read = expression(access, locals);
    if (read.ir?.kind === 'unwrap') read = { type: ctx.optionalOf(read.type), ir: read.ir.value };
    const result = ctx.valueType(checker.getTypeAtLocation(node));
    // `&&=` keeps a missing entry's `undefined`, whatever the checker says.
    if (result === read.type || node.operatorToken.kind === K.AmpersandAmpersandEqualsToken) return read;
    if (ctx.definedOf(read.type) === result) return { type: result, ir: { kind: 'unwrap', value: read.ir } };
    return fail(node, 'this logical assignment used as a value is unsupported; assign in a statement first');
  }

  const logical = node => ts.isBinaryExpression(node) && [K.QuestionQuestionEqualsToken, K.BarBarEqualsToken,
    K.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind);

  // Whether `node` is a logical assignment of a plain dictionary's entry.
  function handles(node, locals) {
    const access = logical(node) && entryOf(node.left);
    return Boolean(access && store(access.expression, locals));
  }

  return { statements, value, handles };
}
