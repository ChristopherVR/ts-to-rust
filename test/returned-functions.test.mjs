// Functions that return functions of other functions, and keep them.
import { test } from 'node:test';
import { script } from './support/script.mjs';

test('functions are returned through calls, collections and methods', t => script(t, `
type F = (n: number) => number;
const inc: F = n => n + 1; const table = new Map<string, F>([['inc', inc], ['twice', n => n * 2]]);
function plain(): F { return inc; }
function viaPlain(): F { return plain(); }
function get(name: string): F { return table.get(name)!; }
function loop(n: number): F { return n > 0 ? loop(n - 1) : (m => m + n); }
function add(k: number): F { return n => n + k; }
function viaAdd(k: number): F { return add(k * 2); }
function call(make: () => F): F { return make(); }
class Box { constructor(private readonly f: F) {} get(): F { return this.f; } other(): F { return this.get(); } static of(k: number): F { return new Box(add(k)).other(); } }
const list = [viaPlain(), get('twice'), loop(3), viaAdd(4), call(() => add(9)), Box.of(5), call(plain)];
console.log(list.map(f => f(10)).join(), viaPlain()(1), get('inc')(5), viaAdd(1)(1), call(() => inc)(3));
`));

test('a cached function is made once and compared', t => script(t, `
const cache = new WeakMap<object, (id: string) => number | undefined>();
type G<R> = (id: string) => R | undefined;
export function cached<T, R>(c: WeakMap<object, G<R>>, styles: Record<string, T>, create: () => G<R>): G<R> {
  let r = c.get(styles);
  if (!r) { r = create(); c.set(styles, r); }
  return r;
}
const s: Record<string, { w: number }> = { a: { w: 4 } };
const f = (): G<number> => cached(cache, s, () => (id) => s[id]?.w);
console.log(f()('a'), f()('b'), f() === f());
`));
