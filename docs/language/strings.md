---
title: Strings and regular expressions
---

# Strings and regular expressions

## Representation

Checked `string` parameters, locals and results use owned Rust `Vec<u16>`: JavaScript UTF-16 code units. Every supported operation preserves individual code units, including unpaired surrogates.

## Supported operations

- String literals, template literals, concatenation and append, strict equality.
- `.length`, `.charCodeAt()`, `.charAt()`, `str[i]` (`undefined` out of range), `.slice()`.
- `s.charCodeAt()` (and `charAt`, `codePointAt`) with no argument reads position 0, as JavaScript defaults it.
- `text.codePointAt(i)` is the code point at a code unit index (a surrogate pair combined, a lone surrogate as itself) and `undefined` out of range, as `Option<f64>`.
- `String.fromCharCode()` and `String.fromCodePoint()`. A value that is not an integer code point is a RangeError for `fromCodePoint`, which panics; inside a `try` block with a `catch` clause it fails at conversion.
- `.startsWith(needle, position?)`, `.endsWith(needle, position?)`, `.includes(needle, position?)`, `.indexOf(needle, position?)`. Search needles must be strings and positions must be numeric; the default end of `.endsWith()` is the input's length.
- `trim`, `trimStart`, `trimEnd`, `toUpperCase`, `toLowerCase`, `substring`, `padStart`, `padEnd`, `repeat`, `lastIndexOf` and `split`.
- A direct `text.split(separator).join(joiner?)` is lowered as one UTF-16 transformation with no intermediate array. The separator and any explicit joiner must be strings; the default joiner is a comma. Empty pieces, empty separators and non-overlapping matches follow JavaScript. For this idiom, split limits, regular expressions, optional calls and first-class split arrays remain outside the lowering.
- Comparisons with `<`, `<=`, `>` and `>=` by UTF-16 code units.
- `for (const ch of text)`, `[...text]` and `Array.from(text)` iterate by code point: a surrogate pair is one element, a lone surrogate its own.

`repeat` with a negative or infinite count or a result longer than JavaScript strings can be, and `padStart`/`padEnd` beyond that length, are RangeErrors: they panic, unless the module has a `try` statement, in which case they are catchable errors (a literal count or length proved to be in range stays infallible). See [Errors](errors.md#built-in-rangeerrors).

## Conversions

- `Number(text)` is StringToNumber: surrounding white space is ignored, the empty string is 0, `0x`/`0o`/`0b` integers round once to the nearest double, a signed `Infinity`, otherwise a whole decimal literal or NaN. `Number(b)` of a boolean is 0 or 1.
- `String(x)` and template literals convert numbers, booleans, optional values (`"undefined"` when missing), `null`, primitive unions and caught errors as JavaScript does.

## Replacement functions

`text.replace(pattern, fn)` and `replaceAll` with an arrow or function expression as the replacement call it as JavaScript does: every match is found first, then the function runs once per match, in order, with the match, each capture, the match's offset and the whole string (as many leading arguments as it declares; named-group objects are unsupported).

- The pattern is a regular expression literal or constant, or a string literal (matched literally; `replaceAll('', fn)` visits every code unit boundary).
- A capture whose group may not take part must be typed `string | undefined`.
- A module function can be the replacement callback (called with the arguments it declares).
- Non-literal string patterns, other function references as replacements and replacement functions that can throw fail at conversion.

## Regular expressions

Regular expression literals, `new RegExp('source', 'flags')` with string literal arguments (the same pattern), and `const` bindings of them (also read through a module namespace import, `ns.RE.test(s)`), compile to a backtracking matcher over UTF-16 that follows ECMAScript semantics, including flags, Unicode property escapes, case-insensitive matching, named groups and lookbehind.

- `src/regex.mjs` compiles each literal into a program for the runtime (`native/src/regex.rs`). Every single-character atom becomes an exact set of code points (code units without the `u` flag), with `i` case closure and `\p{..}` properties computed by Node's own regular expression engine, so the runtime needs no Unicode data. Anything outside the supported grammar fails closed with a message.
- Matching has no backtracking budget, so a catastrophic pattern runs as long as it does in JavaScript.
- A `split` that would put an undefined capture into the result panics.
- A match destructures into plain names (`const [all, a, b] = match`, `for (const [, hex] of text.matchAll(re))`): the whole match is a string and each capture is `undefined` when its group did not take part, so a capture's binding must admit `undefined`.
- A capture group read (`m[1]`, `m.groups.name`) stays optional, whatever `noUncheckedIndexedAccess` says: check it with `??` or `!`.
- Only literal patterns are supported: building a regular expression at run time from a non-literal source (`new RegExp(source, flags)`) is not, except in [packages compiled from source](../modules/javascript-packages.md#step-2-compile-time-evaluation), where a regular expression assembled at load time becomes a literal.

## Not supported

String methods not listed on this page fail at conversion. The [native frontend](../native-frontend.md) supports a smaller string subset.
