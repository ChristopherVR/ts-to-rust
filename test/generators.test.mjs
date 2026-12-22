import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';

test('generator expressions evaluate arguments and defaults before lazy iteration', async t => {
  await compareStrings(t, `
class Log {
  text = '';
  put(n: number): number { this.text += String(n); return n; }
}
export function run(): string {
  const log = new Log();
  const it = (function* valuesOf(a: number, b: number = log.put(2)) {
    yield log.put(a + b);
    a++;
    yield a;
  })(log.put(1));
  log.put(4);
  const values = [...it];
  const tail = [...(function* (a: number, ...rest: number[]) { yield a; for (const n of rest) yield n; })(9, 8, 7)];
  return log.text + values.join(',') + tail.join(',');
}
`, ['run']);
});

test('mixed iterator result values evaluate the step exactly once', async t => {
  await compareStrings(t, `
function* values(): Generator<number, string> { yield 4; return 'done'; }
function* optional(): Generator<string, number | undefined> { yield 'x'; return 8; }
export function sequence(): string {
  const it = values();
  const a = String(it.next().value);
  const b = it.next().value;
  const other = optional();
  return a + String(b) + String(it.next().value) + String(other.next().value) + String(other.next().value) + String(other.next().value);
}
`, ['sequence']);
});

// Generator bodies run lazily, one `yield` per `next()`; for...of calls `return()` when its body
// leaves early and runs the generator's `finally` blocks in JavaScript's order (each case
// returns a trace of the events).
test('generators and iteration match Node', async t => {
  const source = readFileSync(new URL('./fixtures/generators.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['complete', 'breakEarly', 'returnEarly', 'throwInBody', 'continueInBody',
    'throwInGenerator', 'returnThrows', 'bodyThrowWins', 'yieldInFinally', 'delegation', 'delegationBreak', 'manualNext',
    'lazy', 'spread', 'iterables', 'sets', 'earlyReturn', 'probe', 'fields', 'fieldsTooDeep', 'signs', 'evict', 'tags',
    'firstTag', 'ranges', 'trees', 'liveMembers', 'entries', 'keysValues', 'records', 'stringDelegation']);
});

// next(value), return values, throw() and return(): each case returns a trace of the events,
// including the finally blocks run by return() and throw() and yields from them.
test('the generator protocol matches Node', async t => {
  const source = readFileSync(new URL('./fixtures/generator-protocol.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['sentValues', 'returnValues', 'throwIn', 'throwBeforeStart', 'explicitReturn',
    'returnIntoFinally', 'finallyOverrides', 'delegation', 'arrayDelegation', 'valueOfEither', 'spreadIgnoresReturn',
    'optionalValues', 'localGenerator', 'generatorExpression', 'immediatelyCalled', 'sharedCounter', 'delegateVoid']);
});

// Iterator objects written by hand, and collection iterators used outside for...of.
test('hand-written iterators match Node', async t => {
  const source = readFileSync(new URL('./fixtures/iterators.ts', import.meta.url), 'utf8');
  await compareStrings(t, source, ['forOfHandWritten', 'spreadHandWritten', 'iterableObjects', 'manualNext', 'collectionIterators', 'arrayEntries',
    'mapEntries', 'homogeneousEntries', 'objectIterators', 'delegatedObject', 'parameterised',
    'fieldIterators', 'resultOrder']);
});

test('iterator literal methods receive optional next values and defaulted return values', async t => {
  await compareStrings(t, `
class Log { text = ''; put(s: string): void { this.text += s; } }
function feed(log: Log): IterableIterator<string, string, number | undefined> {
  return {
    next(n?: number): IteratorResult<string, string> {
      return { value: 'next ' + String(n), done: false };
    },
    return(s = 'default'): IteratorResult<string, string> {
      log.put('close ' + s);
      return { value: s + '!', done: true };
    },
    [Symbol.iterator]() { return this; }
  };
}
function* delegate(log: Log): Generator<string, string, number> {
  return yield* feed(log);
}
export function trace(): string {
  const log = new Log();
  for (const s of feed(log)) { log.put(s); break; }
  const it = delegate(log);
  log.put(it.next().value);
  log.put(it.next(0).value);
  log.put(it.return('stop').value);
  return log.text;
}
`, ['trace']);
});

