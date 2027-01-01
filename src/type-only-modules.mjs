// Modules of a program that only give it types.
//
// `import type` of one interface can bring in a large part of a project: every module that one
// names types of, and theirs. None of their code runs in the program, but each rewriting pass
// makes a program anew, which parses and checks all of it again. Once the whole program has
// been checked, such modules are replaced by their declarations (what TypeScript would write to
// their `.d.ts` files), which give the same types without function bodies.
//
// A module counts as running when the entry reaches it through imports that are not erased. One
// declaring a class or an enum that the types of running modules name is kept as it is, with
// what it runs: a value of the class may come from the host, and its class is compiled then.
import { resolve } from 'node:path';
import ts from 'typescript';
import { isCompiledPackageFile } from './js-lane.mjs';

// Characters of source below which replacing them saves less than checking again costs.
const WORTHWHILE = 200_000;

const isSource = (program, file) => file && !file.isDeclarationFile && !isCompiledPackageFile(file)
  && !program.isSourceFileFromExternalLibrary(file) && !file.fileName.split(/[\\/]/u).includes('node_modules');

// Whether an import or re-export leaves nothing in the JavaScript of the module.
function erased(statement, checker, options) {
  const named = elements => elements.length > 0 && elements.every(element => element.isTypeOnly);
  const typeOnlyName = name => {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return Boolean(symbol) && checker.isUnknownSymbol?.(symbol) !== true && !(symbol.flags & ts.SymbolFlags.Value);
  };
  if (ts.isExportDeclaration(statement)) {
    return statement.isTypeOnly || Boolean(statement.exportClause && ts.isNamedExports(statement.exportClause)
      && (named(statement.exportClause.elements) || !options.verbatimModuleSyntax && statement.exportClause.elements.length > 0
        && statement.exportClause.elements.every(element => element.isTypeOnly || typeOnlyName(element.name))));
  }
  const clause = statement.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (options.verbatimModuleSyntax || !clause.namedBindings && !clause.name) return false;
  if (clause.name && !typeOnlyName(clause.name)) return false;
  return !clause.namedBindings || ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0
    && clause.namedBindings.elements.every(element => element.isTypeOnly || typeOnlyName(element.name));
}

// Whether a module leaves nothing in JavaScript and exports a type: whatever its types name, no code of
// the program runs.
export function givesOnlyTypes(file) {
  const exported = statement => ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  return file.statements.every(statement => ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
    || ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly
    || ts.isExportDeclaration(statement) && (statement.isTypeOnly
      || !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause) && !statement.exportClause.elements.length))
    && file.statements.some(exported);
}

// The modules `file` names in imports that run, and those it names at all.
function imported(program, checker, file) {
  const running = [];
  const all = [];
  const add = (specifier, runs) => {
    const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    if (!isSource(program, target)) return;
    all.push(target);
    if (runs) running.push(target);
  };
  (function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(node.moduleSpecifier, !erased(node, checker, program.getCompilerOptions()));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, !node.isTypeOnly);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length) {
      add(node.arguments[0], true);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, false);
    ts.forEachChild(node, visit);
  })(file);
  return { running, all };
}

// `host` with the modules in `surfaces` (path -> { text }) read so.
export function surfacesHost(host, surfaces) {
  const made = Object.create(host);
  made.readFile = name => surfaces.get(resolve(name))?.text ?? host.readFile(name);
  made.getSourceFile = (name, version, ...args) => {
    const surface = surfaces.get(resolve(name));
    if (!surface) return host.getSourceFile(name, version, ...args);
    return surface.file ??= ts.createSourceFile(name, surface.text, version, true, ts.ScriptKind.TS);
  };
  return made;
}

// The program with those modules replaced, as { program, host }, or the given one where that
// saves nothing, or where the declarations do not check as the modules did.
// (`any` replaces them whatever that saves: a program refused for what they hold is tried so.)
export function typeOnlySurfaces(program, host, entry, errorsOf, any = false) {
  const same = { program, host };
  const checker = program.getTypeChecker();
  const uses = new Map();
  const read = file => {
    if (!uses.has(file)) uses.set(file, imported(program, checker, file));
    return uses.get(file);
  };
  const reached = new Set([entry]);
  for (const file of reached) for (const target of read(file).all) reached.add(target);

  // The modules that run, and those declaring a class or an enum the types they use name.
  const runs = new Set();
  const seen = new Set();
  const pending = [entry];
  const names = node => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    for (const declaration of symbol?.declarations ?? []) if (!seen.has(declaration)) pending.push(declaration);
  };
  const walk = node => {
    if (ts.isIdentifier(node)) names(node);
    // A module named as a whole: any of its declarations.
    else if (ts.isImportTypeNode(node) && !node.qualifier) names(node.argument.literal);
    ts.forEachChild(node, walk);
  };
  const imports = node => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportTypeNode(node)) walk(node);
    if (ts.isExportDeclaration(node) && !node.exportClause && node.moduleSpecifier) names(node.moduleSpecifier);
    ts.forEachChild(node, imports);
  };
  while (pending.length) {
    const node = pending.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    const file = node.getSourceFile();
    if (!isSource(program, file) || runs.has(file)) continue;
    if (!ts.isSourceFile(node) && !ts.isClassLike(node) && !ts.isEnumDeclaration(node) && !ts.isModuleDeclaration(node)) {
      // A type written out gives all of it. An inferred one comes from what the code names.
      const signature = ts.isFunctionLike(node) && node.type ? [...node.typeParameters ?? [], ...node.parameters, node.type] : undefined;
      if (signature) signature.forEach(walk);
      else if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.type) walk(node.type);
      else walk(node);
      continue;
    }
    // Code that runs, or a class or an enum.
    runs.add(file);
    pending.push(...read(file).running);
    imports(file);
  }
  const erasable = [...reached].filter(file => !runs.has(file));
  if (!erasable.length) return same;
  if (!any && erasable.reduce((size, file) => size + file.text.length, 0) < WORTHWHILE) return { ...same, skipped: new Set(erasable.map(file => resolve(file.fileName))) };
  const surfaces = new Map();
  for (const file of erasable) {
    let text;
    // (The last argument writes declarations whatever the program's own options say.)
    const result = program.emit(file, (name, written) => { if (/\.d\.[cm]?ts$/u.test(name)) text = written; }, undefined, true, undefined, true);
    if (text !== undefined && !result.diagnostics.length) surfaces.set(resolve(file.fileName), { text });
  }
  if (!surfaces.size) return same;
  const surfaceHost = surfacesHost(host, surfaces);
  const next = ts.createProgram({ rootNames: program.getRootFileNames(), options: program.getCompilerOptions(), host: surfaceHost });
  return errorsOf(next).length ? same : { program: next, host: surfaceHost, texts: surfaces, erased: new Set(surfaces.keys()) };
}
