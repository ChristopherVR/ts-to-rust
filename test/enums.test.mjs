// TypeScript enums compile as the JavaScript TypeScript emits for them: members are their
// values, and an enum used as a value is its object, with the reverse mapping of numbers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareAwaited, compareStrings, rejects, success, workspace } from './support/compare.mjs';

test('numeric, string and mixed enum members are their values', async t => {
  await compareStrings(t, `
enum Color { Red, Green = 5, Blue }
enum Kind { A = 'a', B = 'b' }
enum Mixed { No = 0, Yes = 'YES' }
const enum C { X = 1, Y = X << 2, Z = Y | 1 }
function show(c: Color): string { return \`\${c} \${c === Color.Blue} \${c + 1} \${typeof c}\`; }
function name(k: Kind): string { switch (k) { case Kind.A: return 'is a'; case Kind.B: return 'is b ' + k; } }
function mixed(m: Mixed): string { return typeof m === 'number' ? 'n' + m : 's' + m; }
export function numbers(): string {
  let c: Color = Color.Red;
  c = Color.Blue;
  const list: Color[] = [Color.Blue, Color.Red, Color.Green];
  list.sort((x, y) => x - y);
  return \`\${c} \${Color.Green} \${show(c)} \${String(Color['Red'])} \${list.join()}\`;
}
export function strings(): string { return name(Kind.B) + name(Kind.A) + Kind.A.toUpperCase() + \`\${Kind.B}\`; }
export function constants(): string { return String(C.X + C.Y + C.Z) + mixed(Mixed.No) + mixed(Mixed.Yes); }
`, ['numbers', 'strings', 'constants']);
});

test('an enum used as a value is its object, with the reverse mapping of numbers', async t => {
  await compareStrings(t, `
enum Color { Red, Green }
enum Mixed { No = 0, Yes = 'YES' }
enum Word { Red = 'r', Green = 'g' }
enum Sparse { High = 10, Low = 2, Minus = -1 }
export function objects(): string {
  return Color[0] + Object.keys(Color).join() + Object.values(Color).join() + Object.keys(Mixed).join()
    + Object.values(Mixed).join() + Object.keys(Sparse).join() + Object.values(Word).join();
}
export function loops(): string {
  let out = '';
  for (const key in Color) out += key + ';';
  return out + JSON.stringify(Color) + JSON.stringify(Object.entries(Color)) + JSON.stringify(Sparse) + JSON.stringify(Word);
}
export function reverse(): string {
  const n: number = 1;
  const k: Color = Color.Green;
  return \`\${Color[n]} \${Color[k]} \${Color[7] === undefined} \${Sparse[-1]} \${Sparse[Sparse.High]}\`;
}
export function names(): string {
  const keys = Object.keys(Color).filter(k => isNaN(Number(k)));
  return keys.map(k => \`\${k}=\${Color[k as keyof typeof Color]}\`).join();
}
function values(e: typeof Word): string { return Object.values(e).join(); }
function generic<T extends Record<string, string>>(e: T): string { return Object.keys(e).join(); }
export function passed(): string {
  const s: string = 'Green';
  const bad: string = 'Nope';
  const c = Word[s as keyof typeof Word];
  const d = Word[bad as keyof typeof Word] ?? 'none';
  return values(Word) + generic(Word) + ('Red' in Word) + ('Blue' in Word) + Object.values(Word).includes('r' as Word) + \` \${c} \${d}\`;
}
`, ['objects', 'loops', 'reverse', 'names', 'passed']);
});

