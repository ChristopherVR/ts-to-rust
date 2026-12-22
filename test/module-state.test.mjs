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

test('module arrays preserve mutation order, removed elements and returned lengths', async t => {
  await compareStrings(t, `
const names: string[] = [];
function nest(): string { names.push('inner'); return 'outer'; }
function fail(): string { names.unshift('before'); throw new Error('stop'); }
export function queue(): string {
  const empty = names.pop() ?? 'empty';
  const length = names.push('one', nest(), 'two');
  const first = names.shift() ?? '-';
  const front = names.unshift('a', 'b');
  const removed = names.splice(-3, 2, 'x', 'y', 'z');
  const last = names.pop() ?? '-';
  names.fill('v', -2, undefined);
  names.copyWithin(1, 0, 3);
  try { names.push('skipped', fail()); } catch {}
  const tail = names.splice(2);
  const size = names.push();
  names.shift();
  names.pop();
  return [empty, String(length), first, String(front), removed.join(), last, tail.join(),
    String(size), names.join()].join('/');
}
`, ['queue', 'queue']);
});

test('module arrays support indexed assignments, append and numeric updates in evaluation order', async t => {
  await compareStrings(t, `
const xs: number[] = [];
const words = ['old'];
const flags: boolean[] = [];
let calls = 0;
function index(): number { calls++; return 0; }
function change(): number { xs[0] = 100; return 3; }
export function run(): string {
  xs.push(1);
  xs[0] = 2;
  const a = (xs[index()]! += change());
  const b = xs[index()]!++;
  const c = --xs[index()]!;
  xs[index()]! **= 2;
  const appended = (xs[xs.length] = xs[0]! + 1);
  const missing = xs[xs.length]!++;
  const label = (words[0] = 'new');
  words[1] = label + '!';
  const flag = (flags[0] = true);
  return [xs.join(','), words.join(','), String(flags[0]), label, String(flag),
    [a, b, c, appended, missing, calls].join(',')].join('/');
}
`, ['run', 'run']);
});

test('module array spreads capture arguments before the outer push or unshift', async t => {
  await compareStrings(t, `
const values = [1, 2];
function more(): number[] { values.push(3); return [4, 5]; }
export function run(): string {
  const a = values.push(...values, ...more(), 6);
  const b = values.unshift(0, ...values.slice(0, 2), ...more());
  values.push(...[7, 8]);
  values.unshift(...[]);
  const removed = values.splice(2, 3, ...values, ...more());
  return a + '/' + b + '/' + values.join(',') + '/' + removed.join(',');
}
`, ['run']);
});

