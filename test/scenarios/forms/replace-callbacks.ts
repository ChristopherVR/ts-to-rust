function f1(s: string): string { return s.replace(/(a)(b)?/g, (_, a: string, b: string) => b ? a + b.toUpperCase() : `${a}-`); }
function f2(s: string): string { return s.replace(/(\w)(\d)?/g, (m, w, d) => { if (!d) return '[' + w + ']'; return w.toUpperCase() + d; }); }
function f3(s: string): string { return s.replace(/\d+/g, n => String(Number(n) * 2)).replace(/(x)(y)?/g, (_m, x, y = 'none') => x + y); }
function f4(s: string): string { return s.replace(/(x)|(z)/g, (_m: string, x: string, z: string) => `${x}/${z ?? 'nil'}`); }
function f5(s: string): string { return s.replace(/(k)(\d)?/, (_m, k: string, d: string) => String(d) + (d === undefined) + typeof d); }
export function main(): string { return [f1('ababa'), f2('a1b c3'), f3('10 x xy'), f4('xz'), f5('k'), f5('k1')].join('|'); }
