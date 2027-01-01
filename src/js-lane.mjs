// The JavaScript lane: compile selected CommonJS packages from their own source.
//
//   1. src/js-packages.mjs loads the package's module graph (static relative requires).
//   2. src/js-model.mjs reads modules, exports, functions and constructor functions.
//   3. src/infer.mjs infers a type for every binding, parameter, property and result.
//   4. src/js-emit.mjs lowers each module to a typed TypeScript module.
// The single hook into the rest of the compiler is the compiler host: it serves those typed
// modules in place of the JavaScript and resolves the package name to the typed entry, so
// the checker verifies every inferred type and the normal TypeScript lowering compiles them.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { perConversion } from './conversion-state.mjs';
import { builtinPackageMap, loadPackage } from './js-packages.mjs';
import { buildModel, jsFail } from './js-model.mjs';
import { callerArguments, coverage, inferTypes } from './infer.mjs';
import { deadMethods } from './js-liveness.mjs';
import { emitPackage, mapPosition, virtualPath } from './js-emit.mjs';
import { refusedDestructured } from './js-rewrites.mjs';
import { apart, createCompilerHost, preEmitDiagnostics } from './lib-cache.mjs';
import { typedOnce } from './package-memo.mjs';
import { packageStore } from './package-store.mjs';
import { applyEdits } from './source-edits.mjs';
import { rewriteUndeclaredMembers, unreadableView } from './undeclared-members.mjs';

// Typed module source file -> its JavaScript origin, for diagnostics.
const origins = new WeakMap();

// Modules whose program text the compiler rewrote (decorators and mixins, src/class-rewrite.mjs).
const rewritten = perConversion(WeakMap);
export function setRewrittenOrigin(sourceFile, file) {
  rewritten.set(sourceFile, file);
}

export function originOf(sourceFile, position) {
  const file = origins.get(sourceFile) ?? rewritten.get(sourceFile);
  if (!file) return undefined;
  const js = file.source;
  const mapped = mapPosition(file, position);
  if (rewritten.has(js)) return originOf(js, mapped);
  const { line, character } = js.getLineAndCharacterOfPosition(mapped);
  return { fileName: file.origin, line, character };
}

export function isCompiledPackageFile(sourceFile) {
  return origins.has(sourceFile);
}

// Whether a package's class has a conversion method (`toString`) the compiled class leaves out,
// because nothing in the package or the program was seen to call it.
export function omitsConversion(declaration, key) {
  return Boolean(declaration?.name && origins.get(declaration.getSourceFile())?.omitted?.includes(`${declaration.name.text}.${key}`));
}

// A missing handler error names the original JavaScript expression, before
// table renaming and TypeScript non-null assertions.
export function originalCalleeText(call) {
  const file = origins.get(call.getSourceFile());
  if (file) {
    const start = mapPosition(file, call.getStart());
    const token = ts.getTokenAtPosition(file.source, start);
    const original = ts.findAncestor(token, node => ts.isCallExpression(node) && node.getStart() === start);
    if (original) return original.expression.getText();
  }
  return call.expression.getText().replace(/!(?=\[|$)/gu, '');
}

const inferenceOptions = {
  allowJs: true, checkJs: false, noEmit: true, strict: true, target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, types: [], noLib: false,
};

// Inference and coverage deliberately exclude ambient @types packages. Use the
// compiler's Node declarations for packages that reference the Buffer global.
const nodeDeclarations = fileURLToPath(new URL('./host-node.d.ts', import.meta.url));
const bufferRoots = pkg => pkg.usesBuffer ? [nodeDeclarations] : [];

// The names a TypeScript module imports from a package: named imports, or every export for a
// namespace import.
function importedNames(input, name) {
  const source = typeof input === 'string' ? ts.createSourceFile(input, readFileSync(input, 'utf8'), ts.ScriptTarget.ES2022, true) : input;
  const names = new Set();
  let all = false;
  for (const statement of source.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier
        || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== name) continue;
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
    // A default import (`import F from 'pkg'`) names the default export.
    if (clause?.name) names.add('default');
    const bindings = ts.isImportDeclaration(statement) ? clause?.namedBindings : statement.exportClause;
    if (clause?.name && !bindings) continue;
    if (!bindings || ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) all = true;
    else for (const element of bindings.elements) names.add((element.propertyName ?? element.name).text);
  }
  return all ? undefined : names;
}

