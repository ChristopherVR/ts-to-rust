// Untyped JavaScript packages compiled from their own source (`--compile-package`).
//
// A selected package must be an installed CommonJS package. Its runtime entry and every
// module it reaches through static relative `require()` calls are loaded as JavaScript. The
// package's own declaration file (`types`) seeds static type inference (src/infer.mjs); it is
// never used as an implementation. Nothing in the package is evaluated.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { insideDirectory, selectExport } from './package-resolution.mjs';
import { esmToCommonJs } from './js-esm.mjs';
import { accessorNames, rewriteClassDeclarations, usesForIn } from './js-classes.mjs';
import { lowerSource } from './js-rewrites.mjs';

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/u;
const requireConditions = new Set(['require', 'node', 'node-addons']);
if (process.features.require_module) requireConditions.add('module-sync');
// An `import` of an ES module (or a package with no CommonJS entry) uses the `import` condition.
const importConditions = new Set(['import', 'node', 'node-addons']);
if (process.features.require_module) importConditions.add('module-sync');

export function packageNameOf(specifier) {
  const parts = specifier.split('/');
  const name = parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  return packageName.test(name) ? { name, subpath: parts.slice(specifier.startsWith('@') ? 2 : 1).join('/') } : undefined;
}

function packageError(name, message) {
  return new Error(`--compile-package ${name}: ${message}`);
}

const inside = (root, path) => insideDirectory(root, path) && relative(root, path) !== '';

function regularFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

function exportTarget(data, subpath, name, conditions = requireConditions) {
  if (data.exports === undefined) return;
  const key = subpath ? './' + subpath : '.';
  const target = selectExport(data.exports, key, conditions, message => { throw packageError(name, message); });
  if (typeof target !== 'string') throw packageError(name, `the package has no entry for ${key}`);
  return target;
}

// Node's CommonJS file resolution for a relative request inside a package: the exact file,
// then `.js`, `.json` and `.cjs`, then a directory's `index.js` or `index.json`. Native addons
// and `main` fields of nested directories are not modules this compiler accepts.
function resolveRelative(from, request, folder, name, exported = false) {
  const base = exported ? fileURLToPath(new URL(request, pathToFileURL(from))) : resolve(dirname(from), request);
  const candidates = exported ? [base] : [base, base + '.js', base + '.json', base + '.cjs', join(base, 'index.js'), join(base, 'index.json')];
  const found = candidates.find(regularFile);
  if (!found) throw packageError(name, `cannot resolve require('${request}') from ${relative(folder, from)}`);
  const exact = realpathSync.native(found);
  if (!inside(folder, exact)) throw packageError(name, `require('${request}') escapes the package`);
  if (relative(folder, exact).split(sep).includes('node_modules')) throw packageError(name, `require('${request}') reaches a nested package`);
  if (!['.js', '.cjs', '.mjs', '.json'].includes(extname(exact))) throw packageError(name, `require('${request}') must load a .js, .cjs, .mjs or .json module`);
  return exact;
}

// Node.js built-in modules (`fs`, `node:worker_threads`): a package may require them, but they
// are not compiled (see src/js-eval.mjs: their members exist only for load-time feature tests),
// unless the built-in map below names an npm package that implements one.
export function builtinModuleName(specifier) {
  const name = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return builtinModules.includes(name) ? name : undefined;
}

// Node.js built-in modules compiled from an npm package that implements them in JavaScript
// (the packages bundlers use): `require('events')` in a compiled package loads the `events`
// package from source. `--builtin-package NAME=PACKAGE` changes an entry, `NAME=` removes it.
// `buffer` is not mapped: the npm `buffer` package makes its Buffer a Uint8Array with another
// prototype, which load-time evaluation does not model; Node.js's own module is opaque instead.
export const DEFAULT_BUILTIN_PACKAGES = Object.freeze({
  events: 'events',
  util: 'util',
  stream: 'stream-browserify',
  string_decoder: 'string_decoder',
});

