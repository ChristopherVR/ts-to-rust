import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// WeakMap, WeakSet, WeakRef and FinalizationRegistry: object identity keys, no iteration, and
// the observable behaviour that does not depend on when the garbage collector runs.
const SOURCE = `
class Node {
  constructor(public name: string) {}
}
interface Para { text: string; }
const cache = new WeakMap<Node, string>();
const marks = new WeakSet<Para>();
function label(n: Node): string {
  const hit = cache.get(n);
  if (hit !== undefined) return 'hit ' + hit;
  cache.set(n, n.name.toUpperCase());
  return 'miss ' + n.name;
}
export function maps(): string {
  const a = new Node('a');
  const b = new Node('a');
  const out = [label(a), label(a), label(b), String(cache.has(b)), String(cache.delete(b)), String(cache.has(b)),
    String(cache.delete(b)), label(b)];
  const local = new WeakMap<Node, number | undefined>();
  local.set(a, 1);
  local.set(a, 2);
  local.set(b, undefined);
  out.push(String(local.get(a)), String(local.get(b)), String(local.has(b)), String(local.get(new Node('c'))));
  return out.join(',');
}
export function records(): string {
  const p: Para = { text: 'x' };
  const q: Para = { text: 'x' };
  marks.add(p);
  marks.add(p);
  const byPara = new WeakMap<Para, Node>();
  byPara.set(q, new Node('n'));
  const node = byPara.get(q);
  if (node) node.name += '!';
  return [String(marks.has(p)), String(marks.has(q)), String(marks.delete(p)), String(marks.has(p)),
    byPara.get(q)?.name ?? '', String(byPara.has(p))].join(',');
}
class Registry {
  private readonly names = new WeakMap<Node, string>();
  name(node: Node, fallback: string): string {
    let found = this.names.get(node);
    if (found === undefined) {
      found = fallback;
      this.names.set(node, found);
    }
    return found;
  }
}
export function fields(): string {
  const registry = new Registry();
  const a = new Node('a');
  const b = new Node('b');
  return [registry.name(a, 'first'), registry.name(b, 'second'), registry.name(a, 'third')].join(',');
}
export function many(): string {
  const map = new WeakMap<Node, number>();
  const kept: Node[] = [];
  for (let i = 0; i < 100; i++) {
    const node = new Node(String(i));
    map.set(node, i);
    if (i % 10 === 0) kept.push(node);
  }
  let sum = 0;
  for (const node of kept) sum += map.get(node) ?? -1000;
  return String(sum);
}
function make(name: string): WeakRef<Node> {
  return new WeakRef(new Node(name));
}
export function refs(): string {
  const n = new Node('r');
  const ref = new WeakRef(n);
  const other = new WeakRef(n);
  // The target of a WeakRef made in this job is kept alive until the job ends.
  const temporary = make('t');
  return [String(ref.deref() === n), String(ref === other), String(ref.deref() === other.deref()), ref.deref()?.name ?? '',
    temporary.deref()?.name ?? ''].join(',');
}
class Log {
  text = '';
  put(entry: string): void { this.text += entry + '; '; }
}
export function registries(): string {
  const log = new Log();
  const registry = new FinalizationRegistry<string>(held => { log.put(held); });
  const a = new Node('a');
  const b = new Node('b');
  registry.register(a, 'a');
  registry.register(b, 'b', b);
  registry.register(a, 'a2', b);
  const removed = registry.unregister(b);
  const again = registry.unregister(b);
  const none = registry.unregister(a);
  return [String(removed), String(again), String(none), log.text].join(',');
}
`;

test('weak collections and references match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['maps', 'records', 'fields', 'many', 'refs', 'registries']);
});

