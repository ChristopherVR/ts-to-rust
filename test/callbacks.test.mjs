import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareStrings, rejects } from './support/compare.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-callbacks-'));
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
interface Gd { name: string; formula: string; args: string[] }
function identity<T>(item: T): T { return item; }
function g(line: string): Gd {
  const [name, ...rest] = line.trim().split(/\s+/);
  return { name: name!, formula: rest.join(' '), args: rest.slice(1) };
}
function check(n: number): number {
  if (n > 100) throw new RangeError('too big ' + n);
  return n;
}
export function demo(lines: string[], limit: number): string {
  const gds = lines.map(g);
  const names = gds.map(d => d.name).map(identity);
  const lengths = gds.map((d, i) => d.args.length * 10 + i);
  const long = gds.filter(d => d.args.length > 1);
  const anyEmpty = gds.some(d => d.formula === '');
  const allNamed = names.every(n => n.length > 0);
  const found = gds.find(d => d.name === 'b');
  const where = names.findIndex(n => n === 'c');
  const total = lengths.reduce((sum, n) => sum + check(n * limit), 0);
  const flat = gds.flatMap(d => d.args);
  let count = 0;
  gds.forEach((d, i) => {
    if (d.args.length === 0) return;
    count += i;
  });
  const truthy = names.filter(n => n.length);
  const joined = gds.reduce((acc: string[], d) => { acc.push(d.name.toUpperCase()); return acc; }, []);
  return names.join(',') + '|' + lengths.join(',') + '|' + long.length + '|' + anyEmpty + allNamed
    + '|' + (found === undefined ? '-' : found.formula) + '|' + where + '|' + total + '|' + flat.join('/') + '|' + count
    + '|' + truthy.length + '|' + joined.join('');
}

export function nested(rows: number[][]): number {
  return rows.map(row => row.filter(n => n % 2 === 0).reduce((a, n) => a + n, 0))
    .reduce((a, n, i) => a + n * (i + 1), 0);
}
export function early(values: number[]): string {
  return values.map(identity).map(v => {
    if (v < 0) return 'neg';
    for (const k of [1, 2, 3]) {
      if (v === k) return 'small' + k;
    }
    return 'big';
  }).join(',');
}
`;

const CASES = [[['a x y', 'b f 1 2', '', 'c q'], 1], [['b 1', 'c'], 50], [['a 1 2', 'b 3'], 50], [[], 1]];

test('array callback methods match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const outcome = f => { try { return f(); } catch (error) { return 'err ' + String(error); } };
  const lines = CASES.map(([input, limit]) => outcome(() => js.demo(input, limit)));
  const rows = [[[1, 2, 3, 4], [], [6, 7, 8]], [[2], [4], [6]]];
  lines.push(...rows.map(r => String(js.nested(r))));
  lines.push(js.early([-1, 2, 9, 3, 1]));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn t(s: &str) -> Vec<u16> { s.encode_utf16().collect() }',
    'fn main() {',
    ...CASES.map(([input, limit]) => `    match generated::demo(&[${input.map(s => `t(${JSON.stringify(s)})`).join(', ')}], ${limit}.0) {
        Ok(v) => println!("{}", String::from_utf16(&v).unwrap()),
        Err(e) => println!("err {e}"),
    }`),
    ...rows.map(r => `    println!("{}", generated::nested(&[${r.map(row => `vec![${row.map(n => n + '.0').join(', ')}]`).join(', ')}]));`),
    '    println!("{}", String::from_utf16(&generated::early(&[-1.0, 2.0, 9.0, 3.0, 1.0])).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('named callbacks use their declared prefix and the full JavaScript argument count', async t => {
  await compareStrings(t, `
