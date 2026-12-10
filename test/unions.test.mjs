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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-unions-'));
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

const SOURCE = `
export type Command =
  | { kind: 'moveTo'; x: string; y: string }
  | { kind: 'lnTo'; x: string; y: string }
  | { kind: 'arcTo'; wR: string; hR: string; w?: number }
  | { kind: 'close' };

export interface Path { w?: number; commands: Command[] }

function move(x: string, y: string): Command {
  return { kind: 'moveTo', x, y };
}

export const PATHS: Record<string, Path> = {
  a: { commands: [move('l', 't'), { kind: 'arcTo', wR: 'a', hR: 'bb', w: 3 }, { kind: 'close' }] },
  b: { w: 2, commands: [{ kind: 'lnTo', x: 'abc', y: '' }, { kind: 'arcTo', wR: 'wide', hR: 'h' }] },
};

export function weight(command: Command): number {
  switch (command.kind) {
    case 'moveTo':
    case 'lnTo':
      return command.x.length + command.y.length;
    case 'arcTo': {
      const extra = command.w ?? 0;
      return command.wR.length * 10 + extra;
    }
    case 'close':
      return 100;
  }
}

export function classify(code: number): string {
  let label = 'other';
  switch (code) {
    case 1:
      label = 'one';
      break;
    case 2:
    case 3:
      label = 'few';
      break;
    default:
      label = code > 100 ? 'many' : label;
  }
  return label;
}

export function total(name: string): number {
  const path = PATHS[name];
  if (path === undefined) return -1;
  let sum = path.w ?? 0;
  for (const command of path.commands) {
    if (command.kind === 'arcTo') sum += command.hR.length * 1000;
    if (command.kind !== 'close') {
      switch (command.kind) {
        case 'moveTo':
          continue;
        default:
          sum += 0.5;
      }
    }
    sum += weight(command);
  }
  return sum;
}
`;

test('discriminated unions and switch statements match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const t16 = text => `${JSON.stringify(text)}.encode_utf16().collect::<Vec<u16>>()`;
  const lines = [];
  const rust = [];
  for (const name of ['a', 'b', 'c']) {
    lines.push(String(js.total(name)));
    rust.push(`println!("{}", g::total(${t16(name)}));`);
  }
  for (const code of [0, 1, 2, 3, 4, 101]) {
    lines.push(js.classify(code));
    rust.push(`println!("{}", String::from_utf16(&g::classify(${code}_f64)).unwrap());`);
  }
  success(compile());
  write('main.rs', ['#[allow(dead_code)]', 'mod generated;', 'use generated as g;', 'fn main() {',
    ...rust.map(line => '    ' + line), '}'].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('switch fails closed on fall-through, inner break and impure discriminants', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(n: number): number { let r = 0; switch (n) { case 1: r = 1; case 2: r += 2; break; } return r; }', /fall-through/u],
    ['export function f(n: number): number { let r = 0; switch (n) { case 1: if (r === 0) break; r = 1; break; } return r; }', /break/u],
    ['function g(): number { return 1; }\nexport function f(): number { switch (g()) { case 1: return 1; } return 0; }', /discriminant/u],
    ['export type U = { kind: "a"; v: number } | { kind: "b"; v: string };\nexport function f(u: U): number { return u.kind.length; }', /unsupported parameter type/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

const PRIMITIVE_UNIONS = `
export type Code = number | string;

function describe(value: Code): string {
  if (typeof value === 'number') return 'n' + (value + 1);
  return 's' + value.length;
}

function same(a: Code, b: Code): boolean {
  return a === b;
}

function maybe(value: Code | undefined): string {
  if (value === undefined) return 'none';
  return typeof value === 'string' ? value.toUpperCase() : String(value * 2);
}

function pick(flag: boolean): number | boolean {
  return flag ? 7 : false;
}

export function main(): string {
  const parts: string[] = [];
  const values: Code[] = [3, 'ab', 0, '', NaN];
  for (const value of values) {
    parts.push(describe(value), String(value), \`<\${value}>\`, value ? 'truthy' : 'falsy', typeof value);
  }
  parts.push(String(same(1, 1)), String(same(1, '1')), String(same('x', 'x')), String(same(NaN, NaN)), String(same(0, -0)));
  parts.push(maybe(undefined), maybe('q'), maybe(21), String(maybe(undefined) === 'none'));
  let code: Code = 5;
  parts.push(String(code === 5));
  code = 'five';
  parts.push(code === 'five' ? 'eq' : 'ne', String(code !== 'six'));
  const either = pick(true);
  parts.push(String(either), typeof either, String(pick(false)), String(either === 7));
  const optional: Code | undefined = values.length > 100 ? 1 : undefined;
  parts.push(String(optional), typeof optional);
  return parts.join(',');
}
`;

test('primitive unions are enums whose typeof, ===, String() and truthiness match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', PRIMITIVE_UNIONS);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  success(compile());
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  assert.match(generated, /enum NumberOrString/u);
  write('main.rs', ['#[allow(dead_code)]', 'mod generated;', 'use generated as g;', 'fn main() {',
    '    println!("{}", String::from_utf16(&g::main()).unwrap());', '}'].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), js.main());
});
