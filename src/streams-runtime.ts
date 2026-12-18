// The WHATWG streams runtime the compiler adds to a program that constructs streams (see
// src/streams.mjs and docs/language/host-apis.md#streams). It is compiled with the program, so it
// is ordinary TypeScript the compiler supports; each function follows its counterpart in
// Node.js's lib/internal/webstreams (readablestream.js, writablestream.js, transformstream.js),
// with the same promises, reactions and microtasks in the same order, so the program sees
// Node.js's job ordering. The program's underlying sources, sinks and transformers reach it in
// a canonical shape (`startSync`/`startAsync`, ...) the rewrite makes from the object literal
// written in the constructor call: a synchronous callback and one returning a promise settle
// after different numbers of jobs.
//
// The names below are the ones the rewrite substitutes for the standard library's.

class __TsrDeferred<T> {
  promise: Promise<T> = new Promise<T>(() => {});
  resolve: (value: T) => void = () => {};
  reject: (reason: unknown) => void = () => {};
  pending = true;
  constructor() {
    const self: __TsrDeferred<T> = this;
    this.promise = new Promise<T>((resolve, reject) => {
      self.resolve = (value: T) => { self.pending = false; resolve(value); };
      self.reject = (reason: unknown) => { self.pending = false; reject(reason); };
    });
  }
}

class __TsrVoidDeferred {
  promise: Promise<void> = Promise.resolve();
  resolve: () => void = () => {};
  // Resolving with a promise: the deferred follows it (two jobs after it settles).
  resolveWith: (value: Promise<void>) => void = () => {};
  reject: (reason: unknown) => void = () => {};
  // Node.js tests a promise's state (`isPromisePending`) or whether it has resolving functions.
  pending = true;
  constructor(settled = false, reason: unknown = undefined, rejected = false) {
    if (settled) {
      this.pending = false;
      this.promise = rejected ? Promise.reject(reason) : Promise.resolve();
    } else {
      const self: __TsrVoidDeferred = this;
      this.promise = new Promise<void>((resolve, reject) => {
        self.resolve = () => { self.pending = false; resolve(); };
        self.resolveWith = (value: Promise<void>) => { self.pending = false; resolve(value); };
        self.reject = (reason: unknown) => { self.pending = false; reject(reason); };
      });
    }
  }
}

// An async function returning the promise `call` returns (createPromiseCallback): the result
// follows it, two jobs after it settles; a throw rejects.
function __tsrPromiseCall(call: () => Promise<void>): Promise<void> {
  return new Promise<void>(resolve => resolve(call()));
}

// An async function returning what `call` returns: a promise it follows, or undefined.
function __tsrMaybeCall(call: () => Promise<void> | undefined): Promise<void> {
  return new Promise<void>(resolve => {
    const result = call();
    if (result === undefined) resolve();
    else resolve(result);
  });
}

// An async function calling the synchronous `call`.
function __tsrVoidCall(call: () => void): Promise<void> {
  return new Promise<void>(resolve => {
    call();
    resolve();
  });
}

// setPromiseHandled: a reaction that marks the promise handled (Node.js adds one).
function __tsrHandled(promise: Promise<void>): void {
  promise.then(() => {}, () => {});
}

// Node.js's internal errors: the compiler gives an error built in a function named
// `__tsrError_<code>` that code (`TypeError [ERR_INVALID_STATE]: ...` as a string).
function __tsrError_ERR_INVALID_STATE(message: string): TypeError {
  return new TypeError('Invalid state: ' + message);
}

function __tsrError_ERR_INVALID_ARG_VALUE(name: string, value: number): RangeError {
  // (`util.inspect` of a number, as Node.js shows it.)
  const shown = value === 0 && 1 / value < 0 ? '-0' : String(value);
  return new RangeError(`The ${name} is invalid. Received ${shown}`);
}

// `__tsrPlainError_<code>`: the error has that code, not shown in its string.
function __tsrPlainError_ERR_INVALID_ARG_VALUE(message: string): TypeError {
  return new TypeError(message);
}

function __tsrStateError(message: string): TypeError {
  return __tsrError_ERR_INVALID_STATE(message);
}

function __tsrHighWaterMark(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const number = +value;
  if (Number.isNaN(number) || number < 0) {
    throw __tsrError_ERR_INVALID_ARG_VALUE("property 'strategy.highWaterMark'", number);
  }
  return number;
}

interface __TsrQueuingStrategy<T> {
  highWaterMark?: number;
  size?: (chunk: T) => number;
}

class __TsrQueueEntry<T> {
  value: T;
  size: number;
  close: boolean;
  constructor(value: T, size: number, close: boolean) {
    this.value = value;
    this.size = size;
    this.close = close;
  }
}

function __tsrChunkSize(size: number): number {
  const number = +size;
  if (Number.isNaN(number) || number < 0 || number === Infinity) {
    throw __tsrError_ERR_INVALID_ARG_VALUE("argument 'size'", number);
  }
  return number;
}

type __TsrReadResult<T> = { value: T; done: false } | { value: undefined; done: true };

class __TsrReadRequest<T> {
  chunk: (value: T) => void;
  close: () => void;
  error: (reason: unknown) => void;
  constructor(chunk: (value: T) => void, close: () => void, error: (reason: unknown) => void) {
    this.chunk = chunk;
    this.close = close;
    this.error = error;
  }
}

interface __TsrUnderlyingSource<T> {
  // A byte stream (`type: 'bytes'`) read by default readers: Node.js's ReadableByteStreamController
  // then runs the default controller's steps (no pull-into descriptors exist without a BYOB reader
  // or autoAllocateChunkSize), with a high water mark of 0 by default, the queue measured in bytes
  // (the rewrite passes the byte length as the strategy's size) and its own state errors.
  bytes?: boolean;
  startSync?: (controller: __TsrReadableStreamDefaultController<T>) => void;
  startAsync?: (controller: __TsrReadableStreamDefaultController<T>) => Promise<void>;
  pullSync?: (controller: __TsrReadableStreamDefaultController<T>) => void;
  pullAsync?: (controller: __TsrReadableStreamDefaultController<T>) => Promise<void>;
  cancelSync?: (reason: unknown) => void;
  cancelAsync?: (reason: unknown) => Promise<void>;
  // A byte stream of Node.js's ReadableByteStreamController (in a program with BYOB readers,
  // BYOB requests, autoAllocateChunkSize or byte tees): its chunks as bytes and back.
  autoAllocateChunkSize?: number; // @byob
  fromBytes?: (view: Uint8Array<ArrayBuffer>) => T; // @byob
  toBytes?: (chunk: T) => Uint8Array; // @byob
}

interface __TsrPipeOptions {
  preventClose?: boolean;
  preventAbort?: boolean;
  preventCancel?: boolean;
  signal?: AbortSignal;
}

interface __TsrReadableWritablePair<T, W> {
  readable: __TsrReadableStream<T>;
  writable: __TsrWritableStream<W>;
}

class __TsrReadableStream<T> {
  _state: 'readable' | 'closed' | 'errored' = 'readable';
  _disturbed = false;
  _reader: __TsrReadableStreamDefaultReader<T> | undefined = undefined;
  _storedError: unknown = undefined;
  _controllerSlot: __TsrReadableStreamDefaultController<T> | undefined = undefined;

  constructor(source: __TsrUnderlyingSource<T> = {}, strategy: __TsrQueuingStrategy<T> = {}) {
    const size = strategy.size;
    const bytes = source.bytes === true;
    const highWaterMark = __tsrHighWaterMark(strategy.highWaterMark, bytes ? 0 : 1);
    const controller = this._controller;
    controller._bytes = bytes;
    controller._highWaterMark = highWaterMark;
    controller._sizeAlgorithm = size;
    // @byob-begin
    // setupReadableByteStreamControllerFromSource (the strategy's size is the rewrite's).
    const fromBytes = source.fromBytes;
    const toBytes = source.toBytes;
    if (bytes && fromBytes !== undefined && toBytes !== undefined) {
      controller._byteMode = true;
      controller._fromBytes = fromBytes;
      controller._toBytes = toBytes;
      controller._sizeAlgorithm = undefined;
      const autoAllocateChunkSize = source.autoAllocateChunkSize;
      if (autoAllocateChunkSize === 0) {
        throw __tsrError_ERR_INVALID_ARG_VALUE_2('source.autoAllocateChunkSize', __tsrShownNumber(autoAllocateChunkSize), 'is invalid');
      }
      if (autoAllocateChunkSize !== undefined && !(Number.isInteger(autoAllocateChunkSize) && autoAllocateChunkSize > 0)) {
        throw __tsrError_ERR_INTERNAL_ASSERTION();
      }
      controller._autoAllocateChunkSize = autoAllocateChunkSize;
    }
    // @byob-end
    const pullSync = source.pullSync;
    const pullAsync = source.pullAsync;
    const cancelSync = source.cancelSync;
    const cancelAsync = source.cancelAsync;
    // createPromiseCallback: an async function calling the callback.
    if (pullAsync !== undefined) controller._pullAlgorithm = (): Promise<void> => __tsrPromiseCall(() => pullAsync(controller));
    else if (pullSync !== undefined) controller._pullAlgorithm = (): Promise<void> => __tsrVoidCall(() => pullSync(controller));
    if (cancelAsync !== undefined) controller._cancelAlgorithm = (reason: unknown): Promise<void> => __tsrPromiseCall(() => cancelAsync(reason));
    else if (cancelSync !== undefined) controller._cancelAlgorithm = (reason: unknown): Promise<void> => __tsrVoidCall(() => cancelSync(reason));
    const startAsync = source.startAsync;
    const startSync = source.startSync;
    let started: Promise<void>;
    if (startAsync !== undefined) {
      const result = startAsync(controller);
      started = new Promise<void>(resolve => resolve(result));
    } else {
      if (startSync !== undefined) startSync(controller);
      started = new Promise<void>(resolve => resolve());
    }
    controller._start(started);
  }

  get _controller(): __TsrReadableStreamDefaultController<T> {
    let controller = this._controllerSlot;
    if (controller === undefined) {
      controller = new __TsrReadableStreamDefaultController<T>(this);
      this._controllerSlot = controller;
    }
    return controller;
  }

  get locked(): boolean {
    return this._reader !== undefined;
  }

  cancel(reason: unknown = undefined): Promise<void> {
    if (this._reader !== undefined) return Promise.reject(__tsrStateError('ReadableStream is locked'));
    return __tsrReadableStreamCancel(this, reason);
  }

  getReader(): __TsrReadableStreamDefaultReader<T> {
    return new __TsrReadableStreamDefaultReader<T>(this);
  }

  _getBYOBReader(): __TsrReadableStreamBYOBReader { return __tsrGetBYOBReader<T>(this); } // @byob

  _pipeThroughStream<O>(transform: __TsrTransformStream<T, O>, options: __TsrPipeOptions = {}): __TsrReadableStream<O> {
    return this.pipeThrough<O>({ readable: transform.readable, writable: transform.writable }, options);
  }

  pipeThrough<O>(transform: __TsrReadableWritablePair<O, T>, options: __TsrPipeOptions = {}): __TsrReadableStream<O> {
    const readable = transform.readable;
    const writable = transform.writable;
    const preventAbort = options.preventAbort;
    const preventCancel = options.preventCancel;
    const preventClose = options.preventClose;
    const signal = options.signal;
    if (this._reader !== undefined) throw __tsrStateError('The ReadableStream is locked');
    if (writable._writer !== undefined) throw __tsrStateError('The WritableStream is locked');
    const promise = __tsrReadableStreamPipeTo<T>(this, writable, preventClose === true, preventAbort === true,
      preventCancel === true, signal);
    __tsrHandled(promise);
    return readable;
  }

  pipeTo(destination: __TsrWritableStream<T>, options: __TsrPipeOptions = {}): Promise<void> {
    const preventAbort = options.preventAbort;
    const preventCancel = options.preventCancel;
    const preventClose = options.preventClose;
    const signal = options.signal;
    if (this._reader !== undefined) return Promise.reject(__tsrStateError('The ReadableStream is locked'));
    if (destination._writer !== undefined) return Promise.reject(__tsrStateError('The WritableStream is locked'));
    return __tsrReadableStreamPipeTo<T>(this, destination, preventClose === true, preventAbort === true,
      preventCancel === true, signal);
  }

  tee(): [__TsrReadableStream<T>, __TsrReadableStream<T>] {
    return __tsrReadableStreamTee<T>(this);
  }

  values(options: { preventCancel?: boolean } = {}): __TsrReadableStreamAsyncIterator<T> {
    const preventCancel = options.preventCancel === true;
    return new __TsrReadableStreamAsyncIterator<T>(new __TsrReadableStreamDefaultReader<T>(this), preventCancel);
  }

  [Symbol.asyncIterator](): __TsrReadableStreamAsyncIterator<T> {
    return this.values();
  }
}

// createReadableStream: a stream of algorithms rather than a source (tee, transform).
function __tsrCreateReadableStream<T>(start: () => Promise<void> | undefined, pull: () => Promise<void>,
    cancel: (reason: unknown) => Promise<void>, highWaterMark: number,
    size: ((chunk: T) => number) | undefined): __TsrReadableStream<T> {
  const stream = new __TsrReadableStream<T>({ startSync: (controller: __TsrReadableStreamDefaultController<T>) => {
    controller._pullAlgorithm = pull;
    controller._cancelAlgorithm = cancel;
    controller._startResult = start();
  } }, size === undefined ? { highWaterMark } : { highWaterMark, size });
  return stream;
}

// ReadableStream.from(asyncGenerator) (readableStreamFromIterable): a stream pulling the
// generator. Cancelling returns it with undefined rather than the reason, which a generator
// cannot observe (but for a reason that is a promise, which Node.js's generator awaits).
function __tsrReadableStreamFrom<T>(iterator: AsyncGenerator<T, unknown, undefined>): __TsrReadableStream<T> {
  const streams: __TsrReadableStream<T>[] = [];
  const stream = __tsrCreateReadableStream<T>(() => undefined,
    (): Promise<void> => __tsrPromiseCall(() => iterator.next().then((result: IteratorResult<T, unknown>) => {
      const controller = streams[0]!._controller;
      if (result.done) __tsrReadableStreamDefaultControllerClose<T>(controller);
      else __tsrReadableStreamDefaultControllerEnqueue<T>(controller, result.value);
    })),
    (reason: unknown): Promise<void> => __tsrPromiseCall(() => iterator.return(undefined).then(() => {})), 0, undefined);
  streams.push(stream);
  return stream;
}

class __TsrReadableStreamDefaultReader<T> {
  _stream: __TsrReadableStream<T> | undefined = undefined;
  _readRequests: __TsrReadRequest<T>[] = [];
  _close: __TsrVoidDeferred = new __TsrVoidDeferred(true);
  // A BYOB reader's (the program's reader wraps this one).
  _byob = false; // @byob
  _readIntoRequests: __TsrReadIntoRequest[] = []; // @byob

  constructor(stream: __TsrReadableStream<T>) {
    if (stream._reader !== undefined) throw __tsrStateError('ReadableStream is locked');
    this._stream = stream;
    stream._reader = this;
    if (stream._state === 'readable') this._close = new __TsrVoidDeferred();
    else if (stream._state === 'closed') this._close = new __TsrVoidDeferred(true);
    else {
      this._close = new __TsrVoidDeferred(true, stream._storedError, true);
      __tsrHandled(this._close.promise);
    }
  }

  read(): Promise<__TsrReadResult<T>> {
    if (this._stream === undefined) return Promise.reject(__tsrStateError('The reader is not attached to a stream'));
    const deferred = new __TsrDeferred<__TsrReadResult<T>>();
    __tsrReadableStreamDefaultReaderRead<T>(this, new __TsrReadRequest<T>(
      (value: T) => deferred.resolve({ value: value, done: false }),
      () => deferred.resolve({ value: undefined, done: true }),
      (reason: unknown) => deferred.reject(reason)));
    return deferred.promise;
  }

  releaseLock(): void {
    if (this._stream === undefined) return;
    __tsrReadableStreamDefaultReaderRelease<T>(this);
  }

  get closed(): Promise<void> {
    return this._close.promise;
  }

  cancel(reason: unknown = undefined): Promise<void> {
    const stream = this._stream;
    if (stream === undefined) return Promise.reject(__tsrStateError('The reader is not attached to a stream'));
    return __tsrReadableStreamCancel<T>(stream, reason);
  }
}

class __TsrReadableStreamAsyncIterator<T> {
  _reader: __TsrReadableStreamDefaultReader<T>;
  _preventCancel: boolean;
  _done = false;
  _current: Promise<IteratorResult<T, undefined>> | undefined = undefined;
  _started = false;

  constructor(reader: __TsrReadableStreamDefaultReader<T>, preventCancel: boolean) {
    this._reader = reader;
    this._preventCancel = preventCancel;
  }

  _nextSteps(): Promise<IteratorResult<T, undefined>> {
    if (this._done) return Promise.resolve<IteratorResult<T, undefined>>({ done: true, value: undefined });
    if (this._reader._stream === undefined) {
      return Promise.reject(__tsrStateError('The reader is not bound to a ReadableStream'));
    }
    const deferred = new __TsrDeferred<IteratorResult<T, undefined>>();
    const self: __TsrReadableStreamAsyncIterator<T> = this;
    __tsrReadableStreamDefaultReaderRead<T>(this._reader, new __TsrReadRequest<T>(
      (value: T) => {
        self._current = undefined;
        deferred.resolve({ value: value, done: false });
      },
      () => {
        self._current = undefined;
        self._done = true;
        __tsrReadableStreamReaderGenericRelease<T>(self._reader);
        deferred.resolve({ done: true, value: undefined });
      },
      (reason: unknown) => {
        self._current = undefined;
        self._done = true;
        __tsrReadableStreamReaderGenericRelease<T>(self._reader);
        deferred.reject(reason);
      }));
    return deferred.promise;
  }

  async _returnSteps(value: unknown): Promise<IteratorResult<T, undefined>> {
    if (this._done) return { done: true, value: undefined };
    this._done = true;
    const reader = this._reader;
    if (reader._stream === undefined) throw __tsrStateError('The reader is not bound to a ReadableStream');
    if (!this._preventCancel) {
      const result = __tsrReadableStreamCancel<T>(reader._stream, value);
      __tsrReadableStreamReaderGenericRelease<T>(reader);
      await result;
      return { done: true, value: undefined };
    }
    __tsrReadableStreamReaderGenericRelease<T>(reader);
    return { done: true, value: undefined };
  }

  next(): Promise<IteratorResult<T, undefined>> {
    // Node.js delays the first read by a job.
    if (!this._started) {
      this._current = Promise.resolve<IteratorResult<T, undefined>>({ done: true, value: undefined });
      this._started = true;
    }
    const current = this._current;
    const next = current !== undefined
      ? current.then(() => this._nextSteps(), () => this._nextSteps())
      : this._nextSteps();
    this._current = next;
    return next;
  }

  // `value` is the reason the stream is cancelled with (`ReadableStream.from` of this stream
  // passes its own cancel's).
  return(value?: unknown): Promise<IteratorResult<T, undefined>> {
    this._started = true;
    const current = this._current;
    const next = current !== undefined
      ? current.then(() => this._returnSteps(value), () => this._returnSteps(value))
      : this._returnSteps(value);
    this._current = next;
    return next;
  }

  [Symbol.asyncIterator](): __TsrReadableStreamAsyncIterator<T> {
    return this;
  }
}

class __TsrReadableStreamDefaultController<T> {
  _stream: __TsrReadableStream<T>;
  _queue: __TsrQueueEntry<T>[] = [];
  _queueTotalSize = 0;
  _started = false;
  _closeRequested = false;
  _pullAgain = false;
  _pulling = false;
  _highWaterMark = 1;
  _sizeAlgorithm: ((chunk: T) => number) | undefined = undefined;
  _pullAlgorithm: (() => Promise<void>) | undefined = undefined;
  _cancelAlgorithm: ((reason: unknown) => Promise<void>) | undefined = undefined;
  // A byte stream's controller (ReadableByteStreamController).
  _bytes = false;
  // The start result of a stream made of algorithms (`__tsrCreateReadableStream`).
  _startResult: Promise<void> | undefined = undefined;
  // Node.js's ReadableByteStreamController: its queue of bytes, pull-into descriptors and BYOB
  // request.
  _byteMode = false; // @byob
  _byteQueue: __TsrByteQueueEntry[] = []; // @byob
  _pendingPullIntos: __TsrPullIntoDescriptor[] = []; // @byob
  _byobRequestSlot: __TsrReadableStreamBYOBRequest | null = null; // @byob
  _autoAllocateChunkSize: number | undefined = undefined; // @byob
  _fromBytes: ((view: Uint8Array<ArrayBuffer>) => T) | undefined = undefined; // @byob
  _toBytes: ((chunk: T) => Uint8Array) | undefined = undefined; // @byob

  constructor(stream: __TsrReadableStream<T>) {
    this._stream = stream;
  }

