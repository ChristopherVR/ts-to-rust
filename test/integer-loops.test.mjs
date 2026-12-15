import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-int-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function run(command, args) {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  return {
    root, run,
    write: (path, text) => writeFileSync(join(root, path), text),
    compile: () => {
      const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
      return frontEnd(root, ['--input', 'entry.ts', '--output', 'generated.rs',
        ...(emitter ? ['--emitter', emitter] : [])]);
    },
  };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

function bits(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0).toString();
}

const rustNumber = value => Number.isNaN(value) ? 'f64::NAN'
  : value === Infinity ? 'f64::INFINITY' : value === -Infinity ? 'f64::NEG_INFINITY'
  : 'f64::from_bits(' + bits(value) + ')';

const SOURCE = `
export function and(a: number, b: number): number { return a & b; }
export function or(a: number, b: number): number { return a | b; }
export function xor(a: number, b: number): number { return a ^ b; }
export function shl(a: number, b: number): number { return a << b; }
export function shr(a: number, b: number): number { return a >> b; }
export function ushr(a: number, b: number): number { return a >>> b; }
export function not(a: number): number { return ~a; }
export function imul(a: number, b: number): number { return Math.imul(a, b); }
export function signedProduct(a: number, b: number): number { return (a | 0) * (b | 0); }
export function scaled(a: number): number { return (a | 0) * 4194303; }
export function rounded(a: number): number { return Math.floor((a | 0) / 8); }
export function absolute(a: number): number { return Math.abs(a | 0); }
export function zeros(a: number): number { return Math.clz32(a); }
export function fallback(bytes: Uint8Array, i: number): number { return bytes[i] ?? -7; }
export function signedFallback(i: number): number {
  const table = new Int32Array([2147483648, 4294967295, -123]);
  return table[i] ?? 4294967295;
}
export function compound(a: number, b: number): number {
  let x = a;
  x &= b | 0xff00;
  x |= 3;
  x ^= b;
  x <<= 2;
  x >>= 1;
  x >>>= 0;
  return x;
}

/** Table-free CRC-32 as used by ZIP. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] ?? 0;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** JSZip's signed little-endian field read. */
export function readInt(bytes: Uint8Array, at: number, size: number): number {
  let result = 0;
  for (let i = at + size - 1; i >= at; i--) result = (result << 8) + (bytes[i] ?? 0);
  return result;
}

/** Loop control: continue must still run the update; break leaves the loop. */
export function control(limit: number): number {
  let total = 0;
  for (let i = 0, step = 1; i < limit; i += step, step++) {
    if (i % 3 === 0) continue;
    if (total > 100) break;
    for (let j = 0; ; j++) {
      if (j >= i) break;
      if (j % 2 === 1) continue;
      total += j;
    }
    total += i;
  }
  return total;
}

/** ECMAScript ToBoolean in condition positions only. */
export function truthiness(n: number, text: string, bytes: Uint8Array): number {
  let mask = 0;
  if (n) mask |= 1;
  if (!n) mask |= 2;
  if (text) mask |= 4;
  if (bytes[0]) mask |= 8;
  if (n && text || !bytes[1]) mask |= 16;
  let count = 0;
  while (n && count < 3) count++;
  return mask + (text.length && n ? 100 : 0) + count * 1000;
}

export function outsideCounter(limit: number): number {
  let i = limit / 2;
  let total = i;
  for (i = limit; i > 0; i -= 2) {
    total += i;
  }
  for (; i < 4;) {
    i++;
  }
  return total * 10 + i;
}
export function chainedUpdate(limit: number): number {
  let x = -1;
  for (let i = 0; i < limit; x = (i += 1)) {}
  return x;
}
`;

