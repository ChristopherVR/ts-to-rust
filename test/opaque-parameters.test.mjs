// Function values called as functions of another type, and `never` parameters, which take a value
// nothing looks at until a function of its own type does (src/widening.mjs `conceal`).
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const EMITTER = `export type Unsubscribe = () => void;

export class Emitter<Events extends { [K in keyof Events]: unknown }> {
	private readonly listeners = new Map<keyof Events, Set<(payload: never) => void>>();

	on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): Unsubscribe {
		let set = this.listeners.get(event);
		if (!set) this.listeners.set(event, (set = new Set()));
		set.add(listener as (payload: never) => void);
		return () => this.off(event, listener);
	}

	off<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): void {
		this.listeners.get(event)?.delete(listener as (payload: never) => void);
	}

	emit<K extends keyof Events>(event: K, payload: Events[K]): void {
		for (const listener of [...(this.listeners.get(event) ?? [])]) {
			try {
				(listener as (payload: Events[K]) => void)(payload);
			} catch (error) {
				// A throwing subscriber must not break delivery; surface it asynchronously.
				queueMicrotask(() => {
					throw error;
				});
			}
		}
	}

	clear(): void {
		this.listeners.clear();
	}
}
`;
const LOOSE = { noUncheckedIndexedAccess: false };

test('an emitter passes its listeners what it is given', t => compareStrings(t, `
import { Emitter } from './emitter';
interface Doc { rev: number; tags: string[] }
interface Events { change: Doc; size: number; closed: undefined; names: string[]; maybe: string | null }
export function run(): string {
  const e = new Emitter<Events>(); const out: string[] = []; const doc: Doc = { rev: 1, tags: [] }; const names = ['a'];
  e.on('change', d => { d.rev++; d.tags.push('t' + d.rev); out.push(String(d === doc)); });
  e.on('change', d => { out.push(JSON.stringify(d)); });
  e.on('names', n => { n.push('b'); }); e.on('closed', () => { out.push('closed'); });
  const same = (n: number): void => { out.push('s' + n); }; e.on('size', same); e.on('size', same);
  e.on('maybe', m => { out.push(m === null ? 'null' : m); });
  e.emit('change', doc); e.emit('names', names); e.emit('closed', undefined); e.emit('size', 3); e.emit('maybe', null); e.emit('maybe', 'x');
  e.off('size', same); e.emit('size', 4); out.push(names.join(''), String(doc.rev), doc.tags.join());
  return out.join('|');
}
`, ['run'], { 'emitter.ts': EMITTER }));

test('an emitter in an async function passes its listeners what it is given', t => compareStrings(t, `
import { Emitter } from './emitter';
interface Doc { rev: number; tags: string[] }
interface Events { change: Doc; size: number; closed: undefined; names: string[]; maybe: string | null }
export async function run(): Promise<string> {
  const e = new Emitter<Events>(); const out: string[] = []; const doc: Doc = { rev: 1, tags: [] }; const names = ['a'];
  e.on('change', d => { d.rev++; d.tags.push('t' + d.rev); out.push(String(d === doc)); });
  e.on('change', d => { out.push(JSON.stringify(d)); });
  e.on('names', n => { n.push('b'); }); e.on('closed', () => { out.push('closed'); });
  const same = (n: number): void => { out.push('s' + n); }; e.on('size', same); e.on('size', same);
  e.on('maybe', m => { out.push(m === null ? 'null' : m); });
  e.emit('change', doc); e.emit('names', names); e.emit('closed', undefined); e.emit('size', 3); e.emit('maybe', null); e.emit('maybe', 'x');
  e.off('size', same); e.emit('size', 4); out.push(names.join(''), String(doc.rev), doc.tags.join());
  return out.join('|');
}
`, ['run'], { 'emitter.ts': EMITTER }, true));

test('an emitter passes errors, arrays of records and names', t => compareStrings(t, `
import { Emitter } from './emitter';
interface Doc { rev: number; tags: string[] }
export function run(): string { const out: string[] = []; const doc: Doc = { rev: 1, tags: ['z'] }; const e = new Emitter<{ peers: readonly { id: number }[]; error: Error; st: 'on' | 'off' }>(); e.on('peers', p => { out.push(p.map(x => x.id).join()); }); e.on('peers', p => { out.push(String(p.length)); }); e.on('error', x => { out.push(x.message + (x instanceof TypeError)); }); e.on('st', s => { out.push(s); }); const list = [{ id: 1 }, { id: 2 }]; e.emit('peers', list); e.emit('peers', list); e.emit('error', new TypeError('bad')); e.emit('st', 'on'); return out.join('|') + doc.rev; }
`, ['run'], { 'emitter.ts': EMITTER }));

