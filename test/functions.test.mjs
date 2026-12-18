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

test('module callback arrays propagate throws only from the selected call', async t => {
  await compareStrings(t, `
    function check(n: number): number { if (n > 1) throw new Error("x"); return n; }
    const table: ((x: number) => number)[] = [x => check(x)];
    function invoke(n: number): number { return table[0]!(n); }
    export function trace(): string {
      const first = invoke(1);
      try { return String(invoke(2)); }
      catch (e) { return String(first) + ":" + (e instanceof Error ? e.message : "other"); }
    }
  `, ['trace']);
});

test('maps keep closures alive after their factory returns and across replacement', async t => {
  await compareStrings(t, `
    type Handler = (n: number) => number;
    function handlers(seed: number): Map<string, Handler> {
      const result = new Map<string, Handler>();
      result.set("add", n => n + seed);
      result.set("mul", n => n * seed);
      return result;
    }
    export function trace(): string {
      const m = handlers(3);
      const add = m.get("add")!;
      m.set("add", n => n - 1);
      return [add(4), m.get("mul")!(4), m.get("add")!(4), m.get("x")?.(4) ?? -1].join(",");
    }
  `, ['trace']);
});

test('arrays own closures across returns, shared captures, spreads and indexed calls', async t => {
  await compareStrings(t, `
    type Handler = (delta: number) => number;
    function make(seed: number): Handler[] {
      let total = seed;
      const handlers: Handler[] = [
        n => { total += n; return total; },
        n => { total -= n; return total; }
      ];
      handlers.push(n => total * n);
      return handlers;
    }
    export function trace(): string {
      const fs = [() => 5];
      const a = make(fs[0]!());
      const b = make(1);
      const copy = [...a];
      return [a[0]!(2), copy[1]!(3), a[2]!(4), b[2]!(6), a[9]?.(7) ?? -1].join(",");
    }
  `, ['trace']);
});

test('typeof evaluates calls once even when their tag is statically known or nullish', async t => {
  await compareStrings(t, `
    class Source {
      calls: number = 0;
      read(): number | null | undefined {
        this.calls++;
        if (this.calls === 1) return null;
        if (this.calls === 2) return undefined;
        return this.calls;
      }
      next(): number { return ++this.calls; }
    }
    export function tags(): string {
      const s = new Source();
      return [typeof s.read(), typeof s.read(), typeof s.read(), typeof s.next(),
        String(typeof s.read() === "string"), String(s.calls)].join(",");
    }
  `, ['tags']);
});

test('void expressions run their operand once before returning undefined', async t => {
  await compareStrings(t, `
    class Counter {
      n: number = 0;
      step(): number { this.n++; return this.n; }
      bump(): void { this.n++; }
      fail(): number { this.n++; throw new Error("oops"); }
      maybe(ok: boolean): number | undefined {
        if (ok) return this.step();
        return void this.bump();
      }
      stop(): void { return void this.step(); }
    }
    function pick(n: number = 7): number { return n; }
    export function values(): string {
      const c = new Counter();
      const a = pick(void c.step());
      const b = String(void c.step());
      const d = c.maybe(false);
      c.stop();
      void 0;
      void c.n;
      void (c.step() + c.step());
      void c.n++;
      void undefined;
      const tag = typeof void c.step();
      if (tag !== "undefined" || typeof void c.step() !== "undefined") return "bad tag";
      if (!Object.is(void c.step(), undefined)) return "not undefined";
      if (typeof c.step() !== "number") return "bad number";
      if (void c.step() !== undefined) return "unexpected";
      try { return String(void c.fail()); }
      catch { return [String(a), b, String(d), String(c.n)].join(","); }
    }
  `, ['values']);
});

test('void literals pass undefined to defaults and compare as undefined', async t => {
  await compareStrings(t, `
    function pick(n: number = 7): number { return n; }
    function maybe(flag: boolean): number | undefined { return flag ? 3 : void (0); }
    export function values(): string {
      return [pick(void 0), pick(void "x"), pick(void false), pick(void null),
        Number(maybe(false) === void 0), Number(maybe(true) !== void 1)].join(",");
    }
  `, ['values']);
});

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-functions-'));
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

