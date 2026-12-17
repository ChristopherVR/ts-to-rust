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

  async _returnSteps(): Promise<IteratorResult<T, undefined>> {
    if (this._done) return { done: true, value: undefined };
    this._done = true;
    const reader = this._reader;
    if (reader._stream === undefined) throw __tsrStateError('The reader is not bound to a ReadableStream');
    if (!this._preventCancel) {
      const result = __tsrReadableStreamCancel<T>(reader._stream, undefined);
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

  return(): Promise<IteratorResult<T, undefined>> {
    this._started = true;
    const current = this._current;
    const next = current !== undefined
      ? current.then(() => this._returnSteps(), () => this._returnSteps())
      : this._returnSteps();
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

  close(): void {
    if (this._bytes) __tsrReadableByteStreamControllerCheck<T>(this);
    if (!__tsrReadableStreamDefaultControllerCanCloseOrEnqueue<T>(this)) {
      throw __tsrStateError('Controller is already closed');
    }
    __tsrReadableStreamDefaultControllerClose<T>(this);
  }

  enqueue(chunk: T): void {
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
  const controller = stream._controller;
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

// ---- WritableStream

interface __TsrUnderlyingSink<W> {
  startSync?: (controller: __TsrWritableStreamDefaultController<W>) => void;
  startAsync?: (controller: __TsrWritableStreamDefaultController<W>) => Promise<void>;
  writeSync?: (chunk: W, controller: __TsrWritableStreamDefaultController<W>) => void;
  writeAsync?: (chunk: W, controller: __TsrWritableStreamDefaultController<W>) => Promise<void>;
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
    const closeSync = sink.closeSync;
    const closeAsync = sink.closeAsync;
    const abortSync = sink.abortSync;
    const abortAsync = sink.abortAsync;
    if (writeAsync !== undefined) controller._writeAlgorithm = (chunk: W): Promise<void> => __tsrPromiseCall(() => writeAsync(chunk, controller));
    else if (writeSync !== undefined) controller._writeAlgorithm = (chunk: W): Promise<void> => __tsrVoidCall(() => writeSync(chunk, controller));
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

// `DecompressionStream`: Node.js's zlib stream behind a readable and a writable side. The
// inflater (native/src/host/zlib.rs) decodes each write in Node.js's passes, so the chunks are
// Node.js's; a write is decoded in a later turn of the event loop, as Node.js's thread pool does.
// For `'brotli'` (format 3) the Brotli decoder does; src/streams.mjs drops its calls from a
// program that makes no Brotli `DecompressionStream`.
declare function __tsrInflaterOpen(format: number): number;
declare function __tsrInflaterWrite(inflater: number, chunk: Uint8Array): number;
declare function __tsrInflaterFinish(inflater: number): number;
declare function __tsrInflaterChunk(inflater: number): Uint8Array;
declare function __tsrInflaterClose(inflater: number): void;
declare function __tsrBrotliDecoderOpen(format: number): number;
declare function __tsrBrotliDecoderWrite(decoder: number, chunk: Uint8Array): number;
declare function __tsrBrotliDecoderFinish(decoder: number): number;
declare function __tsrBrotliDecoderChunk(decoder: number): Uint8Array;
declare function __tsrBrotliDecoderClose(decoder: number): void;

function __tsrInflaterTurn(): Promise<void> {
  return new Promise<void>((resolve) => { setImmediate(() => resolve()); });
}

async function __tsrInflaterWriteChunk(inflater: number, unbrotli: boolean, chunk: Uint8Array,
    controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> {
  await __tsrInflaterTurn();
  // Node.js's zlib stream reports an error from the data by erroring both sides; the write
  // itself succeeds.
  let count = 0;
  try {
    count = unbrotli ? __tsrBrotliDecoderWrite(inflater, chunk) : __tsrInflaterWrite(inflater, chunk);
  } catch (error) {
    // The passes before the error still pushed their chunks.
    for (;;) {
      const chunk = unbrotli ? __tsrBrotliDecoderChunk(inflater) : __tsrInflaterChunk(inflater);
      if (!chunk.length) break;
      controller.enqueue(chunk);
    }
    __tsrInflaterEnd(inflater, unbrotli);
    // Node.js's adapter resolves a write once the zlib stream takes it, before the thread pool
    // decodes it: the error comes after the write's promise settles.
    setImmediate(() => controller.error(error));
    return;
  }
  for (let i = 0; i < count; i++) controller.enqueue(unbrotli ? __tsrBrotliDecoderChunk(inflater) : __tsrInflaterChunk(inflater));
}

async function __tsrInflaterFlush(inflater: number, unbrotli: boolean,
    controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> {
  await __tsrInflaterTurn();
  let count = 0;
  try {
    count = unbrotli ? __tsrBrotliDecoderFinish(inflater) : __tsrInflaterFinish(inflater);
  } finally {
    // (An error ends the stream: its inflater is no longer needed.)
    for (let i = 0; i < count; i++) controller.enqueue(unbrotli ? __tsrBrotliDecoderChunk(inflater) : __tsrInflaterChunk(inflater));
    __tsrInflaterEnd(inflater, unbrotli);
  }
}

function __tsrInflaterEnd(inflater: number, unbrotli: boolean): void {
  if (unbrotli) __tsrBrotliDecoderClose(inflater);
  else __tsrInflaterClose(inflater);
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
  _transform: __TsrTransformStream<Uint8Array, Uint8Array>;
  constructor(format: number) {
    const unbrotli = format === 3;
    const inflater = unbrotli ? __tsrBrotliDecoderOpen(format) : __tsrInflaterOpen(format);
    // Node.js's adapters: the writable side counts chunks up to the zlib stream's 16 KiB
    // high water mark, the readable side counts bytes up to it.
    this._transform = new __TsrTransformStream<Uint8Array, Uint8Array>({
      transformAsync: (chunk: Uint8Array, controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> =>
        __tsrInflaterWriteChunk(inflater, unbrotli, chunk.slice(), controller),
      flushAsync: (controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> =>
        __tsrInflaterFlush(inflater, unbrotli, controller),
      cancelSync: (reason: unknown): void => { __tsrInflaterEnd(inflater, unbrotli); },
    }, { highWaterMark: 16384 }, { highWaterMark: 16384, size: (chunk: Uint8Array): number => chunk.byteLength });
  }

  get readable(): __TsrReadableStream<Uint8Array> {
    return this._transform.readable;
  }

  get writable(): __TsrWritableStream<Uint8Array> {
    return this._transform.writable;
  }
}

// `CompressionStream`: Node.js's zlib stream with default options behind a readable and a
// writable side, as `DecompressionStream`. The deflater (native/src/host/zlib.rs) compresses each
// write in Node.js's passes, so the chunks are Node.js's; for `'brotli'` (format 3) the Brotli
// encoder does. src/streams.mjs drops the Brotli calls from a program that makes no Brotli stream.
declare function __tsrDeflaterOpen(format: number): number;
declare function __tsrDeflaterWrite(deflater: number, chunk: Uint8Array): number;
declare function __tsrDeflaterFinish(deflater: number): number;
declare function __tsrDeflaterChunk(deflater: number): Uint8Array;
declare function __tsrDeflaterClose(deflater: number): void;
declare function __tsrBrotliEncoderOpen(format: number): number;
declare function __tsrBrotliEncoderWrite(encoder: number, chunk: Uint8Array): number;
declare function __tsrBrotliEncoderFinish(encoder: number): number;
declare function __tsrBrotliEncoderChunk(encoder: number): Uint8Array;
declare function __tsrBrotliEncoderClose(encoder: number): void;

async function __tsrDeflaterWriteChunk(deflater: number, brotli: boolean, chunk: Uint8Array,
    controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> {
  await __tsrInflaterTurn();
  const count = brotli ? __tsrBrotliEncoderWrite(deflater, chunk) : __tsrDeflaterWrite(deflater, chunk);
  for (let i = 0; i < count; i++) controller.enqueue(brotli ? __tsrBrotliEncoderChunk(deflater) : __tsrDeflaterChunk(deflater));
}

async function __tsrDeflaterFlush(deflater: number, brotli: boolean,
    controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> {
  await __tsrInflaterTurn();
  const count = brotli ? __tsrBrotliEncoderFinish(deflater) : __tsrDeflaterFinish(deflater);
  for (let i = 0; i < count; i++) controller.enqueue(brotli ? __tsrBrotliEncoderChunk(deflater) : __tsrDeflaterChunk(deflater));
  __tsrDeflaterEnd(deflater, brotli);
}

function __tsrDeflaterEnd(deflater: number, brotli: boolean): void {
  if (brotli) __tsrBrotliEncoderClose(deflater);
  else __tsrDeflaterClose(deflater);
}

class __TsrCompressionStream {
  _transform: __TsrTransformStream<Uint8Array, Uint8Array>;
  constructor(format: number) {
    const brotli = format === 3;
    const deflater = brotli ? __tsrBrotliEncoderOpen(format) : __tsrDeflaterOpen(format);
    this._transform = new __TsrTransformStream<Uint8Array, Uint8Array>({
      transformAsync: (chunk: Uint8Array, controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> =>
        __tsrDeflaterWriteChunk(deflater, brotli, chunk.slice(), controller),
      flushAsync: (controller: __TsrTransformStreamDefaultController<Uint8Array>): Promise<void> =>
        __tsrDeflaterFlush(deflater, brotli, controller),
      cancelSync: (reason: unknown): void => { __tsrDeflaterEnd(deflater, brotli); },
    }, { highWaterMark: 16384 }, { highWaterMark: 16384, size: (chunk: Uint8Array): number => chunk.byteLength });
  }

  get readable(): __TsrReadableStream<Uint8Array> {
    return this._transform.readable;
  }

  get writable(): __TsrWritableStream<Uint8Array> {
    return this._transform.writable;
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
    if (result.value.byteLength) controller.enqueue(result.value);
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
