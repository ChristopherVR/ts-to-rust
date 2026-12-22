import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareAwaited } from './support/compare.mjs';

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
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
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

test('class and promise unions keep identity and suspend once per await', async t => {
  await compare(t, `
    class Item { constructor(public n: number) {} }
    class Counter {
      calls = 0;
      read(x: Item | Promise<Item>): Item | Promise<Item> { this.calls++; return x; }
    }
    async function read(x: Item | Promise<Item>): Promise<string> {
      const counter = new Counter();
      const direct = counter.read(x) instanceof Item;
      const p = Promise.resolve(counter.read(x));
      const same = p === x;
      const item = await counter.read(x);
      item.n++;
      const again = await p;
      return String(direct) + String(same) + counter.calls + ":" + again.n;
    }
    export async function trace(): Promise<string> {
      const a = await read(new Item(1));
      const b = await read(Promise.resolve(new Item(2)));
      return a + "/" + b;
    }
    class Events { text = ""; }
    async function observe(x: Item | Promise<Item>, events: Events): Promise<void> {
      try {
        const item = await x;
        events.text += item.n;
      } catch (e) { events.text += String(e); }
    }
    export async function order(): Promise<string> {
      const events = new Events();
      const rejected: Promise<Item> = Promise.reject("failed");
      const a = observe(new Item(3), events);
      queueMicrotask(() => { events.text += "tick"; });
      const b = observe(Promise.resolve(new Item(4)), events);
      const c = observe(rejected, events);
      events.text += "sync";
      await a;
      await b;
      await c;
      return events.text;
    }
  `, ['trace', 'order']);
});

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

test('thenable assimilation queues a fresh job per use and honors the first settlement', async t => {
  await compare(t, LOG + `
async function returning(log: Log): Promise<number> {
  try {
    return { then(resolve: (n: number) => void) { log.put('returned'); resolve(4); } };
  } finally {
    queueMicrotask(() => log.put('cleanup'));
  }
}
export async function assimilation(): Promise<string> {
  const log = new Log();
  const item = { then(resolve: (n: number) => void, reject: (s: string) => void) {
    log.put('called');
    resolve(3);
    reject('late');
    throw new Error('ignored');
  } };
  const p = Promise.resolve(item).then(n => log.put('resolved' + n));
  queueMicrotask(() => log.put('tick'));
  log.put('sync');
  const a = await item;
  log.put('await' + a);
  await p;
  const b = returning(log).then(n => log.put('end' + n));
  queueMicrotask(() => queueMicrotask(() => log.put('nested')));
  await b;
  const pair = await Promise.all([item, { then: (ok: (n: number) => void) => queueMicrotask(() => ok(5)) }]);
  return log.text + pair.join(',');
}
export async function failures(): Promise<string> {
  const log = new Log();
  try {
    await { then(ok: (n: number) => void) { throw new Error('first'); } };
  } catch (err) { log.put(String(err)); }
  try {
    await Promise.resolve({ then(ok: (n: number) => void, bad: (s: string) => void) { bad('reason'); ok(3); } });
  } catch (err) { log.put(String(err)); }
  const record = await Promise.resolve({ then: 42 });
  return log.text + record.then;
}
`, ['assimilation', 'failures']);
});

test('field assignment values preserve evaluation order across calls, throws and await', async t => {
  await compare(t, `
class State {
  n = 3;
  trace = '';
  done = false;
  receiver(): State { this.trace += 'L'; return this; }
  change(): number { this.trace += 'R'; this.n = 100; return 7; }
  fail(): number { this.trace += 'X'; throw new Error('failed'); }
}
function show(n: number): string { return String(n); }
export async function assignments(): Promise<string> {
  const state = new State();
  const first = show(state.receiver().n += state.change());
  const second = show(state.receiver().n *= await Promise.resolve(2));
  try { show(state.receiver().n = state.fail()); } catch { state.trace += 'C'; }
  const text = String(state.trace += '!');
  const done = String(state.done = true);
  return first + '/' + second + '/' + state.n + '/' + text + state.trace + done + state.done;
}
`, ['assignments']);
});

test('stateful thenable literals initialize once and share the receiver across jobs', async t => {
  await compare(t, LOG + `
function mark(log: Log, n: number): number { log.put('init' + n); return n; }
export async function literal(): Promise<string> {
  const log = new Log();
  const item = {
    n: mark(log, 1),
    then(ok: (value: number) => void, bad: (why: string) => void) {
      log.put('read' + this.n);
      if (this.n < 0) bad('negative');
      ok(this.n += this.step);
    },
    step: mark(log, 2)
  };
  const pending = Promise.resolve(item);
  item.n = 10;
  queueMicrotask(() => log.put('micro'));
  const a = await pending;
  const b = await item;
  const both = await Promise.all([item, item]);
  item.n = -3;
  const error = await Promise.resolve(item).then(n => String(n), err => String(err));
  const direct = await { n: mark(log, 5), then(ok: (v: number) => void) { ok(this.n); } };
  return log.text + [a, b, item.n, direct].join(',') + both.join('/') + error;
}
`, ['literal']);
});

test('stateful thenable spreads snapshot once and computed keys run in source order', async t => {
  await compare(t, LOG + `
type State = { n: number; step: number };
function state(log: Log, base: State): State { log.put('spread'); return base; }
function key(log: Log): 'step' { log.put('key'); return 'step'; }
function update(log: Log, base: State): number { log.put('value'); base.n = 100; return 3; }
function method(log: Log): 'then' { log.put('method'); return 'then'; }
export async function copied(): Promise<string> {
  const log = new Log();
  const base = { n: 4, step: 1 };
  const item = {
    ...state(log, base),
    [key(log)]: update(log, base),
    [method(log)](ok: (value: number) => void) { ok(this.n += this.step); }
  };
  const pending = Promise.resolve(item);
  item.step = 5;
  const a = await pending;
  const b = await item;
  return log.text + [a, b, base.n, item.n].join('/');
}
export async function more(): Promise<string> {
  const base = { n: 1, step: 2 };
  const item = { ...base, ...{ step: 4 }, ['then'](ok: (n: number) => void) { ok(this.n + this.step); } };
  base.n = 7;
  return String(await item);
}
function stop(log: Log): 'step' { log.put('stop'); throw new TypeError('key'); }
export async function failedKey(): Promise<string> {
  const log = new Log();
  const base = { n: 4, step: 1 };
  try {
    await {
      ...state(log, base),
      [stop(log)]: update(log, base),
      [method(log)](ok: (value: number) => void) { ok(this.n); }
    };
  } catch (e) { return log.text + String(e) + '/' + base.n; }
  return 'unexpected';
}
`, ['copied', 'more', 'failedKey']);
});

test('thenable inline spreads copy methods onto the destination in evaluation order', async t => {
  await compare(t, LOG + `
function mark(log: Log, n: number): number { log.put('mark' + n); return n; }
function key(log: Log): 'then' { log.put('key'); return 'then'; }
export async function trace(): Promise<string> {
  const log = new Log();
  const item = {
    before: mark(log, 1),
    ...({
      n: mark(log, 2),
      step() { return ++this.n; },
      [key(log)](ok: (value: number) => void) { ok(this.step()); }
    }),
    n: mark(log, 3)
  };
  const pending = Promise.resolve(item);
  item.n = 9;
  const first = await pending;
  const second = await item;
  const other = {
    ...{ ...{ value: mark(log, 4), read() { return this.value; } } },
    value: mark(log, 5),
    then(ok: (n: number) => void) { ok(this.read()); }
  };
  const third = await other;
  const data = { then: mark(log, 6), n: mark(log, 7) };
  const replaced = { ...data, then(ok: (value: number) => void) { ok(this.n); } };
  const fourth = await replaced;
  const fifth = await { ...{ then(ok: (value: number) => void) { ok(8); } } };
  return log.text + [first, second, third, item.n, fourth, fifth].join(',');
}
`, ['trace']);
});

test('named thenable spreads snapshot fields but bind methods to each destination', async t => {
  await compare(t, LOG + `
function mark(log: Log, n: number): number { log.put('mark' + n); return n; }
export async function trace(): Promise<string> {
  const log = new Log();
  const step = 2;
  const source = {
    n: mark(log, 1),
    read() { return this.n += step; },
    then(ok: (n: number) => void) { log.put('then' + this.n); ok(this.read()); }
  };
  const first = { ...source };
  source.n = 5;
  const second = { ...source, tail: mark(log, 3) };
  const pending = Promise.resolve(second);
  second.n = 10;
  const result = await pending;
  const a = await first;
  const b = await source;
  const c = await second;
  const override = { ...source, then(ok: (n: number) => void) { ok(this.n * 2); } };
  const d = await override;
  return log.text + [result, a, b, c, d, source.n, first.n, second.n].join(',');
}
export async function helpers(): Promise<string> {
  const log = new Log();
  const offset = 3;
  const helpers = {
    value: mark(log, 4),
    offset,
    read() { return this.value + this.offset; }
  };
  const item = {
    ...helpers,
    value: mark(log, 8),
    then(ok: (n: number) => void) { ok(this.read()); }
  };
  helpers.value = 12;
  const a = await item;
  const fn = { value: 7, then: function(ok: (n: number) => void) { ok(this.value); } };
  const b = await { ...fn, value: 9 };
  const onlyMethod = { then(ok: (n: number) => void) { ok(offset); } };
  const c = await { ...onlyMethod };
  return log.text + a + '/' + helpers.read() + '/' + b + '/' + c;
}
`, ['trace', 'helpers']);
  rejects(t, `export async function invalid(): Promise<number> {
    const source = { then(ok: (v: number) => void) { ok(1); } };
    source.then = ok => ok(2);
    return await { ...source };
  }`, /assigning to a method is unsupported/u);
});

test('thenable spread getters run once on the source in property order and stop on a throw', async t => {
  await compare(t, LOG + `
function mark(log: Log, n: number): number { log.put('mark' + n); return n; }
export async function named(): Promise<string> {
  const log = new Log();
  const source = {
    n: mark(log, 1),
    set first(value: number) { log.put('set'); this.n = value; },
    get first(): number { log.put('first'); return ++this.n; },
    get second(): number { log.put('second'); return ++this.n; },
    then(ok: (n: number) => void) { ok(this.n + this.first + this.second); }
  };
  const item = { start: mark(log, 2), ...source, end: mark(log, 3) };
  source.first = 7;
  const other = { ...source };
  item.first = 10;
  const a = await item;
  const b = await other;
  return log.text + [a, b, source.n, item.n, other.n].join(',');
}
export async function inline(): Promise<string> {
  const log = new Log();
  const item = {
    ...{
      get count(): number { log.put('get'); return ++this.n; },
      n: mark(log, 4)
    },
    tail: mark(log, 5),
    then(ok: (n: number) => void) { ok(this.count + this.n); }
  };
  return log.text + await item;
}
export async function failure(): Promise<string> {
  const log = new Log();
  const source = {
    get first(): number { log.put('first'); throw new Error('stop'); },
    get later(): number { return mark(log, 2); }
  };
  try {
    const item = { ...source, last: mark(log, 3), then(ok: (n: number) => void) { ok(this.first); } };
    await item;
  } catch (e) { log.put(String(e)); }
  return log.text;
}
export async function callable(): Promise<string> {
  const log = new Log();
  const source = {
    n: 1,
    get then(): (ok: (value: number) => void) => void {
      log.put('getter' + this.n);
      return ok => { log.put('job' + this.n); ok(++this.n); };
    }
  };
  const item = { ...source, tail: mark(log, 2) };
  source.n = 8;
  const a = await item;
  const b = await item;
  const other = {
    ...{ get then() {
      log.put('inline');
      return (ok: (n: number) => void) => ok(11);
    } }
  };
  const c = await other;
  const fallback = { then(ok: (n: number) => void) { ok(14); } };
  const d = await { ...source, ...fallback };
  const e = await { ...fallback, ...source };
  return log.text + [a,b,c,d,e,source.n,item.n].join(',');
}
export async function repeated(): Promise<string> {
  const source = {
    n: 1,
    get then() {
      const saved = this.n;
      return (ok: (value: number) => void) => ok(saved);
    }
  };
  const copy = { ...source };
  source.n = 2;
  const values = await Promise.all([copy, copy, source]);
  return values.join(',');
}
`, ['named', 'inline', 'failure', 'callable', 'repeated']);
});

test('computed accessor keys run once and setter-only spreads copy writable undefined', async t => {
  await compare(t, LOG + `
function key(log: Log): 'amount' { log.put('amount key'); return 'amount'; }
function sink(log: Log): 'sink' { log.put('sink key'); return 'sink'; }
function method(log: Log): 'then' { log.put('then key'); return 'then'; }
function init(log: Log): number { log.put('init'); return 2; }
function stop(log: Log): 'amount' { log.put('stop'); throw new Error('key'); }
export async function computed(): Promise<string> {
  const log = new Log();
  const source = {
    get [key(log)](): number { log.put('read'); return ++this.n; },
    set [sink(log)](v: number) { log.put('setter'); },
    n: init(log)
  };
  const first = {
    ...source,
    amount: init(log),
    then(ok: (value: number) => void) { ok(this.n); }
  };
  const second = { ...source, then(ok: (value: number) => void) { ok(this.n); } };
  const a = await first;
  const b = await second;
  return log.text + [a,b,source.n].join(',');
}
export async function named(): Promise<string> {
  const log = new Log();
  const source = {
    get ['amount'](): number { log.put('get amount'); return ++this.n; },
    n: init(log),
    set ['amount'](v: number) { log.put('set amount'); this.n = v; },
    set ['sink'](v: number) { log.put('set sink'); this.n = v; },
    [method(log)](ok: (value: string) => void) { ok(String(this.sink) + '/' + this.amount); }
  };
  const a = { ...source };
  source.sink = 8;
  const b = { ...source };
  b.sink = undefined;
  const first = await a;
  const second = await b;
  return log.text + first + '/' + second + '/' + source.n;
}
export async function inline(): Promise<string> {
  const log = new Log();
  const item = {
    ...{
      set ['sink'](v: number) { log.put('setter'); },
      get ['amount'](): number { log.put('read'); return this.n; },
      n: init(log)
    },
    then(ok: (value: string) => void) { ok(String(this.sink) + '/' + this.amount); }
  };
  const a = await item;
  item.sink = undefined;
  const b = await item;
  return log.text + a + '/' + b;
}
export async function failure(): Promise<string> {
  const log = new Log();
  try {
    const item = {
      ...{
        get [stop(log)](): number { log.put('getter'); return 1; },
        n: init(log)
      },
      then(ok: (n: number) => void) { ok(this.n); }
    };
    await item;
  } catch (e) { log.put(String(e)); }
  return log.text;
}
export async function writeOnly(): Promise<string> {
  const log = new Log();
  const source = { set sink(v: number) { log.put('write' + v); } };
  const item = { ...source, then(ok: (s: string) => void) { ok(String(this.sink)); } };
  source.sink = 3;
  const value = await item;
  return log.text + '/' + value;
}
`, ['named', 'inline', 'computed', 'failure', 'writeOnly']);
  rejects(t, `export async function invalid(key: string): Promise<number> {
    const source = { get [key](): number { return 1; }, n: 2 };
    const item = { ...source, then(ok: (v: number) => void) { ok(this.n); } };
    return await item;
  }`, /a spread accessor key must resolve to one supported identifier/u);
});

test('optional spreads on thenables distinguish absence from an explicit undefined', async t => {
  await compare(t, `
interface Patch { n?: number | undefined }
async function read(patch: Patch): Promise<string> {
  const item = { n: 5, ...patch, then(ok:(v:string)=>void) { ok(String(this.n)); } };
  return await item;
}
export async function main(): Promise<string> {
  return [await read({}), await read({n: undefined}), await read({n:8})].join('/');
}
`, ['main']);
});

test('stateful thenable function properties keep captured values and delayed receiver reads', async t => {
  await compare(t, LOG + `
export async function delayedLiteral(): Promise<string> {
  const log = new Log();
  const seed = 3;
  const item = {
    seed,
    read() { return this.seed * 2; },
    then: function(ok: (value: number) => void) {
      queueMicrotask(() => ok(this.read()));
    }
  };
  const pending = Promise.resolve(item);
  queueMicrotask(() => { item.seed = 9; });
  const a = await pending;
  const b = await {
    value: mark(log),
    then: (ok: (n: number) => void) => ok(seed)
  };
  const c = await {
    n: 7,
    async then(ok: (n: number) => void) { await 0; ok(this.n); }
  };
  return log.text + [a,b,c].join(',');
}
function mark(log: Log): number { log.put('init'); return 4; }
`, ['delayedLiteral']);
});

