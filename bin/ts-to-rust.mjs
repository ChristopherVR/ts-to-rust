#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { packageCoverage } from '../src/js-lane.mjs';
import { auditProjects } from '../src/project.mjs';
import { analyzeFile } from '../src/transpile.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const projectUsage = 'Usage: ts-to-rust project --project tsconfig.json [--project ...] --report report.json [--root dir --inventory sources.json] [--emitter path] [--allow-package name]...';
const usage = 'Usage: ts-to-rust [--project tsconfig.json] [--emitter path] [--allow-package name]... [--compile-package name]... [--package-source name=dir]... [--interop-package name]... [--builtin-package builtin=package]... [--virtual-clock] --input file.ts|file.mts|file.cts --output file.rs';
const inferUsage = 'Usage: ts-to-rust infer --package name [--from dir] [--report report.json] [--builtin-package builtin=package]...';
const maximumBytes = 16 * 1024 * 1024;

// The emitter: --emitter, else the installed `ts-to-rust` binary that runs this front end
// (TS_TO_RUST_EMITTER, its `emit` command), else `cargo run` in this repository.
function emitNative(ir, explicit) {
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

function writeAtomically(output, content) {
  const temp = resolve(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, output);
  } finally {
    try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

try {
  if (process.argv[2] === 'infer') {
    // Inference coverage of an installed JavaScript package (see --compile-package).
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { package: { type: 'string' }, from: { type: 'string' }, report: { type: 'string' },
        'builtin-package': { type: 'string', multiple: true }, help: { type: 'boolean' } },
    });
    if (values.help) console.log(inferUsage);
    else {
      if (!values.package) throw new Error(inferUsage);
      const report = JSON.stringify(packageCoverage(values.package, resolve(values.from ?? '.'), { builtinPackages: values['builtin-package'] }), null, 2) + '\n';
      if (values.report) writeAtomically(resolve(values.report), report);
      else process.stdout.write(report);
    }
  } else if (process.argv[2] === 'project') {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { project: { type: 'string', multiple: true }, report: { type: 'string' }, root: { type: 'string' }, inventory: { type: 'string' },
        emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true }, help: { type: 'boolean' } },
    });
    if (values.help) console.log(projectUsage);
    else {
      if (!values.project?.length || !values.report?.endsWith('.json')) throw new Error(projectUsage);
      if (values.inventory && !values.root) throw new Error('--inventory requires --root.');
      const inventory = values.inventory && JSON.parse(readFileSync(resolve(values.inventory), 'utf8'));
      const report = auditProjects(values.project, ir => emitNative(ir, values.emitter),
        { allowPackages: values['allow-package'], root: values.root, inventory });
      writeAtomically(resolve(values.report), JSON.stringify(report, null, 2) + '\n');
      if (report.status !== 'passed') process.exitCode = 1;
    }
  } else {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: { input: { type: 'string' }, output: { type: 'string' }, project: { type: 'string' },
        emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true },
        'compile-package': { type: 'string', multiple: true }, 'package-source': { type: 'string', multiple: true },
        'interop-package': { type: 'string', multiple: true }, 'builtin-package': { type: 'string', multiple: true },
        'virtual-clock': { type: 'boolean' }, help: { type: 'boolean' } },
    });
    if (values.help) console.log(usage);
    else {
      if (!/\.(?:ts|mts|cts)$/u.test(values.input ?? '') || /\.d\.(?:ts|mts|cts)$/u.test(values.input) || !values.output?.endsWith('.rs')) {
        throw new Error(usage);
      }
      const ir = analyzeFile(resolve(values.input), values.project && resolve(values.project), { allowPackages: values['allow-package'],
        compilePackages: values['compile-package'], packageSources: values['package-source'],
        interopPackages: values['interop-package'], builtinPackages: values['builtin-package'] });
      // Timers on a virtual clock, for deterministic tests (docs/language/async.md#timers).
      if (values['virtual-clock']) ir.virtualclock = true;
      const rust = emitNative(ir, values.emitter);
      const output = resolve(values.output);
      // The Cargo dependencies the generated module needs (interop mode, host APIs), beside it:
      // the `// Cargo dependency:` lines after its first line.
      const dependencies = output.replace(/\.rs$/u, '.deps.toml');
      const header = [];
      for (const line of rust.split('\n').slice(1)) {
        const dependency = /^\/\/ Cargo dependency: (.*)$/u.exec(line)?.[1];
        if (!dependency) break;
        header.push(dependency);
      }
      if (header.length) {
        writeAtomically(dependencies, `# Cargo dependencies of ${basename(output)}.\n[dependencies]\n${header.join('\n')}\n`);
      } else if (existsSync(dependencies)) {
        unlinkSync(dependencies);
      }
      writeAtomically(output, rust);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}