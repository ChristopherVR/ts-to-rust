---
title: Numbers and operators
---

# Numbers and operators

## `number`

TypeScript `number` maps to `f64`, including signed zero, infinities and NaN from runtime arithmetic, and the `NaN` and `Infinity` globals (also in module constants; other constant arithmetic must stay finite).

- Numeric radix literals (`0x`, `0o`, `0b`) support exact integers through 2^53.
- Operations with equal operands such as `x / x` and `x === x` stay as written (they test for NaN) and still pass Clippy.
- `Number(text)` and `Number(b)` of a boolean are described under [Strings](strings.md#conversions).
- Number-to-string conversions (`String(n)`, template literals, `+` with a string) follow JavaScript.

### Number constants and tests

The compiler recognizes `Number.EPSILON`, `Number.MIN_VALUE`, `Number.MAX_VALUE`, `Number.MIN_SAFE_INTEGER`, `Number.MAX_SAFE_INTEGER`, `Number.NaN`, `Number.NEGATIVE_INFINITY` and `Number.POSITIVE_INFINITY` in functions and module constants.

`Number()` and `Number(null)` give positive zero. `Number(undefined)` gives NaN. A number's `valueOf()` preserves the original value, including negative zero.

`Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger` and `Number.isNaN` evaluate their argument once and return `false` for nonnumbers, including missing optional values and nonnumeric members of a union. For example, `Number.isFinite('12')` and `Number.isNaN('NaN')` both return `false`.

The global `isFinite` and `isNaN` first convert the argument to a number, as unary `+` does. TypeScript declares a numeric parameter for both globals. For a statically typed string, use `isFinite(+text)` or `isNaN(Number(text))`. With a dynamic string such as `JSON.parse('"12"')`, `isFinite` returns `true`.

These conversions and `Number(value)` support strings, booleans, numbers, Dates and their unions, including optional and nullable values. A Date converts to its timestamp. Arrays of numbers, booleans or strings convert through their comma-separated text, so `+['42']` gives `42` and `Number([1, 2])` gives NaN. Class instances use the number hint for primitive conversion. Only explicit `Number(value)` supports a `bigint` argument.

## Formatting numbers

| Method | Behaviour |
|---|---|
| `n.toString()`, `n.toString(radix)` | The shortest round-tripping decimal form; any other radix from 2 to 36 follows V8's `DoubleToRadixCString` (fraction digits up to the double's own precision). The radix may be computed at run time. |
| `n.toFixed(digits)` | `digits` from 0 to 100 (omitted is 0); values of magnitude 1e21 and above use `toString`. |
| `n.toExponential(digits)` | `digits` from 0 to 100; omitted gives as many digits as needed (the shortest round-tripping digits). |
| `n.toPrecision(precision)` | `precision` from 1 to 100; omitted is `toString`. Exponential form when the exponent is below -6 or at least the precision. |

Rounding is exact: the digits come from the double's exact decimal expansion, and a value exactly halfway between two results takes the larger magnitude (`(2.5).toFixed(0)` is `"3"`, `(1.005).toFixed(2)` is `"1.00"` because 1.005 is slightly below it), as the specification and V8 require. Negative zero formats without a sign; a negative value that rounds to zero keeps it (`(-1e-7).toFixed(2)` is `"-0.00"`). The digits argument goes through ToIntegerOrInfinity (`NaN` is 0, fractions truncate).

Out-of-range digits or a radix outside 2 through 36 raise a catchable `RangeError`. With a non-finite receiver, `toPrecision` and `toExponential` return its text before checking the digit range. `toFixed` and `toString` still check their arguments.

## Locale formatting

