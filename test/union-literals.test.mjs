// Unions mixing number and string literals: array searches, switch and discriminants.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('searching and switching on number and string unions', t => compareStrings(t, `
type Size = 'auto' | 0 | 1 | 2;
function pick(v: number | string): string {
  switch (v) {
    case 'none': return 'n';
    case 3: return 'three';
    case 'x':
    case 0: return 'xz';
    default: return 'd' + v;
  }
}
function maybe(v: Size | undefined): string {
  switch (v) { case 'auto': return 'a'; case 2: return 'two'; case undefined: return 'u'; default: return 'other'; }
}
export function searches(): string {
  const sizes: Size[] = ['auto', 0, 2, 0];
  const numbers: (number | string)[] = [NaN, -0, '0', 'NaN'];
  const optional: (number | string | undefined)[] = [1, undefined, NaN];
  return [sizes.includes(0), sizes.indexOf('auto'), sizes.lastIndexOf(0), sizes.indexOf(1), sizes.includes('auto'),
    numbers.includes(NaN), numbers.indexOf(NaN), numbers.indexOf(0), numbers.includes('NaN'), numbers.indexOf('0'),
    optional.includes(undefined), optional.includes(NaN), optional.indexOf('1')].join();
}
export function switches(): string {
  return [pick('none'), pick(3), pick(0), pick(-0), pick('x'), pick(7), pick('3'), pick(NaN),
    maybe('auto'), maybe(2), maybe(undefined), maybe(1)].join();
}
`, ['searches', 'switches']));

test('object unions whose discriminants mix numbers, strings and booleans', t => compareStrings(t, `
type Shape = { kind: 1; r: number } | { kind: 'sq'; s: number } | { kind: 2 | true; w: string };
function area(s: Shape): string {
  if (s.kind === 1) return String(s.r * 3);
  if (s.kind === 'sq') return String(s.s * s.s);
  return s.w;
}
function bySwitch(s: Shape): string {
  switch (s.kind) {
    case 1: return 'circle ' + s.r;
    case 'sq': return 'square ' + s.s;
    default: return 'other ' + s.w + s.kind;
  }
}
export function demo(): string {
  const shapes: Shape[] = [{ kind: 1, r: 2 }, { kind: 'sq', s: 3 }, { kind: 2, w: 'two' }, { kind: true, w: 't' }];
  return [shapes.map(area).join(), shapes.map(bySwitch).join(), JSON.stringify(shapes), shapes.map(s => s.kind).join(),
    shapes.filter(s => s.kind !== 'sq').length].join('|');
}
`, ['demo']));
