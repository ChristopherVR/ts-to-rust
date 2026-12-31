import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { analyzeFile } from '../src/transpile.mjs';
import { frontEnd } from './support/front-end.mjs';
import { success } from './support/compare.mjs';

function fixture(t) {
  const tmp = resolve(tmpdir());
  const dir = mkdtempSync(join(tmp, 'ts-to-rust-resolver-'));
  t.after(() => {
    assert.equal(dirname(dir), tmp);
    assert.match(dir, /ts-to-rust-resolver-[A-Za-z0-9]+$/u);
    rmSync(dir, { recursive: true, force: true });
  });
  function write(name, value) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  const project = write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', customConditions: ['browser'] }, include: ['entry.ts'],
  });
  const pkg = 'node_modules/@fixtures/metrics/';
  function descriptor(exports, extra = {}) {
    write(pkg + 'package.json', { name: '@fixtures/metrics', type: 'module', exports, ...extra });
  }
  descriptor({ './rates': { browser: './browser.ts', default: './fallback.ts' } });
  write(pkg + 'browser.ts', "import { SEVEN } from './data';\nexport function rate(): number { return SEVEN; }\n");
  write(pkg + 'data.ts', 'export const SEVEN = 7;\n');
  write(pkg + 'fallback.ts', 'export function rate(): number { return 11; }\n');
  const input = write('entry.ts', "export { rate } from '@fixtures/metrics/rates';\n");
  const run = (allowed = true) => analyzeFile(input, project, { allowPackages: allowed ? ['@fixtures/metrics'] : [] });
  return { dir, write, descriptor, pkg, run };
}

test('fresh compiler hosts see changed imports and project files at the same path', t => {
  const { write, run } = fixture(t);
  write('entry.ts', "export { rate } from './next/value';\n");
  assert.throws(run, /Cannot find module/u);
  const file = write('next/value.ts', 'export function rate(): number { return 42; }\n');
  const first = run();
  write('next/value.ts', 'export function rate(): number { return 43; }\n');
  assert.notDeepEqual(run(), first);
  unlinkSync(file);
  assert.throws(run, /Cannot find module/u);
});

// Leave resolution entirely to Node. The fixtures contain plain ESM in .ts
// files, which Node's default loader refuses to strip inside node_modules.
function nodeResult(dir, specifier) {
  const loader = `
    import { readFileSync } from 'node:fs';
    export function load(url, context, next) {
      return url.endsWith('.ts') ? { format: 'module', shortCircuit: true, source: readFileSync(new URL(url)) }
        : next(url, context);
    }`;
  const source = `
    import { register } from 'node:module';
    register("data:text/javascript,${encodeURIComponent(loader)}");
    try {
      const m = await import(process.argv[1]);
      console.log(m.rate());
    } catch (error) {
      if (!error.code) throw error;
      console.log(error.code);
    }`;
  return success(spawnSync(process.execPath, ['--conditions=browser', '--input-type=module', '-e', source, specifier],
    { cwd: dir, encoding: 'utf8', windowsHide: true }));
}

function rustResult(dir, write, packages) {
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  success(frontEnd(dir, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...packages.flatMap(name => ['--allow-package', name]), ...(emitter ? ['--emitter', emitter] : [])]));
  write('main.rs', 'mod generated; fn main() { println!("{}", generated::rate()); }');
  const executable = join(dir, process.platform === 'win32' ? 'main.exe' : 'main');
  const options = { cwd: dir, encoding: 'utf8', windowsHide: true };
  success(spawnSync('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable], options));
  return success(spawnSync(executable, [], options));
}

test('ordered package target arrays agree with Node for nested conditions, wildcards and private imports', t => {
  const { dir, write, descriptor, pkg } = fixture(t);
  descriptor({
    '.': { browser: [{ inactive: './missing.ts' }], default: './base.ts' },
    './rates/*': [{ inactive: './other.ts' }, null, ['../invalid.ts', { browser: './src/*.ts' }], './fallback.ts'],
  });
  write(pkg + 'base.ts', 'export const base = 7;');
  write(pkg + 'src/city.ts', 'export const city = 11;');
  write('package.json', { type: 'module', imports: { '#local/*': [null, { browser: ['./data/*.ts'] }, './missing.ts'] } });
  write('data/rural.ts', 'export const rural = 23;');
  write('entry.ts', `import { base } from '@fixtures/metrics';
    import { city } from '@fixtures/metrics/rates/city';
    import { rural } from '#local/rural';
    export function rate() { return base + city + rural; }`);
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '41');
  assert.equal(rustResult(dir, write, ['@fixtures/metrics']), expected);
});

