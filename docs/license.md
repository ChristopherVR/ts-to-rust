---
title: License
---

# License

ts-to-rust is licensed under the **GNU General Public License, version 3 only** ([`LICENSE`](https://github.com/ChristopherVR/ts-to-rust/blob/main/LICENSE)), with an **output exception** ([`LICENSE-EXCEPTION.md`](https://github.com/ChristopherVR/ts-to-rust/blob/main/LICENSE-EXCEPTION.md)).

## What this means in practice

| You want to... | Terms |
|---|---|
| Compile your own TypeScript or JavaScript and ship the result | **Any license you choose, including proprietary.** Everything the compiler generates is exempt from the GPL. |
| Ship generated code that contains the embedded runtimes (`__tsr_object`, `__tsr_async`, `__tsr_js`, ...) | Also exempt: runtime support code copied into the output is covered by the exception, even though it is also part of the compiler's source. |
| Ship the `.deps.toml` manifests the compiler writes, and binaries built from the output | Also exempt. |
| Distribute the compiler itself, a modified version, a fork, or a tool that incorporates its source | **GPL-3.0-only.** You must make the corresponding source available under the same license. |

Compiling your code with ts-to-rust does not place your code, or the code generated from it, under the GPL. The exception is an additional permission under section 7 of the GPL; if you modify the compiler, you may extend the exception to your version, but you are not obliged to.

Third-party crates the generated code depends on keep their own licenses (in interop mode, `rquickjs` and the QuickJS engine it builds).

## Third-party code in the output

In [interop mode](modules/interop.md) the generated module embeds third-party JavaScript under the MIT license: parts of Node.js 24 (`util.inspect` and its primordials, unmodified, its `string_decoder` ported to JavaScript) and the `readable-stream`, `abort-controller` and `event-target-shim` packages, besides the packages you select. The output exception covers ts-to-rust's own code only; this code keeps its license, whose copyright and permission notice must go with copies of a program built from the output. The texts are in [`THIRD_PARTY_NOTICES.md`](https://github.com/ChristopherVR/ts-to-rust/blob/main/THIRD_PARTY_NOTICES.md), which the crate ships, and in the license headers kept in the generated module. Packages you compile or bundle from npm keep their own licenses as well.

This page is a summary; the license texts are authoritative.
