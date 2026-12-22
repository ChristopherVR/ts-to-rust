---
title: Language support
---

# Language support

These pages list every TypeScript construct the compiler supports, how each one maps to Rust, and the cases that **fail at conversion** because the compiled code could not reproduce JavaScript exactly. A construct that is not listed is not supported: it fails at conversion with its source position and a reason, and never produces stub or approximate code.

| Area | Page |
|---|---|
| Locals, loops, conditions, truthiness, unions, `null`/`undefined`, optional chains, symbols | [Values and control flow](control-flow.md) |
| `number`, `bigint`, `Math`, integer and comparison operators | [Numbers and operators](numbers.md) |
| UTF-16 strings, string methods, template literals, regular expressions | [Strings and regular expressions](strings.md) |
| Arrays, element reads, callback methods, sorting, aliasing rules | [Arrays](arrays.md) |
| `Uint8Array` and other typed arrays, `DataView`, `TextEncoder`/`TextDecoder` | [Bytes and binary data](bytes.md) |
| Records, tuples, dictionaries, `Map`, `Set` | [Records and collections](records.md) |
| TypeScript enums and namespaces | [Enums and namespaces](enums.md) |
| `unknown`, `object`, `Record<string, unknown>`, `JSON.parse` | [Dynamically typed values](dynamic-values.md) |
| Collections several references share and change, identity of collections | [Shared collections](sharing.md) |
| Functions, closures, function values, generics, rest parameters | [Functions and closures](functions.md) |
| Classes, inheritance, accessors, identity | [Classes](classes.md) |
| `throw`, `try`/`catch`/`finally`, error classes | [Errors and exceptions](errors.md) |
| Exported constants, module data computed at compile time, mutable module state | [Module data and state](module-data.md) |
| `async`/`await`, promises, timers, exact job order | [Async functions and promises](async.md) |
| `Date` objects, UTC getters and setters, ISO parsing | [Dates](dates.md) |
| Generators, `yield`, `for...of` over iterators, `return()` and `finally`, `Iterable` | [Generators and iteration](generators.md) |
| `atob`/`btoa`, `structuredClone`, Web Crypto (`crypto.getRandomValues`, `crypto.subtle`) | [Host APIs](host-apis.md) |

Imports and packages are covered under [Modules and packages](../modules/index.md).
