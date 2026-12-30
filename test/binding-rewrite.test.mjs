// var declarations, destructuring assignments, loop heads assigning existing targets and symbol
// entry updates used as values (src/binding-rewrite.mjs), compared with Node.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('destructuring assignments to names, fields and elements evaluate in JavaScript order', async t => {
  await compareStrings(t, `
interface Point { x: number; y: number; label?: string }
class Cursor { a = 1; b = 2; items: number[] = [5, 6, 7]; }
export function swapThree(): string {
  let a = 1, b = 2, c = 3;
  [a, b, c] = [c, a, b];
  return \`\${a}\${b}\${c}\`;
}
export function objectFields(): string {
  let x = 0, y = 0;
  const p: Point = { x: 3, y: 4 };
  ({ x, y } = p);
  return \`\${x},\${y}\`;
}
export function renamedDefaults(): string {
  let px = 0; let name = '';
  const p: Point = { x: 7, y: 1 };
  ({ x: px, label: name = 'none' } = p);
  return \`\${px}:\${name}\`;
}
export function nested(): string {
  let a = 0, b = 0, c = '';
  const src: [number, [number, string]] = [1, [2, 'z']];
  [a, [b, c]] = src;
  return \`\${a}\${b}\${c}\`;
}
export function restArr(): string {
  let first = 0; let rest: number[] = [];
  const xs = [9, 8, 7];
  [first = 100, ...rest] = xs;
  return \`\${first}|\${rest.join(',')}\`;
}
export function asValue(): string {
  let a = 1, b = 2;
  const r = [a, b] = [b, a];
  return \`\${a}\${b}:\${r.join('-')}\`;
}
export function defaultsOrder(): string {
  let a = 0, b = 0;
  const xs: number[] = [5];
  [a = 1, b = a] = xs;
  return \`\${a},\${b}\`;
}
export function fields(): string {
  const cur = new Cursor();
  [cur.a, cur.b] = [cur.b, cur.a];
  return \`\${cur.a}\${cur.b}\`;
}
export function elements(): string {
  const arr = [1, 2, 3];
  [arr[0], arr[2]] = [arr[2]!, arr[0]!];
  return arr.join(',');
}
export function aliasing(): string {
  const arr = [1, 2];
  let i = 0;
  [i, arr[i]] = [1, 9];
  return \`\${i}:\${arr.join(',')}\`;
}
export function fib(): string {
  let s = '';
  let a = 0, b = 1;
  for (let i = 0; i < 6; [a, b] = [b, a + b], i++) s += a + ' ';
  return s;
}
export function fibInc(): string {
  let s = '';
  for (let a = 0, b = 1; a < 20; [a, b] = [b, a + b]) s += a + ' ';
  return s;
}
export function ret(): string {
  let a = 1, b = 2;
  const swap = () => [a, b] = [b, a];
  swap();
  return \`\${a}\${b}\`;
}
export function fromMap(): string {
  let k = '', v = 0;
  const m = new Map<string, number>([['q', 4]]);
  for (const entry of m) { [k, v] = entry; }
  return k + v;
}
`, ['swapThree', 'objectFields', 'renamedDefaults', 'nested', 'restArr', 'asValue', 'defaultsOrder', 'fields', 'elements', 'aliasing', 'fib', 'fibInc', 'ret', 'fromMap']);
});

