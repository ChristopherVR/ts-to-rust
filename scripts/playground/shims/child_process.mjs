// `node:child_process` for the playground's browser build: there are no processes to run. The
// front end runs one in two places: the native emitter (the playground calls the WebAssembly
// emitter directly instead) and Node's ESM resolver for `import.meta.resolve`, which fails
// closed with this reason.
export function spawnSync() {
  return {
    status: null,
    stdout: '',
    stderr: '',
    error: new Error('the browser playground cannot run Node.js (import.meta.resolve needs its resolver); the ts-to-rust command line converts this program'),
  };
}

export default { spawnSync };
