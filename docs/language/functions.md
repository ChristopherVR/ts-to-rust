---
title: Functions and closures
---

# Functions and closures

## Functions

- Exported named functions and module-level `const` arrows with explicit parameter and return types.
- `void` evaluates its operand once and produces `undefined`. For example, `pick(void counter.step())` runs `step` before using the default for the first parameter. If `step` throws, `pick` never runs.
- Functions may return nothing (`void`), fall off the end when their result type includes `undefined`, and appear as call statements.
- A parameter the body assigns (`namespace = namespace || null;`, `count += 1`), also one with a default (`if (n < 1) n = 16;`), is copied into a mutable local, as JavaScript parameters are locals. So is a `Uint8Array` parameter of an async function (which owns a copy of its argument) assigned other bytes (`data = padded`).
- A local may reuse the name of a module function the current function does not call.
- A collection local owns its initializer when it is fresh: a literal, `new` collection or call result, or a conditional or `??`/`||` whose operands are all fresh (`packed ? group(n) : new Uint8Array()`, `pick(xs) ?? fail('empty')`).
- `const f = (x: number) => ...` and nested `function f() {}` declarations become local closures. A nested function declaration that is only called (not used as a value) may change an array, Map, Set or `Uint8Array` parameter in place (`target.set(bytes, at)`, `list.push(x)`): the argument is lent to it (`&mut`), as to a module function, so the caller's collection changes. Lending a local the function itself reads or changes fails at conversion.

### `never`

A function typed `never` (it always throws, or loops forever) returns `Result<Infallible, _>` (`!` when it cannot throw). A call of it diverges (`match fail(...)? {}`), so it ends the path it is on, as TypeScript's control flow analysis assumes (`if (!x) fail('missing'); use(x);`), and stands for a value of any type (`values[i] ?? fail('missing')`, `cond ? v : fail('bad')`).

## Rest parameters

A direct call to a module function, method or constructor preserves `arguments.length`. For example, `function n(x = arguments.length) { return x; }` returns zero for `n()` and one for `n(undefined)`. The count includes values from spreads into a named rest parameter. An arrow reads the count of its enclosing function. A method called through a base class receives the original count, and an explicit `super(...)` supplies its own count.

A function or method can read a fixed position such as `arguments[1]` when it corresponds to a visible, unchanged parameter. An omitted optional parameter reads as `undefined`. This requires simple named parameters without defaults or a rest parameter. Writes to the arguments object, dynamic indexes and forwarding the whole object remain unsupported.

Array callbacks and replacements with a known pattern can read the number of arguments JavaScript supplies even when they declare fewer parameters. For example, a function passed to `map` receives three arguments and one passed to `Array.from` receives two. A named function passed to `forEach` on an array, Map, Set or `URLSearchParams` can omit trailing parameters. Its return value is ignored and a thrown error stops iteration.

The callback of an array method (`map`, `filter`, `forEach`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `reduce`, `reduceRight`, `flatMap`, `sort`, `toSorted`) may also be a function value an expression computes: a record or class field (`items.map(options.format)`), an element of an array or dictionary (`xs.sort(orders[key]!)`), a conditional, or a call that makes the function (`xs.filter(matching(2))`). It is evaluated once, after the receiver and before the first element, as in JavaScript. Where evaluating it runs code, the receiver must be a `const`, a call or an array literal. A callback of `some`, `every` or `filter` given this way must return a boolean, and it cannot have a rest parameter.

Rest parameters (`function add(...values: number[])`) of module functions, methods and constructors take a borrowed slice: each call gathers its remaining arguments, including spread arrays (`add(1, ...xs)`), into a fresh array. A rest parameter may be destructured (`(...[first, second = 0]: number[])`).