test('var declarations are function-scoped: hoisted, redeclared, shared by closures and undefined before assignment', async t => {
  await compareStrings(t, `
export function simple(): string {
  var total = 0;
  for (var i = 0; i < 4; i++) total += i;
  return \`\${total}:\${i}\`;
}
export function blockScoped(): string {
  var out = '';
  if (out === '') {
    var inner: string | undefined = 'set';
    out += inner;
  }
  return out + inner;
}
export function beforeAssign(): string {
  const read = () => String(late);
  const before = read();
  var late = 5;
  return before + ':' + read();
}
export function redeclare(): string {
  var x = 1;
  var x = x + 10;
  return String(x);
}
export function noInit(): string {
  var y: number;
  y = 3;
  return String(y * 2);
}
export function loopVar(): string {
  let s = '';
  for (var k of ['a', 'b']) s += k;
  return s;
}
export function forIn(): string {
  const o: Record<string, number> = { p: 1, q: 2 };
  let s = '';
  for (var key in o) s += key;
  return s;
}
export function destructured(): string {
  var [a, b] = [1, 'two'] as const;
  var { c } = { c: true };
  return \`\${a}\${b}\${c}\`;
}
export function inSwitch(n: number): string {
  switch (n) {
    case 1:
      var label = 'one';
      return label;
    default:
      label = 'other';
      return label;
  }
}
export function sw(): string { return inSwitch(1) + inSwitch(2); }
export function conditional(flag: boolean): string {
  if (flag) {
    var v: string | undefined = 'yes';
  }
  return String(v);
}
export function cond(): string { return conditional(true) + conditional(false); }
export function param(p: number): number {
  var p = p * 2;
  return p;
}
export function prm(): string { return String(param(4)); }
export function loopNoInit(): string {
  let s = '';
  for (let i = 0; i < 3; i++) {
    var last: number | undefined;
    if (i === 0) last = 7;
    s += String(last);
  }
  return s;
}
export function sharedLoop(): string {
  const fns: (() => number)[] = [];
  for (var i = 0; i < 3; i++) fns.push(() => i);
  let out = '';
  for (const f of fns) out += f();
  return out + i;
}
function make(flag: boolean): () => number | undefined {
  if (flag) {
    var x: number | undefined = 1;
  }
  return () => x;
}
export function hoistedCapture(): string { return String(make(true)()) + String(make(false)()); }
class Counter {
  total = 0;
  add(items: number[]): number {
    for (var i = 0, sum = 0; i < items.length; i++) sum += items[i]!;
    this.total += sum;
    return i;
  }
}
export function inMethod(): string {
  const c = new Counter();
  return \`\${c.add([1, 2, 3])}:\${c.total}\`;
}
`, ['simple', 'blockScoped', 'beforeAssign', 'redeclare', 'noInit', 'loopVar', 'forIn', 'destructured', 'sw', 'cond', 'prm', 'loopNoInit', 'sharedLoop', 'hoistedCapture', 'inMethod']);
});

test('for...of and for...in heads assign existing names, fields, elements and patterns', async t => {
  await compareStrings(t, `
class Walker {
  cur = '';
  seen: string[] = [];
  walk(items: string[]): string {
    for (this.cur of items) this.seen.push(this.cur + '!');
    return this.seen.join(',') + ':' + this.cur;
  }
}
export function fieldHead(): string { return new Walker().walk(['a', 'b']); }
export function elementHead(): string {
  const slots = [0, 0, 0];
  let i = 0;
  for (slots[i] of [7, 8]) i++;
  return slots.join(',');
}
export function patternHead(): string {
  let k = '', v = 0; let s = '';
  const m = new Map<string, number>([['a', 1], ['b', 2]]);
  for ([k, v] of m) s += k + v;
  return s + '|' + k + v;
}
export function objectHead(): string {
  let name = ''; let total = 0;
  const rows = [{ name: 'x', n: 1 }, { name: 'y', n: 2 }];
  for ({ name } of rows) total += name.length;
  return name + total;
}
export function forInField(): string {
  const o = { key: '' };
  const d: Record<string, number> = { p: 1, q: 2 };
  let s = '';
  for (o.key in d) s += o.key;
  return s + o.key;
}
export function closuresShareOuter(): string {
  let x = 0;
  const fns: (() => number)[] = [];
  for (x of [1, 2, 3]) fns.push(() => x);
  let out = '';
  for (const f of fns) out += f();
  return out;
}
export function emptyLoop(): string {
  let x = 5;
  const none: number[] = [];
  for (x of none) {}
  return String(x);
}
`, ['fieldHead', 'elementHead', 'patternHead', 'objectHead', 'forInField', 'closuresShareOuter', 'emptyLoop']);
});

