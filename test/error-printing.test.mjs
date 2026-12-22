// Printed errors and `error.stack`. The first line and the properties are Node.js's; the frames
// are one `at <compiled>` line (docs/language/errors.md), which `comparePrinted` allows for.
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';
import { comparePrinted } from './support/error-output.mjs';

test('console.log and console.error of built-in errors', t => comparePrinted(t, `
export function print(): void {
  const e = new Error('boom');
  console.log(e);
  console.error('failed', e);
  console.log(new TypeError('bad'));
  console.log(new Error());
  console.log(new RangeError(''));
  console.log(new Error('line1\\nline2'));
  console.log({ error: new Error('in'), n: 1 });
  console.log(new Map([['k', new Error('in')]]));
  console.log({ a: { b: { c: new Error('d') } } });
  console.log({ a: { b: { c: { d: new Error('d') } } } });
  console.log(new Error('outer', { cause: new Error('inner') }));
  console.log(new Error('outer', { cause: 'why' }));
  console.log(new AggregateError([new Error('a'), new TypeError('b')], 'many'));
  console.log(new AggregateError([], 'none'));
  console.log([new Error('1'), new Error('2'), new Error('3'), new Error('4'), new Error('5'), new Error('6'), new Error('7')]);
  console.log('%s', e);
  console.log('%s', { e });
  console.log('%s %d', 'x', new Error('y'));
  console.log('%s', new Error('x', { cause: new Error('y') }));
}
`, ['print']));

test('objects of classes extending Error, and stacks', t => comparePrinted(t, `
class AppError extends Error {}
class Named extends Error { name = 'Named'; }
class Coded extends Error {
  list = ['a'];
  constructor(message: string, public status: number) { super(message); this.name = 'Coded'; }
}
class Deep extends AppError {}
class V extends Error { constructor() { super('v'); this.name = 'ValidationError'; } }
export function print(): void {
  console.log(new AppError('x'));
  console.log(new Named('x'));
  console.log(new Coded('bad', 400));
  console.log(new Deep('d'));
  console.log(new V());
  console.log({ ok: false, error: new Coded('n', 5) });
  console.log({ a: { b: { c: new Coded('n', 5) } } });
  const list: Error[] = [new AppError('1'), new Coded('2', 3)];
  console.log(list);
  const e: Error = new Coded('held', 1);
  console.log(e);
  console.log('%s', e);
}
export function stacks(): void {
  const e = new Error('boom');
  console.log(e.stack?.split('\\n')[0], typeof e.stack);
  const c = new Coded('c', 1);
  console.log(c.stack?.split('\\n')[0]);
  c.message = 'changed';
  console.log(c.stack?.split('\\n')[0]);
  console.log(c);
  const m = new Error('old');
  console.log(m);
  m.message = 'new';
  console.log(m);
  const f = new Error('lazy');
  f.message = 'assigned first';
  f.name = 'Lazy';
  console.log(f);
  f.stack = 'custom\\n    at x';
  console.log(f);
  f.stack = 'custom';
  console.log(f, [f]);
}
`, ['print', 'stacks']));

test('caught values and rejection reasons', t => comparePrinted(t, `
class HttpError { constructor(public status: number) {} }
function fail(n: number): void {
  if (n === 0) throw new Error('zero');
  if (n === 1) throw 'text';
  if (n === 2) throw 42;
  if (n === 3) throw null;
  if (n === 4) throw new HttpError(404);
  if (n === 5) throw new TypeError('typed', { cause: 'c' });
  if (n === 6) throw { code: 'E', list: [1] };
  if (n === 7) JSON.parse('{');
}
export function caught(): void {
  for (let n = 0; n < 8; n++) {
    try { fail(n); }
    catch (e) {
      console.log(e);
      console.error('failed:', e);
      console.log(e, n);
    }
  }
}
export async function rejected(): Promise<void> {
  await Promise.any([Promise.reject(new Error('a')), Promise.reject(new Error('b'))]).catch(e => console.log(e));
  await Promise.reject(new Error('r')).catch((error: unknown) => { console.warn(error); });
}
`, ['caught', 'rejected']));

