// The host platform layer, second part: URI coding, text encodings, timers, abort signals, the
// file system and compression, each compared with Node byte for byte.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode, workspace } from './support/host.mjs';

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
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
  return out.join('.');
}
`;

test('URI encoding and decoding match Node, including every URIError', async t => {
  const next = random(11);
  const pieces = ['a', 'Z', '0', '-', '_', '.', '!', '~', '*', "'", '(', ')', ';', '/', '?', ':', '@', '&', '=', '+', '$', ',', '#',
    ' ', '%', 'é', '€', '😀', '\uD800', '\uDC00', '\u0000', '\u007F', '\u0080', '￿'];
  const encodeInputs = ['', 'abc', 'a b&c=d/e?f#g', 'ü€😀', '\uD800', 'x\uDC00', '😀\uD83D', '%'];
  for (let i = 0; i < 300; i++) {
    let text = '';
    const length = Math.floor(next() * 8);
    for (let j = 0; j < length; j++) text += pieces[Math.floor(next() * pieces.length)];
    encodeInputs.push(text);
  }
  const escapes = ['%41', '%2F', '%2f', '%3B', '%23', '%25', '%C3%A9', '%E2%82%AC', '%F0%9F%98%80', '%', '%4', '%G1', '%C3', '%C3%',
    '%C3%2', '%C3A9', '%80', '%BF', '%C0%80', '%C1%BF', '%E0%80%80', '%ED%A0%80', '%F4%90%80%80', '%F8%80%80%80%80', '%FF',
    '%E2%82', '%F0%9F%98', '%C3%C3', 'a', '/', '%%', '%7F', '%00'];
  const decodeInputs = ['', 'abc', '%41%42', 'a%20b', '%E2%82%AC%F0%9F%98%80', '%;/?:@&=+$,#', ...escapes];
  for (let i = 0; i < 400; i++) {
    let text = '';
    const length = Math.floor(next() * 5);
    for (let j = 0; j < length; j++) text += escapes[Math.floor(next() * escapes.length)];
    decodeInputs.push(text);
  }
  const source = `${CODES}
const ENCODE: readonly string[] = ${JSON.stringify(encodeInputs)};
const DECODE: readonly string[] = ${JSON.stringify(decodeInputs)};

function each(inputs: readonly string[], f: (text: string) => string): string {
  const out: string[] = [];
  for (const input of inputs) {
    try {
      out.push(codes(f(input)));
    } catch (error) {
      out.push('<' + (error instanceof URIError) + ' ' + (error as Error).name + ': ' + (error as Error).message + '>');
    }
  }
  return out.join('|');
}

export function component(): string {
  return each(ENCODE, text => encodeURIComponent(text));
}
export function uri(): string {
  return each(ENCODE, text => encodeURI(text));
}
export function decodeComponent(): string {
  return each(DECODE, text => decodeURIComponent(text));
}
export function decodeWhole(): string {
  return each(DECODE, text => decodeURI(text));
}
export function roundTrip(): string {
  return decodeURIComponent(encodeURIComponent('a b/ü€😀')) + decodeURI(encodeURI('http://x/ä?q=1#f'));
}
`;
  await matchesNode(t, source);
});

test('TextDecoder resolves every label and decodes every single-byte encoding as Node does', async t => {
  const { LABELS, ENCODINGS, FIRST_SINGLE_BYTE } = await import('../src/host-encoding.mjs');
  const next = random(5);
  // Labels Node.js decodes with ICU are left out: compiled code panics for them.
  const icu = new Set(ENCODINGS.slice(0, FIRST_SINGLE_BYTE).filter(name => !name.startsWith('utf-') && name !== 'replacement'));
  const labels = [...LABELS.keys()].filter(label => !icu.has(LABELS.get(label)));
  const variants = labels.flatMap(label => [label, ` ${label.toUpperCase()}\n`, `\f${label}\t`]);
  variants.push('', 'bogus', 'utf 8', ' utf-8', 'Koi8-r', 'latinı', 'utf-8\u0000', 'replacement', 'hz-gb-2312', 'iso-2022-kr');
  const singles = ENCODINGS.slice(FIRST_SINGLE_BYTE);
  const random8 = [];
  for (let i = 0; i < 60; i++) {
    const length = Math.floor(next() * 12);
    random8.push(Array.from({ length }, () => next() < 0.5 ? Math.floor(next() * 256) : [0xef, 0xbb, 0xbf, 0xff, 0xfe, 0xd8, 0xdc, 0xc3, 0xa9, 0x80][Math.floor(next() * 10)]));
  }
  const source = `${CODES}
