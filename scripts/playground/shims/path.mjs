// `node:path` for the playground's browser build: Node's POSIX implementation (the volume is a
// POSIX tree rooted at `/`), with the same results for the calls the front end makes.

export const sep = '/';
export const delimiter = ':';

// `.` and `..` segments resolved; `allowAboveRoot` keeps leading `..` of a relative path.
function normalizeString(path, allowAboveRoot) {
  let result = '';
  let lastSegmentLength = 0;
  let lastSlash = -1;
  let dots = 0;
  for (let i = 0; i <= path.length; i++) {
    const code = i < path.length ? path[i] : '/';
    if (code === '/') {
      if (lastSlash === i - 1 || dots === 1) {
        // An empty or `.` segment.
      } else if (dots === 2) {
        if (result.length < 2 || lastSegmentLength !== 2 || !result.endsWith('..')) {
          if (result.length > 2) {
            const index = result.lastIndexOf('/');
            result = index === -1 ? '' : result.slice(0, index);
            lastSegmentLength = result.length - 1 - result.lastIndexOf('/');
            lastSlash = i;
            dots = 0;
            continue;
          } else if (result.length !== 0) {
            result = '';
            lastSegmentLength = 0;
            lastSlash = i;
            dots = 0;
            continue;
          }
        }
        if (allowAboveRoot) {
          result += result.length > 0 ? '/..' : '..';
          lastSegmentLength = 2;
        }
      } else {
        const segment = path.slice(lastSlash + 1, i);
        result += result.length > 0 ? `/${segment}` : segment;
        lastSegmentLength = i - lastSlash - 1;
      }
      lastSlash = i;
      dots = 0;
    } else if (code === '.' && dots !== -1) {
      dots++;
    } else {
      dots = -1;
    }
  }
  return result;
}

// The working directory of the front end in the playground (shims/process.mjs).
const cwd = () => '/project';

export function resolve(...paths) {
  let resolved = '';
  let absolute = false;
  for (let i = paths.length - 1; i >= -1 && !absolute; i--) {
    const path = i >= 0 ? paths[i] : cwd();
    if (typeof path !== 'string') throw new TypeError('The "path" argument must be of type string');
    if (path.length === 0) continue;
    resolved = `${path}/${resolved}`;
    absolute = path[0] === '/';
  }
  resolved = normalizeString(resolved, !absolute);
  if (absolute) return `/${resolved}`;
  return resolved.length > 0 ? resolved : '.';
}

export function normalize(path) {
  if (path.length === 0) return '.';
  const absolute = path[0] === '/';
  const trailing = path.endsWith('/');
  let result = normalizeString(path, !absolute);
  if (result.length === 0) {
    if (absolute) return '/';
    return trailing ? './' : '.';
  }
  if (trailing) result += '/';
  return absolute ? `/${result}` : result;
}

export const isAbsolute = path => path.length > 0 && path[0] === '/';

export function join(...paths) {
  const joined = paths.filter(path => path.length > 0).join('/');
  return joined.length === 0 ? '.' : normalize(joined);
}

export function relative(from, to) {
  if (from === to) return '';
  from = resolve(from);
  to = resolve(to);
  if (from === to) return '';
  const fromParts = from === '/' ? [] : from.slice(1).split('/');
  const toParts = to === '/' ? [] : to.slice(1).split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) common++;
  return [...fromParts.slice(common).map(() => '..'), ...toParts.slice(common)].join('/');
}

export function dirname(path) {
  if (path.length === 0) return '.';
  const absolute = path[0] === '/';
  let end = -1;
  let matchedSlash = true;
  for (let i = path.length - 1; i >= 1; --i) {
    if (path[i] === '/') {
      if (!matchedSlash) {
        end = i;
        break;
      }
    } else {
      matchedSlash = false;
    }
  }
  if (end === -1) return absolute ? '/' : '.';
  if (absolute && end === 1) return '//';
  return path.slice(0, end);
}

export function basename(path, suffix) {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end--;
  const start = path.lastIndexOf('/', end - 1) + 1;
  let base = path.slice(start, end);
  if (suffix !== undefined && base !== suffix && base.endsWith(suffix)) base = base.slice(0, base.length - suffix.length);
  return base;
}

export function extname(path) {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot);
}

export function parse(path) {
  const root = path.startsWith('/') ? '/' : '';
  const base = basename(path);
  const ext = extname(path);
  let dir = dirname(path);
  if (dir === '.' && !path.includes('/')) dir = '';
  return { root, dir, base, ext, name: ext ? base.slice(0, -ext.length) : base };
}

export function format({ dir, root, base, name, ext }) {
  const file = base ?? `${name ?? ''}${ext ?? ''}`;
  const folder = dir ?? root ?? '';
  if (!folder) return file;
  return folder === root ? `${folder}${file}` : `${folder}/${file}`;
}

export const toNamespacedPath = path => path;

const path = { sep, delimiter, resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, toNamespacedPath };
path.posix = path;
export const posix = path;
export default path;
