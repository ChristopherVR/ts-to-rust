// Classes constructed through a property of an object literal (`const registry = { M }`,
// `new registry.M()`) whose type TypeScript infers, each compared with Node.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

const CLASSES = `
class M {
  x = 3;
  static made = 0;
  hi(): string { return 'hi' + this.x; }
  static make(): M { M.made += 1; return new M(); }
}
class Sub extends M { hi(): string { return 'sub' + super.hi(); } }
class Other { y = 1; hi(): string { return 'other' + this.y; } }
class P { constructor(readonly a: number, readonly b: string = 'd') {} show(): string { return this.a + this.b; } }
`;

test('new of a class in a module-level object literal', t => compareStrings(t, `${CLASSES}
const registry = { M };
const renamed = { Q: M };
const several = { M, Sub, Other, P, label: 'q' };
const constant = { M, P } as const;
const nested = { v: 1, animals: { M, deep: { P } }, fixed: { Sub } as const };
const frozen = Object.freeze({ M });
const checked = { M, Sub } satisfies Record<string, new () => M>;
export function shorthand(): string { return new registry.M().hi() + new registry.M().x; }
export function bare(): string { const m = new registry.M; return m.hi(); }
export function renaming(): string { return new renamed.Q().hi(); }
export function many(): string {
  return [new several.M().hi(), new several.Sub().hi(), new several.Other().hi(), new several.P(1).show(),
    new several.P(2, 'z').show(), several.label].join();
}
export function asConst(): string { return new constant.M().hi() + new constant.P(1).show(); }
export function nesting(): string {
  return new nested.animals.M().hi() + new nested.animals.deep.P(4).show() + new nested.fixed.Sub().hi() + nested.v;
}
export function elements(): string { return new registry['M']().hi() + new (registry.M)().hi(); }
export function others(): string { return new frozen.M().hi() + new checked.M().hi() + new checked.Sub().hi(); }
export function values(): string {
  const Q = registry.M;
  const { M: R } = registry;
  registry.M.made = 4;
  return [new Q().hi(), new R().hi(), registry.M.make().hi(), String(M.made), String(renamed.Q === M), String(registry.M === renamed.Q),
    String(new M() instanceof registry.M), typeof registry.M, several.Sub.name, Object.keys(several).join()].join();
}
`, ['shorthand', 'bare', 'renaming', 'many', 'asConst', 'nesting', 'elements', 'others', 'values']));

const BOX = `class Box<T> {
  items: T[] = [];
  constructor(readonly v: T) {}
  add(v: T): this { this.items.push(v); return this; }
}
`;

test('a class assigned to a property while the modules load, through a function', t => compareStrings(t, `${CLASSES}
const registry = { M };
function install(): number { registry.M = Sub; return 1; }
const done = install();
export function read(): string { return new registry.M().hi() + done; }
`, ['read']));

test('assigning a class to a property of a module-level object', t => compareStrings(t, `${CLASSES}
import { shared, make } from './shared';
import { Second } from './classes';
class P2 extends P { show(): string { return 'p2' + super.show(); } }
const registry = { M };
const nested = { count: 1, animals: { M, deep: { P } }, label: 'q' };
export function swapped(): string {
  const before = new registry.M().hi();
  const Held = registry.M;
  const value = (registry.M = Sub);
  return [before, new registry.M().hi(), new Held().hi(), value.name, String(registry.M === Held), String(registry.M === Sub)].join();
}
export function kept(): string { return new registry.M().hi(); }
export function statics(): string { registry.M = M; registry.M.make(); return String(M.made); }
export function inner(): string {
  const before = new nested.animals.deep.P(1).show();
  nested.animals.deep.P = P2;
  nested.animals.M = Sub;
  nested.count++;
  nested.label += 'z';
  return [before, new nested.animals.deep.P(2).show(), new nested.animals.M().hi(), nested.count, nested.label].join();
}
export function acrossModules(): string {
  const before = make();
  shared.First = Second;
  return before + make() + new shared.First().hi();
}
`, ['swapped', 'kept', 'statics', 'inner', 'acrossModules'], {
  'classes.ts': `export class First { hi(): string { return 'first'; } }
export class Second extends First { hi(): string { return 'second'; } }
`,
  'shared.ts': `import { First } from './classes';
export const shared = { First };
export function make(): string { return new shared.First().hi(); }
`,
}));

