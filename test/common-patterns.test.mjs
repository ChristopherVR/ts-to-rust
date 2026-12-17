// Common TypeScript that once failed at conversion: compared with Node, or rejected with a
// message that says why.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('destructuring a read result and collection fields of a record nothing else holds', async t => {
  await compareAwaited(t, `
interface Bag { items: number[]; tags: Set<string>; index: Map<string, number>; bytes?: Uint8Array; n: number }
function make(n: number): Bag {
  return { items: [n, n + 1], tags: new Set(['a']), index: new Map([['k', n]]), bytes: new Uint8Array([n]), n };
}
async function later(n: number): Promise<Bag> { return make(n); }
const kept: number[][] = [];
function sum(xs: number[]): number { return xs.reduce((a, b) => a + b, 0); }
export async function readAll(): Promise<string> {
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close(); } });
  const reader = stream.getReader();
  let out = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += value.length + ':' + value.join(',') + ';';
  }
  return out;
}
export async function bodyRead(): Promise<string> {
  const reader = new Response('héllo').body!.getReader();
  let total = 0; let parts = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length; parts++;
  }
  return \`\${total}:\${parts}\`;
}
export function fromCall(): string {
  const { items, tags, index, bytes, n } = make(2);
  kept.push(items);
  return \`\${items.join()}|\${[...tags].join()}|\${[...index.keys()].join()}|\${bytes?.join()}|\${n}|\${sum(items)}|\${kept.length}\`;
}
export async function fromAwait(): Promise<string> {
  let { items, tags } = await later(5);
  const s = items.join() + [...tags].join();
  items = [0];
  return s + items.join();
}`, ['readAll', 'bodyRead', 'fromCall', 'fromAwait']);
});

test('String(x), templates and join of optional values, arrays and mixed arrays', async t => {
  await compareAwaited(t, `
function pick(xs: number[], i: number): number[] | undefined { return i < xs.length ? [xs[i]!] : undefined; }
export async function readValues(): Promise<string> {
  const stream = new ReadableStream<string>({ start(c) { c.enqueue('a'); c.close(); } });
  const reader = stream.getReader();
  const r1 = await reader.read();
  const r2 = await reader.read();
  const arrays = new ReadableStream<number[]>({ start(c) { c.enqueue([1, 2]); c.close(); } }).getReader();
  const a1 = await arrays.read();
  const a2 = await arrays.read();
  return \`\${String(r1.value)}|\${String(r2.value)}|\${r2.value}|\${String(a1.value)}|\${a2.value}|\${a1.value}\`;
}
export function optionals(): string {
  const xs: number[] = [1, 2];
  const a: number | undefined = xs[0];
  const b: number | undefined = xs[5];
  const c: boolean | undefined = xs.length > 1 ? true : undefined;
  const d = pick(xs, 1);
  const e = pick(xs, 4);
  const f: (string | number)[] | null = Math.random() > 2 ? null : [1, 'z'];
  return String(a) + String(b) + String(c) + String(d) + \`\${d}\${e}\` + String(e) + String(f) + String(xs) + xs;
}
export function mixed(): string {
  const n = 3; const text = 'hi';
  const s = [n, n + 1, text].join(' ');
  const flags: (number | boolean | undefined)[] = [1, true, undefined, -0];
  const nested: (string | number)[][] = [[1, 'a'], [2]];
  return s + '|' + String([n, text, true]) + \`|\${[1, 'a']}|\${flags}|\${flags.join('-')}|\${nested}|\${nested.join(';')}|\` + [0.5, 'x'];
}`, ['readValues', 'optionals', 'mixed']);
});

test('=== between a host object or class instance that may be undefined and a defined one', async t => {
  await compareStrings(t, `
class H { constructor(public n: number) {} }
export function classes(): string {
  const a = new H(1); const b = new H(2);
  const arr: H[] = [a, b];
  return \`\${arr[0] === a}\${arr[1] === a}\${arr[5] === a}\${a === arr[0]}\${arr[0] !== b}\`;
}
export function hosts(): string {
  const blob = new Blob(['x']);
  const blobs = [blob, new Blob(['y'])];
  const r = new Response('x');
  const rs = [r];
  const hs = [new Headers()];
  const f = new Float64Array(2); const fs = [f, new Float64Array(2)];
  return \`\${blobs[0] === blob}\${blobs[1] === blob}\${blob !== blobs[0]}\${blobs[4] === blob}\${rs[0] === r}\${rs[1] === r}\${hs[0] === hs[0]}\`
    + \`\${fs[0] === f}\${fs[1] === f}\${fs[2] === f}\`;
}`, ['classes', 'hosts']);
});

