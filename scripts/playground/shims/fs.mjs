// `node:fs` for the playground's browser build: the synchronous calls the front end makes,
// over the in-memory volume (volume.mjs).
import * as volume from '../volume.mjs';
import { resolve } from './path.mjs';

function missing(syscall, path) {
  const error = new Error(`ENOENT: no such file or directory, ${syscall} '${path}'`);
  error.code = 'ENOENT';
  error.syscall = syscall;
  error.path = path;
  return error;
}

const exists = path => volume.isFile(path) || volume.isDirectory(path);

export const existsSync = path => typeof path === 'string' && exists(path);

export function readFileSync(path, options) {
  const text = volume.readFile(String(path));
  if (text === undefined) throw missing('open', path);
  const encoding = typeof options === 'string' ? options : options?.encoding;
  return encoding ? text : new TextEncoder().encode(text);
}

export function realpathSync(path) {
  if (!exists(path)) throw missing('realpath', path);
  return resolve(path);
}
realpathSync.native = realpathSync;

class Stats {
  constructor(file, size) {
    this.file = file;
    this.size = size;
    this.mtimeMs = 0;
  }
  isFile() { return this.file; }
  isDirectory() { return !this.file; }
  isSymbolicLink() { return false; }
}

export function statSync(path, options) {
  if (volume.isFile(path)) return new Stats(true, new TextEncoder().encode(volume.readFile(path)).length);
  if (volume.isDirectory(path)) return new Stats(false, 0);
  if (options?.throwIfNoEntry === false) return undefined;
  throw missing('stat', path);
}
export const lstatSync = statSync;

export function readdirSync(path) {
  if (!volume.isDirectory(path)) throw missing('scandir', path);
  const { files, directories } = volume.entries(path);
  return [...files, ...directories].sort();
}

export function writeFileSync(path, data) {
  volume.writeFile(path, typeof data === 'string' ? data : new TextDecoder().decode(data));
}

export function unlinkSync(path) {
  if (!volume.isFile(path)) throw missing('unlink', path);
  volume.removeFile(path);
}

export function renameSync(from, to) {
  const text = volume.readFile(from);
  if (text === undefined) throw missing('rename', from);
  volume.writeFile(to, text);
  volume.removeFile(from);
}

export function mkdirSync() {}
export function rmdirSync() {}

export default { existsSync, readFileSync, realpathSync, statSync, lstatSync, readdirSync, writeFileSync, unlinkSync, renameSync, mkdirSync, rmdirSync };
