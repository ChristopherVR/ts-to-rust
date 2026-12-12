import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';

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
const TIMING = `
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
  registry.register(node, 'n');
  const kept = new Node('k');
  registry.register(kept, 'k');
  node = undefined;
  log.put('same job ' + (ref.deref()?.name ?? 'gone'));
  await 0;
  log.put('next job ' + (ref.deref()?.name ?? 'gone'));
  await tick();
  log.put('after a task ' + (ref.deref()?.name ?? 'gone') + ' ' + kept.name);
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
    'same job n; next job n; cleanup n; after a task gone k;');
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

test('mixed symbol and object keys fail at conversion', async t => {
  await rejects(t, [['mixed weak keys', `/// <reference lib="es2023.collection" />
export function mixed(): boolean {
  const map = new WeakMap<object | symbol, number>();
  return map.has(Symbol());
}`, /keys and targets must be symbols/]]);
});

test('weak collections outside the exact subset fail at conversion', async t => {
  const NODE = 'class Node { name = ""; }\n';
  await rejects(t, [
    ['a changeable collection value', 'export function f(n: Node): number { const m = new WeakMap<Node, string[]>(); return m.get(n)?.length ?? 0; }',
      /WeakMap values that are arrays, Maps, Sets, dictionaries or typed arrays must be readonly all the way down/u],
    ['a changeable collection inside a value', 'export function f(n: Node): number { const m = new WeakMap<Node, readonly number[][]>(); return m.get(n)?.length ?? 0; }',
      /must be readonly all the way down/u],
    ['a module constant with a changeable value', 'const m = new WeakMap<Node, number[]>();\nexport function f(n: Node): number { return m.get(n)?.length ?? 0; }',
      /must be readonly all the way down/u],
    ['a WeakRef to object', 'export function f(n: Node): boolean { const r = new WeakRef<object>(n); return r.deref() !== undefined; }',
      /a WeakRef target must be a class instance or an object type, not object/u],
    ['entries that are not a literal', 'export function f(n: Node): boolean { const pairs: [Node, number][] = [[n, 1]]; const m = new WeakMap<Node, number>(pairs); return m.has(n); }',
      /new WeakMap\(entries\) needs an array literal of \[key, value\] pairs/u],
    ['a dynamic value as a key', 'const m = new WeakMap<object, number>();\nfunction g(o: object | undefined): boolean { return o ? m.has(o) : false; }\n'
      + 'export function f(): boolean { return g(undefined); }',
      /a dynamic value \(from unknown, object or JSON.parse\) as a weak key or target is unsupported/u],
    ['set as a value', 'export function f(n: Node): boolean { const m = new WeakMap<Node, number>(); return m.set(n, 1).has(n); }',
      /use set as a statement/u],
  ], NODE);
});
