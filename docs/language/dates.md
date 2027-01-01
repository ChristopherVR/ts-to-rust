---
title: Dates
---

# Dates

## Representation

`Date` objects have identity and a mutable time value, so a `Date` is a shared `Arc<RwLock<f64>>` handle (`Send + Sync`) wherever it appears (locals, parameters, results, record and class fields, array elements): copying it aliases the object and `===` compares identity. The embedded `__tsr_date` runtime (`native/src/date.rs`) follows V8.

## Supported

- `new Date()`, `new Date(ms)` (TimeClip: NaN beyond ±8.64e15, the integral part otherwise), `new Date(date)` (a new object with the same time), `new Date(text)`.
- `Date.now()` (the host clock).
- `Date.UTC(...)`: V8's MakeDay/MakeTime, including years 0-99 meaning 1900-1999 and its year and month range limits.
- `getTime()`/`valueOf()` and the `getUTC*` getters.
- `setTime` and the `setUTC*` setters, with their optional arguments and NaN rules.
- `toISOString()` supports extended `±YYYYYY` years. An invalid Date throws `RangeError: Invalid time value`. A `try` block can catch this error directly or through a function call, even when the caller discards the string. As with other built-in range errors, a module without a `try` statement panics on this failure.
- `toJSON(key?)` and `JSON.stringify` of a Date produce the ISO representation for a valid date and `null` for an invalid one. This also applies to Dates inside arrays and records. The compiler declares `toJSON` as returning `string | null`, so a caller that needs a string must handle the invalid case, for example with `date.toJSON() ?? 'Invalid Date'`. The optional key is evaluated before reading the time.
- `toUTCString()` and its legacy alias `toGMTString()` produce strings such as `Mon, 01 Jul 2024 00:00:00 GMT`, or `Invalid Date`.
- A `Date` in a condition is always truthy, including an invalid date. The condition still evaluates its receiver.
- `<`, `<=`, `>`, `>=` of Dates. Both operands are evaluated from left to right before the comparison reads their time values.

## Classes extending Date

`class Day extends Date` adds fields, methods and getters to a date, and further classes can extend it:

```ts
class Day extends Date {
  label(): string { return this.toISOString().slice(0, 10); }
}
class Holiday extends Day {
  constructor(readonly title: string, when: string) { super(when); }
}
const postpone = (date: Date) => date.setTime(date.getTime() + 86_400_000);
const day = new Day(2024, 0, 15);
postpone(day); // the same object: day.label() is now the 16th
```

The compiler writes a class of its own holding a `Date`, which the subclass extends instead, so instances are class objects (shared, compared by identity) with their own fields, overriding, `super.method()`, `instanceof` and dispatch as for any hierarchy. Every argument form of `new Date(...)` works through `new` and `super`. `Date`'s members, comparisons, `+`, templates, `String`, `Number`, `JSON.stringify` and `Intl` formatting act on the held date, and `console.log` shows an instance as Node.js does (`Day 2024-01-15T00:00:00.000Z`, then its own fields).

Where a `Date` is expected (a parameter, a `Date[]` element, a `Map<Date, V>` key), an instance gives the held date: changes and `===` agree through either name. That reference no longer knows the class, so conversion fails when the program could tell: it overrides a member (`toString`, `valueOf`, `getTime`, ...) that is used on a `Date`; it prints a value holding a `Date` (or of a type parameter), compares `Date`s deeply, tests one with `instanceof` of the class, reads its `constructor` or, for classes with fields, lists its properties. Also refused: arrays, Maps and records of instances given as ones of `Date` (convert each: `days.map(day => new Date(day))` copies them), a literal mixing Dates and instances without a type (`const all: Date[] = [...]`), storing an instance as `unknown`, `any` or `object` (console and `JSON.stringify` arguments excepted), `throw`, `structuredClone`, `console.table`, `[Symbol.toPrimitive]`, fields named like `Date`'s members, spread arguments to `Date`'s constructor, an overridden `Date` member with parameters called through a class that inherits `Date`'s, a generic function constrained to `Date` given an instance, and arithmetic between two instances written without `.getTime()` or `+` (TypeScript itself rejects it for Dates).

## Strings with time zone names

`date.toString()`, `date.toTimeString()` and `Date()` use the local time and include a time zone name. `Date()` reads the current clock. For example, with `TZ=America/New_York` and the US English locale, `new Date(0).toString()` gives `Wed Dec 31 1969 19:00:00 GMT-0500 (Eastern Standard Time)`. An invalid Date gives `Invalid Date`.