test('weak symbol keys and references match Node for fresh, well-known and registered symbols', async t => {
  await compareStrings(t, `/// <reference lib="es2023.collection" />
export function symbols(): string {
  const a = Symbol('x');
  const b = Symbol('x');
  const registered = Symbol.for('x');
  const map = new WeakMap<symbol, number>([[a, 1], [Symbol.iterator, 2]]);
  const set = new WeakSet<symbol>([a, Symbol.iterator]);
  const fresh = new WeakRef(a);
  const builtin = new WeakRef<symbol>(Symbol.iterator);
  const out = [String(map.get(a)), String(map.get(b)), String(map.get(Symbol.iterator)),
    String(set.has(a)), String(set.has(b)), String(set.has(Symbol.iterator)),
    String(fresh.deref() === a), String(builtin.deref() === Symbol.iterator)];
  map.set(b, 7);
  set.add(b);
  out.push(String(map.get(b)), String(set.delete(b)), String(set.has(b)),
    String(map.delete(a)), String(map.get(a)), String(map.get(registered)),
    String(map.has(registered)), String(map.delete(registered)), String(set.has(registered)), String(set.delete(registered)));
  return out.join(',');
}
export function invalid(): string {
  const key = Symbol.for('key');
  const out: string[] = [];
  const map = new WeakMap<symbol, number>();
  const set = new WeakSet<symbol>();
  try { map.set(key, 1); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { set.add(key); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(String(new WeakRef(key).deref() === key)); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(String(new WeakSet<symbol>([key]).has(key))); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(String(new WeakMap<symbol, number>([[key, 1]]).has(key))); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  return out.join(',');
}
export function registrations(): string {
  const target = Symbol('target');
  const token = Symbol('token');
  const registered = Symbol.for('bad');
  const registry = new FinalizationRegistry<symbol>(_held => {});
  registry.register(target, token, Symbol.iterator);
  registry.register(Symbol.iterator, target, token);
  const out = [String(registry.unregister(Symbol('token'))), String(registry.unregister(token)),
    String(registry.unregister(token)), String(registry.unregister(Symbol.iterator))];
  try { registry.register(registered, token); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { registry.register(target, target); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { registry.register(target, token, registered); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(String(registry.unregister(registered))); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  return out.join(',');
}`, ['symbols', 'invalid', 'registrations']);
});

// `WeakMap<object, V>` keyed by objects of different classes (through functions taking
// `object`), readonly collection values, and maps and sets made from entries.
const KEYS = `
class Zip { files = 0; }
class Doc { name = 'd'; }
interface Env { stamp: number; label?: string }
interface Guide { name: string; args: readonly number[] }
interface Shape { name: string; guides: readonly string[] }
const bound = new WeakMap<object, Env>();
const seen = new WeakSet<object>();
let counter = 0;
function fresh(): Env { counter += 1; return { stamp: counter }; }
function bind<T extends object>(target: T, env: Env): T {
  bound.set(target, env);
  return target;
}
function envOf(target: object | undefined): Env {
  const env = target && bound.get(target);
  if (env) return env;
  const made = fresh();
  if (target) bound.set(target, made);
  return made;
}
function mark(target: object): boolean {
  const before = seen.has(target);
  seen.add(target);
  return before;
}
export function objects(): string {
  const z = bind(new Zip(), { stamp: 100 });
  const d = new Doc();
  const other = new Zip();
  const out = [envOf(z).stamp, envOf(d).stamp, envOf(d).stamp, envOf(other).stamp, envOf(z).stamp].map(n => String(n));
  out.push(String(bound.has(z)), String(bound.has(new Zip())), String(bound.delete(d)), String(bound.has(d)), String(envOf(d).stamp));
  out.push(String(mark(z)), String(mark(z)), String(mark(d)), String(seen.has(other)));
  return out.join(',');
}
const compiled = new WeakMap<Shape, readonly Guide[]>();
const EMPTY: readonly Guide[] = [];
let compiles = 0;
function compile(shape: Shape): readonly Guide[] {
  compiles += 1;
  return shape.guides.map((name, index) => ({ name: name + compiles, args: [index, compiles] }));
}
function guidesOf(shape: Shape): readonly Guide[] {
  if (shape.guides.length === 0) return EMPTY;
  let cached = compiled.get(shape);
  if (!cached) {
    cached = compile(shape);
    compiled.set(shape, cached);
  }
  return cached;
}
export function caches(): string {
  const a: Shape = { name: 'a', guides: ['x', 'y'] };
  const b: Shape = { name: 'b', guides: [] };
  const first = guidesOf(a);
  const second = guidesOf(a);
  const out = [first.map(g => g.name + ':' + g.args.join('/')).join(' '), second.map(g => g.name).join(' '),
    String(guidesOf(b).length), String(compiles), String(compiled.has(a)), String(compiled.has(b))];
  return out.join('|');
}
export function entries(): string {
  const z = new Zip();
  const d = new Doc();
  const m = new WeakMap<object, string>([[z, 'zip'], [d, 'doc'], [z, 'again']]);
  const s = new WeakSet<Doc>([d, d]);
  const typed = new WeakMap<Zip, readonly number[]>([[z, [1, 2]]]);
  return [m.get(z) ?? '-', m.get(d) ?? '-', m.get(new Zip()) ?? '-', String(s.has(d)), String(s.has(new Doc())),
    (typed.get(z) ?? []).join('+')].join(',');
}
`;

