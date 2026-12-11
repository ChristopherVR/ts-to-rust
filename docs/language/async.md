---
title: Async functions and promises
---

# Async functions and promises

Async functions, async methods and async arrows passed as callbacks compile to Rust, with the exact job ordering of Node.js. The runtime (`native/src/async_runtime.rs`, embedded in the generated module as `__tsr_async` when a program uses promises) is std-only.

## Event loop

A thread-local loop with a microtask queue (promise jobs, `queueMicrotask`), a timer queue (`setTimeout`, `setInterval`) and a queue of [host tasks](#host-tasks) (completions of host operations such as `crypto.subtle.digest`). It runs every microtask before the next timer or host task, as Node.js does.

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

Delays use a virtual clock: when only timers are left, the clock jumps to the earliest one. Timers run in (due time, creation order) order, with Node's delay coercion (anything outside 1..2^31-1 ms becomes 1), so programs are deterministic and never sleep.

## Host tasks

Host operations ([Host APIs](host-apis.md), such as `crypto.subtle.digest`) complete as host tasks, macrotasks of this loop: when no microtask is left, timers already due run first, then host tasks in the order their operations started (waiting for one that runs on another thread to finish), and only then does the virtual clock move to the next timer.

## Unhandled rejections and uncaught errors

These end the program as Node.js's default does:

- a promise rejected without a handler after the microtasks drain panics with `Uncaught (in promise) <error>`;
- a `setTimeout`, `setInterval` or `queueMicrotask` callback that throws panics with `Uncaught <error>`;
- a panic in async code (a failed non-null assertion and the like) also ends the program rather than rejecting.

## Built-ins

- `new Promise((resolve, reject) => ..)`: the executor runs at once; a throw in it rejects. `resolve` and `reject` are called, or `resolve` is passed as the callback of `setTimeout` or `queueMicrotask` (`new Promise<void>(resolve => setTimeout(resolve, ms))`). JavaScript then calls it without an argument, so this needs a `Promise<void>`; `reject` passed that way (a rejection with `undefined`) fails at conversion. `await new Promise(resolve => setTimeout(resolve, ms));` as a statement, which the checker types `Promise<unknown>`, is a `Promise<void>` when the executor never passes `resolve` a value.
- `Promise.resolve`/`Promise.reject`, `.then`/`.catch`/`.finally`.
- `Promise.all` (over arrays, `map` results and tuples of different types), `Promise.race`, `Promise.any` (rejecting with `AggregateError: All promises were rejected`).
- `queueMicrotask(callback)` as a statement; `setTimeout(callback, delay)`, `setInterval(callback, delay)` and `setImmediate(callback)`, which return the timer's id, and `clearTimeout`/`clearInterval`/`clearImmediate` (see [Timers](host-apis.md#timers-and-performance-now)).
- `await import('./module.js')` of a literal specifier, settling after as many jobs as in Node 24 ([Dynamic import()](../modules/resolution.md#dynamic-import)).

Rejection reasons are `new Error(..)` (and the other built-in errors), caught errors and objects of classes extending `Error`; a rejection callback's parameter is a caught error.

## Async generators and for await

`async function*` functions, methods, local functions and expressions returning `AsyncGenerator<T, TReturn, TNext>`, `AsyncIterable<T>`, `AsyncIterableIterator<T>` or `AsyncIterator<T>` compile to an async generator object (`__tsr_agen`, `native/src/async_generator_runtime.rs`), which follows the specification's AsyncGenerator machinery: `next(value)`, `return(value)` and `throw(error)` queue requests and return promises of their results, which the body settles in order; `yield value` awaits the value first; `return value` awaits it; a return request awaits its value before the body carries it out through its `finally` blocks; and `await` inside the body runs on the event loop like any other. `yield*` delegates to another async iterator, forwarding each request and awaiting each result (as V8 does since ecma262 #2819, the inner returned value is not awaited again); of an array or sync iterator it goes through an async-from-sync iterator (below), which forwards `return(value)` and `throw(error)` to a generator (an array iterator has neither: `return(value)` is done at once and `throw(error)` rejects with a TypeError).

`for await (const x of source)` awaits each `next()` result of an async iterator; of an array or sync iterator (of values or of promises) it goes through an async-from-sync iterator, which awaits each value. Leaving the loop early (`break`, `return`, a throw) calls `return()` and awaits it (on a throw, a failing `return()` is ignored); a sync iterator is closed as well when one of its promises rejects. An array is copied when the loop starts, exact only while nothing can change it.

An instance of a class with `[Symbol.asyncIterator]() { return this; }` and its own `next()` (an async method, or one returning a promise of an `IteratorResult`) and, optionally, `return()` (whose parameters must be optional: the loop calls them without arguments) is an async iterator written by hand: `for await` awaits what each `next()` call returns, and awaits `return()` when it leaves early.

Each of these jobs is placed among other microtasks as in Node; the tests compare event-order traces with Node's.

## Captures

Async arrows and promise callbacks run later, so they own copies of the locals they use. That is exact only when nothing changes those locals:

- capturing a local that is assigned or changed in place anywhere in the function, a function value, or borrowed bytes fails at conversion;
- an async call copies an array, dictionary, Map, Set, record or typed array argument, so it must be fresh, module data or a local nothing changes (not a field read, or a parameter of a synchronous function);
- an awaited collection cannot change in place;
- an async function cannot change a parameter in place.

## Not supported

Failing at conversion: `yield*` of an iterator returning nothing in an async generator returning a value (as in generators); async iterators written by hand other than class instances iterated by `for await` (object literals, or used by `yield*` or as values); `entries()` in `for await`; awaiting, returning or resolving with thenables that are not native promises; `Promise.allSettled`; async function values other than callbacks; `process.nextTick`; and the host APIs the [host platform layer](host-apis.md) does not provide yet (`fetch`, workers, `DecompressionStream`/`CompressionStream`, streams and the like).
