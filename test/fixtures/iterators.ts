// Iterators written by hand: classes with their own next() (and return()) used by for...of,
// spread, Array.from and Iterable parameters (event-order traces).

class Log {
  lines: string[] = [];
  write(line: string): void {
    this.lines.push(line);
  }
}

class Countdown implements IterableIterator<number> {
  private current: number;
  constructor(start: number, private readonly log: Log) {
    this.current = start;
  }
  next(): IteratorResult<number> {
    this.log.write('next ' + this.current);
    if (this.current <= 0) return { value: undefined, done: true };
    return { value: this.current--, done: false };
  }
  return(): IteratorResult<number> {
    this.log.write('return at ' + this.current);
    return { value: undefined, done: true };
  }
  [Symbol.iterator](): IterableIterator<number> {
    return this;
  }
}

export function forOfHandWritten(): string {
  const log = new Log();
  for (const n of new Countdown(3, log)) log.write('got ' + n);
  for (const n of new Countdown(5, log)) {
    log.write('got ' + n);
    if (n === 4) break;
  }
  return log.lines.join('|');
}

export function spreadHandWritten(): string {
  const log = new Log();
  const values = [...new Countdown(3, log)];
  const copied = Array.from(new Countdown(2, log));
  return values.join(',') + ' ' + copied.join(',') + ' ' + log.lines.join('|');
}

class Range {
  constructor(readonly from: number, readonly to: number) {}
  [Symbol.iterator](): RangeIterator {
    return new RangeIterator(this.from, this.to);
  }
}

class RangeIterator {
  constructor(private at: number, private readonly end: number) {}
  next(): IteratorResult<number> {
    const done = this.at >= this.end;
    const value = this.at;
    this.at++;
    return { value, done };
  }
}

function total(values: Iterable<number>): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum;
}

export function iterableObjects(): string {
  const parts: string[] = [];
  for (const n of new Range(1, 4)) parts.push(String(n));
  parts.push(String(total(new Range(0, 5))));
  parts.push(String(total(new Countdown(4, new Log()))));
  return parts.join(',');
}

export function manualNext(): string {
  const it = new Countdown(2, new Log());
  const a = it.next();
  const b = it.next();
  const c = it.next();
  const first = a.done ? -1 : a.value;
  return a.done + ',' + b.done + ',' + c.done + ' ' + first;
}

// Collection iterators used as objects (over copies: nothing changes the collections).
export function collectionIterators(): string {
  const counts = new Map<string, number>([['a', 1], ['b', 2]]);
  const keys = counts.keys();
  const values = counts.values();
  const tags = new Set(['x', 'y']);
  const tagIt = tags.values();
  const list = [5, 6, 7];
  const items = list.values();
  const indexes = list.keys();
  const parts: string[] = [];
  for (let k = keys.next(); !k.done; k = keys.next()) parts.push(k.value);
  parts.push(String([...values].join('+')));
  parts.push(String(tagIt.next().value));
  parts.push([...items].join(';'));
  indexes.next();
  for (const i of indexes) parts.push('i' + i);
  return parts.join(',');
}

// entries() iterator objects: [index, element], [key, value] and [value, value] tuples.
export function arrayEntries(): string {
  const xs = ['a', 'b', 'c'];
  const it = xs.entries();
  const first = it.next();
  const out: string[] = [];
  if (!first.done) out.push(first.value[0] + '=' + first.value[1]);
  for (const [i, x] of it) out.push(i + ':' + x);
  const again = it.next();
  out.push(String(again.done));
  return out.join(' ');
}

export function mapEntries(): string {
  const m = new Map<string, number>([['x', 1], ['y', 2]]);
  const it = m.entries();
  const out: string[] = [];
  const step = it.next();
  if (!step.done) {
    const [k, v] = step.value;
    out.push(k + v);
  }
  for (const [k, v] of it) out.push(k + '-' + v);
  const all = [...m.entries()].map(([k, v]) => k + v);
  out.push(all.join(','));
  const s = new Set<string>(['p', 'q']);
  for (const [a, b] of s.entries()) out.push(a + b);
  const fromArray = Array.from(['z'].entries()).map(([i, z]) => z + i);
  out.push(fromArray.join(''));
  return out.join(' ');
}

export function homogeneousEntries(): string {
  const out: string[] = [];
  const ns = [5, 6];
  const it = ns.entries();
  const a = it.next();
  if (!a.done) out.push(String(a.value[0] + a.value[1]));
  const m = new Map<string, string>([['k', 'v']]);
  for (const [k, v] of m.entries()) out.push(k + v);
  const e = m.entries().next();
  if (!e.done) out.push(e.value.join('/'));
  return out.join(' ');
}

