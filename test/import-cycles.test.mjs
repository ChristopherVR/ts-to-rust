import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareAwaited, rejects, success, workspace } from './support/compare.mjs';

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

// (`left.ts` and `right.ts` are a cycle: `left.ts` runs after `table.ts`, and `right2.ts` after `left2.ts`.)
test('a cycle only import() loads reads constants of modules that ran before', t => compareAwaited(t, `
export async function main(): Promise<string> {
  const { left } = await import('./left');
  const { right } = await import('./right');
  return left(3) + '/' + right(2);
}
export async function other(): Promise<string> { const { right } = await import('./right2'); return right(2); }
`, ['main', 'other'], { 'table.ts': `
export const TABLE: readonly [string, number][] = [['a', 1], ['b', 2]]; export const say = (s: string): string => s + '!';
`, 'left.ts': `
import { TABLE, say } from './table';
import { right } from './right';
const FORMATS: Record<string, readonly [string, number][]> = { one: [['z', 9]], two: TABLE };
export const LABEL = say(String(TABLE.length));
export function left(n: number): string { return n > 0 ? right(n - 1) + LABEL : FORMATS['two']!.map(([k, v]) => k + v).join(); }
`, 'right.ts': `
import { left } from './left';
export const right = (n: number): string => n > 0 ? left(n - 1) + 'r' : left(0);
`, 'right2.ts': `
import { SIZE } from './left2'; const DOUBLE = SIZE * 2; export const right = (n: number): string => String(n + DOUBLE);
`, 'left2.ts': `
import { right } from './right2'; export const SIZE = 4; export const left = (n: number): string => right(n);
` }));

test('a cycle import() loads from its other end fails closed', t => rejects(t, [['a constant', `
export async function main(): Promise<string> { const { left } = await import('./left2'); return left(2); }
`, /reads SIZE from left2\.ts, which is part of an import cycle/u, { 'right2.ts': `
import { SIZE } from './left2'; const DOUBLE = SIZE * 2; export const right = (n: number): string => String(n + DOUBLE);
`, 'left2.ts': `
import { right } from './right2'; export const SIZE = 4; export const left = (n: number): string => right(n);
` }]]));

// (`right.ts` runs code before its last import, as a re-export below the constants of a module does.)
test('a cycle with code before an import reads constants of modules outside it', t => compareAwaited(t, `
export async function main(): Promise<string> { const { left } = await import('./left'); return left(3); }
`, ['main'], { 'table.ts': `
export const TABLE: readonly [string, number][] = [['a', 1], ['b', 2]]; export const say = (s: string): string => s + '!';
`, 'left.ts': `
import { TABLE, say } from './table';
import { right } from './right';
const FORMATS: Record<string, readonly [string, number][]> = { one: [['z', 9]], two: TABLE };
export const LABEL = say(String(TABLE.length));
export function left(n: number): string { return n > 0 ? right(n - 1) + LABEL : FORMATS['two']!.map(([k, v]) => k + v).join(); }
`, 'right.ts': `
import { left } from './left';
const MARK = 'r';
export { say } from './table';
export const right = (n: number): string => n > 0 ? left(n - 1) + MARK : left(0);
` }));

test('a function of a cycle that reads what another module of it has yet to import fails closed', t => rejects(t, [['a constant', `
export async function main(): Promise<string> { const { go } = await import('./mid'); return go(); }
`, /part of an import cycle and may not be initialized yet/u, { 'mid.ts': `
import { user } from './user';
const M = 1;
export { TABLE } from './table';
export const size = (): number => SIZE + M;
import { SIZE } from './size';
export const go = (): string => user();
`, 'table.ts': `
export const TABLE: readonly [string, number][] = [['a', 1], ['b', 2]]; export const say = (s: string): string => s + '!';
`, 'size.ts': `
export const SIZE = 5;
`, 'user.ts': `
import { size } from './mid'; const N = size() * 2; export const user = (): string => 'n' + N;
` }]]));
