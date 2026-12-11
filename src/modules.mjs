import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import ts from 'typescript';
import { isCompiledPackageFile } from './js-lane.mjs';
import { allowlistedPackages, insideDirectory, splitPackage } from './package-resolution.mjs';

const K = ts.SyntaxKind;
const importPath = /^#?[A-Za-z0-9_@.\/-]+$/u;
const relativePath = /^\.\.?\//u;

function matchesAlias(path, pattern) {
  const star = pattern.indexOf('*');
  return star < 0 ? path === pattern : path.startsWith(pattern.slice(0, star))
    && path.endsWith(pattern.slice(star + 1))
    && path.length >= pattern.length - 1;
}

export function discoverModules(source, program, project, allowPackages, fail, compilePackages = [], units, interop, isHostModule) {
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
    if ((from || into) && !(target && isCompiledPackageFile(target))) {
      // A TypeScript package compiled from its own source (--package-source): the program, and
      // other such packages, import it by name through its declaration surface (the checker
      // maps that to the package's source); a package imports its own files by relative paths.
      if (from && (from === into ? !relative : relative || !into || splitPackage(name)?.name !== into.name)) {
        reject(`a package compiled from source imports its own files by relative paths and other packages by name (${from.name})`);
      }
      if (!target || target.isDeclarationFile || !/\.(?:ts|mts|cts)$/u.test(target.fileName)) {
        reject('package dependency must resolve to TypeScript source');
      }
      if (!require && target.fileName.endsWith('.cts')) {
        reject('ESM loading of CommonJS is unsupported; use a static TypeScript import = require');
      }
      dependencies.set(specifier, target);
      if (pending.has(target)) cycle(target);
      else visit(target);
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
    dependencies.set(specifier, target);
    if (pending.has(target) && (require || target.fileName.endsWith('.cts'))) {
      // `require` of a module still loading returns its partial exports object.
      fail(specifier, 'cyclic value imports through CommonJS require are unsupported: ' + name);
    }
    if (pending.has(target)) cycle(target);
    else visit(target);
  }

  // Import cycles. ES modules allow them: a module's bindings exist before it runs, and a
  // reference to a binding of a module that has not run yet throws (TDZ). Compiled modules
  // have no load-time order (functions are items, module data is built on first use), so a
  // cycle compiles exactly when no module of it reads a binding of another module of the
  // cycle while it loads: functions may call each other freely.
  const stack = [];
  const component = new Map();
  function cycle(target) {
    const members = stack.slice(stack.indexOf(target));
    const merged = new Set(members.flatMap(member => [...(component.get(member) ?? [member])]));
    for (const member of merged) component.set(member, merged);
  }

  // Fails at the first load-time reference from `module` to a binding of another module of its
  // cycle: in top-level code, variable initializers (a function or arrow initializer is not
  // run), class heritage and static members, reached through the module's own functions and
  // classes that load-time code mentions.
  function checkCycle(module, members) {
    const seen = new Set();
    const importedFrom = symbol => {
      const declaration = symbol?.declarations?.[0];
      let statement = declaration;
      while (statement && !ts.isImportDeclaration(statement) && !ts.isImportEqualsDeclaration(statement)) statement = statement.parent;
      if (!statement) return undefined;
      const specifier = ts.isImportDeclaration(statement) ? statement.moduleSpecifier : statement.moduleReference.expression;
      const target = dependencies.get(specifier);
      return target && members.has(target) && target !== module ? specifier.text : undefined;
    };
    function scan(node) {
      if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const from = symbol && symbol.flags & ts.SymbolFlags.Alias && importedFrom(symbol);
        if (from) {
          fail(node, `module initialization reads ${node.text} from ${from}, which is part of an import cycle and may not be initialized yet (a TDZ error in JavaScript); cyclic imports are supported when only functions use them`);
        }
        // The module's own functions and classes run (or are defined) with this code.
        for (const declaration of symbol?.declarations ?? []) {
          if (declaration.getSourceFile() !== module || seen.has(declaration)) continue;
          if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)
              || ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(declaration.initializer)) {
            seen.add(declaration);
            scan(declaration);
          }
        }
        return;
      }
      ts.forEachChild(node, scan);
    }
    for (const statement of module.statements) {
      if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isExportDeclaration(statement)
          || ts.isFunctionDeclaration(statement) || typeOnlyStatement(statement)) continue;
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const init = declaration.initializer;
          if (init && !(ts.isArrowFunction(init) || ts.isFunctionExpression(init))) scan(init);
        }
        continue;
      }
      if (ts.isClassDeclaration(statement)) {
        for (const clause of statement.heritageClauses ?? []) {
          if (clause.token === K.ExtendsKeyword) clause.types.forEach(type => scan(type.expression));
        }
        for (const member of statement.members) {
          const isStatic = ts.isClassStaticBlockDeclaration(member) || member.modifiers?.some(m => m.kind === K.StaticKeyword);
          if (member.name && ts.isComputedPropertyName(member.name)) scan(member.name);
          if (isStatic && (ts.isPropertyDeclaration(member) || ts.isClassStaticBlockDeclaration(member))) scan(member);
        }
        continue;
      }
      scan(statement);
    }
  }

  function visit(module) {
    if (numbers.has(module)) return;
    checkModuleSyntax(module, fail);
    numbers.set(module, numbers.size);
    pending.add(module);
    stack.push(module);
    for (const statement of module.statements) {
      if (ts.isImportEqualsDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        const reference = statement.moduleReference;
        if (ts.isExternalModuleReference(reference) && ts.isStringLiteral(reference.expression)
            && interop?.interopName(reference.expression.text)) {
          fail(statement, 'import = require of an interop package is unsupported; use an import declaration');
        }
        if (!ts.isExternalModuleReference(reference) || statement.modifiers?.length) {
          fail(statement, 'expected a non-exported static TypeScript import = require');
        }
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (!symbol) fail(statement, 'unresolved CommonJS import');
        visitDependency(reference.expression, statement, true);
        namespaceImports.add(symbol);
      } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
          && isHostModule?.(statement.moduleSpecifier.text)) {
        // A Node.js built-in module the host platform layer provides (src/host.mjs): its
        // functions lower to host operations where they are called.
        const clause = statement.importClause;
        if (!clause?.isTypeOnly && (!clause?.namedBindings || clause.name || !ts.isNamedImports(clause.namedBindings)
            || statement.attributes)) {
          fail(statement, `import named functions of ${statement.moduleSpecifier.text} (import { readFileSync } from 'node:fs')`);
        }
        continue;
      } else if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
          && interop?.importStatement(statement, fail)) {
        // A package kept as JavaScript (--interop-package): not a module of the program.
        continue;
      } else if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.isTypeOnly) {
          // A class imported as a type only (`import type { C }`) still needs its module: values
          // of the type are instances whose methods and accessors are compiled there.
          if (importsClass(clause)) visitDependency(statement.moduleSpecifier, statement);
          continue;
        }
        if (!clause || statement.attributes) {
          fail(statement, 'module attributes and side-effect-only imports are unsupported');
        }
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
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
    stack.pop();
  }

  function importsClass(clause) {
    const bindings = clause.namedBindings;
    const names = [...clause.name ? [clause.name] : [],
      ...bindings && ts.isNamedImports(bindings) ? bindings.elements.map(element => element.name) : []];
    return names.some(name => {
      const symbol = checker.getSymbolAtLocation(name);
      const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return Boolean(target && target.flags & ts.SymbolFlags.Class);
    });
  }

  visit(source);
  for (const [module, members] of component) checkCycle(module, members);
  return { numbers, namespaceImports, dependencies };
}

