import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Symbol descriptions and conversions, the global registry (`Symbol.for`, `Symbol.keyFor`), and
// symbols as values compared by identity.
const SOURCE = `
const EOF = Symbol('eof');
const PLAIN = Symbol();
const SHARED = Symbol.for('app.shared');
function tag(name: string): symbol {
  return Symbol(name);
}
export function descriptions(): string {
  const n = 12;
  const out = [EOF.description ?? '-', String(PLAIN.description), EOF.toString(), String(PLAIN), String(Symbol('')),
    String(Symbol(undefined).description), Symbol(n).toString(), tag('x').description ?? '-', String(EOF.valueOf() === EOF)];
  return out.join('|');
}
export function identity(): string {
  const a = tag('same');
  const b = tag('same');
  const c: symbol | undefined = a;
  return [a === b, a === a, c === a, c === undefined, EOF === EOF, Symbol.for('app.shared') === SHARED, Symbol.for('other') === SHARED]
    .map(x => String(x)).join(',');
}
export function registry(): string {
  const key = 'app.' + 'shared';
  return [Symbol.keyFor(SHARED) ?? '-', Symbol.keyFor(EOF) ?? '-', String(Symbol.keyFor(Symbol.for(key)) === key),
    Symbol.for('app.shared').description ?? '-', Symbol.for('late').toString(), String(Symbol.keyFor(Symbol('late')))].join('|');
}
`;

test('symbols match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['descriptions', 'identity', 'registry']);
});

const KEYS = `
import { EDGE } from './keys';
const OTHER = Symbol('edge');
type Tagged = { label: string } & { [EDGE]?: string, [OTHER]: number };
export function records(): string {
  const a: Tagged = { label: 'a', [OTHER]: 7 };
  const b: Tagged = { ...a, [EDGE]: 'b' };
  return [a[EDGE] ?? '-', b[EDGE] ?? '-', String(b[OTHER]), JSON.stringify(b)].join('|');
}
export function updates(): string {
  const a = { [EDGE]: 1, [OTHER]: 2, __tsr_symbol_0: 'plain' };
  const alias = a;
  alias[EDGE]++;
  a[OTHER] += 4;
  return [String(a[EDGE]), String(alias[OTHER]), a.__tsr_symbol_0,
    String(Object.prototype.hasOwnProperty.call(a, OTHER))].join(':');
}
class Box {
  [EDGE]: number;
  constructor(n: number) { this[EDGE] = n; }
  static [EDGE](): number { return 1; }
  [OTHER](n: number): number { this[EDGE] += n; return this[EDGE]; }
}
export function classes(): string {
  const box = new Box(Box[EDGE]());
  box[EDGE]++;
  return String(box[OTHER](3)) + ':' + box[EDGE];
}
`;

test('unique symbol properties match JavaScript', async t => {
  await compareStrings(t, KEYS, ['records', 'updates', 'classes'], { 'keys.ts': "export const EDGE = Symbol('edge');" });
});

// Well-known symbol members of classes: `[Symbol.toPrimitive]`, `[Symbol.toStringTag]` (a getter or
// readonly field) and `static [Symbol.hasInstance]`, with JavaScript's ToPrimitive order (hints,
// `toString`/`valueOf` fallbacks, `[object Tag]`).
const MEMBERS = `
class Log { text = ''; put(s: string): void { this.text += s + ';'; } }
class Money {
  constructor(public cents: number, public log: Log) {}
  [Symbol.toPrimitive](hint: string): string | number {
    this.log.put('hint ' + hint);
    return hint === 'number' ? this.cents / 100 : '$' + (this.cents / 100).toFixed(2);
  }
}
class Point {
  constructor(public x: number, public y: number) {}
  toString(): string { return \`(\${this.x}, \${this.y})\`; }
  valueOf(): number { return this.x + this.y; }
}
class Plain { n = 1; }
class Tagged {
  get [Symbol.toStringTag](): string { return 'Tagged'; }
}
class Fixed {
  readonly [Symbol.toStringTag] = 'Fixed';
}
class Even {
  constructor(public n: number) {}
  static [Symbol.hasInstance](value: Even): boolean { return value.n % 2 === 0; }
}
class Counted {
  valueOf(): number { return 7; }
}
export function conversions(): string {
  const log = new Log();
  const m = new Money(1234, log);
  const p = new Point(1, 2);
  const out = [String(m), \`\${m}\`, 'x' + m, String(Number(m)), String(p), \`\${p}\`, 'p=' + p, String(Number(p)),
    String(new Plain()), \`\${new Tagged()}\`, 'f ' + new Fixed(), String(Number(new Counted())), 'c' + new Counted(),
    String(new Counted())];
  return out.join('|') + ' / ' + log.text;
}
export function instances(): string {
  return [new Even(2) instanceof Even, new Even(3) instanceof Even].map(b => String(b)).join(',');
}
`;

test('well-known symbol members of classes match JavaScript', async t => {
  await compareStrings(t, MEMBERS, ['conversions', 'instances']);
});

test('symbol features outside the supported subset fail at conversion', async t => {
  await rejects(t, [
    ['a registry symbol as a computed key', "const KEY = Symbol.for('key'); class A { [KEY] = 1; } export function f(): number { return new A()[KEY]; }",
      /computed member names are unsupported/u],
    ['a well-known symbol as a value', 'export function f(): string { return String(Symbol.asyncIterator); }',
      /well-known symbol Symbol.asyncIterator is only supported as a class member name/u],
    ['another well-known symbol as a member name', 'class A { static get [Symbol.species]() { return A; } }\nexport function f(): number { return 1; }',
      /the well-known symbol Symbol.species is unsupported as a member name/u],
    ['a toString only a subclass defines', 'class A { n = 1; }\nclass B extends A { toString(): string { return "b"; } }\n'
      + 'export function f(a: A): string { return String(a); }',
      /converting this A to a primitive needs toString\(\) on A or a base class/u],
    ['a static toStringTag', 'class A { static readonly [Symbol.toStringTag] = "A"; }\nexport function f(): number { return 1; }',
      /\[Symbol.toStringTag\] must be an instance getter or readonly field/u],
    ['an object added to a string before an impure operand', 'class A { toString(): string { return "a"; } }\n'
      + 'let n = 0;\nfunction bump(): string { n += 1; return String(n); }\nexport function f(): string { return new A() + bump(); }',
      /an object added to a string needs a pure right operand/u],
  ]);
});
