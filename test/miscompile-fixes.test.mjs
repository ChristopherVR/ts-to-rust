// Programs that used to compile and then behave differently from Node.js (or crash), and
// constructs next to them: constructor callbacks writing fields, listeners capturing the
// object that holds them, `(e as Error).message` of a thrown primitive, `Promise.all` of
// promises of nothing, the comma operator, and calls through arrays of function values.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('a constructor callback that writes a field writes the object, not a copy of the field', async t => {
  await compareAwaited(t, `
class A {
  x = 0;
  constructor(p: Promise<number>) { p.then(v => { this.x = v; }); }
}
class Counter {
  total = 0;
  seen: number[] = [];
  label: string;
  constructor(items: number[], later: Promise<string>) {
    items.forEach(i => { this.total += i; this.seen.push(i * 2); });
    this.label = 'n' + this.total;
    later.then(s => { this.label += s; this.total += 100; });
  }
  describe(): string { return this.label + ' ' + this.total + ' ' + this.seen.join(','); }
}
export async function promised(): Promise<string> {
  const a = new A(Promise.resolve(5));
  const before = a.x;
  await Promise.resolve();
  await Promise.resolve();
  return before + ' ' + a.x;
}
export async function counted(): Promise<string> {
  const c = new Counter([1, 2, 3], Promise.resolve('!'));
  const before = c.describe();
  await null;
  await null;
  return before + ' | ' + c.describe();
}
`, ['promised', 'counted']);
});

test('a constructor callback using this before a field without a zero value is assigned fails at conversion', async t => {
  await rejects(t, [[
    'callback before a map field',
    `class B {
  items: string[] = [];
  other: Map<string, number>;
  constructor(p: Promise<number>) { p.then(v => { this.items.push(String(v)); }); this.other = new Map(); }
}
export function make(): number { return new B(Promise.resolve(1)).items.length; }`,
    /uses `this` before field other is assigned/,
  ]]);
});

test('an abort listener on a writable controller signal can capture the controller', async t => {
  await matchesNode(t, `export async function main(): Promise<string> {
  const out: string[] = [];
  const ws = new WritableStream<string>({
    start(controller) {
      controller.signal.addEventListener('abort', () => {
        out.push('listener ' + String(controller.signal.aborted) + ' ' + String(controller.signal.reason));
      });
    },
    write(chunk) { out.push('write ' + chunk); },
    abort(reason) { out.push('sink abort ' + String(reason)); },
  });
  const writer = ws.getWriter();
  await writer.write('a');
  await writer.abort('why');
  return out.join(',');
}
`);
});

test('(e as Error).message and name of a thrown primitive or data are undefined, as in Node.js', async t => {
  await compareStrings(t, `
function fail(n: number): void {
  if (n === 1) throw 'x';
  if (n === 2) throw 42;
  if (n === 3) throw new Error('real');
  if (n === 4) throw new TypeError('t');
}
export function primitives(): string {
  const out: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    try { fail(n); } catch (e) {
      out.push(String((e as Error).message));
      out.push('' + (e as Error).message);
      out.push(\`\${(e as Error).message}/\${(e as Error).name}\`);
      out.push(String((e as Error).message === 'real'));
      out.push(String((e as Error).name !== 'TypeError'));
      const kept: unknown = (e as Error).message;
      out.push(String(kept));
      let acc = 'm:';
      acc += (e as Error).message;
      out.push(acc);
    }
  }
  return out.join('|');
}
`, ['primitives']);
  await compareStrings(t, `
function fail(n: number): void {
  if (n === 1) throw 'x';
  if (n === 2) throw new Error('real');
  if (n === 3) throw { message: 'data', name: 5 };
}
export function data(): string {
  const out: string[] = [];
  for (const n of [1, 2, 3]) {
    try { fail(n); } catch (e) {
      out.push(String((e as Error).message) + ' ' + String((e as Error).name));
      out.push(String((e as Error).message === 'data'));
    }
  }
  return out.join('|');
}
`, ['data']);
  // A rejection handler's parameter declared Error may be given any reason.
  await compareAwaited(t, `
export async function handlers(): Promise<string> {
  const out: string[] = [];
  await Promise.reject('prim').catch((err: Error) => { out.push(String(err.message) + ' ' + String(err.name)); });
  await Promise.reject(new Error('real')).then(() => {}, (err: Error) => { out.push(\`\${err.message}\`); });
  try { throw 3; } catch (e) { if (e instanceof Error) out.push(e.message.toUpperCase()); else out.push('not an error'); }
  return out.join(',');
}
`, ['handlers']);
  // Without primitive or data reasons every reason is an Error: the message is a string.
  await compareStrings(t, `
function fail(): void { throw new RangeError('boom'); }
export function errors(): string {
  try { fail(); } catch (e) { return (e as Error).message.toUpperCase() + ' ' + (e as Error).name.length; }
  return '';
}
`, ['errors']);
});

