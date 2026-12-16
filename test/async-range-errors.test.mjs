import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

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
