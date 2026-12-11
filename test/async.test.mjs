import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-async-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

async function bundle(root) {
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
}

// Builds main.rs (calling `lines`) with Clippy and runs it.
function runRust(root, run, lines) {
  write(root, 'main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn show(result: Result<Vec<u16>, generated::__tsr_error::Error>) -> String {',
    '    match result { Ok(v) => format!("ok {}", String::from_utf16_lossy(&v)), Err(e) => format!("err {e}") }',
    '}',
    'fn main() {',
    ...lines,
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  return run(executable, []);
}

function write(root, path, text) {
  writeFileSync(join(root, path), text);
}

// Each case is an exported async function resolving to a trace of what ran, in order. Node runs
// each to completion; the Rust wrapper runs the event loop until no job or timer is left.
async function compare(t, source, names) {
  const { root, run, compile } = workspace(t);
  write(root, 'entry.ts', source);
  await bundle(root);
  const js = require(join(root, 'bundle.cjs'));
  const expected = [];
  for (const name of names) {
    try {
      expected.push('ok ' + await js[name]());
    } catch (error) {
      expected.push('err ' + String(error));
    }
  }
  success(compile());
  const output = success(runRust(root, run, names.map(name => `    println!("{}", show(generated::${name}()));`)));
  assert.deepEqual(output.split(/\r?\n/u).map(line => line.trimEnd()), expected.map(line => line.trimEnd()));
}

function rejects(t, source, pattern) {
  const { root, compile } = workspace(t);
  write(root, 'entry.ts', source);
  const result = compile();
  assert.notEqual(result.status, 0, 'expected the compiler to reject the program');
  assert.match(result.stderr, pattern);
}

const LOG = `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}
async function delayed(log: Log, n: number): Promise<number> {
  log.put('start' + n);
  await 0;
  log.put('end' + n);
  if (n < 0) throw new Error('negative ' + n);
  return n * 2;
}
`;

test('await, then, queueMicrotask and setTimeout interleave as in Node', async t => {
  await compare(t, LOG + `
async function inner(log: Log): Promise<void> {
  log.put('a1');
  await 0;
  log.put('a2');
  await 0;
  log.put('a3');
}
export async function ordering(): Promise<string> {
  const log = new Log();
  log.put('start');
  setTimeout(() => log.put('timeout'), 0);
  queueMicrotask(() => log.put('micro'));
  Promise.resolve(1).then(v => { log.put('then' + v); });
  const p = inner(log);
  log.put('sync');
  await p;
  log.put('after');
  await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  log.put('end');
  return log.text;
}
export async function timers(): Promise<string> {
  const log = new Log();
  setTimeout(() => log.put('t10'), 10);
  setTimeout(() => log.put('t0'), 0);
  setTimeout(() => {
    log.put('t1');
    queueMicrotask(() => log.put('m-in-t1'));
  }, 1);
  setTimeout(() => log.put('t1b'), 1);
  await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
  return log.text;
}
`, ['ordering', 'timers']);
});

test('resolving functions passed as timer and microtask callbacks', async t => {
  await compare(t, LOG + `
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
export async function sleeping(): Promise<string> {
  const log = new Log();
  const late = sleep(80).then(() => log.put('late'));
  setTimeout(() => log.put('t5'), 5);
  const micro = new Promise<void>(resolve => { queueMicrotask(resolve); log.put('executor'); }).then(() => log.put('micro'));
  await sleep(10);
  log.put('slept');
  await new Promise(resolve => setTimeout(resolve, 1));
  log.put('unknown');
  await new Promise(resolve => { setTimeout(resolve); });
  await late;
  await micro;
  return log.text;
}
`, ['sleeping']);
  rejects(t, `export async function f(): Promise<number> {
  return new Promise<number>(resolve => setTimeout(resolve, 1));
}`, /needs a Promise<void>/u);
  rejects(t, `export async function f(): Promise<void> {
  return new Promise<void>((resolve, reject) => setTimeout(reject, 1));
}`, /rejects with undefined/u);
  rejects(t, `export async function f(): Promise<void> {
  return new Promise<void>(resolve => { const r = resolve; r(); });
}`, /can only be called, or passed as a timer/u);
});

test('adoption takes as many ticks as the specification says', async t => {
  await compare(t, LOG + `
async function value(): Promise<number> {
  return 7;
}
async function adopting(log: Log): Promise<number> {
  log.put('r');
  return value();
}
export async function adoption(): Promise<string> {
  const log = new Log();
  const p = adopting(log).then(v => { log.put('adopted' + v); });
  const q = value().then(v => { log.put('direct' + v); });
  const r = new Promise<number>(resolve => resolve(value())).then(v => { log.put('resolved' + v); });
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3'))
    .then(() => log.put('t4')).then(() => log.put('t5'));
  await p;
  await q;
  await r;
  return log.text;
}
export async function awaits(): Promise<string> {
  const log = new Log();
  Promise.resolve().then(() => log.put('t1')).then(() => log.put('t2')).then(() => log.put('t3'));
  const a = await value();
  log.put('v' + a);
  const b = await 5;
  log.put('plain' + b);
  const c = await Promise.resolve(value());
  log.put('wrapped' + c);
  return log.text;
}
`, ['adoption', 'awaits']);
});

test('Promise combinators settle as in Node, with failures', async t => {
  await compare(t, LOG + `
export async function allValues(): Promise<string> {
  const log = new Log();
  const values = await Promise.all([delayed(log, 1), delayed(log, 2), 3]);
  const mapped = await Promise.all([4, 5].map(n => delayed(log, n)));
  const asyncMapped = await Promise.all([6, 7].map(async n => {
    log.put('in' + n);
    const doubled = await delayed(log, n);
    return doubled + 1;
  }));
  return log.text + values.join(',') + ' ' + mapped.join(',') + ' ' + asyncMapped.join(',');
}
export async function allFailure(): Promise<string> {
  const log = new Log();
  try {
    await Promise.all([delayed(log, 1), delayed(log, -1), delayed(log, -2)]);
    return 'unreachable';
  } catch (e) {
    return log.text + 'caught ' + String(e);
  }
}
export async function tuple(): Promise<string> {
  const log = new Log();
  const [n, s] = await Promise.all([delayed(log, 1), Promise.resolve('text')]);
  return log.text + n + s;
}
export async function raceAny(): Promise<string> {
  const log = new Log();
  const r = await Promise.race([delayed(log, 3), delayed(log, 4)]);
  const a = await Promise.any([Promise.reject(new Error('x')), delayed(log, 5)]);
  let message = '';
  try {
    await Promise.any([Promise.reject(new Error('a')), Promise.reject(new TypeError('b'))]);
  } catch (e) {
    message = String(e);
  }
  return log.text + r + ' ' + a + ' ' + message;
}
export async function rejected(): Promise<string> {
  const log = new Log();
  await delayed(log, -3);
  return 'unreachable';
}
`, ['allValues', 'allFailure', 'tuple', 'raceAny', 'rejected']);
});

test('try, catch and finally across await; then, catch and finally callbacks', async t => {
  await compare(t, LOG + `
export async function tryFinally(): Promise<string> {
  const log = new Log();
  try {
    log.put('try');
    await delayed(log, -5);
    log.put('unreachable');
  } catch (e) {
    log.put('catch ' + (e as Error).message);
    await 0;
    log.put('after');
  } finally {
    log.put('finally');
  }
  return log.text;
}
async function early(log: Log): Promise<number> {
  try {
    await 0;
    return 1;
  } finally {
    log.put('cleanup');
    await 0;
    log.put('cleaned');
  }
}
export async function returnInTry(): Promise<string> {
  const log = new Log();
  const n = await early(log);
  return log.text + n;
}
export async function callbacks(): Promise<string> {
  const log = new Log();
  const a = await delayed(log, -1).catch(e => { log.put('caught ' + (e as Error).message); return 0; });
  const b = await delayed(log, 2).then(v => v + 1, () => -1);
  const c = await delayed(log, 3).finally(() => log.put('finally'));
  const d = await delayed(log, 4).then(v => delayed(log, v));
  const message = await delayed(log, -6).finally(() => log.put('finally2')).then(() => 'none', e => String(e));
  return log.text + [a, b, c, d].join(',') + ' ' + message;
}
`, ['tryFinally', 'returnInTry', 'callbacks']);
});

test('async methods and fire-and-forget calls', async t => {
  await compare(t, LOG + `
class Counter {
  count = 0;
  constructor(readonly log: Log) {}
  async bump(by: number): Promise<number> {
    this.log.put('bump' + by);
    await 0;
    this.count += by;
    return this.count;
  }
}
export async function methods(): Promise<string> {
  const log = new Log();
  const counter = new Counter(log);
  const a = counter.bump(1);
  const b = counter.bump(2);
  const x = await b;
  const y = await a;
  return log.text + x + ' ' + y + ' ' + counter.count;
}
async function step(log: Log, name: string): Promise<void> {
  log.put(name + '1');
  await 0;
  log.put(name + '2');
}
export async function fireAndForget(): Promise<string> {
  const log = new Log();
  void step(log, 'x');
  step(log, 'y');
  log.put('sync');
  [1, 2].forEach(async n => {
    await 0;
    log.put('each' + n);
  });
  await 0;
  await 0;
  return log.text;
}
class Cache {
  entries = new Map<string, Promise<number>>();
  constructor(readonly log: Log) {}
  get(key: string): Promise<number> {
    const hit = this.entries.get(key);
    if (hit) return hit;
    const made = delayed(this.log, key.length);
    this.entries.set(key, made);
    return made;
  }
}
export async function caching(): Promise<string> {
  const log = new Log();
  const cache = new Cache(log);
  const first = cache.get('ab');
  const a = await cache.get('ab');
  const b = await first;
  return log.text + a + b;
}
`, ['methods', 'fireAndForget', 'caching']);
});

test('an unhandled rejection ends the program as in Node', async t => {
  const { root, run, compile } = workspace(t);
  write(root, 'entry.ts', LOG + `
export async function unhandled(): Promise<string> {
  const log = new Log();
  delayed(log, -1);
  await 0;
  await 0;
  return 'done';
}
`);
  await bundle(root);
  write(root, 'node-main.cjs', "require('./bundle.cjs').unhandled().then(v => console.log(v));");
  const node = run(process.execPath, ['node-main.cjs']);
  assert.equal(node.status, 1);
  // Node.js prints the throw site, the stack and its version around the error's first line.
  assert.match(node.stderr, /\r?\n\r?\nError: negative -1\r?\n {4}at /u);
  success(compile());
  const rust = runRust(root, run, ['    println!("{}", show(generated::unhandled()));']);
  assert.equal(rust.status, 1);
  // Node.js ends the lines of a fatal error with CRLF on Windows.
  assert.equal(rust.stderr, 'Error: negative -1' + (process.platform === 'win32' ? '\r\n' : '\n'));
});

// Timers wait real time in Node's lists: by whole-millisecond delay (1.9 shares the list of 1,
// as do the delays coerced to 1, with Node's warnings), each list running all its due timers
// before the next list. The busy waits make every timer due at once, so Node's order is fixed.
test('timers keep Node lists, delay coercion and warnings', async t => {
  const { root, run, compile } = workspace(t);
  write(root, 'entry.ts', `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}
function spin(ms: number): number {
  const end = performance.now() + ms;
  let turns = 0;
  while (performance.now() < end) turns++;
  return turns;
}
export async function lists(): Promise<string> {
  const log = new Log();
  const started = performance.now();
  setTimeout(() => log.put('X100'), 100);
  spin(3);
  setTimeout(() => log.put('W99'), 99);
  setTimeout(() => log.put('Z100'), 100);
  setTimeout(() => log.put('Y1.9'), 1.9);
  setTimeout(() => log.put('V1'), 1);
  setTimeout(() => log.put('U0'), 0);
  setTimeout(() => log.put('big'), 2 ** 31);
  setTimeout(() => log.put('neg'), -5);
  setTimeout(() => log.put('nan'), NaN);
  setTimeout(() => log.put('neg2'), -1.5);
  setTimeout(() => log.put('huge'), 1e21);
  queueMicrotask(() => log.put('micro'));
  spin(150);
  await new Promise<void>(resolve => setTimeout(() => resolve(), 60));
  log.put(String(performance.now() - started >= 210));
  return log.text;
}
`);
  await bundle(root);
  write(root, 'node-main.cjs', "require('./bundle.cjs').lists().then(v => console.log('ok ' + v));");
  const node = run(process.execPath, ['node-main.cjs']);
  assert.equal(node.status, 0, node.stderr);
  assert.equal(node.stdout.trim(), 'ok micro Y1.9 V1 U0 big neg nan neg2 huge X100 Z100 W99 true');
  success(compile());
  const rust = runRust(root, run, ['    println!("{}", show(generated::lists()));']);
  assert.equal(rust.status, 0, rust.stderr);
  assert.equal(rust.stdout.trim(), node.stdout.trim());
  const warnings = text => text.split(/\r?\n/u).filter(line => line && !line.startsWith('(Use `node --trace-warnings'))
    .map(line => line.replace(/^\((?:node|main):\d+\) /u, '(pid) '));
  assert.deepEqual(warnings(rust.stderr), warnings(node.stderr));
  assert.equal(warnings(node.stderr).length, 8);
});

// --virtual-clock: timers do not wait, in the same order; performance.now and Date.now see the
// skipped time.
test('--virtual-clock runs timers without waiting', async t => {
  const { root, run } = workspace(t);
  write(root, 'entry.ts', `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}
export async function skip(): Promise<string> {
  const log = new Log();
  const start = performance.now();
  const date = Date.now();
  setTimeout(() => log.put('b'), 200000);
  setTimeout(() => log.put('a'), 100000.5);
  const ticker = setInterval(() => log.put('tick'), 60000);
  await new Promise<void>(resolve => setTimeout(() => resolve(), 250000));
  clearInterval(ticker);
  log.put(String(performance.now() - start >= 250000) + ' ' + String(Date.now() - date >= 250000));
  return log.text;
}
`);
  success(run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    '--virtual-clock', ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]));
  const started = Date.now();
  const rust = runRust(root, run, ['    println!("{}", show(generated::skip()));']);
  assert.equal(success(rust), 'ok tick a tick tick b tick true true');
  assert.ok(Date.now() - started < 60000);
});

