// Projects with installed packages, for tests of packages compiled from source: convert the entry,
// build and run it, and compare it with Node.js running the same program over the same packages.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { frontEnd } from './front-end.mjs';
import { nativeDependencies, runRust } from './host.mjs';

export const fixtures = fileURLToPath(new URL('../fixtures/js-packages/', import.meta.url));
const require = createRequire(import.meta.url);
export const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
  moduleResolution: 'Bundler' }, include: ['*.ts'] });

// A project with installed packages: fixture names copied from test/fixtures/js-packages,
// or { name: { path: text } } written inline.
export function workspace(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-jspkg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const item of packages) {
    if (typeof item === 'string') {
      mkdirSync(join(root, 'node_modules', item), { recursive: true });
      cpSync(join(fixtures, item), join(root, 'node_modules', item), { recursive: true });
      continue;
    }
    // { installed: name }: the package as installed in this repository, unmodified.
    if (item.installed) {
      const installed = fileURLToPath(new URL(`../../node_modules/${item.installed}`, import.meta.url));
      cpSync(installed, join(root, 'node_modules', item.installed), { recursive: true });
      continue;
    }
    for (const [name, files] of Object.entries(item)) {
      for (const [path, text] of Object.entries(files)) {
        const target = join(root, 'node_modules', name, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
  }
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG);
  // Compiling xmldom (inference of the whole package, then lowering most of its parser) takes
  // over two minutes on slower machines.
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 300_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  const compile = (...flags) => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...flags, ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

export function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

export async function matchesNode(t, packages, source, flags, modules = {}, external = []) {
  const { root, run, write, compile } = workspace(t, packages);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', external, logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const names = Object.keys(js);
  const lines = [];
  for (const name of names) lines.push(String(await js[name]()));
  success(compile(...flags));
  // A program that needs host crates (local time, for one) builds with Cargo.
  const deps = join(root, 'generated.deps.toml');
  const crates = existsSync(deps) ? nativeDependencies(readFileSync(deps, 'utf8')) : [];
  if (crates.length) {
    const output = success(runRust(readFileSync(join(root, 'generated.rs'), 'utf8'), crates, names, root));
    assert.deepEqual(output.split(/\r?\n/u), names.map((name, index) => `${name}: ${lines[index]}`));
    return readFileSync(join(root, 'generated.rs'), 'utf8');
  }
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'trait Show { fn show(self) -> String; }',
    'impl Show for Vec<u16> { fn show(self) -> String { String::from_utf16(&self).unwrap() } }',
    'impl Show for f64 { fn show(self) -> String { format!("{self}") } }',
    'impl Show for bool { fn show(self) -> String { format!("{self}") } }',
    'impl<T: Show, E> Show for Result<T, E> { fn show(self) -> String { match self { Ok(value) => value.show(), Err(_) => String::from("<error>") } } }',
    'fn main() {',
    ...names.map(name => `    println!("{}", generated::${name}().show());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  // A result can contain its own newlines (serialized XML). Compare the
  // complete stream, including the newline printed after every result.
  const output = run(executable, []);
  success(output);
  assert.equal(output.stdout, lines.map(line => line + '\n').join(''));
  return readFileSync(join(root, 'generated.rs'), 'utf8');
}

// Programs over the packages that conversion refuses: each source with what the message says.
export function refuses(t, packages, flags, cases) {
  const { write, compile } = workspace(t, packages);
  for (const [source, message] of cases) {
    write('entry.ts', source);
    const result = compile(...flags);
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message);
  }
}
