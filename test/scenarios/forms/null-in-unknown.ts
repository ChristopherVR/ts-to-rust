function f<T>(x: T): unknown { return x; }
function g(x: unknown): unknown { return x; }
export function m(): string { return JSON.stringify(f([null, 1])); }
export function m2(): string { const v = f([null, 1]) as (number | null)[]; return String(v[0] === null); }
export function n(): string { const u: (number | null)[] = [null, 2]; const v = g(u) as (number | null | undefined)[]; return String(v[0] === undefined) + String(v[0] === null); }
const k = (n: number): number | null => n > 0 ? n : null;
export function p(): string { return String(g(k(0)) === null) + String(g(k(0)) === undefined) + String(g(k(3)) === 3); }