const LABELS: readonly string[] = ${JSON.stringify(variants)};
const SINGLES: readonly string[] = ${JSON.stringify(singles)};
const RANDOM: readonly (readonly number[])[] = ${JSON.stringify(random8)};

export function labels(): string {
  const out: string[] = [];
  for (const label of LABELS) {
    try {
      const decoder = new TextDecoder(label);
      out.push(decoder.encoding + ' ' + decoder.fatal + ' ' + decoder.ignoreBOM);
    } catch (error) {
      out.push('<' + (error instanceof RangeError) + ' ' + (error as Error).message + '>');
    }
  }
  return out.join('|');
}

function all(): Uint8Array {
  const bytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) bytes[i] = i;
  return bytes;
}

export function singleByte(): string {
  const out: string[] = [];
  for (const name of SINGLES) {
    out.push(codes(new TextDecoder(name).decode(all())));
    const fatal = new TextDecoder(name, { fatal: true });
    try {
      out.push(codes(fatal.decode(all())));
    } catch (error) {
      out.push('<' + (error instanceof TypeError) + ' ' + (error as Error).message + '>');
    }
    out.push(codes(fatal.decode(new Uint8Array([0x41, 0x7f]))));
  }
  return out.join('|');
}

export function utf(): string {
  const out: string[] = [];
  for (const name of ['utf-8', 'utf-16le', 'utf-16be']) {
    for (const fatal of [false, true]) {
      for (const ignoreBOM of [false, true]) {
        const decoder = new TextDecoder(name, { fatal, ignoreBOM });
        for (const input of RANDOM) {
          try {
            out.push(codes(decoder.decode(new Uint8Array(input))));
          } catch (error) {
            out.push('<' + (error as Error).name + ': ' + (error as Error).message + '>');
          }
        }
      }
    }
  }
  return out.join('|');
}

const LATIN = new TextDecoder('latin1');
const STRICT = new TextDecoder('windows-1253', { fatal: true });

export function literal(): string {
  const bytes = new Uint8Array([0x41, 0x80, 0x9f, 0xe9, 0xff]);
  let out = codes(LATIN.decode(bytes)) + ' ' + codes(new TextDecoder('iso-8859-2').decode(bytes));
  try {
    out += ' ' + STRICT.decode(new Uint8Array([0xaa]));
  } catch (error) {
    out += ' <' + (error as Error).name + ': ' + (error as Error).message + '>';
  }
  const local = new TextDecoder('koi8-r', { fatal: false });
  return out + ' ' + codes(local.decode(bytes));
}

// Upstream's fallback pattern: a label computed at run time, with a fallback decoder.
function decoderFor(label: string): TextDecoder | undefined {
  try {
    return new TextDecoder(label === 'utf8' ? 'utf-8' : label);
  } catch {
    return undefined;
  }
}

function decoderOr(label: string): TextDecoder {
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder('windows-1252');
  }
}

export function fallback(): string {
  const bytes = new Uint8Array([0xc3, 0xa9, 0x80]);
  const out: string[] = [];
  for (const page of [1250, 1251, 1252, 1257, 1300, 28591, 28592]) {
    const label = page >= 28591 ? 'iso-8859-' + (page - 28590) : 'windows-' + page;
    const decoder = decoderOr(label);
    out.push(decoder.encoding + '=' + codes(decoder.decode(bytes)));
    const found = decoderFor(label);
    out.push(found ? codes(found.decode(bytes)) : 'none');
  }
  return out.join('|');
}
`;
  await matchesNode(t, source);
});

test('setTimeout ids, clearTimeout, setInterval and clearInterval run in Node order', async t => {
  // Node reschedules intervals from the actual callback time. Synchronize on the
  // ticks themselves so a delayed callback cannot race a fixed cancellation deadline.
  const source = `
class Log {
  text = '';
  count = 0;
  timer: number | undefined = undefined;
  put(entry: string): void { this.text += entry + ' '; }
}