test('function values in unions, Boolean(x), bare new expressions and PromiseLike results', async t => {
  await compareAwaited(t, `
type Fn = (n: number) => number;
function run(v: string | Fn): string { return typeof v === 'function' ? String(v(5)) : v; }
function dec(n: number): number { return n - 2; }
export function fnUnion(): string {
  const k = 2;
  const one: string | Fn = (n: number) => n * k;
  const two: string | Fn = 'x';
  const three: string | Fn = dec;
  let four: string | Fn = 'y';
  const s = run(four);
  four = (n) => n * 3;
  let c = 0;
  const five: string | Fn = (n) => n + c;
  c = 7;
  return \`\${run(one)}\${run(two)}\${run(three)}\${s}\${run(four)}\${run(five)}\${run((n: number) => n + 100)}\`;
}
class K { n = 1; }
let calls = 0;
function counted(n: number): number { calls++; return n; }
export function bools(): string {
  const a: string | undefined = '' as string | undefined;
  const b: number | null = 3 as number | null;
  const c: string | number = 0 as string | number;
  const d: K | undefined = Math.random() > 2 ? new K() : undefined;
  const e: number[] = [];
  const s: string = 'x' as string; const n = NaN as number;
  const u: string | number | undefined = 'q' as string | number | undefined;
  return \`\${Boolean(a)}\${Boolean(b)}\${Boolean(c)}\${Boolean(d)}\${Boolean(e)}\${Boolean(s)}\${Boolean(n)}\${Boolean(u)}\`
    + \`\${Boolean()}\${Boolean(counted(0))}\${Boolean(a && c)}\${calls}\`;
}
let made = 0;
const log: string[] = [];
class C { constructor(public tag: string = 'c') { made++; log.push(tag); } }
class Plain { x = 1; }
export function bareNew(): string {
  new C(); new C('d'); new Map<string, number>(); new Plain(); new Set([1]); new Date(); new Uint8Array(4); new Error('x');
  return String(made) + log.join();
}
class Q {
  get(): PromiseLike<number> { return Promise.resolve(4); }
  async later(): Promise<string> { return 'l'; }
  text(): PromiseLike<string> { return this.later(); }
  done(): PromiseLike<void> { return Promise.resolve(); }
}
function standalone(n: number): PromiseLike<number> { return new Promise(resolve => setTimeout(() => resolve(n * 2), 1)); }
export async function promiseLike(): Promise<string> {
  const q = new Q();
  const order: string[] = [];
  const n = await q.get();
  await q.done();
  const t = await q.text();
  const m = await q.get().then(v => v + 1);
  const all = await Promise.all([q.get(), standalone(5)]);
  q.get().then(v => { order.push('then ' + v); });
  order.push('sync');
  await standalone(1);
  return \`\${n}\${t}\${m}|\${all.join()}|\${order.join()}\`;
}`, ['fnUnion', 'bools', 'bareNew', 'promiseLike']);
});

test('string literal keys of class instances read, write, update and call members', async t => {
  await compareStrings(t, `
class P {
  x = 1; name = 'a'; items: number[] = [];
  get twice(): number { return this.x * 2; }
  bump(n: number): number { this["x"] += n; return this['x']; }
}
export function literalKeys(): string {
  const p = new P();
  p["x"] = 5; p["x"] += 2; p["name"] += 'b'; p['x']++;
  p["items"].push(3);
  const maybe: P | undefined = Math.random() > 2 ? undefined : p;
  return \`\${p["x"]}\${p["name"]}\${p.x}\${p["twice"]}\${p["bump"](10)}\${maybe?.["name"]}\${p["items"].length}\`;
}`, ['literalKeys']);
});