// The built-in map for a list of `NAME=PACKAGE` overrides of the default.
export function builtinPackageMap(overrides = []) {
  const map = new Map(Object.entries(DEFAULT_BUILTIN_PACKAGES));
  for (const entry of overrides) {
    const match = /^(?:node:)?([^=]+)=(.*)$/u.exec(entry);
    if (!match || !builtinModuleName(match[1])) throw new Error(`--builtin-package expects NAME=PACKAGE with a Node.js built-in module NAME: ${entry}`);
    if (match[2] && !packageName.test(match[2])) throw new Error(`--builtin-package ${match[1]}: not a package name: ${match[2]}`);
    if (match[2]) map.set(match[1], match[2]);
    else map.delete(match[1]);
  }
  return map;
}

// The compiler's own installation, where the packages of the built-in map are pinned.
const compilerDirectory = dirname(fileURLToPath(import.meta.url));

// Static `require('literal')` calls of one module, with the node of each call.
export function requireCalls(source) {
  const calls = [];
  (function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      const [argument] = node.arguments;
      calls.push({ node, specifier: node.arguments.length === 1 && ts.isStringLiteralLike(argument) ? argument.text : undefined });
    }
    ts.forEachChild(node, visit);
  })(source);
  return calls;
}

// A package's manifest, found from `fromDirectory` as Node does (`node_modules` of each
// ancestor directory), without leaving `projectRoot`: { folder, data }.
// Where a package's own dependencies are looked up. A package the project links from outside
// its root (a workspace or bun store link: `node_modules/.bun/a@1/node_modules/a`) finds them
// as Node does from its real location, within the install tree it lives in: the directory
// holding its outermost `node_modules`.
function dependencyScope(folder, bound) {
  if (!bound || insideDirectory(realpathSync.native(bound), folder)) return bound;
  const parts = folder.split(/[\\/]/u);
  const at = parts.indexOf('node_modules');
  return at > 0 ? parts.slice(0, at).join(sep) : folder;
}

function locatePackage(name, fromDirectory, projectRoot, describe) {
  // Package files already use canonical paths. Normalize the search paths the
  // same way so Windows short names and directory aliases share one boundary.
  let directory = realpathSync.native(fromDirectory);
  if (projectRoot) projectRoot = realpathSync.native(projectRoot);
  let manifest;
  for (;;) {
    const candidate = basename(directory) === 'node_modules' ? undefined : join(directory, 'node_modules', ...name.split('/'), 'package.json');
    if (candidate && regularFile(candidate)) {
      manifest = candidate;
      break;
    }
    const parent = dirname(directory);
    if (parent === directory || projectRoot && !inside(projectRoot, parent) && parent !== projectRoot) break;
    directory = parent;
  }
  if (!manifest) throw packageError(name, describe);
  const folder = realpathSync.native(dirname(manifest));
  const data = JSON.parse(readFileSync(manifest, 'utf8'));
  if (data.name !== name) throw packageError(name, 'package metadata name does not match');
  // A legacy `browser` field remaps files for browser bundles; Node ignores it, and so does a
  // native target.
  return { folder, data };
}

// Whether Node.js loads a file of the package at `folder` as an ES module: `.mjs`, or `.js` whose
// nearest `package.json` says `"type": "module"`.
function isModuleFile(file, folder) {
  if (file.endsWith('.mjs')) return true;
  if (!file.endsWith('.js')) return false;
  for (let directory = dirname(file); insideDirectory(folder, directory); directory = dirname(directory)) {
    const manifest = join(directory, 'package.json');
    if (regularFile(manifest)) return JSON.parse(readFileSync(manifest, 'utf8')).type === 'module';
    if (directory === folder) break;
  }
  return false;
}

// The file a package request (`name` or `name/sub`) loads, by `require` or, with
// `esm`, by an ES module's `import`. A package that only offers `import` is loaded that way.
function packageFile(found, name, subpath, esm = false) {
  const { folder, data } = found;
  let conditions = esm ? importConditions : requireConditions;
  if (!esm && data.exports !== undefined) {
    try {
      exportTarget(data, subpath, name);
    } catch {
      conditions = importConditions;
    }
  }
  let main = exportTarget(data, subpath, name, conditions);
  if (main === undefined) main = subpath ? './' + subpath : data.main ?? 'index.js';
  if (!main.startsWith('.')) main = './' + main;
  return resolveRelative(join(folder, 'package.json'), main, folder, name, data.exports !== undefined);
}