class Repeater {
  count = 0;
  timer: number | undefined = undefined;
  constructor(readonly log: Log) {}
  start(): Promise<void> {
    return new Promise<void>(resolve => {
      this.timer = setInterval(() => {
        this.count++;
        this.log.put('self' + this.count);
        if (this.count === 3) {
          clearInterval(this.timer);
          resolve();
        }
      }, 20);
    });
  }
}

export async function timers(): Promise<string> {
  const log = new Log();
  const cancelled = setTimeout(() => log.put('never'), 60);
  const kept = setTimeout(() => log.put('t100'), 100);
  log.put(String(cancelled !== kept) + (kept ? 'truthy' : 'falsy'));
  clearTimeout(cancelled);
  clearTimeout(undefined);
  clearInterval(undefined);
  queueMicrotask(() => log.put('micro'));
  await new Promise<void>(resolve => {
    log.timer = setInterval(() => {
      log.count++;
      log.put('tick' + log.count);
      if (log.count === 2) resolve();
    }, 150);
  });
  clearInterval(log.timer);
  log.put('stop');
  await new Repeater(log).start();
  await new Promise<void>(resolve => setTimeout(() => resolve(), 180));
  log.put('end');
  return log.text;
}

export async function optional(): Promise<string> {
  const log = new Log();
  let pending: number | undefined;
  for (const delay of [40, 80, 120]) {
    if (pending !== undefined) clearTimeout(pending);
    pending = setTimeout(() => log.put('fired' + delay), delay);
  }
  await new Promise<void>(resolve => setTimeout(() => resolve(), 200));
  return log.text;
}
`;
  await matchesNode(t, source, 'optional: fired120 \ntimers: truetruthy micro t100 tick1 tick2 stop self1 self2 self3 end \n');
});

test('performance.now is monotonic and sees the time timers wait', async t => {
  const source = `
export async function elapsed(): Promise<string> {
  const start = performance.now();
  const again = performance.now();
  await new Promise<void>(resolve => setTimeout(() => resolve(), 120));
  const end = performance.now();
  return [again >= start, end - start >= 110, end - start < 5000, typeof performance === 'object', typeof performance.now === 'function'].join(' ');
}
`;
  await matchesNode(t, source, 'elapsed: true true true true true\n');
});

test('performance marks and measures match Node: entries, order, relations and errors', async t => {
  // Times are not deterministic: the program prints their relations (an entry's start is a
  // mark's, a duration is end minus start, times only grow) and the times it chose itself.
  const source = `
function show(entry: PerformanceEntry): string {
  return entry.name + ':' + entry.entryType;
}

function attempt(run: () => void): string {
  try {
    run();
    return 'ok';
  } catch (error) {
    return error instanceof Error ? error.name + ': ' + error.message : 'other';
  }
}

