#!/usr/bin/env node
// Runs the Node test files in parallel.
//
//   node scripts/test.mjs                      every test file
//   node scripts/test.mjs --changed [base]     the test files changed since `base` (default
//                                              origin/main), plus files whose name matches a
//                                              changed source file, plus the core set below
//   node scripts/test.mjs <name|file>...       the named files (`classes` = test/classes.test.mjs)
//   node scripts/test.mjs --shard 1/4          every fourth test file (CI splits the run so)
//
// --jobs N sets how many files run at once (default: a third of the CPUs, at least 2; the
// TS_TO_RUST_TEST_JOBS environment variable also sets it). Each file builds and runs Rust, so
// more than that mostly waits on the linker.
//
// Conversions run the front end inside each test process (test/support/front-end.mjs);
// TS_TO_RUST_TEST_CLI=1 spawns bin/ts-to-rust.mjs for each instead.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
const testDir = join(repository, 'test');
const all = readdirSync(testDir).filter(name => name.endsWith('.test.mjs')).sort();

// Files that cover the whole pipeline: a change anywhere can break them, so --changed always
// runs them.
const CORE = ['translator', 'examples', 'interop', 'interop-runtime', 'async', 'classes', 'dynamic-values', 'host-apis'];

const args = process.argv.slice(2);
let jobs = Number(process.env.TS_TO_RUST_TEST_JOBS) || Math.max(2, Math.floor(availableParallelism() / 3));
let changed;
let shard;
const named = [];
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === '--jobs') jobs = Number(args[++index]);
  else if (arg === '--shard') shard = args[++index];
  else if (arg === '--changed') changed = args[index + 1] && !args[index + 1].startsWith('-') && !isTestName(args[index + 1])
    ? args[++index] : 'origin/main';
  else named.push(arg);
}
if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs needs a positive whole number');
const [part, parts] = shard === undefined ? [1, 1] : (/^(\d+)\/(\d+)$/u.exec(shard)?.slice(1).map(Number) ?? []);
if (!(part >= 1 && part <= parts)) throw new Error('--shard needs a part and a count, such as 1/2');

function isTestName(arg) {
  return all.includes(fileOf(arg));
}

function fileOf(arg) {
  const name = basename(arg);
  return name.endsWith('.test.mjs') ? name : `${name}.test.mjs`;
}

function git(...gitArgs) {
  const result = spawnSync('git', gitArgs, { cwd: repository, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(' ')} failed: ${result.stderr}`);
  return result.stdout.split('\n').map(line => line.trim()).filter(Boolean);
}

let files;
if (changed !== undefined) {
  // Committed changes since the merge base, plus uncommitted and untracked ones.
  const base = git('merge-base', changed, 'HEAD')[0];
  const paths = new Set([...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')]);
  const selected = new Set(CORE.map(fileOf));
  for (const path of paths) {
    if (path.startsWith('test/') && path.endsWith('.test.mjs')) selected.add(basename(path));
    // `src/regexp.mjs` or `native/src/emitter/regexp.rs` also selects `test/regexp*.test.mjs`.
    const stem = basename(path).replace(/\.[^.]+$/u, '');
    if (stem.length > 3) for (const name of all) if (name.startsWith(stem)) selected.add(name);
  }
  files = all.filter(name => selected.has(name));
} else if (named.length) {
  files = named.map(fileOf);
  for (const name of files) if (!all.includes(name)) throw new Error(`no test file test/${name}`);
} else {
  files = all;
}
files = files.filter((_, index) => index % parts === part - 1);
files = files.filter(name => existsSync(join(testDir, name))).map(name => join('test', name));

// Build the native emitter once, so each conversion runs it directly instead of `cargo run`
// (which costs a Cargo start and, with files in parallel, waits on the target directory's lock).
// TS_TO_RUST_TEST_EMITTER names an emitter to use instead.
const env = { ...process.env };
if (!env.TS_TO_RUST_TEST_EMITTER) {
  const build = spawnSync('cargo', ['build', '--quiet', '--locked', '--bin', 'ts-to-rust-emit'], { cwd: repository, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
  env.TS_TO_RUST_TEST_EMITTER = join(repository, 'target', 'debug', process.platform === 'win32' ? 'ts-to-rust-emit.exe' : 'ts-to-rust-emit');
}

console.log(`${files.length} test file(s), ${jobs} at a time${env.TS_TO_RUST_TEST_CLI === '1' ? ', conversions through the command line' : ''}`);
const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${jobs}`, ...files],
  { cwd: repository, stdio: 'inherit', env });
process.exit(result.status ?? 1);
