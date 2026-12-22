// `import fs from 'node:fs'` and `import * as os from 'os'`: the host modules are compiled
// from named imports (src/host.mjs), so a namespace or default import used only through its
// members (`fs.readFileSync`, the type `fs.Stats`) becomes named imports of those members. A
// binding used in any other way is left, and the import is refused as before.
import ts from 'typescript';

const MODULES = new Set(['node:fs', 'fs', 'node:fs/promises', 'fs/promises', 'node:os', 'os', 'node:url', 'url',
  'node:crypto', 'crypto', 'node:buffer', 'buffer', 'node:zlib', 'zlib']);

export const HOST_NAMESPACE_IMPORT = /\bimport\s+(?:type\s+)?(?:\*\s*as\s+[\w$]+|[\w$]+\s*(?:,\s*\{[^}]*\}\s*)?)\s*from\s*['"](?:node:)?(?:fs(?:\/promises)?|os|url|crypto|buffer|zlib|process)['"]/u;

export function lowerHostNamespaces({ checker, file, override }) {
  for (const statement of file.statements) {
    // `import process from 'node:process'` names the global: without it, `process` is the same.
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && /^(?:node:)?process$/u.test(statement.moduleSpecifier.text)
        && statement.importClause?.name?.text === 'process' && !statement.importClause.namedBindings && !statement.attributes) {
      override(statement, () => 'export {};');
      continue;
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || !MODULES.has(statement.moduleSpecifier.text) || statement.attributes) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const named = clause.namedBindings;
    const namespaces = [clause.name, named && ts.isNamespaceImport(named) ? named.name : undefined].filter(Boolean);
    if (!namespaces.length) continue;
    const symbols = new Map(namespaces.map(name => [checker.getSymbolAtLocation(name), name.text]));
    // Each use: the node naming a member, and the member.
    const uses = [];
    let other = false;
    (function visit(node) {
      if (other || node === statement) return;
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (!symbols.has(symbol)) return;
        const parent = node.parent;
        const access = ts.isPropertyAccessExpression(parent) && parent.expression === node && !parent.questionDotToken ? parent
          : ts.isQualifiedName(parent) && parent.left === node ? parent : undefined;
        const written = access && (ts.isBinaryExpression(access.parent) && access.parent.left === access
            && access.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
            && access.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          || ts.isDeleteExpression(access.parent));
        // (A function read without calling it is refused under the name the program gives it.)
        const called = access && (ts.isQualifiedName(access) || !checker.getTypeAtLocation(access).getCallSignatures().length
          || ts.isCallExpression(access.parent) && access.parent.expression === access);
        if (!called || written) {
          other = true;
          return;
        }
        uses.push({ node: access, member: ts.isQualifiedName(access) ? access.right.text : access.name.text,
          local: symbols.get(symbol) });
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
    if (other) continue;
    const elements = named && ts.isNamedImports(named) ? named.elements.map(element => element.getText(file)) : [];
    const added = new Set();
    for (const { node, member, local } of uses) {
      const alias = `__tsr_${local}_${member}`;
      if (!added.has(alias)) {
        added.add(alias);
        elements.push(`${member} as ${alias}`);
      }
      override(node, () => alias);
    }
    override(statement, () => `import { ${elements.join(', ')} } from ${statement.moduleSpecifier.getText(file)};`);
  }
}