// Locate one selected package from the importing file's directory, as Node does, without
// leaving the project root, and load its module graph: every module reached through static
// `require` calls, relative ones inside a package and bare ones naming other installed
// packages, which are compiled from source with it (found from the requiring module as Node's
// `require` finds them). Node.js built-in modules are recorded, not loaded.
// Fails where `loadPackage` would for a package that is not there.
export function findPackage(name, fromDirectory, projectRoot) {
  if (!packageName.test(name)) throw new Error('Expected an exact package name after --compile-package: ' + name);
  const root = locatePackage(name, fromDirectory, projectRoot, 'package is not installed within the selected project');
  return packageFile(root, name, '');
}
export function loadPackage(name, fromDirectory, projectRoot, { builtinPackages = builtinPackageMap() } = {}) {
  if (!packageName.test(name)) throw new Error('Expected an exact package name after --compile-package: ' + name);
  const root = locatePackage(name, fromDirectory, projectRoot, 'package is not installed within the selected project');
  const { folder, data } = root;
  const entry = packageFile(root, name, '');
  const declared = exportTypes(data, name);
  const typesTarget = data.types ?? data.typings;
  // With neither, TypeScript reads the declaration file beside the entry (`index.d.ts`).
  const beside = entry.replace(/\.([cm]?)js$/u, '.d.$1ts');
  const types = declared ? fileURLToPath(new URL(declared, pathToFileURL(join(folder, 'package.json'))))
    : typesTarget ? resolve(folder, typesTarget) : beside !== entry && regularFile(beside) ? beside : undefined;
  if (types && (!regularFile(types) || !inside(folder, realpathSync.native(types)))) {
    throw packageError(name, 'declared types file is missing or outside the package');
  }

  // The module graph reached through static requires. `packages`: the folder of every package
  // the graph reaches -> its name.
  const packages = new Map([[folder, name]]);
  const modules = new Map();
  let usesBuffer = false;
  let classFiles = false;
  const instanceFields = [];
  const accessors = new Set();
  let forIn;
  // `bound`: the directory package lookups stay inside (none for the compiler's own packages).
  const pending = [{ file: entry, folder, name, bound: projectRoot }];
  // The module a specifier of the ES module at `from` loads, described for the rewrite (and
  // queued for loading).
  const describe = ({ file: from, folder: home, name: owner, bound }) => specifier => {
    let next;
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      next = { file: resolveRelative(from, specifier, home, owner, true), folder: home, name: owner, bound };
    } else {
      const builtin = builtinModuleName(specifier);
      const mapped = builtin && builtinPackages.get(builtin);
      if (builtin && !mapped) return { file: specifier, esm: false, builtin, specifier };
      const spec = mapped ? { name: mapped, subpath: '' } : packageNameOf(specifier);
      if (!spec) throw new Error(`${from}: unsupported import '${specifier}'`);
      let found;
      let within = bound;
      try {
        if (mapped) {
          try {
            found = locatePackage(spec.name, compilerDirectory, undefined, 'package is not installed');
            within = undefined;
          } catch {
            found = locatePackage(spec.name, dirname(from), projectRoot, 'package is not installed');
            within = projectRoot;
          }
        } else found = locatePackage(spec.name, dirname(from), dependencyScope(home, bound), 'package is not installed');
      } catch (error) {
        throw new Error(`${from}: package dependency ${specifier} cannot be compiled: ${error.message}`);
      }
      const known = packages.get(found.folder);
      if (known === undefined) packages.set(found.folder, spec.name);
      next = { file: packageFile(found, spec.name, spec.subpath, true), folder: found.folder, name: spec.name, bound: within };
    }
    const esm = isModuleFile(next.file, next.folder);
    return { ...next, esm, specifier, source: () => ts.createSourceFile(next.file, readFileSync(next.file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS),
      target: describe(next) };
  };
  while (pending.length) {
    const item = pending.pop();
    const { file, folder: home, name: owner, bound } = item;
    if (modules.has(file)) continue;
    const original = readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      modules.set(file, { file, requires: new Map(), builtins: new Map(), folder: home, package: owner, text: jsonModule(file, original) });
      continue;
    }
    // An ES module is read as the CommonJS module it behaves as (src/js-esm.mjs).
    const esm = isModuleFile(file, home);
    const imported = new Map();
    let commonJs = original;
    if (esm) {
      const resolver = describe(item);
      commonJs = esmToCommonJs(file, ts.createSourceFile(file, original, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS), specifier => {
        const found = resolver(specifier);
        imported.set(specifier, found);
        return found;
      });
    }
    const unwrapped = esm ? undefined : unwrapModule(ts.createSourceFile(file, original, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
    // Classes are read as constructor functions (src/js-classes.mjs).
    const classes = rewriteClassDeclarations(file, ts.createSourceFile(file, unwrapped ?? commonJs, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS), instanceFields);
    accessorNames(ts.createSourceFile(file, original, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS), accessors);
    classFiles ||= classes !== undefined;
    forIn ??= usesForIn(ts.createSourceFile(file, original, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)) ? file : undefined;
    // Object patterns and inline exported functions (src/js-rewrites.mjs).
    const lowered = lowerSource(file, classes ?? unwrapped ?? commonJs) ?? classes ?? unwrapped;
    const declared = functionVars(ts.createSourceFile(file, lowered ?? commonJs, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
    const text = declared?.text ?? lowered ?? commonJs;
    usesBuffer ||= /\bBuffer\b/u.test(text);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const requires = new Map();
    const builtins = new Map();
    for (const call of requireCalls(source)) {
      const at = () => {
        const { line, character } = source.getLineAndCharacterOfPosition(call.node.getStart(source));
        return `${file}:${line + 1}:${character + 1}`;
      };
      if (call.specifier === undefined) throw new Error(`${at()}: require needs one string literal argument`);
      if (esm) {
        const found = imported.get(call.specifier);
        if (found.builtin) builtins.set(call.specifier, found.builtin);
        else {
          requires.set(call.specifier, found.file);
          pending.push({ file: found.file, folder: found.folder, name: found.name, bound: found.bound });
        }
        continue;
      }
      if (call.specifier.startsWith('./') || call.specifier.startsWith('../')) {
        const target = resolveRelative(file, call.specifier, home, owner);
        requires.set(call.specifier, target);
        pending.push({ file: target, folder: home, name: owner, bound });
        continue;
      }
      const builtin = builtinModuleName(call.specifier);
      const mapped = builtin && builtinPackages.get(builtin);
      if (builtin && !mapped) {
        builtins.set(call.specifier, builtin);
        continue;
      }
      const spec = mapped ? { name: mapped, subpath: '' } : packageNameOf(call.specifier);
      if (!spec) throw new Error(`${at()}: unsupported require('${call.specifier}')`);
      let found;
      let within = bound;
      try {
        // A mapped built-in is the copy pinned with the compiler, else one the project installs.
        if (mapped) {
          try {
            found = locatePackage(spec.name, compilerDirectory, undefined, 'package is not installed');
            within = undefined;
          } catch {
            found = locatePackage(spec.name, dirname(file), projectRoot, 'package is not installed');
            within = projectRoot;
          }
        } else found = locatePackage(spec.name, dirname(file), dependencyScope(home, bound), 'package is not installed');
      } catch (error) {
        const what = mapped ? `the Node.js built-in ${builtin} (compiled from the package ${mapped}, see --builtin-package)` : `package dependency ${call.specifier}`;
        throw new Error(`${at()}: ${what} cannot be compiled: ${error.message}`);
      }
      // The package a built-in maps to requiring that built-in itself would load itself in place
      // of Node.js's module: no package provides it there.
      if (mapped && found.folder === home) {
        throw new Error(`${at()}: require('${call.specifier}') is the Node.js built-in ${builtin}, which compiles from the package ${mapped} (see --builtin-package); ${mapped} requires it itself, so no compiled module provides it`);
      }
      const known = packages.get(found.folder);
      if (known === undefined) packages.set(found.folder, spec.name);
      const target = packageFile(found, spec.name, spec.subpath);
      requires.set(call.specifier, target);
      pending.push({ file: target, folder: found.folder, name: spec.name, bound: within });
    }
    modules.set(file, { file, requires, builtins, folder: home, package: owner, ...(esm ? { esm } : {}), ...(text === original ? {} : { text }),
      ...(declared ? { functionVars: declared.positions } : {}) });
  }
  checkModuleGraph(name, modules);
  const shadowing = instanceFields.find(field => accessors.has(field.name));
  if (shadowing) {
    throw packageError(name, `the class field ${shadowing.name} at ${shadowing.at} has the name of an accessor of the package, which is unsupported`);
  }
  if (classFiles && forIn) {
    throw packageError(name, `for...in in ${forIn} is unsupported in a package with classes (it would list their prototype methods)`);
  }
  usesBuffer ||= Boolean(types && /\bBuffer\b/u.test(readFileSync(types, 'utf8')));
  return { name, folder, entry, types: types && realpathSync.native(types), modules, packages, usesBuffer };
}

// A JSON module as the CommonJS module Node.js makes of it.
function jsonModule(file, text) {
  const source = text.replace(/^\uFEFF/u, '');
  try {
    JSON.parse(source, (key, value) => {
      // A `__proto__` key is an ordinary property in JSON, and sets the prototype in an object literal.
      if (key === '__proto__') throw new Error('a `__proto__` key is unsupported');
      return value;
    });
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
  return `module.exports = (${source});\n`;
}

// What an ES module cannot do in the CommonJS form the lane reads: take part in an import cycle
// (whose bindings are live and hoisted), or be loaded by `require`.
function checkModuleGraph(name, modules) {
  const state = new Map();
  const stack = [];
  (function visit(file) {
    state.set(file, 'loading');
    stack.push(file);
    const module = modules.get(file);
    for (const target of module.requires.values()) {
      if (!module.esm && modules.get(target)?.esm) {
        throw packageError(name, `require() of the ES module ${target} from the CommonJS module ${file} is unsupported`);
      }
      if (state.get(target) === 'loading') {
        const cycle = stack.slice(stack.indexOf(target));
        if (cycle.some(member => modules.get(member).esm)) throw packageError(name, `an import cycle through an ES module is unsupported: ${cycle.join(', ')}`);
      } else if (!state.has(target)) visit(target);
    }
    stack.pop();
    state.set(file, 'loaded');
  })([...modules.keys()][0]);
}

// Resolve the declaration branch independently, with the same ordering
// and fallback rules as the CommonJS implementation.
function exportTypes(data, name) {
  const selected = exportTarget(data, '', name, new Set([...requireConditions, 'types']));
  return selected && /\.d\.[cm]?ts$/u.test(selected) ? selected : undefined;
}

// A module whose whole body is a function called once with its `exports` (the "non-node
// wrapper" of xpath and similar UMD builds):
//
//   var lib = (typeof exports === 'undefined') ? {} : exports;
//   (function (exports) { "use strict"; ... exports.select = ...; })(lib);
//
// On Node the function runs once, at load time, with the module's own `exports`, so its body
// behaves exactly as the module's top level would: the same object is `exports`, and its
// declarations are visible to nothing else. The module is read with the wrapper blanked out
// (positions are unchanged), when that equivalence is evident: the module's other statements
// only alias `exports`; the body uses no `this`, `arguments` or `return` of the wrapper, and
// declares no name the module or CommonJS already binds. Returns the new text, or undefined.
export function unwrapModule(source) {
  const text = source.text;
  const isExports = node => {
    node = stripParens(node);
    if (ts.isIdentifier(node)) return node.text === 'exports';
    if (ts.isPropertyAccessExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === 'module' && node.name.text === 'exports';
    if (!ts.isConditionalExpression(node)) return false;
    // `typeof exports === 'undefined' ? {} : exports` (or the negation): `exports` on Node.
    const test = stripParens(node.condition);
    if (!ts.isBinaryExpression(test)) return false;
    const operator = test.operatorToken.kind;
    const equal = operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsToken;
    if (!equal && operator !== ts.SyntaxKind.ExclamationEqualsEqualsToken && operator !== ts.SyntaxKind.ExclamationEqualsToken) return false;
    const [a, b] = [stripParens(test.left), stripParens(test.right)];
    const typeofExports = item => ts.isTypeOfExpression(item) && ts.isIdentifier(stripParens(item.expression)) && stripParens(item.expression).text === 'exports';
    const undefinedText = item => ts.isStringLiteral(item) && item.text === 'undefined';
    if (!(typeofExports(a) && undefinedText(b) || typeofExports(b) && undefinedText(a))) return false;
    return isExports(equal ? node.whenFalse : node.whenTrue);
  };
  const aliases = new Set();
  let wrapper;
  for (const statement of source.statements) {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer || !isExports(declaration.initializer)) return undefined;
        aliases.add(declaration.name.text);
      }
      continue;
    }
    const call = ts.isExpressionStatement(statement) && stripParens(statement.expression);
    const fn = call && ts.isCallExpression(call) && stripParens(call.expression);
    if (wrapper || !fn || !ts.isFunctionExpression(fn) || fn.asteriskToken || fn.modifiers?.length || !fn.body) return undefined;
    if (fn.parameters.length > 1 || call.arguments.length !== fn.parameters.length) return undefined;
    if (fn.parameters.length) {
      const [parameter] = fn.parameters;
      const [argument] = call.arguments;
      if (!ts.isIdentifier(parameter.name) || parameter.name.text !== 'exports' || parameter.initializer || parameter.dotDotDotToken) return undefined;
      if (!(isExports(argument) || ts.isIdentifier(argument) && aliases.has(argument.text))) return undefined;
    }
    wrapper = { statement, fn };
  }
  if (!wrapper) return undefined;
  // The wrapper's own `this`, `arguments` and `return`, and the names its body declares.
  const { fn } = wrapper;
  const declared = new Set();
  let own = true;
  // Names the body's top level declares (`let`, `const`, classes and functions there, and `var`
  // anywhere outside nested functions); the wrapper's `this`, `arguments` and `return`.
  for (const statement of fn.body.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) declared.add(statement.name.text);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) declared.add(declaration.name.text);
    }
  }
  (function visit(node, arrow) {
    if (!own) return;
    if (node !== fn.body && ts.isFunctionLike(node)) {
      // An arrow function sees the wrapper's `this` and `arguments` (its `return` is its own).
      if (ts.isArrowFunction(node)) ts.forEachChild(node, child => visit(child, true));
      return;
    }
    if (ts.isReturnStatement(node) && !arrow || node.kind === ts.SyntaxKind.ThisKeyword
        || ts.isIdentifier(node) && node.text === 'arguments') own = false;
    if (!arrow && ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
      for (const declaration of node.declarations) if (ts.isIdentifier(declaration.name)) declared.add(declaration.name.text);
    }
    ts.forEachChild(node, child => visit(child, arrow));
  })(fn.body, false);
  if (!own) return undefined;
  for (const name of ['exports', 'require', 'module', '__filename', '__dirname', ...aliases]) if (declared.has(name)) return undefined;
  const blank = (from, to) => text.slice(from, to).replace(/[^\r\n]/gu, ' ');
  const { statement } = wrapper;
  const open = fn.body.getStart(source) + 1;
  const close = fn.body.end - 1;
  return text.slice(0, statement.getStart(source)) + blank(statement.getStart(source), open) + text.slice(open, close)
    + blank(close, statement.end) + text.slice(statement.end);
}

