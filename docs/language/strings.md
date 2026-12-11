---
title: Strings and regular expressions
---

# Strings and regular expressions

## Representation

Checked `string` parameters, locals and results use owned Rust `Vec<u16>`: JavaScript UTF-16 code units. Every supported operation preserves individual code units, including unpaired surrogates.

## Supported operations

- String literals, template literals, concatenation and append, strict equality. `s += a + b + ...` on a local, where the pieces are literals, locals, numbers and single characters read at an integer index, appends each piece to `s`'s buffer instead of building the right side first.
- `.length`, `.charCodeAt()`, `.charAt()`, `str[i]` (`undefined` out of range), `.slice()`.
- `s.charCodeAt()` (and `charAt`, `codePointAt`) with no argument reads position 0, as JavaScript defaults it.
- `text.codePointAt(i)` is the code point at a code unit index (a surrogate pair combined, a lone surrogate as itself) and `undefined` out of range, as `Option<f64>`.
- `String.fromCharCode()` and `String.fromCodePoint()`. A value that is not an integer code point is a RangeError for `fromCodePoint`, which panics; inside a `try` block with a `catch` clause it fails at conversion.
- `.startsWith(needle, position?)`, `.endsWith(needle, position?)`, `.includes(needle, position?)`, `.indexOf(needle, position?)`. Search needles must be strings and positions must be numeric; the default end of `.endsWith()` is the input's length.
- `trim`, `trimStart`, `trimEnd`, `toUpperCase`, `toLowerCase`, `substring`, `padStart`, `padEnd`, `repeat`, `lastIndexOf` and `split`.
- `toLocaleLowerCase` and `toLocaleUpperCase`: every locale maps case as `toLowerCase`/`toUpperCase` do except Turkish, Azerbaijani and Lithuanian. With a literal locale of another language they are the plain mapping (a `tr`, `az` or `lt` locale, or one that is not a literal, fails at conversion). Without a locale the host's default decides, which compiled code does not know: text holding a character those three languages map differently (`I`, `J`, `Ì`, `Í`, `Ĩ`, `Į`, `İ` and U+0307 for lower case; `i` and U+0307 for upper case) panics, and inside a `try` block with a `catch` clause the call fails at conversion.
- `text.replace('literal', replacement)` and `replaceAll` with a string literal pattern and a string replacement: the first (every) occurrence, with the replacement's `$$`, `$&`, `` $` `` and `$'` patterns as in JavaScript.
- A direct `text.split(separator).join(joiner?)` is lowered as one UTF-16 transformation with no intermediate array. The separator and any explicit joiner must be strings; the default joiner is a comma. Empty pieces, empty separators and non-overlapping matches follow JavaScript. For this idiom, split limits, regular expressions, optional calls and first-class split arrays remain outside the lowering.
- Comparisons with `<`, `<=`, `>` and `>=` by UTF-16 code units.
- `a.localeCompare(b)` without locales or options, for ASCII strings: Node compares with ICU's root collation (CLDR root, tertiary strength), which the runtime reproduces for ASCII. Letters compare case-insensitively first (`a` before `B`), digits come before letters, punctuation and white space before digits in ICU's order (`_` before `-` before `,`), control characters other than white space are ignored, and strings that differ only in case order lowercase first. The result is -1, 0 or 1. A string with a character outside ASCII panics with a clear message, since its collation is not implemented; passing locales or options fails at conversion (`Intl` is unsupported).
- `for (const ch of text)`, `[...text]` and `Array.from(text)` iterate by code point: a surrogate pair is one element, a lone surrogate its own.

`repeat` with a negative or infinite count or a result longer than JavaScript strings can be, and `padStart`/`padEnd` beyond that length, are RangeErrors: they panic, unless the module has a `try` statement, in which case they are catchable errors (a literal count or length proved to be in range stays infallible). See [Errors](errors.md#built-in-rangeerrors).

## Conversions

- `Number(text)` is StringToNumber: surrounding white space is ignored, the empty string is 0, `0x`/`0o`/`0b` integers round once to the nearest double, a signed `Infinity`, otherwise a whole decimal literal or NaN. `Number(b)` of a boolean is 0 or 1.
- `String(x)` and template literals convert numbers, booleans, optional values (`"undefined"` when missing), `null`, primitive unions and caught errors as JavaScript does.

## JSON.stringify

`JSON.stringify(value, undefined | null, space?)` writes the value as V8 does, from its checked type:

- Numbers in their shortest round-trip form, with `NaN` and the infinities as `null` (and `-0` as `0`); booleans; strings quoted with JSON's escapes (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, other control characters as `\u00xx`, lone surrogates as `\udxxx`).
- Arrays and tuples, with `undefined` elements written as `null`; string-keyed dictionaries in their property order; records with `undefined` fields left out; `null` values.
- Dates through `toJSON`: the ISO string, or `null` for an invalid date. `Map` and `Set` have no own properties: `{}`. Typed arrays are objects of their indexes (`{"0":1,"1":2}`).
- `space` as a number (up to 10 spaces) or a string (its first 10 code units) lays the text out as JavaScript does; empty arrays and objects stay `[]` and `{}`.

A record's keys come out in the order its objects were created with, which the converter takes from the object literals that build the record: keys in source order, a leading spread of another record first. When the program does not fix one order (literals listing the keys in different orders, a spread that is not first, a key that may or may not come from a spread object's optional property, records built by interop), the call fails at conversion. Replacers, class instances and other objects whose fields change, function fields, values that may be `undefined` at the top level (the call would return `undefined`) and `toJSON` methods other than `Date`'s fail at conversion too.

`JSON.parse` returns a [dynamically typed value](dynamic-values.md#json), and `JSON.stringify` of one writes it in its run-time property order.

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
