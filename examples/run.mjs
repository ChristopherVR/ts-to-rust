#!/usr/bin/env node
// Converts an example's TypeScript to Rust, builds its Rust host crate (release), runs the same
// program under Node and as native code, and requires identical standard output.
//
//   node examples/run.mjs <example>... [--verify] [--bench]
//
// --verify  convert into a temporary file and require it to equal the committed generated/ module
//           instead of overwriting it (what the test suite does).
// --bench   pass `--bench` to both programs; timings go to standard error and are printed side by side.
// --system-alloc  build the Rust hosts with the system allocator instead of mimalloc (the default
//           `mimalloc` feature of every host crate), for comparing the two.
//
// Every host crate builds into the shared examples/target directory.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, '../bin/ts-to-rust.mjs');
const target = join(here, 'target');

// name -> entry (compiled), generated module, extra compiler flags, program arguments.
export const EXAMPLES = {
  'text-stats': { entry: 'ts/text-stats.ts', output: 'generated/text_stats.rs', args: ['sample.txt'] },
  checksums: { entry: 'ts/checksums.ts', output: 'generated/checksums.rs', args: [] },
  inventory: { entry: 'ts/inventory.ts', output: 'generated/inventory.rs', args: [] },
  'async-pipeline': { entry: 'ts/pipeline.ts', output: 'generated/pipeline.rs', args: [] },
  'xml-build': { entry: 'ts/package-parts.ts', output: 'generated/package_parts.rs', flags: ['--compile-package', '@xmldom/xmldom'], args: [] },
  parallel: { entry: 'ts/mandelbrot.ts', output: 'generated/mandelbrot.rs', args: [] },
  'interop-docx': { entry: 'ts/docx-summary.ts', output: 'generated/docx_summary.rs',
    flags: ['--interop-package', 'jszip', '--interop-package', '@xmldom/xmldom'], args: [] },
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with ${result.status}\n${result.stderr}${result.stdout}`);
  }
  return result;
}

// An example that compiles npm packages from source has its own package.json, so the packages
// are installed inside its project (the compiler does not look outside the tsconfig's folder).
function install(dir) {
  if (!existsSync(join(dir, 'package.json')) || existsSync(join(dir, 'node_modules'))) return;
  run('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: dir, shell: process.platform === 'win32' });
}

export function convert(name, { verify = false } = {}) {
  const example = EXAMPLES[name];
  const dir = join(here, name);
  install(dir);
  const committed = join(dir, example.output);
  const scratch = verify ? mkdtempSync(join(tmpdir(), 'tsr-example-')) : undefined;
  const output = scratch ? join(scratch, basename(example.output)) : committed;
  mkdirSync(dirname(output), { recursive: true });
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  try {
    run(process.execPath, [cli, '--project', join(dir, 'tsconfig.json'), '--input', join(dir, example.entry),
      '--output', output, ...(example.flags ?? []), ...(emitter ? ['--emitter', emitter] : [])], { cwd: dir });
    const text = path => readFileSync(path, 'utf8').replace(/\r\n/gu, '\n');
    // The program, and the files of the runtime it uses.
    const files = path => {
      const runtime = path.replace(/\.rs$/u, '/runtime');
      const names = existsSync(runtime) ? readdirSync(runtime).sort() : [];
      return [['', text(path)], ...names.map(name => [name, text(join(runtime, name))])];
    };
    if (verify && !isDeepStrictEqual(files(output), files(committed))) {
      throw new Error(`${name}/${example.output} is out of date: run node examples/run.mjs ${name}`);
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export function buildHost(name, { systemAlloc = false } = {}) {
  const manifest = join(here, name, 'rust', 'Cargo.toml');
  const into = systemAlloc ? join(target, 'system-alloc') : target;
  run('cargo', ['build', '--quiet', '--release', '--manifest-path', manifest, '--target-dir', into,
    ...(systemAlloc ? ['--no-default-features'] : [])]);
  const crate = /^name\s*=\s*"([^"]+)"/mu.exec(readFileSync(manifest, 'utf8'))[1];
  return join(into, 'release', process.platform === 'win32' ? `${crate}.exe` : crate);
}

export async function buildNode(name) {
  const outfile = join(target, 'node', `${name}.cjs`);
  await build({ entryPoints: [join(here, name, 'ts', 'main.ts')], outfile, bundle: true, platform: 'node',
    format: 'cjs', target: 'node22', logLevel: 'silent' });
  return outfile;
}

// Runs both programs and returns their outputs; throws when standard output differs.
export async function compare(name, { verify = false, bench = false, systemAlloc = false } = {}) {
  convert(name, { verify });
  const executable = buildHost(name, { systemAlloc });
  const script = await buildNode(name);
  const args = [...EXAMPLES[name].args, ...(bench ? ['--bench'] : [])];
  const cwd = join(here, name);
  const node = run(process.execPath, [script, ...args], { cwd });
  const rust = run(executable, args, { cwd });
  const normalize = text => text.replace(/\r\n/gu, '\n');
  if (normalize(node.stdout) !== normalize(rust.stdout)) {
    throw new Error(`${name}: outputs differ\n--- node\n${node.stdout}\n--- rust\n${rust.stdout}`);
  }
  return { stdout: normalize(node.stdout), nodeTimes: node.stderr, rustTimes: rust.stderr };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = new Set(process.argv.slice(2).filter(arg => arg.startsWith('--')));
  const names = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  for (const name of names.length ? names : Object.keys(EXAMPLES)) {
    if (!EXAMPLES[name]) throw new Error(`unknown example ${name}; known: ${Object.keys(EXAMPLES).join(', ')}`);
    const systemAlloc = flags.has('--system-alloc');
    const result = await compare(name, { verify: flags.has('--verify'), bench: flags.has('--bench'), systemAlloc });
    process.stdout.write(`== ${name}: Node and Rust output identical\n${result.stdout}`);
    if (result.nodeTimes) process.stdout.write(`-- node\n${result.nodeTimes}`);
    if (result.rustTimes) process.stdout.write(`-- rust (${systemAlloc ? 'system allocator' : 'mimalloc'})\n${result.rustTimes}`);
  }
}
