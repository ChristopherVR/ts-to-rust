import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { frontEnd } from './support/front-end.mjs';

// Decorators (both flavours), accessor fields, mixins and classes declared in functions. Node
// runs no decorators natively: the reference is tsc's output for the project's options, run in
// Node, as the compiler's own compile-time evaluation runs it.
const OPTIONS = { strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, target: 'ES2022',
  module: 'ESNext', moduleResolution: 'Bundler' };

function workspace(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-decorators-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const files = new Map();
  const write = (path, text) => {
    files.set(path, text);
    writeFileSync(join(root, path), text);
  };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { ...OPTIONS, ...options }, include: ['*.ts'] }));
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  // tsc's output of every module, run in Node: each exported function's result.
  const reference = () => {
    mkdirSync(join(root, 'ref'), { recursive: true });
    for (const [path, text] of files) {
      if (!path.endsWith('.ts')) continue;
      const js = ts.transpileModule(text, { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022, useDefineForClassFields: options.useDefineForClassFields,
        experimentalDecorators: Boolean(options.experimentalDecorators) } }).outputText;
      writeFileSync(join(root, 'ref', path.replace(/\.ts$/u, '.js')), js);
    }
    const js = createRequire(join(root, 'ref', 'index.js'))('./entry.js');
    const names = Object.keys(js);
    // A thrown error shows as the compiled program's Err value does.
    const show = name => {
      try {
        return String(js[name]());
      } catch (error) {
        return `err ${error}`;
      }
    };
    return { names, lines: names.map(show) };
  };
  return { root, run, write, compile, reference };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

function matchesNode(t, sources, options) {
  const { root, run, write, compile, reference } = workspace(t, options);
  for (const [path, text] of Object.entries(sources)) write(path, text);
  const { names, lines } = reference();
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    ...(readFileSync(join(root, 'generated.rs'), 'utf8').includes('mod __tsr_error')
      ? ['impl<T: Show> Show for Result<T, generated::__tsr_error::Error> { fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("err {e}") } } }'] : []),
    'fn main() {',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
}

test('standard decorators run in tsc\'s order and their replacements match JavaScript', t => {
  matchesNode(t, { 'deco.ts': `export const trace: string[] = [];
export function tag(name: string) {
  trace.push('evaluate ' + name);
  return function (_value: unknown, context: DecoratorContext): void {
    trace.push(\`apply \${name} to \${context.kind} \${String(context.name)}\${'static' in context && context.static ? ' static' : ''}\`);
  };
}
export function counted<This, Args extends unknown[], Return>(target: (this: This, ...args: Args) => Return, context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Return>) {
  let calls = 0;
  const label = String(context.name).toUpperCase();
  return function (this: This, ...args: Args): Return {
    calls++;
    trace.push(\`\${label}#\${calls}\`);
    return target.call(this, ...args);
  };
}
export function doubled(_value: undefined, context: ClassFieldDecoratorContext) {
  trace.push('double ' + String(context.name));
  return (initial: number): number => initial * 2;
}
export function plus(n: number) {
  return (_value: undefined, _context: ClassFieldDecoratorContext) => (initial: number): number => initial + n;
}
`, 'entry.ts': `import { trace, tag, counted, doubled, plus } from './deco';

@tag('class A')
class A {
  @tag('field x') x = 1;
  @tag('method m1') @tag('method m2') m(): number { return this.x; }
  @tag('static s') static s(): number { return 2; }
  @tag('static field') static sf = 3;
  @tag('getter g') get g(): number { return 4; }
}

class B {
  @doubled @plus(10) total = 5;
  @plus(1) @doubled other = 5;
  @doubled static base = 21;
  @counted ping(n: number): number { return n + 1; }
  @counted pong(): string { return 'pong'; }
  @counted static make(): B { return new B(); }
}

function memo(target: (this: Cache, key: string) => number, context: ClassMethodDecoratorContext<Cache, (this: Cache, key: string) => number>) {
  const seen: string[] = [];
  return function (this: Cache, key: string): number {
    if (!seen.includes(key)) seen.push(key);
    return target.call(this, key) * 10 + seen.length;
  };
}
class Cache {
  hits = 0;
  @memo lookup(key: string): number { this.hits++; return key.length; }
}

function bound<This>(target: (this: This) => string, context: ClassGetterDecoratorContext<This, string>) {
  return function (this: This): string { return '[' + target.call(this) + ']'; };
}
function clamp(target: (this: Temp, v: number) => void, context: ClassSetterDecoratorContext<Temp, number>) {
  return function (this: Temp, v: number): void { target.call(this, Math.max(0, Math.min(100, v))); };
}
class Temp {
  #value = 20;
  @bound get label(): string { return \`\${this.#value}C\`; }
  @clamp set value(v: number) { this.#value = v; }
  get value(): number { return this.#value; }
}

export function order(): string {
  return trace.join('; ') + ' | ' + A.sf + ' ' + new A().m();
}
export function replaced(): string {
  const b = B.make();
  const c = new Cache();
  const out: string[] = [String(b.total), String(b.other), String(B.base), String(b.ping(1)), String(b.ping(2)), b.pong(), String(B.make().ping(5)), String(c.lookup("ab")), String(c.lookup("xyz")), String(c.lookup("ab")), String(c.hits)];
  const t = new Temp();
  t.value = 500;
  out.push(String(t.value));
  t.value = -3;
  return out.join(',') + ' ' + t.label + ' ' + t.value + ' ' + trace.slice(-8).join(' ');
}
` });
});

test('accessor fields, accessor decorators, private methods and initializers match JavaScript', t => {
  matchesNode(t, { 'deco.ts': `export const log: string[] = [];
function stamp(text: string): string { return '<' + text + '>'; }
export function wrap(prefix: string) {
  return function <This>(target: (this: This, x: string) => string, context: ClassMethodDecoratorContext<This, (this: This, x: string) => string>) {
    const name = String(context.name);
    return function (this: This, x: string): string { log.push(name); return stamp(prefix + target.call(this, x)); };
  };
}
export function register(_target: unknown, context: ClassMethodDecoratorContext) {
  context.addInitializer(function () { log.push('init ' + String(context.name)); });
}
`, 'entry.ts': `import { log, wrap, register } from './deco';

function tracked<This, V>(target: ClassAccessorDecoratorTarget<This, V>, context: ClassAccessorDecoratorContext<This, V>): ClassAccessorDecoratorResult<This, V> {
  const name = String(context.name);
  return {
    get(this: This): V { log.push('get ' + name); return target.get.call(this); },
    set(this: This, value: V): void { log.push('set ' + name); target.set.call(this, value); },
    init(this: This, value: V): V { log.push('init ' + name); return value; },
  };
}
function twice(target: ClassAccessorDecoratorTarget<Box, number>, context: ClassAccessorDecoratorContext<Box, number>) {
  return { init: (v: number): number => v * 2 };
}

class Box {
  @tracked accessor size: number = 3;
  @twice accessor weight = 5;
  accessor plain = 'p';
  static accessor shared = 7;
  @wrap('#') #secret(x: string): string { return x + '!'; }
  @wrap('>') reveal(x: string): string { return this.#secret(x); }
}

class Widget {
  id: number;
  constructor(id: number) { this.id = id; }
}
class Button extends Widget {
  constructor(id: number) { super(id); }
  @register click(): string { return 'click' + this.id; }
}

export function accessors(): string {
  const b = new Box();
  b.size = b.size + 1;
  b.plain = b.plain + 'q';
  Box.shared = Box.shared + 1;
  return \`\${b.size} \${b.weight} \${b.plain} \${Box.shared} \${b.reveal('hi')} \${log.join(',')}\`;
}
export function initializers(): string {
  const a = new Button(1);
  const b = new Button(2);
  return a.click() + b.click() + ' ' + log.slice(-4).join(',');
}
` });
});

test('experimentalDecorators run in tsc\'s order and their replacements match JavaScript', t => {
  matchesNode(t, { 'entry.ts': `const trace: string[] = [];
function log(name: string) {
  trace.push('evaluate ' + name);
  return function (target: object, key: string, descriptor: PropertyDescriptor): void {
    trace.push(\`apply \${name} to \${key}\${typeof target === 'function' ? ' static' : ''}\`);
  };
}
function cls(name: string) {
  trace.push('evaluate ' + name);
  return function (target: Function): void { trace.push('apply ' + name + ' ' + target.name); };
}
function prop(name: string) {
  trace.push('evaluate ' + name);
  return function (target: object, key: string): void { trace.push('apply ' + name + ' ' + key); };
}
function param(name: string) {
  trace.push('evaluate ' + name);
  return function (target: object, key: string | undefined, index: number): void { trace.push(\`apply \${name} \${String(key)} \${index}\`); };
}
@cls('class 1') @cls('class 2')
class A {
  @prop('field') x = 1;
  constructor(@param('ctor p0') a: number, @param('ctor p1') b: number) { this.x = a + b; }
  @log('m1') @log('m2') m(@param('m p0') v: number): number { return v; }
  @log('s') static s(): number { return 1; }
  @log('acc') get g(): number { return 2; }
  @prop('static field') static sf = 1;
}

function timed(target: object, key: string, descriptor: PropertyDescriptor): PropertyDescriptor {
  const original = descriptor.value as (this: Calc, n: number) => number;
  let runs = 0;
  descriptor.value = function (this: Calc, n: number): number {
    runs++;
    trace.push(\`\${key} run \${runs}\`);
    return original.call(this, n) + 1000;
  };
  return descriptor;
}
function upper(target: object, key: string, descriptor: PropertyDescriptor): void {
  const get = descriptor.get as (this: Calc) => string;
  descriptor.get = function (this: Calc): string { return get.call(this).toUpperCase(); };
}
class Calc {
  base = 2;
  @timed square(n: number): number { return n * n * this.base; }
  @upper get name(): string { return 'calc' + this.base; }
  @timed static half(n: number): number { return n / 2; }
}
export function order(): string { return trace.join('; ') + ' ' + new A(1, 2).x; }
export function replaced(): string {
  const c = new Calc();
  return [c.square(3), c.square(4), Calc.half(5)].join(',') + ' ' + c.name + ' ' + trace.slice(-3).join(';');
}
` }, { experimentalDecorators: true });
});

