// The host platform layer, third part: Node.js built-in modules (`node:path`, ...), each
// compared with Node on generated inputs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, matchesNode, matchesNodeIn, runRust, workspace } from './support/host.mjs';

// A deterministic pseudo-random source for generated inputs (mulberry32).
function random(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CODES = `
function codes(text: string): string {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out.push(code < 32 || code > 126 ? '#' + code : text.charAt(i));
  }
  return out.join('');
}
`;

// Path pieces that reach every branch of Node.js's path functions: separators of both kinds,
// dots, drive letters, UNC and device roots, Windows device names, and text whose case mapping
// changes its length.
const PIECES = ['/', '\\', '//', '\\\\', '.', '..', '...', 'a', 'B', 'foo', 'x.txt', '.git', 'a.b.c', 'C:', 'c:', 'z:', '1:', ':',
  'CON', 'con:', 'NUL:', 'COM1:', 'LPT\u00b9:', 'aux.txt', '?', '\\\\?\\', '\\\\.\\', '//server/share', '\\\\srv\\sh\\',
  '\u0130', '\u0131', '\u03a3', '\u00e9', '\uD800', ' ', 'UNC'];

function paths(seed, count) {
  const next = random(seed);
  const out = ['', '/', '\\', '.', '..', 'C:', 'C:\\', 'C:/', 'c:a', '\\\\server\\share', '\\\\server\\share\\x', '//a/b/c',
    '\\\\?\\C:\\x', '\\\\.\\COM1', 'CON', 'con:', 'NUL:foo', 'a/../..', '/a/b/../../..', 'foo.', '.foo', '..foo', 'a.b.', 'x/.ext',
    'file:stream', 'C:foo\\..\\..', '\u0130X/\u0131y', '\u03a3/\u03a3\u03a3'];
  for (let i = 0; i < count; i++) {
    let text = '';
    const length = 1 + Math.floor(next() * 6);
    for (let j = 0; j < length; j++) text += PIECES[Math.floor(next() * PIECES.length)];
    out.push(text);
  }
  return out;
}

test('node:path matches Node for the POSIX and Windows variants and the default', async t => {
  const one = paths(31, 260);
  const next = random(5);
  const pick = () => one[Math.floor(next() * one.length)];
  const pairs = Array.from({ length: 260 }, () => [pick(), pick()]);
  const triples = Array.from({ length: 80 }, () => [pick(), pick(), pick()]);
  const source = `import path from 'node:path';
import { posix, win32 } from 'node:path';
import * as namespace from 'path';
import { join, sep, delimiter, basename as base } from 'node:path';
${CODES}
const ONE: readonly string[] = ${JSON.stringify(one)};
const PAIRS: readonly (readonly [string, string])[] = ${JSON.stringify(pairs)};
const TRIPLES: readonly (readonly [string, string, string])[] = ${JSON.stringify(triples)};

function singles(f: (text: string) => string): string {
  const out: string[] = [];
  for (const text of ONE) out.push(codes(f(text)));
  return out.join('|');
}
function doubles(f: (a: string, b: string) => string): string {
  const out: string[] = [];
  for (const [a, b] of PAIRS) out.push(codes(f(a, b)));
  return out.join('|');
}
function parsed(f: (text: string) => path.ParsedPath): string {
  const out: string[] = [];
  for (const text of ONE) {
    const { root, dir, base, ext, name } = f(text);
    out.push([root, dir, base, ext, name].map(codes).join(','));
  }
  return out.join('|');
}

export function posixNormalize(): string { return singles(text => posix.normalize(text)); }
export function win32Normalize(): string { return singles(text => win32.normalize(text)); }
export function defaultNormalize(): string { return singles(text => path.normalize(text)); }
export function posixDirname(): string { return singles(text => path.posix.dirname(text)); }
export function win32Dirname(): string { return singles(text => path.win32.dirname(text)); }
export function posixBasename(): string { return singles(text => posix.basename(text)); }
export function win32Basename(): string { return singles(text => win32.basename(text)); }
export function posixBasenameSuffix(): string { return doubles((a, b) => posix.basename(a, b)); }
export function win32BasenameSuffix(): string { return doubles((a, b) => win32.basename(a, b)); }
export function basenameExt(): string { return singles(text => base(text, '.txt') + namespace.basename(text, 'o')); }
export function posixExtname(): string { return singles(text => posix.extname(text)); }
export function win32Extname(): string { return singles(text => win32.extname(text)); }
export function absolute(): string {
  return singles(text => String(posix.isAbsolute(text)) + String(win32.isAbsolute(text)) + String(path.isAbsolute(text)));
}
export function posixParse(): string { return parsed(text => posix.parse(text)); }
export function win32Parse(): string { return parsed(text => win32.parse(text)); }
export function posixJoin(): string { return doubles((a, b) => posix.join(a, b)); }
export function win32Join(): string { return doubles((a, b) => win32.join(a, b)); }
export function joinMany(): string {
  const out: string[] = [];
  for (const [a, b, c] of TRIPLES) out.push(codes(join(a, b, c)) + codes(win32.join(...[a, b], c)) + codes(posix.join()));
  return out.join('|');
}
export function posixRelative(): string { return doubles((a, b) => posix.relative(a, b)); }
export function win32Relative(): string { return doubles((a, b) => win32.relative(a, b)); }
export function posixResolve(): string { return doubles((a, b) => posix.resolve('/root', a, b)); }
export function win32Resolve(): string { return doubles((a, b) => win32.resolve('D:\\\\root', a, b)); }
export function namespaced(): string { return singles(text => win32.toNamespacedPath('Q:\\\\' + text) + posix.toNamespacedPath(text)); }
export function formatted(): string {
  const out: string[] = [];
  for (const [a, b] of PAIRS) {
    out.push(codes(posix.format({ dir: a, base: b })) + codes(win32.format({ root: a, name: b, ext: 'txt' }))
      + codes(path.format({ root: b, dir: b, ext: '.x' })) + codes(posix.format({ name: a, ext: b })));
  }
  return out.join('|');
}
export function constants(): string {
  return [sep, delimiter, posix.sep, win32.sep, posix.delimiter, win32.delimiter, String(path.sep === namespace.sep)].join(' ');
}
`;
  await matchesNode(t, source);
});

test('node:path reads the current directory and the drive directories as Node does', async t => {
  const source = `import path from 'node:path';
export function current(): string {
  return [path.resolve(), path.resolve(''), path.resolve('.'), path.resolve('a', '..', 'b'), path.posix.resolve('x'),
    path.win32.resolve('x'), path.win32.resolve(''), path.relative('.', '..'), path.win32.resolve('C:x'), path.win32.resolve('q:')].join('|');
}
`;
  await matchesNode(t, source);
});

test('node:path evaluates parse inputs and format components once in source order', async t => {
  await matchesNode(t, `
import path, { posix, win32, format } from 'node:path';
let trace = '';
function next(value: string): string { trace += '[' + value + ']'; return value; }
function make(): path.FormatInputPathObject {
  trace += 'make';
  return { dir: '/tmp', name: 'part', ext: 'xml' };
}
function render(parts: path.FormatInputPathObject): string { return posix.format(parts); }
export function roundtrip(): string {
  const parsed = posix.parse(next('/one/f.txt'));
  const win = win32.format(win32.parse(next('C:/two/thing.tar.gz')));
  const mixed = path.win32.posix.format(make());
  const ordered = format({ ext: next('zip'), name: next('n'), root: next('/'), base: next('b'), dir: next('d') });
  const stored = { name: 'book', ext: 'xlsx' };
  const present = { dir: '/home', name: 'sheet' };
  return [posix.format(parsed), win, mixed, ordered, posix.format(stored), render({ root: '/', base: 'x' }),
    posix.format({ ...present, ext: 'xml' }), posix.format({ base: undefined, name: 'a' }),
    path.parse(next('/last')).root, trace].join('|');
}
`);
});

test('node:path aliases retain their variant and respect local shadowing', async t => {
  await matchesNode(t, `
import path, { join as joinDefault } from 'node:path';
import * as ns from 'node:path/posix';
const paths = path;
const windows = paths['win32'];
const { join: combine, sep, delimiter, posix: other } = windows;
const join = other.join;
function local(join: string): string { return join; }
export function aliases(): string {
  const p = process.getBuiltinModule('node:path');
  const q = p;
  const f = q.join;
  const copy = f;
  const { dirname, basename: file } = ns;
  const parse = windows['parse'];
  const parts = parse(combine('C:/work', 'a.txt'));
  return [sep, delimiter, join('one', 'two'), local('shadow'), combine('one', 'two'),
    copy('a', 'b'), joinDefault('a', 'b'), dirname('/one/two.txt'), file('/one/two.txt'),
    parts.dir, paths['posix']['sep'], windows.posix.win32['join']('one', 'two'),
    q.sep, f?.('a', 'b'), String(paths?.posix?.join?.('a', 'b').length)].join('|');
}
`);
});

test('node:path forms the layer does not provide fail at conversion', t => {
  const failures = [
    ["import path from 'node:path';\nexport function f(): number { let g = path.join; g = path.resolve; return g('a').length; }\n", 'path.join can only be called'],
    ["import path from 'node:path';\nexport function f(): string { const p = path; return JSON.stringify(p); }\n", 'a path module is not a value'],
  ];
  for (const [source, message] of failures) {
    const space = workspace(t);
    space.write('entry.ts', source);
    const { status, stderr } = space.compile();
    assert.notEqual(status, 0, source);
    assert.match(stderr, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')), source);
  }
});

// JSON with NaN for the numbers JSON cannot hold.
const literal = value => JSON.stringify(value).replace(/null/gu, 'NaN');

test('local-time Dates match Node across time zones, transitions and far dates', async t => {
  const next = random(77);
  const times = [0, -1, 1, NaN, 8.64e15, -8.64e15, -62198755200000, 253402300799999, -1e14, 1e14];
  for (let i = 0; i < 300; i++) times.push(Math.round((next() * 2 - 1) * 8.64e15 * (next() < 0.7 ? 0.0003 : 1)));
  // Around the 2024 transitions of New York, Lord Howe and Chatham, every 15 minutes.
  for (const start of [Date.UTC(2024, 2, 10, 5), Date.UTC(2024, 10, 3, 4), Date.UTC(2024, 3, 6, 14), Date.UTC(2024, 9, 5, 15),
    Date.UTC(2024, 3, 6, 13), Date.UTC(2024, 8, 28, 13)]) {
    for (let k = 0; k < 16; k++) times.push(start + k * 900_000);
  }
  const fields = [[2024, 2, 10, 2, 30], [2024, 10, 3, 1, 30], [2024, 3, 7, 1, 45], [2024, 9, 6, 2, 15], [2024, 8, 29, 2, 50],
    [2024, 3, 7, 3, 10], [99, 0], [0, 0, 1], [-1, 11, 31, 23, 59, 59, 999], [275760, 8, 13], [275760, 8, 12, 14], [-271821, 3, 20],
    [-271821, 3, 19, 10], [1970, 0, 1, 0, 0, 0, 0.9], [2024, 0, 1, 24 * 400], [2024, NaN], [1883, 10, 18, 12], [1900, 0, 1]];
  for (let i = 0; i < 200; i++) {
    const year = next() < 0.8 ? 1600 + Math.floor(next() * 600) : Math.floor((next() * 2 - 1) * 280000);
    fields.push([year, Math.floor(next() * 14) - 1, Math.floor(next() * 33), Math.floor(next() * 26), Math.floor(next() * 61),
      Math.floor(next() * 61), Math.floor(next() * 1000)]);
  }
  const setters = [];
  for (let i = 0; i < 120; i++) {
    setters.push([times[Math.floor(next() * times.length)], Math.floor(next() * 7),
      [Math.floor(next() * 3000) - 500, Math.floor(next() * 30) - 5, Math.floor(next() * 70) - 5, next() < 0.1 ? NaN : Math.floor(next() * 2000)]]);
  }
  const source = `
const TIMES: readonly number[] = ${literal(times)};
const FIELDS: readonly (readonly number[])[] = ${literal(fields)};
const SETTERS: readonly (readonly number[])[] = ${literal(setters.map(([time, which, raw]) => [time, which, ...raw]))};

export function getters(): string {
  const out: string[] = [];
  for (const time of TIMES) {
    const d = new Date(time);
    out.push([d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(),
      d.getMilliseconds(), d.getTimezoneOffset()].join(',') + ' ' + d.toDateString());
  }
  return out.join('|');
}
export function constructed(): string {
  const out: string[] = [];
  for (const v of FIELDS) {
    let d: Date;
    if (v.length === 2) d = new Date(v[0] ?? 0, v[1] ?? 0);
    else if (v.length === 3) d = new Date(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
    else if (v.length === 4) d = new Date(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0);
    else if (v.length === 5) d = new Date(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0, v[4] ?? 0);
    else d = new Date(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0, v[4] ?? 0, v[5] ?? 0, v[6] ?? 0);
    out.push(String(d.getTime()) + ':' + d.getHours());
  }
  return out.join('|');
}
export function set(): string {
  const out: string[] = [];
  for (const s of SETTERS) {
    const d = new Date(s[0] ?? 0);
    const which = s[1] ?? 0;
    const x = s[2] ?? 0, y = s[3] ?? 0, z = s[4] ?? 0, w = s[5] ?? 0;
    const r = which === 0 ? d.setFullYear(x, y % 12, z) : which === 1 ? d.setMonth(y, z) : which === 2 ? d.setDate(z)
      : which === 3 ? d.setHours(y, z, w % 60, w) : which === 4 ? d.setMinutes(z, w % 60) : which === 5 ? d.setSeconds(z, w)
      : d.setMilliseconds(w) + d.setFullYear(x);
    out.push(String(r) + '/' + d.getTime());
  }
  return out.join('|');
}
`;
  await matchesNodeIn(t, source, ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kolkata', 'Pacific/Chatham',
    'Europe/Dublin', 'EST5EDT', 'PST', 'GMT+05:30', 'GMT-0130', 'JST-9', 'america/new_york', 'Factory', 'Asia/Calcutta',
    // ICU reads TZ differently on Unix (an abbreviation glibc doesn't know is UTC, a POSIX string its offset)
    'GMT+05', 'UTC+5', 'CST', 'EST', 'HST', ':America/New_York', 'posix/America/New_York']
    .map(TZ => ({ TZ })).concat([{ TZ: undefined }]));
});

test('process: argv, env, cwd, platform, version and exit match Node', async t => {
  const source = `
export function args(): string {
  return String(process.argv.length) + ' ' + process.argv.slice(2).join(',');
}
export function environment(): string {
  const name = 'TSR_' + 'SAMPLE';
  return [process.env.TSR_SAMPLE ?? '<none>', process.env[name] ?? '<none>', process.env.TSR_MISSING ?? '<none>',
    String(process.env[''] === undefined), String(process.env['A=B'] === undefined)].join('|');
}
export function directory(): string {
  return process.cwd();
}
export function host(): string {
  return [process.platform, process.version, String(typeof globalThis.process === 'object')].join(' ');
}
`;
  await matchesNodeIn(t, source, [{ TSR_SAMPLE: 'café \u{1F600}' }, { TSR_SAMPLE: '' }]);
});

test('process.exit ends the program with its code', async t => {
  const space = workspace(t);
  space.write('entry.ts', `export function main(): number {
  if (process.argv.length > 0) process.exit(3);
  return 1;
}
`);
  assert.equal(space.compile().status, 0, space.compile().stderr);
  const { status, stdout } = runRust(space.read('generated.rs'), dependencies(space), ['main'], space.root);
  assert.equal(status, 3);
  assert.equal(stdout, '');
});

test('process.exitCode, process.versions and getBuiltinModule match Node', async t => {
  const source = `import { posix } from 'node:path';
const fs = process.getBuiltinModule('node:fs');
const url = process.getBuiltinModule('url');

function attempt(code: number): string {
  try {
    process.exitCode = code;
    return String(process.exitCode);
  } catch (error) {
    return error instanceof RangeError ? 'RangeError ' + error.message : 'other';
  }
}

export function exitCodes(): string {
  const out = [String(process.exitCode)];
  for (const code of [0, 3, -1, -0, 2 ** 31, 2 ** 32 + 5, -(2 ** 31) - 1, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), 1e21, 1e300, 1.5,
    -0.25, 1e-7, 123.456, NaN, Infinity, -Infinity, 4294967297.5]) {
    out.push(attempt(code));
  }
  process.exitCode = undefined;
  out.push(String(process.exitCode));
  return out.join('|');
}
export function versions(): string {
  return [process.versions.node, process.versions.v8, process.versions.uv, process.versions.unicode, process.versions.tz,
    String(process.version === 'v' + process.versions.node)].join('|');
}
export function builtins(): string {
  const path = process.getBuiltinModule('node:path');
  const win32 = process.getBuiltinModule('path/win32');
  fs.writeFileSync('builtin.txt', 'via getBuiltinModule');
  return [path.join('a', 'b'), win32.join('a', 'b'), posix.join('c', 'd'), process.getBuiltinModule('fs').readFileSync('builtin.txt', 'utf8'),
    url.pathToFileURL('/x y', { windows: false }).href, String(fs.existsSync('builtin.txt'))].join('|');
}
export async function typeofs(): Promise<string> {
  const timer = setTimeout(() => {}, 0);
  clearTimeout(timer);
  const ticker = setInterval(() => {}, 1e9);
  clearInterval(ticker);
  const kind = typeof process;
  return [kind, typeof process.cwd, typeof process.versions, typeof process.getBuiltinModule, typeof timer,
    String(typeof ticker === 'object'), typeof URL, typeof globalThis.process].join('|');
}
`;
  await matchesNode(t, source);
});

test('process.exit() without a code ends the program with process.exitCode', async t => {
  const space = workspace(t);
  space.write('entry.ts', `export function main(): number {
  process.exitCode = 2 ** 32 + 9;
  if (process.argv.length > 0) process.exit();
  return 1;
}
export function status(): number {
  return 0;
}
`);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const { status, stdout } = runRust(space.read('generated.rs'), dependencies(space), ['main'], space.root);
  assert.equal(status, 9);
  assert.equal(stdout, '');
});

test('getBuiltinModule and process forms the layer cannot make exact fail at conversion', t => {
  const cases = [
    ['export function f(): string { const p = process.getBuiltinModule("node:path"); let q = p; return q.sep; }', /not a value/u],
    ['const z = process.getBuiltinModule("node:zlib"); export const n = 1;', /does not provide/u],
    ['export function f(name: "fs"): boolean { return process.getBuiltinModule(name).existsSync("x"); }', /name literal/u],
    ['export function f(): string { return JSON.stringify(process.versions); }', /read by name/u],
    ['export function f(): void { process.exitCode ??= 1; }', /only = assigns/u],
    ['export function f(): string { let t: ReturnType<typeof setTimeout> | undefined; if (Math.random() > 2) t = setTimeout(() => {}, 1); return typeof t; }', /may be undefined/u],
  ];
  for (const [source, message] of cases) {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
