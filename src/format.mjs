// The lines of the files a conversion wrote, set by the `rustfmt` every Rust toolchain has, under the
// settings of the project they are in (`rustfmt.toml`). It changes how the code is laid out and nothing
// else, so a conversion is complete without it: where there is no `rustfmt`, the files stay as written and
// the command line says so (`NO_RUSTFMT`).
import { spawn, spawnSync } from 'node:child_process';

const ARGUMENTS = ['--edition', '2024', '--quiet'];
const OPTIONS = { stdio: 'ignore', windowsHide: true };
// What one command may be given: Windows takes lines of 32,767 characters.
const LONGEST_LINE = 24_000;

export const NO_RUSTFMT = 'note: the lines are as the compiler writes them, as `rustfmt` is not installed (rustup component add rustfmt); --no-format leaves this note out.\n';

// Whether there is a `rustfmt`: rustup has a program of that name for toolchains without it too.
const installed = () => spawnSync('rustfmt', ['--version'], OPTIONS).status === 0;

// Formats the program whose output is `path`, with the files that it names. Whether there is a `rustfmt`.
export function formatRust(path) {
  return spawnSync('rustfmt', [...ARGUMENTS, path], { ...OPTIONS, timeout: 300_000 }).status === 0 || installed();
}

// Formats the programs of many outputs, `jobs` commands at a time. Whether there is a `rustfmt`.
export async function formatAll(paths, jobs) {
  if (!paths.length) return true;
  if (!installed()) return false;
  const share = Math.ceil(paths.length / jobs);
  const groups = [];
  for (const path of paths) {
    const group = groups.at(-1);
    if (group && group.paths.length < share && group.length + path.length < LONGEST_LINE) {
      group.paths.push(path);
      group.length += path.length + 3;
    } else groups.push({ paths: [path], length: path.length });
  }
  const next = async () => {
    for (let group; (group = groups.shift());) {
      await new Promise(done => spawn('rustfmt', [...ARGUMENTS, ...group.paths], OPTIONS).on('error', done).on('close', done));
    }
  };
  await Promise.all(Array.from({ length: jobs }, next));
  return true;
}