test('package target arrays preserve Node blocking, configuration errors and missing targets', t => {
  const { dir, run, descriptor, write, pkg } = fixture(t);
  write(pkg + 'fallback.ts', 'export function rate() { return 11; }');
  for (const [entry, code, error] of [
    [{ browser: [], default: './fallback.ts' }, 'ERR_PACKAGE_PATH_NOT_EXPORTED', /cannot find module|blocks this subpath/iu],
    [['../bad.ts', null], 'ERR_PACKAGE_PATH_NOT_EXPORTED', /cannot find module|blocks this subpath/iu],
    [[null, '../bad.ts'], 'ERR_INVALID_PACKAGE_TARGET', /cannot find module|invalid package target/iu],
    [[{ 1: './invalid.ts' }, './fallback.ts'], 'ERR_INVALID_PACKAGE_CONFIG', /numeric package conditions/iu],
    [['./missing.ts', './fallback.ts'], 'ERR_MODULE_NOT_FOUND', /selected package target source is missing/iu],
  ]) {
    descriptor({ './rates': entry });
    assert.equal(nodeResult(dir, '@fixtures/metrics/rates'), code);
    assert.throws(run, error);
  }
  write('entry.ts', "export { rate } from '#private';");
  write('package.json', { type: 'module', imports: { '#private': ['missing-fixture-dependency', './local.ts'] } });
  write('local.ts', 'export function rate() { return 11; }');
  assert.equal(nodeResult(dir, '#private'), 'ERR_MODULE_NOT_FOUND');
  assert.throws(() => analyzeFile(join(dir, 'entry.ts'), join(dir, 'tsconfig.json'), {
    allowPackages: ['missing-fixture-dependency'],
  }), /package is not installed within the selected project/iu);
});

test('external private imports match Node through two allowlisted packages and nested exports', t => {
  const { dir, run, descriptor, write, pkg } = fixture(t);
  write('package.json', { type: 'module', imports: {
    '#metrics/*': { browser: '@fixtures/metrics/*', default: './fallback.ts' },
  } });
  write('entry.ts', "export { rate } from '#metrics/rates';");
  descriptor({ './rates': { import: './src/rates.ts' } }, { imports: { '#scale': '@fixtures/scale' } });
  write(pkg + 'src/rates.ts', "import { scale } from '#scale'; export function rate() { return 3 * scale; }");
  // The map belongs to metrics/package.json, even though its caller lives in src.
  for (const [prefix, scale] of [['', 4], [pkg, 7], [pkg + 'src/', 10]]) {
    const dep = prefix + 'node_modules/@fixtures/scale/';
    write(dep + 'package.json', { name: '@fixtures/scale', type: 'module', exports: { browser: './value.ts' } });
    write(dep + 'value.ts', 'export const scale = ' + scale + ';');
  }
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '21');
  assert.throws(() => run(false), /private import requires --allow-package @fixtures\/metrics/);
  assert.throws(run, /private import requires --allow-package @fixtures\/scale/);
  assert.equal(rustResult(dir, write, ['@fixtures/metrics', '@fixtures/scale']), expected);
});

