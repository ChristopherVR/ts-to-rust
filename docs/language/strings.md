---
title: Strings and regular expressions
---

# Strings and regular expressions

## Representation

Checked `string` parameters, locals and results use owned Rust `Vec<u16>`: JavaScript UTF-16 code units. Every supported operation preserves individual code units, including unpaired surrogates.

## Supported operations

- String literals, template literals, concatenation and append, strict equality. A string local accepts `s += value` with the same conversions as `s + value`, including numbers, booleans, bigints and objects with a supported `Symbol.toPrimitive` hook. When the pieces of `s += a + b + ...` are literals, locals, numbers and single characters read at an integer index, the compiler appends each piece directly to the string buffer.
- `.length`, `.charCodeAt()`, `.charAt()`, `str[i]` (`undefined` out of range), `.slice()`.
- `s.charCodeAt()` (and `charAt`, `codePointAt`) with no argument reads position 0, as JavaScript defaults it.
- `text.codePointAt(i)` is the code point at a code unit index (a surrogate pair combined, a lone surrogate as itself) and `undefined` out of range, as `Option<f64>`.
- `String.fromCharCode()` and `String.fromCodePoint()`. After evaluating its arguments, `String.fromCodePoint` raises a catchable `RangeError` for the first value outside the integer range 0 through 0x10FFFF. Surrogates are accepted.
- `.startsWith(needle, position?)`, `.endsWith(needle, position?)`, `.includes(needle, position?)`, `.indexOf(needle, position?)`. Search needles must be strings and positions must be numeric; the default end of `.endsWith()` is the input's length.
- `slice`, `substring` and `substr` treat an optional end or length of `undefined` as omitted. An explicit `NaN` still converts to zero.
- `trim`, `trimStart`, `trimEnd`, `trimLeft`, `trimRight`, `concat`, `toUpperCase`, `toLowerCase`, `substring`, `padStart`, `padEnd`, `repeat`, `lastIndexOf` and `split`.
- `toLocaleLowerCase` and `toLocaleUpperCase`: every locale maps case as `toLowerCase`/`toUpperCase` do except Turkish, Azerbaijani, Lithuanian and (in upper case) Greek. With literal locales (a string or an array of strings) whose first locale the compiler checks, with Node, to map every code point as the plain methods do, they are the plain mapping; others (Turkish, Azerbaijani, Lithuanian, Greek upper case, or locales that are not literals) fail at conversion. Without a locale the host's default decides, which compiled code does not know: text holding a character those three languages map differently (`I`, `J`, `Ì`, `Í`, `Ĩ`, `Į`, `İ` and U+0307 for lower case; `i` and U+0307 for upper case) panics, and inside a `try` block with a `catch` clause the call fails at conversion.
- `text.replace(pattern, replacement)` and `replaceAll` with a string pattern (literal or runtime) and a string replacement: the first (every) occurrence, with the replacement's `$$`, `$&`, `` $` `` and `$'` patterns as in JavaScript.
- `text.at(i)`: the code unit at a relative index (counted from the end when negative), `undefined` outside the string.
- `text.isWellFormed()` and `text.toWellFormed()`: test whether `text` contains lone UTF-16 surrogates, or replace each lone surrogate with U+FFFD.
- `text.normalize(form?)` with NFC by default, NFD, NFKC or NFKD (literal or runtime form). The decompositions, compositions and combining class order are generated from Node's own `normalize` by `scripts/normalize-unicode.mjs` (`native/src/normalize_unicode.rs`), so results match the Node version the compiler targets (Unicode 17). An invalid form throws a catchable `RangeError`.
- `` String.raw`...` ``: the template's raw text (line terminators read as `\n`) with the substitutions converted to strings.
- A `string` (or optional string) parameter of a function that is not exported, not used as a value, not `async` and not a generator is lent to it by reference when the function never reassigns it and no closure or callback reads it: a call copies nothing, and the function copies the string only where it keeps it (stores, returns or pushes it). `text ?? 'fallback'` is read in place.
- A trimmed string that is only compared, measured or searched (`line.trim() === ''`, `s.trim().length`) is read in place, without a copy. Strings passed to a function or array as the last use of a `for...of` element of a fresh array (`for (const line of text.split('\n')) stats.addLine(line)`) are moved instead of copied.
- A direct `text.split(separator).join(joiner?)` is lowered as one UTF-16 transformation with no intermediate array. The separator and any explicit joiner must be strings; the default joiner is a comma. Empty pieces, empty separators and non-overlapping matches follow JavaScript. For this idiom, split limits, regular expressions, optional calls and first-class split arrays remain outside the lowering.
- Comparisons with `<`, `<=`, `>` and `>=` by UTF-16 code units.
- `a.localeCompare(b)` without locales or options, for ASCII strings: Node compares with ICU's root collation (CLDR root, tertiary strength), which the runtime reproduces for ASCII. Letters compare case-insensitively first (`a` before `B`), digits come before letters, punctuation and white space before digits in ICU's order (`_` before `-` before `,`), control characters other than white space are ignored, and strings that differ only in case order lowercase first. The result is -1, 0 or 1. A string with a character outside ASCII panics with a clear message, since its collation is not implemented; passing locales or options fails at conversion (`Intl` is unsupported).
- `for (const ch of text)`, `[...text]` and `Array.from(text)` iterate by code point: a surrogate pair is one element, a lone surrogate its own.

`repeat` with a negative or infinite count or a result longer than JavaScript strings can be, and `padStart`/`padEnd` beyond that length, are RangeErrors: they panic, unless the module has a `try` statement, in which case they are catchable errors (a literal count or length proved to be in range stays infallible). See [Errors](errors.md#built-in-rangeerrors).

## Text loops

A loop over `text.split('\n')` or `text.split(/\r?\n/)` can stream its fields from the original UTF-16 buffer. Read-only operations can use a slice of that buffer. The compiled loop preserves empty fields, including the final one, and a trailing carriage return without a newline. Reassigning the source or keeping a field beyond the iteration can require an owned copy.

Appending a single code unit with `String.fromCharCode` can write directly into the result. An out-of-range `charAt` appends nothing. UTF-8 decoding widens ASCII bytes directly, while the general decoder handles multi-byte sequences. UTF-16 decoding converts pairs in bulk, then checks for invalid surrogate pairs. Fatal and replacement modes retain their respective error behavior.

## Custom string patterns

Pass a class instance as a string pattern to invoke its instance method, or pass the class itself to invoke a static method. Both forms support inherited methods and overrides. Each hook receives the original string first.

```ts
class Pattern {
  static [Symbol.search](text: string): number { return text.indexOf('!'); }
}
'abc!'.search(Pattern); // 3
```

| String call | Method invoked |
| --- | --- |
| `text.match(pattern)` | `pattern[Symbol.match](text)` |
| `text.search(pattern)` | `pattern[Symbol.search](text)` |
| `text.replace(pattern, replacement)` | `pattern[Symbol.replace](text, replacement)` |
| `text.split(pattern, limit)` | `pattern[Symbol.split](text, limit)` |

The replacement string or callback goes directly to the method. The method decides how to interpret `$&` and other replacement syntax. Even when the split limit is omitted, the hook receives `undefined` as its second argument. Declare these methods with ordinary fixed or optional parameters. Generic methods, rest parameters and function-valued pattern fields are unsupported. Static hooks follow the usual class restrictions on `this`.

## Conversions

- `Number(text)` is StringToNumber: surrounding white space is ignored, the empty string is 0, `0x`/`0o`/`0b` integers round once to the nearest double, a signed `Infinity`, otherwise a whole decimal literal or NaN. `Number(b)` of a boolean is 0 or 1.
- `String(x)` and template literals convert numbers, booleans, optional values (`"undefined"` when missing), `null`, primitive unions and caught errors as JavaScript does. Arrays convert as `join()` joins them, with commas: arrays of strings, numbers, booleans, dates and bigints, arrays of unions of strings, numbers and booleans (`[n, text]`), arrays of such arrays, any of them optional (`String(result.value)` of a read result after `done` is `"undefined"`). `join` takes the same arrays (`[n, n + 1, text].join(' ')`).

## JSON.stringify

`JSON.stringify(value, undefined | null, space?)` writes the value as V8 does, from its checked type:

- Numbers in their shortest round-trip form, with `NaN` and the infinities as `null` (and `-0` as `0`); booleans; strings quoted with JSON's escapes (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, other control characters as `\u00xx`, lone surrogates as `\udxxx`).
- Arrays and tuples, with `undefined` elements written as `null`; string-keyed dictionaries in their property order; records with `undefined` fields left out; `null` values.
- Dates through `toJSON`: the ISO string, or `null` for an invalid date. `Map` and `Set` have no own properties: `{}`. Typed arrays are objects of their indexes (`{"0":1,"1":2}`).
- `space` as a number (up to 10 spaces) or a string (its first 10 code units) lays the text out as JavaScript does; empty arrays and objects stay `[]` and `{}`.

A record's keys follow [JavaScript enumeration order](records.md#records). Array indices come first in ascending order, then the remaining string keys in each object's creation order. Two literals of the same type can produce different JSON key orders. A leading spread preserves the source order. Conversion fails when the order cannot be tracked, for example with a later spread, an optional spread property whose presence changes another key's position, or records built by interop. Replacers, class instances and other objects whose fields change, function fields, values that may be `undefined` at the top level (the call would return `undefined`) and `toJSON` methods other than `Date`'s fail at conversion too.

`JSON.parse` returns a [dynamically typed value](dynamic-values.md#json), and `JSON.stringify` of one writes it in its run-time property order.

## Replacement functions

`text.replace(pattern, fn)` and `replaceAll` with an arrow or function expression as the replacement call it as JavaScript does: every match is found first, then the function runs once per match, in order, with the match, each capture, the match's offset and the whole string (as many leading arguments as it declares) and, with named groups, an object of them.

- The pattern is a regular expression literal or constant, a `RegExp` value, or a string (literal or runtime, matched literally; `replaceAll('', fn)` visits every code unit boundary).
- With a `RegExp` value the number of captures is only known at run time: each parameter takes its argument by position, typed `string` (the match, a capture that must take part, or the whole string), `string | undefined` (a capture) or `number` (the offset). An argument that does not have the declared type panics.
- A capture whose group may not take part must be typed `string | undefined`.
- A module function, a local closure or a function parameter, by name, can be the replacement callback (called with the arguments it declares).
- With named groups, a last argument typed `Record<string, string | undefined>` receives them, `undefined` for a group that did not take part, as in JavaScript. `Record<string, string>` is accepted when every named group takes part in every match of a literal, and with a `RegExp` value, where a group that did not take part panics.
- A replacement function can throw: the error leaves the `replace` call (after the matches were found and the functions before it ran), and the enclosing function returns it like any other [error](errors.md).

## Regular expressions

Regular expressions follow ECMAScript semantics: a backtracking matcher over UTF-16 with every flag, Unicode property escapes, case-insensitive matching, named groups (also duplicate names in different alternatives, ES2025, where V8 accepts them: `/(?<y>\d{4})-\d\d|\d\d\/(?<y>\d{4})/`), lookbehind and modifiers. A duplicate name refers to whichever of its groups took part, in `m.groups`, `$<name>` and `\k<name>`.

- `src/regex.mjs` compiles each literal into a program for the runtime (`native/src/regex.rs`). Every single-character atom becomes an exact set of code points (code units without the `u` flag), with `i` case closure and `\p{..}` properties computed by Node's own regular expression engine. Anything outside the supported grammar fails closed with a message.
- Matching has no backtracking budget, so a catastrophic pattern runs as long as it does in JavaScript.
- A `split` that would put an undefined capture into the result panics.
- `for (const match of text.matchAll(re))` whose body reads only the match's captures, `index` and `length` finds each match lazily and reads captures in place; a `const word = match[0]!` copied out reuses one buffer across iterations.
- A match destructures into plain names (`const [all, a, b] = match`, `for (const [, hex] of text.matchAll(re))`): the whole match is a string and each capture is `undefined` when its group did not take part, so a capture's binding must admit `undefined`.
- A capture group read (`m[1]`, `m[i]` with a computed index, `m.groups.name`) stays optional, whatever `noUncheckedIndexedAccess` says: check it with `??` or `!`. Reads also work through optional chains (`s.match(re)?.index`, `m?.[1]`, `m?.groups?.name`).
- `m.groups` is a dictionary whose values are strings or `undefined` (for a group that did not take part), `undefined` itself without named groups; `m.groups.name` and `m.groups['name']` read one group.
- With the `d` flag, `m.indices[i]` and `m.indices.groups.name` are `[start, end]` pairs (`undefined` for a group that did not take part) and `m.indices.length` counts them. Without the flag `m.indices` is `undefined`: `m.indices?.[i]` gives `undefined`, and `m.indices![i]` fails like any non-null assertion of `undefined`.
- An assignment can be used as a value, as in `while ((m = re.exec(s)) !== null)`: of a mutable local, of a local shared with closures, or of a local array, dictionary, `Map` or `Set` whose value is then only read in place (`(row = next()).length`, `(list = map.get(k)) !== undefined`), where a copy of it is the same object as far as the program can tell. Of a function local, or a collection used any other way, it fails at conversion.

### RegExp objects

A `RegExp` is an object with identity and a mutable `lastIndex`, so it compiles to a shared handle (`self::__tsr_regex::RegExp`, an `Arc`, `Send` and `Sync`): every reference sees the same `lastIndex`, and `===` compares identity. RegExp values can be passed, returned, stored in locals, records, class fields, arrays and module data (`const RE = /x/g` at module level is built once, when first used; a module-level `let` holds one as module state).

- Each evaluation of a literal, or of `new RegExp('source', 'flags')` with literal arguments Node accepts, is a new object over the literal's static program.
- `new RegExp(pattern, flags?)` and `RegExp(pattern, flags?)` with computed strings compile at run time (`native/src/regex_compile.rs`, a port of V8's parser with Annex B), with the Unicode data of `native/src/regex_unicode.rs` generated from Node by `scripts/regex-unicode.mjs`. `RegExp.escape(text)` escapes strings using ECMAScript 2025 pattern escaping. An invalid pattern or flags throw V8's `SyntaxError` (`Invalid regular expression: /(/: Unterminated group`, `Invalid flags supplied to RegExp constructor 'gg'`), an error like a `throw`: the function returns it and a `try` can catch it, in this function or a caller. `new RegExp(re)` copies a RegExp and `new RegExp(re, flags)` compiles its source with new flags; `RegExp(re)` is `re` itself.
- `source` (escaped as V8 does: `(?:)`, `\/`, `\n`), `flags`, `global`, `ignoreCase`, `multiline`, `dotAll`, `unicode`, `unicodeSets`, `sticky`, `hasIndices`, `toString()` and conversion to a string; `lastIndex` reads and writes (`re.lastIndex = n` also as a value).
- `re.test(s)` and `re.exec(s)` follow RegExpBuiltinExec: a global or sticky regex starts at `lastIndex` (ToLength), advances it past the match and resets it to 0 on failure, so `exec` loops and stateful `test` behave as in JavaScript. With `u`, an empty match advances by a code point, and a `lastIndex` inside a surrogate pair steps back to its start, as V8 does.
- `s.match(re)` (all matches for a global regex), `s.matchAll(re)` (a copy of the regex from its `lastIndex`), `s.search(re)` (`lastIndex` restored), `s.replace(re, replacement)` and `replaceAll` with `$` patterns or a function, and `s.split(re, limit?)` (a sticky copy) follow their `Symbol.match`/`matchAll`/`search`/`replace`/`split` algorithms. `matchAll` and `replaceAll` of a regex that is not global throw V8's `TypeError`.
- `s.match(text)`, `s.matchAll(text)` and `s.search(text)` compile the string as a pattern at run time, as JavaScript does.
- A `const` regex used only in calls that cannot observe its `lastIndex` (a non-sticky `match`, `replace`, `matchAll`, `search` or `split`, or `test`/`exec` of a regex that is neither global nor sticky) has no Rust value: those calls use the static program directly.
- The match of a global `s.match(re)` with a `RegExp` value is the list of matches: `m[i]` and `m.length` read it, and `m.index` and `m.groups` are `undefined` (`index` of a `RegExpMatchArray` is optional in TypeScript's types). The array a global `match` of a literal returns becomes such a match where one is expected (passed to a `RegExpMatchArray` parameter, for example).
- The `v` flag (unicodeSets, TypeScript target ES2024) works in literals and at run time: nested classes, `--` and `&&`, and strings with `\q{..}` (matched longest first). Under `i`, a single character of `\q{..}` matches only its simple case folding, as in V8 (`/[\q{K}]/vi` matches `k` but not `K`). The properties of strings `\p{RGI_Emoji}`, `\p{Basic_Emoji}`, `\p{Emoji_Keycap_Sequence}`, `\p{RGI_Emoji_Modifier_Sequence}`, `\p{RGI_Emoji_Flag_Sequence}`, `\p{RGI_Emoji_Tag_Sequence}` and `\p{RGI_Emoji_ZWJ_Sequence}` match V8's sequences exactly (generated from Node, which accepts each one, over the Unicode emoji data files of its Unicode version), longest first, in and outside classes; a literal that uses one compiles at run time, where that data is.

## `Intl.Collator` and `Intl.Segmenter`

`Intl.Collator`, `localeCompare` with locales or options, and `Intl.Segmenter` fail at conversion: Node.js 24.14.1 collates and segments with ICU4C 78.2 (CLDR 48.0, Unicode 17.0), whose data the runtime does not have. ICU4X, the Rust implementation of the same algorithms and data, was measured against Node.js (`icu_collator` 2.3.1 and `icu_segmenter` 2.3.0, CLDR 48.2 and Unicode 17, the closest release to Node.js's):

- Grapheme and sentence segmentation matched Node.js on every input (about 39,000 texts each, across scripts, emoji sequences, CRLF and sentence punctuation, in 8 locales), with about 25 KB of data.
- Word segmentation does not match. Boundaries differ between Hangul and other letters or digits (2,638 of 3,001 mixed texts), in Japanese, Chinese and Thai dictionary segmentation (211 of 600 Japanese sentences matched), and `isWordLike` differs even where the boundaries match (a segment ending in a combining mark or emoji modifier, a lone `_`, a Hebrew letter followed by `'`).
- Collation with ICU4X's built-in data differs for about 3% of random pairs: ICU4C's root orders Han ideographs by radical and stroke, ICU4X's built-in data by code point, and locales outside its recommended set are missing. With data generated by `icu4x-datagen` 2.3.0 (`--collation-root-han unihan`, all locales and search collations, about 1 to 1.5 MB), 530,000 pairs over 140 locale tags and option sets matched, except `numeric: true` with digits that are not ASCII (114 of 6,511 pairs differ: ICU4C's numeric order of such digits depends on the locale) and `ignorePunctuation: true` (and Thai, where it is the default), where ICU4X ignores a punctuation or space character followed by a spacing combining mark and ICU4C does not.

So grapheme and sentence segmentation, and collation without `numeric` and `ignorePunctuation`, could be exact with ICU4X; the compiler does not support them yet. Word segmentation and the two collation options cannot be made exact with ICU4X 2.3.

## Not supported

String methods not listed on this page fail at conversion. The [native frontend](../native-frontend.md) supports a smaller string subset.
