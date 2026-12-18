// `.then((value: any) => ...)` of promises holding records and arrays (src/any-callbacks.mjs).
import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';

const RECORDS = `
interface Inner { n: number }
interface R { a: number; b: string[]; in?: Inner }
async function h(): Promise<R> { return { a: 1, b: ['x', 'y'] }; }
async function full(): Promise<R> { return { a: 1, b: ['x', 'y'], in: { n: 3 } }; }
async function recs(): Promise<R[]> { return [{ a: 1, b: ['p'] }, { a: 2, b: ['q'] }]; }
async function nums(): Promise<number[]> { return [1, 2]; }
`;

test('a fresh object belongs to the callback', async t => {
  await compareAwaited(t, RECORDS + `
export async function reads(): Promise<string> { return await h().then((v: any) => String(v.a) + String(v.b[1]) + String(v.zz)); }
export async function listed(): Promise<string> {
  return await h().then((v: any) => JSON.stringify(v) + Object.keys(v).join() + String('in' in v))
    + await full().then((v: any) => JSON.stringify(v) + String('in' in v));
}
export async function changes(): Promise<string> {
  return await h().then((v: any) => {
    const w = v;
    v.a = 2;
    w.a++;
    v.b.push('z');
    v.q = 1;
    return JSON.stringify(v) + String(v.b.length) + String(w === v);
  });
}
export async function nested(): Promise<string> {
  return await full().then((v: any) => { const i = v.in; i.n = 8; return String(v.in.n) + String(i === v.in); });
}
export async function arrays(): Promise<string> {
  return await nums().then((v: any) => { v.push(3); return String(v[0]) + String(v.length) + String(v[7]) + String(v); })
    + await recs().then((v: any) => { v[0].a = 9; return String(v[1].b[0]) + JSON.stringify(v); });
}
export async function awaits(): Promise<string> {
  return await h().then(async (v: any) => { await null; v.a++; return String(v.a); });
}
function show(x: unknown): string { return JSON.stringify(x); }
export async function passes(): Promise<string> { return await h().then((v: any) => show(v)); }
export async function missing(): Promise<string> {
  return await h().then((v: any) => String(v.zz.y)).catch((e: any) => String(e.message));
}
export async function chained(): Promise<string> {
  return await nums().then(v => ({ a: v.length, b: ['c'] })).then((v: any) => { v.a++; return String(v.a) + String(v.c); });
}
export async function tuple(): Promise<string> {
  return await Promise.all([Promise.resolve(1), Promise.resolve(2)]).then((v: any) => String(v[0]) + String(v[1]) + String(v.length));
}
`, ['reads', 'listed', 'changes', 'nested', 'arrays', 'awaits', 'passes', 'missing', 'chained', 'tuple']);
});

test('an object seen elsewhere is only read', async t => {
  await compareAwaited(t, RECORDS + `
const keep: R = { a: 5, b: ['m'] };
async function kept(): Promise<R> { return keep; }
export async function module(): Promise<string> { return await kept().then((v: any) => String(v.a) + String(v.b[0])) + String(keep.a); }
export async function local(): Promise<string> {
  const r: R = { a: 5, b: ['m', 'n'] };
  const p = Promise.resolve(r);
  const s = await p.then((v: any) => String(v.a) + String(v.b[1]) + typeof v.b + String(v.b.length) + (v.in ? 'y' : 'n'));
  return s + String((await p).a);
}
export async function before(): Promise<string> {
  const p = Promise.resolve<R>({ a: 5, b: ['m', 'n'] });
  const read = p.then(async (v: any) => { const s = String(v.a); await null; return s; });
  return await read + String((await p).b.length);
}
export async function list(): Promise<string> {
  const p = nums();
  return await p.then((v: any) => String(v[0]) + String(v.length)) + String((await p).length);
}
`, ['module', 'local', 'before', 'list']);
});

test('null and undefined instead of a record or a string', async t => {
  await compareAwaited(t, `
interface R { a: number }
async function nul(x: boolean): Promise<R | null> { if (x) return { a: 1 }; return null; }
async function undef(x: boolean): Promise<R | undefined> { if (x) return { a: 1 }; return undefined; }
async function text(x: boolean): Promise<string | null> { return x ? 'a' : null; }
function sync(x: boolean): R | null { if (x) return { a: 1 }; return null; }
export async function records(): Promise<string> {
  return await nul(true).then((v: any) => String(v.a)) + await nul(false).then((v: any) => String(v) + String(v?.a))
    + await undef(true).then((v: any) => String(v.a)) + await undef(false).then((v: any) => String(v));
}
export async function strings(): Promise<string> {
  return await text(true).then((v: any) => String(v)) + await text(false).then((v: any) => String(v));
}
export async function unknown(): Promise<string> { const u: unknown = sync(false); return String(u); }
`, ['records', 'strings', 'unknown']);
});