  _start(started: Promise<void>): void {
    const result = this._startResult;
    const promise = result !== undefined ? new Promise<void>(resolve => resolve(result)) : started;
    promise.then(() => {
      this._started = true;
      __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(this);
    }, (error: unknown) => __tsrReadableStreamDefaultControllerError<T>(this, error));
  }

  get desiredSize(): number | null {
    return __tsrReadableStreamDefaultControllerGetDesiredSize<T>(this);
  }

  get byobRequest(): __TsrReadableStreamBYOBRequest | null { return __tsrReadableByteStreamControllerGetBYOBRequest<T>(this); } // @byob

  close(): void {
    if (this._byteMode) { __tsrReadableByteStreamControllerCheck<T>(this); __tsrReadableByteStreamControllerClose<T>(this); return; } // @byob
    if (this._bytes) __tsrReadableByteStreamControllerCheck<T>(this);
    if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(this)) {
      throw __tsrStateError('Controller is already closed');
    }
    __tsrReadableStreamDefaultControllerClose<T>(this);
  }

  enqueue(chunk: T): void {
    if (this._byteMode) { __tsrReadableByteStreamControllerEnqueueChecked<T>(this, chunk); return; } // @byob
    if (this._bytes) {
      // The size is the chunk's byte length.
      const size = this._sizeAlgorithm;
      if (size !== undefined && size(chunk) === 0) throw __tsrStateError('chunk ArrayBuffer is zero-length or detached');
      __tsrReadableByteStreamControllerCheck<T>(this);
    }
    if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(this)) {
      throw __tsrStateError('Controller is already closed');
    }
    __tsrReadableStreamDefaultControllerEnqueue<T>(this, chunk);
  }

  error(error: unknown = undefined): void {
    if (this._byteMode) { __tsrReadableByteStreamControllerError<T>(this, error); return; } // @byob
    __tsrReadableStreamDefaultControllerError<T>(this, error);
  }
}

// ReadableByteStreamController's close and enqueue: their state errors.
function __tsrReadableByteStreamControllerCheck<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (controller._closeRequested) throw __tsrStateError('Controller is already closed');
  if (controller._stream._state !== 'readable') throw __tsrStateError('ReadableStream is already closed');
}

// The type the rewrite gives ReadableByteStreamController.
type __TsrReadableByteStreamController = __TsrReadableStreamDefaultController<Uint8Array>;

function __tsrReadableStreamCancel<T>(stream: __TsrReadableStream<T>, reason: unknown): Promise<void> {
  stream._disturbed = true;
  if (stream._state === 'closed') return Promise.resolve();
  if (stream._state === 'errored') return Promise.reject(stream._storedError);
  __tsrReadableStreamClose<T>(stream);
  const reader = stream._reader; // @byob
  if (reader !== undefined && reader._byob) __tsrReadableStreamBYOBReaderCloseReadIntoRequests<T>(reader); // @byob
  const controller = stream._controller;
  if (controller._byteMode) __tsrReadableByteStreamControllerClearPendingPullIntos<T>(controller); // @byob
  controller._byteQueue = []; // @byob
  controller._queue = [];
  controller._queueTotalSize = 0;
  const cancel = controller._cancelAlgorithm;
  const result = cancel !== undefined ? cancel(reason) : Promise.resolve();
  __tsrReadableStreamDefaultControllerClearAlgorithms<T>(controller);
  return result.then(() => {});
}

function __tsrReadableStreamClose<T>(stream: __TsrReadableStream<T>): void {
  stream._state = 'closed';
  const reader = stream._reader;
  if (reader === undefined) return;
  reader._close.resolve();
  const requests = reader._readRequests.slice();
  reader._readRequests = [];
  for (const request of requests) request.close();
}

function __tsrReadableStreamError<T>(stream: __TsrReadableStream<T>, error: unknown): void {
  stream._state = 'errored';
  stream._storedError = error;
  const reader = stream._reader;
  if (reader === undefined) return;
  __tsrHandled(reader._close.promise);
  reader._close.reject(error);
  const requests = reader._readRequests.slice();
  reader._readRequests = [];
  for (const request of requests) request.error(error);
  if (reader._byob) __tsrReadableStreamBYOBReaderErrorReadIntoRequests<T>(reader, error); // @byob
}

function __tsrReadableStreamDefaultReaderRelease<T>(reader: __TsrReadableStreamDefaultReader<T>): void {
  __tsrReadableStreamReaderGenericRelease<T>(reader);
  const error = __tsrStateError('Releasing reader');
  const requests = reader._readRequests.slice();
  reader._readRequests = [];
  for (const request of requests) request.error(error);
}

function __tsrReadableStreamReaderGenericRelease<T>(reader: __TsrReadableStreamDefaultReader<T>): void {
  const stream = reader._stream;
  if (stream === undefined) return;
  const released = __tsrStateError('Reader released');
  if (stream._state === 'readable') reader._close.reject(released);
  else reader._close = new __TsrVoidDeferred(true, released, true);
  __tsrHandled(reader._close.promise);
  if (stream._controller._byteMode) __tsrReadableByteStreamControllerRelease<T>(stream._controller); // @byob
  stream._reader = undefined;
  reader._stream = undefined;
}

function __tsrReadableStreamDefaultReaderRead<T>(reader: __TsrReadableStreamDefaultReader<T>,
    request: __TsrReadRequest<T>): void {
  const stream = reader._stream;
  if (stream === undefined) return;
  stream._disturbed = true;
  if (stream._state === 'closed') request.close();
  else if (stream._state === 'errored') request.error(stream._storedError);
  else __tsrReadableStreamDefaultControllerPullSteps<T>(stream._controller, request);
}

function __tsrReadableStreamDefaultControllerClose<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(controller)) return;
  // (A byte stream's controller closes an empty queue without marking the close requested.)
  if (!controller._bytes || controller._queue.length) controller._closeRequested = true;
  if (!controller._queue.length) {
    __tsrReadableStreamDefaultControllerClearAlgorithms<T>(controller);
    __tsrReadableStreamClose<T>(controller._stream);
  }
}

function __tsrReadableStreamDefaultControllerEnqueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    chunk: T): void {
  if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(controller)) return;
  const stream = controller._stream;
  const reader = stream._reader;
  if (reader !== undefined && reader._readRequests.length) {
    const request = reader._readRequests.shift();
    if (request !== undefined) request.chunk(chunk);
  } else {
    try {
      const size = controller._sizeAlgorithm;
      const chunkSize = __tsrChunkSize(size !== undefined ? size(chunk) : 1);
      controller._queue.push(new __TsrQueueEntry<T>(chunk, chunkSize, false));
      controller._queueTotalSize += chunkSize;
    } catch (error) {
      __tsrReadableStreamDefaultControllerError<T>(controller, error);
      throw error;
    }
  }
  __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableStreamDefaultControllerHasBackpressure<T>(controller: __TsrReadableStreamDefaultController<T>): boolean {
  return !__tsrReadableStreamDefaultControllerShouldCallPull<T>(controller);
}

function __tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(controller: __TsrReadableStreamDefaultController<T>): boolean {
  return !controller._closeRequested && controller._stream._state === 'readable';
}

function __tsrReadableStreamDefaultControllerGetDesiredSize<T>(controller: __TsrReadableStreamDefaultController<T>): number | null {
  const state = controller._stream._state;
  if (state === 'errored') return null;
  if (state === 'closed') return 0;
  return controller._highWaterMark - controller._queueTotalSize;
}

function __tsrReadableStreamDefaultControllerShouldCallPull<T>(controller: __TsrReadableStreamDefaultController<T>): boolean {
  if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(controller) || !controller._started) return false;
  const reader = controller._stream._reader;
  if (reader !== undefined && reader._readRequests.length) return true;
  return controller._highWaterMark - controller._queueTotalSize > 0;
}

function __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (controller._byteMode) { __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller); return; } // @byob
  if (!__tsrReadableStreamDefaultControllerShouldCallPull<T>(controller)) return;
  if (controller._pulling) {
    controller._pullAgain = true;
    return;
  }
  controller._pulling = true;
  const pull = controller._pullAlgorithm;
  const result = pull !== undefined ? pull() : Promise.resolve();
  result.then(() => {
    controller._pulling = false;
    if (controller._pullAgain) {
      controller._pullAgain = false;
      __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(controller);
    }
  }, (error: unknown) => __tsrReadableStreamDefaultControllerError<T>(controller, error));
}

function __tsrReadableStreamDefaultControllerClearAlgorithms<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  controller._pullAlgorithm = undefined;
  controller._cancelAlgorithm = undefined;
  controller._sizeAlgorithm = undefined;
}

function __tsrReadableStreamDefaultControllerError<T>(controller: __TsrReadableStreamDefaultController<T>,
    error: unknown): void {
  if (controller._byteMode) { __tsrReadableByteStreamControllerError<T>(controller, error); return; } // @byob
  const stream = controller._stream;
  if (stream._state === 'readable') {
    controller._queue = [];
    controller._queueTotalSize = 0;
    __tsrReadableStreamDefaultControllerClearAlgorithms<T>(controller);
    __tsrReadableStreamError<T>(stream, error);
  }
}

