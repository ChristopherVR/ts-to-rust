// Interop mode (`--interop-package NAME`): a package that stays JavaScript.
//
// The program's own TypeScript compiles to Rust as usual. Imports of a selected package are
// lowered to calls into an embedded QuickJS engine that runs the package's own JavaScript,
// bundled into the generated Rust (see native/src/emitter/interop.rs and interop_runtime.rs).
// The boundary is typed by the package's declaration files under the program's checker:
// numbers, strings, booleans, null/undefined, arrays and plain records are copied at each call,
// class instances and other objects stay in JavaScript as handles, Rust functions passed as
// arguments are callbacks, and a thrown JavaScript error is a thrown error of the program.
// Everything the boundary cannot express fails at compile time, and a JavaScript value that does
// not match its declared type fails at run time.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { requireCalls } from './js-packages.mjs';
import { insideDirectory, selectExport, splitPackage } from './package-resolution.mjs';

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/u;
const builtins = new Set(builtinModules);
const isBuiltin = specifier => specifier.startsWith('node:') || builtins.has(specifier);
const builtinName = specifier => specifier.replace(/^node:/u, '').split('/')[0];
const importConditions = new Set(['import', 'node']);
const K = ts.SyntaxKind;

export function checkInteropPackages(names) {
  for (const name of names) {
    if (!packageName.test(name)) throw new Error('Expected an exact package name after --interop-package: ' + name);
  }
  return names;
}

function regularFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

// The installed package directory of `name`, found from `fromDirectory` upwards as Node does.
function packageDirectory(name, fromDirectory) {
  for (let directory = resolve(fromDirectory); ; directory = dirname(directory)) {
    const manifest = join(directory, 'node_modules', ...name.split('/'), 'package.json');
    if (regularFile(manifest)) return dirname(manifest);
    if (dirname(directory) === directory) return undefined;
  }
}

// The package (name and directory) a file belongs to: its nearest package.json with a name.
function owningPackage(file) {
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    const manifest = join(directory, 'package.json');
    if (regularFile(manifest)) {
      const data = JSON.parse(readFileSync(manifest, 'utf8'));
      if (typeof data.name === 'string') return { name: data.name, directory, data };
    }
    if (dirname(directory) === directory) return undefined;
  }
}

function formatOf(file, fail) {
  const extension = extname(file);
  if (extension === '.json') return 'json';
  if (extension === '.mjs') return 'module';
  if (extension === '.cjs') return 'commonjs';
  if (extension !== '.js') fail(`${file}: only .js, .mjs, .cjs and .json files can be bundled`);
  return owningPackage(file)?.data.type === 'module' ? 'module' : 'commonjs';
}

// Node's file resolution for ES modules (an exact file) and the package entry of a bare
// specifier: `exports` with the `import`/`node`/`default` conditions, else `main`, else index.js.
function resolvePackageEntry(specifier, fromDirectory, fail) {
  const parts = splitPackage(specifier);
  if (!parts) fail(`invalid package specifier ${specifier}`);
  const directory = packageDirectory(parts.name, fromDirectory);
  if (!directory) fail(`package ${parts.name} is not installed (looked in node_modules from ${fromDirectory})`);
  const data = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  let target;
  if (data.exports !== undefined) {
    target = selectExport(data.exports, parts.key, importConditions, message => fail(`${parts.name}: ${message}`));
    if (typeof target !== 'string') fail(`package ${parts.name} exports nothing for ${parts.key}`);
  } else if (parts.key === '.') {
    target = data.main ?? 'index.js';
  } else {
    target = parts.key;
  }
  const base = resolve(directory, target);
  const found = [base, base + '.js', base + '.json', join(base, 'index.js')].find(regularFile);
  if (!found) fail(`cannot resolve ${specifier} in ${directory}`);
  return found;
}

// The files of one interop package entry and everything they load, keyed by module id: the
// owning package's name and the path inside it (no machine-specific paths).
export class InteropBundle {
  constructor(fail) {
    this.fail = fail;
    this.files = new Map(); // real path -> { id, source, format, links }
    this.ids = new Set();
    this.entries = [];
  }

  idOf(file) {
    const owner = owningPackage(file);
    let id = owner ? owner.name + '/' + relative(owner.directory, file).split(sep).join('/') : relative(process.cwd(), file).split(sep).join('/');
    for (let n = 2; this.ids.has(id); n++) id = `${id}?${n}`;
    this.ids.add(id);
    return id;
  }

  add(file) {
    file = realpathSync.native(file);
    if (this.files.has(file)) return this.files.get(file).id;
    const format = formatOf(file, this.fail);
    const record = { id: this.idOf(file), source: readFileSync(file, 'utf8').replace(/\r\n?/gu, '\n'), format, links: [] };
    this.files.set(file, record);
    if (format === 'json') return record.id;
    const position = node => {
      const source = node.getSourceFile();
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      return `${file}:${line + 1}:${character + 1}`;
    };
    const source = ts.createSourceFile(file, record.source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const seen = new Map();
    const link = (specifier, node, names = []) => {
      if (seen.has(specifier)) {
        seen.get(specifier).names.push(...names);
        return;
      }
      let entry;
      if (isBuiltin(specifier)) {
        entry = { specifier, builtin: builtinName(specifier), names: [...names] };
      } else {
        let target;
        if (format === 'commonjs') {
          try {
            target = createRequire(file).resolve(specifier);
          } catch (error) {
            this.fail(`${position(node)}: cannot resolve require('${specifier}'): ${error.message.split('\n')[0]}`);
          }
        } else if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
          target = resolve(dirname(file), specifier);
          if (!regularFile(target)) this.fail(`${position(node)}: cannot resolve import '${specifier}' (ES modules name exact files)`);
        } else {
          target = resolvePackageEntry(specifier, dirname(file), message => this.fail(`${position(node)}: ${message}`));
        }
        const targetFormat = formatOf(target, this.fail);
        if (format === 'module' && targetFormat === 'commonjs') {
          this.fail(`${position(node)}: an ES module importing CommonJS ('${specifier}') is unsupported in interop mode`);
        }
        if (format === 'commonjs' && targetFormat === 'module') {
          this.fail(`${position(node)}: require of an ES module ('${specifier}') is unsupported in interop mode`);
        }
        entry = { specifier, file: target, names: [] };
      }
      seen.set(specifier, entry);
    };
    if (format === 'commonjs') {
      for (const call of requireCalls(source)) {
        if (call.specifier === undefined) this.fail(`${position(call.node)}: require needs one string literal argument in interop mode`);
        link(call.specifier, call.node);
      }
    } else {
      (function scan(node, bundle) {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
            && ts.isStringLiteral(node.moduleSpecifier)) {
          const names = [];
          const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
          if (clause?.name) names.push('default');
          if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            names.push(...clause.namedBindings.elements.map(element => (element.propertyName ?? element.name).text));
          }
          if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
            names.push(...node.exportClause.elements.map(element => (element.propertyName ?? element.name).text));
          }
          link(node.moduleSpecifier.text, node, names);
        } else if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
          bundle.fail(`${position(node)}: dynamic import() is unsupported in interop mode`);
        }
        ts.forEachChild(node, child => scan(child, bundle));
      })(source, this);
    }
    for (const entry of seen.values()) {
      if (entry.file) {
        record.links.push({ specifier: entry.specifier, file: this.add(entry.file) });
      } else {
        record.links.push({ specifier: entry.specifier, builtin: entry.builtin, names: [...new Set(entry.names)].sort() });
      }
    }
    return record.id;
  }

  // The entry of a specifier the program imports, resolved from the importing file.
  entry(specifier, fromFile) {
    const existing = this.entries.findIndex(entry => entry.specifier === specifier);
    if (existing >= 0) return existing;
    const file = resolvePackageEntry(specifier, dirname(fromFile), this.fail);
    this.entries.push({ specifier, file: this.add(file) });
    return this.entries.length - 1;
  }

  ir() {
    return { files: [...this.files.values()], entries: this.entries };
  }
}