`String(date)`, template substitutions, string concatenation and `Date[]` joins use the same representation. Concatenation evaluates both operands before converting the Date to text. A join evaluates its separator before formatting the dates. Both operations reflect changes made to the dates during that evaluation.

```ts
const date = new Date(0);
const earlier = date < new Date(date.setTime(1000)); // false, both times are 1000
const label = date + String(date.setTime(NaN)); // "Invalid DateNaN"
```

The compiler embeds US English names from Node.js 24.14.1's ICU 78.2, with the Unicode license. On Windows, `current_locale = "=0.1.1"` reads the user locale. Unix checks `LC_ALL`, `LC_MESSAGES` and `LANG` in that order. Supported locales are `en-US`, `en`, `C` and `POSIX`, including forms such as `en_US.UTF-8`. A valid Date in any other locale, or a zone without a known name, gives a runtime error. Use `toUTCString()` or `toISOString()` for locale-independent output.

The numeric offset uses the actual instant. For the name only, [V8 maps instants outside the nonnegative signed 32-bit seconds range](https://github.com/nodejs/node/blob/v24.14.1/deps/v8/src/date/date.h) to a year with the same calendar. The [ICU display name](https://github.com/nodejs/node/blob/v24.14.1/deps/v8/src/objects/intl-objects.cc) then depends on whether daylight saving time applies. `node scripts/date-zone-names.mjs` regenerates the table on Windows, checking the name at every transition in that range for each zone in the pinned database. The table and locale dependency are included only for operations using time zone names.

## Locale formatting

`toLocaleString`, `toLocaleDateString` and `toLocaleTimeString` accept a locale string or an array of locale strings, or no locale for [the default locale](#the-default-locale). A literal or an expression whose TypeScript type is a finite union of string literals is resolved at conversion; a `string`, `string[]` or missing locale is [resolved at run time](numbers.md#locales-known-only-at-run-time). Node supplies the possible formats at conversion. At run time the program evaluates all locale expressions once, in order, then selects the first available locale.

Options can also be a `const` annotated `Intl.DateTimeFormatOptions` whose values are literals, passed as options or spread into them (see [numbers](numbers.md)).

```ts
function display(d: Date, preferred: 'zz-ZZ' | 'de-DE', fallback: 'fr-CA' | 'ja-JP') {
  return d.toLocaleDateString([preferred, fallback], { dateStyle: 'full', timeZone: 'UTC' });
}
```

Here `'zz-ZZ'` is well-formed but unavailable, so the fallback determines the format. Every possible well-formed list must have an available locale. A malformed literal fails at conversion. A malformed tag selected at run time throws a catchable `RangeError`, even after an earlier match. An invalid Date evaluates the arguments and returns `'Invalid Date'` without validating the selected tags.

The compiler accepts locales available to its Node.js installation when the runtime can represent the resolved format. This includes regional and script variants such as `fr-CA`, `es-MX`, `sr-Cyrl-RS` and `sr-Latn-RS`. To override a locale's default calendar, request `calendar: 'gregory'` or add `-u-ca-gregory` to the locale.

These methods use the host time zone by default. A `timeZone` option selects a zone independently of the host. UTC and fixed offsets need no time zone dependencies. Invalid dates give `Invalid Date`.

Pass an object literal or a [record](records.md) to customize the output. Its properties can use literals, expressions with a finite union of literal values, and a boolean for `hour12`. Local names also work as shorthand properties. An optional value of `undefined` leaves the option unset.

```ts
function show(d: Date, timeZone: 'America/New_York' | '+05:30', hour12: boolean) {
  return d.toLocaleString('en-GB', {
    timeZone, hour12, timeStyle: 'short', dateStyle: hour12 ? 'short' : 'long',
  });
}
```

Stored options can be local or module constants, function parameters or records returned by calls. Use `as const` to preserve literal types for a fixed format. For a reusable record whose fields can change, declare the available choices.

```ts
type DisplayOptions = {
  timeZone: 'UTC' | '+05:30';
  dateStyle: 'short' | 'long';
  timeStyle?: 'short';
};

function displayDate(d: Date, options?: DisplayOptions) {
  return d.toLocaleString('en-GB', options);
}
```

An object literal can also spread records (`{ ...base, ...extra, day: 'numeric' }`): each field is an option, as when the record is passed, and later properties override earlier ones. A spread field that may be absent cannot override an earlier property. A conditional of object literals (`long ? { dateStyle: 'full' } : { month: 'short' }`, or `undefined` for one side) runs its test first and resolves each side's options; values in it other than literals must have no side effects, since they run before the test. Options built any other way at run time (an object whose properties are added later, a `string` option) fail at conversion.

Omitting the record uses the method's defaults. Each call reads the current field values, including changes made while evaluating the locale argument. A function returning the options runs once per call, even when the Date is invalid or the chosen locale tag is malformed.

The compiler uses `Intl.DateTimeFormat` to resolve field order, names, padding and punctuation for each combination. It checks each pattern against ICU samples covering every month, weekday and hour, both eras and the Date limits. A mismatch fails at conversion. More independent choices can increase compilation time and the size of the generated Rust. At run time, the program evaluates the locale and option expressions once, in source order, then selects the format. Recompiling with a different version of ICU can change the formatting.

- Use `dateStyle` or `timeStyle` for a preset. Only `toLocaleString` accepts both styles.
- Use the locale's default digits or request a decimal numbering system with `numberingSystem` or a Unicode locale extension such as `'hi-IN-u-nu-deva'`. The compiler reads the ten digits from ICU. They apply to numeric fields, fractional seconds and numeric time zone offsets. For example, `numberingSystem: 'latn'` selects Latin digits while preserving Arabic month names in `'ar-EG'`.
- Locale tags can also specify an hour cycle, as in `'en-US-u-hc-h23'`, or a [calendar](#calendars), as in `'ja-JP-u-ca-japanese'`. Explicit options take precedence over the corresponding locale extensions.
- For individual fields, use `weekday`, `era`, `year`, `month`, `day`, `hour`, `minute`, `second`, `fractionalSecondDigits` (1–3) and `timeZoneName`. You can also specify `hour12`, `hourCycle` and `formatMatcher`.
- Use `dayPeriod` with `'long'`, `'short'` or `'narrow'` for a phrase such as “in the morning”. You can request it alone or with a 12-hour clock. The label depends on the displayed precision. In US English, 12:01 PM can display as “12 noon” with only the hour or “12:01 in the afternoon” with minutes.
- For a regional zone, use an IANA name such as `'America/New_York'`. Node validates the name and normalizes aliases at conversion. The generated code looks up the offset at the date's instant using the bundled [time zone database](#local-time), including daylight saving transitions. An unavailable identifier raises a runtime error.
- Fixed offsets include `'+09'`, `'+0545'` and `'-03:30'`. The IANA identifier `'Etc/GMT+5'` means five hours **behind** UTC.
- Use `timeZoneName: 'shortOffset'` or `'longOffset'` with any supported zone, including the host zone. The label reflects the offset at the instant being formatted, including daylight saving changes and historical offsets with seconds. Node supplies prefixes, signs, separators and suffixes. Finnish uses a period between hours and minutes. Persian puts the zone name after the number.
- `timeZoneName: 'short'` and `'long'`, and `timeStyle: 'long'` or `'full'`, work with any literal time zone (or a finite choice of them), including regional ones such as `'America/New_York'`: the names the zone takes through history (“EST”, “Eastern Daylight Time”, “GMT-4:56:02” for local mean time) are read from ICU during conversion and compiled into the program. They require an explicit `timeZone`: the host's zone is known only when the program runs, so use `shortOffset` or `longOffset` there. The generic names (`shortGeneric`, `longGeneric`, such as “ET”) require `timeZone: 'UTC'` or a nonzero fixed offset.

### Time zones known only at run time

`timeZone` may be any `string`, such as a user's setting: `date.toLocaleString('en-US', { timeZone: user.zone })`. The program checks it when the format runs, as `Intl.DateTimeFormat` does: an IANA name or link in any ASCII case, one of ICU's aliases (`PST`), or an offset (`+05:30`, `+0530`, `+05`); anything else throws `RangeError: Invalid time zone specified: ...`, and `undefined` is the host's zone. The zone's offsets come from the bundled database (as `TZ` does), and ICU's `SystemV/` zones stop the program. Such a format can name the zone only by offset (`shortOffset`, `longOffset`), since a zone's names are compiled in from ICU: `timeZoneName: 'short'`, `'long'` and the long and full time styles need a literal zone.

Invalid literal settings fail at conversion. With runtime option choices, an invalid selection raises the same catchable error as Node, such as a `RangeError` for an unknown zone or a `TypeError` for combining a date preset with individual fields. An invalid Date still evaluates all option expressions and returns `'Invalid Date'` without validating the selected settings.

| Call on `const d = new Date(0)` | Result |
| --- | --- |
| `d.toLocaleString('en-US', { timeZone: 'UTC' })` | `1/1/1970, 12:00:00 AM` |
| `d.toLocaleString('en-GB', { timeZone: 'UTC' })` | `01/01/1970, 00:00:00` |
| `d.toLocaleDateString('en-GB', { timeZone: 'UTC' })` | `01/01/1970` |
| `d.toLocaleTimeString('en-US', { timeZone: 'UTC' })` | `12:00:00 AM` |
| `d.toLocaleDateString('en-GB', { timeZone: 'UTC', dateStyle: 'full' })` | `Thursday, 1 January 1970` |
| `d.toLocaleDateString('ja-JP', { timeZone: 'UTC', dateStyle: 'full' })` | `1970年1月1日木曜日` |
| `d.toLocaleDateString('ja-JP-u-ca-japanese', { timeZone: 'UTC', dateStyle: 'long' })` | `昭和45年1月1日` |
| `d.toLocaleDateString('zh-TW-u-ca-roc', { timeZone: 'UTC', dateStyle: 'long' })` | `民國59年1月1日` |
| `d.toLocaleDateString('th-TH', { timeZone: 'UTC', dateStyle: 'full' })` | `วันพฤหัสบดีที่ 1 มกราคม พ.ศ. 2513` |
| `d.toLocaleDateString('hi-IN-u-nu-deva', { timeZone: 'UTC', dateStyle: 'full' })` | `गुरुवार, १ जनवरी १९७०` |
| `d.toLocaleDateString('bn-BD', { timeZone: 'UTC' })` | `১/১/১৯৭০` |
| `d.toLocaleDateString('en-US', { timeZone: 'UTC', numberingSystem: 'arab' })` | `١/١/١٩٧٠` |
| `d.toLocaleTimeString('en-US', { timeZone: '+12', dayPeriod: 'long' })` | `noon` |
| `d.toLocaleTimeString('en-GB', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })` | `19:00:00 GMT-5` |
| `d.toLocaleTimeString('fr-FR', { timeZone: '-03:30', timeStyle: 'full' })` | `20:30:00 UTC−03:30` |
| `d.toLocaleTimeString('en-US', { timeZone: 'UTC', hour12: false, fractionalSecondDigits: 3, hour: 'numeric', minute: 'numeric', second: 'numeric' })` | `00:00:00.000` |

### The default locale

Without a locale (`d.toLocaleString()`, `d.toLocaleDateString(undefined, options)` or `d.toLocaleString([], options)`) the methods use the host's default locale, which the program reads when it first formats a date, as Node.js reads it from ICU:

- On Windows, the user locale (`GetUserDefaultLocaleName`, through `current_locale = "=0.1.1"`).
- On Unix, the first nonempty `LC_ALL`, `LC_MESSAGES` or `LANG`, without its encoding and modifier (`en_US.UTF-8` is `en-US`). `C`, `POSIX` and no setting mean `en-US`, as V8 maps ICU's `en_US_POSIX`.
- On `wasm32`, the JavaScript host's default (`Intl.DateTimeFormat().resolvedOptions().locale`).

The program carries the formats of every locale Node.js has, as for any [locale known only at run time](numbers.md#locales-known-only-at-run-time), and uses the default locale's (with its `-u-ca-` calendar and `-u-nu-` digits); a default without a format of its own takes the format of its language, or of `en-US`, as Node.js does. An invalid Date gives `Invalid Date` whatever the default locale.

```ts
function shortDate(d: Date): string {
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); // "Jul 4, 2024"
}
```

### `Intl.DateTimeFormat`

`new Intl.DateTimeFormat(locales, options).format(date)`, also called without `new`, formats as the locale methods do with the same arguments, including [the default locale](#the-default-locale). Its defaults are `toLocaleDateString`'s: the date alone unless the options name time fields or styles, and `timeStyle` alone is accepted. `format` takes a Date or a timestamp; without an argument it formats the current time. An invalid time throws a catchable `RangeError: Invalid time value`, where the Date methods give `Invalid Date`.

```ts
const medium = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

export function label(d: Date): string {
  return medium.format(d); // "Jan 1, 1970" for new Date(0)
}
```

The compiler resolves a formatter's format at conversion. A formatter bound to a `const` and used only as the receiver of its methods has no run-time value: the format is inlined where a method is called. A formatter used any other way (stored in a variable, field, array or map, passed to or returned from a function, used in a callback) is a value that carries its resolved format. [`Intl.NumberFormat`, `Intl.PluralRules`, `Intl.RelativeTimeFormat`, `Intl.ListFormat` and `Intl.DisplayNames`](numbers.md#locale-formatting) follow the same rules.

- `format(date)`, `formatToParts(date)` (an array of `{ type, value }` records), `formatRange(start, end)` and `formatRangeToParts(start, end)` (records with `source`: `startRange`, `endRange` or `shared`) match Node.js, including the text V8 leaves unnormalized (`formatToParts` and `formatRange` keep ICU's U+202F before `AM`, which `format` turns into a space). An invalid Date throws Node.js's `RangeError: Invalid time value` from `formatToParts` and the range methods. Ranges are resolved per largest differing field (era, year, month, day, half of the day, hour, minute, second, fraction) from ICU's output on sample pairs and checked against ICU on a few hundred random pairs; ranges need the Gregorian calendar and no `timeZoneName`. `formatToParts` works with every supported calendar, including the Hebrew calendar and Coptic eras. On the days ICU cannot place in the Hebrew calendar (past about 275,000 AD), `formatToParts` throws Node.js's `TypeError: Internal error. Icu error.`.
- A formatter bound to a `const` in a module needs literal locales and an object literal of literal options; each use is converted with them. It must be bound alone. Other modules can import it, but the entry module cannot export it (export a function that makes one). A program that uses one as a value cannot also compare formatters with `===` or `Object.is`. `typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(...) : fallback` is the first branch, as in Node.js, and a `const` typed with only the members it needs (`{ segment(text: string): Iterable<...> }`) holds the Intl object.
- `new Intl.DateTimeFormat(locales, options).format(date)` written in one expression can also use the finite choices the locale methods accept. Its `format` argument must then be a variable or a literal, so the constructor's arguments still run first; an invalid choice throws from the constructor, before `format` checks the time.
- `resolvedOptions()` of a formatter with literal arguments, a property of it or the whole object (a record of the `Intl.Resolved...Options` interface), is a constant from the compiler's ICU. Without a `timeZone` option, `timeZone` is the ID of the host's zone when the program runs, as in `Intl.DateTimeFormat().resolvedOptions().timeZone` (ICU's canonical ID, such as `Asia/Calcutta`; `scripts/time-zone-ids.mjs` generates the table). On Linux and macOS, reading that ID stops the program when `TZ` is not a zone name ICU knows (`Foo/Bar`, `asia/tokyo`) or is a short name the C library reads as another offset (`PST`): set `TZ` to an IANA name. `locale` without locales (the default locale) fails at conversion, but `const { timeZone } = Intl.DateTimeFormat().resolvedOptions()` reads only the zone. `resolvedOptions()` of a formatter value whose arguments are computed fails at conversion.
- `format` passed as a callback (`dates.map(medium.format)`) fails at conversion; call it in an arrow function. A formatter can also be made for a [locale known only at run time](numbers.md#locales-known-only-at-run-time).

### Calendars

The `calendar` option changes how the locale methods display a date. It leaves the timestamp, getters, setters and ISO output unchanged.

- `gregory` uses the Gregorian calendar for the entire Date range.
- `iso8601` uses the Gregorian calendar with ICU's `iso8601` locale patterns.
- `buddhist`, the default in `th-TH`, adds 543 to the year.
- `roc` uses 1912 as year 1 of the Republic of China. The preceding year is year 1 of the earlier era.
- `japanese` uses the era boundaries and localized names from the compiler's ICU data. The transition follows midnight in the requested time zone. For example, Reiwa begins on May 1, 2019 in Tokyo, at 15:00 UTC on April 30. Some Japanese formats display the first year as `元`.
- `hebrew` uses a 19-year cycle with seven leap years. A leap year replaces Adar with Adar I and Adar II. Month names and numeric positions follow the selected locale. For example, March 20, 2024 in UTC is 10 Adar II 5784. Hebrew date styles can use letter numerals for the day and year, such as `י״א` for 11. As in Node, the calendar day changes at local midnight in the selected zone.
- `islamic-civil` and `islamic-tbla` use a 30-year cycle with 11 leap days. The tabular `islamic-tbla` calendar starts one day earlier. For example, January 1, 1970 is Shawwal 22, 1389 AH in `islamic-civil` and Shawwal 23 in `islamic-tbla`.
- `islamic` and `islamic-rgsa` (the same calendar in ICU) start each month when ICU's model of the moon says the new moon has passed. ICU guesses the month from the moon's age at the formatted instant itself, so near the end of a month the time of day can change the date; the runtime does the same.
- `islamic-umalqura` uses Saudi Arabia's Umm al-Qura calendar: the runtime carries the length of each month from 1300 to 1600 AH (1882 to 2174), taken from Node.js's ICU, and uses the `islamic-civil` calendar outside those years, as ICU does.
- `indian` uses the Indian national calendar. The first month, Chaitra, starts on March 21 in Gregorian leap years and March 22 in other years.
- `persian` is the default for `fa-IR`. The first six months have 31 days each, the next five have 30, and Esfand has 29 or 30. The runtime follows Node.js 24's ICU calendar, including 78 exceptions to the regular 33-year cycle. For example, March 20, 2025 is Esfand 30, 1403, and March 21 is Farvardin 1, 1404. The selected time zone determines when the local date changes.
- `chinese` and `dangi` are lunisolar: months start at new moons, a leap month repeats the month before it, and the year counts in a 60-year cycle (`jia-chen`, `甲辰`) next to the related Gregorian year. `dangi` computes in Korean time. Month names, leap month patterns (`2bis`, `闰二月`), cycle names and day names (`初四`) come from Node.js at conversion. Far from the present (beyond about 34,000 BC and 67,000 AD) ICU's solar model drifts and it fails to compute some dates, depending on the locale's week data: there `format` gives ICU's partial text (the pattern's literals) and `formatToParts` throws `TypeError: Internal error. Icu error.`, as in Node.js.

The astronomical calendars run a port of ICU4C 78's `astro.cpp`, `islamcal.cpp`, `chnsecal.cpp` and `dangical.cpp` with the same floating-point operations in the same order, so the platform's math library gives the values it gives Node.js's ICU. `node scripts/calendar-check.mjs` compares every day from 1000 BC to 3000 AD (Islamic days at a different time of day each) and a day every 997 days across the whole Date range in several locales; all matched on Windows. The code is included only in programs that use these calendars.
- `coptic`, `ethiopic` and `ethioaa` share twelve 30-day months and a final month of five or six days. They differ in how they count years. For example, September 12, 2023 starts year 1740 in the Coptic calendar, year 2016 in the Ethiopic calendar and year 7516 in the Ethiopic Amete Alem calendar.

For Buddhist, ROC and Japanese calendar output, ICU uses Julian dates through October 4, 1582 and Gregorian dates starting October 15, 1582. The runtime applies this cutover after converting the instant to the requested zone.

## Parsing

`Date.parse` and `new Date(text)` read the ISO Date Time String Format exactly as V8's ES5 parser does: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `±YYYYYY`, `T` or `t`, `HH:mm`, seconds, any number of fraction digits of which V8 keeps the first three significant ones, `24:00`, `Z`, `±HH:mm` and `±HHmm`. A malformed time or offset is NaN.

ISO date-only strings such as `2024-03-10` refer to midnight UTC. A date-time without an offset, such as `2024-03-10T02:30`, uses the host time zone and the same daylight saving rules as the local constructor. An ISO year like `0001` stays year 1. Parsing a string includes the time zone dependencies listed below in the generated Cargo dependencies.

### Legacy formats

When a string leaves the ISO grammar before the time separator, both operations continue with [Node 24's V8 legacy parsing rules](https://github.com/nodejs/node/blob/v24.14.1/deps/v8/src/date/dateparser-inl.h). A malformed time after an ISO `T` stays invalid. Failed parses give `NaN` from `Date.parse` and an invalid Date from `new Date(text)`.

| Input | Interpretation |
| --- | --- |
| `Thu, 01 Jan 1970 00:00:00 GMT` | The Unix epoch |
| `Jan 2 2020 1:30 PM PST` | 21:30 UTC on January 2 |
| `2024-03-10 02:30` | Local time, including daylight saving adjustment |
| `1/2/03` | January 2, 2003 at local midnight |
| `31/12/2020` | Invalid because 31 is read as the month |

The parser recognizes English month names by their first three letters, AM and PM, numeric offsets, `UT`, `UTC`, `GMT`, `Z` and the US time zone abbreviations from Eastern through Pacific. Parenthesized comments can nest. Legacy dates without a zone use local time. The [V8 field rules](https://github.com/nodejs/node/blob/v24.14.1/deps/v8/src/date/dateparser.cc) map years 0–49 to 2000–2049 and 50–99 to 1950–1999. Use ISO strings with an explicit offset for timestamps that must have the same meaning across engines and time zones.

## Arithmetic

`+date`, and a Date operand of `-`, `*`, `/` and the other numeric operators in compiled JavaScript packages (`new Date(t) / 1000`), is its time value (`valueOf`).

## Local time

The local-time operations read the host's time zone when the program runs, as Node.js does, and compute exactly what V8 computes from it:

- `new Date(year, month, date?, hours?, minutes?, seconds?, ms?)` (years 0 to 99 mean 1900 to 1999);
- the getters `getFullYear`, `getMonth`, `getDate`, `getDay`, `getHours`, `getMinutes`, `getSeconds`, `getMilliseconds` and `getTimezoneOffset` (whole minutes, truncated, as V8 gives them for offsets with seconds);
- the setters `setFullYear`, `setMonth`, `setDate`, `setHours`, `setMinutes`, `setSeconds` and `setMilliseconds`, with their optional arguments and NaN rules;
- `toDateString()` (`Mon Jul 01 2024`, or `Invalid Date`).
- The legacy methods `getYear()` (local year minus 1900) and `setYear(year)` (years 0 through 99 mean 1900 through 1999). The compiler supplies declarations for these methods and `toGMTString()` in `src/host-date.d.ts`.

A UTC time becomes local time with the zone's offset at that instant. A local time becomes UTC with the offset in effect before a transition, as V8 asks ICU for: a time in a gap that daylight saving time skips moves forward (2:30 on the day New York springs forward is 3:30 EDT), and a time that repeats is the first of the two (1:30 on the day it falls back is EDT).

### The time zone

The zone is read once, when a local-time operation first needs it, the way Node.js reads it:

- **On Windows** Node.js gives a non-empty `TZ` environment variable to ICU, so it names an ICU time zone: an IANA name, matched exactly (`America/New_York`, also links such as `US/Eastern` and `EST5EDT`), one of ICU's three-letter aliases (`PST` is `America/Los_Angeles`, `IST` is `Asia/Calcutta`), or a custom zone `GMT+h`, `GMT+hh:mm`, `GMT+hhmm` or with seconds (`GMT-03:30`, the sign as written). Anything else, POSIX TZ strings such as `JST-9` and names in another case included, is ICU's `Etc/Unknown`, which is UTC. An empty `TZ` panics (Node.js reads the system zone; unset the variable instead). Without `TZ` it is the Windows time zone mapped to its IANA zone, as ICU detects it: CLDR 48's table (`scripts/windows-zones.mjs`) for the user's country or region ("001" when the region has no entry of its own), or, where automatic daylight saving adjustment is turned off, `Etc/GMT` at the standard offset. The registry supplies both (`windows-registry = "=0.6.1"`).
- **On Unix** ICU's host detection reads `TZ` itself, as compiled code does:
  - The ID is `TZ` (a leading `:`, `posix/` or `right/` left out) when it may be an Olson ID: no digit or comma but for up to two digits at the end, or one of `PST8PDT`, `MST7MDT`, `CST6CDT`, `EST5EDT`. Otherwise, and without `TZ`, it is the name `/etc/localtime` links to (after `/zoneinfo/`), or `UTC` when there is no `/etc/localtime`. So `TZ=JST-9` is an ID, `TZ=GMT+05:30` gives the system zone, and an empty `TZ` is UTC.
  - The zone is ICU's zone with that ID (no custom `GMT` zones), unless the ID has three or four characters and the zone's standard offset is not the one glibc reads from `TZ`: `TZ=PST` is UTC, because there is no zone file `PST` and glibc reads a name without an offset as UTC, while `TZ=EST` is `EST` where the zone file exists.
  - An ID ICU doesn't know is a fixed zone at glibc's standard offset: `TZ=JST-9` is UTC+9, `TZ=GMT+05` UTC−5 (the POSIX sign), `TZ=america/new_york` UTC.
  - glibc's offset is read as `tzset` reads it: the zone file `TZ` names (under `TZDIR` or `/usr/share/zoneinfo`, or an absolute path), else the POSIX TZ string's standard offset.
  - Panics rather than guessing: `/etc/localtime` that is a copied file rather than a link into a zoneinfo directory when the ID comes from it (ICU then searches the zone files), a C library other than glibc when its offset is needed, and ICU's `SystemV/*` zones.

Offsets come from the `jiff` crate (`jiff = "=0.2.22"` with `tz-system` and `tzdb-bundle-always`) and its bundled copy of the IANA time zone database, pinned with `jiff-tzdb = "=0.1.5"` to release 2025c, the one Node.js 24 bundles in ICU (`process.versions.tz`). Times beyond the years the database covers (±9999) are moved by whole 400-year cycles, which repeat both the calendar and a zone's rules after its last transition, so the results stay exact out to the limits of `Date`.

Offsets match Node.js's for every zone: a program formatting all 600 names of the database at instants from 1800 to 2500 gave Node.js 24.14.1's offsets (ICU 78.2), and the tests compare the getters and setters in UTC, America/New_York (through both transitions), Australia/Lord_Howe (half-hour daylight saving time), Asia/Kolkata, Pacific/Chatham, Europe/Dublin, aliases, custom zones, POSIX TZ strings and the system zone (on Windows here, on Linux in CI). The one difference left is the database release: a program compiled for another Node.js release should pin the `jiff-tzdb` release with that Node.js's `process.versions.tz`, since zones change between releases. ICU's `SystemV/` zones stop the program.


## Module constants

A module can construct a Date from explicit arguments, including a timestamp or ISO string. Aliases share the same Date. A module-level `new Date(original)` copies its initial timestamp even if a setter runs before the copy is first read.

Scalar module constants can use `Date.UTC` with constant numbers and `Date.parse` with an ISO calendar date or an explicitly zoned ISO timestamp. This keeps a local time zone on the build machine from changing the result.

The compile-time evaluator used for top-level statements and [JavaScript packages](../modules/javascript-packages.md#step-2-compile-time-evaluation) exposes deterministic `Date` operations: `Date.UTC`, `Date.parse` and `new Date(text)` for ISO calendar dates (`YYYY-MM-DD`, `±YYYYYY-MM-DD`) and explicitly zoned ISO timestamps, `new Date(ms)`, `new Date(date)`, `instanceof Date`, numeric/relational operators (`+date`, `-`, `<`, `<=`, `>`, `>=`), and UTC/timestamp methods (`getTime`, `valueOf`, `toISOString`, `toUTCString`, `toGMTString`, `toJSON`, `getUTC*`, `setTime`, `setUTC*`). Scalar values computed from `Date` during package initialization materialize normally, while exporting a `Date` object itself from package initialization fails closed.

## Not supported yet

Locale methods reject lists of literal locales without a guaranteed available one and options outside the [supported set](#locale-formatting), including SystemV time zones, names of the host's own time zone, generic zone names and calendars outside the [supported calendars](#calendars) (every calendar of Node.js 24 is supported). A parameter annotated `Intl.DateTimeFormatOptions` of a function the entry module exports permits arbitrary values for every option, so use a narrower record there (see [options given to functions](numbers.md#options-known-only-at-run-time)). Any `string` time zone works (see [Time zones known only at run time](#time-zones-known-only-at-run-time)); other option values known only at run time (an arbitrary field width) stay unsupported: the compiler checks each possible pattern against ICU at conversion, and an exact match for any string would need ICU's data in the program. `Intl.DateTimeFormat` supports `format`, `formatToParts`, `formatRange`, `formatRangeToParts` and `resolvedOptions()`, and formatters are values; ranges with a non-Gregorian calendar fail at conversion. [Strings with time zone names](#strings-with-time-zone-names) require one of the supported English or C locales at run time.

Initializers that read the current time with `new Date()`, `Date()` or `Date.now()` remain unsupported. In the compile-time evaluator for top-level statements and JavaScript packages, local-timezone constructors (`new Date(year, month, ...)`), unzoned or legacy date strings, local-time methods (`getFullYear`, `getHours`, `getTimezoneOffset`, `toString`, `toLocaleString`, etc.), and materializing a `Date` object directly also fail closed.
