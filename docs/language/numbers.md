---
title: Numbers and operators
---

# Numbers and operators

## `number`

TypeScript `number` maps to `f64`, including signed zero, infinities and NaN from runtime arithmetic, and the `NaN` and `Infinity` globals (also in module constants; other constant arithmetic must stay finite). Booleans do not coerce into numbers.

- Numeric radix literals (`0x`, `0o`, `0b`) support exact integers through 2^53.
- Operations with equal operands such as `x / x` and `x === x` stay as written (they test for NaN) and still pass Clippy.
- `Number(text)` and `Number(b)` of a boolean are described under [Strings](strings.md#conversions).
- Number-to-string conversions (`String(n)`, template literals, `+` with a string) follow JavaScript.

## Integer operators

JavaScript integer operators `&`, `|`, `^`, `<<`, `>>`, `>>>` and `~`, plus their compound assignments, convert operands with ECMAScript ToInt32 (ToUint32 for the left side of `>>>`), mask shift counts to five bits and return a number. NaN, infinities, fractions, negative zero and values beyond 2^53 match JavaScript bit for bit.

## Exponentiation

The `**` operator, `**=` on a number local and `Math.pow` follow V8:

- a NaN exponent, and an infinite exponent of a base of magnitude 1, give NaN;
- an exponent of 2 multiplies;
- an exponent of 0.5 is `Math.sqrt(x + 0)` (`Infinity` for `-Infinity`);
- other exponents call the C library's `pow`, as V8 itself does (its `use_std_math_pow` default).

Such results can differ between C libraries, and so between platforms, in the last bit, in V8 as in the compiled code.

## `Math`

| Group | Functions | Behaviour |
|---|---|---|
| Constants | `Math.PI`, `Math.E` and the other `Math` constants | Literals. |
| Exact | `abs`, `ceil`, `floor`, `sqrt`, `trunc`, `round`, `sign` | JavaScript-compatible `round`; `sign` keeps the sign of zero. |
| Extrema | `min`, `max` (variadic) | JavaScript NaN and signed-zero behaviour, also over a spread number array (`Math.min(...xs)`, `Infinity` when it is empty). |
| Transcendental | `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10`, `cbrt`, `hypot` (variadic) | V8's results bit for bit (see below). |
| Integer and float32 | `imul`, `clz32`, `fround` | ToUint32 operands (`imul` multiplies modulo 2^32 as a signed 32-bit integer); `fround` rounds to the nearest single-precision value, ties to even. |
| Random | `random` | V8's xorshift128+ generator (see below). |

**Transcendental functions.** The embedded `__tsr_math_ops` runtime ports V8 13.6's fdlibm code (`src/base/ieee754.cc`, including its `exp(1) === Math.E` special case, and FreeBSD's `cbrt` that V8 uses) and its `Math.hypot` builtin (infinities before NaN, then a compensated sum of squares scaled by the largest magnitude). Only the functions a program calls are emitted.

**`Math.random()`** is V8's xorshift128+ generator with its 53-bit conversion to a double in [0, 1). Its seed comes from the standard library's randomly keyed hasher and the clock, once per thread, so the sequence differs from Node's as it does between Node runs. Module data that calls it at load time still fails at conversion.

A `Math` function of one number can also be a function-typed parameter's default (`round: (n: number) => number = Math.round`); see [Functions](functions.md#function-values).

## Comparisons

Numbers compare as in JavaScript (NaN compares false). Strings compare with `<`, `<=`, `>` and `>=` by UTF-16 code units.

## `bigint`

`bigint` values are `i128`: `BigInt(n)` (a RangeError panic for non-integers), literals, `+ - * / %` (exact; overflow beyond `i128` and division by zero panic), comparisons and `Number(b)`. `bigint` module data within `i128` can be computed at compile time. `DataView` 64-bit writes are covered under [Bytes](bytes.md#dataview).

Operations that panic on a RangeError fail at conversion inside a `try` block with a `catch` clause.

## Branded numbers

A branded primitive (`number & { readonly [brand]: 'twips' }`, with no methods in the object part) is the primitive itself; see [Functions and closures](functions.md#generics-and-branded-types).
