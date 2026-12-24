interface Handler<E> { on(e: E): string; seen: E[] }
type Ev = { type: 'a'; n: number } | { type: 'b'; s: string };
const hu: Handler<unknown>[] = [];
export function a(): string { const x: Handler<Ev> = { seen: [], on(e) { return e.type === 'a' ? String(e.n + 1) : e.s; } }; const y: Handler<number> = { seen: [1], on: n => (n * 2).toFixed(1) }; hu.push(x, y);
  x.seen.push({ type: 'a', n: 1 }); let s = x.on({ type: 'a', n: 1 }) + x.on({ type: 'b', s: 'z' }) + y.on(4); for (const e of x.seen) s += e.type === 'a' ? e.n + 1 : e.s; y.seen.push(8); return s + hu.length + JSON.stringify(hu.map(h => h.seen)) + y.seen[0]! * 2 + y.seen.reduce((p, q) => p + q, 0); }
