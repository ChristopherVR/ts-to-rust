// The host platform layer: the WHATWG URL and URLSearchParams, and node:url's file path
// conversions, compared with Node on generated inputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dependencies, matchesNode, runRust, workspace } from './support/host.mjs';

// A deterministic pseudo-random source for generated inputs (mulberry32).
function random(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CODES = `
function codes(text: string): string {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out.push(code < 32 || code > 126 ? '#' + code : text.charAt(i));
  }
  return out.join('');
}
`;

// Pieces that reach the parser's states: schemes, slashes of both kinds, credentials, hosts of
// every kind (domains needing IDNA, IPv4 in every radix, IPv6, opaque hosts), ports, dot
// segments, Windows drive letters, and characters each percent-encode set treats differently.
const PIECES = ['/', '\\', '//', ':', '@', '?', '#', '.', '..', '%2e', '%2E%2e', '%', '%41', '%zz', '[', ']', 'a', 'B', '1',
  '0x7f', '0X', '255', '256', '4294967296', '010', ' ', '\t', '\n', 'C|', 'c:', 'file:', 'http:', 'HTTPS:', 'ws:', 'ftp:',
  'sc:', 'blob:', 'javascript:', 'localhost', 'xn--', 'xn--nxasmq6b', 'ß', 'ＡＢ', '\u3002', '\u00ad', '[::1]', '[1:0::]',
  '[::ffff:1.2.3.4]', '1.2.3.4', '0.0.0.0.', '::', '"', '<', '>', '`', '{', '}', '^', '|', "'", '~', '!', '$', '&', '+',
  ',', ';', '=', '😀', 'é', '\uD800', '\u0000', '\u007F', '\u0080', 'user:pass@', ':8080', ':0080', ':99999', ':80'];
const BASES = ['http://example.com/a/b?c#d', 'file:///C:/x/y', 'file://host/p', 'sc:opaque', 'sc://h/p/q',
  'https://u:p@h:99/x/', 'about:blank', 'blob:https://a.example/id', 'file:///'];

function inputs(seed, count) {
  const next = random(seed);
  const out = ['', ' ', 'http://example.com', 'HTTP://EXAMPLE.COM:80/./a/../b/%2e%2E/c?x#y', 'https://[0::0:1]:443/',
    'http://0x7F.1/', 'http://256.256.256.256', 'http://1.2.3.4.5', 'http://faß.de/', 'http://xn--fa-hia.de/',
    'http://a.b.c./', 'file:///C|/x', 'file://localhost/etc', 'file:c:\\x\\..\\y', '\\\\server\\share', 'sc: a b ',
    'sc:a ?q', 'javascript:alert(1)', 'mailto:x@y', 'blob:http://h/x', 'http://u:p@h:/p', 'non-spec:/.//p', 'http:/x',
    'http:\\\\h\\p', '//h/p', '?q', '#f', '../../x', 'data:text/plain,a b'];
  for (let i = 0; i < count; i++) {
    let text = '';
    const length = 1 + Math.floor(next() * 8);
    for (let j = 0; j < length; j++) text += PIECES[Math.floor(next() * PIECES.length)];
    out.push(text);
  }
  return out;
}

const COMPONENTS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search',
  'hash'];