test('fixed arguments positions retain values in functions and methods', async t => {
  await compareStrings(t, `
    function read(a: number, b?: number): string {
      return arguments[0] + ':' + arguments[1] + ':' + arguments.length;
    }
    class Box {
      twice(n: number): number { return arguments[0] * 2; }
    }
    export function trace(): string {
      return [read(1), read(2, undefined), read(3, 0)].join(',') + ':' + new Box().twice(4);
    }
  `, ['trace']);
});

test('arguments.length observes calls before padding, defaults, dispatch and super', async t => {
  await compareStrings(t, `
    function f(a = 4, b?: number): number {
      const read = () => arguments.length;
      return read() * 100 + a + (b ?? 0);
    }
    class Base {
      count: number;
      constructor(x?: number) { this.count = arguments.length; }
      run(x?: number): number { return arguments.length; }
    }
    class Child extends Base {
      constructor(x?: number) { super(undefined); this.count += arguments.length * 10; }
      override run(x?: number): number { return super.run(x) + arguments.length * 10; }
    }
    function invoke(b: Base): number { return b.run() * 100 + b.run(undefined); }
    function mapCount(n: number): number { return n + arguments.length; }
    function defaultCount(n = arguments.length): number { return n; }
    export function trace(): string {
      return [defaultCount(), defaultCount(undefined), defaultCount(9), f(), f(undefined), f(2, undefined), f(2, 3), new Base().count, new Base(5).count,
        new Child().count, new Child(undefined).count, invoke(new Child()), invoke(new Base()),
        [0].map(mapCount)[0]!, Array.from([0], mapCount)[0]!].join(',');
    }
  `, ['trace']);
});

test('arguments.length counts rest spreads, callbacks and recursive calls', async t => {
  await compareStrings(t, `
    function rest(n = 10, ...tail: number[]): number { return arguments.length * 100 + n + tail.length; }
    function replace(match: string): string { return match + arguments.length; }
    function loop(n: number, label?: string): number {
      if (n === 0) return arguments.length;
      return arguments.length * 10 + loop(n - 1);
    }
    export function trace(): string {
      const data = [4, 5, 6];
      return [rest(), rest(undefined), rest(8, ...data), loop(2, 'x'),
        data.reduce(function(a, b) { return a + arguments.length; }, 0),
        data.map(function(v) { return arguments.length + v; })[1]!].join(',') +
        'xy'.replace(/(x)(y)/, replace) + 'ab'.replace(/a/, function() { return String(arguments.length); });
    }
  `, ['trace']);
});

const SOURCE = `
function record(out: string[], label: string, value: number): void {
  if (value < 0) return;
  if (value > 1000) throw new RangeError('too big');
  out.push(label + '=' + value);
}
function relay(out: string[], tags: Record<string, number>, value: number): void {
  record(out, 'relay', value);
  tags['last'] = value;
}
function count(values: number[]): number {
  let n = 0;
  for (const v of values) if (v > 0) n++;
  return n;
}
export function demo(values: number[]): string {
  const out: string[] = [];
  const tags: Record<string, number> = {};
  values.forEach((v, i) => record(out, 'v' + i, v));
  for (const v of values) relay(out, tags, v * 2);
  count(values);
  return out.join(',') + '|' + (tags['last'] ?? -1);
}
export function collect(out: number[], n: number): void {
  for (let i = 0; i < n; i++) out.push(i * i);
}
`;

