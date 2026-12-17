// `node:vm` for the playground's browser build. A browser has no synchronous way to evaluate
// code in a fresh JavaScript realm, so compile-time evaluation of module data
// (src/const-eval.mjs: computed tables, decorators) fails closed here, with the reason. The one
// other use, the names of a new realm's globals (src/transpile.mjs), is Node's list, taken when
// the bundle is built.
/* global __TSR_REALM_GLOBALS__ */

export const UNAVAILABLE = 'compile-time evaluation of module data needs a separate JavaScript realm (node:vm), '
  + 'which the browser playground does not have; the ts-to-rust command line converts this program';

const realmGlobals = () => {
  const object = Object.create(null);
  for (const name of __TSR_REALM_GLOBALS__) object[name] = undefined;
  return object;
};

export function runInNewContext(code) {
  if (code === 'globalThis') return realmGlobals();
  throw new Error(UNAVAILABLE);
}

export function createContext() {
  throw new Error(UNAVAILABLE);
}

export function runInContext() {
  throw new Error(UNAVAILABLE);
}

export default { runInNewContext, createContext, runInContext };