test('yield* sends thrown reasons to custom iterators and resumes or completes', async t => {
  await compareStrings(t, `
function feed(): IterableIterator<string, string> {
  let n = 0;
  return {
    next(): IteratorResult<string, string> { return { done: false, value: 'next ' + n }; },
    throw(reason: unknown): IteratorResult<string, string> {
      n++;
      if (reason === undefined) return { done: false, value: 'missing' };
      if (typeof reason === 'number') return { done: false, value: 'caught ' + (reason + 1) };
      if (reason instanceof Error) return { done: true, value: reason.message };
      throw reason;
    },
    return(): IteratorResult<string, string> { throw new Error('unexpected close'); },
    [Symbol.iterator]() { return this; }
  };
}
function* outer(): Generator<string, string> { return 'done ' + (yield* feed()); }
export function trace(): string {
  const it = outer();
  const log = it.next().value + it.throw(undefined).value + it.throw(3).value + it.next().value + it.throw(new Error('end')).value;
  const other = outer();
  other.next();
  try { other.throw('again'); } catch (e) { return log + String(e); }
  return 'missed';
}
`, ['trace']);
});

// A generator object is a Send + Sync handle: it can move to another thread and resume there.
test('generator objects are Send and Sync', t => {
  const { root, run, write, compile } = workspace(t, 'ts-rust-generators-');
  write('entry.ts', [
    'export function* numbers(limit: number): Generator<number> {',
    '  for (let i = 0; i < limit; i++) yield i * i;',
    '}',
  ].join('\n'));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code)]',
    'mod generated;',
    'fn shared<T: Send + Sync + Clone + \'static>(value: &T) -> T { value.clone() }',
    'fn main() {',
    '    let numbers = generated::numbers(4.0);',
    '    let first = numbers.next().ok().flatten();',
    '    let other = shared(&numbers);',
    '    let rest = std::thread::spawn(move || other.drain().ok()).join().unwrap();',
    '    println!("{first:?} {rest:?} {:?}", numbers.next().ok().flatten());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  const output = success(run(executable, []));
  if (output !== 'Some(0.0) Some([1.0, 4.0, 9.0]) None') throw new Error('unexpected output: ' + output);
});

test('recursive named generator expressions match Node', async t => {
  await compareAwaited(t, `
class Log {
  text = '';
  put(s: string): void { this.text += (this.text ? ',' : '') + s; }
}

export function countdown(): string {
  const it = (function* walk(n: number): Generator<number> {
    if (n > 0) {
      yield n;
      yield* walk(n - 1);
    }
  })(4);
  return [...it].join(',');
}

export function withReturnAndDefaults(): string {
  const step = 2;
  const it = (function* sum(n: number, acc = 0): Generator<number, number> {
    if (n <= 0) return acc;
    yield n;
    return yield* sum(n - step, acc + n);
  })(5);
  const out: string[] = [];
  for (;;) {
    const r = it.next();
    if (r.done) {
      out.push('done:' + String(r.value));
      break;
    }
    out.push(String(r.value));
  }
  return out.join(',');
}

export function earlyClose(): string {
  const log = new Log();
  const it = (function* walk(n: number): Generator<number> {
    try {
      yield n;
      if (n > 1) yield* walk(n - 1);
    } finally {
      log.put('f' + n);
    }
  })(3);
  for (const v of it) {
    log.put('v' + v);
    if (v === 2) break;
  }
  return log.text;
}

export function zeroParamAndNested(): string {
  let left = 3;
  const a = [...(function* tick(): Generator<number> {
    if (left > 0) {
      const cur = left;
      left--;
      yield cur;
      yield* tick();
    }
  })()];
  const b = [...(function* outer(n: number): Generator<number> {
    if (n > 0) {
      yield* (function* inner(k: number): Generator<number> {
        if (k > 0) {
          yield n * 10 + k;
          yield* inner(k - 1);
        }
      })(n);
      yield* outer(n - 1);
    }
  })(2)];
  return a.join(',') + '|' + b.join(',');
}

export async function asyncRecursive(): Promise<string> {
  const out: number[] = [];
  const it = (async function* walk(n: number): AsyncGenerator<number> {
    if (n > 0) {
      yield await Promise.resolve(n);
      yield* walk(n - 1);
    }
  })(3);
  for await (const v of it) out.push(v);
  return out.join(',');
}
`, ['countdown', 'withReturnAndDefaults', 'earlyClose', 'zeroParamAndNested', 'asyncRecursive']);
});

