// A TypeScript package compiled from its own source (--package-source) is checked and lowered
// under its own tsconfig, never under the stricter options of the program importing it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import ts from 'typescript';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);

const APP_OPTIONS = { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true,
  target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' };
// The package's own options: strict, without exactOptionalPropertyTypes and
// noUncheckedIndexedAccess, in Node's module mode.
const LENIENT = { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
  rootDir: 'src', outDir: 'dist', declaration: true };
const STRICT = { ...LENIENT, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true };

function workspace(t, files, packageOptions = LENIENT) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-units-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  };
  write('app/tsconfig.json', { compilerOptions: APP_OPTIONS, include: ['*.ts'] });
  write('lenient/tsconfig.json', { compilerOptions: packageOptions, include: ['src/**/*.ts'] });
  write('lenient/package.json', { name: 'lenient', type: 'module', exports: {
    '.': { types: './dist/index.d.ts', import: './dist/index.js' },
    './*': { types: './dist/*.d.ts', import: './dist/*.js' } } });
  for (const [path, text] of Object.entries(files)) write(path, text);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const compile = (input = 'app/entry.ts') => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'app/tsconfig.json', '--package-source', 'lenient=lenient',
      '--input', input, '--output', 'app/generated.rs', ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, write, run, compile, read: path => readFileSync(join(root, path), 'utf8') };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Runs each named `(): string` export of app/entry.ts with Node (the package bundled from its
// TypeScript source) and as compiled Rust, and compares the results.
async function compareWithNode(space, names) {
  const { root, write, run, compile } = space;
  await build({ absWorkingDir: root, entryPoints: ['app/entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent', alias: { lenient: join(root, 'lenient/src/index.ts') } });
  const js = require(join(root, 'bundle.cjs'));
  const expected = names.map(name => JSON.stringify(js[name]()));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    '#[path = "app/generated.rs"]',
    'mod generated;',
    'fn show(units: Vec<u16>) -> String { format!("{:?}", String::from_utf16_lossy(&units)) }',
    'fn main() {',
    ...names.map(name => `    println!("{}", show(generated::${name}()));`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

// Errors the package's own files get under the app's options.
function errorsUnderAppOptions(root) {
  const options = ts.convertCompilerOptionsFromJson(APP_OPTIONS, root).options;
  const program = ts.createProgram({ rootNames: [join(root, 'lenient/src/index.ts')], options: { ...options, noEmit: true, types: [] } });
  return ts.getPreEmitDiagnostics(program).map(diagnostic => 'TS' + diagnostic.code);
}

// Valid only without exactOptionalPropertyTypes: `{ label }` stores an explicit `undefined` in an
// optional field, and an argument of type `string | undefined` fills an optional field.
const SHAPES = `
export interface Options { label?: string; size?: number }
export function withLabel(label: string | undefined, size: number): Options {
  return { label, size };
}
export function sized(size: number): Options {
  return { label: undefined, size };
}
export function describe(options: Options): string {
  return (options.label ?? '-') + ':' + (options.size ?? 0);
}
export function relabel(options: Options, label: string | undefined): Options {
  return { ...options, label };
}
export class Counter {
  private total = 0;
  readonly history: number[] = [];
  constructor(public name: string, private step: number) {}
  add(n: number): number {
    this.total += n * this.step;
    this.history.push(this.total);
    return this.total;
  }
  last(): number | undefined { return this.history[this.history.length - 1]; }
}
export function makeCounter(name: string): Counter { return new Counter(name, 2); }
export function total(counter: Counter): number { return counter.add(0); }
`;

const INDEX = `
export { Counter, describe, makeCounter, relabel, sized, total, withLabel } from './shapes.js';
export type { Options } from './shapes.js';
`;

test('a package that type-checks only under its own options compiles and matches Node', async t => {
  const space = workspace(t, {
    'lenient/src/shapes.ts': SHAPES,
    'lenient/src/index.ts': INDEX,
    'app/entry.ts': `
import { Counter, describe, makeCounter, relabel, sized, total, withLabel, type Options } from 'lenient';
export function counters(): string {
  const c = new Counter('a', 3);
  c.add(1);
  const d = makeCounter('d');
  d.add(5);
  return c.name + c.add(2) + ':' + d.name + total(d) + ':' + (c.last() ?? -1) + ':' + c.history.join(',');
}
export function optionals(): string {
  const mine: Options = { size: 4 };
  const theirs = withLabel(undefined, 3);
  return describe(mine) + '|' + describe(theirs) + '|' + describe(withLabel('x', 1)) + '|' + describe(sized(9))
    + '|' + describe(relabel(mine, 'y')) + '|' + describe(relabel(withLabel('z', 2), undefined));
}
`,
  });
  // The premise: under the app's options the package has type errors of its own.
  const errors = errorsUnderAppOptions(space.root);
  assert.ok(errors.includes('TS2375'), errors.join(' '));
  await compareWithNode(space, ['counters', 'optionals']);
});

// Valid under both option sets; compiled once under each and compared with Node.
const SHARED = `
export interface Item { name: string; note?: string; count?: number }
export function at(xs: readonly number[], i: number): string {
  const v = xs[i];
  return v === undefined ? 'none' : 'v' + v;
}
export function pairs(xs: readonly number[]): string {
  const [a = -1, b = -2, ...rest] = xs;
  return a + '/' + b + '/' + rest.length;
}
export function lookup(table: Record<string, number>, key: string): string {
  const v = table[key];
  return v === undefined ? key + '?' : key + '=' + v;
}
export function group(text: string): string {
  const m = /(a+)|(b+)/.exec(text);
  if (!m) return 'no match';
  // A group that did not take part reads undefined, whatever its checked type.
  return (m[1] ?? '_') + ',' + (m[2] ?? '_') + ',' + m[0] + ',' + m[1] + '!';
}
export function merge(base: Item, extra: Item): Item {
  return { ...base, ...extra };
}
export function show(item: Item): string {
  return item.name + '(' + (item.note ?? '-') + ',' + (item.count ?? 0) + ')';
}
export function plain(name: string): Item { return { name }; }
export function noted(name: string, note: string): Item { return { name, note }; }
`;

for (const [label, options] of [['its own lenient options', LENIENT], ['strict options', STRICT]]) {
  test(`the same package code compiled under ${label} matches Node`, async t => {
    const space = workspace(t, {
      'lenient/src/shared.ts': SHARED,
      'lenient/src/index.ts': "export { at, group, lookup, merge, noted, pairs, plain, show } from './shared.js';\n",
      'app/entry.ts': `
import { at, group, lookup, merge, noted, pairs, plain, show } from 'lenient';
export function reads(): string {
  const xs = [1, 2, 3];
  return [at(xs, 0), at(xs, 2), at(xs, 3), at(xs, -1), pairs(xs), pairs([7]), pairs([]),
    lookup({ a: 1 }, 'a'), lookup({ a: 1 }, 'b'), group('aab'), group('bb'), group('c')].join(' ');
}
export function records(): string {
  const x = noted('x', 'n');
  return [show(merge(x, plain('y'))), show(merge(plain('y'), x)), show(merge(x, { name: 'z', count: 2 }))].join(' ');
}
`,
    }, options);
    await compareWithNode(space, ['reads', 'records']);
  });
}

test('records, classes and optional fields crossing the package boundary behave exactly', async t => {
  const space = workspace(t, {
    'lenient/src/shapes.ts': SHAPES,
    'lenient/src/index.ts': INDEX,
    // The package stores an explicit `undefined` in `label` and every record it makes has the
    // field, so the app's spread copies it, as JavaScript does.
    'app/entry.ts': `
import { Counter, describe, total, withLabel, type Options } from 'lenient';
const DEFAULTS: Options = { label: 'default', size: 1 };
export function spreads(): string {
  const theirs = withLabel(undefined, 3);
  const merged: Options = { ...DEFAULTS, ...theirs };
  return describe(merged) + '|' + String(merged.label) + '|' + describe({ ...theirs, ...DEFAULTS });
}
export function shared(): string {
  const c = new Counter('s', 1);
  const alias = c;
  alias.add(4);
  return total(c) + ':' + c.add(1) + ':' + (alias.last() ?? 0);
}
`,
  });
  await compareWithNode(space, ['spreads', 'shared']);
});

test('a spread distinguishes missing and explicit undefined across package options', async t => {
  const space = workspace(t, {
    'lenient/src/shapes.ts': SHAPES, 'lenient/src/index.ts': INDEX,
    'app/entry.ts': `import { describe, withLabel, type Options } from 'lenient';
export function run(): string {
  const mine: Options = { size: 2 };
  const base: Options = { label: 'keep', size: 1 };
  const theirs = withLabel(undefined, 3);
  return describe({ ...base, ...mine }) + '/' + describe({ ...base, ...theirs })
    + '/' + describe({ ...mine, ...theirs });
}
`,
  });
  await compareWithNode(space, ['run']);
});

test('mismatches between the units fail closed', async t => {
  const cases = [
    // With noUncheckedIndexedAccess off an element read is typed as defined; the compiled read
    // keeps JavaScript's undefined, so using it as a number fails instead of trusting the type.
    ['an element read used as defined', {
      'lenient/src/index.ts': 'export function first(xs: number[]): number {\n  const v = xs[0];\n  return v + 1;\n}\n',
      'app/entry.ts': "import { first } from 'lenient';\nexport function run(): number { return first([1]); }\n",
    }, /unsupported operand types for \+ \(an element or key read may be undefined.*noUncheckedIndexedAccess is off.*\) \[in package lenient \(.*tsconfig\.json; exactOptionalPropertyTypes off, noUncheckedIndexedAccess off, module NodeNext/],
    ['a destructured element typed as defined', {
      'lenient/src/index.ts': 'export function both(xs: number[]): number {\n  const [a, b] = xs;\n  return a + b;\n}\n',
      'app/entry.ts': "import { both } from 'lenient';\nexport function run(): number { return both([1]); }\n",
    }, /destructured array element may be missing .* excludes undefined \(noUncheckedIndexedAccess is off\)/],
    ['a capture group typed as defined', {
      'lenient/src/index.ts': "export function word(text: string): string {\n  const m = /(a)|b/.exec(text);\n  if (!m) return '';\n  const g: string = m[1];\n  return g;\n}\n",
      'app/entry.ts': "import { word } from 'lenient';\nexport function run(): string { return word('b'); }\n",
    }, /noUncheckedIndexedAccess is off/],
    ['a package that does not type-check under its own options', {
      'lenient/src/index.ts': 'export const broken: number = "text";\n',
      'app/entry.ts': "import { broken } from 'lenient';\nexport function run(): number { return broken; }\n",
    }, /package lenient \(.*tsconfig\.json; exactOptionalPropertyTypes off, noUncheckedIndexedAccess off.*\) does not type-check under its own options:\n.*index\.ts:1:14: TS2322/],
    ['an app that misuses the package surface under its own options', {
      'lenient/src/shapes.ts': SHAPES, 'lenient/src/index.ts': INDEX,
      'app/entry.ts': `import { describe } from 'lenient';
export function run(): string { return describe({ label: undefined }); }
`,
    }, /app[\\/]entry\.ts:2:\d+: TS2379/],
    ['a package importing files outside its root', {
      'lenient/tsconfig.json': { compilerOptions: { ...LENIENT, rootDir: undefined }, include: ['src/**/*.ts'] },
      'lenient/src/index.ts': "export { helper } from '../../outside.js';\n",
      'outside.ts': 'export function helper(): number { return 1; }\n',
      'app/entry.ts': "import { helper } from 'lenient';\nexport function run(): number { return helper(); }\n",
    }, /package lenient .*outside\.ts is outside the package root/],
  ];
  await Promise.all(cases.map(([label, files, expected]) => t.test(label, child => {
    const space = workspace(child, files);
    space.write('app/generated.rs', 'previous output');
    const result = space.compile();
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
    assert.equal(space.read('app/generated.rs'), 'previous output');
  })));
});

test('a package reached through tsconfig paths still compiles under its own options', async t => {
  const space = workspace(t, {
    'lenient/src/shapes.ts': SHAPES,
    'lenient/src/index.ts': INDEX,
    'app/entry.ts': `import { describe, withLabel } from '#lenient';
export function run(): string { return describe(withLabel(undefined, 5)); }
`,
  });
  space.write('app/tsconfig.json', { compilerOptions: { ...APP_OPTIONS, paths: { '#lenient': ['../lenient/src/index.ts'] } }, include: ['*.ts'] });
  const ir = success(space.compile());
  assert.equal(ir, '');
  assert.match(space.read('app/generated.rs'), /pub fn run\(\)/u);
});

test('enums exported by a package are used as in JavaScript', async t => {
  const space = workspace(t, {
    'lenient/src/index.ts': [
      'export enum Color { Red, Green = 5, Blue }',
      'export enum Mode { Fast = "fast", Slow = "slow" }',
      'export const enum Bit { A = 1, B = A << 1 }',
      'export function name(color: Color): string { return Color[color] ?? "?"; }',
    ].join('\n'),
    'app/entry.ts': [
      "import { Color, Mode, Bit, name } from 'lenient';",
      'export function run(): string {',
      '  const modes: Mode[] = Object.values(Mode);',
      '  let out = "";',
      '  switch (Color.Blue as Color) { case Color.Red: out = "r"; break; case Color.Blue: out = "b"; break; }',
      '  return [out, name(Color.Green), Color[5], Color.Blue, modes.join(), Object.keys(Color).join(), Bit.B | Bit.A].join(" ");',
      '}',
    ].join('\n'),
  });
  await compareWithNode(space, ['run']);
});
