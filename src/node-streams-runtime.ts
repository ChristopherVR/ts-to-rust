// node:zlib's stream classes (`createGzip()`, `createInflate()`, ...), `pipe` and node:stream's
// `pipeline`, compiled with the program that uses them (src/node-streams.mjs adds this file).
//
// A port of Node.js 24's stream machinery for these streams: `lib/internal/streams/readable.js`,
// `writable.js`, `transform.js`, `duplex.js`, `destroy.js`, `end-of-stream.js` and
// `pipeline.js`, with `lib/zlib.js`'s `ZlibBase` on top, function for function and in the same
// order, so events, callbacks and ticks come in Node.js's order. Only what a zlib stream uses is
// here: byte mode, no encodings, no `readable` event, no `read(n)`, no cork. Each zlib stream is
// a Transform whose `_transform` writes to the zlib handle (native/src/host/zlib.rs), which works
// in passes as Node.js's does on its thread pool: each pass runs in a later turn of the event
// loop (an immediate) and its callback, `processCallback`, pushes the bytes it produced.
// Listeners are kept per event, in the order they were added, as EventEmitter keeps them.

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
function __tsrError_ERR_TRAILING_JUNK_AFTER_STREAM_END(): Error {
  return new TypeError('Trailing junk found after the end of the compressed stream');
}

function __tsrNodeErrorCode(error: Error): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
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
const __TSR_W_DEFAULT_UTF8 = 16777216; // 1 << 24
const __TSR_W_EXPECT_WRITE_CB = 67108864; // 1 << 26
const __TSR_W_AFTER_WRITE_TICK_INFO = 134217728; // 1 << 27
const __TSR_W_AFTER_WRITE_PENDING = 268435456; // 1 << 28
const __TSR_W_BUFFERED = 536870912; // 1 << 29
const __TSR_W_ENDED = 1073741824; // 1 << 30

// A listener: its function, whether `once` added it, and a number that identifies it for
// `removeListener` (EventEmitter compares functions; the runtime's own listeners are removed by
// this number).
class __TsrNodeListener<F> {
  fn: F;
  once: boolean;
  id: number;
  // The runtime's own 'error' listener, if this is one.
  hook: __TsrNodeHook | null = null;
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

  hook(id: number, hook: __TsrNodeHook): void {
    for (const entry of this.list) {
      if (entry.id === id) entry.hook = hook;
    }
  }

  remove(id: number): void {
    this.list = this.list.filter((entry: __TsrNodeListener<F>) => entry.id !== id);
  }

  get count(): number {
    return this.list.length;
  }
}

// A write's or end's callback (an object, so the runtime can keep it and hand it on).
class __TsrNodeCallback {
  fn: ((error: Error | null) => void) | null = null;

  call(error: Error | null): void {
    const fn = this.fn;
    if (fn !== null) fn(error);
  }
}