test('yield* of void iterators used as a value matches Node', async t => {
  await compareAwaited(t, `
class Log {
  text = '';
  put(s: string): void { this.text += (this.text ? ',' : '') + s; }
}

function* emptyGen(): Generator<number> {
  yield 1;
  yield 2;
}

function* withFinally(log: Log, override: boolean): Generator<number> {
  try {
    yield 10;
    yield 20;
  } finally {
    log.put('fin');
    if (override) return;
  }
}

function* catchesThrow(log: Log): Generator<number> {
  try {
    yield 1;
  } catch (e) {
    log.put('caught:' + String(e));
    yield 2;
  }
}

export function basicVoidResult(): string {
  const log = new Log();
  function* outer(): Generator<number> {
    const r = yield* emptyGen();
    log.put('eq:' + String(r === undefined));
    log.put('str:' + String(yield* [3, 4]));
    const opt: number | undefined = yield* emptyGen();
    log.put('opt:' + String(opt));
    return yield* emptyGen();
  }
  const vals = [...outer()];
  return vals.join(',') + '|' + log.text;
}

export function stringAndReturnPropagation(): string {
  const log = new Log();
  function* chars(): Generator<string> {
    const r = yield* 'ab';
    log.put('str:' + String(r));
  }
  const c = [...chars()].join('');

  function* returning(override: boolean): Generator<number, string> {
    const r = yield* withFinally(log, override);
    log.put('after:' + String(r));
    return 'end';
  }
  const it1 = returning(false);
  const a1 = it1.next();
  const a2 = it1.return('stop');
  const it2 = returning(true);
  const b1 = it2.next();
  const b2 = it2.return('stop');
  const it3 = returning(false);
  const c1 = it3.next();
  const c2 = it3.next();
  const c3 = it3.next();
  return [c, String(a1.value), String(a2.done), String(a2.value), String(b1.value), String(b2.done),
    String(b2.value), String(c1.value), String(c2.value), String(c3.value), log.text].join('|');
}

export function throwForwarding(): string {
  const log = new Log();
  function* outer(): Generator<number> {
    const r = yield* catchesThrow(log);
    log.put('res:' + String(r));
  }
  const it = outer();
  const a = it.next();
  const b = it.throw('boom');
  const c = it.next();
  return [String(a.value), String(b.value), String(c.done), log.text].join('|');
}

async function* aGen(): AsyncGenerator<number> {
  yield await Promise.resolve(1);
  yield await Promise.resolve(2);
}

export async function asyncVoidYieldStar(): Promise<string> {
  const log = new Log();
  async function* outer(): AsyncGenerator<number> {
    const r1 = yield* aGen();
    log.put('a:' + String(r1));
    const r2 = yield* emptyGen();
    log.put('s:' + String(r2));
    const r3 = yield* [5, 6];
    log.put('arr:' + String(r3));
  }
  const out: number[] = [];
  for await (const v of outer()) out.push(v);
  return out.join(',') + '|' + log.text;
}
`, ['basicVoidResult', 'stringAndReturnPropagation', 'throwForwarding', 'asyncVoidYieldStar']);
});

