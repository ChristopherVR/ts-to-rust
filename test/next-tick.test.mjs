// process.nextTick: its callbacks run when the current job ends, before promise jobs, and again
// whenever promise jobs queue more (Node.js's processTicksAndRejections).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { matchesNode } from './support/host.mjs';


function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-tick-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
    moduleResolution: 'Bundler' }, include: ['*.ts', '*.cts'] }));
  const run = (command, args) => spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, compile };
}

const SOURCE = `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
  mark(entry: string): string { this.put(entry); return entry; }
  pair(): [string, number] { this.put('pair'); return ['x', 2]; }
}
export async function ticks(): Promise<string> {
  const log = new Log();
  Promise.resolve().then(() => {
    log.put('p1');
    process.nextTick(() => log.put('tick-in-p1'));
    Promise.resolve().then(() => log.put('p2'));
  });
  process.nextTick(() => {
    log.put('tick1');
    process.nextTick(() => log.put('tick-nested'));
    Promise.resolve().then(() => log.put('p-in-tick'));
  });
  queueMicrotask(() => log.put('micro'));
  process.nextTick(() => log.put('tick2'));
  setTimeout(() => {
    log.put('t1');
    Promise.resolve().then(() => log.put('p-in-t1'));
    process.nextTick(() => log.put('tick-in-t1'));
  }, 0);
  setTimeout(() => log.put('t2'), 0);
  log.put('sync');
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  log.put('resumed');
  process.nextTick(() => log.put('tick-after-await'));
  await 0;
  log.put('end');
  let n = 3;
  process.nextTick((a, b, value) => log.put(a + b + value), log.mark('a'), log.mark('b'), n);
  n = 4;
  log.put('queued' + n);
  process.nextTick(() => log.put('ran'), log.mark('ignored'));
  const result = await new Promise<number>(resolve => process.nextTick(resolve, 7));
  log.put('resolved' + result);
  process.nextTick(async (entry: string) => { await 0; log.put(entry); }, 'async');
  const adopted = await new Promise<string>(resolve => process.nextTick(resolve, Promise.resolve('adopted')));
  log.put(adopted);
  const numbers: [number, number] = [3, 4];
  process.nextTick((a, b, c, d, e, f) => log.put(a + b + c + d + e + f), log.mark('left'), ...log.pair(), ...numbers, log.mark('right'));
  const items: number[] = [5, 6];
  process.nextTick((...xs: number[]) => log.put(xs.join(',')), 4, ...items);
  await new Promise<void>(resolve => process.nextTick(resolve));
  return log.text;
}
`;

// Compiles `entry` and runs `ticks` in Rust and in Node.js, called from the top level of the
// entry's own kind of module, as the compiled program's event loop starts it.
async function compare(t, entry, commonJs) {
  const { root, run } = workspace(t);
  writeFileSync(join(root, entry), SOURCE);
  const bundle = commonJs ? 'bundle.cjs' : 'bundle.mjs';
  await build({ absWorkingDir: root, entryPoints: [entry], outfile: bundle, bundle: true, platform: 'node',
    format: commonJs ? 'cjs' : 'esm', logLevel: 'silent' });
  const main = commonJs ? 'main.cjs' : 'main.mjs';
  writeFileSync(join(root, main), commonJs
    ? "require('./bundle.cjs').ticks().then(text => console.log(text.trim()));\n"
    : "import { ticks } from './bundle.mjs';\nticks().then(text => console.log(text.trim()));\n");
  const node = run(process.execPath, [main]);
  assert.equal(node.status, 0, node.stderr);
  const expected = node.stdout.trim();
  const compiled = frontEnd(root, ['--project', 'tsconfig.json', '--input', entry, '--output', 'generated.rs',
    ...(process.env.TS_TO_RUST_TEST_EMITTER ? ['--emitter', process.env.TS_TO_RUST_TEST_EMITTER] : [])]);
  assert.equal(compiled.status, 0, compiled.stderr);
  writeFileSync(join(root, 'main.rs'), '#[allow(dead_code)]\nmod generated;\n'
    + 'fn main() { println!("{}", String::from_utf16(&generated::ticks().unwrap()).unwrap().trim()); }\n');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  const built = run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(run(executable, []).stdout.trim(), expected);
  assert.match(expected, /end a b queued4 ignored tick-after-await ab3 ran resolved7 async adopted left pair right leftx234right 4,5,6$/u);
  return expected;
}

test('process.nextTick in a CommonJS entry: ticks run before promise jobs, as in Node', async t => {
  const expected = await compare(t, 'entry.cts', true);
  assert.match(expected, /^sync tick1 tick2 tick-nested p1 micro p-in-tick p2 tick-in-p1 /u);
});

test('process.nextTick in an ES module entry: its promise jobs run before its ticks, as in Node', async t => {
  const expected = await compare(t, 'entry.ts', false);
  assert.match(expected, /^sync p1 micro p2 tick1 tick2 tick-in-p1 tick-nested p-in-tick /u);
});

