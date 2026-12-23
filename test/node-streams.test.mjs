// node:stream's Readable, Writable, Duplex, Transform and PassThrough the program builds
// (src/node-streams.mjs, src/node-streams-runtime.ts): the events, callbacks, ticks and errors
// of the compiled streams must be Node.js's. Besides the hand-written programs, random scenarios
// (fixed seeds) drive streams in byte and object mode through writes, reads, pushes, corks,
// pauses, destroys, pipes and pipelines, with hooks completing synchronously, in a tick, in a
// microtask or in an immediate, and log every event.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { dependencies, matchesNode, runRust, success, workspace } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

// streamScenarios(seed, count): a program of `count` random scenarios (exports `s0`, `s1`, ...).
function streamScenarios(start, count) {
  let seed = start;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const head = `import { Readable, Writable, Duplex, Transform, PassThrough, pipeline, finished } from 'node:stream';
import { pipeline as pipelineP, finished as finishedP } from 'node:stream/promises';
class Counter { n = 0; }
const turn = (): Promise<void> => new Promise<void>(resolve => setImmediate(() => resolve()));
async function settle(turns: number): Promise<void> { for (let i = 0; i < turns; i++) await turn(); }
function show(e: Error): string {
  return e.name + ':' + e.message + ':' + String((e as { code?: unknown }).code);
}
function showN(e: Error | null): string { return e === null ? 'null' : show(e); }
function showU(e: Error | undefined): string { return e === undefined ? 'undef' : show(e); }
`;
// The completion of a callback by mode: 0 sync, 1 tick, 2 timeout, 3 sync error, 4 tick error, 5 microtask
function complete(mode, cb, data, label) {
  const ok = data === undefined ? `${cb}()` : `${cb}(null, ${data})`;
  const err = `${cb}(new Error('${label}'))`;
  return [ok, `process.nextTick(() => ${ok})`, `setImmediate(() => ${ok})`, err, `process.nextTick(() => ${err})`, `queueMicrotask(() => ${ok})`][mode];
}
const modeList = (errors) => `[${Array.from({ length: int(1, 4) }, () => pick(errors && rnd() < 0.3 ? [0, 1, 2, 3, 4, 5] : [0, 0, 1, 2, 5])).join(', ')}]`;
function modeSwitch(modesVar, counter, cb, data, label) {
  return `const m = ${modesVar}[${counter}.n % ${modesVar}.length]!; ${counter}.n++;
      if (m === 0) ${complete(0, cb, data, label)};
      else if (m === 1) ${complete(1, cb, data, label)};
      else if (m === 2) ${complete(2, cb, data, label)};
      else if (m === 3) ${complete(3, cb, data, label)};
      else if (m === 4) ${complete(4, cb, data, label)};
      else ${complete(5, cb, data, label)};`;
}
const events = (v, kind, obj) => {
  const ev = ['error', 'close'];
  if (kind !== 'W') ev.push('end', 'pause', 'resume');
  if (kind !== 'R') ev.push('finish', 'drain', 'prefinish');
  return ev.map(e => e === 'error' ? `${v}.on('error', (e: Error) => log.push('${v} error ' + show(e)));`
    : `${v}.on('${e}', () => log.push('${v} ${e}'));`).join('\n  ');
};
const state = (v, kind) => {
  const parts = [`${v}.destroyed`];
  if (kind !== 'W') parts.push(`${v}.readableEnded`, `${v}.readableLength`, `${v}.readableFlowing`);
  if (kind !== 'R') parts.push(`${v}.writableEnded`, `${v}.writableFinished`, `${v}.writableLength`, `${v}.writableNeedDrain`);
  return `log.push('${v} state ' + [${parts.map(p => `String(${p})`).join(', ')}].join('/'));`;
};
function scenario(i) {
  const kind = pick(['R', 'W', 'T', 'D', 'P']);
  const obj = rnd() < 0.4;
  const T = obj ? 'number' : 'Buffer';
  const hwm = pick([undefined, 0, 1, 2, 4, 16]);
  const opts = [];
  if (obj) opts.push('objectMode: true');
  if (hwm !== undefined) opts.push(`highWaterMark: ${hwm}`);
  if (rnd() < 0.15) opts.push('emitClose: false');
  if (rnd() < 0.15) opts.push('autoDestroy: false');
  if ((kind === 'D' || kind === 'T') && rnd() < 0.3) opts.push('allowHalfOpen: false');
  const errors = rnd() < 0.4;
  const lines = [];
  const pre = [];
  const chunk = n => obj ? String(n) : `'${'abcdefgh'.slice(0, 1 + (n % 7))}'`;
  const len = c => obj ? `String(${c})` : `${c}.length`;
  if (kind === 'R' || kind === 'D') {
    pre.push(`const rm = ${modeList(false)}; const rc = new Counter(); const total = ${int(0, 6)};`);
    const go = `if (n < total) this.push(${obj ? 'n' : "Buffer.from('r' + String(n))"}); else this.push(null);`;
    opts.push(`read(size) {
      log.push('read ' + rc.n);
      const n = rc.n;
      const m = rm[n % rm.length]!; rc.n++;
      if (m === 0) { ${go} } else if (m === 1) process.nextTick(() => { ${go} }); else if (m === 2) setImmediate(() => { ${go} }); else queueMicrotask(() => { ${go} });
    }`);
  }
  if (kind === 'W' || kind === 'D') {
    pre.push(`const wm = ${modeList(errors)}; const wc = new Counter();`);
    opts.push(`write(chunk, encoding, callback) {
      log.push('write ' + ${len('chunk')});
      ${modeSwitch('wm', 'wc', 'callback', undefined, 'werr')}
    }`);
  }
  if (kind === 'T') {
    pre.push(`const tm = ${modeList(errors)}; const tc = new Counter();`);
    opts.push(`transform(chunk, encoding, callback) {
      log.push('transform ' + ${len('chunk')});
      ${modeSwitch('tm', 'tc', 'callback', obj ? 'chunk * 10' : 'chunk', 'terr')}
    }`);
    if (rnd() < 0.5) {
      pre.push(`const fm = ${modeList(errors)}; const fc = new Counter();`);
      opts.push(`flush(callback) {
      log.push('flush');
      ${modeSwitch('fm', 'fc', 'callback', obj ? '99' : "Buffer.from('fl')", 'ferr')}
    }`);
    }
  }
  if (kind !== 'R' && rnd() < 0.4) {
    pre.push(`const nm = ${modeList(errors)}; const nc = new Counter();`);
    opts.push(`final(callback) {
      log.push('final');
      ${modeSwitch('nm', 'nc', 'callback', undefined, 'nerr')}
    }`);
  }
  if (rnd() < 0.25) {
    opts.push(`destroy(error, callback) {
      log.push('destroy ' + showN(error));
      ${pick(['callback(error)', 'process.nextTick(() => callback(error))', 'callback(null)'])};
    }`);
  }
  const cls = { R: `Readable<${T}>`, W: `Writable<${T}>`, D: `Duplex<${T}, ${T}>`, T: `Transform<${T}, ${T}>`, P: `PassThrough<${T}>` }[kind];
  const k = kind === 'P' ? 'T' : kind;
  lines.push(`const s = new ${cls}({ ${opts.join(',\n    ')} });`);
  lines.push(events('s', k === 'T' ? 'D' : k, obj));
  const readable = k !== 'W', writable = k !== 'R';
  let consumed = false;
  const nOps = int(2, 9);
  let n = 0;
  for (let j = 0; j < nOps; j++) {
    const ops = [];
    if (writable) {
      ops.push(() => `log.push('w ' + String(s.write(${chunk(n++)})));`);
      ops.push(() => `log.push('w ' + String(s.write(${chunk(n++)}, (e) => log.push('wcb ' + showN(e)))));`);
      ops.push(() => `s.end(${rnd() < 0.5 ? chunk(n++) + ', ' : ''}() => log.push('endcb'));`);
      ops.push(() => `s.end();`);
      ops.push(() => `s.cork();`);
      ops.push(() => `s.uncork();`);
    }
    if (readable) {
      if (!consumed) ops.push(() => { consumed = true; return `s.on('data', (c: ${T}) => log.push('data ' + ${len('c')}));`; });
      ops.push(() => `{ const c = s.read(); log.push('read() ' + (c === null ? 'null' : ${len('c')})); }`);
      ops.push(() => `s.pause();`);
      ops.push(() => `s.resume();`);
      if (!obj) ops.push(() => `{ const c = s.read(2); log.push('read(2) ' + (c === null ? 'null' : ${len('c')})); }`);
      if (k === 'R' || k === 'D') ops.push(() => `log.push('push ' + String(s.push(${obj ? n++ : `Buffer.from('p${n++}')`})));`);
      ops.push(() => `s.on('readable', () => log.push('readable ' + String(s.readableLength)));`);
    }
    ops.push(() => `s.destroy(${rnd() < 0.5 ? "new Error('d')" : ''});`);
    ops.push(() => `await settle(${pick([0, 1, 3])});`);
    ops.push(() => `await Promise.resolve();`);
    ops.push(() => state('s', k === 'T' ? 'D' : k));
    if (rnd() < 0.08) ops.push(() => `finished(s, (e) => log.push('fin ' + showU(e)));`);
    lines.push(pick(ops)());
  }
  lines.push('await settle(30);');
  lines.push(state('s', k === 'T' ? 'D' : k));
  return `export async function s${i}(): Promise<string> {
  const log: string[] = [];
  ${pre.join('\n  ')}
  ${lines.join('\n  ')}
  return log.join(',');
}
`;
}
  let out = head;
  for (let i = 0; i < count; i++) out += scenario(i);
  return out;
}

