import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('type guards over Promise.allSettled results', t => matchesNode(t, `
async function job(n: number): Promise<string> {
  if (n > 1) throw new Error(\`bad \${n}\`);
  return \`ok \${n}\`;
}
export async function run(): Promise<string> {
  const results = await Promise.allSettled([1, 2, 3].map(job));
  const failed = results.filter(r => r.status === 'rejected');
  const passed = results.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled');
  const first = results.find(r => r.status === 'rejected');
  const out = [String(failed.length), passed.map(r => r.value).join(), failed.map(r => (r.reason as Error).message).join()];
  for (const f of failed) out.push(f.status, (f.reason as Error).name);
  if (first) out.push((first.reason as Error).message);
  return out.join('|');
}
`));

test('assertions of values that are Errors already', t => matchesNode(t, `
export function run(): string {
  const list: Error[] = [new Error('a'), new TypeError('b')];
  const e: Error = new RangeError('r');
  return list.map(x => (x as Error).message).join() + (e as Error).name + (e as TypeError).message;
}
`));
