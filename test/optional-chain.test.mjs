import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-optional-chain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

const SOURCE = `
interface Inner { label?: string; size: number; tags: string[] }
interface Outer { inner?: Inner; name: string }
const TABLE: Record<string, Inner> = { a: { label: 'A  ', size: 1, tags: ['x', 'y'] }, b: { size: 2, tags: [] } };
function find(key: string): Outer | undefined {
  if (key === '') return undefined;
  const inner = TABLE[key];
  return { name: key, ...(inner ? { inner } : {}) };
}
export function demo(key: string, words: string[] | undefined): string {
  const outer = find(key);
  return [
    outer?.inner?.label ?? '-', String(outer?.inner?.size ?? -1), outer?.inner?.tags[0] ?? '!',
    outer?.name.toUpperCase() ?? '?', String(words?.length ?? 0), words?.[1] ?? 'none',
    TABLE[key]?.label?.trim() ?? '', String(outer?.inner?.tags.length),
    String(key === 'a' ? null : (words?.length ?? null)), \`\${words?.[0] ?? null}\`,
  ].join('|');
}
`;

const CASES = [['a', ['one', 'two']], ['b', undefined], ['', ['one']], ['zz', undefined]];

test('optional chains test their base once and match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const lines = CASES.map(([key, words]) => js.demo(key, words));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn t(s: &str) -> Vec<u16> { s.encode_utf16().collect() }',
    'fn main() {',
    ...CASES.map(([key, words]) => `    println!("{}", String::from_utf16(&generated::demo(t(${JSON.stringify(key)}), ${
      words ? `Some(vec![${words.map(w => `t(${JSON.stringify(w)})`).join(', ')}])` : 'None'})).unwrap());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});
