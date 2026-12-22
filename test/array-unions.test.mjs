import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';
import { matchesNodeIn } from './support/host.mjs';

test('an array guard lets the remaining tags flow into a different union', async t => {
  await compareStrings(t, `
    type Source = number[] | Uint16Array | string | Int8Array;
    type Target = number | Uint16Array | string | Int8Array;
    function pick(value: Source): Target {
      if (Array.isArray(value)) return value[0] ?? -1;
      return value;
    }
    function show(x: Target): string {
      if (typeof x === 'number') return String(x);
      if (typeof x === 'string') return x;
      return Object.prototype.toString.call(x) + '/' + String(x[0]);
    }
    export function run(): string {
      return [show(pick([4])), show(pick([])), show(pick('ok')),
        show(pick(new Uint16Array([512]))), show(pick(new Int8Array([255])))].join(',');
    }
  `, ['run']);
});

test('narrowed union writes share byte storage across aliases and preserve other object tags', async t => {
  await compareStrings(t, `
    class Header { count = 1; }
    type Input = string | Header | Uint8Array | null | undefined;
    function change(input: Input, n: number): string {
      if (input === null || input === undefined) return "empty";
      if (typeof input === "string") return input;
      if (input instanceof Uint8Array) {
        input[0] = n;
        input[0] += 2;
        return String(input[0]);
      }
      input.count += n;
      return String(input.count);
    }
    export function trace(): string {
      const header = new Header();
      const bytes = new Uint8Array(1);
      const alias = bytes;
      return [change(bytes, 257), String(alias[0]), change(header, 2), String(header.count),
        change(null, 0), change(undefined, 0), change("ok", 0)].join(",");
    }
  `, ['trace']);
});

test('typeof words and comparisons distinguish both empty values in effectful union reads', async t => {
  await compareStrings(t, `
type Data = number | string | Uint8Array | null | undefined;
class Source {
  calls = 0;
  read(value: Data): Data { this.calls++; return value; }
}
function show(x: Data): string {
  const s = new Source();
  const label = typeof s.read(x);
  const text = typeof s.read(x) === 'string';
  const obj = 'object' === typeof s.read(x);
  const missing = typeof s.read(x) === 'undefined';
  const impossible = typeof s.read(x) === 'boolean';
  return [label, String(text), String(obj), String(missing), String(impossible), String(s.calls)].join('/');
}
function nullable(x: number | string | null): string {
  return typeof x + String(typeof x === 'object');
}
export function run(): string {
  return [show(null), show(undefined), show(0), show(''), show(new Uint8Array(1)), nullable(null), nullable(2)].join('|');
}`, ['run']);
});

test('numeric array unions preserve element widths, tags, bounds and evaluation order', async t => {
  await compareStrings(t, `
type Table = number[] | Uint16Array;
function describe(table: Table): string {
  let i = 0;
  const first = table[i++];
  const next = table[i++];
  return [Object.prototype.toString.call(table), String(Array.isArray(table)), String(table.length),
    String(first), String(next), String(i), String(table[-1]), String(table[0.5]), String(table[20])].join('/');
}
function readTable(signed: boolean): number[] | Int32Array {
  return signed ? new Int32Array([4294967295]) : [4294967295];
}
function floatAt(values: Float32Array | number[]): string {
  return String(values[0]) + '/' + String(values[1]);
}
export function run(): string {
  const out = [describe([65536, -1]), describe(new Uint16Array([65536, -1])), describe([]),
    String(readTable(true)[0]), String(readTable(false)[0]),
    floatAt([0.1, NaN]), floatAt(new Float32Array([0.1, NaN]))];
  return out.join('|');
}`, ['run']);
});

