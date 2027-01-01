// Code as older TypeScript has it: values of type `any`, functions of any arguments, `this` arguments.
import assert from 'node:assert/strict';
import test from 'node:test';
import { script } from './support/script.mjs';
import { workspace } from './support/host.mjs';
import { compareStrings } from './support/compare.mjs';

test('module variables of type any hold any value', t => {
  script(t, `
    let cache: any = {}; function put(k: string, v: any): void { cache[k] = v; } put('a', 1); put('b', [2]); console.log(cache.a, cache['b'][0], Object.keys(cache).join());
  `);
  script(t, `
    let last: any; function put(v: any): void { last = v; } put({ x: 1 }); console.log(last.x);
  `);
  script(t, `
    const row: any = { n: 1, s: 'x' }; function f(): void { console.log(row.n, row.s); } f();
  `);
  script(t, `
    const config: any = { name: 'app', limits: { max: 3 }, tags: ['a'] }; let state: any = null; let n: any; let calls = 0;
    const parsed: any = JSON.parse('{"k":[1,{"z":"q"}]}');
    function set(key: string, value: any): void { calls++; config[key] = value; config.limits.max += 1; config.tags.push(key); }
    function swap(v: any): any { const old = state; state = v; return old; }
    function kind(): string { return typeof n + typeof state + typeof config; }
    set('x', 1); set('y', { deep: [1] }); console.log(JSON.stringify(config), config.y.deep[0], calls);
    const first: unknown = swap(5), second: unknown = swap('s'); const all = kind(); console.log(String(first), String(second), String(state), all); n = { a: 1 }; n.a++; console.log(n.a, n.missing, parsed.k[1].z, parsed.k.length);
    for (const k in config) console.log(k, typeof config[k]); delete config.x; console.log('x' in config, Object.keys(config).join());
    if (config.zip) console.log('no'); else console.log('yes', config.name.length, \`\${config.name}!\`, config.limits.max + 1);
    const alias = config; alias.name = 'changed'; console.log(config.name, alias === config);
  `);
});

test('a local of type any starts undefined and takes any value', t => {
  script(t, `
    function pick(n: number): string { let value: any; if (n > 1) value = { n }; else if (n === 1) value = 'one'; return value === undefined ? 'none' : typeof value === 'string' ? value : 'n' + value.n; }
    console.log(pick(0), pick(1), pick(2));
    function debounce(fn: (x: any) => void): { call(x: any): void; flush(): void } { let last: any; let held: unknown; return { call(x) { last = x; held = x; }, flush() { fn(last); fn(held); last = undefined; } }; }
    const out: any[] = []; const d = debounce(x => { out.push(x); }); d.flush(); d.call(5); d.call({ a: [1] }); d.flush(); d.flush(); console.log(out.length, JSON.stringify(out));
    function late(flag: boolean): number { let x; if (flag) x = 5; else x = 7; return x + 1; } console.log(late(true), late(false));
    function maybe(flag: boolean): string { let x; if (flag) x = 'q'; return x === undefined ? 'u' : x.toUpperCase(); } console.log(maybe(true), maybe(false));
  `);
  script(t, `
    interface Row { id: number; tags: string[] }
    function show(r: Row): string { const x: any = r; x.id = 7; x.tags.push('n'); return r.id + r.tags.join() + x.id; } console.log(show({ id: 1, tags: ['a'] }));
    function f(n: number): string { let v: any = n; v = v + 1; if (v > 3) v = 'big' + v; return String(v); } console.log(f(1), f(5));
    const s: any = 'text'; console.log(s.length, s.toUpperCase(), s[0]); let t: any = true; t = !t; console.log(t); const u: any = undefined; console.log(u?.x, u ?? 'd');
    class P { constructor(public n: number) {} twice(): number { return this.n * 2; } } const p: any = new P(4); const tw = (p as P).twice(); console.log(p.n, p instanceof P, tw);
  `);
});