test('util.inspect, util.format, fields holding errors, console.dir and groups', t => comparePrinted(t, `
import { inspect, format } from 'node:util';
class ValidationError extends Error {
  constructor(message: string, readonly field: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
class Holder { error: Error | null = null; errors: Error[] = []; }
interface Result { ok: boolean; error?: Error }
export function print(): void {
  console.log(inspect(new Error('i')));
  console.log(inspect({ e: new ValidationError('v', 'f') }, { depth: 0 }));
  console.log(format('%s and %o', 1, 2), format(new TypeError('f')));
  const h = new Holder();
  console.log(h);
  h.error = new ValidationError('bad field', 'age');
  h.errors.push(new Error('one'), h.error);
  console.log(h);
  const r: Result = { ok: false, error: new RangeError('r') };
  console.log(r, { ok: true } as Result);
  console.log(\`\${h.error}\`, String(h.error));
  console.log(h.error.stack?.split('\\n')[0]);
  console.log([h.error.stack !== undefined, h.error.name]);
}
export function stacks(): void {
  const v = new ValidationError('x', 'y');
  const text = v.stack!;
  console.log(text.split('\\n')[0]);
  console.log(text.includes('\\n    at '));
  const e = new Error('full');
  console.log(e.stack);
  const list = [v, e];
  for (const item of list) console.log(item.stack?.split('\\n', 1));
}
export function dir(): void {
  console.dir(new Error('dir'), { depth: 1 });
  console.group('g');
  console.log(new Error('grouped', { cause: new Error('c') }));
  console.groupEnd();
}
export function thrown(): void {
  try { throw new ValidationError('t', 'z'); }
  catch (e) {
    console.log(inspect(e));
    console.log(e instanceof ValidationError ? e.stack?.split('\\n')[0] : 'no');
    console.log((e as Error).stack?.split('\\n')[0]);
    if (e instanceof Error) { console.log(e.stack?.startsWith('ValidationError: t\\n')); console.log(e); }
  }
}
`, ['print', 'stacks', 'dir', 'thrown']));

test('parsing errors, rejected promises and settled results', t => comparePrinted(t, `
export function print(): void {
  try { JSON.parse('nope'); } catch (error) { console.log(error); }
}
export async function rejected(): Promise<void> {
  const failing = async () => { throw new RangeError('async'); };
  await failing().catch((err: Error) => console.error(err));
  const results = await Promise.allSettled([failing()]);
  for (const r of results) if (r.status === 'rejected') console.log(r.reason);
}
`, ['print', 'rejected']));

test('file system errors and their properties', t => comparePrinted(t, `
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
export async function print(): Promise<void> {
  try { readFileSync('/definitely/missing'); }
  catch (error) { console.log(error); }
  try { await readFile('/definitely/missing'); }
  catch (error) { console.error(error); }
}
`, ['print']));

test('stack read by element, destructuring and caught bindings', t => comparePrinted(t, `
export function print(): void {
  const e = new TypeError('x');
  console.log(typeof e['stack'], e['stack']!.split('\\n')[0]);
  const { stack, message } = new Error('destructured');
  console.log(typeof stack, stack?.split('\\n')[0], message);
  try { throw new Error('t'); } catch (e) { console.log(e instanceof Error ? typeof e.stack : ''); }
  try { throw new Error('u'); } catch (e: any) { console.log(typeof e.stack); }
  try { throw new RangeError('v'); } catch ({ name, stack }: any) { console.log(name, typeof stack); }
}
`, ['print']));

test('a format string holding %j or %o refuses an Error at conversion', t => rejects(t, [
  ['%j', `export function g(): void { console.log('%j', new Error('x')); }`, /after a format string/u],
  ['%o', `export function g(): void { console.log('%o', new Error('x')); }`, /after a format string/u],
]));

