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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-generics-'));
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
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function parsePercent(value: unknown): number | undefined {
  if (typeof value === 'number') return value / 1000;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.endsWith('%') ? parseFloat(trimmed) : parseFloat(trimmed) / 1000;
}
function at<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError('index ' + index);
  return item;
}
function firstOr<T>(items: readonly T[], fallback: T): T {
  return items.length > 0 ? items[0]! : fallback;
}
export function demo(n: number, s: string, maybe: number | undefined): string {
  const words = s.split(' ');
  return [
    String(isFiniteNumber(n)), String(isFiniteNumber(s)), String(isFiniteNumber(maybe)),
    String(parsePercent(n) ?? -1), String(parsePercent(s) ?? -1), String(parsePercent(true) ?? -1),
    firstOr(words, 'none'), String(firstOr([n, 2], 0)), at(words, 0),
  ].join('|');
}
`;

const CASES = [[5, '12% x', 1], [Infinity, '', undefined], [0.5, '250 y', NaN], [-0, 'abc', -3]];
const rustNumber = n => Number.isNaN(n) ? 'f64::NAN' : n === Infinity ? 'f64::INFINITY' : Object.is(n, -0) ? '-0.0' : `${n}.0`.replace(/(\.\d+)\.0$/u, '$1');

test('generic functions and unknown parameters compile per use and match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const lines = CASES.map(([n, s, m]) => { try { return js.demo(n, s, m); } catch (error) { return 'err ' + String(error); } });
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn t(s: &str) -> Vec<u16> { s.encode_utf16().collect() }',
    'fn main() {',
    ...CASES.map(([n, s, m]) => `    match generated::demo(${rustNumber(n)}, t(${JSON.stringify(s)}), ${m === undefined ? 'None' : `Some(${rustNumber(m)})`}) {
        Ok(v) => println!("{}", String::from_utf16(&v).unwrap()),
        Err(e) => println!("err {e}"),
    }`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('generic uses fail closed when no supported type can be inferred', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['function make<T>(): Set<T> { return new Set(); }\nexport function f(): number { return make().size; }', /cannot infer|unsupported/u],
    ['function kind(value: unknown): string { const k = "number"; return typeof value === k ? "n" : "o"; }\nexport function f(): string { return kind(1); }', /string literal/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

test('abstract generic base class with growing methods wrapping subclasses matches Node.js', async t => {
  const { matchesNode } = await import('./support/host.mjs');
  await matchesNode(t, `
abstract class Schema<T> {
  abstract parse(input: unknown): T;
  array(): Schema<T[]> {
    return new ArraySchema<T>(this);
  }
}
class NumberSchema extends Schema<number> {
  parse(input: unknown): number {
    return Number(input);
  }
}
class StringSchema extends Schema<string> {
  parse(input: unknown): string {
    return String(input);
  }
}
class ArraySchema<T> extends Schema<T[]> {
  readonly item: Schema<T>;
  constructor(item: Schema<T>) {
    super();
    this.item = item;
  }
  parse(input: unknown): T[] {
    return (input as unknown[]).map(x => this.item.parse(x));
  }
}
export function run(): string {
  const nums = new NumberSchema().array();
  const grid = nums.array();
  const tags = new StringSchema().array();
  return [
    JSON.stringify(nums.parse([1, 2, 3])),
    JSON.stringify(grid.parse([[4, 5], [6]])),
    JSON.stringify(tags.parse(['a', 'b'])),
  ].join('|');
}
`);
});
