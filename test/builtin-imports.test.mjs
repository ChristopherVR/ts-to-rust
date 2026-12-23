// Node.js's built-in modules imported whole (`import * as fs from 'node:fs'`, `import os from
// 'os'`, `import process from 'node:process'`): the members are the functions a named import
// gives.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('namespace and default imports of fs, os, crypto, url, zlib and process', t => matchesNode(t, `
  import * as fs from 'node:fs';
  import fsDefault, { promises as fsPromises } from 'node:fs';
  import * as fsp from 'node:fs/promises';
  import * as os from 'node:os';
  import osDefault from 'os';
  import * as crypto from 'node:crypto';
  import * as url from 'node:url';
  import * as path from 'node:path';
  import * as zlib from 'node:zlib';
  import process from 'node:process';
  import { env, platform as system } from 'node:process';

  export function files(): string {
    fs.writeFileSync('namespace.txt', 'one');
    fsDefault.appendFileSync('namespace.txt', ' two');
    const text = fs.readFileSync('namespace.txt', 'utf8');
    let missing = '';
    try { fs.accessSync('no-such-file'); } catch (error) { missing = (error as Error).message.slice(0, 6); }
    return [text, fs.existsSync('namespace.txt'), fsDefault.existsSync('nope'), missing].join();
  }
  export async function later(): Promise<string> {
    await fsp.writeFile('a.txt', 'a');
    await fsPromises.appendFile('a.txt', 'b');
    await fs.promises.appendFile('a.txt', 'c');
    return await fsp.readFile('a.txt', 'utf8');
  }
  export function host(): string {
    const hash = crypto.createHash('sha256').update('a').digest('hex');
    const mac = crypto.createHmac('sha1', 'key').update('a').digest('base64');
    return [hash, mac, crypto.randomUUID().length, crypto.randomBytes(4).length, os.EOL === osDefault.EOL,
      path.basename(url.fileURLToPath(url.pathToFileURL("probe.txt"))), zlib.gunzipSync(zlib.gzipSync('zip')).toString()].join();
  }
  export function environment(): string {
    return [process.argv.length > 1, process.env['TS_TO_RUST_NOT_SET'] ?? 'unset', env['TS_TO_RUST_NOT_SET'] ?? 'none', system === process.platform, process.cwd().length > 0].join();
  }
`));

test('a module imported whole is only used for its members', t => rejects(t, [
  ['passed on', "import * as fs from 'node:fs'; export function f(): string { const m = fs; return String(m); }",
    /the module node:fs is not a value in compiled code/u],
  ['a function read as a value', "import fs from 'node:fs'; export function f(): string { const g = fs.existsSync; return String(g('a')); }",
    /unsupported/u],
  ['an unsupported member', "import * as fs from 'node:fs'; export function f(): void { fs.readFile('a', () => {}); }",
    /readFile/u],
  ['named imports of process values that change', "import { exitCode } from 'node:process'; export function f(): string { return String(exitCode); }",
    /no exported member 'exitCode'/u],
]));

test('process imported whole reads and calls what the global does', t => matchesNode(t, `import process from 'node:process';
export function run(): Promise<string> {
  return new Promise(resolve => {
    const order: string[] = [];
    process.nextTick(() => { order.push('tick'); resolve(order.join() + process.hrtime().length + typeof process.cwd()); });
    process.stdout.write('written\\n', () => order.push('never read'));
    order.push('sync');
  });
}`));
