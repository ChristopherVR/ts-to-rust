// The jszip package as published, compiled from source (its pako and lie dependencies included).
import test from 'node:test';
import { createRequire } from 'node:module';
import { matchesNode } from './support/packages.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');

// jszip and the packages it requires, as installed.
const installed = (() => {
  const names = new Set(['jszip', '@types/node']);
  for (const name of names) for (const other of Object.keys(require(`../node_modules/${name}/package.json`).dependencies ?? {})) names.add(other);
  return [...names].map(name => ({ installed: name }));
})();

// An archive made by Node.js, as base64.
async function archive(options) {
  const zip = new JSZip();
  const date = new Date(Date.UTC(2020, 1, 3, 4, 5, 6));
  zip.file('a.txt', 'hello hello hello héllo', { date });
  zip.file('dir/b.xml', `<a>${'<b x="1"/>'.repeat(500)}</a>`, { date });
  zip.file('bin.dat', Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256), { date, compression: 'STORE' });
  zip.file('empty', '', { date });
  return zip.generateAsync({ type: 'base64', ...options });
}

test('JSZip.loadAsync reads stored and deflated entries', async t => {
  const [stored, deflated] = [await archive({ compression: 'STORE' }), await archive({ compression: 'DEFLATE' })];
  await matchesNode(t, installed, `
import JSZip from 'jszip';
async function read(data: string): Promise<string> {
  const zip = await JSZip.loadAsync(new Uint8Array(Buffer.from(data, 'base64')));
  const out: string[] = [];
  for (const name of Object.keys(zip.files)) {
    const file = zip.file(name);
    out.push(name + ':' + (file ? await file.async('string') : 'none'));
  }
  return out.join('|');
}
export async function stored(): Promise<string> { return read('${stored}'); }
export async function deflated(): Promise<string> { return read('${deflated}'); }
export async function formats(): Promise<string> {
  const zip = await JSZip.loadAsync(new Uint8Array(Buffer.from('${deflated}', 'base64')));
  const out: string[] = [];
  for (const name of ['a.txt', 'bin.dat', 'empty']) {
    const file = zip.file(name);
    if (!file) continue;
    const bytes = await file.async('uint8array');
    const buffer = await file.async('arraybuffer');
    out.push([name, file.dir, bytes.join('+'), await file.async('base64'), new Uint8Array(buffer).join('+')].join());
  }
  return out.join('|');
}
`, ['--compile-package', 'jszip']);
});

test('zip.file and generateAsync give the bytes Node.js gives', t => matchesNode(t, installed, `
import JSZip from 'jszip';
const date = new Date(Date.UTC(2020, 1, 3, 4, 5, 6));
function archive(): JSZip {
  const zip = new JSZip();
  zip.file('a.txt', 'hello hello hello héllo', { date });
  zip.file('dir/b.bin', new Uint8Array([1, 2, 3, 250]), { date, createFolders: false });
  zip.file('ü.txt', 'text '.repeat(200), { date, compression: 'DEFLATE' });
  return zip;
}
export async function stored(): Promise<string> {
  const bytes = await archive().generateAsync({ type: 'uint8array' });
  return Buffer.from(bytes).toString('hex');
}
export async function deflated(): Promise<string> {
  const bytes = await archive().generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return Buffer.from(bytes).toString('hex');
}
export async function roundTrip(): Promise<string> {
  const bytes = await archive().generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const zip = await JSZip.loadAsync(bytes);
  const out: string[] = [];
  for (const name of Object.keys(zip.files)) {
    const file = zip.file(name);
    out.push(name + ':' + (file ? (await file.async('string')).length : 'none'));
  }
  return out.join('|');
}
`, ['--compile-package', 'jszip']));

// The package reached only by an import() where it is first needed, in a program whose modules
// run in init() for another reason (the clock), as a type everywhere else. (A program with a
// member of its own named as JSZip.external, whose value is no constant.)
test('JSZip loaded by import() when an archive is opened', async t => {
  const data = await archive({ compression: 'DEFLATE' });
  await matchesNode(t, installed, `
import type JSZip from 'jszip';
const started = Date.now();
interface Target { name: string; external?: boolean }
async function open(bytes: Uint8Array): Promise<JSZip> {
  const { default: Zip } = await import('jszip');
  return await Zip.loadAsync(bytes);
}
export async function names(): Promise<string> {
  const target: Target = { name: 'dir/b.xml' };
  const zip = await open(new Uint8Array(Buffer.from('${data}', 'base64')));
  const again = await open(new Uint8Array(Buffer.from('${data}', 'base64')));
  return Object.keys(zip.files).join() + Object.keys(again.files).length + String(target.external ?? target.name) + (started > 0);
}
`, ['--compile-package', 'jszip']);
});

