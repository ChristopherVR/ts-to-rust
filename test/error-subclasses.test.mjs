// Classes extending the built-in error types (`class InvalidArg extends TypeError`) and classes
// extending Error that override `toString` (src/error-subclasses.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';
import { runRustMain } from './support/host.mjs';

test('classes extending the built-in error types are instances of them', async t => {
  await compareStrings(t, `
class InvalidArg extends TypeError {
  constructor(readonly argument: string) { super('invalid argument: ' + argument); }
}
class OutOfRange extends RangeError {
  constructor(message: string, readonly value: number) { super(message); this.name = 'OutOfRange'; }
}
class ParseError extends SyntaxError {}
class JsonError extends ParseError { line = 3; }
class UnknownName extends ReferenceError {}
class BadUri extends URIError { override name = 'BadUri'; }
class BadEval extends EvalError {}
class Plain extends Error {}

function make(kind: number): Error {
  switch (kind) {
    case 0: return new InvalidArg('x');
    case 1: return new OutOfRange('too big', 11);
    case 2: return new ParseError('bad');
    case 3: return new JsonError('worse');
    case 4: return new UnknownName('nope');
    case 5: return new BadUri('uri');
    case 6: return new BadEval('eval');
    case 7: return new Plain('plain');
    case 8: return new TypeError('built in');
    default: return new RangeError('built in');
  }
}
function kinds(e: unknown): string {
  return [e instanceof Error, e instanceof TypeError, e instanceof RangeError, e instanceof SyntaxError,
    e instanceof ReferenceError, e instanceof URIError, e instanceof EvalError].map(yes => yes ? '1' : '0').join('');
}

export function typed(): string {
  const out: string[] = [];
  for (let kind = 0; kind < 10; kind++) {
    const e = make(kind);
    out.push([e.name, e.message, String(e), \`\${e}\`, kinds(e), e.constructor.name, e instanceof InvalidArg,
      e instanceof ParseError, e instanceof JsonError].join(' '));
  }
  const direct = new InvalidArg('d');
  out.push(String(direct instanceof TypeError), String(direct instanceof Error), String(direct instanceof SyntaxError),
    direct.name, direct.argument, direct.toString());
  const json = new JsonError('j');
  out.push(String(json instanceof SyntaxError), String(json instanceof ParseError), JSON.stringify(json),
    Object.keys(json).join(), Object.prototype.toString.call(json), JSON.stringify(new OutOfRange('o', 1)),
    Object.keys(new OutOfRange('o', 1)).join(), String(Object.hasOwn(direct, 'name')));
  const plain = new Plain('p');
  out.push(String(plain instanceof TypeError));
  return out.join('\\n');
}

export function caught(): string {
  const out: string[] = [];
  for (let kind = 0; kind < 10; kind++) {
    try {
      throw make(kind);
    } catch (e) {
      out.push(kinds(e) + String(e) + (e instanceof OutOfRange ? ' ' + e.value : '')
        + (e instanceof JsonError ? ' ' + e.line : ''));
      if (e instanceof TypeError) out.push('type ' + e.name + ' ' + e.message);
      else if (e instanceof RangeError) out.push('range ' + e.name + ' ' + e.message);
    }
  }
  return out.join('\\n');
}

export function unknownValues(): string {
  const list: unknown[] = [new InvalidArg('u'), new JsonError('v'), 'text', new TypeError('t'), 3, new Plain('w')];
  const status = (error: unknown): number => {
    if (error instanceof InvalidArg) return 400;
    if (error instanceof TypeError) return 401;
    if (error instanceof SyntaxError) return 402;
    return 500;
  };
  return list.map(value => status(value) + ':' + kinds(value) + ':' + String(value)).join(' | ');
}

export function annotated(): string {
  const describe = (e: TypeError): string => \`\${e.name}:\${e.message}:\${e instanceof InvalidArg}:\${e}\`;
  const all: TypeError[] = [new InvalidArg('a'), new TypeError('b')];
  const find = (yes: boolean): TypeError | undefined => yes ? new InvalidArg('c') : undefined;
  const maybe = find(all.length > 1);
  return all.map(describe).join() + (maybe ? describe(maybe) : '') + String(find(false));
}
`, ['typed', 'caught', 'unknownValues', 'annotated']);
});

