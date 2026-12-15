// node scripts/bench.mjs [--save before] [--compare before] [--rounds 7] [workload ...]
// Run the same source through esbuild/V8 and the local compiler + rustc -O.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { convert } from '../src/convert.mjs';

const { values, positionals } = parseArgs({
  options: { save: { type: 'string', default: 'current' }, compare: { type: 'string' },
    rounds: { type: 'string', default: '7' } },
  allowPositionals: true,
});
const rounds = Number(values.rounds);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds % 2 === 1, 'Use an odd number of rounds');
const root = fileURLToPath(new URL('../', import.meta.url));
const suffix = process.platform === 'win32' ? '.exe' : '';
const directory = name => {
  assert.match(name, /^[a-zA-Z0-9_-]+$/);
  return join(root, 'target', 'bench', name);
};
const here = directory(values.save);
const previous = values.compare && directory(values.compare);
assert.notEqual(here, previous);
mkdirSync(here, { recursive: true });

function run(cmd, args, cwd = here) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

for (const file of ['test/fixtures/sha/sha1.ts', 'test/fixtures/sha/sha256.ts',
  'test/fixtures/sha/sha512.ts', 'examples/checksums/ts/checksums.ts',
  'scripts/bench/loops.ts', 'scripts/bench/driver.rs']) {
  copyFileSync(join(root, file), join(here, file.split('/').at(-1)));
}
const input = join(here, 'entry.ts');
writeFileSync(input, [
  "export {sha1} from './sha1';", "export {sha256} from './sha256';",
  "export {sha512} from './sha512';", "export {crc32,adler32,base64} from './checksums';",
  "export * from './loops';",
].join('\n'));
run('cargo', ['build', '--quiet', '--locked', '--bin', 'ts-to-rust-emit'], root);
convert({ input, output: join(here, 'generated.rs'),
  emitter: join(root, 'target', 'debug', 'ts-to-rust-emit' + suffix) });
const flags = ['--edition=2024', '-O', '-C', 'codegen-units=1', 'driver.rs'];
run('rustc', [...flags, '-o', 'native' + suffix]);
run('rustc', [...flags, '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib', '-o', 'bench.wasm']);
const outfile = join(here, 'entry.cjs');
await build({ entryPoints: [input], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
const ts = createRequire(import.meta.url)(outfile);
const bytes = Uint8Array.from({ length: 65536 }, (_, i) => Math.imul(i, 0x9e3779b1) >>> 24);
const text = '<w:p>Text &amp; more.</w:p>\n  <w:br/>\n'.repeat(2048).slice(0, bytes.length);
const names = ['crc32', 'adler32', 'base64', 'sha1', 'sha256', 'sha512', 'byteSum',
  'squareSum', 'highBytes', 'differences', 'histogram', 'hash', 'rolling', 'lineCount', 'textHash', 'lineStarts'];
const indices = (positionals.length ? positionals : names).map(name => {
  assert.ok(names.includes(name), 'Unknown workload ' + name);
  return names.indexOf(name);
});
function jsFunction(name) {
  const fn = ts[name];
  if (name.startsWith('sha')) return () => fn(bytes).reduce((h, b) => (h * 31 + b) >>> 0, 0);
  if (name === 'base64') return () => {
    const s = fn(bytes);
    return s.length + s.charCodeAt(s.length - 2);
  };
  const arg = ['lineCount', 'textHash', 'lineStarts'].includes(name) ? text : bytes;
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

const js = names.map(jsFunction);
const expected = js.map(fn => fn());
const runners = new Map([['Node', order => order.map(i => [i, ...measure(js[i])])]]);
for (const [dir, tag] of [[previous, 'Before '], [here, '']]) {
  if (!dir) continue;
  const binary = readFileSync(join(dir, 'bench.wasm'));
  const { instance } = await WebAssembly.instantiate(binary, {});
  console.log(tag + 'Wasm bytes', binary.length);
  runners.set(tag + 'Rust', order => run(join(dir, 'native' + suffix), order.map(String))
    .split(/\r?\n/).map(row => row.split(' ').map(Number)));
  runners.set(tag + 'Wasm', order => order.map(i => [i, ...measure(() => instance.exports.run(i))]));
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
console.log('Median microseconds per call, 65,536 input bytes or UTF-16 units. Node ' + process.version);
console.table(Object.fromEntries(Object.entries(samples).map(([name, row]) =>
  [name, Object.fromEntries(labels.map(label => [label, +median(row[label]).toFixed(2)]))])));