test('class thenables preserve Error subclass rejection identity across assimilation', async t => {
  await compare(t, `
class Failure extends Error {
  count = 0;
  constructor(label: string) { super(label); this.name = 'Failure'; }
}
class Task {
  constructor(readonly failure: Failure) {}
  then(ok: (n: number) => void, reject: (reason: Failure) => void): void {
    reject(this.failure);
    ok(0);
  }
}
export async function trace(): Promise<string> {
  const failure = new Failure('broken');
  const task = new Task(failure);
  try { await task; } catch (e) {
    if (e instanceof Failure) e.count++;
  }
  const message = await Promise.resolve(task).then(n => String(n), e => String(e));
  try { await Promise.all([task, task]); } catch (e) {
    if (e instanceof Failure) e.count++;
  }
  const results = await Promise.allSettled([task, task]);
  for (const item of results) {
    if (item.status === 'rejected' && item.reason instanceof Failure) item.reason.count++;
  }
  return String(message) + '/' + failure.count;
}
`, ['trace']);
});

test('allSettled narrows built-in and custom errors and compares original instances', async t => {
  await compare(t, `
class Failure extends Error {
  count = 0;
  constructor(label: string) { super(label); this.name = 'Failure'; }
  bump(): number { return ++this.count; }
}
class Child extends Failure {}
export async function trace(): Promise<string> {
  const failure = new Child('broken');
  const other = new Failure('broken');
  const entries = await Promise.allSettled([Promise.reject<number>(failure), Promise.reject<number>(failure),
    Promise.reject<number>(other), Promise.reject<number>(new TypeError('type')), Promise.reject<number>('primitive'), 7]);
  let log = '';
  for (const item of entries) {
    if (item.status !== 'rejected') continue;
    if (item.reason instanceof Child) log += 'child';
    if (item.reason instanceof Failure) {
      log += item.reason.message + item.reason.bump();
      log += String(item.reason === failure) + String(other !== item.reason);
    } else if (item.reason instanceof TypeError) log += item.reason.name;
    else log += String(item.reason);
  }
  const a = entries[0]!;
  const b = entries[1]!;
  const c = entries[2]!;
  if (a.status === 'rejected' && b.status === 'rejected' && c.status === 'rejected') {
    log += String(a.reason === b.reason) + String(a.reason === c.reason);
    try { await Promise.reject(a.reason); } catch (e) {
      if (e instanceof Child) log += String(e === failure) + e.count;
    }
  }
  return log + '/' + failure.count + '/' + other.count;
}
`, ['trace']);
});

test('allSettled compares mixed rejection reasons by primitive value or object identity', async t => {
  await compare(t, `
class Failure extends Error {
  hits = 0;
  constructor() { super('same'); this.name = 'Failure'; }
}
export async function trace(): Promise<string> {
  const first = new Failure();
  const second = new Failure();
  const payload = { code: 3 };
  const repeated = Promise.reject<number>(new RangeError('same'));
  const results = await Promise.allSettled([
    Promise.reject<number>(first), Promise.reject<number>(second), Promise.reject<number>(first),
    Promise.reject<number>('Failure: same'), Promise.reject<number>(0), Promise.reject<number>(-0),
    Promise.reject<number>('0'), Promise.reject<number>(false), Promise.reject<number>(null),
    Promise.reject<number>(undefined), Promise.reject<number>(NaN), Promise.reject<number>(0n),
    repeated, repeated, Promise.reject<number>(new RangeError('same')),
    Promise.reject<number>(payload), Promise.reject<number>(payload), Promise.reject<number>({ code: 3 }), 42
  ]);
  let log = '';
  for (const a of results) {
    if (a.status !== 'rejected') continue;
    if (a.reason === first) log += 'first';
    if (second === a.reason) log += 'second';
    if (a.reason instanceof Failure) a.reason.hits++;
    if (a.reason instanceof Error) log += a.reason.message;
    log += typeof a.reason + ':' + String(a.reason) + ':';
    for (const b of results) {
      if (b.status !== 'rejected') continue;
      log += a.reason === b.reason ? '1' : '0';
    }
    log += '/';
  }
  return log + first.hits + '/' + second.hits;
}
`, ['trace']);
});

test('structural thenable interfaces preserve method receivers and job order', async t => {
  await compare(t, LOG + `
interface Task { then(ok: (n: number) => void, bad: (s: string) => void): void }
class Counter {
  constructor(public value: number, readonly log: Log) {}
  then(ok: (n: number) => void, bad: (s: string) => void): void {
    this.log.put('read' + this.value);
    if (this.value < 0) bad('negative');
    ok(++this.value);
  }
}
async function read(task: Task): Promise<number> { return await task; }
async function adopt(task: Task): Promise<number> { return task; }
export async function run(): Promise<string> {
  const log = new Log();
  const counter = new Counter(1, log);
  const pending = read(counter);
  counter.value = 10;
  log.put('sync');
  queueMicrotask(() => log.put('tick'));
  const a = await pending;
  const b = await adopt({ then(ok, bad) { log.put('literal'); ok(4); bad('late'); } });
  const tasks: Task[] = [counter, new Counter(8, log)];
  const values = await Promise.all(tasks);
  const c = await read(new Counter(-1, log)).then(n => String(n), err => String(err));
  return log.text + a + '/' + b + '/' + values.join(',') + '/' + c;
}
`, ['run']);
});

test('structural thenable locals pass through calls, aliases, and delayed callbacks', async t => {
  await compare(t, LOG + `
interface Task { then(ok: (n: number) => void): void }
async function read(task: Task): Promise<number> { return Promise.resolve(task); }
export async function run(): Promise<string> {
  const log = new Log();
  const first: Task = { then(ok) { log.put('first'); queueMicrotask(() => ok(1)); } };
  const second = { then(ok: (n: number) => void) { log.put('second'); ok(2); } };
  const alias = first;
  const a = read(alias);
  const b = read(second);
  const c = await first;
  return [await a, await b, c].join(',') + log.text;
}
`, ['run']);
});

test('thenable interfaces defer getters and field selection across suspension', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
interface Task { then: Handler }
class Dynamic {
  constructor(public log: Log, public n: number) {}
  get then(): Handler {
    this.log.put('get' + this.n);
    if (this.n < 0) throw new Error('lookup');
    const saved = this.n;
    return ok => { this.log.put('run' + this.n); ok(saved); };
  }
}
class Mutable { then: Handler = ok => ok(1); }
class Method { then(ok: (n: number) => void): void { ok(5); } }
async function read(t: Task): Promise<number> { await 0; return t; }
function direct(t: Task, log: Log): void { t.then(n => log.put('direct' + n)); }
export async function run(): Promise<string> {
  const log = new Log();
  const source = new Dynamic(log, 1);
  const field = new Mutable();
  const a = read(source);
  const b = read(field);
  source.n = 3;
  field.then = ok => ok(7);
  log.put('sync');
  queueMicrotask(() => { source.n = 9; field.then = ok => ok(8); });
  const values = await Promise.all([a, b, read({ then: ok => ok(4) }), read(new Method())]);
  direct(source, log);
  try { await read(new Dynamic(log, -1)); } catch (e) { log.put(String(e)); }
  return log.text + values.join(',');
}
`, ['run']);
});

test('generic thenable interfaces accept async methods with fewer parameters', async t => {
  await compare(t, LOG + `
interface Task<T> { then(ok: (value: T) => void, bad: (e: string) => void): void }
class Delayed {
  constructor(readonly log: Log, public value: number) {}
  async then(ok: (value: number) => void): Promise<void> {
    this.log.put('before');
    await 0;
    this.log.put('after');
    ok(this.value);
  }
}
async function read(input: Task<number>): Promise<number> { return input; }
export async function run(): Promise<string> {
  const log = new Log();
  const item = new Delayed(log, 7);
  const result = read(item);
  queueMicrotask(() => { item.value = 9; log.put('tick'); });
  const value = await result;
  return log.text + value;
}
`, ['run']);
});

test('nested thenable resolution defers getter lookup until the first accepted value', async t => {
  await compare(t, LOG + `
class Leaf {
  constructor(readonly log: Log, readonly value: number) {}
  get then(): (ok: (n: number) => void) => void {
    this.log.put('get' + this.value);
    if (this.value < 0) throw new Error('nested');
    return ok => { this.log.put('leaf' + this.value); ok(this.value); };
  }
}
class Middle {
  constructor(readonly log: Log, readonly n: number) {}
  then(ok: (value: Leaf) => void): void {
    this.log.put('middle');
    ok(new Leaf(this.log, this.n));
    ok(new Leaf(this.log, 999));
    this.log.put('after');
  }
}
interface Outer { then(ok: (value: Middle) => void): void }
async function take(input: Outer): Promise<number> { return input; }
export async function run(): Promise<string> {
  const log = new Log();
  const task: Outer = { then(ok) { log.put('outer'); ok(new Middle(log, 5)); } };
  const pending = take(task);
  queueMicrotask(() => log.put('tick'));
  log.put('result' + await pending);
  try { await new Middle(log, -1); } catch (e) { log.put(String(e)); }
  const inputs = [new Middle(log, 3), new Middle(log, 4)];
  const results = await Promise.all(inputs);
  return log.text + results.join('/');
}
`, ['run']);
});

test('optional then getters switch between receiver fulfillment and a queued call', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void, bad: (reason: string) => void) => void;
class Source {
  constructor(readonly log: Log, public mode: number) {}
  get then(): Handler | undefined {
    const mode = this.mode;
    this.log.put('get' + mode);
    if (mode < 0) throw new Error('lookup');
    if (mode === 0) return undefined;
    return (ok, bad) => {
      this.log.put('call' + mode + '/' + this.mode);
      if (mode === 2) bad('rejected');
      ok(mode);
    };
  }
}
export async function switching(): Promise<string> {
  const log = new Log();
  const item = new Source(log, 1);
  const first = Promise.resolve<Source | number>(item);
  item.mode = 0;
  const second = Promise.resolve<Source | number>(item);
  item.mode = 2;
  const third = Promise.resolve<Source | number>(item);
  item.mode = -1;
  const fourth = Promise.resolve<Source | number>(item);
  log.put('sync');
  first.then(x => { if (typeof x === 'number') log.put('first ' + x); });
  second.then(x => { if (typeof x !== 'number') log.put(x === item ? 'same' : 'other'); });
  third.then(() => log.put('unexpected'), e => log.put(String(e)));
  fourth.then(() => log.put('unexpected'), e => log.put(String(e)));
  queueMicrotask(() => log.put('tick'));
  await 0;
  await 0;
  return log.text;
}
export async function deferredLookup(): Promise<string> {
  const log = new Log();
  const plain = new Source(log, 0);
  const callable = new Source(log, 3);
  const failed = new Source(log, -1);
  const result = new Promise<Source | number>(resolve => {
    resolve(plain);
    resolve(failed);
  });
  const both = Promise.all<Source | number>([plain, callable]);
  log.put('after');
  queueMicrotask(() => log.put('tick'));
  result.then(x => { if (typeof x !== 'number') log.put(x === plain ? 'same' : 'wrong'); });
  for (const x of await both) {
    if (typeof x === 'number') log.put('number ' + x);
    else log.put(x === plain ? 'original' : 'other');
  }
  return log.text;
}
class Nullable {
  constructor(readonly log: Log, public active: boolean) {}
  get then(): Handler | null {
    this.log.put('read');
    if (!this.active) return null;
    return (ok, bad) => { this.log.put('call'); ok(8); };
  }
}
export async function nullable(): Promise<string> {
  const log = new Log();
  const x = new Nullable(log, false);
  const a = Promise.resolve<Nullable | number>(x);
  x.active = true;
  const b = Promise.resolve<Nullable | number>(x);
  a.then(y => { if (typeof y !== 'number') log.put(y === x ? 'same' : 'other'); });
  b.then(y => { if (typeof y === 'number') log.put('value' + y); });
  await 0;
  await 0;
  return log.text;
}
`, ['switching', 'deferredLookup', 'nullable']);
});

test('mixed then getters evaluate plain branches once and preserve receiver identity and job order', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
class Mixed {
  constructor(readonly log: Log, public mode: number) {}
  plain(): number {
    this.log.put('plain' + this.mode);
    if (this.mode < 0) throw new Error('plain failed');
    return this.mode;
  }
  get then(): Handler | number | string | boolean {
    const n = this.mode;
    this.log.put('get' + n);
    if (n === 2) return 'ignored';
    if (n === 3) return false;
    return n === 1 ? ok => { this.log.put('call' + n + '/' + this.mode); ok(10); } : this.plain();
  }
}
function read(item: Mixed, log: Log): void {
  const result: Promise<Mixed | number> = Promise.resolve(item);
  result.then(x => {
    if (typeof x === 'number') log.put('value' + x);
    else log.put(x === item ? 'same' : 'other');
  }, e => log.put(String(e)));
}
export async function trace(): Promise<string> {
  const log = new Log();
  const item = new Mixed(log, 0);
  log.put(typeof item.then === 'function' ? 'function' : 'plain');
  Promise.resolve(item).then(() => log.put('plain complete'));
  read(item, log);
  item.mode = 1;
  log.put(typeof (item.then) !== 'function' ? 'plain' : 'function');
  Promise.resolve(item).then(() => log.put('call complete'));
  read(item, log);
  queueMicrotask(() => log.put('middle'));
  item.mode = 2;
  read(item, log);
  const text = item.then;
  item.mode = 3;
  read(item, log);
  const flag = item.then;
  item.mode = -1;
  read(item, log);
  log.put('sync');
  await 0;
  log.put('tick');
  if (typeof text === 'string') log.put(text.toUpperCase());
  if (typeof flag === 'boolean') log.put(String(flag));
  await 0;
  return log.text;
}
class Alternatives {
  constructor(readonly log: Log, public mode: number) {}
  get then(): Handler | symbol | bigint | null | undefined {
    this.log.put('read' + this.mode);
    if (this.mode === 0) return undefined;
    if (this.mode === 1) return null;
    if (this.mode === 2) return 0n;
    if (this.mode === 3) return Symbol('plain');
    return ok => { this.log.put('invoke'); ok(7); };
  }
}
function resolve(item: Alternatives): Promise<Alternatives | number> {
  return Promise.resolve(item);
}
export async function alternatives(): Promise<string> {
  const log = new Log();
  const item = new Alternatives(log, 0);
  for (let i = 0; i <= 4; i++) {
    item.mode = i;
    const stored = item.then;
    log.put(typeof stored);
    if (typeof stored === 'bigint') log.put(String(stored + 3n));
    if (typeof stored === 'symbol') log.put(String(stored));
    if (typeof stored === 'function') stored(n => log.put('saved' + n));
    resolve(item).then(x => {
      if (typeof x === 'number') log.put('number ' + x);
      else log.put(x === item ? 'same' : 'different');
    });
  }
  queueMicrotask(() => log.put('tick'));
  await 0;
  await 0;
  return log.text;
}
`, ['trace', 'alternatives']);
});

test('mixed then getters evaluate object alternatives without assimilating those objects', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
class Alternative {
  constructor(readonly log: Log, mode: number) {
    log.put('construct' + mode);
    if (mode < 0) throw new Error('constructor');
  }
  get then(): Handler {
    this.log.put('unexpected lookup');
    return ok => ok(99);
  }
}
class Source {
  constructor(readonly log: Log, public mode: number) {}
  get then(): Handler | Alternative {
    const n = this.mode;
    this.log.put('get' + n);
    if (n !== 1) return new Alternative(this.log, n);
    return ok => { this.log.put('call' + n + '/' + this.mode); ok(12); };
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number>(item).then(x => {
    if (typeof x === 'number') log.put('value' + x);
    else log.put(x === item ? 'same' : 'other');
  }, e => log.put('failure ' + String(e)));
}
export async function trace(): Promise<string> {
  const log = new Log();
  const item = new Source(log, 0);
  observe(item, log);
  item.mode = 1;
  observe(item, log);
  queueMicrotask(() => log.put('tick'));
  item.mode = -1;
  observe(item, log);
  item.mode = 2;
  observe(item, log);
  log.put('sync');
  await 0;
  log.put('after');
  await 0;
  return log.text;
}
export async function reads(): Promise<string> {
  const log = new Log();
  const item = new Source(log, 0);
  log.put(typeof item.then);
  if (typeof item.then === 'object') log.put('plain');
  item.mode = 1;
  log.put(typeof item.then);
  if ('function' === typeof item.then) log.put('callable');
  item.mode = -1;
  try { log.put(typeof item.then); }
  catch (e) { log.put('caught ' + String(e)); }
  return log.text;
}
class Container {
  constructor(readonly log: Log, public mode: number) {}
  field(n: number): number {
    this.log.put('field' + n);
    if (this.mode < 0) throw new Error('init');
    return n;
  }
  get then(): Handler | { a: number; b: number } | number[] {
    if (this.mode === 1) return ok => ok(5);
    if (this.mode === 2) return [this.field(3), this.field(4)];
    return { a: this.field(1), b: this.field(2) };
  }
}
export async function containers(): Promise<string> {
  const log = new Log();
  const item = new Container(log, 0);
  for (let i = -1; i <= 2; i++) {
    item.mode = i;
    Promise.resolve<Container | number>(item).then(x => {
      if (typeof x === 'number') log.put('number ' + x);
      else log.put(x === item ? 'same' : 'different');
    }, e => log.put(String(e)));
  }
  log.put('sync');
  await 0;
  await 0;
  return log.text;
}
`, ['trace', 'reads', 'containers']);
});

