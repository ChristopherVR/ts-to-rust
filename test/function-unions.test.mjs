// A value whose type is a union of functions (`typeof parse | typeof parseStrict`), and functions
// given where one with other optional parameters is expected.
import test from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const TYPES = `
interface Limits { max?: number }
interface Options { label?: string; limits?: Limits }
interface StrictOptions extends Options { fast?: boolean }
class Doc { parent: Doc | undefined; constructor(readonly text: string) {} size(): number { return this.text.length; } }
function parse(text: string, options: Options = {}): Doc { return new Doc(text + (options.label ?? '') + (options.limits?.max ?? '')); }
function parseStrict(text: string, options?: StrictOptions | Limits): Doc { return new Doc(text + (options && 'label' in options ? 'L' : 'l')); }
`;

test('a field and a parameter holding one of two functions', async t => {
  await compareStrings(t, `${TYPES}
class Package {
  private constructor(private readonly parsePart: typeof parse | typeof parseStrict, private readonly limits: Limits) {}
  static open(limits: Limits, parsePart: typeof parse | typeof parseStrict = parse): Package { return new Package(parsePart, limits); }
  read(text: string, plain: boolean): string {
    const read = plain ? parse : this.parsePart;
    const doc = read(text, { label: 'part', limits: this.limits });
    return doc.text + doc.size() + this.parsePart('z', {}).text;
  }
}
export function run(): string {
  const limits = { max: 3 };
  return [Package.open(limits), Package.open(limits, parseStrict), Package.open({}, parse)]
    .flatMap(item => [item.read('abc', false), item.read('abc', true)]).join(' ');
}`, ['run']);
});

test('functions giving different objects', async t => {
  await compareStrings(t, `
interface Circle { kind: 'circle'; r: number }
interface Square { kind: 'square'; side: number; note?: string }
const circle = (size: number, scale?: number): Circle => ({ kind: 'circle', r: size * (scale ?? 1) });
const square = (size: number, scale = 2): Square => ({ kind: 'square', side: size * scale });
const describe = (make: typeof circle | typeof square, scale?: number): string => {
  const shape = make(4, scale);
  return JSON.stringify(shape) + (shape.kind === 'circle' ? shape.r : shape.side) + Object.keys(shape).join();
};
export function run(): string { return [describe(circle), describe(square), describe(circle, 3), describe(square, 3)].join(' '); }`, ['run']);
});

const CHANGES = `
interface Options { n?: number; label?: string }
interface More extends Options { name?: string }
let last: Options | undefined;
function count(text: string, options: Options = {}): number { options.n = (options.n ?? 0) + text.length; last = options; return options.n; }
function twice(text: string, options?: Options): number { if (options) options.label = text + text; return text.length * 2; }
type Visit = (text: string, options: Options) => number;
`;

test('objects the functions change or keep', async t => {
  await compareStrings(t, `${CHANGES}
function use(visit: typeof count | typeof twice, other: Visit): string {
  const options: Options = { n: 1 };
  const first = visit('abc', options);
  options.n = (options.n ?? 0) + 10;
  const second = visit('de', options);
  return [first, second, JSON.stringify(options), last === options, last?.n, other('q', options), JSON.stringify(options)].join(' ');
}
export function run(): string { return [use(count, twice), use(twice, count), use(count, (text, options) => (options.n ?? 0) + text.length)].join(' | '); }`, ['run']);
});

test('a function that changes an object of a type with other fields is refused', async t => {
  await rejects(t, [['a renamed object', `${CHANGES}
function rename(text: string, options: More = {}): number { options.name = text; return text.length; }
export function run(pick: boolean): string {
  const visit: Visit = pick ? rename : count;
  const options: Options = { n: 1 };
  return visit('abc', options) + JSON.stringify(options);
}`, /expected .*, got /u]]);
});