test('a class chosen by a varying key', t => compareStrings(t, `${CLASSES}
const registry = { M, Sub, Other };
const order = ['Sub', 'M'] as const;
interface Item { kind: keyof typeof registry }
let log = '';
function arg(n: number): number { log += n; return n; }
export function parameter(): string {
  const make = (key: keyof typeof registry): string => { const made = new registry[key](); return made.hi(); };
  return (Object.keys(registry) as (keyof typeof registry)[]).map(make).join();
}
export function fields(): string {
  const items: Item[] = [{ kind: 'Other' }, { kind: 'M' }];
  return items.map(item => { const made = new registry[item.kind](); return made.hi(); }).join();
}
export function elements(): string {
  let out = '';
  for (let i = 0; i < order.length; i++) out += new registry[order[i]!]().hi();
  return out;
}
function generic<Key extends 'M' | 'Sub'>(key: Key): string { return new registry[key]().hi(); }
export function typeParameter(): string { return generic('Sub') + generic('M'); }
const pair = { P, Q: P };
class P3 extends P { show(): string { return 'p3' + super.show(); } }
function replacing(n: number): number { pair.P = P3; pair.Q = P3; return n; }
// The class is read before the arguments run.
export function order2(): string {
  let out = '';
  for (const key of ['P', 'Q', 'P'] as const) out += new pair[key](replacing(1)).show();
  return out;
}
// A key that is no name of the object: the arguments run, then the TypeError.
function unchecked(name: string): string {
  try { return new pair[name as keyof typeof pair](arg(7)).show(); } catch (error) { return (error as Error).name + ': ' + (error as Error).message; }
}
function uncheckedField(item: { kind: string }): string {
  try { const made = new registry[item.kind as keyof typeof registry](); return made.hi(); } catch (error) { return String(error); }
}
export function missing(): string { log = ''; return [unchecked('P'), unchecked('nope'), unchecked('toString'), log, uncheckedField({ kind: 'Cat' })].join(); }
function choose(key: 'P' | 'Q'): 'P' | 'Q' { log += 'k' + key; return key; }
export function called(): string {
  log = '';
  const made = [new pair[choose('Q')](arg(1)).show(), new pair[choose('P')](arg(2), 'z').show()];
  return made.join() + log;
}
`, ['parameter', 'fields', 'elements', 'typeParameter', 'order2', 'missing', 'called']));

test('generic classes in an object', t => compareStrings(t, `${CLASSES}${BOX}
import { crates } from './crates';
const registry = { Box, M, inner: { Box } };
const frozen = Object.freeze({ Box });
export function inferred(): string {
  const box = new registry.Box(4);
  const text = new registry.Box<string>('s').add('q');
  return [box.v + 1, text.v, text.items.join(), new registry.inner.Box(true).v, new registry['Box']('k').v, new registry.M().hi()].join();
}
function wrap<T>(v: T): Box<T> { return new registry.Box(v); }
export function inGenericFunction(): string { return wrap(1).add(2).items.join() + wrap('a').v; }
export function tested(): string {
  const box = new Box(1);
  return String(box instanceof registry.Box) + registry.Box.name + new frozen.Box(3).v + Object.keys(frozen).join();
}
export function fromModule(): string { return new crates.Crate([1, 2]).size() + new crates.Crate(['a']).first(); }
`, ['inferred', 'inGenericFunction', 'tested', 'fromModule'], {
  'crates.ts': `class Crate<T> { constructor(readonly all: T[]) {} size(): number { return this.all.length; } first(): string { return String(this.all[0]); } }
export const crates = { Crate };
`,
}));

test('effects and errors of constructors and arguments, in order', t => compareStrings(t, `
let log = '';
class E { constructor(s: string) { log += s; if (s === 'bad') throw new Error('thrown'); } }
class Item { constructor(readonly e: E, readonly n: number) {} }
const registry = { E, Item };
function arg(s: string): string { log += '<'; return s; }
function fails(): string { throw new Error('argument'); }
export function effects(): string {
  log = '';
  new registry.E(arg('1'));
  const item = new registry.Item(new registry.E(arg('2')), log.length);
  return log + item.n + (item.e instanceof E);
}
export function errors(): string {
  log = '';
  for (const bad of [true, false]) {
    try {
      new registry.E(bad ? 'bad' : fails());
      log += 'unreached';
    } catch (error) {
      log += (error as Error).message;
    }
  }
  return log;
}
`, ['effects', 'errors']));

test('registries in functions may change and be passed on', t => compareStrings(t, `${CLASSES}
function swap(r: { M: typeof M }): void { r.M = Sub; }
export function local(): string { const r = { M, k: 2 }; return new r.M().hi() + r.k; }
export function reassigned(): string {
  const r = { M };
  const first = new r.M().hi();
  r.M = Sub;
  return first + new r.M().hi();
}
export function escaped(): string { const r = { M }; swap(r); return new r.M().hi(); }
export function spread(): string { const r = { M }; const all = { ...r, P }; return new all.M().hi() + new all.P(1).show(); }
`, ['local', 'reassigned', 'escaped', 'spread']));

