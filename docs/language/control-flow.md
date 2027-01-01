---
title: Values and control flow
---

# Values and control flow

## Locals and statements

For a union like `number | string | Uint8Array | null | undefined`, both `typeof value` and a test such as `typeof value === "object"` inspect the current member. Null and typed arrays report `"object"`. Undefined reports `"undefined"`. An expression like `typeof source.read()` calls the method once.

- Local scalar constants and mutable bindings, assignment, standalone prefix and postfix numeric increments and decrements, conditional branches (also a conditional expression as a statement, `ready ? start() : queue.push(job);`, run as `if`/`else`; a branch that is a name or a literal does nothing), `while` loops, `do...while` (also with an assignment in the condition), C-style `for` loops, `break`/`continue`, explicit returns, scalar operators, and calls to the module's functions.
- Prefix and postfix increments and decrements of mutable number locals can supply values to expressions. The prefix form yields the new value and the postfix form yields the old one.
- Compound assignments on number and bigint locals and `+=` on string locals produce the stored value. So do those of a local a test narrowed to a number or string (`for (; rest; i++) rest >>>= 8` of a `number | undefined`). In `const next = x += f()`, the addition uses the value of `x` from before `f()` ran, even if the call changes `x`.
- A `for` initializer declares locals or assigns existing ones, and its update is a comma list of such standalone updates; `continue` still runs the update, as in JavaScript.
- The comma operator as a value (`const x = (log('a'), f())`, `while ((n++, n < 3))`, `k => (note(k), k * 2)`) runs each operand in order and gives the last one's value.
- Generated loops use labels only when the body needs them, so they build with warnings denied.
- Chained assignments `a = b = v` (`v` evaluated once) and `const x = (o.f = v)`.
- `let x: T;` without an initializer declares a number, boolean, string or record local that TypeScript proves is assigned before it is read (a Rust `let mut x: T;`); when `T` admits `undefined` it starts as `undefined`, also an optional array or tuple (`let last: [number, number] | undefined;`). Other collections and function values still need an initializer.
- A local that code decided away never reads is bound to `_`.
- Discriminated unions (told apart by a string, number or boolean literal property, such as `ok: true` / `ok: false`) and `switch` statements over numbers, strings, booleans and unions of them (`case 1:` beside `case 'one':`, `case undefined:`), including optional discriminants. A discriminant may mix kinds (`kind: 1 | 'two'`). Case expressions run until one matches. Fall-through executes later bodies without retesting. A nested `break` exits the switch, while `continue` targets the enclosing loop.
- `for (const key in dict)` visits the keys present when the loop starts, in JavaScript's order, skipping a key deleted before the loop reaches it. `index in list` of an array-like class tests its index storage.
- `var` in functions, methods and arrows is function-scoped as in JavaScript: a declaration may be repeated (`var x = 1; var x = x + 10;`), read after the block or loop that declares it, and read through a closure before it is assigned (`undefined`, when its type admits it). Closures made in a loop share one binding (`for (var i = 0; i < 3; i++) fns.push(() => i)` gives `3` each time). A `var` nothing could tell apart from a `let` becomes one in place (or a `const`); otherwise one `let` at the top of the function holds it and the declarations become assignments. A `var` redeclaring a parameter is the parameter. A `var` without an initializer that a closure uses starts as `undefined`, which its type must admit, unless every closure that uses it is made after an assignment to it (a later statement of a block whose earlier statement assigns it): `var label: string; label = 'a'; const show = () => label;` works, `var s: string; const g = () => s; s = 'v';` fails at conversion. Module-level `var` is a `let` (a `const` when nothing assigns it again), see [Module data](module-data.md#mutable-module-state); declared again in another top-level statement of its own (`var x = 1; var x = x + 10;`), the later declaration assigns it; declared twice otherwise, or inside a top-level statement and used outside it, it fails at conversion.
- Destructuring assignments to existing targets: `[a, b] = [b, a]`, `({ x, y } = point)`, renames and defaults (`({ x: px, label = 'none' } = p)`), nested patterns, rest elements (also object rest into a field, `({ a, ...this.rest } = o)`), and fields and elements as targets, also of expressions that run code (`[this.a, this.b] = [this.b, this.a]`, `[arr[0], arr[2]] = ...`, `[f().x, a[b[0]!]] = ...`). Evaluation follows JavaScript: an array literal source runs first, then each part in order: its target's receiver and key, its value, its default and the write, so a later default or target sees the earlier ones (`[a = 1, b = a] = xs`, `[i, arr[i]] = [1, 9]`), and an array read step by step sees elements an earlier target wrote.
- The same in the top-level code of a script. Chained assignments of numbers, strings and booleans (`x = y = 3`, `const t = a[0] = b[2] = f()`) are written as one assignment each, the last target first.
- A destructuring assignment's value is its right-hand side. As a statement, a declaration's initializer (`const r = [a, b] = [b, a]` keeps the array), a returned value and an arrow function's body it runs where it is. Elsewhere (a call argument `f([a, b] = [b, a])`, an `if` or `switch` condition, a template, an operand) it runs as statements just before its statement, when nothing its statement evaluates before it could tell: that code must run no calls and read none of the targets (nor any field or element, when the targets include one), and, when the destructuring itself runs code, read only bindings nothing can change (a `const`, a function, a global). In a part that runs conditionally or repeatedly (the right operand of `&&`, `||` or `??`, a branch of `?:`, after `?.`, a `case` expression, a `while`, `do` or `for` condition) and after code that could tell (`h(g(), [a, b] = [b, a])`), it runs in place instead, as one comma expression of assignments through temporaries declared before its statement, with the rules of a `for` loop update below. Its value there is a new array of an array literal's elements, or of a call's result (which nothing else holds), or the object destructured; destructuring an existing array there works when nothing reads the value (`flag && ([a, b] = xs);` as a statement, a branch of a `?:` statement, a `void` operand): the elements are read from the array in place, as JavaScript's array iterator reads them. Where the value is read (`n = flag && ([a, b] = xs).length`, whose value is `xs` itself) it fails at conversion.
- A destructuring assignment from an iterable other than an array (a generator, a class with `[Symbol.iterator]()`, a `Map`, a `Set`, a string) takes one value at a time, as JavaScript does: each part is written before the iterator runs again, the iterator is closed (`return()` runs, with a generator's `finally` blocks) when the pattern takes fewer values than it has and when a default or a write throws, and parts it did not reach take `undefined` (or their default). Its targets must be names or fields or elements of a name or `this` that nothing else assigns (the iterator runs code between the parts), a nested pattern the iterator may not reach needs a default (JavaScript throws a `TypeError`), and an empty pattern (`[] = gen()`) fails at conversion.
- A `for` loop's update or initializer can be a destructuring assignment over an array literal, an array, a tuple or an object, with defaults, rest elements and nested patterns (`for (...; ...; [a, b = 1] = [b, a + b])`, `{ x, y = -1 } = pts[i]`): a comma list of assignments through temporaries declared before the loop. From another iterable, with object rest, or with targets that run code, it fails at conversion.
- `for...of` and `for...in` heads can assign an existing name, field, element or pattern (`for (x of xs)`, `for (this.cur of items)`, `for (slots[i] of xs)`, `for ([k, v] of map)`, `for ({ name } of rows)`, `for (o.key in dict)`): the target is written at the start of each step, keeps its last value after the loop (and its old value when there is no step), and closures made in the body share it.

## Labels

Labelled statements work as in JavaScript:

- `break label` leaves the labelled loop from any depth of nested loops; `continue label` starts the labelled loop's next iteration (a `for` loop's update runs first; a `do...while` loop tests its condition). Every loop kind takes labels: `while`, `do...while`, `for`, `for...of` over arrays, strings, typed arrays, `Map`s, `Set`s and iterators, and `for...in`.
- A labelled statement that is not a loop (`check: { ... }`, `found: if (...) { ... }`, a labelled `switch`) is a Rust labelled block: `break label` leaves it.
- A statement may carry several labels (`a: b: for (...)`).
- A labelled jump out of a `try` block runs its `finally` block first, as does an unlabelled one; a `finally` block that itself leaves overrides the jump.
- `switch` cases may end in `break label` or `continue label` as well as in an unlabelled `break`.
- `while (true)` is an endless Rust `loop` that only a jump leaves.

The checker rejects a jump to a label that does not enclose it (and one that crosses a function boundary), so labelled loop control has no failure cases of its own.

## Conditions and truthiness

- `Boolean(x)` is what a condition tests, for any value a condition takes (also unions, optional values and objects).
- `if`, `while`, `for` and `?:` conditions and the operands of `!`, plus `&&` and `||` when their result is only tested, accept numbers, strings and optional numbers and strings using ECMAScript ToBoolean (zero, negative zero, NaN, the empty string and a missing element are false).
- As values, `a || b` and `a && b` of two numbers or two strings give the deciding operand (the right side runs only when needed), as in JavaScript.
- `a || b` where `a` is a number, string or boolean that may be `undefined` (any expression, evaluated once, such as `ref.method?.toLowerCase() || ''`) and `b` has its type (or may be `undefined` too) gives `a` when it is truthy, else `b`.
- `a || b` where `a` is a pure read that may be empty (`T | undefined`, `T | null | undefined`) gives `a` when it is truthy, else `b`, converted to the expression's checked type (`options || {}`); `a && b` of a pure optional object read gives `b` when `a` is set, else `a`'s empty value.
- `a && f();` and `a || f();` as statements are `if`s.
- `(test && 'text') || ... || fallback` chains of non-empty string literals choose between the literals. `(test && a) || b` and `a && b` of possibly empty objects are supported.
- Testing a function value is `true`; testing an `undefined`-only or `null`-only value is `false`.
- `||`, `&&` and `??` of operands of different kinds (`count || 'none'`, `name || 0`, `items.length || 'none'`, `n ?? 'unset'`) give a [union](#unions-of-primitives) of them: the left operand is evaluated once, its truthiness (emptiness for `??`) chooses, and only the chosen operand becomes the union value.
- Arrays, byte views, collections, objects and the objects of host APIs (`Intl.DateTimeFormat`, `RegExp`, `WeakMap`, `URL`) are truthy as conditions, whether read or made by a call. Arithmetic on booleans is a TypeScript error; `Number(flag)` converts one.

## Equality

- `===` and `!==` compare as JavaScript does, also an object that may be `undefined` with a defined one (`blobs[0] === blob` under `noUncheckedIndexedAccess`, for class instances and host objects such as `Blob`, `Response` and `Headers`).
- `==` and `!=` between a number, string or boolean and a value of the same kind or an empty one are `===` and `!==` (no conversion applies).
- Arrays, dictionaries, `Map`s and `Set`s compare by identity (`next !== items`): a program that compares a kind of them holds it in [shared handles](sharing.md). Owned typed arrays cannot be compared.

## Unions of primitives

Unions of primitive kinds (`number | string`, `number | boolean`, `boolean | string`, all three, each also optional) are Rust enums: `typeof` narrows them exactly, `===` compares kind and value as JavaScript does (`1 !== '1'`, `NaN !== NaN`), and `String()`, template literals and truthiness follow the member held.

A union can hold a `Buffer`, multiple numeric typed array kinds, and either an ordinary array or a class instance alongside primitives. For example, a `Promise<string | Buffer | Uint8Array | number[]>` keeps each result distinct. When every member is a string, Buffer, numeric typed array or ordinary array, `.length` works before narrowing. It counts UTF-16 code units for strings and elements for arrays and typed views. Use `typeof` to recognize a string, `Array.isArray` for the ordinary array, and `Buffer.isBuffer` for the Buffer. An `instanceof` check can recognize the class member or a particular typed array. Both a Node Buffer and a Uint8Array pass `instanceof Uint8Array`. Ordinary arrays and instances of classes extending Array pass `instanceof Array` and `Array.isArray`. These checks evaluate their input once.

A union may also have one array member (`string | readonly string[]`, `number | number[]`, also optional): a generic Rust enum (`StringOrArray<T>`) that `typeof` (`"object"`) and `Array.isArray` tell apart exactly; `Array.isArray` of a value whose type is or is not an array is constant.

- A narrowed read can borrow the array in place. An indexed write through a narrowed local uses shared storage so aliases see the update. A union holding both a shared typed array and a class instance keeps a separate tag for each.
- An array flows into such a union as the array does into any value: a fresh array, or a local at its last use (`f(xs)` followed by `xs.length` fails, since JavaScript would share it).
- `===` compares arrays in such a union by identity, as JavaScript does (the array's kind becomes [shared](sharing.md)); typed arrays compare by identity too in a union of typed arrays, `DataView`s, `ArrayBuffer`s and primitives, as [views of shared buffers](bytes.md#unions-of-views-and-buffers). `String()`, template literals and `+` of such a union give the member's own string (an array joins with commas).

A union of one array and one class or record member (`Item | Item[]`, also with primitives) is such an enum too: `Array.isArray` tells them apart. Returning the array such a union holds (`Array.isArray(v) ? v : [v]`, or `return v` after narrowing) returns the caller's own array, as in JavaScript: the array's kind becomes [shared](sharing.md).

A union may instead have one class member (`LiteElement | string`, also optional, also as array elements): a generic Rust enum (`StringOrObject<T>`) holding the object's handle. `typeof` (`"object"`), `instanceof` (of a pure operand) and narrowing tell the members apart; `===` compares a held object by identity and a primitive by value, as JavaScript does. The collector traces the objects such unions hold. `String()`, template literals and `+` of such a union convert a held object with its class's `toString` (or give `[object Object]`); a union holding a record object fails there.
- An array literal (also `[]`) where such a union is expected is its array member.

The object member may also be a numeric typed array (`'' | Uint8Array`, `string | Uint8Array`, also optional), held as its owned elements in the same enum: `typeof` is `"object"` for it, `Array.isArray` is `false`, and a narrowed read (`m ? m.length : 0`, also of a record field) reads the bytes.

Where TypeScript types `a && b` or `a || b` of a pure `a` as such a union (`com && strToU8(com)` is `'' | Uint8Array | undefined`; `s != n || (m && c)`), the falsy `a` (or the truthy one) is kept as it is: `''`, `0`, `false` and `undefined` stay distinct. A union value also flows into a union with more members.

After a guard narrows a local to several alternatives, those alternatives can flow into a different union. For example, after excluding `number[]` from `number[] | string | Uint16Array`, a function can return the remaining value as `number | string | Uint16Array`. When only numeric array kinds remain, the local supports numeric indexing.

A union can hold one plain record alongside primitive values. For example, a dictionary of `number | { size: number }` can store a counter and file metadata. Checking `typeof value === 'number'` distinguishes the counter. A record stored in the union retains its identity, so changing its fields after narrowing also changes what the original reference sees.

A union may instead have a `Date` member with primitives (`Date | string | number`, also optional), an enum whose `Date` variant is the shared Date handle:

- `typeof` is `"object"` for the Date; truthiness is true for it.
- `new Date(u)` builds a Date from the member held (a time value, a parsed string or a copy of the Date).
- `u == n` and `u != n` against a number convert a string member to a number and a boolean to 0 or 1, as JavaScript does; a Date is never loosely equal to a number (its primitive is a time string), and an optional union that is `undefined` is not either.
- `String()`, templates and `+` of such a union give the member's string: a Date its local time string.

## `null` and `undefined`

- `T | null` and `T | undefined` are a Rust `Option<T>` (the checked type says which empty value `None` is).
- A field, or a `let x;`, typed `T | null | undefined` without a value starts as `undefined`. `x += 'text'` on a `string | null` or `string | undefined` that is empty appends to `"null"` or `"undefined"`.
- `T | null | undefined` (a number, string, boolean, class instance, array or typed array) is `Option<Option<T>>`, which keeps them apart: `None` is `undefined` and `Some(None)` is `null`. Values of `T`, `T | null`, `T | undefined`, `null` and `undefined` flow into it (parameters, locals, results, fields).
- `=== null`, `=== undefined`, `== null` (either), their negations, `===` with another value (also `null` against `undefined`, which differ), truthiness, `typeof` (`"object"` for `null`), `String(x)` and `+` (`"null"` or `"undefined"`), and non-null assertions follow JavaScript.
- Where TypeScript narrows such a value (after `if (x === null) return;`, a local or field read is `T | undefined`), the read is the narrower value. `x !== null` of a value TypeScript already proved defined is constant.
- Arrays, `Map` values and dictionaries hold `T | null | undefined` as they hold `T | undefined`, keeping the two apart. `indexOf`, `lastIndexOf` and `includes` search arrays of optional values. A `Set` element or `Map` key cannot be optional.
- A parameter or local typed `undefined` alone is Rust's `()`: nothing is stored, and reads are `undefined`. A value typed `null` alone (a record field only ever `null`) is `()` too and reads `null`; a trailing `undefined`-only parameter may be omitted. A value typed `null | undefined` keeps the two apart, and a `T | null | undefined` that TypeScript narrows to it may be passed where it is expected.
- Optional values support `??`, `=== undefined` / `!== undefined`, truthiness, and TypeScript flow narrowing: once the checker proves a local declared as `T | undefined` is defined at a use, the compiler unwraps it there.

### Non-null assertions

A non-null assertion (`xs[i]!`, `bytes[i]!`) unwraps; where JavaScript would continue with `undefined`, the native code panics instead. An assertion written where the program's own types take the empty value (`{ base: base! }` for a `base: P | null` field, an argument, a returned value, an array element) passes the `null` or `undefined` on; an array element read there (`{ base: list[0]! }`) still panics. (In [packages compiled from JavaScript](../modules/javascript-packages.md#step-4-lowering), a property access whose receiver may be empty is lowered with such an assertion, `list.head!.value`: JavaScript throws a `TypeError` there, and the native code panics.) A catch clause could observe that difference. Inside a `try` block with a `catch`, an assertion read at once by a property read (`x!.name`, `x!.f()`, a string or numeric literal key `x![0]`) throws JavaScript's `TypeError` (`Cannot read properties of undefined (reading '0')`). An assignment (`x!.name = v`) evaluates its value and then throws `Cannot set properties of undefined (setting 'name')`, as in JavaScript; a compound assignment (`x!.n += v`) reads first and throws `Cannot read properties of undefined (reading 'n')` without running `v`. An entry TypeScript holds present without an assertion (`row[key].name` after a `delete`, or any index read without `noUncheckedIndexedAccess`) throws the same errors when it is missing; where the entry's type includes `null`, a missing entry TypeScript holds present panics, like a [narrowed field](classes.md#narrowing-of-fields) that was reset. A constant made by an assertion (`const x = (a ?? b)!`) whose every use is such a property read, write or call throws them at its first use, where JavaScript does. Three other kinds of assertion compile there. An element the program text proves is in the array (`xs[i]!` in `for (let i = 0; i < xs.length; i++)`, `xs[xs.length - 1]!` after `if (xs.length > 0)`) and a `Map` entry an `m.has(k)` test found (`if (m.has(k))`, or after `if (!m.has(k)) return`, with nothing in between that could delete it) are there, so the assertion is a plain read. A missing number used as a number (`xs[9]! + 1`, `m.get(k)! * 2`, a comparison) is `NaN`, and a missing value converted to text (a template, `String`, `+` with a string) is `"undefined"`, as in JavaScript. Other non-null assertions there fail at conversion.

## Optional chains

Optional chains (`a?.b.c`, `a?.[i]`, `a?.m()`) test their base once. `String(x)` of an optional string, number or boolean gives `"undefined"` when the value is missing.

A chain can change a collection: `weakMap.get(key)?.push(x)`, `map.get(key)?.set(a, b)`, `obj.list?.push(x)` and `owner?.items.push(x)` run the change only when the base is present, as statements (and `obj.list?.push(x)` as a value). The change reaches the collection JavaScript changes: a collection read out of a field, an element or a `Map` becomes a [shared handle](sharing.md), and a change after a deeper `?.` (`owner?.items.push(x)`) needs a base with identity, a class instance or a record whose fields change.

## Resource disposal

With the TypeScript `ESNext.Disposable` library, use a local `using` declaration to run a class’s zero-argument `[Symbol.dispose]()` method when control leaves the enclosing block. In an async function, `await using` prefers `[Symbol.asyncDispose]()` and waits for its `Promise<void>`. You can also call either method directly.

A record can be a resource too: an object literal or a value of the library’s `Disposable` or `AsyncDisposable` type, such as `using lock = { [Symbol.dispose]() { held = false; } }` or a function returning `Disposable`. The disposer can be a method, a function expression that reads `this`, or an arrow function. An `[Symbol.asyncDispose]` disposer can also be an `async` method or an async arrow or function expression (`{ async [Symbol.asyncDispose]() { await flush(); } }`); like an async callback, it owns copies of the locals it captures, which must not change. `AsyncDisposable`’s method returns `PromiseLike<void>`; every disposer a program writes returns a `Promise<void>`, which `await using` awaits. `await using` calls a record’s `[Symbol.asyncDispose]` when it has one, and otherwise falls back to `[Symbol.dispose]` as it does for classes. A class instance passed where `Disposable` or `AsyncDisposable` is expected disposes the instance itself. The record’s fields must not change anywhere in the program, because JavaScript reads the disposer once when the resource is acquired.

~~~ts
class Log { text = ''; }
class Entry {
  constructor(public log: Log, public label: string) {}
  [Symbol.dispose](): void {
    const log = this.log;
    log.text += this.label;
  }
}
export function example(): string {
  const log = new Log();
  {
    using first = new Entry(log, 'a');
    using second = new Entry(log, 'b');
  }
  return log.text; // 'ba'
}
~~~

Resources are acquired once, from left to right, and disposed in reverse order. Cleanup runs on normal completion, `return`, `break`, `continue` and exceptions. If an initializer throws, previously acquired resources still get disposed. A return expression runs before cleanup. Inherited methods and overrides dispatch on the acquired instance.

A cleanup failure propagates to the enclosing handler. If cleanup fails while another exception is pending, the handler sees a `SuppressedError` with Node’s name and message, whose `error` is the cleanup failure and whose `suppressed` is the pending exception. A catch clause narrowed with `e instanceof SuppressedError` reads both, and `new SuppressedError(error, suppressed, message)` makes one.

If an instance has only `[Symbol.dispose]()`, `await using` calls it synchronously, ignores its return value (even a promise), and resumes cleanup in a promise job. A synchronous throw from that fallback also reaches the handler after the pause. A subclass can add an async disposer to a synchronous base class. The actual instance determines which method runs.

Both forms skip the method call for `null` and `undefined`. An empty `await using` still affects job order. Consecutive empty resources share one pause before the next synchronous disposal or before leaving the block. Awaiting an actual disposer in the same block satisfies that pause.

Prefer declaring `[Symbol.asyncDispose]()` as an `async` method so failures reject its promise. In Node 24.14, a method that throws synchronously before returning a promise can run twice when a synchronous resource was acquired before it and an empty `await using` followed it. The compiled program calls the method once, so that case can report a different error.

A loop head can declare resources. `for (using r of resources)` (and `for (await using r of resources)`, `for await (using r of ...)`) disposes each value at the end of its iteration, also on `break`, `continue` and exceptions. `for (using r = open(); test; update)` disposes its resources once, when the loop ends.

At module level, `using r = ...` is disposed when the module finishes loading. As other top-level code does, it runs when the modules load [at compile time](module-data.md#module-data-computed-at-compile-time): the resource and its disposer can use module data, module functions and built-ins, and only top-level code can use the resource.

### Disposable stacks

`DisposableStack` and `AsyncDisposableStack` collect disposers and run them in reverse order:

- `stack.use(resource)` adds a resource (a class instance, record or another stack; `null` and `undefined` add nothing) and returns it, `stack.adopt(value, onDispose)` adds `onDispose(value)` and returns the value, and `stack.defer(onDispose)` adds a callback. Callbacks are arrow functions, function expressions or module functions; one held in a parameter is borrowed and cannot be stored.
- `stack.dispose()` (`stack.disposeAsync()`, `[Symbol.dispose]()`, `[Symbol.asyncDispose]()`) runs the disposers once and marks the stack `disposed`; a later call does nothing. A disposer that throws while an earlier failure is pending replaces it with a `SuppressedError` whose `suppressed` is the earlier failure, and the last failure is thrown after every disposer has run.
- `stack.move()` returns a new stack holding the disposers and marks the old one disposed, so a function can acquire several resources under `using` and return them only once all are acquired.
- `use`, `adopt`, `defer` and `move` throw Node’s `ReferenceError` on a disposed stack.
- A stack is itself a resource: `using stack = new DisposableStack()`, `await using stack = new AsyncDisposableStack()`.
- An `AsyncDisposableStack` awaits each disposer with Node’s job timing: the promise of a resource’s `[Symbol.asyncDispose]()` or of an async callback, and `undefined` after a resource with only `[Symbol.dispose]()` or a synchronous callback (a synchronous throw is not awaited).

Disposable values other than class instances, records and stacks are outside this subset.

## Symbols

`symbol` values are ids from a counter, compared by identity: `Symbol()` and `Symbol(description)` (the description converted with ToString; a module constant is created once), `===`, `typeof` (`"symbol"`).

- `symbol.description` (`undefined` without one), `symbol.toString()` and `String(symbol)` (`Symbol(description)`), `symbol.valueOf()`.
- `Symbol.for(key)` returns one symbol per key for the whole program (its description is the key); `Symbol.keyFor(symbol)` returns the key of a registered symbol and `undefined` for any other.
- Well-known symbols such as `Symbol.iterator`, `Symbol.asyncIterator` and `Symbol.species` have stable identities. `Symbol.iterator.description` is `"Symbol.iterator"`, but `Symbol.for("Symbol.iterator")` creates a different symbol and `Symbol.keyFor(Symbol.iterator)` returns `undefined`.
- [Maps and Sets](records.md#map-and-set) compare symbols by identity, including well-known and registered symbols.
- [Weak collections and references](records.md#symbol-keys-and-targets) accept fresh and well-known symbols. Registered symbols cannot be weakly held. Compiled programs retain symbol IDs indefinitely, so symbol targets never trigger cleanup.
- Descriptions and registered keys are kept in tables shared by all threads for the life of the program.
- A module constant such as `const EDGE = Symbol('edge')` can name a record field or class member, including through a named import. Use `{ [EDGE]: id }`, `type Tagged = Run & { [EDGE]?: string }`, `item[EDGE]`, or `box[EDGE]()`. Two constants with the same description name distinct properties. Record spread copies these fields and `JSON.stringify` skips them.
- To test whether a record has a symbol field, use `key in item`, `Object.hasOwn(item, key)`, or `Object.prototype.hasOwnProperty.call(item, key)`. The key can be any symbol computed at run time. These checks compare identity and distinguish an absent optional field from a field set to `undefined`.
- `Object.getOwnPropertySymbols(item)` returns the actual symbols of a record or class instance, in creation order. It skips string keys and prototype members. Instance fields appear in base-to-derived order even through a base-typed reference. Enumerating class fields without initializers requires JavaScript class field semantics (`useDefineForClassFields`, the default for ES2022 and later).
- To select a declared symbol field at run time, give the key a type such as `typeof LEFT | typeof RIGHT`. A record with named fields can also use `item[key]`, `item[pick()]`, and writes such as `item[key]++`. Writes require all possible fields to have the same type. The receiver and key each run once, in that order.
- An entry of an [open symbol index](records.md#dictionaries) or a symbol dictionary takes compound assignments as statements: `row[key]! += 2`, `row[key]!++`, `row[key] ??= 0`, `row[key] ||= v`, `row[key] &&= v`, and `+=` on strings. The receiver and key run once, then the entry is read, then the value runs (only when a logical assignment assigns), and the entry is written back in its position. A missing entry reads as `undefined`, so arithmetic on it gives `NaN` (`"undefined"` for `+=` on a string), as in JavaScript. They also give values (`const old = row[key]!++` is the old number, `NaN` for a missing entry; `x = (row[key]! += 2)`; `return ++row[key]!`; `String(row[key]!++)`), with a receiver and key that are names, `this` or their fields: the update runs as a statement just before its statement, under the same rule as a [destructuring assignment](#locals-and-statements) used as a value (nothing evaluated before it in the statement may run code or read the receiver, a field or an element). Elsewhere (a conditional operand, a loop condition, after a call) they fail at conversion.
- To share a fixed record field or class member, use `const EDGE = Symbol.for('edge')` with a string literal or a variable of that literal type. Constants registered with the same key refer to one property across modules and functions. A record declaring several such aliases needs the same required field type for all of them. Duplicate class fields fail at conversion.
- For a key computed at run time, use a [symbol dictionary](records.md#dictionaries), such as `const items: Record<symbol, string> = {}; items[Symbol.for(name)] = value;`. The registry accepts computed strings and `Symbol.keyFor` retrieves the registered name. For named fields on the same object, use a type such as `{ title: string; [key: symbol]: number }`. Read and write the fields independently with `row.title` and `row[key]`.
- A fresh function-local `Symbol()` can key a record created in that call. Declare both constants directly in the function body and access the literal through its own binding, as in `const key = Symbol(); const item = { [key]: 1 }; return item[key];`.
- `[Symbol.iterator]()` and `[Symbol.asyncIterator]()` methods of classes make them iterable (see [Generators and iteration](generators.md)).
- `[Symbol.dispose]()` and `[Symbol.asyncDispose]()` let classes and records participate in [resource disposal](#resource-disposal) through `using` and `await using`.
- `[Symbol.match]`, `[Symbol.search]`, `[Symbol.replace]` and `[Symbol.split]` methods let an instance or a class with static hooks [act as a string pattern](strings.md#custom-string-patterns).
- JavaScript uses these class members to convert an instance to a primitive.
  - `[Symbol.toPrimitive](hint: string)` receives `"string"` from `String(x)` and template literals, `"number"` from `Number(x)`, and `"default"` from `+` with a string. A zero-argument method can ignore the hint.
  - Without that hook, JavaScript tries `toString()` first for a string and `valueOf()` first for a number or `+`. The inherited `Object.prototype.valueOf` returns the object itself, so conversion skips it. The inherited `toString` gives `[object Tag]`.
  - `[Symbol.toStringTag]`, a getter or readonly string field, names the `Tag` (else `Object`).
  - `<`, `<=`, `>` and `>=` of instances convert both operands with the `"number"` hint, the left one first: two strings compare as strings and anything else as numbers. Records take part with `[Symbol.toPrimitive]` only.
- Direct class access works too, including inherited members and overrides. Use `obj[Symbol.toStringTag]` or `obj[Symbol.toPrimitive]("custom")` when the method accepts a string.
- A record such as `{ name: "Ada", [Symbol.toStringTag]: "User" }` gives `"[object User]"` through `String(item)` and `Object.prototype.toString.call(item)`. The tag can be optional or mutable. A missing or non-string record tag gives `"[object Object]"`. For records with their own `toString` or `valueOf`, use `Object.prototype.toString.call(item)`.
- `Object.prototype.toString.call(value)` reads that tag directly, skipping `toString()` and `[Symbol.toPrimitive]`. It evaluates the receiver once and distinguishes primitives, null, undefined, arrays, typed arrays, ArrayBuffers, dates, regular expressions, maps, sets and class instances, also as members of a union. A union that erases the distinction between an ArrayBuffer and its byte view fails at conversion.
- The class or a base class must define the conversion method. A method defined only on a subclass fails at conversion. Conversion methods must return a string, number or boolean. When adding an object to a string, both operands run before the conversion method, so the right operand can change what the method reads.
- Records can define `[Symbol.toPrimitive]` and `[Symbol.hasInstance]` as methods or function properties. A method or inline function expression can read and update fields through `this`. For example, `const item = { n: 1, [Symbol.toPrimitive]() { return ++this.n; } }` gives `2` through `Number(item)` and leaves `item.n` at `2`. An arrow function keeps its surrounding `this`.
- Call a hook that uses `this` on its record, either implicitly or directly. Aliases see the same changes. A spread copy with the same record shape uses its own fields when the hook runs. Detaching a receiver-dependent hook, copying it to a different record shape and declaring an explicit `this` parameter are unsupported.
- An [Array subclass](classes.md) can declare `static get [Symbol.species]() { return Array; }` to produce plain arrays.
- `static [Symbol.hasInstance](value)` on a class or base class decides `x instanceof Class`. For `x instanceof matcher`, a record can supply the same hook. TypeScript requires one accepted argument and a boolean result for `instanceof`. Direct calls such as `Class[Symbol.hasInstance](x)` use the declared method signature.

A record type can combine declared symbol fields with one [open symbol index](records.md#dictionaries) when their value types match or a declared type is one member of a union index value type. A dynamic key and a declared key that refer to the same symbol access the same property. Class member declarations need fixed keys. Other unsupported uses include additional well-known symbols as member names such as `Symbol.isConcatSpreadable` and custom species constructors (`Symbol.unscopables` only affects `with`, which modules cannot use), symbol-keyed properties of `globalThis` (`globalThis[Symbol.for(key)]`), and conversions of `Error` subclasses through these members. The checker rejects implicit conversions of a symbol to a string (template literals, `+`), which throw in JavaScript.

## Host feature detection

Compiled code recognizes ECMAScript built-ins and the globals supplied by the [host platform layer](host-apis.md).

- `typeof globalThis` is `'object'`.
- The global object can be read through a type of the program's (`const g = globalThis as unknown as { document?: Doc; WebSocket?: unknown }`), kept in a `const` or destructured. Each property is what Node.js 24 has: one it lacks (`document`, `addEventListener`) is `undefined`, and one that compiled programs provide (`crypto`) is that API. For one that Node.js has and compiled programs do not (`WebSocket`, `MessageChannel`, `navigator`), `typeof`, truth tests and comparisons with `undefined` or `null` give what Node.js gives, and any other use fails at conversion. `BroadcastChannel` is one of those: a program can test for it, and using it fails at conversion.
- `typeof globalThis.Blob` is `'function'` and `typeof globalThis.crypto` is `'object'`. `typeof fetch`, `typeof Headers` and `typeof Response` are `'function'`. Missing globals such as `window` and `document` give `'undefined'` in `typeof` checks. With `--target browser` they are `'object'` (see [Canvas](host-apis.md#canvas)).
- A property of an ECMAScript built-in global that TypeScript's `lib.es*` files do not declare (`Error.captureStackTrace`, a V8 extension) reads `undefined`; an `if` testing it is `if (false)`.

Code testing a missing global takes its fallback path. A read that would throw is not folded.
