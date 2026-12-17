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
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
  moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-nullish-'));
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

// `T | null | undefined` keeps null and undefined apart: comparisons, `==`, truthiness,
// `typeof`, String(), narrowing and identity of class instances.
const SOURCE = `
class Item { constructor(public name: string) {} }
class Holder {
  text: string | null | undefined = undefined;
  count: number | null | undefined = null;
  item: Item | null | undefined = undefined;
}
function describe(value: string | null | undefined): string {
  const parts: string[] = [String(value), '' + value, typeof value];
  parts.push(value === null ? 'is-null' : 'not-null');
  parts.push(value === undefined ? 'is-undefined' : 'not-undefined');
  parts.push(value == null ? 'empty' : 'set');
  parts.push(value != undefined ? 'set' : 'empty');
  parts.push(value ? 'truthy' : 'falsy');
  parts.push(!value ? 'not' : 'yes');
  parts.push(typeof value === 'object' ? 'object' : 'other');
  parts.push(typeof value === 'string' ? 'string' : 'other');
  if (value === null) return parts.join(',') + ';null';
  const rest: string | undefined = value;
  if (rest === undefined) return parts.join(',') + ';undefined';
  return parts.join(',') + ';' + rest.toUpperCase();
}
function pick(n: number): string | null | undefined {
  if (n === 0) return null;
  if (n === 1) return undefined;
  return n === 2 ? '' : 'v' + n;
}
function fromNull(flag: boolean): string | null {
  return flag ? 'x' : null;
}
function fromUndefined(flag: boolean): string | undefined {
  return flag ? 'y' : undefined;
}
function same(a: string | null | undefined, b: string | null | undefined): string {
  return String(a === b) + String(a !== b) + String(a === 'v3');
}
export function main(): string {
  const out: string[] = [];
  for (let n = 0; n < 4; n++) out.push(describe(pick(n)));
  let value: string | null | undefined = fromNull(false);
  out.push(describe(value));
  value = fromUndefined(false);
  out.push(describe(value));
  value = fromNull(true);
  out.push(describe(value));
  out.push(same(null, undefined) + same(null, null) + same(undefined, undefined) + same('v3', pick(3)));
  const holder = new Holder();
  const before = String(holder.text) + String(holder.count) + String(holder.item === undefined) + String(holder.item === null);
  holder.text = null;
  holder.count = 0;
  const item = new Item('a');
  holder.item = item;
  const count = holder.count;
  out.push(before + String(holder.text) + String(count) + String(holder.count === 0) + String(holder.item === item)
    + String(holder.item !== null && holder.item.name === 'a') + String(holder.item!.name));
  holder.item = null;
  out.push(String(holder.item === null) + String(holder.item == undefined) + typeof holder.count + typeof holder.item);
  return out.join('\\n');
}
`;

test('values that may be null or undefined keep them apart and match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected.split('\n'));
});

async function matches(t, source) {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
}

// A value only ever `null`, an omitted parameter only ever `undefined`, parameters the body
// assigns, and `a || b` of a value that may be empty.
test('null-only values, omitted undefined parameters, assigned parameters and || of empty values match JavaScript', async t => {
  await matches(t, `
interface Options { strict: boolean; filter: null }
function describe(options: Options, label: string, extra?: undefined): string {
  return label + String(options.filter) + String(options.strict) + String(extra);
}
function normalize(namespace: string | null | undefined, count: number): string {
  namespace = namespace || null;
  count += 1;
  return String(namespace) + count;
}
function first(a: string | undefined, b: string): string {
  return a || b;
}
export function main(): string {
  const options: Options = { strict: false, filter: null };
  return [describe(options, 'x'), normalize('', 1), normalize(undefined, 2), normalize(null, 3), normalize('ns', 4),
    first(undefined, 'b'), first('', 'c'), first('a', 'd')].join(' ');
}
`);
});

