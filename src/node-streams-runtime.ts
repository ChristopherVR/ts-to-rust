// node:stream's Readable, Writable, Duplex, Transform and PassThrough, node:zlib's stream classes
// (`createGzip()`, `createInflate()`, ...), `pipe` and node:stream's `pipeline` and `finished`,
// compiled with the program that uses them (src/node-streams.mjs adds this file).
//
// A port of Node.js 24's stream machinery: `lib/internal/streams/readable.js`, `writable.js`,
// `duplex.js`, `transform.js`, `passthrough.js`, `destroy.js`, `end-of-stream.js`, `utils.js`
// and `pipeline.js`, with `lib/zlib.js`'s `ZlibBase` on top, function for function and in the
// same order, so events, callbacks and ticks come in Node.js's order. A stream is a
// `__TsrNodeStream<R, W>`: R is the type of the chunks its readable side gives, W of those its
// writable side takes (Buffer in byte mode). What depends on the chunk type (a chunk's length in
// byte mode, taking bytes from the buffer) comes in `__TsrNodeOps`, which the front end passes
// for each side. The program's hooks (`_read`, `_write`, `_transform`, ...) are methods a
// subclass overrides, or the functions of the options object, which the front end stores in the
// `_opt` fields. They get a `__TsrNodeCb` for Node.js's callbacks; the front end turns each call
// of the program's callback into the method for its arguments. A zlib stream is a Transform
// whose `_transform` writes to the zlib handle (native/src/host/zlib.rs), which works in passes
// as Node.js's does on its thread pool: each pass runs in a later turn of the event loop (an
// immediate) and its callback, `processCallback`, pushes the bytes it produced. Listeners are
// kept per event, in the order they were added, as EventEmitter keeps them.

// The handle for Node.js's mode (1 DEFLATE to 9 BROTLI_ENCODE, 10 ZSTD_COMPRESS and 11
// ZSTD_DECOMPRESS), the options packed at compile time.
declare function __tsrZlibStreamOpen(mode: number, options: object | undefined, name: string): number;
declare function __tsrZlibHandleWrite(handle: number, flush: number, input: Uint8Array, availOut: number): number;
declare function __tsrZlibHandleOutput(handle: number): Uint8Array;
declare function __tsrZlibHandleError(handle: number): Error;
declare function __tsrZlibHandleTurn(callback: () => void): void;
declare function __tsrZlibHandleClose(handle: number): void;
declare function __tsrBrotliHandleWrite(handle: number, flush: number, input: Uint8Array, availOut: number): number;
declare function __tsrBrotliHandleOutput(handle: number): Uint8Array;
declare function __tsrBrotliHandleError(handle: number): Error;
declare function __tsrBrotliHandleClose(handle: number): void;
declare function __tsrZstdHandleWrite(handle: number, flush: number, input: Uint8Array, availOut: number): number;
declare function __tsrZstdHandleOutput(handle: number): Uint8Array;
declare function __tsrZstdHandleError(handle: number): Error;
declare function __tsrZstdHandleClose(handle: number): void;
// Node.js's AbortError, and `handleKnownInternalErrors` of its webstreams adapters.
declare function __tsrZlibAbortError(): Error;
declare function __tsrZlibWebAdapted(error: Error): Error;
// Whether a cancel or abort reason (any value) is truthy, and the reason as the error the stream
// is destroyed with.
declare function __tsrZlibReasonTruthy(reason: unknown): boolean;
declare function __tsrZlibReasonError(reason: unknown): Error;

// Node.js's internal errors (the compiler gives each the code its function is named for).
function __tsrError_ERR_STREAM_WRITE_AFTER_END(): Error {
  return new Error('write after end');
}
function __tsrError_ERR_STREAM_DESTROYED(name: string): Error {
  return new Error(`Cannot call ${name} after a stream was destroyed`);
}
function __tsrError_ERR_STREAM_PUSH_AFTER_EOF(): Error {
  return new Error('stream.push() after EOF');
}
function __tsrError_ERR_STREAM_UNSHIFT_AFTER_END_EVENT(): Error {
  return new Error('stream.unshift() after end event');
}
function __tsrError_ERR_MULTIPLE_CALLBACK(): Error {
  return new Error('Callback called multiple times');
}
function __tsrError_ERR_STREAM_ALREADY_FINISHED(name: string): Error {
  return new Error(`Cannot call ${name} after a stream was finished`);
}
function __tsrError_ERR_STREAM_PREMATURE_CLOSE(): Error {
  return new Error('Premature close');
}
function __tsrError_ERR_STREAM_UNABLE_TO_PIPE(): Error {
  return new Error('Cannot pipe to a closed or destroyed stream');
}
function __tsrError_ERR_STREAM_NULL_VALUES(): Error {
  return new TypeError('May not write null values to stream');
}
function __tsrError_ERR_METHOD_NOT_IMPLEMENTED(name: string): Error {
  return new Error(`The ${name} method is not implemented`);
}
function __tsrError_ERR_INVALID_ARG_VALUE_4(name: string, value: number): Error {
  return new TypeError(`The property '${name}' is invalid. Received ${Object.is(value, -0) ? '-0' : String(value)}`);
}
function __tsrError_ERR_TRAILING_JUNK_AFTER_STREAM_END(): Error {
  return new TypeError('Trailing junk found after the end of the compressed stream');
}

function __tsrNodeErrorCode(error: Error): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

// A thrown value the runtime catches (from a hook of the program): Node.js passes it on as it is;
// the runtime's errors are Errors, so another value stops the program.
// (`thrown instanceof Error ? thrown : __tsrNodeNotError()` at each catch.)
function __tsrNodeNotError(): Error {
  throw new Error('ts-to-rust: a stream hook threw a value that is not an Error, which compiled streams cannot pass on');
}

// `aggregateTwoErrors(inner, outer)` where the runtime can meet it (a stream destroyed with an
// error while its `_construct` fails with another).
function __tsrNodeAggregate(inner: Error | null, outer: Error | null): Error | null {
  if (inner !== null && outer !== null && inner !== outer) {
    throw new Error('ts-to-rust: a stream destroyed with an error while its _construct failed with another needs an AggregateError, which compiled streams do not build');
  }
  if (inner !== null) return inner;
  return outer;
}

// The state bits (lib/internal/streams/utils.js, readable.js, writable.js).
const __TSR_OBJECT_MODE = 1; // 1 << 0
const __TSR_ERROR_EMITTED = 2; // 1 << 1
const __TSR_AUTO_DESTROY = 4; // 1 << 2
const __TSR_EMIT_CLOSE = 8; // 1 << 3
const __TSR_DESTROYED = 16; // 1 << 4
const __TSR_CLOSED = 32; // 1 << 5
const __TSR_CLOSE_EMITTED = 64; // 1 << 6
const __TSR_ERRORED = 128; // 1 << 7
const __TSR_CONSTRUCTED = 256; // 1 << 8

const __TSR_R_ENDED = 512; // 1 << 9
const __TSR_R_END_EMITTED = 1024; // 1 << 10
const __TSR_R_READING = 2048; // 1 << 11
const __TSR_R_SYNC = 4096; // 1 << 12
const __TSR_R_NEED_READABLE = 8192; // 1 << 13
const __TSR_R_EMITTED_READABLE = 16384; // 1 << 14
const __TSR_R_READABLE_LISTENING = 32768; // 1 << 15
const __TSR_R_RESUME_SCHEDULED = 65536; // 1 << 16
const __TSR_R_MULTI_AWAIT_DRAIN = 131072; // 1 << 17
const __TSR_R_READING_MORE = 262144; // 1 << 18
const __TSR_R_DATA_EMITTED = 524288; // 1 << 19
const __TSR_R_DEFAULT_UTF8 = 1048576; // 1 << 20
const __TSR_R_HAS_FLOWING = 8388608; // 1 << 23
const __TSR_R_FLOWING = 16777216; // 1 << 24
const __TSR_R_HAS_PAUSED = 33554432; // 1 << 25
const __TSR_R_PAUSED = 67108864; // 1 << 26
const __TSR_R_DATA_LISTENING = 134217728; // 1 << 27

const __TSR_W_SYNC = 512; // 1 << 9
const __TSR_W_FINAL_CALLED = 1024; // 1 << 10
const __TSR_W_NEED_DRAIN = 2048; // 1 << 11
const __TSR_W_ENDING = 4096; // 1 << 12
const __TSR_W_FINISHED = 8192; // 1 << 13
const __TSR_W_DECODE_STRINGS = 16384; // 1 << 14
const __TSR_W_WRITING = 32768; // 1 << 15
const __TSR_W_BUFFER_PROCESSING = 65536; // 1 << 16
const __TSR_W_PREFINISHED = 131072; // 1 << 17
const __TSR_W_ALL_BUFFERS = 262144; // 1 << 18
const __TSR_W_ALL_NOOP = 524288; // 1 << 19
const __TSR_W_ON_FINISHED = 1048576; // 1 << 20
const __TSR_W_CORKED = 8388608; // 1 << 23
const __TSR_W_DEFAULT_UTF8 = 16777216; // 1 << 24
const __TSR_W_EXPECT_WRITE_CB = 67108864; // 1 << 26
const __TSR_W_AFTER_WRITE_TICK_INFO = 134217728; // 1 << 27
const __TSR_W_AFTER_WRITE_PENDING = 268435456; // 1 << 28
const __TSR_W_BUFFERED = 536870912; // 1 << 29
const __TSR_W_ENDED = 1073741824; // 1 << 30

// The kinds of stream (the class the program constructed or extended).
const __TSR_KIND_READABLE = 1;
const __TSR_KIND_WRITABLE = 2;
const __TSR_KIND_DUPLEX = 3;
const __TSR_KIND_TRANSFORM = 4;

// `getDefaultHighWaterMark(objectMode)` of lib/internal/streams/state.js.
function __tsrNodeDefaultHighWaterMark(objectMode: boolean): number {
  if (objectMode) return 16;
  return process.platform === 'win32' ? 16 * 1024 : 64 * 1024;
}

// `getHighWaterMark(state, options, duplexKey, isDuplex)`: NaN is an option left out.
function __tsrNodeHighWaterMark(hwm: number, duplexHwm: number, duplexKey: string, isDuplex: boolean, objectMode: boolean): number {
  let value = hwm;
  let name = 'options.highWaterMark';
  if (Number.isNaN(value) && isDuplex) {
    value = duplexHwm;
    name = `options.${duplexKey}`;
  }
  if (!Number.isNaN(value)) {
    if (!Number.isInteger(value) || value < 0) throw __tsrError_ERR_INVALID_ARG_VALUE_4(name, value);
    return Math.floor(value);
  }
  return __tsrNodeDefaultHighWaterMark(objectMode);
}

// A listener: its function, whether `once` added it, and a number that identifies it for
// `removeListener` (EventEmitter compares functions; the runtime's own listeners are removed by
// this number).
class __TsrNodeListener<F> {
  fn: F;
  once: boolean;
  id: number;
  constructor(fn: F, once: boolean, id: number) {
    this.fn = fn;
    this.once = once;
    this.id = id;
  }
}

let __tsrNodeListenerIds = 0;

// One event's listeners, in the order they were added (`prepend`: `prependListener`).
class __TsrNodeListeners<F> {
  list: __TsrNodeListener<F>[] = [];

  add(fn: F, once: boolean, prepend: boolean): number {
    const id = __tsrNodeListenerIds++;
    const entry = new __TsrNodeListener<F>(fn, once, id);
    if (prepend) {
      const list: __TsrNodeListener<F>[] = [entry];
      for (const other of this.list) list.push(other);
      this.list = list;
    } else {
      this.list.push(entry);
    }
    return id;
  }

  remove(id: number): void {
    this.list = this.list.filter((entry: __TsrNodeListener<F>) => entry.id !== id);
  }

  get count(): number {
    return this.list.length;
  }
}

// EventEmitter's `emit`: the listeners as they are when it starts, a `once` listener removed
// before it runs.
function __tsrNodeEmitVoid(list: __TsrNodeListeners<() => void>): boolean {
  if (list.count === 0) return false;
  const listeners = list.list.slice();
  for (const entry of listeners) {
    if (entry.once) list.remove(entry.id);
    const fn = entry.fn;
    fn();
  }
  return true;
}

// A callback of the program (a write's or end's), as an object the runtime can keep and hand on.
class __TsrNodeCallback {
  fn: ((error: Error | null) => void) | null = null;

  call(error: Error | null): void {
    const fn = this.fn;
    if (fn !== null) fn(error);
  }
}

function __tsrNodeCallbackOf(callback: ((error: Error | null) => void) | undefined): __TsrNodeCallback | null {
  const cb = new __TsrNodeCallback();
  cb.fn = callback !== undefined ? callback : null;
  return callback !== undefined ? cb : null;
}

// What depends on the type of a side's chunks: object mode, or byte mode with Buffers.
class __TsrNodeOps<T> {
  objectMode: boolean;
  // A chunk's length in byte mode.
  len: (chunk: T) => number;
  // `fromList(n, state)` in byte mode: takes `n` bytes (all of them for 0 or NaN) of `total`.
  take: (buffer: __TsrNodeBuffer<T>, n: number, total: number) => T;
  constructor(objectMode: boolean, len: (chunk: T) => number, take: (buffer: __TsrNodeBuffer<T>, n: number, total: number) => T) {
    this.objectMode = objectMode;
    this.len = len;
    this.take = take;
  }
}

// A readable side's buffer (`state.buffer` and `state.bufferIndex`).
class __TsrNodeBuffer<T> {
  list: T[] = [];
  index: number = 0;
}

// Byte mode: Buffer chunks.
function __tsrNodeByteOps(): __TsrNodeOps<Buffer> {
  return new __TsrNodeOps<Buffer>(false, (chunk: Buffer): number => chunk.length,
    (buffer: __TsrNodeBuffer<Buffer>, n: number, total: number): Buffer => __tsrNodeTakeBytes(buffer, n, total));
}

// Object mode: chunks of any one type (the front end passes `__tsrNodeObjectOps<T>()`).
function __tsrNodeObjectOps<T>(): __TsrNodeOps<T> {
  return new __TsrNodeOps<T>(true, (chunk: T): number => 1,
    (buffer: __TsrNodeBuffer<T>, n: number, total: number): T => __tsrNodeTakeObject(buffer));
}

function __tsrNodeTakeObject<T>(state: __TsrNodeBuffer<T>): T {
  const idx = state.index;
  const ret = state.list[idx]!;
  __tsrNodeBufferConsumed(state, idx + 1);
  return ret;
}

function __tsrNodeBufferConsumed<T>(state: __TsrNodeBuffer<T>, idx: number): void {
  if (idx === state.list.length) {
    state.list = [];
    state.index = 0;
  } else if (idx > 1024) {
    state.list = state.list.slice(idx);
    state.index = 0;
  } else {
    state.index = idx;
  }
}

// `list` with `value` at `index` (inside it): the buffer list's element write.
function __tsrNodeReplaced<T>(list: T[], index: number, value: T): T[] {
  const out: T[] = [];
  for (let i = 0; i < list.length; i++) out.push(i === index ? value : list[i]!);
  return out;
}

