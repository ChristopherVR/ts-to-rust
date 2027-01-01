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

test('callbacks of one expression are iterator chains', t => {
  const rust = script(t, `
interface P { id: number; name: string; tags: string[]; boss?: P; on: boolean }
const people: P[] = [{ id: 1, name: 'ann', tags: ['a', 'b'], on: true }, { id: 2, name: 'bob', tags: [], on: false }, { id: 3, name: 'cy', tags: ['c'], on: true }];
function main(ps: P[], nums: number[], words: readonly string[], limit: number): void {
  console.log(ps.map(p => p.name), ps.map(p => p.id * 2), nums.map(n => n + limit), nums.map(String), nums.map((n, i) => n * i), words.map((w, i) => \`\${i}:\${w}\`));
  console.log(ps.filter(p => p.on).map(p => p.id), nums.filter(n => n > limit), nums.filter((n, i) => i !== 1), words.filter(w => w !== 'x'), words.filter(Boolean));
  console.log(ps.some(p => p.id === limit), ps.every(p => p.on), nums.some(n => n === limit), words.includes('x'), words.some(w => w === 'x'), nums.every(n => n > 0), !nums.some(n => n < 0), nums.some((n, i) => n === i));
  console.log(ps.find(p => p.id === 2)?.name, nums.find(n => n > limit), words.find(w => w.length > 1), ps.find(p => p.id === 99));
  console.log(ps.findIndex(p => p.id === 3), nums.findIndex(n => n === 77), nums.findIndex((n, i) => i === 1));
  console.log(nums.reduce((a, b) => a + b, 0), nums.reduce((a, b) => Math.max(a, b), -Infinity), words.reduce((a, b) => a + b, ''), nums.reduce((a, b) => a * b, 1), nums.reduceRight((a, b) => a - b, 0), nums.reduce((a, n, i) => a + n * i, 0), words.reduce((n, w) => n + w.length, 0));
  console.log(nums.map(() => 1), nums.map(n => n), words.map(w => w), nums.map(n => ({ n, twice: n * 2 })), nums.map(n => [n, n]), nums.map(n => n > 2 ? 'big' : 'small'), nums.map(n => n > 2 ? n : undefined), ps.map(p => p.boss), ps.map(p => p.tags.length));
  const fs = nums.map(n => () => n + 1); console.log(fs.map(f => f()));
  const at = new Map(ps.map(p => [p.name, p.id])); console.log(at.get('bob'), words.map(w => at.get(w) ?? 0), ps.map(p => p.tags.map(t => t + p.id).join()).join('|'));
  let seen = 0; const marks = nums.map(n => (seen += n)); console.log(marks, seen, nums.some(n => n > 0) === true, nums.some(n => isNaN(n)), words.every(w => w.startsWith('x')), ps.reduce((m, p) => m.set(p.id, p.name), new Map<number, string>()).size);
  console.log(nums.map(n => { const t = n * 2; return t + 1; }), nums.filter(n => { if (n > 2) return true; return false; }), words.map(w => w.toUpperCase()).filter(w => w > 'A').sort().reverse(), nums.reduce((a, n) => a && n > 0, true), nums.reduce((a, n) => a || n > 9, false));
  for (const t of ps.flatMap(p => p.tags)) console.log(t); ps.forEach(p => console.log(p.id)); ps.forEach((p, i) => { p.id += i; }); console.log(ps.map(p => p.id), [1, 2, 3].map(n => n * 2), [3, 1].some(n => n === limit), ps.map(p => p.name.length).reduce((a, b) => a + b, 0));
}
main(people, [1, 2, 3, 4], ['x', 'yy', '', 'x'], 2); main([], [], [], 0);
  `);
  for (const form of [/nums\.iter\(\)\.map\(\|&n\| n \+ limit\)\.collect::<Vec<_>>\(\)/u, /\.filter\(\|&&n\| n > limit\)\.copied\(\)/u,
    /nums\.contains\(&limit\)/u, /nums\.to_vec\(\)/u, /\.position\(\|&n\| n == 77\.0\)/u, /\.fold\(0\.0, \|a: f64, &b\| a \+ b\)/u,
    /\.all\(\|&n\| n > 0\.0\)/u]) assert.match(rust, form);
});

