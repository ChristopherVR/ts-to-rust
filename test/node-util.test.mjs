// node:util (src/node-util.mjs): promisify of node:zlib and node:fs callback functions, timers
// and the program's own callback functions, format and inspect of primitives and objects (with
// inspect's options), the util.types checks, isDeepStrictEqual of primitives, arrays, records,
// class instances, maps, sets, dates and typed arrays, the TextEncoder and TextDecoder
// re-exports, deprecate's warnings on stderr, callbackify, inherits of classes and inspect of
// unions holding objects, each compared with Node.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, matchesNode, matchesNodeIn, runRust, success, workspace } from './support/host.mjs';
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

test('util.promisify of the node:zlib Zstandard functions settles as Node.js does', async t => {
  await matchesNode(t, `import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress, constants } from 'node:zlib';
const compress = promisify(zstdCompress);
export async function roundTrip(): Promise<string> {
  const log: string[] = [];
  const text = 'hello hello hello zstd world';
  const a = await compress(text);
  const b = await promisify(zstdCompress)(text, { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: true } });
  log.push(a.toString('hex'), b.toString('hex'), (await promisify(zstdDecompress)(b)).toString());
  try {
    await promisify(zstdDecompress)(Buffer.from('not zstd'));
  } catch (e) {
    log.push((e as Error).message + ' ' + String((e as { code?: unknown }).code));
  }
  const order: string[] = [];
  const p1 = compress(text).then(() => { order.push('zstd'); });
  setImmediate(() => order.push('immediate'));
  Promise.resolve().then(() => order.push('micro'));
  await p1;
  log.push(order.join(','));
  return log.join('|');
}
`);
});

test('util.promisify of the node:zlib compressions settles as Node.js does', async t => {
  await matchesNode(t, `import { promisify } from 'node:util';
import { deflate, deflateRaw, gzip, brotliCompress, inflate, inflateRaw, gunzip, brotliDecompress, constants } from 'node:zlib';
const gzipAsync = promisify(gzip);
export async function roundTrips(): Promise<string> {
  const log: string[] = [];
  const text = 'hello hello hello compressed world';
  const a = await promisify(deflate)(text);
  const b = await promisify(deflateRaw)(text, { level: 1 });
  const c = await gzipAsync(text);
  const d = await promisify(brotliCompress)(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
  log.push(a.toString('hex'), b.toString('hex'), c.toString('hex'), d.toString('hex'));
  log.push((await promisify(inflate)(a)).toString(), (await promisify(inflateRaw)(b)).toString(),
    (await promisify(gunzip)(c)).toString(), (await promisify(brotliDecompress)(d)).toString());
  const order: string[] = [];
  const p1 = promisify(deflate)(text).then(() => { order.push('deflate'); });
  const p2 = promisify(brotliCompress)(text).then(() => { order.push('brotli'); });
  setImmediate(() => order.push('immediate'));
  Promise.resolve().then(() => order.push('micro'));
  await p1;
  await p2;
  // (Each runs on a thread of its own: which ends first is not decided.)
  log.push(order.slice(0, 2).join(','), order.slice(2).sort().join(','));
  return log.join('|');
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

test('util.deprecate warns as Node.js does: once per wrapper or code, on the next tick', async t => {
  const { lines, stderr, nodeStderr } = await matchesNode(t, `import { deprecate } from 'node:util';
import * as util from 'node:util';

function add(a: number, b = 1): number { return a + b; }
const join = (parts: string[], ...more: string[]): string => [...parts, ...more].join('-');
function nothing(): void {}

const oldAdd = deprecate(add, 'add() is deprecated. Use sum() instead.', 'DEP0001');
const sameCode = util.deprecate(add, 'another message with the same code', 'DEP0001');
const oldJoin = deprecate(join, 'join() is going away');
const quiet = deprecate(nothing, '');
const coded = deprecate(nothing, 'coded', 'X_CODE');

export async function calls(): Promise<string> {
  await Promise.resolve();
  console.error('before');
  const a = oldAdd(1, 2) + oldAdd(5);
  process.nextTick(() => console.error('tick queued after the first warning'));
  console.error('between');
  const b = sameCode(10, 20);
  const c = oldJoin(['x'], 'y', 'z') + oldJoin([]);
  Promise.resolve().then(() => console.error('microtask'));
  quiet();
  console.error('after');
  return a + ' ' + b + ' ' + c;
}

export function later(): string {
  coded();
  coded();
  return 'done';
}
`);
  assert.deepEqual(lines, ['calls: 9 30 x-y-z', 'later: done']);
  const normal = text => text.replace(/\(node:\d+\)/gu, '(node:PID)').replace(/\r\n/gu, '\n');
  assert.equal(normal(stderr), normal(nodeStderr));
  assert.match(normal(stderr), /\(node:PID\) \[DEP0001\] DeprecationWarning: add\(\) is deprecated\. Use sum\(\) instead\.\n\(Use `node --trace-deprecation \.\.\.` to show where the warning was created\)/u);
});

test('util.deprecate follows the Node.js options that silence warnings', async t => {
  const { stderrs } = await matchesNodeIn(t, `import { deprecate } from 'node:util';
function add(a: number, b: number): number { return a + b; }
function twice(a: number): number { return a * 2; }
const oldAdd = deprecate(add, 'add() is deprecated', 'DEP0001');
const oldTwice = deprecate(twice, 'twice() is deprecated', 'DEP0002');
export async function calls(): Promise<number> {
  await Promise.resolve();
  return oldAdd(1, 2) + oldTwice(3);
}
`, [{}, { NODE_OPTIONS: '--no-deprecation' }, { NODE_NO_WARNINGS: '1' }, { NODE_OPTIONS: '--no-warnings' },
    { NODE_OPTIONS: '--disable-warning=DEP0001' }, { NODE_OPTIONS: '--disable-warning=DeprecationWarning' }]);
  const normal = text => text.replace(/\(node:\d+\)/gu, '(node:PID)').replace(/\r\n/gu, '\n');
  for (const { env, stderr, nodeStderr } of stderrs) assert.equal(normal(stderr), normal(nodeStderr), JSON.stringify(env));
  assert.match(normal(stderrs[4].stderr), /^\(node:PID\) \[DEP0002\] DeprecationWarning: twice\(\) is deprecated\n\(Use `node/u);
});