test('(e as Error).message used as a string in a program that throws primitives fails at conversion', async t => {
  const message = /message of a caught value or rejection reason typed Error is undefined when the program throws a primitive/;
  await rejects(t, [
    ['method call', `export function main(): string {
  try { fail(); } catch (e) { return (e as Error).message.toUpperCase(); }
  return '';
}
function fail(): void { throw 'boom'; }`, message],
    ['stored as a string', `export function main(): string {
  try { fail(); } catch (e) { const m: string = (e as Error).message; return m; }
  return '';
}
function fail(): void { throw 7; }`, message],
    ['compared with undefined', `export function main(): boolean {
  try { fail(); } catch (e) { return (e as Error).message === undefined; }
  return false;
}
function fail(): void { throw 7; }`, message],
    ['handler parameter', `export async function main(): Promise<number> {
  return Promise.reject('no').catch((err: Error) => err.message.length);
}`, message],
    ['rejected promise', `export async function main(): Promise<string> {
  try { await Promise.reject('no'); } catch (e) { return (e as Error).message; }
  return '';
}`, message],
  ]);
});

test('(e as Error).message is a string where only Errors reach the catch clause or handler', async t => {
  // One function throws a primitive; another try only calls functions that throw Errors.
  await compareStrings(t, `
function bad(): void { throw 'nope'; }
function good(n: number): number { if (n < 0) throw new TypeError('negative ' + n); return n; }
function twice(n: number): number { return good(n) * 2; }
export function mixed(): string {
  const out: string[] = [];
  try { bad(); } catch (e) { out.push(String((e as Error).message)); }
  try { twice(-1); } catch (e) {
    out.push((e as Error).message.toUpperCase());
    const m: string = (e as Error).message;
    out.push(m + ' ' + (e as Error).name.length);
  }
  return out.join('|');
}
`, ['mixed']);
  // Thrown data and class instances elsewhere: a try reaching only Errors reads them directly.
  await compareStrings(t, `
class Oops { constructor(public detail: string) {} }
function bad(n: number): void { if (n === 1) throw { message: 'data' }; if (n === 2) throw new Oops('x'); }
function good(): void { throw new RangeError('range'); }
export function data(): string {
  const out: string[] = [];
  for (const n of [1, 2]) try { bad(n); } catch (e) { out.push(String((e as Error).message)); }
  try { good(); } catch (e) { out.push((e as Error).message.toUpperCase() + (e as Error).name.length); }
  return out.join('|');
}
`, ['data']);
  // A rejection handler on a promise that only rejects with Errors, beside one that does not.
  await compareAwaited(t, `
async function load(n: number): Promise<string> { if (n === 0) throw new Error('empty'); return 'x' + n; }
async function bad(): Promise<string> { throw 'prim'; }
export async function handlers(): Promise<string> {
  const out: string[] = [];
  out.push(String(await bad().catch((err: Error) => String(err.message))));
  out.push(await load(0).catch((err: Error) => err.message.toUpperCase()));
  out.push(await load(1).then(v => v, (err: Error) => err.message.toLowerCase()));
  const kept = load(0);
  try { await kept; } catch (e) { out.push((e as Error).message.slice(1)); }
  return out.join('|');
}
`, ['handlers']);
});

test('the streams runtime\'s primitive rejections reach only handlers on streams', async t => {
  await matchesNode(t, `
function check(n: number): number { if (n > 1) throw new RangeError('too big ' + n); return n; }
export async function streamed(): Promise<string> {
  const out: string[] = [];
  const stream = new ReadableStream<string>({ start(c) { c.enqueue('a'); c.error('bad'); } });
  const reader = stream.getReader();
  try { await reader.read(); await reader.read(); } catch (e) { out.push(String((e as Error).message) + ' ' + String(e)); }
  try { check(5); } catch (e) { out.push((e as Error).message.toUpperCase()); }
  return out.join('|');
}
`);
});

