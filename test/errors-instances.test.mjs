import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';
import { matchesNode } from './support/interop.mjs';

test('objects of classes not extending Error can be thrown and caught', async t => {
  await compareStrings(t, `
class HttpFailure {
  constructor(public status: number, public detail: string) {}
  describe(): string { return this.status + ' ' + this.detail; }
}
class NotFound extends HttpFailure {
  constructor(public path: string) { super(404, 'missing'); }
}
class Other { tag = 'other'; }
class Plain {}

function fetchPage(path: string): string {
  if (path === '/') return 'home';
  if (path === '/admin') throw new HttpFailure(403, 'forbidden');
  if (path === '/other') throw new Other();
  if (path === '/plain') throw new Plain();
  throw new NotFound(path);
}

function describe(path: string): string {
  try {
    return fetchPage(path);
  } catch (e) {
    const kinds = [typeof e, String(e instanceof Error), String(e instanceof HttpFailure),
      String(e instanceof NotFound), String(e instanceof Other), String(Error.isError(e)), String(e), \`\${e}\`, '' + e];
    if (e instanceof NotFound) return kinds.join(',') + ':' + e.path + ':' + e.describe();
    if (e instanceof HttpFailure) return kinds.join(',') + ':' + e.describe();
    if (e instanceof Other) return kinds.join(',') + ':' + e.tag;
    return kinds.join(',');
  }
}

export function caught(): string {
  return ['/', '/admin', '/missing', '/other', '/plain'].map(describe).join(' | ');
}

export function identity(): string {
  const failure = new HttpFailure(500, 'boom');
  const results: string[] = [];
  try {
    throw failure;
  } catch (e) {
    results.push(String(e === failure), String(e === new HttpFailure(500, 'boom')), String(e !== failure));
    if (e instanceof HttpFailure) {
      e.detail = 'changed';
      e.status += 1;
    }
  }
  results.push(failure.describe());
  try {
    try {
      throw failure;
    } catch (e) {
      throw e;
    }
  } catch (e) {
    results.push(String(e === failure));
  }
  return results.join(',');
}

export function finallyAndUnknown(): string {
  let log = '';
  function run(n: number): number {
    try {
      if (n > 1) throw new HttpFailure(n, 'big');
      return n;
    } finally {
      log += 'f' + n;
    }
  }
  for (const n of [1, 2]) {
    try {
      log += run(n);
    } catch (e: unknown) {
      log += e instanceof HttpFailure ? ':' + e.status : ':?';
      log += typeof e === 'object' ? 'o' : 'x';
    }
  }
  return log;
}

class AppError extends Error {
  constructor(message: string, public code: number) { super(message); this.name = 'AppError'; }
}

function mixed(n: number): string {
  if (n === 0) throw new AppError('app', 7);
  if (n === 1) throw new TypeError('type');
  if (n === 2) throw new Other();
  if (n === 3) throw 'text';
  return 'ok';
}

export function mixedReasons(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4]) {
    try {
      out.push(mixed(n));
    } catch (e) {
      const text = e instanceof Error ? e.name + '/' + e.message : String(e);
      const extra = e instanceof AppError ? e.code : e instanceof Other ? e.tag : typeof e;
      out.push(text + '/' + extra + '/' + String(e instanceof TypeError));
    }
  }
  return out.join(' ');
}
`, ['caught', 'identity', 'finallyAndUnknown', 'mixedReasons']);
});

test('promises reject with objects of classes not extending Error', async t => {
  await compareAwaited(t, `
class Refusal {
  constructor(public code: number) {}
}

async function attempt(n: number): Promise<number> {
  if (n % 2) throw new Refusal(n);
  return n;
}

export async function rejections(): Promise<string> {
  const out: string[] = [];
  for (const n of [1, 2, 3]) {
    try {
      out.push(String(await attempt(n)));
    } catch (e) {
      out.push(e instanceof Refusal ? 'refused ' + e.code : 'other');
    }
  }
  const reason = new Refusal(7);
  await Promise.reject(reason).catch((e: unknown) => {
    out.push(String(e === reason), String(e instanceof Refusal), String(e instanceof Error));
  });
  await new Promise<void>((_, reject) => reject(new Refusal(9))).catch((e: unknown) => {
    out.push(e instanceof Refusal ? 'executor ' + e.code : 'other');
  });
  return out.join(',');
}
`, ['rejections']);
});

