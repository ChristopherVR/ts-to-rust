class Reg { private m = new Map<string, unknown>(); set(k: string, v: unknown): void { this.m.set(k, v); } get<T>(k: string): T { return this.m.get(k) as T; } }
class Animal { constructor(public name: string) {} }
class Dog extends Animal { bark(): string { return this.name + "!"; } }
class Cat extends Animal { meow(): string { return this.name + "?"; } }
export function a(): string { const r = new Reg(); const d = new Dog('d'), c = new Cat('c'); r.set('d', d); r.set('c', c); r.set('f', () => new Dog('z')); const f = r.get<() => Dog>('f'); return r.get<Dog>('d').bark() + r.get<Cat>('c').meow() + r.get<Animal>('c').name + (r.get<Dog>('d') === d) + f().bark(); }