test('stateless mixins constructed inside functions match JavaScript', t => {
  matchesNode(t, { 'mixins.ts': `
type C = new (...args: any[]) => object;
export function Tagged<T extends C>(Base: T, tag: string) {
  return class extends Base {
    label = tag;
    constructor(...args: any[]) { super(...args); this.label += '!'; }
  };
}
export function Counted<T extends C>(Base: T) {
  return class extends Base { count = 1; };
}
`, 'entry.ts': `
import { Tagged, Counted } from './mixins';
class User { constructor(public name: string) {} }
function run(name: string): string {
  const Active = Counted(Tagged(User, 'active'));
  const x = new Active(name);
  const y = new Active('other');
  x.count++;
  const z = new (Tagged(User, 'new'))(name);
  return [x.name, x.label, String(x.count), y.label, String(y.count), z.label, String(z instanceof User)].join(':');
}
export function inside(): string { return run('a') + '|' + run('b'); }
` });
});

// A mixin applied in a function and used as a value is a class made each time the function runs
// (src/local-classes.mjs), as the call makes one.
test('mixin applications in functions used as values match JavaScript', t => {
  matchesNode(t, { 'entry.ts': `
type C = new (...args: any[]) => object;
function Stamped<B extends C>(Base: B) { return class extends Base { stamp = 7; }; }
function Named<B extends C>(Base: B) { return class Labelled extends Base { l = 2; }; }
class User { constructor(public name: string = 'u') {} }
function make() {
  const Local = Stamped(User);
  return Local;
}
function make2() { return Named(User); }
function check(): boolean { const Local = Stamped(User); const o = new Local(); return o instanceof Local; }
export function values(): string {
  const A = make();
  const B = make();
  const a = new A('x');
  const n = make2();
  return \`\${A === B} \${a instanceof A} \${a instanceof B} \${a instanceof User} \${a.name} \${a.stamp} [\${A.name}] \${n.name} \${typeof A} \${new n('z').l} \${check()}\`;
}
` });
});

test('each mixin application is a class of its own, named as JavaScript names it', t => {
  matchesNode(t, { 'entry.ts': `
type Ctor<T = {}> = new (...args: any[]) => T;
function Tagged<B extends Ctor>(Base: B) { return class extends Base { tag = 't'; }; }
function Named<B extends Ctor>(Base: B) { return class Labelled extends Base { label = 'l'; }; }
class User { id = 1; }
const A = Tagged(User);
const B = Tagged(User);
const L = Named(A);
function sealed<T extends Ctor>(target: T, context: ClassDecoratorContext) { return class extends target { s = 1; }; }
@sealed class Widget { w = 2; }
export function identity(): string {
  const a = new A();
  const l = new L();
  return \`\${A === B} \${A !== B} \${A === A} \${a instanceof A} \${a instanceof B} \${a instanceof User} \${l instanceof A} \${l instanceof B} \`
    + \`[\${A.name}] [\${B.name}] \${L.name} [\${Widget.name}]\`;
}
` });
});

test('mixins and classes declared in functions match JavaScript', t => {
  matchesNode(t, { 'mixins.ts': `export type Constructor<T = {}> = new (...args: any[]) => T;
function pad(n: number): string { return n < 10 ? '0' + n : String(n); }
export function Timestamped<TBase extends Constructor>(Base: TBase) {
  return class extends Base {
    stamp = 7;
    stampText(): string { return 'T' + pad(this.stamp); }
  };
}
export function Tagged<TBase extends Constructor<{ name: string }>>(Base: TBase, tag: string) {
  return class Tagged extends Base {
    static count = 0;
    tags: string[] = [tag];
    constructor(...args: any[]) {
      super(...args);
      Tagged.count++;
    }
    describe(): string { return \`\${this.name}#\${this.tags.join('+')}\`; }
  };
}
export function Activatable<TBase extends Constructor>(Base: TBase) {
  return class extends Base {
    active = false;
    activate(): void { this.active = true; }
  };
}
`, 'entry.ts': `import { Timestamped, Tagged, Activatable } from './mixins';

class User {
  constructor(public name: string, public age: number = 30) {}
  greet(): string { return 'hi ' + this.name; }
}
class Admin extends Timestamped(Tagged(User, 'admin')) {
  level = 2;
  override greet(): string { return super.greet() + '!' + this.describe(); }
}
const ActiveUser = Activatable(Timestamped(User));
const Guest = Tagged(User, 'guest');

export function mixins(): string {
  const a = new Admin('ann');
  const u = new ActiveUser('bob', 5);
  u.activate();
  const g = new Guest('cy');
  const g2 = new Guest('dee', 1);
  return [a.greet(), a.stampText(), String(a.level), String(a.age), String(a instanceof User), String(a instanceof Admin),
    String(u.active), String(u.age), u.stampText(), String(u instanceof User), g.describe(), g2.describe(), String(g2.age),
    String(Guest.count)].join(' ');
}

function scale(factor: number): number { return factor * 3; }
export function local(): string {
  class Point {
    constructor(public x: number, public y: number) {}
    len(): number { return Math.abs(this.x) + Math.abs(this.y); }
    static origin(): string { return 'o'; }
  }
  const Point3 = class extends Point {
    constructor(x: number, y: number, public z: number) { super(x, y); }
    override len(): number { return super.len() + scale(this.z); }
  };
  const p: Point = new Point3(1, -2, 4);
  const q = new Point(5, 5);
  return \`\${p.len()} \${q.len()} \${Point.origin()}\`;
}
` });
});

test('a decorated class in another module: static members, getters, async methods and argument counts', t => {
  matchesNode(t, { 'model.ts': `export const events: string[] = [];
function audit<This, Args extends unknown[], Return>(target: (this: This, ...args: Args) => Return, context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Return>) {
  const name = String(context.name);
  const isStatic = context.static;
  return function (this: This, ...args: Args): Return {
    events.push(\`\${isStatic ? 'static ' : ''}\${name}(\${args.length})\`);
    return target.call(this, ...args);
  };
}
function cached<This>(target: (this: This) => number, context: ClassGetterDecoratorContext<This, number>) {
  let hits = 0;
  return function (this: This): number { hits++; return target.call(this) * 100 + hits; };
}
export class Account {
  static #count = 0;
  balance = 0;
  @audit deposit(amount: number): number { this.balance += amount; return this.balance; }
  @audit static create(): Account { Account.#count++; return new Account(); }
  @cached static get created(): number { return Account.#count; }
  @audit async later(n: number): Promise<number> { return this.balance + n; }
}
`, 'entry.ts': `import { Account, events } from './model';
export function run(): string {
  const a = Account.create();
  a.deposit(5);
  a.deposit(7);
  const b = Account.create();
  b.deposit(1);
  return \`\${a.balance} \${b.balance} \${Account.created} \${Account.created} \${events.join(';')}\`;
}
` });
});

test('initializers for each instance run in construction order, between the fields', t => {
  matchesNode(t, { 'entry.ts': `const log: string[] = [];
function mark<T>(s: string, v: T): T { log.push(s); return v; }

function track(_value: unknown, context: ClassMethodDecoratorContext) {
  context.addInitializer(function (this: unknown) {
    log.push(\`init \${String(context.name)}\`);
  });
}

function seen(_value: undefined, context: ClassFieldDecoratorContext) {
  context.addInitializer(function (this: unknown) {
    log.push(\`field \${String(context.name)}\`);
  });
  return function (this: unknown, v: number): number {
    log.push(\`set \${String(context.name)} \${v}\`);
    return v;
  };
}

class Base {
  a: number = mark('a', 1);
  @seen b: number = 2;
  c: number;
  constructor() {
    log.push('ctor Base');
    this.c = 3;
  }
  @track hello(): number { return this.a + this.b + this.c; }
}

class Derived extends Base {
  @seen d: number = 4;
  e: string = mark('e', 'e');
  constructor() {
    log.push('before super');
    super();
    log.push('ctor Derived');
  }
  @track bye(): string { return \`\${this.d}\${this.e}\`; }
}

export function run(): string {
  const x = new Derived();
  log.push(\`\${x.hello()} \${x.bye()}\`);
  log.push(String(new Base().a));
  return log.join(',');
}
` });
});

