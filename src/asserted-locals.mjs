// A constant made by a non-null assertion where a `catch` could see that the assertion is wrong:
//
//   try {                                            try {
//     const source = (right ?? left)!;                 const source = right ?? left;
//     out.set(source.name, source.value);              out.set(source!.name, source!.value);
//   } catch { ... }                                  } catch { ... }
//
// JavaScript checks nothing at the assertion: it throws its TypeError where a property of the
// missing value is read. With the assertion at each read, so does the compiled program. This needs
// every use of the constant to read, write or call a property of it. (An element or entry read,
// `xs[i]!` and `m.get(k)!`, stays: the program text often proves that it is there.)
import ts from 'typescript';
import { rewriteEverydayForms } from './everyday-forms.mjs';

export const rewriteAssertedLocals = (program, entry, host, errorsOf) => rewriteEverydayForms(program, entry, host, errorsOf, [assertedLocals]);

const inner = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
// Whether code runs in a `try` block that has a `catch` clause.
function caught(node) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isTryStatement(parent) && parent.catchClause && child === parent.tryBlock) return true;
  }
  return false;
}

function assertedLocals(node, list, { checker }) {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.type || !node.initializer
      || !(node.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(node.parent.parent)) return;
  const assertion = inner(node.initializer);
  if (!ts.isNonNullExpression(assertion) || !caught(node)) return;
  const value = inner(assertion.expression);
  if (ts.isElementAccessExpression(value) || ts.isOptionalChain(value)
      || ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) && value.expression.name.text === 'get') return;
  const type = checker.getTypeAtLocation(assertion.expression);
  if (!type.isUnion() || !type.types.some(part => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) return;
  const symbol = checker.getSymbolAtLocation(node.name);
  const uses = [];
  let other = false;
  (function visit(at) {
    if (ts.isIdentifier(at) && at !== node.name && at.text === node.name.text) {
      if (ts.isShorthandPropertyAssignment(at.parent) || ts.isExportSpecifier(at.parent)) other = true;
      else if (checker.getSymbolAtLocation(at) === symbol) {
        const { parent } = at;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === at && !parent.questionDotToken
            && !ts.isDeleteExpression(parent.parent)) uses.push(at);
        else other = true;
      }
    }
    ts.forEachChild(at, visit);
  })(node.parent.parent.parent);
  if (other || !uses.length) return;
  const end = assertion.end;
  list.push({ start: assertion.expression.end, end, text: '' }, ...uses.map(use => ({ start: use.end, end: use.end, text: '!' })));
}