test('symbol index entry updates used as values', async t => {
  await compareStrings(t, `
const A = Symbol('a');
const B = Symbol('b');
interface Row { [key: symbol]: number }
export function postfixValue(): string {
  const row: Row = { [A]: 1 };
  const k: symbol = A;
  const old = row[k]!++;
  return \`\${old}:\${row[k]}\`;
}
export function missingPostfix(): string {
  const row: Row = {};
  const k: symbol = B;
  const old = row[k]!++;
  return \`\${old}:\${row[k]}\`;
}
export function compoundValue(): string {
  const row: Row = { [A]: 1 };
  const k: symbol = A;
  let x = 0;
  const before = x;
  x = (row[k]! += 2);
  return \`\${before}:\${x}:\${row[k]}\`;
}
export function prefixReturn(): string {
  const row: Row = { [A]: 4 };
  const bump = (key: symbol): number => { return ++row[key]!; };
  return \`\${bump(A)}:\${bump(A)}:\${row[A]}\`;
}
export function nullishValue(): string {
  const row: Row = {};
  const k: symbol = A;
  const v = (row[k] ??= 10);
  return \`\${v}:\${row[k]}\`;
}
type Tagged = { title: string; [key: symbol]: number };
export function indexedRecord(): string {
  const k = Symbol('k');
  const row: Tagged = { title: 't', [k]: 1 };
  const old = row[k]!--;
  const next = (row[k]! *= 5);
  const counts: Record<symbol, number> = {};
  const first = counts[k]!++;
  return [old, next, row[k], first, counts[k]].map(String).join('|');
}
`, ['postfixValue', 'missingPostfix', 'compoundValue', 'prefixReturn', 'nullishValue', 'indexedRecord']);
});

test('a for...of loop that never reads its binding', async t => {
  await compareStrings(t, `
export function u1(): string {
  let n = 0;
  for (const x of [1, 2, 3]) { n++; }
  return String(n);
}
export function u2(): string {
  let n = 0;
  const xs = [1, 2, 3];
  for (const _ of xs) { n++; }
  return String(n);
}
export function u3(): string {
  let n = 0;
  for (const _ of ['a', 'b']) { n++; }
  return String(n);
}
`, ['u1', 'u2', 'u3']);
});

test('function values a library method stores share the locals they capture', async t => {
  await compareStrings(t, `
export function pushed(): string {
  let i = 0;
  const fns: (() => number)[] = [];
  fns.push(() => i);
  i = 3;
  let out = '';
  for (const f of fns) out += f();
  return out;
}
export function mapped(): string {
  const m = new Map<string, () => string>();
  let label = 'a';
  m.set('k', () => label);
  label = 'b';
  return m.get('k')!();
}
`, ['pushed', 'mapped']);
});

test('a stored function value captures its iteration\'s own for loop variable', async t => {
  await compareStrings(t, `
export function pushed(): string {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 3; i++) fns.push(() => i);
  let out = '';
  for (const f of fns) out += f();
  return out;
}
export function set(): string {
  const m = new Map<string, () => number>();
  for (let i = 0; i < 3; i++) { m.set('k' + i, () => i); i += 0; }
  let out = '';
  for (const f of m.values()) out += f();
  return out;
}
export function bodyWrites(): string {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 6; i++) { fns.push(() => i); i++; }
  let out = '';
  for (const f of fns) out += f() + ',';
  return out;
}
`, ['pushed', 'set', 'bodyWrites']);
});

test('destructuring assignments and symbol entry updates in other value positions run before their statement', async t => {
  await compareStrings(t, `
const A = Symbol('a');
interface Row { [key: symbol]: number }
export function inCall(): string {
  let a = 1, b = 2;
  const f = (xs: number[]) => xs.length * 10 + a + b;
  return String(f([a, b] = [b, a])) + a + b;
}
export function inCondition(): string {
  let a = 1, b = 2;
  let s = '';
  if (([a, b] = [b, a])[0] === 2) s += 'yes';
  return s + a + b;
}
export function inTemplate(): string {
  let x = 0, y = 0;
  const p = { x: 3, y: 4 };
  const before = \`\${x}\${y}\`;
  return \`\${before}:\${({ x, y } = p).x}:\${x}\${y}\`;
}
export function inArrowBody(): string {
  let a = 0;
  const g = (v: [number, number]) => ([a] = v).length + a;
  return String(g([7, 8])) + a;
}
export function symbolInCall(): string {
  const row: Row = { [A]: 1 };
  const k: symbol = A;
  const s = String(row[k]!++) + '|' + String(++row[k]!);
  return s + row[k];
}
`, ['inCall', 'inCondition', 'inTemplate', 'inArrowBody', 'symbolInCall']);
});

