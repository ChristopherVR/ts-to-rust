// Checks the Zstandard runtime that generated code embeds (`zstd_codec` in
// native/src/host/zlib.rs: Node.js's zstd 1.5.7 through zstd-sys, driven as Node.js drives it)
// against Node.js on generated inputs, far more of them than the tests can compile. It builds the
// module on its own, with a small case runner, in target/zstd-compare (a release build), then
// compares, each with random parameters (in range and out of it) and pledged sizes:
//
// - zstdCompressSync: the input written once with ZSTD_e_end;
// - zstdCompress: the input written with ZSTD_e_continue, then an empty ZSTD_e_end write;
// - zstdDecompressSync and zstdDecompress: frames Node.js made with random parameters, whole, cut
//   short, damaged, followed by garbage or by more frames, and random bytes;
//
// the bytes, or the error's message, errno and code. It also checks the runtime's names of zstd's
// error codes against node:zlib's constants.
//
//   node scripts/zstd-compare.mjs [--count 400] [--seed 1] [--max-size 2000000]
//
// It prints the matches and the time each side took, and exits with 1 on a mismatch.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

const { values } = parseArgs({ options: {
  count: { type: 'string', default: '400' }, seed: { type: 'string', default: '1' },
  'max-size': { type: 'string', default: '2000000' },
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const crate = join(root, 'target', 'zstd-compare');
const source = readFileSync(join(root, 'native', 'src', 'host', 'zlib.rs'), 'utf8');

// The runtime's names of zstd's error codes must be node:zlib's.
const names = [...source.matchAll(/^ {8}\((\d+), "(ZSTD_error_\w+)"\),$/gmu)].map(([, number, name]) => [Number(number), name]);
const constantNames = Object.entries(zlib.constants).filter(([name]) => name.startsWith('ZSTD_error_'));
const namesMatch = names.length === constantNames.length && names.every(([number, name]) => zlib.constants[name] === number);
if (!namesMatch) console.log('the error names differ from node:zlib constants');

// The module, as the runtime embeds it.
const lines = source.split('\n');
const start = lines.indexOf('    pub mod zstd_codec {');
const end = lines.indexOf('    }', start);
if (start < 0 || end < 0) throw new Error('zstd_codec not found in native/src/host/zlib.rs');
const runner = `// Reads cases and writes the runtime's output (scripts/zstd-compare.mjs).
${lines.slice(start, end + 1).join('\n')}

fn read<const N: usize>(bytes: &[u8], at: &mut usize) -> [u8; N] {
    let value = bytes[*at..*at + N].try_into().unwrap();
    *at += N;
    value
}

// Each case: operation (0 zstdCompressSync, 1 zstdCompress, 2 zstdDecompressSync, 3
// zstdDecompress), parameter count, (key, value) pairs, pledged size, length, bytes. Each result:
// 1 and the bytes, or 0 and the error ("param", or "errno|message"), with its length.
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = std::fs::read(&args[1]).unwrap();
    let mut out = Vec::new();
    let mut at = 0;
    let started = std::time::Instant::now();
    while at < input.len() {
        let op = read::<1>(&input, &mut at)[0];
        let count = u32::from_le_bytes(read(&input, &mut at));
        let params: Vec<(i32, i32)> = (0..count)
            .map(|_| (i32::from_le_bytes(read(&input, &mut at)), i32::from_le_bytes(read(&input, &mut at))))
            .collect();
        let pledged = f64::from_le_bytes(read(&input, &mut at));
        let length = u32::from_le_bytes(read(&input, &mut at)) as usize;
        let data = &input[at..at + length];
        at += length;
        let (result, _) = match op {
            0 | 1 => zstd_codec::compress(&params, pledged, data, op == 0),
            _ => zstd_codec::decompress(&params, data, op == 3),
        };
        let (ok, bytes) = match result {
            Ok(bytes) => (1u8, bytes),
            Err(zstd_codec::Failure::Parameter) => (0, b"param".to_vec()),
            Err(zstd_codec::Failure::Zstd(code)) => {
                (0, format!("{}|{}", code.wrapping_neg(), zstd_codec::message(code)).into_bytes())
            }
        };
        out.push(ok);
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&bytes);
    }
    println!("{}", started.elapsed().as_millis());
    std::fs::write(&args[2], &out).unwrap();
}
`;
// The crates the runtime lists (native/src/emitter/host.rs).
const hostRs = readFileSync(join(root, 'native', 'src', 'emitter', 'host.rs'), 'utf8');
const crates = [...hostRs.matchAll(/r#"native:(zstd-(?:safe|sys) = .*)"#/gu)].map(([, line]) => line);
if (crates.length !== 2) throw new Error('the zstd crates were not found in native/src/emitter/host.rs');
mkdirSync(join(crate, 'src'), { recursive: true });
writeFileSync(join(crate, 'Cargo.toml'), `[package]
name = "zstd-compare"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
${crates.join('\n')}

[workspace]
`);
writeFileSync(join(crate, 'src', 'main.rs'), runner);
execFileSync('cargo', ['build', '--release', '--quiet', '--manifest-path', join(crate, 'Cargo.toml')], { stdio: 'inherit' });
const binary = join(crate, 'target', 'release', process.platform === 'win32' ? 'zstd-compare.exe' : 'zstd-compare');

let seed = Number(values.seed) >>> 0 || 1;
const random = () => {
  seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
  return seed / 4294967296;
};
const below = n => Math.floor(random() * n);
const pick = list => list[below(list.length)];
const maxSize = Number(values['max-size']);

// Text from this repository, and bytes of other kinds.
const corpus = Buffer.concat(['src', 'docs/language'].flatMap(dir => readdirSync(join(root, dir), { withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => readFileSync(join(root, dir, entry.name)))));
function size() {
  const r = random();
  return r < 0.15 ? below(64) : r < 0.45 ? below(4096) : r < 0.8 ? below(70000) : below(maxSize);
}
function bytes(n) {
  const b = Buffer.alloc(n);
  const kind = below(6);
  if (kind === 0) for (let i = 0; i < n; i++) b[i] = below(256);
  else if (kind === 1) { const s = below(Math.max(1, corpus.length - n)); corpus.copy(b, 0, s, s + n); }
  else if (kind === 2) { const k = 1 + below(4); for (let i = 0; i < n; i++) b[i] = 97 + below(k); }
  else if (kind === 3) {
    let i = 0;
    while (i < n) { const v = below(256); for (let j = 1 + below(300); j > 0 && i < n; j--) b[i++] = v; }
  } else if (kind === 4) {
    const s = below(Math.max(1, corpus.length - n)); corpus.copy(b, 0, s, s + n);
    for (let i = 0; i < n / 50; i++) b[below(n)] = below(256);
  } else {
    // A repeated random unit with a few changes: matches at long distances.
    const unit = Buffer.alloc(1 + below(200000)); for (let i = 0; i < unit.length; i++) unit[i] = below(256);
    for (let i = 0; i < n; i++) b[i] = unit[i % unit.length];
    for (let i = 0; i < n / 1000; i++) b[below(n)] = below(256);
  }
  return b;
}

const C = zlib.constants;
// Compression parameters: mostly in range, sometimes out of it (the library refuses those, or
// clamps the level). Table sizes stay at most 2^24 entries to keep memory in hand.
function compressParams() {
  const params = {};
  const r = random();
  params[C.ZSTD_c_compressionLevel] = r < 0.05 ? pick([-1, -200000, 23, 100, 0]) : -7 + below(30);
  if (random() < 0.15) params[C.ZSTD_c_windowLog] = random() < 0.1 ? pick([0, 5, 9, 32, -3]) : 10 + below(18);
  if (random() < 0.1) params[C.ZSTD_c_hashLog] = random() < 0.1 ? pick([0, 5, 31]) : 6 + below(19);
  if (random() < 0.1) params[C.ZSTD_c_chainLog] = random() < 0.1 ? pick([0, 5, 31]) : 6 + below(19);
  if (random() < 0.1) params[C.ZSTD_c_searchLog] = below(12);
  if (random() < 0.1) params[C.ZSTD_c_minMatch] = random() < 0.1 ? pick([2, 8]) : 3 + below(5);
  if (random() < 0.1) params[C.ZSTD_c_targetLength] = pick([0, 1, 16, 999, 131072, 131073]);
  if (random() < 0.15) params[C.ZSTD_c_strategy] = random() < 0.1 ? pick([10, -1, 0]) : 1 + below(9);
  if (random() < 0.08) params[C.ZSTD_c_enableLongDistanceMatching] = random() < 0.1 ? 3 : below(2);
  if (random() < 0.05) params[C.ZSTD_c_ldmHashLog] = random() < 0.2 ? 0 : 6 + below(19);
  if (random() < 0.05) params[C.ZSTD_c_ldmMinMatch] = random() < 0.2 ? 0 : 4 + below(60);
  if (random() < 0.05) params[C.ZSTD_c_ldmBucketSizeLog] = below(10);
  if (random() < 0.05) params[C.ZSTD_c_ldmHashRateLog] = below(26);
  if (random() < 0.1) params[C.ZSTD_c_contentSizeFlag] = pick([0, 1, 7]);
  if (random() < 0.15) params[C.ZSTD_c_checksumFlag] = pick([0, 1, true, false]);
  if (random() < 0.05) params[C.ZSTD_c_dictIDFlag] = below(2);
  if (random() < 0.1) params[C.ZSTD_c_nbWorkers] = random() < 0.1 ? 1000 : below(4);
  if (random() < 0.05) params[C.ZSTD_c_jobSize] = pick([0, 1, 512 * 1024, 1 << 20, 3 << 20]);
  if (random() < 0.05) params[C.ZSTD_c_overlapLog] = below(11);
  if (random() < 0.05) params[130] = pick([0, 1, 1340, 5000, 131072, 131073]);
  if (random() < 0.05) params[10] = pick([0, 1, 2]);
  if (random() < 0.03) params[below(403)] = below(3);
  // ZSTD_c_enableLongDistanceMatching 2 fails at conversion.
  if (params[C.ZSTD_c_enableLongDistanceMatching] === 2) delete params[C.ZSTD_c_enableLongDistanceMatching];
  return params;
}
function decompressParams() {
  if (random() < 0.8) return {};
  return random() < 0.1 ? { [below(100)]: 1 } : { [C.ZSTD_d_windowLogMax]: pick([0, 9, 10, 11, 12, 15, 20, 27, 31, 32]) };
}
function options(params, pledged) {
  return pledged >= 0 ? { params, pledgedSrcSize: pledged } : { params };
}
// The pairs the front end passes: each value as Node.js stores it (a uint32, 0xFFFFFFFF skipped)
// and passes it (an int), in the order of the keys.
function pairs(params) {
  return Object.entries(params).map(([key, value]) => [Number(key), Number(value) >>> 0])
    .filter(([, value]) => value !== 0xFFFFFFFF).sort(([a], [b]) => a - b).map(([key, value]) => [key, value | 0]);
}

const cases = [];
const count = Number(values.count);
for (let i = 0; i < count; i++) {
  const data = bytes(size());
  const r = random();
  const pledged = r < 0.1 ? data.length : r < 0.15 ? below(data.length + 2) : -1;
  const params = compressParams();
  cases.push({ op: i % 2, params, pledged, data });
}
for (let i = 0; i < count; i++) {
  let frame = zlib.zstdCompressSync(bytes(size()), { params: { [C.ZSTD_c_compressionLevel]: -5 + below(25),
    [C.ZSTD_c_checksumFlag]: below(2), [C.ZSTD_c_contentSizeFlag]: below(2), [C.ZSTD_c_windowLog]: random() < 0.2 ? 10 + below(14) : -1 } });
  const kind = below(9);
  if (kind === 1 && frame.length) frame = frame.subarray(0, below(frame.length));
  else if (kind === 2 && frame.length) { frame = Buffer.from(frame); for (let j = 1 + below(3); j > 0; j--) frame[below(frame.length)] ^= 1 + below(255); }
  else if (kind === 3) frame = Buffer.concat([frame, bytes(below(40))]);
  else if (kind === 4) frame = Buffer.concat([frame, zlib.zstdCompressSync(bytes(size()))]);
  else if (kind === 5) frame = bytes(below(200));
  else if (kind === 6) {
    // A skippable frame first.
    const skip = Buffer.alloc(8 + below(30)); skip.writeUInt32LE(0x184D2A50 + below(16), 0); skip.writeUInt32LE(skip.length - 8, 4);
    frame = Buffer.concat([skip, frame]);
  } else if (kind === 7) frame = Buffer.concat([frame, Buffer.alloc(below(5))]);
  cases.push({ op: 2 + (i % 2), params: decompressParams(), pledged: -1, data: frame });
}

const parts = [];
const word = value => { const b = Buffer.alloc(4); b.writeInt32LE(value); return b; };
for (const c of cases) {
  const list = pairs(c.params);
  const pledged = Buffer.alloc(8); pledged.writeDoubleLE(c.pledged);
  parts.push(Buffer.from([c.op]), word(list.length), ...list.flatMap(([key, value]) => [word(key), word(value)]), pledged,
    word(c.data.length), c.data);
}
const inFile = join(crate, 'cases.bin');
writeFileSync(inFile, Buffer.concat(parts));
const rustMs = Number(execFileSync(binary, [inFile, inFile + '.out'], { stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim());
const got = readFileSync(inFile + '.out');
rmSync(inFile);
rmSync(inFile + '.out');

const FUNCTIONS = ['zstdCompressSync', 'zstdCompress', 'zstdDecompressSync', 'zstdDecompress'];
function outcome(error, result) {
  if (!error) return [1, result];
  if (error.code === 'ERR_ZLIB_INITIALIZATION_FAILED' && error.message === 'Setting parameter failed') return [0, Buffer.from('param')];
  if (zlib.constants[error.code] !== error.errno) return [0, Buffer.from(`unexpected ${error.code}`)];
  return [0, Buffer.from(`${error.errno}|${error.message}`)];
}
async function node(c) {
  const name = FUNCTIONS[c.op];
  const opts = options(c.params, c.pledged);
  if (c.op % 2 === 0) {
    try { return outcome(null, zlib[name](c.data, opts)); } catch (error) { return outcome(error); }
  }
  try {
    return await new Promise(resolve => zlib[name](c.data, opts, (error, result) => resolve(outcome(error, result))));
  } catch (error) {
    return outcome(error);
  }
}

let at = 0;
let matched = 0;
let total = 0;
let nodeMs = 0;
const byOp = FUNCTIONS.map(() => [0, 0]);
const errors = new Map();
for (const [index, c] of cases.entries()) {
  const ok = got[at];
  const length = got.readUInt32LE(at + 1);
  const mine = got.subarray(at + 5, at + 5 + length);
  at += 5 + length;
  total += c.data.length;
  const startedAt = performance.now();
  const [theirOk, theirs] = await node(c);
  nodeMs += performance.now() - startedAt;
  byOp[c.op][1]++;
  if (!theirOk) errors.set(theirs.toString(), (errors.get(theirs.toString()) ?? 0) + 1);
  if (ok === theirOk && mine.equals(theirs)) {
    matched++;
    byOp[c.op][0]++;
  } else {
    console.log('mismatch', index, FUNCTIONS[c.op], JSON.stringify(c.params), c.pledged, c.data.length,
      ok ? mine.length : mine.toString(), theirOk ? theirs.length : theirs.toString());
  }
}
const mb = total / 1048576;
console.log(FUNCTIONS.map((name, op) => `${name} ${byOp[op][0]}/${byOp[op][1]}`).join(', '));
console.log('errors seen:', [...errors].map(([text, n]) => `${text} (${n})`).join('; '));
console.log(`matched ${matched}/${cases.length} over ${mb.toFixed(1)} MB; Rust ${rustMs} ms, Node.js ${Math.round(nodeMs)} ms`);
process.exit(matched === cases.length && namesMatch ? 0 : 1);
