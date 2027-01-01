#!/usr/bin/env node
// The `ts-to-rust` command line; src/cli.mjs does the work.
import { isMainThread } from 'node:worker_threads';
import { runBatchCli, runCli } from '../src/cli.mjs';

// A deeply nested program converts on a worker thread that loads this module (in the bundle,
// this file) again: only the main thread is the command.
if (isMainThread) {
  const args = process.argv.slice(2);
  const { status, stdout, stderr } = args[0] === 'batch' ? await runBatchCli(args.slice(1)) : runCli(args);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = status;
}
