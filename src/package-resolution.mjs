import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/u;
const safeConditions = /^(?:[a-zA-Z0-9_-]+)$/u;
const unsupportedConditions = new Set(['types', 'typings', 'require']);

export function splitPackage(specifier) {
  const parts = specifier.split('/');
  const rootLength = specifier.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, rootLength).join('/');
  const subpath = parts.slice(rootLength);
  return packageName.test(name) && !subpath.some(part => !part || part === '.' || part === '..')
    ? { name, key: subpath.length ? './' + subpath.join('/') : '.' }
    : undefined;
}

export function insideDirectory(root, candidate) {
  const name = relative(root, candidate);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

// Node retries invalid package targets in arrays, but never retries a valid
// target just because the file is missing or the checker chose another file.
function selectConditionalEntry(entry, conditions, fail, internal = false) {
  const invalid = Symbol('invalid package target');
  function select(value) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (!value.startsWith('./')) {
        // Bare dependencies are valid private imports. Select one before
        // checking its allowlist entry and exports, without falling through.
        return internal && !value.startsWith('../') && !value.startsWith('/') && !URL.canParse(value) ? value : invalid;
      }
      for (const segment of value.slice(2).split(/[\\/]/u)) {
        const decoded = segment.replace(/%([0-9a-f]{2})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        if (decoded === '.' || decoded === '..' || decoded.toLowerCase() === 'node_modules') return invalid;
      }
      return value;
    }
    if (Array.isArray(value)) {
      // No matching condition falls through to a surrounding conditional.
      // An empty list blocks it. Otherwise remember the last null or error.
      let last = value.length ? undefined : null;
      for (const alternative of value) {
        const selected = select(alternative);
        if (selected === undefined) continue;
        if (selected !== null && selected !== invalid) return selected;
        last = selected;
      }
      return last;
    }
    if (typeof value !== 'object') return invalid;
    for (const [condition, alternative] of Object.entries(value)) {
      if (/^\d+$/u.test(condition)) fail('numeric package conditions are unsupported');
      if (condition === 'default' || conditions.has(condition)) {
        const selected = select(alternative);
        if (selected !== undefined) return selected;
      }
    }
    return undefined;
  }
  const selected = select(entry);
  if (selected === invalid) fail('invalid package target');
  return selected;
}

// Node selects exact entries first, then the longest prefix before the
// wildcard, then the longest pattern. A selected null never falls through.
function selectSubpath(map, key, conditions, fail, internal = false) {
  if (Object.hasOwn(map, key)) return selectConditionalEntry(map[key], conditions, fail, internal);
  let best;
  for (const pattern of Object.keys(map)) {
    const star = pattern.indexOf('*');
    if (star < 0 || star !== pattern.lastIndexOf('*')) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!key.startsWith(prefix) || !key.endsWith(suffix) || key.length < pattern.length) continue;
    if (!best || star > best.star || star === best.star && pattern.length > best.pattern.length) {
      best = { pattern, star, capture: key.slice(star, key.length - suffix.length) };
    }
  }
  if (!best) return undefined;
  if (best.capture.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === 'node_modules')) {
    fail('invalid package wildcard capture');
  }
  const selected = selectConditionalEntry(map[best.pattern], conditions, fail, internal);
  return typeof selected === 'string' ? selected.replaceAll('*', () => best.capture) : selected;
}

export function selectExport(exports, key, conditions, fail) {
  if (exports && typeof exports === 'object' && !Array.isArray(exports)) {
    const keys = Object.keys(exports);
    const subpaths = keys.filter(path => path.startsWith('.'));
    if (subpaths.length) {
      if (subpaths.length !== keys.length) fail('mixed package export conditions and subpaths are unsupported');
      return selectSubpath(exports, key, conditions, fail);
    }
  }
  return key === '.' ? selectConditionalEntry(exports, conditions, fail) : undefined;
}

