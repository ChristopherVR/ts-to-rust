// Module code that fails while loading (docs/language/module-data.md): the compiled program's
// `init()` runs what Node.js runs before the process ends, and nothing more. Each program is run
// as a whole, and its standard output and exit status compared with Node.js's.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { success, workspace } from './support/compare.mjs';

// The host of a compiled program: it imports it (`init()`), calls each export of `calls`, and
// ends with the status the program leaves. `after` are the calls it makes once `init()` failed.
function hostMain(rust, calls, after) {
  const init = /pub fn (init\w*)\(\)( -> )?/u.exec(rust);
  assert.ok(init, 'the program has init()');
  const status = rust.includes('pub fn exit_status()') ? 'generated::__tsr_host_process::exit_status()' : null;
  const show = name => `        println!("${name}: {}", show(generated::${name}()));`;
  const failed = [
    '        eprintln!("{error}");',
    ...after.map(name => `        eprintln!("${name}: {}", show(generated::${name}()));`),
    `        std::process::exit(${status ?? '1'});`,
  ];
  return [
    '#![deny(warnings)]',
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    ...calls.length || after.length ? [
      'fn show<E: std::fmt::Display>(result: Result<Vec<u16>, E>) -> String {',
      '    match result { Ok(units) => String::from_utf16_lossy(&units), Err(error) => format!("<{error}>") }',
      '}',
    ] : [],
    'fn main() {',
    ...init[2] ? [`    if let Err(error) = generated::${init[1]}() {`, ...failed, '    }'] : [`    generated::${init[1]}();`],
    ...calls.map(show),
    ...status ? [`    std::process::exit(${status});`] : [],
    '}',
    '',
  ].join('\n');
}

