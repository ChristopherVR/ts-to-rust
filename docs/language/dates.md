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
- `toISOString()`: extended `±YYYYYY` years; an invalid date is a RangeError, a panic here.
- `toUTCString()` and its legacy alias `toGMTString()` produce strings such as `Mon, 01 Jul 2024 00:00:00 GMT`, or `Invalid Date`.
- A `Date` in a condition is always truthy, including an invalid date. The condition still evaluates its receiver.
- `<`, `<=`, `>`, `>=` of Dates. The right operand must be free of side effects, since JavaScript reads both time values after evaluating both sides.

## Parsing

`Date.parse` and `new Date(text)` read the ISO Date Time String Format exactly as V8's ES5 parser does: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `±YYYYYY`, `T` or `t`, `HH:mm`, seconds, any number of fraction digits of which V8 keeps the first three significant ones, `24:00`, `Z`, `±HH:mm` and `±HHmm`. A malformed time or offset is NaN.

Date-only strings such as `2024-03-10` refer to midnight UTC. A date-time without an offset, such as `2024-03-10T02:30`, uses the host time zone and the same daylight saving rules as the local constructor. A year like `0001` stays year 1. Parsing a string includes the time zone dependencies listed below in the generated Cargo dependencies. Inputs that would require V8's legacy parser still panic at run time.

## Arithmetic

`+date`, and a Date operand of `-`, `*`, `/` and the other numeric operators in compiled JavaScript packages (`new Date(t) / 1000`), is its time value (`valueOf`).

## Local time

The local-time operations read the host's time zone when the program runs, as Node.js does, and compute exactly what V8 computes from it:

- `new Date(year, month, date?, hours?, minutes?, seconds?, ms?)` (years 0 to 99 mean 1900 to 1999);
- the getters `getFullYear`, `getMonth`, `getDate`, `getDay`, `getHours`, `getMinutes`, `getSeconds`, `getMilliseconds` and `getTimezoneOffset` (whole minutes, truncated, as V8 gives them for offsets with seconds);
- the setters `setFullYear`, `setMonth`, `setDate`, `setHours`, `setMinutes`, `setSeconds` and `setMilliseconds`, with their optional arguments and NaN rules;
- `toDateString()` (`Mon Jul 01 2024`, or `Invalid Date`).
- The legacy methods `getYear()` (local year minus 1900) and `setYear(year)` (years 0 through 99 mean 1900 through 1999). TypeScript's standard library omits these methods and `toGMTString()`, so typed callers need declarations for them.

A UTC time becomes local time with the zone's offset at that instant. A local time becomes UTC with the offset in effect before a transition, as V8 asks ICU for: a time in a gap that daylight saving time skips moves forward (2:30 on the day New York springs forward is 3:30 EDT), and a time that repeats is the first of the two (1:30 on the day it falls back is EDT).

### The time zone

The zone is read once, when a local-time operation first needs it, the way Node.js reads it:

- **On Windows** Node.js gives a non-empty `TZ` environment variable to ICU, so it names an ICU time zone: an IANA name, matched exactly (`America/New_York`, also links such as `US/Eastern` and `EST5EDT`), one of ICU's three-letter aliases (`PST` is `America/Los_Angeles`, `IST` is `Asia/Calcutta`), or a custom zone `GMT+h`, `GMT+hh:mm`, `GMT+hhmm` or with seconds (`GMT-03:30`, the sign as written). Anything else, POSIX TZ strings such as `JST-9` and names in another case included, is ICU's `Etc/Unknown`, which is UTC. An empty `TZ` panics (Node.js reads the system zone; unset the variable instead). Without `TZ` it is the Windows time zone mapped to its IANA zone by CLDR's table for the "001" territory.
- **On Unix** ICU's host detection reads `TZ` itself, as compiled code does:
  - The ID is `TZ` (a leading `:`, `posix/` or `right/` left out) when it may be an Olson ID: no digit or comma but for up to two digits at the end, or one of `PST8PDT`, `MST7MDT`, `CST6CDT`, `EST5EDT`. Otherwise, and without `TZ`, it is the name `/etc/localtime` links to (after `/zoneinfo/`), or `UTC` when there is no `/etc/localtime`. So `TZ=JST-9` is an ID, `TZ=GMT+05:30` gives the system zone, and an empty `TZ` is UTC.
  - The zone is ICU's zone with that ID (no custom `GMT` zones), unless the ID has three or four characters and the zone's standard offset is not the one glibc reads from `TZ`: `TZ=PST` is UTC, because there is no zone file `PST` and glibc reads a name without an offset as UTC, while `TZ=EST` is `EST` where the zone file exists.
  - An ID ICU doesn't know is a fixed zone at glibc's standard offset: `TZ=JST-9` is UTC+9, `TZ=GMT+05` UTC−5 (the POSIX sign), `TZ=america/new_york` UTC.
  - glibc's offset is read as `tzset` reads it: the zone file `TZ` names (under `TZDIR` or `/usr/share/zoneinfo`, or an absolute path), else the POSIX TZ string's standard offset.
  - Panics rather than guessing: `/etc/localtime` that is a copied file rather than a link into a zoneinfo directory when the ID comes from it (ICU then searches the zone files), a C library other than glibc when its offset is needed, and ICU's `SystemV/*` zones.

Offsets come from the `jiff` crate (`jiff = "=0.2.22"` with `tz-system` and `tzdb-bundle-always`) and its bundled copy of the IANA time zone database, pinned with `jiff-tzdb = "=0.1.5"` to release 2025c, the one Node.js 24 bundles in ICU (`process.versions.tz`). Times beyond the years the database covers (±9999) are moved by whole 400-year cycles, which repeat both the calendar and a zone's rules after its last transition, so the results stay exact out to the limits of `Date`.

Remaining sources of difference, all in the data rather than the computation:

- **Database release.** A program compiled for another Node.js release should pin the `jiff-tzdb` release with that Node.js's `process.versions.tz`, since zones change between releases.
- **ICU's data.** ICU builds its zones from the IANA data but keeps a few of its own aliases (above) and, for zones merged in the IANA data, may keep older history before 1970. The tests compare every operation with Node.js for UTC, America/New_York (through both transitions), Australia/Lord_Howe (half-hour daylight saving time), Asia/Kolkata, Pacific/Chatham, Europe/Dublin, aliases, custom zones, POSIX TZ strings and the system zone (on Windows here, on Linux in CI); run against every one of the 598 names of the database, the getters, constructor and setters gave Node.js 24.14.1's results for all of them (on Windows).
- **The system zone on Windows.** ICU picks the IANA zone for a Windows zone by the user's region (Europe/Amsterdam rather than Europe/Berlin for "W. Europe Standard Time" in the Netherlands), `jiff` by CLDR's default territory; the two agree for today's rules but can differ in history.

## Not supported yet

`Date()`, `toString`, `toTimeString`, implicit string conversions and the locale methods rely on localized formatting or time zone names. These and direct `toJSON` calls fail at conversion.

Dates as module constants are unsupported. Compile-time evaluation of module data and of [JavaScript packages](../modules/javascript-packages.md#step-2-compile-time-evaluation) rejects `Date`, because it is not deterministic.
