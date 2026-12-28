// `node:util` (and `util`): the functions compiled code supports, rewritten to plain TypeScript
// before the program is lowered, after which no import of the module remains.
//
// - `promisify(f)` called at once, or bound to a const that is only called: each call becomes
//   the promise Node.js's wrapper makes (`new Promise((resolve, reject) => f(...args, callback))`,
//   whose callback rejects with a truthy error and resolves with the first result). `f` is a
//   node:zlib callback function, a function the program declares, `setTimeout` or
//   `setImmediate` (whose custom forms resolve with the value after the delay), or a node:fs
//   callback function (which becomes node:fs/promises's function of the same name).
// - `format(...)` and `inspect(value)` call ambient functions the host layer lowers with the
//   console's formatter (src/host.mjs, native/src/host/console.rs).
// - `types.isDate(value)` and the other checks: the answer the argument's type fixes, else an
//   `instanceof` test.
// - `isDeepStrictEqual(a, b)`: generated functions comparing the values as Node.js does, by
//   the arguments' types (primitives, arrays, records, class instances, maps, sets, dates and
//   typed arrays).
// - `TextEncoder` and `TextDecoder` are the globals.
// - `deprecate(f, message, code?)` of a function the program declares: a wrapper with `f`'s
//   parameters that calls the ambient `__tsrDeprecationWarning` (Node.js's warning emitter, in
//   the event loop's runtime) and then `f`. Without a code each wrapper warns once, so the call
//   must run once: it initializes a top-level const.
// - `callbackify(f)` of an async function the program declares, called at once or bound to a const
//   that is only called: each call becomes a call of a generated function calling `f` and then
//   the callback from `process.nextTick` with `(null, result)` or the rejection reason.
// - `inherits(B, A)` of two classes, where nothing can tell the two apart: `class B extends A`.
//
// Everything else fails at conversion.
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';
import { emitNode } from './source-edits.mjs';

const K = ts.SyntaxKind;
const UTIL_MODULES = new Set(['node:util', 'util']);
const ZLIB_MODULES = new Set(['node:zlib', 'zlib']);
const FS_MODULES = new Set(['node:fs', 'fs']);
const ZLIB_CALLBACKS = new Set(['inflate', 'inflateRaw', 'gunzip', 'unzip', 'brotliDecompress', 'deflate', 'deflateRaw', 'gzip', 'brotliCompress',
  'zstdCompress', 'zstdDecompress']);
// node:fs callback functions whose node:fs/promises function has the same name and result.
const FS_CALLBACKS = new Set(['readFile', 'writeFile', 'appendFile', 'readdir', 'mkdir', 'unlink', 'rm', 'rename',
  'copyFile', 'stat', 'lstat', 'realpath', 'mkdtemp', 'rmdir', 'truncate', 'access']);
const TYPED_ARRAYS = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
  'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];
const ERRORS = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError',
  'AggregateError', 'SuppressedError', 'DOMException'];
// The `util.types` checks: the standard library types whose values answer true, and the class an
// `instanceof` test uses when the argument's type does not fix the answer.
const TYPE_CHECKS = {
  isDate: [['Date'], 'Date'],
  isRegExp: [['RegExp'], 'RegExp'],
  isMap: [['Map'], 'Map'],
  isSet: [['Set'], 'Set'],
  isWeakMap: [['WeakMap'], 'WeakMap'],
  isWeakSet: [['WeakSet'], 'WeakSet'],
  isPromise: [['Promise'], 'Promise'],
  isNativeError: [ERRORS, 'Error'],
  isArrayBuffer: [['ArrayBuffer'], 'ArrayBuffer'],
  isSharedArrayBuffer: [['SharedArrayBuffer'], 'SharedArrayBuffer'],
  isAnyArrayBuffer: [['ArrayBuffer', 'SharedArrayBuffer'], undefined],
  isDataView: [['DataView'], 'DataView'],
  isTypedArray: [[...TYPED_ARRAYS, 'Buffer'], undefined],
  isArrayBufferView: [[...TYPED_ARRAYS, 'Buffer', 'DataView'], undefined],
  isGeneratorObject: [['Generator', 'AsyncGenerator'], undefined],
  isMapIterator: [['MapIterator'], undefined],
  isSetIterator: [['SetIterator'], undefined],
  isCryptoKey: [['CryptoKey'], 'CryptoKey'],
  ...Object.fromEntries(TYPED_ARRAYS.map(name => [`is${name}`, [name === 'Uint8Array' ? [name, 'Buffer'] : [name], name]])),
};
// Checks of functions, answered from the function's declaration.
const FUNCTION_CHECKS = new Set(['isAsyncFunction', 'isGeneratorFunction']);
// Standard library types whose values are only what they name: a value of one is never another.
const CONCRETE = new Set([...Object.values(TYPE_CHECKS).flatMap(([names]) => names), 'Array', 'ReadonlyArray',
  'Function', 'URL', 'URLSearchParams', 'Blob', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal',
  'ReadableStream', 'WritableStream', 'TransformStream', 'Headers', 'Request', 'Response', 'FormData', 'WeakRef',
  'FinalizationRegistry', 'Iterator', 'BigInt', 'Symbol']);

