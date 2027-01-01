// The documentation site's playground (docs/playground.md): the front end bundled for the
// browser and the emitter built for WebAssembly (scripts/build-playground.mjs). Its engine runs
// here as the site's Worker runs it, without Node.js's globals, and must convert every program
// the playground offers exactly as the command line does with `--single-file`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { buildPlayground } from '../scripts/build-playground.mjs';
import { convert } from '../src/convert.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const samplesDir = join(repository, 'docs', '.vitepress', 'theme', 'playground', 'samples');
const list = JSON.parse(readFileSync(join(samplesDir, 'samples.json'), 'utf8'));
const lf = text => text.replace(/\r\n?/gu, '\n');

let out;
let scratch;
before(async () => {
  const tmp = resolve(tmpdir());
  scratch = mkdtempSync(join(tmp, 'ts-rust-playground-'));
  out = join(scratch, 'site');
  await buildPlayground({ out, manifest: false });
});
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

// Converts each request with the built engine in a fresh Node.js process without the globals a
// browser lacks (the build replaces `process` and `Buffer`; nothing else may be needed).
function convertInBrowserBuild(requests) {
  const driver = `
    const { readdirSync, readFileSync } = await import('node:fs');
    const { pathToFileURL } = await import('node:url');
    for (const name of ['Buffer', 'global', 'setImmediate', 'clearImmediate', 'require', 'module']) delete globalThis[name];
    const dir = process.argv[1];
    const pick = prefix => dir + '/' + readdirSync(dir).find(name => name.startsWith(prefix));
    const engine = await import(pathToFileURL(pick('engine.')).href);
    engine.init({ wasm: readFileSync(pick('emitter.')), files: JSON.parse(readFileSync(pick('files.'), 'utf8')) });
    const requests = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(requests.map(request => engine.convertProject(request))));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', driver, out], {
    input: JSON.stringify(requests), encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 300_000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function sampleFiles(name) {
  const root = join(samplesDir, name);
  const files = {};
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[path.slice(root.length + 1).split('\\').join('/')] = lf(readFileSync(path, 'utf8'));
    }
  };
  walk(root);
  return files;
}

// The command line's conversion of the same files, in a directory of their own.
function convertWithCli(name, files, entry) {
  const dir = join(scratch, 'cli', name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const output = join(dir, 'out.rs');
  try {
    return { rust: convert({ input: join(dir, entry), output, singleFile: true, project: files['tsconfig.json'] ? join(dir, 'tsconfig.json') : undefined,
      emitter: process.env.TS_TO_RUST_TEST_EMITTER }) };
  } catch (error) {
    return { error: error.message };
  }
}

test('the browser build converts each example the playground offers exactly as the command line did', () => {
  const examples = list.examples.map(({ name }) => {
    const config = lf(readFileSync(join(repository, 'examples', name, 'tsconfig.json'), 'utf8'));
    const entry = JSON.parse(config).files[0];
    const generated = join(repository, 'examples', name, 'generated');
    const deps = readdirSync(generated).find(file => file.endsWith('.deps.toml'));
    return { name, entry, config, rust: convertWithCli(name, { [entry]: lf(readFileSync(join(repository, 'examples', name, entry), 'utf8')), 'tsconfig.json': config }, entry).rust,
      deps: deps ? readFileSync(join(generated, deps), 'utf8') : null };
  });
  const results = convertInBrowserBuild(examples.map(({ entry, config, name }) => ({
    files: { [entry]: lf(readFileSync(join(repository, 'examples', name, entry), 'utf8')), 'tsconfig.json': config },
    entry,
  })));
  for (const [index, example] of examples.entries()) {
    const result = results[index];
    assert.deepEqual(result.diagnostics, [], example.name);
    assert.ok(result.ok, example.name);
    assert.ok(result.rust === lf(example.rust), `${example.name}: the playground's Rust differs from the command line's`);
    if (example.deps) assert.equal(result.dependencies.replace(/of \S+\.rs/u, ''), lf(example.deps).replace(/of \S+\.rs/u, ''));
    assert.equal(result.project, 'tsconfig.json');
    for (const stage of ['check', 'lower', 'emit']) assert.ok(result.stages[stage].ok, `${example.name}: ${stage}`);
  }
});

test('the playground samples convert, or are rejected, as the command line does', () => {
  const samples = list.samples.map(sample => ({ ...sample, files: sampleFiles(sample.name) }));
  const results = convertInBrowserBuild(samples.map(({ files, entry }) => ({ files, entry })));
  for (const [index, sample] of samples.entries()) {
    const result = results[index];
    const cli = convertWithCli(sample.name, sample.files, sample.entry);
    if (sample.expect === 'rust') {
      assert.deepEqual(result.diagnostics, [], sample.name);
      assert.equal(result.rust, cli.rust, sample.name);
    } else {
      assert.equal(result.ok, false, sample.name);
      assert.ok(cli.error, `${sample.name}: the command line converted it`);
      const [first] = result.diagnostics;
      // The command line prints `<path>:<line>:<column>: <message>`; the playground the same parts.
      assert.ok(cli.error.endsWith(`${sample.entry}:${first.line}:${first.column}: ${first.code ? `${first.code}: ` : ''}${first.message}`),
        `${sample.name}: ${cli.error} / ${JSON.stringify(first)}`);
    }
  }
});

test('a rejected program says at which stage, where and why', () => {
  const [typeError, unsupported, npm, computed, missing, imported] = convertInBrowserBuild([
    { files: { 'main.ts': "export const n: number = 'text';\n" }, entry: 'main.ts' },
    { files: { 'main.ts': 'export function f(): number {\n  return eval("1");\n}\n' }, entry: 'main.ts' },
    { files: { 'main.ts': "import pad from 'left-pad';\nexport const x = 1;\n" }, entry: 'main.ts' },
    { files: { 'main.ts': 'const T: number[] = [];\nfor (let i = 0; i < 4; i++) T.push(Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));\n'
      + 'export function t(i: number): number { return T[i] ?? 0; }\n' }, entry: 'main.ts' },
    { files: { 'main.ts': 'export const x = 1;\n' }, entry: 'other.ts' },
    { files: { 'lib/util.ts': 'export const bad: string = 1;\n', 'main.ts': "import { bad } from './lib/util';\nexport const x = bad;\n" }, entry: 'main.ts' },
  ]);
  assert.deepEqual(typeError.diagnostics, [{ stage: 'check', file: 'main.ts', line: 1, column: 14, code: 'TS2322',
    message: "Type 'string' is not assignable to type 'number'." }]);
  assert.deepEqual([typeError.stages.check.ok, typeError.stages.lower, typeError.stages.emit], [false, null, null]);
  assert.equal(unsupported.diagnostics[0].stage, 'lower');
  assert.deepEqual([unsupported.diagnostics[0].file, unsupported.diagnostics[0].line, unsupported.diagnostics[0].column], ['main.ts', 2, 10]);
  assert.ok(unsupported.stages.check.ok && !unsupported.stages.lower.ok && !unsupported.stages.emit);
  assert.equal(npm.diagnostics[0].code, 'TS2307');
  assert.match(npm.diagnostics[0].note, /'left-pad' is an npm package/u);
  assert.match(computed.diagnostics[0].message, /compile-time evaluation of module data needs a separate JavaScript realm \(node:vm\)/u);
  assert.deepEqual(missing.diagnostics.map(d => d.stage), ['input']);
  assert.deepEqual([imported.diagnostics[0].file, imported.diagnostics[0].line], ['lib/util.ts', 1]);
});

test('the playground reports the runtimes a module embeds and its Cargo dependencies', () => {
  const [result] = convertInBrowserBuild([{
    files: { 'main.ts': "import { readFileSync } from 'node:fs';\nexport function words(path: string): number {\n"
      + "  return readFileSync(path, 'utf8').split(/\\s+/u).length;\n}\n" },
    entry: 'main.ts',
  }]);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const names = result.runtimes.map(runtime => runtime.name);
  assert.ok(names.includes('__tsr_regex'), names.join(', '));
  const lines = result.rust.split('\n');
  for (const runtime of result.runtimes) {
    assert.match(lines[runtime.start - 1], new RegExp(`mod ${runtime.name} \\{$`, 'u'));
    assert.equal(lines[runtime.end - 1], '}');
  }
  assert.match(result.dependencies ?? '', /^# Cargo dependencies of main\.rs\.\n/u);
  assert.equal(JSON.parse(result.ir).version, 1);
});
