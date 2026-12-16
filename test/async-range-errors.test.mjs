import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareAwaited, success, workspace } from './support/compare.mjs';

// A program with async code but no `try` statement: built-in RangeErrors are rejections that
// handlers observe, as in Node, not panics.
test('built-in RangeErrors in async code reject without a try statement', async t => {
  await compareAwaited(t, `
async function repeated(n: number): Promise<string> { return 'ab'.repeat(n); }
async function padded(n: number): Promise<string> { return 'x'.padStart(n, '-'); }
async function quotient(a: bigint, b: bigint): Promise<string> { return String(a / b); }
export async function handled(): Promise<string> {
  const first = await repeated(-1).then((v) => 'value ' + v, (e: unknown) => e instanceof Error ? 'rejected ' + e.name + ': ' + e.message : 'other');
  const second = await repeated(2).then((v) => 'value ' + v);
  const third = await padded(2 ** 31).catch((e: unknown) => e instanceof Error ? e.name + ': ' + e.message : 'other');
  const fourth = await quotient(7n, 0n).catch((e: unknown) => e instanceof Error ? e.name + ': ' + e.message : 'other');
  const settled = await Promise.allSettled([repeated(Infinity), repeated(1)]);
  return [first, second, third, fourth, settled.map((s) => s.status).join(',')].join('|');
}
`, ['handled']);
});

// A program without a `try` statement or async code: nothing can catch a built-in RangeError,
// so it ends the program as Node reports an uncaught error (its first line, exit code 1), after
// the output written before it. Exported signatures stay infallible.
test('built-in RangeErrors in synchronous programs without try end the program as uncaught errors', async t => {
  const cases = [
    ['repeat', "function rep(n: number): string { return 'ab'.repeat(n); }\nexport function run(): string { console.log(rep(2)); return rep(-1.5); }", 'RangeError: Invalid count value: -1.5'],
    ['bigint', 'export function run(): string { const z = BigInt([0, 1][0]!); console.log("x"); return String(7n / z); }', 'RangeError: Division by zero'],
    ['radix', 'export function run(): string { return (255).toString([2, 37][1]!); }', 'RangeError: toString() radix argument must be between 2 and 36'],
    ['array length', 'export function run(): string { return new Array<number>([3, -1][1]!).fill(0).join(); }', 'RangeError: Invalid array length'],
  ];
  await Promise.all(cases.map(([label, source, line]) => t.test(label, async child => {
    const { root, run, write, compile } = workspace(child);
    write('entry.ts', source);
    await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
      bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
    write('node-main.cjs', "console.log(require('./bundle.cjs').run());");
    const node = run(process.execPath, ['node-main.cjs']);
    assert.equal(node.status, 1);
    assert.match(node.stderr, new RegExp(`\\r?\\n${line.replace(/[()]/gu, '\\$&')}\\r?\\n`, 'u'));
    success(compile());
    write('main.rs', '#[allow(dead_code, unused_imports)]\nmod generated;\n'
      + 'fn main() { println!("{}", String::from_utf16_lossy(&generated::run())); }');
    const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    const rust = run(executable, []);
    assert.equal(rust.status, 1);
    assert.equal(rust.stdout, node.stdout);
    assert.equal(rust.stderr, line + (process.platform === 'win32' ? '\r\n' : '\n'));
  })));
});
