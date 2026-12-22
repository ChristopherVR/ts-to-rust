// What a `toJSON` method may change. `JSON.stringify` calls it while it walks the value, so a
// method that writes something the walk has yet to read, or is reading, could make the compiled
// writer (which reads arrays and dictionaries as they were when it reached them) differ.
import ts from 'typescript';

const K = ts.SyntaxKind;
const CHANGES = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'add',
  'delete', 'clear', 'setTime', 'setFullYear', 'setUTCFullYear', 'setMonth', 'setUTCMonth', 'setDate', 'setUTCDate',
  'setHours', 'setUTCHours', 'setMinutes', 'setUTCMinutes', 'setSeconds', 'setUTCSeconds', 'setMilliseconds',
  'setUTCMilliseconds']);

export function isErrorHierarchy(info, errorRoot) {
  return Boolean(errorRoot) && info.root === errorRoot;
}

// A description of the first write `method` (or a function or getter it runs) makes to anything
// but its own new locals, or undefined.
export function toJsonWrites(checker, method) {
  const seen = new Set();
  let found;
  // Whether `node` names a local of `owner` initialized with a new collection or object.
  const fresh = (node, owner) => {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isNewExpression(node)) return true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      if (['map', 'filter', 'slice', 'concat', 'flatMap'].includes(name)) return true;
      if (CHANGES.has(name)) return fresh(node.expression.expression, owner);
    }
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return Boolean(declaration) && ts.isVariableDeclaration(declaration) && within(declaration, owner)
      && Boolean(declaration.initializer) && fresh(declaration.initializer, owner);
  };
  // Whether an assignment to `node` writes a local of `owner` itself.
  const local = (node, owner) => {
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return Boolean(declaration) && within(declaration, owner);
  };
  const follow = declaration => {
    if (!declaration?.body || seen.has(declaration) || declaration.getSourceFile().isDeclarationFile) return;
    seen.add(declaration);
    scan(declaration.body, declaration);
  };
  function scan(node, owner) {
    if (found) return;
    if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && !local(strip(node.left), owner)) {
      const target = strip(node.left);
      const onFresh = (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) && fresh(target.expression, owner);
      if (!onFresh) found = node.left.getText();
    } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) && !local(strip(node.operand), owner)) {
      found = node.operand.getText();
    } else if (ts.isDeleteExpression(node)) {
      found = node.expression.getText();
    } else if (ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      if (ts.isPropertyAccessExpression(callee) && CHANGES.has(callee.name.text) && !fresh(callee.expression, owner)) {
        const declaration = checker.getSymbolAtLocation(callee.name)?.valueDeclaration;
        if (!declaration || declaration.getSourceFile().isDeclarationFile) found = callee.getText();
      }
      follow(declarationOf(callee));
    } else if (ts.isPropertyAccessExpression(node)) {
      const declaration = checker.getSymbolAtLocation(node.name)?.valueDeclaration;
      if (declaration && ts.isGetAccessorDeclaration(declaration)) follow(declaration);
    }
    ts.forEachChild(node, child => scan(child, owner));
  }
  function declarationOf(callee) {
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return undefined;
    return ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
  }
  follow(method);
  return found;
}

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
      || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};

function within(node, owner) {
  for (let current = node; current; current = current.parent) if (current === owner) return true;
  return false;
}
