import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import ts from 'typescript';
import { isCompiledPackageFile } from './js-lane.mjs';
import { allowlistedPackages, insideDirectory } from './package-resolution.mjs';

const K = ts.SyntaxKind;
const importPath = /^#?[A-Za-z0-9_@.\/-]+$/u;
const relativePath = /^\.\.?\//u;

function matchesAlias(path, pattern) {
  const star = pattern.indexOf('*');
  return star < 0 ? path === pattern : path.startsWith(pattern.slice(0, star))
    && path.endsWith(pattern.slice(star + 1))
    && path.length >= pattern.length - 1;
}

export function discoverModules(source, program, project, allowPackages, fail, compilePackages = [], units) {
  const checker = units ? units.checker : program.getTypeChecker();
  const { paths } = program.getCompilerOptions();
  const packages = allowlistedPackages(program, project, allowPackages);
  const numbers = new Map();
  const pending = new Set();
  const namespaceImports = new Set();
  const dependencies = new Map();
  const rootPath = project && realpathSync(dirname(project));

  function visitDependency(specifier, owner, require = false) {
    if (!require && owner.getSourceFile().fileName.endsWith('.cts')) {
      fail(owner, 'CommonJS dependencies must use static TypeScript import = require');
    }
    if (!ts.isStringLiteral(specifier) || !importPath.test(specifier.text) || isAbsolute(specifier.text)) {
      fail(specifier ?? owner, 'dependency must be a static source module specifier');
    }
    const name = specifier.text;
    const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    const reject = message => fail(specifier, message + ': ' + name);
    const relative = relativePath.test(name);
    const from = units?.packageOf(owner.getSourceFile());
    const into = target && units?.packageOf(target);
    if (from || into) {
      // A TypeScript package compiled from its own source (--package-source): the program
      // imports it through its declaration surface (the checker maps that to the package's
      // source), and the package imports only its own files, by relative paths.
      if (from && (from !== into || !relative)) reject(`a package compiled from source imports only its own files (${from.name})`);
      if (!target || target.isDeclarationFile || !/\.(?:ts|mts|cts)$/u.test(target.fileName)) {
        reject('package dependency must resolve to TypeScript source');
      }
      if (!require && target.fileName.endsWith('.cts')) {
        reject('ESM loading of CommonJS is unsupported; use a static TypeScript import = require');
      }
      if (pending.has(target)) fail(specifier, 'cyclic value imports/re-exports are unsupported: ' + name);
      dependencies.set(specifier, target);
      visit(target);
      return;
    }
    if (target && isCompiledPackageFile(target)) {
      // A JavaScript package compiled from source (--compile-package), already checked.
      if (!(relative && isCompiledPackageFile(owner.getSourceFile())) && !compilePackages.includes(name)) {
        reject('compiled JavaScript packages are imported by their package name');
      }
    } else if (name.startsWith('#')) {
      packages.projectImport(specifier, target, reject);
    } else if (!(relative && packages.contains(specifier, target, reject))
        && !packages.claim(specifier, target, reject)) {
      if (!relative && !Object.keys(paths ?? {}).some(pattern => matchesAlias(name, pattern))) {
        reject('bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package');
      }
      if (!target || target.isDeclarationFile || !/\.(?:ts|mts|cts)$/u.test(target.fileName)
          || target.fileName.split(/[\\/]/u).includes('node_modules')) {
        reject('dependency must resolve to local TypeScript source');
      }
      if (rootPath && !insideDirectory(rootPath, realpathSync(target.fileName))) {
        reject('dependency resolves outside the selected project');
      }
    }
    if (require && (!target.fileName.endsWith('.cts') || relative && !name.endsWith('.cjs'))) {
      reject('static require must resolve to checked .cts source; use a .cjs runtime extension for relative imports');
    }
    if (!require && target.fileName.endsWith('.cts')) {
      reject('ESM loading of CommonJS is unsupported; use a static TypeScript import = require');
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
      if (ts.isImportEqualsDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        const reference = statement.moduleReference;
        if (!ts.isExternalModuleReference(reference) || statement.modifiers?.length) {
          fail(statement, 'expected a non-exported static TypeScript import = require');
        }
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (!symbol) fail(statement, 'unresolved CommonJS import');
        visitDependency(reference.expression, statement, true);
        namespaceImports.add(symbol);
      } else if (ts.isImportDeclaration(statement)) {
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
