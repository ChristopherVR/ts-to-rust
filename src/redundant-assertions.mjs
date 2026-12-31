// `items![i] = value` of a name whose type has neither `null` nor `undefined`: the assertion says
// nothing, so it is written `items[i] = value`, the form element writes are lowered from. And `new
// Array(0)` where an array type is expected: no element, so no hole, which is `[]`.
import ts from 'typescript';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';

const K = ts.SyntaxKind;
const EMPTY = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;

export function rewriteRedundantAssertions(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))].filter(file => /!\)*\[|new Array\b/u.test(file.text));
  if (!files.length) return undefined;
  const written = access => {
    let use = access;
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
    const parent = use.parent;
    return ts.isBinaryExpression(parent) && parent.left === use && ts.isAssignmentOperator(parent.operatorToken.kind)
      || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
  };
  const arrayExpected = node => {
    const wanted = checker.getContextualType(node);
    const part = wanted && checker.getNonNullableType(wanted);
    return Boolean(part) && checker.isArrayType(part) && !(checker.getTypeArguments(part)[0].flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  };
  const edits = new Map();
  for (const file of files) {
    const list = [];
    (function visit(node) {
      if (ts.isElementAccessExpression(node) && ts.isNonNullExpression(node.expression) && ts.isIdentifier(node.expression.expression) && written(node)) {
        const type = checker.getTypeAtLocation(node.expression.expression);
        if (!(type.isUnion() ? type.types : [type]).some(part => part.flags & EMPTY)) {
          list.push({ start: node.expression.expression.end, end: node.expression.end, text: '' });
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Array'
          && (!node.arguments?.length || node.arguments.length === 1 && ts.isNumericLiteral(node.arguments[0]) && Number(node.arguments[0].text) === 0)
          && checker.getSymbolAtLocation(node.expression)?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile)
          && !(ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && arrayExpected(node)) {
        list.push({ start: node.getStart(file), end: node.end, text: '[]' });
      }
      ts.forEachChild(node, visit);
    })(file);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const rewritten = rebuild(program, host, edits, new Map(evaluatedTextsOf(program) ?? []));
  return errorsOf(rewritten).length ? undefined : rewritten;
}