let trace = '';
function visit(value: number, i: number): number {
  trace += 'v' + value + i + arguments.length;
  return value + i;
}
function empty(): void { trace += 'e' + arguments.length; }
function count(): number { return arguments.length; }
function twice(value: string, key: string, owner: Set<string>): void {
  trace += value + key + owner.size;
}
function row(value: number, key: string, owner: Map<string, number>): void {
  trace += key + value + owner.has(key);
}
function total(sum: number, value: number, index: number): number {
  return sum + value * index + arguments.length;
}
function stop(value: number): void {
  if (value === 3) throw new Error('stop');
  trace += 's' + value;
}
export function named(): string {
  trace = '';
  const xs = [2, 3, 5];
  xs.forEach(visit);
  xs.forEach(empty);
  xs.map(visit).forEach(empty);
  const mapped = Array.from(xs, visit);
  new Set(['a', 'b']).forEach(twice);
  new Map<string, number>([['a', 1], ['b', 2]]).forEach(row);
  const prefix = 'p';
  const local = (n: number, i: number): void => { trace += prefix + n + i; };
  xs.forEach(local);
  try { xs.forEach(stop); } catch (e) { trace += String(e); }
  return trace + '|' + mapped.join() + '|' + xs.reduce(total, 0) + '|' + xs.reduce(count, 0);
}
`, ['named']);
});

test('array callbacks read the original array and evaluate a computed receiver once before the seed', async t => {
  await compareStrings(t, `
let trace = '';
function numbers(): number[] { trace += 'n'; return [2, 4, 6]; }
function seed(): number { trace += 's'; return 10; }
function add(sum: number, n: number, i: number, all: readonly number[]): number {
  return sum + n + all[all.length - 1 - i]!;
}
function annotate(value: number, i: number, all: number[]): string {
  return value + '/' + (i+1) + '/' + all.length;
}
function borrow(data: string[]): string {
  const found = data.filter((value, i, all) => i === 0 || value !== all[i-1]);
  data.push('extra');
  return found.join() + data.length;
}
export function owners(): string {
  trace = '';
  const total = numbers().reduce(add, seed());
  const simple = numbers().reduce((a, b) => a + b, seed());
  const mapped = numbers().map(annotate);
  const literals = [3, 1].map((x, i, all) => x + all[i]!);
  numbers().forEach((n, i, all) => { trace += ':' + n + (n === all[i]); });
  const xs = [1, 2, 3];
  const nested = xs.map((x, i, all) => all.some((y, j, same) => j > i && y === same[j]));
  const last = xs.find((_, i, all) => i === all.length - 1);
  const pairs = xs.flatMap((x, i, all) => [x, all.length - i]);
  const words = ['a', 'a', 'b'];
  return trace + '|' + total + '|' + simple + '|' + mapped.join() + '|' + literals.join() + '|' + nested.join() + '|' + last + '|' + pairs.join() + '|' + borrow(words);
}
`, ['owners']);
});

test('callbacks fail closed where JavaScript semantics would differ', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['function rest(...args: unknown[]): number { return args.length; }\nexport function f(xs: number[]): number { return xs.map(rest).length; }', /rest parameter|unsupported/u],
    ['function change(v: number, k: string, all: Map<string, number>): void { all.delete(k); }\nexport function f(): number { const m = new Map<string, number>(); m.forEach(change); return m.size; }', /cannot change a borrowed collection argument/u],
    ['export function f(xs: number[]): number { xs.forEach((x, i, all) => { all.push(x); }); return xs.length; }', /cannot change|borrowed|cannot be changed/u],
    ['export function f(): number { const xs = [1]; xs.forEach(x => { xs.push(x); }); return xs.length; }', /cannot change the array/u],
    ['let n = 0;\nfunction next(): number { return n++; }\nexport function f(xs: number[]): number { return xs.map(x => x, next()).length; }', /thisArg/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

test('methods and built-in functions pass as callbacks without their object', async t => {
  await compareStrings(t, `
