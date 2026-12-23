// Interop mode beyond plain values: the boundary types (any, bigint, enums, tuples,
// dictionaries, unions, optional and rest parameters, overloads, typed arrays), promises on one
// job queue shared with the Rust event loop, callbacks JavaScript keeps, the Node.js built-ins
// interop packages get, and two real packages (jszip, @xmldom/xmldom). Each program's output
// is compared with the same program run by Node.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { matchesNode, runRust, success, workspace } from './support/interop.mjs';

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

test('optional record fields preserve own undefined across interop in both directions', async t => {
  const kit = {
    'package.json': JSON.stringify({ name: 'options-kit', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export interface Options { count?: number | undefined }
      export function make(i: number): Options;
      export function show(value: Options): string;
    `,
    'index.js': `
      exports.make = i => i === 0 ? {} : { count: i === 1 ? undefined : i };
      exports.show = value => Object.keys(value).join() + ':' + String(value.count);
    `,
  };
  await matchesNode(t, [{ 'options-kit': kit }], ['options-kit'], `
import { make, show, type Options } from 'options-kit';
function showLocal(value: Options): string {
  const base: Options = { count: 10 };
  return [String(Object.hasOwn(value, 'count')), show(value), show({ ...base, ...value })].join('/');
}
export function options(): string {
  return [showLocal(make(0)), showLocal(make(1)), showLocal(make(2)), show({}), show({ count: undefined })].join('|');
}
`);
});

test('data reasons retain identity and mutations across package calls, callbacks and promise jobs', async t => {
  const kit = {
    'package.json': JSON.stringify({ name: 'data-errors', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export function fail(): number;
      export function change(): number;
      export function cycle(): number;
      export function inspectCycle(): string;
      export function invoke(callback: (n: number) => number): string;
      export function rejected(): Promise<number>;
      export function observe(job: Promise<number>): Promise<string>;
    `,
    'index.js': `
      const item = { count: 1 };
      const reason = { message: 42, name: false, item, alias: item, list: [, 'two'] };
      reason.list.label = 'before';
      reason.list['01'] = item;
      exports.fail = () => { throw reason; };
      exports.change = () => ++reason.item.count;
      const graph = { rows: Array.from({ length: 512 }, (_, i) => ({ i })) };
      exports.cycle = () => { graph.self = graph; throw graph; };
      exports.inspectCycle = () => {
        const result = [graph === graph.self, graph.rows[511].i, graph.self.rows[0].i].join('/');
        delete graph.self;
        return result;
      };
      exports.invoke = callback => {
        try { callback(7); } catch (e) {
          e[0].code++;
          return [Array.isArray(e), e instanceof Error, JSON.stringify(e)].join(':');
        }
        return 'ok';
      };
      exports.rejected = () => Promise.reject(reason);
      exports.observe = job => job.catch(e => {
        const same = e === reason;
        const result = [same, e.item === e.alias, 0 in e.list, e.list.label, e.list['01'] === e.item,
          Object.keys(e.list), JSON.stringify(e)].join('/');
        delete e.list.label;
        e.list.extra = 'after';
        e.item.count = 21;
        return result;
      });
    `,
  };
  await matchesNode(t, [{ 'data-errors': kit }], ['data-errors'], `
import { fail, change, invoke, rejected, observe, cycle, inspectCycle } from 'data-errors';

export function graphData(): string {
  try { cycle(); } catch (e: any) {
    e.self.rows[511].i = 99;
    e.rows[0].i = 42;
    const result = inspectCycle();
    return result + '/' + typeof e.self;
  }
  return 'ok';
}

export function syncData(): string {
  try { fail(); } catch (e: any) {
    e.item.count = 5;
    const changed = change();
    try { fail(); } catch (again: any) {
      return [String(e === again), String(e instanceof Error), typeof e.message, String(e.name),
        String(changed), String(e.alias.count), JSON.stringify(again.list)].join('/');
    }
  }
  return 'ok';
}

export function callbackData(): string {
  const payload = [{ code: 7 }, 3];
  const result = invoke(n => { throw payload; });
  return result + '/' + JSON.stringify(payload);
}

export async function asyncData(): Promise<string> {
  try { await rejected(); } catch (e: any) {
    e.item.count = 9;
    const before = e.list.label;
    e.list.label = 'changed';
    const result = await observe(Promise.reject<number>(e));
    return String(before) + '/' + result + '/' + String(e.alias.count) + '/' + typeof e.list.label + '/' + String(e.list.extra);
  }
  return 'ok';
}
`);
});

// A value the package threw that is not plain data (an Error with own properties, an object with a
// custom prototype, accessors or symbol keys) stays in JavaScript: the program's reads, writes,
// key lists and JSON of it run there, getters included.
test('fields of thrown package objects with prototypes, accessors and symbol keys are read in JavaScript', async t => {
  const kit = {
    'package.json': JSON.stringify({ name: 'odd-errors', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `export function coded(): number;\nexport function accessor(): number;\nexport function keyed(): number;\n`,
    'index.js': `
      let reads = 0;
      exports.coded = () => { const e = new Error('boom'); e.code = 'E_ONE'; e.count = 3; throw e; };
      const proto = { get code() { reads++; return 'P' + reads; }, kind: 'proto' };
      exports.accessor = () => { const o = Object.create(proto); o.own = 1; throw o; };
      exports.keyed = () => { throw { [Symbol('s')]: 1, plain: 'yes' }; };
    `,
  };
  await matchesNode(t, [{ 'odd-errors': kit }], ['odd-errors'], `
import { coded, accessor, keyed } from 'odd-errors';
export function main(): string {
  let out = '';
  try { coded(); } catch (e: any) { out += String(e.message) + '/' + String(e.code) + '/' + String(e.count) + '/' + typeof e.code; }
  try { accessor(); } catch (e: any) { out += '|' + String(e.code) + '/' + String(e.code) + '/' + String(e.kind) + '/' + String(e.own); }
  try { keyed(); } catch (e: any) { out += '|' + String(e.plain) + Object.keys(e).join() + JSON.stringify(e); }
  try { coded(); } catch (e: any) { e.code = 'E_TWO'; out += '|' + String(e.code) + Object.keys(e).join() + JSON.stringify(e); }
  try { accessor(); } catch (e: any) { out += '|' + JSON.stringify(e) + String(e.code) + Object.keys(e).join(); }
  try { accessor(); } catch (e: any) {
    out += '|' + ('code' in e) + Object.hasOwn(e, 'code') + Object.hasOwn(e, 'own') + delete e.own + ('own' in e) + Object.values(e).length;
  }
  return out;
}
`);
});

test('primitive throws and promise rejections cross the JavaScript boundary in both directions', async t => {
  const kit = {
    'package.json': JSON.stringify({ name: 'reasons', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export function fail(index: number): number;
      export function check(s: symbol): string;
      export function fromPackage(index: number): symbol;
      export function reject(index: number): Promise<number>;
      export function invoke(callback: (n: number) => number): string;
      export function observe(job: Promise<number>): Promise<string>;
    `,
    'index.js': `
      const reasons = ['42', 42, false, null, undefined, -0, 1e21, '\\ud800', -123456789012345678901234567890n, Symbol('tag'), Symbol.for('key'), Symbol.iterator];
      function describe(e) {
        const detail = typeof e === 'string' ? e.charCodeAt(0) : typeof e === 'number' ? 1 / e : String(e);
        return typeof e + ':' + String(e) + ':' + detail + ':' + (e instanceof Error);
      }
      exports.fail = index => { throw reasons[index]; };
      exports.check = s => [String(s), Symbol.keyFor(s), s === Symbol.iterator, s === Symbol.for('key'), s === reasons[9]].join('/');
      exports.fromPackage = index => reasons[index];
      exports.reject = index => Promise.reject(reasons[index]);
      exports.invoke = callback => {
        try { callback(42); return 'ok'; } catch (e) { return describe(e); }
      };
      exports.observe = job => job.then(() => 'ok', describe);
    `,
  };
  await matchesNode(t, [{ reasons: kit }], ['reasons'], `
import { fail, reject, invoke, observe, check, fromPackage } from 'reasons';

export function identities(): string {
  const local = Symbol('tag');
  const remote = fromPackage(9);
  return [check(local), check(Symbol.for('key')), check(Symbol.iterator), check(remote),
    String(remote === local), String(remote === fromPackage(9)), String(remote.description),
    String(Symbol.keyFor(fromPackage(10))), String(fromPackage(11) === Symbol.iterator)].join('|');
}

export function syncReasons(): string {
  let trace = '';
  for (let i = 0; i < 12; i++) {
    try { fail(i); } catch (e) {
      trace += typeof e + ':' + String(e) + ':' + (e instanceof Error) + ';';
      if (typeof e === 'number') trace += String(1 / e);
      if (typeof e === 'symbol') trace += String(e.description) + (e === Symbol.for('key')) + (e === Symbol.iterator);
      if (typeof e === 'bigint') trace += String(e - 1n);
      if (typeof e === 'string') trace += String(e.charCodeAt(0));
    }
  }
  return trace + invoke((n: number) => { if (n > 0) throw n; return 0; })
    + invoke((n: number) => { if (n > 0) throw Symbol('out'); return 0; })
    + invoke((n: number) => { if (n > 0) throw 123456789012345678901234567890n; return 0; })
    + invoke((n: number) => { if (n > 0) throw undefined; return 0; })
    + invoke((n: number) => { if (n > 0) throw '42'; return 0; });
}

export async function asyncReasons(): Promise<string> {
  let trace = '';
  for (let i = 0; i < 12; i++) {
    try { await reject(i); } catch (e) {
      trace += typeof e + ':' + String(e) + ':' + (e instanceof Error) + ';';
      trace += await observe(Promise.reject<number>(e));
    }
  }
  return trace;
}
`);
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

// Work a synchronous export starts, in the package and in the program, runs before the call
// returns, also when a callback of the package or a function value the host holds starts it.
test('synchronous exports start work with an interop package', async t => {
  const source = `
import { delay, failing, schedule, settleWith, sumAsync } from 'async-kit';

async function wait(name: string): Promise<string> { const text = await delay(2, name); return text + '!'; }
export function start(): string {
  delay(1, 'kit').then(text => { console.log('then', text); queueMicrotask(() => console.log('job after', text)); });
  void wait('program').then(text => console.log(text));
  failing('nope').catch((error: Error) => console.log('caught', error.message));
  console.log('body');
  return 'sync';
}
export function callbacks(): number {
  sumAsync([1, 2], async (value: number) => { await delay(value, 'x'); console.log('callback', value); return value * 10; })
    .then(total => console.log('total', total));
  return 2;
}
export function order(): void {
  void settleWith(Promise.resolve('settled')).then(text => console.log(text));
  void schedule(entry => console.log('entry', entry));
}
export function recorder(): (name: string) => void {
  return name => { void Promise.resolve(name).then(text => console.log('job', text)); setTimeout(() => console.log('timer', name), 1); };
}
`;
  const space = workspace(t, ['async-kit']);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent' });
  space.write('show.cjs', `const app = require('./bundle.cjs');
    let record;
    const steps = [() => app.start(), () => app.callbacks(), () => app.order(), () => { record = app.recorder(); record('a'); }, () => record('b')];
    let line;
    // Each call comes from a macrotask of its own, once the work of the one before is done.
    process.on('beforeExit', () => {
      if (line) console.log(line);
      const step = steps.shift();
      line = undefined;
      if (step) setImmediate(() => { const result = step(); if (result !== undefined) line = 'result: ' + result; });
    });`);
  const node = success(spawnSync(process.execPath, ['show.cjs'], { cwd: space.root, encoding: 'utf8' }));
  success(space.compile(['async-kit']));
  const rust = success(runRust(space.read('generated.rs'), [], `
    println!("result: {}", generated::start().show());
    println!("result: {}", generated::callbacks().show());
    let _ = generated::order();
    let recorder = generated::recorder();
    for name in ["a", "b"] { recorder(name.encode_utf16().collect()); }`));
  assert.equal(rust.replace(/\r\n/gu, '\n'), node);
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

// A package's interval counts its next run from when the run started, as Node.js does (a run
// that takes most of the period does not push the next one back), and an out-of-range delay
// is 1 millisecond.
test('package intervals count from the start of a run', async t => {
  const kit = {
    'package.json': JSON.stringify({ name: 'tick-kit', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `export function ticks(): Promise<string>;\nexport function odd(): Promise<string>;\n`,
    'index.js': `
      exports.ticks = () => new Promise(resolve => {
        const seen = [];
        let runs = 0;
        const interval = setInterval(() => {
          seen.push('tick');
          const until = Date.now() + 320;
          while (Date.now() < until) {}
          if (++runs === 2) interval.refresh();
          if (runs === 4) { clearInterval(interval); resolve(seen.join()); }
        }, 400);
        // Between the second and third run (at 800 and 1200) when runs are counted from their
        // start; before the second one if they were counted from their end (at 1120).
        setTimeout(() => seen.push('timeout'), 1000);
      });
      exports.odd = () => new Promise(resolve => {
        const seen = [];
        setTimeout(() => seen.push('long'), 2 ** 32);
        setTimeout(() => seen.push('negative'), -5);
        setTimeout(() => resolve(seen.join()), 20);
      });
    `,
  };
  await matchesNode(t, [{ 'tick-kit': kit }], ['tick-kit'], `
import { ticks, odd } from 'tick-kit';
export async function main(): Promise<string> {
  return (await ticks()) + ';' + (await odd());
}
`);
});
