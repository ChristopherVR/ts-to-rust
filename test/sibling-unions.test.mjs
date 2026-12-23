import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Unions of classes of one hierarchy, Error classes among them, read and call the members each
// declares (they dispatch on the object's class).
test('members of unions of error classes and sibling classes match JavaScript', async t => {
  await compareStrings(t, `class Invalid extends Error {
  constructor(readonly field: string) { super('invalid ' + field); this.name = 'Invalid'; }
  describe(): string { return 'bad ' + this.field; }
}
class Missing extends Error {
  constructor(readonly field: string) { super('missing ' + field); }
  describe(): string { return 'no ' + this.field; }
}
class Timeout extends TypeError { field = 't'; describe(): string { return 'slow'; } }
type Failure = Invalid | Missing | Timeout;
type Result = { ok: true; value: number } | { ok: false; error: Failure };
function fail(n: number): never {
  if (n === 0) throw new Invalid('a');
  if (n === 1) throw new Missing('b');
  throw new Timeout('c');
}
function parse(n: number): Result {
  return n > 1 ? { ok: true, value: n } : { ok: false, error: n > 0 ? new Invalid('p') : new Missing('q') };
}
export function errors(): string {
  const out: string[] = [];
  for (let i = 0; i < 3; i++) {
    try { fail(i); }
    catch (e) {
      if (e instanceof Invalid || e instanceof Missing) out.push(e.field, e.describe(), e.message, e.name, String(e));
      else if (e instanceof Timeout) out.push(e.field);
    }
  }
  const all: Failure[] = [new Invalid('x'), new Missing('y'), new Timeout('z')];
  for (const item of all) out.push(item.message + ':' + item.describe() + ':' + item.field + ':' + item.name);
  const [first] = all;
  out.push(String(first?.field), first?.message ?? '', String(all[2] instanceof TypeError));
  return out.join('|');
}
export function results(): string {
  return [5, 1, 0].map(n => {
    const r = parse(n);
    if (r.ok) return String(r.value);
    const e = r.error;
    return e.message + ' ' + (e instanceof Invalid ? e.field : e.describe());
  }).join();
}
class Shape {}
class Round extends Shape { constructor(public size: number) { super(); } describe(): string { return 'round' + this.size; } }
class Flat extends Shape { constructor(public size: number) { super(); } describe(): string { return 'flat' + this.size; } }
export function siblings(): string {
  const list: (Round | Flat)[] = [new Round(1), new Flat(2)];
  let total = 0;
  for (const s of list) { total += s.size; s.size++; }
  return [total, list.map(s => s.describe()).join(), list.map(s => s.size).join()].join(' ');
}
`, ['errors', 'results', 'siblings']);
});