test('registries of classes of other modules', t => compareStrings(t, `
import { registry } from './registry';
import * as lib from './registry';
import { Dog } from './animals';
export function imported(): string { return new registry.Dog('a').speak() + new lib.registry.Feline('b').speak(); }
export function same(): string { return String(registry.Dog === Dog) + (new Dog('c') instanceof registry.Dog); }
`, ['imported', 'same'], {
  'animals.ts': `export class Dog { constructor(readonly name: string) {} speak(): string { return this.name + ' woof'; } }
export default class Cat { static all = new Map<string, number>(); constructor(readonly name: string) {} speak(): string { return this.name + ' meow'; } }
`,
  'registry.ts': `import Feline, { Dog } from './animals';
export const registry = { Dog, Feline };
`,
}));

// A function called before the class declaration runs finds no class, as in JavaScript (esbuild's
// bundle throws a TypeError there, so the test only looks for an error).
test('a literal made before its class is declared', t => compareStrings(t, `
const early = attempt();
function attempt(): string {
  let seen = '';
  try {
    const r = { M };
    seen = new r.M().hi();
  } catch {
    seen = 'too early';
  }
  return seen;
}
class M { hi(): string { return 'hi'; } }
export function before(): string { return early; }
export function after(): string { return attempt(); }
`, ['before', 'after']));

test('registries another name or function changes', t => compareStrings(t, `${CLASSES}
const registry = { M };
const other = registry;
export function alias(): string { const first = new registry.M().hi(); other.M = Sub; return first + new registry.M().hi() + (registry === other) + (new registry.M() instanceof Sub); }
const outer = { inner: { M } };
export function inner(): string { const old = outer.inner; outer.inner = { M: Sub }; return new outer.inner.M().hi() + new old.M().hi() + outer.inner.M.name; }
const listed = { M };
export function keys(): string { listed.M = Sub; return Object.keys(listed).join() + new listed.M().hi() + listed.M.made; }
const passed = { M };
function swap(r: { M: typeof M }): void { r.M = Sub; }
export function pass(): string { swap(passed); return new passed.M().hi() + passed.M.make().hi() + M.made; }
`, ['alias', 'inner', 'keys', 'pass']));

test('registries that stay conversion errors', t => rejects(t, [
  ['a property assigned an unrelated class', `class Like { x = 4; static made = 0; static make(): M { return new M(); } hi(): string { return 'like'; } }
const registry = { M };
export function f(): string { registry.M = Like; return new registry.M().hi(); }`, /Like is not M or a class extending it/u],
  ['Object.assign', `const registry = { M };
export function f(): string { Object.assign(registry, { M: Sub }); return new registry.M().hi(); }`, /unsupported call.*Object\.assign/u],
  ['passed as any', `const registry = { M };
function swap(r: any): void { r.M = Sub; }
export function f(): string { swap(registry); return new registry.M().hi(); }`, /unsupported expression|unsupported parameter type: any/u],
  ['JSON.stringify', `const registry = { M };
export function f(): string { return new registry.M().hi() + JSON.stringify(registry); }`, /JSON\.stringify of an object/u],
  ['a generic class the program may replace', `${BOX}class Other2<T> extends Box<T> {}
const registry = { Box };
export function f(): string { registry.Box = Other2; return String(new registry.Box(4).v); }`, /generic class/u],
  ['a generic class in an object passed on', `${BOX}const registry = { Box };
function g(r: typeof registry): void {}
export function f(): string { g(registry); return String(new registry.Box(4).v); }`, /needs a module-level const object literal/u],
  ['a generic class in an object of a function', `${BOX}export function f(): string { const registry = { Box }; return String(new registry.Box(4).v); }`,
    /needs a module-level const object literal/u],
  ['a generic class kept', `${BOX}const registry = { Box };
export function f(): string { const B = registry.Box; return String(new B(4).v) + new registry.Box(1).v; }`,
    /a generic class as a value of its own type \(typeof Box\) is unsupported/u],
  ['a generic class a key may choose', `${BOX}const registry = { Box, B: Box };
export function f(): string { let s = ''; for (const k of ['Box', 'B'] as const) s += new registry[k]<number>(4).v; return s; }`,
    /where it may be the generic class Box/u],
  ['a literal made by the module before its class', `const registry = make();
function make() { return { Late }; }
class Late { hi(): string { return 'late'; } }
export function f(): string { return new registry.Late().hi(); }`, /ReferenceError \(Cannot access 'Late' before initialization\)/u],
  ['a literal made before its class, which has static initializers', `const registry = make();
function make() { return { Late }; }
class Late { static all: Late[] = [new Late()]; hi(): string { return 'late'; } }
export function f(): string { return new registry.Late().hi(); }`, /ReferenceError \(Cannot access 'Late' before initialization\)/u],
], CLASSES));

