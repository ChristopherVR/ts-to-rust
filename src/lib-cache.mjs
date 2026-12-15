// Compiler hosts that parse TypeScript's own lib files (lib.*.d.ts beside the compiler) once per
// process and hand the same SourceFile to every program after that, as the language service's
// document registry does. A conversion parses and checks the default library (with the DOM, over
// a megabyte of declarations), so a process that converts many programs (the test helpers run
// the command line in-process, see src/cli.mjs) saves that parse each time.
//
// Only lib files are cached: they never change while the process runs. Project and package
// files are read afresh, since tests write different sources at the same paths. Binding a shared
// lib file once is safe: declaration files bind the same under every option, and each checker
// keeps its own node and symbol links.
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

const libDirectory = resolve(dirname(ts.getDefaultLibFilePath({})));
const libFiles = new Map();

const isLibFile = fileName => {
  const path = resolve(fileName);
  return dirname(path) === libDirectory && /^lib\..*\.d\.ts$|^lib\.d\.ts$/u.test(path.slice(libDirectory.length + 1));
};

// `ts.createCompilerHost`, with lib files served from the process-wide cache.
export function createCompilerHost(options, setParentNodes) {
  const host = ts.createCompilerHost(options, setParentNodes);
  // Resolving each import probes the same parent directories and package
  // candidates. Only reuse existence checks within this compiler host. A new
  // conversion must see newly added, removed or renamed project files.
  for (const method of ['fileExists', 'directoryExists']) {
    const check = host[method];
    const seen = new Map();
    host[method] = path => {
      if (!seen.has(path)) seen.set(path, check.call(host, path));
      return seen.get(path);
    };
  }
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    if (shouldCreateNewSourceFile || !isLibFile(fileName)) {
      return getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    }
    // What changes the parse: the language version, the module format and JSDoc parsing (an
    // options object), and whether parent pointers are set.
    const parse = typeof languageVersionOrOptions === 'object'
      ? [languageVersionOrOptions.languageVersion, languageVersionOrOptions.impliedNodeFormat, languageVersionOrOptions.jsDocParsingMode]
      : [languageVersionOrOptions];
    // The name as given: a program records it on the file (`fileName`, `path`).
    const key = JSON.stringify([fileName, ...parse, Boolean(setParentNodes)]);
    let file = libFiles.get(key);
    if (!file) {
      file = getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
      if (file) libFiles.set(key, file);
    }
    return file;
  };
  return host;
}
