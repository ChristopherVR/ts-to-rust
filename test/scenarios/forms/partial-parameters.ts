function matches<T extends object>(e: T, f: Partial<T>): boolean { return (Object.keys(f) as (keyof T)[]).every(k => e[k] === f[k]); }
interface U { id: string; age: number; mail?: string }
export function main(): string { const u: U = { id: 'a', age: 3 }; return [matches(u, { age: 3 }), matches(u, { id: 'b' }), matches(u, {}), matches<U>(u, { mail: 'x', id: 'a' })].join(); }
