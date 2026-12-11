// Classes the lowering needs written another way first: decorated classes (src/decorators.mjs),
// `accessor` fields, classes made by mixin functions or replaced by class decorators
// (src/mixins.mjs), and classes declared in functions (src/local-classes.mjs). The compiler edits
// the sources, builds the program again from the edited text (TypeScript checks it), and
// compiles that program; diagnostics point at the source as written. Modules still load at
// compile time from the source as written (src/const-eval.mjs), so decorators run there.
import { resolve } from 'node:path';
import ts from 'typescript';
import { setEvaluatedTexts } from './const-eval.mjs';
import { lowerDecorators } from './decorators.mjs';
import { lowerMixins } from './mixins.mjs';
import { setRewrittenOrigin } from './js-lane.mjs';
import { applyEdits, blank } from './source-edits.mjs';
import { afterImports, createImporter } from './rewrite-imports.mjs';

const K = ts.SyntaxKind;

// The project modules `entry` imports, directly or not (no declaration files or packages).
function projectModules(program, checker, entry) {
  const files = new Set();
  (function visit(file) {
    if (files.has(file)) return;
    files.add(file);
    for (const statement of file.statements) {
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const target = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
      if (target && ts.isSourceFile(target) && !target.isDeclarationFile && !program.isSourceFileFromExternalLibrary(target)
          && !target.fileName.split(/[\\/]/u).includes('node_modules')) visit(target);
    }
  })(entry);
  return files;
}

