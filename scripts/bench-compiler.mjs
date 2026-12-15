// node scripts/bench-compiler.mjs [--compiler path/to/baseline] [--rounds 5] [example ...]
// Each conversion starts a new Node process. Build the emitters outside the timed region.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXAMPLES } from '../examples/run.mjs';

const { values, positionals } = parseArgs({
  options: { compiler: { type: 'string' }, rounds: { type: 'string', default: '5' } },
  allowPositionals: true,
});
const rounds = Number(values.rounds);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds % 2 === 1, 'Use an odd number of rounds');
const names = positionals.length ? positionals : ['checksums', 'text-stats', 'inventory', 'xml-build'];
for (const name of names) assert.ok(Object.hasOwn(EXAMPLES, name), 'Unknown example ' + name);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'target', 'bench', 'compiler');
mkdirSync(output, { recursive: true });
const compilers = values.compiler ? [['Before', resolve(values.compiler)], ['Now', root]] : [['Now', root]];
const binary = 'ts-to-rust-emit' + (process.platform === 'win32' ? '.exe' : '');
function run(cmd, args, cwd) {
  const start = performance.now();
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  const ms = performance.now() - start;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return ms;
}
for (const [, cwd] of compilers) {
  run('cargo', ['build', '--quiet', '--locked', '--release', '--bin', 'ts-to-rust-emit'], cwd);
}
const results = {};
const table = {};
for (const name of names) {
  const { entry, flags = [] } = EXAMPLES[name];
  const dir = join(root, 'examples', name);
  const samples = {};
  for (let i = 0; i <= rounds; i++) {
    for (const [label, compiler] of i % 2 ? compilers : [...compilers].reverse()) {
      const file = join(output, name + '-' + label + '.rs');
      const ms = run(process.execPath, [join(compiler, 'bin', 'ts-to-rust.mjs'),
        '--project', join(dir, 'tsconfig.json'), '--input', join(dir, entry), '--output', file,
        '--emitter', join(compiler, 'target', 'release', binary), ...flags], root);
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
      if (!i) samples[label] = { hash, ms: [] };
      else {
        assert.equal(hash, samples[label].hash, 'Inconsistent output for ' + name + ' ' + label);
        samples[label].ms.push(ms);
      }
    }
  }
  results[name] = samples;
  writeFileSync(join(output, 'timings.json'), JSON.stringify(results, null, 2) + '\n');
  table[name] = Object.fromEntries(Object.entries(samples).map(([label, { ms }]) =>
    [label, Math.round([...ms].sort((a, b) => a - b)[Math.floor(rounds / 2)])]));
  console.log(name, table[name]);
}
console.log(`Median milliseconds per CLI conversion over ${rounds} timed runs, Node ${process.version}.`);
console.table(table);
