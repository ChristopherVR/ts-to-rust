// Array, Map, Set and dictionary exports read through a namespace value that may be one of several
// modules, compared with Node.js: reads borrow the selected module's own collection, and a change
// made under any name reaches it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

const ES2023 = { target: 'ES2023' };
const modules = {
  'a.ts': `
export const list = ['a', 'b', 'c'];
export const nums = [1, 2, 3];
export const other = ['o', 'p'];
export const nested = [[1, 2], [3]];
export const map = new Map([['k', 1], ['q', 2]]);
export const set = new Set(['x', 'y']);
export const dict: Record<string, number> = { one: 1, two: 2 };
export const grown: string[] = [];
export function grow(): void { grown.push('A' + grown.length); }
`,
  'b.ts': `
export const list = ['z'];
export const nums = [9];
export const other = ['r'];
export const nested = [[8]];
export const map = new Map([['k', 5]]);
export const set = new Set(['w']);
export const dict: Record<string, number> = { one: 11 };
export const grown: string[] = [];
export function grow(): void { grown.push('B' + grown.length); }
`,
};
const prefix = `
import * as a from './a';
import * as b from './b';
function pick(first: boolean): typeof a | typeof b { return first ? a : b; }
`;
const compare = (t, source, names) => compareStrings(t, prefix + source, names, modules, false, ES2023);

test('reads of collection exports through a namespace value', async t => {
  await compare(t, `
let calls = 0;
function counted(): typeof a | typeof b { calls += 1; return pick(calls % 2 === 1); }
function index(): number { calls += 1; return 1; }
function key(): 'list' | 'other' { calls += 1; return calls % 2 === 1 ? 'list' : 'other'; }
function lent(items: readonly string[]): string { return items.join('-') + items[1]; }
function three(i: number): typeof a | typeof b { return i === 0 ? a : i === 1 ? b : pick(true); }
export function arrays(): string {
  const n = pick(true);
  const m = pick(false);
  const out = [String(n.list[1]), String(m.list[1]), n.list.join(), n.list.map(x => x + x).join(), String(n.list.includes('b')),
    n.list.slice(1).join(), String(n.list.length), String(n.list.at(-1)), String(n.list.indexOf('c')), n.nums.filter(x => x > 1).join(),
    String(n.nums.reduce((x, y) => x + y, 0)), String(n.list.find(x => x > 'a')), n.list.toSorted().join(), [...n.list].reverse().join(),
    JSON.stringify(n.list), String(n.list), String(Math.max(...n.nums)), lent(n.list), three(2).list.join(), String(three(1).list[0]),
    n.list.map((x, i) => x + n.list[i] + n.list.length).join(), n.nested.map(row => row.join('-')).join(), String(n.nested[0]?.[1])];
  for (const x of n.list) out.push(x);
  for (const [i, x] of m.list.entries()) out.push(i + x);
  n.list.forEach(x => { out.push(x); });
  const [p, q] = n.list;
  const alias = n.list;
  return out.join('|') + p + q + alias.join() + alias.length;
}
export function keyed(): string {
  const n = pick(true);
  const out = [String(n.map.get('k')), String(n.map.has('z')), String(n.map.size), [...n.map.keys()].join(), String(n.set.has('x')),
    String(n.set.size), [...n.set].join(), String(new Set(n.list).size), String(new Map(n.map).size), String(n.dict['one']),
    String(n.dict['none']), Object.keys(n.dict).join(), Object.entries(n.dict).map(([k, v]) => k + v).join(), String('two' in n.dict)];
  for (const [k, v] of n.map) out.push(k + v);
  for (const k of n.set) out.push(k);
  for (const k in n.dict) out.push(k);
  return out.join('|');
}
export function once(): string {
  calls = 0;
  const out = [String(counted().list[1]), counted().list.join(), counted().list.map(x => x + x).join(), String(counted().list.includes('b')),
    String(counted().list.length), String(counted().map.get('k')), String(counted().dict['one']), String(pick(true).list[index()])];
  for (const x of counted().list) out.push(x);
  return out.join('|') + calls;
}
export function runtimeKey(): string {
  calls = 0;
  const n = pick(true);
  return String(n[key()][1]) + n[key()].join() + a[key()].join() + calls;
}
let log = '';
function logged(): typeof a | typeof b { log += 'n'; return pick(true); }
function loggedKey(): 'list' | 'other' { log += 'k'; return 'other'; }
export function order(): string { return logged()[loggedKey()].join() + log; }
`, ['arrays', 'keyed', 'once', 'runtimeKey', 'order']);
});

