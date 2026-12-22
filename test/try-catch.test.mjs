import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-try-'));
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

// Each case is an exported function returning a string (a trace of what ran) or throwing.
// `infallible` cases must compile to functions that return the string itself.
async function compare(t, source, calls, infallible) {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const expected = calls.map(([name, ...args]) => {
    try {
      return 'ok ' + js[name](...args.map(arg => Array.isArray(arg) ? new Uint8Array(arg) : arg));
    } catch (error) {
      return 'err ' + String(error);
    }
  });
  success(compile());
  const rust = arg => Array.isArray(arg) ? `&[${arg.join(', ')}]`
    : typeof arg === 'number' ? (Number.isInteger(arg) ? `${arg}.0` : String(arg)) : String(arg);
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { format!("ok {}", String::from_utf16_lossy(&self)) } }',
    'impl Show for Result<Vec<u16>, generated::__tsr_error::Error> {',
    '    fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("err {e}") } }',
    '}',
    'fn main() {',
    ...infallible.map(name => `    let _: fn() -> Vec<u16> = || generated::${name}(${calls.find(call => call[0] === name).slice(1).map(rust).join(', ')});`),
    ...calls.map(([name, ...args]) => `    println!("{}", generated::${name}(${args.map(rust).join(', ')}).show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

const CONTROL = `
class Log {
  text = '';
  add(entry: string): void { this.text += entry + ';'; }
}

function risky(n: number): number {
  if (n < 0) throw new RangeError('negative ' + n);
  if (n === 0) throw new Error('zero');
  return n * 2;
}

export function order(n: number): string {
  const log = new Log();
  try {
    log.add('try');
    log.add('value ' + risky(n));
    log.add('after');
  } catch (e) {
    log.add('catch ' + (e instanceof Error ? e.message : String(e)));
  } finally {
    log.add('finally');
  }
  log.add('end');
  return log.text;
}

function through(log: Log, mode: number): number {
  try {
    if (mode === 0) return 1;
    if (mode === 1) risky(0);
    log.add('body');
  } finally {
    log.add('finally ' + mode);
  }
  return 3;
}

function overridden(log: Log, mode: number): number {
  try {
    if (mode === 0) return 1;
    risky(mode - 2);
    return 2;
  } catch (e) {
    log.add('caught ' + String(e));
    return 4;
  } finally {
    log.add('finally');
    if (mode === 3) return 99;
    if (mode === 4) throw new TypeError('from finally');
  }
}

export function returns(): string {
  const log = new Log();
  for (let mode = 0; mode < 3; mode++) {
    try {
      log.add('through ' + through(log, mode));
    } catch (e) {
      log.add('escaped ' + String(e));
    }
  }
  for (let mode = 0; mode < 5; mode++) {
    try {
      log.add('overridden ' + overridden(log, mode));
    } catch (e) {
      log.add('escaped ' + e);
    }
  }
  return log.text;
}

export function loops(): string {
  let log = '';
  for (let i = 0; i < 6; i++) {
    try {
      if (i === 1) continue;
      if (i === 4) break;
      log += 'body' + i + ' ';
    } finally {
      log += 'fin' + i + ' ';
    }
  }
  let j = 0;
  while (j < 6) {
    j++;
    try {
      if (j % 2 === 0) continue;
      if (j === 5) break;
      log += 'w' + risky(j - 1) + ' ';
    } catch {
      log += 'caught' + j + ' ';
    }
  }
  for (const x of [1, 2, 3, 4]) {
    try {
      if (x === 3) break;
      log += 'x' + risky(x - 2) + ' ';
    } catch (e) {
      if (e === undefined) log += 'undefined ';
      if (e instanceof Error) {
        log += e.message + ' ';
        continue;
      }
    } finally {
      log += '/' + x + ' ';
    }
  }
  for (let k = 0; k < 3; k++) {
    try {
      try {
        if (k === 1) continue;
        log += 'k' + k + ' ';
      } finally {
        log += 'inner' + k + ' ';
      }
    } finally {
      log += 'outer' + k + ' ';
    }
  }
  return log;
}

export function finallyBreaks(): string {
  let log = '';
  for (let i = 0; i < 3; i++) {
    try {
      log += 'try' + i + ' ';
      risky(i - 1);
    } finally {
      log += 'fin' + i + ' ';
      if (i === 1) break;
    }
  }
  return log;
}

function inner(n: number): string {
  try {
    if (n > 0) throw new RangeError('r' + n);
    return 'fine';
  } catch (e) {
    if (e instanceof RangeError && n > 1) throw e;
    return 'handled ' + e;
  }
}

export function nested(n: number): string {
  try {
    return inner(n);
  } catch (e) {
    return 'outer ' + String(e) + ' ' + (e instanceof RangeError) + ' ' + (e instanceof TypeError);
  }
}

export function propagates(n: number): string {
  let log = '';
  try {
    log += 'try ';
    risky(n);
    log += 'after ';
  } finally {
    log += 'finally ';
  }
  return log;
}

function voidReturn(log: Log, n: number): void {
  try {
    if (n > 0) return;
    log.add('no return');
  } finally {
    log.add('finally ' + n);
  }
}

export function plain(n: number): string {
  const log = new Log();
  let text = '';
  try {
    text += 'a';
  } catch {
    text += 'never';
  }
  try {
    text += 'b';
  } finally {
    text += 'c';
  }
  [1, 2, 3].forEach(x => {
    try {
      if (x === n) return;
      text += 'e' + risky(x - 1);
    } catch (e) {
      text += String(e);
    } finally {
      text += 'f';
    }
  });
  voidReturn(log, n);
  voidReturn(log, 0);
  return text + ' ' + log.text;
}

export function rethrows(n: number): string {
  try {
    risky(n);
  } catch (e) {
    if (e instanceof RangeError) throw e;
  }
  return 'kept';
}
`;

test('primitive throws preserve type and value across calls, rethrows and finally', async t => {
  await compare(t, `
function fail(n: number): string {
  if (n === 0) throw 'value ' + n;
  if (n === 1) throw n - 4;
  if (n === 2) throw n > 2;
  if (n === 3) throw null;
  if (n === 4) throw undefined;
  if (n === 7) throw -123456789012345678901234567890n;
  if (n === 8) throw Symbol.for('stable');
  if (n === 9) throw Symbol('stable');
  if (n === 10) throw Symbol.iterator;
  throw -0;
}
export function relay(n: number): string {
  try { return fail(n); } catch (e) { throw e; }
  finally { if (n === 6) throw 'override'; }
}
export function describe(n: number): string {
  try { return relay(n); } catch (e) {
    if (n === 10) {
      try { return 'value:' + e; } catch (err) { return String(err); }
    }
    const prefix = typeof e + ':' + String(e) + ':' + (e instanceof Error);
    if (typeof e === 'number') return prefix + ':' + (1 / e);
    if (typeof e === 'string') return prefix + ':' + e.toUpperCase();
    if (typeof e === 'bigint') return prefix + ':' + String(e + 1n) + ':' + (e === -123456789012345678901234567890n);
    if (typeof e === 'symbol') return prefix + ':' + (e === Symbol.for('stable')) + ':' + String(e.description);
    if (typeof e === 'boolean') return prefix + ':' + !e;
    return prefix + ':' + (e === undefined) + ':' + (e === null);
  }
}
`, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap(n => [['relay', n], ['describe', n]]), ['describe']);
});

test('try, catch and finally follow JavaScript completion semantics', async t => {
  await compare(t, CONTROL, [
    ['order', 1], ['order', 0], ['order', -1],
    ['returns'], ['loops'], ['finallyBreaks'],
    ['nested', 0], ['nested', 1], ['nested', 2],
    ['propagates', 1], ['propagates', 0],
    ['rethrows', 1], ['rethrows', 0], ['rethrows', -1],
    ['plain', 1], ['plain', 3],
  ], ['order', 'returns', 'loops', 'nested', 'plain']);
});

const EDGES = `
function risky(n: number): number {
  if (n < 0) throw new RangeError('negative ' + n);
  return n * 2;
}

export function finallyWins(n: number): number {
  try {
    return risky(n);
  } finally {
    return 7;
  }
}

export function allReturn(n: number): string {
  try {
    return 'v' + risky(n);
  } catch (e) {
    return 'caught ' + String(e);
  }
}

export function allReturnUnbound(n: number): string {
  try {
    return 'v' + risky(n);
  } catch {
    return 'caught';
  }
}

export function forever(n: number): number {
  let i = 0;
  for (;;) {
    i++;
    try {
      if (i > n) return i;
      risky(n - i);
    } catch {
      return -i;
    }
  }
}

export function maybe(n: number): number | undefined {
  try {
    if (n > 1) return risky(n);
  } catch {
    return -1;
  }
}

export function deep(n: number): string {
  let log = '';
  for (let i = 0; i < 4; i++) {
    try {
      try {
        if (i === n) throw new TypeError('t' + i);
        if (i === 2) continue;
        log += 'a' + i;
      } catch (e) {
        if (e instanceof TypeError) {
          log += 'b' + e.message;
          break;
        }
        throw e;
      } finally {
        log += 'c' + i;
      }
    } finally {
      log += 'd' + i;
    }
  }
  return log;
}

export function closureThrow(limit: number): string {
  let n = limit;
  const f = (x: number): string => {
    try {
      if (x > n) throw new Error('big ' + x);
      return 'ok' + x;
    } finally {
      n += 1;
    }
  };
  let out = '';
  try {
    out += f(1);
    out += f(5);
  } catch (e) {
    out += (e as Error).message;
  }
  return out + n;
}

export function edges(): string {
  return finallyWins(1) + ' ' + finallyWins(-1) + ' ' + allReturn(1) + ' ' + allReturn(-1) + ' '
    + allReturnUnbound(-1) + ' ' + forever(3) + ' ' + String(maybe(0)) + ' ' + String(maybe(2)) + ' '
    + String(maybe(-5));
}
`;

test('try statements that always leave, finally overrides and nested loop control', async t => {
  await compare(t, EDGES, [
    ['edges'], ['deep', 0], ['deep', 1], ['deep', 9], ['closureThrow', 3], ['closureThrow', 9],
  ], ['closureThrow']);
});

const ERRORS = `
class AppError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
    this.name = 'AppError';
  }
}

