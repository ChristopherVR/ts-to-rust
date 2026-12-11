---
title: Generators and iteration
parent: Language support
nav_order: 13
---

# Generators and iteration
{: .no_toc }

1. TOC
{:toc}

Generator functions, generator methods and the iteration protocol compile to Rust with JavaScript's evaluation order: a generator body runs lazily, one `yield` at a time, and a `for...of` loop that leaves early calls `return()`, which runs the generator's `finally` blocks before the loop's own code continues.

## Generator objects

A generator object, and any other iterator or iterable the program uses (`Generator<T>`, `Iterable<T>`, `IterableIterator<T>`, `Iterator<T>`), is `__tsr_gen::Gen<T>`: a shared `Arc<Mutex<..>>` handle, so copies alias one generator as in JavaScript, and it is `Send + Sync`.

The generator's body is a Rust `async` block, whose state machine is the generator's: `yield value` suspends it, and `next()` polls it once with a no-op waker (no thread and no event loop are involved). The runtime is embedded as `__tsr_gen` (`native/src/generator_runtime.rs`) when a program uses generators.

- `function*` declarations at module level, and generator methods of classes (`*walk()`, `*[Symbol.iterator]()`), returning `Generator<T>`, `Iterable<T>` or `IterableIterator<T>`.
- `yield value;` as a statement, `yield;`, `yield* iterator` (delegation: the outer generator's `return()` is forwarded to the inner one) and `yield* array`.
- `return;` ends the generator.
- A generator that throws fails the `next()` call that ran it and is done afterwards. Calling `next()` on a generator from inside its own body throws `TypeError: Generator is already running`.
- Since resuming a generator runs code that may throw, every function that calls `next()` (or iterates a generator) returns `Result`.

## for...of

`for (const x of iterator)`, with a name or a record or tuple pattern, calls `next()` until the iterator is done. When the body leaves the loop early (`break`, `return`, or a throw), the loop calls the iterator's `return()`, as JavaScript's IteratorClose does:

- a suspended generator resumes with a return completion at its `yield`: its `finally` blocks run (and may yield again, which leaves it suspended), then it is done;
- an error thrown by `return()` replaces a `break` or `return`, but a throw from the body wins over one from `return()`;
- an error from `next()` itself does not call `return()`.

A class whose `[Symbol.iterator]()` method returns an iterator (typically a generator method) can be iterated, spread and passed where an `Iterable` is expected.

## Other uses of iterators

- `[...iterator]`, `Array.from(iterator)` and `new Set(iterator)` run the iterator to its end.
- `iterator.next()` gives a result whose `done` and `value` read as in JavaScript; once TypeScript narrows the result (`if (step.done) continue;`), `value` is the yielded value. A result is an optional value in Rust (`None` once done), so `next()` of an iterator of optional values is unsupported.
- An `Iterable<T>` parameter accepts generators, arrays (an iterator over a copy of the elements, see below), and objects with a `[Symbol.iterator]()` method.
- `map.keys().next()`, `map.values().next()` and `set.values().next()` read the first entry (the eviction idiom `cache.delete(cache.keys().next().value!)`).
- `for (const [index, item] of array.entries())`, `for (const index of array.keys())` and `for (const item of array.values())` iterate arrays with their indices.

## Copies and sharing

A generator's body runs later, from `next()`, so it owns copies of what it captures, as an async function does. JavaScript shares an array, record or byte array argument with the caller, and the compiler accepts the copy only where nothing can change the original while the generator is alive:

- an argument of a generator call, or an array used where an `Iterable` is expected, must be fresh, module data, or a local the function never changes;
- a parameter of the calling function only when the iterator cannot outlive the call: the function does not return iterators, function values or promises, does not take a collection of iterators, and no closure in it uses one;
- class fields and module state cannot hold iterators;
- a generator body cannot iterate a field or module state across a `yield` (code running while the generator is suspended could change it, which JavaScript's live iteration would see); iterate a copy (`for (const c of [...this.children])`).

## Not supported

Failing at conversion: async generators and `for await`; `yield` used as a value (the value `next(value)` sends); generators returning a value (`return value;`, `Generator<T, R>`); `next(value)`, `iterator.throw()` and explicit `iterator.return()`; local generator functions and generator function expressions; iterator objects written by hand (a class with its own `next()` method used as an iterator); `entries()`, `keys()` and `values()` iterator objects outside `for...of`, other than reading a Map's or Set's first entry; and the copies described above when the original could change.
