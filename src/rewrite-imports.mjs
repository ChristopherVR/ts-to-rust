// Names that code the class rewrite moves into another module (src/class-rewrite.mjs) uses:
// each becomes an import of that module under a fresh alias, or the name the module already
// imports it by.
import { dirname, relative } from 'node:path';
import ts from 'typescript';

export function createImporter({ checker, files, entry, edits, fresh, fail }) {
  const imports = new Map();
  const autoExported = new Set();

  // The name by which module `file` can use `symbol` (referenced at `reference`, for messages);
  // `purpose` says what moved code uses it, for messages.
  function nameIn(file, symbol, reference, purpose) {
    let target = symbol;
    if (target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
    const declaration = target.valueDeclaration ?? target.declarations?.[0];
    if (!declaration) fail(reference, `cannot resolve ${reference.text}`);
    const targetFile = declaration.getSourceFile();
    if (targetFile === file) {
      const local = ts.getNameOfDeclaration(declaration);
      if (!local || !ts.isIdentifier(local)) fail(reference, `cannot name ${reference.text} here`);
      return local.text;
    }
    if (!files.has(targetFile)) fail(reference, `${reference.text} is not declared in a compiled module`);
    // A name the module already imports.
    for (const statement of file.statements) {
      const bindings = ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly && statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const local = checker.getSymbolAtLocation(element.name);
        if (local && checker.getAliasedSymbol(local) === target && !element.isTypeOnly) return element.name.text;
      }
    }
    const exportedName = target.escapedName.toString();
    const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(targetFile))
      .some(item => (item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item) === target);
    if (!exported) {
      // A function of a module other than the entry may be exported for it (its module is
      // internal to the program).
      if (ts.isFunctionDeclaration(declaration) && targetFile !== entry && declaration.name) {
        if (!autoExported.has(declaration)) {
          edits.get(targetFile).push({ start: declaration.getStart(targetFile), end: declaration.getStart(targetFile), text: 'export ' });
          autoExported.add(declaration);
        }
      } else {
        fail(reference, `${purpose} uses ${reference.text}, which ${targetFile.fileName} does not export`);
      }
    }
    return aliasIn(file, targetFile, exportedName, !(target.flags & ts.SymbolFlags.Value));
  }

  // The name by which module `file` can use `exportedName`, which the rewrite adds to `targetFile`.
  const generatedIn = (file, targetFile, exportedName) => aliasIn(file, targetFile, exportedName, false);

  function aliasIn(file, targetFile, exportedName, typeOnly) {
    if (!imports.has(file)) imports.set(file, new Map());
    const own = imports.get(file);
    const key = targetFile.fileName + '\0' + exportedName;
    if (!own.has(key)) {
      let specifier = file.statements.filter(ts.isImportDeclaration).map(statement => statement.moduleSpecifier)
        .find(item => ts.isStringLiteral(item) && checker.getSymbolAtLocation(item)?.valueDeclaration === targetFile)?.text;
      if (!specifier) {
        specifier = relative(dirname(file.fileName), targetFile.fileName).replace(/\\/gu, '/').replace(/\.(m|c)?tsx?$/u, '');
        if (!specifier.startsWith('.')) specifier = './' + specifier;
      }
      own.set(key, { alias: fresh(`__tsr_i_${exportedName}`), exportedName, specifier, typeOnly });
    }
    return own.get(key).alias;
  }

  // The import declarations `file` needs, as text.
  function importsOf(file) {
    return [...(imports.get(file)?.values() ?? [])].map(item =>
      `import ${item.typeOnly ? 'type ' : ''}{ ${item.exportedName} as ${item.alias} } from ${JSON.stringify(item.specifier)};`);
  }

  return { nameIn, generatedIn, importsOf, files: () => [...imports.keys()] };
}

// Where declarations added to `file` go: before its first statement that is not an import.
export function afterImports(file) {
  return file.statements.find(statement => !ts.isImportDeclaration(statement))?.getStart(file) ?? file.text.length;
}
