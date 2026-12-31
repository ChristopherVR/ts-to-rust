// Chains of `??`, `||` and `&&` over dynamic values and records: every fallback counts.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('every fallback of a chain of dynamic values is used', t => compareStrings(t, `
const a1 = (v: any): any => v.a ?? v.b ?? 'z';
const a2 = (v: any): any => v.a ?? {};
const a3 = (v: any): any => (v.a ?? v.b) ?? { q: 1 };
const a4 = (v: any): any => v.a ?? v.b?.c ?? 'z';
const a5 = (v: any): any => v.b?.c ?? 'z';
const a6 = (v: any): any => v.b?.c ?? {};
const a7 = (v: any): any => v.a ?? v.b?.c ?? {};
const a8 = (v: any): any => (v.b?.c ?? v.a) ?? 'z';
const show = (v: any): string => v === undefined ? "undef" : typeof v === "string" ? v : "obj" + Object.keys(v as object).length;
export function main(): string { const p: any = JSON.parse("{\\"b\\":{}}"); const e: any = JSON.parse("{}"); return [show(a1(p)), show(a1(e)), show(a2(p)), show(a3(e)), show(a4(p)), show(a4(e)), show(a5(p)), show(a5(e)), show(a6(p)), show(a6(e)), show(a7(p)), show(a7(e)), show(a8(p)), show(a8(e))].join(); }
`, ['main']));

test('fallback chains of dynamic values in tests, types, calls and text', t => compareStrings(t, `
type Tree = { [name: string]: Tree | string | undefined };
const log: string[] = []; const see = (v: unknown, n: string): unknown => { log.push(n); return v; };
const b1 = (v: any): any => v.a || v.b?.c || 'z';
const b2 = (v: any): any => v.b && v.b.c && v.b.c.d;
const b3 = (v: any): string => String((v.a ?? v.b ?? v.c) === undefined);
const b4 = (v: any): string => typeof (v.a ?? v.b?.c ?? 1);
const b5 = (v: any, f: boolean): any => (f ? v.a : v.b) ?? v.c ?? 'q';
const b6 = (v: any): unknown => see(v.a, 'a') ?? see(v.x, 'x') ?? see('w', 'w');
const b7 = (t: Tree): Tree | string => t.a ?? t.b ?? t.c ?? 'none';
const b8 = (v: any): number => { const n: number = v.n ?? v.m ?? 7; return n + 1; };
const b9 = (v: any): string => { if (!(v.a ?? v.b ?? v.c)) return 'falsy'; return \`\${v.a ?? v.b ?? v.c}\`; };
const show = (v: any): string => v === undefined ? 'undef' : typeof v === 'object' ? 'obj' : String(v);
export function main(): string {
  const list: unknown[] = [JSON.parse('{"b":{"c":{"d":4}},"m":2}'), JSON.parse('{"c":"cc","n":1}'), JSON.parse('{"a":0,"x":5}')]; const out: string[] = [];
  for (const v of list) out.push(show(b1(v)), show(b2(v)), b3(v), b4(v), show(b5(v, true)), show(b5(v, false)), show(b6(v)), show(b7(v as Tree)), String(b8(v)), show(b9(v)));
  return out.join() + log.join('');
}
`, ['main']));

test('an empty object after a chain of dynamic values', t => compareStrings(t, `
type Tree = { [name: string]: Tree | string | undefined };
interface T { rotation?: number }
const read = (value: any): number => { const source: T = value.shape ?? value.picture?.transform ?? {}; return source.rotation ?? 0; };
const list = (value: any): string => { const o = value.a ?? {}; return String(o.b); };
export function main(): string {
  const v: unknown = JSON.parse('{"shape":{"rotation":3}}'); const p: unknown = JSON.parse('{"picture":{}}');
  return [read(v), read(p), read({}), list({}), list(JSON.parse('{"a":{"b":1},"c":{"d":1}}'))].join();
}
`, ['main']));

test('a self-containing record falls back to a record of fewer fields', t => compareStrings(t, `
interface Transform { rotation?: number; flipH?: boolean; flipV?: boolean }
interface Shape { kind: string; children?: Child[]; rotation?: number; flipH?: boolean; flipV?: boolean }
interface Child { x: number; shape?: Shape; picture?: { src: string; transform?: Transform } }
function transformOf(child: Child): Transform {
  const source = child.shape ?? child.picture?.transform ?? {};
  return { ...(source.rotation ? { rotation: source.rotation } : {}), ...(source.flipH ? { flipH: true } : {}), ...(source.flipV ? { flipV: true } : {}) };
}
export function main(): string {
  const leaf: Shape = { kind: 'a', rotation: 3 }; const group: Shape = { kind: 'g', flipV: true, children: [{ x: 1, shape: leaf }, { x: 2, picture: { src: 's', transform: { flipH: true } } }, { x: 3, picture: { src: 't' } }] };
  return [...group.children!, { x: 0, shape: group }].map(c => JSON.stringify(transformOf(c))).join('|');
}
`, ['main']));

test('a missing record falls back to a wider one', t => compareStrings(t, `
interface Wide { a?: number; b?: string } interface Narrow { a?: number; b?: string; own: string; kids?: Narrow[] }
let calls = 0; const wide = (): Wide => { calls++; return { b: 'w' + calls }; };
const show = (w: Wide | undefined): string => w ? (w.a ?? '-') + (w.b ?? '-') : 'none';
export function main(): string {
  const n: Narrow = { own: 'o', a: 1, kids: [{ own: 'k', b: 'kb' }] }; const get = (i: number): Narrow | undefined => i === 0 ? n : n.kids?.[i - 1];
  const maybe = (on: boolean): Wide | undefined => on ? wide() : undefined; const out: string[] = [];
  for (const i of [0, 1, 2]) { out.push(show(get(i) ?? wide())); out.push(show(get(i) ?? maybe(i > 1))); out.push(show(get(i) ?? maybe(false))); const w = get(i) ?? wide(); out.push(show(w)); }
  const t = get(5) ?? get(0) ?? wide(); out.push(show(t));
  return out.join() + calls;
}
`, ['main']));
