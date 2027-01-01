// Asynchronous work a synchronous export starts (docs/language/async.md#running-a-program): the
// call runs its body, then every tick, job, timer and host operation it led to, as a Node.js
// process does that imports the module and calls the function. Each program's standard output and
// exit status are compared with Node.js's.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { rejects, success, workspace } from './support/compare.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const lines = text => text.replace(/\r\n/gu, '\n');

async function converted(t, source, { modules = {}, options = [], commonjs = false } = {}) {
  const space = workspace(t);
  const entry = commonjs ? 'entry.cts' : 'entry.ts';
  space.write(entry, source);
  for (const [path, text] of Object.entries(modules)) space.write(path, text);
  if (commonjs) {
    space.write('package.json', '{"type":"commonjs"}');
    space.write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', strict: true, module: 'NodeNext',
      moduleResolution: 'NodeNext', types: ['node'], typeRoots: [join(repository, 'node_modules', '@types')] } }));
  }
  const bundle = commonjs ? 'bundle.cjs' : 'bundle.mjs';
  await build({ absWorkingDir: space.root, entryPoints: [entry], outfile: bundle, bundle: true,
    platform: 'node', format: commonjs ? 'cjs' : 'esm', logLevel: 'silent' });
  success(frontEnd(space.root, ['--project', 'tsconfig.json', '--input', entry, '--output', 'generated.rs',
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : []), ...options]));
  assert.ok(!existsSync(join(space.root, 'generated.deps.toml'))
    || !/^\[dependencies\]/mu.test(space.read('generated.deps.toml')), 'no crates');
  return { space, bundle };
}