// `fromList(n, state)` of byte mode (no decoder).
function __tsrNodeTakeBytes(state: __TsrNodeBuffer<Buffer>, count: number, total: number): Buffer {
  let n = count;
  let idx = state.index;
  const buf = state.list;
  const len = buf.length;
  let ret: Buffer;
  if (n === 0 || Number.isNaN(n) || n >= total) {
    if (len - idx === 0) {
      ret = Buffer.alloc(0);
    } else if (len - idx === 1) {
      ret = buf[idx]!;
      idx++;
    } else {
      ret = Buffer.alloc(total);
      let i = 0;
      while (idx < len) {
        const data = buf[idx]!;
        data.copy(ret, i);
        i += data.length;
        idx++;
      }
    }
  } else {
    const first = buf[idx]!;
    if (n < first.length) {
      ret = first.subarray(0, n);
      state.list = __tsrNodeReplaced(state.list, idx, first.subarray(n));
    } else if (n === first.length) {
      ret = first;
      idx++;
    } else {
      ret = Buffer.alloc(n);
      const retLen = n;
      while (idx < len) {
        const data = buf[idx]!;
        if (n > data.length) {
          data.copy(ret, retLen - n);
          n -= data.length;
          idx++;
        } else {
          if (n === data.length) {
            data.copy(ret, retLen - n);
            idx++;
          } else {
            data.copy(ret, retLen - n, 0, n);
            state.list = __tsrNodeReplaced(state.list, idx, data.subarray(n));
          }
          break;
        }
      }
    }
  }
  __tsrNodeBufferConsumed(state, idx);
  return ret;
}