// A delegate can return another type, or be sent a wider one.
test('yield* between differing return and sent types matches Node', async t => {
  await compareStrings(t, `
function* inner(): Generator<number, string> { yield 1; return 'done'; }
function* outer(): Generator<number, number> { const s: string = yield* inner(); yield s.length; return s.length; }
export function returned(): string {
  const it = outer();
  const out: string[] = [];
  let r = it.next();
  while (!r.done) { out.push(String(r.value)); r = it.next(); }
  return out.join(',') + '|' + String(r.value);
}

class Log { text = ''; put(s: string): void { this.text += s; } }
function* cleanup(log: Log, n: number): Generator<number, string> {
  try { yield n; yield n + 1; } finally { log.put('f' + n); }
  return 'r' + n;
}
function* twice(log: Log): Generator<number, number> {
  const a: string = yield* cleanup(log, 1);
  log.put(a);
  const b = yield* cleanup(log, 5);
  return b.length;
}
export function early(): string {
  const log = new Log();
  const it = twice(log);
  const r: string[] = [String(it.next().value)];
  r.push(String(it.next().value), String(it.next().value));
  const closed = it.return(99);
  r.push(String(closed.value), String(closed.done), String(it.next().done));
  return r.join() + log.text;
}
export function thrown(): string {
  const log = new Log();
  const it = twice(log);
  it.next();
  let message = '';
  try { it.throw(new Error('bad')); } catch (e) { message = (e as Error).message; }
  return message + log.text + it.next().done;
}
export function loopBreak(): string {
  const log = new Log();
  let out = '';
  for (const v of twice(log)) { out += v; if (v === 5) break; }
  return out + log.text;
}
class Tree {
  constructor(private readonly items: string[]) {}
  *walk(): Generator<string, number> { for (const item of this.items) yield item; return this.items.length; }
  *all(): Generator<string, boolean> { const n = yield* this.walk(); yield 'n' + n; return n > 1; }
}
export function methods(): string {
  const it = new Tree(['a', 'b']).all();
  let out = '';
  for (let r = it.next(); ; r = it.next()) { out += String(r.value) + ';'; if (r.done) break; }
  return out;
}
async function* asyncInner(): AsyncGenerator<number, string> { yield 1; return 'x'; }
async function* asyncOuter(): AsyncGenerator<number, number> { const s = yield* asyncInner(); return s.length + 10; }
export async function asynchronous(): Promise<string> {
  const it = asyncOuter();
  const a = await it.next();
  const b = await it.next();
  const other = asyncOuter();
  await other.next();
  const c = await other.return(7);
  return String(a.value) + String(b.value) + String(b.done) + String(c.value) + String(c.done);
}
function* sentInner(): Generator<number, void, string | number> { const a = yield 1; yield String(a).length; }
function* sentOuter(): Generator<number, void, string> { yield* sentInner(); const n = yield 9; yield n.length; }
export function sent(): string {
  const it = sentOuter();
  const out: string[] = [];
  out.push(String(it.next().value));
  out.push(String(it.next('hey').value));
  out.push(String(it.next('x').value));
  out.push(String(it.next('12345').value));
  return out.join(',');
}
function* wideInner(): Generator<number, void, string | number | boolean> { for (;;) { const v = yield 0; yield String(v).length; } }
function* narrowOuter(): Generator<number, void, string | number> { yield* wideInner(); }
export function unions(): string {
  const it = narrowOuter();
  it.next();
  const out = [String(it.next(12).value)];
  it.next();
  out.push(String(it.next('abcd').value));
  return out.join();
}
`, ['returned', 'early', 'thrown', 'loopBreak', 'methods', 'asynchronous', 'sent', 'unions'], {}, true);
});

