type Issue = { path: (string | number)[]; message: string };
type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };
abstract class Schema<T> {
  abstract check(input: unknown, path: (string | number)[]): Result<T>;
  parse(input: unknown): T {
    const r = this.check(input, []);
    if (!r.ok) throw new ValidationError(r.issues);
    return r.value;
  }
  optional(): Schema<T | undefined> { return new OptionalSchema<T>(this); }
}
class ValidationError extends Error {
  constructor(readonly issues: Issue[]) { super(issues.map(i => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')); this.name = 'ValidationError'; }
}
class OptionalSchema<T> extends Schema<T | undefined> {
  constructor(private inner: Schema<T>) { super(); }
  check(input: unknown, path: (string | number)[]): Result<T | undefined> { return input === undefined ? { ok: true, value: undefined } : this.inner.check(input, path); }
}
class StringSchema extends Schema<string> {
  private minLen = 0;
  min(n: number): this { this.minLen = n; return this; }
  check(input: unknown, path: (string | number)[]): Result<string> {
    if (typeof input !== 'string') return { ok: false, issues: [{ path, message: `expected string, got ${typeof input}` }] };
    if (input.length < this.minLen) return { ok: false, issues: [{ path, message: `must have at least ${this.minLen} characters` }] };
    return { ok: true, value: input };
  }
}
class NumberSchema extends Schema<number> {
  check(input: unknown, path: (string | number)[]): Result<number> {
    return typeof input === 'number' && !Number.isNaN(input) ? { ok: true, value: input } : { ok: false, issues: [{ path, message: 'expected number' }] };
  }
}
class ArraySchema<T> extends Schema<T[]> {
  constructor(private item: Schema<T>) { super(); }
  check(input: unknown, path: (string | number)[]): Result<T[]> {
    if (!Array.isArray(input)) return { ok: false, issues: [{ path, message: 'expected array' }] };
    const out: T[] = []; const issues: Issue[] = [];
    input.forEach((v, i) => { const r = this.item.check(v, [...path, i]); if (r.ok) out.push(r.value); else issues.push(...r.issues); });
    return issues.length ? { ok: false, issues } : { ok: true, value: out };
  }
}
export function main(): string {
  const tags = new ArraySchema(new StringSchema().min(2));
  const out: string[] = [];
  out.push(tags.parse(['ab', 'cde']).join('|'));
  try { tags.parse(['a', 3, 'ok']); } catch (e) { if (e instanceof ValidationError) out.push(e.name, e.message, String(e.issues.length)); }
  const opt = new NumberSchema().optional();
  out.push(String(opt.parse(undefined)), String(opt.parse(4)));
  try { opt.parse('x'); } catch (e) { out.push((e as Error).message); }
  return out.join('\n');
}