test('console.log, util.inspect and util.format show objects as Node.js does', async t => {
  await matchesNode(t, `import util from 'node:util';
class Point { x = 1; y = 2; constructor(public label: string) {} }
class P3 extends Point { z = 3; get g(): number { return 1; } }
class Node2 { next: Node2 | null = null; constructor(public v: number) {} }
type R = { a: number; b: string[]; c?: boolean };
export function basics(): string {
  const r: R = { a: 1, b: ['x', 'y'] };
  const p = new P3('l');
  console.log(r, p, [1, 2, 3], new Map([['a', 1]]), new Set([1, 2]));
  console.log({ deep: { er: { est: { x: [[1], [2, 3]] } } } });
  const n = new Node2(1); n.next = new Node2(2); n.next.next = n;
  console.log(n);
  console.log('%o and %O and %j', p, r, r);
  console.log(util.inspect(r, { compact: false }), util.inspect([1, 2, 3], { depth: 0 }));
  const long: number[] = [];
  for (let i = 0; i < 120; i++) long.push(i * 7);
  console.log(long);
  console.log(new Uint8Array([1, 2, 3]), new Date(0), [new Date(0)], util.format('%s', p), util.format('%d', [5]));
  const strs: string[] = [];
  for (let i = 0; i < 30; i++) strs.push('s' + String(i * 13));
  console.log(strs, { words: strs });
  console.log(util.inspect(new Map([[1, { a: [1, 2] }]]), { sorted: true, breakLength: 20 }));
  console.dir({ a: 'x\\ny'.repeat(50) });
  return 'ok';
}
`);
});

