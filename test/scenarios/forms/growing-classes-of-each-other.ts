class A<T> { constructor(readonly v: T) {} b(): B<T[]> { return new B<T[]>([this.v]); } }
class B<T> { constructor(readonly w: T) {} a(): A<T | undefined> { return new A<T | undefined>(this.w); } static of<U>(u: U): B<U> { return new B(u); } }
export function a(): string { const x = new A('q').b().a(); return JSON.stringify(x.v) + JSON.stringify(B.of(3).a().b().w); }
