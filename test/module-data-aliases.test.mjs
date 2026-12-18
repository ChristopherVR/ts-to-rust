// Module-level collections changed through another name: JavaScript has one collection, so the
// change must reach the module's own (a copy would silently keep the old contents).
import test from 'node:test';
import { compareAwaited, compareStrings, rejects } from './support/compare.mjs';

const modules = {
  'a.ts': `
export const list = ['a', 'b'];
export const nested = [[1], [2]];
export const dict: Record<string, number[]> = { k: [1] };
export const map = new Map<string, number>([['q', 1]]);
`,
};
const imports = `import * as a from './a'; import { list, nested, dict, map } from './a';\n`;
const show = `list.join() + ' ' + nested.map(n => n.join('.')).join('/') + ' ' + dict['k']!.join() + ' ' + map.size`;

test('module collections changed through a function result', async t => {
  await compareStrings(t, imports + `
const getList = () => list;
const getMember = () => a.list;
function choose(c: boolean): string[] { if (c) { return list; } return []; }
const either = (c: boolean): string[] => c ? list : [];
const getNested = () => nested;
const getElement = () => nested[1]!;
const getMap = () => map;
const getEntry = () => dict['k']!;
export function results(): string {
  const l = getList(); l.push('1');
  const m = getMember(); m.push('2');
  const c = choose(true); c.push('3');
  const e = either(true); e.push('4');
  getList().push('5');
  const n = getNested(); n[0]!.push(6);
  const x = getElement(); x.push(7);
  const s = getMap(); s.set('z', 8);
  const d = getEntry(); d.push(9);
  return ${show} + ' ' + (getList() === list) + (choose(false) === list);
}
`, ['results'], modules);
});

test('module collections changed through an object that keeps them', async t => {
  await compareStrings(t, imports + `
class Holder { constructor(public v: string[]) {} }
class Assigned { v: string[]; constructor(v: string[]) { this.v = v; } add(): void { this.v.push('2'); } }
class Outer { constructor(public v: number[][]) {} }
class Initialized { v: number[] = nested[1]!; }
export function kept(): string {
  const h = new Holder(list); h.v.push('1');
  new Assigned(list).add();
  const o = new Outer(nested); o.v[0]!.push(3);
  const i = new Initialized(); i.v.push(4);
  const element = { v: nested[0]! }; element.v.push(5);
  const member = { v: a.nested[0]! }; member.v.push(6);
  const shorthand = { list }; shorthand.list.push('7');
  const choice = { v: list.length > 1 ? list : ['e'] }; choice.v.push('8');
  const whole = { v: nested }; whole.v[1]!.push(9);
  return ${show} + ' ' + (h.v === list);
}
`, ['kept'], modules);
});

// One change per program: no other line can make the kind shared for it.
for (const [name, top, body] of [
  ['an arrow function result', 'const get = () => list;', `const l = get(); l.push('x');`],
  ['a constructor argument', 'class C { constructor(public v: string[]) {} }', `const c = new C(list); c.v.push('x');`],
  ['an element kept in an object', '', `const o = { v: nested[0]! }; o.v.push(9);`],
  ['a shorthand property', '', `const o = { list }; o.list.push('x');`],
  ['a class field initializer', 'class D { v: number[] = nested[1]!; }', 'const d = new D(); d.v.push(9);'],
  ['a Map a function returns', 'const get = () => map;', `const m = get(); m.set('x', 2);`],
]) {
  test(`module collection changed only through ${name}`, async t => {
    await compareStrings(t, imports + `${top}\nexport function f(): string { ${body} return ${show}; }\n`, ['f'], modules);
  });
}

test('module collections an async function returns', async t => {
  await compareAwaited(t, imports + `
async function get(): Promise<string[]> { return list; }
export async function f(): Promise<string> { const l = await get(); l.push('x'); return ${show}; }
`, ['f'], modules);
});

test('module collections nothing changes are still copied', async t => {
  await compareStrings(t, imports + `
const get = () => list;
class C { constructor(public v: string[]) {} }
export function f(): string {
  const c = new C(list); const o = { list, first: nested[0]! };
  const mine = [...get()]; mine.push('x');
  return ${show} + c.v.length + o.list.length + o.first.length + mine.length;
}
`, ['f'], modules);
});

test('module collections a function changes as its parameter fail at conversion', t => rejects(t, [
  ['a parameter', `const list = ['a'];
function add(v: string[]): void { v.push('p'); }
export function f(): string { add(list); return list.join(); }
`, /needs a local \(or a parameter it may change\)/u],
]));