test('object keys, readonly values and initial entries match JavaScript', async t => {
  await compareStrings(t, KEYS, ['objects', 'caches', 'entries']);
});

// When a target is collected is the engine's choice in JavaScript. Compiled code releases an
// object with its last handle, keeps WeakRef targets until the microtask checkpoint ends (the
// continuation after \`await 0\` still runs inside it), and runs cleanups as host tasks after the
// checkpoint that finds their targets dead.
const TIMING = `/// <reference lib="es2023.collection" />
class Node {
  constructor(public name: string) {}
}
function tick(): Promise<void> {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}
class Log {
  text = '';
  put(entry: string): void { this.text += entry + '; '; }
}
export async function collected(): Promise<string> {
  const log = new Log();
  const registry = new FinalizationRegistry<string>(held => { log.put('cleanup ' + held); });
  let node: Node | undefined = new Node('n');
  const ref = new WeakRef(node);
  const mixed = new WeakRef<WeakKey>(node);
  const symbol = new WeakRef<WeakKey>(Symbol('persistent'));
  registry.register(node, 'n');
  const kept = new Node('k');
  registry.register(kept, 'k');
  node = undefined;
  log.put('same job ' + (ref.deref()?.name ?? 'gone'));
  await 0;
  log.put('next job ' + (ref.deref()?.name ?? 'gone'));
  await tick();
  log.put('after a task ' + (ref.deref()?.name ?? 'gone') + ' ' + kept.name);
  log.put(typeof mixed.deref() + '/' + typeof symbol.deref());
  return log.text;
}
`;

test('collection timing is defined for compiled code', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', TIMING);
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    match generated::collected() { Ok(v) => println!("{}", String::from_utf16_lossy(&v)), Err(e) => println!("err {e}") }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])),
    'same job n; next job n; cleanup n; after a task gone k; undefined/symbol;');
});

test('weak symbol references survive a job boundary while the key is reachable', async t => {
  await compareAwaited(t, `/// <reference lib="es2023.collection" />
export async function acrossJobs(): Promise<string> {
  const key = Symbol('persistent');
  const ref = new WeakRef(key);
  const map = new WeakMap<symbol, number>();
  map.set(key, 31);
  await Promise.resolve();
  return String(ref.deref() === key) + ':' + String(map.get(key));
}`, ['acrossJobs']);
});

