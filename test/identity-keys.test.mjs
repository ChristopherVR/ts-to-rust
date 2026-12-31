// Objects compared by identity: Map and Set keys that are records, arrays, errors and Dates,
// and `===`, `includes` and `indexOf` of the same objects.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('record keys: identity, order, deletion while iterating, printing and JSON', async t => {
  await compareStrings(t, `import { inspect } from 'node:util';
interface User { id: number; name: string }
type Node = { id: string; next: Node[] };
const cache = new Map<User, string>();
let misses = 0;
function describe(user: User): string {
  const hit = cache.get(user);
  if (hit !== undefined) return hit;
  misses += 1;
  const text = \`\${user.name}#\${user.id}\`;
  cache.set(user, text);
  return text;
}
export function keys(): string {
  const a: User = { id: 1, name: 'a' };
  const b: User = { id: 1, name: 'a' };
  const same = a;
  const hits = new Map<User, number>();
  hits.set(a, 1);
  hits.set(b, 2);
  hits.set(same, (hits.get(same) ?? 0) + 10);
  let out = '';
  for (const [user, n] of hits) out += \`\${user.name}\${user.id}=\${n};\`;
  return \`\${hits.size} \${out} \${hits.has({ id: 1, name: 'a' })} \${a === b} \${a === same} \${a !== b}\`;
}
export function caches(): string {
  const a: User = { id: 1, name: 'a' };
  const b: User = { id: 1, name: 'a' };
  return [describe(a), describe(b), describe(a), String(misses), String(cache.size)].join();
}
export function iteration(): string {
  const tasks: User[] = [{ id: 1, name: 'x' }, { id: 2, name: 'y' }, { id: 3, name: 'z' }];
  const pending = new Set<User>(tasks);
  let order = '';
  for (const task of pending) {
    order += task.name;
    if (task.id === 1) { pending.delete(tasks[1]!); pending.add({ id: 4, name: 'w' }); }
  }
  pending.delete(tasks[0]!);
  pending.add(tasks[0]!);
  return \`\${order} \${pending.size} \${[...pending].map(u => u.name).join('')} \${JSON.stringify([...pending])}\`;
}
export function changed(): string {
  const u: User = { id: 1, name: 'a' };
  const names = new Map<User, string>([[u, 'first']]);
  u.name = 'b';
  const [held] = [...names.keys()];
  held!.id += 10;
  return \`\${names.get(u)} \${u.id} \${JSON.stringify([...names])} \${held === u} \${inspect(names)} \${inspect(new Set([u, u]))} \${JSON.stringify({ names })}\`;
}
export function graph(): string {
  const a: Node = { id: 'a', next: [] };
  const b: Node = { id: 'b', next: [] };
  const c: Node = { id: 'c', next: [a] };
  a.next.push(b, c);
  b.next.push(c);
  const visited = new Set<Node>();
  const order: string[] = [];
  const walk = (node: Node): void => {
    if (visited.has(node)) return;
    visited.add(node);
    order.push(node.id);
    for (const next of node.next) walk(next);
  };
  walk(a);
  return order.join('>') + ' ' + visited.size;
}
`, ['keys', 'caches', 'iteration', 'changed', 'graph']);
});

test('records and arrays searched and compared by identity, with no Map', async t => {
  await compareStrings(t, `interface User { id: number }
export function search(): string {
  const users: User[] = [{ id: 1 }, { id: 2 }, { id: 1 }];
  const second = users[1]!;
  const selected: User[] = [];
  selected.push(second);
  const index = users.indexOf(second);
  const rest = users.filter(u => u !== second);
  const found = users.find(u => u.id === 1)!;
  users.splice(users.indexOf(second), 1);
  return \`\${index} \${selected.includes(users[0]!)} \${selected.includes(second)} \${selected.includes({ id: 2 })} \${rest.length} \${users.map(u => u.id).join()} \${found === users[0]} \${users.lastIndexOf(found)}\`;
}
export function optional(): string {
  const a: User = { id: 1 };
  const list: (User | undefined)[] = [a, undefined];
  let pick: User | undefined;
  const before = list.indexOf(pick);
  pick = a;
  return \`\${before} \${list.indexOf(a)} \${list.includes(undefined)} \${pick === a} \${pick !== undefined} \${list.indexOf(pick)}\`;
}
export function nested(): string {
  const a = [1];
  const b = [1];
  const grid = [a, b];
  const dates = [new Date(0), new Date(0)];
  const later = dates[1]!;
  return \`\${grid.indexOf(b)} \${grid.includes([1])} \${grid.includes(a)} \${dates.indexOf(later)} \${dates.includes(new Date(0))}\`;
}
class Counter { constructor(public n: number) {} }
export function instances(): string {
  const a = new Counter(1), b = new Counter(1);
  const list = [a, b];
  return \`\${list.indexOf(b)} \${list.lastIndexOf(a)} \${list.includes(new Counter(1))} \${list.includes(b)}\`;
}
`, ['search', 'optional', 'nested', 'instances']);
});

