import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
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
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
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

test('classes fail closed where Rust would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  const counter = 'class Counter { items: number[] = []; count = 0; add(n: number): void { this.items.push(n); } }\n';
  for (const [source, message] of [
    ['export function f(): number { const C = class { x = 1; }; return new C().x; }', /class expressions are unsupported/u],
    ['function dec(target: unknown, context: ClassDecoratorContext): void {}\n@dec class A { x = 1; }\nexport function f(): number { return new A().x; }', /decorators are unsupported/u],
    ['function make() { return class { x = 1; }; }\nclass A extends make() {}\nexport function f(): number { return new A().x; }', /extends must name a class declared in the compiled modules/u],
    ['class Bag extends Map<string, number> {}\nexport function f(): number { return new Bag().size; }', /subclassing the built-in Map is unsupported/u],
    ['class D { [key: string]: number; }\nexport function f(): number { return 1; }', /only numeric index signatures are supported on classes/u],
    ['class D { [i: number]: number; }\nexport function f(): number { return 1; }', /an index signature type must include undefined/u],
    ['class E { ["x"] = 1; }\nexport function f(): number { return new E().x; }', /computed member names are unsupported/u],
    [counter + 'export function f(): number { const c = new Counter(); const k = "count"; return c[k]; }', /computed member access on objects is unsupported/u],
    ['function keep(a: A): number { return 1; }\nclass A { x = 0; constructor() { keep(this); } }\nclass B extends A {}\nexport function f(): number { return new B().x; }', /a base class constructor runs before the object exists/u],
    ['function keep(a: A): number { return 1; }\nclass A { x: number; constructor() { keep(this); this.x = 1; } }\nexport function f(): number { return new A().x; }', /uses `this` before field x is assigned/u],
    ['class A { static x = 1; static make(): number { return this.x; } }\nexport function f(): number { return A.make(); }', /`this` in static methods is unsupported/u],
    [counter + 'export function f(): number { const c = new Counter(); c.add(1); for (const n of c.items) c.add(n); return c.items.length; }', /may change that field in place/u],
    [counter + 'function grab(c: Counter): number[] { return c.items; }\nexport function f(): number { return grab(new Counter()).length; }', /returning an array, dictionary, Map or Set read from a field/u],
    [counter + 'export function f(): number { const c = new Counter(); const all = [c.items]; return all.length; }', /would share it in JavaScript/u],
    ['class A { k = 1; f = (n: number): number => n + this.k; }\nexport function f(): number { return new A().f(1); }', /function value cannot use `this`/u],
    ['class G<T> { static n = 0; constructor(readonly v: T) {} }\nexport function f(): number { return new G(1).v; }', /static members of generic classes are unsupported/u],
    ['let seen = 0;\nclass A { static n = 0; static { seen++; A.n = 1; } }\nexport function f(): number { return A.n + seen; }', /a static initialization block may only use its class/u],
    ['class Oops { x = 1; }\nexport function f(): number { if (Math.abs(1) > 0) throw new Oops(); return 1; }', /only objects of classes extending Error can be thrown/u],
    ['class A { m(): number { return 1; } }\nexport function f(): number { const a = new A(); const g = a.m; return g(); }', /a method cannot be used as a value/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