function __tsrReadableStreamDefaultControllerPullSteps<T>(controller: __TsrReadableStreamDefaultController<T>,
    request: __TsrReadRequest<T>): void {
  if (controller._byteMode) { __tsrReadableByteStreamControllerPullSteps<T>(controller, request); return; } // @byob
  const stream = controller._stream;
  const entry = controller._queue.shift();
  if (entry !== undefined) {
    controller._queueTotalSize = Math.max(0, controller._queueTotalSize - entry.size);
    if (controller._closeRequested && !controller._queue.length) {
      __tsrReadableStreamDefaultControllerClearAlgorithms<T>(controller);
      __tsrReadableStreamClose<T>(stream);
    } else {
      __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(controller);
    }
    request.chunk(entry.value);
    return;
  }
  const reader = stream._reader;
  if (reader !== undefined) reader._readRequests.push(request);
  __tsrReadableStreamDefaultControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableStreamTee<T>(stream: __TsrReadableStream<T>): [__TsrReadableStream<T>, __TsrReadableStream<T>] {
  if (stream._controller._byteMode) return __tsrReadableByteStreamTee<T>(stream); // @byob
  const tee = new __TsrTee<T>(stream, new __TsrReadableStreamDefaultReader<T>(stream));
  const branch1 = __tsrCreateReadableStream<T>(() => undefined, () => tee.pull(), (reason: unknown) => tee.cancel1(reason), 1, undefined);
  const branch2 = __tsrCreateReadableStream<T>(() => undefined, () => tee.pull(), (reason: unknown) => tee.cancel2(reason), 1, undefined);
  tee.branch1 = branch1;
  tee.branch2 = branch2;
  tee.reader._close.promise.then(undefined, (error: unknown) => tee.errored(error));
  return [branch1, branch2];
}

class __TsrTee<T> {
  stream: __TsrReadableStream<T>;
  reader: __TsrReadableStreamDefaultReader<T>;
  reading = false;
  canceled1 = false;
  canceled2 = false;
  reason1: unknown = undefined;
  reason2: unknown = undefined;
  branch1: __TsrReadableStream<T> | undefined = undefined;
  branch2: __TsrReadableStream<T> | undefined = undefined;
  cancelPromise = new __TsrVoidDeferred();

  constructor(stream: __TsrReadableStream<T>, reader: __TsrReadableStreamDefaultReader<T>) {
    this.stream = stream;
    this.reader = reader;
  }

  pull(): Promise<void> {
    if (this.reading) return Promise.resolve();
    this.reading = true;
    const tee: __TsrTee<T> = this;
    __tsrReadableStreamDefaultReaderRead<T>(this.reader, new __TsrReadRequest<T>(
      (value: T) => queueMicrotask(() => tee.chunk(value)),
      // The process.nextTick is Node.js's (nodejs/node#39758), not the specification's.
      () => process.nextTick(() => tee.close()),
      () => {
        tee.reading = false;
      }));
    return Promise.resolve();
  }

  chunk(value: T): void {
    this.reading = false;
    const branch1 = this.branch1;
    const branch2 = this.branch2;
    if (!this.canceled1 && branch1 !== undefined) __tsrReadableStreamDefaultControllerEnqueue<T>(branch1._controller, value);
    if (!this.canceled2 && branch2 !== undefined) __tsrReadableStreamDefaultControllerEnqueue<T>(branch2._controller, value);
  }

  close(): void {
    this.reading = false;
    const branch1 = this.branch1;
    const branch2 = this.branch2;
    if (!this.canceled1 && branch1 !== undefined) __tsrReadableStreamDefaultControllerClose<T>(branch1._controller);
    if (!this.canceled2 && branch2 !== undefined) __tsrReadableStreamDefaultControllerClose<T>(branch2._controller);
    if (!this.canceled1 || !this.canceled2) this.cancelPromise.resolve();
  }

  errored(error: unknown): void {
    const branch1 = this.branch1;
    const branch2 = this.branch2;
    if (branch1 !== undefined) __tsrReadableStreamDefaultControllerError<T>(branch1._controller, error);
    if (branch2 !== undefined) __tsrReadableStreamDefaultControllerError<T>(branch2._controller, error);
    if (!this.canceled1 || !this.canceled2) this.cancelPromise.resolve();
  }

  cancelBoth(): void {
    const composite: unknown[] = [this.reason1, this.reason2];
    this.cancelPromise.resolveWith(__tsrReadableStreamCancel<T>(this.stream, composite));
  }

  cancel1(reason: unknown): Promise<void> {
    this.canceled1 = true;
    this.reason1 = reason;
    if (this.canceled2) this.cancelBoth();
    return this.cancelPromise.promise;
  }

  cancel2(reason: unknown): Promise<void> {
    this.canceled2 = true;
    this.reason2 = reason;
    if (this.canceled1) this.cancelBoth();
    return this.cancelPromise.promise;
  }
}

// @byob-begin
// ---- Byte streams with BYOB readers, BYOB requests, autoAllocateChunkSize or tees
//
// In a program using any of these, every byte stream runs Node.js's ReadableByteStreamController
// (readablestream.js from readableByteStreamControllerPullInto on), statement for statement:
// queued chunks are a buffer, an offset and a length, a BYOB read transfers the reader's buffer
// into a pull-into descriptor the source fills through controller.byobRequest, and the reader
// gets a view of the buffer transferred back. Buffers and views are the shared ArrayBuffers of
// docs/language/bytes.md, so transfers detach as in Node.js. src/streams.mjs leaves this part
// (and the lines marked for it above) out of other programs.

// Node.js's argument errors: the reason and the value as util.inspect shows it.
function __tsrError_ERR_INVALID_ARG_VALUE_2(name: string, shown: string, reason: string): TypeError {
  return new TypeError(`The ${name.includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${shown}`);
}

function __tsrError_ERR_INVALID_ARG_VALUE_3(name: string, shown: string): RangeError {
  return new RangeError(`The ${name.includes('.') ? 'property' : 'argument'} '${name}' is invalid. Received ${shown}`);
}

function __tsrError_ERR_INVALID_STATE_2(message: string): RangeError {
  return new RangeError('Invalid state: ' + message);
}

function __tsrError_ERR_OUT_OF_RANGE(name: string, range: string, received: number): RangeError {
  let shown = __tsrShownNumber(received);
  if (Number.isInteger(received) && Math.abs(received) > 2 ** 32) {
    // addNumericalSeparator
    let result = '';
    let i = shown.length;
    const start = shown[0] === '-' ? 1 : 0;
    for (; i >= start + 4; i -= 3) result = `_${shown.slice(i - 3, i)}${result}`;
    shown = `${shown.slice(0, i)}${result}`;
  }
  return new RangeError(`The value of "${name}" is out of range. It must be ${range}. Received ${shown}`);
}

function __tsrError_ERR_INTERNAL_ASSERTION(): Error {
  return new Error('This is caused by either a bug in Node.js or incorrect usage of Node.js internals.\n'
    + 'Please open an issue with this stack trace at https://github.com/nodejs/node/issues\n');
}

function __tsrShownNumber(value: number): string {
  return value === 0 && 1 / value < 0 ? '-0' : String(value);
}

// A Uint8Array as ERR_INVALID_ARG_VALUE shows it: util.inspect's form (formatTypedArray, with
// groupArrayElements and reduceToSingleString at the top level), cut after 128 characters.
function __tsrShownView(view: Uint8Array): string {
  const shown = __tsrInspectView(view);
  return shown.length > 128 ? `${shown.slice(0, 128)}...` : shown;
}

function __tsrInspectView(view: Uint8Array): string {
  const length = view.length;
  const maxLength = Math.min(100, length);
  const remaining = length - maxLength;
  let output: string[] = [];
  for (let i = 0; i < maxLength; ++i) output.push(String(view[i]!));
  if (remaining > 0) output.push(`... ${remaining} more item${remaining > 1 ? 's' : ''}`);
  const open = `Uint8Array(${length}) [`;
  if (output.length === 0) return `${open}]`;
  const entries = output.length;
  if (entries > 6) output = __tsrGroupArrayElements(output, remaining > 0);
  if (entries === output.length) {
    // isBelowBreakLength
    const start = output.length + open.length + 10;
    let totalLength = output.length + start;
    let below = totalLength + output.length <= 80;
    for (let i = 0; below && i < output.length; i++) {
      totalLength += output[i]!.length;
      if (totalLength > 80) below = false;
    }
    if (below) return `${open} ${output.join(', ')} ]`;
  }
  return `${open}\n  ${output.join(',\n  ')}\n]`;
}

// util.inspect's groupArrayElements for numbers, with the default options.
function __tsrGroupArrayElements(output: string[], more: boolean): string[] {
  let totalLength = 0;
  let maxLength = 0;
  const outputLength = more ? output.length - 1 : output.length;
  const separatorSpace = 2;
  const dataLen: number[] = [];
  for (let i = 0; i < outputLength; i++) {
    const len = output[i]!.length;
    dataLen.push(len);
    totalLength += len + separatorSpace;
    if (maxLength < len) maxLength = len;
  }
  const actualMax = maxLength + separatorSpace;
  if (!(actualMax * 3 < 80 && (totalLength / actualMax > 5 || maxLength <= 6))) return output;
  const approxCharHeights = 2.5;
  const averageBias = Math.sqrt(actualMax - totalLength / output.length);
  const biasedMax = Math.max(actualMax - 3 - averageBias, 1);
  const columns = Math.min(Math.round(Math.sqrt(approxCharHeights * biasedMax * outputLength) / biasedMax),
    Math.floor(80 / actualMax), 3 * 4, 15);
  if (columns <= 1) return output;
  const tmp: string[] = [];
  const maxLineLength: number[] = [];
  for (let i = 0; i < columns; i++) {
    let lineLength = 0;
    for (let j = i; j < outputLength; j += columns) {
      if (dataLen[j]! > lineLength) lineLength = dataLen[j]!;
    }
    maxLineLength.push(lineLength + separatorSpace);
  }
  for (let i = 0; i < outputLength; i += columns) {
    const max = Math.min(i + columns, outputLength);
    let str = '';
    let j = i;
    for (; j < max - 1; j++) str += `${output[j]!}, `.padStart(maxLineLength[j - i]!, ' ');
    str += output[j]!.padStart(maxLineLength[j - i]! - separatorSpace, ' ');
    tmp.push(str);
  }
  if (more) tmp.push(output[outputLength]!);
  return tmp;
}

// A pull-into descriptor, of a view whose elements are `elementSize` bytes (1 for a Uint8Array
// or a DataView).
class __TsrPullIntoDescriptor {
  buffer: ArrayBuffer;
  bufferByteLength: number;
  byteOffset: number;
  byteLength: number;
  bytesFilled = 0;
  minimumFill: number;
  elementSize: number;
  type: 'default' | 'byob' | 'none';
  constructor(buffer: ArrayBuffer, bufferByteLength: number, byteOffset: number, byteLength: number, minimumFill: number,
      elementSize: number, type: 'default' | 'byob' | 'none') {
    this.buffer = buffer;
    this.bufferByteLength = bufferByteLength;
    this.byteOffset = byteOffset;
    this.byteLength = byteLength;
    this.minimumFill = minimumFill;
    this.elementSize = elementSize;
    this.type = type;
  }
}

class __TsrByteQueueEntry {
  buffer: ArrayBuffer;
  byteOffset: number;
  byteLength: number;
  constructor(buffer: ArrayBuffer, byteOffset: number, byteLength: number) {
    this.buffer = buffer;
    this.byteOffset = byteOffset;
    this.byteLength = byteLength;
  }
}

// A filled view (readableByteStreamControllerConvertPullIntoDescriptor): the arguments of its
// constructor, `new ctor(buffer, byteOffset, length)`, which the reader calls.
class __TsrFilledView {
  buffer: ArrayBuffer;
  byteOffset: number;
  length: number;
  elementSize: number;
  constructor(buffer: ArrayBuffer, byteOffset: number, length: number, elementSize: number) {
    this.buffer = buffer;
    this.byteOffset = byteOffset;
    this.length = length;
    this.elementSize = elementSize;
  }
}

class __TsrReadIntoRequest {
  chunk: (view: __TsrFilledView) => void;
  close: (view: __TsrFilledView | undefined) => void;
  error: (reason: unknown) => void;
  constructor(chunk: (view: __TsrFilledView) => void, close: (view: __TsrFilledView | undefined) => void,
      error: (reason: unknown) => void) {
    this.chunk = chunk;
    this.close = close;
    this.error = error;
  }
}

class __TsrReadableStreamBYOBRequest {
  _view: Uint8Array<ArrayBuffer> | null;
  // The view while the request is valid.
  _viewed: Uint8Array<ArrayBuffer>;
  // The controller's respond and respondWithNewView (undefined once invalidated).
  _respond: ((bytesWritten: number) => void) | undefined;
  _respondWithNewView: ((buffer: ArrayBuffer, byteOffset: number, byteLength: number, shown: () => string) => void) | undefined;
  constructor(view: Uint8Array<ArrayBuffer>, respond: (bytesWritten: number) => void,
      respondWithNewView: (buffer: ArrayBuffer, byteOffset: number, byteLength: number, shown: () => string) => void) {
    this._view = view;
    this._viewed = view;
    this._respond = respond;
    this._respondWithNewView = respondWithNewView;
  }

  get view(): Uint8Array<ArrayBuffer> | null {
    return this._view;
  }

  respond(bytesWritten: number): void {
    const respond = this._respond;
    if (respond === undefined) throw __tsrStateError('This BYOB request has been invalidated');
    const viewBuffer = this._viewed.buffer;
    if (viewBuffer.detached) throw __tsrStateError('Viewed ArrayBuffer is detached');
    respond(bytesWritten);
  }

  respondWithNewView(view: Uint8Array): void {
    const respond = this._respondWithNewView;
    if (respond === undefined) throw __tsrStateError('This BYOB request has been invalidated');
    const buffer = view.buffer as ArrayBuffer;
    if (buffer.detached) throw __tsrStateError('Viewed ArrayBuffer is detached');
    respond(buffer, view.byteOffset, view.byteLength, (): string => __tsrShownView(view));
  }
}

// ReadableStreamBYOBReader: the program's reader, over a reader of the stream marked as a BYOB
// reader (the stream's reader for every algorithm).
class __TsrReadableStreamBYOBReader {
  _attached: () => boolean;
  _readInto: (buffer: ArrayBuffer, byteOffset: number, byteLength: number, elementSize: number, min: number,
    request: __TsrReadIntoRequest) => void;
  _release: () => void;
  _closed: () => Promise<void>;
  _cancel: (reason: unknown) => Promise<void>;
  constructor(attached: () => boolean, readInto: (buffer: ArrayBuffer, byteOffset: number, byteLength: number, elementSize: number,
      min: number, request: __TsrReadIntoRequest) => void, release: () => void, closed: () => Promise<void>,
      cancel: (reason: unknown) => Promise<void>) {
    this._attached = attached;
    this._readInto = readInto;
    this._release = release;
    this._closed = closed;
    this._cancel = cancel;
  }

  async read(view: Uint8Array, options: { min?: number } = {}): Promise<__TsrReadResult<Uint8Array<ArrayBuffer>>> {
    const viewByteLength = view.byteLength;
    const viewBuffer = view.buffer as ArrayBuffer;
    const viewBufferByteLength = viewBuffer.byteLength;
    if (viewByteLength === 0 || viewBufferByteLength === 0) {
      throw __tsrStateError('View or Viewed ArrayBuffer is zero-length or detached');
    }
    const min = options.min ?? 1;
    __tsrBYOBReadMin(min);
    if (min > view.length) throw __tsrError_ERR_OUT_OF_RANGE('options.min', '<= view.length', min);
    if (!this._attached()) throw __tsrStateError('The reader is not attached to a stream');
    const deferred = new __TsrDeferred<__TsrReadResult<Uint8Array<ArrayBuffer>>>();
    this._readInto(viewBuffer, view.byteOffset, viewByteLength, 1, min, new __TsrReadIntoRequest(
      (filled: __TsrFilledView) => deferred.resolve({ value: new Uint8Array(filled.buffer, filled.byteOffset, filled.length), done: false }),
      (filled: __TsrFilledView | undefined) => deferred.resolve({
        value: filled === undefined ? undefined : new Uint8Array(filled.buffer, filled.byteOffset, filled.length), done: true }),
      (reason: unknown) => deferred.reject(reason)));
    return deferred.promise;
  }

  async _readDataView(view: DataView, options: { min?: number } = {}): Promise<__TsrReadResult<DataView<ArrayBuffer>>> {
    const viewByteLength = view.byteLength;
    const viewBuffer = view.buffer as ArrayBuffer;
    const viewBufferByteLength = viewBuffer.byteLength;
    if (viewByteLength === 0 || viewBufferByteLength === 0) {
      throw __tsrStateError('View or Viewed ArrayBuffer is zero-length or detached');
    }
    const min = options.min ?? 1;
    __tsrBYOBReadMin(min);
    if (min > viewByteLength) throw __tsrError_ERR_OUT_OF_RANGE('options.min', '<= view.byteLength', min);
    if (!this._attached()) throw __tsrStateError('The reader is not attached to a stream');
    const deferred = new __TsrDeferred<__TsrReadResult<DataView<ArrayBuffer>>>();
    this._readInto(viewBuffer, view.byteOffset, viewByteLength, 1, min, new __TsrReadIntoRequest(
      (filled: __TsrFilledView) => deferred.resolve({ value: new DataView(filled.buffer, filled.byteOffset, filled.length), done: false }),
      (filled: __TsrFilledView | undefined) => deferred.resolve({
        value: filled === undefined ? undefined : new DataView(filled.buffer, filled.byteOffset, filled.length), done: true }),
      (reason: unknown) => deferred.reject(reason)));
    return deferred.promise;
  }

  releaseLock(): void {
    this._release();
  }

  get closed(): Promise<void> {
    return this._closed();
  }

  cancel(reason: unknown = undefined): Promise<void> {
    if (!this._attached()) return Promise.reject(__tsrStateError('The reader is not attached to a stream'));
    return this._cancel(reason);
  }
}

// The checks of a BYOB read's `min` before its view's length.
function __tsrBYOBReadMin(min: number): void {
  if (!Number.isInteger(min)) throw __tsrError_ERR_INVALID_ARG_VALUE_2('options.min', __tsrShownNumber(min), 'must be an integer');
  if (min <= 0) throw __tsrError_ERR_INVALID_ARG_VALUE_2('options.min', __tsrShownNumber(min), 'must be greater than 0');
}

// A value stored closures reach (one they pass to functions that change it).
class __TsrHolder<V> {
  value: V;
  constructor(value: V) {
    this.value = value;
  }
}

// getReader({ mode: 'byob' }).
function __tsrGetBYOBReader<T>(stream: __TsrReadableStream<T>): __TsrReadableStreamBYOBReader {
  const holder = new __TsrHolder<__TsrReadableStreamDefaultReader<T>>(__tsrNewBYOBReader<T>(stream));
  return new __TsrReadableStreamBYOBReader(
    (): boolean => holder.value._stream !== undefined,
    (buffer: ArrayBuffer, byteOffset: number, byteLength: number, elementSize: number, min: number, request: __TsrReadIntoRequest): void => {
      __tsrReadableStreamBYOBReaderRead<T>(holder.value, buffer, byteOffset, byteLength, elementSize, min, request);
    },
    (): void => {
      if (holder.value._stream !== undefined) __tsrReadableStreamBYOBReaderRelease<T>(holder.value);
    },
    (): Promise<void> => holder.value._close.promise,
    (reason: unknown): Promise<void> => __tsrReadableStreamCancel<T>(holder.value._stream!, reason));
}

// new ReadableStreamBYOBReader(stream) (setupReadableStreamBYOBReader).
function __tsrNewBYOBReader<T>(stream: __TsrReadableStream<T>): __TsrReadableStreamDefaultReader<T> {
  if (stream._reader !== undefined) throw __tsrStateError('ReadableStream is locked');
  if (!stream._controller._byteMode) {
    throw __tsrError_ERR_INVALID_ARG_VALUE_2('stream', `ReadableStream { locked: false, state: '${stream._state}', supportsBYOB: false }`,
      'must be a byte stream');
  }
  const reader = new __TsrReadableStreamDefaultReader<T>(stream);
  reader._byob = true;
  return reader;
}

function __tsrReadableStreamBYOBReaderCloseReadIntoRequests<T>(reader: __TsrReadableStreamDefaultReader<T>): void {
  const requests = reader._readIntoRequests.slice();
  reader._readIntoRequests = [];
  for (const request of requests) request.close(undefined);
}

function __tsrReadableStreamBYOBReaderRelease<T>(reader: __TsrReadableStreamDefaultReader<T>): void {
  __tsrReadableStreamReaderGenericRelease<T>(reader);
  __tsrReadableStreamBYOBReaderErrorReadIntoRequests<T>(reader, __tsrStateError('Releasing reader'));
}

function __tsrReadableStreamBYOBReaderErrorReadIntoRequests<T>(reader: __TsrReadableStreamDefaultReader<T>, error: unknown): void {
  const requests = reader._readIntoRequests.slice();
  reader._readIntoRequests = [];
  for (const request of requests) request.error(error);
}

function __tsrReadableStreamBYOBReaderRead<T>(reader: __TsrReadableStreamDefaultReader<T>, buffer: ArrayBuffer, byteOffset: number,
    byteLength: number, elementSize: number, min: number, request: __TsrReadIntoRequest): void {
  const stream = reader._stream;
  if (stream === undefined) return;
  stream._disturbed = true;
  if (stream._state === 'errored') {
    request.error(stream._storedError);
    return;
  }
  __tsrReadableByteStreamControllerPullInto<T>(stream._controller, buffer, byteOffset, byteLength, elementSize, min, request);
}

function __tsrReadableStreamHasDefaultReader<T>(stream: __TsrReadableStream<T>): boolean {
  const reader = stream._reader;
  return reader !== undefined && !reader._byob;
}

function __tsrReadableStreamHasBYOBReader<T>(stream: __TsrReadableStream<T>): boolean {
  const reader = stream._reader;
  return reader !== undefined && reader._byob;
}

function __tsrReadableStreamGetNumReadRequests<T>(stream: __TsrReadableStream<T>): number {
  return stream._reader!._readRequests.length;
}

function __tsrReadableStreamGetNumReadIntoRequests<T>(stream: __TsrReadableStream<T>): number {
  return stream._reader!._readIntoRequests.length;
}

function __tsrReadableStreamFulfillReadRequest<T>(stream: __TsrReadableStream<T>, chunk: Uint8Array<ArrayBuffer>, done: boolean): void {
  const reader = stream._reader!;
  const request = reader._readRequests.shift()!;
  if (done) request.close();
  else request.chunk(stream._controller._fromBytes!(chunk));
}

function __tsrReadableStreamFulfillReadIntoRequest<T>(stream: __TsrReadableStream<T>, chunk: __TsrFilledView, done: boolean): void {
  const reader = stream._reader!;
  const request = reader._readIntoRequests.shift()!;
  if (done) request.close(chunk);
  else request.chunk(chunk);
}

function __tsrReadableStreamAddReadIntoRequest<T>(stream: __TsrReadableStream<T>, request: __TsrReadIntoRequest): void {
  stream._reader!._readIntoRequests.push(request);
}

function __tsrReadableByteStreamControllerConvertPullIntoDescriptor(desc: __TsrPullIntoDescriptor): __TsrFilledView {
  const buffer = desc.buffer;
  const bytesFilled = desc.bytesFilled;
  const byteLength = desc.byteLength;
  const byteOffset = desc.byteOffset;
  const elementSize = desc.elementSize;
  if (bytesFilled > byteLength) throw __tsrError_ERR_INVALID_STATE_2('The buffer size is invalid');
  const transferredBuffer = buffer.transfer();
  return new __TsrFilledView(transferredBuffer, byteOffset, bytesFilled / elementSize, desc.elementSize);
}

// The controller's byobRequest getter.
function __tsrReadableByteStreamControllerGetBYOBRequest<T>(controller: __TsrReadableStreamDefaultController<T>): __TsrReadableStreamBYOBRequest | null {
  if (!controller._byteMode) return null;
  if (controller._byobRequestSlot === null && controller._pendingPullIntos.length) {
    const desc = controller._pendingPullIntos[0]!;
    const view = new Uint8Array(desc.buffer, desc.byteOffset + desc.bytesFilled, desc.byteLength - desc.bytesFilled);
    const holder = new __TsrHolder<__TsrReadableStreamDefaultController<T>>(controller);
    controller._byobRequestSlot = new __TsrReadableStreamBYOBRequest(view,
      (bytesWritten: number): void => __tsrReadableByteStreamControllerRespond<T>(holder.value, bytesWritten),
      (buffer: ArrayBuffer, byteOffset: number, byteLength: number, shown: () => string): void => {
        __tsrReadableByteStreamControllerRespondWithNewView<T>(holder.value, buffer, byteOffset, byteLength, shown);
      });
  }
  return controller._byobRequestSlot;
}

// The controller's enqueue.
function __tsrReadableByteStreamControllerEnqueueChecked<T>(controller: __TsrReadableStreamDefaultController<T>, chunk: T): void {
  const bytes = controller._toBytes!(chunk);
  const chunkByteLength = bytes.byteLength;
  const chunkBuffer = bytes.buffer as ArrayBuffer;
  const chunkBufferByteLength = chunkBuffer.byteLength;
  if (chunkByteLength === 0 || chunkBufferByteLength === 0) throw __tsrStateError('chunk ArrayBuffer is zero-length or detached');
  __tsrReadableByteStreamControllerCheck<T>(controller);
  __tsrReadableByteStreamControllerEnqueue<T>(controller, bytes);
}

// The controller's kRelease.
function __tsrReadableByteStreamControllerRelease<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (controller._pendingPullIntos.length > 0) {
    const firstPendingPullInto = controller._pendingPullIntos[0]!;
    firstPendingPullInto.type = 'none';
    controller._pendingPullIntos = [firstPendingPullInto];
  }
}

function __tsrReadableByteStreamControllerClose<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  const stream = controller._stream;
  if (controller._closeRequested || stream._state !== 'readable') return;
  if (controller._queueTotalSize) {
    controller._closeRequested = true;
    return;
  }
  if (controller._pendingPullIntos.length) {
    const firstPendingPullInto = controller._pendingPullIntos[0]!;
    if (firstPendingPullInto.bytesFilled % firstPendingPullInto.elementSize !== 0) {
      const error = __tsrStateError('Partial read');
      __tsrReadableByteStreamControllerError<T>(controller, error);
      throw error;
    }
  }
  __tsrReadableByteStreamControllerClearAlgorithms<T>(controller);
  __tsrReadableStreamClose<T>(stream);
}

function __tsrReadableByteStreamControllerCommitPullIntoDescriptor<T>(stream: __TsrReadableStream<T>, desc: __TsrPullIntoDescriptor): void {
  let done = false;
  if (stream._state === 'closed') done = true;
  const filledView = __tsrReadableByteStreamControllerConvertPullIntoDescriptor(desc);
  if (desc.type === 'default') {
    __tsrReadableStreamFulfillReadRequest<T>(stream, new Uint8Array(filledView.buffer, filledView.byteOffset, filledView.length), done);
  } else {
    __tsrReadableStreamFulfillReadIntoRequest<T>(stream, filledView, done);
  }
}

function __tsrReadableByteStreamControllerCommitPullIntoDescriptors<T>(stream: __TsrReadableStream<T>,
    descriptors: __TsrPullIntoDescriptor[]): void {
  for (let i = 0; i < descriptors.length; ++i) __tsrReadableByteStreamControllerCommitPullIntoDescriptor<T>(stream, descriptors[i]!);
}

function __tsrReadableByteStreamControllerInvalidateBYOBRequest<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  const request = controller._byobRequestSlot;
  if (request === null) return;
  request._respond = undefined;
  request._respondWithNewView = undefined;
  request._view = null;
  controller._byobRequestSlot = null;
}

function __tsrReadableByteStreamControllerClearAlgorithms<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  controller._pullAlgorithm = undefined;
  controller._cancelAlgorithm = undefined;
}

function __tsrReadableByteStreamControllerClearPendingPullIntos<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  __tsrReadableByteStreamControllerInvalidateBYOBRequest<T>(controller);
  controller._pendingPullIntos = [];
}

function __tsrReadableByteStreamControllerShouldCallPull<T>(controller: __TsrReadableStreamDefaultController<T>): boolean {
  const stream = controller._stream;
  if (stream._state !== 'readable' || controller._closeRequested || !controller._started) return false;
  if (__tsrReadableStreamHasDefaultReader<T>(stream) && __tsrReadableStreamGetNumReadRequests<T>(stream) > 0) return true;
  if (__tsrReadableStreamHasBYOBReader<T>(stream) && __tsrReadableStreamGetNumReadIntoRequests<T>(stream) > 0) return true;
  const desiredSize = __tsrReadableStreamDefaultControllerGetDesiredSize<T>(controller)!;
  return desiredSize > 0;
}

function __tsrReadableByteStreamControllerHandleQueueDrain<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (!controller._queueTotalSize && controller._closeRequested) {
    __tsrReadableByteStreamControllerClearAlgorithms<T>(controller);
    __tsrReadableStreamClose<T>(controller._stream);
    return;
  }
  __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableByteStreamControllerPullInto<T>(controller: __TsrReadableStreamDefaultController<T>, buffer: ArrayBuffer,
    byteOffset: number, byteLength: number, elementSize: number, min: number, readIntoRequest: __TsrReadIntoRequest): void {
  const closeRequested = controller._closeRequested;
  const stream = controller._stream;
  const minimumFill = min * elementSize;
  const bufferByteLength = buffer.byteLength;
  let transferredBuffer: ArrayBuffer | undefined = undefined;
  try {
    transferredBuffer = buffer.transfer();
  } catch (error) {
    readIntoRequest.error(error);
    return;
  }
  const desc = new __TsrPullIntoDescriptor(transferredBuffer!, bufferByteLength, byteOffset, byteLength, minimumFill, elementSize, 'byob');
  if (controller._pendingPullIntos.length) {
    controller._pendingPullIntos.push(desc);
    __tsrReadableStreamAddReadIntoRequest<T>(stream, readIntoRequest);
    return;
  }
  if (stream._state === 'closed') {
    readIntoRequest.close(new __TsrFilledView(desc.buffer, byteOffset, 0, elementSize));
    return;
  }
  if (controller._queueTotalSize) {
    if (__tsrReadableByteStreamControllerFillPullIntoDescriptorFromQueue<T>(controller, desc)) {
      const filledView = __tsrReadableByteStreamControllerConvertPullIntoDescriptor(desc);
      __tsrReadableByteStreamControllerHandleQueueDrain<T>(controller);
      readIntoRequest.chunk(filledView);
      return;
    }
    if (closeRequested) {
      const error = __tsrStateError('ReadableStream closed');
      __tsrReadableByteStreamControllerError<T>(controller, error);
      readIntoRequest.error(error);
      return;
    }
  }
  controller._pendingPullIntos.push(desc);
  __tsrReadableStreamAddReadIntoRequest<T>(stream, readIntoRequest);
  __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableByteStreamControllerRespondInternal<T>(controller: __TsrReadableStreamDefaultController<T>, bytesWritten: number): void {
  const stream = controller._stream;
  const desc = controller._pendingPullIntos[0]!;
  __tsrReadableByteStreamControllerInvalidateBYOBRequest<T>(controller);
  if (stream._state === 'closed') {
    if (bytesWritten) throw __tsrStateError('Controller is closed but view is not zero-length');
    __tsrReadableByteStreamControllerRespondInClosedState<T>(controller, desc);
  } else {
    if (!bytesWritten) throw __tsrStateError('View cannot be zero-length');
    __tsrReadableByteStreamControllerRespondInReadableState<T>(controller, bytesWritten, desc);
  }
  __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableByteStreamControllerRespond<T>(controller: __TsrReadableStreamDefaultController<T>, bytesWritten: number): void {
  const desc = controller._pendingPullIntos[0]!;
  const stream = controller._stream;
  if (stream._state === 'closed') {
    if (bytesWritten !== 0) throw __tsrError_ERR_INVALID_ARG_VALUE_2('bytesWritten', __tsrShownNumber(bytesWritten), 'is invalid');
  } else {
    if (!bytesWritten) throw __tsrError_ERR_INVALID_ARG_VALUE_2('bytesWritten', __tsrShownNumber(bytesWritten), 'is invalid');
    if ((desc.bytesFilled + bytesWritten) > desc.byteLength) {
      throw __tsrError_ERR_INVALID_ARG_VALUE_3('bytesWritten', __tsrShownNumber(bytesWritten));
    }
  }
  desc.buffer = desc.buffer.transfer();
  __tsrReadableByteStreamControllerRespondInternal<T>(controller, bytesWritten);
}

function __tsrReadableByteStreamControllerRespondInClosedState<T>(controller: __TsrReadableStreamDefaultController<T>,
    desc: __TsrPullIntoDescriptor): void {
  if (desc.type === 'none') __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller);
  const stream = controller._stream;
  if (__tsrReadableStreamHasBYOBReader<T>(stream)) {
    const filledPullIntos: __TsrPullIntoDescriptor[] = [];
    for (let i = 0; i < __tsrReadableStreamGetNumReadIntoRequests<T>(stream); ++i) {
      filledPullIntos.push(__tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller));
    }
    __tsrReadableByteStreamControllerCommitPullIntoDescriptors<T>(stream, filledPullIntos);
  }
}