test('listeners are added, removed and cleared while an emitter runs', t => compareStrings(t, `
import { Emitter } from './emitter';
interface Events { change: { path: string }; size: number }
export function run(): string {
  const e = new Emitter<Events>(); const out: string[] = [];
  const a = (p: { path: string }): void => { out.push('a' + p.path); };
  const stop = e.on('change', a); e.on('change', p => { out.push('b' + p.path); e.off('change', a); }); e.on('size', n => { out.push('n' + n * 2); });
  e.emit('change', { path: '1' }); e.emit('change', { path: '2' }); e.emit('size', 4); stop(); e.clear(); e.emit('size', 5);
  return out.join();
}
`, ['run'], { 'emitter.ts': EMITTER }));

test('tables of functions of never parameters are called as what they are', t => compareStrings(t, `
type Fn = (x: never) => unknown;
const table: Record<string, Fn> = { len: (s: string) => s.length, twice: (n: number) => n * 2, keys: (o: { a: number }) => { o.a++; return o; } };
interface Box { run?: Fn; name: string }
export function run(): string {
  const o = { a: 1 }; const box: Box = { run: (s: string) => s + '!', name: 'n' };
  const a = (table.len as (s: string) => number)('four'), b = (table['twice'] as (n: number) => number)(4), c = (table.keys as (o: { a: number }) => { a: number })(o);
  const g = table.twice as (n: number) => number;
  return [a, b, c.a, o.a, c === o, g(5), (box.run as (s: string) => string)('hey')].join('|');
}
`, ['run'], {}, false, LOOSE));

test('a function read from a Map is called through a cast, or throws when missing', t => compareStrings(t, `
type Handler = (arg: never) => void;
export function run(): string {
  const hs = new Map<string, Handler>(); const seen: string[] = [];
  hs.set('n', ((n: number) => { seen.push(typeof n + n); }) as Handler);
  try { (hs.get('n') as (s: number) => void)(3); (hs.get('zz') as (s: number) => void)(3); } catch (e) { seen.push((e as Error).name); }
  return seen.join('|');
}
`, ['run']));

test('a callee under a cast is evaluated before the arguments', t => compareStrings(t, `
type Handler = (arg: never) => void;
class K { constructor(readonly tag: string) {} act = (n: number): string => this.tag + n; }
export function run(): string {
  const log: string[] = []; const pick = (): Handler => { log.push('pick'); return ((n: number) => { log.push('run' + n); }) as Handler; };
  const arg = (): number => { log.push('arg'); return 1; };
  (pick() as (n: number) => void)(arg());
  const k = new K('k'); log.push((k.act as (n: number) => string)(2));
  return log.join('|');
}
`, ['run']));

test('a cast function value is kept in a local', t => compareStrings(t, `
class Em<Ev extends { [K in keyof Ev]: unknown }> {
  private readonly m = new Map<keyof Ev, Set<(p: never) => void>>();
  on<K extends keyof Ev>(e: K, f: (p: Ev[K]) => void): void { let s = this.m.get(e); if (!s) this.m.set(e, (s = new Set())); s.add(f as (p: never) => void); }
  emit<K extends keyof Ev>(e: K, p: Ev[K]): void { for (const f of [...(this.m.get(e) ?? [])]) { const g = f as (p: Ev[K]) => void; g(p); } }
}
interface A { change: { path: string }; size: number }
export function run(): string { const e = new Em<A>(); let o = ''; e.on('change', p => { o += p.path; }); e.on('size', n => { o += n * 2; }); e.emit('change', { path: 'x' }); e.emit('size', 3); return o; }
`, ['run']));

test('generic handlers of several types share one list', t => compareStrings(t, `
type Handler = (arg: never) => void;
class Bus { private readonly all: Handler[] = []; add<T>(f: (x: T) => void): void { this.all.push(f as Handler); } fire<T>(x: T): number { let n = 0; for (const h of this.all) { const g = h as (x: T) => void; g(x); n++; } return n; } }
const plain = (n: number): string => 'p' + n;
export function run(): string {
  const bus = new Bus(); let sum = 0; bus.add((n: number) => { sum += n; }); bus.fire(4); bus.fire(5);
  const f: (n: number) => string = plain; const m = new Map<string, () => number>([['a', () => 7]]); const h = m.get('a') as () => number;
  return [sum, f(2), h()].join('|');
}
`, ['run']));

test('a listener taking unknown sees the value as what it is', t => compareStrings(t, `
type Handler = (arg: never) => void;
export function run(): string {
  const hs: Handler[] = []; const seen: string[] = [];
  hs.push(((n: number) => { seen.push('n' + n); }) as Handler); hs.push(((n: unknown) => { seen.push(typeof n + String(n)); }) as Handler);
  for (const h of hs) (h as (n: number) => void)(3);
  return seen.join('|');
}
`, ['run']));
