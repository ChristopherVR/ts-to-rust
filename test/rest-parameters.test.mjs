import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
function add32(...values: number[]): number {
  let sum = 0;
  for (const value of values) sum = (sum + value) >>> 0;
  return sum;
}
function label(prefix: string, ...parts: string[]): string {
  return prefix + parts.join('-') + parts.length;
}
class Bag {
  items: number[] = [];
  constructor(...first: number[]) {
    this.items = [...first];
  }
  add(...more: number[]): number {
    for (const m of more) this.items.push(m);
    return this.items.length;
  }
  static count(...all: string[]): number {
    return all.length;
  }
}
export function rest(): string {
  const xs = [1, 2, 3];
  const bag = new Bag(4, 5);
  bag.add();
  bag.add(...xs, 9);
  return [add32(), add32(1), add32(0xffffffff, 2, 3), add32(...xs), add32(7, ...xs, 8)].join(',')
    + label('a') + label('b', 'c') + label('d', ...['e', 'f']) + bag.items.join(':') + Bag.count('x', 'y');
}
`;

test('rest parameters gather the remaining arguments', async t => {
  await compareStrings(t, SOURCE, ['rest']);
});

test('rest parameters that would share or change arrays fail closed', async t => {
  await rejects(t, [
    ['changed rest', 'function f(...xs: number[]): number { xs.push(1); return xs.length; }\nexport function g(): number { return f(1); }',
      /rest parameter|needs a local|cannot change/u],
    ['as a value', 'function f(...xs: number[]): number { return xs.length; }\nfunction call(h: (a: number) => number): number { return h(1); }\nexport function g(): number { return call(f); }',
      /rest parameter cannot be used as a value|TS2345/u],
  ]);
});
