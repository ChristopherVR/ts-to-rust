import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { dependencies, runRust, workspace } from './support/host.mjs';

// `record[key]` with a key typed as a union of the record's field names reads the field the key
// names (`INDEX[key]` of an `as const` table).
test('record reads by a key of its field names match JavaScript', async t => {
  await compareStrings(t, readFileSync(new URL('./fixtures/record-key-reads.ts', import.meta.url), 'utf8'), ['keyed']);
});

// `s as keyof T` and `Object.keys(o) as (keyof T)[]` may give a key the type does not have, whose
// member the compiled object lacks.
test('a key the program claims stops the program where it is none of its type', t => {
  const space = workspace(t);
  space.write('entry.ts', `
interface R { a: number; b: number; n?: string }
class Store {
  data: { x: Map<string, number>; y: Set<string> } = { x: new Map([['k', 1]]), y: new Set() };
  has<K extends keyof Store['data']>(k: K, id: string): boolean { return this.data[k].has(id); }
}
interface S { a: number; b: number }
function plain(s: S, k: 'a' | 'b'): number { return s[k]; }
function read(r: R, k: 'a' | 'b'): number { return r[k]; }
function one(r: R, k: 'n'): string { return r[k] ?? '-'; }
function write(r: R, k: 'a' | 'b'): void { r[k] = 7; }
export function claimed(): string { const r: R = { a: 1, b: 2 }; write(r, String('b') as 'b'); return read(r, String('a') as 'a') + one(r, String('n') as 'n') + r.b + new Store().has(String('x') as 'x', 'k'); }
export function extra(): string { const all = { a: 1, b: 2, c: 5 }; const r: S = all; let out = ''; for (const k of Object.keys(r) as ('a' | 'b')[]) out += k + plain(r, k); return out; }
export function other(): string { return one({ a: 1, b: 2 }, String('a') as 'n'); }
export function written(): string { const r: R = { a: 1, b: 2 }; write(r, String('c') as 'a'); return JSON.stringify(r); }
export function member(): string { return String(new Store().has(String('z') as 'y', 'k')); }
`);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = name => runRust(space.read('generated.rs'), dependencies(space), [name]);
  const claimed = run('claimed');
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.match(claimed.stdout, /1-7true/u);
  for (const name of ['extra', 'other', 'written', 'member']) {
    const stopped = run(name);
    assert.notEqual(stopped.status, 0, `${name}: ${stopped.stdout}`);
    assert.match(stopped.stderr, /a key outside those its type names is unsupported/u);
  }
});

test('record reads by the key a call returns match JavaScript', async t => {
  await compareStrings(t, `
interface R { readonly a: number; readonly b: number }
let calls = 0;
function k(): "a" | "b" { calls++; return calls % 2 ? "a" : "b"; }
function f(r: R): number { return r[k()]; }
export function a(): string { const r: R = { a: 4, b: 7 }; return [f(r), f(r), f(r) + 1, calls].join(); }`, ['a']);
});

const WRITTEN_KEYS = `
interface Style { bold?: boolean; size?: number; face?: string; id: number }
const KEYS = ['size', 'bold', 'face'] as const;
function inherit(own: Style, root: Style): Style {
  const out = { ...own };
  for (const key of KEYS) { delete out[key]; const value = root[key]; if (value !== undefined) Object.assign(out, { [key]: value }); }
  return out;
}
function seen(s: Style): string[] { const out: string[] = []; KEYS.forEach(key => { if (s[key] !== undefined) out.push(key + String(s[key])); }); return out; }
export function f(): string { return JSON.stringify(inherit({ id: 1, bold: true }, { id: 2, size: 3 })) + seen({ id: 1, face: 'q', size: 2 }).join(); }
export function g(key: string): string { return String((JSON.parse('{"a":"b"}') as Record<string, string>)[key as 'a']); }
`;

test('a key from a list the program writes needs no test, whatever is claimed elsewhere', async t => {
  await compareStrings(t, WRITTEN_KEYS, ['f']);
  const space = workspace(t);
  space.write('entry.ts', WRITTEN_KEYS);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  assert.doesNotMatch(space.read('generated.rs'), /a key outside those its type names/u);
});

test('a list of keys that an assertion made changeable is not taken at its word', t => {
  const space = workspace(t);
  space.write('entry.ts', `
interface Style { bold?: boolean; size?: number; id: number }
const KEYS = ['size', 'bold'] as const;
export function f(): string { (KEYS as unknown as string[]).push('id'); const s: Style = { id: 7, size: 1 }; let out = ''; for (const key of KEYS) out += key + String(s[key]); return out; }
`);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const stopped = runRust(space.read('generated.rs'), dependencies(space), ['f']);
  assert.notEqual(stopped.status, 0, stopped.stdout);
  assert.match(stopped.stderr, /a key outside those its type names is unsupported/u);
});
