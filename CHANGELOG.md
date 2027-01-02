# Changelog

All notable changes to ts-to-rust are listed here. Each release has a `## X.Y.Z` section; the
release workflow uses it as the GitHub release notes.

## 0.1.180

- Keep runtime functions a range ends with, and drop the block around a copy after another block (aa2f6720)
- Write copies as one literal, leave out unused helpers, and fix unions whose Rust did not compile (03178374)
- Give each value a guard asks for a name of its own, and take keys from written lists at their word (a482307e)
- Share what a spread copies only where the new object changes it, and leave functions in tables as values (e1fe9f2f)
- Read elements at whole numbers by index, and join unions for object rest only where nothing else converts them (ef7ffa33)
- Take number keys and always-empty types everywhere, type empty arrays by their siblings, and keep arrays another name still reads (816a2db1)
- Share the collections of spread objects of other types, group by unions, and print objects without a prototype (fd6fed9f)
- Write optional, defaulted and reassigned string unions as enums, and end a covered switch without a fallback (fa35f3c9)
- Make index signatures with named properties dictionaries, and take dictionaries apart with computed keys and defaults (61099e5d)
- Take keys that are no identifiers in object types, give JSON.stringify dictionaries with declared keys, and keep null in Object.entries (b194dc0c)
- Write unions of strings and string enums as Rust enums where nothing else can reach them (0340b58e)
- Write unions a boolean tells apart as Rust enums (a09c3101)
- Write unions a string tells apart as Rust enums, narrow them in filter and find, and keep their comments (567626f5)
- Compare a switch's property in place, write known powers plainly, and fill nested dictionaries (c5e9f48b)

Built from main commit aa2f6720c6fc771367de5dcbcb4ba751d814eb48.

## Unreleased

- A property that is `null` counts as there again. `'email' in user`, `Object.hasOwn`, `Object.keys` and `Object.entries` left out a
  `T | null` property holding `null` since 2027-01-01; `users[0]?.email` gave `undefined` for it, and a `null` property of only some
  members of a union could pick the wrong member. Such objects can now be printed and given to `JSON.stringify` too.
- `filter`, `find` and type guards narrow a union of object types to some of its members: `shapes.filter(s => s.kind !== 'circle')`.
- `Object.entries` and `Object.values` give `null` for a `T | null` property holding it where another property is optional; they gave `undefined`.
- Spreads and object rest into an object of another type (`const copy: Noted = { ...item }`) share the arrays, maps and dictionaries of what
  they copy where the program changes them. The new object had copies of its own, so a change through one did not show in the other.
- The console shows objects without a prototype as Node.js does (`[Object: null prototype] { a: [ 1 ] }`: `Object.groupBy`, `Object.create(null)`,
  `match.groups`), and no longer shows `note: undefined` for a property an object does not have and its type does not declare.
- `Object.groupBy` by a union of strings converts, and the groups of it and of `Map.groupBy` can be changed. So do `const { type, ...rest } = event` and
  `for (const key in event)` of a union of objects, and the console output of values that are always `null`.
- Number keys work wherever dictionaries do (`byId[10] = name` of a module constant or a field, `10 in byId`), and `never[]` and `Record<string, never>`
  are types. In `[{ next: [2] }, { next: [] }]` the empty array gets the type of the one beside it.
- An array put in an object while another name for it is still read (`console.log(list, size(), JSON.stringify({ list }))`) no longer gives Rust that does not compile.
- Elements that TypeScript says are there (`table[round]!`, `words[(i - 3) & 7]!`) are read as `table[round as usize]` wherever the index is a whole number.
- `JSON.stringify([item, [item]])` beside a function that copies such an item (`{ ...item, name }`) converts; it ended in an internal error.
- A type with an unused function that takes `unknown` (`onError?: (cause: unknown) => Error`) no longer gives Rust that does not compile.
- A key from a list written in the program (`for (const key of ['size', 'bold'] as const)`) is no longer tested against the names of its type,
  and a key such a list got through an assertion (`(KEYS as unknown as string[]).push('id')`) stops the program; it read as `undefined`.
- Object types with keys that are no identifiers (`{ 'started-time': string; n: number }`) convert; their Rust field is `started_time`.
  `JSON.stringify` takes objects such as `Record<'up' | 'down', string[]>`.
- An index signature with named properties of the same type (`{ [key: string]: number; total: number }`, also as an intersection) is a
  dictionary, and patterns take dictionaries apart: `const { [item.id]: gone, ...rest } = state.items`.
- The generated Rust is easier to read and to go on working in:
  - The comments of the TypeScript are kept. `/** */` documentation of functions, types and fields becomes `///`
    documentation, with its tags as a list; other comments stand before the statement they stood at. Comments for
    JavaScript tools (`eslint-disable`, `@ts-expect-error`) are left out.
  - Text is written as text, `js!("unknown SKU ")`, instead of a list of numbers. The compiler works the UTF-16 out, so
    nothing is added to what the program does when it runs.
  - A copy with changed fields is one literal, `Run { bold: run.bold, text: f(run) }`, with the fields in the order JavaScript reads them. What it
    copied was in a local of its own for each field, one block in the other.
  - Runtime functions and constants that nothing uses are left out.
  - Templates and `+` of strings are `join_text!(js!("unknown SKU "), sku)`, and throwing an instance of an error class is one call.
  - Each TypeScript file has its Rust file. `orders.rs` holds what the entry declares, `orders/stock/item.rs` what
    `stock/item.ts` does, and `orders/runtime/*.rs` what the program needs of JavaScript. `orders.rs` names the others, so a
    crate still declares `mod orders;` and nothing else. `--single-file` writes one file as before. A file there that no
    conversion wrote is never replaced. `ts-to-rust batch` always writes one file for each input.
  - Functions and constants keep their names (`total`, not `__tsr_m3_total`) where nothing else has the name, and locals the
    compiler adds are plain too (`item_3`). Rust code that used such a `__tsr_m` name, which was never documented, has to change.
  - `rustfmt` sets the lines of what is written, under the project's own `rustfmt.toml`, where it is installed. `--no-format`
    leaves that out.
  - Parentheses that change nothing are left out: `p.x >= r.x && p.x <= r.x + r.width`.
  - An `if` that is all an `else` has is `else if`, `Math.max(a, b)` is a call of one `max([a, b])` instead of its whole
    comparison each time, and numbers such as `0.5` and `1e-9` lose their type too where something else gives it.
  - Fields of objects are read and written by methods, `item.quantity()` and `item.set_quantity(2.0)`, instead of a closure
    that takes the object's lock. Shared arrays have `at`, `item`, `len`, `is_empty` and `push`. The field that holds what a
    shared array is made of is now `items`, and that of a shared dictionary, `Map` or `Set` is `entries`: Rust code that used
    the old accessor has to change.
  - Callbacks of `map`, `filter`, `some`, `reduce` and others are iterator chains, and a callback that may throw collects into
    a `Result`. Loops that count are `for i in 0..n` and `(0..n).rev()` where their end stays the same.
  - `items.length === 0` is `items.is_empty()`, `items[0]!` is `items[0]`, and constructors make the object in one expression
    where each field gets one value. `Math.round` is one call.
  - An array several variables share is made with `SharedArray1::of(vec![x, y])`, and `point[0]` of one reads the element in
    one line.
  - Values that may be missing are taken by patterns: `if (!item) return null` is `let Some(item) = item else { .. }`, or `?`
    where the function gives an `Option`, and `if (item && item.size > 0)` is `if let Some(item) = &item && ..`. `a ?? b` is
    `a.unwrap_or(b)`, and a loop that takes from a list `while let Some(x) = stack.pop()`.
  - Shared dictionaries, `Map`s and `Set`s have `get`, `has`, `set`, `add`, `delete` and `size` of their own, a function value is
    called `f(x)` instead of `(f.0)(x)` (which still works), and `Math.max(...sizes.map(f))` is `max(sizes.iter().map(f))`.
  - The keys of dictionaries and the code that writes JSON say their text, `js!("adj")`, instead of a list of numbers.
  - An object that leaves out two or more optional properties ends in `..Default::default()`, where its `struct` can derive
    `Default`, instead of naming each with `None`.
  - A function the entry only exports again (`export * from './shapes.js'`) is that function, with its documentation, and not
    another that calls it. One that has to differ keeps the names of the parameters.
  - Names that every Rust module knows lose their paths (`Vec<u16>`, `Option`, `Ok`), the runtime's common types are imported
    (`Error`, `Date`, `Map`), numbers are `3.0`, and lints the program's shapes would raise are allowed once for the file.
  - Loops over `Object.entries(d)`, `Object.keys(d)` and `Object.values(d)` are `for (k, v) in d.entries()`, `for k in d.keys()` and
    `for v in d.values()`, and `.map(([k, v]) => ..)` is `d.entries().into_iter().map(|(k, v)| ..)`.
- Converting is faster in two cases that took minutes: `Intl.NumberFormat` with a locale and a currency both chosen when the
  program runs (2 minutes the first time, now 80 seconds, and 3 seconds from then on: what Node.js's locale data gives is kept
  for the next run), and long `else if` ladders (a thousand of them took 2 minutes, now 30 seconds).
