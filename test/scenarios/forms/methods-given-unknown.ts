interface V { parse(x: unknown): unknown }
type Shape = Record<string, V>;
const id = (n: string): V => ({ parse(x) { return n + String(x); } });
function all<S extends Shape>(shape: S): string { let s = ''; for (const [k, v] of Object.entries(shape)) s += k + String(v.parse(k)); return s; }
export function a(): string { return all({ a: id('p'), b: id('q') }); }
