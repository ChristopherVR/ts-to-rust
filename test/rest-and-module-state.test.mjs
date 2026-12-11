import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Rest parameters of closures and function values, spread calls into them, destructured rest
// parameters and object rest, compared with Node.
const REST = `
type Joiner = (separator: string, ...parts: string[]) => string;
type Summer = (...values: number[]) => number;

function sum(...values: number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}
function first(...[head, second = 10]: number[]): number { return (head ?? -1) + second; }

function apply(f: Summer, xs: number[]): number { return f(...xs) + f() + f(1, ...xs, 2); }
function joinWith(join: Joiner): string { return join('-', 'a', 'b') + '|' + join('+'); }

export function restValues(): string {
  const join: Joiner = (separator, ...parts) => parts.join(separator);
  const count: Summer = (...values) => values.length;
  const pick = (...[a, b]: number[]) => (a ?? 0) * 10 + (b ?? 0);
  const xs = [3, 4];
  return [apply(sum, xs), apply(count, xs), pick(7, 8), pick(...xs, 9), first(1), first(1, 2), first()].join(",") + joinWith(join) + joinWith((s, ...p) => [...p].reverse().join(s));
}
interface Options { readonly name: string; readonly size: number; readonly tags: readonly string[]; readonly scale?: number }
interface Rest { readonly size: number; readonly tags: readonly string[]; readonly scale?: number }
function describe({ name, ...rest }: Options): string {
  const extra: Rest = rest;
  return name + ':' + extra.size + ':' + extra.tags.join('+') + ':' + (extra.scale ?? -1);
}
export function objectRest(): string {
  const options: Options = { name: 'n', size: 2, tags: ['a', 'b'] };
  const { size, ...others } = options;
  return describe(options) + ' ' + describe({ ...options, scale: 3 }) + ' ' + size + others.name + others.tags.length;
}

interface P { readonly a: number; readonly b: number }
export function callbackRest(): string {
  const ps: P[] = [{ a: 1, b: 2 }, { a: 3, b: 4 }];
  const sums = ps.map(({ a, ...rest }) => a + rest.b);
  const f = ({ a, ...rest }: { a: number; b: number }): number => a * rest.b;
  return sums.join(',') + ':' + f({ a: 5, b: 6 });
}
`;

test('rest parameters of function values and object rest match JavaScript', async t => {
  await compareStrings(t, REST, ['restValues', 'objectRest', 'callbackRest']);
});

// `let` collections set by `??=` or assignment, function values, records and exported
// function-valued constants in module state, compared with Node.
const STATE = `
const NAMES = ['alpha', 'Beta', 'gamma'] as const;
let names: Set<string> | undefined;
let lowercase: Set<string> | undefined;
let built = 0;

export function presetNames(): ReadonlySet<string> {
  names ??= new Set([...NAMES, 'delta']);
  return names;
}

export function isName(name: string): boolean {
  if (presetNames().has(name)) return true;
  lowercase ??= new Set([...presetNames()].map(key => key.toLowerCase()));
  return lowercase.has(name.toLowerCase());
}

interface Kind { readonly label: string; readonly size: number }
let table: ReadonlyMap<string, Kind> | undefined;
const TABLE = (): ReadonlyMap<string, Kind> =>
  (table ??= new Map(NAMES.map((name, index): [string, Kind] => { built++; return [name, { label: name.toUpperCase(), size: index }]; })));

let history: string[] = [];
export function remember(entry: string): number {
  history = [...history, entry];
  return history.length;
}

export function names2(): string {
  const a = isName('BETA') + ',' + isName('zeta') + ',' + presetNames().size;
  const b = TABLE().get('gamma')?.label + ',' + TABLE().size + ',' + built;
  remember('x'); remember('y');
  return a + ' ' + b + ' ' + history.join('/');
}

`;

const FUNCTIONS = `
function double(x: number): number { return x * 2; }
function triple(x: number): number { return x * 3; }
const half = (x: number): number => x / 2;
export const twice: (x: number) => number = double;
export const OPS = { double, triple, half };
const TABLE: Record<string, (x: number) => number> = { double, triple };
let current: (x: number) => number = double;
interface Counter { count: number; label: string }
let counter: Counter = { count: 0, label: 'c' };
export function choose(name: string): void { current = name === 'triple' ? triple : half; }
export function run(): string {
  counter.count++;
  counter = { ...counter, label: counter.label + counter.count };
  choose('triple');
  const a = current(5);
  choose('nope');
  return [twice(4), OPS.triple(2), OPS.half(9), a, current(5), counter.count].join(',') + counter.label;
}

let items: number[] = [];
let cache: Set<string> | undefined;
export function collect(): string {
  items = [...items, items.length];
  items = [...items, items.length];
  cache = new Set(['a']);
  return items.join(',') + (cache.has('a') ? 'y' : 'n');
}
`;

test('module state holding collections, functions and records matches JavaScript', async t => {
  await compareStrings(t, STATE, ['names2']);
  await compareStrings(t, FUNCTIONS, ['run', 'collect']);
});

test('rest parameters and module state that would behave differently fail closed', async t => {
  await rejects(t, [
    ['a rest closure for a fixed function type', 'function run(f: (x: number) => number): number { return f(1); }\nexport function entry(): number { return run((...xs) => xs.length); }',
      /closure rest parameter needs a function type/u],
    ['a rest function as a fixed function value', 'function f(...xs: number[]): number { return xs.length; }\nfunction call(h: (a: number, b: number) => number): number { return h(1, 2); }\nexport function g(): number { return call(f); }',
      /function type with a rest parameter/u],
    ['returning a changed state collection', 'let xs: number[] | undefined;\nfunction add(): void { xs ??= []; xs.push(1); }\nexport function f(): readonly number[] { add(); xs ??= []; return xs; }',
      /./u],
  ]);
});