test('enums as types: records and maps keyed by them, fields, defaults, flags and switches', async t => {
  await compareStrings(t, `
enum Color { Red, Green, Blue }
enum Kind { A = 'a', B = 'b' }
enum Flags { None = 0, Read = 1 << 0, Write = 1 << 1, All = Read | Write }
enum Shape { Circle, Square }
enum Level { Low, High }
const colors: Record<Color, string> = { [Color.Red]: 'red', [Color.Green]: 'green', [Color.Blue]: 'blue' };
const byKind: Record<Kind, number> = { [Kind.A]: 1, b: 2 };
type Figure = { kind: Shape.Circle; r: number } | { kind: Shape.Square; side: number };
class Item { level: Level = Level.High; constructor(public kind: Level = Level.Low) {} }
function pick(x?: Level): Level { return x ?? Level.High; }
function area(s: Figure): number { switch (s.kind) { case Shape.Circle: return 3 * s.r * s.r; case Shape.Square: return s.side * s.side; } }
export function keyed(): string {
  const m = new Map<Color, string>([[Color.Blue, 'B']]);
  m.set(Color.Red, 'R');
  const s = new Set<Kind>([Kind.B]);
  return colors[Color.Green] + byKind[Kind.B] + m.get(Color.Blue) + [...m.keys()].join() + s.has(Kind.B)
    + Object.entries(colors).join(';') + Object.keys(byKind).join();
}
export function fields(): string {
  const items = [new Item(), new Item(Level.High)];
  return items.map(i => \`\${i.level}:\${i.kind}\`).join() + pick() + pick(Level.Low) + (pick(Level.Low) ? 't' : 'f');
}
export function flags(): string {
  let f: Flags = Flags.None;
  f |= Flags.Write;
  f |= Flags.Read;
  f &= ~Flags.Write;
  const all = Flags.All;
  const has = (value: Flags, flag: Flags): boolean => (value & flag) === flag;
  const out: string[] = [];
  for (const v of Object.values(Flags)) out.push(typeof v === 'number' ? String(v * 2) : v.toLowerCase());
  const numbers = Object.values(Flags).filter(v => typeof v === 'number') as Flags[];
  return \`\${f} \${has(all, Flags.Read)} \${has(f, Flags.Write)} \${Flags[all]} \${f ? 'y' : 'n'} \${out.join()} \${numbers.map(n => Flags[n]).join()}\`;
}
export function figures(): string {
  const shapes: Figure[] = [{ kind: Shape.Circle, r: 1 }, { kind: Shape.Square, side: 2 }];
  return shapes.map(area).join();
}
`, ['keyed', 'fields', 'flags', 'figures']);
});

test('a number no member of a numeric enum has takes no case of a switch', async t => {
  await compareStrings(t, `
enum Color { Red, Green }
function name(c: Color): string { let out = ''; switch (c) { case Color.Red: out = 'r'; break; case Color.Green: out = 'g'; break; } return out + '.'; }
function code(c: Color): string | undefined { switch (c) { case Color.Red: return 'r'; case Color.Green: return 'g'; } }
function early(c: Color): string { switch (c) { case Color.Red: return 'r'; case Color.Green: return 'g'; } return 'other'; }
const seen: string[] = [];
function visit(c: Color): void { switch (c) { case Color.Red: seen.push('r'); break; case Color.Green: seen.push('g'); } }
export function run(): string {
  const n: number = Number('7');
  visit(n);
  visit(Color.Green);
  return name(n) + name(Color.Green) + code(n) + code(Color.Red) + early(n) + early(Color.Green) + seen.join();
}
`, ['run']);
});

test('computed and merged members are what the modules compute as they load', async t => {
  await compareStrings(t, `
const base = 'abc';
enum Size { Small = base.length, Twice = Small * 2 }
enum Merged { A, B }
enum Merged { C = 10, D }
export function run(): string {
  enum Local { P, Q }
  return \`\${Size.Small} \${Size.Twice} \${Object.keys(Size).join()} \${Size[Size.Twice]} \`
    + Object.keys(Merged).join() + Merged.D + Merged[10] + Merged.B + Local.Q + Local[0];
}
`, ['run']);
});

test('enums are exported and imported across modules', async t => {
  await compareStrings(t, `
import Kind, { Dir, Speed, flip } from './shapes';
import * as lib from './shapes';
export { Dir as Direction };
export enum Public { One = 1, Two }
export function run(): string {
  return flip(Dir.Up) + flip(lib.Dir.Down) + (Speed.Slow + Speed.Fast) + lib.Speed.Fast + Object.keys(lib.ShapeKind).join()
    + lib.Dir['Up'] + Public.Two + Public[1] + Kind.Square;
}
export function objects(): string { return [Dir, lib.Dir].map(d => Object.values(d).join('/')).join() + Object.keys(Kind).length; }
`, ['run', 'objects'], { 'shapes.ts': `
export enum ShapeKind { Circle, Square }
export enum Dir { Up = 'UP', Down = 'DOWN' }
export const enum Speed { Slow = 1, Fast = 10 }
export default ShapeKind;
export function flip(d: Dir): Dir { return d === Dir.Up ? Dir.Down : Dir.Up; }
` });
});

test('enum statuses travel through objects, collections and async functions', async t => {
  await compareAwaited(t, `
enum Status { Idle = 'idle', Busy = 'busy' }
interface Job { id: number; status: Status; prev?: Status }
export async function run(): Promise<string> {
  const jobs: Job[] = [{ id: 1, status: Status.Idle }];
  for (const job of jobs) { job.prev = job.status; job.status = Status.Busy; await Promise.resolve(Status.Busy); }
  const counts = new Map<Status, number>();
  for (const job of jobs) counts.set(job.status, (counts.get(job.status) ?? 0) + 1);
  return JSON.stringify(jobs) + JSON.stringify([...counts]) + Status.Busy.length + (jobs[0]?.prev === Status.Idle);
}
`, ['run']);
});

