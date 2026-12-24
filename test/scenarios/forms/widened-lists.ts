class Ok<T> { readonly tag = 'ok' as const; constructor(readonly value: T) {} get(): string { return 'v' + this.value; } }
class Err<E> { readonly tag = 'err' as const; constructor(readonly error: E) {} get(): string { return 'e' + this.error; } }
type Result<T, E> = Ok<T> | Err<E>;
function show(rs: Result<number | string, string>[]): string { return rs.map(r => r.tag === 'ok' ? 'ok' + r.value : 'err' + r.error).join(); }
export function a(): string { const xs: Result<number, string>[] = [new Ok(1), new Err('x')]; return show(xs); }
