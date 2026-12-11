// Code the compiler emits for speed (collections read in place under a field's lock, integer
// arithmetic, string building) must stay exact: each case runs in Node and as Rust and the
// results must match.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('Map and Set fields are read in place, with the key evaluated before the lock', async t => {
  await compareStrings(t, `
class Counter {
  private readonly counts = new Map<string, number>();
  private readonly ids = new Map<number, string>();
  readonly seen = new Set<string>();
  add(word: string): number {
    this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
    return this.counts.get(word) ?? -1;
  }
  // The key's evaluation changes the same map: JavaScript looks up after it ran.
  bump(word: string): string {
    this.counts.set(word, 100);
    return word;
  }
  reentrant(word: string): string {
    return String(this.counts.get(this.bump(word))) + ':' + String(this.counts.has(this.bump(word + '!')));
  }
  label(id: number): string {
    this.ids.set(id, 'id' + id);
    return (this.ids.get(id) ?? '-') + (this.ids.get(-0) ?? '-') + (this.ids.get(NaN) ?? '-') + String(this.ids.has(0));
  }
  mark(word: string): boolean {
    const fresh = !this.seen.has(word);
    this.seen.add(word);
    return fresh;
  }
}

export function counted(): string {
  const counter = new Counter();
  const out: number[] = [];
  for (const word of ['a', 'b', 'a', 'c', 'a', 'b']) out.push(counter.add(word));
  return out.join(',') + ' ' + counter.reentrant('z') + ' ' + counter.reentrant('a');
}

export function numbered(): string {
  const counter = new Counter();
  return [counter.label(0), counter.label(NaN), counter.label(1.5)].join(' ');
}

export function marked(): string {
  const counter = new Counter();
  return ['x', 'y', 'x'].map(word => String(counter.mark(word))).join(',');
}
`, ['counted', 'numbered', 'marked']);
});
