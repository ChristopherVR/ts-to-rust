---
title: Module resolution
---

# Module resolution

## Imports in a program

- Named and namespace imports of supported values, relative specifiers and project-selected tsconfig `paths` aliases, plus named and star re-exports. TypeScript resolves them; the compiler checks every direct dependency, including barrels, for unsupported runtime behavior.
- Type-only declarations are erased. A module of types only compiles to an empty Rust module.
- Checked package subpaths and private imports support exact keys, wildcards, conditions and ordered target arrays. Private imports can point to the package’s own exports or allowlisted dependencies. Static CommonJS TypeScript (`.cts`) supports `import = require(...)`, named scalar exports, and `export =` of a local scalar binding. Dependencies must resolve to checked source.
- Default exports and imports, below.
- Namespace imports and namespace re-exports in dependencies (`export * as ns from './lib.js'`) support nested member reads, including `ns['count']`. A local `const alias = ns` preserves identity and live reads. Destructuring takes a snapshot. You can compare namespaces for equality and read `typeof ns`. Passing a namespace as an ordinary object, indexing it with a runtime key and exposing it as an entry-point Rust value remain unsupported.
- `export *` re-exports every name of the module but `default`; a name the module declares or re-exports by name wins over a star, and one binding reached through several stars is one export. Where two stars export a name from different bindings, ECMAScript leaves the name out (importing it is an error), while TypeScript rejects the module (TS2308), so it fails at conversion.
- `import type`, `export type` and inline `type` specifiers (`import { type T, value }`) are erased; a class imported as a type only still compiles its module (its instances' methods live there). A default-exported interface is a type like any other.

### Default exports

Every form of default export compiles, and `import x from`, `import x, { y } from`, `import x, * as ns from`, `import { default as x } from`, `export { default } from`, `export { default as y } from` and `export { x as default }` reach it:

- `export default function name()` and `export default class Name` are the declaration, under its own name; the entry module's Rust API exposes the function as `default` too.
- `export default function ()` and `export default (...) => ...` are a function named `default`.
- `export default name` exports that binding.
- `export default <expression>` is a module constant named `default`, computed as any other module data (literally, or at compile time).
- An anonymous `export default class {}` can be imported and constructed through its default binding.

### Dynamic import()

`import('./module.js')` compiles with a string literal or a constant string built from earlier local string constants, concatenation and template expressions, and its promise settles when Node.js 24 settles it, counted in promise jobs, so its order against the program's other promise jobs matches Node 24 (it is the host's loader that decides it: other Node versions and bundlers settle it after other counts, a bundle's `Promise.resolve().then(...)` after two jobs). Compiled modules are linked at compile time; the import's promise reproduces the loader's timing:

- A module of the program's static graph (imported by the entry module, directly or not; the entry module itself too) is already loaded: the promise settles eight jobs after the call.
- The first `import()` of another module loads it: Node's loader walks the module's static imports depth first (in source order, skipping modules the walk has seen) before it instantiates them, so the promise settles `11 + 2 × height` jobs after the call, where height is the depth of that walk (0 for a module with no imports). The walk counts every module, loaded or not. A static import here is one the JavaScript TypeScript emits: `import type`, and imports whose names are only types or are never used as values, are dropped.
- A CommonJS module (checked `.cts` source with `export =`, or a package compiled from JavaScript) is one module of that graph, with no imports of its own: its requires are not part of it. Its first `import()` settles after 11 jobs (even when the program already required it), later ones after 8. Its namespace's `default` is its `module.exports`; read only that (`const { default: zip } = await import('./zip.cjs')`), since its other names depend on how Node scans the source.
- An `import()` of the same module while that load runs settles when the load ends, but no earlier than eight jobs after its own call; once the load has ended, the module is loaded.

A runtime path also works when TypeScript knows every possible string. Each alternative must resolve to a supported ES module. The path expression runs once, synchronously. Only the selected module loads, sharing its pending load, cache and live bindings with other imports of that module.

```ts
async function label(path: './first.js' | './second.js'): Promise<string> {
  const pending = import(path);
  const selected = await pending;
  return selected.label;
}
```

For a runtime choice, use a named namespace as above, read a member directly with `(await import(path)).label` or use a named `.then` parameter. A direct member read needs a matching export on every alternative. Local `const` aliases keep the same namespace identity and read live bindings. Destructuring takes a snapshot of each export in source order.

Bracket reads and calls accept literal keys and earlier `const` aliases of literals in the same file. For example, after `const key = 'read'`, you can call `selected[key]()` or `(await import(path))[key]()`. The called function can load another module with its own `import()`. A key expression that calls a function remains unsupported even if TypeScript gives it a single literal type.

```ts
const ns = await import(path);
const alias = ns;
const { count: before, extra = 0, default: label } = alias;
alias.bump();
// alias === ns, and ns.count reflects the call. before keeps the old count.
```

You can also destructure directly from `await import(path)`. A default runs only when the export is missing or `undefined`. It can suspend or throw before the next binding is read. Each binding must have the same compiled type across all alternatives after defaults. Computed names such as `const { [key]: before } = ns` accept string or number literals and earlier `const` aliases of those literals in the same file. Use a namespace read for collections. Rest bindings, runtime keys and nested patterns are unsupported here.

`Promise.all` can mix runtime choices with constant imports and ordinary values. For example, `const [a, n, b] = await Promise.all([import(path), 4, import('./first.js')])` preserves the selection in each position. If `path` selects the first module, `a === b` is true and both names see the same mutations. You can also use literal indices such as `values[0].label` in a named group result. If TypeScript infers `any` for a handler that computes a result from a selected export, give it a return type such as `group.then(([a, n]): number => a.count + n)`.

A namespace reads live bindings. These forms preserve the difference between reading a property later and taking a snapshot when the promise settles.

- `const m = await import('./module.js')`, then members `m.name` (read live, as from a static `import * as m`).
- `const { a, b: c, default: d } = await import('./module.js')` captures the values at that point, including mutable exports.
- `(await import('./module.js')).name` and `(await import('./module.js')).f(args)` wait for the import before reading the member or evaluating arguments.
- A local `const pending = import('./module.js')` can be awaited repeatedly. A local `const` alias and `Promise.resolve(pending)` keep the same promise. Strict equality distinguishes them from a fresh import promise. Both `pending.then(m => m.name)` and a direct `.then()` on the import can use the namespace in a callback.
- A compatible type annotation leaves the namespace tied to its original module. For example, if `other` has matching exports, `const q: Promise<typeof other> = pending` still reads the exports of `./module.js` when awaited. This also applies to typed callback parameters, namespace aliases and `Promise.all` bindings.
- `pending.then()`, `pending.then(m => m)` and `pending.finally(callback)` create new promises that retain the namespace on fulfillment. An async cleanup delays the next reaction. Throwing or returning a rejected promise from cleanup rejects the new promise and leaves the original one unchanged. A synchronous `.catch` handler can log and rethrow.
- `const group = Promise.all([import('./a.js'), compute(), pending])` accepts a fixed list of ES module imports, stored import promises, ordinary promises and values. The inputs start in source order. A rejection can end the wait before an import finishes. You can still await a stored import afterward.
- You can spread array literals inside the group, including nested literals and tuples marked `as const`. In `Promise.all([...[pending, , import(path)] as const, 4])`, the hole yields `undefined` and the selected namespace is at index 2.
- A local `const` can hold the group promise through aliases, `Promise.resolve`, identity reactions, `.finally` and rethrowing `.catch` handlers. Repeated awaits observe the same result. Use `const [a, n, b] = await group` or read a constant position such as `values[0].name` after `const values = await group`. A result alias such as `const copy = values` also supports `copy.length`, `copy['0']` and `copy[i]` for an earlier `const i = 0`. Namespaces remain live and ordinary values stay in input order.
- A fulfillment handler can destructure the group or use literal indices. Both `group.then(([a, n]) => a.total + n)` and `group.then(async values => values[0].total + values[1])` produce ordinary promises. A rejection handler passed as the second argument can recover with a matching ordinary value.
- `await import('./module.js');` as a statement.

Conversion fails for unbounded paths such as `path: string`, unresolved choices, escaping import promises, recovery callbacks that replace a namespace, modules whose `then` export may be callable, overlapping dynamic targets with order-dependent timing, and dynamic imports from CommonJS. Import groups require a fixed array literal passed to `Promise.all`. Each spread must also use an array literal. Mutation, runtime indices and passing the whole result to another function are unsupported. The loader also excludes interop packages and modules that load them statically. Initialization of dynamically loaded code must follow the module-data rules.

### Top-level await

Top-level `await` in expressions and statements and top-level `for await` in the static graph can build deterministic module data, computed at compile time ([Module data](../language/module-data.md)): the compiler loads the modules as Node evaluates a graph with async modules (depth first, each module after the modules it imports, a module that waits for an async module it imports running once that one finishes) and takes the value. The program's exported functions run after loading, as they run in Node after the entry module's evaluation. The evaluator drains the realm’s promise jobs under its time limit. Native promises and combinators can compute data, including recoveries from rejection. An uncaught rejection or an await that cannot settle through promise jobs fails conversion. Timers, I/O and mutable module state remain unavailable. Top-level `await` in a module that only `import()` loads, or in the graph an `import()` loads first, fails at conversion: Node evaluates such a module asynchronously, which changes when the import settles.

### Module loading

Bare imports such as `import './setup.js'` visit and validate the dependency and count toward loader timing. The compiler rejects observable initialization effects that cannot run as deterministic module data. Import attributes remain unsupported.

`import.meta.url`, `import.meta.dirname` and `import.meta.filename` describe the source file at conversion time. String-literal indexing and `typeof import.meta` also compile.

`import.meta.resolve(specifier)` accepts constant strings and finite unions of string literals, including package names, subpaths, self-references, private `#` imports, relative paths, URLs and Node builtins. You can bind location fields and the resolver together at module scope or inside a function.

```ts
const { url, dirname: folder, filename, resolve: locate } = import.meta;
const find = locate;
const asset = find('./data.json');
```

Use a separate `const` declaration for each alias and keep resolver aliases local. Both `typeof find` and `typeof import.meta.resolve` yield `"function"`. Destructuring accepts constant property names. Rest bindings, defaults and runtime keys remain unsupported.

At conversion time the compiler asks Node’s ESM resolver to resolve each specifier against its source file URL. This respects the nearest installation, the package’s `imports` and `exports` maps, and the `import` condition. Resolution does not load the target or grant permission to import it. A URL can name a file that does not exist. If Node throws for any candidate, conversion fails with its error code. At runtime, `import.meta.resolve(choose())` evaluates `choose()` once and selects the corresponding URL, even when its return type has only one possible value. Unbounded strings, escaping resolver functions, the full metadata object and `main` remain unsupported.

### Import cycles

Modules may import each other in a cycle: compiled modules have no load order (functions are items and module data is built on first use), so a cycle compiles when no module of it reads a binding of another module of the cycle while it loads, that is, from top-level code, a variable initializer (a function or arrow initializer is not run), a class's `extends` clause or static members, or the module's own functions and classes those mention. Such a read could throw a TDZ `ReferenceError` in JavaScript, depending on which module loads first, and fails at conversion.

## Module-resolution parity

The compiler checks supported TypeScript module graphs and emits standalone Rust. It does not run project build scripts, bundler configuration, or imported code during conversion.

### Select the same environment as your bundler

Pass the project's `tsconfig.json` using `--project`. For a bundler-style ESM project, set `moduleResolution` to `Bundler` and use `customConditions` to match the environment conditions your actual bundler enables, such as `browser` or `node`. Export-map key order controls precedence if several keys match. The order in which you list the active conditions does not change that precedence.

For each trusted local installed package whose TypeScript source should be included, pass `--allow-package PACKAGE`. Use the package name, not the import subpath. The compiler can translate checked direct source targets; it does not infer a Rust implementation from a declaration-only API or run the package's JavaScript. Package and private specifier resolution must agree with the type checker. The analyzer checks all visited modules for unsupported effects, even if only one export gets used.

A private `imports` map can redirect to an installed dependency. For example, with this map in `package.json`, `import { rate } from "#metrics/rates"` selects the `./rates` export of `@example/metrics`.

~~~json
{
  "type": "module",
  "imports": { "#metrics/*": "@example/metrics/*" }
}
~~~

The compiler looks up the dependency from the directory containing the map. Each external dependency reached this way needs its own `--allow-package` entry, including transitive dependencies. Both package imports and exports resolution must be enabled. Private redirects to Node builtins remain unsupported.

If the same manifest declares `"name": "@example/metrics"` and an `exports` map, the example becomes a self-reference. Direct imports such as `import { rate } from "@example/metrics/rates"` follow the same rule and need no private map. Importing `"@example/metrics"` itself selects the root export `.`.

Only the nearest `package.json` defines a self-reference. Node and the compiler select `./rates` from that map before searching installed packages. A blocked or missing export stops resolution even if another copy is installed. The project needs no allowlist entry for its own files. An installed package stays within its existing scope. If the nearest manifest has no matching name or its `exports` is absent or `null`, an installed dependency needs the usual allowlist entry. A TypeScript path alias that selects a different file from the self-reference fails conversion.

~~~sh
node bin/ts-to-rust.mjs --project tsconfig.browser.json --allow-package @example/metrics --input src/entry.ts --output generated.rs
~~~

### Wildcards and CommonJS

Both `exports` and `imports` support single-wildcard keys, such as `"./features/*"` and `"#internal/*.js"`. Exact keys win. If patterns overlap, the longest prefix wins, followed by the longest pattern. A winning `null` blocks the request without falling back. Capture substitution may span directories, but the resulting file must stay in the same package scope and exactly match the checker's source.

For checked TypeScript packages, target arrays in either map follow Node’s order. For example, `[{"browser":"./web.ts"}, "./shared.ts"]` selects `./web.ts` when the browser condition is active and `./shared.ts` otherwise. Inside an array, inactive conditions, invalid targets and `null` allow the next alternative. An empty array blocks the request. Once a valid target is selected, a missing file, an unsupported source type or a disagreement with the checker stops conversion without trying later alternatives.

Use `import name = require("…")` for static CommonJS TypeScript dependencies and `.cjs` specifiers for relative imports of `.cts` files. Those files can expose named scalar values and functions, or use `export =` with one local immutable scalar or named scalar function. A root entry using `export =` exposes that declaration under its local name in Rust.

For a bundler project with package maps, set `module` to `Preserve` and `moduleResolution` to `Bundler`. A static require uses the `require` condition, and the map must point at a checked `.cts` source, not a JavaScript implementation or declaration. Explicit require of local `.cts` sources is also tested under NodeNext. If an actual relative `.cjs` in an allowlisted package shadows the inferred `.cts` file, conversion stops.

### What the tests prove

The same TypeScript fixtures are bundled and executed with pinned esbuild, webpack, and Vite. They select separate browser and Node targets, and exercise named package subpath exports, private package imports, a TypeScript path alias, and multiple active conditions. The fixtures exercise wildcard precedence, including exact matches overriding patterns, and a dual import/require package with a transitive CommonJS dependency. The generated Rust is compiled and executed, and its result must match each JavaScript bundle. A separate fixture also runs JavaScript emitted by TypeScript directly in Node. Bundler configurations for the fixtures are explicit: in particular the Vite SSR test bundles the dependency instead of delegating its resolution to Node.

The target array and private import tests compare generated Rust with Node’s package resolver. They check selection between nested installations of one dependency and failures for blocked paths, invalid package maps and missing files. Bundler-specific plugins and aliases configured outside tsconfig, arbitrary JavaScript CommonJS, ESM named/default imports from CommonJS, unbounded dynamic imports or computed require calls, initialization side effects or value cycles, and divergent type/runtime implementations remain unsupported.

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
