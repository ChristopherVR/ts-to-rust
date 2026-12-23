// `import { stdin, stdout } from 'node:process'` (also renamed, as node:readline/promises's
// examples write it): each use becomes `process.stdin`, `process.stdout` or `process.stderr`.
import ts from 'typescript';

const STREAMS = new Set(['stdin', 'stdout', 'stderr']);

export const PROCESS_STREAM_IMPORT = /\bimport\s*\{[^}]*\bstd(?:in|out|err)\b[^}]*\}\s*from\s*['"](?:node:)?process['"]/u;

export function lowerProcessImports({ checker, file, override }) {
  // A module with a `process` of its own keeps its imports, which are then refused.
  if (file.identifiers?.has('process') && declaresProcess(file)) return;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || !/^(?:node:)?process$/u.test(statement.moduleSpecifier.text) || statement.attributes) continue;
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (!clause || clause.isTypeOnly || clause.name || !named || !ts.isNamedImports(named)
        || !named.elements.every(element => STREAMS.has((element.propertyName ?? element.name).text))) continue;
    const imported = new Map(named.elements.map(element => [checker.getSymbolAtLocation(element.name),
      (element.propertyName ?? element.name).text]));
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
    override(statement, () => 'export {};');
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