Function types may end with a rest parameter (`type Join = (separator: string, ...parts: string[]) => string`): the value takes the gathered array as its last parameter, so a call through it gathers its arguments (and spreads, `join('-', ...xs)`) the same way, a closure for it may declare `...parts`, and a module function with a rest parameter can be used as such a value. A closure with a rest parameter for a function type without one (`run((first, ...rest) => ...)` for `(x: number, y: number) => number`) gathers the parameters from its position on: every call through the value passes each of them, so the array has one element per parameter (none when the type has no more). It fails at conversion when a gathered parameter is optional (JavaScript would gather only the arguments a caller passes) or is not a number, string, boolean or bigint (JavaScript would share an array or object argument with the rest array). A module function with a rest parameter used as a value of a function type without one (`run(sum)` for `(a: number, b: number) => number`) is an arrow function passing on the arguments its callers supply, when the type has no optional parameter. A function that changes its rest parameter fails at conversion.

## Destructured parameters

A parameter may be an object or array pattern (`function area({ w, h = 1 }: Size)`, `([x, y]: Point) => ...`), with nested patterns and defaults, in module functions, arrows, closures, methods and constructors. An object pattern may read a class instance (its fields and getters are read in the pattern's order), as in declarations in functions and `for...of` heads. The function takes the whole value as a hidden parameter and unpacks it at the start of the body, as JavaScript does after binding its arguments:

- a default (`{ size = 10 }`, `[a, b = 7]`) applies only when the value is `undefined` (not `null`), and is evaluated only then;
- a nested pattern reads from the field or element (`{ inner: { x } }`, `{ tags: [head, ...rest] }`); a nested pattern of an array element that may be missing needs a default;
- a name the body assigns is a mutable local, as parameters are;
- a parameter as a whole may also have a default (`[a, b]: readonly number[] = [1, 2]`).

Object rest (`{ a, ...rest }`) is a new record of the other fields (a shallow copy, as in JavaScript). Of an object whose fields change it holds the fields' values at that moment, sharing its arrays, dictionaries, Maps, Sets, objects and functions. Changing a destructured collection in place makes its kind [shared](sharing.md). Closure parameters may also have defaults (`(x = 1) => ...` for a function type whose parameter is optional).

## Generics and branded types

- A generic function used as a value of a function type (`xs.map(identity)`, `const f: (s: string) => string = identity`) is an arrow function calling it for that type's arguments. A type with optional parameters works where the function's parameters at those positions are optional or have defaults (`(x: number, n?: number) => string` for `wrap<T>(x: T, n = 1)`). In an instance of a generic function, a member its constraint declares is the instance type's own (`item.compareTo(best)` with `T extends Comparable<T>` calls the class's `compareTo`). A `const` naming a generic function (`const u = uniq`, `const toNumber = identity<number>`) stands for the function: each use after the declaration is compiled as a use of the function, so it can be called with several types. Without a function type to give it, a generic function cannot otherwise be a value.
- A plain object constant may hold generic functions (`const ops = { identity, first: <T>(xs: T[]) => xs[0] }`, also exported and imported), where every use reads a member by name (`ops.identity(1)`, `xs.map(ops.identity)`) or destructures it (`const { first } = ops`): each use of a generic member means the function itself. The object cannot also be passed on, printed or enumerated, a generic member cannot be assigned, a generic method cannot use `this`, and the object's other methods may use `this` only to read members that stay. A member of an interface or object type with a generic function type may name a generic function (`const tools: Tools = { wrap: wrapOne }`) when the program only calls it.
- Generic functions and functions with `unknown` or `object` parameters (`object | undefined` too) are compiled once per distinct set of argument types used in the module; an `object` parameter takes the argument's type when it is a class instance or a record with identity, and a dynamic value otherwise. Calls may give explicit type arguments (`brand<Twips>(n)`).
- A branded primitive (`number & { readonly [brand]: 'twips' }`, with no methods in the object part) is the primitive itself, and ambient `declare const` statements (such as a `unique symbol` brand key) are skipped: they have no run-time value.
- `typeof` tests on such parameters, and conditions that fold to constants, remove dead branches.
- An exported generic function whose type parameters all have defaults (`<F extends File = File>`) is exposed as its instance at the defaults. Other exported generic functions are not exposed.
- An indexed access on a type parameter (`kind: F['kind']`) takes that property's type in the type the parameter stands for. A key that is itself a type parameter (`get<T, K extends keyof T>(obj: T, key: K): T[K]`) gives one instance per literal key the calls pass, in which `obj[key]` is the property; a call whose key may name fields of different types fails. `Record<K, V>` in generic code is a dictionary when `K` stands for `string` or `number`.
- Generic code whose types cannot be compiled over a type parameter (`Record<K, V>` with `K` standing for a few names, `Partial<T>`, a `keyof T & string` parameter, `T[keyof T]`) is compiled from a copy with the types written in: a generic function once per list of type arguments its calls give (up to 8, called in its own module; one list where another module calls it), and a generic class that the whole program uses with one list. Where that is not enough, code over keys is written out too: a class's parameter standing for literal strings becomes the union of all of them, a class used with up to 8 lists of types is split into copies that keep its name (not one that is exported, has static members or is used as a value), a method with a key parameter (`get<K extends keyof C>(key: K): C[K]`) gets a copy per key (up to 16; not an overridden one, or one of an exported class), a member read by a key naming several becomes a branch per key, and a rest parameter of a tuple type (`(...args: M[K]) => void`) becomes its elements. A generic arrow or function of another function (`const pick = <T extends string>(name: string, of: readonly T[]) => ...`) is written out the same way. In a branch for a type the copy does not have (`typeof x === 'string' ? x : x.name` for strings) nothing is left to read from: such a read becomes a throw that never runs. The declaration must still check with the types in place of its parameters, and must not be exported from the entry module or overloaded.
- Conditional, mapped and indexed types computed from a type parameter (`Infer<S[K]>`, a recursive `DeepPartial<T>`) are resolved in each instance.
- A function type over `any`, `never` or `unknown` (`Fn<any, any>[]`, `map(f: (value: never) => unknown)`) holds any function: arguments and results pass as [dynamic values](dynamic-values.md), and the function keeps its identity.
- A function value is called as one of another type through a cast, as in `(listener as (payload: Events[K]) => void)(payload)`, or kept in a local first. In a program that does this with functions of a `never` parameter, the parameter takes an opaque value (`__tsr_dyn::Held`): each function gets back exactly what was passed, so errors, arrays and objects stay the shared ones. A function given a value of a type it does not take panics. Listeners that take `unknown` make such parameters dynamic values again.
- A `const` a closure mentions before its declaration, or in its own initializer (`const off = on(() => off())`), works; reading it too early throws JavaScript's `ReferenceError` where the program catches errors, and stops it otherwise.
- A generic class's field over its parameters that has no type of its own, such as a typed event emitter's `{ [K in keyof T]?: ((value: T[K]) => void)[] }`, has the type each instance gives it (`Emitter<Events>`), and `this.listeners[name]` in a method instance for a literal `name` is that field.

