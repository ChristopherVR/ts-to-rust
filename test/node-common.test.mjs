import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('process.env supports keys, values, entries, in, Object.hasOwn and spread as Node.js does', async t => {
  await matchesNode(t, `
export function run(): string {
  const keys = Object.keys(process.env);
  const values = Object.values(process.env);
  const entries = Object.entries(process.env);
  const copy: Record<string, string | undefined> = { ...process.env, __TSR_EXTRA: 'yes' };
  const hasPath = 'PATH' in process.env || 'Path' in process.env;
  const hasMissing = '__TSR_DEFINITELY_MISSING_VAR__' in process.env;
  const ownMissing = Object.hasOwn(process.env, '__TSR_DEFINITELY_MISSING_VAR__');
  const firstKey = keys[0] ?? '';
  const ownFirst = Object.hasOwn(process.env, firstKey);
  const entryMatch = entries.length === keys.length && values.length === keys.length
    && entries[0]?.[0] === firstKey && entries[0]?.[1] === values[0];
  return [
    keys.length > 0,
    entryMatch,
    hasPath,
    hasMissing,
    ownMissing,
    ownFirst,
    copy['__TSR_EXTRA'],
    copy[firstKey] === process.env[firstKey],
  ].join('|');
}
`);
});

test('node:timers/promises supports AbortSignal in setTimeout, setImmediate and scheduler.wait', async t => {
  await matchesNode(t, `
import { setTimeout as delay, setImmediate as nextImm, scheduler } from 'node:timers/promises';

export async function run(): Promise<string> {
  const out: string[] = [];

  // 1. Non-aborted with signal
  const acOk = new AbortController();
  out.push(await delay(5, 'ok', { signal: acOk.signal }));
  out.push(await nextImm('imm', { signal: acOk.signal }));
  await scheduler.wait(5, { signal: acOk.signal });
  out.push('waited');

  // 2. Pre-aborted with default reason
  const acPre = new AbortController();
  acPre.abort();
  try {
    await delay(50, 'x', { signal: acPre.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code, e.message, e.cause instanceof Error ? e.cause.name : 'no'].join(':'));
    }
  }

  // 3. Mid-wait abort with custom reason
  const acMid = new AbortController();
  setTimeout(() => acMid.abort('stop'), 10);
  try {
    await scheduler.wait(200, { signal: acMid.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code, e.message, String(e.cause)].join(':'));
    }
  }

  // 4. Pre-aborted setImmediate
  try {
    await nextImm('y', { signal: acPre.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code].join(':'));
    }
  }

  return out.join('|');
}
`);
});

test('util.stripVTControlCharacters and os.machine match Node.js', async t => {
  await matchesNode(t, `
import { stripVTControlCharacters } from 'node:util';
import { machine } from 'node:os';

export function run(): string {
  const colored = '\\x1b[31mred\\x1b[0m and \\x1b[1;32mbold green\\x1b[0m';
  const link = '\\x1b]8;;https://example.com\\x07click\\x1b]8;;\\x07';
  const plain = 'plain text 123';
  return [
    stripVTControlCharacters(colored),
    stripVTControlCharacters(link),
    stripVTControlCharacters(plain),
    machine(),
  ].join('|');
}
`);
});

test('os.devNull and process.versions enumeration and dynamic reads match Node.js', async t => {
  await matchesNode(t, `
import os, { devNull } from 'node:os';

export function run(): string {
  const keys = Object.keys(process.versions);
  const values = Object.values(process.versions);
  const entries = Object.entries(process.versions);
  const copy: Record<string, string | undefined> = { ...process.versions, extra: '1' };
  const k: string = 'node';
  const missing: string = '__missing__';
  const known: keyof typeof process.versions = 'v8';
  return [
    devNull === os.devNull,
    devNull,
    keys.includes('node'),
    keys.length === values.length && keys.length === entries.length,
    'node' in process.versions,
    'toString' in process.versions,
    '__missing__' in process.versions,
    Object.hasOwn(process.versions, 'node'),
    Object.hasOwn(process.versions, 'toString'),
    process.versions[k] === process.versions.node,
    process.versions[missing] === undefined,
    process.versions[known] === process.versions.v8,
    copy['node'] === process.versions.node,
    copy['extra'],
  ].join('|');
}
`);
});