test('void functions, call statements and changed parameters match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const inputs = [[1, -2, 3], [600], []];
  const lines = inputs.map(values => { try { return js.demo(values); } catch (error) { return 'err ' + String(error); } });
  const out = [7]; js.collect(out, 4); lines.push(out.join(','));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    ...inputs.map(values => `    match generated::demo(&[${values.map(v => v + '.0').join(', ')}]) {
        Ok(v) => println!("{}", String::from_utf16(&v).unwrap()),
        Err(e) => println!("err {e}"),
    }`),
    '    let mut out = vec![7.0];',
    '    generated::collect(&mut out, 4.0);',
    '    println!("{}", out.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('changed parameters fail closed where sharing would be lost', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['function both(a: number[], b: number[]): void { a.push(b.length); }\nexport function f(): number { const xs = [1]; both(xs, xs); return xs.length; }', /another argument/u],
    ['function add(xs: number[]): void { xs.push(1); }\nexport function f(): number { const xs = [1]; for (const x of xs) { add(xs); } return xs.length; }', /iterates/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

test('a temporary or an aliased array passed to a function that changes it matches Node.js', async t => {
  await compareStrings(t, `
    function add(xs: number[]): number[] { xs.push(1); return xs; }
    export function f(): string {
      const a = [5];
      const b = add(a);
      b.push(9);
      add([7]);
      return a.join() + '/' + add([1, 2]).join() + String(a === b);
    }
  `, ['f']);
});

test('fixed-length tuple spreads into function, method, constructor and closure calls', async t => {
  await compareStrings(t, `
    function sum3(a: number, b: number, c: number): number { return a * 100 + b * 10 + c; }
    function format(tag: string, n: number, ok: boolean, tail: string): string {
      return tag + ':' + String(n) + ':' + String(ok) + ':' + tail;
    }
    class Box {
      readonly label: string;
      constructor(a: string, b: number) { this.label = a + '=' + String(b); }
      combine(x: number, y: number, z: number): number { return x + y * 2 + z * 3; }
    }
    class Logger {
      readonly items: string[] = [];
      rec(tag: string, v: string): string { this.items.push(tag); return v; }
      makeMix(): [number, boolean] { this.items.push('tup'); return [42, true]; }
    }
    export function run(): string {
      const log = new Logger();
      const rgb: [number, number, number] | null = [2, 5, 7];
      const s = rgb ? sum3(...rgb) : -1;
      const f = format(log.rec('first', 'k'), ...log.makeMix(), log.rec('last', 'end'));
      const pair: [string, number] = ['box', 9];
      const box = new Box(...pair);
      const m = box.combine(1, ...([2, 3] as [number, number]));
      const sub: (a: number, b: number) => number = (a, b) => a - b;
      const c = sub(...([10, 4] as [number, number]));
      return [String(s), f, box.label, String(m), String(c), log.items.join(',')].join('|');
    }
  `, ['run']);
});

test('variadic tuple spread into fixed parameters fails closed', t => {
  const { write, compile } = workspace(t);
  write('entry.ts', 'function add(a: number, b?: number): number { return a + (b ?? 0); }\nexport function f(xs: [number, ...number[]]): number { return add(...xs); }');
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /require a tuple/u);
});

test('logical && with non-empty literal union LHS and Record<K, Fn> owned function values', async t => {
  await compareStrings(t, `
    type Op = (x: number) => number;
    function inc(x: number): number { return x + 1; }
    function dbl(x: number): number { return x * 2; }
    type Name = 'inc' | 'dbl';
    const OPS: Readonly<Record<Name, Op>> = { inc, dbl };
    function normalize(name: string): Name | undefined {
      return name === 'inc' || name === 'dbl' ? name : undefined;
    }
    export function lookup(name: string): Op | undefined {
      const canonical = normalize(name);
      return canonical && OPS[canonical];
    }
    export function run(): string {
      const a = lookup('inc')?.(10);
      const b = lookup('dbl')?.(10);
      const c = lookup('other')?.(10);
      return [String(a), String(b), String(c)].join('|');
    }
  `, ['run']);
});

test('structural record widening, narrowed array indexing, hyphenated dictionary constants and default data arrays', async t => {
  await compareStrings(t, `
    interface Full { algo: string; count: number; hash: string; }
    interface Swatch { hex: string; label?: string; }
    interface Column { name: string; base: Swatch; variants: readonly Swatch[]; }
    interface Stop { offset: number; color: string; }
    const NAMES = ['a', 'b'] as const;
    const LOCALES = { en: { hi: 'hello' } as Record<string, string>, 'zh-CN': { hi: 'ni hao' } as Record<string, string> } as const;
    function describe(opts: Omit<Full, 'hash'>): string {
      return opts.algo + ':' + String(opts.count);
    }
    function build(names: readonly string[] = NAMES): readonly Column[] {
      return names.map(name => ({
        name,
        base: { hex: '#fff' },
        variants: [{ hex: '#eee', label: name }],
      }));
    }
    function firstColor(stops: readonly Stop[]): string {
      if (stops.length !== 2 || stops[0]?.offset !== 0 || stops[1]?.offset !== 1) return 'none';
      return stops[0].color + '-' + stops[1].color;
    }
    export function run(): string {
      const full: Full = { algo: 'SHA-256', count: 3, hash: 'abc' };
      const cols = build();
      const custom = build(['x']);
      return [
        describe(full),
        cols.map(c => c.name + ':' + c.base.hex + ':' + String(c.base.label) + ':' + (c.variants[0]?.label ?? '')).join(','),
        custom.map(c => c.name).join(','),
        firstColor([{ offset: 0, color: 'red' }, { offset: 1, color: 'blue' }]),
        firstColor([{ offset: 0, color: 'red' }]),
        LOCALES['zh-CN']?.hi ?? '',
      ].join('|');
    }
  `, ['run']);
});

test('re-exported module data constants and optional function parameters compile cleanly', async t => {
  const { root, write, compile, run } = workspace(t);
  write('inner.ts', `
    export const ITEMS = ['one', 'two'] as const;
    export function apply(x: number, f?: (n: number) => number): number {
      return f ? f(x) : x + 1;
    }
  `);
  write('entry.ts', `
    export { ITEMS, apply } from './inner';
  `);
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    let mut mul = |n: f64| n * 3.0;',
    '    println!("{}:{}:{}", generated::ITEMS.len(), generated::apply(5.0, None), generated::apply(5.0, Some(&mut mul)));',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])).trim(), '2:6:15');
});

