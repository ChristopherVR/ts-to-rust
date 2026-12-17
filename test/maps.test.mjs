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
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-maps-'));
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
export const KINDS: ReadonlySet<string> = new Set(['bar', 'line', 'area', 'bar']);
const EXTRA = new Set([...KINDS, 'pie', 'line']);
const LABELS = new Map<string, number>([['a', 1], ['b', 2], ['a', 3]]);

export interface Item { name: string; size: number }
export interface Index { name: string; byKey: Map<string, number> }

export function kinds(): string[] { return [...KINDS]; }
export function extra(): string { return Array.from(EXTRA).join(',') + '|' + EXTRA.size; }
export function isKind(k: string): boolean { return KINDS.has(k); }
export function label(k: string): number { return LABELS.get(k) ?? -1; }

export function tally(words: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  let out = '';
  for (const [k, v] of counts) out += k + '=' + v + ';';
  return out + counts.size;
}

export function numbers(nan: number): string {
  const m = new Map<number, string>();
  m.set(nan, 'nan').set(-0, 'zero');
  m.set(1, 'one');
  m.set(0, 'zero2');
  const deleted = m.delete(nan);
  m.set(nan, 'nan2');
  const keys = [...m.keys()].map(k => String(k)).join(',');
  const has = m.has(-0) && m.has(nan) && !m.has(2);
  return keys + '|' + [...m.values()].join(',') + '|' + has + deleted + '|' + m.get(0) + '|' + m.get(5);
}

export function negativeZeroKey(): number {
  const s = new Set<number>([-0, 0, 1 / 0]);
  let out = 0;
  for (const v of s) out = out * 10 + (1 / v > 0 ? 1 : 2);
  return out * 10 + s.size;
}

export function order(steps: readonly string[]): string {
  const m = new Map<string, number>();
  let i = 0;
  for (const step of steps) {
    i++;
    if (step.startsWith('-')) {
      if (!m.delete(step.slice(1))) i += 100;
    } else if (step === '!') {
      m.clear();
    } else {
      m.set(step, i);
    }
  }
  const parts: string[] = [];
  m.forEach((value, key) => {
    if (value > 50) return;
    parts.push(key + value);
  });
  return parts.join(',') + '|' + i;
}

function addAll(target: Set<string>, values: readonly string[]): void {
  for (const v of values) target.add(v);
}

function bump(target: Map<string, number>, key: string): void {
  target.set(key, (target.get(key) ?? 0) + 1);
}

function bumpTwice(target: Map<string, number>, key: string): void {
  bump(target, key);
  bump(target, key);
}

export function sets(values: readonly string[]): string {
  const s = new Set<string>(values);
  addAll(s, ['z', 'a']);
  const removed = s.delete('a');
  const parts: string[] = [];
  s.forEach(v => { parts.push(v); });
  return parts.join(',') + '|' + removed + '|' + Array.from(s).length + '|' + [...s.values()].join('');
}

export function changedByCallee(keys: readonly string[]): string {
  const m = new Map<string, number>([['seed', 10]]);
  for (const k of keys) bumpTwice(m, k);
  bump(m, 'seed');
  return [...m.keys()].join(',') + '|' + [...m.values()].join(',');
}

export function nested(): string {
  const outer = new Map<string, Map<string, number>>();
  const inner = new Map<string, number>([['x', 1]]);
  inner.set('y', 2);
  outer.set('a', inner);
  outer.set('b', new Map([['z', 3]]));
  outer.set('a', new Map(outer.get('a') ?? new Map<string, number>()));
  let out = '';
  outer.forEach((m, k) => {
    for (const [ik, iv] of m) out += k + ik + iv;
  });
  const copy = new Map(outer);
  copy.delete('a');
  return out + '|' + copy.size + outer.size + '|' + (outer.get('b')?.get('z') ?? -1);
}

export function records(items: Item[]): string {
  const byName = new Map<string, Item>();
  for (const item of items) byName.set(item.name, item);
  let sizes = 0;
  for (const item of byName.values()) sizes += item.size;
  const names: string[] = [];
  for (const name of byName.keys()) names.push(name);
  return sizes + ':' + (byName.get('b')?.size ?? -1) + ':' + names.join('');
}

export function index(name: string, keys: readonly string[]): Index {
  const byKey = new Map<string, number>();
  keys.forEach((key, i) => { byKey.set(key, i); });
  return { name, byKey };
}

export function lookup(table: Index, key: string): number {
  return table.byKey.get(key) ?? -1;
}

