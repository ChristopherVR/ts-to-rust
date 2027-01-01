import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';
import { compareAwaited } from './support/compare.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

// Objects that form reference cycles in loops: parent pointers, cycles through records, Map
// values and dictionaries, cycles between two hierarchies, and a cycle a static keeps alive.
const SOURCE = `
export class Tree {
  children: Tree[] = [];
  parent: Tree | undefined;
  constructor(readonly label: string) {}
  add(label: string): Tree {
    const child = new Tree(label);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  path(): string { return this.parent ? this.parent.path() + '/' + this.label : this.label; }
}
interface Edge { to: Peer; weight: number }
class Peer {
  edges: Edge[] = [];
  byName = new Map<string, Peer>();
  named: Record<string, Peer> = {};
  constructor(readonly id: number) {}
}
class Owner { pet: Pet | undefined; constructor(readonly name: string) {} }
class Pet { owner: Owner; constructor(owner: Owner) { this.owner = owner; owner.pet = this; } }
class Leaf { n = 1; }
class Registry { static kept: Tree | undefined; static button: Button | undefined; }
// Cycles through function values: closures capturing the object holding them, directly, through
// a local shared with the closure (a loop's const), and capturing a loop counter too.
class Button {
  onClick: (() => string) | undefined;
  constructor(readonly label: string) {}
}
class Panel { run: (() => number) | undefined; size = 2; }
function attach(button: Button): void { button.onClick = () => button.label + '!'; }
export function closures(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const b = new Button('b' + i);
    b.onClick = () => b.label + '?';
    const p = new Panel();
    p.run = () => p.size + i;
    const click = b.onClick;
    const action = p.run;
    total += (click?.() ?? '').length + (action?.() ?? 0);
    const other = new Button('x');
    attach(other);
  }
  return total;
}
// A cycle through a union of a class with string (a parent pointer and children).
class El { children: (El | string)[] = []; parent: El | undefined; }
export function elements(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const root = new El();
    const child = new El();
    child.parent = root;
    root.children.push('text', child);
    total += root.children.length;
  }
  return total;
}
// A cycle through objects as Map keys and Set elements (which hold them by identity).
class Holder { byKey = new Map<Holder, number>(); members = new Set<Holder>(); }
export function keyed(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = new Holder();
    const b = new Holder();
    a.byKey.set(b, i);
    b.members.add(a);
    a.members.add(a);
    total += a.byKey.size + b.members.size + (a.byKey.get(b) === i ? 1 : 0);
  }
  return total;
}
export function keepButton(): void { const b = new Button('kept'); attach(b); Registry.button = b; }
export function clickKept(): string {
  const b = Registry.button;
  const click = b ? b.onClick : undefined;
  return click?.() ?? 'gone';
}

export function trees(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const root = new Tree('r' + i);
    root.add('a').add('b');
    root.add('c');
    total += root.children.length;
  }
  return total;
}
export function peers(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = new Peer(i);
    const b = new Peer(i + 1);
    a.edges.push({ to: b, weight: 1 });
    b.byName.set('a', a);
    b.named['self'] = b;
    // Array-index properties use a different store. Each copy of the handle
    // must count as an internal reference, even at the largest array index.
    b.named['0'] = b;
    b.named['4294967294'] = a;
    b.named['01'] = b;
    total += a.edges.length;
  }
  return total;
}
export function pets(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const pet = new Pet(new Owner('o' + i));
    total += pet.owner.pet === pet ? 1 : 0;
  }
  return total;
}
export function leaves(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) total += new Leaf().n;
  return total;
}
// A cycle reachable from a static and one held by the caller survive every collection.
export function keep(): Tree {
  const root = new Tree('kept');
  root.add('child').add('grandchild');
  Registry.kept = root;
  const other = new Tree('held');
  other.add('x');
  return other;
}
export function kept(): string {
  const root = Registry.kept;
  return root ? root.children[0]!.children[0]!.path() : 'gone';
}
export function forget(): void { Registry.kept = undefined; }
export function forgetButton(): void { Registry.button = undefined; }
export function chain(): Tree {
  const root = new Tree('t');
  root.add('u').add('v');
  return root.children[0]!.children[0]!;
}
`;