test('mixed then getters preserve stored values, closure identity and side effects across jobs', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
class Stamp { constructor(public n: number) {} }
class Slot { constructor(public saved: Handler | number | Stamp) {} }
class Source {
  constructor(readonly log: Log, public mode: number, readonly stamp: Stamp) {}
  get then(): Handler | number | Stamp {
    const n = this.mode;
    this.log.put('read' + n);
    if (n < 0) throw new Error('lookup');
    if (n === 0) return this.stamp;
    if (n === 4) return 4;
    return ok => { this.log.put('run' + n + '/' + this.mode); ok(n); };
  }
}
export async function values(): Promise<string> {
  const log = new Log();
  const stamp = new Stamp(20);
  const item = new Source(log, 0, stamp);
  const first = item.then;
  item.mode = 1;
  const fn = item.then;
  const slot = new Slot(fn);
  const alias = slot.saved;
  const other = item.then;
  item.mode = 4;
  const number = item.then;
  if (item.then === 4) log.put('four');
  log.put(String(fn === alias) + '/' + String(fn === other));
  if (typeof first === 'object') log.put(first === stamp ? 'same' : 'copy');
  stamp.n = 30;
  item.mode = 2;
  Promise.resolve<Source | number>(item).then(x => { if (typeof x === 'number') log.put('settle' + x); });
  item.mode = -1;
  try { log.put(typeof item.then); }
  catch (e) { log.put(String(e)); }
  await 0;
  if (typeof alias === 'function') alias(n => log.put('saved' + n));
  slot.saved = first;
  const stored = slot.saved;
  if (typeof stored === 'object') log.put(stored === stamp ? 'held' : 'copy');
  if (typeof first === 'object') log.put('stamp' + first.n);
  if (typeof number === 'number') log.put('number' + (number + 1));
  await 0;
  return log.text;
}
`, ['values']);
});

test('mixed then getters preserve exact bigints and symbol identity across promise jobs', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
type Choice = Handler | bigint | symbol;
class Slot { constructor(public saved: Choice) {} }
class Source {
  constructor(readonly log: Log, readonly id: symbol, public mode: number) {}
  get then(): Choice {
    const mode = this.mode;
    this.log.put('read' + mode);
    if (mode < 0) throw new Error('lookup');
    if (mode === 0) return 0n;
    if (mode === 1) return 90071992547409931234567890123456789n;
    if (mode === 2) return this.id;
    if (mode === 3) return Symbol('key');
    return ok => { this.log.put('call' + mode + '/' + this.mode); ok(mode); };
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number>(item).then(x => {
    if (typeof x === 'number') log.put('value' + x);
    else log.put(x === item ? 'same' : 'other');
  }, e => log.put('reject ' + String(e)));
}
export async function trace(): Promise<string> {
  const log = new Log();
  const id: symbol = Symbol('key');
  const item = new Source(log, id, 0);
  if (item.then) log.put('unexpected');
  item.mode = 1;
  const slot = new Slot(item.then);
  const large = slot.saved;
  log.put(String(large === 90071992547409931234567890123456789n));
  observe(item, log);
  item.mode = 2;
  slot.saved = item.then;
  const saved = slot.saved;
  log.put(String(saved === id));
  observe(item, log);
  item.mode = 3;
  const other = item.then;
  log.put(String(other === saved) + '/' + String(other === item.then));
  item.mode = 4;
  const handler = item.then;
  observe(item, log);
  queueMicrotask(() => log.put('tick'));
  item.mode = -1;
  observe(item, log);
  try { slot.saved = item.then; }
  catch (e) { log.put('caught ' + String(e)); }
  await 0;
  log.put(typeof large + '/' + typeof saved + '/' + typeof handler);
  if (typeof large === 'bigint') log.put(String(large + 2n));
  if (typeof saved === 'symbol') log.put(String(saved === id));
  log.put(String(slot.saved === id));
  if (typeof handler === 'function') handler(n => log.put('saved' + n));
  await 0;
  return log.text;
}
class SymbolSource {
  constructor(readonly id: symbol) {}
  get then(): Handler | symbol { return this.id; }
}
class BigSource {
  get then(): Handler | bigint { return -17n; }
}
export async function single(): Promise<string> {
  const id: symbol = Symbol.for('shared');
  const item = new SymbolSource(id);
  const x = item.then;
  const n = new BigSource().then;
  await 0;
  return String(x === Symbol.for('shared')) + '/' + String(n === -17n);
}
`, ['trace', 'single']);
});

test('mixed then getters keep aliases to stored records and arrays across jobs', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
interface State { count: number }
class RecordSource {
  constructor(readonly log: Log, public mode: number, readonly state: State) {}
  get then(): Handler | State {
    const n = this.mode;
    this.log.put('read' + n);
    if (n === 0) return this.state;
    if (n === 2) return { count: 3 };
    if (n < 0) throw new Error('record');
    return ok => { this.log.put('run' + this.state.count); ok(n); };
  }
}
class RecordSlot { constructor(public saved: Handler | State) {} }
export async function records(): Promise<string> {
  const log = new Log();
  const original: State = { count: 10 };
  const item = new RecordSource(log, 0, original);
  const slot = new RecordSlot(item.then);
  const first = slot.saved;
  if (typeof first !== 'function') first.count += 2;
  log.put('original' + original.count);
  log.put(first === item.then ? 'same' : 'other');
  Promise.resolve<RecordSource | number>(item).then(x => log.put(x === item ? 'receiver' : 'other'));
  item.mode = 1;
  const callable = item.then;
  Promise.resolve<RecordSource | number>(item).then(x => {
    if (typeof x === 'number') log.put('result' + x);
  });
  original.count += 4;
  item.mode = 2;
  const fresh = item.then;
  log.put(fresh === item.then ? 'same' : 'different');
  if (typeof fresh !== 'function') log.put('fresh' + fresh.count);
  item.mode = -1;
  try { slot.saved = item.then; } catch (e) { log.put(String(e)); }
  queueMicrotask(() => log.put('tick'));
  await 0;
  const last = slot.saved;
  if (typeof last !== 'function') {
    log.put(last === original ? 'same' : 'other');
    log.put('count' + last.count);
  }
  if (typeof callable === 'function') callable(n => log.put('saved' + n));
  await 0;
  return log.text;
}
class ArraySource {
  constructor(readonly log: Log, public mode: number, readonly items: number[]) {}
  get then(): Handler | number[] {
    const n = this.mode;
    this.log.put('read' + n);
    if (n === 0) return this.items;
    if (n === 2) return [3, 4];
    if (n < 0) throw new Error('array');
    return ok => { this.log.put('run' + this.items.length); ok(n); };
  }
}
class ArraySlot { constructor(public saved: Handler | number[]) {} }
export async function arrays(): Promise<string> {
  const log = new Log();
  const original: number[] = [5];
  const item = new ArraySource(log, 0, original);
  const slot = new ArraySlot(item.then);
  const first = slot.saved;
  if (Array.isArray(first)) first.push(6);
  log.put('original' + original.join(','));
  log.put(first === item.then ? 'same' : 'other');
  Promise.resolve<ArraySource | number>(item).then(x => log.put(x === item ? 'receiver' : 'other'));
  item.mode = 1;
  Promise.resolve<ArraySource | number>(item).then(x => {
    if (typeof x === 'number') log.put('result' + x);
  });
  original.push(7);
  item.mode = 2;
  const fresh = item.then;
  log.put(fresh === item.then ? 'same' : 'different');
  queueMicrotask(() => log.put('tick'));
  await 0;
  const last = slot.saved;
  if (typeof last !== 'function') {
    log.put(last === original ? 'same' : 'other');
    log.put('last' + last.join(','));
  }
  if (Array.isArray(fresh)) log.put('fresh' + fresh.join(','));
  await 0;
  return log.text;
}
`, ['records', 'arrays']);
});

test('mixed then getters preserve distinct object alternatives across reads and jobs', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
interface State { count: number }
class Anchor {
  constructor(public weight: number) {}
}
class Box {
  constructor(public size: number) {}
}
type Choice = Handler | State | number[] | Box | Anchor | string;
class Slot {
  constructor(public value: Anchor | Box | number[] | State | Handler | string) {}
}
class Source {
  mode = 0;
  constructor(readonly log: Log, readonly state: State, readonly list: number[], readonly box: Box) {}
  get then(): Choice {
    const mode = this.mode;
    this.log.put('get' + mode);
    if (mode === 0) return this.state;
    if (mode === 1) return this.list;
    if (mode === 2) return this.box;
    if (mode === 3) return ok => {
      this.log.put('run');
      ok(this.state.count + this.list.length + this.box.size);
    };
    if (mode === 4) return 'plain';
    if (mode === 5) return { count: 10 };
    if (mode === 6) return [4, 5];
    if (mode === 7) return new Anchor(20);
    throw new Error('lookup');
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number>(item).then(x => {
    if (typeof x === 'number') log.put('number' + x);
    else log.put(x === item ? 'receiver' : 'other');
  }, e => log.put('reject ' + String(e)));
}
function change(value: Choice, log: Log): void {
  if (typeof value === 'function') value(n => log.put('saved' + n));
  else if (typeof value === 'string') log.put(value);
  else if (Array.isArray(value)) value.push(6);
  else if (value instanceof Box) value.size += 4;
  else if (value instanceof Anchor) value.weight += 5;
  else value.count += 2;
}
export async function run(): Promise<string> {
  const log = new Log();
  const state: State = { count: 1 };
  const list: number[] = [3];
  const box = new Box(2);
  const item = new Source(log, state, list, box);
  const original = item.then;
  const slot = new Slot(original);
  change(slot.value, log);
  observe(item, log);
  item.mode = 1;
  slot.value = item.then;
  const array = slot.value;
  change(array, log);
  observe(item, log);
  item.mode = 2;
  slot.value = item.then;
  change(slot.value, log);
  observe(item, log);
  item.mode = 3;
  const callable = item.then;
  observe(item, log);
  item.mode = 4;
  change(item.then, log);
  item.mode = -1;
  try { slot.value = item.then; } catch (e) { log.put(String(e)); }
  observe(item, log);
  queueMicrotask(() => log.put('tick'));
  state.count += 10;
  list.push(8);
  box.size += 20;
  await 0;
  log.put(original === state ? 'record' : 'other');
  log.put(array === list ? 'list' : 'other');
  log.put(slot.value === box ? 'box' : 'other');
  log.put('changed' + state.count + ':' + list.join(',') + ':' + box.size);
  change(callable, log);
  item.mode = 5;
  log.put(item.then === item.then ? 'same' : 'fresh');
  item.mode = 6;
  log.put(Array.isArray(item.then) ? 'array' : 'other');
  item.mode = 7;
  slot.value = item.then;
  const anchor = slot.value;
  change(anchor, log);
  if (anchor instanceof Anchor) log.put('anchor' + anchor.weight);
  await 0;
  return log.text;
}
class Trouble extends Error {}
type Input = Handler | Anchor | Trouble;
async function* inner(e: Trouble): AsyncGenerator<number, string, Input> {
  const sent = yield 1;
  return sent === e ? 'same' : 'other';
}
async function* outer(e: Trouble): AsyncGenerator<number, string, Input> {
  return yield* inner(e);
}
export async function reason(): Promise<string> {
  const e = new Trouble('saved');
  const it = outer(e);
  await it.next();
  const last = await it.return(Promise.reject(e));
  return last.done ? last.value : 'yield';
}
`, ['run', 'reason']);
});

test('mixed then getters retain mutable Date, RegExp and Buffer identities across jobs', async t => {
  await compare(t, LOG + `
import { Buffer } from 'node:buffer';
type Handler = (ok: (value: number) => void) => void;
type Choice = Handler | Date | RegExp | Buffer | number[];
class Slot { constructor(public value: Choice) {} }
class Source {
  mode = 0;
  constructor(readonly log: Log, readonly date: Date, readonly pattern: RegExp, readonly data: Buffer) {}
  get then(): Choice {
    const n = this.mode;
    this.log.put('get' + n);
    if (n === 0) return this.date;
    if (n === 1) return this.pattern;
    if (n === 2) return this.data;
    if (n === 3) return ok => {
      this.log.put('run');
      ok(this.date.getTime() + this.pattern.lastIndex + this.data.readUInt8(0));
    };
    if (n === 4) return new Date(12);
    if (n === 5) return [4];
    throw new Error('lookup');
  }
}
function change(value: Choice): void {
  if (value instanceof Date) value.setTime(123);
  else if (value instanceof RegExp) value.lastIndex = 2;
  else if (value instanceof Uint8Array) value.writeUInt8(7, 0);
  else if (Array.isArray(value)) value.push(3);
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number>(item).then(x => {
    if (typeof x === 'number') log.put('number' + x);
    else log.put(x === item ? 'same' : 'other');
  }, e => log.put('reject ' + String(e)));
}
export async function run(): Promise<string> {
  const log = new Log();
  const date = new Date(12);
  const pattern = /a/g;
  const data = Buffer.from('a');
  const item = new Source(log, date, pattern, data);
  const slot = new Slot(item.then);
  const time = slot.value;
  observe(item, log);
  item.mode = 1;
  slot.value = item.then;
  const regex = slot.value;
  observe(item, log);
  item.mode = 2;
  slot.value = item.then;
  observe(item, log);
  item.mode = 3;
  observe(item, log);
  change(time);
  change(regex);
  change(slot.value);
  item.mode = 4;
  log.put(item.then === item.then ? 'same' : 'fresh');
  log.put(item.then instanceof Date ? 'date' : 'other');
  item.mode = 5;
  const list = item.then;
  change(list);
  item.mode = -1;
  try { slot.value = item.then; } catch (e) { log.put(String(e)); }
  observe(item, log);
  queueMicrotask(() => log.put('tick'));
  await 0;
  log.put(time === date ? 'date' : 'other');
  log.put(regex === pattern ? 'regex' : 'other');
  log.put(slot.value === data ? 'data' : 'other');
  if (Array.isArray(list)) log.put(list.join(','));
  log.put('time' + date.getTime() + '/index' + pattern.lastIndex + '/byte' + data.readUInt8(0));
  await 0;
  return log.text;
}
`, ['run']);
});

test('mixed then getters retain mutable collections and typed arrays', async t => {
  await compare(t, LOG + `
type Table = Record<string, number>;
type Choice = ((ok: (value: number) => void) => void) | Map<string, number> | Set<number> | Uint8Array | Table;
class Source {
  mode = 0;
  constructor(readonly map: Map<string, number>, readonly set: Set<number>, readonly bytes: Uint8Array,
    readonly table: Table) {}
  get then(): Choice {
    if (this.mode === 0) return this.map;
    if (this.mode === 1) return this.set;
    if (this.mode === 2) return this.bytes;
    if (this.mode === 3) return this.table;
    return ok => ok(this.map.get('a')! + this.set.size + this.bytes[0]! + this.table['x']!);
  }
}
function change(value: Choice): void {
  if (value instanceof Map) value.set('a', 7);
  else if (value instanceof Set) value.add(9);
  else if (value instanceof Uint8Array) value[0] = 8;
  else if (typeof value !== 'function') value['x'] = 10;
}
export async function run(): Promise<string> {
  const log = new Log();
  const map = new Map<string, number>();
  const set = new Set<number>();
  const bytes = new Uint8Array([1]);
  const table: Table = {};
  const item = new Source(map, set, bytes, table);
  const first = item.then;
  item.mode = 1;
  const second = item.then;
  item.mode = 2;
  const third = item.then;
  item.mode = 3;
  const fourth = item.then;
  Promise.resolve<Source | number>(item).then(x => log.put(x === item ? 'same' : 'other'));
  item.mode = 4;
  Promise.resolve<Source | number>(item).then(x => {
    if (typeof x === 'number') log.put('result' + x);
  });
  change(first);
  change(second);
  change(third);
  change(fourth);
  queueMicrotask(() => log.put('tick'));
  await 0;
  log.put(first === map ? 'map' : 'other');
  log.put(second === set ? 'set' : 'other');
  log.put(third === bytes ? 'bytes' : 'other');
  log.put(fourth === table ? 'table' : 'other');
  log.put('values' + map.get('a') + ':' + set.has(9) + ':' + bytes[0] + ':' + table['x']);
  await 0;
  return log.text;
}
`, ['run']);
});