export const hasNodeUtil = text => /\bfrom\s*['"](?:node:)?util['"]|require\s*\(\s*['"](?:node:)?util['"]/u.test(text);

const TYPE_FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
// A type as text the module's top level can read: a type alias or interface declared in a
// function (`type R = { a: number }` in a body), which generated module-level functions cannot
// name, is written out (`{ a: number }`). Undefined when that is not possible (a class, a
// generic or a function type declared in the function).
export function moduleTypeText(checker, type, node, flags = TYPE_FLAGS) {
  const localDeclaration = symbol => Boolean(symbol?.declarations?.some(declaration => (ts.isTypeAliasDeclaration(declaration)
    || ts.isInterfaceDeclaration(declaration) || ts.isClassLike(declaration) || ts.isTypeParameterDeclaration(declaration))
    && !ts.isSourceFile(declaration.parent) && !ts.isModuleBlock(declaration.parent)));
  const seen = new Set();
  const mentionsLocal = item => {
    if (seen.has(item)) return false;
    seen.add(item);
    try {
      if (localDeclaration(item.aliasSymbol) || localDeclaration(item.symbol)) return true;
      if (item.isUnionOrIntersection()) return item.types.some(mentionsLocal);
      if (item.aliasTypeArguments?.some(mentionsLocal)) return true;
      if (item.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(item).some(mentionsLocal)) return true;
      if (item.flags & ts.TypeFlags.Object && !(item.objectFlags & ts.ObjectFlags.Reference) && item.symbol?.flags & ts.SymbolFlags.TypeLiteral) {
        return item.getProperties().some(property => mentionsLocal(checker.getTypeOfSymbolAtLocation(property, node)));
      }
      return false;
    } finally {
      seen.delete(item);
    }
  };
  const paren = text => /[|&]/u.test(text) && !/^[[{(]/u.test(text) ? `(${text})` : text;
  const write = item => {
    if (!mentionsLocal(item)) return checker.typeToString(item, node, flags);
    if (item.isUnion()) return item.types.map(part => paren(write(part))).join(' | ');
    if (item.isIntersection()) return item.types.map(part => paren(write(part))).join(' & ');
    if (localDeclaration(item.symbol) && !(item.symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral))) return undefined;
    if (checker.isArrayType(item)) {
      const element = write(checker.getTypeArguments(item)[0]);
      return element === undefined ? undefined : `${item.symbol?.name === 'ReadonlyArray' ? 'readonly ' : ''}(${element})[]`;
    }
    if (checker.isTupleType(item)) {
      const flagsOf = item.target.elementFlags;
      const parts = checker.getTypeArguments(item).map((part, index) => {
        const text = write(part);
        if (text === undefined) return undefined;
        return flagsOf[index] & ts.ElementFlags.Rest ? `...(${text})[]` : flagsOf[index] & ts.ElementFlags.Optional ? `(${text})?` : text;
      });
      return parts.includes(undefined) ? undefined : `${item.target.readonly ? 'readonly ' : ''}[${parts.join(', ')}]`;
    }
    if (item.objectFlags & ts.ObjectFlags.Reference && !localDeclaration(item.symbol)) {
      const args = checker.getTypeArguments(item).map(write);
      return args.includes(undefined) || !item.symbol ? undefined : `${item.symbol.name}<${args.join(', ')}>`;
    }
    if (!(item.flags & ts.TypeFlags.Object) || item.getCallSignatures().length || item.getConstructSignatures().length
        || checker.getIndexInfosOfType(item).length) return undefined;
    const fields = [];
    for (const property of item.getProperties()) {
      if (!/^[A-Za-z_$][\w$]*$/u.test(property.name)) return undefined;
      const declaration = property.valueDeclaration;
      const readonly = declaration && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly ? 'readonly ' : '';
      const optional = property.flags & ts.SymbolFlags.Optional;
      // The helpers only read the values: a wider type (`a?: T | undefined`) takes them too.
      const text = write(checker.getTypeOfSymbolAtLocation(property, node));
      if (text === undefined) return undefined;
      fields.push(`${readonly}${property.name}${optional ? '?' : ''}: ${text};`);
    }
    return `{ ${fields.join(' ')} }`;
  };
  return write(type);
}

const OBJECT_MEMBERS = 'the members of a set or the keys of a map are objects, which Node.js matches deeply rather than by identity';

export function lowerNodeUtil({ program, checker, files, fail, edits }) {
  let changed = false;
  // The `deprecate` calls of the whole program, numbered for the runtime.
  let deprecations = 0;
  // The functions callbackified calls make, numbered across the program (a file whose only
  // import was node:util is a script once it is gone, so the names must not clash).
  let callbackifies = 0;
  // The files whose deep comparisons share a memo type (`memoDeepEqual`), numbered across the
  // program.
  let memoFiles = 0;
  // Whether a comparison can meet a cycle (`deepCycles`), once known.
  let cycles;
  for (const file of files) {
    if (!hasNodeUtil(file.text) || program.isSourceFileDefaultLibrary(file) || file.isDeclarationFile) continue;
    if (lowerFile(file)) changed = true;
  }
  return changed;

  // The parts of a comparison `isDeepStrictEqual` makes that its argument types decide (see
  // `deepEqual` below), for the call `call`.
  function deepTools(call) {
    const unsupported = (why = 'its values are of types compiled code cannot compare as Node.js does') =>
      fail(call, `util.isDeepStrictEqual of these values is unsupported: ${why}`);
    const text = type => moduleTypeText(checker, type, call) ?? unsupported('its values are of a type declared in the function that generated code cannot name');
    const library = type => {
      const declarations = (type.aliasSymbol ?? type.symbol)?.declarations ?? [];
      return declarations.length > 0 && declarations.every(decl => decl.getSourceFile().isDeclarationFile);
    };
    const nameOf = type => (type.symbol ?? type.aliasSymbol)?.name;
    const typeArguments = type => type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [];
    // The kind of value a type holds, or undefined for one this does not compare.
    const kindOf = type => {
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
      const parts = type.isUnion() ? type.types : [type];
      const nullish = parts.filter(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void));
      if (nullish.length && nullish.length < parts.length) return 'nullable';
      for (const [kind, flags] of [['number', ts.TypeFlags.NumberLike], ['string', ts.TypeFlags.StringLike],
        ['boolean', ts.TypeFlags.BooleanLike], ['bigint', ts.TypeFlags.BigIntLike], ['symbol', ts.TypeFlags.ESSymbolLike]]) {
        if (parts.every(part => part.flags & flags)) return kind;
      }
      if (type.isUnion() || !(type.flags & ts.TypeFlags.Object)) return undefined;
      if (checker.isArrayType(type) || checker.isTupleType(type)) return 'array';
      if (checker.getIndexInfoOfType(type, ts.IndexKind.String) && !type.getProperties().length
          && !type.getCallSignatures().length) return 'dict';
      if (library(type)) {
        const name = nameOf(type);
        if (name === 'Date') return 'date';
        if (name === 'Map' || name === 'ReadonlyMap') return 'map';
        if (name === 'Set' || name === 'ReadonlySet') return 'set';
        if (TYPED_ARRAYS.includes(name)) return 'typed';
        return undefined;
      }
      if (type.symbol && type.symbol.flags & ts.SymbolFlags.Class) return 'class';
      if (type.getCallSignatures().length || type.getConstructSignatures().length) return undefined;
      if (checker.getIndexInfoOfType(type, ts.IndexKind.String)) return type.getProperties().length ? undefined : 'dict';
      if (checker.getIndexInfoOfType(type, ts.IndexKind.Number)) return undefined;
      return 'record';
    };
    // The own fields of a class instance type JavaScript enumerates: its property
    // declarations and parameter properties (not methods, accessors or #private fields).
    // An object literal's class (src/literal-classes.mjs) compares by every property, its
    // accessors' values and its methods' identities included, which the helpers do not read.
    const ownFields = type => (type.symbol?.name.startsWith(LITERAL_CLASS)
        && type.getProperties().some(property => !property.valueDeclaration || !ts.isPropertyDeclaration(property.valueDeclaration))
      ? unsupported('they have accessors or methods of their own') : type.getProperties()).filter(property => {
      const declaration = property.valueDeclaration;
      if (!declaration || ts.isPrivateIdentifier(declaration.name ?? declaration)) return false;
      if (declaration.modifiers?.some(modifier => modifier.kind === K.StaticKeyword || modifier.kind === K.DeclareKeyword)) return false;
      return ts.isPropertyDeclaration(declaration) || ts.isParameter(declaration);
    });
    // The classes of the program that extend `symbol`'s class, deepest first.
    const subclasses = symbol => {
      const found = [];
      for (const file of program.getSourceFiles()) {
        if (file.isDeclarationFile || program.isSourceFileDefaultLibrary(file)) continue;
        (function visit(node) {
          if (ts.isClassLike(node)) {
            const own = node.name ? checker.getSymbolAtLocation(node.name) : checker.getTypeAtLocation(node).symbol;
            let depth = 0;
            for (let base = checker.getDeclaredTypeOfSymbol(own); base;) {
              const [next] = checker.getBaseTypes(base);
              if (!next) break;
              depth++;
              const target = next.objectFlags & ts.ObjectFlags.Reference ? next.target : next;
              if (target.symbol === symbol) { found.push({ symbol: own, depth }); break; }
              base = target;
            }
          }
          ts.forEachChild(node, visit);
        })(file);
      }
      return found.sort((x, y) => y.depth - x.depth).map(entry => entry.symbol);
    };
    const access = (object, property) => /^[A-Za-z_$][\w$]*$/u.test(property.name)
      ? `${object}.${property.name}` : unsupported(`the key ${property.name} is not a plain name`);
    // Whether the class type `type` is `base` or extends it.
    const derives = (type, base) => {
      for (let current = type; current;) {
        if ((current.target ?? current).symbol === (base.target ?? base).symbol) return true;
        [current] = checker.getBaseTypes(current.target ?? current);
      }
      return false;
    };
    // Whether the members of a set (or keys of a map) of this type are primitives, which
    // Node.js finds with `has` (it compares objects deeply, which the helpers do not).
    const primitiveMembers = type => {
      const primitive = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.EnumLike;
      return Boolean(type) && (type.isUnion() ? type.types : [type]).every(part => part.flags & primitive);
    };
    // The kind of a comparison of values of types `tx` and `ty`, and the types it compares
    // (instances of a class and of a subclass compare as the base class's).
    const resolvePair = (tx, ty) => {
      const kind = [kindOf(tx), kindOf(ty)].includes('nullable') ? 'nullable' : kindOf(tx);
      if (!kind || kind !== 'nullable' && kind !== kindOf(ty)) unsupported();
      if (kind === 'class' && (tx.target ?? tx).symbol !== (ty.target ?? ty).symbol) {
        if (derives(ty, tx)) ty = tx;
        else if (derives(tx, ty)) tx = ty;
        else unsupported('they are instances of different classes');
      }
      return { kind, tx, ty };
    };
    // The own fields of instances of the class type `type` in the order Node.js lists their keys
    // (with class fields defined: from the base class on, each class's parameter properties,
    // then its property declarations).
    const classFields = type => {
      const chain = [];
      for (let current = checker.getDeclaredTypeOfSymbol((type.target ?? type).symbol); current;) {
        chain.unshift(current);
        const [next] = checker.getBaseTypes(current);
        current = next && (next.objectFlags & ts.ObjectFlags.Reference ? next.target : next);
      }
      const names = [];
      for (const declared of chain) {
        const declaration = declared.symbol.valueDeclaration;
        if (!declaration || !ts.isClassLike(declaration)) unsupported(`the class ${declared.symbol.name} has no declaration`);
        const constructor = declaration.members.find(member => ts.isConstructorDeclaration(member) && member.body);
        for (const parameter of constructor?.parameters ?? []) {
          if (ts.isParameterPropertyDeclaration(parameter, constructor) && ts.isIdentifier(parameter.name)) names.push(parameter.name.text);
        }
        for (const member of declaration.members) {
          if (!ts.isPropertyDeclaration(member) || ts.isPrivateIdentifier(member.name)) continue;
          if (member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword || modifier.kind === K.DeclareKeyword)) continue;
          if (!ts.isIdentifier(member.name)) unsupported(`the field ${member.name.getText()} is not a plain name`);
          names.push(member.name.text);
        }
      }
      const fields = ownFields(type);
      return [...new Set(names)].map(name => fields.find(property => property.name === name)).filter(Boolean);
    };
    // The pairs of types a comparison of `pair` compares next.
    const children = ({ kind, tx, ty }) => {
      const fieldType = property => checker.getTypeOfSymbolAtLocation(property, call);
      switch (kind) {
        case 'nullable': return [[checker.getNonNullableType(tx), checker.getNonNullableType(ty)]];
        case 'array': {
          const element = type => checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? unsupported();
          return [[element(tx), element(ty)]];
        }
        case 'class': {
          const symbol = (tx.target ?? tx).symbol;
          const types = [tx, ...subclasses(symbol).map(sub => checker.getDeclaredTypeOfSymbol(sub))];
          return types.flatMap(type => ownFields(type).map(property => [fieldType(property), fieldType(property)]));
        }
        case 'record':
          return tx.getProperties().map(property => {
            const other = ty.getProperty(property.name);
            return other ? [fieldType(property), fieldType(other)] : unsupported('they are objects of different types');
          });
        case 'dict':
          return [[checker.getIndexTypeOfType(tx, ts.IndexKind.String), checker.getIndexTypeOfType(ty, ts.IndexKind.String)]];
        case 'map': {
          const [, vx] = typeArguments(tx);
          const [, vy] = typeArguments(ty);
          return vx && vy ? [[vx, vy]] : unsupported();
        }
        default:
          return [];
      }
    };
    return { unsupported, text, library, nameOf, typeArguments, kindOf, ownFields, subclasses, access, derives, primitiveMembers,
      resolvePair, classFields, children };
  }

  // Whether some `isDeepStrictEqual` call of the program compares values whose types can refer to
  // themselves. Node.js compares without looking for cycles until a comparison overflows the
  // stack on one; from then on every comparison of the process uses its memo algorithm, whose
  // answers differ when objects recur. Such a program compares with `memoDeepEqual`.
  function deepCycles() {
    if (cycles !== undefined) return cycles;
    cycles = false;
    const deepEqualCallee = callee => {
      const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
      if (!name || name.text !== 'isDeepStrictEqual') return false;
      let symbol = checker.getSymbolAtLocation(name);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      return Boolean(symbol?.declarations?.length) && symbol.declarations.every(decl => decl.getSourceFile().isDeclarationFile);
    };
    const recursive = call => {
      const tools = deepTools(call);
      const done = new Set();
      const walk = (tx, ty, stack) => {
        const pair = tools.resolvePair(tx, ty);
        if (['number', 'string', 'boolean', 'bigint', 'symbol'].includes(pair.kind)) return false;
        const key = `${pair.tx.id}|${pair.ty.id}`;
        if (stack.has(key)) return true;
        if (done.has(key)) return false;
        stack.add(key);
        const found = tools.children(pair).some(([cx, cy]) => walk(cx, cy, stack));
        stack.delete(key);
        done.add(key);
        return found;
      };
      try {
        return walk(checker.getTypeAtLocation(call.arguments[0]), checker.getTypeAtLocation(call.arguments[1]), new Set());
      } catch {
        // The comparison fails at conversion, with its own message.
        return false;
      }
    };
    for (const file of files) {
      if (cycles || !hasNodeUtil(file.text) || program.isSourceFileDefaultLibrary(file) || file.isDeclarationFile) continue;
      (function visit(node) {
        if (cycles) return;
        if (ts.isCallExpression(node) && node.arguments.length === 2 && deepEqualCallee(node.expression) && recursive(node)) cycles = true;
        ts.forEachChild(node, visit);
      })(file);
    }
    return cycles;
  }

  function lowerFile(file) {
    // The util bindings: a named import is its function's path, a default or namespace import the
    // module's.
    const bindings = new Map();
    const imports = [];
    for (const statement of file.statements) {
      if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)
          && ts.isStringLiteral(statement.moduleReference.expression) && UTIL_MODULES.has(statement.moduleReference.expression.text)) {
        fail(statement, 'import node:util with an import declaration');
      }
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          && UTIL_MODULES.has(statement.moduleSpecifier.text)) {
        fail(statement, 're-exporting node:util is unsupported');
      }
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
          || !UTIL_MODULES.has(statement.moduleSpecifier.text)) continue;
      imports.push(statement);
      const clause = statement.importClause;
      if (!clause) continue;
      if (clause.name) bindings.set(checker.getSymbolAtLocation(clause.name), []);
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) bindings.set(checker.getSymbolAtLocation(named.name), []);
      else if (named) {
        for (const element of named.elements) {
          bindings.set(checker.getSymbolAtLocation(element.name), [(element.propertyName ?? element.name).text]);
        }
      }
    }
    if (!imports.length) return false;
    const list = edits.get(file);
    const overrides = new Map();
    const textOf = node => emitNode(node, inner => overrides.has(inner) ? overrides.get(inner)() : undefined);
    const argsText = args => args.map(textOf).join(', ');
    const helpers = [];
    const fsImports = new Set();
    const ambient = new Set();
    let helperCount = 0;
    // isDeepStrictEqual's generated functions comparing values of two types, by the pair of types.
    const generated = new Map();
    // The memo comparisons of this file (`memoDeepEqual`): the kinds of objects whose identity
    // the memo tracks (by a key, with their index and type), and the comparisons with an object
    // pair stack (their index and types).
    const memo = { suffix: undefined, kinds: new Map(), stacks: [], generated: new Map(), tops: 0 };

    // The util path a reference names (`['types', 'isDate']`), if it is one.
    const utilPath = node => {
      if (ts.isIdentifier(node)) return bindings.get(checker.getSymbolAtLocation(node));
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.name)) {
        const base = utilPath(node.expression);
        return base && [...base, node.name.text];
      }
      if (ts.isQualifiedName(node)) {
        const base = utilPath(node.left);
        return base && [...base, node.right.text];
      }
      return undefined;
    };
    const handled = new Set();
    const importNodes = new Set(imports);

    (function visit(node) {
      if (importNodes.has(node)) return;
      if (ts.isIdentifier(node) && bindings.has(checker.getSymbolAtLocation(node)) && !handled.has(node)) {
        let ref = node;
        while ((ts.isPropertyAccessExpression(ref.parent) && ref.parent.expression === ref)
            || (ts.isQualifiedName(ref.parent) && ref.parent.left === ref)) ref = ref.parent;
        handled.add(node);
        site(ref, utilPath(ref));
      }
      ts.forEachChild(node, visit);
    })(file);

    for (const statement of imports) overrides.set(statement, () => '');
    // The rewritten text: each outermost override replaces its node.
    (function apply(node) {
      if (overrides.has(node)) {
        list.push({ start: node.getStart(file), end: node.end, text: overrides.get(node)() });
        return;
      }
      ts.forEachChild(node, apply);
    })(file);
    const at = afterImports(file);
    const head = [...fsImports].map(name => `import { ${name} as __tsr_promisified_${name} } from 'node:fs/promises';`);
    if (ambient.has('format')) head.push('declare function __tsrUtilFormat(...args: any[]): string;');
    if (ambient.has('inspect')) head.push('declare function __tsrUtilInspect(value: any, options?: any): string;');
    if (ambient.has('unsupported')) head.push('declare function __tsrUnsupported(message: string): void;');
    if (ambient.has('callbackifyReason')) head.push('declare function __tsrCallbackifyReason(reason: unknown): NodeJS.ErrnoException;');
    if (ambient.has('deepCycles')) {
      head.push('declare function __tsrDeepCycles(on: boolean): boolean;', 'declare function __tsrSameObject(a: object, b: object): boolean;');
    }
    if (ambient.has('deprecate')) {
      head.push('declare function __tsrDeprecationWarning(id: number, hasCode: boolean, message: string, code: string): void;');
    }
    if (head.length) list.push({ start: at, end: at, text: head.join('\n') + '\n', order: -1 });
    if (memo.suffix !== undefined) finishMemo();
    if (helpers.length) list.push({ start: file.end, end: file.end, text: '\n' + helpers.join('\n') + '\n' });
    return true;

    function calledAt(ref) {
      const call = ref.parent;
      return ts.isCallExpression(call) && call.expression === ref && !call.questionDotToken ? call : undefined;
    }

    function site(ref, path) {
      const name = path.join('.');
      if (!path.length) fail(ref, 'node:util is not a value in compiled code; call its functions');
      if (name === 'TextEncoder' || name === 'TextDecoder') {
        const global = checker.resolveName(name, ref, ts.SymbolFlags.Value, false);
        if (!bindings.has(global) && !global?.declarations?.every(decl => decl.getSourceFile().isDeclarationFile)) {
          fail(ref, `util.${name} is the global ${name}, which a declaration of the program hides here`);
        }
        overrides.set(ref, () => name);
        return;
      }
      const call = calledAt(ref);
      if (name === 'inherits') return inherited(ref);
      const known = name === 'promisify' || name === 'callbackify' || name === 'format' || name === 'inspect' || name === 'isDeepStrictEqual' || name === 'deprecate' || name === 'stripVTControlCharacters' || name === 'styleText' || name === 'parseArgs'
        || path[0] === 'types' && path.length === 2 && (Object.hasOwn(TYPE_CHECKS, path[1]) || FUNCTION_CHECKS.has(path[1]));
      if (!known) fail(ref, `util.${name} is not supported by the host layer`);
      if (!call) fail(ref, `util.${name} must be called directly`);
      if (call.arguments.some(ts.isSpreadElement)) fail(call, `spread arguments to util.${name} are unsupported`);
      if (name === 'promisify') return promisified(call);
      if (name === 'callbackify') return callbackified(call);
      if (name === 'format') {
        ambient.add('format');
        overrides.set(call, () => `__tsrUtilFormat(${argsText(call.arguments)})`);
        return;
      }
      if (name === 'inspect') {
        if (call.arguments.length < 1 || call.arguments.length > 2) {
          fail(call, 'util.inspect takes a value and an options object (the legacy showHidden, depth and colors arguments are unsupported)');
        }
        const [value, options] = call.arguments;
        if (options && (checker.getTypeAtLocation(options).flags & ts.TypeFlags.BooleanLike)) {
          fail(options, 'util.inspect\'s legacy showHidden argument is unsupported; pass an options object');
        }
        ambient.add('inspect');
        overrides.set(call, () => `__tsrUtilInspect(${argsText(call.arguments)})`);
        return;
      }
      if (name === 'isDeepStrictEqual') return deepEqual(call);
      if (name === 'deprecate') return deprecated(call);
      if (name === 'stripVTControlCharacters') {
        if (call.arguments.length !== 1) fail(call, 'util.stripVTControlCharacters takes one string');
        if (!ambient.has('stripVT')) {
          ambient.add('stripVT');
          // Node.js's lib/internal/util/inspect.js `ansi` regex.
          helpers.push('function __tsrStripVT(str: string): string { return str.replace(/[\\u001B\\u009B][[\\]()#;?]*((?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?(?:\\u0007|\\u001B\\u005C|\\u009C))|(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))/gu, \'\'); }');
        }
        overrides.set(call, () => `__tsrStripVT(${argsText(call.arguments)})`);
        return;
      }
      if (name === 'styleText') {
        if (call.arguments.length < 2 || call.arguments.length > 3) fail(call, 'util.styleText takes a format, text and optional options');
        if (!ambient.has('styleText')) {
          ambient.add('styleText');
          helpers.push(`const __tsrStyleColors: Record<string, [number, number]> = {
  reset: [0, 0], bold: [1, 22], dim: [2, 22], italic: [3, 23], underline: [4, 24], blink: [5, 25],
  inverse: [7, 27], hidden: [8, 28], strikethrough: [9, 29], doubleunderline: [21, 24],
  black: [30, 39], red: [31, 39], green: [32, 39], yellow: [33, 39], blue: [34, 39], magenta: [35, 39], cyan: [36, 39], white: [37, 39],
  bgBlack: [40, 49], bgRed: [41, 49], bgGreen: [42, 49], bgYellow: [43, 49], bgBlue: [44, 49], bgMagenta: [45, 49], bgCyan: [46, 49], bgWhite: [47, 49],
  framed: [51, 54], overlined: [53, 55],
  gray: [90, 39], grey: [90, 39], redBright: [91, 39], greenBright: [92, 39], yellowBright: [93, 39], blueBright: [94, 39], magentaBright: [95, 39], cyanBright: [96, 39], whiteBright: [97, 39],
  bgGray: [100, 49], bgGrey: [100, 49], bgRedBright: [101, 49], bgGreenBright: [102, 49], bgYellowBright: [103, 49], bgBlueBright: [104, 49], bgMagentaBright: [105, 49], bgCyanBright: [106, 49], bgWhiteBright: [107, 49],
};
function __tsrStyleText(format: string | readonly string[], text: string, options?: { validateStream?: boolean }): string {
  const validate = options?.validateStream !== false;
  const list = typeof format === 'string' ? [format] : format;
  for (const name of list) {
    if (__tsrStyleColors[name] === undefined) throw new TypeError('The argument \\'format\\' must be one of the supported style names. Received ' + JSON.stringify(name));
  }
  if (validate && (!process.stdout.isTTY || process.env['NO_COLOR'] !== undefined || process.env['NODE_DISABLE_COLORS'] !== undefined)) return text;
  let out = text;
  for (let i = list.length - 1; i >= 0; i--) {
    const pair = __tsrStyleColors[list[i]!]!;
    const open = '\\u001b[' + String(pair[0]) + 'm';
    const close = '\\u001b[' + String(pair[1]) + 'm';
    out = open + out.replaceAll(close, open) + close;
  }
  return out;
}`);
        }
        overrides.set(call, () => `__tsrStyleText(${argsText(call.arguments)})`);
        return;
      }
      if (name === 'parseArgs') return parseArgsCall(call);
      return typeCheck(call, path[1]);
    }

    function parseArgsCall(call) {
      if (call.arguments.length > 1) fail(call, 'util.parseArgs takes at most one config object');
      let argsExpr = 'process.argv.slice(2)';
      let strict = true;
      let allowPositionals;
      let allowNegative = false;
      const opts = []; // { key, prop, type, short, multiple, defaultExpr }
      if (call.arguments.length === 1) {
        const cfg = ts.skipParentheses(call.arguments[0]);
        if (!ts.isObjectLiteralExpression(cfg)) fail(cfg, 'util.parseArgs config must be an object literal');
        for (const prop of cfg.properties) {
          if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
            fail(prop, 'util.parseArgs config only supports plain properties');
          }
          const key = prop.name.text;
          const val = ts.isPropertyAssignment(prop) ? ts.skipParentheses(prop.initializer) : prop.name;
          if (key === 'args') {
            argsExpr = textOf(val);
          } else if (key === 'strict') {
            if (val.kind !== ts.SyntaxKind.TrueKeyword && val.kind !== ts.SyntaxKind.FalseKeyword) {
              fail(val, 'util.parseArgs strict must be a boolean literal');
            }
            strict = val.kind === ts.SyntaxKind.TrueKeyword;
          } else if (key === 'allowPositionals') {
            if (val.kind !== ts.SyntaxKind.TrueKeyword && val.kind !== ts.SyntaxKind.FalseKeyword) {
              fail(val, 'util.parseArgs allowPositionals must be a boolean literal');
            }
            allowPositionals = val.kind === ts.SyntaxKind.TrueKeyword;
          } else if (key === 'allowNegative') {
            if (val.kind !== ts.SyntaxKind.TrueKeyword && val.kind !== ts.SyntaxKind.FalseKeyword) {
              fail(val, 'util.parseArgs allowNegative must be a boolean literal');
            }
            allowNegative = val.kind === ts.SyntaxKind.TrueKeyword;
          } else if (key === 'options') {
            if (!ts.isObjectLiteralExpression(val)) fail(val, 'util.parseArgs options must be an object literal');
            for (const optProp of val.properties) {
              if (!ts.isPropertyAssignment(optProp) || !(ts.isIdentifier(optProp.name) || ts.isStringLiteral(optProp.name))) {
                fail(optProp, 'util.parseArgs option entries must be plain properties');
              }
              const optName = optProp.name.text;
              const optObj = ts.skipParentheses(optProp.initializer);
              if (!ts.isObjectLiteralExpression(optObj)) fail(optObj, `util.parseArgs option '${optName}' must be an object literal`);
              let optType;
              let short;
              let multiple = false;
              let defaultExpr;
              for (const field of optObj.properties) {
                if (!ts.isPropertyAssignment(field) || !ts.isIdentifier(field.name)) {
                  fail(field, `util.parseArgs option '${optName}' only supports plain properties`);
                }
                const fval = ts.skipParentheses(field.initializer);
                if (field.name.text === 'type') {
                  if (!ts.isStringLiteral(fval) || (fval.text !== 'string' && fval.text !== 'boolean')) {
                    fail(fval, `util.parseArgs option '${optName}' type must be 'string' or 'boolean'`);
                  }
                  optType = fval.text;
                } else if (field.name.text === 'short') {
                  if (!ts.isStringLiteral(fval) || fval.text.length !== 1) {
                    fail(fval, `util.parseArgs option '${optName}' short must be a single character`);
                  }
                  short = fval.text;
                } else if (field.name.text === 'multiple') {
                  if (fval.kind !== ts.SyntaxKind.TrueKeyword && fval.kind !== ts.SyntaxKind.FalseKeyword) {
                    fail(fval, `util.parseArgs option '${optName}' multiple must be a boolean literal`);
                  }
                  multiple = fval.kind === ts.SyntaxKind.TrueKeyword;
                } else if (field.name.text === 'default') {
                  defaultExpr = textOf(fval);
                } else {
                  fail(field, `util.parseArgs option '${optName}': unsupported property '${field.name.text}'`);
                }
              }
              if (!optType) fail(optObj, `util.parseArgs option '${optName}' requires a type`);
              opts.push({ name: optName, type: optType, short, multiple, defaultExpr });
            }
          } else {
            fail(prop, `util.parseArgs option '${key}' is not supported`);
          }
        }
      }
      if (allowPositionals === undefined) allowPositionals = !strict;
      const fnName = `__tsr_parse_args_${helperCount++}`;
      const valueFields = opts.map(o => {
        const tsType = o.multiple ? (o.type === 'string' ? 'string[]' : 'boolean[]') : o.type;
        return `${JSON.stringify(o.name)}?: ${tsType} | undefined`;
      });
      const valuesType = valueFields.length ? `{ ${valueFields.join('; ')} }` : `Record<string, string | undefined>`;
      const initFields = opts.map((o, i) => {
        const varName = `__opt_${i}`;
        const tsType = o.multiple ? (o.type === 'string' ? 'string[]' : 'boolean[]') : o.type;
        const init = o.defaultExpr !== undefined ? `${o.defaultExpr}` : 'undefined';
        return `  let ${varName}: ${tsType} | undefined = ${init};\n  let __set_${i} = false;`;
      }).join('\n');
      const longCases = opts.map((o, i) => {
        const setBool = (val) => o.multiple
          ? `if (!__set_${i} || __opt_${i} === undefined) { __opt_${i} = [${val}]; __set_${i} = true; } else { __opt_${i}.push(${val}); }`
          : `__opt_${i} = ${val}; __set_${i} = true;`;
        const setStr = (valExpr) => o.multiple
          ? `if (!__set_${i} || __opt_${i} === undefined) { __opt_${i} = [${valExpr}]; __set_${i} = true; } else { __opt_${i}.push(${valExpr}); }`
          : `__opt_${i} = ${valExpr}; __set_${i} = true;`;
        if (o.type === 'boolean') {
          return `      if (__longName === ${JSON.stringify(o.name)}) {
        if (__hasEq) { ${strict ? `throw new TypeError("Option '--" + __longName + "' does not take an argument");` : ''} }
        ${setBool('true')}
        __matched = true;
      }${allowNegative ? ` else if (__longName === ${JSON.stringify('no-' + o.name)}) {
        if (__hasEq) { ${strict ? `throw new TypeError("Option '--" + __longName + "' does not take an argument");` : ''} }
        ${setBool('false')}
        __matched = true;
      }` : ''}`;
        }
        return `      if (__longName === ${JSON.stringify(o.name)}) {
        let __v: string;
        if (__hasEq) { __v = __eqVal; }
        else if (__i + 1 < __args.length) { __i++; __v = __args[__i]!; }
        else { throw new TypeError("Option '--${o.name} <value>' argument missing"); }
        ${setStr('__v')}
        __matched = true;
      }`;
      }).join(' else ');
      const shortCases = opts.filter(o => o.short).map(o => {
        const i = opts.indexOf(o);
        const setBool = o.multiple
          ? `if (!__set_${i} || __opt_${i} === undefined) { __opt_${i} = [true]; __set_${i} = true; } else { __opt_${i}.push(true); }`
          : `__opt_${i} = true; __set_${i} = true;`;
        const setStr = (valExpr) => o.multiple
          ? `if (!__set_${i} || __opt_${i} === undefined) { __opt_${i} = [${valExpr}]; __set_${i} = true; } else { __opt_${i}.push(${valExpr}); }`
          : `__opt_${i} = ${valExpr}; __set_${i} = true;`;
        if (o.type === 'boolean') {
          return `        if (__ch === ${JSON.stringify(o.short)}) { ${setBool} __shortMatched = true; }`;
        }
        return `        if (__ch === ${JSON.stringify(o.short)}) {
          let __v: string;
          if (__j + 1 < __arg.length) { __v = __arg.slice(__j + 1); __j = __arg.length; }
          else if (__i + 1 < __args.length) { __i++; __v = __args[__i]!; }
          else { throw new TypeError("Option '-${o.short}, --${o.name} <value>' argument missing"); }
          ${setStr('__v')}
          __shortMatched = true;
        }`;
      }).join(' else ');
      const returnValues = opts.length
        ? `{ ${opts.map((o, i) => `${JSON.stringify(o.name)}: __opt_${i}`).join(', ')} }`
        : `{}`;
      const positionalCheck = !allowPositionals && strict
        ? `throw new TypeError("Unexpected argument '" + __arg + "'. This command does not take positional arguments");`
        : `__positionals.push(__arg);`;
      helpers.push(`function ${fnName}(__args: readonly string[]): { values: ${valuesType}; positionals: string[] } {
${initFields}
  const __positionals: string[] = [];
  let __endOfOptions = false;
  for (let __i = 0; __i < __args.length; __i++) {
    const __arg = __args[__i]!;
    if (__endOfOptions) {
      ${positionalCheck}
      continue;
    }
    if (__arg === '--') {
      __endOfOptions = true;
      continue;
    }
    if (__arg.startsWith('--') && __arg.length > 2) {
      const __eq = __arg.indexOf('=');
      const __hasEq = __eq >= 0;
      const __longName = __hasEq ? __arg.slice(2, __eq) : __arg.slice(2);
      const __eqVal = __hasEq ? __arg.slice(__eq + 1) : '';
      let __matched = false;
      ${longCases || 'void __longName; void __hasEq; void __eqVal;'}
      if (!__matched) { ${strict ? `throw new TypeError("Unknown option '--" + __longName + "'");` : ''} }
      continue;
    }
    if (__arg.startsWith('-') && __arg.length > 1) {
      for (let __j = 1; __j < __arg.length; __j++) {
        const __ch = __arg[__j]!;
        let __shortMatched = false;
        ${shortCases || 'void __ch;'}
        if (!__shortMatched) { ${strict ? `throw new TypeError("Unknown option '-" + __ch + "'");` : ''} }
      }
      continue;
    }
    ${positionalCheck}
  }
  return { values: ${returnValues}, positionals: __positionals };
}`);
      overrides.set(call, () => `${fnName}(${argsExpr})`);
    }

    // `promisify(f)`: called at once, or bound to a const that is only called.
    function promisified(call) {
      if (call.arguments.length !== 1) fail(call, 'util.promisify takes a function');
      const target = ts.skipParentheses(call.arguments[0]);
      const kind = promisifyKind(target);
      wrapperUses(call, target, 'promisified', 'promisify', use => invocation(kind, target, use));
    }

    // The calls of the function a `promisify` or `callbackify` call makes: called at once
    // (`promisify(f)(...)`), or bound alone to a const that is only called. Each call is
    // replaced by `rewrite(use)`.
    function wrapperUses(call, target, adjective, name, rewrite) {
      const outer = call.parent;
      if (ts.isCallExpression(outer) && outer.expression === call && !outer.questionDotToken) {
        if (outer.arguments.some(ts.isSpreadElement)) fail(outer, `spread arguments to a ${adjective} function are unsupported`);
        overrides.set(outer, () => rewrite(outer));
        return;
      }
      const declaration = ts.isParenthesizedExpression(outer) ? undefined : outer;
      if (!declaration || !ts.isVariableDeclaration(declaration) || declaration.initializer !== call || !ts.isIdentifier(declaration.name)
          || !(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent)
          || declaration.parent.declarations.length !== 1
          || declaration.parent.parent.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
        fail(call, `a ${adjective} function must be called at once (${name}(f)(...)) or bound alone to a const that is only called`);
      }
      const symbol = checker.getSymbolAtLocation(declaration.name);
      const targetSymbol = ts.isIdentifier(target) ? checker.getSymbolAtLocation(target) : undefined;
      (function visit(node) {
        if (ts.isIdentifier(node) && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol) {
          const use = calledAt(node);
          if (!use) fail(node, `a ${adjective} function must only be called`);
          if (use.arguments.some(ts.isSpreadElement)) fail(use, `spread arguments to a ${adjective} function are unsupported`);
          if (targetSymbol && checker.resolveName(target.text, use, ts.SymbolFlags.Value, false) !== targetSymbol) {
            fail(use, `${target.text} names another declaration here than where it is ${adjective}`);
          }
          overrides.set(use, () => rewrite(use));
        }
        ts.forEachChild(node, visit);
      })(file);
      overrides.set(declaration.parent.parent, () => '');
    }

    // What `promisify` wraps: 'callback' (node:zlib or the program's own), 'fs', 'setTimeout' or
    // 'setImmediate'.
    function promisifyKind(target) {
      const fail_ = () => fail(target, 'util.promisify takes a node:zlib or node:fs callback function, setTimeout, setImmediate or a function the program declares, by its name');
      if (!ts.isIdentifier(target)) fail_();
      const local = checker.getSymbolAtLocation(target);
      const specifier = local?.declarations?.[0];
      if (specifier && ts.isImportSpecifier(specifier)) {
        const module = specifier.parent.parent.parent.moduleSpecifier.text;
        const imported = (specifier.propertyName ?? specifier.name).text;
        if (ZLIB_MODULES.has(module) && ZLIB_CALLBACKS.has(imported)) return { kind: 'callback', parameters: 2 };
        if (FS_MODULES.has(module) && FS_CALLBACKS.has(imported)) return { kind: 'fs', name: imported };
      }
      let symbol = local;
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declarations = symbol?.declarations ?? [];
      if ((target.text === 'setTimeout' || target.text === 'setImmediate') && declarations.length
          && declarations.every(decl => decl.getSourceFile().isDeclarationFile)) return { kind: target.text };
      const [declaration] = declarations;
      if (declarations.length !== 1 || declaration.getSourceFile().isDeclarationFile) fail_();
      const fn = ts.isVariableDeclaration(declaration) ? declaration.initializer && ts.skipParentheses(declaration.initializer) : declaration;
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) fail_();
      if (ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.Const)) fail_();
      const signatures = checker.getTypeAtLocation(target).getCallSignatures();
      if (signatures.length !== 1) fail(target, 'util.promisify takes a function with one signature');
      const parameters = signatures[0].getParameters();
      const last = parameters[parameters.length - 1];
      const callback = last && checker.getTypeOfSymbolAtLocation(last, target).getNonNullableType().getCallSignatures();
      if (!callback || callback.length !== 1 || !callback[0].getParameters().length) {
        fail(target, 'util.promisify takes a function whose last parameter is a callback (error, result)');
      }
      return { kind: 'callback', parameters: Math.min(2, callback[0].getParameters().length) };
    }

    // The promise a call of a promisified function makes.
    function invocation({ kind, name, parameters }, target, use) {
      const type = checker.getAwaitedType(checker.getTypeAtLocation(use)) ?? checker.getTypeAtLocation(use);
      const result = checker.typeToString(type, use, TYPE_FLAGS);
      if (type.flags & ts.TypeFlags.Any) fail(use, 'the result type of this promisified call is any; give the callback\'s result a type');
      const args = use.arguments.map(textOf);
      if (kind === 'fs') {
        fsImports.add(name);
        return `__tsr_promisified_${name}(${args.join(', ')})`;
      }
      if (kind === 'setTimeout' || kind === 'setImmediate') {
        const max = kind === 'setTimeout' ? 2 : 1;
        if (args.length > max) fail(use, `the promisified ${kind} takes ${kind === 'setTimeout' ? 'a delay and ' : ''}a value (options are unsupported)`);
        const [delay, value] = kind === 'setTimeout' ? args : [undefined, args[0]];
        const lines = [];
        if (delay !== undefined) lines.push(`const __tsr_delay = ${delay};`);
        if (value !== undefined) lines.push(`const __tsr_value = ${value};`);
        const resolve = `() => __tsr_resolve(${value !== undefined ? '__tsr_value' : ''})`;
        lines.push(`${kind}(${resolve}${delay !== undefined ? ', __tsr_delay' : ''});`);
        return `new Promise<${result}>((__tsr_resolve) => { ${lines.join(' ')} })`;
      }
      const callback = parameters >= 2
        ? '(__tsr_error, __tsr_value) => { if (__tsr_error) { __tsr_reject(__tsr_error); return; } __tsr_resolve(__tsr_value); }'
        : '(__tsr_error) => { if (__tsr_error) { __tsr_reject(__tsr_error); return; } __tsr_resolve(); }';
      return `new Promise<${result}>((__tsr_resolve, __tsr_reject) => { ${target.text}(${[...args, callback].join(', ')}); })`;
    }

    // `inherits(B, A)` of two classes of this file: Node.js sets the prototype of
    // `B.prototype` to `A.prototype` (and `B.super_ = A`), so B's objects get A's methods and
    // are `instanceof A`. That is `class B extends A` when nothing can see the difference: the
    // call is a statement at the top level after both classes, and no code runs between B's
    // declaration and it (so no object of B exists before); B extends nothing; A extends
    // nothing and has no constructor and no instance fields (B's `super()` then runs no code);
    // and the program does not read `super_`.
    function inherited(ref) {
      const call = calledAt(ref);
      const fail_ = why => fail(call ?? ref, `util.inherits is unsupported here: ${why}`);
      if (!call) fail_('it must be called directly');
      const statement = call.parent;
      if (!ts.isExpressionStatement(statement) || !ts.isSourceFile(statement.parent)) {
        fail_('it must be a statement at the top level of the file (Node.js rewires prototypes, which compiled classes do not have, so it becomes class B extends A)');
      }
      if (call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement)) fail_('it takes a class and its new base class');
      const [ctor, base] = call.arguments.map(arg => {
        const node = ts.skipParentheses(arg);
        const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
        const declaration = symbol?.declarations?.length === 1 ? symbol.declarations[0] : undefined;
        if (!declaration || !ts.isClassDeclaration(declaration) || declaration.parent !== file) {
          fail(arg, 'util.inherits takes classes declared at the top level of the same file (Node.js rewires prototypes, which compiled classes do not have, so it becomes class B extends A)');
        }
        return declaration;
      });
      const statements = file.statements;
      const at = statements.indexOf(statement);
      if (statements.indexOf(ctor) > at || statements.indexOf(base) > at) fail_('both classes must be declared before the call');
      if (ctor === base) fail_('a class cannot inherit from itself');
      for (const decl of [ctor, base]) {
        if (decl.heritageClauses?.some(clause => clause.token === K.ExtendsKeyword)) fail_(`${decl.name.text} already extends a class`);
        if (decl.typeParameters?.length) fail_(`${decl.name.text} is generic`);
      }
      for (const member of base.members) {
        if (ts.isConstructorDeclaration(member)) fail_(`${base.name.text} has a constructor, which Node.js does not run for objects of ${ctor.name.text}`);
        const isStatic = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
        const declared = member.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword);
        if (ts.isPropertyDeclaration(member) && !isStatic && !declared) {
          fail_(`${base.name.text} has instance fields, which Node.js does not give objects of ${ctor.name.text}`);
        }
      }
      // From B's declaration to the call, only declarations that run no code.
      const quiet = node => ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
        || ts.isImportDeclaration(node) || ts.isEmptyStatement(node)
        || ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
          && utilPath(node.expression.expression)?.join('.') === 'inherits'
        || ts.isClassDeclaration(node) && !ts.getDecorators?.(node)?.length && !node.members.some(member =>
          member.name && ts.isComputedPropertyName(member.name) || ts.isClassStaticBlockDeclaration(member)
          || ts.isPropertyDeclaration(member) && member.initializer && member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)
          || ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)
          && (node.heritageClauses ?? []).every(clause => clause.types.every(type => ts.isIdentifier(type.expression)));
      for (const between of statements.slice(statements.indexOf(ctor), at)) {
        if (!quiet(between)) fail_(`code runs between the declaration of ${ctor.name.text} and the call, which could make objects of ${ctor.name.text} before it`);
      }
      for (const other of program.getSourceFiles()) {
        if (!other.isDeclarationFile && /\bsuper_\b/u.test(other.text)) fail_('the program reads super_, which compiled classes do not have');
      }
      overrides.set(statement, () => '');
      list.push({ start: ctor.name.end, end: ctor.name.end, text: ` extends ${base.name.text}` });
      const constructor = ctor.members.find(member => ts.isConstructorDeclaration(member) && member.body);
      if (constructor) {
        const open = constructor.body.getStart(file) + 1;
        list.push({ start: open, end: open, text: ' super();' });
      }
    }

    // `callbackify(f)` of an async function the program declares: each call of the wrapper
    // becomes a call of a generated function doing what Node.js's wrapper does
    // (lib/util.js): it calls `f` with the arguments before the callback, and when the promise
    // settles calls the callback from `process.nextTick` with `(null, result)` or with the
    // rejection reason. A falsy reason, which Node.js wraps in an `ERR_FALSY_VALUE_REJECTION`
    // error compiled code does not make, panics.
    function callbackified(call) {
      if (call.arguments.length !== 1) fail(call, 'util.callbackify takes a function');
      const target = ts.skipParentheses(call.arguments[0]);
      const fail_ = () => fail(target, 'util.callbackify takes an async function the program declares, by its name');
      if (!ts.isIdentifier(target)) fail_();
      const local = checker.getSymbolAtLocation(target);
      let symbol = local;
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declarations = symbol?.declarations ?? [];
      const [declaration] = declarations;
      if (declarations.length !== 1 || declaration.getSourceFile().isDeclarationFile) fail_();
      const fn = ts.isVariableDeclaration(declaration) ? declaration.initializer && ts.skipParentheses(declaration.initializer) : declaration;
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) fail_();
      if (ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.Const)) fail_();
      if (fn.typeParameters?.length) fail(target, 'util.callbackify of a generic function is unsupported');
      // The generated functions follow the file's statements, where the name must still be `f`.
      if (checker.resolveName(target.text, file.endOfFileToken, ts.SymbolFlags.Value, false) !== local) {
        fail(target, 'util.callbackify takes a function declared at the top level of the file or imported');
      }
      const signatures = checker.getTypeAtLocation(target).getCallSignatures();
      if (signatures.length !== 1) fail(target, 'util.callbackify takes a function with one signature');
      const [signature] = signatures;
      const parameters = signature.getParameters();
      for (const parameter of fn.parameters) {
        if (parameter.dotDotDotToken) fail(parameter, 'util.callbackify of a function with a rest parameter is unsupported');
        if (ts.isIdentifier(parameter.name) && parameter.name.text === 'this') fail(parameter, 'util.callbackify of a function with a this parameter is unsupported');
      }
      const returned = signature.getReturnType();
      const result = checker.getAwaitedType(returned);
      if (!result || result === returned) fail(target, 'util.callbackify takes a function that returns a promise');
      wrapperUses(call, target, 'callbackified', 'callbackify', use => callbackifiedCall(target, parameters, result, use));
    }

    function callbackifiedCall(target, parameters, result, use) {
      const library = type => (type.symbol?.declarations ?? []).length > 0
        && type.symbol.declarations.every(decl => decl.getSourceFile().isDeclarationFile);
      const typeText = type => moduleTypeText(checker, type, use) ?? fail(use, 'a callbackified function of a type declared in the function is unsupported (generated code cannot name it)');
      if (use.arguments.length !== parameters.length + 1) {
        fail(use, `a callbackified function takes the function's ${parameters.length} argument(s), then the callback`);
      }
      const callbackNode = use.arguments[parameters.length];
      const callbackType = checker.getTypeAtLocation(callbackNode);
      const callbackSignatures = callbackType.getNonNullableType().getCallSignatures();
      if (callbackType !== callbackType.getNonNullableType() || callbackSignatures.length !== 1) {
        fail(callbackNode, 'the callback of a callbackified function must be a function with one signature');
      }
      const callbackParameters = callbackSignatures[0].getParameters();
      const declared = callbackParameters.map(parameter => parameter.valueDeclaration);
      if (callbackParameters.length > 2 || declared.some(decl => !decl || !ts.isParameter(decl) || decl.dotDotDotToken)) {
        fail(callbackNode, 'the callback of a callbackified function takes an error and a result (Node.js passes no more)');
      }
      const typeOf = parameter => checker.getTypeOfSymbolAtLocation(parameter, callbackNode);
      const admits = (type, flag) => Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | flag)
        || type.isUnion() && type.types.some(part => part.flags & flag));
      const [errorParameter, resultParameter] = callbackParameters;
      if (errorParameter && !admits(typeOf(errorParameter), ts.TypeFlags.Null)) {
        fail(callbackNode, 'the error parameter of a callbackified function\'s callback must accept null (Node.js passes null on success)');
      }
      if (resultParameter && !admits(typeOf(resultParameter), ts.TypeFlags.Undefined)) {
        fail(callbackNode, 'the result parameter of a callbackified function\'s callback must accept undefined (Node.js passes none when the promise rejects)');
      }
      const voidResult = Boolean(result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined));
      const name = `__tsr_callbackify_${callbackifies++}`;
      const params = parameters.map((parameter, index) => `__tsr_arg${index}: ${typeText(checker.getTypeOfSymbolAtLocation(parameter, target))}`);
      params.push(`__tsr_callback: ${typeText(callbackType)}`);
      const args = parameters.map((_, index) => `__tsr_arg${index}`);
      const success = ['null', voidResult ? 'undefined' : '__tsr_value'].slice(0, callbackParameters.length);
      const lines = [`function ${name}(${params.join(', ')}): void {`,
        `  ${target.text}(${args.join(', ')}).then((${voidResult ? '' : '__tsr_value'}) => { process.nextTick(() => { __tsr_callback(${success.join(', ')}); }); }, (__tsr_reason: unknown) => {`];
      if (errorParameter) {
        ambient.add('callbackifyReason');
        const errorType = checker.getNonNullableType(typeOf(errorParameter));
        const errorName = errorType.symbol?.name;
        if (!(errorName === 'Error' && library(errorType) || errorName === 'ErrnoException' && errorType.symbol.parent?.name === 'NodeJS')) {
          fail(callbackNode, 'the error parameter of a callbackified function\'s callback must be an Error or NodeJS.ErrnoException (or null)');
        }
        lines.push('    const __tsr_error = __tsrCallbackifyReason(__tsr_reason);',
          `    process.nextTick(() => { __tsr_callback(__tsr_error${resultParameter ? ', undefined' : ''}); });`);
      } else {
        lines.push('    process.nextTick(() => { __tsr_callback(); });');
      }
      lines.push('  });', '}');
      helpers.push(lines.join('\n'));
      return `${name}(${use.arguments.map(textOf).join(', ')})`;
    }

    // `deprecate(f, message, code?)`: a wrapper that warns, then calls `f` with its arguments.
    function deprecated(call) {
      const [target, message, code, options] = call.arguments.map(arg => arg && ts.skipParentheses(arg));
      if (!target || !message || options) fail(call, 'util.deprecate takes a function, a message and an optional code');
      const literal = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
      if (!literal(message)) fail(message, 'the message of util.deprecate must be a string literal');
      const hasCode = Boolean(code) && !(ts.isIdentifier(code) && code.text === 'undefined');
      if (hasCode && !literal(code)) fail(code, 'the code of util.deprecate must be a string literal');
      if (!hasCode) {
        // Each wrapper warns once: it must be made once, by a top-level const.
        const declaration = call.parent;
        if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== call
            || !(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent)
            || !ts.isSourceFile(declaration.parent.parent.parent)) {
          fail(call, 'util.deprecate without a code must initialize a top-level const (each wrapper Node.js makes warns once)');
        }
      }
      const fail_ = () => fail(target, 'util.deprecate takes a function the program declares, by its name');
      if (!ts.isIdentifier(target)) fail_();
      let symbol = checker.getSymbolAtLocation(target);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declarations = symbol?.declarations ?? [];
      const [declaration] = declarations;
      if (declarations.length !== 1 || declaration.getSourceFile().isDeclarationFile) fail_();
      const fn = ts.isVariableDeclaration(declaration) ? declaration.initializer && ts.skipParentheses(declaration.initializer) : declaration;
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) fail_();
      if (ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.Const)) fail_();
      if (fn.typeParameters?.length) fail(target, 'util.deprecate of a generic function is unsupported');
      const signatures = checker.getTypeAtLocation(target).getCallSignatures();
      if (signatures.length !== 1) fail(target, 'util.deprecate takes a function with one signature');
      const typeText = type => moduleTypeText(checker, type, call) ?? fail(call, 'util.deprecate of a function of a type declared in the function is unsupported (generated code cannot name it)');
      const params = [];
      const args = [];
      for (const [index, parameter] of fn.parameters.entries()) {
        if (!ts.isIdentifier(parameter.name)) fail(parameter, 'util.deprecate takes a function whose parameters are plain names');
        if (parameter.name.text === 'this') fail(parameter, 'util.deprecate of a function with a this parameter is unsupported');
        const name = `__tsr_arg${index}`;
        const type = typeText(checker.getTypeAtLocation(parameter.name));
        if (parameter.dotDotDotToken) {
          params.push(`...${name}: ${type}`);
          args.push(`...${name}`);
        } else {
          params.push(`${name}${parameter.questionToken || parameter.initializer ? '?' : ''}: ${type}`);
          args.push(name);
        }
      }
      const result = typeText(signatures[0].getReturnType());
      const id = deprecations++;
      ambient.add('deprecate');
      const warn = `__tsrDeprecationWarning(${id}, ${hasCode}, ${message.getText(file)}, ${hasCode ? code.getText(file) : "''"})`;
      const wrapper = `(${params.join(', ')}): ${result} => { ${warn}; return ${target.text}(${args.join(', ')}); }`;
      const bare = ts.isVariableDeclaration(call.parent) && call.parent.initializer === call;
      overrides.set(call, () => bare ? wrapper : `(${wrapper})`);
    }

    // `isDeepStrictEqual(a, b)`: a comparison of the two values the arguments' types decide,
    // written as generated functions that follow Node.js's `isDeepStrictEqual`
    // (lib/internal/util/comparisons.js): primitives by `Object.is`, arrays by length and
    // elements, records by their own keys and values, class instances by their class and own
    // fields, maps by their keys and values, sets by their members, dates by their time and
    // typed arrays by their elements.
    function deepEqual(call) {
      if (call.arguments.length !== 2) fail(call, 'util.isDeepStrictEqual takes two values');
      const [a, b] = call.arguments;
      const { unsupported, text, library, nameOf, typeArguments, kindOf, ownFields, subclasses, access, derives, primitiveMembers } = deepTools(call);
      if (deepCycles()) return memoDeepEqual(call);
      const inProgress = new Set();
      const helper = (tx, ty, kind, body) => {
        const key = `${tx.id}|${ty.id}`;
        if (generated.has(key)) return generated.get(key);
        const name = `__tsr_deep_equal_${helperCount++}`;
        generated.set(key, name);
        const lines = body(name);
        helpers.push(`function ${name}(a: ${text(tx)}, b: ${text(ty)}): boolean {\n${lines.map(line => '  ' + line).join('\n')}\n}`);
        return name;
      };
      const compare = (tx, ty, x, y) => {
        const kind = [kindOf(tx), kindOf(ty)].includes('nullable') ? 'nullable' : kindOf(tx);
        if (!kind || kind !== 'nullable' && kind !== kindOf(ty)) unsupported();
        // Instances of a class and of one of its subclasses: compared as the base class's.
        if (kind === 'class' && (tx.target ?? tx).symbol !== (ty.target ?? ty).symbol) {
          if (derives(ty, tx)) ty = tx;
          else if (derives(tx, ty)) tx = ty;
          else unsupported('they are instances of different classes');
        }
        if (kind === 'class' && inProgress.has((tx.target ?? tx).symbol)) {
          unsupported(`objects of the class ${(tx.target ?? tx).symbol.name} can refer to objects of their own class, and Node.js compares such cycles in a way compiled code does not reproduce`);
        }
        if (['number', 'string', 'boolean', 'bigint', 'symbol'].includes(kind)) return `Object.is(${x}, ${y})`;
        const name = helper(tx, ty, kind, self => {
          switch (kind) {
            case 'nullable': {
              const nonNull = type => checker.getNonNullableType(type);
              const parts = type => type.isUnion() ? type.types : [type];
              const has = (type, flag) => parts(type).some(part => part.flags & flag);
              const lines = [];
              if (has(tx, ts.TypeFlags.Undefined | ts.TypeFlags.Void) || has(ty, ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
                lines.push('if (a === undefined || b === undefined) return a === undefined && b === undefined;');
              }
              if (has(tx, ts.TypeFlags.Null) || has(ty, ts.TypeFlags.Null)) {
                lines.push('if (a === null || b === null) return a === null && b === null;');
              }
              lines.push(`return ${compare(nonNull(tx), nonNull(ty), 'a', 'b')};`);
              return lines;
            }
            case 'array': {
              const element = type => checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? unsupported();
              return ['if (a.length !== b.length) return false;', 'for (let i = 0; i < a.length; i++) {',
                `  const x = a[i] as ${text(element(tx))};`, `  const y = b[i] as ${text(element(ty))};`,
                `  if (!(${compare(element(tx), element(ty), 'x', 'y')})) return false;`, '}', 'return true;'];
            }
            // The same Date is equal to itself even when invalid (Node.js checks identity first).
            case 'date':
              return ['return a === b || a.getTime() === b.getTime();'];
            case 'typed': {
              if (nameOf(tx) !== nameOf(ty)) unsupported('they are typed arrays of different types');
              // Node.js compares the bytes: like Object.is for floats, but for the bits of a NaN.
              const element = /^Big/u.test(nameOf(tx)) ? 'bigint' : 'number';
              const test = /^Float/u.test(nameOf(tx)) ? 'Object.is(x, y)' : 'x === y';
              return ['if (a.length !== b.length) return false;', 'for (let i = 0; i < a.length; i++) {',
                `  const x = a[i] as ${element};`, `  const y = b[i] as ${element};`,
                `  if (!(${test})) return false;`, '}', 'return true;'];
            }
            case 'set':
              if (!primitiveMembers(typeArguments(tx)[0]) || !primitiveMembers(typeArguments(ty)[0])) unsupported(OBJECT_MEMBERS);
              return ['if (a.size !== b.size) return false;', 'for (const value of b) {', '  if (!a.has(value)) return false;', '}', 'return true;'];
            case 'map': {
              const [kx, vx] = typeArguments(tx);
              const [ky, vy] = typeArguments(ty);
              if (!vx || !vy) unsupported();
              if (!primitiveMembers(kx) || !primitiveMembers(ky)) unsupported(OBJECT_MEMBERS);
              return ['if (a.size !== b.size) return false;', 'for (const [key, value] of b) {', '  if (!a.has(key)) return false;',
                `  const item = a.get(key) as ${text(vx)};`, `  if (!(${compare(vx, vy, 'item', 'value')})) return false;`, '}', 'return true;'];
            }
            case 'dict': {
              const vx = checker.getIndexTypeOfType(tx, ts.IndexKind.String);
              const vy = checker.getIndexTypeOfType(ty, ts.IndexKind.String);
              return ['const keys = Object.keys(b);', 'if (Object.keys(a).length !== keys.length) return false;',
                'for (const key of keys) {', '  if (!(key in a)) return false;', `  const x = a[key] as ${text(vx)};`,
                `  const y = b[key] as ${text(vy)};`, `  if (!(${compare(vx, vy, 'x', 'y')})) return false;`, '}', 'return true;'];
            }
            case 'record': {
              const px = tx.getProperties();
              const py = ty.getProperties();
              if (px.length !== py.length || px.some(property => !py.some(other => other.name === property.name))) {
                unsupported('they are objects of different types');
              }
              const lines = [];
              for (const property of px) {
                if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) unsupported(`the member ${property.name} is not a field`);
                const other = py.find(entry => entry.name === property.name);
                const fx = checker.getTypeOfSymbolAtLocation(property, call);
                const fy = checker.getTypeOfSymbolAtLocation(other, call);
                const key = JSON.stringify(property.name);
                if ((property.flags | other.flags) & ts.SymbolFlags.Optional) {
                  lines.push(`if ((${key} in a) !== (${key} in b)) return false;`);
                  lines.push(`if (${key} in a && !(${compare(fx, fy, access('a', property), access('b', other))})) return false;`);
                } else {
                  lines.push(`if (!(${compare(fx, fy, access('a', property), access('b', other))})) return false;`);
                }
              }
              lines.push('return true;');
              return lines;
            }
            case 'class': {
              const symbol = (tx.target ?? tx).symbol;
              if ((ty.target ?? ty).symbol !== symbol) unsupported('they are instances of different classes');
              inProgress.add(symbol);
              for (let base = checker.getDeclaredTypeOfSymbol(symbol); base;) {
                if (library(base)) unsupported(`the class ${symbol.name} extends a built-in class`);
                const [next] = checker.getBaseTypes(base);
                base = next && (next.objectFlags & ts.ObjectFlags.Reference ? next.target : next);
              }
              const lines = ['if (a === b) return true;'];
              const fieldsOf = (type, cast) => {
                const tests = ownFields(type).map(property => {
                  const field = checker.getTypeOfSymbolAtLocation(property, call);
                  return `if (!(${compare(field, field, access(cast('a'), property), access(cast('b'), property))})) return false;`;
                });
                return tests;
              };
              for (const sub of subclasses(symbol)) {
                if (tx !== ty || typeArguments(tx).length) unsupported('a generic class with subclasses');
                const subType = checker.getDeclaredTypeOfSymbol(sub);
                const name = sub.name;
                const declaration = sub.valueDeclaration;
                if (!declaration || !ts.isClassDeclaration(declaration) || !declaration.name
                    || declaration.parent !== call.getSourceFile() || subType.typeParameters?.length) {
                  unsupported(`the class ${symbol.name} has a subclass that is not a top-level class declaration of this file`);
                }
                lines.push(`if ((a instanceof ${name}) !== (b instanceof ${name})) return false;`);
                lines.push(`if (a instanceof ${name} && b instanceof ${name}) {`);
                lines.push(...fieldsOf(subType, side => side).map(line => '  ' + line), '  return true;', '}');
              }
              lines.push(...fieldsOf(tx, side => side), 'return true;');
              inProgress.delete(symbol);
              return lines;
            }
            default:
              return unsupported();
          }
        });
        return `${name}(${x}, ${y})`;
      };
      const ta = checker.getTypeAtLocation(a);
      const tb = checker.getTypeAtLocation(b);
      // The helpers depend on the types only; the arguments go in where the text is made.
      const [before, middle, after] = compare(ta, tb, '\u0000', '\u0000').split('\u0000');
      overrides.set(call, () => `${before}(${textOf(a)})${middle}(${textOf(b)})${after}`);
    }

    // `isDeepStrictEqual(a, b)` in a program that compares objects that can refer to themselves
    // (see `deepCycles`): Node.js's comparison with cycle detection
    // (lib/internal/util/comparisons.js). While the process has met no cycle, a comparison runs
    // without memos (`memos === null`), and one that recurs into a pair of objects it is
    // already comparing overflows the stack in Node.js: compiled code finds that pair on its
    // stack instead, switches the process to memo comparisons (`__tsrDeepCycles`) and compares
    // again with memos. With memos, `handleCycles` keeps the first pair (a, b), the next pair
    // (c, d), and then a set of the objects being compared (and of some it never removes), and
    // answers from them when an object recurs. Each object comparison helper does what
    // `objectComparisonStart` and `keyCheck` do before `handleCycles` (classes, lengths, sizes,
    // key counts), then `handleCycles`, then `objEquiv` in Node.js's key order.
    function memoDeepEqual(call) {
      const { unsupported, text, typeArguments, kindOf, subclasses, access, library, primitiveMembers, resolvePair,
        classFields } = deepTools(call);
      if (memo.suffix === undefined) {
        memo.suffix = memoFiles++;
        ambient.add('deepCycles');
      }
      const options = program.getCompilerOptions();
      if (!(options.useDefineForClassFields ?? (options.target ?? ts.ScriptTarget.ES5) >= ts.ScriptTarget.ES2022)) {
        unsupported('the program compares objects that can refer to themselves, and its class fields are not defined in declaration order (useDefineForClassFields)');
      }
      const suffix = memo.suffix;
      const PRIMITIVES = ['number', 'string', 'boolean', 'bigint', 'symbol'];
      // The memo's index of the kind of object a value of `type` is (a class hierarchy, or a type).
      const identity = (kind, type) => {
        let key;
        let typeText;
        if (kind === 'class') {
          let root = checker.getDeclaredTypeOfSymbol((type.target ?? type).symbol);
          for (let [next] = checker.getBaseTypes(root); next; [next] = checker.getBaseTypes(root)) {
            root = next.objectFlags & ts.ObjectFlags.Reference ? next.target : next;
          }
          if (root.typeParameters?.length) unsupported(`the class ${root.symbol.name} is generic`);
          key = `class ${root.id}`;
          typeText = text(root);
        } else {
          typeText = text(type);
          key = typeText;
        }
        if (!memo.kinds.has(key)) memo.kinds.set(key, { index: memo.kinds.size, typeText });
        return memo.kinds.get(key).index;
      };
      const compare = (tx, ty, x, y) => {
        const pair = resolvePair(tx, ty);
        if (PRIMITIVES.includes(pair.kind)) return `Object.is(${x}, ${y})`;
        return `${helper(pair)}(${x}, ${y}, m)`;
      };
      const helper = pair => {
        const { kind, tx, ty } = pair;
        const key = `${tx.id}|${ty.id}`;
        if (memo.generated.has(key)) return memo.generated.get(key);
        const name = `__tsr_deep_memo_equal_${suffix}_${memo.generated.size}`;
        memo.generated.set(key, name);
        const signature = `(a: ${text(tx)}, b: ${text(ty)}, m: __TsrDeepMemo${suffix}): boolean`;
        const emit = (fn, lines) => helpers.push(`function ${fn}${signature} {\n${lines.map(line => '  ' + line).join('\n')}\n}`);
        if (kind === 'nullable') {
          const nonNull = type => checker.getNonNullableType(type);
          const parts = type => type.isUnion() ? type.types : [type];
          const has = (type, flag) => parts(type).some(part => part.flags & flag);
          const lines = [];
          if (has(tx, ts.TypeFlags.Undefined | ts.TypeFlags.Void) || has(ty, ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
            lines.push('if (a === undefined || b === undefined) return a === undefined && b === undefined;');
          }
          if (has(tx, ts.TypeFlags.Null) || has(ty, ts.TypeFlags.Null)) lines.push('if (a === null || b === null) return a === null && b === null;');
          lines.push(`return ${compare(nonNull(tx), nonNull(ty), 'a', 'b')};`);
          emit(name, lines);
          return name;
        }
        if (kind === 'date') {
          emit(name, ['return a === b || a.getTime() === b.getTime();']);
          return name;
        }
        if (kind === 'typed') {
          const typeName = (tx.symbol ?? tx.aliasSymbol)?.name;
          if (typeName !== (ty.symbol ?? ty.aliasSymbol)?.name) unsupported('they are typed arrays of different types');
          const element = /^Big/u.test(typeName) ? 'bigint' : 'number';
          const test = /^Float/u.test(typeName) ? 'Object.is(x, y)' : 'x === y';
          emit(name, ['if (a.length !== b.length) return false;', 'for (let i = 0; i < a.length; i++) {',
            `  const x = a[i] as ${element};`, `  const y = b[i] as ${element};`, `  if (!(${test})) return false;`, '}', 'return true;']);
          return name;
        }
        // Objects the memo tracks: the checks before `handleCycles`, and `objEquiv` (the body).
        const before = [];
        const body = [];
        switch (kind) {
          case 'array': {
            const element = type => checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? unsupported();
            before.push('if (a.length !== b.length) return false;', 'if (a.length === 0) return true;');
            body.push('for (let i = 0; i < a.length; i++) {', `  const x = a[i] as ${text(element(tx))};`,
              `  const y = b[i] as ${text(element(ty))};`, `  if (!(${compare(element(tx), element(ty), 'x', 'y')})) return false;`, '}');
            break;
          }
          case 'set':
            if (!primitiveMembers(typeArguments(tx)[0]) || !primitiveMembers(typeArguments(ty)[0])) unsupported(OBJECT_MEMBERS);
            before.push('if (a.size !== b.size) return false;', 'if (b.size === 0) return true;');
            body.push('for (const value of b) {', '  if (!a.has(value)) return false;', '}');
            break;
          case 'map': {
            const [kx, vx] = typeArguments(tx);
            const [ky, vy] = typeArguments(ty);
            if (!vx || !vy) unsupported();
            if (!primitiveMembers(kx) || !primitiveMembers(ky)) unsupported(OBJECT_MEMBERS);
            before.push('if (a.size !== b.size) return false;', 'if (b.size === 0) return true;');
            body.push('for (const [key, value] of b) {', '  if (!a.has(key)) return false;', `  const item = a.get(key) as ${text(vx)};`,
              `  if (!(${compare(vx, vy, 'item', 'value')})) return false;`, '}');
            break;
          }
          case 'dict': {
            const vx = checker.getIndexTypeOfType(tx, ts.IndexKind.String);
            const vy = checker.getIndexTypeOfType(ty, ts.IndexKind.String);
            before.push('const keys = Object.keys(b);', 'if (Object.keys(a).length !== keys.length) return false;', 'if (keys.length === 0) return true;');
            body.push('for (const key of Object.keys(b)) {', '  if (!(key in a)) return false;', `  const x = a[key] as ${text(vx)};`,
              `  const y = b[key] as ${text(vy)};`, `  if (!(${compare(vx, vy, 'x', 'y')})) return false;`, '}');
            break;
          }
          case 'record': {
            const px = tx.getProperties();
            const py = ty.getProperties();
            if (px.length !== py.length || px.some(property => !py.some(other => other.name === property.name))) {
              unsupported('they are objects of different types');
            }
            before.push('const keys = Object.keys(b);', 'if (Object.keys(a).length !== keys.length) return false;', 'if (keys.length === 0) return true;');
            body.push('for (const key of Object.keys(b)) {', '  switch (key) {');
            for (const property of px) {
              if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) unsupported(`the member ${property.name} is not a field`);
              const other = py.find(entry => entry.name === property.name);
              const fx = checker.getTypeOfSymbolAtLocation(property, call);
              const fy = checker.getTypeOfSymbolAtLocation(other, call);
              const name = JSON.stringify(property.name);
              body.push(`    case ${name}: {`);
              if ((property.flags | other.flags) & ts.SymbolFlags.Optional) {
                // A key of b that a lacks; then the values, which may be undefined.
                body.push(`      if (!(${name} in a)) return false;`, `      const x = ${access('a', property)};`, `      const y = ${access('b', other)};`,
                  '      if (x === undefined || y === undefined) {', '        if (x !== y) return false;',
                  `      } else if (!(${compare(fx, fy, 'x', 'y')})) return false;`);
              } else {
                body.push(`      if (!(${compare(fx, fy, access('a', property), access('b', other))})) return false;`);
              }
              body.push('      break;', '    }');
            }
            body.push('    default:', '      return false;', '  }', '}');
            break;
          }
          case 'class': {
            const symbol = (tx.target ?? tx).symbol;
            if ((ty.target ?? ty).symbol !== symbol) unsupported('they are instances of different classes');
            for (let base = checker.getDeclaredTypeOfSymbol(symbol); base;) {
              if (library(base)) unsupported(`the class ${symbol.name} extends a built-in class`);
              const [next] = checker.getBaseTypes(base);
              base = next && (next.objectFlags & ts.ObjectFlags.Reference ? next.target : next);
            }
            const fieldTests = (type, indent) => classFields(type).map(property => {
              const field = checker.getTypeOfSymbolAtLocation(property, call);
              return `${indent}if (!(${compare(field, field, access('a', property), access('b', property))})) return false;`;
            });
            const branches = [];
            for (const sub of subclasses(symbol)) {
              if (tx !== ty || typeArguments(tx).length) unsupported('a generic class with subclasses');
              const declaration = sub.valueDeclaration;
              if (!declaration || !ts.isClassDeclaration(declaration) || !declaration.name
                  || declaration.parent !== call.getSourceFile() || checker.getDeclaredTypeOfSymbol(sub).typeParameters?.length) {
                unsupported(`the class ${symbol.name} has a subclass that is not a top-level class declaration of this file`);
              }
              before.push(`if ((a instanceof ${sub.name}) !== (b instanceof ${sub.name})) return false;`);
              branches.push({ test: `a instanceof ${sub.name} && b instanceof ${sub.name}`, type: checker.getDeclaredTypeOfSymbol(sub) });
            }
            branches.push({ type: tx });
            // A class without fields has no keys: equal before `handleCycles`.
            if (branches.length === 1 && !classFields(tx).length) {
              emit(name, ['return true;']);
              return name;
            }
            if (branches.some(branch => !classFields(branch.type).length)) {
              branches.forEach((branch, index) => {
                const head = branch.test ? `${index ? '} else ' : ''}if (${branch.test}) {` : '} else {';
                before.push(head);
                if (!classFields(branch.type).length) before.push('  return true;');
              });
              before.push('}');
            }
            for (const branch of branches) {
              if (branch.test) body.push(`if (${branch.test}) {`, ...fieldTests(branch.type, '  '), '  return true;', '}');
              else body.push(...fieldTests(branch.type, ''));
            }
            break;
          }
          default:
            unsupported();
        }
        body.push('return true;');
        const inner = `${name}_body`;
        emit(inner, body);
        // Every object here has identity: class instances, and records and collections of a kind
        // the program shares (`__tsrSameObject` makes it share them).
        const kx = identity(kind, tx);
        const ky = identity(kind, ty);
        const stack = memo.stacks.length;
        memo.stacks.push({ tx: text(tx), ty: text(ty) });
        emit(name, ['if (__tsrSameObject(a, b)) return true;', ...before,
          'if (m.mode === 0) {',
          '  if (m.cycle) return false;',
          `  for (let i = 0; i < m.pn${stack}; i++) {`,
          `    const x = m.px${stack}.get(i);`,
          `    const y = m.py${stack}.get(i);`,
          '    if (x !== undefined && y !== undefined && __tsrSameObject(x, a) && __tsrSameObject(y, b)) {',
          '      m.cycle = true;',
          '      return false;',
          '    }',
          '  }',
          `  m.px${stack}.set(m.pn${stack}, a);`,
          `  m.py${stack}.set(m.pn${stack}, b);`,
          `  m.pn${stack}++;`,
          `  const result = ${inner}(a, b, m);`,
          `  m.pn${stack}--;`,
          `  m.px${stack}.delete(m.pn${stack});`,
          `  m.py${stack}.delete(m.pn${stack});`,
          '  return result;',
          '}',
          'if (!m.started) {',
          '  m.started = true;',
          `  m.aKind = ${kx};`, `  m.a${kx} = a;`, `  m.bKind = ${ky};`, `  m.b${ky} = b;`,
          `  return ${inner}(a, b, m);`,
          '}',
          'if (!m.inSet) {',
          '  if (!m.deep) {',
          `    const slotA = m.a${kx};`,
          `    const slotB = m.b${ky};`,
          `    const sameB = m.bKind === ${ky} && slotB !== undefined && __tsrSameObject(slotB, b);`,
          `    if (m.aKind === ${kx} && slotA !== undefined && __tsrSameObject(slotA, a)) return sameB;`,
          '    if (sameB) return false;',
          `    m.cKind = ${kx};`, `    m.c${kx} = a;`, `    m.dKind = ${ky};`, `    m.d${ky} = b;`,
          '    m.deep = true;',
          `    const result = ${inner}(a, b, m);`,
          '    m.deep = false;',
          '    return result;',
          '  }',
          '  m.inSet = true;',
          `  __tsr_deep_seed${suffix}(m);`,
          '}',
          `const hasA = __tsr_deep_has${suffix}_${kx}(m, a);`,
          `const hasB = __tsr_deep_has${suffix}_${ky}(m, b);`,
          `if (!hasA) __tsr_deep_add${suffix}_${kx}(m, a);`,
          `if (!hasB) __tsr_deep_add${suffix}_${ky}(m, b);`,
          'if (hasA || hasB) return hasA && hasB;',
          `const result = ${inner}(a, b, m);`,
          `__tsr_deep_drop${suffix}_${kx}(m, a);`,
          `__tsr_deep_drop${suffix}_${ky}(m, b);`,
          'return result;']);
        return name;
      };
      if (call.arguments.length !== 2) fail(call, 'util.isDeepStrictEqual takes two values');
      const [a, b] = call.arguments;
      const ta = checker.getTypeAtLocation(a);
      const tb = checker.getTypeAtLocation(b);
      const root = resolvePair(ta, tb);
      if (PRIMITIVES.includes(root.kind)) {
        overrides.set(call, () => `Object.is(${textOf(a)}, ${textOf(b)})`);
        return;
      }
      const top = `__tsr_deep_memo_top_${suffix}_${memo.tops++}`;
      const inner = helper(root);
      helpers.push([`function ${top}(a: ${text(ta)}, b: ${text(tb)}): boolean {`,
        '  if (!__tsrDeepCycles(false)) {',
        `    const m = __tsr_deep_memo${suffix}(0);`,
        `    const result = ${inner}(a, b, m);`,
        '    if (!m.cycle) return result;',
        '    __tsrDeepCycles(true);',
        '  }',
        `  const m = __tsr_deep_memo${suffix}(1);`,
        `  return ${inner}(a, b, m);`,
        '}'].join('\n'));
      overrides.set(call, () => `${top}(${textOf(a)}, ${textOf(b)})`);
    }

    // The memo type of this file's memo comparisons, and its functions.
    function finishMemo() {
      const suffix = memo.suffix;
      const kinds = [...memo.kinds.values()];
      const fields = ['mode: number;', 'cycle: boolean;', 'started: boolean;', 'inSet: boolean;', 'deep: boolean;',
        'aKind: number;', 'bKind: number;', 'cKind: number;', 'dKind: number;'];
      const values = ['mode: mode,', 'cycle: false,', 'started: false,', 'inSet: false,', 'deep: false,',
        'aKind: -1,', 'bKind: -1,', 'cKind: -1,', 'dKind: -1,'];
      for (const { index, typeText } of kinds) {
        for (const slot of ['a', 'b', 'c', 'd']) {
          fields.push(`${slot}${index}: ${typeText} | undefined;`);
          values.push(`${slot}${index}: undefined,`);
        }
        fields.push(`s${index}: Map<number, ${typeText}>;`, `n${index}: number;`);
        values.push(`s${index}: new Map<number, ${typeText}>(),`, `n${index}: 0,`);
      }
      memo.stacks.forEach(({ tx, ty }, index) => {
        fields.push(`px${index}: Map<number, ${tx}>;`, `py${index}: Map<number, ${ty}>;`, `pn${index}: number;`);
        values.push(`px${index}: new Map<number, ${tx}>(),`, `py${index}: new Map<number, ${ty}>(),`, `pn${index}: 0,`);
      });
      const out = [`type __TsrDeepMemo${suffix} = {`, ...fields.map(line => '  ' + line), '};',
        `function __tsr_deep_memo${suffix}(mode: number): __TsrDeepMemo${suffix} {`, '  return {', ...values.map(line => '    ' + line), '  };', '}'];
      for (const { index, typeText } of kinds) {
        out.push(`function __tsr_deep_has${suffix}_${index}(m: __TsrDeepMemo${suffix}, value: ${typeText}): boolean {`,
          `  for (const item of m.s${index}.values()) {`, '    if (__tsrSameObject(item, value)) return true;', '  }', '  return false;', '}',
          `function __tsr_deep_add${suffix}_${index}(m: __TsrDeepMemo${suffix}, value: ${typeText}): void {`,
          `  m.s${index}.set(m.n${index}, value);`, `  m.n${index}++;`, '}',
          `function __tsr_deep_drop${suffix}_${index}(m: __TsrDeepMemo${suffix}, value: ${typeText}): void {`,
          `  for (const [key, item] of m.s${index}) {`, '    if (__tsrSameObject(item, value)) {', `      m.s${index}.delete(key);`,
          '      return;', '    }', '  }', '}');
      }
      // `handleCycles` starts its set with a, b, c and d.
      out.push(`function __tsr_deep_seed${suffix}(m: __TsrDeepMemo${suffix}): void {`);
      for (const slot of ['a', 'b', 'c', 'd']) {
        for (const { index } of kinds) {
          out.push(`  if (m.${slot}Kind === ${index}) {`, `    const value = m.${slot}${index};`,
            `    if (value !== undefined && !__tsr_deep_has${suffix}_${index}(m, value)) __tsr_deep_add${suffix}_${index}(m, value);`, '  }');
        }
      }
      out.push('}');
      helpers.push(out.join('\n'));
    }

    // `types.isDate(value)` and the other checks.
    function typeCheck(call, check) {
      if (call.arguments.length !== 1) fail(call, `util.types.${check} takes one value`);
      const [arg] = call.arguments;
      const value = ts.skipParentheses(arg);
      let answer;
      if (FUNCTION_CHECKS.has(check)) {
        const type = checker.getTypeAtLocation(value);
        const parts = type.isUnion() ? type.types : [type];
        if (parts.every(part => !part.getCallSignatures().length && !(part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
            && !(part.flags & ts.TypeFlags.Object && !part.getProperties().length && !part.getCallSignatures().length))) {
          answer = false;
        } else {
          let fn = value;
          if (ts.isIdentifier(value)) {
            let symbol = checker.getSymbolAtLocation(value);
            if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
            const [declaration] = symbol?.declarations ?? [];
            fn = declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const
              ? declaration.initializer && ts.skipParentheses(declaration.initializer) : declaration;
          }
          if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) || ts.isMethodDeclaration(fn))) {
            fail(arg, `util.types.${check} takes a function the program declares (by its name) or writes in the call`);
          }
          answer = check === 'isAsyncFunction'
            ? Boolean(fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword))
            : Boolean(fn.asteriskToken);
        }
      } else {
        const [names, constructor] = TYPE_CHECKS[check];
        const answers = constituents(checker.getTypeAtLocation(value)).map(part => classify(part, names));
        if (answers.every(item => item === true)) answer = true;
        else if (answers.every(item => item === false)) answer = false;
        else if (constructor) {
          overrides.set(call, () => `(${textOf(arg)} instanceof ${constructor})`);
          return;
        } else {
          fail(arg, `util.types.${check} needs an argument whose type decides the answer`);
        }
      }
      // The answer the types fix; the argument still runs.
      if (ts.isIdentifier(value) || value.kind === K.ThisKeyword || ts.isLiteralExpression(value)
          || value.kind === K.NullKeyword || value.kind === K.TrueKeyword || value.kind === K.FalseKeyword) {
        overrides.set(call, () => String(answer));
        return;
      }
      const helper = `__tsr_util_answer_${helperCount++}`;
      helpers.push(`function ${helper}(_value: ${checker.typeToString(checker.getTypeAtLocation(value), call, TYPE_FLAGS)}): boolean {
  return ${answer};
}`);
      overrides.set(call, () => `${helper}(${textOf(arg)})`);
    }

    function constituents(type) {
      return type.isUnion() ? type.types : [type];
    }

    // Whether a value of `type` is one of `names` (true), never is (false), or may be (undefined).
    function classify(type, names) {
      const primitive = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never
        | ts.TypeFlags.EnumLike;
      if (type.flags & primitive) return false;
      if (!(type.flags & ts.TypeFlags.Object)) return undefined;
      if (checker.isArrayType(type) || checker.isTupleType(type)) return false;
      const seen = new Set();
      const walk = current => {
        const symbol = current.symbol ?? current.aliasSymbol;
        if (!symbol || seen.has(symbol)) return undefined;
        seen.add(symbol);
        const declarations = symbol.declarations ?? [];
        const library = declarations.length && declarations.every(decl => decl.getSourceFile().isDeclarationFile);
        if (library) {
          if (names.includes(symbol.name)) return true;
          return CONCRETE.has(symbol.name) ? false : undefined;
        }
        if (!(symbol.flags & ts.SymbolFlags.Class)) return current.getCallSignatures().length && !current.getProperties().length ? false : undefined;
        // A class of the program: what it extends decides.
        const target = current.objectFlags & ts.ObjectFlags.Reference ? current.target : current;
        const bases = target.objectFlags & (ts.ObjectFlags.Class | ts.ObjectFlags.Interface) ? checker.getBaseTypes(target) : [];
        if (!bases.length) return false;
        return walk(bases[0]);
      };
      return walk(type);
    }
  }
}