test('util.inspect options and console.dir options show objects as Node.js does', async t => {
  await matchesNode(t, `import util, { inspect, format } from 'node:util';
class Empty {}
class Account { private balance = 0; readonly id: number; tags: string[] = []; constructor(id: number, public owner?: string) { this.id = id; } get total(): number { return this.balance; } set total(v: number) { this.balance = v; } }
class Tree { children: Tree[] = []; parent: Tree | undefined = undefined; constructor(public name: string) {} }
type Opt = { a?: number; b: number | undefined; c: string | null; _ok: number };
type Big = { n: bigint; s: symbol; d: Date; m: Map<string, number[]>; st: Set<string>; dict: Record<string, number> };
export function options(): string {
  const o: Opt = { b: undefined, c: null, _ok: 5 };
  const o2: Opt = { a: 1, b: 2, c: 'x', _ok: 6 };
  console.log(o, o2);
  console.log(new Empty(), [new Empty()], new Account(7), new Account(8, 'bob'));
  const root = new Tree('root'); const kid = new Tree('kid'); kid.parent = root; root.children.push(kid, new Tree('k2'));
  console.log(root);
  console.log(inspect(root, { depth: null }), inspect(root, { depth: 0 }), inspect(root, { compact: true }), inspect(root, { compact: 1, breakLength: 40 }));
  const big: Big = { n: 12345678901234567890n, s: Symbol('sym'), d: new Date(1e12), m: new Map([['k', [1, 2]], ['j', []]]), st: new Set(['a', 'b']), dict: { z: 1, '10': 2, '2': 3, y: 4 } };
  console.log(big);
  console.log(inspect(big, { sorted: true }), inspect(big, { showHidden: true }));
  const nested: number[][][] = [[[1, 2], [3]], [[4]], []];
  console.log(nested, [[], [[]]] as number[][][], inspect(nested, { depth: 1 }));
  const mixed: (string | number)[] = [1, 'two', 3, 'four', 5, 'six', 7, 'eight', 9];
  console.log(mixed);
  const floats: number[] = []; for (let i = 0; i < 40; i++) floats.push(i / 7);
  console.log(floats, inspect(floats, { maxArrayLength: 5 }), inspect(floats, { maxArrayLength: 0 }), inspect(floats, { breakLength: Infinity }));
  console.log(format('%o', [[1], [2]]), format('%o', new Uint8Array(3)), format('%O', root), format('%j', root), format('%j', big.m), format('%s %s', o, [1, 'a']), format('%d %i %f', [7], [8.5], ['9.5']));
  console.log(format('%j', [undefined, NaN]), format('%j', [new Date(0)]), format('%s', new Date(0)), format('%d', new Date(5)), format('%i', new Date(5)));
  console.log('%c%s', 'css', o2, 'rest', o, 12);
  console.error({ err: true }, [1]);
  console.log(inspect('a\\nb'.repeat(40), { breakLength: 50 }), inspect({ s: 'x'.repeat(200) }, { maxStringLength: 20 }));
  console.log(new Map([[1, new Map([[2, new Set([3])]])]]), new Map<string, number>(), new Set<number>());
  const accounts: Account[] = [];
  for (let i = 0; i < 4; i++) accounts.push(new Account(i, 'owner number ' + String(i)));
  console.log(accounts);
  console.log({ a: [{ b: [{ c: [{ d: 1 }] }] }] });
  const tuple: [number, string, boolean] = [1, 'a', true];
  console.log(tuple, { tuple });
  console.log([new BigInt64Array([1n, -2n])], util.inspect(new Float64Array([1.5, -0, NaN])), { t: new Int16Array(10) });
  return 'ok';
}
`);
});

test('util.inspect quotes keys, groups arrays and marks cycles as Node.js does', async t => {
  await matchesNode(t, `import util, { inspect, format } from 'node:util';
class Cell { peers: Cell[] = []; constructor(public v: number) {} }
class Shape { kind = 'shape'; get area(): number { return 0; } }
class Square extends Shape { constructor(public side: number) { super(); } override get area(): number { return this.side ** 2; } get diag(): number { return 1; } }
export function details(): string {
  const d: Record<string, string> = { 'a b': "it's", 'c"d': 'q"uote', "e'f": 'both \\'"', '': 'empty', 'π': 'pi', __proto__x: 'n', '0x': 'z' };
  console.log(d);
  console.log(inspect(d, { compact: true }), inspect({ list: [1, 2, 3], nested: { a: { b: 1 } } }, { compact: true, breakLength: 30 }));
  const a = new Cell(1); const b = new Cell(2); a.peers.push(b, a); b.peers.push(a);
  console.log(a, [a, b]);
  console.log(format('%j', a), format('%o', b));
  console.log(new Square(3), [new Shape()], format('%o', new Square(2)));
  console.log(inspect(new Square(2), { showHidden: true, depth: 0 }), inspect([[new Square(2)]], { showHidden: true, depth: 0 }));
  console.group('G');
  console.log({ x: [1, 2], y: 'z'.repeat(70) });
  console.group();
  console.error(new Map([['k', { deep: [1] }]]));
  console.groupEnd(); console.groupEnd();
  console.assert(false, { why: 'no' }, [1]);
  console.assert(true, { why: 'yes' });
  console.dir({ a: { b: { c: { d: 1 } } } }, { depth: 0 });
  console.dir([1, 2], { showHidden: true });
  console.dir('str');
  console.log(inspect([-0, 0, 1e21, 1e-7, NaN, -Infinity]), inspect(new Set(['x', 'y', 'z', 'w', 'v', 'u', 't']), { maxArrayLength: 2 }));
  console.log(inspect(new Map([[1, 1], [2, 2], [3, 3]]), { maxArrayLength: 1 }), inspect(new Uint16Array(9), { showHidden: true }));
  console.log(inspect(['日本語の文字列', '日本', '中文字符', 'αβγ', 'x', 'yy', 'zzz', 'é', 'ü']));
  const deep4: number[][][][] = [[[[1]]]]; console.log(inspect({ arr: [[[[[1]]]]] }, { depth: Infinity }), inspect(deep4, { depth: 1 }));
  const many: { id: number; name: string }[] = [];
  for (let i = 0; i < 8; i++) many.push({ id: i, name: 'n' + String(i) });
  console.log(many, inspect(many, { breakLength: 200 }));
  const wide: string[] = []; for (let i = 0; i < 26; i++) wide.push(String.fromCharCode(97 + i).repeat(i % 5 + 1));
  console.log(wide, inspect(wide, { compact: 1 }), inspect(wide, { compact: false }));
  console.log(inspect({ s: 'it\\'s "quoted" \`tick\`', t: 'it\\'s \${x}', u: '\\u0001\\u007f\\ud800', v: '\\\\' }));
  console.log(util.format('%s|%s|%s', new Map([[1, 2]]), new Set([1]), new Float32Array([0.5])), util.format('%d|%i|%f', new Set([1]), new Map<string, number>(), [1.5, 2]));
  console.log(util.format('%O|%o', 'str', 'str'), util.format('%j %j', { a: [new Map<string, number>()] }, new Uint8Array([1, 2])));
  return 'ok';
}
`);
});

