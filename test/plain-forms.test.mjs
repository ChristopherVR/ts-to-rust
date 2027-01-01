// The Rust is what a person would write where the TypeScript says something simple.
import assert from 'node:assert/strict';
import test from 'node:test';
import { script } from './support/script.mjs';

test('conditions and numbers have no more parentheses than they need', t => {
  const rust = script(t, `
    interface Box { x: number; y: number; w: number }
    function inside(b: Box, x: number, y: number): boolean {
      return x >= b.x && x <= b.x + b.w && (y > b.y || y * 0.5 < 1e-9);
    }
    function grade(n: number): string {
      if (n > 90) return 'a';
      else if (n > 50) { return 'b'; } else { if (n > 10) { return 'c'; } else { return 'd'; } }
    }
    const b: Box = { x: 1, y: 2, w: 3 };
    console.log(inside(b, 2, 3), inside(b, 2, 1), inside(b, 9, 3), [95, 60, 20, 1].map(grade).join());
    console.log((1 + 2) * 3 - (4 - 5), 2 - (3 - 4), (7 % 4) * 2, -(2 + 3) * 2);
  `);
  assert.match(rust, /x >= b\.x && x <= b\.x \+ b\.w && \(y > b\.y \|\| y \* 0\.5 < 1e-9\)/u);
  assert.match(rust, /\} else if n > 10\.0 \{/u);
});

test('Math.max and Math.min are calls that keep the rules of JavaScript', t => {
  const rust = script(t, `
    const most = (a: number, b: number): number => Math.max(a, b);
    const least = (a: number, b: number, c: number): number => Math.min(a, b, c);
    for (const [a, b] of [[1, 2], [NaN, 1], [1, NaN], [0, -0], [-0, 0], [-Infinity, 3]] as [number, number][]) {
      console.log(most(a, b), 1 / most(a, b), least(a, b, 2), 1 / least(a, b, 0));
    }
    console.log(Math.max(), Math.min(), Math.max(-0));
  `);
  assert.match(rust, /::max\(\[a, b\]\)/u);
});

test('branches that give the same value are allowed', t => {
  script(t, `
    function kind(n: number | string | null): number {
      return n === null ? 0 : typeof n === 'string' ? 0 : n > 3 ? 1 : 2;
    }
    console.log(kind(null), kind('a'), kind(4), kind(1));
  `);
});

test('shared arrays are made and read in one step', t => {
  const rust = script(t, `
    function move(p: number[]): number[] { const q = p; q[0]! += 1; return p; }
    function o(v: number[], i: number): number { return v[i]! + v[i + 1]!; }
    const point = [1, 2, 3]; const same = move(point);
    console.log(point[0], same === point, o(point, 1), point[9]);
  `);
  assert.match(rust, /SharedArray\d+::of\(vec!\[/u);
});

test('keys of dictionaries and JSON are written as text', t => {
  const rust = script(t, `
    const sizes: Record<string, number> = { adj: 1, 'caf\\u00e9': 2 };
    interface Row { id: number; ok: boolean; tags: string[]; by: Record<string, number> }
    const row: Row = { id: 1.5, ok: true, tags: ['a"b'], by: { x: NaN } };
    console.log(JSON.stringify(sizes), JSON.stringify(row), JSON.stringify([] as Row[]));
  `);
  assert.match(rust, /js!\("adj"\)/u);
  assert.ok(rust.includes(String.raw`js!("\"id\":")`));
  assert.doesNotMatch(rust.slice(0, rust.search(/mod __tsr_/u)), /vec!\[\d+, \d+/u);
});

test('a shorthand property names a constant, state or data of the module where the object is dynamic', t => {
  script(t, `
    interface R { id: number; tags: string[] }
    const r: R = { id: 1.5, tags: ['a'] }; const limit = 3; let count = 0; const label = 'n';
    const many = new Map([['k', 1]]);
    function bump(): number { count += 1; return count; }
    const loose = (value: unknown): string => JSON.stringify(value);
    function show(): void {
      console.log(JSON.stringify({ r, limit, count, label, extra: undefined, x: bump() }), JSON.stringify({ count, r }));
      const any: Record<string, unknown> = { r, limit, count, label };
      any.limit = 4; r.tags.push('b');
      console.log(loose(any), loose({ r, label }), Object.keys(any).join());
    }
    show(); show();
    const box: { many: unknown } = { many };
    console.log(box.many instanceof Map);
  `);
});
