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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-regex-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args, input) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 300_000, windowsHide: true, input,
      maxBuffer: 256 * 1024 * 1024 });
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
  return stdout;
}

// Each pattern becomes one exported function per operation over a string argument.
const PATTERNS = [
  ['\\s+', ''], ['\\s+', 'g'], ['^\\d+$', ''], ['^#[0-9a-f]{6}$', 'i'], ['(?<!\\s)\\s+$', 'g'],
  ['[\\p{L}\\p{N}]+', 'gu'], ['^(\\P{L}*)(\\p{L})', 'u'], ['(a+)+b', ''], ['(\\w)\\1', 'g'], ['a{2,3}?', 'g'],
  ['(?<year>\\d{4})-(?<month>\\d\\d)', 'g'], ['\\bfoo\\b', 'gi'], ['x*', 'g'], ['(?=a)', 'g'], ['^', 'gm'],
  ['$', 'gm'], ['.', 'gs'], ['.', 'g'], ['[^a-z]', 'gi'], ['(?:ab|a)(c|bcd)', 'g'], ['(z)((a+)?(b+)?(c))*', ''],
  ['\\u{1F600}', 'gu'], ['[\\uD83D\\uDE00]', 'g'], ['\\u017F', 'gi'], ['s', 'giu'], ['k', 'gui'], ['\\w+', 'giu'],
  ['[\\s,]+', ''], ['(?<![\\p{L}\\p{N}_/])\\/[a-z]\\d?(?![\\p{L}\\p{N}_/])', 'gu'], ['é', 'gi'], ['Σ', 'gi'],
  ['[.*+?^${}()|[\\]\\\\]', 'g'], ['(\\d+)(?:px)?', 'y'], ['&', 'g'], ['\\$', 'g'], ['(a)|(b)', 'g'],
  ['(?<=\\$)\\d+(\\.\\d+)?', 'g'], ['(?<!a(b))c', 'g'], ['^.*:', 'u'],
  // Searches skip positions whose character cannot start a match: optional prefixes, empty
  // alternatives, assertions before the first character, astral sets and case folding.
  ['\\r?\\n', 'g'], ['[a-z]+(?:\'[a-z]+)*', 'g'], ['(?:x|)y', 'g'], ['b*c', 'g'], ['(?:a{0}|b?)?c', 'g'],
  ['\\b[a-c]{2}', 'gi'], ['(?=\\w)\\d', 'g'], ['[\\u{1F600}-\\u{1F64F}]+x?', 'gu'], ['K', 'gi'],
];
const INPUTS = ['', ' ', 'a', 'abc  def\tghi ', '  lead', 'trail  ', '#A0b1C2', '#a0b1c', '123', '12a', 'aaaab',
  'aaaaaaaaaaaaaaaaaaaaaaaaac', 'hello hello world', 'foo Foo fOo food', 'line1\nline2\r\nline3\u2028x', 'x😀y\uD83D',
  'ſtraße KELVIN \u212A sigma ΣσςÉé', '2024-05-17 and 1999-12-31', 'zaacbbbcac', 'a.b*c+d?$e^f{g}h(i)j|k[l]m\\n',
  'abcd abc ac', '$12.50 and $3 and 7', 'abc bc c', 'ns:tag', '12px 3 4px', 'a&b&&c', 'cost $5 $$', 'ab', 'ba',
  "don't stop\r\nthe ab'c' x\ny bbc ac 7c \u{1F600}\u{1F601}x \u212A"];

test('regular expressions match JavaScript across operations, flags and Unicode', async t => {
  const { root, run, write, compile } = workspace(t);
  const sources = [];
  PATTERNS.forEach(([pattern, flags], index) => {
    const re = `/${pattern}/${flags}`;
    const global = flags.includes('g');
    const sticky = flags.includes('y');
    sources.push(`export function test${index}(s: string): boolean { return ${re}.test(s); }`);
    sources.push(`export function search${index}(s: string): number { return s.search(${re}); }`);
    sources.push(`export function replace${index}(s: string): string { return s.replace(${re}, '<$&|$1|$\`|$\\'|$$|$<year>>'); }`);
    if (!global && !sticky) {
      sources.push(`export function exec${index}(s: string): string {
  const m = ${re}.exec(s);
  if (m === null) return 'null';
  return m.index + ':' + m.length + ':' + (m[0] ?? '-') + ':' + (m[1] ?? '-') + ':' + (m[2] ?? '-');
}`);
    }
    if (global) {
      sources.push(`export function matches${index}(s: string): string {
  const all = s.match(${re});
  if (all === null) return 'null';
  return all.join('|');
}`);
      sources.push(`export function all${index}(s: string): string {
  let out = '';
  for (const m of s.matchAll(${re})) out += m.index + '=' + m[0] + (m.groups?.year ?? '') + ';';
  return out;
}`);
    }
    if (!/\((?!\?:)/u.test(pattern) || index === 27) {
      sources.push(`export function split${index}(s: string): string { return s.split(${re}).join('|') + '#' + s.split(${re}, 2).length; }`);
    }
  });
  write('entry.ts', sources.join('\n'));
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js).sort();
  success(compile());
  const toRust = name => name.replace(/[A-Z]/gu, c => '_' + c.toLowerCase()).replace(/(\d+)$/u, '_$1')
    .replace(/^([a-z]+)_?(\d+)$/u, '$1$2');
  write('main.rs', [
    '#[allow(dead_code)]',
    'mod generated;',
    'use std::io::Read;',
    'fn show(v: &[u16]) -> String { v.iter().map(|u| format!("{u:x}")).collect::<Vec<_>>().join(".") }',
    'fn main() {',
    '    let mut input = String::new();',
    '    std::io::stdin().read_to_string(&mut input).unwrap();',
    '    let inputs: Vec<Vec<u16>> = input.lines().map(|line| if line.is_empty() { vec![] } else { line.split(\'.\').map(|h| u16::from_str_radix(h, 16).unwrap()).collect() }).collect();',
    '    for s in &inputs {',
    ...names.map(name => {
      const call = `generated::${toRust(name)}(s.clone())`;
      if (name.startsWith('test')) return `        println!("{}", ${call});`;
      if (name.startsWith('search')) return `        println!("{}", ${call});`;
      return `        println!("{}", show(&${call}));`;
    }),
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', '-O', 'main.rs', '-o', executable]));
  const units = s => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
  const actual = success(run(executable, [], INPUTS.map(units).join('\n') + '\n')).split(/\r?\n/u);
  let line = 0;
  for (const input of INPUTS) {
    for (const name of names) {
      const value = js[name](input);
      const expected = typeof value === 'string' ? units(value) : String(value);
      assert.equal(actual[line], expected, `${name}(${JSON.stringify(input)}) = ${JSON.stringify(value)}`);
      line++;
    }
  }
});

test('regular expressions fail closed on state, Annex B and unsupported shapes', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['const RE = /a/g;\nexport function f(s: string): boolean { return RE.test(s); }', /lastIndex/u],
    ['export function f(s: string): string { return s.replaceAll(/a/, "b"); }', /global regex/u],
    ['export function f(s: string, twice: (m: string) => string): string { return s.replace(/a/g, twice); }', /string replacements/u],
    ['export function f(s: string): boolean { return /\\q/.test(s); }', /escape/u],
    ['export function f(s: string): boolean { return /(a)\\1/i.test(s); }', /case-insensitive back references/u],
    ['export function f(s: string): number { return s.split(/(a)?b/).length; }', /may not take part/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
