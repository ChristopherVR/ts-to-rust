---
title: Async functions and promises
---

# Async functions and promises

Async functions, async methods and async arrows passed as callbacks compile to Rust, with the exact job ordering of Node.js. The runtime (`native/src/async_runtime.rs`, embedded in the generated module as `__tsr_async` when a program uses promises) is std-only.

## Event loop

A thread-local loop with a microtask queue (promise jobs, `queueMicrotask`), a timer queue (`setTimeout`, `setInterval`) and a queue of [host tasks](#host-tasks) (completions of host operations such as `crypto.subtle.digest`). It runs every microtask before the next timer or host task, as Node.js does; `process.nextTick` callbacks run before the microtasks.

## Promises

`Promise<T>` is an `Arc<Mutex<..>>` handle (`Send + Sync`, `T: Clone + Send`) with JavaScript's states (pending, fulfilled, rejected), reaction lists and spec'd resolution:

- `await` of a native promise takes one job;
- resolving a promise with another promise takes two more (NewPromiseResolveThenableJob, then the `then`);
- `Promise.resolve(p)` returns `p`.

## Async functions

Async functions are functions returning a promise whose body is a Rust `async` block. It is polled at once, so it runs synchronously up to its first `await`, as JavaScript does; each `await` resumes it from a reaction job of the awaited promise.

- A `throw` (or a failing call) rejects its promise.
- `try`/`catch`/`finally` work across `await`.
- A body that returns promises adopts them (`return other()`), with the spec's ticks.

## Running a program

An exported function returning a promise is emitted privately; its public name is a synchronous wrapper, `pub fn f(..) -> Result<T, Error>`, that calls it and runs the event loop until no job or timer is left (as Node.js does before it exits), then returns how the promise settled. Exported async methods are wrapped the same way.

Promise jobs only run inside such a run: an async call from code that no wrapper runs panics when it first needs the loop. Runs are per thread and cannot nest, so a host can run independent programs on separate threads.

## Timers

Timers wait real (wall-clock) time and run in the order Node.js runs them. The loop keeps them as Node.js does (`lib/internal/timers.js`):

- **Delays.** A delay that is not a number from 1 to 2^31 - 1 ms becomes 1, with Node.js's warning on stderr: `TimeoutOverflowWarning` for a delay above 2^31 - 1 (each time), `TimeoutNegativeWarning` for a negative delay and `TimeoutNaNWarning` for NaN (once per process each). The warning is written on the next tick, as `process.emitWarning` writes it, with the program's name in place of `node` (`(main:1234) TimeoutOverflowWarning: 4294967296 does not fit into a 32-bit signed integer.` and `Timeout duration was set to 1.`), and without Node.js's hint about `--trace-warnings`.
- **Lists.** Timers are grouped in lists by their delay in whole milliseconds (a fractional delay is truncated, so `1.9` shares the list of `1`, and runs in the order it was set). A timer is due at the loop time it was set at plus that delay, the loop time being whole milliseconds since the loop started (libuv's `uv_now`).
- **Order.** When the loop's timers phase finds lists due, it runs them in (expiry, list creation) order; each list runs every one of its timers that is due before the next list, with the microtasks between timers. So after a long synchronous stretch, `setTimeout(x, 10)`, then 3 ms later `setTimeout(w, 9)` and `setTimeout(z, 10)`, run `x z w`, as in Node.js. A list with timers not yet due waits again.
- **Intervals.** `setInterval` runs again its delay after the loop time at which its callback started, unless the callback cleared it.

Then come the [host tasks](#host-tasks) that have finished, and the loop sleeps until the next timer is due or a host operation finishes. The program ends when no timer that keeps it running (an unref'd timer such as `AbortSignal.timeout`'s does not) and no host operation is left.

`performance.now()` and `Date.now()` read the real clocks, so they agree with the timers as in Node.js: a timer of 100 ms set when `performance.now()` is `p` runs when it is about `p + 100` (from `p + 99`, since loop times are whole milliseconds, as in Node.js).

**Virtual clock.** Converting with `--virtual-clock` (see [Configuration](../configuration.md)) runs timers on a virtual clock instead, for deterministic tests: when nothing but timers is left, the clock jumps to the next one rather than waiting, so a program never sleeps. The order is the one above with no time passing between timers, which is Node.js's order on an idle machine. `performance.now()` and `Date.now()` add the time the clock skipped. A host can also switch the clock for the runs on one thread with `__tsr_async::use_virtual_clock(true)`.

## Host tasks

Host operations ([Host APIs](host-apis.md), such as `crypto.subtle.digest`) complete as host tasks, macrotasks of this loop: when no microtask is left, timers already due run first, then the host tasks whose operations have finished, in the order the operations started (one that runs on another thread is waited for, until the next timer is due). On the virtual clock, a host operation takes no time: the clock moves to the next timer only once every host operation has finished.

## Unhandled rejections and uncaught errors

These end the process as Node.js's default (`--unhandled-rejections=throw`) does, with exit code 1:

- a promise rejected without a handler when the microtask queue has drained (after the synchronous code, after each timer and host task), before any further timer runs;
- a `setTimeout`, `setInterval` or `queueMicrotask` callback that throws, at once (later microtasks and timers do not run).

Node.js prints the throw site (file, line and a caret), a blank line, the error's `stack`, a blank line and its version (`Node.js v24.14.1`). Compiled code has no stack and no source positions, so it prints only the stack's first line, the error's `name: message` (`Error: negative -1`), to stderr. Pending timer warnings are written first, and stdout is flushed. In a test build of the generated code (`cfg(test)`, as under `cargo test`) it panics with that line instead, so a test harness reports it rather than exiting.

A panic in async code (a failed non-null assertion and the like) also ends the program rather than rejecting.

## Built-ins

- `new Promise((resolve, reject) => ..)`: the executor runs at once; a throw in it rejects. `resolve` and `reject` are called, or `resolve` is passed as the callback of `setTimeout` or `queueMicrotask` (`new Promise<void>(resolve => setTimeout(resolve, ms))`). JavaScript then calls it without an argument, so this needs a `Promise<void>`; `reject` passed that way (a rejection with `undefined`) fails at conversion. `await new Promise(resolve => setTimeout(resolve, ms));` as a statement, which the checker types `Promise<unknown>`, is a `Promise<void>` when the executor never passes `resolve` a value.
- `Promise.resolve`/`Promise.reject`, `.then`/`.catch`/`.finally`.
- `Promise.all` (over arrays, `map` results and tuples of different types), `Promise.race`, `Promise.any` (rejecting with `AggregateError: All promises were rejected`, an `Error` by `instanceof`; its `errors` list is not readable). Each subscribes to its inputs in order and settles in the same job as in Node, empty inputs included (`Promise.all([])` fulfills, `Promise.any([])` rejects, `Promise.race([])` stays pending); test/promise-combinators.test.mjs checks the interleaving with `then` chains and microtasks.
- `process.nextTick(callback, ...args)` as a statement queues an inline arrow or anonymous function. Arguments are evaluated once, from left to right, before the callback is queued. Pass them individually, as in `process.nextTick((n: number) => log.put(String(n)), 3)`. Spread arguments are unsupported. A promise executor can also use `process.nextTick(resolve, value)` with a matching value or native promise. When a job ends (the program's start, a timer callback, a host task), queued ticks run first, then every microtask, and again while those queued more ticks (Node.js's `processTicksAndRejections`). The program's start follows the kind of module its entry is. A CommonJS entry (`.cts`, a file Node.js treats as CommonJS under `module: node16`/`nodenext`, or `module: commonjs`) runs as a task, so its ticks run before its promise jobs. An ES module entry (any other) is evaluated in a promise job, so Node.js runs every promise job it queued, and those they queue, before its ticks; an exported function the program runs is called as from the entry's top level.
- `queueMicrotask(callback)` as a statement; `setTimeout(callback, delay)`, `setInterval(callback, delay)` and `setImmediate(callback)`, which return the timer's id, and `clearTimeout`/`clearInterval`/`clearImmediate` (see [Timers](host-apis.md#timers-and-performance-now)).
- `await import('./module.js')` of a literal specifier, settling after as many jobs as in Node 24 ([Dynamic import()](../modules/resolution.md#dynamic-import)).

Rejection reasons are `new Error(..)` (and the other built-in errors), caught errors and objects of classes extending `Error`; a rejection callback's parameter is a caught error.

## Async generators and for await

`async function*` functions, methods, local functions and expressions returning `AsyncGenerator<T, TReturn, TNext>`, `AsyncIterable<T>`, `AsyncIterableIterator<T>` or `AsyncIterator<T>` compile to an async generator object (`__tsr_agen`, `native/src/async_generator_runtime.rs`), which follows the specification's AsyncGenerator machinery: `next(value)`, `return(value)` and `throw(error)` queue requests and return promises of their results, which the body settles in order; `yield value` awaits the value first; `return value` awaits it; a return request awaits its value before the body carries it out through its `finally` blocks; and `await` inside the body runs on the event loop like any other. `yield*` delegates to another async iterator, forwarding each request and awaiting each result (as V8 does since ecma262 #2819, the inner returned value is not awaited again); of an array or sync iterator it goes through an async-from-sync iterator (below), which forwards `return(value)` and `throw(error)` to a generator (an array iterator has neither: `return(value)` is done at once and `throw(error)` rejects with a TypeError).

`for await (const x of source)` awaits each `next()` result of an async iterator; of an array or sync iterator (of values or of promises) it goes through an async-from-sync iterator, which awaits each value. Leaving the loop early (`break`, `return`, a throw) calls `return()` and awaits it (on a throw, a failing `return()` is ignored); a sync iterator is closed as well when one of its promises rejects. An array is copied when the loop starts, exact only while nothing can change it.

An instance of a class with `[Symbol.asyncIterator]() { return this; }` and its own `next()` (an async method, or one returning a promise of an `IteratorResult`) and, optionally, `return()` (whose parameters must be optional: the loop calls them without arguments) is an async iterator written by hand: `for await` awaits what each `next()` call returns, and awaits `return()` when it leaves early.

`for await` can also destructure array entries (`for await (const [i, value] of xs.entries())`). Both `for await` and `yield*` iterate strings by Unicode code point, so a surrogate pair stays together.

Each of these jobs is placed among other microtasks as in Node; the tests compare event-order traces with Node's.

## Captures

Async arrows and promise callbacks run later, so they own copies of the locals they use. That is exact only when nothing changes those locals:

- capturing a local that is assigned or changed in place anywhere in the function, a function value, or borrowed bytes fails at conversion;
- an async call copies an array, dictionary, Map, Set, record or typed array argument, so it must be fresh, module data or a local nothing changes (not a field read, or a parameter of a synchronous function);
- an awaited collection cannot change in place;
- an async function cannot change a parameter in place.

## Not supported

Failing at conversion: `yield*` of an iterator returning nothing in an async generator returning a value (as in generators); async iterators written by hand other than class instances iterated by `for await` (object literals, or used by `yield*` or as values); awaiting, returning or resolving with thenables that are not native promises; `Promise.allSettled`; async function values other than callbacks; and the host APIs the [host platform layer](host-apis.md) does not provide yet (`fetch`, workers, `DecompressionStream`/`CompressionStream`, streams and the like).
