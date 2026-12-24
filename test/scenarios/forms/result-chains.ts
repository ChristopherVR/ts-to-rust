class Ok<T> { readonly tag = 'ok' as const; constructor(readonly value: T) {} map<U>(f: (t: T) => U): Result<U, never> { return new Ok(f(this.value)); } andThen<U, F>(f: (t: T) => Result<U, F>): Result<U, F> { return f(this.value); } unwrapOr(_: T): T { return this.value; } }
class Err<E> { readonly tag = 'err' as const; constructor(readonly error: E) {} map(_f: (t: never) => unknown): Result<never, E> { return this; } andThen(_f: (t: never) => unknown): Result<never, E> { return this; } unwrapOr<U>(d: U): U { return d; } }
type Result<T, E> = Ok<T> | Err<E>;
const ok = <T>(v: T): Result<T, never> => new Ok(v); const err = <E>(e: E): Result<never, E> => new Err(e);
function parse(s: string): Result<number, string> { return isNaN(Number(s)) ? err('bad ' + s) : ok(Number(s)); }
export function m(): string { const f = (s: string): string => { const r = parse(s).andThen(n => n > 2 ? ok('big' + n) : err('small')); return r.tag === 'ok' ? r.value : r.error; }; return f('1') + f('5') + f('q'); }
