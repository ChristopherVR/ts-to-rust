interface C { a: { n: number }; b: string }
class Base { protected s: { [K in keyof C]: Map<number, C[K]> } = { a: new Map(), b: new Map() }; get<K extends keyof C>(k: K, i: number): C[K] | undefined { return this.s[k].get(i); } set<K extends keyof C>(k: K, i: number, v: C[K]): void { this.s[k].set(i, v); } }
class More extends Base { twice(i: number): string { this.set('b', i, 'q'); return `${this.get('b', i)}${this.get('b', i)}`; } }
export function main(): string { const l = new More(); const b: Base = l; b.set('a', 1, { n: 2 }); return JSON.stringify(b.get('a', 1)) + String(b.get('b', 1)) + l.twice(1) + String(b.get('b', 1)) + (b instanceof More); }
