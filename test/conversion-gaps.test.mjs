// Valid TypeScript that once gave Rust Clippy rejects, or failed at conversion with an internal or
// unclear error: compared with Node, or rejected with a message that says why.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects, workspace } from './support/compare.mjs';

const UNCHECKED_OFF = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
  moduleResolution: 'Bundler' }, include: ['*.ts'] });

test('comparisons with true and false, dead initializers and empty parameter defaults pass Clippy', async t => {
  await compareStrings(t, `
function flag(n: number): boolean { return n > 2; }
let calls = 0;
function counted(n: number): number { calls++; return n; }
class Cell { constructor(public peers: Cell[] = [], public name: string = '', public n: number = 0, public ok: boolean = false) {} }
function count(xs: number[] = [], label: string = '', on = false, n = 0): string { return \`\${label}\${xs.length}\${on}\${n}\`; }
export function boolCompare(): string {
  const x = flag(3);
  const y = flag(1);
  let out = '';
  if (x === false) out += 'a';
  if (x === true) out += 'b';
  if (y !== true) out += 'c';
  if (false === y) out += 'd';
  if (y !== false) out += 'e';
  if (flag(counted(5)) === true) out += 'f';
  return out + calls;
}
export function deadInit(): string {
  let x = 0; const p = 4; x = p;
  let s = 'start'; const q = 'next'; calls = 0; s = q;
  let n = counted(1); const r = 6; n = r;
  return \`\${x}\${s}\${n}\${calls}\`;
}
export function emptyDefaults(): string {
  const c = new Cell();
  const d = new Cell([c], 'd', 3, true);
  return \`\${c.peers.length}\${d.peers.length}\${c.name}|\${d.name}\${c.n}\${d.n}\${c.ok}\${d.ok}|\${count()}|\${count([1], 'x', true, 2)}\`;
}`, ['boolCompare', 'deadInit', 'emptyDefaults']);
});

test('values TypeScript narrows, function values found in arrays and joined arrays of arrays convert', async t => {
  await compareAwaited(t, `
const fns = [(n: number) => n + 1, (n: number) => n * 10];
async function row(n: number): Promise<number[]> { return [n, n + 1]; }
function size(b: Uint8Array | undefined): number { return b ? b.length : -1; }
function outer(b: Uint8Array): string { const s: Uint8Array | undefined = b; return \`\${size(b)}\${size(undefined)}\${s?.length}\`; }
export function narrowedUndefined(): string {
  const o: number | undefined = undefined;
  const xs = [o];
  return \`\${xs.length}:\${String(xs[0])}\`;
}
export function findFunction(): string {
  const f = fns.find((g) => g(1) > 5);
  const h = fns.find((g) => g(1) < 5);
  const none = fns.find((g) => g(1) > 50);
  return \`\${f ? f(3) : 'none'}\${h?.(4)}\${none ? 'x' : 'none'}\`;
}
export function nestedJoin(): string {
  const xs: number[][] = [[1, 2], [], [3]];
  const deep: string[][][] = [[['a', 'b'], ['c']], [['d']]];
  const flags: boolean[][] = [[true], [false, true]];
  return \`\${xs.join()}|\${xs.join(' - ')}|\${deep.join(';')}|\${flags.join('')}\`;
}
export async function joinAll(): Promise<string> {
  const rows = [row(1), row(3)];
  return (await Promise.all(rows)).join();
}
export function borrowedBytes(): string { return outer(new Uint8Array([1, 2, 3])); }
export function tupleText(): string {
  const t: [number, string] = [1, 'a'];
  const ts: [number, string][] = [t, [2, 'b']];
  const first = ts.find((p) => p[0] > 1);
  const none = ts.find((p) => p[0] > 9);
  return \`\${String(t)}|\${first?.join()}|\${none?.join()}|\${t.join(' / ')}|\${t}|\${t.toString()}|\${String(none)}\`;
}
export function tupleParts(): string {
  const t: [boolean, number | undefined, string | null, number[]] = [true, undefined, null, [1, 2]];
  const u: [number, boolean] = [-0, false];
  return \`\${t.join(';')}|\${String(t)}|\${u}\`;
}`, ['narrowedUndefined', 'findFunction', 'nestedJoin', 'joinAll', 'borrowedBytes', 'tupleText', 'tupleParts']);
});

