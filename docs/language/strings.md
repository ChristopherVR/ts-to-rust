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
- `String.fromCharCode()` and `String.fromCodePoint()`, also of spread arrays and typed arrays (`String.fromCharCode(...bytes.subarray(0, 4))`, `String.fromCodePoint(first, ...rest)`). After evaluating its arguments, `String.fromCodePoint` raises a catchable `RangeError` for the first value outside the integer range 0 through 0x10FFFF. Surrogates are accepted.
- `.startsWith(needle, position?)`, `.endsWith(needle, position?)`, `.includes(needle, position?)`, `.indexOf(needle, position?)`. Search needles must be strings and positions must be numeric; the default end of `.endsWith()` is the input's length.
- `slice`, `substring` and `substr` treat an optional end or length of `undefined` as omitted. An explicit `NaN` still converts to zero.
- `trim`, `trimStart`, `trimEnd`, `trimLeft`, `trimRight`, `concat`, `toUpperCase`, `toLowerCase`, `substring`, `padStart`, `padEnd`, `repeat`, `lastIndexOf` and `split`.
- `toLocaleLowerCase` and `toLocaleUpperCase`, as V8 maps case: the language of the first requested locale, or of the host's [default locale](dates.md#the-default-locale) when there is none (or the list is empty), chooses Turkish and Azerbaijani (dotted and dotless i), Lithuanian (the dot above kept or removed), or Greek upper casing (ICU's: accents removed, a dialytika added, the iota subscript written out); every other language maps as `toLowerCase`/`toUpperCase` do. A locale is a literal, a `string`, an optional string or a string array (not an `Intl.Locale`); only the first of a list is read, and a tag Node.js rejects throws its catchable `RangeError`. A literal locale of another language is the plain mapping and needs no crate; the others include a small runtime (and, for the default locale, the `current_locale` crate on Windows). The tables come from Node's own `normalize` and Unicode properties (`scripts/locale-case.mjs`).
- `toString()`, `valueOf()` and `toLocaleString()` of a string are the string. `String()` is the empty string.
- The HTML methods of Annex B (`anchor`, `big`, `blink`, `bold`, `fixed`, `fontcolor`, `fontsize`, `italics`, `link`, `small`, `strike`, `sub`, `sup`), with `"` in the attribute written as `&quot;`.
- A literal `undefined` as the last argument of `indexOf`, `lastIndexOf`, `includes`, `startsWith`, `endsWith`, `split`, `padStart` or `padEnd` is an omitted argument.
- `text.replace(pattern, replacement)` and `replaceAll` with a string pattern (literal or runtime) and a string replacement: the first (every) occurrence, with the replacement's `$$`, `$&`, `` $` `` and `$'` patterns as in JavaScript.
- `text.at(i)`: the code unit at a relative index (counted from the end when negative), `undefined` outside the string.
- `text.isWellFormed()` and `text.toWellFormed()`: test whether `text` contains lone UTF-16 surrogates, or replace each lone surrogate with U+FFFD.
- `text.normalize(form?)` with NFC by default, NFD, NFKC or NFKD (literal or runtime form). The decompositions, compositions and combining class order are generated from Node's own `normalize` by `scripts/normalize-unicode.mjs` (`native/src/normalize_unicode.rs`), so results match the Node version the compiler targets (Unicode 17). An invalid form throws a catchable `RangeError`.
- `` String.raw`...` ``: the template's raw text (line terminators read as `\n`) with the substitutions converted to strings.
- A `string` (or optional string) parameter of a function that is not exported, not used as a value, not `async` and not a generator is lent to it by reference when the function never reassigns it and no closure or callback reads it: a call copies nothing, and the function copies the string only where it keeps it (stores, returns or pushes it). `text ?? 'fallback'` is read in place.
- A trimmed string that is only compared, measured or searched (`line.trim() === ''`, `s.trim().length`) is read in place, without a copy. Strings passed to a function or array as the last use of a `for...of` element of a fresh array (`for (const line of text.split('\n')) stats.addLine(line)`) are moved instead of copied.
- A direct `text.split(separator).join(joiner?)` is lowered as one UTF-16 transformation with no intermediate array. The separator and any explicit joiner must be strings; the default joiner is a comma. Empty pieces, empty separators and non-overlapping matches follow JavaScript. For this idiom, split limits, regular expressions, optional calls and first-class split arrays remain outside the lowering.
- Comparisons with `<`, `<=`, `>` and `>=` by UTF-16 code units.
- `a.localeCompare(b)`, with or without locales and options, is [`Intl.Collator`](#intlcollator-and-intlsegmenter)'s `compare`.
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
- `String(x)` and template literals convert numbers, booleans, optional values (`"undefined"` when missing), `null`, primitive unions and caught errors as JavaScript does. Arrays convert as `join()` joins them, with commas: arrays of strings, numbers, booleans, dates and bigints, arrays of unions of strings, numbers and booleans (`[n, text]`), arrays of such arrays, arrays of tuples, any of them optional (`String(result.value)` of a read result after `done` is `"undefined"`). `join` takes the same arrays (`[n, n + 1, text].join(' ')`).

## JSON.stringify

`JSON.stringify(value, undefined | null, space?)` writes the value as V8 does, from its checked type:

- Numbers in their shortest round-trip form, with `NaN` and the infinities as `null` (and `-0` as `0`); booleans; strings quoted with JSON's escapes (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, other control characters as `\u00xx`, lone surrogates as `\udxxx`).
- Arrays and tuples, with `undefined` elements written as `null`; string-keyed dictionaries in their property order; records with `undefined` fields left out; `null` values.
- Dates through `toJSON`: the ISO string, or `null` for an invalid date. `Map` and `Set` have no own properties: `{}`. Typed arrays are objects of their indexes (`{"0":1,"1":2}`).
- `space` as a number (up to 10 spaces) or a string (its first 10 code units) lays the text out as JavaScript does; empty arrays and objects stay `[]` and `{}`.
- A value that may be `undefined` gives `undefined` for it, as in `JSON.stringify(found) ?? 'none'`. One that may be `null` as well fails at conversion: test it for `undefined` first. `JSON.stringify(undefined)` written out is `undefined` too (a use that needs a string fails at conversion), and `JSON.stringify(null)` is `'null'`. TypeScript types the result `string`: a use of any other call that needs a string panics on `undefined`.

A record's keys follow [JavaScript enumeration order](records.md#records). Array indices come first in ascending order, then the remaining string keys in each object's creation order. Two literals of the same type can produce different JSON key orders. A leading spread preserves the source order. Conversion fails when the order cannot be tracked, for example with a later spread that brings keys the object may not have yet, an optional spread property whose presence changes another key's position, or records built by interop. Replacers, class instances, function fields, values that may be `undefined` at the top level (the call would return `undefined`) and `toJSON` methods other than `Date`'s fail at conversion too.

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
- An assignment can be used as a value, as in `while ((m = re.exec(s)) !== null)`: of a mutable local, of a local shared with closures, or of a local array, dictionary, `Map` or `Set`. A collection value that is only read in place (`(row = next()).length`, `(list = map.get(k)) !== undefined`) is a copy; one kept or changed (`const b = (a = [1]); b.push(2)`) makes the program hold collections of that kind as [shared handles](sharing.md). Of a function local it fails at conversion.

### RegExp objects

A `RegExp` is an object with identity and a mutable `lastIndex`, so it compiles to a shared handle (`self::__tsr_regex::RegExp`, an `Arc`, `Send` and `Sync`): every reference sees the same `lastIndex`, and `===` compares identity. RegExp values can be passed, returned, stored in locals, records, class fields, arrays and module data (`const RE = /x/g` at module level is built once, when first used; a module-level `let` holds one as module state).

- Each evaluation of a literal, or of `new RegExp('source', 'flags')` with literal arguments Node accepts, is a new object over the literal's static program.
- `new RegExp(pattern, flags?)` and `RegExp(pattern, flags?)` with computed strings compile at run time (`native/src/regex_compile.rs`, a port of V8's parser with Annex B), with the Unicode data of `native/src/regex_unicode.rs` generated from Node by `scripts/regex-unicode.mjs`. `RegExp.escape(text)` escapes strings using ECMAScript 2025 pattern escaping. An invalid pattern or flags throw V8's `SyntaxError` (`Invalid regular expression: /(/: Unterminated group`, `Invalid flags supplied to RegExp constructor 'gg'`), an error like a `throw`: the function returns it and a `try` can catch it, in this function or a caller. `new RegExp(re)` copies a RegExp and `new RegExp(re, flags)` compiles its source with new flags; `RegExp(re)` is `re` itself.
- `c ? /a/g : /b/` (also nested, or held by a `const`) is a `RegExp` too, wherever one is taken: `path.split(windows ? /[\\/]/ : /\//)`, or an `exec` loop reading and setting its `lastIndex`. A choice only used in `test` and `exec`, of literals that are neither global nor sticky and by a condition nothing can change, calls the chosen static program directly.
- A module constant made with `new RegExp(...)` from other constants (`new RegExp(WORD.source, 'u')`), or chosen by them, takes the source and flags it has when the modules load.
- `source` (escaped as V8 does: `(?:)`, `\/`, `\n`), `flags`, `global`, `ignoreCase`, `multiline`, `dotAll`, `unicode`, `unicodeSets`, `sticky`, `hasIndices`, `toString()` and conversion to a string; `lastIndex` reads and writes (`re.lastIndex = n` also as a value).
- `re.test(s)` and `re.exec(s)` follow RegExpBuiltinExec: a global or sticky regex starts at `lastIndex` (ToLength), advances it past the match and resets it to 0 on failure, so `exec` loops and stateful `test` behave as in JavaScript. With `u`, an empty match advances by a code point, and a `lastIndex` inside a surrogate pair steps back to its start, as V8 does.
- `s.match(re)` (all matches for a global regex), `s.matchAll(re)` (a copy of the regex from its `lastIndex`), `s.search(re)` (`lastIndex` restored), `s.replace(re, replacement)` and `replaceAll` with `$` patterns or a function, and `s.split(re, limit?)` (a sticky copy) follow their `Symbol.match`/`matchAll`/`search`/`replace`/`split` algorithms. `matchAll` and `replaceAll` of a regex that is not global throw V8's `TypeError`.
- `s.match(text)`, `s.matchAll(text)` and `s.search(text)` compile the string as a pattern at run time, as JavaScript does.
- A `const` regex used only in calls that cannot observe its `lastIndex` (a non-sticky `match`, `replace`, `matchAll`, `search` or `split`, or `test`/`exec` of a regex that is neither global nor sticky) has no Rust value: those calls use the static program directly.
- The match of a global `s.match(re)` with a `RegExp` value is the list of matches: `m[i]` and `m.length` read it, and `m.index` and `m.groups` are `undefined` (`index` of a `RegExpMatchArray` is optional in TypeScript's types). The array a global `match` of a literal returns becomes such a match where one is expected (passed to a `RegExpMatchArray` parameter, for example).
- The `v` flag (unicodeSets, TypeScript target ES2024) works in literals and at run time: nested classes, `--` and `&&`, and strings with `\q{..}` (matched longest first). Under `i`, a single character of `\q{..}` matches only its simple case folding, as in V8 (`/[\q{K}]/vi` matches `k` but not `K`). The properties of strings `\p{RGI_Emoji}`, `\p{Basic_Emoji}`, `\p{Emoji_Keycap_Sequence}`, `\p{RGI_Emoji_Modifier_Sequence}`, `\p{RGI_Emoji_Flag_Sequence}`, `\p{RGI_Emoji_Tag_Sequence}` and `\p{RGI_Emoji_ZWJ_Sequence}` match V8's sequences exactly (generated from Node, which accepts each one, over the Unicode emoji data files of its Unicode version), longest first, in and outside classes; a literal that uses one compiles at run time, where that data is.

## `Intl.Collator` and `Intl.Segmenter`

`Intl.Collator`, `localeCompare(that, locales, options)` and `Intl.Segmenter` with `granularity: 'grapheme'` or `'sentence'` run on [ICU4X](https://github.com/unicode-org/icu4x) 2.4 (`icu_collator` 2.4.1, `icu_segmenter` 2.4.0). Node.js 24.14.1 collates and segments with ICU4C 78.2 (CLDR 48.0, Unicode 17.0). The data comes from `icu4x-datagen` 2.3.0 (CLDR 48.2, Unicode 17), the release closest to Node.js's, with Han ordered by radical and stroke as ICU4C does (`--collation-root-han unihan`).

Word segmentation (`granularity: 'word'`) does not use ICU4X, whose word boundaries differ from ICU4C's (next to Hangul, and in its dictionary segmentation of Chinese, Japanese and Thai, which takes the longest word where ICU4C finds the best split). The runtime has a port of ICU4C's own word break iterator and its dictionary break engines for Thai, Lao, Burmese, Khmer, Chinese and Japanese, and runs them on the word break rules and dictionaries of Node.js's ICU data (`node scripts/icu-word-data.mjs` extracts them into `native/src/host/icu_word.bin`). Normalization and Unicode properties come from `icu_normalizer` and `icu_properties` 2.4.0.

Options are literals or finite unions of them, resolved at conversion with the compiler's Node.js. Locales follow the rules of the other `Intl` objects: literals and finite unions are resolved at conversion, and a `string`, `string[]` or missing locale is [resolved when the program runs](numbers.md#locales-known-only-at-run-time). `resolvedOptions()` of a `const` collator or segmenter gives Node.js's record.

- `new Intl.Collator(locales, options)` with `usage: 'sort'`, `sensitivity`, `caseFirst`, `collation` (or a `-u-co-` locale extension) and `numeric`. `compare(a, b)` gives -1, 0 or 1. `compare` can be passed to `sort` without its object, as JavaScript's bound `compare` can (`words.sort(collator.compare)`, `words.sort(new Intl.Collator('de').compare)`). A collator is a value: it can be stored or passed to functions.
- `a.localeCompare(b, locales, options)` is `new Intl.Collator(locales, options).compare(a, b)`.
- Without a locale (`new Intl.Collator()`, `a.localeCompare(b)`, `new Intl.Segmenter()`), and with a locale known only when the program runs, the program carries the collator or segmenter of every locale of the converting Node.js and takes the requested (or the host's default) one, with its tailoring and its `-u-co`, `-u-kf` and `-u-kn` keywords, as Node.js does. It stops, naming the reason, for the collations listed below (Thai, Assamese, Konkani, Marathi, Odia, the `emoji` collation and `en-US-u-va-posix`). So such a program carries every collation tailoring: about 2.3 MB of Rust source for a `localeCompare` without a locale.
- `new Intl.Segmenter(locales, { granularity })`: `segment(text)` gives the segments, which `for...of`, spread and `Array.from` iterate. Each segment has `segment`, `index` and `input`, and with word granularity `isWordLike`. `en-US-u-va-posix` uses ICU's POSIX word rules, as Node.js does (`a.b` is three segments). `containing(index)` gives the segment that holds a code unit, or `undefined` (the index is converted as JavaScript does: a missing index or `NaN` is 0). The segments are an array in the compiled program, so they can only be iterated, searched with `containing`, stored, or passed to and returned from functions; other uses (`Array.isArray`, `typeof`, printing them) fail at conversion. When the program never reads a segment's `input`, the segments do not hold a copy of the text.
- A program that names its locales carries only their data. The data is stored in the generated module as base64 and decoded the first time a collator or segmenter is used. A collator of named locales carries the root collation data, about 785 KB of Rust source (a Windows `x86_64` release binary grows by about 830 KiB, from 275 KiB to 1,107 KiB for a program that compares two strings). Locales with their own tailoring add more: about 160 KB for `zh`, 125 KB for `ja`, 330 KB for `ko`, and 2 to 10 KB for most others. Grapheme segmentation adds about 25 KB of source and sentence segmentation about 32 KB; together they add about 83 KiB to the release binary. Word segmentation adds about 4.1 MB of source: the word break rules (about 31 KB) and every dictionary (about 4 MB, most of it Chinese and Japanese), since the text is known only at run time.

ICU4X was measured against Node.js on random text (`scripts/icu-check.mjs`; `test/intl-icu.test.mjs` runs the same programs at a smaller size). The word segmentation port matched Node.js's boundaries and `isWordLike` in all of more than 400,000 random texts (Latin, Hangul, Han, kana, Thai, Lao, Khmer, Burmese, emoji, numbers, punctuation and unpaired surrogates mixed, many with words from each dictionary, up to 600 pieces long) for `en`, `ja`, `th`, `ko` and `en-US-u-va-posix`. Grapheme and sentence segmentation matched in every locale (200,000 segmentations of random text in 20 locales, with unpaired surrogates, CRLF, emoji sequences and sentence punctuation of many scripts). Collation matched for every locale and collation type (about 5 million comparisons over 301 locales and collation types with 8 option sets, and every string of one or two letters of each Brahmic script) except in the cases below, which fail at conversion or stop the program:

- Word segmentation stops the program on a run of Chinese or Japanese text that starts with `ー` (U+30FC), `ｰ` (U+FF70), `ﾞ` or `ﾟ` (U+FF9E, U+FF9F) when the result depends on the history of the Node.js process: ICU gives these characters to its Chinese and Japanese engine only if the process has made that engine before (Node.js splits `ー碹` as one segment in a fresh process and as two after segmenting other Japanese text). The runtime segments such a text both ways and stops only when the two differ (about 1 in 1,000 of the random texts above starts such a run, and fewer differ).
- `containing(index)` fails at conversion in a program that segments by word. ICU's `containing` can find other word boundaries and `isWordLike` values than iteration: in Thai text and next to Han characters that are not ideographs (`々`, the Kangxi radicals), mostly after earlier `containing` calls on the same segments. Iterate the segments instead.
- `ignorePunctuation: true` fails at conversion, and so do Thai locales, where it is the default: ICU4X ignores a punctuation or space character followed by a spacing combining mark, and ICU4C does not.
- `usage: 'search'` fails at conversion: ICU4X's search collation orders Hangul jamo differently (18 of 81,600 pairs differed).
- Assamese, Konkani, Marathi and Odia collation fails at conversion: CLDR moves the conjunct ksha (`क्ष`, `ক্ষ`, `କ୍ଷ`) after the other consonant clusters in these languages, and ICU4X leaves it where the root collation puts it. Every other locale sorted every string of one or two letters of each Brahmic script (about 65,000 strings, with and without a virama) as Node.js does.
- The collation of `en-US-u-va-posix` (the default of a host in the C or POSIX locale) fails at conversion: ICU4X has no data for it.
- The `emoji` collation (`-u-co-emoji`) fails at conversion: ICU4X orders some emoji sequences differently (628 of 537,600 pairs differed).
- A `numeric: true` collator stops the program when it compares a string with a decimal digit outside ASCII (Arabic-Indic, Devanagari, fullwidth and other digits): ICU4C's numeric order of those depends on the locale, and 114 of 6,511 such pairs differed. With ASCII digits only, 716,800 random pairs matched.
- Any collator stops the program when it compares a string with an unpaired surrogate: ICU4X orders one as U+FFFD, ICU4C as an unassigned code point. Segmenters handle unpaired surrogates as Node.js does.
- A segmenter's `[Symbol.iterator]` called directly is not supported. `Intl.Collator.supportedLocalesOf`, `Intl.Segmenter.supportedLocalesOf` and the other [`Intl` lists](numbers.md#intl-lists) take literal arguments.

To regenerate the data (`native/src/host/icu_data.bin` and `src/icu-data.mjs`) after a Node.js upgrade, run `node scripts/icu-data.mjs` with the `icu4x-datagen` that matches Node.js's ICU version.

## Not supported

String methods not listed on this page fail at conversion. The [native frontend](../native-frontend.md) supports a smaller string subset.
