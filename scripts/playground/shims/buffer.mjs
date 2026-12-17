// The `Buffer` global the front end mentions, for the playground's browser build; esbuild
// injects it in place of every free `Buffer`. Only the JavaScript lane (packages compiled from
// source, which the playground does not offer) calls these; src/js-eval.mjs collects them as
// it loads, so they must exist.
const unavailable = name => {
  const fn = () => {
    throw new Error(`Buffer.${name} is not available in the browser playground`);
  };
  Object.defineProperty(fn, 'name', { value: name });
  return fn;
};

export const Buffer = {
  alloc: unavailable('alloc'),
  from: unavailable('from'),
  isBuffer: () => false,
  byteLength: text => new TextEncoder().encode(text).length,
};
