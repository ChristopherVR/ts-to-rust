// The stream runtime of a program whose streams (node:stream, readline, process.stdin, ...)
// are used in several modules: it is one module of its own, `__tsr_node_streams.ts` beside the
// entry, which exports its declarations, and each module imports those it names. One copy
// keeps one `process.stdin`, and it has no statements of the program, so it changes no order
// in which the program's modules run.
import { basename, dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { applyEdits } from './source-edits.mjs';

const NAME = '__tsr_node_streams';
const ADDED = /^__tsr_\w+\.ts$/u;

// What the modules need of the runtime, merged.
export function mergedFamilies(all) {
  const union = key => new Set(all.flatMap(families => [...families[key]]));
  const merged = { files: union('files'), readline: union('readline'), stdin: all.find(families => families.stdin)?.stdin };
  for (const key of ['brotli', 'zlib', 'zstd', 'iterate', 'stdio', 'once']) merged[key] = all.some(families => families[key]);
  return merged;
}

// A module importing one that uses streams may use them too (`for await` of a stream another
// module's function returns): each is lowered, and joins the users when that changes it.
export function lowerConsumers({ checker, files, users, edits, lowerFile }) {
  const using = new Set(users.map(([file]) => file));
  const imports = file => file.statements.some(statement => (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
    && statement.moduleSpecifier && using.has(checker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration));
  for (let grew = true; grew;) {
    grew = false;
    for (const file of files) {
      if (using.has(file) || file.isDeclarationFile || !imports(file)) continue;
      using.add(file);
      grew = true;
      const before = edits.get(file)?.length;
      if (before === undefined) continue;
      const found = lowerFile(file, true);
      if (found && edits.get(file).length > before) users.push([file, found]);
    }
  }
}

// The names `text` declares at its top level.
function declarations(file) {
  const names = [];
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) names.push({ statement, name: declaration.name.text });
    } else if (statement.name) names.push({ statement, name: statement.name.text });
  }
  return names;
}

const parse = (fileName, text) => ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

// Adds the runtime's module to `edits` and imports it from each of `users`.
export function shareRuntime({ entry, users, runtime, edits }) {
  const path = join(dirname(entry.fileName), `${NAME}.ts`).replaceAll('\\', '/');
  const parsed = parse(path, runtime);
  const exported = new Set();
  const marked = new Set();
  const list = [];
  for (const { statement, name } of declarations(parsed)) {
    exported.add(name);
    if (marked.has(statement) || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    marked.add(statement);
    list.push({ start: statement.getStart(parsed), end: statement.getStart(parsed), text: 'export ' });
  }
  // The module is a file the program did not have: its source is the runtime itself.
  const source = parse(path, '');
  edits.set(source, [{ start: 0, end: 0, text: applyEdits(runtime, list).text }]);
  for (const file of users) {
    const changes = edits.get(file);
    const written = parse(file.fileName, applyEdits(file.text, changes).text);
    // Another rewrite may have declared the same ambient operation in this module.
    const own = new Set(declarations(written).map(declaration => declaration.name));
    const used = new Set();
    (function visit(node) {
      if (ts.isIdentifier(node) && exported.has(node.text) && !own.has(node.text)) used.add(node.text);
      ts.forEachChild(node, visit);
    })(written);
    if (!used.size) continue;
    let specifier = relative(dirname(file.fileName), join(dirname(entry.fileName), NAME)).replaceAll('\\', '/');
    if (!specifier.startsWith('.')) specifier = `./${specifier}`;
    const at = afterImports(file);
    changes.push({ start: at, end: at, text: `import { ${[...used].sort().join(', ')} } from '${specifier}';\n`, order: -1 });
  }
}

// A file the program did not have, to add to the edits of a rewrite: named `__tsr_...`, it has no
// text of the program's.
export const addedModule = path => parse(path.replaceAll('\\', '/'), '');

// The source files of a program by name, as its `getSourceFile` finds them. A host made for a
// rewritten program reads through this and not through the program it came from: that would keep
// every earlier program, with all the types its checker made, for as long as the last one.
export function sourceFilesOf(program) {
  const canonical = ts.createGetCanonicalFileName(ts.sys.useCaseSensitiveFileNames);
  const directory = program.getCurrentDirectory();
  const files = new Map(program.getSourceFiles().map(file => [file.path, file]));
  return fileName => files.get(ts.toPath(fileName, directory, canonical));
}

// Has a rebuilt program resolve imports of the modules rewrites added (`__tsr_...`), which no file
// system has: the hosts under `rewritten` resolve modules against the files that exist.
export function serveAddedModules(rewritten, host, texts, program) {
  const added = new Map();
  for (const path of [...program?.getSourceFiles().map(file => file.fileName) ?? [], ...texts.keys()]) {
    if (ADDED.test(basename(path))) added.set(basename(path, '.ts'), path.replaceAll('\\', '/'));
  }
  if (!added.size) return;
  const inner = host.resolveModuleNameLiterals?.bind(host) ?? ((literals, containingFile, redirected, options) =>
    literals.map(literal => ts.resolveModuleName(literal.text, containingFile, options, host, undefined, redirected)));
  // (The functions below do not name the program, which would keep it.)
  const exists = program ? rewritten.fileExists : name => host.fileExists(name);
  rewritten.fileExists = fileName => texts.has(resolve(fileName)) || exists(fileName);
  rewritten.resolveModuleNameLiterals = (literals, containingFile, ...rest) => {
    const found = inner(literals, containingFile, ...rest);
    return literals.map((literal, index) => added.has(basename(literal.text))
      ? { resolvedModule: { resolvedFileName: added.get(basename(literal.text)), extension: ts.Extension.Ts, isExternalLibraryImport: false } }
      : found[index]);
  };
}