// Every identifier and string literal of a TypeScript module: the member names it may use.
function usedNames(input, replacements) {
  const source = typeof input === 'string' ? ts.createSourceFile(input, readFileSync(input, 'utf8'), ts.ScriptTarget.ES2022, true) : input;
  const names = new Set();
  (function visit(node) {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) names.add(replacements?.get(node) ?? node.text);
    ts.forEachChild(node, visit);
  })(source);
  return names;
}

// The checker sees each `require` as the package loader resolved it (relative files, other
// installed packages by Node's CommonJS resolution, `exports` included).
function requireHost(pkg) {
  const host = createCompilerHost(inferenceOptions);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, inferenceOptions);
  // A module read with its wrapper function blanked out (see unwrapModule in js-packages).
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    if (pkg.typesText !== undefined && resolve(fileName) === resolve(pkg.types)) return ts.createSourceFile(fileName, pkg.typesText, languageVersion, true);
    const text = pkg.modules.get(resolve(fileName))?.text;
    return text === undefined ? getSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, text, languageVersion, true, ts.ScriptKind.JS);
  };
  const resolveDefault = (literal, containingFile, redirected, compilerOptions) => ts.resolveModuleName(literal.text, containingFile,
    compilerOptions, host, cache, redirected).resolvedModule;
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, compilerOptions) => literals.map(literal => {
    const target = pkg.modules.get(resolve(containingFile))?.requires.get(literal.text);
    if (!target) return { resolvedModule: resolveDefault(literal, containingFile, redirected, compilerOptions) };
    return { resolvedModule: { resolvedFileName: target, extension: target.endsWith('.cjs') ? ts.Extension.Cjs : target.endsWith('.mjs') ? ts.Extension.Mjs : ts.Extension.Js,
      isExternalLibraryImport: false } };
  });
  return host;
}

// Model and inferred types of one loaded package. With `errors`, unsupported top-level
// statements are collected instead of failing (for coverage reports). `imported`: the export
// names the program imports (undefined: any).
function analyzePackage(pkg, errors, imported, argumentsAt, memberNames) {
  const roots = [...pkg.modules.keys(), ...(pkg.types ? [pkg.types] : []), ...bufferRoots(pkg)];
  const program = ts.createProgram({ rootNames: roots, options: inferenceOptions, host: requireHost(pkg) });
  const model = buildModel(program, pkg, { errors });
  const runtimeExports = name => {
    const entry = model.modules.get(pkg.entry);
    const exported = entry.exports.get(name);
    if (!exported) return undefined;
    const value = exported.value;
    const symbol = exported.symbol ?? model.resolve(ts.isPropertyAccessExpression(value)
      ? model.checker.getSymbolAtLocation(value.name) : model.checker.getSymbolAtLocation(value));
    if (model.classes.has(symbol)) return { kind: 'class', info: model.classes.get(symbol) };
    if (model.functions.has(symbol)) return { kind: 'function', decl: model.functions.get(symbol).decl };
    return undefined;
  };
  // An export the program imports that cannot be lowered (a function value computed at load
  // time) fails before inference, which it would not change.
  if (!errors) {
    const entry = model.modules.get(pkg.entry);
    for (const exported of entry?.exports.values() ?? []) {
      if (imported && !imported.has(exported.name)) continue;
      const failure = exported.symbol && model.variables.get(exported.symbol)?.failure;
      if (failure) jsFail(exported.node, failure);
    }
  }
  const declarations = pkg.types && program.getSourceFile(pkg.types);
  const types = inferTypes(model, { seeds: { declarations, exports: runtimeExports, packageName: pkg.name, argumentsAt,
    unused: memberNames && deadMethods(model, memberNames) }, imported });
  return { model, types, read: program.getSourceFiles().map(file => file.fileName) };
}

