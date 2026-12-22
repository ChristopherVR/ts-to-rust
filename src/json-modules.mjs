// JSON modules (`import data from './data.json'`). The compiler host serves each JSON file the
// program imports as a TypeScript module whose default export is the file's value, as Node.js
// loads a JSON module: one object, shared by every importer, with no other export.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const SUFFIX = '.__tsr_json.ts';

// The JSON file a module stands for, or undefined.
export function jsonOrigin(fileName) {
  return fileName.endsWith(SUFFIX) ? fileName.slice(0, -SUFFIX.length) : undefined;
}

// `import ... with { type: 'json' }`, the attributes Node.js requires of a JSON module import.
export function jsonAttributes(attributes) {
  const [element, ...others] = attributes.elements;
  return attributes.token === ts.SyntaxKind.WithKeyword && !others.length && Boolean(element)
    && element.name.text === 'type' && ts.isStringLiteral(element.value) && element.value.text === 'json';
}

function moduleText(path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
  let value;
  try {
    value = JSON.parse(text, (key, item) => {
      // `{ "__proto__": ... }` is an ordinary property in JSON, and sets the prototype in an
      // object literal.
      if (key === '__proto__') throw new Error('a `__proto__` key is unsupported');
      return item;
    });
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
  // Primitives keep the widened type TypeScript gives an imported JSON value.
  const annotation = value === null ? ': null' : typeof value === 'object' ? '' : `: ${typeof value}`;
  return `const __tsr_json${annotation} = (\n${text}\n);\nexport default __tsr_json;\n`;
}

// `host` resolving imports of JSON files to their modules.
export function jsonHost(host, options) {
  const wrapped = Object.create(host);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options);
  const texts = new Map();
  const files = new Map();
  const text = path => {
    if (!texts.has(path)) texts.set(path, moduleText(path));
    return texts.get(path);
  };
  wrapped.fileExists = name => jsonOrigin(name) ? host.fileExists(jsonOrigin(name)) : host.fileExists(name);
  wrapped.readFile = name => jsonOrigin(name) ? text(jsonOrigin(name)) : host.readFile(name);
  wrapped.getSourceFile = (name, version, ...rest) => {
    const origin = jsonOrigin(name);
    if (!origin) return host.getSourceFile(name, version, ...rest);
    if (!files.has(name)) files.set(name, ts.createSourceFile(name, text(origin), version, true, ts.ScriptKind.TS));
    return files.get(name);
  };
  const resolveBase = host.resolveModuleNameLiterals?.bind(host) ?? ((literals, containingFile, redirected, compilerOptions, containingSource) =>
    literals.map(literal => ts.resolveModuleName(literal.text, containingFile, compilerOptions, host, cache, redirected,
      ts.getModeForUsageLocation(containingSource, literal, compilerOptions))));
  wrapped.resolveModuleNameLiterals = (literals, containingFile, ...rest) => resolveBase(literals, containingFile, ...rest).map(resolution => {
    const found = resolution.resolvedModule;
    if (!found || found.extension !== ts.Extension.Json || found.isExternalLibraryImport) return resolution;
    return { resolvedModule: { ...found, resolvedFileName: found.resolvedFileName + SUFFIX, extension: ts.Extension.Ts } };
  });
  return wrapped;
}