test('context.access and context.metadata, generic classes, static accessors', t => {
  matchesNode(t, { 'entry.ts': `const log: string[] = [];

function logged<This, Args extends unknown[], R>(target: (this: This, ...args: Args) => R, context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => R>) {
  return function (this: This, ...args: Args): R {
    log.push(\`call \${String(context.name)} meta=\${String(context.metadata)} has=\${context.access.has(this)}\`);
    return target.call(this, ...args);
  };
}

function reads(_value: undefined, context: ClassFieldDecoratorContext<Box<string>, number>) {
  return function (this: Box<string>, v: number): number {
    return v * 10;
  };
}

function watch(_value: undefined, context: ClassFieldDecoratorContext<Counter, number>) {
  context.addInitializer(function (this: Counter) {
    log.push(\`n=\${context.access.get(this)}\`);
    context.access.set(this, 5);
  });
}

function bump(value: ClassAccessorDecoratorTarget<typeof Settings, number>, context: ClassAccessorDecoratorContext<typeof Settings, number>): ClassAccessorDecoratorResult<typeof Settings, number> {
  return {
    set(this: typeof Settings, v: number): void {
      log.push(\`set \${String(context.name)} \${v}\`);
      value.set.call(this, v + 1);
    },
    init(v: number): number { return v * 2; },
  };
}

class Box<T extends string> {
  @reads size: number = 4;
  constructor(public item: T) {}
  @logged describe(prefix: string): string { return \`\${prefix}\${this.item}:\${this.size}\`; }
}

class Counter {
  @watch n: number = 1;
  total(): number { return this.n + 41; }
}

class Settings {
  @bump static accessor level: number = 3;
}

export function run(): string {
  const b = new Box<string>('x');
  log.push(b.describe('> '));
  const c = new Counter();
  log.push(String(c.total()));
  log.push(String(Settings.level));
  Settings.level = 7;
  log.push(String(Settings.level));
  return log.join(',');
}
` });
});

test('class decorators replacing the class with a subclass, standard and experimental', t => {
  matchesNode(t, { 'entry.ts': `const log: string[] = [];
type Constructor = new (...args: any[]) => object;

function stamped<T extends new (...args: any[]) => { describe(): string }>(target: T, _context: ClassDecoratorContext) {
  return class extends target {
    stamp: number = 7;
    describe(): string { return \`stamped(\${super.describe()})\`; }
  };
}

function tagged(tag: string) {
  return function <T extends new (...args: any[]) => { describe(): string }>(target: T, _context: ClassDecoratorContext) {
    return class extends target {
      describe(): string { return \`\${tag}:\${super.describe()}\`; }
    };
  };
}

function note(target: Function, context: ClassDecoratorContext) {
  log.push(\`note \${String(context.name)} \${typeof target}\`);
}

@note
@tagged('t')
@stamped
class Point {
  static count: number = 0;
  constructor(public x: number, public y: number) { log.push(\`made \${Point.count}\`); }
  describe(): string { return \`(\${this.x}, \${this.y})\`; }
  static origin(): Point { return new Point(0, 0); }
}

export function run(): string {
  const p = new Point(1, 2);
  const o = Point.origin();
  log.push(p.describe(), o.describe(), String(p instanceof Point), String(Point.count));
  return log.join(',');
}
` });
  matchesNode(t, { 'entry.ts': `const log: string[] = [];
type Constructor = new (...args: any[]) => object;

function stamped<T extends new (...args: any[]) => { describe(): string }>(target: T) {
  return class extends target {
    stamp: number = 7;
    describe(): string { return \`stamped(\${super.describe()})\`; }
  };
}

function tagged(tag: string) {
  return function <T extends new (...args: any[]) => { describe(): string }>(target: T) {
    return class extends target {
      describe(): string { return \`\${tag}:\${super.describe()}\`; }
    };
  };
}

function note(target: Function) {
  log.push(\`note \${target.name} \${typeof target}\`);
}

@note
@tagged('t')
@stamped
class Point {
  static count: number = 0;
  constructor(public x: number, public y: number) { log.push(\`made \${Point.count}\`); }
  describe(): string { return \`(\${this.x}, \${this.y})\`; }
  static origin(): Point { return new Point(0, 0); }
}

export function run(): string {
  const p = new Point(1, 2);
  const o = Point.origin();
  log.push(p.describe(), o.describe(), String(p instanceof Point), String(Point.count));
  return log.join(',');
}
` }, { experimentalDecorators: true });
});

test('mixins taking consts and object literals; decorated class expressions', t => {
  matchesNode(t, { 'entry.ts': `const log: string[] = [];
type Constructor<T = object> = new (...args: any[]) => T;
interface Options { prefix: string; times: number }

function next(): number { log.push('next'); return 3; }

function Repeating<T extends Constructor<{ name(): string }>>(Base: T, options: Options, extra: number) {
  return class extends Base {
    repeat(): string { return \`\${options.prefix}\${this.name().repeat(options.times + extra)}\`; }
  };
}

class Word { name(): string { return 'ab'; } }

const defaults: Options = { prefix: '>', times: 1 };
const twice = 2;
class Twice extends Repeating(Word, { prefix: '#', times: 2 }, twice) {}
const Once = Repeating(Word, defaults, 0);

function count(_target: unknown, context: ClassMethodDecoratorContext) {
  log.push(\`decorate \${String(context.name)}\`);
}

const Shape = @count2 class {
  @count area(): number { return 4; }
};
function count2(_target: unknown, context: ClassDecoratorContext) {
  log.push(\`class \${String(context.name)}\`);
}

export function run(): string {
  log.push(new Twice().repeat(), new Once().repeat(), String(new Shape().area()), String(new Twice() instanceof Word));
  return log.join(',');
}
` });
});

test('classes in functions using the function\'s variables: one class per run of the declaration', t => {
  matchesNode(t, { 'entry.ts': `class Animal {
  constructor(public name: string) {}
  speak(): string { return \`\${this.name} makes a sound\`; }
}

function kennel(suffix: string, loud: boolean) {
  const bark = loud ? 'WOOF' : 'woof';
  class Dog extends Animal {
    speak(): string { return \`\${this.name}\${suffix} says \${bark}\`; }
  }
  class Puppy extends Dog {
    tag: string = 'p';
    constructor(name: string, public age: number) {
      super(name + suffix);
    }
    speak(): string { return \`\${super.speak()} (\${this.age}, \${suffix.length})\`; }
    sibling(): Dog { return new Dog(this.name + '2'); }
    isDog(other: Animal): boolean { return other instanceof Dog; }
  }
  return {
    dog: (name: string): Animal => new Dog(name),
    puppy: (name: string, age: number): Puppy => new Puppy(name, age),
    isDog: (a: Animal): boolean => a instanceof Dog,
    isPuppy: (a: Animal): boolean => a instanceof Puppy,
  };
}

function counter(start: number): string {
  class Counter {
    n: number = 0;
    next(): number { this.n += 1; return start + this.n; }
  }
  const c = new Counter();
  c.next();
  return \`\${c.next()} \${c instanceof Counter}\`;
}

export function run(): string {
  const a = kennel('!', true);
  const b = kennel('?', false);
  const d = a.dog('rex');
  const p = a.puppy('bit', 2);
  const out = [d.speak(), p.speak(), p.sibling().speak(), String(a.isDog(d)), String(b.isDog(d)), String(a.isDog(p)),
    String(a.isPuppy(d)), String(p.isDog(d)), String(p.isDog(b.dog('x'))), b.dog('max').speak(), counter(10), counter(20)];
  return out.join(' | ');
}
` });
});

test('local static fields are shared per declaration and survive the enclosing call', t => {
  matchesNode(t, { 'entry.ts': `let log = '';
function seed(label: string, n: number): number { log += label; return n; }
function make(start: number, step: number) {
  class Counter {
    static total = seed('a', start);
    static step = seed('b', step);
    static next(): number { Counter.total += Counter.step; return Counter.total; }
    read(): number { return Counter.total; }
    advance(): number { return Counter.next() + step; }
  }
  const a = new Counter();
  const b = new Counter();
  Counter.total++;
  return { read: () => a.read(), advance: () => b.advance(), next: () => Counter.next() };
}
function local(n: number): number {
  const Local = class { static count = n; static bump(): number { return ++this.count; } };
  Local.count += 3;
  return Local.bump();
}
function sequence(start: number) {
  class Counter {
    static count = start;
    static next() { return ++Counter.count; }
  }
  return () => Counter.next();
}
export function run(): string {
  const left = make(1, 2);
  const right = make(10, 3);
  const next = sequence(10);
  return [left.read(), right.advance(), left.next(), right.read(), left.advance(), right.next(),
    left.read(), local(2), local(7), next(), next()].join(',') + ':' + log;
}` });
});

test('local static blocks and dependent fields initialize in source order on every call', t => {
  matchesNode(t, { 'entry.ts': `let trace = '';
function seed(n: number): number { trace += 'i'; return n; }
function create(start: number) {
  class Counter {
    static { trace += 'a'; }
    static n = seed(start);
    static { const delta = 2; this.n += delta; trace += 'b'; }
    static twice = Counter.n * 2;
    static saved = this.twice + this.n;
    static next(): number { return ++Counter.n; }
    static { const delta = start; Counter.saved += this.next() + delta; trace += 'c'; }
    read(): string { return Counter.n + '/' + Counter.saved; }
  }
  const item = new Counter();
  return { read: () => item.read(), next: () => Counter.next() };
}
function anonymous(start: number): number {
  const Cell = class {
    static n = start;
    static value = this.n;
    static { this.value += this.n; }
  };
  return Cell.value;
}
function named(start: number): number {
  const Cell = class Inner {
    static n = start;
    static next(): number { return ++Inner.n; }
    static later(): number { return ++Cell.n; }
    static { this.next(); }
  };
  return Cell.later();
}
function onlyBlock(): void {
  class Setup {
    static append(): void { trace += '!'; }
    static { this.append(); }
  }
}
export function run(): string {
  const one = create(2);
  onlyBlock();
  const two = create(9);
  return [one.read(), two.read(), String(one.next()), two.read(), one.read(), trace, String(anonymous(4)), String(named(8))].join('|');
}` });
});