test('record keys in generic code, class fields, interface fields and async code', async t => {
  await compareAwaited(t, `interface Item { sku: string; qty: number }
interface Room { members: Set<Item>; scores: Map<Item, number> }
function unique<T>(xs: T[]): T[] { return [...new Set(xs)]; }
function tally<K>(xs: K[]): Map<K, number> {
  const m = new Map<K, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}
class Cart {
  private picked = new Set<Item>();
  toggle(item: Item): void {
    if (this.picked.has(item)) this.picked.delete(item);
    else this.picked.add(item);
  }
  total(): number {
    let n = 0;
    for (const item of this.picked) n += item.qty;
    return n;
  }
}
class Registry<T> {
  private items = new Set<T>();
  private order: T[] = [];
  add(item: T): boolean {
    if (this.items.has(item)) return false;
    this.items.add(item);
    this.order.push(item);
    return true;
  }
  has(item: T): boolean { return this.order.includes(item); }
  get size(): number { return this.items.size; }
}
export function generic(): string {
  const a = { n: 1 };
  const list = [a, { n: 1 }, a];
  const arrays = [[1], [1]];
  return \`\${unique(list).length} \${unique(arrays).length} \${unique([1, 1, 2]).length} \${tally(list).get(a)} \${tally(['a', 'a']).get('a')}\`;
}
export function classes(): string {
  const cart = new Cart();
  const items: Item[] = [{ sku: 'a', qty: 1 }, { sku: 'b', qty: 2 }, { sku: 'a', qty: 1 }];
  for (const item of items) cart.toggle(item);
  cart.toggle(items[0]!);
  const registry = new Registry<Item>();
  const first = items[0]!;
  return \`\${cart.total()} \${registry.add(first)} \${registry.add(first)} \${registry.add({ sku: 'a', qty: 1 })} \${registry.size} \${registry.has(first)}\`;
}
export function fields(): string {
  const room: Room = { members: new Set(), scores: new Map() };
  const item: Item = { sku: 'a', qty: 1 };
  room.members.add(item);
  room.members.add(item);
  room.scores.set(item, 3);
  return \`\${room.members.size} \${room.scores.get(item)} \${[...room.members].map(m => m.sku)}\`;
}
export async function served(): Promise<string> {
  const active = new Set<Item>();
  const log: string[] = [];
  const serve = async (item: Item) => {
    active.add(item);
    await Promise.resolve();
    log.push(\`\${item.sku}:\${active.size}\`);
    active.delete(item);
  };
  const a = { sku: 'a', qty: 1 }, b = { sku: 'b', qty: 2 };
  await Promise.all([serve(a), serve(b), serve(a)]);
  return \`\${log.join()} \${active.size}\`;
}
`, ['generic', 'classes', 'fields', 'served']);
});

test('Error keys, and errors searched by identity', async t => {
  await compareStrings(t, `class HttpError extends Error { constructor(public status: number) { super('http ' + status); } }
class NotFound extends HttpError { constructor() { super(404); } }
const seen = new Set<Error>();
function report(e: Error): boolean {
  if (seen.has(e)) return false;
  seen.add(e);
  return true;
}
export function thrown(): string {
  const missing = new NotFound();
  const range = new RangeError('r');
  let out = '';
  for (let i = 0; i < 3; i++) {
    try { if (i === 1) throw range; throw missing; }
    catch (e) { if (e instanceof Error) out += report(e) + ','; }
  }
  const other = new HttpError(500);
  const list: Error[] = [other, missing, range];
  out += \`\${list.indexOf(missing)} \${list.includes(new NotFound())} \${list.lastIndexOf(other)} \${list.includes(range)} \${seen.has(other)} \${seen.size}\`;
  seen.delete(range);
  return out + \` \${seen.size} \${[...seen].map(e => e.message).join('|')}\`;
}
export function counted(): string {
  const a = new Error('x');
  const b = new Error('x');
  const h = new HttpError(404);
  const counts = new Map<Error, number>();
  for (const e of [a, b, a, h, h]) counts.set(e, (counts.get(e) ?? 0) + 1);
  a.message = 'changed';
  return \`\${counts.size} \${[...counts.values()].join()} \${a === b} \${counts.get(a)} \${[...counts.keys()].map(e => e.message).join()}\`;
}
`, ['thrown', 'counted']);
});

test('plain errors as keys and in searches', async t => {
  await compareStrings(t, `export function run(): string {
  const a = new Error('e'), b = new Error('e');
  const list = [a, b];
  const set = new Set<Error>(list);
  set.add(a);
  return \`\${set.size} \${set.has(b)} \${set.has(new Error('e'))} \${list.indexOf(b)} \${list.includes(new Error('e'))} \${list.includes(a)} \${list.filter(x => x !== a).length}\`;
}
`, ['run']);
});

test('an object of a wider type as a key of a narrower one', t => compareStrings(t, `
interface Named { name: string }
interface User { name: string; age: number }
export function main(): string { const u: User = { name: 'a', age: 1 }; const v: Named = { name: 'v' }; const s = new Set<Named>(); s.add(u); s.add(v); s.add(u);
  const m = new Map<Named, number>([[u, 1]]); for (const x of s) { x.name += '!'; m.set(x, (m.get(x) ?? 0) + 1); }
  u.age = 7; const out = [String(s.has(u)), String(s.size), String(s.has({ name: 'a!' })), JSON.stringify([...s]), JSON.stringify(u), String(m.get(u)), Object.keys([...s][0]!).join(), String([...s].indexOf(u))]; return out.join(' '); }
`, ['main']));

test('keys of a union of record types and weak sets of errors stay refused', async t => {
  await rejects(t, [
    ['a union of record types as a key', `interface Dog { kind: 'dog' }
interface Cat { kind: 'cat' }
export function f(): number { const s = new Set<Dog | Cat>(); return s.size; }
`, /Map and Set keys must be/u],
    ['a weak set of errors', `export function f(): boolean { const s = new WeakSet<Error>(); return s.has(new Error('x')); }
`, /WeakSet keys and targets must be/u],
  ]);
});

test('an object is found in a Set of a narrower type', t => compareStrings(t, `
interface Named { name: string }
interface User { name: string; age: number }
export function run(): string { const u: User = { name: 'a', age: 1 }; const s = new Set<Named>(); s.add(u); return String(s.has(u)) + JSON.stringify([...s]); }
`, ['run']));
