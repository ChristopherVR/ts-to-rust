// Blob.stream (src/streams.mjs's BLOB_STREAM), compared with Node.js: its chunks and the turns of
// the event loop between them, as Node.js's createBlobReaderStream gives them.
import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('Blob.stream gives Node.js\'s chunks in its turns', t => matchesNode(t, `
  async function timed(blob: Blob): Promise<string> {
    let turns = 0;
    let done = false;
    const tick = (): void => { if (!done) { turns++; setImmediate(() => tick()); } };
    setImmediate(() => tick());
    const order: string[] = [];
    for await (const chunk of blob.stream()) order.push(chunk.length + '@' + turns);
    done = true;
    order.push('end@' + turns);
    await new Promise<void>(resolve => setImmediate(() => resolve()));
    return blob.size + ':' + order.join(' ');
  }

  export async function parts(): Promise<string> {
    const empty = new Blob([]);
    const blobs = [
      new Blob(['hello ', 'world']), new Blob([]), new Blob(['']), new Blob(['', 'a', '', 'b']), new Blob(['a', 'b', '']),
      new Blob([empty, 'a', 'b']), new Blob([new Blob(['', 'x']), 'b']), new Blob([empty, empty]),
      new Blob([new Blob(['ab', 'cd']).slice(1, 3), empty]), new Blob(['x'.repeat(70000), 'y'.repeat(10)]),
    ];
    const results: string[] = [];
    for (const blob of blobs) results.push(await timed(blob));
    return results.join('; ');
  }

  export async function slices(): Promise<string> {
    const empty = new Blob([]);
    const blobs = [
      new Blob(['ab', 'cd', 'ef']).slice(2, 4), new Blob(['ab', 'cd', 'ef']).slice(0, 2), new Blob(['ab', 'cd', 'ef']).slice(1, 5),
      new Blob(['ab', 'cd']).slice(2, 2), new Blob(['ab', '', 'cd']).slice(1, 3), new Blob([empty, 'ab']).slice(0, 1),
      new Blob(['ab', empty, 'cd']).slice(1, 3), new Blob(['ab', empty, 'cd']).slice(3, 4), new Blob(['ab', empty, 'cd']).slice(0, 2),
      new Blob(['ab', empty, 'cd']).slice(2, 4),
    ];
    const results: string[] = [];
    for (const blob of blobs) results.push(await timed(blob));
    return results.join('; ');
  }

  export async function readers(): Promise<string> {
    const log: string[] = [];
    const reader = new Blob(['alpha\\nbeta\\n', 'gamma\\n']).stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      log.push(new TextDecoder().decode(value));
    }
    const byob = new Blob(['ab', 'cdefg']).stream().getReader({ mode: 'byob' });
    let buffer = new ArrayBuffer(3);
    for (;;) {
      const { done, value } = await byob.read(new Uint8Array(buffer));
      if (done) { log.push('done ' + String(value?.byteLength)); break; }
      log.push(new TextDecoder().decode(value));
      buffer = value.buffer;
    }
    const cancelled = new Blob(['q', 'r']).stream();
    for await (const chunk of cancelled) { log.push('first ' + chunk.length); break; }
    log.push('locked ' + String(cancelled.locked));
    const [left, right] = new Blob(['tee', 'd']).stream().tee();
    const all = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
      let text = '';
      for await (const chunk of stream) text += new TextDecoder().decode(chunk);
      return text;
    };
    log.push(...await Promise.all([all(left), all(right)]));
    const upper = new TransformStream<Uint8Array, string>({ transform(chunk, controller) { controller.enqueue(new TextDecoder().decode(chunk).toUpperCase()); } });
    for await (const text of new Blob(['pi', 'pe']).stream().pipeThrough(upper)) log.push(text);
    return JSON.stringify(log);
  }
`));

test('a closure that refers to itself keeps what it captured while an immediate holds it', t => matchesNode(t, `
  class Pull { constructor(public resolve: () => void) {} }
  export async function step(): Promise<string> {
    const pending: Pull[] = [];
    const log: string[] = [];
    const pull = (): Promise<void> => new Promise<void>(resolve => {
      pending.push(new Pull(resolve));
      const readNext = (): void => {
        log.push('step ' + pending.length);
        if (log.length > 3) { pending.shift()!.resolve(); return; }
        setImmediate(() => readNext());
      };
      readNext();
    });
    await pull();
    return log.join(',');
  }
`));
