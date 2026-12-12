#!/usr/bin/env node
// The `ts-to-rust` command line; src/cli.mjs does the work.
import { runCli } from '../src/cli.mjs';

const { status, stdout, stderr } = runCli(process.argv.slice(2));
process.stdout.write(stdout);
process.stderr.write(stderr);
process.exitCode = status;
