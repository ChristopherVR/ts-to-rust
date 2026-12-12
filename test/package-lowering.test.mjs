import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { frontEnd } from './support/front-end.mjs';

// Constructs that typed modules lowered from JavaScript packages use: compiled from
// TypeScript and compared with what Node prints.
const require = createRequire(import.meta.url);
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext',
  moduleResolution: 'Bundler' }, include: ['*.ts'] });

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-lowering-'));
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
    return frontEnd(root, ['--project', 'tsconfig.json', '--input', 'entry.ts', '--output', 'generated.rs',
      ...(emitter ? ['--emitter', emitter] : [])]);
  };
  return { root, run, write, compile };
}

function success({ status, stdout, stderr }) {
  assert.equal(status, 0, stderr || stdout);
  return stdout.trim();
}

async function matches(t, source) {
  const { root, run, write, compile } = workspace(t);
  write('entry.ts', source);
  await build({ absWorkingDir: root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs',
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const expected = require(join(root, 'bundle.cjs')).main();
  success(compile());
  write('main.rs', [
    '#[allow(dead_code, unused_imports)]',
    'mod generated;',
    'fn main() {',
    '    println!("{}", String::from_utf16(&generated::main()).unwrap());',
    '}',
  ].join('\n'));
  const executable = join(root, process.platform === 'win32' ? 'main.exe' : 'main');
  success(run('clippy-driver', ['--edition=2024', '-Dwarnings', 'main.rs', '-o', executable]));
  assert.deepEqual(success(run(executable, [])).split(/\r?\n/u), expected.split('\n'));
}

function rejects(t, source, message) {
  const { write, compile } = workspace(t);
  write('entry.ts', source);
  const result = compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

// `this` stored in the object's own field before the other fields are assigned: the object
// exists from then on, and fields not yet assigned are proved unread until they are.
test('constructors that store this before assigning every field match JavaScript', async t => {
  await matches(t, `
class Doc {
  owner: Doc | undefined;
  kind: string;
  size: number;
  ready: boolean;
  constructor(kind: string) {
    this.owner = this;
    this.kind = kind + '!';
    this.size = this.kind.length + measure(kind);
    this.ready = this.size > 2;
  }
}
function measure(text: string): number { return text.length * 2; }
export function main(): string {
  const doc = new Doc('ab');
  return [String(doc.owner === doc), doc.kind, String(doc.size), String(doc.ready)].join(' ');
}
`);
});

test('constructors reading a field before assigning it after this escapes fail closed', t => {
  rejects(t, `
class Doc {
  owner: Doc | undefined;
  kind: string;
  constructor(kind: string) {
    this.owner = this;
    this.kind = this.owner!.kind + kind;
  }
}
export function main(): string { return new Doc('a').kind; }
`, /reads the object through field owner/u);
  rejects(t, `
class Doc {
  kind: string;
  constructor(kind: string) {
    register(this);
    this.kind = kind;
  }
}
function register(doc: Doc): void { void doc; }
export function main(): string { return new Doc('a').kind; }
`, /uses `this` before field kind is assigned/u);
});

test('do loops run nested numeric updates once after continue and short-circuit the next update', async t => {
  await matches(t, `
    function positive(n: number): boolean { return n > 0; }
    export function main(): string {
      let remaining = 4, checks = 0, trace = '';
      do {
        if (remaining === 3) continue;
        trace += String(remaining);
      } while (positive(--remaining) && checks++ < 5);
      return trace + '/' + checks + '/' + remaining;
    }
  `);
});

// Arrays holding undefined and null, `delete` of dictionary keys and array-like indexes,
// do...while loops whose condition assigns, chained assignments, \`(f || g)(x)\`, string index
// reads, hasOwnProperty.call, switch over an optional number and asserted field increments.
test('optional elements, delete, do...while, chained assignments and fallback calls match JavaScript', async t => {
  await matches(t, `
class Node2 {
  next: Node2 | null = null;
  first: Node2 | null = null;
  last: Node2 | null = null;
  count: number | undefined = undefined;
  kind: number | undefined = undefined;
  constructor(public name: string) {}
}
class List {
  [index: number]: string | undefined;
  length = 0;
}
class Table {
  entries: Record<string, number> = {};
  scan(): string {
    let seen = '';
    for (const key in this.entries) {
      seen += key + this.entries[key];
      if (key === 'y') {
        delete this.entries['x'];
        this.entries['new'] = 4;
      }
    }
    return seen + '/' + Object.keys(this.entries).join(',');
  }
}
function upper(text: string): string { return text.toUpperCase(); }
const twice = (m: string): string => m + m;
function encode(c: string): string { return '[' + c.charCodeAt(0) + ']'; }
function visit(hook?: (name: string) => string): string {
  return (hook || record)('x');
}
function record(name: string): string { return 'record:' + name; }
function either(value: Node2 | null | undefined): boolean | null | undefined {
  return value && value.name === 'a';
}
function chosen(flag: boolean, value: Node2 | undefined, other: Node2): string {
  return ((flag && value) || other).name;
}
function rest(a: string, b?: Node2 | null): string { return a + String(b === undefined); }
function check(options?: undefined): string { return String(options != null) + String(options === undefined); }
function kindName(node: Node2): string {
  switch (node.kind) {
    case 1: return 'one';
    case 2: return 'two';
    default: return 'other';
  }
}
export function main(): string {
  const out: string[] = [];
  const items: (string | undefined)[] = ['a', undefined];
  items.push(undefined, 'd');
  out.push(String(items.length), String(items[1]), String(items[3]), String(items[9]), String(items.find(item => item === undefined)));
  const popped = items.pop();
  out.push(String(popped), String(items.pop()), items.join('-'));
  const names: (string | null | undefined)[] = ['p', null, undefined, 'q'];
  out.push(names.join('/'));
  const dict: Record<string, number> = {};
  dict['a'] = 1; dict['b'] = 2; dict['c'] = 3;
  delete dict['a'];
  dict['a'] = 4;
  const keys: string[] = [];
  for (const key in dict) keys.push(key + dict[key]);
  out.push(keys.join(','), String(Object.prototype.hasOwnProperty.call(dict, 'b')), String(Object.prototype.hasOwnProperty.call(dict, 'z')));
  const table = new Table();
  table.entries['x'] = 1; table.entries['y'] = 2;
  delete table.entries['x'];
  table.entries['x'] = 3;
  out.push(table.scan());
  out.push(Object.keys(table.entries).join(','));
  const list = new List();
  list[list.length++] = 'm';
  list[list.length++] = 'n';
  delete list[0];
  out.push(String(list.length), String(list[0]), String(list[1]), String(Object.prototype.hasOwnProperty.call(list, 1)), String(0 in list));
  const a = new Node2('a'); const b = new Node2('b'); const c = new Node2('c');
  a.next = b; b.next = c;
  let walk: Node2 | null = a;
  const seen: string[] = [];
  do {
    seen.push(walk.name);
    if (walk.name === 'b') continue;
  } while (walk !== c && (walk = walk.next));
  out.push(seen.join(''));
  let first: Node2 | null = null;
  let last: Node2 | null = null;
  first = last = b;
  a.first = a.last = c;
  out.push(String(first === b) + String(last === b) + String(a.first === c) + String(a.last === c));
  a.first = a.last = null;
  out.push(String(a.first === null) + String(a.last === null));
  const assigned = (a.next = c);
  out.push(assigned.name + a.next.name);
  out.push(visit() + ',' + visit(name => 'hook:' + name));
  out.push(String(either(a)), String(either(null)), String(either(undefined)), String(either(b)));
  out.push(chosen(true, a, b), chosen(false, a, b), chosen(true, undefined, c));
  out.push(rest('r'), check());
  const text = 'hey';
  out.push(String(text[0]), String(text[2]), String(text[3]), String(text[1.5]), String(text[-1]));
  out.push('a<b"c'.replace(/[<"]/g, encode), 'abc'.replace(/b/g, upper), 'abc'.replace(/b/g, twice));
  a.kind = 2;
  out.push(kindName(a), kindName(b));
  a.count = 1;
  if (a.count) a.count++;
  b.count = 5;
  b.count!++;
  out.push(String(a.count) + String(b.count));
  ;
  return out.join('\\n');
}
`);
});
