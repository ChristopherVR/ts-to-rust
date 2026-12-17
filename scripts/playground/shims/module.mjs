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

export default { builtinModules, isBuiltin, createRequire };
