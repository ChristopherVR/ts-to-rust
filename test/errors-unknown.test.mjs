// Caught values of the program's classes kept as `unknown`, `instanceof` of dynamic values,
// causes and `in` of class instances, and Errors held by module bindings, compared with Node.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('a caught object of a class kept as unknown is narrowed back by instanceof', t => compareStrings(t, `
class HttpError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = 'HttpError'; }
}
class NotFound extends HttpError {
  constructor() { super('missing', 404); }
}
class Fail { constructor(public code: number) {} }
class Plain extends Error {}
interface State { last?: unknown; all: unknown[] }
function readStatus(error: HttpError): number { return error.status; }
function throwOne(n: number, last: unknown): void {
  if (n === 1) throw new Error('plain');
  if (n === 2) throw new HttpError('gone', 410);
  if (n === 3) throw new NotFound();
  if (n === 4) throw new Fail(7);
  if (n === 5) throw new TypeError('t');
  throw new Plain('p', { cause: last });
}
export function stored(): string {
  const state: State = { all: [] };
  const lines: string[] = [];
  for (const n of [1, 2, 3, 4, 5, 6]) {
    try {
      throwOne(n, state.last);
    } catch (error) {
      state.last = error;
      state.all.push(error);
    }
    const last = state.last;
    if (last instanceof NotFound) lines.push('nf ' + last.status + readStatus(last) + last.message + last.name);
    else if (last instanceof HttpError) lines.push('http ' + last.status + readStatus(last));
    else if (last instanceof Fail) lines.push('fail ' + last.code);
    else if (last instanceof TypeError) lines.push('type ' + last.message);
    else if (last instanceof Error) lines.push([last.message, last.name, String(last), typeof last].join());
  }
  for (const item of state.all) {
    lines.push([item instanceof Error, item instanceof HttpError, item instanceof NotFound, item instanceof Fail,
      item instanceof TypeError, item instanceof RangeError].join());
  }
  return lines.join('|');
}
function tests(value: unknown): string {
  return [value instanceof Error, value instanceof TypeError, value instanceof HttpError, value instanceof Fail].join();
}
export function values(): string {
  const items: unknown[] = [new Error('a'), new TypeError('b'), 'text', 1, null, undefined, { a: 1 }, [1]];
  try {
    const renamed = new TypeError('r');
    renamed.name = 'Renamed';
    throw renamed;
  } catch (error) {
    items.push(error);
  }
  return items.map(tests).join(' ');
}
`, ['stored', 'values']));

test('the own properties of a caught object of a class kept as unknown', t => compareStrings(t, `
class Coded extends Error { status = 1; }
class HttpError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = 'HttpError'; }
  describe(): string { return String(this.status); }
}
class Fail { code = 3; ok = false; }
class Plain extends Error {}
export function listed(): string {
  const list: unknown[] = [];
  try { throw new Coded('x'); } catch (e) { list.push(e); }
  try { throw new HttpError('gone', 410); } catch (e) { list.push(e); }
  try { throw new Fail(); } catch (e) { list.push(e); }
  try { throw new Plain('p'); } catch (e) { list.push(e); }
  try { throw new Error('plain', { cause: list[0] }); } catch (e) { list.push(e); }
  const lines = [JSON.stringify(list)];
  for (const item of list) {
    const value: any = item;
    const label = item instanceof Error ? String(value.message) + String(value.name) : String(value.code);
    lines.push([Object.keys(value).join(), label, 'status' in value, Object.hasOwn(value, 'message'),
      JSON.stringify(Object.entries(value))].join(' '));
  }
  lines.push(String((list[1] as any).status), String((list[2] as any).code), String((list[2] as any).missing));
  return lines.join('|');
}
`, ['listed']));

test('causes and membership of class errors', t => compareStrings(t, `
class ServiceError extends Error {
  override name = 'ServiceError';
}
class Deeper extends ServiceError {
  level = 2;
}
class Wrapped extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); }
}
export function causes(): string {
  const inner = new Error('inner');
  const errors = [new ServiceError('a'), new ServiceError('b', { cause: inner }), new Deeper('c', { cause: 'text' }),
    new ServiceError()];
  return errors.map(error => [error.message, error.name,
    error.cause instanceof Error ? error.cause.message : String(error.cause), 'cause' in error,
    Object.hasOwn(error, 'cause'), Object.hasOwn(error, 'message'), 'level' in error, 'toString' in error].join()).join(' ');
}
export function forwarded(): string {
  const errors = [new Wrapped('x'), new Wrapped('y', { cause: undefined }), new Wrapped('z', { cause: 1 })];
  return errors.map(error => ['cause' in error, Object.hasOwn(error, 'cause'), Object.keys(error).join(),
    JSON.stringify(error)].join()).join(' ');
}
class P { x = 1; y?: number; get z() { return 1; } m() {} }
class Q extends P { extra = 2; }
export function members(): string {
  const p: P = new P();
  const q: P = new Q();
  return ['x', 'y', 'z', 'm', 'extra', 'toString', 'nope'].map(key => key + (key in p) + (key in q)).join();
}
`, ['causes', 'forwarded', 'members']));

test('module bindings holding Errors', t => compareStrings(t, `
const failures = ['a', 'b'].map(text => new Error(text));
const one = new TypeError('top');
const all = new AggregateError(failures, 'many');
export function held(): string {
  return [failures.map(error => error.message).join(), one.message, one.name, all.message, all.errors.length].join();
}
export function copied(): string {
  const list = [new Error('a')];
  const aggregate = new AggregateError(list, 'm');
  list.push(new Error('b'));
  return String(aggregate.errors.length) + list.length;
}
`, ['held', 'copied']));

test('a thrown function cannot be kept as unknown', t => rejects(t, [
  ['a thrown function', `
    export function run(): string {
      const kept: unknown[] = [];
      try { throw run; } catch (error) { kept.push(error); }
      return String(kept.length);
    }`, /throws functions/u],
]));
