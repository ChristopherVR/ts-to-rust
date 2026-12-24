// Maps, Sets and iterators spread into an `unknown` place.
export function spreads(): string {
  const counts = new Map([['a', 1], ['b', 2]]);
  const names = new Set(['x', 'y']);
  function* made(): Generator<number> { yield 1; yield 2; }
  const reply: { body: unknown } = { body: [...counts.values(), ...names, ...counts.keys(), ...made(), ...'hi', ...[3]] };
  const list: unknown[] = [...new Set([1])];
  return JSON.stringify(reply) + String(list.length);
}
interface P { a: number }
function wrapped(p: P): string { const x: Record<string, unknown> = { p }; return JSON.stringify(x); }
export function after(): string {
  const p: P = { a: 1 };
  const x: unknown = p;
  return `${JSON.stringify(x)}${p.a}${wrapped(p)}`;
}
