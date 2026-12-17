// Checks the Brotli encoder that generated code embeds (`brotli_encoder` in
// native/src/host/zlib.rs) against Node.js's on generated inputs, far more of them than the tests
// can compile. It builds the encoder module on its own, with a small case runner, in
// target/brotli-compare (a release build that keeps overflow checks), then compares:
//
// - brotliCompressSync: each input with random parameters (quality, window, and with --extra the
//   mode, block size, size hint, literal context modeling and distance parameters), written once
//   with BROTLI_OPERATION_FINISH;
// - streams: createBrotliCompress fed chunks one write at a time and then ended, the chunks it
//   pushes (each write is BROTLI_OPERATION_PROCESS, the end BROTLI_OPERATION_FINISH, which is
//   also what brotliCompress and CompressionStream('brotli') do), and brotliCompress's bytes.
//
//   node scripts/brotli-compare.mjs [--count 400] [--streams 100] [--seed 1] [--max-size 300000]
//     [--qualities 0,1,...,11] [--extra] [--large]
//
// --large sets BROTLI_PARAM_LARGE_WINDOW with windows of 10 to 30 bits (most over 24, where the
// encoder switches to its large window hashers H35, H55 and H65) and often a size hint of 1 MiB
// or more (which picks H55 and H65).
//
// It prints the matches and the time each side took, and exits with 1 on a mismatch.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

