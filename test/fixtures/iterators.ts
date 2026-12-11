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
