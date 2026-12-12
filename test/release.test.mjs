import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('release numbers follow main pushes and retries recreate the same commit', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'tsr-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (command, ...args) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => run('git', ...args);
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const script = fileURLToPath(new URL('../scripts/prepare-release.mjs', import.meta.url));
  git('init', '-b', 'main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'test@example.org');
  git('config', 'core.autocrlf', 'false');
  for (const file of ['Cargo.toml', 'Cargo.lock', 'package.json', 'package-lock.json', 'CHANGELOG.md']) {
    copyFileSync(new URL('../' + file, import.meta.url), join(cwd, file));
  }
  git('add', '.');
  git('commit', '-m', 'Base');
  const before = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'First fix');
  git('commit', '--allow-empty', '-m', 'Second fix');
  const source = git('rev-parse', 'HEAD');
  const prepare = (id, sha = source, previous = before) =>
    run(process.execPath, script, String(id), sha, previous, 'notes.md');
  assert.throws(() => prepare(2), /detached release checkout/u);
  git('checkout', '--detach', source);
  assert.throws(() => prepare(2, before), /does not match/u);
  assert.equal(prepare(2), '0.1.1');
  assert.equal(git('rev-parse', 'HEAD^'), source);
  assert.equal(git('rev-parse', 'main'), source);
  const commit = git('rev-parse', 'HEAD');
  assert.match(read('notes.md'), /Second fix.*First fix/su);
  assert.ok(read('CHANGELOG.md').includes('## 0.1.1\n\n' + read('notes.md')));
  for (const file of ['Cargo.toml', 'Cargo.lock']) assert.match(read(file), /name = "ts-to-rust"\nversion = "0\.1\.1"/u);
  assert.equal(JSON.parse(read('package.json')).version, '0.1.1');
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, '0.1.1');
  git('checkout', '--detach', source);
  assert.equal(prepare(2), '0.1.1');
  assert.equal(git('rev-parse', 'HEAD'), commit);
  git('checkout', 'main');
  git('commit', '--allow-empty', '-m', 'Next push');
  git('checkout', '--detach', 'main');
  assert.equal(prepare(3, git('rev-parse', 'HEAD'), source), '0.1.2');
  assert.doesNotMatch(read('notes.md'), /First fix/u);
});