test('the property order of a literal an async function returns', async t => {
  await compareAwaited(t, `
interface R { a: number; b: string[]; o?: string; c?: number }
async function full(): Promise<R> { return { b: ['x'], c: 3, o: 'o', a: 1 }; }
export async function typed(): Promise<string> { return JSON.stringify(await full()); }
export async function any(): Promise<string> { return await full().then((v: any) => JSON.stringify(v)); }
`, ['typed', 'any']);
});

const SHARED = `
interface R { a: number; b: string[] }
const keep: R = { a: 5, b: ['m'] };
async function kept(): Promise<R> { return keep; }
class C { x = 1; }
async function wide(): Promise<R> { const b: string[] = ['x']; const x = { a: 1, b, zz: 4 }; return x; }
`;
const body = text => `export async function f(): Promise<string> { return await ${text}; }`;
const refused = reason => new RegExp(`parameter typed any cannot hold this value.*${reason}.*annotate the parameter`, 'u');

test('an object a function makes and gives up is fresh', async t => {
  await compareAwaited(t, RECORDS + `
interface Row { id: number; t: string[] }
const words: string[] = ['q', 'w'];
async function made(n: number): Promise<Row[]> { const out: Row[] = []; for (let i = 0; i < n; i++) out.push({ id: i + out.length, t: [String(i)] }); return out; }
async function texts(n: number): Promise<string[]> { const out: string[] = []; for (let i = 0; i < n; i++) out.push('i' + i); return out; }
async function delayed(n: number): Promise<R> { return new Promise<R>(resolve => { setTimeout(() => resolve({ a: n, b: ['t'] }), 1); }); }
async function bad(f: boolean): Promise<R> { if (f) throw new Error('b'); return { a: 1, b: ['x'] }; }
async function mapped(): Promise<{ id: string }[]> { return words.map(w => ({ id: w })); }
async function spread(): Promise<string[]> { return [...words, 'e']; }
async function sliced(): Promise<string[]> { return words.slice(); }
class Repo { async load(n: number): Promise<R> { return { a: n, b: ['r'] }; } }
export async function local(): Promise<string> {
  return await made(3).then((v: any) => { v[0].id = 9; return JSON.stringify(v) + String(v[0].zz); })
    + await texts(2).then((v: any) => { v.push('e'); return (v as any[]).join(); });
}
export async function promise(): Promise<string> { return await delayed(4).then((v: any) => { v.a++; return JSON.stringify(v); }); }
export async function caught(): Promise<string> {
  let o = '';
  for (const f of [true, false]) o += await bad(f).catch((): R => ({ a: 0, b: [] })).finally(() => {}).then((v: any) => { v.a++; return JSON.stringify(v); });
  return o;
}
export async function copies(): Promise<string> {
  return await mapped().then((v: any) => { v[0].id = 'z'; return JSON.stringify(v); }) + await spread().then((v: any) => { v.push('1'); return JSON.stringify(v); })
    + await sliced().then((v: any) => { v.push('2'); return JSON.stringify(v); }) + words.join();
}
export async function method(): Promise<string> { const r = new Repo(); return await r.load(3).then((v: any) => { v.a++; return JSON.stringify(v); }); }
`, ['local', 'promise', 'caught', 'copies', 'method']);
});