test('caught values kept as unknown values', t => compareStrings(t, `
function count(values: unknown[]): number { return values.length; }
export function stack(): string {
  try { throw new Error('x'); } catch (e) { return (e as Error).stack!.split('\\n')[0]!; }
}
export function arrays(): string {
  const list: unknown[] = [];
  const results: { ok: boolean; error?: unknown }[] = [];
  let last: unknown;
  for (const text of ['{', 'x']) {
    try { JSON.parse(text); }
    catch (error) {
      list.push(error);
      results.push({ ok: false, error });
      results.push({ ok: false, error: error });
      last = error;
    }
  }
  try { throw new RangeError('r'); }
  catch (e) { const r = { error: e, code: 2 }; list.push(r.code, e); }
  try { throw 'text'; }
  catch (e) { list.push(e, [e]); const copy = e; list.push(copy, count([e, e]), copy === e); }
  return JSON.stringify(list) + list.length + results.length + typeof list[4] + typeof list[0] + String(list[4])
    + JSON.stringify(results) + (last === list[1]);
}
`, ['arrays', 'stack']));

test('keeping a caught value as unknown is refused where thrown objects have fields', t => rejects(t, [
  ['an error class with a field', `
class Coded extends Error { status = 1; }
export function f(): string {
  const list: unknown[] = [];
  try { throw new Coded('x'); } catch (e) { list.push(e); }
  return JSON.stringify(list);
}`, /classes with their own properties/u],
]));

test('the errors of a caught AggregateError', t => comparePrinted(t, `
export async function print(): Promise<void> {
  await Promise.any([Promise.reject(new Error('a')), Promise.reject(new TypeError('b'))])
    .catch(e => { console.log(e.errors.map((x: Error) => x.message).join(), e.errors.length); });
  try { await Promise.any([Promise.reject(new Error('c')), Promise.reject(new RangeError('d'))]); }
  catch (e) {
    if (e instanceof AggregateError) {
      for (const inner of e.errors) console.log(inner.message, inner.name);
      console.log(e.errors.map(x => String(x)).join('|'));
      e.errors.forEach(x => console.log(x instanceof RangeError, x.message));
      console.log(e.errors.filter(x => x.name === 'Error').length, e.errors.find(x => x.message === 'd')?.name);
      console.log(e);
    }
    console.log((e as AggregateError).errors.length);
  }
}
`, ['print']));

test('asserted elements of errors', t => comparePrinted(t, `
export function print(): void {
  try { throw new AggregateError([new Error('a'), new Error('b')], 'agg'); }
  catch (e) {
    if (e instanceof AggregateError) {
      console.log(e.errors.map((x: Error) => x.message).join(), e.errors.length);
      e.errors.forEach((x: Error) => console.log(x.name));
      const first = e.errors[0] as Error;
      console.log(first.message, (e.errors[1] as Error).message, e.errors[0].message);
    }
  }
}
`, ['print']));

test('causes given to the constructor of a class extending Error', t => comparePrinted(t, `
class AppError extends Error {
  constructor(message: string, cause?: unknown) { super(message, { cause }); this.name = 'AppError'; }
}
class Wrapped extends Error {
  code = 'W';
  constructor(cause: Error) { super('wrapped', { cause }); }
}
class Deeper extends Wrapped {}
export function print(): void {
  const inner = new TypeError('inner');
  console.log(new AppError('outer', inner));
  console.log(new AppError('alone'));
  console.log(new Wrapped(new AppError('mid', 'text')));
  const d = new Deeper(inner);
  console.log(d.cause === inner, d.code, String(d));
  console.log({ d });
  try { throw new AppError('thrown', inner); }
  catch (e) {
    console.log(e);
    console.log((e as Error).cause === inner, e instanceof Error && e.cause instanceof TypeError);
    if (e instanceof AppError) console.log(e.cause instanceof Error ? e.cause.message : 'none');
  }
}
`, ['print']));

test('a shorthand cause', t => comparePrinted(t, `
export function print(): void {
  const cause = new Error('c');
  const e = new Error('m', { cause });
  console.log(e.message, e.cause === cause);
  try { throw e; } catch (error) {
    const wrapped = new TypeError('w', { cause: error });
    console.log(wrapped.cause === e);
  }
}
`, ['print']));

