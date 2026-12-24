function f<T>(x: T): unknown { return x; }
const a = (n: number): number | null => n > 0 ? n : null; const b = (n: number): number | undefined => n > 0 ? n : undefined;
export function m(): string { return [f(a(0)) === null, f(b(0)) === null, f(b(0)) === undefined, f(a(1)) === 1].join(); }
