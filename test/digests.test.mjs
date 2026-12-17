import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { success, workspace } from './support/compare.mjs';

// An MD5 in the style of a real digest module: a shared Merkle-Damgard driver taking the
// compression function as a value that changes the state in place, a rest-parameter adder, a
// sine table computed when the module loads, and DataView reads and writes of owned bytes.
const DRIVER = `
export type Transform = (state: number[], words: readonly number[]) => void;

export function add32(...values: number[]): number {
  let sum = 0;
  for (const value of values) sum = (sum + value) >>> 0;
  return sum;
}

export function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function pad(message: Uint8Array): Uint8Array {
  const length = (message.length + 9 + 63) & ~63;
  const padded = new Uint8Array(length);
  padded.set(message);
  padded[message.length] = 0x80;
  new DataView(padded.buffer).setBigUint64(length - 8, BigInt(message.length) * 8n, true);
  return padded;
}

export function digest(message: Uint8Array, initial: readonly number[], transform: Transform): Uint8Array {
  const padded = pad(message);
  const view = new DataView(padded.buffer);
  const state = [...initial];
  const words = new Array<number>(16).fill(0);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4, true);
    transform(state, words);
  }
  const out = new Uint8Array(state.length * 4);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < state.length; i++) outView.setUint32(i * 4, state[i]!, true);
  return out;
}
`;

const MD5 = `
import { add32, digest, rotl32 } from './driver';

const T: readonly number[] = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32),
);
const SHIFTS = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]] as const;

function mix(round: number, b: number, c: number, d: number): number {
  if (round === 0) return (b & c) | (~b & d);
  if (round === 1) return (b & d) | (c & ~d);
  if (round === 2) return b ^ c ^ d;
  return c ^ (b | ~d);
}

function wordIndex(round: number, i: number): number {
  if (round === 0) return i;
  if (round === 1) return (5 * i + 1) % 16;
  if (round === 2) return (3 * i + 5) % 16;
  return (7 * i) % 16;
}

function transform(state: number[], x: readonly number[]): void {
  const r = [state[0]!, state[1]!, state[2]!, state[3]!];
  for (let i = 0; i < 64; i++) {
    const round = i >> 4;
    const shifts = SHIFTS[round]!;
    const f = mix(round, r[1]!, r[2]!, r[3]!);
    const rotated = rotl32(add32(r[0]!, f, x[wordIndex(round, i % 16)]!, T[i]!), shifts[i % 4]!);
    const next = add32(r[1]!, rotated);
    r[0] = r[3]!;
    r[3] = r[2]!;
    r[2] = r[1]!;
    r[1] = next;
  }
  const original = state;
  const sums = [0, 1, 2, 3].map(i => add32(original[i]!, r[i]!));
  for (let i = 0; i < state.length; i++) state[i] = sums[i]!;
}

export function md5(message: Uint8Array): Uint8Array {
  return digest(message, [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], transform);
}
`;

test('an MD5 built from typed arrays, DataView writes and a changing function value matches node:crypto', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-digest-');
  write('driver.ts', DRIVER);
  write('entry.ts', MD5);
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    let mut n = 0usize;',
    '    while n < 200 {',
    '        let input: Vec<u8> = (0..n).map(|i| ((i * 31 + n) & 255) as u8).collect();',
    '        let out = generated::md5(&input).unwrap();',
    '        println!("{}", out.iter().map(|b| format!("{b:02x}")).collect::<String>());',
    '        n += 9;',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const expected = [];
  for (let n = 0; n < 200; n += 9) {
    const input = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    expected.push(createHash('md5').update(input).digest('hex'));
  }
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
});