- Code written before TypeScript had `unknown` converts much more often:
  - Functions held by `any` values are called, as are methods of objects of classes (`const store: any = new Store();
    store.get('a')`), with Node.js's `TypeError` where there is none. See
    [Calling what a value holds](docs/language/dynamic-values.md#calling-what-a-value-holds).
  - Variables of type `any` at module level, `let x: any` without a value, `any` keys (`row[key]`), and Dates in `any` values
    (`row.when.getTime()`).
  - `(...args: any[]) => void` as the type of fields, parameters and lists, the type `Function`, callbacks with an optional
    `any` parameter, and wrappers such as `debounce(fn)` and `once(fn)`, which are written out for the function they are given.
  - `rows.reduce((groups: any, row) => ..., {})`, `(groups[key] = groups[key] || []).push(row)`, lists of several types that
    start empty, and the `this` argument of `map` and `forEach`.
  - `Object.assign({}, a, b)` used as a value.
  - `console.log(list, change(list))`, where a later argument changes what an earlier one shows.
- `JSON.stringify({ r, limit })` and other objects that become dynamic values can name constants, state and data of the module
  in short form.
- `fflate` from npm converts with `--compile-package fflate` where a program makes ZIP files from one flat dictionary
  (`zipSync(files, { level: 9 })`) or reads and writes zlib data, and gives the bytes it gives in Node.js.
- A `Record<string, T>` can be given where a `Record<string, T | undefined>` is expected. The Rust is a `Dict<T>` for both;
  such programs used dynamic values before, or failed to convert.
- `v >>>= 8` and `text += '!'` convert where a test left a number or string in a local that may hold something else.
- `delete held[k]` of a dictionary can be used as a value, and the key may be a number.
- Top-level code of a script can take values apart into variables and fields (`[a, b] = [b, a]`, `({ x: p.x } = q)`), `x = y = 3`
  and `const t = a[0] = b[2] = f()` convert, and so does `Object.assign(d, a, b)` of dictionaries.
- Programs that give xmldom's nodes to `new Map<string, Element>([...])` get the checks other uses of them have.
- Code of a module that only `import()` loads may do what something outside it can see: use a host API or the clock, throw,
  or change a module the program has loaded (`registerLoader(load)`). It runs when Node.js runs it, as the `import()` loads
  the module. Conversion failed for it before, and still does for CommonJS code.
  Only the code that must wait does: the rest of what the `import()` loads runs in `init()`, as before.
- `(await import('./other.js')).change();` can be a statement, and the arrays, `Map`s and dictionaries of a module can be
  read through it: `(await import('./other.js')).NAMES.join()`.
- `if (lines.length > count) lines.length = count` converts where `count` is `Math.floor(x)`, `Math.max(1, Math.round(x))`
  and the like: the test rules out a number that is not a length.
- Objects of a union whose objects change can be paired (`const [line, other] = a.kind === 'line' ? [a, b] : [b, a]`), and a
  property only some members have can be destructured where TypeScript narrowed the object to one of them.
- `(line as Extract<Piece, { kind: 'line' }>).points` converts where an object of another member may be asserted: the program
  stops there if one is, as it does for a failed `x!`. Inside `try` with `catch` it is refused, as before.
- `const input = output; output = [];`, `ends[i] = starts[j] = value;`, `const [first] = set` and `[...map]` of a program that
  shares arrays convert, and so does `find` with a callback that changes the shared array it reads.
- `{ prepare: undefined as (() => Promise<void>) | undefined }` converts in every place, also with `null`.
- A program that shares arrays of a union's objects converts where a method or a field takes an array of one member
  (`encloses(loop: readonly Half[])`) or of the whole union: they were two kinds of array before, and conversion failed.
  `runs[0] = [...runs.pop()!, ...runs[0]!]` and `const [edge] = set` of a shared `Set` convert too, and so does
  `found?.holes.push(hole)` where `found` is an object of an array.
- `const load = async () => (await import('./lazy.js')).N` is no longer refused as a use of `N` before its declaration runs.
- A module can be given where an object of some of its exports is expected: `new Checker(await import('./layout.js'))` of an
  interface or of `Pick<typeof import('./layout.js'), 'adapt'>`.
- A parameter that defaults to a function (`note: (text: string) => void = () => {}`) takes functions that throw.
- `'key' in value` and `Object.hasOwn(value, 'key')` of a class instance given as an interface gave a wrong answer for members
  the interface lacks, and `Object.hasOwn` also for methods. They are refused now.
- JavaScript packages: members the package's declarations leave out can be read and called through a
  cast (`(entry as unknown as { _data?: { size?: number } })._data?.size`), and a method of one object
  can be replaced: later calls on that object, also those inside the package, run the replacement.
  `Object.keys` and the like of an object of a package's class are now refused where some of its
  properties exist on only some objects; they listed all of them.
- Code no run of a program reaches no longer stops the conversion of a program that loads modules with
  `import()`, or that is refused for something else first: a refused program is converted again without
  that code, also without the parameter types of functions nothing calls. A large program that imports
  a few functions of many is also refused or converted sooner.
- `const table = [f, g] as const` in module code that runs in `init()` converts.
- Code of a module `import()` loads may use a constant of another module that is read under an
  asserted read-only type, `(CODES as readonly string[]).includes(text)`.
- `Intl` options can be given to functions of the program: a parameter of type
  `Intl.DateTimeFormatOptions` (or another of these types) takes the options each call writes, and can
  be read, extended (`{ ...options, timeZone: 'UTC' }`), passed on and given to a formatter. Options
  can also be chosen by a condition within another.
- A table made while the modules load may hold functions that use constants declared after it,
  `new Map([['image/gif', gifHeight]])`.
- `const NONE = {}` can stand for a missing dictionary (`sheet ? sheet.styles : NONE`), also as a key of
  a `WeakMap<object, V>`.
- A `WeakMap` may hold WeakMaps whose values are changeable collections
  (`WeakMap<Sheet, WeakMap<object, Map<string, Style>>>`).
- `Record<'a' | 'b', T>` can be given where `Readonly<Record<'a' | 'b', T>>` is expected, and the other way round.
- A tested optional field that holds an object type in a union with others (`options.template ? use(options.template) : model`)
  is read as present.
- The module of a class that only code that never runs takes (`import type { Allocator }`) is left out with that code.
- `[...x!]` in a `try` block: where `x` is missing, the `catch` clause gets JavaScript's `TypeError`.
- A function that returns the array it was given or what `map` made of it, which its caller compares
  (`const next = mapAll(row); if (next === row) return row`), converts also where the callback may change that array.
- A dictionary that may be missing can be spread: `{ ...choices }` of `Record<string, Side> | undefined`.
- `{ ...rest, lock }` is accepted where a test before it took a value off the type of `lock`.
- A parameter or field given to an async call is copied where nothing in the program changes such an
  object, and shared with the caller where something does; conversion stopped there.
- A program that loads modules with `import()` can also import modules none of its code uses: what these
  compute as they load runs in `init()`, as in a program without `import()`.
- A program whose arrays could be left with holes, which fails without them too, reports why it fails
  without them.
- A program refused only in `init()` reports why, where it reported that a module `import()` loads has
  top-level code.
- A program that needs a package it has no code of (`bare dependency requires ...`) is refused for it.
  A large one was written in every other way first, which could end the converter out of memory.
- Modules loaded together can be taken apart where they arrive:
  `const [{ check }, layout] = await Promise.all([import('./check'), import('./layout')])`, also in the
  parameter of a `then` handler.
- `ts-to-rust batch --output-dir generated src` converts many files in one run, on several threads
  ([configuration](docs/configuration.md#ts-to-rust-batch-convert-many-files)).
- Files of a large project convert faster: reading its `tsconfig.json` listed every file the project
  includes, only for the list not to be used.
- A package selected with `--compile-package` takes no time in the conversion of a program that does not
  name it, or that only reaches it through types its own code never uses. Such a program converts where
  the package cannot be compiled, too.
- `ts-to-rust batch` types a package once for all the programs that use it alike.
- `ts-to-rust batch` parses a module once for all the programs that load it, and finds what it calls of
  a package once.
- Modules that only give a program types are set aside before its `--compile-package` packages are typed, not
  after. Files that take a type from a large project convert in about half the time, and package code only
  such modules call is left out of the Rust.
- More everyday code converts: `(groups[key] ||= []).push(item)`, members of enums as keys of object literals,
  `Result<T, never>` and other types that leave out a case, `bigint` constants of a module (`const LIMIT = 2n ** 64n`), a
  `bigint` after text in `console.log`, printing a `Record<number, T>`, and printing an object before `existsSync(file)` or
  another function of `node:fs`, `node:path`, `node:os`, `node:crypto` or `node:url` that is given text and numbers; also
  `default: { const rest: never = action; return rest; }`, `<` and `>` of values that are a string or a number, and a type guard in
  `filter` or `find` that proves more of a record or a pair (`items.filter((e): e is Noted => e.note !== undefined)`),
  `hooks[name] ?? (hooks[name] = [])` and `seen.set(key, list = [])`, and tables with a handler for each type of event
  (`{ [K in Event['type']]: (e: Extract<Event, { type: K }>) => void }`).
- A program's own `pick(user, ['id', 'name'])` and `omit(user, 'password')` convert where the call writes the keys: the first is the
  object it makes, the second a small function named after what it leaves out. Functions nothing calls any more are left out.
- `if (isNoted(item)) { const noted: Noted = item; ... }` converts the record to the narrower type. Such a program had its records
  held as dynamic values before.
- `const key = 'name' as const` converts in a module that runs code when it loads.
- A sort with a comparator is one call, `sorted_by(items, |a, b| b.age - a.age)`, where the whole sort was written out at each place.
  The callback of a `forEach` is left with `continue` rather than by breaking out of a labelled block.
- `new Float64Array(values).sort()` converts where its result is used.
- A union of object types told apart by a string is a Rust enum: `type Shape = { kind: 'circle'; r: number } | { kind: 'rect'; w: number; h: number }`
  is `enum Shape { Circle { r: f64 }, Rect { w: f64, h: f64 } }`, and tests of `s.kind` are `match`, `if let` and `matches!`. Code that
  used the struct such a union was has to change: fields are read by `match` or through methods (`s.r()` is an `Option`). A union that is
  printed, given to `JSON.stringify` or holds objects that are shared stays a struct.
  One a boolean tells apart is an enum as well: `{ ok: true; value: T } | { ok: false; error: string }` has the variants `Ok` and `Err`, and a
  `done` `Done` and `NotDone`.
- A union of strings (`type Dir = 'up' | 'down'`) and a string `enum` are Rust enums in parameters, results, locals and fields:
  `fn flip(d: &Dir) -> Dir`, with the string as `d.text()`. A value that an assertion, a cast or `JSON.parse` could make any other string stays
  text, as does a field of an object that is printed or given to `JSON.stringify`.
- `shapes.filter(s => s.kind !== 'circle')`, and `find`, convert where TypeScript gives what they keep a narrower union.
- The comments of a field whose Rust name differs (`displayName`, `display_name`) are kept, and those of unions, their members and fields.
- A `switch` over a property compares it where it is instead of copying it first, and `x ** 2` is `x * x`. `(out[section] ??= {})[key] = value`
  converts.
- Memory: an object that was only reached through another, such as in `yield this.child(0).label`, was kept for as long as
  the function waited, also where nothing else used it any more.
- Code that an `import()` loads is no longer refused for what a method of another class with the same name does,
  where the class it calls has a private or protected member.
- A program refused for code that `import()` would run later, or for a module it does not have, is refused at once, not after
  every other way to write it was tried, which could take over ten minutes for a large one.
- What a `--compile-package` package is typed as is kept in the cache directory for the next run. Programs that use
  it the same way skip typing it, which takes up to 15 seconds for `@xmldom/xmldom`.
- `ts-to-rust batch` checks a module once for all the programs in which it and what it imports read the
  same, also after packages are typed. Files that load much of a large project convert several times faster.
- Programs using packages from `--compile-package` no longer read and parse every module again for each package.
- A package selected with `--compile-package` is typed in about half the time where its code needs several
  rounds (`@xmldom/xmldom` does): what a round proves is used all at once.
- A module that only exports types is converted as soon as it is checked. It also converts where a module
  it takes types from holds code that does not.
- Programs that use `Intl.DisplayNames` with a locale known only at run time convert in half the time.
- Programs that share many collections convert in fewer steps: one lowering finds what all functions need
  shared, where each found one thing. (The numbers in names such as `SharedArray3` may change.)
- A program with an array method on a collection of another function could end in `Cannot access
  'confinedHandles' before initialization`.
- Large programs convert faster: a step that rewrites the program has only the files it changed checked
  again, and those importing them, where every step checked all. What is compiled is checked whole first.
- A program that is compiled only once it is written another way converts faster: each attempt starts with
  what the last one found has to be shared, and looking up what a JavaScript package's functions are
  called with no longer searches everything known of the package.
- Converting a large program takes much less memory: each step that rewrites it kept the program before
  it, with all its types, until the end. One that ran out of memory at 12 GB now stays under 5 GB.
- In programs whose modules run in `init()`, a module that an `import()` loads may use constants of a
  module another `import()` loads too, where nothing in the program changes them. Functions it only makes
  as it loads (`new Map([['sha1', verifier('sha1')]])`) may use anything of such a module.
- Arrays written at any index may be made with `xs.map(() => undefined)`, whose `undefined` elements are
  told apart from gaps, also in programs that make other arrays with `new Array(n)`.
- Arrays written at any index can be passed on by a rest parameter (`run(...args)` with
  `args: Parameters<typeof run>`), given by a callback whose result type the program writes, and made
  beside objects of a wider type (`runs.length ? runs : [{ ...base, text }]`). Types may name them
  through a property (`Paragraph['runs']`), and a callback may take the array it goes through.
  What new arrays and objects read from a gap (`rows.map((_, i) => ({ note: notes[i] }))`) is stored
  as `undefined` where their type has no gaps.
- A program that cannot hold gaps in every array it writes at any index is no longer refused for one
  `new Array(n)`: that array and the others of its element type have gaps, and the rest stay dense
  and stop the program at a write that would leave one, as documented.
- Modules of an import cycle that only an `import()` loads may use constants, as they load, of modules
  Node.js has run before them; every such use was refused.
- A tsconfig `paths` alias can give the source of a private import (`#rates`) whose target in the
  `imports` of `package.json` is the JavaScript a build makes (`./dist/rates.mjs`).
- `then`, `catch` and `finally` work through an optional chain, on a promise that may be missing
  (`await find(name)?.read().catch(() => undefined)`), and an async function can return such a chain.
  A `Promise<void>` returned that way by an arrow or a `then` handler is now waited for: what followed
  ran too early, and its rejection was not passed on.
- Class fields can hold a `WeakMap` or `WeakSet` keyed by typed arrays, arrays and collections, as
  variables could (`seen = new WeakMap<Uint8Array, Image>()`).
- Modules that only `import()` loads can use the forms the compiler rewrites first, such as classes
  extending `Map`; until now those worked only in statically imported modules.
- A module can be loaded by its own `import()` and by that of a module importing it: which one runs
  first decides when each settles, as in Node.js 24.
- JavaScript packages: a string of the program that happens to be the name of a package's method
  (`'on'`, `'end'`) no longer counts as a call of it, nor one that is the name of a static as a read, and loops and callbacks can take the objects of a
  package apart (`for (const { name } of Object.values(zip.files))`).
- JavaScript packages: a loop over listeners whose call takes the list away throws JavaScript's
  `TypeError`, which the package can catch, instead of stopping the program.
- Values of a type such as `string | Uint8Array | Promise<Uint8Array>` can be stored, told apart,
  compared and awaited, also as an argument of a method of a compiled JavaScript package.
- Stored function values can call local functions that change what they capture, a local declared
  `(() => void) | undefined` can hold functions that change, and `??=`, `||=` and `&&=` work on locals
  shared with a closure.
- `Object.assign(Object.create(Object.getPrototypeOf(item)), item, { name })` makes a copy of a class
  instance: an object of the same class with its fields, then the given properties. Classes with
  private names (`#x`), which JavaScript does not copy, and with a built-in base fail at conversion.
- A package compiled from JavaScript, or a module of the program, that only an `import()` loads
  converts in programs whose modules run in `init()`, where its load code only makes values of its own
  modules. An import whose name only a class's `extends` uses counts in when an `import()` settles.
- JavaScript packages: a static value the package's class holds that cannot be compiled no longer stops
  a program with a member or variable of its own of that name, and an overloaded method the program
  never calls takes its types from the package's own calls.
- Arrays whose elements may be `undefined` themselves (`(Cell | undefined)[]`) can be written past
  their end wherever they are held or returned: the gap this leaves is told from a stored `undefined`,
  as in JavaScript.
- A field typed `string | null` through a type parameter keeps its `null` in a conditional spread
  (`...(name !== undefined && { name })`). It was dropped, as if it were `undefined`.
- Functions that copy an object without its `undefined` properties (`definedProps({ size, name })`) keep
  what the values share when passed an object literal, and one that has a single overload is compiled
  with its types.
- `for...in` and `Object.prototype.hasOwnProperty.call` take dynamic values, and conditional spreads
  bring fields typed `T | null`.
- Functions that copy plain data with everything in it (`clonePlain(model)`: primitives as they are, arrays and
  objects copied by calling itself) convert, for data of any plain type.
- `structuredClone` copies dates and `unknown` values inside objects.
- A function value can be called as one of another type (`(listener as (payload: Events[K]) => void)(payload)`),
  and a cast one kept in a local. Typed event emitters that store listeners as `(payload: never) => void`
  pass them errors, arrays, `null` and shared objects as they are.
- `{ size: 1, ...options }` has a known property order where `options` may have `size` too.
- A project that imports its own package by name compiles the source a tsconfig `paths` alias gives,
  where the package's `exports` name the JavaScript its build makes.
- `change(structuredClone(note.blocks), item => ...)` compiles where the callback may change the array that was
  copied: the copy is made before the call.
- Fixed `structuredClone` of an object whose type a union joins with another type of the same properties:
  the generated Rust did not compile.
- `Object.fromEntries(Object.entries(slots).map(([key, item]) => [key, change(item)])) as Slots` of an
  object of an interface whose properties are of one type makes an object of that type, also in a generic helper
  (`<T extends object>(value: T) => T`).
- A function that takes callbacks is a value itself: in a table, as an argument and as a parameter's
  default (`mapBlocks: typeof mapB = mapB`).
- Fixed the order in which an object literal evaluates its values when a conditional spread names a property
  an earlier spread gave: `{ ...m, a: f(), ...(on ? { b: g() } : {}) }` called `g` before `f`.
  Two literals of one conditional spread that compute the same properties in different orders are refused.
- Records that hold objects of a union compare by identity (`refreshed === item[slot]`).
- `block[SIDE[edge]]` reads an object of a union by a key that is one of the names of its properties.
- An object compared by identity or changed in place can be given as a `Pick`, `Omit` or `Partial` of its type:
  it stays the same object.
- `const next = list?.map(...)` of an array the program shares is one array under every name.
- `++counts[kind]` and `counts[kind] += n` are values where the key is one of the names of declared
  properties, and `new Set(ids)` and `new Map(entries)` take a collection that may be missing.
- A program whose modules run in `init()` compiles when it only takes the type of a class from a module
  that computes data as it loads (`import type { Allocator }`).
- `const view = item as unknown as Record<string, unknown>`, read and written by names the type of `item`
  declares (`view[key] = other[key]` for the keys of a constant list), works on objects that are members
  of a union: the view is the object.
- `structuredClone` copies dynamic values (`unknown`, `Record<string, unknown>`) that objects hold, and the
  records of the program those hold.
- A dynamic value can hold a record with a field named like a word the generated code reserves (`box`).
- A test of `catalog?.styles[name]` compiles where each member of the union of `catalog` holds other values.
- `Map<object, V>` and `Set<object>` take objects of any kind as keys, by identity, and `Map.delete` and
  `Set.delete` of a shared collection held in a field give their result.
- A conditional that keeps or drops a property (`part = line ? { ...rest, line } : rest`) makes objects of
  the type of the place it is assigned to.
- `items.map(change)` over a shared array compiles in any place when the callback may change the array.
  A callback that removes elements `map` has yet to reach stops the program where JavaScript would
  leave holes in a result that cannot hold them.
- Fixed a callback passed by name to a built-in method (`items.map(change)`, `items.filter(this.keep)`)
  that changes the shared array it runs over: the method read the elements as they were before.
- `Object.values` and `Object.entries` of an object of an interface give values of the declared property
  types, also where TypeScript types them `any` (`Object.values(slots ?? {}).flatMap(...)`).
- `--compile-package` and `--allow-package` find packages hoisted to the root of the npm, Yarn, bun or
  pnpm workspace the project belongs to.
- `ts-to-rust project` converts each source as `ts-to-rust --input` does, with its rewrites and the
  selected packages. It reported some sources that convert as unsupported, or failed on them with
  `ctx.unproven is not a function`.
- Programs that type xmldom's trees with lib.dom convert where xmldom's classes promise less than
  lib.dom does: values that may be missing or are of a wider class are asserted, `HTMLCollection` is a
  `NodeList`, `Array.from`, spreads and `for...of` walk live lists, and modules that only name DOM types
  compile. `getElementsByTagName` and `getElementsByTagNameNS` compile from xmldom's source.
- JavaScript packages: `for...in` copies of an array into an array-like object, own-key tests of an
  array's indexes, dictionaries returned early and again later without a shared handle, and exact value
  types for dictionaries the package never reads by key.
- Strings, numbers and booleans that may be `null` or `undefined` go into arrays of wider unions and
  join; a constant `[a, b] as const` is accepted where a read-only array is expected; and an
  assignment may be the whole body of a `forEach` callback.
- `const { raw } = String` and `const { floor, PI } = Math` (also `JSON`, `Number` and `Object`),
  `instanceof` tests of unrelated classes, `a && b` of booleans that may be missing, and `indexOf`,
  `lastIndexOf` and `includes` over arrays holding objects among strings and numbers.
- Functions, methods and `instanceof` branches that no run of the program reaches no longer stop the
  conversion when they are unsupported.
- `['a', 'b'][index]` reads a literal in programs that share arrays of its kind.
- Generic functions declared in a function are compiled for the types their calls give, arrays of
  several element types spread into an array of their union, and exports, constants and locals can
  have names that are Rust keywords.
- Constructors call methods and fill typed array fields before every field is assigned.
- `Object.assign` of object literals, conditionals that choose a collection to return, search or read,
  and `list[i] += text` compile.
- `WeakMap` and `WeakSet` take any object as a key. A `DataView` can be kept in a field, classes
  extending `Map` and `Set` can override `forEach`, and module constants can be made by constructors of
  imported classes and by `Uint8Array.of` and `from`.
- `Intl` formatters can be imported from other modules, and feature tests of `Intl` compile. Comparing
  two uses of a formatter that is a module constant is refused: it gave `false` where Node.js gives `true`.
- Fixed a stack overflow in programs that make many large tables while their modules load.
- Lookup tables filled by loops while modules load are computed at compile time in programs whose typed
  arrays share buffers too, instead of in `init()`, which brought in the event loop.
- Programs that type xmldom's trees with lib.dom may also return its nodes, use names as keys, build
  values from them in callbacks and functions with inferred types, and walk `node?.attributes ?? []`.
- Modules of a large project that only give a program types are kept as their declarations once
  checked. A file whose `import type` brought in 1,600 modules used to run out of memory.
- Object rest (`const { a, ...rest } = item`) of an object whose fields change may hold functions and
  objects that do not change.
- Fixed the last fallback of a chain being dropped when the values are `any`: `a ?? b ?? 'c'` gave
  `undefined` where both `a` and `b` were missing.
- `Map` and `Set` keys may be a union of one object type and strings, numbers or booleans.
- Record literals take a computed key of several known names (`{ ...model, [key]: value }`), and
  reads by such a key take any object and key expression.
- `x ?? {}` in `Object.keys`, `Object.values` and `Object.entries`, and `shape ?? transform` where
  one record type has all the fields of the other.
- Fixed symbol properties lost when a record is passed as `object`, `unknown` or `any`:
  `Object.getOwnPropertySymbols(value)` gave none and `value[key]` gave `undefined`.
- `import type` of an alias or interface compiles the classes it holds, as an import of the class does.
- `setTimeout(task, 0)`, `queueMicrotask(task)` and the other schedulers take a function value held in
  a parameter or constant, `new Set(list?.map(...))` takes a missing list, and dictionary literals
  take computed keys (`{ [name]: value }`).
- `Object.create(null)` typed as a recursive tree of objects or `any`: it inherits nothing, and
  `__proto__` is an ordinary key of it.
- `String(value)` and `'' + value` where the tests before leave only `null` or `undefined`.
- The message for a module exporting only generic code names it and says how it is compiled.
- Fixed a compiler crash on a module passed where another module's type is expected.
- Fixed programs with `ArrayBuffer` views not compiling for wasm32.
- Synchronous exports that take callbacks no longer run the event loop when only the program's exported
  async functions start asynchronous work.
- Fixed generated Rust that did not compile: constants set while modules load that another module
  exports again, fatal `TextDecoder` results returned from functions of programs that also throw other
  errors, and programs that needed the event loop but had no errors of their own. Default values of
  parameters a function never reads no longer give a compiler warning.
- Fixed missing elements and keys that became `null` instead of `undefined` where `null` was possible
  too (`c ? null : xs[i]`, without `noUncheckedIndexedAccess`). A declared `T | null` that would take
  such a read is refused unless the read is proved to find a value.
- `new Map(rows.map(row => [row.id, row]))` makes a `Map` of a wider value type than the rows have.
- `{ b: 6, ...source }` keeps the 6 where `source` lacks a `b` that may also be null (it was lost).
- Unions of ArrayBuffers, typed arrays and DataViews (`Uint8Array | ArrayBuffer`, also with `null`,
  `undefined`, strings, numbers and booleans) hold the shared view or buffer in programs that share buffers.
- Modules that take their events from the browser (`area.addEventListener('click', (event: Event) => ...)`)
  convert again where what is exported does not use them.
- Programs with large tables of data computed as modules load convert in minutes instead of hours: what
  each function may reach is worked out once.
- Properties and class fields of type `T | null | undefined` narrow as they are tested, start as
  `undefined` without an initializer, and take `[]`.
- More forms of missing values, `as const` arrays of objects, omitted optional arguments,
  `Object.hasOwn` with a number key and `Pick` of classes and interfaces convert.
- Programs with a class extending `Map` or `Set`, or another class the compiler rewrites, keep the
  rewrites of their other modules (`const { raw } = String` was refused there).
- `{ id }` of a `string | null | undefined` local a test has narrowed gives the property the value left.
- Unions of object types whose objects change, are passed on as one member, or have fields no single
  record holds are compiled as objects, recursive unions included. Object types with a string index
  beside named properties are dynamic values, and `structuredClone` copies objects that hold each other.
  An object a type guard or assertion sees as another member is read as what it is, and a member can be
  passed where an object type it extends is expected.
- `delete record.key` of a dictionary, `Object.prototype.hasOwnProperty.call` on shared dictionaries
  and arrays, and an existing array given where a read-only array of a wider element type is expected,
  where nothing changes or compares the array.
- Object literals spread any record expression, optional and conditional sources (`...(test && item)`)
  at any position, and `delete` works on optional properties of records.
- Closures use arrays that are assigned again, and local functions that change what they capture can
  be shared.
- Spreads of code lists into `String.fromCharCode`, and patterns in `entries()` loops and in
  declarations from a list.
- Instances of classes extending `Map`, `Set`, `WeakMap` and `WeakSet` can be stored where the
  built-in is declared.
- `RegExp` values chosen at run time, constants made from other `RegExp`s, exported decoders, and host
  objects as conditions.
- Large programs convert faster: what a module imports and its compile-time JavaScript are found once.
- Fixed a clash between the names of shared collection handles and a class of the program or of a
  JavaScript package called the same (`SharedArray1`).
- Fixed arrays made by `map(() => undefined)` and then written by index: their `undefined` items were
  skipped as holes.
- Added `node:child_process` (`execFileSync` and `spawnSync` with `{ cwd?, input?, encoding? }` and
  `SpawnSyncReturns<T>`).
- Added `fs.chmodSync`/`fs.promises.chmod` and `fs.utimesSync`/`fs.promises.utimes` (`node:fs`,
  `node:fs/promises`).
- Added `fs.linkSync`/`fs.promises.link`, `fs.symlinkSync`/`fs.promises.symlink`, and
  `fs.readlinkSync`/`fs.promises.readlink` (`node:fs`, `node:fs/promises`).
- Added `crypto.pbkdf2Sync` (RFC 2898) and `crypto.hkdfSync` (RFC 5869) key derivation to
  `node:crypto`.
- Added `fs.cpSync` and `fs.promises.cp` (`{ recursive, force, errorOnExist }`) and
  `util.parseArgs(config?)` (`node:util`) with statically typed `values`, short/long/grouped/negative
  flags, `multiple`, `default`, `--` terminator, and Node.js `TypeError` validation.
- Expanded generated-Rust Clippy/rustc lint detection in `native/src/emitter/lints.rs` across
  arithmetic/bitwise/boolean/float-constant/branch/loop/match/closure/unit/push/no-effect source
  shapes (including top-level `const` float literals) so arbitrary valid TypeScript shapes pass
  `clippy -D warnings` while keeping clean functions free of `#[allow(...)]` attributes.
- Added support for `any` parameters and return types on user-written functions and methods
  (including `Promise<any>`), `sort()` / `toSorted()` on `any`-typed dynamic arrays, and abstract
  generic base classes whose non-overridden methods wrap `this` in a subclass at a larger type
  (e.g. `abstract class Schema<T> { array(): Schema<T[]> { return new ArraySchema<T>(this); } }`).
- Added `fs.readdirSync` and `fs.promises.readdir` `{ withFileTypes: true }` (`Dirent`) and
  `{ recursive: true }` support, and the `node:querystring` built-in module (`parse`, `decode`,
  `stringify`, `encode`, `escape`, `unescape`).
- Added global `EventTarget`, `Event`, and `CustomEvent<T>` support (including subclasses, dynamic
  event names, `{ once }`, `{ signal }` (`AbortSignal`), `{ handleEvent }` listeners,
  deduplication, `preventDefault()`, `stopImmediatePropagation()`, and `instanceof` checks).
- Added `fs.Stats` `Date` getters (`mtime`, `atime`, `ctime`, `birthtime`), `fs.statSync` /
  `fs.lstatSync` `{ throwIfNoEntry: false }` option, and `crypto.randomInt` and
  `crypto.randomFillSync` (`node:crypto`).
- Added `os.devNull` (`node:os`), `util.styleText(format, text, options?)` (`node:util`),
  `assert.strict.notDeepEqual` / `node:assert/strict`'s `notDeepEqual`, and `process.versions`
  dynamic reads (`process.versions[k]`), `in`, `Object.hasOwn`, `Object.keys`/`values`/`entries`
  and spreading (`{ ...process.versions }`).
- `process.env` now supports `Object.keys`, `Object.values`, `Object.entries`, `'NAME' in process.env`,
  `Object.hasOwn(process.env, name)` and spreading (`{ ...process.env }`).
- `node:timers/promises` (`setTimeout`, `setImmediate`, `scheduler.wait`) now supports the
  `{ signal }` (`AbortSignal`) option, rejecting with Node.js's `AbortError` (`code: 'ABORT_ERR'`,
  `cause: signal.reason`).
- Added `util.stripVTControlCharacters` (`node:util`) and `os.machine()` (`node:os`).
- Built-in `void`-returning calls (`clearTimeout`, `clearInterval`, `clearImmediate`,
  `AbortController.abort`, and `URLSearchParams`/`Headers`/`FormData` mutators) are accepted where
  `T | void` is expected (e.g. `load().catch(() => clearTimeout(id))`).
- `ErrorOptions` supports local variables (`const opts: ErrorOptions = ...`) and conditional
  expressions (`new Error(msg, cause ? { cause } : undefined)`).
- Namespaces with values now support destructuring declarations (`export const { a, b } = ...`,
  `export const [x, y] = ...`) and `import X = A.B` aliases inside namespace blocks.
- Dictionary rest destructuring (`{ a, ...rest }`) now works in function/arrow parameters and
  `for...of` heads, in addition to variable declarations.
- Mutually recursive `const` arrow functions inside blocks now compile.
- Built-in conversion functions (`String`, `Number`, `Boolean`, `parseInt`, `parseFloat`, `isNaN`,
  `isFinite`) can be passed as function values (including to `(x: any) => any` callbacks and
  `Array.prototype.map`).
- Namespaces with values now support default imports/exports (`export default Geo`,
  `import Geo from './geo'`) and renamed imports/exports (`import { Geo as G }`,
  `export { Geo as G }`).
- Types-only namespaces nested inside a namespace with values now compile (including cross-module
  imports and nested type namespaces).
- Dynamic values now support `value.flat(depth?)`, spreading into `Math.max`/`Math.min`/`Math.hypot`
  (`Math.max(...value)`), and spreading into typed or untyped array literals (`[...value, 9]`).
- `console.log` and `util.inspect` now format `Promise.allSettled` results whose fulfilled value
  may be `undefined`, `null` or `void`, as well as narrowed rejected results.
- Enum objects can be spread into dictionary literals (`Record<string, string | number>`) and
  string enum objects into record literals in exact JavaScript property order.
- `new TextDecoder(label)` supports non-literal labels whose type is a union of literals naming
  `shift_jis`, `euc-jp`, `big5`, `euc-kr` or `iso-2022-jp` (including unions mixed with `gbk`,
  `gb18030` or UTF-8).
- `util.callbackify` now wraps falsy rejections (`undefined`, `null`, `false`, `0`, `-0`, `NaN`,
  `""`, `0n`) in an `Error` with `code: 'ERR_FALSY_VALUE_REJECTION'` and `reason` matching Node.js,
  instead of panicking.
- Forty programs written the way applications are (`test/scenarios`: stores, routers, parsers, a
  cron scheduler, a state machine, an event log, ...) are converted and match Node.js. Made to work
  for them:
  - Generic functions and classes over literal keys (`Record<K, V>`, `Partial<T>`,
    `keyof T & string`, `T[keyof T]`) are written out for the types they are used with.
  - Classes and methods over key parameters: stores per component, event emitters whose listeners take
    a tuple of arguments, query builders, and one class used with several lists of types.
  - Generic classes that make themselves at another type (`optional(): Schema<T | undefined>`), and
    conditional and recursive mapped types (`Infer<S[K]>`, `DeepPartial<T>`), as in validators.
  - Generic classes seen at other type arguments (`Token<T>` as `Token<unknown>`), function types over
    `any` and `never`, and class instances, Maps, functions and interfaces read back from `unknown`,
    as in dependency injection containers and `Result` types.
  - Records shared with `unknown` values, which stay the same objects; types holding Sets of
    themselves; `Record<string, X> & { key?: Y }`; the rest of a dictionary; `flat()` of rows that are
    only sometimes arrays.
  - A `const` that closures mention before its declaration or in its own initializer.
  - Recursive discriminated unions, variants giving one field different types, narrower unions, and
    recursive JSON-like types.
  - Classes implementing an interface's data properties with getters or fields.
  - `reduce` and `reduceRight` without an initial value.
  - `JSON.stringify` with a replacer that writes bigints as text or numbers, and its result used
    where a string is needed.
  - `for...of`, spreads, `Array.from` and `Promise.race` over `set ?? []` and other iterables,
    `const [a, ...rest] = iterable`, patterns in loops over `map.values()`, `x as [A, B]` taken apart.
  - `replace` callbacks with untyped, optional or defaulted parameters; parameter defaults that may
    be `undefined`; `Date.now` as a default or an argument; calls of `(await f)()` and `(a ?? b)()`.
  - Promises of functions (`Promise<() => void>`), and `declare` fields that only carry a type.
  - `Object.entries` of objects with optional properties, and of string dictionaries whose arrays
    are shared.
- Changed: a program with an element write that is not shown to be in bounds, whose arrays cannot
  hold holes, is no longer refused. The write is tested as it runs: it is exact inside the array and
  at its end, and stops the program where it would leave a hole.
- Changed: records a program passes on after `JSON.parse(text) as Config` or makes dynamic values of may
  be compiled as dynamic values, also in exported functions, which then take and return `Value`.
- Fixed: a key claimed with a cast (`name as keyof T`, `Object.keys(o) as (keyof T)[]`) that names no
  property of the type read another property, and such a write was lost. The program stops instead.
- Fixed: a method called on an object cast to a sibling class (`(cat as Dog).bark()`) ran. The program
  stops instead, as JavaScript finds no such method.
- Fixed: `null` given to a type parameter or held in an array that became dynamic turned into
  `undefined`, and changes made through a dynamic value to a record held elsewhere were lost.
- Everyday forms that failed at conversion work: `sort`, `reverse` and `fill` on an array field
  (`this.items.sort(compare)`), `return (cache[key] = value)` on a dictionary, `JSON.stringify` and
  `Object.keys` of objects made with `{ ...item, ...patch }`, `Object.entries` and `Object.values` of
  objects holding arrays, and `JSON.stringify` of a value that may be `undefined`.
- Fixed: `flat()` left arrays the program shares unflattened, and rows that are tuples or only
  sometimes arrays; the first now flatten and the others fail at conversion.
- Async functions, callbacks and generators share the variables and collections they capture or are
  passed when the program changes them, instead of failing at conversion. Each `for` iteration keeps
  its own variable: a generator made inside a loop saw the last one's.
- An array, `Set`, `Map` or object with `[Symbol.iterator]()` passed as `Iterable<T>` can be iterated
  more than once; a second loop saw nothing. A class with `[Symbol.asyncIterator]()` is accepted
  wherever an `AsyncIterable<T>` is expected, and a generator reads a changing field, module or
  captured collection live.
- A promise of a primitive or class instance is accepted where a promise of a wider type is expected,
  as the same promise. `resolve` and `reject` can be stored and passed on, async functions are
  accepted for `() => void`, module functions can be passed by name to timers and microtasks, and
  generic helpers infer from function, promise and iterator arguments.
- `Promise.any`'s `AggregateError` lists the reasons in `errors`; the list was empty.
- Closures that are stored or returned can change records, class field and constructor arrows can use
  `this`, and function values compare by identity, also as `Set` elements and `Map` keys.
- Generic functions and functions with a rest parameter are values of fixed function types
  (`xs.map(identity)`). Object literal methods can use `this` where the program only calls them on
  their object, and can be `async`. The result of a `console` call can be kept.
- Compound, increment and logical assignments work through getters and setters.
- A caught value can be kept and passed on (`lastError = e as Error`, `unknown` locals,
  `Error | undefined`), an Error's `name` and `message` can be assigned, and custom error classes may
  use `Object.setPrototypeOf`, `Error.captureStackTrace`, `this.constructor.name` and
  `new.target.name`. Reading a built-in Error's `stack` fails at conversion; it gave `undefined`.
  `new TypeError().constructor.name` is `TypeError`; it was `Object`. `return v as Error` and
  `e.errors as Error[]` fail at conversion where the values may be something else; a thrown string
  read back as its text.
- Some non-null assertions compile inside `try` with `catch`: elements proved in bounds, `Map` entries
  found by `has`, and missing values used as numbers or text.
- A loop or callback method may change the array, `Map` or `Set` it iterates, also through the
  callback's collection argument. A loop over `xs.reverse()`, `xs.sort()` or `xs.fill()` whose body
  pushes to `xs` visits the new elements; it iterated a copy.
- `Map` and `Set` take records, arrays, dictionaries, Maps, Sets and Dates as keys, by identity.
  `JSON.stringify`, console output, spread, rest and destructuring work on objects whose fields
  change, and `JSON.stringify` writes unions holding arrays or objects.
- A collection parameter a function keeps in two places, returns after keeping, captures in a closure
  or reads after changing the kept one is one object; each place had its own copy. So are a typed
  array window and the parameter property it was made from, and `byteOffset` of a kept window is its
  offset; it was `0`.
- Programs that need JavaScript's sharing of typed array bytes (`DataView` writes through borrowed
  bytes, live stored windows, identity, aliases) compile. Unsigned `DataView` setters count as writes,
  a `DataView` over a parameter's `subarray` writes into it, and a partial window of a shared typed
  array no longer throws a `RangeError`. Typed arrays take a comparator in `sort` and `toSorted`.
- `fetch` reads `data:` URLs, and body reads of requests, responses and their clones settle in
  Node.js's job order. `Blob` takes BigInt typed arrays and views of shared buffers.
- Case mapping, `localeCompare`, default collators and segmenters work with runtime and default
  locales. Strings support `toString`, `valueOf`, `toLocaleString` and the HTML methods.
- Date formats take any string as `timeZone`, name literal named zones with short and long names,
  read the host's zone from `resolvedOptions().timeZone`, and support the `iso8601` calendar.
  `Intl.supportedValuesOf`, `Intl.getCanonicalLocales` and `supportedLocalesOf` are supported.
  On Windows the time zone follows the user's region, as Node.js's ICU does.
- Comparisons, `typeof`, conditions and string conversions see the real value when a call reset a
  narrowed property or variable.
- `bind`, methods kept in a `const`, `this` and `super` in static members of hierarchies, computed
  member names that are known strings, base constructors that call methods or pass `this` on,
  constructors returning an existing instance, generic overloads, methods changing their collection
  parameters, and class expressions that are constructed, passed or listed where they stand compile.
- Changes made while modules load (counters, static fields, registries, arrays an initializer fills)
  are kept; they were lost. Top-level statements and static blocks can call static methods and change
  static fields.
- JSON modules load (`import data from './x.json' with { type: 'json' }`), and module constants may
  hold `undefined`, `null` and optional values. Module state assigned on first use
  (`if (!x) x = make(); return x;`) may hold a class instance or record.
- `--compile-package` compiles ES module packages, class declarations, object patterns and functions
  written inside `module.exports = { ... }`. Parameter defaults apply to an explicit `undefined`;
  they were dropped. An export of a variable the module changes later fails at conversion; it gave
  the later value.
- Interop: a package's intervals count from the start of each run, and out-of-range timer delays emit
  Node.js's Timeout warnings.
- Generated functions allow only the lints their source shape triggers, so more programs pass Clippy
  with `-D warnings`.
- Properties an object has beyond the type it is used as (`const x = { a: 1, z: 2 }; return x;` as
  `{ a: number }`) are kept where the program can see them: `JSON.stringify`, `Object.keys`, `values`
  and `entries`, `in`, `Object.hasOwn`, spreads, object rest, console output and dynamic values. They
  were dropped without an error.
- A module constant and a type whose names meet in Rust (`const r: R`) compile together.
- Compound, increment and logical assignments update a field of a computed object
  (`map.get(key)!.n += 1`, `rows[i()].n++`). An assignment whose value replaces the object's variable
  (`tail.next = tail = node`) changes the object first read, as JavaScript does.
- `row[sym].x = next()` on a missing entry throws Node.js's `TypeError` inside `try`, after `next()` ran.
- `return cond ? null : { a: 1, b: null }` compiles in async functions, and the value of
  `fetch(x).catch(() => {})` can be read and stored. More `then` callbacks with an `any` parameter compile.
- A `null` field is kept when a record becomes `unknown` or `any`.
- Using a class, `let` or `const` before its declaration has run throws Node.js's `ReferenceError`
  inside `try`, in one file and through import cycles, and fails at conversion where nothing catches it.
- Class registries take writes (`registry.M = Other`), keys that vary (`new registry[k]()`) and generic
  classes.
- Module-level collections can be changed by a function they are passed to, through `for...of` and
  destructuring, and through a namespace value that may be one of several modules.
- A collection read from a record, element or entry and stored elsewhere is shared when something
  changes it, and a module initializer reads other collections as they are when the modules load.
- `CompressionStream` and `DecompressionStream` report Node.js's queue sizes on Linux and macOS
  (`desiredSize` counts from 64 KiB there, from 16 KiB on Windows).
- More small forms compile: `this.items.shift()`, `pop()`, `unshift(...)` and `splice(...)` of an
  array field as statements, `for (const k of this.items.keys())`, nested conditionals that end in
  `null` and `undefined` (`a ? x : b ? null : undefined`), the `length` of an array export read
  through a namespace value, `then` callbacks with a parameter typed `any` (of a primitive), and
  records and tuples holding `Intl` formatters.
- Arrays held in entries change in place: `row[sym]!.push(x)` on a symbol index, `dict[key]!.push(x)`,
  `map.get(key)!.push(x)` and `pop`, also where nothing else in the program shares the array.
- `new registry.M()` compiles for an object literal holding classes (`const registry = { M }`)
  without a constructor type. Using a class as a value before its declaration has run, through
  modules that import each other, now fails at conversion instead of giving another result.
- `fetch(x).catch(() => {})`, and `catch(() => {})` of any promise, compiles where nothing reads the
  value. `then` callbacks with a parameter typed `any` take records and arrays where a copy cannot
  be told from the object.
- Array, `Map`, `Set` and dictionary exports are read through a namespace value that may be one of
  several modules (`n.list[1]`, `n.list.join()`, `for (const x of n.list)`), and `pick()[key()]`
  evaluates the namespace before the key.
- A module-level array, dictionary, `Map` or `Set` changed under another name changes itself, not a
  copy: through an object (`const x = { list }; x.list.push(1)`), a function or async function
  returning it, a constructor or field initializer keeping it, or an element of it
  (`{ v: nested[0]! }`).
- Assigning a property of a missing object inside `try` (`map.get(key)!.x = v`) throws Node.js's
  `Cannot set properties of undefined (setting 'x')`, after evaluating the assigned value.
- A `null` record or string that becomes a dynamic value stays `null` (it became `undefined`), and
  `JSON.stringify` of a record with optional fields that an async function returned lists its
  properties in Node.js's order, or fails at conversion where the order cannot be known.
- Generated code passes Clippy's `redundant_comparisons`, `impossible_comparisons` and
  `vec_init_then_push`, and a string concatenation of more than 256 parts no longer nests a call
  per part, which overflowed rustc's stack.
- Module namespaces cross the entry point: an exported function can take or return a namespace
  (`typeof lib`, an optional one, or an array of them as a result), as the generated public
  `Namespace` enum. A namespace can share a union with a Date, a bigint or several classes,
  converts to a string or number while it may be both `null` and `undefined`, and
  `JSON.stringify` writes a namespace held in an array, a record or a union, also with a key
  list or indentation.
- Overloads may return a member of the union their implementation returns (`function parse(x: string): number; function parse(x: number): string;` over `number | string`), a smaller union of its members, or the type without `undefined`: calls they type narrow the result, as `as` does. A conditional expression as a statement (`ready ? start() : queue.push(job);`) runs as `if`/`else`, and a destructuring assignment of an existing array in a conditional place compiles when its value is not read (`flag && ([a, b] = xs);`). Static fields and `this`-free static methods of a class extending Promise can be read and called through a class extending it. `Atomics.waitAsync` still fails at conversion, now with a message that says why (a wait's timeout order depends on Node.js's start-up time).
- More array writes are shown to stay inside their array, so they compile instead of failing at
  conversion: `a[a.length - 1] = x` and `a[a.length - k]` where the array is known to have `k`
  elements (after `push`, inside `if (a.length > 0)` or a loop over it, past
  `if (a.length === 0) return;`), `a[a.length - 1 - i]`, ring buffers (`buf[i % buf.length]`
  inside `if (buf.length > 0)`, with `#private` or `private` counter fields), `a.length--`,
  `a.length -= k` and `a.length = n` of fields and parameters known long enough, indexes a
  function's callers always pass as integers from 0, `while (a.length <= i) a.push(0)` before
  `a[i] = x`, and `grid[y][x] = v` tested against `grid[y].length`. A literal index counted from
  earlier `push` statements no longer ignores a `pop` in the test around the write (it panicked),
  and an early exit such as `if (i >= a.length) return;` no longer lets a NaN index through.
- The `chinese`, `dangi`, `islamic` and `islamic-rgsa` calendars format dates. The runtime has a
  port of ICU's astronomy code, which matched Node.js on every day from 1000 BC to 3000 AD
  (`node scripts/calendar-check.mjs`), including the far dates where ICU fails to compute a
  Chinese date: there `format` gives ICU's partial text and `formatToParts` throws, as in Node.js.
  A formatter value's `format` now gives that text for failing Hebrew dates too, where it gave
  an empty string.
- Class fields, static fields and module data that the program may leave with holes (a write
  past the end, `delete`, a growing `length`, `new Array(n)` or a literal with holes) hold the
  holes as Node.js does, where they failed at conversion before; fields and data that never get
  holes stay dense. Parameters with holes can be sorted, reversed and shifted and returned after
  a change, and `const b = a.sort()` and `for (const x of a.reverse())` work while the array is
  still read.
- Fixes for reported conversion bugs. `isDeepStrictEqual(d, d)` of an invalid Date is `true`, as in
  Node.js. Named functions passed to `then`, `catch` and `finally`, function expressions called
  where they are written (`(async () => { ... })()`), types declared in functions, `h.err.message`
  of an Error field TypeScript proved set, optional chains through a BYOB request's view, `find`
  with a `never` predicate, and classes in functions using the function's arrays, records, Maps
  and Sets now compile. A class a decorator replaced compares equal to its replacement. A field
  initializer of a class extending Promise that a constructor declaration would hide, a promise
  used as a promise of a wider type, and a module constant holding a thenable a call made fail
  at conversion with a message saying why.
- `request.body` compiles. In a program that reads it (or reads `response.body`, or constructs
  streams, and makes requests or responses), the bodies of the requests and responses it makes are
  byte streams of the streams runtime, made as undici's `extractBody` makes them: a string,
  `URLSearchParams` or `Uint8Array` body is one chunk closed by a microtask, and a
  `ReadableStream` body is that stream (`duplex: 'half'` required for a request). `bodyUsed`,
  `text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()`, `clone()` and `tee()` follow undici,
  job for job, with its errors, and `fetch(request)` checks and pipes the body as undici does.
  `Blob` and `FormData` bodies and `new Request(request)` fail at conversion in such a program.
- Long chains and deep nesting convert. A `+` chain in module data no longer takes exponential
  time, and neither does the emitter on a long arithmetic chain. Chains of `&&`, `||`, `??`,
  comparisons and nested conditionals no longer ask TypeScript to check the whole chain again for
  each link. A deeply nested file converts on a worker thread with a 512 MB stack instead of
  failing with "Maximum call stack size exceeded". The emitter's stack is now 1 GiB, and it accepts
  IR nested up to 4,096 levels. A program with many classes no longer slows the emitter's class
  layout down quadratically. See [Performance](docs/performance.md#large-and-deeply-nested-programs).
- A program can build its own `node:stream` streams: `Readable`, `Writable`, `Duplex`,
  `Transform` and `PassThrough`, from options or as subclasses, in byte mode or object mode (the
  chunk type is the class's type argument), with their events, backpressure, `pipe`, `pipeline`
  and `finished`, mixed with node:zlib's streams. They run on a port of Node.js's
  `lib/internal/streams`, compared against Node.js with random event-log scenarios.
  `Readable.from`, `for await` over a stream, `setEncoding` and `compose` still fail at
  conversion.
- More decorators compile. A class decorator may return another module-level class
  (`return Fallback;`): the decorated class's name then names that class everywhere, as in
  JavaScript. A class decorator may apply a mixin to its target (`return wrap(target);`).
  Decorators on classes in functions may use `context.access`, `context.metadata` (always
  `undefined` on Node.js) and decorate `#private` members, and their factories may take arrays,
  tuples and object types of primitives. `this.x = this.x + 1` before a constructor has set every
  field no longer trips Clippy's `assign_op_pattern`.
- Converting a module namespace (or a union holding one) to a string or a number, or comparing
  it with `==` to a number, now throws Node.js's `TypeError: Cannot convert object to primitive
  value` instead of failing at conversion. `import()` paths built from templates or `+` whose
  parts are finite unions of literals select their module, and an alternative that is a relative
  path naming no file rejects with Node.js's `ERR_MODULE_NOT_FOUND` error and timing.
- Event loop and promises: a `catch` or `then` rejection handler of another result type may be
  async or return a promise (`load().catch(async (e: Error) => e.message.length)`); the derived
  promise adopts it with Node.js's jobs. So may an async function returning a promise of a narrower
  value. `find` and `filter` with a predicate proving several union members (`x is string | number`)
  give the smaller union. In a graph with top-level `await`, top-level code can call
  `process.nextTick`, run in Node.js's ES module order. The test harness now runs Node.js's side as
  an ES module, as `node entry.ts` runs the program, so the first call sees the same order of ticks
  and promise jobs as compiled code. The docs now say which `DecompressionStream` and
  `CompressionStream` timings are not exact.
- Classes extending Promise: `all`, `allSettled`, `withResolvers` (destructured) and `try` through
  the class construct it as Node.js does, and the statics and combinators also work through a class
  whose species is `Promise`. `instanceof Promise` of an object of the class is true. A class can
  extend a class extending Promise; it is its own species, and inherits the members, constructor
  and field initializers of the classes above it. `Promise.all` and `Promise.allSettled` gather
  into a shared array where the program shares arrays of that type (this failed at conversion).
  Thenable literals can copy methods from a `const` holding what a literal-returning call made, and
  the remaining thenable conversion failures (getters of mixed signatures, keys computed at run
  time, methods spread from a parameter, `declare`d thenables) name what fails.
- `Intl.Segmenter` with `granularity: 'word'` compiles, with `isWordLike`. The runtime ports ICU4C's
  word break iterator and its Thai, Lao, Burmese, Khmer, Chinese and Japanese dictionary engines and
  runs them on the rules and dictionaries of Node.js's ICU data, so the boundaries match Node.js
  (over 400,000 random texts). It adds about 4.1 MB to the generated source. `containing` fails at
  conversion in a program that segments by word, where ICU's own `containing` can differ from
  iteration.
- Small conversion failures cleared: `this` and `new this()` in static methods of a class nothing
  extends, overloads returning the implementation's type, fields redeclared with an initializer,
  `declare` fields restating an inherited type, `return;` in constructors, a caught value narrowed
  to `Error` used as a value, `const err = e as Error`, destructured catch bindings, a caught value
  passed to an `unknown` parameter, `thisArg` of built-in callback methods, and mixins applied in a
  function to locals and parameters.
- Fixes for code that converted to wrong output, failed inside the compiler, or failed at
  conversion although valid. `x === undefined ? null : x` typed `Error | null` is an optional
  Error again (it was an Error whose thrown value was `null`, so a later `=== null` test was
  false). `String(c ? xs : undefined)` of a local array, `[...ta.keys()]`, `values()` and
  `entries()` of typed arrays, `new Task<number[]>(...)` of a generic class extending Promise,
  `typeof Named` of a module-level class expression as a type argument, `console.log([kennel(),
  Dog])` of class values, a method passed to a program function whose object is made where it is
  passed (`report(new Intl.Collator(locale).compare)`), `sort` with a comparator calling an owned
  function value, and `Atomics.isLockFree` in a program with no buffer views now compile and match
  Node.js. The emitter reads IR nesting up to 1024 levels (a union of a few hundred `Intl` locales
  went past `serde_json`'s limit of 128). The zstd callbacks on `wasm32` keep their function's
  captured environment alive while they run. `f === g` of two names of functions the program
  declares compiles; other comparisons of function values, and writing an Error's `name`,
  `message`, `stack`, `cause` or `errors` outside its class, fail at conversion with a reason
  (the second used to panic at run time). A `forEach` callback that changes the array of numbers,
  booleans or strings it iterates compiles and matches Node.js (it made Rust that did not
  compile); other array callbacks that change their array fail at conversion.
- `createZstdCompress` and `createZstdDecompress` of `node:zlib` compile on the zlib stream runtime,
  pass for pass as Node.js's `ZstdContext` runs, with Node.js's chunks, events and errors (on
  `wasm32` they drive the handle of a Node.js stream). `util.promisify` takes `zstdCompress` and
  `zstdDecompress`. `finished` of `node:stream` and `node:stream/promises` compiles for node:zlib
  streams. The callbacks of `pipeline`, `finished` and `close` now get `undefined` when nothing
  failed, as in Node.js, rather than `null`; a callback typed `(error: Error | null)` fails at
  conversion. `ReadableStream.from` takes the iterators of arrays, Maps and Sets.
  `CompressionStream` and `DecompressionStream` are now built as Node.js builds them: a zlib
  stream of that runtime behind a port of Node.js's webstreams adapters. A write resolves when
  zlib takes the chunk, the last chunk gets zlib's finishing flush, and bad or truncated data
  written in several chunks errors the writer, the reader and `close()` as in Node.js.
- `TextDecoder('iso-2022-jp')` compiles and decodes as Node.js does (ICU's converter, ported, with
  its stream and `fatal` behavior). `util.isDeepStrictEqual` compares objects that refer to
  themselves with Node.js's memo algorithm, including the process-wide switch after the first
  cycle; it now rejects sets of objects and maps with object keys, which it compared by identity.
  `Atomics.wait` compiles (`"not-equal"`, or `"timed-out"` after its timeout), and BYOB readers
  read into typed arrays of every kind, filling whole elements as Node.js does.
- No element write panics at run time any more. A write at an index known only at run time
  (`a[i] = x`) compiles to the dense array when the program shows it lands inside the array or at
  its end: a test against the length (`for (let i = 0; i < a.length; i++)`, `if (i <= a.length)`, an
  early exit), an `indexOf` result tested `>= 0`, an iteration index, an appending loop over a local
  made `[]`, or a literal no greater than the length the array is made with or was pushed to. Other
  such writes make a `const` or `let` local an array with holes, and fail at conversion on fields,
  module data and other arrays, as do length changes that may grow such an array and writes of an
  array with holes whose index may not be an integer from 0 (see
  [Writes past the end](docs/language/arrays.md#writes-past-the-end)).

- `zstdCompressSync`, `zstdCompress`, `zstdDecompressSync` and `zstdDecompress` of `node:zlib`
  compile and give Node.js's bytes, errors and callback timing. They use Node.js's zstd 1.5.7, the C
  library, through the `zstd-safe` and `zstd-sys` crates, so a program that uses them needs a C
  compiler to build. Parameters are literals or constants, checked by zstd at run time as in
  Node.js. `scripts/zstd-compare.mjs` checks them against Node.js on generated inputs. On `wasm32`
  they call Node.js's own `node:zlib`.
- Function values: a class's method that reads `this` first, or a built-in method, passed to a
  built-in caller without its object throws Node.js's `TypeError` when called. Arrows in `let`
  locals and class fields have their `name` and `length`, and `String(f)` of a declared function
  gives the source text Node.js prints when it runs the TypeScript file. A namespace can share a
  union with one class or array type (`typeof ns | Box`). A declared symbol field can be a narrower
  union than its record's open symbol index. In interop mode, reading a property of a caught package
  object that has a custom prototype, accessors or symbol keys gives its value in JavaScript
  (getters run) rather than `undefined`, and so do writes, key lists and `JSON.stringify` of it.
- More arrays with holes compile. An array can store `undefined` alongside its holes
  (`Vec<Option<Option<T>>>`), and every read tells them apart as Node.js does. Functions can leave
  holes in, change and return the arrays with holes their callers lend them, and `sort()` and
  `reverse()` results can be kept by a local or iterated. A write that always goes past the end of
  an array that cannot hold holes (`a[a.length + 1] = x` on a field) fails at conversion instead of
  panicking, and holes in arrays of `null`-able elements, which read `null` as a hole, fail at
  conversion.
- Shared ArrayBuffers cover more of JavaScript. `BigInt64Array` and `BigUint64Array` can be views, with
  the `DataView` bigint methods. Resizable buffers (`maxByteLength`, `resize`), views that track their
  buffer's length and views out of bounds behave as in Node.js. Views support `copyWithin`, `sort` and
  `reverse`, and their methods throw Node's `TypeError` when the view is out of bounds. `for...of`
  and callback methods read a view live while the statement writes it. An optional view compares
  with a view by identity. A `SharedArrayBuffer` and `Atomics` (except `wait`) work as they do with
  one thread.
- The cycle collector reclaims more cycles through suspended computations: a `const` object a
  nested function captures (kept in a cell the frame traces), a local an `if` condition tests, a
  `yield*` delegate, the values `Promise.all` and `Promise.allSettled` gathered before the other
  inputs settle, the promises of requests waiting in an async generator's queue, the class
  instance a promise was rejected with, and the adapter of an erased generator.
- More of `node:util` and of streams compile. `util.callbackify` of the program's async functions
  calls back from `process.nextTick` as Node.js does. `util.inherits(B, A)` of two classes becomes
  `class B extends A` where nothing can tell them apart. `util.inspect` and console output show
  unions holding objects (`string | number[]`, `Point | Cat`). `ReadableStream.from` takes objects
  of classes with a `[Symbol.asyncIterator]` or `[Symbol.iterator]` method, and other streams,
  getting the iterator at once and cancelling through its `return`, as Node.js does. Sources, sinks
  and transformers built elsewhere may have optional callbacks and may be a union of classes. The
  ISO-2022-JP decoder stays unsupported: measured against Node.js, WHATWG's decoder handles escape
  sequences differently.
- More class features match Node.js. Classes inside arrays and Maps print as `[class Dog]`,
  `[class Dog extends Animal]` or `[class (anonymous)]`. Mixin applications can be passed and stored
  as class values, and an application in a function can be used as a value (each call makes a new
  class). A class extending Promise may name one value type (`extends Promise<number>`), call
  `finally` in its own methods, and use `race` and `any` through the class. `name` and `typeof` of a
  class a call returns from a function work. A module using `node:util` can now hold classes as values.
- Fixes where compiled code differed from Node.js or the compiler stopped with an internal error.
  With `noUncheckedIndexedAccess` off, a local or field assigned an element read past the end
  stays `undefined` instead of panicking. `p.catch(h)` and `p.then(undefined, h)` whose handler
  returns another type compile. `find` and `filter` with an inferred type predicate over a union
  array (`x => typeof x === 'string'`, `x => x instanceof Box`) give the narrowed member. A
  promise callback capturing several union values builds warning-free under Clippy. node:zlib
  takes a `DataView`. `class X<T> extends Promise<T>` works as `X<undefined>` and `X<void>`.
  `instanceof` of a generic class with static members, and class values beside node:util calls,
  compile. A conversion error in a member of a class extending Promise, or in code generated
  for a class value, points at that member or class instead of the start of the file. `await p` of a
  `Promise<T> | undefined` awaits the promise when it is set (a rejection throws into the catch
  clause) instead of passing the promise on as a value.
- More common TypeScript compiles and matches Node.js: `const { done, value } = await reader.read()`
  (also of `response.body`) and other destructuring of a call's result whose fields hold arrays,
  typed arrays, Maps or Sets; `String(x)`, templates and `join` of arrays, of optional arrays and of
  arrays mixing numbers, strings and booleans (`[n, n, text].join(' ')`); `===` between a host
  object or class instance that may be `undefined` and a defined one; a function given to a local
  declared as a union (`const one: string | Fn = n => n - 1`); `Boolean(x)` of any value a
  condition takes; `new X();` as a statement; `PromiseLike<T>` results in a program with no
  thenable class (a promise); `p["x"]` of a class instance (as `p.x`); `e?.method().x` of an unnarrowed caught value;
  and destructuring assignments used as values in the right operand of `&&`, `||` or `??`, a branch
  of `?:`, a loop condition or after a call, which now run in place. Changing a collection
  destructured from a record, and destructuring an existing array there, fail at conversion with a
  message that says why.
- More of `node:zlib` matches Node.js. `DecompressionStream('brotli')` compiles, with Node.js's chunks
  and errors, and the `TypeError` a damaged zlib stream gives now carries zlib's `code`. Brotli
  compression takes `BROTLI_PARAM_LARGE_WINDOW`, with the encoder's large window hashers ported.
  `util.promisify` takes `deflate`, `deflateRaw`, `gzip` and `brotliCompress`. The stream classes
  (`createGzip`, `createGunzip`, `createBrotliCompress` and the others) compile, with `write`, `end`,
  their events, `pipe` between them and `node:stream`'s `pipeline`, in Node.js's order.
- A program that constructs streams can also read `response.body`. The body is a byte stream of the
  streams runtime, made as undici makes it. It can be read, piped into the program's own streams and
  iterated. `bodyUsed`, `clone()` and `text()`, `json()`, `arrayBuffer()`, `bytes()` and `blob()`
  follow its locked and disturbed state, as in Node.js. Its `tee()` still fails at conversion.
- Byte streams support BYOB readers (`getReader({ mode: 'byob' })`, reading into a `Uint8Array` or
  a `DataView`, with `min`), BYOB requests (`controller.byobRequest`, `respond`,
  `respondWithNewView`), `autoAllocateChunkSize` and `tee()`, `response.body.tee()` included. The
  streams runtime ports Node.js's byte controller statement for statement, over shared
  `ArrayBuffer`s, so reads transfer buffers and fail with Node.js's errors. BYOB reads into other
  typed arrays fail at conversion.
- More programs now match Node.js. Web Crypto takes Node.js's experimental SHA3-256, SHA3-384 and
  SHA3-512 as the hash of HMAC, PBKDF2, HKDF, ECDSA and RSA keys, literal or computed at run time,
  with its `ExperimentalWarning`, its explicit HMAC `length` and no JWK `alg`. A
  `CompressionStream` or `DecompressionStream` format cast from a string that is not a format
  throws Node.js's `TypeError` (code `ERR_INVALID_ARG_VALUE`) instead of decoding as gzip, and
  `'brotli'` throws an error naming it as unsupported. `xs.map(String)` and `xs.map(Boolean)` over
  arrays of unions no longer stop the emitter. The string comparison test harness builds modules
  that need crates (such as `jiff` for local dates) with Cargo.
- Valid TypeScript that gave Rust Clippy rejects or failed with an internal error now compiles:
  `x === true` and `x === false` (now `x` and `!x`), a local whose first value is replaced before
  any read, empty parameter defaults (`peers: Cell[] = []`, `''`, `0`, `false`, now
  `unwrap_or_default()`), a local TypeScript narrowed to `undefined` in an array, `find` over an
  array of function values, `join` of arrays of arrays (`(await Promise.all(rows)).join()`),
  `String`, templates, `join` and `toString` of tuples (also `first?.join()` of an optional one),
  `e?.method()` and `e.list().length` of a caught value that is not narrowed, `throw { ...data }`
  of a module record, and destructuring assignments from arrays that may be shorter into targets
  that admit `undefined` with `noUncheckedIndexedAccess` off. Throwing a module record itself, and
  destructuring a possibly missing element into a target that excludes `undefined`, fail at
  conversion with a message that says why.
- Arrays with holes can be passed to functions of the program, which read them, and returned
  from them: the parameter or result holds the holes too. `reverse` of such an array works, and
  `sort` or `reverse` can be used as a value read at once (`a.sort().join()`).
- A module namespace can share a union with numbers, strings and booleans (`typeof ns | number`):
  the union holds it as a member of its own, told apart by `typeof`, `===`, truthiness and
  narrowing. `Object.entries` of a namespace now lists function exports as `[name, function]`
  pairs, and `Object.values` of functions of one signature beside other values gives a union of
  them. Tuples can hold functions, and a narrowed union converted to a string only converts the
  members it can hold.
- `(e as Error).message` and `.name` are strings again in catch clauses and rejection handlers that
  only Errors can reach, also in programs that throw or reject with primitives or data elsewhere,
  and in every program that uses streams. The compiler works out what each `try` block and each
  `.catch` or `.then` handler can receive by following calls, awaited promises and rethrows, and
  keeps reading the value as possibly `undefined` (or failing at conversion where it is used as a
  string) where a primitive or data may arrive. Catch clauses that no thrown class instance can
  reach also skip the dispatch over thrown classes.
- Reference cycles through a suspended body's locals and through promise combinators are
  reclaimed. An async function or generator moves the locals it keeps across an `await` or a
  `yield` (an array copied to iterate, the loop's element, a new object) into its frame while it
  waits, and the reactions of `Promise.all`, `allSettled`, `race` and `any` are traced. A promise
  found alive through a handle the collector does not trace becomes a candidate again when that
  handle goes away, so a cycle through a `then` or combinator result no longer survives a
  collection that ran while a job held it.
- Shared `ArrayBuffer`s: typed arrays of several kinds and `DataView`s over one buffer
  (`new Float32Array(bytes.buffer)`), views over part of a buffer (`new Uint16Array(buffer, 4, 3)`),
  views kept in fields and arrays, and `transfer`/`transferToFixedLength`/`detached` now compile
  and match Node.js, including its RangeErrors and detached-buffer TypeErrors. The kinds a program
  needs become views of a shared buffer for the whole program; other programs compile as before.
- Classes extending `Promise` compile: Node.js constructs the subclass for each `then`, `catch` and
  `finally` and takes extra jobs when an object of it is awaited or resolved with, and the compiled
  program does the same, in the same order. Class instances and classes can be `Map` keys and `Set`
  elements, compared by identity in insertion order. Each mixin application is a class of its own
  (`Tagged(User) === Tagged(User)` is `false`), and mixin and decorator classes take JavaScript's
  `name` (`''` for an anonymous class expression) and print with the nearest named class; these
  names were wrong before. Printing a class inside an array or Map now fails at conversion instead
  of printing a generated object.
- Brotli compression compiles, byte for byte Node.js's output at every quality:
  `brotliCompressSync`, `brotliCompress` (with `params` written as literals or `constants`) and
  `CompressionStream('brotli')`. The runtime ports the encoder of Node.js's bundled Brotli 1.2.0
  statement for statement; `scripts/brotli-compare.mjs` checks it against Node.js on generated
  inputs. Large windows, `createBrotliCompress` and Zstandard compression still fail at
  conversion.
- `Intl.Collator` (`compare`, also passed to `sort`, and `resolvedOptions()`, with `sensitivity`,
  `caseFirst`, `collation` and `numeric`), `localeCompare(that, locales, options)`, and
  `Intl.Segmenter` with grapheme and sentence granularity (`segment(text)` iterated, `containing`,
  `resolvedOptions()`), on ICU4X 2.4 with data for the locales the program names. They match
  Node.js on random text in every other locale; word segmentation, `ignorePunctuation`,
  `usage: 'search'`, the `emoji` collation and Assamese, Konkani, Marathi and Odia collation
  still fail at conversion, where ICU4X differs.
- A method can be passed as a callback without its object (`dates.map(fmt.format)` for
  `Intl.NumberFormat` and `Intl.DateTimeFormat`, `apply(shape.describe, 3)`, `xs.map(Shape.twice)`,
  `xs.map(parseInt)`, `promise.then(P.show)`) when it does not use `this`. A method that uses `this`
  fails at conversion with a message saying Node.js would throw. `f.name` and `f.length` of a
  function the program declares are now supported, and `String(f)` names why it fails.
- Fixes for programs that compiled and then behaved differently from Node.js: a constructor's
  `p.then(v => { this.x = v; })` wrote a copy of the field, so the object never changed; an abort
  listener on a `WritableStream` controller's `signal` that captured the controller panicked
  (function values held by host listeners, canvas and `node:zlib` callbacks, borrowed callbacks
  and `FinalizationRegistry` cleanups dropped their captures' environment); and
  `(e as Error).message` of a thrown primitive gave its text instead of `undefined` (now exact
  where the value converts, and a conversion error where it is used as a string). `Promise.all`
  of promises of nothing (`Promise.all(items.map(async i => { ... }))`), the comma operator as a
  value, and array callbacks over arrays of function values (`fns.map(f => f())`) are supported.
- `PromiseLike<T>` values work beyond `await`: `Promise.resolve`, the combinators, an async
  function's `return`, a promise's resolving function and direct `then` calls take a promise as
  itself and adopt a class instance one job later, as Node.js does. The classes such a value may
  hold no longer need a common base class. At load time, top-level `await` accepts an immediate
  and a timer pending at once where Node's loop fixes their order. `JSON.stringify` of a
  namespace skips exports that hold `undefined` and accepts indentation with array index exports
  already in a plain object's order, and `Object.values` of a namespace lists function exports
  of one signature.

- Classes as values: `const list = [Dog, Cat]`, `flag ? Dog : Cat` and `for (const c of [Dog, Cat])`
  work without a declared constructor type, through the union TypeScript infers (`new`, `name`,
  `instanceof`, `===`). Generic classes can be given for a constructor type naming their type
  arguments, `new (...args: any[]) => T` takes the arguments its `new` expressions pass,
  overloaded construct signatures and unions of constructor types work, classes can be `WeakMap`
  keys and `WeakSet` elements, and the modules declaring them may import each other. `Dog.name`
  compiles, and `console.log(Dog)` prints `[class Dog]` as Node.js does. Converting a class to a
  string, classes as `Map` keys or `Set` elements, and `Promise` subclasses fail with messages
  that say why.
- Typed arrays held by other values can change: element writes into an array of typed arrays
  (`rows[0]![i] = v`, compound writes and increments) and `crypto.getRandomValues(rows[0]!)`
  share the typed array kind, and `crypto.getRandomValues(this.words)` fills a class field.
  `structuredClone(x, { transfer: [x.buffer] })` moves a typed array local into the clone and
  leaves it detached. `crypto.subtle.digest` takes Node.js's experimental SHA3 digests (with its
  `ExperimentalWarning`) and rejects `cSHAKE` names as Node.js does, where a name computed at run
  time silently rejected before. `wrapKey`/`unwrapKey` with an algorithm that cannot encrypt
  (`'HMAC'`, ...) reject with Node.js's `NotSupportedError`. SHA3 hashes elsewhere and
  `string`-typed algorithm names of other operations fail at conversion with the reason.

- Byte streams (`new ReadableStream({ type: 'bytes', ... })`) read by default readers,
  `for await`, `pipeTo` and `pipeThrough` compile, in Node.js's job order and with its errors.
  `enqueue` takes a new `Uint8Array` nothing else can see, since Node.js detaches the chunk.
  BYOB readers, `byobRequest` and `autoAllocateChunkSize` still fail at conversion.
- `ReadableStream.from` takes arrays, strings, Sets, Maps and sync generators, wrapped as
  Node.js wraps them (an async generator returning `yield* iterable`), so values arrive in
  Node.js's job order. Async generators returning nothing may `return undefined;` and
  `return yield* inner;`, which await the value as in Node.js.
- `console.log`, `console.error`, `console.dir` and `util.inspect` show arrays of strings,
  numbers, booleans and symbols (optional elements and holes too) as Node.js does: one line when
  they fit in 80 columns, aligned columns past six entries, `<n empty items>` and `... n more
  items`; they failed at conversion before. Typed arrays now break lines at 80 columns, as
  Node.js does, instead of 128. Arrays that may have holes take compound element writes
  (`a[i] += 1`, `a[i]++`), compound `length` updates (`a.length++`), `indexOf` and
  `lastIndexOf` with a start index, and callbacks that read the array as their last argument.
- Destructuring assignments work as values anywhere their statement allows them to run first
  (`f([a, b] = [b, a])`, conditions, templates), with targets that run code (`[f().x] = ...`),
  object rest into fields (`({ a, ...this.rest } = o)`), and from generators and other iterables
  into fields, elements and defaults, one value at a time and closing the iterator as Node.js
  does. `for` loop updates destructure with defaults, rest elements and nested patterns. Symbol
  entry updates give values in the same places (`String(row[k]!++)`). Module-level `var`, `let`
  patterns and top-level destructuring statements become module state, and a function's `var`
  that closures read only after an assignment no longer needs an initializer.
- `Intl` covers more of Node.js: `Intl.NumberFormat`'s scientific and engineering notation,
  exact formatting of strings and `bigint`s (`format('12345678901234567890.5')`, also
  `bigint.toLocaleString`), `Intl.RelativeTimeFormat`'s `formatToParts` and formatters held as
  values with a unit known at run time, `Intl.DisplayNames` of region, script, currency and
  date-time field codes known only at run time (from tables of ICU's names) and as values, the
  `islamic-umalqura` calendar, `formatToParts` with the Hebrew calendar and Coptic eras, and date
  options that spread records or choose between object literals with a condition. These failed
  at conversion before.
- `node:zlib` compression (`deflateSync`, `deflateRawSync`, `gzipSync` and their callback forms,
  with `level`, `windowBits`, `memLevel` and `strategy`) and `CompressionStream('gzip' |
  'deflate' | 'deflate-raw')` now compile, byte for byte Node.js's output: the runtime ports the
  deflate of Node.js's bundled Chromium zlib, whose output no longer depends on the processor.
  `util.deprecate` of a declared function now compiles, writing Node.js's warning on the next
  tick once per wrapper or code; timer warnings now print `(node:<pid>)` and Node.js's
  `--trace-warnings` hint. Brotli compression, `Intl.Collator`, `Intl.Segmenter` and file I/O
  in top-level `await` still fail at conversion; the docs give the measurements against Node.js.
- The documentation site has a [playground](https://christophervr.github.io/ts-to-rust/playground):
  it converts a snippet, several files with relative imports, or an uploaded folder (with its
  `tsconfig.json`) in the browser, with the real front end bundled for a Web Worker and the
  native emitter built for WebAssembly (`native/wasm/`, built by
  `scripts/build-playground.mjs`). It shows each stage: the files TypeScript checked, the IR, the
  Rust with its embedded runtimes folded, the `.deps.toml`, the time each stage took, and a
  rejected program's diagnostic at its position in the editor. Share links carry the files in
  the URL's hash. npm packages, compile-time evaluation of module data and
  `import.meta.resolve` fail closed there with the reason. How it works and the playground
  page explain the pipeline with a diagram.
- The Tree-sitter project graph (`ts-to-rust-graph`) and its dependencies are behind the
  `graph` Cargo feature, on by default; the emitter library builds without it.

- `console.log`, `console.dir`, `util.inspect` and `util.format` show objects as Node.js does:
  arrays, records, class instances, maps, sets, dates and typed arrays, nested, with Node.js's
  line breaking, grouping and `[Circular *1]` markers, and `util.inspect`'s `depth`, `compact`,
  `breakLength`, `sorted`, `showHidden`, `maxArrayLength` and `maxStringLength` options. `%o`,
  `%O` and `%j` format objects. `util.isDeepStrictEqual` compares records, class instances,
  maps, sets, dates and typed arrays. These failed at conversion before.
- More uses of a caught value that is not narrowed compile in programs that throw class
  instances: `e.key = value` changes the thrown object's field, gives an `Error` an own property
  (`JSON.stringify`, `Object.keys` and later reads see it, also after a rethrow) and throws
  JavaScript's `TypeError` for a primitive; method calls may leave out optional arguments and pass
  arguments with effects; array fields can be read where a copy is not observable (`length`,
  elements, `join`, `String`, `JSON.stringify`); `Object.hasOwn(e, 'message')` is right for any
  class extending `Error`; and `const m: string = (e as Error).message` compiles when every
  thrown class has a string `message`. An uncaught object prints as Node.js's `util.inspect`
  shows it with nested arrays and class objects, a `[Symbol.toStringTag]`, grouped columns and
  depth 5, and so does uncaught thrown data (it printed `[object Object]`); an uncaught primitive
  prints Node.js's `--trace-uncaught` hint after its text.
- Console output, `util.inspect`, `util.format` and uncaught thrown objects share one port of
  Node.js's `util.inspect`, so generated programs carry one copy. Array entries grouped in
  columns are measured as Node.js's ICU measures them (wide, combining and Hangul jamo
  characters), uncaught objects and data included, and holes in uncaught thrown data print as
  `<n empty items>` instead of `[object Object]`.
- Node.js's errors have their own properties: `node:fs` errors their `errno`, `code`, `syscall`,
  `path` and `dest` (`e.code === 'ENOENT'`, also through `NodeJS.ErrnoException`, now declared
  for programs without `@types/node`), `node:zlib` errors their `errno` and `code`, and internal
  errors such as streams' `ERR_INVALID_STATE` their `code`; `JSON.stringify` and `Object.keys`
  see them. `e.code` of these errors read `undefined` before. `renameSync` and `copyFileSync`
  errors name both paths, `rmSync` of a directory throws Node.js's `SystemError
  [ERR_FS_EISDIR]`, and `crc32`'s range errors have the code `ERR_OUT_OF_RANGE`, as in Node.js.
- A caught object of a class extending `Error` enumerates its own properties as in Node.js
  (`JSON.stringify(e)` gave `{}`), its fields and a `name` its constructor assigns among them,
  also in programs that throw objects of other classes. A caught value that is not narrowed
  supports `e.method(...)`, `'key' in e`, `e.constructor.name` and `e.constructor === C`,
  dispatched over the thrown classes. An unhandled rejection whose reason is not an `Error`
  prints the first line of Node.js's `UnhandledPromiseRejection` error.

- JavaScript packages: a function or constructor that shuffles its arguments in an opening `if`
  (fflate's `if (typeof opts == 'function') cb = opts, opts = {};` in `Inflate`, `Deflate` and
  the other streams) types the argument and the parameter after the prologue separately, so
  `new Inflate(cb)` and `new Inflate()` compile instead of failing with `conflicting types:
  fn | record`. Calls that pass both a callback and an options object for the same parameter
  still fail closed, with a diagnostic naming the prologue's test.
- A type that holds an `Intl` formatter without a run-time value (`Intl.RelativeTimeFormat`,
  `Intl.DisplayNames`) fails at conversion with an error that names the formatter, instead of
  listing its `resolvedOptions` method. A `Map` or `Set` with an unsupported value names it.
- Compiled JavaScript packages: an element read of an array that may be `undefined` at an index
  that may be `undefined` (xpath's `nodeAt(this.nodes, this.iteratorIndex)`, fields a
  constructor sets only for some results) reads `undefined` for the missing index, as an array
  that is always present already did, instead of failing with "no evidence".
- Compiled JavaScript packages: a class method that only a same-named program function or record
  field keeps, and that no package or program call reaches (xmldom's
  `ElementAttributes.getLocalName` in a program with its own `getLocalName`), is left out
  instead of failing with "cannot infer the type of parameter i: no evidence".
- With `--compile-package @xmldom/xmldom`, lib.dom's node types (`Element`, `Document`, `Node`,
  `ParentNode`, `ChildNode`, `NodeListOf`, `Attr`, ...) in the program name the compiled xmldom
  classes, so code typing xmldom's trees with the DOM's interfaces (parse with `DOMParser`
  options, read elements, attributes and text, build nodes, serialize) converts and matches
  Node.js. A read or call through a member lib.dom declares present that xmldom may leave
  `null` is asserted (JavaScript throws there); other differences, other values cast to these
  types and DOM types without xmldom compiled fail at conversion. An optional chain to a
  `T | null | undefined` result keeps `null` apart from the chain's `undefined`, `x ?? y` of
  such a call evaluates it once, a class value cast through `unknown` back to its own type is
  the value itself, and a function whose `try` assigns a local read after it builds
  clippy-clean.
- `new Uint8Array(dt.buffer, dt.byteOffset)` (and `new Uint8Array(dt.buffer)`) gives back the
  whole buffer behind a window a function returned (`return buf.subarray(0, end)`), sharing its
  bytes as in JavaScript. The compiler must prove that the buffer starts at its first byte. That
  proof follows locals, parameters and class fields back to where the bytes were made. fflate's
  streaming `Inflate` uses this. A read-only `subarray` of shared bytes that only a later `set`
  consumes, with nothing in between that can write bytes, is copied exactly (fflate's rolling
  window). Windows that may start inside their buffer, other offsets, and windows written or read
  after their buffer is taken fail at conversion with the rule they break.
- Values typed only as `PromiseLike<T>` (or `Promise<T> | Thenable`) can be awaited: `await` checks
  at run time whether it holds a promise or an instance of the program's thenable classes, and
  calls the instance's `then` in a job as Node does. Promise-forwarding `then` methods can be
  overridden by subclasses that forward too, can be non-generic, and can test their callbacks;
  thenable field initializers using `this` work in generic classes and derived classes without a
  constructor. Stored import promises (`const p = import('./m.js')`) can be passed, raced and
  kept, and `import(path)` namespaces and promises can be stored and returned.
  `JSON.stringify(ns)` takes a key list and indentation. Top-level `await` can wait for
  `setInterval`, `setImmediate` and `queueMicrotask` where Node's order is deterministic.
- Reference cycles through pending promise reactions and suspended generators are collected: the
  values a `then`, `catch` or `finally` callback, an async function, a generator or an async
  generator captured are kept in a frame the collector traces through the pending promise, the
  waiting async function or the generator object (`this.ready.then(() => this.render())`, an async method
  awaiting a promise its object holds, a tree node holding a generator over its children), so
  such cycles no longer leak when the promise never settles or the generator is abandoned, and
  `FinalizationRegistry` cleanups run for them.
- `BigInt64Array` and `BigUint64Array` support `set`, `fill`, `join`, `indexOf`/`lastIndexOf`/
  `includes`, `at`, `sort`/`reverse`, `toSorted`/`toReversed`/`with`, the callback methods
  (`map` and `filter` make a new array of the same kind), `from`/`of`, compound element
  assignment (a missing element throws Node's `TypeError`), string conversion, `JSON.stringify`
  (a `TypeError` unless empty) and `subarray` views. `console.log` shows typed arrays as
  `util.inspect` does. A `subarray` view of a typed array local that stays in use shares its
  elements (writes show through both, `byteOffset` and `buffer.byteLength` are the window's),
  including for `crypto.getRandomValues`; `x.set(x.subarray(...))` reads its source first, and
  `for...of` over a typed array the body changes reads the current element at each step.
  `bigint[]` supports `join`, `indexOf` and `includes`.
- Core language forms that failed at conversion now compile, matching Node: destructuring
  assignments to existing names, fields and elements (`[a, b] = [b, a]`, `({ x, y } = point)`,
  nested patterns, defaults, rest, as a statement, a declaration's value, a returned value or a
  `for` loop update), `for...of`/`for...in` heads assigning an existing target (`for (x of xs)`,
  `for (this.cur of xs)`, `for ([k, v] of map)`), function-scoped `var` (hoisting,
  redeclaration, reads after the declaring block, closures in a loop sharing one binding,
  `undefined` before assignment through a closure), and symbol index entry updates used as
  values (`const old = row[k]!++`, `x = (row[k]! += 2)`). Function values stored by a library
  method (`fns.push(() => i)`) share the locals they capture. `for (const _ of [1, 2, 3])` no
  longer emits Rust that fails Clippy's `unnecessary_to_owned`, and a `for...of` binding the
  body never reads is `_`.
- Local arrays can have holes: array literals with elisions, `new Array(n)` without a fill, writes
  past the end, `length` assignments and `delete a[i]`. Holes read as `undefined`, are not own
  elements for `in` and `Object.hasOwn`, are skipped by `forEach`, `map` (which keeps them),
  `filter`, `some`, `every`, `reduce`, `indexOf` and the like, sort last, and print as `null` in
  JSON. `map` and the find family over a shared array their callback changes follow the
  specification (holes in `map`'s result, `undefined` for removed elements), and a callback that
  changes the array can take it as its third argument.
- `Intl` formatting covers more of Node.js: `formatToParts`, `formatRange` and
  `formatRangeToParts` of `Intl.NumberFormat` and `Intl.DateTimeFormat`; formatters as values
  (variables, fields, maps, parameters, returns, callbacks); the whole `resolvedOptions()`
  record; `Intl.ListFormat`; and `Intl.DisplayNames`' `of` with literal codes. `Intl.Collator`
  and `Intl.Segmenter` fail at conversion with a clear message.
- `node:util` is supported: `promisify` of node:zlib and node:fs callback functions, `setTimeout`,
  `setImmediate` and the program's own callback functions; `format` and `inspect` of primitives;
  the `types` checks; `isDeepStrictEqual` of primitives and arrays; and the `TextEncoder` and
  `TextDecoder` re-exports. Streams the program constructs work across modules, take sources,
  sinks, transformers and strategies built elsewhere (class instances, whose methods see the
  object as `this`), the pipe `signal` option and the writable controller's `signal`,
  `ReadableStream.from` of an async generator, a `DecompressionStream` format of a union, and
  chunk types of `any` the callbacks show.
- Classes are constructor values: a class (also one declared in a function, or returned as
  `return class { ... }` from a function declared to return a constructor type) can be passed,
  stored in arrays, records, `Map`s and fields, and returned where `new (...) => T` or
  `typeof C` is expected, also across modules; `new ctor(...)`, `x instanceof ctor`,
  `ctor.name`, `===` and static members read, assigned and called through a `typeof C` value
  match JavaScript. A module-level class can extend a call of a function returning a class
  (`class Loud extends make('!')`). Instances of classes extending `Map` or `Set` can be passed for `Map`,
  `ReadonlyMap`, `Set` and `ReadonlySet` parameters of module functions, which change the same
  object and call its overrides. A module constant naming another constant that holds an object
  (`const fallback = shared`) no longer produces invalid compiler output, and a class can extend
  an instantiation of a generic class with class type arguments (`extends Factory<Animal>`).
- Classes extending `Map` and `Set` can be generic (`class DefaultMap<K, V> extends Map<K, V>`),
  narrow `get`'s result (a default map), use the ES2025 Set methods and `forEach`'s thisArg with
  arrow callbacks, and are recognized by `instanceof Map` in other modules. Classes can extend
  `WeakMap` and `WeakSet`. A class extending an instantiation of a generic class whose base is
  generic too (`class Words extends Counter<string>`) runs the inherited constructors with the
  right type arguments.
- Classes in functions can use variables written only before they are declared, including a
  `for` loop's own variable (each iteration keeps its value) and a `let` without an initializer;
  a changing `let` without an initializer whose type includes `undefined` is shared through a
  cell. `C.name` and `typeof C` of local class values work, and `return { Item }` of a class
  declared in the function no longer fails.
- Shared collections a loop or callback changes are read live, as in JavaScript: `for...of`
  over a shared `Map` or `Set` (entries, `keys()`, `values()`) and their `forEach` read through a
  cursor that visits entries added during the loop and skips deleted ones; `entries()`, `keys()`
  and `values()` of a shared array, and its `forEach`, `filter`, `some`, `every`, `reduce`,
  `reduceRight` and `flatMap` callbacks, read the current elements. A `Map` loop whose body
  changed the map through an alias was iterated as a stale copy; it is now read live. A built-in
  RangeError in a program without a `try` statement or async code ends the program as Node's
  uncaught error does (its first line on standard error, exit code 1) instead of panicking.
  Inside `try`, a non-null assertion read with a numeric literal key (`x![0]`) throws the
  `TypeError` JavaScript throws.

- Query builders: a class implementing `PromiseLike` with a generic `then` that forwards its
  callbacks to a promise can be awaited, resolved, combined, returned and called directly.
  Stateful thenable literals also work at module level and in instance field initializers.
  A `then` can name its own `const`. A spread can copy methods from a module-level source or
  from the literal a function returns.
- Web Crypto `wrapKey`/`unwrapKey` take `'raw'`, `'spki'`, `'pkcs8'` and `'jwk'` keys and wrap
  with AES-KW, AES-GCM, AES-CBC, AES-CTR or RSA-OAEP. Algorithm names and key formats can come
  from a union of string literals chosen at run time, and `key.algorithm` is a value that can be
  stored in a local. `BigInt64Array` and `BigUint64Array` compile (construction, element reads
  and writes, iteration, `slice`, `getRandomValues`). On `wasm32`, `node:crypto`'s `randomBytes`
  and `randomUUID` use the host's `crypto.getRandomValues`.
- Module namespace objects are runtime values: they can be stored in variables, fields, arrays,
  Sets and class instances, returned, and passed to arrow functions, methods and generic
  functions (namespace parameters may be reassigned, and their functions used as values). They
  keep their identity and live bindings. `JSON.stringify(ns)`, `Object.values(ns)`,
  `Object.entries(ns)` and `Object.prototype.toString.call(ns)` (`[object Module]`) match
  Node.js. An `import()` promise can be used as any promise value (returned, stored in an
  array, passed to `Promise.all` or a `.then` callback); it fulfills with the namespace.
- Top-level `await` can wait for `setTimeout` timers (and `clearTimeout`) when Node.js's order
  of the pending timers does not depend on timing.
- `Number.prototype.toLocaleString`, `Intl.NumberFormat`'s `format`, `Intl.PluralRules`' `select`
  and `Intl.RelativeTimeFormat`'s `format` with literal or finite-union locales and options: decimal, percent, currency, unit and compact
  formats, significant and fraction digits, rounding modes and increments, grouping and sign
  display, resolved with the compiler's ICU and checked against it. Properties of
  `resolvedOptions()` read directly are constants. `TextDecoder` decodes Shift_JIS, EUC-JP, Big5
  and EUC-KR as Node.js's ICU does, with tables derived from the compiler's Node.js.
- A caught value that is not narrowed can be read as a thrown class instance: `e.code`, `e?.code`,
  `(e as Error).message` and `(e as { code: number }).code` read its field or getter (or
  `undefined`), and `JSON.stringify(e)` and `Object.keys(e)` see its own fields, as in Node.
  Classes defining `toString`, `valueOf`, `[Symbol.toPrimitive]` or `[Symbol.toStringTag]` can
  be thrown, and `String(e)` calls them. Programs using interop packages can throw class
  instances and functions (they cross as opaque objects), and an object a package throws keeps
  its prototype, accessors and symbol keys when the program passes the error back. An uncaught
  class instance or named function prints as Node's `util.inspect` shows it.
- `node:zlib`: `brotliDecompressSync` and the callback forms `inflate`, `inflateRaw`, `gunzip`,
  `unzip` and `brotliDecompress`, with Node.js's errors; callbacks run in the turns of the event
  loop Node.js's thread pool passes give them. Brotli compression still fails at conversion.
- `performance.mark`, `performance.measure`, `getEntries`, `getEntriesByName`, `getEntriesByType`,
  `clearMarks` and `clearMeasures`, with Node.js's entries, order and errors.
- WHATWG streams the program constructs: `ReadableStream` (sources, controllers, strategies,
  readers, `for await`, `tee`), `WritableStream` and writers, `TransformStream`, `pipeTo` and
  `pipeThrough`, with Node.js's job order and errors; and `DecompressionStream` for gzip, deflate
  and deflate-raw, with Node.js's chunk sizes.
- Stateful thenable literals can spread a source `const` from an enclosing block or function
  (loop bodies, nested callbacks), appear in concise arrow bodies, and use a `then` arrow that
  reads the enclosing method's `this`.
- Records and the library's `Disposable` type work with `using` and `await using`: an object
  literal with a `[Symbol.dispose]` or `[Symbol.asyncDispose]` method or function, and class
  instances passed as `Disposable`.
- A declared symbol field of a record with an open symbol index can be one member of a union
  index value type (`{ [tag]: number; [key: symbol]: number | string }`).
- Resource disposal: `DisposableStack` and `AsyncDisposableStack` (`use`, `adopt`, `defer`,
  `move`, `dispose`, `disposeAsync`, `disposed`), `using` in loop heads
  (`for (using r of xs)`, `for (using r = open(); ...)`) and at module level, the library's
  `AsyncDisposable` type, and async methods and async function values as
  `[Symbol.asyncDispose]` disposers. `SuppressedError` keeps its `error` and `suppressed`
  values, and `new SuppressedError(...)` works.
- Collections change through optional chains (`map.get(k)?.set(a, b)`, `obj.list?.push(x)`),
  entries of an open symbol index take compound assignment statements (`row[key]! += 2`,
  `row[key] ??= v`), and a call of a `() => never` function value followed by more statements
  compiles. `await null;` pauses for one promise job.
- `WeakMap` values can be changeable arrays, Maps, Sets, dictionaries and typed arrays. They are
  shared with the map, as in JavaScript.
- Web Crypto: ECDSA and ECDH (P-256, P-384, P-521), Ed25519, X25519, RSA-OAEP, RSA-PSS and
  RSASSA-PKCS1-v1_5 keys (import, export, generation, signing, encryption and key agreement);
  the `spki`, `pkcs8` and `jwk` key formats; `CryptoKeyPair`; algorithm members read through
  casts (`namedCurve`, `length`, `modulusLength`, `publicExponent`, `hash.name`); hashes and
  curves computed at run time and `const` algorithm objects. New crates for programs that use
  them: `p256`, `p384`, `p521`, `ed25519-dalek`, `x25519-dalek`, `rsa`, `pkcs8`, `spki`,
  `rand_core`.
- `crypto.getRandomValues` of a float array throws Node.js's `TypeMismatchError`.
- `structuredClone(value, options)` with options that transfer nothing.
Host APIs:

- `node:crypto`: `createHash`, `createHmac` (MD5, SHA-1, SHA-2, SHA-3 and RIPEMD-160, with
  OpenSSL's aliases), `hash`, `randomBytes`, `randomUUID` and `timingSafeEqual`.
- `node:zlib`: `inflateSync`, `inflateRawSync`, `gunzipSync`, `unzipSync` (with Node.js's error
  messages for damaged input) and `crc32`.
- `TextDecoder` for GBK and gb18030 (encoding_rs; Node.js's ICU decodes them alike).
- `signal.onabort` handlers on an `AbortSignal`.
- WebAssembly: Web Crypto's random source (`crypto.getRandomValues`, `crypto.randomUUID`,
  `crypto.subtle.generateKey`) is the JavaScript host's `crypto.getRandomValues`, and
  `node:fs`/`node:fs/promises` call Node.js's own `node:fs` (`process.getBuiltinModule`), with
  Node.js's results and error messages. `--target browser` rejects `node:fs`.
- Dates: the locale methods accept no locale (omitted, `undefined` or `[]`) for the host's
  default locale, compiled for `en-US` and stopping on another default.
  `Intl.DateTimeFormat(...).format(date)` formats as the locale methods do, bound to a `const`
  or written in one expression.
- `throw` and promise rejections accept objects of classes that do not extend `Error`, and
  functions. A catch clause narrows the object with `instanceof`, and the object keeps its
  identity. Reads of caught values that are not narrowed fail at conversion when they could
  differ from Node.js. See [Errors](https://christophervr.github.io/ts-to-rust/language/errors#class-instances-and-functions).
- Modules: a namespace can be passed to functions called directly (it stays a live view of the
  module passed), read with a runtime key typed as a finite union of export names, and listed
  with `Object.keys(ns)` and `key in ns`. `import.meta.main` compiles (as `false`) in modules the
  entry imports. Import cycles may read, while loading, bindings of modules Node.js evaluates
  first; reads Node would reject with a TDZ error still fail at conversion.
- Reference cycles through promises' fulfilled values (a cache of promises whose values point
  back to their owner, a promise of the object holding it) are reclaimed by the cycle collector,
  which now traces promises held by traced values.
- `for...of` over a shared array whose body changes arrays of its kind reads the array live, as
  JavaScript's array iterator does, instead of failing at conversion.
- Built-in RangeErrors are catchable errors in programs with async code (rejections that
  `.catch`, `.then` and `Promise.allSettled` observe), not only in programs with a `try`
  statement.
- Classes can extend `Map` and `Set`: overriding, `super` calls, live iteration while entries
  change, construction through an overridden `set`/`add`, `instanceof Map` and module constants
  holding instances behave as in Node.js.
- Classes in functions can be returned and kept as values (`return class { ... }`; each run of
  the declaration is a distinct class for `new`, `instanceof` and static members) and can use
  variables that change after they are declared.
- Records: `Partial`, `Required`, `Readonly`, `Pick` and `Omit` of a `Record` with finitely many
  literal keys are records. Discriminated unions may have intersection members (TypeScript's
  distribution of `(A | B) & { extra?: T }`); `T | undefined` shares `T`'s record, and a member a
  narrowing predicate gives (`list.find(e => e.kind === 'x')`) is a value of the union's record.
- Records reachable only through a record that became a shared class are emitted (the emitter
  rejected the IR with `unknown record`).
- JavaScript packages: a getter-only accessor overriding an inherited property hides its setter
  as in JavaScript, and `x ?? field` of an option field no caller sets keeps `x` (both reached by
  xmldom's `DOMParser` under `exactOptionalPropertyTypes`).
- `ts-to-rust project --entry file.ts` converts package entry points with `--compile-package`,
  `--package-source`, `--interop-package` and `--builtin-package`, and reports them in `entries`;
  `--entries-only` skips the per-source sweep.
- A built-in prototype member the lib files do not declare, read through a cast for feature
  detection (`Uint8Array.prototype.toBase64`), is `undefined`, as in Node.js 24.
- A returned function value that captures a `Uint8Array` or `DataView` parameter owns a copy of
  its bytes (rustc rejected the borrowed slice with `lifetime may not live long enough`).
- JavaScript packages: caller evidence for a package function is keyed by its declaration path,
  so a package typed by both `.d.cts` and `.d.ts` files is seeded from the declarations the
  program resolves, and only the overloads the program calls are seeded.
- `TS_TO_RUST_DUMP_PACKAGE=1` prints the typed modules lowered from JavaScript packages.
- TypeScript `enum` compiles: numeric, string, mixed, computed, `const` and `declare const` enums,
  merged declarations, reverse mapping, enum objects as values, and enums exported across modules
  and from packages compiled from source.
- TypeScript `namespace` blocks with values compile, including nested ones and ones merged with
  functions, classes and enums.
- `never` parameters and locals (`assertNever`) compile and receive the value that reaches them. A
  `switch` no longer runs its last case for a value outside the discriminant's type.
- Abstract properties can be writable, and can be implemented by fields and parameter properties. A
  subclass can redeclare a field with a narrower type, and a getter can narrow the union of the one
  it overrides.
- Static fields initialized by factory or function calls (`static zero = Money.of(0)`) compile, and
  `x.constructor.name` and `x.constructor === C` work for class instances.
- Module code with load-time effects (console output, the clock, `Math.random`, `process.env`,
  `node:fs`, thrown errors, closures built at load) compiles: the generated module has an `init()`
  that runs the top-level code of all modules once, in Node.js's order, and every export runs it
  first. Programs that do not need it are unchanged.
- Module code may use top-level `await` on file I/O, `fetch` and timers; `init()` runs the event
  loop until it finishes (not on `wasm32`). A program with exports may not leave timers, promises or
  callbacks pending at load.
- Exported `let` bindings of the entry module are read through getter functions, and
  `import.meta.main` compiles there: `true` for a program without exports, `false` for a library.
- Fixed: writes made through functions held in arrays, parameters, `let`s or fields while modules
  load could be lost or applied late, and module data that read the host (such as `process.pid`)
  could be computed at first use instead of at load.
- Errors print with `console.log`, `console.error`, `util.inspect` and `util.format` as in Node.js,
  with their properties, causes and `AggregateError` errors; the stack frames are one
  `at <compiled>` line. `error.stack` can be read, stored and assigned.
- Fixed: `'cause' in error`, `Object.hasOwn(error, 'cause')` (and `errors`) were `false`, and a computed
  read of `cause` of a caught `any` was `undefined`.
- Caught values can be kept as `unknown` (for example `{ error }`) where thrown objects have no
  properties of their own, and `Error` subclasses and functions can pass `options?: ErrorOptions` on
  to `super`.
- Console output and `util.inspect` show `any` and `unknown` values and `Promise.allSettled`
  results, and console methods can be passed as callbacks (`promise.catch(console.error)`,
  `items.forEach(console.log)`).
- `JSON.stringify` of a circular record structure throws a catchable `TypeError` with V8's message
  instead of panicking. A property read of a failed non-null assertion throws a `TypeError` in every
  function a `try` block or rejection handler may run, function values among them.
- Compiled packages: array destructuring patterns, arrow functions exported as constants (including
  default exports), and classes extending `Error`.
- `Intl` formats, `toLocaleString` and date locale methods accept locales known only at run time
  (`string`, `string[]`, or missing), including any default locale, using the converting Node.js's
  ICU data. `Intl.Collator`, `localeCompare` and `Intl.Segmenter` do too, with each locale's
  tailoring and `-u-co`, `kf` and `kn` keywords.
- Number digit options and currency codes (with a literal locale) may be values known only at run
  time, as may the arguments of `Intl.getCanonicalLocales`, `supportedLocalesOf` and
  `supportedValuesOf` and the calendar codes `Intl.DisplayNames` names.
- Date ranges may carry time zone names, and collators for zh-TW, zh-CN, nb-NO, sr-RS and other
  locales without data of their own convert.
- Fixed: `formatRange` of two times shown as one writes a plain space where Node.js does, and
  `en-US-u-va-posix` is refused instead of being collated as `en-US`.
- Changed union and `unknown` locals captured by functions and async code are shared instead of
  refused, and functions and closures returning a dynamic value may reach the end of their body
  without a `return`.
- `??=`, `||=` and `&&=` give their value for locals, module state, fields and dictionary entries,
  as in `(groups[key] ??= []).push(item)` and `return (cache[id] ??= load(id))`; one of a local
  crashed the converter.
- `yield*` accepts a generator with a different return type (a direct call with no `return` or
  `yield` in `finally`) and forwards into a wider sent union. `yield` values and `next(value)` work
  where `TNext` is `any` or `unknown`.
- Arrays, Maps, Sets and byte arrays passed to generators or used as an `Iterable` are shared when
  they change afterwards. Stored iterators, `yield*` and `Iterable`s over a `Map` or `Set` that
  changes read it live; they missed later entries.
- A promise of a new record or array can stand where a promise of a wider type is expected,
  `Promise.all` of `Promise<unknown>` values works, and values typed `unknown` or `any` can be
  awaited in programs that define no `then` member.
- `||`, `&&` and `??` work between values of different kinds, and objects (including byte arrays and
  objects made by calls) are truthy conditions.
- Unions of object types without a discriminant are supported (`'radius' in shape`), one member can
  be given where the union is expected, and so are `T | T[]` unions of an object or an array of
  them. Fixed: `Object.keys`, `values` and `entries` of a discriminated union listed the fields of
  every variant.
- Arrays, dictionaries, Maps and Sets compare by identity with `===` and `!==`, and unions with
  array, class or Date members convert to strings.
- `indexOf`, `lastIndexOf` and `includes` search arrays of optional values. Fixed reading
  `T | null | undefined` values from a `Map` and converting shared arrays to strings.
- Array methods accept computed function values as callbacks (`items.map(options.format)`,
  `xs.sort(orders[key]!)`, `xs.filter(matching(2))`), and generic functions can be used as values of
  function types with optional parameters.
- A record passed to an `unknown` parameter that only logs, serializes or `typeof`-tests it stays
  usable; tuples and dictionaries of records can become dynamic values.
- Fixed: destructuring assignments inside `if (true)` initialize late locals.
- Element writes compile after a non-null assertion or a test that shows the element is not
  `undefined`, including swaps, `counts[d]!++` and dynamic-programming tables, and `grid[r]![c] = v`
  compiles for arrays of arrays whose rows are made with a fixed length that nothing shortens or
  replaces.
- Compound, increment and logical assignments of dictionary entries and of array elements in class
  fields compile. Array fields of records, arrays or class instances take element writes, and the
  index and value may call functions where the field is never assigned outside its constructor.
- `Map` keys and `Set` elements may be unions of numbers, strings and booleans, and primitives that
  may be `null` or `undefined`. `Object.keys` of an inline object literal compiles, and
  `new WeakMap` and `new WeakSet` accept entries from arrays, Sets and Maps with object keys.
- `process.on`, `once` and `off` listeners for `'exit'` and `'beforeExit'` compile and run when
  Node.js runs them; `process.exit(undefined)` clears `process.exitCode`.
- `Readable.from` of arrays, Sets, Maps, their iterators, generators, async generators, strings and
  Buffers compiles, as does `for await` over `node:stream` and zlib streams (and
  `[Symbol.asyncIterator]()`). Object streams of strings can be piped into byte streams, and byte
  streams accept `push` of `string | null`.
- Projects with `@types/node` can build `node:stream` streams: such programs are checked with the
  compiler's own Node.js declarations when those accept them.
- Reading a `Blob` or `FormData` body settles after the same event loop turns as in Node.js.
- Generated crates pass Clippy with `-D warnings` for empty branches, bare returns, repeated
  comparisons, `JSON.stringify` of borrowed strings and objects, and union members read from block
  expressions. A callback over an element of a field of arrays generated Rust that did not compile.
- Element writes at any index (`this.items[i] = x` with a public parameter, negative, fractional or
  `NaN` indexes) in class fields, `const` locals and module constants compile where the program uses
  the array only in ways that cannot see its plain properties. Arrays of optional elements can be
  written past their end where nothing tells a hole from `undefined`.
- More writes are shown to stay inside their array: tables of length `n + 1` indexed up to `n`,
  stacks with a guarded `--top`, and loops that append from an offset, after seeding elements or
  into rows. Fixed: a write into grid rows of differing lengths could be accepted and then panic; it
  fails at conversion.
- `push(...xs)` and `unshift(...xs)` work on array fields. `Array(n).fill(v)` works without `new`,
  and an unannotated `new Array(n).fill(0)` takes the fill value's type where the program still
  type-checks.
- `JSON.stringify`, `Object.keys`, `values`, `entries` and `hasOwn` work on class instances and
  Errors, also when their fields change, and `Response.json` writes them. Fixed: `Object.hasOwn(new
  Error(''), 'message')` is `true`; it was `false`.
- Class instances, Errors, changing records, Dates, Maps and Sets can be held in `unknown` and `any`
  values as the objects they are: `===` and `instanceof` see the same object, also after it was
  thrown and caught. `equals(other: unknown)` with `other instanceof Point` compiles.
- Values typed `any` support array, string and number methods (with callbacks and `flatMap`),
  arithmetic, comparisons and compound assignments, and throw Node.js's `TypeError` where a method
  is missing.
- Class instances spread into records, and a dictionary the program shares spreads into a new one.
  `add` and `set` chain on shared collections, arrays of tuples and of class instances join,
  `Object.fromEntries` takes number keys, and `forEach`, `map`, `filter` and `flatMap` work through
  optional chains. Assignments of collections and in-place array methods can be used as values.
- A loop over a field's `Set`, `Map` or array reads it live when the loop or a callback it calls
  changes it.
- Fixed: the `detail` of `performance.mark` and `performance.measure` is a structured clone, as in
  Node.js; it was the live value.
- Module constants can hold functions a call returns (`const isOdd = not(isEven)`), a `const` naming
  a generic function (`const u = uniq`, `identity<number>`) can be used with several types, and a
  module arrow takes its signature from its annotation (`const run: Handler = async (x) => ...`).
- Object destructuring works on class instances (declarations, `for...of` and parameters) and inside
  `Map` entries, and tuples destructure with a rest element.
- Generic code can use `T[K]`, `Record<K, V>` and mapped-type fields (typed event emitters), with
  one instance per literal key. Fixed: a second instance of a generic function or class could drop
  `??=` statements or refer to an undeclared temporary.
- Generic methods declared in interfaces, object types and abstract classes (visitors) compile, as
  do methods a generic constraint declares. Interfaces with data members can hold instances of the
  classes that implement them.
- Arrays and `switch` statements over unions of numbers and strings compile, and object unions whose
  discriminants mix the two. `<`, `>`, `<=` and `>=` compare objects through `valueOf`, `toString`
  or `Symbol.toPrimitive`.
- Object literal methods can return `this` (`builder.add('a').add('b')`), and exported, nested and
  module-level object literals can have methods using `this`.
- `obj.m.call(obj, ...)`, `apply` and `super.m.call(this, ...)` compile. Fixed: `super.m.bind(this)`
  no longer calls the override and recurses. A field arrow function passed to the program stays the
  same function, so handlers can be removed.
- Static methods with a `this` parameter run with the class each call names. Namespaces can be
  aliased in constants, destructured and listed with `Object.keys`. More classes work as values: for
  constructor types of interfaces, in object literals with static members, in lists of classes that
  look alike, and by a key a call makes (`new registry[pick()]()`).
- Members of computed unions of classes (`pick().area()`) can be read and called, and calls through
  a union work as statements. Fixed: a compound assignment or increment used as a value, and
  `JSON.stringify` and `Object.keys`, panicked through a union of classes.
- Module constants holding objects whose fields change share one object across every name, running
  in `init()` where needed. A module-level promise kept in a `const` and awaited by a later
  statement compiles, and so does object rest and defaults destructured from module constants.
- Node.js built-in modules can be imported whole (`import * as fs from 'node:fs'`, `import os from
  'os'`, `import process from 'node:process'`, `{ promises }` of `node:fs`), and `import.meta` can
  be read through an alias.
- Timer handles can be declared with their Node.js types (`NodeJS.Timeout`, `ReturnType<typeof
  setTimeout>`) in fields, module bindings and locals. Fixed: printing a timer handle, or giving one
  to an `unknown` or generic parameter, fails at conversion; it showed its number where Node.js has
  the `Timeout` object.
- JavaScript packages: `module.exports = { a, b }`, `const` arrow function exports and an
  `index.d.ts` beside the entry are read.
- Members of a catch binding asserted to an Error subclass can be read (`(e as AppError).code`); the
  program stops if the value is not of that class. Classes that inherit the Error constructor accept
  `{ cause }`, and `error.toString()`, `'key' in error` and module-level Error constants compile.
- `console.table` compiles, names given to console methods (`const log = console.log`, `const {
  error } = console`) can be called, and reading calls are accepted as later console arguments.
- `Promise.allSettled` results can be filtered by `status`. `then`, `catch` and `finally` accept a
  parameter or `const` holding a function, `Promise.resolve` widens to the expected promise type,
  and async callbacks may change the objects they capture.
- Iterator results have the `{ value, done }` shape: console output and destructuring of `next()`
  match Node.js. `const [a, b] = iterator` calls `return()` as JavaScript does, and `yield*` works
  over an array field.
- `Intl`: a currency code known only at run time works with a locale known only at run time (this
  adds about 1.4 MB of source, only to programs that do it), and options can be held in an annotated
  `const` and passed or spread into formatting calls.
- `process.stdout.write` and `process.stderr.write`, `isTTY`, `columns` and `rows`,
  `process.hrtime()`, `node:timers/promises` and `fs.promises` compile, and `node:stream` streams
  can pipe into `process.stdout` and `process.stderr`.
- `node:events` (`EventEmitter` and `once`, also of streams), `node:assert` and `node:assert/strict`
  with Node.js's messages, `node:fs` file streams, `node:readline` over readable streams,
  `Blob.stream()`, and `process` listeners for `'uncaughtException'` and `'unhandledRejection'`
  compile.
- Fixed: a local closure that refers to itself and is kept past a call (rescheduling itself with
  `setImmediate`) no longer panics in programs with classes, a `try` block that only returns passes
  Clippy, and a class field declared `unknown` without an initializer is `undefined`.
- Element writes at any index convert for arrays held by records, objects, parameters, results,
  copies and grid rows (`state.scores[i] = v`, `const items = s.items.slice(); items[i] = v`,
  `grid[y]![x] = v`). They replace, append, leave gaps or set a plain property as in JavaScript.
  Arrays such a write may leave with gaps hold `Option<T>` elements in generated Rust, also in
  public structs and exported signatures. A program with a use that could not be exact still
  fails at conversion.
- Length changes that may grow such an array or set an invalid length convert, as do writes past
  the end inside `try`.
- Arrays can be `WeakMap`, `WeakSet` and `WeakRef` keys and targets. `filter` with a predicate that
  proves elements present (`x => x !== null`), element writes to array fields in constructors,
  `Array.from({ length }, () => [])` typed by its context, `new Array<T | null>(n).fill(null)` and
  nested functions given a shared collection they also read convert.
- `process.on`, `once`, `off` and the other listener methods accept `SIGINT`, `SIGTERM`, `SIGHUP`,
  `SIGBREAK`, `SIGQUIT` and `SIGUSR2`. On Windows Ctrl+C is `SIGINT`, Ctrl+Break is `SIGBREAK` and
  closing the console is `SIGHUP`.
- `process.stdin` compiles as a `Readable`: `for await`, its events, `setEncoding('utf8')`, `pipe`,
  `pipeline`, `isTTY` and imports from `node:process`. `readline` reads from it and supports
  `output`, `prompt`, `question`, `pause`, `resume`, `events.once(rl, 'close')` and
  `node:readline/promises`. The `.deps.toml` file lists crates only Unix or only Windows needs in
  target sections.
- Classes can extend `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError` and
  `URIError`. Classes extending `Error` can override `toString`: `String(e)`, templates and `+` call
  it, while the stack, console output and uncaught errors keep `name: message` as in Node.js.
- Fixed: `valueOf` and `[Symbol.toPrimitive]` on a class extending `Error` were ignored; they fail
  at conversion. Testing `this.cause` in such a class converts, and instances of generic Error
  classes print.
- Object literals with getters and setters convert in module constants, factories, class fields and
  collections, also typed by interfaces and object type aliases. `Object.keys`, `JSON.stringify`,
  console output, spreads and object rest treat them as Node.js does. Object literals whose methods
  use `this` convert when printed or serialized, or when the method is `toString`, `toJSON` or
  `valueOf`.
- Fixed: a class in a function could not capture a changing variable whose name starts with `m`, or
  one it fills on first use and returns (`if (v === undefined) v = make(); return v;`), and
  capturing one whose name starts with `_` failed a Rust naming lint.
- Tuples with optional elements, with rest elements beside other types, and unions of tuples of
  different shapes convert: `length`, defaults, spreads, iteration, narrowing by the first element,
  `JSON.stringify` and `console.log` are as in Node.js. Elements of a tuple of one type can be
  written at a literal index (`pair[0] += 1`), and nested array patterns read arrays held in
  records and tuples.
- Fixed: when module code throws or a top-level `await` rejects, `init()` runs only what Node.js
  runs before it exits, `'exit'` listeners get status 1 and `process.exitCode` becomes 1. A
  top-level `await` that nothing settles exits with status 13 and Node.js's warning instead of
  panicking.
- Fixed: a synchronous export that used `node:stream` returned without running any stream events;
  it runs the event loop first.
- Fixed: numbers and booleans set by module code in `init()` compile when a method is applied to
  them (`Number.isNaN(port)`), and so does a closure capturing a string element of a `for...of`
  loop.
- Asynchronous work a synchronous export starts runs as in Node.js: `export function main(): void {
  void work(); }`, timers, `queueMicrotask`, `process.nextTick`, `promise.then(...)`,
  `load().catch(report)`, `fetch` and emitters. The call runs the body, then the event loop until
  nothing is left. Exported methods, getters, constructors and namespace functions, and closures and
  generators returned to the host, do the same. These programs panicked with `outside
  __tsr_async::run`.
- An exported async function whose promise nothing settles ends the process with Node.js's warning
  and status 13 (or `process.exitCode`) instead of panicking. Timers and immediates that were
  `unref`ed stay for the next export called on the thread, and a Rust callback may call exports
  back. On `wasm32` a synchronous export returns and the host's event loop runs what it left.
- Module code may make functions that would start work (methods of objects and factories, listeners,
  stored callbacks) as long as it does not call them while loading.
- A caught error can be passed to a module-level `const report = (error: unknown) => ...`, and
  `Promise.resolve(text)` of a string read again afterwards no longer generates Rust that fails to
  compile.
- Arrays other code holds that are written at any index can be printed and inspected (gaps and plain
  properties shown as Node.js shows them), listed with `Object.keys`, `values`, `entries`, `in` and
  `for...in`, cloned with `structuredClone`, joined with `concat`, destructured by position, and used
  with `toReversed`, `toSorted`, `with`, `flat`, `copyWithin`, `||=` and `&&=`. A write can be used
  as a value: `return cache[n] = v`, `groups[k] ?? (groups[k] = [])`.
- Fixed: generic functions and classes that write past the end of an array panicked at run time; they
  leave a gap as JavaScript does, or fail at conversion.
- `concat` works on arrays with a declared element type, and `structuredClone` copies shared arrays and
  objects once each, keeping identity inside the copy. Array literals of several object shapes whose
  elements are cast in a callback or loop (`actions.reduce((s, a) => reduce(s, a as Action), init)`)
  convert.
- Fixed: returning a local read from an array of arrays (`const row = rows[i]; return row;`) returned a
  copy.
- Classes can extend `Date`: every constructor form, added fields and methods, `toString`, `toJSON` and
  `valueOf` overrides, `instanceof`, and an instance given where a `Date` is expected. A program that
  could tell such a `Date` from the instance fails at conversion.
- Members can be read and called through unions of `Error` classes, or of sibling classes, that each
  declare them. Arrays of errors can be joined, `%s` formats an `Error` class that overrides
  `toString` with that override, and such an override may take optional parameters.
- Records, errors and arrays are compared by identity as `Map` keys, `Set` elements, and in
  `includes`, `indexOf`, `lastIndexOf` and `===`: two records with equal fields are different keys.
- A const object may hold generic functions (`const ops = { identity, first: <T>(xs: T[]) => xs[0] }`)
  where its members are read by name or destructured, also across modules, and an interface member with
  a generic function type may name a generic function. `JSON.stringify(undefined)` and
  `JSON.stringify(null)` written out convert.
- Added `process.memoryUsage()` (with `memoryUsage.rss()`), `cpuUsage`, `resourceUsage`, `ppid`,
  `title`, `execPath`, `argv0` and `emitWarning`. Heap numbers are the compiled program's own
  allocations, not V8's. `process.uptime()` counts from the process's creation.
- Added `readFileSync(0)`, a `Buffer` without an encoding, and `process.stdin.fd`. `process.stdin`,
  `readline` and `node:stream` can be used from several modules, and `process` members and streams can
  be destructured, held in a `const` and imported from `node:process`.
- A Promise can be resolved directly by a `'close'`, `'end'`, `'finish'` or `'drain'` listener without
  a type argument, and `for...of` works over a `Buffer`.
- `process.on` accepts `SIGUSR1`, `SIGWINCH`, `SIGPIPE`, `SIGABRT`, `SIGALRM`, `SIGCHLD`, `SIGCONT`,
  `SIGTSTP`, `SIGTTIN` and `SIGTTOU`.
- Object literals with getters, setters or methods using `this` can spread an object with known keys,
  use keys computed from constant strings, be returned by generic factories, and be typed by generic
  or extended interfaces, `as Iface` or written object types; `for...in` works over them. A literal
  method that does not use `this` can be passed as a callback.
- Elements of mixed tuples such as `[string, number]` can be written (`=`, `+=`, `++`), also through
  aliases, arrays and `Map` values, and `++` works on optional elements. A tuple of required elements
  can be passed where an optional one is expected, a rest tuple can be spread into parameters before a
  rest parameter, and `for (let [a, b] of pairs)` converts.
- Fixed: Rust that failed to build with `-D warnings` (unreachable code) where the value of a call that
  never returns was used; and `console.log` of a module constant whose getter replaces a spread
  property, which showed the getter's value, fails at conversion.
- Fixed: the bytes of `readFileSync(path)` and `readFile(path)`, a Buffer in Node.js, converted to
  text as a `Uint8Array` once kept in a variable (`data.toString()` gave "104,105"). They convert as
  the Buffer does, and `Buffer.isBuffer` is true for them. Showing bytes that may be a file's but
  cannot be traced to the read fails at conversion.
- Fixed: a function that changes `process.argv` through its parameter changed a copy. It fails at
  conversion where another read could miss the change.
- Fixed: file errors such as `ENOSPC`, `EROFS`, `EMFILE`, `ELOOP` and `ENXIO` stopped the program; they
  are errors it can catch, as in Node.js. On Linux and macOS `EPERM` was reported as `EACCES`, and a
  failed write or read as a failed `open`.
- Classes declared in functions, and object literals with getters returned from functions, use any
  object, collection or function of the function around them, also a variable it assigns again
  (`let endpoint: Endpoint | null`) and its function declarations.
- Fixed generated Rust that did not compile where a function value kept a record parameter holding
  functions (`options.hook?.(state)` in a closure).
- Unions of object types whose objects have identity (recursive ones, or changed ones) take spreads into
  a variable of the union (`let next: Child = { ...child }`), `picture?: never` as what tells members
  apart, and object rest (`const { text, ...rest } = child; next = rest as Child`).
- `JSON.stringify`, `Object.keys` and the like of objects made by literals with conditional, optional or
  later spreads of optional properties: each object keeps the order in which its keys were written.
- `find`, `findIndex` and their `Last` forms with a stored function search an array that the function may
  change as it is; the program stops where JavaScript would pass `undefined` for a removed element.
- A function a constructor parameter property holds is a callback (`xs.filter(this.keep)`).
- Function declarations can be used above the place they are written, local functions can call each
  other, and a `let` can hold a function that is replaced (`let wake: (() => void) | null = null`).
- `globalThis` can be read through a type of the program's (`globalThis as unknown as { document?: Doc }`),
  kept in a constant or destructured, and `globalThis.setTimeout(...)` is `setTimeout(...)`.
- Fixed: tests of globals that Node.js has and compiled programs do not (`WebSocket`, `MessageChannel`,
  `navigator`) said they were missing. They give what Node.js gives; using one fails at conversion.
- The result of a function returning a value or a promise of it can be tested (`instanceof Promise`, or
  a predicate such as `isThenable`) before it is awaited.
- A timer handle can be kept as an `unknown` value and cleared from it (injectable timers).
- `state.error instanceof Error ? state.error.message : ...` works on `unknown` fields.
- Fixed: an object given to a parameter of a smaller object type (`Pick<Task, 'done'>`) read a getter
  such as `done` once, when it was passed. Each read runs it.
- Fixed: `null` given to an optional `unknown` property was read as `undefined`.
- Values of no known type (`unknown`, `Record<string, unknown>`) hold typed arrays, tell them apart
  with `instanceof`, compare and convert them, and are read back as them, also after a predicate for
  a union (`value is string | Uint8Array`).
- Classes and interfaces of a package that a program only imports as types (`import type { Doc } from
  'yjs'`) need no `--compile-package`: they are converted as structs of the members the program uses,
  which its caller provides. The same holds for interfaces of modules whose code the program does not
  run.
- A constructor type can take objects of an object type written in it
  (`new (room: string, options: { password?: string }) => Link`), and classes named through a namespace
  import (`Y.Doc`).
- Symbols can be kept in values of no known type. Fixed: a caught symbol in a template or a
  concatenation gave its text where JavaScript throws a `TypeError`.
- Fixed: the conversion stopped with "Maximum call stack size exceeded" for exported types that lead
  to ever larger ones of themselves (`map(): List<List<T>>`).
- A function parameter or local function can be given to a function property or method that takes one
  (`emitter.on('change', listener)`).
- Callbacks of promises can use an options parameter of the function around them where nothing in the
  program changes it.
- Fixed: `Object.keys`, `in`, spreads and rests of an object still had a property that was deleted through
  another type of the object, where its own type requires the property (`p: number | undefined`).
- Objects made as `Record<string, unknown>` and given a type with arrays (`out as unknown as Config`) keep
  those arrays shared, also where the program changes them later.
- A call that returns a value or a promise of it can be kept, passed on, tested with `typeof` and returned
  from async functions, with the jobs JavaScript takes.
- Parameters of callbacks given to array methods can have default values, `texts.map((text = '') => text.length)`.
  A default value of a function parameter that may be `null` or `undefined` leaves `null`; the program
  stopped.
- `const [a, b] = list` converts for arrays whose elements may be `undefined` or `null`, also with
  default values; a missing element is `undefined` where the list holds `null`.
- `x!` given to a place of the program whose type takes the `null` or `undefined` that `x` may hold
  (`{ base: base! }` where `base` of the object may be `null`, an argument, a returned value or an array
  element) passes it on, as JavaScript does; the program stopped.
- `new Set(items)`, `new Map(pairs)`, `[...(items ?? [])]` and `Array.from(items ?? [])` of a shared array
  convert in a statement that changes the array before or after them.
- `(test && f()) || g()` called `f` twice where its result may be `undefined` or `null`. It runs once.
- `(test && items()) || others()` converts where the calls give arrays, maps, sets or objects.
- Arrays with gaps can come from `test && items()` and `(test && items()) || others()`.
- `const { members } = group` (also in parameters) of an object whose fields change can store or return
  the array: the program's arrays of that type are shared.
- `flatMap` callbacks can give one value, or sometimes one and sometimes an array:
  `items.flatMap(item => item.note ?? [])`, `ns.flatMap(n => n > 1 ? n : [n, n])`.
- `const source = (right ?? left)!` converts in a `try` block with a `catch` clause where the program only
  uses properties of `source`: the first use of a missing one throws the `TypeError` JavaScript throws.
- A `readonly T[] | undefined` tested with `Array.isArray`, which TypeScript narrows to `any[]`, keeps its
  element type in array methods and `for...of`.
- `const { kind, value = '' } = color ?? {}` of an object that may be `undefined` or `null` converts.
- `groups[key] = groups[key] || []`, `if (!groups[key]) groups[key] = []`, `n[key] = (n[key] || 0) + 1` and other tests and
  fallbacks of an entry that is not there yet work whatever the type of the entry says: of a `Record` whose keys are a union
  or a type parameter, and in programs without `noUncheckedIndexedAccess`. The Rust program stopped there before.
- Variables of a script that only its top-level code uses are locals in Rust (`let mut count = 0;`) instead of statics behind a
  lock. They take every form a function's locals do, such as `while ((match = words.exec(text)) !== null)`.
- `const out = []`, `let best;` and `let match = null`, whose types TypeScript works out from the code after them, convert.
- `Record<string, any>`, `{ [key: string]: any }` and `any[]` are dynamic values, as those of `unknown` are.
- `...(test && { 'a:b': value })` and `...(test ? { 'a:b': value } : {})` in an object of no fixed shape take names that no Rust
  field can have.
- A variable declared without a value that a `try` block and its `catch` clause each assign gave Rust that did not compile.
- A value that holds one of two functions (`parse: typeof parseXml | typeof parseReadOnly`) converts, and so does a function given
  where one with other optional parameters is expected.
- `Set<unknown>`, `Map<Record<string, unknown>, V>` and the like: numbers, text and booleans are found by value, objects by identity.
- `Pick<Budget, 'used' | 'refuse'>` of a class with methods, where the program gives it objects of the class.
- `texts.map(text => ({ 'a:t': text }))` and `isXml(found) ? found : {}` where objects of no fixed shape are expected.
- A parameter whose default is a function a call makes: `function build(next: Next = ids())`.
- A named function given to `map`, `filter` or `forEach` can take less of the elements, or an index it may be called without.
- `views.set(sheet, known.add(view))`, `views.get(sheet) ?? []` of a set, and calls made only for what their callback does
  (`JSON.stringify(value, visit);`).
- `value === true` in a function that is also called with text or numbers.
- `for (const [key, fields] of pairs)` where a pair holds an array, and `for (const move of back ? [...moves].reverse() : moves)`.
- `style?.[key] !== undefined` and other reads by a key of properties that hold arrays.
- `shape instanceof Box` of a generic class: reading the object's values stopped the Rust program. With one use of the class it is
  written out for its types; with several, its values are held as dynamic ones.
- The Map and Set helper no longer gives warnings about its unused parts in a program's own build.
- `JSON.stringify` with a replacer function of an object whose arrays the program shares is refused. The Rust program stopped there.
- Converting a large program takes less time: its names are looked up in one walk of the program, and what has to be shared is
  found in fewer passes.
- Objects of several types held together (a `TextRun` given where its `RunFormatting` is taken, or a union whose objects
  change) can have properties deleted (`delete run.color`) and written by key (`run[key] = true`), and several of them can be
  spread in one literal (`{ ...base, ...own }`), also one that may be `undefined`. Deleting could stop the Rust program before.
- Functions that merge the properties that are not `undefined` (`mergeDefined(base, own)`), or copy them one key at a time
  (`if (from[key] !== undefined) to[key] = from[key]`), are written out for the types they are called with.
- `{ ...(options ?? {}), id }` and `{ ...(options || {}) }` convert as `{ ...options, id }`, and `{ ...{ a: 1 }, ...rest }` where
  the first literal has only some of the properties of the object made.
- `for (const key in object)` over an object of declared properties, and `const { a, ...rest } = object` whose `rest` is given
  where the wider type is expected.
- An object keeps a property that its type does not declare where that is a union (`soft?: true | readonly number[]`).
- `{ ...item }` of an object the program changes is no longer refused for a property that may be `undefined`, where no code can
  set that property to `undefined`.
- `Object.hasOwn(table, key)` and `JSON.stringify(items)` beside code that changes the object, and functions that return
  functions through other functions.
- Packages compiled with `--compile-package`: object spreads get a type, and so do helpers that merge two objects with
  `for...in` loops. A merge of an object with a prototype is still refused.

## 0.1.0

The first release on crates.io. ts-to-rust is in early development: it compiles an explicitly
documented subset of TypeScript, and anything outside it stops the conversion with the source
position and a reason instead of producing approximate code.

Installing and running:

- `cargo install ts-to-rust` installs the `ts-to-rust` command, with the native emitter linked in
  and the JavaScript front end built in. Converting needs Node.js 22 or newer and TypeScript
  5.9.x installed in the converted project; generated code needs neither.
- Commands: convert one entry and its imports to one Rust module, `project` (audit a whole
  project), `infer` (inference coverage of a JavaScript package) and `emit` (the emitter alone).
- The `ts-to-rust` library exposes the emitter: `emit` and `compile` turn the front end's JSON
  IR into Rust source.

What compiles:

- Numbers with JavaScript's exact `f64` semantics, `bigint`, `Math` (bit-identical to V8 where
  supported), integer and comparison operators.
- UTF-16 strings, string methods, template literals and regular expressions with literal
  patterns.
- Arrays, tuples, records, dictionaries, `Map` and `Set` as Rust values, with observable aliasing
  rejected; `Uint8Array` and other typed arrays, `DataView`, `TextEncoder` and `TextDecoder`.
- Functions, closures, owned function values, generics and rest parameters.
- Classes with inheritance and accessors (as thread-safe shared handles), `Error` subclasses,
  `throw` and `try`/`catch`/`finally` (as `Result`).
- `async`/`await`, promises, `setTimeout` and `queueMicrotask`, in Node's job order.
- Generators, `yield` and `for...of` over iterators.
- `Date` with UTC semantics and ISO parsing.
- Module data computed at compile time, and mutable module state.
- Host APIs: `atob`/`btoa`, `structuredClone`, and Web Crypto (`crypto.getRandomValues`,
  `crypto.subtle`).

Modules and packages:

- Relative imports, tsconfig path aliases, package exports and import cycles.
- TypeScript packages compiled with the program (`--allow-package`) or under their own
  `tsconfig.json` (`--package-source`).
- Untyped CommonJS packages compiled from their JavaScript with inferred types
  (`--compile-package`); `@xmldom/xmldom`'s DOM and serializer compile this way.
- Opt-in interop mode (`--interop-package`), which keeps a package as JavaScript run by QuickJS
  embedded in the generated code.

Generated code is deterministic, free of `unsafe`, `Send + Sync`, and depends only on `std`
unless it uses host APIs or interop mode (it then lists its crates in a `.deps.toml` file).
Known differences from Node.js and missing features are listed in
[Semantics and limitations](https://christophervr.github.io/ts-to-rust/limitations).