test('JSON.stringify of a circular structure throws a catchable TypeError', t => compareStrings(t, `
interface Tree { name: string; children: Tree[]; byKey: Record<string, Tree>; parent?: Tree }
interface Link { next?: Link; v: number }
function leaf(name: string): Tree { return { name, children: [], byKey: {} }; }
function write(x: Link): string { return JSON.stringify(x); }
export function acyclic(): string {
  const root = leaf('root');
  root.children.push(leaf('a'), leaf('b'));
  root.byKey['x'] = root.children[0]!;
  return JSON.stringify(root) + JSON.stringify([root], null, 2);
}
export function direct(): string {
  const a: Link = { v: 1 };
  a.next = a;
  try { return JSON.stringify(a); } catch (e) { return String(e instanceof TypeError) + (e as Error).message; }
}
export function paths(): string {
  let out = '';
  const viaArray = leaf('r');
  viaArray.children.push(leaf('c'));
  viaArray.children[0]!.children.push(viaArray);
  try { out += JSON.stringify(viaArray); } catch (e) { out += (e as Error).message; }
  const viaDict = leaf('r');
  viaDict.byKey['k'] = leaf('v');
  viaDict.byKey['k']!.parent = viaDict;
  try { out += JSON.stringify([viaDict], null, 2); } catch (e) { out += (e as Error).name + (e as Error).message; }
  return out;
}
export function long(): string {
  const chain: Link = { v: 1 };
  let tail = chain;
  for (let i = 2; i < 8; i++) { const n: Link = { v: i }; tail.next = n; tail = n; }
  let out = write(chain);
  tail.next = chain.next!;
  try { write(chain); } catch (e) { out += (e as Error).message; }
  tail.next = tail;
  try { write(chain); } catch (e) { out += (e as Error).message; }
  return out + JSON.stringify(leaf('after'));
}
`, ['acyclic', 'direct', 'paths', 'long']));

test('a failed non-null assertion continues or throws as JavaScript does', t => compareAwaited(t, `
interface Item { name: string }
const items: Item[] = [{ name: 'a' }];
function first(i: number): string { return items[i]!.name; }
class Box { get(map: Map<string, Item>, key: string): number { return map.get(key)!.name.length; } }
export function caught(): string {
  let out = '';
  try { out += first(0); out += first(3); }
  catch (e) { out += (e as Error).name + (e as Error).message; }
  try { new Box().get(new Map(), 'k'); }
  catch (e) { out += (e as Error).message; }
  return out;
}
export function text(): string {
  const values: number[] = [1];
  const n = values[0]!;
  let out = '';
  try {
    out = String(values[1]!) + ('v:' + values[4]!) + (n + values[9]!) + (values[2]! > 1);
  } catch { out = 'caught'; }
  return out;
}
export async function rejected(): Promise<string> {
  const run = async (i: number): Promise<string> => items[i]!.name;
  let out = await run(0);
  await run(5).catch((e: unknown) => { out += (e as Error).message; });
  return out;
}
`, ['caught', 'text', 'rejected']));