test('an optional chain going on past a method call of a caught value', async t => {
  await compareStrings(t, `
function fail(kind: number): void {
  if (kind === 0) throw new Error('boom');
  if (kind === 1) throw null;
  if (kind === 2) throw undefined;
  if (kind === 3) throw 'text';
  throw { code: 7 };
}
export function caught(): string {
  const out: string[] = [];
  for (let k = 0; k < 5; k++) {
    try { fail(k); } catch (e: any) { out.push(String(e?.toString().length), String(e?.message?.length), \`\${e?.toString()}\`); }
  }
  return out.join('|');
}`, ['caught']);
  await compareStrings(t, `
class Bad { constructor(public code: number) {} list(): number[] { return [this.code, 2]; } label(): string { return 'bad' + this.code; } }
function fail(kind: number): void {
  if (kind === 0) throw undefined;
  if (kind === 1) throw null;
  throw new Bad(4);
}
export function instances(): string {
  const out: string[] = [];
  for (let k = 0; k < 3; k++) {
    try { fail(k); } catch (e: any) { out.push(String(e?.label().length), String(e?.list().length)); }
  }
  return out.join('|');
}`, ['instances']);
  // (Once rejected in conversion-gaps.)
  await compareStrings(t, `
class Bag { list(): number[] { return [1]; } }
function f(): void { throw new Bag(); }
export function run(): string { try { f(); return 'no'; } catch (e: any) { return \`\${e?.list().length}\`; } }`, ['run']);
});

test('destructuring assignments that run conditionally, repeatedly or after a call', async t => {
  await compareStrings(t, `
function pair(n: number): [number, number] { return [n, n + 1]; }
function list(n: number): number[] { return [n, n * 2, n * 3]; }
let calls = 0;
function g(): number { calls++; return calls; }
const h = (n: number, xs: number[]) => n + xs.length;
export function operands(): string {
  let a = 1, b = 2;
  const ok = a > 0 && ([a, b] = [b, a]).length > 0;
  const no = a > 5 && ([a, b] = [b, a]).length > 0;
  let c: number | undefined = 0, d: number | undefined = 0;
  const or = a > 5 || ([c, d] = list(4))[1] === 8;
  return \`\${ok}\${no}\${or}\${a}\${b}\${c}\${d}\`;
}
export function branches(): string {
  let a = 1, b = 2;
  const r = a > 0 ? ([a, b] = pair(7))[1] : ([b, a] = pair(9))[0];
  const s = a > 100 ? 0 : ({ a, b } = { a: 3, b: 4 }).a;
  return \`\${r}\${s}\${a}\${b}\`;
}
export function loops(): string {
  let a = 0, b = 1; let out = '';
  while (([a, b] = [b, a + b])[0] < 20) out += a + ',';
  let i = 0;
  do { i++; } while (([a] = pair(i))[0] < 5);
  for (let k = 0; ([a, b] = pair(k))[0] < 3; k++) out += \`\${a}\${b};\`;
  return out + a + b + i;
}
export function afterCall(): string {
  let a = 1, b = 2;
  const x = h(g(), [a, b] = [b, a]) + a;
  const y = h(a, [a, b] = [b, a]) + b;
  return \`\${x}\${y}\${a}\${b}\${calls}\`;
}`, ['operands', 'branches', 'loops', 'afterCall']);
  // (Once rejected in binding-rewrite.)
  await compareStrings(t, `
function g(): number { return 1; }
export function andRight(): string {
  let a = 1, b = 2;
  const ok = a > 0 && ([a, b] = [b, a]).length > 0;
  return \`\${ok ? a : b}\`;
}
export function afterCall(): string {
  let a = 1, b = 2;
  const h = (n: number, xs: number[]) => n + xs.length;
  return String(h(g(), [a, b] = [b, a]) + a);
}
export function afterRead(): string {
  let a = 1, b = 2;
  const h = (n: number, xs: number[]) => n + xs.length;
  return String(h(a, [a, b] = [b, a]) + b);
}
export function whileCondition(): string {
  let a = 1, b = 2;
  while (([a, b] = [b, a + b])[0] < 10) {}
  return String(a);
}`, ['andRight', 'afterCall', 'afterRead', 'whileCondition']);
});

test('the patterns above outside their exact subset fail at conversion', async t => {
  await rejects(t, [
    ['a collection of a temporary record changed', `interface Bag { items: number[] }
function make(): Bag { return { items: [1] }; }
export function f(): number {
  const { items } = make();
  items.push(2);
  return items.length;
}`, /a collection destructured from a record cannot change/],
    ['an existing array destructured as a conditional value', `export function f(xs: number[], flag: boolean): number {
  let a: number | undefined = 0, b: number | undefined = 0;
  const n = flag && ([a, b] = xs).length;
  return (a ?? 0) + (b ?? 0) + Number(n);
}`, /a destructuring assignment used as a value here takes an array made there/],
  ]);
});