test('isDeepStrictEqual compares records, class instances, maps, sets, dates and typed arrays as Node.js does', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
class P { tags: string[] = []; constructor(public x: number, tags?: string[]) { if (tags) this.tags = tags; } }
class Q extends P { extra = 'e'; }
class Wrap { inner: P | null = null; when = new Date(0); m = new Map<string, number[]>(); }
type R = { a: number; b?: string | undefined; c: number[]; d: { e: boolean } };
export function values(): string {
  const r1: R = { a: 1, c: [1], d: { e: true } };
  const r2: R = { a: 1, c: [1], d: { e: true } };
  const r3: R = { a: 1, b: undefined, c: [1], d: { e: true } };
  const r4: R = { a: 1, c: [1, 2], d: { e: true } };
  console.log(isDeepStrictEqual(r1, r2), isDeepStrictEqual(r1, r3), isDeepStrictEqual(r1, r4));
  const p: P = new P(1); const q: P = new Q(1);
  console.log(isDeepStrictEqual(p, new P(1)), isDeepStrictEqual(p, q), isDeepStrictEqual(q, new Q(1)), isDeepStrictEqual(p, new P(2)), isDeepStrictEqual(new P(1, ['a']), new P(1, ['a'])));
  const w1 = new Wrap(); const w2 = new Wrap();
  console.log(isDeepStrictEqual(w1, w2));
  w1.inner = p; console.log(isDeepStrictEqual(w1, w2)); w2.inner = new P(1); console.log(isDeepStrictEqual(w1, w2));
  w1.m.set('k', [1]); w2.m.set('k', [1]); console.log(isDeepStrictEqual(w1, w2)); w2.m.set('k', [2]); console.log(isDeepStrictEqual(w1, w2));
  w2.when = new Date(1); console.log(isDeepStrictEqual(w1.when, w2.when), isDeepStrictEqual(new Date(NaN), new Date(NaN)));
  console.log(isDeepStrictEqual(new Set([1, 2]), new Set([2, 1])), isDeepStrictEqual(new Set([1]), new Set([1, 2])), isDeepStrictEqual(new Set([NaN]), new Set([NaN])));
  console.log(isDeepStrictEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), isDeepStrictEqual(new Float64Array([0]), new Float64Array([-0])), isDeepStrictEqual(new Float64Array([NaN]), new Float64Array([NaN])));
  const d1: Record<string, number> = { a: 1, b: 2 }; const d2: Record<string, number> = { b: 2, a: 1 }; const d3: Record<string, number> = { a: 1 };
  console.log(isDeepStrictEqual(d1, d2), isDeepStrictEqual(d1, d3), isDeepStrictEqual([0], [-0]), isDeepStrictEqual([NaN], [NaN]));
  const o1: number[] = []; const o2: (number | null)[] = [null, 1];
  console.log(isDeepStrictEqual(o1.length ? [1] as (number | undefined)[] : [undefined], [undefined] as (number | undefined)[]), isDeepStrictEqual(o2, [null, 1] as (number | null)[]));
  return 'ok';
}
`);
});

test('isDeepStrictEqual compares instances of a class hierarchy by their classes and fields', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
class A { constructor(public v: number) {} }
class B extends A { w = 2; }
class C extends B { }
export function classes(): string {
  const list: A[] = [new A(1), new B(1), new C(1)];
  const m = new Map<number, A>([[1, new B(3)]]);
  const n = new Map<number, A>([[1, new C(3)]]);
  for (const x of list) for (const y of list) console.log(isDeepStrictEqual(x, y), isDeepStrictEqual([x], [new A(1)]));
  console.log(isDeepStrictEqual(m, n), isDeepStrictEqual(new B(1), new C(1)), isDeepStrictEqual(new B(3), list[1]));
  return 'ok';
}
`);
});

