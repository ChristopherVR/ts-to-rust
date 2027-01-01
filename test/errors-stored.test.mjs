// Caught values that are kept (`last = e`, `lastError = e as Error`), passed on as Errors, and
// the operations on an `Error | undefined`.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a caught value only Errors can reach is kept and passed on as an Error', async t => {
  await compareStrings(t, `
function fail(n: number): number { if (n < 2) throw new RangeError('try ' + n); return n; }
function show(e: Error): string { return e.name + ':' + e.message; }
class HttpError extends Error {
  constructor(readonly status: number) { super('http ' + status); this.name = 'HttpError'; }
}
function request(n: number): void { if (n) throw new HttpError(n); throw new Error('zero'); }
function keep(): Error | undefined {
  let last: Error | undefined = undefined;
  for (const n of [0, 404]) {
    try { request(n); } catch (e: any) { last = e; }
  }
  return last;
}
interface Outcome { ok: boolean; error: Error | undefined }
function attempt(n: number): Outcome {
  try { if (n) throw new TypeError('bad ' + n); return { ok: true, error: undefined }; }
  catch (e) { return { ok: false, error: e as Error }; }
}
export function stored(): string {
  let last: Error | undefined;
  const all: Error[] = [];
  let out = '';
  for (let i = 0; i < 4; i++) {
    try { out += fail(i); } catch (e) {
      last = e as Error;
      all.push(e as Error);
      out += show(e as Error);
      const kept = e as Error;
      out += show(kept) + (kept === last) + (all[all.length - 1] === e);
    }
  }
  if (last) out += last.message + last.name;
  out += last?.message;
  return out + all.map(e => e.message).join('|') + (all[0] === all[1]);
}
export function classes(): string {
  const last = keep();
  if (last === undefined) return 'none';
  let extra = '';
  if (last instanceof HttpError) extra = String(last.status);
  return last.message + last.name + extra + String(last);
}
export function results(): string {
  const a = attempt(0);
  const b = attempt(2);
  return \`\${a.ok} \${b.ok} \${b.error?.message} \${b.error?.name} \${String(a.error)} \${a.error?.message}\`;
}
export function causes(): string {
  const local = new Error('outer', { cause: new Error('inner') });
  const first = (local.cause as Error).message;
  try {
    try { throw new Error('a'); } catch (e) { throw new Error('wrapped', { cause: e }); }
  } catch (e) {
    const wrapped = e as Error;
    return first + wrapped.message + String(wrapped.cause) + (wrapped.cause as Error).message;
  }
}
export function rethrown(): string {
  let last: Error | undefined;
  for (let i = 0; i < 4; i++) {
    try { fail(i); break; } catch (e) { last = e as Error; }
  }
  try { if (last) throw last; } catch (e) { return String(e) + (e === last); }
  return 'none';
}
`, ['stored', 'classes', 'results', 'causes', 'rethrown']);
});

test('the operations of an Error that may be missing', async t => {
  await compareStrings(t, `
class Coded extends Error { code = 7; }
function make(n: number): Error | undefined { return n > 0 ? new Error('m' + n) : undefined; }
function coded(n: number): Error | undefined { return n > 0 ? new Coded('c') : undefined; }
function nullable(n: number): Error | null { return n > 0 ? new TypeError('t') : null; }
export function read(): string {
  const x = make(1);
  const y = make(0);
  const z = nullable(0);
  return [String(x?.message), String(y?.message), String(x?.name), String(x), String(y), String(z), \`\${x}\`, 'v' + z,
    String(x instanceof Error), String(y instanceof Error)].join();
}
export function narrowed(): string {
  const x = coded(1);
  if (x === undefined) return 'none';
  if (x instanceof Coded) return String(x.code);
  return x.message;
}
`, ['read', 'narrowed']);
});

test('a local declared unknown keeps whatever was caught', async t => {
  await compareStrings(t, `
function fail(n: number): number { if (n < 2) throw new RangeError('try ' + n); if (n === 2) throw 'text'; return n; }
function caughtLater(n: number): string {
  let caught: unknown = null;
  const handle = (): string => String(caught);
  try { if (n) throw new Error('n' + n); } catch (e) { caught = e; }
  return handle();
}
export function retries(): string {
  let out = '';
  for (let start = 0; start < 4; start++) {
    let last: unknown = undefined;
    for (let i = start; i < 3; i++) {
      try { fail(i); break; } catch (e) { last = e; }
    }
    out += String(last) + typeof last + (last instanceof Error) + (last instanceof RangeError) + (last === undefined) + ';';
    if (last instanceof Error) out += last.message + last.name;
    if (typeof last === 'string') out += last.toUpperCase();
    try { if (last !== undefined) throw last; } catch (again) { out += String(again) + (again === last); }
  }
  return out;
}
export function captured(): string { return caughtLater(0) + caughtLater(1); }
`, ['retries', 'captured']);
});

