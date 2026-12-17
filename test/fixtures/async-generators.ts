// Async generators and for await: event-order traces interleaved with a ticker of other
// microtasks, so each await, request, yield and return() is placed exactly as in Node.

class Log {
  lines: string[] = [];
  write(line: string): void {
    this.lines.push(line);
  }
}

async function* numbers(log: Log, n: number): AsyncGenerator<number> {
  try {
    for (let i = 0; i < n; i++) {
      log.write('yield ' + i);
      yield i;
      log.write('resumed ' + i);
    }
  } finally {
    log.write('finally');
  }
}

async function ticker(log: Log, label: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
    log.write(label + ' tick ' + i);
  }
}

function tick(log: Log, label: string, count: number): void {
  void ticker(log, label, count);
}

export async function forAwaitGenerator(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 8);
  for await (const x of numbers(log, 2)) log.write('got ' + x);
  log.write('after');
  return log.lines.join('|');
}

async function* characters(text: string): AsyncGenerator<string> {
  yield* text;
}

export async function forAwaitStrings(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 12);
  for await (const ch of 'a🚀b') log.write(ch + ch.length);
  for await (const ch of characters('x🚀y')) log.write(ch + ch.length);
  return log.lines.join('|');
}

export async function forAwaitEntries(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 6);
  const xs = ['a', 'b'];
  for await (const [index, value] of xs.entries()) log.write(index + value);
  return log.lines.join('|');
}

export async function forAwaitBreak(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 10);
  for await (const x of numbers(log, 5)) {
    log.write('got ' + x);
    if (x === 1) break;
  }
  log.write('after');
  return log.lines.join('|');
}

export async function forAwaitArrays(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 8);
  const promised = [Promise.resolve(1), Promise.resolve(2)];
  for await (const x of promised) log.write('promise ' + x);
  for await (const x of [3, 4]) log.write('value ' + x);
  log.write('after');
  return log.lines.join('|');
}

export async function manualAsyncNext(): Promise<string> {
  const log = new Log();
  const it = numbers(log, 3);
  const a = it.next();
  const b = it.next();
  log.write('requested');
  const first = await a;
  log.write('a ' + (first.done ? 'done' : first.value));
  const second = await b;
  log.write('b ' + (second.done ? 'done' : second.value));
  const ret = await it.return(undefined);
  log.write('return ' + ret.done);
  const after = await it.next();
  log.write('after ' + after.done);
  return log.lines.join('|');
}

async function* awaiting(log: Log): AsyncGenerator<string> {
  log.write('start');
  const value = await Promise.resolve('x');
  log.write('awaited ' + value);
  yield value;
  yield Promise.resolve('y');
  log.write('end');
}

export async function awaitInside(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 10);
  for await (const v of awaiting(log)) log.write('got ' + v);
  return log.lines.join('|');
}

async function* failing(log: Log): AsyncGenerator<number> {
  try {
    yield 1;
    await Promise.resolve();
    throw new Error('inside');
  } finally {
    log.write('failing finally');
  }
}

export async function errorsPropagate(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 8);
  try {
    for await (const x of failing(log)) log.write('got ' + x);
  } catch (e) {
    log.write('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

export async function rejectedElement(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 8);
  const items = [Promise.resolve(1), Promise.reject(new Error('bad')), Promise.resolve(3)];
  try {
    for await (const x of items) log.write('got ' + x);
  } catch (e) {
    log.write('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

function* promises(log: Log): Generator<Promise<number>> {
  try {
    yield Promise.resolve(1);
    yield Promise.resolve(2);
    yield Promise.resolve(3);
  } finally {
    log.write('sync finally');
  }
}

export async function syncIteratorOfPromises(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 8);
  for await (const x of promises(log)) {
    log.write('got ' + x);
    if (x === 2) break;
  }
  log.write('after');
  return log.lines.join('|');
}

async function* talker(log: Log): AsyncGenerator<number, string, string> {
  try {
    const a = yield 1;
    log.write('received ' + a);
    const b = yield 2;
    log.write('received ' + b);
    return 'finished';
  } finally {
    await Promise.resolve();
    log.write('talker finally');
  }
}

export async function sendAndReturn(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 10);
  const it = talker(log);
  const r1 = it.next();
  const r2 = it.next('first');
  const r3 = it.next('second');
  const r4 = it.next('third');
  log.write('queued');
  const all = await Promise.all([r1, r2, r3, r4]);
  for (const r of all) log.write(r.done ? 'done' : 'value ' + r.value);
  const third = all[2]!;
  if (third.done) log.write('third returned ' + third.value);
  const it2 = talker(log);
  await it2.next();
  const ret = await it2.return('early');
  log.write('return ' + (ret.done ? 'done ' + ret.value : 'value ' + ret.value));
  const it3 = talker(log);
  await it3.next();
  try {
    await it3.throw(new Error('thrown in'));
  } catch (e) {
    log.write('throw ' + (e as Error).message);
  }
  return log.lines.join('|');
}

export async function returnBeforeStart(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 6);
  const it = talker(log);
  const ret = it.return('never started');
  const next = it.next('x');
  const a = await ret;
  log.write('ret ' + (a.done ? 'done ' + a.value : 'value'));
  const b = await next;
  log.write('next ' + b.done);
  return log.lines.join('|');
}

class Source {
  constructor(private readonly items: string[]) {}
  async *lines(): AsyncGenerator<string> {
    for (const item of [...this.items]) {
      await Promise.resolve();
      yield item.toUpperCase();
    }
  }
}

export async function localAsyncGenerators(): Promise<string> {
  const log = new Log();
  const prefix = '>';
  async function* bands(): AsyncGenerator<string> {
    for (let i = 0; i < 2; i++) yield prefix + i;
  }
  for await (const band of bands()) log.write(band);
  const it = (async function* () {
    yield 'a';
    yield 'b';
  })();
  for await (const x of it) log.write(x);
  for await (const line of new Source(['p', 'q']).lines()) log.write(line);
  return log.lines.join('|');
}

async function* innerTalker(log: Log): AsyncGenerator<number, string, string> {
  try {
    const a = yield 1;
    log.write('inner got ' + a);
    yield 2;
    return 'inner done';
  } finally {
    log.write('inner finally');
  }
}

async function* outerTalker(log: Log): AsyncGenerator<number, string, string> {
  log.write('outer start');
  const r = yield* innerTalker(log);
  log.write('delegated ' + r);
  yield 3;
  return 'outer done';
}

export async function delegation(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 14);
  const it = outerTalker(log);
  const results = await Promise.all([it.next(), it.next('sent'), it.next('x'), it.next('y'), it.next('z')]);
  for (const r of results) log.write(r.done ? 'done' : 'value ' + r.value);
  return log.lines.join('|');
}

