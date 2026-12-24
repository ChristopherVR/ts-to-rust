interface C { a: Map<string, number>; b: Set<string> }
class St { s: C = { a: new Map([['x', 1]]), b: new Set(['y', 'x']) }; has(k: keyof C, v: string): boolean { return this.s[k].has(v); } }
export function main(): string { const s = new St(); let out = ''; for (const k of Object.keys(s.s) as (keyof C)[]) out += k + s.has(k, 'x'); return out + s.has('b', 'y'); }
interface Fields { a: number; b: number; n?: string; m?: string }
function wr(r: Fields, k: 'a' | 'b', v: number): void { r[k] = v; }
function up(r: Fields, k: 'a' | 'b'): void { r[k] += 2; }
function one(r: Fields, k: 'a'): void { r[k] = 9; }
function opt(r: Fields, k: 'n' | 'm'): string { return r[k] ?? '-'; }
function txt(s: string): string { return s; }
export function ok(): string { const r: Fields = { a: 1, b: 2, m: 'q' }; const q = r; wr(r, txt('a') as 'a', 5); up(q, txt('b') as 'b'); one(r, txt('a') as 'a'); return JSON.stringify(q) + opt(r, txt('n') as 'n') + opt(r, 'm'); }