// Async generators and for await, with the exact order of their jobs among other microtasks.
test('async generators and for await match Node', async t => {
  const source = readFileSync(new URL('./fixtures/async-generators.ts', import.meta.url), 'utf8');
  await compare(t, source, ['forAwaitGenerator', 'forAwaitBreak', 'forAwaitArrays', 'manualAsyncNext', 'awaitInside',
    'errorsPropagate', 'rejectedElement', 'syncIteratorOfPromises', 'sendAndReturn', 'returnBeforeStart', 'localAsyncGenerators', 'delegation', 'delegatedReturn', 'delegatedForAwait', 'throwInLoopBody', 'syncDelegation', 'syncDelegationThrow',
    'forAwaitReturningGenerator', 'handWrittenAsync', 'forAwaitStrings', 'forAwaitEntries']);
});

test('unsupported async forms fail closed', t => {
  rejects(t, `function feed(): AsyncIterableIterator<number> {
  let n = 0;
  return { next: async (): Promise<IteratorResult<number>> => ({ value: n++, done: n > 2 }), [Symbol.asyncIterator]() { return this; } };
}
export async function f(): Promise<number> { let t = 0; for await (const x of feed()) t += x; return t; }`, /async iterators written by hand are unsupported/u);
  rejects(t, `export async function f(): Promise<number> {
  const xs = [1];
  let total = 0;
  for await (const x of xs) { total += x; xs.push(x); }
  return total;
}`, /for await over an array keeps a copy of xs, which changes later/u);
  rejects(t, `export async function f(): Promise<number> {
  const response = await fetch('https://example.com');
  return response.status;
}`, /host platform layer/u);
  rejects(t, `export function f(): void { requestIdleCallback(() => {}); }`, /requestIdleCallback is unsupported/u);
  rejects(t, `export async function f(): Promise<number> {
  const results = await Promise.allSettled([Promise.resolve(1)]);
  return results.length;
}`, /allSettled is unsupported/u);
  rejects(t, `class Log { text = ''; }
export async function f(): Promise<string> {
  const log = new Log();
  let n = 0;
  setTimeout(() => { log.text += String(n); }, 0);
  n = 1;
  return log.text;
}`, /which changes/u);
  rejects(t, `interface Thenable { then(resolve: (value: number) => void): void }
declare const t: Thenable;
export async function f(): Promise<number> { return await t; }`, /thenable|unsupported/u);
});

