export function main(): string { const e = { id: 1, amount: 10n, items: [{ n: 5n }] }; return JSON.stringify(e, (_k, v) => typeof v === 'bigint' ? `${v}n` : v) + JSON.stringify([1n], (k, v) => (typeof v === 'bigint' ? Number(v) : v)); }
const rep = (_k: string, v: unknown): unknown => { if (typeof v === 'bigint') return 'big:' + v.toString() + '\u2028n'; return v; };
interface Row { id: bigint; tags?: string[]; next: Row | null; when: Date }
export function two(): string { const r: Row = { id: 2n ** 70n, next: { id: -1n, tags: ['a'], next: null, when: new Date(0) }, when: new Date(NaN) }; return JSON.stringify(r, rep, 2) + JSON.stringify([r], (k, v) => typeof v === 'bigint' ? String(v) : v) + JSON.stringify(r, (k, v) => typeof v === 'bigint' ? Number(v) : v); }