test('changes reach the export under every name', async t => {
  const cases = {
    alias: `const l = n.list; l.push('!'); return a.list.join() + b.list.join() + n.list.join() + n.list[3] + l.length;`,
    loop: `const l = n.list; l.push('!'); let r = ''; for (const x of n.list) r += x; return r + n.list.map(x => x + x).join();`,
    field: `const x = { v: n.list }; x.v.push('!'); return a.list.join();`,
    write: `const x = { v: n.list }; x.v[0] = '!'; return n.list.join();`,
    argument: `add(n.list); return a.list.join();`,
    result: `give(true).push('!'); return a.list.join();`,
    structural: `const h: { list: string[] } = a; const l = h.list; l.push('!'); return n.list.join();`,
    identity: `const l = n.list; return String(l === a.list) + String(n.list === a.list) + String(n.list === b.list);`,
    inner: `const x = { v: n.nested[0]! }; x.v.push(9); return a.nested.map(row => row.join()).join('|');`,
    map: `const l = n.map; l.set('z', 3); n.map.set('y', 4); return [...a.map.keys()].join() + a.map.size + b.map.size;`,
    set: `n.set.add('n'); return [...a.set].join() + n.set.size;`,
    dict: `const l = n.dict; l['t'] = 4; return Object.keys(a.dict).join() + n.dict['t'];`,
    sort: `n.list.sort((p, q) => p < q ? 1 : -1); n.nums.reverse(); return a.list.join() + a.nums.join();`,
    state: `const l = n.grown; n.grow(); const x = { v: n.grown }; n.grow(); return l.join() + x.v.join() + n.grown.length + n.grown[1];`,
  };
  // Each change is a program of its own: whether a collection changes decides its representation.
  for (const [name, body] of Object.entries(cases)) await t.test(name, child => compare(child, [
    name === 'argument' ? `function add(items: string[]): void { items.push('+'); }` : '',
    name === 'result' ? 'function give(first: boolean): string[] { const n = pick(first); return n.list; }' : '',
    `export function run(): string { const n = pick(true); ${body} }`].join('\n'), ['run']));
});

test('a module constant stored under another name', async t => {
  const cases = {
    named: [`import { list } from './a';`, 'list'],
    namespace: [`import * as a from './a';`, 'a.list'],
  };
  for (const [name, [head, list]] of Object.entries(cases)) await t.test(name, child => compareStrings(child, `${head}
export function run(): string { const x = { v: ${list} }; x.v.push('!'); return ${list}.join(); }
`, ['run'], modules, false, ES2023));
  await t.test('state', child => compareStrings(child, `import * as a from './a';
export function run(): string { const l = a.grown; a.grow(); return l.join(); }
`, ['run'], modules, false, ES2023));
});

// TypeScript types the namespace of a computed import path as `any`.
test('changes through a selected import() reach the export', async t => {
  const cases = {
    field: `const x: { v: string[] } = { v: m.list }; x.v.push('!');`,
    result: `const get = (): string[] => m.list; const l = get(); l.push('!');`,
    assignment: `let l: string[] = []; l = m.list; l.push('!');`,
    local: `const l: string[] = m.list; l.push('!');`,
  };
  for (const [name, body] of Object.entries(cases)) await t.test(name, child => {
    const { root, run, write, compile } = workspace(child);
    for (const [path, text] of Object.entries(modules)) write(path, text);
    write('entry.ts', `import { list } from './a.js';
function path(): './a.js' | './b.js' { return list.length === 3 ? './a.js' : './b.js'; }
export async function run(): Promise<string> { const m = await import(path()); ${body} return list.join() + m.list.join() + m.list.length; }
`);
    const compiled = compile();
    assert.equal(compiled.status, 0, compiled.stderr);
    write('main.rs', `#[allow(dead_code, unused_imports)]
mod generated;
trait Show { fn show(self) -> String; }
impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16_lossy(&self) } }
impl<E> Show for Result<Vec<u16>, E> { fn show(self) -> String { self.map_or_else(|_| String::from("<error>"), Show::show) } }
fn main() { println!("{}", generated::run().show()); }
`);
    const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    assert.equal(success(run(executable, [])), 'a,b,c,!a,b,c,!4');
  });
});

test('changes through a namespace value that fail at conversion', t => {
  const { write, compile } = workspace(t);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  for (const [body, expected] of [
    [`pick(true).list.push('!');`, /unsupported call.*list\.push/u],
    [`pick(true).list[0] = '!';`, /an element write whose index may be past the end of the array is unsupported/u],
    [`pick(true).dict['t'] = 4;`, /assignment requires a mutable scalar let binding/u],
    ['const { list } = pick(true); list.join();', /read a selected collection through its namespace to preserve sharing/u],
  ]) {
    write('entry.ts', `${prefix}export function run(): void { ${body} }`);
    const result = compile();
    assert.notEqual(result.status, 0, body);
    assert.match(result.stderr, expected);
  }
});
