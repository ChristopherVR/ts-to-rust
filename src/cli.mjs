// The `ts-to-rust` command line as a function: `runCli(args)` takes the arguments after the
// program name and returns what the process would print and its exit status, so the test helpers
// (test/support/front-end.mjs) can run it inside their own process. bin/ts-to-rust.mjs is the
// executable wrapper.
//
// Several calls in one process behave as separate processes would: module-level state in src/
// is either constant, a pure memo (regex.mjs case and property tables), keyed by objects each
// conversion creates (programs, checkers, symbols and nodes of its own files), or reset here
// (the package unit cache). The one thing kept across calls is the parsed TypeScript lib files
// (src/lib-cache.mjs), which are the same text every time. test/front-end.test.mjs checks it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { MessageChannel, Worker, isMainThread, receiveMessageOnPort, workerData } from 'node:worker_threads';
import { BATCH, batchWorker, runBatch } from './batch.mjs';
import { convert, emitNative, writeAtomically } from './convert.mjs';
import { NO_RUSTFMT, formatRust } from './format.mjs';
import { packageCoverage } from './js-lane.mjs';
import { resetUnitCache } from './package-units.mjs';
import { auditProjects } from './project.mjs';

const projectUsage = 'Usage: ts-to-rust project --project tsconfig.json [--project ...] --report report.json [--root dir --inventory sources.json] [--emitter path] [--allow-package name]... [--entry file.ts]... [--entries-only] [--compile-package name]... [--package-source name=dir]... [--interop-package name]... [--builtin-package builtin=package]... [--target node|browser]';
const usage = 'Usage: ts-to-rust [--project tsconfig.json] [--emitter path] [--allow-package name]... [--compile-package name]... [--package-source name=dir]... [--interop-package name]... [--builtin-package builtin=package]... [--isolated-exports] [--virtual-clock] [--single-file] [--no-format] [--target node|browser] --input file.ts|file.mts|file.cts --output file.rs';
const inferUsage = 'Usage: ts-to-rust infer --package name [--from dir] [--report report.json] [--builtin-package builtin=package]...';

// The stack, in megabytes, of the thread that converts a program too deeply nested for the
// default one (about 1 MB): a long `+` chain or `else if` ladder recurses through the lowering
// and through TypeScript's own checker, a few kilobytes a level.
const DEEP_STACK_MB = 512;
const DEEP = 'ts-to-rust deep conversion';

// Set on the thread that runs a deep conversion.
let deep = false;

const overflowed = error => error instanceof RangeError && /Maximum call stack size exceeded/u.test(error.message);

// Returns `{ status, stdout, stderr }`: 0 or 1, and the text written to each stream. A conversion
// that runs out of stack runs again on a thread with a larger one (see `DEEP_STACK_MB`).
export function runCli(args) {
  if (!deep && deepInput(args)) return runDeep(args);
  const result = runHere(args);
  if (!result.overflow) return result;
  if (!deep) return runDeep(args);
  return { status: 1, stdout: '', stderr: 'The program nests expressions or statements too deeply to convert, even with a '
    + `${DEEP_STACK_MB} MB stack (Maximum call stack size exceeded).\n` };
}

// Whether the entry file nests so deeply that converting it on the default stack would run out:
// it then goes to the large stack at once, instead of after a first attempt fails. Files it
// imports are covered by that retry.
const DEEP_SOURCE = 200;
function deepInput(args) {
  const at = args.indexOf('--input');
  const input = at >= 0 ? args[at + 1] : args.find(arg => arg.startsWith('--input='))?.slice('--input='.length);
  if (!input || !/\.(?:ts|mts|cts)$/u.test(input)) return false;
  let source;
  try {
    // Parsing is quick next to the conversion; walking the tree uses a list, not the stack.
    source = ts.createSourceFile(input, readFileSync(resolve(input), 'utf8'), ts.ScriptTarget.Latest, false);
  } catch (error) {
    // A file the parser itself recurses too deeply on; any other problem is reported by the
    // conversion.
    return overflowed(error);
  }
  const stack = [[source, 0]];
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (depth > DEEP_SOURCE) return true;
    ts.forEachChild(node, child => {
      stack.push([child, depth + 1]);
    });
  }
  return false;
}

// Runs `runCli(args)` on a worker thread with a large stack and waits for it: the caller (the
// test helpers too) expects the conversion to be synchronous.
function runDeep(args) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  // The worker loads this module (or the bundle holding it), whose last statement runs the
  // conversion when it finds `DEEP` in its data.
  const worker = new Worker(`import(${JSON.stringify(import.meta.url)});`, {
    eval: true, workerData: { [DEEP]: { args, signal, port: port2 } }, transferList: [port2],
    resourceLimits: { stackSizeMb: DEEP_STACK_MB }, stdout: true, stderr: true,
  });
  try {
    // The worker always answers (its conversion catches every error); the limit only guards
    // against a thread that dies without answering.
    if (Atomics.wait(signal, 0, 0, 60 * 60 * 1000) === 'timed-out') {
      return { status: 1, stdout: '', stderr: 'The deep conversion thread did not answer within an hour.\n' };
    }
    const answer = receiveMessageOnPort(port1)?.message;
    if (!answer) return { status: 1, stdout: '', stderr: 'The deep conversion thread stopped without a result.\n' };
    return answer;
  } finally {
    port1.close();
    worker.terminate();
  }
}

