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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-records-'));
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

const SHAPES = `
export interface Point { x: number; y: number }
export type Vec2 = { x: number; y: number };
export interface Box { min: Point; max: Point; label?: string }
export const ORIGIN_LABEL = 'origin';
export const NS = { w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', r: 'r' } as const;
export const CORNERS: readonly Point[] = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 3 }];
export const PATH_DATA = { points: [{ x: 1, y: 1 }], closed: false };
export function pt(x: number, y: number): Point { return { x: x * 2, y }; }
export const BUILT: Record<string, Point[]> = { a: [pt(1, 2), pt(3, 4)], b: [] };
`;

const SOURCE = `
import { type Box, type Point, type Vec2, BUILT, CORNERS, NS, ORIGIN_LABEL, PATH_DATA } from './shapes';

export function builtSum(key: string): number {
  const points = BUILT[key];
  if (points === undefined) return -1;
  let sum = points.length * 100;
  for (const point of points) sum += point.x * 10 + point.y;
  return sum;
}

export interface Run { text: string; size?: number }
export interface Path { points: readonly Point[]; closed: boolean }

export const DEFAULT_RUN: Run = { text: 'default' };

export function nsLength(): number {
  return NS.w.length * 10 + NS.r.length;
}

export function cornerSum(): number {
  return centroid(CORNERS).x + CORNERS.length + nth(CORNERS, 2) + runSize(DEFAULT_RUN);
}

export function dataPath(): Path {
  return { points: CORNERS, closed: PATH_DATA.closed };
}

export function dataPathCount(): number {
  return dataPath().points.length * 10 + PATH_DATA.points.length + (dataPath().closed ? 100 : 0);
}

export function add(a: Point, b: Vec2): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

/** Inferred anonymous record result, as in upstream preset geometry helpers. */
export function gd(name: string, formula: string) {
  return { name, formula };
}

export function gdSize(name: string): number {
  const guide = gd(name, 'val 0');
  return guide.name.length * 100 + guide.formula.length;
}

export function makeRun(text: string, size?: number): Run {
  return size === undefined ? { text } : { text, size };
}

export function runSize(run: Run, fallback = 11): number {
  if (run.size !== undefined) return run.size * 2;
  return fallback;
}

export function labelOf(box: Box): string {
  return box.label ?? ORIGIN_LABEL;
}

export function width(box: Box): number {
  return box.max.x - box.min.x;
}

export function centroid(points: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  const count = points.length === 0 ? 1 : points.length;
  return { x: x / count, y: y / count };
}

export function nth(points: readonly Point[], index: number): number {
  const point = points[index];
  if (point === undefined) return -1;
  return point.x * 10 + point.y;
}

export function find(points: readonly Point[], x: number): Point | undefined {
  for (const point of points) if (point.x === x) return point;
  return undefined;
}

export function square(size: number): Path {
  const points: Point[] = [];
  points.push({ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size });
  return { points, closed: size > 0 };
}

export function perimeterPoints(size: number): number {
  const path = square(size);
  let total = 0;
  for (const point of path.points) total += point.x + point.y;
  return total + path.points.length * 1000 + (path.closed ? 1 : 0) + centroid(path.points).x;
}

export function boxOf(a: Point, b: Point, label?: string): Box {
  const min = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) };
  const max = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) };
  return label === undefined ? { min, max } : { min, max, label };
}
`;