test('method calls of a caught value that is not narrowed, optional ones included', async t => {
  await compareStrings(t, `
class Bag { items: number[] = [1, 2]; list(): number[] { return this.items; } method(): string { return 'm'; } }
function f(n: number): void { if (n === 0) throw new Bag(); if (n === 1) throw null; throw new Error('boom'); }
function attempt(n: number): string {
  try { f(n); return 'no'; } catch (e: any) {
    let out = '';
    try { out += \`\${e?.method()}\`; } catch (inner) { out += \`\${inner instanceof TypeError}:\${(inner as Error).message}\`; }
    try { out += \`|\${e.list().length}\`; } catch (inner) { out += \`|\${inner instanceof TypeError}\`; }
    return out;
  }
}
export function caughtCalls(): string {
  return \`\${attempt(0)};\${attempt(1)};\${attempt(2)}\`;
}`, ['caughtCalls']);
});

test('destructuring assignments from arrays that may be shorter', async t => {
  // With noUncheckedIndexedAccess off, TypeScript types each element as there.
  await compareStrings(t, `
export function maybeMissing(): string {
  const v: number[] = [4, 5];
  const t: [number, string] = [1, 'x'];
  let a = 0, s = '', c = 0, u: number | undefined = 0, w: number | undefined = 0;
  [a, s] = t;
  [c = 7] = v;
  [u, , w] = v;
  return \`\${a}\${s}\${c}\${u}\${w}\`;
}`, ['maybeMissing'], { 'tsconfig.json': UNCHECKED_OFF });
  await compareStrings(t, `
export function maybeMissing(): string {
  const v: number[] = [4, 5];
  let u: number | undefined = 0, w: number | undefined = 0;
  [u, w] = v;
  return \`\${u}\${w}\`;
}`, ['maybeMissing']);
});

test('a target that cannot hold undefined from an array that may be shorter is rejected', t => {
  const { write, compile } = workspace(t);
  write('tsconfig.json', UNCHECKED_OFF);
  write('entry.ts', `
export function d(): string {
  const v: number[] = [4];
  let a = 0, b = 0;
  [a, b] = v;
  return \`\${a}\${b}\`;
}`);
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /the array may have no element 0, which JavaScript then assigns as undefined, but this target's type number excludes undefined/);
});

test('a module record can be thrown', async t => {
  await compareStrings(t, `
const data = { code: 7, msg: 'bad' };
const listed = { codes: [7], msg: 'bad' };
function fail(): void { throw data; }
function failCopy(): void { throw { ...listed }; }
export function run(): string { try { fail(); return 'no'; } catch (e) { return JSON.stringify(e); } }
export function copied(): string { try { failCopy(); return 'no'; } catch (e) { return JSON.stringify(e); } }
`, ['run', 'copied']);
  // The same object each time, where the program can tell.
  await compareStrings(t, `
const data = { code: 7, msg: 'bad' };
function fail(): void { throw data; }
export function kept(): string {
  let first: unknown, second: unknown;
  try { fail(); } catch (e) { first = e; }
  try { fail(); } catch (e) { second = e; }
  return String(first === second);
}`, ['kept']);
});

test('a thrown module record is the module object', async t => {
  await compareStrings(t, `
const data = { code: 7, msg: 'bad' };
function fail(): void { throw data; }
export function run(): string { try { fail(); return 'no'; } catch (e) { return JSON.stringify(e); } }`, ['run']);
  await compareStrings(t, `
const data = { codes: [7], msg: 'bad' };
function fail(): void { throw { ...data }; }
export function run(): string { try { fail(); return 'no'; } catch (e) { return JSON.stringify(e); } }`, ['run']);
  await compareStrings(t, `
const data = { codes: [7], msg: 'bad' };
function fail(copy: boolean): void { if (copy) throw { ...data }; throw data; }
function get(copy: boolean): unknown {
  try { fail(copy); return null; } catch (e) {
    (e as { codes: number[] }).codes.push(8);
    (e as { msg: string }).msg += '!';
    return e;
  }
}
export function run(): string {
  const x = get(true); const y = get(false);
  return JSON.stringify([x, y, data]) + (x === data) + (y === data) + data.codes.length + data.msg.length;
}`, ['run']);
});

test('a copy of a module record can be thrown', async t => {
  await compareStrings(t, `
const data = { code: 7, msg: 'bad' };
function fail(): void { throw { ...data }; }
export function run(): string { try { fail(); return 'no'; } catch (e) { return \`\${JSON.stringify(e)}\${data.code}\`; } }`, ['run']);
});
