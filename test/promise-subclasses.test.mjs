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

test('Promise subclasses fail at conversion where they would differ', async t => {
  const head = 'class T<V> extends Promise<V> {}\n';
  await rejects(t, [
    ['instanceof Promise', head + 'export async function f(): Promise<boolean> { const t = new T<number>(r => r(1)); return t instanceof Promise; }',
      /instanceof Promise of an object of a class extending Promise is unsupported/u],
    ['given where a Promise is expected', head + 'function f(p: Promise<number>): Promise<number> { return p; }\nexport async function g(): Promise<number> { return f(new T<number>(r => r(1))); }',
      /an object of T, a class extending Promise, cannot be given where a Promise is expected/u],
    ['then result held as a Promise', head + 'export async function f(): Promise<number> { const t = new T<number>(r => r(1)); const b: Promise<number> = t.then(v => v); return b; }',
      /cannot be given where a Promise is expected/u],
    ['other statics', head + 'export async function f(): Promise<number[]> { return T.all([new T<number>(r => r(1))]); }',
      /T.all is unsupported \(only T.resolve\(value\) and T.reject\(reason\) are\)/u],
    ['a subclass of the subclass', head + 'class U<V> extends T<V> {}\nexport function f(): number { return 1; }',
      /extending T, a class extending Promise, is unsupported/u],
    ['not generic', 'class N extends Promise<number> {}\nexport function f(): number { return 1; }',
      /N must be generic in its value/u],
    ['constructor not passing its executor', 'class W<V> extends Promise<V> { constructor() { super(r => r(undefined as V)); } }\nexport function f(): number { return 1; }',
      /must take its executor alone and pass it to super\(executor\)/u],
    ['constructor letting this escape', 'const all: unknown[] = [];\nclass W<V> extends Promise<V> { constructor(e: (ok: (v: V) => void, no: (r: unknown) => void) => void) { super(e); all.push(this); } }\nexport function f(): number { return 1; }',
      /may only read and write fields of this/u],
    ['catch on a call result', head + 'export async function f(): Promise<number> { return new T<number>(r => r(1)).catch(() => 0); }',
      /catch of an object of T, a class extending Promise, needs the object in a variable or field/u],
    ['overriding then', 'class W<V> extends Promise<V> { then(): never { throw 1; } }\nexport function f(): number { return 1; }',
      /W: overriding then of Promise is unsupported/u],
    ['finally in the class\'s own methods', 'class W<V> extends Promise<V> { done() { return this.finally(() => 0); } }\nexport function f(): number { return 1; }',
      /finally inside W's own methods is unsupported/u],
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
