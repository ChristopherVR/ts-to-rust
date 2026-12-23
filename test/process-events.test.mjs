// `process.on('beforeExit' | 'exit')`: the program's end, compared with Node.js. The events come
// when the program's one entry export finishes, so each program here has one export, `main`,
// which Node.js calls from a module and Rust from `main`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { build } from 'esbuild';
import { rejects } from './support/compare.mjs';
import { dependencies, runRustMain, success, workspace } from './support/host.mjs';

const RUST_MAIN = asyncMain => `#![deny(warnings)]
#![allow(clippy::let_unit_value)]
#[allow(dead_code, unused_imports)]
mod generated;
fn main() {
    ${asyncMain}
    std::process::exit(generated::__tsr_host_process::exit_status());
}
`;

// Compiles `source` (exporting `main`), runs it natively and under Node.js, and requires the
// same standard output and exit status.
async function sameEnd(t, source, rustMain = 'let _ = generated::main();') {
  const space = workspace(t);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true,
    platform: 'node', format: 'esm', logLevel: 'silent' });
  space.write('run.mjs', "import { main } from './bundle.mjs';\nawait main();\n");
  const node = space.run(process.execPath, [join(space.root, 'run.mjs')]);
  success(space.compile());
  const rust = runRustMain(space.read('generated.rs'), dependencies(space), RUST_MAIN(rustMain), space.root);
  assert.equal(rust.stdout.replace(/\r\n/gu, '\n'), node.stdout.replace(/\r\n/gu, '\n'), rust.stderr + node.stderr);
  assert.equal(rust.status, node.status, rust.stderr + node.stderr);
  return { space, stdout: node.stdout, stderr: rust.stderr };
}

test('beforeExit repeats while listeners queue work, then exit listeners run in order', async t => {
  await sameEnd(t, `
    function farewell(code: number): void { console.log('farewell', code, process.exitCode); }
    export async function main(): Promise<void> {
      let rounds = 0;
      process.on('beforeExit', code => {
        rounds++;
        console.log('before', code, rounds);
        Promise.resolve().then(() => console.log('micro', rounds));
        process.nextTick(() => console.log('tick', rounds));
        if (rounds < 3) setTimeout(() => console.log('timer', rounds), 1);
      });
      process.once('exit', code => {
        console.log('once', code);
        process.nextTick(() => console.log('never'));
        Promise.resolve().then(() => console.log('never'));
        setTimeout(() => console.log('never'), 0);
      });
      process.prependListener('exit', code => console.log('first', code));
      process.addListener('exit', () => { console.log('sets'); process.exitCode = 7; });
      process.on('exit', farewell);
      process.on('exit', farewell);
      process.on('exit', () => { process.off('exit', farewell); console.log('removing'); });
      process.on('exit', farewell);
      process.removeListener('exit', farewell);
      console.log('main');
      await new Promise<void>(resolve => setTimeout(resolve, 1));
      console.log('main done');
    }`);
});

test('an async beforeExit listener, and process.exit from a listener', async t => {
  await sameEnd(t, `
    export function main(): void {
      let count = 0;
      const tag = 'h';
      process.on('beforeExit', async (code: number) => {
        console.log(tag, code);
        await null;
        console.log('after', count);
      });
      process.on('beforeExit', () => {
        count++;
        if (count > 1) process.exit(3);
        else setTimeout(() => console.log('again'), 1);
      });
      process.on('exit', code => { console.log('exit', code); process.exit(5); });
      process.on('exit', () => console.log('not reached'));
    }`);
});

test('process.exit emits exit with its code, and process.exit(undefined) clears exitCode', async t => {
  await sameEnd(t, `
    export function main(): void {
      process.on('beforeExit', () => console.log('not emitted'));
      process.on('exit', code => console.log('exit', code, process.exitCode));
      process.exitCode = 4;
      console.log('running');
      process.exit(undefined);
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', code => console.log('exit', code));
      process.exitCode = 4;
      process.exit();
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', code => console.log('exit', code));
      process.exit(2 ** 32 + 6);
    }`);
});

test('uncaught errors emit exit before they end the program', async t => {
  await sameEnd(t, `
    export function main(): void {
      process.on('beforeExit', () => console.log('not emitted'));
      process.on('exit', code => { console.log('exit', code, process.exitCode); process.exitCode = 9; });
      setTimeout(() => { throw new Error('in a timer'); }, 1);
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', code => console.log('exit', code));
      Promise.reject(new Error('unhandled'));
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('beforeExit', () => { process.exitCode = 3; throw new TypeError('in beforeExit'); });
      process.on('exit', code => console.log('exit', code, process.exitCode));
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', () => { process.exitCode = 3; throw new Error('in exit'); });
      process.on('exit', () => console.log('not reached'));
      console.log('ran');
    }`);
});

