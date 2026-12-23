// `import { stdin, stdout } from 'node:process'` (also renamed, as node:readline/promises's
// examples write it), and the other members that may be taken off `process`: each use becomes
// `process.stdin`, `process.memoryUsage` and so on.
import ts from 'typescript';

// Members that read the same however they were taken: the constant objects and values, and the
// functions Node.js calls without `this`. (`exitCode` and `title` change, and a named import of
// them would keep the value it first had.)
export const PROCESS_MEMBERS = new Set(['stdin', 'stdout', 'stderr', 'argv', 'env', 'platform', 'arch', 'pid', 'ppid',
  'version', 'versions', 'execPath', 'argv0', 'cwd', 'chdir', 'exit', 'uptime', 'hrtime', 'memoryUsage', 'cpuUsage',
  'resourceUsage', 'emitWarning', 'nextTick']);

export const PROCESS_STREAM_IMPORT = /\bimport\s*\{[^}]*\}\s*from\s*['"](?:node:)?process['"]/u;

// Whether `node` names Node.js's `process`: the global, or an import of the whole module.
export function isNodeProcess(node, checker) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  if (!ts.isIdentifier(node)) return false;
  const declarations = checker.getSymbolAtLocation(node)?.declarations;
  if (!declarations?.length) return false;
  const imported = declaration => (ts.isImportClause(declaration) || ts.isNamespaceImport(declaration))
    && /^(?:node:)?process$/u.test((ts.isImportClause(declaration) ? declaration.parent : declaration.parent.parent)
      .moduleSpecifier.text);
  if (declarations.every(imported)) return true;
  return node.text === 'process' && declarations.every(declaration =>
    /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u.test(declaration.getSourceFile().fileName));
}

export function lowerProcessImports({ checker, file, override }) {
  // A module with a `process` of its own keeps its imports, which are then refused.
  if (file.identifiers?.has('process') && declaresProcess(file)) return;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || !/^(?:node:)?process$/u.test(statement.moduleSpecifier.text) || statement.attributes) continue;
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named)
        || !named.elements.every(element => PROCESS_MEMBERS.has((element.propertyName ?? element.name).text))) continue;
    // `argv` is one array in Node.js, where `process.argv` builds a new one each read: it is
    // read once, where it is imported.
    const once = named.elements.filter(element => (element.propertyName ?? element.name).text === 'argv');
    const imported = new Map(named.elements.filter(element => !once.includes(element))
      .map(element => [checker.getSymbolAtLocation(element.name), (element.propertyName ?? element.name).text]));
    (function visit(node) {
      if (node === statement) return;
      if (ts.isShorthandPropertyAssignment(node)) {
        const name = imported.get(checker.getShorthandAssignmentValueSymbol(node));
        if (name) override(node, () => `${node.name.text}: process.${name}`);
        else ts.forEachChild(node, visit);
        return;
      }
      if (ts.isIdentifier(node)) {
        const name = imported.get(checker.getSymbolAtLocation(node));
        if (name) override(node, () => `process.${name}`);
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
    override(statement, () => ['export {};', ...once.map(element => `const ${element.name.text} = process.argv;`)].join(' '));
  }
}

function declaresProcess(file) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node)
        || ts.isClassDeclaration(node) || ts.isBindingElement(node)) && node.name && ts.isIdentifier(node.name)
        && node.name.text === 'process') found = true;
    else ts.forEachChild(node, visit);
  })(file);
  return found;
}
