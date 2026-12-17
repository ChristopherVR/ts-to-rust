// Programs earlier work found converting to code that differed from Node, failing inside the
// compiler, or failing at conversion although they are valid: compared with Node, or rejected
// with a message that says why.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('a conditional of an Error and null is an optional Error, and a thrown or reason one keeps the null', async t => {
  await compareStrings(t, `
class Holder { err: Error | null = null; flag = 0; }
function check(h: Holder, err: Error | null): void {
  if (err !== null) { h.err = err; h.flag = 1; }
}
function sink(e: Error | null): string { return e === null ? 'null' : e.message; }
function optional(e?: Error): string { return e === undefined ? 'undefined' : e.message; }
function destroy(error?: Error): string {
  const h = new Holder();
  check(h, error === undefined ? null : error);
  const held = h.err;
  const r = error === undefined ? null : error;
  const s: Error | undefined = error !== undefined ? error : undefined;
  let out = String(h.flag) + ':' + (held === null ? 'none' : held.message) + '/' + sink(error === undefined ? null : error)
    + '/' + (r === null ? 'none' : r.message) + '/' + optional(s);
  try { throw error === undefined ? null : error; } catch (e) { out += '/' + String(e); }
  try { throw error !== undefined ? error : 'text'; } catch (e) { out += '/' + String(e); }
  const wrapped = new Error('wrap', { cause: error === undefined ? null : error });
  return out + '/' + String(wrapped.cause);
}
export function errorOrNull(): string { return destroy() + ' ' + destroy(new Error('boom')); }
`, ['errorOrNull']);
});

test('String of a conditional array or undefined, and of a number array', async t => {
  await compareStrings(t, `
function show(c: boolean): string {
  const names = ['a', 'b'];
  const nums = [1, 2.5, -3];
  const once = [7, 8];
  let out = String(c ? names : undefined) + '|' + String(c ? nums : undefined) + '|' + \`\${!c ? nums : null}\`;
  const l: number[] | undefined = c ? nums : undefined;
  out += '|' + String(l) + '|' + String(c ? once : undefined) + '|' + String(nums);
  return out + '|' + names.length + nums.join('+');
}
export function conditionalArrays(): string { return show(true) + ' ' + show(false); }
`, ['conditionalArrays']);
});

test('an array of class values passed to console.log prints them as Node does', async t => {
  await matchesNode(t, `
class Animal { constructor(public name: string) {} }
class Dog extends Animal {}
class Cat { lives = 9; }
type Ctor = new (name: string) => Animal;
function kennel(suffix: string): Ctor {
  return class extends Animal { speak(): string { return this.name + suffix; } };
}
export function classValues(): string {
  console.log([kennel('!'), Dog]);
  const k = kennel('?');
  console.log([k, Dog], [Dog]);
  console.log([Dog, Cat]);
  return '';
}
`);
});

test('keys(), values() and entries() of typed arrays spread, convert and iterate', async t => {
  await compareStrings(t, `
export function typedIterators(): string {
  const ta = new Uint8Array([5, 6, 7]);
  const fl = new Float64Array([1.5, -2]);
  const big = new BigInt64Array([3n, -4n]);
  let out = String([...ta.keys()]) + '|' + String(Array.from(fl.keys())) + '|' + String([...fl.values()]);
  let s = 0;
  for (const i of ta.keys()) s += i;
  for (const v of fl.values()) s += v;
  out += '|' + s + '|' + String([...big.keys()]) + '|' + String([...big.values()]);
  for (const [i, v] of ta.entries()) out += ';' + i + '=' + v;
  for (const [i, v] of big.entries()) out += ';' + i + '=' + v;
  out += '|' + [...fl.entries()].map(([i, v]) => i + ':' + v).join(',');
  const it = ta.keys();
  return out + '|' + String(it.next().value) + String(it.next().value);
}
`, ['typedIterators']);
});

test('a generic class extending Promise holds arrays', async t => {
  await compareAwaited(t, `
class Task<T> extends Promise<T> {}
const table = [7, 8];
function later(a: number[]): Task<number[]> {
  return new Task<number[]>((resolve) => { resolve(a); });
}
function run(r: (v: number[]) => void): void { r([1]); }
export async function arrayTasks(): Promise<string> {
  const t = new Task<number[]>((resolve) => resolve([1, 2]));
  const u = new Task<string[]>(resolve => { setTimeout(() => resolve(['x', 'y']), 0); });
  const w = new Task<number[]>(resolve => resolve(table));
  const v = await t;
  const s = await u.then(xs => xs.join('+'));
  return [v.join(','), s, (await w).length, String(t instanceof Task), (await later([5])).join()].join('|');
}
export async function changedAfterResolve(): Promise<string> {
  const a = [1, 2];
  const t = new Task<number[]>((resolve) => { resolve(a); });
  a.push(3);
  const passed = new Task<number[]>((resolve) => run(resolve));
  return String((await t).length) + String((await passed).length);
}
`, ['arrayTasks', 'changedAfterResolve']);
});

test('typeof of a class expression bound to a constant names its type', async t => {
  await compareStrings(t, `
const Named = class Foo { x = 1; static tag = 't'; };
function count<T>(items: T[]): number { return items.length; }
function make<T>(c: new () => T): T { return new c(); }
export function classExpressionType(): string {
  const list: Array<typeof Named> = [Named];
  const made = make(Named);
  return [count<typeof Named>(list), new Named().x, made.x, Named.name, list[0] === Named, Named.tag].join(',');
}
`, ['classExpressionType']);
});

