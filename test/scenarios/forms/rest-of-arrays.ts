function both(f: (x: number[], y: number[]) => string): string { const p = [1, 2]; const r = f(p, [3]); return r + p.join(); }
export function b(): string { return both((...xs) => { xs[0]!.push(7); return xs.map(l => l.length).join() + JSON.stringify(xs); }); }
function held(f: (x: number[], y: number[]) => string): string { const p = [1, 2]; const r = f(p, [3]); p.push(4); return r + p.join(); }
let kept: number[][] = [];
export function c(): string { const r = held((...xs) => { kept = xs; return 'k'; }); kept[0]!.push(5); return r + JSON.stringify(kept); }
function run(f: (x: number[]) => number): number { return f([1]); }
export function a(): string { const own = [1]; return String(run((...xs) => xs.length + own.length)); }
