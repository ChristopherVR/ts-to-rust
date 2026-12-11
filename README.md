# ts-to-rust

A domain-independent TypeScript-to-Rust compiler. It emits native Rust from a checked subset of TypeScript, with no JavaScript runtime or generated compatibility layer. Features are reusable across projects; the compiler has no project-specific presets or transformations.

## Run

Requires Node.js 22 or newer for the official TypeScript front end and Cargo with a Rust toolchain for the native backend. A prebuilt backend may be supplied with `--emitter path/to/ts-to-rust-emit`. Tests also compile generated code with `rustc` and require Node.js 22.12 or later for the bundled Vite fixture.

```sh
npm ci
npm test
node bin/ts-to-rust.mjs --input example.ts --output example.rs
```

Pass `--project path/to/tsconfig.json` if module resolution needs it. Supply one TypeScript source and one Rust output per call. The output's parent directory must exist. A type or translation error reports the source file and position and leaves any previous output unchanged. Successful output is UTF-8 with LF line endings, contains neither machine-specific paths nor timestamps, and is independent of the checkout path.

See [module-resolution parity](docs/module-resolution.md) for matched browser and Node configurations and the tested bundler scope.

## JavaScript packages compiled from source

`--compile-package NAME` (repeatable) compiles an installed, untyped CommonJS package from its
own JavaScript, together with the TypeScript program that imports it by name:

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --compile-package shapes --input entry.ts --output entry.rs
```

Nothing in the package is run or ported. The compiler loads the package entry (`exports` with
the `require`/`node`/`default` conditions, or `main`) and every module it reaches through static
relative `require('./x')` calls; other packages, dynamic `require` and ESM packages fail closed.
The package is found in `node_modules` from the input's directory up to the project's directory.
Any TypeScript module of the program may import it (not only the input): declarations are kept
for the names every importing module imports. It then

1. reads each module's object model: `require()` bindings and `exports.x = ...` or
   `module.exports = { ... }`, functions, and constructor functions. A function becomes a class
   when its `prototype` is used or it is constructed with `new`: prototype members
   (`F.prototype = { ... }`, `F.prototype.m = function ...`, a method shared with
   `F.prototype.m = G.prototype.m`), `Object.defineProperty(F.prototype, 'x', { get, set })`
   accessors, static members (`F.x = ...`), inheritance through
   `F.prototype = Object.create(G.prototype)` or the classic surrogate-constructor helper
   (`function inherit(C, S) { function t() {} t.prototype = S.prototype; ... C.prototype = ... }`),
   and `G.call(this, ...)` as the base constructor call. `Object.freeze(x)` is `x` (compiled
   records are immutable). Module constants holding an object or regular expression literal keep
   the checker's type.
2. evaluates every module's initialization at compile time (`src/js-eval.mjs`), in Node's order
   (the entry first, each `require` on first use), and reads the final heap: members, accessors
   and statics added by load-time code (`'a,b'.replace(/\w+/g, fn)` adding methods,
   `copy(constants, F.prototype)`, `Object.defineProperty` inside a top-level `try`), the
   prototype chain set up by helpers (`Object.create(Error.prototype, {...})` makes an
   `Error` subclass), and the final values of module bindings and exports computed at load time,
   which become literals: strings, numbers, booleans, arrays and plain data objects, and regular
   expressions assembled from pieces (`new RegExp(a.source + b, flags)`), which lower as
   regular expression literals. The evaluator accepts a deterministic subset of JavaScript with
   exact semantics: functions and closures, `arguments`, `this`, `call`/`apply`, prototypes,
   `new`, `instanceof`, property attributes (writable, enumerable, configurable, accessors,
   `Object.freeze`), `for`/`for...in`/`while`/`do`/`switch`/`try`/`throw`, `Object.keys`,
   `entries`, `create`, `defineProperty`, `defineProperties`, `getOwnPropertyDescriptors`,
   `assign`, array methods, string and number methods and regular expression matching (on
   primitives, delegated to the host engine), `Symbol`, `JSON.stringify` and deterministic `Math`.
   Everything else fails closed at its JavaScript position: I/O (`console`, `process`),
   non-determinism (`Math.random`, `Date`), other globals, `Error.captureStackTrace` and
   `stack` (machine-specific), changes to built-in objects, conversions of objects to
   primitives, class syntax, generators and async functions, and loops beyond a fixed step
   budget. A module whose initialization throws cannot load, so it fails too. The host is the
   Node.js running the compiler, so feature detection evaluates as on a modern Node (for example,
   the RegExp `u` flag is supported). A function written onto a prototype by load-time code keeps
   its source text, so it must not capture a local of that code. A `[Symbol.iterator]` member is
   left out (compiled code cannot iterate class instances, so a program that tries fails to
   type-check); other symbol-keyed members and non-constant values stored at load time fail when
   their declaration is lowered. Constant data properties given to a function at load time
   become module constants (`walkDOM.ENTER` reads `walkDOM_ENTER`; a symbol made by
   `walkDOM.STOP = Symbol('...')` is created once, as at load time); writing one from
   function code fails.
3. infers a type for every binding, parameter, property and function result (`src/infer.mjs`):
   a whole-program fixpoint over sets of facts (`number`, `string`, `boolean`, `null`,
   `undefined`, regular expressions, instances of the package's classes, arrays of a unified
   element slot, records of field slots, and function values). A slot holding both `null` and `undefined` is typed `T | null | undefined` (JavaScript tells them apart, so neither is folded into the other; the Rust lane keeps them apart too). Plain object literals are
   records: records flowing into one slot merge, and a field some of them lack is optional
   (`{ name: string; prefix?: string }`); a record read or written with computed string keys is
   a dictionary, `Record<string, T | undefined>` (a missing key reads `undefined`). A key that
   may be `null` or `undefined` is the string JavaScript converts it to (`dict[String(key)]`), as is
   the argument of a regular expression's `test` or `exec`. `Object.create(null)` is a fresh
   record without a prototype (so no key reads an inherited member); it is kinded by where it is
   created, so two such dictionaries passed to one helper keep their own value types, and it
   lowers to an empty dictionary. A class whose instances are indexed with numbers
   (`this[this.length++] = node`, `list[i]`) is an array-like: its index storage is one slot
   for the hierarchy, a numeric index signature `[index: number]: T | undefined` (an index
   never written reads `undefined`), and `Array.prototype.m.call(list, ...)` types like
   `list.m(...)` over it; an element write whose index may be `undefined` asserts it. In the
   Rust lane the index storage is a dictionary on the object keyed by the index as JavaScript
   converts it to a property name (`list[0.5]` and `list[-0]` behave as in JavaScript). A plain
   object computed at load time is a record of its own properties. A function
   value has the function type of its parameter and result slots; functions flowing into one slot
   share them, and calls through parameters, locals, record fields, `f.call(thisArg, ...)` and
   expressions such as `(f || g)(x)` reach them (a non-arrow function using `this` is not a
   value). Top-level functions are analyzed once per tuple of argument kinds, like a generic
   instantiated per use: a parameter given arguments of different kinds across the package
   (a primitive type, an instance of one class hierarchy, an array of a kind, one record or one
   function value; `null` and `undefined` never split) gets one copy
   of the function per kind, with its own slots for the parameters, locals, closures and
   literals inside, so `f(1)` and `f('a')` type `f` twice, a helper given a callback type-checks
   it per callback, and recursion stays in its copy. The shared copy stands for the function
   where it is used as a value (calls through function values reach it) or imported by the
   program, where only the declaration file types it. Facts
   come from literals, operators, `new`, the checker's own non-`any` types (including JSDoc) and
   the package's declaration file, matched to the JavaScript by export name (a declared class,
   or an interface with a same-named constructor variable). They flow through assignments,
   initializers, call arguments, returns, property writes and reads, and method calls resolved
   through the receiver's classes (overrides share one signature). A property not assigned by
   every run of the constructor chain, and an element read not proved to be in bounds by its
   `for (i = 0; i < a.length; i++)` loop (with no change to `i` or `a` in the body), include
   `undefined`, as in JavaScript. A field declared only by subclasses (prototype data or a
   constructor assignment), or written from outside its class (an expando such as
   `map._owner = el`), and used through a base-typed handle is declared on the lowest base class
   that needs it, as `T | undefined` with an `undefined` default: reading a property an object
   lacks gives `undefined`. So is a property a subclass defines as an accessor
   (`Object.defineProperty(Sub.prototype, 'data', { get, set })`) and that is used through a base
   handle or also held as data by other classes: the base declares it as an accessor pair over
   its own storage, which the subclass's accessors override (the getter may return a narrower
   type; the setter takes what the property stores). A property used through a handle that may be
   instances of several classes is declared by their lowest common class. A read through a handle whose every possible class assigns the field
   in its constructor chain is proved defined (`!`). Prototype data of a moved field is assigned
   by the subclass constructor right after its base constructor, which must not read it.
   Arrays and dictionaries are values in compiled code unless JavaScript's sharing of them can
   be observed. A collection kind (all arrays whose elements share one slot, or one dictionary
   kind) is shared when one of its values is changed in place somewhere (`push`, `pop`, an
   element or key write, `delete`, ...) and one of its values can be held by two live
   references: a value read through a reference (a property or element read, a parameter,
   `this`, an assignment's value, or a local used again later) that is stored, returned or
   bound again (`return this.items`, `b = map[ns] = Object.create(null)`); a local captured by
   two closures, or by a closure that is not passed straight to a call (the serializer's `buf`,
   pushed to by its `enter` and `exit` callbacks); or module state read by a function. A local
   built and then returned, or passed to a function that changes it, is not shared. A shared
   kind lowers to a handle: a generated class `SharedArrayN`/`SharedDictN` with one field
   `items` holding the collection, declared by the module that creates its values. Literals,
   `Object.create(null)` and fresh copies (`slice`, `concat`, `filter`, `map`, `splice`) of the
   kind are wrapped (`new SharedArray1([])`), every use of the collection itself (`buf.push`,
   `list.length`, `map[k]`, `for...of`/`for...in`, spreads, `Array.prototype.m.call(list)` and
   arguments of built-in functions such as `hasOwnProperty.call`) goes through `items`, and the
   handle is what is stored, passed, returned and compared, so every reference sees every
   change, as in JavaScript. In Rust, reads of a collection field (`length`, element and key
   reads, `has`, `Object.keys`/`values`, `join`, `slice`) run under the object's lock on the
   stored collection instead of copying it out; their other operands are evaluated before the
   lock is taken, so no code of the program runs while it is held. The analysis is
   flow-insensitive and per kind: it may make a kind
   shared whose sharing a finer analysis would prove invisible, which keeps exact semantics at
   the cost of a handle. `a = d[k] = v;` with a dictionary `d` and a name or literal key becomes
   `d[k] = v; a = d[k];` (reading the entry back gives the value just written).
   A parameter that only ever holds a record of functions (`walkDOM(node, ctx, { enter, exit })`)
   and is used only to call or test its fields (`callbacks.enter(n)`, `if (callbacks.exit)`)
   is passed field by field (`callbacks_enter`, `callbacks_exit`): each call passes the
   literal's function expressions in field order and `undefined` for a field it lacks, so each
   specialized copy sees function values or `undefined` alone. An exported function keeps the
   record in its unspecialized copy.
   `Array.prototype.filter.call(list, predicate)` and `Array.prototype.indexOf.call(list, item)`
   on instances of one array-like class (`NodeList`) call a generated helper that runs the
   built-in's algorithm over the class: its `length` read once, the indexes it has
   (`index in list`), `===`; the predicate (a parameter) is typed with one parameter, so the
   index and list JavaScript also passes are unobservable.
   Regular expression values are `RegExp`; `Symbol()` values are `symbol`. Inference is
   flow-sensitive where TypeScript's narrowing is: a read of a local, parameter or one-level
   property path (`x`, `this.x`, `o.x`) sees only the facts its guards allow (`typeof`,
   `==`/`===` against `null` and `undefined`, truthiness, `instanceof`, `!`, `&&`, `||`,
   conditionals, loop conditions and an earlier `if (guard) return;`, `throw`, `break` or
   `continue` in the same block), as long as nothing in the guarded region can assign it before
   the read (an assignment earlier in the region, or one in a loop inside the region that also
   contains the read; `while (x) { use(x); x = x.next; }` narrows `use(x)`) and no closure
   changes the local. `a && b` is `b` or a falsy `a`; `a || b` is a truthy `a` (a truthy
   `x && y` is a truthy `y`) or `b`, and only `a` when `a` is always truthy (an object or
   function). A `var` read outside its block before an initialized
   declaration has run includes `undefined`. A branch whose condition the facts of a reference
   it tests make impossible (`typeof options === 'function'` when no caller passes a function)
   is not walked and lowers to an empty block; a conditional expression with such a pure
   condition is its other arm. `a === b` (or `!==`) of pure operands whose values never share a
   type (a record and a symbol) is the constant `false` (`true`), and the branch it guards is not
   walked. A slot holding several primitive kinds (`number | string`, also with `undefined`) is
   a primitive union. A call of a top-level function whose body is `return <test>` narrows its
   argument as the test would (`if (isValidCode(messageOrCode))`), and with constant-argument
   evidence it narrows further: when every call of a constructor or function passes a parameter
   a constant or a value of a known kind (`new DOMException(DOMException.NOT_FOUND_ERR, ...)`,
   `new DOMException('text', name)`), the guard is evaluated at compile time on each constant
   number, so a branch only constants that fail the guard reach sees no numbers (the else branch
   of `isValidDomExceptionCode` only sees strings, and `message` stays a `string`). The same
   evidence proves `NAMES[code]` in bounds when every constant is an index of an unchanged module
   array. A parameter no call passes, defaulted at the top of its function to an ECMAScript
   built-in (`if (ac === undefined) { ac = Array.prototype; }`), is that built-in:
   `typeof ac.find === 'function'` is a constant, `ac.find.call(list, f)` is
   `Array.prototype.find.call`, and the statements after an `if` that is always taken and always
   leaves its block are dead (they lower to nothing and make nothing reachable). `x || []` whose
   left side holds instances of one array-like class whose constructor does nothing (or `null`
   from the prototype, as `doc.childNodes || []` with `childNodes: null`) uses a fresh empty
   instance for `[]`, when every use of the value behaves alike on both: `length`, truthiness,
   class methods that forward to a non-mutating `Array.prototype` method, and passing it to a
   function whose parameter is used only that way or inside `for (var i = 0; i < p.length; ...)`.
   Nothing compares, stores or changes the value, so the substitution is unobservable. A slot
   whose facts have no single supported type (for example a class or an array, a function
   value, or no evidence) fails with that reason.
4. lowers each reachable declaration to a typed TypeScript module. Declarations are tree-shaken
   from the names the program imports, and class members by name: a member is kept when the
   program names it, or reachable package code reads, writes or calls a property of that name on
   a receiver that may be a package object (receivers inferred to be strings, arrays, records or
   other values do not count), or uses the name as a string. Constructor functions become `class`
   declarations with typed fields and members; a derived constructor function that never calls its
   base constructor passes a flag (`super(undefined, ..., true)`) that skips the base body, as
   JavaScript never runs it; a chain of such constructors skips every base. `var` becomes `let`/`const` where every use is
   inside its block and no closure captures a loop variable; otherwise every `var` of that
   function is declared with `let` at the top of its body (with an `undefined` initial value when
   its type includes it, else relying on the checker's definite assignment analysis) and each
   declaration becomes an assignment, which is exactly JavaScript's hoisting. Proved in-bounds
   reads gain `!`, as do proved field reads that an update (`doc._inc++`) makes. A property or
   element access whose receiver inference cannot prove present (`null` or `undefined` reach
   it after narrowing) asserts the receiver (`list.head!.value`): JavaScript throws a
   `TypeError` there, and the native code panics (inside a `try` with a `catch` it fails
   closed, as every non-null assertion does). Every copy of a top-level function that reachable code calls is lowered;
   copies with the same typed text are one function, and each further distinct copy becomes
   `name_2`, `name_3`, ... with its call sites (and imports) renamed. A top-level function
   using `this` that prototypes hold (`Node.prototype.toString = nodeSerializeToString`) takes
   the receiver as an explicit first parameter typed by the lowest class holding it, and
   `f.call(x, ...)` becomes `f(x, ...)`. A function whose result includes `undefined` and other
   types and whose body can fall off its end ends with `return undefined;`, and
   `s.charCodeAt()` (`charAt`, `codePointAt`) of a string passes the position 0 it defaults to.
   A package class that only inferred types name (a parameter typed `DocumentType`) is declared
   as well. The original function bodies are kept verbatim otherwise.

The compiler host serves these modules in place of the JavaScript, so the TypeScript checker
verifies every inferred type in strict mode and the normal lowering compiles the package like the
rest of the program; instances are shared handles like TypeScript classes. Diagnostics and
conversion errors point at the JavaScript source. `ts-to-rust infer --package NAME [--from dir]`
prints inference coverage for a whole package: slots the checker leaves `any` and how many
inference resolves, slots it types, failure kinds with counts, unsupported top-level statements,
unresolved expression kinds, and how many declarations lower and type-check.

`@xmldom/xmldom` 0.9.12 compiles from its unmodified source for a program that builds a DOM
(`createDocument`, `createElementNS`, `setAttribute(NS)`, `appendChild`, text and comment
nodes), navigates it and serializes it with `XMLSerializer`: the Rust builds clippy-clean and
prints what Node prints with the real package (`test/js-packages.test.mjs`). Its whole module
initialization evaluates at compile time (a test compares the evaluated exports, prototypes,
statics and property attributes with what Node builds). `DOMException`'s `number | string`
argument is a primitive union narrowed by constant-argument evidence, and `childNodes || []` an
empty `NodeList` (see above); the collections xmldom shares by reference (the serializer's `buf`
captured by its callbacks, the namespace lists stored in walk contexts, `NamedNodeMap`'s nested
buckets and an element's `_nsMap`) are handles. `DOMParser` does not compile yet. Inference now
gets through its constructor: a function value stored in a property (`this.assign =
options.assign || conventions.assign`) is called through it (`this.assign(...)` flows the
arguments to the functions the property holds); a property that only ever holds one constructor
(`this.domHandler = options.domHandler || DOMHandler`) is not stored, and `new this.domHandler(...)`
names the class; `f.apply(this, arguments)` in a strict-mode function whose every call passes one
argument per parameter, with no parameter assigned before it, is `f(a, b, c)`; and a shared
dictionary kind created in several modules is declared once and imported by the others. The
first remaining blocker is the SAX parser's `parseStack`, an array holding both a plain record
(`{ currentNSMap }`) and `ElementAttributes` instances; after it, the parser builds regular
expressions at run time (`g.reg(...)`, `new RegExp(source, flags)`), which only literal regexes
support today. The constructs the Rust lane gained for xmldom (each covered by
`test/package-lowering.test.mjs`):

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

## JavaScript packages kept as JavaScript (interop mode)

`--interop-package NAME` (repeatable) keeps an installed package as JavaScript: the program's own
TypeScript compiles to Rust as usual, and the package runs at run time in a QuickJS engine
embedded in the generated code. It is opt in per package; compiling a package from source
(`--compile-package`, `--package-source`) stays the default, and one package cannot be selected
both ways.

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --interop-package @xmldom/xmldom --input entry.ts --output entry.rs
```

