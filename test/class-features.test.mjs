import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';

const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-class-features-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

// Every exported function takes no arguments and returns a string; each runs in Node and in Rust.
const SOURCE = `
// Generic classes: one class per instantiation, inside and outside generic code.
class BoundedMap<K, V> {
  private readonly entries = new Map<K, V>();
  constructor(private readonly limit: number) {}
  get size(): number { return this.entries.size; }
  get(key: K): V | undefined { return this.entries.get(key); }
  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }
}
interface Seen<V> { fingerprint: string; value: V }
class Cache<V> {
  private readonly seen: BoundedMap<string, Seen<V>>;
  constructor(limit = 3) { this.seen = new BoundedMap(limit); }
  remember(id: string, value: V): void { this.seen.set(id, { fingerprint: id + '!', value }); }
  check(id: string): string { const prior = this.seen.get(id); return prior ? prior.fingerprint : 'fresh'; }
}
abstract class Converter<S> {
  abstract parse(text: string): S;
  abstract show(value: S): string;
  run(text: string): string { return '[' + this.show(this.parse(text)) + ']'; }
}
class NumberConverter extends Converter<number> {
  parse(text: string): number { return Number(text) * 2; }
  show(value: number): string { return String(value); }
}
class WordConverter extends Converter<string[]> {
  parse(text: string): string[] { return text.split(' '); }
  show(value: string[]): string { return value.join('|'); }
}
class TreeNode<T> {
  children: TreeNode<T>[] = [];
  parent: TreeNode<T> | undefined;
  constructor(readonly value: T) {}
  add(value: T): TreeNode<T> { const child = new TreeNode(value); child.parent = this; this.children.push(child); return child; }
  depth(): number { return this.parent ? this.parent.depth() + 1 : 0; }
}
class Pair<A, B> {
  constructor(readonly a: A, readonly b: B) {}
  swap(): Pair<B, A> { return new Pair(this.b, this.a); }
}
class Failure<D> extends Error {
  constructor(readonly detail: D) { super('failed'); this.name = 'Failure'; }
}
function wrap<T>(value: T): TreeNode<T> { return new TreeNode(value); }
function fails(n: number): number { if (n > 1) throw new Failure<number>(n); return n; }
export function generics(): string {
  const map = new BoundedMap<string, number>(2);
  map.set('a', 1); map.set('b', 2); map.set('c', 3);
  const cache = new Cache<boolean>();
  cache.remember('x', true);
  const converters: Converter<number>[] = [new NumberConverter()];
  const root = new TreeNode('r');
  root.add('a').add('b');
  const deep = new TreeNode(1).add(2).add(3);
  const pair = new Pair(1, 'one').swap();
  const flag = wrap(true);
  let caught = '';
  try { fails(5); } catch (e) { if (e instanceof Failure) caught = e.name + ' ' + e.message; }
  return \`\${map.size},\${map.get('a') ?? -1},\${map.get('c')},\${cache.check('x')},\${cache.check('y')},\${converters[0]!.run('21')},\`
    + \`\${new WordConverter().run('a b')},\${root.children[0]!.children[0]!.depth()},\${deep.depth()},\${pair.a},\${pair.b},\`
    + \`\${flag.value},\${root instanceof TreeNode},\${deep instanceof TreeNode},\${caught}\`;
}

// Generic methods: one method per set of argument types.
class Parser {
  depth = 0;
  constructor(readonly text: string) {}
  nest<T>(parse: () => T): T { this.depth++; const result = parse(); this.depth--; return result; }
  static pick<T>(items: T[], index: number): T | undefined { return items[index]; }
}
class Holder<T> {
  constructor(readonly value: T) {}
  combine<U>(other: Holder<U>, join: (a: T, b: U) => string): string { return join(this.value, other.value); }
}
export function genericMethods(): string {
  const p = new Parser('x');
  const n = p.nest(() => p.depth * 10);
  const s = p.nest(() => p.text + p.depth);
  const joined = new Holder(2).combine(new Holder('z'), (a, b) => b + a);
  return \`\${n} \${s} \${Parser.pick(['a', 'b'], 1)} \${Parser.pick([1, 2], 0)} \${joined} \${p.depth}\`;
}

// #private methods, accessors and static members.
class Counter {
  #n = 1;
  static #count = 0;
  #inc(): number { return ++this.#n; }
  get #twice(): number { return this.#n * 2; }
  set #twice(v: number) { this.#n = v / 2; }
  static #make(): Counter { Counter.#count++; return new Counter(); }
  static create(): Counter { return Counter.#make(); }
  run(): number { this.#twice = 10; return this.#inc() + this.#twice + Counter.#count; }
}
export function privates(): string { return String(Counter.create().run()); }

// super.property reads and writes the base class's accessors on this object.
class Named {
  protected stored = 'a';
  get name(): string { return this.stored; }
  set name(value: string) { this.stored = value.toUpperCase(); }
  greet(): string { return 'hi'; }
}
class Renamed extends Named {
  override get name(): string { return 'b' + super.name; }
  override set name(value: string) { super.name = value + '!'; }
  both(): string { return super.greet() + super.name; }
}
export function supers(): string {
  const r = new Renamed();
  const before = r.name + ' ' + r.both();
  r.name = 'x';
  return before + ' ' + r.name;
}

// Static blocks run as the modules load (at compile time); the statics keep what they leave.
const BASE = 10;
class Table {
  static squares: number[] = [];
  static names = new Map<string, number>();
  static total = 0;
  static {
    for (let i = 0; i < 4; i++) Table.squares.push(i * i + BASE);
    this.names.set('first', Table.squares[0] ?? 0);
    Table.total = Table.squares.reduce((sum, n) => sum + n, 0);
  }
  static describe(): string { return Table.squares.join(' ') + ' ' + Table.names.get('first') + ' ' + Table.total; }
}
export function statics(): string { Table.total++; return Table.describe(); }

// A class held by a module constant.
const Point = class {
  constructor(public x: number, public y: number) {}
  sum(): number { return this.x + this.y; }
};
class Point3 extends Point {
  constructor(x: number, y: number, public z: number) { super(x, y); }
  override sum(): number { return super.sum() + this.z; }
}
export function expressions(): string {
  const p = new Point3(1, 2, 3);
  return p.sum() + ' ' + new Point(4, 5).sum() + ' ' + (p instanceof Point);
}

// A class extending Array: an object with identity whose elements Array's members read.
interface Attr { readonly name: string; readonly value: string }
class AttrList extends Array<Attr> {
  item(index: number): Attr | null {
    return index >= 0 && index < this.length ? (this[index] ?? null) : null;
  }
  getNamedItem(name: string): Attr | null {
    for (let i = 0; i < this.length; i++) {
      const attr = this[i];
      if (attr && attr.name === name) return attr;
    }
    return null;
  }
  add(name: string, value: string): void { this.push({ name, value }); }
  get names(): string { return this.map(a => a.name).join('+'); }
}
const EMPTY_ATTRS: AttrList = new AttrList();
// A class extending Array with its own constructor and fields, changed in place.
let made = 0;
class Stack extends Array<number> {
  readonly label: string;
  hits = 0;
  constructor(label: string) {
    super();
    made++;
    this.label = label;
    this.push(1, 2);
  }
  top(): number | undefined { this.hits++; return this[this.length - 1]; }
}
class PlainResults extends Array<number> {
  static get [Symbol.species](): ArrayConstructor { return Array; }
  constructor() { super(); made++; }
}
export function speciesResults(): string {
  const before = made;
  const source = new PlainResults();
  source.push(2, 3, 4);
  const mapped = source.map(n => n * 2);
  const filtered = source.filter(n => n > 2);
  const tail = source.slice(1);
  return mapped.join(',') + ':' + filtered.join(',') + ':' + tail.join(',') + ':' + (made - before);
}
let visits = 0;
function visit(list: PlainResults): PlainResults { visits++; return list; }
export function arrayMethodResults(): string {
  const list = new PlainResults();
  list.push(4, 1, 3, 2, 5);
  const alias = visit(list).sort((a, b) => a - b).copyWithin(1, 0, 4);
  const out = [String(alias === list), String(visits), alias.join(',')];
  const reversed = list.reverse();
  out.push(String(reversed === list), reversed.join(','));
  out.push(list.reverse().fill(8, -2).join(','), list.copyWithin(-3, 0, -1).join(','));
  const removed = list.splice(-4, 2, 6, 7);
  out.push(removed.join(','), list.join(','), list.splice(2).join(','), list.join(','));
  const words = new Words();
  words.push('a', 'b', 'c', 'd');
  words.copyWithin(0, 1);
  out.push(words.describe(), words.copyWithin(1, 3, 1).describe(), words.splice(0, 1).join(','));
  return out.join('|');
}
class Words extends Array<string> {
  tag = 'p';
  describe(): string { return this.tag + ':' + this.join(','); }
}
export function arrayChanges(): string {
  // Sharing ordinary number arrays must not turn Stack's own fields into indices.
  const ordinary = [1, 2];
  ordinary.length = 1;
  const s = new Stack('s');
  let out = ordinary.length + ':' + s.label + s.length + ',' + made + ',';
  out += s.push(5, 6) + ',' + s.pop() + ',' + s.shift() + ',' + s.unshift(9) + ',';
  s.splice(1, 1, 7, 8);
  out += s.join('-') + ',';
  s.splice(-1);
  s[0] = 4;
  s[s.length] = 3;
  out += s.join('-') + ',' + s.top() + s.hits + ',';
  s.sort((a, b) => b - a);
  out += s.join('-') + ',';
  s.reverse();
  s.fill(0, 1, 2);
  out += s.join('-') + ',';
  s.length = 1;
  out += s.join('-') + ',' + s.length + ',' + String(s.pop() ?? -1) + String(s.pop() ?? -1) + String(s.shift() ?? -2);
  const w = new Words();
  w.push('b', 'a');
  w.sort();
  out += ',' + w.describe() + ',' + w.map(x => x + x).join('') + ',' + w.filter(x => x > 'a').length + ',' + (w instanceof Array);
  return out;
}
class Elem {
  private cache?: AttrList;
  constructor(readonly attrs: string[]) {}
  get attributes(): AttrList {
    if (this.cache) return this.cache;
    if (this.attrs.length === 0) return EMPTY_ATTRS;
    const list = new AttrList();
    for (let i = 0; i < this.attrs.length; i += 2) list.push({ name: this.attrs[i]!, value: this.attrs[i + 1]! });
    this.cache = list;
    return list;
  }
}
export function arrayClasses(): string {
  const e = new Elem(['a', '1', 'b', '2']);
  const list = e.attributes;
  const out: string[] = [];
  for (const a of list) out.push(a.name + '=' + a.value);
  e.attributes.add('c', '3');
  const missing = list.item(9) === null;
  const some = list.some(a => a.value === '2');
  const copy = Array.from(list);
  copy.pop();
  const values = [...list].map(a => a.value).join('');
  out.push(String(list.length), list.item(1)?.value ?? 'none', String(missing), list.getNamedItem('c')?.value ?? '-',
    String(copy.length), values, list.names, String(list instanceof AttrList),
    String(list instanceof Array), String(e instanceof Array), String(new Elem([]).attributes.length), String(some),
    list[0]?.name ?? '', String(list === e.attributes));
  return out.join(',');
}

// Objects made while the modules load: module constants and static fields holding them.
class Counter2 {
  count = 0;
  constructor(readonly label: string, readonly step: number) {}
  bump(): number { this.count += this.step; return this.count; }
}
const shared = new Counter2('shared', 2);
class Registry {
  static main = new Counter2('main', 1);
  static all: Counter2[] = [new Counter2('a', 10), new Counter2('b', 20)];
  static total(): number { let t = 0; for (const c of Registry.all) t += c.count; return t; }
}
export function moduleObjects(): string {
  shared.bump();
  const main = Registry.main;
  main.bump();
  Registry.main.bump();
  for (const c of Registry.all) c.bump();
  Registry.all.push(new Counter2('c', 5));
  return \`\${shared.bump()} \${shared.label} \${Registry.main.count} \${Registry.total()} \${Registry.all.length}\`;
}

// Static accessors, static members shared by every instantiation of a generic class, and a
// module-level let holding a class expression that nothing assigns again.
class Config {
  static #level = 1;
  static names: string[] = [];
  static get level(): number { return Config.#level; }
  static set level(v: number) { Config.#level = Math.max(0, v); Config.names.push('set' + v); }
  static get summary(): string { return \`\${Config.level}:\${Config.names.join('/')}\`; }
}
class SubConfig extends Config {}
class Tagged<T> {
  static created = 0;
  static ids: string[] = [];
  static readonly kind = 'tagged';
  static { Tagged.created = 100; }
  readonly id: number;
  constructor(readonly value: T) { Tagged.created++; this.id = Tagged.created; Tagged.ids.push(String(this.id)); }
  static report(): string { return \`\${Tagged.kind}:\${Tagged.created}:\${Tagged.ids.join('|')}\`; }
  static get total(): number { return Tagged.created; }
}
let Shape2 = class { constructor(public x: number) {} twice(): number { return this.x * 2; } };
class Shape3 extends Shape2 { more(): number { return this.twice() + 1; } }
export function staticMembers(): string {
  const before = Config.level;
  Config.level = 5;
  Config.level = -2;
  const a = new Tagged(1);
  const b = new Tagged('x');
  return \`\${before} \${Config.level} \${Config.summary} \${SubConfig.level} \${a.id} \${b.id} \${Tagged.report()} \${Tagged.total} \`
    + \`\${new Shape2(2).twice() + new Shape3(5).more()}\`;
}

// Class instances passed where an interface of methods is expected, named or not.
interface Shape { area(): number; name(): string }
class Square implements Shape {
  constructor(private side: number) {}
  area(): number { return this.side * this.side; }
  name(): string { return 'square' + this.side; }
}
class Circle implements Shape {
  constructor(private r: number) {}
  area(): number { return 3 * this.r * this.r; }
  name(): string { return 'circle'; }
}
function total(shapes: Shape[]): number { let t = 0; for (const s of shapes) t += s.area(); return t; }
function square(n: number): Square { return new Square(n); }
function nameOf(s: Shape): string { return s.name(); }
export function interfaces(): string {
  const s: Shape = new Square(2);
  const shapes: Shape[] = [s, new Square(3), new Circle(1), square(4)];
  return total(shapes) + ' ' + nameOf(new Circle(2)) + ' ' + nameOf(square(5)) + ' ' + s.name();
}
// Fields holding function values: tested and called, and holding functions that change a
// parameter in place.
type Bump = (xs: number[], n: number) => void;
function bumpIt(xs: number[], n: number): void { xs.push(n); xs[0] = 7; }
class Button {
  onClick: (() => string) | undefined;
  bump: Bump | undefined;
  always: Bump = bumpIt;
  constructor(readonly label: string) {}
}
export function functionFields(): string {
  const b = new Button('a');
  let out = b.onClick ? b.onClick() : 'none';
  b.onClick = () => b.label + '!';
  const click = b.onClick;
  out += click ? click() : 'none';
  if (b.onClick) out += b.onClick();
  out += b.onClick?.() ?? '';
  b.bump = bumpIt;
  const xs: number[] = [1];
  if (b.bump) b.bump(xs, 3);
  const bump = b.bump;
  bump?.(xs, 4);
  b.always(xs, 5);
  return out + ' ' + xs.join(',');
}
// A union of a class with string: told apart by typeof and instanceof, compared by identity.
class El {
  readonly children: XNode[] = [];
  parent: El | null = null;
  constructor(readonly tag: string) {}
  add(n: XNode): void { if (typeof n !== 'string') n.parent = this; this.children.push(n); }
  get text(): string {
    let out = '';
    for (const c of this.children) out += typeof c === 'string' ? c : c.text;
    return out;
  }
  get first(): XNode | null { return this.children[0] ?? null; }
}
type XNode = El | string;
function kindOf(n: XNode): string { return n instanceof El ? 'el:' + n.tag : 'text:' + n; }
export function classStringUnions(): string {
  const root = new El('r');
  const b = new El('b');
  b.add('inner');
  root.add('hello ');
  root.add(b);
  root.add(' world');
  let out = root.text + '|';
  for (const c of root.children) out += kindOf(c) + ',' + typeof c + ',';
  const first = root.first;
  out += first === null ? 'none' : typeof first === 'string' ? first : first.tag;
  out += String(root.children[1] === b) + String(root.children[0] === 'hello ') + String(root.children[1] === root.children[2]);
  const n: XNode = b;
  if (typeof n !== 'string') out += n.tag + (n.parent === root);
  return out;
}

// Objects made while the modules load, held in two places, keep one identity; an exported
// constant holds its object; a static block fills #private statics.
class Pin { n = 0; constructor(readonly name: string) {} }
class Pins { static a = new Pin('a'); static b: Pin[] = [Pins.a, new Pin('b')]; }
const sharedPin = new Pin('s');
class Holders { static x: Pin = sharedPin; static y: Pin[] = [sharedPin]; }
export const exportedPin = new Pin('e');
export function sharedModuleObjects(): string {
  const a = Pins.a;
  a.n++;
  const s = sharedPin;
  s.n += 2;
  exportedPin.n = 5;
  return Pins.a.n + ',' + (Pins.b[0]?.n ?? -1) + ',' + (Pins.b[0] === Pins.a) + ',' + exportedPin.n + ','
    + (Holders.x === sharedPin) + ',' + (Holders.y[0] === Holders.x) + ',' + Holders.x.n + ',' + exportedPin.name;
}
class Squares {
  static #codes: number[] = [];
  static #count = 0;
  static {
    for (let i = 0; i < 5; i++) Squares.#codes.push(i * i);
    Squares.#count = Squares.#codes.length;
  }
  static code(i: number): number { return Squares.#codes[i] ?? -1; }
  static get count(): number { return Squares.#count; }
}
export function privateStaticBlock(): string { return Squares.code(3) + ',' + Squares.count + ',' + Squares.code(9); }
`;

