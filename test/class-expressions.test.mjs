// Class expressions used where they stand (`new (class { ... })()`), compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
interface Shape { area(): number; }
class Base { hello() { return 'h'; } }
const single = new (class { count = 0; next() { return ++this.count; } })();
function make(k: number): Shape { return new (class implements Shape { area() { return k * 2; } })(); }
function total(list: Shape[]): number { let sum = 0; for (const item of list) sum += item.area(); return sum; }
function greet(o: Base): string { return o.hello(); }

export function getter(): string {
  const x = new (class { v = 'i'; get g() { return this.v + '!'; } })();
  return x.g;
}
export function captures(): string {
  return String(total([make(1), make(2), new (class implements Shape { area() { return 100; } })()]));
}
export function looped(): string {
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += greet(new (class extends Base { override hello() { return 'x' + i; } })());
  }
  return out;
}
export function moduleLevel(): string { return String(single.next()) + single.next(); }
`;

test('class expressions used where they stand', async t => {
  await compareStrings(t, SOURCE, ['getter', 'captures', 'looped', 'moduleLevel']);
});

test('class expressions that would move observably still fail', async t => {
  await rejects(t, [
    ['a static member', 'const log: string[] = [];\nexport function f(): number { return new (class { static x = log.push("s"); y = 1; })().y; }', /unsupported/u],
  ]);
});