test('console output of dynamically typed values, and of errors they hold', t => comparePrinted(t, `
import { inspect, format } from 'node:util';
class HttpError extends Error {
  constructor(status: number) { super('http ' + status); }
}
interface Result { ok: boolean; data: unknown; errors: unknown[] }
export function errors(): void {
  const held: unknown[] = [];
  try { throw new HttpError(404); } catch (e) { held.push(e); }
  try { throw new TypeError('bad'); } catch (e) { held.push(e); }
  try { throw 'text reason'; } catch (e) { held.push(e); }
  try { throw { code: 3 }; } catch (e) { held.push(e); }
  const result: Result = { ok: false, data: JSON.parse('[1,{"x":null}]'), errors: held };
  console.log(result);
  console.error('result', result);
  console.log(inspect(result, { compact: false }));
  console.log(format('%o', result.data));
  console.group('g');
  console.log(result.data);
  console.groupEnd();
  console.dir(result.data, { depth: 0 });
  try { throw new TypeError('boom'); } catch (error) {
    console.log({ error });
    console.log([error]);
    const r: { error: unknown; code: number } = { error, code: 1 };
    console.log('failed', r);
  }
}
export function values(): void {
  const a: unknown[] = [1, 'x', { k: [2] }, null, undefined, true];
  console.log(a);
  console.log(a[2]);
  const cyclic: Record<string, unknown> = { a: 1 };
  cyclic['self'] = cyclic;
  console.log(cyclic);
  const deep: unknown = JSON.parse('{"l1":{"l2":{"l3":{"l4":{}}}},"10":1,"2":[1,[2,[3,[4]]]],"name":"x"}');
  console.log(deep);
  const long: unknown = JSON.parse('[' + '1,'.repeat(120) + '2]');
  console.log(long);
  console.log('%s|%d|%i|%j', deep, long, 'x', deep);
  const text: unknown = 'plain';
  const wide: unknown = JSON.parse('["é日本","ab\\\\nc"]');
  console.log(text, 'é日本', wide);
}
export async function settled(): Promise<void> {
  const results = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('no')), Promise.reject('plain')]);
  console.log(results);
  for (const item of results) {
    console.log(item);
    if (item.status === 'rejected') console.log(item.reason);
  }
}
`, ['errors', 'values', 'settled']));

test('console methods passed as callbacks', t => comparePrinted(t, `
export async function print(): Promise<void> {
  [1, 2].forEach(console.log);
  new Map([['k', 1]]).forEach(console.log);
  new Set(['s']).forEach(console.info);
  await Promise.resolve(3).then(console.log);
  await Promise.reject(new TypeError('x')).catch(console.error);
  await Promise.reject('s').then(undefined, console.warn);
}
`, ['print']));

test('ErrorOptions passed on to the Error constructor', t => comparePrinted(t, `
class AppError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'AppError'; }
}
class Deeper extends AppError {
  constructor(options?: ErrorOptions) { super('deep', options); }
}
function make(message: string, options?: ErrorOptions): AppError { return new AppError(message, options); }
export function print(): void {
  const root = new TypeError('root');
  console.log(new AppError('a'));
  console.log(new AppError('b', { cause: root }));
  console.log(new AppError('u', {}));
  console.log(make('m', { cause: undefined }));
  console.log(make('n', { cause: 42 }));
  console.log(new Deeper());
  console.log(new Deeper({ cause: root }));
  const e = new AppError('c', { cause: 'text' });
  console.log(e.cause, e.message);
}
`, ['print']));

test('ErrorOptions used other than passed on fails closed', t => rejects(t, [['printed', `
class AppError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); console.log(options); }
}
export function main(): string { return new AppError('x').message; }
`, /ErrorOptions can only be passed on/u]]));

test('the cause and errors an error was made with are its own properties', async t => {
  await compareStrings(t, `
export function given(): string {
  const e = new Error('x', { cause: undefined });
  const f = new Error('y');
  const g = (c?: Error): string => { const made = new Error('x', { cause: c }); return String('cause' in made) + Object.hasOwn(made, 'cause'); };
  return [String('cause' in e), Object.hasOwn(e, 'cause'), 'cause' in f, Object.hasOwn(f, 'cause'), g(), g(new Error('q'))].join();
}
function read(cause: unknown): string {
  let out = '';
  try { throw new Error('x', { cause }); } catch (e: any) {
    for (const k of ['cause', 'errors', 'name', 'zz']) out += String(k in e) + Object.hasOwn(e, k) + String(e[k]) + ';';
  }
  return out;
}
export function dynamic(): string {
  return [read(undefined), read(null), read(1), read('s'), read(new TypeError('in'))].join('|');
}
export function aggregate(): string {
  try { throw new AggregateError([new Error('q')], 'm'); } catch (e: any) {
    return String('errors' in e) + Object.hasOwn(e, 'errors') + e.errors.length + ('cause' in e);
  }
}
`, ['given', 'dynamic', 'aggregate']);
});
