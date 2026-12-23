import { test } from 'node:test';
import { compareAwaited, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

const OPTIONAL = `
type Range = [start: number, end?: number];
function span(r: Range): number { const [start, end = start + 10] = r; return end - start; }
function describe(r: Range): string { return r.length + ':' + r[0] + ':' + r[1] + ':' + JSON.stringify(r); }
export function ranges(): string {
  const a: Range = [1];
  const b: Range = [2, 5];
  return [span(a), span(b), describe(a), describe(b), describe([3])].join(' ');
}

type Explicit = [a: number, b?: number | undefined];
export function absentOrUndefined(): string {
  const xs: Explicit[] = [[1], [1, undefined], [1, 2]];
  console.log(xs);
  console.log(xs[0], xs[1]);
  return xs.map(x => x.length + JSON.stringify(x) + x.join(',') + String(x) + \`\${x}\`).join(' ');
}

type Version = readonly [major: number, minor?: number, patch?: number];
function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d !== 0) return d; }
  return 0;
}
const parse = (text: string): Version => {
  const [major = 0, minor, patch] = text.split('.').map(Number);
  if (minor === undefined) return [major];
  return patch === undefined ? [major, minor] : [major, minor, patch];
};
export function versions(): string {
  const all = ['1.2.3', '1', '1.2', '0.9'].map(parse);
  all.sort(compare);
  return all.map(v => v.join('.')).join(' ') + ' ' + JSON.stringify(all);
}

function connect(name: string, retries = 3, verbose = false): string { return name + retries + verbose; }
export function spreads(): string {
  const calls: [name: string, retries?: number, verbose?: boolean][] = [['a'], ['b', 1], ['c', 2, true]];
  const range: Range = [4, 9];
  const open: Range = [2];
  const all = [0, ...range, 1, ...open];
  return calls.map(args => connect(...args)).join(' ') + calls.map(c => c.length).join('') + all.join()
    + Math.max(...range.map(v => v ?? 0)) + ' ' + range.indexOf(9) + open.includes(4) + [...open].length
    + range.map((x, i) => (x ?? 0) * i).join('|');
}

type Cell = [value: string, width?: number, align?: 'left' | 'right'];
export function cells(): string {
  const rows: Cell[] = [['a'], ['b', 3], ['c', 4, 'right']];
  console.log(rows);
  console.log(rows[0]);
  let out = rows.map(([v, w = 1, a = 'left']) => \`\${v}:\${w}:\${a}\`).join(' ');
  for (const [v, , align] of rows) out += v + align;
  return out + JSON.stringify(rows, null, 2);
}

// Writes, and the sharing they show.
type Pair = [string, number?];
function bump(p: Pair): void { p[1] = (p[1] ?? 0) + 1; p[0] = p[0] + '!'; }
class Cursor {
  pos: [line: number, col?: number] = [1];
  move(col: number): void { this.pos[1] = col; }
  show(): string { const [l, c = 0] = this.pos; return l + ':' + c + ':' + this.pos.length; }
}
export function writes(): string {
  const p: Pair = ['a'];
  const alias = p;
  const before = JSON.stringify(p) + p.length;
  bump(p);
  const found = new Map<string, Pair>([['x', ['x']]]);
  const got = found.get('x');
  if (got) got[1] = 7;
  const cursor = new Cursor();
  const first = cursor.show();
  cursor.move(4);
  return before + JSON.stringify(alias) + alias.length + p.join('|') + JSON.stringify([...found]) + first + cursor.show();
}

// A later read after assignment and narrowing by length or presence.
function show(r: Range): string {
  if (r.length === 1) return 'open ' + r[0];
  const end = r[1];
  return end === undefined ? 'none' : 'to ' + end.toFixed(1);
}
function last(r: Range): number { return r[1] !== undefined ? r[1] : r[0]; }
export function narrowing(): string {
  const r: Range = [1];
  if (r[1] === undefined) r[1] = r[0] + 5;
  let s: Range = [0];
  for (let i = 0; i < 3; i++) { const [c, t = 0] = s; s = [c + 1, t + i]; }
  let [x, y = 10]: Range = [1];
  x += y;
  return show([1]) + show([1, 2]) + last([5]) + last([5, 6]) + JSON.stringify(r) + JSON.stringify(s) + x + ':' + y;
}
`;

const REST = `
type NonEmpty = [string, ...number[]];
function summary(v: NonEmpty): string {
  const [name, ...rest] = v;
  let total = 0;
  for (const n of rest) total += n;
  return name.toUpperCase() + '=' + total + '/' + v.length + v[0];
}
function sum(...values: number[]): number { return values.reduce((a, b) => a + b, 0); }
export function nonEmpty(): string {
  const items: NonEmpty[] = [['a'], ['b', 1, 2, 3]];
  console.log(items);
  const row: NonEmpty = ['r', 4, 5, 6];
  const [label, ...nums] = row;
  const copy: (string | number)[] = [...row, 'end'];
  return items.map(summary).join(',') + ' ' + JSON.stringify(items) + label + sum(...nums) + copy.join(',') + row.includes(5)
    + row.map(x => typeof x).join('') + nums.length + (row[2] ?? -1) + (row[9] ?? 'none');
}

type Route = [method: 'GET' | 'POST', path: string, ...middleware: string[]];
const routes: Route[] = [['GET', '/'], ['POST', '/a', 'auth', 'log']];
export function routing(): string {
  return routes.map(([m, p, ...mw]) => m + ' ' + p + ' [' + mw.join(',') + ']' + mw.length).join('; ')
    + routes.map(r => r.length).join() + JSON.stringify(routes) + routes[1]![2];
}

interface Command { argv: [name: string, ...args: number[]] }
export function commands(): string {
  const table = new Map<string, Command>();
  table.set('a', { argv: ['sum', 1, 2] });
  table.set('b', { argv: ['none'] });
  const out: string[] = [];
  for (const [key, { argv: [name, ...args] }] of table) out.push(key + name + sum(...args));
  for (const command of table.values()) {
    out.push(String(command.argv.length));
    for (const item of command.argv) out.push(typeof item === 'number' ? item.toFixed(1) : item);
  }
  return out.join() + JSON.stringify([...table.values()]);
}

type Task = [id: number, label: string, done?: boolean];
export function tasks(): string {
  const list: Task[] = [[1, 'x'], [2, 'y', true]];
  console.log(list);
  const [id, label, done = false] = list[0]!;
  list[1]![1] = 'z';
  const sorted = [...list].sort((a, b) => b[0] - a[0]);
  return id + label.toUpperCase() + done + JSON.stringify(sorted) + sorted.map(t => t[1] + t.length).join()
    + list[1]![0].toFixed(1) + list.find(t => t[2])?.[1] + String(list[0]);
}

function call(...args: [name: string, count?: number]): string {
  const [n, c = 1] = args;
  return n + c + args.length + JSON.stringify(args);
}
export function restTuples(): string { return call('a') + call('b', 2); }

// Tuples of one type, and nested ones.
export function nested(): string {
  const labeled: [string, [number, number?]][] = [['p', [1]], ['q', [2, 3]]];
  const [n, [x, y = x]] = labeled[0]!;
  const pairs: [string, number[]][] = [['p', [1, 1]]];
  const [m, [z = 0]] = pairs[0]!;
  return n + x + y + m + z + labeled.map(([name, [a, b]]) => name + a + b).join();
}

function useState<T>(initial: T): [value: () => T, set: (next: T) => void] {
  let value = initial;
  return [() => value, next => { value = next; }];
}
function useToggle(initial: boolean): [value: boolean, toggle: (force?: boolean) => boolean, label?: string] {
  let v = initial;
  return [v, (force?: boolean) => { v = force ?? !v; return v; }];
}
export function hooks(): string {
  const [count, setCount] = useState(1);
  setCount(count() + 4);
  const [value, toggle, label = 'x'] = useToggle(false);
  return count() + ' ' + value + toggle() + label;
}
export function assignments(): string {
  const r: NonEmpty = ['a', 1, 2];
  let name = '', first: number | undefined = 0;
  [name, first] = r;
  const p: [number, number?] = [1];
  [p[0], p[1]] = [5, p[0]];
  let a = 0, b: number | undefined, c = 0;
  [a, b = 7] = p;
  [c] = p;
  const tail = r.slice(1);
  const joined = [name, ...tail, ...r];
  return \`\${name}\${first}\${a}\${b}\${c}\${tail.join()}\${r.at(-1)}\${joined.length}\` + JSON.stringify(p) + r.length
    + (typeof r[1] === 'number' ? r[1] + 1 : 0);
}
`;

const UNIONS = `
type Result = [ok: true, value: number] | [ok: false, error: string];
function parse(text: string): Result { const n = Number(text); return Number.isNaN(n) ? [false, 'bad ' + text] : [true, n]; }
function show(r: Result): string {
  if (!r[0]) { const [, message] = r; return message.toUpperCase(); }
  const [ok, value] = r;
  return \`\${ok} \${value.toFixed(1)}\`;
}
export function results(): string {
  const out: string[] = [];
  for (const t of ['1', 'x', '3']) {
    const r = parse(t);
    if (r[0]) out.push('ok ' + (r[1] + 1));
    else out.push(r[1].toUpperCase());
    const [ok, v] = parse(t);
    out.push(\`\${ok}:\${v}\`);
    out.push(show(r));
  }
  console.log(parse('2'));
  const all: Result[] = [[true, 1], [false, 'no']];
  return out.join(',') + JSON.stringify(parse('5')) + all.filter(r => r[0]).length;
}

type Lookup = [error: string | undefined, value?: number];
function find(key: string): Lookup { return key === 'a' ? [undefined, 1] : ['missing']; }
export function lookups(): string {
  const out: string[] = [];
  for (const k of ['a', 'z']) {
    const [error, value] = find(k);
    out.push(error ?? 'ok ' + value);
    out.push(JSON.stringify(find(k)) + find(k).length);
  }
  return out.join(' ');
}

export function options(): string {
  const table: Record<string, [number, number?]> = { a: [1], b: [2, 3] };
  const flags: [string, number, boolean?][] = [['a', 1], ['b', 2, true]];
  const byName = new Map(flags.map(([n, v]) => [n, v]));
  const set = flags.filter(([, , f]) => f).map(h => h[0]);
  return byName.get('b') + set.join() + Object.entries(table).map(([k, [x, y = x]]) => k + x + y).join() + JSON.stringify(table);
}
`;

test('tuples with optional elements: length, reads, defaults, spreads, printing and writes', async t => {
  await matchesNode(t, OPTIONAL);
});

test('tuples with rest elements, nested tuples and hook-like pairs', async t => {
  await matchesNode(t, REST);
});

test('unions of tuples narrow by their first element', async t => {
  await matchesNode(t, UNIONS);
});

test('elements of tuples of one type are written, and every name of the tuple sees it', async t => {
  await matchesNode(t, `
export function counts(): string {
  const table = new Map<string, [hits: number, misses: number]>();
  for (const key of ['a', 'b', 'a']) { const entry = table.get(key) ?? [0, 0]; entry[0] += 1; table.set(key, entry); }
  const found = table.get('a');
  if (found) found[1] = 4;
  return JSON.stringify([...table]);
}
export function cells(): string {
  const grid: [number, number][] = [[0, 0], [1, 1]];
  for (const cell of grid) cell[0] += 10;
  const origin: [number, number] = [0, 0];
  const moved = origin;
  moved[1] = 5;
  return JSON.stringify([grid, origin]);
}
`);
});

test('optional tuples in async functions and closures', async t => {
  await compareAwaited(t, `
type Step = [name: string, delay?: number];
async function runStep([name, delay = 0]: Step): Promise<[string, number?]> {
  await Promise.resolve();
  return delay ? [name, delay] : [name];
}
export async function steps(): Promise<string> {
  const list: Step[] = [];
  list.push(['a']);
  list.push(['b', 2]);
  let out = '';
  for (const step of list) {
    const result = await runStep(step);
    const [n, d = -1] = result;
    out += n + d + result.length;
  }
  const total = () => list.reduce((sum, [, d = 1]) => sum + d, 0);
  list.push(['c', 3]);
  return out + total() + JSON.stringify(await Promise.all(list.map(runStep)));
}
`, ['steps']);
});

test('changes that would move tuple elements fail at conversion', async t => {
  const head = 'type R = [number, string?];';
  await rejects(t, [
    ['push of mixed elements', `${head} export function f(): number { const r: R = [1]; r.push(2); return r.length; }`,
      /push of a tuple with optional or rest elements is unsupported/u],
    ['pop', 'export function f(): number { const r: [number, number?] = [1, 2]; r.pop(); r.pop(); return r[0]; }',
      /pop of a tuple is unsupported/u],
    ['splice', `${head} export function f(): number { const r: R = [1]; r.splice(0, 1); return r[0]; }`,
      /splice of a tuple with optional or rest elements is unsupported/u],
    ['length', 'export function f(): number { const r: [number, number?] = [1, 2]; r.length = 1; return r.length; }',
      /setting the length of a tuple/u],
    ['a write past the required elements', 'export function f(): number { const r: [number, number?, number?] = [1]; r[2] = 3; return r.length; }',
      /written at a literal index no further than its required elements/u],
    ['a computed write', 'export function f(): number { const r: [number, number?] = [1]; for (let i = 0; i < 2; i++) r[i] = i; return r.length; }',
      /written at a literal index no further than its required elements/u],
    ['a tuple holding itself', 'export function f(): string { type Chain = [number, Chain?]; const c: Chain = [1, [2]]; return JSON.stringify(c); }',
      /Chain/u],
    ['a record holding itself through a mixed tuple', 'interface Item { pair: [Item?, number?] }\nexport function f(): string { const t: Item = { pair: [] }; return JSON.stringify(t); }',
      /supported/u],
    ['a mutable array view', `${head} function add(list: (number | string | undefined)[]): void { list.push('x'); }
export function f(): number { const r: R = [1]; add(r); return r.length; }`,
      /cannot be given where an array that can change is expected/u],
  ]);
});