test('URL parses, serializes and sets every component as Node does', async t => {
  const list = inputs(17, 700);
  const next = random(3);
  const pick = () => list[Math.floor(next() * list.length)];
  const relative = Array.from({ length: 400 }, () => [pick(), BASES[Math.floor(next() * BASES.length)]]);
  const sets = Array.from({ length: 500 }, () => [BASES[Math.floor(next() * BASES.length)],
    COMPONENTS.filter(name => name !== 'origin')[Math.floor(next() * 10)], pick()]);
  const source = `import { URL as NodeURL } from 'node:url';
${CODES}
const INPUTS: readonly string[] = ${JSON.stringify(list)};
const RELATIVE: readonly (readonly [string, string])[] = ${JSON.stringify(relative)};
const SETS: readonly (readonly [string, string, string])[] = ${JSON.stringify(sets)};

function parts(url: URL): string {
  return [url.href, url.origin, url.protocol, url.username, url.password, url.host, url.hostname, url.port, url.pathname,
    url.search, url.hash].map(codes).join(',');
}

export function absolute(): string {
  const out: string[] = [];
  for (const input of INPUTS) {
    try {
      out.push(parts(new URL(input)));
    } catch (error) {
      out.push(error instanceof TypeError ? 'TypeError ' + error.message : 'other');
    }
  }
  return out.join('|');
}
export function relative(): string {
  const out: string[] = [];
  for (const [input, base] of RELATIVE) {
    const parsed = URL.parse(input, base);
    out.push(parsed === null ? 'null' : parts(parsed));
    out.push(String(URL.canParse(input, base)) + String(URL.canParse(input)));
    if (parsed !== null) out.push(codes(new NodeURL('x/../y', parsed).href));
  }
  return out.join('|');
}
export function setters(): string {
  const out: string[] = [];
  for (const [href, name, value] of SETS) {
    const url = new URL(href);
    try {
      if (name === 'href') url.href = value;
      else if (name === 'protocol') url.protocol = value;
      else if (name === 'username') url.username = value;
      else if (name === 'password') url.password = value;
      else if (name === 'host') url.host = value;
      else if (name === 'hostname') url.hostname = value;
      else if (name === 'port') url.port = value;
      else if (name === 'pathname') url.pathname = value;
      else if (name === 'search') url.search = value;
      else url.hash = value;
      out.push(parts(url));
    } catch (error) {
      out.push(error instanceof TypeError ? 'TypeError ' + error.message : 'other');
    }
  }
  return out.join('|');
}
export function conversions(): string {
  const url = new URL('https://example.com/a b?q=1#h');
  const same = url;
  const other = new URL(url);
  return [String(url), \`\${url}\`, url.toString(), url.toJSON(), String(url === same), String(url === other),
    String(url.searchParams === url.searchParams), codes(other.href), typeof URL, typeof URLSearchParams].join('|');
}
`;
  await matchesNode(t, source);
});

test('URLSearchParams parses, changes and serializes as Node does, and follows its URL', async t => {
  const next = random(11);
  const WORDS = ['a', 'b', '', ' ', '+', '%20', '%zz', '%e2%82', '😀', '\uD800', '=', '&', 'é', '~', '*', '\uE000',
    '\u{10000}', 'a=b', '?'];
  const word = () => WORDS[Math.floor(next() * WORDS.length)];
  const inits = Array.from({ length: 150 }, () => {
    let text = Math.floor(next() * 3) === 0 ? '?' : '';
    for (let j = Math.floor(next() * 6); j > 0; j--) text += word() + ['=', '&', ''][Math.floor(next() * 3)];
    return text;
  });
  const steps = Array.from({ length: 150 }, () => Array.from({ length: 1 + Math.floor(next() * 6) },
    () => [['append', 'set', 'delete', 'deleteValue', 'sort', 'get', 'getAll', 'has', 'hasValue'][Math.floor(next() * 9)],
      word(), word()]));
  const source = `${CODES}
const INITS: readonly string[] = ${JSON.stringify(inits)};
const STEPS: readonly (readonly (readonly [string, string, string])[])[] = ${JSON.stringify(steps)};

function play(params: URLSearchParams, steps: readonly (readonly [string, string, string])[], out: string[]): void {
  for (const [op, a, b] of steps) {
    if (op === 'append') params.append(a, b);
    else if (op === 'set') params.set(a, b);
    else if (op === 'delete') params.delete(a);
    else if (op === 'deleteValue') params.delete(a, b);
    else if (op === 'sort') params.sort();
    else if (op === 'get') out.push(codes(params.get(a) ?? 'null'));
    else if (op === 'getAll') out.push(params.getAll(a).map(codes).join(';'));
    else if (op === 'has') out.push(String(params.has(a)));
    else out.push(String(params.has(a, b)));
    out.push(codes(params.toString()) + ' ' + String(params.size));
  }
}

export function standalone(): string {
  const out: string[] = [];
  INITS.forEach((init, index) => {
    play(new URLSearchParams(init), STEPS[index] ?? [], out);
  });
  return out.join('|');
}
export function linked(): string {
  const out: string[] = [];
  const hrefs = ['http://h/p?a=1&b=2#f', 'sc:x  ?y', 'sc:x  #y', 'https://h/', 'sc:x ?a=b'];
  STEPS.forEach((steps, index) => {
    const url = new URL(hrefs[index % hrefs.length] ?? '');
    const params = url.searchParams;
    play(params, steps, out);
    out.push(codes(url.href));
    url.search = INITS[index] ?? '';
    out.push(codes(params.toString()), codes(url.href));
    url.href = 'http://other/?n=v&n=w';
    out.push(String(params.getAll('n').length), codes(String(params)));
  });
  return out.join('|');
}
export function initializers(): string {
  const params = new URLSearchParams({ b: '2', a: '1 1', 'c d': '\\u00e9' });
  const pairs = new URLSearchParams([['x', 'y'], ['x', 'z'], ['', '']]);
  const empty = new URLSearchParams();
  return [params.toString(), pairs.toString(), empty.toString(), String(empty.size), String(pairs)].join('|');
}
`;
  await matchesNode(t, source);
});