export function weigh(m: ReadonlyMap<string, number>): number {
  let sum = 0;
  for (const [, v] of m) sum += v;
  return sum * 100 + m.size;
}

export function booleans(values: readonly boolean[]): string {
  const seen = new Map<boolean, number>();
  values.forEach((v, i) => { if (!seen.has(v)) seen.set(v, i); });
  return [...seen.keys()].map(b => b ? 'T' : 'F').join(',') + '|' + [...seen.values()].join(',');
}

export function optionalValues(): string {
  const m = new Map<string, string | undefined>([['a', undefined], ['b', 'B']]);
  return String(m.get('a') ?? 'none') + (m.has('a') ? 'Y' : 'N') + String(m.get('b')) + String(m.get('c'));
}

export function spreads(xs: readonly number[]): number[] {
  const s = new Set(xs);
  return [0, ...s, ...xs, 9];
}
`;

test('Map and Set follow JavaScript semantics', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const t16 = text => `t(${JSON.stringify(text)})`;
  const list = values => `&[${values.map(t16).join(', ')}]`;
  const lines = [];
  const rust = [];
  const text = (value, call) => {
    lines.push(String(value));
    rust.push(`println!("{}", s(&g::${call}));`);
  };
  const plain = (value, call) => {
    lines.push(String(value));
    rust.push(`println!("{}", g::${call});`);
  };
  lines.push(js.kinds().join('|'));
  rust.push('println!("{}", g::kinds().iter().map(|v| String::from_utf16(v).unwrap()).collect::<Vec<_>>().join("|"));');
  text(js.extra(), 'extra()');
  for (const k of ['bar', 'pie', '']) plain(js.isKind(k), `is_kind(${t16(k)})`);
  for (const k of ['a', 'b', 'c']) plain(js.label(k), `label(${t16(k)})`);
  for (const words of [[], ['b', 'a', 'b', 'c', 'a', 'b']]) text(js.tally(words), `tally(${list(words)})`);
  text(js.numbers(NaN), 'numbers(f64::NAN)');
  plain(js.negativeZeroKey(), 'negative_zero_key()');
  for (const steps of [['a', 'b', 'c', '-a', 'a', 'b'], ['x', '-y', 'y', '!', 'z', '-z', 'z', 'w'],
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', '-a', '-b', '-c', '-d', '-e', '-f', '-g', '-h', '-i', '-j', 'k', 'a']]) {
    text(js.order(steps), `order(${list(steps)})`);
  }
  for (const values of [[], ['c', 'a', 'b', 'c', 'a']]) text(js.sets(values), `sets(${list(values)})`);
  text(js.changedByCallee(['q', 'seed', 'p', 'q']), `changed_by_callee(${list(['q', 'seed', 'p', 'q'])})`);
  text(js.nested(), 'nested()');
  const items = [['a', 1], ['b', 2], ['a', 5]];
  text(js.records(items.map(([name, size]) => ({ name, size }))),
    `records(&[${items.map(([name, size]) => `g::Item { name: ${t16(name)}, size: ${size}.0 }`).join(', ')}])`);
  for (const key of ['y', 'x', 'q']) {
    plain(js.lookup(js.index('n', ['x', 'y', 'x']), key), `lookup(&g::index(${t16('n')}, ${list(['x', 'y', 'x'])}), ${t16(key)})`);
  }
  plain(js.weigh(new Map([['a', 1], ['b', 2]])), 'weigh(&Map::from_entries(vec![(t("a"), 1.0), (t("b"), 2.0)]))');
  text(js.booleans([true, true, false, true]), 'booleans(&[true, true, false, true])');
  text(js.optionalValues(), 'optional_values()');
  lines.push(js.spreads([3, 1, 3]).join(','));
  rust.push('println!("{}", g::spreads(&[3.0, 1.0, 3.0]).iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));');

  success(compile());
  write('main.rs', [
    '#[allow(unused_imports, dead_code)]',
    'mod generated;',
    'use generated as g;',
    'use generated::__tsr_map::Map;',
    'fn t(text: &str) -> Vec<u16> { text.encode_utf16().collect() }',
    'fn s(value: &[u16]) -> String { String::from_utf16(value).unwrap() }',
    'fn main() {',
    ...rust.map(line => '    ' + line),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const actual = success(run(executable, [])).split(/\r?\n/u);
  assert.equal(actual.length, lines.length);
  for (let i = 0; i < lines.length; i++) assert.equal(actual[i], lines[i], `line ${i}: ${rust[i]}`);
});

test('Map and Set forEach supply the value, key and original collection exactly once per call', async t => {
  await compareStrings(t, `
