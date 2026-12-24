class Box<T> { constructor(public v: T) {} get(): T { return this.v; } }
class NumBox extends Box<number> { twice(): number { return this.v * 2; } }
function show(b: Box<unknown>): string { return typeof b.get() + String(b.v); }
export function a(): string { const n = new NumBox(4); return show(n) + n.twice() + show(new Box('s')) + (n.get() + 1); }
