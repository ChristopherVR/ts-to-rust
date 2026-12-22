// Comparing printed errors. Node.js lists the frames of the running program under an Error's
// header; a compiled program lists one, `at <compiled>` (docs/language/errors.md). Everything else
// must be the same: each run of frame lines is compared as that one line.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { success, workspace } from './compare.mjs';
import { nativeDependencies, runRustMain } from './host.mjs';

const FRAME = /^\s*(?:at |\.\.\. \d+ lines matching cause stack trace \.\.\.)/u;

export function withoutFrames(text) {
  const lines = [];
  let framed;
  for (const line of text.replace(/\r\n/gu, '\n').split('\n')) {
    if (!FRAME.test(line)) {
      lines.push(line);
      framed = undefined;
      continue;
    }
    // What follows the last frame on its line: the brace opening the properties, or a comma.
    const after = /( \{|,| \},?| \],?)$/u.exec(line)?.[1] ?? '';
    const replaced = `${/^\s*/u.exec(line)[0]}at <compiled>${after}`;
    if (framed === undefined) framed = lines.push(replaced) - 1;
    else lines[framed] = replaced;
  }
  return lines.join('\n');
}

// Each name is an exported function writing to the console. The compiled program's standard output
// and error must be Node.js's with the frames replaced, and the Rust must build warning-free.
export async function comparePrinted(t, source, names, modules = {}) {
  const { root, run, write, read, compile } = workspace(t);
  write('entry.ts', source);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  write('run.cjs', `const m = require('./bundle.cjs');\n(async () => { for (const name of ${JSON.stringify(names)}) await m[name](); })();\n`);
  const node = run(process.execPath, ['run.cjs']);
  assert.equal(node.status, 0, node.stderr);
  const expected = { stdout: withoutFrames(node.stdout), stderr: withoutFrames(node.stderr) };
  success(compile());
  const main = [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Done { fn done(self); }',
    'impl Done for () { fn done(self) {} }',
    'impl<E: std::fmt::Display> Done for Result<(), E> { fn done(self) { if let Err(error) = self { eprintln!("<error {error}>"); } } }',
    '#[allow(clippy::unit_arg)]',
    'fn main() {',
    ...names.map(name => `    Done::done(generated::${name}());`),
    '}',
  ].join('\n');
  const deps = existsSync(join(root, 'generated.deps.toml')) ? nativeDependencies(read('generated.deps.toml')) : [];
  let result;
  if (deps.length) {
    result = runRustMain(read('generated.rs'), deps, `#![deny(warnings)]\n${main}\n`);
  } else {
    write('main.rs', main);
    const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
    success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
    result = run(executable, []);
  }
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual({ stdout: withoutFrames(result.stdout), stderr: withoutFrames(result.stderr) }, expected);
}
