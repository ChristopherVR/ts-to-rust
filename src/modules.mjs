import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { jsonAttributes, jsonOrigin } from './json-modules.mjs';
import { importMetaField, moduleLocationValue, wholeImportsOnly } from './host.mjs';
import { isCompiledPackageFile, setRewrittenOrigin } from './js-lane.mjs';
import { applyEdits } from './source-edits.mjs';
import { allowlistedPackages, insideDirectory, splitPackage } from './package-resolution.mjs';

const K = ts.SyntaxKind;
const importPath = /^#?[A-Za-z0-9_@.\/-]+$/u;
const relativePath = /^\.\.?\//u;

// The two-argument ESM resolver needs a Node startup flag. Run one fixed
// script for all import.meta.resolve calls in a linking pass, passing only data on
// stdin. Unlike require.resolve, this follows the import condition.
const resolveScript = `
  import { readFileSync } from 'node:fs';
  const requests = JSON.parse(readFileSync(0, 'utf8'));
  const results = requests.map(([specifiers, parent]) => specifiers.map(specifier => {
    try { return { url: import.meta.resolve(specifier, parent) }; }
    catch (error) { return { error: error.code || error.name }; }
  }));
  process.stdout.write(JSON.stringify(results));
`;

function resolveSpecifiers(requests, fail) {
  if (!requests.length) return;
  const result = spawnSync(process.execPath, ['--experimental-import-meta-resolve', '--input-type=module', '--eval', resolveScript], {
    input: JSON.stringify(requests.map(({ specifiers, node }) => [specifiers, pathToFileURL(node.getSourceFile().fileName).href])),
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    fail(requests[0].node, 'cannot run the Node ESM resolver: ' + (result.error?.message ?? result.stderr.trim()));
  }
  const results = JSON.parse(result.stdout);
  for (const [index, { node, specifiers, constant, edits }] of requests.entries()) {
    const urls = results[index].map(({ url, error }, i) => {
      if (error) fail(node, 'import.meta.resolve would throw for this specifier (' + error + '): ' + JSON.stringify(specifiers[i]));
      return JSON.stringify(url);
    });
    if (constant) {
      edits.push({ start: node.getStart(), end: node.end, text: '(' + urls[0] + ')' });
      continue;
    }
    // Replace only the callee. Even a single literal type can come from
    // a call that changes state, suspends or throws before returning.
    const branches = specifiers.slice(0, -1).map((specifier, i) =>
      'if (_path === ' + JSON.stringify(specifier) + ') return ' + urls[i] + '; ');
    const file = node.getSourceFile();
    let name = '__tsr_resolve' + index;
    while (file.text.includes(name)) name += '_';
    edits.push({ start: node.expression.getStart(), end: node.expression.end, text: name });
    edits.push({ start: file.end, end: file.end,
      text: '\nfunction ' + name + '(_path: string): string { ' + branches.join('') + 'return ' + urls.at(-1) + '; }\n' });
  }
}

// Keep location fields as ordinary string constants. Only erase a resolver
// binding when all uses are calls, typeof checks or further local aliases.
function metaBinding(statement, checker, isResolver) {
  const list = statement.declarationList;
  if (!(list.flags & ts.NodeFlags.Const) || list.flags & ts.NodeFlags.Using || list.declarations.length !== 1 || statement.modifiers?.length) return;
  const { name, initializer } = list.declarations[0];
  if (!initializer) return;
  const value = ts.skipParentheses(initializer);
  if (ts.isIdentifier(name) && isResolver(value)) return { aliases: [name], text: ';' };
  // `const meta = import.meta`: its reads are `import.meta`'s.
  if (ts.isIdentifier(name) && ts.isMetaProperty(value) && value.keywordToken === K.ImportKeyword) {
    return { aliases: [], meta: name, text: ';' };
  }
  function location(id, key, type = 'string') {
    const path = moduleLocationValue(statement.getSourceFile().fileName, key);
    return `const ${id.getText()}: ${type} = ${JSON.stringify(path)};`;
  }
  if (ts.isIdentifier(name)) {
    const direct = importMetaField(value);
    if (direct === 'main') return;
    if (direct) return { aliases: [], text: location(name, direct, list.declarations[0].type?.getText()) };
    return;
  }
  if (!ts.isMetaProperty(value) || value.keywordToken !== K.ImportKeyword || !ts.isObjectBindingPattern(name)) return;
  const aliases = [];
  const fields = [];
  for (const field of name.elements) {
    if (field.initializer || field.dotDotDotToken || !ts.isIdentifier(field.name)) return;
    const property = field.propertyName ?? field.name;
    const key = ts.isComputedPropertyName(property) ? modulePropertyKey(checker, property.expression) : property.text;
    if (key === 'resolve') aliases.push(field.name);
    else if (['url', 'dirname', 'filename'].includes(key)) fields.push(location(field.name, key));
    else return;
  }
  return { aliases, text: fields.join(' ') || ';' };
}

// Node's ERR_MODULE_NOT_FOUND for an alternative of a finite import path: a plain relative
// path that names no file or directory (nor a module TypeScript resolves) when the program is
// compiled. Its message names the absolute path and the importing file, as Node's loader does
// (the program's modules are linked when it is compiled, so the files are those of that time).
function missingModule(path, importer, options) {
  if (!/^\.\.?\/[^?#%\\]*[^/?#%\\.]$/u.test(path)) return undefined;
  if (ts.resolveModuleName(path, importer, options, ts.sys).resolvedModule) return undefined;
  const url = new URL(path, pathToFileURL(resolve(importer)));
  const file = fileURLToPath(url);
  if (existsSync(file)) return undefined;
  return { path, message: `Cannot find module '${file}' imported from ${resolve(importer)}`, url: url.href };
}

// The strings a path expression can be: those of a finite union of string literal types, or
// of a template (or `+`) whose parts are, each part's value converted as ToString does
// (`\`./${name}.js\`` with `name: 'a' | 'b'`, which TypeScript types as `string`). A constant
// alias is followed to its initializer, which ran once with those values.
const MAXIMUM_CHOICES = 256;
function importChoices(checker, argument) {
  const found = finiteStrings(checker, argument, new Set());
  return found && [...new Set(found)];
}
function finiteStrings(checker, node, seen) {
  node = ts.skipParentheses(node);
  const literals = literalStrings(checker.getTypeAtLocation(node));
  if (literals) return literals;
  if (ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    let texts = [node.head.text];
    for (const span of node.templateSpans) {
      const parts = finiteStrings(checker, span.expression, seen);
      if (!parts || texts.length * parts.length > MAXIMUM_CHOICES) return undefined;
      texts = texts.flatMap(text => parts.map(part => text + part + span.literal.text));
    }
    return texts;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
    // String concatenation only: a number on both sides would add.
    const stringy = part => checker.getTypeAtLocation(part).flags & ts.TypeFlags.StringLike;
    if (!stringy(node.left) && !stringy(node.right)) return undefined;
    const left = finiteStrings(checker, node.left, seen);
    const right = left && finiteStrings(checker, node.right, seen);
    if (!right || left.length * right.length > MAXIMUM_CHOICES) return undefined;
    return left.flatMap(a => right.map(b => a + b));
  }
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration || seen.has(declaration) || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
        || !declaration.initializer || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) || declaration.type
        || declaration.getSourceFile() !== node.getSourceFile() || declaration.end >= node.pos) return undefined;
    seen.add(declaration);
    return finiteStrings(checker, declaration.initializer, seen);
  }
  return undefined;
}
// The values of a finite union of string, number, bigint, boolean, null and undefined literal
// types, as strings.
function literalStrings(type) {
  const parts = type.isUnion() ? type.types : [type];
  if (parts.length > MAXIMUM_CHOICES) return undefined;
  const texts = [];
  for (const part of parts) {
    if (part.isStringLiteral()) texts.push(part.value);
    else if (part.isNumberLiteral()) texts.push(String(part.value));
    else if (part.flags & ts.TypeFlags.BigIntLiteral) texts.push((part.value.negative ? '-' : '') + part.value.base10Value);
    else if (part.flags & ts.TypeFlags.BooleanLiteral) texts.push(part.intrinsicName);
    else if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) texts.push(part.flags & ts.TypeFlags.Null ? 'null' : 'undefined');
    else return undefined;
  }
  return texts;
}