test('top-level destructuring, Boolean/String/Number callbacks, data-array ?? fallback, and closure-shared collections', async t => {
  await compareStrings(t, `
    const MESSAGES: Readonly<Record<'too-large' | 'ok', string>> = { 'too-large': 'big', ok: 'good' };
    const { 'too-large': tooLarge, ok } = MESSAGES;
    const DEFAULT_TAGS: readonly string[] = ['x', 'y'];
    function pickTags(tags?: readonly string[]): string {
      const active = tags ?? DEFAULT_TAGS;
      return active.join(',');
    }
    export function run(): string {
      const nonEmpty = 'a--b_c_'.split(/[-_]/).filter(Boolean);
      const strs = [1, 2, 3].map(String);
      const nums = ['4', '5'].map(Number);
      const openSet = new Set<string>(['b', 'a']);
      const scores = new Map<string, number>([['a', 1], ['b', 2]]);
      const lowest = (): string | undefined => {
        let best: string | undefined;
        let bestScore = Infinity;
        for (const k of openSet) {
          const s = scores.get(k) ?? Infinity;
          if (s < bestScore) { bestScore = s; best = k; }
        }
        return best;
      };
      const order: string[] = [];
      while (openSet.size > 0) {
        const cur = lowest();
        if (!cur) break;
        openSet.delete(cur);
        scores.set(cur, 99);
        order.unshift(cur);
      }
      return [
        tooLarge + ':' + ok,
        nonEmpty.join('.'),
        strs.join('.'),
        nums.map(n => String(n * 2)).join('.'),
        pickTags(),
        pickTags(['z']),
        order.join(','),
      ].join('|');
    }
  `, ['run']);
});

test('private module data in modules without top-level code compiles alongside top-level init loops', async t => {
  const { root, write, compile, run } = workspace(t);
  write('table.ts', `
    export const TABLE = new Uint32Array(4);
    for (let i = 0; i < 4; i++) TABLE[i] = i * 10;
  `);
  write('entry.ts', `
    import { TABLE } from './table';
    const INDEX = new Map<string, number>([['a', 1], ['b', 3]]);
    export function lookup(k: string): number {
      const i = INDEX.get(k);
      return i === undefined ? -1 : TABLE[i]!;
    }
  `);
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    let a: Vec<u16> = "a".encode_utf16().collect();',
    '    let b: Vec<u16> = "b".encode_utf16().collect();',
    '    let c: Vec<u16> = "c".encode_utf16().collect();',
    '    println!("{}:{}:{}", generated::lookup(a), generated::lookup(b), generated::lookup(c));',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])).trim(), '10:30:-1');
});

