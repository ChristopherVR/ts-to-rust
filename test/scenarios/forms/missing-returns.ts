function f(m: Map<string, number>, k: string): { c: number, p: string[] } | null { const c = m.get(k); if (c === undefined) return null; const p: string[] = [k]; p.push('a'); return { c, p }; }
export function main(): string { const m = new Map([['a', 1]]); return JSON.stringify([f(m, 'a'), f(m, 'b')]); }
