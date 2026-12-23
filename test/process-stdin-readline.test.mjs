// readline over `process.stdin`, compared with Node.js running the same program with the same
// input, written as the program asks for it. One program holds several cases, chosen by MODE,
// so that it is built once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { workspace } from './support/host.mjs';
import { compiledProgram } from './support/interact.mjs';

const program = (t, source) => compiledProgram(workspace(t), source);

test('readline: lines, close, questions, prompts and a command loop', async t => {
  const run = await program(t, `
    import * as readline from 'node:readline';
    import * as promises from 'node:readline/promises';
    import { once } from 'node:events';
    import { stdin as input, stdout as output } from 'node:process';

    async function lines(): Promise<void> {
      const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      const rows: string[][] = [];
      rl.on('line', line => {
        console.log('line', JSON.stringify(line));
        if (line) rows.push(line.split(','));
      });
      rl.on('close', () => console.log('close', rows.length));
      console.log('ready');
      await once(rl, 'close');
      console.log(rows.map(row => row.join('+')).join(' '));
    }

    async function prompts(): Promise<void> {
      const rl = promises.createInterface({ input, output });
      const name = await rl.question('name? ');
      const count = Number(await rl.question('how many? '));
      console.log(name.toUpperCase(), count + 1);
      const items: string[] = [];
      rl.setPrompt('item> ');
      rl.prompt();
      for await (const line of rl) {
        if (line === 'quit') break;
        items.push(line);
        rl.prompt();
      }
      console.log(items.join(','), rl.getPrompt());
      rl.close();
    }

    async function callbacks(): Promise<void> {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '$ ' });
      rl.on('close', () => {
        console.log('bye');
        process.exit(0);
      });
      const ask = (query: string): Promise<string> => new Promise(resolve => rl.question(query, resolve));
      const a = await ask('a: ');
      rl.question('b: ', b => {
        console.log(Number(a) + Number(b));
        rl.prompt();
        rl.on('line', line => {
          if (line === 'exit') {
            rl.close();
            try {
              rl.question('after close', () => {});
            } catch (error) {
              console.log((error as Error).message);
            }
            return;
          }
          console.log('ran', line);
          rl.prompt();
        });
      });
    }

    export async function main(): Promise<void> {
      if (process.env.MODE === 'lines') await lines();
      else if (process.env.MODE === 'prompts') await prompts();
      else await callbacks();
    }`);
  // A line terminator split between chunks, and a last line without one.
  const split = await run([
    ['ready', { write: 'a,b\r' }],
    ['line "a,b"', { write: '\nc\n\nd,' }],
    ['line ""', { write: 'e\rf' }],
    ['line "d,e"', { end: true }],
  ], { env: { MODE: 'lines' } });
  assert.match(split.stdout, /line "f"\nclose 4\na\+b c d\+e f\n$/u);

  const prompted = await run([
    ['name? ', { write: 'Ada\n' }],
    ['how many? ', { write: '2\n' }],
    ['item> ', { write: 'tea\n' }],
    ['item> ', { write: 'milk\nquit\n' }],
    ['tea,milk', { end: true }],
  ], { env: { MODE: 'prompts' } });
  assert.match(prompted.stdout, /ADA 3\nitem> item> item> tea,milk item> \n$/u);

  const called = await run([
    ['a: ', { write: '2\n' }],
    ['b: ', { write: '40\n' }],
    ['$ ', { write: 'ls\n' }],
    ['$ ', { write: 'exit\n' }],
  ], { open: true });
  assert.equal(called.stdout, 'a: b: 42\n$ ran ls\n$ bye\n');
});

test('readline forms over process.stdin that are refused', t => rejects(t, [
  ['a terminal interface', `
    import { createInterface } from 'node:readline';
    export function main(): void { createInterface({ input: process.stdin, terminal: true }).close(); }`,
    /terminal: true is not compiled/u],
  ['another event of an interface', `
    import { createInterface } from 'node:readline';
    export function main(): void { createInterface({ input: process.stdin }).on('pause', () => {}); }`,
    /'pause' event|TS\d+/u],
]));