test('a kept Error whose clause other values can reach reads only what is there', async t => {
  await compareStrings(t, `
class HttpError extends Error { constructor(readonly status: number) { super('s' + status); this.name = 'HttpError'; } }
function call(op: () => number): number {
  let lastError: Error | undefined;
  for (let i = 0; i < 3; i++) {
    try { return op(); } catch (e) { lastError = e as Error; }
  }
  throw lastError;
}
function describe(op: () => number): string {
  let lastError: Error | undefined;
  try { op(); } catch (e) { lastError = e as Error; }
  if (lastError) return \`\${lastError.message}|\${lastError.name}|\${String(lastError)}|\${lastError instanceof TypeError}\`;
  return 'ok';
}
export function rethrows(): string {
  let n = 0;
  let out = '';
  try { call(() => { throw new HttpError(500 + n++); }); } catch (e) { out += String(e) + (e instanceof HttpError ? e.status : ''); }
  try { call(() => { throw 'primitive'; }); } catch (e) { out += String(e) + typeof e; }
  return out + call(() => 5);
}
export function reads(): string {
  return describe(() => { throw new TypeError('t'); }) + describe(() => { throw 'str'; })
    + describe(() => { throw { message: 'data' }; }) + describe(() => 1);
}
`, ['rethrows', 'reads']);
});

test('a kept Error that may be something else cannot be used as an Error', t => rejects(t, [
  ['passed on as an Error', `
function show(e: Error): string { return e.message; }
export function g(op: () => number): string {
  let last: Error | undefined;
  try { op(); } catch (e) { last = e as Error; }
  return last ? show(last) : '';
}`, /caught error can only be used/u],
  ['its message stored as a string', `
export function g(op: () => number): string {
  let last: Error | undefined;
  try { op(); } catch (e) { last = e as Error; }
  const text: string = last ? last.message : '';
  return text;
}`, /./u],
]));

// The frames of a stack differ (docs/language/errors.md): the header is Node.js's.
test('reading an Error stack gives the header Node.js gives', async t => {
  await compareStrings(t, `
function header(stack: string | undefined): string { return stack === undefined ? 'none' : stack.split('\\n')[0]!; }
export function property(): string { const e = new Error('x'); return header(e.stack); }
export function element(): string { const e = new TypeError('x'); return typeof e['stack'] + header(e['stack']); }
export function destructured(): string { const { stack } = new RangeError('x'); return typeof stack + header(stack); }
export function narrowed(): string {
  try { throw new Error('x'); } catch (e) { return e instanceof Error ? header(e.stack) : ''; }
}
export function anyBinding(): string {
  try { throw new Error('x'); } catch (e: any) { return typeof e.stack; }
}
`, ['property', 'element', 'destructured', 'narrowed', 'anyBinding']);
});

test('a class may declare its own stack property', async t => {
  await compareStrings(t, `
class Queue { stack: number[] = [1, 2]; }
export function run(): string { const q = new Queue(); q.stack.push(3); return q.stack.join(); }
`, ['run']);
});

test('assigning the name and message of an Error changes it for every reference', async t => {
  await compareStrings(t, `
class AppError extends Error {}
class HttpError extends Error { constructor(m: string) { super(m); this.name = 'HttpError'; } }
function make(): Error { return new Error('boom'); }
function load(kind: number): void { if (kind) throw new HttpError('h'); throw new Error('p'); }
export function builtIn(): string {
  const e = make();
  const f = e;
  const list = [e];
  e.name = 'AbortError';
  e.message += ' (again)';
  let out = f.name + '|' + f.message + '|' + String(list[0]) + (e instanceof TypeError) + JSON.stringify(e);
  try { throw e; } catch (x) {
    if (x instanceof Error) { x.message = \`ctx: \${x.message}\`; out += String(x); }
    out += (x as Error).message + e.message + (x === e);
  }
  const t = new TypeError('tt');
  t.name = 'Custom';
  return out + String(t) + (t instanceof TypeError) + t.constructor.name + Object.keys(t).join() + Object.hasOwn(t, 'name');
}
export function classes(): string {
  let out = '';
  for (const k of [0, 1]) {
    try { load(k); } catch (e) {
      if (e instanceof Error) { e.message = 'm ' + e.message; e.name = e.name + '!'; out += String(e) + e.message + e.name; }
    }
  }
  return out;
}
export function copies(): string {
  const a = new Error('x');
  const b = a;
  b.message = 'y';
  return a.message;
}
export function constructors(): string {
  const t = new TypeError('tt');
  const errs: Error[] = [new AppError('a'), t];
  let out = t.constructor.name + errs.map(e => e.constructor.name).join();
  try { throw new RangeError('r'); } catch (e) {
    if (e instanceof Error) out += e.constructor.name + String(e.constructor === RangeError);
  }
  return out;
}
`, ['builtIn', 'classes', 'copies', 'constructors']);
});

