---
title: FAQ
---

# Frequently asked questions

## Why does my file fail to convert?

Because some construct in it (or in a module it imports) is not supported, or is supported only when a condition holds that the compiler could not prove. The message names the file, line and column and the reason. The compiler rejects rather than approximates: a program it accepts behaves as it does in Node. Look up the construct under [Language support](language/index.md); each page ends with what fails at conversion.

## Why are strings `Vec<u16>` and not `String`?

JavaScript strings are sequences of UTF-16 code units and may contain unpaired surrogates, which a Rust `String` cannot hold. Lengths, indexes, `charCodeAt`, `slice` and comparisons are all defined on code units. Using `Vec<u16>` keeps every string operation exact.

## Why can't I alias and mutate an array?

Arrays, records and collections are Rust values (owned or borrowed), which keeps generated code fast and `Send`. JavaScript shares them by reference, so code whose behavior depends on that sharing (changing an array through one name and reading it through another) cannot be reproduced with values and is rejected. Class instances are shared handles and can be aliased freely. In packages compiled from source, collections whose sharing can be observed become shared handles automatically.

## Is the generated code safe to use from several threads?

Yes. Values are `Send + Sync`: objects with identity are `Arc<RwLock<..>>` handles and module state uses locked statics. Each thread has its own async event loop. See [Threading](generated-code.md#threading).

## Does the output need a JavaScript engine?

No, unless you opt into [interop mode](modules/interop.md) for a package. The compiled lane has no JavaScript runtime, no garbage collector and no dependency besides `std`.

## Should I compile a dependency from source or use interop mode?

Compile from source when you can (`--allow-package` or `--package-source` for TypeScript, `--compile-package` for untyped JavaScript): you get native code with no engine and no copies. Use `--interop-package` when a package uses JavaScript the compiler does not support yet. Interop runs the package unmodified with JavaScript semantics, but in an interpreter (slower than compiled code), with a C dependency, copying data at every crossing, and with type errors surfacing at run time at the boundary.

## Can I compile any npm package?

No. `--compile-package` handles the CommonJS patterns described in [JavaScript packages](modules/javascript-packages.md), including selected dependencies. ESM JavaScript packages and dynamic `require` calls remain unsupported. The compiler builds `@xmldom/xmldom` 0.9.12’s DOM, parser and serializer from unmodified source.

## Is the compiler fast? Is the output fast?

The [performance guide](performance.md) compares the same TypeScript on Node, native Rust and WebAssembly. It measures the conversion command separately. Results depend on the workload, the input size and how much data crosses the Wasm boundary.

## Does it run my code at compile time?

Only module data that the compiled code cannot build exactly, and the initialization of packages compiled from JavaScript, both in deterministic contexts without I/O. The Node `vm` context used for module data is not a security boundary: compile only sources you trust. See [Trust](limitations.md#trust).

## Can I use the generated code in a closed-source product?

Yes. The compiler is GPL-3.0-only, but everything it generates, including the runtime code it embeds in the output, is exempt under `LICENSE-EXCEPTION.md`, so you can license your compiled code however you like. Forks and redistributions of the compiler itself must stay GPL-3.0-only. See [License](license.md).

## Which TypeScript version is used?

The front end uses `typescript` 5.9.3, pinned in `package.json`. The native graph tool follows the same pinned version for `typesVersions` resolution.
