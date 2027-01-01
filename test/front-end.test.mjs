// The test helpers run the command line in their own process (test/support/front-end.mjs). Each
// call must give what a new process gives: here two conversions that would collide if state
// leaked between them (the same paths, different sources and options) run in one process in
// both orders, and each result must equal a separate `bin/ts-to-rust.mjs` process's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/cli.mjs';
import { cli } from './support/front-end.mjs';

const emitter = process.env.TS_TO_RUST_TEST_EMITTER;

test('checking isolated modules retains global, dependency and standard-library diagnostics', t => {
  const { root, write } = workspace(t);
  const convert = files => conversion(root, write, files, ['--input', 'entry.ts'], true);
  const augmented = convert({
    'entry.ts': 'export {}; declare global { interface HTMLElementTagNameMap { broken: number; } }',
  });
  assert.equal(augmented.status, 1);
  assert.match(augmented.stderr, /lib\.dom\.d\.ts[\s\S]*TS2344/u);
  const errors = convert({
    'entry.ts': "import { a } from './a'; export const n: number = 'wrong'; export const ok = a;",
    'a.ts': "export const a: number = 'wrong';",
  });
  assert.equal(errors.status, 1);
  assert.match(errors.stderr, /entry\.ts.*TS2322/u);
  assert.match(errors.stderr, /a\.ts.*TS2322/u);
  const global = convert({
    'entry.ts': '/// <reference path="./external.d.ts" />\nexport const a = 3;',
    'external.d.ts': 'interface External extends UnknownBase {}',
  });
  assert.equal(global.status, 1);
  assert.match(global.stderr, /external\.d\.ts.*TS2304/u);
});

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-front-end-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Every file gets the same modification time, so only its content tells two versions apart.
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
    utimesSync(join(root, path), 1_700_000_000, 1_700_000_000);
  };
  return { root, write };
}

// Writes `files`, converts with `args` and returns what the conversion printed and wrote.
function conversion(root, write, files, args, inProcess) {
  for (const [path, text] of Object.entries(files)) write(path, text);
  rmSync(join(root, 'generated.rs'), { force: true });
  const fullArgs = [...args, '--output', 'generated.rs', '--single-file', ...(emitter ? ['--emitter', emitter] : [])];
  let result;
  if (inProcess) {
    const previous = process.cwd();
    process.chdir(root);
    try {
      result = runCli(fullArgs);
    } finally {
      process.chdir(previous);
    }
  } else {
    result = spawnSync(process.execPath, [cli, ...fullArgs], { cwd: root, encoding: 'utf8', timeout: 300_000, windowsHide: true });
    assert.ifError(result.error);
  }
  const output = join(root, 'generated.rs');
  return { status: result.status, stdout: result.stdout, stderr: result.stderr,
    rust: existsSync(output) ? readFileSync(output, 'utf8') : undefined };
}

// Runs each conversion in a fresh process, then all of them in this process in the given order
// and in reverse, and requires the same results.
function sameAsFreshProcesses(t, conversions) {
  const { root, write } = workspace(t);
  const fresh = conversions.map(({ files, args }) => conversion(root, write, files, args, false));
  for (const order of [conversions.map((_, index) => index), conversions.map((_, index) => index).reverse()]) {
    for (const index of order) {
      const { files, args } = conversions[index];
      assert.deepEqual(conversion(root, write, files, args, true), fresh[index], `conversion ${index} in order ${order}`);
    }
  }
  return fresh;
}

const config = compilerOptions => ({ compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler', ...compilerOptions },
  include: ['*.ts'] });

test('conversions in one process match fresh processes: same paths, other sources and options', t => {
  const results = sameAsFreshProcesses(t, [
    { files: { 'tsconfig.json': config({ target: 'ES2022', lib: ['ES2022'] }),
      'entry.ts': 'export function label(): string { return "one".padStart(5, "-"); }\n' },
    args: ['--project', 'tsconfig.json', '--input', 'entry.ts'] },
    { files: { 'tsconfig.json': config({ target: 'ES2020', lib: ['ES2020', 'DOM'], noUncheckedIndexedAccess: true }),
      'entry.ts': 'export async function later(): Promise<string> {\n'
        + '  await new Promise<void>(resolve => setTimeout(resolve, 10));\n  return [1, 2].map(n => n * 2).join();\n}\n' },
    args: ['--project', 'tsconfig.json', '--input', 'entry.ts', '--virtual-clock'] },
    // Rejected: the error and the untouched output must match too.
    { files: { 'tsconfig.json': config({ target: 'ES2022' }),
      'entry.ts': 'export function label(): string { return eval("1"); }\n' },
    args: ['--project', 'tsconfig.json', '--input', 'entry.ts'] },
  ]);
  assert.deepEqual(results.map(result => result.status), [0, 0, 1]);
  assert.notEqual(results[0].rust, results[1].rust);
});

test('a package compiled from source and rewritten in place is read again', t => {
  // The two versions have the same size and modification time.
  const files = value => ({
    'tsconfig.json': config({ target: 'ES2022' }),
    'entry.ts': "import { value } from 'kit';\nexport function main(): string { return value(); }\n",
    'kit/package.json': { name: 'kit', type: 'module', exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } },
    'kit/tsconfig.json': { compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      rootDir: 'src', outDir: 'dist', declaration: true }, include: ['src/**/*.ts'] },
    'kit/src/index.ts': `export function value(): string { return '${value}'; }\n`,
  });
  const args = ['--project', 'tsconfig.json', '--package-source', 'kit=kit', '--input', 'entry.ts'];
  const results = sameAsFreshProcesses(t, [{ files: files('one'), args }, { files: files('two'), args }]);
  assert.deepEqual(results.map(result => result.status), [0, 0], results.map(result => result.stderr).join('\n'));
  assert.notEqual(results[0].rust, results[1].rust);
});