test('an object seen elsewhere is read through locals, loops and array methods', async t => {
  await compareAwaited(t, RECORDS + `
const keep: R = { a: 5, b: ['m', 'n'], in: { n: 2 } };
const rows: R[] = [{ a: 1, b: ['x'] }, { a: 2, b: ['y', 'z'], in: { n: 4 } }];
async function kept(): Promise<R> { return keep; }
async function all(): Promise<R[]> { return rows; }
export async function locals(): Promise<string> {
  return await kept().then((v: any) => { const b = v.b; const a = v.a; const i = v.in; return String(a) + String(b.length) + String(b[0]) + String(i.n) + (i ? 'y' : 'n'); }) + keep.a;
}
export async function loops(): Promise<string> {
  return await all().then((v: any) => { let s = ''; for (const r of v) { s += String(r.a); for (const x of r.b) s += String(x); } return s; });
}
export async function methods(): Promise<string> {
  return await kept().then((v: any) => { let s = ''; (v.b as any[]).forEach((x: any, i: number) => { s += i + String(x); });
    return s + (v.b as any[]).join('+') + String((v.b as any[]).includes('m')) + String((v.b as any[]).indexOf('n')); })
    + await all().then((v: any) => (v as any[]).map((r: any) => String(r.a) + (r.in ? String(r.in.n) : '-')).join() + String((v as any[]).some((r: any) => r.a === 2)));
}
export async function tests(): Promise<string> {
  return await all().then((v: any) => String(v[0].in === undefined) + String(v[1].in == null) + String(v[1].in && v[1].in.n) + String(v[0].in?.n));
}
`, ['locals', 'loops', 'methods', 'tests']);
});

test('a copy the program could tell from the object is refused', async t => {
  await rejects(t, [
    ['a write', body(`kept().then((v: any) => { v.a = 1; return ''; })`), refused('changes it')],
    ['a write of an array', body(`kept().then((v: any) => { v.b.push('z'); return ''; })`), refused('changes it')],
    ['a comparison', body(`kept().then((v: any) => String(v === keep))`), refused('compares')],
    ['storing', body(`kept().then((v: any) => { const all: unknown[] = []; all.push(v); return String(all.length); })`), refused('stores')],
    ['serializing', body(`kept().then((v: any) => JSON.stringify(v))`), refused('passes on')],
    ['an undeclared property', body(`kept().then((v: any) => String(v.zz))`), refused('reads zz')],
    ['a wider object', body(`wide().then((v: any) => String(v.zz))`), refused('reads zz')],
    ['a promise others hold', `export async function f(): Promise<string> { const p = Promise.resolve<R>({ a: 1, b: ['x'] }); await p.then((v: any) => { v.a = 2; }); return String((await p).a); }`, refused('changes it')],
    ['a read after an await', body(`kept().then(async (v: any) => { await null; return String(v.a); })`), refused('after running code')],
    ['a read after a call', `function other(): void { console.log(1); } ` + body(`kept().then((v: any) => { other(); return String(v.a); })`), refused('after running code')],
    ['a read in a loop with a call', `function other(): void { console.log(1); } `
      + body(`kept().then((v: any) => { let s = ''; for (let i = 0; i < 2; i++) { s += String(v.a); other(); } return s; })`), refused('after running code')],
    ['a read later', body(`kept().then((v: any) => { setTimeout(() => { console.log(v.a); }, 0); return ''; })`), refused('could run later')],
    ['a change through a local', body(`kept().then((v: any) => { const b = v.b; b.push('x'); return ''; })`), refused('changes it')],
    ['a local read after a call', `function other(): void { console.log(1); } ` + body(`kept().then((v: any) => { const b = v.b; other(); return String(b.length); })`), refused('after running code')],
    ['a loop that runs code', `function other(): void { console.log(1); } ` + body(`kept().then((v: any) => { let s = ''; for (const x of v.b) { other(); s += String(x); } return s; })`), refused('while it reads')],
    ['an element kept', `const list: R[] = [{ a: 1, b: ['x'] }]; async function rows(): Promise<R[]> { return list; } ` + body(`rows().then((v: any) => String((v as any[]).filter((r: any) => r.a === 1).length))`), refused('stores')],
    ['a local returned twice', `async function twice(): Promise<R[]> { const r: R = { a: 1, b: [] }; return [r, r]; } ` + body(`twice().then((v: any) => { v[0].a = 2; return String(v[1].a); })`), refused('changes it')],
    ['a local holding another', `async function outer(): Promise<R> { const b: string[] = []; const r: R = { a: 1, b }; b.push('q'); return r; } ` + body(`outer().then((v: any) => { v.a = 2; return String(v.a); })`), refused('changes it')],
    ['arguments', body(`kept().then(function (v: any) { return String(v.a) + String(arguments.length); })`), refused('uses arguments')],
    ['a Map', body(`Promise.resolve(new Map([[1, 2]])).then((v: any) => String(v.size))`), refused('only strings')],
    ['a class instance', body(`Promise.resolve(new C()).then((v: any) => String(v.x))`), refused('only strings')],
    ['a timer', `export function f(): string { setTimeout((v: any) => { console.log(v.a); }, 0, { a: 1 }); return ''; }`, refused('only strings')],
  ], SHARED);
});
