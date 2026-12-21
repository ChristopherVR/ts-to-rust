// Opt-in extraction for libraries whose selected exports are independent of
// unrelated module initialization. The entry is a list of named re-exports.
// Follow TypeScript symbols (including types and aliases) in the fully checked
// program. The reduced modules are checked again before any lowering.
import { resolve } from 'node:path';
import ts from 'typescript';
import { projectModules } from './class-rewrite.mjs';
import { setRewrittenOrigin } from './js-lane.mjs';
import { applyEdits, blank } from './source-edits.mjs';

export function isolateExports(program, entry, host, fail) {
  const checker = program.getTypeChecker();
  const files = projectModules(program, checker, entry);
  const live = new Set();
  const symbols = new Set();
  const queue = [];
  const classes = new Set();
  const members = new Map();
  const usedNames = new Set();
  const add = node => {
    if (!live.has(node)) {
      live.add(node);
      queue.push(node);
    }
  };
  const use = name => {
    usedNames.add(name);
    for (const member of members.get(name) ?? []) add(member);
  };
  // The library may contain a DOM facade or optional methods on an internal
  // class. Keep construction, fields and computed members. Follow methods by
  // name as well as symbol, so a use through an interface keeps overrides.
  const includeClass = (decl, exposed = false) => {
    if (classes.has(decl) && !exposed) return;
    classes.add(decl);
    live.add(decl);
    for (const child of decl.heritageClauses ?? []) add(child);
    for (const child of decl.typeParameters ?? []) add(child);
    for (const child of decl.modifiers ?? []) add(child);
    for (const member of decl.members) {
      const optional = ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)
        || (ts.isPropertyDeclaration(member) && !member.initializer && member.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword));
      if (exposed || !optional || !member.name || !ts.isIdentifier(member.name) || ts.getDecorators(member)?.length) {
        add(member);
        continue;
      }
      const key = member.name.text;
      if (!members.has(key)) members.set(key, []);
      members.get(key).push(member);
      if (usedNames.has(key)) add(member);
    }
  };
  const select = symbol => {
    if (!symbol || symbols.has(symbol)) return;
    symbols.add(symbol);
    for (const decl of symbol.declarations ?? []) {
      if (!files.has(decl.getSourceFile())) continue;
      if (ts.isSourceFile(decl)) {
        // A namespace use can observe any exported name.
        for (const item of checker.getExportsOfModule(symbol)) select(item);
        continue;
      }
      if (ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl)
          || ts.isNamespaceImport(decl) || ts.isImportClause(decl)) {
        live.add(decl);
        if (ts.isExportSpecifier(decl)) select(checker.getExportSpecifierLocalTargetSymbol(decl));
        continue;
      }
      let top = decl;
      while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
      if (ts.isClassDeclaration(top)) {
        includeClass(top);
        if (decl !== top && decl.parent === top) add(decl);
      } else add(top);
    }
    if (symbol.flags & ts.SymbolFlags.Alias) select(checker.getImmediateAliasedSymbol(symbol));
  };
  for (const statement of entry.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !statement.exportClause
        || !ts.isNamedExports(statement.exportClause) || !statement.exportClause.elements.length) {
      fail(statement, '--isolated-exports expects an entry of named re-exports from library modules');
    }
    for (const specifier of statement.exportClause.elements) {
      const symbol = checker.getSymbolAtLocation(specifier.name);
      select(symbol);
      const target = symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      for (const decl of target?.declarations ?? []) if (ts.isClassDeclaration(decl)) includeClass(decl, true);
    }
  }
  function visit(node) {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) select(checker.getSymbolAtLocation(node));
    if (ts.isPropertyAccessExpression(node)) use(node.name.text);
    if (ts.isBindingElement(node)) use((node.propertyName ?? node.name).text);
    if (ts.isShorthandPropertyAssignment(node)) select(checker.getShorthandAssignmentValueSymbol(node));
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      use(node.argumentExpression.text);
      select(checker.getSymbolAtLocation(node.argumentExpression));
    } else if (ts.isElementAccessExpression(node)) {
      const key = checker.getTypeAtLocation(node.argumentExpression);
      if (!(key.flags & ts.TypeFlags.NumberLike)) {
        for (const prop of checker.getPropertiesOfType(checker.getTypeAtLocation(node.expression))) use(prop.name);
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const node of queue) visit(node);

  const texts = new Map();
  for (const file of files) {
    if (file === entry) continue;
    const edits = [];
    const remove = node => edits.push(blank(file.text, node.getStart(file), node.end));
    const keepList = list => {
      const items = list.elements.filter(item => live.has(item));
      if (items.length && items.length < list.elements.length) {
        edits.push({ start: list.getStart(file), end: list.end, text: '{ ' + items.map(item => item.getText(file)).join(', ') + ' }' });
      }
      return items.length > 0;
    };
    for (const statement of file.statements) {
      if (classes.has(statement)) {
        for (const member of statement.members) if (!live.has(member)) remove(member);
      }
      if (live.has(statement)) continue;
      if (ts.isImportDeclaration(statement) && statement.importClause) {
        const clause = statement.importClause;
        const bindings = clause.namedBindings;
        const used = bindings && (ts.isNamedImports(bindings) ? keepList(bindings) : live.has(bindings));
        const main = clause.name && live.has(clause);
        if (main || used) {
          if (main && bindings && !used) edits.push(blank(file.text, clause.name.end, bindings.end));
          if (!main && clause.name) edits.push(blank(file.text, clause.name.getStart(file), bindings.getStart(file)));
          continue;
        }
      }
      if (ts.isExportDeclaration(statement)) {
        if (!statement.exportClause) {
          const target = statement.moduleSpecifier && checker.getSymbolAtLocation(statement.moduleSpecifier);
          if (!target || checker.getExportsOfModule(target).some(item => symbols.has(item))) continue;
        } else if (!ts.isNamedExports(statement.exportClause) || keepList(statement.exportClause)) continue;
      }
      remove(statement);
    }
    if (edits.length) texts.set(resolve(file.fileName), { ...applyEdits(file.text, edits), source: file, origin: file.fileName });
  }
  const reduced = Object.create(host);
  reduced.readFile = path => texts.get(resolve(path))?.text ?? host.readFile(path);
  reduced.getSourceFile = (path, version, onError, fresh) => {
    const edit = texts.get(resolve(path));
    if (!edit) return host.getSourceFile(path, version, onError, fresh);
    const file = ts.createSourceFile(path, edit.text, version, true, edit.source.scriptKind);
    setRewrittenOrigin(file, edit);
    return file;
  };
  const options = { ...program.getCompilerOptions(), noUnusedLocals: false, noUnusedParameters: false };
  return { program: ts.createProgram({ rootNames: program.getRootFileNames(), options, host: reduced }), host: reduced };
}