function deepWorker({ args, signal, port }) {
  deep = true;
  let answer;
  try {
    const { status, stdout, stderr } = runCli(args);
    answer = { status, stdout, stderr };
  } catch (error) {
    answer = { status: 1, stdout: '', stderr: `${error?.message ?? error}\n` };
  }
  port.postMessage(answer);
  port.close();
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
}

function runHere(args) {
  resetUnitCache();
  let stdout = '';
  let stderr = '';
  let status = 0;
  try {
    if (args[0] === 'infer') {
      // Inference coverage of an installed JavaScript package (see --compile-package).
      const { values } = parseArgs({
        args: args.slice(1),
        options: { package: { type: 'string' }, from: { type: 'string' }, report: { type: 'string' },
          'builtin-package': { type: 'string', multiple: true }, help: { type: 'boolean' } },
      });
      if (values.help) stdout += inferUsage + '\n';
      else {
        if (!values.package) throw new Error(inferUsage);
        const report = JSON.stringify(packageCoverage(values.package, resolve(values.from ?? '.'), { builtinPackages: values['builtin-package'] }), null, 2) + '\n';
        if (values.report) writeAtomically(resolve(values.report), report);
        else stdout += report;
      }
    } else if (args[0] === 'project') {
      const { values } = parseArgs({
        args: args.slice(1),
        options: { project: { type: 'string', multiple: true }, report: { type: 'string' }, root: { type: 'string' }, inventory: { type: 'string' },
          emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true }, target: { type: 'string' },
          entry: { type: 'string', multiple: true }, 'entries-only': { type: 'boolean' },
          'compile-package': { type: 'string', multiple: true }, 'package-source': { type: 'string', multiple: true },
          'interop-package': { type: 'string', multiple: true }, 'builtin-package': { type: 'string', multiple: true },
          help: { type: 'boolean' } },
      });
      if (values.help) stdout += projectUsage + '\n';
      else {
        if (!values.project?.length || !values.report?.endsWith('.json')) throw new Error(projectUsage);
        if (values.inventory && !values.root) throw new Error('--inventory requires --root.');
        const inventory = values.inventory && JSON.parse(readFileSync(resolve(values.inventory), 'utf8'));
        const report = auditProjects(values.project, ir => emitNative(ir, values.emitter),
          { allowPackages: values['allow-package'], root: values.root, inventory, target: values.target,
            entries: values.entry, entriesOnly: values['entries-only'], packages: {
              compilePackages: values['compile-package'], packageSources: values['package-source'],
              interopPackages: values['interop-package'], builtinPackages: values['builtin-package'] } });
        writeAtomically(resolve(values.report), JSON.stringify(report, null, 2) + '\n');
        if (report.status !== 'passed') status = 1;
      }
    } else {
      const { values } = parseArgs({
        args,
        options: { input: { type: 'string' }, output: { type: 'string' }, project: { type: 'string' },
          emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true },
          'compile-package': { type: 'string', multiple: true }, 'package-source': { type: 'string', multiple: true },
          'interop-package': { type: 'string', multiple: true }, 'builtin-package': { type: 'string', multiple: true },
          'isolated-exports': { type: 'boolean' }, 'virtual-clock': { type: 'boolean' }, 'single-file': { type: 'boolean' }, 'no-format': { type: 'boolean' }, target: { type: 'string' }, help: { type: 'boolean' } },
      });
      if (values.help) stdout += usage + '\n';
      else {
        if (!/\.(?:ts|mts|cts)$/u.test(values.input ?? '') || /\.d\.(?:ts|mts|cts)$/u.test(values.input) || !values.output?.endsWith('.rs')) {
          throw new Error(usage);
        }
        convert({ input: values.input, output: values.output, project: values.project, emitter: values.emitter,
          allowPackages: values['allow-package'], compilePackages: values['compile-package'],
          packageSources: values['package-source'], interopPackages: values['interop-package'],
          builtinPackages: values['builtin-package'], isolatedExports: values['isolated-exports'], singleFile: values['single-file'],
          virtualClock: values['virtual-clock'], target: values.target ?? 'node' });
        if (!values['no-format'] && !formatRust(resolve(values.output))) stderr = NO_RUSTFMT;
      }
    }
  } catch (error) {
    if (overflowed(error)) return { overflow: true };
    return { status: 1, stdout, stderr: `${error.message}\n` };
  }
  return { status, stdout, stderr };
}

// `ts-to-rust batch` (src/batch.mjs): its threads load this module too.
export const runBatchCli = args => runBatch(args, import.meta.url);

if (!isMainThread && workerData?.[DEEP]) deepWorker(workerData[DEEP]);
if (!isMainThread && workerData?.[BATCH]) batchWorker(workerData[BATCH]);
