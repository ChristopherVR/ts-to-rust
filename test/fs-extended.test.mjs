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
