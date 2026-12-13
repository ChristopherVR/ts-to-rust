import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPackage } from '../src/js-packages.mjs';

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
