// Selecting JavaScript packages compiled from source (--compile-package): a package imported by
// a dependency of the input, and a project given with forward slashes (as tools pass it on
// Windows).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { analyzeFile } from '../src/transpile.mjs';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/js-packages/', import.meta.url));
const require = createRequire(import.meta.url);

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-select-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'node_modules', 'shapes'), { recursive: true });
  cpSync(join(fixtures, 'shapes'), join(root, 'node_modules', 'shapes'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022',
    module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src/*.ts'] }));
  // Only the helper imports the package; the entry imports the helper.
  writeFileSync(join(root, 'src', 'shapes-helper.ts'), [
    "import { Circle, Registry, label } from 'shapes';",
    'export function summary(radius: number): string {',
    '  const registry = new Registry();',
    '  registry.add(new Circle(radius));',
    "  return label('r', 4) + ' ' + registry.total() + ' ' + registry.count('round');",
    '}',
  ].join('\n'));
  writeFileSync(join(root, 'src', 'entry.ts'), [
    "import { summary } from './shapes-helper';",
    "export function main(): string { return summary(2) + ' | ' + summary(0.5); }",
  ].join('\n'));
  return root;
}

test('a package imported only by a dependency of the input keeps what the dependency imports', async t => {
  const root = project(t);
  await build({ absWorkingDir: root, entryPoints: ['src/entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  };
  run(process.execPath, [cli, '--project', 'tsconfig.json', '--compile-package', 'shapes', '--input', 'src/entry.ts',
    '--output', 'generated.rs', ...(emitter ? ['--emitter', emitter] : [])]);
  writeFileSync(join(root, 'main.rs'), [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() { println!("{}", String::from_utf16(&generated::main()).unwrap()); }',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]);
  assert.equal(run(executable, []).trim(), expected);
});

test('the package search stops at a project root written with forward slashes', t => {
  const root = project(t).replaceAll('\\', '/');
  const ir = analyzeFile(root + '/src/entry.ts', root + '/tsconfig.json', { compilePackages: ['shapes'] });
  assert.ok(ir.items.some(item => item.kind === 'function' && item.name === 'main'));
  // Without the package selected, the bare dependency of the helper still fails closed.
  assert.throws(() => analyzeFile(root + '/src/entry.ts', root + '/tsconfig.json'),
    /bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package: shapes/u);
});
