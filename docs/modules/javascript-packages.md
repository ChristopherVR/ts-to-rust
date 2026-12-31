---
title: JavaScript packages
---

# JavaScript packages compiled from source

## Selecting a package

`--compile-package NAME` (repeatable) compiles an installed, untyped JavaScript package (CommonJS or [ES modules](#es-modules)) from its own source, together with the TypeScript program that imports it by name:

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --compile-package shapes --input entry.ts --output entry.rs
```

Nothing in the package is run or ported. The compiler loads the package entry (`exports` with the Node.js `require` conditions, or `main`; a package that only offers `import` conditions is entered through those) and every module it reaches through static `require` calls and `import` declarations. The package is found in `node_modules` from the input's directory up to the project's directory, or up to the root of the workspace the project belongs to: the nearest directory above it whose `package.json` (`workspaces`) or `pnpm-workspace.yaml` (`packages`) includes the project, where npm, Yarn, bun and pnpm hoist packages. Any TypeScript module of the program, and any TypeScript package compiled from source (`--package-source`), may import it (not only the input): declarations are kept for the names every importing module imports.

### Dependencies and the Node build

- A relative `require('./x')` loads a file of the same package (`x`, `x.js`, `x.json`, `x.cjs`, `x/index.js`, `x/index.json`). A JSON file is a module whose `module.exports` is its value (an object or array; a `__proto__` key fails closed).
- A bare `require('other')` or `require('other/sub')` loads another installed package, found from the requiring module as Node's `require` finds it (each ancestor's `node_modules`, nested ones first) and entered through its `exports` (the same conditions) or `main`. The dependency is compiled from its own source together with the package: one module graph, one inference, so a value flows across the packages as within one. Packages selected together cannot yet share a dependency, or be one another's (`--compile-package kit --compile-package kit-core`): that fails closed. A package installed outside the project through a link (as bun and pnpm install from a store, `node_modules/.bun/name@version/node_modules/name`) finds its dependencies from its real location, as Node does. The search stops at the folder holding the outermost `node_modules` of that location. A dependency that is not installed fails (`package dependency other cannot be compiled: --compile-package other: package is not installed`). A CommonJS module cannot `require()` an ES module here.
- Package `exports` support exact subpaths, wildcard patterns and ordered target arrays. Exact keys win, followed by the most specific matching pattern. An invalid target or an unmatched condition can fall through to a later array element. Once a file is selected it must exist at that exact path.
- Conditions follow manifest order. The compiler recognizes `node`, `require`, `node-addons`, `default` and, on Node versions with synchronous module loading, `module-sync`. The legacy `browser` field is ignored. Declaration lookup also enables `types` to seed inference. A package with no `types`, `typings` or `types` condition is seeded by the declaration file beside its entry (`index.d.ts` for `index.js`), as TypeScript reads it.
- A Node.js built-in module that the built-in map names compiles from an npm package (see [Node.js built-in modules](#node-js-built-in-modules)).
- Any other Node.js built-in module (`require('worker_threads')`, `node:` names included) is not compiled. At load time its exports object exists, with what the Node.js running the compiler has, so feature tests evaluate as on Node: a function member is truthy and `typeof` gives `'function'`, a missing member reads `undefined`. Calling a member or reading a non-function member at load time fails closed. A module variable that ends up holding a built-in (`Worker = require('worker_threads').Worker` inside a `try`) is fine as long as the program does not reach code using it; when it does, conversion fails with `Worker holds the Node.js built-in worker_threads.Worker, which compiled code does not provide`. So a package's synchronous API compiles while its worker-based API fails closed.

### ES modules

A `.mjs` file, or a `.js` file whose nearest `package.json` says `"type": "module"`, is an ES module. It is read as the CommonJS module it behaves as (`src/js-esm.mjs`): each `import` is a `require` at the start of the module, in the order Node.js loads the requested modules, and each export a property of `exports`. Named, default, namespace and side-effect imports and the forms `export function`, `export const`, `export let`, `export { a, b as c }`, `export default`, `export * from`, `export { x } from` and `export * as ns from` are read. Relative imports name the file with its extension, as Node.js requires, and a bare import of a package uses the `import` conditions of its `exports`. An ES module can import a CommonJS module by its default export (the `module.exports`).

The two forms differ only where an ES module's live bindings or hoisting would show, so these fail conversion: an exported binding that a function reassigns; `export default x` of a variable the module changes afterwards (and `exports.a = x` of one in a CommonJS module, as the export keeps the value it had); an assignment to an imported binding; an import cycle through an ES module; `this`, `require`, `module`, `exports`, `__filename` or `__dirname` in the module (none exists in an ES module); `import.meta`, `import()` and top-level await; a namespace import used other than to read its members (`ns.member`); a named or namespace import of a CommonJS module (Node.js decides those names by scanning its source, which the compiler does not imitate); and `require()` of an ES module. Module constants holding arrow functions are read as function declarations. The rest of the lane's subset applies to ES modules as to CommonJS ones.

### Classes

A top-level class declaration is read as the constructor function and prototype assignments it behaves as (`src/js-classes.mjs`): constructors, instance and static fields, methods, static methods, getters and setters (instance and static), `extends` with `super(...)`, and derived classes without a constructor whose parent is declared in the same module. `this` in a static method is the class. A class can extend `Error` (or `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`): `super(message, { cause })` sets the instance's `message` and `cause`.

The two forms differ where code can tell a class from a function, so these fail conversion: class expressions; private, computed, `async` and generator members; `super.member` and `new.target`; extending a built-in other than an error constructor, or anything but a class or constructor function named directly; other arguments of an error constructor's `super()`; a derived class without a constructor whose parent is in another module; calling a class without `new`; reading a parent's static member through a subclass; an instance field with the name of an accessor defined anywhere in the package; a field initializer that reads a name the constructor also declares; `for...in` in a package with classes (it would list prototype methods); using a class above its declaration; and reflecting on a class or its prototype (`Object.keys(A)`, `A.length`).

### Parameters, object patterns and exported objects

A parameter default applies when the argument is `undefined`, as in JavaScript. Object patterns in declarations and parameters (`const { a, b = 1, c: { d } } = value`, `function f({ a }, b)`) are read as the property reads and default tests they perform, in pattern order. A value the pattern takes apart must have an inferred type without `undefined` and `null` (their TypeError names the pattern). Array patterns (`const [a, , b = 1, ...rest] = list`) are read as element reads and a `slice` for a rest element; the value must have an inferred array type, since a string, Map or generator is iterated rather than indexed. Rest elements in object patterns, computed keys, rest parameters and a default after a pattern parameter are unsupported. Methods and arrows written inline in `module.exports = { ... }` are read as function declarations of their names, when the names are free in the module and the functions do not use `this` (`src/js-rewrites.mjs`).

### Node.js built-in modules

The compiled program is a Node.js host, but Node.js's built-in modules are part of Node.js, not JavaScript the compiler can read. Where an npm package implements one in JavaScript (the packages browserify uses for browser builds), a compiled package's `require` of that built-in loads the npm package instead, compiled from its own source like any dependency. The default map:

| Built-in | npm package |
|---|---|
| `events` | `events` (3.3.0) |
| `util` | `util` (0.10.4) |
| `stream` | `stream-browserify` (2.0.2, over `readable-stream` 2) |
| `string_decoder` | `string_decoder` (1.3.0) |

`buffer` is not mapped by default: Node.js's own module stays opaque at load time (below).

The package is the copy pinned with the compiler (its `devDependencies`) when the compiler runs from its repository, otherwise the one the project installs (found from the requiring module, as Node.js would find a dependency). `--builtin-package NAME=PACKAGE` changes an entry and `--builtin-package NAME=` removes one, so the module stays Node.js's own (opaque at load time, as below). A built-in the map does not name is never compiled.

A mapped package stands in for the built-in only where it behaves the same for what the program uses; where it cannot, compilation fails and names the module:

- A mapped package that requires the built-in it stands for would load itself, and fails: with `--builtin-package stream=readable-stream`, `require('stream') is the Node.js built-in stream, which compiles from the package readable-stream (see --builtin-package); readable-stream requires it itself, so no compiled module provides it`. (`stream-browserify` requires `readable-stream`, whose `require('stream')` then gives `stream-browserify`'s partially initialized exports, its `Stream` class, as a bundle does.)
- The npm `buffer` package (`--builtin-package buffer=buffer`) tests at load time whether a `Uint8Array` can be given another prototype (its `Buffer` is a `Uint8Array` subclass made that way), which load-time evaluation does not model: its initialization fails closed. Node.js's `buffer` module, the default, is opaque: load-time feature tests see its members (`Buffer.from && Buffer.alloc` in `safe-buffer`).
- `util` 0.10's `debuglog` reads `process.env.NODE_DEBUG`, state of the machine the program runs on: a package calling it at load time (`readable-stream`) is compiled with `NODE_DEBUG` unset, and the program checks that it is (see [Environment variables](#environment-variables-read-while-loading)).

Dynamic `require` fails closed. An imported value that cannot be lowered, such as a closure returned by a factory during initialization, fails before inference.

The lane runs in four steps (`src/js-lane.mjs`), described below. Nothing in it is a hand-written port: the package's own source is the input.

## Step 1: object model

A package can assign a function or arrow directly to an export, as in `exports.read = value => utils.prepare(value)` or `module.exports = { read: function(value) { return utils.prepare(value) } }`. These functions can use module bindings and imports. Their parameter types come from declarations and calls, and their results flow into callers, including promise callbacks. Internal calls can specialize the same exported function for different argument types, such as a string and a number. This form requires a function that does not use `this`. A top-level `const`, `let` or `var` bound to an arrow function or anonymous function expression that does not use `this` and is never reassigned is likewise a function of the module (`const double = n => n * 2; module.exports = { double }`), and a shorthand property of `module.exports` exports the binding it reads.

`src/js-model.mjs` reads each module's object model: `require()` bindings and `exports.x = ...` or `module.exports = { ... }`, functions, and constructor functions. A function becomes a class when its `prototype` is used or it is constructed with `new`: prototype members (`F.prototype = { ... }`, `F.prototype.m = function ...`, a method shared with `F.prototype.m = G.prototype.m`), `Object.defineProperty(F.prototype, 'x', { get, set })` accessors, static members (`F.x = ...`), inheritance through `F.prototype = Object.create(G.prototype)` or the classic surrogate-constructor helper (`function inherit(C, S) { function t() {} t.prototype = S.prototype; ... C.prototype = ... }`), and `G.call(this, ...)` as the base constructor call. `Object.freeze(x)` is `x` (compiled records are immutable). Module constants holding an object or regular expression literal keep the checker's type. A private module variable can hold a flag, number, string, `null` or `undefined` at the end of initialization. Generated code starts with that value and shares updates across calls. For example, a warn-once flag stays set on the second call. A reassigned binding exported as a CommonJS property or initialized with a mutable object is outside this form.

A module whose whole body is a function called once with its `exports` (a "non-node wrapper": `var lib = typeof exports === 'undefined' ? {} : exports; (function (exports) { ... })(lib);`, as in xpath) is read as that function's body: on Node the function runs once at load time with the module's own `exports`, so its declarations behave exactly as top-level ones. The wrapper is only removed when that is evident: the module's other statements only alias `exports`, and the body uses no `this`, `arguments` or `return` of the wrapper and declares no name the module or CommonJS already binds. Positions in diagnostics are unchanged.

## Step 2: compile-time evaluation

`src/js-eval.mjs` evaluates every module's initialization at compile time, in Node's order (the entry first, each `require` on first use), and reads the final heap: members, accessors and statics added by load-time code (`'a,b'.replace(/\w+/g, fn)` adding methods, `copy(constants, F.prototype)`, `Object.defineProperty` inside a top-level `try`), the prototype chain set up by helpers (`Object.create(Error.prototype, {...})` makes an `Error` subclass), and the final values of module bindings and exports computed at load time, which become literals: strings, numbers, booleans, arrays and plain data objects, typed arrays (`new Uint16Array([...])`, or `new Uint8Array(n)` when every element is zero), `TextEncoder`/`TextDecoder` objects (made again with the same encoding and options), and regular expressions assembled from pieces (`new RegExp(a.source + b, flags)`), which lower as regular expression literals.

The evaluator accepts a deterministic subset of JavaScript with exact semantics: functions and closures, `arguments`, `this`, `call`/`apply`, prototypes, `new`, `instanceof`, property attributes (writable, enumerable, configurable, accessors, `Object.freeze`), `for`/`for...in`/`while`/`do`/`switch`/`try`/`throw`, `Object.keys`, `entries`, `create`, `defineProperty`, `defineProperties`, `getOwnPropertyDescriptors`, `assign`, array methods, string and number methods and regular expression matching (on primitives, delegated to the host engine), `Symbol`, `JSON.stringify` and deterministic `Math`.

Typed arrays (`Uint8Array` to `Float64Array`, also through an alias such as `var u8 = Uint8Array`) and `ArrayBuffer` are the host engine's own objects, each held as one load-time host object: construction, element reads and writes with their conversions, `subarray` windows, `set`, `fill`, `slice`, `sort`, `reduce` and the other built-in methods behave exactly as on Node, with primitive or typed array arguments and callbacks whose results are checked. So tables that a package builds at load time (fflate's Huffman, reversal and CRC tables) are evaluated and become literals. A typed array that shares its buffer with another value (a `subarray` window, a view over an `ArrayBuffer`, or one whose `buffer` was read) is not an independent value, so it cannot become a literal. `new TextEncoder()`, `new TextDecoder(label, options)`, `encode` and one-shot `decode` run at load time; a streaming `decode` of an empty chunk (a feature test that leaves no state) is allowed, other streaming decodes fail closed.

`Object()`/`new Object()` (of nothing, `null`, `undefined` or an object) and the `Boolean(x)` conversion work as in JavaScript. A global that Node.js does not define at all (`document`, `window`) is missing as on Node: `typeof document` is `'undefined'` and reading it throws a `ReferenceError` that a load-time `try` can catch (xpath's DOM 3 install test). `typeof` of a global Node.js defines but the evaluator does not model gives its Node result (`typeof DataView` is `'function'`), so feature tests evaluate as on Node; using its value still fails closed, except that another host function (`queueMicrotask`) can be read and stored as an opaque value, like a member of a Node.js built-in module: calling it fails, and so does compiled code that reaches a binding holding it. Array literals may have holes (`[a, , b]`), as can arrays written past their end (`table[3] = f` on an empty array): a hole reads `undefined` and is not a key, as in JavaScript; a load-time value with holes cannot become a literal, so it fails if compiled code needs it.

A `require` cycle gives the requiring module the exports the required module has so far, as Node.js does (`utils` requiring `base64`, which requires `utils` back, sees its partial exports object, which later statements fill).

`Array(n)` and `new Array(n)` make `n` holes (a `RangeError` for an invalid length); `Symbol.for(key)` is the registered symbol and the well-known symbols (`Symbol.hasInstance`, `Symbol.toStringTag`, ...) are the host's; a `Symbol.hasInstance` method defined on a constructor decides `instanceof`; `Function.prototype` is readable (`Function(...)`, which compiles source text, fails closed).

CommonJS modules can add primitive exports through feature checks, computed keys and `try` blocks alongside direct `exports.name` assignments. The compiler reads the final enumerable data properties after initialization. It does not invoke getters to discover these values.

### The Node.js host at load time

The compiled program is a Node.js host, so load-time code sees one:

- `typeof process` is `'object'`, `process.version` is the Node.js version compiled programs are verified against (`v24.14.1`, `NODE_VERSION` in `src/js-eval.mjs`), `process.versions.node` the same without the `v`, and `process.nextTick` a host function. A member Node.js lacks reads `undefined` (`process.browser`). `process.env` is described [below](#environment-variables-read-while-loading). The other members (`argv`, `platform`, ...) are state of the machine the program runs on, not the one compiling it: initialization that reads them would have to run when the program starts, which compiled packages do not support yet, so it fails closed (`process.platform is state of the machine the program runs on: ...`).
- `global` and `globalThis` are the global object: its properties are the global bindings, and one Node.js lacks reads `undefined` (`global.setImmediate` is truthy, as on Node.js, so the `setimmediate` polyfill installs nothing). Writing to it fails closed.
- Other host functions and constructors (`Promise`, `setImmediate`, `Buffer`, `Reflect`) and the methods of built-in prototypes the evaluator does not model (`{}.toString`) are opaque values: load-time code may test them (`typeof`, truthiness, `===`), read their members (a function member is opaque too, a primitive one such as `Uint8Array.BYTES_PER_ELEMENT` is its value) and store them (`ES6Promise = Promise`). Each host function is one value, however it is reached (`require('buffer').Buffer === Buffer`). Calling one fails closed (`the host function Promise.resolve cannot run at load time`), except constructing the deterministic host objects `DataView` and `Blob` (typed arrays and `ArrayBuffer` are modelled, above), built by the host engine from primitive arguments, arrays and plain objects of those and other host objects (`new Blob([new ArrayBuffer(0)], { type: 'application/zip' }).size`), and calling the deterministic host functions `Buffer.alloc`, `Buffer.from`, `Buffer.isBuffer` and `ArrayBuffer.isView` (`String.fromCharCode.apply(null, Buffer.alloc(1))` in jszip's feature test). Their primitive members read as on the host; other members fail closed. A typed array or `ArrayBuffer` they return has the modelled members (a `Buffer` only its primitive ones), and a typed array that compiled code holds as a literal can no longer change at load time.

#### Environment variables read while loading

Node.js reads `process.env` when the program starts; the compiler evaluates initialization while compiling. Load-time code reads every environment variable as unset (`process.env.READABLE_STREAM` is `undefined`, `'NODE_DEBUG' in process.env` is `false`), and the compiler records each variable it read and where. The compiled program checks them before its exported functions run (once, `__tsr_check_environment`): if one is set, it fails with `<file>:<line>:<column>: the package read the environment variable NAME while loading and was compiled with it unset; it is set, which compiled packages do not support yet`. So a program runs as Node.js runs it without those variables, or fails. A variable set to the empty string counts as set.

This is a snapshot, not run-time initialization: a program run with `NODE_DEBUG=stream` fails rather than logging. Enumerating `process.env` or writing to it at load time fails closed. The check runs in the program's exported functions; reading an exported constant whose value came from a package does not run it.

Everything else fails closed at its JavaScript position: I/O (`console`), non-determinism (`Math.random`, `Date`), other globals Node.js defines, `Error.captureStackTrace` and `stack` (machine-specific), changes to built-in objects, conversions of objects to primitives, the class forms listed under [Classes](#classes), generators and async functions, and loops beyond a fixed step budget. A module whose initialization throws cannot load, so it fails too.

The host is the Node.js running the compiler, so feature detection evaluates as on a modern Node (for example, the RegExp `u` flag is supported).

A function written onto a prototype by load-time code keeps its source text, so it must not capture a local of that code. A `[Symbol.iterator]` member is left out (compiled code cannot iterate class instances, so a program that tries fails to type-check); other symbol-keyed members and non-constant values stored at load time fail when their declaration is lowered.

Exports assembled at load time (`assign(pako, deflate, inflate, constants)` then `module.exports = pako`) are read from the evaluated heap: each own enumerable property of the module's final exports object that no static pattern names is an export, a top-level function declaration by its name and any other value as a constant computed at load time (which must be a literal when the program imports it).

A module whose final `module.exports` is one function declaration of the package (`module.exports = JSZip`, TypeScript's `export =`) is that function: an ES module sees it as the module's default export, and its own properties are its statics. A declaration file's `export = Counter` seeds the default export (the constructor, the methods and the static methods). Use `import Counter from 'counter'` or `import { default as Counter } from 'counter'`. Use `import type Counter from 'counter'` for the type alone.

When a module installs functions from a table on `exports` during initialization, the compiler uses the selected function bodies. These must be function expressions or arrows from the same module that do not use `this`. The functions retain their module bindings and can be specialized for different argument types.

A local declared without an initializer can carry a value through a loop without adding `undefined` to the inferred type. This applies when a direct assignment in the function body precedes all reads and no closure captures the variable. A conditional assignment alone leaves the initial `undefined` observable.

A module can also export a function expression or arrow directly with `module.exports = function (data) { ... }` or `module.exports = data => ...`. For functions that do not use `this`, a local `require()` binding calls the exported function under its local name. The function keeps access to its defining module’s bindings. A directly required constructor declaration used with `new` can also have only instance fields and no prototype methods. For example, two modules can each allocate a `Stream` and store different types in `stream.state`. The compiler infers each import separately when the private module exports only a zero-argument constructor that assigns scalar literals and initializes at least one field to `null`. Every consumer must bind `require()` directly and use the binding only for zero-argument `new` expressions. Passing the constructor as a value or testing `instanceof` keeps a shared class identity. The right side of `instanceof` can also be a direct `require('./stream')` of the constructor.

A module alias of `Object.prototype.toString` supports `.call(value)` for [object tags](../language/control-flow.md#symbols).

A variable or field can hold unrelated classes, including a nullable state field. The compiler emits a [class union](../language/classes.md) and checks each access against its possible members.

A computed construction such as `new codecs[this.action](options)` can select classes from a required module. The compiler checks the final export names, including aliases, and follows literal keys through parameters and fields on internal classes. The key and arguments run once, in source order. An unproven name or a namespace that may change at runtime fails at conversion.

An instance can shadow a prototype method with a callback, as in `codec.onData = function (data) { worker.push(data) }`. Direct calls look up the current callback before evaluating arguments. Other instances retain their prototype behavior. This form requires an internal class outside an inheritance hierarchy, matching parameter counts and a callback that does not need a dynamic `this`.

A constructor function whose first statement is the guard for calls without `new` (`if (!(this instanceof F)) return new F(a, b);`, passing its own parameters) is a class: a construction of `F` or of a subclass never takes the guard, which is left out.

A constructor function that returns a value other than through that guard, or calls the constructor of a class other than its base (readable-stream's `Duplex` runs both `Readable` and `Writable`), fails where the program reaches the class.

Constant data properties given to a function at load time become module constants (`walkDOM.ENTER` reads `walkDOM_ENTER`; a symbol made by `walkDOM.STOP = Symbol('...')` is created once, as at load time); writing one from function code fails.

Runtime package functions can use [Node Buffer operations](../language/host-apis.md#node-js-buffer). The compiler recognizes the built-in global and its module-level aliases, including tests for `Buffer.alloc` and `Buffer.from !== Uint8Array.from`. A local parameter named `Buffer` keeps its own meaning.

A package field can hold a compiled class instance or a promise. For example, a method can check `this.value instanceof Item`, handle the item immediately and otherwise return the stored promise. The test reads the field once and leaves the promise's reaction queue unchanged.

For a test like `if (isStream(data))`, the compiler can rule out a stream when the helper starts with `return x && typeof x.on === "function"` and the incoming values lack that method. This covers primitive parameters, nullish values and Uint8Array inputs. An earlier condition in `if (start() && isStream(data))` still runs.

A package can store a type check in a local flag such as `var binary = kind(input) !== 'text'`. If the helper starts with `if (typeof x === 'string') return 'text'` and every other return uses a different literal label, the flag separates string reads from byte reads. The helper still runs at the original call site. The helper’s label can also be saved before comparison. Reassigning a flag or changing the input before the test prevents narrowing. An assignment in a mutually exclusive branch does not invalidate the label.

An immutable boolean exported by a required module can select a branch during inference. For example, a feature check for `Uint8Array` can choose a typed output array while keeping the ordinary array fallback for environments where the check is false. A class extending another module’s constructor imports that constructor under a fresh name to avoid collisions with local bindings.

A typed array assignment such as `saved = dst[key()] = src[i]` evaluates the receiver, key and right operand in order. If the receiver is missing, the write throws after evaluating the right operand. The expression gives back the original value, so reading outside `src` can store zero in an integer array while leaving `saved` undefined.

`String.fromCharCode.apply(null, list)` accepts ordinary and shared arrays, numeric typed arrays and Buffers. Null and undefined supply no arguments. A primitive string throws a TypeError.

Direct `String.fromCharCode` and `String.fromCodePoint` calls convert primitive arguments to numbers. An out-of-range typed array read produces a zero code unit in the former and a `RangeError` in the latter.

Numeric compound assignments to a local or a field of a stable receiver read the old value before evaluating the right operand. A missing numeric value converts to `NaN`. Bitwise operations then apply JavaScript integer conversion.

For typed array updates such as `counts[next()]++` and `counts[i] += f()`, the receiver and index run once. The update uses the original element even if `f()` changes it. The compound expression returns the numeric result before storage converts it to the element type. An out-of-bounds update reads `undefined` and stores nothing. These rules also apply with `noUncheckedIndexedAccess`.

For a local that can hold a string or an instance of a class without a `length` member, reading `length` gives the string length or `undefined`, respectively. A chain such as `data instanceof Packed || data instanceof Worker` can narrow the second test to primitive inputs, which fail the class test.

A missing optional numeric index reads as `undefined` on ordinary arrays, typed arrays and strings. A lookup such as `bytes[order[index]]` can therefore miss at either step. The index expression runs once per lookup. A write through a missing key creates an ordinary property named `"undefined"`. Subsequent reads and updates see that property without changing the length or overwriting element zero.

For indexed writes and `++` or `--`, the compiler tracks this property on a local numeric array or typed array when the binding keeps a fresh allocation and only its length and elements are used. A private numeric array can have holes and grow past its end. Negative and fractional keys are named properties, and only integer indexes from 0 through 4294967294 extend its length. Typed arrays keep their fixed length. Numeric element writes use the array’s conversion rules, while a named property keeps the original number.

A typed array allocated once in a constructor can also keep this property per instance. The compiler checks that the field stays bound to that array and that helpers borrowing it only use numeric indexes or read its length. Escaping aliases, compound assignment through missing keys and enumerating the added properties remain unsupported.

A reader that accepts strings and byte sequences can search for a string with one-argument `indexOf`, `lastIndexOf` and `includes`. A string reports UTF-16 positions, a Buffer searches UTF-8 bytes, and an ordinary array compares elements without coercion. A string never matches a numeric Uint8Array element.

A metadata field can hold a plain record, a primitive, `null` or `undefined`. Reading a record field such as `entry.name` returns `undefined` when the primitive lacks that property. Reading it from a nullish receiver throws a TypeError. The receiver runs once. Ordinary records without conversion hooks contribute `"[object Object]"` to addition and comparisons and convert to `NaN` for numeric operators. A custom `valueOf` or `toString` prevents this conversion.

A numeric typed array constructor can copy an ordinary or shared array, another numeric typed array or a Buffer. String inputs specify a length. In contrast, `bytes.set(source, offset)` reads each UTF-16 code unit of a string as a separate numeric input. For a local destination and a mixed string or nullish source, a numeric offset runs once after the source expression and before any element is copied. A destination field needs a literal or local offset for these inputs. In a standalone call, a nullish destination local throws before either argument runs. A negative integer offset raises a RangeError before a nullish source raises a TypeError.

A `Buffer.from` input can be a string, a Buffer, a typed array or an ordinary or shared array of primitive elements. Both arguments run before the conversion. Strings use the encoding, arrays convert their elements to bytes, and a null or undefined input throws a TypeError.

A numeric index or `length` read can select among an ordinary or shared array, multiple numeric typed array kinds, a Buffer and a string. Fields and return values keep the exact typed array kind for `instanceof`, `Object.prototype.toString` and `byteLength`. For example, an `Int8Array` and a `Float32Array` with the same length have different byte counts. Passing an out-of-bounds read directly to `String` produces `"undefined"`. The shared array keeps its identity when another reference changes its contents. The index runs once, even if the receiver is null or undefined. Missing elements read as `undefined` and numeric operators such as `^` convert numeric strings as in JavaScript.

If a reader accepts both a typed array and an ordinary array, the ordinary array can itself contain numeric typed arrays, Buffers, primitive values, `null` or `undefined`. For example, reading index zero of `[new Uint16Array([258])]` returns the view. Reading the same index of `new Uint16Array([258])` returns the number 258.

An indexed assignment such as `reader.data[i] = 258` evaluates the receiver, key and value in order. It returns 258 even when a Uint8Array or Buffer stores 2. A nullish receiver throws after evaluating the value. Assigning to a string throws in strict mode and leaves the string unchanged in sloppy mode.

A lookup such as `table[reader.data[i]]` accepts a mix of numbers, strings and missing keys. A string must spell an array index exactly. For example, `"1"` selects the second element while `"01"` and `" "` select neither element.

A field holding several input types can call `slice` on strings, ordinary arrays, numeric typed arrays and Buffers. Dispatch preserves the receiver’s slice semantics, including Buffer views. Numeric strings and other primitive bounds follow JavaScript conversion rules. An explicit `undefined` end extends to the full length. For `toString(encoding, start, end)`, a Buffer decodes the requested byte range, a string returns itself and ordinary and numeric typed arrays join their elements with commas. A string search with `indexOf`, `lastIndexOf` or `includes` never matches a numeric typed array element. Buffers search for the encoded bytes. Arguments run in order even when the receiver ignores them. A mixed field can also call `charCodeAt` and `substring` on strings. A nullish receiver throws before the arguments run, while a receiver missing the method throws after the arguments run.

A reader can distinguish ordinary arrays from typed views with `Array.isArray` or `instanceof`. A boolean test of `src.subarray` on a local also distinguishes a byte view from a string or ordinary array. Reading the property on `null` or `undefined` throws a `TypeError` only if evaluation reaches that operand. This includes paired tests such as `if (src.subarray && dst.subarray)` before a copy. Returning an indexed typed array read directly preserves `undefined` outside the array. On a field holding Buffers or numeric typed arrays, `subarray(start, end)` keeps the selected view’s kind. Bounds count elements, so a two-element window of an `Int16Array` occupies four bytes. The bounds can be omitted. If the same field can hold ordinary arrays, strings, `null` or `undefined`, a missing receiver throws before the bounds run. An ordinary array or string throws after evaluating the bounds. Storing a window as owned bytes requires that copying it cannot change observable behavior.

## Step 3: type inference

`src/infer.mjs` infers a type for every binding, parameter, property and function result: a whole-program fixpoint over sets of facts (`number`, `string`, `boolean`, `null`, `undefined`, regular expressions, instances of the package's classes, arrays of a unified element slot, records of field slots, and function values).

A slot holding both `null` and `undefined` is typed `T | null | undefined` (JavaScript tells them apart, so neither is folded into the other; the Rust lane keeps them apart too).

### Records and dictionaries

A module can build a local lookup table during initialization and read it by two runtime keys. For example, each row below contains functions that take a number and return a number.

```js
var operations = {};
operations["adjust"] = { up: n => n + 1, down: n => n - 1 };
operations["scale"] = { up: n => n * 2, down: n => n / 2 };
exports.convert = function(row, key, n) {
  return operations[row][key](n);
};
```

The compiler reads the final table after initialization. Runtime mutation, including assignment through a row alias, is unsupported. A guarded lookup can handle missing entries explicitly. In a direct call, a missing row throws before evaluating the call arguments. A missing handler throws after evaluating them.

When every use of such a table is a call `table[a][b](x)` in a function (or its rows being filled in at the top of the module), with names or literals as keys and arguments, the compiler turns the table into a choice between its functions (`src/js-tables.mjs`). Each function then keeps its own parameter and result types, so `convert[typeOf(input)][kind](input)` can hold a function that takes a string next to one that takes bytes. A missing row or function throws JavaScript's `TypeError`.

For arrays allocated with `new Array(length)`, inference uses the values written by `fill` or indexed assignments. Compiled code still needs a supported initialization pattern such as a full fill or an immediately following loop that writes each element in order.

A read-only CommonJS export table such as `var handlers = require("./handlers")` can be indexed by a runtime string. The compiler uses the final own enumerable data properties in JavaScript key order, including integer keys. Entries must share a representable value type. For example, a loop can check `Object.prototype.hasOwnProperty.call(handlers, key)`, compare `handlers[key].magic` and return the matching record. Functions stored on these records keep imports from their defining module. Handlers that capture local variables or use `this`, getters and mutable export tables are outside this lowering.

Plain object literals are records: records flowing into one slot merge, and a field some of them lack is optional (`{ name: string; prefix?: string }`); a record read or written with computed string keys is a dictionary, `Record<string, T | undefined>` (a missing key reads `undefined`). Dictionary access and own-property checks convert number, boolean, `null` and `undefined` keys to strings. For example, `dict[-0]` and `dict['0']` name the same entry. A regular expression's `test` or `exec` also converts its argument to a string. `Object.create(null)` is a fresh record without a prototype (so no key reads an inherited member); it is kinded by where it is created, so two such dictionaries passed to one helper keep their own value types, and it lowers to an empty dictionary. A record whose fields hold records of its own kind (fflate's Huffman tree nodes, `{ s, f, l, r }`) is a named interface (`Record1`) declared by the module that creates the first of them; the Rust lane holds such records as shared objects. The comparator of `sort` takes two elements. `for (var k in a) o[k] = a[k];` over records (fflate's `mrg`, an object spread) copies the fields of `a` into `o` and lowers as `o = { ...o, ...a };`; a top-level function that copies a parameter this way gets one copy per record passed to it, so merging two records does not merge their types.

An internal event dictionary can be reset with `this.listeners = []` when the compiler can trace the keys to known data properties. It preserves the result of `Array.isArray(this.listeners)`. Access to `length`, inherited names or an escaping alias prevents this representation.

A loop such as `var i; for (i = 0; i < rows.length; i++)` keeps the element type of `rows[i]` when the compiler proves the index is in bounds, even though the counter was declared before the loop.

Numeric compound assignments on fields can read a mix of numbers, strings and missing values. In a statement such as `cursor.reader.index -= delta()`, the compiler reads `cursor.reader` and its index before calling `delta`. If `delta` replaces the reader, the write still reaches the original object. Mixed `+=` selects concatenation or addition from the operand values.

### Array-like classes

A class whose instances are indexed with numbers (`this[this.length++] = node`, `list[i]`) is an array-like: its index storage is one slot for the hierarchy, a numeric index signature `[index: number]: T | undefined` (an index never written reads `undefined`), and `Array.prototype.m.call(list, ...)` types like `list.m(...)` over it; an element write whose index may be `undefined` asserts it. In the Rust lane the index storage is a dictionary on the object keyed by the index as JavaScript converts it to a property name (`list[0.5]` and `list[-0]` behave as in JavaScript). A plain object computed at load time is a record of its own properties.

### Function values and specialization

A function can return a value on one path and the result of a method with no return value on another. For example, `return this.push(chunk)` still runs `push` and returns `undefined` if the method falls through.

A function value has the function type of its parameter and result slots; functions flowing into one slot share them, and calls through parameters, locals, record fields, `f.call(thisArg, ...)` and expressions such as `(f || g)(x)` reach them (a non-arrow function using `this` is not a value).

A call such as `options.decode(bytes)` can select a function, `undefined` or `null`.
For fixed signatures with the declared argument count, the compiler saves the callee,
evaluates the arguments in order and then throws a `TypeError` if the callee is missing.
An exception from an argument reaches the caller first. This also works for local
function pointers and calls with no arguments.

Top-level functions are analyzed once per tuple of argument kinds, like a generic instantiated per use: a parameter given arguments of different kinds across the package (a primitive type, an instance of one class hierarchy, an array of a kind, one record or one function value; `null` and `undefined` never split) gets one copy of the function per kind, with its own slots for the parameters, locals, closures and literals inside, so `f(1)` and `f('a')` type `f` twice, a helper given a callback type-checks it per callback, and recursion stays in its copy. The shared copy stands for the function where it is used as a value (calls through function values reach it) or imported by the program, where only the declaration file types it.

### Where facts come from

The compiler considers every declared overload of functions, constructors and methods. Shorter signatures supply `undefined` for omitted parameters. For an overloaded method that branches on `arguments.length`, the compiler can infer a different result type for each argument count. For example, `shelf.item(name)` can return an array while `shelf.item(name, value)` returns the shelf for chaining. Calls in the package follow the inferred receiver. Direct calls in TypeScript use the declaration that the checker resolves, so another class can use the same method name independently.

This specialization handles ordinary function expressions with plain parameters on classes outside inheritance chains, including static methods and prototype methods supplied by another module. It needs a known argument count. When several signatures at one count are used, their results must still fit one type. When a method returns an interface implemented by a private class, the compiler follows the actual return values to identify that class, also for the elements of a returned array. When the declaration names the interface in a namespace (`Zip.Entry` of `export = Zip`), the program can use that name for the class. A predicate comparing `Object.prototype.toString.call(x)` with a literal tag can rule out a branch for a known primitive parameter. An object may customize its tag.

For a parameter such as `string | number[] | Uint8Array`, the compiler can use the consuming TypeScript program to select a single input type. Calls must agree on one unambiguous alternative for the same declaration. For example, a Node buffer and a byte array can both match `Uint8Array`. A spread at that position, an argument of type `any`, or conflicting calls leave the declaration broad. Package-internal calls still contribute evidence, and the compiler checks the consumer again against the generated module.

A generic method that branches directly on a string parameter can return a different type for each format. For example, `entry.read("text")` and `entry.read("bytes")` can return promises of strings and byte arrays. The compiler infers separate method bodies for literal first arguments and argument counts. It follows strict equality and inequality tests in `if` statements and conditional expressions. This also works when a factory returns the object through an interface. Calls with a runtime format still use the original method. Passing the format through other objects or stream callbacks can still combine the result types.

A call whose declared result is chosen by a type parameter (`read<K extends keyof Results>(kind: K): Promise<Results[K]>`) has the result the declaration gives for its arguments. The promise is the one the method returned, so jobs run in the same order as in Node.js. An array it fulfills with stays shared with the package.

A parameter declared with a type parameter (`put<T extends keyof Inputs>(name: string, data: Inputs[T])`) takes the kinds the program's calls pass, not every kind `Inputs` lists. An option declared `type?: T` holds the strings the program passes for it, whichever signature declares the options. A method that neither the program nor package code that can run names contributes nothing, so a loader the program never calls does not add its declared inputs to the functions it shares.

When a public factory returns an interface implemented by a private class, inference follows the instances the factory actually returns. For methods called through that interface, it uses the signatures selected by the consumer. This works through nullable results and chains of factories, including methods that return the same interface. A constrained parameter like `T extends "text" | "bytes"` supplies a string input, and an omitted optional callback supplies `undefined`. Supplying an arbitrary callback still requires a supported function signature.

If the project has `@types/node`, the compiler keeps its declarations available after replacing a package's public types with the compiled implementation. This preserves Node modules and globals such as `Buffer` even when the replaced declaration file was the only reference to the Node types.

Facts come from literals, operators, `new`, the checker's own non-`any` types (including JSDoc) and the package's declaration file, matched to the JavaScript by export name (a declared class, or an interface with a same-named constructor variable). A declared object type of data properties (`interface DeflateOptions { level?: ...; mem?: number }`) is a record with those fields, an optional field possibly missing; a field declared with several numeric typed array kinds gets those kinds from the declaration. A field such as `mtime?: Date | string | number` also gets its types from the declaration. Other mixed fields can get their facts from the code that writes them. A declared type of only a string index signature (`interface Counts { [name: string]: number }`, `Record<string, T>`) is a dictionary whose values the declaration seeds when they are of one kind; a recursive one (`interface Zippable { [path: string]: ... | Zippable }`) refers to itself. They flow through assignments, initializers, call arguments, returns, property writes and reads, and method calls resolved through the receiver's classes (overrides share one signature).

A property not assigned by every run of the constructor chain, and an element read not proved to be in bounds by its `for (i = 0; i < a.length; i++)` loop (with no change to `i` or `a` in the body), include `undefined`, as in JavaScript.

### Promises and async functions

Compiled JavaScript can use `async` functions and methods, `await`, inline promise executors, and `then`, `catch` and `finally` callbacks. The compiler tracks a promise's fulfillment type separately from its rejection reason. Resolving with another promise adopts its outcome. A single executor can call `resolve()` on one path and `resolve(value)` on another. The empty call fulfills with `undefined`, even if a local variable shadows that name. Array inputs to `Promise.all`, `Promise.race` and `Promise.any` work when the compiler can infer a common element type. The generated code uses the [async runtime](../language/async.md), including its rules for captures, rejection reasons and job order.

A required module may choose the built-in constructor during initialization and export it as a property. For example, `new external.Promise(resolve => resolve(42))` can compile when the evaluator proves that the property holds the original constructor. The same check handles numeric typed arrays such as `new utils.Buf16(n)` when the export holds `Uint16Array`. A reachable configuration switch, reassignment, escaping namespace alias or shadowed global prevents substitution. Calling promise APIs during package initialization remains unsupported.

### Fields used through base classes

A field declared only by subclasses (prototype data or a constructor assignment), or written from outside its class (an expando such as `map._owner = el`), and used through a base-typed handle is declared on the lowest base class that needs it, as `T | undefined` with an `undefined` default: reading a property an object lacks gives `undefined`. So is a property a subclass defines as an accessor (`Object.defineProperty(Sub.prototype, 'data', { get, set })`) and that is used through a base handle or also held as data by other classes: the base declares it as an accessor pair over its own storage, which the subclass's accessors override (the getter may return a narrower type; the setter takes what the property stores). A subclass that defines only a getter (xmldom's `LiveNodeList` `length`) hides the inherited setter, as in JavaScript: an assignment through the subclass throws a `TypeError` in strict code and does nothing in sloppy code. A property used through a handle that may be instances of several classes is declared by their lowest common class. A read through a handle whose every possible class assigns the field in its constructor chain is proved defined (`!`). Prototype data of a moved field is assigned by the subclass constructor right after its base constructor, which must not read it.

### Shared collections

A method can make a shallow copy by constructing a second instance of its own class and looping over `this` with `for (var key in this) if (typeof this[key] !== "function") other[key] = this[key]`. For a class without inheritance or accessors, the compiler copies fields initialized by the constructor and keeps the new instance’s methods. Mutating a shared array through either instance changes what both read. The loop key must be local to the loop.

`Buffer.concat(list, totalLength)` reads the chunks after evaluating the length argument, even if that argument appends to the list. For lists that mix byte chunks with strings, numbers, booleans, ordinary arrays or nullish values, the compiler checks the actual elements at runtime. When the length is omitted or undefined, a nullish element fails during the length calculation before the per-chunk type checks.

Arrays and dictionaries are values in compiled code unless JavaScript's sharing of them can be observed. A collection kind (all arrays whose elements share one slot, or one dictionary kind) is shared when one of its values is changed in place somewhere (`push`, `pop`, an element or key write, `delete`, ...) and one of its values can be held by two live references: a value read through a reference (a property or element read, a parameter, `this`, an assignment's value, or a local used again later) that is stored, returned or bound again (`return this.items`, `b = map[ns] = Object.create(null)`); a local captured by two closures, or by a closure that is not passed straight to a call (the serializer's `buf`, pushed to by its `enter` and `exit` callbacks); or module state read by a function. A local built and then returned, or passed to a function that changes it, is not shared. A shared kind lowers to a handle: a generated class `SharedArrayN`/`SharedDictN` with one field `items` holding the collection, declared by the module that creates its values. Literals, `Object.create(null)` and fresh copies (`slice`, `concat`, `filter`, `map`, `splice`) of the kind are wrapped (`new SharedArray1([])`), every use of the collection itself (`buf.push`, `list.length`, `map[k]`, `for...of`/`for...in`, spreads, `Array.prototype.m.call(list)` and arguments of built-in functions such as `hasOwnProperty.call`) goes through `items`, and the handle is what is stored, passed, returned and compared, so every reference sees every change, as in JavaScript. In Rust, reads of a collection field (`length`, element and key reads, `has`, `Object.keys`/`values`, `join`, `slice`) run under the object's lock on the stored collection instead of copying it out; their other operands are evaluated before the lock is taken, so no code of the program runs while it is held. The analysis is flow-insensitive and per kind: it may make a kind shared whose sharing a finer analysis would prove invisible, which keeps exact semantics at the cost of a handle. `a = d[k] = v;` with a dictionary `d` and a name or literal key becomes `d[k] = v; a = d[k];` (reading the entry back gives the value just written).

The program reads such a collection as its own: `Object.keys(zip.files)`, `zip.files[name]`, `for (const size of store.sizes)`, `[...store.order]`, `store.list().length` and `delete zip.files[name]` read or change the collection the package holds, and a `const` made from it is the same collection. Where the declarations promise a value the compiled package may leave `undefined` (the values of a dictionary), the program's expression is asserted to be present. Keeping a shared collection as another type (`const names: string[] = store.list()`, an `unknown` parameter) fails at conversion; copy it (`[...store.list()]`).

A class's `toString()` or `valueOf()` is kept when the program names it or the package converts an instance (`worker + ''`, `String(worker)`, `workers.join()`). A program that converts an instance of a class whose method was left out fails at conversion.

### Listener tables

`this._listeners = { data: [], end: [], error: [] }` with `this._listeners[name].push(listener)` and `this._listeners[name][i].call(this, chunk)` keeps a list per key, so the functions of each event have their own parameter types. The methods taking the event's name (`on`, `emit`) are compiled once per event. `this._listeners = []` empties the table, and a name without a list reads `undefined`.

### Callback records

A stored function expression can use the receiver supplied by `listener.call(worker, chunk)`. The receiver is separate from the callback’s arguments, so `arguments.length` counts only the supplied callback arguments. When a listener is missing from an array, reading `.call` throws before evaluating the receiver and arguments. This requires a known group of callbacks and an explicit receiver without argument spreads.

A parameter that only ever holds a record of functions (`walkDOM(node, ctx, { enter, exit })`) and is used only to call or test its fields (`callbacks.enter(n)`, `if (callbacks.exit)`) is passed field by field (`callbacks_enter`, `callbacks_exit`): each call passes the literal's function expressions in field order and `undefined` for a field it lacks, so each specialized copy sees function values or `undefined` alone. An exported function keeps the record in its unspecialized copy.

### Array-like helpers

`Array.prototype.filter.call(list, predicate)` and `Array.prototype.indexOf.call(list, item)` on instances of one array-like class (`NodeList`) call a generated helper that runs the built-in's algorithm over the class: its `length` read once, the indexes it has (`index in list`), `===`; the predicate (a parameter) is typed with one parameter, so the index and list JavaScript also passes are unobservable.

### Other values

Byte views allocated by `new Uint8Array(elements)` can transfer their whole `.buffer` directly or from a `const` local at its last use. `.length` of a value that is a string, bytes or an instance of a class without that property is `undefined` for the instance. `view.buffer` is the buffer the view reads, shared with it. On mixed inputs, `.byteLength` reads the byte count of views and Buffers, gives `undefined` for ordinary arrays and strings, and throws a `TypeError` on nullish values.

`Array.prototype.concat.apply([], rows)` flattens ordinary array rows by one level into a fresh array. Primitive values, numeric typed arrays and Buffers each contribute one entry. For example, `[[1, 2], view]` produces three entries and keeps the same view. Changing the original row’s length does not change the result. Custom `Symbol.isConcatSpreadable` properties remain unsupported.

A `Blob` constructor in package code can mix strings, whole `ArrayBuffer` values, byte views and ordinary arrays in a parts literal. The compiler preserves the order of parts and options, then converts array parts to comma-separated text and copies the bytes of each view. The inferred results of `text()`, `arrayBuffer()` and `bytes()` can flow through `await` and promise handlers.

Regular expression values are `RegExp`; `Symbol()` values are `symbol`.

For primitive unions such as `string | number`, `+` evaluates both operands in order and concatenates if either one is a string. Otherwise it adds their numeric values. The same rule applies to `+=` on a local or a field of `this`. Relational operators compare two strings lexicographically and convert other primitive pairs to numbers. These operations distinguish `null` from `undefined` when both can occur.

The falsy value `a && b` keeps of a string `a` is `''`, as `false` is of a boolean: `ms = m && m.length` is `number | '' | undefined`, so `ms || 0` is a number. Primitive values can share a union with a `Date` or with numeric typed arrays, as in `Date | string | number` or `Uint8Array | Int16Array | ''`.

`listener.call(self, chunk)` of functions that do not use `this` calls them with the remaining arguments. `Base.prototype.flush.call(this)` in a method that overrides `flush` is `super.flush()`. A call written in a module's object literal (`{ canApply: (function() { try { ... } catch (e) { return false; } })() }`) has the string, number, boolean, `null` or `undefined` it gave while the package loaded.

### Narrowing

When a local caches a tag check such as `["[object File]", "[object Blob]"].indexOf(Object.prototype.toString.call(input)) !== -1`, inference can rule out a branch if every possible primitive or byte input gives the same answer. The initializer still runs. Reassigning the flag prevents this optimization.

For a constructor called only inside the package, the arguments at its call sites determine which values reach a parameter annotated with multiple primitive or library types. An optional record such as `DocumentOptions | undefined` still contributes the record’s field types. This matters when a factory converts several input formats to a promise before constructing a worker. Inferred fields such as `this.input = input` follow those assignments. Explicit field annotations still provide type evidence.

In the true branch of `item instanceof A || item instanceof B`, the compiler combines values that passed the first check with those that failed it and passed the second. A helper called there receives the matching classes. An unrelated string input can still reach the false branch.

Inference is flow-sensitive where TypeScript's narrowing is: a read of a local, parameter or one-level property path (`x`, `this.x`, `o.x`) sees only the facts its guards allow (`typeof`, `==`/`===` against `null` and `undefined`, truthiness, `instanceof`, `!`, `&&`, `||`, conditionals, loop conditions and an earlier `if (guard) return;`, `throw`, `break` or `continue` in the same block), as long as nothing in the guarded region can assign it before the read (an assignment earlier in the region, or one in a loop inside the region that also contains the read; `while (x) { use(x); x = x.next; }` narrows `use(x)`) and no closure changes the local. `a && b` is `b` or a falsy `a`; `a || b` is a truthy `a` (a truthy `x && y` is a truthy `y`) or `b`, and only `a` when `a` is always truthy (an object or function). A `var` read outside its block before an initialized declaration has run includes `undefined`.

The compiler tracks which strings a value can hold, from literals, the program's calls and the strings a declaration lists (`type: 'text' | 'bytes'`). A comparison or a `switch` clause that none of them match is dead, so a format nobody asks for does not have to compile. A string a function compares its parameter with also counts as part of the parameter's kind, so `transform('string', x)` and `transform('uint8array', x)` have separate copies and separate result types. A function that returns one of its parameters has a copy per kind of bytes it is given. A local that starts as another string and is replaced by a `switch` on that string (`var inner = type; switch (type) { case 'blob': inner = 'bytes'; break; }`) holds the strings the `switch` leaves.

A function that returns a tag for each kind of argument (`typeOf(x)` giving `'string'` or `'uint8array'`) narrows its argument where the tag, or a local holding it, is compared with a string, also through a flag (`var isText = typeOf(x) === 'string'; if (isText) ...`).

A JSDoc result that lists several types (`@return {String|Uint8Array|Buffer}`) gives way to the kinds the function's `return` statements produce, when all of them are known.

For browser globals declared only by TypeScript’s DOM library and absent from the Node host, `typeof self` evaluates to `'undefined'`. A direct read such as `self.BlobBuilder` throws a catchable `ReferenceError` when it starts a block statement and the compiler can safely omit the unreachable code. A local binding named `self` takes precedence. Other expressions with earlier side effects can still fail compilation.

A branch whose condition the facts of a reference it tests make impossible (`typeof options === 'function'` when no caller passes a function) is not walked and lowers to an empty block; a conditional expression with such a pure condition is its other arm. `a === b` (or `!==`) of pure operands whose values never share a type (a record and a symbol) is the constant `false` (`true`), and the branch it guards is not walked. A slot holding several primitive kinds (`number | string`, also with `undefined`) is a primitive union. A value can also alternate between primitives and a plain record or instances of a single class hierarchy. This includes dictionary entries that hold numbers under some keys and records under others.

An overloaded function or constructor that shuffles its arguments in an opening `if` (fflate's `function Inflate(opts, cb) { if (typeof opts == 'function') cb = opts, opts = {}; ... }`) gives the shuffled parameter two bindings, typed separately: the argument, which the test and the assignments before the parameter's write read, and from that write on a local holding the written value when the test passes and the argument when it fails. So `new Inflate(cb)` types the argument as the callback and `opts` as the options record. The lowered function keeps the parameter's name for the local, declared before the `if` (`let opts: T; if (typeof optsArgument == 'function') cb = optsArgument, opts = {}; else opts = optsArgument;`), and names the argument `<name>Argument`; an `if` the facts always or never take is its branch, or the argument copied into the local. The `if` must be the first statement that mentions the parameter, have no `else`, test `typeof` of the parameter against a string with `==`, `===`, `!=` or `!==`, and only assign parameters (in statements or comma expressions), writing the shuffled one once and reading it no more after that write; no closure in the `if` may mention it, and the function must not read `arguments` (which aliases the parameters of a sloppy-mode function). Outside that pattern the parameter stays one binding. One copy of the function takes one type per parameter: when the program's calls pass the argument values the test tells apart (a callback from one call and an options object from another), conversion fails with `cannot infer the type of parameter opts: conflicting types: fn | record (the calls pass it values the opening typeof test tells apart; ...)`.

### Constant-argument evidence and dead code

A call of a top-level function whose body is `return <test>` narrows its argument as the test would (`if (isValidCode(messageOrCode))`), and with constant-argument evidence it narrows further: when every call of a constructor or function passes a parameter a constant or a value of a known kind (`new DOMException(DOMException.NOT_FOUND_ERR, ...)`, `new DOMException('text', name)`), the guard is evaluated at compile time on each constant number, so a branch only constants that fail the guard reach sees no numbers (the else branch of `isValidDomExceptionCode` only sees strings, and `message` stays a `string`). The same evidence proves `NAMES[code]` in bounds when every constant is an index of an unchanged module array.

A parameter no call passes, defaulted at the top of its function to an ECMAScript built-in (`if (ac === undefined) { ac = Array.prototype; }`), is that built-in: `typeof ac.find === 'function'` is a constant, `ac.find.call(list, f)` is `Array.prototype.find.call`, and the statements after an `if` that is always taken and always leaves its block are dead (they lower to nothing and make nothing reachable).

`x || []` whose left side holds instances of one array-like class whose constructor does nothing (or `null` from the prototype, as `doc.childNodes || []` with `childNodes: null`) uses a fresh empty instance for `[]`, when every use of the value behaves alike on both: `length`, truthiness, class methods that forward to a non-mutating `Array.prototype` method, and passing it to a function whose parameter is used only that way or inside `for (var i = 0; i < p.length; ...)`. Nothing compares, stores or changes the value, so the substitution is unobservable.

### Constructor-assigned methods

A plain constructor can install a receiver method with an unconditional assignment such as `this.advance = function (n) { this.total += n; return this.total; }`. The compiler emits a class method for direct calls. Each instance supplies its own receiver. The constructor must initialize fields without observing the receiver early, and the method cannot close over constructor parameters or locals. Prototype conflicts, inheritance, method replacement and reflection on these fields are outside this support.

A CommonJS export can reuse a private function’s name. For example, in `exports.encode = function(s) { return encode(s, s.length); }`, a local `encode` helper remains private. An import of `encode` calls the exported wrapper.

When the compiler specializes a method by argument count, it keeps helpers used in any reachable version. For direct function and method calls it can omit trailing arguments when every possible callee ignores them and evaluating them has no effect. A rest parameter or a read of `arguments` prevents this optimization.

Direct calls preserve `arguments.length` in functions, constructors and methods, including overloaded methods. For example, `box.read()` and `box.read(undefined)` have different counts. The compiler selects a version of the body for each count it needs before filling missing parameters. A read such as `arguments[0]` can use the corresponding named parameter when the parameter list is simple, the binding is visible and unchanged, and the arguments object is only read. Missing positions within that list read as `undefined`. Unmodelled extra arguments, parameter lists rewritten to split a record or pass an explicit receiver, and arbitrary reads of the `arguments` object remain unsupported.

Overloads the program calls with the same number of arguments, where the first is a string (or another primitive) in one and a `RegExp` or `Date` in another (`zip.file('a.txt')`, `zip.file(/\.txt$/)`), are separate versions of the method too, and `Object.prototype.toString.call(name) === '[object RegExp]'` tests in them are decided at compile time.

For a private method that branches on a string such as `if (event === "data")`, the compiler can keep a separate signature for each literal first argument. All direct calls must identify the same implementation for that receiver, use string literals and supply the declared number of arguments. The method must leave the parameter unchanged. This lets a data listener receive two arguments while error and completion listeners receive different lists through a deferred helper.

When callbacks share a signature and their calls supply a fixed number of arguments, a function expression can read unnamed positions such as `arguments[1]`. The compiler keeps each position’s type even if another listener declares more parameters. A callback with no named parameters can forward `arguments` to a helper that only reads fixed positions or length, or uses the list in `callback.apply(null, args)`. A deferred callback can keep those values after the helper returns. A shorter callback still sees the supplied count and unnamed positions when it reads `arguments`. This requires a known list shape and a callback that ignores its receiver. Mutating the list or exposing its identity remains unsupported.

A helper that invokes `callback.apply(self || null, args || [])` can also receive `obj.method, [], obj` when the method takes no parameters and the receiver is a stable read. The compiler preserves method overrides and checks for a missing receiver before scheduling a deferred call. Arbitrary unbound methods and computed receivers with side effects remain unsupported.

The compiler also recognizes a variadic defaults loop over plain records. It visits `arguments` in order and copies each own field while `typeof result[key] === 'undefined'`. The first defined value wins, including `null`, zero, false and the empty string. Each call site gets its own result shape. A helper can receive a stable CommonJS exports object as a defaults source. Its fields keep their individual types, including a directly exported function passed as a callback. This requires identifier keys and a plain record for each input. Dynamic dictionaries and general loops over `arguments` remain unsupported.

A second form starts with a fresh object literal and consumes `Array.prototype.slice.call(arguments, 1)` with `shift()`. In a loop that copies each own field to the destination, the last present field wins. For example, `merge({ size: 7 }, { size: undefined })` leaves an own field with value `undefined`, while `merge({ size: 7 }, {})` keeps 7. A shared destination or a source that is not a plain record cannot use this specialization.

When a module initializes an ordinary array at load time and passes it to a helper that mutates it, the compiler can store the evaluated contents in a shared array. Same-module aliases of that value see subsequent writes. Materializing the same shared array in multiple modules is unsupported.

A successful comparison such as `i >= 0` rules out `undefined` for a local numeric index while the binding stays unchanged. This also applies to a hoisted `var i` in a loop. The false branch still admits `undefined`.

A dense, read-only configuration array can contain rows built by a constructor that assigns parameters to own fields. The compiler can lower immediate reads like `rows[i].size` and calls like `rows[i].fn(n)` when the callback is independent of `this`. This projection requires the field on every row. It cannot preserve row identity, writes or inherited members, so those uses disable it.

### When inference fails

A slot whose facts have no single supported type (for example a class or an array, a function value, or no evidence) fails with that reason.

Inference has a time budget, 300 seconds by default (`TSR_INFER_BUDGET_MS` sets it in milliseconds). A package it cannot settle within the budget fails closed with `type inference exceeds its time budget`, naming the function being walked, the functions it was walked from, and the functions walked most often. `TSR_INFER_PROGRESS=1` prints the time and walk count of each round to standard error.

What a function may change (used to prove an index stays in bounds) is the union of what its own body assigns over every function it may call, found once per function over the call graph. Packages whose methods call each other densely, such as jszip's 80 modules, used to take exponential time here.

## Step 4: lowering

`src/js-emit.mjs` lowers each reachable declaration to a typed TypeScript module. Declarations are tree-shaken from the names the program imports, and class members by name: a member is kept when the program names it, or reachable package code reads, writes or calls a property of that name on a receiver that may be a package object (receivers inferred to be strings, arrays, records or other values do not count), or uses the name as a string. A function of an export table that nothing calls keeps its place in the table, without its body. A method that only the program's names keep (a program function or record field that happens to share its name) and that no call of the package or the program passes anything is left out: nothing could type its parameters.

Constructor functions become `class` declarations with typed fields and members; a derived constructor function that never calls its base constructor passes a flag (`super(undefined, ..., true)`) that skips the base body, as JavaScript never runs it; a chain of such constructors skips every base.

`var` becomes `let`/`const` where every use is inside its block and no closure captures a loop variable; otherwise every `var` of that function is declared with `let` at the top of its body (with an `undefined` initial value when its type includes it, else relying on the checker's definite assignment analysis) and each declaration becomes an assignment, which is exactly JavaScript's hoisting.

Proved in-bounds reads gain `!`, as do proved field reads that an update (`doc._inc++`) makes. A property or element access whose receiver inference cannot prove present (`null` or `undefined` reach it after narrowing) asserts the receiver (`list.head!.value`): JavaScript throws a `TypeError` there, and the native code panics (inside a `try` with a `catch` it fails closed, as every non-null assertion does).

Every copy of a top-level function that reachable code calls is lowered; copies with the same typed text are one function, and each further distinct copy becomes `name_2`, `name_3`, ... with its call sites (and imports) renamed.

A top-level function using `this` that prototypes hold (`Node.prototype.toString = nodeSerializeToString`) takes the receiver as an explicit first parameter typed by the lowest class holding it, and `f.call(x, ...)` becomes `f(x, ...)`.

A top-level function using `this` that no prototype holds gets the receiver each call passes, as in JavaScript, and the receiver's kind is part of the kinds its copies are specialized by (see [Function values and specialization](#function-values-and-specialization)); an arrow function inside it sees the same `this`:

- `f(...)` passes `undefined` in a strict-mode module: `this` lowers to `undefined`, and `this === undefined` is the constant `true`.
- `ns.f(...)` through a `require()` binding passes the module's exports object, which compiled code cannot hold: `this` (or a `var self = this` alias, which is then left out) may only be compared with `undefined` or `null`, which is constant (xmldom's grammar `reg` tests `self === undefined`).
- `f.call(x, ...)` passes `x`: a copy given values takes them as an explicit first parameter `__this` typed by inference (`f(x, ...)`); a copy given `undefined` drops the receiver argument, which must then have no effect.

Everything else fails closed: such a function used as a value (`var h = f; h()`: the receiver depends on how each call is made), called without a receiver in sloppy mode (`this` is the global object) or given a primitive, `null` or `undefined` receiver there (a wrapper or the global object), and a module receiver used other than in a comparison.

A function whose result includes `undefined` and other types and whose body can fall off its end ends with `return undefined;`, and `s.charCodeAt()` (`charAt`, `codePointAt`) of a string passes the position 0 it defaults to.

Minified forms lower to statements the compiler takes: `return a, b, c;` becomes `a; b; return c;`, and `a && b` used as a value, where `a` is an object or `undefined`, becomes `(a ? b : undefined)` (`(a ? b : NaN)` as an arithmetic operand, which is its number). A local named like a module binding of its file (fflate's `fl` in `zlh` and its table `fl`) is renamed `fl_1`, since the compiler rejects the shadowing.

A package class that only inferred types name (a parameter typed `DocumentType`) is declared as well. The original function bodies are kept verbatim otherwise.

## Checking and diagnostics

The compiler host serves these modules in place of the JavaScript, so the TypeScript checker verifies every inferred type in strict mode and the normal lowering compiles the package like the rest of the program; instances are shared handles like TypeScript classes. Diagnostics and conversion errors point at the JavaScript source. `ts-to-rust infer --package NAME [--from dir]` prints inference coverage for a whole package: slots the checker leaves `any` and how many inference resolves, slots it types, failure kinds with counts, unsupported top-level statements, unresolved expression kinds, and how many declarations lower and type-check.

```sh
node bin/ts-to-rust.mjs infer --package @xmldom/xmldom --from . --report coverage.json
```

See [Configuration reference](../configuration.md#ts-to-rust-infer-inference-coverage) for the flags.

## Loading a package with `import()`

A program may load the package on demand (`const { default: Zip } = await import('jszip')`), also when its other modules only import its types (`import type JSZip from 'jszip'`). The import settles as Node.js settles it ([timing](resolution.md#dynamic-import)). In a program whose modules run in [`init()`](../language/module-data.md#module-code-that-runs-in-init), the package's own load code runs there too: it must only make values of the package's modules, which nothing outside can tell from running it later.

## Members the declarations leave out

A program can reach a member of a package's object that the package's declarations do not name by a cast through `unknown`. The cast compiles where the object's declared type is a class or interface of the compiled package; the type written in it says only what the program expects, and what the package's source does decides.

- **Data**: `(entry as unknown as { _data?: { size?: unknown } })._data?.size`. Each property read gives what JavaScript gives, `undefined` where the object held has none. The object itself is only read from, in the same expression or through a `const` whose reads run before any other code; it cannot be passed on, compared or tested. A value that can be a string, bytes or a promise as well is read the same way. A property those have themselves (`length` of a string) is refused.
- **Methods**: `(entry as unknown as Internal).internalStream('uint8array')` calls the package's method, with the argument and result types of the cast. A result declared generically (`Helper<Uint8Array>`) is checked when its callbacks get a value: one of another kind stops the program, and an `'error'` argument that is not an `Error` throws a `TypeError`.
- **Replacing a method of one object**: `(entry as unknown as { read: unknown }).read = async (kind: string) => ...`. Every later call on that object runs the replacement, also a call inside the package, and a [copy](../language/classes.md#copies-that-keep-the-class) of the object has it too; other objects keep the package's method. `entry.read.bind(entry) as (kind: string) => Promise<unknown>` keeps the original. The replacement is an arrow function. A result that is not what the package declares for the string given stops the program where it is used, and the kept original throws a `TypeError` for a string that no call of the program or the package names.

A class with a property that only some of its objects have (a replaced method, a field a later method sets) has no fixed list of own properties: `Object.keys(entry)`, a spread, `Object.hasOwn` and the like of its objects are refused. A member the package does not have either stays the checker's error.

## Status: `jszip`

`jszip` 3.10.2, with the pako, lie and setimmediate it requires, compiles from its published source for programs that read and write archives (`test/jszip.test.mjs`):

- `JSZip.loadAsync(bytes)`, `Object.keys(zip.files)`, `zip.file(name)` and `entry.async(type)` for `'string'`, `'uint8array'`, `'arraybuffer'` and `'base64'`, for stored and deflated entries.
- `zip.forEach`, `zip.filter`, `zip.remove`, `zip.folder` and the type name `JSZip.JSZipObject`. A list `zip.filter` returns is read as an array; copy it (`[...list]`) to pass it to a function that takes one.
- `zip.file(regexp)`, setting `entry.date` and `entry.options.compression`, and results read through an optional call (`zip.file(name)?.async('string')`).
- A copy of an entry through its prototype ([copies](../language/classes.md#copies-that-keep-the-class)) put into another archive, which keeps its compressed data.
- `await import('jszip')` where the package is first needed.
- [Members the declarations leave out](#members-the-declarations-leave-out): `_data` sizes, `unsafeOriginalName`, `internalStream('uint8array')` with its `on`, `pause` and `resume`, and an `async` replaced on an entry, so that a program can limit what an untrusted archive inflates to.
- `new JSZip()`, `zip.file(name, data, options)` with a string, a `Uint8Array` or a `Promise` of one, and `zip.generateAsync({ type: 'uint8array' })`, stored or with `compression: 'DEFLATE'`; also `type: 'base64'` and text given with `base64: true`. The bytes are those Node.js gives for the same dates.

Still refused: an `ArrayBuffer` or a stream as the data of `zip.file`, and `Blob` and stream output.

The Rust passes Clippy. Conversion takes up to a minute.

## Status: `@xmldom/xmldom`

`@xmldom/xmldom` 0.9.12 compiles from its unmodified source for a program that builds a DOM (`createDocument`, `createElementNS`, `setAttribute(NS)`, `appendChild`, text and comment nodes), navigates it and serializes it with `XMLSerializer`: the Rust builds clippy-clean and prints what Node prints with the real package (`test/js-packages.test.mjs`).

Its whole module initialization evaluates at compile time (a test compares the evaluated exports, prototypes, statics and property attributes with what Node builds). `DOMException`'s `number | string` argument is a primitive union narrowed by constant-argument evidence, and `childNodes || []` an empty `NodeList` (see [Constant-argument evidence and dead code](#constant-argument-evidence-and-dead-code)); the collections xmldom shares by reference (the serializer's `buf` captured by its callbacks, the namespace lists stored in walk contexts, `NamedNodeMap`'s nested buckets and an element's `_nsMap`) are handles.

A prototype method and its overrides share an argument list even when some implementations omit trailing parameters. For example, a base `read()` can dispatch to `read(offset, length)`. Calls evaluate arguments in order, including any that the selected method ignores.

A constructor can acquire a prototype method from another module, for example `Counter.prototype.add = require('./add')`. The compiled method passes the receiver to a helper in the defining module. The helper sees that module’s imports, constants and functions even when the constructor module declares the same names. A static property that no reachable code reads need not be representable as Rust data.

The default `DOMParser` constructor compiles from the installed package. A function value stored in a property (`this.assign = options.assign || conventions.assign`) is called through it (`this.assign(...)` flows the arguments to the functions the property holds); a property that only ever holds one constructor (`this.domHandler = options.domHandler || DOMHandler`) is not stored, and `new this.domHandler(...)` names the class; `f.apply(this, arguments)` in a strict-mode function whose every call passes one argument per parameter, with no parameter assigned before it, is `f(a, b, c)`; and a shared dictionary kind created in several modules is declared once and imported by the others.

For the SAX parser:

- A record literal stored with instances of a class (`parseStack` holds `{ currentNSMap }` and
  `ElementAttributes`) is an instance of that class, built by a generated factory, when nothing
  can tell the difference: the class's constructor only assigns literal defaults, nothing
  observes the record (`instanceof`, `in`, `for...in`, a built-in call), and every read of it is
  of a field it sets or of a property a fresh instance lacks.
- A local holding `false` or an object (`end > 0 && re.exec(text)`) is a nullable object when
  only its truth is observed: every read is a truth test, flows into another such local, or is
  narrowed past `false`; its `false` sources (a `false` literal, the left of `&&`) lower to
  `null`.
- Regular expressions built at run time from values known at compile time (`g.reg('^',
  g.QName_group, g.S_OPT, '$')`, `new RegExp(re.source, re.flags + 'm')`) are evaluated at
  compile time on the load-time heap and lower as regular expression literals (both make a
  fresh object per evaluation). The evaluation may not change load-time state; it reads module
  bindings no function assigns, regular expressions only through `source` and flags, and the
  exports of modules that run-time code only reads (calling through them only functions without
  `this`). Locals it reads are single-assignment, read after their declaration; a parameter of
  a nested function that only receives arguments that fold folds once per argument, selected
  by the argument's `source` and `flags`.

- `for (k in x)` over a local that may be `null` or `undefined` is guarded by `x != null` (it
  runs no iteration then), and inside the loop reads of `x` the body leaves alone are neither.
- A match's capture groups other than `[0]` are `string | undefined` (a group may not take
  part). An accessor that overrides a `T | null | undefined` property may have a getter of
  `T | null`.

Class discriminants and calls (the DOM's `nodeType`):

- A property every class of a hierarchy gets from a primitive prototype constant (or lacks),
  that no run-time code writes (no assignment to that name in a function, no run-time
  `Object.defineProperty`, `Object.assign` or `Reflect`), tells the classes apart:
  `x.nodeType === TEXT_NODE` (with a literal, a module binding no function assigns, or a
  property of one, such as `Node.ELEMENT_NODE`) narrows `x` to the classes whose constant
  matches. The lowering adds `&& x instanceof Text` (`|| !(x instanceof Text)` for `!==`),
  which cannot fail where the comparison holds, so the checker narrows too, and a function
  `return node && node.nodeType === ELEMENT_NODE` whose result is a boolean is a type
  predicate (`node is Element`).
- A call of a function value with more arguments than any function it may call declares
  leaves out the extra arguments when evaluating them has no effect (names, literals and
  reads of properties no class accessor serves); one with fewer passes the missing ones as
  `undefined`, as does a call of a nested function declaration (unless a callee reads
  `arguments`).
- A field read that inference proves assigned but whose field also stores `null` asserts
  only `undefined` away (`(x.f as T | null)`), except as the receiver of a member read.
- `a.indexOf(x)`, `lastIndexOf` and `includes` with an `x` that may be `null` or `undefined`
  where no element can be either find nothing then: `(x == null ? -1 : a.indexOf(x))`.
- An `if` whose condition has no effect and cannot throw (names, literals, `typeof`, `!`,
  `&&`, `||`, strict comparisons) and whose other branch inference proves unreachable lowers
  to the live branch's statements, so the checker sees they always run.
- When an `if` first reads a named property of a receiver known to be `null` or
  `undefined`, the compiled condition evaluates the receiver once and throws a
  `TypeError`. This also applies under `!` and on the left of `&&` and `||`.
  Optional chains and conditionally evaluated operands keep their short-circuit behavior.
- A statement that always reads a member of a local or property path (`doc.documentElement`
  in an `if` condition, outside `&&` / `||` / `?:` branches) narrows later reads of it in the
  same block past `null` and `undefined` (reading the member would have thrown), and the
  lowered read asserts it. Nothing in between may change it: no assignment, and for a
  property no code that could run anything else (a call, `new`, a tagged template, `delete`,
  an element access or an accessor). An `if` without `else` whose branch never completes (it
  ends abruptly, or calls only functions that always throw) contributes only its condition.
- A local that a nested function assigns is read at its declared type everywhere
  (`(o as T | null)`, and in Rust its cell's value is not unwrapped): TypeScript's narrowing
  ignores that a call in between may run that function.
- A `var` read outside the block that declares it (`tagStart`, assigned at the top of a `try`
  block and read after its `catch`) is not `undefined` there when a definite-assignment
  analysis of its function proves every path to every such read assigns it. A `catch` clause
  starts in the state of the first point of its `try` block that may throw; names, literals,
  operators on primitives, and `length` or the non-throwing methods of a string (`indexOf`,
  `charAt`, `substring`, ...) with primitive arguments cannot throw. Reads in closures,
  labelled statements and `try` with `finally` are not analysed (the `var` stays possibly
  `undefined`). The lowered declaration starts with a placeholder (`= 0`) no read observes.
- A function whose body ends in `while (true)` / `for (;;)` that no `break` leaves, or in a
  `switch` with a `default` whose last clause ends abruptly and that no `break` leaves, has no
  implicit `undefined` result; nor does the checker's `void` for calls of functions that only
  throw count as one. `return f()` of a function that never returns lowers to the call alone,
  and `while (true)` lowers to Rust's `loop`.
- A dictionary read `d[k]` (plain names, a string key) that is the whole value of the first
  statement under `if (hasOwn(d, k))` is present: `Object.prototype.hasOwnProperty.call(d, k)`,
  `Object.hasOwn(d, k)`, or a call of a function that only returns one of them over its
  parameters. (`k in d` also sees inherited keys and does not count.)
- The first statement in `for (key in d)` can read `d[key]` as present when `d` is a stable local or a dictionary field initialized only in constructors. The key is assigned before the body runs, even for `var key` declared before the loop. Stored `undefined` remains observable.

- A named group of a match (`m.groups.name`) is `string | undefined` (`undefined` when the
  group did not take part), so testing it against `undefined` is not folded. A dictionary
  read under an own-key test asserts presence only when no value the dictionary stores is
  `undefined`. The keys a record lacks when records of different shapes meet in one
  dictionary (the XML and HTML entity maps) are absent, not stored `undefined`, so they do not
  count; a record that flows where another does (the same parameter) shares its stored values.
- An update as a statement (`o.f++`, `--this.f`, a `for` incrementor) of a local or field holding a
  number or `undefined` lowers to `o.f = (o.f ?? NaN) + 1`: JavaScript converts `undefined` to
  `NaN`, and the update's one Get and one Set are kept. The receiver must be a name no closure
  assigns or `this`. Prefix and postfix updates of optional numeric locals also work inside
  expressions and `do...while` conditions. A postfix update saves the old numeric value before
  the write, preserving negative zero and precision.
- `s.match(re)` where `re` is a name or property path whose value folds at compile time to
  regular expressions without the `g` flag (`g.PI` of the grammar module) is `re.exec(s)`:
  String.prototype.match runs RegExpExec then, so the result is an exec array (with `index`).
  Other `match` calls keep the checker's `RegExpMatchArray`.
- A primitive local tested with `instanceof` against a standard constructor such as `Array`,
  `Uint8Array`, `Error` or `Blob` yields `false`. The compiler checks the constructor's
  declaration so a package can still define a class with the same name.
- A catch binding narrowed by `e instanceof C` (a class extending Error) holds an instance of
  `C`, so it may be passed on (`fatalError(message, e)` stores it as a `cause`). A `try`
  whose block and `catch` block (or whose `finally`) end abruptly ends abruptly.

- A dictionary created by `Object.create(proto)` of another (xmldom's namespace maps,
  `currentNSMap = Object.create(currentNSMap)`) is a handle holding its prototype: a read
  (`d[k]`, `d.k`) walks the chain with own-key tests, writes and `delete` change the
  dictionary's own entries, own-key tests see only them, a prototype's later entries show
  through, and `for (k in d)` lists the own keys, then each prototype's keys not yet seen (V8's
  order). An argument that may be `undefined` throws JavaScript's TypeError (catchable); an
  update of an entry (`d[k]++`, `d[k] += x`) and `k in d` fail closed.

- A parameter whose every argument is a regular expression constant (`p.getMatch(g.Comment)`,
  through the `parseUtils` record of closures) and that its function reads only inside folds
  selecting by it is passed as a key, the constant's `/source/flags` text: the folds compare the
  key, and the regular expressions stay compiled at compile time. Nothing else can observe the
  object, as the folds read only its immutable source and flags. A parameter that also receives
  a value not known at compile time stays a `RegExp`, which fails closed for now. In the Rust
  lane, a const local holding a choice among regular expression literals (`k === "/a/" ? /a/ :
  /b/`) is the receiver of `test` and `exec`, which run the chosen program; the choice may only
  compare const locals and unassigned parameters.

- A dictionary read right after an own-key test of the same names, `hasOwn(d, k) && d[k]` or
  `hasOwn(d, k) ? d[k] : x` (xmldom's raw-text element tests), is present: nothing runs
  between the test and the read.
- A constructor that assigns a parameter (`options = options || {}` in `DOMParser`) works on
  a mutable copy of it, as functions do; and `a || b` of an `a` that is always `undefined` (an
  option no caller passes, `options.assign || conventions.assign`) is `b`.

- A `let` collection local given only module data (`var entityMap = entities.XML_ENTITIES`,
  later `entities.HTML_ENTITIES`; through a namespace import too) that nothing changes holds a
  copy: the tables never change, so no one can tell.
- `a || b` of an `a` with effects (`defaultNSMap.get('') || null`) evaluates `a` once into a
  temporary; a value set into an optional `T | null` field is set; `c ? {} : undefined` takes
  the type its context declares; a method of a compiled class read as a truth value
  (`impl && impl.createDocumentType`) is true.
- [Console output](../language/host-apis.md#console) supports strings, numbers, booleans,
  `null` and `undefined`, including format specifiers and spread arguments.
- `s.substr(start, length)` (Annex B); `s.replace('literal', 'replacement')`, whose `$`
  patterns mean what they mean for a string pattern.
- `(x = value)` as a value, of a local that is not a number, collection or function (`_copy(map,
  (map = Object.create(null)))`): an earlier argument reading `x` passes a copy of the old value.
- Only the `var`s of a function that cannot be block-scoped (and those declared in the same
  list, or whose declarations would nest) are hoisted to its top; the others stay `let`s where
  they are declared. A hoisted primitive a closure reads starts with a placeholder, as inference
  already types closure reads as seeing assigned values. A nested function used before its
  declaration only by earlier nested function declarations is lowered before them (JavaScript
  hoists function declarations). A closure assigning its parameter works on a copy, and a local
  whose name another binding has takes a numbered Rust name.
- A nested function calling another uses what that one captures: a local the callee changes is
  shared (a cell) when the callee is also called directly while the caller can be (`appendText`
  and `position`). A closure that changes nothing it captures is lent to calls shared, so
  another closure can use it meanwhile (`entityReplacer`).
- `x!.f` of a value that may be `undefined` (or `null`) inside a `try` block with a `catch`
  clause throws JavaScript's `TypeError: Cannot read properties of undefined (reading 'f')` for
  the clause to see; an assertion the package lowering adds is a fact inference proved.
- `switch` on an expression with effects (`source.charAt(tagStart + 1)`) evaluates it once.

The SAX parser uses a global regular expression for locator updates. Nested helpers borrow the entity replacement callback. Its switch clauses fall through in source order, and namespace declarations write both the inherited and local dictionaries. The integration test compiles the installed package and compares parsing, navigation and serialization of four OOXML parts with Node. It also checks the error name and message for mismatched opening and closing tags.

## lib.dom types for xmldom trees

A program may type the trees xmldom builds with the DOM's own interfaces, as code written for
browsers and Node.js alike does:

```ts
import { DOMParser } from '@xmldom/xmldom';

export type XmlElement = Element;

export function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml') as unknown as Document;
}

export function elements(parent: ParentNode): XmlElement[] {
  const result: XmlElement[] = [];
  const nodes = parent.childNodes;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node && node.nodeType === 1) result.push(node as XmlElement);
  }
  return result;
}
```

Node.js has no DOM, so every value of such a type is an xmldom object at run time. With
`--compile-package @xmldom/xmldom`, each reference to one of these lib.dom types in the
program's modules names the compiled xmldom class instead (`src/dom-types.mjs`):

| lib.dom | xmldom class |
|---|---|
| `Node`, `ParentNode`, `ChildNode` | `Node` |
| `Element`, `Document` (and `XMLDocument`), `Attr`, `CharacterData`, `Text`, `Comment`, `CDATASection`, `ProcessingInstruction`, `DocumentFragment`, `DocumentType`, `NamedNodeMap`, `NodeList` | the class of the same name |
| `NodeListOf<T>`, `HTMLCollection`, `HTMLCollectionOf<T>` | `NodeList` |

The checker then verifies every member the program uses against the class that runs, as
inference typed it, and the values are xmldom's objects in the generated code: `===`, `WeakSet`
and `WeakMap` keys, `nodeType` tests and casts back to the type a value already has
(`parseFromString(...) as unknown as Document`) work as on any compiled class.

- **Values xmldom may leave empty.** xmldom's classes may hold `null` or `undefined` where
  lib.dom promises a value (an `Element`'s `childNodes`, a document's `documentElement`, a node's
  `nodeName`). Where the program relies on the promise, the value gets a non-null assertion: JavaScript
  throws a `TypeError` when such a value is read through, and the generated code panics. Where
  lib.dom promises one of `null` and `undefined` but not the other (`namespaceURI` is
  `string | null`), a check of the value stands there instead. A value lib.dom types as a
  subclass of what xmldom's own field holds (a document's `documentElement` is an `Element`) is
  cast to it. This follows values through returns, object and array literals, callbacks
  (`nodes.map(node => ({ name: node.localName }))`), constants and functions whose types are
  inferred, in other modules too, and names used as keys (`counts[node.nodeName]`).
- **Casts through `unknown`.** `node.ownerDocument as unknown as Node` keeps the value, so it gets the
  same assertions and must hold a `Node`.
- **Type-only programs.** A module that only names the types (`(root: Element) => string`) compiles too:
  its nodes come from a caller, as xmldom's `DOMParser` and `DOMImplementation` make them.
- **Lists.** `Array.from(list)`, `Array.from(list, fn)`, `[...list]` and
  `for (const node of list)` over a `NodeList`, an `HTMLCollection` or a `NamedNodeMap` walk its
  indexes, reading the length again at each step, as xmldom's iterators do, so a live list changed in
  the loop gives the nodes Node.js gives. `Array.from(node?.attributes ?? [])` and
  `[...(node?.childNodes ?? [])]` give no items for a missing node. A list cast to `Iterable<Element>`
  is walked the same way, also through a constant.
- **Fails at conversion.** Any other difference from lib.dom is a type error, reported with a
  note naming the mapping: a DOM member xmldom lacks (`querySelector`), or a mismatch lib.dom's own
  types also have. Another value cast to one of these types (a class of the program
  `as unknown as Element`) is a cast through `unknown` to another type, which fails, since
  JavaScript would keep the other object. Without `--compile-package @xmldom/xmldom`, a function
  taking or returning one of these types fails with a note saying so. Other lib.dom types (the
  HTML element interfaces) are not mapped.

## Constructs added for xmldom

The constructs the Rust lane gained for xmldom (each covered by `test/package-lowering.test.mjs`):

- A constructor whose `this` escapes before every field is assigned (`Document` stores
  `this.ownerDocument = this` first) creates the object at that point with placeholder values
  (`0`, `false`, `''`, empty arrays) in the fields still unassigned. That is exact only when no
  one can see a placeholder, so the compiler proves it: until each such field is assigned, `this`
  may only be stored into one of its own fields, read through fields already assigned, or have
  fields assigned; calls taking `this`, closures over it, reads of unassigned fields and reads of
  the object back through the field holding it fail at conversion.
- Arrays of `T | undefined` and `T | null | undefined` elements (`NodeList.filter` results):
  element reads, `pop` and `find` flatten the missing-element and stored-`undefined` cases, which
  read the same in JavaScript; `join` writes `null`/`undefined` as empty strings; sorting them
  and destructuring fail at conversion.
- `delete dict[k]` on a dictionary local or field, and `delete list[i]` on an array-like class's
  index storage, removing the key so a later write re-adds it last, as JavaScript orders it;
  `Object.prototype.hasOwnProperty.call(x, k)` on dictionaries, array-like indexes and records.
- A property of an ECMAScript built-in global that TypeScript's `lib.es*` files do not
  declare (`Error.captureStackTrace`, a V8 extension) reads `undefined`: compiled code runs
  without a JavaScript host. An `if` testing it is `if (false)`.
- `do...while` (also with an assignment in the condition), chained assignments `a = b = v`
  (`v` evaluated once), `const x = (o.f = v)`, `(f || g)(args)` as a statement or value,
  `(test && a) || b`, `a && b` of possibly empty objects, `list[list.length++] = v` through a
  `length` accessor, increments of optional number fields the checker narrows, `switch` over an
  optional number, `str[i]` (`undefined` out of range), and a module function as a
  `replace` callback (called with the arguments it declares).