export function timeline(): string {
  const out: string[] = [];
  const a = performance.mark('a');
  const later = performance.now();
  out.push(show(a) + ' ' + a.duration + ' ' + (a.startTime >= 0) + ' ' + (a.startTime <= later) + ' ' + String(a.detail));
  const b = performance.mark('b', { startTime: 1e9, detail: { x: 1, y: [1, 'two', null] } });
  out.push(b.startTime + ' ' + JSON.stringify(b.detail));
  const ab = performance.measure('a-b', 'a', 'b');
  out.push(show(ab) + ' ' + (ab.startTime === a.startTime) + ' ' + (ab.duration === 1e9 - a.startTime) + ' ' + String(ab.detail));
  const fixed = performance.measure('fixed', { start: 1e6, end: 1e6 + 4, detail: [1] });
  out.push(fixed.startTime + ' ' + fixed.duration + ' ' + JSON.stringify(fixed.detail));
  const fromB = performance.measure('from-b', { start: 'b', duration: 3 });
  out.push(fromB.startTime + ' ' + fromB.duration);
  const untilB = performance.measure('until-b', { end: 'b', duration: 2.5 });
  out.push(untilB.startTime + ' ' + untilB.duration);
  const toB = performance.measure('to-b', undefined, 'b');
  out.push(toB.startTime + ' ' + toB.duration);
  const before = performance.now();
  const now = performance.measure('now');
  const sinceA = performance.measure('since-a', 'a');
  const after = performance.now();
  out.push(now.startTime + ' ' + (now.duration >= before) + ' ' + (now.duration <= after));
  out.push((sinceA.startTime === a.startTime) + ' ' + (sinceA.startTime + sinceA.duration >= before));
  const options = performance.measure('options', { duration: 5, detail: 'text' });
  out.push(options.startTime + ' ' + (options.duration >= before) + ' ' + String(options.detail));
  performance.mark('b', { startTime: 2e9 });
  out.push(String(performance.measure('b-again', 'b').startTime));
  out.push(attempt(() => { performance.measure('x', 'nope'); }));
  out.push(attempt(() => { performance.measure('x', 'a', 'nope'); }));
  out.push(attempt(() => { performance.measure('x', { start: 'nope' }); }));
  out.push(attempt(() => { performance.measure('x', { start: 1, end: 2, duration: 3 }); }));
  out.push(attempt(() => { performance.measure('x', { start: 1 }, 'b'); }));
  out.push(attempt(() => { performance.measure('x', { end: -2 }); }));
  out.push(attempt(() => { performance.measure('x', { start: 1, duration: -1e21 }); }));
  out.push(attempt(() => { performance.mark('y', { startTime: -1.5e-7 }); }));
  out.push(attempt(() => { performance.mark('y', { startTime: -Infinity }); }));
  out.push(attempt(() => { performance.mark('nodeStart'); }));
  out.push(attempt(() => { performance.clearMarks('loopExit'); }));
  out.push(performance.getEntries().map(show).join(','));
  out.push(performance.getEntriesByName('b').map(entry => String(entry.startTime)).join(','));
  out.push(performance.getEntriesByName('a', 'measure').length + ' ' + performance.getEntriesByName('a', 'mark').length
    + ' ' + performance.getEntriesByType('mark').length + ' ' + performance.getEntriesByType('measure').length
    + ' ' + performance.getEntriesByType('bogus').length + ' ' + performance.getEntriesByName('a', 'bogus').length);
  performance.clearMarks('b');
  out.push(performance.getEntriesByType('mark').map(show).join(',') + ' ' + attempt(() => { performance.measure('x', 'b'); }));
  performance.clearMeasures('fixed');
  out.push(performance.getEntriesByType('measure').length + ' ' + performance.getEntriesByName('fixed').length);
  performance.clearMeasures();
  out.push(performance.getEntries().map(show).join(','));
  performance.clearMarks();
  out.push(performance.getEntries().length + ' ' + typeof performance.mark + ' ' + typeof performance.getEntries);
  return out.join('\\n');
}

// Entries with equal start times keep the order they were made in, marks before measures.
export function ties(): string {
  for (const name of ['c', 'a', 'b']) performance.mark(name, { startTime: 7 });
  performance.measure('m', { start: 7, end: 9 });
  performance.mark('first', { startTime: 3 });
  performance.mark('nan', { startTime: NaN });
  performance.measure('m0', { start: 0, end: 7 });
  const names = performance.getEntries().map(entry => entry.name).join(',');
  performance.clearMarks();
  performance.clearMeasures();
  return names;
}
`;
  await matchesNode(t, source);
});

test('the detail of a performance entry is a copy, as in Node', t => compareStrings(t, `
export function detailed(): string {
  const data: unknown = JSON.parse('{"x":1,"list":[1,[2]]}');
  const mark = performance.mark('a', { detail: data });
  const measured = performance.measure('m', { start: 1, end: 2, detail: data });
  (data as { x: number }).x = 2;
  return [String(JSON.stringify(mark.detail)), String(JSON.stringify(measured.detail)), String(mark.detail === data), String(mark.detail === mark.detail)].join(' ');
}
`, ['detailed']));

test('performance user timing forms that cannot be exact fail at conversion', async t => {
  await rejects(t, [
    ['a milestone', "export function f(): number { return performance.measure('x', 'nodeStart').duration; }", /milestone is unsupported/u],
    ['a milestone in options', "export function f(): number { return performance.measure('x', { start: 'loopStart' }).duration; }",
      /milestone is unsupported/u],
    ['getEntries with fetch', "export async function f(): Promise<number> { await fetch('http://localhost:1'); return performance.getEntries().length; }",
      /resource entry for each fetch/u],
    ['resource entries with fetch', "export async function f(): Promise<number> { await fetch('http://localhost:1'); return performance.getEntriesByType('resource').length; }",
      /resource entry for each fetch/u],
    ['a function detail', "export function f(): void { performance.mark('x', { detail: () => 1 }); }", /dynamically typed value|unsupported/u],
    ['a class instance detail', "class Point { x = 1; }\nexport function f(): void { performance.mark('x', { detail: new Point() }); }",
      /class instance/u],
    ['options that are not a literal', "export function f(): void { const options = { startTime: 1 }; performance.mark('x', options); }",
      /object literal/u],
    ['an entry method', "export function f(): string { return JSON.stringify(performance.mark('x').toJSON()); }", /toJSON|not supported/u],
  ]);
});

test('node:fs reads, writes, lists and makes directories as Node does, with its errors', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const base = mkdtempSync(join(tmpdir(), 'ts-rust-fs-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const next = random(3);
  const bytes = Array.from({ length: 300 }, () => next() < 0.6 ? Math.floor(next() * 128) : Math.floor(next() * 256));
  const source = `${CODES}
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