function apply(f: (x: number) => string, v: number): string { return f(v); }
class Shape { describe(n: number): string { return 'n=' + n; } static twice(x: number): number { return x * 2; } }
class P { static show(x: number): string { return 'v' + x; } }
export function bound(): string {
  const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
  const dates = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' });
  return [1000, 2500.55].map(fmt.format).join('|') + ' ' + apply(fmt.format, 1234.56) + ' '
    + [new Date(0), new Date(86400000)].map(dates.format).join('|');
}
export function methods(): string {
  const s = new Shape();
  const helpers = { up(x: string): string { return x.toUpperCase(); }, tag: (x: string) => '<' + x + '>' };
  return apply(s.describe, 3) + ' ' + [1, 2].map(Shape.twice).join(',') + ' ' + ['a', 'b'].map(helpers.up).join(',')
    + ' ' + ['c'].map(helpers.tag).join(',');
}
export function builtins(): string {
  return ['10', '10', '10'].map(parseInt).join(',') + ' ' + ['1', '2.5'].map(parseFloat).join(',') + ' '
    + ['7', '8'].map(Number.parseFloat).join(',') + ' ' + [3, 4].map(Math.sqrt).join(',') + ' ' + [1, 2].map(String).join(',');
}
export async function later(): Promise<string> {
  const fmt = new Intl.NumberFormat('en-US');
  return await Promise.resolve(12345).then(fmt.format) + (await Promise.resolve(7).then(P.show));
}
`, ['bound', 'methods', 'builtins', 'later'], {}, true);
});

test('declared functions give their name and length', async t => {
  await compareStrings(t, `
function add(a: number, b: number): number { return a + b; }
function opt(a: number, b = 2, ...rest: number[]): number { return a + b + rest.length; }
const arrow = (x: string) => x;
class U { static twice(x: number): number { return x * 2; } thrice(x: number, y: number): number { return x * y; } }
export function names(): string {
  const local = (p: number, q: number, r: number) => p + q + r;
  const anonymous = function (x: number, y?: number) { return x + (y ?? 0); };
  const u = new U();
  const o = { up(s: string): string { return s; }, down: (s: string, t: string) => s + t };
  return typeof add + add.name + add.length + opt.name + opt.length + arrow.name + arrow.length + anonymous.name
    + anonymous.length + local.name + local.length + U.twice.name + U.twice.length + u.thrice.name + u.thrice.length
    + o.up.name + o.up.length + o.down.name + o.down.length + anonymous(1) + local(1, 2, 3) + o.up('q');
}
`, ['names']);
});

// A class's method whose first step reads `this`, and a built-in method, passed without their
// object throw Node.js's TypeError when the caller calls them.
test('methods using this throw TypeError without their object', async t => {
  await compareStrings(t, `
