type Graph<N extends string> = Record<N, Partial<Record<N, number>>>;
class PriorityQueue<T> { private heap: { p: number; v: T }[] = []; get size() { return this.heap.length; }
  push(v: T, p: number) { this.heap.push({ p, v }); let i = this.heap.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (this.heap[j]!.p <= this.heap[i]!.p) break; [this.heap[i], this.heap[j]] = [this.heap[j]!, this.heap[i]!]; i = j; } }
  pop(): T | undefined { const top = this.heap[0]; const last = this.heap.pop(); if (!top || !last) return undefined; if (this.heap.length) { this.heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < this.heap.length && this.heap[l]!.p < this.heap[m]!.p) m = l; if (r < this.heap.length && this.heap[r]!.p < this.heap[m]!.p) m = r; if (m === i) break; [this.heap[i], this.heap[m]] = [this.heap[m]!, this.heap[i]!]; i = m; } } return top.v; } }
function dijkstra<N extends string>(g: Graph<N>, from: N, to: N): { cost: number; path: N[] } | null {
  const dist = new Map<N, number>([[from, 0]]); const prev = new Map<N, N>(); const q = new PriorityQueue<N>(); q.push(from, 0);
  while (q.size) { const u = q.pop()!; if (u === to) break; for (const [v, w] of Object.entries(g[u]) as [N, number][]) { const d = dist.get(u)! + w; if (d < (dist.get(v) ?? Infinity)) { dist.set(v, d); prev.set(v, u); q.push(v, d); } } }
  const cost = dist.get(to); if (cost === undefined) return null; const path: N[] = [to]; let c: N | undefined = to; while ((c = prev.get(c))) path.unshift(c); return { cost, path };
}
type City = 'A' | 'B' | 'C' | 'D' | 'E';
export function main(): string { const g: Graph<City> = { A: { B: 4, C: 1 }, B: { D: 1 }, C: { B: 2, D: 5 }, D: {}, E: { A: 1 } }; return [dijkstra(g, 'A', 'D'), dijkstra(g, 'D', 'A'), dijkstra(g, 'E', 'B')].map(r => r ? `${r.path.join('>')} ${r.cost}` : 'none').join('\n'); }
