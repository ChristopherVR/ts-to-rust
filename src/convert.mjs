// One conversion as a library call: TypeScript in, a Rust module (and its Cargo dependency list)
// out. The command line (src/cli.mjs, bin/ts-to-rust.mjs) and the test helpers call it.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeFile } from './transpile.mjs';
import { describeLiterals } from './literal-properties.mjs';
import { checkFiles, removeEarlier, splitProgram } from './layout.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const maximumBytes = 16 * 1024 * 1024;

// The emitter: `explicit` (--emitter), else the installed `ts-to-rust` binary that runs this
// front end (TS_TO_RUST_EMITTER, its `emit` command), else `cargo run` in this repository.
export function emitNative(ir, explicit) {
  const input = JSON.stringify(ir);
  if (Buffer.byteLength(input) > maximumBytes) throw new Error('Compiler input exceeds the intermediate representation limit.');
  const target = resolve(root, 'target');
  const host = !explicit && process.env.TS_TO_RUST_EMITTER;
  const executable = explicit ? resolve(explicit) : host;
  const options = { encoding: 'utf8', timeout: 120000, maxBuffer: maximumBytes, windowsHide: true };
  const result = executable
    ? spawnSync(executable, host ? ['emit'] : [], { ...options, input })
    : spawnSync('cargo', ['run', '--quiet', '--locked', '--manifest-path', resolve(root, 'Cargo.toml'),
        '--target-dir', target, '--bin', 'ts-to-rust-emit'], { ...options, input, cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || 'Native Rust emission failed.');
  if (!result.stdout?.trim()) throw new Error('The native emitter returned no Rust source.');
  return result.stdout;
}

export function writeAtomically(output, content) {
  const temp = resolve(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, output);
  } finally {
    try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

// Converts `input` to `output` (a `.rs` path), relative paths against the current directory, as
// `ts-to-rust --input ... --output ...` does. Throws an Error whose message is what the command
// line prints. Nothing is written when the conversion fails. `singleFile` writes the output alone, and
// `besides: false` leaves what an earlier conversion wrote beside it.
export function convert({ input, output, project, emitter, allowPackages, compilePackages, packageSources,
  interopPackages, builtinPackages, isolatedExports = false, virtualClock = false, singleFile = false, besides = true, target: platform = 'node' }) {
  let ir;
  let rust;
  try {
    ir = analyzeFile(resolve(input), project && resolve(project), { allowPackages, compilePackages, packageSources,
      interopPackages, builtinPackages, isolatedExports, target: platform,
      // (Tests split the one file themselves, for the crate they build: test/support/host.mjs.)
      sourceFiles: !singleFile || process.env.TS_TO_RUST_TEST_SPLIT === '1' });
    // Timers on a virtual clock, for deterministic tests (docs/language/async.md#timers).
    if (virtualClock) ir.virtualclock = true;
    rust = emitNative(ir, emitter);
  } catch (error) {
    // (A stack overflow is retried with a larger stack: its error is passed on as it is.)
    if (!(error instanceof RangeError)) error.message = describeLiterals(error.message);
    throw error;
  }
  const target = resolve(output);
  // Its other source files and the runtime it uses go into files of their own (src/layout.mjs).
  const { code, files } = singleFile ? { code: rust, files: new Map() } : splitProgram(rust, basename(target, '.rs'));
  checkFiles(target, files);
  // The Cargo dependencies the generated module needs (interop mode, host APIs), beside it.
  const dependencies = target.replace(/\.rs$/u, '.deps.toml');
  const manifest = cargoDependencies(rust, basename(target));
  if (manifest) writeAtomically(dependencies, manifest);
  else if (existsSync(dependencies)) unlinkSync(dependencies);
  for (const [path, text] of files) {
    const file = resolve(dirname(target), basename(target, '.rs'), path);
    mkdirSync(dirname(file), { recursive: true });
    writeAtomically(file, text);
  }
  writeAtomically(target, code);
  if (besides) removeEarlier(target, files);
  return rust;
}

// The targets a dependency line may name, with their sections in `.deps.toml`.
const TARGETS = [
  [undefined, '[dependencies]'],
  ['not wasm32', `[target.'cfg(not(target_arch = "wasm32"))'.dependencies]`],
  ['wasm32', `[target.'cfg(target_arch = "wasm32")'.dependencies]`],
  ['unix', "[target.'cfg(unix)'.dependencies]"],
  ['windows', "[target.'cfg(windows)'.dependencies]"],
];

// The `.deps.toml` of a generated module named `name`: the Cargo dependencies its
// `// Cargo dependency:` lines (after its first line) name, or undefined when it has none. A
// line naming a target (`// Cargo dependency (wasm32): ...`, `(not wasm32)`, `(unix)`,
// `(windows)`) is a dependency of those targets only.
export function cargoDependencies(rust, name) {
  const found = new Map(TARGETS.map(([target]) => [target, []]));
  for (const line of rust.split('\n').slice(1)) {
    const match = /^\/\/ Cargo dependency(?: \((wasm32|not wasm32|unix|windows)\))?: (.*)$/u.exec(line);
    if (!match) break;
    found.get(match[1]).push(match[2]);
  }
  const sections = TARGETS.filter(([target]) => found.get(target).length)
    .map(([target, section]) => `${section}\n${found.get(target).join('\n')}\n`);
  return sections.length ? `# Cargo dependencies of ${name}.\n${sections.join('\n')}` : undefined;
}
