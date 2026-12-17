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

test('a stored function value capturing a for loop\'s own let fails at conversion', async t => {
  await rejects(t, [
    ['pushed in the loop', `export function f(): number {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 3; i++) fns.push(() => i);
  return fns.length;
}`, /i changes after the function value that captures it is made/],
  ]);
});

test('destructuring assignments outside the exact subset fail at conversion', async t => {
  await rejects(t, [
    ['as a call argument', `export function inCall(): number {
  let a = 1, b = 2;
  const f = (xs: number[]) => xs.length + a + b;
  return f([a, b] = [b, a]);
}`, /a destructuring assignment is supported as a statement/],
    ['object rest into a field', `interface O { a: number; rest: { b: number } }
export function f(): number {
  const o: O = { a: 0, rest: { b: 0 } };
  ({ a: o.a, ...o.rest } = { a: 1, b: 2 });
  return o.a;
}`, /object rest in a destructuring assignment to fields or elements is unsupported/],
    ['a default in a for-loop update', `export function f(): string {
  let a = 0, b = 0;
  let s = '';
  for (let i = 0; i < 3; [a, b = 1] = [b, a + b], i++) s += a;
  return s;
}`, /a destructuring assignment in a for-loop head assigns names from an array literal/],
    ['a generator into fields', `function* gen() { yield 1; yield 2; }
export function genFields(): string {
  const o: { a: number | undefined; b: number | undefined } = { a: 0, b: 0 };
  [o.a, o.b] = gen();
  return \`\${o.a}\${o.b}\`;
}`, /destructuring an iterable other than an array into fields/],
  ]);
});