test('local subclass static values follow their base until the first own write', t => {
  matchesNode(t, { 'entry.ts': `
function family(start: number) {
  class Base {
    static n = start;
    static label: string | undefined = 'base';
    constructor(public id: number) {}
    base(): number { return Base.n; }
  }
  class Child extends Base {
    static seed = this.n + 1;
    static advance(): number { this.n += 2; return Child.n; }
    static reset(): void { Child.n = super.n; }
    value(): number { return Child.n + this.id; }
  }
  class Leaf extends Child {}
  class Other extends Base { static n = super.n * 3; }
  class Sibling extends Base {
    static { this.n++; }
  }
  const child = new Child(1);
  return {
    bump: () => Child.advance(),
    base: () => ++Base.n,
    leaf: () => Leaf.n++,
    reset: () => { Child.reset(); return Child.n; },
    ordered: () => { Child.n += ++Base.n; return Child.n; },
    label: () => { Child.label = undefined; Base.label = 'changed'; return Leaf.label ?? '-'; },
    read: () => [child.base(), child.value(), Leaf.n, Other.n, Child.seed, Sibling.n].join(','),
  };
}
export function run(): string {
  const a = family(4);
  const b = family(10);
  return [a.read(), String(a.base()), a.read(), String(a.bump()), String(a.base()), a.read(), String(a.leaf()), a.read(),
    a.label(), String(a.reset()), a.read(), b.read(), String(b.base()), b.read(), String(b.ordered()), b.read()].join('|');
}` });
});

test('inherited static accessors preserve receivers, lexical super and throwing update order', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function rhs(): number { trace.push('rhs'); return 3; }
function make(k: number): void {
  class Base {
    static n = k;
    static label(): string { return 'base'; }
    static get x(): number {
      trace.push('get:' + this.label() + ':' + this.n);
      if (this.n === 0) throw 'empty';
      return this.n + k;
    }
    static set x(value: number) {
      trace.push('set:' + this.label() + ':' + value);
      if (value < 0) throw 'negative';
      this.n = value - k;
    }
  }
  class Child extends Base {
    static override label(): string { return 'child'; }
    static { super.x += rhs(); trace.push(String(this.x)); }
  }
  class Next extends Child {
    static override get x(): number { trace.push('next'); return super.x * 2; }
    static override set x(value: number) { super.x = value + 1; }
    static take(): number { return super.x++; }
  }
  class Last extends Next { static override label(): string { return 'last'; } }
  trace.push(String(Child.x++), String(Last.take()), String(Last.x));
  Last.x += rhs();
  trace.push(String(Base.x), String(Child.x), String(Next.x), String(Last.x));
  try { Last.x = -2; } catch (error) { trace.push(String(error)); }
  Last.n = 0;
  try { Last.x += rhs(); } catch (error) { trace.push(String(error)); }
  trace.push(String(Last.n), String(Base.n));
}
export function run(): string { make(2); make(4); return trace.join('|'); }
` });
});

test('inherited static accessors short circuit logical writes and use the live receiver in static blocks', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function rhs(): boolean { trace.push('rhs'); return false; }
export function run(): string {
  const Base = class {
    static state = true;
    static get active(): boolean { trace.push('get:' + this.state); return this.state; }
    static set active(value: boolean) { trace.push('set:' + value); this.state = value; }
    static disable(): void { this.active &&= rhs(); }
  };
  class Child extends Base {
    static { super.active ||= rhs(); this.active &&= rhs(); }
    static enable(): void { super.active ||= true; }
  }
  Child.disable();
  Child.enable();
  Child.active ||= rhs();
  Child.disable();
  trace.push(String(Base.active), String(Child.active));
  return trace.join('|');
}
` });
});

test('inherited static auto-accessors share storage and dispatch decorator wrappers on the subclass', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
type State = { offset: number };
function wrap(original: ClassAccessorDecoratorTarget<State, number>, _ctx: ClassAccessorDecoratorContext<State, number>) {
  return {
    get(this: State): number { return original.get.call(this) + this.offset; },
    set(this: State, n: number): void { original.set.call(this, n + this.offset); }
  };
}
function make(k: number): void {
  const A = class Owner {
    static offset = k;
    static accessor plain = 1;
    @wrap static accessor x = 5;
    static { trace.push(String(this.x)); }
  };
  class B extends A {
    static override offset = 10;
    static { super.x = 2; }
  }
  class C extends B {}
  C.plain = 7;
  trace.push(String(A.plain), String(C.plain), String(A.x), String(B.x));
  C.x += 4;
  trace.push(String(A.x), String(B.x), String(C.x));
}
export function run(): string { make(2); make(3); return trace.join('|'); }
` });
});

test('local static super updates read from the base and write to the subclass', t => {
  matchesNode(t, { 'entry.ts': `
let effects = 0;
function fallback(): string { effects++; return 'child'; }
function family(start: number): string {
  class Base {
    static count = start;
    static label = 'base';
    static extra: string | undefined = undefined;
    static active = false;
  }
  class Child extends Base {
    static { super.count = 50; super.label += '!'; }
    static accumulate(): void { super.count += ++Base.count; }
    static take(): number { return super.count++; }
    static drop(): number { return --super.count; }
    static assign(n: number): void { super.count = n; }
    static fallback(): void { super.extra ??= fallback(); }
    static disable(): void { super.active &&= false; }
    static enable(): void { super.active ||= true; }
  }
  class Leaf extends Child {
    static count = 100;
    static take(): number { return super.count--; }
  }
  const out = [String(Base.count), String(Child.count), Child.label, Base.label];
  Base.extra = 'visible';
  Child.fallback();
  Base.extra = 'later';
  out.push(Child.extra ?? '-');
  Base.extra = undefined;
  Child.fallback();
  out.push(Child.extra ?? '-', Base.extra ?? '-', String(effects));
  Child.disable();
  Base.active = true;
  out.push(String(Child.active));
  Child.disable();
  Child.enable();
  out.push(String(Child.active), String(Base.active));
  Base.active = false;
  Child.enable();
  out.push(String(Child.active), String(Base.active));
  Child.accumulate();
  out.push(String(Base.count), String(Child.count), String(Child.take()), String(Child.count));
  Child.assign(85);
  out.push(String(Child.count), String(Child.drop()), String(Child.count), String(Leaf.take()),
    String(Leaf.count), String(Child.count), String(Base.count));
  return out.join(',');
}
export function run(): string { return family(4) + '|' + family(12); }` });
});

test('inherited static methods keep the receiver through overrides and lexical super calls', t => {
  matchesNode(t, { 'entry.ts': `
function labels(prefix: string): string {
  class Plain {
    static nameOf(): string { return prefix + 'base'; }
    static both(): string { return this.nameOf() + '/' + Plain.nameOf(); }
  }
  class Named extends Plain {
    static override nameOf(): string { return super.nameOf() + '-child'; }
  }
  class Last extends Named {}
  return Last.both();
}
function family(start: number, step: number) {
  class Base {
    static count = start;
    static label(): string { return 'base'; }
    static describe(): string { return this.label() + ':' + this.count + '/' + Base.count; }
    static next(): string { this.count += step; return this.describe(); }
    static take(): number { return this.count++; }
  }
  class Child extends Base {
    static override label(): string { return 'child'; }
    static override next(): string { return '>' + super.next(); }
    static reset(): void { super.count += step; }
    static baseLabel(): string { return super.label(); }
  }
  class Leaf extends Child {
    static override label(): string { return 'leaf'; }
    static override next(): string { return '!' + super.next(); }
    static { super.next(); }
  }
  return {
    base: () => Base.next(), child: () => Child.next(), leaf: () => Leaf.next(),
    take: () => Leaf.take(), reset: () => { Leaf.reset(); return Leaf.describe(); },
    read: () => [Base.describe(), Child.describe(), Leaf.describe(), Leaf.baseLabel()].join(','),
  };
}
export function run(): string {
  const a = family(2, 3);
  const b = family(8, 1);
  return [a.read(), a.child(), a.leaf(), String(a.take()), a.base(), a.read(), a.reset(), a.read(),
    b.read(), b.leaf(), b.child(), b.read(), labels('a'), labels('b')].join('|');
}` });
});

test('a static block cannot indirectly read the outer class expression binding during initialization', t => {
  const { write, compile, reference } = workspace(t);
  write('entry.ts', `export function run(): number {
    const Cell = class {
      static n = 1;
      static next(): number { return ++Cell.n; }
      static start(): number { return this.next(); }
      static { this.start(); }
    };
    return Cell.n;
  }`);
  assert.match(reference().lines[0], /ReferenceError: Cannot access 'Cell' before initialization/u);
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cannot access Cell before its binding is initialized/u);
});

test('replaced classes keep static writes; unrelated replacement classes; addInitializer once defined throws', t => {
  matchesNode(t, { 'entry.ts': `const log: string[] = [];

function counted<T extends new (...args: any[]) => object>(target: T, _context: ClassDecoratorContext) {
  return class extends target {
    label(): string { return 'counted'; }
  };
}

@counted
class Widget {
  static made: number = 0;
  static total: number = 10;
  constructor(public size: number) { Widget.made += 1; Widget.total += size; }
  static summary(): string { return \`\${Widget.made}/\${Widget.total}\`; }
}

function stub(_target: typeof Gadget, _context: ClassDecoratorContext) {
  return class {
    name(): string { return 'stub'; }
  };
}

@stub
class Gadget {
  name(): string { return 'real'; }
}

function late(_target: (this: Tool) => string, context: ClassMethodDecoratorContext<Tool>) {
  return function (this: Tool): string {
    context.addInitializer(function (this: Tool) {});
    return 'unreachable';
  };
}

class Tool {
  @late use(): string { return 'use'; }
}

export function run(): string {
  const v = new Widget(2);
  const w = new Widget(5);
  log.push(Widget.summary(), String(w.size + v.size), String(Widget.made), new Gadget().name());
  return log.join(',');
}

export function crash(): string {
  return new Tool().use();
}
` });
});