test('URLSearchParams copies, query pairs and records preserve order and validate rows', async t => {
  await matchesNode(t, `
let trace = '';
function mark(value: string): string { trace += value; return value; }
export function copy(): string {
  const u = new URL('https://host/?a=x+y&a=%2B&=empty&b=');
  const original = u.searchParams;
  const copy = new URLSearchParams(original);
  u.search = 'z=1';
  copy.append('a', 'third');
  return [String(original === copy), copy.toString(), u.href, new URLSearchParams(undefined).toString()].join('|');
}
export function pairs(): string {
  trace = '';
  const p = new URLSearchParams([[mark('a'), mark('1')], [mark('a'), mark('2')], [mark('b'), mark('3')]]);
  const rows: string[][] = [['p', '1'], ['p', '2'], ['', ' ']];
  const q = new URLSearchParams(rows);
  rows.push(['x', '3']);
  return trace + '|' + p.toString() + '|' + q.toString() + '|' + new URLSearchParams([...rows, ['end', '!']]).toString();
}
export function record(): string {
  trace = '';
  const plain = 'hello world';
  const p = new URLSearchParams({ z: mark('z'), 10: mark('a'), plain, '2': mark('b'), '01': mark('c'),
    '😀': mark('d'), ['x y']: mark('e'), '\\ud800': mark('f'), '\\ud801': mark('g') });
  return trace + '|' + p.toString();
}
function parse(rows: string[][]): string {
  try { return new URLSearchParams(rows).toString(); }
  catch (e) { return e instanceof TypeError ? 'TypeError ' + e.message : 'other'; }
}
export function invalid(): string {
  return [parse([]), parse([[]]), parse([['k', 'v'], ['short']]), parse([['a', 'b', 'c']])].join('|');
}
`);
});

test('URLSearchParams iteration follows live edits and keeps each current pair stable', async t => {
  await matchesNode(t, `
/// <reference lib="dom.iterable" />
let calls = 0;
function once(p: URLSearchParams): URLSearchParams { calls++; return p; }
export function loops(): string {
  const u = new URL('https://example.org/?a=1&b=2&a=3&c=4');
  const p = u.searchParams;
  const seen: string[] = [];
  for (const [name, value] of once(p)) {
    if (name === 'a') {
      p.delete('b');
      if (value === '1') p.append('z', '💡');
    }
    seen.push(name + value);
  }
  for (const key of p.keys()) {
    if (key === 'c') continue;
    seen.push(key);
  }
  for (const value of p.values()) {
    seen.push(value);
    if (value === '1') u.search = '?new=X&next=Y&last=Z';
  }
  for (const [, value] of p.entries()) {
    if (value === 'Z') break;
    seen.push(value);
  }
  for (const [key] of new URLSearchParams('')) seen.push(key);
  return calls + '|' + seen.join(',') + '|' + u.href;
}
function extend(value: string, key: string, owner: URLSearchParams): void {
  if (key === 'd') owner.append('extra', value + arguments.length);
}
export function callbacks(): string {
  const url = new URL('https://example.org/?k=0&k=1&a=2');
  const p = url.searchParams;
  let trace = '';
  once(p).forEach((value, key, self) => {
    trace += key + value + (self === p);
    if (value === '0') { self.append('end', 'x'); return; }
    if (value === '1') url.search = '?a=5&b=6&c=7&d=8';
    trace += ':' + value;
  });
  p.forEach(extend);
  let count = 0;
  p.forEach(() => { count++; });
  p.forEach(function(value) { trace += arguments.length + value; });
  try {
    p.forEach((value, key) => {
      if (key === 'c') throw new Error(value);
      trace += key;
    });
  } catch (e) { trace += String(e); }
  return calls + '|' + trace + '|' + count;
}
`);
});

