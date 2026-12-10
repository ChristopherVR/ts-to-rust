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
      return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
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
    ['function set(d: Record<string, number>): void { d.a = 1; }\nexport function f(): number { set({}); return 0; }', /needs a local/u],
    ['export function f(): number { const d: Record<string, number> = { __proto__: 1 }; return d.a ?? 0; }', /__proto__|TS/u],
    ['export function f(): number { const d: Record<string, number> = {}; const e = d; e.a = 1; return d.a ?? 0; }', /aliasing is unsupported|alias of an array/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
