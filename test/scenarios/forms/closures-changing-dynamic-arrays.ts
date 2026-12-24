type C = { kind: 'a'; value: unknown } | { kind: 'b' | 'c'; items: C[] };
class Q { l: C[] = []; add(value: number | number[]): this { this.l.push({ kind: 'a', value }); return this; }
 sql(): string { const p: unknown[] = []; const go = (c: C): string => { if (c.kind === 'a') { if (Array.isArray(c.value)) { p.push(...c.value); return `(${c.value.map(() => '?').join(', ')})`; } p.push(c.value); return `?`; } return `-`; }; return this.l.map(go).join() + JSON.stringify(p); } }
export function main(): string { return new Q().add(1).add([1, 2]).sql(); }