test('stored URLSearchParams iterators resume after break, exhaustion and query replacement', async t => {
  await matchesNode(t, `
/// <reference lib="dom.iterable" />
export function cursors(): string {
  const url = new URL('https://host/?a=1&a=2&b=3');
  const params = url.searchParams;
  const keys = params.keys();
  const alias = keys;
  const pairs = params.entries();
  const first = keys.next();
  const seen: string[] = [];
  if (!first.done) seen.push(first.value);
  for (const pair of pairs) {
    seen.push(pair[0] + pair[1]);
    break;
  }
  url.search = 'x=4&y=5&z=6';
  seen.push([...alias].join(','), String(keys.next().done));
  params.append('late', '7');
  const after = keys.next();
  if (!after.done) seen.push(after.value);
  for (const [key, value] of pairs) seen.push(key + value);
  const values = params.values();
  params.set('x', 'new');
  seen.push(Array.from(values).join(','));
  return seen.join('|');
}
export function snapshots(): string {
  const p = new URLSearchParams('x=1&x=2&y=3');
  const pairs = [...p];
  const values = [...p.values()];
  const keys = Array.from(p.keys());
  const entries = Array.from(p.entries());
  p.set('x', 'changed');
  let out = '';
  for (const pair of p) out += pair[0] + pair[1];
  for (const pair of p.entries()) out += pair[1];
  return [new URLSearchParams(pairs).toString(), new URLSearchParams(entries).toString(),
    values.join(','), keys.join(','), out].join('|');
}
function* forward(params: URLSearchParams): Generator<[string, string]> {
  yield* params;
}
export async function delegated(): Promise<string> {
  const p = new URLSearchParams('a=1&b=2');
  const iter = p[Symbol.iterator]();
  const first = iter.next();
  let out = first.done ? '' : first.value[1];
  for (const pair of forward(p)) {
    out += pair[0];
    if (pair[0] === 'a') p.append('c', '3');
  }
  for await (const [name, value] of p) {
    out += name + value;
    if (value === '2') p.set('c', 'new');
  }
  return out + '|' + new URLSearchParams([...iter]).toString();
}
`);
});

test('Array.from interleaves each URLSearchParams step with the mapper', async t => {
  await matchesNode(t, `
/// <reference lib="dom.iterable" />
export function live(): string {
  const p = new URLSearchParams('a=1&b=2');
  const alias = p;
  const pairs = Array.from(p, ([key, value], i) => {
    if (!i) alias.append('c', '3');
    return key + i + value;
  });
  const values = p.values();
  try {
    Array.from(values, value => {
      if (value === '2') throw new Error('stop');
      return value;
    });
  } catch (e) { pairs.push(String(e)); }
  return pairs.join(',') + '|' + [...values].join(',');
}
`);
});

test('URLSearchParams iteration works with the compiler declarations without DOM', t => {
  const space = workspace(t);
  const config = JSON.parse(space.read('tsconfig.json'));
  config.compilerOptions.lib = ['ES2022'];
  space.write('tsconfig.json', JSON.stringify(config));
  space.write('entry.ts', `
    export function read(): string {
      const p = new URLSearchParams('a=1&b=2');
      let s = '';
      for (const [key, value] of p.entries()) s += key + value;
      p.forEach((value, key) => { s += value + key; });
      return s;
    }
  `);
  const result = space.compile();
  assert.equal(result.status, 0, result.stderr);
});

