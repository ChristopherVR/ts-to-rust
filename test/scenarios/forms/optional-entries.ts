type G = { A?: number; B?: number };
export function main(): string { const g: Record<'x' | 'y', G> = { x: { B: 4 }, y: {} }; let k: 'x' | 'y' = 'x'; let t = 0; for (const [v, w] of Object.entries(g[k]) as [string, number][]) t += w + v.length; for (const [v, w] of Object.entries(g.x)) t += w! + v.length; return String(t); }
