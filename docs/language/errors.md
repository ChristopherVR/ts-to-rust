---
title: Errors and exceptions
---

# Errors and exceptions

## `throw`

- `throw new Error(message, { cause })` and the other built-in error constructors (including `AggregateError`) make the function return Rust `Result<T, Error>`, where the error's `Display` matches `Error.prototype.toString`. Callers propagate the error with `?`. `e.cause` returns the attached cause (or `undefined` when absent), and `e.errors` returns an `AggregateError`'s error array.

- Classes extending `Error` can be thrown too (see [Classes](classes.md#error-classes)).
- You can throw plain data objects and arrays. A local literal and its caught value share identity. Mutating a property through either reference changes what the other sees, even after a rethrow.
- You can throw a string, number, boolean, bigint, symbol, `null` or `undefined`. The value keeps its type through function calls, rethrows and `finally`. In an async function it becomes the [promise rejection reason](async.md#rejection-reasons).
- You can throw or reject with an object of a class that does not extend `Error` (see [Class instances and functions](#class-instances-and-functions)), and with a function.
- Module-level data that calls a fallible function panics on error, and data is initialized lazily on first use.
- A function typed `never` returns `Result<Infallible, _>`; see [Functions](functions.md#never).

## `try`, `catch` and `finally`

`try`/`catch`/`finally` (also `catch` without a binding and `try`/`finally`), nested, in loops, closures, callbacks and methods, follow JavaScript completion semantics.

- A `try` block is a labeled Rust block: a failing call or `throw` inside it leaves the block with the error (through the `__tsr_catch!` macro in place of `?`), and the catch clause runs on it.
- Without `finally`, `return`, `break` and `continue` leave the block directly. With one, they record a completion, the `finally` block runs, and the completion is replayed after it, while a `return`, `throw`, `break` or `continue` in the `finally` block overrides it.
- A function whose every failure is caught no longer returns `Result`: fallibility is computed per `try` block in the same fixpoint as functions and closures.
- `try`/`catch`/`finally` work across `await` in async functions.
- An empty `catch {}` discards the error. Changes made before the throw remain visible and execution continues after the handler.

### The catch binding

The catch binding (`unknown` or `any`) supports:

- `e.message`, `e.name` and data properties such as `e.detail` and `e[0]` on thrown data, including reads through a record or array assertion
- `Array.isArray(e)` and `JSON.stringify(e)` for data
- `String(e)`, template and `+` conversion (`Error.prototype.toString`);
- assertions to `Error` such as `(e as Error).message`;
- `typeof e`, strict equality with a primitive, [loose equality](dynamic-values.md#narrowing) with a dynamic value, string, number, boolean, `null` or `undefined`, and operations on strings, numbers, booleans, bigints or symbols after a `typeof` check;
- `e instanceof Error` (false for a primitive), `Error.isError(e)`, `e instanceof TypeError` and the other built-in error constructors;
- `e instanceof C` for classes extending `Error`, narrowing `e` to the thrown object, so its fields and methods can be used;
- `e instanceof C` for other classes, narrowing `e` to the thrown object in the same way, and `e === object` for a class instance;
- `throw e`, which rethrows the same error.

Check `e instanceof Error` before reading its fields if the code can throw a primitive. Name and message are read from the thrown object, so changes after the throw are seen.

```ts
function describe(n: number): string {
  try {
    if (n < 0) throw n;
    return 'ok';
  } catch (e) {
    if (typeof e === 'number') return 'negative ' + Math.abs(e);
    throw e;
  }
}
```

### Class instances and functions

`throw new HttpFailure(404, 'missing')`, `Promise.reject(new Refusal(code))` and a rejection from an `async` function or a promise executor keep the object itself as the reason. A catch clause sees the same object: `e instanceof HttpFailure` narrows `e` to it, its fields and methods work, and changes made through `e` show through every other reference. `typeof e` is `"object"`, `e instanceof Error` and `Error.isError(e)` are false, `===` compares identity, `throw e` rethrows the same object, and `String(e)` is `"[object Object]"`.

```ts
class HttpFailure {
  constructor(public status: number, public detail: string) {}
}

function load(path: string): string {
  try {
    return fetchPage(path);
  } catch (e) {
    if (e instanceof HttpFailure) return `failed with ${e.status}`;
    throw e;
  }
}
```

A thrown function keeps its identity through rethrows and `finally`; `typeof e` is `"function"`, and `e instanceof Error` is false.

When nothing catches one of these values, the program prints `[object Object]` or `[Function]`. Node.js prints the inspected value instead (see [unhandled rejections](async.md#unhandled-rejections-and-uncaught-errors)).

Some reads of a caught value that is not narrowed fail at conversion once the program throws or rejects with one of these values. A catch clause can come before the throw it catches, so this applies to every catch clause in the program.

- If the program throws class instances, reading the value's properties fails: `e.detail`, `(e as { code: number }).code` or `JSON.stringify(e)`. Reading `message` or `name` through `as Error` also fails. So does reading either on an `any` value when a thrown class declares a member with that name. Narrow first with `instanceof Error` or `instanceof C`.
- If the program throws functions, converting the value to a string fails (`String(e)`, a template or `+`), because JavaScript would give the function's source text. Comparing two caught values also fails, because each use of a module function as a value makes a new function value. So does comparing a caught value with a function.
- A class that defines `toString`, `valueOf`, `[Symbol.toPrimitive]` or `[Symbol.toStringTag]` cannot be thrown, because `String(e)` would not call it.
- A program that uses [interop packages](../modules/interop.md) cannot throw class instances or functions, because the package could not see their class or prototype.

## Built-in RangeErrors

In a program without a `try` statement or async code, nothing can catch a `RangeError` from a built-in operation (such as `repeat` with a negative count). It ends the program as Node reports an uncaught error: its `name: message` line (`RangeError: Invalid count value: -1`) goes to standard error, ending with CRLF on Windows, and the process exits with code 1. Output written before it stays, and exported functions keep their infallible signatures. A test build (`cfg(test)`) or a `wasm32` instance panics with that line instead. A program with a `try` statement or async code (an async function, a promise executor or a callback run from a job) makes built-in RangeErrors errors, so a `catch`, a rejection handler (`.catch`, `.then(_, onRejected)`, `Promise.allSettled`) or the event loop's report of an uncaught error observes them as in Node:

- `repeat` with a negative or infinite count or a result longer than JavaScript strings can be;
- `padStart`/`padEnd` beyond that length (a literal count or length proved to be in range stays infallible);
- `DataView` range errors and fatal `TextDecoder` errors, with JavaScript's names and messages;
- `bigint` RangeErrors and SyntaxErrors (division by zero, `BigInt` of a non-integer or of text that is not an integer, a bad `toString` radix, ...; see [Numbers](numbers.md#bigint)).

The errors of regular expressions and `normalize` are errors in every module, like a `throw`: the function returns them and a `try` here or in a caller can catch them.

- the `SyntaxError` of `new RegExp` with an invalid pattern or flags and the `TypeError` of `matchAll` and `replaceAll` with a regex that is not global (see [Regular expressions](strings.md#regexp-objects)), with V8's messages;
- the `RangeError` of `normalize` (`Invalid string length`) for a result longer than JavaScript strings can be (a literal short enough stays infallible);
- an error a replacement function throws.

Invalid code points in `String.fromCodePoint` and invalid lengths in `new Array(n).fill(value)` and `Array.from({ length }, mapper)` raise catchable `RangeError` values. The same holds for invalid number formatting arguments, invalid typed array and `ArrayBuffer` lengths, out-of-bounds typed array `set` calls and `DataView` windows outside a known buffer.

## Panics versus errors

A failed non-null assertion is a panic in the compiled code, where JavaScript would have continued with `undefined`, or thrown a `TypeError`. Inside a `try` block with a `catch` clause, an assertion whose value is read at once by a property read (`x!.name`, `x!.f()`, `x!['key']`, `x![0]`) throws JavaScript's `TypeError` (`Cannot read properties of undefined (reading 'name')`). Other non-null assertions there fail at conversion, so a `catch` can never observe the difference. The built-in RangeErrors listed above end a program without a `try` statement as uncaught errors. Other panics (for example an array write that would leave a hole) end the program, like an uncaught error.

## Not supported

Objects with callable fields are outside the supported data shapes. A statically typed record copied across a function boundary can lose its identity. Class instances and functions thrown in a program that uses interop packages, and the reads of a caught value listed under [Class instances and functions](#class-instances-and-functions), fail at conversion. For the data shapes that preserve identity when thrown across the JavaScript boundary, see [interop](../modules/interop.md). Other uses of the catch binding (such as passing or storing it as an arbitrary value), destructuring it, Error options other than `{ cause }`, `String(e)` when an error class overrides `toString`, and non-null assertions inside a `try` block with a `catch` fail at conversion.
