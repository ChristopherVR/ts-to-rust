// `process.stdin`, compared with Node.js running the same program with the
// same input: a pipe written to as the program asks, or a file. Writes wait for the program to
// print, so chunk boundaries do not depend on timing. One program holds several cases, chosen
// by MODE, so that it is built once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { workspace } from './support/host.mjs';
import { compiledProgram } from './support/interact.mjs';

const program = (t, source) => compiledProgram(workspace(t), source);

test('data and end with setEncoding, a character split between chunks, and isTTY', async t => {
  const run = await program(t, `
    export function main(): void {
      let text = '';
      console.log(process.stdin.isTTY ?? 'piped', process.stdin.isTTY === true);
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk: string) => {
        text += chunk;
        console.log('data', JSON.stringify(chunk), chunk.length);
      });
      process.stdin.once('end', () => console.log('end', text.split(/\\s+/).filter(Boolean).join('|')));
      process.on('exit', code => console.log('exit', code));
      console.log('ready');
    }`);
  const bytes = Buffer.from('café 日本 🎉 done\n');
  const { stdout } = await run([
    ['ready', { write: bytes.subarray(0, 4) }],
    ['data "caf"', { write: bytes.subarray(4, 7) }],
    ['data "é "', { write: bytes.subarray(7) }],
    ['done\\n"', { end: true }],
  ]);
  assert.match(stdout, /^piped false\nready\n/u);
  assert.match(stdout, /end café\|日本\|🎉\|done\nexit 0\n$/u);
});

test('Buffers: for await, pipe, pipeline, errors and what keeps the program running', async t => {
  const space = workspace(t);
  const run = await compiledProgram(space, `
    import { Transform } from 'node:stream';
    import { pipeline } from 'node:stream/promises';

    export async function main(): Promise<void> {
      const mode = process.env.MODE ?? '';
      if (mode === 'collect') {
        const chunks: Buffer[] = [];
        let joined = '';
        for await (const chunk of process.stdin) {
          chunks.push(chunk as Buffer);
          joined += chunk;
        }
        const all = Buffer.concat(chunks);
        if (process.env.CHUNKS) console.log(chunks.map(chunk => chunk.length).join(' '));
        console.log(all.length, joined.length, all.subarray(0, 12).toString(), all.subarray(all.length - 12).toString('hex'));
      } else if (mode === 'pipe' || mode === 'pipeline') {
        let bytes = 0;
        const upper = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            bytes += chunk.length;
            callback(null, chunk.toString().toUpperCase());
          },
        });
        if (mode === 'pipe') {
          process.stdin.pipe(upper).pipe(process.stdout);
          upper.on('end', () => console.log('bytes', bytes));
        } else {
          await pipeline(process.stdin, upper, process.stdout);
          if (process.env.QUIET) return;
          console.log('bytes', bytes);
        }
      } else if (mode === 'throw') {
        process.stdin.on('data', (chunk: Buffer) => {
          const parsed = JSON.parse(chunk.toString()) as { ok: boolean };
          console.log('parsed', parsed.ok);
          throw new Error('stop here');
        });
        process.stdin.on('end', () => console.log('never'));
      } else if (mode === 'pause in data') {
        process.stdin.on('data', chunk => {
          console.log('got', String(chunk).trim());
          process.stdin.pause();
        });
      } else if (mode === 'pause at once') {
        process.stdin.on('data', () => {});
        process.stdin.pause();
      } else if (mode === 'resume and pause') {
        process.stdin.resume();
        process.stdin.pause();
      } else if (mode === 'readable') {
        process.stdin.on('readable', () => {
          let chunk: Buffer | null;
          while ((chunk = process.stdin.read()) !== null) console.log('read', chunk.length);
        });
      } else if (mode === 'end only') {
        process.stdin.on('end', () => console.log('never'));
      } else if (mode === 'break') {
        // Timers run while the program waits for input.
        let ticks = 0;
        const timer = setInterval(() => {
          if (++ticks < 3) return;
          clearInterval(timer);
          console.log('waiting');
        }, 2);
        for await (const chunk of process.stdin) {
          console.log('first', String(chunk).trim());
          break;
        }
      }
      console.log('set up', mode);
    }`);
  const collect = { MODE: 'collect' };
  await run([], { input: 'first line\nsecond line\n', env: collect });
  await run([], { input: '', env: collect });
  const long = Array.from({ length: 9000 }, (_, index) => `row ${index} of the input`).join('\n');
  space.write('input.txt', long);
  await run([], { input: long, env: collect });
  // A file arrives 65,536 bytes at a time.
  const file = await run([], { file: `${space.root}/input.txt`, env: { ...collect, CHUNKS: '1' } });
  assert.match(file.stdout, /^65536 65536 /u);

  const input = Array.from({ length: 30000 }, (_, index) => `line ${index} of the text`).join('\n') + '\n';
  const upper = input.toUpperCase();
  // On Linux and macOS Node.js loses what a program writes to a piped standard output once a
  // pipeline into it is done (docs/limitations.md), so only Windows compares those lines.
  const modes = [{ MODE: 'pipe' }, { MODE: 'pipeline', QUIET: '1' }];
  if (process.platform === 'win32') modes.push({ MODE: 'pipeline' });
  for (const env of modes) {
    const { stdout } = await run([], { input, env });
    if (env.QUIET) assert.equal(stdout, upper);
    else assert.ok(stdout.includes('LINE 29999 OF THE TEXT\n') && stdout.includes(`bytes ${input.length}\n`), stdout.slice(-200));
  }

  const thrown = await run([], { input: '{"ok":true}', env: { MODE: 'throw' } });
  assert.equal(thrown.status, 1);

  // Each of these keeps reading, or not, as in Node.js.
  const live = (mode, steps) => run(steps, { open: true, env: { MODE: mode } });
  await live('pause in data', [['set up', { write: 'x\n' }], ['got x', { alive: true }]]);
  await live('readable', [['set up', { write: 'abc' }], ['read 3', { alive: true }]]);
  for (const mode of ['pause at once', 'resume and pause', 'end only']) await live(mode, [['set up', { alive: true }]]);
  const left = await live('break', [['waiting', { write: 'one\n' }], ['set up', { alive: true }]]);
  assert.deepEqual(left.alive, [false]);
});