test('assert.strict.notDeepEqual and node:assert/strict notDeepEqual match Node.js', async t => {
  await matchesNode(t, `
import assert from 'node:assert';
import { notDeepEqual } from 'node:assert/strict';

export function run(): string {
  const out: string[] = [];
  notDeepEqual({ a: 1 }, { a: 2 });
  assert.strict.notDeepEqual([1, 2], [1, 3]);
  out.push('ok');
  try {
    notDeepEqual({ a: 1 }, { a: 1 }, 'same obj');
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) out.push(e.name + ':' + e.message);
  }
  try {
    assert.strict.notDeepEqual([1, 2], [1, 2]);
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) out.push(e.name);
  }
  return out.join('|');
}
`);
});

test('util.styleText matches Node.js', async t => {
  await matchesNode(t, `
import { styleText } from 'node:util';

export function run(): string {
  const out: string[] = [
    styleText('red', 'plain-non-tty'),
    styleText('red', 'hi', { validateStream: false }),
    styleText(['bold', 'green'], 'ok', { validateStream: false }),
    styleText('red', 'a ' + styleText('blue', 'b', { validateStream: false }) + ' c', { validateStream: false }),
    styleText(['bgYellow', 'black'], 'warn', { validateStream: false }),
  ];
  try {
    styleText('notARealStyle' as 'red', 'x', { validateStream: false });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) out.push(e.name);
  }
  return out.join('|');
}
`);
});

test('fs.Stats Date properties and statSync/lstatSync throwIfNoEntry match Node.js', async t => {
  await matchesNode(t, `
import { statSync, lstatSync } from 'node:fs';

export function run(): string {
  const missing = statSync('__tsr_missing_path_batch7__', { throwIfNoEntry: false });
  const lmissing = lstatSync('__tsr_missing_path_batch7__', { throwIfNoEntry: false });
  const existing = statSync('package.json', { throwIfNoEntry: false });
  const lexisting = lstatSync('package.json', { throwIfNoEntry: true });
  return [
    missing === undefined,
    lmissing === undefined,
    existing !== undefined,
    existing !== undefined && existing.isFile(),
    existing !== undefined && existing.mtime instanceof Date,
    existing !== undefined && existing.atime instanceof Date,
    existing !== undefined && existing.ctime instanceof Date,
    existing !== undefined && existing.birthtime instanceof Date,
    existing !== undefined && existing.mtime.getTime() === Math.trunc(existing.mtimeMs),
    lexisting.mtime.getTime() === Math.trunc(lexisting.mtimeMs),
  ].join('|');
}
`);
});

test('crypto.randomInt and crypto.randomFillSync match Node.js', async t => {
  await matchesNode(t, `
import { randomInt, randomFillSync } from 'node:crypto';

export function run(): string {
  const out: string[] = [];
  const a = randomInt(100);
  const b = randomInt(-50, 50);
  const c = randomInt(7, 8);
  out.push(String(Number.isInteger(a) && a >= 0 && a < 100));
  out.push(String(Number.isInteger(b) && b >= -50 && b < 50));
  out.push(String(c));

  const pairs: [number, number][] = [[0, 0], [5, 3], [1.5, 10], [0, 2 ** 48]];
  for (const [min, max] of pairs) {
    try {
      randomInt(min, max);
      out.push('unexpected');
    } catch (e) {
      if (e instanceof Error) out.push(e.name + ':' + e.message);
    }
  }

  const buf = Buffer.alloc(16);
  const ret = randomFillSync(buf, 4, 8);
  out.push(String(ret === buf));
  out.push(String(buf[0] === 0 && buf[3] === 0 && buf[12] === 0 && buf[15] === 0));
  const full = Buffer.alloc(16);
  randomFillSync(full);
  let nonZero = false;
  for (let i = 0; i < full.length; i++) {
    if (full[i] !== 0) nonZero = true;
  }
  out.push(String(nonZero));

  try {
    randomFillSync(Buffer.alloc(4), 2, 3);
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) out.push(e.name + ':' + e.message);
  }
  try {
    randomFillSync(Buffer.alloc(4), -1);
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) out.push(e.name + ':' + e.message);
  }
  return out.join('|');
}
`);
});

test('fs.readdirSync and fs.promises.readdir support withFileTypes (Dirent) and recursive as Node.js does', async t => {
  await matchesNode(t, `
import { readdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';

export async function run(): Promise<string> {
  const flatDirents = readdirSync('examples/text-stats', { withFileTypes: true })
    .map(d => [d.name, d.parentPath, d.path, d.isFile(), d.isDirectory(), d.isSymbolicLink()].join(':'))
    .sort();
  const recNames = readdirSync('examples/text-stats', { recursive: true }).sort();
  const recDirents = (await readdir('examples/text-stats', { recursive: true, withFileTypes: true }))
    .map(d => [d.parentPath, d.name, d.isFile(), d.isDirectory()].join(':'))
    .sort();
  const asyncRec = (await readdir('examples/text-stats', { recursive: true })).sort();
  return [
    flatDirents.join(','),
    recNames.join(','),
    recNames.join(',') === asyncRec.join(','),
    recDirents.join(','),
  ].join('|');
}
`);
});

