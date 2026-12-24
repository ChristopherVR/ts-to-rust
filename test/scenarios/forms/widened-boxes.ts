class Box<T> { constructor(public value: T) {} get(): T { return this.value; } set(v: T): void { this.value = v; } map<U>(f: (t: T) => U): Box<U> { return new Box(f(this.value)); } }
class Dog { constructor(public name: string) {} bark(): string { return this.name + '!'; } }
function show(b: Box<unknown>): string { return String(b.value); }
function reset(b: Box<unknown>): void { b.value = 'oops'; }
export function a(): string { const b = new Box(3); return show(b) + (b.value + 1) + b.get().toFixed(1); }
export function b(): string { const d = new Dog('rex'); const b = new Box(d); const w: Box<unknown> = b; b.value.name = 'max'; return [w.value === d, b.value.bark(), b.get().bark(), b.map(x => x.name.length).value + 1, (w as Box<Dog>).value.bark()].join(); }
export function d(): string { const xs: Box<unknown>[] = [new Box(1), new Box('a'), new Box(true)]; return xs.map(show).join('|'); }
export function e(): string { return JSON.stringify([new Box(1), new Box('a')]); }
