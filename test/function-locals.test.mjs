// Local functions that stored function values call, and local variables that hold a function which
// changes (`let wake: (() => void) | undefined`).
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

const SOURCE = `
type Job = (value: number) => number;
class Queue {
  jobs: (() => void)[] = [];
  push(job: () => void): void { this.jobs.push(job); }
  run(): void { for (const job of this.jobs) job(); }
}
function apply(job: Job, value: number): number { return job(value); }

export function helpers(): string {
  const queue = new Queue();
  const log: string[] = [];
  let count = 0;
  let stopped = false;
  const add = (amount: number): void => { count += amount; };
  const fail = (reason: string): void => { if (stopped) return; stopped = true; add(100); log.push(reason); };
  queue.push(() => add(2));
  queue.push(() => { if (count > 3) { fail('over ' + count); return; } add(1); });
  queue.run();
  queue.run();
  add(1);
  return count + log.join() + stopped;
}
export function assigned(): string {
  let job: Job | undefined;
  const out: string[] = [String(job === undefined), String(job?.(1))];
  for (const factor of [2, 3]) {
    const base = factor * 10;
    job = value => value * factor + base;
    out.push(String(job(1)), String(apply(job, 2)));
  }
  if (job) out.push(String(job(4)));
  job = undefined;
  out.push(String(job === undefined));
  return out.join();
}
export function shared(): string {
  const queue = new Queue();
  const out: string[] = [];
  let next: (() => void) | undefined = undefined;
  queue.push(() => { next?.(); });
  queue.push(() => { const turn = out.length; next = () => { out.push('turn ' + turn); }; });
  queue.run(); queue.run(); queue.run();
  next = undefined;
  queue.run();
  return out.join();
}
export function kept(): string {
  const queue = new Queue();
  let failure: Error | undefined;
  let name: string | undefined;
  let label = '';
  let calls = 0;
  const text = (value: string): string => { calls++; return value; };
  const fail = (error: Error): void => { failure ??= error; name ??= text(error.name); label ||= text('first ' + error.message); name &&= text(name + '!'); };
  queue.push(() => fail(new RangeError('one')));
  queue.push(() => fail(new TypeError('two')));
  queue.run();
  const shown = (): string => (failure ? failure.message : 'none') + name + label;
  return shown() + calls;
}
export async function woken(): Promise<string> {
  const queue = new Queue();
  let wake: (() => void) | undefined;
  let n = 0;
  queue.push(() => { n++; wake?.(); });
  setTimeout(() => queue.run(), 1);
  await new Promise<void>(resolve => { wake = resolve; });
  wake = undefined;
  queue.run();
  return String(n);
}
`;

test('stored functions call local functions, and locals hold functions that change', async t => {
  await compareAwaited(t, SOURCE, ['helpers', 'assigned', 'shared', 'kept', 'woken']);
});
