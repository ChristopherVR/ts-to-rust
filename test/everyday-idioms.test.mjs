// Forms that application code uses every day.
import assert from 'node:assert/strict';
import test from 'node:test';
import { script } from './support/script.mjs';

test('a list is made and filled in one statement', t => {
  const rust = script(t, `
    interface Task { title: string; tags: string[] }
    const groups: Record<string, Task[]> = {}; const counts = new Map<string, number>();
    const at = { n: 0 }; const key = (): string => 'k' + at.n++ % 2;
    for (const task of [{ title: 'a', tags: ['x', 'y'] }, { title: 'b', tags: ['x'] }]) for (const tag of task.tags) (groups[tag] ||= []).push(task);
    const odd: Record<string, number[]> = {};
    for (const n of [1, 2, 3]) { (odd[n % 2 ? 'odd' : 'even'] ??= []).push(n, n * 2); if (n > 1) (odd['big'] ||= []).push(n); }
    (odd[key()] ??= []).push(1); (odd[key()] ??= []).push(2);
    console.log(Object.entries(groups).map(([k, v]) => k + ':' + v.map(x => x.title).join('/')), odd, at.n, counts.size);
  `);
  assert.ok(rust);
});

test('members of enums are keys of object literals', t => {
  script(t, `
    enum Level { Low, High } enum Way { Up = 'UP', Down = 'DOWN' } const enum Mode { Fast = 'fast' }
    const names: Record<Level, string> = { [Level.Low]: 'low', [Level.High]: 'high' };
    const steps: { [K in Way]: [number, number] } = { [Way.Up]: [0, -1], [Way.Down]: [0, 1] };
    const costs: Record<Mode, number> = { [Mode.Fast]: 3 };
    function called(level: Level): string { return names[level]; }
    console.log(called(Level.High), steps[Way.Up][1], costs[Mode.Fast], names, Object.keys(steps));
    const byNumber: Record<number, string> = { 5: 'a', 2: 'b' }; console.log(byNumber);
  `);
});

test('a result that is either a value or an error is made by helpers', t => {
  script(t, `
    type Result<T, E = Error> = { ok: true; value: T } | { ok: false; error: E };
    const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
    const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
    function parse(s: string): Result<number, string> { const n = Number(s); return Number.isNaN(n) ? err(\`bad \${s}\`) : ok(n); }
    function all<T, E>(results: Result<T, E>[]): Result<T[], E> {
      const out: T[] = []; for (const r of results) { if (!r.ok) return r; out.push(r.value); } return ok(out);
    }
    for (const list of [['1', '2'], ['1', 'z']]) { const r = all(list.map(parse)); console.log(r.ok ? r.value.join() : r.error); }
  `);
});

test('files of JSON are read, changed and written with their type', t => {
  script(t, `
    import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
    import { basename, extname, join } from 'node:path'; import { tmpdir } from 'node:os';
    interface Config { name: string; size?: number }
    const dir = mkdtempSync(join(tmpdir(), 'idioms-')); const file = join(dir, 'a.json');
    const save = (c: Config): void => writeFileSync(file, JSON.stringify(c, null, 2));
    const load = (): Config => JSON.parse(readFileSync(file, 'utf8')) as Config;
    save({ name: 'x', size: 1 }); const config = load(); config.size = (config.size ?? 0) + 1; save(config);
    console.log(load(), basename(file, extname(file)), existsSync(file));
    let n = 0; const bump = (): number => { config.size = ++n; return n; };
    console.log(config, bump(), config.size);
    rmSync(dir, { recursive: true }); console.log(existsSync(dir));
  `);
});

test('bigints are constants of a module and follow text in the console', t => {
  script(t, `
    const a = 5n, b = -3n, big = 2n ** 64n, c = -(a + b) * 2n, d = 7n / 2n % 2n, e = 1n << 70n;
    const area = (): bigint => a * b;
    console.log(a + 1n, area(), [a], a > b, big, c, d, e, big.toString(16));
    const word = [...'hello'].sort().join(''); console.log(word, a, { a });
    const show = (text: string): void => console.log(text, a); show('x'); show('%d!'); show('%s!');
  `);
});

