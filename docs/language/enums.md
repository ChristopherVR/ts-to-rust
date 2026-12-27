---
title: Enums and namespaces
---

# Enums and namespaces

Both compile as the JavaScript TypeScript emits for them behaves. (Node.js's own type stripping rejects these forms, so the comparison is with TypeScript's output.)

## Enums

Numeric enums (with auto-increment), string enums, mixed ones, `const enum`, `declare const enum`, computed members and merged declarations are supported, at module level and, with constant members, inside functions.

- A constant member (`Color.Red`) is its value wherever it is read: an `f64` or a string. A `const enum` and a `declare const enum` have only that.
- An enum type is its values' type: `number`, `string`, or the union of both for a mixed enum. Enum members work as literal types, discriminants of object unions, keys of records, `Map`s and `Set`s, and `case` labels.
- An enum used as a value is its object, a dictionary in JavaScript's property order. A numeric member also maps its number to its name, so `Color[0]`, `Color[c]`, `Object.keys`, `values`, `entries`, `for (const key in Color)`, `in`, `JSON.stringify`, `console.log`, passing the enum to a function (`typeof Color`, `Record<string, string>`) and `Color[name as keyof typeof Color]` work. A name no member has reads `undefined`; where the program treats that read as present (not `??`, `=== undefined` or a condition), it panics.
- Computed members (`Size = 'ab'.length`) are computed when the modules load, at compile time, like [module data](module-data.md).
- Enums are exported, imported, re-exported and reached through module namespaces like other values. An entry module's exported enum is a public dictionary of its object.

TypeScript lets any number be assigned to a numeric enum, so a `switch` with a `case` for every member does not cover every value. A number no member has takes no case, as in JavaScript. Where the function's end then has no value to return (every case returns and nothing follows the switch, in a function whose result cannot be `undefined`), the program panics where JavaScript would return `undefined`. The same holds for a string a cast let into a union of literals. A value typed `never` (`assertNever(value)`, `const rest: never = value`) is compiled for what reaches it, so an out-of-range value is seen as in Node.js.

Fails at conversion: reading a `declare enum` (it has no object; Node.js throws a `ReferenceError`), changing an enum's object through a cast or a wider type, or comparing the object by identity, an enum merged with a namespace and also used as a value, code that runs between the parts of a merged enum, computed members of an enum inside a function, a function's enum used before its declaration, and spreading a numeric enum object into an object literal without a dictionary type (`Record<string, string | number>`).

## Namespaces

A `namespace` with values is compiled as declarations at module level, in the place of its block, so its statements run in the same order. Members can be constants, `let` variables, functions, classes, enums, types and nested namespaces (also `namespace A.B { }`), and a namespace can add members to a function, class or enum of the same name. Namespaces are exported, imported and re-exported; an entry module's exported namespace `Geo` exports its members as `Geo_name`. Namespaces of types only, and `declare namespace`, have no code.

The program reads the members (`Geo.area()`), also through a constant naming the namespace (`const g = Geo; g.area()`, `import Shapes = Geo.Shapes;`) or destructuring it (`const { area } = Geo;`, of members that are not `let` or `var`), and lists their names with `Object.keys(Geo)` (not while the block is running, and not for an exported variable without a value). It cannot use the namespace object otherwise. Fails at conversion: a namespace (or a function or class it merges with) used as a value, code that runs while the module loads and reaches a namespace before its block has run (Node.js throws a `TypeError`), destructuring declarations, `import` and `export` declarations and `declare` inside a namespace with values, a namespace of types nested inside one with values, default imports and exports of a namespace, and exporting or importing one under another name.
