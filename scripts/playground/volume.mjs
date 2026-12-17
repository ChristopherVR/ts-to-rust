// The playground's file system: an in-memory POSIX tree that `node:fs` (shims/fs.mjs) and
// TypeScript's `ts.sys` (system.mjs) both read. It holds the TypeScript library files under
// /ts/lib, the front end's own declarations under /tsr/src, and the visitor's files under
// /project, which every conversion replaces.
import { dirname, resolve } from './shims/path.mjs';

export const PROJECT = '/project';

const files = new Map();
const directories = new Set(['/']);

function addDirectories(path) {
  for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) directories.add(dir);
}

export function writeFile(path, text) {
  const file = resolve(path);
  files.set(file, text);
  addDirectories(file);
}

export const readFile = path => files.get(resolve(path));
export const isFile = path => files.has(resolve(path));
export const isDirectory = path => directories.has(resolve(path));

export function removeFile(path) {
  files.delete(resolve(path));
}

/** The names of a directory's files and subdirectories. */
export function entries(path) {
  const dir = resolve(path);
  const prefix = dir === '/' ? '/' : `${dir}/`;
  const direct = name => name.startsWith(prefix) && name.length > prefix.length && !name.slice(prefix.length).includes('/');
  return {
    files: [...files.keys()].filter(direct).map(name => name.slice(prefix.length)).sort(),
    directories: [...directories].filter(direct).map(name => name.slice(prefix.length)).sort(),
  };
}

/** Replaces everything under /project with `project` (path relative to it -> text). */
export function setProject(project) {
  for (const name of [...files.keys()]) if (name.startsWith(`${PROJECT}/`)) files.delete(name);
  for (const name of [...directories]) if (name.startsWith(`${PROJECT}/`)) directories.delete(name);
  directories.add(PROJECT);
  for (const [name, text] of Object.entries(project)) writeFile(`${PROJECT}/${name}`, text);
}
