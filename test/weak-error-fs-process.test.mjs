import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareAwaited } from './support/compare.mjs';

const tempDir = mkdtempSync(join(tmpdir(), 'tsr-fs-ext-'));
const tempDirLiteral = JSON.stringify(tempDir);

const SOURCE = `
import {
  writeFileSync, appendFileSync, readFileSync, copyFileSync,
  renameSync, unlinkSync, mkdirSync, rmSync, existsSync,
} from 'node:fs';
import {
  writeFile, appendFile, readFile, copyFile,
  rename, unlink, mkdir, rm,
} from 'node:fs/promises';
import * as path from 'node:path';

class Box {
  constructor(public id: number) {}
}

class CustomError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'CustomError';
  }
}

export function weakChaining(): string {
  const a = new Box(1);
  const b = new Box(2);
  const wm = new WeakMap<Box, number>();
  const ret = wm.set(a, 10).set(b, 20);
  const ws = new WeakSet<Box>();
  const hasB = ws.add(a).add(b).has(b);
  return [
    String(ret === wm),
    String(wm.get(a)),
    String(wm.get(b)),
    String(hasB),
    String(ws.has(a)),
  ].join('|');
}

export function errorIsError(): string {
  const err = new CustomError('boom');
  const dom = new DOMException('bad', 'SyntaxError');
  let caughtErr: boolean;
  let caughtPrim: boolean;
  try {
    throw new TypeError('nope');
  } catch (e) {
    caughtErr = Error.isError(e);
  }
  try {
    throw 'not-an-error';
  } catch (e) {
    caughtPrim = Error.isError(e);
  }
  return [
    String(Error.isError(err)),
    String(Error.isError(dom)),
    String(Error.isError(caughtErr)),
    String(Error.isError(42)),
    String(Error.isError('hello')),
    String(Error.isError({ message: 'fake' })),
    String(caughtErr),
    String(caughtPrim),
  ].join('|');
}

export function processAndPerf(): string {
  const arch = process.arch;
  const pidOk = process.pid > 0 && Number.isInteger(process.pid);
  const originOk = performance.timeOrigin > 1_000_000_000_000;
  return [arch, String(pidOk), String(originOk)].join('|');
}

export function fsSyncOps(): string {
  const base = path.join(${tempDirLiteral}, 'sync-' + String(process.pid));
  mkdirSync(base, { recursive: true });
  const f1 = path.join(base, 'a.txt');
  const f2 = path.join(base, 'b.txt');
  const f3 = path.join(base, 'c.txt');
  writeFileSync(f1, 'hello');
  appendFileSync(f1, ' world');
  copyFileSync(f1, f2);
  renameSync(f2, f3);
  const content = readFileSync(f3, 'utf8');
  const bExists = existsSync(f2);
  unlinkSync(f1);
  const aExists = existsSync(f1);
  rmSync(base, { recursive: true, force: true });
  rmSync(base, { recursive: true, force: true });
  const baseExists = existsSync(base);
  return [content, String(bExists), String(aExists), String(baseExists)].join('|');
}

export async function fsAsyncOps(): Promise<string> {
  const base = path.join(${tempDirLiteral}, 'async-' + String(process.pid));
  await mkdir(base, { recursive: true });
  const f1 = path.join(base, 'a.txt');
  const f2 = path.join(base, 'b.txt');
  const f3 = path.join(base, 'c.txt');
  await writeFile(f1, 'foo');
  await appendFile(f1, 'bar');
  await copyFile(f1, f2);
  await rename(f2, f3);
  const content = await readFile(f3, 'utf8');
  await unlink(f1);
  await rm(base, { recursive: true, force: true });
  await rm(base, { recursive: true, force: true });
  return [content, String(existsSync(base))].join('|');
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    target: 'ESNext',
    module: 'ESNext',
    moduleResolution: 'Bundler',
  },
  include: ['*.ts'],
});

test('WeakMap/WeakSet chaining, Error.isError, process/performance, and fs operations match JavaScript', async t => {
  try {
    await compareAwaited(t, SOURCE, ['weakChaining', 'errorIsError', 'processAndPerf', 'fsSyncOps', 'fsAsyncOps'], {
      'tsconfig.json': TSCONFIG,
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
