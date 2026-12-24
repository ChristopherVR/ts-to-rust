function rest(...args: unknown[]): string { args.push('end'); return args.length + args.map(a => typeof a).join() + JSON.stringify(args); }
function pre(p: string, ...args: unknown[]): string { return p + args.length + String(args[0]); }
export function a(): string { const xs = [1, 2]; const o = { k: 1 }; const more: unknown[] = [true, null]; return rest(1, 'a', { q: [1] }) + rest() + rest(...more, xs.length) + pre('p') + pre('q', o.k, more) + more.length; }
export function b(): string { return rest(...[1, 'x']) + pre('z', undefined); }