test('destructuring targets that run code, object rest into fields and iterables keep JavaScript order', async t => {
  await compareStrings(t, `
class Box { x = 0; y = 0; rest: { b: number; c: number } = { b: 0, c: 0 }; }
class Slots { a: number | undefined = 0; b: number | undefined = 0; rest: number[] = []; }
const log: string[] = [];
function pick(b: Box, tag: string): Box { log.push('pick ' + tag); return b; }
function val(n: number): number { log.push('val ' + n); return n; }
function* gen(n: number): Generator<number> {
  try {
    for (let i = 1; i <= n; i++) { log.push('yield ' + i); yield i; }
  } finally { log.push('finally'); }
}
function boom(): number { throw new Error('boom'); }
function* gen2(): Generator<number | undefined> {
  try { yield 1; log.push('after1'); yield undefined; log.push('after2'); yield 3; } finally { log.push('fin2'); }
}
export function callTargets(): string {
  log.length = 0;
  const b = new Box();
  const src: (number | undefined)[] = [undefined, 5];
  [pick(b, 'a').x = val(7), pick(b, 'b').y = val(8)] = src;
  return \`\${b.x}\${b.y}|\${log.join(',')}\`;
}
export function nestedIndex(): string {
  const a = [10, 20, 30];
  const idx = [2, 0];
  const i = idx[0]!, j = idx[1]!;
  if (Number.isInteger(i) && i >= 0 && i < a.length && Number.isInteger(j) && j >= 0 && j < a.length) [a[i], a[j]] = [1, 2];
  return a.join(',');
}
export function objectTargets(): string {
  log.length = 0;
  const b = new Box();
  ({ x: pick(b, 'x').x, y: pick(b, 'y').y = val(3) } = { x: 4 } as { x: number; y?: number });
  return \`\${b.x}\${b.y}|\${log.join(',')}\`;
}
export function objectRest(): string {
  const b = new Box();
  const o = { a: 1, b: 2, c: 3 };
  let a = 0;
  ({ a, ...b.rest } = o);
  return \`\${a}:\${b.rest.b}\${b.rest.c}\`;
}
export function generatorFields(): string {
  log.length = 0;
  const o = new Slots();
  [o.a, o.b] = gen(3);
  return \`\${o.a}\${o.b}|\${log.join(',')}\`;
}
export function shortIterator(): string {
  log.length = 0;
  const o = new Slots();
  [o.a, o.b = 9] = gen(1);
  return \`\${o.a}\${o.b}|\${log.join(',')}\`;
}
export function restField(): string {
  log.length = 0;
  const o = new Slots();
  [o.a, ...o.rest] = gen(3);
  return \`\${o.a}|\${o.rest.join(',')}|\${log.join(',')}\`;
}
export function namesSeenByTheGenerator(): string {
  log.length = 0;
  let a: number | undefined = 0, b: number | undefined = 0;
  function* g(): Generator<number> { yield 1; log.push('a=' + a); yield 2; }
  [a, b] = g();
  return \`\${a}\${b}|\${log.join(',')}\`;
}
export function mapEntries(): string {
  const m = new Map<string, number>([['x', 1], ['y', 2]]);
  const o = { k: '', v: 0 };
  let first: [string, number] | undefined = ['', 0];
  [first, [o.k, o.v] = ['none', -1]] = m;
  return \`\${first ? first[0] + first[1] : 'none'} \${o.k}\${o.v}\`;
}
export function throwingDefault(): string {
  log.length = 0;
  let a: number | undefined = 0, b: number | undefined = 0;
  try {
    [a, b = boom()] = gen2();
  } catch (e) { log.push('caught ' + (e as Error).message); }
  return \`\${a}\${b}|\${log.join(',')}\`;
}
`, ['callTargets', 'nestedIndex', 'objectTargets', 'objectRest', 'generatorFields', 'shortIterator', 'restField',
    'namesSeenByTheGenerator', 'mapEntries', 'throwingDefault']);
});