class NotFound extends AppError {
  constructor(what: string) {
    super(what + ' not found', 404);
    this.name = 'NotFound';
  }
}

class Other {
  constructor(readonly id: number) {}
}

function fail(kind: number): void {
  if (kind === 0) throw new NotFound('page');
  if (kind === 1) throw new AppError('app', 500);
  if (kind === 2) throw new TypeError('type');
  if (kind === 3) throw new Error('plain');
  if (kind === 4) throw new RangeError('');
}

export function classify(kind: number): string {
  try {
    fail(kind);
    return 'none';
  } catch (e) {
    if (e instanceof NotFound) return 'nf ' + e.code + ' ' + e.message + ' ' + e.name;
    if (e instanceof AppError) return 'app ' + e.code + ' ' + (e as Error).name + ' ' + String(e);
    if (e instanceof TypeError) return 'type ' + e.message + ' ' + e.name;
    if (e instanceof Other) return 'other';
    return \`\${e} [\${(e as Error).name}] \${e instanceof Error}\`;
  }
}

export function wrapped(kind: number): string {
  let caught = '';
  try {
    fail(kind);
  } catch (e) {
    caught = e instanceof Error ? e.message : String(e);
    if (kind === 1) throw new AppError('wrapped ' + caught, 1);
  }
  return 'caught ' + caught;
}

export function changed(): string {
  const error = new AppError('before', 1);
  try {
    throw error;
  } catch (e) {
    error.message = 'after';
    return String(e) + ' ' + (e as Error).message;
  }
}

class Parser {
  constructor(readonly limit: number) {}

  parse(n: number): number {
    if (n > this.limit) throw new AppError('too big', n);
    return n;
  }

  total(values: number[]): string {
    let sum = 0;
    let failures = 0;
    for (const value of values) {
      try {
        sum += this.parse(value);
      } catch (e) {
        if (e instanceof AppError) failures += e.code;
      }
    }
    return sum + '/' + failures;
  }
}

export function method(): string {
  return new Parser(10).total([1, 20, 3, 40]);
}

function check(a: number, b: number): number {
  if (b === 0) throw new RangeError('division by zero');
  return a / b;
}

export function closures(): string {
  const safe = (a: number, b: number): number => {
    try {
      return check(a, b);
    } catch {
      return -1;
    }
  };
  const values = [2, 0, 4].map(b => {
    try {
      return check(8, b);
    } catch (e) {
      return e instanceof RangeError ? -2 : -3;
    }
  });
  return safe(1, 2) + ' ' + safe(1, 0) + ' ' + values.join(',');
}
`;

test('a catch clause dispatches on error classes and reads the caught error', async t => {
  await compare(t, ERRORS, [
    ['classify', 0], ['classify', 1], ['classify', 2], ['classify', 3], ['classify', 4], ['classify', 5],
    ['wrapped', 0], ['wrapped', 1], ['wrapped', 5],
    ['changed'], ['method'], ['closures'],
  ], ['classify', 'changed', 'method', 'closures']);
});

const BUILTINS = `
export function strings(n: number): string {
  let log = '';
  try {
    log += 'ab'.repeat(n) + ' ';
  } catch (e) {
    log += String(e) + ' ';
  }
  try {
    log += 'x'.padStart(n * 1e9, '-').length + ' ';
  } catch (e) {
    log += (e instanceof RangeError) + ' ' + (e as Error).message;
  }
  return log;
}

export function bytes(input: Uint8Array, offset: number): string {
  let log = '';
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  try {
    log += view.getUint16(offset) + ' ';
  } catch (e) {
    log += (e instanceof RangeError ? e.message : 'other') + ' ';
  }
  try {
    log += new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch (e) {
    log += e instanceof TypeError ? String(e) : 'other';
  }
  return log;
}

export function unchecked(n: number): string {
  return 'ab'.repeat(n);
}
`;

test('built-in errors are catchable', async t => {
  await compare(t, BUILTINS, [
    ['strings', 2], ['strings', -1], ['strings', 1], ['strings', 0.5],
    ['bytes', [65, 66], 0], ['bytes', [255, 66], 1], ['bytes', [65], 0],
    ['unchecked', 2], ['unchecked', -1],
  ], ['strings', 'bytes']);
});

test('uses of try/catch that cannot be compiled exactly fail closed', t => {
  const { write, compile } = workspace(t);
  const thrower = 'function f(n: number): number { if (n) throw new Error("x"); return n; }\n';
  for (const [source, message] of [
    ['export function g(): string { try { f(1); } catch (e) { return (e as Error).stack ?? ""; } return ""; }', /reading an Error's stack is unsupported/u],
    ['export function g(): string { try { f(1); } catch ({ message = "none" }: any) { return String(message); } return ""; }', /destructuring/u],
    ['export function g(xs: number[]): number { try { return f(xs[0]!); } catch { return 0; } }', /non-null assertion/u],
    ['function h(x: unknown[]): number { return x.length; }\nexport function g(): number { try { return f(1); } catch (e) { return h([e]); } }', /caught error can only be used/u],
    ['export function g(): number { try { return f(1); } catch (e) { throw new Error("wrapped", { extra: 1 } as any); } }', /Error options/u],
    ['class E2 extends Error { toString(): string { return "custom"; } }\nexport function g(): string { try { f(1); throw new E2(); } catch (e) { return String(e); } }', /toString/u],
    ['export function g(): string { try { f(1); } catch (e) { const copy = e; } return ""; }', /caught error can only be used/u],
  ]) {
    write('entry.ts', thrower + source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
