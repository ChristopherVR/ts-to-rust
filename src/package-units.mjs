// Compilation units: the program, and each TypeScript package compiled from its own source.
//
// A package named with `--package-source NAME=DIR` is a unit of its own. Its `DIR/tsconfig.json`
// supplies its compiler options, and its files are type-checked and lowered by a program made
// with those options, never with the importing program's. The importing program sees the package
// as a consumer of the published package would: through the declaration files emitted from the
// package's program (its declaration surface), checked under the importer's options. A file
// belongs to the unit whose root contains it, however it is reached (the package name, tsconfig
// paths or a workspace link): an import that resolves into a package root resolves to the
// declaration of the file it names.
//
// Lowering is one pass over every unit's modules. `unitContext` gives it a checker that
// answers each question with the checker of the unit that owns the node, type, signature or
// symbol asked about, and maps declarations of the surface to the package declarations they
// were emitted from, so a class, function or constant has one identity on both sides of the
// boundary (its declaring source file and name).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { perConversion } from './conversion-state.mjs';
import { isCompiledPackageFile } from './js-lane.mjs';
import { createCompilerHost, preEmitDiagnostics } from './lib-cache.mjs';
import { selectExport, splitPackage } from './package-resolution.mjs';

// Source file of a package unit -> the unit's description, appended to lowering errors.
export const unitNotes = perConversion(WeakMap);

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/u;
const declarationFile = /\.d\.(?:ts|mts|cts)$/u;

// Options every unit is checked with: its own configuration, plus what lowering needs (strict
// null checks, no implicit `any`), without plugins, ambient type packages or emit.
export function unitOptions(configured = {}) {
  return {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    ...configured,
    types: [], strict: true, strictNullChecks: true, noImplicitAny: true,
    noCheck: false, noUnusedLocals: false, noUnusedParameters: false,
    allowJs: false, noEmit: true,
  };
}

// The options that change what a checked program means, for diagnostics.
export function describeOptions(options) {
  const flag = name => name + (options[name] ? ' on' : ' off');
  return [flag('exactOptionalPropertyTypes'), flag('noUncheckedIndexedAccess'),
    'module ' + (ts.ModuleKind[options.module] ?? 'default'),
    'moduleResolution ' + (ts.ModuleResolutionKind[options.moduleResolution] ?? 'default')].join(', ');
}

function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

const inside = (root, file) => {
  const name = relative(root, file);
  return name === '' || !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
};

// `--package-source NAME=DIR` entries.
export function parsePackageSources(entries = []) {
  const seen = new Set();
  return entries.map(entry => {
    const at = entry.indexOf('=');
    const name = at > 0 ? entry.slice(0, at) : '';
    const dir = at > 0 ? entry.slice(at + 1) : '';
    if (!packageName.test(name) || !dir) throw new Error('Expected --package-source NAME=DIR: ' + entry);
    if (seen.has(name)) throw new Error('Package source named twice: ' + name);
    seen.add(name);
    return { name, dir: resolve(dir) };
  });
}

// Loaded units, reused while their configuration and sources (and the units they import) are
// unchanged (a probe compiles many entries against the same packages). The command line starts
// each run with an empty cache (src/cli.mjs), as a new process would: the stamp is sizes and
// modification times, which a test rewriting a package in place within a clock tick could fool.
const cache = new Map();

export function resetUnitCache() {
  cache.clear();
}

function signature(paths) {
  return paths.map(path => {
    try {
      const stat = statSync(path);
      return path + ':' + stat.size + ':' + stat.mtimeMs;
    } catch {
      return path + ':missing';
    }
  }).join('\n');
}

