// Code that runs while the modules load and uses a class, a constant or a static field before
// its declaration has run. Node.js runs each program as ES modules: a bundle's scopes differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { rejects, success, workspace } from './support/compare.mjs';

// entry.ts exports `f(): string`, which must give what Node.js gives.
async function matches(t, files, expected) {
  const { root, run, write, compile } = workspace(t);
  if (typeof files === 'string') files = { 'entry.ts': files };
  for (const [path, text] of Object.entries(files)) write(path, text);
  await build({ absWorkingDir: root, entryPoints: Object.keys(files), outdir: 'esm', format: 'esm', logLevel: 'silent' });
  write('esm/package.json', '{"type":"module"}');
  write('esm/run.js', "import { f } from './entry.js'; console.log(f());");
  assert.equal(success(run(process.execPath, ['esm/run.js'])), expected);
  success(compile());
  write('main.rs', `#[allow(dead_code, unused_imports)]
mod generated;
trait Show { fn show(self) -> String; }
impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16_lossy(&self) } }
impl<E> Show for Result<Vec<u16>, E> { fn show(self) -> String { match self { Ok(units) => units.show(), Err(_) => String::from("<error>") } } }
fn main() { println!("{}", generated::f().show()); }
`);
  const executable = process.platform === 'win32' ? `${root}/main.exe` : './main';
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', executable]));
  assert.equal(success(run(executable, [])), expected);
}

const ERROR = "ReferenceError: Cannot access 'M' before initialization";
const HELPERS = `function build(c: new () => M): string { return new c().hi(); }
function pick(c: new () => M): new () => M { return c; }
function other(): M | Q { return new Q(); }
class Q { q = 1; }
`;
const USES = {
  'a plain new': ['s = new M().hi();', 'hi'],
  'a static field': ['s = String(M.count);', '3'],
  'a static method': ['s = M.make().hi();', 'hi'],
  'an assignment of a static field': ["M.count = 3; s = 'wrote';", 'wrote'],
  instanceof: ['s = String(other() instanceof M);', 'false'],
  name: ['s = M.name;', 'M'],
  'a constructor type': ['const C: new () => M = M; s = new C().hi();', 'hi'],
  'typeof M': ['const C: typeof M = M; s = new C().hi();', 'hi'],
  'an argument': ['s = build(M);', 'hi'],
  '===': ['s = String(pick(M) === M);', 'true'],
  'an object literal': ['const r = { M }; s = new r.M().hi();', 'hi'],
};
const attempt = use => `function attempt(): string {
  let s = '';
  try { ${use} } catch (e) { s = (e as Error).name + ': ' + (e as Error).message; }
  return s;
}
`;
const classOf = early => `class M { ${early}static count = 3; static make(): M { return new M(); } hi(): string { return 'hi'; } }\n`;
const ENTRY = "import { out } from './a.js';\nexport function f(): string { return out(); }\n";

for (const [kind, [use, after]] of Object.entries(USES)) {
  const expected = `${ERROR}/${after}`;
  const importing = `import { M } from './a.js';\n${HELPERS}export ${attempt(use)}`;
  test(`a class used too early: ${kind}`, t => Promise.all([
    t.test('by its own static initializer', child => matches(child,
      `${HELPERS}${attempt(use)}${classOf('static early = attempt(); ')}export function f(): string { return M.early + '/' + attempt(); }\n`, expected)),
    t.test('by an earlier constant', child => matches(child,
      `${HELPERS}${attempt(use)}const early = attempt();\n${classOf('')}export function f(): string { return early + '/' + attempt(); }\n`, expected)),
    t.test('by its own static initializer, through an import cycle', child => matches(child, { 'entry.ts': ENTRY,
      'a.ts': `import { attempt } from './b.js';\nexport ${classOf('static early = attempt(); ')}export function out(): string { return M.early + '/' + attempt(); }\n`,
      'b.ts': importing }, expected)),
    t.test('by an earlier constant, through an import cycle', child => matches(child, { 'entry.ts': ENTRY,
      'a.ts': `import { attempt } from './b.js';\nconst early = attempt();\nexport ${classOf('')}export function out(): string { return early + '/' + attempt(); }\n`,
      'b.ts': importing }, expected)),
  ]));
}