// `files`: `entry.ts` (an ES module) or `entry.cts` (CommonJS) and what it imports. `calls` are
// exports Node.js calls once it has imported the program; `status` is the exit status expected.
async function endsAsNode(t, files, { status, calls = [], after = calls, stderr } = {}) {
  const space = workspace(t);
  const commonjs = 'entry.cts' in files;
  const entry = commonjs ? 'entry.cts' : 'entry.ts';
  for (const [path, text] of Object.entries(files)) space.write(path, text);
  if (commonjs) {
    space.write('package.json', '{"type":"commonjs"}');
    space.write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', strict: true, module: 'NodeNext',
      moduleResolution: 'NodeNext', types: [] } }));
  }
  const bundle = commonjs ? 'bundle.cjs' : 'bundle.mjs';
  await build({ absWorkingDir: space.root, entryPoints: [entry], outfile: bundle, bundle: true,
    platform: 'node', format: commonjs ? 'cjs' : 'esm', logLevel: 'silent' });
  // (A static import: the program's modules are then evaluated as when it runs on its own.)
  space.write('show.mjs', `import * as app from './${bundle}';
    for (const name of ${JSON.stringify(calls)}) console.log(name + ': ' + app[name]());`);
  const node = space.run(process.execPath, [calls.length ? 'show.mjs' : bundle]);
  success(frontEnd(space.root, ['--project', 'tsconfig.json', '--input', entry, '--output', 'generated.rs',
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]));
  assert.ok(!existsSync(join(space.root, 'generated.deps.toml'))
    || !/^\[dependencies\]/mu.test(space.read('generated.deps.toml')), 'no crates');
  space.write('main.rs', hostMain(space.read('generated.rs'), calls, after));
  const executable = join(space.root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(space.run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const rust = space.run(executable, []);
  const lines = text => text.replace(/\r\n/gu, '\n');
  const context = `rust: ${rust.stderr}\nnode: ${node.stderr}`;
  assert.equal(lines(rust.stdout), lines(node.stdout), context);
  assert.equal(rust.status, node.status, context);
  if (status !== undefined) assert.equal(node.status, status, context);
  if (stderr) for (const pattern of stderr) assert.match(lines(rust.stderr), pattern);
  return { rust, node };
}

const jobs = count => `let chain: Promise<void> = Promise.resolve();
  for (let i = 1; i <= ${count}; i++) chain = chain.then(() => console.log('job', i));\n`;
const pending = `process.on('exit', code => console.log('exit', code));
  process.on('beforeExit', () => console.log('never: beforeExit'));
  process.nextTick(() => console.log('tick'));
  setImmediate(() => console.log('immediate'));
  setTimeout(() => console.log('timer'), 0);
  queueMicrotask(() => console.log('microtask'));\n`;

test('an ES module that throws while loading runs its promise jobs only', t => endsAsNode(t, {
  'entry.ts': `${pending}${jobs(9)}
    const url = process.env.TS_TO_RUST_NOT_SET;
    console.log('loading');
    if (!url) throw new Error('TS_TO_RUST_NOT_SET is required');
    console.log('never', url);
    export {};`,
}, { status: 1, stderr: [/TS_TO_RUST_NOT_SET is required/u] }));

test('a CommonJS module that throws while loading runs nothing queued', t => endsAsNode(t, {
  'entry.cts': `${pending}${jobs(3)}
    console.log('loading');
    if (!process.env.TS_TO_RUST_NOT_SET) throw new TypeError('not set');
    export {};`,
}, { status: 1, stderr: [/TypeError: not set/u] }));

test("the status of a failed load is 1, which an 'exit' listener may change", t => endsAsNode(t, {
  'entry.ts': `process.exitCode = 6;
    process.on('exit', code => { console.log('exit', code, process.exitCode); process.exitCode = 9; });
    console.log('loading', process.exitCode);
    if (Date.now() > 0) throw new Error('boom');
    export {};`,
}, { status: 9 }));

test('a failed load replaces process.exitCode', t => endsAsNode(t, {
  'entry.ts': `process.exitCode = 6;
    console.log('loading', process.exitCode);
    if (Date.now() > 0) throw new Error('boom');
    export {};`,
}, { status: 1 }));

test('an error of the second module stops the program there', t => endsAsNode(t, {
  'entry.ts': `import './first.js';
    import { value } from './second.js';
    console.log('never', value);
    export {};`,
  'first.ts': `process.on('exit', code => console.log('exit', code));
    setTimeout(() => console.log('never: timer'), 0);
    ${jobs(9)}
    console.log('first');
    export {};`,
  'second.ts': `console.log('second');
    export const value: number = Date.now();
    void Promise.reject(new Error('never reported'));
    if (value > 1) throw new TypeError('second failed');`,
}, { status: 1, stderr: [/TypeError: second failed/u] }));

test('a rejected top-level await drops the work still queued', t => endsAsNode(t, {
  'entry.ts': `const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    process.on('exit', code => console.log('exit', code));
    setTimeout(() => console.log('never: late timer'), 400);
    async function connect(): Promise<void> {
      await sleep(5);
      process.nextTick(() => console.log('never: tick'));
      ${jobs(9)}
      throw new Error('connection refused');
    }
    await connect();
    console.log('never');
    export {};`,
}, { status: 1, stderr: [/connection refused/u] }));

test('a top-level await a timer rejects runs the ticks and jobs Node.js runs', t => endsAsNode(t, {
  'entry.ts': `process.on('exit', code => console.log('exit', code));
    setTimeout(() => console.log('never: late timer'), 400);
    await new Promise<void>((_, reject) => setTimeout(() => {
      ${jobs(12)}
      reject(new Error('rejected'));
      process.nextTick(() => console.log('tick'));
    }, 5));
    export {};`,
}, { status: 1 }));

test('a rejection of an awaited dependency passes through the modules that import it', t => endsAsNode(t, {
  'entry.ts': `import { next } from './middle.js';
    console.log('never', next);
    export {};`,
  'middle.ts': `import { value } from './dependency.js';
    export const next = value + 1;`,
  'dependency.ts': `await null;
    ${jobs(12)}
    export const value: number = Date.now();
    if (value > 0) throw new Error('dependency failed');`,
}, { status: 1 }));

test('a library whose module code throws fails every export with that error', async t => {
  await endsAsNode(t, {
    'entry.ts': `const port = Number(process.env.TS_TO_RUST_NOT_SET ?? 'x');
      console.log('loading', port);
      if (Number.isNaN(port)) throw new Error('bad port ' + port);
      export function start(): string { return 'on ' + port; }
      export function stop(): string { return 'off'; }`,
  }, { status: 1, calls: ['start', 'stop', 'start'], stderr: [/^Error: bad port NaN\nstart: <Error: bad port NaN>\nstop: <Error: bad port NaN>\nstart: <Error: bad port NaN>\n$/u] });
});

test('a library whose top-level await rejects fails every export', t => endsAsNode(t, {
  'entry.ts': `const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    console.log('connecting');
    await sleep(2);
    if (!process.env.TS_TO_RUST_NOT_SET) throw new Error('no connection');
    export function run(): string { return 'ran'; }`,
}, { status: 1, calls: ['run'], stderr: [/run: <Error: no connection>/u] }));

test('a top-level await that nothing settles ends the program with status 13', t => endsAsNode(t, {
  'entry.ts': `process.on('beforeExit', () => console.log('beforeExit'));
    process.on('exit', code => { console.log('exit', code, process.exitCode); void Promise.resolve().then(() => console.log('job')); });
    console.log('start');
    setTimeout(() => console.log('timer'), 1);
    await new Promise<void>(() => {});
    console.log('never');
    export {};`,
}, { status: 13, stderr: [/Warning: Detected unsettled top-level await/u] }));

test('process.exitCode decides the status of an await that nothing settles', async t => {
  const { rust } = await endsAsNode(t, {
    'entry.ts': `process.exitCode = 5;
      console.log('start');
      await new Promise<void>(() => {});
      export {};`,
  }, { status: 5 });
  assert.doesNotMatch(rust.stderr, /unsettled/u);
});

test('a library waiting for a promise that never settles ends the process', t => endsAsNode(t, {
  'entry.ts': `console.log('start');
    await new Promise<void>(() => {});
    export function run(): string { return 'ran'; }`,
}, { status: 13, calls: ['run'], stderr: [/unsettled top-level await/u] }));

test("a 'beforeExit' listener can settle the awaited promise", t => endsAsNode(t, {
  'entry.ts': `let resolve: () => void = () => {};
    let count = 0;
    process.on('beforeExit', () => { console.log('beforeExit'); if (count++ === 0) resolve(); });
    process.on('exit', code => console.log('exit', code));
    await new Promise<void>(done => { resolve = done; });
    console.log('resumed');
    export {};`,
}, { status: 0 }));

test("a CommonJS module's 'uncaughtException' listener takes what it throws, and the work goes on", t => endsAsNode(t, {
  'entry.cts': `process.on('uncaughtException', (error, origin) => { console.log('caught', error.message, origin); });
    process.on('exit', code => console.log('exit', code));
    process.nextTick(() => console.log('tick'));
    setTimeout(() => console.log('timer'), 1);
    ${jobs(3)}
    if (Date.now() > 5) throw new Error('top');
    export {};`,
}, { status: 0 }));