test('reads of a caught value that is not narrowed dispatch over the thrown classes', async t => {
  await compareAwaited(t, `
class HttpFailure {
  extra?: string;
  constructor(public status: number, public detail: string) {}
  get shout(): string { return this.detail.toUpperCase(); }
}
class NotFound extends HttpFailure {
  tag = 'nf';
  constructor(public path: string) { super(404, 'missing'); }
}
class Failure { constructor(public message: string, public code: number) {} }
class Plain {}

function fetchPage(path: string): string {
  if (path === '/') return 'home';
  if (path === '/admin') throw new HttpFailure(403, 'forbidden');
  if (path === '/failure') throw new Failure('boom', 7);
  if (path === '/plain') throw new Plain();
  if (path === '/error') throw new TypeError('bad');
  if (path === '/data') throw { status: 1, detail: 'data' };
  if (path === '/null') throw null;
  if (path === '/text') throw 'text';
  throw new NotFound(path);
}

const paths = ['/', '/admin', '/failure', '/plain', '/error', '/data', '/null', '/text', '/x'];

export function reads(): string {
  const out: string[] = [];
  for (const p of paths) {
    try {
      out.push(fetchPage(p));
    } catch (e: any) {
      out.push(String(e?.status), String(e?.detail), String(e?.path), String(e?.shout), String(e?.tag),
        String(e?.message), String(e?.code), String(e?.extra), \`\${e?.['status']}\`);
    }
  }
  return out.join(',');
}

export function asserted(): string {
  const out: string[] = [];
  for (const p of paths.filter(p => p !== '/null')) {
    try {
      fetchPage(p);
    } catch (e) {
      const message: unknown = (e as Error).message;
      out.push(String(message), typeof message, String((e as Error).name), String((e as { status: number }).status),
        \`\${(e as Error).message}!\`, String(JSON.stringify(e)));
    }
  }
  return out.join(',');
}

export function enumerated(): string {
  const out: string[] = [];
  for (const p of paths.filter(p => p !== '/null')) {
    try {
      fetchPage(p);
    } catch (e: any) {
      out.push(JSON.stringify(Object.keys(e)), JSON.stringify(Object.entries(e)), String(Object.hasOwn(e, 'status')),
        String(Array.isArray(e)), String(e == null));
    }
  }
  return out.join(' ');
}

export function live(): string {
  const failure = new HttpFailure(500, 'before');
  try {
    throw failure;
  } catch (e: any) {
    failure.detail = 'after';
    return String(e.detail) + ' ' + String(e.shout) + ' ' + JSON.stringify(e);
  }
}

export async function rejected(): Promise<string> {
  const out: string[] = [await Promise.reject(new Failure('r', 3)).catch((e: any) => String(e.code) + String(e.message))];
  const results = await Promise.allSettled([Promise.reject(new NotFound('/r')), Promise.reject(new Plain())]);
  for (const r of results) if (r.status === 'rejected') out.push(String(r.reason.path), JSON.stringify(r.reason));
  return out.join(',');
}
`, ['reads', 'asserted', 'enumerated', 'live', 'rejected']);
});

test('reads of a caught value that is not narrowed see Error subclass fields', async t => {
  await compareStrings(t, `
class AppError extends Error {
  constructor(message: string, public code: number) { super(message); this.name = 'AppError'; }
}
class Failure { constructor(public code: number) {} }

function fail(n: number): string {
  if (n === 0) throw new AppError('app', 9);
  if (n === 1) throw new Failure(5);
  if (n === 2) throw new RangeError('range');
  return 'ok';
}

export function reads(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      out.push(String(e.code), String(e.message), String(e.name));
    }
  }
  return out.join(',');
}
`, ['reads']);
});