test('local decorators run on each declaration and field initializers run on each object', t => {
  matchesNode(t, { 'deco.ts': `
export const trace: string[] = [];
export function log(_value: unknown, context: ClassMethodDecoratorContext | ClassFieldDecoratorContext): void {
  trace.push(context.kind + ':' + String(context.name) + (context.static ? ':static' : ':own'));
}
export function record(_value: unknown, context: ClassDecoratorContext): void {
  trace.push('class:' + String(context.name));
  context.addInitializer(() => { trace.push('ready:' + String(context.name)); });
}
export function plus(_value: undefined, context: ClassFieldDecoratorContext) {
  trace.push('plus:' + String(context.name));
  return (n: number) => n + 3;
}
`, 'entry.ts': `
import { trace, record, plus, log } from './deco';
@record class ModuleItem { @plus n = 1; }
function double(_value: undefined, context: ClassFieldDecoratorContext) {
  trace.push('double:' + String(context.name));
  return function (n: number): number { trace.push('init:' + String(context.name)); return 2 * n; };
}
function make(k: number): void {
  trace.push('enter');
  @record class Local {
    @plus @double x = 4;
    @log static count = 1;
    @log value(): number { return this.x + k; }
    @log static label(): string { return 'x'; }
    static { trace.push('block'); }
  }
  trace.push('defined');
  trace.push(String(new Local().value()), String(new Local().value()));
}
export function run(): string {
  trace.push(String(new ModuleItem().n));
  make(1);
  make(2);
  const Other = @record class { @plus n = 10; };
  trace.push(String(new Other().n));
  return trace.join('|');
}
` });
});

test('local decorator factories evaluate before application and keep each declaration’s arguments', t => {
  matchesNode(t, { 'deco.ts': `
export const trace: string[] = [];
export function tag(label: string) {
  trace.push('factory:' + label);
  return function (_value: unknown, ctx: ClassDecoratorContext): void {
    trace.push('apply:' + label + ':' + String(ctx.name));
    ctx.addInitializer(() => { trace.push('ready:' + label); });
  };
}
export function scale(n: number) {
  trace.push('scale:' + n);
  return (_value: undefined, ctx: ClassFieldDecoratorContext) => {
    trace.push('apply:' + String(ctx.name) + ':' + n);
    return (x: number) => x * n;
  };
}
`, 'entry.ts': `
import { trace, tag, scale } from './deco';
function arg(n: number): number { trace.push('arg:' + n); return n; }
function plus(n: number) {
  return (_value: undefined, _context: ClassFieldDecoratorContext) => (x: number) => x + n;
}
function make(n: number): void {
  @tag('outer' + n) @tag('inner' + n)
  class Local {
    @scale(arg(n)) @plus(arg(n + 1)) x = arg(4);
    y = arg(this.x + 1);
    @scale(arg(n + 2)) static z = arg(2);
    static { trace.push('block:' + this.z); }
  }
  trace.push('defined:' + n);
  trace.push(String(new Local().x), String(new Local().y));
}
export function run(): string {
  make(2);
  make(3);
  return trace.join('|');
}
` });
});

test('local method replacements preserve receivers, field updates, exceptions and stacked calls', t => {
  matchesNode(t, { 'hooks.ts': `
export const trace: string[] = [];
export function logged<This, Args extends unknown[], Result>(
    method: (this: This, ...args: Args) => Result, context: ClassMethodDecoratorContext) {
  trace.push('decorate:' + String(context.name));
  return function (this: This, ...args: Args): Result {
    trace.push('enter:' + String(context.name) + ':' + args.length);
    const result = method.call(this, ...args);
    trace.push('leave:' + String(context.name));
    return result;
  };
}
`, 'entry.ts': `
import { logged, trace } from './hooks';
function offset(n: number) {
  trace.push('factory:' + n);
  return (method: (x: number) => number, context: ClassMethodDecoratorContext) => {
    trace.push('offset:' + String(context.name));
    return function (this: unknown, x: number): number {
      trace.push('before:' + n);
      return method.call(this, x + n) + n;
    };
  };
}
function applied(method: (x: number) => number, c: ClassMethodDecoratorContext) {
  return function (this: unknown, ...args: [number]): number {
    trace.push('arg:' + args[0]);
    return method.apply(this, args);
  };
}
function run(n: number): void {
  class Local {
    count = 0;
    constructor() { trace.push('construct'); }
    @logged @offset(n) @applied add(x: number): number {
      this.count += x;
      if (x < 0) throw new Error('negative');
      return this.count;
    }
    @logged same(): Local { return this; }
  }
  class Child extends Local { tag = n; }
  const a = new Child();
  const b = new Local();
  trace.push(String(a.same() === a), String(a.add(1)), String(a.add(2)), String(b.add(1)));
  try { b.add(-10); } catch (e) { trace.push(String(e)); }
  trace.push('counts:' + a.count + ':' + b.count);
}
export function test(): string { run(2); run(4); return trace.join('|'); }
` });
});

test('decorated local overrides call super and static wrappers run during class initialization', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function twice(method: (x: number) => number, context: ClassMethodDecoratorContext) {
  trace.push('apply:' + String(context.name));
  return function (this: unknown, x: number): number {
    trace.push('call:' + String(context.name));
    return 2 * method.call(this, x);
  };
}
class Base { read(x: number): number { return x + 1; } }
function make(n: number): void {
  class Local extends Base {
    static total = n;
    @twice static put(x: number): number { this.total += x; return this.total; }
    @twice override read(x: number): number { return super.read(x) + n; }
    static { trace.push('init:' + this.put(1)); }
  }
  trace.push(String(Local.put(2)), String(new Local().read(3)));
}
export function run(): string { make(2); make(4); return trace.join('|'); }
` });
});

test('local getter and setter replacements stack on the original receiver', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function read(original: () => number, context: ClassGetterDecoratorContext) {
  trace.push(context.kind + ':' + String(context.name));
  return function (this: unknown): number { trace.push('read'); return original.call(this) + 2; };
}
function write(original: (n: number) => void, context: ClassSetterDecoratorContext) {
  trace.push(context.kind + ':' + String(context.name));
  return function (this: unknown, n: number): void { trace.push('write:' + n); original.call(this, n * 2); };
}
export function run(): string {
  class Local {
    n = 2;
    @read @read get x(): number { return this.n; }
    @write @write set x(v: number) { this.n = v; }
  }
  const a = new Local();
  const b = new Local();
  a.x = 3;
  return [a.x, b.x, a.n, b.n].join(',') + ':' + trace.join('|');
}
` });
});

test('local auto-accessors apply stacked init, get and set functions in TypeScript order', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function layer(n: number) {
  return (original: ClassAccessorDecoratorTarget<unknown, number>, ctx: ClassAccessorDecoratorContext<unknown, number>) => {
    trace.push('apply:' + ctx.kind + ':' + String(ctx.name) + ':' + n);
    return {
      init(v: number) { trace.push('init:' + v + ':' + n); return 2 * v + n; },
      get(this: unknown): number { trace.push('get:' + n); return original.get.call(this) + n; },
      set(this: unknown, v: number): void { trace.push('set:' + n); original.set.call(this, 2 * v + n); },
    };
  };
}
function step(v: number): number { trace.push('step:' + v); return v; }
function clamp(original: ClassAccessorDecoratorTarget<unknown, number>) {
  return { set(this: unknown, v: number): void { original.set.call(this, Math.max(0, v)); } };
}
function inc(original: ClassAccessorDecoratorTarget<unknown, number>) {
  return { get(this: unknown): number { return original.get.call(this) + 1; } };
}
function make(k: number): void {
  class Local {
    a = step(0);
    @layer(k) @layer(3) accessor x = step(1)
    b = step(2);
    accessor plain = 6;
    @inc @clamp accessor limited = 10;
    constructor() { trace.push('construct'); }
  }
  const a = new Local();
  const b = new Local();
  a.x = 5;
  a.limited = -4;
  a.plain = a.x;
  trace.push(String(a.x), String(b.x), String(a.plain), String(b.plain), String(a.limited), String(b.limited));
}
export function run(): string { make(1); make(2); return trace.join('|'); }
` });
});

test('local static accessors and class initializers share the class receiver on each declaration', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
type State = { base: number };
function ready(_target: unknown, ctx: ClassDecoratorContext) {
  ctx.addInitializer(function (this: any) {
    trace.push('ready:' + this.value);
    this.value = this.base + 3;
  });
}
function layer(n: number) {
  return (original: ClassAccessorDecoratorTarget<State, number>, ctx: ClassAccessorDecoratorContext<State, number>) => {
    trace.push(String(ctx.name) + ':' + ctx.static);
    return {
      init(this: State, x: number) { trace.push('init:' + x); return x + this.base + n; },
      get(this: State): number { return original.get.call(this) + n; },
      set(this: State, x: number): void { original.set.call(this, x * 2); }
    };
  };
}
function plus(_target: undefined, ctx: ClassFieldDecoratorContext<State, number>) {
  return function (this: State, x: number) { return this.base + x; };
}
function twice(original: () => number, ctx: ClassGetterDecoratorContext) {
  return function (this: unknown) { return 2 * original.call(this); };
}
function write(original: (x: number) => void, ctx: ClassSetterDecoratorContext) {
  return function (this: unknown, x: number) { original.call(this, x + 1); };
}
function make(n: number): void {
  @ready class Local {
    static base = n;
    @plus static amount = 2;
    @layer(1) @layer(2) static accessor value = 5;
    @twice static get total(): number { return this.value + this.amount; }
    @write static set total(x: number) { this.amount = x; }
    static { trace.push('block:' + this.total); }
    base = n;
    @plus count = 3;
    @layer(5) accessor own = 7;
    read(): number { return Local.value + this.count + this.own; }
  }
  const a = new Local();
  trace.push('declared:' + Local.total + ':' + a.read());
  Local.total = 9;
  Local.value = 3;
  trace.push('updated:' + Local.total + ':' + a.read());
}
export function run(): string { make(3); make(8); return trace.join('|'); }
` });
});

