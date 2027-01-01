// The files a conversion writes: the program, and its runtime beside it (src/layout.mjs).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { splitRuntime } from '../src/layout.mjs';
import { success, workspace } from './support/compare.mjs';
import { frontEnd } from './support/front-end.mjs';

const WITH_RUNTIME = `export function shout(text: string): string { if (!text) throw new RangeError('empty'); return text.toUpperCase() + text.length; }\n`;
const WITHOUT = 'export const twice = (n: number): number => n * 2;\n';

function project(t) {
  const { root, write } = workspace(t, 'ts-rust-layout-');
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  return { root, write, convert: (...more) => frontEnd(root, ['--input', 'entry.ts', '--output', 'orders.rs',
    ...(emitter ? ['--emitter', emitter] : []), ...more], { files: true }) };
}

test('the runtime is written beside the program, and goes when nothing uses it', t => {
  const { root, write, convert } = project(t);
  const runtime = join(root, 'orders', 'runtime');
  write('entry.ts', WITH_RUNTIME);
  success(convert());
  const code = readFileSync(join(root, 'orders.rs'), 'utf8');
  const names = readdirSync(runtime);
  assert.ok(names.includes('error.rs') && names.includes('text_ops.rs'), names.join());
  for (const name of names) {
    assert.ok(code.includes(`#[path = "orders/runtime/${name}"]\n`), name);
    assert.match(readFileSync(join(runtime, name), 'utf8'), /^\/\/ Part of the ts-to-rust runtime that orders\.rs uses; [^\n]*\n\n\S/u);
  }
  assert.doesNotMatch(code, /^\s*(?:pub )?mod __tsr_\w+ \{/mu);
  // Converting again writes the same, and removes only what a conversion wrote.
  writeFileSync(join(runtime, 'mine.rs'), '// my own\n');
  writeFileSync(join(runtime, 'old.rs'), readFileSync(join(runtime, 'error.rs')));
  success(convert());
  assert.equal(readFileSync(join(root, 'orders.rs'), 'utf8'), code);
  assert.deepEqual(readdirSync(runtime).sort(), [...names, 'mine.rs'].sort());
  write('entry.ts', WITHOUT);
  success(convert());
  assert.deepEqual(readdirSync(runtime), ['mine.rs']);
});

test('--single-file writes one file and clears the runtime of an earlier conversion', t => {
  const { root, write, convert } = project(t);
  write('entry.ts', WITH_RUNTIME);
  success(convert());
  const split = readFileSync(join(root, 'orders.rs'), 'utf8');
  success(convert('--single-file'));
  const whole = readFileSync(join(root, 'orders.rs'), 'utf8');
  assert.match(whole, /^pub mod __tsr_error \{$/mu);
  assert.equal(splitRuntime(whole, 'orders').code, split);
  assert.equal(existsSync(join(root, 'orders')), false);
});

test('a file of the user\'s where the runtime goes is never written over', t => {
  const { root, write, convert } = project(t);
  write('entry.ts', WITH_RUNTIME);
  mkdirSync(join(root, 'orders', 'runtime'), { recursive: true });
  writeFileSync(join(root, 'orders', 'runtime', 'error.rs'), 'pub struct Mine;\n');
  const { status, stderr } = convert();
  assert.equal(status, 1);
  assert.match(stderr, /error\.rs is not a file ts-to-rust wrote.*--single-file/su);
  assert.equal(readFileSync(join(root, 'orders', 'runtime', 'error.rs'), 'utf8'), 'pub struct Mine;\n');
  assert.equal(existsSync(join(root, 'orders.rs')), false);
});

test('text, comments and braces of a module move as they are', () => {
  const rust = `// @generated\nfn a() {\n}\n\n/// Docs.\npub mod __tsr_x {\n    const A: &str = "{\n    kept \\" }";\n    const B: &str = r#"}\n    kept"#; // }\n    /* } /* } */ } */\n    fn f<'a>(x: &'a str) -> char { '{' }\n\n    fn g() {\n        b'}';\n    }\n}\nfn b() {\n}\n`;
  const { code, files } = splitRuntime(rust, 'm');
  assert.equal(code, '// @generated\nfn a() {\n}\n\n/// Docs.\n#[path = "m/runtime/x.rs"]\npub mod __tsr_x;\nfn b() {\n}\n');
  assert.equal(files.get('runtime/x.rs').split('\n\n').slice(1).join('\n\n'), `const A: &str = "{\n    kept \\" }";\nconst B: &str = r#"}\n    kept"#; // }\n/* } /* } */ } */\nfn f<'a>(x: &'a str) -> char { '{' }\n\nfn g() {\n    b'}';\n}\n`);
});
