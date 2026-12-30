import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPackage } from '../src/js-packages.mjs';
import { analyzeFile } from '../src/transpile.mjs';
import { workspaceRoot } from '../src/workspace-root.mjs';

test('CommonJS packages resolve installed siblings from an aliased project root', t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-aliased-project-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const alias = join(root, 'project-alias');
  const writePackage = (directory, name, source) => {
    const path = join(directory, 'node_modules', name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, main: 'index.js' }));
    writeFileSync(join(path, 'index.js'), source);
  };
  writePackage(project, 'wrapper', "module.exports = require('inside');");
  writePackage(project, 'inside', 'exports.value = 1;');
  symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const found = loadPackage('wrapper', alias, alias);
  assert.deepEqual([...found.packages.values()], ['wrapper', 'inside']);

  writePackage(root, 'outside', 'exports.value = 2;');
  writePackage(project, 'wrapper', "module.exports = require('outside');");
  assert.throws(() => loadPackage('wrapper', alias, alias), /outside: package is not installed/u);
});

// bun installs each package in a store (`node_modules/.bun/name@version/node_modules/name`)
// beside links to its dependencies, and links it into the workspace that uses it. Node finds a
// package's dependencies from its real location; so does the compiler, within that install tree.
test('a package linked from a store finds its dependencies beside it', t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-linked-store-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const link = (target, path) => {
    mkdirSync(join(path, '..'), { recursive: true });
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
  };
  const writePackage = (path, name, source) => {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, main: 'index.js' }));
    writeFileSync(join(path, 'index.js'), source);
  };
  const repository = join(root, 'repository');
  const store = join(repository, 'node_modules', '.bun');
  const decoder = join(store, 'decoder@1.0.0', 'node_modules', 'decoder');
  writePackage(decoder, 'decoder', "module.exports = require('inflate');");
  writePackage(join(store, 'inflate@2.0.0', 'node_modules', 'inflate'), 'inflate', 'exports.value = 1;');
  link(join(store, 'inflate@2.0.0', 'node_modules', 'inflate'), join(store, 'decoder@1.0.0', 'node_modules', 'inflate'));
  const workspace = join(repository, 'packages', 'core');
  link(decoder, join(workspace, 'node_modules', 'decoder'));
  const found = loadPackage('decoder', workspace, workspace);
  assert.deepEqual([...found.packages.values()], ['decoder', 'inflate']);

  // The install tree bounds the search: a package installed above the repository is not found.
  writePackage(join(root, 'node_modules', 'far'), 'far', 'exports.value = 2;');
  writePackage(decoder, 'decoder', "module.exports = require('far');");
  assert.throws(() => loadPackage('decoder', workspace, workspace), /far: package is not installed/u);
});

// npm, Yarn, bun and pnpm hoist the packages of a workspace's members to its root.
test('a member of a workspace finds the packages installed at the workspace root', t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const real = realpathSync.native(root);
  const directory = path => {
    mkdirSync(join(root, path), { recursive: true });
    return join(root, path);
  };
  const manifest = (path, data) => writeFileSync(join(directory(path), 'package.json'), JSON.stringify(data));
  const pnpm = text => writeFileSync(join(root, 'pnpm-workspace.yaml'), text);
  for (const path of ['src/core', 'packages/a', 'packages/deep/b', 'packages/old', 'other']) manifest(path, { name: path.replaceAll('/', '-') });
  directory('src/core/xml');
  directory('packages/loose/c');

  // An ancestor that declares no workspaces, or none that include the project, is not searched.
  assert.equal(workspaceRoot(join(root, 'src/core')), join(real, 'src', 'core'));
  manifest('.', { workspaces: ['src/core', './packages/*', '!packages/old'] });
  assert.equal(workspaceRoot(join(root, 'src/core')), real);
  assert.equal(workspaceRoot(join(root, 'src/core/xml')), real);
  assert.equal(workspaceRoot(join(root, 'packages/a')), real);
  for (const path of ['packages/deep/b', 'packages/old', 'other', 'packages/loose/c']) {
    assert.equal(workspaceRoot(join(root, path)), realpathSync.native(join(root, path)), path);
  }
  manifest('.', { workspaces: { packages: ['packages/**'] } });
  assert.equal(workspaceRoot(join(root, 'packages/deep/b')), real);
  assert.equal(workspaceRoot(join(root, 'src/core')), join(real, 'src', 'core'));
  pnpm("# members\npackages:\n  - 'src/*' # the library\n  - \"!other\"\ncatalog:\n  - packages/a\n");
  assert.equal(workspaceRoot(join(root, 'src/core')), real);
  assert.equal(workspaceRoot(join(root, 'packages/a')), join(real, 'packages', 'a'));
  pnpm('packages: ["packages/*", other]\n');
  assert.equal(workspaceRoot(join(root, 'other')), real);

  manifest('node_modules/shapes', { name: 'shapes', main: 'index.js', types: 'index.d.ts' });
  writeFileSync(join(root, 'node_modules/shapes/index.js'), 'exports.area = function (w, h) { return w * h; };');
  writeFileSync(join(root, 'node_modules/shapes/index.d.ts'), 'export declare function area(w: number, h: number): number;');
  writeFileSync(join(root, 'other/tsconfig.json'), JSON.stringify({ include: ['*.ts'],
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true } }));
  const entry = join(root, 'other/entry.ts');
  writeFileSync(entry, "import { area } from 'shapes'; export function size(w: number): number { return area(w, 2); }");
  const convert = () => analyzeFile(entry, join(root, 'other/tsconfig.json'), { compilePackages: ['shapes'] });
  assert.equal(convert().version, 1);
  pnpm('packages: ["packages/*"]\n');
  assert.throws(convert, /shapes: package is not installed within the selected project/u);
});
