// node:readline's Interface over a stream (src/node-streams-readline.ts), compared with Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('readline over streams splits, listens, iterates and fails as Node.js\'s does', t => matchesNode(t, `
  import { createInterface } from 'node:readline';
  import * as readline from 'node:readline';
  import { createReadStream, writeFileSync, unlinkSync } from 'node:fs';
  import { PassThrough, Readable } from 'node:stream';

  export async function step1Iterating(): Promise<string> {
    const log: string[] = [];
    const rl = createInterface({ input: Readable.from(['one two\\nthree', ' four\\r\\nfive\\n', 'a\\u2028b\\rc\\r', '\\nd']), crlfDelay: Infinity });
    for await (const line of rl) log.push(JSON.stringify(line));
    return log.join(',');
  }

  export async function step2Listening(): Promise<string> {
    const log: string[] = [];
    const input = new PassThrough();
    const rl: readline.Interface = readline.createInterface({ input });
    rl.on('line', line => { log.push('line ' + line); if (line === 'b') rl.close(); });
    rl.once('line', line => log.push('first ' + line));
    await new Promise<void>(resolve => {
      rl.on('close', () => { log.push('close'); resolve(); });
      input.write('a\\nb\\nc\\nd');
      input.end();
    });
    return log.join(',');
  }

  export async function step3Breaking(): Promise<string> {
    const log: string[] = [];
    const rl = createInterface({ input: Readable.from(['1\\n2\\n3\\n4\\n5']) });
    for await (const line of rl) { log.push(line); if (line === '2') break; }
    for await (const line of rl) log.push('again ' + line);
    return log.join(',');
  }

  export async function step4Files(): Promise<string> {
    const names: string[] = [];
    for (let i = 0; i < 3000; i++) names.push('name-' + String(i) + (i % 2 ? ' \\u00e9\\ud83d\\ude00' : ''));
    writeFileSync('rl.txt', names.join('\\r\\n'));
    let count = 0;
    let last = '';
    const rl = createInterface({ input: createReadStream('rl.txt', { highWaterMark: 7 }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (count % 1000 === 0) await new Promise<void>(resolve => setImmediate(() => resolve()));
      count++;
      last = line;
    }
    const text = createInterface({ input: createReadStream('rl.txt', 'utf8') });
    let same = 0;
    await new Promise<void>(resolve => {
      text.on('line', line => { if (line === names[same]) same++; });
      text.on('close', () => resolve());
    });
    unlinkSync('rl.txt');
    return [count, last, same].join(' ');
  }

  export async function step5Failing(): Promise<string> {
    const log: string[] = [];
    try {
      for await (const line of createInterface({ input: createReadStream('rl-missing.txt') })) log.push(line);
    } catch (error) {
      log.push(error instanceof Error ? error.message.split(',')[0]! : 'other');
    }
    const rl = createInterface({ input: createReadStream('rl-missing.txt') });
    await new Promise<void>(resolve => {
      rl.on('error', error => { log.push(error.message.split(',')[0]!); resolve(); });
    });
    return log.join(';');
  }
`));

test('other readline uses are refused', t => rejects(t, [
  ['a terminal', `
    import { createInterface } from 'node:readline';
    import { PassThrough } from 'node:stream';
    createInterface({ input: new PassThrough(), terminal: true });
    `, /terminal: true is not compiled/],
  ['a completer', `
    import { createInterface } from 'node:readline';
    createInterface({ input: process.stdin, completer: (line: string) => [[], line] });
    `, /completer|No overload|does not exist/],
]));
