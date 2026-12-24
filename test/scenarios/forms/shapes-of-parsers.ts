interface V<T> { parse(x: unknown): T }
type Shape = Record<string, V<unknown>>;
type Inf<S> = S extends V<infer T> ? T : never;
const str = (): V<string> => ({ parse(x) { return 's' + String(x); } });
const num = (): V<number> => ({ parse(x) { return Number(x); } });
const arr = <T>(v: V<T>): V<T[]> => ({ parse(x) { if (!Array.isArray(x)) throw new TypeError('not an array'); return x.map(i => v.parse(i)); } });
function all<S extends Shape>(shape: S): V<{ [K in keyof S]: Inf<S[K]> }> { return { parse(x) { const out: Record<string, unknown> = {}; for (const [k, v] of Object.entries(shape)) out[k] = v.parse((x as Record<string, unknown>)[k]); return out as { [K in keyof S]: Inf<S[K]> }; } }; }
export function a(): string { const p = all({ a: str(), b: num(), c: arr(str()) }); const r = p.parse({ a: 1, b: '4', c: [1, 'x'] }); return r.c.join('/') + r.a + (r.b + 1) + JSON.stringify(r); }
