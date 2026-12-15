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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-strings-'));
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
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout;
}

// Text functions take (s, n); number functions take (n).
const TEXT = {
  trim: 's.trim()', trimStart: 's.trimStart()', trimEnd: 's.trimEnd()', upper: 's.toUpperCase()', lower: 's.toLowerCase()',
  sub1: 's.substring(n)', sub2: 's.substring(n, 2)', padS: 's.padStart(n, "ab")', padE: 's.padEnd(n)', rep: 's.repeat(n > 0 && n < 5 ? n : 2)',
  last: 'String(s.lastIndexOf("a")) + "," + s.lastIndexOf("a", n)', split1: 's.split(" ").join("|")', split2: 's.split("", n).join("|")',
  split3: 's.split("ab", n).join("|") + "#" + s.split("ab").length', pi: 'String(parseInt(s))', pi16: 'String(Number.parseInt(s, 16))',
  pir: 'String(parseInt(s, n))', pf: 'String(parseFloat(s))', inc: 'String(s.includes("a", n)) + s.startsWith("a") + s.endsWith("a") + s.indexOf("a", n)',
  pad0: 'n.toString(16).toUpperCase().padStart(4, "0")',
};
const NUMBER = {
  hex: 'n.toString(16)', bin: 'n.toString(2)', b36: 'n.toString(36)', b7: 'n.toString(7)', ten: 'n.toString()',
  tests: 'String(Number.isFinite(n)) + Number.isInteger(n) + Number.isNaN(n) + Number.isSafeInteger(n) + isFinite(n) + isNaN(n)',
};
const STRINGS = ['', ' ', '  a b  ', '\u00a0\ufeff\u2028x\t\n', 'abcabc', 'ab', 'ßtraße', 'ΣΑΣ ΟΔΟΣ', 'İstanbul', 'ǅ', 'x\uD800y',
  '0x1F', '  -42abc', '+12', '1e3', '-.5e-2xyz', 'Infinityx', '-Infinity', '.', '1.', 'abc', '12345678901234567890123',
  'zz', '0b11', '  0X10', 'ﬀ', 'é', 'a\u0307'];
const NUMBERS = [0, -0, 1, -1, 2, 3, 7, 10, 15, 16, 255, 0.5, 0.1, -0.1, 1 / 3, 1e21, 1e-7, 123.456, -255.5, 2 ** 53, 2 ** 60 + 7,
  NaN, Infinity, -Infinity, 9007199254740993, 5e-324, 1.7976931348623157e308, 3.14159, 1e100, 0.000123, 4294967295.5];

test('string += converts the right operand once using the default primitive hint', async t => {
  await compareStrings(t, `
let calls = 0;
class Label {
  [Symbol.toPrimitive](hint: string): string { calls++; return '[' + hint + ']'; }
}
function optional(n: number | undefined, flag: boolean | null): string {
  let text = '';
  text += n;
  text += flag;
  return text;
}
export function append(): string {
  let text = '>';
  for (const n of [0, -0, 1e-7, 1e21, NaN, Infinity]) {
    text += n;
    text += n > 0;
  }
  text += 12345678901234567890n;
  text += new Label();
  text += text.length;
  return text + '|' + calls + '|' + optional(undefined, null) + '|' + optional(2, false);
}
`, ['append']);
});

test('string and number built-ins match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', [
    ...Object.entries(TEXT).map(([name, body]) => `export function ${name}(s: string, n: number): string { return ${body}; }`),
    ...Object.entries(NUMBER).map(([name, body]) => `export function ${name}(n: number): string { return ${body}; }`),
  ].join('\n'));
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  success(compile());
  const snake = name => name.replace(/[A-Z0-9]+/gu, c => '_' + c.toLowerCase()).replace(/_(\d)/u, '$1');
  const textNames = Object.keys(TEXT);
  const numberNames = Object.keys(NUMBER);
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'use std::io::Read;',
    'fn show(v: &[u16]) -> String { v.iter().map(|u| format!("{u:x}")).collect::<Vec<_>>().join(".") }',
    'fn main() {',
    '    let mut input = String::new();',
    '    std::io::stdin().read_to_string(&mut input).unwrap();',
    '    let mut lines = input.lines();',
    '    let first = lines.next().unwrap();',
    '    let strings: Vec<Vec<u16>> = if first == "-" { vec![] } else { first.split(\',\').map(|s| if s.is_empty() { vec![] } else { s.split(\'.\').map(|h| u16::from_str_radix(h, 16).unwrap()).collect() }).collect() };',
    '    let numbers: Vec<f64> = lines.next().unwrap().split(\',\').map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap())).collect();',
    '    for s in &strings { for n in &numbers {',
    ...textNames.map(name => `        println!("{}", show(&generated::${snake(name)}(s.clone(), *n)));`),
    '    } }',
    '    for n in &numbers {',
    ...numberNames.map(name => `        println!("{}", show(&generated::${snake(name)}(*n)));`),
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const units = s => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
  const view = new DataView(new ArrayBuffer(8));
  const bits = n => { view.setFloat64(0, n); return view.getBigUint64(0).toString(16); };
  const textNumbers = [0, 1, 2, -1, 5, 10, 16, NaN, 36, 37, 2.7];
  const stdin = STRINGS.map(units).join(',') + '\n' + textNumbers.map(bits).join(',') + '\n';
  // The Rust side reads the same numbers for text functions, then all NUMBERS for number ones.
  const numbersLine = stdin;
  const actual = success(run(executable, [], numbersLine)).split(/\r?\n/u);
  let line = 0;
  for (const s of STRINGS) {
    for (const n of textNumbers) {
      for (const name of textNames) {
        assert.equal(actual[line++], units(js[name](s, n)), `${name}(${JSON.stringify(s)}, ${n})`);
      }
    }
  }
  // Second pass for the number functions with their own inputs.
  const second = success(run(executable, [], '-\n' + NUMBERS.map(bits).join(',') + '\n')).split(/\r?\n/u);
  line = 0;
  for (const n of NUMBERS) {
    for (const name of numberNames) {
      assert.equal(second[line++], units(js[name](n)), `${name}(${n})`);
    }
  }
});