test('destructuring assignments from iterators close them when the pattern takes fewer values', async t => {
  await compareStrings(t, `
const log: string[] = [];
function* gen(n: number): Generator<number> {
  try {
    for (let i = 1; i <= n; i++) { log.push('yield ' + i); yield i; }
  } finally { log.push('finally'); }
}
class Bag implements Iterable<number> {
  *[Symbol.iterator](): Iterator<number> { try { log.push('b1'); yield 1; log.push('b2'); yield 2; log.push('b3'); yield 3; } finally { log.push('bfin'); } }
}
export function names(): string {
  log.length = 0;
  let a: number | undefined = 0, b: number | undefined = 0;
  [a, b] = gen(5);
  return \`\${a}\${b}|\${log.join(',')}\`;
}
export function namesRest(): string {
  log.length = 0;
  let a: number | undefined = 0; let r: number[] = [];
  [a, ...r] = gen(3);
  return \`\${a}\${r.join()}|\${log.join(',')}\`;
}
export function classIterable(): string {
  log.length = 0;
  const o = { a: 0 as number | undefined };
  [o.a] = new Bag();
  return \`\${o.a}|\${log.join(',')}\`;
}
export function asCallArgument(): string {
  log.length = 0;
  let a: number | undefined = 0;
  const f = (g: Iterable<number>) => [...g].length;
  return String(f([a] = gen(3))) + a + '|' + log.join(',');
}
export function stringSource(): string {
  const o = { a: '', b: '' as string | undefined };
  [o.a = 'z', o.b] = 'h\\u{1F600}';
  return \`\${o.a}|\${o.b}\`;
}
`, ['names', 'namesRest', 'classIterable', 'asCallArgument', 'stringSource']);
});

test('for-loop updates destructure with defaults, rest elements and nested patterns', async t => {
  await compareStrings(t, `
export function withDefault(): string {
  let a = 0, b = 0;
  let s = '';
  for (let i = 0; i < 3; [a, b = 1] = [b, a + b], i++) s += a + ',' + b + ';';
  return s;
}
export function withRest(): string {
  let a = 0; let rest: number[] = [];
  let s = '';
  for (let i = 0; i < 3; [a, ...rest] = [i, i * 2, i * 3], i++) s += a + ':' + rest.join('/') + ';';
  return s;
}
export function nested(): string {
  let a = 0, b = 0, c = 0;
  let s = '';
  for (let i = 0; i < 3; i++, [a, [b, c]] = [c, [a + 1, b + 2]]) s += \`\${a}\${b}\${c};\`;
  return s;
}
export function fromObject(): string {
  const pts: { x: number; y?: number }[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5 }];
  let x = 0, y = 0;
  let s = '';
  for (let i = 0; i < pts.length; i++, { x, y = -1 } = pts[i] ?? { x: 0 }) s += \`\${x}\${y};\`;
  return s;
}
export function fromTuple(): string {
  const pairs: [number, [number, number]][] = [[1, [2, 3]], [4, [5, 6]]];
  let a = 0, b = 0, c = 0;
  let s = '';
  for (let i = 0; i < 2; [a, [b, c]] = pairs[i]!, i++) s += \`\${a}\${b}\${c};\`;
  return s + \`\${a}\${b}\${c}\`;
}
`, ['withDefault', 'withRest', 'nested', 'fromObject', 'fromTuple']);
});

test('destructuring assignments of an existing array whose value is not read, and conditional expression statements', async t => {
  await compareStrings(t, `const log: string[] = [];
function f(s: string): number { log.push(s); return s.length; }
export function main(): string {
  let a = 0, b = 0; const xs: [number, number] = [1, 2]; const ys: [number, number] = [5, 6]; const flag = xs.length > 1;
  flag && ([a, b] = xs);
  const out: string[] = [a + ',' + b];
  xs.length > 5 ? ([a, b] = xs) : ([b, a] = ys);
  out.push(a + ',' + b);
  void (flag || ([a] = xs));
  flag ? (a += 1, f('x')) : f('yy');
  a > 0 ? log.push('p') : undefined;
  (b === 5) ? (b++, f('z')) : f('w');
  return out.join(' ') + ' ' + a + ',' + b + ' ' + log.join('');
}
`, ['main']);
});

