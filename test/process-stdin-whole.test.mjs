// The common forms that read standard input whole, by descriptor or by path, compared with
// Node.js on the same input.
import assert from 'node:assert/strict';
import test from 'node:test';
import { symlinkSync } from 'node:fs';
import { rejects } from './support/compare.mjs';
import { workspace } from './support/host.mjs';
import { compiledProgram } from './support/interact.mjs';

const program = (t, source) => compiledProgram(workspace(t), source);

test('standard input read whole: by descriptor, by path, as a string or a Buffer', async t => {
  const space = workspace(t);
  const run = await compiledProgram(space, `
    import { readFileSync, writeFileSync } from 'fs';
    import fs from 'node:fs';
    const STDIN = 0;

    export function main(): void {
      const mode = process.env.MODE ?? '';
      if (mode === 'descriptor') {
        console.log(JSON.stringify(readFileSync(0, 'utf8')));
      } else if (mode === 'constant') {
        const lines = fs.readFileSync(STDIN, { encoding: 'utf8' }).split(/\\r?\\n/).filter(Boolean);
        console.log(lines.length, lines.join('|'));
      } else if (mode === 'path') {
        try {
          console.log(readFileSync('/dev/stdin', 'utf-8').toUpperCase());
        } catch (error) {
          const { code, errno, message } = error as NodeJS.ErrnoException;
          console.log(code, errno, message);
        }
      } else if (mode === 'buffer') {
        const data = readFileSync(0);
        let spaces = 0;
        for (const byte of data) if (byte === 32) spaces++;
        console.log(data.length, spaces, data.toString().trim());
      } else if (mode === 'printed') {
        const data = readFileSync(0);
        console.log(String(data).length, \`\${data}\`.length, data.toString('hex'), Buffer.isBuffer(data));
        console.log(data.subarray(1, 3).toString(), data[0], data.length);
      } else if (mode === 'chained') {
        console.log(readFileSync(process.stdin.fd).toString().trim().split(' ').length, process.stdin.fd);
      } else {
        writeFileSync('copy.txt', readFileSync(0));
        console.log(readFileSync('copy.txt').toString().length);
      }
    }`);
  const input = 'one two\nthree é 🎉\n';
  // Node.js opens /dev/stdin as a path only where the system has it. The input is a socket here,
  // which Linux does not open by path (ENXIO), and a file below.
  const modes = ['descriptor', 'constant', 'buffer', 'printed', 'chained', 'copy', ...process.platform === 'win32' ? [] : ['path']];
  for (const MODE of modes) await run([], { input, env: { MODE } });
  space.write('input.txt', input);
  if (process.platform !== 'win32') {
    const { stdout } = await run([], { file: `${space.root}/input.txt`, env: { MODE: 'path' } });
    assert.equal(stdout, input.toUpperCase() + '\n');
  }
  await run([], { input: '', env: { MODE: 'descriptor' } });
});

test('errors of the system a program can catch', { skip: process.platform === 'win32' && 'needs symbolic links' }, async t => {
  const space = workspace(t);
  const run = await compiledProgram(space, `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    export function main(): void {
      const actions = [() => { readFileSync('loop', 'utf8'); }, () => { writeFileSync('loop', 'x'); },
        () => { if (process.platform === 'linux') writeFileSync('/dev/full', 'x'); },
        () => { if (process.platform === 'linux') appendFileSync('/dev/full', new Uint8Array(4)); }];
      for (const action of actions) {
        try {
          action();
          console.log('done');
        } catch (error) {
          const { code, errno, message } = error as NodeJS.ErrnoException;
          console.log(code, errno, message);
        }
      }
    }`);
  symlinkSync('loop', `${space.root}/loop`);
  await run();
});

test('aliases of process.stdin, promises a listener resolves, and for...of over a chunk', async t => {
  const run = await program(t, `
    import * as readline from 'node:readline';

    async function lines(): Promise<number> {
      const { stdin, stdout } = process;
      const rl = readline.createInterface({ input: stdin, output: stdout, terminal: false });
      let count = 0;
      rl.on('line', line => {
        count++;
        stdout.write(\`line \${line}\\n\`);
      });
      await new Promise(resolve => rl.on('close', resolve));
      return count;
    }

    async function bytes(): Promise<number> {
      let spaces = 0;
      let first = -1;
      const done = new Promise((resolve, reject) => {
        process.stdin.on('data', (chunk: Buffer) => {
          for (const byte of chunk) {
            if (first < 0) first = byte;
            if (byte === 32) spaces++;
          }
        });
        process.stdin.on('end', resolve);
        process.stdin.on('error', reject);
      });
      await done;
      console.log('first byte', first);
      return spaces;
    }

    export async function main(): Promise<void> {
      if (process.env.MODE === 'lines') console.log(await lines());
      else console.log(await bytes());
    }`);
  for (const MODE of ['lines', 'bytes']) await run([], { input: 'one two\nthree four five\n', env: { MODE } });
});

test('process.stdin under another name, with its encoding set through it', async t => {
  const run = await program(t, `
    export function main(): void {
      const input = process.stdin;
      const { stdout: out } = process;
      input.setEncoding('utf8');
      let text = '';
      input.on('data', (chunk: string) => { text += chunk; });
      input.on('end', () => {
        out.write(JSON.stringify(text) + '\\n');
      });
    }`);
  await run([], { input: 'héllo 🎉\nworld\n' });
});

test('what stays refused', t => rejects(t, [
  ['another descriptor', `import { readFileSync } from 'node:fs';
    export function main(): void { console.log(readFileSync(3, 'utf8')); }`, /TS2769|only file descriptor/u],
]));
