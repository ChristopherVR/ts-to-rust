import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Destructured parameters (object and array patterns, nested, with defaults) of functions,
// arrows, closures, methods and constructors unpack a hidden parameter at the start of the body.
const SOURCE = `
interface Opts { readonly name: string; readonly size?: number; readonly tags: readonly string[]; readonly inner: { readonly x: number; readonly y?: number } }
type Pair = readonly [number, string];

function describe({ name, size = 10, inner: { x, y = -1 } }: Opts): string {
  return name + ':' + size + ':' + x + ':' + y;
}
function first([n, s]: Pair, [a, b = 7]: readonly number[] = [1]): string {
  return s + n + '/' + a + '/' + b;
}
function bump({ size = 0 }: Opts): number {
  size += 5;
  return size;
}
function tagsOf({ tags: [head = 'none', ...others] }: Opts): string {
  return head + '|' + others.join(',');
}
const arrow = ({ x, y }: { x: number; y: number }, [p, q]: [number, number] = [3, 4]): number => x * y + p - q;

export function params(): string {
  const o: Opts = { name: 'a', tags: ['t1', 't2', 't3'], inner: { x: 2 } };
  const p: Opts = { name: 'b', size: 3, tags: [], inner: { x: 5, y: 6 } };
  const pairs: Pair[] = [[1, 'one'], [2, 'two']];
  const mapped = pairs.map(([n, s]) => s + n).join(';');
  const fns: ((o: { k: number; m?: number }) => number)[] = [];
  const f = ({ k, m = 100 }: { k: number; m?: number }): number => k + m;
  return [describe(o), describe(p), first([4, 'four']), first([5, 'five'], [8]), first([6, 'six'], [8, 9]), String(bump(o)), String(bump(p)),
    tagsOf(o), tagsOf(p), String(arrow({ x: 2, y: 3 })), String(arrow({ x: 2, y: 3 }, [10, 1])), mapped, String(f({ k: 1 })), String(f({ k: 1, m: 2 })), String(fns.length)].join(' ');
}
class Box {
  readonly w: number;
  readonly h: number;
  constructor({ w, h = 2 }: { w: number; h?: number }) { this.w = w; this.h = h; }
  area([sx, sy]: readonly [number, number] = [1, 1]): number { return this.w * sx * this.h * sy; }
  static make({ w }: { w: number }): Box { return new Box({ w }); }
}
class Tall extends Box {
  constructor(w: number) { super({ w, h: 10 }); }
}
export function classes(): string {
  const b = new Box({ w: 3 });
  return [b.area(), b.area([2, 3]), Box.make({ w: 4 }).area(), new Tall(2).area()].join(',');
}
`;

test('destructured parameters unpack records, tuples and arrays with defaults', async t => {
  await compareStrings(t, SOURCE, ['params', 'classes']);
});

test('destructured parameters that JavaScript would treat differently fail closed', async t => {
  await rejects(t, [
    ['object rest', 'function f({ a, ...rest }: { a: number; b: number }): number { return a + rest.b; }\nexport function g(): number { return f({ a: 1, b: 2 }); }',
      /object rest in destructuring is unsupported/u],
    ['changing a destructured array', 'function f({ xs }: { xs: number[] }): number { xs.push(1); return xs.length; }\nexport function g(): number { return f({ xs: [] }); }',
      /cannot change/u],
  ]);
});