test('callbacks with statements are chains unless they leave early or change something outside', t => {
  const rust = script(t, `
interface Pt { x: number; y: number }
function area(pts: readonly Pt[]): number { let sum = 0; pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]!; sum += p.x * q.y - q.x * p.y; }); return sum / 2; }
function main(pts: readonly Pt[], rows: number[][], words: string[]): void {
  console.log(pts.map(p => { const { x, y } = p; return \`\${x} \${y}\`; }).join(' L '), pts.map((p, i) => { const k = p.x + i; const s = k * 2; return s > 3 ? 'big' : 'small'; }));
  console.log(rows.flatMap(r => r), rows.flatMap(r => r.map(v => v * 2)), words.flatMap(w => [w, w.length > 1 ? 'long' : 'short']), rows.flatMap((r, i) => [i, r.length]));
  console.log(rows.map(r => { const s = [...r].sort((a, b) => b - a); return s[0] ?? -1; }), rows.map(r => r.reduce((a, b) => { const c = a + b; return c; }, 0)), pts.filter(p => { const d = p.x * p.x + p.y * p.y; return d > 2; }).length);
  let last = ''; const prev = words.map(w => { const out = last + w; last = w; return out; }); console.log(prev, last, area(pts));
  const counts = words.reduce((m, w) => { m[w] = (m[w] ?? 0) + 1; return m; }, {} as Record<string, number>); console.log(counts, words.map(w => { if (w === 'x') return 1; for (const c of w) if (c === 'y') return 2; return 3; }));
  console.log(words.map(w => { try { return w === 'x' ? JSON.parse('{') as string : w; } catch { return 'bad'; } }), words.find(w => { const t = w.trim(); return t.length === 2; }), words.findIndex(w => { const t = w + 'q'; return t === 'q'; }));
  const grid = rows.map((r, y) => r.map((v, x) => ({ x, y, v }))); console.log(grid.flat().filter(c => c.v > 1).map(c => \`\${c.x},\${c.y}\`), rows.some(r => r.some(v => v === 3)), rows.every(r => r.length > 0 && r.every(v => v < 10)));
  console.log(words.map((w, i) => words.slice(i).join('')), words.map(w => words.indexOf(w)), words.map(w => ({ w })).map(({ w }) => w), Math.max(...rows.map(r => r.length)), words.map(w => +w || 0));
}
main([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }], [[1, 2], [3], []], ['x', 'yy', '', 'x']); main([], [], []);
  `);
  assert.match(rust, /rows\.iter\(\)\.flat_map\(/u);
});

test('fields and shared arrays change in one call', t => {
  const rust = script(t, `
class Log { lines: string[] = []; count = 0; seen = new Set<string>(); by = new Map<string, number>(); rec: Record<string, number> = {}; add(o: string, v: number): void { this.lines.push(o); this.lines.push('x', o); this.count++; --this.count; this.count++; this.seen.add(o); this.by.set(o, v); this.rec[o] = v; this.rec['k'] = 3; const n = this.count++; if (n > 100) this.count--; } }
const log = new Log(); const shared = [1]; const alias = shared; function put(x: number): void { alias.push(x); shared.push(2); } put(9); log.add('a', 1); log.add('b', 2); console.log(log.lines, log.count, log.seen.size, log.by.get('b'), log.rec, shared); let total = 0; function tick(): void { total++; total--; total++; } tick(); console.log(total);
class T { total = 0; n = 1; items: number[] = []; m = new Map<string, number>(); add(x: number, v: string): void { this.total += x; this.total -= 1; this.total *= 2; this.total /= x; this.total += this.n; this.total += this.twice(); this.items.push(this.items.length); this.items.push(this.total); this.m.set(v, (this.m.get(v) ?? 0) + 1); this.n++; } twice(): number { this.total += 1; return this.total * 2; } }
const made = new T(); made.add(3, 'a'); made.add(4, 'a'); console.log(made.total, made.n, made.items, made.m.get('a')); made.total += 2; made.total++; function addTo(o: T, v: number): void { o.total += v; o.n -= v; o.items.push(v); } addTo(made, 5); console.log(made.total, made.n, made.items.length, made);
  `);
  for (const form of [/o\.with_mut\(\|o\| \*o\.mut_total\(\) \+= v\);/u, /SHARED\.push\(2\.0\);/u,
    /TOTAL\.with_mut\(\|v\| \*v \+= 1\.0\);/u]) assert.match(rust, form);
});

test('callbacks that may fail collect into a Result', t => {
  const rust = script(t, `
function check(n: number): number { if (n < 0) throw new RangeError('negative ' + n); return n * 2; }
function all(ns: number[]): number[] { return ns.map(n => check(n)); }
function named(ns: number[]): string[] { return ns.map((n, i) => \`\${i}=\${check(n)}\`); }
function direct(ns: number[]): number[] { const out = ns.map(check); return out.map(n => check(n) + 1); }
function rows(ns: number[][]): number[][] { return ns.map(r => r.map(n => check(n))); }
for (const ns of [[1, 2], [3, -1, -2], []]) { try { console.log(all(ns), named(ns), direct(ns), rows([ns, ns])); } catch (e) { console.log((e as Error).name, (e as Error).message); } }
function caught(ns: number[]): string { try { return ns.map(n => check(n)).join(); } catch (e) { return 'caught ' + (e as Error).message; } finally { console.log('done'); } }
console.log(caught([1]), caught([-5, 1])); async function later(ns: number[]): Promise<number[]> { const a = ns.map(n => check(n)); await null; return a.map(n => check(n)); }
later([4]).then(v => console.log(v)); later([-4]).catch((e: Error) => console.log(e.message)); class T { constructor(private k: number) {} go(ns: number[]): number[] { return ns.map(n => this.one(n)); } one(n: number): number { return check(n - this.k); } } try { console.log(new T(1).go([1, 2])); new T(3).go([1]); } catch (e) { console.log(String(e)); }
  `);
  assert.match(rust, /^ *ns\.iter\(\)\.map\(\|&n\| check\(n\)\)\.collect::<Result<Vec<_>, _>>\(\)$/mu);
});

test('an empty list in a list is one of what the others hold', t => {
  script(t, `
for (const ns of [[1, 2], [3], []]) console.log(ns, ns.length);
const table = [['a'], [], ['b', 'c']]; table[1]!.push('z'); console.log(table, table.map(r => r.join('')));
const deep = [[[1], []], [], [[]]]; console.log(deep.length, deep[0]!.length, JSON.stringify(deep)); console.log([[], [1]].flat(), [[], ['q']].map(r => r.length)); function f(rows: number[][]): number { return rows.length; } console.log(f([[], [1]]), f([[]]));
  `);
});

test('fields of objects are read and written by methods', t => {
  const rust = script(t, `
class Node2 { text: string; keys: string[] = []; set_value = 1; value = 2; next: Node2 | undefined; len = 5; items: number[] = [1]; constructor(text: string) { this.text = text; } }
function link(a: Node2, b: Node2): void { a.next = b; b.text = a.text + '!'; a.value = b.value + a.value; b.set_value = a.value; a.len = a.keys.length; a.keys.push(b.text); }
const a = new Node2('a'), b = new Node2('b'); link(a, b); link(b, a); console.log(a.text, b.text, a.value, b.value, a.set_value, b.set_value, a.len, b.len, a.keys, b.keys, a.next?.text, b.next === a);
const shared: number[][] = [[1], [2]]; const row = shared[0]!; row.push(5); shared.push(row); row[1] = row[0]! + 1; console.log(shared, row.length * 2 < 5, shared[2]!.at(-1), row.length);
type P = { from_x: number; is_on: boolean; note?: string | undefined }; const p: P = { from_x: 1, is_on: true }; const q = p; q.from_x = p.from_x + 2; q.note = p.is_on ? 'on' : undefined; p.is_on = !q.is_on; console.log(p, q.note?.length, a.items.length, a.items[0]); a.items.push(a.items.length); console.log(a.items);
  `);
  for (const form of [/a\.set_next\(Some\(b\.clone\(\)\)\);/u, /a\.set_value\(b\.value\(\) \+ a\.value\(\)\);/u,
    /b\.set_text\(join_text!\(a\.get_text\(\), js!\("!"\)\)\);/u]) assert.match(rust, form);
});

test('items of arrays are read in one step', t => {
  const rust = script(t, `
type Pt = [number, number]; const a: Pt = [1, 2], b: Pt = [4, 6]; const pts: Pt[] = [a, b, a]; pts[2]![0] = 9;
function dist(p: Pt, q: Pt): number { const dx = q[0] - p[0], dy = q[1] - p[1]; return Math.hypot(dx, dy); }
function first(names: string[]): string { return names[0]! + names[1]!.length; } function head(ns: number[]): number { return ns[0]! * 2 + ns[ns.length - 1]!; }
const reg = new Map<string, number>(); const same = reg; same.set('a', 1); reg.set('b', 2); const entries = { entries: 3, items: 4 }; const e2 = entries; e2.entries++; e2.items = reg.size;
console.log(dist(a, b), a, pts, first(['ab', 'cde']), head([3, 4]), reg, same.get('a'), entries, e2.items + same.size); let i = 1; console.log(pts[i]![0], pts[i - 1]![1], pts.length, pts.at(-1)![0]);
  `);
  for (const form of [/q\.item\(0\.0\) - p\.item\(0\.0\)/u, /names\[0\]\.clone\(\)/u, /ns\.item\(ns\.len\(\) as f64 - 1\.0\)/u]) assert.match(rust, form);
});

test('counting loops are ranges where their end stays the same', t => {
  const rust = script(t, `
function sum(ns: readonly number[]): number { let t = 0; for (let i = 0; i < ns.length; i++) { if (ns[i]! < 0) continue; if (ns[i]! > 99) break; t += ns[i]! * i; } return t; }
function back(names: readonly string[]): string { let out = ''; for (let i = names.length - 1; i >= 0; i--) { out += names[i]! + i; } return out; }
function pairs(ns: readonly number[]): string[] { const out: string[] = []; outer: for (let i = 0; i < ns.length - 1; i++) { for (let j = i + 1; j < ns.length; j++) { if (ns[i] === ns[j]) continue outer; if (j > 5) break outer; out.push(\`\${i}\${j}\`); } } return out; }
function grows(): number { const ns = [1]; for (let i = 0; i < ns.length; i++) { if (ns.length < 6) ns.push(i); } return ns.length; }
function moves(n: number): number { let end = 5, c = 0; for (let i = 0; i < end; i++) { c++; if (c < 9 && n > 0) end++; } for (let i = 0; i < 4; i++) { if (i === 1) i++; c += i; } return c; }
function fns(): number[] { const fs: (() => number)[] = []; for (let i = 0; i <= 3; i++) { fs.push(() => i * 2); } return fs.map(f => f()); }
function edge(): number[] { const out: number[] = []; for (let i = 3; i < 3; i++) out.push(i); for (let i = 5; i >= 2; --i) out.push(i); for (let i = -2; i <= 2; i += 1) out.push(i); for (let k = 0; k < 2; k++) out.push(7); return out; }
console.log(sum([1, 2, -3, 4, 100, 5]), back(['a', 'b', 'c']), pairs([1, 2, 1, 3, 4, 5, 6, 7]), grows(), moves(1), moves(0), fns(), edge(), sum([]), back([]));
const text = 'héllo'; let codes = ''; for (let i = 0; i < text.length; i++) { codes += text.charCodeAt(i).toString(16) + ','; } console.log(codes); const grid = [[1, 2], [3, 4]]; let s = 0; for (let y = 0; y < grid.length; y++) for (let x = 0; x < grid[y]!.length; x++) s += grid[y]![x]! * (x + 1); console.log(s); const shared = [5, 6]; const alias = shared; for (let i = 0; i < shared.length; i++) { if (i === 0) alias.push(7); s += shared[i]!; } console.log(s, alias);
  `);
  for (const form of [/for i in 0\.\.ns\.len\(\) as i64 \{/u, /for i in \(0\.\.names\.len\(\) as i64\)\.rev\(\) \{/u, /for i in -2_i32\.\.=2 \{/u]) assert.match(rust, form);
});

test('lengths are compared as Rust compares them', t => {
  const rust = script(t, `
function look(ns: readonly number[], t: string): string { const r: string[] = []; if (ns.length === 0) r.push('none'); if (ns.length) r.push('some'); if (!ns.length) r.push('no'); if (ns.length > 0 && t.length >= 1) r.push('both'); if (ns.length === t.length) r.push('same'); if (ns.length > 2) r.push('3+'); if (ns.length < 1) r.push('<1'); if (ns.length !== 2) r.push('!2'); if (ns.length - 1 > 0) r.push('2+'); if (ns.length >= 0) r.push('always'); if (ns.length < 0) r.push('never'); if (1 + ns.length > 2) r.push('p'); return r.join(); }
console.log(look([], ''), look([1], 'a'), look([1, 2, 3], 'ab')); const a = [1], b = a; b.push(2); const q = [a, b]; while (q.length) { const x = q[0]!; q.shift(); if (x.length > 1) x.push(9); if (x.length === 0) break; } console.log(a, b.length ? 'y' : 'n', !b.length, a.length == b.length, a.length > 1.5, a.length === 3, b.length > 0);
const c = new Uint8Array(0); console.log(c.length === 0, c.length ? 1 : 2, Boolean(a.length), a.length && 'kept', 'x'.length === 0);
  `);
  for (const form of [/if ns\.is_empty\(\) \{/u, /if !ns\.is_empty\(\) && !t\.is_empty\(\) \{/u, /if ns\.len\(\) == t\.len\(\) \{/u, /if ns\.len\(\) > 2 \{/u]) assert.match(rust, form);
});

test('callbacks with an index or a block are chains', t => script(t, `
const ns = [1, -2, 3, 4]; console.log(ns.map((_, i) => i), ns.map((n, i) => n * i), ns.map((n, i) => i - n * i), ns.some((n, i) => i > n), ns.filter((_, i) => i % 2 === 0), ns.map((n, i) => \`\${i}:\${n}\`), ns.reduce((a, n, i) => a + n * i, 0), ns.findIndex((n, i) => n === i + 2));
console.log(ns.filter(n => { const m = n * 2; return m > 0; }).map(n => n + 1).filter(n => { const k = n; return k !== 4; }).map(n => String(n)).join('|'), ns.map(n => { const s = '{' + n; return s; }).map(s => s.length));
`));

test('loops over a shared array are ranges only where nothing in them changes an array', t => {
  const rust = script(t, `
type P = { x: number; tags: number[] }; const all: P[] = [{ x: 1, tags: [1] }, { x: 2, tags: [] }]; const alias = all;
function grow(ps: P[]): void { if (ps.length < 5) ps.push({ x: ps.length, tags: [] }); } function dist(a: P, b: P): number { return Math.abs(a.x - b.x); }
function viaFn(ps: P[]): number { let n = 0; for (let i = 0; i < ps.length; i++) { grow(alias); n++; } return n; }
function viaClosure(ps: P[]): number { const f = (): void => { if (ps.length < 7) ps.push({ x: 0, tags: [] }); }; let n = 0; for (let i = 0; i < ps.length; i++) { f(); n++; } return n; }
function viaCallback(ps: P[]): number { let n = 0; for (let i = 0; i < ps.length; i++) { [1].forEach(() => { if (alias.length < 9) alias.push({ x: 9, tags: [] }); }); n++; } return n; }
function shrink(ps: P[]): number { let n = 0; for (let i = 0; i < ps.length; i++) { if (ps[i]!.x === 9) ps.splice(i, 1); n++; } return n; }
function cut(ps: P[]): number { let n = 0; for (let i = 0; i < ps.length; i++) { if (i === 3) ps.pop(); n++; } return n; }
function quietOne(ps: P[]): number { let t = 0; for (let i = 0; i < ps.length - 1; i++) { if (ps[i]!.x < 0) continue; t += dist(ps[i]!, ps[i + 1]!); } for (let i = 0; i < ps.length; i++) { for (let j = ps.length - 1; j > i; j--) { if (ps[i] === ps[j]) t++; } ps[i]!.x += 1; } return t; }
function local(ps: P[]): number[] { const out: number[] = []; for (let i = 0; i < ps.length; i++) { out.push(ps[i]!.x); } return out; }
console.log(viaFn(all), alias.length, viaClosure(all), all.length, viaCallback(all), all.length, shrink(all), all.length, quietOne(all), local(all), cut(all), all.length);
  `);
  const body = name => rust.slice(rust.indexOf(`fn ${name}(`)).split('\n}')[0];
  assert.match(body('quiet_one'), /for i in 0\.\.ps\.len\(\) as i64 - 1 \{/u);
  for (const name of ['via_fn', 'via_closure', 'via_callback', 'shrink', 'cut']) assert.doesNotMatch(body(name), /for i in 0\.\./u, name);
});

test('loops that count down are ranges in reverse', t => {
  const rust = script(t, `
function down(ns: readonly number[], lo: number): string { let r = ''; for (let i = ns.length - 1; i > 0; i--) r += i; for (let i = 5; i > 2; i--) r += i; for (let j = 3; j > -1; j--) r += j; const k = ns.length > 2 ? 1 : 0; for (let j = 4; j > k; --j) r += j + '.'; for (let j = 2; j > 1; j--) r += 'one'; for (let j = 2; j > 2; j--) r += 'none'; return r + lo; }
console.log(down([1, 2, 3, 4], 2), down([], 0), down([9], 1)); function fill(): number[] { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); } return t; } console.log(fill()[255], fill().length);
let a = 7, b = 0; while (a > 0) { a -= 2; b += 1; } console.log(a, b, (a + 1) * 2 - 3, 1 - (a - b)); const u = new Uint32Array(3); for (let i = 0; i < u.length; i++) u[i] = i * 4294967295; console.log(u);
  `);
  for (const form of [/for j in \(k \+ 1\.\.=4\)\.rev\(\) \{/u, /for i in \(1_i64\.\.ns\.len\(\) as i64\)\.rev\(\) \{/u]) assert.match(rust, form);
});

test('constructors give fields their values where the object is made', t => {
  const rust = script(t, `
class A { n = 1; readonly tag: string; list: number[] = []; constructor(tag: string, public extra = 5) { this.tag = tag; if (extra > 5) this.n = 2; } }
class B extends A { size: number; label = 'b'; constructor(size: number, tag: string) { super(tag + '!', size); this.size = size; this.list.push(size); this.label += tag; } show(): string { return [this.n, this.tag, this.list, this.size, this.label, this.extra].join('|'); } }
let calls = ''; const c = (s: string): string => { calls += s; return s; };
class C { b = c('b'); a: string; z: string; constructor(x: string) { this.z = c('z' + x); this.a = c('a' + this.z); } }
class D { x: number; y: number; next?: D; constructor(x: number, y: number) { this.y = x; this.x = y; } swap(): D { return new D(this.x, this.y); } }
class E1 extends Error { code: number; constructor(m: string, code: number) { super(m); this.name = 'E1'; this.code = code; } }
class E2 extends E1 { constructor(m: string) { super(m + '?', 7); this.name = 'E2'; } }
class F { v: number; w: number; constructor(v: number) { v += 1; this.v = v; v += 1; this.w = v; } }
console.log(new A('q').extra, new B(6, 't').show(), new B(2, 'u').show()); const k = new C('x'); console.log(k.a, k.b, k.z, calls); const d = new D(1, 2).swap(); console.log(d.x, d.y, d.next === undefined);
try { throw new E2('m'); } catch (e) { if (e instanceof E1) console.log(e.name, e.message, e.code, e instanceof E2, String(e)); } const f = new F(1); console.log(f.v, f.w); class G { f: (s: string) => string; t: string; constructor(o: { f?: (s: string) => string }) { const g = o.f || ((s: string) => s + '.'); this.f = g; this.t = this.f('t'); } } class H { readonly ids: readonly string[]; all: string[]; constructor(ids: readonly string[], more: { all: readonly string[] }) { this.ids = ids; this.all = more.all.slice(); this.all.push('x'); } } const given = ['a']; console.log(new H(given, { all: given }).all, new H(given, { all: [] }).ids, given); console.log(new G({}).t, new G({ f: s => s + s }).t, new G({}).f('u'));
console.log([2.5, -2.5, -0.2, 0.49999999999999994, NaN, -Infinity, 1e300, 4503599627370497.5, -0.5].map(v => Math.round(v)), Object.is(Math.round(-0.3), -0));
  `);
  assert.match(rust, /-> D \{\s*Handle::new\(DTsrObject::D \{\s*x: y,\s*y: x,\s*next: None,?\s*\}\)\s*\}/u);
  assert.match(rust, /__tsr_int_ops::round\(v\)/u);
});