function __tsrReadableByteStreamControllerFillHeadPullIntoDescriptor<T>(controller: __TsrReadableStreamDefaultController<T>,
    size: number, desc: __TsrPullIntoDescriptor): void {
  desc.bytesFilled += size;
}

function __tsrReadableByteStreamControllerEnqueue<T>(controller: __TsrReadableStreamDefaultController<T>, chunk: Uint8Array): void {
  const closeRequested = controller._closeRequested;
  const stream = controller._stream;
  const buffer = chunk.buffer as ArrayBuffer;
  const byteOffset = chunk.byteOffset;
  const byteLength = chunk.byteLength;
  if (closeRequested || stream._state !== 'readable') return;
  const transferredBuffer = buffer.transfer();
  if (controller._pendingPullIntos.length) {
    const firstPendingPullInto = controller._pendingPullIntos[0]!;
    if (firstPendingPullInto.buffer.detached) throw __tsrStateError('Destination ArrayBuffer is detached');
    __tsrReadableByteStreamControllerInvalidateBYOBRequest<T>(controller);
    firstPendingPullInto.buffer = firstPendingPullInto.buffer.transfer();
    if (firstPendingPullInto.type === 'none') {
      __tsrReadableByteStreamControllerEnqueueDetachedPullIntoToQueue<T>(controller, firstPendingPullInto);
    }
  }
  if (__tsrReadableStreamHasDefaultReader<T>(stream)) {
    __tsrReadableByteStreamControllerProcessReadRequestsUsingQueue<T>(controller);
    if (!__tsrReadableStreamGetNumReadRequests<T>(stream)) {
      __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller, transferredBuffer, byteOffset, byteLength);
    } else {
      if (controller._pendingPullIntos.length) __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller);
      const transferredView = new Uint8Array(transferredBuffer, byteOffset, byteLength);
      __tsrReadableStreamFulfillReadRequest<T>(stream, transferredView, false);
    }
  } else if (__tsrReadableStreamHasBYOBReader<T>(stream)) {
    __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller, transferredBuffer, byteOffset, byteLength);
    const filledPullIntos = __tsrReadableByteStreamControllerProcessPullIntoDescriptorsUsingQueue<T>(controller);
    __tsrReadableByteStreamControllerCommitPullIntoDescriptors<T>(stream, filledPullIntos);
  } else {
    __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller, transferredBuffer, byteOffset, byteLength);
  }
  __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
}

function __tsrReadableByteStreamControllerEnqueueClonedChunkToQueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    buffer: ArrayBuffer, byteOffset: number, byteLength: number): void {
  let cloneResult: ArrayBuffer | undefined = undefined;
  try {
    cloneResult = buffer.slice(byteOffset, byteOffset + byteLength);
  } catch (error) {
    __tsrReadableByteStreamControllerError<T>(controller, error);
    throw error;
  }
  __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller, cloneResult!, 0, byteLength);
}

function __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    buffer: ArrayBuffer, byteOffset: number, byteLength: number): void {
  controller._byteQueue.push(new __TsrByteQueueEntry(buffer, byteOffset, byteLength));
  controller._queueTotalSize += byteLength;
}

function __tsrReadableByteStreamControllerEnqueueDetachedPullIntoToQueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    desc: __TsrPullIntoDescriptor): void {
  if (desc.bytesFilled > 0) {
    __tsrReadableByteStreamControllerEnqueueClonedChunkToQueue<T>(controller, desc.buffer, desc.byteOffset, desc.bytesFilled);
  }
  __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller);
}

function __tsrReadableByteStreamControllerFillPullIntoDescriptorFromQueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    desc: __TsrPullIntoDescriptor): boolean {
  const buffer = desc.buffer;
  const byteLength = desc.byteLength;
  const byteOffset = desc.byteOffset;
  const bytesFilled = desc.bytesFilled;
  const minimumFill = desc.minimumFill;
  const elementSize = desc.elementSize;
  const maxBytesToCopy = Math.min(controller._queueTotalSize, byteLength - bytesFilled);
  const maxBytesFilled = bytesFilled + maxBytesToCopy;
  const maxAlignedBytes = maxBytesFilled - (maxBytesFilled % elementSize);
  let totalBytesToCopyRemaining = maxBytesToCopy;
  let ready = false;
  if (maxAlignedBytes >= minimumFill) {
    totalBytesToCopyRemaining = maxAlignedBytes - bytesFilled;
    ready = true;
  }
  while (totalBytesToCopyRemaining !== 0) {
    const headOfQueue = controller._byteQueue[0]!;
    const bytesToCopy = Math.min(totalBytesToCopyRemaining, headOfQueue.byteLength);
    const destStart = byteOffset + desc.bytesFilled;
    // copyArrayBuffer
    new Uint8Array(buffer, destStart, bytesToCopy).set(new Uint8Array(headOfQueue.buffer, headOfQueue.byteOffset, bytesToCopy));
    if (headOfQueue.byteLength === bytesToCopy) {
      const shifted = controller._byteQueue.shift();
      if (shifted === undefined) return ready;
    } else {
      headOfQueue.byteOffset += bytesToCopy;
      headOfQueue.byteLength -= bytesToCopy;
    }
    controller._queueTotalSize -= bytesToCopy;
    __tsrReadableByteStreamControllerFillHeadPullIntoDescriptor<T>(controller, bytesToCopy, desc);
    totalBytesToCopyRemaining -= bytesToCopy;
  }
  return ready;
}

function __tsrReadableByteStreamControllerProcessPullIntoDescriptorsUsingQueue<T>(
    controller: __TsrReadableStreamDefaultController<T>): __TsrPullIntoDescriptor[] {
  const filledPullIntos: __TsrPullIntoDescriptor[] = [];
  while (controller._pendingPullIntos.length) {
    if (!controller._queueTotalSize) break;
    const desc = controller._pendingPullIntos[0]!;
    if (__tsrReadableByteStreamControllerFillPullIntoDescriptorFromQueue<T>(controller, desc)) {
      __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller);
      filledPullIntos.push(desc);
    }
  }
  return filledPullIntos;
}

function __tsrReadableByteStreamControllerRespondInReadableState<T>(controller: __TsrReadableStreamDefaultController<T>,
    bytesWritten: number, desc: __TsrPullIntoDescriptor): void {
  const stream = controller._stream;
  const buffer = desc.buffer;
  const bytesFilled = desc.bytesFilled;
  const byteLength = desc.byteLength;
  const type = desc.type;
  if (bytesFilled + bytesWritten > byteLength) throw __tsrError_ERR_INVALID_STATE_2('The buffer size is invalid');
  __tsrReadableByteStreamControllerFillHeadPullIntoDescriptor<T>(controller, bytesWritten, desc);
  if (type === 'none') {
    __tsrReadableByteStreamControllerEnqueueDetachedPullIntoToQueue<T>(controller, desc);
    const filledPullIntos = __tsrReadableByteStreamControllerProcessPullIntoDescriptorsUsingQueue<T>(controller);
    __tsrReadableByteStreamControllerCommitPullIntoDescriptors<T>(stream, filledPullIntos);
    return;
  }
  if (desc.bytesFilled < desc.minimumFill) return;
  __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller);
  const remainderSize = desc.bytesFilled % desc.elementSize;
  if (remainderSize) {
    const end = desc.byteOffset + desc.bytesFilled;
    const start = end - remainderSize;
    const remainder = buffer.slice(start, end);
    __tsrReadableByteStreamControllerEnqueueChunkToQueue<T>(controller, remainder, 0, remainder.byteLength);
  }
  desc.bytesFilled -= remainderSize;
  const filledPullIntos = __tsrReadableByteStreamControllerProcessPullIntoDescriptorsUsingQueue<T>(controller);
  __tsrReadableByteStreamControllerCommitPullIntoDescriptor<T>(stream, desc);
  __tsrReadableByteStreamControllerCommitPullIntoDescriptors<T>(stream, filledPullIntos);
}

// readableByteStreamControllerRespondWithNewView, with the view's buffer, offset and length
// (and how ERR_INVALID_ARG_VALUE shows it).
function __tsrReadableByteStreamControllerRespondWithNewView<T>(controller: __TsrReadableStreamDefaultController<T>,
    viewBuffer: ArrayBuffer, viewByteOffset: number, viewByteLength: number, shown: () => string): void {
  const stream = controller._stream;
  const desc = controller._pendingPullIntos[0]!;
  const viewBufferByteLength = viewBuffer.byteLength;
  if (stream._state === 'closed') {
    if (viewByteLength !== 0) throw __tsrStateError('View is not zero-length');
  } else {
    if (viewByteLength === 0) throw __tsrStateError('View is zero-length');
  }
  const byteOffset = desc.byteOffset;
  const byteLength = desc.byteLength;
  const bytesFilled = desc.bytesFilled;
  const bufferByteLength = desc.bufferByteLength;
  if (byteOffset + bytesFilled !== viewByteOffset) throw __tsrError_ERR_INVALID_ARG_VALUE_3('view', shown());
  if (bytesFilled + viewByteLength > byteLength) throw __tsrError_ERR_INVALID_ARG_VALUE_3('view', shown());
  if (bufferByteLength !== viewBufferByteLength) throw __tsrError_ERR_INVALID_ARG_VALUE_3('view', shown());
  desc.buffer = viewBuffer.transfer();
  __tsrReadableByteStreamControllerRespondInternal<T>(controller, viewByteLength);
}

function __tsrReadableByteStreamControllerShiftPendingPullInto<T>(controller: __TsrReadableStreamDefaultController<T>): __TsrPullIntoDescriptor {
  return controller._pendingPullIntos.shift()!;
}

function __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  if (!__tsrReadableByteStreamControllerShouldCallPull<T>(controller)) return;
  if (controller._pulling) {
    controller._pullAgain = true;
    return;
  }
  controller._pulling = true;
  const pull = controller._pullAlgorithm;
  const result = pull !== undefined ? pull() : Promise.resolve();
  result.then(() => {
    controller._pulling = false;
    if (controller._pullAgain) {
      controller._pullAgain = false;
      __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
    }
  }, (error: unknown) => __tsrReadableByteStreamControllerError<T>(controller, error));
}

function __tsrReadableByteStreamControllerError<T>(controller: __TsrReadableStreamDefaultController<T>, error: unknown): void {
  const stream = controller._stream;
  if (stream._state !== 'readable') return;
  __tsrReadableByteStreamControllerClearPendingPullIntos<T>(controller);
  controller._byteQueue = [];
  controller._queueTotalSize = 0;
  __tsrReadableByteStreamControllerClearAlgorithms<T>(controller);
  __tsrReadableStreamError<T>(stream, error);
}

function __tsrReadableByteStreamControllerFillReadRequestFromQueue<T>(controller: __TsrReadableStreamDefaultController<T>,
    readRequest: __TsrReadRequest<T>): void {
  const entry = controller._byteQueue.shift();
  if (entry === undefined) throw new TypeError("Cannot destructure property 'buffer' of 'ArrayPrototypeShift(...)' as it is undefined.");
  controller._queueTotalSize -= entry.byteLength;
  __tsrReadableByteStreamControllerHandleQueueDrain<T>(controller);
  const view = new Uint8Array(entry.buffer, entry.byteOffset, entry.byteLength);
  readRequest.chunk(controller._fromBytes!(view));
}

function __tsrReadableByteStreamControllerProcessReadRequestsUsingQueue<T>(controller: __TsrReadableStreamDefaultController<T>): void {
  // (Node.js reads the queue's size once, before the loop.)
  const queueTotalSize = controller._queueTotalSize;
  const reader = controller._stream._reader!;
  while (reader._readRequests.length > 0) {
    if (queueTotalSize === 0) return;
    const request = reader._readRequests.shift()!;
    __tsrReadableByteStreamControllerFillReadRequestFromQueue<T>(controller, request);
  }
}

function __tsrReadableByteStreamControllerPullSteps<T>(controller: __TsrReadableStreamDefaultController<T>,
    readRequest: __TsrReadRequest<T>): void {
  const stream = controller._stream;
  if (controller._queueTotalSize) {
    __tsrReadableByteStreamControllerFillReadRequestFromQueue<T>(controller, readRequest);
    return;
  }
  const autoAllocateChunkSize = controller._autoAllocateChunkSize;
  if (autoAllocateChunkSize !== undefined) {
    const buffer = new ArrayBuffer(autoAllocateChunkSize);
    controller._pendingPullIntos.push(new __TsrPullIntoDescriptor(buffer, autoAllocateChunkSize, 0, autoAllocateChunkSize, 1, 1, 'default'));
  }
  stream._reader!._readRequests.push(readRequest);
  __tsrReadableByteStreamControllerCallPullIfNeeded<T>(controller);
}

// createReadableByteStream: a byte stream of algorithms (a tee's branches).
function __tsrCreateReadableByteStream<T>(pull: () => Promise<void>, cancel: (reason: unknown) => Promise<void>,
    fromBytes: (view: Uint8Array<ArrayBuffer>) => T, toBytes: (chunk: T) => Uint8Array): __TsrReadableStream<T> {
  return new __TsrReadableStream<T>({ bytes: true, fromBytes: fromBytes, toBytes: toBytes,
    startSync: (controller: __TsrReadableStreamDefaultController<T>) => {
      controller._pullAlgorithm = pull;
      controller._cancelAlgorithm = cancel;
    } });
}

function __tsrReadableByteStreamTee<T>(stream: __TsrReadableStream<T>): [__TsrReadableStream<T>, __TsrReadableStream<T>] {
  const tee = new __TsrByteTee<T>(stream, new __TsrReadableStreamDefaultReader<T>(stream));
  const controller = stream._controller;
  const fromBytes = controller._fromBytes!;
  const toBytes = controller._toBytes!;
  const branch1 = __tsrCreateReadableByteStream<T>(() => tee.pull1(), (reason: unknown) => tee.cancel1(reason), fromBytes, toBytes);
  const branch2 = __tsrCreateReadableByteStream<T>(() => tee.pull2(), (reason: unknown) => tee.cancel2(reason), fromBytes, toBytes);
  tee.branch1 = branch1;
  tee.branch2 = branch2;
  tee.forwardReaderError(tee.reader);
  return [branch1, branch2];
}

// readableByteStreamTee's state and algorithms.
class __TsrByteTee<T> {
  stream: __TsrReadableStream<T>;
  reader: __TsrReadableStreamDefaultReader<T>;
  reading = false;
  readAgainForBranch1 = false;
  readAgainForBranch2 = false;
  canceled1 = false;
  canceled2 = false;
  reason1: unknown = undefined;
  reason2: unknown = undefined;
  branch1: __TsrReadableStream<T> | undefined = undefined;
  branch2: __TsrReadableStream<T> | undefined = undefined;
  cancelDeferred = new __TsrVoidDeferred();

  constructor(stream: __TsrReadableStream<T>, reader: __TsrReadableStreamDefaultReader<T>) {
    this.stream = stream;
    this.reader = reader;
  }

  forwardReaderError(thisReader: __TsrReadableStreamDefaultReader<T>): void {
    const tee: __TsrByteTee<T> = this;
    thisReader._close.promise.then(undefined, (error: unknown) => {
      if (thisReader !== tee.reader) return;
      __tsrReadableByteStreamControllerError<T>(tee.branch1!._controller, error);
      __tsrReadableByteStreamControllerError<T>(tee.branch2!._controller, error);
      if (!tee.canceled1 || !tee.canceled2) tee.cancelDeferred.resolve();
    });
  }

  // A chunk failed to clone: both branches error and the stream is cancelled.
  cloneFailed(error: unknown): void {
    __tsrReadableByteStreamControllerError<T>(this.branch1!._controller, error);
    __tsrReadableByteStreamControllerError<T>(this.branch2!._controller, error);
    this.cancelDeferred.resolveWith(__tsrReadableStreamCancel<T>(this.stream, error));
  }

  pullWithDefaultReader(): void {
    if (this.reader._byob) {
      __tsrReadableStreamBYOBReaderRelease<T>(this.reader);
      this.reader = new __TsrReadableStreamDefaultReader<T>(this.stream);
      this.forwardReaderError(this.reader);
    }
    const tee: __TsrByteTee<T> = this;
    __tsrReadableStreamDefaultReaderRead<T>(this.reader, new __TsrReadRequest<T>(
      (chunk: T) => queueMicrotask(() => tee.defaultChunk(chunk)),
      () => tee.defaultClose(),
      () => {
        tee.reading = false;
      }));
  }

  defaultChunk(chunk: T): void {
    this.readAgainForBranch1 = false;
    this.readAgainForBranch2 = false;
    const controller = this.stream._controller;
    const toBytes = controller._toBytes!;
    const chunk1 = chunk;
    let chunk2 = chunk;
    if (!this.canceled1 && !this.canceled2) {
      // cloneAsUint8Array
      let cloned: Uint8Array<ArrayBuffer> | undefined = undefined;
      try {
        const view = toBytes(chunk);
        cloned = new Uint8Array((view.buffer as ArrayBuffer).slice(view.byteOffset, view.byteOffset + view.byteLength));
      } catch (error) {
        this.cloneFailed(error);
        return;
      }
      chunk2 = controller._fromBytes!(cloned!);
    }
    if (!this.canceled1) __tsrReadableByteStreamControllerEnqueue<T>(this.branch1!._controller, toBytes(chunk1));
    if (!this.canceled2) __tsrReadableByteStreamControllerEnqueue<T>(this.branch2!._controller, toBytes(chunk2));
    this.reading = false;
    if (this.readAgainForBranch1) this.pull1();
    else if (this.readAgainForBranch2) this.pull2();
  }

  defaultClose(): void {
    this.reading = false;
    const controller1 = this.branch1!._controller;
    const controller2 = this.branch2!._controller;
    if (!this.canceled1) __tsrReadableByteStreamControllerClose<T>(controller1);
    if (!this.canceled2) __tsrReadableByteStreamControllerClose<T>(controller2);
    if (controller1._pendingPullIntos.length > 0) __tsrReadableByteStreamControllerRespond<T>(controller1, 0);
    if (controller2._pendingPullIntos.length > 0) __tsrReadableByteStreamControllerRespond<T>(controller2, 0);
    if (!this.canceled1 || !this.canceled2) this.cancelDeferred.resolve();
  }

  pullWithBYOBReader(view: Uint8Array<ArrayBuffer>, forBranch2: boolean): void {
    if (!this.reader._byob) {
      __tsrReadableStreamDefaultReaderRelease<T>(this.reader);
      this.reader = __tsrNewBYOBReader<T>(this.stream);
      this.forwardReaderError(this.reader);
    }
    const tee: __TsrByteTee<T> = this;
    __tsrReadableStreamBYOBReaderRead<T>(this.reader, view.buffer, view.byteOffset, view.byteLength, 1, 1, new __TsrReadIntoRequest(
      (chunk: __TsrFilledView) => queueMicrotask(() => tee.byobChunk(chunk, forBranch2)),
      (chunk: __TsrFilledView | undefined) => tee.byobClose(chunk, forBranch2),
      () => {
        tee.reading = false;
      }));
  }

