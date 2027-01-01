// Calls of a helper that merges two objects into a new one, as object spreads.
//
//   var mrg = function (a, b) { var o = {}; for (var k in a) o[k] = a[k]; for (var k in b) o[k] = b[k]; return o; };
//   ex = mrg(ex || {}, { 1: z64e });     ex = ({ ...(ex || {}), ...({ 1: z64e }) });
//
// Each call then has the type of the objects it is given, where the helper would need one for all
// of them. (Of an object with a prototype the loop copies the methods assigned to it too: type
// inference gives no type to a spread of such an object, so the package is refused.)
import ts from 'typescript';

const K = ts.SyntaxKind;

export function mergeEdits(source) {
  const edits = [];
  for (const statement of source.statements) {
    const found = ts.isFunctionDeclaration(statement) ? [statement]
      : ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
    for (const declaration of found) {
      const fn = ts.isFunctionDeclaration(declaration) ? declaration : declaration.initializer;
      if (!declaration.name || !ts.isIdentifier(declaration.name) || !fn || !merges(fn)) continue;
      const calls = callsOf(source, declaration.name, fn.parameters.length);
      for (const call of calls ?? []) {
        // (Each argument keeps its text, in which other forms are found by the next round.)
        const parts = call.arguments.map(argument => `...(${copied(argument).getText(source)})`);
        edits.push({ pos: call.getStart(source), end: call.end, text: `({ ${parts.join(', ')} })` });
      }
    }
  }
  return edits;
}

// What a merge copies of an argument: `options || {}` has the properties of `options`, if any.
function copied(argument) {
  let node = argument;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return ts.isBinaryExpression(node) && node.operatorToken.kind === K.BarBarToken && ts.isObjectLiteralExpression(node.right)
    && !node.right.properties.length ? node.left : argument;
}

const block = node => node && ts.isBlock(node) ? node.statements : node ? [node] : [];
const named = (node, name) => Boolean(node) && ts.isIdentifier(node) && node.text === name;

// Whether a function copies the properties of each parameter, in order, to a new object it returns.
function merges(fn) {
  if (!(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) || !fn.body || !ts.isBlock(fn.body)
      || fn.asteriskToken || fn.modifiers?.length || fn.parameters.length < 2
      || !fn.parameters.every(parameter => ts.isIdentifier(parameter.name) && !parameter.initializer && !parameter.dotDotDotToken)) return false;
  const [first, ...rest] = fn.body.statements;
  const made = first && ts.isVariableStatement(first) && first.declarationList.declarations.length === 1 && first.declarationList.declarations[0];
  if (!made || !ts.isIdentifier(made.name) || !made.initializer || !ts.isObjectLiteralExpression(made.initializer)
      || made.initializer.properties.length || rest.length !== fn.parameters.length + 1) return false;
  const target = made.name.text;
  const last = rest.pop();
  if (!ts.isReturnStatement(last) || !named(last.expression, target)) return false;
  return rest.every((loop, index) => copies(loop, fn.parameters[index].name.text, target));
}

// `for (var k in from) to[k] = from[k];`
function copies(loop, from, to) {
  if (!ts.isForInStatement(loop) || !named(loop.expression, from) || !ts.isVariableDeclarationList(loop.initializer)) return false;
  const key = loop.initializer.declarations[0].name;
  const [only, ...more] = block(loop.statement);
  if (!ts.isIdentifier(key) || [from, to].includes(key.text) || more.length || !only || !ts.isExpressionStatement(only)) return false;
  const assignment = only.expression;
  const entry = (node, object) => ts.isElementAccessExpression(node) && named(node.expression, object) && named(node.argumentExpression, key.text);
  return ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === K.EqualsToken
    && entry(assignment.left, to) && entry(assignment.right, from);
}

// The calls of a module's function, where nothing else mentions its name and each passes all it takes.
function callsOf(source, name, count) {
  const calls = [];
  let other = false;
  (function visit(node) {
    if (other) return;
    if (ts.isIdentifier(node) && node.text === name.text && node !== name) {
      const { parent } = node;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node || ts.isPropertyAssignment(parent) && parent.name === node) return;
      if (ts.isCallExpression(parent) && parent.expression === node && parent.arguments.length === count
          && !parent.arguments.some(ts.isSpreadElement)) calls.push(parent);
      else other = true;
    }
    ts.forEachChild(node, visit);
  })(source);
  return other ? undefined : calls;
}
