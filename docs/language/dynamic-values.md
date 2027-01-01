---
title: Dynamically typed values
---

# Dynamically typed values

Most values have a static shape, and compile to the Rust type their TypeScript type gives (see [the value model](../how-it-works.md#the-value-model)). Where TypeScript itself gives a value no shape, the value is **dynamic**: a tagged JavaScript value, `self::__tsr_dyn::Value`, that is `undefined`, `null`, a boolean, a number, a string, an array (whose elements may be holes), a plain object, a built-in function read from a prototype (`value.toString`), or [an object of the program](#objects-of-the-program) (a class instance, a record whose fields change, a `Date`, a `Map` or a `Set`).

```ts
export function names(json: string): string[] {
  const data: unknown = JSON.parse(json);
  const out: string[] = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === 'object' && item !== null && 'name' in item) {
        const name = (item as Record<string, unknown>)['name'];
        if (typeof name === 'string') out.push(name.toUpperCase());
      }
    }
  }
  return out;
}
```

## Which types are dynamic

| TypeScript | Compiled as |
|---|---|
| `unknown`, `object`, `{}` narrowed from `unknown` | a dynamic value |
| `Record<string, unknown>`, `Record<PropertyKey, unknown>`, `{ [key: string]: unknown }`, `Record<string, any>`, `{ [key: string]: any }` | a dynamic value (an object at run time) |
| An interface or object type with a string index and named properties, or with an index of a template literal pattern, whose values are dynamic or its own type (`interface Xml { [key: string]: Xml \| Xml[] \| string \| undefined; '#text'?: string }`, `{ name: string; [key: string]: unknown }`) | a dynamic value (an object at run time) |
| `unknown[]`, `any[]`, `readonly Record<string, unknown>[]` (arrays of dynamic values) | a dynamic value (an array at run time) |
| A union with any of these (`Record<string, unknown> \| undefined`, `object \| null`) | a dynamic value (it holds `undefined` and `null` itself) |
| The result of `JSON.parse`, `Object.values` and `Object.entries` of a dynamic value | a dynamic value |

Every other type keeps its static representation: a dynamic value is only used where the checker has no shape to offer. A function with an `unknown` parameter is still compiled once per argument type (see [generics](functions.md)); it takes a dynamic value only where its argument is one. A method's `unknown` parameter, a field, a local, an array element or a `Map` value typed `unknown` holds a dynamic value.

## Identity and sharing

Arrays and objects are shared handles, as in JavaScript: assigning a dynamic value to another local, storing it in a field or passing it to a function aliases the same array or object, a change through one alias is seen through all of them, and `===` compares identity. `JSON.parse(JSON.stringify(x))` makes a new object.

Objects keep JavaScript's own-property order: keys that are array indexes (`"0"` to `"4294967294"`, without leading zeros) first in ascending order, then the other keys in the order they were created. Setting an existing key keeps its position; deleting and setting it again moves it to the end.

`for...in` over a dynamic value visits its own keys in that order, skips those the loop deletes before they are reached, and does nothing for `null`, `undefined`, numbers and booleans. `Object.hasOwn(value, key)` and `Object.prototype.hasOwnProperty.call(value, key)` test one key; both throw a `TypeError` for `null` and `undefined`.

Arrays have JavaScript's holes: writing past the end (`list[9] = x`), growing `length` and `delete list[i]` leave holes, which read as `undefined` but are not own properties (`i in list` is false, `Object.keys` skips them). `JSON.stringify` writes a hole as `null` and `join` as an empty string; `indexOf`, `lastIndexOf`, `forEach`, `filter`, `some`, `every`, `reduce` and `flatMap` skip holes, while `includes`, `find`, `findIndex` and `for...of` read them as `undefined`; `slice` and `concat` keep them. Setting `length` truncates or extends the array; a length that is not a whole number below 2^32 throws `RangeError: Invalid array length`, and deleting `length` throws a `TypeError`. An array longer than 2^26 elements (which JavaScript would store sparsely) panics.

## Spreads and holes in literals

In a dynamic object literal, `{ ...source, key: value }` copies the source's own enumerable string and symbol properties before evaluating `value`. A later property can replace an earlier one without changing its position. Spreading `null` or `undefined` adds nothing. Arrays contribute present indexes only, and strings contribute one property per UTF-16 code unit. A spread copies an own `"__proto__"` key as data.

In a dynamic array literal, an omitted element leaves a hole. Spreading an array reads each hole as `undefined` and creates a present element. Spreading a string iterates Unicode code points. Both kinds of spread are shallow, so nested dynamic objects keep their identity.

```ts
const source: unknown[] = [, 'x'];
const array: unknown[] = [...source, , ...'😀'];
const object: Record<string, unknown> = { ...source };
// Object.keys(array) gives ['0', '1', '3'] and Object.keys(object) gives ['1'].
```

## Records as dynamic values

Plain dynamic objects can carry symbol keys. Use `Record<PropertyKey, unknown>` when both string and symbol keys are needed. A [record with an open symbol index](records.md#dictionaries) can become dynamic when the index holds strings, numbers or booleans, including optional values. For a local `const` initialized with an object literal, the original binding and its local `const` aliases can stay in use as typed views of the same object.

```ts
const key = Symbol('count');
const row: { label: string; [k: symbol]: number } = { label: 'A', [key]: 1 };
const alias = row;
const data: Record<PropertyKey, unknown> = row;
data[key] = 2;
alias.label = 'B';
// row[key] is 2, data.label is 'B', Object.keys(data) is ['label']
```

Plain object and array literals can also hold these records as children. Local `const` bindings and their aliases retain identity throughout the conversion. For example, if `const pair = { left: row, right: row }` becomes a dynamic object, writing through `pair.left` also changes `pair.right` and `row`. A symbol property explicitly set to `undefined` stays present.

Keep writes compatible with subsequent typed reads. Use plain literals without spreads for nested containers and for records that need shared storage for named field writes. Converting a record parameter or collection-valued symbol entries remains unsupported.

A symbol can itself be held in an `unknown` or `any` value, compared with `===` and converted with `String(value)` or `value.toString()`. As in JavaScript, a template, a concatenation, `join` and `Number(value)` throw a `TypeError` for it, and `JSON.stringify` leaves it out.

On plain objects and dynamic arrays, symbol reads, assignment, deletion, `in`, `Object.hasOwn`, `hasOwnProperty` and `Object.getOwnPropertySymbols` use symbol identity. Deleting a key and then assigning it again puts it last. String enumeration and JSON skip symbol entries. Inherited symbol protocols are unsupported.

Array aliases share named and symbol properties. Keys such as `"01"`, `-1`, `1.5` and `"4294967295"` leave the length unchanged, as do `Symbol('0')` and `Symbol.for('length')`. Shortening an array preserves these properties. `Object.keys`, `Object.values`, `Object.entries` and object spread visit the indexed elements first and the named properties in insertion order. Object spread also copies symbols. Array JSON output and element copies such as `slice` ignore named and symbol properties. Direct array method calls assume the method has not been replaced.

A dynamic value TypeScript is told is a record, class or array type (`data as Config`, a local or callback parameter declared with such a type, a property of one) stays dynamic: it is a view of the same object, not a copy. Reading a property reads the object at that moment, so a missing property is `undefined` and reading through it throws JavaScript's `TypeError` (`config.child.id` with no `child`); a change through any alias is seen through all of them. A read TypeScript types as a primitive is read out as one (a value of another kind panics, as for any narrowed read). Where such a view is passed, returned or stored as the record type (`start(JSON.parse(text) as Config)`, a generic `merge<T>` returning `out as T`), every value of that type is kept as a dynamic value, so they all are the same objects; an exported function then takes and returns `Value` for it. An [object of the program](#objects-of-the-program) read back with a cast (`m.get(key) as Dog`, `container.get<Service>('db')` with an interface its classes implement) is the object itself, with its methods; one of another class stops the program.

A record (or an optional or array of records) becomes a dynamic value where one is expected: a new object with the record's properties in the order the program creates them (as `JSON.stringify` writes records), with its arrays and records becoming dynamic values in turn. That is a record nothing uses afterwards (a fresh object literal or call result, or a local's last use, outside any loop or closure that does not declare it), or one in a program that neither changes nor compares what dynamic values hold. Any other record gets [identity](records.md#records-whose-fields-change) and is [held, not copied](#objects-of-the-program), or is kept as a dynamic value from the start. When a record becomes a dynamic object, [optional fields](records.md#optional-fields-and-spreads) retain their presence. An explicit `undefined` remains visible to `in` and `Object.keys`. Its tuples become dynamic arrays and its dictionaries dynamic objects (integer keys first, as JavaScript orders them). The Dates, Maps, Sets, class instances and records whose fields change that it holds stay [the objects they are](#objects-of-the-program). Records holding typed arrays and records whose property order the program does not fix fail at conversion.

A record (or a variable holding an array of records) given to an `unknown` parameter of a function of the program that only reads it stays in use: the function gets a copy, which nothing can tell apart. Reading means testing it (`typeof`, `in`, `Array.isArray`, comparing with `null`, `undefined` or a primitive), reading its properties and looping over it, `Object.keys`, `values` and `entries`, `String`, templates, `JSON.stringify`, console output and passing it on to another function that only reads it. For a function that could keep it (store or return it, or a part of it), compare it by identity or change it, the record is one object with identity. A function that only serializes, prints or tests the type of the value (`JSON.stringify`, `console.log`, `typeof`) takes a record as it is, also one holding Dates, Maps or Sets.

## Narrowing

Where TypeScript narrows a dynamic value to a static type, the read takes that type: `typeof value === 'string'`, `typeof value === 'number'`, `=== undefined`, `=== null`, `Array.isArray`, a user type guard (`value is string`), and an `as` cast to a primitive type (`value as number`). Narrowed to a number, string or boolean (or an optional or union of them), the value is read out of the dynamic value as that primitive; a value of another kind panics (a cast that does not hold is a bug that JavaScript would carry on with). Narrowed to `object`, `Record<string, unknown>` or an array of unknown values, it stays dynamic.

Supported operations on a dynamic value:

- Optional chains can mix guarded and ordinary property reads, computed indexes and supported method calls. In `data?.user.names[i++]`, a nullish `data` skips the remaining accesses and the increment. If `data` exists and `user` is missing, the ordinary `.names` read throws. Parentheses end the chain, so `(data?.user).names` still reads `names` when `data` is nullish. A skipped `delete data?.user.name` returns `true`.
- `typeof value` (a string) and `typeof value === '...'`.
- `===`, `!==`, `==` and `!=` with another dynamic value, a string, number, boolean, `undefined` or `null`. Loose equality compares objects by identity when both operands are objects. Against a string, number or boolean it converts the object to a primitive first. For example, a dynamic `[1]` equals `1` loosely, and `null` equals only itself and `undefined`.
- Truthiness (`if (value)`, `!value`), `value ?? fallback`, `value || fallback`, `value && other` (the results are dynamic values).
- Property reads `value.key`, `value[key]` (a string or number key) and `value?.key`; on an array, indexes and `length`; on a string, indexes and `length`. Reading a property of `undefined` or `null` throws JavaScript's `TypeError` (`Cannot read properties of undefined (reading 'key')`), which a `catch` sees; so do setting a property of `undefined`, `null` or a primitive (`Cannot create property 'x' on string 'abc'`), `delete` of a string's index or `length`, `in` on a primitive, and `Object.keys`/`values`/`entries`/`hasOwn` of `undefined` or `null`, each with V8's message. In a program without a `catch` the error ends the program, as an uncaught exception does.
- Compound assignments and updates on dynamic properties evaluate the receiver and key once. Logical assignments such as `value[key] ??= item` evaluate the right side only when needed.
- `value.key = item` and `value[key] = item` on an object, and on an array at any index or `length`. Delete a property with `delete value.key`.
- `push`, `pop`, `shift`, `unshift`, `splice`, `fill`, `reverse` and `copyWithin` mutate the shared array. All arguments run before the change, including spreads of the array itself. `splice` preserves holes in the removed array, `copyWithin` copies holes even across overlapping ranges, and `fill` replaces holes with present elements.
- `key in value` (an inherited name such as `'toString' in value` is found), `Object.hasOwn(value, key)`, `value.hasOwnProperty(key)`, `Object.keys`, `Object.values` and `Object.entries` (with JavaScript's key order).
- `value.toString()` and `value.hasOwnProperty(key)`: an own property of that name that is not a function throws V8's `TypeError` naming the call (`o.toString is not a function`, `data.items[0].toString is not a function`). `value.constructor === Object` (or `Array`, `String`, `Number`, `Boolean`).
- An inherited property read as a value (`value.toString`, `list['map']`, `value.constructor`) is the built-in function: `typeof` gives `'function'`, `===` compares which function it is (`({}).toString === [].toString` is false, `''.trimLeft === ''.trimStart` is true), `name` and `length` read its name and arity, `String` gives `function toString() { [native code] }`, and `JSON.stringify` skips it (or writes `null` in an array). The prototypes' property lists are Node 24's.
- Converting an object with an own `toString` (a data property, which is not callable) to a string or number throws `TypeError: Cannot convert object to primitive value`, as JavaScript's ToPrimitive does.
- On an array TypeScript proved one (`Array.isArray`): `join`, `indexOf`, `lastIndexOf`, `includes` (SameValueZero), `slice`, `at` and `concat`, and the callback methods `map`, `filter`, `find`, `findIndex`, `findLast`, `findLastIndex`, `some`, `every`, `forEach`, `reduce` and `flatMap`. The callback methods walk the array in place as JavaScript does: the length is read once before the first call, and each element when its turn comes, so a callback may change the array (elements it pushes are not visited, elements it changes are seen, a shortened array ends the walk early, skipping or reading as `undefined` as each method does with holes). `map` skips holes and retains their positions when the result stays dynamic. This also works for primitive results consumed directly by `join`, `slice`, other array reads, `length`, `Object.keys`, `Object.values`, `Object.entries`, `Object.hasOwn` and `JSON.stringify`. A result stored as a static Rust vector still requires a dense array. `filter` and `find` with a type guard to a primitive type (`(item): item is string => ...`) return the elements read as that type; a guard to a record type fails at conversion.
- Methods of a value typed `any`: the value is tested when the method is called. The array methods above (and `push`, `pop`, `shift`, `unshift`, `splice`, `fill`, `reverse`, `copyWithin`) run on an array; the string methods (`toUpperCase`, `split`, `startsWith`, `replace`, `padStart` and the rest) on a string; `toFixed`, `toPrecision` and `toExponential` on a number; `includes`, `indexOf`, `lastIndexOf`, `slice`, `at` and `concat` on either an array or a string. A value without the method throws Node.js's `TypeError` (`data.users.map is not a function`, `Cannot read properties of undefined (reading 'map')`). An object of a class that has a method of that name runs [its method](#calling-what-a-value-holds).
- Arithmetic and comparisons with a value typed `any`: `+` (joining when either side converts to a string), `-`, `*`, `/`, `%`, `**`, unary `-` and `+`, `<`, `<=`, `>`, `>=`, and compound assignments of a number, string or `any` local. A `+=` that would leave a number variable holding a string stops the program. A bigint held by a dynamic value stops the program.
- `Array.isArray(value)`, `value instanceof Array`, `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN`.
- `String(value)`, template literals and `+` with a string (ToString: arrays are joined with commas, objects are `[object Object]`), `Number(value)` (ToNumber), `Boolean(value)`.
- `for (const item of value)` over an array, also `for (const [key, item] of Object.entries(value))`: the length is read again before every step, so items the body pushes are visited.
- Object literals `{ key: value, [computed]: value, 7: value }` and array literals where a dynamic value is expected.

## Calling what a value holds

Older TypeScript keeps functions and services in `any` values. They are called as they are in JavaScript:

```ts
class Store {
  private rows: Record<string, any> = {};
  set(key: string, value: any): this { this.rows[key] = value; return this; }
  get(key: string): any { return this.rows[key]; }
}
const store: any = new Store();
store.set('a', 1).set('b', { n: 2 });
const actions: any = { double: (n: number) => n * 2 };
console.log(store.get('b').n, actions.double(4)); // 2 8
```

- A function held by an `any` value, one of its properties (`actions.double(4)`, `actions[name](4)`) and a method of an object of a class take the arguments as the types their parameters declare, missing ones as `undefined`, and a rest parameter takes those that are left. A value that is no function throws Node.js's `TypeError` (`store.close is not a function`).
- An argument of another type than the parameter declares stops the program: the compiled function has no place for it.
- A function passed where one of another type is expected (`emitter.on('open', (name: string) => ...)` of a method taking `(...args: any[]) => void`) is called with the values converted, and is still the same function to `===`, so that `off` finds it.
- The library's type `Function` is `(...args: any[]) => any`.
- These fail at conversion: generic methods, and a function whose last parameter is an array where another function of the same compiled type has a rest parameter.

## Static values in dynamic places

A number, string, boolean, `undefined`, `null`, an optional or union of them, or an array of them becomes a dynamic value where one is expected (an `unknown` field, an element of an `unknown[]`, a property of a `Record<string, unknown>`). An array becomes a new dynamic array, so the static array must not be used afterwards (its last use, or a fresh array). Records do as [above](#records-as-dynamic-values).

## Objects of the program

A class instance, a record whose fields change (one with [identity](records.md)), a `Date`, a `Map` or a `Set` becomes a dynamic value by being held, not copied: `===` compares it with itself and with the static value, and a change through any reference is seen through all of them. A `Map` or `Set` that reaches a dynamic value is compiled as a shared handle.

```ts
class Account {
  constructor(public owner: string, public balance = 0) {}
}
function describe(value: unknown): string {
  if (value instanceof Account) return `${value.owner}: ${value.balance}`;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
const account = new Account('ann');
const log: unknown[] = [account, new Date(0)];
account.balance = 5;
// log.map(describe) gives ['ann: 5', '1970-01-01T00:00:00.000Z'] and log[0] === account.
```

On such a value:

- `instanceof` of a class of the program (not a generic class), `Date`, `Map` and `Set` tells it apart, and a value `instanceof` narrows to a class or a `Date` is read back as the object, with its fields and methods. (A class that a type predicate of the program asserts is not read back this way.) `typeof` gives `'object'`.
- `JSON.stringify` writes it as Node.js does (a `toJSON` method, a Date's ISO text, `{}` for a Map or Set), with a replacer, a list of keys or indentation too.
- `console.log` and `util.inspect` show it as they show the static value.
- `String(value)`, templates and `+` call a class's `toString`, give a Date's text and `[object Object]`, `[object Map]` or `[object Set]` otherwise; `Number(date)` is its time.
- `Object.keys`, `values` and `entries`, `in` and property reads see the object's own properties, read when asked for. A property that is a number, string, boolean, `undefined`, `null`, a dynamic value or an object of the program (or an optional or union of those) can be read; reading an array, dictionary or plain record property through a dynamic value stops the program, since the value read would be a copy. `size` of a Map or Set can be read.

A class with `valueOf`, `Symbol.toPrimitive` or `Symbol.toStringTag`, or whose `toString` takes parameters or can throw, fails at conversion, and deleting a property of a held object stops the program, as does writing one, other than a number, string, boolean, dynamic value or optional primitive the object already has, with a value of its type.

A numeric typed array becomes a dynamic value as the object it is: `===`, element reads and writes, `length`, `Object.keys`, `JSON.stringify` and conversions to a string do what Node.js does, `instanceof` tells its kind apart, and a value narrowed to it is read back as the same array. The program's typed arrays are then [views of their buffers](bytes.md). A value narrowed to a union of typed arrays, classes, `Date` and primitives is read back too, by `typeof` and `instanceof` or by a type predicate made only of them (`(value: unknown): value is string | Uint8Array => typeof value === 'string' || value instanceof Uint8Array`). These fail at conversion: a `BigInt64Array`, `BigUint64Array`, `DataView`, `ArrayBuffer` or Buffer, and bytes that may be a file's (`readFileSync(path)` gives a Buffer in Node.js).

An Error becomes a dynamic value the way a [caught one](errors.md) does: `===` compares the object, `instanceof` tells its class apart, and a value narrowed to its class is the object. The value keeps the `name` and `message` the object had, so an object of a class extending `Error` becomes one only in programs that assign neither outside a constructor. An object caught after a `throw` is the same value as the object.

## JSON

`JSON.parse(text)` parses as V8 does, into a dynamic value: numbers rounded to the nearest double (`1E400` is `Infinity`, `-0` stays `-0`), strings with every escape and lone surrogates, a repeated key keeping its first position and last value, and `"__proto__"` as an ordinary key. Malformed text throws a `SyntaxError` with V8's message (`Unexpected token 'x', "[1,x]" is not valid JSON`, `Expected ',' or '}' after property value in JSON at position 6 (line 1 column 7)`, `Unexpected end of JSON input`, ...), which a `catch` can read.

`JSON.parse(text, reviver)` visits each property after the values inside it, with the root last under the key `""`. Returning `undefined` deletes the property and leaves a hole for an array element. Any other result replaces the property.

The reviver can read the original text of a primitive through `context.source`. This preserves number spelling and string escapes. Objects and arrays receive an empty context, as do values replaced by an earlier callback. With TypeScript's two-argument reviver declaration, mark the third parameter optional.

```ts
const data = JSON.parse('{"id":9007199254740993}', (key, value, context?: { source?: string }) => {
  return key === 'id' ? context?.source : value;
});
// data.id is the exact string "9007199254740993".
```

In a reviver or replacer written as `function (key, value) { ... }`, `this` is the object or array holding the property. A change to a sibling is visible when the callback visits it. The root has a wrapper object whose `""` property holds the root value. Arrow functions retain their enclosing `this`.

`JSON.stringify` of a dynamic value writes it as V8 does: object keys in property order, `undefined` properties skipped and `undefined` array elements as `null`, non-finite numbers as `null`, `-0` as `0`, with or without a space. A dynamic value inside a static one (an `unknown` field of a record) is written the same way. When TypeScript does not prove the value defined (`unknown`), the result may be `undefined`, as in JavaScript: comparing it with `undefined` works, and using it as a string where it is `undefined` panics.

Console output and `util.inspect` show a dynamic value as Node.js does: its arrays and plain objects, the errors it holds (as [errors print](errors.md#printing-errors)) and a cycle as `<ref *1>`/`[Circular *1]`. A function, an array with named properties, an array holding itself or an object with symbol keys stops the program.

A circular structure throws V8's `TypeError`, with its path from the object that starts the circle:

```text
Converting circular structure to JSON
    --> starting at object with constructor 'Object'
    |     property 'x' -> object with constructor 'Object'
    |     ...
    |     index 1 -> object with constructor 'Object'
    --- property 'z' closes the circle
```

A replacer works on dynamic values (a static value becomes one first, as above). One that only rewrites bigints (``(key, value) => typeof value === 'bigint' ? `${value}n` : value``, with fixed text around the digits, `value.toString()`, `String(value)` or `Number(value)`) works on the static value, whose fields can be bigints. A function `(key, value) => ...` receives each key (`""` for the root) and value before serialization. Its return value replaces the original. Returning `undefined` skips a property and makes the whole result `undefined` at the root. An array of strings and numbers lists the properties objects write, in its order. A space works with either.

## Fails at conversion or panics

The dynamic lane models plain data. What it cannot reproduce exactly fails:

- At conversion: calling other methods of a dynamic value (narrow it to a static type first), `sort` of a value typed `any`, `instanceof` other than `Array`, `Date`, `Map`, `Set`, the typed arrays, the built-in errors and classes of the program that are not generic, methods, accessors and prototype setters (`__proto__: value`) in dynamic object literals, spreading statically typed iterables other than supported arrays, strings, Sets, Maps and iterators into dynamic arrays, and a destructured or defaulted reviver context parameter.
- At run time (panics, where JavaScript would keep going in a way not modelled): reading `__proto__` or what a function inherits from `Function.prototype` (`value.toString.call`), setting or deleting a property of a built-in function, calling a built-in function stored as an own property, an own `toString` or `hasOwnProperty` that is not a function when the call is not a chain of names, `this`, property and element reads and calls (V8 names the callee in its message), `map` over a hole when the result requires a static vector, an array longer than 2^26 elements, `for...of` over a dynamic value that is not an array, and a narrowed read of a value of another kind, writing a property an [object of the program](#objects-of-the-program) cannot take or reading one that would be a copy (an array, dictionary or plain record it holds), an array read back with a cast while something else holds it (`registry.get<number[]>('list')`), an object literal given to an `unknown` parameter and read back as a record with identity, and a circular structure that passes through an object holding arrays, dictionaries or records and through a dynamic value inside it.
