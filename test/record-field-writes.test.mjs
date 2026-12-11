import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// A record local holding a fresh object literal changes its fields in place (`=`, `op=`, `++`,
// a literal key or a key typed as a union of field names) before any other use of it.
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
  await compareStrings(t, SOURCE, ['main', 'params', 'lent']);
});

const PREFIX = 'interface P { x: number }\n';
test('record field writes JavaScript would share fail closed', async t => {
  await rejects(t, [
    ['a changed parameter stored', 'export function f(p: P): P[] { p.x = 1; return [p]; }', /can only have its fields read and written/u],
    ['a changed parameter of a method', 'export class C { m(p: P): number { p.x = 1; return p.x; } }', /a record parameter cannot change/u],
    ['a record element passed to be changed', 'function g(p: P): void { p.x = 1; }\nexport function f(ps: P[]): number { g(ps[0]!); return ps[0]!.x; }', /needs a record local/u],
    ['a used copy before a write', 'export function f(): number { const p: P = { x: 1 }; const all = [p]; p.x = 2; return all.length; }', /before its last change/u],
    ['a closure', 'export function f(): number { const p: P = { x: 1 }; const g = () => p.x; p.x = 2; return g(); }', /closure/u],
    ['a non-literal record', 'function g(): P { return { x: 1 }; }\nexport function f(): number { const p = g(); p.x = 2; return p.x; }', /fresh object literal/u],
    ['a use in a loop that writes', 'export function f(): number { const p: P = { x: 1 }; const all: P[] = []; for (let i = 0; i < 2; i++) { p.x = i; all.push(p); } return all.length; }', /in a loop/u],
  ], PREFIX);
});