test('thrown objects of classes converting themselves convert as in JavaScript', async t => {
  await compareAwaited(t, `
class Named { constructor(public label: string) {} toString(): string { return 'Named(' + this.label + ')'; } }
class Valued { valueOf(): number { return 42; } }
class Prim { [Symbol.toPrimitive](hint: string): string { return 'prim:' + hint; } }
class Tagged { get [Symbol.toStringTag](): string { return 'Tagged'; } }
class Sub extends Named { constructor() { super('sub'); } }
class Plain { x = 1; }

function fail(n: number): string {
  if (n === 0) throw new Named('a');
  if (n === 1) throw new Valued();
  if (n === 2) throw new Prim();
  if (n === 3) throw new Tagged();
  if (n === 4) throw new Sub();
  if (n === 5) throw new Plain();
  if (n === 6) throw new Error('err');
  if (n === 7) throw 'str';
  return 'ok';
}

export function converted(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    try {
      out.push(fail(n));
    } catch (e) {
      out.push(String(e), \`\${e}\`, '' + e, e + '!');
      if (e instanceof Named) out.push(String(e), \`[\${e}]\`);
    }
  }
  return out.join('|');
}

export function live(): string {
  const named = new Named('before');
  try {
    throw named;
  } catch (e) {
    named.label = 'after';
    return String(e);
  }
}

export async function rejected(): Promise<string> {
  const out: string[] = [];
  await Promise.reject(new Named('r')).catch((e: unknown) => { out.push(String(e)); });
  const [r] = await Promise.allSettled([Promise.reject(new Prim())]);
  if (r && r.status === 'rejected') out.push(String(r.reason));
  return out.join(',');
}
`, ['converted', 'live', 'rejected']);
});

test('the own properties of caught Error subclass objects are the ones their constructors define', async t => {
  await compareStrings(t, `
class AppError extends Error {
  constructor(message: string, public code: number) { super(message); this.name = 'AppError'; }
}
class Plain extends Error { detail = 'd'; }
class Named extends Error { override name = 'Named'; extra = 1; }
class Bare extends Error {
  constructor() { super(); this.message = 'bare'; this.name = 'Bare'; }
}
class Deep extends AppError { level = 2; constructor() { super('deep', 3); this.message = 'changed'; } }

function fail(n: number): string {
  if (n === 0) throw new AppError('app', 9);
  if (n === 1) throw new Plain('p');
  if (n === 2) throw 'text';
  if (n === 3) throw new RangeError('r');
  if (n === 4) throw new Named('n');
  if (n === 5) throw new Bare();
  if (n === 7) throw new Deep();
  if (n === 8) throw { a: 1 };
  return 'ok';
}

export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      out.push(JSON.stringify(e), JSON.stringify(Object.keys(e)), JSON.stringify(Object.values(e)), String(Object.hasOwn(e, 'stack')),
        String(Object.hasOwn(e, 'cause')), String(Object.hasOwn(e, 'name')));
    }
  }
  return out.join(' ');
}
`, ['run']);
});

test('caught Error subclass objects enumerate beside thrown objects of other classes', async t => {
  await compareStrings(t, `
class AppError extends Error {
  constructor(message: string, public code: number) { super(message); this.name = 'AppError'; }
}
class Failure { constructor(public status: number) {} }

function fail(n: number): string {
  if (n === 0) throw new AppError('app', 9);
  if (n === 1) throw new Failure(4);
  if (n === 2) throw new Error('plain');
  return 'ok';
}

export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3]) {
    try {
      out.push(fail(n));
    } catch (e) {
      out.push(JSON.stringify(e), JSON.stringify(Object.entries(e as any)));
    }
  }
  return out.join(' ');
}
`, ['run']);
});

test('constructor, in and method calls of a caught value that is not narrowed dispatch over the thrown classes', async t => {
  await compareStrings(t, `
class HttpFailure {
  constructor(public status: number, public detail: string) {}
  describe(): string { return this.status + ' ' + this.detail; }
  bump(by: number): void { this.status += by; }
  get shout(): string { return this.detail.toUpperCase(); }
}
class NotFound extends HttpFailure {
  constructor(public path: string) { super(404, 'missing'); }
  override describe(): string { return 'nf ' + this.path; }
}
class Other { tag = 'other'; }
class AppError extends Error {
  constructor(message: string, public code: number) { super(message); this.name = 'AppError'; }
  describe(): string { return 'app ' + this.code; }
}

function fail(n: number): string {
  if (n === 0) throw new HttpFailure(500, 'boom');
  if (n === 1) throw new NotFound('/x');
  if (n === 2) throw new Other();
  if (n === 3) throw new AppError('a', 7);
  if (n === 4) throw new TypeError('t');
  if (n === 5) throw 'text';
  if (n === 6) throw { a: 1 };
  if (n === 7) throw [1, 2];
  if (n === 8) throw 42;
  return 'ok';
}

export function ctor(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      out.push(String(e.constructor.name), String(e.constructor === HttpFailure), String(e.constructor === NotFound),
        String(e.constructor === Object), String(e.constructor === TypeError), String(e.constructor !== Error),
        typeof e === 'object' && e !== null ? [String('detail' in e), String('describe' in e), String('toString' in e), String('message' in e), String('nope' in e)].join('/') : '-');
    }
  }
  return out.join(',');
}

export function calls(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      try {
        out.push(String(e.describe()));
        e.bump(1);
        out.push(String(e.status));
      } catch (inner) {
        out.push(String(inner));
      }
    }
  }
  return out.join(',');
}
`, ['ctor', 'calls']);
});

