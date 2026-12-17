import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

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
    ['instanceof Promise', head + 'export async function f(): Promise<boolean> { const t = new T<number>(r => r(1)); return t instanceof Promise; }',
      /instanceof Promise of an object of a class extending Promise is unsupported/u],
    ['given where a Promise is expected', head + 'function f(p: Promise<number>): Promise<number> { return p; }\nexport async function g(): Promise<number> { return f(new T<number>(r => r(1))); }',
      /an object of T, a class extending Promise, cannot be given where a Promise is expected/u],
    ['then result held as a Promise', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const b: Promise<number> = t.then(v => v); return b; }',
      /cannot be given where a Promise is expected/u],
    ['all through the class', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const all = T.all([t]); return (await all).length; }',
      /T.all is unsupported: its result is an object of T holding an array/u],
    ['other statics', head + 'export function f(): number { const r = T.race; return r.length; }',
      /T.race is unsupported \(only T.resolve\(value\), T.reject\(reason\) and T.any and race of an array are\)/u],
    ['race of objects and values', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const r = T.race([t, 2]); return await r; }',
      /T.race of an array mixing objects of T with other values is unsupported/u],
    ['race through a class whose species is Promise', 'class S<V> extends Promise<V> { static get [Symbol.species]() { return Promise; } }\nexport async function f(): Promise<number> { const r = S.race([1]); return await r; }',
      /S.race of a class whose species is Promise is unsupported/u],
    ['a subclass of the subclass', head + 'class U<V> extends T<V> {}\nexport function f(): number { return 1; }',
      /extending T, a class extending Promise, is unsupported/u],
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