test('a default that only a value outside its type reaches gives that value back', t => {
  script(t, `
    type Action = { type: 'start' } | { type: 'finish'; result: number } | { type: 'reset' };
    interface State { name: string; results: readonly number[] } const initial: State = { name: 'idle', results: [] };
    function reduce(s: State = initial, a: Action): State {
      switch (a.type) {
        case 'start': return { ...s, name: 'busy' };
        case 'finish': return { name: 'done', results: [...s.results, a.result] };
        case 'reset': return initial;
        default: { const rest: never = a; return rest; }
      }
    }
    const actions: Action[] = [{ type: 'start' }, { type: 'finish', result: 3 }];
    console.log(actions.reduce(reduce, initial), reduce(undefined, { type: 'reset' }) === initial);
  `);
});

test('strings and numbers are put in order as JavaScript compares them', t => {
  script(t, `
    type Value = string | number; interface Row { key: Value; n: number }
    const rows: Row[] = [{ key: 'b', n: 1 }, { key: 10, n: 2 }, { key: 'a', n: 3 }, { key: 9, n: 4 }, { key: '5', n: 5 }];
    const out: string[] = [];
    for (const a of rows) for (const b of rows) { if (a.key < b.key) out.push(a.n + '<' + b.n); if (a.key >= b.key) out.push(a.n + '>=' + b.n); }
    console.log(out.join());
    const sortBy = <T>(xs: T[], ...fs: ((x: T) => Value)[]): T[] => [...xs].sort((a, b) => {
      for (const f of fs) { const x = f(a), y = f(b); if (x < y) return -1; if (x > y) return 1; } return 0;
    });
    console.log(sortBy(rows, r => r.n % 2, r => -r.n).map(r => r.n));
  `);
});

test('filter and find keep what a type guard proves of records and pairs', t => {
  const rust = script(t, `
    interface Item { id: number; note?: string } interface Noted extends Item { note: string }
    const isNoted = (e: Item): e is Noted => e.note !== undefined;
    function notes(items: readonly Item[]): string { return items.filter(isNoted).map(b => b.note.toUpperCase() + b.id).join(); }
    function last(items: readonly Item[]): Noted | undefined { return items.find(isNoted); }
    console.log(notes([{ id: 1 }, { id: 2, note: 'q' }]), last([{ id: 1, note: 'z' }, { id: 3 }]), last([]));
    const pairs = Object.entries({ a: 1, b: undefined } as Record<string, number | undefined>).filter((p): p is [string, number] => p[1] !== undefined);
    console.log(pairs.map(([k, v]) => k + v.toFixed(1)));
    const texts: (readonly [string, string | null])[] = [['x', null], ['y', 'q']];
    const full = texts.filter((e): e is readonly [string, string] => e[1] !== null); console.log(full.map(e => e.join(':')), full.length);
  `);
  assert.doesNotMatch(rust, /Vec<::core::primitive::u16>/u);
});

test('a list is printed before a value a getter gives', t => {
  script(t, `
    class Signal {
      #value: number; #listeners = new Set<(n: number) => void>(); constructor(v: number) { this.#value = v; }
      get value(): number { return this.#value; }
      set value(v: number) { if (v === this.#value) return; this.#value = v; for (const l of this.#listeners) l(v); }
      subscribe(l: (n: number) => void): () => void { this.#listeners.add(l); l(this.#value); return () => { this.#listeners.delete(l); }; }
    }
    const signal = new Signal(1); const seen: number[] = []; const off = signal.subscribe(n => seen.push(n));
    signal.value++; signal.value += 3; off(); signal.value = 0; console.log(seen, signal.value);
  `);
});

test('a handler for each type of event takes events of that type', t => {
  script(t, `
    type Event1 = { t: 'key'; code: string } | { t: 'click'; x: number; y: number };
    const handlers: { [K in Event1['t']]: (e: Extract<Event1, { t: K }>) => string } = { key: e => 'key ' + e.code, click: ({ x, y }) => \`click \${x},\${y}\` };
    const run = (e: Event1): string => e.t === 'key' ? handlers.key(e) : handlers.click(e);
    console.log(run({ t: 'key', code: 'A' }), run({ t: 'click', x: 1, y: 2 }));
    const names: { [K in 'a' | 'b']: (s: string) => string } = { a: s => 'k' + s, b: s => 'n' + s };
    const pick = (k: 'a' | 'b'): string => names[k](k); console.log(pick('a'), pick('b'));
  `);
});