// pipeScenarios(seed, count): a program of `count` random scenarios (exports `p0`, `p1`, ...).
function pipeScenarios(start, count) {
  let seed = start;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const head = `import { Readable, Writable, Duplex, Transform, PassThrough, pipeline, finished } from 'node:stream';
import { pipeline as pipelineP, finished as finishedP } from 'node:stream/promises';
class Counter { n = 0; }
const turn = (): Promise<void> => new Promise<void>(resolve => setImmediate(() => resolve()));
async function settle(turns: number): Promise<void> { for (let i = 0; i < turns; i++) await turn(); }
function show(e: Error): string {
  return e.name + ':' + e.message + ':' + String((e as { code?: unknown }).code);
}
function showN(e: Error | null): string { return e === null ? 'null' : show(e); }
function showU(e: Error | undefined): string { return e === undefined ? 'undef' : show(e); }
`;
function complete(mode, cb, data, label) {
  const ok = data === undefined ? `${cb}()` : `${cb}(null, ${data})`;
  const err = `${cb}(new Error('${label}'))`;
  return [ok, `process.nextTick(() => ${ok})`, `setImmediate(() => ${ok})`, err, `process.nextTick(() => ${err})`, `queueMicrotask(() => ${ok})`][mode];
}
const modeList = errors => `[${Array.from({ length: int(1, 4) }, () => pick(errors && rnd() < 0.25 ? [0, 1, 2, 3, 4, 5] : [0, 0, 1, 2, 5])).join(', ')}]`;
function modeSwitch(m, c, cb, data, label) {
  return `const m = ${m}[${c}.n % ${m}.length]!; ${c}.n++;
      if (m === 0) ${complete(0, cb, data, label)};
      else if (m === 1) ${complete(1, cb, data, label)};
      else if (m === 2) ${complete(2, cb, data, label)};
      else if (m === 3) ${complete(3, cb, data, label)};
      else if (m === 4) ${complete(4, cb, data, label)};
      else ${complete(5, cb, data, label)};`;
}
function scenario(i) {
  const obj = rnd() < 0.5;
  const T = obj ? 'number' : 'Buffer';
  const len = c => obj ? `String(${c})` : `${c}.length`;
  const common = () => {
    const o = [];
    if (obj) o.push('objectMode: true');
    const h = pick([undefined, 1, 2, 4]);
    if (h !== undefined) o.push(`highWaterMark: ${h}`);
    if (rnd() < 0.1) o.push('autoDestroy: false');
    return o;
  };
  const errors = rnd() < 0.35;
  const pre = [], lines = [], names = [];
  const listen = (v, k) => {
    const ev = ['error', 'close'];
    if (k !== 'W') ev.push('end');
    if (k !== 'R') ev.push('finish');
    if (rnd() < 0.3 && k !== 'W') ev.push('pause', 'resume');
    if (rnd() < 0.3 && k !== 'R') ev.push('drain');
    return ev.map(e => e === 'error' ? `${v}.on('error', (e: Error) => log.push('${v} error ' + show(e)));` : `${v}.on('${e}', () => log.push('${v} ${e}'));`).join('\n  ');
  };
  // source
  const total = int(0, 8);
  pre.push(`const rm = ${modeList(false)}; const rc = new Counter();`);
  const go = `if (n < ${total}) this.push(${obj ? 'n' : "Buffer.from('r' + String(n))"}); else this.push(null);`;
  const failAt = errors && rnd() < 0.4 ? int(0, total) : -1;
  const goE = failAt >= 0 ? `if (n === ${failAt}) this.destroy(new Error('src')); else { ${go} }` : go;
  lines.push(`const a = new Readable<${T}>({ ${[...common(), `read(size) {
      const n = rc.n;
      const m = rm[n % rm.length]!; rc.n++;
      if (m === 0) { ${goE} } else if (m === 1) process.nextTick(() => { ${goE} }); else if (m === 2) setImmediate(() => { ${goE} }); else queueMicrotask(() => { ${goE} });
    }`].join(', ')} });`);
  lines.push(listen('a', 'R'));
  names.push('a');
  const middles = int(0, 2);
  for (let j = 0; j < middles; j++) {
    const v = 'm' + j;
    if (rnd() < 0.4) lines.push(`const ${v} = new PassThrough<${T}>({ ${common().join(', ')} });`);
    else {
      pre.push(`const ${v}m = ${modeList(errors)}; const ${v}c = new Counter();`);
      lines.push(`const ${v} = new Transform<${T}, ${T}>({ ${[...common(), `transform(chunk, encoding, callback) {
      log.push('${v} t ' + ${len('chunk')});
      ${modeSwitch(v + 'm', v + 'c', 'callback', obj ? 'chunk + 1' : 'chunk', v + 'err')}
    }`].join(', ')} });`);
    }
    lines.push(listen(v, 'T'));
    names.push(v);
  }
  pre.push(`const wm = ${modeList(errors)}; const wc = new Counter();`);
  lines.push(`const z = new Writable<${T}>({ ${[...common(), `write(chunk, encoding, callback) {
      log.push('z w ' + ${len('chunk')});
      ${modeSwitch('wm', 'wc', 'callback', undefined, 'zerr')}
    }`].join(', ')} });`);
  lines.push(listen('z', 'W'));
  names.push('z');
  const how = pick(['pipe', 'pipeline', 'promise']);
  if (how === 'pipe') {
    lines.push(names.slice(0, -1).map((v, k) => `${v}.pipe(${names[k + 1]});`).join(' '));
  } else if (how === 'pipeline') {
    lines.push(`pipeline(${names.join(', ')}, (e) => log.push('pipeline ' + showU(e)));`);
  } else {
    lines.push(`const done = pipelineP(${names.join(', ')}).then(() => log.push('resolved'), (e: unknown) => log.push('rejected ' + (e instanceof Error ? show(e) : 'other')));`);
  }
  const nOps = int(0, 3);
  for (let j = 0; j < nOps; j++) {
    const v = pick(names);
    lines.push(pick([
      `await settle(${int(0, 3)});`,
      `${v}.destroy(${rnd() < 0.5 ? `new Error('x${j}')` : ''});`,
      `a.pause();`, `a.resume();`,
      `a.unpipe();`,
      `log.push('${v} destroyed ' + String(${v}.destroyed));`,
      `finished(${v}, (e) => log.push('fin ${v} ' + showU(e)));`,
    ]));
  }
  lines.push('await settle(40);');
  if (how === 'promise') lines.push('void done;');
  lines.push(`log.push([${names.map(v => `String(${v}.destroyed)`).join(', ')}].join('/'));`);
  return `export async function p${i}(): Promise<string> {
  const log: string[] = [];
  ${pre.join('\n  ')}
  ${lines.join('\n  ')}
  return log.join(',');
}
`;
}
  let out = head;
  for (let i = 0; i < count; i++) out += scenario(i);
  return out;
}

