#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { auditProjects } from '../src/project.mjs';
import { analyzeFile } from '../src/transpile.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const projectUsage = 'Usage: ts-to-rust project --project tsconfig.json [--project ...] --report report.json [--root dir --inventory sources.json] [--emitter path] [--allow-package name]...';
const usage = 'Usage: ts-to-rust [--project tsconfig.json] [--emitter path] [--allow-package name]... --input file.ts|file.mts|file.cts --output file.rs';
const maximumBytes = 16 * 1024 * 1024;

function emitNative(ir, explicit) {
  const input = JSON.stringify(ir);
  if (Buffer.byteLength(input) > maximumBytes) throw new Error('Compiler input exceeds the intermediate representation limit.');
  const target = resolve(root, 'target');
  const executable = explicit && resolve(explicit);
  const options = { encoding: 'utf8', timeout: 120000, maxBuffer: maximumBytes, windowsHide: true };
  const result = executable
    ? spawnSync(executable, [], { ...options, input })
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
  if (process.argv[2] === 'project') {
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
      options: { input: { type: 'string' }, output: { type: 'string' }, project: { type: 'string' },
        emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true }, help: { type: 'boolean' } },
    });
    if (values.help) console.log(usage);
    else {
      if (!/\.(?:ts|mts|cts)$/u.test(values.input ?? '') || /\.d\.(?:ts|mts|cts)$/u.test(values.input) || !values.output?.endsWith('.rs')) {
        throw new Error(usage);
      }
      const ir = analyzeFile(resolve(values.input), values.project && resolve(values.project), { allowPackages: values["allow-package"] });
      writeAtomically(resolve(values.output), emitNative(ir, values.emitter));
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}