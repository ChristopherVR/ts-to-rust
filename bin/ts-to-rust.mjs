#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { transpileFile } from '../src/transpile.mjs';

const usage = 'Usage: ts-to-rust [--project tsconfig.json] --input file.ts --output file.rs';

try {
  const { values } = parseArgs({
    options: { input: { type: 'string' }, output: { type: 'string' }, project: { type: 'string' }, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(usage);
  } else {
    if (!values.input?.endsWith('.ts') || values.input.endsWith('.d.ts') || !values.output?.endsWith('.rs')) {
      throw new Error(usage);
    }
    const output = resolve(values.output);
    const rust = transpileFile(resolve(values.input), values.project && resolve(values.project));
    const temp = resolve(dirname(output), '.' + basename(output) + '.' + randomUUID() + '.tmp');
    try {
      writeFileSync(temp, rust, { encoding: 'utf8', flag: 'wx' });
      renameSync(temp, output);
    } finally {
      try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
