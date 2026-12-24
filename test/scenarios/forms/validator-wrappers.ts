type Issue = { path: string[]; message: string };
type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };
abstract class Schema<T> {
  abstract check(input: unknown, path: string[]): Result<T>;
  parse(input: unknown): T {
    const r = this.check(input, []);
    if (!r.ok) throw new Error(r.issues.map(i => i.path.join('.') + ':' + i.message).join());
    return r.value;
  }
  optional(): Schema<T | undefined> { return new Opt<T>(this); }
  withDefault(d: T): Schema<T> { return new Def<T>(this, d); }
}
class Opt<T> extends Schema<T | undefined> {
  constructor(private inner: Schema<T>) { super(); }
  check(input: unknown, path: string[]): Result<T | undefined> { return input === undefined ? { ok: true, value: undefined } : this.inner.check(input, path); }
}
class Def<T> extends Schema<T> {
  constructor(private inner: Schema<T>, private d: T) { super(); }
  check(input: unknown, path: string[]): Result<T> { return input === undefined ? { ok: true, value: this.d } : this.inner.check(input, path); }
}
class Str extends Schema<string> {
  check(input: unknown, path: string[]): Result<string> { return typeof input === 'string' ? { ok: true, value: input } : { ok: false, issues: [{ path, message: 'not string' }] }; }
}
class Num extends Schema<number> {
  check(input: unknown, path: string[]): Result<number> { return typeof input === 'number' ? { ok: true, value: input } : { ok: false, issues: [{ path, message: 'not number' }] }; }
}
class Arr<T> extends Schema<T[]> {
  constructor(private item: Schema<T>) { super(); }
  check(input: unknown, path: string[]): Result<T[]> {
    if (!Array.isArray(input)) return { ok: false, issues: [{ path, message: 'not array' }] };
    const out: T[] = [];
    for (let i = 0; i < input.length; i++) { const r = this.item.check(input[i], [...path, String(i)]); if (!r.ok) return { ok: false, issues: r.issues }; out.push(r.value); }
    return { ok: true, value: out };
  }
}
const attempt = (f: () => string): string => { try { return f(); } catch (e) { return String(e); } };
export function a(): string {
  const o = new Str().optional(), n = new Num().optional().withDefault(4);
  return [String(o.parse('x')), String(o.parse(undefined)), String(n.parse(undefined)), String(n.parse(7)), attempt(() => String(n.parse('q')))].join('|');
}
export function b(): string {
  const l = new Arr(new Str().optional());
  const m = new Arr(new Arr(new Num()));
  const x = l.parse(['a', undefined, 'b']), y = m.parse([[1], [], [2, 3]]); const jx = JSON.stringify(x); const jy = JSON.stringify(y); return jx + jy + attempt(() => { m.parse([[1], ['x']]); return ''; });
}
export function c(): string {
  const s = new Str().optional(); const p: Schema<string> = new Str();
  return [s instanceof Opt, s instanceof Schema, p instanceof Opt, s.constructor.name, s.optional().optional().constructor.name].join();
}
