import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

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

test('unsupported uses of thrown class instances fail at conversion', async t => {
  await rejects(t, [
    ['a message read of an unnarrowed reason when a thrown class declares message', `
class Failure { constructor(public message: string) {} }
export function run(): string {
  try { throw new Failure('x'); } catch (e: any) { return String(e.message); }
}
`, /of a caught value that may be an object of a class not extending Error/u],
    ['an assertion to Error', `
class Failure { code = 1; }
function fail(): never { throw new Failure(); }
export function run(): string {
  try { return fail(); } catch (e) { return (e as Error).message; }
}
`, /reading message of a caught value that may be an object of a class not extending Error/u],
    ['a data read of a caught value', `
class Failure { code = 1; }
export function run(): string {
  try { throw new Failure(); } catch (e) { return String((e as { code: number }).code); }
}
`, /reading properties of a caught value that may be an object of a class not extending Error/u],
    ['a class with its own toString', `
class Failure { toString(): string { return 'failure'; } }
export function run(): string {
  try { throw new Failure(); } catch (e) { return String(e); }
}
`, /throwing an object of a class that defines toString\(\) is unsupported/u],
  ]);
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