test('functions in any values are called, and a value that is none throws', t => {
  script(t, `
    const api: any = { add: (a: number, b: number) => a + b }; console.log(api.add(1, 2));
  `);
  script(t, `
    function run(cb: any): void { cb(null, 'ok'); }
    run((err: any, v: string) => { console.log(err, v); });
  `);
  script(t, `
    function run(cb: any): any { return cb(null, 'ok'); }
    const r1 = run((err: any, v: string) => { console.log(err, v); return v.length; }), r2 = run(() => undefined), r3 = run((...all: any[]) => all.length); console.log(String(r1), String(r2), String(r3));
    const api: any = { add: (a: number, b: number) => a + b, nested: { up: (s: string) => s.toUpperCase() }, opt: (a: string, b?: number) => a + (b ?? 'none') };
    const q1: number = api.add(1, 2), q2: string = api.nested.up("q"), q3: string = api.opt("x"), q4: string = api.opt("x", 4); console.log(q1, q2, q3, q4);
    try { api.missing(1); } catch (e) { console.log((e as Error).name, (e as Error).message); }
    try { api.nested.up.deep.er(); } catch (e) { console.log((e as Error).message); }
    try { const n: any = 5; n(); } catch (e) { console.log((e as Error).message); }
    const thrower: any = { go: (n: number) => { if (n > 1) throw new RangeError('big'); return [n]; } };
    try { console.log(thrower.go(1)[0]); thrower.go(2); } catch (e) { console.log((e as Error).message); }
    const handlers: any = {}; handlers.a = (x: any) => x.n * 2; for (const k in handlers) console.log(k, handlers[k]({ n: 4 }), typeof handlers[k]);
    if (typeof api.add === 'function') console.log('fn', api.add === api.add);
    let order = ''; const o: any = { f: (a: string, b: string) => a + b }; const mark = (s: string): string => { order += s; return s; }; const both: string = o.f(mark("1"), mark("2")); console.log(both, order);
  `);
  script(t, `
    type Log = (...args: any[]) => number;
    function count(...args: any[]): number { return args.length; } const held: Log = count; const held2: Log = (...a: any[]): number => a.length * 10; const held3: Log = (a: any, b: any): number => (a as number) + (b as number); const held4: Log = (first: any, ...more: any[]): number => more.length + (first as number);
    console.log(held(1, 'b', { c: 1 }), held2(1, 2), held3(4, 5), held4(100, 1, 2)); const xs: any[] = [1, 2, 3]; console.log(held(...xs), held(0, ...xs));
    const fns: any = { rest: (...n: number[]) => n.length, any1: (x: any) => typeof x, anys: (...x: any[]) => x.length, unk: (...x: unknown[]) => x.length };
    const r: number = fns.rest(1, 2, 3), s: string = fns.any1([1]), t: number = fns.anys([1], 2), u: number = fns.unk(); console.log(r, s, t, u);
  `);
});

test('a Date in an any value has its methods', t => {
  script(t, `
    const row: any = { when: new Date(0) }; console.log(row.when.getTime(), row.when.toISOString());
  `);
  script(t, `
    const row: any = { when: new Date(0), list: [{ at: new Date(86400000) }] }; const a: number = row.when.getTime(), b: string = row.list[0].at.toISOString(); console.log(a, b, row.when.getUTCFullYear());
    function since(x: any, y: any): number { return y.getTime() - x.getTime(); } console.log(since(row.when, row.list[0].at));
  `);
});

test('reading methods of any values can be shown beside an object', t => {
  script(t, `
    function f(): void { const data: any = JSON.parse('{"a":[1,{"b":2}],"c":"d"}'); console.log(data.a[1].b, data.c.toUpperCase(), data.zz === undefined); for (const k in data) console.log(k); for (const v of data.a) console.log(typeof v); } f();
  `);
  script(t, `
    const a = { n: 1, k: [1, 2] }; console.log(a, [3, 4].map(x => x * 2), 'end'); console.log(a, a.k.join('-'), Object.keys(a), a.k.filter(x => x > 1).length, \`\${a.n}\`.padStart(3));
  `);
});

