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
    ['function add(xs: number[]): void { xs.push(1); }\nexport function f(): number { add([1, 2]); return 0; }', /needs a local/u],
    ['function add(xs: number[]): void { xs.push(1); }\nexport function f(): number { const xs = [1]; for (const x of xs) { add(xs); } return xs.length; }', /iterates/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
