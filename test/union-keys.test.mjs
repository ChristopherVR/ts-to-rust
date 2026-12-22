// Map keys and Set elements of unions of numbers, strings and booleans, and of primitives that
// may be `undefined` or `null` (native/src/emitter/keys.rs). Compared with Node.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const KEYS = `
export function mixed(): string {
  const m = new Map<string | number, number>();
  m.set('1', 1); m.set(1, 2); m.set(NaN, 3); m.set(-0, 4); m.set(NaN, 5);
  const kinds = [...m.keys()].map(k => typeof k).join();
  const zero = [...m.keys()][3];
  return \`\${m.get('1')},\${m.get(1)},\${m.get(NaN)},\${m.get(0)},\${m.size},\${kinds},\${1 / Number(zero)}\`;
}
export function elements(): string {
  const s = new Set<number | string | boolean>([1, '1', true, 'true', 1]);
  s.delete(1);
  return \`\${s.size} \${[...s].join()} \${s.has('1')} \${s.has(true)} \${s.has(false)}\`;
}
export function nulls(): string {
  const m = new Map<boolean | null, string>();
  m.set(null, 'n'); m.set(false, 'f');
  return \`\${m.get(null)}\${m.get(false)}\${m.get(true)}\${m.size}\`;
}
export function missing(): string {
  const m = new Map<string | undefined, number>();
  m.set(undefined, 1); m.set('undefined', 2);
  return \`\${m.get(undefined)}\${m.get('undefined')}\${m.has('x')}\`;
}
export function both(): string {
  const m = new Map<number | null | undefined, string>();
  m.set(null, 'null'); m.set(undefined, 'undef'); m.set(NaN, 'nan');
  return \`\${m.get(null)}\${m.get(undefined)}\${m.get(NaN)}\${m.size}\`;
}
function tally(items: (string | number)[]): Map<string | number, number> {
  const m = new Map<string | number, number>();
  for (const item of items) m.set(item, (m.get(item) ?? 0) + 1);
  return m;
}
export function counted(): string {
  const t = tally([1, 'a', 1, 'a', 'a', 2]);
  let out = '';
  for (const [key, n] of t) out += \`\${key}=\${n};\`;
  return out + t.size;
}
const NAMES = new Map<string | number, string>([[1, 'one'], ['two', '2']]);
export function constant(): string { return \`\${NAMES.get(1)} \${NAMES.get('two')} \${NAMES.has('1')}\`; }
`;

test('union and optional keys match Node', t => compareStrings(t, KEYS,
  ['mixed', 'elements', 'nulls', 'missing', 'both', 'counted', 'constant']));
