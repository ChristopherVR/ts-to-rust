---
title: Module resolution
---

# Module resolution

## Imports in a program

- Named and namespace imports of supported values, relative specifiers and project-selected tsconfig `paths` aliases, plus named and star re-exports. TypeScript resolves them; the compiler checks every direct dependency, including barrels, for unsupported runtime behavior.
- Type-only declarations are erased. A module of types only compiles to an empty Rust module.
- Checked package subpaths and private imports support exact keys, wildcards, conditions and ordered target arrays. Private imports can point to the package’s own exports or allowlisted dependencies. Static CommonJS TypeScript (`.cts`) supports `import = require(...)`, named scalar exports, and `export =` of a local scalar binding. Dependencies must resolve to checked source.
- Default exports and imports, below.
- Namespace imports and namespace re-exports in dependencies (`export * as ns from './lib.js'`) support nested member reads, including `ns['count']`. A local `const alias = ns` preserves identity and live reads. Destructuring takes a snapshot. A namespace is also a runtime value: you can store it, return it, compare it, pass it to functions, read it with a runtime key, list its keys and serialize it ([Namespaces as values](#namespaces-as-values)).
- `export *` re-exports every name of the module but `default`; a name the module declares or re-exports by name wins over a star, and one binding reached through several stars is one export. Where two stars export a name from different bindings, ECMAScript leaves the name out (importing it is an error), while TypeScript rejects the module (TS2308), so it fails at conversion.
- `import type`, `export type` and inline `type` specifiers (`import { type T, value }`) are erased; a class imported as a type only still compiles its module (its instances' methods live there). A default-exported interface is a type like any other.
- A class or interface of an installed package that the program only imports as a type (`import type { Doc } from 'yjs'`) needs no option for the package. Its values come from the program's caller, and are converted as a struct (`UsedDoc`) of the members the program uses, typed as it uses them: `doc.getMap<unknown>(name)` becomes a function field `get_map` taking the name. A type nothing reads has one unused field. The same is done of interfaces declared in modules whose code the program does not run, unless the program makes such objects. A use that would show the other members fails at conversion: printing the value, spreading it, `JSON.stringify`, or giving it to an `unknown` parameter. A program that runs code of the package needs `--compile-package`.

### Default exports

Every form of default export compiles, and `import x from`, `import x, { y } from`, `import x, * as ns from`, `import { default as x } from`, `export { default } from`, `export { default as y } from` and `export { x as default }` reach it:

- `export default function name()` and `export default class Name` are the declaration, under its own name; the entry module's Rust API exposes the function as `default` too.
- `export default function ()` and `export default (...) => ...` are a function named `default`.
- `export default name` exports that binding.
- `export default <expression>` is a module constant named `default`, computed as any other module data (literally, or at compile time).
- An anonymous `export default class {}` can be imported and constructed through its default binding.

### Namespaces as values

A namespace (`import * as ns`, a namespace re-export such as `root.nested`, or what `import()` gives) is a value like any other object. You can store it in a variable (`let` too), a field, an array, a `Set` or a class instance, return it, and pass it to functions, arrow functions, methods and generic functions. It is the namespace itself, not a copy: reads see live bindings (a later change of an exported `let`), calls run the exports of the module it holds, and `===` is true only for the same module's namespace.

```ts
import * as metric from './metric.js';
import * as imperial from './imperial.js';

type Units = typeof metric;
const systems: Units[] = [metric, imperial];

function describe(units: Units, value: number): string {
  return units.format(value) + ' ' + units.label;
}
export function both(value: number): string {
  return systems.map(units => describe(units, value)).join(' / ');
}
```

The compiled program holds a namespace as its module's number. A member read selects, among the modules whose namespace the program uses as a value (anywhere but as the object of a member read, or as an `import()` target), those TypeScript lets the value be (whose namespace type is assignable to the value's type), and reads that module's export. Exports read this way must have the same compiled type in every such module.

- A namespace's type is `typeof ns` or a union of namespace types (optionally with `undefined` or `null`).
- A namespace can also share a union with numbers, strings and booleans (`typeof ns | number`, `typeof a | typeof b | string | undefined`). The union keeps the namespace as a member of its own, so `typeof` (`"object"`), `===` with a namespace or another value, truthiness and narrowing tell it apart from a number. Converting such a union to a string or a number, or comparing it with `==` to a number, converts the other members as usual and throws Node.js's `TypeError` (`Cannot convert object to primitive value`) when it holds the namespace, since a namespace has no `toString` or `valueOf`. It can also share a union with one array type (`typeof ns | number[] | string`), or with a Date, a bigint and any number of classes (`typeof ns | Box | Bag`, `typeof ns | Date | string`, `typeof ns | bigint`): `instanceof`, `Array.isArray`, `typeof` and `===` tell the members apart, and a class instance or Date compares by identity. Converting such a union to a primitive fails at conversion; narrow it first. A namespace in a union with a record, or with a Date and a class, fails at conversion, and so does a plain object where a namespace is expected or a namespace where a plain object type is expected, except a function parameter with a structural type (`m: { label: string }`) when every call passes a namespace the compiler follows directly (a namespace import, a constant alias of one, a namespace member such as `root.nested`, a selected `import(path)` namespace or another such parameter), and the function is called directly and never reassigns it.
- An entry-point function can take or return a namespace: Rust callers pass and receive the generated `Namespace` enum (see [Generated code](../generated-code.md#module-namespaces)). A parameter must be typed as a namespace (`typeof lib`, a union of namespace types) or an optional one, without a default; a result can also be an array of namespaces. An array parameter, a namespace in a record or tuple, and an exported async function taking or returning one fail at conversion.
- Where an object of some of its exports is expected (`interface Layout { adapt(model: Model): Input }`, `Pick<typeof import('./layout.js'), 'adapt'>`), a namespace of a known module gives an object of those exports: functions and `const`s that are not collections. What tells it from the namespace fails at conversion: listing its keys, `'other' in layout`, its tag, comparing it, and an export that changes.
- A namespace supports what a selected namespace supports: member reads and calls, destructuring, `typeof` (`"object"`), equality, `Object.keys`, `in` and a runtime key typed as a finite union of export names (`ns[key]`, evaluated once). An array, dictionary, `Map` or `Set` export is read in place, and a change made through another name (`const l = ns.list; l.push(x)`) reaches the export. It can also be changed in place through a namespace that may be several modules (`ns.list.push(x)`, `ns.list[0] = x`, `ns.dict[key] = x`) or destructured (`const { list } = ns`), and an export that is a record holding collections can be read and its collections changed (`ns.config.tags.push(x)`): the kind is then [shared](../language/sharing.md). A compound write to a dictionary (`ns.dict[key] ??= x`) and a write to a plain field of a record export fail at conversion.
- `JSON.stringify(ns)` writes the value exports in property order (live values; functions and classes are skipped, a namespace export is written in turn). A key list (`JSON.stringify(ns, ['a', 'b'])`) and indentation work as for other objects. They must be literals or names, since they run before the exports are read. An export that holds `undefined` is skipped, as in Node.js. A replacer function fails at conversion, since it would receive the namespace object and its functions. A namespace inside another value (an array, a record field, a union such as `typeof ns | number`) is written the same way, also with a key list or indentation (the compact text is read back as a plain object and written again, so the same rule for array index exports applies). Indentation without a key list also fails when an export name is an array index such as `'0'` and the names are not already in the order a plain object lists them (array indexes first, in numeric order).
- `Object.values(ns)` and `Object.entries(ns)` list the exports in property order, as the element type TypeScript gives them. Function exports are listed as the functions when they all have one signature: `Object.values` gives the functions, or, beside numbers, strings and booleans, a union of them and the function type (narrowed with `typeof v === 'function'`), and `Object.entries` gives `[name, function]` pairs. Functions of several signatures have no compiled element type and fail at conversion, and so do namespaces with class or collection exports.
- `Object.prototype.toString.call(ns)` is `"[object Module]"`. Converting a namespace to a string (`String(ns)`, a template, `'' + ns`) or a number (`+ns`, `Number(ns)`) throws Node.js's `TypeError: Cannot convert object to primitive value`, as the compiled program does: a namespace has a null prototype and no `toString`, `valueOf` or `Symbol.toPrimitive`. Both operands of `+` are evaluated first, as in JavaScript. An optional namespace converts to `"undefined"` (or `NaN`) when it is missing, and one that may be both `null` and `undefined` converts to `"undefined"` or `"null"` (`NaN` or `0`).

A runtime key reads one export when its type is a finite union of export names: `ns[key]` and `ns[key](...)` evaluate `key` once and read (or call) that export, of each module the value can hold. Exports of different types read as the union TypeScript gives the read; a selected `import(path)` namespace, which TypeScript types as `any`, needs exports of one type.

`Object.keys(ns)` lists the namespace's value exports (types are not exports at runtime), sorted by UTF-16 code units, as a module namespace object orders its keys, and `key in ns` tests whether `key` is one of them.

A selected `import(path)` namespace is typed `any` by TypeScript. As a value, it is the namespace of the module the path selected. You can return it as, or store it in, a type that names the candidate namespaces (`typeof lib | typeof other`). So can the import's promise (`function start(path: Path): Promise<NS> { return import(path); }`). Storing or returning it where no namespace type is named (a place typed `any` or `number`) fails at conversion.

### Dynamic import()

`import('./module.js')` compiles with a string literal or a constant string built from earlier local string constants, concatenation and template expressions, and its promise settles when Node.js 24 settles it, counted in promise jobs, so its order against the program's other promise jobs matches Node 24 (it is the host's loader that decides it: other Node versions and bundlers settle it after other counts, a bundle's `Promise.resolve().then(...)` after two jobs). Compiled modules are linked at compile time; the import's promise reproduces the loader's timing:

- A module of the program's static graph (imported by the entry module, directly or not; the entry module itself too) is already loaded: the promise settles eight jobs after the call.
- The first `import()` of another module loads it: Node's loader walks the module's static imports depth first (in source order, skipping modules the walk has seen) before it instantiates them, so the promise settles `11 + 2 × height` jobs after the call, where height is the depth of that walk (0 for a module with no imports). The walk counts every module, loaded or not. A static import here is one the JavaScript TypeScript emits: `import type`, and imports whose names are only types or are never used as values, are dropped.
- A CommonJS module (checked `.cts` source with `export =`, or a package compiled from JavaScript) is one module of that graph, with no imports of its own: its requires are not part of it. Its first `import()` settles after 11 jobs (even when the program already required it), later ones after 8. Its namespace's `default` is its `module.exports`; read only that (`const { default: zip } = await import('./zip.cjs')`), since its other names depend on how Node scans the source.
- The code of the modules it loads runs six jobs before that promise settles, each module once, after those it imports. Where one throws, the modules after it do not run, and this `import()` and every later one of it reject with the error. ([Some of that code](../language/module-data.md#module-code-that-runs-in-init) runs earlier, where nothing tells.)
- An `import()` of the same module while that load runs settles when the load ends, but no earlier than eight jobs after its own call; once the load has ended, the module is loaded.
- Loading a module also instantiates the modules it imports, whether or not an `import()` of their own runs. An `import()` of one of those settles after eight jobs when the outer load had instantiated it by the sixth job after the call, and otherwise as a first `import()` does.

A runtime path also works when the compiler knows every possible string: TypeScript types it as a finite union of string literals, or it is a template or `+` concatenation whose parts are (`` `./plugins/${name}.js` `` with `name: 'csv' | 'json'`, or `n: 1 | 2` in `` `./part${n}.js` ``; numbers and booleans in a hole convert as JavaScript converts them), directly or through a `const` that holds one. At most 256 strings are allowed. The path expression runs once, synchronously. Only the selected module loads, sharing its pending load, cache and live bindings with other imports of that module.

Each alternative must resolve to a supported ES module, or be a relative path (`./` or `../`) that names no file or directory when the program is compiled. Such a path rejects as Node.js's loader does: five promise jobs after the call, each time, with an `Error` whose `code` is `ERR_MODULE_NOT_FOUND`, whose `url` is the file URL, and whose message is `Cannot find module '<absolute path>' imported from <absolute path of the importing .ts file>` (the paths of the compile-time files, as `import.meta.filename` gives them). At least one alternative must exist. A path with `?`, `#`, `%` or a backslash, a bare package name and a `node:` name still fail at conversion when they resolve to nothing, and so does a path that names a file or directory that is not a compiled module.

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
- A local `const pending = import('./module.js')` can be awaited repeatedly. Any other use (passed to a function, raced, put in an array or a field) holds the same promise, which fulfills with the namespace, as for the import itself below; this holds for a runtime choice too. A local `const` alias and `Promise.resolve(pending)` keep the same promise. Strict equality distinguishes them from a fresh import promise. Both `pending.then(m => m.name)` and a direct `.then()` on the import can use the namespace in a callback.
- A compatible type annotation leaves the namespace tied to its original module. For example, if `other` has matching exports, `const q: Promise<typeof other> = pending` still reads the exports of `./module.js` when awaited. This also applies to typed callback parameters, namespace aliases and `Promise.all` bindings.
- `pending.then()`, `pending.then(m => m)` and `pending.finally(callback)` create new promises that retain the namespace on fulfillment. An async cleanup delays the next reaction. Throwing or returning a rejected promise from cleanup rejects the new promise and leaves the original one unchanged. A synchronous `.catch` handler can log and rethrow.
- `const [{ check, count: first }, layout] = await Promise.all([import('./check.js'), import('./layout.js')])` names exports of a module where the group is taken apart, as `const { check } = await import('./check.js')` does: a `let` export gives the value it has then. The names need to be plain, and the module a constant path.
- `const group = Promise.all([import('./a.js'), compute(), pending])` accepts a fixed list of ES module imports, stored import promises, ordinary promises and values. The inputs start in source order. A rejection can end the wait before an import finishes. You can still await a stored import afterward.
- You can spread array literals inside the group, including nested literals and tuples marked `as const`. In `Promise.all([...[pending, , import(path)] as const, 4])`, the hole yields `undefined` and the selected namespace is at index 2.
- A local `const` can hold the group promise through aliases, `Promise.resolve`, identity reactions, `.finally` and rethrowing `.catch` handlers. Repeated awaits observe the same result. Use `const [a, n, b] = await group` or read a constant position such as `values[0].name` after `const values = await group`. A result alias such as `const copy = values` also supports `copy.length`, `copy['0']` and `copy[i]` for an earlier `const i = 0`. Namespaces remain live and ordinary values stay in input order.
- A fulfillment handler can destructure the group or use literal indices. Both `group.then(([a, n]) => a.total + n)` and `group.then(async values => values[0].total + values[1])` produce ordinary promises. A rejection handler passed as the second argument can recover with a matching ordinary value.
- `await import('./module.js');` as a statement.

An `import()` call of one ES module used any other way (returned, put in an array, or passed to a function or `Promise.all`) is an ordinary promise that fulfills with the namespace when the loader settles it, with the timing above; the namespace is the runtime value of [Namespaces as values](#namespaces-as-values).

Conversion fails for unbounded paths such as `path: string` or a template with a `string` hole (Node.js would load any file or built-in module the string names), unresolved choices, recovery callbacks that replace a namespace, modules whose `then` export may be callable, overlapping dynamic targets with order-dependent timing, and dynamic imports from CommonJS. Import groups require a fixed array literal passed to `Promise.all`. Each spread must also use an array literal. Mutation, runtime indices and passing the whole result to another function are unsupported. The loader also excludes interop packages and modules that load them statically. Initialization of dynamically loaded code must follow the module-data rules.

### Top-level await

Top-level `await` in expressions and statements and top-level `for await` in the static graph can build deterministic module data, computed at compile time ([Module data](../language/module-data.md)): the compiler loads the modules as Node evaluates a graph with async modules (depth first, each module after the modules it imports, a module that waits for an async module it imports running once that one finishes) and takes the value. The program's exported functions run after loading, as they run in Node after the entry module's evaluation. The evaluator drains the realm’s promise jobs under its time limit. Native promises and combinators can compute data, including recoveries from rejection. An uncaught rejection or an await that cannot settle through promise jobs and timers fails conversion.

A statement with top-level `await` can also wait for `setTimeout` and `setInterval` (and cancel with `clearTimeout` and `clearInterval`): the evaluator runs timers on a virtual clock, each after the promise jobs run out, in the order Node.js fires them. Node orders pending timers by expiry, the time on its loop clock when a timer was set plus its delay; all timers one task sets share that time, so they fire by delay, then in the order they were set. A timer set by a later task (a timer callback, or what its promise jobs run) while a timer with a longer delay from an earlier task is pending fails conversion, since which fires first depends on how long the code between them took; so does a timer still pending when the modules finish loading (Node would fire it among the program's calls). An interval sets its next timer in the task that fired it, under the same rule. `setImmediate` callbacks (cancelled with `clearImmediate`) run in order, each after the promise jobs run out, and `queueMicrotask` queues a job among the promise jobs; a module of a graph with top-level `await` can use these in any top-level statement. So can it `process.nextTick(callback, ...args)` (the rest of `process` stays unavailable): as Node.js runs an ES module, the ticks run once the promise jobs run out, all of them and those they queue, then the promise jobs they queued, and after a timer or immediate callback, its ticks run before its promise jobs. A tick still queued when the modules finish loading fails conversion (Node would run it among the program's calls). An immediate and a timer can be pending at once where Node's loop fixes their order. An immediate set in a timer's callback, or in the promise jobs after it, runs after the timers due in that phase (those with the same expiry) and before any timer set in that phase. The immediates pending when a check phase begins run before a timer set in their callbacks. Other mixes fail conversion, since which runs first depends on when Node's loop reaches its timer phase. These include a timer and an immediate both set by the module's synchronous code, both set in an immediate's callback, or an immediate set in a timer phase while a later timer of an earlier task is pending. These rules are those of compile-time evaluation. A module whose `await` it cannot take (file and other I/O, which would read the files as they were at compile time, host output, an order of timers only the running program fixes) runs in the generated [`init()`](../language/module-data.md#module-code-that-runs-in-init) instead, when the program runs, under that section's rules. Top-level `await` in a module that only `import()` loads, or in the graph an `import()` loads first, fails at conversion: Node evaluates such a module asynchronously, which changes when the import settles.

### JSON modules

`import data from './data.json' with { type: 'json' }` loads a JSON file of the project (by a relative path or a tsconfig `paths` alias) as Node.js does: its value is the module's default export, one object shared by every importer. TypeScript decides which forms check: `resolveJsonModule` must be on (it is by default with `moduleResolution: "Bundler"`), and Node.js itself requires the `with { type: 'json' }` attribute, which `module: "NodeNext"` reports when it is missing (bundlers accept an import without it). The module has no other export, so a named import (`import { name } from './data.json'`) fails TypeScript's check, as Node.js rejects it; `import * as ns` holds the value as `ns.default`. A key named `__proto__` fails at conversion (it is an ordinary property in JSON but sets the prototype in an object literal), as do a `require` or `import()` of a JSON file. The value compiles like the same object literal would, with the same limits on its types.

### Module loading

Bare imports such as `import './setup.js'` visit and validate the dependency and count toward loader timing. Initialization effects that cannot be computed while converting (output, I/O, the clock) run in the generated [`init()`](../language/module-data.md#module-code-that-runs-in-init). Import attributes other than `type: 'json'` remain unsupported.

`import.meta.url`, `import.meta.dirname` and `import.meta.filename` describe the source file at conversion time. String-literal indexing and `typeof import.meta` also compile. `import.meta.main` is `false` in every module the entry module imports: only the module Node.js starts with is its main module, and that is never one the entry imports. In the entry module it is `true` when the entry exports no value (the program is a script, run as `node entry.js` runs it) and `false` when it exports one (the compiled module is a library that Rust code imports).

`import.meta.resolve(specifier)` accepts constant strings and finite unions of string literals, including package names, subpaths, self-references, private `#` imports, relative paths, URLs and Node builtins. You can bind location fields and the resolver together at module scope or inside a function.

```ts
const { url, dirname: folder, filename, resolve: locate } = import.meta;
const find = locate;
const asset = find('./data.json');
```

`const meta = import.meta` (at module scope or in a function, not exported) reads the same members: `meta.url`, `meta.dirname`, `meta.filename`, `meta.main` and calls of `meta.resolve`; the alias itself cannot be passed on. Use a separate `const` declaration for each alias and keep resolver aliases local. Both `typeof find` and `typeof import.meta.resolve` yield `"function"`. Destructuring accepts constant property names. Rest bindings, defaults and runtime keys remain unsupported.

At conversion time the compiler asks Node’s ESM resolver to resolve each specifier against its source file URL. This respects the nearest installation, the package’s `imports` and `exports` maps, and the `import` condition. Resolution does not load the target or grant permission to import it. A URL can name a file that does not exist. If Node throws for any candidate, conversion fails with its error code. At runtime, `import.meta.resolve(choose())` evaluates `choose()` once and selects the corresponding URL, even when its return type has only one possible value. Unbounded strings, escaping resolver functions and `import.meta` as a value (printed, passed on or returned) remain unsupported.

### Import cycles

Modules may import each other in a cycle. Compiled modules have no load order (functions are items and module data is built on first use), so the compiler checks what each module of a cycle reads while it loads: from top-level code, a variable initializer (a function or arrow initializer is not run), a class's `extends` clause or static members, and the functions and classes those mention, in its own module or another.

Node.js evaluates a graph without top-level await depth first from the entry module, each module after the modules it requests in source order, skipping modules already being evaluated. A load-time read compiles when Node has initialized the binding by then: a function declaration (hoisted, so always initialized), or a binding of a module Node evaluates earlier. For example, when the entry imports `a.js` and `a.js` and `b.js` import each other, Node evaluates `b.js` first, so `a.js` may read `b.js`'s constants and classes as it loads (`export const A = B + 1`, `class Sub extends Base`), and either module may call the other's functions at load time as long as those functions read only initialized bindings. Modules only an `import()` loads follow the same rule: everything the entry module loads statically has run by then, and any other module must come first in what every such `import()` loads. There, a module may also read what it imports through modules that do not lead back to it, even where a module of the graph has code before one of its imports.

A read of a binding Node has not initialized yet throws a TDZ `ReferenceError` as the module loads, so no export of the program could ever run; it fails at conversion, naming the binding and its module. Cycles in a graph with top-level await, through `import = require`, or where a module of the graph has code before one of its imports, keep the stricter rule: no load-time reads of the cycle's other modules at all.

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

The compiler looks up the dependency from the directory containing the map. Each external dependency reached this way needs its own `--allow-package` entry, including transitive dependencies. Both package imports and exports resolution must be enabled. A private import whose target is built JavaScript (`"#rates": "./dist/rates.mjs"`) needs a tsconfig `paths` alias that gives the source to compile (`"paths": { "#rates": ["./src/rates.ts"] }`). Private redirects to Node builtins remain unsupported.

If the same manifest declares `"name": "@example/metrics"` and an `exports` map, the example becomes a self-reference. Direct imports such as `import { rate } from "@example/metrics/rates"` follow the same rule and need no private map. Importing `"@example/metrics"` itself selects the root export `.`.

Only the nearest `package.json` defines a self-reference. Node and the compiler select `./rates` from that map before searching installed packages. A blocked or missing export stops resolution even if another copy is installed. The project needs no allowlist entry for its own files. An installed package stays within its existing scope. If the nearest manifest has no matching name or its `exports` is absent or `null`, an installed dependency needs the usual allowlist entry. A TypeScript path alias that selects a different file from the self-reference fails conversion, unless the map exports built JavaScript (`./dist/rates.mjs`): then the alias gives the source to compile (`"paths": { "@example/metrics/rates": ["./src/rates.ts"] }`).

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

The target array and private import tests compare generated Rust with Node’s package resolver. They check selection between nested installations of one dependency and failures for blocked paths, invalid package maps and missing files. Bundler-specific plugins and aliases configured outside tsconfig, arbitrary JavaScript CommonJS, ESM named/default imports from checked CommonJS TypeScript, unbounded dynamic imports or computed require calls, initialization side effects or value cycles, and divergent type/runtime implementations remain unsupported.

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