const MAIN = `
#[allow(dead_code, unused_imports)]
mod generated;
use generated::__tsr_object::{collect, live_objects};

fn show(text: Vec<u16>) -> String { String::from_utf16(&text).unwrap() }

// Only the head becomes a candidate. Finding the rest requires a deep traversal,
// including the path where a lock held during collection stops discovery.
fn deep_cycle() {
    use generated::__tsr_object::{Handle, Object, Tracer};
    struct Link(Option<Handle<Link>>);
    impl Object for Link {
        const CYCLIC: bool = true;
        fn trace(&self, tracer: &mut Tracer) {
            if let Some(next) = self.0.as_ref() { next.trace(tracer); }
        }
    }
    let base = live_objects();
    let first = Handle::new(Link(None));
    let mut head = first.clone();
    for _ in 0..20000 {
        head = Handle::new(Link(Some(head)));
    }
    first.with_mut(|link| link.0 = Some(head));
    drop(first.clone());
    first.with(|_| collect());
    assert_eq!(live_objects(), base + 20001);
    drop(first);
    collect();
    assert_eq!(live_objects(), base);
}

fn main() {
    deep_cycle();
    // Return to a small threshold for the independent allocation checks below.
    collect();
    let base = live_objects();
    println!("{}", generated::trees(5000.0));
    println!("{}", generated::peers(5000.0));
    println!("{}", generated::pets(5000.0));
    println!("{}", generated::leaves(5000.0));
    println!("{}", generated::closures(5000.0).unwrap());
    println!("{}", generated::elements(5000.0));
    println!("{}", generated::keyed(5000.0));
    // Collections ran while the loops allocated: far fewer objects than were created remain.
    assert!(live_objects() - base < 3000, "live {}", live_objects() - base);
    collect();
    assert_eq!(live_objects(), base, "every cycle is reclaimed");

    // A cycle held from outside survives, and stays usable.
    generated::keep_button();
    let held = generated::keep();
    for _ in 0..3 { generated::trees(2000.0); collect(); }
    println!("{}", show(generated::kept()));
    println!("{}", show(generated::tree_path(&held.clone())));
    // The deepest node of a chain keeps the whole chain alive through its parent pointers.
    let leaf = generated::chain();
    generated::trees(2000.0);
    collect();
    println!("{}", show(generated::tree_path(&leaf)));
    println!("{}", show(generated::click_kept().unwrap()));
    drop(leaf);
    drop(held);
    generated::forget();
    generated::forget_button();
    collect();
    assert_eq!(live_objects(), base, "released cycles are reclaimed");

    // Handles are Send + Sync: cycles built and dropped on other threads are reclaimed there,
    // and a cycle created on one thread and dropped on another is reclaimed by whichever thread
    // buffered it as a candidate.
    let threads: Vec<_> = (0..4)
        .map(|_| std::thread::spawn(|| { generated::trees(3000.0); generated::pets(3000.0); collect(); }))
        .collect();
    for thread in threads { thread.join().unwrap(); }
    let sent = generated::chain();
    std::thread::spawn(move || { drop(sent); collect(); }).join().unwrap();
    collect();
    assert_eq!(live_objects(), base, "cycles of other threads are reclaimed");
    println!("ok");
}
`;

test('reference cycles between objects are reclaimed without changing results', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-cycles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(root, 'entry.ts'), SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const expected = [js.trees(5000), js.peers(5000), js.pets(5000), js.leaves(5000), js.closures(5000), js.elements(5000), js.keyed(5000)].map(String);
  js.keepButton();
  const held = js.keep();
  expected.push(js.kept(), held.path(), js.chain().path(), js.clickKept(), 'ok');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(emitter ? ['--emitter', emitter] : [])]);
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  // Only hierarchies that can be part of a cycle are traced.
  assert.match(generated, /impl __tsr_object::Object for TreeTsrObject \{\n {4}const CYCLIC: bool = true;/u);
  assert.match(generated, /impl __tsr_object::Object for LeafTsrObject \{\}/u);
  writeFileSync(join(root, 'main.rs'), MAIN);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  // Debug assertions on: the live-object counter is compiled in.
  run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Cdebug-assertions=on', 'main.rs', '-o', executable]);
  assert.deepEqual(run(executable, []).split(/\r?\n/u), expected);
});

// Cycles through promises' fulfilled values: a cache of promises whose values point back to
// their owner, a promise of the owner itself, and an async function's result. A promise kept
// from outside keeps its cycle alive and usable.
const PROMISE_SOURCE = `
class Loader {
  cache = new Map<string, Promise<Doc>>();
  ready: Promise<Loader> | undefined;
  constructor(readonly id: number) {}
}
class Doc { constructor(readonly loader: Loader, readonly name: string) {} }
export function promises(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const loader = new Loader(i);
    loader.cache.set('a', Promise.resolve(new Doc(loader, 'a')));
    loader.ready = Promise.resolve(loader);
    total += loader.cache.size;
  }
  return total;
}
async function load(loader: Loader, name: string): Promise<Doc> { return new Doc(loader, name); }
export async function loads(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const loader = new Loader(i);
    const p = load(loader, 'bb');
    loader.cache.set('b', p);
    total += (await p).name.length;
  }
  return total;
}
class Keeper { static held: Promise<Loader> | undefined; static doc: Promise<Doc> | undefined; }
export function keep(): void {
  const loader = new Loader(7);
  const doc = Promise.resolve(new Doc(loader, 'kept'));
  loader.cache.set('k', doc);
  Keeper.doc = doc;
  Keeper.held = Promise.resolve(new Loader(8));
}
export async function check(): Promise<string> {
  const d = await Keeper.doc!;
  const again = await d.loader.cache.get('k')!;
  const other = await Keeper.held!;
  return d.name + again.loader.id + other.id;
}
export function forget(): void { Keeper.doc = undefined; Keeper.held = undefined; }
`;

