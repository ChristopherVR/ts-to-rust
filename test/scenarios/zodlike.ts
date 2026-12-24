type Infer<S> = S extends Validator<infer T> ? T : never;
interface Validator<T> { parse(x: unknown): T; }
const str = (): Validator<string> => ({ parse(x) { if (typeof x !== 'string') throw new TypeError('not a string'); return x; } });
const num = (): Validator<number> => ({ parse(x) { if (typeof x !== 'number') throw new TypeError('not a number'); return x; } });
const arr = <T>(v: Validator<T>): Validator<T[]> => ({ parse(x) { if (!Array.isArray(x)) throw new TypeError('not an array'); return x.map(i => v.parse(i)); } });
type Shape = Record<string, Validator<unknown>>;
function obj<S extends Shape>(shape: S): Validator<{ [K in keyof S]: Infer<S[K]> }> {
  return {
    parse(x) {
      if (typeof x !== 'object' || x === null) throw new TypeError('not an object');
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(shape)) out[k] = v.parse((x as Record<string, unknown>)[k]);
      return out as { [K in keyof S]: Infer<S[K]> };
    },
  };
}
const User = obj({ name: str(), age: num(), tags: arr(str()) });
type User = Infer<typeof User>;
function greet(u: User): string { return `${u.name} (${u.age}) ${u.tags.join('/')}`; }
export function main(): string {
  const u = User.parse(JSON.parse('{"name":"Ada","age":36,"tags":["math","code"],"extra":1}'));
  let err = '';
  try { User.parse({ name: 'x', age: '3', tags: [] }); } catch (e) { err = String(e); }
  return greet(u) + '\n' + JSON.stringify(u) + '\n' + err;
}