test('causes and options pass through subclasses of the built-in types', async t => {
  await compareStrings(t, `
class ConfigError extends TypeError {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'ConfigError'; }
}
class Wrapped extends RangeError {}
function load(text: string): number {
  try {
    if (text === '') throw new Wrapped('empty');
    return JSON.parse(text) as number;
  } catch (cause) {
    throw new ConfigError('bad config', { cause });
  }
}
class Report extends TypeError {
  describe(): string {
    return this.cause ? \`\${this.message} <- \${String(this.cause)}\` : this.message;
  }
}
export function run(): string {
  const out: string[] = [];
  for (const text of ['{', '', '4']) {
    try {
      out.push(String(load(text)));
    } catch (e) {
      if (e instanceof ConfigError) {
        out.push(e.name, e.message, String(e.cause instanceof SyntaxError), String(e.cause instanceof Wrapped),
          String(e.cause instanceof RangeError), String(e instanceof TypeError));
      }
    }
  }
  const made = new ConfigError('made', { cause: new Wrapped('inner') });
  if (made.cause instanceof RangeError) out.push(made.cause.name, made.cause.message);
  out.push(new Report('a', { cause: new ConfigError('b') }).describe(), new Report('c').describe());
  return out.join(' ');
}
`, ['run']);
});

test('a toString override answers every conversion of the object', async t => {
  await compareStrings(t, `
import { inspect } from 'node:util';
class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'ApiError'; }
  override toString(): string { return \`\${this.name}(\${this.status}): \${this.message}\`; }
}
class NotFound extends ApiError {
  constructor(path: string) { super(404, 'missing ' + path); }
}
class Denied extends ApiError {
  constructor() { super(403, 'denied'); }
  override toString(): string { return 'Denied! ' + super.toString(); }
}
class Validation extends TypeError {
  constructor(readonly field: string) { super('required'); }
  override toString(): string { return super.toString() + \` [\${this.field}]\`; }
}
class Base extends Error {}
class Special extends Base {
  override toString(): string { return 'Special:' + this.message; }
}
abstract class Coded extends Error {
  abstract readonly code: string;
  override toString(): string { return \`[\${this.code}] \${this.message}\`; }
}
class First extends Coded { readonly code = 'A'; }
class Second extends Coded { readonly code = 'B'; }
class Typed<T> extends Error {
  constructor(readonly body: T) { super('typed'); }
  override toString(): string { return 'Typed ' + String(this.body); }
}

type Result = { ok: true } | { ok: false; error: ApiError };
const get = (n: number): Result => n > 0 ? { ok: true } : { ok: false, error: new NotFound('/' + n) };
const describe = (value: ApiError | string): string => \`got \${value}\`;

export function values(): string {
  const a = new ApiError(500, 'boom');
  const out = [a.toString(), String(a), \`\${a}\`, 'x ' + a, a + '', describe(a), describe('s')];
  const b: Error = new Denied();
  out.push(b.toString(), String(b), \`\${b}\`, b.name, b.message);
  const c: ApiError = new Denied();
  out.push(c.toString(), \`\${c}\`);
  const v = new Validation('email');
  out.push(v.toString(), String(v), \`\${v}\`);
  const base: Base = new Special('1');
  out.push(base.toString(), String(base), new Base('2').toString(), String(new Base('3')));
  out.push(String(new Typed('text')), \`\${new Typed(4)}\`);
  const r = get(0);
  if (!r.ok) out.push(String(r.error), '' + r.error);
  let maybe: ApiError | undefined = new ApiError(1, 'm');
  out.push(String(maybe), \`\${maybe}\`);
  maybe = undefined;
  out.push(String(maybe));
  const list: Error[] = [a, new Error('plain'), new NotFound('/b'), new First('f'), new Second('s')];
  out.push(list.map(String).join(), list.map(e => e.toString()).join(), list.map(e => \`\${e}\`).join());
  for (const [key, value] of new Map<string, Error>([['k', new Denied()]])) out.push(key + value);
  return out.join('\\n');
}

export function caught(): string {
  const out: string[] = [];
  const errors: (() => Error)[] = [() => new NotFound('/a'), () => new Denied(), () => new Validation('v'), () => new Special('s'),
    () => new First('f'), () => new TypeError('t')];
  for (const make of errors) {
    try {
      throw make();
    } catch (e) {
      out.push(String(e), \`\${e}\`, '' + e);
      if (e instanceof Error) out.push(e.toString(), String(e), e.name + ' ' + e.message);
      if (e instanceof ApiError) out.push(e.toString(), String(e.status));
    }
  }
  return out.join('\\n');
}

export function unknownValues(): string {
  const value: unknown = new Denied();
  const list: unknown[] = [new NotFound('/u'), new Base('b'), new Special('c'), new TypeError('d')];
  const holder: Record<string, unknown> = { error: new Special('e') };
  const report = (error: unknown): string => String(error);
  return [String(value), \`\${value}\`, report(value), report(new First('g')), list.join(), list.map(x => String(x)).join(';'),
    String(holder.error), JSON.stringify(holder)].join('|');
}

export function headers(): string {
  const head = (text: string): string => text.split('\\n')[0]!;
  const e = new Denied();
  const out = [String(e), head(e.stack!), head(inspect(e)), head(inspect(new Validation('i'))),
    head(new Validation('s').stack!)];
  try {
    throw new Special('thrown');
  } catch (error) {
    out.push(String(error), head(inspect(error)));
    if (error instanceof Error) out.push(head(error.stack!));
  }
  return out.join('\\n');
}
`, ['values', 'caught', 'unknownValues', 'headers']);
});

