import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

// Classes extending Promise (src/promise-subclasses.mjs): Node.js constructs the subclass for each
// then, catch and finally, and awaiting or resolving with one of its objects calls its then in a
// job. The logs interleave each construction and callback with queued microtasks, so a job taken
// or saved anywhere shows.
test('a Promise subclass constructs itself and takes the jobs Node.js takes', async t => {
  await compareAwaited(t, `const log: string[] = [];
class MyP<T> extends Promise<T> {
  constructor(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: unknown) => void) => void) {
    super(executor);
    log.push('construct');
  }
  tag(): string { return 'tagged'; }
}
export async function basics(): Promise<string> {
  const p = new MyP<number>(r => r(1));
  queueMicrotask(() => log.push('m1'));
  const q = p.then(v => { log.push('then ' + v); return v + 1; });
  queueMicrotask(() => log.push('m2'));
  const v = await p;
  log.push('await ' + v);
  queueMicrotask(() => log.push('m3'));
  const w = await q;
  log.push('await q ' + w);
  const c0 = new MyP<number>((_, rej) => rej(new Error('bad')));
  const c = c0.catch(e => { log.push('caught ' + (e as Error).message); return 7; });
  queueMicrotask(() => log.push('m4'));
  log.push('c ' + await c);
  async function ret(): Promise<number> { return p; }
  queueMicrotask(() => log.push('m5'));
  log.push('ret ' + await ret());
  const r = Promise.resolve(p);
  queueMicrotask(() => log.push('m6'));
  log.push('res ' + await r + ' ' + p.tag());
  return log.join(',');
}
`, ['basics']);
});

test('then chains, finally, adoption, resolve and reject and species match Node.js', async t => {
  await compareAwaited(t, `const log: string[] = [];
let made = 0;
class Tracked<T> extends Promise<T> {
  id = ++made;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('new' + this.id);
  }
  label(): string { return 'tracked#' + this.id; }
}
class Plain<T> extends Promise<T> {
  static get [Symbol.species]() { return Promise; }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
export async function chains(): Promise<string> {
  const a = new Tracked<number>(r => r(1));
  tick('t1');
  const b = a.then(v => v * 10).then(v => { log.push('b ' + v); return v + 1; });
  tick('t2');
  const f = a.finally(() => log.push('fin'));
  tick('t3');
  log.push('f ' + await f);
  log.push('b ' + await b);
  const c = a.then(v => new Tracked<number>(r => r(v + 100)));
  tick('t4');
  log.push('c ' + await c);
  const failing = new Tracked<number>(() => { throw new Error('boom'); });
  const d = failing.then(v => v, e => { log.push('handled ' + (e as Error).message); return -1; });
  tick('t5');
  log.push('d ' + await d);
  try { await failing; } catch (e) { log.push('caught ' + (e as Error).message); }
  const ff = failing.finally(() => log.push('fin2'));
  try { await ff; } catch (e) { log.push('ff ' + (e as Error).message); }
  const r = Tracked.resolve(5);
  const j = Tracked.reject<number>(new Error('no'));
  const same = Tracked.resolve(a);
  log.push(String(same === a) + ' ' + await r);
  try { await j; } catch (e) { log.push('j ' + (e as Error).message); }
  const all = await Promise.all([a, r, Promise.resolve(3)]);
  log.push('all ' + all.join('/'));
  const p = new Plain<string>(r => r('x'));
  tick('t6');
  const q = p.then(v => v + 'y');
  log.push('q ' + await q + ' ' + a.label() + ' ' + String(a instanceof Tracked));
  return log.join(',');
}
`, ['chains']);
});