test('mixed symbol and object keys keep identity across collections and weak references', async t => {
  await compareStrings(t, `/// <reference lib="es2023.collection" />
class Box { value = 0; }
interface Tag { name: string; }
interface Point { x: number; }
function choose(flag: boolean, a: Box, b: symbol): WeakKey {
  return flag ? a : b;
}
function inspect(key: object | symbol, map: WeakMap<WeakKey, number>): string {
  const ref = new WeakRef<WeakKey>(key);
  return [typeof key, typeof ref.deref(), String(typeof key === 'symbol'), String(typeof ref.deref() === 'object'),
    String(key === ref.deref()), String(map.get(key))].join(':');
}
export function mixed(): string {
  const box = new Box();
  const other = new Box();
  const symbol = Symbol('box');
  const map = new WeakMap<object | symbol, number>([[box, 2], [symbol, 3], [Symbol.iterator, 4]]);
  const set = new WeakSet<Box | symbol>([symbol, other]);
  const tag: Tag = { name: 'a' };
  const tags = new WeakMap<Tag | symbol, string>();
  const point: Point = { x: 4 };
  const copy: Point = { x: 4 };
  map.set(point, 8);
  tags.set(tag, 'object');
  tags.set(symbol, 'symbol');
  const out = [inspect(choose(true, box, symbol), map), inspect(choose(false, box, symbol), map),
    String(map.has(other)), String(map.has(Symbol('box'))), String(map.get(Symbol.iterator)),
    String(set.has(box)), String(set.has(other)), String(set.has(symbol)), tags.get(tag) ?? '', tags.get(symbol) ?? ''];
  map.set(other, 7);
  set.add(box);
  out.push(String(map.get(point)), String(map.has(copy)), String(map.get(other)), String(set.delete(other)), String(set.has(box)), String(map.delete(symbol)),
    String(map.has(symbol)), String(map.has(box)), String(new WeakRef<WeakKey>(box).deref() === box));
  return out.join(',');
}
export function invalidMixed(): string {
  const key = choose(false, new Box(), Symbol.for('bad'));
  const map = new WeakMap<WeakKey, number>();
  const set = new WeakSet<WeakKey>();
  const out = [String(map.has(key)), String(set.delete(key))];
  const registry = new FinalizationRegistry<string>(_held => {});
  const object = new Box();
  const symbol = Symbol('token');
  const mixedObject = choose(true, object, symbol);
  const mixedSymbol = choose(false, object, symbol);
  registry.register(mixedObject, 'x', mixedSymbol);
  registry.register(mixedSymbol, 'y', object);
  out.push(String(registry.unregister(symbol)), String(registry.unregister(mixedObject)));
  const same = new FinalizationRegistry<WeakKey>(_held => {});
  try { same.register(mixedObject, object); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { same.register(symbol, mixedSymbol); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { map.set(key, 3); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { set.add(key); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(typeof new WeakRef<WeakKey>(key).deref()); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { registry.register(key, 'x'); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { registry.register(new Box(), 'x', key); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  try { out.push(String(registry.unregister(key))); } catch (e) { out.push(e instanceof Error ? e.name + e.message : '?'); }
  return out.join(',');
}`, ['mixed', 'invalidMixed']);
});

// A changeable collection stored in a WeakMap is a shared handle, so changes through the map
// and through other references to the collection are seen by both, as in JavaScript.
test('WeakMap values that are changeable arrays, Maps and Sets share them with the map', async t => {
  await compareStrings(t, `
class Node { constructor(public name: string) {} }
interface Para { text: string; }
const children = new WeakMap<Node, Node[]>();
function childrenOf(n: Node): Node[] {
  let list = children.get(n);
  if (!list) { list = []; children.set(n, list); }
  return list;
}
export function arrays(): string {
  const a = new Node('a');
  childrenOf(a).push(new Node('b'));
  childrenOf(a).push(new Node('c'));
  const kept = childrenOf(a);
  kept.push(new Node('d'));
  const direct = children.get(a);
  direct?.pop();
  return [String(children.get(a)?.length), kept.map(n => n.name).join(''), String(children.get(a) === kept)].join('|');
}
export function maps(): string {
  const tags = new WeakMap<Para, Map<string, number>>();
  const sets = new WeakMap<Node, Set<string>>();
  const p: Para = { text: 'x' };
  const n = new Node('n');
  const m = new Map<string, number>();
  tags.set(p, m);
  m.set('one', 1);
  const tm = tags.get(p); if (tm) tm.set('two', 2);
  sets.set(n, new Set(['a']));
  const sm = sets.get(n); if (sm) { sm.add('b');
  sm.add('a'); }
  const counts = new WeakMap<Node, number[]>();
  counts.set(n, [1, 2]);
  const c = counts.get(n);
  if (c && c.length > 0) c[0] = 9;
  const tk = tags.get(p), sk = sets.get(n);
  return [String(m.size), tk ? [...tk.keys()].join() : '', sk ? [...sk].join() : '', String(counts.get(n)?.join())].join('|');
}
`, ['arrays', 'maps']);
});