function locateManifest(from, project, name, fail) {
  let directory = dirname(from);
  while (insideDirectory(project, directory)) {
    const candidate = join(directory, 'node_modules', ...name.split('/'), 'package.json');
    if (existsSync(candidate)) return candidate;
    if (directory === project) break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  fail('package is not installed within the selected project: ' + name);
}

export function allowlistedPackages(program, project, allowPackages) {
  const allowed = new Set(allowPackages);
  for (const name of allowed) {
    if (!packageName.test(name)) throw new Error('Expected an exact package name after --allow-package: ' + name);
  }
  const options = program.getCompilerOptions();
  const customConditions = options.customConditions ?? [];
  const importConditions = new Set(['import', ...customConditions]);
  const requireConditions = new Set(['require', ...customConditions]);
  const packageFiles = new Map();
  const root = project && realpathSync.native(dirname(project));

  function resolutionProfile(option, file, specifier, fail) {
    if (!root) fail(option + ' requires --project to declare the resolution context.');
    if (options.moduleResolution !== ts.ModuleResolutionKind.Bundler
        || options[option === 'package imports' ? 'resolvePackageJsonImports' : 'resolvePackageJsonExports'] === false) {
      fail(option + ' requires Bundler module resolution with the package metadata enabled.');
    }

    for (const condition of customConditions) {
      if (!safeConditions.test(condition) || unsupportedConditions.has(condition)) {
        fail('unsupported runtime package condition: ' + condition);
      }
    }
    const mode = program.getModeForUsageLocation(file, specifier);
    if (mode === ts.ModuleKind.ESNext) return { conditions: importConditions, commonjs: false };
    if (mode === ts.ModuleKind.CommonJS && ts.isExternalModuleReference(specifier.parent)) {
      return { conditions: requireConditions, commonjs: true };
    }
    fail('package requires an ECMAScript import or a static TypeScript import-equals require');
  }

  function descriptor(manifest, commonjs, fail) {
    const folder = realpathSync.native(dirname(manifest));
    if (!insideDirectory(root, folder)) fail('package resolves outside the selected project');
    const realManifest = checkedFile(manifest, 'package metadata', fail);
    if (!insideDirectory(folder, realManifest)) fail('package metadata escapes its package directory');
    const data = JSON.parse(readFileSync(realManifest, 'utf8'));
    if (Object.hasOwn(data, 'browser')) fail('legacy browser remapping is unsupported');
    if (!commonjs && data.type !== 'module') {
      fail('package must declare an ESM type');
    }
    return { folder, data };
  }

  function checkedFile(path, label, fail) {
    if (!existsSync(path)) fail(label + ' is missing');
    const exact = realpathSync.native(path);
    if (!statSync(exact).isFile()) fail(label + ' must be a regular file');
    return exact;
  }

  function proveScope(folder, path, fail) {
    if (relative(folder, path).split(sep).some(part => part.toLowerCase() === 'node_modules')) {
      fail('package dependency escapes the allowed package');
    }
    let current = dirname(path);
    while (insideDirectory(folder, current)) {
      if (relative(folder, current) === '') return;
      if (existsSync(join(current, 'package.json'))) fail('nested package scopes are unsupported');
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    fail('package dependency escapes the allowed package');
  }

  function proveExactTarget(folder, runtime, target, commonjs, fail) {
    if (runtime === null) fail('package map blocks this subpath');
    if (runtime === undefined) fail('package map has no matching source for this subpath');
    if (typeof runtime !== 'string' || !/^\.\/[A-Za-z0-9_.@\/-]+\.(?:ts|mts|cts)$/u.test(runtime)
        || runtime.split('/').slice(1).some(part => !part || part === '.' || part === '..' || part.toLowerCase() === 'node_modules')
        || /\.d\.(?:ts|mts|cts)$/u.test(runtime)
        || commonjs !== runtime.endsWith('.cts')) {
      fail('selected package target is not an explicit TypeScript source target');
    }
    const runtimePath = join(folder, runtime);
    const exactSource = checkedFile(runtimePath, 'selected package target source', fail);
    proveScope(folder, exactSource, fail);
    const checkerSource = target && !target.isDeclarationFile && checkedFile(target.fileName, 'checker package target', fail);
    if (!checkerSource || checkerSource !== exactSource) {
      fail('checker and runtime package targets differ (for example, a types-only branch overrides runtime)');
    }
  }

  function claim(specifier, target, fail) {
    const spec = splitPackage(specifier.text);
    if (!spec || !allowed.has(spec.name)) return undefined;
    return claimExport(spec, specifier.getSourceFile().fileName, specifier, target, fail);
  }

  function claimExport(spec, from, specifier, target, fail) {
    const source = specifier.getSourceFile();
    const { conditions, commonjs } = resolutionProfile('package exports', source, specifier, fail);
    const manifest = locateManifest(realpathSync.native(from), root, spec.name, fail);
    const { folder, data } = descriptor(manifest, commonjs, fail);
    if (data.name !== spec.name) fail('package metadata name does not match the allowlist: ' + spec.name);
    proveExactTarget(folder, selectExport(data.exports, spec.key, conditions, fail), target, commonjs, fail);
    packageFiles.set(target, folder);
    return folder;
  }

  function projectImport(specifier, target, fail) {
    const source = specifier.getSourceFile();
    const { conditions, commonjs } = resolutionProfile('package imports', source, specifier, fail);
    let directory = dirname(realpathSync.native(source.fileName));
    while (insideDirectory(root, directory)) {
      const manifest = join(directory, 'package.json');
      if (existsSync(manifest)) {
        const { folder, data } = descriptor(manifest, commonjs, fail);
        const packageScope = packageFiles.get(source);
        if (packageScope ? !insideDirectory(packageScope, folder) : relative(root, folder).split(sep).includes('node_modules')) {
          fail('package imports metadata is outside the current package scope');
        }
        const map = data.imports;
        if (!map || typeof map !== 'object' || Array.isArray(map)) fail('package imports requires a declared subpath map');
        let runtime = selectSubpath(map, specifier.text, conditions, fail, true);
        if (typeof runtime === 'string' && !runtime.startsWith('./')) {
          const spec = splitPackage(runtime);
          if (!spec || !/^[A-Za-z0-9_@.\/-]+$/u.test(runtime) || isBuiltin(runtime)) {
            fail('package imports requires a package export or a relative source target');
          }
          if (spec.name === data.name && data.exports != null) {
            // A self-reference uses this scope's exports, even if the requested
            // path is blocked and another copy is installed in node_modules.
            resolutionProfile('package exports', source, specifier, fail);
            runtime = selectExport(data.exports, spec.key, conditions, fail);
          } else {
            if (!allowed.has(spec.name)) fail('private import requires --allow-package ' + spec.name);
            // External redirects resolve from the declaring package.json.
            return claimExport(spec, manifest, specifier, target, fail);
          }
        }
        proveExactTarget(folder, runtime, target, commonjs, fail);
        if (packageScope) packageFiles.set(target, packageScope);
        return;
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    fail('package imports requires project-local package metadata');
  }
  function contains(specifier, target, fail) {
    const module = specifier.getSourceFile();
    const folder = packageFiles.get(module);
    if (!folder) return false;
    const commonjs = ts.isExternalModuleReference(specifier.parent);
    const sourceExtension = commonjs ? /\.cts$/u : /\.(?:ts|mts)$/u;
    if (!target || target.isDeclarationFile || !sourceExtension.test(target.fileName)) {
      fail('relative package dependency must be explicit TypeScript source in the matching module format');
    }
    const resolvedFile = checkedFile(target.fileName, 'relative package target', fail);

    proveScope(folder, resolvedFile, fail);

    const requested = resolve(dirname(realpathSync.native(module.fileName)), specifier.text);
    let matchingFile = requested;
    if (commonjs) {
      if (extname(requested) !== '.cjs') fail('relative CommonJS package dependency requires a .cjs runtime extension');
      if (existsSync(requested)) fail('runtime .cjs shadows the inferred .cts package source');
      matchingFile = requested.slice(0, -'.cjs'.length) + '.cts';
    } else if (extname(requested) === '') {
      // Bundler-specific extension ordering is outside the selected profile. Require
      // one direct .ts implementation and reject competing files or an index directory.
      const alternatives = ['', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.wasm'];
      if (alternatives.some(extension => existsSync(requested + extension))) {
        fail('ambiguous extensionless package dependency; specify a .ts source explicitly');
      }
      matchingFile += '.ts';
    } else if (!sourceExtension.test(requested)) {
      fail('relative package dependency requires an explicit TypeScript source, not an extension substitution');
    }
    if (checkedFile(matchingFile, 'runtime relative package target', fail) !== resolvedFile) {
      fail('checker and runtime relative package targets differ');
    }
    packageFiles.set(target, folder);
    return true;
  }
  return { claim, contains, projectImport };
}
