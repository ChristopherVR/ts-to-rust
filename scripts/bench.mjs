// node scripts/bench.mjs [--compiler path] [--save before] [--compare before]
//   [--rounds 7] [--size 65536] [--simd] [workload ...]
// Run the same source through esbuild/V8 and the local compiler + rustc -O.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const { values, positionals } = parseArgs({
  options: { save: { type: 'string', default: 'current' }, compare: { type: 'string' },
    compiler: { type: 'string' }, simd: { type: 'boolean', default: false },
    size: { type: 'string', default: '65536' }, rounds: { type: 'string', default: '7' } },
  allowPositionals: true,
});
const rounds = Number(values.rounds);
const size = Number(values.size);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds % 2 === 1, 'Use an odd number of rounds');
assert.ok(Number.isSafeInteger(size) && size >= 2 && size <= 2 ** 24, 'Use 2 to 16,777,216 input units');
const root = fileURLToPath(new URL('../', import.meta.url));
const compiler = values.compiler ? resolve(values.compiler) : root;
const { convert } = await import(pathToFileURL(join(compiler, 'src/convert.mjs')));
const suffix = process.platform === 'win32' ? '.exe' : '';
const directory = name => {
  assert.match(name, /^[a-zA-Z0-9_-]+$/);
  return join(root, 'target', 'bench', name);
};
const here = directory(values.save);
const previous = values.compare && directory(values.compare);
if (previous) {
  assert.notEqual(here.toLowerCase(), previous.toLowerCase(), 'Choose distinct benchmark directories');
}
mkdirSync(here, { recursive: true });

function run(cmd, args, cwd = here) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, TSR_BENCH_SIZE: String(size) } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

const sources = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)));
for (const file of ['test/fixtures/sha/sha1.ts', 'test/fixtures/sha/sha256.ts',
  'test/fixtures/sha/sha512.ts', 'examples/checksums/ts/checksums.ts',
  'scripts/bench/loops.ts', 'scripts/bench/workloads.ts', 'scripts/bench/parts.ts', 'scripts/bench/driver.rs']) {
  copyFileSync(join(root, file), join(here, file.split('/').at(-1)));
  sources.update(readFileSync(join(root, file)));
}
const config = { size, simd: values.simd, sources: sources.digest('hex'), rustc: run('rustc', ['-V']) };
if (previous) {
  assert.deepEqual(JSON.parse(readFileSync(join(previous, 'config.json'), 'utf8')), config,
    'Rebuild the baseline with the same workloads, driver, Rust version, input size and Wasm SIMD settings');
}
const input = join(here, 'entry.ts');
writeFileSync(input, [
  "export {sha1} from './sha1';", "export {sha256} from './sha256';",
  "export {sha512} from './sha512';", "export {crc32,adler32,base64} from './checksums';",
  "export * from './loops';",
  "export * from './workloads';",
  "export * from './parts';",
].join('\n'));
run('cargo', ['build', '--quiet', '--locked', '--bin', 'ts-to-rust-emit'], compiler);
convert({ input, output: join(here, 'generated.rs'),
  emitter: join(compiler, 'target', 'debug', 'ts-to-rust-emit' + suffix) });
