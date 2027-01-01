// What a spread copies of an optional property that the program changes (src/undefined-writes.mjs).
import { test } from 'node:test';
import { script } from './support/script.mjs';

// An optional property may be given `undefined`, as most projects have it.
const LOOSE = { exactOptionalPropertyTypes: false };

test('a property only given values or deleted leaves the earlier one when missing', t => script(t, `
interface C { top?: number; left?: number; tag?: string }
interface R { top: number; left: number; tag: string }
const base: R = { top: 1, left: 2, tag: 'b' };
function set(c: C, v: number | undefined): C { c.left = v; return c; }
function safe(c: C): C { c.top = 9; const t = c.tag; if (t !== undefined) c.tag = t; return c; }
const show = (c: C): string => { const m: C = { ...base, ...c }; return JSON.stringify(m) + Object.keys(m).join() + String(m.left); };
console.log(show({}), show(set({}, undefined)), show(set({}, 4)), show(safe({})), show(safe({ tag: 'x' })));
const d: C = { top: 5 }; delete d.top; console.log(show(d));
const held: { c: C } = { c: {} }; held.c.tag = undefined; console.log(show(held.c), 'tag' in held.c);
`, LOOSE));

test('a property that may be set to undefined replaces the earlier one', t => script(t, `
interface C { top?: number; left?: number }
const base: C = { top: 1, left: 2 };
const arr: C[] = [{}, {}]; arr[0]!.top = undefined; arr[1]!.left = 3; const keys = ['top', 'left'] as const;
const maybe = (n: number): number | undefined => n > 1 ? n : undefined;
const o: C = {}; for (const k of keys) o[k] = maybe(k.length);
const p: C = {}; p.top ??= maybe(1); Object.assign(p, { left: maybe(0) });
const q: C = {}; q.top = maybe(1); q.left = 2; let r: C = {}; const f = (): void => { r.top = maybe(0); }; f();
for (const c of [...arr, o, p, q, r]) { const m = { ...base, ...c }; console.log(JSON.stringify(m), Object.keys(m).join(), m.top === undefined); }
`, LOOSE));
