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

  // The export path an identifier imported from an interop package names.
  function importBinding(node) {
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return undefined;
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
      || checker.getIndexInfosOfType(type).length > 0;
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

  // The boundary type of a declared type: its descriptor index and compiler type.
  function describe(type, node, where, callback = false) {
    const text = () => checker.typeToString(type);
    if (type.flags & (F.Any | F.Unknown)) {
      fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary; declare a concrete type`);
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
      if (rest.every(part => part.flags & F.StringLike)) inner = addType({ t: 'string' }, 'text');
      else if (rest.every(part => part.flags & F.NumberLike && !(part.flags & F.EnumLike))) inner = addType({ t: 'number' }, 'f64');
      else if (rest.every(part => part.flags & F.BooleanLike)) inner = addType({ t: 'boolean' }, 'bool');
      else if (rest.every(isHandleType)) inner = handle(rest, node);
      else if (rest.length === 1) inner = describe(rest[0], node, where, callback);
      else fail(node, `${where} is typed ${text()}: a union the interop boundary cannot tell apart at run time`);
      if (inner.scalar === 'void' || inner.scalar.startsWith('optional') || inner.scalar.startsWith('nullish')) {
        fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary`);
      }
      if (nulls && undef) return addType({ t: 'nullish', of: inner.index }, `nullish<${inner.scalar}>`);
      if (nulls || undef) return addType({ t: 'optional', of: inner.index, null: nulls }, opt(inner.scalar));
      return inner;
    }
    if (type.flags & F.EnumLike) fail(node, `${where} is an enum (${text()}); enums cannot cross the interop boundary`);
    if (type.flags & F.StringLike) return addType({ t: 'string' }, 'text');
    if (type.flags & F.NumberLike) return addType({ t: 'number' }, 'f64');
    if (type.flags & F.BooleanLike) return addType({ t: 'boolean' }, 'bool');
    if (type.flags & (F.Null | F.Undefined)) fail(node, `${where} is typed ${text()} alone; it cannot cross the interop boundary`);
    if (type.flags & (F.BigIntLike | F.ESSymbolLike)) fail(node, `${where} is typed ${text()}; bigint and symbol values cannot cross the interop boundary`);
    if (type.flags & F.TypeParameter) fail(node, `${where} is generic (${text()}); give it a concrete type at the call`);
    const symbolName = type.symbol?.name ?? type.aliasSymbol?.name;
    if ((symbolName === 'Promise' || symbolName === 'PromiseLike') || checker.getPropertyOfType(type, 'then')
        && !isHandleType(type)) {
      fail(node, `${where} is a Promise (${text()}): async results across the interop boundary are not supported yet`);
    }
    if (checker.isArrayType(type)) {
      const element = describe(checker.getTypeArguments(type)[0], node, `an element of ${where}`, false);
      if (element.scalar === 'void') fail(node, `${where} is typed ${text()}, which cannot cross the interop boundary`);
      return addType({ t: 'array', of: element.index }, `array<${element.scalar}>`);
    }
    if (checker.isTupleType(type)) fail(node, `${where} is a tuple (${text()}); tuples cannot cross the interop boundary`);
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
        if (declaration && ts.isParameter(declaration) && (declaration.dotDotDotToken || declaration.questionToken)) {
          fail(node, `${where} has an optional or rest parameter; callbacks need plain parameters`);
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
    if (type.flags & F.Object && type.symbol?.declarations?.some(declaration => env.isDefaultLibrary(declaration.getSourceFile()))) {
      fail(node, `${where} is typed ${text()}, a built-in object that cannot cross the interop boundary`);
    }
    const record = env.valueType(type);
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

  function operation({ entry, kind, path, member = '', receiver, params, result, label }) {
    const key = JSON.stringify([entry, kind, path, member, receiver, params, result]);
    if (functionIndex.has(key)) return functionIndex.get(key);
    const base = snake([kind, ...path, member].filter(Boolean).join('_')).slice(0, 40);
    const name = `op${functions.length}_${base}`.replace(/_+$/u, '');
    functions.push({ name, entry, kind, path, member, receiver, params, result, label });
    functionIndex.set(key, name);
    return name;
  }

  // The arguments of a call, converted to the declared parameter types of the signature the
  // checker resolved.
  function callArguments(node, signature, locals, label) {
    const args = node.arguments ?? [];
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments to an interop function are unsupported');
    const declarations = signature.declaration?.parameters ?? [];
    if (declarations.some(param => param.dotDotDotToken) && args.length >= declarations.length) {
      fail(node, 'rest parameters across the interop boundary are unsupported');
    }
    const params = [];
    const values = [];
    for (const [position, arg] of args.entries()) {
      const param = signature.parameters[position];
      if (!param) fail(arg, 'too many arguments for the interop function');
      let declared = checker.getTypeOfSymbol(param);
      const actual = checker.getTypeAtLocation(arg);
      // A defined argument is passed as the defined part of an optional parameter.
      if (!(actual.flags & (F.Null | F.Undefined | F.Void | F.Any | F.Unknown))
          && !(actual.isUnion() && actual.types.some(part => part.flags & (F.Null | F.Undefined)))) {
        declared = checker.getNonNullableType(declared);
      }
      const described = describe(declared, arg, `parameter ${position + 1} of ${label}`, true);
      if (described.scalar === 'void') fail(arg, `parameter ${position + 1} of ${label} is void`);
      const value = env.expression(arg, locals);
      if (described.scalar.startsWith('fn<') && value.type !== described.scalar) {
        fail(arg, `this function does not match the callback type of ${label} (${value.type} given, ${described.scalar} declared)`);
      }
      params.push(described.index);
      values.push(env.coerce(value, described.scalar, arg));
    }
    env.checkClosureArguments(node, values.map(ir => ({ ir })), locals);
    return { params, values };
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
      const { params, values } = callArguments(node, signature, locals, label);
      const result = describe(checker.getTypeAtLocation(node), node, `the result of ${label}`);
      const name = operation({ entry: target.entry, kind: 'new', path: target.path, receiver: false, params, result: result.index, label });
      return { type: result.scalar, ir: js(name, null, values) };
    }
    if (ts.isCallExpression(node) && !env.q(node)) {
      const callee = env.stripParens(node.expression);
      const target = entity(callee);
      if (target) {
        if (target.namespace) fail(node, 'a namespace import is not callable');
        const label = `${target.label}.${target.path.join('.')}`;
        const signature = resolvedSignature(node, label);
        const { params, values } = callArguments(node, signature, locals, label);
        const result = describe(checker.getReturnTypeOfSignature(signature), node, `the result of ${label}`);
        const name = operation({ entry: target.entry, kind: 'call', path: target.path, receiver: false, params, result: result.index, label });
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
        const { params, values } = callArguments(node, signature, locals, label);
        const result = describe(checker.getReturnTypeOfSignature(signature), node, `the result of ${label}`);
        const name = operation({ entry: receiver.entity?.entry ?? entryOfType(type), kind: 'method', path: lowered.path, member,
          receiver: lowered.receiver, params, result: result.index, label });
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

  return { importStatement, valueType, expression, update, ir, isInteropDeclaration, interopName };
}