const BASE = ${JSON.stringify(base)};
const BYTES: readonly number[] = ${JSON.stringify(bytes)};

function list(bytes: Uint8Array): string {
  const out: number[] = [];
  for (const byte of bytes) out.push(byte);
  return out.join(',');
}

function attempt(f: () => string): string {
  try {
    return f();
  } catch (error) {
    return '<' + (error as Error).name + ': ' + (error as Error).message + '>';
  }
}

export function sync(): string {
  const dir = BASE + '/sync';
  mkdirSync(dir + '/a/b', { recursive: true });
  mkdirSync(dir + '/a/b', { recursive: true });
  const out: string[] = [];
  out.push(attempt(() => { mkdirSync(dir + '/a'); return 'made'; }));
  writeFileSync(dir + '/text.txt', 'h\\u00e9llo \\ud83d\\ude00 \\ud800!');
  writeFileSync(dir + '/bytes.bin', new Uint8Array(BYTES));
  writeFileSync(dir + '/a/empty.txt', '');
  out.push(codes(readFileSync(dir + '/text.txt', 'utf8')));
  out.push(codes(readFileSync(dir + '/bytes.bin', { encoding: 'utf-8' })));
  out.push(codes(readFileSync(dir + '/bytes.bin', 'latin1')));
  out.push(list(readFileSync(dir + '/bytes.bin')));
  out.push(String(readFileSync(dir + '/a/empty.txt').length));
  out.push(readdirSync(dir).join(','), readdirSync(dir + '/a').join(','));
  out.push([existsSync(dir), existsSync(dir + '/text.txt'), existsSync(dir + '/missing'), existsSync('')].join(','));
  out.push(attempt(() => readFileSync(dir + '/missing.txt', 'utf8')));
  out.push(attempt(() => codes(readFileSync(dir, 'utf8'))));
  out.push(attempt(() => readdirSync(dir + '/missing').join(',')));
  out.push(attempt(() => readdirSync(dir + '/text.txt').join(',')));
  out.push(attempt(() => { writeFileSync(dir + '/missing/x.txt', 'x'); return 'written'; }));
  out.push(attempt(() => { writeFileSync(dir + '/a', 'x'); return 'written'; }));
  out.push(attempt(() => { mkdirSync(dir + '/missing/deeper'); return 'made'; }));
  out.push(attempt(() => { mkdirSync(dir + '/text.txt', { recursive: true }); return 'made'; }));
  return out.join('|');
}