// An async function owns a copy of a Uint8Array argument; assigning the parameter again
// (ole2's `aesCbcDecryptRaw` padding `data = padded`) rebinds that copy, and the caller's bytes
// stay as they were.
test('an async function assigns its Uint8Array parameter again', async t => {
  await compare(t, `
async function pad(data: Uint8Array): Promise<Uint8Array> {
  const blockSize = 4;
  if (data.length % blockSize !== 0) {
    const padded = new Uint8Array(Math.ceil(data.length / blockSize) * blockSize);
    padded.set(data);
    data = padded;
  }
  await 0;
  if (data.length === 0) return new Uint8Array(0);
  return data.slice(1);
}
export async function padding(): Promise<string> {
  const input = Uint8Array.of(1, 2, 3, 4, 5);
  const a = await pad(input);
  const b = await pad(Uint8Array.of(9, 8, 7, 6));
  const c = await pad(new Uint8Array(0));
  return a.join(',') + '|' + b.join(',') + '|' + c.length + '|' + input.join(',');
}`, ['padding']);
});

// A view of the assigned parameter, taken after its last assignment (aesCbcDecryptRaw's
// `data.subarray(data.length - blockSize)`), sees the bytes JavaScript's view would.
test('a view of a reassigned Uint8Array after its last assignment', async t => {
  await compare(t, `
async function lastBlock(data: Uint8Array): Promise<string> {
  if (data.length % 4 !== 0) {
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
    padded.set(data);
    data = padded;
  }
  await 0;
  const last = data.subarray(data.length - 4);
  return last.join(',');
}
export async function views(): Promise<string> {
  return (await lastBlock(Uint8Array.of(1, 2, 3, 4, 5))) + '|' + (await lastBlock(Uint8Array.of(9, 8, 7, 6)));
}`, ['views']);
  rejects(t, `export function f(): string {
  let data = Uint8Array.of(1, 2, 3);
  const out: string[] = [];
  for (let i = 0; i < 2; i++) {
    const last = data.subarray(1);
    out.push(last.join(','));
    data = Uint8Array.of(7, 8);
  }
  return out.join('|');
}`, /a view of a typed array that changes later/u);
});

