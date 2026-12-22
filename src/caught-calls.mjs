// The functions a `try` block with a `catch` clause (or a promise with a rejection handler) may
// run: those it names, and those they name. A failed non-null assertion there throws where
// JavaScript throws, so that the clause sees it. A method is taken by its name, so more
// functions than can run are included, never fewer of those named.
import ts from 'typescript';

export function createCaughtCalls({ checker, modules }) {
  let reached;

  function functions() {
    const methods = new Map();
    const roots = [];
    for (const module of modules()) {
      if (module.isDeclarationFile) continue;
      (function collect(node) {
        if ((ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.name) {
          const name = node.name.getText();
          if (!methods.has(name)) methods.set(name, []);
          methods.get(name).push(node);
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
      let symbol = ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name
        ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      for (const declaration of symbol?.declarations ?? []) declared(declaration);
    };
    for (let index = 0; index < roots.length; index++) {
      (function scan(node) {
        if (ts.isPropertyAccessExpression(node)) {
          for (const method of methods.get(node.name.text) ?? []) add(method);
          scanName(node.name);
        } else if (ts.isIdentifier(node)) scanName(node);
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
