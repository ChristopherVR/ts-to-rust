---
title: Async functions and promises
---

# Async functions and promises

Async functions, async methods and async arrows passed as callbacks compile to Rust, with the exact job ordering of Node.js. The runtime (`native/src/async_runtime.rs`, embedded in the generated module as `__tsr_async` when a program uses promises) is std-only.

A function of the program can be passed by name to `then`, `catch` and `finally` (`p.then(show)`), and so can a parameter or `const` holding one (`p.then(task)`): it is called as `(v) => show(v)` would call it. A module arrow can take its signature from its annotation (`const run: Handler = async (request) => { .. }`), where it has no rest or optional parameters and one call signature. An async or plain function expression called where it is written (`(async () => { ... })()`) compiles as a const declared before its statement and called by name, which behaves the same.

A promise stands where a promise of a wider type is expected (`() => Promise.resolve('x')` as a `() => Promise<unknown>`, a `Promise<Dog>` as a `Promise<Animal>`) when its value converts without losing identity: numbers, strings, booleans, bigints, symbols and class instances, or any value where the wider type only adds `undefined` or `null`. It is the same promise seen as the wider type, so it settles in the same job. A promise of a record or array stands there too (`const tasks: Promise<unknown>[] = [fetchUser(), fetchList()]`) when nothing else can reach its value: the expression is a call of an async function or method (every method of that name) whose returns are literals, such calls, or a local it only fills, or a `const` of one used only there. The value converts once, so every reaction of the wider promise receives the same object. A promise held elsewhere, or a function returning an object it keeps, fails at conversion as a promise of another, wider type: give the promise the wider type (an async function, or `Promise.resolve<T>(...)` with the wider `T`). `Promise.all` of `Promise<unknown>` values gathers an array of dynamic values.

## Event loop