The generated module then needs the `rquickjs` crate (QuickJS is C, built by the `cc` crate,
so a C compiler must be available; on Windows the MSVC environment). Its first lines name the
dependency, and the compiler writes it beside the output as `entry.deps.toml`, to add to the
crate's `Cargo.toml`:

```toml
[dependencies]
rquickjs = { version = "=0.15.0", features = ["loader"] }
```

A module without interop imports does not need it (and no `.deps.toml` is written).

**Bundling.** The package's JavaScript is found by Node's resolution from the importing file
(`exports` with the `import`, `node` and `default` conditions, else `main`), and every file it
loads is embedded in the generated module as a string, so the binary is self-contained. A CommonJS
file reaches others through static `require('...')` calls, resolved as Node's `require` does
(relative files, JSON files and other installed packages); a small CommonJS loader provides
`require`, `module`, `exports`, `__filename` and `__dirname`. An ES module reaches others
through static `import`/`export ... from` and is loaded by QuickJS's own module loader. Module
ids are the owning package's name and the path inside it, so the output has no machine-specific
paths. A non-literal `require`, dynamic `import()`, an ES module importing CommonJS and
`require` of an ES module fail when bundling. Node.js built-in modules are not provided: a
`require('fs')` (or an import from `node:fs`) succeeds, and touching the module fails with an
error naming it (`Node.js built-in module 'fs' is not available in interop mode
(fs.readFileSync)`). Node's globals (`process`, `Buffer`, timers) are not defined. `console.log`,
`info` and `debug` (standard output) and `warn` and `error` (standard error) print strings,
numbers, booleans, `null` and `undefined` as Node does; other values fail. A package is loaded
when the program first uses it, not at startup.

