// `dict[key]!.push(x)`, `dict.key!.pop()` and `map.get(key)!.push(x)` where nothing else in the
// program shares the array kind, compared with Node.js. (One form per program: a second form
// could share the kind for the first.)
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const single = {
  'a dictionary entry by key': `const d: Record<string, number[]> = { a: [1] }; d['a']!.push(2); d['a']!.push(3, 4); return d['a']!.join();`,
  'a dictionary entry by name': `const d: Record<string, number[]> = { a: [1] }; d.a!.push(2); return d.a!.join();`,
  'a narrowed dictionary entry': `const d: Record<string, number[]> = { a: [1] }; const k = 'a'; if (d[k]) d[k].push(2); if (d.a) d.a.pop(); return d['a']!.join();`,
  'a Map entry': `const m = new Map<string, number[]>([['a', [1]]]); m.get('a')!.push(2); m.get('a')!.push(...[3, 4]); return m.get('a')!.join();`,
  'pop of a Map entry': `const m = new Map<string, number[]>([['a', [1, 2]]]); m.get('a')!.pop(); return m.get('a')!.join();`,
  'pop of a Map entry as a value': `const m = new Map<string, number[]>([['a', [1]]]); const x = m.get('a')!.pop(); return m.get('a')!.length + String(x);`,
  'pop of a dictionary entry as a value': `const d: Record<string, number[]> = { a: [1] }; const x = d['a']!.pop(); return d['a']!.length + String(x);`,
  'push to a Map entry as a value': `const m = new Map<string, number[]>([['a', [1]]]); const x = m.get('a')!.push(3); return m.get('a')!.join() + String(x);`,
  'push to a narrowed Map read': `const m = new Map<string, number[]>([['a', [1]]]); const a = m.get('a'); if (a) a.push(2); return m.get('a')!.join();`,
  'pop of a narrowed Map read': `const m = new Map<string, number[]>([['a', [1, 2]]]); const a = m.get('a'); if (a) a.pop(); return m.get('a')!.join();`,
  'an array in an array': `const rows = [[1], [2]]; rows[1]!.push(3); return rows.map(r => r.join('-')).join();`,
};
for (const [label, body] of Object.entries(single)) {
  test(label, t => compareStrings(t, `export function f(): string { ${body} }\n`, ['f']));
}

test('entries of fields, module state, module constants and parameters', async t => {
  await compareStrings(t, `
const state = new Map<string, number[]>();
const table: Record<string, number[]> = { a: [1] };
class Box {
  m = new Map<string, number[]>();
  d: Record<string, number[]> = {};
  go(): string {
    this.m.set('a', [1]);
    this.m.get('a')!.push(2);
    this.d['q'] = [];
    this.d['q']!.push(3);
    return this.m.get('a')!.join() + '|' + this.d['q']!.join();
  }
}
function add(m: Map<string, number[]>, d: Record<string, number[]>): void { m.get('a')!.push(2); d['a']!.push(3); }
export function field(): string { return new Box().go(); }
export function module(): string {
  state.set('a', [1]);
  state.get('a')!.push(2);
  table['a']!.push(3);
  table.a!.push(4);
  return state.get('a')!.join() + '|' + table['a']!.join();
}
export function param(): string {
  const m = new Map<string, number[]>([['a', [1]]]);
  const d: Record<string, number[]> = { a: [1] };
  add(m, d);
  return m.get('a')!.join() + '|' + d['a']!.join();
}
`, ['field', 'module', 'param']);
});

test('every reference to the array sees the change', async t => {
  await compareStrings(t, `
export function alias(): string {
  const shared = [1];
  const d: Record<string, number[]> = {};
  const m = new Map<string, number[]>();
  d['a'] = shared;
  m.set('b', shared);
  d['a']!.push(2);
  m.get('b')!.push(3);
  shared.push(4);
  const held = d['a']!;
  held.push(5);
  d['a'] = [9];
  d['a']!.push(10);
  return [shared, d['a']!, m.get('b')!].map(list => list.join('-')).join() + String(held === shared);
}
export function group(): string {
  const groups = new Map<number, string[]>();
  for (const word of ['a', 'bb', 'c', 'dd']) {
    if (!groups.has(word.length)) groups.set(word.length, []);
    groups.get(word.length)!.push(word);
  }
  return [...groups.values()].map(list => list.join('-')).join();
}
`, ['alias', 'group']);
});

test('the entry is read before the arguments run', async t => {
  await compareStrings(t, `
export function order(): string {
  const first = [1];
  const d: Record<string, number[]> = { a: first };
  const m = new Map<string, number[]>([['a', first]]);
  const replace = (): number => { d['a'] = [9]; m.set('a', [8]); return 2; };
  const drop = (): number => { m.delete('a'); return 3; };
  d['a']!.push(replace());
  m.get('a')!.push(drop(), drop());
  return first.join() + '|' + d['a']!.join() + '|' + m.has('a');
}
export function own(): string {
  const d: Record<string, number[]> = { a: [1] };
  d['a']!.push(d['a']!.length, ...d['a']!);
  return d['a']!.join();
}
`, ['order', 'own']);
});

test('a missing entry throws before the arguments run', async t => {
  await compareStrings(t, `
export function missing(): string {
  const d: Record<string, number[]> = {};
  const m = new Map<string, number[]>();
  const rows: number[][] = [];
  let log = '';
  const arg = (): number => { log += 'arg'; return 2; };
  try { d['a']!.push(arg()); } catch (e) { log += (e as Error).message; }
  try { d.b!.push(arg()); } catch (e) { log += (e as Error).message; }
  try { m.get('a')!.push(arg()); } catch (e) { log += (e as Error).message; }
  try { m.get('a')!.push(); } catch (e) { log += (e as Error).message; }
  try { m.get('a')!.pop(); } catch (e) { log += (e as Error).message; }
  try { rows[0]!.push(arg()); } catch (e) { log += (e as Error).message; }
  try { d['a'] = [1]; delete d['a']; d['a'].push(arg()); } catch (e) { log += (e as Error).message; }
  return log;
}
`, ['missing']);
  await compareStrings(t, `
export function unchecked(): string {
  const d: Record<string, number[]> = {};
  const rows: number[][] = [[1]];
  let log = '';
  const arg = (): number => { log += 'arg'; return 2; };
  try { d['a'].push(arg()); } catch (e) { log += (e as Error).message; }
  try { d.a.pop(); } catch (e) { log += (e as Error).message; }
  try { rows[1].push(arg()); } catch (e) { log += (e as Error).message; }
  rows[0].push(3);
  return log + rows[0]!.join();
}
`, ['unchecked'], {}, false, { noUncheckedIndexedAccess: false });
});