test('module code that fails while it reads the input ends the program', async t => {
  const run = await program(t, `
    const mode = process.env.MODE ?? '';
    process.on('exit', code => console.log('exit', code));
    process.on('SIGINT', () => console.log('never: signal'));
    process.stdin.on('data', chunk => console.log('data', String(chunk).trim()));
    if (mode === 'throw') throw new Error('bad configuration');
    await new Promise<void>((resolve, reject) => {
      process.stdin.once('data', chunk => {
        if (String(chunk).startsWith('no')) reject(new Error('refused'));
      });
      process.stdin.on('end', () => console.log('end'));
      console.log('waiting');
    });
    console.log('never');
    export {};`);
  // The input stays open: the program does not wait for it once it has failed.
  const thrown = await run([], { open: true, env: { MODE: 'throw' } });
  assert.deepEqual([thrown.status, thrown.stdout], [1, 'exit 1\n']);
  const refused = await run([['waiting', { write: 'no\n' }]], { open: true, env: { MODE: 'wait' } });
  assert.deepEqual([refused.status, refused.stdout], [1, 'waiting\ndata no\nexit 1\n']);
  const unsettled = await run([['waiting', { write: 'yes\n' }], ['data yes', { end: true }]], { env: { MODE: 'wait' } });
  assert.deepEqual([unsettled.status, unsettled.stdout], [13, 'waiting\ndata yes\nend\nexit 13\n']);
});

test('forms of process.stdin that are refused', t => rejects(t, [
  ['raw mode', `export function main(): void { process.stdin.setRawMode(true); }`, /setRawMode|TS\d+/u],
  ['another encoding', `export function main(): void { process.stdin.setEncoding('latin1'); }`, /utf8|TS\d+/u],
  ['setEncoding after a use it does not reach', `
    function listen(): void { process.stdin.on('data', chunk => console.log(chunk)); }
    export function main(): void { listen(); process.stdin.setEncoding('utf8'); }`,
    /setEncoding\('utf8'\) at the module's top level/u],
  ['setEncoding after the module waits', `
    await new Promise<void>(resolve => process.stdin.once('data', () => resolve()));
    process.stdin.setEncoding('utf8');
    export {};`, /setEncoding\('utf8'\) at the module's top level/u],
  ['its close event', `export function main(): void { process.stdin.on('close', () => {}); }`, /'close' event/u],
]));

test('wasm32 refuses process.stdin', t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `export function main(): void { process.stdin.on('data', chunk => console.log(chunk)); }`);
  const result = space.compile();
  assert.notEqual(result.status, 0, 'expected a conversion error');
  assert.match(result.stderr, /process\.stdin is not available with --target browser/u);
});