test('mixed then getters call the selected handler with distinct fulfillment types and arities', async t => {
  await compare(t, LOG + `
type Numeric = (ok: (value: number) => void) => void;
type Textual = (ok: (value: string) => void, bad: (reason: string) => void) => void;
type Flag = (ok: (value: boolean) => void, bad: (reason: number) => void) => void;
type Choice = Numeric | Textual | Flag | number;
class Slot { constructor(public value: Choice) {} }
class Source {
  mode = 0;
  constructor(readonly log: Log) {}
  get then(): Choice {
    const mode = this.mode;
    this.log.put('get' + mode);
    if (mode < 0) throw new Error('lookup');
    if (mode === 0) return 0;
    if (mode === 1) return (ok: (n: number) => void) => {
      this.log.put('one' + this.mode);
      ok(this.mode + 10);
    };
    if (mode >= 5) return (ok: (b: boolean) => void, bad: (code: number) => void) => {
      this.log.put('flag' + mode);
      if (mode === 5) bad(404);
      ok(true);
    };
    return (ok: (s: string) => void, bad: (reason: string) => void) => {
      this.log.put('two' + mode + '/' + this.mode);
      if (mode === 3) bad('rejected');
      if (mode === 4) throw new Error('invoked');
      ok('value' + this.mode);
    };
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number | string | boolean>(item).then(x => {
    if (typeof x === 'number') log.put('number' + x);
    else if (typeof x === 'string') log.put('string' + x);
    else if (typeof x === 'boolean') log.put('boolean' + x);
    else log.put(x === item ? 'same' : 'other');
  }, e => log.put('error ' + String(e)));
}
function call(choice: Choice, log: Log): void {
  if (typeof choice === 'function') {
    choice((v: number | string | boolean) => log.put('saved' + v),
      (s: number | string) => log.put('bad' + s));
  }
}
export async function run(): Promise<string> {
  const log = new Log();
  const item = new Source(log);
  observe(item, log);
  item.mode = 1;
  const first = item.then;
  const slot = new Slot(first);
  log.put(slot.value === first ? 'alias' : 'copy');
  log.put(slot.value === item.then ? 'same' : 'fresh');
  observe(item, log);
  item.mode = 2;
  slot.value = item.then;
  observe(item, log);
  item.mode = 3;
  observe(item, log);
  item.mode = 4;
  observe(item, log);
  item.mode = 5;
  const failure = item.then;
  observe(item, log);
  item.mode = 6;
  observe(item, log);
  Promise.resolve(item).then(() => log.put('discarded'));
  item.mode = -1;
  observe(item, log);
  try { slot.value = item.then; } catch (e) { log.put(String(e)); }
  item.mode = 7;
  queueMicrotask(() => log.put('tick'));
  await 0;
  item.mode = 8;
  call(first, log);
  call(slot.value, log);
  call(failure, log);
  await 0;
  return log.text;
}
`, ['run']);
});

test('stored then handlers widen callbacks once while preserving identity and job order', async t => {
  await compare(t, LOG + `
type Numeric = (ok: (n: number) => void) => void;
type Textual = (ok: (s: string) => void, bad: (n: number) => void) => void;
type Choice = Numeric | Textual | number;
class Source {
  mode = 0;
  constructor(public log: Log, public numeric: Numeric, public textual: Textual) {}
  get then(): Choice {
    this.log.put('get' + this.mode);
    if (this.mode === 1) {
      const stored = this.numeric;
      return stored;
    }
    if (this.mode === 2) return this.textual;
    return 0;
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | number | string>(item).then(x => {
    if (typeof x === 'number') log.put('number' + x);
    else if (typeof x === 'string') log.put('string' + x);
    else log.put('plain');
  }, e => log.put('error ' + String(e)));
}
function call(choice: Choice, log: Log): void {
  if (typeof choice === 'function') choice((x: number | string) => log.put('saved' + x), n => log.put('bad' + n));
}
export async function run(): Promise<string> {
  const log = new Log();
  const item = new Source(log, ok => { log.put('original'); ok(11); },
    (ok, bad) => { log.put('text'); bad(404); ok('ignored'); });
  item.mode = 1;
  const saved = item.then;
  log.put(saved === item.then ? 'same' : 'different');
  log.put(item.numeric === saved ? 'original' : 'wrapped');
  observe(item, log);
  item.numeric = ok => { log.put('new'); throw new Error('failed'); };
  log.put(saved === item.then ? 'same' : 'different');
  observe(item, log);
  item.mode = 2;
  observe(item, log);
  const other = item.then;
  item.textual = (ok, bad) => { log.put('changed'); ok('later'); };
  observe(item, log);
  item.mode = 0;
  observe(item, log);
  queueMicrotask(() => log.put('tick'));
  log.put('start');
  await 0;
  call(saved, log);
  call(other, log);
  await 0;
  return log.text;
}
`, ['run']);
});

test('forwarded callbacks survive recursive calls and delayed storage', async t => {
  await compare(t, LOG + `
class Sink {
  save(callback: (n: number) => void) {
    queueMicrotask(() => callback(7));
  }
}
function forward(depth: number, callback: (n: number) => void) {
  if (depth > 0) forward(depth - 1, callback);
  else new Sink().save(callback);
}
function dispatch(callback: (n: number) => void) { forward(2, callback); }
export async function trace(): Promise<string> {
  const log = new Log();
  dispatch(n => log.put('first' + n));
  dispatch(n => log.put('second' + n));
  log.put('sync');
  await 0;
  return log.text;
}
`, ['trace']);
});

test('stored then handlers forward union callbacks and delayed rejection without extra jobs', async t => {
  await compare(t, LOG + `
type First = (ok: (value: number | boolean) => void, fail: (s: string) => void) => void;
type Second = (ok: (value: string) => void, fail: (code: number) => void) => void;
class Source {
  first = true;
  constructor(public a: First, public b: Second) {}
  get then(): First | Second { return this.first ? this.a : this.b; }
}
export async function trace(): Promise<string> {
  const log = new Log();
  const item = new Source((ok, fail) => {
    log.put('first');
    queueMicrotask(() => { log.put('later'); fail('rejected'); ok(false); });
  }, (ok, fail) => { log.put('second'); ok('value'); fail(7); });
  const first = Promise.resolve(item);
  item.first = false;
  const second = Promise.resolve(item);
  queueMicrotask(() => log.put('tick'));
  log.put('queued');
  log.put('result' + String(await second));
  try { await first; } catch (e) { log.put('caught ' + String(e)); }
  item.first = true;
  item.a = (ok, fail) => { ok(9); };
  log.put('value' + String(await item));
  return log.text;
}
`, ['trace']);
});

test('then getter callback unions support direct await, nullable lookup and delayed rejection', async t => {
  await compare(t, LOG + `
type Resolve = (value: number) => void;
type Reject = (reason: string) => void;
type One = (ok: Resolve) => void;
type Two = (ok: Resolve, bad: Reject) => void;
class Always {
  constructor(readonly log: Log, public mode: number) {}
  get then(): One | Two {
    this.log.put('read' + this.mode);
    if (this.mode === 1) return (ok: Resolve) => ok(this.mode);
    return (ok: Resolve, bad: Reject) => {
      this.log.put('pair');
      queueMicrotask(() => bad('later'));
    };
  }
}
class Maybe {
  constructor(readonly log: Log, public mode: number) {}
  get then(): One | Two | null {
    this.log.put('maybe' + this.mode);
    if (!this.mode) return null;
    if (this.mode === 1) return (ok: Resolve) => ok(this.mode);
    return (ok: Resolve, bad: Reject) => bad('pair');
  }
}
export async function direct(): Promise<string> {
  const log = new Log();
  const item = new Always(log, 1);
  const first = item.then;
  log.put('await' + await item);
  item.mode = 2;
  first(n => log.put('saved' + n), e => log.put(e));
  queueMicrotask(() => log.put('tick'));
  try { await item; } catch (e) { log.put(String(e)); }
  return log.text;
}
export async function nullable(): Promise<string> {
  const log = new Log();
  const item = new Maybe(log, 0);
  const plain = Promise.resolve<Maybe | number>(item).then(x => log.put(x === item ? 'same' : 'other'));
  item.mode = 1;
  const one = Promise.resolve<Maybe | number>(item).then(x => {
    if (typeof x === 'number') log.put('number' + x);
  });
  item.mode = 2;
  const two = Promise.resolve<Maybe | number>(item).then(() => log.put('unexpected'), e => log.put(String(e)));
  item.mode = 3;
  await plain;
  await one;
  await two;
  return log.text;
}
`, ['direct', 'nullable']);
});

test('mixed then getters retain shared DataView storage, identity and job order', async t => {
  await compare(t, LOG + `
type Choice = ((ok: (n: number) => void) => void) | number[] | DataView;
class Source {
  mode = 0;
  constructor(public view: DataView, public log: Log) {}
  get then(): Choice {
    this.log.put('get' + this.mode);
    if (this.mode === 1) return [7];
    if (this.mode === 2) return ok => { this.log.put('run'); ok(this.view.getUint16(0)); };
    return this.view;
  }
}
function update(view: DataView): number {
  view.setUint8(1, 9);
  return 3;
}
function offset(view: DataView): number {
  view.setUint8(1, 10);
  return 0;
}
function replace(source: Source): number {
  source.view = new DataView(new ArrayBuffer(4));
  return 23;
}
export async function run(): Promise<string> {
  const log = new Log();
  const view = new DataView(new ArrayBuffer(4));
  const source = new Source(view, log);
  const saved = source.then;
  const plain = Promise.resolve<Source | number>(source);
  log.put('alias' + (saved === source.then));
  source.mode = 1;
  const other = source.then;
  log.put('array' + Array.isArray(other));
  source.mode = 2;
  const task = Promise.resolve<Source | number>(source);
  if (saved instanceof DataView) {
    log.put('size' + saved.byteLength);
    saved.setUint8(0, update(view));
    log.put('read' + view.getUint16(0));
    log.put('changed' + saved.getUint16(offset(view)));
    try { saved.setUint32(2, 100); } catch (e) { log.put('range' + (e instanceof RangeError)); }
  }
  queueMicrotask(() => log.put('tick'));
  log.put('plain' + ((await plain) === source));
  const value = await task;
  if (typeof value === 'number') log.put('number' + value);
  view.setUint16(0, 42, true);
  if (saved instanceof DataView) log.put('later' + saved.getUint16(0, true));
  source.view.setUint8(0, replace(source));
  source.mode = 0;
  log.put('old' + view.getUint8(0));
  log.put('new' + source.view.getUint8(0));
  log.put('changed' + (saved !== source.then));
  return log.text;
}
`, ['run']);
});

test('mixed then getters retain a non-callable Promise without adopting it or adding jobs', async t => {
  await compare(t, LOG + `
type Handler = (ok: (n: number) => void) => void;
type Choice = Handler | number[] | Promise<number>;
class Source {
  mode = 0;
  constructor(public pending: Promise<number>, public log: Log) {}
  get then(): Choice {
    this.log.put('get' + this.mode);
    if (this.mode === 1) return [4];
    if (this.mode === 2) return ok => { this.log.put('invoke'); ok(8); };
    return this.pending;
  }
}
class Slot { constructor(public value: Choice) {} }
async function pending(log: Log): Promise<number> {
  await 0;
  await 0;
  log.put('resolve');
  return 12;
}
export async function trace(): Promise<string> {
  const log = new Log();
  const deferred = pending(log);
  const source = new Source(deferred, log);
  const saved = source.then;
  const slot = new Slot(saved);
  log.put('alias' + (slot.value === source.then));
  log.put('same' + (source.pending === saved));
  log.put(typeof source.then);
  const plain = Promise.resolve<Source | number>(source);
  plain.then(v => log.put('plain' + (v === source)));
  source.pending = Promise.resolve(15);
  log.put('replaced' + (slot.value !== source.then));
  source.mode = 1;
  slot.value = source.then;
  log.put('array' + Array.isArray(slot.value));
  log.put('direct' + Array.isArray(source.then));
  source.mode = 2;
  const task = Promise.resolve<Source | number>(source);
  if (saved instanceof Promise) {
    log.put('pending' + (saved === deferred));
    log.put('resolveAlias' + (Promise.resolve(saved) === deferred));
    saved.then(n => log.put('later' + n));
  }
  queueMicrotask(() => log.put('tick'));
  await 0;
  log.put('resume');
  if (saved instanceof Promise) log.put('await' + await saved);
  const n = await task;
  if (typeof n === 'number') log.put('number' + n);
  return log.text;
}
export async function failure(): Promise<string> {
  const log = new Log();
  const failed = Promise.reject<number>('rejected');
  const source = new Source(failed, log);
  const saved = source.then;
  const plain = Promise.resolve<Source | number>(source);
  queueMicrotask(() => log.put('tick'));
  if (saved instanceof Promise) {
    try { await saved; } catch (e) { log.put('caught ' + String(e)); }
  }
  log.put('plain' + ((await plain) === source));
  return log.text;
}
`, ['trace', 'failure']);
});

test('awaiting a non-callable Promise alternative selects the saved value once', async t => {
  await compare(t, LOG + `
type Choice = ((ok: (n: number) => void) => void) | number | { id: number } | Promise<number>;
class Source {
  mode = 0;
  constructor(public log: Log) {}
  get then(): Choice {
    this.log.put('get' + this.mode);
    if (this.mode === 1) return 2;
    if (this.mode === 2) return { id: 5 };
    if (this.mode === 3) return ok => ok(9);
    if (this.mode === 4) return Promise.reject<number>('oops');
    return Promise.resolve(11);
  }
}
async function inspect(source: Source, log: Log): Promise<void> {
  const saved = source.then;
  log.put(typeof saved);
  if (source.mode <= 2) log.put('direct ' + typeof source.then);
  queueMicrotask(() => log.put('tick'));
  try {
    const value = await saved;
    if (typeof value === 'function') value(n => log.put('call' + n));
    else if (typeof value === 'number') log.put('number' + value);
    else log.put('record' + value.id);
  } catch (e) { log.put('caught ' + String(e)); }
}
export async function trace(): Promise<string> {
  const log = new Log();
  const source = new Source(log);
  for (let i = 0; i < 5; i++) {
    source.mode = i;
    await inspect(source, log);
  }
  return log.text;
}
`, ['trace']);
});

test('mixed then callback signatures preserve bigint precision and symbol identity during queued jobs', async t => {
  await compare(t, LOG + `
type Large = (ok: (n: bigint) => void, bad: (token: symbol) => void) => void;
type Named = (ok: (s: string) => void, bad: (n: bigint) => void) => void;
type Key = (ok: (token: symbol) => void, bad: (n: number) => void) => void;
type Choice = Large | Named | Key | number;
class Source {
  mode = 0;
  constructor(public log: Log, public key: symbol, public stored: Large) {}
  get then(): Choice {
    const m = this.mode;
    this.log.put('read' + m);
    if (m === 0) return 0;
    if (m === 1) return this.stored;
    if (m === 2 || m === 3) return (ok: (s: string) => void, bad: (n: bigint) => void) => {
      this.log.put('named' + m);
      if (m === 3) bad(9007199254740995n);
      ok('text');
    };
    return (ok: (s: symbol) => void, bad: (n: number) => void) => {
      this.log.put('key' + m);
      if (m === 5) bad(404);
      ok(this.key);
    };
  }
}
function observe(item: Source, log: Log): void {
  Promise.resolve<Source | symbol | string | bigint>(item).then(x => {
    if (typeof x === 'symbol') log.put('same' + (x === item.key));
    else if (typeof x === 'bigint') log.put('big' + (x + 1n));
    else if (typeof x === 'string') log.put('value' + x);
    else log.put('plain' + (x === item));
  }, e => {
    if (typeof e === 'symbol') log.put('rejectSame' + (e === item.key));
    else log.put('reject ' + typeof e + ' ' + String(e));
  });
}
function show(log: Log, value: bigint | symbol | string): void {
  log.put(typeof value + '/' + String(value) + '/' + (value ? 'yes' : 'no'));
}
export async function run(): Promise<string> {
  const log = new Log();
  const id: symbol = Symbol('id');
  const item = new Source(log, id, (ok, bad) => { log.put('stored'); ok(9007199254740993n); });
  observe(item, log);
  item.mode = 1;
  const saved = item.then;
  observe(item, log);
  item.stored = (ok, bad) => { log.put('replacement'); bad(id); ok(0n); };
  observe(item, log);
  for (let i = 2; i <= 5; i++) { item.mode = i; observe(item, log); }
  queueMicrotask(() => log.put('tick'));
  await 0;
  if (typeof saved === 'function') saved((x: symbol | string | bigint) => show(log, x),
    (e: number | symbol | bigint) => log.put(String(e)));
  show(log, 0n);
  show(log, id);
  show(log, '');
  await 0;
  return log.text;
}
`, ['run']);
});

test('direct await and stored handlers agree on the order of all five primitive callback types', async t => {
  await compare(t, LOG + `
type Value = symbol | bigint | string | number | boolean;
type Basic = (ok: (value: string | boolean | number) => void) => void;
type Exact = (ok: (value: symbol | bigint) => void) => void;
class Source {
  useExact = false;
  constructor(public basic: Basic, public exact: Exact) {}
  get then(): Exact | Basic { return this.useExact ? this.exact : this.basic; }
}
function read(value: Value, log: Log): void {
  log.put(typeof value + ':' + String(value) + ':' + (value ? 'true' : 'false'));
}
export async function trace(): Promise<string> {
  const log = new Log();
  const key: symbol = Symbol('test');
  const item = new Source(ok => ok(false), ok => ok(key));
  read(await item, log);
  item.basic = ok => ok(0);
  read(await item, log);
  item.basic = ok => ok('ready');
  const saved = item.then;
  read(await item, log);
  item.useExact = true;
  const first = await item;
  log.put('same' + (first === key));
  read(first, log);
  item.exact = ok => { queueMicrotask(() => ok(0n)); };
  queueMicrotask(() => log.put('tick'));
  read(await item, log);
  item.exact = ok => ok(12345678901234567890n);
  read(await item, log);
  saved((value: Value) => read(value, log));
  return log.text;
}
`, ['trace']);
});

