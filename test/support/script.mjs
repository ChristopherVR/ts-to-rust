// Programs without exports: what one prints in Rust is what it prints in Node.js.
import assert from 'node:assert/strict';
import { dependencies, runRustMain, success, workspace } from './host.mjs';

// Runs the script both ways, and gives its Rust.
export function script(t, source) {
  const space = workspace(t);
  space.write('entry.ts', source);
  const node = success(space.run(process.execPath, ['--experimental-transform-types', '--no-warnings', 'entry.ts']));
  success(space.compile());
  const rust = space.read('generated.rs');
  const load = /^pub fn init\(\) -> /mu.test(rust) ? 'generated::init().unwrap()' : 'generated::init()';
  const main = `#![deny(warnings)]\nmod generated;\nfn main() { ${load}; }\n`;
  assert.equal(success(runRustMain(rust, dependencies(space), main, space.root)).replace(/\r\n/gu, '\n'), node.replace(/\r\n/gu, '\n'));
  return rust;
}
