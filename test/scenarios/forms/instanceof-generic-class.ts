class A<T> { constructor(public v: T) {} }
function is(x: unknown): string { return x instanceof A ? 'A' + String(x.v) : 'no'; }
export function f(): string { return is(new A(1)) + is(3) + is({ v: 2 }) + is(null); }
