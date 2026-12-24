abstract class Shape<T> { constructor(protected tag: T) {} abstract area(): number; label(): string { return `${this.tag}:${this.area()}`; } boxed(): Shape<T> { return new Wrapped<T>(this.tag, this); } maybe(): Shape<T | null> { return new Wrapped<T | null>(null, this); } }
class Wrapped<T> extends Shape<T> { constructor(tag: T, private inner: { area(): number }) { super(tag); } area(): number { return this.inner.area() * 2; } }
class Sq extends Shape<string> { constructor(private s: number) { super('sq'); } area(): number { return this.s ** 2; } }
class Ci extends Shape<number> { constructor(private r: number) { super(1); } area(): number { return this.r * 3; } }
export function a(): string { return [new Sq(2).boxed().boxed().label(), new Ci(2).boxed().label(), new Sq(3).maybe().label(), new Sq(3).maybe().maybe().boxed().label(), new Ci(1).maybe().label()].join(); }
