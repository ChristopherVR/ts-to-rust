# Native TypeScript project discovery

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
Exit 1 means some sources or edges were blocked. Exit 2 means a CLI, file,
or processing-limit error prevented a report.

Supported resolution includes ordinary JSONC configurations, local single-file
extends and references, files/include/exclude, TypeScript extension substitution,
explicit path aliases, and selected package imports/exports with exact or wildcard
entries and ordered conditions. A matching TypeScript path alias wins over a package
import map, including aliases beginning with `#`; this allows a clean checkout
to use its actual source instead of requiring build output under `dist`. Sources
and manifests must resolve inside the requested repository.

The native command discovers only the selected projects and their dependency
closures; it does not audit a tracked-file inventory. It does not yet reproduce all
TypeScript resolution modes, external config inheritance, arbitrary dynamic loaders,
package metadata fallbacks, built-in/runtime modules, or non-source assets. The
report conservatively blocks unsupported or unresolved edges instead of treating
declarations as executable implementations.

**This is discovery, not native compilation.** The separate project audit still
uses the TypeScript checker and lowering in Node, and the Rust backend still emits
from checked IR. A discovered graph is not proof that it can emit an assembled
Rust crate or pass Cargo.
