// Records other values hold, serialized through an `unknown` field.
interface Item { id: number; tags: string[]; by: Record<string, { n: number }> }
interface Reply { status: number; body: unknown }
const FIRST: Item = { id: 0, tags: ['m'], by: {} };

function reply(body: unknown): Reply { return { status: 200, body }; }

export function replies(): string {
  const items = new Map([['a', { id: 1, tags: ['x', 'y'], by: { k: { n: 1 } } } as Item]]);
  const out: string[] = [];
  const item = items.get('a');
  if (item) {
    const one: Reply = { status: 200, body: item };
    out.push(JSON.stringify(one), item.tags.join());
  }
  const all: Reply = { status: 200, body: [...items.values()] };
  const kept = { status: 200, body: FIRST as unknown };
  out.push(JSON.stringify(all), JSON.stringify(kept), JSON.stringify(reply(items.get('b'))));
  return out.join('\n');
}