// A package's analysis and typed modules, first without the methods nothing calls. What those
// say may be all there is to know of code that is kept (a function only they call, held in a
// property the constructor sets): a package that cannot be typed so is typed with all of them.
// `used(consumerMethods)`: the names the program uses once its calls name those methods.
function typedPackage(pkg, names, { argumentsAt, memberNames, used: usedAfter }) {
  const typed = called => {
    const { model, types, read } = analyzePackage(pkg, undefined, names, argumentsAt, called);
    for (const view of pkg.views ?? []) {
      const failure = unreadableView(view, types.heldValues(view.file, view.method));
      if (failure) jsFail(view.node, `reading a property of a member the package's declarations leave out: ${failure}`);
    }
    const used = types.consumerMethods.size ? usedAfter(types.consumerMethods) : memberNames;
    const files = emitPackage(model, types, names, { memberNames: used, readNames: argumentsAt?.memberNames });
    return { files, environment: model.environment, wrappers: types.wrappers(), consumerMethods: types.consumerMethods, read };
  };
  try {
    return typed(memberNames);
  } catch (error) {
    try {
      return typed(undefined);
    } catch {
      throw error;
    }
  }
}

export function loadPackages(input, projectRoot, names, builtinPackages) {
  const builtins = builtinPackageMap(builtinPackages);
  return names.map(name => loadPackage(name, dirname(input), projectRoot, { builtinPackages: builtins }));
}

// What the program does with the packages' objects beyond their declarations, written as ordinary
// code (src/undeclared-members.mjs): the program to analyze in place of `callers`, with the edits
// `lowerPackages` starts from (every module written anew), or undefined.
export function rewritePackageUses(callers, sources, packages, makeHost) {
  const found = rewriteUndeclaredMembers(callers, sources, packages, makeHost);
  if (!found) return undefined;
  for (const [source, file] of found.origins) setRewrittenOrigin(source, file);
  for (const pkg of packages) pkg.views = found.views.filter(view => view.pkg === pkg);
  return { program: found.program, edits: new Map([...found.origins.keys()].map(source => [source, []])) };
}

