---
title: Generators and iteration
---

# Generators and iteration


Generator functions, generator methods and the iteration protocol compile to Rust with JavaScript's evaluation order: a generator body runs lazily, one `yield` at a time, and a `for...of` loop that leaves early calls `return()`, which runs the generator's `finally` blocks before the loop's own code continues.

## Generator objects

A generator object, and any other iterator or iterable the program uses (`Generator<T, TReturn, TNext>`, `Iterable<T>`, `IterableIterator<T>`, `Iterator<T>`), is `__tsr_gen::Gen<T, R, N>`: a shared `Arc<Mutex<..>>` handle, so copies alias one generator as in JavaScript, and it is `Send + Sync`. `R` is what the generator returns and `N` what `next(value)` sends it; both default to nothing (`()`), and otherwise are optional values, since a done generator gives `undefined` and `next()` without an argument sends it.

The generator's body is a Rust `async` block, whose state machine is the generator's: `yield value` suspends it, and `next()` polls it once with a no-op waker (no thread and no event loop are involved). A suspended `yield` resumes with how the generator was resumed: the value `next(value)` sends, or a return or throw completion from `return(value)` or `throw(error)`, which the body carries out from the `yield` through its `finally` blocks. The runtime is embedded as `__tsr_gen` (`native/src/generator_runtime.rs`) when a program uses generators.

