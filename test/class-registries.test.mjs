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

test('registries that stay conversion errors', t => rejects(t, [
  ['a property of a module constant assigned', `const registry = { M };
export function f(): string { registry.M = Sub; return new registry.M().hi(); }`, /module data registry holds an object whose fields change/u],
  ['a property assigned an unrelated class', `class Like { x = 4; static made = 0; static make(): M { return new M(); } hi(): string { return 'like'; } }
const registry = { M };
export function f(): string { registry.M = Like; return new registry.M().hi(); }`, /Like is not M or a class extending it/u],
  ['an alias assigned', `const registry = { M };
const other = registry;
export function f(): string { other.M = Sub; return new registry.M().hi(); }`, /holds an object whose fields change/u],
  ['Object.assign', `const registry = { M };
export function f(): string { Object.assign(registry, { M: Sub }); return new registry.M().hi(); }`, /unsupported call.*Object\.assign/u],
  ['passed to a function assigning it', `const registry = { M };
function swap(r: { M: typeof M }): void { r.M = Sub; }
export function f(): string { swap(registry); return new registry.M().hi(); }`, /module data registry holds an object whose fields change/u],
  ['passed as any', `const registry = { M };
function swap(r: any): void { r.M = Sub; }
export function f(): string { swap(registry); return new registry.M().hi(); }`, /unsupported parameter type: any/u],
  ['JSON.stringify', `const registry = { M };
export function f(): string { return new registry.M().hi() + JSON.stringify(registry); }`, /JSON\.stringify of an object/u],
  ['a generic class', `class Box<T> { constructor(readonly v: T) {} }
const registry = { Box };
export function f(): string { return String(new registry.Box(4).v); }`, /a generic class as a value of its own type \(typeof Box\) is unsupported/u],
  ['a literal made by the module before its class', `const registry = make();
function make() { return { Late }; }
class Late { hi(): string { return 'late'; } }
export function f(): string { return new registry.Late().hi(); }`, /module data initializers only support/u],
  ['a literal in a function, of a class whose static initializers run code', `const registry = make();
function make() { return { Late }; }
class Late { static all: Late[] = [new Late()]; hi(): string { return 'late'; } }
export function f(): string { return new registry.Late().hi(); }`, /static initializers that run code, is unsupported/u],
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
const EARLY = /module initialization may use the class M as a value before its declaration in a\.ts has run/u;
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
        'a.ts': `import { attempt } from './b.js';\nconst early = attempt();\n${M}${OUT}`, 'b.ts': ATTEMPT }, 'ReferenceErrora', EARLY)),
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
