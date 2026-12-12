import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

// Run in a detached checkout of the exact main push. Release run 1 was v0.1.0.
// Failed pushes can leave gaps. A rerun keeps its original number and timestamp.
const run = Number(process.argv[2]);
assert(Number.isSafeInteger(run) && run > 1, 'expected a release workflow run number after v0.1.0');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'use a detached release checkout');
assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'dirty checkout');
const source = git('rev-parse', 'HEAD');
assert.equal(source, process.argv[3], 'checkout does not match the push');
const version = '0.1.' + (run - 1);
const pkg = JSON.parse(readFileSync('package.json'));
const lock = JSON.parse(readFileSync('package-lock.json'));
assert.equal(pkg.name, 'ts-to-rust');
for (const meta of [pkg, lock, lock.packages['']]) {
  assert.equal(meta.version, '0.1.0', 'review the release series before changing its base');
  meta.version = version;
}
for (const file of ['Cargo.toml', 'Cargo.lock']) {
  const content = readFileSync(file, 'utf8');
  const entry = 'name = "ts-to-rust"\nversion = "0.1.0"';
  assert.equal(content.split(entry).length, 2, file + ' must contain exactly one matching package');
  writeFileSync(file, content.replace(entry, entry.replace('0.1.0', version)));
}
writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const index = changelog.indexOf('\n## ');
assert(index > 0 && !changelog.includes('\n## ' + version + '\n'), 'invalid or duplicate release heading');
const before = process.argv[4];
assert(/^[a-f0-9]{40}$/u.test(before), 'expected the previous main revision');
const changes = git('log', '--format=- %s (%h)', before + '..' + source);
const notes = (changes ? changes + '\n\n' : '') + 'Built from main commit ' + source + '.';
writeFileSync(process.argv[5], notes + '\n');
writeFileSync('CHANGELOG.md', changelog.slice(0, index) + '\n## ' + version + '\n\n' + notes + '\n' + changelog.slice(index));
git('add', '--', 'Cargo.toml', 'Cargo.lock', 'package.json', 'package-lock.json', 'CHANGELOG.md');
process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = git('show', '-s', '--format=%cI', source);
git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
  'commit', '-m', 'Release ts-to-rust ' + version);
console.log(version);
