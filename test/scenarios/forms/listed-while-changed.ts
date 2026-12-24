const table: Record<string, number> = { a: 1 }; const lists: Record<string, number[]> = { a: [1] };
type F = { run: (n: number) => string }; const fs: Record<string, F> = { a: { run: n => 'r' + n } };
function add(n: number): number { table['n' + n] = n; return n; }
export function a(): string { return Object.entries(table).map(([k, v]) => k + add(v + 1)).join() + Object.keys(table).length; }
export function b(): string { return Object.values(table).map(v => add(v * 10)).join() + Object.keys(table).map(k => { delete table[k]; return k; }).join() + Object.keys(table).length; }
export function c(): string { return Object.entries(fs).map(([k, f]) => { fs['z' + k] = { run: () => 'z' }; return f.run(1); }).join() + Object.keys(fs).length; }
type Graph<N extends string> = Record<N, Partial<Record<N, number>>>;
function count<N extends string>(g: Graph<N>, from: N): number { return Object.keys(g[from]).length; }
export function d(): string { const g: Graph<'a' | 'b'> = { a: { b: 2 }, b: {} }; return String(count(g, 'a')) + count(g, 'b'); }
