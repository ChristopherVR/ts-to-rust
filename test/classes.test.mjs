import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-classes-'));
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

// Every exported function takes no arguments; each runs in Node and in Rust.
const SOURCE = `
class Counter {
  count = 0;
  private step: number;
  static created = 0;
  constructor(step = 1) {
    this.step = step;
    Counter.created++;
  }
  increment(): number {
    this.count += this.step;
    return this.count;
  }
  get double(): number { return this.count * 2; }
  get value(): number { return this.count; }
  set value(v: number) { this.count = v; }
  static describe(): string { return 'created ' + Counter.created; }
}

// Two handles to one object share its state; === compares identity.
export function counters(): string {
  const a = new Counter(2);
  const b = a;
  a.increment();
  b.increment();
  const c = new Counter();
  c.value = 10;
  c.increment();
  const found = new Map<string, Counter>([['k', a]]).get('k');
  return \`\${a.count} \${b.count} \${a.double} \${c.value} \${a === b} \${a === c} \${found === a} \${found !== c} \${Counter.describe()}\`;
}

class Account {
  #balance = 0;
  readonly owner: string;
  private history: number[] = [];
  tags = new Map<string, number>();
  constructor(owner: string) {
    this.owner = owner;
  }
  deposit(amount: number): void {
    this.#balance += amount;
    this.history.push(amount);
    this.tags.set('d' + this.history.length, amount);
  }
  get balance(): number { return this.#balance; }
  summary(): string {
    return \`\${this.owner}:\${this.#balance}:\${this.history.length}:\${this.history.join('+')}:\${this.tags.size}\`;
  }
}

export function privates(): string {
  const a = new Account('ann');
  a.deposit(5);
  a.deposit(7);
  const removed = a.tags.delete('d1');
  return a.summary() + ' ' + a.balance + ' ' + removed;
}

abstract class Shape {
  constructor(readonly name: string) {}
  abstract area(): number;
  describe(): string { return \`\${this.name} \${this.area()}\`; }
}
class Rect extends Shape {
  constructor(public w: number, public h: number) { super('rect'); }
  area(): number { return this.w * this.h; }
}
class Square extends Rect {
  constructor(side: number) { super(side, side); }
  override describe(): string { return 'square ' + super.describe(); }
}
class Circle extends Shape {
  constructor(private r: number) { super('circle'); }
  area(): number { return 3 * this.r * this.r; }
}
function totalArea(shapes: readonly Shape[]): number {
  let total = 0;
  for (const s of shapes) total += s.area();
  return total;
}

// Overrides dispatch through base-typed handles; instanceof follows the hierarchy.
export function inheritance(): string {
  const list: Shape[] = [new Rect(2, 3), new Square(2), new Circle(1)];
  const out: string[] = [];
  for (const s of list) {
    out.push(s.describe() + (s instanceof Rect ? ' R' : '') + (s instanceof Square ? ' S' : '') + (s instanceof Shape ? ' X' : ''));
  }
  return out.join(';') + ' ' + totalArea(list);
}

class Base {
  protected v = 1;
  get value(): number { return this.v; }
  set value(x: number) { this.v = x; }
  scaled(k = 2): number { return this.value * k; }
}
class Doubler extends Base {
  override get value(): number { return this.v * 2; }
  override set value(x: number) { this.v = x + 1; }
}

export function accessors(): string {
  const items: Base[] = [new Base(), new Doubler()];
  for (const b of items) b.value = 5;
  return items.map(b => \`\${b.value}/\${b.scaled()}/\${b.scaled(3)}\`).join(' ');
}

class AppError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}
class NotFound extends AppError {
  constructor(what: string) { super(what + ' missing', 'E404'); }
}
class Plain extends Error {}
class Named extends Error {
  override name = 'Named';
}

function find(n: number): number {
  if (n < 0) throw new NotFound('item' + n);
  if (n === 0) throw new Plain('zero');
  if (n > 100) throw new Plain();
  if (n === 50) throw new Named('half');
  return n;
}
export function errorNotFound(): number { return find(-1); }
export function errorPlain(): number { return find(0); }
export function errorEmpty(): number { return find(101); }
export function errorNamed(): number { return find(50); }
export function errorNone(): number { return find(4); }
export function errorFields(): string {
  const e = new NotFound('x');
  const p = new Plain('y');
  return \`\${e.message}|\${e.name}|\${e.code}|\${e instanceof AppError}|\${e instanceof Error}|\${p.name}|\${p instanceof AppError}\`;
}

interface Slot { label: string; item: Counter }
export function containers(): string {
  const c = new Counter();
  const map = new Map<string, Counter>();
  map.set('a', c);
  const arr = [c, new Counter()];
  const rec: Slot = { label: 'x', item: c };
  map.get('a')!.increment();
  arr[0]!.increment();
  rec.item.increment();
  arr[1]!.increment();
  return \`\${c.count} \${arr[1]!.count} \${map.size} \${arr[0] === rec.item}\`;
}

// A method that calls another method on the same object while reading a field.
class Log {
  items: string[] = [];
  label = 'n';
  add(x: string): void { this.items.push(this.render(x)); }
  render(x: string): string { return this.label + ':' + x + ':' + this.items.length; }
}
export function reentrant(): string {
  const log = new Log();
  log.add('a');
  log.add('b');
  log.label = 'm';
  log.add('c');
  return log.items.join(',');
}

class Tree {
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
  count(): number { return 1 + this.children.reduce((n, c) => n + c.count(), 0); }
}
export function trees(): string {
  const root = new Tree('r');
  const a = root.add('a');
  a.add('b').add('c');
  root.add('d');
  return \`\${root.count()} \${a.children[0]!.children[0]!.path()} \${a.parent === root}\`;
}

class Registry {
  static instances = new Map<string, number>();
  static register(name: string): number {
    const next = (Registry.instances.get(name) ?? 0) + 1;
    Registry.instances.set(name, next);
    return next;
  }
}
export function statics(): string {
  Registry.register('a');
  Registry.register('b');
  return \`\${Registry.register('a')} \${Registry.instances.size}\`;
}

class Builder {
  private parts: string[] = [];
  factor = 3;
  add(part: string): this {
    // Both values are computed before either is pushed.
    this.parts.push(part, String(this.parts.length));
    return this;
  }
  build(): string { return this.parts.join('-') + '/' + (this.parts[2] ?? '?'); }
  scale(xs: readonly number[]): number[] { return xs.map(x => x * this.factor); }
}
export function fluent(): string {
  const b = new Builder();
  return new Builder().add('a').add('b').build() + ' ' + b.scale([1, 2]).join(',');
}
// Optional and defaulted flags, also through super(...) with and without the argument.
class Flagged {
  hidden: boolean;
  strict: boolean;
  constructor(hidden?: boolean, strict = false) { this.hidden = !hidden; this.strict = strict; }
}
class Strict extends Flagged {
  constructor() { super(true, true); }
}
class Loose extends Flagged {
  constructor() { super(); }
}
function negate(b?: boolean): boolean { return !b; }
export function flags(): string {
  const s = new Strict();
  const l = new Loose();
  const f = new Flagged(false);
  const parts = [s.hidden, s.strict, l.hidden, l.strict, f.hidden, negate(true), negate()];
  return parts.map(p => p ? 'y' : 'n').join('');
}
`;