test('an entry copied through its prototype goes into another archive with its compressed data', async t => {
  const data = await archive({ compression: 'DEFLATE' });
  await matchesNode(t, installed, `
import JSZip from 'jszip';
const renamed = (item: JSZip.JSZipObject, name: string): JSZip.JSZipObject =>
  Object.assign(Object.create(Object.getPrototypeOf(item) as object), item, { name });
export async function main(): Promise<string> {
  const zip = await JSZip.loadAsync(new Uint8Array(Buffer.from('${data}', 'base64')));
  const out = new JSZip();
  const take = (from: string, path = from) => { out.files[path] = renamed(zip.files[from]!, path); };
  take('a.txt'); take('dir/b.xml', 'c.xml'); take('bin.dat', 'd.dat');
  const moved = out.files['c.xml']!;
  const bytes = await out.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const read = await JSZip.loadAsync(bytes);
  return [moved.name, zip.files['dir/b.xml']!.name, moved === zip.files['dir/b.xml'], Object.keys(read.files).join(),
    (await moved.async('string')).length, await read.file('a.txt')!.async('string'),
    (await read.file('d.dat')!.async('uint8array')).join(), Buffer.from(bytes).toString('base64')].join('|');
}
`, ['--compile-package', 'jszip']);
});

// A program that opens untrusted archives: declared sizes, which only the package's own objects
// have, a stream the declarations leave out, and an `async` of each entry that checks both.
const GUARD = `
import JSZip from 'jszip';
interface Internal { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }
function declared(entry: JSZip.JSZipObject): number {
  const data = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data;
  const size = Number(data?.uncompressedSize ?? 0);
  return Number.isFinite(size) && size > 0 ? size : 0;
}
function inflate(entry: JSZip.JSZipObject, limit: number): Promise<Uint8Array> {
  const stream = (entry as unknown as Internal).internalStream('uint8array');
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let stopped = false;
    const fail = (error: Error): void => {
      if (stopped) return;
      stopped = true;
      stream.pause();
      reject(error);
    };
    stream.on('data', chunk => {
      if (stopped) { stream.pause(); return; }
      size += chunk.byteLength;
      if (size > limit) { fail(new RangeError(entry.name + ' passes ' + limit)); return; }
      chunks.push(chunk);
    });
    stream.on('error', error => fail(error));
    stream.on('end', () => {
      if (stopped) return;
      const out = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
      resolve(out);
    });
    stream.resume();
  });
}
async function* chunksOf(entry: JSZip.JSZipObject): AsyncGenerator<Uint8Array, void, undefined> {
  const stream = (entry as unknown as Internal).internalStream('uint8array');
  const queue: Uint8Array[] = [];
  let ended = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  stream.on('data', chunk => { queue.push(chunk); if (queue.length > 2) stream.pause(); wake?.(); });
  stream.on('error', error => { failure ??= error; wake?.(); });
  stream.on('end', () => { ended = true; wake?.(); });
  stream.resume();
  for (;;) {
    if (failure) throw failure;
    const chunk = queue.shift();
    if (chunk) { yield chunk; continue; }
    if (ended) return;
    await new Promise<void>(resolve => { wake = resolve; stream.resume(); });
    wake = undefined;
  }
}
`;

