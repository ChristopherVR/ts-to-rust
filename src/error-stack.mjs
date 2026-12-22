// Reading an Error's `stack`. Node.js builds it from the path of the `.ts` file where the
// program runs, line and column numbers, and frames inside Node.js, none of which compiled code
// has, so a read fails at conversion instead of giving a different value.
import ts from 'typescript';

export const STACK_READ = 'reading an Error\'s stack is unsupported: Node.js builds it from the paths, line numbers and'
  + ' Node.js frames where the program runs, which compiled code cannot reproduce; use name and message';

export function checkStackReads({ modules, checker, isDefaultLibrary, fail }) {
  // The `stack` member of the built-in Error (or of Node.js's declarations of it), not a
  // property a class of the program declares.
  const builtin = symbol => Boolean(symbol?.declarations?.length) && symbol.declarations.every(declaration =>
    (isDefaultLibrary(declaration.getSourceFile()) || declaration.getSourceFile().isDeclarationFile)
    && ts.isInterfaceDeclaration(declaration.parent));
  const written = node => {
    const parent = node.parent;
    return ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  };
  // `e.stack` of a catch binding typed `any`: an Error or not, its value is Node.js's.
  const caughtAny = node => {
    const declaration = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
    return Boolean(declaration) && ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent)
      && Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any);
  };
  const errorMember = (type, name) => builtin(checker.getNonNullableType(type).getProperty(name));
  for (const module of modules) {
    if (module.isDeclarationFile) continue;
    (function scan(node) {
      if (ts.isTypeNode(node)) return;
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'stack' && !written(node)
          && (builtin(checker.getSymbolAtLocation(node.name)) || caughtAny(node.expression))) fail(node, STACK_READ);
      else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
          && node.argumentExpression.text === 'stack' && !written(node)
          && errorMember(checker.getTypeAtLocation(node.expression), 'stack')) fail(node, STACK_READ);
      else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
          && (node.propertyName ?? node.name).getText() === 'stack'
          && errorMember(checker.getTypeAtLocation(node.parent), 'stack')) fail(node, STACK_READ);
      ts.forEachChild(node, scan);
    })(module);
  }
}