// Modules importing each other, which Node.js runs as ES modules: a bundle's scopes differ there.
// entry.ts exports `f(): string`. `rejected`: the conversion error expected, where Node.js
// throws a ReferenceError (`expected` is what it prints).
async function inCycle(t, files, expected, rejected) {
  const { root, run, write, compile } = workspace(t);
  for (const [path, text] of Object.entries(files)) write(path, text);
  await build({ absWorkingDir: root, entryPoints: Object.keys(files), outdir: 'esm', format: 'esm', logLevel: 'silent' });
  write('esm/package.json', '{"type":"module"}');
  write('esm/run.js', "try { const m = await import('./entry.js'); console.log(m.f()); } catch (e) { console.log('threw ' + e.name); }");
  assert.equal(success(run(process.execPath, ['esm/run.js'])), expected);
  const result = compile();
  if (rejected) {
    assert.notEqual(result.status, 0, 'expected a conversion error');
    assert.match(result.stderr, rejected);
    return;
  }
  success(result);
  write('main.rs', `#[allow(dead_code, unused_imports)]
mod generated;
trait Show { fn show(self) -> String; }
impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16_lossy(&self) } }
impl<E> Show for Result<Vec<u16>, E> { fn show(self) -> String { match self { Ok(units) => units.show(), Err(_) => String::from("<error>") } } }
fn main() { println!("{}", generated::f().show()); }
`);
  const executable = process.platform === 'win32' ? 'main.exe' : './main';
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.equal(success(run(process.platform === 'win32' ? `${root}/main.exe` : executable, [])), expected);
}

const CYCLE_ENTRY = "import { out } from './a.js';\nexport function f(): string { return out(); }\n";
const EARLY = /Node\.js throws a ReferenceError \(Cannot access 'M' before initialization\) while the modules load/u;
const CYCLIC = /module initialization reads M from a\.ts, which is part of an import cycle/u;
// The class, without code in its static initializers and with it.
for (const [kind, member] of [['without static code', ''], ['with static code', 'static all: M[] = [new M()]; ']]) {
  const M = `export class M { ${member}hi(): string { return 'a'; } }\n`;
  const OUT = 'export function out(): string { return early + attempt(); }\n';
  // Inferred (a registry) and with an explicit constructor type.
  for (const [form, type] of [['registry', ''], ['explicit type', ': { M: new () => M }']]) {
    const ATTEMPT = `import { M } from './a.js';
export function attempt(): string {
  let s = '';
  try { const r${type} = { M: M }; s = new r.M().hi(); } catch (e) { s = (e as Error).name; }
  return s;
}
`;
    test(`import cycles: ${form} of a class ${kind}`, t => Promise.all([
      t.test('a literal made by a function called before the class', child => inCycle(child, { 'entry.ts': CYCLE_ENTRY,
        'a.ts': `import { attempt } from './b.js';\nconst early = attempt();\n${M}${OUT}`, 'b.ts': ATTEMPT }, 'ReferenceErrora')),
      t.test('a literal kept from before the class', child => inCycle(child, { 'entry.ts': CYCLE_ENTRY,
        'a.ts': `import { make } from './b.js';\nconst r = make();\n${M}export function out(): string { return new r.M().hi(); }\n`,
        'b.ts': `import { M } from './a.js';\nexport function make()${type} { return { M: M }; }\n` }, 'threw ReferenceError', EARLY)),
      t.test('a registry of a module running before the class', child => inCycle(child, { 'entry.ts': CYCLE_ENTRY,
        'a.ts': `import { g } from './b.js';\n${M}export function out(): string { return g(); }\n`,
        'b.ts': `import { M } from './a.js';\nconst registry${type} = { M: M };\nexport function g(): string { return new registry.M().hi(); }\n` },
      'threw ReferenceError', CYCLIC)),
      t.test('a literal made after the class', child => inCycle(child, { 'entry.ts': CYCLE_ENTRY,
        'a.ts': `import { attempt } from './b.js';\n${M}const early = attempt();\n${OUT}`, 'b.ts': ATTEMPT }, 'aa')),
      t.test('a registry of a module running after the class', child => inCycle(child, {
        'entry.ts': "import { g } from './b.js';\nimport { useA } from './a.js';\nexport function f(): string { return useA() + g(); }\n",
        'a.ts': `import { g } from './b.js';\n${M}export function useA(): string { return g(); }\n`,
        'b.ts': `import { M } from './a.js';\nconst registry${type} = { M: M };\nexport function g(): string { return new registry.M().hi(); }\n` }, 'aa')),
    ]));
  }
}
