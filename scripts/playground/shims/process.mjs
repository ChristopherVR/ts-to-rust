// The `process` global the front end reads (environment switches, the working directory), for
// the playground's browser build; esbuild injects it in place of every free `process`. It says
// `browser: true`, so TypeScript does not take the page for Node.js. `features.require_module` is
// that of the Node.js that built the bundle (scripts/build-playground.mjs defines it).
/* global __TSR_REQUIRE_MODULE__ */
export const process = {
  browser: true,
  env: {},
  argv: [],
  platform: 'linux',
  versions: {},
  features: { require_module: __TSR_REQUIRE_MODULE__ },
  execPath: '/node',
  cwd: () => '/project',
  stdout: { write() { return true; } },
  stderr: { write() { return true; } },
};
