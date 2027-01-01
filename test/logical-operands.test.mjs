// `a && b` and `a || b` whose operands are calls: each runs once, and only when JavaScript runs it.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

const ONCE = `
let calls = 0;
function maybe(n: number): { id: string } | undefined { calls++; return n ? { id: 'm' + n } : undefined; }
function list(n: number): string[] | undefined { calls++; return n ? ['l' + n] : undefined; }
function text(n: number): string | undefined { calls++; return n === 1 ? '' : n ? 't' + n : undefined; }
export function main(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2]) for (const on of [true, false]) {
    out.push(((on && maybe(n)) || { id: 'x' }).id, ((on && list(n)) || ['y']).join(), (on && text(n)) || 'z', ((on || n > 1) && maybe(n))  ? 'yes' : 'no');
    out.push(((maybe(n)) || { id: 'w' }).id, (on ? (maybe(n)) : undefined)?.id ?? '-', ((list(n)))?.length + '', String(!(on && maybe(n))), calls + '');
  }
  return out.join();
}
`;

test('a call in parentheses beside || runs once', t => compareStrings(t, ONCE, ['main']));