test('members of an entry the declarations leave out are read, and its stream', async t => {
  const data = await archive({ compression: 'DEFLATE' });
  const broken = Buffer.from(await archive({ compression: 'DEFLATE' }), 'base64');
  // (A byte of the compressed data of dir/b.xml.)
  broken[broken.indexOf('dir/b.xml') + 12] ^= 0xff;
  await matchesNode(t, installed, `${GUARD}
export async function sizes(): Promise<string> {
  const zip = await JSZip.loadAsync(new Uint8Array(Buffer.from('${data}', 'base64')));
  zip.file('new.txt', 'new text');
  const out: string[] = [];
  for (const entry of Object.values(zip.files)) {
    const raw = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName;
    out.push(entry.name + declared(entry) + (raw ?? 'none') + String((entry as unknown as { _data?: { compressedSize?: number } })._data?.compressedSize));
  }
  return out.join();
}
export async function streamed(): Promise<string> {
  const out: string[] = [];
  for (const text of ['${data}', '${broken.toString('base64')}']) {
    const zip = await JSZip.loadAsync(new Uint8Array(Buffer.from(text, 'base64')));
    for (const [name, limit] of [['a.txt', 100], ['dir/b.xml', 100000], ['dir/b.xml', 50], ['bin.dat', 300]] as [string, number][]) {
      const entry = zip.file(name);
      if (!entry) continue;
      try {
        const bytes = await inflate(entry, limit);
        out.push(name + bytes.length + '/' + bytes[bytes.length - 1]);
        let size = 0;
        for await (const chunk of chunksOf(entry)) size += chunk.length;
        out.push(String(size));
      } catch (error) {
        out.push(error instanceof Error ? error.name + ':' + error.message : 'other');
      }
    }
  }
  return out.join('|');
}
`, ['--compile-package', 'jszip']);
});

test('async of one entry is replaced, for every later call of it alone', async t => {
  const data = await archive({ compression: 'DEFLATE' });
  await matchesNode(t, installed, `${GUARD}
function guard(zip: JSZip, limit: number, log: string[]): JSZip {
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || entry.name === 'empty') continue;
    const original = entry.async.bind(entry) as (type: string, onUpdate?: unknown) => Promise<unknown>;
    (entry as unknown as { async: unknown }).async = async (type: string, onUpdate?: unknown) => {
      log.push(entry.name + ':' + type);
      if (declared(entry) > limit) throw new RangeError(entry.name + ' is too large');
      const bytes = await inflate(entry, limit);
      switch (type) {
        case 'uint8array': return bytes;
        case 'string': return 'guarded ' + new TextDecoder().decode(bytes);
        case 'arraybuffer': return bytes.buffer;
        default: return original(type, onUpdate);
      }
    };
  }
  return zip;
}
// (A string that is a method's name, and a local named as a method nothing calls.)
const folder = ['1', 'on', 'end'].includes('on');
export async function main(): Promise<string> {
  const log: string[] = [String(folder)];
  const zip = guard(await JSZip.loadAsync(new Uint8Array(Buffer.from('${data}', 'base64'))), 1000, log);
  const out: string[] = [];
  for (const name of ['a.txt', 'dir/b.xml', 'empty', 'bin.dat']) {
    const entry = zip.file(name);
    if (!entry) continue;
    try { out.push((await entry.async('string')).length + '/' + (await entry.async('base64')).slice(0, 20)); }
    catch (error) { out.push(error instanceof Error ? error.message : 'other'); }
  }
  const bytes = await zip.file('bin.dat')?.async('uint8array');
  out.push(String(bytes?.length));
  zip.file('a.txt', 'another');
  out.push(await zip.file('a.txt')!.async('string'));
  return out.concat(log).join('|');
}
`, ['--compile-package', 'jszip']);
});

test('promises are the data of files', t => matchesNode(t, installed, `
import JSZip from 'jszip';
export async function main(): Promise<string> {
  const zip = new JSZip();
  const source = new JSZip();
  source.file('s.txt', 'from source');
  zip.file('a.txt', 'text');
  zip.file('b.txt', source.file('s.txt')!.async('uint8array'));
  zip.file('c.txt', Promise.resolve(new Uint8Array([65, 66])));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const back = await JSZip.loadAsync(bytes);
  const out: string[] = [];
  for (const name of Object.keys(back.files)) out.push(name + (await back.file(name)!.async('string')));
  zip.file('d.txt', Promise.reject<Uint8Array>(new Error('gone')));
  try { await zip.generateAsync({ type: 'uint8array' }); } catch (e) { out.push(e instanceof Error ? e.message : 'x'); }
  return out.join();
}
`, ['--compile-package', 'jszip']));

