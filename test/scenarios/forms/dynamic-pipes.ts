type Fn<A, B> = (a: A) => B;
function pipe(a: unknown, ...fns: Fn<any, any>[]): unknown { return fns.reduce((v, f) => f(v), a); }
function flow(...fns: Fn<any, any>[]): Fn<unknown, unknown> { return x => { let v = x; for (const f of fns) v = f(v); return v; }; }
const base = [1, 2, 3];
interface P { x: number; tag?: string }
class C { constructor(public n: number) {} inc(): C { this.n++; return this; } }
export function a(): string { return pipe([3, 1, 2], (xs: number[]) => xs.map(x => x * 2), (xs: number[]) => xs.join('-')) as string; }
export function b(): string { const c = new C(1); const d = pipe(c, (q: C) => q.inc(), (q: C) => q.inc()) as C; return String(d === c) + c.n; }
export function c(): string { return String(flow((n: number) => n + 1, (n: number) => n * 2)(3)); }
export function d(): string { return pipe('x', (s: string) => ({ s, n: s.length }), (o: { s: string; n: number }) => o.s + o.n) as string; }
export function e(): string { return pipe(2, (n: number): [number, string] => [n, 'q'], ([n, s]: [number, string]) => s.repeat(n)) as string; }
export function g(): string { return pipe(null, (v: string | null) => v === null ? 'null' : v, (s: string) => s + '!') as string; }
export function h(): string { return String(pipe(3, (n: number) => { if (n > 2) throw new Error('big'); return n; })); }
