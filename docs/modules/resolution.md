---
title: Module resolution
parent: Modules and packages
nav_order: 1
---

# Module resolution
{: .no_toc }

1. TOC
{:toc}

## Imports in a program

- Named and namespace imports of supported values, relative specifiers and project-selected tsconfig `paths` aliases, plus named and star re-exports. TypeScript resolves them; the compiler checks every direct dependency, including barrels, for unsupported runtime behavior.
- Type-only declarations are erased normally; namespace objects are not runtime values. A module of types only compiles to an empty Rust module.
- Checked package subpaths and private imports support exact keys, wildcards, and conditional targets. Static CommonJS TypeScript (`.cts`) supports `import = require(...)`, named scalar exports, and `export =` of a local scalar binding. Dependencies must resolve to checked source.
- Default imports or exports, namespace re-export objects and dynamic module loading are not supported yet.

### Import cycles

Modules may import each other in a cycle: compiled modules have no load order (functions are items and module data is built on first use), so a cycle compiles when no module of it reads a binding of another module of the cycle while it loads, that is, from top-level code, a variable initializer (a function or arrow initializer is not run), a class's `extends` clause or static members, or the module's own functions and classes those mention. Such a read could throw a TDZ `ReferenceError` in JavaScript, depending on which module loads first, and fails at conversion.

## Module-resolution parity

The compiler checks supported TypeScript module graphs and emits standalone Rust. It does not run project build scripts, bundler configuration, or imported code during conversion.

### Select the same environment as your bundler

Pass the project's `tsconfig.json` using `--project`. For a bundler-style ESM project, set `moduleResolution` to `Bundler` and use `customConditions` to match the environment conditions your actual bundler enables, such as `browser` or `node`. Export-map key order controls precedence if several keys match. The order in which you list the active conditions does not change that precedence.

For each trusted local installed package whose TypeScript source should be included, pass `--allow-package PACKAGE`. Use the package name, not the import subpath. The compiler can translate checked direct source targets; it does not infer a Rust implementation from a declaration-only API or run the package's JavaScript. Package and private specifier resolution must agree with the type checker. The analyzer checks all visited modules for unsupported effects, even if only one export gets used.

~~~sh
node bin/ts-to-rust.mjs --project tsconfig.browser.json --allow-package @example/metrics --input src/entry.ts --output generated.rs
~~~

### Wildcards and CommonJS

Both `exports` and `imports` support single-wildcard keys, such as `"./features/*"` and `"#internal/*.js"`. Exact keys win. If patterns overlap, the longest prefix wins, followed by the longest pattern. A winning `null` blocks the request without falling back. Capture substitution may span directories, but the resulting file must stay in the same package scope and exactly match the checker's source.

Use `import name = require("…")` for static CommonJS TypeScript dependencies and `.cjs` specifiers for relative imports of `.cts` files. Those files can expose named scalar values and functions, or use `export =` with one local immutable scalar or named scalar function. A root entry using `export =` exposes that declaration under its local name in Rust.

For a bundler project with package maps, set `module` to `Preserve` and `moduleResolution` to `Bundler`. A static require uses the `require` condition, and the map must point at a checked `.cts` source, not a JavaScript implementation or declaration. Explicit require of local `.cts` sources is also tested under NodeNext. If an actual relative `.cjs` in an allowlisted package shadows the inferred `.cts` file, conversion stops.

### What the tests prove

The same TypeScript fixtures are bundled and executed with pinned esbuild, webpack, and Vite. They select separate browser and Node targets, and exercise named package subpath exports, private package imports, a TypeScript path alias, and multiple active conditions. The fixtures exercise wildcard precedence, including exact matches overriding patterns, and a dual import/require package with a transitive CommonJS dependency. The generated Rust is compiled and executed, and its result must match each JavaScript bundle. A separate fixture also runs JavaScript emitted by TypeScript directly in Node. Bundler configurations for the fixtures are explicit: in particular the Vite SSR test bundles the dependency instead of delegating its resolution to Node.

This is a tested contract for those module shapes, not universal bundler compatibility. Bundler-specific plugins and aliases configured outside tsconfig, arbitrary JavaScript CommonJS, ESM named/default imports from CommonJS, dynamic imports or require calls, export target arrays, external private-import targets, initialization side effects or value cycles, and divergent type/runtime implementations are not silently emulated. Do not use the generated crate as a replacement for an unsupported project until the relevant behavior is covered by a parity fixture.

### The native graph resolver

The standalone Rust graph resolver ([native frontend](../native-frontend.md)) keeps legacy `package.json` `browser` remapping out of
type-only resolution. Type edges follow normal declaration entries and active export-map
conditions; a `browser` condition in an `exports` map is distinct from the legacy `browser`
field. Legacy packages can supply declarations through either the `typings` or `types` field.
When export maps are inactive, the native graph can also read `typesVersions` for type-only
edges. It uses the compiler's pinned TypeScript checker version, the first matching range,
the most specific matching path, and ordered candidate targets. An active export map still
takes precedence, and a declaration remap does not select a runtime implementation.
Supported ranges use stable versions, partial versions and wildcards, comparator sets,
hyphen ranges, tilde/caret ranges, and disjunctions. Unmodeled version syntax fails closed.
When a type-only dependency has no source target in the primary package, or the package is
absent, the resolver can use the installed `@types` companion for the same subpath. Invalid
metadata and blocked export subpaths still stop resolution. A declaration companion never
supplies a runtime implementation, and runtime dependencies that require legacy browser
remapping still block.

Configuration references: [Node package maps](https://nodejs.org/api/packages.html#subpath-patterns), [TypeScript module resolution](https://www.typescriptlang.org/docs/handbook/modules/reference.html), [esbuild conditions](https://esbuild.github.io/api/#conditions), [webpack condition names](https://webpack.js.org/configuration/resolve/#resolveconditionnames), [Vite shared options](https://vite.dev/config/shared-options#resolve-conditions), and [Vite SSR options](https://vite.dev/config/ssr-options).