  byobChunk(chunk: __TsrFilledView, forBranch2: boolean): void {
    this.readAgainForBranch1 = false;
    this.readAgainForBranch2 = false;
    const byobController = (forBranch2 ? this.branch2! : this.branch1!)._controller;
    const otherController = (forBranch2 ? this.branch1! : this.branch2!)._controller;
    const byobCanceled = forBranch2 ? this.canceled2 : this.canceled1;
    const otherCanceled = forBranch2 ? this.canceled1 : this.canceled2;
    const shown = (): string => __tsrShownView(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
    if (!otherCanceled) {
      // cloneAsUint8Array
      let clonedChunk: Uint8Array<ArrayBuffer> | undefined = undefined;
      try {
        clonedChunk = new Uint8Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.length));
      } catch (error) {
        this.cloneFailed(error);
        return;
      }
      if (!byobCanceled) {
        __tsrReadableByteStreamControllerRespondWithNewView<T>(byobController, chunk.buffer, chunk.byteOffset, chunk.length, shown);
      }
      __tsrReadableByteStreamControllerEnqueue<T>(otherController, clonedChunk!);
    } else if (!byobCanceled) {
      __tsrReadableByteStreamControllerRespondWithNewView<T>(byobController, chunk.buffer, chunk.byteOffset, chunk.length, shown);
    }
    this.reading = false;
    if (this.readAgainForBranch1) this.pull1();
    else if (this.readAgainForBranch2) this.pull2();
  }

  byobClose(chunk: __TsrFilledView | undefined, forBranch2: boolean): void {
    this.reading = false;
    const byobController = (forBranch2 ? this.branch2! : this.branch1!)._controller;
    const otherController = (forBranch2 ? this.branch1! : this.branch2!)._controller;
    const byobCanceled = forBranch2 ? this.canceled2 : this.canceled1;
    const otherCanceled = forBranch2 ? this.canceled1 : this.canceled2;
    if (!byobCanceled) __tsrReadableByteStreamControllerClose<T>(byobController);
    if (!otherCanceled) __tsrReadableByteStreamControllerClose<T>(otherController);
    if (chunk !== undefined) {
      if (!byobCanceled) {
        __tsrReadableByteStreamControllerRespondWithNewView<T>(byobController, chunk.buffer, chunk.byteOffset, chunk.length,
          (): string => __tsrShownView(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length)));
      }
      if (!otherCanceled && otherController._pendingPullIntos.length > 0) __tsrReadableByteStreamControllerRespond<T>(otherController, 0);
    }
    if (!byobCanceled || !otherCanceled) this.cancelDeferred.resolve();
  }

  pull1(): Promise<void> {
    if (this.reading) {
      this.readAgainForBranch1 = true;
      return Promise.resolve();
    }
    this.reading = true;
    const byobRequest = __tsrReadableByteStreamControllerGetBYOBRequest<T>(this.branch1!._controller);
    if (byobRequest === null) this.pullWithDefaultReader();
    else this.pullWithBYOBReader(byobRequest._view!, false);
    return Promise.resolve();
  }

  pull2(): Promise<void> {
    if (this.reading) {
      this.readAgainForBranch2 = true;
      return Promise.resolve();
    }
    this.reading = true;
    const byobRequest = __tsrReadableByteStreamControllerGetBYOBRequest<T>(this.branch2!._controller);
    if (byobRequest === null) this.pullWithDefaultReader();
    else this.pullWithBYOBReader(byobRequest._view!, true);
    return Promise.resolve();
  }

  cancel1(reason: unknown): Promise<void> {
    this.canceled1 = true;
    this.reason1 = reason;
    if (this.canceled2) this.cancelDeferred.resolveWith(__tsrReadableStreamCancel<T>(this.stream, [this.reason1, this.reason2]));
    return this.cancelDeferred.promise;
  }

  cancel2(reason: unknown): Promise<void> {
    this.canceled2 = true;
    this.reason2 = reason;
    if (this.canceled1) this.cancelDeferred.resolveWith(__tsrReadableStreamCancel<T>(this.stream, [this.reason1, this.reason2]));
    return this.cancelDeferred.promise;
  }
}
// @byob-end

// ---- WritableStream

interface __TsrUnderlyingSink<W> {
  startSync?: (controller: __TsrWritableStreamDefaultController<W>) => void;
  startAsync?: (controller: __TsrWritableStreamDefaultController<W>) => Promise<void>;
  writeSync?: (chunk: W, controller: __TsrWritableStreamDefaultController<W>) => void;
  writeAsync?: (chunk: W, controller: __TsrWritableStreamDefaultController<W>) => Promise<void>;
  // A write that returns a promise only sometimes (Node.js's own sinks).
  writeMaybe?: (chunk: W) => Promise<void> | undefined;
  closeSync?: () => void;
  closeAsync?: () => Promise<void>;
  abortSync?: (reason: unknown) => void;
  abortAsync?: (reason: unknown) => Promise<void>;
}

// A queued write (its processing, with the chunk) or the close sentinel.
class __TsrWriteEntry {
  size: number;
  close: boolean;
  process: () => void;
  constructor(size: number, close: boolean, process: () => void) {
    this.size = size;
    this.close = close;
    this.process = process;
  }
}

class __TsrPendingAbort {
  abort: __TsrVoidDeferred;
  reason: unknown;
  wasAlreadyErroring: boolean;
  constructor(abort: __TsrVoidDeferred, reason: unknown, wasAlreadyErroring: boolean) {
    this.abort = abort;
    this.reason = reason;
    this.wasAlreadyErroring = wasAlreadyErroring;
  }
}

class __TsrWritableStream<W> {
  _state: 'writable' | 'erroring' | 'errored' | 'closed' = 'writable';
  _storedError: unknown = undefined;
  _writer: __TsrWritableStreamDefaultWriter<W> | undefined = undefined;
  _backpressure = false;
  _closeRequest: __TsrVoidDeferred | undefined = undefined;
  _inFlightWriteRequest: __TsrVoidDeferred | undefined = undefined;
  _inFlightCloseRequest: __TsrVoidDeferred | undefined = undefined;
  _pendingAbortRequest: __TsrPendingAbort | undefined = undefined;
  _writeRequests: __TsrVoidDeferred[] = [];
  _controllerSlot: __TsrWritableStreamDefaultController<W> | undefined = undefined;

  constructor(sink: __TsrUnderlyingSink<W> = {}, strategy: __TsrQueuingStrategy<W> = {}) {
    const size = strategy.size;
    const highWaterMark = __tsrHighWaterMark(strategy.highWaterMark, 1);
    const controller = this._controller;
    controller._highWaterMark = highWaterMark;
    controller._sizeAlgorithm = size;
    const writeSync = sink.writeSync;
    const writeAsync = sink.writeAsync;
    const writeMaybe = sink.writeMaybe;
    const closeSync = sink.closeSync;
    const closeAsync = sink.closeAsync;
    const abortSync = sink.abortSync;
    const abortAsync = sink.abortAsync;
    if (writeAsync !== undefined) controller._writeAlgorithm = (chunk: W): Promise<void> => __tsrPromiseCall(() => writeAsync(chunk, controller));
    else if (writeSync !== undefined) controller._writeAlgorithm = (chunk: W): Promise<void> => __tsrVoidCall(() => writeSync(chunk, controller));
    else if (writeMaybe !== undefined) controller._writeAlgorithm = (chunk: W): Promise<void> => __tsrMaybeCall(() => writeMaybe(chunk));
    if (closeAsync !== undefined) controller._closeAlgorithm = (): Promise<void> => __tsrPromiseCall(() => closeAsync());
    else if (closeSync !== undefined) controller._closeAlgorithm = (): Promise<void> => __tsrVoidCall(() => closeSync());
    if (abortAsync !== undefined) controller._abortAlgorithm = (reason: unknown): Promise<void> => __tsrPromiseCall(() => abortAsync(reason));
    else if (abortSync !== undefined) controller._abortAlgorithm = (reason: unknown): Promise<void> => __tsrVoidCall(() => abortSync(reason));
    __tsrWritableStreamUpdateBackpressure<W>(this, __tsrWritableStreamDefaultControllerGetBackpressure<W>(controller));
    const startAsync = sink.startAsync;
    const startSync = sink.startSync;
    let started: Promise<void>;
    if (startAsync !== undefined) {
      const result = startAsync(controller);
      started = new Promise<void>(resolve => resolve(result));
    } else {
      if (startSync !== undefined) startSync(controller);
      started = new Promise<void>(resolve => resolve());
    }
    controller._start(started);
  }

  get _controller(): __TsrWritableStreamDefaultController<W> {
    let controller = this._controllerSlot;
    if (controller === undefined) {
      controller = new __TsrWritableStreamDefaultController<W>(this);
      this._controllerSlot = controller;
    }
    return controller;
  }

  get locked(): boolean {
    return this._writer !== undefined;
  }

  abort(reason: unknown = undefined): Promise<void> {
    if (this._writer !== undefined) return Promise.reject(__tsrStateError('WritableStream is locked'));
    return __tsrWritableStreamAbort<W>(this, reason);
  }

  close(): Promise<void> {
    if (this._writer !== undefined) return Promise.reject(__tsrStateError('WritableStream is locked'));
    if (__tsrWritableStreamCloseQueuedOrInFlight<W>(this)) {
      return Promise.reject(__tsrStateError('Failure closing WritableStream'));
    }
    return __tsrWritableStreamClose<W>(this);
  }

  getWriter(): __TsrWritableStreamDefaultWriter<W> {
    return new __TsrWritableStreamDefaultWriter<W>(this);
  }
}

// createWritableStream: a stream of algorithms (transform streams).
function __tsrCreateWritableStream<W>(start: () => Promise<void>, write: (chunk: W) => Promise<void>,
    close: () => Promise<void>, abort: (reason: unknown) => Promise<void>, highWaterMark: number,
    size: ((chunk: W) => number) | undefined): __TsrWritableStream<W> {
  return new __TsrWritableStream<W>({ startSync: (controller: __TsrWritableStreamDefaultController<W>) => {
    controller._writeAlgorithm = write;
    controller._closeAlgorithm = close;
    controller._abortAlgorithm = abort;
    controller._startResult = start();
  } }, size === undefined ? { highWaterMark } : { highWaterMark, size });
}

class __TsrWritableStreamDefaultWriter<W> {
  _stream: __TsrWritableStream<W> | undefined = undefined;
  _close: __TsrVoidDeferred = new __TsrVoidDeferred(true);
  _ready: __TsrVoidDeferred = new __TsrVoidDeferred(true);

  constructor(stream: __TsrWritableStream<W>) {
    if (stream._writer !== undefined) throw __tsrStateError('WritableStream is locked');
    this._stream = stream;
    stream._writer = this;
    const state = stream._state;
    if (state === 'writable') {
      if (!__tsrWritableStreamCloseQueuedOrInFlight<W>(stream) && stream._backpressure) this._ready = new __TsrVoidDeferred();
      else this._ready = new __TsrVoidDeferred(true);
      this._close = new __TsrVoidDeferred();
    } else if (state === 'erroring') {
      this._ready = new __TsrVoidDeferred(true, stream._storedError, true);
      __tsrHandled(this._ready.promise);
      this._close = new __TsrVoidDeferred();
    } else if (state === 'closed') {
      this._ready = new __TsrVoidDeferred(true);
      this._close = new __TsrVoidDeferred(true);
    } else {
      this._ready = new __TsrVoidDeferred(true, stream._storedError, true);
      this._close = new __TsrVoidDeferred(true, stream._storedError, true);
      __tsrHandled(this._ready.promise);
      __tsrHandled(this._close.promise);
    }
  }

  get closed(): Promise<void> {
    return this._close.promise;
  }

  get desiredSize(): number | null {
    const stream = this._stream;
    if (stream === undefined) throw __tsrStateError('Writer is not bound to a WritableStream');
    if (stream._state === 'errored' || stream._state === 'erroring') return null;
    if (stream._state === 'closed') return 0;
    return __tsrWritableStreamDefaultControllerGetDesiredSize<W>(stream._controller);
  }

  get ready(): Promise<void> {
    return this._ready.promise;
  }

  abort(reason: unknown = undefined): Promise<void> {
    const stream = this._stream;
    if (stream === undefined) return Promise.reject(__tsrStateError('Writer is not bound to a WritableStream'));
    return __tsrWritableStreamAbort<W>(stream, reason);
  }

  close(): Promise<void> {
    const stream = this._stream;
    if (stream === undefined) return Promise.reject(__tsrStateError('Writer is not bound to a WritableStream'));
    if (__tsrWritableStreamCloseQueuedOrInFlight<W>(stream)) {
      return Promise.reject(__tsrStateError('Failure to close WritableStream'));
    }
    return __tsrWritableStreamClose<W>(stream);
  }

  releaseLock(): void {
    if (this._stream === undefined) return;
    __tsrWritableStreamDefaultWriterRelease<W>(this);
  }

  write(chunk: W): Promise<void> {
    if (this._stream === undefined) return Promise.reject(__tsrStateError('Writer is not bound to a WritableStream'));
    return __tsrWritableStreamDefaultWriterWrite<W>(this, chunk);
  }
}

class __TsrWritableStreamDefaultController<W> {
  _stream: __TsrWritableStream<W>;
  _queue: __TsrWriteEntry[] = [];
  _queueTotalSize = 0;
  _started = false;
  _highWaterMark = 1;
  _sizeAlgorithm: ((chunk: W) => number) | undefined = undefined;
  _writeAlgorithm: ((chunk: W) => Promise<void>) | undefined = undefined;
  _closeAlgorithm: (() => Promise<void>) | undefined = undefined;
  _abortAlgorithm: ((reason: unknown) => Promise<void>) | undefined = undefined;
  _startResult: Promise<void> | undefined = undefined;
  // Node.js's controller has an AbortController the stream's abort aborts; it is made when its
  // signal is first read (aborted then with the first reason, if the stream was aborted).
  _abortController: AbortController | undefined = undefined;
  _aborted = false;
  _abortReason: unknown = undefined;

  constructor(stream: __TsrWritableStream<W>) {
    this._stream = stream;
  }

  get signal(): AbortSignal {
    let controller = this._abortController;
    if (controller === undefined) {
      controller = new AbortController();
      this._abortController = controller;
      if (this._aborted) controller.abort(this._abortReason);
    }
    return controller.signal;
  }

  _abort(reason: unknown): void {
    if (!this._aborted) {
      this._aborted = true;
      this._abortReason = reason;
    }
    const controller = this._abortController;
    if (controller !== undefined) controller.abort(reason);
  }

  _start(started: Promise<void>): void {
    const result = this._startResult;
    const promise = result !== undefined ? new Promise<void>(resolve => resolve(result)) : started;
    const stream = this._stream;
    promise.then(() => {
      this._started = true;
      __tsrWritableStreamDefaultControllerAdvanceQueueIfNeeded<W>(this);
    }, (error: unknown) => {
      this._started = true;
      __tsrWritableStreamDealWithRejection<W>(stream, error);
    });
  }

  error(error: unknown = undefined): void {
    if (this._stream._state !== 'writable') return;
    __tsrWritableStreamDefaultControllerError<W>(this, error);
  }
}

function __tsrWritableStreamAbort<W>(stream: __TsrWritableStream<W>, reason: unknown): Promise<void> {
  const state = stream._state;
  if (state === 'closed' || state === 'errored') return Promise.resolve();
  stream._controller._abort(reason);
  const pending = stream._pendingAbortRequest;
  if (pending !== undefined) return pending.abort.promise;
  let wasAlreadyErroring = false;
  let abortReason = reason;
  if (state === 'erroring') {
    wasAlreadyErroring = true;
    abortReason = undefined;
  }
  const abort = new __TsrVoidDeferred();
  stream._pendingAbortRequest = new __TsrPendingAbort(abort, abortReason, wasAlreadyErroring);
  if (!wasAlreadyErroring) __tsrWritableStreamStartErroring<W>(stream, abortReason);
  return abort.promise;
}

function __tsrWritableStreamClose<W>(stream: __TsrWritableStream<W>): Promise<void> {
  const state = stream._state;
  if (state === 'closed' || state === 'errored') return Promise.reject(__tsrStateError('WritableStream is closed'));
  const request = new __TsrVoidDeferred();
  stream._closeRequest = request;
  const writer = stream._writer;
  if (writer !== undefined && stream._backpressure && state === 'writable') writer._ready.resolve();
  const controller = stream._controller;
  controller._queue.push(new __TsrWriteEntry(0, true, () => {}));
  __tsrWritableStreamDefaultControllerAdvanceQueueIfNeeded<W>(controller);
  return request.promise;
}

function __tsrWritableStreamUpdateBackpressure<W>(stream: __TsrWritableStream<W>, backpressure: boolean): void {
  const writer = stream._writer;
  if (writer !== undefined && stream._backpressure !== backpressure) {
    if (backpressure) writer._ready = new __TsrVoidDeferred();
    else writer._ready.resolve();
  }
  stream._backpressure = backpressure;
}

function __tsrWritableStreamStartErroring<W>(stream: __TsrWritableStream<W>, reason: unknown): void {
  const controller = stream._controller;
  stream._state = 'erroring';
  stream._storedError = reason;
  const writer = stream._writer;
  if (writer !== undefined) __tsrWritableStreamDefaultWriterEnsureReadyPromiseRejected<W>(writer, reason);
  if (!__tsrWritableStreamHasOperationMarkedInFlight<W>(stream) && controller._started) {
    __tsrWritableStreamFinishErroring<W>(stream);
  }
}

function __tsrWritableStreamRejectCloseAndClosedPromiseIfNeeded<W>(stream: __TsrWritableStream<W>): void {
  const closeRequest = stream._closeRequest;
  if (closeRequest !== undefined) {
    closeRequest.reject(stream._storedError);
    stream._closeRequest = undefined;
  }
  const writer = stream._writer;
  if (writer !== undefined) {
    __tsrHandled(writer._close.promise);
    writer._close.reject(stream._storedError);
  }
}

function __tsrWritableStreamHasOperationMarkedInFlight<W>(stream: __TsrWritableStream<W>): boolean {
  return stream._inFlightWriteRequest !== undefined || stream._inFlightCloseRequest !== undefined;
}

function __tsrWritableStreamFinishInFlightWriteWithError<W>(stream: __TsrWritableStream<W>, error: unknown): void {
  const request = stream._inFlightWriteRequest;
  if (request !== undefined) request.reject(error);
  stream._inFlightWriteRequest = undefined;
  __tsrWritableStreamDealWithRejection<W>(stream, error);
}

function __tsrWritableStreamFinishInFlightWrite<W>(stream: __TsrWritableStream<W>): void {
  const request = stream._inFlightWriteRequest;
  if (request !== undefined) request.resolve();
  stream._inFlightWriteRequest = undefined;
}

function __tsrWritableStreamFinishInFlightCloseWithError<W>(stream: __TsrWritableStream<W>, error: unknown): void {
  const request = stream._inFlightCloseRequest;
  if (request !== undefined) request.reject(error);
  stream._inFlightCloseRequest = undefined;
  const pending = stream._pendingAbortRequest;
  if (pending !== undefined) {
    pending.abort.reject(error);
    stream._pendingAbortRequest = undefined;
  }
  __tsrWritableStreamDealWithRejection<W>(stream, error);
}

function __tsrWritableStreamFinishInFlightClose<W>(stream: __TsrWritableStream<W>): void {
  const request = stream._inFlightCloseRequest;
  if (request !== undefined) request.resolve();
  stream._inFlightCloseRequest = undefined;
  if (stream._state === 'erroring') {
    stream._storedError = undefined;
    const pending = stream._pendingAbortRequest;
    if (pending !== undefined) {
      pending.abort.resolve();
      stream._pendingAbortRequest = undefined;
    }
  }
  stream._state = 'closed';
  const writer = stream._writer;
  if (writer !== undefined) writer._close.resolve();
}

function __tsrWritableStreamFinishErroring<W>(stream: __TsrWritableStream<W>): void {
  stream._state = 'errored';
  const controller = stream._controller;
  controller._queue = [];
  controller._queueTotalSize = 0;
  const storedError = stream._storedError;
  const requests = stream._writeRequests.slice();
  stream._writeRequests = [];
  for (const request of requests) request.reject(storedError);
  const abortRequest = stream._pendingAbortRequest;
  if (abortRequest === undefined) {
    __tsrWritableStreamRejectCloseAndClosedPromiseIfNeeded<W>(stream);
    return;
  }
  stream._pendingAbortRequest = undefined;
  if (abortRequest.wasAlreadyErroring) {
    abortRequest.abort.reject(storedError);
    __tsrWritableStreamRejectCloseAndClosedPromiseIfNeeded<W>(stream);
    return;
  }
  const abort = controller._abortAlgorithm;
  const result = abort !== undefined ? abort(abortRequest.reason) : Promise.resolve();
  __tsrWritableStreamDefaultControllerClearAlgorithms<W>(controller);
  result.then(() => {
    abortRequest.abort.resolve();
    __tsrWritableStreamRejectCloseAndClosedPromiseIfNeeded<W>(stream);
  }, (error: unknown) => {
    abortRequest.abort.reject(error);
    __tsrWritableStreamRejectCloseAndClosedPromiseIfNeeded<W>(stream);
  });
}

function __tsrWritableStreamDealWithRejection<W>(stream: __TsrWritableStream<W>, error: unknown): void {
  if (stream._state === 'writable') {
    __tsrWritableStreamStartErroring<W>(stream, error);
    return;
  }
  __tsrWritableStreamFinishErroring<W>(stream);
}

function __tsrWritableStreamCloseQueuedOrInFlight<W>(stream: __TsrWritableStream<W>): boolean {
  return stream._closeRequest !== undefined || stream._inFlightCloseRequest !== undefined;
}