- `function*` declarations at module level, generator methods of classes (`*walk()`, `*[Symbol.iterator]()`), and generator functions written inside functions: declarations (`function* selected() { ... }`), function expressions (`const g = function* () { ... }`) and expressions called where they are written (`(function* (n: number) { yield n; })(1)`). An immediately invoked named generator expression can call itself recursively. Arguments and parameter defaults run when the generator is created. The body starts with the first `next()`. This also applies to async generators. See [Copies and sharing](#copies-and-sharing) for what they capture.
- `yield value` and `yield`, as statements or as values: with `Generator<T, TReturn, TNext>`, `const sent = yield value` is the value `next(value)` sends. Where `TNext` is `any` or `unknown` (as in an annotation that gives only `Generator<T>` or `AsyncGenerator<T>`) and the program sends a value with `next(value)` or uses the value of a `yield` in such a generator, every generator typed that way is sent dynamic values (`undefined` from a `next()` without an argument). A record sent this way must be a new object, as anywhere a record becomes a dynamic value.
- `yield* iterator` forwards the outer generator's `next(value)`, `return(value)` and `throw(error)` to the inner iterator and evaluates to what it returns. If the iterator returns nothing, `const result = yield* inner;` sets `result` to `undefined`. On normal completion the outer generator continues. An early `return(value)` carries the supplied value through the inner generator’s `finally` blocks. A bare `return;` in one of those blocks overrides the value with `undefined`. A `yield` there suspends delegation again. The inner generator can return another type (`const text: string = yield* parse();` in a generator returning a number) when the delegation is a call of a generator function or method that a `return()` passes through unchanged: no `return` or `yield` inside a `finally` block, there or in what it delegates to (arrays and strings included). It can also be sent a wider union than the outer generator (`string` to `string | number`).
- `yield* array` delegates to an array iterator. `yield* text` iterates a string by Unicode code point. Neither iterator has `return()` or `throw()`, so a return completion leaves at once and a throw fails with JavaScript's `TypeError`.
- `return value;` and `return;`: the generator's last result is `{ value, done: true }`, and later results are `{ value: undefined, done: true }`.
- A generator that throws fails the `next()` call that ran it and is done afterwards. Calling `next()` on a generator from inside its own body throws `TypeError: Generator is already running`.
- Since resuming a generator runs code that may throw, every function that calls `next()` (or iterates a generator) returns `Result`.

## The iteration protocol

- `iterator.next()` and `iterator.next(value)` give an iterator result, a `__tsr_gen::Step<T, R>` in Rust (`Yield(value)` or `Done(value)`). It reads through `done` and `value` (also destructured, `const { value, done } = it.next()`), and `console.log` shows it as `{ value, done }`. Printing one fails at conversion in a program that also writes a result literal in another property order than `value`, `done`.
- `result.done` reads as in JavaScript. `result.value` can hold different yield and return types when the compiler supports their union, such as `number | string`. Reading `it.next().value` advances the iterator once. For other combinations, narrow the result by checking `done` first.
- `iterator.return(value)` completes a suspended generator through its `finally` blocks (a `finally` block may yield, which leaves it suspended and gives `{ value, done: false }`, or return, which overrides the value); before the generator starts, or once it is done, it gives `{ value, done: true }` without running anything.
- `iterator.throw(error)` throws `error` at the `yield` the generator is suspended at, where a `catch` may handle it; before the generator starts or once it is done, it throws `error` to the caller.
- TypeScript types the value `yield` receives as `TNext`, and a done result's value as `TReturn`, but `next()` without an argument sends `undefined`, and a generator that already finished gives `undefined`. Where the type has no `undefined`, reading such a value panics (as a failed non-null assertion does) rather than continuing with a value of the wrong type.
- Passing a generator that returns or is sent values where an iterator of the same values returning nothing is expected (`Iterable<T>`) wraps it in an adapter that forwards every call to it; the adapter is another object to `===`.

## for...of

`for (const x of iterator)`, with a name or a record or tuple pattern, calls `next()` until the iterator is done. When the body leaves the loop early (`break`, `return`, or a throw), the loop calls the iterator's `return()`, as JavaScript's IteratorClose does:

- a suspended generator resumes with a return completion at its `yield`: its `finally` blocks run (and may yield again, which leaves it suspended), then it is done;
- an error thrown by `return()` replaces a `break` or `return`, but a throw from the body wins over one from `return()`;
- an error from `next()` itself does not call `return()`.

A class whose `[Symbol.iterator]()` method returns an iterator can be iterated, spread and passed where an `Iterable` is expected. The iterator is a generator (typically a generator method), or an object written by hand: an instance of a class with its own `next()` method, often the instance itself (`[Symbol.iterator]() { return this; }`).

## Iterators written by hand

An instance of a class with a `next()` method returning an `IteratorResult` is an iterator: for...of, spread, `Array.from` and `Iterable` parameters use it through an adapter generator that calls its `next()` until a result is done, and its `return()` method, if the class has one, when the loop leaves early (as IteratorClose does: not when `next()` throws or the iterator is done).

- `next()` and `return()` must be instance methods whose parameters are optional (the loop calls them without arguments).
- `next()` returns object literals `{ value, done }` (or `{ done: true }`, `{ value: undefined, done: true }`). When `done` is computed, the two properties are evaluated in source order. For example, `{ value: n++, done: n > limit }` increments the counter before testing it, including on the last call.
- Calling `next()` directly is a method call like any other, and its result reads as in [The iteration protocol](#the-iteration-protocol).

An object literal with a `next()` method and optional `return()`, `throw()` and `[Symbol.iterator]() { return this; }` methods can implement an iterator where an iterator type is expected. Its methods share state through captured locals. Each `next()` calls the method, even after a done result. With no `return()` method, a delegated return completes with the supplied value.

When a generator delegates with `yield*`, calling `generator.throw(reason)` forwards the reason to the iterator's `throw()` method. The method can take no argument or one `unknown` or `any` parameter. It can yield another value by returning `{ done: false, value }`, complete delegation by returning `{ done: true, value }`, or throw. If the method is missing, `yield*` calls `return()` if present and then throws a TypeError, unless cleanup itself throws.

For `IterableIterator<T, TReturn, TNext>`, `next()` can take one optional or defaulted parameter of type `TNext` and `return()` one of type `TReturn`. For example, use `IterableIterator<string, string, number | undefined>` with `next(n?: number)` and `return(label = "done")`. A `for...of` loop passes no arguments. A delegating generator forwards values through `yield*`. The methods cannot use `this`, and the literal cannot have other properties.

## Other uses of iterators

- `[...iterator]`, `Array.from(iterator)` and `new Set(iterator)` run the iterator to its end (they ignore what it returns).
- `const [a, b] = iterator` takes the values the pattern needs and then calls `return()`, unless the iterator was done first; a rest element takes them all. A default in such a pattern must not call or change anything, since JavaScript evaluates it between two steps.
- `Array.from(iterator, mapper)` calls the mapper with each yielded value and its zero-based index before requesting the next value. A throwing mapper closes the iterator, including a generator's `finally` blocks. An error thrown by `next()` propagates without calling `return()`.
- An `Iterable<T>` parameter accepts generators, arrays, Maps, Sets and objects with a `[Symbol.iterator]()` method. Each iteration of it starts from the beginning, as in JavaScript: an array, Map or Set gives a new iterator (over a copy where nothing changes the collection, else reading it live), and an object's `[Symbol.iterator]()` is called each time. A generator or other iterator passed as an `Iterable<T>` is its own iterator.
- `map[Symbol.iterator]()`, `yield* map` and `for await (const pair of map)` iterate key-value pairs. The same operations on a Set iterate its values.
- `map.keys().next()`, `map.values().next()` and `set.values().next()` read the first entry (the eviction idiom `cache.delete(cache.keys().next().value!)`).
- [`URLSearchParams`](host-apis.md#urls-url-urlsearchparams-and-nodeurl) iterators read the current list by position. An alias advances the same iterator. Even after `next()` reports `done`, appending another pair can make a later `next()` return a value, as in Node.js 24.
- `array.values()`, `array.keys()`, `map.keys()`, `map.values()` and `set.values()` as iterator objects (`const it = map.keys()`), and `entries()` of arrays, Maps and Sets (`[index, element]`, `[key, value]` and `[value, value]` tuples), iterate a copy of the values where nothing can change the collection. A Map, Set or array that changes becomes a [shared handle](sharing.md), and its iterators read it live as JavaScript's do (entries added are visited, deleted ones are not), except `keys()` and `entries()` of an array and iterators over a Map or Set that holds arrays, dictionaries, Maps, Sets or functions, which fail at conversion.
- `for (const [index, item] of array.entries())`, `for (const index of array.keys())` and `for (const item of array.values())` iterate arrays with their indices.
- A collection iterator has no `return()` method. If a `for...of` or `for await` loop breaks, using that same iterator again starts at the next element. A `for await` loop that encounters a rejected promise also leaves later elements available.

## Parameters

A generator function, module-level or written inside a function, may destructure its parameters and give them defaults. The call unpacks and defaults them before the generator exists, as JavaScript does: a default's effects happen at the call, not at the first `next()`, and the generator owns what the parameters bind.

## Copies and sharing

A generator's body runs later, from `next()`, so it owns copies of what it captures, as an async function does. JavaScript shares an array, record or byte array argument with the caller, and the compiler takes a copy only where nothing can change the original while the generator is alive:

- an argument of a generator call, or an array used where an `Iterable` is expected, is copied when it is fresh, module data, or a local the function never changes. One that changes (a local the function changes in place, or a parameter its caller may change after the generator escapes) becomes a [shared handle](sharing.md), as JavaScript shares it: the generator, and every iteration of the `Iterable`, reads it live, also its `values()` iterator. A record whose fields change is one object already;
- a generator function written inside a function owns copies of the locals it captures, taken when it is called: a local it changes, or one changed after it is written, is shared with it instead (a cell, see [Functions](functions.md#shared-cells)); a captured array, record or other collection that changes, or a captured parameter its caller may still change, becomes a shared handle, which the body's `for...of` loops read live and `yield*` reads live too; captured byte arrays make the program's byte arrays shared handles;
- a parameter of the calling function is copied only when the iterator cannot outlive the call: the function does not return iterators, function values or promises, does not take a collection of iterators, and no closure in it uses one; and, when the program has class fields or module state that can hold iterators (fields and module state can: a generator object is shared, like a class instance), the function does not pass an iterator to a call, assign one, or put one in an object or array literal. Otherwise it is shared as above;
- a generator's `for...of` over a field or module state that yields inside the loop reads it live, as JavaScript does: the collection becomes a shared handle, so changes made while the generator is suspended are seen.

A generator object a class field holds can be part of a reference cycle through the values its body captured (`this.walker = this.walk()`); the cycle collector reclaims it when nothing else reaches it, even while the body is suspended. A copy the body iterates across a `yield`, like any local of a suspended body, counts as held from outside, so `for (const c of [...this.children])` keeps the children alive until the generator finishes; reading `this.children[i]` by index keeps nothing (see [Classes](classes.md#reference-cycles)).

## Not supported

Async generators and `for await` are described with [async functions](async.md). Failing at conversion: `yield` used as a value, and `next(value)`, where `TNext` is `undefined`, `void` or `never`, or the generator is typed `Iterator<T>`, `Iterable<T>` or `IterableIterator<T>`, which send nothing (declare `Generator<T, TReturn, TNext>`); delegating to an iterator with other sent types than a wider union, or returning another type from anything but a call of a generator function that cannot override or suspend a `return()`; iterator object literals with other properties, methods using `this` or taking more than one parameter, or where no iterator type is expected; `next()` or `return()` methods of classes with required parameters; and copies of the collections described above that could change and cannot be shared (module data, a field, or a collection of a kind shared handles do not support).
