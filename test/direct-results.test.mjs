// Results that are a value or a promise of it, tested before they are used, and timer handles and
// async callbacks of an injectable set of functions.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('a value or a promise, told apart by a predicate, then awaited', t => compareAwaited(t, `
interface Opts { serialize: (c: { isCurrent: () => boolean }) => Uint8Array | null | Promise<Uint8Array | null>; write: (b: Uint8Array) => void | Promise<void> }
const isThenable = <T>(value: unknown): value is PromiseLike<T> =>
  typeof value === 'object' && value !== null && typeof (value as PromiseLike<T>).then === 'function';
async function save(o: Opts): Promise<string> {
  let bytes = o.serialize({ isCurrent: () => true });
  if (isThenable<Uint8Array | null>(bytes)) bytes = await bytes;
  if (bytes === null || bytes === undefined) return 'none';
  const ack = o.write(bytes);
  if (isThenable<void>(ack)) await ack;
  return 'saved' + bytes.length;
}
export async function main(): Promise<string> {
  const log: string[] = [];
  const mk = (s: Opts['serialize'], w: Opts['write']): Opts => ({ serialize: s, write: w });
  const list = [mk(() => new Uint8Array(3), () => { log.push('w'); }), mk(async () => new Uint8Array(4), async b => { log.push('aw' + b.length); await null; log.push('done'); }),
    mk(() => null, () => {}), mk(async () => null, () => {}), mk(() => Promise.resolve(new Uint8Array(1)), b => { b[0] = 3; return Promise.resolve(); }), ];
  const rs = await Promise.all(list.map((o, i) => save(o).then(r => { log.push('r' + i); return r; })));
  return rs.join() + '|' + log.join();
}
`, ['main']));
test('a value or a promise, each branch using what it has', t => compareAwaited(t, `
type M<T> = T | Promise<T>;
const thenable = (v: unknown): v is PromiseLike<unknown> => !!v && typeof v === 'object' && 'then' in v;
async function use(f: () => M<number>, log: string[]): Promise<string> {
  const r = f();
  if (r instanceof Promise) return r.then(n => { log.push('then'); return 'p' + n; });
  log.push('sync' + (r + 1));
  return 'v' + r;
}
function run(cb: (n: number) => void | Promise<void>, log: string[]): void {
  const done = cb(2);
  if (thenable(done)) { log.push('wait'); done.then(() => { log.push('after'); }, () => { log.push('failed'); }); } else log.push('sync');
}
async function list(f: () => M<string[]>): Promise<number> {
  const got = f();
  return got instanceof Promise ? got.then(g => g.length) : got.length;
}
export async function main(): Promise<string> {
  const log: string[] = [];
  const a = await use(() => 3, log);
  const b = await use(async () => 4, log);
  const c = await use(() => Promise.resolve(5), log);
  let flip = false;
  const either = (): M<number> => { flip = !flip; return flip ? 6 : Promise.resolve(7); };
  const d = await use(either, log), e = await use(either, log);
  run(() => {}, log); run(async () => { log.push('in'); }, log); run(n => { log.push('n' + n); return Promise.reject(new Error('x')); }, log);
  run(n => n > 1 ? undefined : Promise.resolve(), log);
  await null; await null;
  const l = await list(() => ['a', 'b']), m = await list(async () => ['a']);
  return [a, b, c, d, e, l, m].join() + '|' + log.join();
}
`, ['main']));
test('timer handles kept as unknown', t => compareAwaited(t, `
interface Timers { set(f: () => void, ms: number): unknown; clear(h: unknown): void }
const real: Timers = { set: (f, ms) => globalThis.setTimeout(f, ms), clear: h => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>) };
const fake: Timers = { set: f => { f(); return 7; }, clear: () => {} };
const soon: Timers = { set: f => setImmediate(f), clear: h => { clearImmediate(h as ReturnType<typeof setImmediate>); clearTimeout(h as ReturnType<typeof setTimeout>); } };
export async function main(): Promise<string> {
  const log: string[] = [];
  const h = real.set(() => { log.push('a'); }, 5);
  const h2 = real.set(() => { log.push('b'); }, 5);
  let t: unknown = null;
  t = h;
  log.push(typeof h, String(t === h), String(h === h2), String(h !== null), h ? 'y' : 'n', typeof fake.set(() => {}, 1));
  real.clear(h2); real.clear(null); real.clear(undefined); real.clear(3); real.clear('x'); real.clear({});
  fake.clear(h);
  const i = soon.set(() => { log.push('i'); }, 0), j = soon.set(() => { log.push('j'); }, 0);
  soon.clear(j); soon.clear(null); real.clear(i);
  log.push(typeof i, String(i === j));
  const loop: unknown = setInterval(() => { log.push('l'); clearInterval(loop as ReturnType<typeof setInterval>); }, 1);
  (h as ReturnType<typeof setTimeout>).unref();
  await new Promise<void>(r => setTimeout(r, 30));
  return log.join();
}
`, ['main']));
test('an unknown field narrowed to an Error, null and undefined kept apart', t => compareStrings(t, `
interface St { status: string; lastError?: unknown }
interface Out { status: string; error?: string }
function f(state: St): Out {
  const out: Out = { status: state.status };
  if (state.status === 'failed' && state.lastError !== undefined) {
    out.error = state.lastError instanceof Error ? state.lastError.message : String(state.lastError);
  }
  return out;
}
function g(state: St): string {
  if (!(state.lastError instanceof Error)) return 'none';
  if (state.lastError instanceof TypeError) return 'type ' + state.lastError.name;
  const cause = state.lastError.cause;
  return state.lastError.name + '|' + String(state.lastError) + '|' + (state.lastError.stack ?? '').split('\\n')[0] + '|' + (cause instanceof Error ? cause.message : typeof cause);
}
function rethrow(state: St): never { throw state.lastError; }
export function main(): string {
  const states: St[] = [{ status: 'failed', lastError: new Error('boom', { cause: new RangeError('r') }) }, { status: 'failed', lastError: 4 }, { status: 'failed' }, { status: 'ok', lastError: 'x' },
    { status: 'failed', lastError: new TypeError('t') }, { status: 'failed', lastError: null }, { status: 'failed', lastError: { message: 'fake' } }];
  const thrown = states.map(s => { try { rethrow(s); } catch (e) { return e === s.lastError; } });
  return states.map(f).map(o => o.status + ':' + o.error).join() + states.map(g).join() + thrown.join();
}
`, ['main']));
test('null given to an optional unknown field', t => compareStrings(t, `
interface St { lastError?: unknown }
function a(s: St): string { return String(s.lastError); }
function b(s: St): string { return s.lastError !== undefined ? String(s.lastError) : 'none'; }
function c(s: St): string { return s.lastError instanceof Error ? 'e' : String(s.lastError); }
function d(s: St): string { return s.lastError !== undefined ? s.lastError instanceof Error ? 'e' : String(s.lastError) : 'none'; }
export function main(): string {
  const states: St[] = [{ lastError: null }, {}, { lastError: 5 }];
  return states.map(a).join() + '|' + states.map(b).join() + '|' + states.map(c).join() + '|' + states.map(d).join();
}
`, ['main']));
test('a catch callback using the options of its function', t => compareAwaited(t, `
interface Sched { flush(): Promise<void>; readonly dirty: boolean }
interface Opts { onError?: (error: unknown) => void }
const log: string[] = [];
function hook(s: Sched, options: Opts): () => void {
  return () => { if (!s.dirty) return; s.flush().catch((error: unknown) => options.onError?.(error)); };
}
export async function main(): Promise<string> {
  let n = 0;
  const s: Sched = { get dirty() { return n < 3; }, flush: async () => { n++; if (n === 2) throw new Error('boom'); log.push('ok' + n); } };
  const f = hook(s, { onError: e => { log.push(e instanceof Error ? e.message : 'x'); } });
  f(); f(); f(); f();
  await new Promise<void>(r => setTimeout(r, 5));
  const v = await s.flush().catch((e: unknown) => undefined);
  log.push(String(v));
  return log.join();
}
`, ['main']));
test('a getter seen through a smaller object type runs at each read', t => compareStrings(t, `
interface Task { stop: () => void; readonly dirty: boolean }
interface Part { readonly dirty: boolean }
class Work implements Task { #n = 0; stop = (): void => { this.#n = 0; }; run(): void { this.#n++; } get dirty(): boolean { return this.#n > 0; } }
function widen(t: Task): () => string { const read = part(t); return () => read() + String(t.dirty); }
function part(p: Part): () => string { return () => String(p.dirty); }
export function main(): string {
  const work = new Work(), plain: Task = { stop: () => {}, dirty: true };
  const a = widen(work), b = widen(plain);
  const before = a(); work.run();
  const after = a(); work.stop();
  return [before, after, a(), b()].join();
}
`, ['main']));
test('an async callback goes on with the bytes it was given', t => compareAwaited(t, `
interface Sink { write: (bytes: Uint8Array) => void | Promise<void> }
export async function main(): Promise<string> {
  const log: string[] = [];
  const sink: Sink = { write: async bytes => { log.push('a' + bytes[0]); await null; log.push('b' + bytes[0]); } };
  const data = new Uint8Array([1, 2]);
  const done = sink.write(data);
  data[0] = 9;
  await done;
  return log.join();
}
`, ['main']));
test('a result that is not a promise in every branch stays refused', t => rejects(t, [
  ['typeof of the result', 'export async function f(g: () => number | Promise<number>): Promise<string> { const r = g(); return typeof r; }',
    /a call whose result is a value or a promise of it must be awaited directly/],
  ['a typed handle given to an unknown parameter', 'export function f(): string { const h: unknown = setTimeout(() => {}, 1); const t = setTimeout(() => {}, 1); const k = (x: unknown): string => String(x === h); return k(t); }',
    /a timer handle given to code that does not know its type is unsupported/],
]));