const { values } = parseArgs({ options: {
  count: { type: 'string', default: '400' }, streams: { type: 'string', default: '100' }, seed: { type: 'string', default: '1' },
  'max-size': { type: 'string', default: '300000' }, qualities: { type: 'string', default: '0,1,2,3,4,5,6,7,8,9,10,11' },
  extra: { type: 'boolean', default: false }, large: { type: 'boolean', default: false },
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const crate = join(root, 'target', 'brotli-compare');

// The encoder module, as the runtime embeds it.
const lines = readFileSync(join(root, 'native', 'src', 'host', 'zlib.rs'), 'utf8').split('\n');
const start = lines.indexOf('    pub mod brotli_encoder {');
const end = lines.indexOf('    }', start);
if (start < 0 || end < 0) throw new Error('brotli_encoder not found in native/src/host/zlib.rs');
const runner = `// Reads cases and writes the encoder's output (scripts/brotli-compare.mjs).
${lines.slice(start, end + 1).join('\n')}

fn read(bytes: &[u8], at: &mut usize) -> u32 {
    let value = u32::from_le_bytes(bytes[*at..*at + 4].try_into().unwrap());
    *at += 4;
    value
}

// Each case: parameter count, (key, value) pairs, write count, (operation, length, bytes) per
// write. Each result: chunk count, (length, bytes) per chunk.
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = std::fs::read(&args[1]).unwrap();
    let mut out = Vec::new();
    let mut at = 0;
    let started = std::time::Instant::now();
    while at < input.len() {
        let mut encoder = brotli_encoder::Encoder::new();
        for _ in 0..read(&input, &mut at) {
            let key = read(&input, &mut at);
            let value = read(&input, &mut at);
            assert!(encoder.set_parameter(key, value));
        }
        let mut chunks = std::collections::VecDeque::new();
        let mut offset = 0;
        for _ in 0..read(&input, &mut at) {
            let op = read(&input, &mut at);
            let length = read(&input, &mut at) as usize;
            let data = &input[at..at + length];
            at += length;
            brotli_encoder::write_passes(&mut encoder, &mut offset, data, op, &mut chunks).unwrap();
        }
        out.extend_from_slice(&(chunks.len() as u32).to_le_bytes());
        for chunk in &chunks {
            out.extend_from_slice(&(chunk.len() as u32).to_le_bytes());
            out.extend_from_slice(chunk);
        }
    }
    println!("{}", started.elapsed().as_millis());
    std::fs::write(&args[2], &out).unwrap();
}
`;
mkdirSync(join(crate, 'src'), { recursive: true });
writeFileSync(join(crate, 'Cargo.toml'), `[package]
name = "brotli-compare"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
brotli-decompressor = "=6.4.2"

[profile.release]
overflow-checks = true

[workspace]
`);
writeFileSync(join(crate, 'src', 'main.rs'), runner);
execFileSync('cargo', ['build', '--release', '--quiet', '--manifest-path', join(crate, 'Cargo.toml')], { stdio: 'inherit' });
const binary = join(crate, 'target', 'release', process.platform === 'win32' ? 'brotli-compare.exe' : 'brotli-compare');

let seed = Number(values.seed) >>> 0 || 1;
const random = () => {
  seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
  return seed / 4294967296;
};
const below = n => Math.floor(random() * n);
const maxSize = Number(values['max-size']);
const qualities = values.qualities.split(',').map(Number);

// Text from this repository, and bytes of other kinds.
const corpus = Buffer.concat(['src', 'docs/language'].flatMap(dir => readdirSync(join(root, dir), { withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => readFileSync(join(root, dir, entry.name)))));
function size() {
  const r = random();
  return r < 0.15 ? below(64) : r < 0.45 ? below(4096) : r < 0.8 ? below(70000) : below(maxSize);
}
function bytes(n) {
  const b = Buffer.alloc(n);
  const kind = below(values.large ? 7 : 6);
  if (kind === 0) for (let i = 0; i < n; i++) b[i] = below(256);
  else if (kind === 1) { const s = below(Math.max(1, corpus.length - n)); corpus.copy(b, 0, s, s + n); }
  else if (kind === 2) { const k = 1 + below(4); for (let i = 0; i < n; i++) b[i] = 97 + below(k); }
  else if (kind === 3) {
    let i = 0;
    while (i < n) { const v = below(256); for (let j = 1 + below(300); j > 0 && i < n; j--) b[i++] = v; }
  } else if (kind === 4) {
    const s = below(Math.max(1, corpus.length - n)); corpus.copy(b, 0, s, s + n);
    for (let i = 0; i < n / 50; i++) b[below(n)] = below(256);
  } else if (kind === 6) {
    // (--large) Random bytes repeated once with a few changes: matches half the input back,
    // past 16 MiB in inputs over 32 MiB.
    const half = n >> 1;
    for (let i = 0; i < half; i++) b[i] = below(256);
    b.copy(b, half, 0, half);
    for (let i = 0; i < n / 100000; i++) b[half + below(n - half)] = below(256);
  } else {
    // A repeated random unit with a few changes: matches at long distances.
    const unit = Buffer.alloc(1 + below(20000)); for (let i = 0; i < unit.length; i++) unit[i] = below(256);
    for (let i = 0; i < n; i++) b[i] = unit[i % unit.length];
    for (let i = 0; i < n / 1000; i++) b[below(n)] = below(256);
  }
  return b;
}
const C = zlib.constants;
function params(index) {
  const list = [[C.BROTLI_PARAM_QUALITY, qualities[index % qualities.length]]];
  if (values.large) {
    list.push([C.BROTLI_PARAM_LARGE_WINDOW, 1], [C.BROTLI_PARAM_LGWIN, random() < 0.8 ? 25 + below(6) : 10 + below(15)]);
    if (random() < 0.5) list.push([C.BROTLI_PARAM_SIZE_HINT, (1 << 20) + below(4000000)]);
  } else if (random() < 0.3) list.push([C.BROTLI_PARAM_LGWIN, 10 + below(15)]);
  if (values.extra) {
    if (random() < 0.2) list.push([C.BROTLI_PARAM_MODE, below(3)]);
    if (random() < 0.15) list.push([C.BROTLI_PARAM_LGBLOCK, 16 + below(9)]);
    if (!values.large && random() < 0.15) list.push([C.BROTLI_PARAM_SIZE_HINT, below(4000000)]);
    if (random() < 0.1) list.push([C.BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING, 1]);
    if (random() < 0.1) list.push([C.BROTLI_PARAM_NPOSTFIX, below(4)], [C.BROTLI_PARAM_NDIRECT, below(16) << below(4)]);
  }
  return list;
}
const cases = [];
for (let i = 0; i < Number(values.count); i++) cases.push({ params: params(i), writes: [[C.BROTLI_OPERATION_FINISH, bytes(size())]] });
for (let i = 0; i < Number(values.streams); i++) {
  const writes = Array.from({ length: below(6) }, () => {
    const r = random();
    return [C.BROTLI_OPERATION_PROCESS, bytes(r < 0.2 ? below(10) : r < 0.5 ? below(5000) : r < 0.8 ? 16384 * (1 + below(4)) + below(3) - 1 : below(maxSize / 2))];
  });
  cases.push({ params: params(i), writes: [...writes, [C.BROTLI_OPERATION_FINISH, Buffer.alloc(0)]], stream: true });
}

const parts = [];
const word = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
for (const c of cases) {
  parts.push(word(c.params.length), ...c.params.flatMap(([key, value]) => [word(key), word(value)]), word(c.writes.length));
  for (const [op, data] of c.writes) parts.push(word(op), word(data.length), data);
}
const inFile = join(crate, 'cases.bin');
writeFileSync(inFile, Buffer.concat(parts));
const rustMs = Number(execFileSync(binary, [inFile, inFile + '.out'], { stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim());
const got = readFileSync(inFile + '.out');
rmSync(inFile);
rmSync(inFile + '.out');

async function nodeStream(c) {
  const stream = zlib.createBrotliCompress({ params: Object.fromEntries(c.params) });
  const chunks = [];
  stream.on('data', chunk => chunks.push(chunk));
  const ended = new Promise(resolve => stream.on('end', resolve));
  for (const [op, data] of c.writes) {
    if (op === C.BROTLI_OPERATION_PROCESS) await new Promise((resolve, reject) => stream.write(data, error => error ? reject(error) : resolve()));
  }
  stream.end();
  await ended;
  return chunks;
}

let at = 0;
let matched = 0;
let total = 0;
let nodeMs = 0;
for (const [index, c] of cases.entries()) {
  const mine = [];
  for (let count = got.readUInt32LE(at), i = (at += 4, 0); i < count; i++) {
    const length = got.readUInt32LE(at);
    mine.push(got.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  total += c.writes.reduce((sum, [, data]) => sum + data.length, 0);
  const startedAt = performance.now();
  let theirs;
  if (c.stream) theirs = await nodeStream(c);
  else theirs = [zlib.brotliCompressSync(c.writes[0][1], { params: Object.fromEntries(c.params) })];
  nodeMs += performance.now() - startedAt;
  let same = c.stream ? mine.length === theirs.length && mine.every((chunk, i) => chunk.equals(theirs[i]))
    : Buffer.concat(mine).equals(theirs[0]);
  if (same && c.stream && c.writes.length === 2) {
    const data = c.writes[0][1];
    const callback = await new Promise((resolve, reject) =>
      zlib.brotliCompress(data, { params: Object.fromEntries(c.params) }, (error, result) => error ? reject(error) : resolve(result)));
    same = callback.equals(Buffer.concat(mine));
  }
  if (same) matched++;
  else console.log('mismatch', index, JSON.stringify(c.params), c.writes.map(([op, data]) => `${op}:${data.length}`).join(' '));
}
const mb = total / 1048576;
console.log(`matched ${matched}/${cases.length} over ${mb.toFixed(1)} MB; Rust ${rustMs} ms, Node.js ${Math.round(nodeMs)} ms`);
process.exit(matched === cases.length ? 0 : 1);