test('functions taking any arguments are stored and called', t => {
  script(t, `
    type Handler = (...args: any[]) => void;
    class Emitter { private handlers: { [event: string]: Handler[] } = {}; on(e: string, h: Handler): this { (this.handlers[e] ??= []).push(h); return this; }
     emit(e: string, ...args: any[]): boolean { const hs = this.handlers[e]; if (!hs) return false; for (const h of hs) h(...args); return true; } }
    const em = new Emitter(); em.on('a', (x: number, y: string) => console.log(x, y)).on('a', () => console.log('second')); console.log(em.emit('a', 1, 'z'), em.emit('b'));
  `);
  script(t, `
    type Handler = (...args: any[]) => void;
    function call(h: Handler): void { h(1, 'b'); } call((x: number, y: string) => console.log(x, y)); call(() => console.log('none')); call((...all) => console.log(all.length));
  `);
  script(t, `
    type Handler = (...args: unknown[]) => void;
    function call(h: Handler): void { h(1, 'b'); } call((...all) => console.log(all.length)); call(() => console.log('none'));
  `);
  script(t, `
    type Fn = (...args: number[]) => number; const sum: Fn = (...n) => n.reduce((a, b) => a + b, 0); const list: Fn[] = [sum]; console.log(list[0]!(1, 2, 3));
  `);
  script(t, `
    type Fn = (...args: number[]) => number; type Tag = (label: string, ...parts: string[]) => string;
    const blk: Fn = (a, b) => { const c = a; return c + b; }; const sum: Fn = (...n) => n.reduce((a, b) => a + b, 0); const first: Fn = a => a * 2; const none: Fn = () => 3; const tag: Tag = (l, ...p) => l + p.join('|'); const head: Tag = l => l + '!'; const two: Fn = (a, b) => a - b;
    const list: Fn[] = [sum, first, none, two]; console.log(list.map(f => f(5, 2, 1)).join(), tag('x', 'a', 'b'), head('h', 'z'), sum(), two(4, 1), blk(1, 2));
  `);
});

test('a wrapper takes the parameters of the function it is given', t => {
  script(t, `
    function wrap<T extends (...args: any[]) => any>(fn: T): T { return ((...args: any[]) => fn(...args)) as T; }
    const f = wrap((a: number) => a + 1); console.log(f(1));
  `);
  script(t, `
    function wrap<T extends (...args: any[]) => any>(fn: T, log: string[]): T { return ((...args: any[]) => { log.push('call ' + args.length); return fn(...args); }) as T; }
    const log: string[] = []; const f = wrap((a: number) => a + 1, log), g = wrap((s: string, n: number) => s.repeat(n), log), h = wrap((x: any) => typeof x, log), k = wrap(() => 7, log), m = wrap((xs: number[]) => xs.length, log);
    console.log(f(1), g('ab', 2), h({ a: 1 }), k(), m([1, 2, 3])); console.log(log.join());
  `);
  script(t, `
    function debounce<F extends (...args: any[]) => void>(fn: F, wait: number): (...args: Parameters<F>) => void { let timer: ReturnType<typeof setTimeout> | undefined; return (...args: Parameters<F>) => { if (timer) clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); }; }
    const d = debounce((a: string, n: number) => console.log('ran', a, n), 5); d('a', 1); d('b', 2); d('c', 3); console.log('sync');
    function memo<A extends any[], R>(fn: (...args: A) => R): (...args: A) => R { const cache = new Map<string, R>(); return (...args: A) => { const key = JSON.stringify(args); const hit = cache.get(key); if (hit !== undefined) return hit; const made = fn(...args); cache.set(key, made); return made; }; }
    let runs = 0; const sq = memo((n: number) => { runs++; return n * n; }); console.log(sq(4), sq(4), sq(5), runs);
  `);
  script(t, `
    function once<T extends (...args: any[]) => any>(fn: T): T { let done = false; let value: any; return ((...args: any[]) => { if (!done) { done = true; value = fn(...args); } return value; }) as T; }
    const f = once((a: number) => a + 1); console.log(f(1), f(5));
  `);
});

test('a list nothing is added to, and a constant with the type of a rest function', t => {
  script(t, `
    const none = [];
    const sum: (...values: number[]) => number = (...values) => values.reduce((a, b) => a + b, 0);
    function f(): number { const a = []; return a.length; }
    console.log(none.length, f(), sum(1, 2), sum());
  `);
});

