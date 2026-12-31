// Forms ordinary application code uses all the time, compared with Node.js: sorting an array field,
// memoizing with `return (cache[key] = value)`, updating an object with `{ ...item, ...patch }`,
// `Object.entries` of an object of arrays, JSON.stringify of an optional value, and `flat`.
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

const programs = (t, sources) => Promise.all(Object.entries(sources).map(([name, source]) =>
  t.test(name, child => compareStrings(child, source, ['run']))));

test('arrays held by a class, a record or a static field sort, reverse and fill in place', t => programs(t, {
  sort_field_cmp: `
    class A { items: number[] = [3,1,2]; go(){ this.items.sort((a,b)=>a-b); return this.items.join(); } }
    export function run(): string { return new A().go(); }
  `,
  sort_field_nocmp: `
    class A { private items: string[] = ['b','a']; go(){ this.items.sort(); return this.items.join(); } }
    export function run(): string { return new A().go(); }
  `,
  sort_rec_cmp: `
    interface T { tags: string[] }
    export function run(): string { const t: T = { tags: ['b','a'] }; t.tags.sort((a,b)=>a < b ? -1 : 1); t.tags.reverse(); return t.tags.join(); }
  `,
  sort_more: `
    interface Row { n: string; v: number }
    class T { rows: Row[] = []; static all: number[] = [3, 1]; add(n: string, v: number): this { this.rows.push({ n, v }); this.rows.sort((a, b) => b.v - a.v); return this; } top(): string { return this.rows.sort((a, b) => a.v - b.v).map(r => r.n).join(); } }
    export function run(): string { const t = new T().add('a', 1).add('b', 3).add('c', 2); const before = t.rows; const x = t.rows.map(r => r.n + r.v).join(); const y = t.top(); T.all.sort(); const s = { q: [10, 9, 1] }; s.q.sort(); s.q.reverse(); s.q.fill(7, 0, 1); return [x, y, before.map(r => r.n).join(), T.all.join(), s.q.join()].join(';'); }
  `,
  sort_union: `
    type Status = 'open'|'closed'; interface T { status: Status; tags: string[] }
    export function run(): string { const ts: T[] = [{status:'open',tags:['x','a']},{status:'closed',tags:[]}]; const s = ts.map(t=>t.status).sort(); for (const t of ts) t.tags.sort(); return s.join() + ts[0]!.tags.join(); }
  `,
  sort_iter: `
    class L { xs = [3, 1, 2]; go(): string { const out: number[] = []; for (const x of this.xs) { out.push(x); if (x === 3) this.xs.sort((a, b) => a - b); } return out.join(); } bad(): string { try { this.xs.sort((a, b) => { if (a !== b) throw new Error('cmp'); return 0; }); } catch (e) { return (e as Error).message + this.xs.join(); } return ''; } }
    export function run(): string { const l = new L(); return l.go() + l.bad(); }
  `,
  sort_alias: `
    class L { private xs: string[]; constructor(xs: string[]) { this.xs = xs; } sorted(): string[] { this.xs.sort(); return this.xs; } copy(): string[] { return [...this.xs].reverse(); } }
    export function run(): string { const src = ['b', 'a']; const l = new L(src); const s = l.sorted(); s.push('c'); return src.join() + l.copy().join() + String(s === src); }
  `,
}));