// esbuild does not inline a `declare const enum`; TypeScript does.
test('a declare const enum is its values', t => {
  const { write, read, compile } = workspace(t);
  write('entry.ts', 'declare const enum D { A = 3, B = A + 1 }\nexport function run(): string { return String(D.A + D.B); }\n');
  success(compile());
  assert.match(read('generated.rs'), /3_f64.*4_f64/u);
});

test('enum forms that would not behave as in Node.js are refused', async t => {
  await rejects(t, [
    ['declare enum', 'declare enum D { A = 1 }\nexport function f(): string { return String(D.A); }', /declared without code/u],
    ['a change through a cast', "enum E { A = 'a' }\nexport function f(): string { const r = E as Record<string, string>; r['A'] = 'z'; return E.A; }", /changing the object of enum E/u],
    ['a change in a function', "enum E { A = 'a' }\nfunction set(r: Record<string, string>): void { r['A'] = 'z'; }\nexport function f(): string { set(E); return E.A; }", /changing the object of enum E/u],
    ['code between merged declarations', 'enum E { A }\nconst n = E.A + 1;\nenum E { B = 1 }\nexport function f(): string { return String(n + E.B); }', /between the declarations of the merged enum E/u],
    ['a local enum read before its declaration', 'export function f(): string { const g = (): string => String(E.A); enum E { A } return g(); }', /used before its declaration/u],
    ['spreading a numeric enum without a dictionary type', 'enum E { A, B }\nexport function f(): string { const r = { ...E }; return String(r.A); }', /object literal does not have a supported record type/u],
  ]);
});

test('spreading enum objects into dictionaries and records matches Node.js', async t => {
  await compareStrings(t, `
enum Color { Red, Green = 3 }
enum Word { Red = 'r', Green = 'g' }
export function dicts(): string {
  const a: Record<string, string | number> = { ...Color, Blue: 5 };
  const b: Record<string, string | number> = { Extra: 99, ...Color };
  const c: Record<string, string | number> = { ...Word, Extra: 1 };
  const d: Record<string, string> = { ...Word, Blue: 'b', Red: 'override' };
  return [a, b, c].map(x => JSON.stringify(x) + ':' + Object.keys(x).join(',')).join(' | ')
    + ' | ' + JSON.stringify(d) + ':' + Object.keys(d).join(',');
}
export function records(): string {
  const a = { ...Word };
  const b = { ...Word, Blue: 'b' };
  const c = { Blue: 'b', ...Word };
  const d = { ...Word, Red: 'override' };
  return [JSON.stringify(a) + ':' + Object.keys(a).join(','),
    JSON.stringify(b) + ':' + Object.keys(b).join(','),
    JSON.stringify(c) + ':' + Object.keys(c).join(','),
    JSON.stringify(d) + ':' + Object.keys(d).join(',')].join(' | ');
}
`, ['dicts', 'records']);
});

// The value a `never` check receives at run time: a number no member has, or a string a cast let in.
test('exhaustiveness checks with never receive the value that reaches them', async t => {
  await compareStrings(t, `
enum E { A, B }
function assertNever(value: never): never { throw new Error('Unhandled: ' + JSON.stringify(value)); }
function fail(value: never): never { throw new Error('unexpected ' + String(value)); }
function name(e: E): string { if (e === E.A) return 'a'; else if (e === E.B) return 'b'; else return assertNever(e); }
function checked(e: E): string { switch (e) { case E.A: return 'A'; case E.B: return 'B'; default: { const rest: never = e; throw new Error('bad ' + String(rest)); } } }
function lit(e: 'x' | 'y'): string { switch (e) { case 'x': return '1'; case 'y': return '2'; default: fail(e); } return 'no'; }
export function run(): string {
  let out = name(E.B) + checked(E.A) + lit('y');
  try { name(7 as E); } catch (x) { out += (x as Error).message; }
  try { checked(5 as E); } catch (x) { out += (x as Error).message; }
  try { lit('z' as 'x'); } catch (x) { out += (x as Error).message; }
  return out;
}
`, ['run']);
});

test('a string a cast let into a literal union takes no case of an exhaustive switch', async t => {
  await compareStrings(t, `
type K = 'a' | 'b';
function join(k: K): string { let out = ''; switch (k) { case 'a': out = '1'; break; case 'b': out = '2'; break; } return out; }
function opt(k: K): string | undefined { switch (k) { case 'a': return 'A'; case 'b': return 'B'; } }
function name(k: K): string { switch (k) { case 'a': return 'A'; case 'b': return 'B'; } }
export function run(): string { const s: string = String('zz'); return name('a') + name('b') + join('b') + join(s as K) + '.' + opt(s as K) + opt('b'); }
`, ['run']);
});
