import { test } from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// Joining arrays of Errors, `%s` of an Error whose class overrides toString, and a toString
// override with optional parameters.
test('errors join and format as in Node.js', async t => {
  await matchesNode(t, `class Coded extends Error {
  constructor(m: string, readonly code: number = 1) { super(m); this.name = 'Coded'; }
  override toString(prefix = '', upper?: boolean): string {
    const text = prefix + 'Coded(' + this.code + '): ' + this.message;
    return upper ? text.toUpperCase() : text;
  }
}
class Plain extends Error { constructor(m: string) { super(m); this.name = 'Plain'; } }
export function joined(): string {
  const plain: Plain[] = [new Plain('x'), new Plain('y')];
  const mixed: Error[] = [new Error('a'), new TypeError('b'), new RangeError(), new Coded('c'), new Plain('')];
  const holes: (Error | undefined)[] = [new Error('u'), undefined];
  const separator = ' / ';
  return [plain.join(separator), mixed.join('; '), String(mixed), \`\${holes}\`, 'x' + plain, [new Coded('d', 4)].join()].join('|');
}
export function formatted(): string {
  const coded = new Coded('bad', 7);
  console.log('%s', coded);
  console.log('err %s and %s', coded, 'text');
  return [String(coded), coded.toString('> '), coded.toString('> ', true), \`\${coded}\`, coded + ''].join('|');
}
`);
});

test('conversions of errors that would differ are rejected', async t => {
  await rejects(t, [
    ['a required toString parameter', `class E extends Error { override toString(p?: string, q = 1, ...rest: string[]): string { return 'x'; } }
export function run(): string { return String(new E()); }`, /parameters are all optional/u],
    ['%s of a value that may or may not override', `class A extends Error {}
class B extends A { override toString(): string { return 'b'; } }
export function run(): void { const a: A = new B(); console.log('%s', a); }`, /after a format string that may convert it with %s/u],
  ]);
});
