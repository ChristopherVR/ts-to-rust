// The demo programs under examples/: each converts to the committed generated module, builds its
// Rust host crate, and prints exactly what Node prints running the same TypeScript.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAMPLES, compare } from '../examples/run.mjs';

for (const name of Object.keys(EXAMPLES)) {
  test(`example ${name}: committed Rust is current and prints what Node prints`, async () => {
    const { stdout } = await compare(name, { verify: true });
    assert.notEqual(stdout.trim(), '');
  });
}
