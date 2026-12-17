// `node:crypto` for the playground's browser build.
export const randomUUID = () => globalThis.crypto.randomUUID();

export function createHash() {
  throw new Error('createHash is not available in the browser playground');
}

export default { randomUUID, createHash };