test('JavaScript integer operators and C-style loops match JavaScript bit-for-bit', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const values = [0, -0, 1, -1, 1.9, -1.9, 0.5, -0.5, 255, 0xff00, 2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1,
    2 ** 32, 2 ** 32 + 5, 2 ** 32 - 1, 4294967295.5, 2 ** 53, -(2 ** 53), 2 ** 53 + 2, 1e21, -1e21, 1.7976931348623157e308,
    5e-324, NaN, Infinity, -Infinity];
  const shifts = [0, 1, 7, 31, 32, 33, -1, 1.5, NaN, Infinity, 2 ** 32 + 3];
  const buffers = [[], [0], [0x61], [0x61, 0x62, 0x63], Array.from({ length: 300 }, (_, i) => (i * 37) & 255),
    [255, 255, 255, 255, 1, 2, 3, 4, 5, 6, 7, 8]];

  const lines = [];
  const rust = [];
  const binary = ['and', 'or', 'xor', 'compound', 'imul', 'signedProduct'];
  const unary = ['not', 'scaled', 'rounded', 'absolute', 'zeros', 'signedFallback'];
  for (const a of values) {
    for (const b of values) {
      lines.push(binary.map(name => bits(js[name](a, b))).join(','));
      rust.push(`p(&[${binary.map(name => `g::${name}(${rustNumber(a)}, ${rustNumber(b)})`).join(', ')}]);`);
    }
    for (const b of shifts) {
      lines.push(['shl', 'shr', 'ushr'].map(name => bits(js[name](a, b))).join(','));
      rust.push(`p(&[${['shl', 'shr', 'ushr'].map(name => `g::${name}(${rustNumber(a)}, ${rustNumber(b)})`).join(', ')}]);`);
    }
    lines.push([...unary.map(name => js[name](a)), js.fallback(Uint8Array.of(17, 255), a)].map(bits).join(','));
    rust.push(`p(&[${unary.map(name => `g::${name}(${rustNumber(a)})`).join(', ')}, g::fallback(&[17,255], ${rustNumber(a)})]);`);
  }
  for (const buffer of buffers) {
    const bytes = Uint8Array.from(buffer);
    const reads = [[0, 4], [0, 2], [1, 4], [4, 4], [-2, 4], [buffer.length - 2, 4], [0, 8]];
    lines.push([js.crc32(bytes), ...reads.map(([at, size]) => js.readInt(bytes, at, size))].map(bits).join(','));
    rust.push(`{ let b: &[u8] = &[${buffer.join(', ')}]; p(&[g::crc32(b), ${reads.map(([at, size]) => `g::read_int(b, ${rustNumber(at)}, ${rustNumber(size)})`).join(', ')}]); }`);
  }
  for (const limit of [0, 1, 2, 5, 9, 20, 100, NaN, -3]) {
    lines.push([js.control(limit), js.outsideCounter(limit), js.chainedUpdate(limit)].map(bits).join(','));
    rust.push(`p(&[g::control(${rustNumber(limit)}), g::outside_counter(${rustNumber(limit)}), g::chained_update(${rustNumber(limit)})]);`);
  }
  for (const n of [0, -0, NaN, 1, -1, 0.5, Infinity]) {
    for (const text of ['', 'x']) {
      for (const buffer of [[], [0], [0, 7], [5]]) {
        lines.push(bits(js.truthiness(n, text, Uint8Array.from(buffer))));
        rust.push(`p(&[g::truthiness(${rustNumber(n)}, ${JSON.stringify([...text].map(c => c.charCodeAt(0)))}.to_vec(), &[${buffer.join(', ')}])]);`);
      }
    }
  }
  assert.equal(js.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  success(compile());
  write('main.rs', [
    '#![allow(clippy::approx_constant, clippy::excessive_precision)]',
    '#[allow(unused_imports)]',
    'mod generated;',
    'use generated as g;',
    'fn p(values: &[f64]) {',
    '    let text: Vec<String> = values.iter().map(|value| value.to_bits().to_string()).collect();',
    '    println!("{}", text.join(","));',
    '}',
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

test('integer operators reject non-numeric operands and const loop counters must stay mutable', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['export function f(a: boolean): number { return a ? 1 : 0 | 1; }\nexport function g(a: boolean, b: number): number { return (a as unknown as number) & b; }',
      /unsupported/u],
    ['export function f(a: number): number { for (const i = 0; i < a;) { return i; } return 0; }\nexport function g(a: number): number { for (const i = 0; i < a; i++) {} return 0; }',
      /TS2588|update requires a mutable numeric let binding/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