test('streams built from options, their events and pipeline as in Node.js', async t => {
  await matchesNode(t, `import { Readable, Writable, Transform, PassThrough, Duplex, pipeline } from 'node:stream';
import { pipeline as pipelinePromise, finished } from 'node:stream/promises';

const turn = (): Promise<void> => new Promise<void>(resolve => setImmediate(() => resolve()));
async function settle(): Promise<void> { for (let i = 0; i < 20; i++) await turn(); }

class Upper extends Transform {
  _transform(chunk: Buffer, encoding: string, callback: (error?: Error | null, data?: string | Buffer) => void): void {
    callback(null, chunk.toString().toUpperCase());
  }
}

export async function objects(): Promise<string> {
  const log: string[] = [];
  let n = 0;
  const source = new Readable<number>({
    objectMode: true,
    read() {
      n++;
      if (n <= 3) this.push(n);
      else this.push(null);
    },
  });
  const double = new Transform<number, string>({
    objectMode: true,
    transform(chunk, encoding, callback) {
      callback(null, \`v\${chunk * 2}\`);
    },
  });
  const sink = new Writable<string>({
    objectMode: true,
    write(chunk, encoding, callback) {
      log.push(chunk);
      callback();
    },
  });
  sink.on('finish', () => log.push('finish'));
  sink.on('close', () => log.push('close'));
  source.on('end', () => log.push('end'));
  await pipelinePromise(source, double, sink);
  log.push('done');
  await settle();
  return log.join(',');
}

export async function bytes(): Promise<string> {
  const log: string[] = [];
  const pass = new PassThrough();
  const upper = new Upper();
  const parts: string[] = [];
  upper.on('data', (chunk: Buffer) => parts.push(chunk.toString()));
  pipeline(pass, upper, (error: Error | undefined) => { log.push(\`cb \${error === undefined}\`); });
  log.push(String(pass.write('hello ')));
  pass.end('world');
  await settle();
  log.push(parts.join('|'));
  return log.join(',');
}

export async function events(): Promise<string> {
  const log: string[] = [];
  const w = new Writable({
    highWaterMark: 4,
    write(chunk, encoding, callback) {
      log.push(\`w:\${chunk.toString()}:\${encoding}\`);
      setImmediate(() => callback());
    },
    final(callback) {
      log.push('final');
      callback();
    },
  });
  w.on('drain', () => log.push('drain'));
  w.on('finish', () => log.push('finish'));
  w.on('prefinish', () => log.push('prefinish'));
  w.on('close', () => log.push('close'));
  log.push(String(w.write('ab')));
  log.push(String(w.write('cdef', () => log.push('cb2'))));
  w.cork();
  w.write('x');
  w.write('y');
  process.nextTick(() => w.uncork());
  w.end(() => log.push('endcb'));
  await settle();
  await settle();
  return log.join(',');
}

export async function errors(): Promise<string> {
  const log: string[] = [];
  const r = new Readable({
    read() {
      this.destroy(new Error('boom'));
    },
  });
  r.on('error', (e: Error) => log.push(\`error \${e.message}\`));
  r.on('close', () => log.push('close'));
  r.resume();
  await settle();
  const d = new Duplex<string, string>({
    objectMode: true,
    read() {},
    write(chunk, encoding, callback) {
      this.push(chunk + '!');
      callback();
    },
    final(callback) {
      this.push(null);
      callback();
    },
  });
  d.on('data', (c: string) => log.push(c));
  d.on('end', () => log.push('dend'));
  d.write('a');
  d.end('b');
  await finished(d);
  log.push('finished');
  return log.join(',');
}
`);
});

