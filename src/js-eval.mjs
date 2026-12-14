// Compile-time evaluation of CommonJS module initialization.
//
// A package's modules run their top-level code once, when they are first required. That code
// builds what the compiled program sees: prototypes and static members, frozen tables, regular
// expressions assembled from pieces, feature flags. This evaluator runs it at compile time, in
// Node's order (the entry first, each `require` on first use), over a restricted, deterministic
// subset of JavaScript, and hands the final heap to the object model (src/js-model.mjs).
//
// Everything it accepts has exact ECMAScript semantics: primitive operations (arithmetic,
// comparison, string methods, regular expression matching) are delegated to the host engine
// with primitive arguments only, and objects, arrays, functions, prototypes, property
// attributes (writable, enumerable, configurable, accessors, freezing) are modelled
// explicitly. Anything else fails closed with an `Unsupported` error at its source position:
// I/O (`console`), non-determinism (`Math.random`, `Date.now`, `new Date()`), globals other than the listed
// built-ins, `this` as the global object, getters and setters of built-ins, changes to
// built-in objects, class syntax, generators, `eval`, `with`, and unbounded loops (a fixed step
// budget). An uncaught `throw` at module level also fails: the module cannot load.
//
// The host is the Node.js running the compiler (22 or newer), so feature detection evaluates as
// it does on a modern Node, e.g. RegExp `u` flag support.
import { createRequire } from 'node:module';
import ts from 'typescript';

const hostRequire = createRequire(import.meta.url);
// Whether the Node.js running the compiler defines a global of this name (its own globals and
// ECMAScript's): a package's feature test of any other name sees it missing, as on Node.
const hostGlobals = new Set(Object.getOwnPropertyNames(globalThis));
const hostGlobal = name => hostGlobals.has(name);

// The compiled program is a Node.js host (see docs/modules/javascript-packages.md): the Node.js
// version programs are verified against, which `process.version` gives at load time.
export const NODE_VERSION = 'v24.14.1';

// Host constructors whose instances are deterministic values, built at load time by the host
// engine (`new ArrayBuffer(0)`, `new Blob([buffer]).size` in feature tests).
const HOST_CONSTRUCTORS = new Set(['ArrayBuffer', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'DataView', 'Blob'].map(name => globalThis[name]).filter(Boolean));
// Host functions with deterministic results, called at load time by the host engine
// (`Buffer.alloc(1)` in a feature test).
const HOST_FUNCTIONS = new Set([Buffer.alloc, Buffer.from, Buffer.isBuffer, ArrayBuffer.isView]);
const HOST_RESULTS = [ArrayBuffer, DataView, Blob, Object.getPrototypeOf(Uint8Array)];

const K = ts.SyntaxKind;
const STEP_BUDGET = 20_000_000;

export class Unsupported extends Error {
  constructor(node, message) {
    super(message);
    this.node = node;
  }
}

// A JavaScript `throw` in progress.
class Thrown {
  constructor(value, node) {
    this.value = value;
    this.node = node;
  }
}

const strip = node => {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
  return node;
};

// ---- Values ----
// Primitives are host primitives (symbols included). Arrays are host arrays of values, regular
// expressions are host RegExp objects (both have pure, exactly specified host behavior for the
// operations allowed on them). Other objects are JsObject.
export class JsObject {
  constructor(proto) {
    this.proto = proto;
    this.props = new Map();
    this.extensible = true;
    this.origin = undefined; // the object literal that created it
    this.mutated = false; // changed after its creation completed
    this.builtin = false;
  }
}
export class JsFunction extends JsObject {
  constructor(proto, node, scope, strict) {
    super(proto);
    this.node = node;
    this.scope = scope;
    this.strict = strict;
  }
}
// An object of the host engine (an ArrayBuffer, a typed array, a Blob) made at load time by a
// host constructor: its primitive properties read as on the host.
export class JsHost extends JsObject {
  constructor(proto, host) {
    super(proto);
    this.host = host;
    this.builtin = true;
    this.extensible = false;
  }
}
export class JsBuiltin extends JsObject {
  constructor(proto, name, call, construct) {
    super(proto);
    this.name = name;
    this.call = call;
    this.construct = construct;
    this.builtin = true;
  }
}

const dataProp = (value, writable = true, enumerable = true, configurable = true) => ({ value, writable, enumerable, configurable });
// Typed arrays and ArrayBuffers are host objects (`JsHost`) with modelled prototypes: element
// conversion, windows over a shared buffer and every method are exactly specified, and the
// evaluator passes them only primitives, other host binaries and callbacks with checked results.
export const TYPED_ARRAY_NAMES = ['Uint8Array', 'Int8Array', 'Uint8ClampedArray', 'Uint16Array', 'Int16Array', 'Uint32Array',
  'Int32Array', 'Float16Array', 'Float32Array', 'Float64Array'].filter(name => typeof globalThis[name] === 'function');
const TYPED_ARRAY_CTORS = new Set(TYPED_ARRAY_NAMES.map(name => globalThis[name]));
// A host typed array of one of the standard constructors (a Buffer is a host object of its own).
const isTypedArrayHost = host => ArrayBuffer.isView(host) && TYPED_ARRAY_CTORS.has(host.constructor);
export const isTypedArray = value => value instanceof JsHost && isTypedArrayHost(value.host);
const isBinary = value => isTypedArray(value) || value instanceof JsHost && value.host instanceof ArrayBuffer;
const isDate = value => value instanceof JsObject && value.date instanceof Date;
// ISO calendar dates (YYYY-MM-DD, ±YYYYYY-MM-DD) or explicitly zoned ISO timestamps.
// Restricts load-time parsing so the host time zone can never affect the result.
const DETERMINISTIC_ISO_DATE = /^(?:\d{4}|[+-]\d{6})-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))?$/iu;
const isObject = value => value instanceof JsObject || Array.isArray(value) || value instanceof RegExp;
const isCallable = value => value instanceof JsFunction || value instanceof JsBuiltin;
const isPrimitive = value => value === null || (typeof value !== 'object' && typeof value !== 'function');

// Canonical array index: "0", "1", ... below 2^32 - 1.
function arrayIndex(key) {
  if (typeof key !== 'string') return undefined;
  const n = Number(key);
  return String(n >>> 0) === key && n !== 4294967295 ? n : undefined;
}

// CanonicalNumericIndexString: a key a typed array treats as an element (other than "-0").
const canonicalNumeric = key => String(Number(key)) === key;

// OrdinaryOwnPropertyKeys: integer indices ascending, then strings, then symbols, in creation order.
export function ownKeys(object) {
  const keys = [...object.props.keys()];
  const indices = keys.filter(key => arrayIndex(key) !== undefined).sort((a, b) => Number(a) - Number(b));
  const strings = keys.filter(key => typeof key === 'string' && arrayIndex(key) === undefined);
  const symbols = keys.filter(key => typeof key === 'symbol');
  return [...indices, ...strings, ...symbols];
}

