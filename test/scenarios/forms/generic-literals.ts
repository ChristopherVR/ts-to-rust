type R<T> = { ok: true; value: T } | { ok: false; error: string };
function wrap<T>(v: T): R<T | undefined> { const r: R<T | undefined> = { ok: true, value: v }; return r; }
class Box<T> { constructor(readonly v: T) {} json(): string { const o = { v: this.v, n: 1 }; return JSON.stringify(o) + JSON.stringify([o]); }
 opt(): R<T | undefined> { return { ok: true, value: this.v }; } }
export function a(): string { const x = wrap(3), y = wrap('s'); return JSON.stringify(x) + JSON.stringify(y) + (y.ok ? y.value?.toUpperCase() : '') + (x.ok ? x.value?.toFixed(2) : ''); }
export function b(): string { return new Box(1).json() + new Box('s').json() + JSON.stringify(new Box(true).opt()) + JSON.stringify(new Box('u').opt()); }