test('node:querystring parse, stringify, escape and unescape match Node.js', async t => {
  await matchesNode(t, `
import qs, { parse, stringify, escape, unescape, decode, encode } from 'node:querystring';

export function run(): string {
  const p1 = parse('a=1&b=hello+world&a=2&c=');
  const p2 = qs.parse('x:1;y:2', ';', ':');
  const p3 = decode('a=1&b=2&c=3', '&', '=', { maxKeys: 2 });
  const pEmpty = parse('');
  const s1 = stringify({ a: 'hello world', b: ['1', '2'], c: true, d: 42 });
  const s2 = encode({ x: 1, y: 2 }, ';', ':');
  return [
    JSON.stringify(p1),
    JSON.stringify(p2),
    JSON.stringify(p3),
    JSON.stringify(pEmpty),
    s1,
    s2,
    escape('a b+c&d=e%f'),
    unescape('a+b%20c%26d'),
  ].join('|');
}
`);
});

test('fs.cpSync and fs.promises.cp copy files and directories recursively as Node.js does', async t => {
  await matchesNode(t, `
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function run(): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), 'tsr-cp-test-'));
  try {
    mkdirSync(join(base, 'src', 'sub'), { recursive: true });
    writeFileSync(join(base, 'src', 'a.txt'), 'hello');
    writeFileSync(join(base, 'src', 'sub', 'b.txt'), 'world');

    cpSync(join(base, 'src'), join(base, 'dst1'), { recursive: true });
    await cp(join(base, 'src'), join(base, 'dst2'), { recursive: true });

    // force: false skips existing file
    writeFileSync(join(base, 'dst1', 'a.txt'), 'kept');
    cpSync(join(base, 'src'), join(base, 'dst1'), { recursive: true, force: false });

    // force: false + errorOnExist: true throws
    let existedErr = 'none';
    try {
      cpSync(join(base, 'src', 'a.txt'), join(base, 'dst1', 'a.txt'), { force: false, errorOnExist: true });
    } catch (e) {
      if (e instanceof Error) existedErr = e.name;
    }

    return [
      readFileSync(join(base, 'dst1', 'a.txt'), 'utf8'),
      readFileSync(join(base, 'dst1', 'sub', 'b.txt'), 'utf8'),
      readFileSync(join(base, 'dst2', 'a.txt'), 'utf8'),
      readFileSync(join(base, 'dst2', 'sub', 'b.txt'), 'utf8'),
      existedErr,
    ].join('|');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
`);
});

test('util.parseArgs matches Node.js', async t => {
  await matchesNode(t, `
import { parseArgs } from 'node:util';

export function run(): string {
  const r1 = parseArgs({
    args: ['-ab', '--name=alice', '-o', 'out.txt', '--tag', 'x', '--tag=y', '--', '--not-a-flag', 'pos1'],
    options: {
      alpha: { type: 'boolean', short: 'a' },
      beta: { type: 'boolean', short: 'b' },
      name: { type: 'string' },
      out: { type: 'string', short: 'o' },
      tag: { type: 'string', multiple: true },
      mode: { type: 'string', default: 'fast' },
    },
    allowPositionals: true,
  });
  const r2 = parseArgs({
    args: ['--no-color', '-v'],
    options: {
      color: { type: 'boolean', default: true },
      verbose: { type: 'boolean', short: 'v' },
    },
    allowNegative: true,
  });
  const errs: string[] = [];
  try {
    parseArgs({ args: ['--unknown'], options: {} });
  } catch (e) {
    if (e instanceof Error) errs.push(e.name + ':' + e.message);
  }
  try {
    parseArgs({ args: ['pos'], options: {} });
  } catch (e) {
    if (e instanceof Error) errs.push(e.name + ':' + e.message);
  }
  try {
    parseArgs({ args: ['--name'], options: { name: { type: 'string' } } });
  } catch (e) {
    if (e instanceof Error) errs.push(e.name + ':' + e.message);
  }
  return [
    JSON.stringify(r1),
    JSON.stringify(r2),
    errs.join(';'),
  ].join('|');
}
`);
});