test('WeakMap values that are dictionaries, typed arrays and nested arrays share them with the map', async t => {
  await compareStrings(t, `
class Node { name = ''; }
const totals = new WeakMap<Node, number[]>();
export function more(): string {
  const n = new Node();
  const dicts = new WeakMap<Node, Record<string, number>>();
  const bytes = new WeakMap<Node, Uint8Array>();
  const grid = new WeakMap<Node, readonly number[][]>();
  const d: Record<string, number> = {};
  dicts.set(n, d);
  d['a'] = 1;
  const b = new Uint8Array(2);
  bytes.set(n, b);
  b[1] = 7;
  const g = [[1], [2]];
  grid.set(n, g);
  g[0]?.push(5);
  totals.set(n, []);
  totals.get(n)?.push(3);
  const dd = dicts.get(n);
  return [dd ? String(dd['a']) : '', String(bytes.get(n)?.join()), String(grid.get(n)?.[0]?.join()), String(totals.get(n)?.length)].join('|');
}
`, ['more']);
});

// Entries built elsewhere are added in iteration order; a later value of a key replaces an earlier.
test('weak collections built from arrays, Sets and Maps match JavaScript', async t => {
  await compareStrings(t, `
class Node { constructor(public name: string) {} }
function pairs(a: Node, b: Node): [Node, number][] { return [[a, 1], [b, 2], [a, 3]]; }
export function built(): string {
  const a = new Node('a'); const b = new Node('b'); const c = new Node('c');
  const list = pairs(a, b);
  const fromArray = new WeakMap(list);
  list.push([c, 4]);
  const fromMap = new WeakMap<Node, string>(new Map([[b, 'x'], [c, 'y']]));
  const nodes = [a, b, a];
  const set = new WeakSet(nodes);
  const fromSet = new WeakSet(new Set([c]));
  nodes.push(c);
  return [fromArray.get(a), fromArray.get(b), fromArray.has(c), fromMap.get(a), fromMap.get(c),
    set.has(a), set.has(c), fromSet.has(c), fromSet.has(b), list.length].join();
}
`, ['built']);
});

test('weak collections outside the exact subset fail at conversion', async t => {
  const NODE = 'class Node { name = ""; }\n';
  await rejects(t, [
    ['a WeakRef to object', 'export function f(n: Node): boolean { const r = new WeakRef<object>(n); return r.deref() !== undefined; }',
      /a WeakRef target must be a class instance or an object type, not object/u],
    ['a dynamic value as a registered target', 'const r = new FinalizationRegistry<number>(() => {});\n'
      + 'export function f(s: string): void { const o: unknown = JSON.parse(s); r.register(o as object, 1); }',
      /a dynamic value \(from unknown, object or JSON.parse\) as a weak key or target is unsupported/u],
    ['register as a value', 'export function f(n: Node): void { const r = new FinalizationRegistry<number>(() => {}); const x = r.register(n, 1); void x; }',
      /use register as a statement/u],
  ], NODE);
});

