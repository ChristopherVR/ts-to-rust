import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import ts from 'typescript';
import { splitPackage } from './package-resolution.mjs';
import { analyzeFile, analyzeSource } from './transpile.mjs';

const sourceExtensions = ['.ts', '.mts', '.cts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const defaultExcludes = ['**/node_modules/**', '**/bower_components/**', '**/jspm_packages/**', '**/.git/**'];
const simpleSources = /\.(?:ts|mts|cts)$/u;
const slash = path => path.replaceAll('\\', '/');
function physicalPath(path) {
  try { return realpathSync.native(resolve(path)); } catch { return resolve(path); }
}
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function importEdges(program, source) {
  const edges = [];
  function add(node, kind) {
    const staticName = node && ts.isStringLiteralLike(node);
    const specifier = staticName ? node.text : node?.getText(source) ?? '';
    const resolved = staticName ? program.getResolvedModuleFromModuleSpecifier(node, source)?.resolvedModule : null;
    const declaration = staticName && program.getTypeChecker().getSymbolAtLocation(node)?.declarations?.find(ts.isSourceFile);
    edges.push({ specifier, kind, target: resolved?.resolvedFileName ?? declaration?.fileName ?? null, literal: Boolean(staticName) });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings)
        && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly));
      add(node.moduleSpecifier, typeOnly ? 'type' : 'import');
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const bindings = node.exportClause;
      const typeOnly = node.isTypeOnly || (bindings && ts.isNamedExports(bindings)
        && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly));
      add(node.moduleSpecifier, typeOnly ? 'type' : 'export');
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node.isTypeOnly ? 'type' : 'require');
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, 'type');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0], 'dynamic');
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      add(node.arguments[0], 'require-call');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const reference of source.referencedFiles) {
    const target = resolve(dirname(source.fileName), reference.fileName);
    edges.push({ specifier: reference.fileName, kind: 'reference', target: program.getSourceFile(target)?.fileName ?? null, literal: true });
  }
  return edges;
}

export function auditProjects(configPaths, emit, { allowPackages = [], root, inventory, target = 'node', entries = [],
  entriesOnly = false, packages = {} } = {}) {
  if (target !== 'node' && target !== 'browser') throw new Error(`--target ${target}: the target is node or browser`);
  const roots = [...new Set(configPaths.map(path => resolve(path)))].sort(compare);
  const base = physicalPath(root ?? dirname(roots[0]));
  const stablePaths = new Map();
  const pathName = path => {
    if (!stablePaths.has(path)) stablePaths.set(path, slash(relative(base, physicalPath(path)) || '.'));
    return stablePaths.get(path);
  };
  const tidy = message => message.replaceAll(base, '.').replaceAll(slash(base), '.');
  const projects = [];
  const sources = [];
  const dependencies = [];
  const diagnostics = [];
  const visited = new Set();
  const excludedCandidates = new Map();
  const covered = new Set();
  const configured = new Set();
  const emitted = new Map();
  let blocked = false;
  // Packages the audit converts with the sources that import them (not left as declarations).
  const selected = new Set([packages.compilePackages, packages.packageSources, packages.interopPackages].flatMap(names => names ?? []));

  function addDiagnostic(project, diagnostic) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) return;
    const path = diagnostic.file ? pathName(diagnostic.file.fileName) : null;
    const location = diagnostic.file && diagnostic.start !== undefined
      ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : null;
    const entry = { project, path, code: 'TS' + diagnostic.code,
      message: tidy(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')) };
    if (location) Object.assign(entry, { line: location.line + 1, column: location.character + 1 });

    diagnostics.push(entry);
    blocked = true;
  }

  function inspect(project, config, parsed) {
    const rootFiles = new Set(parsed.fileNames.map(pathName));
    const program = ts.createProgram({ rootNames: parsed.fileNames, projectReferences: parsed.projectReferences,
      options: { ...parsed.options, noEmit: true, noCheck: false, strict: true,
        strictNullChecks: true, noImplicitAny: true, noImplicitReturns: true } });
    // Capture configured inputs and transitive closure; emit only verified implementation sources.
    const diagnosticsStart = diagnostics.length;
    for (const error of ts.getPreEmitDiagnostics(program)) addDiagnostic(project, error);
    const invalid = new Set(diagnostics.slice(diagnosticsStart).map(diagnostic => diagnostic.path));
    // An audit checks all roots together but lowers each as its own entry.
    // Whole-program scans during lowering must see the entry's dependencies,
    // including referenced scripts, not every unrelated application beside it.
    const cachedEdges = new Map();
    function edgesOf(file) {
      if (!cachedEdges.has(file)) cachedEdges.set(file, importEdges(program, file));
      return cachedEdges.get(file);
    }
    const ambient = program.getSourceFiles().filter(file => file.isDeclarationFile || !ts.isExternalModule(file));
    function entryProgram(entry) {
      let files;
      const scope = Object.create(program);
      scope.getSourceFiles = () => {
        if (files) return files;
        const reachable = new Set([entry, ...ambient]);
        for (const file of reachable) {
          if (file.isDeclarationFile) continue;
          for (const { target } of edgesOf(file)) {
            const imported = target && program.getSourceFile(target);
            if (imported) reachable.add(imported);
          }
        }
        files = program.getSourceFiles().filter(file => reachable.has(file));
        return files;
      };
      return scope;
    }
    for (const source of program.getSourceFiles()) {
      if (program.isSourceFileDefaultLibrary(source)) continue;
      const path = pathName(source.fileName);
      covered.add(path);
      if (config !== null) configured.add(path);
      const record = { project, path, root: rootFiles.has(path), status: 'converted' };
      for (const edge of edgesOf(source)) {
        const to = edge.target && pathName(edge.target);
        const item = { project, from: path, specifier: edge.specifier, kind: edge.kind, to,
          status: !edge.literal ? 'non-static' : !to ? 'unresolved' : 'resolved' };
        const externalDeclaration = edge.target && /\.d\.(?:ts|mts|cts)$/u.test(edge.target);
        if (!source.isDeclarationFile && edge.kind !== 'type' && edge.kind !== 'reference' && externalDeclaration
            && !selected.has(splitPackage(edge.specifier)?.name)) {
          item.status = 'runtime-declaration-only';
        }
        if (edge.target && !program.getSourceFile(edge.target) && item.status === 'resolved'
            && edge.kind !== 'type') item.status = 'outside-program';
        if (item.status !== 'resolved') blocked = true;
        dependencies.push(item);
      }
      if (invalid.has(path)) record.status = 'type-error';
      else if (source.isDeclarationFile) record.status = 'declaration';
      else if (!simpleSources.test(source.fileName)) {
        record.status = 'unsupported';
        record.diagnostic = 'Source language is not supported by the native emitter.';
      } else {
        let ir;
        try {
          ir = analyzeSource(source, entryProgram(source), config, { allowPackages, browser: target === 'browser' });
        } catch (error) {
          // The project's program is lowered as it is. What a conversion of the file alone does
          // for a program refused that way (rewrites, records held as dynamic values, packages)
          // decides the outcome, so the audit says what `ts-to-rust --input` would.
          try {
            ir = analyzeFile(source.fileName, config ?? undefined, { allowPackages, ...packages, target });
          } catch (failure) {
            record.status = 'unsupported';
            record.diagnostic = tidy(failure.message || error.message);
          }
        }
        if (ir) {
          const key = createHash('sha256').update(JSON.stringify(ir)).digest('hex');
          if (!emitted.has(key)) {
            let diagnostic = null;
            try {
              const output = emit(ir);
              if (typeof output !== 'string' || !output.trim()) throw new Error('Native emitter produced no source.');
            } catch (error) {
              diagnostic = tidy(error.message);
            }
            emitted.set(key, diagnostic);
          }
          const diagnostic = emitted.get(key);
          if (diagnostic !== null) Object.assign(record, { status: 'emit-error', diagnostic });
        }
      }
      if (!['converted', 'declaration'].includes(record.status)) blocked = true;
      sources.push(record);
    }
  }

  function walk(config) {
    if (visited.has(config)) return;
    visited.add(config);
    const project = pathName(config);
    const parseErrors = [];
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
      ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => parseErrors.push(error),
    });
    for (const error of [...parseErrors, ...(parsed?.errors ?? [])]) addDiagnostic(project, error);
    if (!parsed) {
      projects.push({ path: project, roots: [], references: [] });
      return;
    }

    const refs = (parsed.projectReferences ?? []).map(ref => resolve(ts.resolveProjectReferencePath(ref)));

    projects.push({ path: project, roots: parsed.fileNames.map(pathName).sort(compare), references: refs.map(pathName).sort(compare) });
    inspect(project, config, parsed);
    const omittedDirs = [parsed.options.outDir, parsed.options.declarationDir].filter(Boolean)
      .map(dir => relative(dirname(config), dir)).filter(dir => dir && !dir.startsWith('..') && !isAbsolute(dir))
      .map(dir => slash(dir) + '/**');
    if (!inventory && (parsed.fileNames.length || !refs.length)) {
      for (const file of ts.sys.readDirectory(dirname(config), sourceExtensions, [...defaultExcludes, ...omittedDirs])) {
        const path = pathName(file);
        if (!excludedCandidates.has(path)) excludedCandidates.set(path, project);
      }
    }
    for (const child of refs.sort(compare)) walk(child);
  }
  if (entriesOnly && !entries.length) throw new Error('--entries-only requires at least one --entry.');
  if (!entriesOnly) for (const config of roots) walk(config);
  // Package entry points: each converts as `ts-to-rust --input` would, with the first project's
  // configuration and the selected packages (compiled from source, TypeScript sources, interop),
  // into one module of its own, as a separately deployed crate would hold it.
  const entryRecords = [];
  for (const entry of [...new Set(entries.map(path => resolve(path)))].sort(compare)) {
    const record = { path: pathName(entry), status: 'converted' };
    let ir;
    try {
      ir = analyzeFile(entry, roots[0], { allowPackages, ...packages, target });
    } catch (error) {
      Object.assign(record, { status: 'unsupported', diagnostic: tidy(error.message) });
    }
    if (ir) {
      try {
        const output = emit(ir);
        if (typeof output !== 'string' || !output.trim()) throw new Error('Native emitter produced no source.');
      } catch (error) {
        Object.assign(record, { status: 'emit-error', diagnostic: tidy(error.message) });
      }
    }
    if (record.status !== 'converted') blocked = true;
    entryRecords.push(record);
  }
  if (inventory) {
    if (!Array.isArray(inventory)) throw new Error('Expected inventory to be a JSON array of repository-relative source paths.');
    for (const entry of inventory) {
      if (typeof entry !== 'string' || !entry || isAbsolute(entry) || /^[A-Za-z]:/u.test(entry)) {
        throw new Error('Expected inventory to contain only repository-relative source paths.');
      }
      const file = pathName(resolve(base, entry));
      if (file === '..' || file.startsWith('../') || isAbsolute(file)) {
        throw new Error('Inventory source resolves outside the requested root: ' + entry);
      }
      excludedCandidates.set(file, null);
    }
  }
  const unmatched = inventory ? [...excludedCandidates.keys()].filter(path => !configured.has(path)) : [];
  if (unmatched.length > 0) {
    blocked = true;
    const fileNames = unmatched.map(path => resolve(base, path)).filter(ts.sys.fileExists);
    if (fileNames.length) inspect(null, null, { fileNames, options: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, types: [],
    } });
  }
  for (const [path, project] of excludedCandidates) {
    if (configured.has(path)) continue;
    blocked = true;
    sources.push({ project, path, root: false, status: 'excluded', diagnostic: covered.has(path) ? 'Audited with fallback settings; file is outside every configured source closure.' : 'File is outside every configured TypeScript source closure.' });
  }
  const byFields = (...fields) => (a, b) => {
    for (const field of fields) {
      const order = compare(a[field] ?? '', b[field] ?? '');
      if (order) return order;
    }
    return 0;
  };
  projects.sort(byFields('path'));
  sources.sort(byFields('project', 'path'));
  dependencies.sort(byFields('project', 'from', 'specifier', 'kind', 'to'));
  diagnostics.sort(byFields('project', 'path', 'line', 'column', 'code', 'message'));
  const report = { schemaVersion: 1, mode: 'audit', status: blocked ? 'blocked' : 'passed', projects, sources, dependencies, diagnostics };
  if (entries.length) report.entries = entryRecords;
  return report;
}