test('subclasses of the stream classes as in Node.js', async t => {
  await matchesNode(t, `import { Readable, Writable, Transform, Duplex, PassThrough, pipeline } from 'node:stream';
import type { TransformCallback } from 'node:stream';

const turn = (): Promise<void> => new Promise<void>(resolve => setImmediate(() => resolve()));
async function settle(turns: number): Promise<void> { for (let i = 0; i < turns; i++) await turn(); }

class Counter extends Readable<number> {
  n = 0;
  limit: number;
  log: string[];
  constructor(limit: number, log: string[]) {
    super({ objectMode: true, highWaterMark: 2 });
    this.limit = limit;
    this.log = log;
  }
  _read(size: number): void {
    this.log.push('read ' + String(size));
    this.n++;
    if (this.n > this.limit) this.push(null);
    else this.push(this.n);
  }
}

class Collect extends Writable<string> {
  items: string[] = [];
  log: string[];
  constructor(log: string[]) {
    super({ objectMode: true });
    this.log = log;
  }
  _write(chunk: string, encoding: string, callback: (error?: Error | null) => void): void {
    this.items.push(chunk);
    if (chunk === 'bad') callback(new Error('bad chunk'));
    else process.nextTick(() => callback());
  }
  _final(callback: (error?: Error | null) => void): void {
    this.log.push('final ' + this.items.join('+'));
    callback();
  }
  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.log.push('destroy ' + (error === null ? 'null' : error.message));
    callback(error);
  }
}

class Format extends Transform<number, string> {
  prefix: string;
  constructor(prefix: string) {
    super({ readableObjectMode: true, writableObjectMode: true });
    this.prefix = prefix;
  }
  _transform(chunk: number, encoding: string, callback: TransformCallback<string>): void {
    callback(null, this.prefix + String(chunk));
  }
  _flush(callback: TransformCallback<string>): void {
    callback(null, 'end');
  }
}

class Lines extends Transform {
  rest = '';
  _transform(chunk: Buffer, encoding: string, callback: TransformCallback): void {
    const text = this.rest + chunk.toString();
    const parts = text.split('\\n');
    this.rest = parts.pop() ?? '';
    for (const part of parts) this.push(part.toUpperCase() + ';');
    callback();
  }
  _flush(callback: TransformCallback): void {
    callback(null, this.rest);
  }
}

class Slow extends Writable {
  log: string[] = [];
  constructor() {
    super({ highWaterMark: 3 });
  }
  _construct(callback: (error?: Error | null) => void): void {
    setImmediate(() => callback());
  }
  _write(chunk: Buffer, encoding: string, callback: (error?: Error | null) => void): void {
    this.log.push('slow ' + chunk.toString());
    setImmediate(() => callback());
  }
}

export async function objects(): Promise<string> {
  const log: string[] = [];
  const out = new Collect(log);
  out.on('finish', () => log.push('finish'));
  out.on('close', () => log.push('close'));
  pipeline(new Counter(3, log), new Format('#'), out, (e: Error | undefined) => log.push('done ' + (e === undefined ? 'ok' : e.message)));
  await settle(20);
  return log.join(',') + ' ' + out.items.join('|');
}

export async function failing(): Promise<string> {
  const log: string[] = [];
  const out = new Collect(log);
  out.on('error', (e: Error) => log.push('error ' + e.message));
  out.on('close', () => log.push('close'));
  log.push(String(out.write('a')));
  log.push(String(out.write('bad', (e) => log.push('cb ' + (e === null ? 'null' : e.message)))));
  log.push(String(out.write('c')));
  await settle(5);
  return log.join(',');
}

export async function lines(): Promise<string> {
  const log: string[] = [];
  const t = new Lines();
  t.on('data', (c: Buffer) => log.push(c.toString()));
  t.on('end', () => log.push('end'));
  t.write('ab\\ncd');
  t.write(Buffer.from('e\\nf'));
  t.end('g\\nh');
  await settle(5);
  return log.join(',');
}

export async function construct(): Promise<string> {
  const s = new Slow();
  const log = s.log;
  s.on('drain', () => log.push('drain'));
  s.on('finish', () => log.push('finish'));
  log.push(String(s.write('one')));
  log.push(String(s.write('two')));
  s.end('three', () => log.push('end cb'));
  log.push('sync');
  await settle(10);
  return log.join(',');
}

export async function duplex(): Promise<string> {
  const log: string[] = [];
  const echo = new Duplex<string, string>({
    objectMode: true,
    read() {},
    write(chunk, encoding, callback) {
      this.push('echo ' + chunk);
      callback();
    },
    final(callback) {
      this.push(null);
      callback();
    },
  });
  const sink = new PassThrough<string>({ objectMode: true });
  sink.on('data', (c: string) => log.push(c));
  echo.pipe(sink);
  echo.write('x');
  echo.write('y');
  echo.end();
  sink.on('end', () => log.push('end'));
  await settle(5);
  return log.join(',');
}
`);
});