// The lowering of interop imports in the program. `env` exposes the parts of the lowering it
// builds on (see src/transpile.mjs).
export function createInterop(names, env) {
  const { checker, fail } = env;
  const selected = new Set(names);
  const directories = new Map(); // package name -> real package directories (and @types)
  const bundle = new InteropBundle(message => { throw new Error(message); });
  const types = [];
  const typeIndex = new Map();
  const functions = [];
  const functionIndex = new Map();
  const entryModules = []; // entry index -> module symbol of its declarations

  const opt = type => type === 'f64' ? 'optionalnumber' : type === 'text' ? 'optionaltext' : `optional<${type}>`;

  function interopName(specifier) {
    const parts = splitPackage(specifier);
    return parts && selected.has(parts.name) ? parts.name : undefined;
  }

  // Whether a declaration comes from a selected package (its own types or `@types`).
  const declaredBy = new Map(); // source file -> whether a selected package declares it
  function isInteropDeclaration(declaration) {
    const source = declaration.getSourceFile();
    if (!declaredBy.has(source)) {
      const file = existsSync(source.fileName) ? realpathSync.native(source.fileName) : source.fileName;
      declaredBy.set(source, [...directories.values()].some(list => list.some(directory => insideDirectory(directory, file))));
    }
    return declaredBy.get(source);
  }

  function noteDirectory(name, fromFile) {
    const list = directories.get(name) ?? [];
    directories.set(name, list);
    for (const candidate of [name, '@types/' + (name.startsWith('@') ? name.slice(1).replace('/', '__') : name)]) {
      const directory = packageDirectory(candidate, dirname(fromFile));
      if (directory && !list.includes(realpathSync.native(directory))) list.push(realpathSync.native(directory));
    }
  }

  // An import of a selected package, seen while discovering modules (src/modules.mjs).
  function importStatement(statement, reject) {
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) return false;
    const name = interopName(specifier.text);
    if (!name) return false;
    if (ts.isExportDeclaration(statement)) reject(specifier, 're-exporting an interop package is unsupported; import it where it is used');
    if (statement.attributes) reject(statement, 'import attributes are unsupported for interop packages');
    const clause = statement.importClause;
    if (!clause) reject(statement, 'side-effect-only imports of an interop package are unsupported');
    if (clause.isTypeOnly) return true;
    noteDirectory(name, statement.getSourceFile().fileName);
    const index = bundle.entry(specifier.text, statement.getSourceFile().fileName);
    entryModules[index] ??= checker.getSymbolAtLocation(specifier);
    return true;
  }

  // `import('pkg')` of a selected package, seen while discovering modules: the package loads
  // with the others kept as JavaScript, and the import resolves to its module.
  function dynamicImport(call) {
    const specifier = call.arguments[0];
    if (call.arguments.length !== 1 || !ts.isStringLiteralLike(specifier)) fail(call, 'import() of an interop package takes its name');
    const name = interopName(specifier.text);
    noteDirectory(name, call.getSourceFile().fileName);
    const index = bundle.entry(specifier.text, call.getSourceFile().fileName);
    entryModules[index] ??= checker.getSymbolAtLocation(specifier);
    // Node settles the first import() of a CommonJS module after 11 jobs and later ones after
    // 8 (see docs/modules/resolution.md); an ES module's count depends on its import graph.
    const file = bundle.entries[index].file;
    if ([...bundle.files.values()].find(record => record.id === file)?.format !== 'commonjs') {
      fail(call, 'import() of a package kept as JavaScript needs a CommonJS package');
    }
  }

  const bare = node => {
    for (;;) {
      node = env.stripParens(node);
      if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
      else return node;
    }
  };
  // A const local naming an interop package's module, for its members (see `importBinding`):
  // `const m = await import('pkg')`, or the module's default export chosen as Node.js gives a
  // CommonJS package's (`'default' in m ? m.default : m`). `awaited` marks the first, whose
  // `await` still suspends.
  function localModule(declaration) {
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer
        || !(declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
    const value = bare(declaration.initializer);
    if (ts.isAwaitExpression(value)) {
      const call = bare(value.expression);
      if (!ts.isCallExpression(call) || call.expression.kind !== K.ImportKeyword || !ts.isStringLiteralLike(call.arguments[0])
          || !interopName(call.arguments[0].text)) return undefined;
      const specifier = call.arguments[0].text;
      return { entry: bundle.entry(specifier, call.getSourceFile().fileName), path: [], namespace: true, label: specifier, awaited: true };
    }
    if (!ts.isConditionalExpression(value)) return undefined;
    const test = bare(value.condition);
    const module = node => {
      const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
      const found = symbol?.declarations?.length === 1 && localModule(symbol.declarations[0]);
      return found && found.path.length === 0 ? { symbol, found } : undefined;
    };
    const tested = ts.isBinaryExpression(test) && test.operatorToken.kind === K.InKeyword && ts.isStringLiteralLike(test.left)
      && test.left.text === 'default' && module(bare(test.right));
    const chosen = bare(value.whenTrue);
    const other = module(bare(value.whenFalse));
    if (!tested || !other || other.symbol !== tested.symbol || !ts.isPropertyAccessExpression(chosen) || chosen.name.text !== 'default'
        || module(bare(chosen.expression))?.symbol !== tested.symbol) return undefined;
    return { ...tested.found, path: ['default'], awaited: false };
  }

  // The export path an identifier imported from an interop package names.
  function importBinding(node) {
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return undefined;
    const local = localModule(declaration);
    if (local) return { entry: local.entry, path: local.path, namespace: true, label: local.label };
    let path;
    let statement;
    if (ts.isImportSpecifier(declaration)) {
      if (declaration.isTypeOnly) return undefined;
      path = [(declaration.propertyName ?? declaration.name).text];
      statement = declaration.parent.parent.parent;
    } else if (ts.isImportClause(declaration)) {
      path = ['default'];
      statement = declaration.parent;
    } else if (ts.isNamespaceImport(declaration)) {
      path = [];
      statement = declaration.parent.parent;
    } else {
      return undefined;
    }
    if (statement.importClause?.isTypeOnly || !ts.isStringLiteral(statement.moduleSpecifier)) return undefined;
    const name = interopName(statement.moduleSpecifier.text);
    if (!name) return undefined;
    const entry = bundle.entry(statement.moduleSpecifier.text, statement.getSourceFile().fileName);
    return { entry, path, namespace: path.length === 0, label: `${statement.moduleSpecifier.text}` };
  }

  // An expression naming an export of an interop package: an imported name, or a member of a
  // namespace import.
  function entity(node) {
    node = env.stripParens(node);
    const binding = importBinding(node);
    if (binding) return binding;
    if (ts.isPropertyAccessExpression(node) && !env.q(node)) {
      const base = entity(node.expression);
      if (base?.namespace) return { ...base, path: [...base.path, node.name.text], namespace: false };
    }
    return undefined;
  }

  const F = ts.TypeFlags;

  // Whether a type is an object that stays in JavaScript: a class instance or an object with
  // methods or accessors declared by an interop package.
  function isHandleType(type) {
    if (!(type.flags & F.Object) || checker.isArrayType(type) || checker.isTupleType(type)) return false;
    const symbol = type.symbol;
    if (!symbol?.declarations?.length || !symbol.declarations.every(isInteropDeclaration)) return false;
    if (type.getCallSignatures().length && !checker.getPropertiesOfType(type).length) return false;
    if (symbol.flags & ts.SymbolFlags.Class) return true;
    return checker.getPropertiesOfType(type).some(property => property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))
      || type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0
      // An object of only an index signature is a dictionary (copied), one with members too a handle.
      || checker.getIndexInfosOfType(type).length > 0 && checker.getPropertiesOfType(type).length > 0;
  }

  // The compiler type of a type made of interop handles (`Document`, `Element | null`).
  function valueType(type) {
    if (!selected.size) return undefined;
    const parts = type.isUnion() ? type.types : [type];
    const defined = parts.filter(part => !(part.flags & (F.Null | F.Undefined)));
    if (!defined.length || !defined.every(isHandleType)) return undefined;
    const nulls = parts.some(part => part.flags & F.Null);
    const undef = parts.some(part => part.flags & F.Undefined);
    if (nulls && undef) return 'nullish<jsobject>';
    return nulls || undef ? opt('jsobject') : 'jsobject';
  }

  function addType(descriptor, scalar) {
    const key = JSON.stringify(descriptor);
    if (!typeIndex.has(key)) {
      typeIndex.set(key, types.length);
      types.push(descriptor);
    }
    return { index: typeIndex.get(key), scalar };
  }

  // The export path of a class declared by an interop package, for `instanceof` checks.
  function classPath(symbol) {
    for (const [entry, module] of entryModules.entries()) {
      if (!module) continue;
      for (const exported of checker.getExportsOfModule(module)) {
        let target = exported;
        if (target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
        if (target === symbol) return { entry, path: [exported.escapedName === 'export=' ? 'default' : exported.name] };
      }
    }
    return undefined;
  }

  const TYPED = new Map([['Uint8Array', 'u8'], ['Int8Array', 'i8'], ['Uint16Array', 'u16'], ['Int16Array', 'i16'],
    ['Uint32Array', 'u32'], ['Int32Array', 'i32']]);

  // `a;b<c;d>;e` split at the semicolons outside angle brackets.
  function splitTop(text) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      if (text[index] === '<') depth++;
      else if (text[index] === '>') depth--;
      else if (text[index] === ';' && !depth) {
        parts.push(text.slice(start, index));
        start = index + 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  }

  // The boundary type of a compiler type: how a value whose declared type is `any`, `unknown`
  // or a union the boundary cannot tell apart crosses, as the type it has in the program.
  function describeScalar(scalar, node, where) {
    const shorthand = { optionalnumber: 'optional<f64>', optionaltext: 'optional<text>', 'array:f64': 'array<f64>',
      'array:bool': 'array<bool>', 'array:text': 'array<text>' };
    const type = shorthand[scalar] ?? scalar;
    const inner = prefix => type.startsWith(prefix + '<') && type.endsWith('>') ? type.slice(prefix.length + 1, -1) : undefined;
    if (type === 'f64') return addType({ t: 'number' }, 'f64');
    if (type === 'text') return addType({ t: 'string' }, 'text');
    if (type === 'bool') return addType({ t: 'boolean' }, 'bool');
    if (type === 'bigint') return addType({ t: 'bigint' }, 'bigint');
    if (type === 'jsobject') return addType({ t: 'any' }, 'jsobject');
    // A dynamically typed value of the program (unknown data): copied as the plain value it holds.
    if (type === 'dyn') return addType({ t: 'dyn' }, 'dyn');
    if (type === 'symbol') return addType({ t: 'symbol' }, 'symbol');
    if (type === 'date') return addType({ t: 'date' }, 'date');
    const keyed = /^map<(f64|text|bool),(.*)>$/u.exec(type);
    if (keyed) {
      const key = describeScalar(keyed[1], node, `a key of ${where}`);
      const value = describeScalar(keyed[2], node, `a value of ${where}`);
      return addType({ t: 'map', key: key.index, value: value.index }, `map<${key.scalar},${value.scalar}>`);
    }
    if (/^set<(f64|text|bool)>$/u.test(type)) {
      const value = describeScalar(inner('set'), node, `a value of ${where}`);
      return addType({ t: 'set', of: value.index }, `set<${value.scalar}>`);
    }
    const typed = /^typed<(u8|i8|u16|i16|u32|i32)>$/u.exec(type);
    if (typed) return addType({ t: 'typed', kind: typed[1] }, type);
    if (inner('array') !== undefined) {
      const element = describeScalar(inner('array'), node, `an element of ${where}`);
      return addType({ t: 'array', of: element.index }, `array<${element.scalar}>`);
    }
    if (inner('optional') !== undefined) {
      const value = describeScalar(inner('optional'), node, where);
      return addType({ t: 'optional', of: value.index, null: false }, opt(value.scalar));
    }
    if (inner('nullish') !== undefined) {
      const value = describeScalar(inner('nullish'), node, where);
      return addType({ t: 'nullish', of: value.index }, `nullish<${value.scalar}>`);
    }
    if (inner('dict') !== undefined) {
      const value = describeScalar(inner('dict'), node, `a value of ${where}`);
      return addType({ t: 'dict', of: value.index }, `dict<${value.scalar}>`);
    }
    if (inner('promise') !== undefined) {
      const value = inner('promise') === 'void' ? addType({ t: 'void' }, 'void') : describeScalar(inner('promise'), node, where);
      return addType({ t: 'promise', of: value.index }, `promise<${value.scalar}>`);
    }
    if (inner('union') !== undefined) {
      const members = splitTop(inner('union')).map(member => describeScalar(member, node, where));
      return addType({ t: 'union', members: members.map(member => member.index) }, type);
    }
    const name = inner('record');
    if (name !== undefined) {
      const fields = env.recordFields(name);
      if (/^Tuple\d/u.test(name) && fields.every((field, index) => field.name === '_' + index)) {
        const elements = fields.map((field, index) => describeScalar(field.type, node, `element ${index} of ${where}`));
        return addType({ t: 'tuple', name, elements: elements.map(element => element.index) }, type);
      }
      const described = fields.map(field => {
        const value = describeScalar(field.type, node, `field ${field.name} of ${where}`);
        return { name: field.name, optional: /^optional|^nullish/u.test(shorthand[field.type] ?? field.type), of: value.index };
      });
      return addType({ t: 'record', name, fields: described }, type);
    }
    return fail(node, `${where} is a value of type ${scalar} in the program, which cannot cross the interop boundary`);
  }

  // A boundary type, or undefined when the type cannot cross (`describe` without failing).
  function attempt(describeIt) {
    try {
      return describeIt();
    } catch (error) {
      if (error instanceof Error && !(error instanceof TypeError) && !(error instanceof RangeError)) return undefined;
      throw error;
    }
  }

  // The boundary type of a declared type: its descriptor index and compiler type.
  function describe(type, node, where, callback = false) {
    const text = () => checker.typeToString(type);
    if (type.flags & (F.Any | F.Unknown)) {
      // A value of any type: Rust holds it as a handle.
      return addType({ t: 'any' }, 'jsobject');
    }
    if (type.flags & F.Void) return addType({ t: 'void' }, 'void');
    if (type.flags & F.Never) fail(node, `${where} is typed never; it cannot cross the interop boundary`);
    if (type.isUnion()) {
      const parts = type.types;
      const nulls = parts.some(part => part.flags & F.Null);
      const undef = parts.some(part => part.flags & (F.Undefined | F.Void));
      const rest = parts.filter(part => !(part.flags & (F.Null | F.Undefined | F.Void)));
      if (!rest.length) fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary`);
      let inner;
      if (rest.every(part => part.flags & F.EnumLike)) inner = enumOf(rest.length === 1 ? rest[0] : checker.getUnionType(rest), node, where, text);
      else if (rest.every(part => part.flags & F.StringLike)) inner = addType({ t: 'string' }, 'text');
      else if (rest.every(part => part.flags & F.NumberLike && !(part.flags & F.EnumLike))) inner = addType({ t: 'number' }, 'f64');
      else if (rest.every(part => part.flags & F.BooleanLike)) inner = addType({ t: 'boolean' }, 'bool');
      else if (rest.every(isHandleType)) inner = handle(rest, node);
      else if (rest.length === 1) inner = describe(rest[0], node, where, callback);
      else if (/^record</u.test(env.valueType(rest.length === parts.length ? type : checker.getUnionType(rest)) ?? '')
          && !env.looseRecord(env.valueType(rest.length === parts.length ? type : checker.getUnionType(rest)))) {
        // A union of records the program holds as one record (a discriminated union): its
        // fields, each optional where a member lacks it, are copied.
        inner = describeScalar(env.valueType(rest.length === parts.length ? type : checker.getUnionType(rest)), node, where);
      } else inner = union(rest, node, where, text);
      if (inner.scalar === 'void' || inner.scalar.startsWith('optional') || inner.scalar.startsWith('nullish')) {
        fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary`);
      }
      if (nulls && undef) return addType({ t: 'nullish', of: inner.index }, `nullish<${inner.scalar}>`);
      if (nulls || undef) return addType({ t: 'optional', of: inner.index, null: nulls }, opt(inner.scalar));
      return inner;
    }
    if (type.flags & F.EnumLike) return enumOf(type, node, where, text);
    if (type.flags & F.StringLike) return addType({ t: 'string' }, 'text');
    if (type.flags & F.NumberLike) return addType({ t: 'number' }, 'f64');
    if (type.flags & F.BooleanLike) return addType({ t: 'boolean' }, 'bool');
    if (type.flags & (F.Null | F.Undefined)) fail(node, `${where} is typed ${text()} alone; it cannot cross the interop boundary`);
    if (type.flags & F.BigIntLike) return addType({ t: 'bigint' }, 'bigint');
    if (type.flags & F.ESSymbolLike) return addType({ t: 'symbol' }, 'symbol');
    if (type.flags & F.TypeParameter) fail(node, `${where} is generic (${text()}); give it a concrete type at the call`);
    const symbolName = type.symbol?.name ?? type.aliasSymbol?.name;
    const library = type.symbol?.declarations?.length
      && type.symbol.declarations.every(declaration => env.isDefaultLibrary(declaration.getSourceFile()));
    if (symbolName === 'Promise' && library) {
      const awaited = checker.getAwaitedType(type) ?? checker.getTypeArguments(type)[0];
      const value = awaited.flags & (F.Void | F.Undefined) ? addType({ t: 'void' }, 'void')
        : describe(awaited, node, `the value of ${where}`, false);
      return addType({ t: 'promise', of: value.index }, `promise<${value.scalar}>`);
    }
    if (symbolName === 'PromiseLike' || checker.getPropertyOfType(type, 'then') && !isHandleType(type)) {
      // A thenable: resolved as `await` resolves it, into a promise of its awaited type.
      const awaited = checker.getAwaitedType(type);
      if (!awaited || awaited === type) fail(node, `${where} is typed ${text()}, whose then method is not a thenable's`);
      const value = awaited.flags & (F.Void | F.Undefined) ? addType({ t: 'void' }, 'void')
        : describe(awaited, node, `the value of ${where}`, false);
      return addType({ t: 'promise', of: value.index, thenable: true }, `promise<${value.scalar}>`);
    }
    if (library && symbolName === 'Date') return addType({ t: 'date' }, 'date');
    if (library && symbolName === 'RegExp') {
      fail(node, `${where} is a RegExp, which the program cannot hold (only a regular expression literal can be passed to a RegExp parameter)`);
    }
    if (library && (/^(?:\w*Error|WeakMap|WeakSet|WeakRef|FinalizationRegistry)$/u.test(symbolName ?? ''))) {
      fail(node, `${where} is typed ${text()}, a built-in object the program cannot hold across the interop boundary`
        + (symbolName.endsWith('Error') ? ' (a thrown error crosses as the error a catch sees)' : ''));
    }
    if (library && (symbolName === 'Map' || symbolName === 'Set' || symbolName === 'ReadonlyMap' || symbolName === 'ReadonlySet')) {
      const args = checker.getTypeArguments(type);
      const parts = args.map((arg, index) => describe(arg, node, `${index ? 'a value' : 'a key'} of ${where}`, false));
      const compiled = symbolName.endsWith('Map') ? `map<${parts[0].scalar},${parts[1].scalar}>` : `set<${parts[0].scalar}>`;
      if (!['f64', 'text', 'bool'].includes(parts[0].scalar)) {
        fail(node, `${where} is typed ${text()}; the program's Map keys and Set values are numbers, strings or booleans`);
      }
      return symbolName.endsWith('Map') ? addType({ t: 'map', key: parts[0].index, value: parts[1].index }, compiled)
        : addType({ t: 'set', of: parts[0].index }, compiled);
    }
    const nodeBuffer = symbolName === 'Buffer' && type.symbol.declarations?.every(declaration =>
      /[\\/]@types[\\/]node[\\/]/u.test(declaration.getSourceFile().fileName));
    if (TYPED.has(symbolName) && library || nodeBuffer) {
      const kind = TYPED.get(symbolName) ?? 'u8';
      return addType({ t: 'typed', kind }, `typed<${kind}>`);
    }
    if (checker.isArrayType(type)) {
      const element = describe(checker.getTypeArguments(type)[0], node, `an element of ${where}`, false);
      if (element.scalar === 'void') fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary`);
      return addType({ t: 'array', of: element.index }, `array<${element.scalar}>`);
    }
    if (checker.isTupleType(type)) {
      const compiled = env.valueType(type);
      const elements = checker.getTypeArguments(type);
      // (Optional and rest elements beside other types: the boundary does not check how many
      // elements arrive, which positional reads rely on.)
      if (!env.heldTuple(type) && (compiled?.startsWith('array<') || compiled?.startsWith('array:'))) {
        const element = describe(checker.getUnionType(elements), node, `an element of ${where}`, false);
        return addType({ t: 'array', of: element.index }, `array<${element.scalar}>`);
      }
      const name = /^record<(.*)>$/u.exec(compiled ?? '')?.[1];
      if (!name || type.target?.hasRestElement) fail(node, `${where} is a tuple (${text()}) the program cannot hold`);
      const described = elements.map((element, index) => describe(element, node, `element ${index} of ${where}`, false));
      const fields = env.recordFields(name);
      described.forEach((element, index) => {
        if (fields[index]?.type !== element.scalar) {
          fail(node, `${where}: element ${index} is ${element.scalar} at the boundary but ${fields[index]?.type} in the program`);
        }
      });
      return addType({ t: 'tuple', name, elements: described.map(element => element.index) }, compiled);
    }
    if (type.flags & F.Object && type.getCallSignatures().length && !type.getConstructSignatures().length
        && !checker.getPropertiesOfType(type).length) {
      if (!callback) fail(node, `${where} is a function (${text()}); only Rust functions passed as arguments can cross the interop boundary`);
      const signatures = type.getCallSignatures();
      if (signatures.length !== 1 || signatures[0].typeParameters?.length) {
        fail(node, `${where} has overloaded or generic call signatures (${text()}); callbacks need one concrete signature`);
      }
      const [signature] = signatures;
      const params = signature.parameters.map((param, position) => {
        const declaration = param.valueDeclaration;
        if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) {
          fail(node, `${where} has a rest parameter; callbacks need plain or optional parameters`);
        }
        const described = describe(checker.getTypeOfSymbol(param), node, `parameter ${position + 1} of ${where}`, false);
        if (described.scalar === 'void') fail(node, `${where} has a void parameter`);
        return described;
      });
      const returned = checker.getReturnTypeOfSignature(signature);
      const result = describe(returned, node, `the result of ${where}`, false);
      return addType({ t: 'function', params: params.map(param => param.index), result: result.index },
        `fn<${[result.scalar, ...params.map(param => param.scalar)].join(';')}>`);
    }
    if (isHandleType(type)) return handle([type], node);
    const record = env.valueType(type);
    const dict = /^dict<(.*)>$/u.exec(record ?? '');
    if (dict) {
      const [info] = checker.getIndexInfosOfType(type);
      const value = info ? describe(info.type, node, `a value of ${where}`, false) : describeScalar(dict[1], node, where);
      if (value.scalar !== dict[1]) fail(node, `${where}: its values are ${value.scalar} at the boundary but ${dict[1]} in the program`);
      return addType({ t: 'dict', of: value.index }, record);
    }
    if (type.flags & F.Object && type.symbol?.declarations?.some(declaration => env.isDefaultLibrary(declaration.getSourceFile()))) {
      fail(node, `${where} is typed ${text()}, a built-in object that cannot cross the interop boundary`);
    }
    const name = /^record<(.*)>$/u.exec(record ?? '')?.[1];
    if (!name) fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary (only numbers, strings, booleans, null, undefined, arrays, plain records and objects of the package can)`);
    const fields = env.recordFields(name).map(field => {
      const property = checker.getPropertyOfType(type, field.name);
      if (!property) fail(node, `${where}: record field ${field.name} is missing`);
      const described = describe(checker.getTypeOfSymbol(property), node, `field ${field.name} of ${where}`, false);
      if (described.scalar !== field.type) {
        fail(node, `${where}: field ${field.name} is ${described.scalar} at the boundary but ${field.type} in the program`);
      }
      return { name: field.name, optional: Boolean(property.flags & ts.SymbolFlags.Optional), of: described.index };
    });
    return addType({ t: 'record', name, fields }, record);
  }

  // An enum is its strings or its numbers, as the program holds it.
  function enumOf(type, node, where, text) {
    const compiled = env.valueType(type);
    if (compiled === 'text') return addType({ t: 'string' }, 'text');
    const parts = type.isUnion() ? type.types : [type];
    if (compiled === 'f64' || parts.every(part => part.flags & F.NumberLike)) return addType({ t: 'number' }, 'f64');
    return fail(node, `${where} is an enum mixing strings and numbers (${text()}), which the program cannot hold`);
  }

  // A union of types the boundary tells apart by their JavaScript types: primitives and one
  // array type, as the program's unions are.
  function union(parts, node, where, text) {
    const compiled = env.valueType(checker.getUnionType(parts));
    const members = /^union<(.*)>$/u.exec(compiled ?? '')?.[1];
    if (!members) fail(node, `${where} is typed ${text()}: a union the interop boundary cannot tell apart at run time`);
    const order = splitTop(members);
    const described = new Map();
    for (const part of parts) {
      const value = describe(part, node, where, false);
      described.set(value.scalar, value);
    }
    if (order.some(member => !described.has(member)) || described.size !== order.length) {
      fail(node, `${where} is typed ${text()}: a union the interop boundary cannot tell apart at run time`);
    }
    return addType({ t: 'union', members: order.map(member => described.get(member).index) }, compiled);
  }

  function handle(parts, node) {
    const names = [...new Set(parts.map(part => checker.typeToString(part)))];
    const symbols = new Set(parts.map(part => part.symbol));
    const [symbol] = symbols;
    const cls = symbols.size === 1 && symbol.flags & ts.SymbolFlags.Class ? classPath(symbol) : undefined;
    return addType({ t: 'handle', name: names.join(' | '), ...(cls ? { class: cls } : {}) }, 'jsobject');
  }

  function snake(text) {
    return text.replace(/([a-z0-9])([A-Z])/gu, '$1_$2').replace(/[^A-Za-z0-9]+/gu, '_').toLowerCase().replace(/^_+|_+$/gu, '');
  }

  function operation({ entry, kind, path, member = '', receiver, params, result, label, spreads = [] }) {
    const key = JSON.stringify([entry, kind, path, member, receiver, params, result, spreads]);
    if (functionIndex.has(key)) return functionIndex.get(key);
    const base = snake([kind, ...path, member].filter(Boolean).join('_')).slice(0, 40);
    const name = `op${functions.length}_${base}`.replace(/_+$/u, '');
    functions.push({ name, entry, kind, path, member, receiver, params, result, label, ...(spreads.length ? { spreads } : {}) });
    functionIndex.set(key, name);
    return name;
  }

  // The arguments of a call, converted to the declared parameter types of the signature the
  // checker resolved.
  function callArguments(node, signature, locals, label) {
    const args = node.arguments ?? [];
    const declarations = signature.declaration?.parameters ?? [];
    const restAt = declarations.findIndex(param => param.dotDotDotToken);
    // Spread arguments (`f(a, ...xs, b, ...ys)`) are arrays for the rest parameter.
    const misplaced = args.find((arg, position) => ts.isSpreadElement(arg) && (restAt < 0 || position < restAt));
    if (misplaced) fail(misplaced, 'a spread argument can only be passed for the rest parameter of an interop function');
    const params = [];
    const values = [];
    const spreads = [];
    for (const [position, arg] of args.entries()) {
      const where = `parameter ${position + 1} of ${label}`;
      if (ts.isSpreadElement(arg)) {
        // `f(...items)` for a rest parameter: JavaScript spreads the array.
        const declared = checker.getTypeOfSymbol(signature.parameters[restAt]);
        const value = env.expression(arg.expression, locals);
        const described = boundaryOf(declared, checker.getTypeAtLocation(arg.expression), value, arg, where);
        if (!described.scalar.startsWith('array<')) fail(arg, `the spread argument of ${label} must be an array`);
        spreads.push(position);
        params.push(described.index);
        values.push(env.coerce(value, described.scalar, arg));
        continue;
      }
      // Arguments for a rest parameter cross one by one, as its element type.
      const rest = restAt >= 0 && position >= restAt;
      const param = signature.parameters[rest ? restAt : position];
      if (!param) fail(arg, 'too many arguments for the interop function');
      let declared = checker.getTypeOfSymbol(param);
      if (rest) {
        declared = checker.isArrayType(declared) ? checker.getTypeArguments(declared)[0]
          : checker.getIndexTypeOfType(declared, ts.IndexKind.Number) ?? fail(arg, `the rest parameter of ${label} is not an array`);
      }
      const actual = checker.getTypeAtLocation(arg);
      // A defined argument is passed as the defined part of an optional parameter.
      if (!(actual.flags & (F.Null | F.Undefined | F.Void | F.Any | F.Unknown)) && !isDynamic(declared)
          && !(actual.isUnion() && actual.types.some(part => part.flags & (F.Null | F.Undefined)))) {
        declared = checker.getNonNullableType(declared);
      }
      // An async arrow is lowered for the declared callback type (async closures are function
      // values only here).
      const bare = env.stripParens(arg);
      // A regular expression literal for a RegExp parameter: JavaScript makes the RegExp.
      if (ts.isRegularExpressionLiteral(bare) && checker.getNonNullableType(declared).symbol?.name === 'RegExp') {
        params.push(addType({ t: 'regexp' }, 'text').index);
        values.push({ kind: 'textliteral', units: Array.from({ length: bare.text.length }, (_, index) => bare.text.charCodeAt(index)) });
        continue;
      }
      const asyncArrow = (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare))
        && bare.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword);
      const declaredCallback = asyncArrow && describe(declared, arg, where, true);
      // A function literal for a callback type with a rest parameter takes its own parameters
      // (JavaScript passes it every argument; it uses those it declares; see `boundaryOf`).
      const ownParameters = !asyncArrow && (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) && restCallback(declared);
      const value = asyncArrow ? env.asyncClosure(bare, locals, declaredCallback.scalar)
        : ownParameters ? env.closure(bare, locals, env.valueType(checker.getTypeAtLocation(bare))) : env.expression(arg, locals);
      const described = declaredCallback || boundaryOf(declared, actual, value, arg, where);
      if (described.scalar === 'void') fail(arg, `parameter ${position + 1} of ${label} is void`);
      if (described.scalar.startsWith('fn<')) {
        if (value.type !== described.scalar) {
          fail(arg, `this function does not match the callback type of ${label} (${value.type} given, ${described.scalar} declared)`);
        }
        // A function that can own what it captures (it changes no local it captures) is an
        // owned function JavaScript may keep; another is borrowed for the call.
        const type = 'func<' + described.scalar.slice(3);
        const owned = attempt(() => env.ownedFunction(value, type, arg));
        if (owned) {
          const { params: inner, result } = types[described.index];
          params.push(addType({ t: 'func', params: inner, result }, type).index);
          values.push(owned);
          continue;
        }
      }
      params.push(described.index);
      values.push(env.coerce(value, described.scalar, arg));
    }
    env.checkClosureArguments(node, values.map(ir => ({ ir })), locals);
    return { params, values, spreads };
  }

  // `any`, `unknown`, `object` and `{}`: types that say nothing of a value's shape.
  function isDynamic(type) {
    if (type.flags & (F.Any | F.Unknown | F.NonPrimitive)) return true;
    const parts = type.isUnion() ? type.types.filter(part => !(part.flags & (F.Null | F.Undefined))) : [type];
    return parts.length === 1 && parts[0] !== type ? isDynamic(parts[0])
      : Boolean(type.flags & F.Object) && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length
        && !type.getConstructSignatures().length && !checker.getIndexInfosOfType(type).length;
  }

  // The boundary type an argument crosses as: its declared type, or, when that is `any`,
  // `unknown` or a union the boundary cannot tell apart, the type the argument has.
  // A callback type with a rest parameter.
  const restCallback = type => type.getCallSignatures().length === 1
    && Boolean(type.getCallSignatures()[0].declaration?.parameters?.some(param => param.dotDotDotToken));

  function boundaryOf(declared, actual, value, node, where) {
    if (!isDynamic(declared)) {
      // A callback type with a rest parameter takes the program function's own parameters
      // (JavaScript passes it every argument; it uses those it declares).
      if (value.type.startsWith('fn<') && restCallback(declared)) {
        return describe(actual, node, where, true);
      }
      const described = declared.isUnion() ? attempt(() => describe(declared, node, where, true)) : describe(declared, node, where, true);
      // A program record passed for an options interface of the package (one with optional
      // methods, so a handle type) crosses as the plain object it is.
      const record = described?.scalar === 'jsobject' && value.type.startsWith('record<')
        && !(declared.symbol?.flags & ts.SymbolFlags.Class);
      if (described && !record) return described;
    }
    if (value.type.startsWith('fn<') || value.type.startsWith('func<')) {
      fail(node, `${where} is typed ${checker.typeToString(declared)}; a function passed for it needs a declared function type`);
    }
    // `null` or `undefined` for a parameter of any type: passed as itself.
    if (value.type === 'undefined') return describeScalar('nullish<jsobject>', node, where);
    if (value.type === 'dyn') return describeScalar('dyn', node, where);
    return attempt(() => describe(actual, node, where, false)) ?? describeScalar(value.type, node, where);
  }

  function resolvedSignature(node, label) {
    const signature = checker.getResolvedSignature(node);
    // A class without a declared constructor has an implicit one without parameters.
    if (signature && !signature.declaration && ts.isNewExpression(node) && !signature.parameters.length
        && checker.getTypeAtLocation(node.expression).symbol?.declarations?.every(isInteropDeclaration)) {
      return signature;
    }
    if (!signature?.declaration || signature.declaration.kind === K.JSDocSignature) {
      fail(node, `the call of ${label} does not resolve to one declared signature`);
    }
    if (!isInteropDeclaration(signature.declaration)) fail(node, `${label} is not declared by the interop package`);
    return signature;
  }

  const memberLabel = (type, member) => `${checker.typeToString(type)}.${member}`;

  // A receiver whose members are interop members: an object handle, or an export (a class
  // with static members, or a data object).
  function receiverOf(node, locals) {
    const exported = entity(node);
    if (exported) {
      if (exported.namespace) return undefined;
      return { entity: exported };
    }
    const type = env.typeAt(node);
    if (!valueType(type)) return undefined;
    return { type };
  }

  function lowerReceiver(receiver, node, locals) {
    if (receiver.entity) return { receiver: false, path: receiver.entity.path, entry: receiver.entity.entry };
    const value = env.expression(node, locals);
    if (value.type !== 'jsobject') {
      fail(node, `expected an interop object here, got ${value.type}; check it is defined first`);
    }
    return { receiver: true, path: [], value: value.ir };
  }

  // Members of an object handle: its package is loaded already (it made the object), so the
  // operation names entry 0 only to have one.
  const entryOfType = () => 0;

  function js(name, receiver, args) {
    return { kind: 'js', function: name, receiver: receiver ?? null, args };
  }

  // The lowering of an expression that uses an interop package, or undefined.
  function expression(node, locals) {
    if (!selected.size) return undefined;
    if (ts.isNewExpression(node)) {
      const target = entity(node.expression);
      if (!target) return undefined;
      const label = `new ${target.label}.${target.path.join('.')}`;
      const signature = resolvedSignature(node, label);
      const { params, values, spreads } = callArguments(node, signature, locals, label);
      const result = describe(checker.getTypeAtLocation(node), node, `the result of ${label}`);
      const name = operation({ entry: target.entry, kind: 'new', path: target.path, receiver: false, params, result: result.index, label, spreads });
      return { type: result.scalar, ir: js(name, null, values) };
    }
    if (ts.isCallExpression(node) && !env.q(node)) {
      const callee = env.stripParens(node.expression);
      const target = entity(callee);
      if (target) {
        if (target.namespace) fail(node, 'a namespace import is not callable');
        const label = `${target.label}.${target.path.join('.')}`;
        const signature = resolvedSignature(node, label);
        const { params, values, spreads } = callArguments(node, signature, locals, label);
        const result = describe(checker.getReturnTypeOfSignature(signature), node, `the result of ${label}`);
        const name = operation({ entry: target.entry, kind: 'call', path: target.path, receiver: false, params, result: result.index, label, spreads });
        return { type: result.scalar, ir: js(name, null, values) };
      }
      if (ts.isPropertyAccessExpression(callee) && !env.q(callee)) {
        const receiver = receiverOf(callee.expression, locals);
        if (!receiver) return undefined;
        const member = callee.name.text;
        const type = receiver.type ?? env.typeAt(callee.expression);
        const label = receiver.entity ? `${receiver.entity.label}.${[...receiver.entity.path, member].join('.')}` : memberLabel(type, member);
        const signature = resolvedSignature(node, label);
        const lowered = lowerReceiver(receiver, callee.expression, locals);
        const { params, values, spreads } = callArguments(node, signature, locals, label);
        const result = describe(checker.getReturnTypeOfSignature(signature), node, `the result of ${label}`);
        const name = operation({ entry: receiver.entity?.entry ?? entryOfType(type), kind: 'method', path: lowered.path, member,
          receiver: lowered.receiver, params, result: result.index, label, spreads });
        return { type: result.scalar, ir: js(name, lowered.value, values) };
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(node) && !env.q(node)) {
      const exported = entity(node);
      if (exported) return read(exported, node);
      const receiver = receiverOf(node.expression, locals);
      if (!receiver) return undefined;
      const member = node.name.text;
      const type = receiver.type ?? env.typeAt(node.expression);
      const property = checker.getPropertyOfType(checker.getApparentType(type), member)
        ?? checker.getPropertyOfType(env.typeAt(node.expression), member);
      if (!property?.declarations?.length || !property.declarations.every(isInteropDeclaration)) {
        fail(node, `${member} is not declared by the interop package for ${checker.typeToString(type)}`);
      }
      if (property.flags & ts.SymbolFlags.Method) {
        fail(node, `method ${member} of an interop object can only be called`);
      }
      const label = receiver.entity ? `${receiver.entity.label}.${[...receiver.entity.path, member].join('.')}` : memberLabel(type, member);
      const lowered = lowerReceiver(receiver, node.expression, locals);
      const result = describe(env.typeAt(node), node, `property ${label}`);
      const name = operation({ entry: receiver.entity?.entry ?? entryOfType(type), kind: 'get', path: lowered.path, member,
        receiver: lowered.receiver, params: [], result: result.index, label });
      return { type: result.scalar, ir: js(name, lowered.value, []) };
    }
    if (ts.isIdentifier(node)) {
      const exported = importBinding(node);
      if (!exported) return undefined;
      return read(exported, node);
    }
    if (ts.isElementAccessExpression(node) && valueType(env.typeAt(node.expression))) {
      fail(node, 'computed member access on interop objects is unsupported; call a method of the package');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && entity(node.right)) {
      fail(node, 'instanceof with an interop class is unsupported');
    }
    return undefined;
  }

  // An exported value read by itself (a constant), or a member of a namespace import.
  function read(exported, node) {
    if (exported.namespace) fail(node, 'a namespace import of an interop package can only be used for its members');
    const type = checker.getTypeAtLocation(node);
    const label = `${exported.label}.${exported.path.join('.')}`;
    if (type.getConstructSignatures().length || type.getCallSignatures().length && !isHandleType(type)) {
      fail(node, `${label} can only be called or constructed; interop functions and classes are not values`);
    }
    const result = describe(type, node, label);
    const name = operation({ entry: exported.entry, kind: 'value', path: exported.path, receiver: false, params: [], result: result.index, label });
    return { type: result.scalar, ir: js(name, null, []) };
  }

  // The lowering of a statement that writes an interop property (`object.name = value`) or calls
  // an interop function for its effect.
  function update(node, locals) {
    if (!selected.size) return undefined;
    node = env.stripParens(node);
    if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && !env.q(node.left)) {
      const receiver = receiverOf(node.left.expression, locals);
      if (!receiver) return undefined;
      if (node.operatorToken.kind !== K.EqualsToken) fail(node, 'only plain assignment (=) writes interop properties');
      const member = node.left.name.text;
      const type = receiver.type ?? env.typeAt(node.left.expression);
      const property = checker.getPropertyOfType(checker.getApparentType(type), member);
      if (!property?.declarations?.every(isInteropDeclaration)) fail(node.left, `${member} is not declared by the interop package`);
      const label = receiver.entity ? `${receiver.entity.label}.${[...receiver.entity.path, member].join('.')}` : memberLabel(type, member);
      const lowered = lowerReceiver(receiver, node.left.expression, locals);
      let declared = checker.getTypeOfSymbol(property);
      const actual = checker.getTypeAtLocation(node.right);
      if (!(actual.flags & (F.Null | F.Undefined)) && !(actual.isUnion() && actual.types.some(part => part.flags & (F.Null | F.Undefined)))) {
        declared = checker.getNonNullableType(declared);
      }
      const described = describe(declared, node.right, `property ${label}`);
      const value = env.coerce(env.expression(node.right, locals), described.scalar, node.right);
      const voidType = addType({ t: 'void' }, 'void');
      const name = operation({ entry: receiver.entity?.entry ?? entryOfType(type), kind: 'set', path: lowered.path, member,
        receiver: lowered.receiver, params: [described.index], result: voidType.index, label });
      return [{ kind: 'expr', value: js(name, lowered.value, [value]) }];
    }
    if (ts.isCallExpression(node)) {
      const lowered = expression(node, locals);
      if (!lowered) return undefined;
      return [{ kind: 'expr', value: lowered.ir }];
    }
    return undefined;
  }

  function ir() {
    if (!functions.length) return undefined;
    return { ...bundle.ir(), types, functions };
  }

  // A call of a function or method of an interop package (its callbacks may be kept).
  function isInteropCall(node) {
    if (!selected.size) return false;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    return Boolean(declaration && declaration.kind !== K.JSDocSignature && isInteropDeclaration(declaration));
  }

  return { importStatement, dynamicImport, localModule, valueType, expression, update, ir, isInteropDeclaration, interopName, isInteropCall };
}
