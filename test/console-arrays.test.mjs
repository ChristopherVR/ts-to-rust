// Console output and util.inspect of arrays of primitives (native/src/host/console.rs `array`),
// dense and with holes, compared with Node.
import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

test('console.log shows arrays of numbers, strings and booleans as util.inspect does', async t => {
  await matchesNode(t, `
import { inspect } from 'node:util';
export function dense(): string {
  console.log([1, 2, 3]);
  const none: number[] = [];
  console.log(none);
  console.log([-0, 0, NaN, Infinity, -Infinity, 1e21, 1.5e-7, 123456789012]);
  console.log('label', [true, false], 3);
  console.error(['a', "it's", 'say "hi"', 'both \\' and "', 'tab\\there', 'line\\nbreak', '\\\\', '\\u0001', '\\u{1F600}', '\\uD800']);
  const counts: number[] = [];
  for (let i = 0; i < 30; i++) counts.push(i * 37);
  console.log(counts);
  const many: number[] = [];
  for (let i = 0; i < 150; i++) many.push(i % 7 === 0 ? -i : i * 1.5);
  console.log(many);
  const exact: number[] = [];
  for (let i = 0; i < 101; i++) exact.push(i);
  console.log(exact);
  exact.pop();
  console.log(exact);
  const words: string[] = [];
  for (let i = 0; i < 26; i++) words.push(String.fromCharCode(97 + i).repeat(1 + (i % 5)));
  console.log(words);
  console.log(['abcdefghijk0', 'abcdefghijk1', 'abcdefghijk2', 'abcdefghijk3', 'abcdefghijk4', 'abcdefghijk5']);
  console.log(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb']);
  console.log(['x'.repeat(80), 'line one\\nline two\\n' + 'y'.repeat(70) + '\\nend\\n', 'z'.repeat(20000)]);
  console.log([1, 2, 3, 4, 5, 6]);
  console.log([1, 2, 3, 4, 5, 6, 7]);
  console.log([100000, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
  const flags: boolean[] = [];
  for (let i = 0; i < 40; i++) flags.push(i % 3 === 0);
  console.log(flags);
  const ab = ['a', 'b'];
  const half = [1.5];
  console.log(inspect(ab) + '|' + inspect(half) + '|' + inspect(none));
  return 'done';
}
export function wide(): string {
  const cjk = ['日本', '語', 'テキスト', '中文字符', 'abc', 'é', 'e\\u0301', '\\u1100\\u1161', '😀', '👨\\u200D👩', 'x\\u200By', 'ｆｕｌｌ'];
  console.log(cjk);
  console.log([...cjk, ...cjk, ...cjk]);
  const mixed: string[] = [];
  for (let i = 0; i < 20; i++) mixed.push(i % 2 === 0 ? '漢字' + i : 'w' + i);
  console.log(mixed);
  return 'done';
}
export function optional(): string {
  const maybe: (number | undefined)[] = [1, undefined, 3, undefined, 5, 6, 7, 8];
  console.log(maybe);
  const nullable: (string | null)[] = ['a', null, 'c'];
  console.log(nullable);
  const both: (boolean | null | undefined)[] = [true, null, undefined];
  console.log(both);
  const mix: (string | number)[] = ['a', 1, 'b', 2, 'c', 3, 'd', 4, 'e', 5, 'f', 6, 'g', 7, 'h', 8, 'i', 9, 'j', 10];
  console.log(mix);
  const numbersFirst: (string | number)[] = [];
  for (let i = 0; i < 30; i++) numbersFirst.push(i < 29 ? i * 11 : 'end');
  console.log(numbersFirst);
  return 'done';
}
`);
});

test('console.log shows the holes of an array as util.inspect does', async t => {
  await matchesNode(t, `
import { inspect } from 'node:util';
export function holes(): string {
  const a = [1, , 3];
  console.log(a);
  const b = new Array<number>(5);
  console.log(b);
  b[2] = 7;
  console.log(b);
  const c: string[] = [];
  c[3] = 'x';
  c.length = 10;
  console.log(c);
  console.log(inspect(c));
  const d = new Array<number>(300);
  for (let i = 0; i < 300; i++) if (i % 3 !== 1) d[i] = i;
  console.log(d);
  const e: number[] = [];
  e[150] = 1;
  console.log(e);
  const f: number[] = [];
  for (let i = 0; i < 99; i++) f.push(i);
  f.length = 140;
  console.log(f);
  f[139] = 5;
  console.log(f);
  const g = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  delete g[0];
  console.log(g);
  delete g[1];
  console.log(g);
  const h: boolean[] = new Array(3);
  h[1] = false;
  console.log(h);
  console.log('first', a, 'last');
  a.forEach((x, i, all) => { if (i === 0) console.log(all); });
  return 'done';
}
`);
});

test('console.log tells the holes of an array from the undefined it stores', async t => {
  await matchesNode(t, `
import { inspect } from 'node:util';
export function both(): string {
  const a: (number | undefined)[] = [1, , undefined, , , 4];
  console.log(a);
  a[8] = undefined;
  a.push(undefined);
  console.log(a);
  const s: (string | undefined)[] = new Array(3);
  s[1] = undefined;
  s.length = 5;
  console.log(inspect(s));
  a.forEach((x, i, all) => { if (i === 0) console.log(all, x); });
  return 'done';
}
`);
});

test('arrays after a computed format string and nested arrays show as Node.js shows them', async t => {
  await matchesNode(t, `
export function formatted(): string {
  const pick = (n: number): string => n > 0 ? '%j|%d|%s|%o' : 'x';
  console.log(pick(1), [1], [2.5], ['a'], [3]);
  console.log(pick(0), [1]);
  console.log([[1]], [[1, 2], [3]]);
  return 'done';
}
`);
});

test('typed arrays break lines at the console break length', async t => {
  await matchesNode(t, `
export function typed(): string {
  console.log(new Float64Array([0.123456, 0.123456, 0.123456, 0.123456, 0.123456, 0.123456]));
  console.log(new Float64Array([0.12, 0.12, 0.12, 0.12, 0.12, 0.12]));
  console.log(new Uint8Array(0));
  const values = new Float64Array(30);
  for (let i = 0; i < values.length; i++) values[i] = i * 1234.5;
  console.log(values);
  return 'done';
}
`);
});

test('console output of arrays that could change while the arguments run fails at conversion', async t => {
  await rejects(t, [
    ['a later argument changes the array', 'export function f(): string { const a = [1]; console.log(a, a.push(2)); return ""; }',
      /followed by an argument that may change it/u],
  ]);
});