function __tsrWritableStreamDefaultWriterWrite<W>(writer: __TsrWritableStreamDefaultWriter<W>, chunk: W): Promise<void> {
  const stream = writer._stream;
  if (stream === undefined) return Promise.reject(__tsrStateError('Writer is not bound to a WritableStream'));
  const controller = stream._controller;
  const chunkSize = __tsrWritableStreamDefaultControllerGetChunkSize<W>(controller, chunk);
  if (stream !== writer._stream) return Promise.reject(__tsrStateError('Mismatched WritableStreams'));
  const state = stream._state;
  if (state === 'errored') return Promise.reject(stream._storedError);
  if (__tsrWritableStreamCloseQueuedOrInFlight<W>(stream) || state === 'closed') {
    return Promise.reject(__tsrStateError('WritableStream is closed'));
  }
  if (state === 'erroring') return Promise.reject(stream._storedError);
  const request = new __TsrVoidDeferred();
  stream._writeRequests.push(request);
  __tsrWritableStreamDefaultControllerWrite<W>(controller, chunk, chunkSize);
  return request.promise;
}

function __tsrWritableStreamDefaultWriterRelease<W>(writer: __TsrWritableStreamDefaultWriter<W>): void {
  const stream = writer._stream;
  if (stream === undefined) return;
  const released = __tsrStateError('Writer has been released');
  __tsrWritableStreamDefaultWriterEnsureReadyPromiseRejected<W>(writer, released);
  __tsrWritableStreamDefaultWriterEnsureClosedPromiseRejected<W>(writer, released);
  stream._writer = undefined;
  writer._stream = undefined;
}

function __tsrWritableStreamDefaultWriterEnsureReadyPromiseRejected<W>(writer: __TsrWritableStreamDefaultWriter<W>,
    error: unknown): void {
  if (writer._ready.pending) writer._ready.reject(error);
  else writer._ready = new __TsrVoidDeferred(true, error, true);
  __tsrHandled(writer._ready.promise);
}

function __tsrWritableStreamDefaultWriterEnsureClosedPromiseRejected<W>(writer: __TsrWritableStreamDefaultWriter<W>,
    error: unknown): void {
  if (writer._close.pending) writer._close.reject(error);
  else writer._close = new __TsrVoidDeferred(true, error, true);
  __tsrHandled(writer._close.promise);
}

function __tsrWritableStreamDefaultWriterCloseWithErrorPropagation<W>(writer: __TsrWritableStreamDefaultWriter<W>): Promise<void> {
  const stream = writer._stream;
  if (stream === undefined) return Promise.resolve();
  const state = stream._state;
  if (__tsrWritableStreamCloseQueuedOrInFlight<W>(stream) || state === 'closed') return Promise.resolve();
  if (state === 'errored') return Promise.reject(stream._storedError);
  return __tsrWritableStreamClose<W>(stream);
}

function __tsrWritableStreamDefaultControllerWrite<W>(controller: __TsrWritableStreamDefaultController<W>, chunk: W,
    chunkSize: number): void {
  try {
    const size = __tsrChunkSize(chunkSize);
    controller._queue.push(new __TsrWriteEntry(size, false,
      () => __tsrWritableStreamDefaultControllerProcessWrite<W>(controller, chunk)));
    controller._queueTotalSize += size;
  } catch (error) {
    __tsrWritableStreamDefaultControllerErrorIfNeeded<W>(controller, error);
    return;
  }
  const stream = controller._stream;
  if (!__tsrWritableStreamCloseQueuedOrInFlight<W>(stream) && stream._state === 'writable') {
    __tsrWritableStreamUpdateBackpressure<W>(stream, __tsrWritableStreamDefaultControllerGetBackpressure<W>(controller));
  }
  __tsrWritableStreamDefaultControllerAdvanceQueueIfNeeded<W>(controller);
}

function __tsrWritableStreamDefaultControllerProcessWrite<W>(controller: __TsrWritableStreamDefaultController<W>,
    chunk: W): void {
  const stream = controller._stream;
  stream._inFlightWriteRequest = stream._writeRequests.shift();
  const write = controller._writeAlgorithm;
  const result = write !== undefined ? write(chunk) : Promise.resolve();
  result.then(() => {
    __tsrWritableStreamFinishInFlightWrite<W>(stream);
    const state = stream._state;
    const entry = controller._queue.shift();
    if (entry !== undefined) controller._queueTotalSize = Math.max(0, controller._queueTotalSize - entry.size);
    if (!__tsrWritableStreamCloseQueuedOrInFlight<W>(stream) && state === 'writable') {
      __tsrWritableStreamUpdateBackpressure<W>(stream, __tsrWritableStreamDefaultControllerGetBackpressure<W>(controller));
    }
    __tsrWritableStreamDefaultControllerAdvanceQueueIfNeeded<W>(controller);
  }, (error: unknown) => {
    if (stream._state === 'writable') __tsrWritableStreamDefaultControllerClearAlgorithms<W>(controller);
    __tsrWritableStreamFinishInFlightWriteWithError<W>(stream, error);
  });
}

function __tsrWritableStreamDefaultControllerProcessClose<W>(controller: __TsrWritableStreamDefaultController<W>): void {
  const stream = controller._stream;
  stream._inFlightCloseRequest = stream._closeRequest;
  stream._closeRequest = undefined;
  const entry = controller._queue.shift();
  if (entry !== undefined) controller._queueTotalSize = Math.max(0, controller._queueTotalSize - entry.size);
  const close = controller._closeAlgorithm;
  const sinkClosePromise = close !== undefined ? close() : Promise.resolve();
  __tsrWritableStreamDefaultControllerClearAlgorithms<W>(controller);
  sinkClosePromise.then(() => __tsrWritableStreamFinishInFlightClose<W>(stream),
    (error: unknown) => __tsrWritableStreamFinishInFlightCloseWithError<W>(stream, error));
}

function __tsrWritableStreamDefaultControllerGetDesiredSize<W>(controller: __TsrWritableStreamDefaultController<W>): number {
  return controller._highWaterMark - controller._queueTotalSize;
}

function __tsrWritableStreamDefaultControllerGetChunkSize<W>(controller: __TsrWritableStreamDefaultController<W>,
    chunk: W): number {
  const size = controller._sizeAlgorithm;
  if (size === undefined) return 1;
  try {
    return size(chunk);
  } catch (error) {
    __tsrWritableStreamDefaultControllerErrorIfNeeded<W>(controller, error);
    return 1;
  }
}

function __tsrWritableStreamDefaultControllerErrorIfNeeded<W>(controller: __TsrWritableStreamDefaultController<W>,
    error: unknown): void {
  if (controller._stream._state === 'writable') __tsrWritableStreamDefaultControllerError<W>(controller, error);
}

function __tsrWritableStreamDefaultControllerError<W>(controller: __TsrWritableStreamDefaultController<W>,
    error: unknown): void {
  __tsrWritableStreamDefaultControllerClearAlgorithms<W>(controller);
  __tsrWritableStreamStartErroring<W>(controller._stream, error);
}

function __tsrWritableStreamDefaultControllerClearAlgorithms<W>(controller: __TsrWritableStreamDefaultController<W>): void {
  controller._writeAlgorithm = undefined;
  controller._closeAlgorithm = undefined;
  controller._abortAlgorithm = undefined;
  controller._sizeAlgorithm = undefined;
}

function __tsrWritableStreamDefaultControllerGetBackpressure<W>(controller: __TsrWritableStreamDefaultController<W>): boolean {
  return __tsrWritableStreamDefaultControllerGetDesiredSize<W>(controller) <= 0;
}

function __tsrWritableStreamDefaultControllerAdvanceQueueIfNeeded<W>(controller: __TsrWritableStreamDefaultController<W>): void {
  const stream = controller._stream;
  if (!controller._started || stream._inFlightWriteRequest !== undefined) return;
  if (stream._state === 'erroring') {
    __tsrWritableStreamFinishErroring<W>(stream);
    return;
  }
  const entry = controller._queue[0];
  if (entry === undefined) return;
  if (entry.close) __tsrWritableStreamDefaultControllerProcessClose<W>(controller);
  else entry.process();
}

// ---- pipeTo

// The actions a pipe shuts down with.
const __TSR_ABORT_DEST = 0;
const __TSR_CANCEL_SOURCE = 1;
const __TSR_CLOSE_DEST = 2;
// The pipe's signal aborted: abort the destination and cancel the source, as not prevented.
const __TSR_SIGNAL_ACTIONS = 3;

class __TsrPipeState {
  currentWrite: Promise<void> = Promise.resolve();
  shuttingDown = false;
}

class __TsrPipe<T> {
  source: __TsrReadableStream<T>;
  dest: __TsrWritableStream<T>;
  reader: __TsrReadableStreamDefaultReader<T>;
  writer: __TsrWritableStreamDefaultWriter<T>;
  preventClose: boolean;
  preventAbort: boolean;
  preventCancel: boolean;
  state = new __TsrPipeState();
  promise = new __TsrVoidDeferred();
  signal: AbortSignal | undefined = undefined;
  abortListener: () => void = () => {};

  constructor(source: __TsrReadableStream<T>, dest: __TsrWritableStream<T>, reader: __TsrReadableStreamDefaultReader<T>,
      writer: __TsrWritableStreamDefaultWriter<T>, preventClose: boolean, preventAbort: boolean, preventCancel: boolean) {
    this.source = source;
    this.dest = dest;
    this.reader = reader;
    this.writer = writer;
    this.preventClose = preventClose;
    this.preventAbort = preventAbort;
    this.preventCancel = preventCancel;
  }

  finalize(rejected: boolean, error: unknown): void {
    __tsrWritableStreamDefaultWriterRelease<T>(this.writer);
    __tsrReadableStreamReaderGenericRelease<T>(this.reader);
    const signal = this.signal;
    if (signal !== undefined) signal.removeEventListener('abort', this.abortListener);
    if (rejected) this.promise.reject(error);
    else this.promise.resolve();
  }

  action(kind: number, error: unknown): Promise<void> {
    if (kind === __TSR_SIGNAL_ACTIONS) {
      const promises: Promise<void>[] = [];
      if (!this.preventAbort) {
        promises.push(this.dest._state === 'writable' ? __tsrWritableStreamAbort<T>(this.dest, error) : Promise.resolve());
      }
      if (!this.preventCancel) {
        promises.push(this.source._state === 'readable' ? __tsrReadableStreamCancel<T>(this.source, error) : Promise.resolve());
      }
      return __tsrSafePromiseAll(promises);
    }
    if (kind === __TSR_ABORT_DEST) return __tsrWritableStreamAbort<T>(this.dest, error);
    if (kind === __TSR_CANCEL_SOURCE) return __tsrReadableStreamCancel<T>(this.source, error);
    return __tsrWritableStreamDefaultWriterCloseWithErrorPropagation<T>(this.writer);
  }

  complete(kind: number, actionError: unknown, rejected: boolean, originalError: unknown): void {
    this.action(kind, actionError).then(() => this.finalize(rejected, originalError),
      (error: unknown) => this.finalize(true, error));
  }

  shutdownWithAnAction(kind: number, actionError: unknown, rejected: boolean, originalError: unknown): void {
    if (this.state.shuttingDown) return;
    this.state.shuttingDown = true;
    if (this.dest._state === 'writable' && !__tsrWritableStreamCloseQueuedOrInFlight<T>(this.dest)) {
      __tsrPipeWaitForCurrentWrite(this.state).then(() => this.complete(kind, actionError, rejected, originalError),
        (error: unknown) => this.finalize(true, error));
      return;
    }
    this.complete(kind, actionError, rejected, originalError);
  }

  shutdown(rejected: boolean, error: unknown): void {
    if (this.state.shuttingDown) return;
    this.state.shuttingDown = true;
    if (this.dest._state === 'writable' && !__tsrWritableStreamCloseQueuedOrInFlight<T>(this.dest)) {
      __tsrPipeWaitForCurrentWrite(this.state).then(() => this.finalize(rejected, error),
        (failure: unknown) => this.finalize(true, failure));
      return;
    }
    this.finalize(rejected, error);
  }

  sourceErrored(error: unknown): void {
    if (!this.preventAbort) this.shutdownWithAnAction(__TSR_ABORT_DEST, error, true, error);
    else this.shutdown(true, error);
  }

  destErrored(error: unknown): void {
    if (!this.preventCancel) this.shutdownWithAnAction(__TSR_CANCEL_SOURCE, error, true, error);
    else this.shutdown(true, error);
  }

  // abortAlgorithm: the signal's reason (a DOMException or the program's value) is the error.
  aborted(reason: unknown): void {
    this.shutdownWithAnAction(__TSR_SIGNAL_ACTIONS, reason, true, reason);
  }

  sourceClosed(): void {
    if (!this.preventClose) this.shutdownWithAnAction(__TSR_CLOSE_DEST, undefined, false, undefined);
    else this.shutdown(false, undefined);
  }
}

class __TsrPipeCount {
  value = 1;
}

// SafePromiseAll: each promise followed by a promise of Node.js's SafePromise, all of them by
// SafePromise.all (as Promise.all settles), and that by the result.
function __tsrSafePromiseAll(promises: Promise<void>[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const all = new __TsrVoidDeferred();
    const remaining = new __TsrPipeCount();
    for (const promise of promises) {
      const wrapped = new Promise<void>((done, fail) => { promise.then(() => done(), (error: unknown) => fail(error)); });
      remaining.value++;
      wrapped.then(() => {
        remaining.value--;
        if (remaining.value === 0) all.resolve();
      }, (error: unknown) => all.reject(error));
    }
    remaining.value--;
    if (remaining.value === 0) all.resolve();
    all.promise.then(() => resolve(), (error: unknown) => reject(error));
  });
}

function __tsrReadableStreamPipeTo<T>(source: __TsrReadableStream<T>, dest: __TsrWritableStream<T>,
    preventClose: boolean, preventAbort: boolean, preventCancel: boolean,
    signal: AbortSignal | undefined): Promise<void> {
  // The reader and writer throw (and the pipe rejects) only when the stream is locked.
  if (source._reader !== undefined) return Promise.reject(__tsrStateError('ReadableStream is locked'));
  if (dest._writer !== undefined) return Promise.reject(__tsrStateError('WritableStream is locked'));
  const reader = new __TsrReadableStreamDefaultReader<T>(source);
  const writer = new __TsrWritableStreamDefaultWriter<T>(dest);
  source._disturbed = true;
  const pipe = new __TsrPipe<T>(source, dest, reader, writer, preventClose, preventAbort, preventCancel);
  if (signal !== undefined) {
    if (signal.aborted) {
      pipe.aborted(signal.reason);
      return pipe.promise.promise;
    }
    // addAbortListener: a listener run once.
    pipe.signal = signal;
    pipe.abortListener = () => pipe.aborted(signal.reason);
    signal.addEventListener('abort', pipe.abortListener, { once: true });
  }
  __tsrHandled(__tsrPipeRun<T>(pipe.state, reader, writer));
  // watchErrored(source), watchErrored(dest), watchClosed(source)
  if (source._state === 'errored') pipe.sourceErrored(source._storedError);
  else reader._close.promise.then(undefined, (error: unknown) => pipe.sourceErrored(error));
  if (dest._state === 'errored') pipe.destErrored(dest._storedError);
  else writer._close.promise.then(undefined, (error: unknown) => pipe.destErrored(error));
  if (source._state === 'closed') pipe.sourceClosed();
  else reader._close.promise.then(() => pipe.sourceClosed(), () => {});
  if (__tsrWritableStreamCloseQueuedOrInFlight<T>(dest) || dest._state === 'closed') {
    const error = __tsrStateError('Destination WritableStream is closed');
    if (!preventCancel) pipe.shutdownWithAnAction(__TSR_CANCEL_SOURCE, error, true, error);
    else pipe.shutdown(true, error);
  }
  return pipe.promise.promise;
}

async function __tsrPipeWaitForCurrentWrite(state: __TsrPipeState): Promise<void> {
  const write = state.currentWrite;
  await write;
  if (write !== state.currentWrite) await __tsrPipeWaitForCurrentWrite(state);
}

async function __tsrPipeStep<T>(state: __TsrPipeState, reader: __TsrReadableStreamDefaultReader<T>,
    writer: __TsrWritableStreamDefaultWriter<T>): Promise<boolean> {
  if (state.shuttingDown) return true;
  await writer._ready.promise;
  const done = new __TsrDeferred<boolean>();
  __tsrReadableStreamDefaultReaderRead<T>(reader, new __TsrReadRequest<T>(
    (chunk: T) => {
      state.currentWrite = __tsrWritableStreamDefaultWriterWrite<T>(writer, chunk);
      __tsrHandled(state.currentWrite);
      done.resolve(false);
    },
    () => done.resolve(true),
    (error: unknown) => done.reject(error)));
  return done.promise;
}

async function __tsrPipeRun<T>(state: __TsrPipeState, reader: __TsrReadableStreamDefaultReader<T>,
    writer: __TsrWritableStreamDefaultWriter<T>): Promise<void> {
  while (!await __tsrPipeStep<T>(state, reader, writer));
}

// ---- TransformStream

interface __TsrTransformer<I, O> {
  startSync?: (controller: __TsrTransformStreamDefaultController<O>) => void;
  startAsync?: (controller: __TsrTransformStreamDefaultController<O>) => Promise<void>;
  transformSync?: (chunk: I, controller: __TsrTransformStreamDefaultController<O>) => void;
  transformAsync?: (chunk: I, controller: __TsrTransformStreamDefaultController<O>) => Promise<void>;
  flushSync?: (controller: __TsrTransformStreamDefaultController<O>) => void;
  flushAsync?: (controller: __TsrTransformStreamDefaultController<O>) => Promise<void>;
  cancelSync?: (reason: unknown) => void;
  cancelAsync?: (reason: unknown) => Promise<void>;
}

// A transform stream's state; the stream's sides reach it through their algorithms.
class __TsrTransformState<I, O> {
  readable: __TsrReadableStream<O> | undefined = undefined;
  writable: __TsrWritableStream<I> | undefined = undefined;
  backpressure = false;
  backpressureChange: __TsrVoidDeferred | undefined = undefined;
  transformAlgorithm: ((chunk: I) => Promise<void>) | undefined = undefined;
  flushAlgorithm: (() => Promise<void>) | undefined = undefined;
  cancelAlgorithm: ((reason: unknown) => Promise<void>) | undefined = undefined;
  finishPromise: Promise<void> | undefined = undefined;
}

class __TsrTransformStream<I, O> {
  _state: __TsrTransformState<I, O>;
  _controller: __TsrTransformStreamDefaultController<O>;

  constructor(transformer: __TsrTransformer<I, O> = {}, writableStrategy: __TsrQueuingStrategy<I> = {},
      readableStrategy: __TsrQueuingStrategy<O> = {}) {
    const readableHighWaterMark = __tsrHighWaterMark(readableStrategy.highWaterMark, 0);
    const readableSize = readableStrategy.size;
    const writableHighWaterMark = __tsrHighWaterMark(writableStrategy.highWaterMark, 1);
    const writableSize = writableStrategy.size;
    const startPromise = new __TsrVoidDeferred();
    const state = new __TsrTransformState<I, O>();
    state.writable = __tsrCreateWritableStream<I>((): Promise<void> => startPromise.promise,
      (chunk: I) => __tsrTransformStreamDefaultSinkWriteAlgorithm<I, O>(state, chunk),
      () => __tsrTransformStreamDefaultSinkCloseAlgorithm<I, O>(state),
      (reason: unknown) => __tsrTransformStreamDefaultSinkAbortAlgorithm<I, O>(state, reason),
      writableHighWaterMark, writableSize);
    const readable = __tsrCreateReadableStream<O>((): Promise<void> => startPromise.promise,
      () => __tsrTransformStreamDefaultSourcePullAlgorithm<I, O>(state),
      (reason: unknown) => __tsrTransformStreamDefaultSourceCancelAlgorithm<I, O>(state, reason),
      readableHighWaterMark, readableSize);
    state.readable = readable;
    __tsrTransformStreamSetBackpressure<I, O>(state, true);
    const controller = new __TsrTransformStreamDefaultController<O>(readable,
      (error: unknown) => __tsrTransformStreamError<I, O>(state, error),
      () => __tsrTransformStreamDefaultControllerTerminate<I, O>(state),
      (chunk: O) => __tsrTransformStreamDefaultControllerEnqueue<I, O>(state, chunk));
    this._state = state;
    this._controller = controller;
    const transformSync = transformer.transformSync;
    const transformAsync = transformer.transformAsync;
    const flushSync = transformer.flushSync;
    const flushAsync = transformer.flushAsync;
    const cancelSync = transformer.cancelSync;
    const cancelAsync = transformer.cancelAsync;
    if (transformAsync !== undefined) state.transformAlgorithm = (chunk: I): Promise<void> => __tsrPromiseCall(() => transformAsync(chunk, controller));
    else if (transformSync !== undefined) state.transformAlgorithm = (chunk: I): Promise<void> => __tsrVoidCall(() => transformSync(chunk, controller));
    if (flushAsync !== undefined) state.flushAlgorithm = (): Promise<void> => __tsrPromiseCall(() => flushAsync(controller));
    else if (flushSync !== undefined) state.flushAlgorithm = (): Promise<void> => __tsrVoidCall(() => flushSync(controller));
    else state.flushAlgorithm = (): Promise<void> => __tsrVoidCall(() => {});
    if (cancelAsync !== undefined) state.cancelAlgorithm = (reason: unknown): Promise<void> => __tsrPromiseCall(() => cancelAsync(reason));
    else if (cancelSync !== undefined) state.cancelAlgorithm = (reason: unknown): Promise<void> => __tsrVoidCall(() => cancelSync(reason));
    else state.cancelAlgorithm = (): Promise<void> => __tsrVoidCall(() => {});
    const startAsync = transformer.startAsync;
    const startSync = transformer.startSync;
    if (startAsync !== undefined) {
      startPromise.resolveWith(startAsync(controller));
    } else {
      if (startSync !== undefined) startSync(controller);
      startPromise.resolve();
    }
  }

