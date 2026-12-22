// `<`, `>`, `<=` and `>=` of objects that convert to primitives.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('objects with valueOf, toString and Symbol.toPrimitive compare as Node compares them', t => compareStrings(t, `
const log: string[] = [];
class Money {
  constructor(readonly cents: number) {}
  valueOf(): number { log.push('v' + this.cents); return this.cents; }
}
class Name {
  constructor(readonly s: string) {}
  toString(): string { log.push('s' + this.s); return this.s; }
}
class Plain { constructor(readonly s: string) {} }
class Version {
  constructor(private major: number) {}
  [Symbol.toPrimitive](hint: string): number | string {
    log.push(hint + this.major);
    return this.major > 9 ? 'v' + this.major : this.major;
  }
}
export function demo(): string {
  const a = new Money(5), b = new Money(10);
  const money = [a < b, a > b, a <= b, a >= a, +a, Number(b)];
  const names = [new Name('pear'), new Name('apple'), new Name('fig')];
  names.sort((x, y) => x < y ? -1 : x > y ? 1 : 0);
  const plain = [new Plain('a') < new Plain('b'), new Plain('a') <= new Plain('b')];
  const one = new Version(1), two = new Version(2), ten = new Version(10), nine = new Version(9), big = new Version(11);
  const versions = [one < two, ten < big, ten > nine, one >= ten, \`\${ten}\`, String(one)];
  return money.join() + names.map(n => n.s).join() + plain.join() + versions.join() + log.join();
}
`, ['demo']));