// Iterators written by hand as object literals (where an iterator is expected): each request
// calls their methods; with no throw() method, yield* closes them and throws a TypeError.
const events: string[] = [];

function range(start: number, end: number): IterableIterator<number> {
  let at = start;
  return {
    next(): IteratorResult<number> {
      if (at < end) return { value: at++, done: false };
      return { value: undefined, done: true };
    },
    [Symbol.iterator]() {
      return this;
    },
  };
}

function closing(): IterableIterator<string> {
  let n = 0;
  return {
    next: (): IteratorResult<string> => {
      n++;
      return n > 3 ? { value: undefined, done: true } : { value: 'v' + n, done: false };
    },
    return(): IteratorResult<string> {
      events.push('return at ' + n);
      return { value: undefined, done: true };
    },
    [Symbol.iterator]() {
      return this;
    },
  };
}

export function objectIterators(): string {
  const out: string[] = [];
  for (const x of range(1, 4)) out.push(String(x));
  out.push([...range(5, 7)].join(','));
  const it = range(0, 2);
  out.push(String(it.next().value), String(it.next().value), String(it.next().done), String(it.next().done));
  for (const s of closing()) {
    out.push(s);
    if (s === 'v2') break;
  }
  for (const s of closing()) out.push(s);
  out.push(events.join(';'));
  out.push(Array.from(range(8, 10)).join('+'));
  return out.join(' ');
}

function* delegate(): Generator<string> {
  yield 'start';
  yield* closing();
}

export function delegatedObject(): string {
  const out: string[] = [];
  const g = delegate();
  out.push(String(g.next().value), String(g.next().value));
  try {
    g.throw(new Error('boom'));
  } catch (e) {
    out.push((e as Error).name + ': ' + (e as Error).message);
  }
  out.push(events.join(';'));
  return out.join(' ');
}

// next() and return() methods with optional parameters, which loops call without arguments.
class Counter {
  private at = 0;
  constructor(private readonly end: number) {}
  next(step?: number): IteratorResult<number> {
    const by = step ?? 1;
    if (this.at >= this.end) return { value: undefined, done: true };
    const value = this.at;
    this.at += by;
    return { value, done: false };
  }
  return(value: number = -1): IteratorResult<number> {
    this.at = this.end + value;
    return { value: undefined, done: true };
  }
  [Symbol.iterator](): Counter {
    return this;
  }
}

export function parameterised(): string {
  const out: string[] = [];
  const c = new Counter(5);
  for (const x of c) {
    out.push(String(x));
    if (x === 2) break;
  }
  const d = new Counter(10);
  out.push(String(d.next(3).value), String(d.next().value), [...d].join(','));
  return out.join(' ');
}

// Iterators held by fields and module state (shared generator objects).
function* countUp(from: number, to: number): Generator<number> {
  for (let i = from; i < to; i++) yield i;
}

function* over(xs: readonly number[]): Generator<number> {
  for (const x of xs) yield x * 10;
}

class Reader {
  private source: Iterator<number> | undefined;
  private readonly pending: Generator<number>[] = [];
  open(it: Iterator<number>): void {
    this.source = it;
  }
  queue(it: Generator<number>): void {
    this.pending.push(it);
  }
  read(): number | undefined {
    const source = this.source;
    if (!source) return undefined;
    const step = source.next();
    return step.done ? undefined : step.value;
  }
  drain(): string {
    const out: string[] = [];
    for (const g of this.pending) out.push([...g].join(','));
    return out.join(' ');
  }
}

let current: Generator<number> | undefined;

function startModule(): void {
  current = countUp(100, 103);
}

function nextModule(): string {
  const c = current;
  if (!c) return 'none';
  const r = c.next();
  return r.done ? 'done' : String(r.value);
}

export function fieldIterators(): string {
  const r = new Reader();
  r.open(countUp(0, 3));
  const out: string[] = [String(r.read()), String(r.read())];
  r.queue(over([1, 2]));
  r.queue(countUp(5, 7));
  out.push(r.drain(), String(r.read()), String(r.read()));
  startModule();
  out.push(nextModule(), nextModule());
  const g = current;
  out.push(nextModule(), nextModule(), String(g === current));
  return out.join(' ');
}

export function resultOrder(): string {
  let n = 0;
  const first: IterableIterator<number> = {
    next(): IteratorResult<number> { return { value: n++, done: n > 3 }; },
    [Symbol.iterator]() { return this; },
  };
  const second: IterableIterator<number> = {
    next(): IteratorResult<number> { return { done: n > 5, value: n++ }; },
    [Symbol.iterator]() { return this; },
  };
  return [...first].join(',') + '/' + [...second].join(',') + '/' + n;
}