test('Promise subclass methods, fields and combinators match Node.js', async t => {
  await compareAwaited(t, `const log: string[] = [];
class Task<T> extends Promise<T> {
  label = 'task';
  retries = 0;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    log.push('before');
    super(executor);
    this.retries += 1;
    log.push(this.label + this.retries);
  }
  describe(): string { return this.label + ':' + this.retries; }
  shown() { return this.then(v => String(v) + '!'); }
}
export async function members(): Promise<string> {
  const a = new Task<number>(resolve => setTimeout(() => resolve(4), 1));
  const d = a.shown();
  const l = a.finally(() => log.push('settled ' + a.label));
  queueMicrotask(() => log.push('tick'));
  log.push('d ' + await d + ' l ' + await l);
  const first = await Promise.race([new Task<number>(r => r(1)), new Task<number>(r => r(2))]);
  const settled = await Promise.allSettled([Task.reject<number>(new Error('x')), a]);
  log.push('race ' + first + ' ' + settled.map(s => s.status).join('/') + ' ' + a.describe() + ' ' + String(a));
  async function relay(): Promise<number> { return a; }
  log.push('relay ' + await relay());
  return log.join(',');
}
`, ['members']);
});

// Promise.race and Promise.any with `this` a subclass construct it for the capability, for each
// value's PromiseResolve (unless the value is an object of the class) and for each value's then.
test('race and any through a Promise subclass construct it as Node.js does', async t => {
  await compareAwaited(t, `const log: string[] = [];
let made = 0;
class Task<T> extends Promise<T> {
  id = ++made;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('new' + this.id);
  }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
export async function f(): Promise<string> {
  const a = new Task<number>(r => r(1));
  const b = new Task<number>(r => setTimeout(() => r(2), 1));
  tick('t0');
  const r = Task.race([b, a]);
  tick('t1');
  log.push('race ' + await r);
  const r2 = Task.race([3, 4]);
  tick('t2');
  log.push('race2 ' + await r2);
  const r3 = Task.race([Promise.resolve(5), new Promise<number>(res => res(6))]);
  tick('t3');
  log.push('race3 ' + await r3);
  const bad = Task.reject<number>(new Error('bad'));
  tick('t4');
  const y = Task.any([bad, a]);
  tick('t5');
  log.push('any ' + await y);
  const z = Task.any([bad]);
  tick('t6');
  try { await z; } catch (e) { log.push('none ' + (e as Error).message); }
  const empty: number[] = [];
  try { await Task.any(empty); } catch (e) { log.push('empty ' + (e as Error).message); }
  const rb = Task.race([bad, b]);
  try { await rb; } catch (e) { log.push('rb ' + (e as Error).message); }
  const c = a.then(v => v + 1);
  log.push('c ' + await Task.race([c, a]));
  return log.join(',');
}
`, ['f']);
});

test('non-generic Promise subclasses and finally in the class\'s own methods match Node.js', async t => {
  await compareAwaited(t, `const log: string[] = [];
let made = 0;
class Job extends Promise<number> {
  id = ++made;
  constructor(executor: (resolve: (value: number) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('new' + this.id);
  }
  label(): string { return 'job' + this.id; }
}
class Quiet extends Promise<string> {}
class Task<T> extends Promise<T> {
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('task');
  }
  done() { return this.finally(() => log.push('fin')); }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
export async function f(): Promise<string> {
  const a = new Job(r => r(1));
  tick('t0');
  const b = a.then(v => 'v' + v);
  tick('t1');
  log.push('b ' + await b);
  const c = a.finally(() => log.push('fin'));
  log.push('c ' + await c + ' ' + a.label());
  const d = Job.resolve(7);
  log.push('d ' + await d);
  const q = new Quiet(r => r('q'));
  log.push('q ' + await q.then(s => s.length));
  const t = new Task<number>(r => r(4));
  tick('t2');
  const done = t.done();
  tick('t3');
  log.push('done ' + await done);
  const failing = new Task<string>((_, rej) => rej(new Error('x')));
  const e = failing.done();
  try { await e; } catch (err) { log.push('e ' + (err as Error).message); }
  return log.join(',');
}
`, ['f']);
});