test('crypto.pbkdf2Sync and crypto.hkdfSync match Node.js', async t => {
  await matchesNode(t, `
import { pbkdf2Sync, hkdfSync } from 'node:crypto';

export function run(): string {
  const k1 = pbkdf2Sync('password', 'salt', 1000, 32, 'sha256').toString('hex');
  const k2 = pbkdf2Sync(Buffer.from('pw'), Buffer.from('sa'), 100, 16, 'sha512').toString('hex');
  const h1 = Buffer.from(hkdfSync('sha256', 'secret', 'salt', 'info', 32)).toString('hex');
  const h2 = Buffer.from(hkdfSync('sha256', 'key', '', '', 16)).toString('hex');
  const errs: string[] = [];
  try { pbkdf2Sync('p', 's', 1, 0, 'sha1'); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  try { hkdfSync('sha256', 'k', 's', 'i', 0); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  try { pbkdf2Sync('p', 's', 0, 16, 'sha256'); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  try { pbkdf2Sync('p', 's', 10, -1, 'sha256'); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  try { hkdfSync('sha256', 'k', 's', 'i', -1); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  try { hkdfSync('sha256', 'k', 's', 'i', 255 * 32 + 1); } catch (e) { if (e instanceof Error) errs.push(e.name + ':' + e.message); }
  return [k1, k2, h1, h2, errs.join(';')].join('|');
}
`);
});

test('fs link, symlink and readlink (sync and promises) match Node.js', async t => {
  await matchesNode(t, `
import { linkSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { link, readlink, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function run(): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), 'tsr-link-test-'));
  try {
    const src = join(base, 'src.txt');
    const hard1 = join(base, 'hard1.txt');
    const hard2 = join(base, 'hard2.txt');
    const sym1 = join(base, 'sym1.txt');
    const sym2 = join(base, 'sym2.txt');
    writeFileSync(src, 'hello-links');

    linkSync(src, hard1);
    await link(src, hard2);

    let symResult = '';
    try {
      symlinkSync(src, sym1, 'file');
      await symlink(src, sym2, 'file');
      symResult = [
        readlinkSync(sym1) === src,
        (await readlink(sym2)) === src,
        lstatSync(sym1).isSymbolicLink(),
        readFileSync(sym1, 'utf8'),
      ].join(':');
    } catch (e) {
      symResult = e instanceof Error ? e.name : 'err';
    }

    return [
      readFileSync(hard1, 'utf8'),
      readFileSync(hard2, 'utf8'),
      symResult,
    ].join('|');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
`);
});

test('fs chmod and utimes (sync and promises) match Node.js', async t => {
  await matchesNode(t, `
import { chmodSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { chmod, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function run(): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), 'tsr-utimes-test-'));
  try {
    const file = join(base, 'a.txt');
    writeFileSync(file, 'hi');

    const d1 = new Date('2025-01-15T12:00:00.000Z');
    utimesSync(file, d1, d1);
    const ok1 = Math.floor(statSync(file).mtimeMs / 1000) === Math.floor(d1.getTime() / 1000);

    await utimes(file, 1700000000, 1700000000);
    const ok2 = Math.floor(statSync(file).mtimeMs / 1000) === 1700000000;

    chmodSync(file, 0o444);
    await chmod(file, 0o666);

    return [ok1, ok2, 'chmod-ok'].join('|');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
`);
});

test('node:child_process execFileSync and spawnSync match Node.js', async t => {
  await matchesNode(t, `
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

export function run(): string {
  const outText = execFileSync('node', ['-e', 'process.stdout.write("hello-cp")'], { encoding: 'utf8' });
  const outBuf = execFileSync('node', ['-e', 'process.stdout.write("buf-cp")']);
  const echoIn = execFileSync('node', ['-e', 'const fs = require("fs"); process.stdout.write(fs.readFileSync(0, "utf8").toUpperCase());'], {
    input: 'pipe-me',
    encoding: 'utf8',
  });
  const withCwd = execFileSync('node', ['-e', 'process.stdout.write(process.cwd())'], {
    cwd: tmpdir(),
    encoding: 'utf8',
  });

  const sp = spawnSync('node', ['-e', 'process.stdout.write("out1"); process.stderr.write("err1"); process.exit(3);'], {
    encoding: 'utf8',
  });
  const spBuf = spawnSync('node', ['-e', 'process.stdout.write("raw")']);
  const missing = spawnSync('__tsr_nonexistent_command_xyz__', [], { encoding: 'utf8' });

  let failed = false;
  try {
    execFileSync('node', ['-e', 'process.exit(2)']);
  } catch {
    failed = true;
  }

  return [
    outText,
    outBuf.toString('utf8'),
    echoIn,
    withCwd.length > 0,
    sp.pid > 0,
    sp.status,
    sp.stdout,
    sp.stderr,
    sp.error === undefined,
    spBuf.status,
    spBuf.stdout.toString('utf8'),
    missing.status === null,
    missing.error !== undefined,
    failed,
  ].join('|');
}
`);
});
