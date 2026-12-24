class CycleError extends Error { constructor(readonly cycle: readonly string[]) { super(`cycle: ${cycle.join(' -> ')}`); } }
class DepGraph { private edges = new Map<string, Set<string>>();
  add(node: string, ...deps: string[]): this { const s = this.edges.get(node) ?? new Set<string>(); for (const d of deps) { s.add(d); if (!this.edges.has(d)) this.edges.set(d, new Set()); } this.edges.set(node, s); return this; }
  order(): string[] { const out: string[] = []; const state = new Map<string, 'visiting' | 'done'>(); const stack: string[] = [];
    const visit = (n: string): void => { const st = state.get(n); if (st === 'done') return; if (st === 'visiting') throw new CycleError([...stack.slice(stack.indexOf(n)), n]); state.set(n, 'visiting'); stack.push(n); for (const d of this.edges.get(n) ?? []) visit(d); stack.pop(); state.set(n, 'done'); out.push(n); };
    for (const n of this.edges.keys()) visit(n); return out; }
  levels(): string[][] { const depth = new Map<string, number>(); for (const n of this.order()) depth.set(n, Math.max(-1, ...[...this.edges.get(n)!].map(d => depth.get(d)!)) + 1); const out: string[][] = []; for (const [n, d] of depth) (out[d] ??= []).push(n); return out; } }
export function main(): string { const g = new DepGraph().add('app', 'ui', 'api').add('ui', 'core').add('api', 'core', 'db').add('db'); const r = [g.order().join(), JSON.stringify(g.levels())]; try { g.add('core', 'app').order(); } catch (e) { if (e instanceof CycleError) r.push(e.message, String(e.cycle.length)); } return r.join('\n'); }
