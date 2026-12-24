type Fn = (a: any) => any;
function run(f: Fn, x: unknown): unknown { return f(x); }
interface U { id: number; tags: string[] }
export function a(): string { const u: U = { id: 1, tags: ['a'] }; const r = run((v: U) => { v.id++; return v; }, u) as U; return String(r.id) + u.id + (r === u); }
