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

test('process.nextTick outside its supported form fails closed', t => {
  const { root, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(): void { process.nextTick((a: number) => {}, "bad"); }', /TS2345/u],
    ['export function f(): void { const args: number[] = [1]; process.nextTick(() => {}, ...args); }', /fixed tuple or a callback rest parameter/u],
    ['export function f(): void { const g = process.nextTick; void g; }', /process\.nextTick can only be called as a statement/u],
  ]) {
    writeFileSync(join(root, 'entry.ts'), source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
