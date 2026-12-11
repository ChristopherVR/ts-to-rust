---
title: Dynamically typed values
---

# Dynamically typed values

Most values have a static shape, and compile to the Rust type their TypeScript type gives (see [the value model](../how-it-works.md#the-value-model)). Where TypeScript itself gives a value no shape, the value is **dynamic**: a tagged JavaScript value, `self::__tsr_dyn::Value`, that is `undefined`, `null`, a boolean, a number, a string, an array or a plain object.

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
| `Record<string, unknown>`, `{ [key: string]: unknown }` | a dynamic value (an object at run time) |
| `unknown[]`, `readonly Record<string, unknown>[]` (arrays of dynamic values) | a dynamic value (an array at run time) |
| A union with any of these (`Record<string, unknown> \| undefined`, `object \| null`) | a dynamic value (it holds `undefined` and `null` itself) |
| The result of `JSON.parse`, `Object.values` and `Object.entries` of a dynamic value | a dynamic value |

Every other type keeps its static representation: a dynamic value is only used where the checker has no shape to offer. A function with an `unknown` parameter is still compiled once per argument type (see [generics](functions.md)); it takes a dynamic value only where its argument is one. A method's `unknown` parameter, a field, a local, an array element or a `Map` value typed `unknown` holds a dynamic value.

## Identity and sharing

Arrays and objects are shared handles (`Arc<RwLock<..>>`), as in JavaScript: assigning a dynamic value to another local, storing it in a field or passing it to a function aliases the same array or object, a change through one alias is seen through all of them, and `===` compares identity. `JSON.parse(JSON.stringify(x))` makes a new object.

Objects keep JavaScript's own-property order: keys that are array indexes (`"0"` to `"4294967294"`, without leading zeros) first in ascending order, then the other keys in the order they were created. Setting an existing key keeps its position; deleting and setting it again moves it to the end.

## Narrowing

Where TypeScript narrows a dynamic value to a static type, the read takes that type: `typeof value === 'string'`, `typeof value === 'number'`, `=== undefined`, `=== null`, `Array.isArray`, a user type guard (`value is string`), and an `as` cast to a primitive type (`value as number`). Narrowed to a number, string or boolean (or an optional or union of them), the value is read out of the dynamic value as that primitive; a value of another kind panics (a cast that does not hold is a bug that JavaScript would carry on with). Narrowed to `object`, `Record<string, unknown>` or an array of unknown values, it stays dynamic.

Supported operations on a dynamic value:

- `typeof value` (a string) and `typeof value === '...'`.
- `value === other` and `!==` with another dynamic value, a primitive, `undefined` or `null`; `value == null` and `value != null` (and with `undefined`).
- Truthiness (`if (value)`, `!value`), `value ?? fallback`, `value || fallback`, `value && other` (the results are dynamic values).
- Property reads `value.key`, `value[key]` (a string or number key) and `value?.key`; on an array, indexes and `length`; on a string, indexes and `length`. Reading a property of `undefined` or `null` throws JavaScript's `TypeError` (`Cannot read properties of undefined (reading 'key')`), which a `catch` sees; so do setting a property of `undefined`, `null` or a primitive (`Cannot create property 'x' on string 'abc'`), `delete` of a string's index or `length`, `in` on a primitive, and `Object.keys`/`values`/`entries`/`hasOwn` of `undefined` or `null`, each with V8's message. In a program without a `catch` the error ends the program, as an uncaught exception does.
- `value.key = item` and `value[key] = item` on an object, and on an array at an existing index or at its end; `array.push(item)`; `delete value.key`.
- `key in value` (an inherited name such as `'toString' in value` is found), `Object.hasOwn(value, key)`, `value.hasOwnProperty(key)`, `Object.keys`, `Object.values` and `Object.entries` (with JavaScript's key order).
- `value.toString()`, and `value.constructor === Object` (or `Array`, `String`, `Number`, `Boolean`).
- On an array TypeScript proved one (`Array.isArray`): `join`, `indexOf`, `lastIndexOf`, `includes` (SameValueZero), `slice`, `at` and `concat`, and the callback methods `map`, `filter`, `find`, `findIndex`, `findLast`, `findLastIndex`, `some`, `every`, `forEach`, `reduce` and `flatMap`. The callback methods read a copy of the elements, so their callback may not assign properties, `delete`, or call anything that could change dynamic values (calls with dynamic arguments other than the conversions and tests listed here fail at conversion); `filter` and `find` with a type guard fail at conversion (they would narrow the type, not the values).
- `Array.isArray(value)`, `value instanceof Array`, `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN`.
- `String(value)`, template literals and `+` with a string (ToString: arrays are joined with commas, objects are `[object Object]`), `Number(value)` (ToNumber), `Boolean(value)`.
- `for (const item of value)` over an array, also `for (const [key, item] of Object.entries(value))`: the length is read again before every step, so items the body pushes are visited.
- Object literals `{ key: value, [computed]: value, 7: value }` and array literals where a dynamic value is expected.

## Static values in dynamic places

A number, string, boolean, `undefined`, `null`, an optional or union of them, or an array of them becomes a dynamic value where one is expected (an `unknown` field, an element of an `unknown[]`, a property of a `Record<string, unknown>`). An array becomes a new dynamic array, so the static array must not be used afterwards (its last use, or a fresh array). Records and class instances fail at conversion: their identity and property order would not carry over.

## JSON

`JSON.parse(text)` parses as V8 does, into a dynamic value: numbers rounded to the nearest double (`1E400` is `Infinity`, `-0` stays `-0`), strings with every escape and lone surrogates, a repeated key keeping its first position and last value, and `"__proto__"` as an ordinary key. Malformed text throws a `SyntaxError` with V8's message (`Unexpected token 'x', "[1,x]" is not valid JSON`, `Expected ',' or '}' after property value in JSON at position 6 (line 1 column 7)`, `Unexpected end of JSON input`, ...), which a `catch` can read. A reviver fails at conversion.

`JSON.stringify` of a dynamic value writes it as V8 does: object keys in property order, `undefined` properties skipped and `undefined` array elements as `null`, non-finite numbers as `null`, `-0` as `0`, with or without a space. A dynamic value inside a static one (an `unknown` field of a record) is written the same way. When TypeScript does not prove the value defined (`unknown`), the result may be `undefined`, as in JavaScript: comparing it with `undefined` works, and using it as a string where it is `undefined` panics.

## Fails at conversion or panics

The dynamic lane models plain data. What it cannot reproduce exactly fails:

- At conversion: calling other methods of a dynamic value (narrow it to a static type first), loose equality other than with `null`/`undefined`, `instanceof` other than `Array`, spreads, methods, accessors and `__proto__` in dynamic object literals, spreads and holes in dynamic array literals, compound assignment (`value.key += 1`), a property read after `?.` that does not use `?.` itself, `JSON.parse` with a reviver, records and class instances becoming dynamic values, and reading a dynamic value as a record, class instance or array of a static type.
- At run time (panics, where JavaScript would read through the prototype or keep going): reading an inherited property as a value (`value.toString` without calling it, `value['map']`), calling an own `toString` or `hasOwnProperty` property, converting an object with its own `toString` or `valueOf` to a string, writing or deleting an array hole, its `length` or a named property of an array, `for...of` over a dynamic value that is not an array, `JSON.stringify` of a circular structure, and a narrowed read of a value of another kind.