test('(e as Error).message used as a string fails at conversion where a primitive can reach it', async t => {
  const message = /message of a caught value or rejection reason typed Error is undefined when the program throws a primitive/;
  await rejects(t, [
    ['a callee two calls deep', `function deep(): void { throw 7; }
function middle(): void { deep(); }
export function main(): string { try { middle(); } catch (e) { return (e as Error).message.toUpperCase(); } return ''; }`, message],
    ['an async callee two calls deep', `async function deep(): Promise<void> { throw 'd'; }
async function middle(): Promise<void> { await deep(); }
export async function main(): Promise<string> { try { await middle(); } catch (e) { return (e as Error).message.toUpperCase(); } return ''; }`, message],
    ['a handler on a promise that may reject with a primitive', `async function load(n: number): Promise<string> { if (n === 0) throw 'empty'; return 'x'; }
export async function main(): Promise<string> { return load(0).catch((err: Error) => err.message.toUpperCase()); }`, message],
    ['a function value', `function run(f: () => void): string { try { f(); } catch (e) { return (e as Error).message.toUpperCase(); } return ''; }
export function main(): string { return run(() => { throw 'x'; }); }`, message],
    ['a rethrow', `function bad(): void { throw 1; }
export function main(): string {
  try { try { bad(); } catch (e) { throw e; } } catch (e) { return (e as Error).message.toUpperCase(); }
  return '';
}`, message],
    ['an overriding method', `class A { run(): void { throw new Error('a'); } }
class B extends A { override run(): void { throw 'b'; } }
export function main(): string { const a: A = new B(); try { a.run(); } catch (e) { return (e as Error).message.toUpperCase(); } return ''; }`, message],
    ['a getter', `class A { get v(): number { throw 'g'; } }
export function main(): string { const a = new A(); try { return String(a.v); } catch (e) { return (e as Error).message.toUpperCase(); } }`, message],
    ['a conversion', `class A { toString(): string { throw 's'; } }
export function main(): string { const a = new A(); try { return 'v' + a; } catch (e) { return (e as Error).message.toUpperCase(); } }`, message],
    ['a promise kept in a variable', `export async function main(): Promise<string> {
  const p = Promise.reject(3);
  try { await p; } catch (e) { return (e as Error).message.toUpperCase(); }
  return '';
}`, message],
    ['a promise executor', `export async function main(): Promise<string> {
  try { await new Promise<void>((_, reject) => reject('no')); } catch (e) { return (e as Error).message.toUpperCase(); }
  return '';
}`, message],
    ["a generator's throw", `function* gen(): Generator<number> { try { yield 1; } catch (e) { throw e; } }
export function main(): string {
  const it = gen(); it.next();
  try { it.throw('t'); } catch (e) { return (e as Error).message.toUpperCase(); }
  return '';
}`, message],
  ]);
});

test('Promise.all of promises of nothing fulfills with undefineds in Node.js job order', async t => {
  await compareAwaited(t, `
function ticker(log: string[], n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < n; i++) { const k = i; p = p.then(() => { log.push('t' + k); }); }
}
export async function all(): Promise<string> {
  const log: string[] = [];
  const items = [1, 2, 3];
  ticker(log, 8);
  const results = await Promise.all(items.map(async i => { log.push('start ' + i); await null; log.push('end ' + i); }));
  log.push('len ' + results.length);
  await Promise.all(items.map(async i => { await new Promise<void>(r => setTimeout(r, (4 - i) * 25)); log.push('timer ' + i); }));
  const step = async (s: string): Promise<void> => { log.push(s); };
  await Promise.all([step('a'), step('b')]);
  const list: Promise<void>[] = [step('c'), Promise.resolve(), step('d')];
  await Promise.all(list);
  try {
    await Promise.all(items.map(async i => { if (i === 2) throw new Error('bad ' + i); log.push('ok ' + i); }));
  } catch (e) { log.push(e instanceof Error ? e.message : '?'); }
  return log.join(',');
}
`, ['all']);
});

test('the comma operator evaluates each operand in order and gives the last', async t => {
  await compareStrings(t, `
export function sequence(): string {
  const log: string[] = [];
  let a = 0;
  const f = (s: string): number => { log.push(s); return s.length; };
  const x = (f('one'), f('three'));
  for (let i = 0, j = 5; i < j; i++, j--) log.push(i + ':' + j);
  a = (a++, a += 2, a * 10);
  log.push(String(x) + ' ' + a);
  let i: number, j: number;
  for (i = 0, j = 4; i < j; i++, j--) log.push(\`\${i}-\${j}\`);
  let n = 0;
  while ((n++, n < 3)) log.push('n' + n);
  const note = (s: string): void => { log.push(s); };
  const v = (note('a'), note('b'), 'c');
  if ((note('test'), v === 'c')) log.push('yes');
  const g = (k: number): number => (note('g' + k), k * 2);
  log.push(String(g(4)));
  const arr = [1, 2];
  const len = (arr.push(3), arr.length);
  log.push(String(len) + v);
  const t = n > 1 ? (note('t'), 1) : (note('f'), 2);
  log.push(String(t));
  return log.join(',');
}
`, ['sequence']);
});

test('array callbacks take the elements of an array of function values', async t => {
  await compareStrings(t, `
export function calls(): string {
  let base = 10;
  const fns: (() => number)[] = [() => 1, () => base + 2];
  fns.push(() => base * 3);
  base = 20;
  const results = fns.map(f => f());
  const total = fns.reduce((sum, f) => sum + f(), 0);
  const some = fns.some(f => f() > 50);
  const labels = fns.map((f, i) => i + ':' + f());
  return results.join(',') + ' ' + total + ' ' + some + ' ' + labels.join(' ');
}
export function more(): string {
  const out: string[] = [];
  const fmt: ((n: number) => string)[] = [n => 'a' + n, n => 'b' + n * 2];
  fmt.forEach((f, i) => out.push(f(i + 1)));
  const kept = fmt.filter(f => f(1).startsWith('b'));
  out.push(String(kept.length));
  const risky: (() => number)[] = [() => 1, () => { throw new Error('boom'); }];
  try { out.push(risky.map(f => f()).join(',')); } catch (e) { out.push(e instanceof Error ? e.message : '?'); }
  return out.join('|');
}
`, ['calls', 'more']);
});
