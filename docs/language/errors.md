---
title: Errors and exceptions
---

# Errors and exceptions

## `throw`

`throw new Error(message)` and the other built-in error constructors make the function return Rust `Result<T, Error>`, where the error's `Display` matches `Error.prototype.toString`. Callers propagate the error with `?`.

- Classes extending `Error` can be thrown too (see [Classes](classes.md#error-classes)).
- Throwing other values is not supported.
- Module-level data that calls a fallible function panics on error, and data is initialized lazily on first use.
- A function typed `never` returns `Result<Infallible, _>`; see [Functions](functions.md#never).

## `try`, `catch` and `finally`

`try`/`catch`/`finally` (also `catch` without a binding and `try`/`finally`), nested, in loops, closures, callbacks and methods, follow JavaScript completion semantics.

- A `try` block is a labeled Rust block: a failing call or `throw` inside it leaves the block with the error (through the `__tsr_catch!` macro in place of `?`), and the catch clause runs on it.
- Without `finally`, `return`, `break` and `continue` leave the block directly. With one, they record a completion, the `finally` block runs, and the completion is replayed after it, while a `return`, `throw`, `break` or `continue` in the `finally` block overrides it.
- A function whose every failure is caught no longer returns `Result`: fallibility is computed per `try` block in the same fixpoint as functions and closures.
- `try`/`catch`/`finally` work across `await` in async functions.

### The catch binding

The catch binding (`unknown` or `any`) supports:

- `e.message`, `e.name`;
- `String(e)`, template and `+` conversion (`Error.prototype.toString`);
- assertions to `Error` such as `(e as Error).message`;
- `e instanceof Error` (always true: only errors can be thrown), `e instanceof TypeError` and the other built-in error constructors;
- `e instanceof C` for classes extending `Error`, narrowing `e` to the thrown object, so its fields and methods can be used;
- `throw e`, which rethrows the same error.

Name and message are read from the thrown object, so changes after the throw are seen.

## Built-in RangeErrors

A `RangeError` from a built-in operation (such as `repeat` with a negative count) panics, unless the module has a `try` statement. In a module with a `try` statement, built-in RangeErrors are errors instead of panics, so they can be caught:

- `repeat` with a negative or infinite count or a result longer than JavaScript strings can be;
- `padStart`/`padEnd` beyond that length (a literal count or length proved to be in range stays infallible);
- `DataView` range errors and fatal `TextDecoder` errors, with JavaScript's names and messages;
- `bigint` RangeErrors and SyntaxErrors (division by zero, `BigInt` of a non-integer or of text that is not an integer, a bad `toString` radix, ...; see [Numbers](numbers.md#bigint)).

The errors of regular expressions and `normalize` are errors in every module, like a `throw`: the function returns them and a `try` here or in a caller can catch them.

- the `SyntaxError` of `new RegExp` with an invalid pattern or flags and the `TypeError` of `matchAll` and `replaceAll` with a regex that is not global (see [Regular expressions](strings.md#regexp-objects)), with V8's messages;
- the `RangeError` of `normalize` (`Invalid string length`) for a result longer than JavaScript strings can be (a literal short enough stays infallible);
- an error a replacement function throws.

Operations that still panic on a RangeError (for example `String.fromCodePoint` of an invalid code point, negative typed array lengths) fail at conversion inside a `try` block with a `catch` clause, because the catch could observe the difference.

## Panics versus errors

A few JavaScript failures are panics in the compiled code: a failed non-null assertion (where JavaScript would have continued with `undefined`, or thrown a `TypeError`) and the built-in RangeErrors listed above in a module without a `try` statement. A non-null assertion, or an operation that panics on a RangeError, inside a `try` block with a `catch` clause fails at conversion, so a `catch` can never observe the difference. Other panics (for example an array write that would leave a hole) end the program, like an uncaught error.

## Not supported

Other uses of the catch binding (other properties, passing or storing it, comparing it), destructuring it, `{ cause }` options, `String(e)` when an error class overrides `toString`, and non-null assertions inside a `try` block with a `catch` fail at conversion.
