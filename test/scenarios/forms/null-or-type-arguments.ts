class Opt<T> { constructor(readonly v: T) {}
  orNull(): Opt<T | null> { return new Opt<T | null>(this.v); }
  show(): string { return String(this.v) + JSON.stringify([this.v]) + JSON.stringify({ v: this.v }); } }
export function a(): string { const o = new Opt<number | null>(null).orNull(); return o.show() + o.orNull().show(); }
export function b(): string { const o = new Opt<string>('q').orNull().orNull(); return o.show(); }
