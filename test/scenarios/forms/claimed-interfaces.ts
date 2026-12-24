interface Shape { area(): number; readonly name: string }
class Sq implements Shape { readonly name = 'sq'; constructor(public s: number) {} area(): number { return this.s * this.s; } }
class Ci implements Shape { readonly name = 'ci'; constructor(public r: number) {} area(): number { return this.r * 3; } }
class Other { x = 1; }
class Reg { private m = new Map<string, unknown>(); set(k: string, v: unknown): void { this.m.set(k, v); } get<T>(k: string): T { return this.m.get(k) as T; } }
export function a(): string { const r = new Reg(); const q = new Sq(2); r.set('a', q); r.set('b', new Ci(2)); q.s = 5; return ['a', 'b'].map(k => { const s = r.get<Shape>(k); return s.name + s.area(); }).join() + r.get<Sq>('a').s; }
export function o(): string { const r = new Reg(); r.set('a', new Other()); return r.get<Other>('a').x + ''; }