test('fileURLToPath and pathToFileURL match Node for both variants and the platform', async t => {
  const next = random(23);
  const PIECES = ['/', '\\', 'a', 'C:', 'c:', '%', '#', '?', ' ', '\n', '\t', '..', '.', '😀', 'é', '\\\\', '//', 'srv',
    'share', '?\\UNC\\', '%2f', '%5c', '%2F', '\uD800', ':', '|', '[', ']', '~', '%e9', '%c3%a9', '%ff'];
  const paths = Array.from({ length: 300 }, () => {
    let text = '';
    for (let j = 1 + Math.floor(next() * 6); j > 0; j--) text += PIECES[Math.floor(next() * PIECES.length)];
    return text;
  });
  // A UNC path whose server is not a valid host aborts Node.js (the generated code panics).
  const serverOf = path => path.slice(path.startsWith('\\\\?\\UNC\\') ? 8 : 2).split('\\')[0];
  const safe = paths.map(path => !path.startsWith('\\\\') || /^[a-z0-9.]+$/iu.test(serverOf(path)));
  const prefixes = ['file://', 'file:///', 'file://h/', 'http://x/', 'file:', 'FILE://localhost/', ''];
  const urls = paths.map((path, index) => prefixes[index % prefixes.length] + path);
  const source = `import { fileURLToPath, pathToFileURL } from 'node:url';
import { fileURLToPath as toPathOf } from 'url';
${CODES}
const PATHS: readonly string[] = ${JSON.stringify(paths)};
const SAFE: readonly boolean[] = ${JSON.stringify(safe)};
const URLS: readonly string[] = ${JSON.stringify(urls)};

function attempt(f: () => string): string {
  try {
    return codes(f());
  } catch (error) {
    return error instanceof Error ? error.name + ' ' + codes(error.message) : 'other';
  }
}

export function toUrl(): string {
  const out: string[] = [];
  PATHS.forEach((path, index) => {
    if (SAFE[index]) out.push(attempt(() => pathToFileURL(path, { windows: true }).href));
    out.push(attempt(() => pathToFileURL('/' + path, { windows: false }).href));
    out.push(attempt(() => pathToFileURL('C:\\\\' + path).pathname));
  });
  return out.join('|');
}
export function toPath(): string {
  const out: string[] = [];
  for (const text of URLS) {
    out.push(attempt(() => fileURLToPath(text, { windows: true })));
    out.push(attempt(() => fileURLToPath(text, { windows: false })));
    out.push(attempt(() => toPathOf(new URL(text))));
  }
  return out.join('|');
}
export function roundTrip(): string {
  const out: string[] = [];
  for (const path of PATHS) out.push(attempt(() => fileURLToPath(pathToFileURL('/x/' + path))));
  return out.join('|');
}
`;
  await matchesNode(t, source);
});

test('import.meta and node:fs take file URLs as Node does', async t => {
  const space = workspace(t);
  const source = `import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { url: sourceUrl, filename, resolve: locate } = import.meta;
const sourceFolder = import.meta.dirname;
const meta = import.meta;
export function aliased(): string {
  const local = import.meta;
  return [meta.url, local['dirname'], meta.filename, meta.main, meta.resolve('./a'), local.resolve('node:fs'),
    typeof meta.resolve].join('|');
}
export function located(): string {
  const field = 'dirname';
  const { [field]: folder, url } = import.meta;
  const resolveAsset = locate;
  const here = new URL('.', import.meta.url);
  const asset = './data';
  writeFileSync(new URL('data.txt', here), 'from a URL');
  return [sourceUrl, folder, sourceFolder, url, filename, resolveAsset('./a b.txt'), typeof resolveAsset,
    (import.meta)['url'], import.meta.dirname, (import.meta).filename, String(fileURLToPath(import.meta.url) === import.meta.filename),
    import.meta.resolve(asset + '.txt?version=1#part'), import.meta.resolve('fs'),
    import.meta.resolve('node:path'), import.meta.resolve('https://example.org/a/../b'),
    import.meta.resolve('./entry.ts'), readFileSync(new URL('./data.txt', import.meta.url), 'utf8')].join('|');
}
export function notFile(): string {
  try {
    return readFileSync(new URL('https://example.com/x'), 'utf8');
  } catch (error) {
    return error instanceof TypeError ? 'TypeError ' + error.message : 'other';
  }
}
`;
  space.write('entry.ts', source);
  space.write('run.mjs', `import * as app from './entry.ts';
for (const name of ['located', 'aliased', 'notFile']) console.log(name + ': ' + app[name]());
`);
  const node = spawnSync(process.execPath, ['run.mjs'], { cwd: space.root, encoding: 'utf8' });
  assert.equal(node.status, 0, node.stderr);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const rust = runRust(space.read('generated.rs'), dependencies(space), ['located', 'aliased', 'notFile'], space.root);
  assert.equal(rust.status, 0, rust.stderr);
  assert.equal(rust.stdout, node.stdout);
});