test('array predicates distinguish typed arrays and subclasses and evaluate receivers once', async t => {
  await compareStrings(t, `
class List extends Array<number> {}
function show(v: number[] | Uint16Array): string {
  return [String(v instanceof Array), String(Array.isArray(v)), String(v instanceof Uint16Array),
    String(v instanceof Float32Array)].join(',');
}
function nullable(v: number[] | Uint16Array | null | undefined): string {
  return String(Array.isArray(v)) + '/' + String(v instanceof Uint16Array);
}
class Source {
  calls = 0;
  take(): number[] | Uint16Array { return ++this.calls === 1 ? [8] : new Uint16Array(3); }
}
export function trace(): string {
  const list = new List();
  const s = new Source();
  const buffer = new ArrayBuffer(2);
  return [String(buffer instanceof ArrayBuffer), String(buffer instanceof Uint8Array), show([1]), show(new Uint16Array(1)), nullable(null), nullable(undefined), nullable([0]),
    nullable(new Uint16Array(1)), String(Array.isArray(list)), String(list instanceof Array),
    String(s.take() instanceof Array), String(s.take() instanceof Uint16Array),
    String(Array.isArray(s.take())), String(s.calls)].join('|');
}`, ['trace']);
});

test('array predicates recognize Buffers as Uint8Array instances', async t => {
  await matchesNodeIn(t, `
import { Buffer } from 'node:buffer';
type Data = Buffer | Uint8Array | number[];
function tags(v: Data): string {
  let index = 0;
  const first = v[index++];
  return [String(v instanceof Uint8Array), String(Array.isArray(v)), String(v instanceof Array),
    String(Buffer.isBuffer(v)), String(first), String(index), String(v[-1]), String(v[0.25]), String(v[8])].join(',');
}
export function trace(): string {
  return [tags(Buffer.from('hi')), tags(new Uint8Array(3)), tags([1, 2])].join('/');
}`, [{}]);
});

test('nullable array reads and pop preserve null separately from missing elements', async t => {
  await compareStrings(t, `
class Queue {
  values: (string | null)[] = [null, 'end'];
  take(): string { return String(this.values.shift()) + String(this.values.pop()) + String(this.values.pop()); }
}
export function nullable(): string {
  const items: (string | null)[] = ['ok', null];
  const out = String(items[1] === null) + String(items[4] === null)
    + String(items.at(-1)) + String(items.at(7)) + String(items[2] === undefined);
  return out + new Queue().take() + String(items.find(x => x !== 'ok'))
    + String(items.find(x => x === 'absent')) + String(items.pop()) + String(items.pop()) + String(items.pop());
}
`, ['nullable']);
});

// A union of primitives and one array type (`string | readonly string[]`) is an enum told
// apart by `typeof` and `Array.isArray`, as JavaScript tells the values apart.
const SOURCE = `
type Path = string | readonly string[];
interface Finder { find: (path: Path) => number; label: string | number[] }

function parts(path: Path): string[] {
  return typeof path === 'string' ? path.split('/').filter(part => part !== '') : [...path];
}
function size(path: Path): number {
  if (Array.isArray(path)) return path.length;
  return typeof path === 'string' ? path.length * 10 : -1;
}
function twice(path: Path): number {
  return size(path) + size(path);
}
function borrowed(xs: readonly string[]): number {
  return twice(xs) + xs.length;
}
function many(flag: boolean): string | string[] {
  return flag ? 'one' : ['a', 'b'];
}
function make(): Finder {
  return { find: (path: Path): number => twice(path) + 1, label: [1, 2] };
}

export function paths(): string {
  const r = many(false);
  const s = Array.isArray(r) ? r.join('+') : r;
  return parts('a/b//c').join(',') + ';' + parts(['x', 'y']).join(',') + ';' + s + ';' + size(many(true));
}

export function narrowing(): string {
  const local = ['a', 'b', 'c'];
  const k = local.length;
  const n = twice(local) + k + borrowed(['q']) + twice('xyz');
  const f = make();
  const u: string | string[] = n > 3 ? 'big' : [];
  const v: string | string[] = n > 1000 ? 'big' : [];
  const label = f.label;
  return [String(n), String(f.find(['z'])), u === 'big' ? 'eq' : 'ne', v !== 'big' ? 'ne' : 'eq', typeof u, typeof v,
    typeof label === 'object' ? label.join('-') : String(label), u ? 'T' : 'F', v ? 'T' : 'F',
    String(Array.isArray(f.label)), String(Array.isArray(k))].join(',');
}

export function numbers(): string {
  const values: (number | number[])[] = [1, [2, 3], 4];
  let total = 0;
  for (const value of values) {
    if (typeof value === 'number') total += value;
    else total += value.reduce((a, b) => a + b, 0) * 100;
  }
  return String(total);
}
`;

