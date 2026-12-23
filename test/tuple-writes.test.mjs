import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Element writes of tuples with only required elements of different types, tuples of required
// elements given where optional ones are expected (src/tuple-arrays.mjs), and the loop heads
// and spreads of src/tuple-forms.mjs.

test('elements of mixed tuples are written, and every name of the tuple sees it', async t => {
  await compareStrings(t, `
function bump(p: [string, number]): void { p[1]++; }
class Counter { pair: [string, number] = ['c', 0]; inc(): void { this.pair[1]++; } }
export function local(): string {
  const e: [string, number] = ['a', 1];
  e[1] = 2; e[1]++; e[0] += 'z'; e[1] += 10; --e[1]; e[1] *= 3; e[1] **= 2;
  return e.join() + JSON.stringify(e) + e.length;
}
export function aliases(): string {
  const entries: [string, number][] = [['a', 1], ['b', 2]];
  for (const e of entries) bump(e);
  const first = entries[0]!; first[1] = 10;
  const m = new Map<string, [string, number]>([['x', ['x', 0]]]);
  const got = m.get('x'); if (got) got[1] += 5;
  const counter = new Counter();
  const held = counter.pair;
  counter.inc(); counter.inc(); held[1] *= 10; held[0] += '!';
  const copy = [...entries]; copy[1]![1] = 77;
  return JSON.stringify(entries) + JSON.stringify([...m]) + JSON.stringify(counter.pair) + String(held === counter.pair);
}
export function order(): string {
  const log: string[] = [];
  const t: [string, number] = ['x', 1];
  const next = (): number => { log.push('n' + t[1]); t[1] = 50; return 2; };
  t[1] += next();
  return t.join() + log.join();
}
export function factories(): string {
  const make = (): [string, number] => ['k', 0];
  const a = make(); const b = make(); a[1] += 3;
  const list = [a, b]; list[1]![1] -= 1;
  const pos: [number, string] = [1, 'a'];
  const state = { pos };
  state.pos[0] = 4;
  pos[1] = 'z';
  return JSON.stringify(list) + String(a === list[0]) + String(a === b) + JSON.stringify(state) + pos.join();
}
export function optional(): string {
  const t: [number, number?] = [1];
  t[0]++; t[0] += 5;
  const u: [string, number?] = ['a', 3];
  u[0] += 'b';
  return t.join() + u.join() + t.length;
}
`, ['local', 'aliases', 'order', 'factories', 'optional']);
});

test('tuples of required elements are passed where optional ones are expected, as one array', async t => {
  await compareStrings(t, `
type Range = [number, number?];
type Point = [number, number, number?];
function widen(r: Range): void { r[1] = 100; }
function norm(p: Point): number { return p[0] + p[1] + (p[2] ?? 0); }
function total(rs: Range[]): number { let n = 0; for (const [a, b = 1] of rs) n += a * b; return n; }
export function passed(): string {
  const p: [number, number] = [1, 5];
  const r: Range = p; widen(r);
  const q: [number, number] = [2, 3]; widen(q);
  return JSON.stringify(p) + JSON.stringify(q) + p[1];
}
export function arrays(): string {
  const xs: [number, number][] = [[2, 3], [4, 5]];
  const ys: Range[] = xs;
  const first = xs[0]!;
  first[1] = 30;
  const single: [number, number] = [7, 8];
  return \`\${total(xs)}/\${total(ys)}/\${total([single])}\` + JSON.stringify(ys);
}
export function reads(): string {
  const a: [number, number] = [1, 2];
  const [x, y] = a;
  return \`\${norm(a)}\${x}\${y}\${a[0] + a[1]}\${a.length}\` + JSON.stringify(a);
}
`, ['passed', 'arrays', 'reads']);
});

test('let patterns in loop heads, and rest tuples spread before a rest parameter', async t => {
  await compareStrings(t, `
const out: string[] = [];
function emit(level: string, message: string, ...tags: string[]): void { out.push(\`\${level}:\${message}:\${tags.join('+')}\`); }
function log(level: string, ...values: number[]): void { out.push(level + values.map(v => v * 2).join()); }
function tag(a: string, n: number, ...rest: string[]): void { out.push(a + (n + 1) + rest.join('/')); }
class Bus { on(topic: string, ...payload: number[]): void { out.push(topic + payload.join('|')); } }
export function loops(): string {
  const pairs: [number, number][] = [[1, 2], [3, 4]];
  let sum = 0;
  for (let [a, b] of pairs) { a *= 10; b++; sum += a + b; }
  for (let { n } of [{ n: 1 }, { n: 5 }]) { n++; if (n > 2) continue; sum += n * 1000; }
  outer: for (let [a] of pairs) { a++; if (a > 2) break outer; sum += a; }
  for (let [a, b = a] of [[1], [2, 3]] as [number, number?][]) { a += b; sum += a; }
  return sum + JSON.stringify(pairs);
}
export function spreads(): string {
  const entries: [string, string, ...string[]][] = [['info', 'a'], ['warn', 'b', 'x', 'y']];
  for (const entry of entries) emit(...entry);
  const events: [string, ...number[]][] = [['a'], ['b', 1, 2]];
  const bus = new Bus();
  for (const event of events) bus.on(...event);
  const entry: [string, ...number[]] = ['w', 3, 4];
  log(...entry);
  const t: [string, number, ...string[]] = ['t', 1, 'x', 'y'];
  tag(...t);
  const u: [number, ...string[]] = [5, 'p'];
  tag('z', ...u);
  const two: [string, string] = ['u', 'v'];
  emit('pair', ...two);
  return out.join(';');
}
`, ['loops', 'spreads']);
});

test('written mixed tuples in async functions and closures', async t => {
  await compareAwaited(t, `
type Stat = [name: string, hits: number];
async function hit(stat: Stat): Promise<number> { await Promise.resolve(); stat[1] += 1; return stat[1]; }
export async function run(): Promise<string> {
  const stats: Stat[] = [['a', 0], ['b', 0]];
  const touch = (i: number): void => { const s = stats[i]; if (s) s[1] += 1; };
  touch(0); touch(0); touch(1); touch(7);
  const seen = await Promise.all(stats.map(hit));
  return stats.map(([k, v]) => k + v).join() + seen.join();
}
`, ['run']);
});

test('changes that would move the elements of a written tuple still fail at conversion', async t => {
  await rejects(t, [
    ['push of a mixed tuple', "export function f(): number { const r: [string, number] = ['a', 1]; r[1] = 2; r.push(3); return r.length; }",
      /push of a tuple with optional or rest elements is unsupported/u],
    ['pop', "export function f(): number { const r: [string, number] = ['a', 1]; r[1] = 2; r.pop(); return r.length; }",
      /pop of a tuple/u],
    ['a computed write', "export function f(): number { const r: [string, number] = ['a', 1]; r[1] = 2; for (let i = 0; i < 2; i++) r[i] = i; return r.length; }",
      /written at a literal index no further than its required elements/u],
    ['a mutable array view', `function add(list: (number | string)[]): void { list.push('x'); }
export function f(): number { const r: [string, number] = ['a', 1]; r[1] = 2; add(r); return r.length; }`,
      /cannot be given where an array that can change is expected/u],
  ]);
});
