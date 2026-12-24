type Pair<A, B> = { first: A; second: B; swap(): Pair<B, A> };
const pair = <A, B>(first: A, second: B): Pair<A, B> => ({ first, second, swap() { return pair(second, first); } });
const ps: Pair<unknown, unknown>[] = [pair(1, 'a'), pair('b', true)];
export function a(): string { const p = pair(1, "x"); ps.push(p); const q = p.swap(); let s = q.first + (q.second + 1); for (const r of ps) s += String(r.first) + String(r.swap().first); return s; }