test('Promise subclasses fail at conversion where they would differ', async t => {
  const head = 'class T<V> extends Promise<V> {}\n';
  await rejects(t, [
    ['instanceof Promise of a value that may be an object of the class', head + 'export async function f(): Promise<boolean> { const t: T<number> | number = Math.random() > 2 ? 1 : new T<number>(r => r(1)); return t instanceof Promise; }',
      /instanceof Promise of a value that may be an object of a class extending Promise is unsupported \(narrow it first\)/u],
    ['given where a Promise is expected', head + 'function f(p: Promise<number>): Promise<number> { return p; }\nexport async function g(): Promise<number> { return f(new T<number>(r => r(1))); }',
      /an object of T, a class extending Promise, cannot be given where a Promise is expected/u],
    ['then result held as a Promise', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const b: Promise<number> = t.then(v => v); return b; }',
      /cannot be given where a Promise is expected/u],
    ['statics not called', head + 'export function f(): number { const r = T.race; return r.length; }',
      /T.race is unsupported \(only calls are: T.resolve\(value\), T.reject\(reason\), T.withResolvers\(\), T.try\(callback, ...args\), and all, allSettled, any and race of an array\)/u],
    ['withResolvers not destructured', '/// <reference lib="esnext" />\n' + head + 'export async function f(): Promise<number> { const w = T.withResolvers<number>(); w.resolve(1); return await w.promise; }',
      /T.withResolvers\(\) must initialize a destructuring declaration without a type/u],
    ['try with an argument a constructor could change', '/// <reference lib="esnext" />\n' + head + 'let n = 1;\nexport async function f(): Promise<number> { return await T.try((x: number) => x, n); }',
      /the arguments of T.try must be functions, literals or consts/u],
    ['race of objects and values', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const r = T.race([t, 2]); return await r; }',
      /T.race of an array mixing objects of T with other values is unsupported/u],
    ['a subclass of the subclass in a function', head + 'export function f(): number { class U<V> extends T<V> {} const u = new U<number>(r => r(1)); void u; return 1; }',
      /a class extending T, a class extending Promise, must be a named class declared at module level/u],
    ['an object of a subclass where the class is expected', head + 'class U<V> extends T<V> {}\nfunction g(t: T<number>): T<number> { return t; }\nexport async function f(): Promise<number> { return await g(new U<number>(r => r(1))); }',
      /an object of U cannot be given where a T is expected/u],
    ['super members in a subclass of the subclass', 'class T<V> extends Promise<V> { name(): string { return "t"; } }\nclass U<V> extends T<V> { override name(): string { return super.name() + "u"; } }\nexport async function f(): Promise<string> { return new U<number>(r => r(1)).name(); }',
      /U: super members in a class extending T, a class extending Promise, are unsupported/u],
    ['statics written through a subclass', 'class T<V> extends Promise<V> { static count = 1; }\nclass U<V> extends T<V> {}\nexport function f(): number { U.count += 1; return T.count; }',
      /U.count: static members of T read through U are unsupported \(use T.count\)/u],
    ['a static method using this called through a subclass', 'class T<V> extends Promise<V> { static count = 1; static next(): number { return ++this.count; } }\nclass U<V> extends T<V> {}\nexport function f(): number { return U.next(); }',
      /U.next: static members of T read through U are unsupported \(use T.next\)/u],
    ['declarations in the constructors of a chain', 'class T<V> extends Promise<V> { constructor(e: (ok: (v: V) => void, no: (r: unknown) => void) => void) { super(e); const x = 1; void x; } }\nclass U<V> extends T<V> {}\nexport function f(): number { return 1; }',
      /U: declarations in the constructor of T, which U is or extends, are unsupported/u],
    ['generic in something else', 'class N<K> extends Promise<number> { k?: K; }\nexport function f(): number { return 1; }',
      /N must be generic in its value, as class N<T> extends Promise<T>, or name one value type/u],
    ['constructor not passing its executor', 'class W<V> extends Promise<V> { constructor() { super(r => r(undefined as V)); } }\nexport function f(): number { return 1; }',
      /must take its executor alone and pass it to super\(executor\)/u],
    ['constructor letting this escape', 'const all: unknown[] = [];\nclass W<V> extends Promise<V> { constructor(e: (ok: (v: V) => void, no: (r: unknown) => void) => void) { super(e); all.push(this); } }\nexport function f(): number { return 1; }',
      /may only read and write fields of this/u],
    ['catch on a call result', head + 'export async function f(): Promise<number> { return new T<number>(r => r(1)).catch(() => 0); }',
      /catch of an object of T, a class extending Promise, needs the object in a variable or field/u],
    ['overriding then', 'class W<V> extends Promise<V> { then(): never { throw 1; } }\nexport function f(): number { return 1; }',
      /W: overriding then of Promise is unsupported/u],
    ['made while the modules load', head + 'const t = new T<number>(r => r(1));\nexport async function f(): Promise<number> { return t; }',
      /made while the modules load is unsupported/u],
  ]);
});