class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function promises(): Promise<string> {
  const dir = BASE + '/async';
  await mkdir(dir + '/sub', { recursive: true });
  await writeFile(dir + '/one.txt', 'one');
  await writeFile(dir + '/two.bin', new Uint8Array([1, 2, 255]));
  const log = new Log();
  const read = readFile(dir + '/one.txt', 'utf8').then(text => { log.put('read ' + text); });
  Promise.resolve().then(() => log.put('micro'));
  log.put('sync');
  await read;
  const texts = await Promise.all([readFile(dir + '/one.txt', 'latin1'), readFile(dir + '/two.bin', 'latin1')]);
  log.put(texts.map(text => codes(text)).join(';'));
  log.put(list(await readFile(dir + '/two.bin')));
  const names = await readdir(dir);
  log.put(names.join(','));
  try {
    await readFile(dir + '/missing.txt');
  } catch (error) {
    log.put('<' + (error as Error).message + '>');
  }
  try {
    await mkdir(dir + '/sub');
  } catch (error) {
    log.put('<' + (error as Error).message + '>');
  }
  return log.text;
}
`;
  await matchesNode(t, source);
});

test('DOMException locals retain their type and identity without async runtime support', async t => {
  await matchesNode(t, `
export function direct(): string {
  const original = new DOMException('description', 'TypeError');
  const alias = original;
  const make = (msg: string, name?: string): string => {
    const err = new DOMException(msg, name);
    return err.name + ':' + err.message + ':' + err.code;
  };
  const dyn = [make('m1', 'AbortError'), make('m2', 'TimeoutError'), make('m3', 'CustomName'), make('m4', undefined)].join(';');
  return [typeof DOMException, String(original instanceof DOMException), String(original instanceof TypeError),
    String(alias === original), String(alias === new DOMException('description', 'TypeError')),
    original.name, original.message, String(new DOMException(undefined, undefined)), dyn].join('|');
}
`);
});

test('DOMException identity and legacy codes survive catches, aborts and promise rejection', async t => {
  const names = ['IndexSizeError', 'DOMStringSizeError', 'HierarchyRequestError', 'WrongDocumentError',
    'InvalidCharacterError', 'NoDataAllowedError', 'NoModificationAllowedError', 'NotFoundError', 'NotSupportedError',
    'InUseAttributeError', 'InvalidStateError', 'SyntaxError', 'InvalidModificationError', 'NamespaceError',
    'InvalidAccessError', 'ValidationError', 'TypeMismatchError', 'SecurityError', 'NetworkError', 'AbortError',
    'URLMismatchError', 'QuotaExceededError', 'TimeoutError', 'InvalidNodeTypeError', 'DataCloneError', 'Custom'];
  await matchesNode(t, `
function describe(signal: AbortSignal): string {
  const reason = signal.reason;
  if (reason instanceof DOMException) return reason.name + ':' + reason.code + ':' + (reason instanceof Error);
  return 'other';
}
export function codes(): string {
  const out = [typeof DOMException, describe(AbortSignal.abort()), describe(AbortSignal.abort(new TypeError('plain'))),
    describe(AbortSignal.abort({name: 'AbortError'})), describe(new AbortController().signal)];
  ${names.map(name => `out.push(describe(AbortSignal.abort(new DOMException('stop', '${name}'))));`).join('\n  ')}
  const custom = new DOMException('custom', 'TypeError');
  out.push(String(custom === AbortSignal.abort(custom).reason));
  const unguarded = AbortSignal.abort().reason;
  out.push(String(unguarded.code), String('code' in unguarded), String(Object.hasOwn(unguarded, 'message')),
    String(Object.hasOwn(unguarded, 'code')), String(AbortSignal.abort(new Error('ordinary')).reason.code));
  try { throw custom; }
  catch (e) {
    out.push(String(e === custom));
    out.push(String(e instanceof TypeError), String(e instanceof Error));
    if (e instanceof DOMException) out.push(e.name, e.message, String(e.code));
  }
  try { atob('%'); }
  catch (e) { if (e instanceof DOMException) out.push(e.name, String(e.code)); }
  return out.join('|');
}
export async function rejected(): Promise<string> {
  const results = await Promise.allSettled([Promise.reject<number>(new DOMException('bad', 'SyntaxError'))]);
  const out: string[] = [];
  for (const result of results) {
    if (result.status === 'rejected') {
      out.push(String(result.reason instanceof SyntaxError));
      if (result.reason instanceof DOMException) out.push(result.reason.message, String(result.reason.code));
    }
  }
  return out.join('|');
}
`);
});

test('AbortSignal.reason preserves undefined, the default error and custom reason identity', async t => {
  await matchesNode(t, `
