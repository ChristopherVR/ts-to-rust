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
  const c: symbol | undefined = b === a ? undefined : a;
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

test('symbol features outside the supported subset fail at conversion', async t => {
  await rejects(t, [
    ['a well-known symbol as a value', 'export function f(): string { return String(Symbol.asyncIterator); }',
      /well-known symbol Symbol.asyncIterator is only supported as a class member name/u],
  ]);
});