// `WeakMap<object, V>` and `WeakSet<object>` with dynamic values as keys: plain objects and arrays,
// objects of the program (found by the same identity as through their static types), caught
// errors, and primitives, which are never found and cannot be added.
test('dynamic values are weak keys by identity', async t => {
  await compareStrings(t, `
interface Doc {
  title: string;
}
class N {
  constructor(public id = 0) { }
}
const seen = new WeakSet<object>();
const ids = new WeakMap<object, number>();
let next = 0;
class Ids {
  of(o: object): number { let i = ids.get(o); if (i === undefined) {
    i = ++next;
    ids.set(o, i);
  } return i; }
}
const z = new Ids();
function walk(v: unknown): number { if (typeof v !== 'object' || v === null)
  return 1; if (seen.has(v))
  return 100; seen.add(v); let t = 0; for (const x of Object.values(v))
  t += walk(x); return t; }
export function graph(): string { const o: Record<string, unknown> = { a: 1, b: { c: [1, 2] } }; o.self = o; return \`\${walk(o)},\${walk(o)},\${walk(JSON.parse('{"a":[1,{"b":2}]}'))}\`; }
export function mixed(): string { const n = new N(1); const m = new N(1); ids.set(n, 50); const u: unknown = n; return [z.of(n), z.of(m), z.of(m), ids.get(m), ids.has(n), typeof u === 'object' && u !== null ? z.of(u) : -1, ids.delete(n), z.of(n)].join(); }
export function docs(): string { const d: Doc = { title: 'x' }; const e: Doc = { title: 'x' }; const r = [z.of(d), z.of(e), z.of(d)]; return (r[0] === r[2]) + ',' + (r[0] === r[1]) + d.title; }
export function bad(): string { const out: string[] = []; const five: unknown = JSON.parse('5'); const no: unknown = JSON.parse('null'); for (const v of [five, no, 'x', true, undefined]) {
  try {
    ids.set(v as object, 1);
    out.push('set');
  }
  catch (e) {
    out.push((e as Error).name + ':' + (e as Error).message);
  }
  try {
    seen.add(v as object);
  }
  catch (e) {
    out.push((e as Error).message);
  }
  out.push(String(ids.has(v as object)), String(ids.get(v as object)), String(seen.delete(v as object)));
} return out.join('|'); }
const errors = new WeakSet<object>();
function chain(c: unknown): number { if (!(c instanceof Error) || errors.has(c))
  return 0; errors.add(c); return 1 + chain(c.cause); }
export function errs(): string { const inner = new Error('in'); const outer = new Error('out', { cause: inner }); return \`\${chain(outer)}\${chain(inner)}\${chain(new Error('in'))}\`; }
`, ['graph', 'mixed', 'docs', 'bad', 'errs']);
});

test('dictionaries, arrays and typed arrays are weak keys, and functions weak values', async t => {
  await compareStrings(t, `
interface Style {
  readonly basedOn?: string;
  language?: string;
}
type Styles = Readonly<Record<string, Style>>;
type Lang = 'ea' | 'bidi';
type Resolver = (id: string | undefined) => {
  language?: string;
} | undefined;
const resolvers: Record<Lang, WeakMap<object, Resolver>> = { ea: new WeakMap(), bidi: new WeakMap() };
let made = 0;
function cached<T extends Style, R extends object>(cache: WeakMap<object, (id: string | undefined) => R | undefined>, styles: Readonly<Record<string, T>>, create: () => (id: string | undefined) => R | undefined): (id: string | undefined) => R | undefined { let r = cache.get(styles); if (!r) {
  r = create();
  cache.set(styles, r);
} return r; }
function lang(k: Lang, styles: Styles, id: string): string | undefined { const r = cached(resolvers[k], styles, () => { made++; return (i: string | undefined) => i === undefined ? undefined : styles[i]; }); return r(id)?.language; }
const defaults = new WeakMap<object, string | undefined>();
function first(styles: Styles): string | undefined { if (!defaults.has(styles)) {
  made += 10;
  defaults.set(styles, Object.keys(styles)[0]);
} return defaults.get(styles); }
const sums = new WeakMap<Uint8Array, number>();
const visited = new WeakSet<object>();
export function f(): string { const s: Styles = { a: { language: 'x' }, b: {} }; const t: Styles = { a: { language: 'y' } }; const b = new Uint8Array([1, 2]); const l = [1]; sums.set(b, 3); visited.add(b); visited.add(l); l.push(2); const g = first({}); const other = b.slice(); const p = visited.has(b), q = visited.has(l), r = visited.has([1, 2]); return [lang('ea', s, 'a'), lang('ea', s, 'b'), lang('bidi', s, 'a'), lang('ea', t, 'a'), made, first(s), first(s), g, made, sums.get(b), sums.has(other), p, q, r].join(); }
`, ['f']);
});

