type Result<T, E> = Ok<T, E> | Err<T, E>;
class Ok<T, E> { constructor(readonly value: T) {} map<U>(f: (t: T) => U): Result<U, E> { return new Ok(f(this.value)); } unwrapOr(_d: T): T { return this.value; } }
class Err<T, E> { constructor(readonly error: E) {} map<U>(_f: (t: T) => U): Result<U, E> { return this as unknown as Err<U, E>; } unwrapOr(d: T): T { return d; } }
function parse(s: string): Result<number, string> { return isNaN(Number(s)) ? new Err('bad ' + s) : new Ok(Number(s)); }
export function m(): string { return ['1', 'x'].map(s => parse(s).map(n => 'n' + n).unwrapOr('none')).join(); }
