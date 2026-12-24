// Programs written the way applications are: a store with middleware, a router, a cron parser, a
// template engine, ... Each of `test/scenarios/*.ts` runs as it does in Node.js, or is one of
// `REFUSED`, which names what conversion still stops at (docs/limitations.md). Those of
// `test/scenarios/forms` are small programs of one form each, found while the others were made
// to work.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { matchesNode, workspace } from './support/host.mjs';

const directory = fileURLToPath(new URL('./scenarios/', import.meta.url));

const REFUSED = {
};

const programs = path => readdirSync(join(directory, path)).filter(name => name.endsWith('.ts')).map(name => name.slice(0, -3)).sort();

for (const name of programs('.')) {
  const source = readFileSync(join(directory, name + '.ts'), 'utf8');
  if (REFUSED[name]) {
    test(`scenario ${name} is refused at conversion`, t => {
      const space = workspace(t);
      space.write('entry.ts', source);
      const result = space.compile();
      assert.notEqual(result.status, 0, 'the scenario converts: compare it with Node.js instead');
      assert.match(result.stderr, REFUSED[name]);
    });
  } else test(`scenario ${name} matches Node.js`, t => matchesNode(t, source));
}

for (const name of programs('forms')) {
  test(`form ${name} matches Node.js`, t => matchesNode(t, readFileSync(join(directory, 'forms', name + '.ts'), 'utf8')));
}

// A method making its class at a larger type is compiled where it is called; calls that would need
// ever larger ones are not.
test('a class instantiated without end is refused', t => {
  const space = workspace(t);
  space.write('entry.ts', `
class Deep<T> {
  constructor(readonly v: T) {}
  dig(n: number): number { return n === 0 ? 0 : 1 + this.up().dig(n - 1); }
  up(): Deep<T[]> { return new Deep<T[]>([this.v]); }
}
export function a(): string { return String(new Deep(1).dig(3)); }
`);
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /too many instantiations of a generic class/u);
});