function built(space, main) {
  space.write('main.rs', main);
  const executable = join(space.root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(space.run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  return () => space.run(executable, []);
}

const HOST = `#[allow(dead_code, unused_imports)]
mod generated;
trait Show { fn show(self, name: &str); }
impl Show for () { fn show(self, _: &str) {} }
impl Show for f64 { fn show(self, name: &str) { println!("{name}: {self}") } }
impl Show for bool { fn show(self, name: &str) { println!("{name}: {self}") } }
impl Show for Vec<u16> { fn show(self, name: &str) { println!("{name}: {}", String::from_utf16_lossy(&self)) } }
impl<T: Show> Show for Option<T> { fn show(self, name: &str) { if let Some(value) = self { value.show(name) } } }
impl<T: Show, E: std::fmt::Display> Show for Result<T, E> {
    fn show(self, name: &str) { match self { Ok(value) => value.show(name), Err(error) => println!("{name}: <{error}>") } }
}
`;

// Runs the program in Node.js and compiled. `calls` are the exports called in turn, each once
// the work of the one before is done; their results print after that work, as a Rust host sees
// them. `node` and `rust` replace the calls for programs that need other ones.
async function asNode(t, source, { calls = ['main'], status = 0, stderr = [], node, rust, ...rest } = {}) {
  const { space, bundle } = await converted(t, source, rest);
  space.write('show.mjs', `import * as app from './${bundle}';
const idle = () => new Promise(resolve => { setTimeout(() => {}, 0); process.once('beforeExit', resolve); });
const show = async (name, call) => {
  let line;
  try { const value = await call(); if (value !== undefined) line = name + ': ' + value; } catch (error) { line = name + ': <' + error.name + ': ' + error.message + '>'; }
  if (${calls.length + (node ? 1 : 0)} > 1 || line) await idle();
  if (line) console.log(line);
};
${node ?? calls.map(name => `await show('${name}', () => app.${name}());`).join('\n')}
`);
  const expected = space.run(process.execPath, ['show.mjs']);
  const generated = space.read('generated.rs');
  const run = built(space, `${HOST}#[allow(clippy::unit_arg)]
fn main() {
${rust ?? calls.map(name => `    generated::${name}().show("${name}");`).join('\n')}
${generated.includes('pub fn exit_status()') ? '    std::process::exit(generated::__tsr_host_process::exit_status());\n' : ''}}
`);
  const actual = run();
  const context = `rust: ${actual.stderr}\nnode: ${expected.stderr}`;
  assert.equal(lines(actual.stdout), lines(expected.stdout), context);
  assert.equal(actual.status, expected.status, context);
  assert.equal(expected.status, status, context);
  for (const pattern of stderr) {
    assert.match(lines(actual.stderr), pattern);
    assert.match(lines(expected.stderr), pattern);
  }
  if (!stderr.length) assert.equal(actual.stderr, '');
  return generated;
}

test('the body runs first, then ticks, jobs, timers and immediates', t => asNode(t, `
  const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
  async function work(name: string): Promise<string> {
    console.log('begin', name);
    await wait(2);
    return name.toUpperCase();
  }
  export function main(): number {
    void work('a');
    work('b').then(name => {
      console.log('then', name);
      let ticks = 0;
      const id = setInterval(() => {
        console.log('interval', ++ticks);
        if (ticks < 3) return;
        clearInterval(id);
        setTimeout((label: string) => { console.log(label); setImmediate(() => console.log('immediate')); }, 1, 'last');
      }, 1);
    });
    process.nextTick(() => console.log('tick'));
    queueMicrotask(() => { console.log('microtask'); process.nextTick(() => console.log('tick of a job')); });
    Promise.resolve(1).then(n => console.log('job', n)).finally(() => console.log('finally'));
    console.log('body done');
    return 7;
  }`));

test('a CommonJS program runs ticks before promise jobs', t => asNode(t, `
  export function main(): void {
    Promise.resolve().then(() => console.log('job'));
    process.nextTick(() => console.log('tick'));
    console.log('body');
  }`, { commonjs: true, node: `process.nextTick(() => app.default.main());`, rust: '    generated::main().show("main");' }));

test('a string a promise is made of is read again', t => asNode(t, `
  export function main(name = 'a'): void {
    void Promise.resolve(name).then(text => console.log('job', text));
    setTimeout(() => console.log('timer', name), 1);
    console.log(name);
  }`, { rust: '    generated::main(None).show("main");' }));

test('rejections are handled, or end the program with status 1', async t => {
  await asNode(t, `
    class LoadError extends Error { constructor(readonly code: number) { super('load ' + code); this.name = 'LoadError'; } }
    async function load(code: number): Promise<string> { await null; if (code > 0) throw new LoadError(code); return 'loaded'; }
    const report = (error: unknown): void => console.log('caught', error instanceof LoadError ? error.code : 'other');
    export function main(): void {
      load(3).catch(report);
      load(0).then(text => console.log(text)).catch(report).finally(() => console.log('done'));
      void (async () => { try { await load(4); } catch (error) { console.log(error instanceof LoadError ? error.message : 'other'); } finally { console.log('cleaned up'); } })();
    }`);
  await asNode(t, `
    export function main(): string {
      setTimeout(() => console.log('never'), 50);
      setTimeout(() => { void Promise.reject(new TypeError('late')); }, 1);
      process.nextTick(() => console.log('tick'));
      return 'sync';
    }`, { status: 1, stderr: [/TypeError: late/u] });
  await asNode(t, `
    export function main(): void {
      setTimeout(() => { console.log('timer'); throw new RangeError('in a timer'); }, 1);
      setTimeout(() => console.log('never'), 50);
    }`, { status: 1, stderr: [/RangeError: in a timer/u] });
});

test('an error of the body reaches the caller, and what is pending still runs', t => asNode(t, `
  export function main(): number {
    Promise.resolve().then(() => console.log('job'));
    setTimeout(() => console.log('timer'), 1);
    throw new TypeError('bad');
  }
  export function other(fail = false): string {
    try { if (!fail) setTimeout(() => console.log('second'), 1); return 'ok'; } finally { queueMicrotask(() => console.log('from finally')); }
  }`, { calls: ['main', 'main'], node: `await show('main', () => app.main()); await show('other', () => app.other());`,
  rust: `    generated::main().show("main");\n    generated::other(None).show("other");` }));

test('process.exit, exitCode and the exit events', async t => {
  await asNode(t, `
    export function main(): void {
      process.on('beforeExit', code => console.log('beforeExit', code));
      process.on('exit', code => console.log('exit', code));
      Promise.resolve().then(() => { process.exitCode = 4; });
    }`, { status: 4 });
  await asNode(t, `
    export function main(): void {
      process.on('exit', code => console.log('exit', code));
      setTimeout(() => console.log('never'), 30);
      setTimeout(() => { console.log('leaving'); process.exit(3); }, 1);
    }`, { status: 3 });
  await asNode(t, `
    let rounds = 0;
    export function main(): void {
      process.on('beforeExit', () => { if (rounds++ < 2) setTimeout(() => console.log('round', rounds), 1); });
    }`);
});

test('exports called in turn share timers, state and ids', t => asNode(t, `
  class Cache { hits = 0; timer: ReturnType<typeof setInterval> | undefined; }
  const cache = new Cache();
  export function start(): void {
    cache.timer = setInterval(() => { cache.hits++; }, 2);
    cache.timer.unref();
    setTimeout(() => console.log('background'), 5).unref();
    console.log('started');
  }
  export async function wait(): Promise<string> {
    const before = cache.hits;
    await new Promise<void>(resolve => setTimeout(resolve, 40));
    return cache.hits > before ? 'swept' : 'idle';
  }
  export function stop(): void { clearInterval(cache.timer); setTimeout(() => console.log('stopped'), 1); }
  export function count(): boolean { return cache.hits > 0; }`, { calls: ['start', 'wait', 'stop', 'wait', 'count'] }));

test('classes, getters, statics, constructors and namespaces', async t => {
  const generated = await asNode(t, `
    import { Service, helper } from './service.js';
    export namespace Jobs {
      export function go(n: number): number { setTimeout(() => console.log('namespace', n), 1); return n + 1; }
    }
    export class Clock {
      private seen = 0;
      constructor(readonly at: number) { queueMicrotask(() => { this.seen = at; console.log('made', at); }); }
      get late(): number { process.nextTick(() => console.log('got')); return this.seen; }
      static of(at: number): Clock { return new Clock(at); }
      restart(): this { void Promise.resolve().then(() => console.log('restarted', this.at)); return this; }
      plain(): number { return this.at * 2; }
    }
    export function main(): string {
      const clock = Clock.of(3).restart();
      const service = new Service(n => console.log('got', n));
      service.request(4);
      helper();
      return Jobs.go(1) + ' ' + clock.late + ' ' + clock.plain();
    }`, {
    modules: { 'service.ts': `
      export function helper(): void { queueMicrotask(() => console.log('helper')); }
      export class Service {
        constructor(private readonly reply: (n: number) => void) {}
        request(n: number): void { void this.run(n); }
        private async run(n: number): Promise<void> { await null; this.reply(n * 2); }
      }` },
    calls: ['main'],
    node: `await show('main', () => app.main());
      let clock; await show('clock', () => { clock = new app.Clock(5); });
      await show('late', () => clock.late); await show('restart', () => { clock.restart(); }); await show('plain', () => clock.plain());`,
    rust: `    generated::main().show("main");
      let clock = generated::clock_new(5.0);
      generated::clock_get_late(&clock).show("late");
      let _ = generated::clock_restart(&clock);
      generated::clock_plain(&clock).show("plain");`,
  });
  // A method that starts nothing is emitted as before.
  assert.doesNotMatch(generated, /__tsr_async_clock_plain/u);
});

test('functions the host holds run what they start', t => asNode(t, `
  export function scheduler(name: string): (n: number) => number {
    let calls = 0;
    return n => {
      calls++;
      setTimeout(() => console.log(name, n, calls), 1);
      return calls;
    };
  }
  export function* steps(): Generator<number, void, unknown> {
    queueMicrotask(() => console.log('first step'));
    yield 1;
    setTimeout(() => console.log('second step'), 1);
    yield 2;
  }`, {
  node: `const f = app.scheduler('job');
    await show('f', () => f(1)); await show('f', () => f(2));
    const g = app.steps();
    await show('next', () => g.next().value); await show('next', () => g.next().value);`,
  rust: `    let f = generated::scheduler("job".encode_utf16().collect::<Vec<u16>>());
    (f.0)(1.0).show("f");
    (f.0)(2.0).show("f");
    let steps = generated::steps();
    for _ in 0..2 {
        steps.next().show("next");
    }`,
}));

test('module objects, emitters and factories start work when an export calls them', t => asNode(t, `
  import { EventEmitter } from 'node:events';
  export const api = {
    sent: 0,
    async load(): Promise<string> { await null; return 'loaded ' + this.sent; },
    start(): void { this.sent++; void this.load().then(text => console.log(text)); },
  };
  function createQueue(name: string) {
    const items: string[] = [];
    let scheduled = false;
    function flush(): void { scheduled = false; console.log(name, items.join()); items.length = 0; }
    return {
      add(item: string): void { items.push(item); if (!scheduled) { scheduled = true; setTimeout(flush, 1); } },
      size: (): number => items.length,
    };
  }
  const queue = createQueue('queue');
  function createTicker(name: string) {
    let count = 0;
    const stop = (): void => { count = 0; };
    function start(): void { count++; setTimeout(() => console.log(name, count), 1); }
    return { start, stop, again: start };
  }
  const ticker = createTicker('ticker');
  ticker.stop();
  export function tick(): void { ticker.start(); ticker.again(); }
  class Poller {
    private runs = 0;
    private readonly tick = (): void => { this.runs++; console.log('poll', this.runs); if (this.runs < 3) setTimeout(() => this.tick(), 1); };
    start(): void { setTimeout(() => this.tick(), 1); }
  }
  const poller = new Poller();
  const handlers = new Map<string, (n: number) => void>();
  handlers.set('late', n => { queueMicrotask(() => console.log('late', n)); });
  const bus = new EventEmitter();
  function audit(id: number): void { void Promise.resolve().then(() => console.log('audit', id)); }
  bus.on('order', audit);
  bus.once('order', (id: number) => { setTimeout(() => console.log('mail', id), 8); });
  class Store {
    private readonly listeners = new Set<(n: number) => void>();
    private n = 0;
    subscribe(listener: (n: number) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
    bump(): void { this.n++; for (const listener of this.listeners) listener(this.n); }
  }
  const store = new Store();
  store.subscribe(n => { queueMicrotask(() => console.log('changed', n)); });
  store.subscribe(audit);
  export function changes(): void { const off = store.subscribe(n => console.log('now', n)); store.bump(); off(); store.bump(); }
  export function orders(): void { bus.emit('order', 1); bus.emit('order', 2); }
  export function main(): number {
    api.start(); queue.add('a'); queue.add('b'); handlers.get('late')?.(4);
    return queue.size();
  }
  export function poll(): void { poller.start(); }`, { calls: ['main', 'orders', 'poll', 'changes', 'tick'] }));

test('init() runs the module code first, in a run of its own', t => asNode(t, `
  import { readFileSync } from 'node:fs';
  const size = readFileSync('entry.ts', 'utf8').length;
  const settings = await Promise.resolve({ delay: 1 });
  console.log('loaded', size > 0);
  const cleanup: Array<() => void> = [];
  cleanup.push(() => { queueMicrotask(() => console.log('cleaned')); });
  export function main(): string {
    setTimeout(() => { console.log('timer', size > 0); for (const run of cleanup) run(); }, settings.delay);
    return 'sync';
  }`, { calls: ['main', 'main'] }));

test('module code that starts the work itself is still refused', async t => {
  await rejects(t, Object.entries({
    'a method of a factory object': `function make() { return { start(): void { setTimeout(() => console.log('x'), 1); } }; }
      const api = make(); api.start(); export function main(): void { api.start(); }`,
    'a function a factory returns by name': `function make() { function start(): void { setTimeout(() => console.log('x'), 1); } return { start, other: start }; }
      const api = make(); api.other(); export function main(): void { api.start(); }`,
    'a method assigned later': `const api: { start: () => void } = { start: () => {} };
      function set(): void { api.start = () => { setTimeout(() => console.log('x'), 1); }; } set(); api.start(); export function main(): void { api.start(); }`,
    'a made function assigned later': `function later(ms: number): () => void { return () => { setTimeout(() => console.log('x'), ms); }; }
      const api: { start: () => void } = { start: () => {} };
      function set(): void { api.start = later(1); } set(); api.start(); export function main(): void { api.start(); }`,
    'a destructured method': `function make() { return { start: (): void => { setTimeout(() => console.log('x'), 1); } }; }
      const { start } = make(); start(); export function main(): void { start(); }`,
    'a returned function': `function later(ms: number): (s: string) => void { return s => { setTimeout(() => console.log(s), ms); }; }
      const log = later(1); log('early'); export function main(): void { log('x'); }`,
    'a returned function, by call': `function later(ms: number): (s: string) => void { return s => { setTimeout(() => console.log(s), ms); }; }
      const log = later(1); log.call(undefined, 'early'); export function main(): void { log('x'); }`,
    'a listener': `import { EventEmitter } from 'node:events'; const bus = new EventEmitter();
      bus.on('job', (n: number) => { setTimeout(() => console.log(n), 1); }); bus.emit('job', 1);
      export function main(): void { bus.emit('job', 2); }`,
    'a stored function': `const jobs = new Map<string, () => void>(); jobs.set('a', () => { setTimeout(() => console.log('a'), 1); });
      jobs.get('a')?.(); export function main(): void { jobs.get('a')?.(); }`,
    'a function handed on': `function on(f: () => void): () => void { return f; }
      const later = on(() => { setTimeout(() => console.log('x'), 1); }); [1].forEach(later);
      export function main(): void { later(); }`,
    'a subscriber': `class Store { private readonly all: Array<() => void> = []; on(f: () => void): void { this.all.push(f); } fire(): void { for (const f of this.all) f(); } }
      const store = new Store(); store.on(() => { setTimeout(() => console.log('x'), 1); }); store.fire();
      export function main(): void { store.fire(); }`,
    'a function called through another': `function twice(f: () => void): void { [1, 2].forEach(f); }
      function work(): void { queueMicrotask(() => console.log('x')); } twice(work); export function main(): void { twice(work); }`,
    'a field function': `class Poller { readonly tick = (): void => { setTimeout(() => console.log('x'), 1); }; }
      const poller = new Poller(); poller.tick(); export function main(): void { poller.tick(); }`,
  }).map(([label, source]) => [label, source, /Node\.js runs work the module code leaves pending/u]));
});

test('an exported async function nothing settles ends with status 13', async t => {
  await asNode(t, `
    export async function main(): Promise<string> {
      process.on('exit', code => console.log('exit', code));
      setTimeout(() => console.log('timer'), 1);
      return await new Promise<string>(() => {});
    }`, { status: 13, stderr: [/Warning: Detected unsettled top-level await/u] });
  await asNode(t, `
    export async function main(): Promise<void> { process.exitCode = 7; await new Promise<void>(() => {}); }`, { status: 7 });
});

test('a Rust callback may call exports back', async t => {
  const { space } = await converted(t, `
    const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    export function start(name: string): void {
      console.log('start', name);
      setTimeout(() => console.log('timer', name), 5);
      queueMicrotask(() => console.log('job', name));
    }
    export async function load(name: string): Promise<string> { console.log('load', name); await wait(1); return name + '!'; }
    export function each(names: readonly string[], visit: (name: string) => void): number {
      setTimeout(() => console.log('timer of each'), 20);
      for (const name of names) visit(name);
      console.log('each done');
      return names.length;
    }`);
  const run = built(space, `${HOST}
    fn main() {
        let text = |text: &str| text.encode_utf16().collect::<Vec<u16>>();
        let names = [text("a"), text("b")];
        generated::each(&names, &mut |name: Vec<u16>| generated::start(name)).show("each");
        generated::each(&names[..1], &mut |name: Vec<u16>| generated::load(name).show("load")).show("each");
        generated::start(text("c"));
    }`);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  // A synchronous export runs its body only, what it starts belongs to the run in progress. An
  // async one is run until its promise settles.
  assert.deepEqual(lines(result.stdout).trim().split('\n'), ['start a', 'start b', 'each done', 'job a', 'job b',
    'timer a', 'timer b', 'timer of each', 'each: 2', 'load a', 'load: a!', 'each done', 'timer of each', 'each: 1',
    'start c', 'job c', 'timer c']);
});

test('the virtual clock runs the timers of a synchronous export at once', t => asNode(t, `
  export function main(): void {
    setTimeout(() => console.log('late'), 1500);
    setTimeout(() => { console.log('early'); setTimeout(() => console.log('nested'), 5); }, 10);
  }`, { options: ['--virtual-clock'] }));

test('programs that start nothing keep plain exports', async t => {
  const { space } = await converted(t, `
    class Counter { n = 0; next(): number { return ++this.n; } }
    const counter = new Counter();
    export function next(): number { return counter.next(); }
    export function adder(by: number): (n: number) => number { return n => n + by; }`);
  const generated = space.read('generated.rs');
  assert.doesNotMatch(generated, /mod __tsr_async|fn __tsr_async|__tsr_body/u);
});

test('exports calling a callback stay plain when only exported async functions start work', async t => {
  const each = 'export function each(names: string[], visit: (name: string) => void): number { for (const name of names) visit(name); return names.length; }';
  const main = calls => HOST + `fn main() {
    let text = |text: &str| text.encode_utf16().collect::<Vec<u16>>();
    let names = [text("a"), text("b")];
    ${calls}
  }`;
  const { space } = await converted(t, `${each}
    export async function load(name: string): Promise<string> { await null; return name + '!'; }`);
  const generated = space.read('generated.rs');
  assert.doesNotMatch(generated, /^\s*(?:self::)?__tsr_async::run_sync_in|fn __tsr_async_each/mu);
  const plain = built(space, main('generated::each(&names, &mut |name: Vec<u16>| generated::load(name).show("load")).show("each");'))();
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(lines(plain.stdout).trim().split('\n'), ['load: a!', 'load: b!', 'each: 2']);
  // A synchronous export the callback may call leaves its work to the call in progress.
  const other = await converted(t, `${each}
    export function start(name: string): void { console.log('start', name); void Promise.resolve().then(() => console.log('job', name)); }`);
  const nested = built(other.space, main('generated::each(&names, &mut |name: Vec<u16>| generated::start(name)).show("each");'))();
  assert.equal(nested.status, 0, nested.stderr);
  assert.deepEqual(lines(nested.stdout).trim().split('\n'), ['start a', 'start b', 'job a', 'job b', 'each: 2']);
});