test('unions of primitives and an array match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['paths', 'narrowing', 'numbers']);
});

test('returning the array a union holds matches JavaScript', async t => {
  await compareStrings(t, `function normalize(v: string | string[]): string[] {
  if (typeof v === 'string') return [v];
  return v;
}
function wrap(v: number | number[]): number[] {
  const list = Array.isArray(v) ? v : [v];
  return list;
}
function last(v: number | number[] | undefined): number[] | undefined {
  if (Array.isArray(v)) return v;
  return undefined;
}
class Box {
  items: string[] = [];
  only(v: string | string[]) { if (Array.isArray(v)) this.items = v; return this; }
}
export function returned(): string {
  const tags = ['a'];
  const out = normalize(tags);
  out.push('b');
  const box = new Box().only(tags);
  tags.push('c');
  const shared = [1];
  wrap(shared).push(2);
  const n = [3];
  last(n)?.push(4);
  return [tags.join(), box.items.join(), normalize('z').join(), shared.join(), wrap(3).join(), n.join(), String(last(5))].join(' ');
}`, ['returned']);
});

// An array wrapped in a union and used again is a copy where nothing changes it (src/aliases.mjs);
// where the program changes it, its kind is shared.
test('arrays used after they are wrapped match JavaScript', async t => {
  await compareStrings(t, `function g(x: string | string[]): number { return typeof x === 'string' ? 1 : x.length; }
export function kept(): string { const xs = ['a']; return String(g(xs) + xs.length); }
export function changed(): string { const xs = ['a']; const n = g(xs); xs.push('b'); return String(n * 10 + g(xs) * 100 + xs.length); }`, ['kept', 'changed']);
});

// A union of primitives and a Date (`Date | string | number`, an option such as gzip's
// `mtime`): `new Date(u)` by the member held, `u != 0` converting a string to a number (a Date
// is never equal to a number), truthiness, `typeof` and `+date` as its time value.
test('unions of primitives and a Date match JavaScript', async t => {
  // (`new Date(string)` may read local time: built with the host crates, in two time zones.)
  await matchesNodeIn(t, `
function stamp(m: Date | string | number | undefined): number {
  if (m != 0) return Math.floor(+new Date(m || 1700000000000) / 1000);
  return -1;
}
function kind(m: Date | string | number): string {
  return typeof m + (m == 5 ? '=5' : '') + (m ? '!' : '?');
}
export function main(): string {
  const d = new Date(1600000000000);
  return [String(stamp(0)), String(stamp(1700000123456)), String(stamp(d)), String(stamp('2020-01-02T03:04:05Z')),
    String(stamp('0')), String(stamp('')), String(stamp(undefined)), kind(d), kind('5'), kind(5), kind(''), kind(0)].join(',');
}
`, [{ TZ: 'UTC' }, { TZ: 'America/New_York' }]);
});

// A union of a string and a typed array (`'' | Uint8Array`, from `com && strToU8(com)`): `&&`
// keeps the falsy left value as it is, `typeof` is "object" and `Array.isArray` false for the
// bytes, and a union widens into a larger one.
test('unions of a string and a typed array match JavaScript', async t => {
  await compareStrings(t, `
function enc(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
}
function header(com: string | undefined): string {
  const m = com && enc(com);
  const ms = m && m.length;
  const u = com !== undefined && m && (com.length != ms);
  const tot = 10 + (ms || 0);
  const col = m && m.length;
  return [String(tot), String(u), String(col ? 1 : 0), typeof m, String(Array.isArray(m)), String(m ? m.length : -1)].join(':');
}
export function main(): string {
  return [header(undefined), header(''), header('ab'), header('xyz')].join(' ');
}
`, ['main']);
});