test('local member initializers keep per-member queues, receivers and derived construction order', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function step(label: string): number { trace.push(label); return 2; }
function watch(label: string) {
  return (_target: unknown, ctx: ClassMemberDecoratorContext) => {
    trace.push('apply:' + label);
    ctx.addInitializer(() => { trace.push('init:' + label + ':' + String(ctx.name)); });
    ctx.addInitializer(() => { trace.push('done:' + label); });
  };
}
function bump(_target: unknown, ctx: ClassFieldDecoratorContext) {
  ctx.addInitializer(function (this: any) { this.x += 5; trace.push('bump:' + this.x); });
}
function finish(_target: unknown, ctx: ClassAccessorDecoratorContext) {
  ctx.addInitializer(function (this: any) {
    trace.push('finish:' + this.y);
    this.y = this.read() + 3;
    trace.push('same:' + (this.self() === this));
  });
}
class Base { constructor() { trace.push('base'); } }
function make(n: number): void {
  class Local extends Base {
    @watch('outer' + n) @watch('inner') @bump x = step('x');
    @watch('static-x') @bump static x = step('static-x');
    @watch('getter') get z(): number { return this.x; }
    @watch('instance') read(): number { return this.x + this.y; }
    @watch('static') static read(): number { return this.x; }
    static { trace.push('block:' + this.x); }
    @watch('static-y') static accessor y = step('static-y');
    @watch('y') @finish accessor y = step('y');
    self(): Local { return this; }
    constructor() { super(); trace.push('ctor:' + this.y); }
  }
  trace.push('defined:' + Local.x + ':' + Local.y);
  const a = new Local();
  const b = new Local();
  trace.push('sum:' + (a.read() + b.read()));
}
export function run(): string { make(1); make(2); return trace.join('|'); }
` });
});

test('a throwing local initializer interrupts construction before later fields', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function stop(_target: unknown, ctx: ClassFieldDecoratorContext) {
  ctx.addInitializer(() => { trace.push('stop'); throw new Error('halt'); });
  ctx.addInitializer(() => { trace.push('late'); });
}
function step(label: string): number { trace.push(label); return 1; }
class Base { constructor() { step('base'); } }
export function run(): string {
  class Local extends Base { @stop x = step('x'); y = step('y'); }
  try { const a = new Local(); trace.push(String(a.y)); } catch (error) { trace.push(String(error)); }
  try {
    class Another {
      @stop static first = step('first');
      static second = step('second');
      static { step('block'); }
    }
    trace.push(String(Another.second));
  } catch (error) { trace.push(String(error)); }
  return trace.join('|');
}
` });
});

for (const useDefineForClassFields of [true, false]) {
  test(`local decorator initializers and parameter properties with useDefineForClassFields=${useDefineForClassFields}`, t => {
    matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function step(label: string, n: number): number { trace.push(label + ':' + n); return n; }
function before(_v: unknown, c: ClassMethodDecoratorContext) {
  c.addInitializer(function(this: any) { trace.push('method:' + String(this.count)); this.count = 17; });
}
function after(_v: unknown, c: ClassFieldDecoratorContext) {
  c.addInitializer(function(this: any) { trace.push('field:' + String(this.count)); this.count = 41; });
  c.addInitializer(function(this: any) { trace.push('write:' + String(this.count)); });
}
class Base { constructor(n: number) { step('super', n); } }
function make(k: number): void {
  class Local extends Base {
    @before read(): number { return this.count + this.other; }
    @after x = step('x', 2);
    constructor(public count: number, private readonly other: number = 3) {
      super(count);
      trace.push('body:' + this.count + ':' + this.other);
    }
  }
  const a = new Local(step('argument', k));
  trace.push(String(a.read()), String(a.count));
  class Nonfinal {
    @after x = step('first', 4);
    y = step('last', 5);
    constructor(public count: number) { trace.push('nonfinal:' + this.count); }
  }
  trace.push(String(new Nonfinal(k).count));
}
export function run(): string { make(1); make(2); return trace.join('|'); }
` }, { useDefineForClassFields });
  });
}

test('throwing local initializers skip subsequent fields and constructor parameter properties', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function step(n: number): number { trace.push('step:' + n); return n; }
function after(_v: unknown, c: ClassFieldDecoratorContext) {
  c.addInitializer(function(this: any) {
    trace.push(String(this.count));
    if (this.x === 1) throw 'stopped';
  });
}
function make(k: number): void {
  class Local {
    @after x = step(k);
    y = step(3);
    constructor(public count: number, readonly label?: string) { trace.push('body:' + this.count); }
  }
  try {
    const a = new Local(5);
    trace.push(String(a.count), String(a.label));
  } catch (error) { trace.push(String(error)); }
}
export function run(): string { make(1); make(2); return trace.join('|'); }
` });
});

test('local field captures initialize in order before the constructor body', t => {
  matchesNode(t, { 'entry.ts': `
const trace: string[] = [];
function step(x: number): number { trace.push(String(x)); return x; }
function ready(x: number) {
  return (_value: unknown, context: ClassDecoratorContext) => context.addInitializer(() => { step(x); });
}
class Base {
  first = step(0);
  constructor() { step(1); }
}
function derived(k: number): number {
  @ready(k + 10) class Child extends Base {
    n = step(k);
    b = step(this.n + 1);
    constructor(n: number) { super(); step(n); }
  }
  return new Child(6).b;
}
function create(k: number): number {
  const P = class {
    a = step(1);
    n = step(k);
    b = step(this.n + 1);
    constructor() { step(5); }
  };
  return new P().b;
}
export function run(): string { return create(2) + ':' + create(3) + ':' + derived(4) + ':' + trace.join(','); }
` });
});

test('class decorators replacing default-exported classes match JavaScript', t => {
  for (const experimentalDecorators of [false, true]) {
    matchesNode(t, {
      'deco.ts': `export const log: string[] = [];
export function stamped<T extends new (...args: any[]) => { describe(): string }>(target: T) {
  return class extends target {
    stamp: number = 7;
    describe(): string { return \`stamped(\${super.describe()})\`; }
  };
}
export function tagged(tag: string) {
  return function <T extends new (...args: any[]) => { describe(): string }>(target: T) {
    return class extends target {
      describe(): string { return \`\${tag}:\${super.describe()}\`; }
    };
  };
}
export function counted<T extends new (...args: any[]) => object>(target: T) {
  return class extends target {
    extra: number = 10;
    constructor(...args: any[]) { super(...args); this.extra += 1; }
  };
}
export function replacePlain(_target: new (...args: any[]) => object) {
  return class {
    static version = 9;
    label(): string { return 'plain'; }
  };
}
`,
      'named.ts': `import { stamped, tagged } from './deco';
@tagged('v1')
@stamped
export default class Widget {
  static made: number = 0;
  name: string;
  constructor(name: string) {
    this.name = name;
    Widget.made += 1;
  }
  describe(): string { return this.name; }
}
`,
      'anon.ts': `import { stamped, counted } from './deco';
@counted
@stamped
export default class {
  static base: number = 4;
  value: number;
  constructor(value: number) { this.value = value; }
  describe(): string { return \`anon(\${this.value})\`; }
}
`,
      'plain.ts': `import { replacePlain } from './deco';
@replacePlain
export default class Replaced {
  label(): string { return 'original'; }
}
`,
      'entry.ts': `import Widget from './named';
import Anon from './anon';
import Replaced from './plain';

export function run(): string {
  const w1 = new Widget('a');
  const w2 = new Widget('b');
  Widget.made += 10;
  const a = new Anon(3);
  const r = new Replaced();
  return [
    w1.describe(), w2.describe(), String(Widget.made), String(w1 instanceof Widget),
    a.describe(), String(Anon.base), String(a instanceof Anon),
    r.label(), String(r instanceof Replaced),
  ].join('|');
}
`,
    }, { experimentalDecorators });
  }
});

test('context.access.has works on decorated public, private and optional fields', t => {
  for (const useDefineForClassFields of [true, false]) {
    matchesNode(t, {
      'entry.ts': `const log: string[] = [];
class Base {
  kind = 'base';
}
const probeBase = new Base();

function checkField(_value: undefined, context: ClassFieldDecoratorContext<Base, unknown>) {
  context.addInitializer(function (this: Base) {
    const self = this;
    log.push(\`\${String(context.name)}:this=\${context.access.has(this)},self=\${context.access.has(self)},base=\${context.access.has(probeBase)}\`);
  });
}

class ChildPublic extends Base {
  y = 1;
  @checkField x = 2;
  constructor() { super(); }
  read(): number { return this.x + this.y; }
}

class ChildOpt extends Base {
  @checkField opt?: number;
  constructor() { super(); }
}

class ChildPrivate extends Base {
  @checkField #secret = 5;
  constructor() { super(); }
  read(): number { return this.#secret; }
}

export function run(): string {
  const a = new ChildPublic();
  const b = new ChildOpt();
  const c = new ChildPrivate();
  return [a.read(), b.opt ?? 0, c.read()].join(',') + '|' + log.join(';');
}
`,
    }, { useDefineForClassFields });
  }
});

