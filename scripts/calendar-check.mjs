// Compares the compiler's astronomical calendars (`islamic` and `islamic-rgsa`, `chinese`,
// `dangi`: a port of ICU4C's astronomy, native/src/date_astronomy.rs) with this Node.js, day by
// day: every day of several thousand years, at a different time of day each day (the Islamic
// calendar's month depends on the moon at the instant), and days across the whole Date range,
// where ICU fails to compute some Chinese dates by the locale's week data (a format then gives
// ICU's partial text and formatToParts throws). test/dates.test.mjs runs a few thousand days.
//
//   node scripts/calendar-check.mjs [--from year] [--to year]
//
// Builds ts-to-rust-emit (debug) and the program (release) with Cargo under
// target/calendar-check, and prints the first days that differ.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { nativeDependencies } from '../test/support/host.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = join(root, 'target', 'calendar-check');
const { values } = parseArgs({ options: { from: { type: 'string', default: '-1000' }, to: { type: 'string', default: '3000' } } });
const first = Date.UTC(Number(values.from), 0, 1) / 86400000;
const last = Date.UTC(Number(values.to), 0, 1) / 86400000;

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, ...options });
  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
  return result.stdout;
};

// Each line: a check's name, then its days' text joined by `|`, a thousand days at a time.
const source = `
function parts(format: Intl.DateTimeFormat, t: number): string {
  try {
    return format.formatToParts(t).map(part => part.value).join('');
  } catch {
    return 'error ' + format.format(t);
  }
}

export function main(): void {
  const numeric = { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' } as const;
  const formats: Intl.DateTimeFormat[] = [
    new Intl.DateTimeFormat('en-u-ca-islamic', numeric),
    new Intl.DateTimeFormat('en-u-ca-islamic-rgsa', { timeZone: 'Asia/Riyadh', year: 'numeric', month: 'numeric', day: 'numeric' }),
    new Intl.DateTimeFormat('en-u-ca-chinese', numeric),
    new Intl.DateTimeFormat('en-u-ca-dangi', numeric),
  ];
  const formatNames = ['islamic', 'islamic-rgsa', 'chinese', 'dangi'];
  // The week data of these decides which far dates ICU fails on.
  const far: Intl.DateTimeFormat[] = [
    new Intl.DateTimeFormat('en-u-ca-chinese', numeric),
    new Intl.DateTimeFormat('de-u-ca-chinese', numeric),
    new Intl.DateTimeFormat('ar-EG-u-ca-chinese', numeric),
    new Intl.DateTimeFormat('en-u-ca-dangi', numeric),
    new Intl.DateTimeFormat('fr-u-ca-dangi', numeric),
  ];
  const farNames = ['chinese en', 'chinese de', 'chinese ar-EG', 'dangi en', 'dangi fr'];
  for (const [index, format] of formats.entries()) {
    const name = formatNames[index] ?? '';
    for (let start = ${first}; start < ${last}; start += 1000) {
      const out: string[] = [];
      for (let day = start; day < start + 1000 && day < ${last}; day++) {
        out.push(format.format(day * 86400000 + (day * 7919) % 86400000));
      }
      console.log(name + ' ' + start + ' ' + out.join('|'));
    }
  }
  for (const [index, format] of far.entries()) {
    const name = farNames[index] ?? '';
    for (let start = -100000000; start <= 100000000; start += 997 * 1000) {
      const out: string[] = [];
      for (let day = start; day < start + 997 * 1000 && day <= 100000000; day += 997) out.push(parts(format, day * 86400000));
      console.log(name + ' ' + start + ' ' + out.join('|'));
    }
  }
}
`;

mkdirSync(join(work, 'app', 'src'), { recursive: true });
run('cargo', ['build', '--quiet', '--bin', 'ts-to-rust-emit'], { cwd: root });
const emitter = join(root, 'target', 'debug', process.platform === 'win32' ? 'ts-to-rust-emit.exe' : 'ts-to-rust-emit');
writeFileSync(join(work, 'entry.ts'), source);
writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['entry.ts'] }));
await build({ absWorkingDir: work, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node',
  format: 'cjs', logLevel: 'silent' });
const lines = [];
const log = console.log;
console.log = line => lines.push(String(line));
try {
  createRequire(join(work, 'entry.ts'))('./bundle.cjs').main();
} finally {
  console.log = log;
}
run(process.execPath, [join(root, 'bin', 'ts-to-rust.mjs'), '--emitter', emitter, '--project', 'tsconfig.json',
  '--input', 'entry.ts', '--output', join('app', 'src', 'generated.rs')], { cwd: work });
const deps = nativeDependencies(readFileSync(join(work, 'app', 'src', 'generated.deps.toml'), 'utf8'));
writeFileSync(join(work, 'app', 'Cargo.toml'), `[package]\nname = "calendar-check"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n[dependencies]\n${deps.join('\n')}\n\n[workspace]\n`);
writeFileSync(join(work, 'app', 'src', 'main.rs'), '#[allow(dead_code, unused_imports)]\nmod generated;\nfn main() {\n    generated::main();\n}\n');
run('cargo', ['build', '--quiet', '--release'], { cwd: join(work, 'app') });
const executable = join(work, 'app', 'target', 'release', process.platform === 'win32' ? 'calendar-check.exe' : 'calendar-check');
const rust = run(executable, []).replace(/\r\n/gu, '\n').replace(/\n$/u, '').split('\n');

let checked = 0, differences = 0;
for (let index = 0; index < Math.max(lines.length, rust.length); index++) {
  const [expected, actual] = [lines[index] ?? '', rust[index] ?? ''];
  const [name, start] = expected.split(' ', 2);
  const days = expected.split('|');
  checked += days.length;
  if (expected === actual) continue;
  const found = actual.split('|');
  const at = days.findIndex((day, i) => day !== found[i]);
  differences++;
  console.log(`${name} from day ${start}: item ${at} differs:\n  node: ${days[at]}\n  rust: ${found[at]}`);
}
console.log(`${checked} days checked, ${differences} blocks differ`);
process.exitCode = differences ? 1 : 0;
