// Runs the `ts-to-rust` command line for a test. By default it runs in this process
// (src/cli.mjs), which saves starting Node and loading TypeScript for every conversion and
// reuses the parsed lib files; TS_TO_RUST_TEST_CLI=1 spawns bin/ts-to-rust.mjs instead. Either
// way the result has the shape of `spawnSync`'s: `{ status, stdout, stderr }`.
//
// Tests of the command line itself (its process, exit code and streams) spawn it directly.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCli } from '../../src/cli.mjs';

export const cli = fileURLToPath(new URL('../../bin/ts-to-rust.mjs', import.meta.url));
export const spawned = process.env.TS_TO_RUST_TEST_CLI === '1';

// `args` are the command line's arguments (without the program), relative paths against `cwd`.
// Most tests read the whole program from the output: they get it as one file, as the compiler writes it
// (`--no-format`), which saves starting `rustfmt` for each conversion.
export function frontEnd(cwd, given, { timeout = 300_000, files = false } = {}) {
  const args = files || !given.includes('--output') ? given : [...given, '--single-file', '--no-format'];
  if (spawned) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  // The conversion is synchronous, so no other test runs while the directory is changed.
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    return runCli(args);
  } finally {
    process.chdir(previous);
  }
}
