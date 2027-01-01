// Many files converted in one run (`ts-to-rust batch`), on several threads.
//
// What takes most of the time of converting one small file is the same for every file: starting, the
// declarations of the language and of installed packages, and asking the disk what there is. Each
// thread does that once. The files on disk are taken not to change during the run
// (`withFilesUnchanged` in src/lib-cache.mjs). Apart from that, each file converts as it does alone.
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { Worker, parentPort } from 'node:worker_threads';
import { convert, writeAtomically } from './convert.mjs';
import { NO_RUSTFMT, formatAll } from './format.mjs';
import { withFilesUnchanged } from './lib-cache.mjs';
import { resetUnitCache } from './package-units.mjs';

export const BATCH = 'ts-to-rust batch conversion';
const usage = 'Usage: ts-to-rust batch --output-dir dir [--root dir] [--jobs n] [--report report.json] [the options of a single conversion] file.ts|dir...';
// The stack of each thread, as large as that of a deep conversion (src/cli.mjs), and the memory to
// have free for each thread started without `--jobs`.
const STACK_MB = 512;
const THREAD_BYTES = 1.5 * 2 ** 30;

const isSource = name => /\.(?:ts|mts|cts)$/u.test(name) && !/\.d\.(?:ts|mts|cts)$/u.test(name);

const isTest = name => /\.(?:test|spec)\.[cm]?ts$/u.test(name);

// The sources a path names: itself, or those in a directory and the ones under it, without installed
// packages, hidden directories and tests (`skipped` takes those).
function sourcesAt(path, skipped) {
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) throw new Error(`${path}: no such file or directory`);
  if (!found.isDirectory()) {
    if (!isSource(path)) throw new Error(`${path}: not a .ts, .mts or .cts file`);
    return [path];
  }
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).flatMap(entry => {
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sourcesAt(join(path, entry.name), skipped);
    if (isTest(entry.name)) skipped.push(join(path, entry.name));
    else if (isSource(entry.name)) return [join(path, entry.name)];
    return [];
  });
}

// The deepest directory that holds every file.
function commonDirectory(files) {
  return files.map(dirname).reduce((common, folder) => {
    while (folder !== common && !folder.startsWith(common.endsWith(sep) ? common : common + sep)) {
      if (dirname(common) === common) throw new Error('The files are on different drives: run one batch for each.');
      common = dirname(common);
    }
    return common;
  });
}