test('mixed then getters reject direct reads of unrepresentable combinations', t => {
  rejects(t, `
    class Source {
      get then(): ((ok: (n: number) => void) => void) | DataView {
        const bytes = new Uint8Array(8);
        return new DataView(bytes.buffer, 1, 2);
      }
    }
    export function run(): boolean { return new Source().then instanceof DataView; }
  `, /shared DataView needs a fresh whole ArrayBuffer/);
  rejects(t, `
    type One = (ok: (n: bigint, flag: boolean) => void) => void;
    type Two = (ok: (s: string) => void) => void;
    class Source {
      get then(): One | Two | number { return (ok: (n: bigint, flag: boolean) => void) => ok(1n, true); }
    }
    export function run(): string { return typeof new Source().then; }
  `, /a then getter returning functions of different signatures \(number \| One \| Two\) is unsupported/);
  rejects(t, `
    class Source {
      get then(): ((ok: (n: number) => void) => void) | number[] | WeakSet<object> {
        return [4];
      }
    }
    export function run(): boolean { return Array.isArray(new Source().then); }
  `, /can only be read by promise resolution/);
  rejects(t, `
    class Source {
      get then(): ((ok: (n: number) => void) => void) | number | { id: number } | WeakSet<object> {
        return { id: 4 };
      }
    }
    export function run(): string { return typeof new Source().then; }
  `, /typeof cannot distinguish these non-callable then getter alternatives/);
});

test('optional then getters require a result type that can hold both outcomes', t => {
  rejects(t, `
    class Source {
      get then(): ((ok: (n: number) => void) => void) | undefined {
        return ok => ok(1);
      }
    }
    export async function run(): Promise<void> {
      Promise.resolve(new Source()).then(item => { console.log(item === new Source()); });
    }
  `, /optional then getter needs a promise result/);
});

test('dynamic then getters run synchronously and their returned functions run in jobs', async t => {
  await compare(t, LOG + `
class Source {
  constructor(readonly log: Log, public n: number) {}
  get then(): (ok: (n: number) => void, bad: (s: string) => void) => void {
    const n = this.n;
    this.log.put('get' + n);
    if (n < 0) throw new Error('lookup');
    return (ok, bad) => {
      this.log.put('call' + n + '/' + this.n);
      if (n === 0) bad('zero');
      ok(n);
    };
  }
}
async function returning(item: Source): Promise<number> {
  try { return item; }
  finally { item.log.put('finally'); item.n = 4; }
}
export async function getters(): Promise<string> {
  const log = new Log();
  const item = new Source(log, 1);
  const p = Promise.resolve(item);
  log.put('sync');
  item.n = 2;
  queueMicrotask(() => log.put('tick'));
  log.put('value' + await p);
  log.put('again' + await item);
  log.put('return' + await returning(item));
  item.n = -1;
  const failed = Promise.resolve(item).then(n => String(n), e => String(e));
  log.put('after');
  queueMicrotask(() => log.put('later'));
  log.put(await failed);
  item.n = 0;
  log.put(await Promise.resolve(item).then(n => String(n), e => String(e)));
  return log.text;
}
`, ['getters']);
});

test('dynamic then getter lookup respects combinator order, ignored resolutions and failures', async t => {
  await compare(t, LOG + `
class Item {
  constructor(public n: number, readonly log: Log) { log.put('make' + n); }
  get then(): (ok: (n: number) => void) => void {
    this.log.put('get' + this.n);
    if (this.n < 0) throw new Error('bad' + this.n);
    return ok => { this.log.put('run' + this.n); ok(this.n); };
  }
}
export async function combine(): Promise<string> {
  const log = new Log();
  const bad = new Item(-1, log);
  const a = Promise.all([new Item(1, log), bad, new Item(2, log)]);
  log.put('after');
  try { await a; } catch (e) { log.put(String(e)); }
  const items = [new Item(3, log), new Item(4, log)];
  const b = Promise.race(items);
  log.put('race');
  log.put('won' + await b);
  const c = new Promise<number>(resolve => {
    resolve(new Item(5, log) as unknown as PromiseLike<number>);
    resolve(bad as unknown as PromiseLike<number>);
    log.put('resolved');
  });
  log.put('value' + await c);
  return log.text;
}
export async function literalGetter(): Promise<string> {
  const log = new Log();
  const item = {
    count: 0,
    get then() {
      const seen = ++this.count;
      log.put('get' + seen);
      return (ok: (v: number) => void) => { log.put('job' + seen); ok(seen); };
    }
  };
  const pending = Promise.all([item, item]);
  log.put('sync');
  return (await pending).join(',') + log.text;
}
`, ['combine', 'literalGetter']);
});

test('then fields retain the selected function across replacement and delayed settlement', async t => {
  await compare(t, LOG + `
type Handler = (resolve: (n: number) => void) => void;
class Slot {
  then: Handler = resolve => resolve(1);
}
function later(log: Log, value: number): Handler {
  return resolve => {
    log.put('later' + value);
    queueMicrotask(() => resolve(value));
  };
}
export async function replace(): Promise<string> {
  const log = new Log();
  const slot = new Slot();
  const first = Promise.resolve(slot);
  slot.then = later(log, 2);
  const second = Promise.resolve(slot);
  slot.then = resolve => { throw new Error('changed'); };
  log.put('sync');
  const a = await first;
  const b = await second;
  const c = await Promise.resolve(slot).then(n => String(n), err => String(err));
  return log.text + a + b + c;
}
`, ['replace']);
});

test('class thenables preserve the receiver, dispatch and deferred settlement', async t => {
  await compare(t, LOG + `
class Source {
  constructor(public n: number) {}
  then(ok: (n: number) => void, bad: (s: string) => void): void {
    if (this.n < 0) bad('negative');
    ok(++this.n);
  }
}
class DoubleSource extends Source {
  override then(ok: (n: number) => void, bad: (s: string) => void): void { ok(2 * this.n); }
}
class Later {
  constructor(public n: number) {}
  then(ok: (n: number) => void): void { queueMicrotask(() => ok(this.n)); }
}
class Suspended {
  async then(ok: (n: number) => void): Promise<void> { await 0; ok(22); }
}
async function read(source: Source): Promise<number> { return source; }
export async function receivers(): Promise<string> {
  const source = new Source(1);
  const p = Promise.resolve(source);
  source.n = 10;
  const a = await p;
  const b = await source;
  const c = await read(new DoubleSource(7));
  const d = await Promise.resolve(new Source(-2)).then(n => String(n), err => String(err));
  const sources: Source[] = [source, new DoubleSource(3)];
  const values = await Promise.all(sources);
  const late = await new Later(33);
  const suspended = await new Suspended();
  const log = new Log();
  source.then(n => log.put(String(n)), s => log.put(s));
  return [a,b,c].join(',') + d + values.join(',') + late + suspended + log.text;
}
`, ['receivers']);
});

test('thenable adoption in chains, nested resolution and combinators matches Node', async t => {
  await compare(t, LOG + `
export async function chains(): Promise<string> {
  const log = new Log();
  const item = { then(ok: (n: number) => void) { log.put('inner'); ok(6); } };
  const outer = { then(ok: (v: typeof item) => void) { log.put('outer'); ok(item); ok(item); } };
  const bad = { then(ok: (n: number) => void, reject: (s: string) => void) { log.put('error'); reject('bad'); } };
  const pending = Promise.resolve(1).then<typeof outer>(() => outer).finally(() => item);
  queueMicrotask(() => queueMicrotask(() => log.put('tick')));
  const x = await pending;
  await Promise.all([item, new Promise<number>(resolve => {
    queueMicrotask(() => log.put('during evaluation'));
    resolve(8);
  })]);
  const later = { async then(ok: (n: number) => void) {
    log.put('before');
    await 0;
    log.put('after');
    ok(7);
  } };
  const one = new Promise<typeof later>((resolve, reject) => {
    resolve(later);
    resolve(later);
    reject('late');
  });
  queueMicrotask(() => log.put('between'));
  log.put(String(await one));
  const y = await Promise.any([bad, item]);
  const z = await Promise.race([item, Promise.resolve(9)]);
  const settled = await Promise.allSettled([bad, item]);
  try { await Promise.resolve(2).finally(() => bad); } catch (e) { log.put(String(e)); }
  return log.text + x + y + z + settled[0].status + settled[1].status;
}
`, ['chains']);
});

test('symbol and bigint rejections survive callbacks, timers and allSettled', async t => {
  await compare(t, `
export async function primitives(): Promise<string> {
  const marker = Symbol('local');
  const value = -9999999999999999999999999n;
  const results = await Promise.allSettled([
    Promise.reject<number>(marker),
    new Promise<number>((ok, reject) => setTimeout(reject, 1, value)),
  ]);
  let trace = '';
  for (const result of results) {
    if (result.status === 'rejected') {
      trace += typeof result.reason + String(result.reason) + (result.reason === marker) + (result.reason === value);
    }
  }
  return trace + await Promise.reject<string>(marker).catch(e => String(e === marker));
}
`, ['primitives']);
});

test('async iterator results expose mixed yield and return types', async t => {
  await compare(t, `
async function* values(): AsyncGenerator<number, string> { yield 4; return 'ok'; }
export async function reading(): Promise<string> {
  const it = values();
  return String((await it.next()).value) + String((await it.next()).value) + String((await it.next()).value);
}
`, ['reading']);
});

test('arguments.length survives suspension and interleaved async generator calls', async t => {
  await compare(t, `
async function count(n?: number): Promise<number> {
  await 0;
  return arguments.length;
}
async function* values(n?: number): AsyncGenerator<number> {
  yield arguments.length;
  await 0;
  yield arguments.length + 10;
}
export async function trace(): Promise<string> {
  const a = values(), b = values(undefined);
  let text = String(await count()) + String(await count(undefined));
  text += String((await b.next()).value);
  text += String((await a.next()).value);
  text += String((await a.next()).value);
  return text + String((await b.next()).value);
}
`, ['trace']);
});

test('async generator expressions capture call arguments before suspension', async t => {
  await compare(t, LOG + `
export async function immediate(): Promise<string> {
  const log = new Log();
  const it = (async function* (n: number, label: string) {
    log.put(label);
    await 0;
    yield n * 2;
  })(6, 'run');
  log.put('made');
  for await (const n of it) log.put(String(n));
  return log.text;
}
`, ['immediate']);
});

test('resolution preserves void argument effects, throws and thenable self-resolution', async t => {
  await compare(t, `/// <reference lib="esnext.promise" />
/// <reference lib="es2024.promise" />
` + LOG + `
function broken(): void { throw new Error('broken'); }
class SelfSource {
  target = Promise.resolve(0);
  then(ok: (p: Promise<number>) => void): void { ok(this.target); }
}
export async function resolution(): Promise<string> {
  const log = new Log();
  const { promise, resolve } = Promise.withResolvers<void>();
  resolve(log.put('first'));
  resolve(log.put('again'));
  await promise;
  await Promise.resolve(log.put('inline'));
  try { await new Promise<void>(finish => finish(broken())); } catch (err) { log.put(String(err)); }
  try { await Promise.resolve(broken()); } catch (err) { log.put(String(err)); }
  const source = new SelfSource();
  const loop = Promise.try<SelfSource, []>(() => source);
  source.target = loop;
  const result = await Promise.race([loop.then(n => String(n), e => String(e)),
    new Promise<string>(done => setTimeout(done, 10, 'pending'))]);
  return log.text + result;
}
`, ['resolution']);
});

test('Promise.try spreads tuples once and gathers rest arguments before invoking the callback', async t => {
  await compare(t, `/// <reference lib="esnext.promise" />
` + LOG + `
function pair(log: Log): [string, number] {
  log.put('pair');
  return ['value', 7];
}
function mark(log: Log, s: string): string { log.put(s); return s; }
function bad(log: Log): [string, number] { log.put('bad'); throw new Error('argument'); }
export async function trace(): Promise<string> {
  const log = new Log();
  const p = Promise.try((a: string, b: string, c: number, d: string) => {
    log.put(a + b + c + d);
    return c;
  }, mark(log, 'first'), ...pair(log), mark(log, 'last'));
  log.put('after');
  const xs = [2, 3];
  const q = Promise.try(async (label: string, ...ns: number[]) => {
    log.put(label);
    await 0;
    return ns.join(',');
  }, 'rest', 1, ...xs, 4);
  xs.push(9);
  const empty = Promise.try((...ns: number[]) => ns.length);
  const numbers: [number, number] = [3, 4];
  const sum = Promise.try((a: number, b: number) => a + b, ...numbers);
  try {
    Promise.try((a: string, b: number) => log.put(a + b), ...bad(log));
    log.put('missed');
  } catch (e) { log.put(String(e)); }
  const r = Promise.try((a: string, b: number): string => { throw new Error(a + b); }, ...pair(log))
    .catch(e => String(e));
  return log.text + await p + await q + await empty + await sum + await r;
}
`, ['trace']);
});

test('Promise.try runs inline, rejects throws and adopts returned promises', async t => {
  await compare(t, `/// <reference lib="esnext.promise" />
` + LOG + `
export async function trying(): Promise<string> {
  const log = new Log();
  const a = Promise.try((x: number, y: string) => { log.put(y); return x + 2; }, 7, 'called');
  const b = Promise.try(async () => { log.put('async'); await 0; return 5; });
  const c = Promise.try(() => Promise.resolve(8));
  const d = Promise.try((): number => { throw new Error('failed'); }).catch(e => { log.put(String(e)); return -1; });
  log.put('sync');
  queueMicrotask(() => log.put('tick'));
  const result = await Promise.all([a, b, c, d]);
  return log.text + result.join(',');
}
`, ['trying']);
});

test('Promise.withResolvers shares settlement across aliases and delayed callbacks', async t => {
  await compare(t, `/// <reference lib="es2024.promise" />
export async function capabilities(): Promise<string> {
  const { promise: p, resolve: done, reject } = Promise.withResolvers<number>();
  const task = Promise.withResolvers<string>();
  const first = p.then(n => 'result' + n);
  done(Promise.resolve(7));
  reject('late');
  queueMicrotask(() => task.resolve('ok'));
  const { promise, resolve } = Promise.withResolvers<number>();
  setTimeout(resolve, 1, 8);
  const cycle = Promise.withResolvers<number>();
  cycle.resolve(cycle.promise);
  const message = await cycle.promise.then(n => String(n), e => String(e));
  return message + ':' + (await first) + (await task.promise) + (await promise);
}
`, ['capabilities']);
});

test('async executors start synchronously and settle independently of their return promises', async t => {
  await compare(t, LOG + `
export async function executing(): Promise<string> {
  const log = new Log();
  const first = new Promise<number>(async (resolve, reject) => {
    log.put('start');
    await 0;
    log.put('resume');
    resolve(12);
    await 0;
    reject('late');
    log.put('finish');
    return 0;
  });
  const second = new Promise<number>(async (resolve, reject) => {
    await 0;
    reject('bad');
    resolve(8);
  }).catch(e => { log.put(String(e)); return -1; });
  log.put('sync');
  const x = await first;
  log.put('first' + x);
  const y = await second;
  return log.text + y;
}
`, ['executing']);
});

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
  try {
    await new Promise<void>((resolve, reject) => setTimeout(reject, 1));
  } catch (reason) {
    log.put('timer rejected ' + typeof reason);
  }
  await late;
  await micro;
  return log.text;
}
`, ['sleeping']);
  rejects(t, `export async function f(): Promise<number> {
  return new Promise<number>(resolve => setTimeout(resolve, 1));
}`, /needs a Promise<void>/u);
  rejects(t, `export async function f(): Promise<void> {
  return new Promise<void>(resolve => { const r = resolve; r(); });
}`, /can only be called, or passed as a timer/u);
});

test('timer callback arguments are evaluated once and delivered on every invocation', async t => {
  await compare(t, LOG + `