test('import.meta.resolve selects finite specifiers at runtime and evaluates each operand once', async t => {
  const space = workspace(t);
  space.write('package.json', JSON.stringify({ type: 'module', imports: { '#asset': './assets/a b.txt' } }));
  space.write('entry.ts', `
    type Choice = 'fs' | '#asset' | './a b.txt?x=1#part' | 'https://example.org/x/../y';
    const { resolve: lookup } = import.meta;
    let count = 0;
    function select(value: Choice): Choice { count++; return value; }
    function fixed(): 'node:path' { count++; return 'node:path'; }
    function check(path: Choice): string { return import.meta.resolve(select(path)); }
    function alias(path: Choice): string { return lookup(path); }
    function shadow(lookup: string): string { const copy = lookup; return copy; }
    function maybe(flag: boolean): string {
      const find = import.meta['resolve'];
      const copy = (find);
      const again = copy;
      return again(flag ? select('fs') : '#asset');
    }
    function fail(): 'fs' | '#asset' { count++; throw new Error('stop'); }
    export function run(): string {
      const values = [check('fs'), check('#asset'), check('./a b.txt?x=1#part'), check('https://example.org/x/../y'),
        alias('fs'), alias('#asset'), maybe(false), maybe(true), shadow('local'), lookup(fixed())];
      try { values.push(import.meta.resolve(fail())); } catch (e) { values.push(e instanceof Error ? e.message : 'bad'); }
      return values.join('|') + '|' + count;
    }
  `);
  space.write('run.mjs', "import { run } from './entry.ts'; console.log('run: ' + run());");
  const node = spawnSync(process.execPath, ['run.mjs'], { cwd: space.root, encoding: 'utf8' });
  assert.equal(node.status, 0, node.stderr);
  assert.match(node.stdout, /node:fs.*a%20b\.txt.*https:\/\/example\.org\/y.*node:path\|stop\|7/u);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const rust = runRust(space.read('generated.rs'), dependencies(space), ['run'], space.root);
  assert.equal(rust.status, 0, rust.stderr);
  assert.equal(rust.stdout, node.stdout);
});

test('import.meta.resolve checks every finite alternative and rejects unbounded inputs', t => {
  const space = workspace(t);
  for (const [type, reason] of [
    ["'fs' | 'no-such-resolver-package'", /ERR_MODULE_NOT_FOUND/u],
    ["'node:path' | './bad%2Fname'", /ERR_INVALID_MODULE_SPECIFIER/u],
    ['string', /needs one constant string/u],
  ]) {
    space.write('entry.ts', `export function find(name: ${type}): string { return import.meta.resolve(name); }`);
    const compiled = space.compile();
    assert.notEqual(compiled.status, 0);
    assert.match(compiled.stderr, reason);
  }
});

