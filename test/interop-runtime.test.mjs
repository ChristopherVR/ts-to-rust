// Interop mode beyond plain values: the boundary types (any, bigint, enums, tuples,
// dictionaries, unions, optional and rest parameters, overloads, typed arrays), promises on one
// job queue shared with the Rust event loop, callbacks JavaScript keeps, the Node.js built-ins
// interop packages get, and two real packages (jszip, @xmldom/xmldom). Each program's output
// is compared with the same program run by Node.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { matchesNode } from './support/interop.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const installed = name => [name, join(repository, 'node_modules', ...name.split('/'))];

test('boundary types: any, bigint, enums, tuples, dictionaries, unions, rest, optional, overloads', async t => {
  await matchesNode(t, ['types-kit'], ['types-kit'], `
import { show, anything, same, big, mode, describeMode, Mode, pair, swap, counts, keys, either, textOrList, measure, join, optional, overloaded, call, words, sumBytes, ints } from 'types-kit';

export function dynamic(): string {
  const object = anything('object');
  const number = anything('number');
  return show(1.5) + ' ' + show('x') + ' ' + show([1, 2]) + ' ' + show({ a: 1, b: 'two' }) + ' ' + ' '
    + show(object) + ' ' + show(number) + ' ' + String(same(object, object)) + ' ' + String(same(object, anything('object')))
    + ' ' + String(same(number, anything('number')));
}

export function bigints(): string {
  return String(big(5n) === 16n) + ' ' + String(big(12345678901234567890n) === 37037036703703703671n) + ' ' + String(Number(big(0n - 7n)))
    + ' ' + String(big(2n ** 200n)) + ' ' + String(big(-(3n ** 150n)));
}

export function enums(): string {
  const fast = mode(true);
  return fast + ' ' + describeMode(Mode.Slow) + ' ' + String(fast === Mode.Fast);
}

export function tuples(): string {
  const [name, length] = pair('hello');
  const swapped = swap(['x', 2]);
  return name + ' ' + String(length) + ' ' + String(swapped[0]) + swapped[1];
}

export function dictionaries(): string {
  const table = counts(['b', 'a', 'b', '10', '2']);
  table['z'] = 1;
  const names = keys(table);
  return JSON.stringify(table) + ' ' + names.join(',');
}

export function unions(): string {
  const a = either('n');
  const b = either('b');
  const c = either('s');
  const list = textOrList(2);
  const none = textOrList(0);
  return String(a) + ' ' + String(b) + ' ' + String(c) + ' ' + (typeof list === 'string' ? list : list.join('+')) + ' '
    + (typeof none === 'string' ? none : 'list') + ' ' + String(measure('four')) + ' ' + String(measure([1, 2, 3]));
}

export function parameters(): string {
  const parts = ['x', 'y', 'z'];
  return join('-', 'a', 'b', 'c') + ' ' + join('/') + ' ' + join('.', ...parts) + ' ' + optional(1) + ' ' + optional(1, 2)
    + ' ' + optional(1, 2, 'three') + ' ' + overloaded('hey') + ' ' + String(overloaded(21))
    + ' ' + call((a: number, b?: number) => String(a) + ':' + (b === undefined ? 'none' : String(b)));
}

export function typedArrays(): string {
  const bytes = words();
  const numbers = ints(3);
  return String(bytes.length) + ' ' + String(bytes[1]) + ' ' + String(sumBytes(bytes)) + ' ' + String(sumBytes(new Uint8Array([1, 2, 255])))
    + ' ' + Array.from(numbers).join(',');
}
`);
});

