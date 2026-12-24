function first<T>(v: T[], d: T): T { const x = v[0]; return x === undefined ? d : x; }
function twice<T>(v: T, f: (t: T) => string): string { return f(v) + f(v); }
class Cell<T> { private v: T; constructor(v: T) { this.v = v; } get(): T { return this.v; } set(v: T): void { this.v = v; } is(w: T): boolean { return this.v === w; } or(d: T): T { return this.v ?? d; } empty(): boolean { return this.v == null; } nul(): boolean { return this.v === null; } }
export function a(): string { const l: (number | null)[] = [null, 2]; return String(first(l, 4)) + String(first<number | null>([], null)); }
export function b(): string { return twice<string | null>(null, x => String(x)) + twice('q', x => x + 1); }
export function c(): string { const x = new Cell<string | null>(null); const s = String(x.get()) + x.empty() + x.nul() + x.is(null) + x.or('d'); x.set('k'); return s + x.get() + x.nul() + x.is('k'); }
export function d(): string { const x = new Cell<{ a: number } | null>(null); const s = JSON.stringify(x.get()) + x.nul(); x.set({ a: 1 }); return s + JSON.stringify(x.get()); }
