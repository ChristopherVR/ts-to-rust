---
layout: home
title: Home
description: ts-to-rust compiles checked TypeScript to native Rust with exact JavaScript semantics.

hero:
  name: ts-to-rust
  text: TypeScript to native Rust
  tagline: Compiles checked TypeScript to Rust that behaves exactly as it does in Node.js, or stops with the source position and a reason.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: How it works
      link: /how-it-works
    - theme: alt
      text: GitHub
      link: https://github.com/ChristopherVR/ts-to-rust

features:
  - title: Exact JavaScript semantics
    details: Numbers are f64 with signed zero and NaN, strings are UTF-16 code units, Math matches V8 bit for bit, and async code runs in Node's job order. Every behaviour is tested against Node.js.
    link: /language/
    linkText: Language support
  - title: Fails closed
    details: A construct the compiler cannot reproduce exactly stops the conversion with file, line, column and reason. A failed conversion leaves the previous output untouched.
    link: /limitations
    linkText: Semantics and limitations
  - title: Native, Send + Sync Rust
    details: No JavaScript engine and no garbage collector. Values are Rust values where sharing cannot be observed; objects with identity are Arc&lt;RwLock&lt;..&gt;&gt; handles, so compiled code can be used from several threads.
    link: /generated-code
    linkText: Generated code
  - title: Dependencies compiled from source
    details: TypeScript packages compile under their own compiler options, and untyped CommonJS packages through whole-program type inference. Keeping a package as JavaScript is a separate, opt-in interop mode.
    link: /modules/
    linkText: Modules and packages
---

`ts-to-rust` is a deterministic **TypeScript-to-Rust compiler**. It reads a TypeScript program with the official TypeScript checker and emits native Rust source: no JavaScript engine, no garbage collector and no generated compatibility layer in the compiled lane. The generated code reproduces JavaScript's semantics exactly (every behaviour is tested against Node.js), and anything the compiler cannot reproduce exactly **fails at conversion** with the source position and a reason, instead of producing code that behaves differently.

::: warning
ts-to-rust is in early development. It supports a growing, explicitly documented subset of TypeScript; code outside that subset is rejected, never approximated.
:::

## Where to start

| I want to... | Read |
|---|---|
| Install the compiler and convert a first file | [Getting started](getting-started.md) |
| See complete programs converted and running next to Node | [Examples](examples.md) |
| Understand the pipeline and how values map to Rust | [How it works](how-it-works.md) |
| Check whether a construct is supported | [Language support](language/index.md) |
| Compile code that imports packages | [Modules and packages](modules/index.md) |
| Look up a command-line flag | [Configuration reference](configuration.md) |
| Use the generated Rust from my own crate | [Generated code and embedding](generated-code.md) |
| Know where the compiled code differs from Node | [Semantics and limitations](limitations.md) |
| Build and test the compiler itself | [Contributing and testing](contributing.md) |

## Design rules

- **Exact or nothing.** A construct is supported only when the compiled code behaves as JavaScript does, including edge cases such as negative zero, NaN, UTF-16 strings and property order. Where exactness depends on a proof (for example, that an array's sharing cannot be observed), the compiler proves it or rejects the code.
- **Deterministic output.** The same input gives byte-identical Rust: UTF-8, LF line endings, no timestamps and no machine-specific paths.
- **Thread-safe output.** Generated values are `Send + Sync`: objects with identity are `Arc<RwLock<..>>` handles, so compiled code can be used from several threads.
- **No project-specific presets.** Every feature is general; the compiler has no special cases for particular projects.
- **Dependencies are compiled, not ported.** Packages go through the compiler from their own source ([JavaScript](modules/javascript-packages.md) or [TypeScript](modules/typescript-packages.md)). Keeping a package as JavaScript in an embedded engine is a separate, opt-in [interop mode](modules/interop.md).

## The goal

The driving workload is an OOXML (Office Open XML) library written in TypeScript: the aim is to compile that library and its dependencies, such as `@xmldom/xmldom`, to a Rust crate for native performance and multithreading. Features are prioritised by how often that code base uses them, but each one is implemented as a general rule of the language.
