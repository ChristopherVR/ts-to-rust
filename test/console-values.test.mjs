import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

// A console call whose result is kept prints and gives `undefined`: a `catch` handler that
// only logs, the value of an arrow function, a variable.
test('console calls used as values match Node.js', t => matchesNode(t, `
async function load(ok: boolean): Promise<number> { if (!ok) throw new Error('missing'); return 1; }
export async function caught(): Promise<string> {
  const first = await load(false).catch(() => console.log('failed'));
  const second = await load(false).catch((error: Error) => console.error(error.message));
  const third = await load(true).catch(() => console.log('not reached'));
  return String(first) + String(second) + String(third);
}
export function kept(): string {
  const printed = console.log('printed');
  const show = (value: number) => console.info(value);
  const result = show(2);
  return String(printed) + String(result);
}
`));
