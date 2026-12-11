---
title: Interop mode
parent: Modules and packages
nav_order: 4
---

# Interop mode: packages kept as JavaScript
{: .no_toc }

1. TOC
{:toc}

`--interop-package NAME` (repeatable) keeps an installed package as JavaScript: the program's own TypeScript compiles to Rust as usual, and the package runs at run time in a QuickJS engine embedded in the generated code. It is opt in per package; compiling a package from source (`--compile-package`, `--package-source`) stays the default, and one package cannot be selected both ways.

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --interop-package @xmldom/xmldom --input entry.ts --output entry.rs
```

## The `rquickjs` dependency

The generated module then needs the `rquickjs` crate (QuickJS is C, built by the `cc` crate, so a C compiler must be available; on Windows the MSVC environment). Its first lines name the dependency, and the compiler writes it beside the output as `entry.deps.toml`, to add to the crate's `Cargo.toml`:

```toml
[dependencies]
rquickjs = { version = "=0.15.0", features = ["loader"] }
```

A module without interop imports does not need it (and no `.deps.toml` is written).

## Bundling

The package's JavaScript is found by Node's resolution from the importing file (`exports` with the `import`, `node` and `default` conditions, else `main`), and every file it loads is embedded in the generated module as a string, so the binary is self-contained. A CommonJS file reaches others through static `require('...')` calls, resolved as Node's `require` does (relative files, JSON files and other installed packages); a small CommonJS loader provides `require`, `module`, `exports`, `__filename` and `__dirname`. An ES module reaches others through static `import`/`export ... from` and is loaded by QuickJS's own module loader. Module ids are the owning package's name and the path inside it, so the output has no machine-specific paths. A non-literal `require`, dynamic `import()`, an ES module importing CommonJS and `require` of an ES module fail when bundling. Node.js built-in modules are not provided: a `require('fs')` (or an import from `node:fs`) succeeds, and touching the module fails with an error naming it (`Node.js built-in module 'fs' is not available in interop mode (fs.readFileSync)`). Node's globals (`process`, `Buffer`, timers) are not defined. `console.log`, `info` and `debug` (standard output) and `warn` and `error` (standard error) print strings, numbers, booleans, `null` and `undefined` as Node does; other values fail. A package is loaded when the program first uses it, not at startup.

## The boundary

The boundary is typed by the package's declaration files under the program's checker:

- Named, default and namespace imports (`import * as ns`) of functions, classes and constants. A call uses the signature the checker resolves (overloads resolve statically; a generic signature must be instantiated with concrete types at the call). `new C(...)`, methods, property reads and writes (`obj.p = v`) and static members of classes work on objects of the package. A default import of CommonJS is `module.exports` (its `default` when it was compiled from an ES module), as with esbuild and TypeScript's `esModuleInterop`.
- Numbers, strings (as UTF-16, lone surrogates included), booleans, `null`/`undefined` (`T | null`, `T | undefined`, `T | null | undefined`), arrays and plain records (interfaces and object types without methods) are copied at each call, in both directions. A record's optional field that is `undefined` in Rust is left out of the JavaScript object.
- Class instances and other objects with methods or accessors stay in JavaScript. Rust holds a handle (`__tsr_js::Object`, `Send + Sync`, cheap to clone); handles to one object are equal, so `===` across the boundary is JavaScript identity, exactly. A handle is released when its last Rust copy is dropped.
- A Rust closure or function passed for a parameter of a function type is a callback: JavaScript calls it with arguments checked against the declared parameter types, and its result goes back. A callback can call into the package again. It is valid only during the call it was passed to: a package that stores it and calls it later gets a `TypeError`.
- A thrown JavaScript error becomes the compiler's error value with its `name` and `message` (`catch (error)` sees them, and a function that calls into the package returns `Result`). An error a Rust callback throws reaches the JavaScript caller as an `Error` of the same name and message.
- Every value JavaScript returns is checked against its declared type at the boundary; a value of another type is a `TypeError` naming the operation (`interop boundary: the result of counter-kit.lie must be a number, got a string`), never coerced. A result typed as a class of the package must be an instance of it.

## Threading

The engine runs on its own thread, started on first use. Each operation is a message to it; the calling thread blocks on the reply and, while it waits, runs the callbacks JavaScript calls (the JavaScript thread waits for each callback's result in turn, serving any calls the callback makes), so Rust -> JavaScript -> Rust -> JavaScript re-entrancy does not deadlock and the Rust side stays `Send + Sync`. Calls from several Rust threads are served one at a time, as JavaScript is single-threaded (a call from another thread may run while a callback is pending, as at an `await`).

## Fails closed

Interop fails closed at compile time with the reason: boundary types the boundary cannot express (`any`, `unknown`, `symbol`, `bigint`, enums, tuples, dictionaries, unions it cannot tell apart at run time such as `string | number`, built-in objects such as `Date` or `Map`, uninstantiated generics), function values other than callback arguments (an imported function or class used as a value, a function returned by JavaScript, a callback with optional or rest parameters), rest parameters and spread arguments, computed member access (`obj[key]`), `instanceof` with a package class, compound assignment to a property, re-exporting the package, `import = require` and side-effect-only imports, and module-level values computed by the package (create them in a function). Async is not supported yet: a declared `Promise` result fails at compile time, and a Promise where another value is declared fails at run time.

## Trade-offs

Interop trades the compiled lane's guarantees for coverage: the package runs unmodified with JavaScript semantics, but in an interpreter (slower than compiled code), with a C dependency, copying data at every crossing, and type errors that the compiled lane finds at compile time surface at run time at the boundary. Compiling from source gives native code with no engine and no copies, for the subset of JavaScript the compiler supports.

See [Generated code and embedding](../generated-code.md#interop-dependencies) for adding the dependency to a crate, and the [FAQ](../faq.md) for when to choose interop over compiling from source.
