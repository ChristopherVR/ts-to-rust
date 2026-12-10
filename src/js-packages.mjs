// Untyped JavaScript packages compiled from their own source (`--compile-package`).
//
// A selected package must be an installed CommonJS package. Its runtime entry and every
// module it reaches through static relative `require()` calls are loaded as JavaScript. The
// package's own declaration file (`types`) seeds static type inference (src/infer.mjs); it is
// never used as an implementation. Nothing in the package is evaluated.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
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

// Node's CommonJS file resolution for a relative request inside the package: the exact file,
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

// Locate one selected package from the importing file's directory, as Node does, without
// leaving the project root.
export function loadPackage(name, fromDirectory, projectRoot) {
  if (!packageName.test(name)) throw new Error('Expected an exact package name after --compile-package: ' + name);
  let directory = resolve(fromDirectory);
  // Compare normalized paths: a project given with `/` separators on Windows is the same root.
  if (projectRoot) projectRoot = resolve(projectRoot);
  let manifest;
  for (;;) {
    const candidate = join(directory, 'node_modules', ...name.split('/'), 'package.json');
    if (regularFile(candidate)) {
      manifest = candidate;
      break;
    }
    const parent = dirname(directory);
    if (parent === directory || projectRoot && !inside(projectRoot, parent) && parent !== projectRoot) break;
    directory = parent;
  }
  if (!manifest) throw packageError(name, 'package is not installed within the selected project');
  const folder = realpathSync.native(dirname(manifest));
  const data = JSON.parse(readFileSync(manifest, 'utf8'));
  if (data.name !== name) throw packageError(name, 'package metadata name does not match');
  if (data.type === 'module') throw packageError(name, 'only CommonJS packages can be compiled from JavaScript source');
  if (Object.hasOwn(data, 'browser')) throw packageError(name, 'legacy browser remapping is unsupported');
  let main = data.exports !== undefined
    ? selectCondition(typeof data.exports === 'object' && data.exports && !Array.isArray(data.exports)
      && Object.keys(data.exports).some(key => key.startsWith('.')) ? data.exports['.'] : data.exports, name)
    : data.main ?? 'index.js';
  if (typeof main !== 'string') throw packageError(name, 'package has no CommonJS entry for its root');
  if (!main.startsWith('.')) main = './' + main;
  const entry = resolveRelative(join(folder, 'package.json'), main, folder, name);
  const typesField = data.types ?? data.typings;
  const types = typesField && resolve(folder, typesField);
  if (types && (!regularFile(types) || !inside(folder, realpathSync.native(types)))) {
    throw packageError(name, 'declared types file is missing or outside the package');
  }

  // The module graph reached through static relative requires.
  const modules = new Map();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (modules.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const requires = new Map();
    for (const call of requireCalls(source)) {
      if (call.specifier === undefined) {
        const { line, character } = source.getLineAndCharacterOfPosition(call.node.getStart(source));
        throw new Error(`${file}:${line + 1}:${character + 1}: require needs one string literal argument`);
      }
      if (!call.specifier.startsWith('./') && !call.specifier.startsWith('../')) {
        const { line, character } = source.getLineAndCharacterOfPosition(call.node.getStart(source));
        throw new Error(`${file}:${line + 1}:${character + 1}: package dependency ${call.specifier} is not compiled; only relative requires inside the package are supported`);
      }
      const target = resolveRelative(file, call.specifier, folder, name);
      requires.set(call.specifier, target);
      pending.push(target);
    }
    modules.set(file, { file, requires });
  }
  return { name, folder, entry, types: types && realpathSync.native(types), modules };
}
