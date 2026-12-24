class Token<T> { constructor(readonly name: string) {} declare readonly _t?: T; }
class Registry {
  private m = new Map<Token<unknown>, unknown>();
  set<T>(t: Token<T>, v: T): void { this.m.set(t, v); }
  get<T>(t: Token<T>): T { if (!this.m.has(t)) throw new Error('none ' + t.name); return this.m.get(t) as T; }
}
interface User { name: string; age: number; tags: string[] }
const U = new Token<User>('user'), N = new Token<number>('n'), S = new Token<string>('s'), F = new Token<(x: number) => string>('f'), L = new Token<number[]>('l'), O = new Token<string | undefined>('o'), P = new Token<User | null>('p');
export function users(): string { const r = new Registry(); const u: User = { name: 'a', age: 1, tags: ['x'] }; r.set(U, u); const v = r.get(U); v.age++; u.name = 'b'; return [v === u, u.age, v.name, r.get(U).tags.join(), JSON.stringify(r.get(U))].join(); }
export function prims(): string { const r = new Registry(); r.set(N, 2); r.set(S, 'q'); return r.get(N) + 1 + r.get(S).toUpperCase(); }
export function funs(): string { const r = new Registry(); let n = 0; const f = (x: number): string => 'f' + x + n; r.set(F, f); n = 5; return r.get(F)(3); }
export function opt(): string { const r = new Registry(); const no = (): string | undefined => undefined; const nu = (): User | null => null; r.set(O, no()); r.set(P, nu()); return (r.get(P)?.name ?? 'np') + (r.get(O) === undefined) + (r.get(P) === null); }
export function same(): string { const r = new Registry(); const a = new Token<number>('n'), b = new Token<number>('n'); r.set(a, 1); r.set(b, 2); return r.get(a) + ',' + r.get(b); }
export function missing(): string { try { return String(new Registry().get(N)); } catch (e) { return (e as Error).message; } }