test('an Error write that may reach a value that is not an Error fails at conversion', t => rejects(t, [
  ['an asserted caught value', `
export function g(op: () => number): string {
  try { op(); } catch (e) { (e as Error).message = 'x'; return String(e); }
  return '';
}`, /may not be an Error/u],
]));

test('custom error class boilerplate', async t => {
  await compareStrings(t, `
/// <reference path="./globals.d.ts" />
class Base extends Error {
  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
class NotFound extends Base {}
class Timeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
// (A class naming itself is renamed by esbuild, which builds Node's side: no \`name\` of it here.)
class Leaf extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Leaf';
    Object.setPrototypeOf(this, Leaf.prototype);
  }
}
function show(e: Error): string { return String(e); }
export function names(): string {
  const a = new NotFound('x');
  const b = new Leaf('y');
  return a.name + a.message + String(a) + a.constructor.name + b.name + (a instanceof NotFound) + (a instanceof Base)
    + (b instanceof Leaf) + new Timeout('t').name + String(new Timeout('u'));
}
export function conversions(): string {
  const a = new NotFound('n');
  const list = [new Leaf('l')];
  const missing: Leaf | undefined = list.length > 5 ? list[0] : undefined;
  const present: Leaf | undefined = list[0];
  return String(a) + \`\${a}\` + 'v:' + a + show(a) + String(list[0]) + list.map(String).join() + String(missing) + String(present);
}
`, ['names', 'conversions'], {
    'globals.d.ts': 'interface ErrorConstructor { captureStackTrace?(target: object, constructorOpt?: Function): void }\n',
  });
});

test('a prototype reset that would change the class of an object fails at conversion', t => rejects(t, [
  ['a base class prototype', `
class Base extends Error { constructor(m: string) { super(m); Object.setPrototypeOf(this, Base.prototype); } }
class Sub extends Base {}
export function g(): string { return String(new Sub('x') instanceof Sub); }`, /would change/u],
]));

test('non-null assertions inside try where the value is there or computes as undefined does', async t => {
  await compareStrings(t, `
function proven(xs: number[], grid: string[][]): string {
  try {
    let total = 0;
    for (let i = 0; i < xs.length; i++) { const x = xs[i]!; total += x; }
    for (let i = xs.length - 1; i >= 0; i--) total += xs[i]!;
    if (xs.length > 1) total += xs[1]! + xs[xs.length - 1]!;
    let text = '';
    for (let y = 0; y < grid.length; y++) for (let x = 0; x < grid[y]!.length; x++) text += grid[y]![x]!;
    return total + text;
  } catch (e) { return 'caught'; }
}
function guarded(m: Map<string, number>, k: string): string {
  let out = '';
  try {
    if (m.has(k)) { const v = m.get(k)!; return 'v' + v; }
    if (!m.has('z')) return 'none';
    const z = m.get('z')!;
    out = 'z' + z;
  } catch (e) { out = 'caught'; }
  return out;
}
function missing(xs: number[], words: string[]): string {
  let out = '';
  try {
    const a = xs[7]! + 1, b = xs[7]! * 2, c = -xs[7]!, d = Math.max(xs[7]!, 3);
    const less = xs[7]! < 3, more = xs[7]! >= 3, same = xs[7]! === 3, not = xs[7]! !== 3;
    let e = 10; e += xs[7]!;
    const f = 'w' + words[9]! + \`\${xs[9]!}\` + String(words[4]!) + words[0]!;
    out = [a, b, c, d, less, more, same, not, e].join() + f;
  } catch (e) { out = 'caught'; }
  return out;
}
export function values(): string {
  const m = new Map<string, number>([['a', 1], ['z', 2]]);
  return proven([1, 2, 3], [['a', 'b'], ['c']]) + proven([], []) + guarded(m, 'a') + guarded(m, 'b') + guarded(new Map(), 'q')
    + missing([1], ['q']);
}
`, ['values']);
});

test('spreading a missing value inside try throws what a catch clause sees', t => compareStrings(t, `
interface Trial { side: string; issues: string[]; faulty?: Set<string>; more?: string[] | null }
function trial(side: string): Trial { return side === 'mine' ? { side, issues: ['x'], faulty: new Set(['a', 'b']) } : { side, issues: [], more: side === 'n' ? null : ['m'] }; }
function all(sides: string[]): string {
  try {
    const trials = sides.map(side => { const t = trial(side); return t.issues.length ? t.faulty : undefined; });
    if (trials.every(f => f?.size)) return [...new Set(trials.flatMap(faulty => [...faulty!]))].join();
    return 'then ' + trials.flatMap(faulty => ['-', ...faulty!]).join();
  } catch (error) { return error instanceof Error ? error.name + ': ' + error.message : 'other'; }
}
function field(t: Trial): string {
  try { const head = t.side; return [head, ...t.more!, 'end'].join(); } catch (error) { return String(error); }
}
function deep(list: number[] | null | undefined): number[] { return [0, ...list!]; }
function caught(list: number[] | null | undefined): string { try { return deep(list).join(); } catch { return 'caught'; } }
export function main(): string {
  return [all(['mine']), all(['mine', 'theirs']), all([]), field(trial('n')), field(trial('o')), field(trial('mine')), caught([1]), caught(null), caught(undefined)].join(' | ');
}
`, ['main']));

