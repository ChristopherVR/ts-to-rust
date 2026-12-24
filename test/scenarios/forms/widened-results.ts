class Ok<T> { readonly tag = 'ok' as const; constructor(readonly value: T) {} map<U>(f: (t: T) => U): Result<U, never> { return new Ok(f(this.value)); } andThen<U, F>(f: (t: T) => Result<U, F>): Result<U, F> { return f(this.value); } unwrapOr(_: T): T { return this.value; } }
class Err<E> { readonly tag = 'err' as const; constructor(readonly error: E) {} map(_f: (t: never) => unknown): Result<never, E> { return this; } andThen(_f: (t: never) => unknown): Result<never, E> { return this; } unwrapOr<U>(d: U): U { return d; } }
type Result<T, E> = Ok<T> | Err<E>;
const ok = <T>(v: T): Result<T, never> => new Ok(v); const err = <E>(e: E): Result<never, E> => new Err(e);
function parse(s: string): Result<number, string> { return isNaN(Number(s)) ? err('bad ' + s) : ok(Number(s)); }
export function widen(): string { const a: Ok<number> = new Ok(1); const b = ((x: Result<number | string, string>) => x)(a); return b.tag === 'ok' ? 'v' + b.value : b.error; }
export function widen2(): string { const a: Ok<number> = new Ok(1); const b = ((x: Result<number | string, string>) => x)(a); return b.map(x => 'm' + x).tag; }
export function widen3(): string { const a: Ok<number> = new Ok(1); const b = ((x: Result<number | string, string>) => x)(a); return b instanceof Ok ? 'v' + b.value : 'e' + b.error; }
