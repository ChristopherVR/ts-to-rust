---
title: Module data and state
---

# Module data and state

## Exports

- Exported number/boolean constants and named functions or module-level `const` arrows with explicit parameter and return types.
- Constant initializers can use checked constants and finite numeric arithmetic directly; anything else is computed at compile time (below). A constant may be `undefined` or `null`, also with a wider type (`const fallback: string | undefined = undefined;`, `const port: number | null = 80`).
- A module that only declares, imports and re-exports types (interfaces, type aliases, `export type { ... }`) has no run-time part: TypeScript erases it, and it compiles to an empty Rust module. Any other module must export at least one supported item.
- Default exports of declarations, names and expressions (an expression is a module constant named `default`); see [Default exports](../modules/resolution.md#default-exports).

## Module code that runs in `init()`

Module code runs as the modules load: top-level statements, variable initializers, static fields and static blocks. Where that code does something that cannot be computed while converting, the compiled program runs it itself, in a generated [`init()`](../generated-code.md#module-code-and-init):

- it uses a host API (`console`, `process`, `URL`, `node:fs`, `fetch`, ...), reads the clock or a random number, or throws;
- it only does so because compile-time evaluation cannot run it (a closure made by a factory, functions stored at load, an asynchronous step compile-time evaluation cannot take).

```ts
import { readFileSync } from 'node:fs';

const started = Date.now();
const config = JSON.parse(readFileSync('config.json', 'utf8')) as { name: string };
const handlers: Array<(x: number) => number> = [x => x + 1];
console.log('loaded', config.name);

export function run(): number {
  return handlers.reduce((value, handler) => handler(value), started);
}
```

- The code of all modules runs once, in Node.js's order: each module after the modules it imports, depth first in import order, statement by statement. A CommonJS module runs what it requires where the `require` stands.
- Every export runs `init()` first, so nothing is used before it is set. A module binding is set where its declaration stands.
- An error thrown at load fails `init()` and every export with that error ([Module code that fails](#module-code-that-fails)).
- Top-level `await` (also on file I/O, `fetch` and timers) runs the event loop inside `init()` until the module code finishes.
- Programs that do not need any of this have the same output as before: no `init()`.
- A module the program only takes types from (`import type { Allocator }`, or an import whose names no code uses as values) does not run in Node.js, but a caller that has an `Allocator` has loaded it. Its code runs in `init()` after the program's own, provided it only computes data of its own: conversion fails if it uses a host API, reads the clock or may change data of a module that runs.
- Code of a module only `import()` loads runs when Node.js runs it: once, after the modules it imports, when the first `import()` that loads it has its graph ([Dynamic import()](../modules/resolution.md#dynamic-import)). What it throws rejects that `import()` and every later one. Work it leaves pending runs with the program's other work. Code that nothing outside can see runs first in `init()` instead: it uses no host API, clock or random number, does not throw, and uses no state of a module something else loads. A constant nothing in the program changes is no such state where that module, too, is one only `import()` loads: a primitive, a function, or an array, `Map`, `Set`, typed array or object whose every use only reads it (`KINDS.get(name)`, `[...KINDS.keys()]`, `LIMITS.depth`) or hands it on as a `ReadonlyMap`, `ReadonlySet` or `readonly` array. What a function uses counts only if the code may call it while the module loads, not where it only makes it (`new Map([['sha1', verifier('sha1')]])`). That is so for the tables of most [packages compiled from JavaScript](../modules/javascript-packages.md).

These fail at conversion:

- In a program with exports, work the module code leaves pending when it has finished: a promise nothing awaits (one kept in a `const` and awaited by a later statement of the module, directly or through `Promise.all`, counts as awaited), a timer that no awaited promise settles from, `setInterval`, `queueMicrotask`, `process.nextTick`, a callback of a host operation and `Promise.race` or `Promise.any`. Node.js runs such work after the code that imports the module, which `init()` cannot do. A function the module code only makes (a listener it registers, a method of an object a factory returns, a stored callback) does not count until module code may call it: calling a function value the compiler cannot identify counts as calling all of them (`src/made-functions.mjs`). A program with no exports (a script) may leave anything pending: `init()` runs the event loop until nothing is left, as `node` does.
- Code that may use a binding before its declaration has run, and a `let` without a value that code may read before it is first assigned.
- A module that does not import a module with a top-level `await` evaluated before it, and has code to run (Node.js runs it while the other waits).
- CommonJS code that only `import()` loads and that something outside it can see. (The ES modules loaded with it are not affected.)
- A CommonJS module running code before a `require`, `using` at module level, and top-level `await` on `wasm32`.

### Module code that fails

`init()` runs what Node.js runs between the error and the end of its process, and nothing more, then returns the error:

- A CommonJS entry module: nothing queued runs.
- An ES module entry: only the promise jobs (and `queueMicrotask` callbacks) Node.js runs before it reports the error, a few turns of the queue after the module threw. `process.nextTick` callbacks, timers, immediates and I/O callbacks do not run. A rejected top-level `await` is the same; where a timer rejected it, the `process.nextTick` callbacks queued in that timer run first, as in Node.js.
- [`'exit'`](host-apis.md#exit-events) listeners run with status 1, and what they queue does not run; `'beforeExit'` listeners do not run. [`process.exitCode`](host-apis.md#process) becomes 1, which an `'exit'` listener may change.
- An [`'uncaughtException'`](host-apis.md#errors-nothing-else-handles) listener takes the error, and the work goes on as in Node.js.

The host gets the error where Node.js prints it and exits with status 1 (or `process.exitCode`), so end `main` the same way:

```rust
if let Err(error) = generated::init() {
    eprintln!("{error}");
    std::process::exit(1); // generated::__tsr_host_process::exit_status() where the module has it
}
```

A binding of the failed module is not to be read: in Node.js nothing can import it. An exported `static` or getter of a binding the load did not assign panics.

A top-level `await` that nothing ever settles ends the process as Node.js does: after `'beforeExit'` (whose listeners may still settle it), `init()` writes `Warning: Detected unsettled top-level await` to standard error (without the source position Node.js shows), sets `process.exitCode` to 13, emits `'exit'` and exits. With a `process.exitCode` the program set, it exits with that code without the warning.

## Module data computed at compile time

Module data the compiled code cannot build exactly (for example `Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32))`, which needs V8's `sin`), and scalar constants computed by calls, are computed at compile time (`src/const-eval.mjs`):

- The compiled modules load in a fresh, deterministic V8 context: only ECMAScript built-ins, without `Math.random`, `Date`, `Intl`, `console`, locale methods or `WebAssembly`, no I/O, and a time budget. Only graphs with [top-level await](../modules/resolution.md#top-level-await) expose the `Promise` global and drain a private job queue.
- The constant's final value becomes a literal: numbers, strings, booleans, `bigint`s of any size, arrays, tuples, records and typed arrays.
- Top-level `for`, `for...of`, `while`, `if`, block and expression statements that fill module data (`const T = new Uint32Array(256); for (...) T[i] = ...;`) run there too, and every data constant then takes its value from that run.
- A constant that is not plain data, or loading that fails, fails at conversion.
- `const LOCAL = table.TABLE` names other module data.
- Data initializers may use template strings, regular expression literals and the string methods `replace`, `replaceAll`, `repeat`, `padStart`, `padEnd`, `trim`, `substring` and the like over other data; exported constants are read from the module's exports.
- `new Map(pairs)` in module data may use `map`, `filter`, `flatMap` and similar array and string methods over other data. Module data may spread dictionaries.

Module data is built lazily, on first use (JavaScript builds it at load); module-level data that calls a fallible function panics on error.

::: warning
The compile-time context is a determinism measure, not a security boundary (Node's `vm` module does not isolate untrusted code). Compile only sources you trust, as you would when running their build scripts.
:::

## Mutable module state

JavaScript module state is one shared global, so a module-level `let` of a number, boolean, string, `bigint`, record, class handle, function value (an owned function value, replaced as a whole), array, `Map`, `Set`, dictionary or optional of these, and a `const` typed array (`const W = new Uint32Array(80)`) that function code writes into, lower to a private `static` cell (`LazyLock<Static<T>>`, a `Send + Sync` `RwLock` cell of the class runtime).

As with object fields, a lock is held only while one value is read or written: operands, indexes and values are evaluated into temporaries first, so no lock is held across a call or across another access to the same state, and re-entrant code cannot deadlock (`count = count + reset()` reads the old value first, as JavaScript does).

Supported:

- reads (a scalar copy, or one element or the `length` of a typed array);
- assignments to numbers, strings and booleans as expressions or statements, including numeric compound assignments, string `+=` and numeric prefix and postfix updates;
- numeric typed array element assignments, compound assignments and prefix and postfix updates. The index runs once. A compound assignment reads the old value before evaluating the right side. Postfix updates return the old number. Other writes return the new number before the element type wraps or rounds it. Out-of-range writes leave the array unchanged;
- initial values from the initializer or from top-level code run at compile time. Top-level code can assign module-level `let`s, also by destructuring (`[a, b] = [b, a];`, `({ x, y } = point);`), and a `let` without an initializer that top-level code assigns starts with the value that run leaves;
- module-level `var`, which is a `let` (a `const` when nothing assigns it again), and `let` or `var` patterns (`let [a, b] = pair;`), whose names are module state. A `var` declared twice, or declared inside a top-level statement (a loop) and used outside it, fails at conversion.

TypeScript's narrowing of such a binding is not trusted (a call may change it).

### Module-level collections

A module-level `const` array, `Map`, `Set` or dictionary (`Record<string, T>`) initialized with a literal or `new Map(...)`/`new Set(...)` that function code changes in place (`const events: string[] = []` that functions push to, a `Map` cache) is module state too: a private static cell shared by every function, as JavaScript shares the one object.

- On a module-level `const` array, `push` and `unshift` accept spread arguments and return the new length. All arguments are evaluated before the array changes, even when an argument spreads the array itself. `pop` and `shift` return the removed item or `undefined`, and `splice` returns the removed items. The compiler also supports `fill`, `copyWithin`, `reverse` and `sort` as statements. A comparator can change the array while sorting a snapshot. If it throws, its changes remain and the sort skips the write back.
- An ordinary module array whose binding never changes supports indexed replacement and appending at `xs.length`. Number elements also support compound assignments and prefix and postfix updates. Assignment expressions can return numbers, strings or booleans. As for [local arrays](arrays.md), writing beyond the end or at an invalid index panics. The compiler rejects these writes inside a `try` block with a `catch`.
- Other changes include `Map.set`, `Set.add`, `delete` (also as a value), `clear`, `dict[key] = value` and `delete dict[key]`. Each takes the lock once, after its arguments are evaluated, so `cache.set(k, compute(k))` may itself fill the cache (as in JavaScript, the outer write lands last).
- Reads take the lock briefly: `length`, `size`, `get`, `has`, element reads, `join`, `includes`/`indexOf`, `Object.keys` read in place; other reads (`for...of`, `map`, `filter`, spreading, passing it to a function) copy it. As with collections in class fields, a copy is only exact while nothing changes the state, so a read fails at conversion when the surrounding statement may change it, directly or through any function it calls (`for (const e of events) log(e)` where `log` pushes), or when the statement awaits (other code may run meanwhile).
- For collections held in static cells, the compiler rejects sharing a collection by returning it, storing it in another value, aliasing it in a local or exporting it. To return a copy, use `[...events]`. When something else changes the collection, its kind is [shared](sharing.md) instead and all of these work: passing it to a function that changes its parameter (`add(events)`), and changing an element or field bound by a loop or a pattern (`for (const row of rows) row.push(0)`, `const { items } = state; items.push(1)`). Arrays of function values are unsupported here.

A `let` holding a whole collection (`let names: Set<string> | undefined`) is assigned as a whole (`names = new Set(...)`) or set once with `names ??= new Set(...)` (also as an expression, `return (names ??= new Set(...))`); reads copy it out, checked like reads of a collection field, and a read TypeScript narrows to the defined collection asserts it is present. Such a collection can be returned only as a read-only type (`ReadonlySet`, `ReadonlyMap`, `readonly T[]`) when nothing changes it in place, since neither side can then observe the copy.

Module constants may hold function values: `export const twice = double` (another name for a module function, compiled as a function with the same body), and records or dictionaries of functions with shorthand properties (`{ double, triple }`). A constant can also hold the function a call returns (`const isOdd = not(isEven)`, `const inc = curry(add)(1)`); it is made once, can be called and passed as a callback, and functions it closes over must not change module state the compiler cannot compute.

An exported `let` (also a `var`, or an exported collection or record that code changes) is read in Rust through a getter of the export's name (`export let count = 0;` is `pub fn count() -> f64`), which returns a copy of what the binding holds at the call; Rust code cannot assign it, as an importer cannot. `export =` of a `let`, an exported destructured `let` that changes and an exported collection of function values that changes fail.

The compiler rejects returning a `let` collection that is changed in place or as a mutable type (a copy would not be shared), and copying out a typed array held in a static cell. Module data is built lazily in Rust and at load time in JavaScript, so whatever loading may change starts with what loading leaves (below). ### Code that changes state while loading

(This section is about programs without [`init()`](#module-code-that-runs-in-init), where module code runs as it stands.) A module initializer, static field initializer or top-level statement may change module state, static fields or module data: a constructor that numbers its instances (`const first = new Item()`), a function that fills a registry (`const id = register('a')`). The compiler follows what such code may reach, through calls, constructors, methods (also those a call through an interface or a base class may run), getters and stored function values, and gives everything it may change, and whatever is computed from state, the value compile-time evaluation leaves: state starts with it, and `new Item()` in a function goes on from there. That value must be plain data or objects the compiler can rebuild; state holding functions that loading changes fails at conversion (`... could not be computed at compile time`). So does a call to an async function while the modules load, outside a graph with [top-level await](../modules/resolution.md#top-level-await), since what follows its first `await` runs after the modules load, and initialization of a module that `import()` loads that changes state of a module loaded before it.

An initializer that reads a [shared](sharing.md) collection the program changes (`const copy = [...list, 2]`) takes its value from evaluating the modules while converting; it fails at conversion when that value cannot be rebuilt, and so does an initializer that changes another collection of module data.

Static class fields are lazily initialized shared cells too (see [Classes](classes.md)).