test('module array sorting snapshots elements and writes them back after comparator effects', async t => {
  await compareStrings(t, `
const values = [4, 20, 1];
let added = false;
export function order(): string {
  values.sort();
  const lexical = values.join();
  values.reverse();
  const reversed = values.join();
  values.sort((a, b) => {
    if (!added) { added = true; values.push(8); }
    return a - b;
  });
  const numeric = values.join();
  try {
    values.sort((a, b) => {
      values.push(99);
      if (a !== b) throw new Error('stop');
      return 0;
    });
  } catch {}
  return [lexical, reversed, numeric, values.join()].join('/');
}
`, ['order']);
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

test('module typed element updates capture the index once and yield the unconverted number', async t => {
  await compareStrings(t, `
const bytes = new Uint8Array(2);
const floats = new Float32Array(1);
let calls = 0;
function index(): number { calls++; return 0; }
function change(): number { bytes[0] = 100; return 3; }
function fail(): number { bytes[0] = 8; throw new Error('stop'); }
export function run(): string {
  const assigned = (bytes[index()] = 511);
  const a = (bytes[index()]! += change());
  const b = bytes[index()]!++;
  const c = --bytes[index()]!;
  bytes[index()]! **= 3;
  bytes[index()]!++;
  const d = (bytes[index()]! >>= 1);
  const e = (bytes[7]! += 5);
  const f = (bytes[7] = -1);
  const g = (floats[0]! += 0.1);
  const seen = bytes[0];
  try { bytes[index()]! *= fail(); } catch { calls++; }
  return [assigned, a, b, c, d, e, f, g, floats[0]!, seen!, bytes[0]!, calls].join('/');
}
`, ['run']);
});

test('module assignments and prefix and postfix updates return their values in order', async t => {
  await compareStrings(t, `
let count = 0;
let label = 'start';
let active = false;
function change(): number { count = 40; return 3; }
function fail(): number { count = 70; throw new Error('stop'); }
function next(): number { return ++count; }
export function updates(): string {
  const out = [count++, next(), --count, count--, count = 10, count += change(), count <<= 1];
  count **= 2;
  out.push(count **= 0.5);
  const previous = (label += count++);
  const assigned = (label = 'end');
  const toggled = (active = !active);
  try { out.push(count += fail()); } catch { out.push(count); }
  count = -0;
  const negative = 1 / count++;
  return [out.join(','), previous, assigned, label, String(toggled), String(active),
    String(negative), String(count)].join('|');
}
`, ['updates', 'updates']);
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

test('fill changes the module typed array seen by other functions', async t => {
  await compareStrings(t, `
const T = new Uint32Array(2);
function set(): void { T[0] = 1; }
function read(): number { return T[0]!; }
export function run(): string {
  set();
  const first = read();
  T.fill(3);
  return first + '/' + read() + '/' + T[1];
}
`, ['run']);
});

test('mutable module state fails closed where sharing or timing would differ', async t => {
  await rejects(t, [
    ['an exported let is a live binding', 'export let x = 1;\nexport function f(): number { x++; return x; }',
      /exporting mutable module state/u],
    ['copying a shared typed array', 'const T = new Uint32Array(4);\nfunction g(): void { T[0] = 1; }\n'
      + 'export function f(): number { g(); const c = T; return c[0]!; }', /can only be read by element or length/u],
    ['escaping an array updated through a non-null assertion', 'const T = new Uint8Array(1);\n'
      + 'export function f(): Uint8Array { T[0]!++; return T; }', /can only be read by element or length/u],
    ['an array write that might create holes in a caught block', 'const xs = [1];\n'
      + 'export function f(i: number): void { try { xs[i] = 2; } catch {} }', /array element write inside a try|an element write whose index may be past the end|needs an element write whose index is an integer from 0/u],
    ['reassigning a typed array', 'let T = new Uint32Array(2);\nexport function f(): number { T = new Uint32Array(1); return T.length; }',
      /a typed array constant cannot be reassigned/u],
  ]);
});

test('a function of another module that only a parameter default calls is kept', async t => {
  await compareStrings(t, `import { f } from './m';
export function run(): string { return f(); }`, ['run'], {
    'm.ts': `function next(): number { count++; return count; }
function h(a: number = next()): number { return a; }
let count: number = 0;
export function f(): string { return [h(), h(10), h()].join(); }`,
  });
});

test('lazily assigned module state returned after its test', async t => {
  await compareStrings(t, `import { f } from './m';
export function run(): string { return f() + f(); }`, ['run'], {
    'm.ts': `class Service { n = 0; hit() { return ++this.n; } }
type Config = { n: number };
let service: Service | undefined;
let config: Config | null = null;
let names: string[] | undefined;
function getService(): Service { if (!service) service = new Service(); return service; }
function getConfig(): Config { if (config === null) config = { n: 1 }; return config; }
function getNames(): string[] { if (!names) { names = ['a']; } return names; }
export function f(): string {
  getService().hit();
  getConfig().n++;
  getNames().push('b');
  return [getService().hit(), getConfig().n, getNames().join()].join(' ');
}`,
  });
});

test('lazily assigned module state in an entry module function that is not exported', async t => {
  await compareStrings(t, `let names: string[] | undefined;
function getNames(): string[] { if (!names) { names = ['a']; } return names; }
export function run(): string { getNames().push('b'); return getNames().join(); }`, ['run']);
});