// Module-level constructs whose JavaScript behavior depends on the host's module loader, which
// compiled code does not have: modules are linked at compile time, functions are items and
// module data is computed at compile time or built on first use (see docs/modules/resolution.md).
function checkModuleSyntax(module, fail) {
  (function scan(node, inFunction) {
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      const [specifier] = node.arguments;
      if (!specifier || !ts.isStringLiteralLike(specifier) || node.arguments.length > 1) {
        fail(node, 'dynamic import() needs one string literal specifier; a computed specifier cannot be linked at compile time');
      }
      // Node settles import() after a number of its loader's own jobs (Node 24: 8 for a loaded
      // module, 11 for a new one; a bundle's Promise.resolve().then(...): 2), so no exact order
      // relative to the program's other jobs exists to reproduce.
      fail(node, 'dynamic import() is unsupported: when its promise settles relative to other promise jobs depends on '
        + 'the host module loader (its version and whether the program is bundled); import the module statically');
    }
    if (ts.isMetaProperty(node) && node.keywordToken === K.ImportKeyword) {
      fail(node, 'import.meta is unsupported: compiled code has no module URL or loader (import.meta.url '
        + 'would name the source file on the machine that ran it)');
    }
    if (!inFunction && (ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier)) {
      fail(node, 'top-level await is unsupported: compiled modules have no run-time initialization to suspend '
        + '(module data is computed at compile time or built on first use); await inside an async function');
    }
    ts.forEachChild(node, child => scan(child, inFunction || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)));
  })(module, false);
}

export function typeOnlyStatement(node) {
  return node.kind === K.InterfaceDeclaration || node.kind === K.TypeAliasDeclaration;
}