test('a dictionary entry assigned as a value stores the value and gives it', t => programs(t, {
  assign_dict_local: `
    export function run(): string { const m: Record<string, number> = {}; const f = (k: string): number => { const v = m[k]; if (v !== undefined) return v; return (m[k] = k.length); }; return String(f('ab') + f('ab')); }
  `,
  assign_dict_class: `
    class C { private cache: Record<string, number> = {}; get(k: string): number { return this.cache[k] ?? (this.cache[k] = k.length); } get2(k: string): number { return this.cache[k] ??= k.length; } }
    export function run(): string { const c = new C(); return String(c.get('ab') + c.get('ab') + c.get2('abc')); }
  `,
  assign_more: `
    interface P { id: number; name: string }
    class Repo { private byId: Record<string, P> = {}; private n: Record<number, string> = {}; hits = 0;
      get(id: number): P { return this.byId[id] ?? (this.byId[id] = this.load(id)); }
      name(id: number): string { const v = this.n[id]; if (v !== undefined) return v; return (this.n[id] = 'n' + id); }
      private load(id: number): P { this.hits++; return { id, name: 'p' + id }; } }
    const seen: Record<string, boolean> = {}; const memo: { [k: string]: number } = {};
    function first(k: string): boolean { return seen[k] ? false : (seen[k] = true); }
    function slow(n: number): number { const k = \`n\${n}\`; return memo[k] !== undefined ? memo[k]! : (memo[k] = n < 2 ? n : slow(n - 1) + slow(n - 2)); }
    export function run(): string { const r = new Repo(); const a = r.get(1), b = r.get(1); const m: Record<string, string> = {}; let last: string; last = m.x = m['y'] = 'q';
      const order: string[] = []; const k = (s: string) => { order.push(s); return s; }; const z = [ (m[k('b')] = k('c')), k('d') ];
      return [a.name, b.name, r.hits, r.name(2), r.name(2), first('a'), first('a'), slow(20), last, JSON.stringify(m), z.join(), order.join()].join(); }
  `,
  memo_module: `
    const memo: Record<number, number> = {}; const cache = new Map<number, number>();
    function fib(n: number): number { if (n < 2) return n; const c = memo[n]; if (c !== undefined) return c; return (memo[n] = fib(n-1) + fib(n-2)); }
    const fact = (n: number): number => { if (n < 2) return 1; if (!cache.has(n)) cache.set(n, n * fact(n-1)); return cache.get(n)!; };
    export function run(): string { return String(fib(30) + fact(5)); }
  `,
  ordkey: `
    const log: string[] = []; const t = <T>(s: string, v: T): T => { log.push(s); return v; };
    class B { d: Record<string, number> = {}; } const b = new B(); const pick = (): B => t('obj', b);
    export function run(): string { const r = (pick().d[t('key', 'z')] = t('val', 3)); const q: Record<string, number> = b.d; b.d[t('k2', 'z')] = q['z']! + r; return log.join() + b.d['z']; }
  `,
  throwing: `
    class C { c: Record<string, number> = {}; bad(k: string): number { if (k === 'x') throw new Error('no'); return 1; } get(k: string): number { return this.c[k] ?? (this.c[k] = this.bad(k)); } }
    export function run(): string { const x = new C(); let m = ''; try { x.get('x'); } catch (e) { m = (e as Error).message; } x.get('y'); return m + Object.keys(x.c).join(); }
  `,
}));

test('a later spread of keys the object has leaves its property order', t => programs(t, {
  defaults: `
    interface O { a: number; b: string; c: boolean } const D: O = { a: 1, b: 'x', c: true };
    function mk(o: Partial<O> = {}): O { return { ...D, ...o }; } function mk2(o: Partial<O>): O { return { a: 1, b: 'q', c: false, ...o }; }
    export function run(): string { return JSON.stringify(mk({ c: false, a: 3 })) + JSON.stringify(mk2({ b: 'z' })) + Object.keys(mk()).join(); }
  `,
  order_req: `
    interface U { id: number; name: string; tags: string[] }
    const users: U[] = [{ id: 1, name: 'a', tags: ['z'] }, { tags: [], name: 'b', id: 2 }];
    const upd = (id: number, p: Partial<U>): U[] => users.map(u => u.id === id ? { ...u, ...p } : u);
    export function run(): string { return JSON.stringify(upd(1, { tags: ['q'], name: 'n' })); }
  `,
  order_same: `
    interface U { id: number; name: string; tags: string[] }
    let users: U[] = [{ id: 1, name: 'a', tags: ['z'] }, { id: 2, name: 'b', tags: [] }];
    function upd(id: number, p: Partial<Omit<U, 'id'>>): void { users = users.map(u => u.id === id ? { ...u, ...p } : u); }
    const dd = (o: { b?: number }): string => JSON.stringify({ a: 1, b: 2, c: 3, ...o });
    export function run(): string { upd(1, { tags: ['q'], name: 'n' }); upd(2, {}); return JSON.stringify(users) + dd({ b: 5 }); }
  `,
  find_replace: `
    interface Todo { id: number; title: string; done: boolean }
    class Store { private todos: Todo[] = []; add(t: Todo){ this.todos.push(t); } update(id: number, patch: Partial<Todo>): boolean { const i = this.todos.findIndex(t => t.id === id); if (i === -1) return false; this.todos[i] = { ...this.todos[i]!, ...patch }; return true; } list(){ return this.todos; } }
    export function run(): string { const s = new Store(); s.add({id:1,title:'a',done:false}); s.update(1,{done:true}); return JSON.stringify(s.list()); }
  `,
  wide_base: `
    interface U { a: number; b: number }
    const up = (u: U, p: Partial<U>): U => ({ ...u, ...p });
    export function run(): string { return JSON.stringify([up({ b: 1, a: 2 }, { a: 7 })]); }
  `,
}));