function optional(signal?: AbortSignal): string {
  try { return String(signal?.reason) + ':' + String(signal?.reason.name); }
  catch (error) { return String(error); }
}
function caughtSame(signal: AbortSignal): boolean {
  try { signal.throwIfAborted(); return false; }
  catch (error) { return error === signal.reason; }
}
export function defaults(): string {
  const controller = new AbortController();
  const signal = controller.signal;
  const before = signal.reason;
  const combined = AbortSignal.any([signal]);
  const out = [typeof signal.reason, String(signal.reason === undefined), String(signal.reason?.message), optional(), optional(signal)];
  out.push(String(signal.reason ?? 'pending'), String(!signal.reason), String(before == null));
  try { out.push(String(signal.reason.name)); } catch (e) { out.push(String(e)); }
  controller.abort();
  const first = signal.reason;
  controller.abort('ignored');
  out.push(first ? 'aborted' : 'running', String(first ?? 'missing'));
  out.push(String(before), String(first === signal.reason), String(signal.reason === combined.reason),
    String(first === AbortSignal.abort().reason), String(first.name), String(signal.reason.message),
    String(caughtSame(combined)), String(signal.reason instanceof Error), optional(signal));
  return out.join('|');
}
export function primitive(): string {
  const signal = AbortSignal.abort(-0);
  const reason = signal.reason;
  const out = [typeof reason, String(signal.reason === 0), String(AbortSignal.abort(null).reason === null),
    String(AbortSignal.abort(false).reason === false), String(AbortSignal.abort('quit').reason === 'quit')];
  if (typeof reason === 'number') out.push(String(1 / reason));
  out.push(String(reason ?? 10), String(signal.reason || 10), String(!signal.reason));
  const error = AbortSignal.abort(new TypeError('invalid'));
  out.push(String(error.reason instanceof TypeError), String(error.reason), String(caughtSame(error)));
  return out.join('|');
}
export function forwarded(): string {
  const source = AbortSignal.abort(new Error('custom'));
  const target = new AbortController();
  target.abort(source.reason);
  try { throw target.signal.reason; }
  catch (error) { return String(error === source.reason) + ':' + String(error); }
}
`);
});

test('AbortController.abort and AbortSignal.abort preserve custom reasons, including through any', async t => {
  await matchesNode(t, `
function report(signal: AbortSignal): string {
  try { signal.throwIfAborted(); return 'running'; }
  catch (error) {
    if (typeof error === 'number') return 'number:' + (1 / error);
    return typeof error + ':' + String(error);
  }
}
export function customReasons(): string {
  const controller = new AbortController();
  const combined = AbortSignal.any([controller.signal, AbortSignal.any([])]);
  let calls = 0;
  const next = (): string => { calls++; return 'cancel-' + calls; };
  controller.abort(next());
  controller.abort(next());
  return [String(calls), report(controller.signal), report(combined),
    report(AbortSignal.any([combined, AbortSignal.abort('ignored')])),
    report(AbortSignal.abort(-0)), report(AbortSignal.abort(null)), report(AbortSignal.abort(false)),
    report(AbortSignal.abort(undefined)), report(AbortSignal.abort(new RangeError('range'))),
    report(AbortSignal.abort(new DOMException('stopped', 'AbortError')))].join('|');
}
export function objectReason(): string {
  const reason = { code: 7 };
  const signal = AbortSignal.abort(reason);
  const combined = AbortSignal.any([signal]);
  reason.code = 8;
  const saved = combined.reason;
  const reads = [String(saved === signal.reason), String(saved === reason), String(combined.reason.code), JSON.stringify(saved)];
  try { combined.throwIfAborted(); return 'running'; }
  catch (error) { return reads.join('|') + ':' + String((error as { code: number }).code); }
}
`);
});

test('AbortSignal.any propagates through nested signals without timers', async t => {
  const { space } = await matchesNode(t, `
export function nested(): string {
  const controller = new AbortController();
  let current = controller.signal;
  for (let i = 0; i < 32; i++) current = AbortSignal.any([current, current]);
  const before = current.aborted;
  controller.abort();
  return String(before) + ':' + current.aborted + ':' + (current === controller.signal);
}
`);
  assert.doesNotMatch(space.read('generated.rs'), /set_background_timeout/u);
});

test('AbortController, AbortSignal.any, AbortSignal.timeout and DOMException match Node', async t => {
  const source = `