for (const seed of [11, 12]) {
  test(`random stream scenarios (seed ${seed}) as in Node.js`, async t => {
    await matchesNode(t, streamScenarios(seed, 30));
  });
}

for (const seed of [21, 22]) {
  test(`random pipes and pipelines (seed ${seed}) as in Node.js`, async t => {
    await matchesNode(t, pipeScenarios(seed, 25));
  });
}

test('program-built streams and zlib streams in one pipeline as in Node.js', async t => {
  await matchesNode(t, `import { Readable, Writable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pipeline as pipelineCallback } from 'node:stream';
import { createGzip, createGunzip } from 'node:zlib';

export async function roundTrip(): Promise<string> {
  const log: string[] = [];
  let i = 0;
  const source = new Readable({
    read() {
      i++;
      if (i > 50) this.push(null);
      else this.push('line ' + String(i) + ' ' + 'x'.repeat(i % 13) + '\\n');
    },
  });
  const parts: Buffer[] = [];
  const sink = new Writable({
    write(chunk, encoding, callback) {
      parts.push(chunk);
      setImmediate(() => callback());
    },
  });
  sink.on('finish', () => log.push('finish'));
  sink.on('close', () => log.push('close'));
  await pipeline(source, createGzip(), createGunzip(), sink);
  log.push('resolved');
  const text = Buffer.concat(parts).toString();
  log.push(String(text.length) + ' ' + text.slice(0, 20));
  return log.join(',');
}

export async function failing(): Promise<string> {
  const log: string[] = [];
  const upper = new Transform({
    transform(chunk, encoding, callback) {
      callback(null, chunk.toString().toUpperCase());
    },
  });
  const bad = new Transform({
    transform(chunk, encoding, callback) {
      callback(new Error('no'));
    },
  });
  await new Promise<void>(resolve => {
    const source = new Readable({
      read() {
        this.push('abc');
        this.push(null);
      },
    });
    pipelineCallback(source, upper, createGzip(), bad, (e: Error | undefined) => {
      log.push('done ' + (e === undefined ? 'ok' : e.message));
      resolve();
    });
  });
  log.push(String(upper.destroyed) + ' ' + String(bad.destroyed));
  return log.join(',');
}
`);
});

