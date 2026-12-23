// process.stdout and process.stderr (src/stdio.mjs, src/stdio-callbacks.mjs and the pipe
// destinations of src/node-streams.mjs), node:timers/promises (src/node-timers.mjs) and
// node:fs's promises (src/host.mjs), compared with Node.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('writes and their callbacks come in Node.js\'s order', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
    export function plain(): string {
      const first = process.stdout.write('one ');
      process.stdout.write(Buffer.from('two '));
      process.stdout.write(new Uint8Array([116, 104, 114, 101, 101, 10]));
      process.stderr.write('to stderr\\n', 'utf8');
      console.log('logged');
      process.stdout.write('\\u00e9\\ud83d\\ude00\\n');
      return String(first) + ' ' + (process.stdout.isTTY ? 'terminal' : 'piped') + ' ' + (process.stdout.columns ?? 80)
        + ' ' + String(process.stderr.isTTY);
    }

    export async function callbacks(): Promise<string> {
      const log: string[] = [];
      process.nextTick(() => log.push('tick before'));
      Promise.resolve().then(() => log.push('then'));
      process.stdout.write('with callback\\n', () => log.push('callback'));
      process.stderr.write('error callback\\n', 'utf8', error => log.push('error callback ' + String(error)));
      process.nextTick(() => log.push('tick after'));
      log.push('sync');
      await new Promise<void>(resolve => setImmediate(resolve));
      return log.join(', ');
    }
  `);
  assert.equal(stderr.replace(/\r\n/gu, '\n'), nodeStderr.replace(/\r\n/gu, '\n'));
});

// On Linux and macOS, where standard output is a pipe (as here), Node.js loses everything written to
// it once a pipeline into it is done (`write EPIPE`); compiled programs go on writing. So only
// Windows runs that pipeline.
test('streams pipe into process.stdout and process.stderr', async t => {
  const { stderr, nodeStderr } = await matchesNode(t, `
    import { PassThrough, Readable, Transform, type TransformCallback } from 'node:stream';
    import { pipeline } from 'node:stream/promises';

    function upper(): Transform<Buffer, Buffer> {
      return new Transform<Buffer, Buffer>({
        transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
          callback(null, Buffer.from(chunk.toString().toUpperCase()));
        },
      });
    }

    export async function run(): Promise<string> {
      const rows = ['name,score\\n', 'ada,90\\n'];
      ${process.platform === 'win32' ? `await pipeline(Readable.from(rows), upper(), process.stdout);
      process.stdout.write('after\\n');` : 'await pipeline(Readable.from(rows), upper(), new PassThrough<Buffer>().resume());'}
      await pipeline(Readable.from([Buffer.from('to stderr\\n')]), process.stderr);
      return 'done';
    }

    export async function piped(): Promise<string> {
      const source = new PassThrough<Buffer>();
      const done = new Promise<string>(resolve => source.on('end', () => resolve('ended')));
      source.pipe(process.stdout);
      source.write('piped\\n');
      source.end('last\\n');
      const ended = await done;
      const again = new PassThrough<Buffer>();
      again.pipe(process.stdout);
      again.end(Buffer.from('still open\\n'));
      await new Promise<void>(resolve => setImmediate(resolve));
      return ended;
    }
  `);
  assert.equal(stderr.replace(/\r\n/gu, '\n'), nodeStderr.replace(/\r\n/gu, '\n'));
});

test('node:timers/promises and fs.promises', t => matchesNode(t, `
  import { setTimeout as sleep, setImmediate as immediate, scheduler } from 'node:timers/promises';
  import { promises as fs } from 'node:fs';

  export async function order(): Promise<string> {
    const log: string[] = [];
    const late = (async () => {
      await sleep(20);
      log.push('late');
    })();
    const early = (async () => {
      const value = await sleep(5, 'early');
      log.push(value);
    })();
    await immediate();
    log.push('immediate');
    log.push(String(await immediate(7)));
    await scheduler.wait(1);
    await sleep();
    await Promise.all([late, early]);
    return log.join(' ');
  }

  export async function files(): Promise<string> {
    await fs.writeFile('stdio-test.txt', 'alpha\\nbeta\\n');
    await fs.appendFile('stdio-test.txt', 'gamma\\n');
    const text = await fs.readFile('stdio-test.txt', 'utf8');
    await fs.unlink('stdio-test.txt');
    try {
      await fs.readFile('stdio-test.txt', 'utf8');
    } catch (error) {
      return text.trim().split('\\n').join('+') + ' ' + (error instanceof Error ? error.message.split(':')[0] : '');
    }
    return text;
  }
`));

test('a const names a standard stream', t => matchesNode(t, `
  const out = process.stdout;
  export function run(): string {
    const { stderr } = process;
    const written = [out.write('to out '), stderr.write('to stderr\\n')];
    return String(written) + ' ' + (out.columns ?? 80);
  }
`));

test('other uses of the standard streams are refused', t => rejects(t, [
  ['process.stdout passed as a value', `
    export function f(): void {
      const streams = [process.stdout, process.stderr];
      streams[0]!.write('x');
    }
    `, /not a value in compiled code|unsupported|NodeStdioStream/],
  ['listening to stdout', `
    process.stdout.on('drain', () => {});
    `, /is not supported|does not exist/],
  ['another encoding', `
    process.stdout.write('ff', 'hex');
    `, /utf8 encoding|No overload matches/],
  ['the stream pipe returns', `
    import { PassThrough } from 'node:stream';
    const source = new PassThrough<Buffer>();
    const out = source.pipe(process.stdout);
    source.end('x');
    `, /call pipe as a statement/],
  ['timer options', `
    import { setTimeout as sleep } from 'node:timers/promises';
    await sleep(1, 'x', { ref: false });
    `, /options|Expected 0-2 arguments/],
]));

test('process.hrtime gives seconds and nanoseconds and their differences', t => matchesNode(t, `
  export function run(): string {
    const started = process.hrtime();
    let sum = 0;
    for (let i = 0; i < 1000; i++) sum += i;
    const [seconds, nanos] = process.hrtime(started);
    const early: [number, number] = [started[0] + 100, 999999999];
    const [behind, rest] = process.hrtime(early);
    return [seconds, nanos >= 0 && nanos < 1e9, started.length, sum, behind < 0, rest >= 0 && rest < 1e9].join(' ');
  }
`));
