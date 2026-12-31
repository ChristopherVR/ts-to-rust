// Arrays allocated by length, and elements written while the array may be another.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { matchesNode, workspace } from './support/host.mjs';

// Each program's `run`, all in one crate.
function sameAsNode(t, programs) {
  const names = Object.keys(programs);
  const entry = names.map(name => `import { run as ${name}_ } from './${name}'; export const ${name} = async (): Promise<string> => ${name}_();`).join('\n');
  return matchesNode(t, entry, undefined, Object.fromEntries(names.map(name => [name + '.ts', programs[name]])));
}

test('new Array(n) beside shared arrays and in fields', t => sameAsNode(t, {
  empty: `class C { a: number[]; constructor(a: number[]) { this.a = a; } }
export function run(): string { const c = new C(new Array<number>(0)), d = new C(new Array<number>()); c.a.push(1); let e: string[] = new Array(0); e.push("a"); e = new Array(); return c.a.join() + d.a.length + e.length; }`,
  passed: `class Box { list: (number | undefined)[] = []; }
function link(b: Box, c: Box): void { c.list = b.list; c.list.push(3); }
function put(d: (number | undefined)[], v: number): void { d[1] = v; } export function run(): string { const a = new Box(), b = new Box(); link(a, b); const t: (number | undefined)[] = new Array(3); put(t, 4); return t.join() + b.list.join() + (0 in t); }`,
  returned: `class Box { list: (number | undefined)[] = []; }
function link(b: Box, c: Box): void { c.list = b.list; c.list.push(3); }
function make(n: number): (number | undefined)[] { const t: (number | undefined)[] = new Array(n); t[1] = n; return t; } export function run(): string { const a = new Box(), b = new Box(); link(a, b); const t = make(3); let n = 0; t.forEach(() => { n++; }); return t.join() + b.list.join() + n; }`,
}));

test('new Array(n) in a field that can be null', t => sameAsNode(t, {
  field: `class H { extra: (number | undefined)[] | null = null; n = 3; }
export function run(): string { const h = new H(); if (!h.extra) { h.extra = new Array<number | undefined>(h.n); } h.extra[1] = 4; return h.extra.length + ':' + h.extra.join(); }`,
}));

test('holes of a local array of numbers', t => sameAsNode(t, {
  locals: `class Box { list: (number | undefined)[] = []; }
function fill(b: Box, c: Box): void { c.list = b.list; c.list.push(3); }
function counts(n: number): string { const t: (number | undefined)[] = new Array(n); let out = ''; for (let i = 1; i < n; i++) t[i] = i * 2; for (let i = 0; i < n; i++) out += t[i] + ','; t.forEach((v, i) => { out += i + '=' + v + ' '; }); return out + t.length; }
export function run(): string { const a = new Box(), b = new Box(); fill(a, b); a.list.push(undefined); return b.list.join() + b.list.length + counts(4) + counts2(3); }
function counts2(n: number): string { const t: number[] = new Array(n); t[2] = 5; const u = t.slice(1); const m = t.map(x => x + 1); u.push(1); return u.join('-') + (0 in m) + m.join('-') + [...t].length + JSON.stringify(t); }`,
}));

test('element writes whose value or index replaces an array of another object', t => sameAsNode(t, {
  unrelated: `class A { items: number[]; constructor(items: number[]) { this.items = items; } }
class B { items: number[]; n = 0; constructor(items: number[]) { this.items = items; } step(): number { this.items = [this.n]; return ++this.n; } }
function put(a: A, b: B): void { a.items[b.step()] = b.step(); }
export function run(): string { const a = new A([1, 2, 3]), b = new B([]); put(a, b); return a.items.join() + b.items.join(); }`,
  same: `class A { items: number[]; constructor(items: number[]) { this.items = items; } }
class B extends A { step(): number { this.items = [7]; return 1; } }
function put(a: A, b: B): void { a.items[1] = b.step(); }
export function run(): string { const b = new B([1, 2, 3]); put(b, b); return b.items.join(); }`,
}));

test('element writes through asserted names', t => sameAsNode(t, {
  optional: `function set(dest: (number | undefined)[], src: Uint8Array, off: number, len: number, at: number): void { for (let i = 0; i < len; i++) { dest![at + i] = src[off + i]; } }
export function run(): string { const h: (number | undefined)[] = [1, 2, undefined]; set(h, new Uint8Array([1, 2, 3, 4]), 1, 2, 0); return h.length + ':' + h.join(); }`,
  plain: `function set(dest: (number | undefined)[], src: Uint8Array, off: number, len: number, at: number): void { for (let i = 0; i < len; i++) { dest[at + i] = src[off + i]; } }
export function run(): string { const h: (number | undefined)[] = [1, 2, undefined]; set(h, new Uint8Array([1, 2, 3, 4]), 1, 2, 0); return h.length + ':' + h.join(); }`,
  text: `function set(dest: (string | undefined)[], src: Uint8Array, off: number, len: number, at: number): void { for (let i = 0; i < len; i++) { dest[at + i] = String(src[off + i]); } }
export function run(): string { const h: (string | undefined)[] = ["a", "b", undefined]; set(h, new Uint8Array([1, 2, 3, 4]), 1, 2, 0); return h.length + ':' + h.join(); }`,
  several: `function set(dest: number[], at: number): void { dest![at] = 5; dest![0]!++; (dest)![1]! += 3; }
function both(d: number[] | null, at: number): void { if (d) d![at] = 9; }
export function run(): string { const h = [1, 2, 3]; set(h, 2); const l = [1, 2, 3]; l![0] = 7; both(h, 0); const k = h; l![1]!--; return h.join() + '/' + l.join() + k.length; }`,
}));

test('forEach skips the gaps of an array a function made with new Array(n)', t => compareStrings(t, `class Box { list: (number | undefined)[] = []; }
function link(b: Box, c: Box): void { c.list = b.list; c.list.push(3); }
function make(n: number): (number | undefined)[] { const t: (number | undefined)[] = new Array(n); t[1] = n; return t; } export function run(): string { const a = new Box(), b = new Box(); link(a, b); a.list = make(3); let n = 0; a.list.forEach(() => { n++; }); return a.list.join() + b.list.join() + n; }
`, ['run']));

test('new Array(n) whose holes the program could tell from undefined is refused', t => {
  const refused = (source, message) => {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  refused(`class Box { list: (number | undefined)[] = []; }
function link(b: Box, c: Box): void { c.list = b.list; c.list.push(3); }
export function run(): string { const a = new Box(), b = new Box(); link(a, b); const t: (number | undefined)[] = new Array(3); a.list = t; t[0] = 9; return a.list.join() + b.list.join(); }`, /holes?/u);
  refused(`class H { extra: (number | undefined)[] | null = null; n = 3; }
export function run(): string { const h = new H(); if (!h.extra) { h.extra = new Array<number | undefined>(h.n); } h.extra[1] = 4; h.extra.forEach(x => x); return h.extra.length + ':' + h.extra.join(); }`, /holes?/u);
});