// `return await f()` returns the awaited outcome as it is; Clippy (needless_question_mark)
// rejects rewrapping it as `Ok(wait(..).await?)`.
test('return await passes the awaited outcome through', async t => {
  await compare(t, LOG + `
async function word(n: number): Promise<string> { await 0; if (n < 0) throw new Error('negative'); return 'w' + n; }
async function maybe(n: number): Promise<string | undefined> { await 0; return n > 0 ? 'm' + n : undefined; }
export async function direct(): Promise<string> { return await word(1); }
export async function failing(): Promise<string> { return await word(-1); }
export async function widened(): Promise<string> { const m: string | undefined = await maybe(2); return m ?? 'none'; }
export async function caught(): Promise<string> { try { return await word(-2); } catch { return 'caught'; } }
`, ['direct', 'failing', 'widened', 'caught']);
});

// `await f()` of an async function: the promise is new and only this `await` reads it, so the
// local may change the value.
test('a value awaited from a new promise can change', async t => {
  await compare(t, `
async function fetchList(n: number): Promise<number[]> {
  await 0;
  return [n, n + 1];
}
export async function changed(): Promise<string> {
  const list = await fetchList(3);
  list.push(9);
  list[0] = 1;
  return list.join(',');
}`, ['changed']);
});

// A typed array that `then` callbacks write is shared with them (a handle); a `for (let ...)`
// variable each callback captures is that iteration's own binding.
test('then callbacks write a shared typed array and capture loop bindings', async t => {
  await compare(t, `
export async function filled(): Promise<string> {
  const out = new Uint8Array(6);
  const jobs: Promise<number>[] = [];
  for (let at = 0; at < out.length; at += 2) {
    const block = out.slice(at, at + 2);
    jobs.push(Promise.resolve(at).then((v) => {
      out.set([v + 1, block.length + at], at);
      return v;
    }));
  }
  const before = out.join();
  await Promise.all(jobs);
  return before + ' ' + out.join();
}`, ['filled']);
});

