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

// Generator closures with destructured and defaulted parameters: the call unpacks and defaults
// them before the generator exists (a default's effects happen at the call, not at next()).
const GENERATORS = `type Range = { from: number; to: number };
let calls = 0;
function next(): number { calls++; return calls * 10; }
export function closureGen(): string {
  const make: (range: Range, step?: number) => Generator<number> = function* ({ from, to }, step = 1) {
    for (let i = from; i < to; i += step) yield i;
  };
  const out: number[] = [];
  for (const v of make({ from: 1, to: 6 }, 2)) out.push(v);
  for (const v of make({ from: 0, to: 3 })) out.push(v);
  return out.join(',');
}
export function closureDefaultEffect(): string {
  const make = function* (start: number = next()): Generator<number> { yield start; yield calls; };
  const g = make();
  const before = calls;
  const first = g.next();
  return String(before) + ' ' + String(first.value) + ' ' + String(calls);
}
export function closureArray(): string {
  const pairs: (pair: [number, string]) => Generator<string> = function* ([n, s]) { for (let i = 0; i < n; i++) yield s; };
  return [...pairs([3, 'ab'])].join('');
}
function* moduleGen({ from, to }: Range, step: number = next()): Generator<number> {
  for (let i = from; i < to; i += step) yield i;
}
export function moduleDefaultEffect(): string {
  calls = 0;
  const g = moduleGen({ from: 0, to: 100 });
  const before = calls;
  const first = g.next();
  return String(before) + ' ' + String(first.value) + ' ' + calls;
}
`;

test('generator functions with destructured and default parameters match JavaScript', async t => {
  await compareStrings(t, GENERATORS, ['closureGen', 'closureDefaultEffect', 'closureArray', 'moduleDefaultEffect']);
});

// A closure with a rest parameter where the function type has fixed parameters: the rest array
// gathers the parameters from its position on, every one of which each call passes.
const GATHER = `function run(f: (x: number, y: number) => number): number { return f(3, 4); }
function one(f: (s: string) => string): string { return f('hi'); }
function none(f: () => number): number { return f(); }
export function gather(): string {
  const a = run((...xs) => xs.length * 100 + xs[0]! + xs[1]!);
  const b = run((first, ...rest) => first * 10 + rest.length + (rest[0] ?? 0));
  const c = run((...xs: number[]) => xs.reduce((s, v) => s + v, 0));
  const d = one((...parts) => parts.join('-') + parts.length);
  const e = none((...xs: number[]) => xs.length);
  const f = run((x, y, ...more: number[]) => x + y + more.length);
  const g = run((...[p, q]) => p * q);
  return [a, b, c, e, f, g].join(',') + d;
}
`;

test('rest closures for fixed function types match JavaScript', async t => {
  await compareStrings(t, GATHER, ['gather']);
});

// Object rest of an object whose fields change: a new object of the fields' values now.
const SHARED_REST = `interface Point { x: number; y: number; label: string; note?: string }
function move(p: Point): void { p.x += 1; p.label = p.label + '!'; }
export function rest(): string {
  const p: Point = { x: 1, y: 2, label: 'a' };
  move(p);
  const { x, ...others } = p;
  move(p);
  const { y, ...more } = p;
  others.y = 9;
  return \`\${x},\${others.y},\${others.label},\${String(others.note)},\${p.y},\${p.label},\${y},\${more.x},\${more.label}\`;
}
`;

test('object rest of a changing object matches JavaScript', async t => {
  await compareStrings(t, SHARED_REST, ['rest']);
});

test('rest parameters and module state that would behave differently fail closed', async t => {
  await rejects(t, [
    ['a rest closure gathering an optional parameter', 'function run(f: (x: number, y?: number) => number): number { return f(1); }\nexport function entry(): number { return run((...xs) => xs.length); }',
      /cannot gather an optional parameter/u],
    ['a rest closure gathering arrays', 'function run(f: (x: number[]) => number): number { return f([1]); }\nexport function entry(): number { return run((...xs) => xs.length); }',
      /gathers only numbers, strings, booleans and bigints/u],
    ['object rest sharing an array field of a changing object', 'interface Box { n: number; items: number[] }\nfunction grow(b: Box): void { b.n++; }\nexport function f(): number { const b: Box = { n: 1, items: [1] }; grow(b); const { n, ...rest } = b; return n + rest.items.length; }',
      /object rest of an object whose fields change/u],
    ['a rest function as a fixed function value', 'function f(...xs: number[]): number { return xs.length; }\nfunction call(h: (a: number, b: number) => number): number { return h(1, 2); }\nexport function g(): number { return call(f); }',
      /function type with a rest parameter/u],
    ['returning a changed state collection', 'let xs: number[] | undefined;\nfunction add(): void { xs ??= []; xs.push(1); }\nexport function f(): readonly number[] { add(); xs ??= []; return xs; }',
      /./u],
  ]);
});
