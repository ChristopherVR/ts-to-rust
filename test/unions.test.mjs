import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';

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

// A discriminant with side effects is evaluated once (see test/js-packages.test.mjs).
test('switch preserves fall-through, case evaluation order, default and nested breaks', t => compareStrings(t, `
class Trace {
  text = '';
  mark(n: number): number { this.text += n; return n; }
}
export function run(): string {
  const trace = new Trace();
  for (const n of [1, 2, 3, 4, 5]) {
    switch (trace.mark(n)) {
      case trace.mark(1): trace.text += 'a';
      case trace.mark(2):
        if (n === 1) break;
        trace.text += 'b';
      default: trace.text += 'd';
      case trace.mark(3): {
        trace.text += 'c';
        if (n === 3) continue;
        break;
      }
      case trace.mark(4): trace.text += 'e'; break;
    }
    trace.text += '|';
  }
  return trace.text;
}
`, ['run']));

test('unrepresentable discriminated union fails closed', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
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

test('widening primitive unions keeps null and undefined distinct', t => compareStrings(t, `
  type Small = number | string;
  type Wide = number | string | boolean | null | undefined;
  function show(value: Wide): string { return String(value); }
  function both(x: Small | null | undefined): string { return show(x); }
  function nullable(x: Small | null): string { return show(x); }
  function optional(x: Small | undefined): string { return show(x); }
  export function trace(): string {
    return both(7) + "/" + both("x") + "/" + both(null) + "/" + both(undefined)
      + "/" + nullable(null) + "/" + optional(undefined) + "/" + nullable(3) + "/" + optional("a");
  }
`, ['trace']));

test('records in primitive unions retain identity and updates through dictionary reads', t => compareStrings(t, `
  type Meta = { size: number };
  type Entry = number | Meta;
  function read(x: Entry): string {
    if (typeof x === 'number') return 'n' + x;
    x.size += 2;
    return 'm' + x.size;
  }
  export function trace(): string {
    const meta: Meta = { size: 4 };
    const info: Record<string, Entry> = {};
    info['count'] = 0;
    info['file'] = meta;
    const fromFile = info['file']!;
    return read(info['count']!) + ':' + read(fromFile) + ':' + meta.size + ':' + (fromFile === meta);
  }
`, ['trace']));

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

// TypeScript distributes \`(A | B) & { extra?: T }\` into a union of intersections, and \`T | undefined\`
// lists the members of \`T\`: both share one record with the plain union.
test("discriminated unions of intersections and their optional forms match JavaScript", async t => {
  await compareStrings(t, `
interface Art { kind: 'artistic'; name: string; radius: number; unhandled?: string[] }
interface Std { kind: 'standard'; name: 'a' | 'b'; amount?: number }
type Effect = (Art | Std | { kind: 'grayscale' } | { kind: 'luminance'; brightness?: number }) & { sourceXml?: string };
function describe(x: Effect | undefined): string {
  if (!x) return 'none';
  if (x.kind === 'artistic') return x.name + ':' + x.radius + ':' + (x.unhandled?.length ?? 0) + ':' + (x.sourceXml ?? '-');
  if (x.kind === 'standard') return x.name + ':' + (x.amount ?? 0) + ':' + (x.sourceXml ?? '-');
  if (x.kind === 'luminance') return 'lum' + (x.brightness ?? 0);
  return x.kind + (x.sourceXml ?? '');
}
function first(list: readonly Effect[]): Effect | undefined { return list[0]; }
export function main(): string {
  const list: Effect[] = [{ kind: 'artistic', name: 'blur', radius: 3, unhandled: ['x'] },
    { kind: 'standard', name: 'a', amount: 5, sourceXml: '<x/>' }, { kind: 'grayscale', sourceXml: '<g/>' }, { kind: 'luminance' }];
  return list.map(e => describe(e)).join('|') + '|' + describe(first(list)) + '|' + describe(first([]));
}
`, ["main"]);
});

// A narrowing predicate gives the anonymous member type (\`find(e => e.kind === 'alpha')\`): it is
// a value of the union's record, for plain members and for distributed intersections alike.
test("narrowed members of discriminated unions keep the union's record and match JavaScript", async t => {
  await compareStrings(t, `
type Plain = { kind: 'grayscale' } | { kind: 'alpha'; amount: number };
type Tagged = ({ kind: 'grayscale' } | { kind: 'alpha'; amount: number }) & { sourceXml?: string };
function plainAmount(list: Plain[] | undefined): number {
  const found = list?.find(e => e.kind === 'alpha');
  return found ? found.amount : -1;
}
function taggedAmount(list: readonly Tagged[]): string {
  const found = list.find(e => e.kind === 'alpha');
  return found ? found.amount + (found.sourceXml ?? '-') : 'none';
}
export function main(): string {
  const plain: Plain[] = [{ kind: 'grayscale' }, { kind: 'alpha', amount: 0.25 }];
  const tagged: Tagged[] = [{ kind: 'grayscale', sourceXml: '<g/>' }, { kind: 'alpha', amount: 0.5, sourceXml: '<a/>' }];
  return plainAmount(plain) + ' ' + plainAmount(undefined) + ' ' + plainAmount([{ kind: 'grayscale' }]) + ' '
    + taggedAmount(tagged) + ' ' + taggedAmount([{ kind: 'alpha', amount: 1 }]) + ' ' + taggedAmount([]);
}
`, ["main"]);
});