// An undeclared `TNext` (`any` or `unknown`): the values sent are dynamic.
test('values sent to generators of undeclared types match Node', async t => {
  await compareStrings(t, `
function* echoes(): Generator<string, void, unknown> {
  let x: unknown = yield 'ready';
  while (true) x = yield 'got ' + String(x);
}
export function echoed(): string {
  const it = echoes();
  return [it.next().value, it.next(1).value, it.next('two').value, it.next().value].join();
}
function* acc(): Generator<number, void, any> {
  let total = 0;
  while (true) { const n: number = yield total; total += n; }
}
export function sum(): string {
  const it = acc();
  it.next();
  it.next(5);
  return String(it.next(7).value);
}
`, ['echoed', 'sum']);
  await compareStrings(t, `
function* ask(label: string) {
  const reply: unknown = yield label;
  return typeof reply === 'number' ? reply + 1 : String(reply);
}
function* flow(): Generator<string, string> {
  const a = yield* ask('a');
  const b = yield* ask('b');
  const raw = yield 'c';
  return a + ',' + b + ',' + raw;
}
export function delegated(): string {
  const it = flow();
  let out = '';
  let step = it.next('ignored');
  let n = 1;
  while (!step.done) { out += step.value; step = it.next(n++ % 2 ? n : 'x' + n); }
  return out + step.value;
}
function* numbers(): Generator<number> { const x = yield 1; yield x === undefined ? 2 : 3; }
function total(xs: Iterable<number>): number { let t = 0; for (const x of xs) t += x; return t; }
export function iterables(): string {
  const it: Iterator<number> = numbers();
  const all = [...numbers()];
  const sent = numbers(); sent.next(); 
  return String(total(numbers())) + ';' + String(it.next().value) + ';' + all.join() + ';' + String(sent.next({ a: 1 }).value) + ';' + Array.from(numbers()).length;
}
async function* chat(): AsyncGenerator<string> {
  let input: any = yield 'hi';
  while (input) input = yield 'echo ' + input;
}
export async function asynchronous(): Promise<string> {
  const c = chat();
  let out = '';
  out += (await c.next()).value;
  out += (await c.next('a')).value;
  const both = await Promise.all([c.next(2), c.next(true)]);
  out += both[0]!.value; out += both[1]!.value;
  return out + (await c.next()).done;
}
export function objects(): string {
  function* collect(): Generator<number, string> {
    const seen: unknown[] = [];
    while (seen.length < 3) seen.push(yield seen.length);
    return JSON.stringify(seen);
  }
  const it = collect();
  it.next();
  it.next({ k: [1, 2] });
  it.next(null);
  return String(it.next().value);
}
let finished = false;
export function saga(): string {
  function* task(): Generator<{ type: string }, string> {
    try {
      const user = yield { type: 'fetch' };
      return 'got ' + JSON.stringify(user);
    } finally {
      finished = true;
    }
  }
  const it = task();
  const effect = it.next().value;
  const done = it.next({ name: 'n' });
  const result = done.value;
  return JSON.stringify(effect) + (typeof result === 'string' ? result : '?') + finished;
}
`, ['delegated', 'iterables', 'objects', 'saga']);
  await compareAwaited(t, `
async function* chat(): AsyncGenerator<string> {
  let input: any = yield 'hi';
  while (input) input = yield 'echo ' + input;
}
export async function asynchronous(): Promise<string> {
  const c = chat();
  let out = '';
  out += (await c.next()).value;
  out += (await c.next('a')).value;
  const both = await Promise.all([c.next(2), c.next(true)]);
  out += both[0]!.value; out += both[1]!.value;
  return out + (await c.next()).done;
}
`, ['asynchronous']);
  await compareStrings(t, `
function* helper(): Generator<string> { const x: unknown = yield 'h'; yield 'got ' + String(x); }
function* typedOuter(): Generator<string, void, string> { const s = yield 't'; yield String(s); yield* helper(); }
function* numbered(): Generator<string, void, number | boolean> { yield* helper(); }
export function wider(): string {
  const t = typedOuter();
  let out = '';
  out += t.next().value;
  out += t.next('a').value;
  out += t.next('b').value;
  out += t.next('c').value;
  const n = numbered();
  n.next();
  out += n.next(5).value;
  const m = numbered();
  m.next();
  return out + m.next().value;
}
`, ['wider']);
  await compareStrings(t, `
function* g(): Generator<number> { yield 1; }
export function ignored(): string { const it = g(); return String(it.next(1).done) + String(it.next('x').done); }`, ['ignored']);
});