test('Readable.from and for await over streams as in Node.js', async t => {
  await matchesNode(t, `import { Readable, PassThrough, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';

const log: string[] = [];
async function* numbers(count: number): AsyncGenerator<number, void, unknown> {
  try {
    for (let i = 0; i < count; i++) {
      await new Promise<void>(resolve => setImmediate(() => resolve()));
      log.push('yield ' + String(i));
      yield i;
    }
  } finally {
    log.push('generator closed');
  }
}
function* words(): Generator<string, void, unknown> {
  try {
    yield 'a';
    yield 'b';
    yield 'c';
  } finally {
    log.push('words closed');
  }
}
async function tick(name: string): Promise<void> {
  for (let i = 0; i < 12; i++) {
    log.push(name + String(i));
    await null;
  }
}
function done(): string {
  const text = log.join(' ');
  log.length = 0;
  return text;
}

export async function arrays(): Promise<string> {
  const source = Readable.from([1, 2, 3]);
  source.on('end', () => log.push('end'));
  source.on('close', () => log.push('close'));
  log.push(String(source.readableObjectMode) + ' ' + String(source.readableHighWaterMark));
  const ticks = tick('a');
  for await (const value of source) log.push('got ' + String(value));
  log.push('loop done ' + String(source.destroyed));
  await ticks;
  return done();
}

export async function generators(): Promise<string> {
  const source = Readable.from(numbers(4));
  const ticks = tick('g');
  for await (const value of source) log.push('got ' + String(value));
  log.push('loop done');
  await ticks;
  for await (const word of Readable.from(words())) log.push(word);
  for await (const item of Readable.from(new Set(['x', 'y']))) log.push(item);
  for await (const [key, value] of Readable.from(new Map([['k', 1], ['l', 2]]))) log.push(key + String(value));
  for await (const text of Readable.from('whole string')) log.push('[' + text + ']');
  for await (const chunk of Readable.from(Buffer.from('bytes'))) log.push(chunk.toString());
  return done();
}

export async function events(): Promise<string> {
  const source = Readable.from(words(), { highWaterMark: 2 });
  source.on('data', chunk => log.push('data ' + chunk + ' ' + String(source.readableLength)));
  await new Promise<void>(resolve => source.on('close', () => resolve()));
  return done();
}

export async function leaving(): Promise<string> {
  const source = Readable.from(numbers(10));
  source.on('error', error => log.push('error ' + error.name + ' ' + error.message + ' ' + String((error as { code?: unknown }).code)));
  source.on('close', () => log.push('close'));
  for await (const value of source) {
    log.push('got ' + String(value));
    if (value === 2) break;
  }
  log.push('left ' + String(source.destroyed));
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  const array = Readable.from([1, 2, 3]);
  for await (const value of array) {
    log.push(String(value));
    break;
  }
  log.push(String(array.destroyed));
  return done();
}

export async function failing(): Promise<string> {
  async function* bad(): AsyncGenerator<string, void, unknown> {
    yield 'one';
    throw new Error('source failed');
  }
  try {
    for await (const value of Readable.from(bad())) log.push(value);
  } catch (error) {
    log.push('caught ' + (error as Error).message);
  }
  const body = Readable.from(['q']);
  body.on('error', () => log.push('error event'));
  try {
    for await (const value of body) {
      log.push(value);
      throw new TypeError('from the loop body');
    }
  } catch (error) {
    log.push('caught ' + (error as Error).name + ' ' + String(body.destroyed));
  }
  const pushed = new PassThrough<number>({ objectMode: true });
  const gone = new PassThrough<number>({ objectMode: true });
  setImmediate(() => gone.destroy(new Error('destroyed')));
  try {
    for await (const value of gone) log.push(String(value));
  } catch (error) {
    log.push('caught ' + (error as Error).message);
  }
  pushed.destroy();
  return done();
}

export async function iterating(): Promise<string> {
  let count = 0;
  const bytes = new Readable({
    read() {
      count++;
      if (count > 4) this.push(null);
      else this.push('chunk' + String(count) + ';');
    },
  });
  for await (const chunk of bytes) log.push(chunk.toString() + String(chunk.length));
  const through = new PassThrough();
  // Nested, as Node.js does not order an immediate and a 1 ms timer started together.
  setImmediate(() => { through.write('x'); setTimeout(() => through.end('y'), 1); });
  const ticks = tick('p');
  for await (const chunk of through) log.push(chunk.toString());
  await ticks;
  const iterator = Readable.from([5, 6])[Symbol.asyncIterator]();
  const first = await iterator.next();
  const second = await iterator.next();
  const third = await iterator.next();
  log.push(String(first.done) + String(first.value) + String(second.value) + String(third.done));
  return done();
}

interface Item { id: number; name: string }
export async function records(): Promise<string> {
  const items: Item[] = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];
  const set = new Set([3, 4]);
  for await (const item of Readable.from(items)) log.push(item.name + String(item.id));
  for await (const value of Readable.from(set)) log.push(String(value));
  return done() + String(items.length + set.size);
}

export async function piping(): Promise<string> {
  const doubled = new Transform<number, number>({ objectMode: true, transform(chunk, encoding, callback) { callback(null, chunk * 2); } });
  const sink = new Writable<number>({ objectMode: true, write(chunk, encoding, callback) { log.push('sink ' + String(chunk)); callback(); } });
  await pipeline(Readable.from([1, 2, 3]), doubled, sink);
  log.push('piped');
  return done();
}

// Strings of an object stream go into byte streams as UTF-8.
export async function strings(): Promise<string> {
  const parts: Buffer[] = [];
  const collect = new Writable({
    highWaterMark: 4,
    write(chunk, encoding, callback) { parts.push(chunk); log.push(encoding + ' ' + String(chunk.length)); setImmediate(() => callback()); },
  });
  await pipeline(Readable.from(['héllo ', 'wörld', ' 😀']), createGzip(), createGunzip(), collect);
  log.push(Buffer.concat(parts).toString());
  const upper = new Transform<string, string>({
    objectMode: true,
    transform(chunk, encoding, callback) { callback(null, chunk.toUpperCase()); },
  });
  const bytes = new PassThrough();
  let text = '';
  bytes.on('data', chunk => { text += chunk.toString(); });
  Readable.from(['a', 'b', 'c']).pipe(upper).pipe(bytes, { end: false });
  await new Promise<void>(resolve => upper.on('end', () => setImmediate(() => resolve())));
  log.push(text + ' ' + String(bytes.writableEnded));
  return done();
}
`);
});