test('classes match JavaScript: shared handles, dispatch, statics and errors', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js);
  const outcome = f => { try { return String(f()); } catch (error) { return 'err ' + String(error); } };
  const lines = names.map(name => outcome(js[name]));
  success(compile());
  const generated = readFileSync(join(root, 'generated.rs'), 'utf8');
  assert.match(generated, /pub struct Handle<T: Object>\(Arc<Node<T>>\);/u);
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show> Show for Result<T, generated::__tsr_error::Error> {',
    '    fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("err {e}") } }',
    '}',
    // Handles are Send + Sync, so objects can cross threads.
    'fn assert_shared<T: Send + Sync>() {}',
    'fn main() {',
    '    assert_shared::<generated::Counter>();',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('a thrown error object carries the instance for a later catch', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
export class Limit extends Error {
  constructor(readonly limit: number) {
    super('over ' + limit);
    this.name = 'Limit';
  }
}
export function check(n: number): number {
  if (n > 3) throw new Limit(3);
  return n;
}
`);
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    let error = generated::check(5.0).unwrap_err();',
    '    let value = error.value.as_ref().unwrap().downcast_ref::<generated::Limit>().unwrap();',
    '    println!("{error} {}", generated::limit_new(1.0) == *value);',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), 'Limit: over 3 false');
});

// A constructor that assigns its parameters (`options = options || {}`) works on mutable
// copies of them; the object it was given is still shared with the caller. `a || b` of an
// `a` that is always undefined is `b`.
test('constructors assigning their parameters match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
function twice(x: number): number {
  return x * 2;
}
type Options = { locator?: boolean; name?: string; scale?: undefined };
export class Parser {
  locator: boolean;
  name: string;
  scale: (x: number) => number;
  constructor(options?: Options, count?: number) {
    options = options || {};
    // A field no caller sets is always undefined: the fallback.
    this.scale = options.scale || twice;
    count = (count ?? 0) + 1;
    if (options.locator === undefined) {
      options.locator = true;
    }
    this.locator = options.locator;
    this.name = (options.name ?? 'none') + count;
  }
}
export function main(): string {
  const shared: Options = { name: 'x' };
  const a = new Parser(shared, 2);
  return String(new Parser().locator) + ' ' + String(new Parser({ locator: false }).locator) + ' ' + a.name + ' '
    + String(shared.locator) + ' ' + new Parser().name + ' ' + a.scale(21);
}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main().unwrap()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
});

// `a?.b` of a class value that may be `null` or `undefined`: both end the chain.
test('optional chains on values that may be null or undefined match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
export class Item {
  name: string;
  next: Item | null | undefined;
  constructor(name: string, next: Item | null | undefined) {
    this.name = name;
    this.next = next;
  }
}
function describe(item: Item): string {
  return String(item.next?.name) + ':' + String(item.next?.next?.name);
}
export function main(): string {
  const tail = new Item('tail', null);
  return [describe(new Item('a', undefined)), describe(tail), describe(new Item('b', tail)),
    describe(new Item('c', new Item('d', new Item('e', undefined))))].join(' ');
}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
});

test('Array subclass compound element/length writes, ++/--, and push/unshift spread match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
class Nums extends Array<number> {
  bump(i: number, delta: number): number {
    this[i]! += delta;
    this[i]!++;
    return this[i]!;
  }
  shrink(): number {
    return this.length--;
  }
  appendAll(xs: number[]): number {
    return this.push(...xs);
  }
  prependAll(xs: number[]): number {
    return this.unshift(...xs);
  }
}
class Words extends Array<string> {}

let recvCalls = 0;
let idxCalls = 0;
function getNums(xs: Nums): Nums { recvCalls++; return xs; }
function getIdx(i: number): number { idxCalls++; return i; }
function replaceFirst(xs: Nums): number { xs[0] = 100; return 5; }
function popOne(xs: Nums): number { xs.pop(); return 1; }

export function main(): string {
  const out: string[] = [];

  // 1. Compound arithmetic, exponentiation, bitwise element writes (statement & expression).
  const a = new Nums();
  a.push(10, 20, 3, 25, 12, 5, 16, 7);
  a[0]! += 5;
  a[1]! -= 4;
  a[2]! *= 7;
  a[3]! /= 5;
  a[4]! %= 5;
  a[5]! **= 3;
  a[6]! >>= 2;
  a[7]! <<= 1;
  out.push(a.join(','));

  const b = new Nums();
  b.push(0b1101, 0b1010, 0b1100, -8);
  b[0]! &= 0b1011;
  b[1]! |= 0b0101;
  b[2]! ^= 0b1010;
  b[3]! >>>= 1;
  out.push(b.join(','));

  // Non-null assertion, ++/--, expression position, and out-of-bounds append semantics.
  const c = new Nums();
  c.push(1, 2, 3);
  c[0]! += 10;
  c[1]!++;
  ++c[2]!;
  const postInc = c[0]!++;
  const preInc = ++c[1]!;
  const postDec = c[2]!--;
  const preDec = --c[0]!;
  const exprAdd = (c[1]! += 4);
  const exprAssign = (c[2] = 99);
  c[c.length]! |= 7;
  c[c.length]! += 1;
  out.push([postInc, preInc, postDec, preDec, exprAdd, exprAssign].join(':') + ':' + c.join(','));

  // RHS mutates the same element: JS reads old element before evaluating RHS.
  const d = new Nums();
  d.push(1);
  d[0]! += replaceFirst(d);
  out.push(d.join(','));

  // 2. String Array subclass += (statement, expression, non-null assertion, append).
  const w = new Words();
  w.push('hi', 'n=');
  w[0]! += '!';
  w[0]! += '?';
  w[1]! += 42;
  const ws = (w[0]! += '_end');
  w[w.length]! += '!';
  out.push(ws + '|' + w.join(','));

  // 3. Compound length writes and ++/-- on length.
  const lenList = new Nums();
  lenList.push(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
  lenList.length >>= 1;
  const afterSub = (lenList.length -= 2);
  lenList.length *= 0.5;
  lenList.length += -1;
  const oldLen = lenList.length--;
  const newLen = --lenList.length;
  out.push([afterSub, oldLen, newLen].join(':') + ':' + lenList.join(','));

  const lenRhs = new Nums();
  lenRhs.push(1, 2, 3, 4);
  lenRhs.length -= popOne(lenRhs);
  const setExpr = (lenRhs.length = 2);
  out.push(setExpr + ':' + lenRhs.join(','));

  // 4. Single evaluation of receiver and index.
  recvCalls = 0;
  idxCalls = 0;
  const s = new Nums();
  s.push(10, 20, 30, 40);
  getNums(s)[getIdx(1)]! += 5;
  const sPost = getNums(s)[getIdx(2)]!++;
  getNums(s).length -= 1;
  const sLenPost = getNums(s).length--;
  out.push([recvCalls, idxCalls, sPost, sLenPost].join(':') + ':' + s.join(','));

  // 5. Methods on subclass via this.
  const m = new Nums();
  m.push(4, 5, 6);
  const bumped = m.bump(1, 10);
  const shrunk = m.shrink();
  const pushedLen = m.appendAll([7, 8]);
  const unshiftedLen = m.prependAll([1, 2]);
  out.push([bumped, shrunk, pushedLen, unshiftedLen].join(':') + ':' + m.join(','));

  // 6. Spread in push and unshift (plain array, Array subclass, self-spread, empty spread, expr & stmt, receiver once).
  const p = new Nums();
  p.push(1, 2);
  const q = new Nums();
  q.push(3, 4);
  const l1 = p.push(...q, 5);
  p.push(...[6, 7]);
  p.push(...[]);
  const l2 = p.push(99, ...p);
  const u = new Nums();
  u.push(10, 20);
  const l3 = u.unshift(0, ...q, 9);
  u.unshift(...[100]);
  const l4 = u.unshift(...u);
  const popSpread = new Nums();
  popSpread.push(1, 2, 3);
  popSpread.push(popSpread.pop()!, ...[4, 5]);
  recvCalls = 0;
  getNums(q).push(...[8, 9]);
  const w2 = new Words();
  w2.push('a');
  w2.push(...['b', 'c']);
  w2.unshift('start', ...w2);
  out.push([String(l1), String(l2), p.join(','), String(l3), String(l4), u.join(','), popSpread.join(','),
    String(recvCalls), q.join(','), w2.join(',')].join('|'));

  return out.join('\\n');
}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
});

test('classes fail closed where Rust would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  const counter = 'class Counter { items: number[] = []; count = 0; add(n: number): void { this.items.push(n); } }\n';
  for (const [source, message] of [
    ['export function f(k: number): number { let t = 0; for (let j = 0; j < k; j++) { const C = class { x(): number { return j; } }; j++; t += new C().x(); } return t; }', /class expressions are unsupported/u],
    ['class B { x = 2; }\nfunction dec(t: typeof A, c: ClassDecoratorContext) { return B; }\n@dec class A { x = 1; }\nexport function f(): number { return new A().x; }', /a class decorator replacing the class is unsupported/u],
    ['function make() { return class { x = 1; }; }\nclass A extends make() {}\nexport function f(): number { return new A().x; }', /extends must name a class declared in the compiled modules/u],
    ['class Bag extends Uint8Array {}\nexport function f(): number { return 1; }', /subclassing the built-in Uint8Array is unsupported/u],
    ['class D { [key: string]: number; }\nexport function f(): number { return 1; }', /only numeric index signatures are supported on classes/u],
    ['class D { [i: number]: number; }\nexport function f(): number { return 1; }', /an index signature type must include undefined/u],
    ['class E { ["x"] = 1; }\nexport function f(): number { return new E().x; }', /computed member names are unsupported/u],
    [counter + 'export function f(): number { const c = new Counter(); const k = "count"; return c[k]; }', /computed member access on objects is unsupported/u],
    ['function keep(a: A): number { return 1; }\nclass A { x = 0; constructor() { keep(this); } }\nclass B extends A {}\nexport function f(): number { return new B().x; }', /a base class constructor runs before the object exists/u],
    ['function keep(a: A): number { return 1; }\nclass A { x: number; constructor() { keep(this); this.x = 1; } }\nexport function f(): number { return new A().x; }', /uses `this` before field x is assigned/u],
    ['class A { static x = 1; static make(): number { return this.x; } }\nexport function f(): number { return A.make(); }', /`this` in static methods is unsupported/u],
    [counter + 'export function f(): number { const c = new Counter(); c.add(1); for (const n of c.items) c.add(n); return c.items.length; }', /may change that field in place/u],
    // Returning or storing a collection field shares it (test/shared-collections.test.mjs).
    ['class A { k = 1; f = (n: number): number => n + this.k; }\nexport function f(): number { return new A().f(1); }', /function value cannot use `this`/u],

    ['let seen = 0;\nclass A { static n = 0; static { seen++; A.n = 1; } }\nexport function f(): number { return A.n + seen; }', /a static initialization block may only use its class/u],
    ['class Oops { x = 1; toString(): string { return "oops"; } }\nexport function f(): number { if (Math.abs(1) > 0) throw new Oops(); return 1; }', /throwing an object of a class that defines toString\(\) is unsupported/u],
    ['class A { m(): number { return 1; } }\nexport function f(): number { const a = new A(); const g = a.m; return g(); }', /a method cannot be used as a value/u],
    ['class L extends Array<number> {}\nexport function f(): number { const l = new L(); l.push(1); l[0] ??= 2; return l[0]!; }', /\?\?= on an element of a L is unsupported/u],
    ['class L extends Array<number> {}\nexport function f(): number { const l = new L(); l.push(1); l.length ??= 0; return l.length; }', /\?\?= on the length of a L is unsupported/u],
    ['class L extends Array<number> {}\nexport function f(): number { const l = new L(); const positions: [number, number] = [0, 1]; l.splice(...positions); return l.length; }', /splice requires explicit positions/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