  get readable(): __TsrReadableStream<O> {
    return this._state.readable!;
  }

  get writable(): __TsrWritableStream<I> {
    return this._state.writable!;
  }
}

class __TsrTransformStreamDefaultController<O> {
  _readable: __TsrReadableStream<O>;
  _error: (error: unknown) => void;
  _terminate: () => void;
  _enqueue: (chunk: O) => void;
  constructor(readable: __TsrReadableStream<O>, error: (error: unknown) => void, terminate: () => void,
      enqueue: (chunk: O) => void) {
    this._readable = readable;
    this._error = error;
    this._terminate = terminate;
    this._enqueue = enqueue;
  }

  get desiredSize(): number | null {
    return __tsrReadableStreamDefaultControllerGetDesiredSize<O>(this._readable._controller);
  }

  enqueue(chunk: O): void {
    this._enqueue(chunk);
  }

  error(reason: unknown = undefined): void {
    this._error(reason);
  }

  terminate(): void {
    this._terminate();
  }
}

function __tsrTransformStreamError<I, O>(stream: __TsrTransformState<I, O>, error: unknown): void {
  __tsrReadableStreamDefaultControllerError<O>(stream.readable!._controller, error);
  __tsrTransformStreamErrorWritableAndUnblockWrite<I, O>(stream, error);
}

function __tsrTransformStreamErrorWritableAndUnblockWrite<I, O>(stream: __TsrTransformState<I, O>, error: unknown): void {
  __tsrTransformStreamDefaultControllerClearAlgorithms<I, O>(stream);
  __tsrWritableStreamDefaultControllerErrorIfNeeded<I>(stream.writable!._controller, error);
  __tsrTransformStreamUnblockWrite<I, O>(stream);
}

function __tsrTransformStreamUnblockWrite<I, O>(stream: __TsrTransformState<I, O>): void {
  if (stream.backpressure) __tsrTransformStreamSetBackpressure<I, O>(stream, false);
}

function __tsrTransformStreamSetBackpressure<I, O>(stream: __TsrTransformState<I, O>, backpressure: boolean): void {
  const change = stream.backpressureChange;
  if (change !== undefined) change.resolve();
  stream.backpressureChange = new __TsrVoidDeferred();
  stream.backpressure = backpressure;
}

function __tsrTransformStreamDefaultControllerClearAlgorithms<I, O>(stream: __TsrTransformState<I, O>): void {
  stream.transformAlgorithm = undefined;
  stream.flushAlgorithm = undefined;
  stream.cancelAlgorithm = undefined;
}

function __tsrTransformStreamDefaultControllerEnqueue<I, O>(stream: __TsrTransformState<I, O>, chunk: O): void {
  const readable = stream.readable!;
  const readableController = readable._controller;
  if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<O>(readableController)) {
    throw __tsrStateError('Unable to enqueue');
  }
  try {
    __tsrReadableStreamDefaultControllerEnqueue<O>(readableController, chunk);
  } catch (error) {
    __tsrTransformStreamErrorWritableAndUnblockWrite<I, O>(stream, error);
    throw readable._storedError;
  }
  const backpressure = __tsrReadableStreamDefaultControllerHasBackpressure<O>(readableController);
  if (backpressure !== stream.backpressure) __tsrTransformStreamSetBackpressure<I, O>(stream, true);
}

function __tsrTransformStreamDefaultControllerError<I, O>(stream: __TsrTransformState<I, O>, error: unknown): void {
  __tsrTransformStreamError<I, O>(stream, error);
}

async function __tsrTransformStreamDefaultControllerPerformTransform<I, O>(stream: __TsrTransformState<I, O>,
    chunk: I): Promise<void> {
  try {
    const transform = stream.transformAlgorithm;
    if (transform !== undefined) return await transform(chunk);
  } catch (error) {
    __tsrTransformStreamError<I, O>(stream, error);
    throw error;
  }
}

function __tsrTransformStreamDefaultControllerTerminate<I, O>(stream: __TsrTransformState<I, O>): void {
  __tsrReadableStreamDefaultControllerClose<O>(stream.readable!._controller);
  __tsrTransformStreamErrorWritableAndUnblockWrite<I, O>(stream, __tsrStateError('TransformStream has been terminated'));
}

function __tsrTransformStreamDefaultSinkWriteAlgorithm<I, O>(stream: __TsrTransformState<I, O>, chunk: I): Promise<void> {
  const change = stream.backpressureChange;
  if (stream.backpressure && change !== undefined) {
    return change.promise.then(() => {
      const writable = stream.writable!;
      if (writable._state === 'erroring') throw writable._storedError;
      return __tsrTransformStreamDefaultControllerPerformTransform<I, O>(stream, chunk);
    });
  }
  return __tsrTransformStreamDefaultControllerPerformTransform<I, O>(stream, chunk);
}

async function __tsrTransformStreamDefaultSinkAbortAlgorithm<I, O>(stream: __TsrTransformState<I, O>,
    reason: unknown): Promise<void> {
  const finish = stream.finishPromise;
  if (finish !== undefined) return finish;
  const readable = stream.readable!;
  const deferred = new __TsrVoidDeferred();
  stream.finishPromise = deferred.promise;
  const cancel = stream.cancelAlgorithm;
  const cancelPromise = cancel !== undefined ? cancel(reason) : Promise.resolve();
  __tsrTransformStreamDefaultControllerClearAlgorithms<I, O>(stream);
  cancelPromise.then(() => {
    if (readable._state === 'errored') deferred.reject(readable._storedError);
    else {
      __tsrReadableStreamDefaultControllerError<O>(readable._controller, reason);
      deferred.resolve();
    }
  }, (error: unknown) => {
    __tsrReadableStreamDefaultControllerError<O>(readable._controller, error);
    deferred.reject(error);
  });
  return deferred.promise;
}

function __tsrTransformStreamDefaultSinkCloseAlgorithm<I, O>(stream: __TsrTransformState<I, O>): Promise<void> {
  const finish = stream.finishPromise;
  if (finish !== undefined) return finish;
  const readable = stream.readable!;
  const deferred = new __TsrVoidDeferred();
  stream.finishPromise = deferred.promise;
  const flush = stream.flushAlgorithm;
  const flushPromise = flush !== undefined ? flush() : Promise.resolve();
  __tsrTransformStreamDefaultControllerClearAlgorithms<I, O>(stream);
  flushPromise.then(() => {
    if (readable._state === 'errored') deferred.reject(readable._storedError);
    else {
      __tsrReadableStreamDefaultControllerClose<O>(readable._controller);
      deferred.resolve();
    }
  }, (error: unknown) => {
    __tsrReadableStreamDefaultControllerError<O>(readable._controller, error);
    deferred.reject(error);
  });
  return deferred.promise;
}

function __tsrTransformStreamDefaultSourcePullAlgorithm<I, O>(stream: __TsrTransformState<I, O>): Promise<void> {
  __tsrTransformStreamSetBackpressure<I, O>(stream, false);
  const change = stream.backpressureChange;
  return change !== undefined ? change.promise : Promise.resolve();
}

function __tsrTransformStreamDefaultSourceCancelAlgorithm<I, O>(stream: __TsrTransformState<I, O>,
    reason: unknown): Promise<void> {
  const finish = stream.finishPromise;
  if (finish !== undefined) return finish;
  const writable = stream.writable!;
  const deferred = new __TsrVoidDeferred();
  stream.finishPromise = deferred.promise;
  const cancel = stream.cancelAlgorithm;
  const cancelPromise = cancel !== undefined ? cancel(reason) : Promise.resolve();
  __tsrTransformStreamDefaultControllerClearAlgorithms<I, O>(stream);
  cancelPromise.then(() => {
    if (writable._state === 'errored') deferred.reject(writable._storedError);
    else {
      __tsrWritableStreamDefaultControllerErrorIfNeeded<I>(writable._controller, reason);
      __tsrTransformStreamUnblockWrite<I, O>(stream);
      deferred.resolve();
    }
  }, (error: unknown) => {
    __tsrWritableStreamDefaultControllerErrorIfNeeded<I>(writable._controller, error);
    __tsrTransformStreamUnblockWrite<I, O>(stream);
    deferred.reject(error);
  });
  return deferred.promise;
}

// @compression: this part (to @fetch-bodies) is added only to a program that names
// CompressionStream or DecompressionStream.
// `CompressionStream` and `DecompressionStream` (lib/internal/webstreams/compression.js): a
// zlib stream of node:zlib (`createDeflate()`, `createGunzip({ rejectGarbageAfterEnd: true })`,
// ...; the zlib stream runtime, src/node-streams-runtime.ts, which src/streams.mjs adds beside
// this one) behind a writable and a readable side made by Node.js's adapters
// (`newReadableWritablePairFromDuplex` in lib/internal/webstreams/adapters.js). A write resolves
// once the zlib stream takes the chunk; the zlib stream decodes it in passes on the thread pool,
// and its 'data', 'end' and 'error' events reach the readable side. The last chunk before
// `close()` gets zlib's finishing flush, as in Node.js.

// The state of `newWritableStreamFromStreamWritable` and `newReadableStreamFromStreamReadable`
// over one zlib stream.
class __TsrZlibPair {
  zlib: __TsrNodeZlib;
  wController: __TsrWritableStreamDefaultController<Uint8Array> | undefined = undefined;
  backpressure: __TsrVoidDeferred | undefined = undefined;
  closed: __TsrVoidDeferred | undefined = undefined;
  wCleanup: (() => void) | undefined = undefined;
  rController: __TsrReadableStreamDefaultController<Uint8Array> | undefined = undefined;
  rCleanup: (() => void) | undefined = undefined;
  wasCanceled = false;
  writableSlot: __TsrWritableStream<Uint8Array> | undefined = undefined;
  readableSlot: __TsrReadableStream<Uint8Array> | undefined = undefined;
  constructor(zlib: __TsrNodeZlib) {
    this.zlib = zlib;
  }
}

// `SafePromisePrototypeFinally(promise, onFinally)` (primordials): the promise's outcome after
// `onFinally` runs, through Node.js's chain of promises.
function __tsrSafeFinally(promise: Promise<void>, onFinally: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    new Promise<void>((resolve2, reject2) => { promise.then(() => resolve2(), (error: unknown) => reject2(error)); })
      .finally(() => onFinally()).then(() => resolve(), (error: unknown) => reject(error));
  });
}

// `newReadableWritablePairFromDuplex(duplex)` of a new zlib stream (which is writable and
// readable).
function __tsrZlibPairFromDuplex(zlib: __TsrNodeZlib): __TsrZlibPair {
  const pair = new __TsrZlibPair(zlib);
  pair.writableSlot = __tsrZlibWritable(pair);
  pair.readableSlot = __tsrZlibReadable(pair);
  return pair;
}

// The sink's `write(chunk)`: nothing, or (when the zlib stream wants no more) a promise that
// settles at its 'drain' or its end.
function __tsrZlibPairWrite(pair: __TsrZlibPair, chunk: Uint8Array): Promise<void> | undefined {
  const zlib = pair.zlib;
  if (zlib.writableNeedDrain || !__tsrNodeWriteBytes(zlib, chunk)) {
    const deferred = new __TsrVoidDeferred();
    pair.backpressure = deferred;
    return __tsrSafeFinally(deferred.promise, (): void => { pair.backpressure = undefined; });
  }
  return undefined;
}

// The sink's `close()`.
function __tsrZlibPairClose(pair: __TsrZlibPair): Promise<void> {
  const zlib = pair.zlib;
  if (pair.closed === undefined && !__tsrNodeIsWritableEnded(zlib)) {
    const closed = new __TsrVoidDeferred();
    pair.closed = closed;
    zlib._endWith();
    return closed.promise;
  }
  pair.wController = undefined;
  return Promise.resolve();
}

// `newWritableStreamFromStreamWritable(zlib)`.
function __tsrZlibWritable(pair: __TsrZlibPair): __TsrWritableStream<Uint8Array> {
  const zlib = pair.zlib;
  pair.wCleanup = __tsrNodeFinished(zlib, (found: Error | undefined): void => {
    const cleanup = pair.wCleanup;
    if (cleanup !== undefined) cleanup();
    zlib._on_error((error: Error): void => {}, false);
    const controller = pair.wController;
    if (found !== undefined) {
      const error = __tsrZlibWebAdapted(found);
      const backpressure = pair.backpressure;
      if (backpressure !== undefined) backpressure.reject(error);
      const closed = pair.closed;
      if (closed !== undefined) {
        closed.reject(error);
        pair.closed = undefined;
      }
      if (controller !== undefined) controller.error(error);
      pair.wController = undefined;
      return;
    }
    const closed = pair.closed;
    if (closed !== undefined) {
      closed.resolve();
      pair.closed = undefined;
      return;
    }
    if (controller !== undefined) controller.error(__tsrZlibAbortError());
    pair.wController = undefined;
  });
  zlib._on_drain((): void => {
    const backpressure = pair.backpressure;
    if (backpressure !== undefined) backpressure.resolve();
  }, false);
  // The zlib stream's writable high water mark (16 KiB on Windows, 64 KiB elsewhere), counted in
  // chunks.
  return new __TsrWritableStream<Uint8Array>({
    startSync: (controller: __TsrWritableStreamDefaultController<Uint8Array>): void => { pair.wController = controller; },
    writeMaybe: (chunk: Uint8Array): Promise<void> | undefined => __tsrZlibPairWrite(pair, chunk),
    closeAsync: (): Promise<void> => __tsrZlibPairClose(pair),
    abortSync: (reason: unknown): void => { __tsrNodeDestroyStream(pair.zlib, reason); },
  }, { highWaterMark: zlib.writableHighWaterMark });
}

// `newReadableStreamFromStreamReadable(zlib)`.
function __tsrZlibReadable(pair: __TsrZlibPair): __TsrReadableStream<Uint8Array> {
  const zlib = pair.zlib;
  zlib.pause();
  pair.rCleanup = __tsrNodeFinished(zlib, (found: Error | undefined): void => {
    const cleanup = pair.rCleanup;
    if (cleanup !== undefined) cleanup();
    zlib._on_error((error: Error): void => {}, false);
    const controller = pair.rController!;
    if (found !== undefined) {
      controller.error(__tsrZlibWebAdapted(found));
      return;
    }
    if (pair.wasCanceled) return;
    controller.close();
  });
  zlib._on_data((chunk: Buffer): void => {
    const controller = pair.rController!;
    // A copy, detached from the zlib stream's buffer.
    controller.enqueue(new Uint8Array(chunk));
    const desired = controller.desiredSize;
    if (desired === null || desired <= 0) zlib.pause();
  }, false);
  // The zlib stream's readable high water mark (16 KiB on Windows, 64 KiB elsewhere), counted in
  // bytes.
  return new __TsrReadableStream<Uint8Array>({
    startSync: (controller: __TsrReadableStreamDefaultController<Uint8Array>): void => {
      pair.rController = controller;
    },
    pullSync: (controller: __TsrReadableStreamDefaultController<Uint8Array>): void => {
      zlib.resume();
    },
    cancelSync: (reason: unknown): void => {
      pair.wasCanceled = true;
      __tsrNodeDestroyStream(pair.zlib, reason);
    },
  }, { highWaterMark: zlib.readableHighWaterMark, size: (chunk: Uint8Array): number => chunk.byteLength });
}

// A format computed at run time (of a union of the formats): the inflater's or deflater's mode.
// A value outside the union (through a cast) fails as in Node.js.
function __tsrDecompressionFormat(format: string, name: string): number {
  if (format === 'deflate') return 0;
  if (format === 'deflate-raw') return 1;
  if (format === 'gzip') return 2;
  if (format === 'brotli') return __tsrBrotliFormat(name);
  throw __tsrPlainError_ERR_INVALID_ARG_VALUE(`Failed to construct '${name}': 1st argument value '${format}' is not a valid enum value of type CompressionFormat.`);
}

// 'brotli' (format 3). src/streams.mjs adds a failure for a stream whose Brotli coder the program
// leaves out (its formats' types do not include 'brotli', so it can only arrive through a cast).
function __tsrBrotliFormat(name: string): number {
  // @brotli-format
  return 3;
}

class __TsrDecompressionStream {
  _pair: __TsrZlibPair;
  // Its sides, for `pipeThrough`.
  _transform: __TsrReadableWritablePair<Uint8Array, Uint8Array>;
  constructor(format: number) {
    const zlib = __tsrNodeZlibForFormat(false, format);
    const pair = __tsrZlibPairFromDuplex(zlib);
    this._pair = pair;
    this._transform = { readable: pair.readableSlot!, writable: pair.writableSlot! };
    // A zlib error aborts the writable side, unless it is locked (a writer or a pipe holds it).
    zlib._on_error((error: Error): void => {
      const writable = pair.writableSlot!;
      if (!writable.locked) writable.abort(error);
    }, false);
  }

  get readable(): __TsrReadableStream<Uint8Array> {
    return this._pair.readableSlot!;
  }

  get writable(): __TsrWritableStream<Uint8Array> {
    return this._pair.writableSlot!;
  }
}

class __TsrCompressionStream {
  _pair: __TsrZlibPair;
  // Its sides, for `pipeThrough`.
  _transform: __TsrReadableWritablePair<Uint8Array, Uint8Array>;
  constructor(format: number) {
    const pair = __tsrZlibPairFromDuplex(__tsrNodeZlibForFormat(true, format));
    this._pair = pair;
    this._transform = { readable: pair.readableSlot!, writable: pair.writableSlot! };
  }

  get readable(): __TsrReadableStream<Uint8Array> {
    return this._pair.readableSlot!;
  }

  get writable(): __TsrWritableStream<Uint8Array> {
    return this._pair.writableSlot!;
  }
}

// @fetch-bodies: the rest is added only to a program that also reads `response.body`.
//
// `response.body` beside streams the program constructs: a byte stream of the runtime's, made
// as undici's fetch makes the body (lib/web/fetch/index.js in Node.js's deps/undici): a source
// whose start keeps the controller (`fetchParams.controller.controller`), whose pull resumes the
// network read and enqueues each chunk until the stream needs no more data, and whose cancel
// aborts the fetch, with the byte stream's high water mark of 0. Here the network is the host's
// body stream (native/src/host/fetch.rs), which has the whole body. `bodyUsed`, `clone()` and
// the methods reading the body whole check this stream: the rewrite calls
// `__tsrResponseBodyUsed`, `__tsrResponseConsume` or `__tsrResponseTee` first, which keep the
// host's stream locked while this one is locked or disturbed, as undici's methods would find it.

// The chunk type of the library's `Response.body` (the rewrite gives it).
type __TsrBodyChunk = Uint8Array<ArrayBuffer>;

// fetchParams.controller: the stream's controller, the host body it reads, and whether the
// fetch was aborted (cancelled).
class __TsrFetchBody {
  _response: Response;
  _host: ReadableStream<__TsrBodyChunk>;
  _hostReader: ReadableStreamDefaultReader<__TsrBodyChunk> | undefined = undefined;
  _controller: __TsrReadableStreamDefaultController<__TsrBodyChunk> | undefined = undefined;
  _aborted = false;
  // The reader undici's own reads hold (`text()`, ...), or a tee's (`clone()`).
  _internalReader: __TsrReadableStreamDefaultReader<__TsrBodyChunk> | undefined = undefined;
  _streamSlot: __TsrReadableStream<__TsrBodyChunk> | undefined = undefined;
  constructor(response: Response, host: ReadableStream<__TsrBodyChunk>) {
    this._response = response;
    this._host = host;
  }

  get _stream(): __TsrReadableStream<__TsrBodyChunk> {
    return this._streamSlot!;
  }
}