**The boundary** is typed by the package's declaration files under the program's checker:

- Named, default and namespace imports (`import * as ns`) of functions, classes and constants.
  A call uses the signature the checker resolves (overloads resolve statically; a generic
  signature must be instantiated with concrete types at the call). `new C(...)`, methods,
  property reads and writes (`obj.p = v`) and static members of classes work on objects of the
  package. A default import of CommonJS is `module.exports` (its `default` when it was compiled
  from an ES module), as with esbuild and TypeScript's `esModuleInterop`.
- Numbers, strings (as UTF-16, lone surrogates included), booleans, `null`/`undefined`
  (`T | null`, `T | undefined`, `T | null | undefined`), arrays and plain records (interfaces
  and object types without methods) are copied at each call, in both directions. A record's
  optional field that is `undefined` in Rust is left out of the JavaScript object.
- Class instances and other objects with methods or accessors stay in JavaScript. Rust holds a
  handle (`__tsr_js::Object`, `Send + Sync`, cheap to clone); handles to one object are equal,
  so `===` across the boundary is JavaScript identity, exactly. A handle is released when its
  last Rust copy is dropped.
- A Rust closure or function passed for a parameter of a function type is a callback: JavaScript
  calls it with arguments checked against the declared parameter types, and its result goes
  back. A callback can call into the package again. It is valid only during the call it was
  passed to: a package that stores it and calls it later gets a `TypeError`.
- A thrown JavaScript error becomes the compiler's error value with its `name` and `message`
  (`catch (error)` sees them, and a function that calls into the package returns `Result`). An
  error a Rust callback throws reaches the JavaScript caller as an `Error` of the same name and
  message.
- Every value JavaScript returns is checked against its declared type at the boundary; a value
  of another type is a `TypeError` naming the operation (`interop boundary: the result of
  counter-kit.lie must be a number, got a string`), never coerced. A result typed as a class of
  the package must be an instance of it.

**Threading.** The engine runs on its own thread, started on first use. Each operation is a
message to it; the calling thread blocks on the reply and, while it waits, runs the callbacks
JavaScript calls (the JavaScript thread waits for each callback's result in turn, serving any
calls the callback makes), so Rust -> JavaScript -> Rust -> JavaScript re-entrancy does not
deadlock and the Rust side stays `Send + Sync`. Calls from several Rust threads are served one
at a time, as JavaScript is single-threaded (a call from another thread may run while a callback
is pending, as at an `await`).

**Fails closed** at compile time with the reason: boundary types the boundary cannot express
(`any`, `unknown`, `symbol`, `bigint`, enums, tuples, dictionaries, unions it cannot tell apart
at run time such as `string | number`, built-in objects such as `Date` or `Map`, uninstantiated
generics), function values other than callback arguments (an imported function or class used as
a value, a function returned by JavaScript, a callback with optional or rest parameters), rest
parameters and spread arguments, computed member access (`obj[key]`), `instanceof` with a
package class, compound assignment to a property, re-exporting the package, `import = require`
and side-effect-only imports, and module-level values computed by the package (create them in
a function). Async is not supported yet: a declared `Promise` result fails at compile time, and
a Promise where another value is declared fails at run time.

Interop trades the compiled lane's guarantees for coverage: the package runs unmodified with
JavaScript semantics, but in an interpreter (slower than compiled code), with a C dependency,
copying data at every crossing, and type errors that the compiled lane finds at compile time
surface at run time at the boundary. Compiling from source gives native code with no engine and
no copies, for the subset of JavaScript the compiler supports.

## TypeScript packages compiled from source

`--package-source NAME=DIR` (repeatable) compiles a TypeScript package from its own source
under its own compiler options, whatever the options of the program importing it:

```sh
node bin/ts-to-rust.mjs --project tsconfig.json --package-source @scope/codec=../codec --input entry.ts --output entry.rs
```

`DIR` holds the package's `package.json` (its `name` must be `NAME`) and the `tsconfig.json`
that supplies its options. Each package is a compilation unit of its own (`src/package-units.mjs`):

- The package's program (every file of its tsconfig, its own options plus what lowering needs:
  strict null checks, no implicit `any`, no ambient `types`) must type-check, and its declarations
  must emit. A failure names the package, its tsconfig and the options that matter
  (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `module`, `moduleResolution`).
- The importing program sees the package as a consumer of the published package does: through
  the declaration files emitted from the package's program, at the paths `tsc` would write them,
  checked under the importer's options. An import of `NAME` or `NAME/sub` resolves through the
  package's `exports` (the `types` condition first), else `types`, `typings` or `main`. A file
  belongs to the package whose root contains it however it is reached (the package name,
  tsconfig `paths`, a workspace link or a relative path): such an import resolves to that file's
  declarations, never to the source, and a file in the root that is not one of the package's
  compiled sources fails.
- One lowering pass covers every unit. Each question about a node, type, signature or symbol is
  answered by the checker of the unit that owns it, so the package's files are lowered with the
  types of their own options. A declaration of the surface is the package declaration it was
  emitted from (same source file, same name path), so classes, functions and constants have one
  identity on both sides; records are structural, so the same shape is one Rust struct.
- A package imports only its own files, by relative paths (packages compiled from source do not
  yet import other packages), and the program's input cannot be one of them. Lowering errors in
  a package's files name the package and its options.

Options change what code may be written, not what it does, and the lowering keeps JavaScript's
semantics under either setting. With `exactOptionalPropertyTypes` off an optional field may hold
an explicit `undefined`; a compiled record holds one empty value for a missing field and an
explicit `undefined`, and the only operation that tells them apart, an object spread, is decided
from the whole program's records (see records below). With `noUncheckedIndexedAccess` off an
element or key read is typed as defined, but the compiled read still yields `undefined` past the
end: it is never unwrapped on the strength of its type (using it where a defined value is needed
fails at conversion, and says so), a destructured array element without a default must be a
required tuple element, and a capture group (`m[1]`, `m.groups.name`) stays optional (check it
with `??` or `!`).

## Native source frontend

The standalone Rust graph binary also accepts a checked TypeScript entry without Node:

```sh
cargo build --locked --bin ts-to-rust-graph
target/debug/ts-to-rust-graph --root path/to/project --project tsconfig.json --entry src/entry.ts --output entry.rs
```

Native entry lowering is still narrower than the reference frontend below. It includes
checked numeric/boolean declarations and cross-module calls, plus private module-constant
`TextDecoder` bindings for non-streaming UTF-8 and UTF-16LE/BE with literal BOM and
fatal options. Decoding takes a borrowed byte slice and returns UTF-16 units. Fatal decoding
and its callers use a typed Rust `Result`; unchecked options, escaping decoder values,
streaming and general exceptions fail closed.

The native frontend links supported scalar values through named ESM imports,
`export { name as alias } from './module.js'` and unambiguous `export * from './module.js'`
chains. Explicit exports take precedence, and two paths to the same original binding
count once. Forwarding does not introduce a local binding. Each linked implementation
must be within the checked native subset. Conflicting wildcard origins, missing targets,
default exports, namespace objects, type-only export clauses, initialization effects,
and value cycles fail closed.