test('the this argument of an array method', t => {
  script(t, `
    class B { name = 'b'; hi(x: string): string { return x + this.name; } all(xs: string[]): string { return xs.map(this.hi, this).join(); } each(xs: string[]): string { let out = ''; const self = this; xs.forEach(function (this: B, x) { out += this.hi(x); }, self); return out; } }
    const b = new B(); console.log(['a', 'c'].map(b.hi, b).join(), b.all(['q', 'r']), b.each(['z'])); console.log([1, 2].filter(x => x > 1, b).join());
  `);
  script(t, `
    interface P { id: number }
    class Log {
      lines: string[] = []; prefix = '>';
      add(x: string, i: number): number { this.lines.push(this.prefix + i + x); return this.lines.length; }
      run(xs: string[]): string {
        const a = xs.map(this.add, this);
        xs.forEach(function (this: Log, x) { const deep = () => this.prefix + x; this.lines.push(deep()); }, this);
        return a.join() + this.lines.join();
      }
    }
    const log = new Log(); console.log(log.run(['a', 'b'])); const other = new Log(); other.prefix = '#';
    console.log(['c'].map(other.add, other).join(), other.lines.join());
    ['d'].forEach(function (this: Log, x, i) { this.add(x, i + 5); }, other); console.log(other.lines.join());
    function gather(ps: P[], flag: boolean): string {
      const out = []; if (flag) out.push('head'); for (const p of ps) out.push(p.id); out.push(null, true);
      let list = []; list.push(1); list = [...list, 'x'];
      return out.map(x => x === null ? 'null' : typeof x + String(x)).join() + list.length + out.indexOf('head') + JSON.stringify(out);
    }
    console.log(gather([{ id: 3 }], true), gather([], false));
    const o = { n: 1, k: [1, 2] }; console.log(o, o.k.map(x => x + o.n), o.k.reduce((a, b) => a + b, 0), o.k.some(x => x > 1), o.k.find(x => x > 5));
  `);
});

test('a list given values of several types', t => {
  script(t, `
    function f(n: number): string { const mix = []; mix.push(1); mix.push('a', 'b'); mix.push(...['z']); let s = ''; for (const x of mix) s += typeof x === 'number' ? 'n' + x : x; return s + mix.length + n; } console.log(f(3));
  `);
});

test('the methods of an object of a class are called through any', t => {
  script(t, `
    class P { hits = 0; cb: (n: number) => string = n => 'cb' + n; constructor(public n: number) {} twice(k: number): number { this.hits++; return this.n * k; } label(p: string, q?: string, r = 'r'): string { return p + this.n + (q ?? '-') + r; } none(): void { this.hits += 10; } sum(...xs: number[]): number { return xs.reduce((a, b) => a + b, this.n); } me(): P { return this; } raw(x: any): any { return x; } }
    class Q extends P { override twice(k: number): number { return super.twice(k) + 1; } only(): string { return 'only' + this.hits; } }
    const p: any = new P(4), q: any = new Q(5); console.log(p.twice(3), q.twice(3), p.label('a'), p.label('a', 'b', 'c'), q.only()); p.none(); console.log(p.hits, p.sum(1, 2, 3), p.sum(), p.me() === p, p.raw('z'), p.cb(7), p.none());
    const list: any[] = [p, q]; list.forEach(x => x.none()); console.log(list.map(x => x.hits)); for (const name of ['twice', 'sum']) console.log(name, p[name](2));
    try { p.only(); } catch (e: any) { console.log(e.message, e instanceof TypeError); }
  `);
  script(t, `
    class Store { private m: Record<string, any> = {}; get(k: string): any { return this.m[k]; } set(k: string, v: any): this { this.m[k] = v; return this; } has(k: string): boolean { return k in this.m; } }
    const s: any = new Store(); s.set('a', 1).set('b', { z: 2 }); console.log(s.get('a'), s.get('b').z, s.has('c')); const o: any = { get: (k: string) => 'o' + k }; console.log(o.get('x')); const services: { [k: string]: any } = { store: new Store() }; services.store.set('k', 'v'); console.log(services['store'].get('k'));
  `);
  script(t, `
    abstract class Base { abstract run(x: number): string; tag(): string { return 't:' + this.run(1); } } class A extends Base { run(x: number): string { return 'A' + x; } } class B extends Base { run(x: number): string { return 'B' + x * 2; } extra(o: { n: number }): number { return o.n; } boom(): void { throw new Error('boom'); } }
    function plug(name: string): any { return name === 'a' ? new A() : new B(); } const a: any = plug('a'), b: any = plug('b'); console.log(a.run(3), b.run(3), a.tag(), b.tag());
    try { b.boom(); } catch (e) { console.log((e as Error).message); } try { a.boom(); } catch (e) { console.log((e as Error).message); }
    class Ev { private ls: { [k: string]: ((...a: any[]) => void)[] } = {}; on(k: string, f: (...a: any[]) => void): this { (this.ls[k] ||= []).push(f); return this; } emit(k: string, ...a: any[]): boolean { const l = this.ls[k]; if (!l) return false; l.forEach(f => f(...a)); return true; } }
    const ev: any = new Ev(); ev.on('x', (n: number, s: string) => console.log('got', n, s)).on('y', () => console.log('y')); console.log(ev.emit('x', 1, 's'), ev.emit('y'), ev.emit('z'));
    function use(svc: any): number { return svc.size() + svc.add(2); } class S { private items: number[] = []; add(n: number): number { this.items.push(n); return this.items.length; } size(): number { return this.items.length; } } console.log(use(new S()), use({ size: () => 5, add: (n: number) => n }));
  `);
});

