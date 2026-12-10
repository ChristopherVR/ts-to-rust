import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const LIMIT = 2 ** 10;
const HUGE = Infinity;
const NOTHING = -Infinity;
const MISSING = NaN;

function show(values: number[]): string { return values.map(value => String(value)).join(' '); }

export function powers(): string {
  const bases = [0, -0, 1, -1, 2, -2, 0.5, 10, NaN, Infinity, -Infinity];
  const exponents = [0, -0, 1, -1, 2, 3, 0.5, -0.5, NaN, Infinity, -Infinity];
  const out: number[] = [];
  for (const base of bases) {
    for (const exponent of exponents) {
      out.push(base ** exponent);
      out.push(Math.pow(base, exponent));
    }
  }
  let x = 3;
  x **= 2;
  x **= 0.5;
  out.push(x, LIMIT, 2 ** -1, (-8) ** (1 / 3), 2 ** 3 ** 2);
  return show(out);
}

export function globals(): string {
  const values = [NaN, Infinity, -Infinity, HUGE, NOTHING, MISSING, 1 / Infinity, -1 / Infinity];
  const same = (x: number): number => x / x;
  const differ = (x: number): number => x - x;
  const equal = (x: number): boolean => x === x;
  return show(values) + ' ' + [same(0), same(5), differ(Infinity), differ(2)].join(',') + ' '
    + [equal(NaN), equal(1), Number.isNaN(MISSING), HUGE > 1e308].join(',');
}

function byLength(a: string, b: string): number { return a.length - b.length; }

interface Item { name: string; rank: number }

export function sorting(): string {
  const words = ['pear', 'Apple', 'fig', 'apple', 'banana', '', 'Fig', '\\u00e9clair', 'z'];
  const numbers = [10, 9, 1, -1, -0, 0, 2.5, 100, 25, NaN, Infinity, -Infinity, 1e21, 3];
  const flags = [true, false, true, false];
  const items: Item[] = [{ name: 'a', rank: 2 }, { name: 'b', rank: 1 }, { name: 'c', rank: 2 }, { name: 'd', rank: 1 }, { name: 'e', rank: 0 }];
  const parts: string[] = [];
  parts.push([...words].sort().join('|'));
  parts.push([...numbers].sort().join('|'));
  parts.push([...numbers].sort((a, b) => a - b).join('|'));
  parts.push([...flags].sort().join('|'));
  parts.push([...words].sort(byLength).join('|'));
  parts.push(items.slice().sort((a, b) => a.rank - b.rank).map(item => item.name).join(''));
  parts.push(items.map(item => item).sort((a, b) => {
    if (a.rank !== b.rank) return b.rank - a.rank;
    return a.name < b.name ? 1 : -1;
  }).map(item => item.name).join(''));
  const local = [5, 3, 9, 1];
  local.push(4);
  local.sort((a, b) => b - a);
  parts.push(local.join(','));
  const names = ['delta', 'alpha', 'charlie'];
  names.sort();
  parts.push(names.join(','));
  let calls = 0;
  const counted = [3, 1, 2].sort((a, b) => { calls++; return a - b; });
  parts.push(counted.join(',') + (calls > 0 ? ' counted' : ' none'));
  parts.push([2, 1, 3].sort(() => NaN).join(','));
  return parts.join(' / ');
}

const TABLE: Record<string, number> = { a: 1, toString: 2, '1': 3 };

function drain(stack: number[]): number {
  let total = 0;
  while (stack.length) total = total * 10 + stack.pop()!;
  return total;
}

export function keysAndStacks(): string {
  const parts: string[] = [];
  for (const key of ['a', 'b', 'toString', 'valueOf', '1', '__proto__', 'constructor']) {
    parts.push(key + ':' + Object.hasOwn(TABLE, key) + '/' + (key in TABLE));
  }
  const stack = [1, 2, 3];
  stack.push(4);
  const top = stack.pop();
  stack.pop();
  const rest = [9, 8];
  parts.push(String(top) + ' ' + stack.join(',') + ' ' + drain(rest) + ' ' + rest.length);
  const empty: string[] = [];
  parts.push(String(empty.pop() ?? 'none'));
  const order = ['x', 'y', 'z'];
  order.reverse();
  parts.push(order.join('') + [...order].reverse().join('') + [1, 2, 3].reverse().join(''));
  return parts.join(' ');
}

interface Opts { flag?: boolean; name?: string; n?: number }

export function optionalEquality(): string {
  const all: Opts[] = [{}, { flag: true }, { flag: false, name: 'a', n: NaN }, { name: '', n: 0 }];
  return all.map(o => [o.flag === false, o.flag !== true, o.name === 'a', 'a' !== o.name, o.n === 0].join(',')).join(' ');
}

export function joins(): string {
  const flags = [true, false, true];
  return flags.join() + ' ' + flags.join(' and ') + ' ' + [false].join('-') + '|' + ([] as boolean[]).join();
}
`;

test('exponentiation, NaN and Infinity, sorting, stacks, key tests, joins and optional equality match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['powers', 'globals', 'sorting', 'joins', 'keysAndStacks', 'optionalEquality']);
});

test('sorts that would share or change arrays JavaScript shares fail closed', async t => {
  await rejects(t, [
    ['sort result of a local', 'export function f(): string { const xs = [2, 1]; const ys = xs.sort(); return ys.join(); }',
      /sort changes the array in place/u],
    ['sort a parameter', 'function g(xs: number[]): void { xs.sort(); }\nexport function f(): string { const xs = [2, 1]; g(xs); return xs.join(); }',
      /owns can be sorted in place|changes this array/u],
    ['comparator reading the array', 'export function f(): string { const xs = [2, 1]; xs.sort((a, b) => a - b + xs.length); return xs.join(); }',
      /comparator cannot use the array/u],
    ['pop while iterating', 'export function f(): string { const xs = [1, 2]; for (const x of xs) { if (x > 0) xs.pop(); } return xs.join(); }',
      /cannot change while for...of iterates/u],
    ['reverse result of a local', 'export function f(): string { const xs = [2, 1]; return xs.reverse().join(); }',
      /reverse changes the array in place/u],
    ['default sort of records', 'interface P { x: number }\nexport function f(): string { const ps: P[] = [{ x: 1 }]; return String([...ps].sort().length); }',
      /sort without a comparator/u],
  ]);
});