// `X<undefined>` and `X<void>` hold no value, as `Promise<undefined>` and `Promise<void>` do; a
// `void` resolve can be called without an argument.
test('a Promise subclass instantiated with undefined or void matches Node.js', async t => {
  await compareAwaited(t, `
const log: string[] = [];
class X<T> extends Promise<T> {
  constructor(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: unknown) => void) => void) {
    super(executor);
    log.push('construct');
  }
}
export async function voids(): Promise<string> {
  const a = new X<undefined>(r => r(undefined));
  const b = new X<void>(r => r());
  const va = await a;
  await b;
  const c = a.then(() => 5);
  log.push(String(va) + ' ' + String(await c));
  return log.join(',');
}
`, ['voids']);
});

// The class is rewritten (src/promise-subclasses.mjs), but a conversion error in one of its own
// members points at the member's code, not at the class.
test('errors in a Promise subclass member point at the member', async t => {
  await rejects(t, [
    ['a member using eval', `// comment line

class Y<T> extends Promise<T> {
  label = 'y';
  extra(): string {
    return this.label + (eval('1') as string);
  }
}
export async function a(): Promise<string> { const y = new Y<number>(r => r(1)); return y.extra() + String(await y); }
`, /entry\.ts:6:26: unsupported call/u],
  ]);
});

// all and allSettled through the class make an object of the class holding an array; the
// constructor's resolving function then holds arrays, so the program shares them.
test('all and allSettled through a Promise subclass', async t => {
  await compareAwaited(t, `const log: string[] = [];
let made = 0;
class Task<T> extends Promise<T> {
  id = ++made;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('new' + this.id);
  }
  label(): string { return 'task' + this.id; }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
export async function f(): Promise<string> {
  const a = new Task<number>(r => r(1));
  const b = new Task<number>(r => setTimeout(() => r(2), 1));
  tick('t0');
  const all = Task.all([a, b]);
  tick('t1');
  log.push('all ' + (await all).join('+'));
  const v = Task.all([3, 4]);
  tick('t2');
  log.push('v ' + (await v).join('+'));
  const p = Task.all([Promise.resolve(5), new Promise<number>(res => res(6))]);
  tick('t3');
  log.push('p ' + (await p).join('+'));
  const bad = Task.reject<number>(new Error('bad'));
  const s = Task.allSettled([a, bad]);
  tick('t4');
  log.push('s ' + (await s).map(x => x.status).join('/'));
  try { await Task.all([a, bad]); } catch (e) { log.push('rej ' + (e as Error).message); }
  const empty: number[] = [];
  log.push('e ' + (await Task.all(empty)).length);
  const m = all.then(xs => xs.length);
  log.push('m ' + await m);
  return log.join(',');
}
`, ['f']);
});

test('withResolvers, try, instanceof Promise and species statics', async t => {
  await compareStrings(t, `const log: string[] = [];
let made = 0;
class Task<T> extends Promise<T> {
  id = ++made;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('new' + this.id);
  }
  label(): string { return 'task' + this.id; }
}
class Plain<T> extends Promise<T> {
  static get [Symbol.species]() { return Promise; }
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    log.push('plain');
  }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
const base = 10;
export async function f(): Promise<string> {
  const { promise, resolve } = Task.withResolvers<number>();
  tick('t0');
  setTimeout(() => resolve(3), 1);
  log.push('wr ' + await promise + ' ' + String(promise instanceof Promise) + ' ' + String(promise instanceof Task));
  const { promise: other, reject } = Task.withResolvers<string>();
  reject(new Error('no'));
  try { await other; } catch (e) { log.push('wr2 ' + (e as Error).message); }
  const next = promise.then(v => v * 2);
  log.push('next ' + await next);
  const tried = Task.try(() => base + 1);
  tick('t1');
  log.push('try ' + await tried);
  const tried2 = Task.try((a: number, b: string) => b + a, 4, 'x');
  log.push('try2 ' + await tried2);
  const failed = Task.try((): number => { throw new Error('thrown'); });
  try { await failed; } catch (e) { log.push('try3 ' + (e as Error).message); }
  const viaPromise = Task.try(() => Promise.resolve(8));
  tick('t2');
  log.push('try4 ' + await viaPromise);
  const p = Plain.resolve(5);
  tick('t3');
  log.push('plain ' + await p);
  const r = Plain.race([p, Plain.resolve(6)]);
  tick('t4');
  log.push('race ' + await r);
  const all = Plain.all([1, 2]);
  log.push('all ' + (await all).join('+'));
  const q = p.then(v => v + 1);
  log.push('q ' + await q + ' ' + String(p instanceof Promise));
  return log.join(',');
}
`, ['f'], {}, true, { target: 'ESNext' });
});