test('a var a closure reads only after an assignment', async t => {
  await compareStrings(t, `
function make(flag: boolean): () => number {
  if (flag) {
    var x: number = 1;
  }
  x = 2;
  return () => x;
}
export function hoisted(): string { return String(make(true)()); }
export function inPlace(): string {
  var s: string;
  s = 'v';
  const g = () => s + '!';
  s = 'w';
  return g() + s;
}
export function inLoop(): string {
  let out = '';
  for (let i = 0; i < 2; i++) {
    var label: string;
    label = 'L' + i;
    const show = () => ({ label }).label;
    out += show();
  }
  return out;
}
export function written(): string {
  var n: number;
  n = 1;
  const bump = () => { n = n + 1; };
  bump(); bump();
  return String(n);
}
`, ['hoisted', 'inPlace', 'inLoop', 'written']);
});

test('module-level var, let patterns and destructuring statements', async t => {
  await compareStrings(t, `
var count = 0;
var label = 'x', table: number[] = [];
for (var i = 0; i < 3; i++) table.push(i * 2);
var [first, second] = [10, 20];
var { p, q = 'dq' }: { p: number; q?: string } = { p: 7 };
let late: number;
late = 42;
let m1 = 1, m2 = 2;
[m1, m2] = [m2, m1];
let [a, b] = [1, 2];
var { x, y = 'dy' }: { x: number; y?: string } = { x: 5 };
const pair = { u: 3, v: 4 };
let u = 0, v = 0;
({ u, v } = pair);
export function inc(): string { count++; return String(count); }
export function all(): string { return inc() + inc() + label + table.join() + first + second + p + q + late + m1 + m2 + u + v; }
export function bump(): string { a++; b += 10; x--; y += '!'; return \`\${a}\${b}\${x}\${y}\`; }
export function twice(): string { return bump() + '|' + bump(); }
`, ['all', 'twice']);
});

test('destructuring assignments outside the exact subset fail at conversion', async t => {
  await rejects(t, [
    ['an existing array as a value in the right operand of &&', `export function f(flag: boolean, xs: [number, number]): number {
  let a = 1, b = 2;
  const ok = flag && ([a, b] = xs).length > 0;
  return ok ? a : b;
}`, /a destructuring assignment used as a value here takes an array made there/],
    ['an iterable into a target whose reference runs code', `function* gen(): Generator<number | undefined> { yield 1; }
const o: { a: number | undefined } = { a: 0 };
function pick() { return o; }
export function f(): string {
  [pick().a] = gen();
  return String(o.a);
}`, /a destructuring target of an iterable other than an array must be a name/],
    ['an empty pattern of an iterable', `function* gen() { yield 1; }
export function f(): number {
  [] = gen();
  return 1;
}`, /an empty pattern closes the iterator/],
    ['an iterable in a for-loop update', `function* gen(): Generator<number> { yield 1; yield 2; }
export function f(): number {
  let a: number | undefined = 0, b: number | undefined = 0;
  for (let i = 0; i < 2; [a, b] = gen(), i++) {}
  return (a ?? 0) + (b ?? 0);
}`, /a destructuring assignment in a for-loop head takes arrays, tuples and objects/],
    ['object rest from a value with an accessor', `class P { a = 1; get b(): number { return 2; } }
export function f(): number {
  const o: { rest: { b?: number } } = { rest: {} };
  let a = 0;
  ({ a, ...o.rest } = new P());
  return a;
}`, /object rest from a value with the accessor b/],
    ['a module-level var declared again with other names', `var n = 1;
var n = 2, m = 3;
export function f(): number { return n + m; }`, /a module-level var declared more than once is unsupported/],
    ['a var a closure may read before it is assigned', `export function f(): string {
  var s: string;
  const g = () => s;
  s = 'v';
  return g();
}`, /a local shared with a closure needs an initial value/],
  ]);
});

test('a module-level var declared again assigns it', t => compareStrings(t, `
var x = 1;
var x = x + 10;
var y: string;
var y: string = 'a' + x;
var z = 2;
var z: number;
export function main(): string { return [x, y, z].join(); }
`, ['main']));

test('a callback parameter is passed on with its thisArg', async t => {
  await compareStrings(t, `
function each(list: number[], callback: (value: number) => void, thisArg?: unknown): void { list.forEach(callback, thisArg); }
function keep(list: readonly number[], test: (value: number) => boolean, self: object): number[] { return list.filter(test, self); }
export function f(): string {
  let s = 0;
  each([1, 2], v => { s += v; });
  each([1, 2], v => { s += v; }, { a: 1 });
  return s + keep([1, 2, 3], v => v > 1, {}).join('');
}
`, ['f']);
});
