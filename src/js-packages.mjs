// Untyped JavaScript packages compiled from their own source (`--compile-package`).
//
// A selected package must be an installed CommonJS package. Its runtime entry and every
// module it reaches through static relative `require()` calls are loaded as JavaScript. The
// package's own declaration file (`types`) seeds static type inference (src/infer.mjs); it is
// never used as an implementation. Nothing in the package is evaluated.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { insideDirectory } from './package-resolution.mjs';

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/u;
const requireConditions = ['require', 'node', 'default'];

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

function selectCondition(entry, name) {
  if (typeof entry === 'string' || entry === null || entry === undefined) return entry;
  if (Array.isArray(entry) || typeof entry !== 'object') throw packageError(name, 'array or nonstandard export targets are unsupported');
  for (const [condition, target] of Object.entries(entry)) {
    if (requireConditions.includes(condition)) {
      const selected = selectCondition(target, name);
      if (selected !== undefined) return selected;
    }
  }
  return undefined;
}

// The `exports` target of a subpath (`.` for the root) under the `require` conditions, or
// undefined when the package has no `exports`.
function exportTarget(data, subpath, name) {
  if (data.exports === undefined) return undefined;
  const map = typeof data.exports === 'object' && data.exports && !Array.isArray(data.exports)
    && Object.keys(data.exports).some(key => key.startsWith('.')) ? data.exports : { '.': data.exports };
  const key = subpath ? './' + subpath : '.';
  if (!Object.hasOwn(map, key)) throw packageError(name, `the package exports no subpath ${key}`);
  const target = selectCondition(map[key], name);
  if (typeof target !== 'string') throw packageError(name, `the package has no CommonJS entry for ${key}`);
  return target.startsWith('.') ? target : './' + target;
}

// Node's CommonJS file resolution for a relative request inside a package: the exact file,
// then `.js` and `.cjs`, then a directory's `index.js`. JSON, native addons and `main` fields
// of nested directories are not modules this compiler accepts.
function resolveRelative(from, request, folder, name) {
  const base = resolve(dirname(from), request);
  const candidates = [base, base + '.js', base + '.cjs', join(base, 'index.js')];
  const found = candidates.find(regularFile);
  if (!found) throw packageError(name, `cannot resolve require('${request}') from ${relative(folder, from)}`);
  const exact = realpathSync.native(found);
  if (!inside(folder, exact)) throw packageError(name, `require('${request}') escapes the package`);
  if (relative(folder, exact).split(sep).includes('node_modules')) throw packageError(name, `require('${request}') reaches a nested package`);
  if (!['.js', '.cjs'].includes(extname(exact))) throw packageError(name, `require('${request}') must load a .js or .cjs module`);
  return exact;
}

// Node.js built-in modules (`fs`, `node:worker_threads`): a package may require them, but they
// are not compiled (see src/js-eval.mjs: their members exist only for load-time feature tests).
export function builtinModuleName(specifier) {
  const name = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return builtinModules.includes(name) ? name : undefined;
}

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
function locatePackage(name, fromDirectory, projectRoot, describe) {
  let directory = resolve(fromDirectory);
  // Compare normalized paths: a project given with `/` separators on Windows is the same root.
  if (projectRoot) projectRoot = resolve(projectRoot);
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
  if (data.type === 'module') throw packageError(name, 'only CommonJS packages can be compiled from JavaScript source');
  // A legacy `browser` field remaps files for browser bundles; Node ignores it, and so does a
  // native target.
  return { folder, data };
}

// The CommonJS file a package request (`name` or `name/sub`) loads.
function packageFile(found, name, subpath) {
  const { folder, data } = found;
  let main = exportTarget(data, subpath, name);
  if (main === undefined) main = subpath ? './' + subpath : data.main ?? 'index.js';
  if (!main.startsWith('.')) main = './' + main;
  return resolveRelative(join(folder, 'package.json'), main, folder, name);
}

// Locate one selected package from the importing file's directory, as Node does, without
// leaving the project root, and load its module graph: every module reached through static
// `require` calls, relative ones inside a package and bare ones naming other installed
// packages, which are compiled from source with it (found from the requiring module as Node's
// `require` finds them). Node.js built-in modules are recorded, not loaded.
export function loadPackage(name, fromDirectory, projectRoot) {
  if (!packageName.test(name)) throw new Error('Expected an exact package name after --compile-package: ' + name);
  const root = locatePackage(name, fromDirectory, projectRoot, 'package is not installed within the selected project');
  const { folder, data } = root;
  const entry = packageFile(root, name, '');
  const typesTarget = exportTypes(data) ?? data.types ?? data.typings;
  const types = typesTarget && resolve(folder, typesTarget);
  if (types && (!regularFile(types) || !inside(folder, realpathSync.native(types)))) {
    throw packageError(name, 'declared types file is missing or outside the package');
  }

  // The module graph reached through static requires. `packages`: the folder of every package
  // the graph reaches -> its name.
  const packages = new Map([[folder, name]]);
  const modules = new Map();
  const pending = [{ file: entry, folder, name }];
  while (pending.length) {
    const { file, folder: home, name: owner } = pending.pop();
    if (modules.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const requires = new Map();
    const builtins = new Map();
    for (const call of requireCalls(source)) {
      const at = () => {
        const { line, character } = source.getLineAndCharacterOfPosition(call.node.getStart(source));
        return `${file}:${line + 1}:${character + 1}`;
      };
      if (call.specifier === undefined) throw new Error(`${at()}: require needs one string literal argument`);
      if (call.specifier.startsWith('./') || call.specifier.startsWith('../')) {
        const target = resolveRelative(file, call.specifier, home, owner);
        requires.set(call.specifier, target);
        pending.push({ file: target, folder: home, name: owner });
        continue;
      }
      const builtin = builtinModuleName(call.specifier);
      if (builtin) {
        builtins.set(call.specifier, builtin);
        continue;
      }
      const spec = packageNameOf(call.specifier);
      if (!spec) throw new Error(`${at()}: unsupported require('${call.specifier}')`);
      let found;
      try {
        found = locatePackage(spec.name, dirname(file), projectRoot, 'package is not installed');
      } catch (error) {
        throw new Error(`${at()}: package dependency ${call.specifier} cannot be compiled: ${error.message}`);
      }
      const known = packages.get(found.folder);
      if (known === undefined) packages.set(found.folder, spec.name);
      const target = packageFile(found, spec.name, spec.subpath);
      requires.set(call.specifier, target);
      pending.push({ file: target, folder: found.folder, name: spec.name });
    }
    modules.set(file, { file, requires, builtins, folder: home, package: owner });
  }
  return { name, folder, entry, types: types && realpathSync.native(types), modules, packages };
}

// The `types` of the root export's `require` branch (`exports['.'].node.require.types`).
function exportTypes(data) {
  if (data.exports === undefined || typeof data.exports !== 'object' || data.exports === null) return undefined;
  const root = Object.keys(data.exports).some(key => key.startsWith('.')) ? data.exports['.'] : data.exports;
  let found;
  (function visit(entry) {
    if (found !== undefined || !entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    let selected = false;
    for (const [condition, target] of Object.entries(entry)) {
      if (condition === 'types' && typeof target === 'string' && !selected) {
        found = target;
        return;
      }
      if (requireConditions.includes(condition)) {
        if (typeof target === 'object') visit(target);
        selected = true;
        if (found !== undefined || typeof target === 'string') return;
      }
    }
  })(root);
  return found;
}
