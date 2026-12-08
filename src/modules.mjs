import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import ts from 'typescript';

const K = ts.SyntaxKind;
const importPath = /^[A-Za-z0-9_@.\/-]+$/u;
const relativePath = /^\.\.?\//u;

function matchesAlias(path, pattern) {
  const star = pattern.indexOf('*');
  return star < 0 ? path === pattern : path.startsWith(pattern.slice(0, star))
    && path.endsWith(pattern.slice(star + 1))
    && path.length >= pattern.length - 1;
}

function insideDirectory(root, candidate) {
  const name = relative(root, candidate);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

export function discoverModules(source, checker, paths, project, fail) {
  const numbers = new Map();
  const pending = new Set();
  const namespaceImports = new Set();
  const dependencies = new Map();
  const rootPath = project && realpathSync(dirname(project));

  function visitDependency(specifier, owner) {
    if (!ts.isStringLiteral(specifier) || !importPath.test(specifier.text) || isAbsolute(specifier.text)) {
      fail(specifier ?? owner, 'dependency must be a static source module specifier');
    }
    const name = specifier.text;
    if (!relativePath.test(name) && !Object.keys(paths ?? {}).some(pattern => matchesAlias(name, pattern))) {
      fail(specifier, 'bare dependency requires an explicit tsconfig paths alias: ' + name);
    }
    const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    if (!target || target.isDeclarationFile || !/\.(?:ts|mts|cts)$/u.test(target.fileName)
        || target.fileName.split(/[\\/]/u).includes('node_modules')) {
      fail(specifier, 'dependency must resolve to local TypeScript source: ' + name);
    }
    if (rootPath && !insideDirectory(rootPath, realpathSync(target.fileName))) {
      fail(specifier, 'dependency resolves outside the selected project: ' + name);
    }
    if (pending.has(target)) fail(specifier, 'cyclic value imports/re-exports are unsupported: ' + name);
    dependencies.set(specifier, target);
    visit(target);
  }

  function visit(module) {
    if (numbers.has(module)) return;
    numbers.set(module, numbers.size);
    pending.add(module);
    for (const statement of module.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.isTypeOnly) continue;
        if (!clause?.namedBindings || clause.name || statement.attributes) {
          fail(statement, 'default imports, module attributes, and side-effect-only imports are unsupported');
        }
        const bindings = clause.namedBindings;
        if (ts.isNamespaceImport(bindings)) {
          const symbol = checker.getSymbolAtLocation(bindings.name);
          if (!symbol) fail(bindings, 'unresolved module namespace');
          namespaceImports.add(symbol);
        }
        visitDependency(statement.moduleSpecifier, statement);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        if (statement.attributes || statement.exportClause && !ts.isNamedExports(statement.exportClause)) {
          fail(statement, 'exporting namespace objects or module attributes is unsupported');
        }
        if (statement.moduleSpecifier) visitDependency(statement.moduleSpecifier, statement);
      }
    }
    pending.delete(module);
  }

  visit(source);
  return { numbers, namespaceImports, dependencies };
}

export function typeOnlyStatement(node) {
  return node.kind === K.InterfaceDeclaration || node.kind === K.TypeAliasDeclaration;
}