// TypeScript only links import() with a literal operand. Fold side-effect-free
// strings before lowering so the checker also sees the target's real exports.
export function linkConstantImports(program, host, fail) {
  const replacements = new Map();
  const scanned = new Set();
  const linkedHost = Object.create(host);
  linkedHost.readFile = name => replacements.get(resolve(name))?.text ?? host.readFile(name);
  linkedHost.getSourceFile = (name, version, ...args) => {
    const item = replacements.get(resolve(name));
    if (!item) return host.getSourceFile(name, version, ...args);
    if (!item.file) {
      item.file = ts.createSourceFile(name, item.text, version, true, ts.ScriptKind.TS);
      setRewrittenOrigin(item.file, item);
    }
    return item.file;
  };
  // New targets can themselves contain imports of local string constants.
  for (;;) {
    const before = replacements.size;
    const pending = new Map();
    const requests = [];
    const checker = program.getTypeChecker();
    for (const file of program.getSourceFiles()) {
      if (file.isDeclarationFile || scanned.has(file.fileName) || isCompiledPackageFile(file)
          || program.isSourceFileFromExternalLibrary(file) || !file.text.includes('import')) continue;
      scanned.add(file.fileName);
      const edits = [];
      const strings = new Map();
      const paths = new Set();
      function literal(node) {
        if (ts.isStringLiteralLike(node)) return node.text;
        if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
          return literal(node.expression);
        }
        if (ts.isIdentifier(node)) {
          const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
          if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || decl.getSourceFile() !== file
              || !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer || decl.end >= node.pos) return undefined;
          if (!strings.has(decl)) strings.set(decl, literal(decl.initializer));
          return strings.get(decl);
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
          const a = literal(node.left), b = literal(node.right);
          if (a !== undefined && b !== undefined && a.length + b.length <= 4096) return a + b;
        }
        if (ts.isTemplateExpression(node)) {
          let text = node.head.text;
          for (const span of node.templateSpans) {
            const part = literal(span.expression);
            if (part === undefined || text.length + part.length + span.literal.text.length > 4096) return undefined;
            text += part + span.literal.text;
          }
          return text;
        }
      }
      // Find aliases before rewriting calls. In particular, erasing a binding
      // must not let an earlier reference silently select an outer binding.
      const resolvers = new Map();
      const metaObjects = new Map();
      const metaStatements = new Set();
      (function collect(node) {
        if (ts.isVariableStatement(node)) {
          const binding = metaBinding(node, checker, isResolver);
          if (binding) {
            for (const alias of binding.aliases) resolvers.set(checker.getSymbolAtLocation(alias), node);
            if (binding.meta) metaObjects.set(checker.getSymbolAtLocation(binding.meta), node);
            metaStatements.add(node);
            edits.push({ start: node.getStart(file), end: node.end, text: binding.text });
            return;
          }
        }
        ts.forEachChild(node, collect);
      })(file);
      function isResolver(expression) {
        const target = ts.skipParentheses(expression);
        if (importMetaField(target) === 'resolve') return true;
        if (ts.isPropertyAccessExpression(target) && target.name.text === 'resolve' && ts.isIdentifier(target.expression)
            && metaObjects.has(checker.getSymbolAtLocation(target.expression))) return true;
        if (!resolvers.size || !ts.isIdentifier(target)) return false;
        const statement = resolvers.get(checker.getSymbolAtLocation(target));
        if (statement && statement.end > target.pos) fail(target, 'import.meta.resolve alias used before its declaration');
        return Boolean(statement);
      }
      (function scan(node) {
        if (metaStatements.has(node)) return;
        if (resolvers.size && ts.isIdentifier(node)) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : ts.isExportSpecifier(node.parent) ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
          if (resolvers.has(symbol)) fail(node, 'import.meta.resolve alias cannot escape its local calls');
        }
        if (metaObjects.size && ts.isIdentifier(node)) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : ts.isExportSpecifier(node.parent) ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
          const declared = metaObjects.get(symbol);
          if (declared) {
            const parent = node.parent;
            if (!(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) || parent.expression !== node) {
              fail(node, 'an import.meta alias can only be read for url, dirname, filename, main or resolve');
            }
            if (declared.end > node.pos) fail(node, 'import.meta alias used before its declaration');
            edits.push({ start: node.getStart(file), end: node.end, text: 'import.meta' });
            return;
          }
        }
        if (ts.isTypeOfExpression(node) && isResolver(node.expression)) {
          edits.push({ start: node.getStart(file), end: node.end, text: '("function")' });
          return;
        }
        if (ts.isCallExpression(node) && isResolver(node.expression)) {
          const arg = node.arguments.length === 1 && node.arguments[0];
          const specifier = arg && literal(arg);
          const constant = typeof specifier === 'string';
          const specifiers = constant ? [specifier] : arg && !ts.isSpreadElement(arg) && importChoices(checker, arg);
          if (!specifiers?.length) fail(node, 'import.meta.resolve needs one constant string or a finite union of string literals');
          requests.push({ node, specifiers, constant, edits });
          if (!constant) scan(arg);
          return;
        }
        if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword && node.arguments.length === 1) {
          const arg = node.arguments[0];
          if (!ts.isStringLiteral(arg)) {
            const text = literal(arg);
            if (text !== undefined) edits.push({ start: arg.getStart(file), end: arg.end, text: JSON.stringify(text) });
            else {
              for (const path of importChoices(checker, arg) ?? []) {
                if (!missingModule(path, file.fileName, program.getCompilerOptions())) paths.add(path);
              }
            }
          }
        }
        ts.forEachChild(node, scan);
      })(file);
      if (paths.size) {
        // Type-only edges let TypeScript resolve each candidate in the caller's
        // project without turning a lazy load into a static dependency.
        let name = '__tsr_import_paths';
        while (file.text.includes(name)) name += '_';
        const types = [...paths].map(path => 'typeof import(' + JSON.stringify(path) + ')');
        edits.push({ start: file.end, end: file.end, text: '\ntype ' + name + ' = [' + types.join(', ') + '];\n' });
      }
      pending.set(file, edits);
    }
    resolveSpecifiers(requests, fail);
    for (const [file, edits] of pending) {
      if (edits.length) replacements.set(resolve(file.fileName), { ...applyEdits(file.text, edits), source: file, origin: file.fileName });
    }
    if (before === replacements.size) return { program, host: before ? linkedHost : host };
    program = ts.createProgram({ rootNames: program.getRootFileNames(), host: linkedHost, oldProgram: program,
      options: { ...program.getCompilerOptions(), noUnusedLocals: false } });
  }
}

// A literal type alone is insufficient here. Linking a namespace or tuple
// position removes the key expression, so never fold a call or a mutable read.
function modulePropertyKey(checker, expr) {
  let node = ts.skipOuterExpressions(expr);
  while (ts.isIdentifier(node)) {
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer
        || !(decl.parent.flags & ts.NodeFlags.Const) || decl.getSourceFile() !== node.getSourceFile()
        || decl.end >= node.pos) return;
    node = ts.skipOuterExpressions(decl.initializer);
  }
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
}

export function namespaceBindingKey(checker, element, fail) {
  const key = element.propertyName ?? element.name;
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
  const name = ts.isComputedPropertyName(key) ? modulePropertyKey(checker, key.expression) : undefined;
  if (name === undefined) fail(key, 'a namespace binding needs a constant export key');
  return name;
}

export function namespaceAccessKey(checker, member) {
  if (ts.isPropertyAccessExpression(member)) return member.name.text;
  if (ts.isElementAccessExpression(member)) return modulePropertyKey(checker, member.argumentExpression);
}