// Module variables initialized with an anonymous function expression and never changed
// (`var hMap = function (cd, mb, r) { ... };`) read as function declarations
// (`function hMap (cd, mb, r) { ... }`), so they lower like other top-level functions: the
// declaration is written over the same characters, so positions do not change. A function
// declaration would be bound before the module runs, the variable only when its statement runs:
// the evaluator binds these declarations at their statement (`positions`), as the variable was.
// The function's `name` is the variable's either way. Undefined when no variable qualifies.
export function functionVars(source) {
  const text = source.text;
  // Whether a name at `node` is declared by an enclosing function, catch clause or block
  // (shadowing the module's binding).
  const isFunction = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node);
  const bindsIn = (scope, name) => {
    let found = false;
    const named = declaration => declaration.name && ts.isIdentifier(declaration.name) && declaration.name.text === name;
    if (isFunction(scope)) {
      if (scope.parameters.some(parameter => !ts.isIdentifier(parameter.name) || named(parameter))) return true;
      if (ts.isFunctionExpression(scope) && named(scope)) return true;
      (function visit(child) {
        if (found || child !== scope && isFunction(child) && !ts.isFunctionDeclaration(child)) return;
        if (child !== scope && ts.isFunctionDeclaration(child)) {
          if (named(child)) found = true;
          return;
        }
        if (ts.isVariableDeclarationList(child) && !(child.flags & ts.NodeFlags.BlockScoped) && child.declarations.some(item => !ts.isIdentifier(item.name) || named(item))) found = true;
        ts.forEachChild(child, visit);
      })(scope.body ?? scope);
      return found;
    }
    if (ts.isCatchClause(scope)) return Boolean(scope.variableDeclaration && (!ts.isIdentifier(scope.variableDeclaration.name) || named(scope.variableDeclaration)));
    if (ts.isBlock(scope) || ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
      const statements = ts.isBlock(scope) ? scope.statements : [];
      const list = ts.isBlock(scope) ? undefined : scope.initializer;
      if (list && ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.BlockScoped && list.declarations.some(item => !ts.isIdentifier(item.name) || named(item))) return true;
      return statements.some(statement => (ts.isClassDeclaration(statement) && named(statement))
        || ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.BlockScoped
          && statement.declarationList.declarations.some(item => !ts.isIdentifier(item.name) || named(item)));
    }
    return false;
  };
  const shadowed = (node, name) => {
    for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) if (bindsIn(scope, name)) return true;
    return false;
  };
  // Module-level declarations of each name, and names whose module binding code changes.
  const counts = new Map();
  const changed = new Set();
  for (const statement of source.statements) {
    const names = ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(item => ts.isIdentifier(item.name) ? item.name.text : '')
      : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name ? [statement.name.text] : [];
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  (function visit(node) {
    if (ts.isIdentifier(node) && !shadowed(node, node.text)) {
      const parent = node.parent;
      const target = parent && (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && stripParens(parent.left) === node
        || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator)
        || (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === node);
      if (target || node.text === 'arguments') changed.add(node.text);
    }
    ts.forEachChild(node, visit);
  })(source);
  const edits = [];
  const positions = new Set();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || statement.modifiers?.length) continue;
    const flags = statement.declarationList.flags & ts.NodeFlags.BlockScoped;
    if (flags && flags !== ts.NodeFlags.Const) continue;
    const [declaration, ...others] = statement.declarationList.declarations;
    if (others.length || !ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
    const name = declaration.name.text;
    const fn = stripParens(declaration.initializer);
    const arrow = ts.isArrowFunction(fn) && !usesArrowScope(fn);
    if (!(ts.isFunctionExpression(fn) && !fn.name && !fn.asteriskToken || arrow) || fn.modifiers?.length || fn.typeParameters) continue;
    if (counts.get(name) !== 1 || changed.has(name)) continue;
    const start = statement.getStart(source);
    if (arrow) {
      // `const f = x => x + 1` binds what `function f(x) { return x + 1 }` does, when the arrow
      // does not read the `this` or `arguments` around it.
      const parameters = fn.parameters.length ? text.slice(fn.parameters[0].getStart(source), fn.parameters.at(-1).end) : '';
      const body = text.slice(fn.body.getStart(source), fn.body.end);
      const written = `function ${name}(${parameters}) ${ts.isBlock(fn.body) ? body : `{ return ${body}; }`}`;
      const lines = value => value.split('\n').length;
      if (lines(written) > lines(text.slice(start, statement.end))) continue;
      edits.push({ from: start, to: statement.end, text: written + '\n'.repeat(lines(text.slice(start, statement.end)) - lines(written)) });
      positions.add(start);
      continue;
    }
    const open = fn.parameters.pos - 1; // the parameter list's '('
    const head = `function ${name}`;
    if (text[open] !== '(' || open - start < head.length) continue;
    edits.push({ from: start, to: open, text: head }, { from: fn.end, to: statement.end, text: '' });
    positions.add(start);
  }
  if (!edits.length) return undefined;
  const blank = (from, to) => text.slice(from, to).replace(/[^\r\n]/gu, ' ');
  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    result += text.slice(cursor, edit.from) + edit.text + blank(Math.min(edit.from + edit.text.length, edit.to), edit.to);
    cursor = edit.to;
  }
  return { text: result + text.slice(cursor), positions };
}

function stripParens(node) {
  while (node && ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Whether an arrow function reads the `this`, `arguments`, `super` or `new.target` around it.
function usesArrowScope(arrow) {
  let found = false;
  (function visit(node) {
    if (found || node !== arrow && ts.isFunctionLike(node) && !ts.isArrowFunction(node) || ts.isClassLike(node)) return;
    if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword || ts.isMetaProperty(node)
        || ts.isIdentifier(node) && node.text === 'arguments') found = true;
    else ts.forEachChild(node, visit);
  })(arrow);
  return found;
}
