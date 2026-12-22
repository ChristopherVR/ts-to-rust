// `console.table`, compared with Node.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('console.table matches Node.js', t => matchesNode(t, `
class Point { constructor(public x: number, public y: number) {} get sum(): number { return this.x + this.y; } }
interface Row { name: string; qty?: number; tags: string[] }
export function tables(): string {
  const rows: Row[] = [{ name: 'apple', qty: 3, tags: ['a', 'b', 'c', 'd'] }, { name: 'pear', tags: [] }];
  console.table(rows);
  console.table(rows, ['qty', 'name', 'nope']);
  console.table({ r1: [1, 2], r2: 'p' });
  console.table(new Map([['k', { a: 1 }], ['l', { a: 2 }]]));
  console.table(new Set([1, 2]));
  console.table([new Point(1, 2), new Point(3, 4)]);
  const none: number[] = [];
  console.table(none);
  console.table([[1, 2], [3]]);
  console.table([1.5, -0, NaN]);
  console.table([{ deep: { x: { y: 1 } }, three: { a: 1, b: 2, c: 3 }, big: 10n, s: Symbol('q'), d: new Date(0) }]);
  const counts: Record<string, number> = { b: 2, a: 1, '10': 3, '2': 4 };
  console.table(counts);
  return 'done';
}
export function others(): string {
  console.table(5);
  console.table('text %s');
  console.table();
  console.group('g');
  console.table(['wide: 全角', 'é', '\\t', 'a\\nb']);
  console.groupEnd();
  const data: unknown = JSON.parse('[{"id":1,"n":"a"},{"id":2,"extra":{"q":[1,2]}}]');
  console.table(data);
  console.table([{ sku: 'A1', price: 2.5 }], ['price', 'sku', 'price']);
  return 'done';
}
`));
