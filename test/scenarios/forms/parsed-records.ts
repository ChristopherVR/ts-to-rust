interface Item { id: number; tags: string[]; pos: { x: number; y?: number }; note?: string }
const load = (s: string): Item[] => JSON.parse(s) as Item[];
const all = '[{"id":1,"tags":["a","b"],"pos":{"x":1,"y":2}},{"id":2,"tags":[],"pos":{"x":3},"note":"n"}]';
function show({ id, pos: { x, y = 9 }, note = 'none', ...rest }: Item): string { return `${id}:${x},${y}:${note}:${JSON.stringify(rest)}`; }
export function a(): string { return load(all).map(show).join(';') + load(all).map(({ id, tags: [t = '-'] }) => id + t).join(); }
export function b(): string { let s = ''; for (const { id, tags } of load(all)) { s += id + tags.join('+'); for (const t of tags) s += t.toUpperCase(); } return s; }
export function c(): string { const [one, two, three] = load(all); let { note } = two!; note ??= 'k'; return one!.pos.x + String(note) + String(three); }
export function d(): string { const [head, ...tail] = load(all); return head!.id + JSON.stringify(tail); }
export function e(): string { const x = JSON.parse('{}') as { inner: Item }; try { const { id } = x.inner; return String(id); } catch (err) { return String(err); } }
export function f(): string { const x = JSON.parse('{}') as { inner: Item }; try { const { inner: { id } } = x; return String(id); } catch (err) { return String(err); } }
export function g(): string { try { return show(JSON.parse('null') as Item); } catch (err) { return String(err); } }
export function h(): string { const x = JSON.parse('{}') as { list: Item[] }; try { const [q] = x.list; return String(q); } catch (err) { return String(err); } }
export function i(): string { try { return (JSON.parse('[null]') as Item[]).map(({ id }) => id).join(); } catch (err) { return String(err); } }
export function j(): string { try { for (const { id } of JSON.parse('[null]') as Item[]) return '' + id; } catch (err) { return String(err); } return ''; }
export function k(): string { const l = load(all); const s = l.find(i => i.id === 2); if (s) s.pos.x = 50; return l.filter(i => i.pos.x > 2).map(i => i.id + i.pos.x).join() + Object.is(l[1], s) + l.some(i => i.note === undefined); }
export function l(): string { const l = load(all); l.sort((a, b) => b.id - a.id); l.push({ id: 9, tags: ['z'], pos: { x: 0 } }); return l.map(i => i.id).join() + l.length + l.reduce((s, i) => s + i.pos.x, 0) + JSON.stringify(l); }