const flags = ['--edition=2024', '-O', '-C', 'codegen-units=1', 'driver.rs'];
run('rustc', [...flags, '-o', 'native' + suffix]);
const simd = values.simd ? ['-C', 'target-feature=+simd128'] : [];
run('rustc', [...flags, ...simd, '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib', '-o', 'bench.wasm']);
writeFileSync(join(here, 'config.json'), JSON.stringify(config) + '\n');
const outfile = join(here, 'entry.cjs');
await build({ entryPoints: [input], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
const ts = createRequire(import.meta.url)(outfile);
const bytes = Uint8Array.from({ length: size }, (_, i) => Math.imul(i, 0x9e3779b1) >>> 24);
const pattern = '<w:p>Text &amp; more.</w:p>\n  <w:br/>\n';
const text = pattern.repeat(Math.ceil(size / pattern.length)).slice(0, size);
const ascii = new TextEncoder().encode(text);
const mixed = Buffer.alloc(size, 'A Ω中😀 ');
const wide = Buffer.from(text, 'utf16le');
const names = ['crc32', 'adler32', 'base64', 'sha1', 'sha256', 'sha512', 'byteSum',
  'squareSum', 'highBytes', 'differences', 'histogram', 'hash', 'rolling', 'lineCount', 'textHash', 'lineStarts',
  'byteIteration', 'pixels', 'partialWords', 'pipeline', 'latin1', 'trimmedLines', 'words', 'tags', 'escaped', 'frequencies',
  'asciiXml', 'mixedXml', 'wideXml', 'entryName', 'findRecord', 'foldAscii'];
const indices = (positionals.length ? positionals : names).map(name => {
  assert.ok(names.includes(name), 'Unknown workload ' + name);
  return names.indexOf(name);
});
function jsFunction(name, verify = false) {
  const fn = ts[name];
  if (name.startsWith('sha')) return () => fn(bytes).reduce((h, b) => (h * 31 + b) >>> 0, 0);
  const arg = ['lineCount', 'textHash', 'lineStarts', 'trimmedLines', 'words', 'tags', 'escaped', 'frequencies', 'foldAscii'].includes(name)
    ? text : ({ asciiXml: ascii, mixedXml: mixed, wideXml: wide, entryName: ascii })[name] ?? bytes;
  if (['base64', 'latin1', 'escaped', 'asciiXml', 'mixedXml', 'wideXml', 'entryName', 'foldAscii'].includes(name)) return () => {
    const s = fn(arg);
    if (verify) {
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return h;
    }
    return s.length + s.charCodeAt(s.length - 2);
  };
  return () => fn(arg);
}

function measure(fn) {
  const value = fn();
  for (let n = 1; ; n *= 2) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < n; i++) sum += fn();
    const elapsed = performance.now() - start;
    assert.equal(sum, value * n);
    if (elapsed >= 12) return [value, elapsed * 1000 / n];
  }
}

// Fold all UTF-16 units before timing. Inside the timed loop, consume only a
// sample so that hashing a large result cannot dominate the operation itself.
const js = names.map(name => jsFunction(name));
const expected = names.map(name => jsFunction(name, true)());
const runners = new Map([['Node', order => order.map(i => [i, expected[i], measure(js[i])[1]])]]);
for (const [dir, tag] of [[previous, 'Before '], [here, '']]) {
  if (!dir) continue;
  const binary = readFileSync(join(dir, 'bench.wasm'));
  const { instance } = await WebAssembly.instantiate(binary, {});
  console.log(tag + 'Wasm bytes', binary.length);
  runners.set(tag + 'Rust', order => run(join(dir, 'native' + suffix), order.map(String))
    .split(/\r?\n/).map(row => row.split(' ').map(Number)));
  runners.set(tag + 'Wasm', order => order.map(i =>
    [i, instance.exports.run(i + 100), measure(() => instance.exports.run(i))[1]]));
}
const labels = [...runners.keys()];
const samples = Object.fromEntries(indices.map(i =>
  [names[i], Object.fromEntries(labels.map(label => [label, []]))]));
// One untimed warmup round. Alternate order to reduce drift from CPU load and clock frequency.
for (let round = 0; round <= rounds; round++) {
  for (const label of round % 2 ? labels : [...labels].reverse()) {
    const rows = runners.get(label)(round % 2 ? indices : [...indices].reverse());
    assert.equal(rows.length, indices.length);
    for (const [i, value, micros] of rows) {
      assert.equal(value, expected[i], label + ' ' + names[i]);
      if (round) samples[names[i]][label].push(micros);
    }
  }
}
writeFileSync(join(here, 'timings.json'), JSON.stringify(samples, null, 2) + '\n');
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
console.log(`Median microseconds per call, ${size} input bytes or UTF-16 units. Node ${process.version}. Wasm SIMD ${values.simd}.`);
console.table(Object.fromEntries(Object.entries(samples).map(([name, row]) =>
  [name, Object.fromEntries(labels.map(label => [label, +median(row[label]).toFixed(2)]))])));