class Log { lines: string[] = []; #count = 0; add(x: string): void { this.lines.push(x); }
  size(): number { return this.#count; } }
const attempt = (f: () => string): string => { try { return f(); } catch (e) { return (e instanceof TypeError) + ' ' + (e as Error).message; } };
export function methods(): string {
  const log = new Log();
  return [attempt(() => { ['a'].forEach(log.add); return 'done'; }), attempt(() => [1].map(log.size).join()),
    attempt(() => { ([] as string[]).forEach(log.add); return 'empty'; }), attempt(() => String([3].sort(log.size).length))].join('|');
}
export function builtins(): string {
  const s = 'abc'; const m = new Map<number, string>(); const xs = [1, 2]; const n = 1;
  return [attempt(() => [1].map(s.charAt).join()), attempt(() => [1].map(m.get).join()), attempt(() => [1].map(xs.indexOf).join()),
    attempt(() => [1.5].map(n.toFixed).join()), attempt(() => String(([] as number[]).map(s.charAt).length))].join('|');
}
export async function later(): Promise<string> {
  const log = new Log();
  return Promise.resolve('q').then(log.add).then(() => 'ok', (e: unknown) => (e as Error).message);
}
`, ['methods', 'builtins', 'later'], {}, true);
});

// Arrows stored in locals and class fields take the binding's name, as JavaScript names them.
test('function values in locals and fields give their name and length', async t => {
  await compareStrings(t, `
class Handlers { onClick = (x: number, y: number) => x + y; static parse = function (s: string) { return s.length; }; }
export function names(): string {
  let current = (a: number) => a;
  const before = current.name;
  current = (a: number) => a * 2;
  const h = new Handlers();
  return before + current.name + current(2) + h.onClick.name + h.onClick.length + Handlers.parse.name + Handlers.parse.length + h.onClick(1, 2);
}
`, ['names']);
});

// Node.js runs a TypeScript file by blanking its types: a function's source text is the original
// text with the TypeScript syntax replaced by spaces.
test('a function converted to a string gives its source text as Node.js runs the file', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
export function add(a: number, b: number): number { return a + b; }
class Shape { static   async make<T>(x: T): Promise<T> { return x; } *points(): Generator<number> { yield 1; } area(): number { return 2; } }
const arrow = <T,>(x: T): T => x;
const helpers = { up(s: string): string { return s.toUpperCase(); }, tag: async (s: string) => '<' + s + '>' };
export function texts(): string {
  const s = new Shape();
  return [String(add), \`\${arrow}\`, 'f: ' + Shape.make, s.area.toString(), String(helpers.up), String(helpers.tag), String(s.points), String(add(1, 2))].join('\\n');
}
`);
  write('package.json', '{ "type": "module" }');
  write('show.mjs', "import { texts } from './entry.ts'; console.log(JSON.stringify(texts()));");
  const expected = success(run(process.execPath, ['--no-warnings', 'show.mjs']));
  success(compile());
  write('main.rs', ['#[allow(dead_code, unused_imports)]', 'mod generated;',
    'fn main() { println!("{:?}", String::from_utf16_lossy(&generated::texts())); }'].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
});

test('function values fail closed where JavaScript would throw or differ', t => rejects(t, [
  ['a method using this after another step', `class Log { lines: string[] = []; add(x: string): void { console.log(x); this.lines.push(x); } }
export function f(): string { const log = new Log(); ['a'].forEach(log.add); return log.lines.join(); }`,
  /log\.add is a method passed without its object, and it uses `this`/u],
  ['an override using this', `class A { show(n: number): string { return 'a' + n; } }
class B extends A { tag = 'b'; override show(n: number): string { return this.tag + n; } }
export function f(): string { const a: A = new B(); return [1].map(a.show).join(); }`,
  /a\.show is a method passed without its object, and it uses `this`/u],
  ['a built-in method that does not check this', `export function f(): string { const o = {}; return ['a'].map(o.hasOwnProperty).join(); }`,
  /o\.hasOwnProperty is a built-in method passed without its object/u],
  ['a function parameter as a string', `export function f(g: () => number): string { return String(g); }`,
  /converting a function to a string gives its JavaScript source text/u],
]));

// String, Number and Boolean passed to map over arrays of unions (and of optional unions)
// convert each element as JavaScript does.
test('String, Number and Boolean map arrays of unions', async t => {
  await compareStrings(t, `
export function unions(): string {
  const n = 1; const b = n > 0;
  const s = n > 0 ? 'x' : 'y';
  const u: (number | string)[] = [0, '', 'a', 2.5, NaN, ' 7 '];
  const v: (number | boolean | string)[] = [n, b, s, -0, false, ''];
  const w: (number | string | undefined)[] = [undefined, 0, 'z', 3];
  return [[n, b].map(String).join(' '), [n, b].map(Number).join(' '), [n, b].map(Boolean).join(' '),
    u.map(String).join(','), u.map(Number).join(','), u.map(Boolean).join(','),
    v.map(String).join(','), v.map(Number).join(','), v.map(Boolean).join(','),
    w.map(String).join(','), w.map(Boolean).join(',')].join('|');
}`, ['unions']);
});
