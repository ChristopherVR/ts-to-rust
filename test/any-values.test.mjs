import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('array and string methods of any values match Node', t => compareStrings(t, String.raw`
export function called(): string {
  const data: any = JSON.parse('{"users":[{"name":"ann","langs":["ts"],"age":30},{"name":"bo","age":17}],"tag":"a,b"}');
  const names = data.users.map((u: any) => u.name.toUpperCase());
  const found = data.users.find((u: any) => u.name === 'bo');
  const first = data.users.slice(0, 1);
  const parts = data.tag.split(',');
  const out: string[] = [names.join(), JSON.stringify(found), JSON.stringify(first), parts.join('|'), String(data.tag.includes('a,'))];
  data.users.forEach((u: any) => out.push(u.name.charAt(0) + u.age.toFixed(1)));
  try { const bad = data.tag.map((x: any) => x); out.push(bad.join()); } catch (e) { out.push((e as Error).message); }
  try { const none = data.nothing.map((x: any) => x); out.push(none.join()); } catch (e) { out.push((e as Error).message); }
  try { const up = data.users.toUpperCase(); out.push(up); } catch (e) { out.push((e as Error).message); }
  try { const f = data.users[0].langs.toFixed(2); out.push(f); } catch (e) { out.push((e as Error).message); }
  out.push(String(data.users.some((u: any) => u.age)), String(data.users.length), String(data.tag.indexOf('b')), data.tag.slice(-1), String(data.users.includes(1)));
  return out.join(' ');
}
`, ['called']));

test('callbacks over any arrays match Node', t => compareStrings(t, `
export function mapped(): string {
  const data: any = JSON.parse('{"users":[{"a":"q","n":2},{"a":"r","n":1}],"word":"abc"}');
  const big = data.users.filter((u: any) => u.n > 1);
  const names = data.users.map((u: any) => u.a.toUpperCase() + u.n);
  let total = 0;
  data.users.forEach((u: any) => { total += u.n; });
  const sum = data.users.reduce((s: number, u: any) => s + u.n, 0);
  return [JSON.stringify(big), names.join(), total, sum, data.users.findIndex((u: any) => u.a === 'r'), data.users.every((u: any) => u.n),
    data.word.includes('b'), data.word.indexOf('c'), data.word.lastIndexOf('a'), data.word.slice(1), data.word.at(-1), data.word.concat('d', 1),
    data.word.split('').join('-'), data.word.padStart(5, '*'), data.users.length].map(String).join(' ');
}
`, ['mapped']));

test('arithmetic and comparisons of any values match Node', t => compareStrings(t, `
export function operated(): string {
  const d: any = JSON.parse('{"n":5,"s":"7","b":true,"z":null,"a":[1,2],"o":{},"w":"b","x":"10"}');
  const out: unknown[] = [];
  out.push(d.n + 1, d.s + 1, 1 + d.s, d.b + 1, d.z + 1, d.missing + 1, d.a + 1, d.o + '!', 'v=' + d.n, d.n + d.n, d.s + d.n);
  out.push(d.n - 1, d.s - 1, d.n * d.s, d.n / d.z, d.n % 3, d.n ** 2, -d.s, +d.x, d.a - 1, d.o * 2);
  out.push(d.n > 4, d.s < d.x, d.s > 6, d.missing < 1, d.z <= 0, d.w >= 'a', d.x < d.s, d.a < d.o);
  let total = 0;
  total += d.n; total -= d.s; total *= d.x;
  let loose: any = d.n;
  loose += 1; loose += 'q'; loose += d.n;
  let text = 't';
  text += d.a;
  out.push(total, loose, text);
  return out.map(v => String(v)).join(' ');
}
`, ['operated']));

test('flatMap of an any value is refused', t => rejects(t, [
  ['flatMap of an any value', `export function f(): string { const d: any = JSON.parse('[[1]]'); return String(d.flatMap((x: any) => x)); }`,
    /unsupported/u],
]));