test('import.meta.resolve uses the source package, import conditions and nearest installation without loading targets', async t => {
  const space = workspace(t);
  space.write('package.json', JSON.stringify({
    name: 'demo', type: 'module', imports: { '#asset': './data file.txt', '#dep': '@demo/lib/asset' },
    exports: { './self': './self.mjs' },
  }));
  for (const [dir, version] of [['', 'outer'], ['sub/', 'inner']]) {
    const pkg = dir + 'node_modules/@demo/lib/';
    space.write(pkg + 'package.json', JSON.stringify({
      name: '@demo/lib', exports: {
        '.': { require: './wrong.cjs', import: './' + version + '.mjs' },
        './*': './assets/*.dat', './internal': null,
      },
    }));
    space.write(pkg + version + '.mjs', 'throw new Error("resolution must not load this file");');
  }
  space.write('sub/nested.ts', `export function nested(name: '@demo/lib' | '@demo/lib/asset'): string {
    const { resolve: find } = import.meta;
    return find(name);
  }`);
  space.write('entry.ts', `import { nested } from './sub/nested.ts';
    const find = import.meta.resolve;
    function shadow(find: string): string { return typeof find; }
    export function located(): string {
      const name = '@demo/lib';
      return [(find)(name), import.meta['resolve'](name + '/asset'),
        import.meta.resolve('#asset'), import.meta.resolve('#dep'), import.meta.resolve('demo/self'),
        nested('@demo/lib'), nested('@demo/lib/asset'), typeof find, typeof (import.meta.resolve), shadow(name)].join('|');
    }`);
  const config = JSON.parse(space.read('tsconfig.json'));
  Object.assign(config.compilerOptions, { allowImportingTsExtensions: true, noEmit: true });
  space.write('tsconfig.json', JSON.stringify(config));
  space.write('run.mjs', "import { located } from './entry.ts'; console.log('located: ' + located());");
  const node = spawnSync(process.execPath, ['run.mjs'], { cwd: space.root, encoding: 'utf8' });
  assert.equal(node.status, 0, node.stderr);
  assert.match(node.stdout, /outer\.mjs.*data%20file\.txt.*self\.mjs.*inner\.mjs/u);
  const compiled = space.compile();
  assert.equal(compiled.status, 0, compiled.stderr);
  const rust = runRust(space.read('generated.rs'), dependencies(space), ['located'], space.root);
  assert.equal(rust.status, 0, rust.stderr);
  assert.equal(rust.stdout, node.stdout);

  // The Rust CLI extracts the embedded frontend and declarations together.
  space.write('compiler/ts-to-rust.mjs', readFileSync(new URL('../native/frontend/ts-to-rust.mjs', import.meta.url)));
  for (const file of ['host-date.d.ts', 'host-node.d.ts', 'host-url.d.ts']) {
    space.write('compiler/' + file, readFileSync(new URL('../src/' + file, import.meta.url)));
  }
  const typescript = fileURLToPath(new URL('../node_modules/typescript', import.meta.url));
  const emitter = process.env.TS_TO_RUST_TEST_EMITTER;
  const bundled = spawnSync(process.execPath, ['compiler/ts-to-rust.mjs', '--project', 'tsconfig.json', '--input', 'entry.ts',
    '--output', 'bundled.rs', '--single-file', '--no-format', ...(emitter ? ['--emitter', emitter] : [])], {
    cwd: space.root, encoding: 'utf8', env: { ...process.env, TS_TO_RUST_TYPESCRIPT: typescript },
  });
  assert.equal(bundled.status, 0, bundled.stderr);
  assert.equal(space.read('bundled.rs'), space.read('generated.rs'));

  space.write('entry.ts', "export function denied(): string { return import.meta.resolve('@demo/lib/internal'); }");
  const denied = space.compile();
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
});

test('URL component updates evaluate the receiver and old value once before the right side', async t => {
  await matchesNode(t, `
let trace = '';
function pick(u: URL): URL { trace += 'get '; return u; }
function change(u: URL): string {
  trace += 'rhs ';
  u.pathname = '/changed';
  return ' + done';
}
function label(s: string): string { trace += s + ' '; return s; }
export function update(): string {
  trace = '';
  const u = new URL('https://example.org/initial');
  pick(u).pathname += change(u);
  const p = u.searchParams;
  u.search ||= label('?first=1');
  u.search ||= label('skip');
  u.search += '&next=';
  u.search += 42;
  u.hash &&= label('skip');
  pick(u).hash ??= label('skip');
  u['hash'] += 'ready';
  u.hash &&= label('done');
  u.href += '/more';
  return trace + '|' + u.href + '|' + p.toString();
}
export async function suspend(): Promise<string> {
  trace = '';
  const u = new URL('https://example.org/');
  u['pathname'] = '/start';
  pick(u).pathname += await Promise.resolve(change(u));
  return trace + '|' + u.href;
}
`);
});

test('URL forms the layer cannot make exact fail at conversion', async t => {
  const cases = [
    ['const u = new URL("http://h/"); export const x = u.origin;\nexport function f(): void { u.origin = "x"; }', /origin/u],
    ['export function f(key: "pathname"): string { const u = new URL("http://h/"); u[key] += "x"; return u.href; }', /URL assignment needs a literal component/u],
    ['export function f(): number { const p = new URLSearchParams("a=1"); let n = 0; p.forEach(() => { n++; }, { p }); return n; }', /forEach takes one callback/u],
    ['export function f(key: string): string { return new URLSearchParams({ [key]: "v" }).toString(); }', /literal property names/u],
    ['export function f(): string { return __dirname; }', /not defined in an ES module/u],
  ];
  for (const [source, message] of cases) {
    const space = workspace(t);
    space.write('entry.ts', source);
    const result = space.compile();
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, message, source);
  }
});
