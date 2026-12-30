import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Records whose fields change are objects with identity: `=`, `op=`, `++`, a literal key or a key
// typed as a union of field names change the one object every reference sees, including a
// nested record field passed to a function and a fresh literal whose changes are then lost.
const SOURCE = `
interface Info { row: number; hidden: boolean; name: string; xf?: number; bold?: boolean; italic?: boolean }
type Flag = 'bold' | 'italic';
function make(flags: number, key: Flag): Info {
  const info: Info = { row: flags, hidden: (flags & 1) !== 0, name: 'r' };
  if (flags & 2) info.xf = flags * 3;
  info.row += 10;
  info.row++;
  --info.row;
  info.row <<= 1;
  info.name += '!';
  info['hidden'] = !info.hidden;
  info[key] = true;
  return info;
}
interface Budget { remaining: number; used: number }
function toggle(p: Info, key: Flag, value: number): void {
  if (value === 0) p[key] = false;
  else if (value === 1) p[key] = true;
  else if (value === 0x81) p[key] = !p[key];
}
function spend(budget: Budget, info: Info): boolean {
  if (budget.remaining-- <= 0) return false;
  budget.used += 1;
  toggle(info, 'bold', 0x81);
  return true;
}
interface Limits { budget: Budget; depth: number }
function walk(n: number, limits: Limits): number {
  let total = 0;
  for (let i = 0; i < n; i++) if (spend(limits.budget, { row: 0, hidden: false, name: 'w', bold: false })) total++;
  return total;
}
export function lent(): string {
  const limits: Limits = { budget: { remaining: 3, used: 0 }, depth: 1 };
  const first = walk(2, limits);
  const second = walk(2, limits);
  return first + ':' + second + ':' + limits.budget.remaining + ':' + limits.budget.used;
}
export function params(): string {
  const budget: Budget = { remaining: 2, used: 0 };
  const info: Info = { row: 0, hidden: false, name: 'p', bold: false };
  const spent = [spend(budget, info), spend(budget, info), spend(budget, info)];
  toggle(info, 'italic', 1);
  return spent.join(',') + ':' + budget.remaining + ':' + budget.used + ':' + info.bold + ':' + info.italic;
}
interface Refs { a?: number; b?: number }
interface Props { fontIds?: Refs; n: number }
function setFont(p: Props, slot: keyof Refs, v: number): void {
  (p.fontIds ??= {})[slot] = v;
}
interface Retained { left: number }
interface Budget2 { left: number; retained?: Retained }
interface Globals { budget?: Budget2; issue?: string }
function take(g: Globals): number {
  const budget = (g.budget ??= { left: 3 });
  budget.retained ??= { left: 1 };
  budget.left--;
  g.issue ??= 'first';
  g.issue ??= 'second';
  return budget.left + (g.budget.retained?.left ?? 0);
}
export function logical(): string {
  const g: Globals = {};
  const a = take(g);
  const b = take(g);
  let calls = 0;
  const next = (s: string): string => { calls++; return s; };
  const nextNum = (n: number): number => { calls++; return n; };
  const rec: { text: string; count: number; flag: boolean; opt?: string } = { text: '', count: 0, flag: false };
  rec.text ||= next('alpha');
  rec.text ||= next('beta');
  rec.text &&= next('gamma');
  rec.count &&= nextNum(99);
  rec.count ||= nextNum(7);
  rec.count &&= nextNum(11);
  rec.flag ||= true;
  rec.flag &&= false;
  rec.opt ||= next('set');
  rec.opt &&= next('updated');
  return a + ':' + b + ':' + g.issue + '|' + rec.text + ':' + rec.count + ':' + rec.flag + ':' + rec.opt + ':' + calls;
}
export function nested(): string {
  const p: Props = { n: 0 };
  setFont(p, 'a', 1);
  setFont(p, 'b', 2);
  setFont(p, 'a', 3);
  return p.fontIds?.a + ':' + p.fontIds?.b;
}
export function main(): string {
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    const info = make(i, i % 2 ? 'bold' : 'italic');
    out.push(\`\${info.row}:\${info.hidden}:\${info.name}:\${info.xf}:\${info.bold}:\${info.italic}\`);
  }
  for (let i = 0; i < 2; i++) {
    const item: Info = { row: i, hidden: false, name: 'loop' };
    item.row *= 7;
    out.push(String(item.row));
  }
  return out.join(' ');
}
`;

test('record field writes on fresh record locals match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['main', 'params', 'lent', 'nested', 'logical']);
});

// Records whose fields change are objects with identity (see shared-records.test.mjs): these
// share the changed object exactly as JavaScript does.
const SHARED = `
interface P { x: number }
function g(p: P): void { p.x = 1; }
function stored(p: P): P[] { p.x = 1; return [p]; }
export class C { m(p: P): number { p.x = 5; return p.x; } }
export function main(): string {
  const ps: P[] = [{ x: 0 }];
  g(ps[0]!);
  const p: P = { x: 1 };
  const all = [p];
  p.x = 2;
  const h = () => p.x;
  p.x = 3;
  const kept = stored(p);
  const loop: P[] = [];
  for (let i = 0; i < 2; i++) { p.x = i; loop.push(p); }
  const q: P = { x: 9 };
  new C().m(q);
  return [ps[0]!.x, all[0]!.x, h(), kept[0]!.x, loop[0]!.x, loop[1]!.x, q.x].join(',');
}
`;

test('changed records are shared like JavaScript objects', async t => {
  await compareStrings(t, SHARED, ['main']);
});

// The objects of a discriminated union that changes are objects of classes (test/object-unions.test.mjs).
test('a field written through a narrowed variant', async t => {
  await compareStrings(t, `type U = { kind: 'a'; x: number } | { kind: 'b'; y: number };
export function main(): string { const p: U = { kind: 'a', x: 1 }; if (p.kind === 'a') p.x = 2; return p.kind === 'a' ? String(p.x) : ''; }`, ['main']);
});
