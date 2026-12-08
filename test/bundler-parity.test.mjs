import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build as esbuild } from 'esbuild';
import webpack from 'webpack';
import { build as viteBuild } from 'vite';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const loader = fileURLToPath(new URL('./support/webpack-ts-loader.cjs', import.meta.url));
const dependency = '@fixtures/metrics';
const require = createRequire(import.meta.url);

function write(root, relative, text) {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function fixture(root, conditions) {
  write(root, 'package.json', JSON.stringify({ private: true, type: 'module', imports: {
    '#private/*': './src/unreachable/*.ts',
    '#private/*.js': { browser: './src/private-browser-*.ts', node: './src/private-node-*.ts', default: './src/private-fallback-*.ts' },
  } }));
  write(root, 'tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
      customConditions: conditions, paths: { '@base': ['./src/base.ts'] } },
    files: ['src/entry.ts'],
  }));
  write(root, 'src/base.ts', 'export const OFFSET = 5;\n');
  for (const [target, adjustment] of Object.entries({ browser: 11, node: 22, fallback: 33 })) {
    write(root, 'src/private-' + target + '-extra.ts', 'export const EXTRA = ' + adjustment + ';\n');
  }
  write(root, 'src/entry.ts',
    "import { OFFSET } from '@base';\n"
    + "import { adjust } from '@fixtures/metrics/calc/score.js';\n"
    + "import { CORRECTION } from '@fixtures/metrics/calc/exact.js';\n"
    + "import { EXTRA } from '#private/extra.js';\n"
    + 'export function score(value: number): number { return adjust(value) + OFFSET + EXTRA + CORRECTION - 1; }\n');
  write(root, 'node_modules/@fixtures/metrics/package.json', JSON.stringify({
    name: dependency, type: 'module',
    exports: {
      './*': './unreachable/*.ts',
      './calc/*': './unreachable/*.ts',
      './calc/*.js': { browser: './browser-*.ts', node: './node-*.ts', default: './fallback-*.ts' },
      './calc/exact.js': './exact.ts',
    },
  }));
  write(root, 'node_modules/@fixtures/metrics/exact.ts', 'export const CORRECTION = 1;');
  for (const [target, multiplier] of Object.entries({ browser: 2, node: 3, fallback: 7 })) {
    write(root, 'node_modules/@fixtures/metrics/' + target + '-score.ts',
      'export function adjust(value: number): number { return value * ' + multiplier + '; }\n');
  }
}

async function bundleWebpack(root, platform, conditions, { entry = './src/entry.ts', commonjs = false } = {}) {
  const compiler = webpack({
    context: root, entry, mode: 'none',
    target: platform === 'node' ? 'node' : 'web',
    output: { path: root, filename: 'webpack.cjs', library: { type: 'commonjs2' } },
    resolve: { conditionNames: [...conditions, commonjs ? 'require' : 'import', 'default'], extensions: ['.ts', '.js'],
      extensionAlias: { '.cjs': ['.cjs', '.cts'] },
      alias: { '@base$': join(root, 'src/base.ts') } },
    module: { rules: [{ test: /\.(?:ts|cts)$/u, use: loader }] },
  });
  try {
    await new Promise((resolve, reject) => {
      compiler.run((error, stats) => {
        if (error) reject(error);
        else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true, errorDetails: true })));
        else resolve();
      });
    });
  } finally {
    await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
  }
  return require(join(root, 'webpack.cjs')).score(5);
}

async function bundleVite(root, platform, conditions, entry = 'src/entry.ts') {
  const server = platform === 'node';
  await viteBuild({
    root, configFile: false, logLevel: 'silent',
    resolve: { tsconfigPaths: true, conditions },
    ssr: { noExternal: [dependency], resolve: { conditions } },
    build: {
      outDir: 'vite-out',
      ...(server ? { ssr: entry } : { lib: { entry, formats: ['es'] } }),
      rolldownOptions: { output: { entryFileNames: 'bundle.mjs' } },
    },
  });
  return (await import(pathToFileURL(join(root, 'vite-out/bundle.mjs')).href)).score(5);
}

