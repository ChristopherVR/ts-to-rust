import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { bundleFrontEnd, bundlePath } from '../scripts/bundle-frontend.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));

function workspace(t) {
  const tmp = resolve(tmpdir());
  const root = mkdtempSync(join(tmp, 'ts-rust-bundle-'));
  t.after(() => {
    assert.equal(dirname(root), tmp);
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function runBundle(args, cwd) {
  const env = { ...process.env };
  delete env.TS_TO_RUST_TYPESCRIPT;
  const result = spawnSync(process.execPath, [bundlePath, ...args], { cwd, env, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  assert.ifError(result.error);
  return result;
}

test('the committed front-end bundle matches bin/ and src/ (run `npm run bundle`)', async () => {
  const committed = readFileSync(bundlePath, 'utf8').replace(/\r\n/gu, '\n');
  assert.ok(committed === await bundleFrontEnd(), 'native/frontend/ts-to-rust.mjs is stale: run `npm run bundle`');
});

test('the bundle loads the TypeScript installed beside the project', () => {
  const { status, stdout, stderr } = runBundle(['--help'], repository);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^Usage: ts-to-rust/u);
});

test('the bundle reports a missing TypeScript', t => {
  const root = workspace(t);
  const { status, stderr } = runBundle(['--input', join(root, 'a.ts'), '--output', join(root, 'a.rs')], root);
  assert.equal(status, 1);
  assert.match(stderr, /^ts-to-rust: TypeScript was not found from .* upward; install it in the project \(npm install --save-dev typescript@5\.9\.3\)/u);
});

test('the bundle rejects an unsupported TypeScript version', t => {
  const root = workspace(t);
  const typescript = join(root, 'node_modules', 'typescript');
  mkdirSync(typescript, { recursive: true });
  writeFileSync(join(typescript, 'package.json'), '{"name":"typescript","version":"5.8.2","main":"index.js"}');
  writeFileSync(join(typescript, 'index.js'), 'exports.version = "5.8.2";');
  writeFileSync(join(root, 'tsconfig.json'), '{}');
  const { status, stderr } = runBundle(['--project', join(root, 'tsconfig.json'), '--input', 'a.ts', '--output', 'a.rs'], root);
  assert.equal(status, 1);
  assert.match(stderr, /^ts-to-rust: TypeScript 5\.8\.2 at .* is not supported: this release needs >=5\.9\.0 <5\.10\.0 \(tested with 5\.9\.3\)/u);
});