class __TsrNodeWriteRequest {
  taken: boolean = false;
  chunk: Uint8Array;
  callback: __TsrNodeCallback | null;
  constructor(chunk: Uint8Array, callback: __TsrNodeCallback | null) {
    this.chunk = chunk;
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

class __TsrNodeZlib {
  // ---- Readable state ----
  _r: number = __TSR_EMIT_CLOSE | __TSR_AUTO_DESTROY | __TSR_CONSTRUCTED | __TSR_R_SYNC | __TSR_R_DEFAULT_UTF8;
  _rHighWaterMark: number = 16384;
  _rBuffer: Uint8Array[] = [];
  _rBufferIndex: number = 0;
  _rLength: number = 0;
  _rPipes: __TsrNodeZlib[] = [];
  // `awaitDrainWriters`: null, one writer, or (kMultiAwaitDrain) a set of them.
  _rAwaitDrain: __TsrNodeZlib[] = [];
  _rAwaitDrainSet: boolean = false;
  _rErrored: Error | null = null;

  // ---- Writable state ----
  _w: number = __TSR_W_SYNC | __TSR_CONSTRUCTED | __TSR_EMIT_CLOSE | __TSR_AUTO_DESTROY | __TSR_W_DECODE_STRINGS | __TSR_W_DEFAULT_UTF8;
  _wHighWaterMark: number = 16384;
  _wLength: number = 0;
  _wWritelen: number = 0;
  _wWritecb: __TsrNodeCallback | null = null;
  _wBuffered: __TsrNodeWriteRequest[] = [];
  _wBufferedIndex: number = 0;
  _wPendingcb: number = 0;
  _wErrored: Error | null = null;
  _wOnFinished: __TsrNodeCallback[] = [];
  _wAfterWriteTickInfo: __TsrNodeAfterWriteTickInfo | null = null;

  allowHalfOpen: boolean = true;

  // ---- Transform ----
  // `kCallback`: the write callback waits for a read (it is `onwrite(null)`).
  _kCallback: boolean = false;
  // The readable side's length when `_write` started.
  _writeLength: number = 0;
  // ZlibBase's replaced `_read`: the next pass of a write waits for a read.
  _readHook: boolean = false;

  // ---- ZlibBase ----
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
  bytesWritten: number = 0;
  // The handle's write in progress (`handle.buffer`, `handle.cb`, ...).
  _hBuffer: Uint8Array = new Uint8Array(0);
  // The callback of the chunk in progress (`__TSR_DONE_*`, 0 none).
  _hCb: number = 0;
  _hAvailOutBefore: number = 0;
  _hAvailInBefore: number = 0;
  _hInOff: number = 0;
  _hFlushFlag: number = 0;
  _hLater: boolean = false;

  // ---- listeners ----
  _onData: __TsrNodeListeners<(chunk: Buffer) => void> = new __TsrNodeListeners<(chunk: Buffer) => void>();
  _onError: __TsrNodeListeners<(error: Error) => void> = new __TsrNodeListeners<(error: Error) => void>();
  _onEnd: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onFinish: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onClose: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onDrain: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onPause: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onResume: __TsrNodeListeners<() => void> = new __TsrNodeListeners<() => void>();
  _onUnpipe: __TsrNodeListeners<(source: __TsrNodeZlib) => void> = new __TsrNodeListeners<(source: __TsrNodeZlib) => void>();

  // `new Gzip(options)` and the others: `mode` is Node.js's zlib mode (1 DEFLATE to 9
  // BROTLI_ENCODE), `handle` its handle (`__tsrZlibStreamOpen`).
  constructor(mode: number, handle: number) {
    this._mode = mode;
    this._family = mode >= 10 ? 2 : mode >= 8 ? 1 : 0;
    this._handle = handle;
    // Z_NO_FLUSH and Z_FINISH, BROTLI_OPERATION_PROCESS and BROTLI_OPERATION_FINISH, or
    // ZSTD_e_continue and ZSTD_e_end.
    this._defaultFlushFlag = 0;
    this._finishFlushFlag = this._family === 0 ? 4 : 2;
    // Transform: the readable side's sync guard is unset.
    this._r &= ~__TSR_R_SYNC;
  }

  // ---- the public methods ----

  write(chunk: Uint8Array, callback?: (error: Error | null) => void): boolean {
    let cb: __TsrNodeCallback | null = null;
    if (callback !== undefined) {
      cb = new __TsrNodeCallback();
      cb.fn = callback;
    }
    return __tsrNodeWrite(this, chunk, cb) === null && this._lastWriteResult;
  }

  // `write(buffer)` (the front end calls this for a Buffer).
  _writeBuffer(chunk: Buffer, callback?: (error: Error | null) => void): boolean {
    return this.write(new Uint8Array(chunk), callback);
  }

  // `write(text)` (the front end calls this for a string): its UTF-8 bytes.
  _writeText(chunk: string, callback?: (error: Error | null) => void): boolean {
    return this.write(new TextEncoder().encode(chunk), callback);
  }
  _lastWriteResult: boolean = false;

  end(chunk?: Uint8Array, callback?: (error: Error | null) => void): __TsrNodeZlib {
    let cb: __TsrNodeCallback | null = null;
    if (callback !== undefined) {
      cb = new __TsrNodeCallback();
      cb.fn = callback;
    }
    return __tsrNodeEnd(this, chunk === undefined ? null : chunk, cb);
  }

  // `end(buffer)` (the front end calls this for a Buffer).
  _endBuffer(chunk: Buffer, callback?: (error: Error | null) => void): __TsrNodeZlib {
    return this.end(new Uint8Array(chunk), callback);
  }

  // `end(text)` (the front end calls this for a string).
  _endText(chunk: string, callback?: (error: Error | null) => void): __TsrNodeZlib {
    return this.end(new TextEncoder().encode(chunk), callback);
  }

  destroy(error?: Error): __TsrNodeZlib {
    // (An if, not `error === undefined ? null : error`: the compiler makes that conditional an
    // Error whose thrown value is null.)
    if (error === undefined) __tsrNodeWritableDestroy(this, null);
    else __tsrNodeWritableDestroy(this, error);
    return this;
  }

  pause(): __TsrNodeZlib {
    __tsrNodePause(this);
    return this;
  }

  resume(): __TsrNodeZlib {
    __tsrNodeResume(this);
    return this;
  }

  isPaused(): boolean {
    const state = this._r;
    return (state & __TSR_R_PAUSED) !== 0 || (state & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) === __TSR_R_HAS_FLOWING;
  }

  pipe(dest: __TsrNodeZlib): __TsrNodeZlib {
    return __tsrNodePipe(this, dest, true);
  }

  unpipe(): __TsrNodeZlib {
    return __tsrNodeUnpipe(this, null);
  }

  // ZlibBase's `close(callback)`: `finished(this, callback)`, then `destroy()`.
  close(callback?: (error: Error | undefined) => void): void {
    if (callback !== undefined) {
      const eos = new __TsrNodeEos(this, true, true, __TSR_EOS_USER);
      eos.user = callback;
      __tsrNodeEos(eos);
    }
    __tsrNodeWritableDestroy(this, null);
  }

  get destroyed(): boolean {
    return (this._r & __TSR_DESTROYED) !== 0 && (this._w & __TSR_DESTROYED) !== 0;
  }

  get closed(): boolean {
    return (this._r & __TSR_CLOSED) !== 0;
  }

  get readable(): boolean {
    const r = this._r;
    return (r & (__TSR_DESTROYED | __TSR_ERROR_EMITTED | __TSR_R_END_EMITTED)) === 0;
  }

  get writable(): boolean {
    const w = this._w;
    return (w & (__TSR_DESTROYED | __TSR_ERRORED | __TSR_W_ENDING | __TSR_W_ENDED)) === 0;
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

  get writableEnded(): boolean {
    return (this._w & __TSR_W_ENDING) !== 0;
  }

  get writableFinished(): boolean {
    return (this._w & __TSR_W_FINISHED) !== 0;
  }

  get writableLength(): number {
    return this._wLength;
  }

  get writableNeedDrain(): boolean {
    return (this._w & (__TSR_DESTROYED | __TSR_W_ENDING | __TSR_W_NEED_DRAIN)) === __TSR_W_NEED_DRAIN;
  }

  // ---- events ----

  _on_data(listener: (chunk: Buffer) => void, once: boolean): __TsrNodeZlib {
    __tsrNodeAddData(this, listener, once);
    return this;
  }
  _on_error(listener: (error: Error) => void, once: boolean): __TsrNodeZlib {
    this._onError.add(listener, once, false);
    return this;
  }
  _on_end(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onEnd.add(listener, once, false);
    return this;
  }
  _on_finish(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onFinish.add(listener, once, false);
    return this;
  }
  _on_close(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onClose.add(listener, once, false);
    return this;
  }
  _on_drain(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onDrain.add(listener, once, false);
    return this;
  }
  _on_pause(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onPause.add(listener, once, false);
    return this;
  }
  _on_resume(listener: () => void, once: boolean): __TsrNodeZlib {
    this._onResume.add(listener, once, false);
    return this;
  }
}

// A list without the stream at `index` (`Array.prototype.splice`).
function __tsrNodeRemoveAt(list: __TsrNodeZlib[], index: number): __TsrNodeZlib[] {
  const rest: __TsrNodeZlib[] = [];
  for (let i = 0; i < list.length; i++) {
    if (i !== index) rest.push(list[i]!);
  }
  return rest;
}

// The index of a stream in a list (`Array.prototype.indexOf`).
function __tsrNodeIndexOf(list: __TsrNodeZlib[], stream: __TsrNodeZlib): number {
  for (let i = 0; i < list.length; i++) {
    if (list[i] === stream) return i;
  }
  return -1;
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

function __tsrNodeEmitData(stream: __TsrNodeZlib, chunk: Uint8Array): void {
  const list = stream._onData;
  if (list.count === 0) return;
  const listeners = list.list.slice();
  const buffer = Buffer.from(chunk);
  for (const entry of listeners) {
    if (entry.once) {
      list.remove(entry.id);
      if (list.count === 0) stream._r &= ~__TSR_R_DATA_LISTENING;
    }
    const fn = entry.fn;
    fn(buffer);
  }
}

// An 'error' event without a listener throws the error, as EventEmitter does.
function __tsrNodeEmitError(stream: __TsrNodeZlib, error: Error): void {
  const list = stream._onError;
  if (list.count === 0) throw error;
  const listeners = list.list.slice();
  for (const entry of listeners) {
    if (entry.once) list.remove(entry.id);
    const hook = entry.hook;
    if (hook !== null) {
      __tsrNodeRunHook(hook, error);
    } else {
      const fn = entry.fn;
      fn(error);
    }
  }
}

function __tsrNodeEmitUnpipe(dest: __TsrNodeZlib, source: __TsrNodeZlib): void {
  const list = dest._onUnpipe;
  if (list.count === 0) return;
  const listeners = list.list.slice();
  for (const entry of listeners) {
    if (entry.once) list.remove(entry.id);
    const fn = entry.fn;
    fn(source);
  }
}

// A step the runtime runs in a later tick (`process.nextTick`) or turn (`setImmediate`), with
// what it needs.
const __TSR_TICK_EMIT_READABLE = 1;
const __TSR_TICK_MAYBE_READ_MORE = 2;
const __TSR_TICK_RESUME = 3;
const __TSR_TICK_END_READABLE = 4;
const __TSR_TICK_ONWRITE_ERROR = 5;
const __TSR_TICK_AFTER_WRITE = 6;
const __TSR_TICK_AFTER_WRITE_INFO = 7;
const __TSR_TICK_FINISH = 8;
const __TSR_TICK_FINISH_MAYBE = 9;
const __TSR_TICK_ERROR_BUFFER = 10;
const __TSR_TICK_EMIT_ERROR_CLOSE = 11;
const __TSR_TICK_EMIT_CLOSE = 12;
const __TSR_TICK_ONWRITE = 13;
const __TSR_TICK_CHUNK_DONE = 14;
const __TSR_TICK_PASS = 15;

class __TsrNodeTick {
  stream: __TsrNodeZlib;
  kind: number;
  error: Error | null = null;
  cb: __TsrNodeCallback | null = null;
  count: number = 0;
  info: __TsrNodeAfterWriteTickInfo | null = null;
  input: Uint8Array = new Uint8Array(0);
  flush: number = 0;
  availOut: number = 0;

  constructor(stream: __TsrNodeZlib, kind: number) {
    this.stream = stream;
    this.kind = kind;
  }

  run(): void {
    __tsrNodeRunTick(this);
  }
}

function __tsrNodeNextTick(stream: __TsrNodeZlib, kind: number): __TsrNodeTick {
  const tick = new __TsrNodeTick(stream, kind);
  process.nextTick(() => tick.run());
  return tick;
}

function __tsrNodeRunTick(tick: __TsrNodeTick): void {
  const stream = tick.stream;
  const kind = tick.kind;
  if (kind === __TSR_TICK_EMIT_READABLE) __tsrNodeEmitReadableNow(stream);
  else if (kind === __TSR_TICK_MAYBE_READ_MORE) __tsrNodeMaybeReadMoreNow(stream);
  else if (kind === __TSR_TICK_RESUME) __tsrNodeResumeNow(stream);
  else if (kind === __TSR_TICK_END_READABLE) __tsrNodeEndReadableNow(stream);
  else if (kind === __TSR_TICK_ONWRITE_ERROR) {
    const error = tick.error;
    if (error !== null) __tsrNodeOnwriteError(stream, error, tick.cb);
  } else if (kind === __TSR_TICK_AFTER_WRITE) __tsrNodeAfterWrite(stream, tick.count, tick.cb);
  else if (kind === __TSR_TICK_AFTER_WRITE_INFO) {
    // afterWriteTick
    stream._w &= ~__TSR_W_AFTER_WRITE_TICK_INFO;
    stream._wAfterWriteTickInfo = null;
    const info = tick.info;
    if (info !== null) __tsrNodeAfterWrite(stream, info.count, info.cb);
  } else if (kind === __TSR_TICK_FINISH) __tsrNodeFinish(stream);
  else if (kind === __TSR_TICK_FINISH_MAYBE) {
    if (__tsrNodeNeedFinish(stream)) __tsrNodeFinish(stream);
    else stream._wPendingcb--;
  } else if (kind === __TSR_TICK_ERROR_BUFFER) __tsrNodeErrorBuffer(stream);
  else if (kind === __TSR_TICK_EMIT_ERROR_CLOSE) {
    const error = tick.error;
    if (error !== null) __tsrNodeEmitErrorNT(stream, error);
    __tsrNodeEmitCloseNT(stream);
  } else if (kind === __TSR_TICK_EMIT_CLOSE) __tsrNodeEmitCloseNT(stream);
  else if (kind === __TSR_TICK_ONWRITE) __tsrNodeOnwrite(stream, null);
  else if (kind === __TSR_TICK_CHUNK_DONE) __tsrNodeChunkDone(stream, tick.count);
  else if (kind === __TSR_TICK_PASS) __tsrNodePassDone(stream, tick.input, tick.flush, tick.availOut);
}

// ---- readable.js ----

// `Readable.prototype.on('data', fn)`.
function __tsrNodeAddData(stream: __TsrNodeZlib, listener: (chunk: Buffer) => void, once: boolean): number {
  const id = stream._onData.add(listener, once, false);
  stream._r |= __TSR_R_DATA_LISTENING;
  if ((stream._r & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) !== __TSR_R_HAS_FLOWING) {
    __tsrNodeResume(stream);
  }
  return id;
}

function __tsrNodeRemoveData(stream: __TsrNodeZlib, id: number): void {
  stream._onData.remove(id);
  if (stream._onData.count === 0) stream._r &= ~__TSR_R_DATA_LISTENING;
}

function __tsrNodeCanPushMore(stream: __TsrNodeZlib): boolean {
  return (stream._r & __TSR_R_ENDED) === 0 && (stream._rLength < stream._rHighWaterMark || stream._rLength === 0);
}

// `push(chunk)` (`readableAddChunkPushByteMode`); `null` ends the stream.
function __tsrNodePush(stream: __TsrNodeZlib, chunk: Uint8Array | null): boolean {
  if (chunk === null) {
    stream._r &= ~__TSR_R_READING;
    __tsrNodeOnEofChunk(stream);
    return false;
  }
  if (chunk.length <= 0) {
    stream._r &= ~__TSR_R_READING;
    __tsrNodeMaybeReadMore(stream);
    return __tsrNodeCanPushMore(stream);
  }
  if ((stream._r & __TSR_R_ENDED) !== 0) {
    __tsrNodeErrorOrDestroy(stream, __tsrError_ERR_STREAM_PUSH_AFTER_EOF(), false);
    return false;
  }
  if ((stream._r & (__TSR_DESTROYED | __TSR_ERRORED)) !== 0) {
    return false;
  }
  stream._r &= ~__TSR_R_READING;
  __tsrNodeAddChunk(stream, chunk);
  return __tsrNodeCanPushMore(stream);
}

function __tsrNodeClearAwaitDrain(stream: __TsrNodeZlib): void {
  // (`awaitDrainWriters.clear()` for a set, `= null` otherwise.)
  stream._rAwaitDrain = [];
}

function __tsrNodeAddChunk(stream: __TsrNodeZlib, chunk: Uint8Array): void {
  if ((stream._r & (__TSR_R_FLOWING | __TSR_R_SYNC | __TSR_R_DATA_LISTENING)) === (__TSR_R_FLOWING | __TSR_R_DATA_LISTENING)
      && stream._rLength === 0) {
    __tsrNodeClearAwaitDrain(stream);
    stream._r |= __TSR_R_DATA_EMITTED;
    __tsrNodeEmitData(stream, chunk);
  } else {
    stream._rLength += chunk.length;
    stream._rBuffer.push(chunk);
    if ((stream._r & __TSR_R_NEED_READABLE) !== 0) __tsrNodeEmitReadable(stream);
  }
  __tsrNodeMaybeReadMore(stream);
}

function __tsrNodeHowMuchToRead(stream: __TsrNodeZlib, n: number): number {
  if (n <= 0 || (stream._rLength === 0 && (stream._r & __TSR_R_ENDED) !== 0)) return 0;
  if (Number.isNaN(n)) {
    // Only flow one buffer at a time.
    if ((stream._r & __TSR_R_FLOWING) !== 0 && stream._rLength !== 0) return stream._rBuffer[stream._rBufferIndex]!.length;
    return stream._rLength;
  }
  if (n <= stream._rLength) return n;
  return (stream._r & __TSR_R_ENDED) !== 0 ? stream._rLength : 0;
}

// `read()` (`n` NaN) and `read(0)`, the only reads a zlib stream's own code makes.
function __tsrNodeRead(stream: __TsrNodeZlib, nOrig: number): Uint8Array | null {
  let n = nOrig;
  if (n !== 0) stream._r &= ~__TSR_R_EMITTED_READABLE;
  if (n === 0 && (stream._r & __TSR_R_NEED_READABLE) !== 0
      && ((stream._rHighWaterMark !== 0 ? stream._rLength >= stream._rHighWaterMark : stream._rLength > 0)
        || (stream._r & __TSR_R_ENDED) !== 0)) {
    if (stream._rLength === 0 && (stream._r & __TSR_R_ENDED) !== 0) __tsrNodeEndReadable(stream);
    else __tsrNodeEmitReadable(stream);
    return null;
  }
  n = __tsrNodeHowMuchToRead(stream, n);
  if (n === 0 && (stream._r & __TSR_R_ENDED) !== 0) {
    if (stream._rLength === 0) __tsrNodeEndReadable(stream);
    return null;
  }
  let doRead = (stream._r & __TSR_R_NEED_READABLE) !== 0;
  if (stream._rLength === 0 || stream._rLength - n < stream._rHighWaterMark) doRead = true;
  // (Node.js sets doRead to false when reading, ended, destroyed, errored or not constructed.)
  if ((stream._r & (__TSR_R_READING | __TSR_R_ENDED | __TSR_DESTROYED | __TSR_ERRORED | __TSR_CONSTRUCTED)) === __TSR_CONSTRUCTED
      && doRead) {
    stream._r |= __TSR_R_READING | __TSR_R_SYNC;
    if (stream._rLength === 0) stream._r |= __TSR_R_NEED_READABLE;
    __tsrNodeTransformRead(stream);
    stream._r &= ~__TSR_R_SYNC;
    if ((stream._r & __TSR_R_READING) === 0) n = __tsrNodeHowMuchToRead(stream, nOrig);
  }
  let ret: Uint8Array | null = null;
  if (n > 0) ret = __tsrNodeFromList(stream, n);
  if (ret === null) {
    if (stream._rLength <= stream._rHighWaterMark) stream._r |= __TSR_R_NEED_READABLE;
    n = 0;
  } else {
    stream._rLength -= n;
    __tsrNodeClearAwaitDrain(stream);
  }
  if (stream._rLength === 0) {
    if ((stream._r & __TSR_R_ENDED) === 0) stream._r |= __TSR_R_NEED_READABLE;
    if (nOrig !== n && (stream._r & __TSR_R_ENDED) !== 0) __tsrNodeEndReadable(stream);
  }
  if (ret !== null && (stream._r & (__TSR_ERROR_EMITTED | __TSR_CLOSE_EMITTED)) === 0) {
    stream._r |= __TSR_R_DATA_EMITTED;
    __tsrNodeEmitData(stream, ret);
  }
  return ret;
}

// `fromList(n, state)`. The stream's own reads take a whole number of buffers: the first in
// flowing mode, else all of them.
function __tsrNodeFromList(stream: __TsrNodeZlib, n: number): Uint8Array | null {
  if (stream._rLength === 0) return null;
  const idx = stream._rBufferIndex;
  const len = stream._rBuffer.length;
  if (n >= stream._rLength && len - idx !== 1) {
    const ret = new Uint8Array(stream._rLength);
    let i = 0;
    for (let at = idx; at < len; at++) {
      ret.set(stream._rBuffer[at]!, i);
      i += stream._rBuffer[at]!.length;
    }
    stream._rBuffer = [];
    stream._rBufferIndex = 0;
    return ret;
  }
  const first = stream._rBuffer[idx]!.slice();
  if (idx + 1 === len) {
    stream._rBuffer = [];
    stream._rBufferIndex = 0;
  } else {
    stream._rBufferIndex = idx + 1;
  }
  return first;
}

function __tsrNodeOnEofChunk(stream: __TsrNodeZlib): void {
  if ((stream._r & __TSR_R_ENDED) !== 0) return;
  stream._r |= __TSR_R_ENDED;
  if ((stream._r & __TSR_R_SYNC) !== 0) {
    __tsrNodeEmitReadable(stream);
  } else {
    stream._r &= ~__TSR_R_NEED_READABLE;
    stream._r |= __TSR_R_EMITTED_READABLE;
    __tsrNodeEmitReadableNow(stream);
  }
}

function __tsrNodeEmitReadable(stream: __TsrNodeZlib): void {
  stream._r &= ~__TSR_R_NEED_READABLE;
  if ((stream._r & __TSR_R_EMITTED_READABLE) === 0) {
    stream._r |= __TSR_R_EMITTED_READABLE;
    __tsrNodeNextTick(stream, __TSR_TICK_EMIT_READABLE);
  }
}

// `emitReadable_` (no 'readable' listeners: the event itself has none to run).
function __tsrNodeEmitReadableNow(stream: __TsrNodeZlib): void {
  if ((stream._r & (__TSR_DESTROYED | __TSR_ERRORED)) === 0 && (stream._rLength !== 0 || (stream._r & __TSR_R_ENDED) !== 0)) {
    stream._r &= ~__TSR_R_EMITTED_READABLE;
  }
  if ((stream._r & (__TSR_R_FLOWING | __TSR_R_ENDED)) === 0 && stream._rLength <= stream._rHighWaterMark) {
    stream._r |= __TSR_R_NEED_READABLE;
  }
  __tsrNodeFlow(stream);
}

function __tsrNodeMaybeReadMore(stream: __TsrNodeZlib): void {
  if ((stream._r & (__TSR_R_READING_MORE | __TSR_R_READING | __TSR_CONSTRUCTED)) === __TSR_CONSTRUCTED) {
    stream._r |= __TSR_R_READING_MORE;
    __tsrNodeNextTick(stream, __TSR_TICK_MAYBE_READ_MORE);
  }
}

function __tsrNodeMaybeReadMoreNow(stream: __TsrNodeZlib): void {
  while ((stream._r & (__TSR_R_READING | __TSR_R_ENDED)) === 0
      && (stream._rLength < stream._rHighWaterMark || ((stream._r & __TSR_R_FLOWING) !== 0 && stream._rLength === 0))) {
    const len = stream._rLength;
    __tsrNodeRead(stream, 0);
    if (len === stream._rLength) break;
  }
  stream._r &= ~__TSR_R_READING_MORE;
}

function __tsrNodeResume(stream: __TsrNodeZlib): void {
  if ((stream._r & __TSR_R_FLOWING) === 0) {
    stream._r |= __TSR_R_HAS_FLOWING;
    if ((stream._r & __TSR_R_READABLE_LISTENING) === 0) stream._r |= __TSR_R_FLOWING;
    else stream._r &= ~__TSR_R_FLOWING;
    if ((stream._r & __TSR_R_RESUME_SCHEDULED) === 0) {
      stream._r |= __TSR_R_RESUME_SCHEDULED;
      __tsrNodeNextTick(stream, __TSR_TICK_RESUME);
    }
  }
  stream._r |= __TSR_R_HAS_PAUSED;
  stream._r &= ~__TSR_R_PAUSED;
}

function __tsrNodeResumeNow(stream: __TsrNodeZlib): void {
  if ((stream._r & __TSR_R_READING) === 0) __tsrNodeRead(stream, 0);
  stream._r &= ~__TSR_R_RESUME_SCHEDULED;
  __tsrNodeEmitVoid(stream._onResume);
  __tsrNodeFlow(stream);
  if ((stream._r & (__TSR_R_FLOWING | __TSR_R_READING)) === __TSR_R_FLOWING) __tsrNodeRead(stream, 0);
}

function __tsrNodePause(stream: __TsrNodeZlib): void {
  if ((stream._r & (__TSR_R_HAS_FLOWING | __TSR_R_FLOWING)) !== __TSR_R_HAS_FLOWING) {
    stream._r |= __TSR_R_HAS_FLOWING;
    stream._r &= ~__TSR_R_FLOWING;
    __tsrNodeEmitVoid(stream._onPause);
  }
  stream._r |= __TSR_R_HAS_PAUSED | __TSR_R_PAUSED;
}

function __tsrNodeFlow(stream: __TsrNodeZlib): void {
  while ((stream._r & __TSR_R_FLOWING) !== 0 && __tsrNodeRead(stream, NaN) !== null);
}

function __tsrNodeEndReadable(stream: __TsrNodeZlib): void {
  if ((stream._r & __TSR_R_END_EMITTED) === 0) {
    stream._r |= __TSR_R_ENDED;
    __tsrNodeNextTick(stream, __TSR_TICK_END_READABLE);
  }
}

function __tsrNodeEndReadableNow(stream: __TsrNodeZlib): void {
  if ((stream._r & (__TSR_ERRORED | __TSR_CLOSE_EMITTED | __TSR_R_END_EMITTED)) === 0 && stream._rLength === 0) {
    stream._r |= __TSR_R_END_EMITTED;
    __tsrNodeEmitVoid(stream._onEnd);
    // (A zlib stream allows half-open: its writable side is not ended here.)
    if ((stream._r & __TSR_AUTO_DESTROY) !== 0) {
      // A duplex stream is destroyed once its writable side has finished too.
      const autoDestroy = (stream._w & __TSR_AUTO_DESTROY) !== 0 && (stream._w & __TSR_W_FINISHED) !== 0;
      if (autoDestroy) __tsrNodeWritableDestroy(stream, null);
    }
  }
}

// `src.pipe(dest)`: the state its listeners share (`doEnd`: end the destination when the source
// ends; pipeline's pipe does that itself).
class __TsrNodePipe {
  src: __TsrNodeZlib;
  dest: __TsrNodeZlib;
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

  constructor(src: __TsrNodeZlib, dest: __TsrNodeZlib, doEnd: boolean) {
    this.src = src;
    this.dest = dest;
    this.doEnd = doEnd;
  }

  unpipe(): void {
    __tsrNodeUnpipe(this.src, this.dest);
  }

  // `endFn`: `onend` (end the destination) or `unpipe`.
  endFn(): void {
    if (this.doEnd) __tsrNodeEnd(this.dest, null, null);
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
    if (src._rAwaitDrain.length === 0 && (src._r & __TSR_R_DATA_LISTENING) !== 0) __tsrNodeResume(src);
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
    __tsrNodeRemoveData(src, this.dataId);
    this.cleanedUp = true;
    if (this.ondrainSet && (src._rAwaitDrainSet || src._rAwaitDrain.length !== 0) && (dest._w & __TSR_W_NEED_DRAIN) !== 0) {
      this.ondrain();
    }
  }

  onunpipe(readable: __TsrNodeZlib): void {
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
      __tsrNodePause(src);
    }
    if (!this.ondrainSet) {
      this.ondrainSet = true;
      const pipe = this;
      this.ondrainId = dest._onDrain.add(() => pipe.ondrain(), false, false);
    }
  }

  ondata(chunk: Buffer): void {
    const ret = this.dest._writeBuffer(chunk);
    if (ret === false) this.pause();
  }

  onclose(): void {
    this.dest._onFinish.remove(this.finishId);
    this.unpipe();
  }

  onfinish(): void {
    this.dest._onClose.remove(this.closeId);
    this.unpipe();
  }
}

function __tsrNodePipeOnError(pipe: __TsrNodePipe, error: Error): void {
  const dest = pipe.dest;
  pipe.unpipe();
  dest._onError.remove(pipe.errorId);
  if (dest._onError.count === 0) {
    if ((dest._w & __TSR_ERROR_EMITTED) === 0) __tsrNodeErrorOrDestroy(dest, error, false);
    else __tsrNodeEmitError(dest, error);
  }
}

function __tsrNodePipe(src: __TsrNodeZlib, dest: __TsrNodeZlib, doEnd: boolean): __TsrNodeZlib {
  if (src._rPipes.length === 1 && (src._r & __TSR_R_MULTI_AWAIT_DRAIN) === 0) {
    src._r |= __TSR_R_MULTI_AWAIT_DRAIN;
    src._rAwaitDrainSet = true;
  }
  src._rPipes.push(dest);
  const pipe = new __TsrNodePipe(src, dest, doEnd);
  if ((src._r & __TSR_R_END_EMITTED) !== 0) process.nextTick(() => pipe.endFn());
  else pipe.endId = src._onEnd.add(() => pipe.endFn(), true, false);
  pipe.unpipeId = dest._onUnpipe.add((readable: __TsrNodeZlib) => pipe.onunpipe(readable), false, false);
  pipe.dataId = __tsrNodeAddData(src, (chunk: Buffer) => pipe.ondata(chunk), false);
  // The destination's error handler runs before the program's (prependListener).
  const hook = new __TsrNodeHook(__TSR_HOOK_PIPE);
  hook.pipe = pipe;
  pipe.errorId = __tsrNodeAddErrorHook(dest, hook, false, true);
  pipe.closeId = dest._onClose.add(() => pipe.onclose(), true, false);
  pipe.finishId = dest._onFinish.add(() => pipe.onfinish(), true, false);
  // (`dest.emit('pipe', src)`: no listeners.)
  if (dest.writableNeedDrain === true) {
    pipe.pause();
  } else if ((src._r & __TSR_R_FLOWING) === 0) {
    __tsrNodeResume(src);
  }
  return dest;
}

function __tsrNodeUnpipe(src: __TsrNodeZlib, dest: __TsrNodeZlib | null): __TsrNodeZlib {
  if (src._rPipes.length === 0) return src;
  if (dest === null) {
    const dests = src._rPipes.slice();
    src._rPipes = [];
    __tsrNodePause(src);
    for (let i = 0; i < dests.length; i++) __tsrNodeEmitUnpipe(dests[i]!, src);
    return src;
  }
  const index = __tsrNodeIndexOf(src._rPipes, dest);
  if (index === -1) return src;
  src._rPipes = __tsrNodeRemoveAt(src._rPipes, index);
  if (src._rPipes.length === 0) __tsrNodePause(src);
  __tsrNodeEmitUnpipe(dest, src);
  return src;
}

// ---- writable.js ----

// `_write(stream, chunk, encoding, cb)`: null, or the error of a write after the end.
function __tsrNodeWrite(stream: __TsrNodeZlib, chunk: Uint8Array, cb: __TsrNodeCallback | null): Error | null {
  let err: Error | null = null;
  if ((stream._w & __TSR_W_ENDING) !== 0) err = __tsrError_ERR_STREAM_WRITE_AFTER_END();
  else if ((stream._w & __TSR_DESTROYED) !== 0) err = __tsrError_ERR_STREAM_DESTROYED('write');
  if (err !== null) {
    const error = err;
    if (cb !== null) {
      const callback = cb;
      process.nextTick(() => callback.call(error));
    }
    __tsrNodeErrorOrDestroy(stream, error, true);
    stream._lastWriteResult = false;
    return error;
  }
  stream._wPendingcb++;
  stream._lastWriteResult = __tsrNodeWriteOrBuffer(stream, chunk, cb);
  return null;
}

function __tsrNodeWriteOrBuffer(stream: __TsrNodeZlib, chunk: Uint8Array, callback: __TsrNodeCallback | null): boolean {
  const len = chunk.length;
  stream._wLength += len;
  if ((stream._w & (__TSR_W_WRITING | __TSR_ERRORED | __TSR_CONSTRUCTED)) !== __TSR_CONSTRUCTED) {
    if ((stream._w & __TSR_W_BUFFERED) === 0) {
      stream._w |= __TSR_W_BUFFERED;
      stream._wBuffered = [];
    }
    stream._wBuffered.push(new __TsrNodeWriteRequest(chunk, callback));
    if ((stream._w & __TSR_W_ALL_NOOP) !== 0 && callback !== null) stream._w &= ~__TSR_W_ALL_NOOP;
  } else {
    stream._wWritelen = len;
    stream._wWritecb = callback;
    stream._w |= __TSR_W_WRITING | __TSR_W_SYNC | __TSR_W_EXPECT_WRITE_CB;
    __tsrNodeTransformWrite(stream, chunk);
    stream._w &= ~__TSR_W_SYNC;
  }
  const ret = stream._wLength < stream._wHighWaterMark || stream._wLength === 0;
  if (!ret) stream._w |= __TSR_W_NEED_DRAIN;
  return ret && (stream._w & (__TSR_DESTROYED | __TSR_ERRORED)) === 0;
}

function __tsrNodeDoWrite(stream: __TsrNodeZlib, len: number, chunk: Uint8Array, cb: __TsrNodeCallback | null): void {
  stream._wWritelen = len;
  stream._wWritecb = cb;
  stream._w |= __TSR_W_WRITING | __TSR_W_SYNC | __TSR_W_EXPECT_WRITE_CB;
  if ((stream._w & __TSR_DESTROYED) !== 0) __tsrNodeOnwrite(stream, __tsrError_ERR_STREAM_DESTROYED('write'));
  else __tsrNodeTransformWrite(stream, chunk);
  stream._w &= ~__TSR_W_SYNC;
}

function __tsrNodeOnwriteError(stream: __TsrNodeZlib, er: Error, cb: __TsrNodeCallback | null): void {
  --stream._wPendingcb;
  if (cb !== null) cb.call(er);
  __tsrNodeErrorBuffer(stream);
  __tsrNodeErrorOrDestroy(stream, er, false);
}

// `state.onwrite(er)`.
function __tsrNodeOnwrite(stream: __TsrNodeZlib, er: Error | null): void {
  if ((stream._w & __TSR_W_EXPECT_WRITE_CB) === 0) {
    __tsrNodeErrorOrDestroy(stream, __tsrError_ERR_MULTIPLE_CALLBACK(), false);
    return;
  }
  const sync = (stream._w & __TSR_W_SYNC) !== 0;
  const cb = stream._wWritecb;
  stream._wWritecb = null;
  stream._w &= ~(__TSR_W_WRITING | __TSR_W_EXPECT_WRITE_CB);
  stream._wLength -= stream._wWritelen;
  stream._wWritelen = 0;
  if (er !== null) {
    const error = er;
    if ((stream._w & __TSR_ERRORED) === 0) {
      stream._wErrored = error;
      stream._w |= __TSR_ERRORED;
    }
    if ((stream._r & __TSR_ERRORED) === 0) {
      stream._rErrored = error;
      stream._r |= __TSR_ERRORED;
    }
    if (sync) {
      const tick = __tsrNodeNextTick(stream, __TSR_TICK_ONWRITE_ERROR);
      tick.error = error;
      tick.cb = cb;
    }
    else __tsrNodeOnwriteError(stream, error, cb);
  } else {
    if ((stream._w & __TSR_W_BUFFERED) !== 0) __tsrNodeClearBuffer(stream);
    if (sync) {
      const needDrain = (stream._w & __TSR_W_NEED_DRAIN) !== 0 && stream._wLength === 0;
      // (Node.js tests `state & kDestroyed !== 0`, which is the object mode bit.)
      const needTick = needDrain || (stream._w & __TSR_OBJECT_MODE) !== 0 || cb !== null;
      if (cb === null) {
        if ((stream._w & __TSR_W_AFTER_WRITE_PENDING) === 0 && needTick) {
          __tsrNodeNextTick(stream, __TSR_TICK_AFTER_WRITE).count = 1;
          stream._w |= __TSR_W_AFTER_WRITE_PENDING;
        } else {
          stream._wPendingcb--;
          if ((stream._w & __TSR_W_ENDING) !== 0) __tsrNodeFinishMaybe(stream, true);
        }
      } else {
        // (Node.js counts writes with the same callback in one tick here. A zlib stream's
        // transform calls back after its pass, never synchronously, so this branch is not
        // reached with one tick pending.)
        if (needTick) {
          const next = new __TsrNodeAfterWriteTickInfo(1, cb);
          stream._wAfterWriteTickInfo = next;
          __tsrNodeNextTick(stream, __TSR_TICK_AFTER_WRITE_INFO).info = next;
          stream._w |= __TSR_W_AFTER_WRITE_PENDING | __TSR_W_AFTER_WRITE_TICK_INFO;
        } else {
          stream._wPendingcb--;
          if ((stream._w & __TSR_W_ENDING) !== 0) __tsrNodeFinishMaybe(stream, true);
        }
      }
    } else {
      __tsrNodeAfterWrite(stream, 1, cb);
    }
  }
}

function __tsrNodeAfterWrite(stream: __TsrNodeZlib, count: number, cb: __TsrNodeCallback | null): void {
  stream._w &= ~__TSR_W_AFTER_WRITE_PENDING;
  const needDrain = (stream._w & (__TSR_W_ENDING | __TSR_W_NEED_DRAIN | __TSR_DESTROYED)) === __TSR_W_NEED_DRAIN && stream._wLength === 0;
  if (needDrain) {
    stream._w &= ~__TSR_W_NEED_DRAIN;
    __tsrNodeEmitVoid(stream._onDrain);
  }
  let left = count;
  while (left-- > 0) {
    stream._wPendingcb--;
    if (cb !== null) cb.call(null);
  }
  if ((stream._w & __TSR_DESTROYED) !== 0) __tsrNodeErrorBuffer(stream);
  if ((stream._w & __TSR_W_ENDING) !== 0) __tsrNodeFinishMaybe(stream, true);
}

function __tsrNodeErrorBuffer(stream: __TsrNodeZlib): void {
  if ((stream._w & __TSR_W_WRITING) !== 0) return;
  if ((stream._w & __TSR_W_BUFFERED) !== 0) {
    for (let n = stream._wBufferedIndex; n < stream._wBuffered.length; ++n) {
      const request = stream._wBuffered[n]!;
      if (request.taken) continue;
      stream._wLength -= request.chunk.length;
      const callback = request.callback;
      const errored = stream._wErrored;
      if (callback !== null) callback.call(errored !== null ? errored : __tsrError_ERR_STREAM_DESTROYED('write'));
    }
  }
  const errored = stream._wErrored;
  __tsrNodeCallFinishedCallbacks(stream, errored !== null ? errored : __tsrError_ERR_STREAM_DESTROYED('end'));
  __tsrNodeResetBuffer(stream);
}

function __tsrNodeResetBuffer(stream: __TsrNodeZlib): void {
  stream._wBuffered = [];
  stream._wBufferedIndex = 0;
  stream._w |= __TSR_W_ALL_BUFFERS | __TSR_W_ALL_NOOP;
  stream._w &= ~__TSR_W_BUFFERED;
}

function __tsrNodeClearBuffer(stream: __TsrNodeZlib): void {
  if ((stream._w & (__TSR_DESTROYED | __TSR_W_BUFFER_PROCESSING | __TSR_W_BUFFERED | __TSR_CONSTRUCTED))
      !== (__TSR_W_BUFFERED | __TSR_CONSTRUCTED)) return;
  const bufferedIndex = stream._wBufferedIndex;
  const bufferedLength = stream._wBuffered.length - bufferedIndex;
  if (bufferedLength === 0) return;
  let i = bufferedIndex;
  stream._w |= __TSR_W_BUFFER_PROCESSING;
  do {
    // (Node.js clears the entry it takes.)
    const request = stream._wBuffered[i++]!;
    request.taken = true;
    __tsrNodeDoWrite(stream, request.chunk.length, request.chunk, request.callback);
  } while (i < stream._wBuffered.length && (stream._w & __TSR_W_WRITING) === 0);
  if (i === stream._wBuffered.length) __tsrNodeResetBuffer(stream);
  else stream._wBufferedIndex = i;
  stream._w &= ~__TSR_W_BUFFER_PROCESSING;
}

// `end(chunk, cb)`.
function __tsrNodeEnd(stream: __TsrNodeZlib, chunk: Uint8Array | null, cb: __TsrNodeCallback | null): __TsrNodeZlib {
  let err: Error | null = null;
  if (chunk !== null) err = __tsrNodeWrite(stream, chunk, null);
  if (err !== null) {
    // (The write's error.)
  } else if ((stream._w & (__TSR_W_ENDING | __TSR_ERRORED)) === 0) {
    stream._w |= __TSR_W_ENDING;
    __tsrNodeFinishMaybe(stream, true);
    stream._w |= __TSR_W_ENDED;
  } else if ((stream._w & __TSR_W_FINISHED) !== 0) {
    err = __tsrError_ERR_STREAM_ALREADY_FINISHED('end');
  } else if ((stream._w & __TSR_DESTROYED) !== 0) {
    err = __tsrError_ERR_STREAM_DESTROYED('end');
  }
  if (cb !== null) {
    const callback = cb;
    const errored = stream._wErrored;
    if (err !== null) {
      const error = err;
      process.nextTick(() => callback.call(error));
    } else if ((stream._w & __TSR_ERRORED) !== 0 && errored !== null) {
      process.nextTick(() => callback.call(errored));
    } else if ((stream._w & __TSR_W_FINISHED) !== 0) {
      process.nextTick(() => callback.call(null));
    } else {
      stream._w |= __TSR_W_ON_FINISHED;
      stream._wOnFinished.push(callback);
    }
  }
  return stream;
}

function __tsrNodeNeedFinish(stream: __TsrNodeZlib): boolean {
  return (stream._w & (__TSR_W_ENDING | __TSR_DESTROYED | __TSR_CONSTRUCTED | __TSR_W_FINISHED | __TSR_W_WRITING
    | __TSR_ERROR_EMITTED | __TSR_CLOSE_EMITTED | __TSR_ERRORED | __TSR_W_BUFFERED)) === (__TSR_W_ENDING | __TSR_CONSTRUCTED)
    && stream._wLength === 0;
}

function __tsrNodeOnFinish(stream: __TsrNodeZlib, err: Error | null): void {
  if ((stream._w & __TSR_W_PREFINISHED) !== 0) {
    __tsrNodeErrorOrDestroy(stream, err !== null ? err : __tsrError_ERR_MULTIPLE_CALLBACK(), false);
    return;
  }
  stream._wPendingcb--;
  if (err !== null) {
    __tsrNodeCallFinishedCallbacks(stream, err);
    __tsrNodeErrorOrDestroy(stream, err, (stream._w & __TSR_W_SYNC) !== 0);
  } else if (__tsrNodeNeedFinish(stream)) {
    stream._w |= __TSR_W_PREFINISHED;
    // 'prefinish': Transform's listener (the only one).
    __tsrNodeTransformPrefinish(stream);
    stream._wPendingcb++;
    __tsrNodeNextTick(stream, __TSR_TICK_FINISH);
  }
}

function __tsrNodePrefinish(stream: __TsrNodeZlib): void {
  if ((stream._w & (__TSR_W_PREFINISHED | __TSR_W_FINAL_CALLED)) !== 0) return;
  if ((stream._w & __TSR_DESTROYED) === 0) {
    // ZlibBase's `_final` calls back at once.
    stream._w |= __TSR_W_FINAL_CALLED | __TSR_W_SYNC;
    stream._wPendingcb++;
    __tsrNodeOnFinish(stream, null);
    stream._w &= ~__TSR_W_SYNC;
  } else {
    stream._w |= __TSR_W_FINAL_CALLED | __TSR_W_PREFINISHED;
    // 'prefinish': Transform's listener (the only one).
    __tsrNodeTransformPrefinish(stream);
  }
}

function __tsrNodeFinishMaybe(stream: __TsrNodeZlib, sync: boolean): void {
  if (__tsrNodeNeedFinish(stream)) {
    __tsrNodePrefinish(stream);
    if (stream._wPendingcb === 0) {
      if (sync) {
        stream._wPendingcb++;
        __tsrNodeNextTick(stream, __TSR_TICK_FINISH_MAYBE);
      } else if (__tsrNodeNeedFinish(stream)) {
        stream._wPendingcb++;
        __tsrNodeFinish(stream);
      }
    }
  }
}

function __tsrNodeFinish(stream: __TsrNodeZlib): void {
  stream._wPendingcb--;
  stream._w |= __TSR_W_FINISHED;
  __tsrNodeCallFinishedCallbacks(stream, null);
  __tsrNodeEmitVoid(stream._onFinish);
  if ((stream._w & __TSR_AUTO_DESTROY) !== 0) {
    const autoDestroy = (stream._r & __TSR_AUTO_DESTROY) !== 0 && (stream._r & __TSR_R_END_EMITTED) !== 0;
    if (autoDestroy) __tsrNodeWritableDestroy(stream, null);
  }
}

function __tsrNodeCallFinishedCallbacks(stream: __TsrNodeZlib, err: Error | null): void {
  if ((stream._w & __TSR_W_ON_FINISHED) === 0) return;
  const callbacks = stream._wOnFinished.slice();
  stream._wOnFinished = [];
  stream._w &= ~__TSR_W_ON_FINISHED;
  for (let i = 0; i < callbacks.length; i++) {
    callbacks[i]!.call(err);
  }
}

// ---- destroy.js ----

// `Writable.prototype.destroy` (a Duplex's).
function __tsrNodeWritableDestroy(stream: __TsrNodeZlib, err: Error | null): void {
  if ((stream._w & (__TSR_W_BUFFERED | __TSR_W_ON_FINISHED)) !== 0 && (stream._w & __TSR_DESTROYED) === 0) {
    __tsrNodeNextTick(stream, __TSR_TICK_ERROR_BUFFER);
  }
  __tsrNodeDestroy(stream, err);
}

function __tsrNodeCheckError(stream: __TsrNodeZlib, err: Error | null): void {
  if (err !== null) {
    if ((stream._w & __TSR_ERRORED) === 0) {
      stream._wErrored = err;
      stream._w |= __TSR_ERRORED;
    }
    if ((stream._r & __TSR_ERRORED) === 0) {
      stream._rErrored = err;
      stream._r |= __TSR_ERRORED;
    }
  }
}

function __tsrNodeDestroy(stream: __TsrNodeZlib, err: Error | null): void {
  if ((stream._w & __TSR_DESTROYED) !== 0 || (stream._r & __TSR_DESTROYED) !== 0) return;
  __tsrNodeCheckError(stream, err);
  stream._w |= __TSR_DESTROYED;
  stream._r |= __TSR_DESTROYED;
  // `_destroy`: ZlibBase's closes the handle, then calls back.
  __tsrNodeZlibClose(stream);
  __tsrNodeCheckError(stream, err);
  stream._w |= __TSR_CLOSED;
  stream._r |= __TSR_CLOSED;
  if (err !== null) {
    __tsrNodeNextTick(stream, __TSR_TICK_EMIT_ERROR_CLOSE).error = err;
  } else {
    __tsrNodeNextTick(stream, __TSR_TICK_EMIT_CLOSE);
  }
}

function __tsrNodeEmitCloseNT(stream: __TsrNodeZlib): void {
  stream._w |= __TSR_CLOSE_EMITTED;
  stream._r |= __TSR_CLOSE_EMITTED;
  if ((stream._w & __TSR_EMIT_CLOSE) !== 0 || (stream._r & __TSR_EMIT_CLOSE) !== 0) __tsrNodeEmitVoid(stream._onClose);
}

function __tsrNodeEmitErrorNT(stream: __TsrNodeZlib, err: Error): void {
  if ((stream._w & __TSR_ERROR_EMITTED) !== 0 || (stream._r & __TSR_ERROR_EMITTED) !== 0) return;
  stream._w |= __TSR_ERROR_EMITTED;
  stream._r |= __TSR_ERROR_EMITTED;
  __tsrNodeEmitError(stream, err);
}

function __tsrNodeErrorOrDestroy(stream: __TsrNodeZlib, err: Error, sync: boolean): void {
  if ((stream._w & __TSR_DESTROYED) !== 0 || (stream._r & __TSR_DESTROYED) !== 0) return;
  // Zlib streams destroy themselves (autoDestroy).
  __tsrNodeWritableDestroy(stream, err);
}

// ---- transform.js ----

function __tsrNodeTransformPrefinish(stream: __TsrNodeZlib): void {
  // `final`: ZlibBase's `_flush` writes an empty chunk with the finishing flush.
  if (!stream.destroyed) {
    // (ZlibBase's transform never calls back with an error: an error destroys the stream.)
    __tsrNodeZlibTransform(stream, new Uint8Array(0), __TSR_DONE_FLUSH);
  } else {
    __tsrNodePush(stream, null);
  }
}

// `Transform.prototype._write`.
function __tsrNodeTransformWrite(stream: __TsrNodeZlib, chunk: Uint8Array): void {
  stream._writeLength = stream._rLength;
  __tsrNodeZlibTransform(stream, chunk, __TSR_DONE_WRITE);
}

// The callback `_transform` gets from `_write` (the readable side's length then is
// `_writeLength`).
function __tsrNodeTransformWriteDone(stream: __TsrNodeZlib): void {
  if ((stream._r & __TSR_R_ENDED) !== 0) {
    __tsrNodeNextTick(stream, __TSR_TICK_ONWRITE);
  } else if ((stream._w & __TSR_W_ENDED) !== 0 || stream._writeLength === stream._rLength || stream._rLength < stream._rHighWaterMark) {
    __tsrNodeOnwrite(stream, null);
  } else {
    stream._kCallback = true;
  }
}

// What a chunk's processing calls back when its passes are done (`_transform`'s callback).
const __TSR_DONE_WRITE = 1;
const __TSR_DONE_FLUSH = 2;

// `_transform`'s callback with an error: the write's `onwrite(er)`; `final`'s (called from
// 'prefinish' without a callback) destroys the stream.
function __tsrNodeChunkFailed(stream: __TsrNodeZlib, kind: number, err: Error): void {
  if (kind === __TSR_DONE_WRITE) __tsrNodeOnwrite(stream, err);
  else if (kind === __TSR_DONE_FLUSH) __tsrNodeWritableDestroy(stream, err);
}

function __tsrNodeChunkDone(stream: __TsrNodeZlib, kind: number): void {
  if (kind === __TSR_DONE_WRITE) __tsrNodeTransformWriteDone(stream);
  else if (kind === __TSR_DONE_FLUSH) __tsrNodePush(stream, null);
}

// `_read`: ZlibBase's next pass when it waits for the readable side, then
// `Transform.prototype._read`.
function __tsrNodeTransformRead(stream: __TsrNodeZlib): void {
  if (stream._readHook) {
    stream._readHook = false;
    stream._hAvailOutBefore = stream._chunkSize - stream._outOffset;
    __tsrNodeHandleWrite(stream);
  }
  if (stream._kCallback) {
    stream._kCallback = false;
    __tsrNodeOnwrite(stream, null);
  }
}

// ---- zlib.js ----

// `ZlibBase.prototype._transform`: the finishing flush for the last chunk.
function __tsrNodeZlibTransform(stream: __TsrNodeZlib, chunk: Uint8Array, cb: number): void {
  let flushFlag = stream._defaultFlushFlag;
  if ((stream._w & __TSR_W_ENDING) !== 0 && stream._wLength === chunk.length) {
    // maxFlush(flush, finishFlush): the finishing flush is the stronger.
    flushFlag = stream._finishFlushFlag;
  }
  __tsrNodeProcessChunk(stream, chunk, flushFlag, cb);
}

function __tsrNodeProcessChunk(stream: __TsrNodeZlib, chunk: Uint8Array, flushFlag: number, cb: number): void {
  if (!stream._handleOpen) {
    __tsrNodeNextTick(stream, __TSR_TICK_CHUNK_DONE).count = cb;
    return;
  }
  stream._hBuffer = chunk;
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
  const tick = new __TsrNodeTick(stream, __TSR_TICK_PASS);
  tick.input = input;
  tick.flush = flush;
  tick.availOut = availOut;
  __tsrZlibHandleTurn(() => tick.run());
}

// The pass, run on the thread pool, and `AfterThreadPoolWork`.
function __tsrNodePassDone(stream: __TsrNodeZlib, input: Uint8Array, flush: number, availOut: number): void {
  const availInAfter = __tsrNodeHandlePass(stream, flush, input, availOut);
  stream._writeInProgress = false;
  if (availInAfter < 0) {
    // `CheckError()` failed: `onerror` (zlibOnError).
    const error = __tsrNodeHandleError(stream);
    __tsrNodeWritableDestroy(stream, error);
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
    const cb = stream._hCb;
    stream._hCb = 0;
    __tsrNodeChunkDone(stream, cb);
    return;
  }
  const inDelta = stream._hAvailInBefore - availInAfter;
  stream.bytesWritten += inDelta;
  const have = stream._hAvailOutBefore - availOutAfter;
  let streamBufferIsFull = false;
  if (have > 0) {
    stream._outOffset += have;
    streamBufferIsFull = !__tsrNodePush(stream, out);
  }
  if (stream.destroyed) {
    const cb = stream._hCb;
    stream._hCb = 0;
    __tsrNodeChunkDone(stream, cb);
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
      stream._readHook = true;
    }
    return;
  }
  if (availInAfter > 0) {
    // Input left with room for output: the stream ended early.
    if (stream._rejectGarbage) {
      const err = __tsrError_ERR_TRAILING_JUNK_AFTER_STREAM_END();
      __tsrNodeWritableDestroy(stream, err);
      const failed = stream._hCb;
      stream._hCb = 0;
      __tsrNodeChunkFailed(stream, failed, err);
      return;
    }
    __tsrNodePush(stream, null);
  }
  const cb = stream._hCb;
  stream._hCb = 0;
  __tsrNodeChunkDone(stream, cb);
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

// ---- the runtime's own 'error' listeners ----

// An 'error' listener of the runtime (pipe's, end-of-stream's or pipeline's) as an object, run by
// `__tsrNodeRunHook`, so the error goes on as the Error it is.
const __TSR_HOOK_PIPE = 1;
const __TSR_HOOK_EOS = 2;
const __TSR_HOOK_PIPELINE_STREAM = 3;
const __TSR_HOOK_PIPELINE_FINISH = 4;

class __TsrNodeHook {
  kind: number;
  pipe: __TsrNodePipe | null = null;
  eos: __TsrNodeEos | null = null;
  pipeline: __TsrNodePipeline | null = null;
  constructor(kind: number) {
    this.kind = kind;
  }
}

function __tsrNodeAddErrorHook(stream: __TsrNodeZlib, hook: __TsrNodeHook, once: boolean, prepend: boolean): number {
  const id = stream._onError.add((error: Error): void => {}, once, prepend);
  stream._onError.hook(id, hook);
  return id;
}

function __tsrNodeRunHook(hook: __TsrNodeHook, error: Error): void {
  if (hook.kind === __TSR_HOOK_PIPE) {
    const pipe = hook.pipe;
    if (pipe !== null) __tsrNodePipeOnError(pipe, error);
  } else if (hook.kind === __TSR_HOOK_EOS) {
    const eos = hook.eos;
    if (eos !== null) __tsrNodeEosCall(eos, error);
  } else if (hook.kind === __TSR_HOOK_PIPELINE_STREAM) {
    // pipeline's `onError`.
    const pipeline = hook.pipeline;
    if (pipeline !== null && error.name !== 'AbortError' && __tsrNodeErrorCode(error) !== 'ERR_STREAM_PREMATURE_CLOSE') {
      __tsrNodePipelineFinishImpl(pipeline, error, false);
    }
  } else {
    const pipeline = hook.pipeline;
    if (pipeline !== null) __tsrNodePipelineFinish(pipeline, error);
  }
}

// ---- end-of-stream.js ----

// What `eos(stream, options, callback)` calls back: the program's callback (`close`), pipeline's
// destroyer, pipeline's `finish`, or pipeline's pipe's handling of the source's end.
const __TSR_EOS_USER = 0;
const __TSR_EOS_DESTROYER = 1;
const __TSR_EOS_FINISH = 2;
const __TSR_EOS_PIPE_SOURCE = 3;

class __TsrNodeEos {
  stream: __TsrNodeZlib;
  readable: boolean;
  writable: boolean;
  kind: number;
  // (Called as Node.js calls it: with no argument when the stream finished.)
  user: ((error: Error | undefined) => void) | null = null;
  destroyer: __TsrNodeDestroyer | null = null;
  pipeline: __TsrNodePipeline | null = null;
  willEmitClose: boolean = false;
  writableFinished: boolean = false;
  readableFinished: boolean = false;
  called: boolean = false;
  done: boolean = false;
  endId: number = -1;
  finishId: number = -1;
  errorId: number = -1;
  closeId: number = -1;

  constructor(stream: __TsrNodeZlib, readable: boolean, writable: boolean, kind: number) {
    this.stream = stream;
    this.readable = readable;
    this.writable = writable;
    this.kind = kind;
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

  onfinish(): void {
    this.writableFinished = true;
    if (this.stream.destroyed) this.willEmitClose = false;
    if (this.willEmitClose && (!this.stream.readable || this.readable)) return;
    if (!this.readable || this.readableFinished) __tsrNodeEosCall(this, null);
  }

  onend(): void {
    this.readableFinished = true;
    if (this.stream.destroyed) this.willEmitClose = false;
    if (this.willEmitClose && (!this.stream.writable || this.writable)) return;
    if (!this.writable || this.writableFinished) __tsrNodeEosCall(this, null);
  }

  onclose(): void {
    const stream = this.stream;
    const errored = stream._wErrored !== null ? stream._wErrored : stream._rErrored;
    if (errored !== null) {
      __tsrNodeEosCall(this, errored);
      return;
    }
    if (this.readable && !this.readableFinished && !__tsrNodeReadableFinished(stream)) {
      __tsrNodeEosCall(this, __tsrError_ERR_STREAM_PREMATURE_CLOSE());
      return;
    }
    if (this.writable && !this.writableFinished && !__tsrNodeWritableFinished(stream)) {
      __tsrNodeEosCall(this, __tsrError_ERR_STREAM_PREMATURE_CLOSE());
      return;
    }
    __tsrNodeEosCall(this, null);
  }

  onclosed(): void {
    const stream = this.stream;
    __tsrNodeEosCall(this, stream._wErrored !== null ? stream._wErrored : stream._rErrored);
  }
}

function __tsrNodeReadableFinished(stream: __TsrNodeZlib): boolean {
  if ((stream._r & __TSR_ERRORED) !== 0) return false;
  return (stream._r & __TSR_R_END_EMITTED) !== 0 || ((stream._r & __TSR_R_ENDED) !== 0 && stream._rLength === 0);
}

function __tsrNodeWritableFinished(stream: __TsrNodeZlib): boolean {
  if ((stream._w & __TSR_W_FINISHED) !== 0) return true;
  if ((stream._w & __TSR_ERRORED) !== 0) return false;
  return (stream._w & __TSR_W_ENDED) !== 0 && stream._wLength === 0;
}

// The callback (once; not after the cleanup).
function __tsrNodeEosCall(eos: __TsrNodeEos, error: Error | null): void {
  if (eos.called || eos.done) return;
  eos.called = true;
  if (eos.kind === __TSR_EOS_USER) {
    const callback = eos.user;
    if (callback !== null) {
      if (error === null) callback(undefined);
      else callback(error);
    }
  } else if (eos.kind === __TSR_EOS_DESTROYER) {
    const destroyer = eos.destroyer;
    if (destroyer !== null) destroyer.finished = error === null;
  } else if (eos.kind === __TSR_EOS_FINISH) {
    const pipeline = eos.pipeline;
    if (pipeline !== null) __tsrNodePipelineFinish(pipeline, error);
  } else {
    const pipeline = eos.pipeline;
    if (pipeline !== null) __tsrNodePipelineSourceDone(pipeline, eos.stream, error);
  }
}

// `eos(stream, { readable, writable }, callback)` of a zlib stream (readable and writable, so
// it emits 'close' once both sides allow it).
function __tsrNodeEos(eos: __TsrNodeEos): __TsrNodeEos {
  const stream = eos.stream;
  const readable = eos.readable;
  const writable = eos.writable;
  eos.willEmitClose = (stream._w & __TSR_AUTO_DESTROY) !== 0 && (stream._w & __TSR_EMIT_CLOSE) !== 0
    && (stream._w & __TSR_CLOSED) === 0 && readable && writable;
  eos.writableFinished = __tsrNodeWritableFinished(stream);
  eos.readableFinished = __tsrNodeReadableFinished(stream);
  eos.endId = stream._onEnd.add(() => eos.onend(), false, false);
  eos.finishId = stream._onFinish.add(() => eos.onfinish(), false, false);
  const hook = new __TsrNodeHook(__TSR_HOOK_EOS);
  hook.eos = eos;
  eos.errorId = __tsrNodeAddErrorHook(stream, hook, false, false);
  eos.closeId = stream._onClose.add(() => eos.onclose(), false, false);
  const willEmitClose = eos.willEmitClose;
  if ((stream._r & __TSR_CLOSED) !== 0) {
    process.nextTick(() => eos.onclose());
  } else if ((stream._w & __TSR_ERROR_EMITTED) !== 0 || (stream._r & __TSR_ERROR_EMITTED) !== 0) {
    if (!willEmitClose) process.nextTick(() => eos.onclosed());
  } else if (!readable && (!willEmitClose || stream.readable && !__tsrNodeReadableFinished(stream))
      && (eos.writableFinished || !stream.writable) && stream._wPendingcb === 0) {
    process.nextTick(() => eos.onclosed());
  } else if (!writable && (!willEmitClose || stream.writable && (stream._w & __TSR_W_ENDING) === 0)
      && (eos.readableFinished || !stream.readable)) {
    process.nextTick(() => eos.onclosed());
  }
  return eos;
}

// ---- pipeline.js ----

// pipeline's `destroyer(stream, reading, writing)`.
class __TsrNodeDestroyer {
  stream: __TsrNodeZlib;
  finished: boolean = false;
  constructor(stream: __TsrNodeZlib) {
    this.stream = stream;
  }

  onclose(): void {
    this.finished = true;
  }
}

function __tsrNodeDestroyerDestroy(destroyer: __TsrNodeDestroyer, err: Error | null): void {
  if (destroyer.finished) return;
  destroyer.finished = true;
  // destroyImpl.destroyer: a destroyed stream is left alone.
  const stream = destroyer.stream;
  if (stream.destroyed) return;
  __tsrNodeWritableDestroy(stream, err !== null ? err : __tsrError_ERR_STREAM_DESTROYED('pipe'));
}

class __TsrNodePipeline {
  callback: (error: Error | undefined) => void;
  callbackCalled: boolean = false;
  error: Error | null = null;
  destroys: __TsrNodeDestroyer[] = [];
  // The cleanups run when the pipeline finishes without an error: end-of-stream cleanups and
  // 'error' listeners to remove.
  cleanups: __TsrNodeEos[] = [];
  errorStreams: __TsrNodeZlib[] = [];
  errorIds: number[] = [];
  finishCount: number = 0;
  constructor(callback: (error: Error | undefined) => void) {
    this.callback = callback;
  }

  callBack(): void {
    __tsrNodePipelineCallBack(this);
  }

  finishOk(): void {
    __tsrNodePipelineFinish(this, null);
  }
}

function __tsrNodePipelineFinish(pipeline: __TsrNodePipeline, err: Error | null): void {
  pipeline.finishCount--;
  __tsrNodePipelineFinishImpl(pipeline, err, pipeline.finishCount === 0);
}

function __tsrNodePipelineFinishImpl(pipeline: __TsrNodePipeline, err: Error | null, final: boolean): void {
  const current = pipeline.error;
  if (err !== null && (current === null || __tsrNodeErrorCode(current) === 'ERR_STREAM_PREMATURE_CLOSE')) pipeline.error = err;
  if (pipeline.error === null && !final) return;
  const destroys = pipeline.destroys.slice();
  pipeline.destroys = [];
  for (const destroyer of destroys) __tsrNodeDestroyerDestroy(destroyer, pipeline.error);
  if (final) {
    if (pipeline.error === null) {
      for (const cleanup of pipeline.cleanups) cleanup.run();
      for (let i = 0; i < pipeline.errorStreams.length; i++) pipeline.errorStreams[i]!._onError.remove(pipeline.errorIds[i]!);
    }
    process.nextTick(() => pipeline.callBack());
  }
}

function __tsrNodePipelineCallBack(pipeline: __TsrNodePipeline): void {
  if (pipeline.callbackCalled) return;
  pipeline.callbackCalled = true;
  const callback = pipeline.callback;
  // `process.nextTick(callback, error)`: `error` is undefined unless the pipeline failed.
  const error = pipeline.error;
  if (error === null) callback(undefined);
  else callback(error);
}

// `pipeline(...streams, callback)` of zlib streams.
function __tsrNodePipeline(streams: __TsrNodeZlib[], callback: (error: Error | undefined) => void): __TsrNodeZlib {
  const pipeline = new __TsrNodePipeline(callback);
  let ret: __TsrNodeZlib = streams[0]!;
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
    stream._onClose.add(() => destroyer.onclose(), false, false);
    const eos = new __TsrNodeEos(stream, reading, writing, __TSR_EOS_DESTROYER);
    eos.destroyer = destroyer;
    __tsrNodeEos(eos);
    pipeline.destroys.push(destroyer);
    if (stream.readable && isLastStream) pipeline.cleanups.push(eos);
    const hook = new __TsrNodeHook(__TSR_HOOK_PIPELINE_STREAM);
    hook.pipeline = pipeline;
    const errorId = __tsrNodeAddErrorHook(stream, hook, false, false);
    if (stream.readable && isLastStream) {
      pipeline.errorStreams.push(stream);
      pipeline.errorIds.push(errorId);
    }
    if (i > 0) {
      pipeline.finishCount += 2;
      const cleanup = __tsrNodePipelinePipe(pipeline, ret, stream);
      if (stream.readable && isLastStream) pipeline.cleanups.push(cleanup);
    }
    ret = stream;
  }
  return ret;
}

// pipeline's `pipe(src, dst, finish, finishOnlyHandleError, { end: true })`.
class __TsrNodePipelineEnd {
  pipeline: __TsrNodePipeline;
  dst: __TsrNodeZlib;
  ended: boolean = false;

  constructor(pipeline: __TsrNodePipeline, dst: __TsrNodeZlib) {
    this.pipeline = pipeline;
    this.dst = dst;
  }

  onclose(): void {
    if (!this.ended) __tsrNodePipelineFinishImpl(this.pipeline, __tsrError_ERR_STREAM_PREMATURE_CLOSE(), false);
  }

  endFn(): void {
    this.ended = true;
    __tsrNodeEnd(this.dst, null, null);
  }
}

function __tsrNodePipelinePipe(pipeline: __TsrNodePipeline, src: __TsrNodeZlib, dst: __TsrNodeZlib): __TsrNodeEos {
  const state = new __TsrNodePipelineEnd(pipeline, dst);
  dst._onClose.add(() => state.onclose(), false, false);
  __tsrNodePipe(src, dst, false);
  if (__tsrNodeReadableFinished(src)) process.nextTick(() => state.endFn());
  else src._onEnd.add(() => state.endFn(), true, false);
  const source = new __TsrNodeEos(src, true, false, __TSR_EOS_PIPE_SOURCE);
  source.pipeline = pipeline;
  __tsrNodeEos(source);
  const destination = new __TsrNodeEos(dst, false, true, __TSR_EOS_FINISH);
  destination.pipeline = pipeline;
  return __tsrNodeEos(destination);
}

// The end of the source of pipeline's pipe: a premature close of a source that has ended waits
// for its 'end' (or 'error').
function __tsrNodePipelineSourceDone(pipeline: __TsrNodePipeline, src: __TsrNodeZlib, err: Error | null): void {
  if (err !== null && __tsrNodeErrorCode(err) === 'ERR_STREAM_PREMATURE_CLOSE'
      && (src._r & __TSR_R_ENDED) !== 0 && (src._r & __TSR_ERRORED) === 0 && (src._r & __TSR_ERROR_EMITTED) === 0) {
    src._onEnd.add(() => pipeline.finishOk(), true, false);
    const hook = new __TsrNodeHook(__TSR_HOOK_PIPELINE_FINISH);
    hook.pipeline = pipeline;
    __tsrNodeAddErrorHook(src, hook, true, false);
  } else {
    __tsrNodePipelineFinish(pipeline, err);
  }
}

// `finished(stream, callback)` of node:stream (end-of-stream's `eos` with no options): the
// cleanup function it returns removes its listeners, after which the callback is not called.
function __tsrNodeFinished(stream: __TsrNodeZlib, callback: (error: Error | undefined) => void): () => void {
  const eos = new __TsrNodeEos(stream, true, true, __TSR_EOS_USER);
  eos.user = callback;
  __tsrNodeEos(eos);
  return (): void => eos.run();
}

// @web-adapters: the rest is added only to a program that names CompressionStream or
// DecompressionStream.
// ---- for Node.js's webstreams adapters (CompressionStream, DecompressionStream) ----

// `isFinished(stream)` of lib/internal/streams/utils.js.
function __tsrNodeIsFinished(stream: __TsrNodeZlib): boolean {
  if (stream.destroyed) return true;
  // isReadable: readable and not finished (an errored stream has not finished reading).
  const readFinished = (stream._r & __TSR_ERRORED) === 0 && (stream._r & __TSR_R_END_EMITTED) !== 0;
  if (stream.readable && !readFinished) return false;
  // isWritable: writable and not ended.
  const writeEnded = __tsrNodeIsWritableEnded(stream);
  if (stream.writable && !writeEnded) return false;
  return true;
}

// `isWritableEnded(stream)` of lib/internal/streams/utils.js.
function __tsrNodeIsWritableEnded(stream: __TsrNodeZlib): boolean {
  if (stream.writableEnded) return true;
  if ((stream._w & __TSR_ERRORED) !== 0) return false;
  return (stream._w & __TSR_W_ENDED) !== 0;
}

// `destroyer(stream, err)` of lib/internal/streams/destroy.js (node:stream's `destroy`), with the
// reason a web stream was cancelled or aborted with: a falsy reason destroys an unfinished stream
// with an AbortError.
function __tsrNodeDestroyStream(stream: __TsrNodeZlib, reason: unknown): void {
  if (stream.destroyed) return;
  let err: Error | null = null;
  if (__tsrZlibReasonTruthy(reason)) err = __tsrZlibReasonError(reason);
  else if (!__tsrNodeIsFinished(stream)) err = __tsrZlibAbortError();
  __tsrNodeWritableDestroy(stream, err);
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