test('external private imports reject blocked exports, missing files and divergent checker targets', t => {
  const { dir, run, descriptor, write, pkg } = fixture(t);
  write('package.json', { type: 'module', imports: { '#rates': ['@fixtures/metrics/rates', './fallback.ts'] } });
  write('entry.ts', "export { rate } from '#rates';");
  write('fallback.ts', 'export function rate() { return 99; }');
  write(pkg + 'runtime.ts', 'export function rate() { return 13; }');
  write(pkg + 'types.d.ts', 'export declare function rate(): number;');
  for (const [branch, result, diagnostic] of [
    [null, 'ERR_PACKAGE_PATH_NOT_EXPORTED', /blocks this subpath/],
    ['./missing.ts', 'ERR_MODULE_NOT_FOUND', /selected package target source is missing/],
    ['./runtime.ts', '13', /checker and runtime package targets differ/],
  ]) {
    descriptor({ './rates': { types: './types.d.ts', browser: branch } });
    assert.equal(nodeResult(dir, './entry.ts'), result);
    assert.throws(run, diagnostic);
  }
});

test('private self-references use the project exports before a same-name installation', t => {
  const { dir, write, pkg, run } = fixture(t);
  write('package.json', {
    name: '@fixtures/metrics', type: 'module',
    imports: { '#base': '@fixtures/metrics', '#rates/*': '@fixtures/metrics/rates/*' },
    exports: { '.': './base.ts', './rates/*': { browser: './local/*.ts', default: './fallback.ts' } },
  });
  write('entry.ts', `import { base } from '#base';
    import { city } from '#rates/city';
    export function rate() { return base + city; }`);
  write('base.ts', 'export const base = 5;');
  write('local/city.ts', 'export const city = 18;');
  write(pkg + 'package.json', { name: '@fixtures/metrics', type: 'module',
    exports: { '.': './duplicate.ts', './rates/city': './duplicate.ts' } });
  write(pkg + 'duplicate.ts', 'export const base = 41; export const city = 82;');
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '23');
  assert.equal(rustResult(dir, write, []), expected);
  write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', customConditions: ['browser'], resolvePackageJsonExports: false },
    include: ['entry.ts'],
  });
  assert.throws(() => run(false), /package exports requires Bundler module resolution with the package metadata enabled/);
});

test('private self-references retain the installed package scope for transitive imports', t => {
  const { dir, write, descriptor, pkg, run } = fixture(t);
  write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', allowImportingTsExtensions: true, noEmit: true },
    include: ['entry.ts'],
  });
  descriptor({ './rates': './rates.ts', './value': './value.ts' }, { imports: { '#value': '@fixtures/metrics/value' } });
  write(pkg + 'rates.ts', "import { value } from '#value'; export function rate() { return 2 * value; }");
  write(pkg + 'value.ts', "export { value } from './data.ts';");
  write(pkg + 'data.ts', 'export const value = 9;');
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '18');
  assert.equal(rustResult(dir, write, ['@fixtures/metrics']), expected);
  write(pkg + 'value.ts', "export { value } from '../../../outside.ts';");
  write('outside.ts', 'export const value = 100;');
  assert.equal(nodeResult(dir, './entry.ts'), '200');
  assert.throws(run, /package dependency escapes the allowed package/);
});

test('private self-references do not fall through blocked, missing or mismatched exports', t => {
  const { dir, write, run, pkg } = fixture(t);
  write('entry.ts', "export { rate } from '#rates';");
  write('local.ts', 'export function rate() { return 35; }');
  write('types.d.ts', 'export declare function rate(): number;');
  write(pkg + 'browser.ts', 'export function rate() { return 71; }');
  const metadata = { name: '@fixtures/metrics', type: 'module', imports: { '#rates': '@fixtures/metrics/rates' } };
  for (const [branch, result, diagnostic] of [
    [null, 'ERR_PACKAGE_PATH_NOT_EXPORTED', /blocks this subpath/],
    ['./missing.ts', 'ERR_MODULE_NOT_FOUND', /selected package target source is missing/],
    ['./local.ts', '35', /checker and runtime package targets differ/],
  ]) {
    write('package.json', { ...metadata, exports: { './rates': { types: './types.d.ts', browser: branch } } });
    assert.equal(nodeResult(dir, './entry.ts'), result);
    assert.throws(run, diagnostic);
  }
  // Without an exports map a matching name alone does not make the import local.
  write('package.json', metadata);
  assert.equal(nodeResult(dir, './entry.ts'), '71');
  assert.throws(() => run(false), /private import requires --allow-package/);
  assert.equal(rustResult(dir, write, ['@fixtures/metrics']), '71');
  write('package.json', { ...metadata, exports: null });
  assert.equal(nodeResult(dir, './entry.ts'), '71');
  assert.throws(() => run(false), /private import requires --allow-package/);
});