// A project with @types/node, whose streams give chunks the type any: the program is checked
// with the compiler's declarations instead (src/node-declarations.mjs).
test('streams of a project with @types/node as in Node.js', async t => {
  const typeRoots = fileURLToPath(new URL('../node_modules/@types', import.meta.url));
  const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: ['node'], typeRoots: [typeRoots] }, include: ['*.ts'] });
  await matchesNode(t, `import { Readable, Transform, Writable, PassThrough, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
interface Item { id: number; name: string }

export async function run(): Promise<string> {
  const lines: string[] = [];
  let i = 0;
  const source = new Readable({
    read() {
      i++;
      this.push(i > 3 ? null : 'line ' + String(i) + ';');
    },
  });
  const upper = new Transform({
    transform(chunk: Buffer, encoding: BufferEncoding, callback: TransformCallback) {
      this.push(chunk.toString().toUpperCase());
      callback();
    },
  });
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback: (error?: Error | null) => void) {
      lines.push(chunk.toString());
      callback();
    },
  });
  await pipeline(source, upper, createGzip(), createGunzip(), sink);
  for await (const piece of Readable.from(['a', 'b'])) lines.push(String(piece));
  const items: Item[] = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];
  const double = new Transform({
    objectMode: true,
    transform(item: Item, _encoding: BufferEncoding, callback: TransformCallback) {
      callback(null, { id: item.id * 2, name: item.name });
    },
  });
  const collect = new Writable({
    objectMode: true,
    write(item: Item, _encoding, callback) {
      lines.push(item.name + String(item.id));
      callback();
    },
  });
  await pipeline(Readable.from(items), double, collect);
  const pass = new PassThrough();
  pass.on('data', (d: Buffer) => lines.push(d.toString()));
  pass.end('x');
  await new Promise<void>(resolve => pass.on('end', () => resolve()));
  const timer: NodeJS.Timeout = setTimeout(() => lines.push('never'), 1000);
  clearTimeout(timer);
  return lines.join('|');
}
`, undefined, { 'tsconfig.json': tsconfig });
});

