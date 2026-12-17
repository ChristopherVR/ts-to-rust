// `node:util` for the playground's browser build: `isDeepStrictEqual` over the plain data the
// front end compares (IR nodes: objects, arrays and primitives).
export function isDeepStrictEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item, index) => Object.hasOwn(b, index) === Object.hasOwn(a, index)
      && isDeepStrictEqual(item, b[index]));
  }
  if (a instanceof Map || a instanceof Set || ArrayBuffer.isView(a) || a instanceof Date || a instanceof RegExp) {
    throw new Error('isDeepStrictEqual: the browser playground compares plain data only');
  }
  const keys = Reflect.ownKeys(a).filter(key => Object.prototype.propertyIsEnumerable.call(a, key));
  const other = Reflect.ownKeys(b).filter(key => Object.prototype.propertyIsEnumerable.call(b, key));
  return keys.length === other.length && keys.every(key => Object.prototype.propertyIsEnumerable.call(b, key)
    && isDeepStrictEqual(a[key], b[key]));
}

export function parseArgs() {
  throw new Error('parseArgs is not available in the browser playground');
}

export default { isDeepStrictEqual, parseArgs };