test('Object.entries and Object.values list the collections an object holds', t => programs(t, {
  object_entries_coll: `
    const routes = { admin: ['a','b'], user: ['c'] };
    export function run(): string { return Object.entries(routes).map(([k,v]) => k + ':' + v.join('|')).join(';') + Object.values(routes).flat().length; }
  `,
  group_entries: `
    interface Perms { read: string[]; write: string[] }
    export function run(): string { const p: Perms = { read: ['x'], write: [] }; const out: string[] = []; for (const [k, v] of Object.entries(p)) out.push(\`\${k}=\${v.length}\`); return out.join(); }
  `,
  entries_more: `
    interface G { a: string[]; b: string[] }
    export function run(): string { const g: G = { a: ['x'], b: [] }; for (const [k, v] of Object.entries(g)) v.push(k); for (const v of Object.values(g)) v.push('!'); return JSON.stringify(g); }
  `,
  entries_union: `
    const cfg = { hosts: ['a', 'b'], ports: ['1'] } as const; const st: { m: Map<string, number>; k: Map<string, number> } = { m: new Map([['a', 1]]), k: new Map() };
    export function run(): string { return Object.entries(cfg).map(([k, v]) => k + v.length).join() + Object.entries(st).map(([k, v]) => k + v.size).join() + Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.size]))['m']; }
  `,
  entries_same: `
    const o = { a: [1], b: [2] };
    export function run(): string { const vs = Object.values(o); vs[0]!.push(5); const [, e] = Object.entries(o)[0]!; return String(e === o.a) + o.a.join() + vs.length + Object.keys(o).join(); }
  `,
}));

test('JSON.stringify of a value that may be undefined gives undefined', t => programs(t, {
  json_more: `
    interface C { n: string; t?: number[] }
    function ser(c: C | undefined): string { const s = JSON.stringify(c); return 'v=' + s + \`|\${JSON.stringify(c, null, 2)}|\` + typeof s + (s === undefined); }
    function save(xs: string[] | undefined, n?: number): string | undefined { return JSON.stringify(xs) ?? JSON.stringify(n); }
    function find(l: C[], n: string): string { return JSON.stringify(l.find(c => c.n === n)) ?? 'missing'; }
    export function run(): string { return ser(undefined) + ser({ n: 'a', t: [1] }) + save(undefined) + save(['a']) + save(undefined, 3) + find([{ n: 'x' }], 'x') + find([], 'x'); }
  `,
  json_kinds: `
    const s = (v: string | undefined): string => String(v);
    function f(d?: Record<string, number>, m?: Date[], t?: [number, string], b?: { x: Date }, u?: string | number): string { return [s(JSON.stringify(d)), s(JSON.stringify(m)), s(JSON.stringify(t)), s(JSON.stringify(b)), s(JSON.stringify(u)), s(JSON.stringify(d, null, '\\t'))].join('|'); }
    export function run(): string { return f() + f({ a: 1 }, [new Date(0)], [1, 'a'], { x: new Date(5) }, 'z'); }
  `,
  json_null: `
    const f = (v: { a: number } | undefined): string => String(JSON.stringify(v)); const g = (d: Date | undefined, s: string | undefined, b?: boolean): string => [String(JSON.stringify(d)), \`\${JSON.stringify(s)}\`, String(JSON.stringify(b))].join('|'); class K { constructor(public n: number) {} toJSON(): string { return 'k' + this.n; } } const h = (k: K | undefined): string => JSON.stringify(k) ?? 'x';
    export function run(): string { return f(undefined) + f({ a: 1 }) + g(undefined, undefined) + g(new Date(0), 'q"', false) + h(undefined) + h(new K(2)); }
  `,
  json_call: `
    let n = 0; function next(): { i: number } | undefined { n++; return n > 1 ? { i: n } : undefined; }
    export function run(): string { const a = JSON.stringify(next()); const b = JSON.stringify(next(), ['i'], 1); return \`\${a}\${b}\${n}\`; }
  `,
}));