// A collection a generator is passed that changes afterwards is shared, as JavaScript shares it.
test('generators see later changes of the collections they are passed', async t => {
  await compareStrings(t, `
function* each(xs: number[]): Generator<number> { for (const x of xs) yield x; }
export function pushed(): string {
  const xs = [1, 2];
  const it = each(xs);
  const a = it.next().value;
  xs.push(3);
  let out = String(a);
  for (const x of it) out += x;
  return out + xs.length;
}
interface Box { n: number }
function* read(b: Box): Generator<number> { yield b.n; yield b.n; }
export function rec(): string {
  const b = { n: 1 };
  const it = read(b);
  let out = String(it.next().value);
  b.n = 5;
  return out + String(it.next().value);
}
function start(xs: number[]): Generator<number> { return each(xs); }
export function escaped(): string {
  const xs = [1];
  const it = start(xs);
  xs.push(2);
  xs[0] = 7;
  return [...it].join() + xs.join();
}
export function iterable(): string {
  const xs = ['a'];
  const view: Iterable<string> = xs;
  let out = [...view].join('');
  xs.push('b');
  out += [...view].join('');
  return out;
}
export function values(): string {
  const xs = [1, 2];
  const it = xs.values();
  let out = String(it.next().value);
  xs.push(3);
  for (const v of it) out += v;
  return out;
}
export function rebound(): string {
  let xs = [1, 2];
  const it = each(xs);
  xs = [9];
  return [...it].join() + xs.join();
}
function* bytes(b: Uint8Array): Generator<number> { for (const x of b) yield x; }
export function byteRun(): string {
  const b = new Uint8Array([1, 2]);
  const it = bytes(b);
  const a = it.next().value;
  b[1] = 9;
  return String(a) + it.next().value;
}
function* keysOf(m: Map<string, number>): Generator<string> { yield String(m.size); for (const k of m.keys()) yield k + m.get(k); }
export function maps(): string {
  const m = new Map([['a', 1]]);
  const it = keysOf(m);
  const first = it.next().value;
  m.set('b', 2);
  return String(first) + [...it].join();
}
function* dict(d: Record<string, number>): Generator<string> { yield String(d['a']); yield String(d['a']); }
export function dicts(): string {
  const d: Record<string, number> = { a: 1 };
  const it = dict(d);
  let out = String(it.next().value);
  d['a'] = 3;
  return out + it.next().value;
}
function* list(xs: string[]): Generator<string> { yield* xs; }
export function stored(): string {
  const xs = ['a'];
  const gens: Generator<string>[] = [list(xs)];
  xs.push('b');
  return [...gens[0]!].join();
}
function* over(xs: number[]): Generator<number> { yield* xs; }
class Holder { its: Generator<number>[] = []; add(it: Generator<number>): void { this.its.push(it); } }
function keep(xs: number[], holder: Holder): void { holder.add(over(xs)); }
function escaping(xs: number[]): Iterable<number> { return xs; }
export function returnedIterable(): string {
  const xs = [1];
  const items = escaping(xs);
  let out = [...items].join();
  xs.push(2);
  out += [...items].join();
  return out;
}
export function inField(): string {
  const xs = [1];
  const holder = new Holder();
  keep(xs, holder);
  xs.push(2);
  return [...holder.its[0]!].join();
}
`, ['pushed', 'rec', 'escaped', 'iterable', 'values', 'rebound', 'byteRun', 'maps', 'dicts', 'stored', 'returnedIterable', 'inField']);
});

