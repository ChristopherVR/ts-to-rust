import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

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

// Where the sharing could be seen (the object is used after the call, stored, called again in a
// loop, or by a closure), the array becomes a shared handle: test/shared-collections.test.mjs.