// Runs `ts-to-rust batch` with the arguments after `batch`; `module` is the module whose loading in a
// worker calls `batchWorker`. Resolves to `{ status, stdout, stderr }`, as `runCli` returns.
export async function runBatch(args, module) {
  try {
    const { values, positionals } = parseArgs({
      args, allowPositionals: true,
      options: { 'output-dir': { type: 'string' }, root: { type: 'string' }, jobs: { type: 'string' }, report: { type: 'string' },
        project: { type: 'string' }, emitter: { type: 'string' }, 'allow-package': { type: 'string', multiple: true },
        'compile-package': { type: 'string', multiple: true }, 'package-source': { type: 'string', multiple: true },
        'interop-package': { type: 'string', multiple: true }, 'builtin-package': { type: 'string', multiple: true },
        'isolated-exports': { type: 'boolean' }, 'virtual-clock': { type: 'boolean' }, 'single-file': { type: 'boolean', default: true }, 'no-format': { type: 'boolean' }, target: { type: 'string' }, help: { type: 'boolean' } },
    });
    if (values.help) return { status: 0, stdout: usage + '\n', stderr: '' };
    if (!values['output-dir'] || !positionals.length || values.jobs !== undefined && !/^[1-9]\d{0,2}$/u.test(values.jobs)
      || values.report !== undefined && !values.report.endsWith('.json')) throw new Error(usage);
    const started = performance.now();
    const skipped = [];
    const files = [...new Set(positionals.flatMap(path => sourcesAt(resolve(path), skipped)))];
    if (!files.length) throw new Error('No .ts, .mts or .cts files to convert.');
    const root = values.root ? resolve(values.root) : commonDirectory(files);
    const taken = new Map();
    const jobs = files.map(input => {
      const from = relative(root, input);
      if (from.startsWith('..') || resolve(root, from) !== input) throw new Error(`${input}: not under ${root}`);
      const output = resolve(values['output-dir'], from.replace(/\.[cm]?ts$/u, '.rs'));
      // (Names that differ only in case are one file on some systems.)
      const other = taken.get(output.toLowerCase());
      if (other) throw new Error(`${input}: would be written to the same file as ${other}`);
      taken.set(output.toLowerCase(), input);
      return { input, output };
    });
    for (const folder of new Set(jobs.map(({ output }) => dirname(output)))) mkdirSync(folder, { recursive: true });
    const options = { project: values.project, emitter: values.emitter, allowPackages: values['allow-package'],
      compilePackages: values['compile-package'], packageSources: values['package-source'], interopPackages: values['interop-package'],
      builtinPackages: values['builtin-package'], isolatedExports: values['isolated-exports'], virtualClock: values['virtual-clock'],
      // (The files beside one output could be where another output goes.)
      singleFile: true, besides: false, target: values.target ?? 'node' };
    const threads = Math.min(files.length, values.jobs ? Number(values.jobs)
      : Math.max(1, Math.min(availableParallelism(), Math.floor(freemem() / THREAD_BYTES))));
    const results = await convertAll(jobs, options, threads, module);
    const refused = results.filter(({ error }) => error !== undefined);
    const formatted = values['no-format'] || await formatAll(results.filter(({ error }) => error === undefined).map(({ output }) => output), Math.min(threads, availableParallelism()));
    if (values.report) {
      writeAtomically(resolve(values.report), JSON.stringify(results.map(({ input, output, ms, error }) => ({
        input: relative(root, input).replaceAll(sep, '/'), ...error === undefined ? { status: 'converted', output: relative(resolve(values['output-dir']), output).replaceAll(sep, '/') }
          : { status: 'refused', error }, ms })), null, 2) + '\n');
    }
    return { status: refused.length ? 1 : 0,
      stdout: `Converted ${files.length - refused.length} of ${files.length} files in ${((performance.now() - started) / 1000).toFixed(1)} s${skipped.length ? `, leaving out ${skipped.length} test files` : ''}.\n`,
      stderr: refused.map(({ input, error }) => `${relative(root, input).replaceAll(sep, '/')}: refused\n  ${error.trimEnd().replaceAll('\n', '\n  ')}\n`).join('') + (formatted ? '' : NO_RUSTFMT) };
  } catch (error) {
    return { status: 1, stdout: '', stderr: `${error.message}\n` };
  }
}

// Hands the files to the threads one at a time. A thread that stops (out of memory) loses only the
// file it was converting, and another takes its place.
function convertAll(jobs, options, threads, module) {
  const results = new Array(jobs.length);
  let next = 0;
  let left = jobs.length;
  return new Promise(done => {
    const start = () => {
      const worker = new Worker(`import(${JSON.stringify(module)});`, {
        eval: true, workerData: { [BATCH]: options }, resourceLimits: { stackSizeMb: STACK_MB } });
      let at;
      let problem = 'the thread converting it stopped';
      const give = () => {
        at = next < jobs.length ? next++ : undefined;
        worker.postMessage(at === undefined ? undefined : jobs[at]);
      };
      const settle = result => {
        results[at] = { ...jobs[at], ...result };
        at = undefined;
        if (!--left) done(results);
      };
      worker.on('message', result => {
        if (result !== 'ready') settle(result);
        give();
      });
      worker.on('error', error => { problem = error.message; });
      worker.on('exit', () => {
        if (at === undefined) {
          // (A thread that could not start: its files go to the others, or are all refused.)
          if (!--running && left) while (next < jobs.length) { at = next++; settle({ error: problem, ms: 0 }); }
          return;
        }
        settle({ error: problem, ms: 0 });
        if (next < jobs.length) start();
        else running--;
      });
    };
    let running = threads;
    for (let i = 0; i < threads; i++) start();
  });
}

// A thread of a batch: converts the files it is sent until it is sent none.
export function batchWorker(options) {
  withFilesUnchanged(() => new Promise(done => {
    parentPort.on('message', job => {
      if (!job) {
        parentPort.close();
        return done();
      }
      const started = performance.now();
      let error;
      try {
        resetUnitCache();
        convert({ ...options, ...job });
      } catch (problem) {
        error = problem instanceof RangeError && /Maximum call stack/u.test(problem.message)
          ? `${basename(job.input)} nests expressions or statements too deeply to convert, even with a ${STACK_MB} MB stack.` : String(problem?.message ?? problem);
      }
      parentPort.postMessage({ error, ms: Math.round(performance.now() - started) });
    });
    parentPort.postMessage('ready');
  }));
}
