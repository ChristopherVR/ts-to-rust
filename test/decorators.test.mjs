import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

// Decorators (both flavours), accessor fields, mixins and classes declared in functions. Node
// runs no decorators natively: the reference is tsc's output for the project's options, run in
// Node, as the compiler's own compile-time evaluation runs it.
const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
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
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  // tsc's output of every module, run in Node: each exported function's result.
  const reference = () => {
    mkdirSync(join(root, 'ref'), { recursive: true });
    for (const [path, text] of files) {
      if (!path.endsWith('.ts')) continue;
      const js = ts.transpileModule(text, { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022, experimentalDecorators: Boolean(options.experimentalDecorators) } }).outputText;
      writeFileSync(join(root, 'ref', path.replace(/\.ts$/u, '.js')), js);
    }
    const js = createRequire(join(root, 'ref', 'index.js'))('./entry.js');
    const names = Object.keys(js);
    return { names, lines: names.map(name => String(js[name]())) };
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

test('decorators, mixins and classes in functions fail closed where they would differ from JavaScript', t => {
  const { write, compile } = workspace(t);
  const method = 'class A { y = 1; @dec m(): number { return 1; } }\nexport function f(): number { return new A().m(); }';
  for (const [source, message] of [
    ['function dec<T extends new (...args: any[]) => object>(t: T, c: ClassDecoratorContext) { return class extends t {}; }\n@dec class A { x = 1; }\nexport function f(): number { return new A().x; }',
      /a class decorator replacing the class is unsupported/u],
    ['function dec(t: () => number, c: ClassMethodDecoratorContext) { return t.bind(null); }\n' + method,
      /a decorator must return a function written in the compiled modules/u],
    ['function dec(t: undefined, c: ClassFieldDecoratorContext<A, number>) { return function (this: A, v: number): number { return v + this.y; }; }\nclass A { y = 1; @dec x = 2; }\nexport function f(): number { return new A().x; }',
      /cannot use `this` here: it runs before the object has its fields/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext<A>) { c.addInitializer(function (this: A) { this.y++; }); }\n' + method,
      /run before the fields are initialized/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext) { console.log(String(c.name)); }\n' + method,
      /cannot load there: .*console is not defined/u],
    ['function dec(t: (this: A) => number, c: ClassMethodDecoratorContext<A>) { return function (this: A): number { return c.access.has(this) ? 1 : 0; }; }\n' + method,
      /context.access is unsupported at run time/u],
    ['function dec(t: (this: A, n?: number) => number, c: ClassMethodDecoratorContext) { return function (this: A, ...args: [number?]): number { return args.length; }; }\nclass A { @dec m(n?: number): number { return n ?? 0; } }\nexport function f(): number { return new A().m(); }',
      /calls may pass fewer/u],
    ['type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T) { return class extends Base { k = 1; }; }\nclass B {}\nexport function f(): number { return new (M(B))().k; }',
      /apply mixin M in a class's extends clause or a module-level const/u],
    ['type C = new (...args: any[]) => object;\nfunction M<T extends C>(Base: T, n: number) { return class extends Base { k = n; }; }\nclass B {}\nconst size = 2 + 1;\nclass D extends M(B, size) {}\nexport function f(): number { return new D().k; }',
      /arguments of a mixin other than its base must be literals/u],
    ['class Q { n = 2; }\nexport function f(x: Q): boolean { class P extends Q { n = 1; } return x instanceof P; }', /class declarations in functions are unsupported here/u],
    ['export function f(k: number): number { const P = class { n = k; }; return new P().n; }', /class expressions are unsupported here/u],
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