// A package's configuration: its manifest and tsconfig, parsed (not yet checked).
function configurePackage({ name, dir }) {
  const root = resolve(dir);
  const configPath = join(root, 'tsconfig.json');
  const manifestPath = join(root, 'package.json');
  const where = `package source ${name} (${root})`;
  if (!existsSync(configPath)) throw new Error(`${where}: no tsconfig.json supplies its compiler options`);
  if (!existsSync(manifestPath)) throw new Error(`${where}: no package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.name !== name) throw new Error(`${where}: package.json names ${JSON.stringify(manifest.name)}`);
  const configErrors = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => configErrors.push(error),
  });
  const errors = [...configErrors, ...(parsed?.errors ?? [])];
  if (!parsed || errors.length) throw new Error(`${where}: ${errors.map(formatDiagnostic).join('\n')}`);
  const options = unitOptions(parsed.options);
  const header = `package ${name} (${configPath}; ${describeOptions(options)})`;
  return { name, root, configPath, manifestPath, manifest, parsed, options, header };
}

// Checks one package under its own options and emits its declaration surface. `hostFor` makes
// the compiler host of its program, through which the package sees the packages it imports
// (their surfaces, or the typed modules of JavaScript packages).
function checkPackage(config, hostFor, dependencies) {
  const { name, root, configPath, manifestPath, manifest, parsed, options, header } = config;
  const key = JSON.stringify([name, root]);
  const stamp = signature([configPath, manifestPath, ...parsed.fileNames]);
  const known = cache.get(key);
  if (known?.stamp === stamp && known.dependencies.every(([dependency, unit]) => dependencies.load(dependency) === unit)) {
    return known.unit;
  }
  // The declaration surface is what `tsc` would write for the package: the same paths, emitted
  // from the same checked program (declaration emit adds its own checks).
  const programOptions = {
    ...options, noEmit: false, declaration: true, emitDeclarationOnly: true, declarationMap: false,
    sourceMap: false, inlineSourceMap: false, composite: false, incremental: false, tsBuildInfoFile: undefined,
  };
  const imported = [];
  const host = hostFor(programOptions, unit => imported.push(unit));
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: programOptions, host });
  // The typed modules of JavaScript packages are part of the program but not of the package:
  // they need not be under its `rootDir`, and no declarations are emitted for them.
  const compiled = program.getSourceFiles().filter(isCompiledPackageFile).map(file => resolve(file.fileName));
  const outsideRoot = diagnostic => diagnostic.code === 6059
    && compiled.some(path => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').includes(`File '${path}' is not under 'rootDir'`));
  const diagnostics = preEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error && !outsideRoot(d));
  if (diagnostics.length) {
    throw new Error(`${header} does not type-check under its own options:\n${diagnostics.map(formatDiagnostic).join('\n')}`);
  }
  const surfaces = new Map();
  const own = file => !file.isDeclarationFile && inside(root, resolve(file.fileName));
  const emitErrors = [];
  for (const file of program.getSourceFiles().filter(own)) {
    const emitted = program.emit(file, (fileName, text, _bom, _onError, sourceFiles) => {
      // (The emitter passes the transformed file; the declarations are those of the original.)
      const source = sourceFiles?.length === 1 ? program.getSourceFile(sourceFiles[0].fileName) : undefined;
      if (declarationFile.test(fileName) && source) surfaces.set(resolve(fileName), { text, source });
    }, undefined, true);
    emitErrors.push(...emitted.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error));
  }
  if (emitErrors.length) {
    throw new Error(`${header}: its declarations cannot be emitted:\n${emitErrors.map(formatDiagnostic).join('\n')}`);
  }
  for (const file of program.getSourceFiles()) if (own(file)) unitNotes.set(file, ` [in ${header}]`);
  const surfaceOfSource = new Map([...surfaces].map(([path, surface]) => [resolve(surface.source.fileName), path]));
  const unit = { name, root, configPath, manifest, options, program, checker: program.getTypeChecker(), header,
    surfaces, surfaceOfSource, imports: [...new Set(imported)] };
  // A package that sees compiled JavaScript packages depends on what the program imports from
  // them, so it is checked again for each program.
  if (!program.getSourceFiles().some(isCompiledPackageFile)) {
    cache.set(key, { stamp, unit, dependencies: unit.imports.map(dependency => [dependency.name, dependency]) });
  }
  return unit;
}

// Units of every `--package-source` entry. A package may import its own files by relative
// paths, other packages compiled from source by name (through their declaration surfaces,
// checked under its own options, as the program sees them), and JavaScript packages compiled
// from source by name (`baseHost` serves their typed modules). Packages that import each other
// in a cycle fail.
export function loadUnits(entries, baseHost = options => createCompilerHost(options)) {
  const configs = parsePackageSources(entries).map(configurePackage);
  for (const a of configs) {
    for (const b of configs) {
      if (a !== b && inside(a.root, b.root)) throw new Error(`package source ${b.name} is inside package source ${a.name}`);
    }
  }
  const ownerConfig = file => configs.find(config => inside(config.root, resolve(file)));
  const loaded = new Map();
  const loading = [];
  const dependencies = { load: name => load(configs.find(config => config.name === name)) };
  function load(config) {
    if (!config) return undefined;
    if (loaded.has(config.name)) return loaded.get(config.name);
    if (loading.includes(config)) {
      throw new Error(`packages compiled from source import each other in a cycle: ${[...loading.slice(loading.indexOf(config)), config].map(c => c.name).join(' -> ')}`);
    }
    loading.push(config);
    try {
      const unit = checkPackage(config, (options, imported) => wrapHost(baseHost(options), options, config, imported), dependencies);
      // A package's own imports stay inside its root, or reach other packages by name.
      for (const file of unit.program.getSourceFiles()) {
        if (file.isDeclarationFile || unit.program.isSourceFileDefaultLibrary(file) || isCompiledPackageFile(file)) continue;
        if (!inside(unit.root, resolve(file.fileName))) {
          throw new Error(`${unit.header}: ${file.fileName} is outside the package root; a package compiled from source imports its own files by relative paths and other packages by name`);
        }
      }
      loaded.set(config.name, unit);
      return unit;
    } finally {
      loading.pop();
    }
  }

  // The surface declaration a package import names, from the package's manifest as a consumer
  // resolves it (exports with the `types` condition first, then types/typings/main).
  function surfaceFor(unit, specifier, mode, options) {
    const fail = message => { throw new Error(`${unit.header}: import '${specifier}': ${message}`); };
    const spec = splitPackage(specifier);
    if (!spec) fail('invalid package specifier');
    const { manifest } = unit;
    let target;
    if (manifest.exports !== undefined) {
      const conditions = new Set(['types', mode === ts.ModuleKind.CommonJS ? 'require' : 'import', ...(options.customConditions ?? [])]);
      target = selectExport(manifest.exports, spec.key, conditions, fail);
      if (typeof target !== 'string') fail('the package exports no such subpath');
    } else if (spec.key === '.') {
      target = manifest.types ?? manifest.typings ?? manifest.main ?? './index.js';
    } else {
      target = spec.key;
    }
    let path = resolve(unit.root, target);
    if (!inside(unit.root, path)) fail('the export target escapes the package');
    if (!declarationFile.test(path)) {
      const swapped = path.replace(/\.(m|c)?(?:js|ts)$/u, (_, kind) => `.d.${kind ?? ''}ts`);
      path = unit.surfaceOfSource.get(path) ?? (unit.surfaces.has(swapped) ? swapped : undefined)
        ?? [path + '.d.ts', join(path, 'index.d.ts')].find(candidate => unit.surfaces.has(candidate));
    }
    if (!path || !unit.surfaces.has(path)) fail(`${target} is not a declaration emitted from the package's sources`);
    return path;
  }

  // A program's host (the importing program's, or a package's own, `self`): the roots of the
  // other packages are seen through their surfaces, loading them on first use.
  function wrapHost(host, options, self, imported = () => {}) {
    const unitAt = path => {
      const config = ownerConfig(path);
      if (!config || config === self) return undefined;
      const unit = load(config);
      imported(unit);
      return unit;
    };
    const surface = path => {
      const full = resolve(path);
      return unitAt(full)?.surfaces.get(full);
    };
    const created = new Map();
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
      const found = surface(fileName);
      if (!found) return getSourceFile(fileName, languageVersion, onError, shouldCreate);
      if (!created.has(fileName)) created.set(fileName, ts.createSourceFile(fileName, found.text, languageVersion, true, ts.ScriptKind.TS));
      return created.get(fileName);
    };
    const fileExists = host.fileExists.bind(host);
    // Package sources stay visible to resolution (tsconfig paths may name them); every
    // resolution into a package root is then mapped to a surface declaration below.
    host.fileExists = fileName => Boolean(surface(fileName)) || fileExists(fileName);
    const readFile = host.readFile.bind(host);
    host.readFile = fileName => surface(fileName)?.text ?? readFile(fileName);
    const directoryExists = host.directoryExists?.bind(host);
    host.directoryExists = dir => {
      const full = resolve(dir);
      const unit = unitAt(full);
      if (unit && [...unit.surfaces.keys()].some(path => inside(full, path))) return true;
      return directoryExists ? directoryExists(dir) : ts.sys.directoryExists(dir);
    };
    const base = host.resolveModuleNameLiterals?.bind(host);
    const moduleCache = ts.createModuleResolutionCache(host.getCurrentDirectory(), name => host.getCanonicalFileName(name), options);
    host.resolveModuleNameLiterals = (literals, containingFile, redirected, compilerOptions, containingSource, reused) => {
      const defaults = base ? base(literals, containingFile, redirected, compilerOptions, containingSource, reused)
        : literals.map(literal => ts.resolveModuleName(literal.text, containingFile, compilerOptions, host, moduleCache, redirected,
          ts.getModeForUsageLocation(containingSource, literal, compilerOptions)));
      return literals.map((literal, index) => {
        const named = splitPackage(literal.text);
        const config = named && configs.find(candidate => candidate.name === named.name);
        if (config && config !== self) {
          const unit = load(config);
          imported(unit);
          const path = surfaceFor(unit, literal.text, ts.getModeForUsageLocation(containingSource, literal, compilerOptions), compilerOptions);
          return { resolvedModule: { resolvedFileName: path, extension: ts.Extension.Dts, isExternalLibraryImport: false } };
        }
        const resolved = defaults[index];
        const target = resolved?.resolvedModule?.resolvedFileName;
        const into = target && unitAt(target);
        if (into) {
          // Reached through paths, a workspace link or a relative import (also one between
          // surface declarations): the file's surface, never the package's own source.
          const full = resolve(target);
          const path = into.surfaces.has(full) ? full : into.surfaceOfSource.get(full);
          if (!path) throw new Error(`${containingFile}: import '${literal.text}' resolves to ${target}, which is not a compiled source of ${into.header}`);
          return { resolvedModule: { resolvedFileName: path, extension: ts.Extension.Dts, isExternalLibraryImport: false } };
        }
        return resolved;
      });
    };
    return host;
  }

  const packages = configs.map(load);
  const owner = file => packages.find(unit => inside(unit.root, resolve(file)));
  return { packages, owner, wrapHost: (host, options) => wrapHost(host, options, undefined) };
}

