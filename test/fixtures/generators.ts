// Generators and the iteration protocol: for...of over generators and class iterables, return()
// and finally on early exits (event-order traces), yield*, spread, Iterable parameters,
// next() results, Map iterators and array entries().

class Log {
  lines: string[] = [];
  add(line: string): void {
    this.lines.push(line);
  }
}

function* tracked(log: Log, n: number): Generator<number> {
  try {
    log.add('start');
    for (let i = 0; i < n; i++) {
      try {
        log.add('yield ' + i);
        yield i;
        log.add('resumed ' + i);
      } finally {
        log.add('inner finally ' + i);
      }
    }
    log.add('end');
  } finally {
    log.add('outer finally');
  }
}

export function complete(): string {
  const log = new Log();
  for (const x of tracked(log, 2)) log.add('got ' + x);
  log.add('after');
  return log.lines.join('|');
}

export function breakEarly(): string {
  const log = new Log();
  for (const x of tracked(log, 5)) {
    log.add('got ' + x);
    if (x === 1) break;
  }
  log.add('after');
  return log.lines.join('|');
}

function find(log: Log, target: number): number {
  for (const x of tracked(log, 5)) {
    log.add('got ' + x);
    if (x === target) return x * 10;
  }
  return -1;
}

export function returnEarly(): string {
  const log = new Log();
  const found = find(log, 2);
  log.add('found ' + found);
  return log.lines.join('|');
}

