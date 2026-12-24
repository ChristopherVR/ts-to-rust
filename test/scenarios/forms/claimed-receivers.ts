class Dog { constructor(public name: string) {} bark(): string { return this.name + '!'; } }
export function a(): string { const m = new Map<string, unknown>(); const d = new Dog('r'); m.set('d', d); return (m.get('d') as Dog).bark(); }
export function b(): string { const m = new Map<string, unknown>(); const d = new Dog('r'); m.set('d', d); const e = m.get('d') as Dog; return e.bark(); }
