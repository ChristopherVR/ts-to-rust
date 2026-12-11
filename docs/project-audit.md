---
title: Project audit
nav_order: 9
---

# Project audit
{: .no_toc }

1. TOC
{:toc}

Run the native emitter on every supported implementation in one or more TypeScript projects. The audit does not generate or publish a Rust crate, even when it passes.

```sh
node bin/ts-to-rust.mjs project --project tsconfig.json --project packages/tools/tsconfig.json \
  --root . --inventory tracked-sources.json --report audit.json --emitter target/debug/ts-to-rust-emit
```

## Selecting sources

Use normal TypeScript configurations and project references. For repo-wide coverage, repeat `--project` for independent configurations and provide a JSON array of repo-relative tracked source paths via `--inventory`. With no inventory, the audit checks for unconfigured source files under the selected project directories outside standard dependency and generated-output directories. An inventory source absent from every configured closure blocks the audit; existing orphan sources are also attempted using fallback settings to expose additional diagnostics.

## The report

The versioned report contains project roots and references, all audited sources with their outcomes, resolved and unresolved dependency edges, and TypeScript diagnostics. A source can have separate records for multiple configurations; a failure in any configuration blocks. Fallback records use a null project. Declaration-only files are recorded without Rust output; runtime edges that only resolve to declarations, non-static edges, unresolved dependencies, conversion errors, and emitter errors block the audit.

## Exit status

Exit status 0 means the audit passed for the supplied graph. Exit status 1 means the audit was blocked or an operational error occurred. Require a fresh report with `mode: "audit"` and `status: "passed"`; neither status claims the emitted modules form a Cargo crate.

The report has `schemaVersion: 1`. Each configured project is checked with strict options (`strict`, `strictNullChecks`, `noImplicitAny`, `noImplicitReturns`). Orphan sources are attempted with fallback settings (`ES2022`, `ESNext` modules, `Bundler` resolution, `allowJs` and `checkJs`). For flags, see the [configuration reference](configuration.md#ts-to-rust-project-audit).