// The options of a stream's constructor, which the front end fills from the object literal
// (NaN: a high water mark left out).
class __TsrNodeOptions<R, W> {
  kind: number;
  rOps: __TsrNodeOps<R>;
  wOps: __TsrNodeOps<W>;
  highWaterMark: number = NaN;
  readableHighWaterMark: number = NaN;
  writableHighWaterMark: number = NaN;
  emitClose: boolean = true;
  autoDestroy: boolean = true;
  allowHalfOpen: boolean = true;
  readable: boolean = true;
  writable: boolean = true;
  decodeStrings: boolean = true;
  hasConstruct: boolean = false;
  read: ((self: __TsrNodeStream<R, W>, size: number) => void) | null = null;
  write: ((self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void) | null = null;
  final: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null = null;
  destroy: ((self: __TsrNodeStream<R, W>, error: Error | null, callback: __TsrNodeCb<R, W>) => void) | null = null;
  construct: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null = null;
  transform: ((self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void) | null = null;
  flush: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null = null;
  // The subclass overrides these hooks (set by the front end for a subclass).
  overridesFinal: boolean = false;
  overridesFlush: boolean = false;

  constructor(kind: number, rOps: __TsrNodeOps<R>, wOps: __TsrNodeOps<W>) {
    this.kind = kind;
    this.rOps = rOps;
    this.wOps = wOps;
  }

  // The front end's setters, one for each property of the options object, in its order.
  _hwm(value: number): __TsrNodeOptions<R, W> {
    this.highWaterMark = value;
    return this;
  }
  _rhwm(value: number): __TsrNodeOptions<R, W> {
    this.readableHighWaterMark = value;
    return this;
  }
  _whwm(value: number): __TsrNodeOptions<R, W> {
    this.writableHighWaterMark = value;
    return this;
  }
  _emitClose(value: boolean): __TsrNodeOptions<R, W> {
    this.emitClose = value;
    return this;
  }
  _autoDestroy(value: boolean): __TsrNodeOptions<R, W> {
    this.autoDestroy = value;
    return this;
  }
  _allowHalfOpen(value: boolean): __TsrNodeOptions<R, W> {
    this.allowHalfOpen = value;
    return this;
  }
  _readableSide(value: boolean): __TsrNodeOptions<R, W> {
    this.readable = value;
    return this;
  }
  _writableSide(value: boolean): __TsrNodeOptions<R, W> {
    this.writable = value;
    return this;
  }
  _decodeStrings(value: boolean): __TsrNodeOptions<R, W> {
    this.decodeStrings = value;
    return this;
  }
  _hasConstruct(): __TsrNodeOptions<R, W> {
    this.hasConstruct = true;
    return this;
  }
  _overridesFinal(): __TsrNodeOptions<R, W> {
    this.overridesFinal = true;
    return this;
  }
  _overridesFlush(): __TsrNodeOptions<R, W> {
    this.overridesFlush = true;
    return this;
  }
  readFn(fn: (self: __TsrNodeStream<R, W>, size: number) => void): __TsrNodeOptions<R, W> {
    this.read = fn;
    return this;
  }
  writeFn(fn: (self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.write = fn;
    return this;
  }
  finalFn(fn: (self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.final = fn;
    return this;
  }
  destroyFn(fn: (self: __TsrNodeStream<R, W>, error: Error | null, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.destroy = fn;
    return this;
  }
  constructFn(fn: (self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.construct = fn;
    return this;
  }
  transformFn(fn: (self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.transform = fn;
    return this;
  }
  flushFn(fn: (self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void): __TsrNodeOptions<R, W> {
    this.flush = fn;
    return this;
  }
}

// The callbacks Node.js gives a stream's hooks.
const __TSR_CB_WRITE = 1; // `state.onwrite` (`_write`)
const __TSR_CB_TRANSFORM = 2; // Transform's `_write` gives `_transform`
const __TSR_CB_FLUSH = 3; // Transform's `final` gives `_flush`
const __TSR_CB_FINAL = 4; // `callFinal` gives `_final`
const __TSR_CB_DESTROY = 5; // `_destroy`'s `onDestroy`
const __TSR_CB_CONSTRUCT = 6; // `constructNT` gives `_construct`
const __TSR_CB_FLUSH_FINAL = 7; // Transform's `final` as `_final`, from `callFinal`

// A callback the runtime gives a hook of the program (`callback` of `_write(chunk, encoding,
// callback)` and the others). The front end turns `callback()` into `ok()`, `callback(error)`
// into `fail(error)` (or `failMaybe` for an `Error | null`, `failUndef` for an
// `Error | undefined`), and `callback(null, data)` into `okData(data)`.
class __TsrNodeCb<R, W> {
  stream: __TsrNodeStream<R, W>;
  kind: number;
  // Transform's `_write`: the readable side's length when it started.
  length: number = 0;
  // `onDestroy` and `onConstruct` run once.
  called: boolean = false;
  constructor(stream: __TsrNodeStream<R, W>, kind: number) {
    this.stream = stream;
    this.kind = kind;
  }

  ok(): void {
    this.done(null);
  }

  okData(data: R): void {
    this.doneData(null, data);
  }

  fail(error: Error): void {
    this.done(error);
  }

  failMaybe(error: Error | null): void {
    this.done(error);
  }

  failUndef(error: Error | undefined): void {
    if (error === undefined) this.done(null);
    else this.done(error);
  }

  failMaybeData(error: Error | null, data: R): void {
    if (error !== null) this.done(error);
    else this.doneData(null, data);
  }

  done(error: Error | null): void {
    const stream = this.stream;
    const kind = this.kind;
    if (kind === __TSR_CB_WRITE) stream._onwrite(error);
    else if (kind === __TSR_CB_TRANSFORM) stream._transformDone(this, error, false, null);
    else if (kind === __TSR_CB_FLUSH || kind === __TSR_CB_FLUSH_FINAL) stream._flushDone(this, error, false, null);
    else if (kind === __TSR_CB_FINAL) stream._onFinalDone(error);
    else if (kind === __TSR_CB_DESTROY) stream._onDestroy(this, error);
    else if (kind === __TSR_CB_CONSTRUCT) {
      const cb = this;
      process.nextTick(() => stream._onConstruct(cb, error));
    }
  }

  doneData(error: Error | null, data: R): void {
    const stream = this.stream;
    const kind = this.kind;
    if (kind === __TSR_CB_TRANSFORM) stream._transformDone(this, error, true, data);
    else if (kind === __TSR_CB_FLUSH || kind === __TSR_CB_FLUSH_FINAL) stream._flushDone(this, error, true, data);
    else this.done(error);
  }
}

// A buffered write (`{ chunk, encoding, callback }`).
class __TsrNodeWriteRequest<W> {
  chunk: W;
  encoding: string;
  callback: __TsrNodeCallback | null;
  constructor(chunk: W, encoding: string, callback: __TsrNodeCallback | null) {
    this.chunk = chunk;
    this.encoding = encoding;
    this.callback = callback;
  }
}

class __TsrNodeAfterWriteTickInfo {
  count: number;
  cb: __TsrNodeCallback | null;
  constructor(count: number, cb: __TsrNodeCallback | null) {
    this.count = count;
    this.cb = cb;
  }
}

// What every stream has, whatever its chunk types: the state bits and counts, the listeners
// that take no chunk, and the operations other streams call (pipe, pipeline, end-of-stream).
class __TsrNodeCore {
  _kind: number = 0;
  _hasR: boolean = true;
  _hasW: boolean = true;
  // ---- Readable state ----
  _r: number = __TSR_EMIT_CLOSE | __TSR_AUTO_DESTROY | __TSR_CONSTRUCTED | __TSR_R_SYNC | __TSR_R_DEFAULT_UTF8;
  _rHighWaterMark: number = 0;
  _rLength: number = 0;
  _rPipes: __TsrNodeCore[] = [];
  // `awaitDrainWriters`: null, one writer, or (kMultiAwaitDrain) a set of them.
  _rAwaitDrain: __TsrNodeCore[] = [];
  _rAwaitDrainSet: boolean = false;
  _rErrored: Error | null = null;
  // `state.readable` (false: the program or Duplex's `readable: false` said so).
  _rReadable: boolean = true;

  // ---- Writable state ----
  _w: number = __TSR_W_SYNC | __TSR_CONSTRUCTED | __TSR_EMIT_CLOSE | __TSR_AUTO_DESTROY;
  _wHighWaterMark: number = 0;
  _wLength: number = 0;
  _wWritelen: number = 0;
  _wPendingcb: number = 0;
  _wCorked: number = 0;
  _wErrored: Error | null = null;
  _wWritable: boolean = true;

  allowHalfOpen: boolean = true;

  // `destroy()` before `_construct` called back (`once(kDestroy)`).
  _destroyPending: boolean = false;
  _destroyPendingError: Error | null = null;

  // ---- listeners ----
  _onError: __TsrNodeListeners<(error: Error) => void> = new __TsrNodeListeners<(error: Error) => void>();
  _onEnd: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onFinish: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onClose: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onDrain: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onPause: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onResume: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onReadable: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onPrefinish: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onUnpipe: __TsrNodeListeners<(source: __TsrNodeCore) => void> = new __TsrNodeListeners<(source: __TsrNodeCore) => void>();

  // ---- what the stream's chunk types decide (overridden by __TsrNodeStream) ----

  // `stream.destroy(err)`.
  _destroyWith(err: Error | null): void {}
  // `stream.end()`.
  _endNow(): void {}
  // `stream.resume()`.
  _resumeNow(): void {}
  // `errorBuffer(state)`.
  _errorBuffer(): void {}
  _constructNT(): void {}

  // ---- getters ----

  get destroyed(): boolean {
    if (this._hasR && this._hasW) return (this._r & __TSR_DESTROYED) !== 0 && (this._w & __TSR_DESTROYED) !== 0;
    if (this._hasR) return (this._r & __TSR_DESTROYED) !== 0;
    return (this._w & __TSR_DESTROYED) !== 0;
  }

  get closed(): boolean {
    if (this._hasR) return (this._r & __TSR_CLOSED) !== 0;
    return (this._w & __TSR_CLOSED) !== 0;
  }

  // (false for a stream without a readable side, where Node.js's is undefined.)
  get readable(): boolean {
    if (!this._hasR) return false;
    const r = this._r;
    return this._rReadable && (r & (__TSR_DESTROYED | __TSR_ERROR_EMITTED | __TSR_R_END_EMITTED)) === 0;
  }

  get writable(): boolean {
    if (!this._hasW) return false;
    const w = this._w;
    return this._wWritable && (w & (__TSR_DESTROYED | __TSR_ERRORED | __TSR_W_ENDING | __TSR_W_ENDED)) === 0;
  }

  get readableEnded(): boolean {
    return (this._r & __TSR_R_END_EMITTED) !== 0;
  }

  get readableFlowing(): boolean | null {
    const state = this._r;
    if ((state & __TSR_R_HAS_FLOWING) === 0) return null;
    return (state & __TSR_R_FLOWING) !== 0;
  }

  get readableLength(): number {
    return this._rLength;
  }

  get readableHighWaterMark(): number {
    return this._rHighWaterMark;
  }

  get readableObjectMode(): boolean {
    return (this._r & __TSR_OBJECT_MODE) !== 0;
  }

  get readableDidRead(): boolean {
    return (this._r & __TSR_R_DATA_EMITTED) !== 0;
  }

  get readableAborted(): boolean {
    return this._rReadable && ((this._r & __TSR_DESTROYED) !== 0 || (this._r & __TSR_ERRORED) !== 0)
      && (this._r & __TSR_R_END_EMITTED) === 0;
  }

  get writableEnded(): boolean {
    return (this._w & __TSR_W_ENDING) !== 0;
  }

  get writableFinished(): boolean {
    return (this._w & __TSR_W_FINISHED) !== 0;
  }

  get writableLength(): number {
    return this._wLength;
  }

  get writableHighWaterMark(): number {
    return this._wHighWaterMark;
  }

  get writableObjectMode(): boolean {
    return (this._w & __TSR_OBJECT_MODE) !== 0;
  }

  get writableCorked(): number {
    return this._wCorked;
  }

  get writableNeedDrain(): boolean {
    return (this._w & (__TSR_DESTROYED | __TSR_W_ENDING | __TSR_W_NEED_DRAIN)) === __TSR_W_NEED_DRAIN;
  }

  // `stream.errored`: the writable side's error first (Duplex inherits Writable's getter last).
  get errored(): Error | null {
    if (this._hasR) return this._rErrored;
    return this._wErrored;
  }

  isPaused(): boolean {
    const state = this._r;
    return (state & __TSR_R_PAUSED) !== 0 || (state & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) === __TSR_R_HAS_FLOWING;
  }

  // `Readable.prototype.pause`.
  _pauseNow(): void {
    if ((this._r & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) !== __TSR_R_HAS_FLOWING) {
      this._r |= __TSR_R_HAS_FLOWING;
      this._r &= ~__TSR_R_FLOWING;
      __tsrNodeEmitVoid(this._onPause);
    }
    this._r |= __TSR_R_HAS_PAUSED | __TSR_R_PAUSED;
  }

  // `Readable.prototype.unpipe(dest)` (null: every destination).
  _unpipeFrom(dest: __TsrNodeCore | null): void {
    if (this._rPipes.length === 0) return;
    if (dest === null) {
      const dests = this._rPipes.slice();
      this._rPipes = [];
      this._pauseNow();
      for (let i = 0; i < dests.length; i++) __tsrNodeEmitUnpipe(dests[i]!, this);
      return;
    }
    const index = __tsrNodeIndexOf(this._rPipes, dest);
    if (index === -1) return;
    this._rPipes = __tsrNodeRemoveAt(this._rPipes, index);
    if (this._rPipes.length === 0) this._pauseNow();
    __tsrNodeEmitUnpipe(dest, this);
  }

  // `errorOrDestroy(stream, err, sync)` of destroy.js.
  _errorOrDestroy(err: Error, sync: boolean): void {
    if ((this._hasW && (this._w & __TSR_DESTROYED) !== 0) || (this._hasR && (this._r & __TSR_DESTROYED) !== 0)) return;
    if ((this._hasR && (this._r & __TSR_AUTO_DESTROY) !== 0) || (this._hasW && (this._w & __TSR_AUTO_DESTROY) !== 0)) {
      this._destroyWith(err);
    } else {
      if (this._hasW && (this._w & __TSR_ERRORED) === 0) {
        this._wErrored = err;
        this._w |= __TSR_ERRORED;
      }
      if (this._hasR && (this._r & __TSR_ERRORED) === 0) {
        this._rErrored = err;
        this._r |= __TSR_ERRORED;
      }
      if (sync) {
        const stream = this;
        process.nextTick(() => stream._emitErrorNT(err));
      } else {
        this._emitErrorNT(err);
      }
    }
  }

  // `checkError(err, w, r)`.
  _checkError(err: Error | null): void {
    if (err !== null) {
      if (this._hasW && (this._w & __TSR_ERRORED) === 0) {
        this._wErrored = err;
        this._w |= __TSR_ERRORED;
      }
      if (this._hasR && (this._r & __TSR_ERRORED) === 0) {
        this._rErrored = err;
        this._r |= __TSR_ERRORED;
      }
    }
  }

  _emitCloseNT(): void {
    if (this._hasW) this._w |= __TSR_CLOSE_EMITTED;
    if (this._hasR) this._r |= __TSR_CLOSE_EMITTED;
    if ((this._hasW && (this._w & __TSR_EMIT_CLOSE) !== 0) || (this._hasR && (this._r & __TSR_EMIT_CLOSE) !== 0)) {
      __tsrNodeEmitVoid(this._onClose);
    }
  }

  _emitErrorNT(err: Error): void {
    if ((this._hasW && (this._w & __TSR_ERROR_EMITTED) !== 0) || (this._hasR && (this._r & __TSR_ERROR_EMITTED) !== 0)) return;
    if (this._hasW) this._w |= __TSR_ERROR_EMITTED;
    if (this._hasR) this._r |= __TSR_ERROR_EMITTED;
    __tsrNodeEmitError(this, err);
  }
}

// A list without the stream at `index` (`Array.prototype.splice`).
function __tsrNodeRemoveAt(list: __TsrNodeCore[], index: number): __TsrNodeCore[] {
  const rest: __TsrNodeCore[] = [];
  for (let i = 0; i < list.length; i++) {
    if (i !== index) rest.push(list[i]!);
  }
  return rest;
}

// The index of a stream in a list (`Array.prototype.indexOf`).
function __tsrNodeIndexOf(list: __TsrNodeCore[], stream: __TsrNodeCore): number {
  for (let i = 0; i < list.length; i++) {
    if (list[i] === stream) return i;
  }
  return -1;
}

// An 'error' event without a listener throws the error, as EventEmitter does.
function __tsrNodeEmitError(stream: __TsrNodeCore, error: Error): void {
  const list = stream._onError;
  if (list.count === 0) throw error;
  const listeners = list.list.slice();
  for (const entry of listeners) {
    if (entry.once) list.remove(entry.id);
    const fn = entry.fn;
    fn(error);
  }
}

function __tsrNodeEmitUnpipe(dest: __TsrNodeCore, source: __TsrNodeCore): void {
  const list = dest._onUnpipe;
  if (list.count === 0) return;
  const listeners = list.list.slice();
  for (const entry of listeners) {
    if (entry.once) list.remove(entry.id);
    const fn = entry.fn;
    fn(source);
  }
}

// An 'error' listener of the runtime (pipe's, end-of-stream's or pipeline's).
function __tsrNodeAddErrorHook(stream: __TsrNodeCore, hook: (error: Error) => void, once: boolean, prepend: boolean): number {
  return stream._onError.add(hook, once, prepend);
}

class __TsrNodeStream<R, W> extends __TsrNodeCore {
  _rOps: __TsrNodeOps<R>;
  _wOps: __TsrNodeOps<W>;
  _rBuf: __TsrNodeBuffer<R> = new __TsrNodeBuffer<R>();
  _wBuffered: __TsrNodeWriteRequest<W>[] = [];
  _wBufferedIndex: number = 0;
  _wWritecb: __TsrNodeCallback | null = null;
  _wOnFinished: __TsrNodeCallback[] = [];
  _wAfterWriteTickInfo: __TsrNodeAfterWriteTickInfo | null = null;
  // `state.onwrite`: the one callback `_write` gets.
  _wOnwrite: __TsrNodeCb<R, W> | null = null;
  _lastWriteResult: boolean = false;
  _onData: __TsrNodeListeners<(chunk: R) => void> = new __TsrNodeListeners<(chunk: R) => void>();

  // The hooks of the options object (`this._read = options.read`, ...).
  _optRead: ((self: __TsrNodeStream<R, W>, size: number) => void) | null;
  _optWrite: ((self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void) | null;
  _optFinal: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null;
  _optDestroy: ((self: __TsrNodeStream<R, W>, error: Error | null, callback: __TsrNodeCb<R, W>) => void) | null;
  _optConstruct: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null;
  _optTransform: ((self: __TsrNodeStream<R, W>, chunk: W, encoding: string, callback: __TsrNodeCb<R, W>) => void) | null;
  _optFlush: ((self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>) => void) | null;
  // `typeof this._final === 'function'` (a Transform's `final`, a Writable's option or override).
  _hasFinal: boolean;
  // A Transform's `_final` is not Transform's `final` (an option or override replaced it).
  _finalReplaced: boolean;
  // `typeof this._flush === 'function'`.
  _hasFlush: boolean;

  // ---- Transform ----
  // `kCallback`: the write callback waits for a read (it is `onwrite(null)`).
  _kCallback: boolean = false;
  // A replaced `_read` (ZlibBase's next pass waits for a read): runs once, then `_read`.
  _readHook: (() => void) | null = null;

  // ---- ZlibBase ----
  bytesWritten: number = 0;

  constructor(options: __TsrNodeOptions<R, W>) {
    super();
    const kind = options.kind;
    this._kind = kind;
    this._rOps = options.rOps;
    this._wOps = options.wOps;
    this._hasR = kind !== __TSR_KIND_WRITABLE;
    this._hasW = kind !== __TSR_KIND_READABLE;
    const isDuplex = kind === __TSR_KIND_DUPLEX || kind === __TSR_KIND_TRANSFORM;
    let readableHighWaterMark = options.readableHighWaterMark;
    let highWaterMark = options.highWaterMark;
    let writableHighWaterMark = options.writableHighWaterMark;
    if (kind === __TSR_KIND_TRANSFORM) {
      // A Transform with a readable high water mark of 0 buffers nothing on its writable side.
      const rHwm = __tsrNodeHighWaterMark(highWaterMark, readableHighWaterMark, 'readableHighWaterMark', true, options.rOps.objectMode);
      if (rHwm === 0) {
        highWaterMark = NaN;
        readableHighWaterMark = 0;
        if (Number.isNaN(writableHighWaterMark) || writableHighWaterMark === 0) writableHighWaterMark = 0;
      }
    }
    // ReadableState
    if (this._hasR) {
      if (options.rOps.objectMode) this._r |= __TSR_OBJECT_MODE;
      this._rHighWaterMark = __tsrNodeHighWaterMark(highWaterMark, readableHighWaterMark, 'readableHighWaterMark', isDuplex, options.rOps.objectMode);
      if (!options.emitClose) this._r &= ~__TSR_EMIT_CLOSE;
      if (!options.autoDestroy) this._r &= ~__TSR_AUTO_DESTROY;
    }
    // WritableState
    if (this._hasW) {
      if (options.wOps.objectMode) this._w |= __TSR_OBJECT_MODE;
      this._wHighWaterMark = __tsrNodeHighWaterMark(highWaterMark, writableHighWaterMark, 'writableHighWaterMark', isDuplex, options.wOps.objectMode);
      if (options.decodeStrings) this._w |= __TSR_W_DECODE_STRINGS;
      if (!options.emitClose) this._w &= ~__TSR_EMIT_CLOSE;
      if (!options.autoDestroy) this._w &= ~__TSR_AUTO_DESTROY;
      this._w |= __TSR_W_DEFAULT_UTF8;
      this._w |= __TSR_W_ALL_BUFFERS | __TSR_W_ALL_NOOP;
    }
    if (isDuplex) {
      this.allowHalfOpen = options.allowHalfOpen;
      if (!options.readable) {
        this._rReadable = false;
        this._r |= __TSR_R_ENDED | __TSR_R_END_EMITTED;
      }
      if (!options.writable) {
        this._wWritable = false;
        this._w |= __TSR_W_ENDING | __TSR_W_ENDED | __TSR_W_FINISHED;
      }
    }
    this._optRead = options.read;
    this._optWrite = options.write;
    this._optFinal = options.final;
    this._optDestroy = options.destroy;
    this._optConstruct = options.construct;
    this._optTransform = options.transform;
    this._optFlush = options.flush;
    this._hasFinal = kind === __TSR_KIND_TRANSFORM || options.final !== null || options.overridesFinal;
    this._finalReplaced = kind === __TSR_KIND_TRANSFORM && (options.final !== null || options.overridesFinal);
    this._hasFlush = options.flush !== null || options.overridesFlush;
    if (kind === __TSR_KIND_TRANSFORM) {
      // Transform: the readable side's sync guard is unset.
      this._r &= ~__TSR_R_SYNC;
    }
    if (options.hasConstruct) {
      // destroyImpl.construct: `__tsrNodeStarted` schedules the construct hook once the object
      // exists (the front end calls it on the new stream).
      if (this._hasR) this._r &= ~__TSR_CONSTRUCTED;
      if (this._hasW) this._w &= ~__TSR_CONSTRUCTED;
    }
  }

  // The callback of `_write`, one for the stream (`state.onwrite`).
  _onwriteCb(): __TsrNodeCb<R, W> {
    let cb = this._wOnwrite;
    if (cb === null) {
      cb = new __TsrNodeCb<R, W>(this, __TSR_CB_WRITE);
      this._wOnwrite = cb;
    }
    return cb;
  }

  // ---- the hooks (a subclass of the program overrides them) ----

  _read(size: number): void {
    if (this._kind === __TSR_KIND_TRANSFORM) {
      this._transformRead();
      return;
    }
    const fn = this._optRead;
    if (fn !== null) fn(this, size);
    else throw __tsrError_ERR_METHOD_NOT_IMPLEMENTED('_read()');
  }

  _write(chunk: W, encoding: string, callback: __TsrNodeCb<R, W>): void {
    if (this._kind === __TSR_KIND_TRANSFORM) {
      this._transformWrite(chunk, encoding, callback);
      return;
    }
    const fn = this._optWrite;
    if (fn !== null) fn(this, chunk, encoding, callback);
    else throw __tsrError_ERR_METHOD_NOT_IMPLEMENTED('_write()');
  }

  _final(callback: __TsrNodeCb<R, W>): void {
    const fn = this._optFinal;
    if (fn !== null) {
      fn(this, callback);
      return;
    }
    // Transform's `final(cb)`.
    this._transformFinal(callback);
  }

  _destroy(error: Error | null, callback: __TsrNodeCb<R, W>): void {
    const fn = this._optDestroy;
    if (fn !== null) fn(this, error, callback);
    else callback.failMaybe(error);
  }

  _construct(callback: __TsrNodeCb<R, W>): void {
    const fn = this._optConstruct;
    if (fn !== null) fn(this, callback);
  }

  _transform(chunk: W, encoding: string, callback: __TsrNodeCb<R, W>): void {
    const fn = this._optTransform;
    if (fn !== null) fn(this, chunk, encoding, callback);
    else throw __tsrError_ERR_METHOD_NOT_IMPLEMENTED('_transform()');
  }

  _flush(callback: __TsrNodeCb<R, W>): void {
    const fn = this._optFlush;
    if (fn !== null) fn(this, callback);
  }

  // ---- the public methods ----

  push(chunk: R | null): boolean {
    if (chunk === null) return this._pushNull();
    return this._pushChunk(chunk, false);
  }

  unshift(chunk: R | null): boolean {
    if (chunk === null) return this._pushNull();
    return this._pushChunk(chunk, true);
  }

  read(size?: number): R | null {
    return this._readN(size === undefined ? NaN : size);
  }

  write(chunk: W, callback?: (error: Error | null) => void): boolean {
    return this._writeChunk(chunk, __tsrNodeCallbackOf(callback)) === null && this._lastWriteResult;
  }

  end(chunk?: W, callback?: (error: Error | null) => void): this {
    if (chunk === undefined) this._end(false, null, __tsrNodeCallbackOf(callback));
    else this._end(true, chunk, __tsrNodeCallbackOf(callback));
    return this;
  }

  // `end(null, callback)`, `end(callback)`.
  _endWith(callback?: (error: Error | null) => void): this {
    this._end(false, null, __tsrNodeCallbackOf(callback));
    return this;
  }

  cork(): void {
    this._w |= __TSR_W_CORKED;
    this._wCorked++;
  }

  uncork(): void {
    if (this._wCorked !== 0) {
      this._wCorked--;
      if (this._wCorked === 0) this._w &= ~__TSR_W_CORKED;
      if ((this._w & __TSR_W_WRITING) === 0) this._clearBuffer();
    }
  }

  destroy(error?: Error): this {
    if (error === undefined) this._destroyWith(null);
    else this._destroyWith(error);
    return this;
  }

  pause(): this {
    this._pauseNow();
    return this;
  }

  resume(): this {
    this._resumeNow();
    return this;
  }

  pipe<Y>(dest: __TsrNodeStream<Y, R>): __TsrNodeStream<Y, R> {
    return __tsrNodePipe(this, dest, true);
  }

  _pipeWith<DW, Y>(dest: __TsrNodeStream<Y, DW>, doEnd: boolean, send: (chunk: R) => boolean): __TsrNodeStream<Y, DW> {
    return __tsrNodePipeWith<R, W, DW, Y>(this, dest, doEnd, send);
  }

  // `pipe(dest, { end: false })`.
  _pipeNoEnd<Y>(dest: __TsrNodeStream<Y, R>): __TsrNodeStream<Y, R> {
    return __tsrNodePipe(this, dest, false);
  }

  unpipe(): this {
    this._unpipeFrom(null);
    return this;
  }

  _unpipeOne(dest: __TsrNodeCore): this {
    this._unpipeFrom(dest);
    return this;
  }

  // ZlibBase's `close(callback)`: `finished(this, callback)`, then `destroy()`.
  close(callback?: (error: Error | undefined) => void): void {
    if (callback !== undefined) __tsrNodeFinished(this, callback);
    this._destroyWith(null);
  }

  // ---- events ----

  _on_data(listener: (chunk: R) => void, once: boolean): this {
    this._addData(listener, once);
    return this;
  }
  _on_readable(listener: () => void, once: boolean): this {
    this._onReadable.add(listener, once, false);
    this._readableListening();
    return this;
  }
  _on_error(listener: (error: Error) => void, once: boolean): this {
    this._onError.add(listener, once, false);
    return this;
  }
  _on_end(listener: () => void, once: boolean): this {
    this._onEnd.add(listener, once, false);
    return this;
  }
  _on_finish(listener: () => void, once: boolean): this {
    this._onFinish.add(listener, once, false);
    return this;
  }
  _on_close(listener: () => void, once: boolean): this {
    this._onClose.add(listener, once, false);
    return this;
  }
  _on_drain(listener: () => void, once: boolean): this {
    this._onDrain.add(listener, once, false);
    return this;
  }
  _on_pause(listener: () => void, once: boolean): this {
    this._onPause.add(listener, once, false);
    return this;
  }
  _on_resume(listener: () => void, once: boolean): this {
    this._onResume.add(listener, once, false);
    return this;
  }
  _on_prefinish(listener: () => void, once: boolean): this {
    this._onPrefinish.add(listener, once, false);
    return this;
  }

  // ---- Core's operations ----

  _destroyWith(err: Error | null): void {
    if (this._hasW) {
      // `Writable.prototype.destroy` (a Duplex's too).
      if ((this._w & (__TSR_W_BUFFERED | __TSR_W_ON_FINISHED)) !== 0 && (this._w & __TSR_DESTROYED) === 0) {
        const stream = this;
        process.nextTick(() => stream._errorBuffer());
      }
    }
    this._destroyImpl(err);
  }

  _endNow(): void {
    this._end(false, null, null);
  }

  // ---- readable.js ----

  // `Readable.prototype.on('data', fn)`.
  _addData(listener: (chunk: R) => void, once: boolean): number {
    const id = this._onData.add(listener, once, false);
    this._r |= __TSR_R_DATA_LISTENING;
    if (this._onReadable.count > 0) this._r |= __TSR_R_READABLE_LISTENING;
    if ((this._r & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) !== __TSR_R_HAS_FLOWING) this._resumeNow();
    return id;
  }

  _removeData(id: number): void {
    this._onData.remove(id);
    if (this._onData.count === 0) this._r &= ~__TSR_R_DATA_LISTENING;
  }

  // `Readable.prototype.on('readable', fn)`.
  _readableListening(): void {
    const state = this._r;
    if ((state & (__TSR_R_END_EMITTED | __TSR_R_READABLE_LISTENING)) === 0) {
      this._r |= __TSR_R_READABLE_LISTENING | __TSR_R_NEED_READABLE | __TSR_R_HAS_FLOWING;
      this._r &= ~(__TSR_R_FLOWING | __TSR_R_EMITTED_READABLE);
      if (this._rLength !== 0) {
        this._emitReadable();
      } else if ((this._r & __TSR_R_READING) === 0) {
        const stream = this;
        process.nextTick(() => {
          stream._readN(0);
        });
      }
    }
  }

  // `updateReadableListening(self)`.
  _updateReadableListening(): void {
    if (this._onReadable.count > 0) this._r |= __TSR_R_READABLE_LISTENING;
    else this._r &= ~__TSR_R_READABLE_LISTENING;
    if ((this._r & (__TSR_R_HAS_PAUSED | __TSR_R_PAUSED | __TSR_R_RESUME_SCHEDULED)) === (__TSR_R_HAS_PAUSED | __TSR_R_RESUME_SCHEDULED)) {
      this._r |= __TSR_R_HAS_FLOWING | __TSR_R_FLOWING;
    } else if ((this._r & __TSR_R_DATA_LISTENING) !== 0) {
      this._resumeNow();
    } else if ((this._r & __TSR_R_READABLE_LISTENING) === 0) {
      this._r &= ~(__TSR_R_HAS_FLOWING | __TSR_R_FLOWING);
    }
  }

  _emitData(chunk: R): void {
    const list = this._onData;
    if (list.count === 0) return;
    const listeners = list.list.slice();
    for (const entry of listeners) {
      if (entry.once) {
        list.remove(entry.id);
        if (list.count === 0) this._r &= ~__TSR_R_DATA_LISTENING;
      }
      const fn = entry.fn;
      fn(chunk);
    }
  }

  // `stream.emit('readable')`: a `once` listener is removed through Readable's
  // `removeListener`, which updates the listening state in a later tick.
  _emitReadableEvent(): void {
    const list = this._onReadable;
    if (list.count === 0) return;
    const listeners = list.list.slice();
    for (const entry of listeners) {
      if (entry.once) {
        list.remove(entry.id);
        const stream = this;
        process.nextTick(() => stream._updateReadableListening());
      }
      const fn = entry.fn;
      fn();
    }
  }

  _pushNull(): boolean {
    this._r &= ~__TSR_R_READING;
    this._onEofChunk();
    return false;
  }

  // `readableAddChunkPush...` and `readableAddChunkUnshift...` with a chunk.
  _pushChunk(chunk: R, unshift: boolean): boolean {
    if ((this._r & __TSR_OBJECT_MODE) === 0 && this._rOps.len(chunk) <= 0) {
      if (unshift) return this._canPushMore();
      this._r &= ~__TSR_R_READING;
      this._maybeReadMore();
      return this._canPushMore();
    }
    if (unshift) {
      if ((this._r & __TSR_R_END_EMITTED) !== 0) this._errorOrDestroy(__tsrError_ERR_STREAM_UNSHIFT_AFTER_END_EVENT(), false);
      else if ((this._r & (__TSR_DESTROYED | __TSR_ERRORED)) !== 0) return false;
      else this._addChunk(chunk, true);
      return this._canPushMore();
    }
    if ((this._r & __TSR_R_ENDED) !== 0) {
      this._errorOrDestroy(__tsrError_ERR_STREAM_PUSH_AFTER_EOF(), false);
      return false;
    }
    if ((this._r & (__TSR_DESTROYED | __TSR_ERRORED)) !== 0) return false;
    this._r &= ~__TSR_R_READING;
    this._addChunk(chunk, false);
    return this._canPushMore();
  }

  _canPushMore(): boolean {
    return (this._r & __TSR_R_ENDED) === 0 && (this._rLength < this._rHighWaterMark || this._rLength === 0);
  }

  _clearAwaitDrain(): void {
    // (`awaitDrainWriters.clear()` for a set, `= null` otherwise.)
    this._rAwaitDrain = [];
  }

  _addChunk(chunk: R, addToFront: boolean): void {
    if ((this._r & (__TSR_R_FLOWING | __TSR_R_SYNC | __TSR_R_DATA_LISTENING)) === (__TSR_R_FLOWING | __TSR_R_DATA_LISTENING)
        && this._rLength === 0) {
      this._clearAwaitDrain();
      this._r |= __TSR_R_DATA_EMITTED;
      this._emitData(chunk);
    } else {
      this._rLength += (this._r & __TSR_OBJECT_MODE) !== 0 ? 1 : this._rOps.len(chunk);
      if (addToFront) {
        const buffer = this._rBuf;
        if (buffer.index > 0) {
          buffer.index--;
          buffer.list = __tsrNodeReplaced(buffer.list, buffer.index, chunk);
        } else {
          const list: R[] = [chunk];
          for (const other of buffer.list) list.push(other);
          buffer.list = list;
        }
      } else {
        this._rBuf.list.push(chunk);
      }
      if ((this._r & __TSR_R_NEED_READABLE) !== 0) this._emitReadable();
    }
    this._maybeReadMore();
  }

  _howMuchToRead(n: number): number {
    if (n <= 0 || (this._rLength === 0 && (this._r & __TSR_R_ENDED) !== 0)) return 0;
    if ((this._r & __TSR_OBJECT_MODE) !== 0) return 1;
    if (Number.isNaN(n)) {
      // Only flow one buffer at a time.
      if ((this._r & __TSR_R_FLOWING) !== 0 && this._rLength !== 0) return this._rOps.len(this._rBuf.list[this._rBuf.index]!);
      return this._rLength;
    }
    if (n <= this._rLength) return n;
    return (this._r & __TSR_R_ENDED) !== 0 ? this._rLength : 0;
  }

  // `Readable.prototype.read(n)` (NaN: `read()`).
  _readN(nIn: number): R | null {
    let n = nIn;
    if (!Number.isNaN(n) && !Number.isInteger(n)) n = Math.trunc(n);
    const nOrig = n;
    if (n > this._rHighWaterMark) this._rHighWaterMark = __tsrNodeNewHighWaterMark(n);
    if (n !== 0) this._r &= ~__TSR_R_EMITTED_READABLE;
    if (n === 0 && (this._r & __TSR_R_NEED_READABLE) !== 0
        && ((this._rHighWaterMark !== 0 ? this._rLength >= this._rHighWaterMark : this._rLength > 0)
          || (this._r & __TSR_R_ENDED) !== 0)) {
      if (this._rLength === 0 && (this._r & __TSR_R_ENDED) !== 0) this._endReadable();
      else this._emitReadable();
      return null;
    }
    n = this._howMuchToRead(n);
    if (n === 0 && (this._r & __TSR_R_ENDED) !== 0) {
      if (this._rLength === 0) this._endReadable();
      return null;
    }
    let doRead = (this._r & __TSR_R_NEED_READABLE) !== 0;
    if (this._rLength === 0 || this._rLength - n < this._rHighWaterMark) doRead = true;
    if ((this._r & (__TSR_R_READING | __TSR_R_ENDED | __TSR_DESTROYED | __TSR_ERRORED | __TSR_CONSTRUCTED)) === __TSR_CONSTRUCTED
        && doRead) {
      this._r |= __TSR_R_READING | __TSR_R_SYNC;
      if (this._rLength === 0) this._r |= __TSR_R_NEED_READABLE;
      try {
        const hook = this._readHook;
        if (hook !== null) {
          this._readHook = null;
          hook();
        }
        this._read(this._rHighWaterMark);
      } catch (thrown) {
        this._errorOrDestroy((thrown instanceof Error ? thrown : __tsrNodeNotError()), false);
      }
      this._r &= ~__TSR_R_SYNC;
      if ((this._r & __TSR_R_READING) === 0) n = this._howMuchToRead(nOrig);
    }
    let ret: R | null = null;
    let got = false;
    if (n > 0 && this._rLength !== 0) {
      got = true;
      if ((this._r & __TSR_OBJECT_MODE) !== 0) ret = __tsrNodeTakeObject(this._rBuf);
      else ret = this._rOps.take(this._rBuf, n, this._rLength);
    }
    if (!got) {
      if (this._rLength <= this._rHighWaterMark) this._r |= __TSR_R_NEED_READABLE;
      n = 0;
    } else {
      this._rLength -= n;
      this._clearAwaitDrain();
    }
    if (this._rLength === 0) {
      if ((this._r & __TSR_R_ENDED) === 0) this._r |= __TSR_R_NEED_READABLE;
      if (nOrig !== n && (this._r & __TSR_R_ENDED) !== 0) this._endReadable();
    }
    if (got && ret !== null && (this._r & (__TSR_ERROR_EMITTED | __TSR_CLOSE_EMITTED)) === 0) {
      this._r |= __TSR_R_DATA_EMITTED;
      this._emitData(ret);
    }
    return ret;
  }

  _onEofChunk(): void {
    if ((this._r & __TSR_R_ENDED) !== 0) return;
    this._r |= __TSR_R_ENDED;
    if ((this._r & __TSR_R_SYNC) !== 0) {
      this._emitReadable();
    } else {
      this._r &= ~__TSR_R_NEED_READABLE;
      this._r |= __TSR_R_EMITTED_READABLE;
      this._emitReadableNow();
    }
  }

  _emitReadable(): void {
    this._r &= ~__TSR_R_NEED_READABLE;
    if ((this._r & __TSR_R_EMITTED_READABLE) === 0) {
      this._r |= __TSR_R_EMITTED_READABLE;
      const stream = this;
      process.nextTick(() => stream._emitReadableNow());
    }
  }

  // `emitReadable_`.
  _emitReadableNow(): void {
    if ((this._r & (__TSR_DESTROYED | __TSR_ERRORED)) === 0 && (this._rLength !== 0 || (this._r & __TSR_R_ENDED) !== 0)) {
      this._emitReadableEvent();
      this._r &= ~__TSR_R_EMITTED_READABLE;
    }
    if ((this._r & (__TSR_R_FLOWING | __TSR_R_ENDED)) === 0 && this._rLength <= this._rHighWaterMark) {
      this._r |= __TSR_R_NEED_READABLE;
    }
    this._flow();
  }

  _maybeReadMore(): void {
    if ((this._r & (__TSR_R_READING_MORE | __TSR_R_READING | __TSR_CONSTRUCTED)) === __TSR_CONSTRUCTED) {
      this._r |= __TSR_R_READING_MORE;
      const stream = this;
      process.nextTick(() => stream._maybeReadMoreNow());
    }
  }

  _maybeReadMoreNow(): void {
    while ((this._r & (__TSR_R_READING | __TSR_R_ENDED)) === 0
        && (this._rLength < this._rHighWaterMark || ((this._r & __TSR_R_FLOWING) !== 0 && this._rLength === 0))) {
      const len = this._rLength;
      this._readN(0);
      if (len === this._rLength) break;
    }
    this._r &= ~__TSR_R_READING_MORE;
  }

  _resumeNow(): void {
    if ((this._r & __TSR_R_FLOWING) === 0) {
      this._r |= __TSR_R_HAS_FLOWING;
      if ((this._r & __TSR_R_READABLE_LISTENING) === 0) this._r |= __TSR_R_FLOWING;
      else this._r &= ~__TSR_R_FLOWING;
      if ((this._r & __TSR_R_RESUME_SCHEDULED) === 0) {
        this._r |= __TSR_R_RESUME_SCHEDULED;
        const stream = this;
        process.nextTick(() => stream._resumeScheduled());
      }
    }
    this._r |= __TSR_R_HAS_PAUSED;
    this._r &= ~__TSR_R_PAUSED;
  }

  // `resume_`.
  _resumeScheduled(): void {
    if ((this._r & __TSR_R_READING) === 0) this._readN(0);
    this._r &= ~__TSR_R_RESUME_SCHEDULED;
    __tsrNodeEmitVoid(this._onResume);
    this._flow();
    if ((this._r & (__TSR_R_FLOWING | __TSR_R_READING)) === __TSR_R_FLOWING) this._readN(0);
  }

  _flow(): void {
    while ((this._r & __TSR_R_FLOWING) !== 0 && this._readN(NaN) !== null);
  }

  _endReadable(): void {
    if ((this._r & __TSR_R_END_EMITTED) === 0) {
      this._r |= __TSR_R_ENDED;
      const stream = this;
      process.nextTick(() => stream._endReadableNT());
    }
  }

  _endReadableNT(): void {
    if ((this._r & (__TSR_ERRORED | __TSR_CLOSE_EMITTED | __TSR_R_END_EMITTED)) === 0 && this._rLength === 0) {
      this._r |= __TSR_R_END_EMITTED;
      __tsrNodeEmitVoid(this._onEnd);
      if (this.writable && !this.allowHalfOpen) {
        const stream = this;
        process.nextTick(() => {
          // `endWritableNT`.
          if (stream.writable && !stream.writableEnded && !stream.destroyed) stream._endNow();
        });
      } else if ((this._r & __TSR_AUTO_DESTROY) !== 0) {
        // A duplex stream is destroyed once its writable side has finished too.
        const autoDestroy = !this._hasW
          || ((this._w & __TSR_AUTO_DESTROY) !== 0 && ((this._w & __TSR_W_FINISHED) !== 0 || !this._wWritable));
        if (autoDestroy) this._destroyWith(null);
      }
    }
  }

  // ---- writable.js ----

  // `_write(stream, chunk, encoding, cb)`: null, or the error of a write after the end.
  _writeChunk(chunk: W, cb: __TsrNodeCallback | null): Error | null {
    let err: Error | null = null;
    if ((this._w & __TSR_W_ENDING) !== 0) err = __tsrError_ERR_STREAM_WRITE_AFTER_END();
    else if ((this._w & __TSR_DESTROYED) !== 0) err = __tsrError_ERR_STREAM_DESTROYED('write');
    if (err !== null) {
      const error = err;
      if (cb !== null) {
        const callback = cb;
        process.nextTick(() => callback.call(error));
      }
      this._errorOrDestroy(error, true);
      this._lastWriteResult = false;
      return error;
    }
    this._wPendingcb++;
    this._lastWriteResult = this._writeOrBuffer(chunk, (this._w & __TSR_OBJECT_MODE) !== 0 ? '' : 'buffer', cb);
    return null;
  }

  _writeOrBuffer(chunk: W, encoding: string, callback: __TsrNodeCallback | null): boolean {
    const len = (this._w & __TSR_OBJECT_MODE) !== 0 ? 1 : this._wOps.len(chunk);
    this._wLength += len;
    if ((this._w & (__TSR_W_WRITING | __TSR_ERRORED | __TSR_W_CORKED | __TSR_CONSTRUCTED)) !== __TSR_CONSTRUCTED) {
      if ((this._w & __TSR_W_BUFFERED) === 0) {
        this._w |= __TSR_W_BUFFERED;
        this._wBuffered = [];
      }
      this._wBuffered.push(new __TsrNodeWriteRequest<W>(chunk, encoding, callback));
      if ((this._w & __TSR_W_ALL_BUFFERS) !== 0 && encoding !== 'buffer') this._w &= ~__TSR_W_ALL_BUFFERS;
      if ((this._w & __TSR_W_ALL_NOOP) !== 0 && callback !== null) this._w &= ~__TSR_W_ALL_NOOP;
    } else {
      this._wWritelen = len;
      this._wWritecb = callback;
      this._w |= __TSR_W_WRITING | __TSR_W_SYNC | __TSR_W_EXPECT_WRITE_CB;
      this._write(chunk, encoding, this._onwriteCb());
      this._w &= ~__TSR_W_SYNC;
    }
    const ret = this._wLength < this._wHighWaterMark || this._wLength === 0;
    if (!ret) this._w |= __TSR_W_NEED_DRAIN;
    return ret && (this._w & (__TSR_DESTROYED | __TSR_ERRORED)) === 0;
  }

  _doWrite(len: number, chunk: W, encoding: string, cb: __TsrNodeCallback | null): void {
    this._wWritelen = len;
    this._wWritecb = cb;
    this._w |= __TSR_W_WRITING | __TSR_W_SYNC | __TSR_W_EXPECT_WRITE_CB;
    if ((this._w & __TSR_DESTROYED) !== 0) this._onwrite(__tsrError_ERR_STREAM_DESTROYED('write'));
    else this._write(chunk, encoding, this._onwriteCb());
    this._w &= ~__TSR_W_SYNC;
  }

  _onwriteError(er: Error, cb: __TsrNodeCallback | null): void {
    --this._wPendingcb;
    if (cb !== null) cb.call(er);
    this._errorBuffer();
    this._errorOrDestroy(er, false);
  }

  // `state.onwrite(er)`.
  _onwrite(er: Error | null): void {
    if ((this._w & __TSR_W_EXPECT_WRITE_CB) === 0) {
      this._errorOrDestroy(__tsrError_ERR_MULTIPLE_CALLBACK(), false);
      return;
    }
    const sync = (this._w & __TSR_W_SYNC) !== 0;
    const cb = this._wWritecb;
    this._wWritecb = null;
    this._w &= ~(__TSR_W_WRITING | __TSR_W_EXPECT_WRITE_CB);
    this._wLength -= this._wWritelen;
    this._wWritelen = 0;
    if (er !== null) {
      const error = er;
      if ((this._w & __TSR_ERRORED) === 0) {
        this._wErrored = error;
        this._w |= __TSR_ERRORED;
      }
      if (this._hasR && (this._r & __TSR_ERRORED) === 0) {
        this._rErrored = error;
        this._r |= __TSR_ERRORED;
      }
      if (sync) {
        const stream = this;
        process.nextTick(() => stream._onwriteError(error, cb));
      } else {
        this._onwriteError(error, cb);
      }
    } else {
      if ((this._w & __TSR_W_BUFFERED) !== 0) this._clearBuffer();
      if (sync) {
        const needDrain = (this._w & __TSR_W_NEED_DRAIN) !== 0 && this._wLength === 0;
        // (Node.js tests `state & kDestroyed !== 0`, which is the object mode bit.)
        const needTick = needDrain || (this._w & __TSR_OBJECT_MODE) !== 0 || cb !== null;
        if (cb === null) {
          if ((this._w & __TSR_W_AFTER_WRITE_PENDING) === 0 && needTick) {
            const stream = this;
            process.nextTick(() => stream._afterWrite(1, null));
            this._w |= __TSR_W_AFTER_WRITE_PENDING;
          } else {
            this._wPendingcb--;
            if ((this._w & __TSR_W_ENDING) !== 0) this._finishMaybe(true);
          }
        } else {
          // (Each write's callback is its own function: the front end requires a function
          // expression, so two writes never share one, which Node.js counts in one tick.)
          if (needTick) {
            const next = new __TsrNodeAfterWriteTickInfo(1, cb);
            this._wAfterWriteTickInfo = next;
            const stream = this;
            process.nextTick(() => {
              // afterWriteTick
              stream._w &= ~__TSR_W_AFTER_WRITE_TICK_INFO;
              stream._wAfterWriteTickInfo = null;
              stream._afterWrite(next.count, next.cb);
            });
            this._w |= __TSR_W_AFTER_WRITE_PENDING | __TSR_W_AFTER_WRITE_TICK_INFO;
          } else {
            this._wPendingcb--;
            if ((this._w & __TSR_W_ENDING) !== 0) this._finishMaybe(true);
          }
        }
      } else {
        this._afterWrite(1, cb);
      }
    }
  }

  _afterWrite(count: number, cb: __TsrNodeCallback | null): void {
    this._w &= ~__TSR_W_AFTER_WRITE_PENDING;
    const needDrain = (this._w & (__TSR_W_ENDING | __TSR_W_NEED_DRAIN | __TSR_DESTROYED)) === __TSR_W_NEED_DRAIN && this._wLength === 0;
    if (needDrain) {
      this._w &= ~__TSR_W_NEED_DRAIN;
      __tsrNodeEmitVoid(this._onDrain);
    }
    let left = count;
    while (left-- > 0) {
      this._wPendingcb--;
      if (cb !== null) cb.call(null);
    }
    if ((this._w & __TSR_DESTROYED) !== 0) this._errorBuffer();
    if ((this._w & __TSR_W_ENDING) !== 0) this._finishMaybe(true);
  }

  _errorBuffer(): void {
    if ((this._w & __TSR_W_WRITING) !== 0) return;
    if ((this._w & __TSR_W_BUFFERED) !== 0) {
      for (let n = this._wBufferedIndex; n < this._wBuffered.length; ++n) {
        const request = this._wBuffered[n]!;
        this._wLength -= (this._w & __TSR_OBJECT_MODE) !== 0 ? 1 : this._wOps.len(request.chunk);
        const callback = request.callback;
        const errored = this._wErrored;
        if (callback !== null) callback.call(errored !== null ? errored : __tsrError_ERR_STREAM_DESTROYED('write'));
      }
    }
    const errored = this._wErrored;
    this._callFinishedCallbacks(errored !== null ? errored : __tsrError_ERR_STREAM_DESTROYED('end'));
    this._resetBuffer();
  }

  _resetBuffer(): void {
    this._wBuffered = [];
    this._wBufferedIndex = 0;
    this._w |= __TSR_W_ALL_BUFFERS | __TSR_W_ALL_NOOP;
    this._w &= ~__TSR_W_BUFFERED;
  }

  _clearBuffer(): void {
    if ((this._w & (__TSR_DESTROYED | __TSR_W_BUFFER_PROCESSING | __TSR_W_CORKED | __TSR_W_BUFFERED | __TSR_CONSTRUCTED))
        !== (__TSR_W_BUFFERED | __TSR_CONSTRUCTED)) return;
    const objectMode = (this._w & __TSR_OBJECT_MODE) !== 0;
    const buffered = this._wBuffered;
    const bufferedIndex = this._wBufferedIndex;
    const bufferedLength = buffered.length - bufferedIndex;
    if (bufferedLength === 0) return;
    let i = bufferedIndex;
    this._w |= __TSR_W_BUFFER_PROCESSING;
    do {
      const request = buffered[i++]!;
      const len = objectMode ? 1 : this._wOps.len(request.chunk);
      this._doWrite(len, request.chunk, request.encoding, request.callback);
    } while (i < buffered.length && (this._w & __TSR_W_WRITING) === 0);
    if (i === buffered.length) {
      this._resetBuffer();
    } else if (i > 256) {
      this._wBuffered = buffered.slice(i);
      this._wBufferedIndex = 0;
    } else {
      this._wBufferedIndex = i;
    }
    this._w &= ~__TSR_W_BUFFER_PROCESSING;
  }

  // `end(chunk, cb)` (`hasChunk`: a chunk was given).
  _end(hasChunk: boolean, chunk: W | null, cb: __TsrNodeCallback | null): void {
    let err: Error | null = null;
    if (hasChunk && chunk !== null) err = this._writeChunk(chunk, null);
    if ((this._w & __TSR_W_CORKED) !== 0) {
      this._wCorked = 1;
      this.uncork();
    }
    if (err !== null) {
      // (The write's error.)
    } else if ((this._w & (__TSR_W_ENDING | __TSR_ERRORED)) === 0) {
      this._w |= __TSR_W_ENDING;
      this._finishMaybe(true);
      this._w |= __TSR_W_ENDED;
    } else if ((this._w & __TSR_W_FINISHED) !== 0) {
      err = __tsrError_ERR_STREAM_ALREADY_FINISHED('end');
    } else if ((this._w & __TSR_DESTROYED) !== 0) {
      err = __tsrError_ERR_STREAM_DESTROYED('end');
    }
    if (cb !== null) {
      const callback = cb;
      const errored = this._wErrored;
      if (err !== null) {
        const error = err;
        process.nextTick(() => callback.call(error));
      } else if ((this._w & __TSR_ERRORED) !== 0 && errored !== null) {
        process.nextTick(() => callback.call(errored));
      } else if ((this._w & __TSR_W_FINISHED) !== 0) {
        process.nextTick(() => callback.call(null));
      } else {
        this._w |= __TSR_W_ON_FINISHED;
        this._wOnFinished.push(callback);
      }
    }
  }

  _needFinish(): boolean {
    return (this._w & (__TSR_W_ENDING | __TSR_DESTROYED | __TSR_CONSTRUCTED | __TSR_W_FINISHED | __TSR_W_WRITING
      | __TSR_ERROR_EMITTED | __TSR_CLOSE_EMITTED | __TSR_ERRORED | __TSR_W_BUFFERED)) === (__TSR_W_ENDING | __TSR_CONSTRUCTED)
      && this._wLength === 0;
  }

  // `onFinish(err)` of `callFinal`.
  _onFinalDone(err: Error | null): void {
    if ((this._w & __TSR_W_PREFINISHED) !== 0) {
      this._errorOrDestroy(err !== null ? err : __tsrError_ERR_MULTIPLE_CALLBACK(), false);
      return;
    }
    this._wPendingcb--;
    if (err !== null) {
      this._callFinishedCallbacks(err);
      this._errorOrDestroy(err, (this._w & __TSR_W_SYNC) !== 0);
    } else if (this._needFinish()) {
      this._w |= __TSR_W_PREFINISHED;
      this._emitPrefinish();
      this._wPendingcb++;
      const stream = this;
      process.nextTick(() => stream._finish());
    }
  }

  // `stream.emit('prefinish')`: Transform's listener first (it was added by its constructor).
  _emitPrefinish(): void {
    if (this._kind === __TSR_KIND_TRANSFORM && this._finalReplaced) this._transformFinal(null);
    __tsrNodeEmitVoid(this._onPrefinish);
  }

  _prefinish(): void {
    if ((this._w & (__TSR_W_PREFINISHED | __TSR_W_FINAL_CALLED)) !== 0) return;
    if (this._hasFinal && (this._w & __TSR_DESTROYED) === 0) {
      this._w |= __TSR_W_FINAL_CALLED | __TSR_W_SYNC;
      this._wPendingcb++;
      try {
        this._final(new __TsrNodeCb<R, W>(this, __TSR_CB_FINAL));
      } catch (thrown) {
        this._onFinalDone(thrown instanceof Error ? thrown : __tsrNodeNotError());
      }
      this._w &= ~__TSR_W_SYNC;
    } else {
      this._w |= __TSR_W_FINAL_CALLED | __TSR_W_PREFINISHED;
      this._emitPrefinish();
    }
  }

  _finishMaybe(sync: boolean): void {
    if (this._needFinish()) {
      this._prefinish();
      if (this._wPendingcb === 0) {
        if (sync) {
          this._wPendingcb++;
          const stream = this;
          process.nextTick(() => {
            if (stream._needFinish()) stream._finish();
            else stream._wPendingcb--;
          });
        } else if (this._needFinish()) {
          this._wPendingcb++;
          this._finish();
        }
      }
    }
  }

  _finish(): void {
    this._wPendingcb--;
    this._w |= __TSR_W_FINISHED;
    this._callFinishedCallbacks(null);
    __tsrNodeEmitVoid(this._onFinish);
    if ((this._w & __TSR_AUTO_DESTROY) !== 0) {
      const autoDestroy = !this._hasR
        || ((this._r & __TSR_AUTO_DESTROY) !== 0 && ((this._r & __TSR_R_END_EMITTED) !== 0 || !this._rReadable));
      if (autoDestroy) this._destroyWith(null);
    }
  }

  _callFinishedCallbacks(err: Error | null): void {
    if ((this._w & __TSR_W_ON_FINISHED) === 0) return;
    const callbacks = this._wOnFinished.slice();
    this._wOnFinished = [];
    this._w &= ~__TSR_W_ON_FINISHED;
    for (let i = 0; i < callbacks.length; i++) {
      callbacks[i]!.call(err);
    }
  }

  // ---- destroy.js ----

  // `destroy(err)` of destroy.js.
  _destroyImpl(err: Error | null): void {
    if ((this._hasW && (this._w & __TSR_DESTROYED) !== 0) || (this._hasR && (this._r & __TSR_DESTROYED) !== 0)) return;
    this._checkError(err);
    if (this._hasW) this._w |= __TSR_DESTROYED;
    if (this._hasR) this._r |= __TSR_DESTROYED;
    const s = this._hasW ? this._w : this._r;
    if ((s & __TSR_CONSTRUCTED) === 0) {
      // `once(kDestroy, ...)`: destroyed once `_construct` calls back.
      this._destroyPending = true;
      this._destroyPendingError = err;
    } else {
      this._destroyNow(err);
    }
  }

  // `_destroy(self, err, cb)`.
  _destroyNow(err: Error | null): void {
    const cb = new __TsrNodeCb<R, W>(this, __TSR_CB_DESTROY);
    try {
      this._destroy(err, cb);
    } catch (thrown) {
      this._onDestroy(cb, (thrown instanceof Error ? thrown : __tsrNodeNotError()));
    }
  }

  _onDestroy(cb: __TsrNodeCb<R, W>, err: Error | null): void {
    if (cb.called) return;
    cb.called = true;
    this._checkError(err);
    if (this._hasW) this._w |= __TSR_CLOSED;
    if (this._hasR) this._r |= __TSR_CLOSED;
    const stream = this;
    if (err !== null) {
      const error = err;
      process.nextTick(() => {
        stream._emitErrorNT(error);
        stream._emitCloseNT();
      });
    } else {
      process.nextTick(() => stream._emitCloseNT());
    }
  }

  // `construct(stream, cb)`.

  _constructNT(): void {
    const cb = new __TsrNodeCb<R, W>(this, __TSR_CB_CONSTRUCT);
    try {
      this._construct(cb);
    } catch (thrown) {
      const error = (thrown instanceof Error ? thrown : __tsrNodeNotError());
      const stream = this;
      process.nextTick(() => stream._onConstruct(cb, error));
    }
  }

  _onConstruct(cb: __TsrNodeCb<R, W>, err: Error | null): void {
    if (cb.called) {
      this._errorOrDestroy(err !== null ? err : __tsrError_ERR_MULTIPLE_CALLBACK(), false);
      return;
    }
    cb.called = true;
    if (this._hasR) this._r |= __TSR_CONSTRUCTED;
    if (this._hasW) this._w |= __TSR_CONSTRUCTED;
    const destroyed = this._hasW ? (this._w & __TSR_DESTROYED) !== 0 : (this._r & __TSR_DESTROYED) !== 0;
    if (destroyed) {
      // `emit(kDestroy, err)`.
      if (this._destroyPending) {
        this._destroyPending = false;
        this._destroyNow(__tsrNodeAggregate(err, this._destroyPendingError));
      }
    } else if (err !== null) {
      this._errorOrDestroy(err, true);
    } else {
      // `emit(kConstruct)`: the readable side's `onConstructed`, then the writable side's.
      if (this._hasR && (this._r & __TSR_R_NEED_READABLE) !== 0) this._maybeReadMore();
      if (this._hasW) {
        if ((this._w & __TSR_W_WRITING) === 0) this._clearBuffer();
        if ((this._w & __TSR_W_ENDING) !== 0) this._finishMaybe(false);
      }
    }
  }

  // ---- transform.js ----

  // Transform's `final(cb)` (`cb` null: called from its 'prefinish' listener).
  _transformFinal(cb: __TsrNodeCb<R, W> | null): void {
    if (this._hasFlush && !this.destroyed) {
      const flush = new __TsrNodeCb<R, W>(this, cb === null ? __TSR_CB_FLUSH : __TSR_CB_FLUSH_FINAL);
      this._flushCb = cb;
      this._flush(flush);
    } else {
      this.push(null);
      if (cb !== null) cb.ok();
    }
  }
  // The `cb` of the `final` running `_flush`.
  _flushCb: __TsrNodeCb<R, W> | null = null;

  // The callback `_flush` gets.
  _flushDone(flush: __TsrNodeCb<R, W>, er: Error | null, hasData: boolean, data: R | null): void {
    const cb = flush.kind === __TSR_CB_FLUSH_FINAL ? this._flushCb : null;
    if (er !== null) {
      if (cb !== null) cb.fail(er);
      else this._destroyWith(er);
      return;
    }
    if (hasData && data !== null) this.push(data);
    this.push(null);
    if (cb !== null) cb.ok();
  }

  // `Transform.prototype._write`.
  _transformWrite(chunk: W, encoding: string, callback: __TsrNodeCb<R, W>): void {
    const cb = new __TsrNodeCb<R, W>(this, __TSR_CB_TRANSFORM);
    cb.length = this._rLength;
    this._transform(chunk, encoding, cb);
  }

  // The callback `_transform` gets.
  _transformDone(cb: __TsrNodeCb<R, W>, err: Error | null, hasData: boolean, val: R | null): void {
    if (err !== null) {
      this._onwrite(err);
      return;
    }
    if (hasData && val !== null) this.push(val);
    if ((this._r & __TSR_R_ENDED) !== 0) {
      const stream = this;
      process.nextTick(() => stream._onwrite(null));
    } else if ((this._w & __TSR_W_ENDED) !== 0 || cb.length === this._rLength || this._rLength < this._rHighWaterMark) {
      this._onwrite(null);
    } else {
      this._kCallback = true;
    }
  }

  // `Transform.prototype._read`.
  _transformRead(): void {
    if (this._kCallback) {
      this._kCallback = false;
      this._onwrite(null);
    }
  }
}

// Don't raise the hwm > 1GB.
function __tsrNodePlainCallback(callback: () => void): (error: Error | null) => void {
  return (_error: Error | null): void => callback();
}

// A new stream with a construct hook: destroyImpl.construct's `process.nextTick(constructNT)`.
function __tsrNodeStarted<S extends __TsrNodeCore>(stream: S): S {
  process.nextTick((): void => stream._constructNT());
  return stream;
}

function __tsrNodeNewHighWaterMark(size: number): number {
  if (size > 0x40000000) {
    throw new RangeError(`The value of "size" is out of range. It must be <= 1GiB. Received ${__tsrNodeSeparated(size)}`);
  }
  // The next highest power of 2.
  let n = size - 1;
  n |= n >>> 1;
  n |= n >>> 2;
  n |= n >>> 4;
  n |= n >>> 8;
  n |= n >>> 16;
  n++;
  return n;
}

// `addNumericalSeparator` of Node.js's errors.
function __tsrNodeSeparated(value: number): string {
  let text = String(value);
  let res = '';
  let i = text.length;
  const start = text[0] === '-' ? 1 : 0;
  for (; i >= start + 4; i -= 3) res = `_${text.slice(i - 3, i)}${res}`;
  return `${text.slice(0, i)}${res}`;
}

// Byte mode: what the front end calls for a string or Uint8Array chunk. Node.js makes a Buffer
// over a Uint8Array's bytes (Stream._uint8ArrayToBuffer); this copies them, which the front end
// allows only for a Uint8Array nothing else holds.
function __tsrNodeView(chunk: Uint8Array): Buffer {
  return Buffer.from(chunk);
}
function __tsrNodePushTextOrEnd<W>(stream: __TsrNodeStream<Buffer, W>, chunk: string | null): boolean {
  if (chunk === null) return stream.push(null);
  return __tsrNodePushText(stream, chunk);
}

function __tsrNodePushText<W>(stream: __TsrNodeStream<Buffer, W>, chunk: string): boolean {
  return stream.push(Buffer.from(chunk));
}
function __tsrNodePushBytes<W>(stream: __TsrNodeStream<Buffer, W>, chunk: Uint8Array): boolean {
  return stream.push(__tsrNodeView(chunk));
}
function __tsrNodeUnshiftText<W>(stream: __TsrNodeStream<Buffer, W>, chunk: string): boolean {
  return stream.unshift(Buffer.from(chunk));
}
function __tsrNodeUnshiftBytes<W>(stream: __TsrNodeStream<Buffer, W>, chunk: Uint8Array): boolean {
  return stream.unshift(__tsrNodeView(chunk));
}
function __tsrNodeWriteText<R>(stream: __TsrNodeStream<R, Buffer>, chunk: string, callback?: (error: Error | null) => void): boolean {
  return stream.write(Buffer.from(chunk), callback);
}
function __tsrNodeWriteBytes<R>(stream: __TsrNodeStream<R, Buffer>, chunk: Uint8Array, callback?: (error: Error | null) => void): boolean {
  return stream.write(__tsrNodeView(chunk), callback);
}
function __tsrNodeEndText<R>(stream: __TsrNodeStream<R, Buffer>, chunk: string, callback?: (error: Error | null) => void): __TsrNodeStream<R, Buffer> {
  return stream.end(Buffer.from(chunk), callback);
}
function __tsrNodeEndBytes<R>(stream: __TsrNodeStream<R, Buffer>, chunk: Uint8Array, callback?: (error: Error | null) => void): __TsrNodeStream<R, Buffer> {
  return stream.end(__tsrNodeView(chunk), callback);
}
function __tsrNodeCbText<W>(cb: __TsrNodeCb<Buffer, W>, data: string): void {
  cb.okData(Buffer.from(data));
}
function __tsrNodeCbBytes<W>(cb: __TsrNodeCb<Buffer, W>, data: Uint8Array): void {
  cb.okData(__tsrNodeView(data));
}

// `src.pipe(dest)`: the state its listeners share (`doEnd`: end the destination when the source
// ends; pipeline's pipe does that itself).
class __TsrNodePipe<R, SW, DW, Y> {
  src: __TsrNodeStream<R, SW>;
  dest: __TsrNodeStream<Y, DW>;
  // `dest.write(chunk)`, converting a string chunk for a byte destination.
  send: (chunk: R) => boolean;
  doEnd: boolean;
  cleanedUp: boolean = false;
  ondrainSet: boolean = false;
  endId: number = -1;
  ondrainId: number = -1;
  closeId: number = -1;
  finishId: number = -1;
  errorId: number = -1;
  unpipeId: number = -1;
  dataId: number = -1;

  constructor(src: __TsrNodeStream<R, SW>, dest: __TsrNodeStream<Y, DW>, doEnd: boolean, send: (chunk: R) => boolean) {
    this.src = src;
    this.dest = dest;
    this.doEnd = doEnd;
    this.send = send;
  }

  unpipe(): void {
    this.src._unpipeFrom(this.dest);
  }

  // `endFn`: `onend` (end the destination) or `unpipe`.
  endFn(): void {
    if (this.doEnd) this.dest._endNow();
    else this.unpipe();
  }

  // pipeOnDrain
  ondrain(): void {
    const src = this.src;
    if (!src._rAwaitDrainSet && src._rAwaitDrain.length === 1 && src._rAwaitDrain[0] === this.dest) {
      src._rAwaitDrain = [];
    } else if ((src._r & __TSR_R_MULTI_AWAIT_DRAIN) !== 0) {
      const index = __tsrNodeIndexOf(src._rAwaitDrain, this.dest);
      if (index >= 0) src._rAwaitDrain = __tsrNodeRemoveAt(src._rAwaitDrain, index);
    }
    if (src._rAwaitDrain.length === 0 && (src._r & __TSR_R_DATA_LISTENING) !== 0) src._resumeNow();
  }

  cleanup(): void {
    const src = this.src;
    const dest = this.dest;
    dest._onClose.remove(this.closeId);
    dest._onFinish.remove(this.finishId);
    if (this.ondrainSet) dest._onDrain.remove(this.ondrainId);
    dest._onError.remove(this.errorId);
    dest._onUnpipe.remove(this.unpipeId);
    src._onEnd.remove(this.endId);
    src._removeData(this.dataId);
    this.cleanedUp = true;
    if (this.ondrainSet && (src._rAwaitDrainSet || src._rAwaitDrain.length !== 0) && (!dest._hasW || (dest._w & __TSR_W_NEED_DRAIN) !== 0)) {
      this.ondrain();
    }
  }

  onunpipe(readable: __TsrNodeCore): void {
    if (readable === this.src && !this.cleanedUp) this.cleanup();
  }

  pause(): void {
    const src = this.src;
    const dest = this.dest;
    if (!this.cleanedUp) {
      if (src._rPipes.length === 1 && src._rPipes[0] === dest) {
        src._rAwaitDrain = [dest];
        src._rAwaitDrainSet = false;
        src._r &= ~__TSR_R_MULTI_AWAIT_DRAIN;
      } else if (src._rPipes.length > 1 && __tsrNodeIndexOf(src._rPipes, dest) >= 0) {
        if (__tsrNodeIndexOf(src._rAwaitDrain, dest) < 0) src._rAwaitDrain.push(dest);
      }
      src._pauseNow();
    }
    if (!this.ondrainSet) {
      this.ondrainSet = true;
      const pipe = this;
      this.ondrainId = dest._onDrain.add(() => pipe.ondrain(), false, false);
    }
  }

  ondata(chunk: R): void {
    try {
      const send = this.send;
      const ret = send(chunk);
      if (ret === false) this.pause();
    } catch (thrown) {
      this.dest._destroyWith(thrown instanceof Error ? thrown : __tsrNodeNotError());
    }
  }

  onclose(): void {
    this.dest._onFinish.remove(this.finishId);
    this.unpipe();
  }

  onfinish(): void {
    this.dest._onClose.remove(this.closeId);
    this.unpipe();
  }

  onerror(error: Error): void {
    const dest = this.dest;
    this.unpipe();
    dest._onError.remove(this.errorId);
    if (dest._onError.count === 0) {
      const errorEmitted = dest._hasW ? (dest._w & __TSR_ERROR_EMITTED) !== 0 : (dest._r & __TSR_ERROR_EMITTED) !== 0;
      if (!errorEmitted) dest._errorOrDestroy(error, false);
      else __tsrNodeEmitError(dest, error);
    }
  }
}

function __tsrNodePipe<R, SW, Y>(src: __TsrNodeStream<R, SW>, dest: __TsrNodeStream<Y, R>, doEnd: boolean): __TsrNodeStream<Y, R> {
  return __tsrNodePipeWith<R, SW, R, Y>(src, dest, doEnd, (chunk: R): boolean => dest.write(chunk));
}

// A source of strings (an object stream) piped into a byte stream, which Node.js writes as
// UTF-8 Buffers.
function __tsrNodePipeText<SW, Y>(src: __TsrNodeStream<string, SW>, dest: __TsrNodeStream<Y, Buffer>, doEnd: boolean): __TsrNodeStream<Y, Buffer> {
  return src._pipeWith<Buffer, Y>(dest, doEnd, (chunk: string): boolean => dest.write(Buffer.from(chunk)));
}

function __tsrNodePipeWith<R, SW, DW, Y>(src: __TsrNodeStream<R, SW>, dest: __TsrNodeStream<Y, DW>, doEnd: boolean,
  send: (chunk: R) => boolean): __TsrNodeStream<Y, DW> {
  if (src._rPipes.length === 1 && (src._r & __TSR_R_MULTI_AWAIT_DRAIN) === 0) {
    src._r |= __TSR_R_MULTI_AWAIT_DRAIN;
    src._rAwaitDrainSet = true;
  }
  src._rPipes.push(dest);
  const pipe = new __TsrNodePipe<R, SW, DW, Y>(src, dest, doEnd, send);
  if ((src._r & __TSR_R_END_EMITTED) !== 0) process.nextTick(() => pipe.endFn());
  else pipe.endId = src._onEnd.add(() => pipe.endFn(), true, false);
  pipe.unpipeId = dest._onUnpipe.add((readable: __TsrNodeCore) => pipe.onunpipe(readable), false, false);
  pipe.dataId = src._addData((chunk: R) => pipe.ondata(chunk), false);
  // The destination's error handler runs before the program's (prependListener).
  pipe.errorId = __tsrNodeAddErrorHook(dest, (error: Error): void => pipe.onerror(error), false, true);
  pipe.closeId = dest._onClose.add(() => pipe.onclose(), true, false);
  pipe.finishId = dest._onFinish.add(() => pipe.onfinish(), true, false);
  // (`dest.emit('pipe', src)`: no listeners.)
  if (dest.writableNeedDrain === true) {
    pipe.pause();
  } else if ((src._r & __TSR_R_FLOWING) === 0) {
    src._resumeNow();
  }
  return dest;
}

// ---- utils.js ----

// `isReadableNodeStream(stream)`.
function __tsrNodeIsReadableNodeStream(stream: __TsrNodeCore): boolean {
  return stream._hasR && (!stream._hasW || stream._rReadable);
}

// `isWritableNodeStream(stream)`.
function __tsrNodeIsWritableNodeStream(stream: __TsrNodeCore): boolean {
  return stream._hasW && (!stream._hasR || stream._wWritable);
}

// `isReadableFinished(stream, false)` (a stream that is not readable: false, where Node.js's is
// null; the callers test it for truth).
function __tsrNodeReadableFinished(stream: __TsrNodeCore): boolean {
  if (!__tsrNodeIsReadableNodeStream(stream)) return false;
  if ((stream._r & __TSR_ERRORED) !== 0) return false;
  return (stream._r & __TSR_R_END_EMITTED) !== 0 || ((stream._r & __TSR_R_ENDED) !== 0 && stream._rLength === 0);
}

// `isWritableFinished(stream, false)` (false where Node.js's is null).
function __tsrNodeWritableFinished(stream: __TsrNodeCore): boolean {
  if (!__tsrNodeIsWritableNodeStream(stream)) return false;
  if ((stream._w & __TSR_W_FINISHED) !== 0) return true;
  if ((stream._w & __TSR_ERRORED) !== 0) return false;
  return (stream._w & __TSR_W_ENDED) !== 0 && stream._wLength === 0;
}

// `isWritableEnded(stream)` (false where Node.js's is null).
function __tsrNodeIsWritableEnded(stream: __TsrNodeCore): boolean {
  if (!__tsrNodeIsWritableNodeStream(stream)) return false;
  if (stream.writableEnded) return true;
  if ((stream._w & __TSR_ERRORED) !== 0) return false;
  return (stream._w & __TSR_W_ENDED) !== 0;
}

// `isReadable(stream)` and `isWritable(stream)`: 1 true, 0 false, -1 null (a stream without
// the side).
function __tsrNodeIsReadable(stream: __TsrNodeCore): number {
  if (!stream._hasR) return -1;
  if (__tsrNodeIsDestroyed(stream)) return 0;
  // (`!isReadableFinished(stream)`: errored, or 'end' not emitted.)
  const finished = (stream._r & __TSR_ERRORED) === 0 && (stream._r & __TSR_R_END_EMITTED) !== 0;
  return __tsrNodeIsReadableNodeStream(stream) && stream.readable && !finished ? 1 : 0;
}

function __tsrNodeIsWritable(stream: __TsrNodeCore): number {
  if (!stream._hasW) return -1;
  if (__tsrNodeIsDestroyed(stream)) return 0;
  return __tsrNodeIsWritableNodeStream(stream) && stream.writable && !__tsrNodeIsWritableEnded(stream) ? 1 : 0;
}

// `isDestroyed(stream)`.
function __tsrNodeIsDestroyed(stream: __TsrNodeCore): boolean {
  if (stream.destroyed) return true;
  const state = stream._hasW ? stream._w : stream._r;
  return (state & __TSR_DESTROYED) !== 0;
}

// `isFinished(stream)`.
function __tsrNodeIsFinished(stream: __TsrNodeCore): boolean {
  if (__tsrNodeIsDestroyed(stream)) return true;
  if (__tsrNodeIsReadable(stream) === 1) return false;
  if (__tsrNodeIsWritable(stream) === 1) return false;
  return true;
}

// `willEmitClose(stream)`.
function __tsrNodeWillEmitClose(stream: __TsrNodeCore): boolean {
  const state = stream._hasW ? stream._w : stream._r;
  return (state & __TSR_AUTO_DESTROY) !== 0 && (state & __TSR_EMIT_CLOSE) !== 0 && (state & __TSR_CLOSED) === 0;
}

// ---- end-of-stream.js ----

// What `eos(stream, options, callback)` calls back.
class __TsrNodeEosCallback {
  // (Called as Node.js calls it: with no error, null here, when the stream finished.)
  call(error: Error | null): void {}
}

// The program's callback.
class __TsrNodeEosUser extends __TsrNodeEosCallback {
  fn: (error: Error | undefined) => void;
  constructor(fn: (error: Error | undefined) => void) {
    super();
    this.fn = fn;
  }
  call(error: Error | null): void {
    const fn = this.fn;
    if (error === null) fn(undefined);
    else fn(error);
  }
}

class __TsrNodeEos {
  stream: __TsrNodeCore;
  readable: boolean;
  writable: boolean;
  callback: __TsrNodeEosCallback;
  willEmitClose: boolean = false;
  writableFinished: boolean = false;
  readableFinished: boolean = false;
  called: boolean = false;
  done: boolean = false;
  endId: number = -1;
  finishId: number = -1;
  errorId: number = -1;
  closeId: number = -1;

  constructor(stream: __TsrNodeCore, readable: boolean, writable: boolean, callback: __TsrNodeEosCallback) {
    this.stream = stream;
    this.readable = readable;
    this.writable = writable;
    this.callback = callback;
  }

  // The cleanup function eos returns.
  run(): void {
    this.done = true;
    const stream = this.stream;
    stream._onFinish.remove(this.finishId);
    stream._onEnd.remove(this.endId);
    stream._onError.remove(this.errorId);
    stream._onClose.remove(this.closeId);
  }

  // The callback (once; not after the cleanup).
  call(error: Error | null): void {
    if (this.called || this.done) return;
    this.called = true;
    this.callback.call(error);
  }

  onfinish(): void {
    this.writableFinished = true;
    if (this.stream.destroyed) this.willEmitClose = false;
    if (this.willEmitClose && (!this.stream.readable || this.readable)) return;
    if (!this.readable || this.readableFinished) this.call(null);
  }

  onend(): void {
    this.readableFinished = true;
    if (this.stream.destroyed) this.willEmitClose = false;
    if (this.willEmitClose && (!this.stream.writable || this.writable)) return;
    if (!this.writable || this.writableFinished) this.call(null);
  }

  onclose(): void {
    const stream = this.stream;
    const errored = stream._wErrored !== null ? stream._wErrored : stream._rErrored;
    if (errored !== null) {
      this.call(errored);
      return;
    }
    if (this.readable && !this.readableFinished && __tsrNodeIsReadableNodeStream(stream)) {
      if (!__tsrNodeReadableFinished(stream)) {
        this.call(__tsrError_ERR_STREAM_PREMATURE_CLOSE());
        return;
      }
    }
    if (this.writable && !this.writableFinished) {
      if (!__tsrNodeWritableFinished(stream)) {
        this.call(__tsrError_ERR_STREAM_PREMATURE_CLOSE());
        return;
      }
    }
    this.call(null);
  }

  onclosed(): void {
    const stream = this.stream;
    this.call(stream._wErrored !== null ? stream._wErrored : stream._rErrored);
  }
}

// `eos(stream, { readable, writable }, callback)`.
function __tsrNodeEos(eos: __TsrNodeEos): __TsrNodeEos {
  const stream = eos.stream;
  const readable = eos.readable;
  const writable = eos.writable;
  eos.willEmitClose = __tsrNodeWillEmitClose(stream) && __tsrNodeIsReadableNodeStream(stream) === readable
    && __tsrNodeIsWritableNodeStream(stream) === writable;
  eos.writableFinished = __tsrNodeWritableFinished(stream);
  eos.readableFinished = __tsrNodeReadableFinished(stream);
  eos.endId = stream._onEnd.add(() => eos.onend(), false, false);
  eos.finishId = stream._onFinish.add(() => eos.onfinish(), false, false);
  eos.errorId = __tsrNodeAddErrorHook(stream, (error: Error): void => eos.call(error), false, false);
  eos.closeId = stream._onClose.add(() => eos.onclose(), false, false);
  const willEmitClose = eos.willEmitClose;
  const closed = stream._hasW ? (stream._w & __TSR_CLOSED) !== 0 : (stream._r & __TSR_CLOSED) !== 0;
  if (closed) {
    process.nextTick(() => eos.onclose());
  } else if ((stream._hasW && (stream._w & __TSR_ERROR_EMITTED) !== 0) || (stream._hasR && (stream._r & __TSR_ERROR_EMITTED) !== 0)) {
    if (!willEmitClose) process.nextTick(() => eos.onclosed());
  } else if (!readable && (!willEmitClose || __tsrNodeIsReadable(stream) === 1)
      && (eos.writableFinished || __tsrNodeIsWritable(stream) === 0) && (!stream._hasW || stream._wPendingcb === 0)) {
    process.nextTick(() => eos.onclosed());
  } else if (!writable && (!willEmitClose || __tsrNodeIsWritable(stream) === 1)
      && (eos.readableFinished || __tsrNodeIsReadable(stream) === 0)) {
    process.nextTick(() => eos.onclosed());
  }
  return eos;
}

// `finished(stream, callback)` of node:stream (end-of-stream's `eos` with no options): the
// cleanup function it returns removes its listeners, after which the callback is not called.
function __tsrNodeFinished(stream: __TsrNodeCore, callback: (error: Error | undefined) => void): () => void {
  const eos = new __TsrNodeEos(stream, __tsrNodeIsReadableNodeStream(stream), __tsrNodeIsWritableNodeStream(stream),
    new __TsrNodeEosUser(callback));
  __tsrNodeEos(eos);
  return (): void => eos.run();
}

// node:stream/promises's `finished(stream)`.
function __tsrNodeFinishedPromise(stream: __TsrNodeCore): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    __tsrNodeFinished(stream, (error: Error | undefined): void => {
      if (error !== undefined) reject(error);
      else resolve();
    });
  });
}

// ---- pipeline.js ----

// pipeline's `destroyer(stream, reading, writing)`.
class __TsrNodeDestroyer extends __TsrNodeEosCallback {
  stream: __TsrNodeCore;
  finished: boolean = false;
  constructor(stream: __TsrNodeCore) {
    super();
    this.stream = stream;
  }

  call(error: Error | null): void {
    this.finished = error === null;
  }

  destroy(err: Error | null): void {
    if (this.finished) return;
    this.finished = true;
    // destroyImpl.destroyer with an error: a destroyed stream is left alone.
    if (__tsrNodeIsDestroyed(this.stream)) return;
    this.stream._destroyWith(err !== null ? err : __tsrError_ERR_STREAM_DESTROYED('pipe'));
  }
}

// The streams of a pipeline and, for each but the last, how it pipes into the next one (`pipe`
// with `{ end: false }`, for the types of the two).
class __TsrNodePipelineArgs {
  streams: __TsrNodeCore[] = [];
  pipes: (() => void)[] = [];
}

// `pipeline(a, b, c, callback)` is `__tsrNodePipelineStart(a).add(b).add(c).run(callback)`.
class __TsrNodePipelineBuilder<R, W> {
  args: __TsrNodePipelineArgs;
  last: __TsrNodeStream<R, W>;
  constructor(args: __TsrNodePipelineArgs, last: __TsrNodeStream<R, W>) {
    this.args = args;
    this.last = last;
    args.streams.push(last);
  }

  add<Y>(next: __TsrNodeStream<Y, R>): __TsrNodePipelineBuilder<Y, R> {
    const src = this.last;
    this.args.pipes.push((): void => {
      src._pipeNoEnd(next);
    });
    return new __TsrNodePipelineBuilder<Y, R>(this.args, next);
  }

  run(callback: (error: Error | undefined) => void): __TsrNodeStream<R, W> {
    __tsrNodePipeline(this.args, callback);
    return this.last;
  }

  // node:stream/promises's `pipeline`.
  runPromise(): Promise<void> {
    const args = this.args;
    return new Promise<void>((resolve, reject) => {
      __tsrNodePipeline(args, (error: Error | undefined): void => {
        if (error !== undefined) reject(error);
        else resolve();
      });
    });
  }
}

// `add` of a byte stream after a stream of strings.
function __tsrNodePipelineText<W, Y>(builder: __TsrNodePipelineBuilder<string, W>, next: __TsrNodeStream<Y, Buffer>): __TsrNodePipelineBuilder<Y, Buffer> {
  const src = builder.last;
  builder.args.pipes.push((): void => {
    src._pipeWith<Buffer, Y>(next, false, (chunk: string): boolean => next.write(Buffer.from(chunk)));
  });
  return new __TsrNodePipelineBuilder<Y, Buffer>(builder.args, next);
}

function __tsrNodePipelineStart<R, W>(first: __TsrNodeStream<R, W>): __TsrNodePipelineBuilder<R, W> {
  return new __TsrNodePipelineBuilder<R, W>(new __TsrNodePipelineArgs(), first);
}

class __TsrNodePipeline {
  callback: (error: Error | undefined) => void;
  callbackCalled: boolean = false;
  error: Error | null = null;
  destroys: __TsrNodeDestroyer[] = [];
  // The cleanups run when the pipeline finishes without an error: end-of-stream cleanups and
  // 'error' listeners to remove.
  cleanups: __TsrNodeEos[] = [];
  errorStreams: __TsrNodeCore[] = [];
  errorIds: number[] = [];
  finishCount: number = 0;
  constructor(callback: (error: Error | undefined) => void) {
    this.callback = callback;
  }

  // `finish(err)`.
  // pipeline's `onError` of each stream.
  onError(error: Error): void {
    if (error.name !== 'AbortError' && __tsrNodeErrorCode(error) !== 'ERR_STREAM_PREMATURE_CLOSE') {
      this.finishImpl(error, false);
    }
  }

  finish(err: Error | null): void {
    this.finishCount--;
    this.finishImpl(err, this.finishCount === 0);
  }

  finishImpl(err: Error | null, final: boolean): void {
    const current = this.error;
    if (err !== null && (current === null || __tsrNodeErrorCode(current) === 'ERR_STREAM_PREMATURE_CLOSE')) this.error = err;
    if (this.error === null && !final) return;
    const destroys = this.destroys.slice();
    this.destroys = [];
    for (const destroyer of destroys) destroyer.destroy(this.error);
    if (final) {
      if (this.error === null) {
        for (const cleanup of this.cleanups) cleanup.run();
        for (let i = 0; i < this.errorStreams.length; i++) this.errorStreams[i]!._onError.remove(this.errorIds[i]!);
      }
      const pipeline = this;
      process.nextTick(() => pipeline.callBack());
    }
  }

  callBack(): void {
    if (this.callbackCalled) return;
    this.callbackCalled = true;
    const callback = this.callback;
    // `process.nextTick(callback, error)`: `error` is undefined unless the pipeline failed.
    const error = this.error;
    if (error === null) callback(undefined);
    else callback(error);
  }
}

// pipeline's `finish` as eos's callback.
class __TsrNodePipelineFinish extends __TsrNodeEosCallback {
  pipeline: __TsrNodePipeline;
  constructor(pipeline: __TsrNodePipeline) {
    super();
    this.pipeline = pipeline;
  }
  call(error: Error | null): void {
    this.pipeline.finish(error);
  }
}

// The end of the source of pipeline's pipe: a premature close of a source that has ended waits
// for its 'end' (or 'error').
class __TsrNodePipelineSource extends __TsrNodeEosCallback {
  pipeline: __TsrNodePipeline;
  src: __TsrNodeCore;
  constructor(pipeline: __TsrNodePipeline, src: __TsrNodeCore) {
    super();
    this.pipeline = pipeline;
    this.src = src;
  }
  call(err: Error | null): void {
    const src = this.src;
    const pipeline = this.pipeline;
    if (err !== null && __tsrNodeErrorCode(err) === 'ERR_STREAM_PREMATURE_CLOSE'
        && src._hasR && (src._r & __TSR_R_ENDED) !== 0 && (src._r & __TSR_ERRORED) === 0 && (src._r & __TSR_ERROR_EMITTED) === 0) {
      src._onEnd.add(() => pipeline.finish(null), true, false);
      __tsrNodeAddErrorHook(src, (error: Error): void => pipeline.finish(error), true, false);
    } else {
      pipeline.finish(err);
    }
  }
}

// pipeline's `pipe(src, dst, finish, finishOnlyHandleError, { end: true })`.
class __TsrNodePipelineEnd {
  pipeline: __TsrNodePipeline;
  dst: __TsrNodeCore;
  ended: boolean = false;

  constructor(pipeline: __TsrNodePipeline, dst: __TsrNodeCore) {
    this.pipeline = pipeline;
    this.dst = dst;
  }

  onclose(): void {
    if (!this.ended) this.pipeline.finishImpl(__tsrError_ERR_STREAM_PREMATURE_CLOSE(), false);
  }

  endFn(): void {
    this.ended = true;
    this.dst._endNow();
  }
}

function __tsrNodePipelinePipe(pipeline: __TsrNodePipeline, src: __TsrNodeCore, dst: __TsrNodeCore, connect: () => void): __TsrNodeEos {
  const state = new __TsrNodePipelineEnd(pipeline, dst);
  dst._onClose.add(() => state.onclose(), false, false);
  connect();
  if (__tsrNodeReadableFinished(src)) process.nextTick(() => state.endFn());
  else src._onEnd.add(() => state.endFn(), true, false);
  __tsrNodeEos(new __TsrNodeEos(src, true, false, new __TsrNodePipelineSource(pipeline, src)));
  return __tsrNodeEos(new __TsrNodeEos(dst, false, true, new __TsrNodePipelineFinish(pipeline)));
}

// `pipeline(...streams, callback)` (`pipelineImpl`).
function __tsrNodePipeline(args: __TsrNodePipelineArgs, callback: (error: Error | undefined) => void): void {
  const streams = args.streams;
  const pipeline = new __TsrNodePipeline(callback);
  let ret: __TsrNodeCore = streams[0]!;
  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i]!;
    const reading = i < streams.length - 1;
    const writing = i > 0;
    const isLastStream = i === streams.length - 1;
    if (i + 1 < streams.length) {
      const next = streams[i + 1]!;
      if (next.closed || next.destroyed) throw __tsrError_ERR_STREAM_UNABLE_TO_PIPE();
    }
    // destroyer(stream, reading, writing)
    const destroyer = new __TsrNodeDestroyer(stream);
    stream._onClose.add(() => {
      destroyer.finished = true;
    }, false, false);
    const eos = __tsrNodeEos(new __TsrNodeEos(stream, reading, writing, destroyer));
    pipeline.destroys.push(destroyer);
    if (__tsrNodeIsReadable(stream) === 1 && isLastStream) pipeline.cleanups.push(eos);
    const errorId = __tsrNodeAddErrorHook(stream, (error: Error): void => pipeline.onError(error), false, false);
    if (__tsrNodeIsReadable(stream) === 1 && isLastStream) {
      pipeline.errorStreams.push(stream);
      pipeline.errorIds.push(errorId);
    }
    if (i > 0) {
      if (!__tsrNodeIsReadableNodeStream(ret)) {
        throw new TypeError('ts-to-rust: pipeline of a stream that is not readable');
      }
      pipeline.finishCount += 2;
      const cleanup = __tsrNodePipelinePipe(pipeline, ret, stream, args.pipes[i - 1]!);
      if (__tsrNodeIsReadable(stream) === 1 && isLastStream) pipeline.cleanups.push(cleanup);
    }
    ret = stream;
  }
}

// @zlib: the rest is added only to a program that uses node:zlib's streams (or
// CompressionStream and DecompressionStream).
// ---- zlib.js ----

class __TsrNodeZlib extends __TsrNodeStream<Buffer, Buffer> {
  _mode: number;
  // The handle's family: 0 zlib, 1 Brotli, 2 Zstandard.
  _family: number;
  _handle: number;
  _handleOpen: boolean = true;
  _writeInProgress: boolean = false;
  _pendingClose: boolean = false;
  _outOffset: number = 0;
  _chunkSize: number = 16384;
  _defaultFlushFlag: number;
  _finishFlushFlag: number;
  _kError: Error | null = null;
  // `rejectGarbageAfterEnd` (DecompressionStream's inflaters): input after the end of the data
  // is an error.
  _rejectGarbage: boolean = false;
  // The handle's write in progress (`handle.buffer`, `handle.cb`, ...).
  _hBuffer: Uint8Array = new Uint8Array(0);
  _hCb: __TsrNodeCb<Buffer, Buffer> | null = null;
  _hAvailOutBefore: number = 0;
  _hAvailInBefore: number = 0;
  _hInOff: number = 0;
  _hFlushFlag: number = 0;
  _hLater: boolean = false;

  // `new Gzip(options)` and the others: `mode` is Node.js's zlib mode (1 DEFLATE to 9
  // BROTLI_ENCODE), `handle` its handle (`__tsrZlibStreamOpen`).
  constructor(mode: number, handle: number) {
    super(__tsrNodeZlibOptions());
    this._mode = mode;
    this._family = mode >= 10 ? 2 : mode >= 8 ? 1 : 0;
    this._handle = handle;
    // Z_NO_FLUSH and Z_FINISH, BROTLI_OPERATION_PROCESS and BROTLI_OPERATION_FINISH, or
    // ZSTD_e_continue and ZSTD_e_end.
    this._defaultFlushFlag = 0;
    this._finishFlushFlag = this._family === 0 ? 4 : 2;
  }

  _flush(callback: __TsrNodeCb<Buffer, Buffer>): void {
    this._transform(Buffer.alloc(0), '', callback);
  }

  // Force Transform compat behavior.
  _final(callback: __TsrNodeCb<Buffer, Buffer>): void {
    callback.ok();
  }

  _destroy(error: Error | null, callback: __TsrNodeCb<Buffer, Buffer>): void {
    __tsrNodeZlibClose(this);
    callback.failMaybe(error);
  }

  // `ZlibBase.prototype._transform`: the finishing flush for the last chunk.
  _transform(chunk: Buffer, encoding: string, cb: __TsrNodeCb<Buffer, Buffer>): void {
    let flushFlag = this._defaultFlushFlag;
    if (this.writableEnded && this.writableLength === chunk.length) {
      // maxFlush(flush, finishFlush): the finishing flush is the stronger.
      flushFlag = this._finishFlushFlag;
    }
    __tsrNodeProcessChunk(this, chunk, flushFlag, cb);
  }

  _passDone(input: Uint8Array, flush: number, availOut: number): void {
    __tsrNodePassDone(this, input, flush, availOut);
  }
}

function __tsrNodeZlibOptions(): __TsrNodeOptions<Buffer, Buffer> {
  const options = new __TsrNodeOptions<Buffer, Buffer>(__TSR_KIND_TRANSFORM, __tsrNodeByteOps(), __tsrNodeByteOps());
  options.overridesFinal = true;
  options.overridesFlush = true;
  return options;
}

function __tsrNodeProcessChunk(stream: __TsrNodeZlib, chunk: Buffer, flushFlag: number, cb: __TsrNodeCb<Buffer, Buffer>): void {
  if (!stream._handleOpen) {
    process.nextTick(() => cb.ok());
    return;
  }
  stream._hBuffer = new Uint8Array(chunk);
  stream._hCb = cb;
  stream._hAvailOutBefore = stream._chunkSize - stream._outOffset;
  stream._hAvailInBefore = chunk.length;
  stream._hInOff = 0;
  stream._hFlushFlag = flushFlag;
  stream._hLater = false;
  __tsrNodeHandleWrite(stream);
}

// `handle.write(...)`: one pass, which Node.js's thread pool runs; it completes in a later turn
// of the event loop.
function __tsrNodeHandleWrite(stream: __TsrNodeZlib): void {
  stream._writeInProgress = true;
  const input = stream._hBuffer.slice(stream._hInOff, stream._hInOff + stream._hAvailInBefore);
  // A later pass of the same chunk is marked (+16) for the Brotli encoder, which encodes the
  // chunk at its first pass.
  const flush = stream._hFlushFlag + (stream._hLater ? 16 : 0);
  stream._hLater = true;
  const availOut = stream._hAvailOutBefore;
  __tsrZlibHandleTurn((): void => stream._passDone(input, flush, availOut));
}

// The callback of the chunk in progress (`this.cb(err)`).
function __tsrNodeChunkCallback(stream: __TsrNodeZlib, err: Error | null): void {
  const cb = stream._hCb;
  stream._hCb = null;
  if (cb !== null) cb.failMaybe(err);
}

// The pass, run on the thread pool, and `AfterThreadPoolWork`.
function __tsrNodePassDone(stream: __TsrNodeZlib, input: Uint8Array, flush: number, availOut: number): void {
  const availInAfter = __tsrNodeHandlePass(stream, flush, input, availOut);
  stream._writeInProgress = false;
  if (availInAfter < 0) {
    // `CheckError()` failed: `onerror` (zlibOnError).
    const error = __tsrNodeHandleError(stream);
    stream._destroyWith(error);
    stream._kError = error;
    if (stream._pendingClose) __tsrNodeHandleClose(stream);
    return;
  }
  const out = __tsrNodeHandleOutput(stream);
  __tsrNodeProcessCallback(stream, availInAfter, availOut - out.length, out);
  if (stream._pendingClose) __tsrNodeHandleClose(stream);
}

function __tsrNodeProcessCallback(stream: __TsrNodeZlib, availInAfter: number, availOutAfter: number, out: Uint8Array): void {
  if (stream.destroyed) {
    __tsrNodeChunkCallback(stream, null);
    return;
  }
  const inDelta = stream._hAvailInBefore - availInAfter;
  stream.bytesWritten += inDelta;
  const have = stream._hAvailOutBefore - availOutAfter;
  let streamBufferIsFull = false;
  if (have > 0) {
    stream._outOffset += have;
    streamBufferIsFull = !stream.push(Buffer.from(out));
  }
  if (stream.destroyed) {
    __tsrNodeChunkCallback(stream, null);
    return;
  }
  if (availOutAfter === 0 || stream._outOffset >= stream._chunkSize) {
    stream._hAvailOutBefore = stream._chunkSize;
    stream._outOffset = 0;
  }
  if (availOutAfter === 0) {
    // Not done: another pass.
    stream._hInOff += inDelta;
    stream._hAvailInBefore = availInAfter;
    if (!streamBufferIsFull) {
      stream._hAvailOutBefore = stream._chunkSize - stream._outOffset;
      __tsrNodeHandleWrite(stream);
    } else {
      // The next pass waits for the readable side to be read (`self._read`).
      stream._readHook = (): void => {
        stream._hAvailOutBefore = stream._chunkSize - stream._outOffset;
        __tsrNodeHandleWrite(stream);
      };
    }
    return;
  }
  if (availInAfter > 0) {
    // Input left with room for output: the stream ended early.
    if (stream._rejectGarbage) {
      const err = __tsrError_ERR_TRAILING_JUNK_AFTER_STREAM_END();
      stream._destroyWith(err);
      __tsrNodeChunkCallback(stream, err);
      return;
    }
    stream.push(null);
  }
  __tsrNodeChunkCallback(stream, null);
}

function __tsrNodeZlibClose(stream: __TsrNodeZlib): void {
  if (!stream._handleOpen) return;
  stream._handleOpen = false;
  if (stream._writeInProgress) stream._pendingClose = true;
  else __tsrNodeHandleClose(stream);
}

function __tsrNodeHandleClose(stream: __TsrNodeZlib): void {
  stream._pendingClose = false;
  const family = stream._family;
  if (family === 0) __tsrZlibHandleClose(stream._handle); // family zlib
  if (family === 1) __tsrBrotliHandleClose(stream._handle); // family brotli
  if (family === 2) __tsrZstdHandleClose(stream._handle); // family zstd
}

// The handle's operations, by family. src/node-streams.mjs drops the lines (marked `// family`)
// of the families the program does not use, whose host code would otherwise be built in.
function __tsrNodeHandlePass(stream: __TsrNodeZlib, flush: number, input: Uint8Array, availOut: number): number {
  const family = stream._family;
  if (family === 0) return __tsrZlibHandleWrite(stream._handle, flush, input, availOut); // family zlib
  if (family === 1) return __tsrBrotliHandleWrite(stream._handle, flush, input, availOut); // family brotli
  if (family === 2) return __tsrZstdHandleWrite(stream._handle, flush, input, availOut); // family zstd
  return -1;
}

function __tsrNodeHandleOutput(stream: __TsrNodeZlib): Uint8Array {
  const family = stream._family;
  if (family === 0) return __tsrZlibHandleOutput(stream._handle); // family zlib
  if (family === 1) return __tsrBrotliHandleOutput(stream._handle); // family brotli
  if (family === 2) return __tsrZstdHandleOutput(stream._handle); // family zstd
  return new Uint8Array(0);
}

function __tsrNodeHandleError(stream: __TsrNodeZlib): Error {
  const family = stream._family;
  if (family === 0) return __tsrZlibHandleError(stream._handle); // family zlib
  if (family === 1) return __tsrBrotliHandleError(stream._handle); // family brotli
  if (family === 2) return __tsrZstdHandleError(stream._handle); // family zstd
  return new Error('no handle');
}

// @web-adapters: the rest is added only to a program that names CompressionStream or
// DecompressionStream.
// ---- for Node.js's webstreams adapters (CompressionStream, DecompressionStream) ----

// `destroyer(stream, err)` of lib/internal/streams/destroy.js (node:stream's `destroy`), with the
// reason a web stream was cancelled or aborted with: a falsy reason destroys an unfinished stream
// with an AbortError.
function __tsrNodeDestroyStream(stream: __TsrNodeZlib, reason: unknown): void {
  if (stream.destroyed) return;
  let err: Error | null = null;
  if (__tsrZlibReasonTruthy(reason)) err = __tsrZlibReasonError(reason);
  else if (!__tsrNodeIsFinished(stream)) err = __tsrZlibAbortError();
  stream._destroyWith(err);
}

// `lazyZlib().createDeflate()` and the others, as `CompressionStream` (`compress`) and
// `DecompressionStream` make them for a format: 0 'deflate', 1 'deflate-raw', 2 'gzip',
// 3 'brotli'. DecompressionStream's zlib inflaters reject garbage after the end.
function __tsrNodeZlibForFormat(compress: boolean, format: number): __TsrNodeZlib {
  if (compress) {
    if (format === 0) return new __TsrNodeZlib(1, __tsrZlibStreamOpen(1, undefined, 'createDeflate')); // family zlib
    if (format === 1) return new __TsrNodeZlib(5, __tsrZlibStreamOpen(5, undefined, 'createDeflateRaw')); // family zlib
    if (format === 2) return new __TsrNodeZlib(3, __tsrZlibStreamOpen(3, undefined, 'createGzip')); // family zlib
    if (format === 3) return new __TsrNodeZlib(9, __tsrZlibStreamOpen(9, undefined, 'createBrotliCompress')); // family brotli
  } else {
    if (format === 0) return __tsrNodeRejectingGarbage(new __TsrNodeZlib(2, __tsrZlibStreamOpen(2, undefined, 'createInflate'))); // family zlib
    if (format === 1) return new __TsrNodeZlib(6, __tsrZlibStreamOpen(6, undefined, 'createInflateRaw')); // family zlib
    if (format === 2) return __tsrNodeRejectingGarbage(new __TsrNodeZlib(4, __tsrZlibStreamOpen(4, undefined, 'createGunzip'))); // family zlib
    if (format === 3) return new __TsrNodeZlib(8, __tsrZlibStreamOpen(8, undefined, 'createBrotliDecompress')); // family brotli
  }
  throw new Error('ts-to-rust: this compression format is not compiled');
}

function __tsrNodeRejectingGarbage(stream: __TsrNodeZlib): __TsrNodeZlib {
  stream._rejectGarbage = true;
  return stream;
}