test('what is missing is made where it is first asked for', t => {
  script(t, `
    const hooks: Record<string, number[]> = {};
    function add(n: string, v: number): number[] { const list = hooks[n] ?? (hooks[n] = []); list.push(v); return list; }
    add('a', 1); console.log(add('a', 2), hooks);
    const lines = new Map<string, string[]>();
    const at = (k: string): string[] => { let list = lines.get(k); if (!list) lines.set(k, list = []); return list; };
    at('x').push('1'); at('x').push('2'); console.log(lines);
    let cached: number | undefined; const once = (): number => cached ?? (cached = Math.sqrt(16)); console.log(once(), once(), cached);
    class Hooks {
      private all: Record<string, Array<(s: string) => string>> = {};
      on(n: string, f: (s: string) => string): void { const list = this.all[n] ||= []; list.push(f); }
      run(n: string, s: string): string { return (this.all[n] ?? []).reduce((v, f) => f(v), s); }
    }
    const h = new Hooks(); h.on('t', s => s + '!'); h.on('t', s => s.toUpperCase()); console.log(h.run('t', 'x'), h.run('q', 'y'));
  `);
});

test('pick and omit with written keys make plain objects', t => {
  const rust = script(t, `
    const pick = <T extends object, K extends keyof T>(o: T, ks: readonly K[]): Pick<T, K> => ks.reduce((r, k) => { r[k] = o[k]; return r; }, {} as Pick<T, K>);
    function some<T extends object, K extends keyof T>(o: T, ...ks: K[]): Pick<T, K> { return Object.fromEntries(ks.map(k => [k, o[k]])) as Pick<T, K>; }
    function omit<T extends object, K extends keyof T>(o: T, ks: readonly K[]): Omit<T, K> { const r = { ...o }; for (const k of ks) delete r[k]; return r; }
    function without<T extends object, K extends keyof T>(o: T, k: K): Omit<T, K> { const { [k]: _, ...rest } = o; return rest; }
    interface User { id: number; name: string; pw?: string; tags: string[] }
    const users: User[] = [{ id: 1, name: 'n', pw: 's', tags: ['a'] }, { id: 2, name: 'm', tags: [] }];
    for (const u of users) console.log(pick(u, ['name', 'pw']), omit(u, ['pw', 'tags']), JSON.stringify(pick(u, ['pw'])), some(u, 'tags', 'id'));
    console.log(omit(users[1]!, ['pw', 'tags']), omit(users[0]!, ['id']), without(users[0]!, 'pw'));
    const key = 'name' as const; const { [key]: gone, ...rest } = users[0]!; console.log(gone, rest);
  `);
  assert.match(rust, /fn omit_pw_tags\(from: &User\)/u);
  assert.doesNotMatch(rust, /this code does not run/u);
});

test('a record a type guard proves of a narrower type is converted to it', t => {
  const rust = script(t, `
    interface Item { id: number; note?: string } interface Noted extends Item { note: string }
    const isNoted = (a: Item): a is Noted => a.note !== undefined;
    function f(a: Item): string { if (isNoted(a)) { const b: Noted = a; return b.note.toUpperCase() + b.id; } return 'none' + a.id; }
    console.log(f({ id: 1, note: 'x' }), f({ id: 2 }));
  `);
  assert.match(rust, /fn f\(a: &Item\)/u);
});

test('module constants with an assertion keep their value', t => {
  script(t, `
    const a = ('pw') as const; const b = <const>'x'; const c = 3 as const; const d = 'q' satisfies string; const e = -2 as number; const f = true as boolean;
    console.log(a, b, c, d, e, f);
  `);
});

