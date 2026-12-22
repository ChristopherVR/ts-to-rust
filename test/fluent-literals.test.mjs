// Object literals whose methods use and return `this` (fluent builders).
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('methods returning their object literal', t => compareStrings(t, `
function makeCounter(start: number) {
  return {
    value: start,
    inc(by?: number) { this.value += by ?? 1; return this; },
    reset() { this.value = start; return this; },
    read(): number { return this.value; },
  };
}
export function demo(): string {
  const builder = {
    parts: [] as string[],
    add(p: string) { this.parts.push(p); return this; },
    build(): string { return this.parts.join(' '); },
  };
  const text = builder.add('a').add('b').build();
  const c = makeCounter(3);
  const same = c.inc().inc(10);
  const before = c.value;
  c.reset().inc();
  return [text, builder.parts.length, before, same.value, c.read(), makeCounter(0).inc().value].join();
}
`, ['demo']));
