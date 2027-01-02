---
title: Errors and exceptions
---

# Errors and exceptions

## `throw`

- `throw new Error(message, { cause })` and the other built-in error constructors (including `AggregateError`, also called without `new`) make the function return Rust `Result<T, Error>`, where the error's `Display` matches `Error.prototype.toString`. Callers propagate the error with `?`. A class extending `Error` can take `options?: ErrorOptions` and pass them on (`super(message, options)`); such a value can only be passed on. A class that leaves its constructor to `Error` takes them too (`new ServiceError(message, { cause })`). `e.cause` returns the attached cause (or `undefined` when absent), and `e.errors` returns an `AggregateError`'s error array. Its elements can be claimed as Errors (`e.errors as Error[]`, `e.errors.map((x: Error) => x.message)`) where the program lists and rejects with nothing else; elsewhere the claim fails at conversion, as does `return v as Error` of an `unknown` parameter given a caught value that may be something else.

- Classes extending `Error` and the built-in error types can be thrown too (see [Classes extending the built-in errors](#classes-extending-the-built-in-errors)).
- You can throw plain data objects and arrays. A local literal and its caught value share identity. Mutating a property through either reference changes what the other sees, even after a rethrow. A module-level record cannot be thrown or passed as `unknown` itself (the catch could change it, and here it would change a copy); `throw { ...data }`, a new object, works when its fields are strings, numbers and booleans.
- You can throw a string, number, boolean, bigint, symbol, `null` or `undefined`. The value keeps its type through function calls, rethrows and `finally`. In an async function it becomes the [promise rejection reason](async.md#rejection-reasons). A conditional choosing among such values and errors (`throw error === undefined ? null : error`, an Error's `cause`) throws the one it chooses; elsewhere `c ? error : null` is an `Error | null` like any other.
- You can throw or reject with an object of a class that does not extend `Error` (see [Class instances and functions](#class-instances-and-functions)), and with a function.
- Module-level data that calls a fallible function panics on error, and data is initialized lazily on first use.
- A function typed `never` returns `Result<Infallible, _>`; see [Functions](functions.md#never).

## Classes extending the built-in errors

A class can extend `Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError` or `URIError`, and further classes can extend it (see [Classes](classes.md#error-classes)). Its objects are `instanceof` its classes, the built-in type and `Error`, whether they are held as their class, as `Error` or `TypeError`, as `unknown`, or caught. Their `name` is the built-in type's until a constructor, a field or an assignment gives them one of their own. `AggregateError` and `SuppressedError` cannot be extended.

Any of these classes can override `toString`:

```ts
class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
  override toString(): string {
    return `${this.name}(${this.status}): ${this.message}`;
  }
}
```

The override is what `String(e)`, a template, `+`, `e.toString()` and `String` of a value holding the object give, and `super.toString()` above it gives `name: message`. As in Node.js, `stack`, `console.log`, `util.inspect` and the report of an uncaught error do not call it. The override's parameters must all be optional (a conversion passes none), it cannot throw, and (with the functions of the program it calls) cannot assign, increment or delete anything but its locals, or call an array, `Map` or `Set` method that changes one that is not. `join` of an array of errors converts each as `String` does. `%s` of an object whose class (or a base below `Error`) declares the override prints what `String` gives; where only a subclass of the value's type declares it, `%s` after a format string fails at conversion. `valueOf` and `[Symbol.toPrimitive]` on a class extending `Error` fail at conversion.

## `try`, `catch` and `finally`

`try`/`catch`/`finally` (also `catch` without a binding and `try`/`finally`), nested, in loops, closures, callbacks and methods, follow JavaScript completion semantics.

- A `try` block is a labeled Rust block: a failing call or `throw` inside it leaves the block with the error (through the `__tsr_catch!` macro in place of `?`), and the catch clause runs on it.
- Without `finally`, `return`, `break` and `continue` leave the block directly. With one, they record a completion, the `finally` block runs, and the completion is replayed after it, while a `return`, `throw`, `break` or `continue` in the `finally` block overrides it.
- A function whose every failure is caught no longer returns `Result`: fallibility is computed per `try` block in the same fixpoint as functions and closures.
- `try`/`catch`/`finally` work across `await` in async functions.
- An empty `catch {}` discards the error. Changes made before the throw remain visible and execution continues after the handler.

### The catch binding

The catch binding (`unknown` or `any`) supports:

- `e.message`, `e.name` and data properties such as `e.detail` and `e[0]` on thrown data, including reads through a record or array assertion
- `Array.isArray(e)` and `JSON.stringify(e)` for data
- the same reads of a thrown [class instance](#class-instances-and-functions), without narrowing first
- `String(e)`, template and `+` conversion (`Error.prototype.toString`, or the thrown object's [`toString` override](#classes-extending-the-built-in-errors));
- assertions to `Error`, or to a built-in subclass with no members of its own (`TypeError`, `RangeError`, `SyntaxError`, ...), such as `(e as Error).message` (see below for programs that throw primitives), and `name` or `message` of the Error a call gives (`toError(e).message`) where the function it calls asserts nothing;
- `typeof e`, strict equality with a primitive, [loose equality](dynamic-values.md#narrowing) with a dynamic value, string, number, boolean, `null` or `undefined`, and operations on strings, numbers, booleans, bigints or symbols after a `typeof` check;
- `e instanceof Error` (false for a primitive), `Error.isError(e)`, `e instanceof TypeError` and the other built-in error constructors;
- `e instanceof C` for classes extending `Error`, narrowing `e` to the thrown object, so its fields and methods can be used;
- `e instanceof C` for other classes, narrowing `e` to the thrown object in the same way, and `e === object` for a class instance. The same tests work on a [dynamically typed value](dynamic-values.md) holding a caught value (`failures.filter(f => f instanceof RangeError)` of an `unknown[]` uses them per element);
- `throw e`, which rethrows the same error;
- printing it: `console.log(e)`, `console.error('failed:', e)`, `util.inspect(e)`, `util.format` (see [Printing errors](#printing-errors));
- keeping it as an `unknown` value: in a property (`{ ok: false, error: e }`), an array (`failures.push(e)`, `[e]`), an `unknown` local or a return value. The value holds the reason, which `JSON.stringify`, `typeof`, `String` and rethrowing read as JavaScript does, and `instanceof` gives a thrown object back with its members (see [Caught objects kept as `unknown`](#caught-objects-kept-as-unknown)). Not in a program that throws functions;
- the `errors` of an `AggregateError` (`e.errors.map(x => x.message)`, `for (const x of e.errors)`, `(e.errors[0] as Error).message`), whose elements the compiler types as `Error` where the program leaves them `any`; that fails at conversion where the program lists other values;
- after `e instanceof Error` (or `Error.isError(e)`), `e` as a value of type `Error`: passed to a function, stored in an `Error` local, array or field, returned. It keeps its class (`errs[0] instanceof AppError`). Not in a program that declares a type guard for an `Error` type (`x is Error`), which could narrow thrown data or a primitive;
- assertions to a class extending `Error` where a member is read (`(e as AppError).code`, or `const error = e as AppError` and `error.code`): the thrown object, and the program stops where the caught value is not of the class (Node.js gives `undefined` there, so test with `instanceof` where other errors reach the clause). `name`, `message`, `cause` and `stack` are those of whatever was caught, as after `as Error`;
- `const err = e as Error` read only for `err.message` and `err.name`, which follow the rules for `(e as Error).message` below (so does `const err = e as NodeJS.ErrnoException`);
- keeping it. Where only Errors can reach the catch clause, `e as Error` is the Error itself: assigned to a local, pushed to an `Error[]`, put in a field or returned (`return { error: e as Error }`). A `let last: unknown` local inside a function keeps any caught value, and supports what `e` does in its catch clause (`throw last` rethrows the very value). A local declared as an Error (`let last: Error | undefined; ... last = e as Error`) does so even where a primitive or data can reach the clause, if it is only rethrown, converted to a string, tested (`if`, `!`, `instanceof`, comparisons, `typeof`) and read for `message` and `name`, which follow the rules below. An `Error | undefined` value supports `?.message`, `String`, `instanceof` and comparisons;
- `catch ({ message, name: kind }: any)` and `const { message } = e as Error`: a flat pattern without defaults or rest, read one property at a time as `e.message` would be. The first fails at conversion where a primitive may reach the catch clause (destructuring `null` or `undefined` throws a `TypeError` of its own); the second follows the rules for `(e as Error).message`;
- passing `e` to an `unknown` parameter of a function of the program (`report(e)` for `function report(err: unknown)`): the function is compiled for a caught value, and `err` supports what `e` does in its catch clause (`instanceof`, `typeof`, `String(err)`, `JSON.stringify(err)`, `throw err`, `(err as Error).message`, passing it on to another such parameter). Its `(err as Error).message` counts as able to see a primitive.

`name` and `message` of an Error can be assigned (`(e as Error).message = 'context: ' + (e as Error).message`, `err.name += '!'`), and every reference to that Error sees the change; where the value may not be an Error, the assignment fails at conversion. In the constructor of a class extending `Error`, `this.name = this.constructor.name` and `new.target.name` give the constructed class's name; `Object.setPrototypeOf(this, new.target.prototype)` (or with the class constructed) and `Error.captureStackTrace(this, ...)` change nothing a compiled program can observe.

Check `e instanceof Error` before reading its fields if the code can throw a primitive. Name and message are read from the thrown object, so changes after the throw are seen.

`(e as Error).message` and `(e as Error).name`, and `err.message` and `err.name` of a rejection handler's parameter declared `Error` (`.catch((err: Error) => ...)`), claim a string, but in JavaScript they are `undefined` when the caught value is a primitive (`throw 'x'`, `Promise.reject(42)`), and the object's own property when it is thrown data (`throw { message: 'm' }`). Where a primitive or data can reach the catch clause or handler, these reads give exactly that: they work in `String(...)`, a template, `+` or `+=` on a string, `===` and `!==` with a value other than `undefined` or `null`, and where the value is kept as `unknown`. Using the read as a string (calling a method on it, storing it in a `string`, returning it as one, comparing it with `undefined`) fails at conversion, because a `string` cannot hold `undefined`; narrow the value with `instanceof Error` first. Where only Errors can reach it, the read is a string.

The compiler works out what can reach each catch clause, `.catch(h)` handler and `.then(f, h)` handler written at the call:

- A catch clause sees what its `try` block throws: its `throw` statements, the functions it calls, through any number of calls, and the rejections of the promises it awaits. A promise kept in a `const` is followed to where it was made.
- A handler sees what its promise rejects with: what the async function that made it throws, a `Promise.reject(x)`, a promise executor's `reject(x)`, and what earlier handlers in the chain throw.
- A `throw` of a catch binding (a rethrow) passes on what reaches that catch clause.
- Functions JavaScript calls without a call expression count too: getters on a property read, `toString` and `valueOf` in a conversion, iterator methods in a loop or spread, `then` when an object is awaited, and a generator's body, which also sees what any `gen.throw(x)` in the program passes in at a plain `yield`.
- Host APIs throw and reject with Errors. The exceptions are `Promise.reject`, a generator's `throw`, an `error` event (`emit('error', x)`, `destroy(x)`), and an abort reason given to `abort(x)`, which counts for host calls given an `AbortSignal`.

The analysis is conservative. A call it cannot follow (a function passed as a value or held in a variable, a parameter, a field holding a function, a method of an interface, a package function), a promise held in a parameter, field or `let`, and a value typed `unknown` or `any`, count as able to throw anything. So does a value typed `Error` that the program may have given something else: a caught value asserted to `Error` and kept or passed on, `any` or data given where an `Error` is expected, or the `Error` parameter of a function passed as a value. A program that uses `Proxy`, `Object.defineProperty` or functions under computed keys turns the analysis off. A handler that is not written at its `.catch` or `.then` call keeps the program-wide answer.

The streams runtime rejects with the reasons streams are errored or cancelled with, which can be primitives, so `(e as Error).message` is not a string in a handler that awaits a stream operation. A `try` that does not touch streams reads it as a string.

```ts
function describe(n: number): string {
  try {
    if (n < 0) throw n;
    return 'ok';
  } catch (e) {
    if (typeof e === 'number') return 'negative ' + Math.abs(e);
    throw e;
  }
}
```

### Class instances and functions

`throw new HttpFailure(404, 'missing')`, `Promise.reject(new Refusal(code))` and a rejection from an `async` function or a promise executor keep the object itself as the reason. A catch clause sees the same object: `e instanceof HttpFailure` narrows `e` to it, its fields and methods work, and changes made through `e` show through every other reference. `typeof e` is `"object"`, `e instanceof Error` and `Error.isError(e)` are false, `===` compares identity, and `throw e` rethrows the same object.

`String(e)`, a template and `+` convert the object as JavaScript does when the conversion happens: through the class's `toString`, `valueOf`, `[Symbol.toPrimitive]` or `[Symbol.toStringTag]` when it defines one, and to `"[object Object]"` otherwise.

```ts
class HttpFailure {
  constructor(public status: number, public detail: string) {}
}

function load(path: string): string {
  try {
    return fetchPage(path);
  } catch (e) {
    if (e instanceof HttpFailure) return `failed with ${e.status}`;
    throw e;
  }
}
```

A thrown function keeps its identity through rethrows and `finally`; `typeof e` is `"function"`, and `e instanceof Error` is false.

A caught value that is not narrowed can be read as the thrown object without `instanceof`: `e.detail`, `e?.detail`, `e['detail']`, `(e as { code: number }).code` and `(e as Error).message` read the object's own field, or call its getter, at the time of the read, and give `undefined` when its class has neither. The program tests the value against each thrown class in turn (and against the classes extending `Error`, whose fields such as `e.code` read the same way), and reads any other reason (an `Error`, data or a primitive) as before. A catch clause or handler that no thrown class instance or function can reach (see [the catch binding](#the-catch-binding)) skips these tests and reads the value directly. `JSON.stringify(e)`, `Object.keys(e)`, `Object.values(e)`, `Object.entries(e)` and `Object.hasOwn(e, key)` see the object's own fields in the order JavaScript defines them (each class's parameter properties, then its declared fields, base classes first); getters and methods are on the prototype, so they are left out.

The same tests decide these uses:

- `e.method(a, b)` calls the method of the thrown object's class with the object as `this`. When the object's class has no such method, or the reason is not a class instance, it throws JavaScript's `TypeError` (`e.method is not a function`; `Cannot read properties of null (reading 'method')` for `null`). Arguments left out are `undefined` (or the parameter's default), and arguments are evaluated once, in order, after the read of the method and before the call or the `TypeError`, as in JavaScript. `e?.method()` gives `undefined` for `null` and `undefined` instead, and so does a chain going on past the call (`e?.method().x`, `e?.toString().length`), which otherwise reads the call's result. The result is a dynamic value, which can be read further (`e.list().length`).
- `e.key = value` changes the thrown object's field (or calls its setter) when its class has one. Any other reason behaves as in JavaScript: an `Error` gains an own property (or changes one of Node.js's, such as `code`, in place), which later reads, `JSON.stringify(e)`, `Object.keys(e)` and `Object.hasOwn` see, also after a rethrow; thrown data changes; a primitive throws JavaScript's `TypeError` (`Cannot create property 'key' on string 'text'`, `Cannot set properties of null (setting 'key')`). The value is evaluated first.
- `'key' in e` is true for the class's fields, its methods and getters (inherited ones included) and `Object.prototype`'s members, and for an `Error` the members of `Error.prototype` and the own properties its constructor defines.
- `e.constructor.name` is the name of the thrown object's class, and for any other reason the name of its built-in constructor (`TypeError`, `SystemError` for a Node.js system error, `DOMException`, `Object`, `Array`, `String`, ...). `e.constructor === C` (or `!==`) compares it with a class or a built-in constructor, and is true only for an object of `C` itself, not of a subclass.

#### Caught objects kept as `unknown`

A thrown object of a class kept as an `unknown` value stays the same object: `instanceof C` narrows it to its class, with its fields and methods, and rethrowing it throws the same object. Without narrowing, its own properties can be listed and read (`JSON.stringify`, `Object.keys`, `Object.values`, `Object.entries`, `Object.hasOwn`, and `(value as any).status`) where its class's fields hold strings, numbers, booleans, and unions of them (optional or not). The program stops, naming the property, rather than give a wrong answer for:

- reading, testing (`in`) or calling a method or accessor of its class through the dynamic value, or reading a name it does not hold when the class has methods or accessors;
- listing or reading the properties of an object whose class has a field holding an object or an array, a `toJSON` method, or an index signature (an `Error`'s `name`, `message` and `cause` can still be read);
- `String(value)` or a template of an object of a class not extending `Error`;
- printing it with `console.log` while it is nested in a dynamically typed value.

### Objects, keys and JSON

An object of a class extending `Error` enumerates the properties JavaScript gives it, in a program that throws class instances or not: its fields (a redeclared `name = 'AppError'` among them), and `name` or `message` when a constructor statement assigns one it does not have yet (`this.name = 'AppError'` after `super(message)`). `stack`, the `message` that `super(message)` defines and the `cause` of `super(message, { cause })` are own properties `Object.hasOwn` sees but not enumerable ones, as in Node.js. The Error constructor defines `message` only when it is given one that is not `undefined`; each object records whether it was, so `Object.hasOwn(e, 'message')` is right for a class without a constructor of its own (`new AppError()` and `new AppError('x')`) and for one passing `super` an optional message. An `Error`'s other own properties, such as the `code` and `errno` of Node.js's errors (see [Host APIs](host-apis.md#nodejs-file-system-nodefs-and-nodefspromises)), are enumerated as Node.js does. A built-in error records the same: `Object.hasOwn(new Error(''), 'message')` is `true` and `Object.hasOwn(new Error(), 'message')` is `false`.

`Object.keys`, `Object.values`, `Object.entries`, `Object.hasOwn`, `key in value` and `JSON.stringify` work on any instance of a class of the program and on any `Error`, held as its own class or a base class: the object's own class decides. `Object.values` and `Object.entries` fail at conversion where a field holds an object or an array (their result would be a copy), and `JSON.stringify` where a class's objects can hold themselves.

```ts
try {
  return fetchPage(path);
} catch (e: any) {
  return `failed: ${e.status ?? e.message}`;
}
```

When nothing catches one of these values, the program prints it as Node.js's `util.inspect` shows it, the lines Node.js prints between the throw site and its version: `HttpFailure { status: 404, detail: 'missing' }` (on several lines when it is longer than 80 characters), and `[Function: handler]` for a function the `throw` names. Fields can hold strings, numbers, booleans and unions of them (optional or not, `null` included), arrays of these and of arrays, and objects of other classes not extending `Error` whose fields do the same: they print nested as Node.js prints them, with its line breaking, arrays of more than six elements in aligned columns, at most 100 elements, and `[ClassName]` below depth 5. A `[Symbol.toStringTag]` getter returning a string literal shows as `Failure [Tag] { ... }`. Thrown data prints the same way (`{ a: [ 1, 2 ], o: { k: 'v' } }`), and a thrown primitive prints its text and Node.js's hint `` (Use `node --trace-uncaught ...` to show where the exception was thrown) ``. An object with a field of another type (a record, a `Map`, an object of a class extending `Error`), with any other tag, or whose class's fields can hold an object of its own hierarchy (a possible cycle), prints `[object Object]`; holes in thrown data print as `<n empty items>`, and data with a cycle, a symbol key or a named array property prints as `String(value)` does; a function the `throw` does not name prints `[Function]`. The program lays these out with the same `util.inspect` port as `console.log` (see [console](host-apis.md#console)), so strings with wide or combining characters line up in columns as they do in Node.js. For an unhandled rejection, the program prints the first line of Node.js's `UnhandledPromiseRejection` error, which names the reason (`... The promise rejected with the reason "#<HttpFailure>".`; see [unhandled rejections](async.md#unhandled-rejections-and-uncaught-errors)).

Some uses of a caught value that is not narrowed fail at conversion once the program throws or rejects with one of these values, because they could not match Node.js. A catch clause can come before the throw it catches, so this applies to every catch clause in the program. Narrow the value with `instanceof C` (or `typeof`) first.

- Reading a property that a thrown class defines as a method without calling it (the value would be a function), an inherited `Object.prototype` member other than through `e.constructor.name` and `e.constructor === C` (`e.constructor`, `e.toString`), a property with a computed key (`e[key]`, or `key in e` with a key that is not a string literal), or a field whose type is not a string, number or boolean (optional or not) or a union of them (a record, another class's object; an array other than where a copy cannot be told from it: a copy would lose its identity). An array field (or method result) can be read for its `length`, an element read only as it is used, `join`, `includes`, `indexOf`, `lastIndexOf`, `toString`, `slice` and `at`, `String`, a template, `+`, `JSON.stringify` and `Array.isArray`; `JSON.stringify(e)` and the `Object` functions also take array fields.
- Storing or passing such a read as its asserted type (`const message: string = (e as Error).message`): the value can be `undefined`. Keep it `unknown`, or convert it where it is read (`String((e as Error).message)`). It can be stored as a string (or number or boolean) when every thrown class has a field or getter of that name and type, no primitive or function can reach the catch clause (no `throw` or `reject` of a value whose type allows one), and the key is `name` or `message`.
- Changing a property of the value when a thrown class (one extending `Error` included) has no field of that name (its object would gain a property its compiled struct cannot hold), has only a getter or a method of that name, or a field that is not a string, number or boolean; changing `name`, `message`, `stack`, `cause` or `errors`, or a property with a computed key; assigning a value that is not a primitive (it would be copied); compound assignments (`e.count += 1`). Also a method call with an array or collection argument that has effects, a generic method or one with a rest parameter, a method call of an `Object.prototype` member (`e.toString()`), and loose equality with a value other than `null` or `undefined` when a thrown class converts itself.
- Enumerating an object of a class extending `Error` that assigns `name` or `message` elsewhere than in a statement of its constructor (in a method, or under a condition), or that assigns `message` (or declares a `message` field) after passing `super` a message that may be `undefined`: where the property goes in the order, and whether it is enumerable, depends on when the assignment runs.
- If the program throws functions, converting the value to a string fails (`String(e)`, a template or `+`), because JavaScript would give the function's source text, and so does reading its `name`, `length` or `constructor`. Comparing two caught values also fails, because each use of a module function as a value makes a new function value. So does comparing a caught value with a function.

In a program that uses [interop packages](../modules/interop.md), a thrown class instance or function that reaches the package (thrown by a callback it calls, or rejecting a promise it awaits) crosses as an opaque object. The package can hold it, compare it, and throw or reject with it, and the program then catches the original value. Looking inside it in JavaScript (reading a property, converting it to a string, listing its keys) is a `TypeError` naming the boundary.

## Printing errors

`console.log`, `console.error`, `console.warn` and the other console methods, `util.inspect` and `util.format` show an Error as Node.js does, whether it is built-in, an object of a class extending `Error`, a caught value or a rejection reason, and nested in objects, arrays, Maps and `cause` or `AggregateError` chains:

- the header Node.js prints (`TypeError: message`, `AppError: x` for a subclass that sets no `name`, `Error [ValidationError]: x`, `DOMException [AbortError]: x`);
- **one line `    at <compiled>` where Node.js lists the frames of the stack**, indented as Node.js indents them. Paths, line numbers and frames differ between machines and Node.js versions, so this is a [documented difference](../limitations.md#where-compiled-code-differs-from-node). An error Node.js prints without frames (`Promise.any`'s `AggregateError`, `fetch failed`) has none here either;
- the properties after it: `code` and other properties of Node.js's errors, assigned `name` and `message`, `[cause]`, `[errors]`, and the fields of an object of a class extending `Error`. A primitive reason (`throw 'x'`) and a thrown object of another class print as they do anywhere else.

`error.stack` is the same text: the header as it is when the stack is first read (as in V8, which builds it then), and the `at <compiled>` line. It can be assigned, and `this.stack` set in a constructor. `Error.captureStackTrace` does nothing. Reading `stack` gives the header Node.js gives; code that parses frames gets the one line.

A constant format string holding `%j` or `%o` before an Error fails at conversion; a format string only known when the program runs stops the program there if it holds one (as does `%j` of a `bigint`, which Node.js throws a `TypeError` for). Printing an error thrown by an interop package stops the program. `console.table` shows an error in a cell with the same frames line, so its column can be narrower than Node.js's.

## Built-in RangeErrors

In a program without a `try` statement or async code, nothing can catch a `RangeError` from a built-in operation (such as `repeat` with a negative count). It ends the program as Node reports an uncaught error: its `name: message` line (`RangeError: Invalid count value: -1`) goes to standard error, ending with CRLF on Windows, and the process exits with code 1. Output written before it stays, and exported functions keep their infallible signatures. A test build (`cfg(test)`) or a `wasm32` instance panics with that line instead. A Rust program that calls the generated functions cannot catch these errors with `catch_unwind`: the process exits, as Node's does. Add a `try` statement to the TypeScript to make them errors that a caller can handle. A program with a `try` statement or async code (an async function, a promise executor or a callback run from a job) makes built-in RangeErrors errors, so a `catch`, a rejection handler (`.catch`, `.then(_, onRejected)`, `Promise.allSettled`) or the event loop's report of an uncaught error observes them as in Node:

- `repeat` with a negative or infinite count or a result longer than JavaScript strings can be;
- `padStart`/`padEnd` beyond that length (a literal count or length proved to be in range stays infallible);
- `DataView` range errors and fatal `TextDecoder` errors, with JavaScript's names and messages;
- `bigint` RangeErrors and SyntaxErrors (division by zero, `BigInt` of a non-integer or of text that is not an integer, a bad `toString` radix, ...; see [Numbers](numbers.md#bigint)).

The errors of regular expressions and `normalize` are errors in every module, like a `throw`: the function returns them and a `try` here or in a caller can catch them.

- the `SyntaxError` of `new RegExp` with an invalid pattern or flags and the `TypeError` of `matchAll` and `replaceAll` with a regex that is not global (see [Regular expressions](strings.md#regexp-objects)), with V8's messages;
- the `RangeError` of `normalize` (`Invalid string length`) for a result longer than JavaScript strings can be (a literal short enough stays infallible);
- an error a replacement function throws.

Invalid code points in `String.fromCodePoint` and invalid lengths in `new Array(n).fill(value)` and `Array.from({ length }, mapper)` raise catchable `RangeError` values. The same holds for invalid number formatting arguments, invalid typed array and `ArrayBuffer` lengths, out-of-bounds typed array `set` calls and `DataView` windows outside a known buffer.

## Panics versus errors

A failed non-null assertion whose value is read at once by a property read (`x!.name`, `x!.f()`, `x!['key']`, `x![0]`) throws JavaScript's `TypeError` (`Cannot read properties of undefined (reading 'name')`) wherever a `catch` could see it: inside a `try` block with a `catch` clause, in a promise with a rejection handler, and in any function either of them may run (a call of a function held in a parameter, field or collection may run any function the program uses as a value). So does one an array literal spreads (`[...list.items!]`: `list.items is not iterable`). Elsewhere a failed assertion is a panic, where JavaScript would have continued with `undefined`, or thrown a `TypeError` that ends the program. Inside a `try` block with a `catch` clause, three other kinds of assertion compile. An element the program text proves is in the array (`xs[i]!` in `for (let i = 0; i < xs.length; i++)`, `xs[xs.length - 1]!` after `if (xs.length > 0)`) and a `Map` entry an `m.has(k)` test found (`if (m.has(k))`, or after `if (!m.has(k)) return`, with nothing in between that could delete it). Those two are there, so the assertion is a plain read. A missing number used as a number (`xs[9]! + 1`, `m.get(k)! * 2`, a comparison) is `NaN`, and a missing value converted to text (a template, `String`, `+` with a string) is `"undefined"`, as in JavaScript. Other non-null assertions there fail at conversion, so a `catch` can never observe the difference. The built-in RangeErrors listed above end a program without a `try` statement as uncaught errors. Other panics (for example an array write that would leave a hole) end the program, like an uncaught error.

## Not supported

Objects with callable fields are outside the supported data shapes. A statically typed record copied across a function boundary can lose its identity. The uses of a caught value listed under [Class instances and functions](#class-instances-and-functions) fail at conversion. For the data shapes that preserve identity when thrown across the JavaScript boundary, see [interop](../modules/interop.md). Other uses of the catch binding (such as passing it where a type other than `unknown` or `Error` is expected before narrowing it), destructuring it other than as above, Error options other than an object literal `{ cause }`, the forms listed under [Classes extending the built-in errors](#classes-extending-the-built-in-errors), and the non-null assertions inside a `try` block with a `catch` not listed under [Panics versus errors](#panics-versus-errors) fail at conversion. Writing an Error's `stack`, `cause` or `errors` outside its class's constructor fails at conversion: the compiled Error holds these as its own values. Make a new Error instead.
