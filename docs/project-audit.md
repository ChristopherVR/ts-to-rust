---
title: Project audit
---

# Project audit

Run the native emitter on every supported implementation in one or more TypeScript projects. The audit does not generate or publish a Rust crate, even when it passes.

```sh
node bin/ts-to-rust.mjs project --project tsconfig.json --project packages/tools/tsconfig.json \
  --root . --inventory tracked-sources.json --report audit.json --emitter target/debug/ts-to-rust-emit
```

## Selecting sources

Use normal TypeScript configurations and project references. For repo-wide coverage, repeat `--project` for independent configurations and provide a JSON array of repo-relative tracked source paths via `--inventory`. With no inventory, the audit checks for unconfigured source files under the selected project directories outside standard dependency and generated-output directories. An inventory source absent from every configured closure blocks the audit; existing orphan sources are also attempted using fallback settings to expose additional diagnostics.

## The report

The versioned report contains project roots and references, all audited sources with their outcomes, resolved and unresolved dependency edges, and TypeScript diagnostics. A source can have separate records for multiple configurations; a failure in any configuration blocks. Fallback records use a null project. Declaration-only files are recorded without Rust output; runtime edges that only resolve to declarations, non-static edges, unresolved dependencies, conversion errors, and emitter errors block the audit.

## Package entry points

The sweep converts each source as `ts-to-rust --input` would, with the project's own settings and the selected packages (`--compile-package`, `--package-source`, `--interop-package`); a source that imports a package you did not select is blocked. To check what a separately deployed library exports, name its entry points:

```sh
node bin/ts-to-rust.mjs project --project tsconfig.json --report audit.json --entries-only \
  --entry src/xml/index.ts --entry src/units/index.ts --compile-package @xmldom/xmldom
```

Each `--entry` converts as `ts-to-rust --input` would, with the first project's configuration and the package flags, into a module of its own, and goes through the emitter. The report then has an `entries` array of `{ path, status, diagnostic }` records, where `status` is `converted`, `unsupported` or `emit-error`; any entry that does not convert blocks the audit. `--entries-only` skips the per-source sweep, so `sources`, `dependencies` and `diagnostics` stay empty.

## Exit status

Exit status 0 means the audit passed for the supplied graph. Exit status 1 means the audit was blocked or an operational error occurred. Require a fresh report with `mode: "audit"` and `status: "passed"`; neither status claims the emitted modules form a Cargo crate.

The report has `schemaVersion: 1`. Each configured project is checked with strict options (`strict`, `strictNullChecks`, `noImplicitAny`, `noImplicitReturns`). Orphan sources are attempted with fallback settings (`ES2022`, `ESNext` modules, `Bundler` resolution, `allowJs` and `checkJs`). For flags, see the [configuration reference](configuration.md#ts-to-rust-project-audit).