test('the constructor of a caught value is its class or its built-in constructor', async t => {
  await compareStrings(t, `
class AppError extends Error { constructor(m: string) { super(m); this.name = 'AppError'; } }
function fail(n: number): string {
  if (n === 0) throw new AppError('a');
  if (n === 1) throw new RangeError('r');
  if (n === 2) throw null;
  if (n === 3) throw 1n;
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      try {
        out.push(String(e.constructor.name), String(e.constructor === AppError), String(e.constructor === RangeError), String(e.constructor === Object));
      } catch (inner) {
        out.push(String(inner));
      }
    }
  }
  return out.join(',');
}
`, ['run']);
});

test('method calls of a caught value that is not narrowed fill in optional arguments and evaluate others once', async t => {
  await compareStrings(t, `
class Failure {
  constructor(public code: number) {}
  describe(n?: number, label: string = 'L'): string { return 'x' + this.code + ':' + n + ':' + label; }
  bump(by: number = 1): void { this.code += by; }
}
class Other { tag = 'o'; }
class AppError extends Error { tell(s: string): string { return 'app ' + s + this.message; } }
let log = '';
function next(tag: string): number { log += tag; return log.length; }
function fail(n: number): string {
  if (n === 0) throw new Failure(3);
  if (n === 1) throw new Other();
  if (n === 2) throw null;
  if (n === 3) throw new AppError('m');
  if (n === 4) throw 'text';
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      try { out.push(String(e.describe())); } catch (inner) { out.push(String(inner)); }
      try { out.push(String(e.describe(next('a' + n)))); } catch (inner) { out.push(String(inner)); }
      try { out.push(String(e.describe(next('b' + n), 'q' + next('c' + n)))); } catch (inner) { out.push(String(inner)); }
      try { out.push(String(e.tell('t' + next('d' + n)))); } catch (inner) { out.push(String(inner)); }
      try { e.bump(); out.push(String(e.code)); } catch (inner) { out.push(String(inner)); }
      out.push(log);
    }
  }
  return out.join(',');
}
`, ['run']);
});

test('writes to a caught value that is not narrowed change the thrown object or give an Error a property', async t => {
  await compareStrings(t, `
class Failure {
  code = 1;
  extra = 'e';
  constructor(public detail: string) {}
  get shout(): string { return this.detail; }
}
class AppError extends Error { code = 7; extra = ''; }
function fail(n: number): string {
  if (n === 0) throw new Failure('d');
  if (n === 1) throw new AppError('a');
  if (n === 2) throw new TypeError('t');
  if (n === 3) throw 'text';
  if (n === 4) throw null;
  if (n === 5) throw { code: 0 };
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      try {
        e.code = 2 + n;
        const v = (e.extra = n > 0 ? 'x' : 'y');
        out.push(String(v), String(e.code), String(e.extra), JSON.stringify(e), JSON.stringify(Object.keys(e)),
          String(Object.hasOwn(e, 'extra')), String('code' in e));
      } catch (inner) {
        out.push(String(inner));
      }
    }
  }
  return out.join(',');
}

function inner(n: number): void {
  try {
    if (n) throw new RangeError('r');
    throw new Failure('f');
  } catch (e: any) {
    e.code = 5;
    throw e;
  }
}
export function rethrown(): string {
  const out: string[] = [];
  for (const n of [0, 1]) {
    try {
      inner(n);
    } catch (e: any) {
      out.push(String(e.code), JSON.stringify(e), String(e instanceof RangeError), String(e));
    }
  }
  return out.join(',');
}
`, ['run', 'rethrown']);
});