// Ticks and promise jobs queued by top-level code around top-level awaits, which the compiler
// runs as the modules load (src/const-eval.mjs): the module is evaluated in a promise job, so
// its promise jobs, and the code after each await, run before its ticks; ticks queued in a timer
// callback run before that callback's promise jobs.
const TOP_LEVEL = `
const log: string[] = [];
Promise.resolve().then(() => {
  log.push('p0');
  process.nextTick(() => log.push('tick-in-p0'));
  Promise.resolve().then(() => log.push('p-in-p0'));
});
process.nextTick(() => {
  log.push('tick0');
  process.nextTick(() => log.push('tick-in-tick0'));
  Promise.resolve().then(() => log.push('p-in-tick0'));
});
queueMicrotask(() => log.push('micro0'));
log.push('sync');
await 0;
log.push('resumed');
process.nextTick((a: string, b: number) => {
  log.push('tick-after-await ' + a + b);
  Promise.resolve().then(() => log.push('p-in-tick-after-await'));
}, 'x', 1);
Promise.resolve().then(() => log.push('p-after-await'));
await null;
log.push('resumed2');
process.nextTick(() => log.push('tick-after-second-await'));
setTimeout(() => {
  log.push('timer');
  Promise.resolve().then(() => log.push('p-in-timer'));
  process.nextTick(() => log.push('tick-in-timer'));
}, 0);
await new Promise<void>(resolve => setTimeout(resolve, 2));
log.push('loaded');
await new Promise<void>(resolve => process.nextTick(resolve));
log.push('after-tick-await');
export function ticks(): string {
  return log.join(' ');
}
`;

test('process.nextTick around top-level awaits: as Node.js runs an ES module', async t => {
  const { root, run, compile } = workspace(t);
  writeFileSync(join(root, 'entry.ts'), TOP_LEVEL);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true, platform: 'node',
    format: 'esm', logLevel: 'silent' });
  writeFileSync(join(root, 'main.mjs'), "import { ticks } from './bundle.mjs';\nconsole.log(ticks());\n");
  const node = run(process.execPath, ['main.mjs']);
  assert.equal(node.status, 0, node.stderr);
  const expected = node.stdout.trim();
  assert.equal(expected, 'sync p0 micro0 resumed p-in-p0 p-after-await resumed2 tick0 tick-in-p0 tick-after-await x1 '
    + 'tick-after-second-await tick-in-tick0 p-in-tick0 p-in-tick-after-await timer tick-in-timer p-in-timer loaded after-tick-await');
  const compiled = compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  writeFileSync(join(root, 'main.rs'), '#[allow(dead_code)]\nmod generated;\n'
    + 'fn main() { println!("{}", String::from_utf16(&generated::ticks()).unwrap()); }\n');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  const built = run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(run(executable, []).stdout.trim(), expected);
});

// The shared harness (support/host.mjs) runs the Node.js side as an ES module, as Node.js runs
// `entry.ts`, so the first export called sees the same order as the compiled program.
test('the shared harness runs exports as from an ES module entry', async t => {
  const { lines } = await matchesNode(t, `
export async function first(): Promise<string> {
  const log: string[] = [];
  Promise.resolve().then(() => { log.push('p1'); process.nextTick(() => log.push('tick-in-p1')); });
  process.nextTick(() => { log.push('t1'); Promise.resolve().then(() => log.push('p-in-tick')); });
  await new Promise<void>(resolve => setTimeout(resolve, 1));
  return log.join(' ');
}
export async function second(): Promise<string> {
  return first();
}
`);
  assert.deepEqual(lines, ['first: p1 t1 tick-in-p1 p-in-tick', 'second: p1 t1 tick-in-p1 p-in-tick']);
});

test('process.nextTick outside its supported form fails closed', t => {
  const { root, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(): void { process.nextTick((a: number) => {}, "bad"); }', /TS2345/u],
    ['export function f(): void { const args: number[] = [1]; process.nextTick(() => {}, ...args); }', /fixed tuple or a callback rest parameter/u],
    ['export function f(): void { const g = process.nextTick; void g; }', /process\.nextTick can only be called as a statement/u],
    // Node.js would run the tick after the entry module's evaluation, among the program's calls.
    ['const log: string[] = [];\nawait 0;\nprocess.nextTick(() => log.push("t"));\nexport function f(): string { return log.join(); }',
      /a process\.nextTick callback is still pending when the modules finish loading/u],
    // Without top-level await, top-level code does not run at compile time.
    ['const log: string[] = [];\nprocess.nextTick(() => log.push("t"));\nexport function f(): string { return log.join(); }',
      /unsupported top-level syntax or module side effect/u],
  ]) {
    writeFileSync(join(root, 'entry.ts'), source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
