// The functions a `try` block with a `catch` clause (or a promise with a rejection handler) may
// run: those it names, and those they name. A failed non-null assertion there throws where
// JavaScript throws, so that the clause sees it. A method is taken by its name, so more
// functions than can run are included, never fewer of those named. A call of a function value the
// names do not lead to (a parameter, an element, a field) may run any function used as a value.
import ts from 'typescript';

export function createCaughtCalls({ checker, modules }) {
  let reached;
  const symbolOf = name => {
    const symbol = ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name
      ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };

  function functions() {
    const methods = new Map();
    const roots = [];
    const values = []; // Function expressions, and functions named other than to call them.
    for (const module of modules()) {
      if (module.isDeclarationFile) continue;
      (function collect(node) {
        if ((ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.name) {
          const name = node.name.getText();
          if (!methods.has(name)) methods.set(name, []);
          methods.get(name).push(node);
        }
        if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) values.push(node);
        else if (ts.isIdentifier(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
          const declaration = symbolOf(node)?.valueDeclaration;
          if (declaration && ts.isFunctionDeclaration(declaration) && declaration.name !== node) values.push(declaration);
        }
        if (ts.isTryStatement(node) && node.catchClause) roots.push(node.tryBlock);
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && (node.expression.name.text === 'catch' || node.expression.name.text === 'then' && node.arguments.length > 1)) {
          roots.push(node.expression.expression);
        }
        ts.forEachChild(node, collect);
      })(module);
    }
    const found = new Set();
    const add = fn => {
      if (!fn || found.has(fn)) return;
      found.add(fn);
      roots.push(fn);
    };
    const declared = declaration => {
      if (!declaration || declaration.getSourceFile().isDeclarationFile) return;
      if (ts.isFunctionLike(declaration)) add(declaration);
      else if ((ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)
          || ts.isPropertyDeclaration(declaration)) && declaration.initializer && ts.isFunctionLike(declaration.initializer)) {
        add(declaration.initializer);
      } else if (ts.isClassLike(declaration)) {
        for (const member of declaration.members) {
          if (ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member)) add(member);
        }
        for (const clause of declaration.heritageClauses ?? []) {
          for (const type of clause.types) scanName(type.expression);
        }
      }
    };
    const scanName = name => {
      for (const declaration of symbolOf(name)?.declarations ?? []) declared(declaration);
    };
    // Whether a call may run a function its callee's name does not lead to.
    let indirect = false;
    const opaque = call => {
      let callee = call.expression;
      while (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee)) callee = callee.expression;
      if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee) || callee.kind === ts.SyntaxKind.SuperKeyword) return false;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
      if (!ts.isIdentifier(name) && !ts.isPrivateIdentifier(name)) return true;
      const declarations = symbolOf(name)?.declarations ?? [];
      return !declarations.length || declarations.some(declaration => !(declaration.getSourceFile().isDeclarationFile
        || ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)
        || (ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const
          || ts.isPropertyDeclaration(declaration) && declaration.modifiers?.some(part => part.kind === ts.SyntaxKind.ReadonlyKeyword))
          && declaration.initializer && ts.isFunctionLike(declaration.initializer)));
    };
    for (let index = 0; index < roots.length; index++) {
      (function scan(node) {
        if (ts.isPropertyAccessExpression(node)) {
          for (const method of methods.get(node.name.text) ?? []) add(method);
          scanName(node.name);
        } else if (ts.isIdentifier(node)) scanName(node);
        if (!indirect && ts.isCallExpression(node) && opaque(node)) {
          indirect = true;
          for (const fn of values) add(fn);
        }
        ts.forEachChild(node, scan);
      })(roots[index]);
    }
    return found;
  }

  // Whether `node` is in a function a `catch` may see fail.
  return function reachable(node) {
    reached ??= functions();
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (reached.has(parent)) return true;
    }
    return false;
  };
}