test('an object parameter of a method is a weak key', async t => {
  await compareStrings(t, `
interface Port {
  name: string;
}
interface Range {
  row: number;
}
class Refs {
  readonly #areas = new WeakMap<object, {
    sheet: Port;
    areas: readonly Range[];
  }>();
  remember(key: object, sheet: Port, areas: readonly Range[]): void { this.#areas.set(key, { sheet, areas }); }
  reference(key: object | undefined): {
    sheet: Port;
    areas: readonly Range[];
  } { const ref = key && this.#areas.get(key); if (!ref)
    throw new Error('none'); return ref; }
}
class Obj {
  n = 1;
}
export function f(): string { const r = new Refs(); const o = new Obj(); const p: Port = { name: 'p' }; r.remember(o, p, [{ row: 2 }]); let s = r.reference(o).sheet.name + r.reference(o).areas.length; p.name = 'q'; s += r.reference(o).sheet.name; try {
  r.reference(new Obj());
}
catch (e) {
  s += (e as Error).message;
} return s; }
`, ['f']);
});

test('dictionaries of unknown values are weak keys', async t => {
  await compareStrings(t, `
interface XmlObject {
  [key: string]: unknown;
}
const order = new WeakMap<XmlObject, string[]>();
export function f(): string { const a: XmlObject = { x: 1 }; const b: XmlObject = { x: 1 }; order.set(a, ['p', 'q']); return \`\${order.get(a)?.join('|')}\${order.has(b)}\${order.delete(a)}\${order.has(a)}\`; }
`, ['f']);
});

test('a WeakMap keyed by objects with declared and open keys', async t => {
  await compareStrings(t, `
interface XmlObject {
  [key: \`@_\${string}\`]: string | undefined;
  '#text'?: string;
  [key: string]: XmlObject | XmlObject[] | string | undefined;
}
const order = new WeakMap<XmlObject, readonly string[]>();
const marked = new WeakSet<XmlObject>();
const link = new WeakMap<XmlObject, XmlObject>();
function mark(n: XmlObject, names: string[]): XmlObject { order.set(n, names); marked.add(n); return n; }
export function f(): string { const a: XmlObject = { '@_x': '1', kid: { '#text': 'k' } }; mark(a, ['p', 'q']); link.set(a, a['kid'] as XmlObject); const c = { ...a }; return \`\${order.get(a)?.join('|')}\${order.has(c)}\${marked.has(a)}\${marked.has(a['kid'] as XmlObject)}\${link.get(a)?.['#text']}\${link.get(a) === a['kid']}\${[...(order.get(c) ?? [])].length}\`; }
`, ['f']);
});

test('Dates held by dynamic values are weak keys', async t => {
  await matchesNode(t, `
const held = new WeakSet<object>();
function add(x: unknown): boolean { const o = x as object; const h = held.has(o); held.add(o); return h; }
export function f(): string { const d = new Date(0); const e = new Date(0); return [add(d), add(e), add(d), held.has(d), held.has(new Date(0)), add(new Map<string, number>()), add([1])].join(); }
`);
});

