import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// Record destructuring, nested optional reads narrowed by a type predicate, and Math.min/max
// over a spread array (a fold with JavaScript's NaN and signed-zero rules).
const SOURCE = `
interface Size { width: number; height: number }
interface Options { size?: Size; label: string }
interface Box { x: number; y: number; width: number; tags: string[] }
interface Bounds { minX: number; maxX: number }

function sized(options: Options | undefined): options is Options & { size: Size } {
  return options?.size !== undefined;
}

function bounds(boxes: readonly Box[], options?: Options): Bounds | null {
  if (sized(options)) return { minX: 0, maxX: options.size.width };
  if (boxes.length < 2) return null;
  return { minX: Math.min(...boxes.map(b => b.x)), maxX: Math.max(...boxes.map(b => b.x + b.width)) };
}

function describe(boxes: readonly Box[], options?: Options): string {
  const found = bounds(boxes, options);
  if (!found) return 'none';
  const { minX, maxX: right } = found;
  return minX + '..' + right;
}

export function run(): string {
  const boxes: Box[] = [{ x: 3, y: 0, width: 2, tags: ['a'] }, { x: -0, y: 1, width: 4, tags: [] }, { x: 0, y: 2, width: 1, tags: ['b', 'c'] }];
  const { x, y: row } = boxes[2]!;
  const none: number[] = [];
  const extremes = [Math.min(...none), Math.max(...none), Math.min(...[0, -0]), Math.max(...[-0, 0]), Math.min(...[1, NaN, 0])];
  return [describe(boxes), describe(boxes.slice(0, 1)), describe(boxes, { size: { width: 9, height: 1 }, label: 'l' }),
    String(1 / Math.min(...boxes.map(b => b.x))), String(x), String(row), extremes.join(',')].join(' ');
}
`;

test('record destructuring and Math extrema over spreads match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['run']);
});

test('destructuring a collection field fails closed', async t => {
  await rejects(t, [
    ['changing a destructured array', 'interface R { xs: number[] }\n'
      + 'export function f(r: R): number { const { xs } = r; xs.push(1); return xs.length; }', /destructuring a collection field is unsupported/u],
  ]);
});
