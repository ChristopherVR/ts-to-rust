// `node:url` for the playground's browser build: file URLs of the volume's POSIX paths.
export function fileURLToPath(url) {
  const parsed = typeof url === 'string' ? new URL(url) : url;
  if (parsed.protocol !== 'file:') throw new TypeError('The URL must be of scheme file');
  return decodeURIComponent(parsed.pathname);
}

export function pathToFileURL(path) {
  const url = new URL('file:///');
  url.pathname = path;
  return url;
}

export default { fileURLToPath, pathToFileURL };