`n.toLocaleString(locales, options)`, `new Intl.NumberFormat(locales, options).format(n)` (also without `new`, or on a `const` bound to the formatter) and `new Intl.PluralRules(locales, options).select(n)` take locales as a literal, a list of them, expressions whose type is a finite union of literals, or any `string`, `string[]` or missing value [known only at run time](#locales-known-only-at-run-time); options as an object literal or a record whose values are literals or finite unions, or [known only at run time](#options-known-only-at-run-time) for digit counts and currency codes. Every combination is resolved at conversion by the compiler's ICU into a format the program carries; an invalid choice made at run time throws Node.js's catchable `RangeError` or `TypeError`, and an invalid literal fails at conversion.

```ts
const price = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });

export function label(amount: number, compact: boolean): string {
  return compact ? amount.toLocaleString('en', { notation: 'compact' }) : price.format(amount); // "1.2K", "1.234,50 €"
}
```

Supported options: `style` (`decimal`, `percent`, `currency` with `currency`, `currencyDisplay` and `currencySign`, `unit` with `unit` and `unitDisplay`), `notation` (`standard`, `compact` with `compactDisplay`, `scientific`, `engineering`), `minimumIntegerDigits`, `minimumFractionDigits`, `maximumFractionDigits`, `minimumSignificantDigits`, `maximumSignificantDigits`, `roundingPriority`, `roundingIncrement`, `roundingMode` (all nine modes), `trailingZeroDisplay`, `useGrouping` (`true`, `false`, `'always'`, `'auto'`, `'min2'`), `signDisplay` (all five), `numberingSystem` and locale extensions such as `-u-nu-deva`. `Intl.PluralRules` takes `type` (`cardinal`, `ordinal`) and the digit options. A property of `resolvedOptions()` read directly is a constant (see [`Intl.DateTimeFormat`](dates.md#intldatetimeformat)).

The compiler asks ICU for the format's digits, separators and grouping (including the Indian 3;2 grouping and minimum grouping digits), its rounding settings, the text around the number for each sign, and for compact notation each magnitude's divisor and text. Where the text depends on the plural form (`1 kilometer`, `2 kilometers`, `1 Million`, `2 Millionen`), it also takes the locale's CLDR plural rules from a table in the compiler, chosen by agreeing with `Intl.PluralRules` on several hundred probes. It then checks a JavaScript copy of the run-time formatter against ICU on several hundred values (ties, limits, every magnitude, random values); any difference fails at conversion.

Scientific and engineering notation work as ICU does: the number is scaled to one leading digit (engineering: one to three, with an exponent that is a multiple of three), rounded with the digit options (by default to three fraction digits), and scaled again when rounding carries into the next digit (`999.95` is `1E3`). The compiler takes the exponent separator and the sign of a negative exponent from ICU (`E`, `×10^`, `أس` with a direction mark). A format whose unit or currency name changes with the plural form of a scaled number (French `1E-3 euros`) fails at conversion.

`format` and `formatToParts` also take a `bigint` or a string, which Node.js formats exactly rather than as a double: `format('123456789012345678901234567890.5')` keeps every digit, and `format(10n ** 30n)` is `1,000,000,000,000,000,000,000,000,000,000`. A string is trimmed of white space and read as a number literal (`'1e3'`, `'.5'`, `'0x1F'`, `'-0'`, `'Infinity'`; empty text is 0). Other text formats as `NaN`, and decimal text too large for a double as `∞`, as in Node.js. A string argument is typed `Intl.StringNumericLiteral` (TypeScript's type for it; `s as Intl.StringNumericLiteral` for a `string`). `n.toLocaleString(locales, options)` of a `bigint` is also exact. The compiler checks each format on several dozen strings and bigints when the program formats exact values.

Rounding is ICU's, which is not `toFixed`'s: ICU rounds the shortest decimal that round-trips the double, so `(1.005).toLocaleString('en', { maximumFractionDigits: 2 })` is `1.01` where `(1.005).toFixed(2)` is `1.00`. With a `roundingIncrement` other than 1 and 5 (2, 25, 50, ...) ICU first approximates the double with 15 to 17 digits, and compiled code does the same. Plural forms follow ICU's operands, including its truncation of the integer part to its last 18 digits (`1e21` takes the singular in French).

`new Intl.RelativeTimeFormat(locales, options).format(value, unit)` works the same way, with `numeric` (`always`, `auto`), `style` and `numberingSystem`, and a unit that is a literal or a finite union of literals (`'day' | 'days' | 'week'`). The number is formatted as the locale's decimal format (rounded half to even, as ICU does there), and with `numeric: 'auto'` the locale's phrases replace offsets whose hundredfold rounds to -2, -1, 0, 1 or 2 (`yesterday`, `today`, `übermorgen`; `1.004` days is `tomorrow`, as in Node.js). A value that is not finite throws Node.js's `RangeError`. `formatToParts(value, unit)` gives the phrase as one `literal` part, or the number's parts with their `unit` (singular: `day` for `'days'`) and the literals around them, as `Intl.RelativeTimeFormatPart` records (read `unit` after `'unit' in part`).

An `Intl.RelativeTimeFormat` is also a value. It then carries the format of all eight units, and the unit is chosen when the program runs, so it can be a `string`: a unit that is not one of the eight, singular or plural, throws Node.js's `RangeError` (`Invalid unit argument for Intl.RelativeTimeFormat.prototype.format() 'fortnight'`), after the check that the value is finite.

`Intl.NumberFormat`'s `formatToParts(n)` gives ICU's parts (`integer`, `group`, `decimal`, `fraction`, `currency`, `unit`, `compact`, `percentSign`, `minusSign`, `plusSign`, `literal`, `nan`, `infinity`, `exponentSeparator`, `exponentMinusSign`, `exponentInteger`) as an array of `{ type, value }` records. `formatRange(start, end)` and `formatRangeToParts` (with each part's `source`) match Node.js: the compiler takes, for each pair of the format's prefix and suffix texts, ICU's approximately sign (`~$5`) and range pattern (`$3 – $5`, `3–5 %`, `3 – 5 km`), checks them on every pair of sample values, and a pair the samples did not show panics with a clear message. A `NaN` start or end throws Node.js's `RangeError`.

Formatters are values: `const fmt = new Intl.NumberFormat(...)` can be stored in variables, fields and maps, passed to and returned from functions, and used in loops and callbacks; each carries its resolved format. `resolvedOptions()` as a whole is a record. `Intl.PluralRules`, `Intl.RelativeTimeFormat`, `Intl.ListFormat` and `Intl.DisplayNames` values work the same way.

`new Intl.ListFormat(locales, { type, style }).format(list)` and `formatToParts(list)` take an array of strings. The compiler takes the locale's two-item, start, middle and end patterns from ICU, including the Spanish `e`/`u` and Hebrew `ו-` forms chosen by the next item, and checks them on a few hundred lists. `new Intl.DisplayNames(locales, { type, style, fallback, languageDisplay }).of(code)` takes a literal code or a finite union of literal codes; each name is taken from ICU at conversion.

For a code of type `string`, and for an `Intl.DisplayNames` held as a value, the program carries a table of every name of the type, for each locale and option choice the program names (every locale's for a locale known only at run time): the regions (`AA` to `ZZ` and `000` to `999`), scripts (`Aaaa` to `Zzzz`), currencies (`AAA` to `ZZZ`), date-time fields and calendars that have a name in ICU. As in V8, a code that is not well formed for the type (`'USA'` for a region, `'Lat'` for a script) throws `RangeError: invalid_argument`, regions and scripts are looked up only in their canonical case (`'us'` has no name and falls back to `'us'`), and currencies in any case. Language codes have no such bound, so a `string` code or a value of that type fails at conversion.

Patterns that spell their number out (French compact long `mille`, Arabic `يوم` for one day, Hebrew `לפני שנייה`) are formatted as ICU does, without the number's parts.

Fails at conversion: other option values of type `string`, scientific formats whose unit or currency name depends on the plural form, ranges of scientific formats whose exponent has a direction mark (Arabic, Persian), `Intl.PluralRules`' `select` of a string or `bigint`, and an `Intl.DisplayNames` of type `language` or `calendar` with a `string` code or as a value. [`Intl.Collator` and `Intl.Segmenter`](strings.md#intlcollator-and-intlsegmenter) are described with strings.

### Locales known only at run time

A locale typed `string`, `string | undefined`, `string[]` or `string | string[]` (the type of an `Intl.LocalesArgument` parameter), and a missing locale, are resolved when the program runs:

```ts
export function price(amount: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(amount);
}
```

The compiler compiles the call's format for every locale Node.js has (about 950 for numbers), and the program carries the distinct formats with a table of locale tags. At run time the tags are validated as V8 validates them (`RangeError: Incorrect locale information provided` or `Invalid language tag: ...`), canonicalized with ICU's aliases (`iw` is `he`, `sh` is `sr-Latn`), and looked up as ECMA-402 looks them up (`de-XX` formats as `de`); without a requested locale the program takes the host's default locale, as Node.js does. A tag's `-u-` keywords are honoured for the values the program was compiled for: `nu` of `latn`, `arab` and `arabext`, a date's `ca` of the calendars its locale prefers (`Intl.Locale(tag).getCalendars()`) and `gregory`, and any value the program names in a string literal (`'ja-JP-u-ca-japanese'`, `'en-u-hc-h23'`). Another value chosen at run time panics with a message naming it. So do the few formats Node.js itself cannot make (Burmese dates in another calendar) or the compiler cannot reproduce (Dzongkha's medium date, which mixes two numbering systems; the Chinese calendar with an `era` option). Tags with a `t` extension, or with rare combinations of deprecated variants, that the run-time canonicalizer cannot reproduce panic rather than format differently.

The tables are part of the generated source, only in programs that use a run-time locale: a plain `toLocaleString(locale)` adds about 0.2 MB, a relative time formatter about 1 MB, and display names of regions or currencies about 2 MB each. Conversion takes a few seconds for numbers and plural rules, about a minute for display names and a few minutes for a relative time formatter. Like every compiled format, they are those of the converting Node.js's ICU, not of the Node.js the program's original would run on.

### Options known only at run time

The digit options (`minimumIntegerDigits`, `minimumFractionDigits`, `maximumFractionDigits`, `minimumSignificantDigits`, `maximumSignificantDigits`) of a number format can be any `number` (or `number | undefined`): the program applies them as ECMA-402 does, with Node.js's `RangeError` for values out of range. A `roundingIncrement` other than 1 then fails at conversion.

`currency` can be any `string` with a literal locale or a finite union of locales: the program carries the format of every currency ICU formats differently from a code it does not know (about 300) and one for the other codes, and throws Node.js's `RangeError: Invalid currency code : ...` for a code that is not three letters. Such a format adds about 40 to 150 KB of source (more for names than symbols), and takes literal digit options. With a `string` or missing locale too, the program carries each locale's symbols and layouts for every currency ICU names, which adds about 1.4 MB of source and one to two minutes to the conversion; currency names (`currencyDisplay: 'name'`) and compact notation then fail at conversion.

A `const` (or a `let` nothing assigns) annotated with an Intl options type, such as `const opts: Intl.DateTimeFormatOptions = { month: 'long' }`, can be passed as options or spread into them: its literal values are read where it is used. Changing it, returning it, or passing it anywhere else but to a function as below fails at conversion.

A function of the program can take options in a parameter of such a type. Every call must be by name and write its options as an object literal of literals, variables of a finite union and another such variable spread first, a choice of these, or an options parameter or constant of its own; the function can read a property (`options.month ?? ''`), make a constant of the options with other properties, pass them on and give them to a formatter:

```ts
function name(date: Date, locale: string, options: Intl.DateTimeFormatOptions, utc: boolean): string {
  const all = utc ? { ...options, timeZone: 'UTC' } : options;
  return new Intl.DateTimeFormat(locale, all).format(date);
}
export const month = (date: Date, locale: string, width: 'long' | 'short') => name(date, locale, { month: width }, true);
```

The program carries the format of each set of options its calls give, not of every combination of their values, and at most 32 sets for one parameter. With a `string` locale that is a format for every locale and set: the 12 sets of a function for month and weekday names take about 8 MB of source. A function exported by the entry module, whose callers are not known, takes a record of literal unions instead. Changing the options, comparing or keeping them, and passing options that may be `undefined` to a parameter with a default fail at conversion.

```ts
export function money(amount: number, currency: string, places: number): string {
  return amount.toLocaleString('en-US', { style: 'currency', currency }) + ' '
    + amount.toLocaleString('en-US', { maximumFractionDigits: places });
}
```

### `Intl` lists

`Intl.supportedValuesOf(key)`, `Intl.getCanonicalLocales(tags)` and each constructor's `supportedLocalesOf(tags)` take strings (or an array of strings), literal or known only at run time, and no options. The lists are those of the compiler's Node.js, as compiled formats are, with Node.js's `RangeError` for an invalid tag or key. A tag chosen at run time is [canonicalized](#locales-known-only-at-run-time) by the program; canonicalizing its `tz`, `rg` or `sd` key, or one of the rare forms the program does not canonicalize, stops it.

## Integer operators

JavaScript integer operators `&`, `|`, `^`, `<<`, `>>`, `>>>` and `~`, plus their compound assignments, convert operands with ECMAScript ToInt32 (ToUint32 for the left side of `>>>`), mask shift counts to five bits and return a number. NaN, infinities, fractions, negative zero and values beyond 2^53 match JavaScript bit for bit.

## Integer arithmetic

A `number` is an `f64`, but where the compiler proves that a value is always an integer in a known range, the generated code computes it with Rust integers (`i32`, `u32` or `i64`) and converts to `f64` only where the value leaves that arithmetic. Values it starts from:

- the results of `&`, `|`, `^`, `<<`, `>>`, `>>>` and `~` (an `i32`, or a `u32` for `>>>`);
- typed array and `Uint8Array` element reads (`bytes[i]!`), and `.length`;
- integer literals, and number locals whose every assignment is such a value.

`+`, `-`, `*` and `%` of such values, `Math.min`/`Math.max`, conditionals and comparisons stay integers as long as every possible result is an integer of magnitude at most 2^53 (where `f64` arithmetic is exact, so the integer is the double JavaScript computes) and can never be `-0`: `*` needs non-negative factors, `%` a non-negative dividend. `x + x` of an int32 `x` is an `i64`, not a wrapping `i32` sum. The counter of a `for` loop whose condition bounds it (`for (let i = 0; i < bytes.length; i++)`, also `i + 2 < n`, `i += 3`, and counting down to a bound) is an integer when nothing else changes it, and so is a `while` loop's counter that its condition bounds and that one top-level update in the body changes (`while (i >= 0) { ...; i--; }`); locals of closures and callbacks are planned the same way, each body on its own. A sum that grows every iteration (`total += bytes[i]!`) stays an `f64`. Collections are assumed to hold at most 2^48 elements. Element reads and writes at an integer index skip the `f64` index checks, and a string constant indexed by an integer (`ALPHABET[n & 63]`) is read in place.

```ts
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
```

```rust
// Abridged names for the generated helper module and table.
pub fn crc32(data: &[u8]) -> f64 {
    let mut crc: i64 = 4294967295_i64;
    if !data.is_empty() {
        static POWERS: int_ops::BytePowers = std::sync::OnceLock::new();
        crc = i64::from(int_ops::xor_table(crc as u32, data, CRC_TABLE.as_slice(), &POWERS));
    }
    f64::from(((crc as i32) ^ (-1_i32)) as u32)
}
```

For this update with an immutable table, the first input of at least 4,096 bytes triggers a check that all 256 entries are linear under XOR. If so, the helper caches seven extra rows (7 KiB) and processes eight bytes at a time. Short inputs, incomplete groups, short tables and nonlinear tables use the original byte update. An empty input leaves the seed untouched and skips table initialization.

Each declaration gets its own range. Two loops that both declare `i` can use different types, so one loop can count by `0.5` while the other uses integers. Locals used inside closures or callbacks, and locals changed inside expressions (`x = i++`), stay `f64`.

### Numeric loops

A counted loop can establish that an indexed read is in bounds. For example, `i + 3 < bytes.length` protects four consecutive bytes starting at `i`. When all uses of the counter and input are those reads and the step is four, the loop can iterate complete four-byte chunks. The compiler leaves reads checked if an assignment or a call could invalidate the bound. An unproved `charCodeAt` still produces `NaN` outside the string.

For a sum of integer terms, the compiler bounds each term and the number of iterations. When all partial sums are exact, Rust can add several lanes at a time. Large or fractional totals retain JavaScript's addition order. The same rule applies to pairs of running totals. A recurrence such as `h = (h * 31 + byte) | 0` can use grouped wrapping products only when the original multiply and add are exact or explicitly wrap with `Math.imul`.

Small typed arrays used only for indexed reads, writes and length can have fixed storage. The compiler reserves up to 4 KiB for these arrays per function. An array returned to the caller still uses the normal collection representation. A private scratch array can become local only when the compiler proves full initialization before later use, with no alias or call that could observe an intermediate write.

An arithmetic `filter` or `map` feeding a numeric `reduce` can run in one loop. The compiler checks that callbacks depend only on their scalar arguments. Index arguments, side effects and calls keep the separate evaluation phases.

## Exponentiation

The `**` operator, `**=` on a number local and `Math.pow` follow V8:

- a NaN exponent, and an infinite exponent of a base of magnitude 1, give NaN;
- an exponent of 2 multiplies;
- an exponent of 0.5 is `Math.sqrt(x + 0)` (`Infinity` for `-Infinity`);
- other exponents call the C library's `pow`, as V8 itself does: V8 13.6 (Node.js 24) has its own fdlibm `pow`, but uses it only under `--no-use-std-math-pow`; by default it calls `std::pow`.

So results are those of a C library, and different C libraries differ in the last bit. Node.js on Windows links the C runtime statically, so its `pow` is the one of the runtime Node.js was built with, while compiled code calls the system's (`ucrtbase.dll`): over 2 million random and edge-case operand pairs (subnormals, huge and tiny exponents, negative bases with integer exponents), about 2 in 10,000 results differ from Node.js 24.14 in the last bit (`101 ** 8` is `10828567056280802` in Node.js, the correctly rounded `10828567056280800` in compiled code). Neither V8's fdlibm `pow` nor the static runtime of Visual Studio 2019 matches Node.js's either, so no portable algorithm reproduces it. On Linux and macOS, Node.js and compiled code both call the system's shared `libm`, so they agree on one machine (this was not measured).

The other `Math` functions do not use the C library: they are ports of V8's own code and match Node.js bit for bit (checked over a million random and edge-case arguments each).

## `Math`

The compiler applies [numeric conversion](#number-constants-and-tests) to `Math` arguments. For example, `Math.hypot(JSON.parse('"3"'), 4)` returns `5`. TypeScript's standard declarations still require numbers for statically typed arguments. The compiler rejects `bigint` arguments to `Math` functions.

`Math.min`, `Math.max` and `Math.hypot` accept mixed spreads of primitives, dates and objects with supported numeric conversions. Each spread exhausts its iterable before the next argument runs. Once all arguments have been evaluated, the call converts them to numbers from left to right. A later argument can therefore change what an earlier object's `valueOf()` returns. Removing an item from the original array leaves the values already spread into the call intact.

```ts
const values = [1, 9];
const largest = Math.max(...values, values.pop()! - 1); // 9
```

| Group | Functions | Behaviour |
|---|---|---|
| Constants | `Math.PI`, `Math.E` and the other `Math` constants | Literals. |
| Exact | `abs`, `ceil`, `floor`, `sqrt`, `trunc`, `round`, `sign` | JavaScript-compatible `round`; `sign` keeps the sign of zero. |
| Extrema | `min`, `max` (variadic) | JavaScript NaN and signed-zero behaviour, including mixed arguments and numeric iterables (`Math.min(0, ...xs, ...ys)`). With no elements, `min` returns `Infinity` and `max` returns `-Infinity`. |
| Transcendental | `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10`, `cbrt`, `hypot` (variadic, including mixed numeric spreads such as `Math.hypot(3, ...xs, ...terms())`) | V8's results bit for bit (see below). |
| Integer and floating-point conversions | `imul`, `clz32`, `fround`, `f16round` | `imul` and `clz32` use ToUint32 operands. `imul` multiplies modulo 2^32 and returns a signed 32-bit integer. `fround` and `f16round` round to binary32 and binary16 respectively, ties to even. TypeScript must include the `esnext.float16` library for `f16round`. |
| Random | `random` | V8's xorshift128+ generator (see below). |

**Transcendental functions.** The embedded `__tsr_math_ops` runtime ports V8 13.6's fdlibm code (`src/base/ieee754.cc`, including its `exp(1) === Math.E` special case, and FreeBSD's `cbrt` that V8 uses) and its `Math.hypot` builtin (infinities before NaN, then a compensated sum of squares scaled by the largest magnitude). Only the functions a program calls are emitted.

**`Math.random()`** is V8's xorshift128+ generator with its 53-bit conversion to a double in [0, 1). Its seed comes from the standard library's randomly keyed hasher and the clock, once per thread, so the sequence differs from Node's as it does between Node runs. Module data that calls it at load time still fails at conversion.

You can pass a unary `Math` method or `Math.pow`, `Math.atan2` or `Math.imul` directly when mapping or reducing numbers.

- In `map`, a unary method receives the element and a binary method also uses its index. For example, `[-2.5, 1.5].map(Math.round)` returns `[-2, 2]` and `[5, 6, 7].map(Math.pow)` returns `[1, 6, 49]`.
- In `reduce`, a unary method uses only the accumulator. A binary method uses the accumulator and current element. For example, `[3, 2].reduce(Math.pow, 2)` computes `(2 ** 3) ** 2`, giving `64`. An empty array returns the initial value unchanged.
- `Array.from` and typed array `from` pass exactly the element and index. For example, `Array.from([3, -1, 4], Math.min)` returns `[0, -1, 2]`. A length-only source passes `undefined` as each element. `Math.random` ignores both arguments and draws a fresh value each time.
- `map` and `reduce` also pass the source array. Direct `Math.min`, `Math.max` and `Math.hypot` callbacks convert it to a number, producing NaN for multiple elements. TypeScript normally rejects this extra argument. To select just two arguments, use `xs.reduce((a, b) => Math.min(a, b), Infinity)`.
- Numeric predicates such as `xs.filter(Math.abs)` use JavaScript truthiness. Zero and NaN are false.

Numeric function parameters can default to unary methods such as `Math.round` or binary methods such as `Math.pow`, `Math.atan2` and `Math.imul`. The parameter's signature must match the method's arity. For `Math.min`, `Math.max` and `Math.hypot`, use any fixed number of numeric arguments or a numeric rest parameter. For example, `op: (...xs: number[]) => number = Math.hypot` accepts both `op()` and `op(3, 4, 12)`, giving `0` and `13`. See [Functions](functions.md#function-values).

## Comparisons

Numbers compare as in JavaScript (NaN compares false). Strings compare with `<`, `<=`, `>` and `>=` by UTF-16 code units. `Object.is(a, b)` of two numbers is SameValue (NaN is itself, `0` differs from `-0`). Strings, booleans, bigints, symbols, `null` and `undefined` compare by strict equality. Different primitive types compare unequal after both operands run. Classes, dates and collections with shared handles compare by identity.

## `bigint`

`bigint` values are exact integers of any size (a runtime of their own, std-only, embedded in the output when used):

- literals (decimal, hex, octal, binary, with `_` separators) and `bigint` module data and constants (`const LIMIT = 2n ** 64n`), computed at compile time;
- `+ - * / % **`, `& | ^ ~ << >>` and unary `-`, with JavaScript's results: truncating division, a remainder with the sign of the dividend, two's complement bitwise operators and flooring right shifts; the compound forms (`+=`, `>>=`, ...) and `++`/`--` statements on `bigint` locals;
- comparisons of two `bigint`s, and `<`, `<=`, `>`, `>=`, `==`, `!=` between a `bigint` and a `number` by exact mathematical value (`NaN` compares false); `===` between a `bigint` and a `number` is false;
- truthiness (`0n` is falsy), `typeof`, `String(b)`, template literals, `b.toString(radix)`;
- `BigInt(number)` (a RangeError panic for non-integers), `BigInt(string)` (StringToBigInt: trimmed decimal or `0x`/`0o`/`0b`, empty is `0n`; otherwise a SyntaxError panic), `BigInt(boolean)`, `Number(b)` (rounded to nearest, ties to even);
- `BigInt.asUintN(bits, b)` and `BigInt.asIntN(bits, b)`.

Division or remainder by zero, a negative exponent, a result beyond V8's maximum size (2^30 bits, for `**`, `<<` and `asUintN`), `BigInt` of a non-integer, `BigInt` of text that is not an integer (a SyntaxError), a `toString` radix outside 2..36 and an `asUintN`/`asIntN` bit count that is not a safe index throw with JavaScript's names and messages: in a program with a `try` statement or async code they are errors a `catch` or rejection handler observes (see [Built-in RangeErrors](errors.md#built-in-rangeerrors)), elsewhere uncaught errors (panics). Operands that are literals proved in range never fail. Mixing a `bigint` and a `number` in arithmetic is a TypeScript error, as is `>>>` of `bigint`s, except on values of a generic type `T extends bigint`, where TypeScript types it a number: there it throws V8's TypeError ("BigInts have no unsigned right shift, use >> instead") once both operands are evaluated, catchable like the errors above. `DataView` 64-bit writes are covered under [Bytes](bytes.md#dataview).

## Branded numbers

A branded primitive (`number & { readonly [brand]: 'twips' }`, with no methods in the object part) is the primitive itself; see [Functions and closures](functions.md#generics-and-branded-types).
