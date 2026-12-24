import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareStrings } from './support/compare.mjs';

const require = createRequire(import.meta.url);

function workspace(t) {
  const tmp = resolve(tmpdir());
  const root = mkdtempSync(join(tmp, 'ts-rust-arrow-'));
  t.after(() => {
    assert.equal(dirname(root), tmp);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root, write: (name, text) => writeFileSync(join(root, name), text),
    run: (exe, args) => {
      const result = spawnSync(exe, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
      assert.ifError(result.error);
      return result;
    },
  };
}

function compilerArgs() {
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  return ['--input', 'entry.ts', '--output', 'generated.rs', ...(emitter ? ['--emitter', emitter] : [])];
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

test('typed const arrows preserve concise and block bodies across module imports and re-exports', async t => {
  const { root, write, run } = workspace(t);
  write('source.ts', 'export const BASE = 6 / 2, scale = (n: number): number => n * BASE;');
  write('entry.ts', "import { BASE, scale } from './source'; export { scale as timesThree } from './source';\n"
    + 'export const OFFSET = (BASE - 1) * 2 % 3 + 1, NEGATIVE_ZERO = -1 * 0;\n'
    + 'export const adjusted = (n: number): number => { if (n < 0) return scale(-n); return scale(n) + OFFSET; };\n'
    + 'export const marked = (n: number): boolean => adjusted(n) >= 8;\n');
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  assert.ok(Object.is(js.NEGATIVE_ZERO, -0));
  success(frontEnd(root, compilerArgs()));
  write('main.rs', 'mod generated; fn main() { assert!(generated::NEGATIVE_ZERO.is_sign_negative()); for n in [-4.0, 0.0, 5.0] { '
    + 'println!("{},{},{}", generated::timesThree(n), generated::adjusted(n), generated::marked(n)); }}');
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  const expected = [-4, 0, 5].map(n => [js.timesThree(n), js.adjusted(n), js.marked(n)].join(','));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
});

test('exported curried arrows pass captured values to callbacks', async t => {
  await compareStrings(t, `
export const f = (n: number) => (g: (x: number) => number) => g(n);
export function main(): string { return String(f(8)(n => n * 2)); }
`, ['main']);
});

test('an exported arrow with a rest parameter of a tuple type takes its elements', async t => {
  await compareStrings(t, `
export const f = (...ns: [number, string]): string => ns[1] + ns[0] + ns.length;
export function main(): string { return f(3, 'n'); }
`, ['main']);
});

test('unsupported async, generic and rest arrow shapes cannot replace existing output', async t => {
  for (const [source, error] of [
    ['export const f = async (ns: number[]): Promise<number> => { for await (const n of ns) ns.push(n); return 0; };',
      /reading a shared collection copies it, but the surrounding statement may change it in place/u],
    ['export const f = <T>(n: T): T => n;', /non-generic|at least one supported export/u],
    ['export const singular = 1 / 0;', /must produce a finite number/u],
  ]) {
    await t.test(source, child => {
      const { root, write, run } = workspace(child);
      write('entry.ts', source);
      write('generated.rs', 'previous output');
      const result = frontEnd(root, compilerArgs());
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, error);
      assert.equal(readFileSync(join(root, 'generated.rs'), 'utf8'), 'previous output');
    });
  }
});
