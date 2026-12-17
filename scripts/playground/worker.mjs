// The playground's Worker (a module Worker): loads the compiler on the first request, then
// converts each request's files. The page terminates it to stop a conversion. Built by
// scripts/build-playground.mjs, which replaces the three file names below with the built ones.
import { convertProject, init, TYPESCRIPT_VERSION } from './engine.js';

const ENGINE_FILES = { wasm: './emitter.wasm', files: './files.json' };

const url = name => new URL(name, self.location.href);

async function load() {
  const started = performance.now();
  const response = await fetch(url(ENGINE_FILES.wasm));
  if (!response.ok) throw new Error(`could not load the emitter (${response.status})`);
  const wasm = await WebAssembly.compileStreaming(response).catch(async () =>
    WebAssembly.compile(await (await fetch(url(ENGINE_FILES.wasm))).arrayBuffer()));
  const files = await fetch(url(ENGINE_FILES.files)).then(reply => {
    if (!reply.ok) throw new Error(`could not load the TypeScript library (${reply.status})`);
    return reply.json();
  });
  init({ wasm, files });
  return performance.now() - started;
}

let loading;

self.onmessage = async ({ data }) => {
  if (data.type !== 'convert') return;
  loading ??= load();
  let loadMs;
  try {
    loadMs = await loading;
  } catch (error) {
    loading = undefined;
    self.postMessage({ type: 'failure', id: data.id, message: `The playground could not start: ${error.message}` });
    return;
  }
  self.postMessage({ type: 'started', id: data.id, loadMs, typescript: TYPESCRIPT_VERSION });
  try {
    const result = convertProject({ files: data.files, entry: data.entry, target: data.target });
    self.postMessage({ type: 'result', id: data.id, result });
  } catch (error) {
    self.postMessage({ type: 'failure', id: data.id, message: `The compiler failed: ${error?.stack ?? error}` });
  }
};