test('node:util forms compiled code cannot reproduce fail at conversion', async t => {
  await rejects(t, [
    ['deprecate of an inline function', "import { deprecate } from 'node:util';\nexport const f = deprecate(() => 1, 'old');",
      /util\.deprecate takes a function the program declares/u],
    ['deprecate without a code in a function', "import { deprecate } from 'node:util';\nfunction g(): number { return 1; }\nexport function f(): number { return deprecate(g, 'old')(); }",
      /must initialize a top-level const/u],
    ['deprecate with a computed message', "import { deprecate } from 'node:util';\nfunction g(): number { return 1; }\nconst m = 'old';\nexport const f = deprecate(g, m, 'DEP1');",
      /message of util\.deprecate must be a string literal/u],
    ['deprecate of a generic function', "import { deprecate } from 'node:util';\nfunction g<T>(x: T): T { return x; }\nexport const f = deprecate(g, 'old', 'DEP1');",
      /generic function/u],
    ['inherits of functions', "import util from 'node:util';\nfunction A() {}\nfunction B() {}\nutil.inherits(A, B);", /util\.inherits takes classes declared at the top level/u],
    ['inherits from a class with fields', "import { inherits } from 'node:util';\nclass A { x = 1; }\nclass B {}\ninherits(B, A);", /A has instance fields/u],
    ['inherits from a class with a constructor', "import { inherits } from 'node:util';\nclass A { constructor() { console.log('a'); } }\nclass B {}\ninherits(B, A);", /A has a constructor/u],
    ['inherits after code runs', "import { inherits } from 'node:util';\nclass A { m(): number { return 1; } }\nclass B {}\nexport const b = new B();\ninherits(B, A);", /code runs between the declaration of B and the call/u],
    ['inherits in a function', "import { inherits } from 'node:util';\nclass A {}\nclass B {}\nexport function f(): void { inherits(B, A); }", /must be a statement at the top level/u],
    ['inherits of a class that extends another', "import { inherits } from 'node:util';\nclass A {}\nclass C {}\nclass B extends C {}\ninherits(B, A);", /B already extends a class/u],
    ['callbackify of an inline function', "import { callbackify } from 'node:util';\nexport function f(): void { callbackify(async () => 1)((e: Error | null, r?: number) => {}); }",
      /util\.callbackify takes an async function the program declares/u],
    ['callbackify as a value', "import { callbackify } from 'node:util';\nasync function g(): Promise<number> { return 1; }\nexport const f = callbackify(g);",
      /called at once .* or bound alone to a const/u],
    ['a callbackified callback whose result cannot be undefined', "import { callbackify } from 'node:util';\nasync function g(): Promise<number> { return 1; }\nexport function f(): void { callbackify(g)((e, r) => { console.log(r + 1); }); }",
      /result parameter of a callbackified function's callback must accept undefined/u],
    ['a callbackified callback whose error cannot be null', "import { callbackify } from 'node:util';\nasync function g(): Promise<void> {}\nexport function f(): void { callbackify(g)((e) => { console.log(e.message); }); }",
      /error parameter of a callbackified function's callback must accept null/u],
    ['inspect colors', "import { inspect } from 'node:util';\nexport function f(): string { return inspect({ a: 1 }, { colors: true }); }",
      /the colors option is unsupported unless false/u],
    ['inspect legacy arguments', "import { inspect } from 'node:util';\nexport function f(): string { return inspect({ a: 1 }, false); }",
      /legacy showHidden argument|TS2345/u],
    ['inspect a sort function', "import { inspect } from 'node:util';\nexport function f(): string { const by = (a: string, b: string): number => a < b ? 1 : -1; return inspect({ a: 1 }, { sorted: by }); }",
      /sort function is unsupported/u],
    ['inspect a union holding a function', "import { inspect } from 'node:util';\nexport function f(v: string | (() => number)): string { return inspect(v); }",
      /util\.inspect of .* are unsupported/u],
    ['a class getter in %j', "import { format } from 'node:util';\nclass A { toJSON(): string { return 'x'; } }\nexport function f(s: string): string { return format(s, new A()); }",
      /may convert it/u],
    ['promisify as a value', "import { promisify } from 'node:util';\nimport { inflate } from 'node:zlib';\nexport const f = promisify(inflate);",
      /called at once .* or bound alone to a const/u],
    ['promisify of a method', "import { promisify } from 'node:util';\nconst o = { m(cb: (e: Error | null) => void): void { cb(null); } };\nexport async function f(): Promise<void> { await promisify(o.m)(); }",
      /util\.promisify takes/u],
    ['the module as a value', "import * as util from 'node:util';\nexport const u = util;", /not a value/u],
    ['an unsupported member', "import { parseArgs } from 'node:util';\nexport const p = parseArgs;", /./u],
    ['deep equality of sets of objects', "import { isDeepStrictEqual } from 'node:util';\nclass P { x = 1; }\nexport function f(): boolean { return isDeepStrictEqual(new Set([new P()]), new Set([new P()])); }",
      /members of a set or the keys of a map are objects/u],
    ['deep equality of maps with object keys', "import { isDeepStrictEqual } from 'node:util';\nclass P { x = 1; }\nexport function f(): boolean { return isDeepStrictEqual(new Map([[new P(), 1]]), new Map([[new P(), 1]])); }",
      /members of a set or the keys of a map are objects/u],
    ['deep equality of unrelated classes', "import { isDeepStrictEqual } from 'node:util';\nclass A { x = 1; }\nclass B { x = 1; }\nexport function f(): boolean { return isDeepStrictEqual(new A(), new B()); }",
      /instances of different classes/u],
  ]);
});

// Objects that refer to themselves: Node.js compares without memos until a comparison meets a
// cycle (a stack overflow), then with its memo algorithm for the rest of the process, which also
// changes answers for objects reached twice. Random graphs of class instances and records, with
// and without cycles, in the same order as Node.js runs them.
test('isDeepStrictEqual of objects that refer to themselves follows Node.js\'s memo algorithm', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
class Node { next: Node | null = null; kids: Node[] = []; constructor(public v: number) {} }
class Leaf extends Node { w = 1; }
type Rec = { tag: string; link: Rec | null; items: number[] };

class Random {
  seed = 7;
  next(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) >>> 0;
    return this.seed / 4294967296;
  }
  int(n: number): number { return Math.floor(this.next() * n); }
}

function build(random: Random, count: number, cyclic: boolean): Node[] {
  const nodes: Node[] = [];
  for (let i = 0; i < count; i++) nodes.push(random.next() < 0.2 ? new Leaf(random.int(2)) : new Node(random.int(2)));
  for (let i = 0; i < count; i++) {
    const node = nodes[i] as Node;
    const limit = cyclic ? count : i;
    if (limit > 0 && random.next() < 0.6) node.next = nodes[random.int(limit)] as Node;
    const kids = random.int(3);
    for (let k = 0; k < kids && limit > 0; k++) node.kids.push(nodes[random.int(limit)] as Node);
  }
  return nodes;
}

// Before the first cycle: shared objects compare without memos.
export function acyclicFirst(): string {
  const random = new Random();
  let trues = 0;
  for (let n = 0; n < 300; n++) {
    const a = build(random, 1 + random.int(5), false);
    const b = build(random, 1 + random.int(5), false);
    if (isDeepStrictEqual(a[a.length - 1] as Node, b[b.length - 1] as Node)) trues++;
    if (isDeepStrictEqual(a, b)) trues++;
  }
  return String(trues);
}

export function cyclic(): string {
  const random = new Random();
  const out: string[] = [];
  const first = new Node(1);
  const second = new Node(1);
  first.next = first;
  second.next = second;
  out.push(isDeepStrictEqual(first, second) ? '1' : '0');
  for (let n = 0; n < 2000; n++) {
    const a = build(random, 1 + random.int(4), random.next() < 0.7);
    const same = random.next() < 0.5;
    const b = build(random, 1 + random.int(4), random.next() < 0.7);
    const x = a[random.int(a.length)] as Node;
    const y = same ? a[random.int(a.length)] as Node : b[random.int(b.length)] as Node;
    out.push(isDeepStrictEqual(x, y) ? '1' : '0');
    if (n % 7 === 0) out.push(isDeepStrictEqual(a, b) ? '1' : '0');
  }
  return out.join('');
}

export function records(): string {
  const r1: Rec = { tag: 'a', link: null, items: [1] };
  const r2: Rec = { tag: 'a', link: null, items: [1] };
  const out = [isDeepStrictEqual(r1, r2)];
  r1.link = r1;
  r2.link = r2;
  out.push(isDeepStrictEqual(r1, r2));
  const r3: Rec = { tag: 'a', link: r2, items: [1] };
  out.push(isDeepStrictEqual(r1, r3), isDeepStrictEqual(r3, r1));
  // After the first cycle, an object reached twice on one side is equal only to the object
  // first compared with it.
  const shared: Rec = { tag: 's', link: null, items: [2] };
  const twice: Rec = { tag: 'x', link: { tag: 'y', link: shared, items: [] }, items: [] };
  const s1: Rec = { tag: 'x', link: twice, items: [] };
  const s2: Rec = { tag: 'x', link: { tag: 'x', link: { tag: 'y', link: { tag: 's', link: null, items: [2] }, items: [] }, items: [] }, items: [] };
  out.push(isDeepStrictEqual(s1, s2));
  const m1 = new Map<string, Rec>([['k', r1]]);
  const m2 = new Map<string, Rec>([['k', r2]]);
  out.push(isDeepStrictEqual(m1, m2));
  return out.join(',');
}

// Records compare in the order their keys were made (b's), optional keys included.
type L = { v: number; next: L | null; w?: string };
export function keyOrder(): string {
  const a: L = { next: null, v: 1 };
  const b: L = { v: 1, next: null };
  const c: L = { v: 1, next: null, w: 'x' };
  const out = [isDeepStrictEqual(a, b), isDeepStrictEqual(a, c), isDeepStrictEqual(c, a)];
  a.next = a;
  b.next = b;
  out.push(isDeepStrictEqual(a, b));
  const s: L = { v: 2, next: null };
  const t: L = { next: s, v: 1 };
  const u: L = { v: 1, next: { next: s, v: 2 } };
  out.push(isDeepStrictEqual({ v: 0, next: t }, { v: 0, next: u }), isDeepStrictEqual({ v: 0, next: u }, { v: 0, next: t }));
  return out.join(',');
}
`);
});

// After the switch to memos, an object reached twice answers from the memo: the records and
// arrays here are shared so that they keep their identity.
test('isDeepStrictEqual after Node.js has met a cycle compares objects reached twice by identity', async t => {
  await matchesNode(t, `import { isDeepStrictEqual } from 'node:util';
type L = { v: number; next: L | null };
type S = { inner: { x: number } };
type P = { p: S; q: S };
type A = { p: number[][]; q: number[][] };
export function f(): string {
  const out: boolean[] = [];
  const mk = (): P => { const s: S = { inner: { x: 1 } }; return { p: s, q: s }; };
  const s: S = { inner: { x: 1 } };
  const t: S = { inner: { x: 1 } };
  const u: S = { inner: { x: 1 } };
  const before = isDeepStrictEqual({ p: s, q: s } as P, { p: t, q: u } as P);
  const arr = [[1]];
  const beforeA = isDeepStrictEqual({ p: arr, q: arr } as A, { p: [[1]], q: [[1]] } as A);
  const a: L = { v: 1, next: null };
  a.next = a;
  const b: L = { v: 1, next: null };
  b.next = b;
  out.push(before, beforeA, isDeepStrictEqual(a, b));
  out.push(isDeepStrictEqual({ p: s, q: s } as P, { p: t, q: u } as P));
  out.push(isDeepStrictEqual({ p: arr, q: arr } as A, { p: [[1]], q: [[1]] } as A));
  out.push(isDeepStrictEqual(mk(), mk()));
  return out.join(',');
}
`);
});

test('util.callbackify calls back from process.nextTick as Node.js does', async t => {
  await matchesNode(t, `import { callbackify } from 'node:util';
import * as util from 'util';
const log: string[] = [];
async function add(a: number, b: number): Promise<number> { if (a < 0) throw new Error('negative'); if (a > 100) throw 'too big'; return a + b; }
async function nothing(): Promise<void> { log.push('nothing ran'); }
async function fails(): Promise<void> { throw new TypeError('bad'); }
const addCb = callbackify(add);
function start(): void {
  addCb(-1, 2, (err: NodeJS.ErrnoException | null, r?: number): void => { log.push(\`\${err === null ? 'null' : err.message} \${String(r)}\`); });
  addCb(1000, 2, (err: NodeJS.ErrnoException | null, r?: number): void => { log.push(\`\${err === null ? 'null' : String(err)} \${String(r)}\`); });
  util.callbackify(add)(1, 2, (err: Error | null, r: number | undefined) => { log.push(\`\${err === null} \${String(r)}\`); });
  callbackify(nothing)((err: Error | null) => { log.push(\`void \${err === null}\`); });
  callbackify(fails)((err: Error | null) => { log.push(\`fails \${err === null ? '' : err.name + ' ' + err.message}\`); });
  Promise.resolve().then(() => log.push('micro'));
  process.nextTick(() => log.push('tick'));
  log.push('sync');
}
export async function run(): Promise<string> {
  setTimeout(() => { start(); }, 0);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  return log.join('|');
}
`);
});

test('util.inherits of classes is class B extends A', async t => {
  await matchesNode(t, `import util, { inherits, inspect } from 'node:util';
class Animal {
  speak(): string { return \`\${this.describe()} makes a sound\`; }
  describe(): string { return 'an animal'; }
}
class Dog {
  name: string;
  constructor(name: string) { this.name = name; }
  describe(): string { return \`the dog \${this.name}\`; }
}
class Plain { tag = 1; }
inherits(Dog, Animal);
util.inherits(Plain, Animal);
function speakOf(x: Dog): string { if (x instanceof Animal) return x.speak(); return 'none'; }
export function run(): string {
  const d = new Dog('rex');
  const p = new Plain();
  return [String(d instanceof Animal), String(p instanceof Animal), speakOf(d), inspect(d), inspect(p), String(p instanceof Plain)].join('|');
}
`);
});

test('util.inspect and console output of unions holding objects', async t => {
  await matchesNode(t, `import { inspect } from 'node:util';
class Point { constructor(public x: number, public y: number) {} }
class Cat { name = 'tom'; lives = 9; }
function pick(n: number): string | number[] { return n > 1 ? [n, n + 1] : 'one'; }
function shape(n: number): Point | Cat { return n > 1 ? new Point(n, 2) : new Cat(); }
function opt(n: number): Point | string | undefined { return n > 2 ? undefined : n > 1 ? new Point(1, n) : 'str'; }
function dt(n: number): Date | number { return n > 1 ? new Date(0) : n; }
function by(n: number): Uint8Array | string { return n > 1 ? new Uint8Array([1, 2, n]) : 'x'; }
export function inspected(): string {
  const parts: string[] = [];
  for (const n of [1, 2, 3]) {
    parts.push(inspect(pick(n)), inspect(shape(n)), inspect(opt(n)), inspect(dt(n)), inspect(by(n)));
    const list: (string | number[])[] = [pick(n), pick(n + 1)];
    parts.push(inspect(list), inspect({ a: pick(n), b: shape(n) }), inspect(list, { compact: false }));
  }
  return parts.join('\\n');
}
export function logged(): string {
  for (const n of [1, 2]) { const a = pick(n); const b = shape(n); const c = opt(n); console.log(a, b, 'x', c); }
  const p2 = pick(2); const p1 = pick(1); console.log('%s and %o', p2, p1);
  return 'ok';
}
`);
});

test('util.callbackify wraps falsy rejections in ERR_FALSY_VALUE_REJECTION as Node.js does', async t => {
  await matchesNode(t, `import { callbackify, inspect } from 'node:util';
async function failWith(which: number): Promise<number> {
  if (which === 0) throw undefined;
  if (which === 1) throw null;
  if (which === 2) throw false;
  if (which === 3) throw 0;
  if (which === 4) throw -0;
  if (which === 5) throw NaN;
  if (which === 6) throw '';
  throw 0n;
}
const failCb = callbackify(failWith);
export async function run(): Promise<string> {
  const out: string[] = [];
  for (let i = 0; i < 8; i++) {
    await new Promise<void>(resolve => {
      failCb(i, (err: Error | null, result?: number) => {
        if (err === null) {
          out.push('unexpected-null');
        } else {
          const shown = inspect(err).split('\\n').filter(line => !line.startsWith('    at ')).join('\\n');
          out.push([
            err instanceof Error,
            err.name,
            (err as NodeJS.ErrnoException).code,
            err.message,
            String(err),
            result,
            shown,
          ].join('|'));
        }
        resolve();
      });
    });
  }
  return out.join('\\n');
}
`);
});
