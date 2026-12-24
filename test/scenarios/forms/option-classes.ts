type Option<T> = Some<T> | None<T>;
class Some<T> { readonly some = true as const; constructor(readonly value: T) {} map<U>(f: (t: T) => U): Option<U> { return new Some(f(this.value)); } or(_: T): T { return this.value; } }
class None<T> { readonly some = false as const; map<U>(_f: (t: T) => U): Option<U> { return new None<U>(); } or(d: T): T { return d; } }
const none = new None<never>();
function find(xs: number[], n: number): Option<number> { const i = xs.indexOf(n); return i < 0 ? none : new Some(i); }
export function a(): string { return [find([4, 5], 5).map(i => 'at' + i).or('none'), find([1], 7).map(i => 'at' + i).or('none'), find([1], 7).or(-1)].join(); }
