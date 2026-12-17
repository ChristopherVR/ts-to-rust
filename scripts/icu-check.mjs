// Compares the compiler's Intl.Collator, localeCompare with locales or options, and
// Intl.Segmenter (ICU4X, native/src/host/icu.rs) with this Node.js on random text: every locale
// and collation type the compiler has data for (src/icu-data.mjs), with several option sets, and
// grapheme and sentence segmentation in many locales, and word segmentation (ICU4C's word break
// iterator, ported). test/intl-icu.test.mjs runs the same programs (test/support/icu.mjs) at a
// smaller size.
//
//   node scripts/icu-check.mjs [--seed n] [--pairs n] [--texts n] [--only collation|conjuncts|segmentation|words]
//
// Builds ts-to-rust-emit (debug) and the programs (release) with Cargo under target/icu-check,
// and prints each line that differs, with the strings of the first pair or text that differs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { COLLATION } from '../src/icu-data.mjs';
import { collatorSpec } from '../src/intl.mjs';
import { nativeDependencies } from '../test/support/host.mjs';
import { collationProgram, segmentationProgram, wordSegmentationProgram } from '../test/support/icu.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = join(root, 'target', 'icu-check');
const { values } = parseArgs({ options: {
  seed: { type: 'string', default: '1' }, pairs: { type: 'string', default: '600' },
  texts: { type: 'string', default: '3000' }, only: { type: 'string' },
} });
const seed = Number(values.seed);

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, ...options });
  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
  return result.stdout;
};

// Every collation locale and type with data, except those the compiler rejects
// (docs/language/strings.md).
const accepted = tag => {
  try {
    return Boolean(collatorSpec(tag));
  } catch {
    return false;
  }
};
const COLLATION_LOCALES = Object.entries(COLLATION).flatMap(([locale, types]) => Object.keys(types)
  .map(type => type ? `${locale}-u-co-${type}` : locale)).filter(accepted);
const OPTIONS = ['{}', "{ sensitivity: 'base' }", "{ sensitivity: 'accent' }", "{ sensitivity: 'case' }",
  "{ caseFirst: 'upper' }", "{ caseFirst: 'lower' }", '{ numeric: true }', "{ sensitivity: 'base', numeric: true, caseFirst: 'upper' }"];
// Segmentation locales: the sentence tailorings (Greek), and others where segmentation does not
// change, to check that the data a locale loads is the root's.
const SEGMENTATION_LOCALES = ['en', 'el', 'el-CY', 'de', 'fr', 'ja', 'zh-Hant', 'ar', 'hi', 'th', 'ko', 'ru', 'tr', 'he', 'my', 'km', 'fi', 'sv', 'es', 'it'];

mkdirSync(work, { recursive: true });
run('cargo', ['build', '--quiet', '--bin', 'ts-to-rust-emit'], { cwd: root });
const emitter = join(root, 'target', 'debug', process.platform === 'win32' ? 'ts-to-rust-emit.exe' : 'ts-to-rust-emit');

