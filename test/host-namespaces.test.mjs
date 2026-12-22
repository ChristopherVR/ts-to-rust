// Namespace and default imports of host modules (src/host-namespaces.mjs), compared with Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('namespace and default imports of host modules work as named imports do', t => matchesNode(t, `
  import fs from 'node:fs';
  import * as os from 'os';
  import crypto from 'node:crypto';
  import * as fsp from 'fs/promises';
  import nodeFs, { existsSync } from 'fs';
  import * as zlib from 'node:zlib';

  export async function run(): Promise<string> {
    fs.writeFileSync('ns.txt', 'hello');
    const data: string = fs.readFileSync('ns.txt', 'utf8');
    await fsp.appendFile('ns.txt', ' world');
    const stats: fs.Stats = fs.statSync('ns.txt');
    const parts = [data, await fsp.readFile('ns.txt', 'utf8'), String(os.EOL.length > 0), String(stats.size),
      crypto.createHash('sha256').update('x').digest('hex').slice(0, 8), String(existsSync('ns.txt'))];
    await fs.promises.unlink('ns.txt');
    parts.push(String(zlib.crc32('x')), zlib.gunzipSync(zlib.gzipSync('round')).toString());
    parts.push(String(nodeFs.existsSync('ns.txt')));
    return parts.join(' ');
  }
`));

test('a host module namespace used as a value is refused', t => rejects(t, [
  ['passed to a function', `
    import * as fs from 'node:fs';
    const use = (value: typeof fs): boolean => value.existsSync('.');
    export function run(): boolean { return use(fs); }
    `, /import named functions|unsupported|not supported/],
]));
