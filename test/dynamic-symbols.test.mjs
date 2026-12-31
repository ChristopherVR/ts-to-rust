// Symbol properties of a record that becomes a dynamic value (`object`, `any`): it keeps them, with
// their values and order.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('symbol properties are listed through object', t => compareStrings(t, `
const A = Symbol('a'), B = Symbol('b');
interface Row { name: string; [A]: number; [B]?: string }
function count(o: object): number { return Object.getOwnPropertySymbols(o).length; }
function names(o: object): string { return Object.getOwnPropertySymbols(o).map(s => String(s)).join(); }
function direct(r: Row): string { return Object.getOwnPropertySymbols(r).map(s => String(s)).join(); }
export function main(): string {
  const r: Row = { name: 'x', [A]: 1, [B]: 'b' };
  const s: Row = { name: 'y', [A]: 2 };
  const o: object = r;
  return [count(r), names(s), direct(r), Object.getOwnPropertySymbols(o).length, count({})].join('|');
}
`, ['main']));

test('symbol properties are read, copied and ordered through any', t => compareStrings(t, `
const A = Symbol('a'), B = Symbol('b'), R = Symbol.for('reg');
interface Row { name: string; [B]?: string; [A]: number; [R]?: { deep: number } }
function read(o: any): string { return String(o[A]) + String(o[B]) + String(A in o) + String(Object.hasOwn(o, B)) + String(o[R]?.deep); }
function copy(o: any): any { return { ...o, extra: 1 }; }
function list(o: object): string { return Object.getOwnPropertySymbols(o).map(s => String(s)).join(); }
export function main(): string {
  const r: Row = { [A]: 1, name: 'x', [R]: { deep: 4 }, [B]: 'b' };
  const s: Row = { name: 'y', [B]: 'c', [A]: 2 };
  return [read(r), read(s), read(copy(r)), list(r), list(s), list(copy(s)), JSON.stringify(copy(r))].join('|');
}
`, ['main']));

test('records inside a dynamic object keep their symbol properties', t => compareStrings(t, `
const A = Symbol('a');
interface Row { name: string; [A]: number }
function first(o: any): string { return String(o.rows[0][A]); }
export function main(): string { const rows: Row[] = [{ name: 'x', [A]: 1 }]; return first({ rows }); }
`, ['main']));

test('records of an array read through any keep their symbol properties', t => compareStrings(t, `
const A = Symbol('a');
interface Row { name: string; [A]: number }
function first(o: any): string { return String(o[0][A]); }
export function main(): string { const rows: Row[] = [{ name: 'x', [A]: 1 }]; return first(rows); }
`, ['main']));

test('a record that may be missing keeps its symbol properties', t => compareStrings(t, `
const A = Symbol('a');
interface Row { name: string; [A]: number }
function first(o: any): string { return String(o?.[A]); }
function pick(n: number): Row | undefined { return n ? { name: 'x', [A]: n } : undefined; }
export function main(): string { return first(pick(1)) + first(pick(0)); }
`, ['main']));

test('symbols themselves are held, compared and converted', t => compareStrings(t, `
const L: unique symbol = Symbol('x:local');
const bad = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).message; } };
export function main(): string {
  const seen: unknown[] = [];
  const emit = (o: unknown): void => { seen.push(o); };
  emit(L); emit('a'); emit(Symbol('x:local')); emit(Symbol.for('q')); emit(L);
  let thrown = ''; try { thrown = \`\${seen[0]}\`; } catch (e) { thrown = String(e); }
  return seen.map(o => String(o === L) + typeof o + String(o)).join() + JSON.stringify(seen) + JSON.stringify({ a: seen[0], b: 1 }) + String(seen[0] === seen[4]) + thrown + Boolean(seen[0]) + [seen[2], 1].map(String).join('-') + bad(() => seen.join()) + bad(() => 'a' + (seen[0] as any)) + bad(() => Number(seen[0])) + bad(() => String([seen[0]]));
}
`, ['main']));
test('a caught symbol converts only through String', t => compareStrings(t, `
const bad = (f: () => unknown): string => { try { return String(f()); } catch (e) { return e instanceof Error ? e.message : 'other'; } };
export function main(): string {
  try { throw Symbol('s'); } catch (e) { return String(e) + bad(() => \`\${e}\`) + bad(() => 'a' + (e as any)) + typeof e; }
}
`, ['main']));