test('fallible Record<K, Fn> tables, fresh Invoke/CallFunc collections, distinct shared Map iteration, and match-to-array coercion', async t => {
  await compareStrings(t, `
    type Hash = (data: Uint8Array) => Uint8Array;
    function h1(data: Uint8Array): Uint8Array {
      if (data.length === 0) throw new RangeError('empty');
      return new Uint8Array([data[0]! + 1]);
    }
    function h2(data: Uint8Array): Uint8Array {
      return new Uint8Array([data.length]);
    }
    const HASHES: Readonly<Record<'h1' | 'h2', Hash>> = { h1, h2 };
    function getHash(name: string): Hash | undefined {
      return name === 'h1' || name === 'h2' ? HASHES[name] : undefined;
    }
    function runHash(name: string, data: Uint8Array): Uint8Array | undefined {
      const fn = getHash(name);
      const out = fn && fn(data);
      return out;
    }
    function firstCapture(xs: readonly string[]): string {
      return xs[1] ?? '';
    }
    function copyMap(src?: Map<string, number>): Map<string, number> {
      const dst = new Map<string, number>();
      if (src) {
        for (const [k, v] of src) dst.set(k, v * 2);
      }
      return dst;
    }
    export function run(): string {
      const r1 = runHash('h1', new Uint8Array([5]));
      const r2 = runHash('h2', new Uint8Array([5, 6]));
      const m = 'val 42'.match(/^val\\s+(-?\\d+)$/);
      const cap = m ? firstCapture(m) : '';
      const src = new Map<string, number>([['x', 3]]);
      const read = (): number => src.get('x') ?? 0;
      src.set('y', read() + 1);
      const dst = copyMap(src);
      return [
        String(r1?.[0]),
        String(r2?.[0]),
        cap,
        String(dst.get('x')),
        String(dst.get('y')),
      ].join('|');
    }
  `, ['run']);
});

test('dict spreads, Object.freeze, method.bind, conditional capturing closures, push spread, ??=, weak-key data and record captures', async t => {
  await compareStrings(t, `
    import { REEXPORTED_ITEMS } from './mid';
    interface Pt { x: number; y: number }
    interface ShapeDef { name: string; tags: string[] }
    const FROZEN = Object.freeze([1, 2, 3] as const);
    const cache = new WeakMap<ShapeDef, number>();
    const BASE_DEF: ShapeDef = { name: 'base', tags: ['a', 'b'] };
    const UNUSED_STUB = 1;
    void UNUSED_STUB;

    class Builder {
      private prefix: string;
      constructor(prefix: string) { this.prefix = prefix; }
      tag(n: number): string { return this.prefix + ':' + String(n); }
    }
    function buildList(fn: (b: Builder) => string[]): string[] {
      return fn(new Builder('p'));
    }
    const BUILT = buildList((b) => {
      const { tag } = { tag: b.tag.bind(b) };
      return [tag(1), tag(2)];
    });

    function mergeDict(flag: boolean): Record<string, number> {
      return { a: 1, ...(flag ? {} : { b: 2 }), c: 3 };
    }
    function makeScaler(center: Pt, scale: number): (p: Pt) => number {
      const sx = scale !== 1 ? (v: number): number => (v - center.x) * scale : (v: number) => v - center.x;
      return (p: Pt): number => sx(p.x) + (p.y - center.y);
    }
    function groupAndPush(items: string[]): string {
      const buckets: string[][] = [];
      for (let i = 0; i < items.length; i++) {
        const k = i % 2;
        if (k <= buckets.length) (buckets[k] ??= []).push(items[i]!);
      }
      const flat: string[] = [];
      for (const b of buckets) flat.push(...b);
      return flat.join(',');
    }
    const LOWER_MAP: ReadonlyMap<string, string> = new Map(
      ['Alpha', 'Beta'].map((s) => [s.toLowerCase(), s]),
    );

    export function run(): string {
      cache.set(BASE_DEF, 99);
      const d1 = mergeDict(true);
      const d2 = mergeDict(false);
      const scaler = makeScaler({ x: 10, y: 2 }, 3);
      return [
        String(FROZEN[0] + FROZEN[2]),
        String(cache.get(BASE_DEF)),
        BUILT.join('/'),
        String(Object.keys(d1).length) + ':' + String(d2['b']),
        String(scaler({ x: 14, y: 5 })),
        groupAndPush(['x', 'y', 'z']),
        LOWER_MAP.get('beta') ?? '',
        REEXPORTED_ITEMS['k'] ?? '',
      ].join('|');
    }
  `, ['run'], {
    'leaf.ts': `export const LEAF_ITEMS: Record<string, string> = { k: 'ok' };`,
    'mid.ts': `import { LEAF_ITEMS } from './leaf'; export const REEXPORTED_ITEMS = LEAF_ITEMS;`,
  });
});
