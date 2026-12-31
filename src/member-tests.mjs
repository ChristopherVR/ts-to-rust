// Which members of a union of object types held as objects (docs/language/records.md) an expression can
// hold, given the tests that lead to it: in `if (next.picture) { ... next ... }` an object of a member
// without a picture is never there, whatever other members TypeScript may take it for elsewhere
// (src/member-views.mjs).
//
// Only a variable is followed, only where nothing assigns it between the test and the read, and a test
// of a property counts only while no code of the program can write a property of that name.
import ts from 'typescript';

const K = ts.SyntaxKind;

export function createMemberTests({ checker, sourceFiles, stripAssertions, outcomes }) {
  let writtenNames;
  // The names of the properties the program writes or deletes; `true` for all of them.
  function written() {
    if (writtenNames !== undefined) return writtenNames;
    let names = new Set();
    const target = node => {
      node = stripAssertions(node);
      if (ts.isPropertyAccessExpression(node)) names?.add(node.name.text);
      else if (ts.isElementAccessExpression(node)) {
        const key = stripAssertions(node.argumentExpression);
        const type = checker.getTypeAtLocation(key);
        if (ts.isStringLiteralLike(key)) names?.add(key.text);
        else if (type.isStringLiteral()) names?.add(type.value);
        // (A number names no property a type declares.)
        else if (!(type.flags & ts.TypeFlags.NumberLike)) names = undefined;
      } else if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
        (function scan(part) {
          if (ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part)) target(part);
          else ts.forEachChild(part, scan);
        })(node);
      }
    };
    const scan = node => {
      if (!names) return;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target(node.left);
      else if (ts.isDeleteExpression(node)) target(node.expression);
      else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && [K.PlusPlusToken, K.MinusMinusToken].includes(node.operator)) target(node.operand);
      else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
      else if (ts.isCallExpression(node) && /^(?:Object\.(?:assign|definePropert(?:y|ies))|Reflect\.(?:set|deleteProperty|defineProperty))$/u
        .test(node.expression.getText())) {
        // (`Object.assign({}, ...)` writes to an object of its own.)
        const first = node.arguments[0] && stripAssertions(node.arguments[0]);
        if (!first || !ts.isObjectLiteralExpression(first)) names = undefined;
      }
      if (names) ts.forEachChild(node, scan);
    };
    for (const file of sourceFiles()) scan(file);
    return writtenNames = names ?? true;
  }
  const mayWrite = name => written() === true || written().has(name);

  const isLoop = node => ts.isIterationStatement(node, false);
  const assigns = (node, symbol) => {
    if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
      const left = stripAssertions(node.left);
      if (ts.isIdentifier(left)) return checker.getSymbolAtLocation(left) === symbol;
      return (ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left)) && names(left, symbol);
    }
    return (ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer) && names(node.initializer, symbol);
  };
  function names(node, symbol) {
    let found = false;
    (function scan(part) {
      if (found) return;
      if (ts.isIdentifier(part) && (checker.getSymbolAtLocation(part) === symbol
          || ts.isShorthandPropertyAssignment(part.parent) && checker.getShorthandAssignmentValueSymbol(part.parent) === symbol)) found = true;
      else ts.forEachChild(part, scan);
    })(node);
    return found;
  }
  // The assignments of `symbol` in the function that declares it, or undefined where one is elsewhere.
  function assignmentsOf(symbol, declaration) {
    const owner = ts.findAncestor(declaration.parent, node => ts.isFunctionLike(node) || ts.isSourceFile(node));
    const found = [];
    let elsewhere = false;
    (function scan(node, nested) {
      if (elsewhere) return;
      if (assigns(node, symbol)) {
        if (nested) elsewhere = true;
        found.push(node);
      }
      ts.forEachChild(node, child => scan(child, nested || ts.isFunctionLike(child)));
    })(owner, false);
    return elsewhere ? undefined : found;
  }
  // Whether the statement never lets the next one run.
  function leaves(statement) {
    if (ts.isBlock(statement)) return statement.statements.some(leaves);
    return ts.isReturnStatement(statement) || ts.isThrowStatement(statement) || ts.isContinueStatement(statement) || ts.isBreakStatement(statement);
  }

  // Those of `infos` whose objects `node` can hold.
  function possible(node, infos) {
    node = stripAssertions(node);
    if (infos.length < 2 || !ts.isIdentifier(node)) return infos;
    const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration)) return infos;
    let assignments;
    let left = infos;
    const apply = (test, outcome, from) => {
      assignments ??= assignmentsOf(symbol, declaration) ?? true;
      if (assignments === true) return;
      // An assignment that can run after the test and before the read: in `from`, or in the test.
      for (const assignment of assignments) {
        if (assignment.pos >= test.pos && assignment.end <= test.end) return;
        if (assignment.pos < from.pos || assignment.end > from.end) continue;
        // (What an assignment assigns is read before it.)
        const reads = ts.isBinaryExpression(assignment) && node.pos >= assignment.right.pos && node.end <= assignment.right.end;
        if (assignment.pos <= node.pos && !reads) return;
        for (let at = node.parent; at && at !== from.parent; at = at.parent) if (isLoop(at)) return;
      }
      const { [outcome]: kept } = outcomes(test, symbol, infos, mayWrite);
      left = left.filter(info => kept.includes(info));
    };
    for (let child = node, parent = node.parent; parent && child !== declaration; child = parent, parent = parent.parent) {
      if (ts.isFunctionLike(child) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Let) {
        // (What a closure reads of a variable that changes, it reads later.)
        assignments ??= assignmentsOf(symbol, declaration) ?? true;
        if (assignments === true || assignments.length) break;
      }
      if (ts.isFunctionLike(child) && ts.isParameter(declaration)) {
        assignments ??= assignmentsOf(symbol, declaration) ?? true;
        if (assignments === true || assignments.length) break;
      }
      if (ts.isIfStatement(parent) && child !== parent.expression) apply(parent.expression, child === parent.thenStatement ? 'yes' : 'no', child);
      else if (ts.isConditionalExpression(parent) && child !== parent.condition) apply(parent.condition, child === parent.whenTrue ? 'yes' : 'no', child);
      else if (ts.isBinaryExpression(parent) && child === parent.right && parent.operatorToken.kind === K.AmpersandAmpersandToken) apply(parent.left, 'yes', child);
      else if (ts.isBinaryExpression(parent) && child === parent.right && parent.operatorToken.kind === K.BarBarToken) apply(parent.left, 'no', child);
      else if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
        for (const statement of parent.statements.slice(0, parent.statements.indexOf(child))) {
          if (!ts.isIfStatement(statement) || statement.elseStatement || !leaves(statement.thenStatement)) continue;
          if (statement.pos < declaration.pos && !ts.isParameter(declaration)) continue;
          apply(statement.expression, 'no', { pos: statement.end, end: child.end, parent });
        }
      }
    }
    return left.length ? left : infos;
  }

  return { possible, mayWrite };
}