function matchesAlias(path, pattern) {
  const star = pattern.indexOf('*');
  return star < 0 ? path === pattern : path.startsWith(pattern.slice(0, star))
    && path.endsWith(pattern.slice(star + 1))
    && path.length >= pattern.length - 1;
}

// The names used outside types and imports in the text a module was rewritten from, if it was.
const namesOfTexts = new Map();
function writtenNames(program, module) {
  const text = evaluatedTextsOf(program)?.get(module.fileName);
  if (text === undefined || text === module.text) return undefined;
  if (!namesOfTexts.has(text)) {
    const names = new Set();
    (function scan(node) {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)
          || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
      if (ts.isIdentifier(node) && !(node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent) && !ts.isExportSpecifier(node.parent))) names.add(node.text);
      ts.forEachChild(node, scan);
    })(ts.createSourceFile(module.fileName, text, ts.ScriptTarget.ES2022, true));
    if (namesOfTexts.size >= 2048) namesOfTexts.clear();
    namesOfTexts.set(text, names);
  }
  return namesOfTexts.get(text);
}

// Checker -> source file -> the imported bindings it uses as values (see `valueReferences`).
const referencesOf = new WeakMap();

export function discoverModules(source, program, project, allowPackages, fail, compilePackages = [], units, interop, isHostModule) {
  const checker = units ? units.checker : program.getTypeChecker();
  const { paths } = program.getCompilerOptions();
  const aliased = name => Object.keys(paths ?? {}).some(pattern => matchesAlias(name, pattern));
  const packages = allowlistedPackages(program, project, allowPackages);
  const numbers = new Map();
  const pending = new Set();
  // Dynamic namespace bindings retain the source module even if a structural
  // type annotation names a different module with matching exports.
  const namespaceImports = new Map();
  const dependencies = new Map();
  // `import('...')` calls: each is loaded after the static graph (see `dynamicImport`).
  const dynamicCalls = [];
  // Modules with top-level await.
  const asyncModules = new Map();
  const asyncStatements = new Set();
  const dynamicImports = new Map();
  const dynamicAliases = new Map();
  const storedImports = new Map();
  // import() calls whose promise is an ordinary value: it fulfills with the module's namespace,
  // a runtime namespace value (src/namespace-values.mjs), for any consumer.
  const valueImports = new Set();
  const importGroups = new Map();
  const importGroupReads = new Map();
  // The modules the program's static graph loads before it runs (when it has import() calls).
  let staticModules;
  const rootPath = project && realpathSync(dirname(project));

  function visitDependency(specifier, owner, require = false, dynamic = false) {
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
      if (!require && !dynamic && target.fileName.endsWith('.cts')) {
        reject('ESM loading of CommonJS is unsupported; use a static TypeScript import = require');
      }
      dependencies.set(specifier, target);
      if (pending.has(target)) cycle(target);
      else visit(target);
      return;
    }
    const json = target && jsonOrigin(target.fileName);
    if (json) {
      // A JSON module (src/json-modules.mjs): a file of the project.
      if (!relative && !aliased(name)) {
        reject('a JSON module is imported by a relative path or a tsconfig paths alias');
      }
      if (json.split(/[\\/]/u).includes('node_modules') || rootPath && !insideDirectory(rootPath, realpathSync(json))) {
        reject('dependency resolves outside the selected project');
      }
      if (require || dynamic) reject('only a static import declaration loads a JSON module');
    } else if (target && isCompiledPackageFile(target)) {
      // A JavaScript package compiled from source (--compile-package), already checked.
      if (!(relative && isCompiledPackageFile(owner.getSourceFile())) && !compilePackages.includes(name)) {
        reject('compiled JavaScript packages are imported by their package name');
      }
    } else if (name.startsWith('#') && packages.projectImport(specifier, target, reject, aliased(name))) {
      // A private import of the project's package.json.
    } else if (!(relative && packages.contains(specifier, target, reject))
        && !packages.claim(specifier, target, reject, aliased(name))) {
      if (!relative && !aliased(name)) {
        try {
          reject('bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package');
        } catch (error) {
          // (What src/transpile.mjs tells apart: no other way to write the program lifts this.)
          error.unlinked = { file: resolve(owner.getSourceFile().fileName), dynamic };
          throw error;
        }
      }
      if (!target || target.isDeclarationFile || !/\.(?:ts|mts|cts)$/u.test(target.fileName)
          || target.fileName.split(/[\\/]/u).includes('node_modules')) {
        reject('dependency must resolve to local TypeScript source');
      }
      // (A module the compiler added, such as the shared stream runtime, is no file.)
      if (rootPath && existsSync(target.fileName) && !insideDirectory(rootPath, realpathSync(target.fileName))) {
        reject('dependency resolves outside the selected project');
      }
    }
    if (require && (!target.fileName.endsWith('.cts') || relative && !name.endsWith('.cjs'))) {
      reject('static require must resolve to checked .cts source; use a .cjs runtime extension for relative imports');
    }
    if (!require && !dynamic && target.fileName.endsWith('.cts')) {
      reject('ESM loading of CommonJS is unsupported; use a static TypeScript import = require');
    }
    if (dynamic && target.fileName.endsWith('.cts') && relative && !name.endsWith('.cjs')) {
      reject('import() of checked .cts source uses its .cjs runtime extension');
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
  // cycle that Node.js may not have initialized yet: in top-level code, variable initializers (a
  // function or arrow initializer is not run), class heritage and static members, reached through
  // the functions and classes that load-time code mentions. Node evaluates a graph without
  // top-level await depth first, each module after the modules it requests (in source order), so
  // a binding of a module evaluated before this one is initialized, and so is every function
  // declaration (hoisted); any other read would throw a TDZ ReferenceError as the module loads.
  let evaluated;
  // The modules in the order Node.js runs their code: each after the modules it requests, in
  // source order.
  function runOrder() {
    const order = [];
    evaluateInto(order, new Set(), source);
    return order;
  }
  // What each import() of a module the static graph does not load runs: `{ call, target, modules }`,
  // the modules in the order Node.js runs them (those the program has loaded already included).
  function importedOrder() {
    const targets = new Map();
    for (const [call, imported] of dynamicImports) {
      for (const { target } of imported.choices ?? [imported]) {
        if (targets.has(target) || staticModules?.has(target)) continue;
        const order = [];
        evaluateInto(order, new Set(), target);
        targets.set(target, { call, target, modules: order });
      }
    }
    return [...targets.values()];
  }
  // The modules an import() of the program loads, those something else loads too included.
  function laterModules() {
    const order = [];
    const seen = new Set();
    for (const imported of dynamicImports.values()) {
      for (const { target } of imported.choices ?? [imported]) evaluateInto(order, seen, target);
    }
    return new Set(order);
  }
  function evaluateInto(order, seen, start) {
    (function evaluate(module) {
      if (seen.has(module)) return;
      seen.add(module);
      for (const statement of module.statements) {
        const specifier = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) ? statement.moduleSpecifier
          : ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)
            ? statement.moduleReference.expression : undefined;
        const target = specifier && (ts.isImportEqualsDeclaration(statement) || requested(statement)) && dependencies.get(specifier);
        if (target) evaluate(target);
      }
      order.push(module);
    })(start);
  }
  function evaluationOrder() {
    if (evaluated !== undefined) return evaluated;
    evaluated = null;
    // Top-level await changes the order, and the compile-time evaluator runs TypeScript's
    // CommonJS, which requests a module where its import stands: imports must come first.
    if (asyncModules.size) return evaluated;
    const order = [];
    evaluateInto(order, new Set(), source);
    if (order.every(importsFirst)) evaluated = new Map(order.map((module, i) => [module, i]));
    return evaluated;
  }
  // Whether a module has no code before one of its imports, and no `import = require`.
  function importsFirst(module) {
    const runtime = statement => !typeOnlyStatement(statement) && !ts.isFunctionDeclaration(statement)
      && !(ts.isModuleDeclaration(statement) && statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword))
      && !(ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isExportDeclaration(statement));
    let code = false;
    for (const statement of module.statements) {
      if (runtime(statement)) code = true;
      if (ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly) return false;
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ? statement.moduleSpecifier : undefined;
      if (code && specifier && requested(statement) && dependencies.get(specifier)) return false;
    }
    return true;
  }
  // The order in which each import() runs the modules it loads, for those the program does not load
  // at its start: `[Map(module -> place)]`. An import() runs its modules in one go, those that ran
  // before (with all they request) left out, so the order of any two is the same whichever runs first.
  let imported;
  function importedPositions() {
    return imported ??= [...new Set([...dynamicImports.values()].flatMap(entry => (entry.choices ?? [entry]).map(({ target }) => target)))]
      .filter(target => target && !evaluationOrder()?.has(target))
      .map(target => {
        const order = [];
        evaluateInto(order, new Set(), target);
        return order.every(importsFirst) ? new Map(order.map((module, i) => [module, i])) : new Map();
      });
  }
  // The modules a module requests, itself left out.
  const requests = new Map();
  function requestsOf(module) {
    if (!requests.has(module)) {
      requests.set(module, [...new Set(module.statements.filter(statement => (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && requested(statement))
        .map(statement => dependencies.get(statement.moduleSpecifier)).filter(target => target && target !== module))]);
    }
    return requests.get(module);
  }
  // Whether `module` requests `target` through modules that do not lead back to it: none of them can
  // be waiting for it, so they have all run when its code does, in whatever order.
  function requestsAlone(module, target) {
    const leadsBack = start => {
      const seen = new Set([start]);
      for (const at of seen) for (const next of requestsOf(at)) {
        if (next === module) return true;
        seen.add(next);
      }
      return false;
    };
    const seen = new Set([module]);
    for (const at of seen) for (const next of requestsOf(at)) {
      if (seen.has(next) || leadsBack(next)) continue;
      if (next === target) return true;
      seen.add(next);
    }
    return false;
  }
  // Whether Node.js has run `target` when it runs the code of `module`.
  function ranBefore(target, module) {
    const position = evaluationOrder();
    if (!position) return false;
    if (position.has(module)) return position.has(target) && position.get(target) < position.get(module);
    if (position.has(target) || importsFirst(module) && requestsAlone(module, target)) return true;
    // (An empty order: one that is not known.)
    const orders = importedPositions().filter(order => !order.size || order.has(module));
    return orders.length > 0 && orders.every(order => order.has(target) && order.get(target) < order.get(module));
  }
  // Whether TypeScript's JavaScript keeps a static import or re-export (it drops those naming
  // only types or never used as values).
  function requested(statement) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) return false;
      const options = program.getCompilerOptions();
      if (!clause || options.verbatimModuleSyntax || options.preserveValueImports) return true;
      const bindings = clause.namedBindings;
      const names = [...clause.name ? [clause.name] : [], ...bindings && ts.isNamespaceImport(bindings) ? [bindings.name] : [],
        ...bindings && ts.isNamedImports(bindings) ? bindings.elements.filter(element => !element.isTypeOnly).map(element => element.name) : []];
      const used = valueReferences(statement.getSourceFile());
      if (names.some(name => used.has(checker.getSymbolAtLocation(name)))) return true;
      // The source as written decides, where the compiler left out the code using the names.
      const written = writtenNames(program, statement.getSourceFile());
      return Boolean(written) && names.some(name => written.has(name.text) && isValue(checker.getSymbolAtLocation(name)));
    }
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || statement.isTypeOnly) return false;
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      return statement.exportClause.elements.some(element => !element.isTypeOnly && isValue(checker.getSymbolAtLocation(element.name)));
    }
    if (statement.exportClause) return true;
    const exported = checker.getSymbolAtLocation(statement.moduleSpecifier);
    return Boolean(exported && checker.getExportsOfModule(exported).some(isValue));
  }

  function checkCycle(module, members) {
    const position = evaluationOrder();
    const before = target => ranBefore(target, module);
    const seen = new Set();
    const importedFrom = symbol => {
      const declaration = symbol?.declarations?.[0];
      let statement = declaration;
      while (statement && !ts.isImportDeclaration(statement) && !ts.isImportEqualsDeclaration(statement)) statement = statement.parent;
      if (!statement) return undefined;
      const specifier = ts.isImportDeclaration(statement) ? statement.moduleSpecifier : statement.moduleReference.expression;
      const target = dependencies.get(specifier);
      return target && members.has(target) && target !== module ? { specifier, target } : undefined;
    };
    const resolved = symbol => {
      for (let visited = 0; symbol && symbol.flags & ts.SymbolFlags.Alias && visited < 64; visited++) {
        if (!symbol.declarations?.length) return undefined;
        symbol = checker.getImmediateAliasedSymbol(symbol);
      }
      return symbol;
    };
    // The object standing for a class used as a value (src/constructor-values.mjs): named as the class.
    const shown = node => node.text.replace(/^__tsr_(.+)_\d+$/u, '$1');
    const isClassValue = declaration => ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
      && /^__tsr_.+_\d+$/u.test(declaration.name.text) && Boolean(declaration.initializer && ts.isNewExpression(declaration.initializer));
    const tdz = (node, from) => fail(node, `module initialization reads ${shown(node)} from ${from}, which is part of an import cycle and may not be initialized yet (a TDZ ReferenceError in JavaScript: Node.js evaluates it after this module); cyclic imports are supported when only functions use them or the module read is evaluated first`);
    const follow = declaration => {
      if (seen.has(declaration)) return;
      if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)
          || ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isFunctionLike(declaration.initializer)) {
        seen.add(declaration);
        scan(declaration);
      }
    };
    const name = file => file.fileName.split(/[\\/]/u).pop();
    function read(node, declaration) {
      const owner = declaration.getSourceFile();
      if (owner === module || !numbers.has(owner)) {
        if (owner === module) follow(declaration);
        return;
      }
      if (ts.isFunctionDeclaration(declaration)) follow(declaration);
      else if (ts.isSourceFile(declaration) ? before(declaration) : before(owner)) follow(declaration);
      else tdz(node, name(owner));
    }
    function scan(node) {
      if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          if (!position) {
            const from = importedFrom(symbol);
            if (from) tdz(node, from.specifier.text);
            return;
          }
          const target = resolved(symbol);
          const declaration = target?.valueDeclaration ?? target?.declarations?.find(ts.isSourceFile);
          if (declaration) read(node, declaration);
          return;
        }
        for (const declaration of symbol?.declarations ?? []) {
          const owner = declaration.getSourceFile();
          // The module's own functions and classes run (or are defined) with this code; in
          // another module's function this load runs, its module bindings must be initialized.
          if (owner === module) follow(declaration);
          else if (position && numbers.has(owner) && isModuleBinding(declaration)) read(node, declaration);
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
          // Making the object standing for a class runs none of the class's code.
          if (init && !(ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && !isClassValue(declaration)) scan(init);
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
  // A top-level declaration of a module (not a local of one of its functions).
  function isModuleBinding(declaration) {
    let statement = declaration;
    while (statement.parent && !ts.isSourceFile(statement.parent)) {
      if (ts.isFunctionLike(statement.parent) || ts.isBlock(statement.parent) || ts.isClassLike(statement.parent)) return false;
      statement = statement.parent;
    }
    return Boolean(statement.parent);
  }

  const mentioned = new Map();
  function visit(module) {
    if (numbers.has(module)) return;
    checkModuleSyntax(module, module === source, fail, call => dynamicCalls.push(call), (module, node) => {
      if (!asyncModules.has(module)) asyncModules.set(module, node);
      let statement = node;
      while (statement.parent !== module) statement = statement.parent;
      asyncStatements.add(statement);
    });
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
        namespaceImports.set(symbol, undefined);
      } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
          && isHostModule?.(statement.moduleSpecifier.text)) {
        // A Node.js built-in module the host platform layer provides (src/host.mjs): its
        // functions lower to host operations where they are called.
        const clause = statement.importClause;
        if (!clause?.isTypeOnly && statement.attributes) fail(statement, 'import attributes of a Node.js module are unsupported');
        if (!clause?.isTypeOnly && wholeImportsOnly(statement.moduleSpecifier.text)
            && clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          fail(statement, `import ${statement.moduleSpecifier.text.replace(/^node:/u, '')} from '${statement.moduleSpecifier.text}' as a whole`);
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
          else for (const { file, by } of classesOf(clause)) {
            if (by) visitDependency(by.moduleSpecifier, by);
            else if (!pending.has(file)) visit(file);
          }
          continue;
        }
        checkAttributes(statement);
        // A bare import still visits the dependency and checks its initialization.
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
          const symbol = checker.getSymbolAtLocation(bindings.name);
          if (!symbol) fail(bindings, 'unresolved module namespace');
          namespaceImports.set(symbol, undefined);
        }
        visitDependency(statement.moduleSpecifier, statement);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        checkAttributes(statement);
        if (statement.moduleSpecifier) visitDependency(statement.moduleSpecifier, statement);
      }
    }
    pending.delete(module);
    stack.pop();
  }

  // The only import attributes compiled are those Node.js requires of a JSON module.
  function checkAttributes(statement) {
    if (!statement.attributes) return;
    const file = statement.moduleSpecifier && checker.getSymbolAtLocation(statement.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
    if (!file || !jsonOrigin(file.fileName) || !jsonAttributes(statement.attributes)) fail(statement, 'module attributes are unsupported');
  }

  const resolved = name => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  function importedNames(clause) {
    const bindings = clause.namedBindings;
    return [...clause.name ? [clause.name] : [],
      ...bindings && ts.isNamedImports(bindings) ? bindings.elements.map(element => element.name) : []];
  }

  function importsClass(clause) {
    return namesUsed(clause).some(name => Boolean((resolved(name)?.flags ?? 0) & ts.SymbolFlags.Class));
  }

  // The names of `import type { C }` the module mentions: one it does not (code that never runs is
  // dropped, src/unreached-code.mjs) brings no values.
  function namesUsed(clause) {
    const module = clause.getSourceFile();
    if (!mentioned.has(module)) {
      const names = new Set();
      const visit = node => {
        if (ts.isImportDeclaration(node)) return;
        if (ts.isIdentifier(node)) names.add(node.text);
        ts.forEachChild(node, visit);
      };
      visit(module);
      mentioned.set(module, names);
    }
    return importedNames(clause).filter(name => mentioned.get(module).has(name.text));
  }

  // The modules of the classes the values of an imported type hold (`type Item = Shape | undefined`,
  // `interface Entry { shape: Shape }`), through the aliases and interfaces it names: the import
  // that names each class (`by`), or the file declaring it beside the type.
  function classesOf(clause) {
    const found = new Map();
    const seen = new Set();
    const follow = (symbol, name) => {
      if (!symbol || seen.has(symbol)) return;
      seen.add(symbol);
      for (const declaration of symbol.declarations ?? []) {
        const file = declaration.getSourceFile();
        if (file.isDeclarationFile || !isCompiledPackageFile(file) && program.isSourceFileFromExternalLibrary(file)) continue;
        if (ts.isClassDeclaration(declaration)) {
          const by = name && checker.getSymbolAtLocation(name)?.declarations?.map(item => ts.findAncestor(item, ts.isImportDeclaration)).find(Boolean);
          if (!found.has(file)) found.set(file, { file, by });
        }
        else if (ts.isTypeAliasDeclaration(declaration)) held(declaration.type);
        else if (ts.isInterfaceDeclaration(declaration)) {
          for (const clause of declaration.heritageClauses ?? []) for (const base of clause.types) follow(resolved(base.expression), base.expression);
          declaration.members.forEach(member => { if (ts.isPropertySignature(member) && member.type) held(member.type); });
        }
      }
    };
    // (What a function type takes and gives is no value of the type.)
    const held = node => {
      if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node) || ts.isTypeQueryNode(node)) return;
      if (ts.isTypeReferenceNode(node)) follow(resolved(node.typeName), ts.isIdentifier(node.typeName) ? node.typeName : undefined);
      ts.forEachChild(node, held);
    };
    for (const name of namesUsed(clause)) follow(resolved(name));
    return found.values();
  }

  visit(source);
  // A module that only import() loads is visited after the static graph: it loads after every
  // module of that graph has run, so an import of it is no load-time cycle edge.
  // The checker sees a key variable or an `any` receiver for computed imports.
  // Use the same resolved functions to discover their own lazy imports here
  // and to retain their bodies when lowering reachable expressions.
  const calledDynamicExports = new Set();
  const dynamicExportUses = new Map();
  function recordCalledDynamicExports(caller, imported) {
    if (imported.commonJs) return;
    function matches(receiver) {
      receiver = ts.skipParentheses(receiver);
      const seen = new Set();
      while (ts.isIdentifier(receiver)) {
        const symbol = checker.getSymbolAtLocation(receiver);
        if (namespaceImports.has(symbol)) {
          const target = namespaceImports.get(symbol);
          return target === imported || Boolean(target && target === imported.symbol);
        }
        const decl = symbol?.valueDeclaration;
        if (!decl || seen.has(symbol) || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)
            || !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) return false;
        seen.add(symbol);
        receiver = ts.skipParentheses(decl.initializer);
      }
      if (ts.isAwaitExpression(receiver)) {
        const operand = ts.skipParentheses(receiver.expression);
        return dynamicImports.get(storedImports.get(operand) ?? operand) === imported;
      }
      const target = namespaceImports.get(receiver);
      return target === imported || Boolean(target && target === imported.symbol);
    }
    function record(node, key) {
      if (key === undefined) return;
      const targets = [];
      for (const { symbol } of imported.choices ?? [imported]) {
        if (!symbol) continue;
        const entry = checker.getExportsOfModule(symbol).find(item => item.name === key);
        const called = entry?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry;
        if (called?.valueDeclaration && ts.isFunctionDeclaration(called.valueDeclaration)) {
          calledDynamicExports.add(called);
          targets.push(called);
        }
      }
      if (targets.length) dynamicExportUses.set(node, targets);
    }
    (function scan(node) {
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !node.questionDotToken && matches(node.expression)) {
        record(node, namespaceAccessKey(checker, node));
      }
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && matches(node.initializer)) {
        for (const field of node.name.elements) {
          if (!field.dotDotDotToken && ts.isIdentifier(field.name)) record(field, namespaceBindingKey(checker, field, fail));
        }
      }
      ts.forEachChild(node, scan);
    })(caller);
  }

  // A dynamic import() inside an unreferenced top-level function of a non-entry module is dead
  // code for this entry point (e.g. a legacy async loader in a shared helper module).
  function inUnreferencedHelper(call) {
    const file = call.getSourceFile();
    if (file === source) return false;
    let fn = call.parent;
    while (fn && fn.parent !== file) fn = fn.parent;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.name) return false;
    const sym = checker.getSymbolAtLocation(fn.name);
    if (!sym || calledDynamicExports.has(sym)) return false;
    let referenced = false;
    (function scanFile(node) {
      if (referenced) return;
      if (node !== fn.name && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === sym) {
        referenced = true;
        return;
      }
      ts.forEachChild(node, scanFile);
    })(file);
    if (referenced) return false;
    for (const mod of numbers.keys()) {
      if (mod === file) continue;
      for (const stmt of mod.statements) {
        if (ts.isImportDeclaration(stmt) && dependencies.get(stmt.moduleSpecifier) === file) {
          const clause = stmt.importClause;
          if (!clause) continue;
          if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) return false;
          if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            if (clause.namedBindings.elements.some(el => (el.propertyName ?? el.name).text === fn.name.text)) return false;
          }
        }
        if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && dependencies.get(stmt.moduleSpecifier) === file) {
          if (!stmt.exportClause) return false;
          if (ts.isNamedExports(stmt.exportClause)
              && stmt.exportClause.elements.some(el => (el.propertyName ?? el.name).text === fn.name.text)) return false;
        }
      }
    }
    return true;
  }
  for (let index = 0; index < dynamicCalls.length; index++) {
    const call = dynamicCalls[index];
    if (inUnreferencedHelper(call)) continue;
    const argument = call.arguments[0];
    if (isCommonJs(call.getSourceFile())) {
      fail(call, 'import() in a CommonJS module is unsupported: TypeScript emits it as a require in a promise job, not as Node loads modules');
    }
    const link = specifier => {
      if (interop?.interopName(specifier.text)) {
        interop.dynamicImport(call);
        return undefined;
      }
      visitDependency(specifier, call, false, true);
      return { target: dependencies.get(specifier), specifier, symbol: checker.getSymbolAtLocation(specifier) };
    };
    if (ts.isStringLiteralLike(argument) && interop?.interopName(argument.text)) {
      // Kept as JavaScript: the package's module, named by a local (see interop.localModule).
      link(argument);
    } else if (ts.isStringLiteralLike(argument)) {
      const commonJs = dynamicUse(call);
      const imported = { ...link(argument), commonJs };
      dynamicImports.set(call, imported);
      recordCalledDynamicExports(call.getSourceFile(), imported);
    } else {
      const paths = importChoices(checker, argument);
      if (!paths) fail(call, 'dynamic import() needs one string literal specifier or a finite union of string literals');
      const types = call.getSourceFile().statements.findLast(node => ts.isTypeAliasDeclaration(node)
        && node.name.text.startsWith('__tsr_import_paths') && ts.isTupleTypeNode(node.type))?.type.elements;
      // Alternatives that name no file reject with Node's error.
      const missing = paths.map(path => missingModule(path, call.getSourceFile().fileName, program.getCompilerOptions())).filter(Boolean);
      const choices = paths.filter(path => !missing.some(item => item.path === path)).map(path => {
        const literal = types?.find(type => ts.isImportTypeNode(type) && type.argument.literal?.text === path)?.argument.literal;
        if (!literal) fail(argument, 'could not link dynamic import alternative ' + path);
        if (interop?.interopName(literal.text)) fail(argument, 'import() of a package kept as JavaScript takes its name alone');
        const choice = link(literal);
        if (choice.symbol?.exports?.has('export=')) fail(argument, 'dynamic import alternatives require ES modules');
        checkThen(call, checker.getExportsOfModule(choice.symbol));
        return choice;
      });
      if (!choices.length) fail(argument, 'every alternative of this import() names a missing module: import one that exists');
      const imported = missing.length ? { choices, missing } : { choices };
      dynamicImports.set(call, imported);
      dynamicUse(call);
      recordCalledDynamicExports(call.getSourceFile(), imported);
    }
  }
  for (const [module, members] of component) checkCycle(module, members);
  if (dynamicImports.size) timeDynamicImports();
  return { numbers, namespaceImports, dependencies, dynamicImports, dynamicAliases, dynamicExportUses, storedImports, importGroups, importGroupReads,
    staticModules, asyncStatements, valueImports, position: evaluationOrder() ?? undefined, runOrder, importedOrder, laterModules };

  // How the program uses what `await import('...')` gives: a namespace whose members it reads
  // (`const m = await import(...)`, then `m.name`), names it destructures, one member it reads
  // (`(await import(...)).name`) or nothing (`await import(...);`). A namespace object is a
  // live view with its own identity, so it is not a value of the compiled program.
  function checkThen(call, exports) {
    const then = exports.find(symbol => symbol.name === 'then');
    if (then && !(checker.getTypeOfSymbolAtLocation(then, call).flags & ts.TypeFlags.Primitive)) {
      fail(call, 'import() of a module that exports then is unsupported: its namespace is a thenable, which the import adopts');
    }
  }
  // Follow only literal spreads up to Promise.all. Link and emit from the same
  // list so nested spreads and holes count exactly once in every slot number.
  function importGroupFor(array) {
    let outer = array;
    for (;;) {
      while (ts.isOuterExpression(outer.parent)) outer = outer.parent;
      if (!ts.isSpreadElement(outer.parent) || !ts.isArrayLiteralExpression(outer.parent.parent)) break;
      outer = outer.parent.parent;
    }
    const all = outer.parent;
    if (!ts.isCallExpression(all) || all.arguments.length !== 1 || all.arguments[0] !== outer) return;
    if (importGroups.has(all)) return all;
    const head = all.expression;
    if (!ts.isPropertyAccessExpression(head) || head.name.text !== 'all' || !ts.isIdentifier(head.expression)
        || head.expression.text !== 'Promise'
        || !checker.getSymbolAtLocation(head.expression)?.declarations?.every(d => program.isSourceFileDefaultLibrary(d.getSourceFile()))) return;
    const items = [];
    function append(literal) {
      for (const element of literal.elements) {
        if (!ts.isSpreadElement(element)) items.push(element);
        else {
          const nested = ts.skipOuterExpressions(element.expression);
          if (!ts.isArrayLiteralExpression(nested)) fail(element, 'an import group needs a fixed list of values');
          append(nested);
        }
      }
    }
    append(ts.skipOuterExpressions(outer));
    importGroups.set(all, { all, items, slots: new Set() });
    return all;
  }
  function dynamicUse(call, reference = call, group) {
    if (group) importGroups.set(reference, group.layout);
    else if (reference !== call) storedImports.set(reference, call);
    const usage = 'import() is supported as `const m = await import(...)` (then m.name), '
      + '`const { a, b: c } = await import(...)`, `(await import(...)).name` or `await import(...);`';
    let operand = reference;
    while (ts.isParenthesizedExpression(operand.parent)) operand = operand.parent;
    const selection = dynamicImports.get(call);
    const moduleSymbol = selection ?? checker.getSymbolAtLocation(call.arguments[0]);
    // A CommonJS module's namespace (with `export =`): `default` is its `module.exports`; which
    // other names it has depends on Node's scan of the source, so only `default` is read.
    const commonJs = Boolean(moduleSymbol?.exports?.has('export='));
    const defaultOnly = node => fail(node, 'import() of a CommonJS module (export =) gives its module.exports as default; '
      + 'read only that (const { default: x } = await import(...)): its other names depend on how Node scans the source');
    const exports = moduleSymbol && !selection ? checker.getExportsOfModule(moduleSymbol) : [];
    const exported = name => exports.find(symbol => symbol.name === name);
    checkThen(call, exports);
    // Any other consumer of an import() of one ES module gets its promise as a value.
    // A stored import promise (`const pending = import(...)`) used any other way holds its
    // namespace too: the one promise fulfills with it, and awaiting it still links statically.
    const asValue = () => {
      if (commonJs || group) return false;
      // A runtime choice's promise fulfills with the selected module's namespace.
      if (reference !== call && !(ts.isIdentifier(reference) && storedImports.get(reference) === call)) return false;
      valueImports.add(call);
      return true;
    };
    const access = operand.parent;
    // These consumers preserve the fulfilled namespace. Keep each operation
    // as a real promise expression so callbacks, failures and jobs are retained.
    if (ts.isCallExpression(access) && access.arguments.length === 1 && access.arguments[0] === operand) {
      const head = access.expression;
      if (ts.isPropertyAccessExpression(head) && head.name.text === 'resolve' && ts.isIdentifier(head.expression)
          && head.expression.text === 'Promise' && !head.questionDotToken && !access.questionDotToken
          && checker.getSymbolAtLocation(head.expression)?.declarations?.every(d => program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
        return dynamicUse(call, access, group);
      }
    }
    if (ts.isPropertyAccessExpression(access) && access.expression === operand && !access.questionDotToken
        && ts.isCallExpression(access.parent) && access.parent.expression === access && !access.parent.questionDotToken) {
      const method = access.name.text;
      const chain = access.parent;
      if (method === 'finally' || method === 'then' && !chain.arguments.length) return dynamicUse(call, chain, group);
      const [callback] = chain.arguments;
      if (method === 'catch') {
        // A recovery value could replace the namespace. Only a rejection
        // handler that never returns can preserve its static identity here.
        if (callback) {
          const signature = checker.getTypeAtLocation(callback).getCallSignatures()[0];
          if (!signature || !(checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Never)) {
            fail(callback, 'an import catch callback must throw instead of replacing the namespace');
          }
        }
        return dynamicUse(call, chain, group);
      }
      if (method === 'then' && chain.arguments.length === 1 && ts.isArrowFunction(callback)
          && !callback.modifiers?.some(mod => mod.kind === K.AsyncKeyword) && callback.parameters.length === 1) {
        const parameter = callback.parameters[0];
        if (ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken && !parameter.initializer
            && ts.isIdentifier(callback.body) && checker.getSymbolAtLocation(parameter.name) === checker.getSymbolAtLocation(callback.body)) {
          return dynamicUse(call, chain, group);
        }
      }
    }
    if (ts.isVoidExpression(access) || ts.isExpressionStatement(access)) return commonJs;
    if (ts.isBinaryExpression(access) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(access.operatorToken.kind)) {
      return commonJs;
    }
    if (!group && !commonJs && ts.isArrayLiteralExpression(access)) {
      const all = importGroupFor(access);
      if (all) {
        // Each import visits the group independently. All aliases and consumers
        // skip the same statically linked slots when destructuring. Runtime
        // choices have a module ID in the tuple and need a real binding.
        const layout = importGroups.get(all);
        const index = layout.items.indexOf(operand);
        if (!selection) layout.slots.add(index);
        return dynamicUse(call, all, { layout, index });
      }
    }
    if (ts.isVariableDeclaration(access) && access.initializer === operand
        && ts.isIdentifier(access.name) && access.parent.flags & ts.NodeFlags.Const
        && ts.isVariableStatement(access.parent.parent) && ts.isBlock(access.parent.parent.parent)) {
      // Keep one real promise, but link each use of the resolved namespace to the
      // same module. Do not issue a second import when awaiting it again.
      const binding = checker.getSymbolAtLocation(access.name);
      (function uses(node) {
        if (ts.isTypeNode(node)) return;
        if (ts.isIdentifier(node) && node !== access.name && checker.getSymbolAtLocation(node) === binding) {
          dynamicUse(call, node, group);
        }
        ts.forEachChild(node, uses);
      })(access.parent.parent.parent);
      return commonJs;
    }
    // `{ a, b: c }` of the module's namespace: each name is the export, or what it holds then.
    function bindExports(pattern) {
      for (const element of pattern.elements) {
        if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) {
          fail(element, 'destructuring an import() result supports plain names only ({ a, b: c })');
        }
        const name = namespaceBindingKey(checker, element, fail);
        if (commonJs) {
          if (name !== 'default') defaultOnly(element);
          dynamicAliases.set(checker.getSymbolAtLocation(element.name), { commonJsOf: call });
          continue;
        }
        const property = exported(name);
        if (!property) fail(element, 'the module has no export ' + name);
        let target = property;
        while (target.flags & ts.SymbolFlags.Alias) target = checker.getImmediateAliasedSymbol(target);
        const declaration = target?.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.Const)) {
          dynamicAliases.set(checker.getSymbolAtLocation(element.name), { snapshot: target });
          continue;
        }
        dynamicAliases.set(checker.getSymbolAtLocation(element.name), property);
      }
    }
    function groupBinding(decl) {
      if (decl.dotDotDotToken || decl.initializer && ts.isParameter(decl)) {
        fail(decl, 'an import group callback needs one parameter without a default');
      }
      importGroups.set(decl, group.layout);
      if (ts.isIdentifier(decl.name)) {
        // Link a constant index to its actual module, even when a structural
        // parameter annotation points at a different, compatible namespace.
        const symbol = checker.getSymbolAtLocation(decl.name);
        (function uses(node) {
          if (ts.isTypeNode(node)) return;
          if (ts.isIdentifier(node) && node !== decl.name && checker.getSymbolAtLocation(node) === symbol) {
            let value = node;
            while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
            const read = value.parent;
            if (ts.isVariableDeclaration(read) && read.initializer === value && read.parent.flags & ts.NodeFlags.Const) {
              return groupBinding(read);
            }
            const key = namespaceAccessKey(checker, read);
            const length = group.layout.items.length;
            const index = Number(key);
            if (read.expression !== value || read.questionDotToken || ts.isWriteAccess(read) || ts.isDeleteExpression(read.parent)
                || key !== 'length' && !(Number.isInteger(index) && String(index) === key && index >= 0 && index < length)) {
              fail(read, 'an import group result supports destructuring, length and constant index reads only');
            }
            importGroupReads.set(read, key === 'length' ? { length } : { index });
            if (index === group.index) namespaceImports.set(read, moduleSymbol);
          }
          ts.forEachChild(node, uses);
        })(ts.isParameter(decl) ? decl.parent.body : decl.parent.parent.parent);
        return false;
      }
      if (!ts.isArrayBindingPattern(decl.name)) fail(decl, 'an import group needs a name or array binding for its result');
      const binding = decl.name.elements[group.index];
      if (binding && !ts.isOmittedExpression(binding)) {
        const names = !selection && ts.isObjectBindingPattern(binding.name);
        if (!names && !ts.isIdentifier(binding.name) || binding.initializer || binding.dotDotDotToken) fail(binding, 'an import group namespace needs a plain name');
        if (names) bindExports(binding.name);
        else namespaceImports.set(checker.getSymbolAtLocation(binding.name), moduleSymbol);
      }
      return false;
    }
    if (!commonJs && ts.isPropertyAccessExpression(access) && access.name.text === 'then'
        && !access.questionDotToken && ts.isCallExpression(access.parent) && access.parent.expression === access) {
      const callback = access.parent.arguments[0];
      if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        if (asValue()) return false;
        fail(access, usage);
      }
      const parameter = callback.parameters[0];
      if (parameter) {
        if (group) return groupBinding(parameter);
        if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer) {
          fail(parameter, 'an import callback needs one namespace name');
        }
        namespaceImports.set(checker.getSymbolAtLocation(parameter.name), moduleSymbol);
      }
      return false;
    }
    if (!ts.isAwaitExpression(operand.parent)) {
      if (asValue()) return false;
      fail(call, usage);
    }
    let awaited = operand.parent;
    while (ts.isParenthesizedExpression(awaited.parent)) awaited = awaited.parent;
    const parent = awaited.parent;
    if (ts.isExpressionStatement(parent)) return commonJs;
    if (group) {
      if (ts.isVariableDeclaration(parent) && parent.initializer === awaited && parent.parent.flags & ts.NodeFlags.Const) {
        return groupBinding(parent);
      }
      fail(parent, 'an awaited import group needs a const binding');
    }
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
        && parent.expression === awaited && !parent.questionDotToken) {
      const key = namespaceAccessKey(checker, parent);
      if (key === undefined) fail(parent, 'a namespace read needs a constant export key');
      if (commonJs && key !== 'default') defaultOnly(parent);
      return commonJs;
    }
    const list = ts.isVariableDeclaration(parent) && parent.initializer === awaited ? parent.parent : undefined;
    if (!list || !(list.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(list.parent)) {
      if (asValue()) return false;
      fail(call, usage);
    }
    if (ts.isIdentifier(parent.name)) {
      if (commonJs) defaultOnly(parent.name);
      namespaceImports.set(checker.getSymbolAtLocation(parent.name), moduleSymbol);
      return commonJs;
    }
    if (!ts.isObjectBindingPattern(parent.name)) fail(parent.name, usage);
    // Runtime choices are bound in order when the selected module ID is
    // available. A default can even supply an export absent from one choice.
    if (selection) return false;
    bindExports(parent.name);
    return commonJs;
  }

  // Node loads a CommonJS module (checked .cts source, or a package compiled from JavaScript)
  // as one module of its ES module graph: its requires are not part of that graph.
  function isCommonJs(module) {
    return module.fileName.endsWith('.cts') || isCompiledPackageFile(module);
  }

  // When each import() settles, as Node.js 24 settles it (see `__tsr_async::import`): at once
  // for a module the program's static graph loaded, else after its loader instantiates the
  // module's graph, which takes longer the deeper its depth-first walk of static imports goes.
  function timeDynamicImports() {
    const requestCache = new Map();
    const closure = start => {
      const seen = new Set();
      const walk = module => {
        if (seen.has(module)) return;
        seen.add(module);
        for (const next of requests(module)) walk(next);
      };
      walk(start);
      return seen;
    };
    const height = start => {
      const seen = new Set();
      const depth = module => {
        seen.add(module);
        let deepest = 0;
        for (const next of requests(module)) if (!seen.has(next)) deepest = Math.max(deepest, 1 + depth(next));
        return deepest;
      };
      return depth(start);
    };
    const loaded = closure(source);
    // What runs before the program does: the static graph and what its CommonJS requires.
    staticModules = new Set();
    (function evaluate(module) {
      if (staticModules.has(module)) return;
      staticModules.add(module);
      for (const next of isCommonJs(module) ? required(module) : requests(module)) evaluate(next);
    })(source);
    const targets = new Map();
    for (const [call, imported] of dynamicImports) {
      for (const entry of imported.choices ?? [imported]) {
        if (!targets.has(entry.target)) targets.set(entry.target, call);
        entry.loaded = loaded.has(entry.target);
        entry.height = entry.loaded ? 0 : height(entry.target);
      }
    }
    // (Loading one instantiates the others an import() may load too: their own then settles as one
    // of a loaded module does.)
    for (const imported of dynamicImports.values()) {
      for (const entry of imported.choices ?? [imported]) {
        entry.graph = entry.loaded ? [] : [...closure(entry.target)].filter(module => module !== entry.target && targets.has(module) && !loaded.has(module));
      }
    }
    for (const [module, node] of asyncModules) {
      if (!staticModules.has(module)) {
        fail(node, 'top-level await in a module that import() loads is unsupported: it changes when the import settles');
      }
    }
    for (const target of targets.keys()) {
      if (loaded.has(target)) continue;
      for (const module of closure(target)) {
        if (asyncModules.has(module)) {
          fail(targets.get(target), 'import() of a module whose graph has top-level await is unsupported: Node evaluates it asynchronously, which changes when the import settles');
        }
      }
    }

    // The modules a module's JavaScript requests, in source order: the imports and re-exports
    // TypeScript emits (it drops those that name only types or are never used as values).
    function required(module) {
      return module.statements.flatMap(statement => {
        const specifier = ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)
          ? statement.moduleReference.expression
          : (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ? statement.moduleSpecifier : undefined;
        const target = specifier && dependencies.get(specifier);
        return target ? [target] : [];
      });
    }

    function requests(module) {
      if (requestCache.has(module)) return requestCache.get(module);
      const result = [];
      requestCache.set(module, result);
      if (isCommonJs(module)) return result;
      const used = valueReferences(module);
      for (const statement of module.statements) {
        let specifier;
        if (ts.isImportEqualsDeclaration(statement)) {
          if (statement.isTypeOnly || !ts.isExternalModuleReference(statement.moduleReference)) continue;
          fail(statement, 'import() of a module whose graph loads CommonJS is unsupported: Node loads CommonJS on its own schedule');
        } else if (ts.isImportDeclaration(statement)) {
          const clause = statement.importClause;
          if (clause?.isTypeOnly) continue;
          const bindings = clause?.namedBindings;
          const names = [...clause?.name ? [clause.name] : [], ...bindings && ts.isNamespaceImport(bindings) ? [bindings.name] : [],
            ...bindings && ts.isNamedImports(bindings) ? bindings.elements.filter(element => !element.isTypeOnly).map(element => element.name) : []];
          if (clause && !names.some(name => used.has(checker.getSymbolAtLocation(name)))) continue;
          specifier = statement.moduleSpecifier;
        } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && !statement.isTypeOnly) {
          if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
            if (!statement.exportClause.elements.some(element => !element.isTypeOnly && isValue(checker.getSymbolAtLocation(element.name)))) continue;
          } else if (!statement.exportClause) {
            const exported = checker.getSymbolAtLocation(statement.moduleSpecifier);
            if (!exported || !checker.getExportsOfModule(exported).some(isValue)) continue;
          }
          specifier = statement.moduleSpecifier;
        }
        if (!specifier) continue;
        const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
        if (!target || !numbers.has(target)) {
          fail(specifier, 'import() of a module whose graph loads a package kept as JavaScript is unsupported: its loading runs in the package engine');
        }
        if (!result.includes(target)) result.push(target);
      }
      return result;
    }
  }

  function isValue(symbol) {
    let target = symbol;
    while (target && target.flags & ts.SymbolFlags.Alias) {
      // A synthesized alias (the `default` of an `export =` module) has no declaration.
      if (!target.declarations?.length) return true;
      if (target.declarations.some(declaration => declaration.isTypeOnly || ts.isImportSpecifier(declaration) && declaration.parent.parent.isTypeOnly)) return false;
      target = checker.getImmediateAliasedSymbol(target);
    }
    return Boolean(target && target.flags & ts.SymbolFlags.Value);
  }

  // The imported bindings a module uses as values (outside types and its own imports): the same
  // for each of its imports, and each time the program is lowered again.
  function valueReferences(module) {
    if (!referencesOf.has(checker)) referencesOf.set(checker, new Map());
    const known = referencesOf.get(checker);
    if (known.has(module)) return known.get(module);
    const used = new Set();
    known.set(module, used);
    (function scan(node) {
      // (A class needs the value it extends, not what it implements.)
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)
          || ts.isHeritageClause(node) && node.token === K.ImplementsKeyword
          || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
      if (ts.isIdentifier(node) && !ts.isPartOfTypeNode(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : ts.isExportSpecifier(node.parent) && !node.parent.parent.parent.moduleSpecifier
            ? checker.getExportSpecifierLocalTargetSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias && isValue(symbol)) used.add(symbol);
      }
      ts.forEachChild(node, scan);
    })(module);
    return used;
  }
}

