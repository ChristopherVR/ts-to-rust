// process.stdin, readline and node:stream used from several modules of one program, compared
// with Node.js on the same input.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { workspace } from './support/host.mjs';
import { compiledProgram } from './support/interact.mjs';

// The program of several modules `modules`, whose entry is `source`.
function program(t, source, modules = {}) {
  const space = workspace(t);
  for (const [path, text] of Object.entries(modules)) space.write(path, text);
  return compiledProgram(space, source);
}

test('streams of several modules share one runtime and one process.stdin', async t => {
  const run = await program(t, `
    import { ask, done } from './prompt';
    import { source } from './source';
    import { sink } from './sink';

    async function main(): Promise<void> {
      const name = await ask('Name? ');
      const age = await ask('Age? ');
      console.log(name, Number(age) + 1);
      done();
      // A stream another module makes, read in a module that names no stream module.
      const chunks: string[] = [];
      for await (const chunk of source(['a', 'b', 'c'])) chunks.push(String(chunk));
      console.log(chunks.join('+'));
      sink.end('through a sink\\n');
    }
    main();`, {
    'prompt.ts': `
      import * as readline from 'node:readline';
      const { stdin: input, stdout: output } = process;
      const rl = readline.createInterface({ input, output });
      export function ask(question: string): Promise<string> {
        return new Promise(resolve => rl.question(question, resolve));
      }
      export function done(): void {
        rl.close();
      }`,
    'source.ts': `
      import { Readable } from 'node:stream';
      export function source(items: string[]): Readable<string> {
        return Readable.from(items);
      }`,
    'sink.ts': `
      import { Writable } from 'node:stream';
      export const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          process.stdout.write('sink ' + chunk.toString());
          callback();
        },
      });`,
  });
  await run([], { input: 'Ann\n41\n' });
});

test('two modules listen to process.stdin, each calling setEncoding', async t => {
  const run = await program(t, `
    import { watch, prefix } from './watch';
    process.stdin.setEncoding('utf8');
    let text = '';
    process.stdin.on('data', (chunk: string) => { text += chunk; });
    process.stdin.on('end', () => console.log(prefix + text.trim()));
    watch();
    console.log('entry loaded');`, {
    'watch.ts': `
      export const prefix = '> ';
      process.stdin.setEncoding('utf8');
      console.log('watch loaded');
      export function watch(): void {
        let length = 0;
        process.stdin.on('data', (chunk: string) => { length += chunk.length; });
        process.stdin.on('end', () => console.log('characters', length));
      }`,
  });
  await run([], { input: 'héllo 🎉\n' });
});

test('what stays refused', t => rejects(t, [
  ['setEncoding in one module of two', `import { read } from './read';
    process.stdin.on('data', (chunk: Buffer) => console.log(chunk.length));
    read();`, /in every module that uses process\.stdin, or in none|Cannot find module/u],
]));