class State {
  count = 0;
  id = 0;
  constructor(readonly log: Log) {}
  delay(): number { this.log.put('delay'); return 1; }
  mark(s: string): string { this.log.put(s); return s; }
  pair(): [string, number] { this.log.put('pair'); return ['value', 7]; }
  save(id: number): void { this.id = id; }
  twice(): boolean { this.count++; return this.count === 2; }
}
export async function argumentsTrace(): Promise<string> {
  const log = new Log();
  const state = new State(log);
  let n = 3;
  await new Promise<void>(resolve => {
    setTimeout((a, b, c, d) => { log.put(a + b + c + d); resolve(); },
      state.delay(), state.mark('first'), ...state.pair(), n);
    n = 8;
    log.put('queued' + n);
  });
  await new Promise<void>(resolve => {
    state.save(setInterval((tag, value) => {
      log.put(tag + value);
      if (state.twice()) { clearInterval(state.id); resolve(); }
    }, 1, state.mark('interval'), n));
  });
  const result = await new Promise<number>(resolve => setTimeout(resolve, 1, 9));
  await new Promise<void>(resolve => {
    setTimeout((a: number, b: number) => { log.put('sum' + (a + b)); resolve(); }, undefined, ...[2, 3]);
  });
  const tag = await new Promise<string>(resolve => setImmediate(resolve, 'done'));
  await new Promise<void>(resolve => {
    const items: number[] = [2, 3];
    setImmediate((name: string, ...xs: number[]) => { log.put(name + xs.join(',')); resolve(); }, tag, 1, ...items);
  });
  return log.text + result;
}
`, ['argumentsTrace']);
  rejects(t, 'export function f(): void { setTimeout((x: number) => {}, 1, "bad"); }', /parameter has type|TS2345/u);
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

test('finally discards plain values and preserves reaction order and failures', async t => {
  await compare(t, LOG + `
export async function trace(): Promise<string> {
  const log = new Log();
  const first = Promise.resolve(7).finally(() => { log.put('first'); return 99; });
  const second = Promise.reject('bad').finally(() => { log.put('second'); return 'ignored'; });
  const recovered = Promise.reject('fail').catch(e => { log.put(String(e)); return 8; });
  queueMicrotask(() => log.put('tick'));
  log.put(String(await first));
  try { await second; } catch (e) { log.put(String(e)); }
  log.put(String(await recovered));
  try {
    await Promise.resolve(5).finally(() => { throw 'override'; });
  } catch (e) { log.put(String(e)); }
  return log.text;
}
`, ['trace']);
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
  // Node.js's text, the hint after the first warning included; only the process id differs.
  const warnings = text => text.split(/\r?\n/u).filter(line => line).map(line => line.replace(/^\(node:\d+\) /u, '(node:pid) '));
  assert.deepEqual(warnings(rust.stderr), warnings(node.stderr));
  assert.equal(warnings(node.stderr).length, 9);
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
  success(frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    '--virtual-clock', ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]));
  const started = Date.now();
  const rust = runRust(root, run, ['    println!("{}", show(generated::skip()));']);
  assert.equal(success(rust), 'ok tick a tick tick b tick true true');
  assert.ok(Date.now() - started < 60000);
});

// Async generators and for await, with the exact order of their jobs among other microtasks.
test('async-from-sync iteration waits for promised completion and cleanup in order', async t => {
  await compare(t, LOG + `
async function completion(log: Log, fail: boolean): Promise<number> {
  log.put('start');
  await 0;
  log.put('finish');
  if (fail) throw new Error('completion');
  return 12;
}
async function label(log: Log, fail: boolean): Promise<string> {
  return 'value' + await completion(log, fail);
}
function feed(log: Log, mode: number): IterableIterator<number, Promise<string>> {
  return {
    next(): IteratorResult<number, Promise<string>> {
      log.put('next');
      if (mode === 0) return { done: true, value: label(log, true) };
      return { done: false, value: 3 };
    },
    return(): IteratorResult<number, Promise<string>> {
      log.put('close');
      return { done: true, value: label(log, mode !== 1) };
    },
    [Symbol.iterator]() { return this; }
  };
}
async function ticks(log: Log): Promise<void> {
  for (let i = 0; i < 7; i++) { await 0; log.put('tick' + i); }
}
async function loop(mode: number): Promise<string> {
  const log = new Log();
  const clock = ticks(log);
  try {
    for await (const n of feed(log, mode)) {
      log.put('value' + n);
      if (mode === 3) throw new Error('body');
      break;
    }
    log.put('left');
  } catch (e) { log.put(String(e)); }
  await clock;
  return log.text;
}
export async function exhausted(): Promise<string> { return loop(0); }
export async function early(): Promise<string> { return loop(1); }
export async function rejected(): Promise<string> { return loop(2); }
export async function thrown(): Promise<string> { return loop(3); }
async function* outer(log: Log, mode: number): AsyncGenerator<number, void> {
  try { yield* feed(log, mode); } finally { log.put('finally'); }
}
export async function delegated(): Promise<string> {
  const log = new Log();
  const it = outer(log, 2);
  await it.next();
  const clock = ticks(log);
  const end = it.return();
  const after = it.next();
  try { await end; } catch (e) { log.put(String(e)); }
  log.put((await after).done ? 'drained' : 'open');
  await clock;
  return log.text;
}
function* source(log: Log): Generator<Promise<number>, Promise<number>> {
  yield Promise.resolve(5);
  return completion(log, false);
}
async function* read(log: Log): AsyncGenerator<number, void> {
  const result: number = yield* source(log);
  log.put('done' + result);
}
export async function consume(): Promise<string> {
  const log = new Log();
  const it = read(log);
  const clock = ticks(log);
  const first = it.next();
  const last = it.next();
  log.put('value' + (await first).value);
  log.put((await last).done ? 'closed' : 'open');
  await clock;
  return log.text;
}
function* cleanup(log: Log, replace: boolean): Generator<number, Promise<number>> {
  try { yield 1; }
  finally {
    log.put('clean');
    if (replace) return completion(log, false);
  }
  return Promise.resolve(6);
}
async function* forward(log: Log, replace: boolean): AsyncGenerator<number, number> {
  return yield* cleanup(log, replace);
}
export async function forwarded(): Promise<string> {
  const log = new Log();
  for (let mode = 0; mode < 3; mode++) {
    const it = forward(log, mode === 2);
    await it.next();
    const clock = ticks(log);
    const last = mode === 0 ? it.next() : it.return(7);
    log.put('last' + (await last).value);
    await clock;
  }
  return log.text;
}
function* nothing(): Generator<number, Promise<void>> {
  yield 1;
  return Promise.reject<void>('empty');
}
export async function empty(): Promise<string> {
  const log = new Log();
  try { for await (const x of nothing()) log.put('value' + x); }
  catch (e) { log.put(String(e)); }
  return log.text;
}
`, ['exhausted', 'early', 'rejected', 'thrown', 'delegated', 'consume', 'forwarded', 'empty']);
});

test('async yield* resumes stored sync generators and waits for promised cleanup before queued requests', async t => {
  await compare(t, LOG + `
async function finish(log: Log, mode: number): Promise<number> {
  log.put('finish');
  await 0;
  log.put('settle');
  if (mode === 3) throw new Error('cleanup');
  return 8;
}
function* source(log: Log, mode: number): Generator<number, Promise<number>> {
  try {
    log.put('start');
    yield 1;
    yield 2;
  } finally {
    log.put('inner');
    if (mode >= 2) return finish(log, mode);
  }
  return finish(log, mode);
}
async function* delegate(log: Log, mode: number): AsyncGenerator<number, number> {
  const cursor = source(log, mode);
  const alias = (cursor);
  cursor.next();
  try { return yield* alias; }
  finally { log.put('outer'); }
}
async function ticks(log: Log): Promise<void> {
  for (let i = 0; i < 10; i++) { await 0; log.put('tick' + i); }
}
export async function run(): Promise<string> {
  const log = new Log();
  for (let mode = 0; mode < 4; mode++) {
    const it = delegate(log, mode);
    const clock = ticks(log);
    const first = it.next();
    const last = mode === 0 ? it.next() : it.return(7);
    const queued = it.next();
    log.put('yield' + (await first).value);
    try { log.put('done' + (await last).value); }
    catch (error) { log.put(String(error)); }
    log.put((await queued).done ? 'closed' : 'open');
    await clock;
  }
  return log.text;
}
`, ['run']);
});

test('async yield* follows generator arguments and reassigned handles through cleanup and rejection', async t => {
  await compare(t, LOG + `
type Cursor = Generator<number, Promise<number>>;
async function finish(log: Log, n: number): Promise<number> {
  log.put('wait' + n);
  await 0;
  if (n === 3) throw new Error('cleanup');
  log.put('done' + n);
  return n * 10;
}
function* source(log: Log, n: number): Cursor {
  try { log.put('start' + n); yield n; yield n + 10; }
  finally {
    log.put('close' + n);
    if (n >= 2) return finish(log, n);
  }
  return finish(log, n);
}
async function* delegate(input: Cursor, log: Log, mode: number): AsyncGenerator<number, number> {
  let active = input;
  if (mode >= 2) active = source(log, mode);
  const shared = active;
  active.next();
  try { return yield* shared; }
  finally { log.put('outer'); }
}
async function* pass(input: Cursor, log: Log, mode: number): AsyncGenerator<number, number> {
  return yield* delegate(input, log, mode);
}
async function ticks(log: Log): Promise<void> {
  for (let i = 0; i < 14; i++) { await 0; log.put('tick' + i); }
}
export async function run(): Promise<string> {
  const log = new Log();
  for (let mode = 0; mode < 4; mode++) {
    const original = source(log, 1);
    const it = mode === 0 ? delegate(source(log, 0), log, mode) : pass(original, log, mode);
    const clock = ticks(log);
    const first = it.next();
    const last = mode === 0 ? it.next() : it.return(7);
    const queued = it.next();
    log.put('yield' + (await first).value);
    try { log.put('result' + (await last).value); }
    catch (error) { log.put(String(error)); }
    log.put((await queued).done ? 'closed' : 'open');
    await clock;
  }
  return log.text;
}
`, ['run']);
});

test('a typed return cannot pass a plain value to a promise-taking custom iterator method', t => {
  rejects(t, `
    export async function* values(it: IterableIterator<number, Promise<number>>): AsyncGenerator<number, number> {
      return yield* it;
    }
  `, /promised completion needs a direct sync generator call/);
});

test('a const alias of an iterator parameter does not prove a sync generator origin', t => {
  rejects(t, `
    export async function* values(it: IterableIterator<number, Promise<number>>): AsyncGenerator<number, number> {
      const alias = it;
      return yield* alias;
    }
  `, /promised completion needs a direct sync generator call/u);
});

test('a custom iterator at one call prevents treating a delegate parameter as a generator', t => {
  rejects(t, `
    type Cursor = IterableIterator<number, Promise<number>>;
    function* source(): Generator<number, Promise<number>> { yield 1; return Promise.resolve(2); }
    async function* delegate(it: Cursor): AsyncGenerator<number, number> { return yield* it; }
    export async function* values(it: Cursor): AsyncGenerator<number, number> {
      yield* delegate(source());
      return yield* delegate(it);
    }
  `, /promised completion needs a direct sync generator call/u);
});

test('an unknown reassignment prevents treating a stored delegate as a generator', t => {
  rejects(t, `
    type Cursor = IterableIterator<number, Promise<number>>;
    function* source(): Generator<number, Promise<number>> { yield 1; return Promise.resolve(2); }
    export async function* values(it: Cursor, replace: boolean): AsyncGenerator<number, number> {
      let active: Cursor = source();
      if (replace) active = it;
      return yield* active;
    }
  `, /promised completion needs a direct sync generator call/u);
});

test('an exported alias leaves a delegate open to unknown callers', t => {
  rejects(t, `
    function* source(): Generator<number, Promise<number>> { yield 1; return Promise.resolve(2); }
    async function* delegate(it: IterableIterator<number, Promise<number>>): AsyncGenerator<number, number> {
      return yield* it;
    }
    export { delegate as exposed };
    export async function* values(): AsyncGenerator<number, number> {
      return yield* delegate(source());
    }
  `, /promised completion needs a direct sync generator call/u);
});

test('a delegate used as a function value cannot rely on its direct calls alone', t => {
  rejects(t, `
    function* source(): Generator<number, Promise<number>> { yield 1; return Promise.resolve(2); }
    async function* delegate(it: IterableIterator<number, Promise<number>>): AsyncGenerator<number, number> {
      return yield* it;
    }
    export async function* values(): AsyncGenerator<number, number> {
      const alias = delegate;
      yield* delegate(source());
      return yield* alias(source());
    }
  `, /promised completion needs a direct sync generator call/u);
});

test('async generators and for await match Node', async t => {
  const source = readFileSync(new URL('./fixtures/async-generators.ts', import.meta.url), 'utf8');
  await compare(t, source, ['forAwaitGenerator', 'forAwaitBreak', 'forAwaitArrays', 'manualAsyncNext', 'awaitInside',
    'errorsPropagate', 'rejectedElement', 'syncIteratorOfPromises', 'sendAndReturn', 'returnBeforeStart', 'localAsyncGenerators', 'delegation', 'delegatedReturn', 'delegatedForAwait', 'throwInLoopBody', 'syncDelegation', 'syncDelegationThrow',
    'forAwaitReturningGenerator', 'handWrittenAsync', 'literalAsync', 'forAwaitStrings', 'forAwaitEntries', 'delegateVoid', 'returnUndefined']);
});

test('async generator yields and returns assimilate thenables in request order', async t => {
  await compare(t, LOG + `
class Source {
  constructor(readonly log: Log, readonly n: number) {}
  get then(): (ok: (v: number) => void, bad: (s: string) => void) => void {
    const n = this.n;
    this.log.put('get' + n);
    if (n === -1) throw new Error('lookup');
    return (ok, bad) => {
      this.log.put('call' + n);
      if (n < 0) bad('bad' + n);
      ok(n);
    };
  }
}
async function* values(log: Log): AsyncGenerator<number, number> {
  try {
    yield new Source(log, 1);
    return new Source(log, 2);
  } finally { log.put('finally'); }
}
export async function queued(): Promise<string> {
  const log = new Log();
  const it = values(log);
  const first = it.next().then(step => log.put('first' + step.value));
  log.put('requested');
  const last = it.next().then(step => log.put('last' + step.value));
  queueMicrotask(() => log.put('tick'));
  await first;
  await last;
  return log.text;
}
async function* recover(log: Log): AsyncGenerator<number, number> {
  try { yield new Source(log, -1); } catch (e) { log.put(String(e)); }
  try { yield new Source(log, -2); } catch (e) { log.put(String(e)); }
  yield { then(ok: (v: number) => void) { queueMicrotask(() => ok(3)); } };
  try { return new Source(log, -3); } finally { log.put('cleanup'); }
}
export async function failures(): Promise<string> {
  const log = new Log();
  const it = recover(log);
  const first = it.next();
  log.put('requested');
  queueMicrotask(() => log.put('tick'));
  log.put('first' + (await first).value);
  try { await it.next(); } catch (e) { log.put(String(e)); }
  log.put((await it.next()).done ? 'closed' : 'open');
  return log.text;
}
async function* finish(log: Log): AsyncGenerator<number, void> {
  return { then(ok: (v: void) => void) { log.put('finish'); ok(); } };
}
async function* fail(): AsyncGenerator<number, void> {
  return Promise.reject<void>('failed');
}
export async function empty(): Promise<string> {
  const log = new Log();
  const last = finish(log).next();
  queueMicrotask(() => log.put('tick'));
  log.put((await last).done ? 'closed' : 'open');
  try { await fail().next(); } catch (e) { log.put(String(e)); }
  return log.text;
}
`, ['queued', 'failures', 'empty']);
});

test('async generators preserve both outcomes of explicitly resolved mixed then getters', async t => {
  await compare(t, LOG + `
class Toggle {
  active = false;
  constructor(readonly log: Log) {}
  get then(): ((ok: (v: number) => void) => void) | null {
    this.log.put('lookup');
    if (!this.active) return null;
    return ok => { this.log.put('invoke'); ok(9); };
  }
}
async function* switching(item: Toggle): AsyncGenerator<Toggle | number, Toggle | number> {
  yield Promise.resolve<Toggle | number>(item);
  return Promise.resolve<Toggle | number>(item);
}
export async function mixed(): Promise<string> {
  const log = new Log();
  const item = new Toggle(log);
  const it = switching(item);
  const pending = it.next();
  item.active = true;
  log.put((await pending).value === item ? 'same' : 'different');
  const last = it.next();
  item.active = false;
  queueMicrotask(() => log.put('tick'));
  const value = (await last).value;
  if (typeof value === 'number') log.put('value' + value);
  return log.text;
}
`, ['mixed']);
});

test('async generators await promised returns in queue order and inject rejection at yield', async t => {
  await compare(t, LOG + `
