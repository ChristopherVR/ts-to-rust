// The files a conversion writes: the program, and its runtime beside it (src/layout.mjs).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { splitRuntime, splitSources } from '../src/layout.mjs';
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
  // (As written: rustfmt puts the lines naming modules in order.)
  success(convert('--no-format'));
  const split = readFileSync(join(root, 'orders.rs'), 'utf8');
  success(convert('--single-file', '--no-format'));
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
  assert.equal(code, '// @generated\nfn a() {\n}\n\n#[path = "m/runtime/x.rs"]\npub mod __tsr_x;\nfn b() {\n}\n');
  assert.equal(files.get('runtime/x.rs').split('\n\n').slice(1).join('\n\n'), `//! Docs.\n\nconst A: &str = "{\n    kept \\" }";\nconst B: &str = r#"}\n    kept"#; // }\n/* } /* } */ } */\nfn f<'a>(x: &'a str) -> char { '{' }\n\nfn g() {\n    b'}';\n}\n`);
});

// Private names, fields and statics used across files, a cycle of imports, a file where the runtime's
// would go, and names the entry gives out under others.
const ORDERS = {
  'orders.ts': `// The orders of a shop.

import { Item, describe as describeItem, LIMIT } from './stock/item';
import { total } from './runtime/error';
import { even } from './parity';
export { LIMIT as MOST } from './stock/item';
export { describe as describeItem } from './stock/item';
export type { Line } from './orderLines';
import { parse, type Line } from './orderLines';

/** What an order comes to. */
export function order(text: string): string {
  const lines: Line[] = parse(text);
  const items = lines.map(line => new Item(line.name, line.count));
  for (const item of items) item.restock(1);
  return items.map(describeItem).join('; ') + ' = ' + total(items) + (even(items.length) ? ' even' : ' odd') + \` of \${LIMIT}\`;
}
`,
  'stock/item.ts': `// Items of the stock.

import { type Named, label } from './names';

/** How many items an order may have. */
export const LIMIT = 12;
const PREFIX = 'item ';
let made = 0;

/** One kind of thing in stock. */
export class Item implements Named {
  /** How many were restocked. */
  #added = 0;
  constructor(readonly name: string, private count: number) { made++; }
  restock(by: number): void { this.#added += by; this.count += by; }
  get size(): number { return this.count; }
  get history(): string { return \`\${this.#added}/\${made}\`; }
}

export function describe(item: Item): string {
  return PREFIX + label(item) + ' x' + item.size + ' (' + item.history + ')';
}
`,
  'stock/names.ts': `export interface Named { readonly name: string }
// Names are shown in capitals.
export const label = (thing: Named): string => thing.name.toUpperCase();
`,
  'runtime/error.ts': `import { type Item, LIMIT } from '../stock/item';
class TooMany extends Error { constructor(readonly by: number) { super(\`over by \${by}\`); this.name = 'TooMany'; } }
export function total(items: readonly Item[]): number {
  const sum = items.reduce((all, item) => all + item.size, 0);
  if (sum > LIMIT) throw new TooMany(sum - LIMIT);
  return sum;
}
`,
  'parity.ts': `import { odd } from './parity-odd';
export function even(n: number): boolean { return n === 0 || odd(n - 1); }
`,
  'parity-odd.ts': `import { even } from './parity';
export function odd(n: number): boolean { return n !== 0 && even(n - 1); }
`,
  'orderLines.ts': `export interface Line { name: string; count: number }
const SPLIT = /\\s*,\\s*/u;
export function parse(text: string): Line[] {
  return text.split(SPLIT).map(part => {
    const [name = '', count = '1'] = part.split(':');
    return { name, count: Number(count) };
  });
}
`,
};

