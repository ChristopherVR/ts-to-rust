// Long chains and deep nesting: each converts in time that grows with the program's size (not
// exponentially), without running out of stack, and runs as Node.js does. The bounds are loose
// (a loaded machine, a debug emitter): a step that redid its work per level of a chain would
// take hours, not seconds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Converting, building and running one program, with TypeScript's own checking.
const BOUND_MS = 240_000;

async function within(t, source, names) {
  const start = performance.now();
  await compareStrings(t, source, names);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < BOUND_MS, `took ${Math.round(elapsed)} ms`);
}

const terms = (count, term, separator) => Array.from({ length: count }, (_, index) => term(index)).join(separator);

test('a module constant folds a 2000-term + chain', async t => {
  await within(t, `const total: number = ${terms(2000, index => index % 7, ' + ')};
export function folded(): string { return String(total); }
`, ['folded']);
});

test('a 1500-term arithmetic chain', async t => {
  await within(t, `function sum(a: number): number { return ${terms(1500, index => `a * ${index % 7}`, ' + ')}; }
export function chain(): string { return String([sum(3), sum(-0.5)]); }
`, ['chain']);
});

test('a 1500-term string concatenation', async t => {
  await within(t, `function join(a: string): string { return ${terms(1500, index => `a + "${index % 10}"`, ' + ')}; }
export function concat(): string { const text = join("x"); return text.length + ':' + text.slice(0, 12) + text.slice(-6); }
`, ['concat']);
});

test('600-term && and || chains', async t => {
  await within(t, `function all(a: number): boolean { return ${terms(600, index => `a + ${index} > ${index * 2}`, ' && ')}; }
function any(a: number): boolean { return ${terms(600, index => `a + ${index} < ${index * 2 - 600}`, ' || ')}; }
export function logical(): string { return String([all(700), all(3), any(-700), any(3)]); }
`, ['logical']);
});

test('a 1000-term ?? chain', async t => {
  await within(t, `function first(a: (number | undefined)[]): number { return ${terms(1000, index => `a[${index % 4}]`, ' ?? ')} ?? 7; }
export function nullish(): string { return String([first([undefined, undefined, 4]), first([]), first([0])]); }
`, ['nullish']);
});

test('a 1000-rung else-if ladder', async t => {
  const rungs = terms(1000, index => `${index ? 'else ' : ''}if (a < ${index + 1}) return ${index * 3};`, '\n  ');
  await within(t, `function rank(a: number): number {
  ${rungs}
  return -1;
}
export function ladder(): string { return String([rank(0), rank(500.5), rank(999), rank(5000)]); }
`, ['ladder']);
});

test('500 nested conditional expressions', async t => {
  let choice = '-1';
  for (let index = 499; index >= 0; index--) choice = `a < ${index + 1} ? ${index * 2} : ${choice}`;
  await within(t, `function pick(a: number): number { return ${choice}; }
export function nested(): string { return String([pick(-3), pick(250), pick(499.5), pick(900)]); }
`, ['nested']);
});

test('a program of a few thousand lines and many functions and classes', async t => {
  let source = '';
  for (let index = 0; index < 120; index++) {
    source += `class Box${index} {
  private items: number[] = [];
  constructor(public label: string) {}
  add(value: number): void { this.items.push(value * ${index % 5 + 1}); }
  total(): number { let sum = 0; for (const item of this.items) sum += item; return sum; }
}
function calc${index}(x: number, y: number): number {
  let acc = 0;
  for (let k = 0; k < 10; k++) {
    if (k % 3 === 0) acc += x * k;
    else if (k % 3 === 1) acc -= y;
    else acc += ${index};
  }
  return acc > 100 ? acc / 2 : acc;
}
function text${index}(name: string, tags: string[]): string {
  return name + ':' + tags.map(tag => tag.toUpperCase()).filter(tag => tag.length > 1).join(',');
}
function use${index}(): string {
  const box = new Box${index}('b${index}');
  box.add(${index});
  box.add(calc${index}(${index}, 2));
  return text${index}(box.label, ['a', 'bb', 'ccc']) + ' ' + box.total();
}
`;
  }
  source += `export function many(): string {
  let out = '';
${terms(120, index => `  out += use${index}() + ';';`, '\n')}
  return out;
}
`;
  await within(t, source, ['many']);
});
