---
title: TypeScript packages
---

# TypeScript packages compiled from source

`--package-source NAME=DIR` (repeatable) compiles a TypeScript package from its own source under its own compiler options, whatever the options of the program importing it:

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --package-source @scope/codec=../codec --input entry.ts --output entry.rs
```

## The package directory

`DIR` holds the package's `package.json` (its `name` must be `NAME`) and the `tsconfig.json` that supplies its options. Each package is a compilation unit of its own (`src/package-units.mjs`):

- The package's program (every file of its tsconfig, its own options plus what lowering needs: strict null checks, no implicit `any`, no ambient `types`) must type-check, and its declarations must emit. A failure names the package, its tsconfig and the options that matter (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `module`, `moduleResolution`).
- The importing program sees the package as a consumer of the published package does: through the declaration files emitted from the package's program, at the paths `tsc` would write them, checked under the importer's options. An import of `NAME` or `NAME/sub` resolves through the package's `exports` (the `types` condition first), else `types`, `typings` or `main`. A file belongs to the package whose root contains it however it is reached (the package name, tsconfig `paths`, a workspace link or a relative path): such an import resolves to that file's declarations, never to the source, and a file in the root that is not one of the package's compiled sources fails.
- One lowering pass covers every unit. Each question about a node, type, signature or symbol is answered by the checker of the unit that owns it, so the package's files are lowered with the types of their own options. A declaration of the surface is the package declaration it was emitted from (same source file, same name path), so classes, functions and constants have one identity on both sides; records are structural, so the same shape is one Rust struct.
- A package imports its own files by relative paths, and other packages compiled from source by name: another `--package-source` package, through that package's declaration surface checked under the importing package's own options (exactly as the program sees it), and a `--compile-package` JavaScript package, through its typed modules (which need not be under the package's `rootDir`). Packages that import each other in a cycle fail (`packages compiled from source import each other in a cycle: one -> two -> one`), as does an import of any other package (the package's own check reports it, `Cannot find module`). The program's input cannot be one of the package's files. Lowering errors in a package's files name the package and its options.

## Packages importing packages

Every package keeps its own options along a chain: with `--package-source @demo/mid=mid --package-source @demo/base=base`, `@demo/mid` (say, lenient options in Node's module mode) is checked against the declarations emitted from `@demo/base` (say, strict options with `exactOptionalPropertyTypes`), and the program against those of both. A declaration has one identity in every unit: a class of `@demo/base` created in `@demo/mid` and used by the program is one Rust type, and a record shape is one struct. A package importing a JavaScript package (`--compile-package kit`) sees the same typed modules as the program, so `kit`'s classes are shared the same way (`test/package-graph.test.mjs`).

## Compiler options and semantics

Options change what code may be written, not what it does, and the lowering keeps JavaScript's semantics under either setting. With `exactOptionalPropertyTypes` off an optional field may hold an explicit `undefined`; a compiled record holds one empty value for a missing field and an explicit `undefined`, and the only operation that tells them apart, an object spread, is decided from the whole program's records (see [optional fields and spreads](../language/records.md#optional-fields-and-spreads)). With `noUncheckedIndexedAccess` off an element or key read is typed as defined, but the compiled read still yields `undefined` past the end: it is never unwrapped on the strength of its type (using it where a defined value is needed fails at conversion, and says so), a destructured array element without a default must be a required tuple element, and a capture group (`m[1]`, `m.groups.name`) stays optional (check it with `??` or `!`).
