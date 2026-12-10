import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';

const cli = fileURLToPath(new URL('../bin/ts-to-rust.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-functions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  };
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('tsconfig.json', TSCONFIG);
  const compile = () => {
    const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
    return run(process.execPath, [cli, '--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

const SOURCE = `
function record(out: string[], label: string, value: number): void {
  if (value < 0) return;
  if (value > 1000) throw new RangeError('too big');
  out.push(label + '=' + value);
}
function relay(out: string[], tags: Record<string, number>, value: number): void {
  record(out, 'relay', value);
  tags['last'] = value;
}
function count(values: number[]): number {
  let n = 0;
  for (const v of values) if (v > 0) n++;
  return n;
}
export function demo(values: number[]): string {
  const out: string[] = [];
  const tags: Record<string, number> = {};
  values.forEach((v, i) => record(out, 'v' + i, v));
  for (const v of values) relay(out, tags, v * 2);
  count(values);
  return out.join(',') + '|' + (tags['last'] ?? -1);
}
export function collect(out: number[], n: number): void {
  for (let i = 0; i < n; i++) out.push(i * i);
}
`;

test('void functions, call statements and changed parameters match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const inputs = [[1, -2, 3], [600], []];
  const lines = inputs.map(values => { try { return js.demo(values); } catch (error) { return 'err ' + String(error); } });
  const out = [7]; js.collect(out, 4); lines.push(out.join(','));
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    ...inputs.map(values => `    match generated::demo(&[${values.map(v => v + '.0').join(', ')}]) {
        Ok(v) => println!("{}", String::from_utf16(&v).unwrap()),
        Err(e) => println!("err {e}"),
    }`),
    '    let mut out = vec![7.0];',
    '    generated::collect(&mut out, 4.0);',
    '    println!("{}", out.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), lines);
});

test('changed parameters fail closed where sharing would be lost', t => {
  const { write, compile } = workspace(t);
  for (const [source, message] of [
    ['function both(a: number[], b: number[]): void { a.push(b.length); }\nexport function f(): number { const xs = [1]; both(xs, xs); return xs.length; }', /another argument/u],
    ['interface B { items: number[] }\nfunction keep(xs: number[]): B { xs.push(1); return { items: xs }; }\nexport function f(): number { const xs = [1]; return keep(xs).items.length; }', /cannot be stored/u],
    ['function add(xs: number[]): void { xs.push(1); }\nexport function f(): number { add([1, 2]); return 0; }', /needs a local/u],
    ['function add(xs: number[]): void { xs.push(1); }\nexport function f(): number { const xs = [1]; for (const x of xs) { add(xs); } return xs.length; }', /iterates/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