test('flat flattens arrays the program shares', t => programs(t, {
  flat_shared: `
    export function run(): string { const a = [1], b = [2, 3]; const all = [a, b]; const h = a; h.push(9); const f = all.flat(); f.push(0); const n = [[a], [b, a]]; return [all.flat().length, f.join(), a.join(), n.flat().length, n.flat(2).join(), n.flat(Infinity).length, all.flat(0).length].join(';'); }
  `,
  flat_group: `
    class G { private m = new Map<string, string[]>(); add(k: string, v: string): void { const l = this.m.get(k); if (l) l.push(v); else this.m.set(k, [v]); } all(): string[] { return [...this.m.values()].flat(); } }
    export function run(): string { const g = new G(); g.add('a', '1'); g.add('a', '2'); g.add('b', '3'); return g.all().join() + g.all().length; }
  `,
}));

test('flat takes elements that are only sometimes arrays', t => programs(t, {
  flat_over_optional_rows: `export function run(): string { const a: (number[] | undefined)[] = [[1, 2], undefined]; return String(a.flat().length); }`,
  flat_over_a_union: `export function run(): string { const a: (number | number[])[] = [1, [2, 3]]; return String(a.flat().length); }`,
}));

test('an awaited value and a promise are stored in an entry and given', t => compareAwaited(t, `
  class A { c: Record<string, number> = {}; async load(k: string): Promise<number> { await null; return k.length; } async get(k: string): Promise<number> { return this.c[k] ?? (this.c[k] = await this.load(k)); } }
  const p: Record<string, Promise<number>> = {}; const once = (k: string): Promise<number> => p[k] ?? (p[k] = new A().load(k));
  export async function go(): Promise<string> { const a = new A(); const r = await Promise.all([a.get('ab'), a.get('ab'), once('q'), once('q')]); return r.join() + JSON.stringify(a.c) + String(once('q') === once('q')); }
`, ['go']));

test('forms that would differ from Node.js fail at conversion', t => rejects(t, [
  ['a value that replaces the dictionary', `class C { c: Record<string, number> = {}; reset(): number { this.c = {}; return 5; } go(): number { return (this.c['a'] = this.reset()); } }
export function run(): string { const x = new C(); const old = x.c; const v = x.go(); return v + JSON.stringify(x.c) + JSON.stringify(old); }`, /cannot replace the dictionary/u],
  ['flat over tuples', `export function run(): string { const a: [string, number][] = [['a', 1], ['b', 2]]; return String(a.flat().length); }`, /only sometimes arrays/u],
]));

test('a spread that brings a key the type leaves out matches Node.js', t => programs(t, {
  wider_spread: `
    interface U { a: number; b: number } interface X extends U { z: number }
    const up = (u: U, p: Partial<U>): U => ({ ...u, ...p });
    export function run(): string {
      const x: X = { z: 9, a: 5, b: 6 };
      return [up({ a: 1, b: 2 }, x), up(x, { b: 7 }), up({ a: 1, b: 2 }, {}), up({ b: 3, a: 4 }, x)].map(item => JSON.stringify(item) + Object.keys(item)).join('|');
    }
  `,
}));

test('dictionary rest in parameters and for-of heads matches Node.js', t => programs(t, {
  dict_rest_param: `
    function take({ a, ...rest }: Record<string, number>): string {
      return String(a) + ':' + JSON.stringify(rest);
    }
    const arrowExpr = ({ x, ...more }: Record<string, string>): string => String(x) + ':' + Object.keys(more).join(',');
    export function run(): string {
      return take({ a: 1, b: 2, c: 3 }) + '|' + take({ b: 4 }) + '|' + arrowExpr({ x: 'hi', y: 'yo', z: 'zz' });
    }
  `,
  dict_rest_for_of: `
    export function run(): string {
      const items: Record<string, number>[] = [{ id: 1, a: 10, b: 20 }, { id: 2, c: 30 }];
      const out: string[] = [];
      for (const { id, ...rest } of items) {
        out.push(String(id) + ':' + JSON.stringify(rest));
      }
      return out.join('|');
    }
  `,
}));

