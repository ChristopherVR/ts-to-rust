import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-closures-'));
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
interface Para { text: string; size: number }
interface Doc { title: string; paras: Para[] }

function walk(doc: Doc, visit: (p: Para) => void): void {
  for (const p of doc.paras) visit(p);
}
function countWhere(items: readonly Para[], test: (p: Para) => boolean): number {
  let n = 0;
  for (const item of items) if (test(item)) n++;
  return n;
}
// Passing a function-typed parameter on to another function.
function countTwice(items: readonly Para[], test: (p: Para) => boolean): number {
  return countWhere(items, test) + countWhere(items, test);
}
function each(xs: readonly number[], f?: (x: number) => void): void {
  for (const x of xs) f?.(x);
}
function maybe(x: number, f?: (x: number) => number): number {
  if (f) return f(x);
  return -1;
}
function mapped(x: number, f?: (x: number) => number): number {
  return f?.(x) ?? -2;
}
function times(n: number, nextId: () => number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(nextId());
  return out;
}
function sumBy(xs: readonly number[], f: (x: number) => number): number {
  let total = 0;
  for (const x of xs) total += f(x);
  return total;
}
function label(xs: readonly string[], f: (s: string, i: number) => string): string {
  return xs.map((s, i) => f(s, i)).join(',');
}
function isLong(p: Para): boolean { return p.text.length > 2; }
function shout(s: string, i: number): string { return s.toUpperCase() + i; }
function check(n: number): number {
  if (n > 50) throw new RangeError('too big ' + n);
  return n;
}
function firstOver(xs: readonly number[], limit: number, found: (x: number) => string | undefined): string {
  for (const x of xs) {
    if (x > limit) return found(x) ?? 'none';
  }
  return 'absent';
}

const WORD_INDEX: readonly ((i: number) => number)[] = [
  (idx) => idx,
  (idx) => (5 * idx + 1) % 16,
  function (idx) { return (3 * idx + 5) % 16; },
];
function add(x: number, y: number): number { return x + y; }
function mul(x: number, y: number): number { return x * y; }
const OPS = [add, mul] as const;
const HANDLERS: Record<string, (x: number) => number> = {
  double: x => x * 2,
  negate: x => -x,
};

export function visitors(sizes: number[]): string {
  const doc: Doc = { title: 'd', paras: sizes.map(size => ({ text: 'p'.repeat(size), size })) };
  let total = 0;
  const names: string[] = [];
  walk(doc, p => { total += p.size; names.push(p.text); });
  const long = countWhere(doc.paras, isLong) + countTwice(doc.paras, p => p.size % 2 === 0);
  return names.join('/') + '|' + total + '|' + long;
}

export function counters(n: number): string {
  let id = 100;
  const ids = times(n, () => id++);
  let calls = 0;
  const next = (): number => {
    calls += 1;
    return calls * 10;
  };
  const more = times(n, next);
  return ids.join(',') + '|' + id + '|' + more.join(',') + '|' + calls;
}

export function optionals(xs: number[]): string {
  let seen = 0;
  each(xs, x => { seen += x; });
  each(xs);
  const half = (x: number) => x / 2;
  return seen + '|' + maybe(4, half) + '|' + maybe(4) + '|' + mapped(6, half) + '|' + mapped(6);
}

export function helpers(xs: number[]): string {
  const offset = xs.length;
  const scale = (x: number): number => x * 3;
  const shift = (x: number): number => scale(x) + offset;
  function square(x: number): number {
    return x * x;
  }
  const odd = (x: number) => x % 2 === 1;
  let odds = 0;
  for (const x of xs) if (odd(x)) odds++;
  return shift(2) + '|' + sumBy(xs, square) + '|' + sumBy(xs, shift) + '|' + odds
    + '|' + label(['a', 'b'], shout) + '|' + label(['x', 'y'], (s, i) => s + '=' + (i + offset));
}

export function tables(k: number, key: string): string {
  const pick = WORD_INDEX[k % 3]!;
  const handled = HANDLERS[key]?.(k) ?? 0;
  return WORD_INDEX[1]!(k) + '|' + OPS[0]!(k, 2) + '|' + OPS[1]!(k, 2) + '|' + sumBy([1, 2, 3], pick)
    + '|' + handled;
}

export function nested(xs: number[]): string {
  let count = 0;
  const tally = (x: number): number => {
    const plus = (y: number): number => y + x;
    return sumBy(xs, plus);
  };
  each(xs, x => {
    count += tally(x);
  });
  return String(count) + '|' + firstOver(xs, 2, x => x > 4 ? 'big' + x : undefined);
}

export function throwing(xs: number[]): number {
  return sumBy(xs, x => check(x * 10));
}