const CATCH = 'catch (e) { return (e as Error).message; }';
test('the error names the binding as the module using it does', t => Promise.all([
  t.test('renamed, default, re-exported and namespace imports', child => matches(child, { 'entry.ts': ENTRY,
    'a.ts': `import { g } from './b.js';
const early = g();
export class M { n = 1; }
export default class D { n = 2; }
export function out(): string { return early + '/' + g(); }
`,
    'r.ts': "export * from './a.js';\n",
    's.ts': "export { M as Again } from './a.js';\n",
    'b.ts': `import Own, { M as Q } from './a.js';
import * as ns from './r.js';
import { Again } from './s.js';
export function g(): string { return a() + ',' + b() + ',' + c() + ',' + d(); }
function a(): string { try { return 'v' + new Q().n; } ${CATCH} }
function b(): string { try { return 'v' + new Own().n; } ${CATCH} }
function c(): string { try { return 'v' + new ns.M().n; } ${CATCH} }
function d(): string { try { return 'v' + new Again().n; } ${CATCH} }
` }, ['Q', 'Own', 'M', 'Again'].map(name => `Cannot access '${name}' before initialization`).join() + '/v1,v2,v1,v1')),
  t.test('a class expression, a constant, a const function', child => matches(child, `const early = a() + ',' + b() + ',' + c();
const N = class Foo { n = 1; };
export const LATE = 5;
const fn = (): number => 4;
function a(): string { try { return 'v' + new N().n; } ${CATCH} }
function b(): string { try { return 'v' + LATE; } ${CATCH} }
function c(): string { try { return 'v' + fn(); } ${CATCH} }
export function f(): string { return early + '/' + a() + b() + c(); }
`, ['N', 'LATE', 'fn'].map(name => `Cannot access '${name}' before initialization`).join() + '/v1v5v4')),
]));

test('what the program does after an early use', t => Promise.all([
  t.test('catch without a binding, finally, a generator, a nested rethrow', child => matches(child, `class M {
  static a = plain(); static b = dropped(); static c = [...gen()].join(); static d = nested();
  n = 1;
}
function plain(): string { try { return 'v' + new M().n; } catch { return 'caught'; } }
function dropped(): number { let k = 0; for (let i = 0; i < 2; i++) { try { k += new M().n + 5; } finally { continue; } } return k; }
function* gen(): Generator<string> { try { yield 'v' + new M().n; } catch (e) { yield (e as Error).name; } }
function nested(): string {
  let s = '';
  try { try { s += new M().n; } catch (e) { s += 'in'; throw e; } finally { s += 'f'; } } catch (e) { s += (e as Error).name; }
  return s;
}
export function f(): string { return [M.a, M.b, M.c, M.d, plain(), dropped(), [...gen()].join(), nested()].join(); }
`, 'caught,0,ReferenceError,infReferenceError,v1,12,v1,1f')),
  t.test('data it changes', child => matches(child, `const log: string[] = [];
const early = go('x');
class M { n = 1; static all: string[] = []; static first = add('y'); }
function go(s: string): number { try { return new M().n; } catch (e) { log.push(s + (e as Error).name); return -1; } }
function add(s: string): string { try { M.all.push(s); } catch (e) { return (e as Error).name; } return s; }
export function f(): string { const n = M.all.length; return [early, log.join(), M.first, n, go('z'), log.length].join(); }
`, '-1,xReferenceError,ReferenceError,0,1,1')),
  t.test('a class in a function extends it', child => matches(child, `const early = attempt();
class M { n = 1; static later = attempt(); }
function attempt(): string { try { class Sub extends M { z = 1; } return 'v' + new Sub().n; } ${CATCH} }
export function f(): string { return [early, M.later, attempt()].join(); }
`, "Cannot access 'M' before initialization,Cannot access 'M' before initialization,v1")),
  t.test('a static field read before its initializer', child => matches(child, `class A { static a = A.get(); static b = 2; static get(): string { return String(A.b); } }
export function f(): string { return A.a + A.get(); }
`, 'undefined2')),
  t.test('a class passing itself to a function is initialized', child => matches(child, `class M { static a = outer(); static b = take(M); n = 1; }
function outer(): string { try { return take(M); } catch (e) { return (e as Error).message; } }
function take(c: new () => M): string { return 'v' + new c().n; }
export function f(): string { return M.a + M.b + outer(); }
`, "Cannot access 'M' before initializationv1v1")),
  t.test('the same, with functions of another module', child => matches(child, { 'entry.ts': ENTRY,
    'a.ts': `import { take, named } from './b.js';
export class M { static a = take(M); static b = named(); static c = outer(); static d = take(M); n = 1; }
function outer(): string { try { return take(M); } ${CATCH} }
export function out(): string { return [M.a, M.b, M.c, M.d].join(); }
`,
    'b.ts': `import { M } from './a.js';
export function take(c: new () => M): string { return 'v' + new c().n; }
export function named(): string { try { return take(M); } ${CATCH} }
` }, "v1,Cannot access 'M' before initialization,Cannot access 'M' before initialization,v1")),
  t.test('with an import the load does not have', child => matches(child, `import { basename } from 'node:path';
class M { static e = g(); n = 1; }
function g(): string { try { return 'v' + new M().n; } ${CATCH} }
export function f(): string { return M.e + g() + basename('/a/b'); }
`, "Cannot access 'M' before initializationv1b")),
]));

