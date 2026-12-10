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
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-spread-'));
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
export interface PresetPath { w?: number; h?: number; fill?: string; stroke?: boolean; commands: string[] }
export interface Def { name: string; avLst?: Record<string, number>; pathLst: PresetPath[] }
function cmds(src: string): string[] { return src.split(' '); }
export function p(src: string, flags: { fill?: string; stroke?: boolean; w?: number; h?: number } = {}): PresetPath {
  return { ...flags, commands: cmds(src) };
}
function override(base: PresetPath, fill: string | undefined): PresetPath {
  return { fill: 'first', ...base, ...(fill ? { fill } : {}), w: 9 };
}
export function exactDef(name: string, avLst: Record<string, number> | undefined, paths: PresetPath[]): Def {
  return { name, ...(avLst ? { avLst } : {}), pathLst: paths };
}
function show(def: Def): string {
  const adj = def.avLst === undefined ? 'none' : String(def.avLst['adj'] ?? -1);
  let out = def.name + ':' + adj;
  for (const path of def.pathLst) {
    out += ':' + (path.fill ?? 'nf') + (path.w ?? -1) + (path.h ?? -1) + (path.stroke === undefined ? 'ns' : String(path.stroke)) + path.commands.join('/');
  }
  return out;
}
export function demo(fill: string): string {
  const base = p('Z', { h: 2 });
  return show(exactDef('a', { adj: 5 }, [p('M L', { fill: 'none', w: 3 }), override(base, fill), override(p('Q'), undefined)]))
    + '|' + show(exactDef('b', undefined, [p('Z', { stroke: false })]));
}
`;

test('object spreads and conditional spreads match JavaScript', async t => {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', SOURCE);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const js = require(join(root, 'bundle.cjs'));
  const inputs = ['', 'red'];
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    ...inputs.map(fill => `    println!("{}", String::from_utf16(&generated::demo(${JSON.stringify(fill)}.encode_utf16().collect())).unwrap());`),
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), inputs.map(fill => js.demo(fill)));
});

test('a kept copy of a shared array or a side-effecting overwritten value fails closed', t => {
  const { write, compile } = workspace(t);
  const prelude = 'interface Box { items: number[]; n: number }\nfunction keep(items: number[]): Box { return { items, n: 1 }; }\n';
  for (const [source, message] of [
    [prelude + 'export function f(xs: number[]): number { return keep(xs).n; }', /fresh value/u],
    [prelude + 'export function f(): number { const xs = [1]; const b = keep(xs); xs.push(2); return b.items.length; }', /fresh value/u],
    ['interface P { a: number }\nlet c = 0;\nfunction g(): number { return c; }\nexport function f(q: P): number { return { a: g(), ...q }.a; }', /overwritten|unsupported/u],
  ]) {
    write('entry.ts', source);
    const result = compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