// Analyze the packages and return the typed modules that replace their JavaScript. `sources`
// are the program's TypeScript modules (the input and every module it reaches): a package
// imported by a dependency of the input keeps what that dependency imports and names.
// `programEdits` (source file -> edits of its text) rewrite program modules before the packages'
// consumer edits apply, and `programImports` (package name -> export names) are imported as
// well as what the modules' own import declarations name (see src/dom-types.mjs).
// `remembered`: what is kept of the modules of `callers` (src/lib-cache.mjs). `asWritten`: the program
// before uses of the packages in it were written another way.
export function lowerPackages(input, projectRoot, names, sources = [input], { builtinPackages = [], callers, remembered, asWritten, programEdits, programImports,
  packages = loadPackages(input, projectRoot, names, builtinPackages) } = {}) {
  // Each package is analyzed with the packages it requires; one package's modules cannot be
  // analyzed twice (selected on its own and required by another, or required by two).
  const analyzedBy = new Map();
  for (const pkg of packages) {
    for (const [folder, name] of pkg.packages) {
      const other = analyzedBy.get(folder);
      if (other) throw new Error(`--compile-package ${pkg.name}: ${name} is also compiled with ${other}; packages selected together cannot share a dependency yet`);
      analyzedBy.set(folder, pkg.name);
    }
  }
  const virtual = new Map();
  // The handle classes of shared collections, by the module that declares them.
  const wrappers = new Map();
  const environment = [];
  const inputs = sources.map(file => callers?.getSourceFile(file) ?? file);
  const memberNames = new Set(inputs.flatMap(input => [...usedNames(input)]));
  const argumentsAt = callers && callerArguments(apart(callers), sources, remembered?.('calls'));
  const edits = new Map([...programEdits ?? []].map(([source, list]) => [source, [...list]]));
  for (const pkg of packages) {
    const imported = inputs.map((input, index) => importedNames(asWritten?.getSourceFile(sources[index]) ?? sources[index], pkg.name));
    const names = imported.includes(undefined) ? undefined
      : new Set([...imported.flatMap(set => [...set]), ...programImports?.get(pkg.name) ?? []]);
    const facts = { argumentsAt, memberNames,
      usedNames: consumerMethods => new Set(inputs.flatMap(input => [...usedNames(input, consumerMethods)])) };
    const typed = given => typedPackage(pkg, names, given);
    const identity = [pkg.name, pkg.folder, pkg.entry, pkg.types, [...pkg.packages], builtinPackages, names && [...names],
      // (What the program uses beyond its declarations, written into them and its modules: src/undeclared-members.mjs.)
      pkg.typesText, pkg.edited];
    const { files, environment: reads, wrappers: handles, consumerMethods } = pkg.views?.length
      ? typed({ argumentsAt, memberNames, used: facts.usedNames })
      : typedOnce(identity, facts, typed, packageStore(pkg, identity));
    for (const [name, text] of consumerMethods) {
      const source = name.getSourceFile();
      if (!edits.has(source)) edits.set(source, []);
      edits.get(source).push({ start: name.getStart(source), end: name.end, text });
    }
    for (const { node, decl, text } of argumentsAt?.selected ?? []) {
      if (!pkg.types || resolve(decl.getSourceFile().fileName) !== resolve(pkg.types)) continue;
      const source = node.getSourceFile();
      // (Parentheses end an optional chain. Where it goes on after the call, `file?.async('string').catch(f)`,
      // the call is all that can be missing: it gives a promise.)
      const optional = ts.isOptionalChain(node);
      const goesOn = optional && ts.isOptionalChain(node.parent) && node.parent.expression === node;
      const dot = goesOn && ts.isPropertyAccessExpression(node.parent) && !node.parent.questionDotToken
        && node.parent.getChildren(source).find(child => child.kind === ts.SyntaxKind.DotToken);
      if (goesOn && !dot) continue;
      if (!edits.has(source)) edits.set(source, []);
      const start = node.getStart(source);
      edits.get(source).push({ start, end: start, text: (startsStatement(node) ? ';' : '') + '(' },
        { start: node.end, end: node.end, text: ` as ${SELECTED} ${text}${optional ? ' | undefined' : ''})` });
      if (dot) edits.get(source).push({ start: dot.getStart(source), end: dot.getStart(source), text: '?' });
    }
    for (const [arg, parameters] of selectedCallbacks(argumentsAt, pkg)) {
      const source = arg.getSourceFile();
      if (!edits.has(source)) edits.set(source, []);
      edits.get(source).push(...callbackEdits(arg, parameters));
    }
    environment.push(...reads);
    for (const file of files.values()) virtual.set(resolve(file.path), file);
    if (process.env.TS_TO_RUST_DUMP_PACKAGE) for (const file of files.values()) process.stderr.write(`--- ${file.path}\n${file.text}\n`);
    for (const file of files.values()) {
      const at = refusedDestructured(file.path, file.text);
      if (at) throw new Error(`--compile-package ${pkg.name}: ${file.path}:${at.line + 1}: ${at.reason}`);
    }
    pkg.virtualEntry = resolve(virtualPath(pkg.entry));
    for (const { name, module } of handles) {
      const path = resolve(virtualPath(module.file)).replaceAll('\\', '/');
      wrappers.set(path, (wrappers.get(path) ?? new Set()).add(name));
    }
  }
  return { packages, virtual, wrappers, environment, consumers: consumerFiles(edits), edits };
}

// Marks an assertion that gives a call the result its arguments select in the package's
// declarations. The value is checked where it is read.
export const SELECTED = '/*selected result*/';

// The callbacks the program passes to a package whose parameters a type parameter types.
function selectedCallbacks(argumentsAt, pkg) {
  const found = new Map();
  for (const item of argumentsAt?.selectedParameters ?? []) {
    if (!pkg.types || resolve(item.decl.getSourceFile().fileName) !== resolve(pkg.types)) continue;
    found.set(item.arg, [...found.get(item.arg) ?? [], item]);
  }
  return found;
}

