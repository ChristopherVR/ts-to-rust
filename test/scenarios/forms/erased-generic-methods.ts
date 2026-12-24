interface Codec<A> { enc(a: A): string; dec(s: string): A }
type Any = Codec<any>;
const nums: Codec<number> = { enc: a => a.toFixed(1), dec: s => Number(s) };
const strs: Codec<string> = { enc(a) { return a.trim(); }, dec(s) { return s + '.'; } };
const listOf = <A>(c: Codec<A>): Codec<A[]> => ({ enc: xs => xs.map(x => c.enc(x)).join('|'), dec: s => s.split('|').map(p => c.dec(p)) });
const table: Record<string, Any> = { nums, strs, l: listOf(nums) };
export function a(): string { return Object.entries(table).map(([k, c]) => k + c.enc(c.dec('1'))).join(';'); }
export function b(): string { const l = listOf(listOf(strs)); table['ll'] = l; const v = l.dec('a'); return JSON.stringify(v) + v[0]!.length + v[0]!.join() + l.enc([[' x ']]); }
export function c(): string { const xs = listOf(nums).dec('3|1|2'); xs.sort((p, q) => p - q); let t = 0; for (const x of xs) t += x; return xs.join() + t + xs.reduce((p, q) => p * q, 1) + xs.indexOf(2) + xs.includes(3) + xs.filter(x => x > 1).length; }