test('generic classes, private members, super accessors, static blocks and class expressions match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js).filter(name => typeof js[name] === 'function');
  const lines = names.map(name => String(js[name]()));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl<T: Show> Show for Result<T, generated::__tsr_error::Error> {',
    '    fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("err {e}") } }',
    '}',
    'fn main() {',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('class features fail closed where they would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['class L extends Array<number> { constructor() { super(); } }\nexport function f(): number { const l = new L(); l.push(2, 1); return l.splice(1).length; }', /splice of a L makes its result with the class.s constructor/u],
    ['class L extends Array<number> {}\nexport function f(): number { const l = new L(); l.push(1); l.length += 2; return l.length; }', /increasing the length of a L creates unsupported holes/u],
    ['class L extends Array<number> {}\nexport function f(): number { return new L(3).length; }', /with arguments is unsupported/u],
    ['let n = 0;\nclass L extends Array<number> { constructor() { super(); n++; } }\nexport function f(): number { const l = new L(); l.push(1); return l.map(x => x).length + n; }', /makes its result with the class's constructor \(Symbol.species\)/u],
    ['class L extends Array<number> { constructor() { super(2); } }\nexport function f(): number { return new L().length; }', /super\(...\) of a class extending Array with arguments is unsupported/u],
    ['let hits = 0; class L extends Array<number> { static get [Symbol.species]() { hits++; return Array; } }\nexport function f(): number { return new L().slice().length + hits; }', /species getter must return the built-in Array without effects/u],
    ['class L extends Array<number> {}\nclass M extends L {}\nexport function f(): number { return new M().length; }', /extending a class that extends Array is unsupported/u],
    ['class L extends Array<number> {}\nfunction total(xs: number[]): number { return xs.length; }\nexport function f(): number { return total(new L()); }', /expected array<f64>, got class<L>/u],
    ['class P { next: P | undefined = undefined; static root: P | undefined; static { const p = new P(); p.next = p; P.root = p; } }\nexport function f(): boolean { return P.root?.next === P.root; }', /reaches itself/u],
    ['class A { m<T>(x: T): T { return x; } }\nclass B extends A { override m<T>(x: T): T { return x; } }\nexport function f(): number { return new B().m(1); }', /a generic method cannot override a method/u],
    ['class Base { k = 1; }\nclass G<T> extends Base { constructor(readonly v: T) { super(); } }\nfunction make<T>(v: T): G<T> { return new G(v); }\nexport function f(): number { return make(1).k; }', /must be instantiated with concrete types outside generic code/u],
    ['class A { n = 0; set v(x: number) { this.n = x; } }\nclass B extends A { y(): number { return super.v; } }\nexport function f(): number { return new B().y(); }', /the base class defines no getter v/u],
    ['class A { m(): number { return 1; } }\nclass B extends A { y(): number { const g = super.m; return g(); } }\nexport function f(): number { return new B().y(); }', /a method cannot be used as a value/u],
    ['let counter = 0;\nclass A { static n = 0; static { counter++; A.n = counter; } }\nexport function f(): number { return A.n; }', /a static initialization block may only use its class/u],
    ['export function f(k: number): number { let t = 0; for (let j = 0; j < k; j++) { const C = class { x(): number { return j; } }; j++; t += new C().x(); } return t; }', /class expressions are unsupported/u],
    ['let C = class { x = 1; };\nexport function f(): number { C = class { x = 2; }; return new C().x; }', /unsupported module state type/u],
    ['class C { static #v = 1; static get n(): number { return C.#v; } static set n(x: number) { C.#v = x; } }\nexport function f(): number { C.n += 2; return C.n; }', /compound assignment through an accessor is unsupported/u],
    ['type Bump = (xs: number[]) => void;\nclass B { bump: Bump | undefined; }\nexport function f(): number { const b = new B(); b.bump = xs => { xs.push(1); }; const a: number[] = []; b.bump?.(a); return a.length; }', /array parameters are borrowed read-only/u],
    ['class E { t = 1; }\ntype N = E | string;\nfunction g(n: N): string { return String(n); }\nexport function f(): string { return g(new E()); }', /converting a union with an object member to a string is unsupported/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