async function ticks(log: Log): Promise<void> {
  for (let i = 1; i <= 8; i++) { await 0; log.put('t' + i); }
}
async function* values(log: Log): AsyncGenerator<number, string> {
  try {
    log.put('start');
    yield 1;
    return 'normal';
  } catch (e) {
    log.put('caught ' + String(e));
    yield 2;
    return 'recovered';
  } finally { log.put('cleanup'); }
}
async function* delegate(log: Log): AsyncGenerator<number, string> {
  return yield* values(log);
}
async function label(log: Log, fail: boolean): Promise<string> {
  await 0;
  await 0;
  log.put('label');
  if (fail) throw new Error('bad');
  return 'stop';
}
async function run(mode: number, fail: boolean): Promise<string> {
  const log = new Log();
  const it = mode === 3 ? delegate(log) : values(log);
  if (mode > 1) await it.next();
  const clock = ticks(log);
  if (mode === 1) it.next();
  const value = label(log, fail);
  value.then(() => log.put('before'), () => log.put('before'));
  const pending = it.return(value);
  value.then(() => log.put('after'), () => log.put('after'));
  const queued = it.next();
  try {
    const end = await pending;
    if (end.done) log.put('done ' + end.value);
    else log.put('yield ' + end.value);
  } catch (e) { log.put('rejected ' + String(e)); }
  const tail = await queued;
  if (tail.done) log.put('tail ' + String(tail.value));
  try { await it.return(Promise.reject('closed')); }
  catch (e) { log.put('closed ' + String(e)); }
  const last = await it.return(Promise.resolve('last'));
  if (last.done) log.put('last ' + last.value);
  await clock;
  return log.text;
}
async function* nothing(): AsyncGenerator<number, void> { yield 1; }
export async function empty(): Promise<string> {
  const it = nothing();
  await it.next();
  const closed = await it.return(Promise.resolve());
  return String(closed.done);
}
export async function unstarted(): Promise<string> { return run(0, true); }
export async function queued(): Promise<string> { return run(1, false); }
export async function suspended(): Promise<string> { return run(2, true); }
export async function forwarded(): Promise<string> { return run(3, true); }
export async function forwardedReturn(): Promise<string> { return run(3, false); }
`, ['empty', 'unstarted', 'queued', 'suspended', 'forwarded', 'forwardedReturn']);
});

test('async yield* sends a rejected return to next with the original reason in queue order', async t => {
  await compare(t, LOG + `
function feed(log: Log): AsyncIterableIterator<number, string, string | undefined> {
  return {
    async next(s = 'initial'): Promise<IteratorResult<number, string>> {
      log.put('next ' + s);
      await 0;
      if (s === 'fail') throw new Error('inside next');
      return { done: false, value: s.length };
    },
    async throw(e: unknown): Promise<IteratorResult<number, string>> {
      log.put('throw ' + String(e));
      return { done: true, value: 'caught' };
    },
    [Symbol.asyncIterator]() { return this; }
  };
}
async function* delegate(log: Log): AsyncGenerator<number, string, string> {
  try { return yield* feed(log); }
  finally { log.put('cleanup'); }
}
async function ticks(log: Log): Promise<void> {
  for (let i = 1; i <= 8; i++) { await 0; log.put('t' + i); }
}
async function fail(log: Log, reason: string): Promise<string> {
  await 0;
  log.put('reject');
  throw reason;
}
async function run(reason: string): Promise<string> {
  const log = new Log();
  const it = delegate(log);
  await it.next();
  const clock = ticks(log);
  const value = fail(log, reason);
  value.catch(() => { log.put('before'); return ''; });
  const pending = it.return(value);
  value.catch(() => { log.put('after'); return ''; });
  const queued = it.next('later');
  try {
    const step = await pending;
    if (!step.done) log.put('yield ' + step.value);
    await queued;
    const end = await it.throw('explicit');
    if (end.done) log.put('done ' + end.value);
  } catch (e) { log.put('error ' + String(e)); }
  await clock;
  return log.text;
}
export async function success(): Promise<string> { return run('resume'); }
export async function failure(): Promise<string> { return run('fail'); }
function* source(log: Log): Generator<number, string, number> {
  const n = yield 1;
  log.put('received ' + n);
  return 'sum ' + (n + 2);
}
async function* fromSync(log: Log): AsyncGenerator<number, string, number> {
  return yield* source(log);
}
export async function numeric(): Promise<string> {
  const log = new Log();
  const it = fromSync(log);
  await it.next();
  const clock = ticks(log);
  const end = await it.return(Promise.reject(40));
  if (end.done) log.put(end.value);
  await clock;
  return log.text;
}
class Trouble extends Error {}
async function* identity(e: Trouble): AsyncGenerator<number, string, Trouble> {
  const reason = yield 1;
  return reason === e ? 'same' : 'different';
}
async function* outer(e: Trouble): AsyncGenerator<number, string, Trouble> {
  return yield* identity(e);
}
export async function object(): Promise<string> {
  const e = new Trouble('example');
  const it = outer(e);
  await it.next();
  const end = await it.return(Promise.reject(e));
  return end.done ? end.value : 'unexpected yield';
}
async function* unionSource(): AsyncGenerator<number, string, string | number> {
  const n = yield 1;
  return typeof n === 'string' ? n + '!' : String(n + 1);
}
async function* unionOuter(): AsyncGenerator<number, string, string | number> {
  return yield* unionSource();
}
export async function mixed(): Promise<string> {
  const a = unionOuter();
  const b = unionOuter();
  await a.next();
  await b.next();
  const first = await a.return(Promise.reject(9));
  const second = await b.return(Promise.reject('ready'));
  if (first.done && second.done) return first.value + second.value;
  return 'unexpected';
}
async function* nullableSource(): AsyncGenerator<number, string, boolean | null | undefined> {
  const x = yield 1;
  return x === null ? 'null' : x === undefined ? 'undefined' : String(x);
}
async function* nullableOuter(): AsyncGenerator<number, string, boolean | null | undefined> {
  return yield* nullableSource();
}
export async function nullable(): Promise<string> {
  const a = nullableOuter();
  const b = nullableOuter();
  const c = nullableOuter();
  await a.next();
  await b.next();
  await c.next();
  const first = await a.return(Promise.reject(false));
  const second = await b.return(Promise.reject(null));
  const third = await c.return(Promise.reject(undefined));
  return String(first.value) + String(second.value) + String(third.value);
}
async function* symbols(id: symbol): AsyncGenerator<number, string, symbol> {
  const x = yield 1;
  return x === id ? 'same symbol' : 'different';
}
async function* delegateSymbol(id: symbol): AsyncGenerator<number, string, symbol> {
  return yield* symbols(id);
}
async function* bigints(): AsyncGenerator<number, string, bigint> {
  const x = yield 1;
  return String(x + 1n);
}
async function* delegateBigint(): AsyncGenerator<number, string, bigint> {
  return yield* bigints();
}
export async function otherPrimitives(): Promise<string> {
  const id: symbol = Symbol('test');
  const a = delegateSymbol(id);
  const b = delegateBigint();
  await a.next();
  await b.next();
  const first = await a.return(Promise.reject(id));
  const second = await b.return(Promise.reject(9007199254740993n));
  return String(first.value) + String(second.value);
}
`, ['success', 'failure', 'numeric', 'object', 'mixed', 'nullable', 'otherPrimitives']);
});

test('async iteration places cleanup jobs correctly when return is absent', async t => {
  await compare(t, LOG + `
async function ticks(log: Log): Promise<void> {
  for (let i = 1; i <= 5; i++) { await 0; log.put('t' + i); }
}
function sync(): IterableIterator<number> {
  return {
    next(): IteratorResult<number> { return { value: 1, done: false }; },
    [Symbol.iterator]() { return this; }
  };
}
function source(): AsyncIterableIterator<number> {
  return {
    async next(): Promise<IteratorResult<number>> { return { value: 2, done: false }; },
    [Symbol.asyncIterator]() { return this; }
  };
}
async function* delegate(log: Log, mode: number): AsyncGenerator<number, string> {
  try {
    if (mode === 0) yield* source();
    else if (mode === 1) yield* sync();
    else yield* [3, 4];
    return 'end';
  } finally { log.put('cleanup'); }
}
async function close(mode: number): Promise<string> {
  const log = new Log();
  const it = delegate(log, mode);
  await it.next();
  const clock = ticks(log);
  const pending = it.return('stop');
  const queued = it.next();
  const end = await pending;
  if (end.done) log.put('returned ' + end.value);
  await queued;
  log.put('drained');
  await clock;
  return log.text;
}
export async function fromAsync(): Promise<string> { return close(0); }
export async function fromSync(): Promise<string> { return close(1); }
export async function fromArray(): Promise<string> { return close(2); }
export async function loopBreak(): Promise<string> {
  const log = new Log();
  for await (const n of sync()) {
    log.put('got ' + n);
    void ticks(log);
    break;
  }
  log.put('left');
  await 0;
  return log.text;
}
export async function typedBreak(): Promise<string> {
  const log = new Log();
  const it: IterableIterator<number, string> = {
    next(): IteratorResult<number, string> { return { done: false, value: 7 }; },
    [Symbol.iterator]() { return this; }
  };
  for await (const n of it) {
    log.put('typed ' + n);
    void ticks(log);
    break;
  }
  log.put('left');
  await 0;
  return log.text;
}
export async function withReturn(): Promise<string> {
  const log = new Log();
  const it: IterableIterator<number, string> = {
    next(): IteratorResult<number, string> { return { done: false, value: 7 }; },
    return(): IteratorResult<number, string> { log.put('close'); return { done: true, value: 'closed' }; },
    [Symbol.iterator]() { return this; }
  };
  for await (const n of it) {
    log.put('typed ' + n);
    void ticks(log);
    break;
  }
  log.put('left');
  await 0;
  return log.text;
}
export async function reuse(): Promise<string> {
  const log = new Log();
  const it = [1, 2, 3, 4].values();
  for (const n of it) { log.put('sync ' + n); break; }
  for await (const n of it) { log.put('async ' + n); break; }
  for (const n of it) log.put('remaining ' + n);
  const promises = [Promise.reject<number>('bad'), Promise.resolve(5)].values();
  try {
    for await (const n of promises) log.put('unexpected ' + n);
  } catch (e) { log.put(String(e)); }
  for await (const n of promises) log.put('after rejection ' + n);
  return log.text;
}
`, ['fromAsync', 'fromSync', 'fromArray', 'loopBreak', 'typedBreak', 'withReturn', 'reuse']);
});

test('async iterator literal methods can throw before returning a promise', async t => {
  await compare(t, LOG + `
function feed(log: Log, mode: number): AsyncIterableIterator<number> {
  let n = 0;
  return {
    next(): Promise<IteratorResult<number>> {
      log.put('next');
      queueMicrotask(() => log.put('tick'));
      if (mode === 1) throw new Error('sync next');
      if (mode === 2) return Promise.reject(new Error('async next'));
      return Promise.resolve({ done: false, value: ++n });
    },
    return: (): Promise<IteratorResult<number>> => {
      log.put('close');
      queueMicrotask(() => log.put('tick close'));
      if (mode === 3) throw new Error('sync close');
      if (mode === 4) return Promise.reject(new Error('async close'));
      return Promise.resolve({ done: true, value: undefined });
    },
    [Symbol.asyncIterator]() { return this; }
  };
}
async function* delegate(log: Log): AsyncGenerator<number, void> {
  try { yield* feed(log, 1); } catch (e) { log.put('delegate ' + String(e)); }
}
export async function trace(): Promise<string> {
  const log = new Log();
  for (let i = 0; i < 5; i++) {
    try {
      for await (const x of feed(log, i)) { log.put('value' + x); break; }
    } catch (e) { log.put(String(e)); }
    log.put('after');
    await 0;
  }
  try {
    for await (const x of feed(log, 3)) throw new Error('body' + x);
  } catch (e) { log.put(String(e)); }
  try { feed(log, 1).next(); } catch (e) { log.put('direct ' + String(e)); }
  await delegate(log).next();
  return log.text;
}
`, ['trace']);
});

test('async iterator literals receive sent and return values directly and through yield*', async t => {
  await compare(t, LOG + `
function feed(log: Log): AsyncIterableIterator<number, string, number | undefined> {
  return {
    async next(n = 12): Promise<IteratorResult<number, string>> {
      log.put('next ' + n);
      await 0;
      return { done: false, value: n + 1 };
    },
    return: (s?: string): Promise<IteratorResult<number, string>> => {
      log.put('close ' + String(s));
      return Promise.resolve({ done: true, value: s ?? 'default' });
    },
    [Symbol.asyncIterator]() { return this; }
  };
}
async function* delegate(log: Log): AsyncGenerator<number, string, number> {
  return yield* feed(log);
}
export async function trace(): Promise<string> {
  const log = new Log();
  const source = feed(log);
  const first = await source.next(0);
  if (!first.done) log.put('direct ' + first.value);
  for await (const x of source) { log.put('loop ' + x); break; }
  const it = delegate(log);
  await it.next();
  const step = await it.next(4);
  if (!step.done) log.put('sent ' + step.value);
  const end = await it.return('end');
  if (end.done) log.put('done ' + end.value);
  return log.text;
}
`, ['trace']);
});

test('async yield* awaits custom throw handlers and preserves rethrown reasons', async t => {
  await compare(t, LOG + `
function feed(log: Log): AsyncIterableIterator<string, string> {
  return {
    async next(): Promise<IteratorResult<string, string>> { return { done: false, value: 'next' }; },
    throw: async (reason: unknown): Promise<IteratorResult<string, string>> => {
      log.put('throw ' + String(reason));
      await 0;
      if (typeof reason === 'number') return { done: false, value: 'again ' + reason };
      if (reason instanceof Error) return { done: true, value: reason.message };
      throw reason;
    },
    async return(): Promise<IteratorResult<string, string>> { throw new Error('unexpected close'); },
    [Symbol.asyncIterator]() { return this; }
  };
}
async function* outer(log: Log): AsyncGenerator<string, string> {
  return 'done ' + (yield* feed(log));
}
async function* fromSync(): AsyncGenerator<string, void> {
  const iter: IterableIterator<string> = {
    next(): IteratorResult<string> { return { done: false, value: 'next' }; },
    throw(): IteratorResult<string> { return { done: false, value: 'recovered' }; },
    [Symbol.iterator]() { return this; }
  };
  yield* iter;
}
export async function trace(): Promise<string> {
  const log = new Log();
  const it = outer(log);
  await it.next();
  const pending = it.throw(7);
  queueMicrotask(() => log.put('tick'));
  log.put((await pending).value);
  log.put((await it.next()).value);
  log.put((await it.throw(new Error('end'))).value);
  const other = outer(log);
  await other.next();
  try { await other.throw(false); } catch (e) { log.put(typeof e + String(e)); }
  const sync = fromSync();
  await sync.next();
  const recovered = await sync.throw(9);
  if (!recovered.done) log.put(recovered.value);
  return log.text;
}
`, ['trace']);
});

test('class async iterator factories delegate and close with their original receiver', async t => {
  await compare(t, LOG + `
class Sequence {
  constructor(public log: Log) {}
  async *[Symbol.asyncIterator](): AsyncGenerator<number, string, number | undefined> {
    try {
      this.log.put('start');
      const sent = yield 4;
      return 'end' + String(sent);
    } finally { await 0; this.log.put('closed'); }
  }
}
async function* delegate(log: Log): AsyncGenerator<number, string, number> {
  return yield* new Sequence(log);
}
export async function trace(): Promise<string> {
  const log = new Log();
  const it = delegate(log);
  const first = it.next();
  const last = it.next(7);
  log.put('queued');
  log.put(String((await first).value));
  log.put(String((await last).value));
  for await (const x of new Sequence(log)) { log.put('loop' + x); break; }
  return log.text;
}
`, ['trace']);
});

test('class async iterator methods observe queue order and awaited cleanup failures', async t => {
  await compare(t, LOG + `
class Cursor {
  n = 0;
  constructor(public log: Log, public fail: boolean) {}
  async next(by = 1): Promise<IteratorResult<number, string>> {
    this.n += by;
    this.log.put('next' + this.n);
    await 0;
    return { value: this.n, done: false };
  }
  async return(label = 'break'): Promise<IteratorResult<number, string>> {
    this.log.put(label + this.n);
    await 0;
    if (this.fail) throw new Error('cleanup failed');
    this.log.put('closed');
    return { value: 'done', done: true };
  }
}
class Feed {
  constructor(public log: Log, public fail: boolean) {}
  [Symbol.asyncIterator](): Cursor {
    this.log.put('open');
    return new Cursor(this.log, this.fail);
  }
}
async function* delegate(log: Log, fail: boolean): AsyncGenerator<number, string | undefined, number> {
  try { return yield* new Feed(log, fail); }
  finally { log.put('finally'); }
}
async function run(fail: boolean): Promise<string> {
  const log = new Log();
  const it = delegate(log, fail);
  const first = it.next();
  const second = it.next(3);
  const last = it.return('stop');
  log.put('queued');
  await 0;
  log.put('tick');
  log.put(String((await first).value));
  log.put(String((await second).value));
  try { log.put(String((await last).value)); }
  catch (e) { log.put((e as Error).message); }
  for await (const x of new Feed(log, false)) { log.put('loop' + x); break; }
  return log.text;
}
export async function success(): Promise<string> { return run(false); }
export async function failure(): Promise<string> { return run(true); }
`, ['success', 'failure']);
});

test('async yield* calls a class iterator factory once and forwards throw to the same instance', async t => {
  await compare(t, LOG + `
