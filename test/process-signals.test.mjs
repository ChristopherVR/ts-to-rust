// `process.on('SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGBREAK', listener)`, compared with Node.js
// running the same program: each program says when it is ready and is then signalled. Unix
// delivers the operating system's signals. Windows delivers Ctrl+C (SIGINT) and Ctrl+Break
// (SIGBREAK) as console events; SIGTERM never arrives there, and SIGHUP only when the console
// window closes, which a test cannot do.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { workspace } from './support/host.mjs';
import { compiledProgram, WINDOWS } from './support/interact.mjs';

// The signals this system delivers, of those a shutdown listens for.
const DELIVERED = WINDOWS ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];

const program = (t, source) => compiledProgram(workspace(t), source);

test('a listener takes the signal and shuts the program down', async t => {
  const run = await program(t, `
    export function main(): void {
      const server = setInterval(() => {}, 1000);
      let closing = false;
      function shutdown(signal: NodeJS.Signals, number: number): void {
        console.log('received', signal, number, closing);
        closing = true;
        process.nextTick(() => console.log('tick'));
        Promise.resolve().then(() => console.log('micro'));
        setTimeout(() => {
          console.log('closed');
          clearInterval(server);
        }, 5);
      }
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      process.on('SIGHUP', shutdown);
      process.on('SIGBREAK', shutdown);
      process.on('exit', code => console.log('exit', code, closing));
      console.log('ready');
    }`);
  for (const signal of DELIVERED) {
    const { stdout } = await run([['ready', signal]]);
    assert.match(stdout, new RegExp(`received ${signal} \\d+ false\nmicro\ntick\nclosed\nexit 0 true\n$|received ${signal} \\d+ false\ntick\nmicro\nclosed\nexit 0 true\n$`, 'u'));
  }
});

test('once runs one time, after which the signal ends the program', async t => {
  const run = await program(t, `
    export function main(): void {
      setInterval(() => {}, 1000);
      process.once('SIGINT', () => console.log('first'));
      process.on('exit', () => console.log('never'));
      console.log('ready');
    }`);
  const { stdout } = await run([['ready', 'SIGINT'], ['first', 'SIGINT']]);
  assert.equal(stdout, 'ready\nfirst\n');
});

test('listeners run in order, and removing them restores the default', async t => {
  const run = await program(t, `
    export function main(): void {
      setInterval(() => {}, 1000);
      let rounds = 0;
      const second = (): void => console.log('second', rounds);
      const gone = (): void => console.log('gone');
      const first = (name: string): void => {
        rounds++;
        console.log('first', name, rounds);
      };
      process.on('SIGINT', second);
      process.addListener('SIGINT', gone);
      process.prependListener('SIGINT', first);
      process.off('SIGINT', gone);
      process.on('SIGINT', () => {
        if (rounds < 2) {
          console.log('again');
          return;
        }
        process.removeListener('SIGINT', second);
        process.off('SIGINT', first);
        process.exit(3);
      });
      console.log('ready');
    }`);
  const { stdout, status } = await run([['ready', 'SIGINT'], ['again', 'SIGINT']]);
  assert.equal(stdout, 'ready\nfirst SIGINT 1\nsecond 1\nagain\nfirst SIGINT 2\nsecond 2\n');
  assert.equal(status, 3);
});

test('async listeners, a promise waiting for a signal, and a loop registering them', async t => {
  const run = await program(t, `
    const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    export async function main(): Promise<void> {
      const server = setInterval(() => {}, 1000);
      const log: string[] = [];
      async function close(signal: string): Promise<void> {
        log.push(signal);
        await delay(2);
        console.log('closed', log.join(' '));
      }
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => void close(signal));
      }
      const stopped = new Promise<string>(resolve => {
        process.once('SIGINT', async name => {
          await delay(10);
          resolve(name);
        });
      });
      console.log('ready');
      console.log('stopping on', await stopped);
      clearInterval(server);
    }`);
  const { stdout } = await run([['ready', 'SIGINT']]);
  assert.equal(stdout, 'ready\nclosed SIGINT\nstopping on SIGINT\n');
});

test('a listener does not keep the program running', async t => {
  const run = await program(t, `
    export function main(): void {
      const stop = (): void => console.log('never');
      process.on('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.on('SIGHUP', stop);
      process.off('SIGHUP', stop);
      process.on('exit', code => console.log('exit', code));
      console.log('done');
    }`);
  const { stdout } = await run([]);
  assert.equal(stdout, 'done\nexit 0\n');
});

// Signals Unix delivers that Windows has no name or delivery for: registering them there is
// accepted, as Node.js accepts it, and no listener runs.
test('listeners of other signals register everywhere, and do not keep the program running', async t => {
  const run = await program(t, `
    export function main(): void {
      const note = (name: NodeJS.Signals): void => console.log('never', name);
      let count = 0;
      for (const signal of ['SIGUSR1', 'SIGUSR2', 'SIGWINCH', 'SIGPIPE', 'SIGALRM', 'SIGCHLD', 'SIGCONT', 'SIGTSTP'] as const) {
        process.on(signal, note);
        count++;
      }
      process.once('SIGABRT', note);
      process.off('SIGUSR1', note);
      process.on('exit', code => console.log('exit', code, count));
      console.log('done');
    }`);
  const { stdout } = await run([]);
  assert.equal(stdout, 'done\nexit 0 8\n');
});

test('Unix delivers the other signals to their listeners', { skip: WINDOWS && 'Windows has no such signals' }, async t => {
  const run = await program(t, `
    export function main(): void {
      const server = setInterval(() => {}, 1000);
      const note = (name: NodeJS.Signals, number: number): void => {
        console.log('received', name, number > 0);
      };
      for (const signal of ['SIGUSR1', 'SIGUSR2', 'SIGWINCH', 'SIGPIPE', 'SIGALRM', 'SIGCONT'] as const) process.on(signal, note);
      process.once('SIGTERM', () => clearInterval(server));
      console.log('ready');
    }`);
  await run([
    ['ready', 'SIGUSR1'],
    ['received SIGUSR1', 'SIGUSR2'],
    ['received SIGUSR2', 'SIGWINCH'],
    ['received SIGWINCH', 'SIGPIPE'],
    ['received SIGPIPE', 'SIGALRM'],
    ['received SIGALRM', 'SIGCONT'],
    ['received SIGCONT', 'SIGTERM'],
  ]);
});

test('signal listener forms that are refused', t => rejects(t, [
  ['a signal compiled code does not listen for', `export function main(): void { process.on('SIGSTOP', () => {}); }`,
    /SIGINT, SIGTERM, SIGHUP|TS\d+/u],
  ['a name that is not a signal', `export function main(name: string): void { process.on(name, () => {}); }`,
    /signal \(SIGINT|TS\d+/u],
  ['the process object on returns', `export function main(): void { const p = process.on('SIGINT', () => {}); console.log(typeof p); }`,
    /process\.on returns|unsupported|not supported/u],
]));

test('wasm32 refuses signal listeners', async t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `export function main(): void { process.on('SIGINT', () => {}); }`);
  const result = space.compile();
  assert.notEqual(result.status, 0, 'expected a conversion error');
  assert.match(result.stderr, /signal listeners are not available with --target browser/u);
});