// `a && b` of an optional object, `a && f();` as a statement, `for...in` over a dictionary,
// `==` between a number and a maybe-undefined number, `(test && 'text') || ...` chains and
// `options || {}`.
test('logical values, for...in, loose scalar equality and string choice chains match JavaScript', async t => {
  await matches(t, `
class Box { constructor(public label: string) {} }
interface Options { prefix?: string }
function label(box: Box | undefined): string | undefined {
  return box && box.label;
}
function encode(c: string): string {
  return (c == '<' && '&lt;') || (c == '>' && '&gt;') || (c == '&' && '&amp;') || '&#' + c.charCodeAt(0) + ';';
}
function prefixed(options?: Options): string {
  const opt: Options = options || {};
  return (opt.prefix ?? '-') + 'x';
}
function pick(flag: boolean): Box | undefined {
  return flag ? new Box('b') : undefined;
}
function pickNumber(flag: boolean): number | undefined {
  return flag ? 2 : undefined;
}
export function main(): string {
  const out: string[] = [];
  const box = pick(true);
  out.push(String(label(box)), String(label(undefined)));
  const log: string[] = [];
  box && log.push('yes');
  const none = pick(false);
  none && log.push('no');
  none || log.push('fallback');
  out.push(log.join('+'));
  const dict: Record<string, number> = Object.create(null);
  dict['b'] = 1; dict['2'] = 2; dict['a'] = 3; dict['1'] = 4;
  for (const key in dict) {
    out.push(key + '=' + dict[key]);
  }
  const kind = pickNumber(true);
  const other = pickNumber(false);
  out.push(String(kind == 2) + String(other == 2) + String(kind != 3) + String(other != 2));
  out.push(encode('<') + encode('>') + encode('&') + encode('z'));
  out.push(prefixed() + prefixed({ prefix: 'p' }));
  return out.join(' ');
}
`);
});

// A `T | null | undefined` result read through an optional chain (`e?.get(k)`), coalesced
// although it is a call (evaluated once), a class value cast through `unknown` back to its own
// type, and a `try` assigning a local read after it.
test('optional chains to nullable results, coalesced calls, casts back to the same class and try assignments match JavaScript', async t => {
  await matches(t, `
class Element {
  reads = 0;
  constructor(private readonly values: Record<string, string | null>) {}
  get(key: string): string | null | undefined {
    this.reads++;
    return key in this.values ? this.values[key] : undefined;
  }
}
function attr(element: Element | null | undefined, key: string, prefix: string): string | undefined {
  return element?.get(key) ?? element?.get(prefix + ':' + key) ?? undefined;
}
function raw(element: Element | undefined, key: string): string {
  const value = element?.get(key);
  return value === null ? 'null' : value === undefined ? 'undefined' : value;
}
function parse(text: string): Element {
  let parsed: Element;
  try {
    if (text === 'bad') throw new Error('unreadable');
    parsed = new Element({ text }) as unknown as Element;
  } catch (error) {
    throw new Error('Invalid: ' + (error instanceof Error ? error.message : String(error)), { cause: error });
  }
  return parsed;
}
export function main(): string {
  try {
    return facts();
  } catch (error) {
    return error instanceof Error ? 'failed: ' + error.message : 'failed';
  }
}
function facts(): string {
  const element = new Element({ a: 'A', n: null, 'r:id': 'rId1' });
  const out = [attr(element, 'a', 'r'), attr(element, 'n', 'r'), attr(element, 'id', 'r'), attr(element, 'x', 'r'),
    attr(undefined, 'a', 'r'), attr(null, 'a', 'r')].map(String);
  out.push(raw(element, 'a'), raw(element, 'n'), raw(element, 'x'), raw(undefined, 'a'), String(element.reads));
  out.push(String(parse('ok').get('text')));
  try { parse('bad'); } catch (error) { out.push(error instanceof Error ? error.message : '?'); }
  return out.join(' ');
}
`);
});