test('direct project self-imports use root and wildcard exports ahead of an installed copy', t => {
  const { dir, write, run, pkg } = fixture(t);
  write('package.json', {
    name: '@fixtures/metrics', type: 'module',
    exports: { '.': './base.ts', './rates/*': { browser: './local/*.ts', default: './fallback.ts' } },
  });
  write('entry.ts', `import { base } from '@fixtures/metrics';
    import { city } from '@fixtures/metrics/rates/city';
    export function rate() { return base * city; }`);
  write('base.ts', 'export const base = 6;');
  write('local/city.ts', 'export const city = 8;');
  write(pkg + 'package.json', { name: '@fixtures/metrics', type: 'module',
    exports: { '.': './duplicate.ts', './rates/city': './duplicate.ts' } });
  write(pkg + 'duplicate.ts', 'export const base = 1; export const city = 2;');
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '48');
  assert.equal(rustResult(dir, write, []), expected);
  // Explicitly allowing the package cannot change a self-reference either.
  assert.doesNotThrow(run);
  write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', customConditions: ['browser'],
      paths: { '@fixtures/metrics': ['./local/other.ts'] } }, include: ['entry.ts'],
  });
  write('local/other.ts', 'export const base = 90;');
  assert.throws(() => run(false), /checker and runtime package targets differ/);
});

test('direct installed self-imports never fall through to a nested copy', t => {
  const { dir, write, run, pkg, descriptor } = fixture(t);
  const nested = pkg + 'node_modules/@fixtures/metrics/';
  write(nested + 'package.json', { name: '@fixtures/metrics', type: 'module', exports: { './value': './value.ts' } });
  write(nested + 'value.ts', 'export const value = 300;');
  write(pkg + 'src/rates.ts', "import { value } from '@fixtures/metrics/value'; export function rate() { return value; }");
  write(pkg + 'value.ts', 'export const value = 17;');
  descriptor({ './rates': './src/rates.ts', './value': './value.ts' });
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '17');
  assert.equal(rustResult(dir, write, ['@fixtures/metrics']), expected);
  write(pkg + 'types.d.ts', 'export declare const value: number;');
  for (const [branch, result, diagnostic] of [
    [null, 'ERR_PACKAGE_PATH_NOT_EXPORTED', /blocks this subpath/],
    ['./absent.ts', 'ERR_MODULE_NOT_FOUND', /selected package target source is missing/],
    ['./value.ts', '17', /checker and runtime package targets differ/],
  ]) {
    descriptor({ './rates': './src/rates.ts', './value': { types: './types.d.ts', browser: branch } });
    assert.equal(nodeResult(dir, './entry.ts'), result);
    assert.throws(run, diagnostic);
  }
});

test('an intervening manifest stops direct self-import lookup at the nearest package boundary', t => {
  const { dir, write, run, pkg } = fixture(t);
  write('package.json', { name: '@fixtures/metrics', type: 'module', exports: { './rates': './local.ts' } });
  write('local.ts', 'export function rate() { return 1; }');
  write('entry.ts', "export { rate } from './nested/caller.ts';");
  write('tsconfig.json', {
    compilerOptions: { moduleResolution: 'Bundler', customConditions: ['browser'], allowImportingTsExtensions: true, noEmit: true },
    include: ['entry.ts'],
  });
  write('nested/package.json', { type: 'module' });
  write('nested/caller.ts', "export { rate } from '@fixtures/metrics/rates';");
  write(pkg + 'browser.ts', 'export function rate() { return 33; }');
  const expected = nodeResult(dir, './entry.ts');
  assert.equal(expected, '33');
  assert.throws(() => run(false), /bare dependency.*--allow-package/);
  assert.equal(rustResult(dir, write, ['@fixtures/metrics']), expected);
});

