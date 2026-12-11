import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStrings, rejects, success, workspace } from './support/compare.mjs';

// Module-level `let` bindings and typed array constants that functions write are one shared
// global in JavaScript: they lower to static cells, locked only while one value is read or written.
// Module-level collections that functions change in place are module state too.
const COLLECTIONS = `
const events: string[] = [];
const cache = new Map<string, number>();
const seen = new Set<number>();
const dict: Record<string, number> = { start: 0 };
const PRESET = new Map<number, string>([[1, 'one']]);

function log(e: string): void { events.push(e); }
function compute(k: string): number {
  log('compute ' + k);
  if (k.length > 3) cached(k.slice(1));
  return k.length * 2;
}
function cached(k: string): number {
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  // compute may itself fill the cache: its result is stored after it returns, as in JavaScript.
  cache.set(k, compute(k));
  return cache.get(k)!;
}
function count(xs: readonly string[]): number { return xs.length; }

export function collections(): string {
  log('a');
  log('b');
  const n = cached('wxyz') + cached('xyz') + cached('wxyz');
  seen.add(3); seen.add(3); seen.add(4);
  dict['q'] = 1;
  dict.r = 2;
  delete dict['q'];
  dict['q'] = 3;
  const removed = cache.delete('xyz');
  const again = cache.delete('xyz');
  const copy = [...events];
  for (const e of events.slice()) log(e + '!');
  for (const k of [...cache.keys()]) log(k + '=' + String(cache.get(k)));
  PRESET.set(2, 'two');
  const parts = [events.join(' '), String(n), String(cache.size), String(events.length), String(seen.size), Object.keys(dict).join(),
    String(removed), String(again), String(copy.length), String(seen.has(4)), events[1] ?? '-', String(events.includes('a')),
    String(count(events)), String(events.indexOf('b')), [...PRESET.values()].join(), String(cache.has('wxyz'))];
  seen.clear();
  return parts.join(' | ') + ' ' + seen.size;
}
`;

test('module-level collections changed by functions are shared state', async t => {
  await compareStrings(t, COLLECTIONS, ['collections']);
});

const STATE = `
let count = 0;
let label = 'n';
let last: number | undefined;
const SCRATCH = new Uint32Array(4);
const FILLED = new Int32Array(3);
for (let i = 0; i < FILLED.length; i++) FILLED[i] = -i - 1;

function bump(by: number): number {
  count += by;
  return count;
}

function record(): void {
  last = count;
}

export function counter(): string {
  count++;
  bump(2);
  record();
  label += String(count);
  count <<= 1;
  return count + ' ' + label + ' ' + String(last);
}

export function again(): string {
  return counter();
}

export function scratch(): string {
  for (let i = 0; i < 6; i++) SCRATCH[i] = i * 0x80000000 + bump(1);
  FILLED[0] = 2 ** 31 + 5;
  return SCRATCH[0] + ',' + SCRATCH[3] + ',' + (SCRATCH[5] ?? -1) + ',' + SCRATCH.length + ',' + FILLED[0] + ',' + FILLED[2];
}

function reset(): number {
  count = 100;
  SCRATCH[1] = 7;
  return 5;
}

// The old value is read before the call that changes it runs, as in JavaScript.
export function reentrant(): string {
  count = count + reset();
  SCRATCH[1] = SCRATCH[1]! + reset();
  SCRATCH[reset()] = SCRATCH[1]! + 1;
  return count + ' ' + SCRATCH[1] + ' ' + SCRATCH[2];
}
`;

test('module-level state is one shared global, as in JavaScript', async t => {
  await compareStrings(t, STATE, ['counter', 'again', 'scratch', 'reentrant', 'counter']);
});