// The TypeScript files of each `--package-source` package (its tsconfig's files), without
// checking them: the modules that may import JavaScript packages compiled from source.
export function packageSourceFiles(entries) {
  return parsePackageSources(entries).flatMap(entry => configurePackage(entry).parsed.fileNames);
}

// The lowering view over the importing program and every package unit.
export function unitContext(program, units) {
  const app = { program, checker: program.getTypeChecker(), options: program.getCompilerOptions() };
  const owners = new Map();
  for (const unit of units.packages) for (const file of unit.program.getSourceFiles()) owners.set(file, unit);
  for (const file of program.getSourceFiles()) owners.set(file, app);
  // Surface source file (of the importing program, or of a package importing another) ->
  // package source file it was emitted from.
  const sourceOfSurface = new Map();
  for (const [files, self] of [[program.getSourceFiles(), undefined],
    ...units.packages.map(unit => [unit.program.getSourceFiles(), unit])]) {
    for (const file of files) {
      const unit = units.owner(file.fileName);
      if (!unit || unit === self) continue;
      const surface = unit.surfaces.get(resolve(file.fileName));
      if (surface) sourceOfSurface.set(file, { unit, source: surface.source });
      else throw new Error(`${file.fileName} is inside ${unit.header} but is not one of its declarations`);
    }
  }
  const unitOf = file => owners.get(file) ?? app;
  let recent = app;
  const isSymbol = value => value && typeof value === 'object' && 'escapedName' in value;
  const isNode = value => value && typeof value === 'object' && typeof value.kind === 'number' && typeof value.pos === 'number';
  function checkerOf(arg) {
    if (arg?.checker) return arg.checker;
    if (isSymbol(arg)) {
      const declaration = arg.declarations?.[0] ?? arg.valueDeclaration;
      if (declaration) return unitOf(declaration.getSourceFile()).checker;
      return arg.links?.type?.checker ?? recent.checker;
    }
    if (isNode(arg)) {
      recent = unitOf(arg.getSourceFile());
      return recent.checker;
    }
    return recent.checker;
  }

  // The package declaration a surface declaration was emitted from (same source file, same
  // name path), or undefined when `node` is not in a surface.
  const nameText = node => node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)
    || ts.isPrivateIdentifier(node.name) || ts.isNumericLiteral(node.name)) ? node.name.text : undefined;
  const isStatic = node => Boolean(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static);
  const memberKind = node => ts.isMethodDeclaration(node) || ts.isMethodSignature(node) ? 'method'
    : ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isParameter(node) ? 'property'
      : ts.isGetAccessor(node) ? 'get' : ts.isSetAccessor(node) ? 'set' : ts.isConstructorDeclaration(node) ? 'constructor'
        : ts.isEnumMember(node) ? 'enum' : undefined;
  const statementKind = node => ts.isClassDeclaration(node) ? 'class' : ts.isFunctionDeclaration(node) ? 'function'
    : ts.isInterfaceDeclaration(node) ? 'interface' : ts.isTypeAliasDeclaration(node) ? 'type'
      : ts.isEnumDeclaration(node) ? 'enum' : ts.isModuleDeclaration(node) ? 'module' : undefined;
  const sourceDeclarations = new Map();
  function sourceDeclaration(node) {
    if (sourceDeclarations.has(node)) return sourceDeclarations.get(node);
    const file = node.getSourceFile();
    const mapping = sourceOfSurface.get(file);
    if (!mapping) return undefined;
    let found;
    const source = mapping.source;
    const nth = (list, item, candidates) => candidates[list.indexOf(item)];
    if (ts.isSourceFile(node)) found = source;
    else if (ts.isVariableDeclaration(node) && ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent)) {
      found = source.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations)
        .find(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === nameText(node));
    } else if (ts.isExportSpecifier(node)) {
      const specifier = node.parent.parent.moduleSpecifier;
      found = source.statements.filter(ts.isExportDeclaration)
        .filter(declaration => (declaration.moduleSpecifier?.text ?? null) === (specifier?.text ?? null))
        .flatMap(declaration => declaration.exportClause && ts.isNamedExports(declaration.exportClause) ? declaration.exportClause.elements : [])
        .find(element => element.name.text === node.name.text);
    } else if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportClause(node)) {
      found = source.statements.filter(ts.isImportDeclaration).flatMap(declaration => {
        const clause = declaration.importClause;
        if (!clause) return [];
        const bindings = clause.namedBindings;
        return [...(clause.name ? [clause] : []), ...(bindings && ts.isNamespaceImport(bindings) ? [bindings]
          : bindings ? bindings.elements : [])];
      }).find(binding => binding.name?.text === node.name?.text && binding.kind === node.kind);
    } else if (statementKind(node) && ts.isSourceFile(node.parent)) {
      const kind = statementKind(node);
      const same = statements => statements.filter(statement => statementKind(statement) === kind && nameText(statement) === nameText(node));
      found = nth(same(file.statements), node, same(source.statements));
    } else if (memberKind(node) && node.parent && (ts.isClassDeclaration(node.parent) || ts.isInterfaceDeclaration(node.parent)
        || ts.isEnumDeclaration(node.parent))) {
      const owner = sourceDeclaration(node.parent);
      const kind = memberKind(node);
      const members = parent => {
        const list = [...parent.members];
        // A parameter property is a property of its class.
        if (ts.isClassDeclaration(parent)) {
          for (const member of parent.members) {
            if (ts.isConstructorDeclaration(member) && member.body) {
              list.push(...member.parameters.filter(parameter => ts.isParameterPropertyDeclaration(parameter, member)));
            }
          }
        }
        return list.filter(member => memberKind(member) === kind && nameText(member) === nameText(node)
          && (kind === 'enum' || ts.isParameter(member) || isStatic(member) === isStatic(node)));
      };
      // Overloads keep their order (an implementation after them has no surface declaration).
      if (owner) found = nth(members(node.parent), node, members(owner));
    } else if (ts.isParameter(node) && node.parent && ts.isFunctionLike(node.parent)) {
      const owner = sourceDeclaration(node.parent);
      found = owner?.parameters?.[node.parent.parameters.indexOf(node)];
    }
    sourceDeclarations.set(node, found);
    return found;
  }

  const sourceSymbols = new Map();
  function sourceSymbol(symbol) {
    if (!sourceSymbols.has(symbol)) sourceSymbols.set(symbol, findSourceSymbol(symbol));
    return sourceSymbols.get(symbol);
  }
  function findSourceSymbol(symbol) {
    const declaration = symbol?.declarations?.[0];
    if (!declaration || !sourceOfSurface.has(declaration.getSourceFile())) return symbol;
    const found = sourceDeclaration(declaration);
    if (!found) return symbol;
    const checker = unitOf(found.getSourceFile()).checker;
    if (ts.isSourceFile(found)) return found.symbol;
    if (ts.isParameter(found) && symbol.flags & ts.SymbolFlags.Property) {
      return checker.getSymbolsOfParameterPropertyDeclaration(found, found.name.text)[1] ?? symbol;
    }
    if (ts.isExportSpecifier(found) || ts.isImportSpecifier(found) || ts.isNamespaceImport(found) || ts.isImportClause(found)) {
      return found.symbol ?? symbol;
    }
    return (found.name && checker.getSymbolAtLocation(found.name)) ?? found.symbol ?? symbol;
  }

  // Map keys (symbols and declarations) by their package identity.
  function key(value) {
    if (isSymbol(value)) return sourceSymbol(value);
    if (isNode(value) && sourceOfSurface.has(value.getSourceFile())) return sourceDeclaration(value) ?? value;
    return value;
  }

  const identityResults = new Set(['getSymbolAtLocation', 'getAliasedSymbol', 'getImmediateAliasedSymbol',
    'getShorthandAssignmentValueSymbol', 'getExportSymbolOfSymbol']);
  const translate = symbol => symbol && !(symbol.flags & ts.SymbolFlags.Transient) ? sourceSymbol(symbol) : symbol;
  const methods = new Map();
  const checker = new Proxy(app.checker, {
    get(target, property) {
      const original = target[property];
      if (typeof original !== 'function') return original;
      if (!methods.has(property)) {
        methods.set(property, (...args) => {
          const chosen = checkerOf(property === 'getTypeOfSymbolAtLocation' ? args[1] : args[0]);
          const result = chosen[property](...args);
          if (identityResults.has(property)) return translate(result);
          if (property === 'getExportsOfModule') return result.map(translate);
          return result;
        });
      }
      return methods.get(property);
    },
  });

  return {
    checker,
    key,
    isDefaultLibrary: file => unitOf(file).program.isSourceFileDefaultLibrary(file),
    optionsOf: file => unitOf(file).options,
    // The package unit a source file belongs to (undefined for the importing program).
    packageOf: file => {
      const unit = unitOf(file);
      return unit === app ? undefined : unit;
    },
  };
}

// A map whose keys are symbols or declarations, identified across unit boundaries.
export class UnitMap extends Map {
  constructor(key) {
    super();
    this.key = key;
  }
  get(item) { return super.get(this.key(item)); }
  set(item, value) { return super.set(this.key(item), value); }
  has(item) { return super.has(this.key(item)); }
  delete(item) { return super.delete(this.key(item)); }
}
