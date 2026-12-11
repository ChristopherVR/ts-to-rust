---
title: Modules and packages
nav_order: 5
has_children: true
---

# Modules and packages

A program is the input file and every module it imports. Relative imports and tsconfig path aliases resolve to checked TypeScript source. A bare package import must be selected explicitly, in one of four ways:

| The package is... | Use | It becomes | Page |
|---|---|---|---|
| TypeScript source installed locally, resolved under the program's options | `--allow-package NAME` | Rust, compiled with the program | [Module resolution](resolution.md) |
| TypeScript source with its own `tsconfig.json` | `--package-source NAME=DIR` | Rust, compiled under its own options | [TypeScript packages](typescript-packages.md) |
| Untyped CommonJS JavaScript | `--compile-package NAME` | Rust, compiled from its JavaScript with inferred types | [JavaScript packages](javascript-packages.md) |
| Any JavaScript package with declaration files | `--interop-package NAME` | JavaScript, run by QuickJS embedded in the generated code | [Interop mode](interop.md) |

Without one of these, a bare import fails with `bare dependency requires an explicit tsconfig paths alias, --allow-package or --compile-package`. Compiling from source is the default approach; interop is opt in per package, and one package cannot be selected both by `--compile-package` and `--interop-package`.
