import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareStrings } from './support/compare.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-destructure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

const SOURCE = `
export function first(line: string): string {
  const [name, , third = 'none', ...rest] = line.trim().split(/\\s+/);
  return (name ?? '?') + ':' + third + ':' + rest.join(',') + ':' + rest.slice(-2, 5).length;
}
export function words(items: readonly string[]): string {
  const [a, b] = items;
  return (a ?? '-') + (b ?? '-') + items.slice(1).join('') + items.slice(-1).join('') + items.slice(5, 1).length;
}
interface Def { name: string }
const alpha: Def = { name: 'alpha' };
const beta: Def = { name: 'beta' };
export const TABLE: Record<string, Def> = { alpha, beta, gamma: { name: 'g' } };
export function tokens(text: string): string {
  const parts = text.split(' ');
  let i = 0;
  let out = '';
  while (i < parts.length) {
    const op = parts[i++]!;
    const def = TABLE[op];
    out += op + (def === undefined ? '-' : def.name) + (--i) + (++i) + (i--) + (i++) + '|';
  }
  return out;
}
export function numbers(values: readonly number[]): string {
  const [head = -1, ...tail] = values.slice(1, -1);
  return head + '/' + tail.join(';');
}
`;

test('array destructuring, slice, increments and shorthand tables match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const lines = [];
  const rust = [];
  const t16 = text => `${JSON.stringify(text)}.encode_utf16().collect::<Vec<u16>>()`;
  for (const line of ['', 'a', '  a b c d e f  ', 'x  y']) {
    lines.push(js.first(line));
    rust.push(`println!("{}", String::from_utf16(&g::first(${t16(line)})).unwrap());`);
  }
  for (const items of [[], ['p'], ['p', 'q', 'r'], ['1', '2', '3', '4', '5', '6', '7']]) {
    lines.push(js.words(items));
    rust.push(`println!("{}", String::from_utf16(&g::words(&[${items.map(t16).join(', ')}])).unwrap());`);
  }
  for (const values of [[], [1], [1, 2], [1, 2.5, 3, 4]]) {
    lines.push(js.numbers(values));
    rust.push(`println!("{}", String::from_utf16(&g::numbers(&[${values.map(v => v + '_f64').join(', ')}])).unwrap());`);
  }
  for (const text of ['alpha beta x gamma', '', 'beta']) {
    lines.push(js.tokens(text));
    rust.push(`println!("{}", String::from_utf16(&g::tokens(${t16(text)})).unwrap());`);
  }
  success(compile());
  write('main.rs', ['#[allow(dead_code)]', 'mod generated;', 'use generated as g;', 'fn main() {',
    ...rust.map(line => '    ' + line), '}'].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

// Locals declared without a value and first assigned by a destructuring assignment: the block the
// assignment runs in assigns them for certain.
const LATE = `
function pair(): [number, string] { return [1, 'a']; }
export function tuple(): string {
  let x: number, y: string;
  [x, y] = pair();
  return x + y;
}
export function record(): string {
  let x: number, y: string;
  ({ x, y } = { x: 2, y: 'b' });
  return x + y;
}
export function rest(): string {
  let first: number, others: number[];
  const all: [number, ...number[]] = [1, 2, 3];
  [first, ...others] = all;
  return first + others.join();
}
export function split(): string {
  let k: string, v: string;
  [k, v] = 'a=b'.split('=') as [string, string];
  return k + v;
}
`;

test('a destructuring assignment initializes locals declared without a value', t =>
  compareStrings(t, LATE, ['tuple', 'record', 'rest', 'split']));

// Elements of a module collection bound by a destructuring assignment are the collection's own,
// and a module initializer may change a collection it is given.
const MODULE_BOUND = `
const rows: string[][] = [['x', 'y'], ['z']];
const words: string[] = ['p', 'q'];
const names: string[] = [];
function register(list: string[], n: string): number { list.push(n); return list.length; }
const A = register(names, 'a');
const B = register(names, 'b');
export function a(): string {
  let first: string[] | undefined;
  [first] = rows;
  first!.push('q');
  return \`\${first}|\${rows[0]}\`;
}
export function b(): string {
  let head: string | undefined;
  let rest: string[];
  [head, ...rest] = words;
  rest.push('r');
  return \`\${head}|\${rest}|\${words}\`;
}
export function c(): string { return \`\${A}\${B}\${names.join()}\`; }
`;

test('module collections bound by destructuring, and initializers that change them', t => compareStrings(t, MODULE_BOUND, ['a', 'b', 'c']));
