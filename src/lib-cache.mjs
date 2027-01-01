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
import { isBundledDeclaration } from './host.mjs';

const libDirectory = resolve(dirname(ts.getDefaultLibFilePath({})));
const libFiles = new Map();

const isLibFile = fileName => {
  const path = resolve(fileName);
  return dirname(path) === libDirectory && /^lib\..*\.d\.ts$|^lib\.d\.ts$/u.test(path.slice(libDirectory.length + 1));
};

// External modules cannot affect the installed standard library unless they
// augment it. In the ordinary ES2022 configuration, check every application
// file against those declarations without rechecking the declarations against
// one another. Keep TypeScript's whole-program check for custom libraries,
// user declaration files, scripts and augmentations (errors can land in lib.d.ts).
export function preEmitDiagnostics(program) {
  const options = program.getCompilerOptions();
  if (options.target !== ts.ScriptTarget.ES2022 || options.lib || options.noLib
      || options.skipLibCheck || options.skipDefaultLibCheck !== undefined) {
    return ts.getPreEmitDiagnostics(program);
  }
  const files = [];
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(file) && isLibFile(file.fileName)) continue;
    // Our own host declarations are part of the compiler. Check them too.
    // Actual @types/node (and any other installed package) uses the full path.
    if (!isBundledDeclaration(file) && (file.isDeclarationFile || !ts.isExternalModule(file)
        || file.hasNoDefaultLib || file.libReferenceDirectives.length || file.moduleAugmentations?.length)) {
      return ts.getPreEmitDiagnostics(program);
    }
    files.push(file);
  }
  if (!files.length) return ts.getPreEmitDiagnostics(program);
  // This also includes configuration, option, global and declaration errors.
  return ts.sortAndDeduplicateDiagnostics(files.flatMap(file => ts.getPreEmitDiagnostics(program, file)));
}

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
  // Resolution reads the same package.json for every import beneath it.
  const readFile = host.readFile;
  const manifests = new Map();
  host.readFile = (path, encoding) => {
    if (!/[\\/]package\.json$/u.test(path)) return readFile.call(host, path, encoding);
    if (!manifests.has(path)) manifests.set(path, readFile.call(host, path, encoding));
    return manifests.get(path);
  };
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
