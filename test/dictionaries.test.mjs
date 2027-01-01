import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareStrings } from './support/compare.mjs';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-dicts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function run(command, args) {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  return {
    root, run, write,
    compile: () => {
      const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
      return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
        ...(emitter ? ['--emitter', emitter] : [])]);
    },
  };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

const SOURCE = `
export const SIZES: Record<string, number> = { small: 1, '2': 20, medium: 5, 10: 100, large: 9, '01': 7, small2: 3 };

export interface Definition { name: string; avLst?: Record<string, number> }

export const DEFINITIONS: Record<string, Definition> = {
  rect: { name: 'rect' },
  roundRect: { name: 'roundRect', avLst: { adj: 16667 } },
};

export function size(name: string): number {
  return SIZES[name] ?? -1;
}

export function adjust(shape: string, guide: string): number {
  const definition = DEFINITIONS[shape];
  if (definition === undefined) return -1;
  const values = definition.avLst;
  if (values === undefined) return -2;
  return values[guide] ?? -3;
}

export function keys(): string[] {
  return Object.keys(SIZES);
}

export function total(): number {
  let sum = 0;
  for (const value of Object.values(SIZES)) sum += value;
  return sum + (SIZES.medium ?? 0) * 1000;
}

export function countKeys(words: readonly string[]): string[] {
  const counts: Record<string, number> = {};
  for (const word of words) counts[word] = (counts[word] ?? 0) + 1;
  return Object.keys(counts);
}

export function countValues(words: readonly string[]): number[] {
  const counts: Record<string, number> = {};
  for (const word of words) counts[word] = (counts[word] ?? 0) + 1;
  counts.extra = 42;
  return Object.values(counts);
}

export function lookup(table: Readonly<Record<string, string>>, key: string): string {
  return table[key] ?? table.fallback ?? '?';
}
`;

test('string-keyed dictionaries follow JavaScript lookup and property order', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const t16 = text => `t(${JSON.stringify(text)})`;
  const list = values => `&[${values.map(t16).join(', ')}]`;
  const lines = [];
  const rust = [];
  for (const name of ['small', '2', '10', '01', '1', 'missing', '']) {
    lines.push(String(js.size(name)));
    rust.push(`println!("{}", g::size(${t16(name)}));`);
  }
  for (const [shape, guide] of [['rect', 'adj'], ['roundRect', 'adj'], ['roundRect', 'adj2'], ['nope', 'adj']]) {
    lines.push(String(js.adjust(shape, guide)));
    rust.push(`println!("{}", g::adjust(${t16(shape)}, ${t16(guide)}));`);
  }
  lines.push(js.keys().join('|'), String(js.total()));
  rust.push('println!("{}", s(&g::keys()));', 'println!("{}", g::total());');
  for (const words of [[], ['b', 'a', 'b'], ['3', 'x', '1', '3', '4294967295', '4294967294', '007', '7']]) {
    lines.push(js.countKeys(words).join('|'), js.countValues(words).join('|'));
    rust.push(`println!("{}", s(&g::count_keys(${list(words)})));`,
      `println!("{}", g::count_values(${list(words)}).iter().map(|v| v.to_string()).collect::<Vec<_>>().join("|"));`);
  }
  for (const key of ['a', 'fallback', 'z']) {
    for (const table of [{}, { a: 'A' }, { a: 'A', fallback: 'F' }]) {
      lines.push(js.lookup(table, key));
      const entries = Object.entries(table).map(([k, v]) => `(${t16(k)}, ${t16(v)})`).join(', ');
      rust.push(`println!("{}", String::from_utf16(&g::lookup(&Dict::from_entries(vec![${entries}]), ${t16(key)})).unwrap());`);
    }
  }

  success(compile());
  write('main.rs', [
    '#[allow(unused_imports, dead_code)]',
    'mod generated;',
    'use generated as g;',
    'use generated::__tsr_dict::Dict;',
    'fn t(text: &str) -> Vec<u16> { text.encode_utf16().collect() }',
    'fn s(values: &[Vec<u16>]) -> String { values.iter().map(|v| String::from_utf16(v).unwrap()).collect::<Vec<_>>().join("|") }',
    'fn main() {',
    ...rust.map(line => '    ' + line),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const actual = success(run(executable, [])).split(/\r?\n/u);
  assert.equal(actual.length, lines.length);
  for (let index = 0; index < lines.length; index++) {
    assert.equal(actual[index], lines[index], `line ${index}: ${rust[index]}`);
  }
});

test('reading an inherited Object.prototype name panics instead of diverging', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', 'export const D: Record<string, number> = { a: 1 };\nexport function f(k: string): number { return D[k] ?? -1; }\n');
  success(compile());
  write('main.rs', '#[allow(dead_code)] mod generated;\nfn main() { let k: Vec<u16> = std::env::args().nth(1).unwrap().encode_utf16().collect(); println!("{}", generated::f(k)); }\n');
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, ['a'])), '1');
  assert.equal(success(run(executable, ['b'])), '-1');
  const inherited = run(executable, ['toString']);
  assert.notEqual(inherited.status, 0);
  assert.match(inherited.stderr, /inherited Object\.prototype property/u);
});

