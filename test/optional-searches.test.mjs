import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Arrays of optional values: searched for a value, `undefined` or `null`; `T | null | undefined`
// keeps the two empty values apart in arrays, Maps, dictionaries and fields. A shared array
// converts to a string as any array does.

const SEARCHES = `
function f(xs: (number | undefined)[], v: number | undefined): string { return \`\${xs.indexOf(v)}\${xs.includes(v)}\${xs.lastIndexOf(v)}\`; }
export function a(): string {
  const xs: (string | undefined)[] = ['a', undefined, 'b'];
  return \`\${xs.indexOf('b')}\${xs.indexOf(undefined)}\${xs.includes(undefined)}\${xs.lastIndexOf('a')}\${xs.includes('z')}\`;
}
export function b(): string {
  const xs: (string | null)[] = ['a', null, 'b'];
  return \`\${xs.indexOf('b')}\${xs.indexOf(null)}\${xs.includes(null)}\${xs.lastIndexOf('a')}\`;
}
export function c(): string { return f([1, NaN, undefined], NaN) + f([1, undefined, 2, undefined], undefined) + f([3], 3); }
export function d(): string {
  const xs: (string | null | undefined)[] = [undefined, null, 'x'];
  return \`\${xs.indexOf(null)}\${xs.indexOf(undefined)}\${xs.includes('x')}\${xs.indexOf(null, 2)}\`;
}
export function e(): string {
  const xs: (boolean | null | undefined)[] = [true, null];
  const n: (number | null | undefined)[] = [NaN, null];
  return \`\${xs.indexOf(false)}\${xs.includes(undefined)}\${n.includes(NaN)}\${n.indexOf(NaN)}\`;
}
`;

const HELD = `
class S { items: (number | null | undefined)[] = []; }
type R = { v?: string | null };
function show(x: (string | null | undefined)[]): string { return x.map(v => \`\${v}/\${typeof v}/\${v === null}/\${v === undefined}/\${v ?? '-'}\`).join(); }
export function a(): string {
  const xs: (string | null | undefined)[] = ['a', null, undefined];
  xs.push(null);
  return show(xs) + xs.join('|') + String(xs) + JSON.stringify(xs) + xs.filter(x => x != null).length;
}
export function b(): string {
  const s = new S();
  s.items.push(1, null, undefined);
  const m = new Map<string, number | null | undefined>([['a', null], ['b', undefined]]);
  const set = new Set<number>([1]);
  const d: Record<string, number | null | undefined> = { x: null };
  d['y'] = undefined;
  return JSON.stringify(s.items) + s.items.length + m.get('a') + m.get('b') + m.get('c') + set.size + JSON.stringify(d) + Object.values(d).length;
}
export function c(): string {
  const rs: R[] = [{ v: 'x' }, { v: null }, {}];
  return rs.map(r => r.v).map(v => \`\${v}\`).join() + JSON.stringify(rs) + JSON.stringify(rs.map(r => r.v));
}
`;

const TEXT = `
export function a(): string {
  const xs = [1, 2, 3];
  const s = xs.shift();
  return \`\${s} \${xs}\` + String(xs) + xs + [...xs].join('-');
}
class Q { items: string[] = []; take() { this.items.shift(); return \`\${this.items}\`; } }
export function b(): string { const q = new Q(); q.items.push('a', 'b'); const t = q.take(); return t + String(q.items); }
function last(o: string[] | undefined): string { return \`\${o}\`; }
export function c(): string { const xs = ['x', 'y']; xs.shift(); return last(xs) + last(undefined); }
`;

const REMOVED = `
export function a(): string {
  const xs: (number | null | undefined)[] = [null, 2, undefined, 3];
  const first = xs[0];
  const last = xs.at(-1);
  const p = xs.pop();
  const s = xs.shift();
  const far = xs[10];
  return \`\${first} \${last} \${p} \${s} \${far} \${xs}\`;
}
`;

const MAPPED = `
export function a(): string {
  const m = new Map<string, number | null | undefined>([['a', null], ['b', undefined], ['d', 2]]);
  const x = m.get('a');
  return x + '|' + m.get('a') + \`\${m.get('b')}\` + String(m.get('c')) + m.get('d') + (x === null);
}
`;

test('arrays of optional values are searched as in JavaScript', t => compareStrings(t, SEARCHES, ['a', 'b', 'c', 'd', 'e']));
test('collections hold null and undefined apart', t => compareStrings(t, HELD, ['a', 'b', 'c']));
test('shared arrays convert to strings', t => compareStrings(t, TEXT, ['a', 'b', 'c']));
test('optional values read and removed from an array keep null and undefined apart', t => compareStrings(t, REMOVED, ['a']));
test('a Map of values that may be null or undefined reads them apart', t => compareStrings(t, MAPPED, ['a']));