export function rewriteClasses(program, entry, host, fail) {
  const checker = program.getTypeChecker();
  const files = projectModules(program, checker, entry);
  const found = { decorators: false, mixins: false };
  for (const file of files) {
    if (!/@|\baccessor\b|\bclass\b/u.test(file.text)) continue;
    (function visit(node) {
      if (ts.isDecorator(node) || node.kind === K.AccessorKeyword) found.decorators = true;
      const moduleConstant = node.parent && ts.isVariableDeclaration(node.parent) && ts.isVariableStatement(node.parent.parent?.parent)
        && ts.isSourceFile(node.parent.parent.parent.parent);
      if (ts.isClassExpression(node) && !moduleConstant
        || ts.isClassDeclaration(node) && !ts.isSourceFile(node.parent)) found.mixins = true;
      if (ts.isHeritageClause(node) && node.types.some(type => !ts.isIdentifier(type.expression)
        && !ts.isPropertyAccessExpression(type.expression))) found.mixins = true;
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!found.decorators && !found.mixins) return undefined;
  const edits = new Map([...files].map(file => [file, []]));
  const runtimeNodes = [];
  const decoratorNodes = [];
  const generatedNames = new Set();
  const erased = new Set();
  // Declarations the rewrite adds (module state for captured variables), which the modules
  // loading at compile time define too.
  const evaluationExtras = new Map();
  let count = 0;
  const fresh = base => {
    let name;
    do name = `${base}_${count++}`; while (generatedNames.has(name) || [...files].some(file => file.locals?.has(ts.escapeLeadingUnderscores(name))));
    generatedNames.add(name);
    return name;
  };
  const importer = createImporter({ checker, files, entry, edits, fresh, fail });
  // Class decorators the mixin lowering replaces by subclasses, and the new names of the classes
  // they decorate.
  const replacements = { decorators: new Set(), names: new Map() };
  lowerMixins({ program, checker, entry, files, fail, edits, fresh, erased, importer, evaluationExtras, replacements });
  if (found.decorators) {
    lowerDecorators({ program, checker, entry, files, fail, edits, runtimeNodes, decoratorNodes, generatedNames, evaluationExtras, importer, fresh,
      replacements });
  }
  for (const file of importer.files()) {
    const at = afterImports(file);
    edits.get(file).push({ start: at, end: at, text: importer.importsOf(file).join('\n') + '\n', order: -2 });
  }
  if (![...edits.values()].some(list => list.length)) return undefined;
  eraseCompileTimeOnly({ checker, entry, files, edits, runtimeNodes, decoratorNodes, erased });

  const texts = new Map();
  for (const [file, list] of edits) {
    if (list.length) texts.set(resolve(file.fileName), { ...applyEdits(file.text, list), source: file, origin: file.fileName });
  }
  if (process.env.TS_TO_RUST_DUMP_REWRITE) for (const item of texts.values()) process.stderr.write(`--- ${item.origin}\n${item.text}\n`);
  const rewrittenHost = Object.create(host);
  rewrittenHost.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const rewritten = texts.get(resolve(fileName));
    if (!rewritten) return host.getSourceFile(fileName, languageVersion, onError, shouldCreate);
    rewritten.sourceFile ??= ts.createSourceFile(fileName, rewritten.text, languageVersion, true, ts.ScriptKind.TS);
    setRewrittenOrigin(rewritten.sourceFile, rewritten);
    return rewritten.sourceFile;
  };
  rewrittenHost.readFile = fileName => texts.get(resolve(fileName))?.text ?? host.readFile(fileName);
  const options = { ...program.getCompilerOptions(), noUnusedLocals: false, noUnusedParameters: false };
  const rewritten = ts.createProgram({ rootNames: program.getRootFileNames(), options, host: rewrittenHost, oldProgram: program });
  setEvaluatedTexts(rewritten, new Map([...texts.values()].filter(item => item.sourceFile)
    .map(item => [item.sourceFile.fileName, item.source.text + '\n' + (evaluationExtras.get(item.source) ?? []).join('\n')])));
  return rewritten;
}

// Module-level functions and constants only decorators use run at compile time only: they are
// erased from the compiled program (an ambient declaration remains, for the imports naming
// them). A function or constant run-time code uses (including the functions decorators return,
// which become members) stays.
function eraseCompileTimeOnly({ checker, entry, files, edits, runtimeNodes, decoratorNodes, erased }) {
  const candidates = new Map();
  for (const file of files) {
    for (const statement of file.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
        candidates.set(checker.getSymbolAtLocation(statement.name), statement);
      } else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
          && ts.isIdentifier(statement.declarationList.declarations[0].name)
          && !statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword)) {
        candidates.set(checker.getSymbolAtLocation(statement.declarationList.declarations[0].name), statement);
      }
    }
  }
  const owners = new Map([...candidates].map(([symbol, statement]) => [statement, symbol]));
  const runtime = new Set(runtimeNodes);
  const decorators = new Set(decoratorNodes);
  const edges = new Map();
  const roots = new Set();
  const decorated = new Set();
  for (const file of files) {
    (function visit(node, owner) {
      if (runtime.has(node)) owner = 'runtime';
      else if (decorators.has(node)) owner = 'decorator';
      else if (owners.has(node) && owner === 'runtime') owner = owners.get(node);
      if (erased.has(node)) return;
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)
          && !ts.isImportClause(node.parent) && !ts.isNamespaceImport(node.parent)) {
        let symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        if (symbol && candidates.has(symbol) && !(owners.get(candidates.get(symbol)) === symbol && inName(node, candidates.get(symbol)))) {
          if (owner === 'runtime') roots.add(symbol);
          else if (owner === 'decorator') decorated.add(symbol);
          else {
            if (!edges.has(owner)) edges.set(owner, new Set());
            edges.get(owner).add(symbol);
          }
        }
      }
      ts.forEachChild(node, child => visit(child, owner));
    })(file, 'runtime');
  }
  // The entry's exports are the program's interface: they stay.
  const entrySymbol = checker.getSymbolAtLocation(entry);
  for (const item of entrySymbol ? checker.getExportsOfModule(entrySymbol) : []) {
    roots.add(item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item);
  }
  const closure = start => {
    const seen = new Set();
    const stack = [...start];
    while (stack.length) {
      const symbol = stack.pop();
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      for (const next of edges.get(symbol) ?? []) stack.push(next);
    }
    return seen;
  };
  const live = closure(roots);
  for (const symbol of closure(decorated)) {
    if (live.has(symbol) || !candidates.has(symbol)) continue;
    const statement = candidates.get(symbol);
    if (erased.has(statement)) continue;
    const file = statement.getSourceFile();
    const exported = statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
    const text = ts.isFunctionDeclaration(statement)
      ? `${exported}declare function ${statement.name.text}(...__tsr_args: any[]): any;`
      : `${exported}declare const ${statement.declarationList.declarations[0].name.text}: any;`;
    // Overload signatures go with the implementation.
    for (const declaration of symbol.declarations ?? []) {
      if (declaration !== statement && ts.isFunctionDeclaration(declaration) && !declaration.body) {
        edits.get(file).push(blank(file.text, declaration.getStart(file), declaration.end));
      }
    }
    edits.get(file).push({ start: statement.getStart(file), end: statement.end, text });
  }
}

function inName(node, statement) {
  const name = ts.isFunctionDeclaration(statement) ? statement.name : statement.declarationList.declarations[0].name;
  return node === name;
}
