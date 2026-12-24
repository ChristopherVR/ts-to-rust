type Grid = readonly (readonly boolean[])[];
const parse = (s: string): Grid => s.trim().split('\n').map(l => [...l.trim()].map(c => c === '#'));
const step = (g: Grid): Grid => g.map((row, y) => row.map((alive, x) => { let n = 0; for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) if ((dx || dy) && g[y + dy]?.[x + dx]) n++; return alive ? n === 2 || n === 3 : n === 3; }));
const show = (g: Grid) => g.map(r => r.map(c => c ? '#' : '.').join('')).join('\n');
function* evolve(g: Grid): Generator<Grid, never> { for (;;) { yield g; g = step(g); } }
export function main(): string { const out: string[] = []; let i = 0; for (const g of evolve(parse('.....\n..#..\n..#..\n..#..\n.....'))) { out.push(show(g)); if (++i === 3) break; } return out.join('\n--\n'); }