test('decorators replacing the getter of a static accessor match JavaScript', t => {
  matchesNode(t, {
    'entry.ts': `const log: string[] = [];

function tracked(target: ClassAccessorDecoratorTarget<typeof Settings, number>, context: ClassAccessorDecoratorContext<typeof Settings, number>): ClassAccessorDecoratorResult<typeof Settings, number> {
  const name = String(context.name);
  return {
    get(this: typeof Settings): number {
      log.push('get ' + name);
      return target.get.call(this) + 10;
    },
    set(this: typeof Settings, v: number): void {
      log.push('set ' + name + ' ' + v);
      target.set.call(this, v * 2);
    },
    init(v: number): number {
      log.push('init ' + name + ' ' + v);
      return v + 1;
    },
  };
}

function scaled(factor: number) {
  return function (target: ClassAccessorDecoratorTarget<typeof Settings, number>, context: ClassAccessorDecoratorContext<typeof Settings, number>): ClassAccessorDecoratorResult<typeof Settings, number> {
    const name = String(context.name);
    return {
      get(this: typeof Settings): number {
        log.push('scale ' + name);
        return target.get.call(this) * factor;
      },
    };
  };
}

function wrapRecord(target: ClassAccessorDecoratorTarget<typeof Settings, { n: number }>, _context: ClassAccessorDecoratorContext<typeof Settings, { n: number }>): ClassAccessorDecoratorResult<typeof Settings, { n: number }> {
  return {
    get(this: typeof Settings): { n: number } {
      const cur = target.get.call(this);
      return { n: cur.n + 1 };
    },
  };
}

class Settings {
  @scaled(3) @tracked static accessor level: number = 3;
  @tracked static accessor #secret: number = 5;
  @wrapRecord static accessor config: { n: number } = { n: 20 };
  static {
    log.push('static ' + Settings.level);
    Settings.#secret = 6;
  }
  static readSecret(): number { return Settings.#secret; }
  static writeSecret(n: number): void { Settings.#secret = n; }
}

export function run(): string {
  const a = Settings.level;
  Settings.level = 7;
  const b = Settings.level;
  const s1 = Settings.readSecret();
  Settings.writeSecret(9);
  const s2 = Settings.readSecret();
  const c1 = Settings.config.n;
  Settings.config = { n: 30 };
  const c2 = Settings.config.n;
  return [a, b, s1, s2, c1, c2].join(',') + '|' + log.join(';');
}
`,
  });
});

test('a class a decorator replaced is the other class as a value, also compared and passed in another module', t => {
  matchesNode(t, {
    'a.ts': `export class Fallback { static k = 2; name(): string { return 'fallback'; } }
function swap(_t: typeof Real, _c: ClassDecoratorContext) { return Fallback; }
@swap export class Real { name(): string { return 'real'; } }
`,
    'b.ts': `class Hidden { name(): string { return 'hidden'; } }
function swap(_t: typeof Other, _c: ClassDecoratorContext) { return Hidden; }
@swap export class Other { name(): string { return 'other'; } }
`,
    'entry.ts': `import { Real, Fallback } from './a';
import { Other } from './b';
function make(c: typeof Real): string { return new c().name(); }
export function run(): string {
  const r = new Real(); const list = [Real];
  return [r.name(), Real.name, make(Real), list.length, list[0] === Real, Real === Fallback, r instanceof Fallback, Other.name, new Other().name()].join();
}
`,
  });
});

test('class decorators replacing the class with another module-level class match JavaScript', t => {
  matchesNode(t, {
    'shapes.ts': `export class Fallback { static k = 2; name(): string { return 'fallback'; } }
export class Spare { name(): string { return 'spare'; } }
export function toSpare(_target: unknown, _context: ClassDecoratorContext) { return Spare; }
`,
    'real.ts': `import { Fallback } from './shapes';
export const log: string[] = [];
function swap(_target: typeof Real, context: ClassDecoratorContext) { log.push('swap ' + String(context.name)); return Fallback; }
function note(target: { name: string }, _context: ClassDecoratorContext) { log.push('note ' + target.name); }
@note @swap export class Real { name(): string { return 'real'; } }
@swap export default class Main { name(): string { return 'main'; } }
`,
    'entry.ts': `import Main, { Real, log } from './real';
import { Fallback, Spare, toSpare } from './shapes';
class First { name(): string { return 'first'; } }
class Second { name(): string { return 'second'; } }
function pick(which: number) {
  return (_target: unknown, _context: ClassDecoratorContext) => which === 1 ? First : which === 2 ? Second : undefined;
}
@pick(1) @pick(2) class Twice { name(): string { return 'twice'; } }
@pick(0) class Kept { name(): string { return 'kept'; } }
@toSpare class Other { name(): string { return 'other'; } }
function use(r: Real): string { return r.name(); }
export function run(): string {
  const r = new Real();
  return [use(r), r instanceof Real, r instanceof Fallback, Real.name, new Main().name(), Main.name,
    new Twice().name(), Twice.name, new Kept().name(), Kept.name, new Other().name(), Other.name,
    new Other() instanceof Spare, log.join('|')].join(',');
}
`,
  });
  matchesNode(t, { 'entry.ts': `class Fallback { name(): string { return 'fallback'; } }
function swap(_target: Function) { return Fallback; }
@swap class Real { name(): string { return 'real'; } }
export function run(): string { return new Real().name() + ' ' + Real.name; }
` }, { experimentalDecorators: true });
});

test('class decorators applying a mixin to the class match JavaScript', t => {
  matchesNode(t, {
    'mixin.ts': `export type Ctor = new (...args: any[]) => { hi(): string };
export function wrap<T extends Ctor>(base: T) { return class Wrapped extends base { hi(): string { return 'w:' + super.hi(); } }; }
`,
    'deco.ts': `import { wrap, Ctor } from './mixin';
export function wrapped<T extends Ctor>(target: T, _context: ClassDecoratorContext) { return wrap(target); }
`,
    'entry.ts': `import { wrapped } from './deco';
import { wrap } from './mixin';
class Base { hi(): string { return 'base'; } }
class Sub extends wrap(Base) {}
@wrapped class Real { static n = 1; hi(): string { return 'real' + Real.n; } }
export function run(): string {
  return [new Real().hi(), Real.name, new Real() instanceof Real, new Sub().hi()].join(',');
}
`,
  });
  matchesNode(t, { 'entry.ts': `type Ctor = new (...args: any[]) => { hi(): string };
function wrap<T extends Ctor>(base: T) { return class extends base { hi(): string { return 'w:' + super.hi(); } }; }
function wrapped<T extends Ctor>(target: T) { return wrap(target); }
@wrapped class Real { hi(): string { return 'real'; } }
export function run(): string { return new Real().hi() + ' [' + Real.name + ']'; }
` }, { experimentalDecorators: true });
});

test('local decorators: context.access, context.metadata, #private members and array and object factory arguments', t => {
  matchesNode(t, { 'entry.ts': `const seen: string[] = [];
function bump(_value: undefined, context: ClassFieldDecoratorContext<{ v: number }, number>) {
  context.addInitializer(function (this: { v: number }) { context.access.set(this, context.access.get(this) + 1); });
}
function show(_getter: unknown, context: ClassGetterDecoratorContext<{ readonly m: number }, number>) {
  context.addInitializer(function (this: { readonly m: number }) { seen.push(String(context.access.has(this)) + context.access.get(this)); });
}
function reset(_value: undefined, context: ClassFieldDecoratorContext<unknown, number>) {
  context.addInitializer(function (this: unknown) { seen.push('static ' + context.access.get(this)); context.access.set(this, 9); });
}
function meta(_value: undefined, context: ClassFieldDecoratorContext) {
  return (n: number) => n + (context.metadata === undefined ? 1 : 2);
}
function kind(_value: unknown, context: ClassDecoratorContext) { seen.push(typeof context.metadata); }
export function access(): string {
  @kind class P {
    @bump v = 3;
    @reset static s = 4;
    @meta w = 1;
  }
  class Q { @show get m(): number { return 7; } }
  const p = new P();
  new Q();
  return [p.v, P.s, p.w, seen.join('|')].join(',');
}

const names: string[] = [];
function twice(method: (n: number) => number, _context: ClassMethodDecoratorContext) {
  return function (this: unknown, n: number): number { return 2 * method.call(this, n); };
}
function double(_value: undefined, context: ClassFieldDecoratorContext) {
  names.push(String(context.name) + ' ' + context.private);
  return (n: number) => n * 2;
}
function plusOne(target: ClassAccessorDecoratorTarget<unknown, number>, _context: ClassAccessorDecoratorContext) {
  return { init(n: number) { return n + 1; }, get(this: unknown) { return target.get.call(this) * 10; } };
}
function mark(_value: unknown, context: ClassMethodDecoratorContext) {
  context.addInitializer(function () { names.push('init ' + String(context.name)); });
}
export function privates(): string {
  class P {
    @double #v = 3;
    @plusOne accessor #a = 1;
    @twice #m(n: number): number { return n + 1; }
    @mark #h(): void {}
    read(): number { this.#a = 5; return this.#v + this.#a + this.#m(3); }
  }
  return new P().read() + ' ' + names.join('|');
}

function count(list: string[]) {
  return (_value: undefined, _context: ClassFieldDecoratorContext) => (n: number) => n + list.length;
}
function offset(o: { k: number }, labels: readonly string[]) {
  return function (method: (n: number) => number, _context: ClassMethodDecoratorContext) {
    return function (this: unknown, n: number): number { return method.call(this, n) + o.k + labels.length; };
  };
}
export function factories(): string {
  const xs = ['a', 'b'];
  const o = { k: 1 };
  class P {
    @count(xs) n = 1;
    @offset(o, ['x', 'y']) f(n: number): number { return n; }
  }
  const p = new P();
  xs.push('c');
  o.k = 10;
  return [p.n, new P().n, p.f(1)].join(',');
}
` });
});

