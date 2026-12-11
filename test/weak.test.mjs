import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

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
  log.put('cleared ' + String(node === undefined));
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
    'cleared true; same job n; next job n; cleanup n; after a task gone k;');
});

test('weak collections outside the exact subset fail at conversion', async t => {
  const NODE = 'class Node { name = ""; }\n';
  await rejects(t, [
    ['a collection value', 'export function f(n: Node): number { const m = new WeakMap<Node, string[]>(); return m.get(n)?.length ?? 0; }',
      /WeakMap values cannot be arrays, Maps, Sets, dictionaries or typed arrays/u],
    ['an object key', 'export function f(n: Node): number { const m = new WeakMap<object, number>(); return m.get(n) ?? 0; }',
      /WeakMap keys and targets must be class instances or object types/u],
    ['initial entries', 'export function f(n: Node): boolean { const m = new WeakMap<Node, number>([[n, 1]]); return m.has(n); }',
      /new WeakMap\(entries\) is unsupported/u],
    ['set as a value', 'export function f(n: Node): boolean { const m = new WeakMap<Node, number>(); return m.set(n, 1).has(n); }',
      /use set as a statement/u],
  ], NODE);
});