test('a toString override reads the object as it is, while the program changes it', async t => {
  await compareStrings(t, `
class Tracked extends Error {
  history: string[] = [];
  last = '';
  size = 0;
  seen = new Map<string, string>();
  constructor(message: string) { super(message); this.name = 'Tracked'; }
  override toString(): string {
    let total = 0;
    for (const item of this.history) total += item.length;
    const parts: string[] = [];
    parts.push(this.name, this.message, String(this.history.length), String(total), String(this.size));
    return parts.join('#') + ':' + this.seen.size;
  }
  record(): void {
    this.history.push(String(this));
    this.last = \`\${this}\`;
    this.size += String(this).length;
    this.seen.set(String(this), this + '');
    this.message += \`\${this.size}\`;
    this.history[0] = String(this);
  }
}
export function run(): string {
  const t = new Tracked('m');
  t.record();
  t.record();
  const out = [String(t), t.history.join(), t.last, String(t.size), t.message];
  const f = () => \`\${t}\`;
  t.message = 'changed';
  out.push(f(), [1, 2].map(() => String(t)).join());
  return out.join('\\n');
}
`, ['run']);
});

test('rejections carry subclasses and their toString', async t => {
  await compareAwaited(t, `
class Timeout extends Error {
  override toString(): string { return 'Timeout after ' + this.message; }
}
class BadRequest extends TypeError {}
async function fail(kind: number): Promise<string> {
  await null;
  if (kind === 0) throw new Timeout('5s');
  if (kind === 1) throw new BadRequest('bad');
  if (kind === 2) return Promise.reject(new RangeError('range'));
  return 'ok';
}
export async function run(): Promise<string> {
  const out: string[] = [];
  for (let kind = 0; kind < 4; kind++) {
    out.push(await fail(kind).catch((e: Error) =>
      \`\${e.name}:\${e.message}:\${e instanceof TypeError}:\${e instanceof BadRequest}:\${e}:\${e.toString()}\`));
    try {
      out.push(await fail(kind));
    } catch (e) {
      out.push(String(e), String(e instanceof TypeError), String(e instanceof Timeout));
    }
  }
  const settled = await Promise.allSettled([fail(0), fail(1), fail(3)]);
  for (const s of settled) if (s.status === 'rejected') out.push(String(s.reason), String(s.reason instanceof TypeError));
  return out.join('\\n');
}
`, ['run']);
});

