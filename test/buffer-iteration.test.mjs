// for...of over a Buffer, compared with Node.js: each element is read as the loop reaches it,
// so writes to the bytes during the loop show.
import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('for...of over a Buffer: writes during the loop, break, continue, views and closures', async t => {
  await matchesNode(t, `
    export function writes(): string {
      const data = Buffer.from('a\\nbb\\nccc');
      const view = data.subarray(1);
      const seen: number[] = [];
      let first = true;
      outer: for (const byte of data) {
        if (first) {
          view[0] = 120;
          data[data.length - 1] = 33;
          first = false;
        }
        if (byte === 10) continue outer;
        if (byte === 33) break;
        seen.push(byte);
      }
      return seen.join() + data.toString();
    }

    export function changed(): string {
      const out: number[] = [];
      for (let b of Buffer.from([1, 2, 3])) {
        b *= 2;
        out.push(b);
      }
      let total = 0;
      for (const b of Buffer.alloc(0)) total += b;
      for (const b of Buffer.from('héllo').subarray(1, 3)) total += b;
      return out.join() + ' ' + total;
    }

    class Frame {
      constructor(readonly body: Buffer) {}
      checksum(): number {
        let sum = 0;
        for (const b of this.body) sum = (sum + b) & 255;
        return sum;
      }
    }

    export async function held(): Promise<string> {
      const frame = new Frame(Buffer.from('frame body'));
      const pending: Promise<number>[] = [];
      for (const b of frame.body) pending.push(Promise.resolve(b + 1));
      return (await Promise.all(pending)).join() + ' ' + frame.checksum();
    }`);
});