test('uncaughtException and unhandledRejection listeners take the errors nothing else does', async t => {
  await sameEnd(t, `
    export function main(): void {
      let count = 0;
      process.on('uncaughtException', (error: Error, origin) => {
        count++;
        console.log('caught', count, String(error.name), String(error.message), origin);
      });
      const note = (error: Error): void => console.log('first only', String(error.message));
      process.once('uncaughtException', note);
      process.prependListener('uncaughtException', () => console.log('before'));
      process.on('exit', code => console.log('exit', code, count));
      process.nextTick(() => { throw new Error('tick error'); });
      process.nextTick(() => console.log('second tick'));
      queueMicrotask(() => { throw new RangeError('micro error'); });
      queueMicrotask(() => console.log('second micro'));
      setImmediate(() => { throw new TypeError('immediate error'); });
      setTimeout(() => console.log('timer after', count), 10);
      Promise.reject(new TypeError('rejected'));
      Promise.reject(42);
    }`);
  await sameEnd(t, `
    export async function main(): Promise<void> {
      process.on('unhandledRejection', (reason: unknown) => {
        console.log('rejection', reason instanceof Error ? reason.message : String(reason));
        process.nextTick(() => console.log('tick from listener'));
        Promise.resolve().then(() => console.log('then from listener'));
      });
      process.on('uncaughtException', error => console.log('uncaught', error.message));
      const fail = async (message: string): Promise<void> => { throw new Error(message); };
      fail('one');
      Promise.reject('two');
      setTimeout(() => { throw new Error('three'); }, 1);
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      const late = Promise.reject(new Error('handled in time'));
      late.catch((error: Error) => console.log('handled', error.message));
      console.log('end of main');
    }`);
});

test('an error a listener throws ends the program with status 7', async t => {
  const { stderr } = await sameEnd(t, `
    export function main(): void {
      process.on('uncaughtException', () => { throw new Error('inside the listener'); });
      setTimeout(() => { throw new Error('first'); }, 1);
    }`);
  assert.match(stderr, /Error: inside the listener/u);
});

test('the events are refused where they are not compiled', async t => {
  await rejects(t, [
    ['removing an error listener', `export function f(): void {
      const listener = (error: Error): void => console.log(error.message);
      process.on('uncaughtException', listener);
      process.off('uncaughtException' as 'exit', listener as unknown as (code: number) => void);
    }`, /removing a listener of 'uncaughtException' is unsupported|must be an arrow function/u],
    ['the rejected promise', "export function f(): void { process.on('unhandledRejection', (reason: unknown, promise: Promise<unknown>) => {}); }", /too many parameters|not assignable|No overload/u],
    ['another event', "export function f(): void { process.on('SIGWINCH', () => {}); }", /process listeners are supported for the 'exit', 'beforeExit'|Argument of type|No overload/u],
    ['a used result', "export function f(): void { const p = process.on('exit', () => {}); console.log(p === process); }", /the process object process.on returns/u],
    ['an event chosen at run time', "export function f(e: 'exit' | 'beforeExit'): void { process.on(e, () => {}); }", /named by a literal/u],
    ['this', "export function f(): void { process.on('exit', function () { console.log(String(this)); }); }", /this|implicitly has type/u],
  ]);
});

test('promise jobs an exit listener queues run at the end of the loop, not after process.exit', async t => {
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', async () => {
        console.log('a');
        process.nextTick(() => console.log('never'));
        await null;
        console.log('b');
        queueMicrotask(() => console.log('c'));
      });
      process.on('exit', () => console.log('second'));
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', () => { Promise.resolve().then(() => console.log('never')); console.log('exit'); });
      process.exit(0);
    }`);
  await sameEnd(t, `
    export function main(): void {
      process.on('exit', () => { void Promise.reject(new Error('late')); console.log('exit'); });
    }`);
});

// An ES module's evaluation is a promise: Node.js reports its rejection among the promise jobs
// the module queued, before its ticks and timers.
test("an 'uncaughtException' listener takes what module code throws, in Node.js's order", async t => {
  const chain = "let jobs: Promise<void> = Promise.resolve();\nfor (let i = 0; i < 9; i++) jobs = jobs.then(() => console.log('job', i));\n";
  const listen = "process.on('uncaughtException', (error, origin) => { console.log('caught', error.message, origin); });\nprocess.nextTick(() => console.log('tick'));\nsetTimeout(() => console.log('timer'), 1);\n";
  const failing = "if (Date.now() > 5) throw new Error('top');\nexport {};\n";
  for (const source of [listen + chain + failing, `${listen}await null;\n${chain}${failing}`,
    `process.on('unhandledRejection', reason => console.log('rejected', String(reason)));\n${listen}void Promise.reject(new Error('one'));\n${failing}`]) {
    const space = workspace(t);
    space.write('entry.ts', source);
    await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true,
      platform: 'node', format: 'esm', logLevel: 'silent' });
    const node = space.run(process.execPath, [join(space.root, 'bundle.mjs')]);
    success(space.compile());
    const rust = runRustMain(space.read('generated.rs'), dependencies(space),
      "#![deny(warnings)]\n#[allow(dead_code, unused_imports)]\nmod generated;\nfn main() {\n    generated::init().expect(\"the listener takes the error\");\n}\n", space.root);
    assert.equal(rust.stdout.replace(/\r\n/gu, '\n'), node.stdout, rust.stderr + node.stderr);
    assert.equal(rust.status, node.status, rust.stderr + node.stderr);
  }
});
