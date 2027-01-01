// Compiler hosts that parse TypeScript's own lib files (lib.*.d.ts beside the compiler) once per
// process and hand the same SourceFile to every program after that, as the language service's
// document registry does. A conversion parses and checks the default library (with the DOM, over
// a megabyte of declarations), so a process that converts many programs (the test helpers run
// the command line in-process, see src/cli.mjs) saves that parse each time.
//
// Lib files never change while the process runs. The declaration files of installed packages
// (`@types/node` is as large as lib.dom) are read each time, and parsed again only where their text
// is another. Project files are read and parsed afresh, since tests write different sources at the
// same paths, except while the files on disk are taken as unchanged (`withFilesUnchanged`). Binding a shared declaration file once is safe: it binds the same under every option,
// and each checker keeps its own node and symbol links.
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { isBundledDeclaration } from './host.mjs';
import { versionsOf } from './module-versions.mjs';

const libDirectory = resolve(dirname(ts.getDefaultLibFilePath({})));
const libFiles = new Map();
// By the same keys: the last parse of each installed declaration file, with the text it is of.
const installedFiles = new Map();
// What the disk answered, for every host made while `withFilesUnchanged` runs.
let unchanged;
// Runs `convert`, in which many programs may be converted, taking the files on disk as they are when
// first asked for.
// (Until the promise it returns settles.)
export async function withFilesUnchanged(convert) {
  const outer = unchanged;
  unchanged ??= { answers: new Map(), manifests: new Map(), declarations: new Set(), packages: new Map(),
    sources: new Map(), held: 0, modules: new Map() };
  try {
    return await convert();
  } finally {
    unchanged = outer;
  }
}
// The characters of project files kept parsed at a time (a parsed file takes some twenty times its text).
const HELD = 24_000_000;
// The module versions something is kept of, of each kind.
const MODULES_KEPT = 200_000;
// The packages typed for the programs so far (src/package-memo.mjs).
export const rememberedPackages = () => unchanged?.packages;
const answersOf = method => {
  if (!unchanged) return new Map();
  if (!unchanged.answers.has(method)) unchanged.answers.set(method, new Map());
  return unchanged.answers.get(method);
};
// `system` answering each question about which files exist once.
export function rememberingFiles(system) {
  const remembering = { ...system };
  for (const method of ['fileExists', 'directoryExists', ...unchanged ? ['realpath'] : []]) {
    const check = system[method];
    if (!check) continue;
    const seen = answersOf(method);
    remembering[method] = path => {
      if (!seen.has(path)) seen.set(path, check.call(system, path));
      return seen.get(path);
    };
  }
  return remembering;
}
const isInstalledDeclaration = fileName => /[\\/]node_modules[\\/].*\.d\.[cm]?ts$/u.test(fileName);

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
  if (unchanged) return rememberedDiagnostics(program);
  const files = filesApart(program);
  const checked = apart(program);
  if (!files) return ts.getPreEmitDiagnostics(checked);
  // This also includes configuration, option, global and declaration errors.
  return ts.sortAndDeduplicateDiagnostics(files.flatMap(file => ts.getPreEmitDiagnostics(checked, file)));
}

// The same errors (`ts.getPreEmitDiagnostics`), with those of each file as `fileErrors` has them.
function rememberedDiagnostics(program) {
  const files = filesApart(program) ?? program.getSourceFiles();
  const { declaration, composite } = program.getCompilerOptions();
  const errors = files.flatMap(file => [...fileErrors(program, file), ...(declaration || composite ? declarationErrors(program, file) : [])]);
  return ts.sortAndDeduplicateDiagnostics([...program.getConfigFileParsingDiagnostics(), ...program.getOptionsDiagnostics(),
    ...apart(program).getGlobalDiagnostics(), ...errors]);
}

// The files to check where the standard library need not be; undefined: all of them.
function filesApart(program) {
  const options = program.getCompilerOptions();
  if (options.target !== ts.ScriptTarget.ES2022 || options.lib || options.noLib
      || options.skipLibCheck || options.skipDefaultLibCheck !== undefined) return undefined;
  const files = [];
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(file) && isLibFile(file.fileName)) continue;
    // Our own host declarations are part of the compiler. Check them too.
    // Actual @types/node (and any other installed package) uses the full path.
    if (!isBundledDeclaration(file) && (file.isDeclarationFile || !ts.isExternalModule(file)
        || file.hasNoDefaultLib || file.libReferenceDirectives.length || file.moduleAugmentations?.length)) return undefined;
    files.push(file);
  }
  return files.length ? files : undefined;
}

// The version of each module of `program` (src/module-versions.mjs), while the files on disk are taken as
// unchanged, and what is kept of modules by it. Undefined where nothing is kept.
export function rememberedModules(program) {
  if (!unchanged) return undefined;
  const { of } = versionsOf(program, isAmbient);
  // (`kind`: what is kept.)
  return kind => {
    if (!unchanged.modules.has(kind)) unchanged.modules.set(kind, new Map());
    const kept = unchanged.modules.get(kind);
    return { has: file => kept.has(of(file)), get: file => kept.get(of(file)), set: (file, value) => void (kept.size > MODULES_KEPT && kept.clear(), kept.set(of(file), value)) };
  };
}