export async function delegatedReturn(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 14);
  const it = outerTalker(log);
  await it.next();
  const r = await it.return('stop');
  log.write(r.done ? 'returned ' + r.value : 'value');
  const it2 = outerTalker(log);
  await it2.next();
  try {
    await it2.throw(new Error('boom'));
  } catch (e) {
    log.write('threw ' + (e as Error).message);
  }
  return log.lines.join('|');
}

async function* plain(log: Log): AsyncGenerator<number> {
  yield* (async function* () {
    yield 10;
    yield 20;
  })();
  log.write('plain end');
}

export async function delegatedForAwait(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 12);
  for await (const x of plain(log)) {
    log.write('got ' + x);
  }
  return log.lines.join('|');
}

export async function throwInLoopBody(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 10);
  try {
    for await (const x of numbers(log, 3)) {
      log.write('got ' + x);
      throw new Error('body failed');
    }
  } catch (e) {
    log.write('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

function* sync(log: Log): Generator<number, string> {
  try {
    yield 1;
    yield 2;
    return 'sync done';
  } finally {
    log.write('sync finally');
  }
}

function* promising(): Generator<Promise<number>, string> {
  yield Promise.resolve(7);
  yield Promise.resolve(8);
  return 'promising';
}

async function* overSync(log: Log, items: number[]): AsyncGenerator<number, string> {
  try {
    yield* items;
    yield* [Promise.resolve(5), Promise.resolve(6)];
    yield* promising();
    const r = yield* sync(log);
    log.write('returned ' + r);
    return r;
  } catch (e) {
    log.write('caught ' + (e as Error).message);
    return 'caught';
  }
}

export async function syncDelegation(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 30);
  for await (const x of overSync(log, [3, 4])) log.write('got ' + x);
  return log.lines.join('|');
}

export async function syncDelegationThrow(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 45);
  const a = overSync(log, [3, 4]);
  await a.next();
  const r = await a.throw(new Error('into array'));
  log.write('a ' + (r.done ? 'done ' + r.value : 'value ' + r.value));
  const b = overSync(log, []);
  for (let i = 0; i < 4; i++) await b.next();
  const s = await b.throw(new Error('into generator'));
  log.write('b ' + (s.done ? 'done ' + s.value : 'value ' + s.value));
  const c = overSync(log, []);
  for (let i = 0; i < 5; i++) await c.next();
  const t = await c.return('stop');
  log.write('c ' + (t.done ? 'done ' + t.value : 'value ' + t.value));
  const d = overSync(log, [1]);
  await d.next();
  const u = await d.return('array stop');
  log.write('d ' + (u.done ? 'done ' + u.value : 'value ' + u.value));
  return log.lines.join('|');
}

export async function forAwaitReturningGenerator(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 10);
  for await (const x of sync(log)) log.write('got ' + x);
  return log.lines.join('|');
}