export function throwInBody(): string {
  const log = new Log();
  try {
    for (const x of tracked(log, 5)) {
      log.add('got ' + x);
      if (x === 2) throw new Error('boom');
    }
  } catch (e) {
    log.add('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

export function continueInBody(): string {
  const log = new Log();
  for (const x of tracked(log, 4)) {
    if (x % 2 === 0) continue;
    log.add('odd ' + x);
  }
  return log.lines.join('|');
}

function* failing(log: Log): Generator<string> {
  try {
    yield 'a';
    log.add('before throw');
    throw new RangeError('generator failed');
  } finally {
    log.add('failing finally');
  }
}

export function throwInGenerator(): string {
  const log = new Log();
  try {
    for (const x of failing(log)) log.add('got ' + x);
  } catch (e) {
    log.add('caught ' + (e as Error).name + ': ' + (e as Error).message);
  }
  return log.lines.join('|');
}

function* badCleanup(log: Log): Generator<number> {
  try {
    yield 1;
    yield 2;
  } finally {
    log.add('cleanup');
    throw new Error('cleanup failed');
  }
}

export function returnThrows(): string {
  const log = new Log();
  try {
    for (const x of badCleanup(log)) {
      log.add('got ' + x);
      break;
    }
    log.add('not reached');
  } catch (e) {
    log.add('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

export function bodyThrowWins(): string {
  const log = new Log();
  try {
    for (const x of badCleanup(log)) {
      log.add('got ' + x);
      throw new Error('body failed');
    }
  } catch (e) {
    log.add('caught ' + (e as Error).message);
  }
  return log.lines.join('|');
}

function* yieldsInFinally(log: Log): Generator<number> {
  try {
    yield 1;
    yield 2;
  } finally {
    log.add('finally start');
    yield 99;
    log.add('finally end');
  }
}

export function yieldInFinally(): string {
  const log = new Log();
  const g = yieldsInFinally(log);
  for (const x of g) {
    log.add('got ' + x);
    break;
  }
  const next = g.next();
  log.add('next done ' + next.done);
  if (!next.done) log.add('value ' + next.value);
  const last = g.next();
  log.add('last done ' + last.done);
  return log.lines.join('|');
}

function* inner(log: Log): Generator<number> {
  try {
    yield 1;
    yield 2;
    yield 3;
  } finally {
    log.add('inner finally');
  }
}

function* outer(log: Log): Generator<number> {
  try {
    yield 0;
    yield* inner(log);
    yield* [10, 20];
    yield 4;
  } finally {
    log.add('outer finally');
  }
}

export function delegation(): string {
  const log = new Log();
  for (const x of outer(log)) log.add('got ' + x);
  return log.lines.join('|');
}

export function delegationBreak(): string {
  const log = new Log();
  for (const x of outer(log)) {
    log.add('got ' + x);
    if (x === 2) break;
  }
  return log.lines.join('|');
}

export function manualNext(): string {
  const log = new Log();
  const g = tracked(log, 2);
  const out: string[] = [];
  for (;;) {
    const step = g.next();
    if (step.done) break;
    out.push(String(step.value));
  }
  const after = g.next();
  out.push(String(after.done));
  return out.join(',') + ' / ' + log.lines.join('|');
}

export function lazy(): string {
  const log = new Log();
  const g = tracked(log, 3);
  log.add('created');
  const first = g.next();
  log.add('first ' + (first.done ? -1 : first.value));
  return log.lines.join('|');
}

export function spread(): string {
  const log = new Log();
  const values = [...tracked(log, 3)];
  const copied = Array.from(tracked(log, 2));
  return values.join(',') + ' ' + copied.join(',') + ' ' + log.lines.length;
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function* squares(values: Iterable<number>): Generator<number> {
  for (const value of values) yield value * value;
}

export function iterables(): string {
  const log = new Log();
  const fromArray = sum([1, 2, 3]);
  const fromGen = sum(tracked(log, 4));
  const chained = sum(squares([1, 2, 3]));
  const nested = [...squares(squares(tracked(log, 3)))];
  return fromArray + ' ' + fromGen + ' ' + chained + ' ' + nested.join(';');
}

export function sets(): string {
  const unique = new Set(squares([1, -1, 2, -2, 3]));
  return [...unique].join(',');
}

function* characters(text: string): Generator<string> {
  yield* text;
}

export function stringDelegation(): string {
  return [...characters('a🚀b')].join('|');
}

function* strings(text: string): Generator<string> {
  for (const part of text.split(',')) {
    if (part) yield part.toUpperCase();
  }
  return;
}

export function earlyReturn(): string {
  return [...strings('a,,b,c')].join('');
}

interface PptRecord {
  recType: number;
  recLen: number;
  dataOffset: number;
}

function readRecord(view: DataView, offset: number): PptRecord | undefined {
  if (offset + 8 > 64) return undefined;
  return { recType: view.getUint16(offset + 2, true), recLen: view.getUint32(offset + 4, true), dataOffset: offset + 8 };
}

export function* iterateRecords(view: DataView, start: number, end: number): Generator<PptRecord> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return;
  }
  let offset = start;
  const limit = Math.min(end, 64);
  while (offset + 8 <= limit) {
    const rec = readRecord(view, offset);
    if (!rec) {
      return;
    }
    if (rec.dataOffset + rec.recLen > limit) {
      return;
    }
    yield rec;
    offset = rec.dataOffset + rec.recLen;
  }
}

export function* iterateChildren(view: DataView, container: PptRecord): Generator<PptRecord> {
  yield* iterateRecords(view, container.dataOffset, container.dataOffset + container.recLen);
}

const isContainer = (rec: PptRecord): boolean => rec.recType >= 1000;

export function findChild(view: DataView, container: PptRecord, recType: number): PptRecord | undefined {
  for (const child of iterateChildren(view, container)) {
    if (child.recType === recType) {
      return child;
    }
  }
  return undefined;
}

export function findDescendant(view: DataView, container: PptRecord, recType: number): PptRecord | undefined {
  const stack = [iterateChildren(view, container)];
  while (stack.length > 0) {
    const next = stack[stack.length - 1]!.next();
    if (next.done) {
      stack.pop();
      continue;
    }
    const child = next.value;
    if (child.recType === recType) {
      return child;
    }
    if (isContainer(child)) stack.push(iterateChildren(view, child));
  }
  return undefined;
}

function build(): Uint8Array {
  const bytes = new Uint8Array(64);
  const view = new DataView(bytes.buffer);
  // container 1000 of 40 bytes at 0: children 5 (len 0) at 8, container 1001 (len 16) at 16 holding 7 at 24
  view.setUint16(2, 1000, true); view.setUint32(4, 40, true);
  view.setUint16(10, 5, true); view.setUint32(12, 0, true);
  view.setUint16(18, 1001, true); view.setUint32(20, 16, true);
  view.setUint16(26, 7, true); view.setUint32(28, 8, true);
  return bytes;
}

export function probe(): string {
  const bytes = build();
  const view = new DataView(bytes.buffer);
  const root = readRecord(view, 0)!;
  const a = findChild(view, root, 1001);
  const b = findDescendant(view, root, 7);
  const c = findDescendant(view, root, 99);
  return [a ? a.dataOffset : -1, b ? b.dataOffset : -1, c ? c.dataOffset : -1].join(',');
}

function* bodyMarkers(body: string): Generator<{ cp: number; ch: number }> {
  for (let cp = 0; cp < body.length; cp++) {
    const ch = body.charCodeAt(cp);
    if (ch === 0x13 || ch === 0x14 || ch === 0x15) yield { cp, ch };
  }
}

function checkFieldRanges(markers: Iterable<{ cp: number; ch: number }>, maxDepth: number): string {
  const stack: number[] = [];
  let out = '';
  for (const { cp, ch } of markers) {
    if (ch === 0x13) {
      if (stack.length >= maxDepth) throw new Error('too deep');
      stack.push(cp);
    } else if (ch === 0x15) {
      const start = stack.pop();
      if (start === undefined) throw new Error('Unmatched');
      out += start + '-' + cp + ';';
    }
  }
  return out;
}

export function fields(): string {
  const body = 'a\x13b\x14c\x15d\x13\x13e\x15\x15';
  return checkFieldRanges(bodyMarkers(body), 4);
}

export function fieldsTooDeep(): string {
  try {
    return checkFieldRanges(bodyMarkers('\x13\x13\x13'), 2);
  } catch (e) {
    return 'error ' + (e as Error).message;
  }
}

interface Signs {
  readonly mainType: string;
  readonly relationships: Iterable<{ readonly type: string }>;
}

const shows = (signs: Signs): boolean => [...signs.relationships].some(rel => rel.type === 'vba');

export function signs(): string {
  const a = shows({ mainType: 'x', relationships: [{ type: 'a' }, { type: 'vba' }] });
  const b = shows({ mainType: 'x', relationships: [] });
  return a + ' ' + b;
}

export function evict(): string {
  const cache = new Map<string, number>();
  const out: string[] = [];
  for (const key of ['a', 'b', 'c', 'd']) {
    if (cache.size >= 2) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
        out.push('evict ' + oldest);
      }
    }
    cache.set(key, key.length);
  }
  const first = cache.values().next();
  out.push('first ' + (first.done ? 'none' : String(first.value)));
  return out.join(',');
}

interface XmlTag {
  name: string;
  closing: boolean;
}

function* xmlTags(xml: string): Generator<XmlTag> {
  let index = xml.indexOf('<');
  while (index >= 0) {
    const closing = xml.charCodeAt(index + 1) === 47;
    const end = xml.indexOf('>', index);
    if (end < 0) return;
    yield { name: xml.slice(index + (closing ? 2 : 1), end), closing };
    index = xml.indexOf('<', end + 1);
  }
}

export function tags(): string {
  const names: string[] = [];
  for (const tag of xmlTags('<a><b/></a><c')) names.push((tag.closing ? '/' : '') + tag.name);
  return names.join(' ');
}

export function firstTag(): string {
  const it = xmlTags('<x><y>');
  const first = it.next();
  return first.done ? 'none' : first.value.name;
}

class Range {
  constructor(private readonly start: number, private readonly end: number) {}

  *[Symbol.iterator](): Generator<number> {
    for (let i = this.start; i < this.end; i++) yield i;
  }

  *evens(): Generator<number> {
    for (const value of this) {
      if (value % 2 === 0) yield value;
    }
  }
}

class Tree {
  children: Tree[] = [];
  constructor(readonly label: string) {}

  add(child: Tree): Tree {
    this.children.push(child);
    return this;
  }

  *walk(): Generator<string> {
    yield this.label;
    for (const child of [...this.children]) yield* child.walk();
  }

  *[Symbol.iterator](): Generator<string> {
    yield* this.walk();
  }
}

function total(values: Iterable<number>): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum;
}

export function ranges(): string {
  const range = new Range(1, 7);
  const out: number[] = [];
  for (const value of range) out.push(value);
  return out.join(',') + ' ' + [...range.evens()].join(',') + ' ' + total(range) + ' ' + Array.from(new Range(0, 3)).join('');
}

export function trees(): string {
  const root = new Tree('a').add(new Tree('b').add(new Tree('c'))).add(new Tree('d'));
  const labels: string[] = [];
  for (const label of root) {
    if (label === 'd') break;
    labels.push(label);
  }
  return labels.join('') + ' ' + [...root].join('');
}

export function liveMembers(): string {
  const root = new Tree('r');
  const walk = root.walk();
  const first = walk.next();
  root.add(new Tree('late'));
  const rest: string[] = [];
  for (const label of walk) rest.push(label);
  return (first.done ? '' : first.value) + ':' + rest.join(',');
}

export function entries(): string {
  const xs = ['a', 'b', 'c'];
  let s = '';
  for (const [i, x] of xs.entries()) {
    if (i === 1) continue;
    s += i + x;
  }
  for (const [, x] of xs.entries()) s += x;
  for (const [i] of xs.entries()) s += String(i);
  return s;
}

export function keysValues(): string {
  const xs = [3, 1, 2];
  let s = '';
  for (const i of xs.keys()) s += String(i);
  for (const x of xs.values()) s += String(x);
  return s;
}

interface Item { name: string; size: number }

export function records(): string {
  const items: Item[] = [{ name: 'a', size: 1 }, { name: 'b', size: 2 }];
  const out: string[] = [];
  for (const [index, item] of items.entries()) out.push(index + item.name + item.size);
  for (const { name, size } of items) out.push(name + size);
  return out.join(',');
}