// The program's output from Node.js and from the compiled program, by line.
async function outputs(name, source, exports) {
  const dir = join(work, name);
  mkdirSync(join(dir, 'app', 'src'), { recursive: true });
  const main = `\nexport function main(): void {\n${exports.map(item => `  console.log(${item}());`).join('\n')}\n}\n`;
  writeFileSync(join(dir, 'entry.ts'), source + main);
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['entry.ts'] }));
  await build({ absWorkingDir: dir, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node',
    format: 'cjs', logLevel: 'silent' });
  const bundle = createRequire(join(dir, 'entry.ts'))('./bundle.cjs');
  const lines = [];
  const log = console.log;
  console.log = line => lines.push(String(line));
  try {
    bundle.main();
  } finally {
    console.log = log;
  }
  const node = lines.join('\n').split('\n');
  run(process.execPath, [join(root, 'bin', 'ts-to-rust.mjs'), '--emitter', emitter, '--project', 'tsconfig.json',
    '--input', 'entry.ts', '--output', join('app', 'src', 'generated.rs')], { cwd: dir });
  const deps = nativeDependencies(readFileSync(join(dir, 'app', 'src', 'generated.deps.toml'), 'utf8'));
  writeFileSync(join(dir, 'app', 'Cargo.toml'), `[package]\nname = "icu-check"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n[dependencies]\n${deps.join('\n')}\n\n[workspace]\n`);
  writeFileSync(join(dir, 'app', 'src', 'main.rs'), '#[allow(dead_code, unused_imports)]\nmod generated;\nfn main() {\n    generated::main();\n}\n');
  const started = Date.now();
  run('cargo', ['build', '--quiet', '--release'], { cwd: join(dir, 'app') });
  const built = Date.now();
  const executable = join(dir, 'app', 'target', 'release', process.platform === 'win32' ? 'icu-check.exe' : 'icu-check');
  const rust = run(executable, []).replace(/\r\n/gu, '\n').replace(/\n$/u, '').split('\n');
  console.log(`${name}: built in ${((built - started) / 1000).toFixed(0)} s, ran in ${Date.now() - built} ms, `
    + `${(readFileSync(join(dir, 'app', 'src', 'generated.rs')).length / 1024).toFixed(0)} KiB of Rust`);
  return { node, rust, bundle };
}

let failures = 0;
function compare(name, { node, rust }, describe) {
  let checked = 0;
  for (let index = 0; index < Math.max(node.length, rust.length); index++) {
    const expected = node[index] ?? '';
    const actual = rust[index] ?? '';
    checked += expected.length;
    if (expected === actual) continue;
    failures++;
    console.log(`${name} line ${index + 1} differs:\n  node: ${expected.slice(0, 300)}\n  rust: ${actual.slice(0, 300)}`);
    describe?.(expected, actual);
  }
  return checked;
}

if (!values.only || values.only === 'collation') {
  const pairs = Number(values.pairs);
  const source = collationProgram({ seed, pairs, locales: COLLATION_LOCALES, options: OPTIONS }) + `
export function pairs(): string {
  state = ${seed | 0};
  const firsts: string[] = [];
  const seconds: string[] = [];
  for (let i = 0; i < ${pairs}; i++) {
    const first = pieces(7);
    firsts.push(first.join(''));
    seconds.push(random() < 0.5 ? change(first) : text(7));
  }
  return JSON.stringify([firsts, seconds]);
}
`;
  const result = await outputs('collation', source, ['collation', 'localeCompare']);
  const [firsts, seconds] = JSON.parse(result.bundle.pairs());
  compare('collation', result, (expected, actual) => {
    const at = [...expected].findIndex((char, index) => char !== actual[index]);
    const offset = expected.indexOf(' ', expected.indexOf('}')) + 1;
    const pair = at - offset;
    if (pair >= 0 && pair < firsts.length) {
      console.log(`  first pair that differs: ${JSON.stringify(firsts[pair])} ${JSON.stringify(seconds[pair])}`);
    }
  });
  console.log(`collation: ${COLLATION_LOCALES.length} locales and collation types, ${OPTIONS.length} option sets, `
    + `${COLLATION_LOCALES.length * OPTIONS.length * pairs} comparisons and ${Math.min(pairs, 2000) * 4} localeCompare calls`);
}