test('node:stream forms that are not compiled fail at conversion', async t => {
  const I = "import { Readable, Writable, Transform, Duplex, PassThrough } from 'node:stream'; ";
  await rejects(t, [
    ['Readable.from of an interface', I + 'export function f(v: Iterable<number>): void { Readable.from(v); }', /Readable.from of Iterable<number> is unsupported|parameter|unsupported/u],
    ['Readable.from of promises', I + 'export function f(): void { Readable.from([Promise.resolve(1)]); }', /Readable.from of promises is unsupported/u],
    ['Readable.from of null', I + 'export function f(): void { Readable.from([1, null]); }', /Node.js refuses null/u],
    ['Duplex.from', I + 'export function f(): void { Duplex.from([1]); }', /Duplex.from is not supported/u],
    ['numbers piped into bytes', I + 'export function f(): void { Readable.from([1]).pipe(new PassThrough()); }', /piping number chunks into a stream of Buffer chunks is unsupported|not assignable/u],
    ['setEncoding', I + "export function f(): void { new Readable({ read() {} }).setEncoding('utf8'); }", /Property 'setEncoding' does not exist/u],
    ['object mode without a chunk type', I + 'export function f(): void { new Readable({ objectMode: true, read() {} }); }',
      /must name the type of its chunks/u],
    ['a chunk type without object mode', I + 'export function f(): void { new Readable<number>({ read() {} }); }',
      /needs objectMode: true/u],
    ['options in a variable', I + 'export function f(): void { const o = { read(): void {} }; new Readable(o); }',
      /must be an object literal/u],
    ['a pipe event', I + "export function f(): void { new Writable({ write(c, e, cb) { cb(); } }).on('pipe', () => {}); }",
      /No overload matches this call/u],
    ['writev', I + 'export function f(): void { new Writable({ writev(chunks, cb) { cb(); } }); }', /'writev' does not exist/u],
    ['an encoding option', I + "export function f(): void { new Readable({ encoding: 'utf8', read() {} }); }", /'encoding' does not exist/u],
    ['a kept callback', I + 'let saved: (() => void) | undefined; export function f(): void { new Writable({ write(c, e, cb) { saved = cb; } }); }',
      /cannot be kept or passed on/u],
    ['the encoding in object mode', I + 'export function f(): void { new Writable<number>({ objectMode: true, write(c, e, cb) { console.log(e); cb(); } }); }',
      /leave the encoding parameter unused/u],
    ['a shared write callback', I + "export function f(): void { const w = new Writable({ write(c, e, cb) { cb(); } }); const done = (): void => {}; w.write('a', done); }",
      /callback of write must be a function written in the call/u],
    ['a Uint8Array held elsewhere', I + 'export function f(b: Uint8Array): void { new Writable({ write(c, e, cb) { cb(); } }).write(b); }',
      /Uint8Array chunk must be made where it is written/u],
    ['instanceof', I + 'export function f(x: object): boolean { return x instanceof Readable; }', /instanceof node:stream's Readable/u],
    ['a subclass constructed with options', I + 'class R extends Readable { _read(): void {} } export function f(): void { new R({ highWaterMark: 1 } as never); }',
      /has no constructor of its own/u],
    ['a subclass of a subclass', I + 'class A extends Readable { _read(): void {} } class B extends A {} export function f(): void { new B(); }',
      /extend the node:stream class directly/u],
    ['calls in a constructing stream', I + 'class W extends Writable { x = Math.random(); _construct(cb: (e?: Error | null) => void): void { cb(); } } export function f(): void { new W(); }',
      /may not call anything in its constructor/u],
    ['compose', "import { compose, PassThrough } from 'node:stream'; export function f(): void { compose(new PassThrough(), new PassThrough()); }",
      /has no exported member 'compose'/u],
  ]);
});

// The caller of a synchronous export in Rust has no event loop: the export runs it to its end, so
// the result prints where Node.js has nothing left to do.
test('a synchronous export runs the events of its streams before it returns', t => {
  const space = workspace(t);
  const source = `import { Readable, Transform } from 'node:stream';
let seen = 0;
export function main(): string {
  const upper = new Transform({ transform(chunk, _encoding, done) { done(null, String(chunk).toUpperCase()); } });
  upper.on('data', chunk => { seen++; console.log('data', String(chunk)); });
  upper.on('end', () => console.log('end', seen));
  Readable.from(['a', 'b']).pipe(upper);
  console.log('piped');
  return 'returned';
}
`;
  space.write('entry.ts', source);
  success(space.compile());
  buildSync({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true, platform: 'node', format: 'cjs' });
  const node = success(space.run(process.execPath,
    ['-e', "const result = require('./bundle.cjs').main(); process.on('exit', () => console.log('main: ' + result));"]));
  assert.equal(success(runRust(space.read('generated.rs'), dependencies(space), ['main'])), node);
  assert.match(node, /end 2\s+main: returned/u);
});
