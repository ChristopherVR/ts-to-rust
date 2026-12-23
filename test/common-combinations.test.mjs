import { test } from 'node:test';
import { compareAwaited, compareStrings } from './support/compare.mjs';

// Everyday features used together: object literals with accessors (src/literal-classes.mjs),
// arrays written at any index (src/gap-arrays.mjs), tuples with optional elements
// (src/tuple-arrays.mjs), and subclasses of the built-in errors (src/error-subclasses.mjs).
test('accessor literals, arrays with gaps, optional tuples and error subclasses work together', t => compareStrings(t, `
class Refused extends RangeError { override toString(): string { return 'refused ' + this.message; } }
interface Buffered { data: number[]; last: [n: number, note?: string]; readonly size: number; put(i: number, v: number): void }
function buffered(): Buffered {
  return {
    data: [],
    last: [0],
    get size() { return this.data.length; },
    put(i, v) {
      if (v > 9) throw new Refused(String(v));
      this.data[i] = v;
      this.last = v > 5 ? [v, 'big'] : [v];
    },
  };
}
export function local(): string {
  const b = buffered();
  const out: string[] = [];
  for (const [i, v] of [[2, 6], [0, 1], [4, 12], [-1, 3]] as [number, number][]) {
    try { b.put(i, v); } catch (e) { out.push(String(e), String(e instanceof RangeError)); }
    const [n, note = '-'] = b.last;
    out.push(n + note + b.last.length + b.size);
  }
  return out.join('|') + b.data.join() + b.data[-1];
}
`, ['local']));

test('an accessor literal in module data has an array with gaps', t => compareStrings(t, `
interface Buffered { data: number[]; last: [n: number, note?: string]; readonly size: number; put(i: number, v: number): void }
const shared: Buffered = {
  data: [], last: [1], get size() { return this.data.length; }, put(i, v) { this.data[i] = v; },
};
export function module(): string {
  const k = Number('3');
  shared.put(k, 1);
  shared.data[k + 2] = 4;
  const alias = shared.data;
  alias[0] = 9;
  let sum = 0;
  for (const x of shared.data) sum += x;
  return [shared.size, shared.data.join(), sum, shared.data.filter(x => x > 1).join(), JSON.stringify(shared)].join('|');
}
`, ['module']));

test('module data computed while converting, and rows of optional tuples', t => compareStrings(t, `
class Refused extends RangeError { override toString(): string { return 'refused ' + this.message; } }
// Module data computed while converting.
interface Built { xs: number[]; readonly n: number }
function build(k: number): Built {
  const made: Built = { xs: [0], get n() { return this.xs.length; } };
  for (const i of [k, k * 2]) made.xs.push(i);
  return made;
}
const sizes = [build(1), build(3)].map(item => item.n);
const errors = [new Refused('a'), new Refused('b')];
const report = { first: errors[0]!, get text() { return \`\${this.first}\`; } };
export function data(): string {
  errors[0]!.message = 'changed';
  return [sizes.join('-'), report.text, errors.map(e => String(e)).join('+')].join('|');
}

interface Sheet { rows: [string, number?][] }
function put(s: Sheet, i: number, row: [string, number?]): Sheet {
  const rows = s.rows.slice();
  rows[i] = row;
  return { ...s, rows };
}
export function rows(): string {
  let s: Sheet = { rows: [['a']] };
  const old = s;
  s = put(s, 1, ['b', 2]);
  s = put(s, 4, ['e']);
  s.rows[0]![0] = 'z';
  return JSON.stringify(s) + JSON.stringify(old) + s.rows.map(r => r[0] + r.length).join();
}
`, ['data', 'rows']));

// The variables an accessor literal of a function captures and changes.
test('accessors read and write the variables of their function', t => compareStrings(t, `
class Conn { constructor(readonly id: number) {} }
function pool(max: number) {
  let made = 0;
  let conn: Conn | undefined;
  let label: string | null = null;
  return {
    get conn(): Conn { conn ??= new Conn(++made); return conn; },
    get label(): string {
      if (label === null) { label = 'c' + this.conn.id + max; }
      return label;
    },
    drop(): void { conn = undefined; label = null; max -= 1; },
    get made() { return made; },
  };
}
export function lazy(): string {
  const p = pool(3), q = pool(9);
  const a = p.conn;
  const out = [a === p.conn, p.label, p.made, q.made];
  p.drop();
  out.push(p.label, a === p.conn, p.made, q.label);
  return out.join();
}
function counter(min: number, max: number) {
  let _mode = 'up';
  return {
    get value() { return min; },
    set value(v: number) { min = v; },
    get mode() { return _mode; },
    step() { if (min >= max) { _mode = 'full'; max++; } min++; return this.value; },
  };
}
export function counters(): string {
  const c = counter(1, 2), d = counter(5, 5);
  const out = [c.step(), c.step(), c.mode, d.mode, d.step(), d.mode];
  c.value = 40;
  return out.join() + c.step() + c.value;
}
export function classes(): string {
  function make(message: string) {
    class mover { get text() { return message; } add(s: string) { message = message + s; } }
    return new mover();
  }
  const m = make('a');
  m.add('b');
  return m.text;
}
`, ['lazy', 'counters', 'classes']));

test('they work together in async code', t => compareAwaited(t, `
class Empty extends RangeError { override toString() { return 'empty: ' + this.message; } }
class Stopped extends TypeError {}
type Settled = [ok: true, value: string] | [ok: false, reason: string, retry?: boolean];
interface Work { items: string[]; readonly empty: boolean; take(i: number): Promise<string> }
async function settle(work: Work, i: number): Promise<Settled> {
  try {
    return [true, await work.take(i)];
  } catch (e) {
    return e instanceof TypeError ? [false, \`\${e}\`, true] : [false, String(e)];
  }
}
export async function queue(): Promise<string> {
  const log: string[] = [];
  const work: Work = {
    items: [],
    get empty() { return this.items.length === 0; },
    async take(i: number): Promise<string> {
      await null;
      if (this.empty) throw new Empty('at ' + i);
      if (i === 2) throw new Stopped('two');
      return this.items.shift() ?? 'gap';
    },
  };
  for (const i of [2, 0]) work.items[i] = 'item' + i;
  for (let i = 0; i < 6; i++) {
    const r = await settle(work, i);
    if (r[0]) log.push(r[1]);
    else log.push(r[1], String(r[2]), String(r.length));
  }
  const all = await Promise.allSettled([work.take(9), Promise.reject(new Stopped('last'))]);
  log.push(...all.map(r => r.status === 'rejected' ? String(r.reason) + (r.reason instanceof TypeError) : r.value));
  return log.join('|');
}
`, ['queue']));