export function inner(xs: number[]): number {
  const add1 = (x: number) => x + 1;
  return sumBy(xs, add1) + add1(0);
}

export function applyTwice(x: number, f: (x: number) => number): number {
  return f(f(x));
}
`;

test('function values and closures match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const outcome = f => { try { return String(f()); } catch (error) { return 'err ' + String(error); } };
  const lines = [
    ...[[1, 2, 3], [], [4, 4]].map(sizes => js.visitors(sizes)),
    ...[0, 3].map(n => js.counters(n)),
    ...[[1, 2, 3], []].map(xs => js.optionals(xs)),
    ...[[1, 2, 3, 4], [5]].map(xs => js.helpers(xs)),
    ...[[0, 'double'], [4, 'negate'], [5, 'missing']].map(([k, key]) => js.tables(k, key)),
    ...[[1, 2, 3, 5], [0]].map(xs => js.nested(xs)),
    ...[[1, 2], [1, 7]].map(xs => outcome(() => js.throwing(xs))),
    String(js.inner([1, 2])),
    String(js.applyTwice(3, x => x * 2 + 1)),
  ];
  success(compile());
  const text = s => `"${s}".encode_utf16().collect::<Vec<u16>>()`;
  const numbers = xs => `&[${xs.map(x => x + '.0').join(', ')}]`;
  const show = call => `    println!("{}", generated::${call}.show());`;
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    // Whether a function returns Result depends on the whole module: show either.
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show> Show for Result<T, generated::__tsr_error::Error> {',
    '    fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("err {e}") } }',
    '}',
    'fn main() {',
    ...[[1, 2, 3], [], [4, 4]].map(sizes => show(`visitors(${numbers(sizes)})`)),
    ...[0, 3].map(n => show(`counters(${n}.0)`)),
    ...[[1, 2, 3], []].map(xs => show(`optionals(${numbers(xs)})`)),
    ...[[1, 2, 3, 4], [5]].map(xs => show(`helpers(${numbers(xs)})`)),
    ...[[0, 'double'], [4, 'negate'], [5, 'missing']].map(([k, key]) => show(`tables(${k}.0, ${text(key)})`)),
    ...[[1, 2, 3, 5], [0]].map(xs => show(`nested(${numbers(xs)})`)),
    ...[[1, 2], [1, 7]].map(xs => show(`throwing(${numbers(xs)})`)),
    show('inner(&[1.0, 2.0])'),
    show('applyTwice(3.0, &mut |x| x * 2.0 + 1.0)'),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('function values fail closed where Rust would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  const apply = 'function apply(x: number, cb: () => number): number { return x + cb(); }\n';
  for (const [source, message] of [
    ['export function entry(n: number): () => number { return () => n; }', /captures locals cannot be stored in an array, record or map, or returned/u],
    ['export function entry(n: number): number { const fs = [() => n]; return fs.length; }', /captures locals cannot be stored/u],
    ['export function entry(): number { const g = function (this: { x: number }) { return this.x; }; return 1; }', /`this` is unsupported/u],
    [apply + 'export function entry(): number { return apply(1, function () { return arguments.length; }); }', /`arguments` is unsupported/u],
    ['export function entry(n: number): number { const g = (k: number): number => k > 0 ? g(k - 1) : 0; return g(n); }', /recursion/u],
    [apply + 'export function entry(): number { let n = 0; return apply(n, () => n++); }', /another argument that uses it/u],
    ['export function entry(): number { let n = 0; const inc = () => { n++; }; inc(); const k = n; inc(); return k; }', /cannot be used while inc can still be called/u],
    ['export function entry(): number { let n = 0; const get = () => n; n = 2; return get(); }', /cannot change while get can still be called/u],
    ['function run(f: (x: number) => number): number { return f(1); }\nexport function entry(): number { return run((x = 2) => x); }', /plain names/u],
    ['function id<T>(x: T): T { return x; }\nfunction run(f: (x: number) => number): number { return f(1); }\nexport function entry(): number { return run(id); }', /generic function cannot be used as a value/u],
    ['interface B { items: number[] }\nfunction run(f: () => B): number { return f().items.length; }\nexport function entry(): number { const out: number[] = [1]; return run(() => ({ items: out })); }', /cannot move a captured/u],
    ['function check(n: number): number { if (n > 1) throw new Error("x"); return n; }\nconst T: ((x: number) => number)[] = [x => check(x)];\nexport function entry(): number { return T[0]!(1); }', /cannot throw/u],
    ['function run(f: (xs: number[]) => void): void { f([1]); }\nexport function entry(): number { run(xs => { xs.push(2); }); return 1; }', /borrowed read-only/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
