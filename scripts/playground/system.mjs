// TypeScript's `ts.sys` over the playground's in-memory volume, installed when this module
// loads: the browser build imports it before the front end, whose modules read `ts.sys` (and
// the default library's location) as they load.
import ts from 'typescript';
import { resolve } from './shims/path.mjs';
import * as volume from './volume.mjs';

/** Where TypeScript's library files are: the default library is found beside the compiler. */
export const LIB_DIRECTORY = '/ts/lib';

const system = {
  args: [],
  newLine: '\n',
  useCaseSensitiveFileNames: true,
  write() {},
  writeOutputIsTTY: () => false,
  readFile: path => volume.readFile(path),
  writeFile: (path, text) => volume.writeFile(path, text),
  resolvePath: path => resolve(path),
  fileExists: path => volume.isFile(path),
  directoryExists: path => volume.isDirectory(path),
  createDirectory() {},
  getExecutingFilePath: () => `${LIB_DIRECTORY}/typescript.js`,
  getCurrentDirectory: () => volume.PROJECT,
  getDirectories: path => volume.entries(path).directories,
  readDirectory: (path, extensions, excludes, includes, depth) => ts.matchFiles(path, extensions, excludes, includes,
    true, volume.PROJECT, depth, dir => volume.entries(dir), name => resolve(name)),
  realpath: path => resolve(path),
  getEnvironmentVariable: () => '',
  getModifiedTime: () => new Date(0),
  setModifiedTime() {},
  deleteFile: path => volume.removeFile(path),
  exit(code) {
    throw new Error(`TypeScript exited with code ${code}`);
  },
};

ts.setSys(system);