class Feed {
  n = 0;
  constructor(public log: Log, public fail: boolean) {}
  [Symbol.asyncIterator]() {
    this.log.put('factory');
    if (this.fail) throw new Error('open failed');
    return this;
  }
  async next(): Promise<IteratorResult<number>> {
    this.n++;
    this.log.put('next' + this.n);
    return { done: false, value: this.n };
  }
  async throw(): Promise<IteratorResult<number>> {
    this.log.put('throw' + this.n);
    await 0;
    return { done: true, value: undefined };
  }
}
async function* delegate(feed: Feed): AsyncGenerator<number, void> {
  try { yield* feed; }
  finally { feed.log.put('finally'); }
}
export async function trace(): Promise<string> {
  const log = new Log();
  const feed = new Feed(log, false);
  const it = delegate(feed);
  await it.next();
  const result = it.throw('stop');
  log.put('sent');
  await result;
  log.put('count' + feed.n);
  const failed = delegate(new Feed(log, true)).next();
  log.put('requested');
  try { await failed; } catch (e) { log.put((e as Error).message); }
  return log.text;
}
`, ['trace']);
});

test('delegated class throw reasons select defaults only for undefined and await cleanup in order', async t => {
  await compare(t, LOG + `
function fallback(log: Log): string { log.put('default'); return 'fallback'; }
class Feed {
  n = 0;
  constructor(public log: Log) {}
  [Symbol.asyncIterator]() { return this; }
  async next(): Promise<IteratorResult<number>> {
    return { done: false, value: ++this.n };
  }
  async throw(reason: unknown = fallback(this.log)): Promise<IteratorResult<number>> {
    this.log.put('throw ' + typeof reason + ' ' + String(reason));
    await 0;
    if (reason === 'fail') throw new Error('handler failed');
    this.log.put('recover');
    return { done: false, value: ++this.n };
  }
  async return(): Promise<IteratorResult<number>> {
    this.log.put('closing');
    await 0;
    throw new Error('cleanup failed');
  }
}
async function* delegate(log: Log): AsyncGenerator<number, void> {
  try { yield* new Feed(log); }
  finally { log.put('finally'); }
}
export async function trace(): Promise<string> {
  const log = new Log();
  const it = delegate(log);
  await it.next();
  await it.throw(undefined);
  await it.throw(null);
  await it.throw(false);
  await it.throw(0);
  await it.throw(new TypeError('wrong'));
  await it.throw(15n);
  await it.throw(Symbol('token'));
  const first = it.throw('resume');
  const last = it.return();
  log.put('queued');
  await 0;
  log.put('tick');
  log.put(String((await first).value));
  try { await last; } catch (e) { log.put((e as Error).message); }
  const failed = delegate(log);
  await failed.next();
  const rejected = failed.throw('fail');
  const done = failed.next();
  log.put('requested');
  try { await rejected; } catch (e) { log.put(String((e as Error).message)); }
  log.put(String((await done).done));
  return log.text;
}
`, ['trace']);
});

test('delegated class throw handlers see the original object and rethrow its changed value', async t => {
  await compare(t, LOG + `
class Cursor {
  async next(): Promise<IteratorResult<number>> { return { done: false, value: 1 }; }
}
class Feed extends Cursor {
  constructor(public log: Log, public expected: unknown) { super(); }
  [Symbol.asyncIterator]() { return this; }
  async throw(reason: any): Promise<IteratorResult<number>> {
    this.log.put('same ' + String(reason === this.expected));
    await 0;
    const data = reason as Record<string, unknown>;
    data.count = (data.count as number) + 1;
    throw reason;
  }
}
async function* delegate(feed: Feed): AsyncGenerator<number, void> {
  try { yield* feed; }
  finally { feed.log.put('finally'); }
}
export async function trace(): Promise<string> {
  const log = new Log();
  const reason: unknown = { count: 5 };
  const it = delegate(new Feed(log, reason));
  await it.next();
  const result = it.throw(reason);
  log.put('queued');
  try { await result; }
  catch (e) { log.put('caught ' + String(e === reason)); }
  log.put('count' + (reason as { count: number }).count);
  return log.text;
}
`, ['trace']);
});

test('unsupported async forms fail closed', t => {
  rejects(t, `class Feed {
    [Symbol.asyncIterator]() { return this; }
    async next(): Promise<IteratorResult<number>> { return { done: false, value: 1 }; }
    async throw(reason: string): Promise<IteratorResult<number>> { return { done: false, value: reason.length }; }
  }
  export async function* items(): AsyncGenerator<number, void> { yield* new Feed(); }`,
  /throw\(\) parameter must be unknown or any/u);
  rejects(t, `class Feed {
    [Symbol.asyncIterator]() { return this; }
    async next(): Promise<IteratorResult<number>> { return { done: false, value: 1 }; }
    async return(): Promise<IteratorResult<number, string>> { return { done: true, value: 'closed' }; }
  }
  export async function* items(): AsyncGenerator<number, void> { yield* new Feed(); }`,
  /return\(\) must return a promise of the same IteratorResult as next\(\)/u);
  rejects(t, `export function feed(): AsyncIterableIterator<number> {
    return {
      async next(n = 1): Promise<IteratorResult<number>> { return { value: n, done: false }; },
      [Symbol.asyncIterator]() { return this; }
    };
  }`, /declare the iterator's TNext type/u);
  rejects(t, `function feed(): AsyncIterableIterator<number> {
  return { async next(): Promise<IteratorResult<number>> { return { value: 1, done: false }; },
    [Symbol.asyncIterator]() { console.log('side effect'); return this; } };
}
export async function f(): Promise<number> { let t = 0; for await (const x of feed()) t += x; return t; }`, /asyncIterator.*must return this/u);
  rejects(t, `export async function f(): Promise<number> {
  const xs = [1];
  let total = 0;
  for await (const x of xs) { total += x; xs.push(x); }
  return total;
}`, /for await over an array keeps a copy of xs, which changes later/u);
  rejects(t, `export async function f(): Promise<string> {
  const channel = new MessageChannel();
  return typeof channel;
}`, /MessageChannel is not provided by the host platform layer/u);
  rejects(t, `export function f(): void { requestIdleCallback(() => {}); }`, /requestIdleCallback is unsupported/u);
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
export async function f(): Promise<number> { return await t; }`, /t is declared without an implementation/u);
});

// An async function owns a copy of a Uint8Array argument; assigning the parameter again
// (ole2's `aesCbcDecryptRaw` padding `data = padded`) rebinds that copy, and the caller's bytes
// stay as they were.
test('Promise.resolve retains the byte array across mutation and repeated awaits', async t => {
  await compare(t, `
    export async function bytes(): Promise<string> {
      const data = new Uint8Array([11, 22]);
      const pending = Promise.resolve(data);
      data[0] = 44;
      const first = await pending;
      const before = first.join(',');
      first[1] = 99;
      const second = await pending;
      return [before, second.join(','), String(first === second), String(data === second)].join('/');
    }
  `, ['bytes']);
});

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
  // Reassigned in the loop the view is taken in, the view still shows the bytes it was taken of.
  await compare(t, `export async function f(): Promise<string> {
  let data = Uint8Array.of(1, 2, 3);
  const out: string[] = [];
  for (let i = 0; i < 2; i++) {
    const last = data.subarray(1);
    out.push(last.join(','));
    data = Uint8Array.of(7, 8);
    out.push(last.join(','));
  }
  return out.join('|') + data.join();
}`, ['f']);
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
  // Reassigned in the loop the view is taken in, the view still shows the bytes it was taken of.
  await compare(t, `export async function f(): Promise<string> {
  let data = Uint8Array.of(1, 2, 3);
  const out: string[] = [];
  for (let i = 0; i < 2; i++) {
    const last = data.subarray(1);
    out.push(last.join(','));
    data = Uint8Array.of(7, 8);
    out.push(last.join(','));
  }
  return out.join('|') + data.join();
}`, ['f']);
});


test('bare return and fallthrough in adopting async functions and callbacks match Node', async t => {
  await compare(t, `/// <reference lib="esnext.promise" />\n` + LOG + `
async function ticks(log: Log): Promise<void> {
  for (let i = 1; i <= 5; i++) { await 0; log.put('t' + i); }
}
async function maybeNum(mode: number, log: Log): Promise<number | undefined> {
  if (mode === 0) return Promise.resolve<number | undefined>(42);
  if (mode === 1) {
    try { return; } finally { log.put('fin'); }
  }
  if (mode === 2) return 7;
}
async function maybeVoid(mode: number): Promise<void> {
  if (mode === 0) return Promise.resolve();
  if (mode === 1) return;
  if (mode === 2) return undefined;
}
async function maybeNullish(mode: number): Promise<number | null | undefined> {
  if (mode === 0) return Promise.resolve<number | null | undefined>(5);
  if (mode === 1) return null;
  if (mode === 2) return;
}
function tag(v: number | null | undefined): string {
  return v === null ? 'null' : v === undefined ? 'undef' : String(v);
}
export async function bareReturns(): Promise<string> {
  const out: string[] = [];
  for (let m = 0; m < 4; m++) {
    const log = new Log();
    const clock = ticks(log);
    const p = maybeNum(m, log);
    p.then(v => log.put('num=' + tag(v)));
    await clock;
    out.push(log.text);
  }
  for (let m = 0; m < 4; m++) {
    const log = new Log();
    const clock = ticks(log);
    maybeVoid(m).then(() => log.put('void'));
    await clock;
    out.push(log.text);
  }
  const nullish: string[] = [];
  for (let m = 0; m < 4; m++) nullish.push(tag(await maybeNullish(m)));
  out.push(nullish.join(','));
  const thenLog = new Log();
  const thenClock = ticks(thenLog);
  Promise.resolve(1).then((n): Promise<number | undefined> | number | undefined => {
    if (n > 1) return Promise.resolve<number | undefined>(n);
    return;
  }).then(v => thenLog.put('then=' + tag(v)));
  Promise.try((flag: boolean): Promise<number | undefined> | number | undefined => {
    if (flag) return Promise.resolve<number | undefined>(9);
    return;
  }, false).then(v => thenLog.put('try=' + tag(v)));
  await thenClock;
  out.push(thenLog.text);
  return out.join(' | ');
}`, ['bareReturns']);
});

test('Promise.withResolvers supports defaults, duplicate bindings and string keys', async t => {
  await compare(t, `/// <reference lib="es2024.promise" />\n` + LOG + `
function fallbackPromise(log: Log): Promise<number> {
  log.put('default-promise');
  return Promise.resolve(-1);
}
export async function destructured(): Promise<string> {
  const log = new Log();
  const {
    promise: p1 = fallbackPromise(log),
    promise: p2,
    resolve: r1 = (_v: number | PromiseLike<number>) => { log.put('default-resolve'); },
    resolve: r2,
    reject: j1 = (_e?: unknown) => { log.put('default-reject'); },
    reject: j2,
  } = Promise.withResolvers<number>();
  const same = p1 === p2;
  r1(10);
  r2(20);
  j1('ignored');
  j2('also ignored');
  const v1 = await p1;
  const v2 = await p2;

  const { 'promise': ps, "resolve": rs, ['reject']: js } = Promise.withResolvers<string>();
  js('boom');
  rs('late');
  const err = await ps.then(s => 'ok:' + s, e => 'err:' + String(e));

  const { 'promise': pu, 'resolve': ru } = Promise.withResolvers<number | undefined>();
  ru(undefined);
  const u = await pu;

  const { promise: pq, resolve: rq } = Promise.withResolvers<void>();
  queueMicrotask(rq);
  await pq;

  return [
    log.text || 'none',
    String(same),
    String(v1),
    String(v2),
    err,
    u === undefined ? 'undef' : String(u),
    'void-ok',
  ].join('|');
}`, ['destructured']);
});

test('no-op finally preserves fulfillment, rejection and Node job order', async t => {
  await compare(t, LOG + `
async function ticks(log: Log): Promise<void> {
  for (let i = 1; i <= 4; i++) { await 0; log.put('t' + i); }
}
export async function miscPromises(): Promise<string> {
  const log = new Log();
  const clock = ticks(log);
  Promise.resolve(3).finally().then(v => log.put('f1=' + v));
  Promise.resolve(4).finally(undefined).then(v => log.put('f2=' + v));
  Promise.reject('bad').finally(null).catch(e => log.put('f3=' + String(e)));
  await clock;
  return log.text;
}`, ['miscPromises']);
});

// `catch` (or `then(undefined, h)`) whose handler returns another type makes a promise of the union:
// the fulfillment passes on, in the same reaction, as the wider value.
test('catch and then with a handler of another result type pass the value on', async t => {
  await compareAwaited(t, `
async function load(n: number): Promise<string> { if (n === 0) throw new Error('boom'); return 'ok' + n; }
const log: string[] = [];
export async function caught(): Promise<string> {
  const a = await load(0).catch((err: Error) => err.message.length);
  const b = await load(0).then(undefined, (err: Error) => err.message.length);
  const c = await load(1).then(s => s.length);
  const d = await load(2).catch((err: Error) => err.message.length);
  const e = await load(3).then(undefined, (err: Error) => err.message.length);
  const f = await load(0).then(s => s.length, (err: Error) => err.message);
  queueMicrotask(() => log.push('m1'));
  const p = load(5).catch(() => 0).then(v => { log.push('then ' + typeof v); return v; });
  queueMicrotask(() => log.push('m2'));
  await p;
  return [a, b, c, d, e, f].map(x => typeof x + ':' + String(x)).join(',') + ' ' + log.join(',');
}
`, ['caught']);
});

// A handler that is async or returns a promise of a narrower value than the derived promise
// holds: the derived promise adopts the handler's promise with the spec's jobs (two after it
// settles), and its value passes on as the wider value. Async functions returning a narrower
// promise from a catch clause adopt it the same way.
test('catch and then handlers returning promises of another type adopt them with Node job order', async t => {
  await compareAwaited(t, `
async function load(fail: boolean): Promise<string> { if (fail) throw new Error('bad'); return 'ok'; }
async function slow(n: number): Promise<number> { await null; await null; return n; }
function ticks(log: string[], tag: string): void {
  Promise.resolve().then(() => log.push(tag + '1')).then(() => log.push(tag + '2')).then(() => log.push(tag + '3')).then(() => log.push(tag + '4')).then(() => log.push(tag + '5')).then(() => log.push(tag + '6'));
}
export async function a(): Promise<string> {
  const log: string[] = [];
  const p = load(true).catch(async (e: Error) => e.message.length);
  ticks(log, 'a');
  log.push(String(await p));
  const q = load(false).then(undefined, (e: Error) => Promise.resolve(e.message.length));
  ticks(log, 'b');
  log.push(String(await q));
  const r = load(true).then(s => s, (e: Error) => slow(e.message.length));
  ticks(log, 'c');
  log.push(String(await r));
  const s = load(true).catch(async (e: Error): Promise<number> => { await null; throw new Error('again ' + e.message); });
  ticks(log, 'd');
  try { await s; } catch (e) { log.push((e as Error).message); }
  const u = load(true).catch((e: Error) => { if (e.message === 'x') return Promise.resolve(1); return slow(2); });
  ticks(log, 'e');
  log.push(String(await u));
  const v = load(false).catch(async () => 7);
  ticks(log, 'f');
  log.push(String(await v));
  const w = load(true).then(async s => s.length > 1, async (e: Error) => e.message);
  ticks(log, 'g');
  log.push(String(await w));
  return log.join(' ');
}
async function tried(fail: boolean): Promise<string | number> {
  try { return await load(fail); } catch (e) { return slow(5); }
}
export async function b(): Promise<string> {
  const log: string[] = [];
  const p = tried(true);
  ticks(log, 'h');
  log.push(String(await p));
  return log.join(' ');
}
`, ['a', 'b']);
});

// `await p` of a `Promise<T> | undefined` (or `| null`) awaits the promise when it is set, so a
// rejection throws into the catch clause; otherwise it gives the empty value. Either takes one job.
test('awaiting an optional promise awaits it when it is set', async t => {
  await compareAwaited(t, `
const log: string[] = [];
class Kept {
  static failed?: Promise<void>;
  static value?: Promise<number>;
}
function tick(name: string): void { queueMicrotask(() => log.push(name)); }
async function step(label: string, p: Promise<number> | undefined): Promise<void> {
  tick(label + ' t1');
  Promise.resolve().then(() => log.push(label + ' a')).then(() => log.push(label + ' b')).then(() => log.push(label + ' c'));
  const v = await p;
  log.push(label + ' got ' + String(v));
}
export async function optional(): Promise<string> {
  try { await Kept.failed; log.push('undefined passes'); } catch (e) { log.push('caught ' + String(e)); }
  Kept.failed = Promise.reject(new Error('bad'));
  try { await Kept.failed; log.push('not caught'); } catch (e) { log.push('caught ' + (e as Error).message); }
  Kept.value = Promise.resolve(7);
  const v = await Kept.value;
  log.push('value ' + String(v));
  await step('def', Promise.resolve(3));
  await step('undef', undefined);
  return log.join(',');
}
class K { static p: Promise<number> | null = null; }
export async function nulls(): Promise<string> {
  const a = await K.p;
  K.p = Promise.resolve(2);
  const b = await K.p;
  return String(a) + ' ' + String(b);
}
`, ['optional', 'nulls']);
});