// `program` with a checker of its own. TypeScript lists the members of a union in the order its checker met
// them, so what a program is compiled to depends on what its checker was asked before. Questions some
// conversions skip, since another answered them, are asked of this one.
const twins = new WeakMap();
export function apart(program) {
  if (!twins.has(program)) {
    const options = program.getCompilerOptions();
    const host = createCompilerHost(options);
    host.getSourceFile = name => {
      const file = program.getSourceFile(name);
      return file?.redirectInfo?.unredirected ?? file;
    };
    const twin = ts.createProgram({ rootNames: program.getRootFileNames(), options, host, oldProgram: program });
    const files = program.getSourceFiles(), same = twin.getSourceFiles();
    twins.set(program, files.length === same.length && files.every((file, index) => file === same[index]) ? twin : program);
  }
  return twins.get(program);
}

// The errors TypeScript finds in the code of one file. Those of a module that another program had with
// the same version are given again, of this program's file.
export function fileErrors(program, file) {
  return moduleErrors(program, 'errors', file, () => [...apart(program).getSyntacticDiagnostics(file), ...apart(program).getSemanticDiagnostics(file)]);
}
const declarationErrors = (program, file) => moduleErrors(program, 'declarations', file, () => [...apart(program).getDeclarationDiagnostics(file)]);

function moduleErrors(program, kind, file, find) {
  const kept = rememberedModules(program)?.(kind);
  if (!kept) return find();
  if (kept.has(file)) {
    const found = kept.get(file).map(error => placed(error, name => program.getSourceFile(name)));
    if (!found.includes(undefined)) return found;
  }
  const found = find();
  kept.set(file, found.map(error => placed(error, source => source.fileName)));
  return found;
}
// An error with its file, and those of what it relates to, given by `fileOf`; undefined where there is none.
function placed(error, fileOf) {
  const file = error.file && fileOf(error.file);
  const related = error.relatedInformation?.map(item => placed(item, fileOf));
  if (error.file && !file || related?.includes(undefined)) return undefined;
  return { ...error, file, ...(related ? { relatedInformation: related } : {}) };
}

// Whether a file can declare something for files that do not import it.
const isAmbient = file => !ts.isExternalModule(file) || Boolean(file.moduleAugmentations?.length);

// `ts.createCompilerHost`, with lib files served from the process-wide cache.
export function createCompilerHost(options, setParentNodes) {
  const host = ts.createCompilerHost(options, setParentNodes);
  // Resolving each import probes the same parent directories and package
  // candidates. Only reuse existence checks within this compiler host. A new
  // conversion must see newly added, removed or renamed project files.
  Object.assign(host, rememberingFiles(host));
  // Resolution reads the same package.json for every import beneath it.
  const readFile = host.readFile;
  const manifests = unchanged?.manifests ?? new Map();
  host.readFile = (path, encoding) => {
    if (!/[\\/]package\.json$/u.test(path)) return readFile.call(host, path, encoding);
    if (!manifests.has(path)) manifests.set(path, readFile.call(host, path, encoding));
    return manifests.get(path);
  };
  const getSourceFile = host.getSourceFile;
  // (Options change what binding notes in a file.)
  const bound = unchanged && JSON.stringify(options);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    const installed = isInstalledDeclaration(fileName) && !isLibFile(fileName);
    const own = !installed && !isLibFile(fileName);
    if (shouldCreateNewSourceFile || own && !unchanged) {
      return getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    }
    // What changes the parse: the language version, the module format and JSDoc parsing (an
    // options object), and whether parent pointers are set.
    const parse = typeof languageVersionOrOptions === 'object'
      ? [languageVersionOrOptions.languageVersion, languageVersionOrOptions.impliedNodeFormat, languageVersionOrOptions.jsDocParsingMode]
      : [languageVersionOrOptions];
    // The name as given: a program records it on the file (`fileName`, `path`).
    const key = JSON.stringify([fileName, ...parse, Boolean(setParentNodes)]);
    if (own) {
      const { sources } = unchanged;
      const name = key + bound;
      if (!sources.has(name)) {
        const file = getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
        if (!file) return file;
        if ((unchanged.held += file.text.length) > HELD) {
          sources.clear();
          unchanged.held = file.text.length;
        }
        sources.set(name, file);
      }
      return sources.get(name);
    }
    if (installed) {
      const last = installedFiles.get(key);
      if (last && unchanged?.declarations.has(key)) return last.file;
      unchanged?.declarations.add(key);
      const text = host.readFile(fileName);
      if (last && last.text === text) return last.file;
      const file = getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
      if (file) installedFiles.set(key, { text, file });
      return file;
    }
    let file = libFiles.get(key);
    if (!file) {
      file = getSourceFile.call(host, fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
      if (file) libFiles.set(key, file);
    }
    return file;
  };
  return host;
}