test('early uses that fail at conversion', t => rejects(t, [
  ['nothing catches the error', `class M { static early = attempt(); n = 1; }
function attempt(): number { return new M().n; }
export function f(): string { return String(M.early); }`, /Node\.js throws a ReferenceError \(Cannot access 'M' before initialization\) while the modules load/u],
  ['the result needs the machine the program runs on', `import { existsSync } from 'node:fs';
class M { static early = attempt(); n = 1; }
function attempt(): string { try { return String(existsSync('/nope')) + new M().n; } catch (e) { return (e as Error).message; } }
export function f(): string { return M.early; }`, /may use M before its declaration or initializer has run .* cannot load node:fs at compile time|code that runs while the modules load may use this binding before its declaration has run/u],
  ['the error itself is kept', `class M { static early = attempt(); n = 1; }
function attempt(): () => string { try { const n = new M().n; return () => 'v' + n; } catch (e) { return () => 'early'; } }
export function f(): string { return M.early(); }`, /before its declaration or initializer has run|can be stored as a function value/u],
]));

// A module constant that runs in `init()` (`Date.now()`), before the constants the functions it holds use.
test('a table may hold functions that use what is declared after it', async t => {
  await matches(t, `const started = Date.now();
const HEIGHTS = new Map<string, (n: number) => number>([['a', height], ['b', n => n + LIMIT]]);
const ALL = { height, list: [height, (n: number) => n - LIMIT] };
const LIMIT = 16;
const first = HEIGHTS.get('a')!(1);
function height(n: number): number { return n * LIMIT; }
export function f(): string {
  return started < 0 ? '' : [HEIGHTS.get('a')!(2), HEIGHTS.get('b')!(2), ALL.height(3), ALL.list[1]!(20), first].join();
}`, '32,18,48,4,16');
});

test('a table whose functions run while the modules load is followed', t => rejects(t, [
  ['taken out of the table', `const HEIGHTS = new Map<string, (n: number) => number>([['a', height]]);
const first = HEIGHTS.get('a')!(1);
`, /before its declaration has run/u],
  ['through another table', `const HEIGHTS = { list: [height] };
const ALL = [HEIGHTS];
const first = ALL[0]!.list[0]!(1);
`, /before its declaration has run/u],
  ['called for the table', `const HEIGHTS = [[1].map(height)];
const first = HEIGHTS.length;
`, /before its declaration has run/u],
  ['called by a spread', `const HEIGHTS = [...[1].map(height)];
const first = HEIGHTS.length;
`, /before its declaration has run/u],
].map(([label, source, expected]) => [label, `const started = Date.now();
${source}const LIMIT = 16;
function height(n: number): number { return n * LIMIT; }
export function f(): string { return String(first) + (started > 0); }`, expected])));
