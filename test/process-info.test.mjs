// Information about the running process, compared with Node.js: `process.memoryUsage()`,
// `cpuUsage`, `resourceUsage`, `uptime`, `hrtime`, `ppid`, `title`, `emitWarning` and the names
// taken off `process`. The numbers are each process's own, so a program prints what is true of
// them in both.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const warnings = text => text.replace(/\r\n/gu, '\n').replace(/\(node:\d+\)/gu, '(node:PID)');

test('memory, processor time, the process and its title', async t => {
  await matchesNode(t, `
    import { memoryUsage, uptime, cpuUsage, resourceUsage, ppid as parentId, execPath } from 'node:process';

    const atLoad = process.memoryUsage().heapUsed;

    export function memory(): string {
      const before = process.memoryUsage();
      const held: number[] = [];
      for (let i = 0; i < 1_000_000; i++) held.push(i);
      const { heapUsed, heapTotal, rss } = memoryUsage();
      const ratio = heapUsed / heapTotal;
      return [
        Object.keys(before).join(), before.rss > 0, before.heapUsed > 0, before.heapUsed <= before.heapTotal,
        before.external >= 0, before.arrayBuffers >= 0, atLoad > 0, held.length,
        heapUsed - before.heapUsed > 4_000_000, heapUsed <= heapTotal, ratio > 0 && ratio <= 1, rss > 4_000_000,
        process.memoryUsage.rss() > 4_000_000, memoryUsage.rss() > 0, typeof process.memoryUsage,
      ].join(' ');
    }

    export function processor(): string {
      const start = process.cpuUsage();
      let sum = 0;
      let spent = process.cpuUsage(start);
      // (Windows counts processor time in steps of about 15 ms.)
      for (let round = 0; round < 1000 && spent.user + spent.system === 0; round++) {
        for (let i = 0; i < 1_000_000; i++) sum += i % 7;
        spent = process.cpuUsage(start);
      }
      const total = cpuUsage();
      const used = resourceUsage();
      return [
        Object.keys(start).join(), spent.user + spent.system > 0, total.user >= spent.user, sum > 0,
        Object.keys(used).join(), used.maxRSS > 0, used.userCPUTime + used.systemCPUTime > 0,
        used.fsRead >= 0, used.majorPageFault >= 0, used.involuntaryContextSwitches >= 0,
      ].join(' ');
    }

    export function invalidReading(): string {
      const out: string[] = [];
      for (const [user, system] of [[-1, 0], [0, -2], [NaN, 0], [Infinity, 1]] as const) {
        try {
          process.cpuUsage({ user, system });
          out.push('accepted');
        } catch (error) {
          out.push((error as Error).name + ': ' + (error as Error).message);
        }
      }
      return out.join('|');
    }

    export function since(): string {
      const start = Date.now();
      while (Date.now() - start < 300) {}
      // Counted from the process's start, not from the first call.
      const seconds = uptime();
      const first = process.hrtime.bigint();
      const [whole, nanos] = process.hrtime();
      return [seconds >= 0.25, seconds < 600, process.uptime() >= seconds, first > 0n, whole >= 0, nanos < 1e9].join(' ');
    }

    export function identity(): string {
      const { pid, platform, arch, version } = process;
      return [
        process.ppid, parentId, process.ppid === parentId, pid > 0, pid !== process.ppid, platform, arch, version,
        process.argv0.length > 0, execPath.length > 0, process.execPath === execPath, typeof process.ppid, typeof process.title,
      ].join(' ');
    }

    export function title(): string {
      process.title = 'worker-1';
      const name = process.title;
      process.title = \`\${name}-b\`;
      return [name, process.title, process.title.length].join(' ');
    }`);
});

test('emitWarning writes what Node.js writes, after the code that warns', async t => {
  const run = await matchesNode(t, `
    class ConfigWarning extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'ConfigWarning';
      }
    }
    class ShownWarning extends Error {
      override toString(): string { return 'shown: ' + this.message; }
    }
    class Loader {
      load(path: string): number {
        if (!path.endsWith('.json')) process.emitWarning(\`odd path \${path}\`, 'PathWarning', 'P001');
        return path.length;
      }
    }

    function sync(): string {
      const loader = new Loader();
      const length = loader.load('a.yaml');
      process.emitWarning('plain');
      process.emitWarning('empty type', '');
      process.emitWarning('options', { code: 'APP1', detail: 'See the docs.\\nTwice.' });
      console.error('written first');
      return String(length);
    }

    async function later(): Promise<string> {
      await Promise.resolve();
      process.emitWarning(new ConfigWarning('late'));
      process.emitWarning(new ShownWarning('own text'));
      process.emitWarning('old', { type: 'DeprecationWarning', code: 'DEP7' });
      [1, 2].forEach(n => process.emitWarning(\`item \${n}\`));
      console.error('also first');
      return 'done';
    }

    export async function main(): Promise<string> {
      const length = sync();
      return length + (await later());
    }`);
  assert.equal(warnings(run.stderr), warnings(run.nodeStderr));
  assert.match(warnings(run.stderr), /^written first\nalso first\n\(node:PID\) \[P001\] PathWarning: odd path a\.yaml\n\(Use `node --trace-warnings/u);
});

test('names taken off process, and environment variables destructured with defaults', async t => {
  await matchesNode(t, `
    import { argv, env as environment, emitWarning } from 'node:process';

    export function names(): string {
      process.env.HOME; // read, not kept
      const { TSR_ABSENT = '3000', TSR_ALSO_ABSENT, PATH: path } = process.env;
      const { argv: args, cwd, exitCode } = process;
      const { env } = process;
      const variables = process.env;
      const { columns = 100, rows, isTTY } = process.stdout;
      const out = process.stdout;
      out.write('through an alias\\n');
      emitWarning('imported');
      return [
        TSR_ABSENT, TSR_ALSO_ABSENT ?? 'unset', (path ?? '').length > 0, args.slice(2).length, argv.length,
        cwd().length > 0, exitCode, env.TSR_ABSENT ?? 'e', variables['TSR_ABSENT'] ?? 'v', environment.TSR_ABSENT ?? 'i',
        columns, rows ?? 24, isTTY ?? false,
      ].join(' ');
    }`);
});

test('what stays refused', t => rejects(t, [
  ['memoryUsage as a value', `export function main(): void { const read = process.memoryUsage; console.log(read().rss); }`,
    /process\.memoryUsage is not supported/u],
  ["'warning' listeners", `export function main(): void { process.on('warning', (warning: Error) => console.log(warning.name)); }`,
    /TS2769|process listeners are supported/u],
  // `argv` taken off `process` is one array in Node.js, so a function cannot change a copy.
  ['argv changed by a function', `function add(list: string[]): void { list.push('x'); }
    export function main(): void { const { argv } = process; add(argv); console.log(argv.length); }`,
    /aliasing is unsupported/u],
  ['the value of emitWarning', `export function main(): void { console.log(process.emitWarning('x')); }`,
    /call it as a statement/u],
]));
