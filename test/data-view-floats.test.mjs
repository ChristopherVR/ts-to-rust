import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

// getFloat32/getFloat64 and setFloat32/setFloat64: IEEE 754 bits in either byte order, float32
// rounding (ties to even, overflow to infinity, subnormals), signed zero and range errors.
test('DataView float reads and writes match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/data-view-floats.ts', import.meta.url), 'utf8'), ['floats', 'nanReads']);
});

// The bits V8 writes for NaN are whatever payload its arithmetic produced: the compiled code
// stops rather than write different bits.
test('a DataView float write of NaN panics', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-floats-');
  write('entry.ts', 'export function put(value: number): number {\n'
    + '  const bytes = new Uint8Array(8);\n  new DataView(bytes.buffer).setFloat64(0, value / value);\n'
    + '  return bytes[0] ?? -1;\n}\n');
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    let value: f64 = std::env::args().nth(1).unwrap().parse().unwrap();',
    '    println!("{}", generated::put(value).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, ['-2'])), '63');
  const result = run(executable, ['0']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /float write of NaN/u);
});