A thread-local loop with a microtask queue (promise jobs, `queueMicrotask`), a timer queue (`setTimeout`, `setInterval`) and a queue of [host tasks](#host-tasks) (completions of host operations such as `crypto.subtle.digest`). It runs every microtask before the next timer or host task, as Node.js does; `process.nextTick` callbacks run before the microtasks.

## Promises

`Promise<T>` is an `Arc<Mutex<..>>` handle (`Send + Sync`, `T: Clone + Send`) with JavaScript's states (pending, fulfilled, rejected), reaction lists and spec'd resolution:

- `await` of a native promise takes one job;
- `await` of a dynamic value (`unknown` or `any`, as `await task()` of a `task: () => unknown` given functions that are not async) gives the value after one job: a dynamic value holds no promise. In a program that gives some object or class a member named `then` (or one with a computed name other than a `Symbol` one), it fails at conversion, as awaiting a thenable.
- resolving a promise with another promise takes two more (NewPromiseResolveThenableJob, then the `then`);
- `Promise.resolve(p)` returns `p`.
- A `then` or `catch` callback can assign its parameter (`.then(data => { data = data + 'b'; return data; })`): the promise keeps its value.
- A caught error can be passed to a function taking `unknown`, which can keep it, compare it and reject a promise with it.
- Resolving a promise with a `Uint8Array` retains the array. Writes through the original binding or a previous `await` are visible on the next `await`.

A value of type `Item | Promise<Item>` can hold a compiled class instance or a promise. Storing or reading the value leaves the promise pending if it was pending. Use `instanceof Item` to select the direct object. `Promise.resolve(value)` preserves an existing promise's identity, and `await value` suspends even for a direct object. Narrow away null and undefined before settling a union. The other alternatives can also be numbers, strings, booleans, `Uint8Array`s and other typed arrays, a `Buffer`, one array type or instances of one class hierarchy (`string | Uint8Array | Promise<Uint8Array>`), with one promise type among them. `typeof`, `instanceof` and `===` tell the values apart, `Promise.resolve` of a promise that fulfills with one of several kinds is that promise, and `Promise.all` of such values is refused: await them, or pass each through `Promise.resolve`.

### Custom thenables

`await`, async returns, resolving functions, promise chains and combinators recognize a compiled class with a `then` method or an object literal with a `then` method or function. A literal can appear inline, in a local or module-level `const`, or as an instance field initializer. A module-level literal is created once as the module loads, and its methods share one receiver. In a field initializer, a `then` arrow reads the instance being built through `this`, also in a generic class or in a derived class without its own constructor. That instance cannot call it directly while it is still being constructed. A `then` function or method that names the `const` it initializes refers to the receiver. In a function block or the concise body of an arrow function (`n => ({ n, then(ok) { ok(this.n); } })`) it can also have plain data fields, shorthand properties and helper methods. An arrow body evaluates the literal once per call, and each call gets its own receiver. You can spread records with required or optional data fields and use computed keys whose types are single string literals naming valid identifiers, including `then`. A spread copies the fields before the next initializer runs. If evaluating a key throws, the remaining initializers are skipped. Initializers run once in source order when the literal is evaluated. A method or anonymous function sees the same receiver on every call, including writes made after `Promise.resolve` returns and before its queued job runs.

```ts
class Counter {
  n = 0;
  then(resolve: (value: number) => void): void {
    resolve(++this.n);
  }
}

export async function twice(): Promise<number> {
  const counter = new Counter();
  const first = await counter;
  return first + await counter; // 1 + 2
}
```

A structural interface such as `interface Task<T> { then(ok: (value: T) => void): void }` can describe a class instance or a local object literal. A class method sees the original instance, even after the value passes through a parameter or an alias. A callback can resolve with another thenable. Its getter runs only if the resolution is accepted.

An inline object literal spread can supply `then` or helper methods. You can also spread a `const` initialized with an object literal at module level, in the same block or in an enclosing block of the function, such as from a loop body or a nested callback. A spread can also call a function whose only statement or concise body returns an object literal, such as `{ ...make(2), n: 4 }`. The call runs once and its fields are copied in property order. A `const` holding what such a call made (`const s = make(2); ... { ...s, n: 4 }`) is a source too: the spread reads its fields when it runs, so writes to `s` before it show. The copied methods cannot use that function's parameters or locals, and its literal cannot have accessors. Each name a copied method uses must refer to the same binding at the spread. A nearer declaration that shadows it fails at conversion. For a named source, let TypeScript infer its type. The spread reads the current fields once. Copied methods keep their captured locals and use the destination as their receiver. A later method can replace a copied method. A `then` arrow in a literal with other properties uses the enclosing method's `this` when it runs, while the literal's helper methods use the literal. A spread can also supply a non-callable `then` field before a later method replaces it.

```ts
const source = {
  n: 1,
  then(ok: (value: number) => void) { ok(++this.n); }
};
const item = { ...source, n: 10 };
const value = await item; // 11, source.n is still 1
```

Spreading a source with getters first finishes initializing the source. The spread then reads each field and getter in property order, using the source as the receiver. A getter runs once per spread, even if another property later replaces its value. A throw stops the spread and skips later initializers. The destination gets ordinary writable fields. A paired setter stays on the source.

An accessor or method can use a computed key whose type is one string literal naming a supported identifier. Its key expression runs once when the source is created. If it throws, later initializers and the spread's getter reads are skipped. A getter and setter for the same key occupy one position in the spread, set by the first declaration. A setter without a getter contributes `undefined` and the spread never calls the setter.

```ts
const source = {
  n: 1,
  get then() {
    const saved = this.n;
    return (ok: (value: number) => void) => ok(saved);
  }
};
const copy = { ...source }; // reads the getter now
source.n = 2;
const values = await Promise.all([copy, copy, source]); // [1, 1, 2]
```

A class thenable's rejection callback can receive an instance of a compiled class extending `Error`. A catch binding narrowed with `instanceof` sees the same instance, including changes to its fields.

A class or local literal may expose a getter returning a callable `then`. A class may also hold the function in a field. Resolution reads the property synchronously and queues a call to the function it retrieved. Replacing the field later affects the next resolution. A getter that throws rejects the promise immediately. A second call to an already used resolving function skips lookup, and a return through `finally` waits for that block to finish before lookup.

A class getter can switch between a function and a non-callable value such as a primitive, a class instance, a record or an array. Each resolution checks the getter once. A non-callable result fulfills immediately with the original receiver. Constructors and field initializers still run, and an exception rejects the promise. Even if the returned object has its own `then` getter, resolution leaves it untouched. A callable runs in a later job, even if the getter would now return something else.

You can test `typeof source.then === "function"` directly. This reads the getter once and propagates any exception to the caller. A later `Promise.resolve(source)` reads it again.

You can save a mixed getter result in a local or class field. Alongside the handler, the type can include numbers, strings, booleans, bigints, symbols, `null`, `undefined` and multiple object alternatives. For example, `Handler | State | number[] | Box` can hold a plain record, a shareable array or a class instance alongside the function. Other supported alternatives include `Date`, `RegExp`, Node.js `Buffer`, and shareable dictionaries, maps, sets and numeric typed arrays. Use `typeof` to identify the function or primitives, `Array.isArray` for arrays and `instanceof` for classes and built-in objects. Bigints retain their exact value. Two fresh symbols with the same description compare unequal, while a saved `Symbol.for("key")` still matches another lookup of that key. An alias of a saved closure keeps its identity and captures. A fresh closure from another read compares unequal. A saved object keeps its identity across jobs. For example, calling `setTime` on a saved date or pushing onto a saved array changes the original object. A queued callback sees those changes. If the getter creates a new array or record each time, two reads compare unequal.

```ts
// source.then has type Handler | number
const saved = source.then;
await Promise.resolve();
if (typeof saved === "function") saved(n => log.put(String(n)));
else log.put(String(saved + 1));
```

A mixed getter can also hold a `DataView` created with `new DataView(new ArrayBuffer(size))`. In a `Handler | number[] | DataView` result, use `saved instanceof DataView` to narrow the view. A write through `saved` changes the same bytes that the original view reads, including after an `await`. A borrowed window or a view over a separately held buffer cannot be stored this way.

A getter can return a promise as an ordinary object. In a `Handler | number[] | Promise<number>` result, a saved promise keeps its identity and its own reaction queue. Use `saved instanceof Promise` to call `saved.then(...)` or compare it with the original promise. If the getter returns the promise during `Promise.resolve(source)`, the lookup found a non-callable value and resolution fulfills with `source` immediately. Awaiting the saved promise separately observes its own fulfillment or rejection. Awaiting the mixed result also works when the compiler can represent all its possible outcomes.

When you use the fulfillment value, give the promise a union type that includes both the receiver and the value the function supplies. The compiler can take this type from `Promise.resolve<Source | number>(source)`, an annotated local or a function’s return type.

```ts
type Handler = (ok: (n: number) => void) => void;
class Source {
  active = false;
  get then(): Handler | false {
    if (!this.active) return false;
    return ok => ok(8);
  }
}
const source = new Source();
const plain: Promise<Source | number> = Promise.resolve(source);
source.active = true;
const called = Promise.resolve<Source | number>(source);
// plain fulfills with source. called fulfills with 8.
```

A class getter can return inline or stored handlers with different signatures. For example, one branch can resolve a number and another can resolve a string or reject with a numeric code. The getter runs once per lookup. The queued job calls the selected handler, which sees any changes to captured objects made before the job starts.

Fulfillment and rejection callbacks can combine numbers, strings, booleans, bigints and symbols. For example, a saved handler can accept a callback with a `bigint | symbol | string` parameter. It receives the exact integer or the original symbol, even when the handler calls it from a later microtask. A rejected symbol can be compared with the original using `===`.

If a branch returns a handler stored in a field, repeated reads preserve its identity. Replacing the field after `Promise.resolve(item)` affects later lookups. The pending job still calls the original function. A handler can save a callback for later, and forwarding a value to that callback adds no extra promise job.

```ts
type Numeric = (ok: (n: number) => void) => void;
type Textual = (ok: (s: string) => void, bad: (code: number) => void) => void;
class Source {
  mode = 0;
  get then(): Numeric | Textual | null {
    if (this.mode === 0) return null;
    if (this.mode === 1) return (ok: (n: number) => void) => ok(this.mode);
    return (ok: (s: string) => void, bad: (code: number) => void) => {
      if (this.mode < 0) bad(404);
      else ok("ready");
    };
  }
}
```

Use `Promise.resolve<Source | number | string>(source)` to include the receiver and both fulfillment types. To invoke a saved handler after narrowing, supply callbacks that accept all alternatives, such as `(value: number | string) => log.put(String(value))` and `(code: number) => log.put(String(code))`.

If the function supplies a number, string, boolean, bigint or symbol, `Promise.resolve(source)` can infer both outcomes when the promise is discarded or followed directly by a zero-argument handler such as `.then(() => log.put("done"))`.

Each resolution queues a fresh call. Class methods see the receiver's current fields and dispatch to overrides. A method may suspend or schedule its callback. The first resolve or reject wins, even when resolving to another thenable. A synchronous throw before settlement rejects the promise. The method's own return value is ignored. A record with a non-callable `then` field passes through as data.

#### Promise-forwarding classes

A query builder can implement `PromiseLike<T>` with a generic `then` that ends by forwarding both callbacks to a promise:

```ts
class Query implements PromiseLike<Row[]> {
  where(test: string): this { this.tests.push(test); return this; }
  then<R1 = Row[], R2 = never>(
    onfulfilled?: ((rows: Row[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}
const rows = await db.from('users').where('active');
const count = await db.from('users').then(rows => rows.length);
```

The body can run other statements first. Elsewhere in the body the parameters can only be tested: as a condition, with `!`, with `typeof`, or compared with `null` or `undefined`. `await` and promise resolution pass two functions, and a direct call passes what it is given. The `then` does not have to be generic (`then(onfulfilled?: ((value: Row[]) => any) | null, ...): Promise<any>`). `await`, `Promise.resolve`, async returns and combinators then call `then` in a promise job, as Node.js does. The body runs in that job, and the value settles one reaction after the forwarded promise. A rejection passes on the original reason. Each direct call `query.then(a, b)` runs the body and returns the forwarded promise. Its arguments must be functions, names or `null`, because the body runs before they are read. The class must be declared at module level. It can be generic, and subclasses inherit its `then`. A subclass can override it with another forwarding `then`, ending with `super.then(onfulfilled, onrejected)` or a promise's `then`. `await`, combinators and direct calls run the override.

A value typed only as `PromiseLike<T>` (or as `Promise<T> | Query`) holds a promise or an instance of the program's classes that `PromiseLike<T>` accepts. The classes do not need a common base class. The value is checked at run time:

- `await`, `Promise.resolve`, the combinators (`all`, `allSettled`, `race`, `any`, over an array literal or an array of `PromiseLike<T>`), an async function's `return` and a promise's resolving function treat a promise as a promise. `Promise.resolve` of one returns it unchanged. For an instance, they call its `then` (an override if there is one) in a NewPromiseResolveThenableJob, one job later, as Node.js does. A combinator reads each element as it reaches it, so the jobs come in Node's order.
- `like.then(a, b)` calls the promise's `then`, or runs the instance's body now and forwards to its promise. The receiver must be a name. All classes the value may hold must use promise-forwarding `then` methods and be declared at the top level of the module that makes the call. The result is a `Promise`, so store it with an inferred type or await it.

A `PromiseLike<T>` that no class of the program implements (a method declared to return one, `get(): PromiseLike<number>`) is a promise when no class of the program has a `then` member: awaited, combined, returned and called with `then` as one. Otherwise (a cast could give it an instance) it fails at conversion, and so does a direct `then` call on a receiver that is not a name, where a class implements it.

Combinators evaluate the complete array before reading the getters in input order and scheduling calls. They accept literal inputs and homogeneous arrays of class instances or interface values. A package's thenables cross the [interop boundary](../modules/interop.md) as promises.

## Async functions

Async functions are functions returning a promise whose body is a Rust `async` block. It is polled at once, so it runs synchronously up to its first `await`, as JavaScript does; each `await` resumes it from a reaction job of the awaited promise.

- A `throw` (or a failing call) rejects its promise.
- `try`/`catch`/`finally` work across `await`.
- `await p` of a `Promise<T> | undefined` (an optional field, `static failed?: Promise<void>`) awaits the promise when it is set, so its rejection throws at the `await`, and gives `undefined` otherwise; both take one job, as in Node.js. `p?.then(f)`, `find(name)?.read().catch(f)` and returning such a chain from an async function or a handler work too. A `Promise<T> | T` of a plain `T` is awaited the same way: a value takes one job.
- A body that returns promises adopts them (`return other()`), with the spec's ticks.

## Running a program

An exported function returning a promise is emitted privately; its public name is a synchronous wrapper, `pub fn f(..) -> Result<T, Error>`, that calls it and runs the event loop until no job or timer is left (as Node.js does before it exits), then returns how the promise settled. Exported async methods are wrapped the same way.

A synchronous export that can start asynchronous work (a promise job, a timer, `process.nextTick`, a host operation, in its own code or in code it calls) is wrapped too, with the signature it would have without the work:

```ts
export function main(): void {
  void refresh();
  setTimeout(() => console.log("timer"), 10);
  console.log("body");
}
```

`generated::main()` runs the body, then the next ticks, jobs, timers and host operations until nothing is left, and returns. That is what a Node.js process does that imports the module and calls the function. The same holds for exported methods, getters, constructors and namespace functions, and for the closures and generators an export returns to the host. Programs that start no asynchronous work are emitted without any of this. The emitter finds the exports conservatively (`native/src/emitter/event_loop.rs`): in a program that starts work, an export that calls function values it cannot see through is wrapped although it may start nothing.

- **Calls inside the program** run the function alone; what it starts belongs to the run in progress.
- **The result** is the one the body returned. When the body throws, the work it started still runs, then the caller gets the error.
- **Later errors** (an unhandled rejection, an error thrown in a timer) end the process with status 1, as for an async export.
- **Several exports called in turn** each run until nothing is left. A timer or immediate that was `unref`ed and has not run stays for the next run, as in a Node.js process that goes on.
- **A callback of the host** may call exports: a synchronous one runs its body only, and an async one runs the loop until its promise settles. An async export called so whose promise only the interrupted code could settle panics, and so does any async export in a program with interop packages.
- **An async export whose promise nothing settles** ends the process as Node.js does for a top-level `await`: with its warning and status 13, or with `process.exitCode` when the program set one.

Runs are per thread, so a host can run independent programs on separate threads.

## Timers

Timers wait real (wall-clock) time and run in the order Node.js runs them. The loop keeps them as Node.js does (`lib/internal/timers.js`):

- **Delays.** A delay that is not a number from 1 to 2^31 - 1 ms becomes 1, with Node.js's warning on stderr: `TimeoutOverflowWarning` for a delay above 2^31 - 1 (each time), `TimeoutNegativeWarning` for a negative delay and `TimeoutNaNWarning` for NaN (once per process each). The warning is written on the next tick, as `process.emitWarning` writes it, with the program's process id (`(node:1234) TimeoutOverflowWarning: 4294967296 does not fit into a 32-bit signed integer.` and `Timeout duration was set to 1.`); the first warning of the process (a [`util.deprecate`](host-apis.md#node-js-util-nodeutil) warning included) is followed by Node.js's hint about `--trace-warnings`. `NODE_NO_WARNINGS=1` and `--no-warnings` or `--disable-warning` in `NODE_OPTIONS` silence them, as in Node.js.
- **Lists.** Timers are grouped in lists by their delay in whole milliseconds (a fractional delay is truncated, so `1.9` shares the list of `1`, and runs in the order it was set). A timer is due at the loop time it was set at plus that delay, the loop time being whole milliseconds since the loop started (libuv's `uv_now`).
- **Order.** When the loop's timers phase finds lists due, it runs them in (expiry, list creation) order; each list runs every one of its timers that is due before the next list, with the microtasks between timers. So after a long synchronous stretch, `setTimeout(x, 10)`, then 3 ms later `setTimeout(w, 9)` and `setTimeout(z, 10)`, run `x z w`, as in Node.js. A list with timers not yet due waits again.
- **Intervals.** `setInterval` runs again its delay after the loop time at which its callback started, unless the callback cleared it.

Then come the [host tasks](#host-tasks) that have finished and the immediates queued for this turn. The loop waits for the next timer or host operation while referenced work remains. A timer or immediate starts referenced. Calling `unref()` lets the program finish while the callback is still pending. It can still run while another referenced timer, immediate or host operation keeps the loop alive. Calling `ref()` restores the reference. The timer behind `AbortSignal.timeout` starts unreferenced.

`performance.now()` and `Date.now()` read the real clocks, so they agree with the timers as in Node.js: a timer of 100 ms set when `performance.now()` is `p` runs when it is about `p + 100` (from `p + 99`, since loop times are whole milliseconds, as in Node.js).

**Virtual clock.** Converting with `--virtual-clock` (see [Configuration](../configuration.md)) runs timers on a virtual clock instead, for deterministic tests: when nothing but timers is left, the clock jumps to the next one rather than waiting, so a program never sleeps. The order is the one above with no time passing between timers, which is Node.js's order on an idle machine. `performance.now()` and `Date.now()` add the time the clock skipped. A host can also switch the clock for the runs on one thread with `__tsr_async::use_virtual_clock(true)`.

### Callback arguments

`setTimeout`, `setInterval`, `setImmediate` and `process.nextTick` evaluate extra arguments once, in order, when scheduling the callback. Intervals reuse the same values on each run. Pass the callback and any delay explicitly. The callback may be an inline arrow or anonymous function. A promise executor may pass `resolve` with one matching value or native promise, or `reject` with one string, number or boolean.

```ts
const pair: [string, number] = ["item", 3];
process.nextTick((label, n) => log.put(label + n), ...pair);
const values: number[] = [2, 3];
setImmediate((...xs: number[]) => log.put(xs.join(",")), 1, ...values);
const result = await new Promise<number>(resolve => setTimeout(resolve, 10, 42));
```

A spread into fixed parameters needs a fixed-length tuple of supported values. For a variable-length array, use a rest parameter of numbers, strings, booleans or bigints. Supply any parameters before that rest parameter individually. The usual [async argument restrictions](#captures) apply.

## Host tasks

Host operations ([Host APIs](host-apis.md), such as `crypto.subtle.digest`) complete as host tasks, macrotasks of this loop: when no microtask is left, timers already due run first, then the host tasks whose operations have finished, in the order the operations started (one that runs on another thread is waited for, until the next timer is due). On the virtual clock, a host operation takes no time: the clock moves to the next timer only once every host operation has finished.

## Unhandled rejections and uncaught errors

These end the process as Node.js's default (`--unhandled-rejections=throw`) does, with exit code 1:

- a promise rejected without a handler when the microtask queue has drained (after the synchronous code, after each timer and host task), before any further timer runs;
- a `setTimeout`, `setInterval` or `queueMicrotask` callback that throws, at once (later microtasks and timers do not run).

Node.js prints the throw site (file, line and a caret), a blank line, the error's `stack`, a blank line and its version (`Node.js v24.14.1`). Compiled code has no stack and no source positions, so it prints only the stack's first line, the error's `name: message` (`Error: negative -1`), to stderr. Pending timer warnings are written first, and stdout is flushed. In a test build of the generated code (`cfg(test)`, as under `cargo test`) it panics with that line instead, so a test harness reports it rather than exiting.

For an unhandled rejection whose reason is not an `Error`, Node.js's stack is that of its `UnhandledPromiseRejection` error, whose first line names the reason, and compiled code prints that line: `UnhandledPromiseRejection: This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "<reason>".`, where the reason is a primitive's text (a bigint without its `n`), `#<Object>` for a data object, `[object Array]` for an array and `#<Name>` for an object of the class `Name` that an uncaught error would print with `util.inspect` (another object of a class prints `[object Object]`, and a function its label).

A panic in async code (a failed non-null assertion and the like) also ends the program rather than rejecting.

## Built-ins

- `new Promise((resolve, reject) => ..)`: the executor runs at once. A synchronous executor rejects on a throw. An async executor starts synchronously and settles the constructed promise only through its resolving functions. Its own return promise is ignored, so a throw can cause an unhandled rejection even after the constructed promise has settled. `resolve` and `reject` are called, or either function is passed directly to a timer, `process.nextTick` or `queueMicrotask`. Resolving without a value needs a `Promise<void>` (for example, `new Promise<void>(resolve => setTimeout(resolve, ms))`). Rejecting without a reason gives `undefined`. `await new Promise(resolve => setTimeout(resolve, ms));` as a statement, which the checker types `Promise<unknown>`, is a `Promise<void>` when the executor never passes `resolve` a value.
- `Promise.resolve`/`Promise.reject`, `.then`/`.catch`/`.finally`. A handler in `p.catch(handler)` or `p.then(undefined, handler)` can recover with a value of another type: `load().catch((e: Error) => e.message.length)` of a `Promise<string>` is a `Promise<string | number>`, and a fulfillment passes on as the wider value in the same job. A handler of another type may also be async or return a promise (`load().catch(async (e: Error) => e.message.length)`, `p.then(undefined, (e: Error) => count(e))`): the derived promise adopts the handler's own promise with the spec's two jobs, and its value passes on as the wider value when it settles. An async function returning a promise of a narrower value (`return count();` in a `catch` clause of an async function returning `Promise<string | number>`) adopts it the same way. A handler that returns nothing (`load().catch(() => {})`, a `Promise<string | void>`) gives `undefined`: `const r = await load().catch(() => {}); if (r) ...` reads it, and the promise can be stored, passed and returned. `void` in such a union means `undefined` in every type. A function typed `() => void` can return anything in JavaScript, so a call typed `void` counts as `undefined` only for a `console` call (`.catch(() => console.error('failed'))`) or where the compiler sees a function or method of the program that returns nothing (`.catch(() => this.log())`); other calls fail at conversion where the value is kept. A `finally` callback runs on either outcome. A plain return value is evaluated and discarded. A returned promise delays forwarding the original outcome, and a throw or rejection replaces it.
- A `.then` callback parameter annotated `any` (`load().then((v: any) => String(v.a))`) reads the value as a [dynamic one](dynamic-values.md): strings, numbers, booleans, and records and arrays of them. A record or array is copied, so it compiles only where the copy cannot be told from the object. When the promise is the direct result of code making a new object each time, the callback can change, store and compare the value, and an undeclared property reads as `undefined`. Such code is a module function, a class method or `Promise.resolve` returning a literal, a `new Promise` resolved with one, a `.then` or `.catch` whose callback does, a `map`, a copy of an array of primitives (`[...names]`, `slice`, `filter`), or a function returning a local `const` object that it alone uses (it may read primitives out of it and push into its arrays). Otherwise the callback can only read primitives out of declared properties, before it awaits or runs other code. It can read them through `const` locals (`const names = v.names`), `for...of`, and methods of an array that change nothing (`(v.names as any[]).map(n => ...)`, `includes`, `join`; as for every dynamic value, the array must be typed or tested as one), compare its objects with `null` and `undefined`, and test them. Anything else, such as serializing the object, fails at conversion and asks for a type annotation.
- `Promise.withResolvers<T>()` in a local `const`. Read `.promise`, call `.resolve` and `.reject`, or destructure the result with aliases, duplicate bindings, default initializers, or string-literal property names. Both functions share the same settlement state, including when passed to a timer or microtask. Resolving a promise with itself rejects with a `TypeError`.
- `Promise.try(callback, ...args)` accepts an inline arrow or anonymous function. Pass individual arguments, spread a fixed tuple into named parameters or spread an array into a rest parameter, following the [callback argument rules](#callback-arguments). For example, `Promise.try((...ns: number[]) => ns.join(","), 1, ...values)` gathers the numbers before invoking the callback. It calls the callback synchronously, rejects on a throw and adopts its return value. An error evaluating an argument, including a spread, still propagates to the caller.
- `Promise.allSettled` waits for every input and preserves input order. It accepts arrays of promises or values and array literals with mixed types. Destructure a mixed tuple to read each result. Check `result.status` before reading `result.value` or `result.reason`. A fulfilled `Promise<number | null | undefined>` keeps `null`, `undefined` and zero distinct. A rejection with any of those reasons has status `'rejected'`. Check `result.reason instanceof Error` before reading its `name` and `message`.
- `Promise.all` (over arrays, `map` results and tuples of different types, also of promises of nothing such as `Promise.all(items.map(async i => { ... }))`, which fulfill with `undefined`s whose array has a `length`), `Promise.race`, `Promise.any` (rejecting with `AggregateError: All promises were rejected`, an `Error` by `instanceof`; its `errors` lists the reasons in the order of the promises). Each subscribes to its inputs in order and settles in the same job as in Node, empty inputs included (`Promise.all([])` fulfills, `Promise.any([])` rejects, `Promise.race([])` stays pending); test/promise-combinators.test.mjs checks the interleaving with `then` chains and microtasks.
- `process.nextTick(callback, ...args)` as a statement queues an inline arrow or anonymous function. Arguments are evaluated once, from left to right, before the callback is queued. Extra arguments follow the [timer callback rules](#callback-arguments). A promise executor can also use `process.nextTick(resolve, value)` with a matching value or native promise. When a job ends (the program's start, a timer callback, a host task), queued ticks run first, then every microtask, and again while those queued more ticks (Node.js's `processTicksAndRejections`). The program's start follows the kind of module its entry is. A CommonJS entry (`.cts`, a file Node.js treats as CommonJS under `module: node16`/`nodenext`, or `module: commonjs`) runs as a task, so its ticks run before its promise jobs. An ES module entry (any other) is evaluated in a promise job, so Node.js runs every promise job it queued, and those they queue, before its ticks; an exported function the program runs is called as from the entry's top level. This is how Node.js runs the program's own file: `node entry.ts` strips the types and, since the file has `import` or `export` syntax and no `package.json` says otherwise, runs it as an ES module. So, at the start of an ES module program, a tick queued inside a promise job runs after all the promise jobs; a promise job queued inside a tick runs after all the ticks queued by then. The tests run Node.js's side the same way: `test/support/host.mjs` calls the exports from an ES module, and `test/next-tick.test.mjs` compares both kinds of entry. In a graph with [top-level await](../modules/resolution.md#top-level-await), `process.nextTick` calls in top-level code run as the modules load, at compile time, in the same order: after the promise jobs (the code after each `await` is one), and after each timer or immediate callback before that callback's promise jobs. A tick still queued when the modules finish loading fails at conversion: Node.js would run it among the program's calls.
- `queueMicrotask(callback)` as a statement; `setTimeout(callback, delay, ...args)`, `setInterval(callback, delay, ...args)` and `setImmediate(callback, ...args)`, which return the timer's id, and `clearTimeout`/`clearInterval`/`clearImmediate` (see [Timers](host-apis.md#timers-and-performance-now)).
- `await import(path)` accepts a constant path or a finite string literal union of ES module paths. The selected import settles after as many jobs as in Node 24. Local `const` namespace aliases preserve live bindings. Destructured exports are snapshots. A default on a selected export can itself use `await`. Import promises can be aliased and passed through `Promise.resolve` or `.finally`. Both forms can be combined with ordinary promises and values in `Promise.all`, including spreads of array literals. A stored group preserves each selection across repeated awaits and chained handlers. Read the result's length, destructure it or use a constant index. See [Dynamic import()](../modules/resolution.md#dynamic-import) for namespace and callback restrictions.

### Rejection reasons

`Promise.reject(reason)` and the executor’s `reject(reason)` retain strings, numbers, booleans, bigints, symbols, `null`, `undefined`, built-in errors and instances of classes extending `Error`. Omitting the reason gives `undefined`. Plain data objects and arrays also work as rejection reasons. Handlers can read and update fields, and a rethrow preserves the same object through `Promise.allSettled`. See [the catch binding](errors.md#the-catch-binding) for examples of supported operations and limits.

Use `String(reason)`, `typeof reason`, `reason instanceof Error` or strict equality with a primitive in a rejection callback, a catch clause after `await`, or a rejected `Promise.allSettled` result. Narrow a reason with `typeof` before using it as a string, number, boolean, bigint or symbol. Rethrowing a catch binding or passing the reason to `Promise.reject` preserves its value.

After checking `result.status === 'rejected'`, use `result.reason instanceof TypeError` or test a compiled class extending `Error`. Narrowing to a custom class exposes its fields and methods. Strict equality compares the original instances, so two promises rejected with the same object share any changes.

```ts
class Failure extends Error {
  attempts = 0;
}

const failure = new Failure("broken");
const results = await Promise.allSettled([Promise.reject(failure), Promise.reject(failure)]);
for (const result of results) {
  if (result.status === "rejected" && result.reason instanceof Failure) {
    result.reason.attempts++;
  }
}
// failure.attempts is 2
```

For an unguarded reason, `.message` and `.name` read as `undefined` on strings, numbers, booleans, bigints and symbols. Reading these properties on `null` or `undefined` throws a `TypeError`. Use `reason?.message` or `reason?.name` to skip the read on a nullish value.

```ts
try {
  await Promise.reject(42);
} catch (reason) {
  if (typeof reason === "number") return reason + 1;
  throw reason;
}
```

## Async generators and for await

`async function*` functions, methods, local functions and expressions returning `AsyncGenerator<T, TReturn, TNext>`, `AsyncIterable<T>`, `AsyncIterableIterator<T>` or `AsyncIterator<T>` compile to an async generator object (`__tsr_agen`, `native/src/async_generator_runtime.rs`), which follows the specification's AsyncGenerator machinery: `next(value)`, `return(value)` and `throw(error)` queue requests and return promises of their results, which the body settles in order; `yield value` awaits the value first; `return value` awaits it; a return request awaits its value before the body carries it out through its `finally` blocks; and `await` inside the body runs on the event loop like any other. `yield*` delegates to another async iterator, forwarding each request and awaiting each result (as V8 does since ecma262 #2819, the inner returned value is not awaited again); of an array or sync iterator it goes through an async-from-sync iterator (below), which forwards `return(value)` and `throw(error)` to a generator (an array iterator has neither: `return(value)` is done at once and `throw(error)` rejects with a TypeError).

Inside an async generator, `yield source` and `return source` accept the same class and object literal thenables as `await source`. The generator reads `then` when it reaches the expression and calls it in a queued job. A throwing getter or rejection resumes the generator at that expression, so a `catch` can recover and a `finally` runs before the request settles. Even a final `return` of a `Promise<void>` waits for settlement and propagates rejection. If TypeScript rejects a getter that can return both a function and a non-callable value, use `yield Promise.resolve<Source | number>(source)` with the corresponding yield type.

`AsyncGenerator.return()` accepts a native promise of the return type, including `Promise<void>`. For example, `await it.return(Promise.resolve("stop"))` waits for earlier requests before subscribing to the promise. Later requests stay queued while it settles. At a suspended `yield`, fulfillment runs cleanup with the returned value and rejection throws at the yield, where a `catch` can recover and yield again. Before the first `next()` or after completion, rejection rejects the request without running the body. A later `next()` on a completed generator produces `undefined`, even if the declared return type excludes it.

In an async generator returning nothing, `return undefined;` and `return yield* inner;` (of an iterator returning nothing or a value that is not a promise) await the value, one job more than a bare `return;`, as in Node.js.

An async generator that returns a value may use `yield* inner;` with a synchronous or async iterator returning nothing. An early `return(value)` carries the supplied value through the inner cleanup unless the inner iterator overrides it. See [Generators](generators.md) for details.

When the promise passed to `return()` rejects during `yield*`, Node resumes the delegate with `next(reason)`. For example, `it.return(Promise.reject(40))` sends `40` to a delegate whose `TNext` is `number`. The delegate can yield again, finish, or throw. An explicit `it.throw(reason)` still calls the delegate’s `throw` method. The generated code preserves primitive reasons, including symbols and bigints, and the identity of custom error instances when the delegate’s declared input type can represent them. Reasons outside that type arrive as `undefined`.

`for await (const x of source)` awaits each `next()` result of an async iterator. Leaving the loop early with `break`, `return` or a throw calls `return()` if present and awaits its result. If the loop body threw, its error takes precedence over a cleanup error.

An array or sync iterator goes through an async-from-sync iterator, which awaits each value. If the sync iterator has no `return()`, the wrapper's `return()` fulfills immediately. The loop still awaits that promise for one job. If the method exists, the wrapper waits for the value it returns before settling. A rejected element also closes the sync iterator when it has a `return()` method. An array is copied when the loop starts, exact only while nothing can change it.

This includes the final `{ done: true, value: promise }` from a sync iterator. A `for await` loop waits for that promise even though it discards the value. Rejection from the final `next()` ends the loop without calling `return()` again. Rejection during cleanup propagates on `break`, while a throw from the loop body keeps its original error.

In an async generator, `yield* source()` evaluates to the fulfilled completion value of a sync generator. For example, `function* source(): Generator<number, Promise<number>>` can supply the result of `return yield* source()` in an `AsyncGenerator<number, number>`. An early `return(7)` carries 7 through the sync generator's `finally` unless cleanup overrides it.

When the outer generator returns a value and the sync iterator returns a promise, the compiler checks that the delegate always comes from a sync generator. A custom iterator could inspect a plain `return(7)` argument even though its declared parameter expects a promise. The check follows local aliases, both arms of a conditional and every assignment to a local `let`. It also follows arguments to private module functions when all uses are direct calls.

```ts
async function* forward(input: Generator<number, Promise<number>>, replace: boolean): AsyncGenerator<number, number> {
  let cursor = input;
  if (replace) cursor = source();
  cursor.next();
  return yield* cursor;
}

export async function* values(): AsyncGenerator<number, number> {
  return yield* forward(source(), false);
}
```

Delegation resumes the selected iterator after its first yield. It preserves pending requests and waits for promised cleanup, including cleanup that rejects. If the helper is exported, passed as a function value or called with an unknown iterator, the compiler cannot verify its parameter. The same restriction applies to an unknown assignment, even in a nested function.

Both `for await` and async `yield*` call a class's `[Symbol.asyncIterator]()` once. It can be an async generator method, or a factory returning an async generator, a separate iterator instance or `this`. The returned object receives every request, so a factory can start a fresh cursor for each loop. A class instance also stands wherever an `AsyncIterable<T>` is expected: each iteration of it calls the method again, unless the instance has a `next()` of its own and is its own iterator.

For a hand-written class iterator, `for await` calls `next()` and, on early exit, `return()` without arguments. Make their parameters optional or give them defaults. Async `yield*` forwards sent values to `next()` and early completion values to `return()`. Each can take one optional or defaulted parameter. All delegated methods must return promises of the same `IteratorResult` type.

A class can handle a delegated error with `throw()` or `throw(reason: unknown)`. The parameter can also use `any`. An object reason keeps its identity through mutation and rethrow. In `throw(reason: unknown = 'retry')`, only `undefined` selects the default. The next queued request waits for the handler to settle. If the handler rejects, the delegating generator receives the rejection and runs its `finally` block.

```ts
class Sequence {
  async *[Symbol.asyncIterator](): AsyncGenerator<number, string, number | undefined> {
    const sent = yield 4;
    return 'end' + String(sent);
  }
}

async function* relay(): AsyncGenerator<number, string, number> {
  return yield* new Sequence();
}
```

An object literal in an `AsyncIterableIterator<T>` context can keep its state in captured locals. The loop calls `next()` on every step. If it leaves early, it awaits the optional `return()` method. Without that method the loop exits immediately.

```ts
function count(limit: number): AsyncIterableIterator<number> {
  let n = 0;
  return {
    async next(): Promise<IteratorResult<number>> {
      return { value: n++, done: n > limit };
    },
    [Symbol.asyncIterator]() { return this; },
  };
}
```

The literal supports these methods and optional `return()` and `throw()` methods. `next()`, `return()` and `throw()` can be async methods, ordinary methods returning promises, or arrow properties. None can use `this`. An ordinary method can return `Promise.resolve({ done: false, value: n++ })`. If it throws before returning a promise, the caller catches the error synchronously. If it returns a rejected promise, the caller resumes after a promise job.

A delegating async generator forwards `throw(reason)` to a custom `throw()` method and awaits its result. A handler can take no argument or one `unknown` or `any` parameter. It can return another yield, finish delegation, or rethrow the original reason. See [Generators](generators.md) for cleanup when the handler is missing.

To receive a value, declare `AsyncIterableIterator<T, TReturn, TNext>`. Both `next()` and `return()` can take one optional or defaulted parameter. For example, `AsyncIterableIterator<number, string, number | undefined>` supports `next(n = 12)` and `return(label?: string)`. A direct `next(0)` passes zero. A delegating generator forwards sent and return values through `yield*`. A `for await` loop calls both methods without arguments, so include `undefined` in `TNext` for loop use.

`for await` can also destructure array entries (`for await (const [i, value] of xs.entries())`). Both `for await` and `yield*` iterate strings by Unicode code point, so a surrogate pair stays together.

Each of these jobs is placed among other microtasks as in Node; the tests compare event-order traces with Node's.

## Captures

Async arrows and promise callbacks run later, so they own copies of the locals they use, and share what could change:

- a captured local the program assigns is a [shared cell](functions.md#shared-cells), and each iteration of a `for` loop has its own loop variable;
- an array, dictionary, Map, Set, record or typed array that changes in place (captured, passed to an async call, awaited, or a parameter an async function changes) becomes a shared handle, and so do the program's byte arrays when a callback captures one;
- a changed local of a union (`string | number`) or a dynamic value (`unknown`) is a cell too. A use that needs one member of a union trusts TypeScript's narrowing, which a write made by a function between the test and the use can defeat (the program then stops, as a failed non-null assertion does);
- a changed local of a type a cell cannot hold (a union with an array, `Map` or `Set` member) fails at conversion, as does a collection that must be shared in a form shared handles do not support (the message names the statement).

## Not supported

- Iterator literals with additional properties. A delegated class `throw` method with a narrower parameter type such as `string` cannot receive every possible reason. Annotate defaulted parameters with `unknown` or `any`.
- Recursive thenable definitions and ambient declarations with no implementation or interop binding (`declare const t: Thenable` fails, naming `t`). A `then` getter whose callable alternatives have different signatures fails at conversion. To combine several callable signatures in a class getter, use functions with a void result and one or two callbacks. Each callback takes one number, string, boolean, bigint, symbol or union of these and returns void. A stored handler can use a subset of these callback inputs. For combinations that cannot be stored, such as a handler mixed with a `WeakSet` and an array, promise resolution and direct `typeof` checks still work when the check does not need to distinguish non-callable alternatives. Stateful literals cannot copy reassigned methods or use keys computed at run time or of several possible names (the key could be `then`). They cannot copy methods from a parameter, a field or a source in another function, or from a call result whose methods use the function's own names. A promise-forwarding `then` method can use its parameters elsewhere only to test them, and an override must forward too. A direct `then` call on a `PromiseLike<T>` value that a class of the program implements needs a named receiver and promise-forwarding classes declared in the calling module. Stateful literals follow the capture restrictions for [local classes](classes.md). Class methods need supported callback signatures. Their rejection callback can take a string, number, boolean, bigint, symbol, compiled `Error` subclass instance or no argument.
- A module constant holding the thenable object a call made (`const shared = outer();` where `outer` returns a literal with `then`) when the compiler cannot keep it as data. Write the literal at module level, or make it in the function that awaits it.
- A field initializer of a class extending Promise that reads a name its constructor also declares: the initializers run in the constructor body, where the declaration would hide the name.
- Async function values where the function type returns a value that is not a promise, such as `() => unknown`. An async arrow or module function stands where the type returns a promise, `void` (the promise is discarded) or `void | Promise<T>`, with the capture rules above.
- Unsupported host APIs such as workers and the stream forms listed under [Streams](host-apis.md#streams). See the [host platform layer](host-apis.md) (including [`fetch`](host-apis.md#fetch)).
