// Variables of a script that only its top-level code uses are locals of a block (src/script-locals.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencies, runRustMain, success, workspace } from './support/host.mjs';

const main = rust => `#![deny(warnings)]\nmod generated;\nfn main() { ${/^pub fn init\(\) -> /mu.test(rust) ? 'generated::init().unwrap()' : 'generated::init()'}; }\n`;
// What a script prints in Rust, which must be what it prints in Node.js, and its Rust.
function script(t, source) {
  const space = workspace(t);
  space.write('entry.ts', source);
  const node = success(space.run(process.execPath, ['--experimental-transform-types', '--no-warnings', 'entry.ts']));
  success(space.compile());
  const rust = space.read('generated.rs');
  assert.equal(success(runRustMain(rust, dependencies(space), main(rust), space.root)).replace(/\r\n/gu, '\n'), node.replace(/\r\n/gu, '\n'));
  return rust;
}
const statics = rust => [...rust.matchAll(/^(?:pub )?static ([A-Z_0-9]+):/gmu)].map(match => match[1]);

test('variables only top-level code uses are locals', t => {
  const rust = script(t, `
import { sep } from 'node:path';
const names = ['b', 'a', 'c'];
function show(name: string): string { return PREFIX + name; }
const PREFIX = '> ';
const byLength = (a: string, b: string): number => a.length - b.length;
let count = 0;
interface Row { name: string; n: number }
const rows: Row[] = [];
for (const name of [...names].sort()) rows.push({ name: show(name), n: count++ });
enum Level { Low, High }
if (rows.length > 2) { rows.reverse(); count = Level.High; }
console.log(rows.map(row => row.name + row.n).join(), count, ['ccc', 'a'].sort(byLength).join(), sep.length);
export {};
`);
  assert.deepEqual(statics(rust).filter(name => !['FAILED', 'LOADED'].includes(name)), []);
  assert.match(rust, /let mut count: (?:f64|i32)/u);
});

test('a variable a function, a class or an export uses stays at module level', t => {
  const rust = script(t, `
let total = 0;
const log: string[] = [];
const own = [1, 2];
function add(n: number): void { total += n; log.push('add' + n); }
for (const n of own) add(n);
let last = total;
class Counter { static made = 0; readonly id = ++Counter.made; seen(): number { return total; } }
last += new Counter().seen();
console.log(total, last, log.join());
export const shown = last * 2;
export function again(): string { return log.join() + shown; }
console.log(shown);
`);
  for (const name of ['TOTAL', 'LOG', 'LAST']) assert.ok(statics(rust).includes(name), name);
  assert.ok(!statics(rust).includes('OWN'));
});

test('order, closures, labels and waiting are as written', t => {
  script(t, `
const steps: string[] = [];
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
let n = 1;
const bump = (): number => { n *= 2; return n; };
steps.push('a' + bump());
setTimeout(() => console.log('timer', n, steps.join()), 3);
await sleep(1);
outer: for (let i = 0; i < 3; i++) { for (const c of 'xy') { if (c === 'y') continue outer; steps.push(c + i); } }
const { x, z = 9 }: { x: number; z?: number } = { x: 5 };
const [first = 9, ...rest] = [6, 7, 8];
try { if (x > 4) throw new Error('big'); } catch (error) { steps.push((error as Error).message); }
console.log(steps.join(), first, rest.length, z, bump());
export {};
`);
});

test('the types TypeScript works out from later code are written into the declarations', t => {
  script(t, `
const out = [];
for (let i = 0; i < 3; i++) out.push('n' + i);
let best;
for (const text of ['a', 'ccc', 'bb']) if (!best || text.length > best.length) best = text;
let match;
const words = /(\\w)(\\d)/g;
while ((match = words.exec('a1 b2')) !== null) console.log(match[1], match[2], match.index);
const grid = [];
for (let y = 0; y < 2; y++) { const row = []; for (let x = 0; x < 3; x++) row.push(x * y); grid.push(row); }
const pairs = [];
pairs.push({ w: 'q', n: 1 }); pairs.unshift({ w: 'p', n: 2 }); pairs.sort((a, b) => a.n - b.n);
let last = null;
for (const v of [3, 9, 4]) if (last === null || v > last) last = v;
console.log(out.join(), best, grid.map(row => row.join(' ')).join('/'), pairs.map(p => p.w).join(), last);
function tail(list: number[]): string { const kept = []; for (const n of list) if (n > 1) kept.push(n); let text; if (kept.length) text = kept.join('+'); else text = 'none'; return text; }
console.log(tail([1, 2, 3]), tail([]));
`);
});