test('finds named exports with an exact ESM condition and validates the transitive package source', t => {
  const { run } = fixture(t);
  assert.throws(() => run(false), /bare dependency.*--allow-package/);
  const ir = run();
  assert.equal(ir.items.find(item => !item.exported).body[0].value.value.value, '7');
  assert.ok(ir.items.some(item => item.name === 'rate' && item.exported));
});

test('rejects a checker-only conditional source and a runtime JS branch', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './rates': { types: './only-types.d.ts', browser: './browser.ts' } });
  write(pkg + 'only-types.d.ts', 'export declare function rate(): number;\n');
  assert.throws(run, /checker and runtime package targets differ/);
  descriptor({ './rates': { browser: './browser.js' } });
  assert.throws(run, /not an explicit TypeScript source target/);
});

test('resolves exact project imports metadata, without trusting package side effects', t => {
  const { run, write } = fixture(t);
  write('package.json', { name: 'sandbox', type: 'module', imports: { '#private': { browser: './chosen.ts', default: './other.ts' } } });
  write('chosen.ts', 'export const limit = 15;\n');
  write('other.ts', 'export const limit = 29;\n');
  write('entry.ts', "export { limit } from '#private';\n");
  assert.deepEqual(run(false).items[0].value, { kind: 'literal', type: 'f64', value: '15' });
  write('chosen.ts', 'export const limit = 15;\nconsole.log("side effect");\n');
  // The side effect is kept: the program's `init()` runs it.
  assert.ok(run(false).items.some(item => item.name === '__tsr_load'));
});

test('rejects ESM into CommonJS metadata and legacy browser remapping', t => {
  const { run, descriptor } = fixture(t);
  descriptor({ './rates': './browser.ts' }, { type: 'commonjs' });
  assert.throws(run, /must declare an ESM type/);
  descriptor({ './rates': './browser.ts' }, { browser: { './browser.ts': './fallback.ts' } });
  assert.throws(run, /legacy browser remapping/);
});

test('does not rely on bundler extension ordering for internal package dependencies', t => {
  const { run, write, pkg } = fixture(t);
  write(pkg + 'data.js', 'export const SEVEN = 100;\n');
  assert.throws(run, /ambiguous extensionless package dependency/);
});

test('rejects directory export targets even when TypeScript accepts declarations', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './rates': { types: './only-types.d.ts', browser: './directory.ts' } });
  write(pkg + 'only-types.d.ts', 'export declare function rate(): number;\n');
  write(pkg + 'directory.ts/contents.txt', 'not an implementation');
  assert.throws(run, /selected package target source must be a regular file/);
});

test('does not follow package metadata symlinks outside package scope', t => {
  const { run, write, pkg } = fixture(t);
  const data = { name: '@fixtures/metrics', type: 'module', exports: { './rates': './browser.ts' } };
  const manifest = write(pkg + 'package.json', data);
  const foreign = write('foreign-package.json', data);
  unlinkSync(manifest);
  try {
    symlinkSync(foreign, manifest, 'file');
  } catch (error) {
    if (error.code === 'EPERM' && process.platform === 'win32') {
      t.skip('Windows symlink creation is not enabled');
      return;
    }
    throw error;
  }
  assert.throws(run, /package metadata escapes its package directory/);
});