test('decorators, mixins and classes in functions fail closed where they would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  const method = 'class A { y = 1; @dec m(): number { return 1; } }\nexport function f(): number { return new A().m(); }';
  for (const [source, message] of [
    ['function d(_v: unknown, c: ClassFieldDecoratorContext) { c.addInitializer(async () => {}); }\nexport function f(): number { class A { @d x = 1; } return new A().x; }',
      /synchronous parameterless function/u],
    ['function dec(v: unknown) { return { init(this: unknown, v: number) { return this ? v : 0; } }; }\nexport function f(): number { class A { @dec accessor x = 1; } return new A().x; }',
      /a local initializer can read only earlier data fields/u],
    ['export function f(): number { class A { static accessor x = 1; } class B extends A { static y = super.x; } return B.y; }',
      /super accessor only after all fields/u],
    ['export function f(): number { const A = class { static accessor x = 1; }; class B extends A {} return B.x; }',
      /an inner class name/u],
    ['function d(m: () => number) { return function (): number { return m.call(null); }; }\nexport function f(): number { class A { @d m(): number { return 1; } } return new A().m(); }',
      /call a decorated local method with this as receiver/u],
    ['function d(m: (x?: number) => number) { return function (this: unknown, ...args: [number?]): number { return m.apply(this, args); }; }\nexport function f(): number { class A { @d m(x?: number): number { return x ?? 1; } } return new A().m(); }',
      /a replaced local method needs fixed, required parameters/u],
    ['function d(v: unknown, c: ClassDecoratorContext) { String(v); }\nexport function f(): number { @d class A { x = 1; } return new A().x; }',
      /cannot use the target/u],
    ['function d(v: unknown, c: ClassDecoratorContext) { return class {}; }\nexport function f(): number { @d class A {} return 1; }',
      /a decorator on a class in a function cannot replace the class/u],
    ['function dec<T extends new (...args: any[]) => object>(t: T, c: ClassDecoratorContext) { return class extends t { n = String(c.name); }; }\n@dec class A { x = 1; }\nexport function f(): number { return new A().x; }',
      /a mixin class can only use its base, literal parameters and module-level names \(c\)/u],
    ['function dec(t: typeof A, c: ClassDecoratorContext) { return class { static n = 2; x = 2; }; }\n@dec class A { static n = 1; x = 1; }\nexport function f(): number { return new A().x; }',
      /a class a decorator replaces with a class not extending it cannot have static fields/u],
    ['function dec(t: () => number, c: ClassMethodDecoratorContext) { return t.bind(null); }\n' + method,
      /a decorator must return a function written in the compiled modules/u],
    ['function dec(t: undefined, c: ClassFieldDecoratorContext<A, number>) { return function (this: A, v: number): number { return v + this.y; }; }\nclass A { y = 1; @dec x = 2; }\nexport function f(): number { return new A().x; }',
      /cannot use `this` here: it runs before the object has its fields/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext<A>) { c.addInitializer(function (this: A) { this.y++; }); }\n' + method,
      /runs before this field is initialized, where it cannot use `this`/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext) { console.log(String(c.name)); }\n' + method,
      /cannot load there: .*console is not defined/u],
    ['class Box { v = 1; }\nfunction dec(t: ClassAccessorDecoratorTarget<typeof A, Box>, _c: ClassAccessorDecoratorContext<typeof A, Box>) { return { get(this: typeof A): Box { return t.get.call(this); } }; }\nclass A { @dec static accessor box: Box = new Box(); }\nexport function f(): number { return A.box.v; }',
      /a static accessor whose getter a decorator replaces must hold a plain value/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext<A>) { return function (this: A): number { return typeof c.addInitializer === "function" ? 1 : 0; }; }\n' + method,
      /context.addInitializer is unsupported at run time/u],
    ['function dec(t: (this: A, n?: number) => number, c: ClassMethodDecoratorContext) { return function (this: A, ...args: [number?]): number { return args.length; }; }\nclass A { @dec m(n?: number): number { return n ?? 0; } }\nexport function f(): number { return new A().m(); }',
      /calls may pass fewer/u],
    ['type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T) { return class extends Base { static k = 1; }; }\nclass B {}\nexport function f(): object { return new (M(B))(); }',
      /a function-local mixin cannot have static members/u],
    ['type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T, n: number) { return class extends Base { k = n; }; }\nclass B {}\nfunction size(): number { return 3; }\nexport function f(): boolean { const Local = M(B, size()); return new Local() instanceof Local; }',
      /arguments of a mixin applied in a function, other than its base, must be literals/u],
    ['type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T, n: number) { return class extends Base { k = n; }; }\nclass B {}\nfunction size(): number { return 3; }\nclass D extends M(B, size()) {}\nexport function f(): number { return new D().k; }',
      /arguments of a mixin other than its base must be literals, consts, or object and array literals/u],
    ['export function f(k: number): number { let t = 0; for (let j = 0; j < k; j++) { class P { n(): number { return j; } } j++; t += new P().n(); } return t; }', /class declarations in functions are unsupported here/u],
    ['function d(n: number) { return (v: undefined, c: ClassFieldDecoratorContext) => (x: number) => x + n++; }\nexport function f(): number { class P { @d(1) n = 1; } return new P().n; }',
      /cannot change its captured parameters/u],
    ['function d(n: number) { let k = n; return (v: undefined, c: ClassFieldDecoratorContext) => (x: number) => x + k++; }\nexport function f(): number { class P { @d(1) n = 1; } return new P().n; }',
      /a local decorator factory can run only expression statements before returning/u],
    ['function d(v: undefined, c: ClassFieldDecoratorContext) { (c.metadata as Record<string, number>)["x"] = 1; }\nexport function f(): number { class P { @d n = 1; } return new P().n; }',
      /context.metadata is undefined \(Node defines no Symbol.metadata\)/u],
    ['function d(v: undefined, c: ClassFieldDecoratorContext<{ n: number }, number>) { c.addInitializer(function (this: { n: number }) { c.access.has(this); }); }\nexport function f(): number { class Q { @d n = 1; } return new Q().n; }',
      /context.access.has only with this, on an instance method/u],
    ['class B { static n = 2; x = 2; }\nfunction dec(t: unknown, c: ClassDecoratorContext) { return B; }\n@dec class A { static n = 1; x = 1; }\nexport function f(): number { return new A().x; }',
      /a class a decorator replaces with another class cannot have static fields or blocks/u],
    ['class B<T> { x = 2; }\nfunction dec(t: unknown, c: ClassDecoratorContext) { return B; }\n@dec class A<T> { x = 1; }\nexport function f(): number { return new A<number>().x; }',
      /replacing a generic class, or replacing a class with a generic one/u],
    ['class B { x = 2; }\nfunction dec(t: unknown, c: ClassDecoratorContext) { return B; }\n@dec class A { x = 1; }\nexport function f(): number { const B = 5; return new A().x + B; }',
      /B names something else here, where A must name it/u],
    ['export function f(k: number): number { class P { n(): number { return k; } } const all = [P]; return all.length; }', /class declarations in functions are unsupported here/u],
    ['export function f(): number { class C { static x = this.get(); static get(): number { return 1; } } return C.x; }',
      /only earlier static fields/u],
    ['export function f(): number { class C { static { new C(); } static x = 1; } return C.x; }',
      /cannot be constructed or tested before all static fields are initialized/u],
    ['export function f(): number { class C { static { this.x = 2; } static x = 1; } return C.x; }',
      /before its initialization|only earlier static fields/u],
    ['export function f(): number { class Base { static x = 1; } class Child extends Base { static { super.x = 2; } static y = 0; } return Child.x; }',
      /can write through super only after all fields are initialized/u],
    ['export function f(): number { class Base { static init(): number { return 1; } } class Child extends Base { static x = super.init(); } return Child.x; }',
      /can call a super method only after all fields are initialized/u],
    ['export function f(): number { class Base { static run(): number { return this.get(); } static get(): number { return 1; } } '
      + 'const Child = class extends Base { static x = 2; static get(): number { return Child.x; } static { this.run(); } }; return Child.x; }',
      /cannot access Child before its binding is initialized/u],
    ['export function f(): number { class C { static x = 1; static read = () => C.x; } C.x++; return C.read(); }',
      /cannot capture local static state before all fields are initialized/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});

test('emitDecoratorMetadata fails closed', t => {
  const { write, compile } = workspace(t, { experimentalDecorators: true, emitDecoratorMetadata: true });
  write('entry.ts', 'function dec(t: object, k: string, d: PropertyDescriptor): void {}\nclass A { @dec m(): number { return 1; } }\nexport function f(): number { return new A().m(); }');
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /emitDecoratorMetadata is unsupported/u);
});

// (`dead` is refused first: the program converts without the code that never runs, src/unreached-code.mjs.)
test('decorated classes stay whole in a program converted without the code that never runs', t => {
  matchesNode(t, { 'entry.ts': `const dead = (source: ReadonlyMap<string, number> | (() => symbol)): void => { void source; };
const calls: string[] = [];
function logged(target: (this: Service, n: number) => number, context: ClassMethodDecoratorContext): (this: Service, n: number) => number {
  const label = describe(String(context.name));
  return function (this: Service, n: number): number { calls.push(label); return target.call(this, n) + 1; };
}
function describe(name: string): string { return '<' + name + '>'; }
class Service {
  @logged twice(n: number): number { return this.scale(n); }
  private scale(n: number): number { return n * 2; }
}
export function main(): string { return new Service().twice(4) + calls.join(); }
` });
});