test('records, optional fields and parameters, inferred results and moves match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('shapes.ts', SHAPES);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const t16 = text => `t(${JSON.stringify(text)})`;
  const p = (x, y) => `g::Point { x: ${x}_f64, y: ${y}_f64 }`;
  const points = [[], [[1, 2]], [[1, 2], [3, -4], [5, 6]]];
  const lines = [];
  const rust = [];
  const show = value => JSON.stringify(value);
  lines.push(show(js.add({ x: 1, y: 2 }, { x: 3.5, y: -1 })));
  rust.push(`{ let r = g::add(&${p(1, 2)}, &${p(3.5, -1)}); println!("{{\\"x\\":{},\\"y\\":{}}}", r.x, r.y); }`);
  for (const name of ['', 'gd', 'adj1']) {
    lines.push(String(js.gdSize(name)));
    rust.push(`println!("{}", g::gd_size(${t16(name)}));`);
  }
  for (const size of [undefined, 0, 7]) {
    lines.push(String(js.runSize(js.makeRun('x', size))), String(js.runSize(js.makeRun('x', size), 3)));
    const arg = size === undefined ? 'None' : `Some(${size}_f64)`;
    rust.push(`println!("{}", g::run_size(&g::make_run(t("x"), ${arg}), None));`,
      `println!("{}", g::run_size(&g::make_run(t("x"), ${arg}), Some(3.0)));`);
  }
  for (const label of [undefined, '', 'named']) {
    const box = js.boxOf({ x: 4, y: 1 }, { x: -2, y: 9 }, label);
    lines.push(`${js.width(box)} ${js.labelOf(box)}`);
    const arg = label === undefined ? 'None' : `Some(${t16(label)})`;
    rust.push(`{ let b = g::box_of(&${p(4, 1)}, &${p(-2, 9)}, ${arg}); println!("{} {}", g::width(&b), String::from_utf16(&g::label_of(&b)).unwrap()); }`);
  }
  for (const list of points) {
    const arr = `&[${list.map(([x, y]) => p(x, y)).join(', ')}]`;
    const c = js.centroid(list.map(([x, y]) => ({ x, y })));
    lines.push(`${c.x} ${c.y}`);
    rust.push(`{ let c = g::centroid(${arr}); println!("{} {}", c.x, c.y); }`);
    for (const index of [-1, 0, 1, 2, 5, 0.5]) {
      lines.push(String(js.nth(list.map(([x, y]) => ({ x, y })), index)));
      rust.push(`println!("{}", g::nth(${arr}, ${index}_f64));`);
    }
    for (const x of [1, 3, 9]) {
      const found = js.find(list.map(([px, py]) => ({ x: px, y: py })), x);
      lines.push(found ? `${found.x},${found.y}` : 'none');
      rust.push(`println!("{}", g::find(${arr}, ${x}_f64).map_or("none".to_owned(), |f| format!("{},{}", f.x, f.y)));`);
    }
  }
  for (const key of ['a', 'b', 'c']) {
    lines.push(String(js.builtSum(key)));
    rust.push(`println!("{}", g::built_sum(${JSON.stringify(key)}.encode_utf16().collect::<Vec<u16>>()));`);
  }
  lines.push(String(js.nsLength()), String(js.cornerSum()), String(js.dataPathCount()), String(js.DEFAULT_RUN.text.length));
  rust.push('println!("{}", g::ns_length());', 'println!("{}", g::corner_sum());', 'println!("{}", g::data_path_count());',
    'println!("{}", g::DEFAULT_RUN.text.len());');
  for (const size of [0, 2, 5]) {
    lines.push(String(js.perimeterPoints(size)));
    rust.push(`println!("{}", g::perimeter_points(${size}_f64));`);
  }

  success(compile());
  write('main.rs', [
    '#[allow(unused_imports, dead_code)]',
    'mod generated;',
    'use generated as g;',
    'fn t(text: &str) -> Vec<u16> { text.encode_utf16().collect() }',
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

test('record methods accept callbacks and preserve repeated calls', async t => {
  await compareStrings(t, `
interface M { run(f: () => number): number }
export function f(m: M): number { return m.run(() => 1); }
export function main(): string {
  const m: M = { run(callback) { return callback() + callback(); } };
  return String(f(m));
}
`, ['main']);
});

test('records compared with === are compared by identity', t => compareStrings(t, `
interface Point { x: number; y: number }
export function same(a: Point, b: Point): boolean { return a === b; }
export function run(): string {
  const p: Point = { x: 1, y: 2 };
  const q: Point = { x: 1, y: 2 };
  const alias = p;
  const list = [p, q];
  return \`\${same(p, p)} \${same(p, q)} \${same(alias, p)} \${p !== q} \${list.indexOf(p)} \${list.indexOf(q)} \${list.includes({ x: 1, y: 2 })}\`;
}
`, ['run']));

test('Object.keys, values and entries of an inline literal match JavaScript', async t => {
  await compareStrings(t, `
let calls = '';
function tick(x: number): number { calls += x; return x; }
export function literal(): string {
  const keys = Object.keys({ b: 'x', a: 'y', 10: 'z', 2: 'w' });
  const values = Object.values({ one: tick(1), two: tick(2) });
  const entries = Object.entries({ k: tick(3), j: tick(4) });
  return keys.join() + '|' + values.join() + '|' + JSON.stringify(entries) + '|' + Object.keys({ z: tick(5) }).length + calls;
}
`, ['literal']);
});

test('a field that can only be undefined reads as undefined whether it is set or not', async t => {
  await compareStrings(t, `
interface O { a?: undefined; b: number }
const use = (n: number, x?: undefined): string => n + ':' + (x === undefined);
const g = (o?: O): string => { const x = o && o.a; const v = o?.a; return use(o ? o.b : 0, x) + (v === undefined) + String(x); };
export function f(): string { return g() + g({ b: 1 }) + g({ b: 2, a: undefined }); }
`, ['f']);
});

// Each field of an object being made is a local named after it: names that differ only in underscores or
// in how they are cased stay apart.
test('fields with underscores and like names are set apart', async t => {
  await compareStrings(t, `class Box {
  _v = 1; v = 2; __tsr_v = 3; aB = 4; a_b = 5; _ = 6; v_ = 7; a__b = 8;
  all(): string { return [this._v, this.v, this.__tsr_v, this.aB, this.a_b, this._, this.v_, this.a__b].join(); }
}
export function main(): string { return new Box().all(); }`, ['main']);
});
