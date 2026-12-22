// Members of a type parameter's values that a constraint declares, and what generic interfaces
// with generic methods give classes.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a method a constraint declares is the instance class\'s own', t => compareStrings(t, `
interface Comparable<T> { compareTo(other: T): number }
class Age implements Comparable<Age> {
  constructor(readonly years: number) {}
  compareTo(other: Age): number { return this.years - other.years; }
}
class Name implements Comparable<Name> {
  constructor(readonly text: string) {}
  compareTo(other: Name): number { return this.text < other.text ? -1 : this.text > other.text ? 1 : 0; }
  toString(): string { return '<' + this.text + '>'; }
}
function max<T extends Comparable<T>>(items: T[]): T | undefined {
  let best: T | undefined;
  for (const item of items) if (!best || item.compareTo(best) > 0) best = item;
  return best;
}
export function demo(): string {
  const names = [new Name('a'), new Name('c'), new Name('b')];
  const oldest = max([new Age(3), new Age(9), new Age(5)]);
  return [oldest?.years, max(names)?.text, names.join(', '), names.join()].join('|');
}
`, ['demo']));

test('a generic interface with generic methods, implemented by a generic class', t => compareStrings(t, `
interface Repo<T extends { id: number }> {
  find<U extends T = T>(predicate: (item: T) => boolean): T | undefined;
  map<U>(f: (item: T) => U): U[];
}
class MemoryRepo<T extends { id: number }> implements Repo<T> {
  constructor(private items: T[]) {}
  find(predicate: (item: T) => boolean): T | undefined { return this.items.find(predicate); }
  map<U>(f: (item: T) => U): U[] { return this.items.map(f); }
}
export function demo(): string {
  const repo: Repo<{ id: number; name: string }> = new MemoryRepo([{ id: 1, name: 'one' }, { id: 2, name: 'two' }]);
  return [repo.find(i => i.id === 2)?.name, repo.map(i => i.id).join(), repo.map(i => i.name).join('+')].join('|');
}
`, ['demo']));