test('a method passed as a value to a program function, its object made once where it is passed', async t => {
  await compareStrings(t, `
class Greeter { constructor(readonly tag: string) {} greet(n: string): string { return 'hi ' + n; } }
function report(cmp: (a: string, b: string) => number): string { return ['b', 'a', 'C', 'ä'].sort(cmp).join(','); }
function fmt(f: (n: number) => string): string { return f(1234.5); }
function call(f: (s: string) => string): string { return f('x'); }
function mk(k: number): (a: string, b: string) => number { return (a, b) => (a < b ? -1 : 1) * k; }
let made = 0;
function greeter(): Greeter { made++; return new Greeter('t'); }
export function methodValues(): string {
  const l = made > 3 ? 'en' : 'de';
  const nl: 'en-US' | 'de-DE' = made > 3 ? 'en-US' : 'de-DE';
  return [report(new Intl.Collator(l).compare), report(new Intl.Collator(l, { sensitivity: 'base' }).compare),
    fmt(new Intl.NumberFormat(nl).format), call(greeter().greet), call(greeter().greet), String(made), report(mk(-1))].join('|');
}
`, ['methodValues']);
});

test('Atomics.isLockFree in a program with no typed array views', async t => {
  await compareStrings(t, `
export function lockFree(): string {
  const sizes = [1, 2, 3, 4, 8, 16, 4.5, -0, NaN];
  return sizes.map(n => String(Atomics.isLockFree(n))).join(',') + '|' + String(Atomics.isLockFree(4));
}
`, ['lockFree']);
});

test('=== and !== of names of functions the program declares', async t => {
  await compareStrings(t, `
function f(x: number): number { return x + 1; }
function g(x: number): number { return x + 2; }
const k = (x: number) => x * 2;
export function functionIdentity(): string {
  const a = (x: number) => x;
  return [f === g, f !== g, f === f, k === k, a === a, k !== a].map(String).join(',');
}
`, ['functionIdentity']);
});

test('forEach over a local array or a parameter its callback changes', async t => {
  await matchesNode(t, `
function bump(xs: number[]): void { xs.forEach((x, i) => { xs[i] = x * 2; }); }
function grow(xs: string[]): void { xs.forEach((x, i) => { if (i < 3) xs.push(x + '!'); xs[i] = x.toUpperCase(); }); }
export function main(): string {
  const xs = [1, 2, 3];
  xs.forEach((x, i) => { xs[i] = x + 1; });
  bump(xs);
  const ys = [4, 5, 6, 7];
  const seen: number[] = [];
  ys.forEach(y => { seen.push(y); if (y === 4) ys.pop(); });
  const zs = ['a', 'b'];
  grow(zs);
  const ws = [1];
  ws.forEach(w => { ws.push(w); });
  return xs.join(',') + '|' + ys.join(',') + '|' + seen.join(',') + '|' + zs.join(',') + '|' + ws.join(',');
}
`);
});

test('what stays unsupported fails at conversion with a reason', async t => {
  await rejects(t, [
    ['an array of arrays chosen into an optional and changed afterwards', `
export function f(): string {
  const grid = [[1, 2], [3]];
  const r = String(grid.length > 1 ? grid : undefined);
  grid[0]!.push(9);
  return r + String(grid);
}`, /an array stored in a value cannot be used afterwards/u],
    ['an instance and a class in one array', `
class Dog { name = 'rex'; }
function kennel() { return new Dog(); }
export function f(): string { console.log([kennel(), Dog]); return ''; }`, /a union of a class value and other values is unsupported/u],
    ['a write of an Error\'s message, which a copy of it would not see', `
export function f(): string {
  const a = new Error('x');
  const b = a;
  b.message = 'y';
  return a.message;
}`, /writing an Error's message is unsupported/u],
    ['map whose callback changes the array it maps', `
export function f(): string {
  const xs = [1, 2, 3];
  return xs.map((x, i) => { xs[i] = 0; return x; }).join(',');
}`, /an array cannot change while for...of iterates it/u],
    ['forEach whose callback changes an array of arrays it iterates', `
export function f(): string {
  const xs = [[1], [2]];
  xs.forEach((x, i) => { xs[i] = [0]; });
  return String(xs.length);
}`, /an array cannot change while for...of iterates it/u],
    ['comparing a function value chosen at run time', `
function f(x: number): number { return x + 1; }
function g(x: number): number { return x + 2; }
export function h(): string {
  const chosen = Date.now() > 0 ? f : g;
  return String(chosen === f);
}`, /comparing function values is unsupported, other than two names/u],
  ]);
});

test('instanceof Error of an optional Error is false when it is missing', async t => {
  await compareStrings(t, `
function pick(n: number): Error | undefined {
  return n === 0 ? undefined : n === 1 ? new TypeError('t') : new Error('m');
}
function nul(n: number): Error | null { return n === 0 ? null : new RangeError('x'); }
export function optionalInstanceof(): string {
  const out: string[] = [];
  for (let n = 0; n < 3; n++) {
    const e = pick(n);
    const f = nul(n);
    out.push(String(e instanceof Error) + String(e instanceof TypeError) + String(f instanceof Error) + String(f instanceof RangeError));
  }
  return out.join(' ');
}
`, ['optionalInstanceof']);
});
