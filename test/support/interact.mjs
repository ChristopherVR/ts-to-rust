// Runs programs, writes to their input and signals them. On Unix the signal is the operating system's. Windows has no
// signals: Ctrl+C and Ctrl+Break are console control events, which reach every process of a
// console, so the program runs on a hidden one of its own (test/support/console-signal.rs).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildRustMain, dependencies, success } from './host.mjs';

export const WINDOWS = process.platform === 'win32';
const EVENTS = { SIGINT: '0', SIGBREAK: '1' };

// The launcher built into `directory` (Windows only).
export function buildLauncher(directory) {
  if (!WINDOWS) return undefined;
  const launcher = join(directory, 'console-signal.exe');
  const source = fileURLToPath(new URL('./console-signal.rs', import.meta.url));
  const built = spawnSync('rustc', ['--edition=2024', '-Dwarnings', source, '-o', launcher], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  return launcher;
}

// Runs `command`, taking each step of `steps` once the program has printed its text: `[text,
// 'SIGINT']` sends a signal, `[text, { write }]` writes to its standard input and `[text,
// { end: true }]` closes it and `[text, { alive: true }]` notes whether the program is still
// running a while later, then closes it. `input` is written first; the input is then closed,
// unless a step closes it or `open` is set. `file` instead gives the program a file as its
// input, and `env` adds environment variables. Resolves to its output, exit status, ending
// signal and the notes of `alive`.
export function interact(launcher, command, args, steps, { cwd, input, open = false, file, env } = {}) {
  const handle = file === undefined ? undefined : openSync(file, 'r');
  const options = { cwd, windowsHide: true, stdio: [handle ?? 'pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } };
  const child = launcher ? spawn(launcher, ['run', command, ...args], options) : spawn(command, args, options);
  if (handle !== undefined) closeSync(handle);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let seen = 0;
    let exited = false;
    const alive = [];
    const waiting = [...steps];
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out; waiting for ${JSON.stringify(waiting)}\n${stdout}${stderr}`));
    }, 60_000);
    const take = () => {
      while (waiting.length) {
        const [text, step] = waiting[0];
        const at = stdout.indexOf(text, seen);
        if (at < 0) return;
        seen = at + text.length;
        waiting.shift();
        if (typeof step !== 'string') {
          if (step.write !== undefined) child.stdin.write(step.write);
          if (step.end) child.stdin.end();
          // Far longer than a program takes to end once it has nothing left to do.
          if (step.alive) {
            setTimeout(() => {
              alive.push(!exited);
              child.stdin.end();
            }, 1_000);
          }
        } else if (!launcher) {
          child.kill(step);
        } else {
          const sent = spawnSync(launcher, ['send', String(child.pid), EVENTS[step]], { windowsHide: true });
          if (sent.status !== 0) reject(new Error(`could not send ${step}: ${sent.status}`));
        }
      }
    };
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk.replace(/\r\n/gu, '\n');
      take();
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin?.on('error', () => {});
    if (input !== undefined) child.stdin.write(input);
    if (!open && !steps.some(([, step]) => step.end || step.alive)) child.stdin?.end();
    child.on('error', reject);
    child.on('exit', () => { exited = true; });
    child.on('close', (status, signal) => {
      clearTimeout(timeout);
      // The notes come after the program's end when it did not stay.
      const finish = () => resolve({ stdout, stderr, status, signal, alive });
      if (alive.length < steps.filter(([, step]) => step.alive).length) setTimeout(finish, 1_100);
      else finish();
    });
  });
}

// The command that runs a program's Node.js form and the one that runs its compiled form, for
// one built in the workspace `space` (of test/support/host.mjs) from `source`, which exports
// `main` or has only module code. Returns `run(steps, options)`: both, requiring the same
// output and ending.
export async function compiledProgram(space, source) {
  const entry = /^\s*export (?:async )?function main\b/mu.test(source);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.mjs', bundle: true,
    platform: 'node', format: 'esm', logLevel: 'silent' });
  space.write('run.mjs', entry ? "import { main } from './bundle.mjs';\nawait main();\n" : "import './bundle.mjs';\n");
  success(space.compile());
  const rust = space.read('generated.rs');
  // The host layer keeps process.exitCode, where the program uses it.
  const exit = rust.includes('mod __tsr_host_process') ? '    std::process::exit(generated::__tsr_host_process::exit_status());\n' : '';
  const main = `#![deny(warnings)]
#![allow(clippy::let_unit_value)]
#[allow(dead_code, unused_imports)]
mod generated;
fn main() {
    let _ = generated::${entry ? 'main' : 'init'}();
${exit}}
`;
  const built = buildRustMain(rust, dependencies(space), main);
  const executable = join(space.root, WINDOWS ? 'program.exe' : 'program');
  copyFileSync(built, executable);
  const launcher = buildLauncher(space.root);
  return async (steps = [], options = {}) => {
    const settings = { cwd: space.root, ...options };
    const node = await interact(launcher, process.execPath, [join(space.root, 'run.mjs')], steps, settings);
    const compiled = await interact(launcher, executable, [], steps, settings);
    const seen = `${JSON.stringify(steps)}\n${compiled.stderr}${node.stderr}`;
    assert.equal(compiled.stdout, node.stdout, seen);
    assert.equal(compiled.status, node.status, seen);
    assert.equal(compiled.signal, node.signal, seen);
    assert.deepEqual(compiled.alive, node.alive, seen);
    // Node.js's result, with the compiled program's standard error.
    return { ...node, compiledStderr: compiled.stderr };
  };
}