// The upstream SHA-1, SHA-256 and SHA-512 modules: each compression function fills a
// module-level scratch buffer (`const W = new Uint32Array(80)`).
test('SHA digests with module-level scratch buffers match node:crypto', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-sha-');
  for (const name of ['sha1', 'sha256', 'sha512']) {
    write(name + '.ts', readFileSync(new URL(`./fixtures/sha/${name}.ts`, import.meta.url), 'utf8'));
  }
  write('entry.ts', "export { sha1 } from './sha1';\nexport { sha256 } from './sha256';\nexport { sha384, sha512 } from './sha512';\n");
  success(compile());
  const algorithms = ['sha1', 'sha256', 'sha384', 'sha512'];
  write('main.rs', [
    'mod generated;',
    'fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }',
    'fn main() {',
    '    let mut n = 0usize;',
    '    while n < 300 {',
    '        let input: Vec<u8> = (0..n).map(|i| ((i * 31 + n) & 255) as u8).collect();',
    ...algorithms.map(name => `        println!("{}", hex(&generated::${name}(&input).unwrap()));`),
    '        n += 7;',
    '    }',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'native.exe' : 'native');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', '-O', 'main.rs', '-o', executable]));
  const expected = [];
  for (let n = 0; n < 300; n += 7) {
    const input = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    for (const name of algorithms) expected.push(createHash(name).update(input).digest('hex'));
  }
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected);
});

test('mutable module state fails closed where sharing or timing would differ', async t => {
  await rejects(t, [
    ['an exported let is a live binding', 'export let x = 1;\nexport function f(): number { x++; return x; }',
      /exporting mutable module state/u],
    ['arrays in module state', 'let xs: number[] = [];\nexport function f(): number { xs = [1]; return 1; }',
      /unsupported module state type/u],
    ['a cached Set', 'let s: Set<string> | undefined;\nexport function f(): boolean { s = new Set(); return true; }',
      /unsupported module state type/u],
    ['copying a shared typed array', 'const T = new Uint32Array(4);\nfunction g(): void { T[0] = 1; }\n'
      + 'export function f(): number { g(); const c = T; return c[0]!; }', /can only be read by element or length/u],
    ['an initializer reaching state', 'let n = 0;\nfunction next(): number { n += 1; return n; }\n'
      + 'const A = [next()];\nexport function f(): number { return A[0]! + n; }', /module initializer that uses mutable module state/u],
    ['in-place methods', 'const T = new Uint32Array(2);\nfunction g(): void { T[0] = 1; }\n'
      + 'export function f(): number { g(); T.fill(3); return T[0]!; }', /changing module state in place with fill/u],
    ['iterating a collection a call changes', 'const events: string[] = [];\nfunction log(e: string): void { events.push(e); }\n'
      + 'export function f(): number { log("a"); for (const e of events) log(e); return events.length; }', /surrounding statement may change/u],
    ['returning a module collection', 'const events: string[] = [];\nfunction log(e: string): void { events.push(e); }\n'
      + 'export function f(): string[] { log("a"); return events; }', /would share it in JavaScript/u],
    ['sorting a module collection', 'const events: string[] = [];\nfunction log(e: string): void { events.push(e); }\n'
      + 'export function f(): number { log("a"); events.sort(); return events.length; }', /changing module state in place with sort/u],
    ['aliasing a module collection', 'const events: string[] = [];\nfunction log(e: string): void { events.push(e); }\n'
      + 'export function f(): number { log("a"); const alias = events; log("b"); return alias.length; }', /aliasing is unsupported/u],
    ['an element write into a module array', 'const xs: number[] = [];\nfunction g(): void { xs.push(1); xs[0] = 2; }\n'
      + 'export function f(): number { g(); return xs.length; }', /element writes of module state need a typed array/u],
    ['iterating a module collection across await', 'const events: string[] = [];\nfunction log(e: string): void { events.push(e); }\n'
      + 'export async function f(): Promise<number> { log("a"); let n = 0; for (const e of events) { n += e.length; await 0; } return n; }', /surrounding statement awaits/u],
    ['reassigning a typed array', 'let T = new Uint32Array(2);\nexport function f(): number { T = new Uint32Array(1); return T.length; }',
      /a typed array constant cannot be reassigned/u],
  ]);
});