test('dictionaries fail closed on prototype and sharing hazards', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(): number { const d: Record<string, number> = { __proto__: 1 }; return d.a ?? 0; }', /__proto__|TS/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

// `undefined` and `null` have no entries to copy.
test('spreads of dictionaries that may be missing match Node.js', t => compareStrings(t, `
type Side = 'mine' | 'theirs';
interface Holder { own?: Record<string, number>; maybe: Record<string, number> | null | undefined }
function widen(own: Readonly<Record<string, Side>> | undefined, add: string): Record<string, Side> { const out = { ...own }; out[add] = 'mine'; return out; }
function nul(own: Record<string, number> | null): Record<string, number> { const out: Record<string, number> = { first: 1, ...own, last: 2 }; return out; }
function both(own: Record<string, number> | null | undefined, h: Holder): Record<string, number> {
  const out: Record<string, number> = { ...own, ...h.own, ...h.maybe }; out['z'] = 26; return out; }
function frozen(a: Readonly<Record<string, number>> | undefined): Readonly<Record<string, number>> { return { ...a }; }
const calls: string[] = [];
function made(n: number): Record<string, number> | undefined { calls.push('m' + n); return n ? { [String(n)]: n, k: n } : undefined; }
function order(): Record<string, number> { const o: Record<string, number> = { ...made(0), ...made(3), b: calls.length, ...made(1) }; return o; }
export function main(): string {
  const c: Record<string, Side> = { b: 'theirs', a: 'mine' };
  const h: Holder = { own: { x: 1, a: 5 }, maybe: null };
  const got = both({ a: 1, '10': 2, '2': 3 }, h);
  const kept: Record<string, number> = { q: 1 };
  const copy = nul(kept); kept['q'] = 9; copy['first'] = 7;
  const f = frozen(kept);
  const sides = [widen(undefined, 'x'), widen(c, 'x'), widen(c, 'b'), c];
  const counts = [got, both(null, { maybe: { m: 1 } }), both(undefined, { maybe: undefined }), nul(null), copy, kept, f, frozen(undefined), order()];
  return JSON.stringify(sides) + JSON.stringify(counts) + (f === kept) + calls.join();
}
`, ['main']));
test('the same with dictionaries nothing shares', t => compareStrings(t, `
function size(own: Readonly<Record<string, number>> | undefined, more: Readonly<Record<string, number>> | null): string {
  const all = { ...own, ...more };
  return Object.entries(all).map(([key, value]) => key + value).join();
}
export function main(): string { return [size(undefined, null), size({ b: 1, a: 2 }, null), size({ b: 1, a: 2 }, { c: 3, b: 4 }), size(undefined, { '2': 1, '1': 0 })].join(';'); }
`, ['main']));
