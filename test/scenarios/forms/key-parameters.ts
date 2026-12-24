function total<T extends object>(rows: T[], key: keyof T & string): string { return rows.map(r => String(r[key])).join(); }
function pick<T, K extends keyof T & string>(o: T, k: K): T[K] { return o[k]; }
export function main(): string { return total([{ a: 1, b: 'x' }, { a: 2, b: 'y' }], 'a') + total([{ q: true }], 'q') + pick({ z: 5 }, 'z'); }
