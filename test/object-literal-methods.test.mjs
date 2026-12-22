import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A method of an object literal (`{ get(name) { ... } }`) that does not use `this` is a function
// value held by the record, like an arrow function property.
const SOURCE = `
export interface Store {
  entries: number[];
  get(name: string): number | undefined;
  count(): number;
  label?(prefix: string): string;
}

function make(base: number): Store {
  let calls = 0;
  return {
    entries: [1, 2],
    get(name: string): number | undefined {
      calls++;
      if (name === 'missing') return undefined;
      return base + calls + name.length;
    },
    count() { return calls; },
    label(prefix) { return prefix + ':' + base; },
  };
}

export function main(): string {
  const store = make(10);
  const a = store.get('a');
  const b = store.get('missing');
  const other = make(20);
  other.get('xyz');
  return [String(a), String(b), String(store.count()), String(other.count()), store.label?.('s') ?? '-',
    String(store.entries.length)].join(' ');
}
`;

test('object literal methods are function values', async t => {
  await compareStrings(t, SOURCE, ['main']);
});

test('object literal methods using this match Node.js', async t => {
  await compareStrings(t, 'interface C { n: number; read(): number }\n'
    + 'export function f(): string { const c: C = { n: 1, read() { return this.n; } }; return String(c.read()); }', ['f']);
});

test('generator methods of object literals fail closed', async t => {
  const prefix = 'interface C { n: number; read(): number }\n';
  await rejects(t, [
    ['a generator', 'interface G { n: number; read(): Iterable<number> }\nexport function f(): number { const c: G = { n: 1, *read() { yield 1; } }; return c.n; }',
      /object literal methods must be plain|generator|supported record type/u],
  ], prefix);
});