test('a function passed through any keeps its identity, whatever type it is read as', t => {
  script(t, `
    class Ev { private ls: { [k: string]: ((...a: any[]) => void)[] } = {}; on(k: string, f: (...a: any[]) => void): this { (this.ls[k] ||= []).push(f); return this; } off(k: string, f: (...a: any[]) => void): void { this.ls[k] = (this.ls[k] ?? []).filter(g => g !== f); } emit(k: string, ...a: any[]): number { const l = this.ls[k]; if (!l) return 0; l.forEach(f => f(...a)); return l.length; } }
    const ev: any = new Ev(); const f = (n: number): void => console.log('f', n), g = (s: string, t: boolean): void => console.log('g', s, t), h = (...r: any[]): void => console.log('h', r.length); ev.on('a', f).on('a', h); ev.on('b', g); console.log(ev.emit('a', 1, 2), ev.emit('b', 'q', true)); ev.off('a', f); console.log(ev.emit('a', 3)); ev.off('a', h); console.log(ev.emit('a'), ev.emit('zz'));
    class M { run(f: (a: number, b: number) => number): number { return f(2, 3); } each(f: (v: any) => any): any { return [1, 2].map(x => f(x)); } } const m: any = new M(); console.log(m.run((a: number, b: number) => a * b), m.run((a: number, b: number) => Math.max(a, b)), m.run((a: number) => a), m.each((v: number) => v + 1)[1], m.each((v: any) => String(v))[0]);
  `);
});

test('functions with an optional any parameter', t => {
  script(t, `
    function go(done: (err: Error | null, data?: any) => void): void { done(new Error('x')); done(null, { n: 1 }); done(null, 5); } go((e, d) => { if (e) console.log(e.message, d); else console.log(d.n); }); go(e => console.log(e === null)); go((e, d?: any) => console.log(d === undefined));
  `);
  script(t, `
    type Cb = (err: string | null, data?: any) => void; const run = (n: number, cb: Cb): void => { if (n < 0) cb('neg'); else if (n === 0) cb(null); else cb(null, { n }); };
    run(-1, (e, d) => console.log(e, d === undefined)); run(0, (e, d) => console.log(e, typeof d)); run(2, (_, d) => console.log(d.n)); const stored: Cb[] = []; stored.push((e, d) => console.log(e, d)); stored.forEach(f => { f('z'); f(null, [1]); });
    const log = (x?: unknown): string => typeof x; const g: (x?: unknown) => string = log; console.log(g(), g(3)); class E { cb?: Cb; fire(): void { this.cb?.('f'); if (this.cb) this.cb(null, 1); } } const e = new E(); e.cb = (a, b) => console.log(a, b); e.fire();
  `);
});

test('the library type Function, and overloads that give any', t => {
  script(t, `
    class Bus { private hs: Map<string, Function[]> = new Map(); on(k: string, f: Function): void { const l = this.hs.get(k) ?? []; l.push(f); this.hs.set(k, l); } emit(k: string, ...a: any[]): void { (this.hs.get(k) ?? []).forEach(f => f(...a)); } }
    const b = new Bus(); b.on('x', (n: number) => console.log('n', n)); b.on('x', () => console.log('none')); b.emit('x', 4); let f: Function | undefined; f = (q: string) => q + '!'; const r: string = f('hi'); console.log(r, typeof f);
  `);
  script(t, `
    function run(cb: Function): void { cb('ok'); }
    run((v: string) => { console.log(v); });
  `);
  script(t, `
    function f(x: string): string; function f(x: number): number; function f(x: any): any { return typeof x === 'string' ? x + '!' : x * 2; } console.log(f('a'), f(4));
  `);
});