// `on('data', chunk => use(chunk))` with the chunk asserted to be what the declarations say of it
// (checked where it is read):
//   on('data', chunk_ => { const chunk = chunk_ as Uint8Array; use(chunk); })
function callbackEdits(arg, parameters) {
  const source = arg.getSourceFile();
  let fn = arg;
  while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
  if (ts.isIdentifier(fn)) {
    const names = Array.from({ length: parameters[0].count }, (_, i) => `tsrGiven${i}`);
    const values = names.map((name, i) => { const item = parameters.find(({ index }) => index === i); return item ? `${name} as ${SELECTED} ${item.text}` : name; });
    return [{ start: fn.getStart(source), end: fn.end, text: `(${names.join(', ')}) => ${fn.text}(${values.join(', ')})` }];
  }
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return [];
  const edits = [], lines = [];
  for (const { index, text, error } of parameters) {
    const parameter = fn.parameters[index];
    if (!parameter) continue;
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) return [];
    const { text: name } = parameter.name;
    let assigned = false;
    (function visit(node) {
      if (ts.isIdentifier(node) && node.text === name && (ts.isPrefixUnaryExpression(node.parent) || ts.isPostfixUnaryExpression(node.parent)
          || ts.isBinaryExpression(node.parent) && node.parent.left === node && ts.isAssignmentOperator(node.parent.operatorToken.kind))) assigned = true;
      ts.forEachChild(node, visit);
    })(fn.body);
    edits.push({ start: parameter.name.getStart(source), end: parameter.end, text: `tsrGiven_${name}` });
    // (What a package catches and passes on is `unknown` there; the program is told it is an Error.)
    if (error) lines.push(`if (!(tsrGiven_${name} instanceof Error)) throw new TypeError('${name} is not an Error, as the declarations say');`);
    lines.push(error ? `${assigned ? 'let' : 'const'} ${name}: ${text} = tsrGiven_${name};`
      : `${assigned ? 'let' : 'const'} ${name} = tsrGiven_${name} as ${SELECTED} ${text};`);
  }
  if (!lines.length) return [];
  if (ts.isBlock(fn.body)) edits.push({ start: fn.body.getStart(source) + 1, end: fn.body.getStart(source) + 1, text: ` ${lines.join(' ')}`, order: -1 });
  else {
    edits.push({ start: fn.body.getStart(source), end: fn.body.getStart(source), text: `{ ${lines.join(' ')} ${parameters[0].void ? '' : 'return '}`, order: -1 },
      { start: fn.body.end, end: fn.body.end, text: '; }', order: 1 });
  }
  return edits;
}

// Whether a call starts a statement that an unfinished line precedes, which a parenthesis
// before the call would continue.
function startsStatement(node) {
  const statement = ts.findAncestor(node, ts.isExpressionStatement);
  if (!statement || statement.getStart() !== node.getStart() || !statement.parent.statements) return false;
  const before = statement.getSourceFile().text.slice(0, statement.pos).trimEnd().at(-1);
  return before !== undefined && !';{}'.includes(before);
}

// The program modules as edited (source file -> edits), served in place of their text.
// A file written as in `before` stays the same object, which its parsed source is kept by.
export function consumerFiles(edits, before) {
  const consumers = new Map();
  for (const [source, changes] of edits) {
    const path = resolve(source.fileName);
    const made = { ...applyEdits(source.text, changes), origin: source.fileName, source };
    const last = before?.get(path);
    consumers.set(path, last?.text === made.text && last.source === source && isDeepStrictEqual(last.map, made.map) ? last : made);
  }
  return consumers;
}

