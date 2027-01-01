// Locals declared without a value that a `try` block and its `catch` clause each assign.
import test from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('locals assigned in try and in catch', async t => {
  await compareStrings(t, `
interface R { id: number; tags: string[] }
class Box { constructor(readonly v: number) {} }
function make(n: number): Box { if (n <= 0) throw new RangeError('low'); return new Box(n); }
function parse(s: string): string {
  let n: number;
  try { const v: unknown = JSON.parse(s); if (typeof v !== 'number') throw new Error('not'); n = v; } catch { n = -1; }
  let r: R;
  try { if (n < 0) throw new Error('neg'); r = { id: n, tags: ['ok'] }; } catch (e) { r = { id: 0, tags: [(e as Error).message] }; }
  r.tags.push('more');
  let b: Box;
  try { b = make(n); } catch { b = new Box(7); } finally { n += 1; }
  let list: number[];
  try { list = [make(n).v]; } catch { list = []; }
  list.push(5);
  let ok: boolean;
  try { make(n); ok = true; } catch { ok = false; }
  let u: string | number;
  try { if (n > 2) throw new Error('x'); u = n; } catch { u = 'x' + n; }
  let d: Date;
  try { d = new Date(n); d.toISOString(); } catch { d = new Date(0); }
  return [n, r.id, r.tags.join('+'), b.v, list.join(), ok, d.getTime()].join(' ') + u;
}
export function number(): string { return parse('4'); }
export function text(): string { return parse('"s"'); }
export function broken(): string { return parse('{bad'); }
`, ['number', 'text', 'broken']);
});

test('locals only a try block assigns, whose catch clause leaves, and both without noUncheckedIndexedAccess', async t => {
  await compareStrings(t, `
class Box { constructor(readonly v: number) {} }
function only(text: string): Box {
  let box: Box;
  try { if (text === 'bad') throw new Error('x'); box = new Box(1); } catch (e) { throw new Error('Invalid: ' + (e as Error).message); }
  return box;
}
function both(n: number): Box {
  let box: Box;
  try { if (n < 0) throw new Error('x'); box = new Box(n); } catch { box = new Box(7); }
  return box;
}
function nested(n: number): string {
  let box: Box;
  for (;;) { try { if (n < 3) throw new Error('low'); box = new Box(n); break; } catch { n++; } }
  return String(box.v);
}
export function run(): string {
  let message = '';
  try { only('bad'); } catch (e) { message = (e as Error).message; }
  return [only('ok').v, message, both(-1).v, both(2).v, nested(0)].join();
}
`, ['run'], {}, false, { noUncheckedIndexedAccess: false });
});
