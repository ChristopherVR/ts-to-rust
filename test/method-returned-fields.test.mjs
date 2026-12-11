import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// A method that returns a function-valued field is seen by the class pass, which runs before
// the rest of the module is lowered.
const SOURCE = `
type Read = (n: number) => number;
export class Doc {
  readonly #read: Read = (n: number): number => n * 2;
  reader(): Read { return this.#read; }
}
export function main(): string { const r = new Doc().reader(); return String(r(4) + r(1)); }
`;

test('methods returning function-valued fields match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main']);
});
