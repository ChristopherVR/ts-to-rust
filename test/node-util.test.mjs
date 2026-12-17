// node:util (src/node-util.mjs): promisify of node:zlib and node:fs callback functions, timers
// and the program's own callback functions, format and inspect of primitives, the util.types
// checks, isDeepStrictEqual of primitives and arrays, and the TextEncoder and TextDecoder
// re-exports, each compared with Node.js.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

test('util.format and util.inspect format primitives as Node.js does', async t => {
  await matchesNode(t, `import util, { format, inspect } from 'node:util';
export function formatted(): string {
  const n: number | undefined = Math.random() > 2 ? 1 : undefined;
  const s: string | null = Math.random() > 2 ? 'x' : null;
  return [format('%s:%d %j', 'x', 5, 'q', 'extra'), util.format(1, 'a', true), format('%i|%f|%%|%c', '42.9px', '1.5e3', 'css'),
    format('%s', -0), format('%d', '0x10'), format('no args %s'), format(), format('%o %O', n, s), format(Symbol('k'), 'v'),
    format('%s %s', 'only')].join('|');
}
export function inspected(): string {
  return [inspect("a'b"), util.inspect('say "hi"'), inspect('both \\' and "'), inspect(-0), inspect(1e21), inspect(null),
    inspect(undefined), inspect(true), inspect('line\\nbreak\\u0001'), inspect(Symbol('s'))].join('|');
}
`);
});

test('util.promisify settles as Node.js does for zlib, timers and callback functions of the program', async t => {
  await matchesNode(t, `import { promisify } from 'node:util';
import * as util from 'util';
import { inflate, gunzip, brotliDecompress } from 'node:zlib';
const inflateAsync = promisify(inflate);
const sleep = util.promisify(setTimeout);
function addLater(a: number, b: number, cb: (err: Error | null, sum?: number) => void): void {
  setTimeout(() => { if (a < 0) cb(new Error('negative')); else cb(null, a + b); }, 1);
}
function done(cb: (err: Error | null) => void): void { cb(null); }
const twice = (value: string, cb: (err: Error | null, result: string) => void): void => cb(null, value + value);

export async function zlibPromises(): Promise<string> {
  const data = new Uint8Array([120, 156, 203, 72, 205, 201, 201, 7, 0, 6, 44, 2, 21]);
  const a = (await inflateAsync(data)).toString();
  let b = '';
  try { await promisify(gunzip)(data); } catch (e) { b = e instanceof Error ? e.message : '?'; }
  let c = '';
  try { await promisify(brotliDecompress)(new Uint8Array([1, 2, 3])); } catch (e) { c = e instanceof Error ? e.message : '?'; }
  return [a, b, c].join('|');
}

export async function ownCallbacks(): Promise<string> {
  const sum = await promisify(addLater)(2, 3);
  let neg = '';
  try { await promisify(addLater)(-1, 3); } catch (e) { neg = e instanceof Error ? e.message : '?'; }
  await promisify(done)();
  const doubled = await promisify(twice)('ab');
  return [String(sum), neg, doubled].join('|');
}

export async function timers(): Promise<string> {
  const log: string[] = [];
  const first = sleep(5, 'slow').then(v => { log.push(v); });
  const second = sleep(1, 'fast').then(v => { log.push(v); });
  setTimeout(() => log.push('plain'), 3);
  const immediate = util.promisify(setImmediate)(7).then(v => { log.push('immediate ' + String(v)); });
  Promise.resolve().then(() => log.push('micro'));
  await sleep();
  await first;
  await second;
  await immediate;
  return log.join(',');
}
`);
});

test('util.promisify of node:fs callback functions resolves as node:fs/promises does', async t => {
  await matchesNode(t, `import { promisify } from 'node:util';
import { readFile, writeFile, stat, readdir, mkdtemp, rm, access } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const read = promisify(readFile);
export async function files(): Promise<string> {
  const dir = await promisify(mkdtemp)(join(tmpdir(), 'tsr-util-'));
  const file = join(dir, 'a.txt');
  await promisify(writeFile)(file, 'hello');
  const text = await read(file, 'utf8');
  const bytes = await read(file);
  const info = await promisify(stat)(file);
  const names = await promisify(readdir)(dir);
  let missing = '';
  try { await promisify(access)(join(dir, 'missing')); } catch (e) { missing = e instanceof Error ? e.message.replace(dir, '<dir>') : '?'; }
  await promisify(rm)(dir, { recursive: true, force: true });
  return [text, String(bytes.length), String(info.size), names.join(','), missing].join('|');
}
`);
});

