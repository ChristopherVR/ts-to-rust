class Ok<T> { readonly tag = 'ok' as const; constructor(readonly value: T) {} map<U>(f: (t: T) => U): Result<U, never> { return new Ok(f(this.value)); } andThen<U, F>(f: (t: T) => Result<U, F>): Result<U, F> { return f(this.value); } unwrapOr(_: T): T { return this.value; } }
class Err<E> { readonly tag = 'err' as const; constructor(readonly error: E) {} map(_f: (t: never) => unknown): Result<never, E> { return this; } andThen(_f: (t: never) => unknown): Result<never, E> { return this; } unwrapOr<U>(d: U): U { return d; } }
type Result<T, E> = Ok<T> | Err<E>;
const ok = <T>(v: T): Result<T, never> => new Ok(v); const err = <E>(e: E): Result<never, E> => new Err(e);
function parseNum(s: string): Result<number, string> { const n = Number(s); return s.trim() && !Number.isNaN(n) ? ok(n) : err(`bad number "${s}"`); }
function safeDiv(a: number, b: number): Result<number, string> { return b === 0 ? err('div by zero') : ok(a / b); }
function calc(a: string, b: string): Result<number, string> { const x = parseNum(a); if (x.tag === 'err') return x; const y = parseNum(b); if (y.tag === 'err') return y; return safeDiv(x.value, y.value); }
export function main(): string { return [calc('6', '3'), calc('6', '0'), calc('q', '1'), calc('1', '')].map(r => r.tag === 'ok' ? `ok ${r.value}` : `err ${r.error}`).join('\n'); }