export function evaluatePackage(pkg, sourceOf) {
  let steps = 0;
  const mutatedArrays = new WeakSet();
  const arrayOrigins = new WeakMap();
  // ArrayBuffers that more than one value can reach: a second view, a subarray window, or the
  // `buffer` read from a view. Their views are not independent values.
  const sharedBuffers = new WeakSet();

  // ---- Built-ins ----
  const ObjectPrototype = new JsObject(null);
  ObjectPrototype.builtin = true;
  const FunctionPrototype = new JsObject(ObjectPrototype);
  FunctionPrototype.builtin = true;
  const ArrayPrototype = new JsObject(ObjectPrototype);
  ArrayPrototype.builtin = true;
  const StringPrototype = new JsObject(ObjectPrototype);
  StringPrototype.builtin = true;
  const NumberPrototype = new JsObject(ObjectPrototype);
  NumberPrototype.builtin = true;
  const RegExpPrototype = new JsObject(ObjectPrototype);
  RegExpPrototype.builtin = true;
  const DatePrototype = new JsObject(ObjectPrototype);
  DatePrototype.builtin = true;
  const hostPrototypes = new Map([[ObjectPrototype, Object.prototype], [FunctionPrototype, Function.prototype],
    [ArrayPrototype, Array.prototype], [StringPrototype, String.prototype], [NumberPrototype, Number.prototype],
    [RegExpPrototype, RegExp.prototype], [DatePrototype, Date.prototype]]);

  function builtin(name, call, construct, length = 0) {
    const fn = new JsBuiltin(FunctionPrototype, name, call, construct);
    fn.props.set('name', dataProp(name, false, false, true));
    fn.props.set('length', dataProp(length, false, false, true));
    return fn;
  }
  function method(target, name, call, length = 0) {
    target.props.set(name, dataProp(builtin(name, call, undefined, length), true, false, true));
  }

  const throwError = (ctor, message, node) => {
    throw new Thrown(construct(ctor, [message], node), node);
  };

  // Error and its native subclasses.
  const errors = new Map();
  const errorPrototypes = new Set();
  function errorClass(name, parent) {
    const prototype = new JsObject(parent ? errors.get(parent).props.get('prototype').value : ObjectPrototype);
    prototype.builtin = true;
    const ctor = builtin(name, (self, args, node) => makeError(prototype, args, node), (args, node) => makeError(prototype, args, node), 1);
    ctor.props.set('prototype', dataProp(prototype, false, false, false));
    prototype.props.set('constructor', dataProp(ctor, true, false, true));
    prototype.props.set('name', dataProp(name, true, false, true));
    prototype.props.set('message', dataProp('', true, false, true));
    if (!parent) {
      method(prototype, 'toString', (self, args, node) => {
        if (!(self instanceof JsObject)) throwError(errors.get('TypeError'), 'Error.prototype.toString called on a non-object', node);
        const name = get(self, 'name', node);
        const message = get(self, 'message', node);
        const n = name === undefined ? 'Error' : toStr(name, node);
        const m = message === undefined ? '' : toStr(message, node);
        return !n ? m : !m ? n : `${n}: ${m}`;
      });
      // Node's stack capture records machine-specific paths: not deterministic.
      ctor.props.set('captureStackTrace', dataProp(builtin('captureStackTrace', (self, args, node) => {
        throw new Unsupported(node, 'Error.captureStackTrace records a machine-specific stack');
      }), true, false, true));
    }
    errors.set(name, ctor);
    errorPrototypes.add(prototype);
    hostPrototypes.set(prototype, globalThis[name].prototype);
    return ctor;
  }
  function makeError(prototype, args, node) {
    const error = new JsObject(prototype);
    if (args[0] !== undefined) error.props.set('message', dataProp(toStr(args[0], node), true, false, true));
    return error;
  }
  const ErrorCtor = errorClass('Error');
  for (const name of ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError']) errorClass(name, 'Error');
  const ErrorPrototype = ErrorCtor.props.get('prototype').value;

  // Function.prototype.call / apply
  method(FunctionPrototype, 'call', (self, args, node) => call(self, args[0], args.slice(1), node), 1);
  method(FunctionPrototype, 'apply', (self, args, node) => call(self, args[0], args[1] == null ? [] : listOf(args[1], node), node), 2);

  // Object
  // `Object()` and `new Object()` of nothing, `null` or `undefined` make a plain object, and of
  // an object return it; of a primitive they would make a wrapper object (unsupported).
  const toObject = ([value], node) => {
    if (value === undefined || value === null) return new JsObject(ObjectPrototype);
    if (isObject(value) || isCallable(value)) return value;
    throw new Unsupported(node, 'Object() of a primitive (a wrapper object) is unsupported at load time');
  };
  const ObjectCtor = builtin('Object', (self, args, node) => toObject(args, node), toObject, 1);
  ObjectCtor.props.set('prototype', dataProp(ObjectPrototype, false, false, false));
  ObjectPrototype.props.set('constructor', dataProp(ObjectCtor, true, false, true));
  const objectArg = (value, node, what) => {
    if (!(value instanceof JsObject)) {
      if (isPrimitive(value)) throwError(errors.get('TypeError'), `${what} called on non-object`, node);
      throw new Unsupported(node, `${what} of a built-in array or regular expression is unsupported at load time`);
    }
    return value;
  };
  const enumerableKeys = object => ownKeys(object).filter(key => typeof key === 'string' && object.props.get(key).enumerable);
  method(ObjectCtor, 'keys', (self, [object], node) => {
    if (Array.isArray(object)) return object.flatMap((_, index) => [String(index)]); // (holes are not keys)
    return enumerableKeys(objectArg(object, node, 'Object.keys'));
  }, 1);
  method(ObjectCtor, 'values', (self, [object], node) => enumerableKeys(objectArg(object, node, 'Object.values')).map(key => get(object, key, node)), 1);
  method(ObjectCtor, 'entries', (self, [object], node) => {
    const result = enumerableKeys(objectArg(object, node, 'Object.entries')).map(key => [key, get(object, key, node)]);
    for (const pair of result) mutatedArrays.add(pair);
    return result;
  }, 1);
  method(ObjectCtor, 'freeze', (self, [object], node) => {
    if (isPrimitive(object)) return object;
    objectArg(object, node, 'Object.freeze');
    if (object.builtin) throw new Unsupported(node, 'freezing a built-in object is unsupported');
    for (const prop of object.props.values()) {
      prop.configurable = false;
      if ('value' in prop) prop.writable = false;
    }
    object.extensible = false;
    return object;
  }, 1);
  method(ObjectCtor, 'isFrozen', (self, [object], node) => {
    if (isPrimitive(object)) return true;
    objectArg(object, node, 'Object.isFrozen');
    return !object.extensible && [...object.props.values()].every(prop => !prop.configurable && (!('value' in prop) || !prop.writable));
  }, 1);
  method(ObjectCtor, 'create', (self, [proto, properties], node) => {
    if (proto !== null && !(proto instanceof JsObject)) {
      if (isPrimitive(proto)) throwError(errors.get('TypeError'), 'Object prototype may only be an Object or null', node);
      throw new Unsupported(node, 'Object.create of a built-in array or regular expression');
    }
    const object = new JsObject(proto);
    if (properties !== undefined) defineProperties(object, properties, node);
    return object;
  }, 2);
  method(ObjectCtor, 'defineProperty', (self, [object, key, descriptor], node) => {
    objectArg(object, node, 'Object.defineProperty');
    defineProperty(object, propertyKey(key, node), descriptor, node);
    return object;
  }, 3);
  method(ObjectCtor, 'defineProperties', (self, [object, properties], node) => {
    objectArg(object, node, 'Object.defineProperties');
    defineProperties(object, properties, node);
    return object;
  }, 2);
  const descriptorObject = prop => {
    const descriptor = new JsObject(ObjectPrototype);
    if ('value' in prop) {
      descriptor.props.set('value', dataProp(prop.value));
      descriptor.props.set('writable', dataProp(prop.writable));
    } else {
      descriptor.props.set('get', dataProp(prop.get));
      descriptor.props.set('set', dataProp(prop.set));
    }
    descriptor.props.set('enumerable', dataProp(prop.enumerable));
    descriptor.props.set('configurable', dataProp(prop.configurable));
    return descriptor;
  };
  method(ObjectCtor, 'getOwnPropertyDescriptor', (self, [object, key], node) => {
    const prop = objectArg(object, node, 'Object.getOwnPropertyDescriptor').props.get(propertyKey(key, node));
    return prop && descriptorObject(prop);
  }, 2);
  method(ObjectCtor, 'getOwnPropertyDescriptors', (self, [object], node) => {
    objectArg(object, node, 'Object.getOwnPropertyDescriptors');
    const result = new JsObject(ObjectPrototype);
    for (const key of ownKeys(object)) result.props.set(key, dataProp(descriptorObject(object.props.get(key))));
    return result;
  }, 1);
  method(ObjectCtor, 'getPrototypeOf', (self, [object], node) => objectArg(object, node, 'Object.getPrototypeOf').proto, 1);
  method(ObjectCtor, 'assign', (self, [target, ...sources], node) => {
    objectArg(target, node, 'Object.assign');
    for (const source of sources) {
      if (source == null) continue;
      objectArg(source, node, 'Object.assign');
      for (const key of ownKeys(source)) {
        if (source.props.get(key).enumerable) set(target, key, get(source, key, node), node, true);
      }
    }
    return target;
  }, 2);
  method(ObjectPrototype, 'hasOwnProperty', (self, [key], node) => hasOwn(self, propertyKey(key, node), node), 1);

  // Array
  // `Array(n)` and `new Array(n)`: n holes (a RangeError unless n is a valid length);
  // `Array(a, b)` or of one non-number: those elements.
  const makeArray = (args, node) => {
    if (args.length === 1 && typeof args[0] === 'number') {
      if (args[0] !== args[0] >>> 0) throwError(errors.get('RangeError'), 'Invalid array length', node);
      return new Array(args[0]);
    }
    return [...args];
  };
  const ArrayCtor = builtin('Array', (self, args, node) => makeArray(args, node), makeArray, 1);
  ArrayCtor.props.set('prototype', dataProp(ArrayPrototype, false, false, false));
  method(ArrayCtor, 'isArray', (self, [value]) => Array.isArray(value), 1);
  const element = (list, index) => list[index];
  const callback = (fn, node) => {
    if (!isCallable(fn)) throwError(errors.get('TypeError'), 'callback is not a function', node);
    return fn;
  };
  const newArray = list => list;
  const arrayMethods = {
    slice: (list, [start, end]) => newArray(list.slice(start, end)),
    concat: (list, args, node) => {
      if (args.some(arg => arg instanceof JsObject)) throw new Unsupported(node, 'concat of an object');
      // (The host keeps holes, as JavaScript does.)
      return list.concat(...args);
    },
    join: (list, [separator], node) => list.map(item => item == null ? '' : toStr(item, node)).join(separator === undefined ? ',' : toStr(separator, node)),
    indexOf: (list, [value, from]) => list.indexOf(value, from),
    lastIndexOf: (list, args) => list.lastIndexOf(...args),
    includes: (list, [value, from]) => list.includes(value, from),
    map: (list, [fn, thisArg], node) => newArray(list.map((item, index) => call(callback(fn, node), thisArg, [item, index, list], node))),
    filter: (list, [fn, thisArg], node) => newArray(list.filter((item, index) => truthy(call(callback(fn, node), thisArg, [item, index, list], node)))),
    forEach: (list, [fn, thisArg], node) => {
      list.forEach((item, index) => call(callback(fn, node), thisArg, [item, index, list], node));
      return undefined;
    },
    some: (list, [fn, thisArg], node) => list.some((item, index) => truthy(call(callback(fn, node), thisArg, [item, index, list], node))),
    every: (list, [fn, thisArg], node) => list.every((item, index) => truthy(call(callback(fn, node), thisArg, [item, index, list], node))),
    find: (list, [fn, thisArg], node) => list.find((item, index) => truthy(call(callback(fn, node), thisArg, [item, index, list], node))),
    findIndex: (list, [fn, thisArg], node) => list.findIndex((item, index) => truthy(call(callback(fn, node), thisArg, [item, index, list], node))),
    reduce: (list, args, node) => {
      const fn = callback(args[0], node);
      if (args.length < 2 && !list.length) throwError(errors.get('TypeError'), 'Reduce of empty array with no initial value', node);
      return args.length < 2 ? list.reduce((acc, item, index) => call(fn, undefined, [acc, item, index, list], node))
        : list.reduce((acc, item, index) => call(fn, undefined, [acc, item, index, list], node), args[1]);
    },
  };
  const mutatingArrayMethods = {
    push: (list, args) => list.push(...args),
    pop: list => list.pop(),
    shift: list => list.shift(),
    unshift: (list, args) => list.unshift(...args),
    reverse: list => list.reverse(),
  };
  for (const [name, impl] of Object.entries(arrayMethods)) {
    method(ArrayPrototype, name, (self, args, node) => {
      for (const arg of args) if (typeof arg === 'number' && name === 'slice' && !Number.isFinite(arg) && !Number.isNaN(arg)) break;
      return impl(listOf(self, node), args, node);
    }, 1);
  }
  for (const [name, impl] of Object.entries(mutatingArrayMethods)) {
    method(ArrayPrototype, name, (self, args, node) => {
      if (!Array.isArray(self)) throw new Unsupported(node, `Array.prototype.${name} on a non-array`);
      guardWrite(self, node);
      mutatedArrays.add(self);
      return impl(self, args, node);
    }, 1);
  }

  // String
  const StringCtor = builtin('String', (self, args, node) => args.length ? (typeof args[0] === 'symbol' ? args[0].toString() : toStr(args[0], node)) : '', undefined, 1);
  StringCtor.props.set('prototype', dataProp(StringPrototype, false, false, false));
  method(StringCtor, 'fromCharCode', (self, args, node) => String.fromCharCode(...args.map(arg => toNum(arg, node))), 1);
  const STRING_METHODS = ['at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'lastIndexOf',
    'match', 'padEnd', 'padStart', 'repeat', 'replace', 'replaceAll', 'search', 'slice', 'split', 'startsWith', 'substring', 'substr',
    'toLowerCase', 'toUpperCase', 'trim', 'trimEnd', 'trimStart', 'normalize', 'localeCompare', 'toString', 'valueOf'];
  for (const name of STRING_METHODS) {
    method(StringPrototype, name, (self, args, node) => {
      if (typeof self !== 'string') throw new Unsupported(node, `String.prototype.${name} on a non-string`);
      if (name === 'localeCompare') throw new Unsupported(node, 'localeCompare depends on the host locale');
      const hostArgs = args.map(arg => {
        if (isPrimitive(arg) && typeof arg !== 'symbol') return arg;
        if (arg instanceof RegExp) {
          if (arg.global || arg.sticky) guardWrite(arg, node);
          return arg;
        }
        if (isCallable(arg) && (name === 'replace' || name === 'replaceAll')) {
          return (...matched) => {
            if (matched.some(part => typeof part === 'object' && part !== null)) {
              throw new Unsupported(node, 'replacement callbacks with named groups are unsupported at load time');
            }
            return toStr(call(arg, undefined, matched, node), node);
          };
        }
        throw new Unsupported(node, `String.prototype.${name} with an object argument`);
      });
      return hostCall(() => String.prototype[name].apply(self, hostArgs), node);
    }, 1);
  }

  // Number / Boolean
  const NumberCtor = builtin('Number', (self, args, node) => args.length ? toNum(args[0], node) : 0, undefined, 1);
  NumberCtor.props.set('prototype', dataProp(NumberPrototype, false, false, false));
  for (const name of ['isInteger', 'isFinite', 'isNaN', 'isSafeInteger', 'parseInt', 'parseFloat']) {
    method(NumberCtor, name, (self, args, node) => Number[name](...args.map(arg => {
      if (!isPrimitive(arg)) throw new Unsupported(node, `Number.${name} of an object`);
      return arg;
    })), 1);
  }
  for (const name of ['toString', 'toFixed', 'toPrecision', 'toExponential']) {
    method(NumberPrototype, name, (self, args, node) => {
      if (typeof self !== 'number' || !args.every(isPrimitive)) throw new Unsupported(node, `Number.prototype.${name}`);
      return hostCall(() => Number.prototype[name].apply(self, args), node);
    }, 1);
  }

  // RegExp: host regular expressions with the host's (modern Node) syntax support.
  const RegExpCtor = builtin('RegExp', (self, args, node) => makeRegExp(args, node), (args, node) => makeRegExp(args, node), 2);
  RegExpCtor.props.set('prototype', dataProp(RegExpPrototype, false, false, false));
  RegExpPrototype.props.set('constructor', dataProp(RegExpCtor, true, false, true));
  function makeRegExp([pattern, flags], node) {
    if (!(isPrimitive(pattern) || pattern instanceof RegExp) || !isPrimitive(flags) || typeof pattern === 'symbol') {
      throw new Unsupported(node, 'RegExp of an object');
    }
    return hostCall(() => new RegExp(pattern === undefined ? '' : pattern instanceof RegExp ? pattern : String(pattern),
      flags === undefined ? undefined : String(flags)), node);
  }
  for (const name of ['test', 'exec', 'toString']) {
    method(RegExpPrototype, name, (self, args, node) => {
      if (!(self instanceof RegExp) || !args.every(arg => isPrimitive(arg) && typeof arg !== 'symbol')) {
        throw new Unsupported(node, `RegExp.prototype.${name} with an object`);
      }
      if (self.global || self.sticky) guardWrite(self, node);
      const result = RegExp.prototype[name].apply(self, args);
      if (Array.isArray(result) && result.groups !== undefined) throw new Unsupported(node, 'named groups are unsupported at load time');
      return result;
    }, 1);
  }
  const REGEXP_FIELDS = ['source', 'flags', 'global', 'ignoreCase', 'multiline', 'sticky', 'unicode', 'unicodeSets', 'dotAll', 'hasIndices', 'lastIndex'];

  // Symbol
  const SymbolCtor = builtin('Symbol', (self, [description], node) => Symbol(description === undefined ? undefined : toStr(description, node)),
    (args, node) => throwError(errors.get('TypeError'), 'Symbol is not a constructor', node));
  SymbolCtor.props.set('iterator', dataProp(Symbol.iterator, false, false, false));
  // The global symbol registry is deterministic: `Symbol.for(key)` is the host's registered symbol.
  for (const name of ['asyncIterator', 'hasInstance', 'isConcatSpreadable', 'match', 'matchAll', 'replace', 'search', 'species', 'split',
    'toPrimitive', 'toStringTag', 'unscopables']) {
    SymbolCtor.props.set(name, dataProp(Symbol[name], false, false, false));
  }
  method(SymbolCtor, 'for', (self, [key], node) => Symbol.for(toStr(key, node)), 1);

  // JSON
  const JSONObject = new JsObject(ObjectPrototype);
  JSONObject.builtin = true;
  method(JSONObject, 'stringify', (self, [value], node) => {
    if (!isPrimitive(value)) throw new Unsupported(node, 'JSON.stringify of an object at load time');
    return JSON.stringify(value);
  }, 3);

  // Math: deterministic functions only (no `random`).
  const MathObject = new JsObject(ObjectPrototype);
  MathObject.builtin = true;
  for (const name of ['abs', 'ceil', 'floor', 'round', 'trunc', 'max', 'min', 'pow', 'sqrt', 'sign']) {
    method(MathObject, name, (self, args, node) => Math[name](...args.map(arg => toNum(arg, node))), 2);
  }

  // Boolean: the conversion only (a wrapper object from `new Boolean` is unsupported).
  const BooleanCtor = builtin('Boolean', (self, [value]) => truthy(value), undefined, 1);

  // Function: its prototype is readable; making a function from source text is `eval`.
  const compileSource = (_self, _args, node) => {
    throw new Unsupported(node, 'Function() compiles source text at run time (eval), which is unsupported');
  };
  const FunctionCtor = builtin('Function', compileSource, (args, node) => compileSource(undefined, args, node), 1);
  FunctionCtor.props.set('prototype', dataProp(FunctionPrototype, false, false, false));
  FunctionPrototype.props.set('constructor', dataProp(FunctionCtor, true, false, true));

  // Typed arrays and ArrayBuffer: host objects (see isBinary), one `JsHost` per host object so
  // identity holds (`a.buffer === a.buffer`). A typed array's prototype is its modelled
  // constructor's, an ArrayBuffer's ArrayBuffer.prototype; other host objects (a DataView, a Blob,
  // a Buffer) read only their primitive properties. `mutated` records a change after creation;
  // `frozen` (set where compiled code holds the array) forbids one.
  const hostWrappers = new WeakMap();
  function wrapHost(host) {
    if (hostWrappers.has(host)) return hostWrappers.get(host);
    const proto = isTypedArrayHost(host) ? typedCtors.get(host.constructor.name).prototype
      : host instanceof ArrayBuffer ? ArrayBufferPrototype : ObjectPrototype;
    const wrapper = new JsHost(proto, host);
    hostWrappers.set(host, wrapper);
    return wrapper;
  }
  // A host result as a load-time value.
  const fromHost = value => ArrayBuffer.isView(value) || value instanceof ArrayBuffer ? wrapHost(value) : value;
  // An argument handed to the host: a primitive, a host binary, or an array of primitives; a
  // callback's result is checked.
  const binaryArg = (value, node, what) => {
    if (isPrimitive(value)) return value;
    if (isBinary(value)) return value.host;
    if (Array.isArray(value)) {
      if (!value.every(isPrimitive)) throw new Unsupported(node, `${what} of an array holding objects is unsupported at load time`);
      return value;
    }
    throw new Unsupported(node, `${what} of an object is unsupported at load time`);
  };
  const TypedArrayPrototype = new JsObject(ObjectPrototype);
  TypedArrayPrototype.builtin = true;
  const hostTypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
  hostPrototypes.set(TypedArrayPrototype, hostTypedArrayPrototype);
  // Callback results: a predicate's truth value, a mapped element or comparison (converted to a
  // number by the host: primitives only), or any value (forEach, reduce).
  const CALLBACKS = { every: 'test', some: 'test', filter: 'test', find: 'test', findIndex: 'test', findLast: 'test',
    findLastIndex: 'test', map: 'number', sort: 'number', toSorted: 'number', forEach: 'any', reduce: 'any', reduceRight: 'any' };
  const hostCallback = (fn, kind, node) => {
    if (!isCallable(fn)) {
      if (kind === 'number' && fn === undefined) return undefined; // (sort with the default order)
      throwError(errors.get('TypeError'), 'callback is not a function', node);
    }
    return function (...args) {
      const result = call(fn, this, args.map(fromHost), node);
      if (kind === 'test') return truthy(result);
      if (kind === 'number' && !isPrimitive(result)) throw new Unsupported(node, 'a typed array callback returning an object is unsupported at load time');
      return result;
    };
  };
  const TYPED_ARRAY_GETTERS = ['length', 'byteLength', 'byteOffset', 'buffer'];
  // Methods that change the receiver's elements.
  const TYPED_ARRAY_WRITERS = ['set', 'fill', 'sort', 'reverse', 'copyWithin'];
  // Host constructors the evaluator models: the value `hostValue` gives for each.
  const modeledHosts = new Map();
  for (const name of Object.getOwnPropertyNames(hostTypedArrayPrototype)) {
    const hostMethod = Object.getOwnPropertyDescriptor(hostTypedArrayPrototype, name).value;
    if (name === 'constructor' || typeof hostMethod !== 'function') continue;
    if (['entries', 'keys', 'values', 'toLocaleString'].includes(name)) continue; // iterators, host locale
    method(TypedArrayPrototype, name, (self, args, node) => {
      if (!isTypedArray(self)) throwError(errors.get('TypeError'), 'this is not a typed array', node);
      if (TYPED_ARRAY_WRITERS.includes(name)) {
        if (self.frozen) throw new Unsupported(node, 'changing a typed array compiled code holds');
        self.mutated = true;
      }
      const hostArgs = args.map((arg, index) => index === 0 && CALLBACKS[name] ? hostCallback(arg, CALLBACKS[name], node)
        : name === 'set' && index === 0 ? binaryArg(arg, node, 'TypedArray.prototype.set')
          : isPrimitive(arg) ? arg : CALLBACKS[name] && index === 1 ? arg : binaryArg(arg, node, `TypedArray.prototype.${name}`));
      const result = hostCall(() => hostMethod.apply(self.host, hostArgs), node);
      if (Array.isArray(result)) mutatedArrays.add(result);
      if (name === 'subarray') sharedBuffers.add(result.buffer); // a window over the receiver's buffer
      return fromHost(result);
    }, hostMethod.length);
  }
  const typedCtors = new Map();
  for (const name of TYPED_ARRAY_NAMES) {
    const host = globalThis[name];
    const prototype = new JsObject(TypedArrayPrototype);
    prototype.builtin = true;
    hostPrototypes.set(prototype, host.prototype);
    const make = (args, node) => {
      const [source, ...rest] = args;
      let hostSource;
      if (source instanceof JsHost && source.host instanceof ArrayBuffer) {
        sharedBuffers.add(source.host);
        if (!rest.every(isPrimitive)) throw new Unsupported(node, `${name} offsets must be primitives at load time`);
        hostSource = source.host;
      } else if (source instanceof JsObject && !isBinary(source)) {
        throw new Unsupported(node, `${name} of an object (an array-like or iterable) is unsupported at load time`);
      } else hostSource = binaryArg(source, node, name);
      return wrapHost(hostCall(() => new host(hostSource, ...rest), node));
    };
    const ctor = builtin(name, (self, args, node) => throwError(errors.get('TypeError'), `Constructor ${name} requires 'new'`, node), make, 3);
    ctor.props.set('prototype', dataProp(prototype, false, false, false));
    ctor.props.set('BYTES_PER_ELEMENT', dataProp(host.BYTES_PER_ELEMENT, false, false, false));
    prototype.props.set('constructor', dataProp(ctor, true, false, true));
    prototype.props.set('BYTES_PER_ELEMENT', dataProp(host.BYTES_PER_ELEMENT, false, false, false));
    method(ctor, 'of', (self, args, node) => wrapHost(hostCall(() => host.of(...args.map(arg => binaryArg(arg, node, `${name}.of`))), node)));
    method(ctor, 'from', (self, [source, mapFn, thisArg], node) => {
      const hostSource = binaryArg(source, node, `${name}.from`);
      const mapper = mapFn === undefined ? undefined : hostCallback(mapFn, 'number', node);
      return wrapHost(hostCall(() => host.from(hostSource, mapper, thisArg), node));
    }, 1);
    ctor.builtin = true;
    // Members it does not model are opaque host values (see lookup); instances are host objects.
    ctor.opaque = host;
    ctor.modeled = true;
    modeledHosts.set(host, ctor);
    typedCtors.set(name, { ctor, host, prototype });
  }
  const ArrayBufferPrototype = new JsObject(ObjectPrototype);
  ArrayBufferPrototype.builtin = true;
  hostPrototypes.set(ArrayBufferPrototype, ArrayBuffer.prototype);
  const makeBuffer = ([length, options], node) => {
    if (options !== undefined) throw new Unsupported(node, 'resizable ArrayBuffers are unsupported at load time');
    if (!isPrimitive(length)) throw new Unsupported(node, 'ArrayBuffer of an object is unsupported at load time');
    return wrapHost(hostCall(() => new ArrayBuffer(length), node));
  };
  const ArrayBufferCtor = builtin('ArrayBuffer', (self, args, node) => throwError(errors.get('TypeError'), "Constructor ArrayBuffer requires 'new'", node), makeBuffer, 1);
  ArrayBufferCtor.props.set('prototype', dataProp(ArrayBufferPrototype, false, false, false));
  ArrayBufferPrototype.props.set('constructor', dataProp(ArrayBufferCtor, true, false, true));
  method(ArrayBufferCtor, 'isView', (self, [value]) => value instanceof JsHost && ArrayBuffer.isView(value.host), 1);
  method(ArrayBufferPrototype, 'slice', (self, args, node) => {
    if (!isBinary(self) || isTypedArray(self)) throwError(errors.get('TypeError'), 'this is not an ArrayBuffer', node);
    if (!args.every(isPrimitive)) throw new Unsupported(node, 'ArrayBuffer.prototype.slice of an object');
    return wrapHost(hostCall(() => ArrayBuffer.prototype.slice.apply(self.host, args), node));
  }, 2);
  ArrayBufferCtor.builtin = true;
  ArrayBufferCtor.opaque = ArrayBuffer;
  ArrayBufferCtor.modeled = true;
  modeledHosts.set(ArrayBuffer, ArrayBufferCtor);

  // TextEncoder and TextDecoder: objects holding a host codec (`codec`) and the arguments that
  // made it (`codecArgs`), so a module constant can be made again. Streaming decodes would leave
  // state in the decoder; only an empty streaming chunk (which leaves none) is evaluated.
  const codecClass = (name, host, construct, methods) => {
    const prototype = new JsObject(ObjectPrototype);
    prototype.builtin = true;
    hostPrototypes.set(prototype, host.prototype);
    const ctor = builtin(name, (self, args, node) => throwError(errors.get('TypeError'), `Class constructor ${name} cannot be invoked without 'new'`, node),
      (args, node) => {
        const object = new JsObject(prototype);
        object.builtin = true;
        object.extensible = false;
        object.codec = construct(args, node);
        object.codecArgs = args;
        return object;
      }, 0);
    ctor.props.set('prototype', dataProp(prototype, false, false, false));
    prototype.props.set('constructor', dataProp(ctor, true, false, true));
    const codecOf = (self, node) => {
      if (!(self instanceof JsObject) || !(self.codec instanceof host)) throwError(errors.get('TypeError'), `Illegal invocation of ${name}`, node);
      return self.codec;
    };
    for (const field of Object.getOwnPropertyNames(host.prototype)) {
      const descriptor = Object.getOwnPropertyDescriptor(host.prototype, field);
      if (descriptor.get) {
        prototype.props.set(field, { get: builtin(`get ${field}`, (self, args, node) => codecOf(self, node)[field]), set: undefined, enumerable: true, configurable: true });
      }
    }
    for (const [field, impl] of Object.entries(methods)) method(prototype, field, (self, args, node) => impl(codecOf(self, node), args, node), 1);
    ctor.builtin = true;
    hostPrototypes.set(ctor, host);
    modeledHosts.set(host, ctor);
    return ctor;
  };
  const TextEncoderCtor = codecClass('TextEncoder', TextEncoder, () => new TextEncoder(), {
    encode: (codec, [input], node) => {
      if (!isPrimitive(input) && input !== undefined) throw new Unsupported(node, 'TextEncoder.encode of an object');
      return wrapHost(codec.encode(input === undefined ? undefined : toStr(input, node)));
    },
  });
  const optionsOf = (options, names, node) => {
    if (options === undefined || options === null) return {};
    if (!(options instanceof JsObject)) throw new Unsupported(node, 'codec options must be an object');
    return Object.fromEntries(names.map(name => [name, get(options, name, node)]).filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, truthy(value)]));
  };
  const TextDecoderCtor = codecClass('TextDecoder', TextDecoder, ([label, options], node) => {
    if (!isPrimitive(label)) throw new Unsupported(node, 'a TextDecoder label must be a primitive');
    return hostCall(() => new TextDecoder(label === undefined ? undefined : toStr(label, node), optionsOf(options, ['fatal', 'ignoreBOM'], node)), node);
  }, {
    decode: (codec, [input, options], node) => {
      if (input !== undefined && !isBinary(input)) throw new Unsupported(node, 'TextDecoder.decode of a value that is not a buffer or typed array');
      const settings = optionsOf(options, ['stream'], node);
      if (settings.stream && input !== undefined && input.byteLength) throw new Unsupported(node, 'streaming TextDecoder.decode is unsupported at load time');
      return hostCall(() => codec.decode(input?.host, settings), node);
    },
  });

  // Date: deterministic UTC/timestamp operations only. Current-clock (`Date()`, `new Date()`,
  // `Date.now()`) and local-timezone operations (`new Date(y, m, ...)`, unzoned date-time strings,
  // legacy date strings, `getFullYear`, `toString`, `toLocaleString`, ...) fail closed.
  const makeDate = hostDate => {
    const object = new JsObject(DatePrototype);
    object.builtin = true;
    object.extensible = false;
    object.date = hostDate;
    return object;
  };
  const dateOf = (self, node) => {
    if (!isDate(self)) throwError(errors.get('TypeError'), 'this is not a Date object.', node);
    return self.date;
  };
  const dateNumberArg = (arg, node) => {
    if (typeof arg === 'bigint') throwError(errors.get('TypeError'), 'Cannot convert a BigInt value to a number', node);
    return toNum(arg, node);
  };
  const parseDeterministicIso = (value, node, what) => {
    const text = toStr(value, node);
    if (!DETERMINISTIC_ISO_DATE.test(text)) {
      throw new Unsupported(node, `${what} only supports ISO calendar dates (YYYY-MM-DD) and explicitly zoned ISO timestamps at load time`);
    }
    return Date.parse(text);
  };
  const constructDate = (args, node) => {
    if (args.length === 0) throw new Unsupported(node, 'new Date() without arguments is non-deterministic at load time');
    if (args.length > 1) throw new Unsupported(node, 'new Date(year, month, ...) depends on the host time zone and is unsupported at load time');
    const arg = args[0];
    if (isDate(arg)) return makeDate(new Date(arg.date.getTime()));
    if (typeof arg === 'string') return makeDate(new Date(parseDeterministicIso(arg, node, 'new Date()')));
    if (isPrimitive(arg)) return makeDate(new Date(dateNumberArg(arg, node)));
    throw new Unsupported(node, 'new Date() of an object is unsupported at load time');
  };
  const DateCtor = builtin('Date', (_self, _args, node) => {
    throw new Unsupported(node, 'Date() without new is non-deterministic at load time');
  }, constructDate, 7);
  DateCtor.props.set('prototype', dataProp(DatePrototype, false, false, false));
  DatePrototype.props.set('constructor', dataProp(DateCtor, true, false, true));
  method(DateCtor, 'UTC', (_self, args, node) => Date.UTC(...args.slice(0, 7).map(arg => dateNumberArg(arg, node))), 7);
  method(DateCtor, 'parse', (_self, [value], node) => parseDeterministicIso(value, node, 'Date.parse()'), 1);
  method(DateCtor, 'now', (_self, _args, node) => {
    throw new Unsupported(node, 'Date.now() is non-deterministic at load time');
  }, 0);
  for (const name of ['getTime', 'valueOf', 'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay',
    'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds', 'toUTCString']) {
    method(DatePrototype, name, (self, _args, node) => Date.prototype[name].call(dateOf(self, node)), 0);
  }
  DatePrototype.props.set('toGMTString', dataProp(DatePrototype.props.get('toUTCString').value, true, false, true));
  method(DatePrototype, 'toISOString', (self, _args, node) => hostCall(() => dateOf(self, node).toISOString(), node), 0);
  method(DatePrototype, 'toJSON', (self, _args, node) => hostCall(() => dateOf(self, node).toJSON(), node), 1);
  for (const [name, arity] of [['setTime', 1], ['setUTCFullYear', 3], ['setUTCMonth', 2], ['setUTCDate', 1],
    ['setUTCHours', 4], ['setUTCMinutes', 3], ['setUTCSeconds', 2], ['setUTCMilliseconds', 1]]) {
    method(DatePrototype, name, (self, args, node) => {
      const date = dateOf(self, node);
      guardWrite(self, node);
      return Date.prototype[name].apply(date, args.slice(0, arity).map(arg => dateNumberArg(arg, node)));
    }, arity);
  }
  modeledHosts.set(Date, DateCtor);

  for (const [ctor, host] of [[ObjectCtor, Object], [ArrayCtor, Array], [StringCtor, String], [NumberCtor, Number], [RegExpCtor, RegExp],
    [DateCtor, Date], [BooleanCtor, Boolean], [FunctionCtor, Function],
    [SymbolCtor, Symbol], [JSONObject, JSON], [MathObject, Math], ...[...errors].map(([name, ctor]) => [ctor, globalThis[name]])]) {
    ctor.builtin = true;
    hostPrototypes.set(ctor, host);
  }
  const globals = new Map([
    ['Object', ObjectCtor], ['Array', ArrayCtor], ['String', StringCtor], ['Number', NumberCtor], ['RegExp', RegExpCtor], ['Date', DateCtor],
    ['Boolean', BooleanCtor], ['Function', FunctionCtor], ['Symbol', SymbolCtor], ['JSON', JSONObject], ['Math', MathObject], ['undefined', undefined], ['NaN', NaN], ['Infinity', Infinity],
    ['ArrayBuffer', ArrayBufferCtor], ['TextEncoder', TextEncoderCtor], ['TextDecoder', TextDecoderCtor],
    ...[...typedCtors].map(([name, { ctor }]) => [name, ctor]),
    ...errors,
  ]);

  // ---- Node.js host ----
  const hostNames = new Map([[Object.prototype, 'Object.prototype'], [Function.prototype, 'Function.prototype'],
    [Array.prototype, 'Array.prototype'], [String.prototype, 'String.prototype'], [Number.prototype, 'Number.prototype'],
    [RegExp.prototype, 'RegExp.prototype'], [Date.prototype, 'Date.prototype'], ...['Object', 'Function', 'Array', 'String', 'Number', 'Boolean', 'RegExp', 'Date', 'Symbol', 'JSON',
      'Math', 'Error'].map(name => [globalThis[name], name])]);
  // A member of a host object, through its prototype chain, without running accessors:
  // { value } or { get, set }, or undefined.
  function hostMember(object, key) {
    for (let current = object; current !== null && current !== undefined; current = Object.getPrototypeOf(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor) return descriptor;
    }
    return undefined;
  }
  // Host functions the evaluator does not model, one opaque value per name (identity is kept).
  const hostValues = new Map();
  function hostValue(name, host) {
    // One value per host object, whatever name reaches it (`require('buffer').Buffer === Buffer`).
    if (modeledHosts.has(host)) return modeledHosts.get(host);
    if (hostValues.has(host)) return hostValues.get(host);
    const unavailable = (_self, _args, at) => {
      throw new Unsupported(at, `the host function ${name} cannot run at load time`);
    };
    const hostConstruct = HOST_CONSTRUCTORS.has(host) ? (args, at) => {
      const hostArgs = args.map(arg => hostArgument(arg, at));
      return wrapHost(hostCall(() => new host(...hostArgs), at));
    } : (args, at) => unavailable(undefined, args, at);
    const hostFunction = HOST_FUNCTIONS.has(host) ? (self, args, at) => {
      const result = hostCall(() => host.apply(self?.opaque, args.map(arg => hostArgument(arg, at))), at);
      if (isPrimitive(result) && typeof result !== 'symbol') return result;
      if (HOST_RESULTS.some(type => result instanceof type)) return wrapHost(result);
      throw new Unsupported(at, `the result of ${name} is unsupported at load time`);
    } : unavailable;
    let fn;
    if (typeof host === 'function') fn = builtin(name, hostFunction, hostConstruct);
    else {
      fn = new JsObject(ObjectPrototype);
      fn.builtin = true;
      fn.name = name;
    }
    fn.opaque = host;
    fn.hostGlobal = name;
    fn.extensible = false;
    hostValues.set(host, fn);
    return fn;
  }
  // An argument of a host constructor: a primitive, a host object, or an array or plain data
  // object of those.
  function hostArgument(value, node) {
    if (isPrimitive(value) && typeof value !== 'symbol') return value;
    if (value instanceof JsHost) return value.host;
    if (Array.isArray(value)) return value.map(item => hostArgument(item, node));
    if (value instanceof JsObject && !isCallable(value) && value.proto === ObjectPrototype) {
      const object = {};
      for (const key of ownKeys(value)) {
        const prop = value.props.get(key);
        if (typeof key === 'symbol' || !('value' in prop)) throw new Unsupported(node, 'a host constructor argument with an accessor or symbol key');
        if (prop.enumerable) object[key] = hostArgument(prop.value, node);
      }
      return object;
    }
    throw new Unsupported(node, 'this argument of a host constructor is unsupported at load time');
  }
  // `process`: the compiled program runs on Node.js ${NODE_VERSION}. Its version is known;
  // `process.env`, `argv`, `platform` and the rest are state of the machine the program runs
  // on, which load-time code cannot read (see processObject in get). `nextTick` is an opaque
  // host function.
  const processObject = new JsObject(ObjectPrototype);
  processObject.builtin = true;
  processObject.extensible = false;
  processObject.props.set('version', dataProp(NODE_VERSION, true, true, true));
  const versionsObject = new JsObject(ObjectPrototype);
  versionsObject.builtin = true;
  versionsObject.extensible = false;
  versionsObject.props.set('node', dataProp(NODE_VERSION.slice(1), false, true, false));
  processObject.props.set('versions', dataProp(versionsObject, true, true, true));
  processObject.props.set('nextTick', dataProp(hostValue('process.nextTick', process.nextTick), true, true, true));
  processObject.hostGlobal = 'process';
  // `process.env`: the environment of the machine the program runs on. Load-time code reads
  // each variable as unset, and the reads are recorded (`environment`): the compiled program
  // checks at start that they are unset, failing otherwise. Enumerating or writing it fails.
  const environment = [];
  // The statement (or called function) being evaluated, if any.
  let evaluating;
  class EnvironmentProps extends Map {
    // Outside evaluation (the model reading the heap) it has no keys: no value read from it
    // is compiled.
    keys() {
      if (!evaluating) return super.keys();
      throw new Unsupported(evaluating, 'enumerating process.env at load time is unsupported (its variables are those of the machine the program runs on)');
    }
    entries() { return this.keys(); }
    values() { return this.keys(); }
    forEach() { return this.keys(); }
    [Symbol.iterator]() { return this.keys(); }
    // Any other way of reading a variable (a property descriptor, ...) reads it as unset too.
    get(key) {
      if (typeof key === 'string' && evaluating) readEnvironment(key, evaluating);
      return undefined;
    }
    has(key) {
      return this.get(key) !== undefined;
    }
    set() { throw new Unsupported(evaluating, 'writing process.env at load time is unsupported'); }
  }
  const envObject = new JsObject(ObjectPrototype);
  envObject.builtin = true;
  envObject.props = new EnvironmentProps();
  processObject.props.set('env', dataProp(envObject, true, true, true));
  function readEnvironment(key, node) {
    environment.push({ name: key, node });
  }
  // `global` and `globalThis`: the global object, whose properties are the global bindings.
  const globalObject = new JsObject(ObjectPrototype);
  globalObject.builtin = true;
  globalObject.extensible = false;
  globalObject.globalObject = true;

  // ---- Conversions ----
  function hostCall(fn, node) {
    try {
      return fn();
    } catch (error) {
      if (error instanceof Unsupported || error instanceof Thrown) throw error;
      const ctor = errors.get(error?.name) ?? ErrorCtor;
      throw new Thrown(construct(ctor, [String(error?.message ?? error)], node), node);
    }
  }
  function toStr(value, node) {
    if (typeof value === 'symbol') throwError(errors.get('TypeError'), 'Cannot convert a Symbol value to a string', node);
    if (isPrimitive(value) || value instanceof RegExp) return String(value);
    if (Array.isArray(value)) return arrayMethods.join(value, [], node);
    if (isBinary(value)) return String(value.host); // (built-in join or tag: no package code runs)
    throw new Unsupported(node, 'converting an object to a string at load time');
  }
  function toNum(value, node) {
    if (typeof value === 'symbol') throwError(errors.get('TypeError'), 'Cannot convert a Symbol value to a number', node);
    if (isPrimitive(value)) return Number(value);
    if (isBinary(value)) return Number(String(value.host));
    if (isDate(value)) return value.date.getTime();
    throw new Unsupported(node, 'converting an object to a number at load time');
  }
  const truthy = value => isObject(value) || isCallable(value) ? true : Boolean(value);
  function propertyKey(value, node) {
    if (typeof value === 'symbol') return value;
    if (isPrimitive(value)) return String(value);
    throw new Unsupported(node, 'an object as a property key');
  }
  function typeOfValue(value) {
    if (isCallable(value)) return 'function';
    if (isObject(value) || value === null) return 'object';
    return typeof value;
  }
  // An array-like as a list (arrays, `arguments`).
  function listOf(value, node) {
    if (Array.isArray(value)) return value;
    if (isTypedArray(value)) return Array.from(value.host);
    if (value instanceof JsObject) {
      const length = toNum(get(value, 'length', node), node);
      return Array.from({ length }, (_, index) => get(value, String(index), node));
    }
    if (typeof value === 'string') return [...value].length === value.length ? value.split('') : Array.from({ length: value.length }, (_, i) => value[i]);
    throwError(errors.get('TypeError'), 'not an array-like value', node);
  }

  // ---- Properties ----
  function lookup(object, key) {
    for (let current = object; current; current = current.proto) {
      const prop = current.props.get(key);
      if (prop) return { prop, holder: current };
      const host = hostPrototypes.get(current);
      if (current.opaque) {
        // A host global the evaluator does not model: a member the host has is opaque too (a
        // function) or a primitive constant; one it lacks reads `undefined`.
        const member = typeof key === 'symbol' ? undefined : hostMember(current.opaque, key);
        if (!member) return undefined;
        if (typeof member.value === 'function') return { prop: dataProp(hostValue(`${current.name}.${key}`, member.value)), holder: current, host: true };
        if ('value' in member && isPrimitive(member.value) && typeof member.value !== 'symbol') return { prop: dataProp(member.value), holder: current, host: true };
        return { unsupported: true };
      }
      if (host && Object.hasOwn(host, key) && key !== '__proto__') {
        // A method of a built-in prototype the evaluator does not model (`{}.toString`) is an
        // opaque host function: it can be stored, and calling it fails closed.
        const member = Object.getOwnPropertyDescriptor(host, key);
        if (typeof member.value === 'function' && current.builtin && !errorPrototypes.has(current)) {
          return { prop: dataProp(hostValue(`${hostNames.get(host) ?? '?'}.${String(key)}`, member.value)), holder: current, host: true };
        }
        return { unsupported: true };
      }
      if (current === ObjectPrototype && key === '__proto__') return { unsupported: true };
      // Node gives every error an own, machine-specific `stack`.
      if (key === 'stack' && errorPrototypes.has(current)) return { unsupported: true };
    }
    return undefined;
  }
  function get(base, key, node) {
    if (++steps > STEP_BUDGET) throw new Unsupported(node, 'load-time evaluation exceeds its step budget');
    if (folding && base !== null && typeof base === 'object' && folding.preexisting.has(base)) folding.reads.push({ object: base, key: String(key) });
    if (base === undefined || base === null) throwError(errors.get('TypeError'), `Cannot read properties of ${base} (reading '${String(key)}')`, node);
    if (typeof base === 'string') {
      if (key === 'length') return base.length;
      const index = arrayIndex(key);
      if (index !== undefined) return base[index];
      return getFrom(StringPrototype, key, base, node);
    }
    if (typeof base === 'number' || typeof base === 'boolean' || typeof base === 'bigint') {
      return getFrom(typeof base === 'number' ? NumberPrototype : ObjectPrototype, key, base, node);
    }
    if (typeof base === 'symbol') {
      if (key === 'description') return base.description;
      throw new Unsupported(node, 'symbol members are unsupported at load time');
    }
    if (Array.isArray(base)) {
      if (key === 'length') return base.length;
      const index = arrayIndex(key);
      if (index !== undefined) {
        // A hole reads through the prototype chain, where no built-in has index properties.
        if (index < base.length && !(index in base)) return undefined;
        return base[index];
      }
      if (typeof key === 'string' && Object.hasOwn(base, key)) return base[key]; // exec results: index, input, groups
      return getFrom(ArrayPrototype, key, base, node);
    }
    if (base instanceof RegExp) {
      if (REGEXP_FIELDS.includes(key)) return base[key];
      return getFrom(RegExpPrototype, key, base, node);
    }
    if (base instanceof JsHost) {
      if (isTypedArray(base)) {
        // A numeric key is an element (or undefined), never a prototype member.
        if (typeof key === 'string' && (canonicalNumeric(key) || key === '-0')) return base.host[key];
        if (key === 'buffer') {
          sharedBuffers.add(base.host.buffer);
          return wrapHost(base.host.buffer);
        }
        if (TYPED_ARRAY_GETTERS.includes(key)) return base.host[key];
        return getFrom(base.proto, key, base, node);
      }
      if (base.host instanceof ArrayBuffer) {
        if (key === 'byteLength') return base.host.byteLength;
        return getFrom(base.proto, key, base, node);
      }
      // Another host object (a DataView, a Blob, a Buffer): its primitive properties.
      const value = typeof key === 'symbol' ? undefined : base.host[key];
      if (isPrimitive(value) && typeof value !== 'symbol') return value;
      throw new Unsupported(node, `the member ${String(key)} of a host ${Object.prototype.toString.call(base.host).slice(8, -1)} is unsupported at load time`);
    }
    if (base === envObject && typeof key === 'string') {
      readEnvironment(key, node);
      return getFrom(ObjectPrototype, key, base, node);
    }
    if (base === processObject && typeof key === 'string' && !base.props.has(key) && key in process) {
      throw new Unsupported(node, `process.${key} is state of the machine the program runs on: initialization that reads it runs at run time, which compiled packages do not support yet`);
    }
    if (base === globalObject && typeof key === 'string') {
      const binding = globalScope.vars.get(key);
      if (binding) return binding.value;
      if (!hostGlobal(key)) return undefined;
      return lookupName(key, node, globalScope).value;
    }
    return getFrom(base, key, base, node);
  }
  function getFrom(object, key, receiver, node) {
    const found = lookup(object, key);
    if (!found) return undefined;
    if (found.unsupported) throw new Unsupported(node, `the built-in member ${String(key)} is unsupported at load time`);
    const { prop } = found;
    if ('value' in prop) return prop.value;
    return prop.get === undefined ? undefined : call(prop.get, receiver, [], node);
  }
  function hasOwn(object, key, node) {
    if (object === envObject && typeof key === 'string') {
      readEnvironment(key, node);
      return false;
    }
    if (Array.isArray(object)) return key === 'length' || (arrayIndex(key) !== undefined && arrayIndex(key) < object.length);
    if (typeof object === 'string') return key === 'length' || (arrayIndex(key) !== undefined && arrayIndex(key) < object.length);
    if (isTypedArray(object)) return typeof key === 'string' && (canonicalNumeric(key) || key === '-0') && key in object.host;
    if (object instanceof JsHost) return false;
    if (object instanceof JsObject) return object.props.has(key);
    if (object == null) throwError(errors.get('TypeError'), 'Cannot convert undefined or null to object', node);
    throw new Unsupported(node, 'hasOwnProperty of this value is unsupported at load time');
  }
  function has(object, key, node) {
    if (object === envObject && typeof key === 'string') readEnvironment(key, node);
    if (Array.isArray(object)) {
      if (key === 'length' || (arrayIndex(key) !== undefined && arrayIndex(key) < object.length)) return true;
      return has(ArrayPrototype, key, node);
    }
    if (isTypedArray(object)) {
      if (typeof key === 'string' && (canonicalNumeric(key) || key === '-0')) return key in object.host;
      if (TYPED_ARRAY_GETTERS.includes(key)) return true;
      return has(object.proto, key, node);
    }
    if (isBinary(object)) return key === 'byteLength' || has(object.proto, key, node);
    if (!(object instanceof JsObject)) {
      if (isPrimitive(object)) throwError(errors.get('TypeError'), "Cannot use 'in' operator on a primitive", node);
      throw new Unsupported(node, "'in' on this value is unsupported at load time");
    }
    const found = lookup(object, key);
    if (found?.unsupported) throw new Unsupported(node, `the built-in member ${String(key)} is unsupported at load time`);
    return found !== undefined;
  }
  let site;
  // Compile-time evaluation of run-time code (see `fold`): it may read the load-time heap but
  // never change it, and it records what it read.
  let folding;
  function guardWrite(object, node) {
    if (folding && folding.preexisting.has(object)) throw new Unsupported(node, 'the evaluation changes load-time state');
  }
  function set(base, key, value, node, strict) {
    if (++steps > STEP_BUDGET) throw new Unsupported(node, 'load-time evaluation exceeds its step budget');
    if (base === envObject) throw new Unsupported(node, 'writing process.env at load time is unsupported');
    if (base !== null && typeof base === 'object') guardWrite(base, node);
    if (base === undefined || base === null) throwError(errors.get('TypeError'), `Cannot set properties of ${base}`, node);
    if (isPrimitive(base)) {
      if (strict) throwError(errors.get('TypeError'), `Cannot create property '${String(key)}' on ${typeof base}`, node);
      return;
    }
    if (Array.isArray(base)) {
      const index = arrayIndex(key);
      // A write past the end leaves holes, as in JavaScript (`table[3] = f` on an empty array).
      if (index === undefined) throw new Unsupported(node, 'only element writes of an array are supported at load time');
      base[index] = value;
      mutatedArrays.add(base);
      return;
    }
    if (base instanceof RegExp) {
      if (key !== 'lastIndex') throw new Unsupported(node, 'properties of a regular expression are unsupported at load time');
      base.lastIndex = value;
      return;
    }
    if (base instanceof JsHost && ArrayBuffer.isView(base.host) && !(base.host instanceof DataView)) {
      // An element write of a typed array (a table filled at load time) converts the value as
      // the array stores it; one outside the array is ignored. Other properties would be
      // expandos (or failed writes of getters).
      if (typeof key !== 'string' || !(canonicalNumeric(key) || key === '-0')) {
        throw new Unsupported(node, 'only element writes of a typed array are supported at load time');
      }
      if (!isPrimitive(value)) throw new Unsupported(node, 'writing an object into a typed array is unsupported at load time');
      if (base.frozen) throw new Unsupported(node, 'changing a typed array compiled code holds');
      hostCall(() => { base.host[key] = value; }, node);
      base.mutated = true;
      return;
    }
    if (base instanceof JsHost && base.host instanceof ArrayBuffer) throw new Unsupported(node, 'properties of an ArrayBuffer are unsupported at load time');
    if (base.builtin) throw new Unsupported(node, `changing the built-in object member ${String(key)} at load time is unsupported`);
    let found = lookup(base, key);
    // Built-in prototype members are writable data properties (`__proto__` aside): assignment
    // creates an own property that shadows them.
    if (found?.unsupported || found?.host) {
      if (key === '__proto__') throw new Unsupported(node, 'assignment to __proto__ is unsupported');
      found = undefined;
    }
    const prop = found?.prop;
    if (prop && !('value' in prop)) {
      if (prop.set === undefined) {
        if (strict) throwError(errors.get('TypeError'), `Cannot set property ${String(key)} which has only a getter`, node);
        return;
      }
      call(prop.set, base, [value], node);
      return;
    }
    if (prop && !prop.writable) {
      if (strict) throwError(errors.get('TypeError'), `Cannot assign to read only property '${String(key)}' of object`, node);
      return;
    }
    if (found && found.holder === base) {
      prop.value = value;
      prop.site = site;
    } else {
      if (!base.extensible) {
        if (strict) throwError(errors.get('TypeError'), `Cannot add property ${String(key)}, object is not extensible`, node);
        return;
      }
      base.props.set(key, { ...dataProp(value), site });
    }
    base.mutated = true;
  }
  function defineProperty(object, key, descriptor, node) {
    guardWrite(object, node);
    if (!(descriptor instanceof JsObject)) throwError(errors.get('TypeError'), 'Property description must be an object', node);
    if (object.builtin) throw new Unsupported(node, 'defining a member of a built-in object is unsupported');
    const field = name => has(descriptor, name, node) ? { value: get(descriptor, name, node) } : undefined;
    const value = field('value');
    const writable = field('writable');
    const getter = field('get');
    const setter = field('set');
    const enumerable = field('enumerable');
    const configurable = field('configurable');
    for (const accessor of [getter, setter]) {
      if (accessor && accessor.value !== undefined && !isCallable(accessor.value)) {
        throwError(errors.get('TypeError'), 'Getter or setter must be a function', node);
      }
    }
    if ((getter || setter) && (value || writable)) throwError(errors.get('TypeError'), 'Invalid property descriptor', node);
    const existing = object.props.get(key);
    if (existing) {
      if (!existing.configurable) throw new Unsupported(node, `redefining the non-configurable property ${String(key)}`);
    } else if (!object.extensible) throwError(errors.get('TypeError'), 'Cannot define property, object is not extensible', node);
    let prop;
    if (getter || setter) {
      prop = { get: getter?.value ?? (existing && !('value' in existing) ? existing.get : undefined),
        set: setter?.value ?? (existing && !('value' in existing) ? existing.set : undefined) };
    } else {
      prop = { value: value ? value.value : existing && 'value' in existing ? existing.value : undefined,
        writable: writable ? truthy(writable.value) : existing && 'value' in existing ? existing.writable : false };
    }
    prop.enumerable = enumerable ? truthy(enumerable.value) : existing ? existing.enumerable : false;
    prop.configurable = configurable ? truthy(configurable.value) : existing ? existing.configurable : false;
    prop.site = site;
    object.props.set(key, prop);
    object.mutated = true;
  }
  function defineProperties(object, properties, node) {
    if (!(properties instanceof JsObject)) throw new Unsupported(node, 'property descriptors must be a plain object');
    const descriptors = ownKeys(properties).filter(key => properties.props.get(key).enumerable)
      .map(key => [key, get(properties, key, node)]);
    for (const [key, descriptor] of descriptors) defineProperty(object, key, descriptor, node);
  }

  // ---- Calls ----
  function call(fn, thisValue, args, node) {
    if (++steps > STEP_BUDGET) throw new Unsupported(node, 'load-time evaluation exceeds its step budget');
    if (fn instanceof JsBuiltin) return fn.call(thisValue, args, node);
    if (!(fn instanceof JsFunction)) throwError(errors.get('TypeError'), 'not a function', node);
    return invoke(fn, thisValue, args, node, undefined);
  }
  function construct(fn, args, node) {
    if (fn instanceof JsBuiltin) {
      if (!fn.construct) throwError(errors.get('TypeError'), `${fn.name} is not a constructor`, node);
      return fn.construct(args, node);
    }
    if (!(fn instanceof JsFunction) || ts.isArrowFunction(fn.node) || ts.isMethodDeclaration(fn.node)
        || ts.isGetAccessorDeclaration(fn.node) || ts.isSetAccessorDeclaration(fn.node)) {
      throwError(errors.get('TypeError'), 'not a constructor', node);
    }
    const prototype = get(fn, 'prototype', node);
    const object = new JsObject(prototype instanceof JsObject ? prototype : ObjectPrototype);
    const result = invoke(fn, object, args, node, fn);
    return isObject(result) || isCallable(result) ? result : object;
  }
  function makeFunction(node, scope, strict) {
    const fn = new JsFunction(FunctionPrototype, node, scope, strict || isStrictFunction(node));
    const name = node.name && ts.isIdentifier(node.name) ? node.name.text : '';
    const length = node.parameters.findIndex(parameter => parameter.initializer || parameter.dotDotDotToken);
    fn.props.set('length', dataProp(length === -1 ? node.parameters.length : length, false, false, true));
    fn.props.set('name', dataProp(name, false, false, true));
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      const prototype = new JsObject(ObjectPrototype);
      prototype.props.set('constructor', dataProp(fn, true, false, true));
      fn.props.set('prototype', dataProp(prototype, true, false, false));
    }
    if (ts.isArrowFunction(node)) fn.lexical = scope;
    return fn;
  }
  function isStrictFunction(node) {
    const body = node.body;
    return !!body && ts.isBlock(body) && body.statements.some(statement => ts.isExpressionStatement(statement)
      && ts.isStringLiteral(statement.expression) && statement.expression.text === 'use strict');
  }
  function invoke(fn, thisValue, args, node, newTarget) {
    const decl = fn.node;
    if (decl.asteriskToken || decl.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) {
      throw new Unsupported(decl, 'generators and async functions are unsupported at load time');
    }
    const scope = new Scope(fn.scope, true);
    scope.strict = fn.strict;
    if (ts.isArrowFunction(decl)) {
      scope.thisValue = fn.lexical.functionScope().thisValue;
      scope.arrow = true;
    } else {
      scope.thisValue = fn.strict ? thisValue : thisValue == null ? SLOPPY_THIS : thisValue;
      scope.newTarget = newTarget;
      if (usesArguments(decl)) {
        const argumentsObject = new JsObject(ObjectPrototype);
        args.forEach((arg, index) => argumentsObject.props.set(String(index), dataProp(arg)));
        argumentsObject.props.set('length', dataProp(args.length, true, false, true));
        if (!fn.strict) throw new Unsupported(decl, '`arguments` of a sloppy-mode function is unsupported at load time');
        scope.declare('arguments', argumentsObject, true);
      }
    }
    // A named function expression sees its own name.
    if (ts.isFunctionExpression(decl) && decl.name) scope.declare(decl.name.text, fn, false);
    decl.parameters.forEach((parameter, index) => {
      if (!ts.isIdentifier(parameter.name)) throw new Unsupported(parameter, 'destructuring parameters are unsupported at load time');
      let value = parameter.dotDotDotToken ? args.slice(index) : args[index];
      if (value === undefined && parameter.initializer) value = evaluate(parameter.initializer, scope);
      scope.declare(parameter.name.text, value, true);
    });
    if (!ts.isBlock(decl.body)) return evaluate(decl.body, scope);
    hoist(decl.body.statements, scope, fn.strict);
    const completion = runStatements(decl.body.statements, scope);
    if (completion?.type === 'return') return completion.value;
    if (completion) throw new Unsupported(decl, 'break or continue outside a loop');
    return undefined;
  }
  const argumentsUse = new WeakMap();
  function usesArguments(fn) {
    if (!argumentsUse.has(fn)) {
      let found = false;
      (function visit(node) {
        if (found) return;
        if (node !== fn && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node))) return;
        if (ts.isIdentifier(node) && node.text === 'arguments') found = true;
        ts.forEachChild(node, visit);
      })(fn);
      argumentsUse.set(fn, found);
    }
    return argumentsUse.get(fn);
  }

  // ---- Scopes ----
  const UNINITIALIZED = Symbol('uninitialized');
  const SLOPPY_THIS = Symbol('global this');
  class Scope {
    constructor(parent, isFunction) {
      this.parent = parent;
      this.isFunction = isFunction;
      this.vars = new Map();
      this.strict = parent?.strict ?? false;
    }
    functionScope() {
      let scope = this;
      while (scope && !scope.isFunction) scope = scope.parent;
      return scope;
    }
    declare(name, value, mutable) {
      this.vars.set(name, { value, mutable });
    }
    find(name) {
      for (let scope = this; scope; scope = scope.parent) {
        const binding = scope.vars.get(name);
        if (binding) return binding;
      }
      return undefined;
    }
  }
  const globalScope = new Scope(undefined, true);
  for (const [name, value] of globals) globalScope.declare(name, value, false);
  globalScope.declare('process', processObject, false);
  globalScope.declare('global', globalObject, false);
  globalScope.declare('globalThis', globalObject, false);

  function lookupName(name, node, scope) {
    const binding = scope.find(name);
    if (!binding) {
      // A name Node.js does not define at all (`document` in a browser feature test) throws.
      if (!hostGlobal(name)) throwError(errors.get('ReferenceError'), `${name} is not defined`, node);
      if (name === 'console' || name === 'window' || name === 'eval') {
        throw new Unsupported(node, `${name} is not available at load time (I/O, host state or non-determinism)`);
      }
      const value = globalThis[name];
      if (name === 'Reflect') return { value: hostValue(name, value), mutable: false };
      // Other host functions (`Promise`, `setImmediate`, typed arrays) are opaque values that
      // load-time code may test and store; calling one, unless modelled, fails closed.
      if (typeof value === 'function') return { value: hostValue(name, value), mutable: false };
      throw new Unsupported(node, `the global ${name} is unsupported at load time`);
    }
    if (binding.value === UNINITIALIZED) throwError(errors.get('ReferenceError'), `Cannot access '${name}' before initialization`, node);
    if (folding) {
      let owner = scope;
      while (owner && !owner.vars.has(name)) owner = owner.parent;
      if (owner !== globalScope && folding.preexisting.has(owner)) folding.names.add(name);
    }
    return binding;
  }

  // Hoisting: `var` names (through nested blocks), function declarations of this block.
  function hoist(statements, scope, strict) {
    const functionScope = scope.functionScope();
    (function vars(list) {
      for (const statement of list) {
        (function visit(node) {
          if (!node || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
          if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
            for (const declaration of node.declarations) {
              if (!ts.isIdentifier(declaration.name)) throw new Unsupported(declaration, 'destructuring is unsupported at load time');
              if (!functionScope.vars.has(declaration.name.text)) functionScope.declare(declaration.name.text, undefined, true);
            }
          }
          ts.forEachChild(node, visit);
        })(statement);
      }
    })(statements);
    blockDeclarations(statements, scope, strict);
  }
  // A function declaration the loader made of a module variable (see functionVars in
  // src/js-packages.mjs) is bound when its statement runs, as the variable was.
  const boundAtStatement = statement => ts.isFunctionDeclaration(statement) && ts.isSourceFile(statement.parent)
    && pkg.modules.get(moduleFiles.get(statement.parent))?.functionVars?.has(statement.getStart(statement.parent));
  const moduleFiles = new WeakMap();
  function blockDeclarations(statements, scope, strict) {
    for (const statement of statements) {
      if (ts.isFunctionDeclaration(statement)) {
        if (!statement.name || !statement.body) throw new Unsupported(statement, 'a function declaration needs a name and a body');
        if (boundAtStatement(statement)) {
          if (!scope.vars.has(statement.name.text)) scope.declare(statement.name.text, undefined, true);
          continue;
        }
        scope.declare(statement.name.text, makeFunction(statement, scope, strict), true);
      } else if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.BlockScoped) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) throw new Unsupported(declaration, 'destructuring is unsupported at load time');
          scope.declare(declaration.name.text, UNINITIALIZED, !(statement.declarationList.flags & ts.NodeFlags.Const));
        }
      } else if (ts.isClassDeclaration(statement)) throw new Unsupported(statement, 'class declarations are unsupported at load time');
    }
  }

  // ---- Statements ----
  function runStatements(statements, scope) {
    for (const statement of statements) {
      const completion = run(statement, scope);
      if (completion) return completion;
    }
    return undefined;
  }
  function runBlock(statements, scope) {
    const inner = new Scope(scope, false);
    if (!scope.strict && statements.some(ts.isFunctionDeclaration)) {
      throw new Unsupported(statements.find(ts.isFunctionDeclaration), 'function declarations in blocks of sloppy-mode code are unsupported');
    }
    blockDeclarations(statements, inner, scope.strict);
    return runStatements(statements, inner);
  }
  const loopLabels = new WeakMap();
  function loopBody(statement, scope, loop) {
    const completion = run(statement, scope);
    if (!completion) return undefined;
    const labels = loopLabels.get(loop) ?? [];
    if (completion.type === 'break' && (!completion.label || labels.includes(completion.label))) return { type: 'exit' };
    if (completion.type === 'continue' && (!completion.label || labels.includes(completion.label))) return undefined;
    return completion;
  }
  function run(statement, scope) {
    if (++steps > STEP_BUDGET) throw new Unsupported(statement, 'load-time evaluation exceeds its step budget');
    switch (statement.kind) {
      case K.EmptyStatement: return undefined;
      case K.FunctionDeclaration:
        if (boundAtStatement(statement)) scope.find(statement.name.text).value = makeFunction(statement, scope, scope.strict);
        return undefined;
      case K.ExpressionStatement: evaluate(statement.expression, scope); return undefined;
      case K.VariableStatement: declareList(statement.declarationList, scope); return undefined;
      case K.Block: return runBlock(statement.statements, scope);
      case K.IfStatement:
        if (truthy(evaluate(statement.expression, scope))) return run(statement.thenStatement, scope);
        return statement.elseStatement ? run(statement.elseStatement, scope) : undefined;
      case K.ReturnStatement:
        return { type: 'return', value: statement.expression ? evaluate(statement.expression, scope) : undefined };
      case K.ThrowStatement: throw new Thrown(evaluate(statement.expression, scope), statement);
      case K.BreakStatement: return { type: 'break', label: statement.label?.text };
      case K.ContinueStatement: return { type: 'continue', label: statement.label?.text };
      case K.LabeledStatement: {
        const inner = statement.statement;
        if (ts.isIterationStatement(inner, false)) loopLabels.set(inner, [...(loopLabels.get(statement) ?? []), statement.label.text]);
        const completion = run(inner, scope);
        if (completion?.type === 'break' && completion.label === statement.label.text) return undefined;
        return completion;
      }
      case K.WhileStatement:
        while (truthy(evaluate(statement.expression, scope))) {
          const completion = loopBody(statement.statement, scope, statement);
          if (completion) return completion.type === 'exit' ? undefined : completion;
        }
        return undefined;
      case K.DoStatement:
        do {
          const completion = loopBody(statement.statement, scope, statement);
          if (completion) return completion.type === 'exit' ? undefined : completion;
        } while (truthy(evaluate(statement.expression, scope)));
        return undefined;
      case K.ForStatement: {
        const inner = new Scope(scope, false);
        const init = statement.initializer;
        if (init && ts.isVariableDeclarationList(init)) {
          if (init.flags & ts.NodeFlags.BlockScoped) {
            // Per-iteration bindings matter only to closures; refuse closures over them.
            if (containsFunction(statement)) throw new Unsupported(statement, 'closures over let/const loop bindings are unsupported at load time');
            for (const declaration of init.declarations) inner.declare(declaration.name.text, UNINITIALIZED, !(init.flags & ts.NodeFlags.Const));
          }
          declareList(init, inner);
        } else if (init) evaluate(init, inner);
        for (;;) {
          if (statement.condition && !truthy(evaluate(statement.condition, inner))) break;
          const completion = loopBody(statement.statement, inner, statement);
          if (completion) {
            if (completion.type === 'exit') break;
            return completion;
          }
          if (statement.incrementor) evaluate(statement.incrementor, inner);
        }
        return undefined;
      }
      case K.ForInStatement: case K.ForOfStatement: {
        const collection = evaluate(statement.expression, scope);
        let items;
        if (statement.kind === K.ForOfStatement) {
          if (!Array.isArray(collection) && !isTypedArray(collection)) throw new Unsupported(statement.expression, 'for...of over a value that is not an array at load time');
          items = { array: isTypedArray(collection) ? collection.host : collection };
        } else items = { keys: forInKeys(collection, statement.expression) };
        const initializer = statement.initializer;
        if (ts.isVariableDeclarationList(initializer) && initializer.flags & ts.NodeFlags.BlockScoped && containsFunction(statement.statement)) {
          throw new Unsupported(statement, 'closures over let/const loop bindings are unsupported at load time');
        }
        for (let index = 0; items.array ? index < items.array.length : index < items.keys.length; index++) {
          let value;
          if (items.array) value = items.array[index];
          else {
            value = items.keys[index];
            // A key deleted or shadowed during the loop is skipped; changes are refused instead.
          }
          const inner = new Scope(scope, false);
          if (ts.isVariableDeclarationList(initializer)) {
            const declaration = initializer.declarations[0];
            if (!ts.isIdentifier(declaration.name)) throw new Unsupported(declaration, 'destructuring is unsupported at load time');
            if (initializer.flags & ts.NodeFlags.BlockScoped) inner.declare(declaration.name.text, value, !(initializer.flags & ts.NodeFlags.Const));
            else assign(declaration.name, value, inner);
          } else assign(initializer, value, inner);
          const completion = loopBody(statement.statement, inner, statement);
          if (completion) {
            if (completion.type === 'exit') break;
            return completion;
          }
        }
        return undefined;
      }
      case K.SwitchStatement: {
        const value = evaluate(statement.expression, scope);
        const inner = new Scope(scope, false);
        const clauses = statement.caseBlock.clauses;
        for (const clause of clauses) blockDeclarations(clause.statements, inner, scope.strict);
        let start = clauses.findIndex(clause => ts.isCaseClause(clause) && evaluate(clause.expression, inner) === value);
        if (start === -1) start = clauses.findIndex(ts.isDefaultClause);
        if (start === -1) return undefined;
        for (const clause of clauses.slice(start)) {
          const completion = runStatements(clause.statements, inner);
          if (completion?.type === 'break' && !completion.label) return undefined;
          if (completion) return completion;
        }
        return undefined;
      }
      case K.TryStatement: {
        let completion;
        let pending;
        try {
          completion = run(statement.tryBlock, scope);
        } catch (error) {
          if (!(error instanceof Thrown)) throw error;
          if (statement.catchClause) {
            const inner = new Scope(scope, false);
            const variable = statement.catchClause.variableDeclaration;
            if (variable) {
              if (!ts.isIdentifier(variable.name)) throw new Unsupported(variable, 'destructuring is unsupported at load time');
              inner.declare(variable.name.text, error.value, true);
            }
            try {
              completion = run(statement.catchClause.block, inner);
            } catch (inner) {
              if (!(inner instanceof Thrown) || !statement.finallyBlock) throw inner;
              pending = inner;
            }
          } else pending = error;
        }
        if (statement.finallyBlock) {
          const after = run(statement.finallyBlock, scope);
          if (after) return after;
        }
        if (pending) throw pending;
        return completion;
      }
      default:
        throw new Unsupported(statement, `${K[statement.kind]} is unsupported at load time`);
    }
  }
  function containsFunction(node) {
    let found = false;
    (function visit(child) {
      if (found) return;
      if (ts.isFunctionLike(child)) found = true;
      else ts.forEachChild(child, visit);
    })(node);
    return found;
  }
  function forInKeys(value, node) {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value.flatMap((_, index) => [String(index)]); // (holes are not keys)
    if (isTypedArray(value)) return Object.keys(value.host);
    if (value instanceof JsHost) return [];
    if (typeof value === 'string') return [...Array(value.length).keys()].map(String);
    if (!(value instanceof JsObject)) throw new Unsupported(node, 'for...in over this value is unsupported at load time');
    const keys = [];
    const seen = new Set();
    for (let current = value; current; current = current.proto) {
      if (hostPrototypes.has(current)) break; // built-in prototype members are not enumerable
      for (const key of ownKeys(current)) {
        if (typeof key !== 'string' || seen.has(key)) continue;
        seen.add(key);
        if (current.props.get(key).enumerable) keys.push(key);
      }
    }
    return keys;
  }
  function declareList(list, scope) {
    const blockScoped = list.flags & ts.NodeFlags.BlockScoped;
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) throw new Unsupported(declaration, 'destructuring is unsupported at load time');
      const name = declaration.name.text;
      if (blockScoped) {
        const value = declaration.initializer ? evaluate(declaration.initializer, scope, name) : undefined;
        const binding = scope.vars.get(name) ?? (scope.declare(name, undefined, true), scope.vars.get(name));
        binding.value = value;
      } else if (declaration.initializer) {
        assign(declaration.name, evaluate(declaration.initializer, scope, name), scope);
      }
    }
  }

  // ---- Expressions ----
  function assign(target, value, scope) {
    target = strip(target);
    if (ts.isIdentifier(target)) {
      const binding = scope.find(target.text);
      if (!binding) throw new Unsupported(target, `assignment to the undeclared global ${target.text}`);
      if (binding.value === UNINITIALIZED) throwError(errors.get('ReferenceError'), `Cannot access '${target.text}' before initialization`, target);
      if (!binding.mutable) {
        if (globals.has(target.text) && scope.find(target.text) === globalScope.vars.get(target.text)) {
          throw new Unsupported(target, `assignment to the global ${target.text}`);
        }
        throwError(errors.get('TypeError'), 'Assignment to constant variable.', target);
      }
      binding.value = value;
      return;
    }
    if (ts.isPropertyAccessExpression(target)) {
      set(evaluate(target.expression, scope), target.name.text, value, target, scope.strict);
      return;
    }
    if (ts.isElementAccessExpression(target)) {
      const base = evaluate(target.expression, scope);
      set(base, propertyKey(evaluate(target.argumentExpression, scope), target), value, target, scope.strict);
      return;
    }
    throw new Unsupported(target, 'unsupported assignment target at load time');
  }
  // A reference for compound assignment: read and write the same base and key once.
  function reference(target, scope) {
    target = strip(target);
    if (ts.isIdentifier(target)) {
      return { get: () => lookupName(target.text, target, scope).value, set: value => assign(target, value, scope) };
    }
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      const base = evaluate(target.expression, scope);
      const key = ts.isPropertyAccessExpression(target) ? target.name.text : propertyKey(evaluate(target.argumentExpression, scope), target);
      return { get: () => get(base, key, target), set: value => set(base, key, value, target, scope.strict) };
    }
    throw new Unsupported(target, 'unsupported assignment target at load time');
  }
  function primitiveOperands(node, ...values) {
    for (const value of values) {
      if (!isPrimitive(value) && !(value instanceof RegExp)) {
        throw new Unsupported(node, 'operators on objects (implicit conversion) are unsupported at load time');
      }
    }
  }
  function binaryOperator(operator, left, right, node) {
    switch (operator) {
      case K.EqualsEqualsEqualsToken: return left === right;
      case K.ExclamationEqualsEqualsToken: return left !== right;
      case K.EqualsEqualsToken: case K.ExclamationEqualsToken: {
        let equal;
        if (isPrimitive(left) && isPrimitive(right)) equal = left == right; // eslint-disable-line eqeqeq
        else if (!isPrimitive(left) && !isPrimitive(right)) equal = left === right;
        else if (left == null || right == null) equal = false;
        else throw new Unsupported(node, 'loose equality between an object and a primitive at load time');
        return operator === K.EqualsEqualsToken ? equal : !equal;
      }
      case K.InstanceOfKeyword: return instanceOf(left, right, node);
      case K.InKeyword: return has(right, propertyKey(left, node), node);
    }
    if (operator !== K.PlusToken) {
      if (isDate(left)) left = left.date.getTime();
      if (isDate(right)) right = right.date.getTime();
    }
    primitiveOperands(node, left, right);
    return hostCall(() => {
      switch (operator) {
        case K.PlusToken: return left + right;
        case K.MinusToken: return left - right;
        case K.AsteriskToken: return left * right;
        case K.SlashToken: return left / right;
        case K.PercentToken: return left % right;
        case K.AsteriskAsteriskToken: return left ** right;
        case K.LessThanToken: return left < right;
        case K.GreaterThanToken: return left > right;
        case K.LessThanEqualsToken: return left <= right;
        case K.GreaterThanEqualsToken: return left >= right;
        case K.AmpersandToken: return left & right;
        case K.BarToken: return left | right;
        case K.CaretToken: return left ^ right;
        case K.LessThanLessThanToken: return left << right;
        case K.GreaterThanGreaterThanToken: return left >> right;
        case K.GreaterThanGreaterThanGreaterThanToken: return left >>> right;
        default: throw new Unsupported(node, `operator ${K[operator]} is unsupported at load time`);
      }
    }, node);
  }
  const compound = new Map([
    [K.PlusEqualsToken, K.PlusToken], [K.MinusEqualsToken, K.MinusToken], [K.AsteriskEqualsToken, K.AsteriskToken],
    [K.SlashEqualsToken, K.SlashToken], [K.PercentEqualsToken, K.PercentToken], [K.AsteriskAsteriskEqualsToken, K.AsteriskAsteriskToken],
    [K.AmpersandEqualsToken, K.AmpersandToken], [K.BarEqualsToken, K.BarToken], [K.CaretEqualsToken, K.CaretToken],
    [K.LessThanLessThanEqualsToken, K.LessThanLessThanToken], [K.GreaterThanGreaterThanEqualsToken, K.GreaterThanGreaterThanToken],
    [K.GreaterThanGreaterThanGreaterThanEqualsToken, K.GreaterThanGreaterThanGreaterThanToken],
  ]);
  function instanceOf(value, ctor, node) {
    if (!isCallable(ctor)) throwError(errors.get('TypeError'), "Right-hand side of 'instanceof' is not callable", node);
    // A `Symbol.hasInstance` method other than Function.prototype's decides.
    const custom = lookup(ctor, Symbol.hasInstance);
    if (custom?.unsupported) throw new Unsupported(node, 'instanceof through this built-in is unsupported at load time');
    if (custom && !custom.host) return truthy(call(getFrom(ctor, Symbol.hasInstance, ctor, node), ctor, [value], node));
    if (ctor === RegExpCtor) return value instanceof RegExp;
    if (ctor === ArrayCtor) return Array.isArray(value);
    if (ctor.opaque) {
      if (value instanceof JsHost) return value.host instanceof ctor.opaque;
      if (isPrimitive(value)) return false;
      // Only the host makes typed arrays and ArrayBuffers (see wrapHost).
      if (ctor.modeled) return false;
      throw new Unsupported(node, `instanceof ${ctor.name} of a load-time object is unsupported`);
    }
    if (Array.isArray(value) || value instanceof RegExp) {
      if (ctor === ObjectCtor) return true;
      if (ctor instanceof JsBuiltin) return false;
    }
    if (!(value instanceof JsObject)) {
      if (isPrimitive(value)) return false;
      throw new Unsupported(node, 'instanceof on a built-in object');
    }
    const prototype = get(ctor, 'prototype', node);
    if (!(prototype instanceof JsObject)) throwError(errors.get('TypeError'), 'Function has non-object prototype in instanceof check', node);
    for (let current = value.proto; current; current = current.proto) if (current === prototype) return true;
    return false;
  }
  function callExpression(node, scope) {
    const callee = strip(node.expression);
    if (node.questionDotToken || callee.questionDotToken) throw new Unsupported(node, 'optional calls are unsupported at load time');
    let thisValue;
    let fn;
    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
      thisValue = evaluate(callee.expression, scope);
      const key = ts.isPropertyAccessExpression(callee) ? callee.name.text : propertyKey(evaluate(callee.argumentExpression, scope), callee);
      fn = get(thisValue, key, callee);
    } else if (ts.isIdentifier(callee) && callee.text === 'require' && scope.find('require')?.value === REQUIRE) {
      const [argument] = node.arguments;
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(argument)) throw new Unsupported(node, 'require needs one string literal');
      let moduleScope = scope;
      while (moduleScope && moduleScope.module === undefined) moduleScope = moduleScope.parent;
      return requireModule(moduleScope.module, argument.text, node);
    } else fn = evaluate(callee, scope);
    const args = argumentList(node.arguments, scope);
    if (!isCallable(fn)) throwError(errors.get('TypeError'), `${callee.getText()} is not a function`, node);
    return call(fn, thisValue, args, node);
  }
  function argumentList(list, scope) {
    const args = [];
    for (const argument of list ?? []) {
      if (ts.isSpreadElement(argument)) {
        const spread = evaluate(argument.expression, scope);
        if (!Array.isArray(spread) && !isTypedArray(spread)) throw new Unsupported(argument, 'spread of a value that is not an array at load time');
        args.push(...(isTypedArray(spread) ? spread.host : spread));
      } else args.push(evaluate(argument, scope));
    }
    return args;
  }
  function evaluate(node, scope, nameHint) {
    if (++steps > STEP_BUDGET) throw new Unsupported(node, 'load-time evaluation exceeds its step budget');
    switch (node.kind) {
      case K.ParenthesizedExpression: return evaluate(node.expression, scope, nameHint);
      case K.NumericLiteral: return Number(node.text);
      case K.StringLiteral: case K.NoSubstitutionTemplateLiteral: return node.text;
      case K.TrueKeyword: return true;
      case K.FalseKeyword: return false;
      case K.NullKeyword: return null;
      case K.RegularExpressionLiteral: {
        const text = node.text;
        const slash = text.lastIndexOf('/');
        return hostCall(() => new RegExp(text.slice(1, slash), text.slice(slash + 1)), node);
      }
      case K.TemplateExpression: {
        let text = node.head.text;
        for (const span of node.templateSpans) {
          const value = evaluate(span.expression, scope);
          if (typeof value === 'symbol') throwError(errors.get('TypeError'), 'Cannot convert a Symbol value to a string', span);
          text += toStr(value, span) + span.literal.text;
        }
        return text;
      }
      case K.Identifier: return lookupName(node.text, node, scope).value;
      case K.ThisKeyword: {
        const value = scope.functionScope().thisValue;
        if (value === SLOPPY_THIS) throw new Unsupported(node, '`this` is the global object here; unsupported at load time');
        return value;
      }
      case K.ArrayLiteralExpression: {
        const list = [];
        for (const item of node.elements) {
          if (ts.isOmittedExpression(item)) {
            list.length++; // a hole
            continue;
          }
          if (ts.isSpreadElement(item)) {
            const spread = evaluate(item.expression, scope);
            if (!Array.isArray(spread) && !isTypedArray(spread)) throw new Unsupported(item, 'spread of a value that is not an array at load time');
            list.push(...(isTypedArray(spread) ? spread.host : spread));
          } else list.push(evaluate(item, scope));
        }
        arrayOrigins.set(list, node);
        return list;
      }
      case K.ObjectLiteralExpression: {
        const object = new JsObject(ObjectPrototype);
        for (const property of node.properties) {
          const key = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name)
            ? (ts.isNumericLiteral(property.name) ? String(Number(property.name.text)) : property.name.text)
            : ts.isComputedPropertyName(property.name) ? propertyKey(evaluate(property.name.expression, scope), property.name) : undefined);
          if (ts.isPropertyAssignment(property)) {
            if (key === '__proto__' && !ts.isComputedPropertyName(property.name)) throw new Unsupported(property, '__proto__ in object literals is unsupported');
            const value = evaluate(property.initializer, scope, typeof key === 'string' ? key : undefined);
            object.props.set(key, { ...dataProp(value), node: property });
          } else if (ts.isShorthandPropertyAssignment(property)) {
            object.props.set(key, { ...dataProp(lookupName(key, property.name, scope).value), node: property });
          } else if (ts.isMethodDeclaration(property)) {
            const fn = makeFunction(property, scope, scope.strict);
            fn.props.set('name', dataProp(String(key), false, false, true));
            object.props.set(key, { ...dataProp(fn), node: property });
          } else if (ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property)) {
            const fn = makeFunction(property, scope, scope.strict);
            const existing = object.props.get(key);
            const prop = existing && !('value' in existing) ? existing : { get: undefined, set: undefined, enumerable: true, configurable: true, node: property };
            prop[ts.isGetAccessorDeclaration(property) ? 'get' : 'set'] = fn;
            object.props.set(key, prop);
          } else throw new Unsupported(property, 'object spread is unsupported at load time');
        }
        object.origin = node;
        return object;
      }
      case K.FunctionExpression: case K.ArrowFunction: {
        const fn = makeFunction(node, scope, scope.strict);
        if (!node.name && nameHint !== undefined) fn.props.set('name', dataProp(nameHint, false, false, true));
        return fn;
      }
      case K.PropertyAccessExpression:
        if (node.questionDotToken) throw new Unsupported(node, 'optional chains are unsupported at load time');
        return get(evaluate(node.expression, scope), node.name.text, node);
      case K.ElementAccessExpression: {
        if (node.questionDotToken) throw new Unsupported(node, 'optional chains are unsupported at load time');
        const base = evaluate(node.expression, scope);
        return get(base, propertyKey(evaluate(node.argumentExpression, scope), node), node);
      }
      case K.CallExpression: return callExpression(node, scope);
      case K.NewExpression: {
        const ctor = evaluate(node.expression, scope);
        return construct(ctor, argumentList(node.arguments, scope), node);
      }
      case K.TypeOfExpression: {
        const operand = strip(node.expression);
        if (ts.isIdentifier(operand) && !scope.find(operand.text)) {
          // A global the evaluator does not model: its presence (and kind) on Node.js, for
          // feature tests; using its value still fails closed.
          return hostGlobal(operand.text) ? typeof globalThis[operand.text] : 'undefined';
        }
        return typeOfValue(evaluate(operand, scope));
      }
      case K.VoidExpression: evaluate(node.expression, scope); return undefined;
      case K.PrefixUnaryExpression: {
        if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) {
          const ref = reference(node.operand, scope);
          const old = ref.get();
          primitiveOperands(node, old);
          const value = hostCall(() => node.operator === K.PlusPlusToken ? +old + 1 : +old - 1, node);
          ref.set(value);
          return value;
        }
        const value = evaluate(node.operand, scope);
        if (node.operator === K.ExclamationToken) return !truthy(value);
        const operand = isDate(value) ? value.date.getTime() : value;
        primitiveOperands(node, operand);
        return hostCall(() => {
          switch (node.operator) {
            case K.MinusToken: return -operand;
            case K.PlusToken: return +operand;
            case K.TildeToken: return ~operand;
            default: throw new Unsupported(node, 'unsupported unary operator at load time');
          }
        }, node);
      }
      case K.PostfixUnaryExpression: {
        const ref = reference(node.operand, scope);
        const old = ref.get();
        primitiveOperands(node, old);
        const number = hostCall(() => +old, node);
        ref.set(node.operator === K.PlusPlusToken ? number + 1 : number - 1);
        return number;
      }
      case K.ConditionalExpression:
        return truthy(evaluate(node.condition, scope)) ? evaluate(node.whenTrue, scope, nameHint) : evaluate(node.whenFalse, scope, nameHint);
      case K.BinaryExpression: {
        const operator = node.operatorToken.kind;
        if (operator === K.EqualsToken) {
          const target = strip(node.left);
          if (ts.isIdentifier(target)) {
            const value = evaluate(node.right, scope, target.text);
            assign(target, value, scope);
            return value;
          }
          if (ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target)) {
            throw new Unsupported(target, 'destructuring is unsupported at load time');
          }
          // The base and key are evaluated before the value.
          const base = evaluate(target.expression, scope);
          const key = ts.isPropertyAccessExpression(target) ? target.name.text : propertyKey(evaluate(target.argumentExpression, scope), target);
          const value = evaluate(node.right, scope);
          set(base, key, value, target, scope.strict);
          return value;
        }
        if (operator === K.AmpersandAmpersandToken) {
          const left = evaluate(node.left, scope);
          return truthy(left) ? evaluate(node.right, scope) : left;
        }
        if (operator === K.BarBarToken) {
          const left = evaluate(node.left, scope);
          return truthy(left) ? left : evaluate(node.right, scope);
        }
        if (operator === K.QuestionQuestionToken) {
          const left = evaluate(node.left, scope);
          return left ?? evaluate(node.right, scope);
        }
        if (operator === K.CommaToken) {
          evaluate(node.left, scope);
          return evaluate(node.right, scope);
        }
        if (operator === K.BarBarEqualsToken || operator === K.AmpersandAmpersandEqualsToken || operator === K.QuestionQuestionEqualsToken) {
          const ref = reference(node.left, scope);
          const old = ref.get();
          const assigns = operator === K.BarBarEqualsToken ? !truthy(old) : operator === K.AmpersandAmpersandEqualsToken ? truthy(old) : old == null;
          if (!assigns) return old;
          const value = evaluate(node.right, scope);
          ref.set(value);
          return value;
        }
        if (compound.has(operator)) {
          const ref = reference(node.left, scope);
          const old = ref.get();
          const value = binaryOperator(compound.get(operator), old, evaluate(node.right, scope), node);
          ref.set(value);
          return value;
        }
        const left = evaluate(node.left, scope);
        const right = evaluate(node.right, scope);
        return binaryOperator(operator, left, right, node);
      }
      case K.DeleteExpression: throw new Unsupported(node, 'delete is unsupported at load time');
      default:
        throw new Unsupported(node, `${K[node.kind]} is unsupported at load time`);
    }
  }

  // ---- Modules ----
  const REQUIRE = builtin('require', (self, args, node) => {
    throw new Unsupported(node, 'require must be called directly with a string literal');
  });
  const states = new Map();
  // A Node.js built-in module (`require('worker_threads')`) is not compiled: its exports object
  // exists at load time so feature tests see what the host Node.js has (a member that is
  // missing reads `undefined`, a function is truthy and has typeof 'function'), but calling a
  // member, or reading a member that is not a function, fails closed. Its functions stay
  // opaque values (`nodeBuiltin` names them), which compiled code cannot use.
  const nodeModules = new Map();
  function nodeModule(name, node) {
    if (nodeModules.has(name)) return nodeModules.get(name);
    let host;
    try {
      host = hostRequire(name);
    } catch {
      throw new Unsupported(node, `the Node.js built-in module ${name} cannot be loaded`);
    }
    const exportsObject = new JsObject(null);
    for (const key of Object.keys(host)) {
      let value;
      try {
        value = host[key];
      } catch {
        continue;
      }
      if (typeof value === 'function') {
        // Opaque, as a host global is: its own members exist as on the host (`Buffer.from`).
        const fn = hostValue(`${name}.${key}`, value);
        fn.nodeBuiltin = `${name}.${key}`;
        exportsObject.props.set(key, dataProp(fn));
      } else {
        exportsObject.props.set(key, { get: builtin(`${name}.${key}`, (_self, _args, at) => {
          throw new Unsupported(at, `the Node.js built-in ${name}.${key} is not a constant`);
        }), set: undefined, enumerable: true, configurable: false });
      }
    }
    exportsObject.builtin = true;
    exportsObject.extensible = false;
    exportsObject.nodeBuiltin = name;
    nodeModules.set(name, exportsObject);
    return exportsObject;
  }
  function requireModule(file, specifier, node) {
    const builtinModule = pkg.modules.get(file)?.builtins?.get(specifier);
    if (builtinModule) return nodeModule(builtinModule, node);
    const target = pkg.modules.get(file)?.requires.get(specifier);
    if (!target) throw new Unsupported(node, `require('${specifier}') is not a module of the package`);
    const state = evaluateModule(target);
    // A cycle gives the exports the module has so far, as Node.js does.
    if (state.status === 'running') return get(state.module, 'exports', node);
    if (state.status === 'failed') {
      throw new Unsupported(node, `require('${specifier}') loads a module whose initialization cannot be evaluated (${state.failure.message})`);
    }
    return get(state.module, 'exports', node);
  }
  function evaluateModule(file) {
    if (states.has(file)) return states.get(file);
    const source = sourceOf(file);
    moduleFiles.set(source, file);
    const moduleObject = new JsObject(ObjectPrototype);
    const exportsObject = new JsObject(ObjectPrototype);
    moduleObject.props.set('exports', dataProp(exportsObject));
    const scope = new Scope(globalScope, true);
    scope.module = file;
    scope.thisValue = exportsObject;
    scope.strict = source.statements.some(statement => ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)
      && statement.expression.text === 'use strict');
    scope.declare('require', REQUIRE, true);
    scope.declare('module', moduleObject, true);
    scope.declare('exports', exportsObject, true);
    const state = { status: 'running', file, scope, module: moduleObject, exports: exportsObject, completed: 0, failure: undefined };
    states.set(file, state);
    const outer = evaluating;
    try {
      hoist(source.statements, scope, scope.strict);
      for (const statement of source.statements) {
        site = statement;
        evaluating = statement;
        const completion = run(statement, scope);
        if (completion) throw new Unsupported(statement, 'break, continue or return at module level');
        state.completed++;
      }
      state.status = 'done';
    } catch (error) {
      if (error instanceof Unsupported) state.failure = { node: error.node, message: error.message };
      else if (error instanceof Thrown) {
        let message = 'an uncaught exception';
        if (error.value instanceof JsObject) {
          try {
            message += ': ' + toStr(get(error.value, 'message', error.node), error.node);
          } catch {
            // keep the generic message
          }
        } else if (isPrimitive(error.value)) message += ': ' + String(error.value);
        state.failure = { node: error.node, message: 'initialization throws ' + message };
      } else throw error;
      state.status = 'failed';
    } finally {
      site = undefined;
      evaluating = outer;
    }
    return state;
  }

  evaluateModule(pkg.entry);
  for (const file of pkg.modules.keys()) evaluateModule(file);
  let preexisting, builtins;

  return {
    modules: states,
    // The environment variables load-time code read, as unset (see envObject).
    environment,
    ObjectPrototype, FunctionPrototype, ErrorPrototype, ErrorCtor,
    isMutatedArray: array => mutatedArrays.has(array),
    isSharedBuffer: buffer => sharedBuffers.has(buffer),
    arrayOrigin: array => arrayOrigins.get(array),
    builtinName: value => value instanceof JsBuiltin ? value.name : undefined,
    isObjectToString: value => value !== undefined && value === hostValues.get(Object.prototype.toString),
    // The name of the global a value is (`Uint8Array`), when it is a built-in global function.
    globalName(value) {
      if (!isCallable(value)) return;
      if (value === hostValues.get(Promise)) return 'Promise';
      if (value === hostValues.get(Buffer)) return 'Buffer';
      return [...globals].find(([, global]) => global === value)?.[0];
    },
    // Call the top-level function `name` of a module with primitive arguments, as at load time:
    // { value } or { error }. The caller passes only functions that cannot change the heap.
    // Evaluate an expression of run-time code at compile time, in the scope of its module, with
    // `bindings` (name -> value) for the locals it reads: { value, names, reads } or { error }.
    // `names`: module and closure bindings it read; `reads`: property names it read on
    // load-time objects (`regexp:source` for a regular expression's). It may not change any
    // load-time object (nor a bound value), nor run longer than the step budget.
    fold: (file, node, bindings = new Map()) => {
      const state = states.get(file);
      if (!state?.scope) return { error: 'the module was not evaluated' };
      if (!preexisting) {
        preexisting = new WeakSet();
        const seen = new Set();
        const visit = value => {
          if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return;
          seen.add(value);
          if (value instanceof Scope) {
            preexisting.add(value);
            for (const binding of value.vars.values()) visit(binding.value);
            visit(value.parent);
            return;
          }
          preexisting.add(value);
          if (Array.isArray(value)) value.forEach(visit);
          else if (value instanceof JsObject) {
            visit(value.proto);
            for (const prop of value.props.values()) {
              visit(prop.value);
              visit(prop.get);
              visit(prop.set);
            }
            if (value instanceof JsFunction) visit(value.scope);
          }
        };
        visit(globalScope);
        // What the global scope reaches is built in: compiled code cannot change it.
        builtins = new WeakSet([...seen].filter(value => !(value instanceof Scope)));
        for (const module of states.values()) visit(module.scope);
      }
      const scope = new Scope(state.scope, true);
      scope.strict = true;
      for (const [name, value] of bindings) scope.declare(name, value, false);
      const saved = steps;
      steps = 0;
      folding = { preexisting, names: new Set(), reads: [] };
      for (const value of bindings.values()) if (value !== null && typeof value === 'object') preexisting.add(value);
      try {
        const value = evaluate(node, scope);
        return { value, fresh: !preexisting.has(value), names: folding.names, reads: folding.reads };
      } catch (error) {
        if (error instanceof Unsupported) return { error: error.message };
        if (error instanceof Thrown) return { error: 'the evaluation throws' };
        throw error;
      } finally {
        folding = undefined;
        steps = saved;
      }
    },
    // The final `module.exports` of a module, and whether an object is a built-in one.
    exportsOf: file => states.get(file)?.module.props.get('exports')?.value,
    isBuiltin: object => Boolean(builtins?.has(object)),
    callFunction: (file, name, args) => {
      const value = states.get(file)?.scope.vars.get(name)?.value;
      if (!(value instanceof JsFunction)) return { error: `${name} is not a function of the module` };
      const outer = evaluating;
      evaluating = value.node;
      try {
        return { value: call(value, undefined, args, value.node) };
      } catch (error) {
        if (error instanceof Unsupported || error instanceof Thrown) return { error: 'the call cannot be evaluated' };
        throw error;
      } finally {
        evaluating = outer;
      }
    },
  };
}

