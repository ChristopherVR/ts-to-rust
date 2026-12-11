---
title: Async functions and promises
parent: Language support
nav_order: 11
---

# Async functions and promises
{: .no_toc }

1. TOC
{:toc}

Async functions, async methods and async arrows passed as callbacks compile to Rust, with the exact job ordering of Node.js. The runtime (`native/src/async_runtime.rs`, embedded in the generated module as `__tsr_async` when a program uses promises) is std-only.

## Event loop

A thread-local loop with a microtask queue (promise jobs, `queueMicrotask`) and a timer queue (`setTimeout`). It runs every microtask before the next timer, as Node.js does.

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

Delays use a virtual clock: when only timers are left, the clock jumps to the earliest one. Timers run in (due time, creation order) order, with Node's delay coercion (anything outside 1..2^31-1 ms becomes 1), so programs are deterministic and never sleep. Host operations (a later milestone) can complete as further macrotasks on this loop.

## Unhandled rejections and uncaught errors

These end the program as Node.js's default does:

- a promise rejected without a handler after the microtasks drain panics with `Uncaught (in promise) <error>`;
- a `setTimeout` or `queueMicrotask` callback that throws panics with `Uncaught <error>`;
- a panic in async code (a failed non-null assertion and the like) also ends the program rather than rejecting.

## Built-ins

- `new Promise((resolve, reject) => ..)`: the executor runs at once; a throw in it rejects.
- `Promise.resolve`/`Promise.reject`, `.then`/`.catch`/`.finally`.
- `Promise.all` (over arrays, `map` results and tuples of different types), `Promise.race`, `Promise.any` (rejecting with `AggregateError: All promises were rejected`).
- `queueMicrotask` and `setTimeout(callback, delay)` as statements.

Rejection reasons are `new Error(..)` (and the other built-in errors), caught errors and objects of classes extending `Error`; a rejection callback's parameter is a caught error.

## Captures

Async arrows and promise callbacks run later, so they own copies of the locals they use. That is exact only when nothing changes those locals:

- capturing a local that is assigned or changed in place anywhere in the function, a function value, or borrowed bytes fails at conversion;
- an async call copies an array, dictionary, Map, Set or record argument, so it must be fresh, module data or a local nothing changes (not a field read, or a parameter of a synchronous function);
- an awaited collection cannot change in place;
- an async function cannot change a parameter in place.

## Not supported

Failing at conversion: async generators and `for await`; awaiting, returning or resolving with thenables that are not native promises; `Promise.allSettled`; async function values other than callbacks; `setInterval`, `clearTimeout`, `setImmediate` and `process.nextTick`; and everything that needs the host platform layer (`fetch`, workers, `DecompressionStream`/`CompressionStream`, `crypto.subtle`, streams and the like), which is a later milestone.
