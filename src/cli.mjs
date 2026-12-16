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
import { convert, emitNative, writeAtomically } from './convert.mjs';
import { packageCoverage } from './js-lane.mjs';
import { resetUnitCache } from './package-units.mjs';
import { auditProjects } from './project.mjs';

const projectUsage = 'Usage: ts-to-rust project --project tsconfig.json [--project ...] --report report.json [--root dir --inventory sources.json] [--emitter path] [--allow-package name]... [--entry file.ts]... [--entries-only] [--compile-package name]... [--package-source name=dir]... [--interop-package name]... [--builtin-package builtin=package]... [--target node|browser]';
const usage = 'Usage: ts-to-rust [--project tsconfig.json] [--emitter path] [--allow-package name]... [--compile-package name]... [--package-source name=dir]... [--interop-package name]... [--builtin-package builtin=package]... [--virtual-clock] [--target node|browser] --input file.ts|file.mts|file.cts --output file.rs';
const inferUsage = 'Usage: ts-to-rust infer --package name [--from dir] [--report report.json] [--builtin-package builtin=package]...';

// Returns `{ status, stdout, stderr }`: 0 or 1, and the text written to each stream.
export function runCli(args) {
  resetUnitCache();
  let stdout = '';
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
          'virtual-clock': { type: 'boolean' }, target: { type: 'string' }, help: { type: 'boolean' } },
      });
      if (values.help) stdout += usage + '\n';
      else {
        if (!/\.(?:ts|mts|cts)$/u.test(values.input ?? '') || /\.d\.(?:ts|mts|cts)$/u.test(values.input) || !values.output?.endsWith('.rs')) {
          throw new Error(usage);
        }
        convert({ input: values.input, output: values.output, project: values.project, emitter: values.emitter,
          allowPackages: values['allow-package'], compilePackages: values['compile-package'],
          packageSources: values['package-source'], interopPackages: values['interop-package'],
          builtinPackages: values['builtin-package'], virtualClock: values['virtual-clock'], target: values.target ?? 'node' });
      }
    }
  } catch (error) {
    return { status: 1, stdout, stderr: `${error.message}\n` };
  }
  return { status, stdout, stderr: '' };
}