// ---- Materialization: a load-time value as TypeScript source text ----
// Primitives, fresh regular expressions, arrays and plain data objects (own enumerable data
// properties, no accessors) whose parts are all materializable. Returns { text } or { error }.
export function materialize(value, heap, seen = new Set()) {
  if (value === undefined) return { text: 'undefined' };
  if (value === null) return { text: 'null' };
  switch (typeof value) {
    case 'boolean': return { text: String(value) };
    case 'number':
      if (Object.is(value, -0)) return { text: '-0' };
      if (Number.isNaN(value)) return { text: 'NaN' };
      if (!Number.isFinite(value)) return { text: value > 0 ? 'Infinity' : '-Infinity' };
      return { text: value < 0 ? `-${String(-value)}` : String(value) };
    case 'string': return { text: JSON.stringify(value) };
    case 'symbol': return { error: 'a symbol value' };
    default: break;
  }
  if (value instanceof RegExp) {
    if (value.lastIndex !== 0) return { error: 'a regular expression with a non-zero lastIndex' };
    return { text: `/${value.source}/${value.flags}` };
  }
  if (isTypedArray(value)) {
    // A fresh array of its own elements: one sharing its buffer with another value is not.
    const host = value.host;
    if (host.byteOffset !== 0 || host.byteLength !== host.buffer.byteLength || heap.isSharedBuffer?.(host.buffer)) {
      return { error: 'a typed array sharing its buffer' };
    }
    // Compiled code holds this table from now on: load-time code may no longer change it.
    value.frozen = true;
    const name = host.constructor.name;
    if (host.every(item => Object.is(item, 0))) return { text: `new ${name}(${host.length})` };
    const parts = Array.from(host, item => materialize(item, heap).text);
    return { text: `new ${name}([${parts.join(', ')}])` };
  }
  if (value instanceof JsHost) return { error: value.host instanceof ArrayBuffer ? 'an ArrayBuffer' : 'a host object' };
  if (isDate(value)) return { error: 'a Date object' };
  if (value instanceof JsObject && value.codec) {
    // A TextEncoder, or a TextDecoder with its canonical encoding and options.
    if (value.codec instanceof TextEncoder) return { text: 'new TextEncoder()' };
    const { encoding, fatal, ignoreBOM } = value.codec;
    const options = [fatal && 'fatal: true', ignoreBOM && 'ignoreBOM: true'].filter(Boolean);
    if (encoding === 'utf-8' && !options.length) return { text: 'new TextDecoder()' };
    return { text: `new TextDecoder(${JSON.stringify(encoding)}${options.length ? `, { ${options.join(', ')} }` : ''})` };
  }
  if (seen.has(value)) return { error: 'a cyclic object' };
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = [];
      for (let index = 0; index < value.length; index++) {
        if (!(index in value)) return { error: 'an array with holes' };
        const part = materialize(value[index], heap, seen);
        if (part.error) return part;
        parts.push(part.text);
      }
      if (Object.keys(value).length !== value.length) return { error: 'an array with extra properties' };
      return { text: `[${parts.join(', ')}]` };
    }
    if (value instanceof JsFunction || value instanceof JsBuiltin) return { error: 'a function value' };
    if (value.proto !== heap.ObjectPrototype && value.proto !== null) return { error: 'an object with a prototype' };
    const parts = [];
    for (const key of ownKeys(value)) {
      const prop = value.props.get(key);
      if (typeof key === 'symbol') return { error: 'a symbol-keyed property' };
      if (!('value' in prop)) return { error: 'an accessor property' };
      if (!prop.enumerable) return { error: 'a non-enumerable property' };
      const part = materialize(prop.value, heap, seen);
      if (part.error) return part;
      const name = /^[A-Za-z_$][\w$]*$/u.test(key) ? key : JSON.stringify(key);
      parts.push(`${name}: ${part.text}`);
    }
    return { text: parts.length ? `{ ${parts.join(', ')} }` : '{}' };
  } finally {
    seen.delete(value);
  }
}