test('array fields of a caught value that is not narrowed can be read where a copy is not observable', async t => {
  await compareStrings(t, `
class Failure { items: number[] = [1, 2]; names?: string[]; grid = [[1], [2, 3]]; list(): number[] { return this.items; } }
class Other { items = 'abc'; }
function fail(n: number): string {
  if (n === 0) throw new Failure();
  if (n === 1) throw new Other();
  if (n === 2) throw new TypeError('t');
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      try {
        out.push(String(e.items), String(e.items?.length), \`\${e.names}\`, String(JSON.stringify(e.grid)), String(e.items?.[1]),
          String(Array.isArray(e.items)), '' + e.items, String(e.grid?.[1]?.[0]), String(e.list()));
        out.push(String(e.items.length));
      } catch (inner) {
        out.push(String(inner));
      }
    }
  }
  return out.join(',');
}
`, ['run']);
});

test('Object.hasOwn(e, "message") sees whether the Error constructor was given a message', async t => {
  await compareStrings(t, `
class AppError extends Error { code = 1; }
class Maybe extends Error { constructor(m?: string) { super(m); this.name = 'Maybe'; } }
class Deep extends Maybe { level = 2; }
class Other { x = 1; }
function fail(n: number): string {
  if (n === 0) throw new AppError('x');
  if (n === 1) throw new AppError();
  if (n === 2) throw new Maybe();
  if (n === 3) throw new Maybe('');
  if (n === 4) throw new Deep('d');
  if (n === 5) throw new Deep();
  if (n === 6) throw new Other();
  if (n === 7) throw new Error();
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    try {
      out.push(fail(n));
    } catch (e: any) {
      const key = n % 2 ? 'message' : 'stack';
      out.push(String(Object.hasOwn(e, 'message')), String(Object.hasOwn(e, key)), JSON.stringify(e), String(e.message));
    }
  }
  return out.join(',');
}
`, ['run']);
});

test('a read of a caught value every thrown class gives a string can be stored as a string', async t => {
  await compareStrings(t, `
class Failure { constructor(public message: string, public code: number) {} }
class AppError extends Error { constructor(m: string) { super(m); this.name = 'AppError'; } }
class Lazy { get message(): string { return 'lazy'; } }
function fail(n: number): string {
  if (n === 0) throw new Failure('f', 1);
  if (n === 1) throw new AppError('a');
  if (n === 2) throw new TypeError('t');
  if (n === 3) throw new Lazy();
  return 'ok';
}
export function run(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4]) {
    try {
      out.push(fail(n));
    } catch (e) {
      const message: string = (e as Error).message;
      out.push(message.toUpperCase(), String(message.length));
    }
  }
  return out.join(',');
}
`, ['run']);
});