test('non-null assertions inside try that a catch clause could tell apart fail at conversion', t => rejects(t, [
  ['an entry deleted after the test', `
export function g(): string { const m = new Map([['a', 1]]); try { if (m.has('a')) { m.delete('a'); const v = m.get('a')!; return 'v' + v; } return ''; } catch { return 'c'; } }`, /non-null assertion inside a try/u],
  ['an entry a call may delete', `
const m = new Map([['a', 1]]);
function drop(): void { m.clear(); }
export function g(): string { try { if (m.has('a')) { drop(); const v = m.get('a')!; return 'v' + v; } return ''; } catch { return 'c'; } }`, /non-null assertion inside a try/u],
  ['an array shortened in the loop', `
export function g(): string { const xs = [1, 2, 3]; try { let t = ''; for (let i = 0; i < xs.length; i++) { xs.pop(); const x = xs[i]!; t += x; } return t; } catch { return 'c'; } }`, /non-null assertion inside a try/u],
  ['a value stored where undefined would be kept', `
export function g(): string { const xs = [1]; try { const v = xs[5]!; return 'v' + (v + 1); } catch { return 'c'; } }`, /non-null assertion inside a try/u],
  ['elements that may be null', `
export function g(): string { const xs: (number | null)[] = [null]; try { return String(xs[0]! * 2); } catch { return 'c'; } }`, /non-null assertion inside a try/u],
]));

test('reads of errors asserted as a built-in subclass, and of the error a call gives', async t => {
  await compareStrings(t, `
function toError(v: unknown): Error { return v instanceof Error ? v : new Error(String(v)); }
async function later(v: unknown): Promise<Error> { return toError(v); }
export function asserted(): string {
  let out = '';
  for (const k of [0, 1, 2]) {
    try { if (k === 0) throw new Error('p'); if (k === 1) throw new RangeError('r'); throw new SyntaxError('s'); }
    catch (e) {
      out += (e as TypeError).name + (e as RangeError).message + String(e as SyntaxError) + (e as URIError).name.length;
      const r = e as RangeError; out += r.name;
      if ((e as RangeError).message === 'r') out += 'R';
    }
  }
  return out;
}
export async function results(): Promise<string> {
  let out = '';
  for (const k of [0, 1]) {
    try { if (k) throw new RangeError('r'); throw 'plain'; } catch (e) {
      out += toError(e).message + toError(e).name + (await later(e)).message + (k ? toError(e) : new TypeError('t')).name
        + toError(e).message.length;
    }
  }
  return out;
}
`, ['asserted', 'results'], undefined, ['results']);
});

test('a member read of a call that only claims an Error fails at conversion', t => rejects(t, [
  ['a returned assertion', `
function lie(v: unknown): Error { return v as Error; }
export function g(): string { try { throw 'c'; } catch (e) { return String(lie(e).message); } }`, /unsupported expression/u],
]));

test('a value claimed to be an Error where others are thrown fails at conversion', t => rejects(t, [
  ['a claim that is returned', `
function lie(v: unknown): Error { return v as Error; }
export function g(): string { try { throw 'c'; } catch (e) { const x = lie(e); return String(x.message); } }`, /may not be an Error/u],
  ['the errors of an AggregateError asserted', `
export function g(): string { const e = new AggregateError(['s'], 'm'); const xs = e.errors as Error[]; return xs.map(x => String(x.message)).join(); }`, /need not be Errors/u],
  ['a callback claiming its elements', `
export function g(): string { const e = new AggregateError(['s'], 'm'); return e.errors.map((x: Error) => String(x.message)).join(); }`, /need not be Errors/u],
]));

test('the same claims are exact where only Errors are thrown', async t => {
  await compareStrings(t, `
function claim(v: unknown): Error { return v as Error; }
export function kept(): string { try { throw new TypeError('c'); } catch (e) { const x = claim(e); return x.message + x.name; } }
export function listed(): string { const e = new AggregateError([new Error('p'), new RangeError('q')], 'm'); const xs = e.errors as Error[]; return xs.map(x => x.message + x.name).join(); }
`, ['kept', 'listed']);
});
