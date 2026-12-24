// A type that holds sets, maps and lists of itself, and sets of those.
type Item = { v: number; kids: Map<string, Item>; groups: Set<Set<Item>>; lists: Set<Item>[]; by: Map<Item, Set<Item>> };
let last: Item | null = null;
const item = (v: number): Item => ({ v, kids: new Map(), groups: new Set(), lists: [], by: new Map() });

export function graph(): string {
  const a = item(1), b = item(2);
  a.kids.set('b', b);
  const both = new Set([a, b]);
  a.groups.add(both); a.groups.add(both); b.groups.add(both); b.lists.push(both); a.by.set(b, both);
  const out: string[] = [`${a.groups.size}`];
  // Changed while it is walked: what leaves and comes back is visited again.
  for (const x of both) { out.push(`${x.v}`); if (x.v < 6) { both.delete(x); x.v += 3; both.add(x); } }
  for (const group of b.groups) { group.delete(b); last = b; }
  return out.concat(`${b.lists[0]!.size}`, `${a.by.get(b) === both}`, `${last === b}`, `${both.has(a)}`).join();
}
