// Compound assignment of a local that a test narrowed to a number or a string.
import test from 'node:test';
import { script } from './support/script.mjs';

test('a narrowed optional or union local is updated in place', t => {
  script(t, `
    function bytes(out: Uint8Array, at: number, v: number | undefined): void { for (; v; ++at) out[at] = v, v >>>= 8; }
    const held = new Uint8Array(6);
    bytes(held, 1, 70000);
    bytes(held, 0, undefined);
    function step(v: number | undefined, w: number | string | null): string {
      let out = '';
      while (v) { v -= 3; if (v < 0) v = undefined; out += v; }
      if (v === undefined) v = 2;
      v *= 5; v **= 2; v |= 1;
      if (typeof w === 'number') { w += v; w /= 2; out += w; }
      if (typeof w === 'string') { w += '!'; out += w; }
      return out + v;
    }
    console.log(held.join(), step(7, 3), step(undefined, 'x'), step(0, null), step(9, 1));
  `);
});
