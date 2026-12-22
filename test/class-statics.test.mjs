import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('static fields made by factory calls hold what they have once the modules load', async t => {
  await compareStrings(t, `
class Temp {
  constructor(readonly c: number) {}
  static of(c: number): Temp { return new Temp(c); }
  static sum(a: number[]) { return a.reduce((x, y) => x + y, 0); }
  static readonly ZERO = Temp.of(0);
  static readonly NAMES = names();
  static readonly TOTAL = Temp.sum([1, 2]);
}
function names(): string[] { return ['a', 'b'].map(s => s + '!'); }
export function run(): string { return [Temp.ZERO.c, Temp.NAMES.join(), Temp.TOTAL, Temp.of(2).c, Temp.ZERO === Temp.ZERO].join(' '); }
`, ['run']);
});
