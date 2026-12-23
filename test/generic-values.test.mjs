// Generic functions as values: held in plain objects and interface records, imported, passed on,
// and the literal `JSON.stringify(undefined)`.
import { test } from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

test('generic members of plain objects, in module and function scope', async t => {
  await compareStrings(t, `function identity<T>(x: T): T { return x; }
function count<T>(xs: T[]): number { return xs.length; }
function pairOf<T>(x: T): [T, T] { return [x, x]; }
function use(make: (n: number) => [number, number]): number { const [a, b] = make(2); return a + b; }
const ops = { identity, pairOf };
const lists = {
  first: <T>(xs: readonly T[]): T | undefined => xs[0],
  wrap<T>(x: T): T[] { return [x]; },
  count,
  total(xs: number[]): number { return xs.reduce((sum, x) => sum + x, 0); },
  unit: 'items',
};
export function module(): string {
  return \`\${ops.identity(1)} \${ops['identity']('a')} \${use(ops.pairOf)} \${[1, 2].map(ops.identity).join()} \${lists.first([true])} \${lists.wrap('w')[0]} \${lists.count([1, 2])} \${lists.total([1, 2, 3])} \${lists.unit}\`;
}
export function local(): string {
  const fns = { identity, count, size: 2 };
  const { identity: same } = fns;
  const { count: many, size } = fns;
  return \`\${fns.identity(1)} \${fns.count(['a'])} \${same(true)} \${same('s')} \${many([1])} \${size}\`;
}
export function destructured(): string {
  const { first, unit } = lists;
  const { identity: id } = ops;
  return \`\${first(['x'])} \${first([2])} \${unit} \${id(3)}\`;
}
`, ['module', 'local', 'destructured']);
});

test('generic members of an imported object', async t => {
  await compareStrings(t, `import { helpers, tools } from './helpers';
import * as all from './helpers';
export function run(): string {
  const { identity: same } = helpers;
  return \`\${helpers.identity(1)} \${helpers.last(['a', 'b'])} \${all.helpers.identity(true)} \${same(5)} \${helpers.scale(2)} \${[3, 4].map(helpers.identity).join()} \${tools.head([7])}\`;
}
`, ['run'], { 'helpers.ts': `export function identity<T>(x: T): T { return x; }
function head<T>(xs: T[]): T | undefined { return xs[0]; }
export const helpers = {
  identity,
  last: <T>(xs: T[]): T | undefined => xs[xs.length - 1],
  scale(n: number): number { return n * 10; },
};
export const tools = { head };
` });
});

test('generic members a declared type names', async t => {
  await compareStrings(t, `interface Tools { wrap: <T>(x: T) => T[]; first<T>(xs: T[]): T | undefined }
function wrapOne<T>(x: T): T[] { return [x]; }
function first<T>(xs: T[]): T | undefined { return xs[0]; }
const tools: Tools = { wrap: wrapOne, first };
export function run(): string {
  return \`\${tools.wrap(1).length} \${tools.wrap('a')[0]} \${tools.first([true])} \${tools.first(['z'])}\`;
}
`, ['run']);
});

test('written-out members keep their names, beside methods using this', t => compareStrings(t, `const ops = {
  first: <T>(xs: T[]) => xs[0],
  wrap<T>(x: T) { return [x]; },
  base: 2,
  double(n: number): number { return n * this.base; },
};
export function run(): string {
  const f: (xs: number[]) => number | undefined = ops.first;
  const w: (x: string) => string[] = ops.wrap;
  const { first, wrap } = ops;
  return \`\${ops.first.name} \${ops.wrap.name} \${f.name} \${w.name} \${first.name} \${wrap.name} \${f.length} \${ops.double(4)}\`;
}
`, ['run']));

test('generic members used in async code', async t => {
  await compareAwaited(t, `async function delay<T>(value: T): Promise<T> { return value; }
const api = { delay, load: async <T>(value: T): Promise<T[]> => [value], async one<T>(v: T) { return v; } };
export async function run(): Promise<string> {
  const a = await api.delay(1);
  const b = await api.load('b');
  const c = await api.one(true);
  const all = await Promise.all([1, 2].map(api.delay));
  return \`\${a}\${b.join()}\${c}\${all.join()}\`;
}
`, ['run']);
});

test('JSON.stringify of undefined and null written out', async t => {
  await compareStrings(t, `export function run(): string {
  const a = JSON.stringify(undefined);
  const b = JSON.stringify(void 0, null, 2);
  return [String(a), \`\${b}\`, String(a === undefined), a ?? 'none', typeof a, JSON.stringify(null), typeof JSON.stringify(null), JSON.stringify(void 0) ?? 'v'].join();
}
`, ['run']);
  // Where a string is needed, the program would stop at run time.
  await rejects(t, [
    ['the call as an argument', `const twice = (text: string): string => text + text;
export const run = (): string => twice(JSON.stringify(undefined));`, /JSON\.stringify\(undefined\) is undefined, not the string this needs/u],
    ['a constant as an argument', `const twice = (text: string): string => text + text;
export function run(): string { const a = JSON.stringify(void 0); return twice(a); }`, /JSON\.stringify\(undefined\) is undefined, not the string this needs/u],
    ['a declared variable', `export function run(): number { const a: string | undefined = JSON.stringify(undefined); return a?.length ?? 0; }`,
      /JSON\.stringify\(undefined\) is undefined, not the string TypeScript takes it for/u],
  ]);
});

test('an object of generic functions used as a whole stays refused', async t => {
  await rejects(t, [
    ['printed', `function identity<T>(x: T): T { return x; }
const ops = { identity };
export function f(): string { console.log(ops); return ''; }
`, /generic/u],
    ['passed on', `function identity<T>(x: T): T { return x; }
const ops = { identity };
function size(value: object): number { return Object.keys(value).length; }
export function f(): number { return size(ops); }
`, /generic|object literal/u],
    ['this enumerated', `const ops = { id<T>(x: T) { return x; }, keys(): string { return Object.keys(this).join(); } };
export function f(): string { return ops.keys() + ops.id(1); }
`, /generic/u],
    ['a member replaced', `function identity<T>(x: T): T { return x; }
function other<T>(x: T): T { return x; }
export function f(): number { const ops = { identity }; ops.identity = other; return ops.identity(1); }
`, /generic|record type/u],
  ]);
});
