---
title: Native frontend and discovery
---

# Native frontend and discovery

`ts-to-rust-graph` is a standalone Rust binary (`native/src/project_graph_main.rs`, `native/src/project_graph/`). It has two modes: project discovery (`--report`) and scalar compilation of a checked entry (`--entry`). Neither needs Node. See the [configuration reference](configuration.md#ts-to-rust-graph) for its flags and exit codes.

## Project discovery

The compiler offers a Rust executable for inspecting a TypeScript project's source
graph without Node. It uses the bundled native Tree-sitter TypeScript and TSX grammar.
It reads the selected configurations, parses sources, and resolves dependencies
without running project scripts, plugins, JavaScript, or package managers.

```sh
cargo build --locked --bin ts-to-rust-graph
target/debug/ts-to-rust-graph --root /path/to/repo --project tsconfig.json \
  --project packages/tools/tsconfig.json --report new-graph.json
```

Use an absolute path or a path relative to `--root` for each project. References
are followed. Without `--report`, the binary writes JSON to stdout. A report path
must not already exist. The versioned `native-discovery` report lists projects,
sources, and dependency edges in stable order, with explicit diagnostics.
Exit 0 means the requested graph was discovered within the supported rules.
Exit 1 means discovery was blocked. At the project, source or dependency-count
limit, a blocked report sets `truncated: true` and identifies the first project
or source not scanned. Retained sources include all their discovered edges.
Do not use a truncated report as a complete inventory. Exit 2 means a CLI,
file or other processing error prevented a report.

Supported resolution includes ordinary JSONC configurations, local single-file
extends and references, files/include/exclude, TypeScript extension substitution,
explicit path aliases, and selected package imports/exports with exact or wildcard
entries and ordered conditions. Include and exclude patterns are relative to the
configuration that declares them, even when inherited separately. Patterns may
select neighboring folders inside the declared root. Discovery walks their literal
subtrees within the existing limits; patterns cannot leave the root or use parent
segments after a wildcard. A path alias that resolves to source wins over package
lookup, including aliases beginning with `#`. If all its substitutions are
missing, normal package import/export resolution continues. A declaration-only
runtime target or a target outside the requested root still fails. Sources
and manifests must resolve inside the requested repository. Type-only wildcard
re-exports (`export type * from` and `export type * as Namespace from`) are
reported as type dependencies, including when they resolve to declarations. They
do not become runtime exports. In `.d.ts`, `.d.mts`, and `.d.cts` files, even
plain imports and re-exports are declaration links, not runtime dependencies.
They follow the file's module-resolution mode before selecting a package's
types condition. A declaration written as `import Alias = require(...)`
reports a `type-require` edge. Declarations never satisfy value imports in
implementation files, and explicit import attributes on declarations remain
unsupported. Inline literal imports in TypeScript type positions also produce type
edges, including array and indexed-access suffixes in annotations, qualified
imports with nested generic arguments in declaration fields, and
`typeof import(...)` within a type. A literal type query on the type side of
`as` or `satisfies` also remains type-only, including an array suffix. Its
value operand is still evaluated at runtime. A leading inline import in a
parenthesized union array type, for example `(import("./model.js").Item |
undefined)[]`, is recovered only when the native grammar confirms the original
location is part of that type.
An import expression in runtime code remains a dynamic dependency, even inside a
runtime `typeof`. Unsupported type import arguments are reported rather than
executed.
Declaration parameters with `in`, `out`, or `in out` modifiers and ordinary
ASCII names are discoverable in interfaces, classes, and type aliases. This
preserves their dependencies and does not validate variance semantics or add
generic lowering to native scalar compilation.
Semicolon-free generic overloads in interfaces remain discoverable when the
native grammar confirms separate, complete call signatures across a recovered
newline boundary. This does not change the original TypeScript, lower overloads
to Rust, or treat a runtime generic expression as a declaration.
Malformed hexadecimal or Unicode escapes in raw tagged-template text no longer
hide graph dependencies inside the tag's substitutions. A fresh parse must
confirm ordinary tagged-template structure before accepting the discovery
view. Untagged literals, substitutions and optional-chain tags retain their
syntax diagnostics; lowering tagged templates is unchanged.
A discovery-only grammar recovery preserves dependencies around contextual
identifiers in optional type members and ordinary assignments, such as
`abstract` used as an identifier or `override` used as the target of an indexed
assignment. Actual class modifiers and the original source for lowering are
unmodified; unrelated syntax errors remain diagnostics.

The native command discovers only the selected projects and their dependency
closures; it does not audit a tracked-file inventory. It does not yet reproduce all
TypeScript resolution modes, external config inheritance, arbitrary dynamic loaders,
package metadata fallbacks, built-in/runtime modules, or non-source assets. The
report conservatively blocks unsupported or unresolved edges instead of treating
declarations as executable implementations.

Discovery mode does not type-check or emit. The general project audit still
uses the TypeScript checker and lowering in Node. A discovered graph is not
proof that it can emit an assembled Rust crate or pass Cargo.

## Native scalar compilation

Pass `--entry` to type-check, link and emit an explicitly bounded scalar module
graph completely in the Rust executable. Provide one project configuration and
one ESM TypeScript entry; imported modules are found by the same native resolver.
The output is one Rust module with the entry's public exports. Dependency-only
bindings remain private, and unreachable private declarations are validated
before omission.

At module scope, local interfaces and non-default interface exports are type-only: an
interface declaration adds no runtime value or generated Rust. Its name still
cannot be read as a value, and an interface does not extend the set of supported
runtime type annotations. Named interface exports do not satisfy runtime
imports; declaration merging and ambient declarations remain outside this path.

```sh
target/debug/ts-to-rust-graph --root /path/to/repo --project tsconfig.json \
  --entry src/index.ts --output new-generated.rs
```

This mode currently accepts primitive number, boolean and UTF-16 string constants (with or without a matching
annotation), functions and const-bound arrows with required named scalar parameters
and explicit scalar return annotations. Expression bodies are supported for arrows.
A final parameter may also destructure one optional boolean property with a literal
boolean fallback and an empty object default, for example
`{ enabled = true }: { enabled?: boolean } = {}`. Direct callers can omit it,
pass `{}`, or set that property to a boolean expression. The Rust export accepts
`Option<bool>`: `None` selects the fallback and `Some(false)` remains false.
Nonliteral objects, spreads, and wider option shapes are not supported here.
Block bodies allow up to 32 preceding
non-shadowing scalar const declarations and one final return expression, named
runtime imports, named export lists (`export { binding }` or `export { binding as alias }`)
for supported local or imported bindings, scalar unary/arithmetic/comparison/boolean operators, ternaries,
direct typed calls, and direct calls on the unshadowed built-in Math object
(abs, ceil, floor, min, max, round, sqrt and trunc). Module constants accept literals, imported constants, earlier local constants,
and pure finite `+`, `-`, `*`, `/`, and `%` numeric arithmetic. String constants use
immutable Rust slices; string literals preserve raw Unicode and fixed-width `\uXXXX`
escapes, including isolated UTF-16 surrogates. Other string escape forms and coercions
remain unsupported. Forward references, non-finite
values during module initialization, calls in initializers, global mutation,
computed or optional method access, and Math coercions are outside this mode. Conditions must
be boolean; the compiler does not infer JavaScript coercions. Unsupported syntax,
types, ambiguous wildcard or namespace exports, dependencies outside the checked subset, project references, and value cycles fail
before writing output.
The intentionally bounded entry mode is not the whole-project audit or a
replacement for the full TypeScript checker. Multi-crate linking and Cargo
package validation remain separate work.

## Entry lowering details

Functions may return a freshly owned, explicitly typed `Map<string, V>`, where
`V` is `string`, `number` or a checked plain record. Local `new Map<K, V>()`
bindings support direct `get`, `has`, `size`, and standalone `set`, `delete` and
`clear`. Rust uses the same UTF-16 key comparison and insertion order as
JavaScript, including replacement of an existing key without moving it. An
absent lookup remains undefined, not a default value. Map parameters, independently
mutable aliases and constructor initializers are not yet lowered.

A local interface or inline object type with string, number and boolean fields
can be lowered to a Rust struct. A literal must supply required fields and
write its properties in declaration order, using direct names or shorthand.
An optional field is either omitted or supplied with a value known to be
defined. This keeps omission distinct from writing an own property holding
`undefined`, a form the native frontend does not yet support. Map reads of
record values can return `undefined` or use a fallback of the same record type.
Record identity, mutation, extended/generic interfaces and structurally
equivalent but separately declared record shapes remain unsupported.

Named type-only imports and inline type-only bindings can supply a checked
record from a single directly exported, nongeneric plain interface or object
type alias. The compiler reads only the declaration shape. A type-only edge
does not add a module to the emitted runtime graph. `Pick<Shape, 'field' | 'other'>` selects
known members before validating their leaf types. `Required<Shape>` makes
checked optional fields required. Intersections of records append disjoint,
declared fields. Shadowed utilities, unknown keys, overlapping fields, and
unproven re-exported or generic declaration shapes are not lowered.

Explicit `T | undefined` on supported scalar values or a checked record lowers
to Rust `Option<T>`. A direct `if (value !== undefined)` narrows an immutable
binding in its branch. A direct `if (value === undefined)` narrows it after
the branch if the branch always exits. A true conjunction or a false
disjunction can narrow each operand when that operand's outcome is guaranteed,
including while checking the right operand of a short-circuit expression.
`trim`, `trimStart` and `trimEnd` match ECMAScript whitespace rules,
not Rust's default whitespace classification.

Within a checked `for (const match of text.matchAll(/…/g))` block, a constant
index from 0 to 31 reads a capture. A capture the pattern can omit is optional;
use a fallback if the consuming operation requires a string. The capture object
does not escape the loop in this mode.

The standalone graph binary accepts a checked TypeScript entry without Node:

```sh
cargo build --locked --bin ts-to-rust-graph
target/debug/ts-to-rust-graph --root path/to/project --project tsconfig.json --entry src/entry.ts --output entry.rs
```

Native entry lowering is still narrower than the Node front end ([Language support](language/index.md)). It includes checked numeric/boolean declarations and cross-module calls, plus private module-constant `TextDecoder` bindings for non-streaming UTF-8 and UTF-16LE/BE with literal BOM and fatal options. A no-argument constructor selects UTF-8 with BOM stripping and replacement of malformed input. Decoding takes a borrowed byte slice and returns UTF-16 units. Fatal decoding and its callers use a typed Rust `Result`; unchecked options, escaping decoder values, streaming and general exceptions fail closed.

A function may declare a return union of quoted string literals. Each return must be a literal member or a conditional whose alternatives both satisfy the union. The generated Rust carries the original UTF-16 units; unions in parameters, mixed unions, and values whose membership cannot be proven still fail closed.

The native frontend links supported scalar values through named ESM imports, `export { name as alias } from './module.js'` and unambiguous `export * from './module.js'` chains. Explicit exports take precedence, and two paths to the same original binding count once. Forwarding does not introduce a local binding. Each linked implementation must be within the checked native subset. Conflicting wildcard origins, missing targets, default exports, namespace objects, type-only export clauses, initialization effects, and value cycles fail closed.

Native byte expressions support read-only numeric indexing and contiguous const destructuring, with strict equality and numeric `??` defaults for missing bytes. Direct `Uint8Array.at(index)` uses a numeric index truncated toward zero, counts negative indices from the current view’s end, and returns undefined outside that view. This differs from bracket indexing, which does not truncate or count from the end. Read-only `Uint8Array.subarray` uses relative byte windows, including omitted bounds. A `DataView` parameter takes the visible slice only, or construct a view from one byte binding's `buffer`, `byteOffset` and `byteLength`. Integer reads of 8, 16 and 32 bits and floating-point reads of 32 and 64 bits check the window, default to big-endian, and propagate typed range errors. Floating-point reads preserve signed zero and IEEE special values. Views cannot escape through return values; writes, identity and arbitrary backing buffers are unsupported. Numeric radix literals support exact integers through 2^53. A function body can use byte lengths, boolean guards, while loops and scoped unlabeled breaks. Local numeric counters support standalone increment, decrement, addition and subtraction assignments. Native string length, character access, slicing, prefix/suffix checks, substring search and unshadowed `String.fromCharCode()` use JavaScript UTF-16 code units. A local string accumulator supports same-type append. Nested blocks keep their own bindings. Mixed-type coercion, labeled control flow, value-producing updates and general branches remain outside this native boundary.

Strict equality (`===`, `!==`) between two checked strings compares their UTF-16 code units, including lone surrogates, without normalization or coercion. Binary `+` concatenates two checked strings without changing their code units; mixed-type coercion remains unsupported. The native frontend accepts quoted string literals with fixed-width `\uXXXX` escapes; other escapes and implicit string coercion are not yet supported there. A direct string `replace(regex, replacement)` accepts a checked regular expression literal (up to 1024 UTF-16 units) and a typed string replacement. It retains JavaScript capture substitutions and UTF-16 matching. The generated Rust embeds the regex engine and lazily compiles each pattern once, with fresh match state each time. A direct regex literal `/pattern/flags.test(input)` accepts a typed string and returns a boolean, preserving JavaScript matching and giving each evaluation a fresh match position. Dynamic patterns, callback replacements and optional calls remain unsupported in native entry lowering.