test('a class extending a Promise subclass', async t => {
  await compareAwaited(t, `const log: string[] = [];
let made = 0;
class Task<T> extends Promise<T> {
  id = ++made;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    log.push('task before');
    super(executor);
    log.push('task' + this.id);
  }
  label(): string { return 'task#' + this.id; }
  kind(): string { return 'task'; }
  doubled() { return this.then(v => String(v) + String(v)); }
}
class Retry<T> extends Task<T> {
  tries = 1;
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void) {
    super(executor);
    this.tries += 1;
    log.push('retry' + this.id + '/' + this.tries);
  }
  override kind(): string { return 'retry'; }
}
class Fixed extends Retry<number> {
  get twice(): number { return this.id * 2; }
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
export async function f(): Promise<string> {
  const r = new Retry<number>(res => res(2));
  tick('t0');
  const s = r.then(v => v + 1);
  tick('t1');
  log.push('s ' + await s + ' ' + r.kind() + ' ' + r.label() + ' ' + String(r instanceof Task) + ' ' + String(r instanceof Retry));
  log.push('d ' + await r.doubled());
  const fx = new Fixed(res => res(4));
  log.push('fx ' + await fx + ' ' + fx.kind() + ' ' + fx.twice + ' ' + String(fx instanceof Promise));
  const g = fx.then(v => 'v' + v);
  log.push('g ' + await g);
  const fin = r.finally(() => log.push('fin'));
  log.push('fin ' + await fin);
  const rr = Retry.resolve(9);
  log.push('rr ' + await rr);
  const rc = Retry.race([r, rr]);
  log.push('rc ' + await rc);
  return log.join(',');
}
`, ['f']);
});

// The resolving function a Promise subclass's constructor passes on stores arrays, so a program
// sharing arrays must gather Promise.all's results into a shared array; any program sharing
// them does.
test('static fields and methods of a class extending Promise read through a class extending it', async t => {
  await compareAwaited(t, `class Task<T> extends Promise<T> {
  static made = 0;
  static label = 'task';
  static describe(n: number): string { return 'n=' + n + Task.label; }
}
class Retry<T> extends Task<T> {}
export async function main(): Promise<string> {
  Task.made += 2;
  const r = new Retry<number>(resolve => resolve(4));
  const v = await r;
  const [a, b] = [Retry.made, Retry.label];
  return [a, b, Retry.describe(v), String(Retry.made + 1)].join(',');
}
`, ['main']);
});

test('Promise.all and allSettled of a kind the program shares match Node.js', async t => {
  await compareAwaited(t, `const keep: number[][] = [];
function hold(a: number[]): void { keep.push(a); }
export async function f(): Promise<string> {
  const xs = [1, 2];
  const ys = xs;
  ys.push(3);
  hold(xs);
  const p = Promise.all([Promise.resolve(1), new Promise<number>(r => setTimeout(() => r(2), 1))]);
  queueMicrotask(() => keep.push([0]));
  const all = await p;
  all.push(9);
  hold(all);
  const none = await Promise.all(([] as number[]).map(n => Promise.resolve(n)));
  none.push(4);
  return all.join(',') + ' ' + xs.join(',') + ' ' + none.join(',') + ' ' + keep.length;
}
`, ['f']);
});