test('util.types checks and isDeepStrictEqual answer as Node.js does', async t => {
  await matchesNode(t, `import { types, isDeepStrictEqual, TextEncoder as TE, TextDecoder } from 'node:util';
import util from 'node:util';
class MyErr extends Error {}
class Plain { x = 1; }
class Table extends Map<string, number> {}
async function af(): Promise<void> {}
function* gf(): Generator<number> { yield 1; }
let calls = 0;
function make(): Date { calls++; return new Date(0); }
export function checks(): string {
  const d = new Date(0);
  const e = new MyErr('x');
  const u = new Uint8Array(1);
  const p = new Plain();
  const dom = new DOMException('d');
  const err: Error | undefined = Math.random() > 2 ? undefined : new TypeError('t');
  return [types.isDate(d), types.isDate(make()), types.isDate(p), types.isMap(new Table()), types.isNativeError(e),
    types.isNativeError('x'), types.isNativeError(dom), types.isUint8Array(u), types.isUint8Array(Buffer.alloc(1)),
    types.isTypedArray(u), types.isTypedArray([1]), types.isMap(new Map<string, number>()), types.isSet(new Map<string, number>()),
    types.isPromise(Promise.resolve(1)), types.isRegExp(/a/), util.types.isArrayBuffer(new ArrayBuffer(1)),
    types.isAsyncFunction(af), types.isGeneratorFunction(gf), types.isAsyncFunction(make), types.isAsyncFunction(async () => 1),
    types.isDate(5), types.isNativeError(err)].join(',') + ' calls ' + String(calls);
}
export function deepEqual(): string {
  return [isDeepStrictEqual(1, 1), isDeepStrictEqual(NaN, NaN), isDeepStrictEqual(0, -0), isDeepStrictEqual('a', 'a'),
    isDeepStrictEqual(true, false), isDeepStrictEqual(1n, 1n), isDeepStrictEqual([1, 2], [1, 2]), isDeepStrictEqual([NaN], [NaN]),
    isDeepStrictEqual([0], [-0]), isDeepStrictEqual([[1], [2]], [[1], [3]]), isDeepStrictEqual(['a'], ['a', 'b']),
    util.isDeepStrictEqual([['x']], [['x']])].join(',');
}
export function encoders(): string {
  const bytes = new TE().encode('h\\u00e9');
  return String(bytes.length) + ' ' + new TextDecoder().decode(bytes);
}
`);
});

test('node:util forms compiled code cannot reproduce fail at conversion', async t => {
  await rejects(t, [
    ['deprecate', "import { deprecate } from 'node:util';\nexport const f = deprecate(() => 1, 'old');", /util\.deprecate is unsupported/u],
    ['inherits', "import util from 'node:util';\nfunction A() {}\nfunction B() {}\nutil.inherits(A, B);", /util\.inherits is unsupported/u],
    ['inspect options', "import { inspect } from 'node:util';\nexport function f(): string { return inspect('x', { depth: 0 } as never); }",
      /inspect takes a single primitive/u],
    ['inspecting an object', "import { inspect } from 'node:util';\nexport function f(): string { return inspect({ a: 1 }); }",
      /util\.inspect output supports strings/u],
    ['promisify as a value', "import { promisify } from 'node:util';\nimport { inflate } from 'node:zlib';\nexport const f = promisify(inflate);",
      /called at once .* or bound alone to a const/u],
    ['promisify of a method', "import { promisify } from 'node:util';\nconst o = { m(cb: (e: Error | null) => void): void { cb(null); } };\nexport async function f(): Promise<void> { await promisify(o.m)(); }",
      /util\.promisify takes/u],
    ['the module as a value', "import * as util from 'node:util';\nexport const u = util;", /not a value/u],
    ['an unsupported member', "import { parseArgs } from 'node:util';\nexport const p = parseArgs;", /./u],
    ['deep equality of records', "import { isDeepStrictEqual } from 'node:util';\nexport function f(): boolean { return isDeepStrictEqual({ a: 1 }, { a: 1 }); }",
      /isDeepStrictEqual compares/u],
  ]);
});
