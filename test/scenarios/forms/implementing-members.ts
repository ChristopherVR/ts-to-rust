interface Shape { readonly name: string; readonly tags: string[]; area(): number; scale?: number }
class Sq implements Shape { constructor(private s: number) {} get name() { return 'sq' + this.s; } tags = ['q']; area() { return this.s * this.s; } grow() { this.s++; } }
class Ci implements Shape { readonly name = 'circle'; tags: string[] = []; scale = 2; constructor(public r: number) {} area() { return Math.round(3 * this.r ** 2); } }
const mk = (n: string): Shape => ({ name: n, tags: [n], area: () => n.length });
export function main(): string { const q = new Sq(2); const all: Shape[] = [q, new Ci(3), mk('abc')]; q.grow(); q.tags.push('z'); return all.map(s => `${s.name}:${s.area()}:${s.tags.join('/')}:${s.scale ?? '-'}`).join(' ') + all.filter(s => s.name.startsWith('s')).length; }