// null and undefined kept apart for unknown parameters, numeric enums, symbols, thenables,
// spreads, Date/Map/Set and regular expression literals, discriminated unions.
test('boundary types: null, numeric enums, symbols, thenables, spreads, Date, Map, Set, discriminated unions', async t => {
  await matchesNode(t, ['types-kit'], ['types-kit'], `
import { kind, show, anything, Level, level, describeLevel, makeSymbol, sameSymbol, symbolText, thenable, failingThenable,
  restCall, join, nextDay, invert, unique, sizes, matches, area, shape } from 'types-kit';

export function nulls(): string {
  return kind(null) + ' ' + kind(undefined) + ' ' + show(null) + ' ' + kind(anything('null')) + ' ' + kind(anything('number'));
}

export function numericEnums(): string {
  const high = level(9);
  return String(high) + ' ' + describeLevel(Level.Mid) + ' ' + describeLevel(high) + ' ' + String(high === Level.High);
}

export function symbols(): string {
  const a = makeSymbol('a');
  const mine = Symbol();
  return String(sameSymbol(a, a)) + ' ' + String(sameSymbol(a, makeSymbol('a'))) + ' ' + String(sameSymbol(mine, mine))
    + ' ' + String(sameSymbol(mine, a)) + ' ' + symbolText(a) + ' ' + symbolText(mine);
}

export async function thenables(): Promise<string> {
  const value = await thenable(21);
  let caught = '';
  try {
    await failingThenable('no');
  } catch (error) {
    if (error instanceof Error) caught = error.name + ' ' + error.message;
  }
  return String(value) + ' ' + caught;
}

export function spreads(): string {
  const a = ['x', 'y'];
  const b = ['z'];
  return String(restCall((first: number) => first * 2)) + ' ' + join('-', ...a, 'm', ...b) + ' ' + join('.', ...b, ...a);
}

export function builtins(): string {
  const day = nextDay(new Date(Date.UTC(2024, 1, 28)));
  const map = new Map<string, number>([['one', 1], ['two', 2]]);
  const inverted = invert(map);
  const set = unique(['b', 'a', 'b']);
  return day.toISOString() + ' ' + String(inverted.get(2)) + ' ' + String(inverted.size) + ' ' + Array.from(set).join(',')
    + ' ' + String(sizes(set)) + ' ' + String(matches(/\\d+/g, 'ab12')) + ' ' + String(matches(/^x$/, 'y'));
}

export function shapes(): string {
  const a = shape(3);
  const b = shape(4);
  return String(area(a)) + ' ' + String(area(b)) + ' ' + a.kind + ' ' + String(b.kind === 'square' ? b.side : 0)
    + ' ' + String(area({ kind: 'square', side: 5 }));
}
`);
});

// A callback the package keeps shares the locals it changes with the program (cells); callbacks
// for a rest parameter.
test('kept callbacks that change captured locals, and rest-parameter callbacks', async t => {
  await matchesNode(t, ['counter-kit', 'types-kit'], ['counter-kit', 'types-kit'], `
import { hold, callHeld } from 'counter-kit';
import { restCall } from 'types-kit';

// A callback the package keeps, changing a captured local: the local is shared with it.
export function keptCells(): string {
  let calls = 0;
  let text = '';
  hold(() => {
    calls += 1;
    text += 'x';
    return calls;
  });
  const first = callHeld();
  const second = callHeld();
  calls += 10;
  const third = callHeld();
  return String(first) + ' ' + String(second) + ' ' + String(third) + ' ' + String(calls) + ' ' + text;
}

export function restCallbacks(): string {
  return String(restCall((first: number, second?: number) => first + (second ?? 0)))
    + ' ' + String(restCall(() => 7));
}
`);
});

// Node's own util.inspect and stream code inside QuickJS, TextDecoder in other encodings and
// streaming, process events, and timers set by a synchronous export (the loop starts lazily).
// The last export registers 'beforeExit' and 'exit' listeners: Node runs them when the program
// ends, after the last result is printed; the Rust program, when the run of that export ends.
test('Node built-ins: util.inspect, stream, string_decoder, TextDecoder, process events', async t => {
  await matchesNode(t, ['node-kit'], ['node-kit'], `
import { inspected, formatted, logObjects, decoded, processEvents, later, trace, streamed, proxies, decodedStrings, atExit } from 'node-kit';

export function inspect(): string {
  return inspected();
}
export function format(): string {
  return formatted();
}
export function log(): string {
  logObjects();
  return 'logged';
}
export function decode(): string {
  return decoded();
}
export async function events(): Promise<string> {
  return await processEvents();
}
export function schedule(): string {
  return later();
}
export function traced(): string {
  return trace().join(', ');
}
export async function streams(): Promise<string> {
  return await streamed();
}
export function inspectProxies(): string {
  return proxies();
}
export function stringDecoder(): string {
  return decodedStrings();
}
// Named to be the last export (the harness calls them in name order).
export function zzExitEvents(): string {
  return atExit();
}
`, undefined, { atExit: true });
});

