export function main(): string { const g = new Map<string, Set<string>>([['a', new Set(['b', 'c'])]]); const o: string[] = [];
 for (const x of g.get('a') ?? []) o.push(x); for (const x of g.get('z') ?? []) o.push(x);
 const all = [...(g.get('a') ?? []), ...(g.get('q') ?? [])]; const n = Array.from(g.get('a') ?? []).length;
 const m = new Map<string, Map<string, number>>([['k', new Map([['p', 1]])]]); for (const [k, v] of m.get('k') ?? []) o.push(k + v); for (const [k, v] of m.get('kk') ?? []) o.push(k + v);
 const u = new Set(g.get('a') ?? []); return o.join() + all.join() + n + u.size; }
