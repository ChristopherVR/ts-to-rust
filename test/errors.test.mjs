import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareStrings } from './support/compare.mjs';

const require = createRequire(import.meta.url);

test('empty catch clauses discard errors and preserve earlier effects', async t => {
  await compareStrings(t, `
function check(fail: boolean): string {
  if (fail) throw new Error('stop');
  return 'ok';
}
export function run(): string {
  let result = '';
  for (const fail of [false, true]) {
    try { result += 'a'; result += check(fail); result += 'b'; } catch {}
    try { result += check(!fail); } catch (unused) {}
    try { throw new Error('ignored'); } catch {}
    result += '.';
  }
  return result;
}
`, ['run']);
});

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-errors-'));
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

const SOURCE = `
function op(token: string): number {
  switch (token) {
    case 'M': return 1;
    case 'L': return 2;
    default:
      throw new Error(\`Unknown path op \${token}\`);
  }
}

function checked(value: number): number {
  if (value < 0) throw new RangeError('negative ' + value);
  if (Number.isNaN(value)) throw new TypeError();
  return value * 2;
}

export function total(tokens: string): number {
  let sum = 0;
  for (const token of tokens.split(' ')) sum += op(token);
  return checked(sum - 5);
}

export function safe(value: number): number {
  return value + 1;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
export function decodeOrThrow(bytes: Uint8Array, limit: number): string {
  const text = decoder.decode(bytes);
  if (text.length > limit) throw new Error('too long');
  return text;
}
`;

test('thrown errors become Err values with JavaScript names and messages', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const outcome = f => { try { return 'ok ' + f(); } catch (error) { return 'err ' + String(error); } };
  const cases = [['M L L', 'M L L L'], ['M', 'M Q L'], ['L L L', 'M M M']].flat();
  const lines = cases.map(tokens => outcome(() => js.total(tokens)));
  lines.push(outcome(() => js.safe(1)));
  for (const [bytes, limit] of [[[104, 105], 5], [[104, 105], 1], [[255], 5]]) {
    lines.push(outcome(() => js.decodeOrThrow(new Uint8Array(bytes), limit)));
  }
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn show<T: std::fmt::Display>(r: Result<T, generated::__tsr_error::Error>) -> String {',
    '    match r { Ok(v) => format!("ok {v}"), Err(e) => format!("err {e}") }',
    '}',
    'fn t(s: &str) -> Vec<u16> { s.encode_utf16().collect() }',
    'fn main() {',
    ...cases.map(tokens => `    println!("{}", show(generated::total(t(${JSON.stringify(tokens)}))));`),
    '    println!("ok {}", generated::safe(1.0));',
    ...[[[104, 105], 5], [[104, 105], 1], [[255], 5]].map(([bytes, limit]) =>
      `    println!("{}", show(generated::decode_or_throw(&[${bytes.join(', ')}], ${limit}.0).map(|v| String::from_utf16(&v).unwrap())));`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('object and array throws keep identity through rethrow, mutations and conversion', async t => {
  await compareStrings(t, `
function fail(): number { throw { detail: 'oops', code: 7, data: [1, 2] }; }
export function thrown(): string {
  try { fail(); } catch (e: any) {
    try { throw e; } catch (again: any) {
      return [typeof e, String(e instanceof Error), String(again === e), String(e.detail),
        String(e.data[1]), String(e), JSON.stringify(again)].join('/');
    }
  }
  return 'none';
}
export function array(): string {
  const values = [1, 2];
  try { throw values; } catch (e) {
    if (Array.isArray(e)) {
      e.push(3);
      return String(e) + '/' + values.join(',') + '/' + String(e === values);
    }
  }
  return 'none';
}
export function conversion(): string {
  try { throw { toString: 4 }; }
  catch (reason) {
    try { return String(reason); }
    catch (err) { return String(err); }
  }
}
`, ['thrown', 'array', 'conversion']);
});

test('unsupported thrown values and error options fail closed', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(): string { try { throw () => 1; } catch (e) { return String(e); } }', /converting a caught value to a string is unsupported/u],
    ['export function f(): number { const o = { cause: 1 }; throw new Error("a", o); }', /Error options must be an object literal/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
