interface Item { id: number; tags: string[]; w?: number }
const load = (s: string): Item[] => JSON.parse(s) as Item[];
const all = '[{"id":10,"tags":["b","a","B"]},{"id":2,"tags":["x10","x9"],"w":3},{"id":33,"tags":[],"w":1}]';
export function a(): string { const l = load(all); const same = l.sort((a, b) => a.id - b.id); return l.map(i => i.id).join() + (same === l) + JSON.stringify(l.map(i => i.tags.sort())); }
export function b(): string { const l = load(all); const t = l.slice().sort((x, y) => (y.w ?? 0) - (x.w ?? 0)); return JSON.stringify(t) + (t === l) + l[0]!.id; }
export function c(): string { const u = JSON.parse('[3,10,null,"b",true,2]') as unknown[]; u.push(undefined, 'a'); u.sort(); return JSON.stringify(u) + u.length; }
export function d(): string { const u: unknown[] = [3, , 1, undefined, 2]; u.sort((x, y) => (x as number) - (y as number)); return JSON.stringify(Object.keys(u)) + JSON.stringify(u) + u.length; }
export function e(): string { let s = ''; for (const [i, { id, tags }] of load(all).entries()) s += i + ':' + id + tags.length + ' '; for (const [i, x] of load(all).entries()) { if (i === 1) continue; s += x.id; } return s; }
export function f(): string { try { load(all).sort(() => { throw new Error('cmp'); }); return 'no'; } catch (err) { return String(err); } }