test('sorting is one call, and callbacks of forEach are left with continue', t => {
  const rust = script(t, `
    interface P { name: string; age: number; tags: string[] }
    const people: P[] = [{ name: 'b', age: 3, tags: [] }, { name: 'a', age: 3, tags: ['x'] }, { name: 'c', age: 1, tags: [] }];
    const byAge = (x: P, y: P): number => x.age - y.age || (x.name < y.name ? -1 : 1);
    console.log([...people].sort(byAge).map(p => p.name), [3, 1, 2].sort((a, b) => b - a), [3, NaN, 1].sort((a, b) => a - b), [1, 2, 3].sort(() => 0));
    people.sort((x, y) => { if (x.age !== y.age) return y.age - x.age; for (const t of x.tags) if (t === 'x') return -1; return 1; });
    console.log(people.map(p => p.name).join(), new Float64Array([3, 1, 2]).sort((a, b) => b - a), new Uint8Array([3, 1, 2]).sort());
    try { [2, 1].sort((a, b) => { if (a < 5) throw new RangeError('no ' + a + b); return 0; }); } catch (e) { console.log((e as Error).message); }
    const log: string[] = []; [5, 2, 9, 1].sort((a, b) => { log.push(a + ':' + b); return a - b; }); console.log(log.join(' '));
    people.forEach(p => { for (const t of p.tags) { if (t === 'x') return; } log.push(p.name); }); console.log(log.length);
    people.forEach((p, i) => { if (p.age === 1) return; log.push(p.name + i); }); new Map([['a', 1], ['b', 2]]).forEach((v, k) => { if (v === 1) return; log.push(k); });
    console.log(log.slice(-3));
  `);
  assert.match(rust, /sorted_by\(vec!\[3\.0, 1\.0, 2\.0\], \|&a, &b\| b - a\)/u);
  assert.match(rust, /if p\.age == 1\.0 \{\s*continue;/u);
});

test('a switch compares a property where it is, and a known power is written as one', t => {
  const rust = script(t, `
    type Shape = { kind: 'circle'; r: number } | { kind: 'rect'; w: number; h: number };
    const area = (s: Shape): number => { switch (s.kind) { case 'circle': return Math.PI * s.r ** 2; case 'rect': return s.w * s.h; } };
    console.log(([{ kind: 'circle', r: 1 }, { kind: 'rect', w: 2, h: 3 }] as Shape[]).map(area));
    for (const x of [3, -0, 0.25, Infinity, NaN, -2]) console.log(x ** 2, (x + 1) ** 3, x ** 0.5, x ** -1, 2 ** x, x ** 0, Math.pow(x, 2));
    let s = { k: 'a', n: 1 };
    switch (s.k) { case 'a': s = { k: 'b', n: 2 }; console.log(s.k); break; case 'b': console.log('no'); }
    switch (s.n) { case 1: console.log(1); case 2: s = { k: 'z', n: 4 }; console.log('two'); case 4: console.log('four'); break; default: console.log('d'); }
  `);
  assert.match(rust, /match s \{\s*Shape::Circle \{ r \} => \{\s*PI \* \{?[^;]*\*r \* \*r/u);
});

test('sections of a dictionary are made where they are first assigned', t => {
  script(t, `
    function parse(src: string): Record<string, Record<string, string>> {
      const out: Record<string, Record<string, string>> = {}; let section = 'default';
      for (const raw of src.split(/\\r?\\n/)) {
        const line = raw.trim(); if (!line || line.startsWith(';')) continue;
        const head = /^\\[(.+)\\]$/.exec(line); if (head) { section = head[1]!; out[section] ??= {}; continue; }
        const [k, ...v] = line.split('='); (out[section] ??= {})[k!.trim()] = v.join('=').trim();
      }
      return out;
    }
    console.log(parse('a=1\\n[x]\\nb = 2=3\\n; c\\n[y]\\n'), JSON.stringify(parse('[q]\\nz=1')));
  `);
});

test('a union a string tells apart is an enum, with its comments', t => {
  const rust = script(t, `
    /** A shape on the page. */
    type Shape = Circle | Rect | { kind: 'DOT_MARK'; id: string };
    /** A round one. */
    interface Circle {
      kind: 'circle'; id: string;
      /** Its radius, in points. */
      outerRadius: number;
    }
    interface Rect { kind: 'rect'; id: string; w: number; h: number; label?: string }
    const area = (s: Shape): number => { switch (s.kind) { case 'circle': return 3 * s.outerRadius; case 'rect': return s.w * s.h; case 'DOT_MARK': return 0; } };
    const wide = (s: Shape): boolean => s.kind === 'rect' && s.w > s.h || s.kind === 'circle' && s.outerRadius > 10;
    function label(s: Shape): string { if (s.kind === 'rect') return s.label ?? s.id; return s.kind + ':' + s.id; }
    function grow(s: Shape, by: number): Shape { if (s.kind === 'rect') return { ...s, w: s.w + by }; return s; }
    const round: Circle = { kind: 'circle', id: 'c', outerRadius: 11 };
    const all: Shape[] = [round, { kind: 'rect', id: 'r', w: 3, h: 2, label: 'big' }, { kind: 'rect', id: 'q', w: 1, h: 2 }, { kind: 'DOT_MARK', id: 'd' }];
    console.log(all.map(area).join(), all.map(wide).join(), all.map(label).join(), all.map(s => grow(s, 2)).map(area).join());
    const rest = all.filter(s => s.kind !== 'circle'), rects = all.filter(s => s.kind === 'rect');
    console.log(rest.length, rest.map(s => s.kind + s.id).join(), rects.map(r => r.w + (r.label ?? '-')).join(), all.find(s => s.kind === 'rect')?.w);
    let held: Shape = all[0]!; for (const s of all) if (s.kind === held.kind) held = s; console.log(held.id, held.kind === 'circle' ? held.outerRadius : 'none');
  `);
  assert.match(rust, /\/\/\/ A shape on the page\.\s*#\[derive\(Clone, Debug, PartialEq\)\]\s*pub enum Shape/u);
  assert.match(rust, /\/\/\/ A round one\.\s*Circle \{[^}]*\/\/\/ Its radius, in points\.\s*outer_radius: f64/u);
  assert.match(rust, /Shape::DotMark \{ \.\. \} => /u);
  assert.match(rust, /matches!\(s, Shape::Rect \{ w, h, \.\. \} if \*w > \*h\)/u);
});

test('a union a boolean tells apart is an enum', t => {
  const rust = script(t, `
    type Result<T> = { ok: true; value: T } | { ok: false; error: string; code?: number };
    type Step = { done: false; next: number } | { done: true };
    const parse = (s: string): Result<number> => { const n = Number(s); return Number.isNaN(n) ? { ok: false, error: 'bad ' + s } : { ok: true, value: n }; };
    const names = (s: string): Result<string[]> => s ? { ok: true, value: s.split(',') } : { ok: false, error: 'empty', code: 4 };
    for (const s of ['1', 'x']) { const r = parse(s); if (r.ok) console.log(r.value + 1); else console.log(r.error); }
    function both(a: string, b: string): Result<number> {
      const x = parse(a); if (!x.ok) return x;
      const y = parse(b); if (y.ok === false) return { ok: false, error: y.error + '!', code: 2 };
      return { ok: true, value: x.value * y.value };
    }
    for (const [a, b] of [['2', '3'], ['q', '1'], ['1', 'w']] as const) { const r = both(a, b); console.log(r.ok, r.ok ? r.value : (r.error + (r.code ?? '-'))); }
    const step = (n: number): Step => n > 2 ? { done: true } : { done: false, next: n + 1 };
    let at = step(0), guard = 0; while (!at.done && guard++ < 9) at = step(at.next); console.log(guard, at.done);
    console.log(['a,b', ''].map(names).filter(r => r.ok).map(r => r.value.length).join(), ['a,b', ''].map(names).map(r => r.ok ? r.value.join('+') : r.error).join());
    type Same = { k: 'a'; x: number } | { k: 'a'; y: string } | { k: 'b' };
    const same: Same[] = [{ k: 'a', x: 1 }, { k: 'a', y: 'z' }, { k: 'b' }]; console.log(same.map(s => s.k === 'a' ? ('x' in s ? s.x : s.y) : 'b').join());
  `);
  assert.match(rust, /pub enum Step \{\s*NotDone \{\s*next: f64,?\s*\},\s*Done,\s*\}/u);
  assert.match(rust, /if let Result::Err \{ error, \.\. \} = &y/u);
});

test('a union of strings is an enum where nothing else can reach it', t => {
  const rust = script(t, `
    enum Color { Red = 'red', Blue = 'blue' }
    /** Which way. */
    type Dir = 'up' | 'down' | 'left-side';
    type Level = 'low' | 'high' | '2x' | '';
    interface Move { dir: Dir; color: Color; by: number }
    const flip = (d: Dir): Dir => d === 'up' ? 'down' : d === 'down' ? 'up' : d;
    const next = (c: Color): Color => c === Color.Red ? Color.Blue : Color.Red;
    const strict = (n: number): Level => n > 2 ? 'high' : n > 1 ? '2x' : n > 0 ? 'low' : '';
    const moves: Move[] = [{ dir: 'up', color: Color.Red, by: 1 }, { dir: 'left-side', color: next(Color.Red), by: 2 }];
    for (const m of moves) {
      switch (m.dir) { case 'up': console.log('U', m.by); break; case 'down': console.log('D'); break; default: console.log('other', m.dir, m.color); }
    }
    const count: Record<Dir, number> = { up: 0, down: 0, 'left-side': 0 }; for (const m of moves) count[m.dir] += m.by;
    console.log(moves.map(m => flip(m.dir)).join(), flip('down').length, count.up, count['left-side']);
    console.log(strict(2) === strict(2), strict(1) < strict(3), strict(0) === '', strict(3).toUpperCase(), [strict(1)].includes('low'));
    type Edge = 'border-left' | 'border-right' | 'border-top';
    const edge = (n: number): Edge => n > 1 ? 'border-left' : n > 0 ? 'border-top' : 'border-right'; console.log([0, 1, 2].map(n => edge(n)).join());
  `);
  assert.match(rust, /\/\/\/ Which way\.\n(?:#\[[^\n]*\]\n)*pub enum Dir \{\s*Up,\s*Down,\s*LeftSide,\s*\}/u);
  assert.match(rust, /fn flip\(d: &Dir\) -> Dir/u);
  assert.match(rust, /pub dir: Dir,/u);
  assert.match(rust, /pub enum Color \{\s*Red,\s*Blue,\s*\}/u);
});

test('a union of strings that an assertion can give any string stays text', t => {
  const rust = script(t, `
    type Level = 'low' | 'high';
    const loose = (s: string): Level => s as Level;
    const label = (level: Level): string => { const same = level; const up = [1, 2].map(level => level + 1).join(); return same + up; };
    const own = (level: Level): boolean => level === 'low';
    console.log(loose('zzz'), label(loose('q')), label('low'), own('low'), own('high'));
    interface Saved { level: Level; w: number } const saved: Saved = { level: 'low', w: 1 }; console.log(JSON.stringify(saved), saved);
    const pick = (level: Level): Level => level; const all: Level[] = ['low', 'high']; console.log(all.map(pick).join(), all.map(x => pick(x)).join());
  `);
  assert.match(rust, /fn label\(level: &Vec<u16>\)/u);
  assert.match(rust, /fn own\(level: &Level\) -> bool/u);
});

test('a union of strings that may be missing, has a default or is assigned again is an enum', t => {
  const rust = script(t, `
    type Mode = 'a' | 'b'; type Side = 'left' | 'right' | '';
    interface Box { side?: Side; mode: Mode | null; tag?: Mode }
    const boxes: Box[] = [{ mode: 'a' }, { side: '', mode: null, tag: 'b' }, { side: 'left', mode: 'b', tag: 'a' }];
    const own = (b: Box): boolean => b.mode === 'a';
    const known = (b: Box): Mode => b.tag ?? b.mode ?? 'a';
    for (const b of boxes) {
      console.log(b.side ? 'set' : 'unset', b.side === undefined, b.side === '', b.mode === null, own(b), b.mode ?? 'x', b.tag ? b.tag.length : 0, b.tag !== 'a', 'tag' in b, known(b));
      const { tag, side } = b; console.log(tag, side, !tag, Object.keys(b).join());
    }
    function swap(a: Mode, b: Mode = 'b'): Mode { let x: Mode = a, y: Mode = b; for (let i = 0; i < 3; i++) { const t = x; x = y; y = t; } return x; }
    console.log(swap('a'), swap('b'), swap('b', 'a'));
    function opt(a?: Mode, b: Mode = 'b', c?: Mode | null): string { return a + '-' + b + '-' + c + (a === b) + (c === a); }
    console.log(opt(), opt('a'), opt('b', undefined, null), opt(undefined, 'a', 'a'));
    function late(n: number): Mode { let m: Mode; if (n > 1) m = 'a'; else m = 'b'; return m; } console.log(late(1), late(2));
    function checked(n: number): Mode { if (n) throw new Error('x'); return 'a'; } try { checked(0); checked(1); } catch { console.log('c', checked(0)); }
  `);
  assert.match(rust, /matches!\(b\.mode, Some\(Mode::A\)\)/u);
  assert.match(rust, /pub side: Option<Side>,/u);
  assert.match(rust, /fn swap\(a: &Mode, b: Option<Mode>\) -> Mode/u);
  assert.match(rust, /fn late\(n: f64\) -> Mode/u);
});

test('an enum whose strings only its own methods name has the macro they use', t => {
  const rust = script(t, `
    type Axis = 'horizontal' | 'vertical'; const size = (axis: Axis): number => axis.length;
    const axes = process.argv.length > 99 ? 1 : 2; console.log(size(axes > 1 ? 'vertical' : 'horizontal'));
  `);
  assert.match(rust, /Self::Vertical => js!\("vertical"\)/u);
});

test('nothing follows a switch that returns for every case, where the function may return undefined', t => {
  const rust = script(t, `
    type Script = 'latin' | 'symbol'; interface Fonts { latin?: string; symbol?: string }
    function pick(script: Script, fonts: Fonts): string | undefined { switch (script) { case 'latin': return fonts.latin; case 'symbol': return fonts.symbol || fonts.latin; } }
    function maybe(script: Script, n: number): number | undefined { switch (script) { case 'latin': if (n > 1) return 1; break; case 'symbol': return 2; } }
    function last(script: Script): number | undefined { try { switch (script) { case 'latin': return 1; case 'symbol': throw new Error('s'); } } catch { return 3; } finally { console.log('f'); } }
    function wide(text: string): number | undefined { const script = text as Script; switch (script) { case 'latin': return 1; case 'symbol': return 2; } }
    type Shape = { kind: 'a'; n: number } | { kind: 'b'; s: string };
    function len(shape: Shape): number | undefined { switch (shape.kind) { case 'a': return shape.n; case 'b': return shape.s.length; } }
    async function later(script: Script): Promise<number | undefined> { switch (script) { case 'latin': return 1; case 'symbol': return undefined; } }
    console.log(pick('latin', { latin: 'x' }), pick('symbol', {}), pick('symbol', { symbol: 'q' }), maybe('latin', 1), maybe('latin', 2), maybe('symbol', 0));
    console.log(last('latin'), last('symbol'), wide('latin'), wide('other'), len({ kind: 'a', n: 2 }), len({ kind: 'b', s: 'abc' }));
    later('latin').then(async one => console.log(one, await later('symbol')));
  `);
  const body = rust.slice(rust.indexOf('fn pick(')).split('\n}')[0];
  assert.doesNotMatch(body, /\n {4}None/u);
});

test('the console shows objects without a prototype, null fields and absent properties as Node.js does', t => {
  script(t, `
    const made: Record<string, number> = Object.create(null); made.a = 1; console.log(made); console.log(/(?<y>\\d+)/.exec('a12')?.groups);
    const plain: Record<string, number> = { q: 1 }; console.log(plain);
    type Page<T, M = null> = { items: T[]; next: number | null; meta: M };
    function mapPage<A, B, M>(p: Page<A, M>, f: (a: A) => B): Page<B, M> { return { ...p, items: p.items.map(f) }; }
    const page: Page<number> = { items: [1], next: 2, meta: null }; console.log(mapPage(page, n => '#' + n), page);
    type Item = { id: number } & { tags: string[] }; type Noted = Item & { note?: string };
    const it: Item = { id: 1, tags: ['a'] }; const count = (item: { tags: string[] }): number => item.tags.length; console.log(it, count(it));
    const two: Noted = { ...it, id: 2 }; two.note = 'n'; two.tags.push('b'); const all: Item[] = [it, two]; console.log(all, it);
  `);
});

test('number keys, always-empty types and empty arrays beside filled ones match Node.js', t => {
  const rust = script(t, `
    const byId: Record<number, string> = { 2: 'two', 1: 'one' }; byId[10] = 'ten'; console.log(byId[2], byId[7], 10 in byId, 11 in byId, Object.keys(byId), byId);
    class Rows { cells: Record<number, string> = {}; put(n: number, s: string): void { this.cells[n] = s; } }
    const rows = new Rows(); rows.put(3, 'c'); rows.put(1, 'a'); console.log(Object.keys(rows.cells), rows.cells[3]);
    const none: never[] = []; const empty: Record<string, never> = {}; console.log(none, none.length, empty, JSON.stringify({ none, empty }));
    type Outcome = { ok: true; items: number[] } | { ok: false; items: never[] };
    const all: Outcome[] = [{ ok: true, items: [1] }, { ok: false, items: [] }]; console.log(all.map(one => one.items.length), all, all.flatMap(one => one.items));
    const graph = [{ id: 1, next: [2] }, { id: 2, next: [] }]; console.log(graph.map(node => node.next.length), graph);
    const tree = { children: [{ name: 'a', meta: { tags: ['x'] } }, { name: 'c', meta: { tags: [] } }] }; console.log(tree.children.map(one => one.meta.tags.length), JSON.stringify(tree));
  `);
  assert.doesNotMatch(rust, /mod __tsr_dyn/u);
});

test('an array read later under another name is not moved into an object', t => {
  script(t, `
    const xs = [1]; const two = (): number => 2; console.log(xs, two(), JSON.stringify({ xs }));
    function count(list: number[]): string { const ys = list.map(x => x + 1); const again = ys; const text = JSON.stringify({ ys }); return again.length + text; }
    console.log(count([1, 2]));
  `);
});

test('copies with changed fields read in order, without locals for what is copied', t => {
  const rust = script(t, `
interface Run { text: string; bold?: boolean; tags: string[]; image?: { alt: string } | undefined }
let calls = 0;
function label(alt: string): string { calls++; return alt + calls; }
function copy(run: Run): Run { return { ...run, image: run.image ? { ...run.image, alt: label(run.image.alt) } : undefined }; }
function mapped(runs: Run[], f: (s: string) => string): Run[] { return runs.map(run => ({ ...run, text: f(run.text) })); }
function second(run: Run): Run { return { ...run, text: label('a'), tags: [label('b')] }; }
const r: Run = { text: 'a', tags: ['x'], image: { alt: 'b' } };
console.log(JSON.stringify([copy(r), mapped([r], s => s + s), second(r)]), calls);
`);
  assert.doesNotMatch(rust, /\{ let property\d+ = [\w.()]+;\s*\{/u);
  assert.match(rust, /bold: run\.bold\(\), tags: run\.tags\(\), image: run\.image\(\), text: f\(/u);
});

test('an object put in a list beside a list of its type is shared from the start', t => {
  script(t, `
interface Run { text: string; tags: string[] }
function renamed(run: Run): Run { return { ...run, text: 'z' }; }
function tags(run: Run): string[] { return run.tags; }
const r: Run = { text: 'a', tags: ['x'] };
console.log(JSON.stringify([r, [renamed(r)]]), tags(r).length);
`);
});

test('enums of unions are lent, copied in depth and named without acronyms', t => {
  const rust = script(t, `
type Effect = { kind: 'glow'; radius: number; color?: { v: string; mods: string[] } } | { kind: 'soft'; radius: number } | { kind: 'blur'; names: string[]; zone: 'UTC' | 'local' };
interface Shape { id: number; effects: Effect[]; main?: Effect }
function size(text: string, sizes: Map<string, number>): number { if (text === '') return 0; return sizes.get(text) ?? text.length; }
type Cmd = { kind: 'move'; x: string; y: string } | { kind: 'close' };
function draw(cmds: Cmd[], sizes: Map<string, number>): string {
  const out: string[] = [];
  for (const cmd of cmds) { switch (cmd.kind) { case 'move': { const x = size(cmd.x, sizes), y = size(cmd.y, sizes); out.push('M ' + x + ' ' + y); break; } case 'close': out.push('Z'); } }
  return out.join(' ');
}
const s: Shape = { id: 1, effects: [{ kind: 'glow', radius: 2, color: { v: 'red', mods: ['a'] } }, { kind: 'soft', radius: 1 }], main: { kind: 'blur', names: ['q'], zone: 'UTC' } };
const t = structuredClone(s); t.id = 9;
for (const e of t.effects) if (e.kind === 'glow' && e.color) { e.color.mods.push('b'); e.color.v = 'blue'; }
for (const shape of [s, t]) for (const e of shape.effects) if (e.kind === 'glow') console.log(shape.id, e.radius, e.color?.v, e.color?.mods.join());
if (t.main?.kind === 'blur') console.log(t.main.names.length, t.main.zone === 'UTC');
console.log(draw([{ kind: 'move', x: 'a', y: 'bcd' }, { kind: 'close' }], new Map([['a', 7]])));
`);
  assert.match(rust, /\bUtc\b/u);
});

test('a function type that takes unknown has its runtime where nothing calls it', t => {
  script(t, `
interface Limits { size: number; createOpenError?: (cause: unknown) => Error }
function size(l: Limits): number { return l.size; }
console.log(size({ size: 3 }));
`);
});

test('a variant may hold undefined where one instance of its generic union says so', t => {
  script(t, `
type Res<T> = { ok: true; value: T } | { ok: false; error: string };
function good<T>(value: T): Res<T> { return { ok: true, value }; }
function inner(n: number): Res<number> { return n < 0 ? { ok: false, error: 'neg' } : good(n); }
function maybe(n: number): Res<number | undefined> { return n > 1 ? good<number | undefined>(undefined) : n > 0 ? { ok: true, value: undefined } : inner(n); }
function show(r: Res<number | undefined>): string { return r.ok ? 'v' + String(r.value) + (r.value === undefined) : r.error; }
console.log(show(maybe(2)), show(maybe(1)), show(maybe(0)), show(maybe(-1)), inner(3).ok);
`);
});
