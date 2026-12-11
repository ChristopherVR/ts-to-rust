---
title: Module data and state
---

# Module data and state

## Exports

- Exported number/boolean constants and named functions or module-level `const` arrows with explicit parameter and return types.
- Constant initializers can use checked constants and finite numeric arithmetic directly; anything else is computed at compile time (below).
- A module that only declares, imports and re-exports types (interfaces, type aliases, `export type { ... }`) has no run-time part: TypeScript erases it, and it compiles to an empty Rust module. Any other module must export at least one supported item.
- Default imports and exports are not supported yet.

## Module data computed at compile time

Module data the compiled code cannot build exactly (for example `Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32))`, which needs V8's `sin`), and scalar constants computed by calls, are computed at compile time (`src/const-eval.mjs`):

- The compiled modules load in a fresh, deterministic V8 context: only ECMAScript built-ins, without `Math.random`, `Date`, `Intl`, `Promise`, `console`, locale methods or `WebAssembly`, no I/O, and a time budget.
- The constant's final value becomes a literal: numbers, strings, booleans, `bigint` within `i128`, arrays, tuples, records and typed arrays.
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

JavaScript module state is one shared global, so a module-level `let` of a number, boolean, string, record, class handle or optional of these, and a `const` typed array (`const W = new Uint32Array(80)`) that function code writes into, lower to a private `static` cell (`LazyLock<Static<T>>`, a `Send + Sync` `RwLock` cell of the class runtime).

As with object fields, a lock is held only while one value is read or written: operands, indexes and values are evaluated into temporaries first, so no lock is held across a call or across another access to the same state, and re-entrant code cannot deadlock (`count = count + reset()` reads the old value first, as JavaScript does).

Supported:

- reads (a scalar copy, or one element or the `length` of a typed array);
- `x = v`, compound assignments, `x++`/`x--` statements;
- `table[i] = v` with the element type's wrapping;
- initial values from the initializer or from top-level code run at compile time.

TypeScript's narrowing of such a binding is not trusted (a call may change it).

### Module-level collections

A module-level `const` array, `Map`, `Set` or dictionary (`Record<string, T>`) initialized with a literal or `new Map(...)`/`new Set(...)` that function code changes in place (`const events: string[] = []` that functions push to, a `Map` cache) is module state too: a private static cell shared by every function, as JavaScript shares the one object.

- Changes: `push`, `Map.set`, `Set.add`, `delete` (also as a value), `clear`, `dict[key] = value` and `delete dict[key]`. Each takes the lock once, after its arguments are evaluated, so `cache.set(k, compute(k))` may itself fill the cache (as in JavaScript, the outer write lands last).
- Reads take the lock briefly: `length`, `size`, `get`, `has`, element reads, `join`, `includes`/`indexOf`, `Object.keys` read in place; other reads (`for...of`, `map`, `filter`, spreading, passing it to a function) copy it. As with collections in class fields, a copy is only exact while nothing changes the state, so a read fails at conversion when the surrounding statement may change it, directly or through any function it calls (`for (const e of events) log(e)` where `log` pushes), or when the statement awaits (other code may run meanwhile).
- Fail at conversion: other in-place methods (`sort`, `reverse`, `splice`, `pop`, ...), element writes into an array, reassigning the binding, returning it or storing it in another value (JavaScript would share it; return or store a copy such as `[...events]`), aliasing it in a local, exporting it, and elements that are function values.

Fail at conversion: exported `let` bindings (live bindings), collections held in a `let` (a copy would not be shared), reading a typed array state other than by element or length, in-place methods (`fill`, `set`) and compound element assignments on it, and module initializers that read the state or call a function that may reach it (module data is built lazily, JavaScript builds it at load). A function the initializer only stores (`{ sha1, md5 }` of module functions, an arrow in a table) does not run while the data is built, so it may use module state.

Static class fields are lazily initialized shared cells too (see [Classes](classes.md)).
