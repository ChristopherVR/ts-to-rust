// Shared harness: compile a TypeScript module with Node (esbuild) and with ts-to-rust, run each
// named zero-argument export that returns a string, and compare the outputs line by line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

export function workspace(t, prefix = 'ts-rust-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  const read = path => readFileSync(join(root, path), 'utf8');
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, read, compile };
}

export function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Each name is an exported `(): string` function. Results must match Node's exactly, and the
// generated Rust must build warning-free under strict Clippy.
export async function compareStrings(t, source, names) {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const expected = names.map(name => JSON.stringify(js[name]()));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn show(units: Vec<u16>) -> String { format!("{:?}", String::from_utf16_lossy(&units)) }',
    'fn main() {',
    ...names.map(name => `    println!("{}", show(generated::${name}()));`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
}

// Each case must fail to compile with the given message and leave earlier output in place.
export function rejects(t, cases, prefix = '') {
  return Promise.all(cases.map(([label, source, expected]) => t.test(label, child => {
    const { write, read, compile } = workspace(child);
    write('entry.ts', prefix + source);
    write('generated.rs', 'previous output');
    const result = compile();
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, expected);
    assert.equal(read('generated.rs'), 'previous output');
  })));
}