// Inference coverage of a whole package: every binding, parameter, property and result of
// its JavaScript, whether reachable from a program or not.
export function packageCoverage(name, fromDirectory, { builtinPackages = [] } = {}) {
  const pkg = loadPackage(name, fromDirectory, undefined, { builtinPackages: builtinPackageMap(builtinPackages) });
  const errors = [];
  const { model, types } = analyzePackage(pkg, errors);
  const relativeTo = message => message.replaceAll(pkg.folder.replaceAll('\\', '/') + '/', '').replaceAll(pkg.folder + '\\', '');
  const kinds = new Map();
  for (const failure of types.failures) {
    const kind = failure.kind.replace(/ (?:of class|by class) [A-Za-z_$][\w$]*$|: [A-Za-z_$][\w$]*$/u, '')
      .replace(/^(property|assignment to property|class [\w$]+ has no method) [\w$]+/u, (_, head) => head.startsWith('class') ? 'class has no method' : head);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  // Lower every declaration the package exports (dropping those that fail) and check the typed
  // modules: what still blocks compiling the whole package.
  const loweringErrors = [];
  const files = emitPackage(model, types, undefined, { errors: loweringErrors });
  const virtual = new Map([...files.values()].map(file => [resolve(file.path), file]));
  pkg.virtualEntry = resolve(virtualPath(pkg.entry));
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, noEmit: true, types: [] };
  const checked = ts.createProgram({ rootNames: [pkg.virtualEntry, ...bufferRoots(pkg)], options,
    host: packageHost(options, { virtual, packages: [pkg] }) });
  const diagnostics = new Map();
  for (const diagnostic of preEmitDiagnostics(checked)) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    const key = 'TS' + diagnostic.code;
    diagnostics.set(key, (diagnostics.get(key) ?? 0) + 1);
  }
  const loweringKinds = new Map();
  for (const message of loweringErrors) {
    const kind = message.replace(/^.*?:\d+:\d+: /u, '').replace(/^cannot infer the type of (?:(?:parameter|variable|property|static) )?(?!the )\S+: /u,
      'cannot infer: ').replace(/^cannot infer the type of the result: /u, 'cannot infer: ');
    loweringKinds.set(kind, (loweringKinds.get(kind) ?? 0) + 1);
  }
  const byCount = map => Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  return {
    package: pkg.name,
    declarations: [...model.modules.values()].reduce((sum, module) => sum + module.declarations.length, 0),
    declarationsLowered: [...model.modules.values()].reduce((sum, module) => sum + module.declarations.length, 0) - loweringErrors.length,
    loweringFailures: byCount(loweringKinds),
    typeCheckErrors: byCount(diagnostics),
    modules: model.modules.size,
    classes: model.classes.size,
    rounds: types.rounds,
    unsupportedTopLevel: errors.map(relativeTo),
    slots: coverage(model, types),
    unresolvedExpressions: Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))),
  };
}

// A compiler host serving the typed package modules and resolving the package names. Every
// host made for one lowering (the program's, and those of TypeScript packages compiled from
// source that import the packages) serves the same source files, so each declaration of a
// package has one identity in every program.
export function packageHost(options, lowered, makeHost = createCompilerHost) {
  const host = makeHost(options);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options);
  const { virtual, packages } = lowered;
  const byName = new Map(packages.map(pkg => [pkg.name, pkg]));
  lowered.sources ??= new Map();
  const { sources } = lowered;
  // The files read from disk, for every program with these options.
  lowered.parsed ??= new Map();
  const parsed = lowered.parsed.get(options) ?? new Map();
  lowered.parsed.set(options, parsed);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const consumer = lowered.consumers?.get(resolve(fileName));
    const file = consumer ?? virtual.get(resolve(fileName));
    if (!file) {
      if (shouldCreate) return getSourceFile(fileName, languageVersion, onError, shouldCreate);
      const key = JSON.stringify([fileName, languageVersion]);
      if (!parsed.has(key)) parsed.set(key, getSourceFile(fileName, languageVersion, onError, shouldCreate));
      return parsed.get(key);
    }
    if (!sources.has(file)) {
      const source = ts.createSourceFile(fileName, file.text, languageVersion, true, ts.ScriptKind.TS);
      if (consumer) setRewrittenOrigin(source, file);
      else origins.set(source, file);
      sources.set(file, source);
    }
    return sources.get(file);
  };
  const fileExists = host.fileExists.bind(host);
  host.fileExists = fileName => virtual.has(resolve(fileName)) || fileExists(fileName);
  const readFile = host.readFile.bind(host);
  host.readFile = fileName => lowered.consumers?.get(resolve(fileName))?.text ?? virtual.get(resolve(fileName))?.text ?? readFile(fileName);
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, compilerOptions) => literals.map(literal => {
    const name = literal.text;
    const fromVirtual = virtual.get(resolve(containingFile));
    if (fromVirtual && name.startsWith('.')) {
      const target = resolve(dirname(containingFile), name.replace(/\.js$/u, '.ts'));
      if (virtual.has(target)) return { resolvedModule: { resolvedFileName: target, extension: ts.Extension.Ts, isExternalLibraryImport: false } };
      return { resolvedModule: undefined };
    }
    const pkg = byName.get(name);
    if (pkg) return { resolvedModule: { resolvedFileName: pkg.virtualEntry, extension: ts.Extension.Ts, isExternalLibraryImport: false } };
    return ts.resolveModuleName(name, containingFile, compilerOptions, host, cache, redirected);
  });
  return host;
}
