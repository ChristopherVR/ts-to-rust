// Node.js's `Readable.from` (lib/internal/streams/from.js) and a stream's async iterator
// (`createAsyncIterator` of readable.js), added by src/node-streams.mjs to a program that uses
// them, next to src/node-streams-runtime.ts.

// The sync iterables `Readable.from` takes besides generators: their iterators have no `return`
// or `throw`, so closing one does nothing.
function* __tsrNodeWrap<T>(items: Iterable<T>): Generator<T, void, unknown> {
  yield* items;
}

function* __tsrNodeWrapArray<T>(items: readonly T[]): Generator<T, void, unknown> {
  yield* items;
}

// `Readable.from` of a string or a Buffer: one chunk.
function __tsrNodeFromValue<T>(options: __TsrNodeOptions<T, T>, value: T): __TsrNodeStream<T, T> {
  options.readFn((self: __TsrNodeStream<T, T>, size: number): void => {
    self.push(value);
    self.push(null);
  });
  return new __TsrNodeStream<T, T>(options);
}

// The state `from`'s `_read` closures share.
class __TsrNodeFromState {
  reading: boolean = false;
}

// `from` of a sync iterable: a generator's `return` and `throw` are called when the stream is
// destroyed (`closes`).
function __tsrNodeFromSync<T>(options: __TsrNodeOptions<T, T>, iterator: Generator<T, void, unknown>,
  closes: boolean): __TsrNodeStream<T, T> {
  const state = new __TsrNodeFromState();
  options.readFn((self: __TsrNodeStream<T, T>, size: number): void => {
    if (state.reading) return;
    state.reading = true;
    for (;;) {
      try {
        const result = iterator.next();
        if (result.done) {
          self.push(null);
          return;
        }
        if (self.push(result.value)) continue;
        state.reading = false;
      } catch (error) {
        self.destroy(error instanceof Error ? error : __tsrNodeNotError());
      }
      break;
    }
  });
  options.destroyFn((self: __TsrNodeStream<T, T>, error: Error | null, callback: __TsrNodeCb<T, T>): void => {
    __tsrNodeCloseSync(iterator, closes, error).then(
      () => process.nextTick(() => callback.failMaybe(error)),
      (thrown: unknown) => {
        const failure = thrown instanceof Error ? thrown : __tsrNodeNotError();
        process.nextTick(() => callback.fail(failure));
      });
  });
  return new __TsrNodeStream<T, T>(options);
}

async function __tsrNodeCloseSync<T>(iterator: Generator<T, void, unknown>, closes: boolean, error: Error | null): Promise<void> {
  if (!closes) return;
  if (error !== null) {
    const thrown = await iterator.throw(error);
    await thrown.value;
    if (thrown.done) return;
  }
  const returned = await iterator.return(undefined);
  await returned.value;
}

// `from` of an async iterable.
function __tsrNodeFromAsync<T>(options: __TsrNodeOptions<T, T>, iterator: AsyncGenerator<T, void, unknown>): __TsrNodeStream<T, T> {
  const state = new __TsrNodeFromState();
  options.readFn((self: __TsrNodeStream<T, T>, size: number): void => {
    if (state.reading) return;
    state.reading = true;
    __tsrNodeNextAsync(self, iterator, state);
  });
  options.destroyFn((self: __TsrNodeStream<T, T>, error: Error | null, callback: __TsrNodeCb<T, T>): void => {
    __tsrNodeCloseAsync(iterator, error).then(
      () => process.nextTick(() => callback.failMaybe(error)),
      (thrown: unknown) => {
        const failure = thrown instanceof Error ? thrown : __tsrNodeNotError();
        process.nextTick(() => callback.fail(failure));
      });
  });
  return new __TsrNodeStream<T, T>(options);
}

async function __tsrNodeNextAsync<T>(self: __TsrNodeStream<T, T>, iterator: AsyncGenerator<T, void, unknown>,
  state: __TsrNodeFromState): Promise<void> {
  for (;;) {
    try {
      const result = await iterator.next();
      if (result.done) {
        self.push(null);
        return;
      }
      if (self.push(result.value)) continue;
      state.reading = false;
    } catch (error) {
      self.destroy(error instanceof Error ? error : __tsrNodeNotError());
    }
    break;
  }
}

async function __tsrNodeCloseAsync<T>(iterator: AsyncGenerator<T, void, unknown>, error: Error | null): Promise<void> {
  if (error !== null) {
    const thrown = await iterator.throw(error);
    await thrown.value;
    if (thrown.done) return;
  }
  const returned = await iterator.return(undefined);
  await returned.value;
}

// The consumer's side of an iterated stream: what the next event resolves, and how the stream
// ended.
class __TsrNodeIteration {
  wake: (() => void) | null = null;
  finished: boolean = false;
  error: Error | null = null;

  notify(): void {
    const wake = this.wake;
    this.wake = null;
    if (wake !== null) wake();
  }
}

// `AbortError`, as `destroyer(stream, null)` makes it for a stream left before it finished.
function __tsrPlainError_ABORT_ERR(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

// `stream[Symbol.asyncIterator]()`, what `for await` of a stream reads.
async function* __tsrNodeIterator<R, W>(stream: __TsrNodeStream<R, W>): AsyncGenerator<R, void, unknown> {
  const state = new __TsrNodeIteration();
  const listener = stream._onReadable.add(() => state.notify(), false, false);
  stream._readableListening();
  const cleanup = __tsrNodeEos(new __TsrNodeEos(stream, __tsrNodeIsReadableNodeStream(stream), false,
    new __TsrNodeEosUser((error: Error | undefined): void => {
      state.error = error === undefined ? null : __tsrNodeAggregate(state.error, error);
      state.finished = true;
      state.notify();
    })));
  try {
    for (;;) {
      const chunk = stream.destroyed ? null : stream.read();
      if (chunk !== null) {
        yield chunk;
      } else {
        const error = state.error;
        if (error !== null) throw error;
        if (state.finished) return;
        await new Promise<void>((resolve) => {
          state.wake = resolve;
        });
      }
    }
  } finally {
    // (`error === undefined`: the stream has not finished.)
    if ((!state.finished && state.error === null) || __tsrNodeAutoDestroys(stream)) {
      if (!__tsrNodeIsDestroyed(stream)) {
        if (__tsrNodeIsFinished(stream)) stream._destroyWith(null);
        else stream._destroyWith(__tsrPlainError_ABORT_ERR());
      }
    } else {
      stream._onReadable.remove(listener);
      process.nextTick(() => stream._updateReadableListening());
      cleanup.run();
    }
  }
}

function __tsrNodeAutoDestroys(stream: __TsrNodeCore): boolean {
  return ((stream._hasR ? stream._r : stream._w) & __TSR_AUTO_DESTROY) !== 0;
}