test('class fields hold weak collections keyed by typed arrays, arrays and records', async t => {
  await matchesNode(t, `
interface Image { name: string; size: number }
class Pictures {
  private readonly seen = new WeakMap<Uint8Array, Image>();
  readonly parts = new WeakMap<Image, Uint8Array>();
  private maybe?: WeakSet<number[]>;
  #lists = new WeakMap<string[], Map<string, number>>();
  constructor(readonly known: WeakSet<Uint8Array>) {}
  count = 0;
  image(bytes: Uint8Array): Image {
    const existing = this.seen.get(bytes);
    if (existing) return existing;
    const image = { name: 'p' + this.count++, size: bytes.length };
    this.seen.set(bytes, image); this.parts.set(image, bytes); this.known.add(bytes);
    return image;
  }
  note(list: number[]): boolean { const had = this.maybe?.has(list) ?? false; (this.maybe ??= new WeakSet()).add(list); return had; }
  counts(list: string[]): Map<string, number> { let made = this.#lists.get(list); if (!made) this.#lists.set(list, made = new Map()); return made; }
}
async function later(p: Pictures, bytes: Uint8Array): Promise<Image> { await 0; return p.image(bytes); }
export async function run(): Promise<string> {
  const p = new Pictures(new WeakSet()); const a = new Uint8Array([1]); const b = new Uint8Array([1]); const out: unknown[] = [];
  const first = p.image(a); first.size = 9; p.parts.get(first)![0] = 7;
  out.push(first.name, p.image(a).size, p.image(b).name, p.image(b).size, a[0], p.known.has(a), p.known.has(new Uint8Array([1])));
  out.push(p.image(a) === first, (await later(p, b)) === p.image(b), await Promise.resolve(a).then(x => p.image(x)).then(i => i.size));
  const list = [1]; out.push(p.note(list), p.note(list), p.note([1]));
  const names = ['x']; p.counts(names).set('k', 2); p.counts(names).set('j', 3); out.push(p.counts(names).size, p.counts(['x']).size);
  return out.map(String).join();
}
`);
});

// (`NONE` stands for a missing dictionary: src/late-forms.mjs.)
test('a WeakMap of objects keyed by a dictionary or a constant that stands for none', async t => {
  await compareStrings(t, `
interface Style { name: string }
interface Catalog { defaultId?: string; styles: Record<string, Style> }
const NONE = {};
const OTHER = {};
const cache = new WeakMap<object, Map<string, number>>();
function count(catalog: Catalog | undefined, other: Record<string, Style> | undefined): number {
  const key = catalog ? catalog.styles : other ?? OTHER;
  const first = catalog ? catalog.styles : NONE;
  if (first === NONE && Object.keys(first).length) return -1;
  let by = cache.get(key);
  if (!by) { by = new Map(); cache.set(key, by); }
  const n = (by.get('a') ?? 0) + 1;
  by.set('a', n);
  return n;
}
export function main(): string {
  const c: Catalog = { styles: { a: { name: 'x' } } };
  const d: Catalog = { styles: { a: { name: 'x' } } };
  return [count(undefined, undefined), count(c, undefined), count(c, undefined), count(d, undefined), count(undefined, c.styles), count(undefined, undefined)].join();
}
`, ['main']);
});

// (`Date.now()` makes the module code run in `init()`.)
test('a WeakMap of WeakMaps whose values the program changes', async t => {
  for (const started of ['', 'const started = Date.now();\n']) await compareStrings(t, started + `
interface Style { name: string }
interface Run { docDefaults: Style }
interface State { mask: number; from: Style; style: Style | undefined }
const NONE = {};
const caches = new WeakMap<Run, WeakMap<object, Map<string, State>>>();
function base(id: string, styles: Record<string, Style> | undefined, run: Run): State {
  let bySheet = caches.get(run);
  if (!bySheet) { bySheet = new WeakMap(); caches.set(run, bySheet); }
  const key = styles ?? NONE;
  let ids = bySheet.get(key);
  if (!ids) { ids = new Map(); bySheet.set(key, ids); }
  const cached = ids.get(id);
  if (cached && cached.from === run.docDefaults) return cached;
  const state: State = { mask: ids.size, from: run.docDefaults, style: styles?.[id] };
  ids.set(id, state);
  return state;
}
export function main(): string {
  const run: Run = { docDefaults: { name: 'd' } };
  const styles: Record<string, Style> = { a: { name: 'A' } };
  const s = base('a', styles, run), t = base('b', styles, run), u = base('a', undefined, run);
  const same = [base('a', styles, run) === s, base('a', undefined, run) === u, u === s];
  run.docDefaults = { name: 'e' };
  return [s.mask, t.mask, u.mask, ...same, s.style?.name, u.style?.name, base('a', styles, run) === s, base('a', styles, run).from.name].join();
}
`, ['main']);
});