test('selects exact entries, longest prefixes, then longest suffixes in export patterns', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({
    './*': './missing/*.ts',
    './api/*': './missing/*.ts',
    './api/*.js': { browser: './src/*/rate*.ts', default: './missing/*.ts' },
    './api/literal.js': './exact.ts',
  });
  write(pkg + 'src/zone/north/ratezone/north.ts', 'export const rate = 19;');
  write(pkg + 'exact.ts', 'export const rate = 37;');
  write('entry.ts', "export { rate } from '@fixtures/metrics/api/zone/north.js';");
  assert.equal(run().items[0].value.value, '19');
  write('entry.ts', "export { rate } from '@fixtures/metrics/api/literal.js';");
  assert.equal(run().items[0].value.value, '37');
});

test('a null pattern or exact entry blocks wider patterns', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './*': './browser.ts', './private/*': null, './forbidden': null });
  write(pkg + 'private/secret.ts', 'export const rate = 25;');
  write('entry.ts', "export { rate } from '@fixtures/metrics/private/secret';");
  assert.throws(run, /cannot find module|package map blocks this subpath/i);
  write('entry.ts', "export { rate } from '@fixtures/metrics/forbidden';");
  assert.throws(run, /cannot find module|package map blocks this subpath/i);
});

test('rejects wildcard targets when TypeScript and the runtime select different implementations', t => {
  const { run, descriptor, write, pkg } = fixture(t);
  descriptor({ './*': { types: './types/*.d.ts', browser: './src/*.ts' } });
  write(pkg + 'types/rates.d.ts', 'export declare const rate: number;');
  write(pkg + 'src/rates.ts', 'export const rate = 19;');
  assert.throws(run, /checker and runtime package targets differ/);
});

test('a paths alias gives the source of a self-import whose export is built JavaScript', t => {
  const { write } = fixture(t);
  const rates = target => write('package.json', { name: '@fixtures/app', type: 'module', exports: { './rates': target } });
  write('src/rates.ts', 'export const rate = 6;');
  write('dist/rates.mjs', 'export const rate = 6;');
  write('other.ts', 'export const rate = 7;');
  const project = paths => write('tsconfig.json', {
    compilerOptions: { module: 'Preserve', moduleResolution: 'Bundler', paths }, include: ['entry.ts'],
  });
  const input = write('entry.ts', "import { rate } from '@fixtures/app/rates'; export function twice(): number { return rate * 2; }");
  const run = paths => analyzeFile(input, project(paths), {});
  const alias = { '@fixtures/app/rates': ['./src/rates.ts'] };
  rates('./dist/rates.mjs');
  assert.equal(run(alias).items.length > 0, true);
  // An export of TypeScript source is what runs: an alias of another file disagrees with it.
  rates('./other.ts');
  assert.throws(() => run(alias), /checker and runtime package targets differ/);
  rates('./dist/rates.mjs');
  assert.throws(() => run({}));
});

test('a paths alias gives the source of a private import whose target is built JavaScript', t => {
  const { write } = fixture(t);
  const rates = target => write('package.json', { name: '@fixtures/app', type: 'module', imports: { '#rates': target } });
  write('src/rates.ts', 'export const rate = 6;');
  write('other.ts', 'export const rate = 7;');
  const project = paths => write('tsconfig.json', {
    compilerOptions: { module: 'Preserve', moduleResolution: 'Bundler', paths }, include: ['entry.ts'],
  });
  const alias = { '#rates': ['./src/rates.ts'] };
  for (const source of ["import { rate } from '#rates'; export function twice(): number { return rate * 2; }",
    "export async function twice(): Promise<number> { return (await import('#rates')).rate * 2; }"]) {
    const input = write('entry.ts', source);
    const run = paths => analyzeFile(input, project(paths), {});
    rates({ types: './dist/rates.d.ts', import: './dist/rates.mjs', require: './dist/rates.cjs' });
    assert.equal(run(alias).items.length > 0, true);
    // (A target of TypeScript source is what runs, and a blocked or missing one stops resolution.)
    rates('./other.ts');
    assert.throws(() => run(alias), /checker and runtime package targets differ/);
    rates(null);
    assert.throws(() => run(alias), /package map blocks this subpath/);
    rates('./dist/rates.mjs');
    assert.throws(() => run({}));
  }
});
