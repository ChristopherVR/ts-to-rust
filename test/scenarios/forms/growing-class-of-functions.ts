type Result<T> = { ok: true; value: T } | { ok: false; error: string };
class P<T> {
  constructor(private run: (s: string) => Result<T>) {}
  parse(s: string): Result<T> { return this.run(s); }
  list(): P<T[]> { return new P<T[]>(s => { const out: T[] = []; for (const p of s.split(',')) { const r = this.run(p); if (!r.ok) return r; out.push(r.value); } return { ok: true, value: out }; }); }
  map<U>(f: (t: T) => U): P<U> { return new P<U>(s => { const r = this.run(s); return r.ok ? { ok: true, value: f(r.value) } : r; }); }
}
const num = new P<number>(s => Number.isNaN(Number(s)) ? { ok: false, error: 'bad ' + s } : { ok: true, value: Number(s) });
export function a(): string { return JSON.stringify(num.list().parse('1,2')) + JSON.stringify(num.list().parse('1,z')) + JSON.stringify(num.map(x => String(x + 1)).parse('4')); }
