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