test('generator features outside the supported subset fail at conversion', async t => {
  const gen = 'function* g(): Generator<number> { yield 1; }\n';
  await rejects(t, [
    ['yield as a value where nothing is sent', 'function* g(): Generator<number, void, undefined> { const x = yield 1; }\n'
      + 'export function f(): number { return [...g()].length; }', /the value of yield is unsupported where the generator type sends nothing/u],
    ['yield* of a generator returning another type from a finally block', 'function* g(): Generator<number, string> {\n'
      + '  try { yield 1; } finally { return "y"; } }\n'
      + 'function* h(): Generator<number, number> { yield* g(); return 1; }\n'
      + 'export function f(): number { return [...h()].length; }', /needs a call of a generator function that cannot override or suspend a return\(\)/u],
    ['yield* of a stored generator returning another type', 'function* g(): Generator<number, string> { yield 1; return "x"; }\n'
      + 'function* h(): Generator<number, number> { const it = g(); yield* it; return 1; }\n'
      + 'export function f(): number { return [...h()].length; }', /needs a call of a generator function/u],
    ['an iterator return() taking a required parameter', 'class It { next(): IteratorResult<number> { return { value: 1, done: false }; }\n'
      + 'return(v: number): IteratorResult<number> { return { value: v, done: true }; }\n'
      + '[Symbol.iterator](): It { return this; } }\nexport function f(): number { for (const x of new It()) return x; return 0; }',
    /an iterator's return\(\) is called without arguments: its parameters must be optional/u],
    ['an iterator throw() handler assuming a numeric reason', 'export function f(): IterableIterator<number> {\n'
      + 'return { next(): IteratorResult<number> { return { value: 1, done: true }; },\n'
      + 'throw(n: number): IteratorResult<number> { return { value: n, done: false }; }, [Symbol.iterator]() { return this; } }; }',
    /an iterator throw\(\) reason must be unknown or any/u],
    ['an object literal iterator using this', 'export function f(): Iterator<number> {\n'
      + 'return { next(): IteratorResult<number> { return this.next(); } }; }', /`this`/u],
    ['entries() of an array changed later', 'export function f(): number { const xs = [1]; const it = xs.entries(); xs.push(2); return [...it].length; }',
      /an entries\(\) iterator keeps a copy of xs, which changes later/u],
  ]);
});

// Iterators over a Map or Set that changes read it live: entries added are visited, deleted ones
// are not, and leaving a loop does not end them.
const LIVE_KEYED = `
function* values(m: Map<string, number>, s: Set<number>): Generator<number> { yield* m.values(); yield* s; }
export function delegated(): string {
  const m = new Map([['a', 1]]);
  const s = new Set([5]);
  const g = values(m, s);
  const out = [g.next().value];
  m.set('b', 2);
  s.add(6);
  m.delete('a');
  for (const v of g) out.push(v);
  return out.join();
}
function* names(m: Map<string, number>): Generator<string> { yield* m.keys(); }
export function readded(): string {
  const m = new Map([['a', 1], ['b', 2]]);
  const g = names(m);
  g.next();
  m.delete('a');
  m.set('a', 3);
  return [...g].join();
}
export function stored(): string {
  const m = new Map([['a', 1], ['b', 2], ['c', 3]]);
  const it = m.entries();
  for (const [key] of it) if (key === 'a') break;
  m.set('d', 4);
  m.delete('b');
  const out: string[] = [];
  for (const [key, value] of it) out.push(key + value);
  m.set('z', 1);
  return out.join() + String(it.next().done);
}
export function cleared(): string {
  const m = new Map<string, number>([['a', 1]]);
  const it = m[Symbol.iterator]();
  m.clear();
  return String(it.next().done);
}
class Bag { items = new Set([1, 2, 3]); *all(): Generator<number> { yield* this.items; } }
export function field(): string {
  const bag = new Bag();
  const it = bag.all();
  it.next();
  bag.items.delete(2);
  const pairs = bag.items.entries();
  bag.items.add(4);
  return [...it].join() + [...pairs].map(p => p.join('')).join();
}
function total(xs: Iterable<number>): number { let n = 0; for (const x of xs) n += x; for (const x of xs) n += x; return n; }
export function iterable(): string {
  const s = new Set([1]);
  const same = s;
  const before = total(s);
  same.add(2);
  return [before, total(s), total(same.values())].join();
}
`;

test('iterators over changing Maps and Sets match Node', t => compareStrings(t, LIVE_KEYED,
  ['delegated', 'readded', 'stored', 'cleared', 'field', 'iterable']));