const scenarios = [
  { label: 'browser export', platform: 'browser', conditions: ['browser'], expected: 26 },
  { label: 'node export', platform: 'node', conditions: ['node'], expected: 42 },
  { label: 'manifest order when both conditions match', platform: 'node',
    conditions: ['node', 'browser'], expected: 26 },
];
for (const { label, platform, conditions, expected } of scenarios) {
  test('native Rust, esbuild, webpack and Vite agree on ' + label, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ts-rust-bundler-'));
    try {
      fixture(root, conditions);
      await esbuild({
        absWorkingDir: root, entryPoints: ['src/entry.ts'], bundle: true, format: 'cjs',
        tsconfig: 'tsconfig.json', platform, conditions,
        outfile: 'esbuild.cjs', logLevel: 'silent',
      });
      assert.equal(require(join(root, 'esbuild.cjs')).score(5), expected);
      assert.equal(await bundleWebpack(root, platform, conditions), expected);
      assert.equal(await bundleVite(root, platform, conditions), expected);

      const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
      run(process.execPath, [cli, '--project', join(root, 'tsconfig.json'),
        '--allow-package', dependency, ...(emitter ? ['--emitter', emitter] : []),
        '--input', join(root, 'src/entry.ts'), '--output', join(root, 'generated.rs')]);
      write(root, 'main.rs', 'mod generated;\nfn main() { println!("{}", generated::score(5.0)); }\n');
      const exe = join(root, process.platform === 'win32' ? 'check.exe' : 'check');
      run('rustc', ['--edition=2024', join(root, 'main.rs'), '-o', exe]);
      assert.equal(Number(run(exe, [])), expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('a static require selects its own wildcard export and private import branches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-bundler-cjs-'));
  try {
    write(root, 'package.json', JSON.stringify({ private: true, type: 'module', imports: {
      '#private/*': { import: './src/esm/*.ts', require: './src/cjs/*.cts' },
    } }));
    write(root, 'tsconfig.json', JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'Preserve', moduleResolution: 'Bundler', strict: true },
      files: ['src/entry.cts'],
    }));
    write(root, 'src/entry.cts',
      "import metrics = require('@fixtures/metrics/calc/score');\n"
      + "import offset = require('#private/offset');\n"
      + 'export function score(value: number): number { return metrics.adjust(value) + offset; }\n');
    write(root, 'src/cjs/offset.cts', 'const offset = 7; export = offset;');
    write(root, 'src/esm/offset.ts', 'export default 100;');
    write(root, 'node_modules/@fixtures/metrics/package.json', JSON.stringify({
      name: dependency, type: 'module',
      exports: { './calc/*': { import: './esm/*.ts', require: './cjs/*.cts' } },
    }));
    write(root, 'node_modules/@fixtures/metrics/esm/score.ts',
      'export function adjust(value: number): number { return value * 100; }');
    write(root, 'node_modules/@fixtures/metrics/cjs/score.cts',
      "import multiplier = require('./multiplier.cjs');\n"
      + 'export function adjust(value: number): number { return value * multiplier; }');
    write(root, 'node_modules/@fixtures/metrics/cjs/multiplier.cts',
      'const multiplier = 3; export = multiplier;');
    await esbuild({
      absWorkingDir: root, entryPoints: ['src/entry.cts'], bundle: true, format: 'cjs',
      tsconfig: 'tsconfig.json', platform: 'node', outfile: 'esbuild.cjs', logLevel: 'silent',
    });
    const expected = require(join(root, 'esbuild.cjs')).score(5);
    assert.equal(expected, 22);
    assert.equal(await bundleVite(root, 'node', ['node'], 'src/entry.cts'), expected);
    assert.equal(await bundleWebpack(root, 'node', ['node'], { entry: './src/entry.cts', commonjs: true }), expected);
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    run(process.execPath, [cli, '--project', join(root, 'tsconfig.json'), '--allow-package', dependency,
      ...(emitter ? ['--emitter', emitter] : []),
      '--input', join(root, 'src/entry.cts'), '--output', join(root, 'generated.rs')]);
    write(root, 'main.rs', 'mod generated;\nfn main() { println!("{}", generated::score(5.0)); }\n');
    const exe = join(root, process.platform === 'win32' ? 'check.exe' : 'check');
    run('rustc', ['--edition=2024', join(root, 'main.rs'), '-o', exe]);
    assert.equal(Number(run(exe, [])), expected);
    write(root, 'node_modules/@fixtures/metrics/cjs/multiplier.cjs', 'module.exports = 42;');
    const rejecting = spawnSync(process.execPath, [cli, '--project', join(root, 'tsconfig.json'),
      '--allow-package', dependency, '--input', join(root, 'src/entry.cts'), '--output', join(root, 'not-written.rs')],
    { encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(rejecting.error);
    assert.notEqual(rejecting.status, 0);
    assert.match(rejecting.stderr, /runtime \.cjs shadows the inferred \.cts package source/u);
  } finally {
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  }
});