Native byte expressions support read-only numeric indexing and contiguous const
destructuring, with strict equality and numeric `??` defaults for missing bytes. Read-only
`Uint8Array.subarray` uses relative byte windows, including omitted bounds. A `DataView`
parameter takes the visible slice only, or construct a view from one byte binding's
`buffer`, `byteOffset` and `byteLength`. Integer reads of 8, 16 and 32 bits check the
window, match default big-endian behavior, and propagate typed range errors. Views cannot
escape through return values; writes, identity and arbitrary backing buffers are unsupported.
Numeric radix literals support exact integers through 2^53. A function body can use
byte lengths, boolean guards, while loops and scoped unlabeled breaks. Local numeric
counters support standalone increment, decrement, addition and subtraction assignments.
Native string length, character access, slicing, prefix/suffix checks, substring search and
unshadowed `String.fromCharCode()` use JavaScript UTF-16 code units. A local string accumulator
supports same-type append. Nested blocks keep their own bindings. Mixed-type coercion,
labeled control flow, value-producing updates and general branches remain outside this
native boundary.

## Reference frontend contract

- Required parameters typed as the built-in `Uint8Array` (also `Uint8Array | Uint8ClampedArray` and `Uint8Array | ArrayBuffer`: compiled code only makes `Uint8Array`s) accept Rust byte slices (`&[u8]`). The compiler supports read-only length, numeric indexing, relative read-only subarray windows, and fixed-position `const` destructuring of a byte binding. Missing bytes compare as JavaScript `undefined` against numeric values or other byte reads, and work with numeric `??` defaults. Inputs are plain byte sequences, without JavaScript subclassing, custom iteration, resizing or detachment. Identity and returning borrowed byte arrays are unsupported.
- Owned typed arrays: `Uint8Array` locals, results and record fields, and `Uint32Array`/`Int32Array` parameters, locals and results are Rust `Vec<u8>`/`Vec<u32>`/`Vec<i32>`. `new Uint8Array(length | numberArray | typedArray)` (a length is ToIndex: negative lengths panic with JavaScript's RangeError message), `Uint8Array.of(a, b, ...)` (also `Uint32Array.of`, `Int32Array.of`; each number converted as the array stores it), `Uint8Array.from(source, mapFn?)` of a number array or typed array (with `mapFn(value, index)` over an array source; each result converted as the typed array stores it), `.length`, `.byteLength`, element reads (`undefined` when out of range), element writes and `x[i] = f(x[i])` with ToUint8/ToUint32/ToInt32 wrapping (writes outside the array are ignored, as in JavaScript), `.set(source, offset?)` (a RangeError panic when the source does not fit), `.fill(value, start?, end?)`, `.slice` (a copy), `.subarray` (a borrowed window), `for...of` and returning are supported. A function that writes into a `Uint8Array` parameter takes `&mut Vec<u8>` and callers pass a local they own. Because a subarray shares memory in JavaScript, a window of an owned array is only allowed when the array does not change afterwards in the function; an argument may read a typed array lent mutably to the same call only through a copy (`f(x, x.slice())`). Owned `Uint8Array`s are also class fields (`private chunks: Uint8Array[] = []`), elements of arrays, Map and dictionary values and tuple elements; an array parameter of them (`readonly Uint8Array[]`) borrows a slice of owned arrays. A value that keeps a borrowed `Uint8Array` parameter (pushing it into a field, storing it in a record) holds a copy, which is unobservable only when no other reference to those bytes survives, so every caller must pass fresh bytes (a `new` or literal, or a call result other than `subarray`, `fill`, `set`, `sort`, `reverse` or `copyWithin`, which return a view of or the receiver itself), or a local at its last use (no later use of it or of a local initialized from it, such as a `DataView` over its buffer, no closure using it, and not inside a loop it outlives); a parameter passed on as it is makes the same demand of its own callers. An optional `Uint8Array` (`data?: Uint8Array`, `Uint8Array | undefined`) is owned and passed by value, like other optional collections. `ArrayBuffer | Uint8Array` is a `Uint8Array`: compiled code has no `ArrayBuffer` values (`bytes.buffer` is only accepted inside the `DataView` idioms), so `x instanceof Uint8Array` of such a value is `true`, `x instanceof ArrayBuffer` is `false`, and the conditional `x instanceof Uint8Array ? x : new Uint8Array(x)` is `x`. `[...bytes]` and `Array.from(bytes)` of a `Uint8Array`, `Uint32Array` or `Int32Array` give a number array. `new TextEncoder().encode(text)` (inline or through a `TextEncoder` constant) returns UTF-8 bytes with lone surrogates replaced by U+FFFD. `new DataView(bytes.buffer)` over an owned `Uint8Array` supports integer reads and writes (`setUint8`...`setInt32`, `setBigUint64`/`setBigInt64`) and float reads and writes (`getFloat32`/`getFloat64`, `setFloat32`/`setFloat64`; a float32 write rounds to nearest, ties to even) of those bytes, through a `const` view or inline; returning such a view returns the bytes. Writing NaN through a float setter panics: V8 writes whatever NaN payload its arithmetic produced, which compiled code cannot reproduce. `bigint` values are `i128`: `BigInt(n)` (a RangeError panic for non-integers), literals, `+ - * / %` (exact; overflow beyond `i128` and division by zero panic), comparisons and `Number(b)`. Operations that panic on a RangeError fail at conversion inside a `try` block with a `catch` clause. Typed arrays over shared buffers (`new Uint8Array(buffer, offset)`), `sort`/`reverse`/`copyWithin` on typed arrays, floating-point DataView writes and aliasing a typed array fail at conversion.
- Built-in `DataView` parameters are borrowed byte slices covering only the view's visible bytes. A checked constructor also accepts the exact idiom `new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)` for one `Uint8Array` binding. Signed/unsigned 8-, 16- and 32-bit integer reads support numeric offsets and little-endian flags (default big endian); out-of-window reads return a typed error. A module with these reads uses a shared `ReadError` for propagated range and strict text decode errors. Arbitrary ArrayBuffer construction, DataView writes over borrowed bytes, floating-point and BigInt reads, and view identity are not supported.
- One-shot built-in `TextDecoder.decode(bytes)` supports replacement and fatal UTF-8, UTF-16LE and UTF-16BE with literal constructor options and optional BOM preservation; its input is a `Uint8Array` parameter, window or owned value (such as `Uint8Array.from(...)`). Construct the decoder inline or bind it at module scope with a private `const`. A function that can throw from fatal decoding, directly or through a checked call, returns Rust `Result<T, TextDecodeError>` unless the module also needs the shared `ReadError` for DataView. Other signatures remain infallible. In a module that throws its own errors, the error is the shared `Error` (a `TypeError`); with a `try` statement in the module, its message names the encoding as in JavaScript. Streaming is unsupported.
- Checked `string` parameters, locals and results use owned Rust `Vec<u16>` (JavaScript UTF-16 code units). String literals, `.length`, `.charCodeAt()`, `.charAt()`, `.slice()`, `String.fromCharCode()`, `String.fromCodePoint()` (a value that is not an integer code point is a RangeError, which panics; inside a `try` block with a `catch` clause it fails at conversion), `Number(text)` (StringToNumber: surrounding white space is ignored, the empty string is 0, `0x`/`0o`/`0b` integers round once to the nearest double, a signed `Infinity`, otherwise a whole decimal literal or NaN; `Number(b)` of a boolean is 0 or 1), `.startsWith(needle, position?)`, `.endsWith(needle, position?)`, `.includes(needle, position?)`, `.indexOf(needle, position?)`, strict equality, concatenation and append preserve individual code units, including unpaired surrogates. Search needles must be strings and positions must be numeric; the default end of `.endsWith()` is the input's length. A direct `text.split(separator).join(joiner?)` is lowered as one UTF-16 transformation with no intermediate array. The separator and any explicit joiner must be strings; the default joiner is a comma. Empty pieces, empty separators and non-overlapping matches follow JavaScript; split limits, regular expressions, optional calls and first-class split arrays remain outside the native lane. The native frontend accepts quoted string literals with fixed-width `\uXXXX` escapes; other escapes, implicit string coercion, regex and other string methods are not yet supported there.
- `text.replace(pattern, fn)` and `replaceAll` with an arrow or function expression as the replacement call it as JavaScript does: every match is found first, then the function runs once per match, in order, with the match, each capture, the match's offset and the whole string (as many leading arguments as it declares; named-group objects are unsupported). The pattern is a regular expression literal or constant, or a string literal (matched literally; `replaceAll('', fn)` visits every code unit boundary). A capture whose group may not take part must be typed `string | undefined`. Non-literal string patterns, function references as replacements and replacement functions that can throw fail at conversion.
- Exported number/boolean constants and named functions or module-level const arrows with explicit parameter and return types. Constant initializers can use checked constants and finite numeric arithmetic, but not calls or initialization effects.
- Local scalar constants and mutable bindings, assignment, standalone prefix and postfix numeric increments and decrements, conditional branches, while loops, C-style `for` loops, unlabelled break/continue, explicit returns, scalar operators, and calls to the module's functions. An increment or decrement must update a mutable numeric local and cannot supply a value to another expression. A `for` initializer declares locals or assigns existing ones, and its update is a comma list of such standalone updates; `continue` still runs the update, as in JavaScript. Generated loops use labels only when the body needs them, so they build with warnings denied.
- JavaScript integer operators `&`, `|`, `^`, `<<`, `>>`, `>>>` and `~`, plus their compound assignments, convert operands with ECMAScript ToInt32 (ToUint32 for the left side of `>>>`), mask shift counts to five bits and return a number. NaN, infinities, fractions, negative zero and values beyond 2^53 match JavaScript bit for bit.
- Arrays (`T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`) of supported value types, including nested arrays and records, use value ownership instead of a JavaScript heap. Parameters borrow a read-only Rust slice (`&[T]`); locals and results own a `Vec<T>`. A function that changes a parameter (with `push`, a keyed write, or by passing it on to such a function) takes `&mut`, found by a fixpoint over the call graph; callers must pass a local. Exported functions copy their inputs in. Supported operations include array literals and spreads, `.length`, element writes `xs[i] = value` (inside the array or just past its end; other indexes would leave holes or set properties, and panic), `push`, `pop` (on a local, or a parameter the function then changes), `slice`, `join` of string, number and boolean arrays, `includes(x)` (SameValueZero: NaN is found, `-0` equals `0`), `indexOf(x)` and `lastIndexOf(x)` (`===`) over arrays of numbers, strings and booleans (without a start index), destructuring, `for (const x of xs)` (also over a `Uint8Array`, and over a string by code point, as are `[...text]` and `Array.from(text)`: a surrogate pair is one element, a lone surrogate its own) and the callback methods `map`, `filter`, `some`, `every`, `find`, `findIndex`, `reduce`, `flatMap` and `forEach`. `sort(compare?)` and `reverse()` change the array in place and return it, so they apply to a fresh array (`[...xs].sort(...)`, a literal or a call result), or, as a statement, to a local array the function owns; sorting a parameter or using the result of sorting a named array fails. Sorting is stable; a comparator is inlined (it may throw and use other locals, but not the array being sorted) and a NaN result counts as zero; without one, elements compare as strings by UTF-16 code units (string, number and boolean arrays only). JavaScript reference identity must never become observable, so aliasing a local array, keeping a copy of a shared array, changing an array while `for...of` iterates it, reassigning an array and returning a borrowed array fail at conversion. A result `a ?? b` of two fresh arrays (literals, call results, copies) is itself fresh.
- `const view = items` names a collection local (or parameter) a second time: reads through either name see the same array, as in JavaScript; changing, storing or returning it through the alias fails at conversion. `const row = TABLE[i]!` copies an array out of module data into a local that cannot change. `Array.from({ length }, (_, index) => ...)` (the element parameter must go unused) and `new Array(length).fill(value)` of numbers, booleans or strings build arrays, also in module data; invalid lengths panic with JavaScript's RangeError. A local may reuse the name of a module function the current function does not call.
- Module data the native lane cannot build exactly (for example `Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32))`, which needs V8's `sin`), and scalar constants computed by calls, are computed at compile time: the compiled modules load in a fresh, deterministic V8 context (only ECMAScript built-ins, without `Math.random`, `Date`, `Intl`, `Promise`, `console`, locale methods or `WebAssembly`, no I/O, a time budget) and the constant's final value becomes a literal: numbers, strings, booleans, `bigint` within `i128`, arrays, tuples, records and typed arrays. Top-level `for`, `for...of`, `while`, `if`, block and expression statements that fill module data (`const T = new Uint32Array(256); for (...) T[i] = ...;`) run there too, and every data constant then takes its value from that run. A constant that is not plain data, or loading that fails, fails at conversion. `const LOCAL = table.TABLE` names other module data. Data initializers may use template strings, regular expression literals and the string methods `replace`, `replaceAll`, `repeat`, `padStart`, `padEnd`, `trim`, `substring` and the like over other data; exported constants are read from the module's exports. The context is a determinism measure, not a security boundary (Node's `vm` module does not isolate untrusted code): compile only sources you trust, as you would when running their build scripts.
- Mutable module state. JavaScript module state is one shared global, so a module-level `let` of a number, boolean, string, record, class handle or optional of these, and a `const` typed array (`const W = new Uint32Array(80)`) that function code writes into, lower to a private `static` cell (`LazyLock<Handle<T>>`, the `Send + Sync` handle of class instances). As with object fields, a lock is held only while one value is read or written: operands, indexes and values are evaluated into temporaries first, so no lock is held across a call or across another access to the same state, and re-entrant code cannot deadlock (`count = count + reset()` reads the old value first, as JavaScript does). Supported: reads (a scalar copy, or one element or the `length` of a typed array), `x = v`, compound assignments, `x++`/`x--` statements, `table[i] = v` with the element type's wrapping, and initial values from the initializer or from top-level code run at compile time. TypeScript's narrowing of such a binding is not trusted (a call may change it). Exported `let` bindings (live bindings), collections held in a `let` (a copy would not be shared), reading a typed array state other than by element or length, in-place methods (`fill`, `set`) and compound element assignments on it, and module initializers that read the state or call a function that may reach it (module data is built lazily, JavaScript builds it at load) fail at conversion.
- `new Map(pairs)` also takes an array of `[key, value]` tuples (for example `new Map(NAMES.map((name) => [name.toLowerCase(), name]))`), including in module data, where `map`, `filter`, `flatMap` and similar array and string methods over other data are allowed. Pairs whose types differ from the Map fail at conversion.
- Tuples. A tuple of one element type (`readonly [number, number]`, also with element names) is an array of that type; a tuple of different element types (`[string, number]`) is a record with fields `_0`, `_1`, ... (immutable, like other records). Tuple literals, `as const` tuples, reads by a literal index of a required element (typed exactly, not optional), and destructuring in declarations and `for (const [a, b] of pairs)` are supported. Optional and rest elements, reads by a computed index of a mixed tuple, `pop` of a tuple and `let` destructuring in `for...of` fail at conversion.
- Index reads of number and string arrays follow `noUncheckedIndexedAccess`: `xs[i]` is a Rust `Option`, present only for an integral in-bounds index (negative zero reads index 0; NaN, fractions and infinities read nothing). Optional values support `??`, `=== undefined` / `!== undefined`, truthiness, and TypeScript flow narrowing: once the checker proves a local declared as `T | undefined` is defined at a use, the compiler unwraps it there. A non-null assertion (`xs[i]!`, `bytes[i]!`) also unwraps; where JavaScript would continue with `undefined`, the native code panics instead. A catch clause could observe that difference, so a non-null assertion inside a `try` block with a `catch` fails at conversion.
- `if`, `while`, `for` and `?:` conditions and the operands of `!`, plus `&&` and `||` when their result is only tested, accept numbers, strings and optional numbers and strings using ECMAScript ToBoolean (zero, negative zero, NaN, the empty string and a missing element are false). As values, `a || b` and `a && b` of two numbers or two strings give the deciding operand (the right side runs only when needed), as in JavaScript. Values never coerce elsewhere: `||` between different types, arithmetic on booleans, and arrays or byte views as conditions are rejected.
- Named and namespace imports of supported values, relative specifiers and project-selected tsconfig paths aliases, plus named and star re-exports. TypeScript resolves them; the compiler checks every direct dependency, including barrels, for unsupported runtime behavior. Type-only declarations are erased normally; namespace objects are not runtime values. Modules may import each other in a cycle: compiled modules have no load order (functions are items and module data is built on first use), so a cycle compiles when no module of it reads a binding of another module of the cycle while it loads, that is, from top-level code, a variable initializer (a function or arrow initializer is not run), a class's `extends` clause or static members, or the module's own functions and classes those mention. Such a read could throw a TDZ `ReferenceError` in JavaScript, depending on which module loads first, and fails at conversion.
- Checked package subpaths and private imports support exact keys, wildcards, and conditional targets. Static CommonJS TypeScript (`.cts`) supports `import = require(...)`, named scalar exports, and `export =` of a local scalar binding. Dependencies must resolve to checked source.
- TypeScript `number` maps to `f64`, including signed zero, infinities and NaN from runtime arithmetic, and the `NaN` and `Infinity` globals (also in module constants; other constant arithmetic must stay finite). Booleans do not coerce into numbers. `Math.PI`, `Math.E` and the other `Math` constants are literals. Supported built-in math functions are `abs`, `ceil`, `floor`, `sqrt`, `trunc`, JavaScript-compatible `round` and `sign` (which keeps the sign of zero), plus variadic `min` and `max` with JavaScript NaN and signed-zero behavior, also over a spread number array (`Math.min(...xs)`, `Infinity` when it is empty). `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10` and variadic `hypot` give V8's results bit for bit: the embedded `__tsr_math_ops` runtime ports V8 13.6's fdlibm code (`src/base/ieee754.cc`, including its `exp(1) === Math.E` special case) and its `Math.hypot` builtin (infinities before NaN, then a compensated sum of squares scaled by the largest magnitude); only the functions a program calls are emitted. `Math.random()` is V8's xorshift128+ generator with its 53-bit conversion to a double in [0, 1); its seed comes from the standard library's randomly keyed hasher and the clock, once per thread, so the sequence differs from Node's as it does between Node runs (module data that calls it at load time still fails at conversion). `cbrt`, `imul`, `fround` and `clz32` are not supported yet. The `**` operator, `**=` on a number local and `Math.pow` follow V8: a NaN exponent, and an infinite exponent of a base of magnitude 1, give NaN, an exponent of 2 multiplies, an exponent of 0.5 is `Math.sqrt(x + 0)` (`Infinity` for `-Infinity`), and other exponents call the C library's `pow`, as V8 itself does (its `use_std_math_pow` default). Such results can differ between C libraries, and so between platforms, in the last bit, in V8 as in the compiled code. Operations with equal operands such as `x / x` and `x === x` stay as written (they test for NaN) and still pass Clippy. Strings compare with `<`, `<=`, `>` and `>=` by UTF-16 code units.
- The official TypeScript compiler API parses and type-checks the input and its imports. It never evaluates them. The front end lowers supported constructs to a versioned typed intermediate representation. A Rust backend validates the representation and emits source. Unsupported constructs fail without generating stubs.
- Interfaces, type aliases, inferred object types and intersections of them (`Entry & { category: Id }`), the library's `Partial`, `Required`, `Readonly`, `Pick` and `Omit` of them with supported fields become Rust structs (records), including optional fields, object literals, shorthand properties and object spreads (also conditional `...(c ? {a} : {})`). A record field that may be empty is one Rust `Option` for both a missing field and an explicit `undefined`; a spread copies an explicit `undefined` and skips a missing field, so every record the program creates (in any module or package unit, and module data computed at compile time) records which of the two each optional field may be, and a spread of an optional property keeps the earlier value when the field is never an explicit `undefined`, copies it when it is never missing, and fails at conversion when it may be either. A required property (`a: T | undefined`) is always present, and its spread copies it. Records are immutable values; sharing that would make object identity observable fails at conversion. A field named by a Rust keyword (`type`, `self`) is the struct field `type_`. `const { a, b: c } = record` destructures fields. A `const` local bound to an array or typed array read from a record (`const xs = r.xs`, `const { xs } = r`) owns a copy: neither the record nor the local may change, so the copy cannot be told apart from the shared array, and changing the local (`push`, element writes, `sort`, `fill`, passing it to a function that changes it) fails at conversion; `let` destructuring of a collection field fails. `Record<string, T>` dictionaries keep JavaScript property order (array-index keys ascending, then insertion order); `Record<number, T>` (and `{ [key: number]: T }`) is the same dictionary, read and written with the number converted to a property name as JavaScript does (`d[-0]` is `d['0']`, `d[0.1 + 0.2]` is `d['0.30000000000000004']`, numeric literal keys such as `0x10` are `'16'`); reading an inherited `Object.prototype` name panics. `Object.create(null)` typed as a dictionary is an empty one. `Record<K, V>` (also `Readonly<...>`) keyed by a union of string literals whose keys or values a struct cannot hold (`'SHA-1'`, function values) is a dictionary in which every key of the union is present: reading it by a key of the union gives the value itself, and module data can hold such tables of `fn` pointers (`TABLE[name](data)`). Module data may spread dictionaries (`{ ...CORE, ...EXTENDED }`); it is computed at compile time. `Object.hasOwn(dict, key)` tests for an own key; `key in dict` also finds the names every object inherits from `Object.prototype`.
- Unions of primitive kinds (`number | string`, `number | boolean`, `boolean | string`, all three, each also optional) are Rust enums: `typeof` narrows them exactly, `===` compares kind and value as JavaScript does (`1 !== '1'`, `NaN !== NaN`), and `String()`, template literals and truthiness follow the member held.
- A module that only declares, imports and re-exports types (interfaces, type aliases, `export type { ... }`) has no run-time part: TypeScript erases it, and it compiles to an empty Rust module. Any other module must export at least one supported item.
- `record[key]` where the key's type is a union of the record's field names (`TABLE[key]` with `key: keyof typeof TABLE` over an `as const` object) reads the field the key names; the record and the key must be pure reads.
- Discriminated unions (told apart by a string, number or boolean literal property, such as `ok: true` / `ok: false`) and `switch` statements (without fall-through), template literals, number-to-string conversions, and the string methods `trim`, `trimStart`, `trimEnd`, `toUpperCase`, `toLowerCase`, `substring`, `padStart`, `padEnd`, `repeat`, `lastIndexOf` and `split`.
- Regular expression literals, `new RegExp('source', 'flags')` with string literal arguments (the same pattern), and `const` bindings of them (also read through a module namespace import, `ns.RE.test(s)`), compile to a backtracking matcher over UTF-16 that follows ECMAScript semantics, including flags, Unicode property escapes, case-insensitive matching, named groups and lookbehind. Matching has no backtracking budget, so a catastrophic pattern runs as long as it does in JavaScript. A `split` that would put an undefined capture into the result panics. A match destructures into plain names (`const [all, a, b] = match`, `for (const [, hex] of text.matchAll(re))`): the whole match is a string and each capture is `undefined` when its group did not take part, so a capture's binding must admit `undefined`.
- Target assumption for host feature detection: compiled code runs without a JavaScript host, so `globalThis` holds only the ECMAScript built-ins. `typeof globalThis` is `'object'`, and `typeof globalThis.crypto` (any global that is not an ECMAScript built-in, such as `process`, `window`, `document`, `fetch` or `Blob`), or an optional chain from it (`typeof globalThis.crypto?.subtle`), is `'undefined'`, so such checks fold to constants and the host branch is removed. This differs from Node and browsers, which have those globals: code that would use them takes its fallback path. A read that would throw (`globalThis.crypto.subtle` without `?.`) is not folded.
- Optional chains (`a?.b.c`, `a?.[i]`, `a?.m()`) test their base once. `String(x)` of an optional string, number or boolean gives `"undefined"` when the value is missing.
- `T | null` and `T | undefined` are a Rust `Option<T>` (the checked type says which empty value `None` is). `T | null | undefined` (a number, string, boolean or class instance) is `Option<Option<T>>`, which keeps them apart: `None` is `undefined` and `Some(None)` is `null`. Values of `T`, `T | null`, `T | undefined`, `null` and `undefined` flow into it (parameters, locals, results, fields); `=== null`, `=== undefined`, `== null` (either), their negations, `===` with another value (also `null` against `undefined`, which differ), truthiness, `typeof` (`"object"` for `null`), `String(x)` and `+` (`"null"` or `"undefined"`), and non-null assertions follow JavaScript. Where TypeScript narrows such a value (after `if (x === null) return;`, a local or field read is `T | undefined`), the read is the narrower value. `x !== null` of a value TypeScript already proved defined is constant. Arrays and other collections of these values are unsupported.
- Generic functions and functions with `unknown` parameters are compiled once per distinct set of argument types used in the module. Calls may give explicit type arguments (`brand<Twips>(n)`). A branded primitive (`number & { readonly [brand]: 'twips' }`, with no methods in the object part) is the primitive itself, and ambient `declare const` statements (such as a `unique symbol` brand key) are skipped: they have no run-time value. `typeof` tests on such parameters, and conditions that fold to constants, remove dead branches. Exported generic functions are not exposed.
- `throw new Error(message)` and the other built-in error constructors make the function return Rust `Result<T, Error>`, where the error's `Display` matches `Error.prototype.toString`. Callers propagate the error with `?`. Module-level data that calls a fallible function panics on error, and data is initialized lazily on first use. A `RangeError` from a built-in operation (such as `repeat` with a negative count) panics, unless the module has a `try` statement (see below). Classes extending `Error` can be thrown too (see below). Throwing other values is not supported.
- `try`/`catch`/`finally` (also `catch` without a binding and `try`/`finally`), nested, in loops, closures, callbacks and methods, follow JavaScript completion semantics. A `try` block is a labeled Rust block: a failing call or `throw` inside it leaves the block with the error (through the `__tsr_catch!` macro in place of `?`), and the catch clause runs on it. Without `finally`, `return`, `break` and `continue` leave the block directly; with one, they record a completion, the `finally` block runs, and the completion is replayed after it, while a `return`, `throw`, `break` or `continue` in the `finally` block overrides it. A function whose every failure is caught no longer returns `Result`: fallibility is computed per `try` block in the same fixpoint as functions and closures. The catch binding (`unknown` or `any`) supports `e.message`, `e.name`, `String(e)`, template and `+` conversion (`Error.prototype.toString`), assertions to `Error` such as `(e as Error).message`, `e instanceof Error` (always true: only errors can be thrown), `e instanceof TypeError` and the other built-in error constructors, `e instanceof C` for classes extending `Error` (narrowing `e` to the thrown object, so its fields and methods can be used), and `throw e`, which rethrows the same error. Name and message are read from the thrown object, so changes after the throw are seen. In a module with a `try` statement, built-in RangeErrors are errors instead of panics, so they can be caught: `repeat` with a negative or infinite count or a result longer than JavaScript strings can be, and `padStart`/`padEnd` beyond that length (a literal count or length proved to be in range stays infallible); `DataView` range errors and fatal `TextDecoder` errors are catchable too, with JavaScript's names and messages. Other uses of the catch binding (other properties, passing or storing it, comparing it), destructuring it, `{ cause }` options, `String(e)` when an error class overrides `toString`, and non-null assertions inside a `try` block with a `catch` fail at conversion.
- Functions may return nothing (`void`), fall off the end when their result type includes `undefined`, and appear as call statements. A function typed `never` (it always throws, or loops forever) returns `Result<Infallible, _>` (`!` when it cannot throw); a call of it diverges (`match fail(...)? {}`), so it ends the path it is on, as TypeScript's control flow analysis assumes (`if (!x) fail('missing'); use(x);`), and stands for a value of any type (`values[i] ?? fail('missing')`, `cond ? v : fail('bad')`).
- A parameter or local typed `undefined` alone is Rust's `()`: nothing is stored, and reads are `undefined`. A value typed `null` alone (a record field only ever `null`) is `()` too and reads `null`; a trailing `undefined`-only parameter may be omitted. Testing a function value is `true`, testing an `undefined`-only or `null`-only value is `false`. A local that code decided away never reads is bound to `_`.
- A parameter the body assigns (`namespace = namespace || null;`, `count += 1`) is copied into a mutable local, as JavaScript parameters are locals.
- `a || b` where `a` is a pure read that may be empty (`T | undefined`, `T | null | undefined`) gives `a` when it is truthy, else `b`, converted to the expression's checked type (`options || {}`); `a && b` of a pure optional object read gives `b` when `a` is set, else `a`'s empty value. `a && f();` and `a || f();` as statements are `if`s. `(test && 'text') || ... || fallback` chains of non-empty string literals choose between the literals.
- `==` and `!=` between a number, string or boolean and a value of the same kind or an empty one are `===` and `!==` (no conversion applies).
- `for (const key in dict)` visits the keys present when the loop starts, in JavaScript's order, skipping a key deleted before the loop reaches it. `index in list` of an array-like class tests its index storage.
- `symbol` values are ids from a counter, compared by identity: `Symbol()` (no description or a string literal one; a module constant is created once), `===`, `typeof` (`"symbol"`). Descriptions, conversions, `Symbol.for` and well-known symbols are unsupported.
- `let x: T;` without an initializer declares a number, boolean, string or record local that TypeScript proves is assigned before it is read (a Rust `let mut x: T;`); when `T` admits `undefined` it starts as `undefined`. Collections and function values still need an initializer.
- Rest parameters (`function add(...values: number[])`) of module functions, methods and constructors take a borrowed slice: each call gathers its remaining arguments, including spread arrays (`add(1, ...xs)`), into a fresh array. A function with a rest parameter cannot be used as a value, and one that changes its rest parameter fails at conversion.
- Function values. A parameter of a function type `(a: A) => R` takes `&mut dyn FnMut(A') -> R`, where `A'` is how a function parameter of type `A` is passed (slices and references for composites) and the result is owned; an optional one (`f?: ...`) takes an `Option` of it and supports `f?.(x)`, `if (f) f(x)` and `f?.(x) ?? d`. A function-typed parameter can also have a default (`round: (n: number) => number = Math.round`): a module function that cannot throw, a built-in `Math` function of one number (wrapped in a closure), or an arrow function that uses no parameters or locals; callers then pass an `Option`, and the parameter cannot also take throwing functions. Arguments can be arrow or anonymous function expressions (lowered to Rust closures that capture locals by reference, `FnMut` when they change them; missing trailing parameters are ignored), module functions with exactly the parameter's signature, or function values in scope (passed on with a reborrow). `const f = (x: number) => ...` and nested `function f() {}` declarations become local closures; module data can hold arrays and `Record<string, F>` dictionaries of module functions and non-capturing arrows as Rust `fn` pointers, called as `TABLE[i]!(x)`. A closure or function-typed parameter that can throw returns `Result`, found by a fixpoint over the module; a `throw` in a closure leaves the closure. JavaScript sharing stays unobservable: while a closure can still be called (up to its last use, or the end of a loop that calls it), the locals it changes cannot be used elsewhere and the locals it reads cannot change, including through the call's other arguments. A module function that changes an array parameter can be passed as a function value too: the function type's parameter becomes `&mut` (`&mut dyn FnMut(&mut Vec<f64>, &[f64])`) for every function passed as that type (found with the parameter fixpoint), and callers of the value lend a local they own; closures cannot take such parameters. A function can return a function value that captures nothing (a module function, a non-capturing arrow, or one read from such a table; optionally `undefined`) as a Rust `fn` pointer, called directly (`pick(flag)(x)`) or with `?.()`.

  Owned function values are `Arc<dyn Fn(..) -> Result<R, Error> + Send + Sync>` (behind a `__TsrFnN` type alias per signature; calling one may fail, so its callers return `Result`). They are used where a borrowed closure cannot be: class fields and record fields of function type (`assign: (a: A) => R`, `onError?: (m: string) => void`), interface members declared as methods (`pair(index: number): FcLcb`; an object literal or a class instance implementing the interface is a record of function values, an instance's members calling its methods on the shared object), function parameters the body stores, returns or captures in a value, functions returning a closure that captures their parameters or locals, and local closures used as values. Arrows, function expressions and module functions become owned values when stored or returned; `a || b` and `c ? f : g` of function values are owned when either side is. An owned value is lent to a function-typed parameter (`twice(q.assign, 1)` wraps it in a closure), called as `this.assign(x)`, `f(x)`, `f?.(x)` or `(f || g)(x)`, and `typeof f === 'function'` tests whether an optional one is set. An owned closure holds its captures: a local it changes, or one assigned after it is made, is a shared cell (`Cell<T>`, an `Arc<Mutex<T>>`) that the function and every closure read and write in place (the cell is locked only for one read or write, never across a call), so a returned arrow can keep counting (`let count = 0; return () => ++count;`); a local closure that changes a local read between its calls, or reads one changed while it can be called, shares a cell the same way. Numbers, strings, booleans, class instances and optional ones can be cells; a shared collection, record or byte array, and collections or records changed in place after an owned closure captures them, fail at conversion. `===` on owned function values (each use of a module function as a value would be a new allocation), owned function types that take function values or change a parameter in place, owned closures using `this`, and capturing a borrowed function value fail at conversion. Storing a capturing closure in an array or map, recursion of local closures, `this` in borrowed closures other than arrows in methods, `arguments`, closure parameters with defaults, rest or destructuring, generic functions as values, and throwing functions in module data fail at conversion.
- `Date` objects have identity and a mutable time value, so a `Date` is a shared `Arc<RwLock<f64>>` handle (`Send + Sync`) wherever it appears (locals, parameters, results, record and class fields, array elements): copying it aliases the object and `===` compares identity. The embedded `__tsr_date` runtime follows V8: `new Date()`, `new Date(ms)` (TimeClip: NaN beyond ±8.64e15, the integral part otherwise), `new Date(date)` (a new object with the same time), `new Date(text)`, `Date.now()` (the host clock), `Date.UTC(...)` (V8's MakeDay/MakeTime, including years 0-99 meaning 1900-1999 and its year and month range limits), `getTime()`/`valueOf()`, the `getUTC*` getters, `setTime` and the `setUTC*` setters (with their optional arguments and NaN rules), `toISOString()` (extended `±YYYYYY` years; an invalid date is a RangeError, a panic here) and `<`, `<=`, `>`, `>=` of Dates (the right operand must be free of side effects, since JavaScript reads both time values after evaluating both sides). `Date.parse` and `new Date(text)` read the ISO Date Time String Format exactly as V8's ES5 parser does (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `±YYYYYY`, `T` or `t`, `HH:mm`, seconds, any number of fraction digits of which V8 keeps the first three significant ones, `24:00`, `Z`, `±HH:mm` and `±HHmm`); a malformed time or offset is NaN. A date-time without an offset is local time, and other strings go to V8's legacy parser, so both panic at run time rather than guess. Local time needs the host time zone, which the compiled code does not read: `new Date(y, m, ...)`, `Date()`, the local getters and setters (`getHours`, `setFullYear`, ...), `getTimezoneOffset`, `toString`, `toUTCString`, `toJSON` and the locale methods fail at conversion; use `Date.UTC` and the UTC methods. Dates as module constants, string conversions and truthiness tests of a `Date` (always true) are not supported yet.
- `Map<K, V>`, `ReadonlyMap`, `Set<K>` and `ReadonlySet` with number, string or boolean keys (any supported value type) use the embedded `__tsr_map` runtime: hashed, insertion-ordered, SameValueZero keys (NaN is one key, `-0` is stored as `+0`); re-setting a key keeps its position and delete-then-add moves it to the end. Supported: `new Map()`, `new Map([[k, v], ...])`, `new Map(map)`, `new Set()`, `new Set(iterable)`, `get`, `has`, `size`, `set`/`add` (statements, chainable), `delete`, `clear`, `for (const [k, v] of map)`, `keys()`/`values()`/`entries()` loops, `for (const v of set)`, `forEach`, and `[...x]` or `Array.from(x)` of arrays, Sets and Map keys or values (array spreads such as `[a, ...xs]` work generally). The grouping idiom `const list = m.get(k) ?? []; list.push(x); m.set(k, list);` (also with `new Map()` or `new Set()` as the fallback) changes a copy that the set stores back; it is accepted only when `m` is a local, `k` is a `const` name or a property chain on one, and the statements in between use `list` only through its members and `for...of`, mention neither `m` nor any other function, write no property and cannot leave early, and `list` is not used after the set, so nothing can observe that JavaScript changed the stored array itself. Like arrays, a local owns its collection, parameters borrow it (`&mut` when the function changes it) and module-level collections are read-only data. Changing a collection while it is iterated, object keys (reference identity), [key, value] tuples outside `for...of`, iterator objects, changing a Map or Set read out of another value, and `WeakMap`/`WeakSet` fail at conversion.
- Classes. Instances are objects with JavaScript identity: every class of one hierarchy has the Rust type of its root, `Root = Handle<RootTsrObject>`, a shared `Arc<RwLock<..>>` handle that is `Send + Sync`. Copying a handle aliases the object (as in JavaScript), so instances can be locals, parameters, results, record fields, array elements and Map values, and `===` compares identity. The object is an enum with one variant per concrete class holding the fields of its whole chain. Supported: fields with initializers, optional, `readonly`, `#private`, `private` and `protected` fields, parameter properties, constructors, methods, getters and setters, static fields (lazily initialized shared cells) and static methods, abstract classes and methods, abstract `readonly` properties (an abstract getter: each concrete subclass implements it with `get`; a subclass field of that name fails), `extends` with `super(...)` and `super.method()`, overriding with dynamic dispatch through base-typed handles (closed-world: a dispatcher function tests the object's class, deepest override first), `instanceof` across the hierarchy, `this` in methods, accessors, constructors and arrow functions inside them, `object.n++` (and `--`, prefix or postfix) of a number field as a value, and `new C(args)`. Methods are module functions taking `this: &Root`. A lock is held only while a field is read, written or changed in place: arguments and values are evaluated into temporaries first, so no lock is held across a call and re-entrant methods cannot deadlock. Constructors build the fields of the whole chain as locals (base constructor bodies run inline, as `super(...)` does) and create the object at the end, or before the first statement of the class's own constructor that uses `this` other than to read and assign fields; that needs every field assigned first. Reading an array, dictionary, Map or Set held in a field copies it, so a read that the surrounding statement (a whole `for...of`, or a callback) may change in place, and storing or returning such a read (JavaScript would share it), fail at conversion. A read consumed at once by an element read or by `join`, `slice`, `indexOf`, `lastIndexOf`, `includes` or `at` only needs its index or arguments not to change the field. A method returning an array field (`guides(): string[] { return this.lines; }`) returns a copy when the sharing cannot be observed: the class is not exported and has no base or subclass, its instances are only receivers, arguments of compiled functions and `const` locals holding a `new` object (never stored, returned or aliased), and every call is the last use of such a local in its function, outside closures and outside any loop that does not also create it. Classes extending `Error` share a root holding `name` (`"Error"` unless the class sets it) and `message`; `throw new MyError(...)` returns an `Err` whose `Display` matches `toString`, and the error carries the thrown object (`error.value`, an `Arc<dyn Any + Send + Sync>`) for a future `catch`. TypeScript's narrowing of an optional field (`if (this.x !== undefined) use(this.x)`) is trusted: if a call in between resets the field, the read panics where JavaScript would continue with `undefined`. Reference cycles between objects (such as parent pointers) are not collected yet and leak until a cycle collector lands; `Handle::downgrade` is the hook for weak back-references. Class expressions, decorators, generic classes, mixins and `extends` of other values, subclassing built-ins other than `Error`, index signatures other than one numeric `[index: number]: T | undefined` per hierarchy (stored as a dictionary keyed by the index converted to a property name, read and written with `object[i]`), computed member names and other computed member access, static blocks, `accessor` and `declare` fields, overloads, methods used as values, `this` in static methods, `super.property`, fields redeclared in subclasses (other than `Error`'s `name` and `message`), `return` in constructors, a base constructor using `this` other than for its fields, and methods changing collection parameters in place fail at conversion.
- There is no support yet for `WeakMap`/`WeakSet`, async generators and `for await` (see Async functions and promises), labelled loop control, default imports or exports, namespace re-export objects, cycles of modules that read each other while loading, JavaScript packages beyond the patterns described above (`@xmldom/xmldom`'s `DOMParser` does not compile yet; it runs through interop mode), dynamic module loading, other DOM/Node APIs or I/O. Unsupported TypeScript fails at conversion. Native performance depends on the workload and has not been benchmarked.

Tests compile emitted Rust and compare its behavior across signal quantization, finance and eligibility rules, including exhaustive two-byte prefixes, floating-point boundaries and rejected coercions. They also check deterministic output and reject unsupported input without replacing a valid artifact.

## Async functions and promises

Async functions, async methods and async arrows passed as callbacks compile to Rust, with the
exact job ordering of Node.js. The runtime (`native/src/async_runtime.rs`, embedded in the
generated module as `__tsr_async` when a program uses promises) is std-only:

- **Event loop.** A thread-local loop with a microtask queue (promise jobs, `queueMicrotask`) and
  a timer queue (`setTimeout`). It runs every microtask before the next timer, as Node.js does.
- **Promises.** `Promise<T>` is an `Arc<Mutex<..>>` handle (`Send + Sync`, `T: Clone + Send`)
  with JavaScript's states (pending, fulfilled, rejected), reaction lists and spec'd resolution:
  `await` of a native promise takes one job, resolving a promise with another promise takes two
  more (NewPromiseResolveThenableJob, then the `then`), and `Promise.resolve(p)` returns `p`.
- **Async functions** are functions returning a promise whose body is a Rust `async` block. It is
  polled at once, so it runs synchronously up to its first `await`, as JavaScript does; each
  `await` resumes it from a reaction job of the awaited promise. A `throw` (or a failing call)
  rejects its promise; `try`/`catch`/`finally` work across `await`. A body that returns
  promises adopts them (`return other()`), with the spec's ticks.
- **Running a program.** An exported function returning a promise is emitted privately; its
  public name is a synchronous wrapper, `pub fn f(..) -> Result<T, Error>`, that calls it and
  runs the event loop until no job or timer is left (as Node.js does before it exits), then
  returns how the promise settled. Exported async methods are wrapped the same way. Promise jobs
  only run inside such a run: an async call from code that no wrapper runs panics when it first
  needs the loop. Runs are per thread and cannot nest, so a host can run independent programs on
  separate threads.
- **Timers.** Delays use a virtual clock: when only timers are left, the clock jumps to the
  earliest one. Timers run in (due time, creation order) order, with Node's delay coercion
  (anything outside 1..2^31-1 ms becomes 1), so programs are deterministic and never sleep. Host
  operations (a later milestone) can complete as further macrotasks on this loop.
- **Unhandled rejections and uncaught errors** end the program as Node.js's default does: a
  promise rejected without a handler after the microtasks drain panics with
  `Uncaught (in promise) <error>`, and a `setTimeout` or `queueMicrotask` callback that throws
  panics with `Uncaught <error>`. A panic in async code (a failed non-null assertion and the like)
  also ends the program rather than rejecting.
- **Built-ins.** `new Promise((resolve, reject) => ..)` (the executor runs at once; a throw in it
  rejects), `Promise.resolve`/`Promise.reject`, `.then`/`.catch`/`.finally`,
  `Promise.all` (over arrays, `map` results and tuples of different types), `Promise.race`,
  `Promise.any` (rejecting with `AggregateError: All promises were rejected`),
  `queueMicrotask` and `setTimeout(callback, delay)` as statements. Rejection reasons are
  `new Error(..)` (and the other built-in errors), caught errors and objects of classes extending
  `Error`; a rejection callback's parameter is a caught error.
- **Captures.** Async arrows and promise callbacks run later, so they own copies of the locals
  they use. That is exact only when nothing changes those locals: capturing a local that is
  assigned or changed in place anywhere in the function, a function value, or borrowed bytes
  fails at conversion. An async call copies an array, dictionary, Map, Set or record argument,
  so it must be fresh, module data or a local nothing changes (not a field read, or a parameter
  of a synchronous function); an awaited collection cannot change in place; an async function
  cannot change a parameter in place.

Unsupported, failing at conversion: async generators and `for await`; awaiting, returning or
resolving with thenables that are not native promises; `Promise.allSettled`; async function
values other than callbacks; `setInterval`, `clearTimeout`, `setImmediate` and
`process.nextTick`; and everything that needs the host platform layer (`fetch`, workers,
`DecompressionStream`/`CompressionStream`, `crypto.subtle`, streams and the like), which is a
later milestone.

## How to extend it

Add checked source constructs to the front end and lower them to an explicit Rust representation. Keep TypeScript module resolution and the Rust backend separate from the build tools that call them. Before supporting a new construct, add cross-language tests for normal results and boundary behavior. Major next steps are richer cross-module types, value types and collections, then ownership-aware records and string semantics. Platform APIs and dynamic JavaScript behavior need explicit, documented support rather than guessed mappings.

### Project-wide audit

Run the native emitter on every supported implementation in one or more TypeScript projects.
The audit does not generate or publish a Rust crate, even when it passes.

```sh
node bin/ts-to-rust.mjs project --project tsconfig.json --project packages/tools/tsconfig.json \
  --root . --inventory tracked-sources.json --report audit.json --emitter target/debug/ts-to-rust-emit
```

Use normal TypeScript configurations and project references. For repo-wide coverage, repeat
`--project` for independent configurations and provide a JSON array of repo-relative tracked
source paths via `--inventory`. With no inventory, the audit checks for unconfigured source
files under the selected project directories outside standard dependency and generated-output
directories. An inventory source absent from every configured closure blocks the audit; existing
orphan sources are also attempted using fallback settings to expose additional diagnostics.

The versioned report contains project roots and references, all audited sources with their
outcomes, resolved and unresolved dependency edges, and TypeScript diagnostics. A source can
have separate records for multiple configurations; a failure in any configuration blocks.
Fallback records use a null project. Declaration-only files are recorded without Rust output;
runtime edges that only resolve to declarations, non-static edges, unresolved dependencies,
conversion errors, and emitter errors block the audit.

Exit status 0 means the audit passed for the supplied graph. Exit status 1 means the audit
was blocked or an operational error occurred. Require a fresh report with `mode: "audit"` and
`status: "passed"`; neither status claims the emitted modules form a Cargo crate.