// The stream (undici's `new ReadableStream({ start, pull, cancel, type: 'bytes' })`).
function __tsrFetchBodyStream(body: __TsrFetchBody): __TsrReadableStream<__TsrBodyChunk> {
  return new __TsrReadableStream<__TsrBodyChunk>({
    bytes: true,
    startSync: (controller: __TsrReadableStreamDefaultController<__TsrBodyChunk>): void => {
      body._controller = controller;
    },
    pullAsync: (controller: __TsrReadableStreamDefaultController<__TsrBodyChunk>): Promise<void> => __tsrFetchResume(body),
    cancelSync: (reason: unknown): void => {
      if (!body._aborted) __tsrFetchAbort(body);
    },
    fromBytes: (view: Uint8Array<ArrayBuffer>): __TsrBodyChunk => view, // @byob
    toBytes: (chunk: __TsrBodyChunk): Uint8Array => chunk, // @byob
  }, { size: (chunk: __TsrBodyChunk): number => chunk.byteLength });
}

// The bodies by response (each record keeps its response, so the key stays its own).
declare function __tsrResponseId(response: Response): number;
const __tsrFetchBodies: Map<number, __TsrFetchBody> = new Map<number, __TsrFetchBody>();

// The host body's reader, taken when the stream first needs it.
function __tsrFetchHostReader(body: __TsrFetchBody): ReadableStreamDefaultReader<__TsrBodyChunk> {
  let reader = body._hostReader;
  if (reader === undefined) {
    reader = body._host.getReader();
    body._hostReader = reader;
  }
  return reader;
}

// fetchParams.controller.abort: the network read stops.
function __tsrFetchAbort(body: __TsrFetchBody): void {
  body._aborted = true;
  __tsrHandled(__tsrFetchHostReader(body).cancel());
}

// fetchParams.controller.resume: read the network until the stream needs no more data.
async function __tsrFetchResume(body: __TsrFetchBody): Promise<void> {
  const controller = body._controller!;
  for (;;) {
    const result = await __tsrFetchHostReader(body).read();
    if (body._aborted) break;
    if (result.done) {
      // readableStreamClose: a stream already closed stays so.
      try {
        controller.close();
      } catch (error) {
      }
      return;
    }
    // A copy: the host's chunk is an owned array, which a program that shares ArrayBuffers
    // between views (as BYOB readers and the byte tee do) cannot take as a view.
    const chunk = new Uint8Array(result.value);
    if (chunk.byteLength) controller.enqueue(chunk);
    if (controller._stream._state === 'errored') {
      __tsrFetchAbort(body);
      return;
    }
    const desired = controller.desiredSize;
    if (desired === null || desired <= 0) return;
  }
}

// `response.body`: one stream for each response (null for a null body). A body the host has
// already read or locked (`text()` before the first `response.body`) is locked and disturbed.
function __tsrResponseBody(response: Response): __TsrReadableStream<__TsrBodyChunk> | null {
  const made = __tsrMadeResponses.get(__tsrResponseId(response));
  if (made !== undefined) return made._stream;
  const found = __tsrFetchBodies.get(__tsrResponseId(response));
  if (found !== undefined) return found._stream;
  const host = response.body;
  if (host === null) return null;
  const used = response.bodyUsed;
  const locked = host.locked;
  const body = new __TsrFetchBody(response, host);
  body._streamSlot = __tsrFetchBodyStream(body);
  __tsrFetchBodies.set(__tsrResponseId(response), body);
  if (used || locked) __tsrFetchBodyClaim(body);
  return body._stream;
}

// undici's own read of the stream (or a tee): it holds a reader and has disturbed the stream.
function __tsrFetchBodyClaim(body: __TsrFetchBody): void {
  const stream = body._stream;
  if (stream._reader === undefined) body._internalReader = new __TsrReadableStreamDefaultReader<__TsrBodyChunk>(stream);
  stream._disturbed = true;
}

// The host body follows the stream: locked while the stream is locked or disturbed, so the
// host's methods reject (or clone throws) as undici's would.
function __tsrFetchBodySync(body: __TsrFetchBody): void {
  const stream = body._stream;
  if (stream._reader !== undefined || stream._disturbed) {
    // (A body the host has read is locked already.)
    if (body._hostReader === undefined && !body._host.locked) __tsrFetchHostReader(body);
  } else {
    const reader = body._hostReader;
    if (reader !== undefined) {
      reader.releaseLock();
      body._hostReader = undefined;
    }
  }
}

// `response.bodyUsed`: whether the body's stream is disturbed.
function __tsrResponseBodyUsed(response: Response): boolean {
  const made = __tsrMadeResponses.get(__tsrResponseId(response));
  if (made !== undefined) return made._stream !== null && made._stream._disturbed;
  const body = __tsrFetchBodies.get(__tsrResponseId(response));
  return body !== undefined ? body._stream._disturbed : response.bodyUsed;
}

// Before `text()`, `json()`, `arrayBuffer()`, `bytes()` or `blob()`: a usable body is read whole
// through its stream (which is then locked and disturbed); an unusable one makes the host reject.
function __tsrResponseConsume(response: Response): Response {
  const body = __tsrFetchBodies.get(__tsrResponseId(response));
  if (body === undefined) return response;
  __tsrFetchBodySync(body);
  const stream = body._stream;
  if (stream._reader === undefined && !stream._disturbed) __tsrFetchBodyClaim(body);
  return response;
}

// Before `clone()`: a usable body is teed, which locks its stream, and the response gets a new
// stream (one of the host's branches); an unusable one makes the host throw.
function __tsrResponseTee(response: Response): Response {
  const body = __tsrFetchBodies.get(__tsrResponseId(response));
  if (body === undefined) return response;
  __tsrFetchBodySync(body);
  const stream = body._stream;
  if (stream._reader === undefined && !stream._disturbed) {
    body._internalReader = new __TsrReadableStreamDefaultReader<__TsrBodyChunk>(stream);
    __tsrFetchBodies.delete(__tsrResponseId(response));
  }
  return response;
}

// Bodies the program builds (`new Request(url, { body })`, `new Response(body)`,
// `Response.json(...)`, and their clones): undici's body, whose stream is made by extractBody
// (lib/web/fetch/body.js in Node.js's deps/undici) when the request or response is. The rewrite
// wraps each construction in `__tsrRequestMade`, `__tsrResponseMade` or (a stream body)
// `__tsrRequestStream`/`__tsrResponseStream`, and sends the body members of requests and
// responses here first. The host keeps the body's bytes (it encodes the body as undici does);
// the stream, `bodyUsed`, `clone()` and the methods reading the body whole are undici's, on this
// stream. A response without such a record is one `fetch` gave (see above).

// A body: its stream (null for a null body), with the request or response it belongs to (kept,
// so its key is not reused).
class __TsrMadeBody {
  _stream: __TsrReadableStream<__TsrBodyChunk> | null;
  _request: Request | undefined = undefined;
  _response: Response | undefined = undefined;
  _controller: __TsrReadableStreamDefaultController<__TsrBodyChunk> | undefined = undefined;
  constructor(stream: __TsrReadableStream<__TsrBodyChunk> | null) {
    this._stream = stream;
  }
}

declare function __tsrRequestId(request: Request): number;
declare function __tsrRequestHasBody(request: Request): boolean;
declare function __tsrRequestBodyBytes(request: Request): Uint8Array;
declare function __tsrRequestMimeType(request: Request): string;
declare function __tsrResponseHasBody(response: Response): boolean;
declare function __tsrResponseBodyBytes(response: Response): Uint8Array;
declare function __tsrResponseMimeType(response: Response): string;
declare function __tsrBodyBlobOf(bytes: Uint8Array, type: string): Blob;
declare function __tsrBodyArrayBufferOf(bytes: Uint8Array): ArrayBuffer; // @no-byob

const __tsrMadeRequests: Map<number, __TsrMadeBody> = new Map<number, __TsrMadeBody>();
const __tsrMadeResponses: Map<number, __TsrMadeBody> = new Map<number, __TsrMadeBody>();

// undici's readableStreamClose: close, and answer a BYOB read waiting on the stream; a stream
// already closed (or cancelled, or errored) stays as it is.
function __tsrBodyClose(controller: __TsrReadableStreamDefaultController<__TsrBodyChunk>): void {
  try {
    controller.close();
    const request = controller.byobRequest; // @byob
    if (request !== null) request.respond(0); // @byob
  } catch (error) {
  }
}

// extractBody of a string, URLSearchParams or BufferSource (the bytes the host encoded): a byte
// stream whose start keeps the controller, with a no-op pull and cancel; the bytes, if any, are
// enqueued at once, and a microtask closes it.
function __tsrBodyOfBytes(bytes: Uint8Array): __TsrMadeBody {
  const body = new __TsrMadeBody(null);
  body._stream = new __TsrReadableStream<__TsrBodyChunk>({
    bytes: true,
    startSync: (controller: __TsrReadableStreamDefaultController<__TsrBodyChunk>): void => {
      body._controller = controller;
    },
    pullSync: (controller: __TsrReadableStreamDefaultController<__TsrBodyChunk>): void => {},
    cancelSync: (reason: unknown): void => {},
    fromBytes: (view: Uint8Array<ArrayBuffer>): __TsrBodyChunk => view, // @byob
    toBytes: (chunk: __TsrBodyChunk): Uint8Array => chunk, // @byob
  }, { size: (chunk: __TsrBodyChunk): number => chunk.byteLength });
  const controller = body._controller!;
  if (bytes.byteLength) controller.enqueue(new Uint8Array(bytes));
  queueMicrotask(() => __tsrBodyClose(controller));
  return body;
}

const __tsrUnusableBody = 'Response body object should not be disturbed or locked';

// `new Request(input, init)` and `new Response(body, init)` (or `Response.json(...)`) of a body
// the host holds as bytes, or of none.
function __tsrRequestMade(request: Request): Request {
  const body = __tsrRequestHasBody(request) ? __tsrBodyOfBytes(__tsrRequestBodyBytes(request)) : new __TsrMadeBody(null);
  body._request = request;
  __tsrMadeRequests.set(__tsrRequestId(request), body);
  return request;
}

function __tsrResponseMade(response: Response): Response {
  const body = __tsrResponseHasBody(response) ? __tsrBodyOfBytes(__tsrResponseBodyBytes(response)) : new __TsrMadeBody(null);
  body._response = response;
  __tsrMadeResponses.set(__tsrResponseId(response), body);
  return response;
}

// The empty body the host gets in place of a stream (`(__tsr_hold(stream), __tsrEmptyBody())`).
declare function __tsrEmptyBody(): Uint8Array<ArrayBuffer>;

// A stream body: the host gets an empty body in its place (so it checks the method and status
// as for any body, and adds no content type). The request checks the stream after the host has
// checked the rest, then the duplex option; the response checks it at once, before its init
// (which the rewrite allows only when it cannot run code).
function __tsrRequestStream(make: (hold: (stream: __TsrReadableStream<__TsrBodyChunk>) => void) => Request,
    duplex: boolean): Request {
  const held: __TsrReadableStream<__TsrBodyChunk>[] = [];
  const request = make((stream: __TsrReadableStream<__TsrBodyChunk>): void => {
    held.push(stream);
  });
  const stream = held[0]!;
  if (stream._disturbed || stream._reader !== undefined) throw new TypeError(__tsrUnusableBody);
  if (!duplex) throw new TypeError('RequestInit: duplex option is required when sending a body.');
  const body = new __TsrMadeBody(stream);
  body._request = request;
  __tsrMadeRequests.set(__tsrRequestId(request), body);
  return request;
}

function __tsrResponseStream(make: (hold: (stream: __TsrReadableStream<__TsrBodyChunk>) => void) => Response): Response {
  const held: __TsrReadableStream<__TsrBodyChunk>[] = [];
  const response = make((stream: __TsrReadableStream<__TsrBodyChunk>): void => {
    if (stream._disturbed || stream._reader !== undefined) throw new TypeError(__tsrUnusableBody);
    held.push(stream);
  });
  const body = new __TsrMadeBody(held[0]!);
  body._response = response;
  __tsrMadeResponses.set(__tsrResponseId(response), body);
  return response;
}

// bodyUnusable: the stream is locked or disturbed.
function __tsrBodyUnusable(body: __TsrMadeBody): boolean {
  const stream = body._stream;
  return stream !== null && (stream._reader !== undefined || stream._disturbed);
}

// consumeBody's successSteps: the converted bytes settle the promise (an error converting them
// rejects it).
function __tsrBodySettle<R>(deferred: __TsrDeferred<R>, convert: (bytes: Uint8Array<ArrayBuffer>) => R,
    bytes: Uint8Array<ArrayBuffer>): void {
  let value: R;
  try {
    value = convert(bytes);
  } catch (error) {
    deferred.reject(error);
    return;
  }
  deferred.resolve(value);
}

// readAllBytes: read the stream to its end, then settle with the bytes (or reject with the
// error).
async function __tsrBodyReadAll<R>(reader: __TsrReadableStreamDefaultReader<__TsrBodyChunk>, deferred: __TsrDeferred<R>,
    convert: (bytes: Uint8Array<ArrayBuffer>) => R): Promise<void> {
  try {
    const chunks: __TsrBodyChunk[] = [];
    let byteLength = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        const bytes = new Uint8Array(byteLength);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        __tsrBodySettle<R>(deferred, convert, bytes);
        return;
      }
      const chunk = result.value;
      chunks.push(chunk);
      byteLength += chunk.byteLength;
    }
  } catch (error) {
    deferred.reject(error);
  }
}

// consumeBody: reject an unusable body; else read it whole (a null body at once) and convert the
// bytes.
function __tsrBodyConsume<R>(body: __TsrMadeBody, convert: (bytes: Uint8Array<ArrayBuffer>) => R): Promise<R> {
  if (__tsrBodyUnusable(body)) return Promise.reject(new TypeError('Body is unusable: Body has already been read'));
  const deferred = new __TsrDeferred<R>();
  const stream = body._stream;
  if (stream === null) {
    __tsrBodySettle<R>(deferred, convert, new Uint8Array(0));
    return deferred.promise;
  }
  __tsrBodyReadAll<R>(new __TsrReadableStreamDefaultReader<__TsrBodyChunk>(stream), deferred, convert);
  return deferred.promise;
}

// utf8DecodeBytes: UTF-8 without a leading byte order mark, malformed sequences replaced.
function __tsrBodyUtf8(bytes: Uint8Array<ArrayBuffer>): string {
  if (bytes.byteLength === 0) return '';
  const start = bytes.byteLength >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
  return new TextDecoder().decode(bytes.subarray(start));
}

function __tsrBodyText(body: __TsrMadeBody): Promise<string> {
  return __tsrBodyConsume<string>(body, (bytes: Uint8Array<ArrayBuffer>): string => __tsrBodyUtf8(bytes));
}

// (A dynamic value: the rewrite gives the program the library's `Promise<any>`.)
function __tsrBodyJson(body: __TsrMadeBody): Promise<unknown> {
  return __tsrBodyConsume<unknown>(body, (bytes: Uint8Array<ArrayBuffer>): unknown => JSON.parse(__tsrBodyUtf8(bytes)));
}

function __tsrBodyArrayBuffer(body: __TsrMadeBody): Promise<ArrayBuffer> {
  // (Without views an ArrayBuffer is its bytes.)
  return __tsrBodyConsume<ArrayBuffer>(body, (bytes: Uint8Array<ArrayBuffer>): ArrayBuffer => __tsrBodyArrayBufferOf(bytes)); // @no-byob
  return __tsrBodyConsume<ArrayBuffer>(body, (bytes: Uint8Array<ArrayBuffer>): ArrayBuffer => bytes.buffer); // @byob
}

function __tsrBodyBytes(body: __TsrMadeBody): Promise<Uint8Array<ArrayBuffer>> {
  return __tsrBodyConsume<Uint8Array<ArrayBuffer>>(body, (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => new Uint8Array(bytes));
}

function __tsrBodyBlob(body: __TsrMadeBody, type: string): Promise<Blob> {
  return __tsrBodyConsume<Blob>(body, (bytes: Uint8Array<ArrayBuffer>): Blob => __tsrBodyBlobOf(bytes, type));
}

// cloneBody: the stream is teed; the body keeps the first branch, the clone gets the second.
function __tsrBodyClone(body: __TsrMadeBody): __TsrMadeBody {
  const stream = body._stream;
  if (stream === null) return new __TsrMadeBody(null);
  const branches = stream.tee();
  body._stream = branches[0];
  return new __TsrMadeBody(branches[1]);
}

// The members of a request. Every request is one the program made, whose body the runtime
// made with it; one made by code the rewrite did not see gets its body when first read.
function __tsrRequestRecord(request: Request): __TsrMadeBody {
  const body = __tsrMadeRequests.get(__tsrRequestId(request));
  if (body !== undefined) return body;
  __tsrRequestMade(request);
  return __tsrMadeRequests.get(__tsrRequestId(request))!;
}

function __tsrRequestBody(request: Request): __TsrReadableStream<__TsrBodyChunk> | null {
  return __tsrRequestRecord(request)._stream;
}

function __tsrRequestBodyUsed(request: Request): boolean {
  const stream = __tsrRequestRecord(request)._stream;
  return stream !== null && stream._disturbed;
}

function __tsrRequestClone(request: Request): Request {
  const body = __tsrRequestRecord(request);
  if (__tsrBodyUnusable(body)) throw new TypeError('unusable');
  const copy = request.clone();
  const cloned = __tsrBodyClone(body);
  cloned._request = copy;
  __tsrMadeRequests.set(__tsrRequestId(copy), cloned);
  return copy;
}

function __tsrRequestText(request: Request): Promise<string> {
  return __tsrBodyText(__tsrRequestRecord(request));
}

function __tsrRequestJson(request: Request): Promise<unknown> {
  return __tsrBodyJson(__tsrRequestRecord(request));
}

function __tsrRequestArrayBuffer(request: Request): Promise<ArrayBuffer> {
  return __tsrBodyArrayBuffer(__tsrRequestRecord(request));
}

function __tsrRequestBytes(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  return __tsrBodyBytes(__tsrRequestRecord(request));
}

function __tsrRequestBlob(request: Request): Promise<Blob> {
  return __tsrBodyBlob(__tsrRequestRecord(request), __tsrRequestMimeType(request));
}

// The members of a response: of the body the program made, or else of the body `fetch` gave.
function __tsrResponseClone(response: Response): Response {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  if (body === undefined) return __tsrResponseTee(response).clone();
  if (__tsrBodyUnusable(body)) throw new TypeError('Response.clone: Body has already been consumed.');
  const copy = response.clone();
  const cloned = __tsrBodyClone(body);
  cloned._response = copy;
  __tsrMadeResponses.set(__tsrResponseId(copy), cloned);
  return copy;
}

function __tsrResponseText(response: Response): Promise<string> {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  return body !== undefined ? __tsrBodyText(body) : __tsrResponseConsume(response).text();
}

function __tsrResponseJson(response: Response): Promise<unknown> {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  return body !== undefined ? __tsrBodyJson(body) : __tsrResponseConsume(response).json();
}

function __tsrResponseArrayBuffer(response: Response): Promise<ArrayBuffer> {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  if (body !== undefined) return __tsrBodyArrayBuffer(body);
  return __tsrResponseConsume(response).arrayBuffer(); // @no-byob
  return __tsrResponseHostBytes(response).then((bytes: Uint8Array<ArrayBuffer>): ArrayBuffer => bytes.buffer); // @byob
}

function __tsrResponseBytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  if (body !== undefined) return __tsrBodyBytes(body);
  return __tsrResponseConsume(response).bytes(); // @no-byob
  return __tsrResponseHostBytes(response); // @byob
}

// @byob-begin
// The host's bytes as a view of this program's ArrayBuffers (which may be shared between views).
async function __tsrResponseHostBytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await __tsrResponseConsume(response).bytes();
  return new Uint8Array(bytes);
}
// @byob-end

function __tsrResponseBlob(response: Response): Promise<Blob> {
  const body = __tsrMadeResponses.get(__tsrResponseId(response));
  return body !== undefined ? __tsrBodyBlob(body, __tsrResponseMimeType(response)) : __tsrResponseConsume(response).blob();
}

// `fetch(request, init)`: undici's Request constructor, run by fetch, rejects a body the init
// does not replace once it is unusable, and otherwise pipes it through an identity TransformStream, which locks and
// disturbs it at once. The host sends the bytes it keeps.
function __tsrFetchRequest(request: Request, initBody: boolean, send: (request: Request) => Promise<Response>): Promise<Response> {
  const body = __tsrRequestRecord(request);
  const stream = body._stream;
  if (!initBody && stream !== null) {
    if (__tsrBodyUnusable(body)) {
      const error = new TypeError('Cannot construct a Request with a Request object that has already been used.');
      // (undici's rejected promise passes through Node.js's async `fetch`; test/request-bodies
      // compares the job its rejection settles in.)
      return Promise.reject<Response>(error).then((response: Response): Response => response);
    }
    const identity = new __TsrTransformStream<__TsrBodyChunk, __TsrBodyChunk>({
      transformSync: (chunk: __TsrBodyChunk, controller: __TsrTransformStreamDefaultController<__TsrBodyChunk>): void => controller.enqueue(chunk),
    });
    stream._pipeThroughStream<__TsrBodyChunk>(identity);
  }
  return send(request);
}