## Function values

### Borrowed function parameters

A parameter of a function type `(a: A) => R` takes `&mut dyn FnMut(A') -> R`, where `A'` is how a function parameter of type `A` is passed (slices and references for composites) and the result is owned.

- An optional one (`f?: ...`) takes an `Option` of it and supports `f?.(x)`, `if (f) f(x)` and `f?.(x) ?? d`.
- A function type may have optional parameters (`(name: string, value?: string) => string`): a call that leaves one out passes `undefined`. A closure of such a type may default the parameter (`(name, value = '') => ...`), and a module function with optional or defaulted parameters can be passed as one (a defaulted one through a closure that passes its arguments on).
- A function-typed parameter can default to a module function that cannot throw, a [numeric Math method](numbers.md) or an arrow function that uses no parameters or locals. For example, `op: (x: number, y: number) => number = Math.pow` uses exponentiation when the caller omits the callback. `Math.min`, `Math.max` and `Math.hypot` also work with rest parameters. Callers pass an `Option`, and the parameter cannot also take throwing functions.
- Arguments can be arrow or anonymous function expressions (lowered to Rust closures that capture locals by reference, `FnMut` when they change them; missing trailing parameters are ignored), module functions with exactly the parameter's signature, or function values in scope (passed on with a reborrow).
- A function type or interface method can have optional parameters (`move(to: string[], name?: string)`): each is `T | undefined`, a closure may declare it `name?` too, and a call through the value that leaves it out passes `undefined`. A function type may end with a rest parameter (see [Rest parameters](#rest-parameters)).
- A closure or function-typed parameter that can throw returns `Result`, found by a fixpoint over the module; a `throw` in a closure leaves the closure.
- JavaScript sharing stays unobservable: while a closure can still be called (up to its last use, or the end of a loop that calls it), the locals it changes cannot be used elsewhere and the locals it reads cannot change, including through the call's other arguments.
- A module function that changes an array parameter can be passed as a function value too: the function type's parameter becomes `&mut` (`&mut dyn FnMut(&mut Vec<f64>, &[f64])`) for every function passed as that type (found with the parameter fixpoint), and callers of the value lend a local they own; closures cannot take such parameters.

### Function pointers

- Module arrays can hold functions and arrows, including callbacks that throw when called. For example, `TABLE[i]!(x)` propagates a failure from the selected callback.
- A function can return a function value that captures nothing (a module function, a non-capturing arrow, or one read from such a table; optionally `undefined`) as a Rust `fn` pointer, called directly (`pick(flag)(x)`) or with `?.()`.

### Owned function values

Arrays and maps can store capturing closures as values. Returning the collection keeps the captures alive. Array callbacks take their elements (`fns.map(f => f())`, `fns.forEach((f, i) => f(i))`, `reduce`, `some`, `filter`). Copying the array with a spread shares the captured cells, and replacing a map entry leaves previously retrieved callbacks usable.

Owned function values are `Arc<dyn Fn(..) -> Result<R, Error> + Send + Sync>` (in a `Func` newtype, behind a `__TsrFnN` type alias per signature; calling one may fail, so its callers return `Result`). They are used where a borrowed closure cannot be:

- `Set` elements and `Map` keys that are functions (see [Function identity](#function-identity));
- string-keyed dictionaries of functions, including nested dictionaries. A closure stored in a local dictionary retains its captures. Calling a missing entry raises a catchable `TypeError`.
- class fields and record fields of function type (`assign: (a: A) => R`, `onError?: (m: string) => void`);
- interface members declared as methods (`pair(index: number): FcLcb`): an object literal or a class instance implementing the interface is a record of function values; a method written in an object literal (`{ get(name) { ... } }`), `async` or not, is such a function value, like an arrow property, also in [module data](module-data.md) when it does not use `this`; an instance's members calling its methods on the shared object;
- function parameters the body stores, returns, captures in a value or forwards to another parameter that escapes, including through recursive calls, and those several of its closures (or a closure and the body around it) call;
- functions returning a closure that captures their parameters or locals (a captured array, `Uint8Array` or `DataView` parameter is copied into the function value, which reads the bytes as they were at the call);
- methods of an object literal that use `this` (`{ n: 0, inc() { this.n++; } }`), in a function or at module level (also exported, a default export or nested in another such object): the object is [one with identity](records.md#records-whose-fields-change) and each method a closure over it. A method of a literal written in a function may return the object (`add(p) { this.parts.push(p); return this; }`, chained as `builder.add('a').add('b')`). The program may only call such a method by name (`counter.inc()`): a program that reads it (`const f = counter.inc`, `counter.inc.call(x)`, destructuring, a dynamic key), copies an object that has it (a spread, object rest, `Object.assign`) or passes one to a built-in that takes its methods fails at conversion. A literal with getters or setters is instead [an object of its own class](records.md#object-literals-with-getters-and-setters), with the rules of class methods;
- local closures used as values, including an `abort` listener a signal keeps;
- a `let` holding a function (`let abort: () => void = () => {}`), which later assignments replace with other owned values, also one that may hold none (`let wake: (() => void) | undefined`);
- a local function that a stored function value calls (`const fail = ...; stream.on('error', e => fail(e))`);
- a local closure that refers to itself (`const f = (n: number): number => n < 2 ? 1 : n * f(n - 1)`, or a listener that removes itself). It reads itself through a weak reference, so it does not keep itself alive.
- an arrow or function expression given to a local declared as a union with a function type (`const one: string | Fn = (n: number) => n - 1`), as a module function's name is.

A nested helper that is only called locally can borrow a function parameter from the enclosing invocation. This includes a local function declaration that passes the parameter to `String.replace`.

A returned closure or a function held in a field can accept another callback. Local and exported arrows can return these closures, so a curried call such as `caller(2)(x => x + 1)` yields `3` with the definition below.

```ts
function caller(n: number) {
  return (f: (x: number) => number) => f(n);
}
```

An arrow returned by an instance method or getter can also capture the instance through `this`. When a class implements a callable interface property with a field or getter, the interface reads it on each access. Saving or destructuring the function keeps the value selected by that read. An implementation may ignore trailing arguments. Callers still evaluate them in order.

A function type returning a value or a promise of it (`(file: File) => boolean | Promise<boolean>`) is a function returning a promise. A plain value is returned as a promise already fulfilled with it. A call of such a function must be awaited, or passed to `Promise.resolve` or as an item to `Promise.race`, `all`, `allSettled` or `any`, where a value and a fulfilled promise take the same jobs. Returning the call from an async function fails at compile time, because Node adopts a returned promise two jobs later than a value.

Such a result can also be kept in a local and tested before it is used, with `instanceof Promise` or a predicate of the program that only looks at `typeof`, `null` and `then`:

```ts
let bytes = options.serialize();
if (isThenable(bytes)) bytes = await bytes;
const done = options.write(bytes);
if (done instanceof Promise) await done;
```

The program then runs on without waiting where the function returned a plain value, as in JavaScript. Any other use of such a local (`typeof done`, passing it on) fails at conversion.

A function type with several call signatures is supported when every signature has the same compiler type. For example, `typeof fetch` with both the DOM and Node.js declarations is one function type.

An optional function field narrowed by a check (`if (options.label) options.label(x)`) is called directly. If something cleared it after the check, the call raises a catchable `TypeError` (`options.label is not a function`), as in JavaScript. `Object.entries` of a dictionary of function values gives `[key, function]` pairs.

Arrows, function expressions and module functions become owned values when stored or returned; `a || b` and `c ? f : g` of function values are owned when either side is. An owned value is lent to a function-typed parameter (`twice(q.assign, 1)` wraps it in a closure), called as `this.assign(x)`, `f(x)`, `f?.(x)` or `(f || g)(x)`, and `typeof f === 'function'` tests whether an optional one is set.

A function that takes callbacks is a value as well: stored in a table, passed as an argument, and a parameter's default (`mapBlocks: typeof mapB = mapB`). As a value it takes its callbacks as owned function values. One whose callback changes an argument in place cannot be a value.

### Function identity

Function values compare by identity, as in JavaScript. Each evaluation of an arrow or function expression makes a new function, which keeps its identity wherever it is stored or passed, and every value of a module function is the same function. So `===` and `!==`, `indexOf`, `lastIndexOf` and `includes` of an array of functions, and functions as `Map` keys or `Set` elements work, which covers removing a listener (`const i = list.indexOf(listener); if (i >= 0) list.splice(i, 1)`, `handlers.delete(listener)`). A function parameter that is compared, or passed to a method that keeps it (`this.listeners.push(listener)`), is an owned function value.

A method passed to a function of the program, a class instance passed as an interface of functions, a module function with defaulted parameters or callback parameters used as a value and an interface property read through a getter make a new function value where JavaScript passes the same function, so a program with any of them and a comparison of two owned function values fails at conversion. Two names of functions the program declares (`f === g` of `function` declarations or `const` arrows) always compare.


### Methods as callbacks

A method can be passed without its object, as a callback to an array method (`map`, `forEach`, `filter`, `sort`, ...), `then`, `catch`, `finally`, `replace` or a function of the program:

```ts
const fmt = new Intl.NumberFormat('en-US');
prices.map(fmt.format);
words.map(parseInt); // [10, NaN, 2] for ['10', '10', '10'], as in JavaScript
apply(shape.describe, 3);
```

JavaScript reads the method once and calls it with `this` undefined. This works for:

- the console's methods, which Node.js binds (`promise.catch(console.error)`, `items.forEach(console.log)`, which prints each element with its index and the array);
- the bound built-ins `Intl.NumberFormat`'s and `Intl.DateTimeFormat`'s `format` and `Intl.Collator`'s `compare`;
- global functions (`parseInt`, `parseFloat`, `encodeURIComponent`, ...) and static methods of `Math`, `JSON`, `Number`, `Object`, `Array`, `String`, `Date`, `Reflect`, `BigInt` and `Symbol`;
- a class's method, static or not, an object literal's method, and an object literal's or class's property holding an arrow function, when it does not use `this`, `super` or `arguments`.

The callback gets the arguments the caller passes, up to the method's own parameters. Nothing may assign the method. Any other object (`report(new Intl.Collator(locale).compare)`, `call(make().greet)`) is evaluated once, where the method is passed, as JavaScript reads the method there; its type must be one the module can name (not a class declared in a function).

Passed to a built-in caller (an array method, `then`, `catch`, `finally`, `replace`, `Array.from`, ...), these throw the `TypeError` Node.js throws, when the caller calls them:

- A class's method whose first step reads a property of `this` (`return this.lines.length`, `this.lines.push(x)`, `if (this.#count > 0)`): `Cannot read properties of undefined (reading 'lines')`. Its parameters must be plain names. A caller that never calls it (`[].forEach(log.add)`, `sort` of one element) throws nothing, as in Node.js.
- A built-in method that checks its `this` first, on strings, arrays, Maps, Sets, numbers, dates, regular expressions, promises, typed arrays and the other built-in classes: `[1].map(text.charAt)` throws `String.prototype.charAt called on null or undefined`. The message is the one the compiler's Node.js gives.

These fail at conversion:

- A method that uses `this` other than by reading a property of it first (`console.log(x); this.lines.push(x)`), also when an override in a subclass does, an object literal's method that uses `this`, and a method that uses `this` passed to a function of the program (which could call it with a `this` of its own). Pass an arrow function instead (`xs.forEach(x => log.add(x))`).
- Built-in methods that work without their object or do not check it first (`obj.hasOwnProperty`).
- A method with a rest parameter, one that a subclass overrides, and a method passed where the caller gives it its own `this` (event listeners).

A built-in method's `thisArg` (`xs.map(callback, thisArg)`, also `forEach`, `filter`, `some`, `every`, `find`, `flatMap`, `Array.from` and `forEach` of a `Map` or `Set`) works when reading it has no effects (`this`, a literal, `null`, a `const`): an arrow function, a function that does not use `this`, or a callback parameter the function passes on (`each(xs, callback, self)` calling `xs.forEach(callback, self)`), ignores it; a function expression given the `this` it is written in (`xs.map(function (this: Scaler, x: number) { return this.scale(x); }, this)`), or a `const` it declares no name of (`xs.forEach(function (this: Counter, x: number) { this.n += x; }, counter)`), runs as an arrow reading it; and `obj.method` given `obj` itself (`xs.map(scaler.scale, scaler)`) calls the method on `obj` with the arguments it declares. Other `thisArg`s fail at conversion.

### Bound methods

`object.method.bind(object)` and `fn.bind(null)` work where the program declares the method or function, also with leading arguments that are literals, `const`s, parameters or `readonly` properties (`add.bind(null, 1)`, `this.logger.log.bind(this.logger)` with a `readonly logger`), and `method.bind(object)()` calls it at once. The result is a function calling the method on that object, so overrides apply. The method may use `this`. A method that does not use `this` can also be kept in a `const` that is only called (`const double = math.double; double(2)`). The bound function's `name` (`"bound method"`) fails at conversion, as do a rest or generic method.

### `name` and `length`

`f.name` and `f.length` of a function the program declares are constants: a function declaration, an arrow or function expression in a `const` or `let`, a class's method (static or not), a class field holding an arrow or function expression, and an object literal's method or arrow property. `name` is the name JavaScript gives the function (`add`, the variable name of `const arrow = () => ...`, the method's or field's key). A `let` the program assigns keeps its `name` when every assignment is an arrow or anonymous function expression (`handler = () => ...`), since JavaScript names each after the variable. `length` counts the parameters before the first one with a default or the rest parameter. `typeof f` is `"function"`.

`String(f)`, `` `${f}` ``, `'' + f` and `f.toString()` of such a function give its source text as Node.js prints it when it runs the TypeScript file itself. Node.js strips the types by replacing them with spaces, so the text is the function's text in the file with its TypeScript syntax blanked out:

```ts
function add(a: number, b: number): number { return a + b; }
String(add); // 'function add(a        , b        )         { return a + b; }'
```

A method's text starts at its name (or `async`, `*`, `get`), not at `static`. A program bundled with esbuild or compiled with `tsc` prints other text, since those tools reprint the code.

These fail at conversion:

- The `name` and `length` of other function values, such as a function parameter, and of a local function used only for them.
- `length` of a method a subclass overrides, and of a `let` the program assigns.
- `String(f)` of other function values, of a function the compiler's earlier rewrites changed, of a decorated method, and of a file Node.js cannot strip (enums, namespaces, parameter properties).

### Shared cells

An owned closure holds its captures. This also applies when a compiled helper retains a callback for a later job, such as a `setImmediate` callback. A local it changes, or one assigned after it is made, is a shared cell (`Cell<T>`, an `Arc<Mutex<T>>`) that the function and every closure read and write in place (the cell is locked only for one read or write, never across a call), so a returned arrow can keep counting:

```ts
export function counter(): () => number {
  let count = 0;
  return () => ++count;
}
```

A local closure that changes a local read between its calls, or reads one changed while it can be called, shares a cell the same way. So do a closure and the code around it that both call another local closure changing what it captures (`const flush = () => { ... }`, called in a callback and after it). So does a function value a library method stores rather than calls (`fns.push(() => i)`, `handlers.set(key, () => label)`): a later change of the local shows through it. Numbers, strings, booleans, class instances, dynamic values, views and buffers of [shared ArrayBuffers](bytes.md#shared-arraybuffers), unions of these and optional ones can be cells, in locals and in parameters of functions and methods.

### Functions used before they are declared

A function declaration can be used above the place it is written, as JavaScript allows, and local functions can call each other (`even` calls `odd`, which calls `even`), in any mix of declarations and `const` arrow functions. A function that reads a `const` declared after it (`const timer = set(done); function done() { clear(timer); }`) reads the value it has by then. Called earlier it throws JavaScript's `ReferenceError` in a program that catches errors, and stops the program in any other.

A `let` holding a function can be assigned another one (`let wake: (() => void) | null = null`), also from a closure. Functions that refer to each other keep each other alive (see [Limitations](../limitations.md)).

### Not supported

- A byte array as a cell. A record an owned closure changes is an [object with identity](records.md#records-whose-fields-change), and an array, `Map` or `Set` it changes is shared: the function and the closure hold one object.
- Owned functions that need a borrowed callback to escape and owned closures that require a dynamically bound `this`.
- Class field initializers that capture `this` before the object exists, other than a field holding an arrow function (`handle = () => this.name`, which is assigned as soon as the object exists; a later field initializer reading it, or code calling it before every field is assigned, fails).
- `this` in borrowed closures other than arrows in methods, using the `arguments` object beyond its count, reading the count through arbitrary function values, and generic functions as values without a contextual function type (other than through a `const` naming one, or a member of a plain object, see [generics](#generics-and-branded-types)), generic functions in arrays and class fields, or as values of a type whose optional parameter the function requires.

All of these fail at conversion. Async arrows and promise callbacks have their own capture rules; see [Async](async.md#captures).
