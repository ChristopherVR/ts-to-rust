// The command line has `rustfmt` set the lines of what it writes (src/format.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli } from './support/front-end.mjs';

const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
const LONG = `{ text: 'one', count: 1 }, { text: 'two', count: 2 }, { text: 'three', count: 3 }, { text: 'four', count: 4 }`;

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-format-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'parts'));
  writeFileSync(join(root, 'parts', 'item.ts'), `export interface Item { text: string; count: number }\n/** Every item. */\nexport const all = (): Item[] => [${LONG}]; // kept\n`);
  writeFileSync(join(root, 'entry.ts'), `import { all } from './parts/item';\nexport const main = (): string => all().map(item => \`\${item.text}: \${item.count}\`).join(', ');\n`);
  const run = (args, env = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args, ...emitter ? ['--emitter', emitter] : []], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const text = path => readFileSync(join(root, path), 'utf8');
  const check = (...paths) => spawnSync('rustfmt', ['--check', '--edition', '2024', ...paths], { cwd: root, encoding: 'utf8' });
  return { root, run, text, check };
}

test('every file of a program has its lines set', t => {
  const { run, text, check } = project(t);
  assert.equal(run(['--input', 'entry.ts', '--output', 'entry.rs']).stderr, '');
  assert.equal(check('entry.rs').status, 0);
  const item = text('entry/parts/item.rs');
  assert.ok(item.split('\n').every(line => line.length <= 100), item);
  assert.match(item, /\/\/\/ Every item\./u);
  // Converting again knows the files as its own, and writes the same.
  run(['--input', 'entry.ts', '--output', 'entry.rs']);
  assert.equal(text('entry/parts/item.rs'), item);
});

test('the settings of the project hold', t => {
  const { root, run, text } = project(t);
  writeFileSync(join(root, 'rustfmt.toml'), 'hard_tabs = true\n');
  run(['--input', 'entry.ts', '--output', 'entry.rs']);
  assert.match(text('entry/parts/item.rs'), /^\t\S/mu);
});

test('--no-format leaves the lines as they are', t => {
  const { run, text } = project(t);
  run(['--input', 'entry.ts', '--output', 'entry.rs', '--no-format']);
  assert.ok(text('entry/parts/item.rs').split('\n').some(line => line.length > 150));
});

test('a batch writes what single conversions write', t => {
  const { run, text } = project(t);
  run(['batch', '--output-dir', 'out', '--jobs', '2', 'entry.ts', 'parts/item.ts']);
  run(['--input', 'entry.ts', '--output', 'entry.rs', '--single-file']);
  run(['--input', 'parts/item.ts', '--output', 'item.rs', '--single-file']);
  assert.equal(text('out/entry.rs'), text('entry.rs'));
  assert.equal(text('out/parts/item.rs'), text('item.rs'));
});

test('without rustfmt the program is written, and a note says what it lacks', t => {
  const { run, text } = project(t);
  // (Node.js itself is started by its path.)
  const env = Object.fromEntries(Object.keys(process.env).filter(name => name.toUpperCase() === 'PATH').map(name => [name, '']));
  if (!emitter) return t.skip('the emitter is built with Cargo, which needs the PATH');
  assert.match(run(['--input', 'entry.ts', '--output', 'entry.rs'], env).stderr, /rustfmt/u);
  assert.match(text('entry.rs'), /pub fn main/u);
});
