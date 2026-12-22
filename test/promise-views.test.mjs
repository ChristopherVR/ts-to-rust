// A promise where a promise of a wider type is expected is the same promise: it settles and runs
// reactions as the original does, and equals it.
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

test('a promise stands where a promise of a wider value is expected', async t => {
  await compareAwaited(t, `
function load(): Promise<number> { return Promise.resolve(2); }
export async function mixed(): Promise<string> {
  const tasks: Promise<unknown>[] = [load(), Promise.resolve('x')];
  const text: () => Promise<unknown> = () => Promise.resolve('y');
  tasks.push(text());
  let out = '';
  for (const task of tasks) out += String(await task) + ';';
  return out;
}
export async function optional(): Promise<string> {
  const later: () => Promise<number | undefined> = () => load();
  const either: Promise<number | string> = load();
  return String(await later()) + ',' + String(await either);
}
export async function order(): Promise<string> {
  let out = '';
  const source = load();
  const wide: Promise<number | undefined> = source;
  const a = source.then(() => { out += 'a'; });
  const b = wide.then(v => { out += 'b' + v; });
  const c = source.then(() => { out += 'c'; });
  const d = (async () => { await wide; out += 'd'; })();
  const e = (async () => { await source; out += 'e'; })();
  const f = new Promise<number | undefined>(resolve => resolve(wide)).then(() => { out += 'f'; });
  const g = new Promise<number>(resolve => resolve(source)).then(() => { out += 'g'; });
  Promise.resolve().then(() => { out += '1'; }).then(() => { out += '2'; })
    .then(() => { out += '3'; }).then(() => { out += '4'; });
  await Promise.all([a, b, c, d, e, f, g]);
  const again: Promise<number | undefined> = source;
  return out + ' ' + (wide === again) + ' ' + (Promise.resolve(wide) === again);
}
export async function rejected(): Promise<string> {
  const source: Promise<number> = Promise.reject(new Error('nope'));
  const wide: Promise<number | string> = source;
  try { await wide; } catch (e) { return String(e); }
  return 'no';
}
class Base { name(): string { return 'base'; } }
class Child extends Base { override name(): string { return 'child'; } }
async function child(): Promise<Child> { return new Child(); }
export async function classes(): Promise<string> {
  const p: Promise<Base> = child();
  const list: Promise<Base>[] = [p, child(), Promise.resolve(new Base())];
  return (await Promise.all(list)).map(b => b.name()).join() + (await p).name();
}
export async function combinators(): Promise<string> {
  const slow: Promise<number | null> = new Promise<number>(r => setTimeout(() => r(1), 5));
  const fast: Promise<number | null> = load();
  const first = await Promise.race([slow, fast]);
  const settled = await Promise.allSettled([slow]);
  return String(first) + settled.map(s => s.status === 'fulfilled' ? String(s.value) : 'x').join();
}
`, ['mixed', 'optional', 'order', 'rejected', 'classes', 'combinators']);
});

test('a new record or array stands in a promise of a wider type', async t => {
  await compareAwaited(t, `
interface User { name: string }
async function fetchUser(): Promise<User> { await Promise.resolve(); return { name: 'a' }; }
async function fetchList(): Promise<string[]> { return ['x', 'y']; }
class Repo { async find(id: number): Promise<{ id: number; tag: string }> { return { id, tag: 't' + id }; } }
export async function same(): Promise<string> {
  const wide: Promise<unknown> = fetchUser();
  const a = await wide;
  const b = await wide;
  let c: unknown = 0;
  await wide.then(v => { c = v; });
  return String(a === b) + String(a === c) + JSON.stringify(a);
}
export async function methods(): Promise<string> {
  const repo = new Repo();
  const tasks: Promise<unknown>[] = [repo.find(1), repo.find(2), (async () => ({ z: true }))()];
  return JSON.stringify(await Promise.all(tasks));
}
export async function bound(): Promise<string> {
  const source = fetchUser();
  const wide: Promise<unknown> = source;
  return JSON.stringify(await wide);
}
export async function reactions(): Promise<string> {
  let out = '';
  const tasks: Promise<unknown>[] = [fetchUser(), fetchList()];
  tasks[0]!.then(() => { out += '0'; });
  tasks[1]!.then(() => { out += '1'; });
  await Promise.resolve().then(() => { out += 'a'; }).then(() => { out += 'b'; }).then(() => { out += 'c'; }).then(() => { out += 'd'; });
  const all = await Promise.all(tasks);
  return out + JSON.stringify(all);
}
async function collect(n: number): Promise<number[]> {
  const items: number[] = [];
  for (let i = 0; i < n; i++) items.push(i);
  return items;
}
export async function gathered(): Promise<string> {
  const wide: Promise<unknown> = collect(3);
  return JSON.stringify(await wide) + String((await wide) === (await wide));
}
`, ['same', 'methods', 'bound', 'reactions', 'gathered']);
  await compareAwaited(t, `
interface User { name: string }
async function fetchUser(): Promise<User> { return { name: 'a' }; }
export async function either(): Promise<string> {
  const p: Promise<User | string> = fetchUser();
  const u = await p;
  return typeof u === 'string' ? u : u.name;
}
`, ['either']);
});

test('a promise view that would lose the value fails', async t => {
  await rejects(t, [
    ['a record the async function keeps, as a promise of anything', `
interface Item { id: number }
class Store { item: Item = { id: 1 }; async load(): Promise<Item> { return this.item; } }
export async function run(): Promise<string> {
  const wide: Promise<unknown> = new Store().load();
  await wide;
  return '';
}`, /used where a promise of a wider type is expected/u],
    ['a promise held elsewhere, as a promise of anything', `
async function load(): Promise<{ id: number }> { return { id: 1 }; }
export async function run(): Promise<string> {
  const source = load();
  const wide: Promise<unknown> = source;
  await wide;
  return String((await source).id);
}`, /used where a promise of a wider type is expected/u],
  ]);
});

test('a resolved promise in a list of steps is a promise of unknown', async t => {
  await compareAwaited(t, `
export async function steps(): Promise<string> {
  const list: [string, () => Promise<unknown>][] = [['b', () => Promise.resolve('x')]];
  let out = '';
  for (const [name, step] of list) out += name + String(await step());
  return out + list.length;
}
`, ['steps']);
});