test('reads of thrown objects that cannot be exact fail at conversion', async t => {
  await rejects(t, [
    ['a method read', `
class Failure { describe(): string { return 'x'; } }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { return String(e.describe); }
}
`, /reading describe of a caught value that may be an object of a class with a method of that name is unsupported/u],
    ['a method call with an array argument that has effects', `
class Failure { describe(n: number[]): string { return 'x' + n.length; } }
function next(): number[] { return [1]; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { return String(e.describe(next())); }
}
`, /calling describe of a caught value with an array or collection argument that has effects is unsupported/u],
    ['a write adding a property to an object', `
class Failure { code = 1; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { e.detail = 2; return 'x'; }
}
`, /writing detail of a caught value .* \(an object of Failure would gain a property its class does not declare\)/u],
    ['a write of message', `
class Failure { code = 1; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { e.message = 'changed'; return 'x'; }
}
`, /writing message of a caught value .* \(an Error keeps its own name, message, stack, cause and errors apart/u],
    ['a write of a field holding an array', `
class Failure { items = [1]; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { e.items = 2; return 'x'; }
}
`, /writing items of a caught value .* \(the field of Failure is not a string, number or boolean\)/u],
    ['a computed key', `
class Failure { code = 1; }
export function run(key: string): string {
  try { throw new Failure(); } catch (e: any) { return String(e[key]); }
}
`, /reading properties of a caught value that may be an object of a class not extending Error or a function is unsupported/u],
    ['an array field', `
class Failure { items = [1]; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { const items: unknown = e.items; return String(items); }
}
`, /reading items of a caught value .* \(its array<f64> value cannot become a dynamic value\)/u],
    ['a read stored as its asserted type', `
class Failure { code = 1; }
export function run(): string {
  try { throw new Failure(); } catch (e) { const message: string = (e as Error).message; return message; }
}
`, /a property of a caught value that may be an object of a class not extending Error can be undefined/u],
    ['an inherited Object.prototype member', `
class Failure { code = 1; }
export function run(): string {
  try { throw new Failure(); } catch (e: any) { return String(e.constructor); }
}
`, /reading constructor of a caught value .* \(an inherited Object.prototype member\)/u],
    ['enumerating an Error subclass that assigns a message super may not define', `
class AppError extends Error { constructor(message?: string) { super(message); this.message = 'x'; } }
export function run(): string {
  try { throw new AppError('x'); } catch (e: any) { return JSON.stringify(e); }
}
`, /its message may be undefined/u],
    ['enumerating an Error subclass that sets its name in a method', `
class AppError extends Error { rename(): void { this.name = 'Renamed'; } }
export function run(): string {
  try { throw new AppError('x'); } catch (e) { return JSON.stringify(e); }
}
`, /name is assigned outside its constructor's statements/u],
    ['comparing the constructor with a value that is not a constructor', `
class Failure {}
const marker = { kind: 'marker' };
export function run(): string {
  try { throw new Failure(); } catch (e: any) { return String(e.constructor === marker); }
}
`, /the constructor of a caught value can only be compared with a class or a built-in constructor/u],
    ['adding an object converting itself to a number', `
class Valued { valueOf(): number { return 1; } }
export function run(): string {
  try { throw new Valued(); } catch (e: any) { return String(e + 1); }
}
`, /unsupported operand types for \+/u],
    ['loose equality with an object converting itself', `
class Valued { valueOf(): number { return 1; } }
export function run(): string {
  try { throw new Valued(); } catch (e: any) { return String(e == 1); }
}
`, /reading properties of a caught value that may be an object of a class not extending Error or a function is unsupported/u],
  ]);
});

test('class instances and functions thrown through an interop package keep their identity', async t => {
  await matchesNode(t, ['counter-kit', 'async-kit'], ['counter-kit', 'async-kit'], `
import { twice } from 'counter-kit';
import { settleWith, sumAsync } from 'async-kit';

class Stop { constructor(public at: number) {} }
const handler = (n: number): number => n;

export function thrown(): string {
  const stop = new Stop(2);
  const out: string[] = [];
  try {
    twice((x: number) => { if (x > 1) throw stop; return x + 1; }, 1);
  } catch (e) {
    out.push(String(e === stop), String(e instanceof Stop), e instanceof Stop ? String(e.at) : '?', String(e instanceof Error));
  }
  try {
    twice(() => { throw handler; }, 1);
  } catch (e) {
    out.push(typeof e);
  }
  try {
    throw new Stop(9);
  } catch (e: any) {
    out.push(String(e.at));
  }
  return out.join(',');
}

export async function rejected(): Promise<string> {
  const stop = new Stop(3);
  const settled = await settleWith(Promise.reject(stop)).catch((e: unknown) => String(e === stop) + String(e instanceof Stop));
  const summed = await sumAsync([1, 2], async (n: number) => { if (n > 1) throw stop; return n; })
    .catch((e: unknown) => e === stop ? -1 : -2);
  return settled + ',' + String(summed);
}
`);
});

test('functions can be thrown and rejected', async t => {
  await compareAwaited(t, `
function handler(n: number): number { return n * 2; }
const arrow = (n: number): number => n + 1;

function pick(n: number): number {
  if (n === 0) throw handler;
  if (n === 1) throw arrow;
  if (n === 2) throw new Error('plain');
  return n;
}

export function thrown(): string {
  const out: string[] = [];
  for (const n of [0, 1, 2, 3]) {
    try {
      out.push(String(pick(n)));
    } catch (e) {
      out.push(typeof e, String(e instanceof Error), String(Error.isError(e)), String(e === 3));
      if (e instanceof Error) out.push(e.message);
    }
  }
  try {
    try {
      throw arrow;
    } catch (e) {
      throw e;
    }
  } catch (e) {
    out.push(typeof e);
  }
  return out.join(',');
}

export async function rejected(): Promise<string> {
  const out: string[] = [];
  await Promise.reject(arrow).catch((e: unknown) => {
    out.push(typeof e, String(e instanceof Error));
  });
  return out.join(',');
}
`, ['thrown', 'rejected']);
});

test('reads of a caught function that is not narrowed give undefined', async t => {
  await compareStrings(t, `
const arrow = (n: number): number => n + 1;
export function read(): string {
  try {
    throw arrow;
  } catch (e: any) {
    return String(e.x) + ',' + String(JSON.stringify(e)) + ',' + JSON.stringify(Object.keys(e)) + ',' + String(e?.y);
  }
}
`, ['read']);
});

test('converting a caught value to a string fails in a program that throws functions', async t => {
  await rejects(t, [
    ['String(e)', `
const arrow = (n: number): number => n + 1;
export function run(): string {
  try { throw arrow; } catch (e) { return String(e); }
}
`, /converting a caught value to a string is unsupported in a program that throws or rejects with functions/u],
    ['a template before the throw', `
export function run(): string {
  try { return later(); } catch (e) { return \`\${e}\`; }
}
function later(): string { throw (n: number): number => n; }
`, /converting a caught value to a string is unsupported in a program that throws or rejects with functions/u],
    ['comparing a caught value with a function', `
const arrow = (n: number): number => n + 1;
export function run(): string {
  try { throw arrow; } catch (e) { return String(e === arrow); }
}
`, /a rejection reason can be compared with a primitive/u],
  ]);
});

// An uncaught thrown object prints as Node.js's util.inspect shows it (the line Node.js prints
// between the throw site and its version), and a thrown function as `[Function: name]`.
test('uncaught class instances and functions print as util.inspect shows them', async t => {
  const cases = {
    instance: 'new Failure(1, "it\'s")',
    long: 'new Long()',
    plain: 'new Plain()',
    named: 'handler',
    anonymous: 'arrow',
  };
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
class Failure { extra?: string; constructor(public code: number, public detail: string) {} get hidden(): number { return 1; } }
class Long { alpha = 'aaaaaaaaaaaaaaaaaaaaaa'; beta = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'; gamma = 12345678; zero = -0; ok = true; }
class Plain {}
function handler(n: number): number { return n; }
const arrow = (n: number): number => n;
${Object.entries(cases).map(([name, thrown]) => `
export async function ${name}(): Promise<string> {
  setTimeout(() => { throw ${thrown}; }, 0);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  return 'done';
}`).join('\n')}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node',
    format: 'cjs', logLevel: 'silent' });
  success(compile());
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  for (const name of Object.keys(cases)) {
    write('node-main.cjs', `require('./bundle.cjs').${name}().then(v => console.log(v));`);
    const node = run(process.execPath, ['node-main.cjs']);
    assert.equal(node.status, 1);
    // The inspected value follows the throw site's caret line and ends before Node's version.
    const inspected = /\^\r?\n([\s\S]*?)\r?\n\r?\nNode\.js v/u.exec(node.stderr)?.[1];
    assert.ok(inspected, node.stderr);
    write('main.rs', ['#[allow(dead_code, unused_imports)]', 'mod generated;',
      `fn main() { let _ = generated::${name}(); }`].join('\n'));
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    const rust = run(executable, []);
    assert.equal(rust.status, 1);
    assert.equal(rust.stderr, inspected + (process.platform === 'win32' ? '\r\n' : '\n'));
  }
});

// Nested arrays and objects of other classes, a `[Symbol.toStringTag]`, thrown data and primitives
// print as Node.js prints them: `util.inspect` with depth 5, grouping long arrays in columns
// (measuring wide and combining characters as Node.js does), holes in thrown data, and for a
// primitive its text and Node.js's hint about `--trace-uncaught`.
test('uncaught objects with nested values, data and primitives print as Node.js prints them', async t => {
  const cases = {
    nested: 'new Holder()',
    tagged: 'new Tagged()',
    deep: 'new Deep()',
    grouped: 'new Grouped()',
    data: "{ a: [1, 2], o: { k: 'v', 'odd key': -0 }, n: null }",
    list: "[1, 'a', [2, [3]]]",
    holes: '[1, , 3, , , 6]',
    wideData: "['日本', '語', 'テキスト', '中文字符', 'a', 'e\\u0301', '\\u1100\\u1161', 'ｆｕｌｌ']",
    wide: 'new Wide()',
    text: "'plain'",
    symbol: "Symbol('s')",
  };
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
class Inner { constructor(public v: number | string) {} }
class Sub extends Inner { extra = true; }
class Holder {
  list: Inner[] = [new Inner(1), new Sub('two')];
  child?: Inner = new Sub(3);
  none?: Inner;
  maybe: string | null = null;
  grid: number[][] = [[1, 2], [3, 4]];
  empty: number[] = [];
}
class Tagged { a = [1]; get [Symbol.toStringTag](): string { return 'Tag'; } }
class Leaf { v = 1; }
class L5 { leaf = new Leaf(); }
class L4 { l5 = new L5(); }
class L3 { l4 = new L4(); }
class L2 { l3 = new L3(); }
class L1 { l2 = new L2(); }
class Deep { l1 = new L1(); other = 'x'; }
class Wide { words: string[] = ['日本', '語', 'テキスト', '中文字符', 'abc', 'e\\u0301', '\\u1100\\u1161', 'ｆｕｌｌ']; }
class Grouped {
  nums: number[] = Array.from({ length: 28 }, (_, i) => i * 3);
  words: string[] = ['a', 'bb', 'ccc', 'dddd', 'e', 'f', 'g', 'h'];
  many: number[] = Array.from({ length: 120 }, (_, i) => i);
}
${Object.entries(cases).map(([name, thrown]) => `
export async function ${name}(): Promise<string> {
  setTimeout(() => { throw ${thrown}; }, 0);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  return 'done';
}`).join('\n')}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node',
    format: 'cjs', logLevel: 'silent' });
  success(compile());
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  for (const name of Object.keys(cases)) {
    write('node-main.cjs', `require('./bundle.cjs').${name}().then(v => console.log(v));`);
    const node = run(process.execPath, ['node-main.cjs']);
    assert.equal(node.status, 1);
    const inspected = /\^\r?\n([\s\S]*?)\r?\n\r?\nNode\.js v/u.exec(node.stderr)?.[1];
    assert.ok(inspected, node.stderr);
    write('main.rs', ['#[allow(dead_code, unused_imports)]', 'mod generated;',
      `fn main() { let _ = generated::${name}(); }`].join('\n'));
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    const rust = run(executable, []);
    assert.equal(rust.status, 1);
    assert.equal(rust.stderr, inspected + (process.platform === 'win32' ? '\r\n' : '\n'), name);
  }
});