// Every string of one or two letters of each Brahmic script (with a virama, a vowel sign or a
// nukta), sorted by each collator whose order of them differs from the root's: random text
// rarely holds the clusters these tailorings move.
if (!values.only || values.only === 'conjuncts') {
  const scripts = [[0x905, 0x939, 0x94D, 0x93E, 0x93C], [0x985, 0x9B9, 0x9CD, 0x9BE, 0x9BC], [0xA05, 0xA39, 0xA4D, 0xA3E, 0xA3C],
    [0xA85, 0xAB9, 0xACD, 0xABE, 0xABC], [0xB05, 0xB39, 0xB4D, 0xB3E, 0xB3C], [0xB85, 0xBB9, 0xBCD, 0xBBE, 0xBD7],
    [0xC05, 0xC39, 0xC4D, 0xC3E, 0xC55], [0xC85, 0xCB9, 0xCCD, 0xCBE, 0xCBC], [0xD05, 0xD3A, 0xD4D, 0xD3E, 0xD57],
    [0xD85, 0xDC6, 0xDCA, 0xDCF, 0xDDF], [0x1000, 0x102A, 0x1039, 0x102C, 0x103A], [0x1780, 0x17B3, 0x17D2, 0x17B6, 0x17C6],
    [0xE81, 0xEAE, 0xEBA, 0xEB2, 0xEC8], [0xF40, 0xF6C, 0xF84, 0xF71, 0xF90]];
  const lists = scripts.map(([first, last, ...marks]) => {
    const letters = [];
    for (let code = first; code <= last; code++) if (/\p{L}/u.test(String.fromCodePoint(code))) letters.push(String.fromCodePoint(code));
    const [virama] = marks.map(mark => String.fromCodePoint(mark));
    const words = new Set();
    for (const letter of letters) {
      words.add(letter);
      for (const mark of marks) words.add(letter + String.fromCodePoint(mark));
      words.add(letter + virama + '\u200D');
      for (const other of letters) words.add(letter + other).add(letter + virama + other);
    }
    return [...words];
  });
  const root = new Intl.Collator('und');
  const sorts = [];
  for (const tag of COLLATION_LOCALES) {
    const collator = new Intl.Collator(tag);
    lists.forEach((words, index) => {
      if (words.slice().sort(root.compare).join() !== words.slice().sort(collator.compare).join()) sorts.push([tag, index]);
    });
  }
  const source = `const LISTS: string[][] = ${JSON.stringify(lists)};
function sorted(collator: Intl.Collator, index: number): string {
  const words = (LISTS[index] ?? []).slice();
  words.sort(collator.compare);
  return words.join(' ');
}
export function conjuncts(): string {
  const lines: string[] = [];
${sorts.map(([tag, index]) => `  lines.push(${JSON.stringify(tag + ' ')} + sorted(new Intl.Collator(${JSON.stringify(tag)}), ${index}));`).join('\n')}
  return lines.join('\\n');
}
`;
  compare('conjuncts', await outputs('conjuncts', source, ['conjuncts']));
  console.log(`conjuncts: ${lists.reduce((sum, words) => sum + words.length, 0)} strings in ${lists.length} scripts, `
    + `${sorts.length} tailored sorts`);
}

if (!values.only || values.only === 'segmentation') {
  const texts = Number(values.texts);
  const result = await outputs('segmentation', segmentationProgram({ seed, texts, locales: SEGMENTATION_LOCALES }),
    ['segmentation', 'shapes']);
  compare('segmentation', result);
  console.log(`segmentation: ${texts} texts in ${SEGMENTATION_LOCALES.length} locales, grapheme and sentence `
    + `(${texts * SEGMENTATION_LOCALES.length * 2} segmentations)`);
}

// Word segmentation: its rules with and without POSIX, and locales whose text it splits with
// dictionaries (all locales share the rules and dictionaries).
const WORD_LOCALES = ['en', 'ja', 'th', 'ko', 'en-US-u-va-posix'];
if (!values.only || values.only === 'words') {
  const texts = Number(values.texts);
  compare('words', await outputs('words', wordSegmentationProgram({ seed, texts, locales: WORD_LOCALES }), ['words']));
  console.log(`words: ${texts} texts in ${WORD_LOCALES.length} locales (${texts * WORD_LOCALES.length} segmentations)`);
}

console.log(failures ? `${failures} lines differ` : 'every line matches Node.js');
process.exitCode = failures ? 1 : 0;