test('module data, generic classes and assert.throws see the built-in type', async t => {
  await compareStrings(t, `
import assert from 'node:assert/strict';
class Invalid<T> extends TypeError { constructor(readonly value: T) { super('invalid ' + String(value)); } }
class Named extends RangeError { override toString(): string { return 'Named ' + this.message; } }
const NAMED = new Named('module');
export function run(): string {
  const all: Error[] = [new Invalid<number>(3), new Invalid<string>('s'), NAMED];
  const out = all.map(e => \`\${e.name} \${e.message} \${e instanceof TypeError} \${e instanceof RangeError} \${e instanceof Invalid} \${e}\`);
  try { throw NAMED; } catch (e) { out.push(String(e === NAMED), String(e instanceof RangeError), String(e)); }
  assert.throws(() => { throw new Invalid('a'); }, TypeError);
  assert.throws(() => { throw new Invalid('b'); }, Invalid);
  assert.throws(() => { throw new Invalid('c'); }, { name: 'TypeError', message: 'invalid c' });
  return out.join(',');
}
`, ['run']);
});

// Node.js prints an uncaught error from its stack, not through `toString`; the compiled program's
// error shows the same `name: message`.
test('an error that nothing catches keeps its name and message', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', `
class Invalid extends TypeError { override toString(): string { return 'not the report'; } }
export function run(): string { throw new Invalid('uncaught'); }
`);
  success(compile());
  const ran = runRustMain(read('generated.rs'), [], 'mod generated;\nfn main() { if let Err(error) = generated::run() { println!("{error}"); } }\n');
  assert.equal(success(ran), 'TypeError: uncaught');
});

test('forms compiled errors would not follow fail at conversion', async t => {
  await rejects(t, [
    ['AggregateError', 'class Many extends AggregateError {}\nexport function f(): string { return "x"; }',
      /subclassing the built-in AggregateError is unsupported/u],
    ['valueOf', 'class V extends Error { override valueOf() { return 5; } }\nexport function f(): string { return new V() + ""; }',
      /valueOf on a class extending Error is unsupported/u],
    ['toPrimitive', 'class V extends Error { [Symbol.toPrimitive]() { return "p"; } }\nexport function f(): string { return String(new V()); }',
      /\[Symbol\.toPrimitive\] on a class extending Error is unsupported/u],
    ['parameters', 'class V extends Error { override toString(verbose?: boolean): string { return verbose ? "v" : "s"; } }\nexport function f(): string { return String(new V()); }',
      /must be a method without parameters/u],
    ['a change of state', 'class V extends Error { count = 0; override toString(): string { this.count++; return "v"; } }\nexport function f(): string { return String(new V()); }',
      /changes state is unsupported/u],
    ['a change of state in a method it calls', 'class V extends Error { count = 0; next(): number { return ++this.count; } override toString(): string { return "v" + this.next(); } }\nexport function f(): string { return String(new V()); }',
      /changes state is unsupported/u],
    ['a throw', 'class V extends Error { override toString(): string { if (!this.message) throw new Error("x"); return "v"; } }\nexport function f(): string { return String(new V()); }',
      /can throw is unsupported/u],
    ['%s of an override', 'class V extends Error { override toString(): string { return "v"; } }\nexport function f(): string { console.log("%s", new V()); return ""; }',
      /an Error class with its own toString/u],
  ]);
});
