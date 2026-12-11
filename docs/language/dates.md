---
title: Dates
parent: Language support
nav_order: 12
---

# Dates
{: .no_toc }

1. TOC
{:toc}

## Representation

`Date` objects have identity and a mutable time value, so a `Date` is a shared `Arc<RwLock<f64>>` handle (`Send + Sync`) wherever it appears (locals, parameters, results, record and class fields, array elements): copying it aliases the object and `===` compares identity. The embedded `__tsr_date` runtime (`native/src/date.rs`) follows V8.

## Supported

- `new Date()`, `new Date(ms)` (TimeClip: NaN beyond ±8.64e15, the integral part otherwise), `new Date(date)` (a new object with the same time), `new Date(text)`.
- `Date.now()` (the host clock).
- `Date.UTC(...)`: V8's MakeDay/MakeTime, including years 0-99 meaning 1900-1999 and its year and month range limits.
- `getTime()`/`valueOf()` and the `getUTC*` getters.
- `setTime` and the `setUTC*` setters, with their optional arguments and NaN rules.
- `toISOString()`: extended `±YYYYYY` years; an invalid date is a RangeError, a panic here.
- `<`, `<=`, `>`, `>=` of Dates. The right operand must be free of side effects, since JavaScript reads both time values after evaluating both sides.

## Parsing

`Date.parse` and `new Date(text)` read the ISO Date Time String Format exactly as V8's ES5 parser does: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `±YYYYYY`, `T` or `t`, `HH:mm`, seconds, any number of fraction digits of which V8 keeps the first three significant ones, `24:00`, `Z`, `±HH:mm` and `±HHmm`. A malformed time or offset is NaN.

A date-time without an offset is local time, and other strings go to V8's legacy parser, so both panic at run time rather than guess.

## Local time

Local time needs the host time zone, which the compiled code does not read. `new Date(y, m, ...)`, `Date()`, the local getters and setters (`getHours`, `setFullYear`, ...), `getTimezoneOffset`, `toString`, `toUTCString`, `toJSON` and the locale methods fail at conversion; use `Date.UTC` and the UTC methods.

## Not supported yet

Dates as module constants, string conversions and truthiness tests of a `Date` (always true). Compile-time evaluation of module data and of [JavaScript packages](../modules/javascript-packages.md#step-2-compile-time-evaluation) rejects `Date`, because it is not deterministic.