// The order of next ticks, promise jobs of the package and of the program, immediates and
// timers is Node's; promises cross both ways while pending; callbacks the package keeps
// (EventEmitter listeners) and async callbacks run later; Buffer, util and events are shims.
test('promises, timers and callbacks on one event loop, with Node built-in shims', async t => {
  await matchesNode(t, ['async-kit'], ['async-kit'], `
import { delay, resolved, failing, nothing, schedule, sumAsync, settleWith, trace, record, chain, Emitter, encode, bytes, total, inherits, formatted } from 'async-kit';

class Log {
  entries: string[] = [];
  note(entry: string): void {
    this.entries.push(entry);
  }
}

export async function basics(): Promise<string> {
  const a = await delay(10, 'late');
  const b = await resolved(41);
  await nothing();
  let caught = '';
  try {
    await failing('nope');
  } catch (error) {
    if (error instanceof Error) caught = error.name + ': ' + error.message;
  }
  return a + ' ' + String(b + 1) + ' ' + caught + ' ' + trace().join(',');
}

export async function ordering(): Promise<string> {
  const log = new Log();
  const done = schedule((entry: string) => log.note(entry));
  log.note('after call');
  await done;
  return log.entries.join(' | ');
}

export async function interleave(): Promise<string> {
  record('rust start');
  const p = chain();
  Promise.resolve().then(() => record('rust job 1')).then(() => record('rust job 2')).then(() => record('rust job 3'));
  record('rust sync');
  const value = await p;
  record('rust resumed ' + value);
  return trace().join(', ');
}

export async function callbacks(): Promise<string> {
  const total = await sumAsync([1, 2, 3], async (value: number) => {
    await delay(value, 'x');
    record('callback ' + String(value));
    return value * 10;
  });
  const settled = await settleWith(delay(3, 'rust promise'));
  return String(total) + ' ' + settled + ' ' + trace().join(',');
}

export function buffers(): string {
  const data = bytes('héllo');
  return encode('hi there', 'base64') + ' ' + encode('hi', 'hex') + ' ' + String(data.length) + ' ' + String(total(data))
    + ' ' + inherits() + ' ' + formatted();
}

export async function events(): Promise<string> {
  const emitter = new Emitter();
  const log = new Log();
  emitter.on('x', (value: string) => log.note('first ' + value));
  emitter.on('x', (value: string) => log.note('second ' + value));
  const handled = emitter.emitNow('x', 'now');
  const none = emitter.emitNow('y', 'none');
  await emitter.emitLater('x', 'later');
  return String(handled) + ' ' + String(none) + ' ' + String(emitter.count('x')) + ' ' + log.entries.join(',');
}
`);
});

// loadAsync then generateAsync of a .docx (upstream e2e/docx/support/chart.docx): jszip runs
// in QuickJS with its own dependencies (readable-stream, pako, lie, setimmediate); the
// generated zip is byte-identical to Node's.
test('a real package through interop: jszip reads and writes a .docx', async t => {
  const docx = join(repository, 'test', 'fixtures', 'interop', 'chart.docx').replaceAll('\\', '/');
  const dependencies = ['lie', 'immediate', 'pako', 'readable-stream', 'core-util-is', 'inherits', 'isarray',
    'process-nextick-args', 'safe-buffer', 'string_decoder', 'util-deprecate', 'setimmediate', '@types/node', 'undici-types'];
  await matchesNode(t, [installed('jszip'), ...dependencies.map(installed)], ['jszip'], `
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += (byte < 16 ? '0' : '') + byte.toString(16);
  return out;
}

export async function roundTrip(): Promise<string> {
  const input = readFileSync(${JSON.stringify(docx)});
  const zip = await JSZip.loadAsync(input);
  const names: string[] = [];
  zip.forEach((path: string) => {
    names.push(path);
  });
  const xml = await zip.file('word/document.xml')!.async('string');
  const output = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return names.join(',') + ' ' + String(xml.length) + ' ' + String(output.length) + ' ' + hex(output);
}
`);
});

test('a real package through interop: @xmldom/xmldom round-trips OOXML parts', async t => {
  const source = readFileSync(join(repository, 'test', 'fixtures', 'xmldom-parts', 'entry.ts'), 'utf8');
  await matchesNode(t, [installed('@xmldom/xmldom')], ['@xmldom/xmldom'], source);
});