test('mutually recursive const arrow functions match Node.js', t => programs(t, {
  mutual_arrows_local: `
    export function run(): string {
      const isEven = (n: number): boolean => n === 0 ? true : isOdd(n - 1);
      const isOdd = (n: number): boolean => n === 0 ? false : isEven(n - 1);
      return [0, 1, 2, 5, 6].map(n => \`\${n}:\${isEven(n)},\${isOdd(n)}\`).join('|');
    }
  `,
  mutual_arrows_three: `
    export function run(): string {
      const a = (n: number): number => n <= 0 ? 1 : b(n - 1) + 1;
      const b = (n: number): number => n <= 0 ? 2 : c(n - 1) * 2;
      const c = (n: number): number => n <= 0 ? 3 : a(n - 1) + 3;
      return [0, 1, 2, 3, 4].map(a).join(',');
    }
  `,
}));

test('String, Number, Boolean, parseInt and parseFloat passed as functions match Node.js', t => programs(t, {
  builtins_as_functions: `
    function applyAny(fn: (x: any) => any, value: unknown): unknown { return fn(value); }
    export function run(): string {
      const toStr: (x: number) => string = String;
      const toNum: (x: string) => number = Number;
      const toBool: (x: number) => boolean = Boolean;
      const parsed = ['10', '20', '30'].map(parseInt);
      const floats = ['1.5', '2.25'].map(parseFloat);
      const nums = ['3', '4'].map(Number);
      const strs = [1, 2, 3].map(String);
      const anyRes = [applyAny(String, 42), applyAny(Number, '7'), applyAny(parseInt, '19px')];
      return [
        toStr(5), toNum('8'), toBool(0), toBool(1),
        parsed.join(','), floats.join(','), nums.join(','), strs.join(','),
        JSON.stringify(anyRes),
      ].join('|');
    }
  `,
}));

test('local and conditional ErrorOptions match Node.js', t => programs(t, {
  error_options_local_and_cond: `
    function wrap(msg: string, cause?: Error): Error {
      const opts: ErrorOptions = cause ? { cause } : {};
      return new Error(msg, opts);
    }
    function direct(msg: string, cause?: Error): Error {
      return new TypeError(msg, cause ? { cause } : undefined);
    }
    export function run(): string {
      const root = new Error('root');
      const a = wrap('with', root);
      const b = wrap('without');
      const c = direct('dir-with', root);
      const d = direct('dir-without');
      return [
        a.message, a.cause instanceof Error ? a.cause.message : 'none',
        b.message, b.cause === undefined ? 'none' : 'some',
        c.name, c.cause instanceof Error ? c.cause.message : 'none',
        d.name, d.cause === undefined ? 'none' : 'some',
      ].join('|');
    }
  `,
}));

test('String.fromCharCode and fromCodePoint take spread bytes and arrays', async t => {
  await compareStrings(t, `
const log: string[] = [];
const n = (v: number): number => { log.push(String(v)); return v; };
export function g(bytes: Uint8Array, units: readonly number[]): string {
  const at = 1;
  return [String.fromCharCode(...bytes.subarray(at, at + 5)), String.fromCharCode(...bytes), String.fromCharCode(n(65), ...units, n(65602), ...new Uint16Array([0xd83d, 0xde00])),
    String.fromCodePoint(...units), String.fromCharCode(...String.fromCharCode(...units).split('').map(c => c.charCodeAt(0) + 1))].join('|');
}
export function f(): string { let e = ''; try {
  e = String.fromCodePoint(...[65, -1, 1.5]);
}
catch (x) {
  e = (x as Error).message;
} return g(new Uint8Array([65, 66, 67, 68, 69, 70, 71]), [97, 98, 0x10041 & 0xffff]) + log.join() + e; }
`, ['f']);
});

test('a spread tuple of code points', async t => {
  await compareStrings(t, `
export function g(bytes: Uint8Array): string { return String.fromCharCode(...bytes) + String.fromCodePoint(...[65, 0x1f600]) + String.fromCharCode(...Array.from(bytes, b => b + 1)); }
export function f(): string { return g(new Uint8Array([65, 66, 67, 68, 69, 70, 71])); }
`, ['f']);
});

test('a spread brings a key its type leaves out', t => compareStrings(t, `
interface U { a: number; b: number } interface X extends U { z: number }
const up = (u: U, p: Partial<U>): U => ({ ...u, ...p });
export function run(): string { const x: X = { z: 9, a: 5, b: 6 }; return JSON.stringify(up({ a: 1, b: 2 }, x)); }
`, ['run']));
