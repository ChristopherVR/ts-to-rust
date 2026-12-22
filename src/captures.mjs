// Bindings captured by functions that run later (async functions, promise and timer callbacks,
// generators): which of them a shared cell can stand for, and the per-iteration bindings of
// `for (let ...)` loops.
import ts from 'typescript';

// The `for` statement whose initializer declares `symbol` with `let` (a binding of each
// iteration), if any.
export function forLetLoop(symbol) {
  const declaration = symbol?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration)) return undefined;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let)) return undefined;
  const loop = list.parent;
  return ts.isForStatement(loop) && loop.initializer === list ? loop : undefined;
}

// Whether `id` assigns its binding (`x = v`, `x += v`, `x++`, `[x] = v`, `for (x of v)`).
function assigns(id) {
  let node = id;
  while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)) return true;
  return ts.isAssignmentTarget(node);
}

// Whether anything in `scope` assigns the binding `symbol`. `referenced` resolves an identifier.
export function assignedWithin(scope, symbol, referenced) {
  let written = false;
  (function scan(node) {
    if (written || !node) return;
    if (ts.isIdentifier(node) && referenced(node) === symbol && assigns(node)) written = true;
    ts.forEachChild(node, scan);
  })(scope);
  return written;
}

// Whether each iteration's binding of a `for (let ...)` variable keeps one value: only the
// incrementor, which changes the next iteration's binding, assigns it. A copy taken by a
// function made in that iteration is then exact.
export function constantPerIteration(symbol, referenced) {
  const loop = forLetLoop(symbol);
  return Boolean(loop) && ![loop.initializer, loop.condition, loop.statement]
    .some(part => part && assignedWithin(part, symbol, referenced));
}

// Whether `fnNode` is made inside the iterations of the loop declaring `symbol`.
export function madeInIteration(symbol, fnNode) {
  const loop = forLetLoop(symbol);
  return Boolean(loop) && [loop.condition, loop.incrementor, loop.statement]
    .some(part => part && fnNode.pos >= part.pos && fnNode.end <= part.end);
}

// The statements that give each cell among a loop's `let` variables a new cell holding the same
// value, as JavaScript makes a new binding before each incrementor: functions made in an
// iteration keep sharing that iteration's cell. `declarations` is the loop's lowered initializer.
export function iterationCells(declarations) {
  return declarations.filter(statement => statement.kind === 'let' && statement.value?.kind === 'cellnew')
    .map(statement => {
      statement.mutable = true;
      return { kind: 'assign', name: statement.name, op: '=', value: {
        kind: 'cellnew', value: { kind: 'cellget', cell: { kind: 'variable', name: statement.name } } } };
    });
}

// `const id = setInterval(() => { ... clearInterval(id) }, ms)`: a timer's handle that its own
// callback reads. The callback runs after the handle is assigned, so it is a cell.
export function selfReadingTimer(decl, checker, isScheduler) {
  const init = decl.initializer;
  if (!init || !ts.isIdentifier(decl.name) || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)
      || !['setTimeout', 'setInterval', 'setImmediate'].includes(init.expression.text) || !isScheduler(init.expression)) return false;
  const callback = init.arguments[0];
  if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return false;
  const symbol = checker.getSymbolAtLocation(decl.name);
  let read = false;
  (function scan(node) {
    if (read) return;
    if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) read = true;
    ts.forEachChild(node, scan);
  })(callback.body);
  return read;
}
