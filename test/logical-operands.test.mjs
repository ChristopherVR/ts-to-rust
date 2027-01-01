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

const CHOSEN = `
interface Block { id: string }
function plain(n: number): Block[] { calls++; return n ? [{ id: 'a' + n }] : []; }
function maybe(n: number): Block[] | undefined { calls++; return n ? [{ id: 'm' }] : undefined; }
function names(n: number): Map<string, number> { calls++; return new Map([['n', n]]); }
function object(n: number): Block { calls++; return { id: 'o' + n }; }
let calls = 0;
function f(on: boolean, n: number): string { const all = (on && plain(n)) || plain(7); return all.map(b => b.id).join() + all.length; }
function g(on: boolean, n: number): string { const all = (on && maybe(n)) || plain(2); all.push({ id: 'z' }); return all.map(b => b.id).join(); }
function h(on: boolean): string { const m = (on && names(1)) || names(2); const o = (on && object(1)) || object(2); return String(m.get('n')) + o.id; }
function k(on: boolean, blocks: Block[]): Block[] { const all = (on && plain(3)) || blocks; all.push({ id: 'k' }); return all; }
export function main(): string {
  const own = [{ id: 'own' }];
  const same = k(false, own) === own, other = k(true, own) === own;
  return [f(true, 1), f(true, 0), f(false, 1), g(true, 1), g(true, 0), g(false, 1), h(true), h(false), same, other, own.length, calls].join('|');
}
`;

test('(test && items()) || others() of calls giving arrays, maps and objects', t => compareStrings(t, CHOSEN, ['main']));
