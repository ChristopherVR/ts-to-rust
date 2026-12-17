import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('expanded node:fs and node:fs/promises (stat, lstat, realpath, mkdtemp, rmdir, truncate, access) match Node.js', async t => {
  await matchesNode(t, `
import {
  writeFileSync, readFileSync, statSync, lstatSync, realpathSync,
  mkdtempSync, rmdirSync, truncateSync, accessSync, unlinkSync,
} from 'node:fs';
import {
  writeFile, readFile, stat, lstat, realpath,
  mkdtemp, rmdir, truncate, access, unlink,
} from 'node:fs/promises';
import { join } from 'node:path';

export function syncFsExtended(): string {
  const dir = mkdtempSync(join(process.cwd(), 'tsr-fs-sync-'));
  const file = join(dir, 'sample.txt');
  writeFileSync(file, 'hello world!');
  const st = statSync(file);
  const lst = lstatSync(dir);
  const realDir = realpathSync(dir);
  accessSync(file);
  truncateSync(file, 5);
  const afterTrunc = readFileSync(file, 'utf8');
  const st2 = statSync(file);
  unlinkSync(file);
  let missingErr = '';
  try {
    accessSync(file);
  } catch (e) {
    missingErr = e instanceof Error && e.message.startsWith('ENOENT:') ? 'ENOENT' : 'other';
  }
  rmdirSync(dir);
  return [
    String(st.isFile()),
    String(st.isDirectory()),
    String(st.isSymbolicLink()),
    String(st.size),
    String(st.mtimeMs > 0),
    String(lst.isDirectory()),
    String(realDir.length > 0),
    afterTrunc,
    String(st2.size),
    missingErr,
  ].join('|');
}

export async function asyncFsExtended(): Promise<string> {
  const dir = await mkdtemp(join(process.cwd(), 'tsr-fs-async-'));
  const file = join(dir, 'data.txt');
  await writeFile(file, 'abcdefghij');
  const st = await stat(file);
  const lst = await lstat(dir);
  const realDir = await realpath(dir);
  await access(file);
  await truncate(file, 4);
  const text = await readFile(file, 'utf8');
  await unlink(file);
  await rmdir(dir);
  return [
    String(st.isFile()),
    String(st.size),
    String(lst.isDirectory()),
    String(realDir.length > 0),
    text,
  ].join('|');
}
`);
});

test('errors of node:fs have the code, errno, syscall and path of Node.js', async t => {
  await matchesNode(t, `
import { readFileSync, mkdirSync, rmSync, rmdirSync, renameSync, copyFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export function sync(): string {
  try {
    readFileSync('does-not-exist.txt', 'utf8');
    return 'no';
  } catch (e: any) {
    return [String(e.code), String(e.errno), String(e.syscall), String(e.code === 'ENOENT'), String(e.message).slice(0, 6), JSON.stringify(Object.keys(e)), String('code' in e), String(Object.hasOwn(e, 'errno')), JSON.stringify(e)].join('|');
  }
}

export function typed(): string {
  try {
    readFileSync('does-not-exist.txt', 'utf8');
    return 'no';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing ' + (e as NodeJS.ErrnoException).syscall;
    return 'other';
  }
}

export function stored(): string {
  try {
    readFileSync('does-not-exist.txt', 'utf8');
    return 'no';
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return String(err.code) + ' ' + String(err.errno);
  }
}

export function guarded(): string {
  try {
    readFileSync('does-not-exist.txt', 'utf8');
    return 'no';
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return 'enoent';
    return 'other';
  }
}

export function rmDir(): string {
  mkdirSync('tsr-rm-directory', { recursive: true });
  try {
    rmSync('tsr-rm-directory');
    return 'no';
  } catch (e: any) {
    return String(e) + ' ' + JSON.stringify(e) + ' ' + String(e.name);
  } finally {
    rmdirSync('tsr-rm-directory');
  }
}

export function renamed(): string {
  try {
    renameSync('nope-a', 'nope-b');
    return 'no';
  } catch (e: any) {
    return String(e.message).includes("' -> '") + ' ' + JSON.stringify(Object.keys(e));
  }
}

export function copied(): string {
  try {
    copyFileSync('nope-a', 'nope-b');
    return 'no';
  } catch (e: any) {
    return String(e) + ' ' + JSON.stringify(e);
  }
}

export async function asyncRead(): Promise<string> {
  try {
    await readFile('does-not-exist.txt', 'utf8');
    return 'no';
  } catch (e: any) {
    return String(e.code) + String(e.errno);
  }
}
`);
});

test('errors of node:zlib and streams have the code of Node.js', async t => {
  await matchesNode(t, `
import { inflateSync, brotliDecompressSync, crc32, inflate } from 'node:zlib';

export function zlibCodes(): string {
  const out: string[] = [];
  try { inflateSync('nope nope'); } catch (e: any) { out.push(String(e.code), String(e.errno), JSON.stringify(e), String(e)); }
  try { brotliDecompressSync('nope nope nope'); } catch (e: any) { out.push(String(e.code), String(e.errno), JSON.stringify(Object.keys(e))); }
  try { crc32('a', -1); } catch (e: any) { out.push(String(e.code), String(e), JSON.stringify(e)); }
  return out.join('|');
}

export async function callback(): Promise<string> {
  return new Promise<string>(resolve => {
    inflate('nope', (error) => { if (error) resolve(String((error as NodeJS.ErrnoException).code)); else resolve('none'); });
  });
}

export async function streamCode(): Promise<string> {
  const stream = new ReadableStream<number>();
  stream.getReader();
  try {
    stream.getReader();
    return 'no';
  } catch (e: any) {
    return String(e.code) + ' ' + JSON.stringify(e) + ' ' + String('code' in e);
  }
}
`);
});
