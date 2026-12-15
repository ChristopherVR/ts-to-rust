import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('node:os, expanded process, console count/time, and FormData Blob entries match Node.js', async t => {
  await matchesNode(t, `
import { platform, arch, EOL, endianness, type, tmpdir, homedir, availableParallelism } from 'node:os';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

export function osInfo(): string {
  const builtinOs = process.getBuiltinModule('node:os');
  return [
    platform(),
    arch(),
    JSON.stringify(EOL),
    endianness(),
    type(),
    tmpdir(),
    homedir(),
    String(availableParallelism()),
    builtinOs.platform(),
    JSON.stringify(builtinOs.EOL),
  ].join('|');
}

export function processExtended(): string {
  const up = process.uptime();
  const t1 = process.hrtime.bigint();
  const t2 = process.hrtime.bigint();
  const orig = process.cwd();
  const sub = mkdtempSync(join(orig, 'tsr-chdir-'));
  process.chdir(sub);
  const moved = process.cwd();
  process.chdir(orig);
  rmdirSync(sub);
  let badChdir = '';
  try {
    process.chdir(join(orig, 'does-not-exist-xyz-999'));
  } catch (e) {
    badChdir = e instanceof Error && e.message.startsWith('ENOENT:') ? 'ENOENT' : 'other';
  }
  return [
    String(up >= 0),
    String(t2 >= t1),
    String(moved.endsWith(sub.slice(sub.lastIndexOf('tsr-chdir-')))),
    String(process.cwd() === orig),
    badChdir,
  ].join('|');
}

export function consoleCount(): string {
  console.count('step');
  console.count('step');
  console.countReset('step');
  console.count('step');
  return 'ok';
}

export async function formDataBlob(): Promise<string> {
  const fd = new FormData();
  fd.append('field', 'hello');
  fd.append('file', new Blob(['binary-payload'], { type: 'text/plain' }), 'note.txt');
  fd.set('raw', new Blob([new Uint8Array([65, 66, 67])]));
  const resp = new Response(fd);
  const ct = resp.headers.get('content-type') ?? '';
  const body = await resp.text();
  return [
    String(ct.startsWith('multipart/form-data; boundary=')),
    String(body.includes('name="field"')),
    String(body.includes('hello')),
    String(body.includes('name="file"; filename="note.txt"')),
    String(body.includes('Content-Type: text/plain')),
    String(body.includes('binary-payload')),
    String(body.includes('name="raw"; filename="blob"')),
    String(body.includes('Content-Type: application/octet-stream')),
    String(body.includes('ABC')),
  ].join('|');
}
`);
});

test('console.time and console.timeEnd emit elapsed milliseconds', async t => {
  const { workspace, runRust, dependencies, success } = await import('./support/host.mjs');
  const assert = (await import('node:assert/strict')).default;
  const space = workspace(t);
  space.write('entry.ts', `
export function timed(): string {
  console.time('work');
  console.timeEnd('work');
  return 'done';
}
`);
  success(space.compile());
  const out = runRust(space.read('generated.rs'), dependencies(space), ['timed']);
  assert.match(out.stdout, /work: \d+\.\d+ms\r?\ntimed: done/u);
});
