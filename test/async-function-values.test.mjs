// Async functions where a function returning nothing is expected: the promise is discarded, and
// their code runs in the same jobs as in Node.js.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('async functions stand where a function returning nothing is expected', async t => {
  await compareAwaited(t, `
function call(cb: () => void): void { cb(); }
async function save(): Promise<number> { return 1; }
let total = 0;
async function bump(): Promise<void> { await null; total++; }
export async function values(): Promise<string> {
  let out = '';
  call(async () => { await null; out += 'c'; });
  const h: () => void = async () => { await null; out += 'h'; };
  h();
  out += 'a';
  call(save);
  call(bump);
  const list: (() => void)[] = [bump, async () => { out += 'L'; await null; out += 'l'; }];
  for (const f of list) f();
  setTimeout(bump, 0);
  setTimeout(async () => { await null; out += 't'; }, 0);
  queueMicrotask(async () => { out += 'q'; });
  await new Promise(r => setTimeout(r, 2));
  return out + total;
}
class Button { onClick: (n: number) => void = () => {}; click(n: number): void { this.onClick(n); } }
export async function fields(): Promise<string> {
  let out = '';
  const b = new Button();
  b.onClick = async n => { await null; out += n; };
  b.click(1);
  out += 'a';
  await null; await null;
  return out;
}
export async function handled(): Promise<string> {
  let out = '';
  const fail = async (): Promise<void> => { throw new Error('inside'); };
  const safe: () => void = async () => { try { await fail(); } catch (e) { out += String(e); } };
  safe();
  [1, 2].forEach(async n => { await null; out += n; });
  await null; await null; await null;
  return out;
}
export async function scheduled(): Promise<string> {
  let ticks = 0;
  const tick = () => { ticks++; };
  setTimeout(tick, 1);
  setImmediate(tick);
  queueMicrotask(tick);
  process.nextTick(tick);
  await new Promise(r => setTimeout(r, 3));
  return String(ticks);
}
`, ['values', 'fields', 'handled', 'scheduled']);
});
