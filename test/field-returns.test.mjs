import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

// `return this.lines` shares the array in JavaScript. It compiles to a copy where no one can
// tell: the object is a local whose last use is the call, and the class's instances are never
// stored, returned or aliased.
const CLASS = `
class Builder {
  private readonly lines: string[] = [];
  add(line: string): void {
    this.lines.push(line);
  }
  guides(): string[] {
    return this.lines;
  }
}

function fill(builder: Builder, count: number): void {
  for (let i = 0; i < count; i++) builder.add('g' + i);
}
`;

const SOURCE = CLASS + `
function build(count: number): string[] {
  const builder = new Builder();
  fill(builder, count);
  builder.add('end');
  return builder.guides();
}

export function run(): string {
  const lines = build(3);
  lines.push('more');
  return lines.join(',') + ' ' + build(0).length;
}
`;

test('returning an array field compiles to a copy when the object is not used again', async t => {
  await compareStrings(t, SOURCE, ['run']);
});

test('returning an array field still fails where the sharing could be seen', async t => {
  await rejects(t, [
    ['the object is used after the call', 'export function f(): string { const b = new Builder(); const g = b.guides(); b.add("x"); return g.join(); }',
      /would share it in JavaScript/u],
    ['the object is stored', 'const all: Builder[] = [];\nexport function f(): string { const b = new Builder(); all.push(b); return b.guides().join(); }',
      /would share it in JavaScript|module|unsupported/u],
    ['a loop calls it again', 'export function f(): string { const b = new Builder(); let s = ""; for (let i = 0; i < 2; i++) { b.add("x"); s += b.guides().join(); } return s; }',
      /would share it in JavaScript/u],
    ['a closure may use it later', 'export function f(): string { const b = new Builder(); const more = (): void => b.add("x"); const g = b.guides(); more(); return g.join(); }',
      /would share it in JavaScript/u],
  ], CLASS);
});