function check(signal: AbortSignal | undefined): string {
  try {
    signal?.throwIfAborted();
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    return 'running';
  } catch (error) {
    return '<' + (error as Error).name + ': ' + (error as Error).message + '>';
  }
}

export function controls(): string {
  const controller = new AbortController();
  const signal = controller.signal;
  const out = [check(undefined), check(signal), String(signal.aborted)];
  controller.abort();
  controller.abort();
  out.push(String(signal.aborted), String(controller.signal.aborted), check(signal), check(AbortSignal.abort()));
  try {
    throw new DOMException('plain');
  } catch (error) {
    out.push((error as Error).name + ':' + (error as Error).message);
  }
  return out.join(' ');
}

class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

function combine(signals: AbortSignal[]): AbortSignal { return AbortSignal.any(signals); }
export function composite(): string {
  const a = new AbortController();
  const b = new AbortController();
  const inputs = [a.signal, b.signal, a.signal];
  const both = combine(inputs);
  const nested = AbortSignal.any([AbortSignal.any([b.signal]), both]);
  const empty = AbortSignal.any([]);
  const out = [typeof AbortSignal.any, check(both), check(nested), check(empty),
    String(both === a.signal), String(both === combine(inputs)), String(empty === AbortSignal.any([]))];
  inputs.pop();
  inputs.pop();
  b.abort();
  out.push(check(a.signal), check(both), check(nested), check(empty), check(combine(inputs)));
  return out.join(' ');
}

export async function timeout(): Promise<string> {
  const log = new Log();
  const signal = AbortSignal.timeout(150);
  const early = new AbortController();
  const late = new AbortController();
  const first = AbortSignal.any([signal, early.signal]);
  const second = AbortSignal.any([late.signal, AbortSignal.any([signal])]);
  early.abort();
  log.put(check(signal));
  await new Promise<void>(resolve => setTimeout(() => resolve(), 50));
  log.put(check(signal));
  await new Promise<void>(resolve => setTimeout(() => resolve(), 300));
  late.abort();
  log.put(String(signal.reason.name) + ':' + String(signal.reason === second.reason));
  if (signal.reason instanceof DOMException) log.put(String(signal.reason.code));
  log.put(check(first));
  log.put(check(second));
  log.put(check(AbortSignal.any([early.signal, signal])));
  log.put(check(AbortSignal.any([signal, early.signal])));
  log.put(check(signal));
  // A pending timeout signal does not keep the program running.
  AbortSignal.timeout(100000);
  return log.text;
}

export async function rejection(): Promise<string> {
  try {
    await Promise.reject(new DOMException('gone', 'NotFoundError'));
    return 'no';
  } catch (error) {
    return (error as Error).name + ': ' + (error as Error).message;
  }
}
`;
  await matchesNode(t, source);
});

test('setImmediate runs in the check phase, after microtasks and before later timers, as in Node', async t => {
  // Only orders Node.js fixes: a timer set from the main script races an immediate there.
  const source = `
class Log {
  text = '';
  put(entry: string): void { this.text += entry + ' '; }
}

export async function phases(): Promise<string> {
  const log = new Log();
  setImmediate(() => {
    log.put('i1');
    Promise.resolve().then(() => log.put('i1-micro'));
    setImmediate(() => log.put('i3'));
  });
  const dropped = setImmediate(() => log.put('never'));
  setImmediate(() => log.put('i2'));
  clearImmediate(dropped);
  clearImmediate(undefined);
  Promise.resolve().then(() => log.put('micro'));
  queueMicrotask(() => log.put('queued'));
  log.put('sync ' + typeof dropped);
  await new Promise<void>(resolve => setTimeout(() => {
    setTimeout(() => {
      log.put('t0');
      resolve();
    }, 0);
    setImmediate(() => log.put('from-timer'));
  }, 20));
  await new Promise<void>(resolve => setImmediate(resolve));
  log.put('resolved');
  return log.text;
}
`;
  await matchesNode(t, source);
});

test('setImmediate forms the layer cannot make exact fail at conversion', t => {
  const space = workspace(t);
  space.write('entry.ts', 'export function f(): void { setImmediate((x: number) => {}, "bad"); }\n');
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /TS2345/u);
});
