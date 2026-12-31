// String conversions of values that can only be null or undefined where they are converted.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a value its tests leave only null or undefined converts to its name', t => compareStrings(t, `
function show(p: { x: number } | null | undefined): string { return p ? String(p.x) : String(p); }
function nothing(p: string[] | null): string { return p ? p.join() : p + ''; }
function text(p: Map<string, number> | undefined): string { return p ? String(p.size) : '<' + p + '>' + String(p); }
let calls = 0;
function next(): { x: number } | null { calls++; return null; }
export function main(): string {
  const value = next();
  return [show({ x: 1 }), show(null), show(undefined), nothing(null), nothing(['a', 'b']), text(undefined), text(new Map([['k', 1]])),
    value ? 'some' : String(value), calls].join('|');
}
`, ['main']));
