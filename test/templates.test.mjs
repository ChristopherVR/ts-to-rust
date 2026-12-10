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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-templates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args, input) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true, input,
      maxBuffer: 64 * 1024 * 1024 });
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

const SOURCE = `
const CD4 = 'cd4';
const TURN = 21600000;
export const PATH = \`M r b A wd2 y1 \${CD4} \${CD4} L \${TURN / 4} \${-0} \${1e21} \${0.1 + 0.2} \${true}\`;
export const JOINED = 'n=' + 7 + '/' + TURN * 2;

export function show(value: number): string {
  return String(value);
}

export function label(name: string, x: number, flag: boolean): string {
  return \`\${name}[\${x}] \${flag}\${x * 2}!\`;
}

export function concat(x: number, text: string): string {
  return x + text + x + (x + 1);
}
`;

test('number-to-string conversions and templates match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const values = [0, -0, NaN, Infinity, -Infinity, 1, -1, 0.1, 0.2, 0.1 + 0.2, 1 / 3, 2 / 3, 123.456, -123.456,
    1e21, 1e-7, 1e-6, 1.5e-6, 123e-20, 1e20, 123456789012345680000, 5e-324, -5e-324, Number.MAX_VALUE,
    Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 2 ** 53 + 2, 4294967295, 0.000001, 0.0000001, 1.7976931348623157e308,
    100, 1e100, 1.2e-100, 25, 1234567.0001, 299792458, 9.007199254740993e15];
  for (let exponent = -330; exponent <= 310; exponent++) values.push(Number('1e' + exponent), Number('7.25e' + exponent));
  const view = new DataView(new ArrayBuffer(8));
  let seed = 0x2545f491;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  for (let i = 0; i < 4000; i++) {
    view.setUint32(0, next());
    view.setUint32(4, next());
    values.push(view.getFloat64(0));
  }
  success(compile());
  write('main.rs', [
    '#[allow(dead_code)]',
    'mod generated;',
    'use std::io::BufRead;',
    'fn s(v: Vec<u16>) -> String { String::from_utf16(&v).unwrap() }',
    'fn main() {',
    '    println!("{}", s(generated::PATH.to_vec()));',
    '    println!("{}", s(generated::JOINED.to_vec()));',
    '    println!("{}", s(generated::label("ab".encode_utf16().collect(), 1.5, true)));',
    '    println!("{}", s(generated::concat(-2.5, "|".encode_utf16().collect())));',
    '    for line in std::io::stdin().lock().lines() {',
    '        let bits = u64::from_str_radix(&line.unwrap(), 16).unwrap();',
    '        println!("{}", s(generated::show(f64::from_bits(bits))));',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const input = values.map(value => {
    view.setFloat64(0, value);
    return view.getBigUint64(0).toString(16).padStart(16, '0');
  }).join('\n') + '\n';
  const actual = success(run(executable, [], input)).split(/\r?\n/u);
  const expected = [js.PATH, js.JOINED, js.label('ab', 1.5, true), js.concat(-2.5, '|'), ...values.map(js.show)];
  for (let index = 0; index < expected.length; index++) {
    assert.equal(actual[index], expected[index], `line ${index}`);
  }
});