// for await over async iterators written by hand: each step awaits what next() returns.
class Feed {
  private at = 0;
  constructor(private readonly log: Log, private readonly end: number) {}
  async next(): Promise<IteratorResult<number>> {
    this.log.write('next ' + this.at);
    await Promise.resolve();
    if (this.at >= this.end) return { value: undefined, done: true };
    return { value: this.at++, done: false };
  }
  async return(): Promise<IteratorResult<number>> {
    this.log.write('return at ' + this.at);
    return { value: undefined, done: true };
  }
  [Symbol.asyncIterator](): Feed {
    return this;
  }
}

class Plain {
  private at = 0;
  next(): Promise<IteratorResult<string>> {
    this.at++;
    const result: IteratorResult<string> = this.at > 2 ? { value: undefined, done: true } : { value: 'p' + this.at, done: false };
    return Promise.resolve(result);
  }
  [Symbol.asyncIterator](): Plain {
    return this;
  }
}

export async function handWrittenAsync(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 30);
  for await (const x of new Feed(log, 3)) log.write('got ' + x);
  for await (const x of new Feed(log, 5)) {
    log.write('got ' + x);
    if (x === 1) break;
  }
  try {
    for await (const x of new Feed(log, 5)) {
      if (x === 2) throw new Error('stop');
    }
  } catch (e) {
    log.write('caught ' + (e as Error).message);
  }
  for await (const s of new Plain()) log.write(s);
  return log.lines.join('|');
}

function literalFeed(log: Log, fail: boolean): AsyncIterableIterator<number> {
  let at = 0;
  return {
    async next(): Promise<IteratorResult<number>> {
      log.write('next ' + at);
      await 0;
      if (at >= 2) return { done: true, value: undefined };
      return { done: false, value: at++ };
    },
    async return(): Promise<IteratorResult<number>> {
      log.write('closing ' + at);
      await 0;
      if (fail) throw new Error('close');
      log.write('closed');
      return { done: true, value: undefined };
    },
    [Symbol.asyncIterator]() { return this; },
  };
}

export async function literalAsync(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 30);
  const iter = literalFeed(log, false);
  for await (const x of iter) { log.write('break ' + x); break; }
  for await (const x of iter) log.write('more ' + x);
  try {
    for await (const x of literalFeed(log, true)) throw new Error('body ' + x);
  } catch (e) {
    log.write('caught ' + (e as Error).message);
  }
  const once: AsyncIterableIterator<string> = {
    next: async () => ({ done: false, value: 'once' }),
    [Symbol.asyncIterator]() { return this; },
  };
  for await (const x of once) { log.write(x); break; }
  let n = 0;
  const counter: AsyncIterableIterator<number> = {
    next: async (): Promise<IteratorResult<number>> => ({ value: n++, done: n > 2 }),
    [Symbol.asyncIterator]() { return this; },
  };
  for await (const x of counter) log.write('count ' + x);
  log.write('after ' + n);
  log.write('end');
  return log.lines.join('|');
}

function* voidSync(log: Log): Generator<number> {
  try { yield 1; } finally { log.write('sync cleanup'); }
}

async function* voidAsync(log: Log, mode: number): AsyncGenerator<number, void> {
  try { yield 2; }
  finally {
    await 0;
    log.write('async cleanup');
    if (mode === 2) return;
    if (mode === 3) yield 3;
  }
}

async function* valuedOuter(log: Log, mode: number): AsyncGenerator<number, string | undefined> {
  try {
    if (mode === 0) yield* voidSync(log);
    else yield* voidAsync(log, mode);
    return 'end';
  } finally { log.write('outer cleanup'); }
}

export async function delegateVoid(): Promise<string> {
  const log = new Log();
  tick(log, 'other', 60);
  for (const mode of [0, 1, 2, 3, 4]) {
    const it = valuedOuter(log, mode);
    await it.next();
    const r = mode === 4 ? await it.next() : await it.return('stop');
    log.write(r.done ? 'done ' + r.value : 'yield ' + r.value);
    if (!r.done) {
      const next = await it.next();
      if (next.done) log.write('after ' + next.value);
    }
  }
  for (const mode of [0, 1]) {
    const it = valuedOuter(log, mode);
    await it.next();
    try { await it.throw(new Error('boom')); } catch (e) { log.write((e as Error).message); }
  }
  return log.lines.join('|');
}

// `return undefined` and `return yield* inner` of an iterator returning nothing await the
// undefined value (one more job than falling off the end or a bare `return`).
async function* returnsUndefined(log: Log, mode: number): AsyncGenerator<number, void, undefined> {
  if (mode === 0) {
    yield 1;
    return undefined;
  }
  if (mode === 1) return yield* [1, 2];
  if (mode === 2) {
    yield 1;
    return;
  }
  log.write('fell');
  yield 1;
}

export async function returnUndefined(): Promise<string> {
  const log = new Log();
  for (const mode of [0, 1, 2, 3]) {
    tick(log, 'm' + String(mode), 12);
    for await (const value of returnsUndefined(log, mode)) log.write('v' + String(value));
    log.write('end');
  }
  return log.lines.join('|');
}
