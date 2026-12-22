// node:fs's createReadStream and createWriteStream (src/node-streams-fs.ts), compared with
// Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('file streams read, write, pipe and fail as Node.js\'s do', t => matchesNode(t, `
  import { createReadStream, createWriteStream, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
  import { once } from 'node:events';
  import { pipeline } from 'node:stream/promises';
  import type { Readable, Writable } from 'node:stream';
  import { createGzip, createGunzip } from 'node:zlib';

  const done = (stream: Writable<Buffer>): Promise<void> =>
    new Promise<void>(resolve => stream.on('close', () => resolve()));
  const read = (stream: Readable<Buffer>): Promise<void> => new Promise<void>(resolve => stream.on('close', () => resolve()));
  const texts = (stream: Readable<string>): Promise<void> => new Promise<void>(resolve => stream.on('close', () => resolve()));

  export async function step1Writing(): Promise<string> {
    const log: string[] = [];
    const out = createWriteStream('fs-out.txt');
    out.on('finish', () => log.push('finish'));
    out.on('close', () => log.push('close'));
    log.push(String(out.write('first\\n')));
    out.write(Buffer.from('second\\n'), () => log.push('written second'));
    out.end('last\\n', () => log.push('ended'));
    await done(out);
    const more = createWriteStream('fs-out.txt', { flags: 'a' });
    more.end('appended\\n');
    await done(more);
    const text = readFileSync('fs-out.txt', 'utf8');
    return log.join(',') + ' ' + JSON.stringify(text);
  }

  export async function step2Reading(): Promise<string> {
    writeFileSync('fs-in.txt', 'ab\\u00e9\\ud83d\\ude00cd\\u20acfg');
    const chunks: string[] = [];
    const text = createReadStream('fs-in.txt', { encoding: 'utf8', highWaterMark: 3 });
    text.on('data', chunk => chunks.push(chunk));
    await texts(text);
    let bytes = 0;
    const raw = createReadStream('fs-in.txt', { highWaterMark: 5 });
    raw.on('data', chunk => { bytes += chunk.length; });
    raw.on('end', () => chunks.push('end ' + bytes));
    await read(raw);
    const range: string[] = [];
    for await (const part of createReadStream('fs-in.txt', { start: 1, end: 3, encoding: 'utf8' })) range.push(part);
    return JSON.stringify(chunks) + JSON.stringify(range);
  }

  export async function step3Compressed(): Promise<string> {
    writeFileSync('fs-log.txt', 'log line\\n'.repeat(1000));
    await pipeline(createReadStream('fs-log.txt'), createGzip(), createWriteStream('fs-log.gz'));
    await pipeline(createReadStream('fs-log.gz'), createGunzip(), createWriteStream('fs-log.out'));
    const same = readFileSync('fs-log.out', 'utf8') === readFileSync('fs-log.txt', 'utf8');
    return String(same) + ' ' + String(readFileSync('fs-log.gz').length < 200);
  }

  export async function step4Failing(): Promise<string> {
    const log: string[] = [];
    const missing = createReadStream('fs-missing.txt');
    missing.on('error', error => log.push(error.message.split(',')[0]!));
    missing.on('end', () => log.push('end'));
    await read(missing);
    const existing = createWriteStream('fs-out.txt', { flags: 'wx' });
    existing.on('error', error => log.push(error.message.split(',')[0]!));
    await done(existing);
    try {
      await pipeline(createReadStream('fs-missing.txt'), createWriteStream('fs-never.txt'));
    } catch (error) {
      log.push(error instanceof Error ? error.message.split(',')[0]! : 'other');
    }
    for (const name of ['fs-out.txt', 'fs-in.txt', 'fs-log.txt', 'fs-log.gz', 'fs-log.out']) unlinkSync(name);
    return log.join('; ');
  }

  export async function step5Waiting(): Promise<string> {
    const log: string[] = [];
    const out = createWriteStream('fs-wait.txt');
    out.write('a');
    out.end();
    await once(out, 'finish');
    log.push('finished');
    await once(out, 'close');
    const second = createWriteStream('fs-wait.txt', { flags: 'a' });
    await new Promise<void>(resolve => second.end('b', resolve));
    const third = createWriteStream('fs-wait.txt', { flags: 'a' });
    third.write('c');
    await new Promise<void>(resolve => third.end(resolve));
    log.push(readFileSync('fs-wait.txt', 'utf8'));
    try {
      const missing = createReadStream('fs-none.txt');
      await once(missing, 'end');
    } catch (error) {
      log.push(error instanceof Error ? error.message.split(',')[0]! : 'other');
    }
    unlinkSync('fs-wait.txt');
    return log.join(' ');
  }
`));

test('other file stream uses are refused', t => rejects(t, [
  ['another encoding', `
    import { createReadStream } from 'node:fs';
    createReadStream('x', 'latin1');
    `, /utf8 encoding|No overload/],
  ['options from a variable', `
    import { createWriteStream } from 'node:fs';
    const options = { flags: 'a' };
    createWriteStream('x', options).end();
    `, /object literal or an encoding/],
]));
