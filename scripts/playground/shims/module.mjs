// `node:module` for the playground's browser build. Which specifiers name built-in modules is
// Node's answer, taken when the bundle is built (scripts/build-playground.mjs defines both
// lists), so the front end classifies imports as the command line does. Nothing can be required.
/* global __TSR_BUILTIN_MODULES__, __TSR_BUILTIN_SPECIFIERS__ */
export const builtinModules = __TSR_BUILTIN_MODULES__;
const builtins = new Set(__TSR_BUILTIN_SPECIFIERS__);

export const isBuiltin = specifier => builtins.has(specifier);

export function createRequire() {
  return specifier => {
    throw new Error(`require('${specifier}') is not available in the browser playground`);
  };
}

// The source text of a function (`String(f)`) is Node's type stripping, which the browser does
// not have: such programs are rejected here, where the command line converts them.
export function stripTypeScriptTypes() {
  throw new Error('String() of a function needs Node.js\'s module.stripTypeScriptTypes, which the browser playground does not have');
}

export default { builtinModules, isBuiltin, createRequire, stripTypeScriptTypes };
