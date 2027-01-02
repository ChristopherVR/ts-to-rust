import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('docs/configuration.md describes every command line option', () => {
  const options = new Set([...read('src/cli.mjs').matchAll(/'?([a-z][a-z-]*)'?: \{ type: '(?:string|boolean)'/gu)].map(match => match[1]));
  assert.ok(options.size > 15, 'the options are found in the source');
  const documented = read('docs/configuration.md');
  assert.deepEqual([...options].filter(name => !documented.includes('`--' + name + '`')), []);
});
