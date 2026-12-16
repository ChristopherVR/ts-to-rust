import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { success, workspace } from './support/compare.mjs';

const require = createRequire(import.meta.url);

// Modules that import each other: JavaScript allows the cycle as long as no module reads a
// binding of another module of the cycle while it loads.
test('import cycles between functions match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-cycle-');
  write('entry.ts', [
    "import { odd, label } from './parity.js';",
    "export const BASE = 10;",
    "export function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }",
    "export function main(): string { let error = ''; try { odd(-2); } catch (e) { error = String(e); }",
    "  return [even(10), odd(7), even(3)].join(',') + ' ' + label(4) + ' ' + error; }",
  ].join('\n'));
  write('parity.ts', [
    "import { even, BASE } from './entry.js';",
    "import { describe } from './names.js';",
    "const fail = (n: number): boolean => { throw new Error('negative ' + n + ' of ' + BASE); };",
    "export function odd(n: number): boolean { if (n < 0) return fail(n); return n === 0 ? false : even(n - 1); }",
    "export function label(n: number): string { return describe(n) + (n + BASE); }",
  ].join('\n'));
  write('names.ts', [
    "import { odd } from './parity.js';",
    "const PREFIX = 'n=';",
    "export function describe(n: number): string { return PREFIX + (odd(n) ? 'odd ' : 'even '); }",
  ].join('\n'));
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = JSON.stringify(require(join(root, 'bundle.cjs')).main());
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() { println!("{:?}", String::from_utf16_lossy(&generated::main().unwrap())); }',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
});

test('a cycle read while a module loads fails closed', async t => {
  for (const [label, line] of [
    ['a constant', 'export const NEXT = BASE + 1;'],
    // even() is hoisted, but helper() reads BASE, which entry.ts (evaluated after this module)
    // has not initialized yet.
    ['a call at load time', 'export const FLAG = helper();\nfunction helper(): number { return even(2) ? BASE : 0; }'],
    ['a class heritage', 'export class Sub extends Base {}'],
  ]) await t.test(label, child => {
    const { write, read, compile } = workspace(child, 'ts-rust-cycle-');
    write('entry.ts', [
      "import { odd } from './other.js';",
      "export const BASE = 10;",
      "export class Base { n = 1; }",
      "export function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }",
    ].join('\n'));
    write('other.ts', [
      "import { even, BASE, Base } from './entry.js';",
      "export function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }",
      line,
    ].join('\n'));
    write('generated.rs', 'previous output');
    const result = compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /part of an import cycle and may not be initialized yet/u);
    assert.equal(read('generated.rs'), 'previous output');
  });
});