test('each source file has its Rust file, and the program runs as it does in Node', async t => {
  const { root, run, write } = workspace(t, 'ts-rust-layout-');
  for (const [name, text] of Object.entries(ORDERS)) {
    mkdirSync(join(root, 'src', name, '..'), { recursive: true });
    write(`src/${name}`, text);
  }
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  const convert = (...more) => success(frontEnd(root, ['--input', 'src/orders.ts', '--output', 'rust/orders.rs',
    ...(emitter ? ['--emitter', emitter] : []), ...more], { files: true }));
  mkdirSync(join(root, 'rust'));
  convert();
  const read = name => readFileSync(join(root, 'rust', name), 'utf8');
  const sources = ['order_lines.rs', 'parity.rs', 'parity_odd.rs', 'runtime_source/error.rs', 'stock/item.rs', 'stock/names.rs'];
  const written = readdirSync(join(root, 'rust', 'orders'), { recursive: true }).map(name => name.replaceAll('\\', '/'))
    .filter(name => name.endsWith('.rs') && !name.startsWith('runtime/')).sort();
  assert.deepEqual(written, sources);
  const item = read('orders/stock/item.rs');
  assert.match(item, /^\/\/ Converted from TypeScript by ts-to-rust, as part of orders\.rs: stock\/item\.\n/u);
  assert.match(item, /\n\/\/ Items of the stock\.\n\/\/\n\/\/\/ One kind of thing in stock\./u);
  assert.match(item, /\npub\(super\) fn item_restock\(/u);
  assert.match(read('orders/stock/names.rs'), /\n\/\/ Names are shown in capitals\.\npub\(super\) fn /u);
  assert.match(read('orders.rs'), /^\/\/ [^\n]*\n\n\/\/ The orders of a shop\.\n/u);
  for (const text of [item, read('orders.rs')]) assert.doesNotMatch(text, /^\/\/@/mu);
  write('rust/Cargo.toml', '[package]\nname = "layout"\nversion = "0.0.0"\nedition = "2024"\n\n[[bin]]\nname = "layout"\npath = "main.rs"\n\n[workspace]\n');
  write('rust/main.rs', `#[allow(unused_imports)]
mod orders;
fn main() {
    for text in ["bolt:3, nut", "a:9,b:9", "x"] {
        match orders::order(text.encode_utf16().collect()) {
            Ok(text) => println!("{}", String::from_utf16_lossy(&text)),
            Err(error) => println!("{error}"),
        }
    }
    println!("{} {}", orders::MOST, orders::Line { name: vec![], count: 1.0 }.count);
}
`);
  const manifest = ['--quiet', '--manifest-path', join(root, 'rust', 'Cargo.toml')];
  success(run('cargo', ['clippy', ...manifest, '--', '-D', 'warnings']));
  const expected = 'item BOLT x4 (1/2); item NUT x2 (1/2) = 6 even of 12\nTooMany: over by 8\nitem X x2 (1/5) = 2 odd of 12\n12 1\n';
  assert.equal(success(run('cargo', ['run', ...manifest])).replaceAll('\r\n', '\n') + '\n', expected);
  const { build } = await import('esbuild');
  await build({ entryPoints: [join(root, 'src/orders.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(root, 'orders.mjs'), logLevel: 'error' });
  const node = await import(pathToFileURL(join(root, 'orders.mjs')).href);
  const shown = ['bolt:3, nut', 'a:9,b:9', 'x'].map(text => { try { return node.order(text); } catch (error) { return String(error); } });
  assert.equal([...shown, `${node.MOST} 1`, ''].join('\n'), expected);
  convert('--single-file');
  assert.equal(existsSync(join(root, 'rust', 'orders')), false);
});

test('what source files share can be used from each of them', () => {
  const { code, files } = splitSources(`// head
macro_rules! m { () => {} }

//@ a/match
#[derive(Clone)]
struct Pair(f64, Vec<(u8, u8)>);
struct Inner {
    // { not a block
    left: f64,
    pub right: Vec<u16>,
}
impl Inner {
    fn go(&self) -> char { '}' }
    const ONE: u8 = 1;
}
impl ::core::fmt::Display for Inner {
    fn fmt(&self) {}
}
//@

//@ match
pub use self::Inner as Other;
::std::thread_local! {
    static LOCAL: u8 = 1;
}
pub fn given() {}
//@
fn stays() {}
`, 'p');
  assert.match(code, /^\/\/ head\nmacro_rules! m \{ \(\) => \{\} \}\n\nfn stays\(\) \{\}\n\npub use self::Inner as Other;\n/u);
  assert.ok(code.includes('#[path = "p/a/match.rs"]\nmod a_match;\n#[allow(unused_imports)]\nuse self::a_match::*;\n'), code);
  assert.ok(code.includes('#[path = "p/match.rs"]\nmod match_source;\n#[allow(unused_imports)]\npub use self::match_source::*;\n'), code);
  assert.equal(files.get('a/match.rs').split('use super::*;\n\n')[1], `#[derive(Clone)]
pub(super) struct Pair(pub(super) f64, pub(super) Vec<(u8, u8)>);
pub(super) struct Inner {
    // { not a block
    pub(super) left: f64,
    pub right: Vec<u16>,
}
impl Inner {
    pub(super) fn go(&self) -> char { '}' }
    pub(super) const ONE: u8 = 1;
}
impl ::core::fmt::Display for Inner {
    fn fmt(&self) {}
}
`);
  assert.equal(files.get('match.rs').split('use super::*;\n\n')[1], '::std::thread_local! {\n    pub(super) static LOCAL: u8 = 1;\n}\npub fn given() {}\n');
});
