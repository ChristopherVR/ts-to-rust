const fns: Record<string, (...args: (number | string)[]) => string> = { up: s => String(s).toUpperCase(), two: (a, b = 9) => `${a}/${b}`, more: (a, ...rest) => a + ':' + rest.join('+'), all: (...xs) => xs.join(), none: () => 'n' };
type Log = (level: string, ...args: string[]) => void;
export function main(): string { const out: string[] = []; const log: Log = (l, first) => { out.push(l + String(first)); }; log("x", "1", "2"); return fns['up']!('abc') + fns['two']!(1) + fns['two']!(1, 2) + fns['more']!(1, 'a', 3) + fns['all']!(1, 2) + fns['none']!(4) + out.join(); }