test('objects copied and merged property by property', t => {
  script(t, `
    function clone(x: any): any { if (x === null || typeof x !== 'object') return x; if (Array.isArray(x)) return x.map(clone); const o: any = {}; for (const k in x) o[k] = clone(x[k]); return o; }
    const a = { n: 1, l: [{ z: 2 }] }; const b = clone(a) as typeof a; b.l[0]!.z = 9; console.log(a.l[0]!.z, b.l[0]!.z);
  `);
  script(t, `
    function merge(a: any, b: any): any { const out: any = { ...a }; for (const k of Object.keys(b)) out[k] = typeof b[k] === 'object' && b[k] && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k]; return out; }
    console.log(JSON.stringify(merge({ a: { x: 1 }, k: 1 }, { a: { y: 2 }, l: [1] })));
  `);
  script(t, `
    function merge(a: any, b: any): any { const out = { ...a }; for (const k of Object.keys(b)) out[k] = typeof b[k] === 'object' && b[k] && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k]; return out; }
    console.log(JSON.stringify(merge({ a: { x: 1 }, k: 1 }, { a: { y: 2 }, l: [1] })));
  `);
  script(t, `
    function groupBy(rows: any[], key: string): any { return rows.reduce((acc: any, row: any) => { (acc[row[key]] = acc[row[key]] || []).push(row); return acc; }, {}); }
    const g = groupBy([{ t: 'a', n: 1 }, { t: 'b', n: 2 }, { t: 'a', n: 3 }], 't'); console.log(Object.keys(g).join(), g.a.length, JSON.stringify(g));
  `);
  script(t, `
    function extend(target: any, ...sources: any[]): any { for (const s of sources) for (const k in s) if (Object.prototype.hasOwnProperty.call(s, k)) target[k] = s[k]; return target; }
    console.log(JSON.stringify(extend({ a: 1 }, { b: 2 }, { a: 3, c: null })));
  `);
  script(t, `
    function parse(q: string): any { const out: any = {}; q.split('&').forEach(p => { const [k, v] = p.split('='); if (out[k!]) { if (!Array.isArray(out[k!])) out[k!] = [out[k!]]; out[k!].push(v); } else out[k!] = v; }); return out; }
    console.log(JSON.stringify(parse('a=1&b=2&a=3&a=4')));
  `);
});

test('Object.assign into a new object', t => {
  script(t, `
    function ext<T extends object, U extends object>(a: T, b: U): T & U { return Object.assign({}, a, b); }
    const x = ext({ a: 1 }, { b: 'z' }); console.log(x.a, x.b);
  `);
  script(t, `
    type Opts = { url: string; retries?: number };
    function request(opts: Opts, done: (err: Error | null, data?: any) => void): void { const o = Object.assign({ retries: 3 }, opts); if (!o.url) return done(new Error('no url')); done(null, { url: o.url, retries: o.retries }); }
    request({ url: '' }, (e, d) => console.log(e && e.message, d)); request({ url: 'u', retries: 1 }, (e, d) => { if (e) throw e; console.log(d.url, d.retries); });
  `);
  script(t, `
    interface P { a: number; b?: string } const base: P = { a: 1 }; const c = Object.assign({ b: 'd' }, base); console.log(c.b, c.a); const d = Object.assign({ a: 5, z: [1] }, base, { b: 'q' }); console.log(d.a, d.b, d.z);
    const defaults = { host: 'h', port: 80 }; function conf(o: Partial<typeof defaults>): typeof defaults { return Object.assign({}, defaults, o); } console.log(conf({ port: 1 }), defaults); const u: any = { k: 1 }; const w = Object.assign({ n: 2 }, u); console.log(w.k, w.n);
  `);
});

test('objects the console shows after a later argument changed them', t => {
  script(t, `
    const list = [1]; const o: any = { n: 1 }; function change(): number { list.push(2); o.n++; return list.length; } const rec = { a: 1 }; const bump = (): string => { rec.a++; return 'b'; };
    console.log('now %s', list, change(), rec, bump()); console.log(o, change(), o); [1].forEach(x => console.log(rec, bump(), x)); let v = { q: 1 }; console.log(v, (v = { q: 2 }).q, v);
  `);
  script(t, `
    class Node1<T> { next: Node1<T> | null = null; constructor(public v: T) {} } class List<T> { head: Node1<T> | null = null; size = 0; add(v: T): this { const n = new Node1(v); if (!this.head) this.head = n; else { let c = this.head; while (c.next) c = c.next; c.next = n; } this.size++; return this; } toArray(): T[] { const r: T[] = []; let c = this.head; while (c) { r.push(c.v); c = c.next; } return r; } }
    console.log(new List<number>().add(1).add(2).toArray(), new List<string>().add('x').size);
  `);
  script(t, `
    function tryParse(s: string): any { try { return JSON.parse(s); } catch (e: any) { return { error: e.message ? 'bad' : 'odd', name: e.name }; } } const r = tryParse('{x'); console.log(r.error, r.name, tryParse('[1]')[0]);
  `);
});