test('the result of async is caught and chained where the file may be missing', t => matchesNode(t, installed, `
import type JSZip from 'jszip';
function size(bytes: Uint8Array): number { return bytes.length; }
async function text(zip: JSZip, name: string): Promise<string | undefined> { return zip.file(name)?.async('string').catch(() => undefined); }
export async function run(): Promise<string> {
  const { default: Zip } = await import('jszip');
  const zip = new Zip();
  zip.file('a', 'one');
  const out: unknown[] = [];
  for (const name of ['a', 'c']) {
    const bytes = await zip
      .file(name)
      ?.async('uint8array')
      .catch(() => undefined);
    out.push(bytes && size(bytes), await text(zip, name), await zip.file(name)?.async('string').then(t => t.toUpperCase()).catch(() => 'failed'),
      await Promise.resolve(name).then(n => zip.file(n)?.async('string').then(t => t.length, () => -1)),
      await zip.file(name)?.async('string').catch(() => 'x').finally(() => { out.push('f'); }));
  }
  return out.map(String).join();
}
`, ['--compile-package', 'jszip']));

test('entries are taken apart in loops and callbacks, and copied beside promises', t => matchesNode(t, installed, `
import JSZip from 'jszip';
const renamed = (item: JSZip.JSZipObject, name: string): JSZip.JSZipObject =>
  Object.assign(Object.create(Object.getPrototypeOf(item) as object), item, { name });
const folder = '1';
export async function main(): Promise<string> {
  const zip = new JSZip();
  zip.file('a.txt', 'text');
  zip.file('b.txt', new Uint8Array(3));
  zip.file('c.txt', Promise.resolve(new Uint8Array([65, 66])));
  const out: string[] = [folder];
  for (const { name, dir } of Object.values(zip.files)) if (!dir) out.push(name);
  const other = new JSZip();
  for (const item of Object.values(zip.files)) {
    other.files[item.name + '2'] = renamed(item, item.name + '2');
  }
  for (const [key, { name }] of Object.entries(other.files)) out.push(key + name);
  out.push(...Object.values(zip.files).filter(({ dir }) => !dir).map(({ name }) => name), String(Object.entries(zip.files).some(([, { dir }]) => dir)));
  return out.join();
}
`, ['--compile-package', 'jszip']));

test('files are removed, listed, filtered and put in folders as in Node.js', t => matchesNode(t, installed, `
import JSZip from 'jszip';
const date = new Date(Date.UTC(2020, 1, 3, 4, 5, 6));
function names(files: JSZip.JSZipObject[]): string { return files.map(file => file.name).join('+'); }
function find(zip: JSZip, name: string): JSZip.JSZipObject | null { return zip.file(name); }
export async function main(): Promise<string> {
  const zip = new JSZip();
  zip.file('a.txt', 'one', { date });
  zip.file('b/c.txt', 'two', { date });
  zip.file('d.txt', 'three', { date });
  zip.folder('sub')?.file('e.txt', 'four', { date });
  zip.remove('d.txt');
  zip.remove('missing');
  const out: string[] = [];
  zip.forEach((path: string, file: JSZip.JSZipObject) => { out.push(path + (file.dir ? '/' : '') + file.name); });
  out.push(zip.filter((path, file) => !file.dir && path.endsWith('.txt')).map(file => file.name).join('+'));
  zip.remove('b');
  out.push(names([...zip.filter(() => true)]));
  const file = find(zip, 'sub/e.txt');
  if (file) out.push(await file.async('string'));
  out.push(find(zip, 'b/c.txt') === null ? 'gone' : 'there');
  const kept = new Map<string, JSZip.JSZipObject>();
  for (const [name, entry] of Object.entries(zip.files)) if (!entry.dir) kept.set(name, entry);
  out.push([...kept.keys()].join('+'));
  out.push(zip.file(/^sub.*txt$/).map(file => file.name).join('+'));
  const bytes = await zip.file('a.txt')?.async('uint8array');
  const none = await zip.file('zz')?.async('uint8array');
  out.push(String(bytes?.length) + String(none === undefined) + ((await zip.file('zz')?.async('string')) ?? 'missing'));
  for (const entry of Object.values(zip.files)) entry.date = date;
  const again = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  out.push(Buffer.from(again).toString('hex'));
  return out.join('|');
}
`, ['--compile-package', 'jszip']));