// Module-level constructs whose JavaScript behavior depends on the host's module loader, which
// compiled code does not have: modules are linked at compile time, functions are items and
// module data is computed at compile time or built on first use (see docs/modules/resolution.md).
function checkModuleSyntax(module, entry, fail, dynamicImport, asyncModule) {
  (function scan(node, inFunction) {
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      if (!inFunction) fail(node, 'import() at the top level is unsupported; import the module statically');
      const [specifier] = node.arguments;
      if (!specifier || node.arguments.length > 1) {
        fail(node, 'dynamic import() needs one string literal specifier; a computed specifier cannot be linked at compile time');
      }
      dynamicImport(node);
    }
    // `import.meta.url`, `.dirname` and `.filename` are the host layer's (fixed at compile time);
    // anything else of `import.meta` needs a loader compiled code does not have.
    if (ts.isMetaProperty(node) && node.keywordToken === K.ImportKeyword) {
      let parent = node.parent;
      while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
      const field = importMetaField(parent);
      if (field === 'resolve') fail(node, 'import.meta.resolve needs a direct call with a constant string or finite string union');
      if (!ts.isTypeOfExpression(parent) && !field) {
        fail(node, 'import.meta is unsupported here: use url, dirname, filename, main or a direct resolve call');
      }
    }
    if (!inFunction && (ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier)) {
      asyncModule(module, node);
    }
    ts.forEachChild(node, child => scan(child, inFunction || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)));
  })(module, false);
}

export function typeOnlyStatement(node) {
  return node.kind === K.InterfaceDeclaration || node.kind === K.TypeAliasDeclaration;
}
