// Read-only arrays tested with `Array.isArray`, which TypeScript narrows to `any[]`, and patterns of
// objects that may be missing (src/everyday-forms.mjs).
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a read-only array narrowed by Array.isArray keeps its elements', t => compareStrings(t, `
interface Color { value: string }
interface Stop { position: number; color: Color }
function sorted<T extends { position: number }>(stops: readonly T[]): T[] { return stops.slice().sort((a, b) => a.position - b.position); }
const within = (n: number, max: number): boolean => Number.isInteger(n) && n >= 0 && n <= max;
function normal(color: Color | undefined): Color | undefined { const value = color?.value ?? ''; return /^[0-9a-f]+$/.test(value) ? { value } : undefined; }
function normalize(stops: readonly Stop[] | undefined): Stop[] | undefined {
  if (!Array.isArray(stops) || stops.length < 2) return undefined;
  const result = stops.flatMap((stop) => {
    const color = normal(stop?.color);
    return color && within(stop.position, 100) ? [{ position: stop.position, color }] : [];
  });
  return result.length === stops.length ? sorted(result) : undefined;
}
function total(ns: readonly number[] | null): number {
  if (!Array.isArray(ns)) return -1;
  const twice = ns.map(n => n * 2), big = ns.filter((n, i) => n > i);
  let sum = 0;
  ns.forEach(n => { sum += n; });
  for (const n of ns) sum += n;
  const last = ns.at(-1), copy = ns.slice(1);
  sum += (last ?? 0) + copy.length;
  return sum + twice.length + big.length + ns.reduce((a, n) => a + n, 0);
}
export function main(): string {
  return [JSON.stringify(normalize([{ position: 9, color: { value: 'ff' } }, { position: 3, color: { value: '0' } }]) ?? null), normalize(undefined) === undefined ? 'none' : 'some',
    (normalize([{ position: 1, color: { value: 'zz' } }, { position: 2, color: { value: '0' } }])?.length ?? 'none'), total([1, 5, 2]), total(null)].join('|');
}
`, ['main']));

test('const { a, b = d } = o ?? {} of an object that may be missing', t => compareStrings(t, `
interface Color { kind: string; value?: string; list: string[] }
function f(color: Color | undefined): string { const { kind, value = '-', list } = color ?? {}; return String(kind) + value + String(list?.length) + (kind === undefined); }
export function main(): string { return [f(undefined), f({ kind: 'a', list: ['x'] }), f({ kind: 'b', value: 'v', list: [] })].join('|'); }
`, ['main']));