const PROMISE_MAIN = `
#[allow(dead_code, unused_imports)]
mod generated;
use generated::__tsr_object::{collect, live_objects};

fn main() {
    collect();
    let base = live_objects();
    println!("{}", generated::promises(5000.0));
    println!("{}", generated::loads(3000.0).unwrap());
    collect();
    assert_eq!(live_objects(), base, "every cycle through a promise is reclaimed");
    generated::keep();
    generated::promises(3000.0);
    collect();
    assert_eq!(live_objects(), base + 3, "cycles held through promises survive");
    println!("{}", String::from_utf16(&generated::check().unwrap()).unwrap());
    generated::forget();
    collect();
    assert_eq!(live_objects(), base, "released cycles are reclaimed");
    println!("ok");
}
`;

test('reference cycles through promises are reclaimed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-promise-cycles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(root, 'entry.ts'), PROMISE_SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const expected = [String(js.promises(5000)), String(await js.loads(3000))];
  js.keep();
  expected.push(await js.check(), 'ok');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(emitter ? ['--emitter', emitter] : [])]);
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  // The promise holding a value of the hierarchy is traced with its value.
  assert.match(generated, /impl __tsr_object::Object for DocTsrObject \{\n {4}const CYCLIC: bool = true;/u);
  assert.match(generated, /\.trace\(__tsr_tracer, \|(?:__tsr_)?v1, __tsr_tracer\| \{/u);
  writeFileSync(join(root, 'main.rs'), PROMISE_MAIN);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Cdebug-assertions=on', 'main.rs', '-o', executable]);
  assert.deepEqual(run(executable, []).split(/\r?\n/u), expected);
});

// Cycles through suspended computations: a tree node holding a generator suspended in its body
// (which captured the node), a holder whose promise never settles while a `then` callback, a
// `catch`/`finally` chain and an awaiting async function captured the holder, async generators
// idle, suspended at a `yield` and awaiting their object's promise, objects a
// FinalizationRegistry watches (its cleanups run as host tasks), cycles kept from outside, and a
// promise a timer settles later, whose reactions then run on the objects they captured.
const SUSPENDED_SOURCE = `
class Node {
  children: Node[] = [];
  parent: Node | undefined;
  walker: Generator<string> | undefined;
  constructor(readonly label: string) {}
  add(label: string): Node {
    const child = new Node(label);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  *walk(): Generator<string> {
    for (let i = 0; i < this.children.length; i++) yield this.children[i]!.label;
  }
}
class Holder {
  never = new Promise<number>(() => {});
  seen = 0;
  constructor(readonly id: number) {}
  watch(): void {
    this.never.then(v => { this.seen = v; });
    this.never.catch(() => this.id).finally(() => { this.seen++; });
  }
  async wait(): Promise<number> { const v = await this.never; return v + this.seen; }
}
class Later {
  value: Promise<number>;
  seen = 0;
  constructor() { this.value = new Promise<number>(resolve => { setTimeout(() => resolve(5), 1); }); }
  watch(): void { this.value.then(v => { this.seen = v; }); }
  async wait(): Promise<number> { return (await this.value) + this.seen; }
}
class Feed {
  never = new Promise<number>(() => {});
  stream: AsyncGenerator<number> | undefined;
  constructor(readonly id: number) {}
  async *items(): AsyncGenerator<number> {
    yield this.id;
    yield await this.never;
  }
}
class Kept {
  static node: Node | undefined;
  static holder: Holder | undefined;
}
export function trees(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const root = new Node('r' + i);
    root.add('a');
    root.add('b');
    root.walker = root.walk();
    total += root.walker.next().value === 'a' ? 1 : 0;
    const idle = new Node('idle');
    idle.add('x');
    idle.walker = idle.walk();
  }
  return total;
}
export async function feeds(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const idle = new Feed(i);
    idle.stream = idle.items();
    const yielded = new Feed(i);
    yielded.stream = yielded.items();
    const first = await yielded.stream.next();
    total += first.done ? 0 : first.value;
    const waiting = new Feed(i);
    waiting.stream = waiting.items();
    await waiting.stream.next();
    void waiting.stream.next();
  }
  return total;
}
export function holders(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const holder = new Holder(i);
    holder.watch();
    void holder.wait();
    total += holder.seen;
  }
  return total;
}
class Count { n = 0; }
class Cleanup {
  static count: Count | undefined;
  static registry: FinalizationRegistry<number> | undefined;
}
export function registered(n: number): void {
  const count = new Count();
  const registry = new FinalizationRegistry<number>(() => { count.n++; });
  Cleanup.count = count;
  Cleanup.registry = registry;
  for (let i = 0; i < n; i++) {
    const holder = new Holder(i);
    holder.watch();
    void holder.wait();
    registry.register(holder, i);
    const root = new Node('f');
    root.add('a');
    root.walker = root.walk();
    root.walker.next();
    registry.register(root, i);
  }
}
export async function cleanups(): Promise<number> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const cleaned = Cleanup.count?.n ?? -1;
  Cleanup.count = undefined;
  Cleanup.registry = undefined;
  return cleaned;
}
export function keep(): void {
  const root = new Node('kept');
  root.add('first');
  root.add('second');
  root.walker = root.walk();
  root.walker.next();
  Kept.node = root;
  const holder = new Holder(7);
  holder.watch();
  void holder.wait();
  Kept.holder = holder;
}
export function kept(): string {
  const walker = Kept.node?.walker;
  if (!walker) return 'gone';
  const step = walker.next();
  return (step.done ? 'done' : step.value) + ' ' + (Kept.holder?.id ?? -1);
}
// A promise settled later (by a timer) keeps the cycle through its reactions alive while the
// collections the loops below run go on; then its reactions run on the objects they captured.
function startLater(): Promise<number> {
  const later = new Later();
  later.watch();
  return later.wait();
}
export async function settled(): Promise<number> {
  const done = startLater();
  trees(3000);
  holders(3000);
  return await done;
}
export function forget(): void { Kept.node = undefined; Kept.holder = undefined; }
`;

const SUSPENDED_MAIN = `
#[allow(dead_code, unused_imports)]
mod generated;
use generated::__tsr_object::{collect, live_objects};

fn main() {
    collect();
    let base = live_objects();
    println!("{}", generated::trees(3000.0).unwrap());
    println!("{}", generated::holders(3000.0));
    println!("{}", generated::feeds(1000.0).unwrap());
    collect();
    assert_eq!(live_objects(), base, "cycles through suspended generators and pending reactions are reclaimed");
    generated::registered(200.0).unwrap();
    collect();
    println!("cleaned {}", generated::cleanups().unwrap());
    assert_eq!(live_objects(), base, "registered cycles are reclaimed");
    generated::keep().unwrap();
    let kept = live_objects() - base;
    generated::trees(1000.0).unwrap();
    generated::holders(1000.0);
    collect();
    assert_eq!(live_objects() - base, kept, "reachable cycles survive");
    println!("{}", String::from_utf16(&generated::kept().unwrap()).unwrap());
    generated::forget();
    collect();
    assert_eq!(live_objects(), base, "released cycles are reclaimed");
    println!("{}", generated::settled().unwrap());
    collect();
    assert_eq!(live_objects(), base, "settled cycles are reclaimed");
    println!("ok");
}
`;

test('reference cycles through suspended generators and pending reactions are reclaimed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-suspended-cycles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(root, 'entry.ts'), SUSPENDED_SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  // Node.js leaves when (and whether) it collects to its engine: every cleanup runs here.
  const expected = [String(js.trees(3000)), String(js.holders(3000)), String(await js.feeds(1000)), 'cleaned 400'];
  js.keep();
  expected.push(js.kept(), String(await js.settled()), 'ok');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(emitter ? ['--emitter', emitter] : [])]);
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  // The values the suspended computations captured are in frames their holders trace.
  assert.match(generated, /impl __tsr_object::Object for HolderTsrObject \{\n {4}const CYCLIC: bool = true;/u);
  assert.match(generated, /__tsr_gen::Gen<.*?>>::new_traced\((?:__tsr_)?frame\.share\(\), move \|(?:__tsr_)?co\|/u);
  assert.match(generated, /__tsr_agen::AsyncGen<.*?>>::new_traced\((?:__tsr_)?frame\.share\(\), move \|(?:__tsr_)?co\|/u);
  assert.match(generated, /__tsr_async::spawn_traced\((?:__tsr_)?frame\.share\(\), async move/u);
  assert.match(generated, /\.then_traced\(/u);
  writeFileSync(join(root, 'main.rs'), SUSPENDED_MAIN);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Cdebug-assertions=on', 'main.rs', '-o', executable]);
  assert.deepEqual(run(executable, []).split(/\r?\n/u), expected);
});

// Cycles through what suspended bodies keep: a copy of an array and the loop's element kept
// across an await, a local holding a new object across an await, a copy kept across a yield, an
// async generator's local and a `for await` loop's iterator, and reactions of
// `Promise.all`, `allSettled`, `race` and `any`. Then objects a FinalizationRegistry
// watches, a cycle kept from outside, and bodies suspended and resumed while another thread's
// collections reach them.
const SPILLED_SOURCE = `
class Node {
  children: Node[] = [];
  parent: Node | undefined;
  never = new Promise<number>(() => {});
  task: Promise<number> | undefined;
  walker: Generator<string> | undefined;
  stream: AsyncGenerator<string> | undefined;
  constructor(readonly label: string) {}
  add(label: string): Node {
    const child = new Node(label);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  async ready(): Promise<number> { return this.label.length; }
  // A copy of the children and the loop's element, kept across each await.
  async visit(): Promise<number> {
    let total = 0;
    for (const c of [...this.children]) {
      total += await c.ready();
      total += await c.never;
    }
    return total;
  }
  // A local holding a new object that points back, kept across an await.
  async hold(): Promise<number> {
    const kid = new Node('kid');
    kid.parent = this;
    const v = await this.never;
    return v + kid.label.length;
  }
  async gather(): Promise<number> {
    const values = await Promise.all([this.never, this.ready()]);
    return values.length;
  }
  async settle(): Promise<number> {
    const values = await Promise.allSettled([this.never, this.ready()]);
    return values.length;
  }
  async first(): Promise<number> {
    return await Promise.race([this.never, this.children[0]!.never]);
  }
  async any(): Promise<number> {
    return await Promise.any([this.never, this.children[0]!.never]);
  }
  *walk(): Generator<string> {
    const copy = [...this.children];
    for (const c of copy) yield c.label;
  }
  async *items(): AsyncGenerator<string> {
    const kid = new Node('k');
    kid.parent = this;
    yield kid.label;
    yield String(await this.never);
  }
  async drain(): Promise<number> {
    let count = 0;
    const source = new Node('src');
    source.add('s');
    source.stream = source.items();
    for await (const label of source.stream) count += label.length + (await this.never);
    return count;
  }
}
class Kept {
  static node: Node | undefined;
  static recent: Node | undefined;
}
export async function suspended(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const root = new Node('r' + i);
    root.add('a');
    root.add('b');
    root.task = root.visit();
    const holder = new Node('h');
    holder.task = holder.hold();
    const all = new Node('all');
    all.task = all.gather();
    const settled = new Node('settled');
    settled.task = settled.settle();
    const race = new Node('race');
    race.add('x');
    race.task = race.first();
    const any = new Node('any');
    any.add('y');
    any.task = any.any();
    const walker = new Node('w');
    walker.add('z');
    walker.walker = walker.walk();
    total += walker.walker.next().value === 'z' ? 1 : 0;
    const feed = new Node('f');
    feed.stream = feed.items();
    const step = await feed.stream.next();
    total += step.done ? 0 : step.value.length;
    const drain = new Node('d');
    drain.task = drain.drain();
  }
  await Promise.resolve();
  return total;
}
class Count { n = 0; }
class Cleanup {
  static count: Count | undefined;
  static registry: FinalizationRegistry<number> | undefined;
}
export async function registered(n: number): Promise<void> {
  const count = new Count();
  const registry = new FinalizationRegistry<number>(() => { count.n++; });
  Cleanup.count = count;
  Cleanup.registry = registry;
  for (let i = 0; i < n; i++) {
    const root = new Node('g');
    root.add('a');
    root.task = root.visit();
    registry.register(root, i);
    const all = new Node('p');
    all.task = all.gather();
    registry.register(all, i);
  }
}
export async function cleanups(): Promise<number> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const cleaned = Cleanup.count?.n ?? -1;
  Cleanup.count = undefined;
  Cleanup.registry = undefined;
  return cleaned;
}
export async function keep(): Promise<void> {
  const root = new Node('kept');
  root.add('first');
  root.add('second');
  root.task = root.visit();
  root.walker = root.walk();
  root.walker.next();
  Kept.node = root;
}
export function kept(): string {
  const walker = Kept.node?.walker;
  if (!walker) return 'gone';
  const step = walker.next();
  return (step.done ? 'done' : step.value) + ' ' + (Kept.node?.children.length ?? -1);
}
export function forget(): void { Kept.node = undefined; Kept.recent = undefined; }
// Bodies suspended and resumed while another thread collects: each step awaits a promise
// settled by a job, so the bodies resume as the loop goes on.
class Ticker {
  children: Ticker[] = [];
  parent: Ticker | undefined;
  never = new Promise<number>(() => {});
  task: Promise<number> | undefined;
  constructor(readonly id: number) {}
  async tick(rounds: number): Promise<number> {
    let total = 0;
    for (let r = 0; r < rounds; r++) {
      for (const c of [...this.children]) total += await Promise.resolve(c.id);
    }
    return total + (await this.never);
  }
}
class Shared { static recent: Ticker | undefined; }
export async function churn(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const t = new Ticker(i);
    const c = new Ticker(1);
    c.parent = t;
    t.children.push(c);
    t.task = t.tick(3);
    Shared.recent = t;
    const done = new Ticker(2);
    total += await Promise.resolve(done.id);
  }
  Shared.recent = undefined;
  return total;
}
// Another thread takes handles to what churn made and drops them, so its collections reach the
// suspended bodies.
export function steal(): number {
  const t = Shared.recent;
  return t ? t.children.length : 0;
}
`;

const SPILLED_MAIN = `
#[allow(dead_code, unused_imports)]
mod generated;
use generated::__tsr_object::{collect, live_objects};
use std::sync::atomic::{AtomicBool, Ordering};
static DONE: AtomicBool = AtomicBool::new(false);
fn main() {
    collect();
    let base = live_objects();
    println!("{}", generated::suspended(2000.0).unwrap());
    collect();
    assert_eq!(live_objects(), base, "cycles through suspended locals and combinators are reclaimed");
    generated::registered(200.0).unwrap();
    collect();
    println!("cleaned {}", generated::cleanups().unwrap());
    assert_eq!(live_objects(), base, "registered cycles are reclaimed");
    generated::keep().unwrap();
    let kept = live_objects() - base;
    generated::suspended(500.0).unwrap();
    collect();
    assert_eq!(live_objects() - base, kept, "reachable cycles survive");
    println!("{}", String::from_utf16(&generated::kept().unwrap()).unwrap());
    generated::forget();
    collect();
    assert_eq!(live_objects(), base, "released cycles are reclaimed");
    let thief = std::thread::spawn(|| {
        let mut seen = 0.0;
        while !DONE.load(Ordering::SeqCst) {
            seen += generated::steal();
            collect();
        }
        seen
    });
    println!("{}", generated::churn(3000.0).unwrap());
    DONE.store(true, Ordering::SeqCst);
    let _ = thief.join().unwrap();
    collect();
    assert_eq!(live_objects(), base, "cycles collected while other threads run are reclaimed");
    println!("ok");
}
`;

test('reference cycles through suspended locals and combinators are reclaimed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-spilled-cycles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(root, 'entry.ts'), SPILLED_SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  // Node.js leaves when (and whether) it collects to its engine: every cleanup runs here.
  const expected = [String(await js.suspended(2000)), 'cleaned 400'];
  await js.keep();
  expected.push(js.kept(), String(await js.churn(3000)), 'ok');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(emitter ? ['--emitter', emitter] : [])]);
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  // The loop iterates a copy the body moves into its frame with the element while it waits.
  assert.match(generated, /(?:__tsr_)?frame\.spill\(\((?:__tsr_)?items,c,\), /u);
  assert.match(generated, /(?:__tsr_)?frame\.spill\(\(kid,\), /u);
  // A body that captured nothing traced gets a frame for its locals.
  assert.match(generated, /Frame::new\(\(\), \|_, _\| \{\}\)/u);
  writeFileSync(join(root, 'main.rs'), SPILLED_MAIN);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Cdebug-assertions=on', 'main.rs', '-o', executable]);
  assert.deepEqual(run(executable, []).split(/\r?\n/u), expected);
});

// Cycles through what suspended bodies could not move into their frames before: a local a
// nested function captures, a local an `if` condition tests, a `yield*` delegate (of a
// generator and of an async generator), the values `Promise.all` and `allSettled` gathered
// before the others settle, a request waiting in an async generator's queue, a rejected
// promise's thrown object (an `Error` subclass and another class), and an erased generator
// adapter. Then objects a FinalizationRegistry watches, cycles kept from outside that stay
// usable, and bodies suspended and resumed while another thread's collections reach them.
const HELD_SOURCE = `
class Node {
  children: Node[] = [];
  parent: Node | undefined;
  never = new Promise<number>(() => {});
  nodes = new Promise<Node>(() => {});
  task: Promise<number> | undefined;
  walker: Generator<string> | undefined;
  stream: AsyncGenerator<string> | undefined;
  iter: Iterator<string> | undefined;
  constructor(readonly label: string) {}
  add(label: string): Node {
    const child = new Node(label);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  async make(): Promise<Node> {
    const made = new Node('m');
    made.parent = this;
    return made;
  }
  async captured(): Promise<number> {
    const kid = new Node('kid');
    kid.parent = this;
    const size = () => kid.label.length + this.children.length;
    const v = await this.never;
    return v + size();
  }
  async tested(): Promise<number> {
    const kid = new Node('t');
    kid.parent = this;
    if (kid.label.length > 0) {
      await this.never;
    }
    return kid.label.length;
  }
  *walk(): Generator<string> {
    for (const c of [...this.children]) yield c.label;
  }
  *delegating(): Generator<string> {
    yield* this.walk();
  }
  async *items(): AsyncGenerator<string> {
    yield String(await this.never);
  }
  async *relay(): AsyncGenerator<string> {
    const kid = new Node('k');
    kid.parent = this;
    yield* this.items();
    yield kid.label;
  }
  async gather(): Promise<number> {
    const values = await Promise.all([this.make(), this.never]);
    return values[0].label.length + values[1];
  }
  async gatherAll(): Promise<number> {
    const values = await Promise.all([this.make(), this.nodes]);
    return values.length;
  }
  async settle(): Promise<number> {
    const values = await Promise.allSettled([this.make(), this.nodes]);
    return values.length;
  }
  async fails(): Promise<number> {
    throw new Failure(this);
  }
  async throws(): Promise<number> {
    throw new Thrown(this);
  }
  *counted(): Generator<string, number> {
    yield this.label;
    return 1;
  }
}
class Failure extends Error {
  constructor(readonly node: Node) { super('failed ' + node.label); }
}
class Thrown {
  constructor(readonly node: Node) {}
}
export async function held(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = new Node('a');
    a.task = a.captured();
    const b = new Node('b');
    b.task = b.tested();
    const c = new Node('c');
    c.add('x');
    c.add('y');
    c.walker = c.delegating();
    total += c.walker.next().value === 'x' ? 1 : 0;
    const d = new Node('d');
    d.stream = d.relay();
    void d.stream.next();
    const e = new Node('e');
    e.task = e.gather();
    const f = new Node('f');
    f.task = f.gatherAll();
    const g = new Node('g');
    g.task = g.settle();
    const h = new Node('h');
    h.task = h.fails();
    h.task.catch(() => 0);
    const k = new Node('k');
    k.task = k.throws();
    k.task.catch(() => 0);
    const l = new Node('l');
    const iter: Iterator<string> = l.counted();
    l.iter = iter;
    total += iter.next().done ? 0 : 1;
    const q = new Node('q');
    q.stream = q.items();
    void q.stream.next();
    void q.stream.next();
  }
  await Promise.resolve();
  return total;
}
class Count { n = 0; }
class Cleanup {
  static count: Count | undefined;
  static registry: FinalizationRegistry<number> | undefined;
}
export async function registered(n: number): Promise<void> {
  const count = new Count();
  const registry = new FinalizationRegistry<number>(() => { count.n++; });
  Cleanup.count = count;
  Cleanup.registry = registry;
  for (let i = 0; i < n; i++) {
    const a = new Node('a');
    a.task = a.captured();
    registry.register(a, i);
    const c = new Node('c');
    c.add('x');
    c.walker = c.delegating();
    c.walker.next();
    registry.register(c, i);
    const h = new Node('h');
    h.task = h.fails();
    h.task.catch(() => 0);
    registry.register(h, i);
  }
}
export async function cleanups(): Promise<number> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const cleaned = Cleanup.count?.n ?? -1;
  Cleanup.count = undefined;
  Cleanup.registry = undefined;
  return cleaned;
}
class Kept {
  static node: Node | undefined;
  static failed: Promise<number> | undefined;
}
export async function keep(): Promise<void> {
  const root = new Node('kept');
  root.add('first');
  root.add('second');
  root.add('third');
  root.task = root.captured();
  root.walker = root.delegating();
  root.walker.next();
  const failing = new Node('failing');
  failing.add('child');
  Kept.failed = failing.fails();
  Kept.failed.catch(() => 0);
  Kept.node = root;
}
export async function kept(): Promise<string> {
  const walker = Kept.node?.walker;
  const failed = Kept.failed;
  if (!walker || !failed) return 'gone';
  const step = walker.next();
  let reason = 'none';
  try {
    await failed;
  } catch (error) {
    if (error instanceof Failure) reason = error.message + ' ' + error.node.children[0]!.label;
  }
  return (step.done ? 'done' : step.value) + ' ' + reason;
}
export function forget(): void { Kept.node = undefined; Kept.failed = undefined; }
// Bodies suspended and resumed while another thread collects: each round awaits values a
// combinator gathers, a captured local and a delegate stay with the body as it goes on.
class Ticker {
  children: Ticker[] = [];
  parent: Ticker | undefined;
  never = new Promise<number>(() => {});
  task: Promise<number> | undefined;
  constructor(readonly id: number) {}
  async echo(): Promise<Ticker> {
    const made = new Ticker(1);
    made.parent = this;
    return made;
  }
  async tick(rounds: number): Promise<number> {
    const kid = new Ticker(2);
    kid.parent = this;
    const read = () => kid.id + this.id;
    let total = 0;
    for (let r = 0; r < rounds; r++) {
      const values = await Promise.all([this.echo(), Promise.resolve(r)]);
      total += read() + values[0].id + values[1];
    }
    return total + (await this.never);
  }
}
class Shared { static recent: Ticker | undefined; }
export async function churn(n: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const t = new Ticker(i);
    const c = new Ticker(1);
    c.parent = t;
    t.children.push(c);
    t.task = t.tick(3);
    Shared.recent = t;
    const done = new Ticker(2);
    total += await Promise.resolve(done.id);
  }
  Shared.recent = undefined;
  return total;
}
export function steal(): number {
  const t = Shared.recent;
  return t ? t.children.length : 0;
}
`;

const HELD_MAIN = `
#[allow(dead_code, unused_imports)]
mod generated;
use generated::__tsr_object::{collect, live_objects};
use std::sync::atomic::{AtomicBool, Ordering};
static DONE: AtomicBool = AtomicBool::new(false);
fn main() {
    collect();
    let base = live_objects();
    println!("{}", generated::held(2000.0).unwrap());
    collect();
    assert_eq!(live_objects(), base, "cycles through locals, delegates, gathered values, requests and errors are reclaimed");
    generated::registered(200.0).unwrap();
    collect();
    println!("cleaned {}", generated::cleanups().unwrap());
    assert_eq!(live_objects(), base, "registered cycles are reclaimed");
    generated::keep().unwrap();
    let kept = live_objects() - base;
    generated::held(500.0).unwrap();
    collect();
    assert_eq!(live_objects() - base, kept, "reachable cycles survive");
    println!("{}", String::from_utf16(&generated::kept().unwrap()).unwrap());
    generated::forget();
    collect();
    assert_eq!(live_objects(), base, "released cycles are reclaimed");
    let thief = std::thread::spawn(|| {
        let mut seen = 0.0;
        while !DONE.load(Ordering::SeqCst) {
            seen += generated::steal();
            collect();
        }
        seen
    });
    println!("{}", generated::churn(3000.0).unwrap());
    DONE.store(true, Ordering::SeqCst);
    let _ = thief.join().unwrap();
    collect();
    assert_eq!(live_objects(), base, "cycles collected while other threads run are reclaimed");
    println!("ok");
}
`;

test('reference cycles through captured locals, delegates, gathered values and errors are reclaimed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-held-cycles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(root, 'entry.ts'), HELD_SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  // Node.js leaves when (and whether) it collects to its engine: every cleanup runs here.
  const expected = [String(await js.held(2000)), 'cleaned 600'];
  await js.keep();
  expected.push(await js.kept(), String(await js.churn(3000)), 'ok');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
    ...(emitter ? ['--emitter', emitter] : [])]);
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  // A captured local lives in a cell its frame traces; a delegate moves into the frame.
  assert.match(generated, /= (?:__tsr_)?frame\.local\(/u);
  assert.match(generated, /(?:__tsr_)?frame\.spill\(\((?:__tsr_)?inner,/u);
  // Gathered values and thrown objects are traced.
  assert.match(generated, /__tsr_async::all_erased_traced\(/u);
  assert.match(generated, /__tsr_async::all_traced\(/u);
  assert.match(generated, /__tsr_async::all_settled_traced\(/u);
  assert.match(generated, /fn __tsr_thrown_trace\(value: /u);
  writeFileSync(join(root, 'main.rs'), HELD_MAIN);
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Cdebug-assertions=on', 'main.rs', '-o', executable]);
  assert.deepEqual(run(executable, []).split(/\r?\n/u), expected);
});

// A promise callback capturing two union values that can hold objects traces each in its frame:
// the traces are separate statements (Clippy reads `} if let` on one line as a missing else).
test('a frame tracing several captured union values builds warning-free', async t => {
  await compareAwaited(t, `
class Item {
  task: Promise<string> | undefined;
  constructor(readonly label: string) {}
}
function describe(x: Item | string): string { return typeof x === 'string' ? x : x.label; }
export async function frames(): Promise<string> {
  const item = new Item('one');
  const a: Item | string = Math.random() < 2 ? item : 'a';
  const b: Item | number = Math.random() < 2 ? new Item('two') : 2;
  item.task = Promise.resolve(1).then(n => describe(a) + ' ' + (typeof b === 'number' ? b : b.label) + ' ' + n);
  return await item.task;
}
`, ['frames']);
});