// An async function owns a copy of a Uint8Array argument; assigning the parameter again
// (ole2's `aesCbcDecryptRaw` padding `data = padded`) rebinds that copy, and the caller's bytes
// stay as they were.
test('an async function assigns its Uint8Array parameter again', async t => {
  await compare(t, `
async function pad(data: Uint8Array): Promise<Uint8Array> {
  const blockSize = 4;
  if (data.length % blockSize !== 0) {
    const padded = new Uint8Array(Math.ceil(data.length / blockSize) * blockSize);
    padded.set(data);
    data = padded;
  }
  await 0;
  if (data.length === 0) return new Uint8Array(0);
  return data.slice(1);
}
export async function padding(): Promise<string> {
  const input = Uint8Array.of(1, 2, 3, 4, 5);
  const a = await pad(input);
  const b = await pad(Uint8Array.of(9, 8, 7, 6));
  const c = await pad(new Uint8Array(0));
  return a.join(',') + '|' + b.join(',') + '|' + c.length + '|' + input.join(',');
}`, ['padding']);
});

// A view of the assigned parameter, taken after its last assignment (aesCbcDecryptRaw's
// `data.subarray(data.length - blockSize)`), sees the bytes JavaScript's view would.
test('a view of a reassigned Uint8Array after its last assignment', async t => {
  await compare(t, `
async function lastBlock(data: Uint8Array): Promise<string> {
  if (data.length % 4 !== 0) {
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
    padded.set(data);
    data = padded;
  }
  await 0;
  const last = data.subarray(data.length - 4);
  return last.join(',');
}
export async function views(): Promise<string> {
  return (await lastBlock(Uint8Array.of(1, 2, 3, 4, 5))) + '|' + (await lastBlock(Uint8Array.of(9, 8, 7, 6)));
}`, ['views']);
  rejects(t, `export function f(): string {
  let data = Uint8Array.of(1, 2, 3);
  const out: string[] = [];
  for (let i = 0; i < 2; i++) {
    const last = data.subarray(1);
    out.push(last.join(','));
    data = Uint8Array.of(7, 8);
  }
  return out.join('|');
}`, /a view of a typed array that changes later/u);
});