test('keys, choices and numbers held by any values', t => {
  script(t, `
    const d: any = { a: 1, 2: 'two' }; const k: any = 'a', n: any = 2; console.log(String(d[k]), String(d[n])); d[k] = 5; const sum: number = d.a; console.log(sum);
    const arr: any = [10, 20]; const i: any = 1; const q: number = arr[i]; console.log(q);
    const o: any = {}; const m: number[] = (o.list = o.list || [1]); (o.more = o.more || []).push(3); const len: number = (o.list || []).length; console.log(len, JSON.stringify(o)); const nested: any = o.zip || { a: 1 }; console.log(nested.a + 1);
  `);
  script(t, `
    const same = (xs: any[], y: any) => xs.filter(x => x === y || y === x).length; console.log(same([1, 'a', 1], 1)); const has = (xs: any[], ys: any[]) => xs.every(x => ys.includes(x)) && !xs.some(x => ys.lastIndexOf(x) > 5); console.log(has([1, 2], [2, 1]), has([3], []));
    for (const x of [1, 'b'] as any[]) console.log(x === 'b', ([1, 'b'] as any[]).indexOf(x));
  `);
  script(t, `
    const flat = (xs: any[]): any[] => xs.reduce((a, x) => a.concat(Array.isArray(x) ? flat(x) : x), []); console.log(flat([1, [2, [3, 4]], 5]).join());
    const uniq = (xs: any[]) => xs.filter((x, i) => xs.indexOf(x) === i); console.log(uniq([1, 1, 'a', 'a']).length); const sumBy = (xs: any[], f: (x: any) => number) => xs.reduce((s, x) => s + f(x), 0); console.log(sumBy([{ n: 1 }, { n: 4 }], x => x.n));
  `);
  script(t, `
    const tpl = (s: string, data: any): string => s.replace(/\\{(\\w+)\\}/g, (m, k) => data[k] !== undefined ? data[k] : m); console.log(tpl('hi {name} {zip} {n}', { name: 'bo', n: 4 }));
  `);
  script(t, `
    const fill = (s: string, d: any): string => s.replace(/\\$(\\w+)/g, (_, k) => d[k] || 'none'); console.log(fill('$a $b $c', { a: 1, b: 'x' }));
    const up = (s: string, d: any): string => s.replace(/\\$(\\w+)/g, function (all: string, k: string) { const v = d[k]; if (v == null) return all; return v; }); console.log(up('$a $b $c', { a: true, b: [1, 2] }));
    const num = 'a1b2'.replace(/\\d/g, d => (Number(d) * 2) as any); console.log(num); const look: any = { x: 1 }; console.log('xy'.replace(/[xy]/g, c => look[c]));
  `);
});

test('calls of any values the compiler cannot tell apart are refused', t => {
  const refused = (source, message) => {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, message);
  };
  refused(`
    const fns: any = { rest: (...n: number[]) => n.length, list: (n: number[]) => n.length };
    const r: number = fns.rest(1, 2), l: number = fns.list([1]); console.log(r, l);
  `, /may be a rest parameter/u);
  refused(`
    class P { pick<T>(x: T): T { return x; } }
    const p: any = new P(); console.log(p.pick(3));
  `, /may hold an object of P/u);
});

test('overloads of an implementation returning any, and a method of an instance held by unknown', t => compareStrings(t, `
function f(x: number): number; function f(x: string): string; function f(x: any): any { return x; }
export function overloads(): string { return String(f(1) + 1) + f('a').toUpperCase(); }
class A { constructor(private n: number) {} go(by: number) { this.n += by; return 'a' + this.n; } }
export function method(): string { const x: unknown = new A(2); return (x as any).go(3) + (x as any).go(1); }
`, ['overloads', 'method']));