let calls = 0;
function words(): Map<string, number> {
  calls++;
  return new Map<string, number>([['a', 1], ['b', 2]]);
}
function summarize(data: ReadonlySet<string>): string {
  let out = '';
  data.forEach(function(value, key, all) {
    out += value + key + all.has(key) + all.size + arguments.length;
  });
  return out;
}
function beforeClear(data: Map<string, number>): number {
  let total = 0;
  data.forEach((_, key, owner) => { total += owner.get(key) ?? 0; });
  data.clear();
  return total;
}
export function owners(): string {
  let out = '';
  words().forEach((v, k, map) => { out += k + v + map.size + map.get(k); });
  const keys = new Set<number>([-0, 2, NaN, NaN]);
  keys.forEach((v, k, all) => { out += String(1 / v) + ':' + k + all.has(v); });
  keys.forEach((_, k) => { out += String(k); });
  const other = words();
  return out + calls + summarize(new Set(['x', 'y', 'x'])) + beforeClear(other) + other.size;
}
`, ['owners']);
});

test('Map and Set fail closed where JavaScript semantics would differ', t => {
  const { write, compile } = workspace(t);
  const map = 'const m = new Map<string, number>([["a", 1]]);';
  for (const [source, message] of [
    ['interface P { x: number }\nexport function f(p: P): number { const m = new Map<P, number>(); m.set(p, 1); return m.size; }',
      /keys must be numbers, strings, booleans, symbols or class instances/u],
    ['export function f(): number { const m = new WeakMap<object, number>(); return m.has({}) ? 1 : 0; }', /a dynamic value \(from unknown, object or JSON.parse\) as a weak key or target is unsupported/u],
    [`export function f(): number { ${map} for (const k of m.keys()) m.delete(k); return m.size; }`, /cannot change while it is iterated/u],
    [`export function f(): number { ${map} m.forEach((v, k) => { m.set(k, v + 1); }); return m.size; }`, /cannot change while it is iterated/u],
    [`function g(x: Map<string, number>): void { x.clear(); }\nexport function f(): number { ${map} for (const [k] of m) { if (k) g(m); } return m.size; }`,
      /cannot change while it is iterated/u],
    // A module-level Map that functions change is module state (test/module-state.test.mjs); a
    // read in a statement that may change it fails closed (conservatively, even under a spread).
    ['const CACHE = new Map<string, number>();\nexport function f(k: string): number { CACHE.set(k, 1); return [...CACHE.keys()].map(key => { CACHE.delete(key); return 1; }).length; }',
      /surrounding statement may change/u],
    [`export function f(): number { ${map} const r = m.set("b", 2); return r.size; }`, /Map\.set must be a statement/u],
    [`export function f(): number { ${map} for (const pair of m) m.delete(pair[0]); return m.size; }`, /cannot change while it is iterated/u],
    [`export function f(): number { ${map} for (const pair of m) { m.forEach(() => {}); m.delete(pair[0]); } return m.size; }`, /cannot change while it is iterated/u],
    [`export function f(): number { ${map} return Array.from(m, pair => m.delete(pair[0])).length; }`, /cannot use the collection it reads/u],
    [`export function f(): number { ${map} const it = m[Symbol.iterator](); m.clear(); return it.next().done ? 0 : 1; }`, /a collection iterator keeps a copy/u],
    [`export function f(): number { ${map} const it = m.keys(); m.set("b", 2); return it.next().done ? 0 : 1; }`,
      /a keys\(\) iterator keeps a copy of m, which changes later/u],
    [`function g(x: ReadonlyMap<string, number>, ok: boolean): number { return ok ? x.size : 0; }\nexport function f(): number { ${map} return g(m, m.delete("a")); }`,
      /use Map\.delete as a statement/u],
    [`export function f(): number { ${map} m.forEach((v, k, all) => { all.delete(k); }); return m.size; }`, /cannot change|borrowed/u],
    ['export function f(): number { const s = new Set<string>(["a"]); s.forEach((v, again, all) => { all.add(again); }); return s.size; }',
      /cannot change|borrowed/u],
    ['export class M<K> extends Promise<number> { k?: K; }\nexport function f(): number { return 1; }', /M must be generic in its value, as class M<T> extends Promise<T>/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