test('unhandled rejections with reasons that are not Errors print the first line of the error Node.js reports', async t => {
  const cases = {
    text: "'bad \"news\"'",
    number: '42',
    nothing: 'undefined',
    empty: 'null',
    big: '10n',
    data: '{ a: 1 }',
    list: '[1, 2]',
    instance: 'new Failure(1)',
    error: "new RangeError('r')",
  };
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', `
class Failure { constructor(public code: number) {} }
${Object.entries(cases).map(([name, reason]) => `
export async function ${name}(): Promise<string> {
  void Promise.reject(${reason});
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  return 'done';
}`).join('\n')}
`);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node',
    format: 'cjs', logLevel: 'silent' });
  success(compile());
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  for (const name of Object.keys(cases)) {
    write('node-main.cjs', `require('./bundle.cjs').${name}().then(v => console.log(v));`);
    const node = run(process.execPath, ['node-main.cjs']);
    assert.equal(node.status, 1);
    // The stack's first line follows the throw site's caret line and a blank line.
    const line = /\^\r?\n\r?\n(?:\[)?(.*?)(?:\] \{)?\r?\n/u.exec(node.stderr)?.[1];
    assert.ok(line, node.stderr);
    write('main.rs', ['#[allow(dead_code, unused_imports)]', 'mod generated;',
      `fn main() { let _ = generated::${name}(); }`].join('\n'));
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    const rust = run(executable, []);
    assert.equal(rust.status, 1);
    assert.equal(rust.stderr, line + (process.platform === 'win32' ? '\r\n' : '\n'), name);
  }
});

// A package's thrown object that is not plain data keeps its prototype, accessors and symbol
// keys when the program passes the error back.
test('objects a package throws pass back through the program unchanged', async t => {
  await matchesNode(t, ['counter-kit'], ['counter-kit'], `
import { checkFault, throwFault } from 'counter-kit';

export function roundTrip(): string {
  return checkFault(() => throwFault());
}
`, 'roundTrip: true,true,FAULT 7,tagged\n');
});
