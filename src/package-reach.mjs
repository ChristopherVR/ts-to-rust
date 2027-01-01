// Which of the selected JavaScript packages the code that runs can depend on. Typing a package takes
// seconds, and the modules a program imports for their types alone often name one it never uses.
//
// The code of every module the entry loads is followed name by name: a name leads to what declares
// it, whose own names lead on. A type the program uses is written in something reached so, or is
// inferred from it: members (`value.name`) are of a type that was reached, and are not looked up. A
// package is used once a name leads to an import of it or to its declarations. xmldom is also used
// once a name leads to one of the DOM's node types (src/dom-types.mjs).
//
// What cannot be followed (an import() of a computed path, `import x = require()`) uses them all.
import ts from 'typescript';
import { isDomNode, XMLDOM } from './dom-types.mjs';

const K = ts.SyntaxKind;
const typeOnlyStatement = node => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
  || (ts.isImportDeclaration(node) ? ts.isTypeOnlyImportDeclaration(node) || Boolean(node.importClause?.isTypeOnly) : ts.isExportDeclaration(node) && node.isTypeOnly);

export function packagesReached(program, entry, names) {
  const checker = program.getTypeChecker();
  const reached = new Set();
  const loaded = new Set();
  const seen = new Set();
  const symbols = new Set();
  const pending = [];
  const all = () => names.forEach(name => reached.add(name));
  const add = node => {
    if (node && !seen.has(node)) {
      seen.add(node);
      pending.push(node);
    }
  };
  const packageOf = text => names.find(name => text === name || text.startsWith(name + '/'));
  const inPackage = file => names.find(name => file.fileName.replaceAll('\\', '/').includes(`/node_modules/${name}/`));
  const specifierOf = node => {
    const made = ts.findAncestor(node, at => ts.isImportDeclaration(at) || ts.isExportDeclaration(at));
    return made?.moduleSpecifier && ts.isStringLiteralLike(made.moduleSpecifier) ? made.moduleSpecifier : undefined;
  };
  // A module the program loads: its statements run. (The types it declares are followed once named.)
  const load = file => {
    if (!file || loaded.has(file)) return;
    loaded.add(file);
    for (const statement of file.statements) if (!typeOnlyStatement(statement)) add(statement);
  };
  const moduleAt = specifier => {
    const name = packageOf(specifier.text);
    if (name) reached.add(name);
    return checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
  };
  const follow = symbol => {
    for (let at = symbol; at && !symbols.has(at);) {
      symbols.add(at);
      for (const declaration of at.declarations ?? []) {
        const file = declaration.getSourceFile();
        const name = inPackage(file);
        if (name) reached.add(name);
        if (names.includes(XMLDOM) && isDomNode(declaration)) reached.add(XMLDOM);
        if (at.flags & ts.SymbolFlags.Alias) {
          const specifier = specifierOf(declaration);
          if (specifier) moduleAt(specifier);
          if (ts.isImportEqualsDeclaration(declaration)) all();
        } else if (ts.isSourceFile(declaration)) declaration.statements.forEach(add);
        // (What the library of the language itself declares leads to no package, but the DOM may.)
        else if (!program.isSourceFileDefaultLibrary(file) || /[\\/]lib\.(?:dom|webworker)[^\\/]*$/iu.test(file.fileName)) {
          add(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)
            ? ts.findAncestor(declaration, above => ts.isVariableDeclaration(above) || ts.isParameter(above)) ?? declaration : declaration);
        }
      }
      at = at.flags & ts.SymbolFlags.Alias ? checker.getImmediateAliasedSymbol(at) : undefined;
    }
  };

  const visit = node => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const module = node.moduleSpecifier && !typeOnlyStatement(node) && moduleAt(node.moduleSpecifier);
      // (In a file followed for its types an import runs nothing.)
      if (module && loaded.has(node.getSourceFile())) load(module);
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && !loaded.has(node.getSourceFile())) {
        moduleAt(node.moduleSpecifier)?.statements.forEach(add);
      }
      if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const item of node.exportClause.elements) follow(checker.getExportSpecifierLocalTargetSymbol(item));
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) return void all();
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      const [path] = node.arguments;
      if (!path || !ts.isStringLiteralLike(path)) return void all();
      const module = moduleAt(path);
      load(module);
      module?.statements.forEach(add);
    }
    if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument) || !ts.isStringLiteralLike(node.argument.literal)) return void all();
      moduleAt(node.argument.literal)?.statements.forEach(add);
    }
    if (ts.isIdentifier(node)) {
      const { parent } = node;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node || ts.isQualifiedName(parent) && parent.right === node
        || (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodSignature(parent)
          || ts.isMethodDeclaration(parent)) && parent.name === node || ts.isBindingElement(parent) && parent.propertyName === node) return;
      // (Its members are the globals, which nothing else names.)
      if (node.text === 'globalThis' && names.includes(XMLDOM)) reached.add(XMLDOM);
      if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) follow(checker.getShorthandAssignmentValueSymbol(parent));
      else follow(checker.getSymbolAtLocation(node));
      return;
    }
    ts.forEachChild(node, add);
  };

  load(entry);
  while (pending.length && reached.size < names.length) visit(pending.pop());
  return names.filter(name => reached.has(name));
}
