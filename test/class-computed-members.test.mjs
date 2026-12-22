// Computed member names and computed access of class members, compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const KEY = 'hello';
const Names = { Run: 'run' } as const;
class C {
  ['lit'](): string { return 'l'; }
  [KEY]: string = 'h';
  [\`tpl\`] = 2;
  [Names.Run](): string { return 'r'; }
  static [KEY] = 's';
  get [\`got\`](): string { return 'g'; }
}
class P {
  a = 1;
  b = 2;
  sum(): number { let s = 0; for (const k of ['a', 'b'] as const) s += this[k]; return s; }
  set(k: 'a' | 'b', v: number): void { this[k] = v; }
  bump(k: 'a' | 'b') { this[k] += 10; this[k]++; --this[k]; }
  up() { return 'u'; }
  down() { return 'd'; }
  go(m: 'up' | 'down') { return this[m](); }
}
class Flags {
  seen: string[] = [];
  x = 'x';
  y = 'y';
  read(k: 'x' | 'y'): string { return this[k]; }
  write(k: 'x' | 'y', v: string): void { this[k] = this.note(v); }
  note(v: string): string { this.seen.push(v); return v; }
}

export function names(): string {
  const c = new C();
  c[KEY] += '!';
  return c.lit() + c.hello + c.tpl + c[Names.Run]() + c[KEY] + C[KEY] + c.got;
}
export function chosen(): string {
  const p = new P();
  p.set('a', 5);
  p.bump('b');
  return p.sum() + p.go('up') + p.go('down');
}
export function keys(): string {
  const p = new P();
  const order: ('a' | 'b')[] = ['b', 'a'];
  return order.map(k => p[k]).join();
}
export function ordered(): string {
  const f = new Flags();
  f.write('y', 'one');
  f.write('x', 'two');
  return f.read('x') + f.read('y') + f.seen.join();
}
`;

test('computed members of classes with constant keys and keys of a few names', async t => {
  await compareStrings(t, SOURCE, ['names', 'chosen', 'keys', 'ordered']);
});

test('computed member access by any string still fails', async t => {
  await rejects(t, [
    ['a key of type string', 'class A { x = 1; }\nexport function f(k: string): number { const a = new A(); return (a as unknown as Record<string, number>)[k]!; }', /unsupported/u],
    ['a name computed at run time', 'declare const n: string;\nclass A { [n + "x"] = 1; }\nexport function f(): number { return 1; }', /computed member names are unsupported|TS\d+/u],
  ]);
});
