// What is noted about the nodes, symbols and files of the program being converted, by modules that
// keep it for longer than one analysis. Programs converted in one run share the files they are parsed
// from (src/lib-cache.mjs), so each conversion starts with nothing noted.
const states = [];

// A WeakMap or WeakSet (`Kind`) that is empty when a conversion starts.
export function perConversion(Kind) {
  let held = new Kind();
  states.push(() => { held = new Kind(); });
  return {
    has: key => held.has(key),
    get: key => held.get(key),
    set: (key, value) => void held.set(key, value),
    add: key => void held.add(key),
    delete: key => held.delete(key),
  };
}

export function startConversion() {
  for (const reset of states) reset();
}
