import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
declare const unitBrand: unique symbol;
type Branded<Name extends string> = number & { readonly [unitBrand]: Name };
type Twips = Branded<'twips'>;
type Id = string & { readonly __id: true };

function brand<T extends number>(value: number): T { return value as T; }
const roundAway = (value: number): number => Math.sign(value) * Math.round(Math.abs(value)) || 0;
function twips(value: number): Twips { return brand<Twips>(roundAway(value)); }
function id(text: string): Id { return text as Id; }
function label(value: Twips, name: Id): string { return name + ':' + (value + 1); }

export function brandedValues(): string {
  const parts: string[] = [];
  for (const value of [-2.5, -1.5, -0.4, -0, 0, 0.4, 1.5, 2.5, NaN, Infinity]) {
    parts.push(String(twips(value)) + '/' + Math.sign(value) + '/' + (1 / Math.sign(value)));
  }
  parts.push(label(twips(7), id('w')));
  const texts = ['', 'a'];
  for (const text of texts) parts.push((text || 'fallback') + (id(text) || 'y') + (text && 'b'));
  const numbers = [0, -0, NaN, 3, -1];
  for (const n of numbers) {
    let calls = 0;
    const bump = (): number => { calls++; return calls; };
    parts.push(String(n || NaN) + '|' + String(n && 7) + '|' + String(n || bump()) + '|' + String(n && bump()) + '|' + calls);
  }
  return parts.join(' ');
}
`;

test('branded primitives, Math.sign, || and && values, and explicit type arguments match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['brandedValues']);
});

test('number || string is the number or the string', t => compareStrings(t, `function f(n: number): string { return String(n || 'none'); }
export function a(): string { return f(0) + f(NaN) + f(-0) + f(3); }`, ['a']));

test('branded objects fail closed', async t => {
  await rejects(t, [
    ['brand with a method', 'type B = number & { m(): void };\nexport function f(b: B): number { return b; }',
      /unsupported parameter type/u],
  ]);
});
