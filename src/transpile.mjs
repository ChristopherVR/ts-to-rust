import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { argumentReader } from './arguments.mjs';
import vm from 'node:vm';
import { originalCalleeText, lowerPackages, originOf, packageHost } from './js-lane.mjs';
import { JsError } from './js-model.mjs';
import { createCompilerHost } from './lib-cache.mjs';
import { discoverModules, linkConstantImports, typeOnlyStatement } from './modules.mjs';
import { createHost, hostRoots, isDateDeclarationFile, isHostModule } from './host.mjs';
import { checkInteropPackages, createInterop } from './interop.mjs';
import { loadUnits, packageSourceFiles, unitContext, UnitMap, unitNotes, unitOptions } from './package-units.mjs';
import { createModuleEvaluator, PRIVATE_STATIC_READER } from './const-eval.mjs';
import { rewriteClasses } from './class-rewrite.mjs';
import { createPromiseLowering, promisedOf } from './promises.mjs';
import { createGeneratorLowering, generatorParts, stepOf, yieldedOf } from './generators.mjs';
import { createDynamic, DYN } from './dynamic.mjs';
import { alwaysCaptured, compileRegex, RegexError } from './regex.mjs';
import { createAliases } from './aliases.mjs';

const K = ts.SyntaxKind;
const LOCAL_CLASS = 'class expressions are unsupported here (local classes require stable captures and cannot be generic or used as values. Static fields need initializers. See Classes in functions in docs/language/classes.md)';
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED = new Set(('_ as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn abstract become box do final gen macro override priv try typeof unsized virtual yield').split(' '));
const arithmetic = new Map([[K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%']]);
const comparison = new Map([[K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>=']]);
const assignment = new Map([[K.EqualsToken, '='], [K.PlusEqualsToken, '+='], [K.MinusEqualsToken, '-='],
  [K.AsteriskEqualsToken, '*='], [K.SlashEqualsToken, '/='], [K.PercentEqualsToken, '%='],
  [K.AmpersandEqualsToken, '&='], [K.BarEqualsToken, '|='], [K.CaretEqualsToken, '^='],
  [K.LessThanLessThanEqualsToken, '<<='], [K.GreaterThanGreaterThanEqualsToken, '>>='],
  [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>=']]);
// JavaScript integer operators: ToInt32/ToUint32 operands, number result.
const bitwise = new Map([[K.AmpersandToken, '&'], [K.BarToken, '|'], [K.CaretToken, '^'],
  [K.LessThanLessThanToken, '<<'], [K.GreaterThanGreaterThanToken, '>>'],
  [K.GreaterThanGreaterThanGreaterThanToken, '>>>']]);
const strictEquality = new Map([[K.EqualsEqualsEqualsToken, '==='], [K.ExclamationEqualsEqualsToken, '!==']]);
const logical = new Map([[K.AmpersandAmpersandToken, '&&'], [K.BarBarToken, '||']]);
const mathMethods = new Set(['floor', 'ceil', 'abs', 'sqrt', 'trunc', 'round', 'sign',
  // Computed as V8 does (native/src/math_ops.rs).
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh',
  'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'cbrt', 'clz32', 'fround', 'f16round']);
const decoderLabels = new Map([['utf-8', 'utf8'], ['utf-16le', 'utf16le'], ['utf-16be', 'utf16be']]);
const extrema = new Set(['min', 'max']);
// The global properties of a realm with only ECMAScript built-ins (see `hostTypeof`).
const ECMASCRIPT_GLOBALS = new Set(Object.getOwnPropertyNames(vm.runInNewContext('globalThis')));
const MATH_CONSTANTS = ['PI', 'E', 'LN2', 'LN10', 'LOG2E', 'LOG10E', 'SQRT2', 'SQRT1_2'];
const NUMBER_CONSTANTS = ['EPSILON', 'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER', 'MAX_VALUE', 'MIN_VALUE',
  'NaN', 'NEGATIVE_INFINITY', 'POSITIVE_INFINITY'];
const commonJsWrapperBindings = new Set(['exports', 'module', 'require', '__filename', '__dirname', 'Object']);

// Type spellings shared with the native emitter (see native/src/types.rs).
const arrayOf = type => `array<${type}>`;
const elementOf = type => /^array<(.*)>$/u.exec(type ?? '')?.[1] ?? /^array:(.*)$/u.exec(type ?? '')?.[1];
const optionalOf = type => type === 'f64' ? 'optionalnumber' : type === 'text' ? 'optionaltext' : `optional<${type}>`;
const definedOf = type => type === 'optionalnumber' ? 'f64' : type === 'optionaltext' ? 'text'
  : /^optional<(.*)>$/u.exec(type ?? '')?.[1];
// `T | null | undefined`: an optional of an optional in Rust (None is undefined, Some(None) null).
const nullishOf = type => /^nullish<(.*)>$/u.exec(type ?? '')?.[1];
const recordOf = type => /^record<(.*)>$/u.exec(type ?? '')?.[1];
// `union<f64;text>`: a union of `f64`, `bool`, `text` and `date`, or of the primitives and at
// most one ordinary array, optionally alongside a numeric typed array and Buffer.
// A class handle or a Date can accompany primitives on its own.
const UNION_ORDER = ['f64', 'bool', 'text', 'date', 'host<buffer>',
  ...['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f16', 'f32', 'f64'].map(kind => `typed<${kind}>`)];
// Split a type list at its top-level `;`.
function splitTypes(inner) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < inner.length; index++) {
    if (inner[index] === '<') depth++;
    else if (inner[index] === '>') depth--;
    else if (inner[index] === ';' && !depth) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}
const unionOf = type => {
  if (!type?.startsWith('union<') || !type.endsWith('>')) return undefined;
  const members = splitTypes(type.slice(6, -1));
  if (members.length === 2 && promisedOf(members[0]) && members[1].startsWith('class<')) return members;
  const extra = members.filter(member => !UNION_ORDER.includes(member));
  const typed = members.filter(numericTyped);
  if (members.length < 2 || extra.length > 1 || typed.length > 1
      || (members.includes('host<buffer>') || typed.length || extra.length) && members.includes('date')) return undefined;
  if (extra.length && (members.at(-1) !== extra[0] || !heldObject(extra[0]))) return undefined;
  return members;
};
const unionType = members => `union<${[...UNION_ORDER.filter(member => members.includes(member)),
  ...members.filter(member => !UNION_ORDER.includes(member))].join(';')}>`;
// Array.isArray and array literals select the ordinary array when both occur.
const unionArray = type => unionOf(type)?.findLast(member => member.startsWith('array<') || member.startsWith('typed<'));
// The object (class handle) member of a union, if it has one.
const unionObject = type => unionOf(type)?.find(member => member.startsWith('class<') || recordOf(member));
// A member a union may hold besides primitives: an array (of no functions), a numeric typed
// array or a class handle.
const heldObject = member => elementOf(member) && !hasFn(member)
  || /^(class|record)<[^<>]*>$/u.test(member);
// A union member's type: a `Uint8Array` (borrowed `bytes` where it is read) is held as owned bytes.
const heldMember = member => member === 'bytes' ? 'typed<u8>' : member;
const dictOf = type => /^dict<(.*)>$/u.exec(type ?? '')?.[1];
// `map<K,V>` and `set<K>`: JavaScript Map and Set with number, string, boolean or symbol keys.
const mapOf = type => /^map<(f64|bool|text|symbol),(.*)>$/u.exec(type ?? '')?.slice(1);
const setOf = type => /^set<(f64|bool|text|symbol)>$/u.exec(type ?? '')?.[1];
const collectionKeys = new Set(['f64', 'bool', 'text', 'symbol']);
const keyOf = type => mapOf(type)?.[0] ?? setOf(type);
const COLLECTIONS = new Set(['Map', 'ReadonlyMap', 'Set', 'ReadonlySet']);
// The weak collections and references, by their compiler type's name.
const WEAK_TYPES = new Map([['WeakMap', 'weakmap'], ['WeakSet', 'weakset'], ['WeakRef', 'weakref'],
  ['FinalizationRegistry', 'finreg']]);
const weakOf = type => /^(weakmap|weakset|weakref|finreg)<(.*)>$/u.exec(type ?? '')?.slice(1);
// The key of a class's `[Symbol.iterator]()` method among its members.
const ITERATOR_KEY = '@@iterator';
const ASYNC_ITERATOR_KEY = '@@asyncIterator';
// Class member keys of the well-known symbols a class may define.
const STRING_PROTOCOLS = new Set(['match', 'search', 'replace', 'split']);
const WELL_KNOWN_KEYS = new Map([['iterator', ITERATOR_KEY], ['asyncIterator', ASYNC_ITERATOR_KEY],
  ['toPrimitive', '@@toPrimitive'], ['toStringTag', '@@toStringTag'], ['hasInstance', '@@hasInstance'],
  ...Array.from(STRING_PROTOCOLS, name => [name, '@@' + name])]);
// `typed<u8>`, `typed<i8>`, `typed<u16>`, `typed<i16>`, `typed<u32>`, `typed<i32>`: owned typed arrays (a Rust `Vec`); `typed<view>`: the
// owned bytes of a DataView over its own whole buffer. A borrowed Uint8Array is `bytes`.
const typedOf = type => /^typed<(u8|i8|u16|i16|u32|i32|f16|f32|f64|view)>$/u.exec(type ?? '')?.[1];
const TYPED_ARRAYS = new Map([['Uint8Array', 'u8'], ['Int8Array', 'i8'], ['Uint16Array', 'u16'], ['Int16Array', 'i16'],
  ['Uint32Array', 'u32'], ['Int32Array', 'i32'], ['Float16Array', 'f16'], ['Float32Array', 'f32'], ['Float64Array', 'f64']]);
const isCollection = type => Boolean(elementOf(type) || dictOf(type) || keyOf(type) || typedOf(type));
// An owned typed array with numeric elements (not a DataView's bytes).
const numericTyped = type => ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f16', 'f32', 'f64'].includes(typedOf(type));
// A floating-point typed array: its elements are numbers, not integers of a range.
const floatTyped = type => ['f16', 'f32', 'f64'].includes(typedOf(type));
// A dictionary read: a missing key and a stored `undefined` are both `undefined`.
const dictRead = type => definedOf(dictOf(type)) || nullishOf(dictOf(type)) ? dictOf(type) : optionalOf(dictOf(type));
// An array index read: a missing element and a stored `undefined` are both `undefined`.
const elementRead = type => definedOf(elementOf(type)) || nullishOf(elementOf(type)) ? elementOf(type) : optionalOf(elementOf(type));
// `fn<R;P1;P2>`: a function value's result and parameter types.
const fnOf = type => {
  if (!type?.startsWith('fn<') || !type.endsWith('>')) return undefined;
  const inner = type.slice(3, -1);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < inner.length; index++) {
    if (inner[index] === '<') depth++;
    else if (inner[index] === '>') depth--;
    else if (inner[index] === ';' && !depth) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(inner.slice(start));
  return { result: parts[0], params: parts.slice(1) };
};
const hasFn = type => Boolean(type?.includes('fn<'));
// A function written as a value: an arrow, a function expression or a method of an object
// literal (`{ get(name) { ... } }`, a function value whose `this` is the object).
const isFunctionValue = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node)
  || ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent);
// `func<R;P1;P2>`: an owned function value (a shared closure that values can hold); its
// signature reads like `fn<...>`'s.
const funcOf = type => type?.startsWith('func<') ? fnOf('fn<' + type.slice(5)) : undefined;
const fnFromFunc = type => funcOf(type) ? 'fn<' + type.slice(5) : undefined;
// The owned form of a function type held by a value (a field or record field), also when
// optional. Nested callbacks must already have an owned representation.
function toFunc(type) {
  const owned = fn => {
    const signature = fnOf(fn);
    if (!signature || [signature.result, ...signature.params].some(hasFn) || signature.result.startsWith('mut<')) return undefined;
    return 'func<' + fn.slice(3);
  };
  if (fnOf(type)) return owned(type);
  if (fnOf(definedOf(type))) {
    const inner = owned(definedOf(type));
    return inner && optionalOf(inner);
  }
  if (fnOf(nullishOf(type))) {
    const inner = owned(nullishOf(type));
    return inner && `nullish<${inner}>`;
  }
  return type;
}

// A number literal's IR; NaN and the infinities have their own spelling.
function numberIr(type, value) {
  if (type === 'f64' && ['NaN', 'Infinity', '-Infinity'].includes(value)) {
    return { kind: 'nonfinite', value: value.toLowerCase() };
  }
  return { kind: 'literal', type, value };
}

function fail(node, message) {
  const source = node.getSourceFile();
  // Typed modules lowered from a JavaScript package report their JavaScript position.
  const origin = originOf(source, node.getStart(source));
  if (origin) throw new Error(`${origin.fileName}:${origin.line + 1}:${origin.character + 1}: ${message}`);
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  throw new Error(`${source.fileName}:${line + 1}:${character + 1}: ${message}${unitNotes.get(source) ?? ''}`);
}

// `prefix_name`, where the leading underscores of `name` (`_find`) become one `u` each
// (`prefix_u_find`), so the result has no double underscore inside (Rust's snake case).
function joinName(prefix, name) {
  const leading = /^_*/u.exec(name)[0].length;
  return leading ? `${prefix}_${'u'.repeat(leading)}_${name.slice(leading)}` : `${prefix}_${name}`;
}

function nameOf(node) {
  if (!node || !ts.isIdentifier(node)) fail(node?.parent ?? node, 'expected a named scalar binding');
  if (!NAME.test(node.text) || RESERVED.has(node.text) || node.text.startsWith("__tsr_m")) fail(node, 'identifier cannot be emitted as Rust: ' + node.text);
  return node.text;
}

function numeric(text, node) {
  const value = Number(text.replaceAll('_', ''));
  if (!Number.isFinite(value)) fail(node, 'numeric literal is not finite or cannot be represented');
  return value.toString();
}

function scalarAnnotation(node, owner) {
  if (node?.kind === K.NumberKeyword) return 'f64';
  if (node?.kind === K.BooleanKeyword) return 'bool';
  fail(node ?? owner, 'expected an explicit number or boolean type');
}

function ensureModifiers(node, allowed) {
  if (node.modifiers?.some(modifier => !allowed.includes(modifier.kind))) {
    fail(node, 'unsupported modifier');
  }
  return node.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ?? false;
}

function declarations(list) {
  if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) fail(list, 'only const declarations are supported');
  return list.declarations;
}

function leafLiteral(node) {
  if (ts.isNumericLiteral(node)) return { type: 'f64', value: numeric(node.getText(), node) };
  if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return { type: 'bool', value: node.getText() };
  if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(node.operand)) {
    return { type: 'f64', value: '-' + numeric(node.operand.getText(), node.operand) };
  }
  fail(node, 'module initializer only supports scalar literals, references, and finite numeric arithmetic');
}

function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const origin = originOf(diagnostic.file, diagnostic.start);
  if (origin) return `${origin.fileName}:${origin.line + 1}:${origin.character + 1}: TS${diagnostic.code}: ${message}`;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

// Whether Node.js runs the entry as a CommonJS module: a `.cts` file, a file whose implied
// format is CommonJS (`module: node16`/`nodenext` and its package.json), or any but an `.mts`
// file under `module: commonjs`. Otherwise its ES module syntax makes it an ES module.
function isCommonJsEntry(source, options) {
  const name = source.fileName;
  if (/\.c[jt]s$/u.test(name)) return true;
  if (/\.m[jt]s$/u.test(name)) return false;
  if (source.impliedNodeFormat !== undefined) return source.impliedNodeFormat === ts.ModuleKind.CommonJS;
  return options.module === ts.ModuleKind.CommonJS;
}

export function analyzeFile(input, project, { allowPackages = [], compilePackages = [], packageSources = [], interopPackages = [], builtinPackages = [] } = {}) {
  checkInteropPackages(interopPackages);
  const both = interopPackages.find(name => compilePackages.includes(name));
  if (both) throw new Error(`--interop-package ${both}: the package is also selected by --compile-package`);
  let configured = {};
  if (project) {
    const config = ts.readConfigFile(project, ts.sys.readFile);
    if (config.error) throw new Error(formatDiagnostic(config.error));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(project), {}, project);
    if (parsed.errors.length) throw new Error(parsed.errors.map(formatDiagnostic).join('\n'));
    configured = parsed.options;
  }
  // Never load project plugins or emit JavaScript. Ignore unrelated program roots.
  const options = unitOptions(configured);
  // JavaScript packages compiled from source reach the program, and the TypeScript packages
  // that import them, as typed modules.
  let baseHost = hostOptions => createCompilerHost(hostOptions);
  let lowered;
  if (compilePackages.length) {
    try {
      // The TypeScript modules that may import a compiled package: the program's own (before
      // the packages are typed, a package import resolves to its declarations) and those of
      // every package compiled from source.
      const callers = ts.createProgram({ rootNames: hostRoots(input, options), options, host: createCompilerHost(options) });
      const sources = [...new Set([...callers.getSourceFiles()
        .filter(file => !file.isDeclarationFile && !file.fileName.split(/[\\/]/u).includes('node_modules'))
        .map(file => resolve(file.fileName)), ...packageSourceFiles(packageSources).map(file => resolve(file))])];
      lowered = lowerPackages(input, project && dirname(project), compilePackages, sources, { builtinPackages, callers });
    } catch (error) {
      if (error instanceof JsError) throw new Error(error.message);
      throw error;
    }
    baseHost = hostOptions => packageHost(hostOptions, lowered);
  }
  // TypeScript packages compiled from their own source, each under its own options; the
  // program and the other packages see them through their declaration surfaces (see
  // src/package-units.mjs).
  const units = packageSources.length ? loadUnits(packageSources, baseHost) : undefined;
  if (units?.owner(resolve(input))) throw new Error('Input belongs to a package compiled from source: ' + input);
  let host = units ? units.wrapHost(baseHost(options), options) : baseHost(options);
  let program = ts.createProgram({ rootNames: hostRoots(input, options), options, host });
  let source = program.getSourceFile(input);
  if (!source) throw new Error('Input TypeScript file could not be loaded: ' + input);
  const diagnostics = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
  if (diagnostics.length) throw new Error(diagnostics.map(formatDiagnostic).join('\n'));
  const linked = linkConstantImports(program, host, fail);
  if (linked.program !== program) {
    ({ program, host } = linked);
    source = program.getSourceFile(input);
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
    if (errors.length) throw new Error(errors.map(formatDiagnostic).join('\n'));
  }
  // Decorated classes, `accessor` fields and mixins are written another way first (see
  // src/class-rewrite.mjs); the rewritten program must check too.
  const rewritten = rewriteClasses(program, source, host, fail);
  if (rewritten) {
    program = rewritten;
    source = program.getSourceFile(input);
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
    if (errors.length) {
      throw new Error(errors.map(error => formatDiagnostic(error) + ' (in the class as the compiler rewrote it for its decorators or mixins)').join('\n'));
    }
  }

  return analyzeSource(source, program, project, { allowPackages, compilePackages, interopPackages,
    units: units && unitContext(program, units), environment: lowered?.environment ?? [] });
}

// Whether a module only declares, imports and re-exports types: every top-level statement is a
// type declaration, an import or an export list, and it exports at least one name, none of
// them a value.
function typeOnlyModule(source, checker) {
  const declaration = statement => ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
    || ts.isImportDeclaration(statement) && !(statement.importClause === undefined)
    || ts.isExportDeclaration(statement) || ts.isEmptyStatement(statement);
  if (!source.statements.every(declaration)) return false;
  const symbol = checker.getSymbolAtLocation(source);
  const exports = symbol ? checker.getExportsOfModule(symbol) : [];
  const value = item => (item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item).flags & ts.SymbolFlags.Value;
  return exports.length > 0 && !exports.some(value);
}

// A collection value that two references may hold at once, where a change through one must be
// seen through the other, is a shared handle (see `analyzeSharing`). Which collection kinds need
// one is a whole-program question: the value model's ownership checks find each place where a
// copy would be observable (aliasing a local, changing a value read from a Map, returning a
// field, ...) and name the kind of the value there. The program is lowered again with every
// kind so named shared, to a fixpoint; a failure that names no kind (or one already shared)
// stands. A program that needs no sharing is lowered once, exactly as without the analysis.
export function analyzeSource(source, program, project, options = {}) {
  const shared = new Map();
  const reasonBindings = new Set();
  // A JavaScript package may throw data without a corresponding local throw.
  let dataReasons = Boolean(options.interopPackages?.length);
  for (;;) {
    try {
      return analyzeSharing(source, program, project, options, new Set(shared.keys()), reasonBindings, dataReasons);
    } catch (error) {
      if (error === DATA_REASONS && !dataReasons) {
        dataReasons = true;
        continue;
      }
      if (error?.reasonBinding && !reasonBindings.has(error.reasonBinding)) {
        dataReasons = true;
        reasonBindings.add(error.reasonBinding);
        continue;
      }
      const kind = error?.shareKind;
      if (!kind || shared.has(kind) || shared.size >= MAX_SHARED_KINDS) {
        // A failure after sharing names why each kind was shared: that is often the change to make.
        if (shared.size && error instanceof Error) {
          error.message += [...shared].map(([kind, reason]) => `\n  (${kind} values are shared because of ${reason})`).join('');
        }
        throw error;
      }
      if (process.env.TS_TO_RUST_TRACE_SHARING) console.error(`sharing ${kind}: ${error.message}`);
      shared.set(kind, error.message);
    }
  }
}

const MAX_SHARED_KINDS = 8;
// A catch binding can precede the throw that determines its representation.
const DATA_REASONS = Symbol('data reasons');

// An ownership failure that sharing values of `kind` (a collection type) would resolve.
function failShared(node, kind, message) {
  try {
    fail(node, message);
  } catch (error) {
    if (kind) error.shareKind = kind;
    throw error;
  }
}

function analyzeSharing(source, program, project, { allowPackages = [], compilePackages = [], units, interopPackages = [], environment = [] } = {},
  sharedKinds, reasonBindings, dataReasons) {
  const checker = units ? units.checker : program.getTypeChecker();
  const isDefaultLibrary = file => isDateDeclarationFile(file)
    || (units ? units.isDefaultLibrary(file) : program.isSourceFileDefaultLibrary(file));
  // Regex constants that need a RegExp object at run time (see regexNeedsValue).
  const regexUses = new Map();
  let identifiersByName;
  // Maps keyed by symbols or declarations know a package's declarations by their identity in
  // the package, whichever unit's checker produced them.
  const keyed = () => units ? new UnitMap(units.key) : new Map();
  // A symbol or declaration by its identity in the unit that declares it.
  const identity = units ? units.key : item => item;
  // Packages kept as JavaScript (--interop-package, src/interop.mjs).
  const interop = createInterop(interopPackages, { checker, fail, isDefaultLibrary,
    expression: (node, locals) => expression(node, locals), coerce: (value, target, node) => coerce(value, target, node),
    valueType: type => valueType(type), typeAt: node => typeAt(node), stripParens: node => stripParens(node),
    q: node => q(node), checkClosureArguments: (node, args, locals) => checkClosureArguments(node, args, locals),
    recordFields: name => recordList.find(record => record.name === name).fields,
    ownedFunction: (value, type, node) => ownedFunction(value, type, node),
    closure: (node, locals, type) => closureExpression(node, locals, type),
    asyncClosure: (node, locals, type) => closureExpression(node, locals, type, true) });
  // Host APIs that are not ECMAScript (src/host.mjs).
  const host = createHost({ checker, fail, isDefaultLibrary, unionOf, expression: (node, locals) => expression(node, locals),
    isUndefined: node => ts.isIdentifier(node) && isUndefined(node),
    errorValue: (node, locals) => promises.errorValue(node, locals, 'throw'),
    // Bytes a host function reads: a shared Uint8Array is read from its handle.
    readShared: (value, node) => readShared(value, node),
    consumeShared: value => consumeShared(value),
    coerce: (value, target, node) => coerce(value, target, node), stripAssertions: node => stripAssertions(node),
    isPure: node => isPure(node), insideCaughtBlock: node => insideCaughtBlock(node),
    staticDecoder: node => staticDecoder(node),
    staticDecoderFacts: node => decoderFacts.get(staticDecoder(node)),
    valueType: type => valueType(type), recordFields: type => recordFields(type),
    arrayElements: (elements, type, locals) => arrayElements(elements, type, locals),
    shorthandValue: (property, locals) => {
      const local = locals.get(checker.getShorthandAssignmentValueSymbol(property));
      if (!local) fail(property, 'a shorthand property of a host API argument must name a local');
      return { type: local.type, ir: local.cell ? { kind: 'cellget', cell: { kind: 'variable', name: local.name } }
        : { kind: 'variable', name: local.name } };
    } });
  // Dynamically typed values (src/dynamic.mjs).
  const dynamic = createDynamic({ checker, fail, expression: (node, locals) => expression(node, locals),
    reasonView,
    valueType: type => valueType(type), typeAt: node => typeAt(node), stripParens: node => stripParens(node),
    owned: (value, node) => owned(value, node), builtin: identifier => builtin(identifier),
    shorthandValue: (property, locals) => {
      const local = locals.get(checker.getShorthandAssignmentValueSymbol(property));
      if (!local) fail(property, 'a shorthand property must name a local');
      return { type: local.type, ir: local.cell ? { kind: 'cellget', cell: { kind: 'variable', name: local.name } }
        : { kind: 'variable', name: local.name } };
    },
    nullishOf, definedOf, unionOf, elementOf, tupleOf: type => tupleOf(type), arrayOf,
    boxRecords: (value, node) => boxRecords(value, node) });
  const { numbers: modules, namespaceImports, dependencies, dynamicImports, dynamicAliases, storedImports, importGroups, staticModules, asyncStatements } = discoverModules(source,
    program, project, allowPackages, fail, compilePackages, units, interop, isHostModule);
  const namespaceAliases = new Map();
  let aliasAnalysis;
  const aliasesOf = () => aliasAnalysis ??= createAliases({ checker, files: new Set(modules.keys()), isDefaultLibrary, identity });
  const symbols = keyed();
  const funcs = keyed();
  const constants = keyed();
  const callables = keyed();
  // Filled in before function bodies are lowered (see the parameter fixpoint below).
  const mutatedParams = keyed();
  // Optional chains (see below): links read as plain accesses, and `?.` of a link that is not.
  const plainLinks = new Set();
  const chainValues = new Map();
  let chainCount = 0;
  const q = node => Boolean(node.questionDotToken) && !plainLinks.has(node);
  // Function types (by the declaration of their call signature) -> the parameters a function
  // passed as that type changes in place: unified with the functions passed, so callers lend
  // those arguments mutably.
  const mutSlots = keyed();
  const NO_CHANGES = new Set();
  const changingParams = new Set();
  const decoders = keyed();
  // What a decoder configured at compile time reports: its encoding's name, fatal, ignoreBOM.
  const decoderFacts = new WeakMap();
  // Top-level statements other than declarations (run at compile time).
  const topLevelCode = [];
  // `TextEncoder` bindings (module constants and locals): they have no Rust value.
  const encoders = new Set();
  // Classes (see the Classes section below).
  const classBySymbol = keyed();
  const classList = [];
  const memberByDecl = keyed();
  const memberByDeclaration = memberByDecl;
  const classByNode = keyed();
  // Generic classes: each template is compiled once per instantiation (see `genericInstance`).
  // Set while a static field's value is materialized (see emitStatic).
  let staticCollections = false;
  // Helpers making an interface's record of methods from a class instance, by class and record.
  const methodRecordHelpers = new Map();
  // Classes by the constructors the module evaluator made, and the evaluated objects rebuilt
  // as module data (see `materialize`).
  let classByConstructor;
  // Objects made while the modules load (see `materialize`): object -> its hidden static, and
  // the objects being rebuilt (one reached again from inside itself is a cycle).
  const materializedObjects = new Map();
  const materializing = new Set();
  // Module-level `let` declarations, by whether code assigns them again (see `moduleLetReassigned`).
  const reassignedLets = new Map();
  const genericTemplates = [];
  const genericDecls = keyed();
  const pendingClasses = [];
  let membersReady = false;
  let classesLowering = false;
  const takenFnNames = new Set();
  const pendingDispatch = [];
  const unitScans = new Map();
  const inlinedParams = new Set();
  let inlineCount = 0;
  let assignedCount = 0;
  let inlineSuffix = '';
  let errorRoot;
  // Synthetic abstract roots joining class hierarchies that a union type mixes (see
  // `mergeClassUnions`).
  const unionRoots = [];
  // Object types in unions with classes (see `mergeClassUnions`): symbol -> placeholder, and
  // symbol -> the synthetic class sharing its objects.
  const unionRecordParts = new Map();
  const unionRecordMembers = new Map();
  let currentThis;
  // Async functions and promises (see src/promises.mjs).
  const implicitReasons = [];
  const promises = createPromiseLowering({
    resolvedResult: (node, locals) => generators.resolvedResult(node, locals),
    unionAt, unionType, fnOf, funcOf, fnFromFunc, condition: (node, locals) => condition(node, locals),
    thenBinding(node, element) {
      const owner = element ? classOfType(element, node) : classAtValue(node);
      if (!owner) {
        const type = valueType(element ?? typeAt(node));
        const field = type && recordFields(type)?.find(field => field.name === 'then');
        if (field && funcOf(field.type)) {
          return { ...funcOf(field.type), type: field.type,
            lookup: input => recordRead(field, input) };
        }
        return;
      }
      const member = owner?.members.get('then');
      if (member?.kind === 'method' && !member.static && !member.binding.generic) return dispatch(member, 'method');
      if (member?.kind === 'accessor' && member.get && !member.static) {
        const getter = dispatch(member, 'get');
        const optional = definedOf(getter.result);
        const signature = funcOf(optional ?? getter.result);
        if (signature) return { ...signature, lookup: object => ({ kind: 'call', name: getter.name, args: [object] }),
          type: getter.result, optionalLookup: Boolean(optional) };
      }
      if (member?.kind === 'field' && funcOf(member.type)) {
        return { ...funcOf(member.type), type: member.type,
          lookup: object => ({ kind: 'load', target: { kind: 'field', object, field: member.ir } }) };
      }
    },
    receiverName: () => '__tsr_then_receiver' + chainCount++,
    isUndefined, rejectionReason,
    dataReasonType: (type, node) => type === DYN || type && (recordOf(type) || elementOf(type))
      || ts.isIdentifier(node) && reasonBindings.has(checker.getSymbolAtLocation(node)?.valueDeclaration)
      || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node),
    dataReason(node, locals) {
      // A named literal may still be observed or changed after rejection.
      // Give it a shared dynamic handle at creation, before any aliases form.
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const decl = symbol?.valueDeclaration;
        if (decl && ts.isVariableDeclaration(decl) && decl.initializer && locals.has(symbol)
            && locals.get(symbol).type !== DYN && !reasonBindings.has(decl)) {
          const init = stripParens(decl.initializer);
          if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) {
            throw Object.assign(new Error('a thrown literal needs a shared handle'), { reasonBinding: decl });
          }
        }
      }
      if (!dataReasons) throw DATA_REASONS;
      return dynamic.dataReason(node, locals);
    },
    namespaceImports,
    tupleOf: type => tupleOf(type), arrayElements, definedOf, scheduler: node => host.isGlobalFunction(node),
    settledType: type => settledTypes.get(type),
    checker, fail, isDefaultLibrary, hasFn, elementOf, domException: (node, locals) => host.domException(node, locals),
    isComposite: type => isCollection(type) || Boolean(recordOf(type)),
    // A collection kind sharing would let several closures change (see `failShared`), and
    // whether a type is already a shared handle, which closures capture by reference.
    shareableKind: type => shareableKind(type), sharedHandle: type => Boolean(sharedCollectionOf(definedOf(type) ?? type)),
    unshared: type => unshared(type),
    // A new handle holding a new collection (no other value holds it).
    newHandle: (ir, type) => ({ kind: 'objnew', class: sharedCollectionOf(type).name, fields: [ir] }),
    failShared: (node, kind, message) => failShared(node, kind, message),
    valueType: type => valueType(type), coerce: (value, target, node) => coerce(value, target, node),
    owned: (value, node) => owned(value, node), returned: (value, node) => returned(value, node),
    expression: (node, locals) => expression(node, locals), lowerList: (list, locals, result) => lowerList(list, locals, result),
    updateIr: (node, locals) => updateIr(node, locals), bindLocal: (node, value, locals) => bindLocal(node, value, locals),
    typeAt: node => typeAt(node), stripParens: node => stripParens(node), referenced: node => referenced(node),
    isWriteSite: (node, local) => isWriteSite(node, local), builtin: node => builtin(node), dataRoot: node => dataRoot(node),
    currentFunction: () => currentFunction, pushedArrays: () => pushedArrays, errorRoot: () => errorRoot,
    withFunction: (fnNode, lower) => {
      const savedTruthy = truthyReturn, savedSpread = spreadReturn;
      truthyReturn = false;
      spreadReturn = false;
      closureStack.push(fnNode);
      try {
        return lower();
      } finally {
        closureStack.pop();
        truthyReturn = savedTruthy;
        spreadReturn = savedSpread;
      }
    },
  });
  // Generators and iteration (see src/generators.mjs).
  const generators = createGeneratorLowering({
    unionAt,
    immediateCall(fn, call, locals) {
      const closure = closureExpression(fn, locals, undefined, false, { immediateGenerator: true });
      const signature = fnOf(closure.type);
      const args = argumentValues({ params: signature.params, rest: !!fn.parameters.at(-1)?.dotDotDotToken }, call, locals);
      const type = toFunc(closure.type);
      if (!type) fail(fn, 'unsupported generator function signature');
      return invokeIr({ type, ir: ownedFunction(closure, type, fn) }, args, call, locals);
    },
    checker, fail, isDefaultLibrary, hasFn, elementOf, definedOf, optionalOf,
    isComposite: type => isCollection(type) || Boolean(recordOf(type)),
    valueType: type => valueType(type), ownedType: type => ownedType(type),
    coerce: (value, target, node) => coerce(value, target, node), owned: (value, node) => owned(value, node),
    expression: (node, locals) => expression(node, locals), lowerList: (list, locals, result) => lowerList(list, locals, result),
    typeAt: node => typeAt(node), stripParens: node => stripParens(node), referenced: node => referenced(node),
    isWriteSite: (node, local) => isWriteSite(node, local), dataRoot: node => dataRoot(node),
    currentFunction: () => currentFunction, pushedArrays: () => pushedArrays,
    collectionType: node => collectionType(node), iterableArray: (node, locals) => iterableArray(node, locals),
    recordFields: type => recordFields(type), tupleOf: type => tupleOf(type),
    sourceFiles: () => program.getSourceFiles().filter(file => !file.isDeclarationFile),
    ownedClosure: (fnNode, locals, type, async) => ownedFunction(closureExpression(fnNode, locals, type, async), toFunc(type), fnNode),
    errorValue: (node, locals) => promises.errorValue(node, locals),
    withFunction: (fnNode, lower) => {
      const savedTruthy = truthyReturn;
      truthyReturn = false;
      closureStack.push(fnNode);
      try {
        return lower();
      } finally {
        closureStack.pop();
        truthyReturn = savedTruthy;
      }
    },
  });
  let ctorState;
  // Methods that change the collection they are called on.
  const CHANGING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
    'set', 'add', 'delete', 'clear']);
  const FIELD_MUTATORS = new Set(['push', 'set', 'add', 'delete', 'clear', 'pop', 'shift', 'unshift', 'splice', 'sort',
    'reverse', 'fill', 'copyWithin']);
  const ALL_FIELDS = Symbol('every field');

  function canonical(symbol) {
    const visited = new Set();
    while (symbol && (symbol.flags & ts.SymbolFlags.Alias)) {
      if (visited.has(symbol)) return undefined;
      visited.add(symbol);
      // A synthesized alias (the `default` of an `export =` module) resolves to nothing.
      if (!symbol.declarations?.length) return undefined;
      if (symbol.declarations?.some(decl => decl.isTypeOnly
          || ts.isImportSpecifier(decl) && decl.parent.parent.isTypeOnly
          || ts.isExportSpecifier(decl) && decl.parent.parent.isTypeOnly)) return undefined;
      symbol = checker.getImmediateAliasedSymbol(symbol);
    }
    return symbol;
  }

  const exportNames = new Map();
  function availableValueNames(module) {
    if (exportNames.has(module)) return exportNames.get(module);
    const names = new Set();
    exportNames.set(module, names);
    for (const statement of module.statements) {
      if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            if (!element.isTypeOnly) names.add(element.name.text);
          }
        } else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) {
          names.add(statement.exportClause.name.text);
        } else if (statement.moduleSpecifier) {
          const target = dependencies.get(statement.moduleSpecifier);
          for (const name of availableValueNames(target)) if (name !== 'default') names.add(name);
        }
      } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        names.add('default');
      } else if (statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
        const isDefault = statement.modifiers.some(modifier => modifier.kind === K.DefaultKeyword);
        if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
          names.add(isDefault ? 'default' : statement.name.text);
        }
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
          }
        }
      }
    }
    return names;
  }

  function bindLocal(node, value, locals) {
    const symbol = checker.getSymbolAtLocation(node);
    // Locals are not public API, so a Rust keyword (`box`, `type`, ...) gains a trailing `_`.
    const base = (ts.isIdentifier(node) && RESERVED.has(node.text) && node.text !== '_' ? node.text + '_' : nameOf(node))
      + inlineSuffix;
    if (!symbol || locals.has(symbol)) fail(node, 'duplicate or unresolved binding: ' + base);
    // A name another local, a module constant (which Rust can read as a pattern) or a function
    // the code uses already has: the local takes a numbered name.
    const taken = candidate => [...symbols.values(), ...locals.values()].some(other => other.name === candidate)
      || [...funcs.values()].some(other => other.name === candidate && usesFunction(other));
    let name = base;
    for (let index = 1; taken(name); index++) name = `${base}_${index}`;
    const binding = { name, ...value };
    locals.set(symbol, binding);
    if (value.type === DYN) dynamic.mark(symbol);
    return binding;
  }

  // Whether the function being lowered may refer to module function `fn` (which a local of the
  // same Rust name would hide). Functions are not patterns, so other functions may reuse it.
  function usesFunction(fn) {
    if (!currentFunction) return true;
    let found = false;
    (function scan(node) {
      if (found) return;
      if (ts.isIdentifier(node) && funcs.get(targetSymbol(node)) === fn) found = true;
      ts.forEachChild(node, scan);
    })(currentFunction);
    return found;
  }

  function declare(node, binding, map) {
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol || map.has(symbol)) fail(node, 'duplicate or unresolved binding: ' + node.getText());
    map.set(symbol, binding);
  }

  const commonJsExports = new Map();
  const commonJsReservedExports = new Set(['__esModule', '__proto__']);
  function moduleBindingName(node) {
    // Rust keywords (`move`, `type`, `match`, ...) get a trailing underscore, as locals do.
    const name = ts.isIdentifier(node) && RESERVED.has(node.text) && node.text !== '_' && NAME.test(node.text)
      ? node.text + '_' : nameOf(node);
    if (node.getSourceFile().fileName.endsWith('.cts') && commonJsWrapperBindings.has(name)) {
      fail(node, 'binding conflicts with the CommonJS module wrapper: ' + name);
    }
    return name;
  }

  // A TypeScript object type that is plain data becomes a record (a Rust struct). Records with
  // the same fields share one struct, mirroring TypeScript's structural typing; a named
  // interface or alias lends its name.
  const recordsByType = new Map();
  const recordsByShape = new Map();
  const recordNames = new Set();
  // Records being built by `recordType` (type -> { name }), and the names of records whose
  // fields hold records of their own type (directly or through other records): their objects
  // are shared handles (see `findSharedRecords`), as a Rust struct cannot contain itself.
  const pendingRecords = new Map();
  const recursiveRecords = new Set();
  const recordList = [];
  // JSON.stringify shapes (records, by id) and the creation order facts of records: per record
  // name, `edges` (key -> keys created after it), `includes` (records whose objects a spread
  // copies first) and `unknown` (a creation whose order is not fixed).
  const jsonTable = [];
  const jsonRecords = new Map();
  const enumerations = [];
  const recordOrders = new Map();
  const orderFacts = name => {
    if (!recordOrders.has(name)) recordOrders.set(name, { edges: new Map(), includes: new Set(), unknown: undefined });
    return recordOrders.get(name);
  };
  const noteChain = (name, keys) => {
    const facts = orderFacts(name);
    for (let index = 1; index < keys.length; index++) {
      if (!facts.edges.has(keys[index - 1])) facts.edges.set(keys[index - 1], new Set());
      facts.edges.get(keys[index - 1]).add(keys[index]);
    }
  };
  // Records that code changes (see `findSharedRecords`): name -> the synthetic class that
  // holds them as shared objects.
  const sharedRecords = new Map();
  const unionRecordNames = new Set();
  // Collection kinds (compiler types such as `array<f64>`) whose values are shared handles: a
  // synthetic class holding the collection in its one field, `items`, so that every reference
  // sees every change and `===` compares identity, as in JavaScript (see `analyzeSource`).
  const sharedCollections = new Map();
  for (const kind of sharedKinds) {
    const name = 'Shared' + { array: 'Array', dict: 'Dict', map: 'Map', set: 'Set', typed: 'Typed' }[/^[a-z]+/u.exec(kind)[0]]
      + (sharedCollections.size + 1);
    const info = { synthetic: true, sharedCollection: kind, tsName: name, name, abstract: false, fields: [],
      members: new Map(), statics: new Map(), redeclared: [], methods: [], depth: 0, irNames: new Set() };
    info.root = info;
    const field = { kind: 'field', key: 'items', ir: 'items', type: kind, class: info };
    info.fields.push(field);
    info.members.set('items', field);
    info.items = field;
    sharedCollections.set(kind, info);
  }
  const sharedCollectionByName = new Map([...sharedCollections.values()].map(info => [info.name, info]));
  // The synthetic class of a shared collection handle type (not optional), if it is one.
  const sharedCollectionOf = type => sharedCollectionByName.get(/^class<(.*)>$/u.exec(type ?? '')?.[1]);
  // The collection a shared handle type (or an optional one) holds; other types as they are.
  const unshared = type => {
    const info = sharedCollectionOf(definedOf(type) ?? type);
    return !info ? type : definedOf(type) ? optionalOf(info.sharedCollection) : info.sharedCollection;
  };
  // The collection kind of a value about to be copied where JavaScript shares it: the kind
  // `failShared` names, if sharing it could help.
  const shareableKind = type => {
    const kind = definedOf(type) ?? type;
    // A borrowed Uint8Array is the same kind as an owned one: sharing makes both handles.
    if (kind === 'bytes') return 'typed<u8>';
    if (numericTyped(kind)) return kind;
    return /^(array|dict|map|set)</u.test(kind ?? '') && !tupleOf(kind) && !hasFn(kind) ? kind : undefined;
  };
  // The name of a record whose objects are shared (a `record<N>` or optional one), if any.
  const sharedRecordOf = type => {
    const name = recordOf(definedOf(type) ?? type);
    return name && sharedRecords.has(name) ? name : undefined;
  };
  // Fresh module symbols have declaration identity. Registry symbols share a key across
  // scopes and modules even when TypeScript gives each declaration its own unique type.
  const symbolFields = new Map();
  const symbolNames = new Map();
  const occupiedSymbolNames = new Set();
  let nextSymbolField = 0;

  // A function-local Symbol() is fresh on each call. Limit it to a record created
  // alongside it, so a later call cannot use its key to read an earlier record.
  function localSymbolUse(key, decl) {
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block) || !ts.isFunctionLike(block.parent)) return false;
    const use = key.parent;
    if (ts.isComputedPropertyName(use)) {
      const literal = use.parent.parent;
      return ts.isObjectLiteralExpression(literal) && ts.isVariableDeclaration(literal.parent)
        && literal.parent.parent.parent.parent === block && (literal.parent.parent.flags & ts.NodeFlags.Const);
    }
    if (!ts.isElementAccessExpression(use) || use.argumentExpression !== key || !ts.isIdentifier(use.expression)) return false;
    const record = checker.getSymbolAtLocation(use.expression)?.valueDeclaration;
    return record && ts.isVariableDeclaration(record) && record.parent.parent.parent === block
      && (record.parent.flags & ts.NodeFlags.Const) && record.initializer && ts.isObjectLiteralExpression(record.initializer)
      && record.initializer.properties.some(property => property.name && ts.isComputedPropertyName(property.name)
        && checker.getSymbolAtLocation(property.name.expression)?.valueDeclaration === decl);
  }

  function symbolField(key) {
    if (wellKnownSymbol(key) && key.name.text === 'toStringTag') return internSymbolField(Symbol.toStringTag);
    if (!ts.isIdentifier(key)) return undefined;
    const type = checker.getTypeAtLocation(key);
    if (!(type.flags & ts.TypeFlags.UniqueESSymbol) || canonical(checker.getSymbolAtLocation(key)) !== type.symbol) return undefined;
    const decl = type.symbol?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) return undefined;
    const init = stripParens(decl.initializer);
    if (!ts.isCallExpression(init) || q(init)) return undefined;
    const callee = init.expression;
    let identity;
    if (ts.isIdentifier(callee) && callee.text === 'Symbol' && builtin(callee)
        && (ts.isSourceFile(decl.parent.parent.parent) || localSymbolUse(key, decl))) {
      identity = type.symbol;
    } else if (ts.isPropertyAccessExpression(callee) && !q(callee) && callee.name.text === 'for'
        && ts.isIdentifier(callee.expression) && callee.expression.text === 'Symbol' && builtin(callee.expression)
        && init.arguments.length === 1 && checker.getTypeAtLocation(init.arguments[0]).isStringLiteral()) {
      identity = checker.getTypeAtLocation(init.arguments[0]).value;
    } else return undefined;
    return internSymbolField(identity);
  }

  function internSymbolField(identity) {
    if (!symbolFields.has(identity)) {
      // The IR needs an identifier. Keep its spelling disjoint from source properties.
      if (!symbolFields.size) {
        function scan(node) {
          if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text.startsWith('__tsr_symbol_')) {
            occupiedSymbolNames.add(node.text);
          }
          ts.forEachChild(node, scan);
        }
        for (const source of modules.keys()) scan(source);
      }
      let field;
      do { field = '__tsr_symbol_' + nextSymbolField++; } while (occupiedSymbolNames.has(field));
      symbolFields.set(identity, field);
      symbolNames.set(field, identity);
    }
    return symbolFields.get(identity);
  }

  function symbolAccess(node) {
    if (!ts.isElementAccessExpression(node)) return undefined;
    const key = stripParens(node.argumentExpression);
    const name = wellKnownSymbol(key) && (STRING_PROTOCOLS.has(key.name.text) || key.name.text === 'toPrimitive')
      ? WELL_KNOWN_KEYS.get(key.name.text) : symbolField(key);
    return name && !symbolDictionary(node.expression) ? name : undefined;
  }

  // A symbol index signature has no string properties. Its entries have exactly
  // the identity and insertion order of a Map keyed by symbols.
  function symbolIndex(type, indexes = checker.getIndexInfosOfType(type)) {
    return Boolean(type.flags & ts.TypeFlags.Object && indexes.length === 1 && indexes[0].keyType.flags & ts.TypeFlags.ESSymbol
      && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length);
  }
  const symbolDictionary = node => symbolIndex(checker.getNonNullableType(typeAt(node)));

  function namedAccess(node) {
    return ts.isPropertyAccessExpression(node) || Boolean(symbolAccess(node));
  }

  function recordProperty(type, name) {
    if (!symbolNames.has(name)) return checker.getPropertyOfType(type, name);
    return checker.getPropertiesOfType(type).find(property => {
      const key = property.declarations?.[0]?.name;
      return key && ts.isComputedPropertyName(key) && symbolField(key.expression) === name;
    });
  }

  function recordName(type) {
    const source = type.aliasSymbol?.name ?? (type.symbol && !type.symbol.name.startsWith('__') ? type.symbol.name : 'Record');
    let base = source.replace(/[^A-Za-z0-9]/gu, '');
    base = /^[A-Za-z]/u.test(base) ? base[0].toUpperCase() + base.slice(1) : 'Record' + base;
    let name = base;
    for (let n = 2; recordNames.has(name); n++) name = base + n;
    recordNames.add(name);
    return name;
  }
  function recordType(type) {
    if (pendingRecords.has(type)) {
      // A namespace that holds itself (`path.posix` of `node:path`) is no record.
      if (type.symbol && type.symbol.flags & ts.SymbolFlags.ValueModule) return undefined;
      // A field holding a record of the type being built: it refers to the record by name.
      const pending = pendingRecords.get(type);
      pending.name ??= recordName(type);
      recursiveRecords.add(pending.name);
      return 'record<' + pending.name + '>';
    }
    if (recordsByType.has(type)) return recordsByType.get(type);
    const F = ts.TypeFlags;
    // An intersection of plain object types (`Entry & { readonly category: Id }`) is one record.
    const objects = type.isIntersection() && type.types.every(part => part.flags & F.Object && !checker.isArrayType(part)
      && !checker.isTupleType(part) && !part.getCallSignatures().length && !part.getConstructSignatures().length
      && !checker.getIndexInfosOfType(part).length);
    if (!(type.flags & F.Object) && !objects || checker.isArrayType(type) || checker.isTupleType(type)
        || type.getCallSignatures().length || type.getConstructSignatures().length
        || checker.getIndexInfosOfType(type).length) return undefined;
    // The library's mapped types over a program type (`Partial<Limits>`, `Pick<T, 'a'>`) are
    // records of the properties they map.
    const mapped = ['Partial', 'Required', 'Readonly', 'Pick', 'Omit'].includes(type.aliasSymbol?.name)
      && type.aliasSymbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))
      && type.aliasTypeArguments?.[0] && !(type.aliasTypeArguments[0].aliasSymbol ?? type.aliasTypeArguments[0].symbol)
        ?.declarations?.some(decl => isDefaultLibrary(decl.getSourceFile()));
    const declarations = mapped ? [] : (type.aliasSymbol ?? type.symbol)?.declarations ?? [];
    if (declarations.some(decl => isDefaultLibrary(decl.getSourceFile())
        || ts.isClassDeclaration(decl) || ts.isClassExpression(decl))) return undefined;
    const properties = checker.getPropertiesOfType(type);
    if (!properties.length) return undefined;
    const pending = { name: undefined };
    recordsByType.set(type, undefined);
    pendingRecords.set(type, pending);
    try {
      return buildRecord(type, pending, properties);
    } finally {
      pendingRecords.delete(type);
    }
  }
  function buildRecord(type, pending, properties) {
    const fields = [];
    // A mapped type of function values (`Record<'a' | 'b', F>`) is a table of `fn` pointers (a
    // dictionary), not a record.
    const tableOfFunctions = ts.getObjectFlags(type) & ts.ObjectFlags.Mapped;
    for (const property of properties) {
      const key = property.declarations?.[0]?.name;
      const symbol = key && ts.isComputedPropertyName(key) && symbolField(key.expression);
      if (property.flags & ts.SymbolFlags.Accessor || property.flags & ts.SymbolFlags.Method && tableOfFunctions
          || !symbol && !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(property.name)) {
        recordsByType.delete(type);
        return undefined;
      }
      let field = ownedType(checker.getTypeOfSymbol(property));
      if (field && property.flags & ts.SymbolFlags.Optional && !definedOf(field) && !nullishOf(field)) field = optionalOf(field);
      // A function-valued field (or a method member) holds an owned function value.
      if (field && !tableOfFunctions) field = toFunc(field);
      if (!field || field === 'bytes' || field === 'dataview' || hasFn(field)) {
        recordsByType.delete(type);
        return undefined;
      }
      const alias = symbol && fields.find(previous => previous.name === symbol);
      if (alias) {
        if (alias.type !== field || definedOf(field)) fail(key, 'aliases of one Symbol.for key need the same required field type');
        continue;
      }
      fields.push({ name: symbol || property.name, type: field });
    }
    const shape = JSON.stringify(fields.map(f => [f.name, f.type]).sort());
    // A recursive record names itself in its shape, so it is its own record.
    let record = pending.name ? undefined : recordsByShape.get(shape);
    if (!record) {
      record = { name: pending.name ?? recordName(type), fields };
      recordsByShape.set(shape, record);
      recordList.push(record);
    }
    if (recursiveRecords.has(record.name)) shareRecord(record.name);
    pending.name = record.name;
    const result = 'record<' + record.name + '>';
    recordsByType.set(type, result);
    return result;
  }

  const settledTypes = new Map();
  const settledRecords = new Map();
  const libraryResult = (type, name) => type.symbol?.name === name
    && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()));

  // PromiseRejectedResult.reason is declared as any. Carry the original error or
  // primitive in the runtime error handle without changing unrelated any properties.
  function settledRecord(fulfilled) {
    const [arg] = checker.getTypeArguments(fulfilled);
    const value = arg.flags & (ts.TypeFlags.Never | ts.TypeFlags.Void | ts.TypeFlags.Undefined) ? 'void' : ownedType(arg);
    if (!value || hasFn(value) || value.includes('promise<')) return undefined;
    // T | null and T | undefined share the same Rust type. Keep their result
    // records distinct so a tuple with both retains each slot's empty value.
    const key = definedOf(value) && arg.isUnion() && arg.types.some(part => part.flags & ts.TypeFlags.Null)
      ? 'nullable:' + value : value;
    if (settledRecords.has(key)) return settledRecords.get(key);
    let name = 'PromiseSettledResult';
    for (let n = 2; recordNames.has(name); n++) name = 'PromiseSettledResult' + n;
    recordNames.add(name);
    // The status distinguishes rejection from fulfillment with an empty value.
    // Reuse the existing option instead of adding an extra layer around it.
    const field = definedOf(value) || nullishOf(value) ? value : optionalOf(value === 'void' ? 'unit' : value);
    recordList.push({ name, fields: [{ name: 'status', type: 'text' },
      { name: 'value', type: field }, { name: 'reason', type: optionalOf('error') }] });
    unionRecordNames.add(name);
    const record = 'record<' + name + '>';
    settledRecords.set(key, record);
    settledTypes.set(record, value);
    return record;
  }

  function settledVariant(type) {
    return libraryResult(type, 'PromiseRejectedResult') || (type.isUnion() ? type.types : [type])
      .every(part => libraryResult(part, 'PromiseFulfilledResult'));
  }

  // A discriminated union of object types flattened into one record: fields every variant
  // has keep their type; variant-only fields are optional. Records never change, so the
  // checker's narrowing of the union proves when a variant field is present.
  function unionRecordType(union, members) {
    const fulfilled = members.filter(member => libraryResult(member, 'PromiseFulfilledResult'));
    if (fulfilled.length && fulfilled.length === members.length - 1
        && members.some(member => libraryResult(member, 'PromiseRejectedResult'))) {
      const possible = fulfilled.filter(member => !(checker.getTypeArguments(member)[0].flags & ts.TypeFlags.Never));
      const records = new Set((possible.length ? possible : fulfilled).map(settledRecord));
      return records.size === 1 ? [...records][0] : undefined;
    }
    const key = union.aliasSymbol ?? union;
    if (recordsByType.has(key)) return recordsByType.get(key);
    recordsByType.set(key, undefined);
    // A property every member has with a literal type: a string, number or boolean (`ok: true`).
    const discriminant = checker.getPropertiesOfType(members[0]).find(property => members.every(member => {
      const own = checker.getPropertyOfType(member, property.name);
      return own && checker.getTypeOfSymbol(own).flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral
        | ts.TypeFlags.BooleanLiteral) && !(own.flags & ts.SymbolFlags.Optional);
    }));
    if (!discriminant) return undefined;
    const fields = new Map();
    for (const member of members) {
      if (member.getCallSignatures().length || checker.getIndexInfosOfType(member).length) return undefined;
      for (const property of checker.getPropertiesOfType(member)) {
        if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)
            || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(property.name)) return undefined;
        const type = valueType(checker.getTypeOfSymbol(property));
        if (!type || type === 'bytes' || type === 'dataview' || hasFn(type)) return undefined;
        const defined = definedOf(type) ?? type;
        const known = fields.get(property.name);
        if (known && known.defined !== defined) return undefined;
        fields.set(property.name, { defined, optional: Boolean(known?.optional) || type !== defined
          || Boolean(property.flags & ts.SymbolFlags.Optional), count: (known?.count ?? 0) + 1 });
      }
    }
    const list = [...fields].map(([name, field]) => ({ name,
      type: field.optional || field.count < members.length ? optionalOf(field.defined) : field.defined }));
    if (list.some(field => !field.type)) return undefined;
    const source = union.aliasSymbol?.name ?? 'Union';
    let base = source.replace(/[^A-Za-z0-9]/gu, '');
    base = /^[A-Za-z]/u.test(base) ? base[0].toUpperCase() + base.slice(1) : 'Union' + base;
    let name = base;
    for (let n = 2; recordNames.has(name); n++) name = base + n;
    recordNames.add(name);
    recordList.push({ name, fields: list });
    unionRecordNames.add(name);
    const result = 'record<' + name + '>';
    recordsByType.set(key, result);
    return result;
  }

  // A tuple of different element types (`[string, number]`) is a record with fields `_0`, `_1`,
  // ...: fixed length, every element required, read by literal index or destructuring.
  const tupleRecords = new Set();
  function tupleRecord(type) {
    const { elementFlags, hasRestElement } = type.target;
    if (hasRestElement || elementFlags.some(flag => !(flag & ts.ElementFlags.Required))) return undefined;
    const fields = [];
    for (const [index, element] of checker.getTypeArguments(type).entries()) {
      const field = ownedType(element);
      if (!field || field === 'bytes' || field === 'dataview' || hasFn(field)) return undefined;
      fields.push({ name: '_' + index, type: field });
    }
    return tupleFromFields(fields);
  }
  function tupleFromFields(fields) {
    if (!fields.length) return undefined;
    const shape = JSON.stringify(['tuple', ...fields.map(field => field.type)]);
    let record = recordsByShape.get(shape);
    if (!record) {
      let name = 'Tuple' + fields.length;
      // (A record name is alphanumeric: `Tuple2N2` for the second pair shape.)
      for (let n = 2; recordNames.has(name); n++) name = 'Tuple' + fields.length + 'N' + n;
      recordNames.add(name);
      record = { name, fields };
      recordsByShape.set(shape, record);
      recordList.push(record);
      tupleRecords.add(name);
    }
    return 'record<' + record.name + '>';
  }
  const tupleOf = type => tupleRecords.has(recordOf(type)) ? recordFields(type) : undefined;

  function recordFields(type) {
    const name = recordOf(type);
    return name && recordList.find(record => record.name === name).fields;
  }

  // Interface calls can precede the class-to-interface conversions that tell us
  // a property needs a live lookup. Finalize those fields once all uses are known.
  const liveProperties = new Set();
  const propertyReads = new Map();
  const propertyValues = new Map();
  function recordRead(field, input) {
    const read = { kind: 'field', input, name: field.name };
    if (funcOf(field.type)) {
      if (!propertyReads.has(field)) propertyReads.set(field, []);
      propertyReads.get(field).push(read);
    }
    return read;
  }
  function recordLiteral(type, fields, own = () => TRUE) {
    if (recordFields(type).some(field => mayBeUndefined(field.type))) {
      const name = recordOf(type);
      if (!recordCreations.has(name)) recordCreations.set(name, []);
      recordCreations.get(name).push({ fields, own });
    }
    recordFields(type).forEach((field, index) => {
      if (!funcOf(field.type)) return;
      if (!propertyValues.has(field)) propertyValues.set(field, []);
      propertyValues.get(field).push({ fields, index });
    });
    return { kind: 'recordliteral', type, fields };
  }
  function propertyGetter(type, value) {
    return { kind: 'func', type: `func<${type}>`, value: { kind: 'closure', type: `fn<${type}>`,
      params: [], body: [{ kind: 'return', value }] } };
  }
  function finalizeProperties() {
    for (const field of liveProperties) {
      for (const read of propertyReads.get(field) ?? []) {
        const callee = { ...read };
        delete read.input;
        delete read.name;
        Object.assign(read, { kind: 'callfunc', callee, args: [] });
      }
      for (const { fields, index } of propertyValues.get(field) ?? []) {
        const value = fields[index];
        if (value.kind === 'liveproperty') {
          fields[index] = propertyGetter(field.type, value.read);
        } else {
          // Ordinary literals evaluate their function once, at construction.
          const name = '__tsr_property_value' + chainCount++;
          fields[index] = { kind: 'bind', name, value, then: propertyGetter(field.type, { kind: 'variable', name }) };
        }
      }
      field.type = `func<${field.type}>`;
    }
  }

  // Missing fields and explicit `undefined`. A record field that may be empty is one Rust
  // `Option`, so a missing field and a field holding `undefined` are the same value, while an
  // object spread tells them apart (it copies an explicit `undefined` and skips a missing
  // field). Whether a field may be missing, or hold an explicit `undefined`, depends on the code
  // that creates the record and on that code's options (with exactOptionalPropertyTypes off, an
  // optional field accepts `undefined`), and records are structural, so a value crosses modules
  // and packages freely. The facts are therefore collected for each record field from every
  // record the program creates, and a spread of an optional field is decided when lowering
  // ends. Only a field observed to have both states needs a separate presence bit.
  const presence = new Map();
  const spreadSites = [];
  const recordCreations = new Map();
  const ownTests = [];
  const ownBits = new Map();
  const insertionRanks = new WeakMap();
  const initialRank = { kind: 'literal', type: 'f64', value: '0' };
  const absentRank = { kind: 'literal', type: 'f64', value: '-1' };
  const presenceKey = (type, field) => recordOf(type) + '.' + field;
  const mayBeUndefined = type => type === 'undefined' || Boolean(definedOf(type) || nullishOf(type));
  function presenceBit(name, field) {
    const key = name + '.' + field;
    if (!ownBits.has(key)) {
      const record = recordList.find(r => r.name === name);
      let bit = 'tsrOwn' + record.fields.length;
      while (record.fields.some(f => f.name === bit)) bit += 'X';
      const shared = sharedRecords.get(name);
      record.fields.push({ name: bit, type: shared ? 'f64' : 'bool' });
      if (shared) {
        const ir = fieldIrName(shared, bit);
        shared.fields.push({ ir, type: 'f64' });
        shared.members.get(field).presence = ir;
        bit = ir;
      }
      ownBits.set(key, { name, field, bit });
    }
    return ownBits.get(key).bit;
  }
  function ownField(type, field, input) {
    if (!mayBeUndefined(field.type)) return TRUE;
    const test = { kind: 'isundefined', value: recordRead(field, input), negate: true };
    if (sharedRecords.has(recordOf(type))) insertionRanks.set(test, {});
    ownTests.push({ type, field, input, test });
    return test;
  }
  function finalizePresence() {
    // Copying a spread can in turn require a bit from its source. Visit
    // newly added tests and bits until every creation supplies its flags.
    let index = 0;
    const resolved = new Set();
    while (index < ownTests.length || resolved.size < ownBits.size) {
      while (index < ownTests.length) {
        const { type, field, input, test } = ownTests[index++];
        const facts = presence.get(presenceKey(type, field.name))?.facts;
        if (!facts?.has('undefined')) continue;
        const name = recordOf(type);
        const bit = facts.has('missing') && presenceBit(name, field.name);
        const rank = insertionRanks.get(test);
        if (rank) Object.assign(rank, { kind: 'load', target: { kind: 'field', object: input, field: bit } });
        const read = !bit ? TRUE : rank
          ? { kind: 'binary', op: '>=', left: rank, right: initialRank } : { kind: 'field', input, name: bit };
        for (const key of Object.keys(test)) delete test[key];
        Object.assign(test, read);
      }
      for (const flag of ownBits.values()) {
        if (resolved.has(flag)) continue;
        resolved.add(flag);
        for (const creation of recordCreations.get(flag.name) ?? []) {
          const own = creation.own(flag.field);
          // A rank below zero means absent. Keys in the original literal
          // tie at zero and use source order. Later insertions sort last.
          if (!sharedRecords.has(flag.name)) creation.fields.push(own);
          else if (insertionRanks.has(own)) creation.fields.push(insertionRanks.get(own));
          else creation.fields.push(own === TRUE ? initialRank : own === FALSE ? absentRank
            : { kind: 'conditional', test: own, yes: initialRank, no: absentRank });
        }
      }
    }
  }
  function notePresence(key, origin) {
    if (!presence.has(key)) presence.set(key, { facts: new Set(), edges: new Set() });
    const entry = presence.get(key);
    for (const fact of origin.facts) entry.facts.add(fact);
    for (const edge of origin.edges) entry.edges.add(edge);
  }
  const joinOrigins = (...origins) => ({ facts: [...new Set(origins.flatMap(origin => origin.facts))],
    edges: [...new Set(origins.flatMap(origin => origin.edges))] });
  function decideSpreads() {
    for (let changed = true; changed;) {
      changed = false;
      for (const entry of presence.values()) {
        for (const edge of entry.edges) {
          const other = presence.get(edge);
          for (const fact of other?.facts ?? []) {
            if (entry.facts.has(fact)) continue;
            entry.facts.add(fact);
            changed = true;
          }
        }
      }
    }
    for (const { key, node, fallback, read, input, field, target } of spreadSites) {
      const facts = presence.get(key)?.facts ?? new Set();
      if (!facts.has('undefined')) continue;
      const copied = coerce(read, target, node);
      const result = facts.has('missing') ? { kind: 'conditional',
        test: ownField(input.type, field, input.ir), yes: copied, no: fallback.right } : copied;
      for (const name of Object.keys(fallback)) delete fallback[name];
      Object.assign(fallback, result);
    }
  }

  // Whether `valueType` gives owned bytes (`typed<u8>`, `typed<view>`) for a Uint8Array or
  // DataView: results, record fields and other values that keep them.
  let ownedBytes = false;
  function borrowedType(type) {
    const saved = ownedBytes;
    ownedBytes = false;
    try {
      return valueType(type);
    } finally {
      ownedBytes = saved;
    }
  }
  function ownedType(type) {
    const saved = ownedBytes;
    ownedBytes = true;
    try {
      return valueType(type);
    } finally {
      ownedBytes = saved;
    }
  }

  // The compiler type of a checked TypeScript type, or undefined when it has none. A collection
  // of a kind the program shares is a handle to it.
  function valueType(type) {
    const plain = plainValueType(type);
    // A Uint8Array parameter (borrowed bytes) of a program that shares them is a handle too.
    const kind = plain === 'bytes' ? 'typed<u8>' : plain;
    return kind && sharedCollections.has(kind) ? classType(sharedCollections.get(kind)) : plain;
  }

  function plainValueType(type) {
    const F = ts.TypeFlags;
    if (type.flags & F.TypeParameter) {
      if (type.isThisType) {
        const constraint = checker.getBaseConstraintOfType(type);
        return constraint && constraint !== type ? valueType(constraint) : undefined;
      }
      return typeSubst.get(type);
    }
    if (dynamic.isDynamic(type)) return DYN;
    const handle = interop.valueType(type) ?? host.valueType(type);
    if (handle) return handle;
    const promised = promises.valueType(type);
    if (promised !== undefined) return promised || undefined;
    const iterator = generators.valueType(type);
    if (iterator !== undefined) return iterator || undefined;
    const instance = classInstance(type);
    if (instance) return classType(instance);
    if (type.isIntersection()) {
      // `T & {}` (NonNullable<T>) of an instantiated type parameter.
      const parameters = type.types.filter(part => part.flags & F.TypeParameter);
      const rest = type.types.filter(part => !(part.flags & F.TypeParameter));
      if (parameters.length === 1 && rest.every(part => part.flags & F.Object && !checker.getPropertiesOfType(part).length
          && !checker.getIndexInfosOfType(part).length && !part.getCallSignatures().length)) {
        const value = typeSubst.get(parameters[0]);
        return value && (definedOf(value) ?? value);
      }
      // A branded primitive (`number & { readonly [brand]: 'twips' }`): the object part exists
      // only for the checker, so at run time the value is the primitive itself.
      const primitives = type.types.filter(part => part.flags & (F.NumberLike | F.StringLike | F.BooleanLike));
      const brands = type.types.filter(part => !primitives.includes(part));
      if (primitives.length && brands.every(part => part.flags & F.Object && !part.getCallSignatures().length
          && !part.getConstructSignatures().length && !checker.getIndexInfosOfType(part).length
          && checker.getPropertiesOfType(part).every(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))))) {
        const values = new Set(primitives.map(part => part.flags & F.BooleanLike ? 'bool' : valueType(part)));
        const [only] = values;
        return values.size === 1 && only ? only : undefined;
      }
      if (type.types.every(part => part.flags & F.Object)) return recordType(type);
      return undefined;
    }
    if (type.flags & (F.Number | F.NumberLiteral) && !(type.flags & F.EnumLiteral)) return 'f64';
    if (type.flags & (F.Boolean | F.BooleanLiteral)) return 'bool';
    if (type.flags & (F.String | F.StringLiteral)) return 'text';
    if (checker.isTupleType(type)) {
      // `as const` arrays are readonly tuples; a homogeneous one is an array.
      const items = checker.getTypeArguments(type);
      const elements = new Set(items.map(ownedType));
      // A literal Promise.reject has type Promise<never>. It can occupy any
      // settled result slot because it never supplies a fulfilled value.
      if (elements.size === 2 && [...elements].every(item => settledTypes.has(item))) {
        const possible = items.filter(item => !(item.aliasTypeArguments?.[0]?.flags & F.Never));
        if (possible.length) {
          const values = new Set(possible.map(ownedType));
          if (values.size === 1) return arrayOf(ownedType(possible[0]));
        }
      }
      const [element] = elements;
      if (elements.size === 1 && element && element !== 'bytes' && element !== 'dataview') {
        return arrayOf(element);
      }
      return tupleRecord(type);
    }
    if (checker.isArrayType(type) || type.symbol?.name === 'ArrayLike' && type.symbol.declarations?.every(
      decl => isDefaultLibrary(decl.getSourceFile()))) {
      const element = ownedType(checker.getTypeArguments(type)[0]);
      return element && element !== 'bytes' && element !== 'dataview' ? arrayOf(element) : undefined;
    }
    if (WEAK_TYPES.has(type.symbol?.name) && type.symbol.declarations?.every(
      decl => isDefaultLibrary(decl.getSourceFile()))) {
      // Keys and targets are symbols or objects with identity: class instances and records (records used
      // so are shared objects, see `findSharedRecords`); `object` keys a map or set by any of
      // them. Held values cannot be collections, whose copies would betray JavaScript's
      // sharing; map values can when they are readonly all the way down, so neither the map
      // nor a reader can change them and a copy is indistinguishable from the shared value.
      const kind = WEAK_TYPES.get(type.symbol.name);
      const [keyType, valueTypeArgument] = checker.getTypeArguments(type);
      const owned = value => value && !['bytes', 'dataview', 'void'].includes(value) && !hasFn(value);
      const plain = value => owned(value) && !isCollection(definedOf(value) ?? value);
      if (kind === 'finreg') {
        const held = keyType && ownedType(keyType);
        return plain(held) ? `finreg<${held}>` : undefined;
      }
      const anyObject = keyType && keyType.flags & ts.TypeFlags.NonPrimitive && kind !== 'weakref';
      const key = anyObject ? 'object' : keyType && valueType(keyType);
      if (!anyObject && key !== 'symbol' && !classOf(key) && !(recordOf(key) && !tupleRecords.has(recordOf(key)))) return undefined;
      if (kind !== 'weakmap') return `${kind}<${key}>`;
      const value = valueTypeArgument && ownedType(valueTypeArgument);
      return plain(value) || owned(value) && deeplyReadonly(valueTypeArgument) ? `weakmap<${key};${value}>` : undefined;
    }
    if (COLLECTIONS.has(type.symbol?.name) && type.symbol.declarations?.every(
      decl => isDefaultLibrary(decl.getSourceFile()))) {
      // Keys compare with SameValueZero; object keys (reference identity) are unsupported.
      const [keyType, valueTypeArgument] = checker.getTypeArguments(type);
      const key = keyType && valueType(keyType);
      if (!collectionKeys.has(key)) return undefined;
      if (type.symbol.name.endsWith('Set')) return `set<${key}>`;
      const value = valueTypeArgument && ownedType(valueTypeArgument);
      return value && value !== 'bytes' && value !== 'dataview' && !hasFn(value) ? `map<${key},${value}>` : undefined;
    }
    if (type.isUnion()) {
      // `T | null` and `T | undefined` are both optional; a type with both empty values is
      // `nullish<T>`, which tells them apart.
      if (type.types.some(part => part.flags & F.Null) && type.types.some(part => part.flags & F.Undefined)) {
        const defined = checker.getNonNullableType(type);
        const inner = !(defined.flags & F.Never) && valueType(defined);
        return inner && !definedOf(inner) && !['bytes', 'dataview'].includes(inner) && !hasFn(inner) ? `nullish<${inner}>` : undefined;
      }
      let defined = type.types.filter(part => !(part.flags & (F.Undefined | F.Null)));
      const empty = defined.length !== type.types.length;
      // `ArrayBuffer | Uint8Array`: compiled code only makes Uint8Arrays (an ArrayBuffer value has
      // no lowering), so the value is the Uint8Array and `instanceof` tests fold.
      const libraryType = (part, name) => part.symbol?.name === name
        && part.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()));
      if (defined.some(part => libraryType(part, 'Uint8Array')) && defined.some(part => libraryType(part, 'ArrayBuffer'))) {
        defined = defined.filter(part => !libraryType(part, 'ArrayBuffer'));
      }
      // `Uint8Array | Uint8ClampedArray`: likewise compiled code only makes Uint8Arrays (a
      // Uint8ClampedArray has no lowering), so the value is the Uint8Array.
      if (defined.some(part => libraryType(part, 'Uint8Array')) && defined.some(part => libraryType(part, 'Uint8ClampedArray'))) {
        defined = defined.filter(part => !libraryType(part, 'Uint8ClampedArray'));
      }
      const instances = defined.map(part => classInstance(part) ?? unionRecordMembers.get(part.symbol));
      if (defined.length > 1 && instances.every(Boolean)) {
        // Classes of one hierarchy share its handle type.
        if (new Set(instances.map(info => info.root)).size !== 1) return undefined;
        const handle = classType(instances[0]);
        return !empty ? handle : optionalOf(handle);
      }
      // Keep the promise handle intact until a read actually awaits it.
      if (defined.length > 1 && defined.some(promises.isPromiseType)) {
        const pending = defined.filter(promises.isPromiseType);
        const classes = instances.filter(Boolean);
        if (pending.length !== 1 || classes.length !== defined.length - 1
            || new Set(classes.map(info => info.root)).size !== 1) return undefined;
        const promise = promises.valueType(pending[0]);
        if (!promise) return undefined;
        const union = unionType([promise, classType(classes[0])]);
        return !empty ? union : optionalOf(union);
      }
      if (defined.length > 1 && defined.every(part => part.flags & F.Object && !checker.isArrayType(part)
          && !checker.isTupleType(part) && !libraryType(part, 'Uint8Array') && host.valueType(part) !== 'host<buffer>')) {
        const record = unionRecordType(type, defined);
        if (!record) return undefined;
        return !empty ? record : optionalOf(record);
      }
      // `boolean` is the union `true | false`.
      // (A `Uint8Array` member is the union's own bytes.)
      const types = new Set(defined.map(part => part.flags & F.BooleanLiteral ? 'bool' : valueType(part))
        .map(member => heldMember(member)));
      // A union of numbers, strings and booleans (`number | string`) is an enum.
      // Also with one array member (`string | readonly string[]`) or typed array member
      // (`'' | Uint8Array`): `Array.isArray` and `typeof` tell it apart from the primitives.
      // Or with one class (`LiteElement | string`): `typeof` and `instanceof` tell it apart.
      if (types.size > 1 && [...types].every(member => UNION_ORDER.includes(member) || heldObject(member))) {
        const union = unionType([...types]);
        if (!unionOf(union)) return undefined;
        // As with a class member, wrapping an object in a primitive union
        // must keep its identity across copies and subsequent narrowing.
        const record = recordOf(unionObject(union));
        if (record) {
          if (tupleRecords.has(record) || unionRecordNames.has(record)) return undefined;
          shareRecord(record);
        }
        return defined.length === type.types.length ? union : optionalOf(union);
      }
      if (types.size !== 1) return undefined;
      const [only] = types;
      if (!only || !empty) return only;
      // An optional Uint8Array is owned (an optional collection parameter is passed by value).
      if (only === 'bytes') return optionalOf('typed<u8>');
      return definedOf(only) || only === 'dataview' ? undefined : optionalOf(only);
    }
    const indexes = checker.getIndexInfosOfType(type);
    if (symbolIndex(type, indexes)) {
      const value = ownedType(indexes[0].type);
      return value && value !== 'bytes' && value !== 'dataview' && !hasFn(value) ? `map<symbol,${value}>` : undefined;
    }
    if (type.flags & F.Object && indexes.length === 1 && indexes[0].keyType.flags & (F.String | F.Number)
        && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length) {
      // `Record<string, T>` and `{ [key: string]: T }`: a string-keyed dictionary. A numeric key
      // (`Record<number, T>`) is the property name JavaScript converts it to (ToString).
      const value = toFunc(ownedType(indexes[0].type));
      // A match's `groups`: a group that did not take part is `undefined` (the declared
      // `string` notwithstanding).
      const declaration = type.symbol?.declarations?.[0];
      if (value === 'text' && declaration && ts.isTypeLiteralNode(declaration) && ts.isPropertySignature(declaration.parent)
          && declaration.parent.name.getText() === 'groups' && isDefaultLibrary(declaration.getSourceFile())) {
        return 'dict<optionaltext>';
      }
      return value && value !== 'bytes' && value !== 'dataview' ? `dict<${value}>` : undefined;
    }
    if (['RegExpExecArray', 'RegExpMatchArray'].includes(type.symbol?.name ?? type.aliasSymbol?.name)
        && (type.symbol ?? type.aliasSymbol).declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
      return 'match';
    }
    const bytes = type.symbol?.name;
    // An `ArrayBuffer` is its bytes: owned bytes where a value keeps it, a borrowed read-only
    // view as a parameter. Views over it share them (see `newTyped` and `new DataView`).
    if (bytes === 'ArrayBuffer' && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
      return ownedBytes ? 'typed<u8>' : 'bytes';
    }
    if ((bytes === 'Uint8Array' || bytes === 'DataView' || TYPED_ARRAYS.has(bytes)) && type.symbol.declarations?.every(
      decl => isDefaultLibrary(decl.getSourceFile()))) {
      // A Uint8Array or DataView a value owns (a result, a record field) is owned bytes; a
      // parameter borrows a read-only view.
      if (bytes === 'DataView') return ownedBytes ? 'typed<view>' : 'dataview';
      if (bytes === 'Uint8Array' && !ownedBytes) return 'bytes';
      return `typed<${TYPED_ARRAYS.get(bytes)}>`;
    }
    if (type.flags & F.BigIntLike) return 'bigint';
    if (type.flags & F.ESSymbolLike) return 'symbol';
    // A Date is an object with identity and a mutable time value: a shared handle.
    if (bytes === 'Date' && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) return 'date';
    // A RegExp is an object with identity and a mutable lastIndex: a shared handle.
    if (bytes === 'RegExp' && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) return 'regexp';
    // Always `undefined` (a parameter only ever given `undefined`): Rust's `()`.
    if (type.flags === F.Undefined) return 'unit';
    // Always `null` (a field only ever holding `null`): also `()`, read as `null`.
    if (type.flags === F.Null) return 'nullunit';
    if (type.flags & F.Object && type.getCallSignatures().length && !type.getConstructSignatures().length
        && !checker.getPropertiesOfType(type).length && !indexes.length) {
      return functionType(type);
    }
    return recordType(type) ?? literalKeyedRecord(type);
  }

  // `Record<K, V>` (also `Readonly<...>`) keyed by a union of string literals whose names or
  // values a struct cannot hold (`'SHA-1'`, function values): a dictionary in which every key of
  // the union is present.
  function literalKeyedRecord(type) {
    if (!(type.flags & ts.TypeFlags.Object) || !(ts.getObjectFlags(type) & ts.ObjectFlags.Mapped)
        || type.getCallSignatures().length || checker.getIndexInfosOfType(type).length) return undefined;
    const properties = checker.getPropertiesOfType(type);
    if (!properties.length || properties.some(property => property.flags
        & (ts.SymbolFlags.Optional | ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))) return undefined;
    const values = new Set(properties.map(property => ownedType(checker.getTypeOfSymbol(property))));
    const [value] = values;
    if (values.size !== 1 || !value || value === 'bytes' || value === 'dataview') return undefined;
    return `dict<${value}>`;
  }

  // For an open index signature, a non-optional checked type proves presence only
  // when unchecked reads would otherwise include undefined. A literal-keyed record
  // always has each required key, independently of that option.
  function presentRead(node, receiver, read) {
    const type = checker.getNonNullableType(typeAt(receiver));
    if (checker.getIndexInfosOfType(type).length) {
      if (!optionsAt(node).noUncheckedIndexedAccess) return read;
      // TypeScript can retain a write's narrowing even after delete. Keep the
      // runtime presence check where the operation explicitly handles undefined.
      let use = node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      if (ts.isBinaryExpression(parent)) {
        const op = parent.operatorToken.kind;
        if (op === K.QuestionQuestionToken && parent.left === use) return read;
        if ((strictEquality.has(op) || op === K.EqualsEqualsToken || op === K.ExclamationEqualsToken)
            && isUndefined(parent.left === use ? parent.right : parent.left)) return read;
      }
      if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
          && ['String', 'Boolean'].includes(parent.expression.text) && builtin(parent.expression)) return read;
      if (ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent)
          || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
          || parent.condition === use
          || parent.expression === use && (parent.questionDotToken || ts.isIfStatement(parent)
            || ts.isWhileStatement(parent) || ts.isDoStatement(parent))) return read;
      return narrowRead(read, node);
    }
    const defined = definedOf(read.type);
    if (!defined || read.type === dictOf(valueType(type) ?? '')
        || mayBeEmpty(checker.getTypeAtLocation(node))) return read;
    return { type: defined, ir: { kind: 'unwrap', value: read.ir } };
  }

  // The compiled class whose instances have this type.
  // Whether `a` and `b` are one handle type: a record shared under a union root and the root's
  // class type (or optionals of them).
  function sameHandle(a, b) {
    const handle = type => {
      const shared = sharedRecordOf(type);
      const info = shared && sharedRecords.get(shared);
      if (info?.unionBase) return { handle: classType(info), optional: Boolean(definedOf(type)) };
      const inner = definedOf(type) ?? type;
      return classOf(inner) ? { handle: inner, optional: inner !== type } : undefined;
    };
    const [x, y] = [handle(a), handle(b)];
    return Boolean(x && y && x.handle === y.handle && x.optional === y.optional
      && (sharedRecordOf(a) || sharedRecordOf(b)));
  }

  function classInstance(type) {
    if (!(type.flags & ts.TypeFlags.Object) || !type.symbol || !(type.symbol.flags & ts.SymbolFlags.Class)
        || type.getConstructSignatures().length) return undefined;
    const info = classOfType(type);
    return info?.root ? info : undefined;
  }

  // Convert a lowered value to `target` where TypeScript allows it: a defined value into an
  // optional, or `undefined` into an optional.
  function coerce(value, target, node) {
    if (value.type === target) return value.ir;
    // A record in a union with classes is an object of the union's handle type (see
    // `shareUnionRecords`), so the union and the record are the same value.
    if (sameHandle(value.type, target)) return value.ir;
    if (target === DYN) return dynamic.box(value, node).ir;
    // An optional property holding a dynamic value (`meta?: unknown`).
    if (definedOf(target) === DYN && value.type !== 'undefined') return { kind: 'some', value: coerce(value, DYN, node) };
    if (value.type === DYN) return dynamic.unbox(value, target, node).ir;
    // `JSON.stringify` of a dynamic value used as the string TypeScript types it as (an
    // `undefined` result panics).
    if (value.type === 'optionaltext' && target === 'text' && node && isJsonText(node)) return { kind: 'unwrap', value: value.ir };
    const ownedFn = funcOf(target) ? target : funcOf(definedOf(target)) ? definedOf(target) : undefined;
    if (ownedFn && definedOf(target) && definedOf(value.type) === fnFromFunc(ownedFn)
        && value.ir.kind === 'conditional') {
      const arm = ir => ir.kind === 'undefined' ? { ...ir, type: target }
        : ir.kind === 'some' ? { ...ir, value: ownedFunction({ type: definedOf(value.type), ir: ir.value }, ownedFn, node) }
        : coerce({ type: value.type, ir }, target, node);
      return { ...value.ir, yes: arm(value.ir.yes), no: arm(value.ir.no) };
    }
    if (ownedFn && value.type === fnFromFunc(ownedFn)) {
      // A closure or module function becomes an owned function value.
      const made = ownedFunction(value, ownedFn, node);
      return ownedFn === target ? made : { kind: 'some', value: made };
    }
    if (fnOf(target) && fnFromFunc(value.type) === target) {
      // An owned function value lent to a function-typed parameter for the call.
      return { kind: 'lend', value: value.ir };
    }
    if (fnOf(definedOf(target)) && funcOf(definedOf(value.type)) && fnFromFunc(definedOf(value.type)) === definedOf(target)) {
      return { kind: 'lend', value: value.ir };
    }
    if (fnOf(definedOf(target)) && fnFromFunc(value.type) === definedOf(target)) {
      return { kind: 'some', value: { kind: 'lend', value: value.ir } };
    }
    // A call that never returns has every type (Rust's `!`).
    if (value.type === 'never') return { kind: 'diverge', value: value.ir, type: target };
    // The strings of a global `match` of a static program, where a match is expected.
    if (value.type === arrayOf('text') && target === 'match') return { kind: 'matchlist', input: value.ir };
    if (value.type === optionalOf(arrayOf('text')) && target === optionalOf('match')) {
      return { kind: 'matchlist', input: value.ir, optional: true };
    }
    // A collection becomes a new shared handle holding it. The value is fresh or moved here
    // (a value read from elsewhere would be a copy of a collection JavaScript shares).
    const sharing = sharedCollectionOf(definedOf(target) ?? target);
    if (sharing?.sharedCollection === 'typed<u8>' && value.type === 'bytes') {
      // A view (`bytes.subarray(1)`) shares its bytes: a new handle holding a copy reads the same
      // when nothing writes those bytes while both are in use (see src/aliases.mjs).
      const valueNode = node && (ts.isShorthandPropertyAssignment(node) ? node.name : ts.isPropertyAssignment(node) ? node.initializer : node);
      if (!valueNode || !ts.isExpression(valueNode) || !aliasesOf().copyExact(valueNode)) {
        fail(node, 'a Uint8Array view of bytes the program shares and writes is unsupported; pass a copy (slice) instead');
      }
      const made = { kind: 'objnew', class: sharing.name, fields: [{ kind: 'typednew', type: 'typed<u8>', source: value.ir }] };
      return definedOf(target) ? { kind: 'some', value: made } : made;
    }
    if (sharing && (value.type === sharing.sharedCollection || definedOf(value.type) === sharing.sharedCollection)) {
      if (sharedRead(value)) {
        failShared(node, shareableKind(value.type), 'storing an array, dictionary, Map or Set read from a field into another value would share it in JavaScript; copy it explicitly (for example [...x])');
      }
      if (definedOf(value.type)) {
        if (!definedOf(target)) fail(node, `expected ${target}, got ${value.type}`);
        const name = '__tsr_chain' + chainCount++;
        return { kind: 'optionalchain', input: value.ir, name,
          then: { kind: 'objnew', class: sharing.name, fields: [{ kind: 'variable', name }] } };
      }
      if (value.ir?.kind === 'variable' && node) {
        let at = node;
        while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent) || ts.isSatisfiesExpression(at.parent)) at = at.parent;
        // A returned local (declared by the function, not captured) is used no more: it moves
        // into the handle.
        const declaration = ts.isIdentifier(stripAssertions(node)) && checker.getSymbolAtLocation(stripAssertions(node))?.valueDeclaration;
        const local = declaration && ts.isVariableDeclaration(declaration) && currentFunction && !closureStack.length
          && declaration.pos >= currentFunction.pos && declaration.end <= currentFunction.end;
        value = ts.isReturnStatement(at.parent) && local
          ? { type: value.type, ir: { kind: 'move', name: value.ir.name } } : owned(value, node);
      }
      const made = { kind: 'objnew', class: sharing.name, fields: [value.ir] };
      return definedOf(target) ? { kind: 'some', value: made } : made;
    }
    if (classOf(value.type) && recordOf(target)) return methodRecord(value, target, node);
    const adopted = promises.coerce(value, target, node);
    if (adopted) return adopted;
    const iterated = generators.fromArray(value, target, node);
    if (iterated) return iterated;
    if (yieldedOf(target) && classOf(value.type)) {
      const iterator = classIterator(value, node, true);
      if (iterator?.type === target) return iterator.ir;
    }
    const union = unionAt(target);
    if (value.type === 'bytes' && union?.members.includes('typed<u8>')) {
      // The union owns its byte member. Apply the same sharing check as
      // storing the borrowed window directly in an owned Uint8Array.
      value = { type: 'typed<u8>', ir: coerce(value, 'typed<u8>', node) };
    }
    if (union && union.members.includes(value.type)) {
      // A member flowing into a union (or an optional or nullable union). The union owns an
      // array member: a local moves in at its last use (JavaScript would share it).
      if ((elementOf(value.type) || typedOf(value.type)) && node) value = owned(value, node);
      value = { type: union.type, ir: { kind: 'union', op: 'wrap', value: value.ir, type: union.type } };
      if (value.type === target) return value.ir;
    } else if (union && unionOf(definedOf(value.type)) === undefined && union.members.includes(definedOf(value.type))) {
      // An optional member into an optional union: wrap the defined value.
      const name = '__tsr_chain' + chainCount++;
      value = { type: optionalOf(union.type), ir: { kind: 'optionalchain', input: value.ir, name,
        then: { kind: 'union', op: 'wrap', value: { kind: 'variable', name }, type: union.type } } };
      if (value.type === target) return value.ir;
    }
    // Rewrap each possible member, keeping undefined. A narrower target is
    // valid only for a package assertion proved by flow analysis.
    const from = unionAt(value.type);
    if (union && from && nullishOf(target) && from.type !== union.type
        && from.members.every(member => union.members.includes(member))) {
      // Repack only the defined member. Keep the two layers for null and
      // undefined independent, even when the source already carries both.
      if (nullishOf(value.type)) {
        const name = '__tsr_chain' + chainCount++;
        const held = { kind: 'variable', name };
        const inner = { type: optionalOf(from.type), ir: { kind: 'unwrap', value: held } };
        return { kind: 'bind', name, value: value.ir, then: { kind: 'conditional',
          test: { kind: 'isundefined', value: held, negate: false },
          yes: { kind: 'undefined', type: target },
          no: { kind: 'some', value: coerce(inner, optionalOf(union.type), node) } } };
      }
      const type = definedOf(value.type) ? optionalOf(union.type) : union.type;
      return toNullish({ type, ir: coerce(value, type, node) }, target, node);
    }
    if (union && from && !nullishOf(value.type) && !nullishOf(target) && from.type !== union.type
        && (definedOf(target) || !definedOf(value.type))) {
      const wider = from.members.every(member => union.members.includes(member));
      const narrower = !wider && node && ts.isAsExpression(node) && originOf(node.getSourceFile(), node.getStart())
        && union.members.every(member => from.members.includes(member));
      if (!wider && !narrower) fail(node, `expected ${target}, got ${value.type}`);
      const possible = wider ? from.members : union.members;
      const name = '__tsr_chain' + chainCount++;
      const held = { kind: 'variable', name };
      const wrap = member => ({ kind: 'union', op: 'wrap', type: union.type,
        value: { kind: 'union', op: 'get', value: held, type: member } });
      const repacked = possible.slice(0, -1).reduceRight((rest, member) => ({ kind: 'conditional',
        test: { kind: 'union', op: 'is', value: held, type: member }, yes: wrap(member), no: rest }), wrap(possible.at(-1)));
      const input = definedOf(value.type) ? value.ir : { kind: 'some', value: value.ir };
      const ir = { kind: 'optionalchain', input, name, then: repacked };
      return definedOf(target) ? ir : { kind: 'unwrap', value: ir };
    }
    if (unionAt(value.type) && !union) return unionNarrowed(value, target, node);
    if (target === 'unit' && value.type === 'undefined' && !value.null) return UNIT;
    // An optional `undefined` (a field `x?: undefined`) read as `undefined`: its only value.
    if (target === 'unit' && definedOf(value.type) === 'unit' && ['variable', 'field', 'get'].includes(value.ir?.kind)) return UNIT;
    if (target === 'nullunit' && value.type === 'undefined' && value.null) return UNIT;
    if (value.type === 'unit') value = { type: 'undefined', ir: null };
    if (value.type === 'nullunit') value = { type: 'undefined', ir: null, null: true };
    if (nullishOf(target)) return toNullish(value, target, node);
    // Owned bytes lend a read-only view (a Uint8Array, or the DataView over its buffer).
    if (target === 'bytes' && value.type === 'typed<u8>') return { kind: 'byteview', input: value.ir };
    if (target === 'dataview' && (value.type === 'typed<u8>' || value.type === 'typed<view>')) {
      return { kind: 'dataview', input: { kind: 'byteview', input: value.ir } };
    }
    if (value.type === 'undefined' && definedOf(target)) return { kind: 'undefined', type: target };
    if (definedOf(target) === value.type) return { kind: 'some', value: value.ir };
    // A borrowed view stored as owned bytes is copied, which is exact when nothing writes the
    // bytes it views (see src/aliases.mjs).
    const valueNode = node && (ts.isShorthandPropertyAssignment(node) ? node.name : ts.isPropertyAssignment(node) ? node.initializer : node);
    if (value.type === 'bytes' && (target === 'typed<u8>' || definedOf(target) === 'typed<u8>') && valueNode && ts.isExpression(valueNode)) {
      if (!aliasesOf().copyExact(valueNode)) {
        fail(node, 'storing this Uint8Array view copies its bytes, but the program may write them (or the bytes it views) while both are in use, which JavaScript would show through both; store a copy (slice) instead');
      }
      const copy = { kind: 'typednew', type: 'typed<u8>', source: value.ir };
      return target === 'typed<u8>' ? copy : { kind: 'some', value: copy };
    }
    const widened = widenedArray(value, target, node);
    if (widened) return widened;
    // A value set into an optional `T | null | undefined` (`x?: T | null`): it is set.
    if (nullishOf(definedOf(target) ?? '')) return { kind: 'some', value: toNullish(value, definedOf(target), node) };
    fail(node, `expected ${target}, got ${value.type === 'undefined' ? 'undefined' : value.type}`
      + uncheckedHint(node, definedOf(value.type) === target));
  }

  // An array of `T` where an array of optional `T` is expected (`readonly (string | undefined)[]`
  // given a `string[]`): a converted copy, exact only when nothing else holds the array (a
  // literal or a call result), or when it is module data (which never changes) given as the
  // default of a parameter (which the function cannot change).
  function widenedArray(value, target, node) {
    const element = elementOf(value.type);
    const wanted = elementOf(target);
    if (!element || !wanted || definedOf(wanted) !== element || tupleOf(value.type) || !node) return undefined;
    const bare = stripAssertions(node);
    const fresh = ts.isArrayLiteralExpression(bare)
      || ts.isCallExpression(bare) && ts.isIdentifier(stripParens(bare.expression)) && funcs.has(targetSymbol(stripParens(bare.expression)));
    if (!fresh && !(dataRoot(node) && readOnlyTarget(node))) return undefined;
    const name = '__tsr_widened' + chainCount++;
    return { kind: 'arraycallback', op: 'map', input: value.ir,
      callback: { type: wanted, element: name, body: [{ kind: 'return', value: { kind: 'some', value: { kind: 'variable', name } } }] } };
  }

  // Whether the value at `node` is a parameter's default: a parameter with a default is never
  // changed in place (only parameters without one are lent mutably).
  function readOnlyTarget(node) {
    let at = node;
    while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent) || ts.isSatisfiesExpression(at.parent)) at = at.parent;
    const parent = at.parent;
    if (ts.isParameter(parent) && parent.initializer === at) return true;
    return false;
  }

  // A falsy value of `value` (`undefined`, `''`, `0`, NaN or `false`) as `target`, a union or
  // an optional union holding it. A union value is re-wrapped by the member it holds; members
  // that are never falsy (an array, a typed array, a Date) cannot occur.
  function falsyValue(value, target, node) {
    const members = unionAt(value.type) && !nullishOf(value.type) ? unionAt(value.type).members : undefined;
    if (!members) return coerce(value, target, node);
    const held = definedOf(value.type) ? { kind: 'unwrap', value: value.ir } : value.ir;
    const falsy = members.filter(member => ['f64', 'bool', 'text'].includes(member));
    if (!falsy.length) return coerce({ type: 'undefined', ir: null }, target, node);
    const as = member => coerce({ type: member, ir: { kind: 'union', op: 'get', value: held, type: member } }, target, node);
    const ir = falsy.slice(0, -1).reduceRight((rest, member) => ({ kind: 'conditional',
      test: { kind: 'union', op: 'is', value: held, type: member }, yes: as(member), no: rest }), as(falsy.at(-1)));
    if (!definedOf(value.type)) return ir;
    return { kind: 'conditional', test: { kind: 'isundefined', value: value.ir, negate: false },
      yes: coerce({ type: 'undefined', ir: null }, target, node), no: ir };
  }

  // The compiler options of the unit `node` belongs to.
  function optionsAt(node) {
    return units ? units.optionsOf(node.getSourceFile()) : program.getCompilerOptions();
  }

  // Why a value the checker types as defined may be `undefined` here: with
  // noUncheckedIndexedAccess off, an element or key read is typed without `undefined`, but the
  // compiled read keeps JavaScript's `undefined` for a missing element.
  function uncheckedHint(node, optionalOfExpected) {
    return optionalOfExpected && !optionsAt(node).noUncheckedIndexedAccess
      ? ' (an element or key read may be undefined at run time; noUncheckedIndexedAccess is off, so its checked type excludes undefined: check it, or use ?? or !)'
      : '';
  }

  const UNIT = { kind: 'literal', type: 'unit', value: 'undefined' };
  // A value flowing into `T | null | undefined`. An optional `T | null` or `T | undefined`
  // keeps the empty value its checked type names.
  function toNullish(value, target, node) {
    const inner = nullishOf(target);
    if (value.type === 'undefined') {
      return value.null ? { kind: 'some', value: { kind: 'undefined', type: optionalOf(inner) } } : { kind: 'undefined', type: target };
    }
    if (value.type === inner) return { kind: 'some', value: { kind: 'some', value: value.ir } };
    if (value.type === optionalOf(inner)) {
      const declared = checker.getTypeAtLocation(node);
      const parts = declared.isUnion() ? declared.types : [declared];
      if (parts.some(part => part.flags & ts.TypeFlags.Null) && !parts.some(part => part.flags & ts.TypeFlags.Undefined)) {
        return { kind: 'some', value: value.ir };
      }
      return { kind: 'nullish', op: 'fromundefined', value: value.ir };
    }
    fail(node, `expected ${target}, got ${value.type}`);
  }
  // The primitive union of a union, optional union or nullable union type.
  function unionAt(type) {
    const core = nullishOf(type) ?? definedOf(type) ?? type;
    const members = unionOf(core);
    return members ? { type: core, members } : undefined;
  }
  // A union (or optional union) value as the narrower `target` TypeScript proved it has: a member
  // (`get`, which panics on another member), or an optional member.
  function unionNarrowed(value, target, node) {
    const union = unionAt(value.type);
    if (!union || nullishOf(value.type)) fail(node, `expected ${target}, got ${value.type}`);
    const get = ir => ({ kind: 'union', op: 'get', value: ir, type: definedOf(target) ?? target });
    if (unionOf(value.type) && union.members.includes(target)) return get(value.ir);
    if (definedOf(value.type) && union.members.includes(target)) return get({ kind: 'unwrap', value: value.ir });
    if (definedOf(value.type) && target === union.type) return { kind: 'unwrap', value: value.ir };
    if (definedOf(value.type) && union.members.includes(definedOf(target))) {
      const name = '__tsr_chain' + chainCount++;
      return { kind: 'optionalchain', input: value.ir, name, then: get({ kind: 'variable', name }) };
    }
    fail(node, `narrowing ${value.type} to ${target} is unsupported`);
  }
  // A primitive union read where TypeScript narrowed its type (`typeof u === 'number'`).
  function narrowUnion(value, node) {
    if (!unionAt(value.type) || nullishOf(value.type)) return value;
    const at = checker.getTypeAtLocation(node);
    let narrowed = valueType(at);
    if (!narrowed && unionArray(unionAt(value.type).type) && (checker.isArrayType(at)
        || at.isIntersection() && at.types.some(part => checker.isArrayType(part)))) {
      // `Array.isArray` narrows `string | readonly T[]` to `any[]` (a readonly array is not an
      // `any[]`): the value is the union's array member.
      narrowed = unionArray(unionAt(value.type).type);
    } else if (!narrowed && at.isIntersection()) {
      // `Array.isArray` narrows `readonly T[]` to `readonly T[] & any[]`: the member it names.
      const members = new Set(at.types.map(part => part.flags & ts.TypeFlags.Any ? undefined : valueType(part))
        .filter(member => unionAt(value.type).members.includes(member)));
      if (members.size === 1) [narrowed] = members;
    }
    // A Uint8Array read narrowed from a union is its bytes member.
    if (narrowed === 'bytes' && unionAt(value.type).members.includes('typed<u8>')) narrowed = 'typed<u8>';
    if (!narrowed || narrowed === value.type || unionAt(narrowed)) return value;
    return { type: narrowed, ir: unionNarrowed(value, narrowed, node) };
  }
  // A `T | null | undefined` value read where TypeScript narrowed its type: the narrower value.
  function narrowNullish(value, node) {
    const inner = nullishOf(value.type);
    if (!inner) return value;
    const declared = checker.getTypeAtLocation(node);
    const narrowed = valueType(declared);
    if (narrowed === inner || unionOf(inner)?.includes(heldMember(narrowed))) {
      const present = { type: inner, ir: { kind: 'unwrap', value: { kind: 'unwrap', value: value.ir } } };
      return narrowed === inner ? present : narrowUnion(present, node);
    }
    if (narrowed === optionalOf(inner)) {
      const parts = declared.isUnion() ? declared.types : [declared];
      return parts.some(part => part.flags & ts.TypeFlags.Undefined)
        ? { type: narrowed, ir: { kind: 'nullish', op: 'flatten', value: value.ir } }
        : { type: narrowed, ir: { kind: 'unwrap', value: value.ir } };
    }
    return value;
  }
  // A test of the defined value of a `T | null | undefined` (false when it is empty).
  function nullishTest(value, test) {
    const name = '__tsr_chain' + chainCount++;
    const then = test({ type: optionalOf(nullishOf(value.type)), ir: { kind: 'variable', name } });
    return { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name, then }, right: FALSE };
  }

  // An array local placed into a value (record field, array element, pushed item) moves there.
  // That is only invisible to the program if the local is never used again, and the move is
  // not repeated by a loop the local outlives. A borrowed parameter cannot be given away.
  function owned(value, node, symbol) {
    // A field read is a copy: exact when nothing changes or compares what it may be.
    if (sharedRead(value) && exactCopy(value, node)) return value;
    if (sharedRead(value)) {
      failShared(node, shareableKind(value.type), 'storing an array, dictionary, Map or Set read from a field into another value would share it in JavaScript; copy it explicitly (for example [...x])');
    }
    if (value.ir?.kind !== 'variable' || !isCollection(value.type) && value.type !== 'bytes') return value;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    symbol ??= checker.getSymbolAtLocation(node);
    const inlined = inlinedParams.has(symbol);
    if (value.type === 'bytes') {
      // A borrowed Uint8Array parameter kept by a value owns a copy of its bytes: unobservable
      // only when every caller passes fresh bytes, which the call sites check (as for arrays).
      const declaration = symbol?.valueDeclaration;
      if (inlined || !declaration || !ts.isParameter(declaration) || declaration.parent !== currentFunction) return value;
      if (changingParams.has(symbol)) failShared(node, shareableKind(value.type), 'a parameter the function changes cannot be stored in a value (JavaScript would share it)');
      const index = currentFunction.parameters.indexOf(declaration);
      if (!escaping.has(currentFunction)) escaping.set(currentFunction, new Set());
      escaping.get(currentFunction).add(index);
      return { type: 'typed<u8>', ir: { kind: 'copy', name: value.ir.name } };
    }
    if (aliases.has(symbol)) failShared(node, shareableKind(value.type), 'an alias of an array cannot be stored or returned (JavaScript would share it); use the original');
    if (fieldCopies.has(symbol)) {
      fail(node, 'a collection destructured from an object whose fields change cannot be stored (JavaScript would share it); read the field');
    }
    // Shared module data never changes, so the emitter copies it instead.
    if (symbols.get(canonical(symbol))?.data) return value;
    // A value borrowed from a Map or Set being iterated: collections inside collections never
    // change in place, so a copy is indistinguishable from the shared value.
    if (loopBorrowed.has(symbol)) return { type: value.type, ir: { kind: 'copy', name: value.ir.name } };
    const declaration = symbol?.valueDeclaration;
    if (!inlined && declaration && ts.isParameter(declaration) && changingParams.has(symbol)) {
      failShared(node, shareableKind(value.type), 'a parameter the function changes cannot be stored in a value (JavaScript would share it)');
    }
    if (!inlined && declaration && ts.isParameter(declaration) && declaration.parent === currentFunction) {
      // A borrowed parameter copied into a value: unobservable only when every caller passes a
      // fresh value or module data, which the call sites check once all bodies are lowered.
      const index = currentFunction.parameters.indexOf(declaration);
      if (!escaping.has(currentFunction)) escaping.set(currentFunction, new Set());
      escaping.get(currentFunction).add(index);
      return { type: value.type, ir: { kind: 'copy', name: value.ir.name } };
    }
    if (!declaration || (!inlined && ts.isParameter(declaration))) {
      fail(node, 'a borrowed array parameter cannot be stored in a value; build a local array');
    }
    const closure = closureStack.at(-1);
    if (closure && !(declaration.pos >= closure.pos && declaration.end <= closure.end)) {
      failShared(node, shareableKind(value.type), 'a closure cannot move a captured array or dictionary into a value');
    }
    if (closureRegions.some(region => node.pos >= region.start && node.pos <= region.end && region.reads.has(symbol))) {
      failShared(node, shareableKind(value.type), 'an array captured by a closure cannot be moved into a value while the closure can still be called');
    }
    let later = false;
    (function scan(child) {
      if (later) return;
      const referenced = ts.isShorthandPropertyAssignment(child.parent) && child.parent.name === child
        ? checker.getShorthandAssignmentValueSymbol(child.parent) : checker.getSymbolAtLocation(child);
      if (ts.isIdentifier(child) && child.pos > node.pos && referenced === symbol) later = true;
      else ts.forEachChild(child, scan);
    })(currentFunction);
    // Typed arrays whose bytes nothing writes (src/aliases.mjs) are stored as a copy where
    // a move would be seen: reading the copy and the local gives the same bytes sharing would.
    const copies = () => definedOf(value.type) === undefined && exactCopy(value, node);
    const copy = () => copyOf(value, node);
    if (later) {
      if (copies()) return copy();
      failShared(node, shareableKind(value.type), 'an array stored in a value cannot be used afterwards (JavaScript would share it)');
    }
    for (let parent = node.parent; parent && parent !== currentFunction; parent = parent.parent) {
      if (ts.isIterationStatement(parent, false) && !(declaration.pos >= parent.pos && declaration.end <= parent.end)) {
        if (copies()) return copy();
        failShared(node, shareableKind(value.type), 'an array declared outside a loop cannot be stored in a value inside it');
      }
    }
    return { type: value.type, ir: { kind: 'move', name: value.ir.name } };
  }

  // Module data: object and array literals of literals, other module constants and
  // arithmetic. Lowered to a lazily built shared static; never calls or other effects.
  function stripAssertions(node) {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
        || ts.isTypeAssertionExpression(node)) node = node.expression;
    return node;
  }
  // A constant of a record, array or dictionary type, whatever builds it (for example a call).
  function isComposite(declaration) {
    const initializer = declaration.initializer && stripAssertions(declaration.initializer);
    if (!initializer || !(ts.isCallExpression(initializer) || ts.isAwaitExpression(initializer))) return false;
    const type = valueType(checker.getTypeAtLocation(declaration.name));
    return Boolean(type && (recordOf(definedOf(type) ?? type) || isCollection(definedOf(type) ?? type)));
  }
  // Whether a top-level statement only computes with its own locals, module constants and
  // functions of the compiled modules and pure built-ins, and only changes its own locals and
  // module constants: then running it at compile time leaves nothing else to observe.
  function fillsModuleData(statement, ownerClass = undefined) {
    const pure = new Set(['Math', 'Number', 'String', 'Boolean', 'BigInt', 'Array', 'NaN', 'Infinity', 'undefined',
      'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'Map', 'Set', ...TYPED_ARRAYS.keys()]);
    if (asyncStatements.has(statement)) pure.add('Promise');
    const project = new Set(modules.keys());
    const moduleLevel = declaration => declaration && project.has(declaration.getSourceFile())
      && (ts.isFunctionDeclaration(declaration) && ts.isSourceFile(declaration.parent)
        || ts.isVariableDeclaration(declaration) && ts.isSourceFile(declaration.parent.parent?.parent)
          && (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const);
    const kind = identifier => {
      let symbol = checker.getSymbolAtLocation(identifier);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (declaration && declaration.pos >= statement.pos && declaration.end <= statement.end
          && declaration.getSourceFile() === statement.getSourceFile()) return 'own';
      if (ownerClass && declaration === ownerClass) return 'class';
      if (moduleLevel(declaration)) return ts.isFunctionDeclaration(declaration) ? 'function' : 'constant';
      return builtin(identifier) && pure.has(identifier.text) ? 'builtin' : 'other';
    };
    let ok = true;
    (function scan(node) {
      if (!ok) return;
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        if (kind(node) === 'other') ok = false;
      }
      const target = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand
          : ts.isDeleteExpression(node) ? node.expression : undefined;
      if (target) {
        let root = target;
        while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isParenthesizedExpression(root)
            || ts.isNonNullExpression(root)) root = root.expression;
        const ownClass = ownerClass && (root.kind === K.ThisKeyword || ts.isIdentifier(root) && kind(root) === 'class');
        if (!ownClass && (!ts.isIdentifier(root) || !['own', 'constant'].includes(kind(root)))) ok = false;
        if ((ownClass || ts.isIdentifier(root) && kind(root) === 'constant') && root === stripParens(target)) ok = false;
      }
      ts.forEachChild(node, scan);
    })(statement);
    return ok;
  }

  // A read of module state inside a function: a copy of its scalar value, or of one element or
  // the length of a typed array (the whole array is never copied out, as JavaScript shares it).
  // TypeScript's narrowing of the binding is not trusted: any call may change it.
  function stateRead(node, binding) {
    let function_ = node.parent;
    while (function_ && !ts.isFunctionLike(function_)) function_ = function_.parent;
    if (!function_) fail(node, 'module initializers cannot read mutable module state');
    usedData.add(binding);
    const ir = { kind: 'load', target: { kind: 'static', name: binding.irName } };
    if (isCollection(binding.type) && !numericTyped(binding.type)) {
      staleCheck(node, binding);
      // While a statement awaits, other code (another async call) may change the state.
      const context = readContext(node);
      let awaits = false;
      (function scan(child) {
        if (ts.isAwaitExpression(child) || ts.isForOfStatement(child) && child.awaitModifier) awaits = true;
        if (!ts.isFunctionLike(child)) ts.forEachChild(child, scan);
      })(context);
      const consumed = ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node
        && ['length', 'size'].includes(node.parent.name.text);
      if (awaits && !consumed) {
        fail(node, `reading module state ${binding.key} copies it, but the surrounding statement awaits, and other code may change it meanwhile (JavaScript would share it); read it in a separate statement`);
      }
    }
    if (numericTyped(binding.type)) {
      let use = node;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      const fits = ts.isElementAccessExpression(parent) && parent.expression === use
        || ts.isPropertyAccessExpression(parent) && parent.expression === use && parent.name.text === 'length';
      if (!fits) fail(node, 'a typed array in mutable module state can only be read by element or length (JavaScript shares it)');
    }
    // A read TypeScript narrows to a defined collection (after `x ??= new Set()`): its value,
    // asserted present as a non-null assertion would be.
    if (isCollection(definedOf(binding.type) ?? nullishOf(binding.type) ?? '')) {
      const checked = checker.getTypeAtLocation(node);
      const parts = checked.isUnion() ? checked.types : [checked];
      if (!parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void))) {
        if (nullishOf(binding.type)) return { type: nullishOf(binding.type), ir: { kind: 'unwrap', value: { kind: 'unwrap', value: ir } } };
        return { type: definedOf(binding.type), ir: { kind: 'unwrap', value: ir } };
      }
    }
    return { type: binding.type, ir };
  }

  // Writes of mutable module state: `x = v`, `x op= v`, `x++`, and `table[i] = v` of a typed
  // array. The value is evaluated before the write takes the lock.
  function stateUpdate(update, locals) {
    const stateOf = node => {
      node = stripParens(node);
      if (!ts.isIdentifier(node) || locals.has(checker.getSymbolAtLocation(node))) return undefined;
      const binding = symbols.get(targetSymbol(node));
      if (!binding?.state) return undefined;
      usedData.add(binding);
      return binding;
    };
    if ((ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken)) {
      const binding = stateOf(update.operand);
      if (!binding) return undefined;
      if (binding.type !== 'f64') fail(update.operand, 'update requires numeric module state');
      const target = { kind: 'static', name: binding.irName };
      return [{ kind: 'store', target, value: { kind: 'binary', op: update.operator === K.PlusPlusToken ? '+' : '-',
        left: { kind: 'load', target }, right: { kind: 'literal', type: 'f64', value: '1' } } }];
    }
    // A RegExp in module state is a shared handle: a call changes the object, not the state.
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression)
        && stateOf(update.expression.expression) && stateOf(update.expression.expression).type !== 'regexp') {
      const binding = stateOf(update.expression.expression);
      if (!q(update.expression) && isCollection(binding.type) && !numericTyped(binding.type)) return stateMutation(update, binding, locals);
      // A method call on an object held by module state changes the object, not the state.
      if (!handleOf(binding.type)) fail(update, `changing module state in place with ${update.expression.name.text} is unsupported`);
    }
    if (!ts.isBinaryExpression(update) || !assignment.has(update.operatorToken.kind)) return undefined;
    const left = stripParens(update.left);
    const op = assignment.get(update.operatorToken.kind);
    if ((ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) && !q(left) && stateOf(left.expression)
        && dictOf(stateOf(left.expression).type)) {
      // `cache[key] = value` of a dictionary in module state.
      const binding = stateOf(left.expression);
      if (op !== '=') fail(left, 'compound assignment to a key of module state is unsupported; compute the value first');
      const key = ts.isPropertyAccessExpression(left)
        ? { type: 'text', ir: { kind: 'textliteral', units: Array.from(left.name.text, char => char.charCodeAt(0)) } }
        : expression(left.argumentExpression, locals);
      if (key.type !== 'text') fail(left, 'dictionary keys must be strings');
      const value = coerce(owned(expression(update.right, locals), update.right), dictOf(binding.type), update.right);
      return [{ kind: 'expr', value: { kind: 'mutate', target: { kind: 'static', name: binding.irName }, op: 'dictset', args: [key.ir, value] } }];
    }
    if (ts.isElementAccessExpression(left) && !q(left)) {
      const binding = stateOf(left.expression);
      if (!binding) return undefined;
      if (!numericTyped(binding.type)) fail(left, 'element writes of module state need a typed array (or a dictionary)');
      if (op !== '=') fail(left, 'compound assignment to an element of module state is unsupported; compute the value first');
      const index = expression(left.argumentExpression, locals);
      const value = expression(update.right, locals);
      if (index.type !== 'f64' || value.type !== 'f64') fail(left, 'typed array writes need a numeric index and value');
      return [{ kind: 'expr', value: { kind: 'mutate', target: { kind: 'static', name: binding.irName }, op: 'typedset',
        args: [index.ir, value.ir] } }];
    }
    const binding = stateOf(left);
    if (!binding) return undefined;
    if (numericTyped(binding.type)) fail(left, 'a typed array constant cannot be reassigned');
    const constant = (binding.declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    if (isCollection(definedOf(binding.type) ?? binding.type) && constant) fail(left, 'a collection constant cannot be reassigned');
    if (isCollection(definedOf(binding.type) ?? binding.type) && op !== '=') fail(left, 'unsupported compound assignment of module state');
    const target = { kind: 'static', name: binding.irName };
    const value = owned(expression(update.right, locals), update.right);
    if (op === '=') return [{ kind: 'store', target, value: coerce(value, binding.type, update.right) }];
    const read = { kind: 'load', target };
    if (op === '+=' && binding.type === 'text') {
      return [{ kind: 'store', target, value: { kind: 'textconcat', left: read, right: toText(value, update.right) } }];
    }
    if (binding.type !== 'f64' || value.type !== 'f64') fail(update.right, 'arithmetic assignment requires numbers (or += on a string)');
    return [{ kind: 'store', target, value: { kind: 'binary', op: op.slice(0, -1), left: read, right: value.ir } }];
  }

  // `events.push(x)`, `cache.set(k, v)`, `seen.add(v)`, `.delete(k)`, `.clear()` of a module
  // state collection: one locked change, its arguments evaluated first.
  function stateMutation(update, binding, locals) {
    const op = update.expression.name.text;
    const type = binding.type;
    const key = keyOf(type);
    const value = mapOf(type)?.[1];
    const args = update.arguments;
    if (args.some(ts.isSpreadElement)) fail(update, 'spread arguments are unsupported');
    const target = { kind: 'static', name: binding.irName };
    if (op === 'push' && elementOf(type)) {
      if (!args.length) return [];
      const items = args.map(arg => coerce(owned(expression(arg, locals), arg), elementOf(type), arg));
      return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'push', args: items } }];
    }
    if (!['set', 'add', 'delete', 'clear'].includes(op) || !key) fail(update, `changing module state in place with ${op} is unsupported`);
    const arity = { set: 2, add: 1, delete: 1, clear: 0 }[op];
    if (args.length !== arity || op === 'set' && !value || op === 'add' && value) fail(update, `unsupported ${value ? 'Map' : 'Set'}.${op} call`);
    const lowered = op === 'set'
      ? [coerce(expression(args[0], locals), key, args[0]), coerce(owned(expression(args[1], locals), args[1]), value, args[1])]
      : args.map(arg => coerce(expression(arg, locals), key, arg));
    return [{ kind: 'expr', value: { kind: 'mutate', target, op, args: lowered } }];
  }

  // Mutable module state: a module-level `let`, or a typed array constant that functions write
  // into. It lowers to a static cell; each read copies a scalar (or one element) out under a
  // brief lock and each write stores under one, with every operand evaluated first, so no lock is
  // held across a call or across another access to the same state.
  function stateBinding(declaration, module, index, publicBinding) {
    if (!ts.isIdentifier(declaration.name)) fail(declaration, 'module-level let requires a simple name');
    const constant = (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    // An exported `const` holding an object exports the object (its handle never changes).
    const exportedObject = publicBinding && constant && handleOf(ownedType(checker.getTypeAtLocation(declaration.name)) ?? '');
    if (publicBinding && !exportedObject) fail(declaration, 'exporting mutable module state (a live binding) is unsupported');
    const initializer = declaration.initializer && stripAssertions(declaration.initializer);
    if (initializer && (isEncoder(initializer) || isDecoder(initializer))) {
      fail(declaration, 'module state holding a TextEncoder or TextDecoder is unsupported');
    }
    let type = ownedType(checker.getTypeAtLocation(declaration.name));
    // A function value in module state (`let current: (x: number) => number = double`) is an
    // owned function value (shared, immutable), replaced as a whole.
    if (type && hasFn(type) && (fnOf(type) || fnOf(definedOf(type)) || fnOf(nullishOf(type)))) {
      type = toFunc(type) ?? fail(declaration, 'a function in module state needs an owned signature');
    }
    // A `let` holding a whole collection (`let names: Set<string> | undefined`, set by `??=` or
    // assignment) is state like a scalar: reads copy it, checked like reads of a collection field.
    if (!type || ['bytes', 'dataview'].includes(type) || hasFn(type) && !(funcOf(type) || funcOf(definedOf(type)) || funcOf(nullishOf(type)))
        || typedOf(type) === 'view'
        || isCollection(definedOf(type) ?? type) && !numericTyped(type) && !(constant ? stateCollection(declaration)
          : !numericTyped(definedOf(type) ?? type) && !['bytes', 'dataview'].includes(definedOf(type) ?? type))) {
      fail(declaration, 'unsupported module state type: ' + typeName(checker.getTypeAtLocation(declaration.name)));
    }
    if (!initializer && !definedOf(type)) fail(declaration, 'module state without an initializer must admit undefined');
    const name = moduleBindingName(declaration.name);
    return { declaration, name, module, exported: Boolean(exportedObject && module === source), data: true, state: true, type, key: name,
      irName: module === source ? name : joinName('__tsr_m' + index, name) };
  }

  // A module-level `const` array, Map, Set or dictionary that function code changes in place
  // (`const events: string[] = []` that functions push to, a Map cache): JavaScript shares
  // the one object, so it is module state (a static cell) like a typed array that functions
  // write into. Its changes take the lock once each, with operands evaluated first; reads copy
  // it out (or read it in place under the lock), checked like reads of a collection field.
  function stateCollection(declaration) {
    const initializer = declaration.initializer && stripAssertions(declaration.initializer);
    if (!initializer || !(ts.isArrayLiteralExpression(initializer) || ts.isObjectLiteralExpression(initializer)
        || isCollectionConstructor(initializer))) return false;
    const type = ownedType(checker.getTypeAtLocation(declaration.name));
    return Boolean(type && (elementOf(type) || mapOf(type) || setOf(type) || dictOf(type)) && !hasFn(type));
  }
  // The module state collection an identifier names, if any.
  function stateCollectionAt(node) {
    node = stripParens(node);
    if (!ts.isIdentifier(node)) return undefined;
    const binding = symbols.get(targetSymbol(node));
    return binding?.state && isCollection(binding.type) && !numericTyped(binding.type) ? binding : undefined;
  }

  // `const LOCAL = table.TABLE` or `const LOCAL = OTHER` of a composite type: another name for data.
  function isDataReference(declaration) {
    const node = declaration.initializer && stripAssertions(declaration.initializer);
    if (!node || !(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) && !node.questionDotToken)) return false;
    const type = ownedType(checker.getTypeAtLocation(declaration.name));
    return Boolean(type && (recordOf(definedOf(type) ?? type) || isCollection(definedOf(type) ?? type)
      || sharedCollectionOf(definedOf(type) ?? type) || type === 'date'));
  }
  function isDataInitializer(node) {
    node = node && stripAssertions(node);
    return Boolean(node) && (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)
      || isCollectionConstructor(node) || isTypedConstructor(node) || isClassConstructor(node) || isWeakConstructor(node)
      || ts.isNewExpression(node) && isDateGlobal(node.expression) && node.arguments?.length
      || wellKnownSymbol(node)
      // `Symbol()` runs once, when the module loads: one identity for every use.
      || ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Symbol' && builtin(node.expression)
      // `Symbol.for(key)`: the registered symbol, the same whenever it is made.
      || ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Symbol'
        && node.expression.name.text === 'for' && builtin(node.expression.expression));
  }
  // `new WeakMap()`, `new WeakSet()`, `new WeakRef(target)`, `new FinalizationRegistry(cleanup)`:
  // made once, when the module loads.
  function isWeakConstructor(node) {
    return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && WEAK_TYPES.has(node.expression.text)
      && builtin(node.expression);
  }
  // `new Uint8Array(...)` and the other owned typed arrays.
  function isTypedConstructor(node) {
    return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && TYPED_ARRAYS.has(node.expression.text)
      && builtin(node.expression);
  }
  // `new C(...)` of a class of the compiled modules.
  function isClassConstructor(node) {
    if (!ts.isNewExpression(node) || !(ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))) return false;
    const declaration = checker.getSymbolAtLocation(ts.isIdentifier(node.expression) ? node.expression : node.expression.name)
      ?.declarations?.[0];
    return Boolean(declaration) && (ts.isClassDeclaration(declaration)
      || ts.isVariableDeclaration(declaration) && Boolean(classExpressionOf(declaration)))
      && modules.has(declaration.getSourceFile());
  }
  // `new Map(...)` / `new Set(...)` of the built-in constructors.
  function isCollectionConstructor(node) {
    return ts.isNewExpression(node) && ts.isIdentifier(node.expression)
      && (node.expression.text === 'Map' || node.expression.text === 'Set') && builtin(node.expression);
  }
  const moduleDateConstructors = new WeakSet();
  const isDateGlobal = target => ts.isIdentifier(target) && target.text === 'Date' && builtin(target);

  function validateData(node) {
    node = stripAssertions(node);
    if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword || node.kind === K.NullKeyword || ts.isIdentifier(node)
        || isRegexLiteral(node)) return;
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken) return validateData(node.operand);
    if (ts.isBinaryExpression(node) && (arithmetic.has(node.operatorToken.kind) || bitwise.has(node.operatorToken.kind)
        || node.operatorToken.kind === K.AsteriskAsteriskToken)) {
      validateData(node.left);
      return validateData(node.right);
    }
    if (ts.isPropertyAccessExpression(node) && !q(node)) return validateData(node.expression);
    if (ts.isArrayLiteralExpression(node)) return node.elements.forEach(validateData);
    if (ts.isTemplateExpression(node)) return node.templateSpans.forEach(span => validateData(span.expression));
    if (ts.isSpreadElement(node)) return validateData(node.expression);
    if (isFunctionValue(node)) return;
    // Explicit inputs use the same runtime calendar and parser as function bodies.
    // The zero-argument constructor and Date.now() would read the clock on first use.
    if (ts.isNewExpression(node) && isDateGlobal(node.expression) && node.arguments?.length) {
      // A call may return an object already mutated by the callee. Only a
      // reference to an earlier module binding needs its pre-mutation snapshot.
      const source = stripAssertions(node.arguments[0]);
      if (ts.isIdentifier(source) || ts.isPropertyAccessExpression(source)) moduleDateConstructors.add(node);
      return node.arguments.forEach(validateData);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && isDateGlobal(node.expression.expression) && ['UTC', 'parse'].includes(node.expression.name.text)) {
      return node.arguments.forEach(validateData);
    }
    if (isCollectionConstructor(node) || isTypedConstructor(node) || isWeakConstructor(node)) {
      return (node.arguments ?? []).forEach(validateData);
    }
    // Compiled functions cannot reach mutable module state or I/O, so calling one while
    // building data is unobservable apart from when a panic would surface.
    if (ts.isCallExpression(node) && !q(node) && ts.isIdentifier(node.expression)) {
      return node.arguments.forEach(validateData);
    }
    // `Array.from(...)` and `new Array(n).fill(v)` build fresh arrays.
    if (ts.isCallExpression(node) && !q(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && (ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Array'
          && builtin(node.expression.expression) && node.expression.name.text === 'from'
          || node.expression.name.text === 'fill' && ts.isNewExpression(stripParens(node.expression.expression)))) {
      return node.arguments.forEach(validateData);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Array' && builtin(node.expression)) {
      return (node.arguments ?? []).forEach(validateData);
    }
    // `Symbol.for(key)` only reads and fills the global symbol registry.
    if (ts.isCallExpression(node) && !q(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Symbol'
        && builtin(node.expression.expression) && node.expression.name.text === 'for') {
      return node.arguments.forEach(validateData);
    }
    // Array methods over data (`NAMES.map((name) => ...)`) only run compiled callbacks.
    if (ts.isCallExpression(node) && !q(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && ['map', 'filter', 'flatMap', 'slice', 'join', 'some', 'every', 'find', 'findIndex', 'reduce', 'toLowerCase',
          'toUpperCase', 'trim', 'split', 'concat', 'replace', 'replaceAll', 'trimStart', 'trimEnd', 'padStart', 'padEnd',
          'repeat', 'substring', 'substr'].includes(node.expression.name.text)) {
      validateData(node.expression.expression);
      return node.arguments.forEach(validateData);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.forEach(property => {
        if (ts.isPropertyAssignment(property)) validateData(property.initializer);
        else if (ts.isSpreadAssignment(property)) validateData(property.expression);
        else if (!ts.isShorthandPropertyAssignment(property)) fail(property, 'module data supports plain properties only');
      });
    }
    fail(node, 'module data initializers only support literals, other constants and arithmetic: ' + K[node.kind]);
  }

  function typeName(type) {
    return checker.typeToString(type).slice(0, 80);
  }

  // A type without a compiler type, with the part that has none: the first unsupported field
  // of a record or element of an array (`StoryContext (field styles: Map<number, Style>)`).
  function unsupportedType(type, depth = 0) {
    const name = typeName(type);
    if (depth > 3) return name;
    const defined = checker.getNonNullableType(type);
    if (checker.isArrayType(defined)) {
      const element = checker.getTypeArguments(defined)[0];
      return element && !ownedType(element) ? `${name} (element ${unsupportedType(element, depth + 1)})` : name;
    }
    if (!(defined.flags & ts.TypeFlags.Object)) return name;
    if (defined.getCallSignatures().length) return `${name}${unsupportedSignature(defined, depth)}`;
    // A Map or Set names its unsupported key or value rather than its first method.
    if (COLLECTIONS.has(defined.symbol?.name) && defined.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
      const [key, value] = checker.getTypeArguments(defined);
      if (key && !collectionKeys.has(valueType(key))) return `${name} (key ${typeName(key)}: only numbers, strings, booleans and symbols)`;
      return value && !ownedType(value) ? `${name} (value ${unsupportedType(value, depth + 1)})` : name;
    }
    for (const property of checker.getPropertiesOfType(defined)) {
      if (property.flags & ts.SymbolFlags.Accessor) return `${name} (accessor ${property.name})`;
      const field = checker.getTypeOfSymbol(property);
      const method = property.flags & ts.SymbolFlags.Method;
      let lowered = ownedType(field);
      // A function-valued field or method member holds an owned function value.
      if (lowered && !(ts.getObjectFlags(defined) & ts.ObjectFlags.Mapped)) lowered = toFunc(lowered);
      if (!lowered || lowered === 'bytes' || lowered === 'dataview' || hasFn(lowered)) {
        return `${name} (${method ? 'method' : 'field'} ${property.name}: ${unsupportedType(field, depth + 1)})`;
      }
    }
    return name;
  }

  // Why a function type has no compiler type: its first parameter or result without one.
  function unsupportedSignature(type, depth) {
    const signatures = type.getCallSignatures();
    if (signatures.length !== 1) return ' (overloads)';
    const [signature] = signatures;
    if (signature.typeParameters?.length) return ' (generic)';
    for (const param of signature.parameters) {
      const declaration = param.valueDeclaration;
      if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) {
        return ` (parameter ${param.name}: rest parameters of function values are unsupported)`;
      }
      const paramType = checker.getTypeOfSymbol(param);
      const value = valueType(paramType);
      if (!value || value === 'void') return ` (parameter ${param.name}: ${unsupportedType(paramType, depth + 1)})`;
      if (hasFn(value) && !toFunc(value)) return ` (parameter ${param.name}: callback cannot be stored as an owned function)`;
    }
    const returned = checker.getReturnTypeOfSignature(signature);
    const result = returned.flags & ts.TypeFlags.Void ? 'void' : ownedType(returned);
    if (!result || result === 'bytes' || result === 'dataview') return ` (result ${unsupportedType(returned, depth + 1)})`;
    if (hasFn(result) && !toFunc(result)) return ' (result: returned callback cannot be stored as an owned function)';
    const fn = functionType(type);
    if (fn && !toFunc(fn)) return ' (an owned function value cannot change a parameter in place)';
    return '';
  }

  // Whether a checked type admits `undefined` or `null`.
  function mayBeEmpty(type) {
    const empty = ts.TypeFlags.Undefined | ts.TypeFlags.Null;
    return Boolean(type.flags & empty) || (type.isUnion() && type.types.some(part => part.flags & empty));
  }

  // Syntactically side-effect free: literals, reads, and operators over them.
  function isPure(node) {
    if (chainValues.has(node)) return true;
    node = stripAssertions(node);
    if (ts.isIdentifier(node) || ts.isLiteralExpression(node) || node.kind === K.TrueKeyword
        || node.kind === K.FalseKeyword || node.kind === K.NullKeyword) return true;
    if (ts.isPropertyAccessExpression(node)) return isPure(node.expression);
    if (ts.isNonNullExpression(node)) return isPure(node.expression);
    if (ts.isPrefixUnaryExpression(node)) {
      return node.operator !== K.PlusPlusToken && node.operator !== K.MinusMinusToken && isPure(node.operand);
    }
    if (ts.isBinaryExpression(node)) {
      return !ts.isAssignmentOperator(node.operatorToken.kind) && isPure(node.left) && isPure(node.right);
    }
    return false;
  }

  // A `JSON.stringify` call, or a const local initialized by one.
  function isJsonText(node) {
    node = stripParens(node);
    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
        && declaration.parent.flags & ts.NodeFlags.Const && isJsonText(declaration.initializer));
    }
    return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'JSON'
      && node.expression.name.text === 'stringify';
  }

  // The property name `x!.f` (or `x!['f']`) reads of the asserted value, if that is its use.
  function readProperty(node) {
    let use = node;
    while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
    const parent = use.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === use && !parent.questionDotToken) return parent.name.text;
    if (ts.isElementAccessExpression(parent) && parent.expression === use && !parent.questionDotToken
        && ts.isStringLiteral(parent.argumentExpression)) return parent.argumentExpression.text;
    return undefined;
  }

  // The callfunc operation checks a missing dictionary handler after
  // evaluating its arguments, and a missing row before those arguments.
  function checkedHandlerRead(node, value) {
    if (value.ir.kind !== 'dictget') return false;
    const called = target => ts.isCallExpression(target.parent) && target.parent.expression === target
      && !target.parent.questionDotToken;
    const inner = definedOf(value.type);
    if (funcOf(inner)) return called(node);
    const access = node.parent;
    const field = dictOf(inner);
    if (!field || !funcOf(definedOf(field) ?? field) || !ts.isElementAccessExpression(access)
        || access.expression !== node || access.questionDotToken || !(typeAt(access.argumentExpression).flags & ts.TypeFlags.StringLike)) return false;
    return called(ts.isNonNullExpression(access.parent) ? access.parent : access);
  }

  // A `bigint` operator: those that can throw a RangeError (division and remainder by zero, a
  // negative exponent, a result beyond the maximum size) are runtime calls a module that catches
  // errors makes fallible.
  function bigintOperation(op, left, right) {
    const call = { '/': 'div', '%': 'rem', '**': 'pow', '<<': 'shl', '>>': 'shr' }[op];
    return call ? { kind: 'bigintcall', op: call, args: [left, right] } : { kind: 'binary', op, left, right };
  }

  function insideCaughtBlock(node) {
    for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (ts.isTryStatement(parent) && parent.catchClause && child === parent.tryBlock) return true;
    }
    return false;
  }

  function stripParens(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  }

  function isUndefined(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (node.kind === K.NullKeyword) return true;
    if (!ts.isIdentifier(node) || node.text !== 'undefined') return false;
    // The checker's global `undefined` has no declarations; a user binding of that name does.
    const symbol = checker.getSymbolAtLocation(node);
    return Boolean(symbol) && !symbol.declarations?.length;
  }

  // A function's Rust signature: parameter types (an `unknown` parameter takes the type in
  // `unknownTypes`), which parameters have defaults, and the result. Type parameters resolve
  // through `typeSubst`.
  function signatureOf(implementation, unknownTypes = [], propertyModifiers = false) {
    const defaults = [];
    const params = implementation.parameters.map((parameter, index) => {
      const allowed = [K.PublicKeyword, K.PrivateKeyword, K.ProtectedKeyword, K.ReadonlyKeyword];
      if (parameter.modifiers?.length && !(propertyModifiers && parameter.modifiers.every(modifier => allowed.includes(modifier.kind)))
          || parameter.dotDotDotToken && (index !== implementation.parameters.length - 1 || parameter.questionToken)
          || ts.isIdentifier(parameter.name) && parameter.name.text === 'this') {
        fail(parameter, 'only named or destructured parameters without modifiers (and a named rest parameter last) are supported');
      }
      if (!ts.isIdentifier(parameter.name) && parameter.modifiers?.length) fail(parameter, 'a parameter property must be a name');
      const declared = checker.getTypeAtLocation(parameter);
      // A method's `unknown` parameter (not compiled per use) takes dynamic values; so does an
      // `object` parameter given something other than an object with identity.
      let type = declared.flags & ts.TypeFlags.Unknown ? unknownTypes[index] ?? DYN
        : objectParameter(declared) ? unknownTypes[index] ?? valueType(declared) : valueType(declared);
      if (!type) fail(parameter, 'unsupported parameter type: ' + unsupportedType(declared));
      if (parameter.dotDotDotToken && (!elementOf(type) || tupleOf(type))) fail(parameter, 'a rest parameter must be an array');
      if (hasFn(type) && !fnOf(definedOf(type) ?? type)) fail(parameter, 'function values inside parameter types are unsupported');
      if (fnOf(definedOf(type) ?? type) && !parameter.initializer && parameterEscapes(parameter, implementation)) {
        // A function parameter the body stores, returns or captures in a value: owned.
        type = toFunc(type);
        if (!type) fail(parameter, 'a stored function parameter needs an owned signature');
      }
      defaults.push(Boolean(parameter.initializer));
      if (parameter.initializer) {
        const external = definedOf(type) ? type : optionalOf(type);
        if (!external || definedOf(type)) fail(parameter, 'a defaulted parameter must have a defined type');
        return external;
      }
      return type;
    });
    const signature = checker.getSignatureFromDeclaration(implementation);
    const returned = signature && checker.getReturnTypeOfSignature(signature);
    // A function that never returns (`never`: it always throws or loops forever) has an
    // uninhabited result, `Infallible`.
    let result = returned && (returned.flags & ts.TypeFlags.Void ? 'void' : returned.flags & ts.TypeFlags.Never ? 'never'
      : ownedType(returned));
    if (!result || nullishOf(result) && hasFn(result)) result = promises.getterResult(implementation, returned) ?? result;
    if (fnOf(definedOf(result) ?? result) && (ts.isGetAccessorDeclaration(implementation) || returnsOwnedFunction(implementation))) {
      // A function returning a closure that captures its locals (or a stored function value):
      // an owned function value.
      result = toFunc(result);
      if (!result) fail(implementation.type ?? implementation, 'a returned function value needs an owned signature');
    }
    if (hasFn(result) && !fnOf(definedOf(result) ?? result)) fail(implementation.type ?? implementation, 'returning a function value (closure) is unsupported');
    if (!result || result === 'bytes' || result === 'dataview') {
      fail(implementation.type ?? implementation, 'unsupported result type: ' + (returned ? unsupportedType(returned) : 'unknown'));
    }
    // A rest parameter receives a fresh array of the remaining arguments.
    const rest = Boolean(implementation.parameters.at(-1)?.dotDotDotToken);
    const optional = params.map((type, index) => defaults[index] || rest && index === params.length - 1
      || params.slice(index).every(later => definedOf(later) || nullishOf(later) || later === 'unit'));
    return { params, defaults, result, optional, rest };
  }

  // Whether a function parameter is used as a value: anything but calling it, passing it to a
  // call, or testing it (`if (f)`, `!f`, `typeof f`, `f === g`, `f && ...`). A closure that
  // captures it and is not passed straight to a call uses it as a value too.
  function parameterEscapes(parameter, implementation) {
    if (!ts.isIdentifier(parameter.name) || !implementation.body) return false;
    if (promises.isAsync(implementation)) return true;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let escapes = false;
    (function scan(node) {
      if (escapes) return;
      if (ts.isIdentifier(node) && node !== parameter.name && referenced(node) === symbol) {
        for (let outer = node.parent; outer && outer !== implementation; outer = outer.parent) {
          if (isFunctionValue(outer) || ts.isFunctionDeclaration(outer)) {
            // A nested helper used only for calls can borrow the parameter
            // for the duration of this invocation, like an inline callback.
            const kind = closureKind(outer, implementation);
            if (kind === 'owned' || kind === 'kept' || outer.asteriskToken || promises.runsLater(outer)) escapes = true;
          }
        }
        let use = node;
        while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
        const parent = use.parent;
        const tested = ts.isIfStatement(parent) && parent.expression === use
          || ts.isConditionalExpression(parent) && parent.condition === use
          || ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
          || ts.isTypeOfExpression(parent)
          || ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
            K.ExclamationEqualsToken].includes(parent.operatorToken.kind)
          || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.AmpersandAmpersandToken && parent.left === use;
        let callee = parent;
        while (ts.isBinaryExpression(callee) && callee.operatorToken.kind === K.BarBarToken || ts.isParenthesizedExpression(callee)) {
          callee = callee.parent;
        }
        // `(f || g)(x)` calls `f` too.
        const fallback = ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.BarBarToken && parent.left === use
          && ts.isCallExpression(callee) && stripParens(callee.expression) === parent;
        const called = fallback || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && (parent.expression === use || parent.arguments?.includes(use));
        if (!tested && !called) escapes = true;
      }
      ts.forEachChild(node, scan);
    })(implementation.body);
    return escapes;
  }

  // Whether a function returns a function value it cannot return as a plain `fn` pointer: a
  // closure capturing its parameters or locals, or a function value held by a local, a
  // parameter or a property.
  function returnsOwnedFunction(implementation) {
    if (!implementation.body) return false;
    const values = [];
    if (!ts.isBlock(implementation.body)) values.push(implementation.body);
    (function scan(node) {
      if (node !== implementation && (isFunctionValue(node) || ts.isFunctionDeclaration(node))) return;
      if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
      ts.forEachChild(node, scan);
    })(implementation.body);
    const declaredInside = symbol => {
      const decl = symbol?.valueDeclaration;
      return Boolean(decl) && decl.getSourceFile() === implementation.getSourceFile()
        && decl.pos >= implementation.pos && decl.end <= implementation.end;
    };
    return values.some(value => {
      value = stripAssertions(value);
      if (isFunctionValue(value)) {
        let captures = false;
        (function scan(node) {
          if (ts.isArrowFunction(value) && node.kind === K.ThisKeyword) captures = true;
          if (ts.isIdentifier(node)) {
            const symbol = referenced(node);
            const decl = symbol?.valueDeclaration;
            if (declaredInside(symbol) && !(decl.pos >= value.pos && decl.end <= value.end)) captures = true;
          }
          ts.forEachChild(node, scan);
        })(value.body);
        return captures;
      }
      if (ts.isIdentifier(value)) return declaredInside(referenced(value));
      return ts.isPropertyAccessExpression(value) && !funcs.get(targetSymbol(value));
    });
  }

  // The implementation a name refers to when it names a module function: a function
  // declaration, or a `const` holding an arrow function.
  function functionAlias(identifier) {
    let symbol = checker.getSymbolAtLocation(identifier);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !modules.has(declaration.getSourceFile())) return undefined;
    if (ts.isFunctionDeclaration(declaration) && declaration.body && ts.isSourceFile(declaration.parent)) return declaration;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isArrowFunction(declaration.initializer)
        && ts.isSourceFile(declaration.parent.parent?.parent)
        && (declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const) return declaration.initializer;
    return undefined;
  }

  // `defaultSymbol`: the module's `default` export, for an anonymous default-exported function
  // (`export default function (...) {}`, `export default (...) => ...`), named `default`.
  function declareCallable(owner, nameNode, implementation, moduleIndex, exported, defaultSymbol) {
    if (!nameNode && !defaultSymbol || !implementation.body
        || implementation.modifiers?.some(modifier => modifier.kind !== K.ExportKeyword && modifier.kind !== K.DefaultKeyword
          && modifier.kind !== K.AsyncKeyword)) {
      fail(implementation, 'expected a named, synchronous function implementation');
    }
    const module = owner.getSourceFile();
    const name = nameNode ? moduleBindingName(nameNode) : 'default';
    const base = { name: module === source ? name : joinName('__tsr_m' + moduleIndex, name),
      module, exported, declaration: implementation };
    // Generic functions, and functions with `unknown` parameters, are compiled once per
    // combination of types they are called with.
    const generic = Boolean(implementation.typeParameters?.length) || implementation.parameters
      .some(parameter => checker.getTypeAtLocation(parameter).flags & ts.TypeFlags.Unknown
        || objectParameter(checker.getTypeAtLocation(parameter)));
    const binding = generic ? { ...base, generic: true, instances: new Map() }
      : { ...base, ...signatureOf(implementation) };
    if (nameNode) declare(nameNode, binding, funcs);
    else funcs.set(defaultSymbol, binding);
    callables.set(owner, { binding, implementation });
  }

  // `export default <expression>`. A name (`export default LIMIT`) re-exports that binding under
  // the name `default`, an alias the checker resolves. A function or arrow is an anonymous
  // function named `default`. Any other expression is evaluated once, as the module loads, into
  // an unnamed constant: it lowers as a module constant named `default` (its declaration stands
  // in for a `const default = <expression>` that JavaScript cannot spell).
  function declareDefaultExpression(statement, module, index, root) {
    const expression = stripParens(statement.expression);
    if (ts.isIdentifier(expression)) {
      // The default export holds the binding's value when the module loads, while the compiled
      // name would read the binding itself: they differ for a binding that can change.
      const declaration = canonical(checker.getSymbolAtLocation(expression))?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
          && !(declaration.parent.flags & ts.NodeFlags.Const)) {
        fail(statement, `export default ${expression.text} exports the value ${expression.text} has when the module loads, `
          + 'and the binding can change; export a const, or the binding itself with export { name as default }');
      }
      return;
    }
    const symbol = defaultExportOf(module);
    if (!symbol) fail(statement, 'unresolved default export');
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
      if (expression.name) fail(expression, 'a named function expression as the default export is unsupported; declare it as a function');
      declareCallable(statement, undefined, expression, index, root, symbol);
      return;
    }
    if (ts.isClassExpression(expression)) fail(expression, 'class expressions are unsupported; export a class declaration as default');
    const declaration = { kind: K.VariableDeclaration, pos: statement.pos, end: statement.end, parent: statement,
      name: statement.expression, initializer: statement.expression, defaultExport: true,
      getSourceFile: () => module, getStart: () => statement.getStart() };
    const binding = { declaration, name: 'default', module, exported: root };
    const initializer = statement.expression;
    if (isRegexLiteral(stripAssertions(initializer))) {
      fail(statement, 'a regular expression as the default export is unsupported; declare it as a const');
    } else if (isEncoder(initializer) || isDecoder(initializer)) {
      fail(statement, 'TextEncoder and TextDecoder objects must remain private');
    } else if (isDataInitializer(initializer) || isComposite(declaration) || isDataReference(declaration)) {
      const type = ownedType(checker.getTypeAtLocation(initializer));
      if (!type || ['f64', 'bool', 'text', 'bytes', 'dataview'].includes(type)) {
        fail(statement, 'unsupported module constant type: ' + unsupportedType(checker.getTypeAtLocation(initializer)));
      }
      Object.assign(binding, { data: true, type, irName: root ? 'default' : joinName('__tsr_m' + index, 'default') });
    }
    symbols.set(symbol, binding);
    constants.set(declaration, binding);
  }

  // The symbol of a module's `default` export.
  function defaultExportOf(module) {
    const symbol = checker.getSymbolAtLocation(module);
    return symbol && checker.getExportsOfModule(symbol).find(item => item.escapedName === 'default');
  }

  // A parameter typed `object` (or `object | undefined`): like a type parameter, it takes the
  // type of each call's argument (an object with identity keeps it through the call).
  function objectParameter(declared) {
    if (declared.flags & ts.TypeFlags.NonPrimitive) return true;
    return declared.isUnion() && declared.types.some(member => member.flags & ts.TypeFlags.NonPrimitive)
      && declared.types.every(member => member.flags & (ts.TypeFlags.NonPrimitive | ts.TypeFlags.Undefined));
  }

  // Type parameter -> Rust value type, while lowering one instance of a generic function.
  let typeSubst = new Map();
  const pendingInstances = [];
  function bindTypes(declared, actual, subst) {
    const F = ts.TypeFlags;
    if (!declared || !actual) return;
    if (declared.flags & F.TypeParameter) {
      const type = valueType(actual);
      if (!type) return;
      if (subst.has(declared) && subst.get(declared) !== type) {
        fail(undefined, 'a type parameter is used with two different types in one call');
      }
      subst.set(declared, type);
      return;
    }
    const strip = type => type.isUnion() ? type.types.filter(part => !(part.flags & (F.Undefined | F.Null))) : [type];
    const [d, a] = [strip(declared), strip(actual)];
    if (d.length === 1 && (d[0] !== declared || a.length !== 1 || a[0] !== actual)) {
      if (a.length === 1) bindTypes(d[0], a[0], subst);
      return;
    }
    const elementOfType = type => checker.isArrayType(type) || type.symbol?.name === 'ArrayLike'
      ? checker.getTypeArguments(type)[0] : undefined;
    if (elementOfType(declared) && elementOfType(actual)) {
      bindTypes(elementOfType(declared), elementOfType(actual), subst);
      return;
    }
    if (declared.symbol && declared.symbol === actual.symbol && declared.symbol.flags & ts.SymbolFlags.Class
        && declared.objectFlags & ts.ObjectFlags.Reference && actual.objectFlags & ts.ObjectFlags.Reference) {
      // `Box<U>` given a `Box<string>`: the generic class's type arguments.
      const [d, a] = [checker.getTypeArguments(declared), checker.getTypeArguments(actual)];
      d.forEach((part, index) => bindTypes(part, a[index], subst));
      return;
    }
    if (COLLECTIONS.has(declared.symbol?.name) && COLLECTIONS.has(actual.symbol?.name)) {
      const [d, a] = [checker.getTypeArguments(declared), checker.getTypeArguments(actual)];
      d.forEach((part, index) => bindTypes(part, a[index], subst));
      return;
    }
    const index = type => {
      const infos = type.flags & F.Object ? checker.getIndexInfosOfType(type) : [];
      return infos.length === 1 ? infos[0].type : undefined;
    };
    if (index(declared) && index(actual)) bindTypes(index(declared), index(actual), subst);
  }
  function instantiate(fn, node) {
    const implementation = fn.declaration;
    const resolved = checker.getResolvedSignature(node);
    const subst = new Map([...typeSubst, ...(fn.subst ?? [])]);
    const unknownTypes = [];
    implementation.parameters.forEach((parameter, index) => {
      const declared = checker.getTypeAtLocation(parameter);
      const argument = node.arguments[index];
      if (declared.flags & ts.TypeFlags.Unknown) {
        if (!argument) fail(node, 'an unknown parameter needs an argument');
        // A dynamic value TypeScript types as a record (a view) is passed as the dynamic value.
        unknownTypes[index] = (dynamic.isDynamicNode(argument) ? DYN : undefined) ?? valueType(checker.getTypeAtLocation(argument));
        // A record passed as `unknown` becomes a dynamic object (the function reads it as one).
        if (holdsRecords(unknownTypes[index])) unknownTypes[index] = DYN;
        if (!unknownTypes[index]) fail(argument, 'unsupported argument type: ' + typeName(checker.getTypeAtLocation(argument)));
        return;
      }
      if (objectParameter(declared)) {
        // The argument's own type when it is a class instance or a record with identity
        // (optional when the parameter takes `undefined` too); else a dynamic value.
        const actual = argument && valueType(checker.getTypeAtLocation(argument));
        const object = actual && (definedOf(actual) ?? actual);
        if (object && (objectOf(object) || sharedRecordOf(object))) {
          unknownTypes[index] = declared.isUnion() ? optionalOf(object) : actual;
        }
        return;
      }
      const actualSymbol = resolved?.parameters[index];
      const actual = actualSymbol && checker.getTypeOfSymbolAtLocation(actualSymbol, node);
      bindTypes(declared, actual, subst);
      if (argument) bindTypes(declared, checker.getTypeAtLocation(argument), subst);
    });
    const declaredSignature = checker.getSignatureFromDeclaration(implementation);
    if (declaredSignature && resolved) {
      bindTypes(checker.getReturnTypeOfSignature(declaredSignature), checker.getReturnTypeOfSignature(resolved), subst);
    }
    for (const parameter of implementation.typeParameters ?? []) {
      const type = checker.getTypeAtLocation(parameter);
      if (!subst.has(type)) fail(node, 'cannot infer a supported type for ' + parameter.name.text);
    }
    const saved = typeSubst;
    typeSubst = subst;
    let signature;
    try {
      signature = signatureOf(implementation, unknownTypes);
    } finally {
      typeSubst = saved;
    }
    for (const index of mutatedParams.get(implementation) ?? []) {
      if (signature.params[index] === 'bytes') signature.params[index] = 'typed<u8>';
    }
    const key = JSON.stringify([signature.params, signature.result]);
    let instance = fn.instances.get(key);
    if (!instance) {
      if (fn.instances.size >= 32) fail(node, 'too many instantiations of a generic function');
      const suffix = signature.params.map(type => type.replace(/[^A-Za-z0-9]+/gu, '_').replace(/^_|_$/gu, ''))
        .join('_') || 'unit';
      let name = `${fn.name}_of_${suffix}`;
      const taken = candidate => [...fn.instances.values()].some(other => other.name === candidate)
        || [...funcs.values(), ...symbols.values()].some(other => other.name === candidate) || takenFnNames.has(candidate);
      for (let n = 2; taken(name); n++) name = `${fn.name}_of_${suffix}_${n}`;
      instance = { ...fn, ...signature, generic: false, name, exported: false, subst, unknownTypes };
      delete instance.instances;
      fn.instances.set(key, instance);
      pendingInstances.push({ binding: instance, implementation });
    }
    return instance;
  }

  // Classes first: function signatures and constants may name them.
  for (const [module, index] of modules) {
    for (const statement of module.statements) {
      if (ts.isClassDeclaration(statement)) {
        declareClass(statement, index, module === source && Boolean(statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)));
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const expression = classExpressionOf(declaration);
          if (expression) {
            declareClass(expression, index, module === source && Boolean(statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)),
              declaration);
          }
        }
      }
    }
  }
  resolveClasses();

  // Module-level bindings that function code changes. JavaScript module state is one shared
  // global, so a module-level `let` and a typed array constant written by functions lower to a
  // static cell (see `stateBinding`).
  const moduleLevelDeclaration = symbol => {
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && ts.isVariableStatement(declaration.parent.parent)
      && ts.isSourceFile(declaration.parent.parent.parent) && modules.has(declaration.getSourceFile())
      ? declaration : undefined;
  };
  const changedByFunctions = new Set();
  for (const module of modules.keys()) {
    (function scan(node, inFunction) {
      // Inline callbacks of a top-level awaited expression execute while
      // building module data. Their writes alone don't make it runtime state.
      if (asyncStatements.has(node) && ts.isExpressionStatement(node)) return;
      if (inFunction) {
        let target = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) ? node.left
          : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand
            : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
              && (FIELD_MUTATORS.has(node.expression.name.text) || node.expression.name.text === 'set') ? node.expression.expression
              : ts.isDeleteExpression(node) ? node.expression
                : undefined;
        if (target) {
          target = stripParens(target);
          if (ts.isElementAccessExpression(target)) target = stripParens(target.expression);
          const declaration = ts.isIdentifier(target) && moduleLevelDeclaration(canonical(checker.getSymbolAtLocation(target)));
          if (declaration) changedByFunctions.add(declaration);
        }
      }
      ts.forEachChild(node, child => scan(child, inFunction || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)));
    })(module, false);
  }
  findSharedRecords();

  for (const [module, index] of modules) {
    if (module.fileName.endsWith('.cts')) {
      for (const name of availableValueNames(module)) {
        if (commonJsReservedExports.has(name)) fail(module, 'reserved CommonJS export name: ' + name);
      }
    }
    const assignments = module.statements.filter(statement => ts.isExportAssignment(statement) && statement.isExportEquals);
    let exportedBinding;
    if (assignments.length) {
      const item = assignments[0];
      if (!module.fileName.endsWith('.cts') || assignments.length !== 1 || !ts.isIdentifier(item.expression)) {
        fail(item, 'only static CommonJS export = of a local scalar binding is supported');
      }
      exportedBinding = checker.getSymbolAtLocation(item.expression);
      if (!exportedBinding || exportedBinding.flags & ts.SymbolFlags.Alias) {
        fail(item, 'CommonJS export = requires a local scalar binding');
      }
      commonJsExports.set(module, exportedBinding);
    }
    const root = module === source;
    for (const statement of module.statements) {
      if (ts.isImportEqualsDeclaration(statement)) {
        if (!statement.isTypeOnly && module.fileName.endsWith('.cts')) moduleBindingName(statement.name);
        continue;
      }
      // `declare const brand: unique symbol;` and other ambient declarations have no run-time value.
      if (ts.isVariableStatement(statement) && statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword)) continue;
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        declareDefaultExpression(statement, module, index, root);
        continue;
      }
      // `const fs = process.getBuiltinModule('node:fs')`: resolved where its functions are called.
      if (ts.isVariableStatement(statement) && host.moduleBinding(statement)) continue;
      if (ts.isImportDeclaration(statement) || ts.isExportAssignment(statement)
          || ts.isExportDeclaration(statement) || typeOnlyStatement(statement)) continue;
      if (ts.isVariableStatement(statement)) {
        const hasExport = ensureModifiers(statement, [K.ExportKeyword]);
        const exported = hasExport && root;
        const list = statement.declarationList;
        const state = (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let;
        // `const name = await value;` (top-level await): computed when the modules load at
        // compile time, as top-level code is (see src/const-eval.mjs).
        if (asyncStatements.has(statement)) {
          if (state) fail(statement, 'top-level await cannot initialize mutable module state');
          topLevelCode.push(statement);
        }
        for (const declaration of state ? list.declarations : declarations(list)) {
          if (classExpressionOf(declaration)) continue;
          const publicBinding = exported || root && exportedBinding === checker.getSymbolAtLocation(declaration.name);
          if (!state && !hasExport && namespaceAlias(declaration)) continue;
          // `const registry = new Registry()`: one object, held like module state. A constant
          // holding a shared handle is data: the handle never changes, and changes of the
          // collection go through it.
          if (state || declaration.initializer && isClassConstructor(stripAssertions(declaration.initializer))
              || changedByFunctions.has(declaration) && declaration.initializer
              && (isTypedConstructor(stripAssertions(declaration.initializer)) || stateCollection(declaration))
              && !sharedCollectionOf(ownedType(checker.getTypeAtLocation(declaration.name)))) {
            const binding = stateBinding(declaration, module, index, publicBinding, hasExport);
            declare(declaration.name, binding, symbols);
            constants.set(declaration, binding);
            continue;
          }
          if (declaration.initializer && ts.isArrowFunction(declaration.initializer)) {
            if (declaration.type) fail(declaration, 'annotate the arrow parameters and return type directly');
            declareCallable(declaration, declaration.name, declaration.initializer, index, publicBinding);
            continue;
          }
          // `export const twice = double`: another name for a module function, compiled as a
          // function of its own with the same body.
          const aliased = declaration.initializer && ts.isIdentifier(stripAssertions(declaration.initializer))
            && functionAlias(stripAssertions(declaration.initializer));
          if (aliased) {
            declareCallable(declaration, declaration.name, aliased, index, publicBinding);
            continue;
          }
          if (isEncoder(declaration.initializer)) {
            if (hasExport || exportedBinding === checker.getSymbolAtLocation(declaration.name)) {
              fail(declaration, 'TextEncoder objects must remain private');
            }
            encoders.add(checker.getSymbolAtLocation(declaration.name));
            continue;
          }
          const decoder = isDecoder(declaration.initializer) && decoderConfig(declaration.initializer);
          if (decoder) {
            if (hasExport || exportedBinding === checker.getSymbolAtLocation(declaration.name)) {
              fail(declaration, 'TextDecoder objects must remain private');
            }
            if (declaration.type && valueType(checker.getTypeFromTypeNode(declaration.type)) !== 'host<textdecoder>') {
              fail(declaration, 'a TextDecoder binding must have type TextDecoder or use the inferred type');
            }
            if (!decoderNeedsValue(declaration)) {
              declare(declaration.name, decoder, decoders);
              continue;
            }
          }
          const name = moduleBindingName(declaration.name);
          const binding = { declaration, name, module, exported: publicBinding };
          if (decoder) {
            Object.assign(binding, { data: true, type: 'host<textdecoder>', decoder: decoderFacts.get(decoder),
              irName: root ? name : joinName('__tsr_m' + index, name) });
          } else if (declaration.initializer && isRegexLiteral(stripAssertions(declaration.initializer))
              && !regexNeedsValue(declaration)) {
            // A regex constant only used in calls that leave its lastIndex alone has no Rust
            // value; its uses compile to calls on a static program.
            binding.regex = true;
          } else if (declaration.initializer && isRegexLiteral(stripAssertions(declaration.initializer))) {
            // A shared RegExp object, built when first used.
            Object.assign(binding, { data: true, type: 'regexp', irName: root ? name : joinName('__tsr_m' + index, name) });
          } else if (isDataInitializer(declaration.initializer) || isComposite(declaration) || isDataReference(declaration)) {
            const type = ownedType(checker.getTypeAtLocation(declaration.name));
            if (!type || ['f64', 'bool', 'text', 'bytes', 'dataview'].includes(type)) {
              const declared = checker.getTypeAtLocation(declaration.name);
              if (!type && WEAK_TYPES.has(declared.symbol?.name)) weakProblem(declaration, declared);
              fail(declaration, 'unsupported module constant type: ' + unsupportedType(checker.getTypeAtLocation(declaration.name)));
            }
            Object.assign(binding, { data: true, type, irName: root ? name : joinName('__tsr_m' + index, name) });
          }
          declare(declaration.name, binding, symbols);
          constants.set(declaration, binding);
        }
      } else if (ts.isClassDeclaration(statement)) {
        // Declared above.
      } else if (ts.isFunctionDeclaration(statement) && statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword)) {
        // An ambient function has no run-time value (decorators are erased this way).
      } else if (ts.isFunctionDeclaration(statement)) {
        const exported = ensureModifiers(statement, [K.ExportKeyword, K.DefaultKeyword, K.AsyncKeyword]) && root;
        declareCallable(statement, statement.name, statement, index,
          exported || root && Boolean(statement.name) && exportedBinding === checker.getSymbolAtLocation(statement.name),
          statement.name ? undefined : defaultExportOf(module));
      } else if ((ts.isForStatement(statement) || ts.isForOfStatement(statement) || ts.isWhileStatement(statement)
          || ts.isIfStatement(statement) || ts.isBlock(statement) || ts.isExpressionStatement(statement))
          && fillsModuleData(statement)) {
        // Code that fills module data as the module loads: it runs at compile time (see
        // src/const-eval.mjs), and every data constant then takes its value from that run.
        if (staticModules && !staticModules.has(module)) {
          fail(statement, 'top-level code of a module that import() loads is unsupported: it runs when the import loads the '
            + 'module, and compiled module data is computed at compile time');
        }
        topLevelCode.push(statement);
      } else {
        fail(statement, 'unsupported top-level syntax or module side effect: ' + K[statement.kind]);
      }
    }
    if (exportedBinding && !symbols.has(exportedBinding) && !funcs.has(exportedBinding)) {
      fail(assignments[0], 'CommonJS export = does not resolve to a supported scalar binding');
    }
  }

  // Module data is built lazily on first use, while JavaScript builds it as the module loads,
  // so an initializer that reads mutable module state, or calls a function that may reach it,
  // would observe (or make) changes at a different time.
  if ([...symbols.values()].some(binding => binding.state)) {
    // A function the initializer only stores (`{ sha1: sha1 }`, `[() => count]`) does not run
    // while it is built; one under a call (`xs.map(f)`, `f()`) may.
    const underCall = (node, root) => {
      for (let parent = node.parent; parent && node !== root; node = parent, parent = parent.parent) {
        if (ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isTaggedTemplateExpression(parent)) return true;
      }
      return false;
    };
    const reachesState = start => {
      const seen = new Set();
      let found = false;
      (function visit(node, top) {
        if (found) return;
        if (top && node !== start && ts.isFunctionLike(node) && !underCall(node, start)) return;
        if (ts.isIdentifier(node)) {
          const symbol = canonical(checker.getSymbolAtLocation(node));
          const binding = symbols.get(symbol);
          // A `const` holding an object, used as a value (not read into): its handle never changes.
          const handle = binding?.state && handleOf(binding.type) && binding.declaration.parent.flags & ts.NodeFlags.Const
            && !((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node);
          if (binding?.state && !handle) found = binding;
          for (const declaration of top && !underCall(node, start) ? [] : symbol?.declarations ?? []) {
            if (found || seen.has(declaration) || !modules.has(declaration.getSourceFile())) continue;
            const body = ts.isFunctionLike(declaration) ? declaration
              : ts.isVariableDeclaration(declaration) && declaration.initializer
                && ts.isFunctionLike(stripAssertions(declaration.initializer)) ? declaration.initializer : undefined;
            if (body) {
              seen.add(declaration);
              visit(body, false);
            }
          }
        }
        ts.forEachChild(node, child => visit(child, top));
      })(start, true);
      return found;
    };
    for (const module of modules.keys()) {
      for (const statement of module.statements) {
        const initializers = ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.map(declaration => declaration.initializer)
          : ts.isExportAssignment(statement) && !statement.isExportEquals ? [statement.expression]
          : ts.isClassDeclaration(statement)
            ? statement.members.filter(member => ts.isPropertyDeclaration(member)
              && member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)).map(member => member.initializer)
            : asyncStatements.has(statement) ? [statement] : [];
        for (const initializer of initializers) {
          const reached = initializer && !ts.isFunctionLike(stripAssertions(initializer)) && reachesState(initializer);
          if (reached) {
            // A `const` collection functions change holds the same collection all along: as a
            // shared handle it is data that every reference reads alike, lazily or not.
            const constant = (reached.declaration.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
            failShared(initializer, constant && !numericTyped(reached.type) ? shareableKind(reached.type) : undefined,
              'a module initializer that uses mutable module state, directly or through a function, is unsupported (module data is built lazily)');
          }
        }
      }
    }
  }

  // The shortest decimal of a built-in constant round-trips to the same double.
  function numericConstant(node) {
    if (ts.isIdentifier(node) && (node.text === 'NaN' || node.text === 'Infinity') && builtin(node)) return node.text;
    if (!ts.isPropertyAccessExpression(node) || q(node) || !ts.isIdentifier(node.expression)) return undefined;
    const owner = node.expression.text;
    const key = node.name.text;
    if (owner === 'Math' && MATH_CONSTANTS.includes(key) && builtin(node.expression)) return String(Math[key]);
    if (owner === 'Number' && NUMBER_CONSTANTS.includes(key) && builtin(node.expression)) return String(Number[key]);
    return undefined;
  }

  function checkedConstant(binding) {
    if (binding.type !== undefined) return binding;
    const owner = binding.declaration;
    function read(node) {
      if (ts.isParenthesizedExpression(node)) return read(node.expression);
      const constant = numericConstant(node);
      if (constant !== undefined) return { type: 'f64', value: constant };
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.AsteriskAsteriskToken) {
        return foldNumber(node, numberValue(node.left) ** numberValue(node.right));
      }
      if (ts.isIdentifier(node)) {
        const referenced = symbols.get(canonical(checker.getSymbolAtLocation(node)));
        if (!referenced) fail(node, 'module initializer requires another checked scalar constant');
        if (referenced.module === binding.module && referenced.declaration.pos >= owner.pos) {
          fail(node, 'module initializer reads a constant before its declaration');
        }
        const value = checkedConstant(referenced);
        return { type: value.type, value: value.value, units: value.units };
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken) {
        const operand = numberValue(node.operand);
        return foldNumber(node, -operand, !Number.isFinite(operand));
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && isDateGlobal(node.expression.expression) && !node.arguments.some(ts.isSpreadElement)) {
        const method = node.expression.name.text;
        if (method === 'UTC' && node.arguments.length <= 7) {
          return foldNumber(node, Date.UTC(...node.arguments.map(numberValue)), true);
        }
        if (method === 'parse' && node.arguments.length === 1) {
          const value = read(node.arguments[0]);
          if (value.type === 'text') {
            const text = textValue(value, node.arguments[0]);
            // Restrict folding to ISO dates or explicitly zoned timestamps.
            // A local timestamp depends on the zone of the compiled program.
            if (/^(?:\d{4}|[+-]\d{6})-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))?$/iu.test(text)) {
              return foldNumber(node, Date.parse(text), true);
            }
          }
        }
      }
      // String concatenation and templates fold with JavaScript's own ToString.
      if (ts.isTemplateExpression(node)) {
        let text = node.head.text;
        for (const span of node.templateSpans) text += textValue(read(span.expression), span.expression) + span.literal.text;
        return textUnits(text);
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
        const lhs = read(node.left);
        const rhs = read(node.right);
        if (lhs.type === 'text' || rhs.type === 'text') {
          return textUnits(textValue(lhs, node.left) + textValue(rhs, node.right));
        }
      }
      if (ts.isBinaryExpression(node) && arithmetic.has(node.operatorToken.kind)) {
        const lhs = numberValue(node.left);
        const rhs = numberValue(node.right);
        switch (node.operatorToken.kind) {
          case K.PlusToken: return foldNumber(node, lhs + rhs);
          case K.MinusToken: return foldNumber(node, lhs - rhs);
          case K.AsteriskToken: return foldNumber(node, lhs * rhs);
          case K.SlashToken: return foldNumber(node, lhs / rhs);
          case K.PercentToken: return foldNumber(node, lhs % rhs);
          default: fail(node, 'unsupported module arithmetic operator');
        }
      }
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return { type: 'text', units: Array.from({ length: node.text.length }, (_, i) => node.text.charCodeAt(i)) };
      }
      return leafLiteral(node);
    }
    function textUnits(text) {
      return { type: 'text', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) };
    }
    function textValue(value, node) {
      if (value.type === 'text') return String.fromCharCode(...value.units);
      if (value.type === 'f64') return String(Number(value.value));
      if (value.type === 'bool') return String(value.value);
      fail(node, 'unsupported value in a string template');
    }
    function numberValue(node) {
      const value = read(node);
      if (value.type !== 'f64') fail(node, 'module arithmetic requires numbers, not coercion');
      return Number(value.value);
    }
    // Arithmetic must stay finite; the NaN and Infinity globals (and their negation) are explicit.
    function foldNumber(node, value, explicit = false) {
      if (!explicit && !Number.isFinite(value)) fail(node, 'module arithmetic must produce a finite number');
      return { type: 'f64', value: Object.is(value, -0) ? '-0' : value.toString() };
    }
    if (!owner.initializer) fail(owner, 'const must have an initializer');
    let literal;
    try {
      literal = read(owner.initializer);
    } catch (error) {
      // A scalar Node computes when the modules load (see src/const-eval.mjs).
      evaluateModules ??= createModuleEvaluator(program, checker, source, new Set(modules.keys()));
      const result = ts.isIdentifier(owner.name) ? evaluateModules(binding.module, owner.name.text) : { error: 'pattern' };
      const value = result.value;
      if (typeof value === 'number' && Number.isFinite(value)) {
        literal = { type: 'f64', value: Object.is(value, -0) ? '-0' : String(value) };
      } else if (typeof value === 'string' && !result.error) {
        literal = textUnits(value);
      } else if (typeof value === 'boolean') {
        literal = { type: 'bool', value: String(value) };
      } else if (typeof value === 'bigint') {
        literal = { type: 'bigint', value: String(value) };
      } else {
        throw error;
      }
    }
    if (owner.type && valueType(checker.getTypeFromTypeNode(owner.type)) !== literal.type) {
      fail(owner, 'constant annotation does not match the scalar initializer');
    }
    Object.assign(binding, literal);
    return binding;
  }
  let evaluateModules;
  if (topLevelCode.length) {
    // Top-level statements must run (at compile time) even when no data they fill is used.
    evaluateModules = createModuleEvaluator(program, checker, source, new Set(modules.keys()));
    const loaded = evaluateModules(source, undefined);
    if (loaded.error) {
      fail(topLevelCode[0], 'unsupported top-level syntax or module side effect: the modules cannot load at compile time: ' + loaded.error);
    }
  }
  for (const binding of constants.values()) if (!binding.data && !binding.regex) checkedConstant(binding);

  // `(await import('...'))`, through parentheses: the import call.
  function awaitedImport(node) {
    const awaited = stripParens(node);
    const call = ts.isAwaitExpression(awaited) && stripParens(awaited.expression);
    return call && dynamicImports.has(call) ? call : storedImports.get(call);
  }

  // Only the promise's timing needs a runtime value. The namespace is linked statically.
  function dynamicImport(call) {
    const { target, loaded, height } = dynamicImports.get(call);
    const ir = { kind: 'dynamicimport', module: modules.get(target), loaded, height };
    return { type: 'promise<void>', ir };
  }

  // The `default` of a CommonJS module's namespace: its `module.exports` (`export =`).
  function commonJsDefault(call) {
    const binding = commonJsExports.get(dynamicImports.get(call).target);
    if (!binding) fail(call, 'import() of this CommonJS module is unsupported: its export = is not a compiled binding');
    return binding;
  }
  // A namespace reference is a path to a module, not a copy of its exports. Only
  // follow static names so resolving the path cannot skip a call or an await.
  function namespaceOf(node) {
    node = stripParens(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (namespaceAliases.has(symbol)) return namespaceAliases.get(symbol);
      if (namespaceImports.has(symbol)) return checker.getTypeAtLocation(node).symbol;
      if (!(symbol?.flags & ts.SymbolFlags.Alias)) return undefined;
    } else if (!(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
        && ts.isStringLiteralLike(node.argumentExpression)) || q(node) || !namespaceOf(node.expression)) return undefined;
    const target = canonical(checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name ?? node.argumentExpression));
    return target?.declarations?.some(decl => ts.isSourceFile(decl) && modules.has(decl)) ? target : undefined;
  }

  function namespaceAlias(decl) {
    if (!decl.initializer || !ts.isIdentifier(decl.name)) return false;
    const module = namespaceOf(decl.initializer);
    if (!module) return false;
    namespaceAliases.set(checker.getSymbolAtLocation(decl.name), module);
    return true;
  }

  function targetSymbol(node) {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (dynamicAliases.has(symbol)) {
        const alias = dynamicAliases.get(symbol);
        if (alias.snapshot) return symbol;
        return alias.commonJsOf ? commonJsDefault(alias.commonJsOf) : canonical(alias);
      }
      const declaration = symbol?.declarations?.find(ts.isImportEqualsDeclaration);
      if (declaration && ts.isExternalModuleReference(declaration.moduleReference)) {
        return commonJsExports.get(dependencies.get(declaration.moduleReference.expression));
      }
      return canonical(symbol);
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
        && !q(node) && namespaceOf(node.expression)) {
      return canonical(checker.getSymbolAtLocation(node.name ?? node.argumentExpression));
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
        && !q(node) && awaitedImport(node.expression)) {
      const call = awaitedImport(node.expression);
      return dynamicImports.get(call).commonJs ? commonJsDefault(call) : canonical(checker.getSymbolAtLocation(node.name ?? node.argumentExpression));
    }
  }

  // Optional chains (`a?.b.c`): the base is tested once, and the rest of the chain is lowered
  // with the base replaced by its defined value. Links already handled read as plain accesses.
  // (`plainLinks`, `chainValues`, `chainCount` and `q` are declared with the function's state:
  // signatures are read before this point.)
  // The checker's type of an expression; inside an optional chain the tested base is defined.
  // A part of an active chain is typed `T | undefined` only because of the chain itself.
  const inChain = node => {
    for (let current = node; current; current = ts.isPropertyAccessExpression(current)
        || ts.isElementAccessExpression(current) || ts.isCallExpression(current) || ts.isNonNullExpression(current)
      ? current.expression : undefined) {
      if (chainValues.has(current)) return true;
    }
    return false;
  };
  const typeAt = node => arrayView(chainValues.size && inChain(node)
    ? checker.getNonNullableType(checker.getTypeAtLocation(node)) : checker.getTypeAtLocation(node));
  function optionalChain(node, locals) {
    // `signal?.throwIfAborted()` and other host calls for their effect (src/host.mjs).
    const hosted = host.optionalCall(node, locals);
    if (hosted) return hosted;
    const links = [];
    for (let current = node; ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)
        || ts.isCallExpression(current) || ts.isNonNullExpression(current); current = current.expression) {
      if (q(current)) links.push(current);
    }
    // `match.groups?.name` is a named capture read, lowered by itself, and so are the reads of
    // `match.indices?.[i]` and `match.indices?.groups?.name`: the chain starts after them.
    const indicesBase = inner => ts.isPropertyAccessExpression(inner) && inner.name.text === 'indices'
      && valueType(typeAt(inner.expression)) === 'match';
    const itself = candidate => {
      const inner = candidate.expression;
      if (indicesBase(inner)) return true;
      if (!ts.isPropertyAccessExpression(inner) || inner.name.text !== 'groups') return false;
      const owner = ts.isNonNullExpression(inner.expression) ? inner.expression.expression : inner.expression;
      return valueType(typeAt(inner.expression)) === 'match' || indicesBase(owner);
    };
    const link = links.reverse().find(candidate => !itself(candidate));
    if (!link) return undefined;
    let base = expression(link.expression, locals);
    // A `T | null | undefined` base: both empty values end the chain.
    if (!definedOf(base.type) && nullishOf(base.type)) {
      base = { type: optionalOf(nullishOf(base.type)), ir: { kind: 'nullish', op: 'flatten', value: base.ir } };
    }
    plainLinks.add(link);
    try {
      const defined = definedOf(base.type);
      if (!defined) return expression(node, locals);
      const name = '__tsr_chain' + chainCount++;
      chainValues.set(link.expression, { type: defined, ir: { kind: 'variable', name } });
      let then;
      try {
        then = expression(node, locals);
      } finally {
        chainValues.delete(link.expression);
      }
      if (then.type === 'void' || then.type === 'bytes' || then.type === 'dataview') {
        fail(node, 'unsupported optional chain result');
      }
      // A dynamic value holds `undefined` itself.
      if (then.type === DYN) return { type: DYN, ir: dynamic.fromOptional({ kind: 'optionalchain', input: base.ir, name, then: then.ir }) };
      const type = definedOf(then.type) ? then.type : optionalOf(then.type);
      if (!type) fail(node, 'unsupported optional chain result');
      return { type, ir: { kind: 'optionalchain', input: base.ir, name, then: then.ir } };
    } finally {
      plainLinks.delete(link);
    }
  }

  // A dynamically typed value is read as the static type TypeScript narrowed it to here.
  function expression(node, locals) {
    let value = lowerExpression(node, locals);
    const removal = value?.ir?.kind === 'mutate' && ['pop', 'shift'].includes(value.ir.op);
    if ((ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))
        && (removal || ['dictget', 'mapget', 'arrayat', 'arraypop'].includes(value?.ir?.kind)) && definedOf(value.type)) {
      const declared = checker.getTypeAtLocation(node);
      // Missing keys add undefined even when the index signature only mentions null.
      if (declared.isUnion() && declared.types.some(t => t.flags & ts.TypeFlags.Null)) {
        value = { type: `nullish<${definedOf(value.type)}>`, ir: removal
          ? { ...value.ir, op: value.ir.op + 'nullable' } : { ...value.ir, nullable: true } };
      }
    }
    const member = ts.isCallExpression(node) ? node.expression : node;
    if ((ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member))
        && !q(member) && awaitedImport(member.expression)) {
      // Read live exports and evaluate call arguments in the awaiting continuation.
      const promise = expression(stripParens(member.expression).expression, locals);
      const name = '__tsr_import_promise';
      value = { type: value.type, ir: { kind: 'bind', name, value: promise.ir,
        effects: [{ kind: 'await', value: { kind: 'variable', name }, fresh: true }], then: value.ir } };
    }
    // An optional dynamic value (an optional property) reads as the value, `undefined` when unset.
    if (value?.type === optionalOf(DYN)) value = { type: DYN, ir: dynamic.fromOptional(value.ir) };
    // The elements of a dynamic array an array method reads.
    if (value?.type === DYN && dynamic.snapshot(node, locals)) return { type: arrayOf(DYN), ir: { kind: 'dyn', op: 'snapshot', args: [value.ir] } };
    if (value?.type === DYN) return dynamic.narrow(value, node);
    return readsCollection(node) ? readShared(value, node) : value;
  }

  // `const items: T[] = new Array(n);` followed at once by a loop that writes every element in
  // order (`for (let i = 0; i < n; i++) { ...; items[i] = value; }`, with nothing else using
  // `items`, `i` or what `n` reads): no hole is ever seen, so the array starts empty and each
  // write appends. Undefined for other uses of `new Array(n)`.
  function filledArray(node) {
    const isArray = callee => ts.isIdentifier(callee) && callee.text === 'Array' && builtin(callee);
    if (!(ts.isNewExpression(node) || ts.isCallExpression(node)) || !isArray(node.expression) || node.arguments?.length !== 1
        || ts.isSpreadElement(node.arguments[0])) return undefined;
    const declaration = node.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== node || !ts.isIdentifier(declaration.name)) return undefined;
    const statement = declaration.parent?.parent;
    if (!statement || !ts.isVariableStatement(statement) || declaration.parent.declarations.length !== 1) return undefined;
    const siblings = statement.parent?.statements;
    const loop = siblings?.[siblings.indexOf(statement) + 1];
    const items = checker.getSymbolAtLocation(declaration.name);
    const length = stripParens(node.arguments[0]);
    if (!loop || !ts.isForStatement(loop) || !loop.initializer || !ts.isVariableDeclarationList(loop.initializer)
        || loop.initializer.declarations.length !== 1) return undefined;
    const counter = loop.initializer.declarations[0];
    if (!ts.isIdentifier(counter.name) || !counter.initializer || !ts.isNumericLiteral(counter.initializer)
        || counter.initializer.text !== '0') return undefined;
    const index = checker.getSymbolAtLocation(counter.name);
    const isIndex = child => ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === index;
    const condition = loop.condition && stripParens(loop.condition);
    if (!condition || !ts.isBinaryExpression(condition) || condition.operatorToken.kind !== K.LessThanToken || !isIndex(stripParens(condition.left))
        || stripParens(condition.right).getText() !== length.getText()) return undefined;
    const step = loop.incrementor && stripParens(loop.incrementor);
    const steps = step && ((ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step)) && step.operator === K.PlusPlusToken
      && isIndex(stripParens(step.operand))
      || ts.isBinaryExpression(step) && step.operatorToken.kind === K.PlusEqualsToken && isIndex(stripParens(step.left))
        && ts.isNumericLiteral(step.right) && step.right.text === '1');
    if (!steps) return undefined;
    const last = ts.isBlock(loop.statement) ? loop.statement.statements.at(-1) : loop.statement;
    if (!last) return undefined;
    const write = ts.isExpressionStatement(last) && stripParens(last.expression);
    if (!write || !ts.isBinaryExpression(write) || write.operatorToken.kind !== K.EqualsToken || !ts.isElementAccessExpression(write.left)
        || !ts.isIdentifier(write.left.expression) || checker.getSymbolAtLocation(write.left.expression) !== items
        || !isIndex(stripParens(write.left.argumentExpression))) return undefined;
    // The length is a name, or the `length` of a name, that nothing in the loop can change.
    const root = ts.isPropertyAccessExpression(length) && length.name.text === 'length' ? stripParens(length.expression) : length;
    if (!ts.isIdentifier(root) && !ts.isNumericLiteral(root)) return undefined;
    const rootSymbol = ts.isIdentifier(root) ? checker.getSymbolAtLocation(root) : undefined;
    if (ts.isIdentifier(root) && !rootSymbol) return undefined;
    let plain = true;
    (function scan(child) {
      if (ts.isBreakStatement(child) || ts.isContinueStatement(child) || ts.isLabeledStatement(child)
          || ts.isFunctionLike(child) || ts.isYieldExpression(child) || ts.isAwaitExpression(child)) plain = false;
      if (ts.isIdentifier(child)) {
        const symbol = checker.getSymbolAtLocation(child);
        if (symbol === items && child !== write.left.expression) plain = false;
        const parent = child.parent;
        if (symbol === index && (ts.isBinaryExpression(parent) && parent.left === child && ts.isAssignmentOperator(parent.operatorToken.kind)
            || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
              && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken))) plain = false;
        // A string's code unit reads also preserve the source length.
        const stringRead = ts.isPropertyAccessExpression(parent) && parent.expression === child
          && ['charAt', 'charCodeAt', 'codePointAt'].includes(parent.name.text)
          && ts.isCallExpression(parent.parent) && parent.parent.expression === parent
          && checker.getTypeAtLocation(child).flags & ts.TypeFlags.StringLike;
        if (rootSymbol && symbol === rootSymbol && root !== length && !(ts.isElementAccessExpression(child.parent) && child.parent.expression === child
            && !ts.isBinaryExpression(child.parent.parent)) && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name.text === 'length')
            && !stringRead) plain = false;
        if (rootSymbol && symbol === rootSymbol && root === length) plain = false;
      }
      ts.forEachChild(child, scan);
    })(loop.statement);
    if (!plain) return undefined;
    const type = valueType(checker.getTypeAtLocation(declaration.name));
    if (!elementOf(type)) return undefined;
    return { type, ir: { kind: 'arrayliteral', type, items: [] } };
  }

  // A shared collection used as one (an element or method read, iterated, spread or given to a
  // built-in) is read from its handle: under its lock where the emitter can, else a copy, exact
  // while nothing changes it (as for a collection field). Other values as they are.
  function readShared(value, node) {
    const info = sharedCollections.size ? sharedCollectionOf(value.type) : undefined;
    if (!info) return value;
    const confined = confinedHandle(node);
    if (confined) confinedStaleCheck(node, confined);
    else staleCheck(node, info.items);
    return consumeShared(value, info);
  }

  // A host operation that has bound the input handles and every subsequent
  // argument can consume the collection immediately, with no intervening call.
  function consumeShared(value, info = sharedCollectionOf(value.type)) {
    if (!info) return value;
    return { type: info.sharedCollection, ir: { kind: 'load', target: { kind: 'field', object: value.ir, field: 'items' } } };
  }

  // The symbol of a `const` local holding a handle to a new collection that no other value can
  // reach: every use of it is a read of the collection, a change made through it, or its
  // return. Only changes made through that name can then change what it holds.
  function confinedHandle(node) {
    let bare = stripParens(node);
    while (ts.isNonNullExpression(bare)) bare = stripParens(bare.expression);
    const symbol = ts.isIdentifier(bare) && checker.getSymbolAtLocation(bare);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !(ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
    if (confinedHandles.has(symbol)) return confinedHandles.get(symbol) ? symbol : undefined;
    const init = stripAssertions(declaration.initializer);
    let confined = ts.isArrayLiteralExpression(init) || ts.isNewExpression(init) || ts.isObjectLiteralExpression(init)
      || ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)
        && ['slice', 'map', 'filter', 'flatMap', 'concat', 'sort', 'reverse'].includes(init.expression.name.text)
        && ts.isArrayLiteralExpression(stripAssertions(init.expression.expression)) === (['sort', 'reverse'].includes(init.expression.name.text));
    let owner = declaration.parent;
    while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
    if (confined && owner) {
      (function scan(child, nested) {
        if (!confined) return;
        if (ts.isIdentifier(child) && child !== declaration.name && checker.getSymbolAtLocation(child) === symbol) {
          let at = child;
          while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent)) at = at.parent;
          const parent = at.parent;
          const receiver = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === at;
          if (nested || !(receiver || readsCollection(child) || ts.isReturnStatement(parent) || readingArgument(at))) confined = false;
          return;
        }
        ts.forEachChild(child, inner => scan(inner, nested || ts.isFunctionLike(inner)));
      })(owner, false);
    }
    confinedHandles.set(symbol, confined);
    return confined ? symbol : undefined;
  }

  // Whether `node` is an argument of a compiled function whose parameter only reads it (see
  // `readingParameter`).
  function readingArgument(node) {
    const call = node.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(node) || call.arguments.some(ts.isSpreadElement)) return false;
    const fn = funcs.get(targetSymbol(stripParens(call.expression)));
    const declaration = fn?.declaration;
    return Boolean(declaration && declaration.body && readingParameter(declaration, call.arguments.indexOf(node)));
  }

  // Whether a function's parameter only reads the collection it is given: every use reads it
  // (an element, a reading method, iteration) or passes it to another such parameter, so the
  // function neither changes nor keeps it.
  function readingParameter(declaration, index, seen = new Set()) {
    const key = declaration.pos + ':' + index;
    if (seen.has(key)) return true;
    seen.add(key);
    const parameter = declaration.parameters[index];
    if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) return false;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let reading = true;
    (function scan(child) {
      if (!reading) return;
      if (ts.isIdentifier(child) && child !== parameter.name && checker.getSymbolAtLocation(child) === symbol) {
        let at = child;
        while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent)) at = at.parent;
        const parent = at.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === at && !CHANGING_METHODS.has(parent.name.text)) return;
        if (ts.isElementAccessExpression(parent) && parent.expression === at && readsCollection(child)) return;
        if (readsCollection(child) && !ts.isPropertyAccessExpression(parent)) return;
        if (ts.isCallExpression(parent) && parent.arguments.includes(at)) {
          const fn = funcs.get(targetSymbol(stripParens(parent.expression)));
          if (fn?.declaration?.body && readingParameter(fn.declaration, parent.arguments.indexOf(at), seen)) return;
        }
        reading = false;
        return;
      }
      ts.forEachChild(child, scan);
    })(declaration.body);
    return reading;
  }

  // The `staleCheck` of a read of a confined handle: only a change made through its own name
  // (while the copy is in use) would be observable.
  function confinedStaleCheck(node, symbol) {
    const context = readContext(node);
    const top = ts.isExpressionStatement(context) ? stripParens(context.expression) : undefined;
    const changes = child => {
      let receiver;
      if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) && CHANGING_METHODS.has(child.expression.name.text)) {
        receiver = child.expression.expression;
      } else if (ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
          && ts.isElementAccessExpression(stripParens(child.left))) {
        receiver = stripParens(child.left).expression;
      } else if (ts.isDeleteExpression(child) && ts.isElementAccessExpression(stripParens(child.expression))) {
        receiver = stripParens(child.expression).expression;
      } else if ((ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
          && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken)) {
        let operand = stripParens(child.operand);
        while (ts.isNonNullExpression(operand)) operand = stripParens(operand.expression);
        if (ts.isElementAccessExpression(operand)) receiver = operand.expression;
      }
      if (!receiver) return false;
      receiver = stripParens(receiver);
      while (ts.isNonNullExpression(receiver)) receiver = stripParens(receiver.expression);
      return ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver) === symbol;
    };
    let changed = false;
    (function scan(child) {
      // The statement's own change happens after its operands are read.
      if (changed) return;
      if (child === top && changes(child)) {
        ts.forEachChild(child, inner => { if (inner !== child.expression || !ts.isCallExpression(child)) scan(inner); });
        if (ts.isCallExpression(child)) child.arguments.forEach(scan);
        return;
      }
      if (changes(child)) changed = true;
      else ts.forEachChild(child, scan);
    })(context);
    if (changed) {
      fail(node, 'reading a shared collection copies it, but the surrounding statement changes it in place while the copy '
        + 'is in use; read it in a separate statement, or copy it explicitly');
    }
  }

  // Whether the value at `node` is used as a collection that is only read: the receiver of a
  // method that does not change it, of `length` or `size`, or of an element read; iterated;
  // spread; or an argument of a built-in function.
  function readsCollection(node) {
    let at = node;
    while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent) || ts.isAsExpression(at.parent)
        || ts.isSatisfiesExpression(at.parent)) at = at.parent;
    const parent = at.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === at) return !CHANGING_METHODS.has(parent.name.text);
    if (ts.isElementAccessExpression(parent) && parent.expression === at) {
      let use = parent;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
      return !(ts.isBinaryExpression(use.parent) && ts.isAssignmentOperator(use.parent.operatorToken.kind) && use.parent.left === use)
        && !ts.isDeleteExpression(use.parent) && !((ts.isPrefixUnaryExpression(use.parent) || ts.isPostfixUnaryExpression(use.parent))
          && (use.parent.operator === K.PlusPlusToken || use.parent.operator === K.MinusMinusToken));
    }
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.expression === at) return true;
    if (ts.isSpreadElement(parent)) return true;
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(at)) {
      // A built-in function or constructor (`Array.from(x)`, `new Set(x)`, `Object.keys(x)`),
      // not a method of another value (`map.set(k, x)` stores the handle).
      const callee = stripParens(parent.expression);
      if (ts.isIdentifier(callee)) return isLibrary(checker.getSymbolAtLocation(callee));
      if (!ts.isPropertyAccessExpression(callee)) return false;
      // SameValue compares a collection's handle, even when its contents agree.
      if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Object'
          && callee.name.text === 'is' && builtin(callee.expression)) return false;
      if (ts.isIdentifier(callee.expression) && isLibrary(checker.getSymbolAtLocation(callee.expression))
          && isLibrary(checker.getSymbolAtLocation(callee.name))) return true;
      // A built-in method that reads what it is given: `concat`, and the bytes of a typed array
      // (`target.set(bytes)`, `decoder.decode(bytes)`), except methods that write into them.
      // Others keep the handle: `map.set(k, x)` stores it, `list.indexOf(x)` compares it.
      if (!isLibrary(checker.getSymbolAtLocation(callee.name))) return false;
      if (callee.name.text === 'concat') return true;
      const own = valueType(checker.getTypeAtLocation(node));
      const argument = sharedCollectionOf(definedOf(own) ?? own);
      return Boolean(argument && typedOf(argument.sharedCollection)) && !['getRandomValues', 'encodeInto', 'read', 'readInto']
        .includes(callee.name.text);
    }
    return false;
  }

  // Calls pad missing arguments with undefined. Keep the original count
  // for functions that observe it, including through lexical arrows.
  const countReaders = new WeakMap();
  const callbackCounts = new WeakMap();
  function readsCount(fn) {
    if (!fn?.body || ts.isArrowFunction(fn)) return false;
    if (!countReaders.has(fn)) {
      function visit(node) {
        if (node !== fn && ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return false;
        return isArgumentCount(node) || ts.forEachChild(node, visit);
      }
      countReaders.set(fn, Boolean(visit(fn)));
    }
    return countReaders.get(fn);
  }
  const argumentParameter = argumentReader(checker);
  function isArgumentCount(node) {
    return ts.isPropertyAccessExpression(node) && node.name.text === 'length'
      && ts.isIdentifier(node.expression) && node.expression.text === 'arguments'
      && !checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
  }
  const countVariants = new Map();
  const countBodies = [];
  const countDispatchers = [];
  function callName(fn, count) {
    // A rest array supplies the dynamic part (including spreads).
    if (fn.rest && count >= fn.params.length - 1) return fn.name;
    if (count === fn.params.length || !(fn.forwardCount || readsCount(fn.declaration))) return fn.name;
    if (!countVariants.has(fn.name)) countVariants.set(fn.name, new Map());
    const variants = countVariants.get(fn.name);
    if (!variants.has(count)) variants.set(count, memberFnName(fn.name.replace(/_+$/u, '') + '_argc_' + count));
    return variants.get(count);
  }

  let superArgumentCount;
  function lowerExpression(node, locals) {
    const position = argumentParameter(node);
    if (position && position.parent === currentFunction && locals.has(checker.getSymbolAtLocation(position.name))) {
      return lowerExpression(position.name, locals);
    }
    if (isArgumentCount(node)) {
      const owner = ts.findAncestor(node, n => ts.isFunctionLike(n) && !ts.isArrowFunction(n));
      if (callbackCounts.has(owner)) return { type: 'f64', ir: numberIr('f64', String(callbackCounts.get(owner))) };
      if (owner && owner === currentFunction) {
        const rest = owner.parameters.at(-1);
        if (rest?.dotDotDotToken) {
          const symbol = checker.getSymbolAtLocation(rest.name);
          const local = locals.get(symbol);
          if (!local || local.changes || parameterAssigned(owner.body, symbol) || superArgumentCount !== undefined) {
            fail(node, 'arguments.length needs the original rest parameter');
          }
          return { type: 'f64', ir: { kind: 'binary', op: '+',
            left: { kind: 'argumentcount', count: owner.parameters.length - 1 },
            right: { kind: 'arraylength', input: { kind: 'variable', name: local.name } } } };
        }
        if (ts.isConstructorDeclaration(owner) && superArgumentCount !== undefined) {
          return { type: 'f64', ir: numberIr('f64', String(superArgumentCount)) };
        }
        return { type: 'f64', ir: { kind: 'argumentcount', count: owner.parameters.length } };
      }
      fail(node.expression, '`arguments` is unsupported in this context');
    }
    if (chainValues.has(node)) return chainValues.get(node);
    const filled = filledArray(node);
    if (filled) return filled;
    const items = arrayItems(node, locals);
    if (items) return items;
    const changed = arrayClassCall(node, locals, false);
    if (changed) return changed;
    if (isFunctionValue(node)) return closureExpression(node, locals);
    if (node.kind === K.ThisKeyword) return thisValue(node);
    if (node.kind === K.SuperKeyword) fail(node, '`super` is only supported in super(...) and super.method() calls');
    if (ts.isClassExpression(node)) fail(node, LOCAL_CLASS);
    if (ts.isCallExpression(node) && dynamicImports.has(node)) return dynamicImport(node);
    const promised = promises.expression(node, locals);
    if (promised) return promised;
    const iterated = generators.expression(node, locals);
    if (iterated) return iterated;
    if (ts.isIdentifier(node) && node.text === 'arguments' && !locals.get(checker.getSymbolAtLocation(node))
        && !checker.getSymbolAtLocation(node)?.declarations?.some(decl => !isDefaultLibrary(decl.getSourceFile()))) {
      fail(node, '`arguments` is unsupported');
    }
    if (ts.isTypeOfExpression(node)) {
      const reason = rejectionReason(node.expression, locals);
      if (reason) return { type: 'text', ir: { kind: 'errorpart', value: reason, part: 'typeof' } };
    }
    if (ts.isBinaryExpression(node) && strictEquality.has(node.operatorToken.kind)) {
      const left = rejectionReason(node.left, locals);
      const right = rejectionReason(node.right, locals);
      if (left || right) {
        if (left && right) return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(node.operatorToken.kind), left, right } };
        const other = left ? node.right : node.left;
        const otherType = valueType(typeAt(other));
        if (!isUndefined(other) && !dynamic.isDynamicNode(other)
            && !(errorRoot && classOf(otherType) === errorRoot.name)
            && !['text', 'f64', 'bool', 'bigint', 'symbol', DYN].includes(otherType)) {
          fail(other, 'a rejection reason can be compared with a primitive, a compiled Error instance or a dynamic value');
        }
        const primitive = promises.errorValue(other, locals);
        return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(node.operatorToken.kind),
          left: left ?? primitive, right: right ?? primitive } };
      }
    }
    // signal?.reason.name skips the whole read for a missing signal. A present
    // signal that has not aborted still throws when reading undefined.name.
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        && q(node.expression) && host.isSignalReason(node.expression)) return optionalChain(node, locals);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'code'
        && libraryResult(typeAt(node.expression), 'DOMException')) {
      const reason = rejectionReason(node.expression, locals);
      if (reason) return { type: 'f64', ir: { kind: 'errorpart', value: reason, part: 'domcode' } };
    }
    if (ts.isPropertyAccessExpression(node) && ['name', 'message'].includes(node.name.text)
        && !primitivePart(node.expression)) {
      const reason = rejectionReason(node.expression, locals);
      if (reason) {
        // An unguarded reason can be a primitive. Its display text isn't a JS property.
        const unknown = checker.getTypeAtLocation(node.expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown);
        if (dataReasons && unknown) {
          // Object properties named name or message need not be strings.
          return { type: DYN, ir: { kind: 'dyn', op: 'get', args: [
            { kind: 'errorpart', value: reason, part: 'data' },
            { kind: 'textliteral', units: Array.from(node.name.text, c => c.charCodeAt(0)) }
          ], null: Boolean(q(node)) } };
        }
        const prefix = q(node) ? 'safe' : unknown ? 'maybe' : '';
        return { type: prefix ? 'optionaltext' : 'text',
          ir: { kind: 'errorpart', value: reason, part: prefix + node.name.text } };
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'stack' && caughtBase(node.expression, locals)
        && typeAt(node.expression).symbol?.name === 'Error') {
      fail(node, 'only the message and name of a built-in caught error are supported');
    }
    if (ts.isIdentifier(node) && locals.get(checker.getSymbolAtLocation(node))?.caught) {
      return caughtValue(node, locals);
    }
    if (host.isSignalReason(node)) {
      return readReason(node, locals, host.signalReason(node, locals));
    }
    if (ts.isNewExpression(node)) {
      const dom = host.domException(node, locals);
      if (dom) return { type: 'error', ir: { kind: 'newerror', ...dom } };
    }
    // Object key enumeration accepts `object`, which normally asks for a dynamic literal.
    // A literal with fixed symbol keys needs its concrete record representation.
    const recordKeys = ts.isObjectLiteralExpression(node) && fixedKeysArgument(node);
    const dynamicValue = !recordKeys && dynamic.expression(node, locals);
    if (dynamicValue) return dynamicValue;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)
        || ts.isNonNullExpression(node)) {
      const chained = optionalChain(node, locals);
      if (chained) return chained;
    }
    if (settledLogical.has(node) && ts.isIdentifier(stripParens(node.left))) {
      // `(x ??= v)` of module state whose statements already ran: the state, now set.
      const binding = symbols.get(targetSymbol(stripParens(node.left)));
      const read = stateRead(stripParens(node.left), binding);
      if (nullishOf(read.type)) return { type: nullishOf(read.type), ir: { kind: 'unwrap', value: { kind: 'unwrap', value: read.ir } } };
      return definedOf(read.type) ? { type: definedOf(read.type), ir: { kind: 'unwrap', value: read.ir } } : read;
    }
    if (settledLogical.has(node)) {
      // `(o.f ??= v)` whose statements already ran (see `logicalAssignment`): the field, now set.
      const left = stripParens(node.left);
      const member = memberAt(left);
      const read = { kind: 'load', target: fieldTarget(left, member, locals) };
      if (nullishOf(member.type)) return { type: nullishOf(member.type), ir: { kind: 'unwrap', value: { kind: 'unwrap', value: read } } };
      return definedOf(member.type) ? { type: definedOf(member.type), ir: { kind: 'unwrap', value: read } } : { type: member.type, ir: read };
    }
    const js = interop.expression(node, locals) ?? host.expression(node, locals);
    if (js) return js;
    const date = dateExpression(node, locals);
    if (date) return date;
    if (ts.isCallExpression(node) && !q(node) && ts.isPropertyAccessExpression(node.expression)
        && !q(node.expression) && node.expression.name.text === 'call') {
      const method = stripParens(node.expression.expression);
      const proto = ts.isPropertyAccessExpression(method) && !q(method) && method.name.text === 'toString'
        && stripParens(method.expression);
      if (proto && ts.isPropertyAccessExpression(proto) && !q(proto) && proto.name.text === 'prototype'
          && ts.isIdentifier(proto.expression) && proto.expression.text === 'Object' && builtin(proto.expression)) {
        return objectTag(node, locals);
      }
    }
    const regexp = regexpExpression(node, locals);
    if (regexp) return regexp;
    const weak = weakExpression(node, locals);
    if (weak) return weak;
    const symbol = symbolExpression(node, locals);
    if (symbol) return symbol;
    if (ts.isCallExpression(node)) {
      const lowered = classCall(node, locals);
      if (lowered) return lowered;
    }
    if (namedAccess(node) && !q(node)) {
      const lowered = memberRead(node, locals);
      if (lowered) return lowered;
      const key = symbolAccess(node);
      if (key) {
        const input = expression(node.expression, locals);
        const field = recordFields(input.type)?.find(candidate => candidate.name === key);
        if (!field) fail(node, 'unknown symbol property');
        return narrowRead({ type: field.type, ir: recordRead(field, input.ir) }, node);
      }
    }
    if (ts.isNewExpression(node)) {
      const lowered = newObject(node, locals);
      if (lowered) return lowered;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword) return instanceOfIr(node, locals);
    if (ts.isElementAccessExpression(node) && !q(node) && objectOf(valueType(typeAt(node.expression)))
        && !sharedCollectionAt(node.expression)) {
      const object = expression(node.expression, locals);
      const access = indexAccess(node, locals);
      if (!access) fail(node, 'computed member access on objects is unsupported');
      const read = { type: dictRead(access.field.type), ir: { kind: 'dictget',
        input: { kind: 'load', target: { kind: 'field', object: object.ir, field: access.field.ir } }, key: access.key } };
      return narrowNullish(narrowRead(read, node), node);
    }
    if (ts.isCallExpression(node) && sharedCollections.size && ts.isPropertyAccessExpression(node.expression)
        && !q(node.expression) && !q(node)
        && ['pop', 'shift', 'unshift', 'splice', 'fill', 'sort', 'reverse'].includes(node.expression.name.text)) {
      const receiver = stripParens(node.expression.expression);
      const info = handleAt(receiver, locals);
      if (info && elementOf(info.sharedCollection)) {
        const op = node.expression.name.text;
        if (op === 'sort' || op === 'reverse') return sharedSort(node, receiver, info, locals);
        if (op !== 'fill') return sharedArrayChange(node, receiver, info, locals);
        // `xs.fill(v)` as a value is the same array.
        const change = sharedArrayChange(node, receiver, info, locals);
        const name = '__tsr_filled' + chainCount++;
        const { target, ...rest } = change.ir;
        return { type: change.type, ir: { kind: 'bind', name, value: target.object,
          effects: [{ ...rest, target: { ...target, object: { kind: 'variable', name } } }], then: { kind: 'variable', name } } };
      }
    }
    // An in-place change (`shift`, `unshift`, `splice`, `fill`) of an array the value model
    // cannot change here is supported on a shared array's handle (see `sharedArrayChange`):
    // the array's kind becomes shared.
    const inPlace = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression) && !q(node)
      && ['shift', 'unshift', 'splice', 'fill'].includes(node.expression.name.text)
      && !(ts.isNewExpression(stripAssertions(node.expression.expression)) || ts.isArrayLiteralExpression(stripAssertions(node.expression.expression))
        || ts.isCallExpression(stripAssertions(node.expression.expression)))
      && shareableKind(valueType(typeAt(node.expression.expression)));
    if (ts.isCallExpression(node)) {
      let lowered;
      try {
        lowered = mapCall(node, locals) ?? regexCall(node, locals) ?? sortCall(node, locals) ?? callbackCall(node, locals)
          ?? builtinCall(node, locals);
      } catch (error) {
        if (!inPlace || !elementOf(inPlace) || error?.shareKind) throw error;
        failShared(node, inPlace, `${node.expression.name.text} changes the array in place; supported on shared arrays`);
      }
      if (lowered) return lowered;
    }
    if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) {
      const lowered = matchRead(node, locals);
      if (lowered) return lowered;
    }
    function pair(left, right, type, operator, result = type) {
      if (left.type !== type || right.type !== type) {
        fail(node, 'unsupported operand types for ' + operator
          + uncheckedHint(node, [left, right].some(side => definedOf(side.type) === type)));
      }
      return { type: result, ir: { kind: 'binary', op: operator, left: left.ir, right: right.ir } };
    }
    if (ts.isNumericLiteral(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) {
      const literal = leafLiteral(node);
      return { type: literal.type, ir: { kind: 'literal', ...literal } };
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const units = Array.from({ length: node.text.length }, (_, index) => node.text.charCodeAt(index));
      return { type: 'text', ir: { kind: 'textliteral', units } };
    }
    const namespaceIndex = ts.isElementAccessExpression(node) && !q(node) && ts.isStringLiteralLike(node.argumentExpression)
      && (namespaceOf(node.expression) || awaitedImport(node.expression));
    if (ts.isElementAccessExpression(node) && !q(node) && !namespaceIndex) {
      const input = expression(node.expression, locals);
      const index = expression(node.argumentExpression, locals);
      if (index.type === 'symbol' && mapOf(input.type)?.[0] === 'symbol' && symbolDictionary(node.expression)) {
        const value = mapOf(input.type)[1];
        return presentRead(node, node.expression, { type: definedOf(value) ? value : optionalOf(value),
          ir: { kind: 'mapget', input: input.ir, key: index.ir } });
      }
      if (tupleOf(input.type)) {
        const position = stripParens(node.argumentExpression);
        const field = ts.isNumericLiteral(position) && tupleOf(input.type)[Number(position.text)];
        if (!field || !Number.isInteger(Number(position.text))) fail(node, 'a tuple is read by a literal index within its length');
        return { type: field.type, ir: { kind: 'field', input: input.ir, name: field.name } };
      }
      if ((index.type === 'text' || index.type === 'f64') && dictOf(input.type)) {
        const key = index.type === 'f64' ? { kind: 'numbertext', value: index.ir } : index.ir;
        return presentRead(node, node.expression, { type: dictRead(input.type), ir: { kind: 'dictget', input: input.ir, key } });
      }
      if (index.type === 'f64' && elementOf(input.type)) {
        const read = { kind: 'arrayat', input: input.ir, index: index.ir };
        // A literal index of a required tuple element is always present.
        if (tupleElement(node) && elementRead(input.type) !== elementOf(input.type)) {
          return { type: elementOf(input.type), ir: { kind: 'unwrap', value: read } };
        }
        return { type: elementRead(input.type), ir: read };
      }
      if (index.type === 'f64' && input.type === 'text') {
        // `text[i]`: the code unit at an integral index inside the string, else `undefined`.
        return { type: 'optionaltext', ir: { kind: 'textop', op: 'index', input: input.ir, args: [index.ir] } };
      }
      if (index.type === 'f64' && numericTyped(input.type)) {
        return { type: 'optionalnumber', ir: { kind: 'typedat', input: input.ir, index: index.ir, float: floatTyped(input.type) } };
      }
      const members = unionOf(input.type);
      if (index.type === 'f64' && members?.every(member => member === 'host<buffer>' || elementOf(member) === 'f64' || numericTyped(member))) {
        const name = '__tsr_indexed' + chainCount++;
        const held = input.ir.kind === 'variable' ? input.ir : { kind: 'variable', name };
        const read = member => {
          const array = { kind: 'union', op: 'get', value: held, type: member };
          if (member === 'host<buffer>') return { kind: 'host', op: 'buffer.optionalGet', args: [array, index.ir] };
          return numericTyped(member) ? { kind: 'typedat', input: array, index: index.ir, float: floatTyped(member) }
            : { kind: 'arrayat', input: array, index: index.ir };
        };
        const result = members.slice(0, -1).reduceRight((no, member) => ({ kind: 'conditional',
          test: { kind: 'union', op: 'is', value: held, type: member }, yes: read(member), no }), read(members.at(-1)));
        return { type: 'optionalnumber', ir: held === input.ir ? result : { kind: 'bind', name, value: input.ir, then: result } };
      }
      const keyed = recordOf(input.type) && ['text', 'symbol'].includes(index.type) && recordKeyRead(node, input, index, locals);
      if (keyed) return keyed;
      if (input.type !== 'bytes' || index.type !== 'f64') fail(node, 'expected a Uint8Array and a numeric index');
      return { type: 'optionalnumber', ir: { kind: 'byteat', input: input.ir, index: index.ir } };
    }
    if (ts.isArrayLiteralExpression(node)) {
      const contextual = checker.getContextualType(node);
      // A literal is a new array; where a shared handle is expected, `coerce` makes one for it.
      let type = contextual && unshared(valueType(contextual));
      if (definedOf(type)) type = definedOf(type);
      // An array where an iterable is expected: its elements are the iterated values.
      if (yieldedOf(type)) type = arrayOf(yieldedOf(type));
      // An array literal where a union with an array member is expected is that member.
      if (unionArray(type)) type = unionArray(type);
      if (!tupleOf(type) && !elementOf(type)) type = unshared(valueType(checker.getTypeAtLocation(node))) ?? type;
      if (tupleOf(type)) {
        const fields = tupleOf(type);
        if (node.elements.length !== fields.length || node.elements.some(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item))) {
          fail(node, 'a tuple literal must list every element');
        }
        const values = node.elements.map((item, index) => coerce(owned(expression(item, locals), item), fields[index].type, item));
        return { type, ir: { kind: 'recordliteral', type, fields: values } };
      }
      if (!elementOf(type)) type = unshared(valueType(checker.getTypeAtLocation(node)));
      if (!elementOf(type)) fail(node, 'array literal needs a supported element type; annotate it');
      // TypeScript may infer either supertype for a list mixing structurally
      // compatible Buffers and Uint8Arrays. Preserve the actual byte views.
      if (ts.isVariableDeclaration(node.parent) && !node.parent.type
          && ['host<buffer>', 'typed<u8>'].includes(unshared(elementOf(type))) && node.elements.length > 1) {
        const items = new Set(node.elements.map(item => ownedType(typeAt(item))));
        if (items.size === 2 && items.has('host<buffer>') && [...items].some(item => unshared(item) === 'typed<u8>')) {
          type = arrayOf(unionType([...items]));
        }
      }
      return { type, ir: arrayElements(node.elements, type, locals) };
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Symbol'
        && builtin(node.expression)) {
      if (node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement)) fail(node, 'Symbol() takes one description');
      const [arg] = node.arguments;
      if (!arg || stripParens(arg).kind === K.UndefinedKeyword
          || ts.isIdentifier(stripParens(arg)) && stripParens(arg).text === 'undefined' && builtin(stripParens(arg))) {
        return { type: 'symbol', ir: { kind: 'symbolnew' } };
      }
      // `Symbol(description)` converts the description with ToString.
      const description = toText(expression(arg, locals), arg);
      return { type: 'symbol', ir: { kind: 'symbolcall', op: 'described', args: [description] } };
    }
    if (ts.isTypeOfExpression(node)) {
      const word = text => ({ kind: 'textliteral', units: Array.from(text, char => char.charCodeAt(0)) });
      // A host API or a global the host lacks (`typeof process`, `typeof process.cwd`): known
      // at compile time, as in a comparison (see `hostTypeof`).
      const hosted = hostTypeof(node.expression);
      if (hosted) return { type: 'text', ir: word(hosted) };
      // `typeof value` as a string: decided by the Rust type, and for an optional by which
      // value (if any) it holds.
      const value = expression(node.expression, locals);
      if (value.thenTags) return { type: 'text', ir: promises.getterTypeof(value, node.expression, word) };
      const kindOf = type => type === 'unit' ? 'undefined' : type === 'f64' ? 'number' : type === 'bool' ? 'boolean' : type === 'text' ? 'string'
        : type === 'bigint' ? 'bigint' : type === 'symbol' ? 'symbol' : fnOf(type) || funcOf(type) ? 'function' : 'object';
      const union = unionAt(value.type);
      if (union) return { type: 'text', ir: unionTypeof(value, union, node.expression, word) };
      if (nullishOf(value.type)) {
        const test = { kind: 'isundefined', value: value.ir, negate: false };
        const isNull = { kind: 'nullish', op: 'isnull', value: value.ir };
        const defined = word(kindOf(nullishOf(value.type)));
        return { type: 'text', ir: { kind: 'conditional', test, yes: word('undefined'), no: kindOf(nullishOf(value.type)) === 'object'
          ? defined : { kind: 'conditional', test: isNull, yes: word('object'), no: defined } } };
      }
      if (definedOf(value.type)) {
        const declared = checker.getTypeAtLocation(node.expression);
        const empty = (declared.isUnion() ? declared.types : [declared]).some(part => part.flags & ts.TypeFlags.Null)
          ? 'object' : 'undefined';
        return { type: 'text', ir: { kind: 'conditional', test: { kind: 'isundefined', value: value.ir, negate: false },
          yes: word(empty), no: word(kindOf(definedOf(value.type))) } };
      }
      if (value.type === 'undefined') return { type: 'text', ir: word(value.null ? 'object' : 'undefined') };
      if (!isPure(node.expression)) fail(node, 'typeof of an expression with side effects is unsupported');
      return { type: 'text', ir: word(kindOf(value.type)) };
    }
    if (ts.isNonNullExpression(node)) {
      const value = expression(node.expression, locals);
      // `x!.f` in a try block with a catch clause: reading `f` of `undefined` (or `null`) throws
      // a TypeError the catch clause sees.
      const read = (definedOf(value.type) || nullishOf(value.type)) && insideCaughtBlock(node) && readProperty(node);
      if (read !== undefined && read !== false) {
        const units = text => ({ kind: 'textliteral', units: Array.from(text, char => char.charCodeAt(0)) });
        const expect = (ir, empty) => ({ kind: 'expect', value: ir, error: { kind: 'newerror', name: 'TypeError',
          message: units(`Cannot read properties of ${empty} (reading '${read}')`) } });
        if (nullishOf(value.type)) return { type: nullishOf(value.type), ir: expect(expect(value.ir, 'undefined'), 'null') };
        return { type: definedOf(value.type), ir: expect(value.ir, 'undefined') };
      }
      if (nullishOf(value.type)) {
        if (insideCaughtBlock(node)) fail(node, 'a non-null assertion inside a try block with a catch clause is unsupported');
        return { type: nullishOf(value.type), ir: { kind: 'unwrap', value: { kind: 'unwrap', value: value.ir } } };
      }
      if (definedOf(value.type)) {
        // The native code panics where JavaScript continues with `undefined` (and may throw a
        // TypeError later); a catch clause could observe the difference.
        if (insideCaughtBlock(node) && !checkedHandlerRead(node, value)) fail(node, 'a non-null assertion inside a try block with a catch clause is unsupported');
        return { type: definedOf(value.type), ir: { kind: 'unwrap', value: value.ir } };
      }
      return value;
    }
    if (isUndefined(node)) return { type: 'undefined', ir: null, null: stripParens(node).kind === K.NullKeyword };
    // `Object.create(null)` typed as a dictionary: an empty object without a prototype (a
    // dictionary inherits nothing either).
    if (ts.isCallExpression(node) && node.arguments.length === 1 && node.arguments[0].kind === K.NullKeyword
        && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'create'
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object' && builtin(node.expression.expression)) {
      const contextual = checker.getContextualType(node);
      const type = contextual && unshared(definedOf(valueType(contextual)) || valueType(contextual));
      if (mapOf(type)?.[0] === 'symbol' && symbolIndex(checker.getNonNullableType(contextual))) {
        return { type, ir: { kind: 'mapliteral', type, entries: [] } };
      }
      if (!dictOf(type)) fail(node, 'Object.create(null) must be typed as a dictionary (Record<string, T>)');
      return { type, ir: { kind: 'dictliteral', type, entries: [] } };
    }
    if (ts.isObjectLiteralExpression(node)) {
      const contextual = checker.getContextualType(node);
      // A literal of a shared kind is a plain dictionary that `coerce` puts in a handle.
      let type = contextual && unshared(valueType(contextual));
      if (definedOf(type)) type = definedOf(type);
      if (nullishOf(type)) type = nullishOf(type);
      // An iterator written by hand, where an iterator is expected.
      if (generatorParts(type ?? '')) return generators.objectIterator(node, locals, type);
      if (!type && symbolDictionary(node)) type = unshared(valueType(checker.getTypeAtLocation(node)));
      if (mapOf(type)?.[0] === 'symbol') {
        const value = mapOf(type)[1];
        if (node.properties.length === 1 && ts.isSpreadAssignment(node.properties[0])) {
          const source = node.properties[0].expression;
          if (!symbolDictionary(source) || isCollection(value)) fail(source, 'only symbol dictionaries without nested collections can be copied here');
          const input = readShared(expression(source, locals), source);
          if (input.type !== type) fail(source, 'a symbol dictionary spread must preserve its value type');
          return { type, ir: { kind: 'mapcopy', input: input.ir } };
        }
        const entries = node.properties.map(property => {
          if (!ts.isPropertyAssignment(property) || !ts.isComputedPropertyName(property.name)) {
            fail(property, 'a symbol dictionary needs computed symbol properties');
          }
          const key = property.name.expression;
          return { key: coerce(expression(key, locals), 'symbol', key),
            value: coerce(owned(expression(property.initializer, locals), property.initializer), value, property.initializer) };
        });
        return { type, ir: { kind: 'mapliteral', type, entries } };
      }
      if (dictOf(type)) {
        const entries = node.properties.map(property => {
          if (ts.isShorthandPropertyAssignment(property)) {
            const key = property.name.text;
            const symbol = checker.getShorthandAssignmentValueSymbol(property);
            const local = symbol && locals.get(symbol);
            const binding = symbol && symbols.get(canonical(symbol));
            let read;
            if (local) read = owned({ type: local.type, ir: { kind: 'variable', name: local.name } }, property.name, symbol);
            else if (binding?.state) read = owned(stateRead(property.name, binding), property.name);
            else if (binding?.data) {
              usedData.add(binding);
              read = { type: binding.type, ir: { kind: 'variable', name: binding.irName } };
            } else if (symbol && funcs.get(canonical(symbol))) read = functionReference(funcs.get(canonical(symbol)), property.name);
            else fail(property, 'shorthand property must name a local, a module function or module data');
            const value = coerce(read, dictOf(type), property);
            return { key: Array.from({ length: key.length }, (_, i) => key.charCodeAt(i)), value };
          }
          if (!ts.isPropertyAssignment(property)
              || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name))) {
            fail(property, 'dictionary literals support plain properties with literal keys only');
          }
          const key = ts.isNumericLiteral(property.name) ? String(Number(property.name.text)) : property.name.text;
          if (key === '__proto__') fail(property, '__proto__ in an object literal sets the prototype; unsupported');
          const value = coerce(owned(expression(property.initializer, locals), property.initializer), dictOf(type), property);
          return { key: Array.from({ length: key.length }, (_, i) => key.charCodeAt(i)), value };
        });
        return { type, ir: { kind: 'dictliteral', type, entries } };
      }
      if (!recordOf(type)) type = valueType(checker.getTypeAtLocation(node));
      const fields = recordFields(type);
      if (!fields) fail(node, 'object literal does not have a supported record type');
      const fieldOf = name => fields.find(field => field.name === name);
      // Each field's value so far, composed in source order (spreads included).
      const current = new Map();
      const assign = (name, value, property) => {
        const previous = current.get(name);
        if (previous && !previous.pure) fail(property, 'a property value that is later overwritten must be side-effect free');
        // An override keeps the property's enumeration position but evaluates at
        // the later write. Enumeration order is tracked separately by noteLiteralOrder.
        current.delete(name);
        current.set(name, value);
      };
      const plainValue = property => {
        if (ts.isMethodDeclaration(property)) {
          if (property.asteriskToken || property.modifiers?.length || property.questionToken) {
            fail(property, 'object literal methods must be plain (not async, generator or optional)');
          }
          return { value: owned(closureExpression(property, locals), property), pure: true };
        }
        if (ts.isShorthandPropertyAssignment(property)) {
          // `{ name }` names the property; the value is the binding the checker resolves.
          const symbol = checker.getShorthandAssignmentValueSymbol(property);
          const local = symbol && locals.get(symbol);
          if (!local) {
            // `{ double }` of a module function (a function value), module data or state.
            const fn = symbol && funcs.get(canonical(symbol));
            if (fn) return { value: functionReference(fn, property.name), pure: true };
            const binding = symbol && symbols.get(canonical(symbol));
            if (binding?.state) return { value: owned(stateRead(property.name, binding), property.name), pure: false };
            if (binding?.data) {
              usedData.add(binding);
              return { value: { type: binding.type, ir: { kind: 'variable', name: binding.irName } }, pure: true };
            }
            fail(property, 'shorthand property must name a local binding, a module function or module data');
          }
          const narrowed = definedOf(local.type) && !mayBeEmpty(checker.getTypeAtLocation(property.name))
            ? { type: definedOf(local.type), ir: { kind: 'unwrap', value: { kind: 'variable', name: local.name } } }
            : { type: local.type, ir: { kind: 'variable', name: local.name } };
          return { value: owned(narrowed, property.name, symbol), pure: true };
        }
        return { value: owned(expression(property.initializer, locals), property.initializer), pure: isPure(property.initializer) };
      };
      const plainName = property => {
        if (property.name && ts.isComputedPropertyName(property.name)) {
          const key = symbolField(property.name.expression);
          if (key && (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property))) return key;
        }
        if (!(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property) || ts.isMethodDeclaration(property))
            || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
          fail(property, 'object literals support plain, shorthand, method and spread properties only');
        }
        return property.name.text;
      };
      // Where a field's value comes from, for the presence facts above: a written value that may
      // be `undefined` is an explicit `undefined`; a copied field is whatever its source is.
      const written = value => ({ facts: mayBeUndefined(value.type) ? ['undefined'] : [], edges: [] });
      const MISSING = { facts: ['missing'], edges: [] };
      const seen = new Set();
      for (const property of node.properties) {
        if (ts.isSpreadAssignment(property)) {
          const spread = stripAssertions(property.expression);
          if (ts.isConditionalExpression(spread)) {
            // `...(test ? { a } : {})`: each field the branches name takes the branch's value.
            const branches = [stripAssertions(spread.whenTrue), stripAssertions(spread.whenFalse)];
            if (!branches.every(ts.isObjectLiteralExpression) || !isPure(spread.condition)) {
              fail(spread, 'conditional spreads need object literal branches and a side-effect-free test');
            }
            const test = condition(spread.condition, locals);
            if (test.type !== 'bool') fail(spread.condition, 'conditional spread requires a boolean test');
            const named = new Set(branches.flatMap(branch => branch.properties.map(plainName)));
            for (const name of named) {
              const field = fieldOf(name);
              if (!field) fail(property, 'property is not part of the record type: ' + name);
              const origins = [], flags = [];
              const pick = branch => {
                const found = branch.properties.find(candidate => plainName(candidate) === name);
                if (found) {
                  flags.push(() => TRUE);
                  const { value } = plainValue(found);
                  origins.push(written(value));
                  return coerce(value, field.type, found);
                }
                const previous = current.get(name);
                flags.push(previous ? previous.own ?? (() => TRUE) : () => FALSE);
                if (previous) {
                  origins.push(previous.origin ?? MISSING);
                  return previous.ir;
                }
                origins.push(MISSING);
                if (definedOf(field.type)) return { kind: 'undefined', type: field.type };
                fail(property, 'missing property ' + name);
              };
              const [yes, no] = [pick(branches[0]), pick(branches[1])];
              const ir = yes.kind === 'undefined' && no.kind === 'undefined' ? yes
                : { kind: 'conditional', test: test.ir, yes, no };
              const own = () => {
                const [left, right] = flags.map(flag => flag());
                if (left === right) return left;
                if (left === TRUE && right === FALSE) return test.ir;
                if (left === FALSE && right === TRUE) return { kind: 'unary', op: '!', value: test.ir };
                return { kind: 'conditional', test: test.ir, yes: left, no: right };
              };
              current.set(name, { ir, pure: false, origin: joinOrigins(...origins), own });
            }
            continue;
          }
          if (!isPure(spread)) fail(spread, 'spread source must be a side-effect-free read');
          const input = expression(spread, locals);
          const sourceFields = recordFields(input.type);
          if (!sourceFields) fail(spread, 'only records can be spread into a record');
          if (sharedRecordOf(input.type) && sourceFields.some(field => isCollection(definedOf(field.type) ?? field.type))) {
            // JavaScript copies the fields the object has now, sharing its collections and
            // skipping a missing optional field.
            fail(spread, 'spreading an object whose fields change is unsupported when a field is an array, dictionary, Map or Set');
          }
          const sourceType = checker.getNonNullableType(checker.getTypeAtLocation(spread));
          for (const sourceField of sourceFields) {
            const field = fieldOf(sourceField.name);
            if (!field) continue;
            const read = { type: sourceField.type, ir: recordRead(sourceField, input.ir) };
            const previous = current.get(field.name);
            const key = presenceKey(input.type, sourceField.name);
            const copied = { facts: [], edges: mayBeUndefined(sourceField.type) ? [key] : [] };
            // A required property is always present: the spread copies it, `undefined` or not.
            const optional = Boolean(recordProperty(sourceType, sourceField.name)?.flags & ts.SymbolFlags.Optional);
            const own = () => optional ? ownField(input.type, sourceField, input.ir) : TRUE;
            if (definedOf(sourceField.type) && previous && optional) {
              // An absent optional source field leaves the earlier value in place (decided with
              // the program's presence facts once lowering ends; see `decideSpreads`).
              const fallback = { kind: 'bytefallback', left: read.ir, right: previous.ir };
              spreadSites.push({ key, node: spread, fallback, read, input, field: sourceField, target: field.type });
              current.set(field.name, { ir: fallback, pure: previous.pure, origin: joinOrigins(previous.origin ?? MISSING, copied),
                own: () => previous.own ? { kind: 'binary', op: '||', left: previous.own(), right: own() } : TRUE });
            } else {
              assign(field.name, { ir: coerce(read, field.type, spread), pure: true, origin: copied, own }, property);
            }
          }
          continue;
        }
        const name = plainName(property);
        if (seen.has(name) && !symbolNames.has(name)) fail(property, 'repeated property');
        seen.add(name);
        const field = fieldOf(name);
        if (!field) fail(property, 'property is not part of the record type');
        const { value, pure } = plainValue(property);
        assign(name, { ir: coerce(value, field.type, property), pure, origin: written(value) }, property);
      }
      noteLiteralOrder(type, node, fields, plainName);
      const values = fields.map(field => {
        const value = current.get(field.name);
        if (mayBeUndefined(field.type)) notePresence(presenceKey(type, field.name), value?.origin ?? MISSING);
        if (value) return value.ir;
        if (definedOf(field.type) || nullishOf(field.type)) return { kind: 'undefined', type: field.type };
        fail(node, 'missing property ' + field.name);
      });
      // Rust initializes this record in its declared field order. Save the prefix
      // of source expressions before the longest suffix already in that order.
      // Constants can be placed directly, even if a literal has thousands of fields.
      const positions = new Map(fields.map((field, index) => [field.name, index]));
      const order = [...current.keys()].map(name => positions.get(name))
        .filter(index => !['literal', 'textliteral', 'nonfinite', 'undefined'].includes(values[index].kind));
      let prefix = order.length;
      while (prefix && (prefix === order.length || order[prefix - 1] < order[prefix])) prefix--;
      let ir = recordLiteral(type, values, key => current.has(key) ? current.get(key).own?.() ?? TRUE : FALSE);
      for (let i = prefix - 1; i >= 0; i--) {
        const index = order[i];
        const name = '__tsr_property' + chainCount++;
        ir = { kind: 'bind', name, value: values[index], then: ir };
        values[index] = { kind: 'move', name };
      }
      return { type, ir };
    }
    if (ts.isPropertyAccessExpression(node) && !q(node)
        && !namespaceOf(node.expression)
        && !awaitedImport(node.expression)
        && dictOf(unshared(valueType(typeAt(node.expression))) ?? '')) {
      const input = expression(node.expression, locals);
      const key = node.name.text;
      return presentRead(node, node.expression, { type: dictRead(input.type), ir: { kind: 'dictget', input: input.ir,
        key: { kind: 'textliteral', units: Array.from({ length: key.length }, (_, i) => key.charCodeAt(i)) } } });
    }
    if (ts.isPropertyAccessExpression(node) && !q(node)
        && !namespaceOf(node.expression)
        && !awaitedImport(node.expression)
        && (recordOf(valueType(typeAt(node.expression)) ?? '') || settledVariant(typeAt(node.expression)))) {
      const input = expression(node.expression, locals);
      const field = recordFields(input.type)?.find(candidate => candidate.name === node.name.text);
      if (!field) fail(node, 'unknown record field ' + node.name.text);
      const read = recordRead(field, input.ir);
      if (field.name === 'reason' && settledTypes.has(input.type)) {
        return readReason(node, locals, { kind: 'unwrap', value: read });
      }
      if (field.name === 'value' && settledTypes.has(input.type)) {
        if (nullishOf(field.type)) return narrowNullish({ type: field.type, ir: read }, node);
        if (settledTypes.get(input.type) === 'void') return { type: 'unit', ir: { kind: 'unwrap', value: read } };
      }
      // A narrowed optional field (records never change, so the narrowing holds).
      const narrowed = definedOf(field.type) && ownedType(checker.getTypeAtLocation(node));
      if (narrowed && narrowed === definedOf(field.type) && narrowed !== DYN) return { type: narrowed, ir: { kind: 'unwrap', value: read } };
      // A union field read where TypeScript narrowed it (`r.m ? r.m.length : 0`).
      if (unionAt(field.type) && !nullishOf(field.type) && isPure(node)) return narrowUnion({ type: field.type, ir: read }, node);
      return { type: field.type, ir: read };
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'size' && !q(node)
        && keyOf(unshared(valueType(typeAt(node.expression))) ?? '')) {
      const input = expression(node.expression, locals);
      return { type: 'f64', ir: { kind: 'mapsize', input: input.ir } };
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && !q(node)
        && !symbols.has(targetSymbol(node))) {
      const input = expression(node.expression, locals);
      if (input.type === 'bytes' || input.type === 'text') {
        return { type: 'f64', ir: { kind: input.type === 'bytes' ? 'bytelength' : 'textlength', input: input.ir } };
      }
      if (elementOf(input.type) || numericTyped(input.type)) return { type: 'f64', ir: { kind: 'arraylength', input: input.ir } };
      if (unionOf(input.type)?.every(member => member === 'text' || member === 'host<buffer>'
          || elementOf(member) || numericTyped(member))) {
        return { type: 'f64', ir: { kind: 'union', op: 'length', value: input.ir, type: 'f64' } };
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'byteLength' && !q(node)
        && !symbols.has(targetSymbol(node))) {
      const input = expression(node.expression, locals);
      if (input.type === 'bytes' || input.type === 'dataview') {
        const bytes = input.type === 'dataview' && input.ir.kind === 'dataview' ? input.ir.input : input.ir;
        if (input.type === 'dataview' && input.ir.kind !== 'dataview') fail(node, 'byteLength of a DataView parameter is unsupported');
        return { type: 'f64', ir: { kind: 'bytelength', input: bytes } };
      }
      if (typedOf(input.type)) {
        const length = { kind: 'arraylength', input: input.ir };
        const size = { u8: 1, view: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f16: 2, f32: 4, f64: 8 }[typedOf(input.type)];
        return { type: 'f64', ir: size === 1 ? length
          : { kind: 'binary', op: '*', left: length, right: { kind: 'literal', type: 'f64', value: String(size) } } };
      }
    }
    const constant = numericConstant(node);
    if (constant !== undefined) return { type: 'f64', ir: numberIr('f64', constant) };
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || namespaceIndex) {
      const symbol = targetSymbol(node);
      const local = locals.get(symbol);
      if (local?.viewOf) return viewValue(local);
      if (local) {
        const read = { type: local.type, ir: local.cell ? { kind: 'cellget', cell: { kind: 'variable', name: local.name } }
          : { kind: 'variable', name: local.name } };
        if (local.type === 'error') return readReason(node, locals, read.ir);
        if (local.type === 'unit') return { type: 'undefined', ir: null };
        if (local.type === 'nullunit') return { type: 'undefined', ir: null, null: true };
        // A closure can invalidate narrowing by assigning the binding. Merely
        // changing a field never changes whether the enclosing record exists.
        if (local.cell && (!definedOf(local.type) || reboundByClosure.has(symbol)
            || !symbol.valueDeclaration || ts.getContainingFunction(node) !== ts.getContainingFunction(symbol.valueDeclaration))) return read;
        if (nullishOf(local.type) && ts.isIdentifier(node)) return narrowNullish(read, node);
        if (unionAt(local.type) && ts.isIdentifier(node)) return narrowUnion(read, node);
        // TypeScript proved this read of an optional local is defined (for example after an
        // `=== undefined` early return). Trust only narrowing of a declared `T | undefined`.
        const declared = checker.getTypeOfSymbol(symbol);
        if (definedOf(local.type) && ts.isIdentifier(node)
            && (mayBeEmpty(declared) || declared.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter))
            && !mayBeEmpty(checker.getTypeAtLocation(node))) {
          return { type: definedOf(local.type), ir: { kind: 'unwrap', value: read.ir } };
        }
        return read;
      }
      const binding = symbols.get(symbol);
      if (!binding && funcs.get(symbol)) return functionReference(funcs.get(symbol), node);
      if (!binding && namespaceOf(node)) {
        // A module namespace object is a live view of the module's bindings, with its own
        // identity; only its members (`ns.name`) are compiled.
        fail(node, 'a module namespace object used as a value is unsupported; read its members (ns.name) or import the names');
      }
      if (!binding) fail(node, 'unsupported expression; expected an initialized scalar binding or namespace constant');
      if (binding.state) return stateRead(node, binding);
      if (binding.data) {
        usedData.add(binding);
        return { type: binding.type, ir: { kind: 'variable', name: binding.irName } };
      }
      const useLocalConstant = binding.module === source && node.getSourceFile() === source
        && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
            const literal = binding.type === 'text' ? { kind: 'textliteral', units: binding.units }
        : numberIr(binding.type, binding.value);
      return { type: binding.type, ir: useLocalConstant ? { kind: 'variable', name: binding.name }
        : { kind: 'group', value: literal } };
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && builtin(node.expression)
        && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(node.expression.text)) {
      return newCollection(node, locals);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && builtin(node.expression)
        && TYPED_ARRAYS.has(node.expression.text)) {
      return newTyped(node, locals);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && builtin(node.expression)
        && node.expression.text === 'ArrayBuffer') {
      // A fixed-length buffer of zero bytes; resizable buffers (`maxByteLength`) are unsupported.
      const args = node.arguments ?? [];
      if (args.length !== 1 || ts.isSpreadElement(args[0])) fail(node, 'new ArrayBuffer takes one length (resizable buffers are unsupported)');
      const length = expression(args[0], locals);
      if (length.type !== 'f64') fail(args[0], 'an ArrayBuffer length must be a number');
      return { type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>', length: length.ir, buffer: true } };
    }
    if (ts.isBigIntLiteral(node)) {
      return { type: 'bigint', ir: { kind: 'literal', type: 'bigint', value: BigInt(node.text.slice(0, -1).replaceAll('_', '')).toString() } };
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === 'DataView' && builtin(node.expression)) {
      const args = node.arguments ?? [];
      const properties = ['buffer', 'byteOffset', 'byteLength'];
      if (args.length === 1 && !ts.isSpreadElement(args[0]) && !isBufferRead(args[0]) && isArrayBuffer(checker.getTypeAtLocation(args[0]))) {
        // A view of a whole ArrayBuffer: its bytes.
        const input = expression(args[0], locals);
        if (input.type === 'bytes') return { type: 'dataview', ir: { kind: 'dataview', input: input.ir } };
        if (input.type !== 'typed<u8>') fail(args[0], 'expected an ArrayBuffer');
        return { type: 'dataview', ir: { kind: 'dataview', input: { kind: 'byteview', input: input.ir } } };
      }
      if (args.length === 1 && ts.isPropertyAccessExpression(args[0]) && !q(args[0]) && args[0].name.text === 'buffer'
          && ts.isIdentifier(args[0].expression)) {
        // The whole buffer of an owned Uint8Array is exactly its bytes.
        const input = expression(args[0].expression, locals);
        if (input.type !== 'typed<u8>') fail(node, 'new DataView(x.buffer) requires an owned Uint8Array (a borrowed one may be a window of a larger buffer)');
        return { type: 'dataview', ir: { kind: 'dataview', input: { kind: 'byteview', input: input.ir } } };
      }
      const window = dataViewWindow(node);
      if (window) {
        // A window of the bytes: `new DataView(x.buffer, x.byteOffset + offset, length?)`, or
        // `new DataView(x.buffer, offset, length?)` of owned bytes (which start their buffer).
        const input = expression(window.bytes, locals);
        if (input.type !== 'bytes' && input.type !== 'typed<u8>') fail(window.bytes, 'DataView requires a Uint8Array');
        if (!window.relative && !window.buffer && input.type !== 'typed<u8>') {
          fail(node, 'a DataView offset into a borrowed Uint8Array must add its byteOffset (x.byteOffset + offset)');
        }
        const number = arg => {
          const value = expression(arg, locals);
          if (value.type !== 'f64') fail(arg, 'DataView offsets and lengths must be numbers');
          return value.ir;
        };
        const bytes = input.type === 'bytes' ? input.ir : { kind: 'byteview', input: input.ir };
        const ir = { kind: 'bytewindow', input: bytes, offset: window.offset ? number(window.offset) : numberIr('f64', '0'),
          whole: Boolean(window.buffer) || input.type === 'typed<u8>' };
        if (window.length) ir.length = number(window.length);
        return { type: 'dataview', ir: { kind: 'dataview', input: ir } };
      }
      if (node.typeArguments || args.length !== properties.length ||
          args.some((arg, index) => !ts.isPropertyAccessExpression(arg) || q(arg) ||
             arg.name.text !== properties[index] || !ts.isIdentifier(arg.expression))) {
        fail(node, 'DataView requires a Uint8Array backing buffer and its exact byteOffset and byteLength');
      }
      const inputNode = args[0].expression;
      const symbol = checker.getSymbolAtLocation(inputNode);
      if (!symbol || args.some(arg => checker.getSymbolAtLocation(arg.expression) !== symbol))
        fail(node, 'DataView requires properties from the same Uint8Array');
      const input = expression(inputNode, locals);
      if (input.type === 'typed<u8>') return { type: 'dataview', ir: { kind: 'dataview', input: { kind: 'byteview', input: input.ir } } };
      if (input.type !== 'bytes') fail(inputNode, 'DataView requires a Uint8Array');
      return { type: 'dataview', ir: { kind: 'dataview', input: input.ir } };
    }
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, locals);
    if (ts.isBinaryExpression(node) && assignment.has(node.operatorToken.kind)) {
      const left = stripParens(node.left);
      const member = ts.isPropertyAccessExpression(left) && !q(left) && memberAt(left, true);
      if (member?.kind === 'field' && ['f64', 'text', 'bool'].includes(member.type)
          && !ctorFieldLocal(left.expression, member)) {
        // Save the receiver before reading the old value or evaluating the RHS.
        const target = fieldTarget(left, member, locals, true);
        const name = '__tsr_assigned_receiver' + chainCount++;
        const bound = { ...target, object: { kind: 'variable', name } };
        const op = assignment.get(node.operatorToken.kind);
        const value = expression(node.right, locals);
        const stored = op === '=' ? coerce(value, member.type, node.right)
          : combineField(member.type, op, { kind: 'load', target: bound }, value, node.right);
        return { type: member.type, ir: { kind: 'bind', name, value: target.object,
          then: { kind: 'mutate', target: bound, op: 'assign', args: [stored] } } };
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken) {
      // An assignment used as a value: `re.lastIndex = n`, or `x = value` of a local.
      const target = stripParens(node.left);
      if (ts.isPropertyAccessExpression(target) && !q(target) && target.name.text === 'lastIndex'
          && valueType(typeAt(target.expression)) === 'regexp') {
        const re = expression(target.expression, locals);
        const value = expression(node.right, locals);
        if (value.type !== 'f64') fail(node.right, 'lastIndex must be a number');
        return { type: 'f64', ir: { kind: 'regexpcall', op: 'setlastindex', args: [re.ir, value.ir] } };
      }
      const local = ts.isIdentifier(target) && locals.get(checker.getSymbolAtLocation(target));
      // A collection's value is the object the local now holds: read here only (its length,
      // an element, a test against undefined), where a copy of it is the same.
      const collection = local && isCollection(definedOf(local.type) ?? local.type);
      if (local && local.cell && !hasFn(local.type)) {
        // A local shared with closures: the cell takes the value.
        const value = coerce(owned(expression(node.right, locals), node.right), local.type, node.right);
        return { type: local.type, ir: { kind: 'assignvalue', name: local.name, value, cell: true } };
      }
      if (local && local.mutable && !local.closure && !hasFn(local.type) && (!collection || readOnlyUse(node))) {
        const value = coerce(owned(expression(node.right, locals), node.right), local.type, node.right);
        return { type: local.type, ir: { kind: 'assignvalue', name: local.name, value } };
      }
      if (collection) {
        fail(node, 'an array, dictionary, Map or Set assigned as a value is only read in place (its length, an element, a test against undefined): JavaScript keeps one object');
      }
      fail(node, 'an assignment used as a value needs a mutable local that holds no function');
    }
    if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
      const local = ts.isIdentifier(node.operand) && locals.get(checker.getSymbolAtLocation(node.operand));
      const operand = stripParens(node.operand);
      const member = !local && ts.isPropertyAccessExpression(operand) && !q(operand) && memberAt(operand, true);
      if (member?.kind === 'field' && member.type === 'f64' && !ctorFieldLocal(operand.expression, member)) {
        // A number field changed in place, under one lock.
        return { type: 'f64', ir: { kind: 'mutate', target: fieldTarget(operand, member, locals, true), op: 'increment',
          args: [{ kind: 'literal', type: 'f64', value: node.operator === K.PlusPlusToken ? '1' : '-1' },
            { kind: 'literal', type: 'bool', value: String(ts.isPrefixUnaryExpression(node)) }] } };
      }
      if (local?.cell && local.type === 'f64') {
        return { type: 'f64', ir: { kind: 'cellincrement', cell: { kind: 'variable', name: local.name },
          delta: node.operator === K.PlusPlusToken ? 1 : -1, prefix: ts.isPrefixUnaryExpression(node) } };
      }
      if (!local || local.type !== 'f64' || !local.mutable || local.parameter) {
        fail(node, 'increment and decrement need a mutable number local');
      }
      return { type: 'f64', ir: { kind: 'increment', name: local.name,
        delta: node.operator === K.PlusPlusToken ? 1 : -1, prefix: ts.isPrefixUnaryExpression(node) } };
    }
    if (ts.isTemplateExpression(node)) {
      const units = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) });
      let ir = units(node.head.text);
      for (const span of node.templateSpans) {
        ir = { kind: 'textconcat', left: ir, right: toText(expression(span.expression, locals), span.expression) };
        if (span.literal.text) ir = { kind: 'textconcat', left: ir, right: units(span.literal.text) };
      }
      return { type: 'text', ir };
    }
    if (ts.isTaggedTemplateExpression(node) && ts.isPropertyAccessExpression(node.tag) && !q(node.tag)
        && ts.isIdentifier(node.tag.expression) && node.tag.expression.text === 'String' && builtin(node.tag.expression)
        && node.tag.name.text === 'raw') {
      // String.raw: the raw text of the template (line terminators read as \n) and the
      // substitutions as strings (converting the values supported here has no side effects).
      const raw = literal => {
        const text = literal.rawText.replace(/\r\n?/gu, '\n');
        return { kind: 'textliteral', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) };
      };
      const template = node.template;
      if (ts.isNoSubstitutionTemplateLiteral(template)) return { type: 'text', ir: raw(template) };
      let ir = raw(template.head);
      for (const span of template.templateSpans) {
        ir = { kind: 'textconcat', left: ir, right: toText(expression(span.expression, locals), span.expression) };
        if (span.literal.rawText) ir = { kind: 'textconcat', left: ir, right: raw(span.literal) };
      }
      return { type: 'text', ir };
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'String'
        && builtin(node.expression) && node.arguments.length === 1) {
      return { type: 'text', ir: toText(expression(node.arguments[0], locals), node.arguments[0]) };
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      // Type assertions are erased at runtime; the value must already have a compatible type.
      const value = expression(node.expression, locals);
      if (ts.isAsExpression(node) && ts.isConstTypeReference(node.type) || ts.isSatisfiesExpression(node)) return value;
      const target = valueType(checker.getTypeAtLocation(node));
      // A dynamic value asserted as a record, class or array type stays dynamic (see
      // `dynamic.view`).
      if (value.type === DYN && (!target || dynamic.viewable(target))) return value;
      if (!target) fail(node, 'unsupported type assertion');
      // Owned bytes asserted as a Uint8Array or ArrayBuffer stay owned.
      if (target === 'bytes' && value.type === 'typed<u8>') return value;
      // An assertion that removes `undefined` (`x as string` of a `string | undefined`) asserts
      // it, as `x!` does. In lowered package code it is a fact inference proved, which no catch
      // clause can see fail.
      const proved = Boolean(originOf(node.getSourceFile(), node.getStart()));
      if (proved && target === 'bytes' && unionAt(value.type)?.members.includes('typed<u8>')) {
        return { type: 'typed<u8>', ir: unionNarrowed(value, 'typed<u8>', node) };
      }
      if (definedOf(value.type) === target) {
        if (!proved && insideCaughtBlock(node)) fail(node, 'a non-null assertion inside a try block with a catch clause is unsupported');
        return { type: target, ir: { kind: 'unwrap', value: value.ir } };
      }
      // `x as T | null` of a `T | null | undefined` asserts it is not `undefined`.
      if (nullishOf(value.type) && optionalOf(nullishOf(value.type)) === target) {
        if (!proved && insideCaughtBlock(node)) fail(node, 'a non-null assertion inside a try block with a catch clause is unsupported');
        return { type: target, ir: { kind: 'unwrap', value: value.ir } };
      }
      return { type: target, ir: coerce(value, target, node) };
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const arg = expression(node.operand, locals);
      if (node.operator === K.MinusToken && arg.type === 'f64') return { type: arg.type, ir: { kind: 'unary', op: '-', value: arg.ir } };
      if (node.operator === K.ExclamationToken) return condition(node, locals);
      if (node.operator === K.TildeToken && arg.type === 'f64') return { type: arg.type, ir: { kind: 'unary', op: '~', value: arg.ir } };
      if ((node.operator === K.MinusToken || node.operator === K.TildeToken) && arg.type === 'bigint') {
        return { type: 'bigint', ir: { kind: 'unary', op: node.operator === K.MinusToken ? '-' : '~', value: arg.ir } };
      }
      if (node.operator === K.PlusToken) return toNumber(arg, node.operand);
      fail(node, 'unsupported unary operator or coercion');
    }
    const loose = node => ts.isBinaryExpression(node)
      && (node.operatorToken.kind === K.EqualsEqualsToken || node.operatorToken.kind === K.ExclamationEqualsToken);
    if (ts.isBinaryExpression(node) && (strictEquality.has(node.operatorToken.kind) || loose(node))) {
      const left = namespaceOf(node.left);
      const right = left && namespaceOf(node.right);
      if (right) {
        const equal = [K.EqualsEqualsToken, K.EqualsEqualsEqualsToken].includes(node.operatorToken.kind);
        return { type: 'bool', ir: (left === right) === equal ? TRUE : FALSE };
      }
    }
    if (ts.isBinaryExpression(node) && (strictEquality.has(node.operatorToken.kind) || loose(node))
        && (isUndefined(node.left) || isUndefined(node.right))) {
      const empty = isUndefined(node.left) ? node.left : node.right;
      const operand = empty === node.left ? node.right : node.left;
      const value = expression(operand, locals);
      const negated = node.operatorToken.kind === K.ExclamationEqualsEqualsToken
        || node.operatorToken.kind === K.ExclamationEqualsToken;
      if (nullishOf(value.type)) {
        // `T | null | undefined` tells the empty values apart.
        const ir = loose(node) ? { kind: 'nullish', op: 'isempty', value: value.ir }
          : stripParens(empty).kind === K.NullKeyword ? { kind: 'nullish', op: 'isnull', value: value.ir }
            : { kind: 'isundefined', value: value.ir, negate: false };
        return { type: 'bool', ir: negated ? { kind: 'unary', op: '!', value: ir } : ir };
      }
      // A value that is only ever `undefined` (or only `null`): the comparison is a constant.
      if (['unit', 'nullunit', 'undefined'].includes(value.type) && isPure(operand)) {
        const isNull = value.type === 'nullunit' || value.type === 'undefined' && Boolean(value.null);
        const equal = loose(node) || isNull === (stripParens(empty).kind === K.NullKeyword);
        return { type: 'bool', ir: equal !== negated ? TRUE : FALSE };
      }
      // A value TypeScript narrowed to a defined type (`x.item !== null` after assigning it).
      if (!definedOf(value.type) && value.type !== 'undefined' && isPure(operand)) {
        return { type: 'bool', ir: negated ? TRUE : FALSE };
      }
      if (!definedOf(value.type)) {
        fail(node, 'only an optional value can be compared with undefined or null');
      }
      // `=== null` never holds for a `T | undefined` value (nor `=== undefined` for `T | null`).
      if (!loose(node)) {
        const flag = stripParens(empty).kind === K.NullKeyword ? ts.TypeFlags.Null : ts.TypeFlags.Undefined;
        const declared = checker.getTypeAtLocation(operand);
        const parts = declared.isUnion() ? declared.types : [declared];
        // With noUncheckedIndexedAccess off, an element or key read is typed as defined; its empty
        // value is JavaScript's `undefined` for a missing element.
        // `JSON.stringify` of a dynamic value is typed as a string but may be `undefined` too.
        const unchecked = (!optionsAt(node).noUncheckedIndexedAccess || value.type === 'optionaltext' && isJsonText(operand)
          || value.ir.kind === 'dictget' || value.ir.kind === 'mapget')
          && !parts.some(part => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
        if (unchecked && flag === ts.TypeFlags.Null && isPure(operand)) return { type: 'bool', ir: negated ? TRUE : FALSE };
        if (!parts.some(part => part.flags & flag) && !(unchecked && flag === ts.TypeFlags.Undefined)) {
          fail(node, 'comparison with the other empty value (null versus undefined) is unsupported');
        }
      }
      const negate = node.operatorToken.kind === K.ExclamationEqualsEqualsToken
        || node.operatorToken.kind === K.ExclamationEqualsToken;
      return { type: 'bool', ir: { kind: 'isundefined', value: value.ir, negate } };
    }
    if (ts.isBinaryExpression(node)) {
      const typeofIr = typeofTest(node, locals);
      if (typeofIr) return typeofIr;
      // A boolean `&&` / `||` is a condition: a decided left side skips the right.
      if (logical.has(node.operatorToken.kind) && checker.getTypeAtLocation(node).flags
          & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) {
        return condition(node, locals);
      }
      // `(test && 'text') || ...`: each `test` decides between its truthy string literal and
      // the rest of the chain.
      if (node.operatorToken.kind === K.BarBarToken) {
        const pick = (part, otherwise) => {
          part = stripParens(part);
          if (ts.isBinaryExpression(part) && part.operatorToken.kind === K.BarBarToken) {
            const rest = pick(part.right, otherwise);
            return rest && pick(part.left, rest);
          }
          const literal = ts.isBinaryExpression(part) && part.operatorToken.kind === K.AmpersandAmpersandToken && stripParens(part.right);
          if (!literal || !ts.isStringLiteralLike(literal) || !literal.text
              || !(checker.getTypeAtLocation(part.left).flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral))) return undefined;
          const test = condition(part.left, locals);
          return { type: 'text', ir: { kind: 'conditional', test: test.ir, yes: expression(literal, locals).ir, no: otherwise.ir } };
        };
        const leftPart = stripParens(node.left);
        if (ts.isBinaryExpression(leftPart) && leftPart.operatorToken.kind === K.AmpersandAmpersandToken
            || ts.isBinaryExpression(leftPart) && leftPart.operatorToken.kind === K.BarBarToken) {
          const otherwise = expression(node.right, locals);
          const chosen = otherwise.type === 'text' ? pick(node.left, otherwise) : undefined;
          if (chosen) return chosen;
        }
        // `(test && a) || b` with a boolean `test` and a pure, possibly empty object `a`: `a`
        // when `test` holds and `a` is set, else `b` (`false` is falsy too).
        if (ts.isBinaryExpression(leftPart) && leftPart.operatorToken.kind === K.AmpersandAmpersandToken
            && checker.getTypeAtLocation(leftPart.left).flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)
            && isPure(leftPart.right)) {
          const type = valueType(checker.getTypeAtLocation(node));
          const value = expression(leftPart.right, locals);
          const inner = definedOf(value.type) ?? nullishOf(value.type);
          if (type && handleOf(inner ?? value.type)) {
            const otherwise = coerce(expression(node.right, locals), type, node.right);
            const unwrapped = !inner ? value.ir : nullishOf(value.type) ? { kind: 'unwrap', value: { kind: 'unwrap', value: value.ir } }
              : { kind: 'unwrap', value: value.ir };
            const chosen = coerce({ type: inner ?? value.type, ir: unwrapped }, type, leftPart.right);
            const set = inner ? { kind: 'conditional', test: condition(leftPart.right, locals).ir, yes: chosen, no: otherwise } : chosen;
            return { type, ir: { kind: 'conditional', test: condition(leftPart.left, locals).ir, yes: set, no: otherwise } };
          }
        }
      }
      const left = expression(node.left, locals);
      const right = expression(node.right, locals);
      let operator = node.operatorToken.kind;
      // `==` / `!=` where one side is a number, string or boolean and the other one of the same
      // kind or empty: no conversion applies, so it is `===` / `!==`.
      // Also two values that may each be `undefined` (not `null`): `undefined == undefined` as
      // `===`.
      if ((operator === K.EqualsEqualsToken || operator === K.ExclamationEqualsToken) && ['f64', 'text', 'bool'].some(scalar =>
        [left.type, right.type].includes(scalar) && [left.type, right.type].every(type => type === scalar
          || type === optionalOf(scalar) || nullishOf(type) === scalar)
        || [left.type, right.type].every(type => type === scalar || type === optionalOf(scalar))
          && ![node.left, node.right].some(side => typeAt(side).isUnion() && typeAt(side).types.some(part => part.flags & ts.TypeFlags.Null)))) {
        operator = operator === K.EqualsEqualsToken ? K.EqualsEqualsEqualsToken : K.ExclamationEqualsEqualsToken;
      }
      // `u == n` / `u != n` of a (possibly optional) union and a number: by the member held.
      // A string is converted to a number, a boolean to 0 or 1; `undefined` and a Date (whose
      // primitive is its time string, never numeric text) are unequal to every number.
      if ((operator === K.EqualsEqualsToken || operator === K.ExclamationEqualsToken)
          && [[left, right, node.left, node.right], [right, left, node.right, node.left]].some(([u, n]) =>
            unionOf(definedOf(u.type) ?? u.type) && n.type === 'f64')) {
        const [u, n, uNode, nNode] = unionOf(definedOf(left.type) ?? left.type) && right.type === 'f64'
          ? [left, right, node.left, node.right] : [right, left, node.right, node.left];
        if (!isPure(uNode) || !isPure(nNode)) fail(node, 'loose equality of a union needs operands without side effects');
        const members = unionOf(definedOf(u.type) ?? u.type);
        const held = definedOf(u.type) ? { kind: 'unwrap', value: u.ir } : u.ir;
        const number = member => {
          const get = { kind: 'union', op: 'get', value: held, type: member };
          if (member === 'f64') return get;
          if (member === 'text') return { kind: 'textop', op: 'tonumber', input: get, args: [] };
          if (member === 'bool') return { kind: 'conditional', test: get, yes: numberIr('f64', '1'), no: numberIr('f64', '0') };
          return undefined;
        };
        const equal = member => number(member)
          ? { kind: 'binary', op: '===', left: number(member), right: n.ir } : FALSE;
        let ir = members.slice(0, -1).reduceRight((rest, member) => ({ kind: 'conditional',
          test: { kind: 'union', op: 'is', value: held, type: member }, yes: equal(member), no: rest }), equal(members.at(-1)));
        if (definedOf(u.type)) ir = { kind: 'conditional', test: { kind: 'isundefined', value: u.ir, negate: false }, yes: FALSE, no: ir };
        if (operator === K.ExclamationEqualsToken) ir = { kind: 'unary', op: '!', value: ir };
        return { type: 'bool', ir };
      }
      if (operator === K.PlusToken && (left.type === 'text' || right.type === 'text')) {
        // JavaScript evaluates both operands before converting either; the left one converts first.
        if (classOf(left.type) && !isPure(node.right)) fail(node.right, 'an object added to a string needs a pure right operand');
        if ((nullishOf(left.type) ?? definedOf(left.type) ?? left.type) === 'date' && right.ir.kind !== 'textliteral') {
          return { type: 'text', ir: dateOperands(left, right, (a, b) =>
            ({ kind: 'textconcat', left: toText(a, node.left), right: toText(b, node.right) })) };
        }
        return { type: 'text', ir: { kind: 'textconcat', left: toText(left, node.left), right: toText(right, node.right) } };
      }
      if (left.type === 'bigint' || right.type === 'bigint') {
        // Exact integers: arithmetic, `**`, bitwise operators and shifts of two bigints (`>>>`
        // is a TypeError), and comparisons with a bigint or a number by mathematical value.
        const op = arithmetic.get(operator) ?? (operator === K.AsteriskAsteriskToken ? '**' : undefined)
          ?? (operator !== K.GreaterThanGreaterThanGreaterThanToken ? bitwise.get(operator) : undefined);
        if (op) {
          pair(left, right, 'bigint', op);
          return { type: 'bigint', ir: bigintOperation(op, left.ir, right.ir) };
        }
        const mixed = [left.type, right.type].every(type => type === 'bigint' || type === 'f64');
        if (comparison.has(operator) && mixed) {
          return { type: 'bool', ir: { kind: 'binary', op: comparison.get(operator), left: left.ir, right: right.ir } };
        }
        if (strictEquality.has(operator) && left.type === 'bigint' && right.type === 'bigint') {
          return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(operator), left: left.ir, right: right.ir } };
        }
        if (strictEquality.has(operator) && mixed) {
          // A bigint is never strictly equal to a number.
          return { type: 'bool', ir: operator === K.EqualsEqualsEqualsToken ? FALSE : TRUE };
        }
        if ((operator === K.EqualsEqualsToken || operator === K.ExclamationEqualsToken) && mixed) {
          // Loose equality compares a bigint with a number by mathematical value.
          return { type: 'bool', ir: { kind: 'binary', op: operator === K.EqualsEqualsToken ? '===' : '!==', left: left.ir, right: right.ir } };
        }
        if (operator === K.GreaterThanGreaterThanGreaterThanToken && left.type === 'bigint' && right.type === 'bigint') {
          // TypeScript types `a >>> b` of bigints (a generic `T extends bigint`) as a number;
          // JavaScript evaluates both and throws a TypeError.
          return { type: 'f64', ir: { kind: 'bigintcall', op: 'ushr', args: [left.ir, right.ir] } };
        }
        fail(node, 'unsupported bigint operator ' + ts.tokenToString(operator));
      }
      if (arithmetic.has(operator)) return pair(left, right, 'f64', arithmetic.get(operator));
      if (operator === K.AsteriskAsteriskToken) {
        if (left.type !== 'f64' || right.type !== 'f64') fail(node, 'unsupported operand types for **');
        return { type: 'f64', ir: { kind: 'pow', left: left.ir, right: right.ir } };
      }
      if (bitwise.has(operator)) return pair(left, right, 'f64', bitwise.get(operator));
      if (comparison.has(operator) && left.type === 'text') return pair(left, right, 'text', comparison.get(operator), 'bool');
      if (comparison.has(operator)) return pair(left, right, 'f64', comparison.get(operator), 'bool');
      // `x ?? y` of a pure `x` that is always `undefined` (a field only ever missing): `y`.
      if (operator === K.QuestionQuestionToken && (left.type === 'unit' || left.type === 'undefined' || definedOf(left.type) === 'unit')
          && isPure(node.left)) return right;
      // `x ?? y` of a pure `T | null | undefined`: `x` when it holds a value, else `y`.
      if (operator === K.QuestionQuestionToken && nullishOf(left.type) && isPure(node.left)) {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type) {
          const held = { type: nullishOf(left.type), ir: { kind: 'unwrap', value: { kind: 'unwrap', value: left.ir } } };
          return { type, ir: { kind: 'conditional', test: { kind: 'nullish', op: 'isempty', value: left.ir },
            yes: coerce(right, type, node.right), no: coerce(held, type, node.left) } };
        }
      }
      // A left side that can never be undefined or null is the result; the right never runs.
      if (operator === K.QuestionQuestionToken && !definedOf(left.type) && !nullishOf(left.type) && left.type !== 'undefined') return left;
      // `x ?? null` / `x ?? undefined` keeps the optional value as it is.
      if (operator === K.QuestionQuestionToken && definedOf(left.type) && right.type === 'undefined'
          && valueType(checker.getTypeAtLocation(node)) === left.type) return left;
      if (operator === K.QuestionQuestionToken && definedOf(left.type) && right.type === left.type) {
        return { type: left.type, ir: { kind: 'bytefallback', left: left.ir, right: right.ir } };
      }
      if (operator === K.QuestionQuestionToken && definedOf(left.type)) {
        const defined = definedOf(left.type);
        return { type: defined, ir: { kind: 'bytefallback', left: left.ir, right: coerce(right, defined, node.right) } };
      }
      if (strictEquality.has(operator) && [left.type, right.type].some(type => funcOf(definedOf(type) ?? nullishOf(type) ?? type))) {
        // Each use of a module function as a value makes a new owned value, so identity is not exact.
        fail(node, 'comparing function values is unsupported');
      }
      if (strictEquality.has(operator) && (unionAt(left.type) || unionAt(right.type))) {
        // Both sides as the union (optional when either side may be undefined): `===` compares
        // the member held and its value.
        const union = unionAt(left.type) ?? unionAt(right.type);
        const optional = [left.type, right.type].some(type => definedOf(type) || type === 'undefined');
        // An array compares by identity, which the enum (a value) cannot: one side must be a
        // primitive (or `undefined`).
        const primitive = type => type === 'undefined' || ['f64', 'bool', 'text', 'date'].includes(definedOf(type) ?? type);
        if ([left.type, right.type].some(type => nullishOf(type) || unionAt(type) && unionAt(type).type !== union.type
            || !unionAt(type) && type !== 'undefined' && !union.members.includes(definedOf(type) ?? type))
            || unionArray(union.type) && !primitive(left.type) && !primitive(right.type)) {
          fail(node, 'unsupported operand types for ' + strictEquality.get(operator));
        }
        const type = optional ? optionalOf(union.type) : union.type;
        return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(operator),
          left: coerce(left, type, node.left), right: coerce(right, type, node.right) } };
      }
      if (strictEquality.has(operator) && (nullishOf(left.type) || nullishOf(right.type))) {
        // Both sides as `T | null | undefined`, which compares the empty values apart.
        const type = nullishOf(left.type) ? left.type : right.type;
        if (!['f64', 'bool', 'text', 'symbol'].includes(nullishOf(type)) && !handleOf(nullishOf(type))) {
          fail(node, 'unsupported operand types for ' + strictEquality.get(operator));
        }
        return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(operator),
          left: coerce(left, type, node.left), right: coerce(right, type, node.right) } };
      }
      if (strictEquality.has(operator)) {
        if ([left.type, right.type].includes('dataview')) fail(node, 'DataView identity is not supported');
        if (left.type === 'bytes' || right.type === 'bytes') fail(node, 'Uint8Array identity is not supported');
        if (handleOf(left.type) && handleOf(right.type) && left.type !== right.type) {
          // Object identity, one side possibly undefined.
          const type = definedOf(left.type) ? left.type : right.type;
          return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(operator),
            left: coerce(left, type, node.left), right: coerce(right, type, node.right) } };
        }
        if (left.type !== right.type && [left.type, right.type].every(type => type === 'symbol' || type === optionalOf('symbol'))) {
          return { type: 'bool', ir: { kind: 'binary', op: strictEquality.get(operator),
            left: coerce(left, optionalOf('symbol'), node.left), right: coerce(right, optionalOf('symbol'), node.right) } };
        }
        if (left.type !== right.type && ['f64', 'bool', 'text'].some(scalar => [left.type, right.type]
          .every(type => type === scalar || type === optionalOf(scalar)))) {
          return { type: 'bool', ir: { kind: 'bytecompare', op: strictEquality.get(operator), left: left.ir, right: right.ir } };
        }
        return pair(left, right, left.type, strictEquality.get(operator), 'bool');
      }
      if (logical.has(operator) && left.type === right.type && (left.type === 'f64' || left.type === 'text')) {
        // `n || 0`, `s || 'default'`: the right side runs only when the left does not decide.
        return { type: left.type, ir: { kind: 'choose', and: operator === K.AmpersandAmpersandToken, left: left.ir, right: right.ir } };
      }
      // `a || b` of a pure `a` that is always `undefined` or `null` (a field no one sets): `b`.
      if (operator === K.BarBarToken && isPure(node.left) && ['undefined', 'unit', 'nullunit'].includes(left.type)) return right;
      // `a || b` of a number, string or boolean that may be `undefined` (any expression, read
      // once), with a right side of that type or optional.
      if (operator === K.BarBarToken && !nullishOf(left.type) && ['f64', 'text', 'bool'].includes(definedOf(left.type) ?? left.type)) {
        const inner = definedOf(left.type) ?? left.type;
        const type = valueType(checker.getTypeAtLocation(node));
        if ((type === inner || type === optionalOf(inner)) && (right.type === inner || right.type === optionalOf(inner) || right.type === 'undefined')) {
          return { type, ir: { kind: 'choose', and: false, left: left.ir, right: coerce(right, type, node.right) } };
        }
      }
      // `a || b` of any other possibly empty `a`: `a` evaluated once, then as below.
      if (operator === K.BarBarToken && !isPure(node.left) && (definedOf(left.type) || nullishOf(left.type))) {
        const name = '__tsr_or' + chainCount++;
        chainValues.set(node.left, { type: left.type, ir: { kind: 'variable', name } });
        try {
          const then = expression(node, locals);
          return { type: then.type, ir: { kind: 'bind', name, value: left.ir, then: then.ir } };
        } finally {
          chainValues.delete(node.left);
        }
      }
      // `a || b` of a pure, possibly empty `a`: `a` when it is truthy (then defined), else `b`.
      if (operator === K.BarBarToken && isPure(node.left) && (definedOf(left.type) || nullishOf(left.type))) {
        let type = valueType(checker.getTypeAtLocation(node));
        const inner = nullishOf(left.type) ?? definedOf(left.type);
        if (funcOf(inner) || funcOf(right.type)) type = toFunc(type) ?? type;
        const unwrapped = nullishOf(left.type) ? { kind: 'unwrap', value: { kind: 'unwrap', value: left.ir } } : { kind: 'unwrap', value: left.ir };
        if (type && !['bytes', 'dataview'].includes(inner)) {
          const test = condition(node.left, locals);
          return { type, ir: { kind: 'conditional', test: test.ir, yes: coerce({ type: inner, ir: unwrapped }, type, node.left),
            no: coerce(right, type, node.right) } };
        }
      }
      // `a && b` of a pure object read that may be empty: `b` when `a` is set, else `a`'s empty value.
      if (operator === K.AmpersandAmpersandToken && isPure(node.left) && handleOf(definedOf(left.type) ?? '')) {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type) {
          // An optional object is falsy only when empty, and holds one empty value (see valueType).
          const declared = checker.getTypeAtLocation(node.left);
          const empty = { type: 'undefined', ir: null, null: (declared.isUnion() ? declared.types : [declared]).some(part => part.flags & ts.TypeFlags.Null) };
          const test = condition(node.left, locals);
          return { type, ir: { kind: 'conditional', test: test.ir, yes: coerce(right, type, node.right), no: coerce(empty, type, node.left) } };
        }
      }
      // The same for an object that may be `null` or `undefined`: a falsy `a` is either one.
      if (operator === K.AmpersandAmpersandToken && isPure(node.left) && handleOf(nullishOf(left.type) ?? '')) {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type && nullishOf(type)) {
          const test = condition(node.left, locals);
          const empty = { kind: 'conditional', test: { kind: 'nullish', op: 'isnull', value: left.ir },
            yes: coerce({ type: 'undefined', ir: null, null: true }, type, node.left),
            no: coerce({ type: 'undefined', ir: null, null: false }, type, node.left) };
          return { type, ir: { kind: 'conditional', test: test.ir, yes: coerce(right, type, node.right), no: empty } };
        }
      }
      // `a || b` of a pure `a` whose result is a primitive union (`s != n || (m && c)`): `a` when
      // it is truthy (a boolean test is then `true`), else `b`.
      if (operator === K.BarBarToken && isPure(node.left) && (left.type === 'bool' || unionAt(left.type) && !nullishOf(left.type))) {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type && unionAt(type) && !nullishOf(type)) {
          const test = condition(node.left, locals);
          const yes = left.type === 'bool' ? coerce({ type: 'bool', ir: TRUE }, type, node.left) : coerce(left, type, node.left);
          return { type, ir: { kind: 'conditional', test: test.ir, yes, no: coerce(right, type, node.right) } };
        }
      }
      // `a && b` of a pure `a` whose result is a primitive union (`com && strToU8(com)`, `'' |
      // Uint8Array`; `m && m.length`): `b` when `a` is truthy, else `a`'s falsy value as it is.
      if (operator === K.AmpersandAmpersandToken && isPure(node.left) && left.type !== 'bool') {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type && unionAt(type) && !nullishOf(type)) {
          const test = condition(node.left, locals);
          return { type, ir: { kind: 'conditional', test: test.ir, yes: coerce(right, type, node.right), no: falsyValue(left, type, node.left) } };
        }
      }
      // `test && value` of a boolean test and a value of another type: the value, or `false`
      // (TypeScript types it `false | T`, a primitive union).
      if (operator === K.AmpersandAmpersandToken && left.type === 'bool' && right.type !== 'bool') {
        const type = valueType(checker.getTypeAtLocation(node));
        if (type && unionAt(type)) {
          const no = { type: 'bool', ir: { kind: 'literal', type: 'bool', value: 'false' } };
          return { type, ir: { kind: 'conditional', test: left.ir, yes: coerce(right, type, node.right), no: coerce(no, type, node.left) } };
        }
      }
      if (logical.has(operator)) return pair(left, right, 'bool', logical.get(operator));
      // `index in list` of an array-like class: whether the index storage has the index.
      const indexed = operator === K.InKeyword && left.type === 'f64' && objectOf(right.type)
        && indexFieldOf(classAtValue(node.right));
      if (indexed) {
        return { type: 'bool', ir: { kind: 'dicthas', input: { kind: 'load', target: { kind: 'field', object: right.ir, field: indexed.ir } },
          key: { kind: 'numbertext', value: left.ir }, inherited: false } };
      }
      if (operator === K.InKeyword && left.type === 'text' && dictOf(right.type)) {
        // `in` also finds the names every object inherits from Object.prototype.
        return { type: 'bool', ir: { kind: 'dicthas', input: right.ir, key: left.ir, inherited: true } };
      }
      if (operator === K.InKeyword && ['text', 'symbol'].includes(left.type) && recordOf(right.type) && !tupleOf(right.type)) {
        return recordHasOwn(node, right, left, locals, true);
      }
      if (operator === K.InKeyword && left.type === 'symbol' && symbolDictionary(node.right)) {
        const name = '__tsr_symbol_key' + chainCount++;
        return { type: 'bool', ir: { kind: 'bind', name, value: left.ir, then: { kind: 'maphas',
          input: readShared(right, node.right).ir, key: { kind: 'variable', name } } } };
      }
      const held = operator === K.InKeyword && classOf(definedOf(right.type) ?? right.type) === undefined ? undefined
        : operator === K.InKeyword && memberIn(node, right);
      if (held) return held;
      fail(node, 'unsupported binary operator: ' + node.operatorToken.getText());
    }
    if (ts.isConditionalExpression(node)) {
      const test = condition(node.condition, locals);
      if (constantOf(test.ir) !== undefined) {
        return expression(constantOf(test.ir) ? node.whenTrue : node.whenFalse, locals);
      }
      const yes = expression(node.whenTrue, locals);
      const no = expression(node.whenFalse, locals);
      if (test.type !== 'bool') fail(node, 'conditional requires a boolean test');
      if (yes.type === no.type && yes.type !== 'undefined') {
        return { type: yes.type, ir: { kind: 'conditional', test: test.ir, yes: yes.ir, no: no.ir } };
      }
      let type = valueType(checker.getTypeAtLocation(node));
      if (!type) {
        // `t ? 'one' : []` is typed `"one" | never[]`; the contextual type names the array.
        const contextual = checker.getContextualType(node);
        type = contextual && valueType(contextual);
      }
      if (!type) fail(node, 'conditional branches need a common supported type');
      // An owned function value in one arm: the other is made one too.
      if ([yes.type, no.type].some(arm => funcOf(definedOf(arm) ?? arm))) type = toFunc(type) ?? type;
      return { type, ir: { kind: 'conditional', test: test.ir, yes: coerce(yes, type, node.whenTrue), no: coerce(no, type, node.whenFalse) } };
    }
    if (ts.isCallExpression(node)) {
      // Explicit type arguments are fine for a generic module function: instances follow the
      // checker's resolved signature.
      if (q(node) || node.typeArguments && !funcs.get(targetSymbol(node.expression))?.generic) {
        fail(node, 'optional and generic calls are not supported');
      }
      const target = node.expression;
      if (ts.isPropertyAccessExpression(target) && !q(target) && target.name.text === 'encode'
          && (isEncoder(target.expression) || ts.isIdentifier(stripParens(target.expression))
            && encoders.has(checker.getSymbolAtLocation(stripParens(target.expression))))) {
        if (node.arguments.length !== 1) fail(node, 'TextEncoder.encode takes one string');
        const input = expression(node.arguments[0], locals);
        if (input.type !== 'text') fail(node.arguments[0], 'TextEncoder.encode takes a string');
        return { type: 'typed<u8>', ir: { kind: 'textencode', input: input.ir } };
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && target.name.text === 'fill' && node.arguments.length === 1) {
        const made = stripParens(target.expression);
        if (ts.isNewExpression(made) && ts.isIdentifier(made.expression) && made.expression.text === 'Array'
            && builtin(made.expression) && made.arguments?.length === 1) {
          // `new Array(length).fill(value)`: every element is the same primitive value.
          const type = unshared(valueType(checker.getTypeAtLocation(node)));
          const element = elementOf(type);
          if (!['f64', 'bool', 'text'].includes(element)) fail(node, 'new Array(n).fill(value) supports numbers, booleans and strings');
          const length = expression(made.arguments[0], locals);
          if (length.type !== 'f64') fail(made, 'new Array(n) needs a numeric length');
          const value = coerce(expression(node.arguments[0], locals), element, node.arguments[0]);
          return { type, ir: { kind: 'arrayfill', type, length: length.ir, value } };
        }
        if (ts.isNewExpression(made) && ts.isIdentifier(made.expression) && TYPED_ARRAYS.has(made.expression.text)
            && builtin(made.expression) && made.arguments?.length === 1) {
          // `new Int32Array(n).fill(v)`: a fresh typed array of the value, converted to the
          // element type (`-1` in a Uint8Array is 255).
          const created = expression(made, locals);
          if (created.ir.kind !== 'typednew' || !created.ir.length || created.ir.buffer || !numericTyped(created.type)) {
            fail(made, 'fill of a new typed array needs a length');
          }
          const value = expression(node.arguments[0], locals);
          if (value.type !== 'f64') fail(node.arguments[0], 'fill takes a number');
          return { type: created.type, ir: { ...created.ir, fill: value.ir } };
        }
      }
      if (ts.isIdentifier(target) && target.text === 'Number' && builtin(target) && !node.arguments.length) {
        return { type: 'f64', ir: numberIr('f64', '0') };
      }
      if (ts.isIdentifier(target) && (target.text === 'BigInt' || target.text === 'Number') && builtin(target)
          && node.arguments.length === 1) {
        const value = expression(node.arguments[0], locals);
        if (target.text === 'BigInt' && ['f64', 'text', 'bool'].includes(value.type)) {
          // A number that is not an integer is a RangeError, text that is not one a SyntaxError.
          if (value.type === 'bool') return { type: 'bigint', ir: { kind: 'bigintfrom', value: value.ir } };
          return { type: 'bigint', ir: { kind: 'bigintcall', op: value.type === 'f64' ? 'fromnumber' : 'fromtext', args: [value.ir] } };
        }
        if (value.type === 'bigint') {
          return target.text === 'BigInt' ? value : { type: 'f64', ir: { kind: 'bigintnumber', value: value.ir } };
        }
        if (target.text === 'Number') return toNumber(value, node.arguments[0]);
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && target.name.text === 'decode') {
        const decoder = staticDecoder(target.expression);
        if (decoder) {
          if (node.arguments.length !== 1) fail(node, 'expected a byte input for the one-shot decoder');
          let input = host.copyBuffer(expression(node.arguments[0], locals));
          if (input.type === 'typed<u8>') input = { type: 'bytes', ir: coerce(input, 'bytes', node.arguments[0]) };
          if (input.type !== 'bytes') fail(node, 'TextDecoder input must be a Uint8Array');
          if (decoder.single !== undefined) return host.decodeSingleByte(decoder.single, decoder.fatal, input.ir);
          return { type: 'text', ir: { kind: 'decodetext', ...decoder, input: input.ir } };
        }
      }
      // JSON's callbacks (a reviver, a replacer) take dynamic values: lowered by `jsonCall`.
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'JSON' && builtin(target.expression)) {
        return jsonCall(node, target.name.text, locals);
      }
      let fn = funcs.get(targetSymbol(target));
      const gathers = fn?.rest || fn?.generic && fn.declaration.parameters.at(-1)?.dotDotDotToken;
      // A function value whose type ends with a rest parameter gathers its arguments too.
      const valueParams = !fn && !isLibrary(checker.getSymbolAtLocation(target)) && restSignature(typeAt(target)) && (() => {
        const type = valueType(typeAt(target));
        const signature = fnOf(definedOf(type) ?? type ?? '') ?? funcOf(definedOf(type) ?? type ?? '');
        return signature && { rest: true, params: signature.params, optional: signature.params.map(param => Boolean(definedOf(param))) };
      })();
      let args = gathers || valueParams ? undefined : node.arguments.map(arg => expression(arg, locals));
      if (fn?.generic) fn = instantiate(fn, node);
      args ??= argumentValues(fn ?? valueParams, node, locals);
      if (fn && args.length <= fn.params.length && fn.params.every((_, index) => index < args.length || fn.optional[index])) {
        return { type: fn.result, ir: { kind: 'call', name: callName(fn, node.arguments.length), args: callArguments(fn, node, args, locals) } };
      }
      const calleeNode = stripParens(target);
      const callable = fnOf(valueType(typeAt(target)) ?? '');
      if (!fn && callable && ts.isPropertyAccessExpression(calleeNode) && !q(calleeNode) && !q(node)) {
        // A function value held by a field of an object or a record: an owned function value.
        const member = memberAt(calleeNode);
        const holder = !member && valueType(checker.getNonNullableType(typeAt(calleeNode.expression)));
        if (member?.kind === 'field' || member?.kind === 'static' || recordOf(holder ?? '')) {
          return invokeIr(expression(target, locals), args, node, locals);
        }
      }
      if (!fn && callable && (ts.isIdentifier(calleeNode) ? Boolean(locals.get(targetSymbol(calleeNode))) || chainValues.has(calleeNode)
            || Boolean(symbols.get(targetSymbol(calleeNode))?.state)
          : ts.isPropertyAccessExpression(calleeNode) ? !q(calleeNode) && Boolean(dictOf(unshared(valueType(typeAt(calleeNode.expression))) ?? ''))
          : ts.isElementAccessExpression(calleeNode) || ts.isNonNullExpression(calleeNode) || chainValues.has(calleeNode)
            || ts.isCallExpression(calleeNode))) {
        // A call of a function value: a function-typed parameter or local, module data, or a
        // function returned by a call (a `fn` pointer).
        return invokeIr(expression(target, locals), args, node, locals);
      }
      if (ts.isPropertyAccessExpression(target) && !q(target)) {
        const name = target.name.text;
        const receiver = target.expression;
        const getter = /^get(?:(Uint|Int)(8|16|32)|(Float)(16|32|64)|Big(Uint|Int)(64))$/u.exec(name);
        if (getter) {
          let input = expression(receiver, locals);
          if (input.type === 'typed<view>') input = { type: 'dataview', ir: coerce(input, 'dataview', receiver) };
          const float = Boolean(getter[3]);
          const bigint = Boolean(getter[5]);
          const width = Number(getter[2] ?? getter[4] ?? getter[6]) / 8;
          if (input.type !== 'dataview' || args.length > (width === 1 ? 1 : 2) ||
              (args[0] && args[0].type !== 'f64') || (args[1] && args[1].type !== 'bool'))
            fail(node, 'DataView number reads require a numeric offset and optional boolean endianness');
          return { type: bigint ? 'bigint' : 'f64', ir: { kind: 'dataviewread', input: input.ir,
            index: args[0]?.ir ?? { kind: 'literal', type: 'f64', value: '0' },
            little: args[1]?.ir ?? { kind: 'literal', type: 'bool', value: 'false' },
            width, signed: (getter[1] ?? getter[5]) === 'Int', ...(float ? { float } : {}), ...(bigint ? { bigint } : {}) } };
        }
        if ((name === 'fromCharCode' || name === 'fromCodePoint') && ts.isIdentifier(receiver) && receiver.text === 'String'
            && builtin(receiver) && args.every(arg => arg.type === 'f64')) {
          return { type: 'text', ir: { kind: 'textfromcodes', args: args.map(arg => arg.ir), points: name === 'fromCodePoint' } };
        }
        if (name === 'subarray' && returnedValue(node) && args.length <= 2 && args.every(arg => arg.type === 'f64')) {
          // `return bytes.subarray(a, b)` (also `return { c: bytes.subarray(a, b) }`) of a typed
          // array this function owns, named once by the return: nothing else can see the buffer
          // once the function returns, so the window copied out is the view.
          const asserted = ts.isNonNullExpression(receiver);
          const base = asserted ? stripParens(receiver.expression) : receiver;
          const symbol = ts.isIdentifier(base) && checker.getSymbolAtLocation(base);
          const local = symbol && locals.get(symbol);
          const type = local && (asserted ? definedOf(local.type) ?? local.type : local.type);
          // Other uses of the array the returned value holds (not a number read from it, nor the
          // branch of a conditional not taken with this one).
          let named = 0;
          const scan = child => {
            let use = child;
            while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
            const parent = use.parent;
            if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol
                && !(ts.isPropertyAccessExpression(parent) && parent.expression === use && parent.name.text === 'length')
                && !(ts.isElementAccessExpression(parent) && parent.expression === use)) named++;
            ts.forEachChild(child, scan);
          };
          for (let child = node, parent = node.parent; !ts.isReturnStatement(child); child = parent, parent = parent.parent) {
            if (child === node) scan(child);
            else ts.forEachChild(child, sibling => {
              const skipped = ts.isConditionalExpression(child) && sibling !== child.condition && !(sibling.pos <= node.pos && node.end <= sibling.end);
              if (!(sibling.pos <= node.pos && node.end <= sibling.end) && !skipped) scan(sibling);
            });
          }
          if (local && (type === 'typed<u8>' || numericTyped(type)) && named === 1 && !local.parameter && !local.loopBorrow
              && !local.viewOf && !local.cell && !symbols.get(canonical(symbol))?.data) {
            if (type !== 'typed<u8>') {
              const ir = { kind: 'arrayslice', input: expression(receiver, locals).ir, start: args[0]?.ir ?? { kind: 'literal', type: 'f64', value: '0' } };
              if (args[1]) ir.end = args[1].ir;
              return { type, ir };
            }
            const input = { type: 'bytes', ir: coerce(expression(receiver, locals), 'bytes', receiver) };
            return { type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>',
              source: { kind: 'bytesubarray', input: input.ir, args: args.map(arg => arg.ir) } } };
          }
        }
        if (name === 'subarray') {
          // A view of a shared handle's bytes is a view of a copy: exact only when nothing
          // writes them while the view is in use (views of shared bytes are not supported yet).
          if (sharedCollectionAt(receiver) && !aliasesOf().copyExact(node)) {
            fail(node, 'a subarray of a Uint8Array the program shares and writes is unsupported; use slice for a copy');
          }
          let input = expression(receiver, locals);
          if (input.type === 'typed<u8>') input = { type: 'bytes', ir: coerce(input, 'bytes', receiver) };
          if (input.type !== 'bytes' || args.length > 2 || args.some(arg => arg.type !== 'f64'))
            fail(node, 'Uint8Array.subarray requires up to two numeric arguments');
          return { type: 'bytes', ir: { kind: 'bytesubarray', input: input.ir, args: args.map(arg => arg.ir) } };
        }
        if (['charCodeAt', 'charAt', 'slice', 'codePointAt'].includes(name)) {
          const input = expression(receiver, locals);
          if (name === 'slice') stringRange(args);
          if (input.type !== 'text' || args.some(arg => arg.type !== 'f64') || args.length > (name === 'slice' ? 2 : 1)) {
            fail(node, 'expected a string and supported numeric arguments');
          }
          return { type: name === 'charCodeAt' ? 'f64' : name === 'codePointAt' ? 'optionalnumber' : 'text',
            ir: { kind: 'text' + name.toLowerCase(),
              input: input.ir, args: args.map(arg => arg.ir) } };
        }
      }
      const owns = ownPropertyTest(node, locals);
      if (owns) return owns;
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression) && args.length === 1
          && ['keys', 'values', 'entries', 'getOwnPropertySymbols'].includes(target.name.text)) {
        if (recordOf(args[0].type) && !tupleOf(args[0].type)) return enumerateRecord(node, target.name.text, args[0], locals);
        if (target.name.text === 'getOwnPropertySymbols' && classOf(args[0].type)) {
          const info = classAtValue(node.arguments[0]);
          if (info) return classOwnSymbols(info, args[0], locals);
        }
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression) && args.length && symbolDictionary(node.arguments[0])) {
        if (target.name.text === 'hasOwn' && args.length === 2 && args[1].type === 'symbol') {
          return { type: 'bool', ir: { kind: 'maphas', input: args[0].ir, key: args[1].ir } };
        }
        if (target.name.text === 'getOwnPropertySymbols' && args.length === 1) {
          return { type: arrayOf('symbol'), ir: { kind: 'mapkeys', input: args[0].ir } };
        }
        if (target.name.text === 'keys' && args.length === 1) {
          // Symbols are never string keys. Still evaluate the argument once.
          const type = arrayOf('text');
          return { type, ir: { kind: 'bind', name: '__tsr_keys' + chainCount++, value: args[0].ir,
            then: { kind: 'arrayliteral', type, items: [] } } };
        }
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression) && target.name.text === 'hasOwn'
          && args.length === 2 && recordOf(args[0].type) && ['text', 'symbol'].includes(args[1].type)) {
        return recordHasOwn(node, args[0], args[1], locals);
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression) && target.name.text === 'hasOwn'
          && args.length === 2 && dictOf(args[0].type) && args[1].type === 'text') {
        return { type: 'bool', ir: { kind: 'dicthas', input: args[0].ir, key: args[1].ir, inherited: false } };
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression)
          && ['keys', 'values'].includes(target.name.text) && args.length === 1 && dictOf(args[0].type)) {
        const kind = target.name.text === 'keys' ? 'dictkeys' : 'dictvalues';
        return { type: kind === 'dictkeys' ? arrayOf('text') : arrayOf(dictOf(args[0].type)), ir: { kind, input: args[0].ir } };
      }
      if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
          && target.expression.text === 'Object' && builtin(target.expression) && target.name.text === 'entries'
          && args.length === 1 && dictOf(args[0].type)) {
        // `[key, value]` pairs in property order.
        const type = valueType(checker.getTypeAtLocation(node));
        const pair = tupleOf(elementOf(type) ?? '');
        // (Pairs of strings are arrays of two strings.)
        const strings = dictOf(args[0].type) === 'text' && elementOf(elementOf(type) ?? '') === 'text';
        if (!strings && (pair?.length !== 2 || pair[0].type !== 'text' || pair[1].type !== dictOf(args[0].type))) {
          fail(node, 'Object.entries of a dictionary needs [string, value] pairs of its value type');
        }
        return { type, ir: { kind: 'dictentries', input: args[0].ir, type } };
      }
      if (ts.isPropertyAccessExpression(target) && !q(target)
          && ts.isIdentifier(target.expression) && target.expression.text === 'Math') {
        const decls = checker.getSymbolAtLocation(target.expression)?.declarations;
        const name = target.name.text;
        if (decls?.length && decls.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
          if (mathMethods.has(name) && args.length === 1) {
            return { type: 'f64', ir: { kind: 'math', name, value: toNumber(args[0], node.arguments[0]).ir } };
          }
          if (extrema.has(name) || name === 'hypot' || name === 'random' && !args.length
              || ['pow', 'atan2', 'imul'].includes(name) && args.length === 2) {
            return mathCall(name, node, args);
          }
        }
      }
      const fallback = fallbackCall(node, locals);
      if (fallback) return fallback;
      fail(node, 'unsupported call; only supported scalar functions and selected built-in Math operations are allowed: ' + node.expression.getText().slice(0, 60));
    }
    fail(node, 'unsupported expression: ' + K[node.kind]);
  }

  // The key type bounds the choice of fields, even when a call selects a symbol at runtime.
  function recordKeyRead(node, input, index, locals) {
    const symbol = index.type === 'symbol';
    if (!symbol && (!isPure(node.expression) || !isPure(node.argumentExpression))) return undefined;
    const names = fieldKeys(node);
    if (!names) return undefined;
    const fields = recordFields(input.type);
    const chosen = names.map(name => name !== undefined && fields.find(field => field.name === name));
    const type = valueType(checker.getTypeAtLocation(node));
    if (!chosen.length || chosen.some(field => !field) || !type) return undefined;
    // A field of an object whose fields change is read under its lock (see `findSharedRecords`).
    const shared = sharedRecordOf(input.type) && sharedRecords.get(sharedRecordOf(input.type));
    if (shared && definedOf(input.type)) return undefined;
    const name = symbol && '__tsr_lookup' + chainCount++;
    const object = symbol ? { kind: 'variable', name } : input.ir;
    const key = symbol ? { kind: 'variable', name: name + '_key' } : index.ir;
    const read = field => coerce({ type: field.type, ir: shared
      ? { kind: 'load', target: { kind: 'field', object, field: shared.members.get(field.name).ir } }
      : recordRead(field, object) }, type, node);
    let ir = read(chosen.at(-1));
    for (const field of chosen.slice(0, -1).reverse()) {
      const test = { kind: 'binary', op: '===', left: key, right: recordKeyIr(field.name, locals) };
      ir = { kind: 'conditional', test, yes: read(field), no: ir };
    }
    if (symbol) ir = { kind: 'bind', name, value: input.ir,
      then: { kind: 'bind', name: key.name, value: index.ir, then: ir } };
    return { type, ir };
  }

  // The property order an object literal of a record creates: keys in source order of first
  // appearance. A leading spread of a record copies that record's keys first (its own order);
  // a later spread, a spread bringing keys the record does not have, or a key whose position
  // depends on whether a spread optional field is present leave the order unknown.
  function noteLiteralOrder(type, node, fields, plainName) {
    const name = recordOf(type);
    if (tupleOf(type)) return;
    const facts = orderFacts(name);
    const keys = [];
    const uncertain = (key, property) => {
      if (symbolNames.has(key)) facts.unknownSymbols ??= property;
      else facts.unknownStrings ??= property;
    };
    let base;
    node.properties.forEach((property, index) => {
      if (ts.isSpreadAssignment(property)) {
        const spread = stripAssertions(property.expression);
        if (ts.isConditionalExpression(spread)) {
          for (const branch of [spread.whenTrue, spread.whenFalse].map(stripAssertions)) {
            if (!ts.isObjectLiteralExpression(branch)) continue;
            const symbols = new Set();
            for (const inner of branch.properties) {
              const key = plainName(inner);
              if (symbolNames.has(key)) symbols.add(key);
              if (key && !keys.includes(key)) keys.push(key);
              if (base?.fields.some(field => field.name === key)) uncertain(key, property);
            }
            noteChain(name, [...symbols]);
          }
          return;
        }
        const sourceType = valueType(typeAt(spread));
        const source = recordOf(sourceType) && !tupleOf(sourceType) && recordFields(sourceType);
        if (!source || source.some(field => !fields.some(own => own.name === field.name))) {
          facts.unknown ??= property;
          return;
        }
        if (fields.length === 1) return;
        if (index !== 0) {
          facts.unknown ??= property;
          return;
        }
        base = { name: recordOf(sourceType), fields: source, type: checker.getNonNullableType(typeAt(spread)) };
        if (base.name !== name) facts.includes.add(base.name);
        return;
      }
      const key = plainName(property);
      const inherited = base?.fields.find(field => field.name === key);
      if (inherited) {
        // The spread object has the key, so it keeps its position there, unless it may be missing.
        const optional = Boolean(recordProperty(base.type, key)?.flags & ts.SymbolFlags.Optional);
        if (optional) uncertain(key, property);
        return;
      }
      if (!keys.includes(key)) keys.push(key);
    });
    // ECMAScript orders string and symbol properties independently. Mixing
    // their edges would invent constraints when the same shape is built in
    // several different interleavings of the two kinds of key.
    for (const symbols of [false, true]) {
      const group = keys.filter(key => symbolNames.has(key) === symbols);
      if (base && group.length) {
        for (const field of base.fields) {
          if (symbolNames.has(field.name) === symbols) noteChain(name, [field.name, group[0]]);
        }
      }
      noteChain(name, group);
    }
  }

  function fixedKeysArgument(node) {
    let parent = node.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    const target = ts.isCallExpression(parent) && parent.expression;
    return target && ts.isPropertyAccessExpression(target) && ['keys', 'getOwnPropertySymbols'].includes(target.name.text)
      && ts.isIdentifier(target.expression) && target.expression.text === 'Object' && builtin(target.expression)
      && node.properties.some(p => p.name && ts.isComputedPropertyName(p.name) && symbolField(p.name.expression));
  }

  // Each constructor installs its own fields after those of its base. Methods
  // and accessors are on prototypes, so this lookup must never invoke them.
  function classOwnSymbols(info, input, locals) {
    const type = arrayOf('symbol');
    const name = '__tsr_symbols' + chainCount++;
    const keys = current => current.fields.flatMap(field => {
      const key = field.key === '@@toStringTag' ? internSymbolField(Symbol.toStringTag) : field.key;
      if (!symbolNames.has(key)) return [];
      const options = optionsAt(field.decl);
      if (!field.initializer && !(options.useDefineForClassFields ?? options.target >= ts.ScriptTarget.ES2022)) {
        fail(field.decl, 'enumerating an uninitialized symbol field requires define semantics for class fields');
      }
      return [recordKeyIr(key, locals)];
    });
    const cache = new Map();
    const all = current => {
      if (!current) return [];
      if (!cache.has(current)) cache.set(current, [...all(current.base), ...keys(current)]);
      return cache.get(current);
    };
    let then = { kind: 'arrayliteral', type, items: all(info) };
    // A base-typed receiver can hold any subclass. The deepest match wins.
    for (const child of classList.filter(other => other !== info && extendsClass(other, info)).sort((a, b) => a.depth - b.depth)) {
      if (all(child).length === all(child.base).length) continue;
      then = { kind: 'conditional', test: { kind: 'instanceof', value: { kind: 'variable', name }, class: child.name },
        yes: { kind: 'arrayliteral', type, items: all(child) }, no: then };
    }
    return { type, ir: { kind: 'bind', name, value: input.ir, then } };
  }

  // Bind the argument once, even for keys or a record with only symbols. Order the
  // array after lowering, once all creation sites for the record are known.
  function enumerateRecord(node, method, input, locals) {
    const operation = 'Object.' + method;
    const symbols = method === 'getOwnPropertySymbols';
    const keysOnly = symbols || method === 'keys';
    const fields = recordFields(input.type).filter(field => symbolNames.has(field.name) === symbols);
    const source = checker.getNonNullableType(typeAt(node.arguments[0]));
    const optional = field => Boolean(recordProperty(source, field.name)?.flags & ts.SymbolFlags.Optional);
    const sparse = fields.some(optional);
    let type = keysOnly ? arrayOf(symbols ? 'symbol' : 'text') : valueType(checker.getTypeAtLocation(node));
    // A direct literal with a symbol key can select the fallback any[] overload.
    // Recover the concrete element type from its visible fields.
    if (!elementOf(type)) {
      const types = [...new Set(fields.map(field => field.type))];
      const fieldType = types.length > 1 ? unionType(types) : types[0] ?? 'text';
      if (types.length > 1 && !unionOf(fieldType)) fail(node, operation + ' needs a supported union of field types');
      if (types.length > 1 && types.some(t => recordOf(t) && !sharedRecords.has(recordOf(t)))) {
        fail(node, operation + ' needs a shared record for an object in a union');
      }
      type = arrayOf(method === 'values' ? fieldType : fieldType === 'text' ? arrayOf('text')
        : tupleFromFields([{ name: '_0', type: 'text' }, { name: '_1', type: fieldType }]));
    }
    const element = elementOf(type ?? '');
    const pair = tupleOf(element);
    const value = method === 'values' ? element : pair?.[0].type === 'text' ? pair[1]?.type
      : elementOf(element ?? '') === 'text' ? 'text' : undefined;
    if (!element || !keysOnly && (!value || fields.some(field => isCollection(field.type)))) {
      fail(node, operation + ' needs record fields with a supported non-collection element type');
    }
    const name = '__tsr_enumerate' + chainCount++;
    const shared = sharedRecords.get(recordOf(input.type));
    const ordered = fields.map(field => {
      const key = recordKeyIr(field.name, locals);
      const object = { kind: 'variable', name };
      const read = shared
        ? { kind: 'load', target: { kind: 'field', object, field: shared.members.get(field.name).ir } }
        : recordRead(field, object);
      const itemValue = !keysOnly && coerce({ type: field.type, ir: read }, value, node);
      const item = keysOnly ? key : method === 'values' ? itemValue
        : pair ? { kind: 'recordliteral', type: element, fields: [key, itemValue] }
        : { kind: 'arrayliteral', type: element, items: [key, itemValue] };
      if (!sparse) return { field: field.name, item };
      const part = { kind: 'arrayliteral', type, items: [item] };
      const test = optional(field) && ownField(input.type, field, object);
      return { field: field.name, rank: insertionRanks.get(test) ?? initialRank, item: test ? { kind: 'conditional',
        test, yes: part, no: { kind: 'arrayliteral', type, items: [] } } : part };
    });
    const items = ordered.map(field => field.item);
    const order = sparse && shared && fields.length > 1 ? [] : undefined;
    enumerations.push({ node, operation, shape: { name: recordOf(input.type), fields: ordered }, items, order });
    const then = sparse ? { kind: 'arrayconcat', type, parts: items } : { kind: 'arrayliteral', type, items };
    if (order) then.order = order;
    return { type, ir: { kind: 'bind', name, value: input.ir, then } };
  }

  // The property order of every enumerated or serialized record: a topological order of
  // the creation facts (keys no object has together need no order between them), with
  // canonical array-index keys first in ascending order, as JavaScript orders own properties.
  function decideRecordOrders() {
    const interopRecords = new Set();
    const interopIr = interop.ir();
    if (interopIr) for (const type of interopIr.types) if (type.t === 'record') interopRecords.add(type.name);
    for (const entry of [...jsonRecords.values(), ...enumerations]) {
      const operation = entry.operation ?? 'JSON.stringify';
      const shape = entry.shape;
      const edges = new Map();
      const seen = new Set();
      let unknown;
      (function gather(name) {
        if (seen.has(name)) return;
        seen.add(name);
        if (interopRecords.has(name)) unknown ??= entry.node;
        const facts = recordOrders.get(name);
        if (!facts) return;
        unknown ??= operation === 'Object.getOwnPropertySymbols' ? facts.unknownSymbols : facts.unknownStrings;
        unknown ??= facts.unknown;
        for (const [from, to] of facts.edges) {
          if (!edges.has(from)) edges.set(from, new Set());
          to.forEach(key => edges.get(from).add(key));
        }
        facts.includes.forEach(gather);
      })(shape.name);
      if (unknown) {
        fail(entry.node, `${operation} needs the property order of ${shape.name} objects, which the program does not fix `
          + `(see ${unknown.getSourceFile().fileName}:${unknown.getSourceFile().getLineAndCharacterOfPosition(unknown.getStart()).line + 1})`);
      }
      const keys = shape.fields.map(field => field.field);
      const incoming = new Map(keys.map(key => [key, 0]));
      // Object rest drops fields without changing the relative order of those
      // it retains. Connect across each omitted key (a -> omitted -> b).
      for (const [key, next] of edges) {
        if (incoming.has(key)) continue;
        for (const targets of edges.values()) {
          if (targets.delete(key)) next.forEach(target => targets.add(target));
        }
        edges.delete(key);
      }
      for (const [from, to] of edges) {
        if (!incoming.has(from)) continue;
        for (const key of to) if (incoming.has(key)) incoming.set(key, incoming.get(key) + 1);
      }
      const order = [];
      const ready = keys.filter(key => incoming.get(key) === 0);
      while (ready.length) {
        const key = ready.shift();
        order.push(key);
        for (const next of edges.get(key) ?? []) {
          if (!incoming.has(next)) continue;
          incoming.set(next, incoming.get(next) - 1);
          if (incoming.get(next) === 0) ready.push(next);
        }
      }
      if (order.length !== keys.length) {
        fail(entry.node, `${operation} needs the property order of ${shape.name} objects, but the program creates them in different orders`);
      }
      const index = key => /^(?:0|[1-9][0-9]{0,9})$/u.test(key) && Number(key) < 2 ** 32 - 1 ? Number(key) : undefined;
      const indexed = order.filter(key => index(key) !== undefined).sort((a, b) => index(a) - index(b));
      const named = order.filter(key => index(key) === undefined);
      shape.fields = [...indexed, ...named].map(key => shape.fields.find(field => field.field === key));
      if (entry.items) shape.fields.forEach((field, index) => { entry.items[index] = field.item; });
      if (entry.order) entry.order.push(...shape.fields.map(field => field.rank));
    }
  }

  // `JSON.stringify(value, replacer?, space?)`: the emitter writes the value as V8 does, from a
  // shape the checked type gives (see `jsonShape`). Objects list their keys in JavaScript's
  // property order, which for a record is the order its object literals create them in: that
  // order is decided once lowering ends (`decideRecordOrders`), and a record whose order the
  // program does not fix fails there.
  function jsonCall(node, name, locals) {
    if (name === 'parse') {
      // The result is a dynamically typed value; TypeScript's `any` is read as `unknown`.
      const [textNode, reviver, ...more] = node.arguments;
      if (!textNode || more.length || node.arguments.some(ts.isSpreadElement)) fail(node, 'JSON.parse takes a string and a reviver');
      const text = expression(textNode, locals);
      if (text.type !== 'text') fail(textNode, 'JSON.parse of a value that is not a string is unsupported');
      if (reviver && !isUndefined(reviver)) return dynamic.parse(text, jsonCallback(reviver, locals, 'reviver'));
      return dynamic.parse(text);
    }
    if (name !== 'stringify') fail(node, `JSON.${name} is unsupported`);
    const [valueNode, replacer, space, ...rest] = node.arguments;
    if (!valueNode || rest.length || node.arguments.some(ts.isSpreadElement)) fail(node, 'JSON.stringify takes a value, a replacer and a space');
    let value = expression(valueNode, locals);
    // A replacer works on dynamic values: a static value is boxed first (it must not be used
    // again, as boxing an array moves it).
    const replacing = replacer && !isUndefined(replacer);
    if (replacing) value = dynamic.box(value, valueNode);
    const shape = jsonShape(checker.getTypeAtLocation(valueNode), value.type, valueNode);
    if (shape.t === 'opt' && !shape.null) {
      fail(valueNode, 'JSON.stringify of a value that may be undefined returns undefined, not a string; test it first');
    }
    const ir = { kind: 'jsonstringify', value: value.ir, shape };
    if (jsonDynamic(shape)) ir.dynamic = true;
    // A dynamic value TypeScript does not prove defined may be `undefined`: an optional string.
    const declared = checker.getTypeAtLocation(valueNode);
    // A function (an inherited method read as a value) is written as nothing too.
    if (shape.t === 'dyn' && (declared.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any) || mayBeEmpty(declared)
        || checker.getNonNullableType(declared).getCallSignatures().length)) ir.optional = true;
    if (replacing) {
      const bare = stripParens(replacer);
      if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) {
        ir.replacer = jsonCallback(bare, locals, 'replacer');
        // The replacer may return `undefined` for the value itself.
        ir.optional = true;
      } else {
        // An array of property names (strings and numbers; other elements are ignored).
        const keys = expression(replacer, locals);
        if (keys.type !== DYN && !elementOf(keys.type)) fail(replacer, 'a JSON.stringify replacer must be a function expression or an array');
        ir.keys = dynamic.box(keys, replacer).ir;
      }
    }
    if (space && !isUndefined(space)) {
      const gap = expression(space, locals);
      if (gap.type !== 'f64' && gap.type !== 'text') fail(space, 'JSON.stringify space must be a number or a string');
      ir.space = gap.ir;
      ir.spacetext = gap.type === 'text';
    }
    return { type: ir.optional ? 'optionaltext' : 'text', ir };
  }

  // A record (or an optional or array of records) becoming a dynamic value: a new object with
  // the record's properties in JavaScript's order (the order `JSON.stringify` writes, decided
  // when lowering ends), holding the record's arrays and records as dynamic values in turn.
  // The record must not be used again (a fresh object, or a local's last use), as an array
  // that becomes dynamic must not: then the dynamic object is the only reference, as in
  // JavaScript. Preserve each optional field's presence (see `decideBoxedFields`).
  const boxedRecords = new Set();
  const holdsRecords = type => Boolean(recordOf(type) && !tupleOf(type) && !sharedRecordOf(type)
    || definedOf(type) && holdsRecords(definedOf(type)) || elementOf(type) && holdsRecords(elementOf(type)));
  function boxRecords(value, node) {
    if (!holdsRecords(value.type)) return undefined;
    const shape = jsonShape(checker.getTypeAtLocation(node), value.type, node);
    const seen = new Set();
    (function check(part) {
      if (['number', 'bool', 'text', 'union', 'dyn'].includes(part.t)) return;
      if (part.t === 'opt' || part.t === 'array') return check(part.v);
      if (part.t === 'ref') {
        if (seen.has(part.id)) return;
        seen.add(part.id);
        boxedRecords.add(part.id);
        return jsonTable[part.id].fields.forEach(field => check(field.v));
      }
      fail(node, `a record holding ${part.t === 'tuple' ? 'a tuple' : part.t === 'dict' ? 'a dictionary' : 'this value'} cannot become a dynamically typed value`);
    })(shape);
    const bare = stripAssertions(node);
    if (elementOf(value.type)) value = owned(value, node);
    else if (value.ir.kind === 'variable') movedRecord(bare, node);
    else if (!ts.isObjectLiteralExpression(bare) && !ts.isCallExpression(bare) && !ts.isNewExpression(bare)) {
      fail(node, 'a record read from another value cannot become a dynamically typed value (JavaScript would share the object); copy it into a new object literal');
    }
    return { type: DYN, ir: { kind: 'dyn', op: 'box', args: [value.ir], shape } };
  }
  // A record local at its last use, declared in this function outside any loop around the use.
  function movedRecord(identifier, node) {
    const symbol = ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier
      ? checker.getShorthandAssignmentValueSymbol(identifier.parent) : checker.getSymbolAtLocation(identifier);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || ts.isParameter(declaration) || !currentFunction
        || !(declaration.pos >= currentFunction.pos && declaration.end <= currentFunction.end)) {
      fail(node, 'only a record local of this function (at its last use) or a fresh object can become a dynamically typed value (JavaScript would share it)');
    }
    let later = false;
    (function scan(child) {
      if (later) return;
      const referenced = ts.isShorthandPropertyAssignment(child.parent) && child.parent.name === child
        ? checker.getShorthandAssignmentValueSymbol(child.parent) : checker.getSymbolAtLocation(child);
      if (ts.isIdentifier(child) && child.pos > node.pos && referenced === symbol) later = true;
      else ts.forEachChild(child, scan);
    })(currentFunction);
    if (later) fail(node, 'a record that becomes a dynamically typed value cannot be used afterwards (JavaScript would share it)');
    for (let parent = node.parent; parent && parent !== currentFunction; parent = parent.parent) {
      if (ts.isIterationStatement(parent, false) && !(declaration.pos >= parent.pos && declaration.end <= parent.end)
          || ts.isFunctionLike(parent) && !(declaration.pos >= parent.pos && declaration.end <= parent.end)) {
        fail(node, 'a record declared outside a loop or closure cannot become a dynamically typed value inside it');
      }
    }
  }
  // Each optional field of a boxed record: an unset one is a missing property when no record
  // the program creates holds an explicit `undefined` there, a property holding `undefined`
  // when none leaves it missing, and a separate flag when both happen.
  function decideBoxedFields() {
    for (const id of boxedRecords) {
      const record = jsonTable[id];
      for (const field of record.fields) {
        if (field.v.t !== 'opt' || field.v.null) continue;
        const facts = presence.get(record.name + '.' + field.field)?.facts ?? new Set();
        if (!facts.has('undefined')) continue;
        if (facts.has('missing')) {
          field.presence = presenceBit(record.name, field.field);
        }
        field.present = true;
      }
    }
  }

  // Whether a JSON shape writes a dynamic value somewhere (which can throw: a circular structure).
  function jsonDynamic(shape, seen = new Set()) {
    if (shape.t === 'dyn') return true;
    if (shape.t === 'ref') {
      if (seen.has(shape.id)) return false;
      seen.add(shape.id);
      return jsonDynamic(jsonTable[shape.id], seen);
    }
    if (shape.v && jsonDynamic(shape.v, seen)) return true;
    return [...(shape.items ?? []), ...(shape.fields ?? [])].some(field => jsonDynamic(field.v, seen));
  }

  // A reviver of `JSON.parse` or a replacer function of `JSON.stringify`: a closure taking the
  // key (a string) and the value (dynamic) and returning a dynamic value. `this` (the holder)
  // and the reviver's third argument (the source text) are unsupported.
  function jsonCallback(node, locals, role) {
    const fnNode = stripParens(node);
    if (!ts.isArrowFunction(fnNode) && !ts.isFunctionExpression(fnNode)) {
      fail(node, `a JSON ${role} must be an arrow function or a function expression`);
    }
    if (fnNode.parameters.length > 2) fail(fnNode.parameters[2], `the third argument of a JSON ${role} is unsupported`);
    if (ts.isFunctionExpression(fnNode)) {
      (function scan(child) {
        if (child.kind === K.ThisKeyword) fail(child, `this in a JSON ${role} (the object holding the value) is unsupported`);
        if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) ts.forEachChild(child, scan);
      })(fnNode.body);
    }
    return closureExpression(fnNode, locals, 'fn<dyn;text;dyn>', false, { anyDynamic: true }).ir;
  }

  // How JSON.stringify writes a value of the TypeScript type `type` (compiled as `irType`).
  // Records are entries of `jsonTable` (named by `ref`), so recursive types terminate.
  function jsonShape(type, irType, node) {
    const unsupported = what => fail(node, `JSON.stringify of ${what} is unsupported`);
    if (irType === DYN) return { t: 'dyn' };
    if (irType === 'f64') return { t: 'number' };
    if (irType === 'bool') return { t: 'bool' };
    if (irType === 'text') return { t: 'text' };
    if (irType === 'date') return { t: 'date' };
    if (unionOf(irType)) return { t: 'union' };
    const parts = type.isUnion() ? type.types : [type];
    const defined = checker.getNonNullableType(type);
    const nullish = nullishOf(irType);
    if (nullish) return { t: 'opt', null: false, v: { t: 'opt', null: true, v: jsonShape(defined, nullish, node) } };
    if (definedOf(irType)) {
      const undefinedPart = parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      const nullPart = parts.some(part => part.flags & ts.TypeFlags.Null);
      return { t: 'opt', null: nullPart && !undefinedPart, v: jsonShape(defined, definedOf(irType), node) };
    }
    if (tupleOf(irType)) {
      const items = checker.isTupleType(defined) ? checker.getTypeArguments(defined) : [];
      const fields = tupleOf(irType);
      if (items.length !== fields.length) unsupported('this tuple');
      return { t: 'tuple', items: fields.map((field, index) => ({ field: field.name, v: jsonShape(items[index], field.type, node) })) };
    }
    if (elementOf(irType)) {
      const element = checker.getIndexTypeOfType(defined, ts.IndexKind.Number);
      if (!element) unsupported('this array');
      return { t: 'array', v: jsonShape(element, elementOf(irType), node) };
    }
    if (dictOf(irType)) {
      const element = checker.getIndexTypeOfType(defined, ts.IndexKind.String);
      if (!element) unsupported('this dictionary');
      return { t: 'dict', v: jsonShape(element, dictOf(irType), node) };
    }
    if (mapOf(irType) || setOf(irType)) return { t: 'empty' };
    if (numericTyped(irType) || irType === 'bytes') return { t: 'typed' };
    const record = recordOf(irType);
    if (record && !sharedRecordOf(irType)) {
      const key = record + '|' + checker.typeToString(defined);
      if (jsonRecords.has(key)) return { t: 'ref', id: jsonRecords.get(key).id };
      const entry = { id: jsonTable.length, shape: { t: 'record', name: record, fields: [] }, node };
      jsonTable.push(entry.shape);
      jsonRecords.set(key, entry);
      for (const field of recordFields(irType)) {
        if (symbolNames.has(field.name)) continue;
        if (hasFn(field.type)) fail(node, `JSON.stringify of a record with the function field ${field.name} is unsupported`);
        const property = checker.getPropertyOfType(defined, field.name);
        if (!property) unsupported('this record');
        const propertyType = checker.getTypeOfSymbolAtLocation(property, node);
        let shape = jsonShape(propertyType, field.type, node);
        // A missing optional property is `undefined`, which JSON.stringify skips.
        if (shape.t === 'opt' && property.flags & ts.SymbolFlags.Optional) shape = { ...shape, null: false };
        entry.shape.fields.push({ field: field.name, v: shape });
      }
      return { t: 'ref', id: entry.id };
    }
    if (classOf(irType) || sharedRecordOf(irType)) unsupported('an object whose fields change (a class instance)');
    unsupported(irType);
  }

  function recordKeyIr(field, locals) {
    // A registered key may have been declared in another function. Look it
    // up by its fixed registry name. Fresh keys need the original binding.
    const identity = symbolNames.get(field);
    const literal = text => ({ kind: 'textliteral', units: text.split('').map(char => char.charCodeAt(0)) });
    if (identity === undefined) return literal(field);
    if (typeof identity === 'symbol') return { kind: 'symbolcall', op: 'wellknown', args: [literal(identity.description)] };
    return typeof identity === 'string' ? { kind: 'symbolcall', op: 'for', args: [literal(identity)] }
      : expression(identity.valueDeclaration.name, locals).ir;
  }

  function recordHasOwn(node, object, key, locals, inherited = false) {
    const name = '__tsr_own' + chainCount++;
    const keyName = name + '_key';
    const source = checker.getNonNullableType(typeAt(inherited ? node.right : node.arguments[0]));
    const symbol = key.type === 'symbol';
    const fields = recordFields(object.type).filter(field => symbolNames.has(field.name) === symbol);
    const matchesKey = field => ({ kind: 'binary', op: '===', left: { kind: 'variable', name: keyName },
      right: recordKeyIr(field, locals) });
    const tests = fields.map(field => {
      const matches = matchesKey(field.name);
      if (!(recordProperty(source, field.name)?.flags & ts.SymbolFlags.Optional)) return matches;
      return { kind: 'binary', op: '&&', left: matches,
        right: ownField(object.type, field, { kind: 'variable', name }) };
    });
    if (inherited && !symbol) tests.push(...Object.getOwnPropertyNames(Object.prototype).map(matchesKey));
    const result = tests.length ? tests.reduce((left, right) => ({ kind: 'binary', op: '||', left, right })) : FALSE;
    if (inherited) return { type: 'bool', ir: { kind: 'bind', name: keyName, value: key.ir,
      then: { kind: 'bind', name, value: object.ir, then: result } } };
    return { type: 'bool', ir: { kind: 'bind', name, value: object.ir,
      then: { kind: 'bind', name: keyName, value: key.ir, then: result } } };
  }

  function ownPropertyTest(node, locals) {
    const target = stripParens(node.expression);
    const method = ts.isPropertyAccessExpression(target) && !q(target) && target.name.text === 'call' && stripParens(target.expression);
    const proto = method && ts.isPropertyAccessExpression(method) && !q(method) && method.name.text === 'hasOwnProperty'
      && stripParens(method.expression);
    if (!proto || !ts.isPropertyAccessExpression(proto) || q(proto) || proto.name.text !== 'prototype'
        || !ts.isIdentifier(proto.expression) || proto.expression.text !== 'Object' || !builtin(proto.expression)) return undefined;
    if (node.arguments.length !== 2 || node.arguments.some(ts.isSpreadElement)) fail(node, 'hasOwnProperty.call takes an object and a key');
    const [objectNode, keyNode] = node.arguments;
    let object = expression(objectNode, locals);
    const key = expression(keyNode, locals);
    if (key.type === 'symbol' && symbolDictionary(objectNode)) {
      return { type: 'bool', ir: { kind: 'maphas', input: readShared(object, objectNode).ir, key: key.ir } };
    }
    if (dictOf(object.type) && key.type === 'text') {
      return { type: 'bool', ir: { kind: 'dicthas', input: object.ir, key: key.ir, inherited: false } };
    }
    if (objectOf(object.type) && key.type === 'f64') {
      // `null` or `undefined` has no properties to test: JavaScript throws a TypeError.
      if (definedOf(object.type)) {
        if (insideCaughtBlock(node)) fail(objectNode, 'hasOwnProperty.call on a value that may be empty inside a try block with a catch clause is unsupported');
        object = { type: definedOf(object.type), ir: { kind: 'unwrap', value: object.ir } };
      }
      const field = indexFieldOf(classAtValue(objectNode));
      if (!field) fail(objectNode, 'hasOwnProperty.call with a number key needs an array-like object');
      return { type: 'bool', ir: { kind: 'dicthas', input: { kind: 'load', target: { kind: 'field', object: object.ir, field: field.ir } },
        key: { kind: 'numbertext', value: key.ir }, inherited: false } };
    }
    if (recordOf(object.type) && ['text', 'symbol'].includes(key.type)) return recordHasOwn(node, object, key, locals);
    fail(node, 'hasOwnProperty.call is supported on dictionaries, array-like objects and records');
  }

  // Trailing optional parameters a call leaves out are `undefined`.
  function invokeIr(callee, args, node, locals) {
    // Optional parameters a call leaves out are `undefined` (the checker allows leaving out
    // only optional ones).
    const fill = params => {
      if (args.length > params.length || params.slice(args.length).some(param => !definedOf(param))) {
        fail(node, 'a function value must be called with exactly its declared parameters');
      }
      return params.slice(args.length).map(type => ({ kind: 'undefined', type }));
    };
    const owned = funcOf(callee.type);
    if (owned) {
      const missing = fill(owned.params);
      const lookup = callee.ir.kind === 'unwrap' && callee.ir.value.kind === 'dictget';
      return { type: owned.result, ir: { kind: 'callfunc', callee: lookup ? callee.ir.value : callee.ir,
        ...(lookup ? { missing: originalCalleeText(node) + ' is not a function' } : {}),
        args: [...args.map((arg, index) => owned.params[index].startsWith('mut<')
          ? lentArgument(node, index, owned.params[index].slice(4, -1), locals)
          : coerce(arg, owned.params[index], node.arguments[index])), ...missing] } };
    }
    const signature = fnOf(callee.type);
    if (!signature) fail(node.expression, 'expected a function value');
    // A local closure taking lifted locals (see liftedCaptures): this call lends them first.
    const closureLocal = ts.isIdentifier(stripParens(node.expression)) && locals.get(referenced(stripParens(node.expression)));
    const lifted = closureLocal?.closure && liftedParams.get(closureLocal.closure);
    if (lifted) {
      const lent = lifted.map(item => {
        const local = locals.get(item.symbol);
        if (!local || !local.mutable) fail(node, `${item.name} must be a mutable local of this function to be lent to the closure`);
        node.arguments.forEach(argument => (function scan(child) {
          if (ts.isIdentifier(child) && referenced(child) === item.symbol) fail(argument, `${item.name} is lent to the closure and cannot be used in its arguments`);
          ts.forEachChild(child, scan);
        })(argument));
        return { kind: 'variable', name: local.name };
      });
      const rest = signature.params.slice(lifted.length);
      if (args.length !== rest.length) fail(node, 'a function value must be called with exactly its declared parameters');
      return { type: signature.result, ir: { kind: 'invoke', callee: callee.ir,
        args: [...lent, ...args.map((arg, index) => coerce(arg, rest[index], node.arguments[index]))] } };
    }
    const missing = fill(signature.params);
    return { type: signature.result, ir: { kind: 'invoke', callee: callee.ir,
      args: [...args.map((arg, index) => signature.params[index].startsWith('mut<')
        ? lentArgument(node, index, signature.params[index].slice(4, -1), locals)
        : coerce(arg, signature.params[index], node.arguments[index])), ...missing] } };
  }

  // `(f || g)(args);` with a pure, optional function value `f` and a module function `g`: the
  // callee is `f` when it is set (a function is truthy), else `g`; the arguments are evaluated
  // after it either way.
  function fallbackCall(node, locals, statement = false) {
    if (!ts.isCallExpression(node) || q(node) || node.arguments.some(ts.isSpreadElement)) return undefined;
    const callee = stripParens(node.expression);
    if (!ts.isBinaryExpression(callee) || ![K.BarBarToken, K.QuestionQuestionToken].includes(callee.operatorToken.kind) || !isPure(callee.left)) return undefined;
    const fallback = ts.isIdentifier(stripParens(callee.right)) && funcs.get(targetSymbol(stripParens(callee.right)));
    const value = expression(callee.left, locals);
    const defined = definedOf(value.type);
    if (!fallback || fallback.generic || fallback.rest || !fnOf(defined ?? '') && !funcOf(defined ?? '')) return undefined;
    const yes = invokeIr({ type: defined, ir: { kind: 'unwrap', value: value.ir } }, node.arguments.map(arg => expression(arg, locals)), node, locals);
    const args = node.arguments.map(arg => expression(arg, locals));
    if (args.length > fallback.params.length || fallback.params.some((_, index) => index >= args.length && !fallback.optional[index])) {
      fail(node, 'the fallback function does not take these arguments');
    }
    const no = { kind: 'call', name: callName(fallback, args.length), args: callArguments(fallback, node, args, locals) };
    if (!statement) {
      const result = valueType(checker.getTypeAtLocation(node));
      if (result === 'void') fail(node, 'a call that returns nothing has no value');
      if (!result) fail(node, 'unsupported result type: ' + typeName(checker.getTypeAtLocation(node)));
      return { type: result, ir: { kind: 'conditional', test: condition(callee.left, locals).ir,
        yes: coerce(yes, result, node), no: coerce({ type: fallback.result, ir: no }, result, node) } };
    }
    return { type: 'void', statement: { kind: 'if', test: condition(callee.left, locals).ir,
      yes: [{ kind: 'expr', value: yes.ir }], no: [{ kind: 'expr', value: no }] } };
  }

  function tupleElement(node) {
    const type = checker.getNonNullableType(typeAt(node.expression));
    const index = stripParens(node.argumentExpression);
    if (!checker.isTupleType(type) || !ts.isNumericLiteral(index)) return false;
    const position = Number(index.text);
    const { fixedLength, elementFlags } = type.target;
    return Number.isInteger(position) && position >= 0 && position < fixedLength
      && Boolean(elementFlags[position] & ts.ElementFlags.Required);
  }

  // An argument a function value changes in place: a local (or a parameter the function may
  // change) that no other argument uses.
  function lentArgument(node, index, type, locals) {
    const argument = node.arguments[index];
    const symbol = ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument);
    const local = symbol && locals.get(symbol);
    if (!local || local.type !== type || (local.parameter && !local.changes) || local.loopBorrow) {
      fail(argument, 'a function value that changes this array needs a local (or a parameter it may change)');
    }
    if (iterating.has(symbol)) fail(argument, 'an array cannot change while for...of iterates it');
    node.arguments.forEach((other, position) => {
      if (position === index) return;
      (function scan(child) {
        if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol && !copyingRead(child)) {
          fail(other, 'an array passed to be changed cannot also be used in another argument');
        }
        ts.forEachChild(child, scan);
      })(other);
    });
    return { kind: 'variable', name: local.name };
  }

  // Whether `argument` is the last use of a collection local the current function owns, so a
  // callee keeping a copy of it is unobservable: no later reference to the local or to a local
  // initialized from it (a view such as `new DataView(bytes.buffer)`), no closure using it, and
  // the call is not repeated by a loop the local outlives.
  // `moving`: the expression that moves the array out (a local it initializes holds the array
  // itself, not a value derived from it).
  function lastUse(argument, moving) {
    argument = stripParens(argument);
    if (!ts.isIdentifier(argument) || !currentFunction) return false;
    const symbol = checker.getSymbolAtLocation(argument);
    const declaration = symbol?.valueDeclaration;
    // A `for...of` binding names an element of the array iterated, which stays shared.
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isVariableStatement(declaration.parent.parent)
        || aliases.has(symbol) || loopBorrowed.has(symbol)
        || symbols.get(canonical(symbol))?.data) return false;
    if (!(declaration.pos >= currentFunction.pos && declaration.end <= currentFunction.end)) return false;
    const watched = new Set([symbol]);
    let closure = false;
    (function derive(child, inFunction) {
      if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol && inFunction) closure = true;
      if (ts.isVariableDeclaration(child) && child.initializer && ts.isIdentifier(child.name)
          && !(moving && stripAssertions(child.initializer) === moving)) {
        let mentions = false;
        (function scan(inner) {
          if (ts.isIdentifier(inner) && checker.getSymbolAtLocation(inner) === symbol) mentions = true;
          else ts.forEachChild(inner, scan);
        })(child.initializer);
        if (mentions) watched.add(checker.getSymbolAtLocation(child.name));
      }
      ts.forEachChild(child, inner => derive(inner, inFunction || ts.isFunctionLike(inner)));
    })(currentFunction.body ?? currentFunction, false);
    if (closure) return false;
    let later = false;
    (function scan(child) {
      if (later) return;
      if (ts.isIdentifier(child) && child.pos > argument.end && watched.has(checker.getSymbolAtLocation(child))) later = true;
      else ts.forEachChild(child, scan);
    })(currentFunction);
    if (later) return false;
    for (let parent = argument.parent; parent && parent !== currentFunction; parent = parent.parent) {
      if (ts.isIterationStatement(parent, false) && !(declaration.pos >= parent.pos && declaration.end <= parent.end)) return false;
    }
    return true;
  }

  // A parameter of the current function passed on as it is: if the callee keeps it, the
  // current function keeps it too, and its own callers must pass fresh values.
  function forwarded(argument) {
    argument = stripParens(argument);
    const declaration = ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument)?.valueDeclaration;
    if (!declaration || !ts.isParameter(declaration) || declaration.parent !== currentFunction
        || inlinedParams.has(checker.getSymbolAtLocation(argument))) return undefined;
    // Only a borrowed Uint8Array parameter, which the call copies (a borrowed array is not
    // owned by this function, so keeping it would need the caller's array).
    if (valueType(checker.getTypeAtLocation(declaration)) !== 'bytes') return undefined;
    return { declaration: currentFunction, index: currentFunction.parameters.indexOf(declaration) };
  }

  // The arguments of a call of a compiled function (or method or constructor) with
  // parameters `fn.params`: changed collections pass a local, kept ones are checked later.
  function callArguments(fn, node, args, locals) {
    const argNodes = node.arguments ?? [];
    if (!(args.length <= fn.params.length && fn.params.every((_, index) => index < args.length || fn.optional[index]))) {
      fail(node, 'the arguments do not match the parameters of the function called');
    }
    const ir = fn.params.map((type, index) => {
      if (fn.rest && index === fn.params.length - 1) {
        if (mutatedParams.get(fn.declaration)?.has(index)) fail(node, 'a function that changes its rest parameter is unsupported');
        return args[index].ir;
      }
      if (index >= args.length) return type === 'unit' ? UNIT : { kind: 'undefined', type };
      const argument = argNodes[index];
      if (mutatedParams.get(fn.declaration)?.has(index) && isCollection(type)) {
        // The callee changes this array or dictionary in place: pass a mutable local.
        const symbol = ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument);
        const local = symbol && locals.get(symbol);
        if (!local || local.type !== type || (local.parameter && !local.changes) || local.loopBorrow) {
          fail(argument, 'a function that changes this array or dictionary needs a local (or a parameter it may change)');
        }
        if (iterating.has(symbol)) fail(argument, keyOf(type) ? 'a Map or Set cannot change while it is iterated'
          : 'an array cannot change while for...of iterates it');
        argNodes.forEach((other, position) => {
          if (position === index) return;
          (function scan(child) {
            if (ts.isIdentifier(child) && checker.getSymbolAtLocation(byteAlias(child) ?? child)
                === checker.getSymbolAtLocation(byteAlias(argument) ?? argument) && !copyingRead(child)) {
              fail(other, 'an array passed to be changed cannot also be used in another argument');
            }
            ts.forEachChild(child, scan);
          })(other);
        });
        return { kind: 'variable', name: local.name };
      }
      if (isCollection(definedOf(type) ?? type)) {
        if (definedOf(type) || fn.optional[index]) {
          // An optional collection parameter is passed by value: the callee owns it.
          return coerce(owned(args[index], argument), type, argument);
        }
        escapingChecks.push({ declaration: fn.declaration, index, node: argument, last: lastUse(argument), forward: forwarded(argument) });
      }
      if (type === 'bytes') {
        escapingChecks.push({ declaration: fn.declaration, index, node: argument, last: lastUse(argument), forward: forwarded(argument) });
      }
      return coerce(args[index], type, argument);
    });
    checkClosureArguments(node, args, locals);
    // `f(x, (x = value))`: the earlier argument passes the old value, as a copy (a borrow of the
    // local could not outlive the assignment).
    ir.forEach((value, index) => {
      if (value?.kind !== 'assignvalue') return;
      for (let earlier = 0; earlier < index; earlier++) {
        if (ir[earlier]?.kind === 'variable' && ir[earlier].name === value.name) {
          const name = '__tsr_old' + chainCount++;
          ir[earlier] = { kind: 'bind', name, value: ir[earlier], then: { kind: 'variable', name } };
        }
      }
    });
    return ir;
  }

  // The argument values of a call of `fn`: the arguments for a rest parameter are gathered into
  // a fresh array (spread arguments are copied in).
  function argumentValues(fn, node, locals) {
    const argNodes = node.arguments ?? [];
    if (!fn?.rest) return argNodes.map(arg => expression(arg, locals));
    const fixed = fn.params.length - 1;
    if (argNodes.slice(0, fixed).some(ts.isSpreadElement)) fail(node, 'spread arguments before a rest parameter are unsupported');
    const values = argNodes.slice(0, fixed).map(arg => expression(arg, locals));
    while (values.length < fixed) {
      if (!fn.optional[values.length]) fail(node, 'the arguments do not match the parameters of the function called');
      values.push({ type: fn.params[values.length], ir: { kind: 'undefined', type: fn.params[values.length] } });
    }
    const type = fn.params[fixed];
    values.push({ type, ir: arrayElements(argNodes.slice(fixed), type, locals) });
    return values;
  }

  // The IR of an array of `type` from literal elements, which may include spreads.
  function arrayElements(elements, type, locals) {
    const element = elementOf(type);
    if (elements.some(ts.isSpreadElement)) {
      // `[a, ...b, c]`: consecutive plain items form literal parts between the spread arrays.
      const parts = [];
      let pending = [];
      const flush = () => {
        if (pending.length) parts.push({ kind: 'arrayliteral', type, items: pending });
        pending = [];
      };
      for (const item of elements) {
        if (ts.isOmittedExpression(item)) fail(item, 'array holes are unsupported');
        if (ts.isSpreadElement(item)) {
          const spread = stripAssertions(item.expression);
          if (ts.isArrayLiteralExpression(spread) && !spread.elements.length) continue;
          flush();
          const part = iterableArray(item.expression, locals);
          if (part.type !== type) fail(item, `spread of ${part.type} into ${type} is unsupported`);
          parts.push(part.ir);
        } else {
          pending.push(coerce(owned(expression(item, locals), item), element, item));
        }
      }
      flush();
      return { kind: 'arrayconcat', type, parts };
    }
    const items = elements.map(item => {
      if (ts.isOmittedExpression(item)) fail(item, 'array holes are unsupported');
      return coerce(owned(expression(item, locals), item), element, item);
    });
    return { kind: 'arrayliteral', type, items };
  }

  // The compiler type of a Map or Set expression, or undefined.
  function collectionType(node) {
    const value = valueType(typeAt(node));
    const type = sharedCollectionOf(value)?.sharedCollection ?? value;
    return keyOf(type) ? type : undefined;
  }

  // Why a checked Map or Set type has no compiler type.
  function collectionProblem(node, type) {
    const name = type.symbol?.name ?? type.aliasSymbol?.name;
    if (WEAK_TYPES.has(name)) weakProblem(node, type);
    fail(node, 'Map and Set keys must be numbers, strings, booleans or symbols (object keys compare by identity), '
      + 'with supported values: ' + typeName(type));
  }

  // `new Map()`, `new Map([[k, v], ...])`, `new Map(map)`, `new Set()`, `new Set(iterable)`.
  function newCollection(node, locals) {
    const constructor = node.expression.text;
    const contextual = checker.getContextualType(node);
    let type = contextual && unshared(valueType(contextual));
    if (definedOf(type)) type = definedOf(type);
    const wanted = constructor === 'Map' ? mapOf : setOf;
    if (!wanted(type)) type = unshared(valueType(checker.getTypeAtLocation(node)));
    if (!wanted(type)) collectionProblem(node, checker.getTypeAtLocation(node));
    const args = node.arguments ?? [];
    if (args.length > 1) fail(node, `new ${constructor} takes at most one argument`);
    const source = args[0] && stripAssertions(args[0]);
    if (!source) {
      return { type, ir: constructor === 'Map' ? { kind: 'mapliteral', type, entries: [] } : { kind: 'setfrom', type } };
    }
    if (collectionType(source) === type) {
      return { type, ir: { kind: 'mapcopy', input: expression(source, locals).ir } };
    }
    if (constructor === 'Set') {
      const values = iterableArray(source, locals);
      if (elementOf(values.type) !== setOf(type)) fail(source, `new Set of ${values.type} does not match ${type}`);
      return { type, ir: { kind: 'setfrom', type, input: values.ir } };
    }
    const [key, value] = mapOf(type);
    const pairType = checker.getTypeAtLocation(source);
    const pair = checker.isArrayType(pairType) && checker.getTypeArguments(pairType)[0];
    if (!ts.isArrayLiteralExpression(source) && pair && checker.isTupleType(pair) && pair.target.fixedLength === 2
        && !pair.target.hasRestElement && pair.target.elementFlags.every(flag => flag & ts.ElementFlags.Required)) {
      // `new Map(pairs)` of an array of [key, value] tuples.
      const input = expression(source, locals);
      const element = elementOf(input.type);
      const fields = element && tupleOf(element);
      const fits = fields ? fields[0].type === key && fields[1].type === value
        : element && elementOf(element) === key && key === value;
      if (!fits) fail(source, `new Map pairs of ${input.type} do not match ${type}`);
      return { type, ir: { kind: 'mapfrompairs', type, input: input.ir } };
    }
    if (!ts.isArrayLiteralExpression(source)) {
      fail(source, 'new Map takes an array literal of [key, value] pairs or another Map of the same type');
    }
    const entries = source.elements.map(pair => {
      pair = stripAssertions(pair);
      if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2 || pair.elements.some(ts.isSpreadElement)) {
        fail(pair, 'new Map entries must be [key, value] array literals');
      }
      const [k, v] = pair.elements;
      return { key: coerce(expression(k, locals), key, k), value: coerce(owned(expression(v, locals), v), value, v) };
    });
    return { type, ir: { kind: 'mapliteral', type, entries } };
  }

  // What `[...node]`, `Array.from(node)` and `new Set(node)` iterate, as an array: an array, a
  // Set's values, or a Map's keys or values. [key, value] entries (tuples) are unsupported.
  function iterableArray(node, locals) {
    node = stripParens(node);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression) && !q(node)
        && !node.arguments.length && ['keys', 'values', 'entries'].includes(node.expression.name.text)
        && collectionType(node.expression.expression)) {
      const type = collectionType(node.expression.expression);
      const method = node.expression.name.text;
      if (method === 'entries') {
        const iterator = generators.entries(node, locals);
        return { type: arrayOf(yieldedOf(iterator.type)), ir: { kind: 'gendrain', input: iterator.ir } };
      }
      const input = expression(node.expression.expression, locals).ir;
      if (setOf(type) || method === 'keys') return { type: arrayOf(keyOf(type)), ir: { kind: 'mapkeys', input } };
      const value = mapOf(type)[1];
      if (definedOf(value)) fail(node, 'arrays of optional values are unsupported');
      return { type: arrayOf(value), ir: { kind: 'mapvalues', input } };
    }
    const type = unshared(valueType(typeAt(node)));
    if (classOf(type)) {
      const iterator = classIterator(expression(node, locals), node);
      return { type: arrayOf(yieldedOf(iterator.type)), ir: { kind: 'gendrain', input: iterator.ir } };
    }
    if (yieldedOf(type)) {
      // Every value an iterator has left (a generator runs to its end).
      const input = expression(node, locals);
      if (!yieldedOf(input.type)) fail(node, 'expected an iterator');
      return { type: arrayOf(yieldedOf(input.type)), ir: { kind: 'gendrain', input: input.ir } };
    }
    if (setOf(type)) return { type: arrayOf(setOf(type)), ir: { kind: 'mapkeys', input: expression(node, locals).ir } };
    if (mapOf(type)) fail(node, 'spreading a Map makes [key, value] entries, which are unsupported; use keys() or values()');
    if (elementOf(type)) return expression(node, locals);
    if (type === 'bytes' || numericTyped(type)) {
      // A typed array iterates its elements as numbers.
      return { type: arrayOf('f64'), ir: { kind: 'typedtoarray', input: expression(node, locals).ir } };
    }
    // A string iterates its code points, each a string.
    if (type === 'text') return { type: arrayOf('text'), ir: { kind: 'textop', op: 'codepoints', input: expression(node, locals).ir, args: [] } };
    fail(node, 'only arrays, Sets and Map keys or values can be spread');
  }

  // Map and Set methods, and `Array.from(iterable)`.
  function mapCall(node, locals) {
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target) || q(target) || q(node)) return undefined;
    if (ts.isIdentifier(target.expression) && TYPED_ARRAYS.has(target.expression.text) && builtin(target.expression)
        && target.name.text === 'of') {
      // `Uint8Array.of(a, b, ...)`: as `new Uint8Array([a, b, ...])`.
      const type = `typed<${TYPED_ARRAYS.get(target.expression.text)}>`;
      if (node.arguments.some(ts.isSpreadElement)) fail(node, `${target.expression.text}.of with spread arguments is unsupported`);
      const items = node.arguments.map(arg => {
        const value = expression(arg, locals);
        if (value.type !== 'f64') fail(arg, `${target.expression.text}.of takes numbers`);
        return value.ir;
      });
      return { type, ir: { kind: 'typednew', type, source: { kind: 'arrayliteral', type: arrayOf('f64'), items } } };
    }
    if (ts.isIdentifier(target.expression) && TYPED_ARRAYS.has(target.expression.text) && builtin(target.expression)
        && target.name.text === 'from') {
      // `Uint8Array.from(source, mapFn?)`: the source's elements (an array or a typed array,
      // read in order), each passed through `mapFn(value, index)` when given, then converted
      // as the typed array stores them (ToUint8 for Uint8Array), as `new Uint8Array(numbers)`.
      const type = `typed<${TYPED_ARRAYS.get(target.expression.text)}>`;
      if (node.arguments.length < 1 || node.arguments.length > 2 || node.arguments.some(ts.isSpreadElement)) {
        fail(node, `${target.expression.text}.from takes a source and an optional mapping function (no thisArg)`);
      }
      let source = host.copyBuffer(expression(node.arguments[0], locals));
      if (node.arguments.length === 2) {
        const element = elementOf(source.type);
        if (!element) fail(node.arguments[0], `${target.expression.text}.from with a mapping function needs an array source`);
        const callback = lowerCallback(node.arguments[1], locals, { element, result: 'f64', owner: 'from' });
        source = { type: arrayOf('f64'), ir: { kind: 'arraycallback', op: 'map', input: source.ir, callback } };
      }
      if (source.type !== arrayOf('f64') && !numericTyped(source.type) && source.type !== 'bytes') {
        fail(node.arguments[0], `${target.expression.text}.from needs a number array or a typed array`);
      }
      return { type, ir: { kind: 'typednew', type, source: source.ir } };
    }
    if (ts.isIdentifier(target.expression) && target.expression.text === 'Array' && builtin(target.expression)
        && target.name.text === 'from') {
      const shape = node.arguments.length === 2 && stripAssertions(node.arguments[0]);
      if (shape && ts.isObjectLiteralExpression(shape) && shape.properties.length === 1
          && ts.isPropertyAssignment(shape.properties[0]) && !ts.isComputedPropertyName(shape.properties[0].name)
          && shape.properties[0].name.text === 'length') {
        // `Array.from({ length }, (_, index) => ...)`: the callback sees only the index.
        const length = expression(shape.properties[0].initializer, locals);
        if (length.type !== 'f64') fail(shape, 'Array.from needs a numeric length');
        const type = unshared(valueType(checker.getTypeAtLocation(node)));
        if (!elementOf(type)) fail(node, 'unsupported result type: ' + typeName(checker.getTypeAtLocation(node)));
        const callback = lowerCallback(node.arguments[1], locals, { element: 'f64', result: elementOf(type), skipElement: true });
        return { type, ir: { kind: 'arraycallback', op: 'map', input: { kind: 'arrayrange', length: length.ir }, callback } };
      }
      if (node.arguments.length === 2 && !node.arguments.some(ts.isSpreadElement)) {
        // `Array.from(iterable, (value, index) => ...)`: as `map` over the iterated values. An
        // array is iterated in place (a callback that changes it fails, as for `map`); a string's
        // code points cannot change; a Set, Map keys or values, or a typed array are read from a
        // copy, exact only while the callback cannot reach the source, so it may not name it. A
        // generator would interleave its steps with the callback's, so it is unsupported.
        const sourceNode = stripParens(node.arguments[0]);
        const collectionCall = ts.isCallExpression(sourceNode) && ts.isPropertyAccessExpression(sourceNode.expression)
          && ['keys', 'values'].includes(sourceNode.expression.name.text) && collectionType(sourceNode.expression.expression);
        const sourceType = collectionCall ? collectionCall : valueType(typeAt(node.arguments[0]));
        if (classOf(sourceType) || yieldedOf(sourceType)) fail(node.arguments[0], 'Array.from of an iterator with a mapping function is unsupported');
        const part = iterableArray(node.arguments[0], locals);
        if (!elementOf(sourceType) && sourceType !== 'text') {
          let root = stripParens(node.arguments[0]);
          while (ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression)) root = stripParens(root.expression.expression);
          while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = stripParens(root.expression);
          const symbol = ts.isIdentifier(root) && checker.getSymbolAtLocation(root);
          if (!symbol) fail(node.arguments[0], 'Array.from with a mapping function needs its source held by a name');
          (function scan(child) {
            if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol) {
              fail(child, 'an Array.from mapping function cannot use the collection it reads');
            }
            ts.forEachChild(child, scan);
          })(node.arguments[1]);
        }
        const type = valueType(checker.getTypeAtLocation(node));
        if (!elementOf(type)) fail(node, 'unsupported result type: ' + typeName(checker.getTypeAtLocation(node)));
        const element = elementOf(part.type);
        if (!element) fail(node.arguments[0], 'Array.from needs an iterable of supported values');
        const callback = lowerCallback(node.arguments[1], locals, { element, result: elementOf(type), owner: 'from' });
        return { type, ir: { kind: 'arraycallback', op: 'map', input: part.ir, callback } };
      }
      if (node.arguments.length !== 1) fail(node, 'Array.from takes an iterable and an optional mapping function (no thisArg)');
      const part = iterableArray(node.arguments[0], locals);
      return { type: part.type, ir: { kind: 'arrayconcat', type: part.type, parts: [part.ir] } };
    }
    const type = collectionType(target.expression);
    if (!type) return undefined;
    const name = target.name.text;
    const key = keyOf(type);
    const value = mapOf(type)?.[1];
    const kind = value ? 'Map' : 'Set';
    switch (name) {
      case 'get': case 'has': {
        if (node.arguments.length !== 1 || name === 'get' && !value) fail(node, `${kind}.${name} takes one key`);
        const input = expression(target.expression, locals);
        const k = coerce(expression(node.arguments[0], locals), key, node.arguments[0]);
        if (name === 'has') return { type: 'bool', ir: { kind: 'maphas', input: input.ir, key: k } };
        return { type: definedOf(value) ? value : optionalOf(value), ir: { kind: 'mapget', input: input.ir, key: k } };
      }
      case 'delete': {
        // The result is used: only where nothing else can observe the collection meanwhile.
        let context = node;
        while (ts.isParenthesizedExpression(context.parent)
            || ts.isPrefixUnaryExpression(context.parent) && context.parent.operator === K.ExclamationToken
            || ts.isBinaryExpression(context.parent) && logical.has(context.parent.operatorToken.kind)) {
          context = context.parent;
        }
        const parent = context.parent;
        if (!((ts.isIfStatement(parent) || ts.isWhileStatement(parent)) && parent.expression === context
            || ts.isConditionalExpression(parent) && parent.condition === context
            || ts.isReturnStatement(parent) || ts.isExpressionStatement(parent)
            || ts.isVariableDeclaration(parent) && parent.initializer === context)) {
          fail(node, `use ${kind}.delete as a statement, a condition, a return value or an initializer`);
        }
        const viaField = fieldDelete(node, locals);
        if (viaField) return viaField;
        const { prefix, ir } = mapChange(node, locals);
        if (prefix.length) fail(node, `chain ${kind}.delete only as a statement`);
        return { type: 'bool', ir };
      }
      case 'set': case 'add': case 'clear':
        fail(node, `${kind}.${name} must be a statement (JavaScript would share the ${kind} it returns)`);
        break;
      case 'keys': case 'values': case 'entries':
        fail(node, `${kind} iterators are only supported in for...of, spread, Array.from and new Set`);
        break;
      case 'forEach':
        fail(node, `${kind}.forEach must be a statement`);
        break;
      default:
        fail(node, `unsupported ${kind} method: ${name}`);
    }
  }

  // Whether `node` may change the collection `symbol`: a change method on it, or passing it to a
  // function that changes that parameter.
  function changesCollection(node, symbol) {
    let found = false;
    (function scan(child) {
      if (found) return;
      if (ts.isCallExpression(child)) {
        const target = child.expression;
        if (ts.isPropertyAccessExpression(target) && ['set', 'add', 'delete', 'clear', 'push'].includes(target.name.text)
            && ts.isIdentifier(stripParens(target.expression))
            && checker.getSymbolAtLocation(stripParens(target.expression)) === symbol) found = true;
        const callee = funcs.get(targetSymbol(target));
        const mutated = callee && mutatedParams.get(callee.declaration);
        child.arguments.forEach((argument, index) => {
          if (mutated?.has(index) && ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument) === symbol) found = true;
        });
      }
      ts.forEachChild(child, scan);
    })(node);
    return found;
  }

  // `d[key] = value` and `delete d[key]` on a symbol index signature use the same
  // updates as a Map, including the locked path for fields and shared storage.
  function symbolDictionaryUpdate(node, locals) {
    const remove = ts.isDeleteExpression(node);
    if (!remove && !(ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken)) return undefined;
    const access = stripParens(remove ? node.expression : node.left);
    if (!ts.isElementAccessExpression(access) || q(access) || !symbolDictionary(access.expression)) return undefined;
    const receiver = stripParens(access.expression);
    const type = unshared(safeValueType(checker.getNonNullableType(typeAt(receiver))));
    if (mapOf(type)?.[0] !== 'symbol') fail(access, 'unsupported symbol dictionary value type');
    const op = remove ? 'delete' : 'set';
    const args = remove ? [access.argumentExpression] : [access.argumentExpression, node.right];
    const state = stateCollectionAt(receiver);
    let target;
    if (handleAt(receiver, locals)) {
      const object = definedReceiver(expression(receiver, locals), receiver);
      if (definedOf(object.type)) fail(receiver, 'test the symbol dictionary before changing it');
      target = { kind: 'field', object: object.ir, field: 'items' };
    } else if (state) {
      usedData.add(state);
      target = { kind: 'static', name: state.irName };
    } else if (namedAccess(receiver)) {
      const member = memberAt(receiver, true);
      if (!member || !['field', 'static'].includes(member.kind) || ctorFieldLocal(receiver.expression, member)) {
        fail(receiver, 'changing this symbol dictionary needs a local or an initialized field');
      }
      target = fieldTarget(receiver, member, locals);
    } else {
      return [{ kind: 'expr', value: mapChange(node, locals, op, receiver, args).ir }];
    }
    const lowered = [coerce(expression(args[0], locals), 'symbol', args[0])];
    if (!remove) lowered.push(coerce(owned(expression(node.right, locals), node.right), mapOf(type)[1], node.right));
    return [{ kind: 'expr', value: { kind: 'mutate', target, op, args: lowered } }];
  }

  // `map.set(k, v)`, `set.add(v)`, `x.delete(k)`, `x.clear()`, and chains such as
  // `map.set(a, 1).set(b, 2)`: `prefix` holds the earlier links of a chain, in order.
  function mapChange(node, locals, op = node.expression.name.text, receiver = stripParens(node.expression.expression), args = node.arguments) {
    let prefix = [];
    let local;
    let symbol;
    if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && !q(receiver.expression)
        && !q(receiver) && ['set', 'add'].includes(receiver.expression.name.text) && collectionType(receiver.expression.expression)) {
      const inner = mapChange(receiver, locals);
      prefix = [...inner.prefix, inner.ir];
      ({ local, symbol } = inner);
    } else {
      symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      local = symbol && locals.get(symbol);
      const kind = setOf(collectionType(receiver)) ? 'Set' : 'Map';
      if (!local || !keyOf(local.type)) {
        if (symbol && symbols.get(canonical(symbol))?.data) {
          fail(receiver, `a module-level ${kind} is shared module data and cannot change`);
        }
        if (local && definedOf(local.type)) {
          failShared(receiver, shareableKind(local.type), `a ${kind} read from another value is a copy here, so changing it would not change the original (JavaScript shares it)`);
        }
        failShared(receiver, shareableKind(collectionType(receiver)), `only a local ${kind} or a parameter can change; JavaScript would share this one`);
      }
      if (local.loopBorrow) {
        failShared(receiver, shareableKind(local.type), `a ${kind} read from another collection cannot change (JavaScript would share it)`);
      }
      if (local.parameter && !local.changes) fail(receiver, `a borrowed ${kind} cannot change; copy it into a local first`);
      if (iterating.has(symbol)) {
        fail(receiver, `a ${kind} cannot change while it is iterated; iterate a copy such as [...${kind === 'Map' ? 'map.keys()' : 'set'}]`);
      }
    }
    const key = keyOf(local.type);
    const value = mapOf(local.type)?.[1];
    for (const argument of args) {
      if (changesCollection(argument, symbol)) fail(argument, 'an argument cannot change the collection it is passed to');
    }
    const arity = { set: 2, add: 1, delete: 1, clear: 0 }[op];
    if (args.length !== arity || op === 'set' && !value || op === 'add' && value || args.some(ts.isSpreadElement)) {
      fail(node, `unsupported ${value ? 'Map' : 'Set'}.${op} call`);
    }
    const lowered = op === 'set'
      ? [coerce(expression(args[0], locals), key, args[0]), coerce(owned(expression(args[1], locals), args[1]), value, args[1])]
      : args.map(argument => coerce(expression(argument, locals), key, argument));
    return { prefix, ir: { kind: 'mapchange', op, name: local.name, args: lowered }, local, symbol };
  }

  // `for...of` over a Map (with `[key, value]` destructuring), its keys() or values(), or a Set.
  function mapLoop(node, locals, result) {
    let source = stripParens(node.expression);
    let part = 'entries';
    if (ts.isCallExpression(source) && ts.isPropertyAccessExpression(source.expression) && !q(source.expression)
        && !q(source) && !source.arguments.length && ['keys', 'values', 'entries'].includes(source.expression.name.text)
        && collectionType(source.expression.expression)) {
      part = source.expression.name.text;
      source = stripParens(source.expression.expression);
    }
    const type = collectionType(source);
    if (!type) return undefined;
    if (setOf(type)) {
      // `set.entries()`: `[value, value]` tuples, through an entries() iterator.
      if (part === 'entries' && source !== stripParens(node.expression)) return undefined;
      part = 'keys';
    }
    const list = node.initializer;
    if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1 || list.declarations[0].type
        || (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) {
      fail(list, 'for...of over a Map or Set requires one const binding');
    }
    const binding = list.declarations[0].name;
    const names = [];
    if (part === 'entries') {
      if (!ts.isArrayBindingPattern(binding) || binding.elements.length > 2) {
        fail(binding, 'for...of over a Map needs [key, value] destructuring');
      }
      binding.elements.forEach(element => {
        if (ts.isOmittedExpression(element)) return names.push(undefined);
        if (element.dotDotDotToken || element.initializer || element.propertyName || !ts.isIdentifier(element.name)) {
          fail(element, 'Map entry bindings must be plain names');
        }
        names.push(element.name);
      });
    } else {
      if (!ts.isIdentifier(binding)) fail(binding, 'for...of over Map keys or values, or a Set, needs one name');
      names.push(part === 'keys' ? binding : undefined, part === 'values' ? binding : undefined);
    }
    const input = expression(source, locals);
    const bodyScope = new Map(locals);
    const types = [keyOf(type), mapOf(type)?.[1]];
    const [key, value] = [0, 1].map(index => {
      if (!names[index]) return undefined;
      loopBorrowed.add(checker.getSymbolAtLocation(names[index]));
      return bindLocal(names[index], { type: types[index], mutable: false, loopBorrow: true }, bodyScope).name;
    });
    const iterated = ts.isIdentifier(source) && checker.getSymbolAtLocation(source);
    if (iterated) iterating.add(iterated);
    try {
      const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
      const body = lowerList(statements, bodyScope, result, true);
      generators.checkSuspendedLoop(node, input.ir);
      const ir = { kind: 'forofmap', input: input.ir, body };
      if (key) ir.key = key;
      if (value) ir.value = value;
      return [ir];
    } finally {
      if (iterated) iterating.delete(iterated);
    }
  }

  // `map.forEach((value, key) => ...)` and `set.forEach(value => ...)`.
  function mapForEach(call, locals) {
    const receiver = call.expression.expression;
    const type = collectionType(receiver);
    if (call.arguments.length !== 1) fail(call, 'forEach takes one callback (no thisArg)');
    const fnNode = stripParens(call.arguments[0]);
    if (setOf(type) && (isFunctionValue(fnNode)) && fnNode.parameters.length > 1) {
      fail(fnNode.parameters[1], 'Set.forEach passes each value twice; use one parameter');
    }
    const input = expression(receiver, locals);
    const iterated = ts.isIdentifier(stripParens(receiver)) && checker.getSymbolAtLocation(stripParens(receiver));
    if (iterated) iterating.add(iterated);
    try {
      const callback = lowerCallback(call.arguments[0], locals, { element: mapOf(type)?.[1] ?? keyOf(type),
        result: 'optionalnumber', void: true, index: setOf(type) ? undefined : keyOf(type),
        owner: setOf(type) ? 'Set' : 'Map' });
      return [{ kind: 'foreach', input: input.ir, callback }];
    } finally {
      if (iterated) iterating.delete(iterated);
    }
  }

  // Regular expressions: a literal, or a `const` bound to one. `fresh` means a new object (with
  // lastIndex 0) on every evaluation. Shared regexes stay stateless because `test`/`exec`
  // (the only operations that leave lastIndex non-zero) are refused on shared g/y regexes.
  const regexPrograms = [];
  const regexIds = new Map();
  const isFunctionNode = node => isFunctionValue(stripParens(node));
  const textPatterns = new Map();
  function patternOfText(text, global) {
    const key = (global ? 'g' : '') + ':' + text;
    if (!textPatterns.has(key)) {
      textPatterns.set(key, regexPrograms.length);
      regexPrograms.push(compileRegex(text.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&'), global ? 'g' : ''));
    }
    const id = textPatterns.get(key);
    return { id, program: regexPrograms[id], fresh: true };
  }

  // A replacement function named by an identifier: a module function, or a local or parameter
  // holding a function value. It becomes a closure calling it with the arguments it declares,
  // whose types `check` approves. Undefined for other identifiers.
  function namedReplacement(fnNode, locals, check, count) {
    fnNode = stripParens(fnNode);
    if (!ts.isIdentifier(fnNode)) return undefined;
    const fn = funcs.get(targetSymbol(fnNode));
    let params;
    let call;
    if (fn) {
      if (fn.generic || fn.rest || fn.result !== 'text') check(undefined);
      params = fn.params;
      if (count === undefined && readsCount(fn.declaration)) fail(fnNode, 'arguments.length needs a known capture count');
      call = args => ({ kind: 'call', name: callName(fn, count ?? args.length), args });
    } else {
      // A local closure or function parameter, passed by name (the replacement borrows it).
      const local = locals.get(checker.getSymbolAtLocation(fnNode));
      if (!local) return undefined;
      const signature = fnOf(local.type);
      if (!signature || signature.result !== 'text') check(undefined);
      signature.params.forEach((type, index) => check(type, index));
      return { kind: 'variable', name: local.name };
    }
    params.forEach((type, index) => check(type, index));
    const names = params.map((_, index) => '__tsr_replace_arg' + index);
    return { kind: 'closure', type: `fn<text${params.map(param => ';' + param).join('')}>`, params: names.map(name => ({ name })),
      body: [{ kind: 'return', value: call(names.map(name => ({ kind: 'variable', name }))) }] };
  }

  // The replacement function of `replace`: JavaScript calls it with the match, each capture
  // (`undefined` when its group did not take part), the match's offset and the whole string. It
  // declares the leading ones it uses; a capture typed `string` must always take part.
  function replacementFunction(fnNode, program, locals) {
    fnNode = stripParens(fnNode);
    const always = alwaysCaptured(program);
    const roles = ['text'];
    for (let group = 1; group <= program.groups; group++) roles.push(group);
    roles.push('f64', 'text');
    // With named groups, an object of them follows: a dictionary of strings, `undefined` for a
    // group that did not take part (typed `string` only when every named group always does).
    const groupsAlways = program.names.every(([, index]) => always.has(index));
    if (program.names.length) roles.push('groups');
    const groupsType = type => type === 'dict<optionaltext>' || type === 'dict<text>' && groupsAlways;
    if (ts.isIdentifier(fnNode)) {
      // Only declared arguments need values. The count includes all captures.
      const named = namedReplacement(fnNode, locals, (type, index) => {
        const role = roles[index];
        if (type !== undefined && index < roles.length && (type === role || role === 'groups' && groupsType(type)
            || typeof role !== 'string' && (type === 'optionaltext' || type === 'text' && always.has(role)))) return;
        fail(fnNode, 'the replacement function does not take what the match passes it (the match, captures, offset, string and named groups) or does not return a string');
      }, roles.length);
      if (!named) fail(fnNode, 'a replacement function must be a function taking the match, captures, offset and string and returning a string');
      return named;
    }
    callbackCounts.set(fnNode, roles.length);
    if (fnNode.parameters.length > roles.length) {
      fail(fnNode.parameters[roles.length], 'a replacement function receives the match, the captures, the offset, the string and the named groups');
    }
    const params = fnNode.parameters.map((param, index) => {
      if (roles[index] === 'groups') {
        const declared = valueType(checker.getTypeAtLocation(param.name));
        if (!groupsType(declared)) {
          fail(param, 'the named groups argument holds undefined for a group that did not take part: type it Record<string, string | undefined>');
        }
        return declared;
      }
      if (typeof roles[index] === 'string') return roles[index];
      const declared = valueType(checker.getTypeAtLocation(param.name));
      if (declared === 'optionaltext') return declared;
      if (declared === 'text' && always.has(roles[index])) return declared;
      fail(param, 'a capture that may not take part is undefined: type it string | undefined');
    });
    return closureExpression(fnNode, locals, `fn<text${params.map(param => ';' + param).join('')}>`).ir;
  }

  // A regular expression literal, or `new RegExp(pattern, flags?)` of string literals: the
  // same pattern and flags, a new object at each evaluation like a literal.
  function isRegexLiteral(node) {
    if (ts.isRegularExpressionLiteral(node)) return true;
    const literal = arg => ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg);
    return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'RegExp'
      && builtin(node.expression) && node.arguments?.length >= 1 && node.arguments.length <= 2 && node.arguments.every(literal)
      // An invalid pattern throws its SyntaxError when evaluated: a RegExp compiled at run time.
      && validPattern(node.arguments[0].text, node.arguments[1]?.text ?? '');
  }
  function validPattern(pattern, flags) {
    try {
      new RegExp(pattern, flags);
      return true;
    } catch {
      return false;
    }
  }

  // The pattern and flags of a literal (or `new RegExp` of string literals).
  function regexParts(literal) {
    const text = literal.text;
    const end = ts.isRegularExpressionLiteral(literal) && text.lastIndexOf('/');
    return ts.isRegularExpressionLiteral(literal) ? [text.slice(1, end), text.slice(end + 1)]
      : [literal.arguments[0].text, literal.arguments[1]?.text ?? ''];
  }
  const runtimeRegexes = new Set();

  // Whether `body` assigns the parameter `symbol` (`x = ...`, `x += ...`, `x++`).
  function parameterAssigned(body, symbol) {
    let assigned = false;
    (function scan(node) {
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && ts.isIdentifier(stripParens(node.left))
          && checker.getSymbolAtLocation(stripParens(node.left)) === symbol) assigned = true;
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) && ts.isIdentifier(stripParens(node.operand))
          && checker.getSymbolAtLocation(stripParens(node.operand)) === symbol) assigned = true;
      ts.forEachChild(node, scan);
    })(body);
    return assigned;
  }

  // `c ? /a/ : /b/` (nested): a regular expression chosen among literals (the package lowering
  // selects a fold by a keyed parameter this way).
  function isRegexChoice(node) {
    node = stripAssertions(node);
    if (!ts.isConditionalExpression(node)) return false;
    const leaf = branch => isRegexLiteral(stripAssertions(branch)) || isRegexChoice(branch);
    return leaf(node.whenTrue) && leaf(node.whenFalse);
  }

  function regexOf(node) {
    node = stripAssertions(node);
    // A choice, given directly or by a const local it initializes.
    const choiceOf = (choice, fresh) => {
      choice = stripAssertions(choice);
      const branch = part => isRegexChoice(part) ? choiceOf(part, fresh) : { ...regexOf(stripAssertions(part)), fresh };
      return { choice: { condition: choice.condition, yes: branch(choice.whenTrue), no: branch(choice.whenFalse) } };
    };
    if (isRegexChoice(node)) return choiceOf(node, true);
    if (ts.isIdentifier(node)) {
      const declaration = canonical(checker.getSymbolAtLocation(node))?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
          && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const && isRegexChoice(declaration.initializer)) {
        return choiceOf(declaration.initializer, false);
      }
    }
    let literal = node;
    let fresh = true;
    let declaration;
    // A constant named directly or as a member of an imported module namespace.
    const name = ts.isIdentifier(node) ? node
      : ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
        && checker.getSymbolAtLocation(node.expression)?.flags & ts.SymbolFlags.Alias ? node.name : undefined;
    if (name) {
      declaration = canonical(checker.getSymbolAtLocation(name))?.valueDeclaration;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
          || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
      literal = stripAssertions(declaration.initializer);
      fresh = false;
    }
    if (!isRegexLiteral(literal) || runtimeRegexes.has(literal)) return undefined;
    if (!fresh && /[gy]/u.test(regexFlags(literal)) && regexNeedsValue(declaration)) return undefined;
    if (!regexIds.has(literal)) {
      const [source, flags] = regexParts(literal);
      let program;
      try {
        program = compileRegex(source, flags);
      } catch (error) {
        // A property of strings: the literal is a RegExp compiled at run time (with the
        // Unicode data of native/src/regex_unicode.rs).
        if (error instanceof RegexError && error.runtime) {
          runtimeRegexes.add(literal);
          return undefined;
        }
        if (error instanceof RegexError) fail(literal, error.message);
        throw error;
      }
      regexIds.set(literal, regexPrograms.length);
      regexPrograms.push(program);
    }
    const id = regexIds.get(literal);
    return { id, program: regexPrograms[id], fresh };
  }

  // String and number built-ins: methods on string and number receivers, and the global
  // parsing and testing functions.
  // Array methods taking a callback: the callback is lowered inline, its parameters bound to
  // the element (and index, or accumulator), and `return` yields its value for that element.
  const CALLBACK_OPS = { map: 'map', filter: 'filter', some: 'some', every: 'every', find: 'find',
    findIndex: 'findindex', reduce: 'reduce', flatMap: 'flatmap', forEach: 'foreach' };
  let truthyReturn = false;
  // Lowering a `flatMap` callback: the array it returns is only read, at once, for its elements.
  let spreadReturn = false;
  // `items.sort(compare?)`. JavaScript sorts in place and returns the same array, so the
  // receiver must be a fresh array (a literal, spread or call result), or, as a statement,
  // an owned local array, sorted in place.
  function sortCall(node, locals, statement = false) {
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target) || q(target) || q(node) || !['sort', 'reverse'].includes(target.name.text)) return undefined;
    const reverse = target.name.text === 'reverse';
    if (reverse && node.arguments.length) fail(node, 'reverse takes no arguments');
    const receiverType = typeAt(target.expression);
    if (!checker.isArrayType(receiverType) && !checker.isTupleType(receiverType)) return undefined;
    if (node.arguments.length > 1) fail(node, 'sort takes at most a comparator');
    const receiver = stripAssertions(target.expression);
    let input;
    if (ts.isIdentifier(receiver)) {
      const symbol = checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      // As a value, the array sorted is the result itself: exact when the local is used no more
      // (the sorted array moves out of it).
      const moved = !statement && local && elementOf(local.type) && !local.parameter && !local.loopBorrow && !local.cell
        && lastUse(receiver, node);
      if (!moved && (!statement || !local || !elementOf(local.type))) {
        failShared(node, shareableKind(local?.type ?? valueType(receiverType)), `${target.name.text} changes the array in place and returns it (JavaScript would share it); use a copy such as [...items].${target.name.text}(), or change a local array as a statement`);
      }
      if (local.parameter || local.loopBorrow) failShared(receiver, shareableKind(local.type), 'only a local array the function owns can be sorted in place');
      if (iterating.has(symbol)) fail(node, 'an array cannot change while for...of iterates it');
      for (const arg of node.arguments) {
        (function scan(child) {
          if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol) {
            fail(child, 'a sort comparator cannot use the array it sorts');
          }
          ts.forEachChild(child, scan);
        })(arg);
      }
      input = { type: local.type, ir: { kind: moved ? 'move' : 'variable', name: local.name } };
    } else if (ts.isArrayLiteralExpression(receiver) || ts.isCallExpression(receiver)) {
      input = expression(receiver, locals);
      if (sharedRead(input)) failShared(node, shareableKind(input.type), 'sorting an array read from a field would change the shared array; sort a copy such as [...items].sort()');
    } else {
      failShared(node, shareableKind(valueType(receiverType)), `${target.name.text} changes the array in place and returns it (JavaScript would share it); use a copy such as [...items].${target.name.text}()`);
    }
    const element = elementOf(input.type);
    if (!element) fail(receiver, 'sort requires an array of supported values');
    const ir = { kind: 'arraysort', input: input.ir };
    if (reverse) ir.reverse = true;
    else if (node.arguments.length) {
      ir.callback = lowerCallback(node.arguments[0], locals, { element, result: 'f64', owner: 'sort' });
    } else if (!['text', 'f64', 'bool'].includes(element)) {
      fail(node, 'sort without a comparator compares strings; supported for string, number and boolean arrays');
    }
    return { type: input.type, ir };
  }

  function callbackCall(node, locals) {
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target) || q(target)
        || !Object.hasOwn(CALLBACK_OPS, target.name.text)) return undefined;
    const receiverType = typeAt(target.expression);
    const op = CALLBACK_OPS[target.name.text];
    let input;
    if (!checker.isArrayType(receiverType) && !checker.isTupleType(receiverType)) {
      // A typed array's elements as numbers, for the methods that only read them: the callback
      // reads a copy, which it cannot tell apart while nothing changes the typed array.
      const typed = ['some', 'every', 'find', 'findindex', 'foreach', 'reduce'].includes(op)
        && safeValueType(receiverType);
      if (typed !== 'bytes' && !numericTyped(typed)) return undefined;
      let root = stripParens(target.expression);
      while (ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression)) root = stripParens(root.expression.expression);
      const symbol = ts.isIdentifier(root) && checker.getSymbolAtLocation(root);
      if (!symbol) fail(target.expression, 'a typed array callback method needs the array held by a name');
      for (const arg of node.arguments) {
        (function scan(child) {
          if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol) {
            fail(child, 'a typed array callback cannot use the array it iterates');
          }
          ts.forEachChild(child, scan);
        })(arg);
      }
      input = { type: arrayOf('f64'), ir: { kind: 'typedtoarray', input: expression(target.expression, locals).ir } };
    } else input = expression(target.expression, locals);
    const element = elementOf(input.type);
    if (!element) fail(target.expression, 'array callback methods require an array of supported values');
    const reduce = op === 'reduce';
    if (node.arguments.length !== (reduce ? 2 : 1)) {
      fail(node, reduce ? 'reduce requires a callback and an initial value' : 'callback methods take one callback (no thisArg)');
    }
    // `map`, `filter` and `flatMap` make a new array (a shared handle only once stored).
    let callType = op === 'foreach' ? undefined : ['map', 'filter', 'flatmap'].includes(op)
      ? unshared(valueType(checker.getTypeAtLocation(node))) : valueType(checker.getTypeAtLocation(node));
    // Methods of a dynamic array (`any[]`): what they return of its elements is dynamic.
    let guarded;
    if (element === DYN && (op === 'filter' || op === 'find')) {
      // A type guard narrows what TypeScript says they return: the elements found are read
      // as that type afterwards.
      const dynamicResult = op === 'find' ? optionalOf(DYN) : arrayOf(DYN);
      if (callType && callType !== DYN && callType !== dynamicResult) {
        guarded = callType;
        const narrowed = op === 'find' ? definedOf(guarded) ?? guarded : elementOf(guarded);
        if (!narrowed || !dynamic.unboxable(narrowed)) {
          fail(node, `${target.name.text} with a type guard to ${typeName(checker.getTypeAtLocation(node))} over a dynamically typed array is unsupported (only primitive types are read out of dynamic values)`);
        }
      }
      callType = dynamicResult;
    }
    if (element === DYN && (op === 'map' ? !elementOf(callType) : !callType)) callType = { map: arrayOf(DYN), reduce: DYN }[op];
    if (op !== 'foreach' && !callType) fail(node, 'unsupported result type: ' + typeName(checker.getTypeAtLocation(node)));
    const result = op === 'map' ? elementOf(callType) : op === 'flatmap' ? callType : op === 'reduce' ? callType
      : op === 'foreach' ? 'optionalnumber' : 'bool';
    if (!result) fail(node, 'unsupported callback result');
    const callback = lowerCallback(node.arguments[0], locals, { element, result, reduce,
      truthy: result === 'bool' && op !== 'map' && op !== 'reduce' && op !== 'flatmap', void: op === 'foreach',
      spread: op === 'flatmap' });
    if (op === 'foreach') return { type: 'void', ir: { kind: 'foreach', input: input.ir, callback } };
    const ir = { kind: 'arraycallback', op, input: input.ir, callback };
    if (op === 'find' && nullishOf(callType) && definedOf(element)) ir.op = 'findnullable';
    if (reduce) ir.initial = coerce(owned(expression(node.arguments[1], locals), node.arguments[1]), result, node.arguments[1]);
    if (guarded && op === 'find') {
      return dynamic.unbox({ type: DYN, ir: dynamic.fromOptional(ir) }, guarded, node);
    }
    if (guarded) {
      // Each element the filter kept, read as the type its guard proved.
      const name = '__tsr_guarded' + forOfEntries++;
      const narrowed = elementOf(guarded);
      const read = dynamic.unbox({ type: DYN, ir: { kind: 'variable', name } }, narrowed, node, checker.getTypeArguments(checker.getTypeAtLocation(node))[0]);
      return { type: guarded, ir: { kind: 'arraycallback', op: 'map', input: ir,
        callback: { element: name, type: narrowed, body: [{ kind: 'return', value: read.ir }] } } };
    }
    return { type: callType, ir };
  }
  function lowerCallback(fnNode, locals, { element, result, reduce, truthy, void: isVoid, index: indexType = 'f64',
    owner = 'array', skipElement = false, spread = false }) {
    fnNode = stripParens(fnNode);
    const roles = reduce ? ['accumulator', 'element', 'index'] : owner === 'Set' ? ['element']
      : owner === 'sort' ? ['element', 'other'] : ['element', 'index'];
    const scope = new Map(locals);
    const callback = { type: result, body: [] };
    const supplied = reduce ? 4 : owner === 'sort' || owner === 'from' || skipElement ? 2 : 3;
    if (ts.isFunctionExpression(fnNode)) callbackCounts.set(fnNode, supplied);
    if (ts.isIdentifier(fnNode) && skipElement) fail(fnNode, 'Array.from({ length }) needs an arrow function callback');
    if (ts.isIdentifier(fnNode)) {
      // A named function: JavaScript passes (element, index, array); only one-parameter
      // functions (two for reduce) are safe to call with exactly the values they declare.
      const fn = funcs.get(targetSymbol(fnNode));
      const arity = reduce || owner === 'sort' ? 2 : 1;
      if (!fn || fn.params.length !== arity) {
        fail(fnNode, `a function passed as a callback must be a known function with exactly ${arity} parameter(s)`);
      }
      const names = reduce ? ['__tsr_acc', '__tsr_element'] : owner === 'sort' ? ['__tsr_element', '__tsr_other'] : ['__tsr_element'];
      const types = reduce ? [result, element] : owner === 'sort' ? [element, element] : [element];
      names.forEach((name, index) => {
        if (fn.params[index] !== types[index]) fail(fnNode, 'callback parameter type does not match the array');
        callback[roles[index]] = name;
      });
      if (!isVoid && fn.result !== result && !(truthy && fn.result === 'bool')) {
        fail(fnNode, 'callback result type does not match');
      }
      if (isVoid) fail(fnNode, 'forEach with a function reference is unsupported; use an arrow function');
      callback.body = [{ kind: 'return', value: { kind: 'call', name: callName(fn, supplied),
        args: names.map(name => ({ kind: 'variable', name })) } }];
      return callback;
    }
    if (!ts.isArrowFunction(fnNode) && !(ts.isFunctionExpression(fnNode) && !fnNode.name)) {
      fail(fnNode, 'a callback must be an arrow function, an anonymous function expression or a function name');
    }
    if (fnNode.asteriskToken || fnNode.modifiers?.some(modifier => modifier.kind !== K.AsyncKeyword) || fnNode.typeParameters) {
      fail(fnNode, 'generator and generic callbacks are unsupported');
    }
    if (fnNode.parameters.length > roles.length) {
      fail(fnNode.parameters[roles.length], `the ${owner} argument of a callback is unsupported`);
    }
    // Destructured parameters (`([key, value]) => ...`, `({ x, y }) => ...`) bind a hidden
    // parameter and unpack it at the start of the body, as a const declaration would.
    const unpacked = [];
    fnNode.parameters.forEach((param, index) => {
      const pattern = ts.isArrayBindingPattern(param.name) || ts.isObjectBindingPattern(param.name) ? param.name : undefined;
      if (!(ts.isIdentifier(param.name) || pattern) || param.initializer || param.dotDotDotToken || param.questionToken) {
        fail(param, 'callback parameters must be plain names or destructuring patterns');
      }
      const role = roles[index];
      if (pattern) {
        if (skipElement && role === 'element' || role === 'accumulator') fail(param, 'this callback parameter cannot be destructured');
        if (promises.isAsync(fnNode)) fail(param, 'destructured parameters of async callbacks are unsupported');
        const type = role === 'index' ? indexType : element;
        const name = '__tsr_param' + forOfEntries++;
        scope.set(Symbol(name), { name, type, mutable: false, parameter: true });
        const entry = { type, ir: { kind: 'variable', name } };
        if (ts.isObjectBindingPattern(pattern)) {
          if (!recordFields(type)) fail(pattern, 'object destructuring of a callback parameter requires a record element');
          unpacked.push(...objectPattern(pattern, entry, false, scope));
        } else if (tupleOf(type)) unpacked.push(...tuplePattern(pattern, entry, false, scope));
        else if (type === 'match') unpacked.push(...matchPattern(pattern, entry, scope));
        else if (elementOf(type)) unpacked.push(...arrayPattern({ name: pattern, initializer: ts.factory.createIdentifier(name) }, entry, false, scope));
        else fail(pattern, 'array destructuring of a callback parameter requires array or tuple elements');
        callback[role] = name;
        return;
      }
      if (skipElement && role === 'element') {
        // The element of `Array.from({ length })` is undefined: the parameter must go unused.
        const symbol = checker.getSymbolAtLocation(param.name);
        (function scan(node) {
          if (ts.isIdentifier(node) && node !== param.name && checker.getSymbolAtLocation(node) === symbol) {
            fail(node, 'the element of Array.from({ length }) is undefined; use only the index');
          }
          ts.forEachChild(node, scan);
        })(fnNode.body);
        return;
      }
      const type = role === 'accumulator' ? result : role === 'index' ? indexType : element;
      const paramType = checker.getTypeAtLocation(param.name);
      // The `any` element of a dynamic array (`any[]`) is a dynamic value, and one TypeScript
      // types as a record or array is a view of it (see `dynamic.view`).
      const paramStatic = valueType(paramType);
      const declared = type === DYN && (paramType.flags & ts.TypeFlags.Any || !paramStatic || dynamic.viewable(paramStatic))
        ? DYN : paramStatic;
      // A Uint8Array parameter spells a borrowed view; the element of an array of owned bytes is one.
      const borrows = declared === 'bytes' && type === 'typed<u8>' || declared === 'dataview' && type === 'typed<view>';
      if (declared !== type && !borrows) fail(param, `callback parameter has type ${declared ?? 'unsupported'}, expected ${type}`);
      const binding = bindLocal(param.name, role === 'accumulator' ? { type, mutable: true }
        : { type, mutable: false, parameter: true }, scope);
      if (owner !== 'array' && owner !== 'sort' && role !== 'accumulator') loopBorrowed.add(checker.getSymbolAtLocation(param.name));
      callback[role] = binding.name;
    });
    const savedTruthy = truthyReturn, savedSpread = spreadReturn;
    truthyReturn = truthy;
    spreadReturn = spread;
    try {
      const body = fnNode.body;
      if (promises.isAsync(fnNode)) {
        callback.body = promises.asyncCallback(fnNode, scope, locals, isVoid ? 'void' : result);
      } else if (ts.isBlock(body)) {
        callback.body = lowerList(body.statements, scope, result);
      } else if (isVoid) {
        callback.body = updateIr(body, scope);
      } else {
        callback.body = [{ kind: 'return', value: callbackReturn(body, scope, result) }];
      }
    } finally {
      truthyReturn = savedTruthy;
      spreadReturn = savedSpread;
    }
    callback.body.unshift(...unpacked);
    return callback;
  }
  function callbackReturn(node, locals, result) {
    if (truthyReturn) {
      const test = condition(node, locals);
      if (test.type !== 'bool') fail(node, 'callback result must be usable as a condition');
      return test.ir;
    }
    const value = expression(node, locals);
    return coerce(spreadReturn && sharedRead(value) ? returned(value, node) : owned(value, node), result, node);
  }

  // Function values. A function type is spelled `fn<R;P1;P2>`; its parameters are passed as a
  // function's are (borrowed composites), its result is owned. Closures capture locals by
  // reference, as Rust closures do: a closure that changes a captured local holds it
  // exclusively while it can still be called, so any other use of that local in that time,
  // and changing a local a living closure reads, fail closed instead of relying on rustc.
  const closureInfo = new Map();
  // Local closures -> the locals lent to them at each call (see liftedCaptures).
  const liftedParams = new Map();
  // Closure IR -> its function node.
  const closureNodes = new WeakMap();
  const closureStack = [];
  // Local closures still callable at a source range: [{ start, end, reads }] of the current function.
  let closureRegions = [];

  function functionType(type) {
    const [signature] = type.getCallSignatures();
    if (type.getCallSignatures().length !== 1 || signature.typeParameters?.length || signature.thisParameter) return undefined;
    const params = [];
    const slots = mutSlots.get(signature.declaration);
    for (const [index, param] of signature.parameters.entries()) {
      const declaration = param.valueDeclaration;
      if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) {
        // A rest parameter (last) takes a fresh array of the remaining arguments.
        const rest = valueType(checker.getTypeOfSymbol(param));
        if (index !== signature.parameters.length - 1 || !elementOf(rest ?? '') || tupleOf(rest) || hasFn(rest)) return undefined;
        params.push(rest);
        continue;
      }
      // An optional parameter (`value?: string`, or one with a default) takes `undefined` when
      // a call leaves it out.
      const optional = declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer);
      // A parameter borrows its value, also of a function type a value owns (a record field).
      let value = borrowedType(checker.getTypeOfSymbol(param));
      // A callback passed into a function value may escape the call. Give it
      // the same owned representation as a callback stored in a field.
      if (hasFn(value)) value = toFunc(value);
      if (optional && value && !definedOf(value) && !nullishOf(value) && value !== 'unit') value = optionalOf(value);
      if (optional && !(definedOf(value) || nullishOf(value))) return undefined;
      if (!value || value === 'void' || hasFn(value)) return undefined;
      // `name?: T`: the parameter is `T | undefined`, which a call leaving it out passes.
      if (declaration && ts.isParameter(declaration) && declaration.questionToken && !definedOf(value)) return undefined;
      params.push(slots?.has(index) && (isCollection(value) || value === 'bytes') ? `mut<${value === 'bytes' ? 'typed<u8>' : value}>` : value);
    }
    const returned = checker.getReturnTypeOfSignature(signature);
    const result = returned.flags & ts.TypeFlags.Void ? 'void' : toFunc(ownedType(returned));
    if (!result || hasFn(result) || result === 'bytes' || result === 'dataview') return undefined;
    return `fn<${[result, ...params].join(';')}>`;
  }

  // The default of a function-typed parameter: a module function, a built-in `Math` function of
  // one number (wrapped in a closure), or an arrow function that uses no locals.
  function functionDefault(node, type, locals) {
    const initializer = stripParens(node);
    if (ts.isPropertyAccessExpression(initializer) && !q(initializer) && ts.isIdentifier(initializer.expression)
        && initializer.expression.text === 'Math' && builtin(initializer.expression) && mathMethods.has(initializer.name.text)) {
      if (type !== 'fn<f64;f64>') fail(node, `Math.${initializer.name.text} does not match the parameter's function type`);
      const name = '__tsr_value';
      return { kind: 'closure', type, params: [{ name }],
        body: [{ kind: 'return', value: { kind: 'math', name: initializer.name.text, value: { kind: 'variable', name } } }] };
    }
    if (isFunctionValue(initializer)) {
      if (closureCaptures(initializer, locals).reads.size) fail(node, 'a default function value cannot use parameters or locals');
      return closureExpression(initializer, locals, type).ir;
    }
    const value = expression(node, locals);
    if (value.ir.kind !== 'fnref') fail(node, 'a function parameter defaults to a module function, a Math function or an arrow function');
    return coerce(value, type, node);
  }

  // A closure or module function stored as an owned function value (`func<...>`). A closure
  // owns copies of the locals it captures: a local it changes, or one changed after it is
  // made, must be shared instead (a cell); a borrowed parameter it captures is copied, which
  // callers make unobservable by passing fresh values.
  function ownedFunction(value, type, node) {
    if (value.ir.kind === 'fnref') return { kind: 'func', type, value: value.ir };
    if (value.ir.kind === 'conditional') {
      // `test ? f : g`: each branch made an owned function value.
      return { ...value.ir, yes: ownedFunction({ type: value.type, ir: value.ir.yes }, type, node),
        no: ownedFunction({ type: value.type, ir: value.ir.no }, type, node) };
    }
    if (value.ir.kind !== 'closure') {
      fail(node, 'only an arrow function, a function expression or a module function can be stored as a function value'
        + ' (a function-typed parameter or local closure is borrowed)');
    }
    const fnNode = closureNodes.get(value.ir);
    const captures = fnNode && closureInfo.get(fnNode);
    if (fnNode) {
      const lexicalThis = ts.isArrowFunction(fnNode) && currentThis && !ctorState;
      (function scan(child) {
        if (child.kind === K.SuperKeyword || child.kind === K.ThisKeyword && !lexicalThis) {
          fail(child, 'a stored or returned function value cannot use `this`');
        }
        if (!ts.isFunctionExpression(child) && !ts.isFunctionDeclaration(child)) ts.forEachChild(child, scan);
      })(fnNode.body);
    }
    if (captures) checkOwnedCaptures(fnNode, captures, node);
    return { kind: 'func', type, value: value.ir };
  }

  // What an owned closure captures must not change while it lives (it holds copies): a local
  // the closure changes, or one assigned or changed in place after the closure is made, must
  // be a cell. Borrowed parameters it captures are copied.
  function checkOwnedCaptures(fnNode, captures, node) {
    for (const symbol of captures.writes) {
      const local = captures.locals?.get(symbol);
      if (local && !local.cell) fail(node, `the function value changes ${local.name}, which it captures; this is unsupported`);
    }
    for (const symbol of captures.reads) {
      const local = captures.locals?.get(symbol);
      if (!local || local.cell) continue;
      if (fnOf(definedOf(local.type) ?? local.type)) {
        fail(node, `the function value captures the borrowed function value ${local.name}`);
      }
      if (changedOutside(symbol, fnNode)) {
        fail(node, `${local.name} changes after the function value that captures it is made; this is unsupported`);
      }
      const declaration = symbol.valueDeclaration;
      if (local.parameter && declaration && ts.isParameter(declaration) && declaration.parent === currentFunction
          && (isCollection(local.type) || local.type === 'bytes')) {
        const index = currentFunction.parameters.indexOf(declaration);
        if (!escaping.has(currentFunction)) escaping.set(currentFunction, new Set());
        escaping.get(currentFunction).add(index);
      }
    }
  }

  // Whether a local is assigned, updated or changed in place outside `fnNode` after it starts
  // (or anywhere in a loop that contains it).
  function changedOutside(symbol, fnNode) {
    let found = false;
    const loops = [];
    for (let parent = fnNode.parent; parent && parent !== currentFunction; parent = parent.parent) {
      if (ts.isIterationStatement(parent, false)) loops.push(parent);
    }
    (function scan(node) {
      if (found || node === fnNode) return;
      if (ts.isIdentifier(node) && referenced(node) === symbol && isChange(node)
          && (node.pos >= fnNode.end || loops.some(loop => node.pos >= loop.pos && node.end <= loop.end))) found = true;
      ts.forEachChild(node, scan);
    })(currentFunction);
    return found;
  }

  // Whether this reference assigns, updates or changes a local in place.
  function isChange(id) {
    let node = id;
    while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === node) return true;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return true;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      const grand = parent.parent;
      if (ts.isBinaryExpression(grand) && ts.isAssignmentOperator(grand.operatorToken.kind) && grand.left === parent) return true;
      if (ts.isDeleteExpression(grand)) return true;
      if (ts.isPropertyAccessExpression(parent) && ts.isCallExpression(grand) && grand.expression === parent
          && ['push', 'pop', 'shift', 'unshift', 'splice', 'set', 'add', 'delete', 'clear', 'sort', 'reverse', 'fill', 'copyWithin']
            .includes(parent.name.text)) return true;
    }
    return false;
  }

  // A class instance passed where an interface of methods is expected: a record whose function
  // values call the instance's methods (sharing the instance, as JavaScript does). Callers
  // evaluate every argument, even when an implementation ignores trailing parameters.
  function methodRecord(value, target, node) {
    if (sharedRecordOf(target)) fail(node, `expected ${target}, got ${value.type}: the interface's fields change, so a record made from the class instance would not see the changes`);
    const info = node && classAtValue(stripParens(node));
    if (!info) fail(node, `expected ${target}, got ${value.type}; pass a class instance`);
    if (value.ir?.kind === 'variable') return methodRecordOf(info, value, target, node);
    // Any other object (`new C()`, a call's result): evaluated once and passed to a helper
    // that makes the record from its parameter.
    const key = info.name + ' ' + target;
    let helper = methodRecordHelpers.get(key);
    if (!helper) {
      helper = memberFnName(`${snake(info.name)}_as_${snake(recordOf(target))}`);
      methodRecordHelpers.set(key, helper);
      const object = { type: value.type, ir: { kind: 'variable', name: '__tsr_object' } };
      emitted.push({ kind: 'function', name: helper, params: [{ name: '__tsr_object', type: value.type }], result: target,
        body: [{ kind: 'return', value: methodRecordOf(info, object, target, node) }], exported: false });
    }
    return { kind: 'call', name: helper, args: [value.ir] };
  }
  function methodRecordOf(info, value, target, node) {
    const fields = recordFields(target).map(field => {
      const owned = funcOf(field.type);
      const member = info.members.get(field.name) ?? inheritedMember(info, field.name);
      if (owned && member && !member.static) {
        if (member.kind === 'accessor' && member.get && member.getBinding.result === field.type) {
          liveProperties.add(field);
          return { kind: 'liveproperty', read: { kind: 'call', name: dispatch(member, 'get').name, args: [value.ir] } };
        }
        if (member.kind === 'field' && member.type === field.type) {
          liveProperties.add(field);
          return { kind: 'liveproperty', read: { kind: 'load', target: { kind: 'field', object: value.ir, field: member.ir } } };
        }
      }
      if (!owned || member?.kind !== 'method' || member.static) {
        fail(node, `${info.tsName} does not provide ${field.name} as a method of the expected interface`);
      }
      if (member.binding.generic) fail(node, `generic method ${field.name} of ${info.tsName} cannot implement an interface's function`);
      const fn = dispatch(member, 'method');
      if (fn.params.length > owned.params.length || fn.params.some((param, index) => param !== owned.params[index]
          && param !== fnFromFunc(owned.params[index]))
          || (owned.result !== 'void' && fn.result !== owned.result) || fn.defaults.some(Boolean) || fn.rest
          || fn.forwardCount || readsCount(fn.declaration)) {
        fail(node, `method ${field.name} of ${info.tsName} does not match the interface's function type`);
      }
      const params = owned.params.map((_, index) => ({ name: '__tsr_arg' + index }));
      const args = params.slice(0, fn.params.length).map((param, index) => coerce({ type: owned.params[index],
        ir: { kind: 'variable', name: param.name } }, fn.params[index], node));
      const call = { kind: 'call', name: fn.name, args: [value.ir, ...args] };
      const body = owned.result === 'void' ? [{ kind: 'expr', value: call }] : [{ kind: 'return', value: call }];
      return { kind: 'func', type: field.type, value: { kind: 'closure', type: fnFromFunc(field.type), params, body } };
    });
    orderFacts(recordOf(target)).unknown ??= node;
    return recordLiteral(target, fields);
  }

  // Types a shared cell can hold: read by copying, written whole.
  function cellable(type) {
    const inner = definedOf(type) ?? nullishOf(type) ?? type;
    // A record is an immutable value: reading the cell's copy is exact.
    return ['f64', 'text', 'bool', 'bigint'].includes(inner) || Boolean(classOf(inner)) || Boolean(funcOf(inner))
      || Boolean(sharedRecordOf(inner)) || Boolean(recordOf(inner));
  }

  // `x = v`, `x += v`, ... of a cell local.
  function cellAssignment(local, op, right, left, locals) {
    if (!op) fail(left, 'unsupported assignment of a local shared with a closure');
    const cell = { kind: 'variable', name: local.name };
    const expr = expression(right, locals);
    let value;
    if (op === '=') value = coerce(expr, local.type, right);
    else if (op === '+=' && local.type === 'text') {
      value = { kind: 'textconcat', left: { kind: 'cellget', cell }, right: toText(expr, right) };
    } else if (local.type === 'f64' && expr.type === 'f64' && ['+=', '-=', '*=', '/=', '%='].includes(op)) {
      value = { kind: 'binary', op: op.slice(0, -1), left: { kind: 'cellget', cell }, right: expr.ir };
    } else fail(left, 'unsupported compound assignment of a local shared with a closure');
    return [{ kind: 'expr', value: { kind: 'cellset', cell, value } }];
  }

  // How a nested function of the current function lives: `argument` (passed straight to a
  // call, borrowed for it), `local` (a `const f = ...` or nested declaration only called or
  // passed to calls, borrowed while it can be called) or `owned` (stored, returned or otherwise
  // used as a value: it owns what it captures).
  function closureKind(fnNode, enclosing = currentFunction) {
    let node = fnNode;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)) {
      // A package kept as JavaScript may keep a callback and call it later: it owns what it
      // captures, sharing the locals it changes as cells.
      return interop.isInteropCall(parent) ? 'kept' : 'argument';
    }
    const name = ts.isFunctionDeclaration(fnNode) ? fnNode.name
      : ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) ? parent.name : undefined;
    if (!name) return 'owned';
    const symbol = checker.getSymbolAtLocation(name);
    let owned = false;
    (function scan(child) {
      if (owned) return;
      if (ts.isIdentifier(child) && child !== name && referenced(child) === symbol) {
        let use = child;
        while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
        const outer = use.parent;
        if (!((ts.isCallExpression(outer) || ts.isNewExpression(outer)) && (outer.expression === use || outer.arguments?.includes(use)))) {
          owned = true;
        }
      }
      ts.forEachChild(child, scan);
    })(enclosing);
    return owned ? 'owned' : 'local';
  }

  // The source range in which a local closure can still be called: from its declaration to
  // its last reference, or the end of a loop that contains a reference but not the closure.
  function closureLifetime(fnNode) {
    let node = fnNode;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const name = ts.isFunctionDeclaration(fnNode) ? fnNode.name : node.parent.name;
    const symbol = checker.getSymbolAtLocation(name);
    let end = fnNode.end;
    (function scan(child) {
      if (ts.isIdentifier(child) && child !== name && referenced(child) === symbol) {
        end = Math.max(end, child.end);
        for (let parent = child.parent; parent && parent !== currentFunction; parent = parent.parent) {
          if (ts.isIterationStatement(parent, false) && !(fnNode.pos >= parent.pos && fnNode.end <= parent.end)) end = Math.max(end, parent.end);
        }
      }
      ts.forEachChild(child, scan);
    })(currentFunction);
    return end;
  }

  // Locals and parameters of the current function that closures share with it (cells): one a
  // closure changes while the function can still use it, or reads while the function (or the
  // closure) changes it, beyond what borrowing allows. A closure passed straight to a call
  // borrows its captures for the call (no cell); a local closure borrows them while it can be
  // called; an owned closure keeps copies, so a local it changes, or one assigned after it is
  // made, is a cell.
  const cellCache = new WeakMap();
  const reboundByClosure = new WeakSet();
  // Collection locals (arrays, typed arrays, dictionaries, Maps, Sets, or optionals of one) that
  // a local closure assigns: lent to the closure at each call instead of captured, so the
  // closure and its function change the one local in turn (`const grow = (n) => { buf = bigger(buf, n); }`).
  // The closure must only be called directly by its own function, and no other nested function
  // may use the local.
  const liftedCache = new WeakMap();
  function liftedCaptures(fnNode) {
    if (!currentFunction) return new Set();
    if (liftedCache.has(fnNode)) return liftedCache.get(fnNode);
    const lifted = new Set();
    liftedCache.set(fnNode, lifted);
    if (closureKind(fnNode) !== 'local') return lifted;
    let node = fnNode;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const name = ts.isFunctionDeclaration(fnNode) ? fnNode.name : node.parent.name;
    const symbol = checker.getSymbolAtLocation(name);
    const enclosing = child => ts.findAncestor(child.parent, ancestor => ts.isFunctionLike(ancestor));
    const inside = (outer, child) => child.pos >= outer.pos && child.end <= outer.end;
    let direct = true;
    (function scan(child) {
      if (ts.isIdentifier(child) && child !== name && referenced(child) === symbol) {
        let use = child;
        while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
        if (!(ts.isCallExpression(use.parent) && use.parent.expression === use) || enclosing(child) !== currentFunction) direct = false;
      }
      ts.forEachChild(child, scan);
    })(currentFunction);
    if (!direct) return lifted;
    (function scan(child) {
      if (ts.isIdentifier(child) && ts.isBinaryExpression(child.parent) && child.parent.operatorToken.kind === K.EqualsToken
          && stripParens(child.parent.left) === child) {
        const captured = referenced(child);
        const decl = captured?.valueDeclaration;
        if (decl && (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) && ts.isIdentifier(decl.name)
            && inside(currentFunction, decl) && !inside(fnNode, decl)) {
          const type = valueType(checker.getTypeAtLocation(decl.name));
          if (type && type !== 'bytes' && isCollection(definedOf(type) ?? type)) lifted.add(captured);
        }
      }
      ts.forEachChild(child, scan);
    })(fnNode.body);
    // No other nested function may use a lifted local.
    (function scan(child) {
      if (child === fnNode) return;
      if (ts.isIdentifier(child) && lifted.has(referenced(child)) && enclosing(child) !== currentFunction) lifted.delete(referenced(child));
      ts.forEachChild(child, scan);
    })(currentFunction);
    return lifted;
  }
  function isCell(symbol) {
    if (!symbol || !currentFunction) return false;
    if (!cellCache.has(currentFunction)) cellCache.set(currentFunction, cellsOf(currentFunction));
    return cellCache.get(currentFunction).has(symbol);
  }
  function cellsOf(fn) {
    const cells = new Set();
    const nested = [];
    (function visit(node) {
      if (node !== fn && (isFunctionValue(node) || ts.isFunctionDeclaration(node)) && node.body) {
        nested.push(node);
      }
      ts.forEachChild(node, visit);
    })(fn);
    const inside = (outer, node) => node.pos >= outer.pos && node.end <= outer.end;
    // What each nested function captures directly, and the nested function declarations it calls.
    const direct = new Map();
    const calls = new Map();
    for (const fnNode of nested) {
      const captured = new Map();
      const called = new Set();
      (function visit(node) {
        if (ts.isIdentifier(node)) {
          const symbol = referenced(node);
          const decl = symbol?.valueDeclaration;
          if (decl && (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) && inside(fn, decl) && !inside(fnNode, decl)
              && decl.getSourceFile() === fn.getSourceFile()) {
            const entry = captured.get(symbol) ?? { write: false };
            entry.write ||= isChange(node);
            if (ts.isAssignmentTarget(node)) reboundByClosure.add(symbol);
            captured.set(symbol, entry);
          }
          if (decl && ts.isFunctionDeclaration(decl) && decl !== fnNode && nested.includes(decl)) called.add(decl);
        }
        ts.forEachChild(node, visit);
      })(fnNode.body);
      direct.set(fnNode, captured);
      calls.set(fnNode, called);
    }
    // A function that calls another also uses what that one captures, and a call of it is a use
    // (or change) of those captures.
    const capturesOf = new Map();
    for (const fnNode of nested) {
      const captured = new Map();
      const seen = new Set();
      (function add(node) {
        if (seen.has(node)) return;
        seen.add(node);
        for (const [symbol, { write }] of direct.get(node)) {
          const entry = captured.get(symbol) ?? { write: false };
          entry.write ||= write;
          captured.set(symbol, entry);
        }
        calls.get(node).forEach(add);
      })(fnNode);
      capturesOf.set(fnNode, captured);
    }
    const calledCapture = (node, symbol) => {
      const decl = ts.isIdentifier(node) && referenced(node)?.valueDeclaration;
      return decl && ts.isFunctionDeclaration(decl) ? capturesOf.get(decl)?.get(symbol) : undefined;
    };
    for (const fnNode of nested) {
      // A generator's body runs later, from next(): it keeps what it captures as an owned
      // closure does.
      let kind = fnNode.asteriskToken ? 'owned' : closureKind(fnNode);
      if (kind === 'argument') {
        // A compiled callee can retain its callback too. Use the same
        // escape decision as its signature when sharing captured locals.
        let arg = fnNode;
        while (ts.isParenthesizedExpression(arg.parent)) arg = arg.parent;
        const call = arg.parent;
        const target = checker.getResolvedSignature(call)?.declaration;
        const parameter = target?.parameters?.[call.arguments.indexOf(arg)];
        if (parameter && target.body && parameterEscapes(parameter, target)) kind = 'owned';
      }
      if (kind === 'argument') continue;
      const captured = capturesOf.get(fnNode);
      const end = kind === 'local' ? closureLifetime(fnNode) : Infinity;
      const lifted = liftedCaptures(fnNode);
      for (const [symbol, { write }] of captured) {
        if (lifted.has(symbol)) continue;
        let usedOutside = false;
        let changedOutside = false;
        const loops = [];
        for (let parent = fnNode.parent; parent && parent !== fn; parent = parent.parent) {
          if (ts.isIterationStatement(parent, false)) loops.push(parent);
        }
        (function visit(node) {
          if (node === fnNode) return;
          const during = node.pos >= fnNode.end && node.pos <= end || loops.some(loop => inside(loop, node));
          if (ts.isIdentifier(node) && referenced(node) === symbol && node !== symbol.valueDeclaration.name) {
            if (during) usedOutside = true;
            if (during && isChange(node)) changedOutside = true;
          }
          const viaCall = during && !inside(node, fnNode) && calledCapture(node, symbol);
          if (viaCall && node !== referenced(node).valueDeclaration.name) {
            usedOutside = true;
            if (viaCall.write) changedOutside = true;
          }
          ts.forEachChild(node, visit);
        })(fn);
        // A callback a package may keep owns its captures where they can be cells (else it is
        // borrowed for the call).
        if (kind === 'kept' && !cellable(valueType(checker.getTypeOfSymbol(symbol)) ?? '')) continue;
        if (kind === 'owned' || kind === 'kept' ? write || changedOutside : write && usedOutside || changedOutside) cells.add(symbol);
      }
    }
    return cells;
  }

  // Whether a function type's (single) signature ends with a rest parameter.
  function restSignature(type) {
    if (!type) return false;
    type = checker.getNonNullableType(type);
    const signatures = type.getCallSignatures();
    if (signatures.length !== 1) return false;
    const last = signatures[0].parameters.at(-1)?.valueDeclaration;
    return Boolean(last && ts.isParameter(last) && last.dotDotDotToken);
  }

  // A module function used as a value.
  function functionReference(fn, node) {
    if (readsCount(fn.declaration)) fail(node, 'a function reading arguments.length requires a direct call');
    if (fn.generic) fail(node, 'a generic function cannot be used as a value; wrap the call in an arrow function');
    // Defaulted parameters take `undefined` (an Option) like optional ones.
    // A rest parameter is an array parameter of the value; the type it is used as must gather
    // its arguments the same way.
    const contextual = checker.getContextualType(node);
    if (fn.rest && contextual && !restSignature(contextual)) {
      fail(node, 'a function with a rest parameter can only be used as a value of a function type with a rest parameter');
    }
    const changes = mutatedParams.get(fn.declaration) ?? NO_CHANGES;
    const params = fn.params.map((type, index) => changes.has(index) && isCollection(type) ? `mut<${type}>` : type);
    const type = `fn<${[fn.result, ...params].join(';')}>`;
    if (fn.params.some(hasFn)) fail(node, 'a function taking function values cannot itself be used as a value');
    if (fn.defaults.some(Boolean) || fn.thisType) {
      if (fn.thisType || params.some(param => param.startsWith('mut<'))) fail(node, 'this function cannot be used as a value');
      // A function with defaulted parameters takes `undefined` for them: as a value it is a
      // closure that passes its arguments on (an omitted one is `undefined` and takes the default).
      const names = params.map((_, index) => '__tsr_arg' + index);
      const call = { kind: 'call', name: fn.name, args: names.map(name => ({ kind: 'variable', name })) };
      return { type, ir: { kind: 'closure', type, params: names.map(name => ({ name })),
        body: [fn.result === 'void' ? { kind: 'expr', value: call } : { kind: 'return', value: call }] } };
    }
    return { type, ir: { kind: 'fnref', name: fn.name } };
  }

  // The symbol an identifier refers to, as a value (shorthand properties name their value).
  function referenced(node) {
    return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
  }

  // Whether this reference to `local` changes it, or borrows it exclusively in Rust: an
  // assignment or update, a push or keyed write, passing it to a parameter the callee changes,
  // passing a function value on (`&mut f`) or calling one that needs `FnMut`.
  // `const list = m.get(k) ?? []; list.push(x); m.set(k, list);`: in JavaScript `list` is the
  // map's own array when the key is present. A copy is exact when, between the declaration and
  // a `m.set(k, list)` statement in the same block, nothing else can see the map or the key
  // change: the statements between use `list` only through its members (`list.push(...)`,
  // `list.length`, `list[i]`) and `for...of`, call nothing else, write no property, do not
  // mention the map, cannot leave early, and `list` is not used after the set.
  function writtenBack(decl, init, locals) {
    if (!currentFunction || !ts.isIdentifier(decl.name) || !ts.isBinaryExpression(init)
        || init.operatorToken.kind !== K.QuestionQuestionToken) return false;
    const fallback = stripAssertions(init.right);
    if (!(ts.isArrayLiteralExpression(fallback) && !fallback.elements.length || isCollectionConstructor(fallback)
        && !(fallback.arguments ?? []).length)) return false;
    const read = stripParens(init.left);
    if (!ts.isCallExpression(read) || q(read) || read.arguments.length !== 1 || !ts.isPropertyAccessExpression(read.expression)
        || q(read.expression) || read.expression.name.text !== 'get' || !ts.isIdentifier(read.expression.expression)) return false;
    const mapSymbol = checker.getSymbolAtLocation(read.expression.expression);
    const map = mapSymbol && locals.get(mapSymbol);
    if (!map || !keyOf(map.type) || map.parameter) return false;
    // The key: a `const` name, or a property chain on one, evaluated again by the set.
    const key = read.arguments[0];
    let root = key;
    while (ts.isPropertyAccessExpression(root) && !q(root)) root = root.expression;
    const rootDecl = ts.isIdentifier(root) && checker.getSymbolAtLocation(root)?.valueDeclaration;
    if (!rootDecl || !ts.isVariableDeclaration(rootDecl) || !(rootDecl.parent.flags & ts.NodeFlags.Const)) return false;
    const statement = decl.parent.parent;
    if (!ts.isVariableStatement(statement) || decl.parent.declarations.length !== 1 || !ts.isBlock(statement.parent)) return false;
    const block = statement.parent.statements;
    const start = block.indexOf(statement);
    const listSymbol = checker.getSymbolAtLocation(decl.name);
    const isList = node => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === listSymbol;
    const end = block.findIndex((candidate, index) => {
      if (index <= start || !ts.isExpressionStatement(candidate)) return false;
      const call = stripParens(candidate.expression);
      return ts.isCallExpression(call) && !q(call) && ts.isPropertyAccessExpression(call.expression) && !q(call.expression)
        && call.expression.name.text === 'set' && ts.isIdentifier(call.expression.expression)
        && checker.getSymbolAtLocation(call.expression.expression) === mapSymbol && call.arguments.length === 2
        && call.arguments[1] && isList(stripParens(call.arguments[1])) && call.arguments[0].getText() === key.getText();
    });
    if (end < 0) return false;
    let safe = true;
    const check = node => {
      if (!safe) return;
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === mapSymbol) safe = false;
      else if (isList(node)) {
        const parent = node.parent;
        if (!(ts.isPropertyAccessExpression(parent) && parent.expression === node
          || ts.isElementAccessExpression(parent) && parent.expression === node
          || ts.isForOfStatement(parent) && parent.expression === node)) safe = false;
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (!ts.isPropertyAccessExpression(callee) || !isList(stripParens(callee.expression))) safe = false;
      } else if (ts.isNewExpression(node) && !isCollectionConstructor(node) || ts.isFunctionLike(node) || ts.isDeleteExpression(node)
          || ts.isReturnStatement(node) || ts.isThrowStatement(node) || ts.isBreakOrContinueStatement(node)
          || ts.isYieldExpression(node) || ts.isAwaitExpression(node) || ts.isTaggedTemplateExpression(node)) safe = false;
      else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
          && !ts.isIdentifier(stripParens(node.left))) safe = false;
      ts.forEachChild(node, check);
    };
    block.slice(start + 1, end).forEach(check);
    if (!safe) return false;
    // The set's own key and `list` are the last uses of `list`.
    let later = false;
    (function scan(node) {
      if (isList(node) && node.pos >= block[end].end) later = true;
      ts.forEachChild(node, scan);
    })(currentFunction);
    return !later;
  }

  // Whether a `let` collection local is only ever given module data (`m = TABLE_A` and later
  // `m = TABLE_B`), and nothing changes it or a value it holds.
  function dataReassigned(decl) {
    const symbol = checker.getSymbolAtLocation(decl.name);
    const scope = decl.parent.parent.parent;
    let sound = true;
    (function scan(node) {
      if (!sound) return;
      if (ts.isIdentifier(node) && node !== decl.name && checker.getSymbolAtLocation(node) === symbol) {
        let site = node;
        while (ts.isParenthesizedExpression(site.parent) || ts.isNonNullExpression(site.parent)) site = site.parent;
        const parent = site.parent;
        if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) {
          if (parent.operatorToken.kind !== K.EqualsToken || !dataRoot(parent.right)
              || !ts.isExpressionStatement(parent.parent)) sound = false;
        } else if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === site
            && ts.isDeleteExpression(parent.parent)) {
          sound = false;
        } else if (isWriteSite(node, { type: 'void' })) {
          sound = false;
        }
      }
      ts.forEachChild(node, scan);
    })(scope);
    return sound;
  }

  function isWriteSite(id, local) {
    let node = id;
    while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === node) return true;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return true;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      const grand = parent.parent;
      if (ts.isBinaryExpression(grand) && ts.isAssignmentOperator(grand.operatorToken.kind) && grand.left === parent) return true;
      if (ts.isPropertyAccessExpression(parent) && ts.isCallExpression(grand) && grand.expression === parent
          && CHANGING_METHODS.has(parent.name.text)) return true;
    }
    const callable = fnOf(definedOf(local.type) ?? local.type);
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
      // A local closure that changes nothing it captures is lent shared (`&mut &f`).
      if (callable) return !(local.closure && !local.fnMut);
      if (changedArguments(parent).has(parent.arguments.indexOf(node))) return true;
    }
    if (ts.isCallExpression(parent) && parent.expression === node && callable) {
      return Boolean(local.parameter || local.fnMut);
    }
    return false;
  }

  // The outer locals a closure reads and the ones it changes (or borrows exclusively). Calling
  // another local closure also uses what that one captures.
  function closureCaptures(fnNode, locals) {
    const reads = new Set();
    const writes = new Set();
    const lifted = liftedCaptures(fnNode);
    (function scan(node) {
      if (ts.isIdentifier(node)) {
        const symbol = referenced(node);
        const local = symbol && !lifted.has(symbol) && locals.get(symbol);
        if (local) {
          reads.add(symbol);
          if (isWriteSite(node, local) && !local.cell) writes.add(symbol);
          const inner = closureInfo.get(local.closure);
          if (inner) {
            inner.reads.forEach(symbol => reads.add(symbol));
            inner.writes.forEach(symbol => writes.add(symbol));
          }
        }
      }
      ts.forEachChild(node, scan);
    })(fnNode.body);
    return { reads, writes, locals };
  }

  // An arrow function or function expression, lowered with the function type it is used as.
  function rejectThis(fnNode) {
    const thisParameter = fnNode.parameters.find(param => ts.isIdentifier(param.name) && param.name.text === 'this');
    if (thisParameter) fail(thisParameter, '`this` is unsupported');
  }

  function closureExpression(fnNode, locals, expected, allowAsync = false, { anyDynamic = false, immediateGenerator = false } = {}) {
    rejectThis(fnNode);
    let type = expected;
    if (!type) {
      const contextual = checker.getContextualType(fnNode);
      type = contextual && valueType(contextual);
      if (definedOf(type)) type = definedOf(type);
      if (!fnOf(type)) type = valueType(checker.getTypeAtLocation(fnNode));
    }
    const signature = fnOf(type);
    if (!signature) fail(fnNode, 'unsupported function type: ' + typeName(checker.getTypeAtLocation(fnNode)));
    const async = promises.isAsync(fnNode);
    if (async && !fnNode.asteriskToken && !(allowAsync && promisedOf(signature.result))) {
      fail(fnNode, 'async function values are unsupported (async arrows are supported as callbacks)');
    }
    if (fnNode.typeParameters?.length) fail(fnNode, 'generic closures are unsupported');
    if (ts.isFunctionExpression(fnNode) && fnNode.name && !immediateGenerator) fail(fnNode, 'named function expressions are unsupported');
    if (!fnNode.body) fail(fnNode, 'a function value needs a body');
    // `(a, ...rest) =>` where the function type has no rest parameter: `rest` gathers the
    // parameters from its position on (none, when the type has fewer).
    const restIndex = fnNode.parameters.findIndex(param => param.dotDotDotToken);
    const gathers = restIndex >= 0 && !restSignature(checker.getContextualType(fnNode) ?? checker.getTypeAtLocation(fnNode));
    const named = gathers ? restIndex : fnNode.parameters.length;
    if (named > signature.params.length) {
      fail(fnNode.parameters[signature.params.length], 'closure takes more parameters than its function type');
    }
    // A nested function declaration that is only called may change its collection parameters
    // in place: they are lent to it (see `mutSlots`).
    const lends = ts.isFunctionDeclaration(fnNode) && closureKind(fnNode) !== 'owned';
    if (!lends && signature.params.some(param => param.startsWith('mut<'))) {
      fail(fnNode, 'a closure for a function type whose functions change a parameter is unsupported; use a module function');
    }
    const scope = new Map(locals);
    const rebound = [];
    // Destructured and defaulted closure parameters bind a hidden parameter, unpacked (or
    // defaulted when undefined) at the start of the body.
    const unpacked = [];
    const prologueValues = [];
    const params = signature.params.map((paramType, index) => {
      if (paramType.startsWith('mut<')) {
        const param = fnNode.parameters[index];
        if (!param || !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken || param.questionToken) {
          fail(param ?? fnNode, 'a parameter a nested function changes must be a plain name');
        }
        const binding = bindLocal(param.name, { type: paramType.slice(4, -1), mutable: false, parameter: true, changes: true }, scope);
        changingParams.add(checker.getSymbolAtLocation(param.name));
        return { name: binding.name };
      }
      const param = gathers && index >= restIndex ? undefined : fnNode.parameters[index];
      if (!param) return { name: '__tsr_arg' + index };
      if (paramType === 'error') {
        return { name: bindLocal(param.name, { type: 'caught', caught: true }, scope).name };
      }
      if (param.dotDotDotToken) {
        // `(...xs: T[]) =>`: the last parameter of a function type with a rest parameter.
        if (index !== fnNode.parameters.length - 1 || index !== signature.params.length - 1
            || !restSignature(checker.getContextualType(fnNode) ?? checker.getTypeAtLocation(fnNode))) {
          fail(param, 'a closure rest parameter needs a function type whose last parameter is a rest parameter');
        }
      }
      if (!ts.isIdentifier(param.name) || param.initializer) {
        const name = '__tsr_param' + forOfEntries++;
        scope.set(Symbol(name), { name, type: paramType, mutable: false, parameter: true });
        unpacked.push({ param, entry: { type: paramType, ir: { kind: 'variable', name } } });
        return { name };
      }
      // `b?: T` is `T | undefined`, as the function type's parameter is.
      if (param.questionToken && !definedOf(paramType)) fail(param, 'an optional closure parameter needs an optional parameter type');
      const paramChecked = checker.getTypeAtLocation(param.name);
      // An `any` parameter where a dynamic value is passed is that dynamic value.
      const declared = anyDynamic && paramType === DYN && paramChecked.flags & ts.TypeFlags.Any ? DYN : valueType(paramChecked);
      if (declared !== paramType && toFunc(declared) !== paramType) fail(param, `closure parameter has type ${declared ?? 'unsupported'}, expected ${paramType}`);
      // A parameter the body assigns (`code -= 0x10000`) is a mutable local copy of the argument.
      const assigned = !isCollection(paramType) && !hasFn(paramType) && ts.isBlock(fnNode.body)
        && parameterAssigned(fnNode.body, checker.getSymbolAtLocation(param.name));
      const binding = bindLocal(param.name, { type: paramType, mutable: assigned, ...(assigned ? {} : { parameter: true }) }, scope);
      if (assigned) {
        rebound.push({ kind: 'let', name: binding.name, type: paramType, mutable: true, value: { kind: 'variable', name: `__tsr_in_${binding.name}` } });
        return { name: `__tsr_in_${binding.name}` };
      }
      return { name: binding.name };
    });
    if (gathers) {
      // A call passes every parameter of the function type, so the rest array has one element
      // per parameter from its position on. An optional parameter would leave JavaScript's
      // array shorter when a caller omits it, which the function value cannot tell.
      const param = fnNode.parameters[restIndex];
      if (restIndex !== fnNode.parameters.length - 1) fail(param, 'a rest parameter must be the last parameter');
      const gathered = signature.params.slice(restIndex);
      gathered.forEach(paramType => {
        if (definedOf(paramType) || nullishOf(paramType)) {
          fail(param, 'a closure rest parameter cannot gather an optional parameter of its function type (JavaScript gathers only the arguments a caller passes)');
        }
        // An array or object argument would be shared with the rest array in JavaScript.
        if (!['f64', 'text', 'bool', 'bigint'].includes(paramType)) {
          fail(param, 'a closure rest parameter gathering parameters of a fixed function type gathers only numbers, strings, booleans and bigints');
        }
      });
      const declared = valueType(checker.getTypeAtLocation(param.name));
      const items = gathered.map((paramType, offset) => ({ type: paramType, ir: { kind: 'variable', name: '__tsr_arg' + (restIndex + offset) } }));
      let value;
      if (tupleOf(declared) && tupleOf(declared).length === items.length) {
        value = { type: declared, ir: { kind: 'recordliteral', type: declared,
          fields: items.map((item, index) => coerce(item, tupleOf(declared)[index].type, param)) } };
      } else if (elementOf(declared)) {
        value = { type: declared, ir: { kind: 'arrayliteral', type: declared, items: items.map(item => coerce(item, elementOf(declared), param)) } };
      } else {
        fail(param, 'unsupported closure rest parameter type: ' + (declared ?? typeName(checker.getTypeAtLocation(param.name))));
      }
      if (ts.isIdentifier(param.name)) {
        const mutable = assignedIn(checker.getSymbolAtLocation(param.name), fnNode);
        const binding = bindLocal(param.name, { type: declared, mutable }, scope);
        prologueValues.push({ kind: 'let', name: binding.name, type: declared, mutable, value: value.ir });
      } else {
        const name = '__tsr_param' + forOfEntries++;
        scope.set(Symbol(name), { name, type: declared, mutable: false });
        prologueValues.push({ kind: 'let', name, type: declared, mutable: false, value: value.ir });
        unpacked.push({ param, entry: { type: declared, ir: { kind: 'variable', name } } });
      }
    }
    // Lifted locals (see liftedCaptures): leading parameters lent by each call.
    const lifted = [...liftedCaptures(fnNode)].map(symbol => {
      const outer = locals.get(symbol);
      if (!outer || !isCollection(definedOf(outer.type) ?? outer.type) || outer.cell || outer.loopBorrow) {
        fail(symbol.valueDeclaration, 'a collection a closure assigns must be a local of its function');
      }
      scope.set(symbol, { ...outer, mutable: true, reassignable: true, lent: true, parameter: false, changes: true });
      return { symbol, name: outer.name, type: outer.type };
    });
    if (lifted.length) {
      params.unshift(...lifted.map(item => ({ name: item.name })));
      type = `fn<${[signature.result, ...lifted.map(item => `mut<${item.type}>`), ...signature.params].join(';')}>`;
      liftedParams.set(fnNode, lifted);
    }
    const captures = closureCaptures(fnNode, locals);
    closureInfo.set(fnNode, captures);
    const savedTruthy = truthyReturn, savedSpread = spreadReturn;
    truthyReturn = false;
    spreadReturn = false;
    closureStack.push(fnNode);
    let body;
    try {
      const result = signature.result;
      const prologue = unpacked.flatMap(({ param, entry }) => {
        const value = elementDefault(param, entry, scope);
        return ts.isIdentifier(param.name) || value !== entry ? bindTarget(param.name, value, undefined, scope)
          : destructure(param.name, entry, undefined, scope);
      });
      if (fnNode.asteriskToken) {
        // A generator function: each call makes a generator owning copies of what it captures.
        // Its parameters are unpacked (and defaulted) by the call, before the generator exists,
        // so the generator captures the names they bind.
        generators.checkCaptures(fnNode, locals);
        body = [{ kind: 'return', value: { ...generators.body(fnNode, scope, result, rebound), owns: false } }];
      } else if (async) {
        // An async function passed to a package: its body is a detached async block (it owns
        // copies of what it captures).
        body = promises.asyncCallback(fnNode, scope, locals, result);
      } else if (ts.isBlock(fnNode.body)) {
        body = [...rebound, ...lowerList(fnNode.body.statements, scope, result)];
        dropEmptyReturn(body, result);
      } else if (result === 'void') {
        body = updateIr(fnNode.body, scope);
      } else {
        body = [{ kind: 'return', value: coerce(returned(expression(fnNode.body, scope), fnNode.body), result, fnNode.body) }];
      }
      body.unshift(...prologueValues, ...prologue);
    } finally {
      closureStack.pop();
      truthyReturn = savedTruthy;
      spreadReturn = savedSpread;
    }
    const ir = { kind: 'closure', type, params, body };
    closureNodes.set(ir, fnNode);
    return { type, ir };
  }

  // `const f = (x) => ...` or a nested `function f(x) {...}`: a local closure. It cannot call
  // itself, and while it can still be called (up to its last use, or the end of a loop that
  // calls it) the locals it changes are not used elsewhere and the locals it reads do not change.
  function localClosure(nameNode, fnNode, locals) {
    rejectThis(fnNode);
    if (closureKind(fnNode) === 'owned') {
      // Used as a value (stored, returned, copied): an owned function value.
      const declared = valueType(checker.getTypeAtLocation(nameNode));
      const type = declared && fnOf(declared) && toFunc(declared);
      if (!type) fail(nameNode, 'unsupported function type: ' + typeName(checker.getTypeAtLocation(nameNode)));
      const value = closureExpression(fnNode, locals, declared);
      const ir = ownedFunction(value, type, fnNode);
      const binding = bindLocal(nameNode, { type, mutable: false }, locals);
      return { kind: 'let', name: binding.name, type, mutable: false, value: ir };
    }
    const symbol = checker.getSymbolAtLocation(nameNode);
    const references = [];
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== nameNode && referenced(node) === symbol) references.push(node);
      ts.forEachChild(node, scan);
    })(currentFunction);
    // Declarations lowered after this one although they come first (see hoistDeclarations).
    const earlier = [...(usedEarlier.get(fnNode) ?? [])];
    const inEarlier = node => earlier.some(user => node.pos >= user.pos && node.end <= user.end);
    for (const reference of references) {
      if (reference.pos >= fnNode.pos && reference.end <= fnNode.end) fail(reference, 'a closure cannot call itself (recursion is unsupported)');
      if (reference.pos < fnNode.pos && !inEarlier(reference)) fail(reference, 'a nested function must be declared before it is used');
    }
    const type = valueType(checker.getTypeAtLocation(nameNode));
    if (!fnOf(type)) fail(nameNode, 'unsupported function type: ' + typeName(checker.getTypeAtLocation(nameNode)));
    const value = closureExpression(fnNode, locals, type);
    const captures = closureInfo.get(fnNode);
    let end = fnNode.end;
    for (const reference of references) {
      // A call's arguments are evaluated before it runs, but used by it (lent, or read while
      // the closure reads what they change): the region covers the whole call.
      let use = reference;
      while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
      end = Math.max(end, ts.isCallExpression(use.parent) && use.parent.expression === use ? use.parent.end : reference.end);
      for (let parent = reference.parent; parent && parent !== currentFunction; parent = parent.parent) {
        if (ts.isIterationStatement(parent, false) && !(fnNode.pos >= parent.pos && fnNode.end <= parent.end)) {
          end = Math.max(end, parent.end);
        }
      }
    }
    const name = nameOf(nameNode);
    const start = Math.max(fnNode.end, movedAfter.get(fnNode) ?? 0);
    (function scan(node) {
      if (node === fnNode) return;
      if (ts.isIdentifier(node) && (node.pos >= start && node.end <= end || inEarlier(node))) {
        const captured = referenced(node);
        const local = captured && locals.get(captured);
        if (local && captures.writes.has(captured)) {
          fail(node, `${local.name} is changed by closure ${name} and cannot be used while ${name} can still be called`);
        }
        if (local && !local.cell && captures.reads.has(captured) && isWriteSite(node, local)) {
          fail(node, `${local.name} is captured by closure ${name} and cannot change while ${name} can still be called`);
        }
      }
      ts.forEachChild(node, scan);
    })(currentFunction);
    closureRegions.push({ start, end, reads: captures.reads });
    for (const user of earlier) closureRegions.push({ start: user.pos, end: user.end, reads: captures.reads });
    // Lent to calls as `&mut f` when it changes what it captures, else as `&mut &f`.
    // (Its type leads with the lifted locals each call lends, see liftedCaptures.)
    const binding = bindLocal(nameNode, { type: value.type, mutable: false, closure: fnNode, fnMut: captures.writes.size > 0 }, locals);
    return { kind: 'let', name: binding.name, type: value.type, mutable: captures.writes.size > 0, value: value.ir };
  }

  // A closure passed as an argument borrows what it captures for the call: the call's other
  // arguments cannot use what it changes, nor change or move what it reads.
  function checkClosureArguments(node, args, locals) {
    (node.arguments ?? []).forEach((argument, index) => {
      // A function value passed on is borrowed exclusively for the call.
      let passed = stripParens(argument);
      while (ts.isNonNullExpression(passed) || ts.isParenthesizedExpression(passed)) passed = passed.expression;
      const symbol = ts.isIdentifier(passed) && checker.getSymbolAtLocation(passed);
      const local = symbol && locals.get(symbol);
      if (local && fnOf(definedOf(local.type) ?? local.type)) {
        (node.arguments ?? []).forEach((other, position) => {
          if (position === index) return;
          (function scan(child) {
            if (ts.isIdentifier(child) && referenced(child) === symbol) {
              fail(other, 'a function value passed as an argument cannot also be used in another argument');
            }
            ts.forEachChild(child, scan);
          })(other);
        });
      }
      const fnNode = stripParens(argument);
      const captures = closureInfo.get(fnNode);
      if (!captures) return;
      (node.arguments ?? []).forEach((other, position) => {
        if (position === index) return;
        (function scan(child) {
          if (ts.isIdentifier(child)) {
            const symbol = referenced(child);
            if (captures.writes.has(symbol)) {
              fail(other, 'a closure that changes a local cannot be passed with another argument that uses it');
            }
            if (captures.reads.has(symbol)) {
              const local = locals.get(symbol);
              if (local && !local.cell && isWriteSite(child, local)) {
                fail(other, 'a closure argument reads a local that another argument changes');
              }
            }
          }
          ts.forEachChild(child, scan);
        })(other);
        const moved = JSON.stringify(args[position]?.ir ?? null);
        for (const symbol of captures.reads) {
          const local = locals.get(symbol);
          if (local && moved.includes(`"kind":"move","name":${JSON.stringify(local.name)}`)) {
            fail(other, 'a closure argument reads a local that another argument moves');
          }
        }
      });
    });
  }

  // An undefined end (or length for substr) goes to the end. Infinity
  // clamps there without evaluating the receiver twice or treating NaN
  // as an absent argument.
  function stringRange(values) {
    for (let i = 0; i < Math.min(2, values.length); i++) {
      const value = values[i];
      const fallback = numberIr('f64', i ? 'Infinity' : '0');
      if (value.type === 'optionalnumber') {
        values[i] = { type: 'f64', ir: { kind: 'bytefallback', left: value.ir, right: fallback } };
      } else if (value.type === 'undefined' && !value.null && !value.ir) {
        values[i] = { type: 'f64', ir: fallback };
      }
    }
    return values;
  }

  function bindMathValue(value, bindings, spread = false) {
    if (!value.ir) return value;
    const name = '__tsr_math_arg' + chainCount++;
    // A spread snapshots the sequence while keeping the objects' shared handles.
    const input = spread ? { kind: 'arrayconcat', type: value.type, parts: [value.ir] } : value.ir;
    bindings.push({ kind: 'bind', name, value: input });
    return { ...value, ir: { kind: 'variable', name } };
  }

  function mathCall(name, node, values) {
    // All arguments are evaluated before ToNumber can invoke a valueOf method,
    // read a Date's timestamp or throw. Plain numeric calls need no temporaries.
    const bind = values.length > 1 && values.some(value => value.type !== 'f64');
    const bindings = [];
    const args = values.map((value, index) =>
      toNumber(bind ? bindMathValue(value, bindings) : value, node.arguments[index]).ir);
    const call = name === 'pow' ? { kind: 'pow', left: args[0], right: args[1] }
      : extrema.has(name) ? { kind: 'extremum', op: name, args } : { kind: 'mathcall', name, args };
    return { type: 'f64', ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), call) };
  }

  function mathSpread(args, locals) {
    const inputs = [];
    for (const arg of args) {
      const spread = ts.isSpreadElement(arg);
      const source = spread && stripAssertions(arg.expression);
      if (source && ts.isArrayLiteralExpression(source) && !source.elements.length) continue;
      const value = spread ? iterableArray(arg.expression, locals) : expression(arg, locals);
      const item = spread ? elementOf(value.type) : value.type;
      inputs.push({ arg, spread, value, item });
    }
    // Snapshot a spread before a later argument can mutate its source. For
    // objects, exhaust all iterators before reading timestamps or calling valueOf.
    const firstSpread = inputs.findIndex(input => input.spread);
    const bind = inputs.some(({ item, spread, arg }, index) =>
      !(unionOf(item) ?? [item]).every(t => ['f64', 'text', 'bool', 'undefined', 'unit', 'nullunit'].includes(t))
      || firstSpread >= 0 && index > firstSpread && !isPure(spread ? arg.expression : arg));
    const bindings = [];
    const type = arrayOf('f64');
    const parts = [];
    let items;
    for (const { arg, spread, value, item } of inputs) {
      const input = bind ? bindMathValue(value, bindings, spread) : value;
      if (!spread) {
        if (!items) {
          items = [];
          parts.push({ kind: 'arrayliteral', type, items });
        }
        items.push(toNumber(input, arg).ir);
        continue;
      }
      items = undefined;
      if (input.type === type) parts.push(input.ir);
      else {
        const element = '__tsr_math_item' + chainCount++;
        const converted = toNumber({ type: item, ir: { kind: 'variable', name: element } }, arg);
        parts.push({ kind: 'arraycallback', op: 'map', input: input.ir,
          callback: { type: 'f64', element, body: [{ kind: 'return', value: converted.ir }] } });
      }
    }
    const converted = parts.length === 1 ? parts[0] : { kind: 'arrayconcat', type, parts };
    return bindings.reduceRight((then, binding) => ({ ...binding, then }), converted);
  }

  function builtinCall(node, locals) {
    const target = node.expression;
    if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
        && target.expression.text === 'Math' && builtin(target.expression)
        && (extrema.has(target.name.text) || target.name.text === 'hypot')
        && node.arguments.some(ts.isSpreadElement)) {
      const name = target.name.text;
      // Expand in source order. In particular, hypot scales and compensates
      // the whole sequence, so folding the spreads separately changes rounding.
      const input = mathSpread(node.arguments, locals);
      if (name === 'hypot') return { type: 'f64', ir: { kind: 'mathcall', name: 'hypotSpread', args: [input] } };
      // `Math.min(...xs)`: a fold from the identity (`Infinity` for min) with the same pairwise
      // JavaScript min/max (NaN wins, -0 is below +0), which is associative.
      const variable = name => ({ kind: 'variable', name });
      const callback = { type: 'f64', accumulator: '__tsr_extremum', element: '__tsr_item',
        body: [{ kind: 'return', value: { kind: 'extremum', op: name, args: [variable('__tsr_extremum'), variable('__tsr_item')] } }] };
      return { type: 'f64', ir: { kind: 'arraycallback', op: 'reduce', input, callback,
        initial: numberIr('f64', name === 'min' ? 'Infinity' : '-Infinity') } };
    }
    if (ts.isPropertyAccessExpression(target) && !q(target) && ts.isIdentifier(target.expression)
        && target.expression.text === 'Array' && builtin(target.expression) && target.name.text === 'isArray') {
      // `Array.isArray(x)`: the member a union holds; otherwise decided by the type.
      if (node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0])) fail(node, 'Array.isArray takes one argument');
      return arrayTest(node.arguments[0], 'Array', locals);
    }
    const args = () => node.arguments.map(arg => expression(arg, locals));
    const expectTypes = (values, types) => {
      if (values.length > types.length) fail(node, 'too many arguments');
      values.forEach((value, index) => {
        if (value.type !== types[index]) fail(node.arguments[index], `expected ${types[index]} argument`);
      });
      return values.map(value => value.ir);
    };
    const global = ts.isIdentifier(target) && builtin(target) ? target.text
      : ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === 'Number'
        && builtin(target.expression) ? 'Number.' + target.name.text : undefined;
    if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === 'Object'
        && builtin(target.expression) && target.name.text === 'is') {
      // SameValue distinguishes the two zeros and equates NaNs. All other
      // primitive comparisons and object identity use strict equality.
      const values = args();
      if (values.length !== 2) fail(node, 'Object.is requires two values');
      const [left, right] = values;
      const primitive = value => ['f64', 'text', 'bool', 'symbol', 'bigint', 'undefined', 'unit', 'nullunit'].includes(value.type);
      const kind = value => value.type === 'undefined' ? value.null ? 'nullunit' : 'unit' : value.type;
      if (values.every(primitive) && (left.type !== right.type || ['undefined', 'unit', 'nullunit'].includes(left.type))) {
        // A statically known result still evaluates both arguments in order.
        let ir = kind(left) === kind(right) ? TRUE : FALSE;
        for (const value of [right, left]) {
          if (value.ir) ir = { kind: 'bind', name: '__tsr_same' + chainCount++, value: value.ir, then: ir };
        }
        return { type: 'bool', ir };
      }
      if (left.type !== right.type) fail(node, 'Object.is requires compatible types');
      if (left.type === 'f64') return { type: 'bool', ir: { kind: 'samevalue', left: left.ir, right: right.ir } };
      if (primitive(left) || handleOf(left.type) || sharedCollectionOf(left.type)) {
        return { type: 'bool', ir: { kind: 'binary', op: '===', left: left.ir, right: right.ir } };
      }
      failShared(node, shareableKind(left.type), 'Object.is needs primitives or objects with identity');
    }
    switch (global) {
      case 'parseInt': case 'Number.parseInt': {
        const [input, ...rest] = args();
        if (input?.type !== 'text') fail(node, 'parseInt requires a string');
        return { type: 'f64', ir: { kind: 'textop', op: 'parseint', input: input.ir, args: expectTypes(rest, ['f64']) } };
      }
      case 'parseFloat': case 'Number.parseFloat': {
        const [input, ...rest] = args();
        if (input?.type !== 'text' || rest.length) fail(node, 'parseFloat requires one string');
        return { type: 'f64', ir: { kind: 'textop', op: 'parsefloat', input: input.ir, args: [] } };
      }
      case 'isFinite': case 'isNaN': case 'Number.isFinite': case 'Number.isNaN':
      case 'Number.isInteger': case 'Number.isSafeInteger': {
        const values = args();
        if (values.length !== 1) fail(node, global + ' requires one argument');
        const [value] = values;
        const op = global.replace(/^(Number\.)?is/u, '').toLowerCase();
        const test = ir => ({ kind: 'numbertest', op, value: ir });
        if (value.type === 'f64') return { type: 'bool', ir: test(value.ir) };
        // Global isNaN and isFinite coerce their arguments. Number methods never do.
        if (!global.startsWith('Number.')) return { type: 'bool', ir: test(toNumber(value, node.arguments[0]).ir) };
        const base = nullishOf(value.type) ?? definedOf(value.type) ?? value.type;
        if (base === 'f64') return presentTest(value, value.type, test);
        if (unionOf(base)?.includes('f64')) {
          return presentTest(value, value.type, ir => ({ kind: 'binary', op: '&&',
            left: { kind: 'union', op: 'is', type: 'f64', value: ir },
            right: test({ kind: 'union', op: 'get', type: 'f64', value: ir }) }));
        }
        return presentTest(value, base, () => FALSE);
      }
      default:
    }
    if (!ts.isPropertyAccessExpression(target) || q(target)) return undefined;
    const name = target.name.text;
    const receiverType = valueType(typeAt(target.expression));
    if (receiverType === 'bigint' && (name === 'toString' || name === 'toLocaleString' && !node.arguments.length)) {
      if (node.arguments.length > 1 || name === 'toLocaleString') fail(node, 'bigint toString takes one radix');
      const radix = node.arguments[0] && !isUndefined(node.arguments[0]) ? expression(node.arguments[0], locals)
        : { type: 'f64', ir: numberIr('f64', '10') };
      if (radix.type !== 'f64') fail(node, 'toString radix must be a number');
      return { type: 'text', ir: { kind: 'bigintcall', op: 'text', args: [expression(target.expression, locals).ir, radix.ir] } };
    }
    if (ts.isIdentifier(target.expression) && target.expression.text === 'BigInt' && builtin(target.expression)
        && (name === 'asUintN' || name === 'asIntN')) {
      // `BigInt.asUintN(bits, value)`: a bit count beyond 2^53 - 1 is a RangeError (a panic).
      if (node.arguments.length !== 2) fail(node, `BigInt.${name} takes a bit count and a bigint`);
      const bits = expression(node.arguments[0], locals);
      const value = expression(node.arguments[1], locals);
      if (bits.type !== 'f64' || value.type !== 'bigint') fail(node, `BigInt.${name} takes a bit count and a bigint`);
      return { type: 'bigint', ir: { kind: 'bigintcall', op: name.toLowerCase(), args: [bits.ir, value.ir] } };
    }
    if (receiverType === 'f64' && name === 'valueOf' && !node.arguments.length) return expression(target.expression, locals);
    if (receiverType === 'f64' && name === 'toString') {
      const value = expression(target.expression, locals);
      const radix = node.arguments[0];
      if (!radix || (isUndefined(radix) && stripParens(radix).kind !== K.NullKeyword) || (ts.isNumericLiteral(radix) && radix.text === '10')) {
        if (node.arguments.length > 1) fail(node, 'too many arguments');
        return { type: 'text', ir: { kind: 'numbertext', value: value.ir } };
      }
      if (node.arguments.length > 1) fail(node, 'too many arguments');
      if (ts.isNumericLiteral(radix) && Number.isInteger(Number(radix.text)) && Number(radix.text) >= 2 && Number(radix.text) <= 36) {
        return { type: 'text', ir: { kind: 'numberradix', value: value.ir, radix: Number(radix.text) } };
      }
      // A radix outside 2..36 is a RangeError, which panics (as other built-in RangeErrors).
      const base = expression(radix, locals);
      if (base.type !== 'f64') fail(radix, 'toString radix must be a number');
      return { type: 'text', ir: { kind: 'numberradixvalue', value: value.ir, radix: base.ir } };
    }
    if (receiverType === 'f64' && ['toFixed', 'toExponential', 'toPrecision'].includes(name)) {
      const value = expression(target.expression, locals);
      if (node.arguments.length > 1) fail(node, 'too many arguments');
      const argument = node.arguments[0];
      const digits = argument && !isUndefined(argument) ? expression(argument, locals) : undefined;
      if (digits && digits.type !== 'f64') fail(argument, name + ' requires a numeric argument');
      const ir = { kind: 'numberformat', op: name.slice(2).toLowerCase(), value: value.ir };
      if (digits) ir.digits = digits.ir;
      return { type: 'text', ir };
    }
    if (elementOf(receiverType) && (name === 'shift' || name === 'pop') && !node.arguments.length) {
      const receiver = stripParens(target.expression);
      const member = namedAccess(receiver) && memberAt(receiver, true);
      if (member && ['field', 'static'].includes(member.kind) && elementOf(member.type)
          && !ctorFieldLocal(receiver.expression, member) && !checker.isTupleType(typeAt(receiver))) {
        return { type: elementRead(member.type), ir: { kind: 'mutate',
          target: fieldTarget(receiver, member, locals), op: name, args: [] } };
      }
    }
    if (elementOf(receiverType) && name === 'pop' && !node.arguments.length) {
      if (checker.isTupleType(checker.getNonNullableType(typeAt(target.expression)))) fail(node, 'pop of a tuple is unsupported');
      const receiver = stripParens(target.expression);
      const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      if (!local || !elementOf(local.type) || local.loopBorrow || (local.parameter && !local.changes)) {
        fail(node, 'pop requires a local array or an array parameter the function changes');
      }
      if (iterating.has(symbol)) fail(node, 'an array cannot change while for...of iterates it');
      return { type: elementRead(local.type), ir: { kind: 'arraypop', name: local.name } };
    }
    if (elementOf(receiverType) && name === 'splice') {
      // `items.splice(start?, deleteCount?, ...items)`: changes the array in place and returns
      // the removed elements.
      if (checker.isTupleType(checker.getNonNullableType(typeAt(target.expression)))) fail(node, 'splice of a tuple is unsupported');
      const receiver = stripParens(target.expression);
      const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      if (!local || !elementOf(local.type) || local.loopBorrow || (local.parameter && !local.changes)) {
        fail(node, 'splice requires a local array or an array parameter the function changes');
      }
      if (iterating.has(symbol)) fail(node, 'an array cannot change while for...of iterates it');
      if (node.arguments.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments of splice are unsupported');
      const position = (arg, what) => {
        const value = expression(arg, locals);
        if (value.type === 'undefined') return { kind: 'nonfinite', value: 'nan' };
        if (value.type !== 'f64') fail(arg, `the ${what} of splice must be a number`);
        return value.ir;
      };
      const [start, count, ...inserted] = node.arguments;
      const ir = { kind: 'arraysplice', name: local.name,
        items: inserted.map(item => coerce(owned(expression(item, locals), item), elementOf(local.type), item)) };
      if (start) ir.start = position(start, 'start');
      if (count) ir.count = position(count, 'delete count');
      return { type: local.type, ir };
    }
    if (name === 'slice' && ts.isPropertyAccessExpression(stripParens(target.expression)) && !q(stripParens(target.expression))
        && stripParens(target.expression).name.text === 'buffer' && ts.isIdentifier(stripParens(target.expression).expression)
        && node.arguments.length === 2) {
      // `x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)`: a copy of the bytes `x` views.
      const bytes = stripParens(target.expression).expression;
      const symbol = checker.getSymbolAtLocation(bytes);
      const property = (arg, name) => ts.isPropertyAccessExpression(arg) && !q(arg) && arg.name.text === name
        && ts.isIdentifier(arg.expression) && checker.getSymbolAtLocation(arg.expression) === symbol;
      const [start, end] = node.arguments.map(stripParens);
      if (symbol && property(start, 'byteOffset') && ts.isBinaryExpression(end) && end.operatorToken.kind === K.PlusToken
          && property(stripParens(end.left), 'byteOffset') && property(stripParens(end.right), 'byteLength')) {
        const input = expression(bytes, locals);
        if (input.type === 'bytes') return { type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>', source: input.ir } };
        if (input.type === 'typed<u8>') return { type: 'typed<u8>', ir: { kind: 'arrayslice', input: input.ir, start: { kind: 'literal', type: 'f64', value: '0' } } };
      }
    }
    // The receiver is read (a shared handle's collection under its lock, or a copy).
    const readType = unshared(receiverType);
    if (name === 'slice' && node.arguments.length <= 2 && (readType === 'bytes' || numericTyped(readType))) {
      // A copy: a borrowed Uint8Array's window copied out, or an owned typed array's slice.
      const input = expression(target.expression, locals);
      const bounds = expectTypes(args(), ['f64', 'f64']);
      if (input.type === 'bytes') {
        return { type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>', source: { kind: 'bytesubarray', input: input.ir, args: bounds } } };
      }
      if (numericTyped(input.type)) {
        const ir = { kind: 'arrayslice', input: input.ir, start: bounds[0] ?? { kind: 'literal', type: 'f64', value: '0' } };
        if (bounds[1]) ir.end = bounds[1];
        return { type: input.type, ir };
      }
    }
    const searchArray = ['includes', 'indexOf', 'lastIndexOf'].includes(name) && [1, 2].includes(node.arguments.length);
    const searchStart = () => {
      const arg = node.arguments[1];
      if (!arg) return undefined;
      // lastIndexOf with an explicit undefined starts at 0, unlike an omitted index.
      if (isUndefined(arg) && isPure(arg)) return numberIr('f64', '0');
      const start = expression(arg, locals);
      if (start.type === 'optionalnumber') return { kind: 'bytefallback', left: start.ir, right: numberIr('f64', '0') };
      return coerce(start, 'f64', arg);
    };
    if ((readType === 'bytes' || numericTyped(readType)) && (searchArray || name === 'join' && node.arguments.length <= 1)) {
      // Read-only methods of a typed array: its elements as numbers, searched or joined as a
      // number array is (integer elements: no NaN, and -0 is stored as 0).
      const input = expression(target.expression, locals);
      const numbers = { kind: 'typedtoarray', input: input.ir };
      const argument = node.arguments[0] && expression(node.arguments[0], locals);
      if (name === 'join') {
        if (argument && argument.type !== 'text') fail(node.arguments[0], 'join needs a string separator');
        return { type: 'text', ir: { kind: 'arrayjoin', input: numbers,
          separator: argument?.ir ?? { kind: 'textliteral', units: [44] } } };
      }
      if (argument.type !== 'f64') fail(node.arguments[0], `${name} needs a number argument`);
      return { type: name === 'includes' ? 'bool' : 'f64',
        ir: { kind: 'arraysearch', op: name.toLowerCase(), start: searchStart(), input: numbers, needle: argument.ir } };
    }
    if (elementOf(readType) && searchArray) {
      // `includes` compares with SameValueZero (NaN is found), `indexOf` and `lastIndexOf` with
      // `===`. The array is read after the argument is evaluated, as in JavaScript.
      const input = expression(target.expression, locals);
      const element = elementOf(input.type);
      if (!collectionKeys.has(element)) fail(node, name + ' searches arrays of numbers, strings, booleans or symbols');
      const needle = expression(node.arguments[0], locals);
      if (needle.type !== element) fail(node.arguments[0], `${name} needs a ${element} argument`);
      return { type: name === 'includes' ? 'bool' : 'f64',
        ir: { kind: 'arraysearch', op: name.toLowerCase(), start: searchStart(), input: input.ir, needle: needle.ir } };
    }
    if (elementOf(readType) && name === 'at' && node.arguments.length === 1) {
      // `items.at(i)`: an element counted from the end when `i` is negative, else `undefined`.
      const input = expression(target.expression, locals);
      const [index] = expectTypes(args(), ['f64']);
      return { type: elementRead(input.type), ir: { kind: 'arrayat', input: input.ir, index, relative: true } };
    }
    if (elementOf(readType) && name === 'slice' && node.arguments.length <= 2) {
      const input = expression(target.expression, locals);
      const [start, end] = expectTypes(args(), ['f64', 'f64']);
      const ir = { kind: 'arrayslice', input: input.ir, start: start ?? { kind: 'literal', type: 'f64', value: '0' } };
      if (end) ir.end = end;
      return { type: input.type, ir };
    }
    if (receiverType !== 'text') return undefined;
    if (name === 'toLocaleLowerCase' || name === 'toLocaleUpperCase') {
      // Locales map case alike except Turkish, Azerbaijani and Lithuanian. A literal locale of
      // another language is the plain mapping; without one, the host's default locale decides,
      // so text with a character those locales map differently panics (see `locale_case`).
      const upper = name === 'toLocaleUpperCase';
      const input = expression(target.expression, locals);
      if (node.arguments.length > 1) fail(node, name + ' takes at most a locale');
      const locale = node.arguments[0] && stripParens(node.arguments[0]);
      if (locale) {
        // Literal locales, checked with Node to map case as the plain methods do.
        caseLocale(node, upper);
        return { type: 'text', ir: { kind: 'textop', op: upper ? 'upper' : 'lower', input: input.ir, args: [] } };
      }
      if (insideCaughtBlock(node)) fail(node, name + ' without a locale (which panics on locale-dependent text) inside a try block with a catch clause is unsupported');
      return { type: 'text', ir: { kind: 'textop', op: upper ? 'localeupper' : 'localelower', input: input.ir, args: [] } };
    }
    const search = { includes: 'includes', startsWith: 'startswith', endsWith: 'endswith', indexOf: 'indexof' };
    const ops = { trim: ['trim', []], trimStart: ['trimstart', []], trimEnd: ['trimend', []],
      toUpperCase: ['upper', []], toLowerCase: ['lower', []], substring: ['substring', ['f64', 'f64']],
      substr: ['substr', ['f64', 'f64']], padStart: ['padstart', ['f64', 'text']], padEnd: ['padend', ['f64', 'text']], repeat: ['repeat', ['f64']],
      lastIndexOf: ['lastindexof', ['text', 'f64']], split: ['split', ['text', 'f64']],
      localeCompare: ['localecompare', ['text']], at: ['at', ['f64']] };
    if (search[name]) {
      const input = expression(target.expression, locals);
      const [needle, position] = expectTypes(args(), ['text', 'f64']);
      if (!needle) fail(node, name + ' requires a search string');
      const ir = { kind: 'textsearch', op: search[name], input: input.ir, needle };
      if (position) ir.position = position;
      return { type: name === 'indexOf' ? 'f64' : 'bool', ir };
    }
    if (name === 'normalize' && node.arguments.length <= 1) {
      // The form must be a literal (an invalid one is a RangeError in JavaScript).
      const arg = node.arguments[0] && stripParens(node.arguments[0]);
      const form = !arg || arg.kind === K.UndefinedKeyword || ts.isIdentifier(arg) && arg.text === 'undefined' ? 'NFC'
        : ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg) ? arg.text : undefined;
      if (!['NFC', 'NFD', 'NFKC', 'NFKD'].includes(form)) {
        fail(arg, form === undefined ? 'normalize needs a literal form' : 'normalize of an invalid form throws a RangeError; unsupported');
      }
      const input = expression(target.expression, locals);
      return { type: 'text', ir: { kind: 'textop', op: form.toLowerCase(), input: input.ir, args: [] } };
    }
    if (ops[name]) {
      if (name === 'split' && (!node.arguments.length || regexOf(node.arguments[0]))) return undefined;
      if (name === 'localeCompare' && node.arguments.length > 1) {
        fail(node, 'localeCompare with locales or options needs Intl, which is unsupported; without them, '
          + 'ASCII strings compare by ICU root collation');
      }
      const [op, types] = ops[name];
      const input = expression(target.expression, locals);
      const values = expectTypes(name === 'substring' || name === 'substr' ? stringRange(args()) : args(), types);
      if ((name === 'lastIndexOf' || name === 'repeat') && !values.length) fail(node, name + ' requires an argument');
      const type = name === 'lastIndexOf' || name === 'localeCompare' ? 'f64' : name === 'split' ? arrayOf('text')
        : name === 'at' ? 'optionaltext' : 'text';
      return { type, ir: { kind: 'textop', op, input: input.ir, args: values } };
    }
    return undefined;
  }

  // `toLocaleLowerCase(locales)` / `toLocaleUpperCase(locales)` with literal locales whose case
  // mapping is the default one (Node's, checked on every code point): language-sensitive
  // mappings (Turkish, Azerbaijani, Lithuanian, Greek uppercase) fail.
  const localeCases = new Map();
  let caseSample;
  function caseLocale(node, upper) {
    const name = upper ? 'toLocaleUpperCase' : 'toLocaleLowerCase';
    const plain = upper ? 'toUpperCase' : 'toLowerCase';
    const arg = node.arguments[0] && stripParens(node.arguments[0]);
    const literal = item => item && (ts.isStringLiteral(item) || ts.isNoSubstitutionTemplateLiteral(item));
    let requested;
    if (literal(arg)) requested = [arg.text];
    else if (arg && ts.isArrayLiteralExpression(arg) && arg.elements.every(literal)) requested = arg.elements.map(item => item.text);
    else if (arg) fail(arg, `${name} needs a string literal locale (or an array of them)`);
    let locales;
    try {
      locales = Intl.getCanonicalLocales(requested);
    } catch {
      fail(arg, `${name} of an invalid locale throws a RangeError; unsupported`);
    }
    if (!locales.length) fail(node, `${name} of an empty locale list uses the host's default locale; use ${plain}`);
    const key = (upper ? 'U:' : 'L:') + locales[0];
    if (!localeCases.has(key)) {
      if (!caseSample) {
        const parts = [];
        for (let point = 0; point < 0x110000; point++) if (point < 0xD800 || point > 0xDFFF) parts.push(String.fromCodePoint(point));
        caseSample = parts.join(' ') + ' I\u0307 i\u0307 J\u0301 j\u0307\u0301 \u012e\u0301 I\u0300 \u03ac\u0301 \u03a3 a\u03a3 a\u03a3b';
      }
      localeCases.set(key, upper ? caseSample.toLocaleUpperCase(locales[0]) === caseSample.toUpperCase()
        : caseSample.toLocaleLowerCase(locales[0]) === caseSample.toLowerCase());
    }
    if (!localeCases.get(key)) fail(node, `${name} with the ${JSON.stringify(locales[0])} locale is unsupported: its case mapping is language-sensitive`);
  }

  // `WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` (native/src/weak.rs): objects
  // with identity, whose keys and targets are objects with identity or unregistered symbols.
  // Whether a collection type cannot be changed through it, nor through any collection in it:
  // `readonly T[]`, readonly tuples, `ReadonlyMap`, `ReadonlySet`, nested only in such (records
  // never change in place, and class instances keep their identity when copied).
  function deeplyReadonly(type) {
    const defined = checker.getNonNullableType(type);
    if (defined.isUnion()) return defined.types.every(deeplyReadonly);
    const name = defined.symbol?.name;
    const library = defined.symbol?.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()));
    if (checker.isTupleType(defined)) {
      return Boolean(defined.target?.readonly) && checker.getTypeArguments(defined).every(deeplyReadonly);
    }
    if (checker.isArrayType(defined)) {
      return name === 'ReadonlyArray' && checker.getTypeArguments(defined).every(deeplyReadonly);
    }
    if (library && ['ReadonlyMap', 'ReadonlySet'].includes(name)) return checker.getTypeArguments(defined).every(deeplyReadonly);
    if (library && ['Map', 'Set', 'Array', 'Uint8Array', 'Uint32Array', 'Int32Array', 'DataView'].includes(name)) return false;
    const owned = ownedType(defined);
    return !owned || !isCollection(definedOf(owned) ?? owned) || recordOf(owned) !== undefined;
  }
  function weakProblem(node, type) {
    const name = type.symbol?.name ?? type.aliasSymbol?.name;
    const [first, second] = checker.getTypeArguments(type);
    if (name === 'WeakRef' && first && first.flags & ts.TypeFlags.NonPrimitive) {
      fail(node, 'a WeakRef target must be a class instance or an object type, not object (deref() would have no type)');
    }
    if (name !== 'FinalizationRegistry' && !(first && first.flags & ts.TypeFlags.NonPrimitive)) {
      const key = first && safeValueType(first);
      if (key !== 'symbol' && !classOf(key) && !recordOf(key)) {
        fail(node, `${name} keys and targets must be symbols, class instances, object types (objects with identity) or object, not ${typeName(first)}`);
      }
      if (recordOf(key) && !sharedRecords.has(recordOf(key))) {
        fail(node, `${name} keys must be objects with identity; ${typeName(first)} is a tuple or a union of object types`);
      }
    }
    const value = name === 'WeakMap' ? second : name === 'FinalizationRegistry' ? first : undefined;
    if (value && name === 'WeakMap') {
      fail(node, 'WeakMap values that are arrays, Maps, Sets, dictionaries or typed arrays must be readonly all the way down '
        + `(readonly T[], ReadonlyMap, ReadonlySet; JavaScript would share them): ${typeName(value)}`);
    }
    if (value) {
      fail(node, `FinalizationRegistry held values cannot be arrays, Maps, Sets, dictionaries or typed arrays `
        + `(JavaScript would share them): ${typeName(value)}`);
    }
    fail(node, `unsupported ${name} type: ${typeName(type)}`);
  }
  const WEAK_METHODS = {
    weakmap: { get: ['get', 1], has: ['has', 1], set: ['set', 2], delete: ['delete', 1] },
    weakset: { has: ['has', 1], add: ['add', 1], delete: ['delete', 1] },
    weakref: { deref: ['deref', 0] },
    finreg: { register: ['register', 2, 3], unregister: ['unregister', 1] },
  };
  function weakExpression(node, locals) {
    const weakType = target => {
      const type = typeAt(target);
      const lowered = safeValueType(type);
      if (weakOf(lowered)) return lowered;
      if (WEAK_TYPES.has(type.symbol?.name) && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
        weakProblem(target, type);
      }
      return undefined;
    };
    let registrySymbol = false;
    const object = (arg, expected) => {
      if (ts.isSpreadElement(arg)) fail(arg, 'spread arguments are unsupported');
      const value = expression(arg, locals);
      if ((definedOf(value.type) ?? value.type) === DYN) {
        fail(arg, 'a dynamic value (from unknown, object or JSON.parse) as a weak key or target is unsupported; pass a class instance or an object type with identity');
      }
      if (expected && expected !== 'object') return coerce(value, expected, arg);
      if (!expected && value.type === 'symbol') {
        registrySymbol = true;
        return value.ir;
      }
      if (!objectOf(value.type) && !sharedRecordOf(value.type) || definedOf(value.type)) {
        fail(arg, 'a registered target or unregister token must be a symbol, a class instance or an object type with identity');
      }
      return value.ir;
    };
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && WEAK_TYPES.has(node.expression.text)
        && builtin(node.expression)) {
      const name = node.expression.text;
      const contextual = checker.getContextualType(node);
      let type = contextual && safeValueType(contextual);
      if (definedOf(type)) type = definedOf(type);
      if (weakOf(type)?.[0] !== WEAK_TYPES.get(name)) type = weakType(node);
      if (weakOf(type)?.[0] !== WEAK_TYPES.get(name)) weakProblem(node, checker.getTypeAtLocation(node));
      const [kind, inner] = weakOf(type);
      const args = node.arguments ?? [];
      if (kind === 'weakmap' || kind === 'weakset') {
        if (args.length > 1 || args.length && ts.isSpreadElement(args[0])) fail(node, `new ${name} takes one array of entries`);
        // `new WeakMap([[key, value], ..])`, `new WeakSet([key, ..])`: an array literal, whose
        // entries are evaluated before any is added (as the iteration of the array does).
        const entries = args.length ? stripAssertions(args[0]) : undefined;
        if (entries && !(ts.isArrayLiteralExpression(entries) && !entries.elements.some(ts.isSpreadElement))) {
          fail(args[0], `new ${name}(entries) needs an array literal of ${kind === 'weakmap' ? '[key, value] pairs' : 'objects'}`);
        }
        const [key, value] = kind === 'weakmap' ? split(inner) : [inner];
        const lowered = (entries?.elements ?? []).flatMap(element => {
          if (kind === 'weakset') return [object(element, key)];
          const pair = stripAssertions(element);
          if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2 || pair.elements.some(ts.isSpreadElement)) {
            fail(element, 'a WeakMap entry must be a [key, value] array literal');
          }
          return [object(pair.elements[0], key), coerce(owned(expression(pair.elements[1], locals), pair.elements[1]), value, pair.elements[1])];
        });
        return { type, ir: { kind: 'weakcall', op: 'new', type, args: lowered,
          symbolcheck: key === 'symbol' && lowered.length > 0 } };
      }
      if (kind === 'weakref') {
        if (args.length !== 1) fail(node, 'new WeakRef takes one target');
        return { type, ir: { kind: 'weakcall', op: 'newref', type, args: [object(args[0], inner)], symbolcheck: inner === 'symbol' } };
      }
      if (args.length !== 1) fail(node, 'new FinalizationRegistry takes one cleanup callback');
      const callback = coerce(expression(args[0], locals), `func<void;${inner}>`, args[0]);
      return { type, ir: { kind: 'weakcall', op: 'newregistry', type, args: [callback] } };
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || q(node.expression) || q(node)) {
      return undefined;
    }
    const type = weakType(node.expression.expression);
    if (!type) return undefined;
    const [kind, inner] = weakOf(type);
    const name = node.expression.name.text;
    const method = WEAK_METHODS[kind][name];
    if (!method) fail(node, `unsupported ${{ weakmap: 'WeakMap', weakset: 'WeakSet', weakref: 'WeakRef', finreg: 'FinalizationRegistry' }[kind]} method: ${name}`);
    const [op, arity, most = arity] = method;
    const args = node.arguments;
    if (args.length < arity || args.length > most) fail(node, `${name} takes ${arity === most ? arity : arity + ' or ' + most} arguments`);
    const receiver = expression(node.expression.expression, locals).ir;
    const [key, value] = kind === 'weakmap' ? split(inner) : [inner];
    // `set`, `add` and `register` return the collection (or undefined): only as statements.
    if (['set', 'add', 'register'].includes(op) && !ts.isExpressionStatement(node.parent)) {
      fail(node, `use ${name} as a statement`);
    }
    let lowered;
    if (kind === 'finreg') {
      lowered = op === 'register'
        ? [object(args[0]), coerce(owned(expression(args[1], locals), args[1]), inner, args[1]), ...args.slice(2).map(arg => object(arg))]
        : [object(args[0])];
    } else {
      lowered = args.map((arg, index) => index === 0 ? object(arg, key)
        : coerce(owned(expression(arg, locals), arg), value, arg));
    }
    const result = { get: definedOf(value) ? value : optionalOf(value ?? 'f64'), has: 'bool', delete: 'bool', unregister: 'bool',
      deref: optionalOf(inner), set: 'void', add: 'void', register: 'void' }[op];
    const symbolcheck = registrySymbol || key === 'symbol' && (op === 'set' || op === 'add');
    return { type: result, ir: { kind: 'weakcall', op, args: [receiver, ...lowered], symbolcheck } };
  }
  function wellKnownSymbol(node) {
    return ts.isPropertyAccessExpression(node) && !q(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'Symbol' && builtin(node.expression) && typeof Symbol[node.name.text] === 'symbol';
  }

  // `symbol.description`, `symbol.toString()`, `Symbol.for(key)`, `Symbol.keyFor(symbol)`.
  function symbolExpression(node, locals) {
    const isSymbolGlobal = target => ts.isIdentifier(target) && target.text === 'Symbol' && builtin(target);
    const call = (op, args) => ({ kind: 'symbolcall', op, args });
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && isSymbolGlobal(node.expression.expression)) {
      const name = node.expression.name.text;
      const [arg] = node.arguments;
      if (node.arguments.length !== 1 || ts.isSpreadElement(arg)) fail(node, `Symbol.${name} takes one argument`);
      if (name === 'for') return { type: 'symbol', ir: call('for', [toText(expression(arg, locals), arg)]) };
      if (name === 'keyFor') {
        const value = expression(arg, locals);
        if (value.type !== 'symbol') fail(arg, 'Symbol.keyFor needs a symbol');
        return { type: optionalOf('text'), ir: call('keyfor', [value.ir]) };
      }
      fail(node, 'unsupported Symbol function: Symbol.' + name);
    }
    if (ts.isPropertyAccessExpression(node) && !q(node) && isSymbolGlobal(node.expression)) {
      if (!wellKnownSymbol(node)) fail(node, 'unsupported Symbol member: ' + node.name.text);
      const units = Array.from(Symbol[node.name.text].description, char => char.charCodeAt(0));
      return { type: 'symbol', ir: call('wellknown', [{ kind: 'textliteral', units }]) };
    }
    const receiver = ts.isPropertyAccessExpression(node) ? node
      : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
    if (!receiver || q(receiver) || valueType(typeAt(receiver.expression)) !== 'symbol') return undefined;
    const name = receiver.name.text;
    const value = () => expression(receiver.expression, locals).ir;
    if (receiver === node && name === 'description') return { type: optionalOf('text'), ir: call('description', [value()]) };
    if (receiver !== node && (name === 'toString') && !node.arguments.length) return { type: 'text', ir: call('text', [value()]) };
    if (receiver !== node && name === 'valueOf' && !node.arguments.length) return { type: 'symbol', ir: value() };
    fail(node, 'unsupported symbol member: ' + name);
  }

  // The key and value types of `weakmap<K;V>`.
  function split(inner) {
    let depth = 0;
    for (let index = 0; index < inner.length; index++) {
      if (inner[index] === '<') depth++;
      else if (inner[index] === '>') depth--;
      else if (inner[index] === ';' && depth === 0) return [inner.slice(0, index), inner.slice(index + 1)];
    }
    return [inner];
  }

  // `Date` objects. The local-time operations read the host time zone when they run
  // (native/src/host/localtime.rs), including the forms that name the time zone.
  const DATE_GETTERS = { getFullYear: 'getfullyear', getMonth: 'getmonth', getDate: 'getdate', getDay: 'getday',
    toString: 'tostring', toTimeString: 'totimestring',
    getHours: 'gethours', getMinutes: 'getminutes', getSeconds: 'getseconds', getMilliseconds: 'getmilliseconds',
    getTimezoneOffset: 'gettimezoneoffset', toDateString: 'todatestring', getTime: 'gettime', valueOf: 'gettime', getUTCFullYear: 'getutcfullyear',
    getUTCMonth: 'getutcmonth', getUTCDate: 'getutcdate', getUTCDay: 'getutcday', getUTCHours: 'getutchours',
    getUTCMinutes: 'getutcminutes', getUTCSeconds: 'getutcseconds', getUTCMilliseconds: 'getutcmilliseconds',
    getYear: 'getyear', toISOString: 'toisostring', toUTCString: 'toutcstring', toGMTString: 'toutcstring' };
  // Setters with their most arguments.
  const DATE_SETTERS = { setTime: ['settime', 1], setUTCFullYear: ['setutcfullyear', 3],
    setUTCMonth: ['setutcmonth', 2], setUTCDate: ['setutcdate', 1], setUTCHours: ['setutchours', 4],
    setUTCMinutes: ['setutcminutes', 3], setUTCSeconds: ['setutcseconds', 2],
    setUTCMilliseconds: ['setutcmilliseconds', 1], setFullYear: ['setfullyear', 3], setMonth: ['setmonth', 2],
    setDate: ['setdate', 1], setHours: ['sethours', 4], setMinutes: ['setminutes', 3], setSeconds: ['setseconds', 2],
    setMilliseconds: ['setmilliseconds', 1], setYear: ['setyear', 1] };
  // ICU validates zone IDs and normalizes aliases, case and numeric offsets. Fixed offsets
  // don't need the runtime's IANA database, including the reversed signs in Etc/GMT IDs.
  function dateZone(options, timeZone) {
    if (timeZone === undefined) return { kind: 'local' };
    let id;
    try {
      id = new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
    } catch (error) {
      fail(options, 'Invalid Date locale options: ' + error.message);
    }
    if (id === 'UTC') return { kind: 'fixed', minutes: 0 };
    const offset = /^([+-])(\d\d):(\d\d)$/u.exec(id);
    if (offset) {
      const minutes = Number(offset[2]) * 60 + Number(offset[3]);
      return { kind: 'fixed', minutes: offset[1] === '-' ? -minutes : minutes };
    }
    const gmt = /^Etc\/GMT([+-]\d+)$/u.exec(id);
    if (gmt) return { kind: 'fixed', minutes: -Number(gmt[1]) * 60 };
    if (id.startsWith('SystemV/')) fail(options, 'Date locale options do not support SystemV time zones');
    return { kind: 'named', id };
  }
  // Resolve a literal format once with the compiler's ICU. The runtime supplies
  // calendar fields in the requested zone, so always probe component widths in UTC.
  function dateLocale(node, method) {
    const [locales, options, ...more] = node.arguments;
    const arg = locales && stripAssertions(locales);
    const requested = arg && ts.isArrayLiteralExpression(arg) ? arg.elements.map(e => stripAssertions(e)) : [arg];
    if (!requested.length || !requested.every(e => e && ts.isStringLiteralLike(e))) {
      fail(node, 'Date locale formatting requires a literal locale or a nonempty list of literal locales');
    }
    // Let ICU negotiate the whole list, including validation of entries after the first match.
    const tags = requested.map(e => e.text);
    let locale;
    try {
      if (Intl.DateTimeFormat.supportedLocalesOf(tags).length) {
        locale = new Intl.Locale(new Intl.DateTimeFormat(tags).resolvedOptions().locale).baseName;
      }
    } catch (error) {
      fail(node, 'Invalid Date locale: ' + error.message);
    }
    if (!['en', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'de', 'de-DE', 'fr', 'fr-FR',
      'ar', 'ar-EG', 'ar-AE', 'ar-MA', 'bn', 'bn-BD', 'bn-IN', 'hi', 'hi-IN',
      'es', 'es-ES', 'it', 'it-IT', 'pt', 'pt-BR', 'nl', 'nl-NL', 'sv', 'sv-SE', 'pl', 'pl-PL',
      'ru', 'ru-RU', 'ja', 'ja-JP', 'ko', 'ko-KR', 'zh', 'zh-CN', 'zh-TW'].includes(locale)) {
      fail(node, 'Unsupported Date locale: ' + (locale ?? tags.join(', ')));
    }
    const object = options && stripAssertions(options);
    if (more.length) fail(node, 'Date locale formatting takes at most two arguments');
    const date = ['year', 'month', 'day'];
    const time = ['hour', 'minute', 'second'];
    const keys = [...date, ...time, 'weekday', 'era', 'fractionalSecondDigits', 'dayPeriod', 'hour12', 'hourCycle',
      'dateStyle', 'timeStyle', 'timeZone', 'timeZoneName', 'formatMatcher', 'calendar', 'numberingSystem'];
    const config = Object.create(null);
    if (object && !(ts.isIdentifier(object) && isUndefined(object))) {
      if (!ts.isObjectLiteralExpression(object)) fail(options, 'Date locale options must be an object literal');
      for (const property of object.properties) {
        const key = ts.isPropertyAssignment(property) && property.name.text;
        if (!keys.includes(key) || key in config) fail(property, 'Unsupported or duplicate Date locale option');
        const value = stripAssertions(property.initializer);
        if (key === 'hour12' && [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(value.kind)) {
          config[key] = value.kind === ts.SyntaxKind.TrueKeyword;
        } else if (key === 'fractionalSecondDigits' && ts.isNumericLiteral(value)) {
          config[key] = Number(value.text);
        } else if (key !== 'hour12' && key !== 'fractionalSecondDigits' && ts.isStringLiteralLike(value)) {
          config[key] = value.text;
        } else fail(value, 'Date locale options require literal values of the expected type');
      }
    }
    const zone = dateZone(options, config.timeZone);
    const requestedZone = config.timeZone;
    config.timeZone = 'UTC';
    // The single-digit fields distinguish padded output. September distinguishes Sep and Sept.
    const sample = Date.UTC(2024, 8, 3, 3, 4, 5, 678);
    let expected;
    try {
      expected = new Date(sample)[method](tags, config);
    } catch (error) {
      fail(node, 'Invalid Date locale options: ' + error.message);
    }
    // Date methods each have different defaults for absent components (ToDateTimeOptions).
    const wantsDate = method !== 'toLocaleTimeString';
    const wantsTime = method !== 'toLocaleDateString';
    const hasDate = wantsDate && [...date, 'weekday'].some(key => key in config);
    const hasTime = wantsTime && [...time, 'fractionalSecondDigits', 'dayPeriod'].some(key => key in config);
    if (!hasDate && !hasTime && !config.dateStyle && !config.timeStyle) {
      if (wantsDate) for (const key of date) config[key] = 'numeric';
      if (wantsTime) for (const key of time) config[key] = 'numeric';
    }
    const format = new Intl.DateTimeFormat(tags, config);
    if (format.format(sample) !== expected) fail(node, 'Unsupported Date locale options');
    const resolved = format.resolvedOptions();
    if (resolved.calendar !== 'gregory') fail(node, 'Unsupported Date calendar: ' + resolved.calendar);
    // Ask ICU for the ten glyphs instead of assuming a contiguous code point
    // range. Han decimal numerals are non-contiguous, and some digits span
    // two UTF-16 code units. Only the numeric fields use this table.
    const digits = resolved.numberingSystem === 'latn' ? [...'0123456789'] : [...new Intl.NumberFormat('en', {
      numberingSystem: resolved.numberingSystem, useGrouping: false, minimumIntegerDigits: 10,
    }).format(123456789)];
    if (digits.length !== 10 || new Set(digits).size !== 10) fail(node, 'Unsupported Date numbering system');
    const parts = format.formatToParts(sample).map(({ type, value }) => {
      const name = t => format.formatToParts(t).find(part => part.type === type).value;
      if (type === 'timeZoneName') {
        const label = timeZone => new Intl.DateTimeFormat(tags, { ...config, timeZone })
          .formatToParts(sample).find(part => part.type === type).value.replaceAll('\u202f', ' ');
        const numeric = config.timeZoneName === 'shortOffset' || config.timeZoneName === 'longOffset';
        // Numeric zero can display as Greenwich Mean Time only during certain years.
        if (zone.kind === 'fixed' && (zone.minutes !== 0 || numeric || /^UTC$/iu.test(requestedZone))) {
          return { kind: 'literal', value: label(requestedZone) };
        }
        if (!numeric) {
          fail(node, 'Date time zone names require UTC or a nonzero fixed offset; use shortOffset or longOffset for other zones');
        }
        // UTC supplies the zero form. Probe both signs (French uses UTC and a Unicode minus).
        const long = config.timeZoneName === 'longOffset';
        const suffix = (long ? '01:23' : '1:23').replace(/\d/gu, digit => digits[Number(digit)]);
        const signs = ['+01:23', '-01:23'].map(offset => {
          const text = label(offset);
          if (!text.endsWith(suffix)) fail(node, 'Unsupported Date offset format');
          return text.slice(0, -suffix.length);
        });
        return { kind: 'offset', labels: [value, ...signs], long };
      }
      if (type === 'literal') {
        // V8 normalizes ICU's narrow no-break space before AM/PM for format(), unlike formatToParts().
        return { kind: 'literal', value: value.replaceAll('\u202f', ' ') };
      }
      if (type === 'month' && ![...value].every(char => digits.includes(char))) {
        return { kind: 'month', names: Array.from({ length: 12 }, (_, i) => name(Date.UTC(2024, i, 3))) };
      }
      if (type === 'weekday') {
        // 1 September 2024 was a Sunday.
        return { kind: 'weekday', names: Array.from({ length: 7 }, (_, i) => name(Date.UTC(2024, 8, 1 + i))) };
      }
      if (type === 'era') return { kind: 'era', names: [name(Date.UTC(-1, 0)), value] };
      if (type === 'dayPeriod') {
        // Taiwanese time styles can use flexible periods without a dayPeriod option.
        if (config.dayPeriod || locale === 'zh-TW') {
          // These locales have whole-hour boundaries. ICU can distinguish noon from
          // afternoon using only the minutes and/or seconds present in the pattern.
          const names = Array.from({ length: 24 }, (_, hour) =>
            [0, 1, 60, 61].map(seconds => name(Date.UTC(2024, 8, 3, hour, 0, seconds)).replaceAll('\u202f', ' ')));
          return { kind: 'flexible', names };
        }
        // Spanish also uses narrow no-break spaces inside the marker itself.
        return { kind: 'period', names: [value, name(sample + 43200000)].map(s => s.replaceAll('\u202f', ' ')) };
      }
      if (type === 'fractionalSecond') return { kind: 'fraction', digits: [...value].length };
      if (![...date, ...time].includes(type)) fail(node, 'Unsupported Date locale field ' + type);
      const field = type === 'hour' ? resolved.hourCycle : type;
      return { kind: 'number', field, two: [...value].length === 2 };
    });
    return { zone, parts, digits: resolved.numberingSystem === 'latn' ? undefined : digits };
  }
  // Capture the handle, not the time. Evaluating the right operand (including
  // a property getter) can mutate the Date or replace the original reference.
  function dateOperands(left, right, convert) {
    const a = '__tsr_dateLeft' + chainCount++;
    const b = '__tsr_dateRight' + chainCount++;
    return { kind: 'bind', name: a, value: left.ir, then: { kind: 'bind', name: b, value: right.ir,
      then: convert({ type: left.type, ir: { kind: 'variable', name: a } },
        { type: right.type, ir: { kind: 'variable', name: b } }) } };
  }

  function dateExpression(node, locals) {
    const dateCall = (op, args) => ({ kind: 'datecall', op, args });
    const numbers = (args, what) => args.map(arg => {
      if (ts.isSpreadElement(arg)) fail(arg, what + ' takes no spread arguments');
      const value = expression(arg, locals);
      if (value.type !== 'f64') fail(arg, what + ' needs number arguments' + uncheckedHint(arg, definedOf(value.type) === 'f64'));
      return value.ir;
    });
    if (ts.isNewExpression(node) && isDateGlobal(node.expression)) {
      const args = node.arguments ?? [];
      if (!args.length) return { type: 'date', ir: dateCall('new', []) };
      if (args.length > 7) fail(node, 'new Date takes at most seven arguments');
      if (args.length > 1) return { type: 'date', ir: dateCall('newlocal', numbers(args, 'new Date')) };
      if (ts.isSpreadElement(args[0])) fail(args[0], 'new Date takes no spread arguments');
      const value = expression(args[0], locals);
      const ops = { f64: 'newtime', date: moduleDateConstructors.has(node) ? 'newcopyinitial' : 'newcopy', text: 'newparse' };
      const members = unionOf(value.type);
      if (members) {
        // `new Date(u)` of a union (`Date | string | number`): by the member it holds.
        if (!members.every(member => ops[member])) fail(args[0], 'new Date needs a number, a string or a Date');
        // An operand other than a variable or property (`m || now`, a call) is evaluated once,
        // bound to a name.
        const operand = stripParens(args[0]);
        const name = (ts.isIdentifier(operand) || ts.isPropertyAccessExpression(operand)) && isPure(operand)
          ? undefined : '__tsr_chain' + chainCount++;
        const held = name ? { kind: 'variable', name } : value.ir;
        const make = member => dateCall(ops[member], [{ kind: 'union', op: 'get', value: held, type: member }]);
        const ir = members.slice(0, -1).reduceRight((rest, member) => ({ kind: 'conditional',
          test: { kind: 'union', op: 'is', value: held, type: member }, yes: make(member), no: rest }), make(members.at(-1)));
        return { type: 'date', ir: name
          ? { kind: 'unwrap', value: { kind: 'optionalchain', input: { kind: 'some', value: value.ir }, name, then: ir } } : ir };
      }
      const op = ops[value.type];
      if (!op) fail(args[0], 'new Date needs a number, a string or a Date');
      return { type: 'date', ir: dateCall(op, [value.ir]) };
    }
    if (ts.isCallExpression(node) && isDateGlobal(node.expression) && !node.arguments.length) {
      return { type: 'text', ir: dateCall('tostring', [dateCall('new', [])]) };
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && isDateGlobal(node.expression.expression)) {
      const name = node.expression.name.text;
      if (name === 'now' && !node.arguments.length) return { type: 'f64', ir: dateCall('now', []) };
      if (name === 'UTC' && node.arguments.length <= 7) return { type: 'f64', ir: dateCall('utc', numbers(node.arguments, 'Date.UTC')) };
      if (name === 'parse' && node.arguments.length === 1) {
        const value = expression(node.arguments[0], locals);
        if (value.type !== 'text') fail(node.arguments[0], 'Date.parse needs a string');
        return { type: 'f64', ir: dateCall('parse', [value.ir]) };
      }
      fail(node, 'unsupported Date function: Date.' + name);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !q(node.expression)
        && valueType(typeAt(node.expression.expression)) === 'date') {
      const name = node.expression.name.text;
      if (['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].includes(name)) {
        const receiver = expression(node.expression.expression, locals);
        const format = dateLocale(node, name);
        return { type: 'text', ir: { ...dateCall(name.toLowerCase(), [receiver.ir]), format } };
      }
      if (name === 'toJSON' && node.arguments.length <= 1 && !node.arguments.some(ts.isSpreadElement)) {
        const receiver = expression(node.expression.expression, locals);
        const args = [receiver.ir];
        // The key is ignored, but it can change the receiver before the time is read.
        if (node.arguments.length && !isPure(node.arguments[0])) args.push(expression(node.arguments[0], locals).ir);
        return { type: 'optionaltext', ir: dateCall('tojson', args) };
      }
      if (Object.hasOwn(DATE_GETTERS, name) && !node.arguments.length) {
        const receiver = expression(node.expression.expression, locals);
        return { type: name.startsWith('to') ? 'text' : 'f64', ir: dateCall(DATE_GETTERS[name], [receiver.ir]) };
      }
      if (Object.hasOwn(DATE_SETTERS, name) && node.arguments.length >= 1 && node.arguments.length <= DATE_SETTERS[name][1]) {
        const receiver = expression(node.expression.expression, locals);
        return { type: 'f64', ir: dateCall(DATE_SETTERS[name][0], [receiver.ir, ...numbers(node.arguments, name)]) };
      }
      fail(node, 'unsupported Date method: ' + name);
    }
    if (ts.isBinaryExpression(node) && [K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken,
      K.GreaterThanEqualsToken].includes(node.operatorToken.kind)
        && [node.left, node.right].some(side => valueType(typeAt(side)) === 'date')) {
      const time = (value, side) => {
        if (value.type === 'date') return dateCall('gettime', [value.ir]);
        if (value.type !== 'f64') fail(side, 'a Date compares with a Date or a number');
        return value.ir;
      };
      const compare = (a, b) => ({ kind: 'binary', op: node.operatorToken.getText(),
        left: time(a, node.left), right: time(b, node.right) });
      const left = expression(node.left, locals);
      const right = expression(node.right, locals);
      return { type: 'bool', ir: left.type === 'date' ? dateOperands(left, right, compare) : compare(left, right) };
    }
    return undefined;
  }

  // The flags of a regex literal or of `new RegExp('pattern', 'flags')`.
  function regexFlags(literal) {
    return ts.isRegularExpressionLiteral(literal) ? literal.text.slice(literal.text.lastIndexOf('/') + 1)
      : literal.arguments[1]?.text ?? '';
  }

  // Shared index for deciding which literal bindings need objects.
  function indexIdentifiers() {
    if (!identifiersByName) {
      identifiersByName = new Map();
      const visit = node => {
        if (ts.isIdentifier(node)) {
          if (!identifiersByName.has(node.text)) identifiersByName.set(node.text, []);
          identifiersByName.get(node.text).push(node);
        }
        ts.forEachChild(node, visit);
      };
      for (const file of program.getSourceFiles()) if (!isDefaultLibrary(file)) visit(file);
    }
  }

  // A heterogeneous array may have no static representation at all. Detect
  // its use as a reason before trying to lower the initializer as a vector.
  function literalReason(declaration) {
    if (!ts.isIdentifier(declaration.name)) return false;
    const literal = stripParens(declaration.initializer);
    if (!ts.isArrayLiteralExpression(literal) && !ts.isObjectLiteralExpression(literal)) return false;
    indexIdentifiers();
    return (identifiersByName.get(declaration.name.text) ?? []).some(use => {
      let expr = use;
      while (ts.isParenthesizedExpression(expr.parent)) expr = expr.parent;
      const parent = expr.parent;
      if (!ts.isThrowStatement(parent) && !(ts.isCallExpression(parent) && parent.arguments[0] === expr
          && ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'reject'
          && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Promise'
          && builtin(parent.expression.expression))) return false;
      return checker.getSymbolAtLocation(use)?.valueDeclaration === declaration;
    });
  }

  // Whether a `const` bound to a regex literal needs a RegExp object at run time: it is used as
  // a value, or a call on it reads or leaves its lastIndex (`test` and `exec` of a global or
  // sticky regex, `match` and `replace` of a sticky one). Its other uses stay calls on a
  // static program, which a lastIndex never set by any use cannot change.
  function regexNeedsValue(declaration) {
    if (regexUses.has(declaration)) return regexUses.get(declaration);
    indexIdentifiers();
    const symbol = canonical(checker.getSymbolAtLocation(declaration.name));
    const flags = regexFlags(stripAssertions(declaration.initializer));
    const stateful = /[gy]/u.test(flags);
    const sticky = flags.includes('y') && !flags.includes('g');
    const staticUse = identifier => {
      const parent = identifier.parent;
      // Declarations, imports and re-exports are not uses (a renaming import is followed
      // conservatively: its other name is not tracked).
      if (identifier === declaration.name) return true;
      if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return !parent.propertyName;
      if (ts.isTypeQueryNode(parent)) return true;
      let use = identifier;
      if (ts.isPropertyAccessExpression(parent) && parent.name === identifier) use = parent;
      while (ts.isParenthesizedExpression(use.parent) || ts.isAsExpression(use.parent) || ts.isNonNullExpression(use.parent)
          || ts.isSatisfiesExpression?.(use.parent) || ts.isTypeAssertionExpression(use.parent)) use = use.parent;
      const holder = use.parent;
      if (ts.isPropertyAccessExpression(holder) && holder.expression === use && ['test', 'exec'].includes(holder.name.text)
          && ts.isCallExpression(holder.parent) && holder.parent.expression === holder) return !stateful;
      if (ts.isCallExpression(holder) && holder.arguments[0] === use && ts.isPropertyAccessExpression(holder.expression)) {
        const name = holder.expression.name.text;
        if (['matchAll', 'search', 'replaceAll', 'split'].includes(name)) return true;
        if (['match', 'replace'].includes(name)) return !sticky;
      }
      return false;
    };
    const needs = (identifiersByName.get(declaration.name.text) ?? []).some(identifier =>
      identifier !== declaration.name && canonical(checker.getSymbolAtLocation(identifier)) === symbol
        && !staticUse(identifier))
      // A renamed import or export is another name for it: treated as a value use.
      || renamedRegex(symbol);
    regexUses.set(declaration, needs);
    return needs;
  }
  function renamedRegex(symbol) {
    for (const node of identifiersByName.get(symbol.name) ?? []) {
      const parent = node.parent;
      if ((ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) && parent.propertyName === node
          && canonical(checker.getSymbolAtLocation(node)) === symbol) return true;
    }
    return false;
  }

  // RegExp objects as values: literals and `new RegExp` in value positions, their properties
  // and methods, and the string methods given one. Calls on a static program (a literal, or a
  // constant that needs no object; see regexNeedsValue) are left to regexCall.
  const REGEXP_PROPERTIES = { lastIndex: 'lastindex', source: 'source', flags: 'flags', global: 'global',
    ignoreCase: 'ignorecase', multiline: 'multiline', dotAll: 'dotall', unicode: 'unicode', unicodeSets: 'unicodesets',
    sticky: 'sticky', hasIndices: 'hasindices' };
  function stringProtocol(pattern, name) {
    if (!pattern || !STRING_PROTOCOLS.has(name)) return undefined;
    const info = classAtValue(pattern);
    const key = WELL_KNOWN_KEYS.get(name);
    return info && (info.members.get(key) ?? inheritedMember(info, key));
  }

  // String.prototype calls the pattern's symbol method with the original string
  // first. Bind the string before evaluating the pattern, preserving JS call order.
  function stringProtocolCall(node, member, locals) {
    const [pattern, extra] = node.arguments;
    const receiver = node.expression.expression;
    if (member.binding.generic || member.binding.rest || node.arguments.some(ts.isSpreadElement)) {
      fail(node, 'a string pattern needs an instance method with fixed parameters');
    }
    const fn = dispatch(member, 'method');
    // A method may ignore arguments, but the caller still evaluates all of them.
    const bindings = [];
    const bind = arg => {
      const value = expression(arg, locals);
      if (value.type === 'undefined') return value;
      const name = '__tsr_pattern' + chainCount++;
      bindings.push({ kind: 'bind', name, value: value.ir });
      return { type: value.type, ir: { kind: 'variable', name } };
    };
    const input = bind(receiver);
    const object = bind(pattern);
    const values = [input];
    if (extra) values.push(fn.params.length >= 2 ? expression(extra, locals) : bind(extra));
    const args = callArguments(fn, node, values.slice(0, fn.params.length), locals);
    const call = { kind: 'call', name: callName(fn, values.length), args: [object.ir, ...args] };
    return { type: fn.result, ir: bindings.reduceRight((then, binding) => ({ ...binding, then }), call) };
  }

  function regexpExpression(node, locals) {
    const call = (op, args) => ({ kind: 'regexpcall', op, args });
    const isRegExpGlobal = target => ts.isIdentifier(target) && target.text === 'RegExp' && builtin(target);
    const isRegExp = target => valueType(typeAt(target)) === 'regexp';
    if (ts.isRegularExpressionLiteral(node) || isRegexLiteral(node)) {
      const fixed = regexOf(node);
      if (fixed) return { type: 'regexp', ir: { kind: 'regexpliteral', regex: fixed.id } };
      // Compiled at run time (Node has checked the pattern).
      const units = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)) });
      const [source, flags] = regexParts(node);
      return { type: 'regexp', ir: { kind: 'regexpnew', pattern: units(source), flags: units(flags), checked: true } };
    }
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && isRegExpGlobal(node.expression)) {
      const args = node.arguments ?? [];
      if (!args.length || args.length > 2 || args.some(ts.isSpreadElement)) fail(node, 'RegExp takes a pattern and optional flags');
      const pattern = expression(args[0], locals);
      if (pattern.type !== 'text' && pattern.type !== 'regexp') fail(args[0], 'a RegExp pattern must be a string or a RegExp');
      let flags;
      if (args.length === 2 && !(args[1].kind === K.UndefinedKeyword || ts.isIdentifier(args[1]) && args[1].text === 'undefined')) {
        flags = expression(args[1], locals);
        if (flags.type !== 'text' && !(flags.type === optionalOf('text') && pattern.type === 'text')) {
          fail(args[1], 'RegExp flags must be a string');
        }
      }
      // `RegExp(re)` without flags is `re` itself.
      if (ts.isCallExpression(node) && pattern.type === 'regexp' && !flags) return pattern;
      return { type: 'regexp', ir: { kind: 'regexpnew', pattern: pattern.ir, flags: flags?.ir } };
    }
    if (ts.isPropertyAccessExpression(node) && !q(node) && Object.hasOwn(REGEXP_PROPERTIES, node.name.text)
        && isRegExp(node.expression)) {
      const re = expression(node.expression, locals);
      const op = REGEXP_PROPERTIES[node.name.text];
      return { type: { lastindex: 'f64', source: 'text', flags: 'text' }[op] ?? 'bool', ir: call(op, [re.ir]) };
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || q(node.expression) || q(node)) {
      return undefined;
    }
    const name = node.expression.name.text;
    const receiver = node.expression.expression;
    const args = node.arguments;
    const text = argument => {
      const value = expression(argument, locals);
      if (value.type !== 'text') fail(argument, 'expected a string');
      return value.ir;
    };
    if (isRegExp(receiver)) {
      const fixed = regexOf(receiver);
      if (name === 'toString' && !args.length) {
        return { type: 'text', ir: call('tostring', [expression(receiver, locals).ir]) };
      }
      if (!['test', 'exec'].includes(name) || args.length !== 1) return undefined;
      // A static program, unless exec of a fresh global or sticky literal (a match like any).
      if (fixed && !(fixed.fresh && name === 'exec' && (fixed.program.global || fixed.program.sticky))) return undefined;
      const re = expression(receiver, locals);
      const input = text(args[0]);
      return name === 'test' ? { type: 'bool', ir: call('test', [re.ir, input]) }
        : { type: optionalOf('match'), ir: call('exec', [re.ir, input]) };
    }
    const methods = ['match', 'matchAll', 'search', 'replace', 'replaceAll', 'split'];
    if (!methods.includes(name) || !args.length || valueType(typeAt(receiver)) !== 'text') return undefined;
    const protocol = stringProtocol(args[0], name);
    if (protocol) return stringProtocolCall(node, protocol, locals);
    // A static program, unless replaceAll or matchAll throws its TypeError for it.
    const fixed = regexOf(args[0]);
    if (fixed && !(['replaceAll', 'matchAll'].includes(name) && !fixed.program.global)) return undefined;
    const patternType = valueType(typeAt(args[0]));
    // `match`, `matchAll` and `search` of a string pattern compile it (a global one for
    // matchAll); `replace` and `split` of a string are plain string methods.
    if (patternType !== 'regexp' && !(patternType === 'text' && ['match', 'matchAll', 'search'].includes(name))) return undefined;
    const input = text(receiver);
    let re;
    if (fixed) re = { kind: 'regexpliteral', regex: fixed.id };
    else if (patternType === 'regexp') re = expression(args[0], locals).ir;
    else {
      const flags = name === 'matchAll' ? { kind: 'textliteral', units: [103] } : undefined;
      re = { kind: 'regexpnew', pattern: text(args[0]), flags };
    }
    switch (name) {
      case 'match':
        if (args.length !== 1) break;
        return { type: optionalOf('match'), ir: call('match', [input, re]) };
      case 'matchAll':
        if (args.length !== 1) break;
        return { type: arrayOf('match'), ir: call('matchall', [input, re]) };
      case 'search':
        if (args.length !== 1) break;
        return { type: 'f64', ir: call('search', [input, re]) };
      case 'replace':
      case 'replaceAll': {
        if (args.length !== 2) break;
        const all = name === 'replaceAll';
        if (isFunctionNode(args[1])) {
          const fnNode = stripParens(args[1]);
          const params = fnNode.parameters.map(param => {
            if (!ts.isIdentifier(param.name) || param.dotDotDotToken) fail(param, 'a replacement function takes plain parameters');
            const declared = valueType(checker.getTypeAtLocation(param.name));
            if (!['text', 'optionaltext', 'f64', 'dict<optionaltext>', 'dict<text>'].includes(declared)) {
              fail(param, 'a replacement function receives strings (the match, captures and string), the offset and the named groups (Record<string, string | undefined>)');
            }
            return declared;
          });
          const replacer = closureExpression(fnNode, locals, `fn<text${params.map(param => ';' + param).join('')}>`).ir;
          return { type: 'text', ir: call(all ? 'replaceallwith' : 'replacewith', [input, re, replacer]) };
        }
        const named = namedReplacement(args[1], locals, type => {
          if (!['text', 'optionaltext', 'f64', 'dict<optionaltext>', 'dict<text>'].includes(type)) {
            fail(args[1], 'a replacement function receives strings (the match, captures and string), the offset and the named groups, and returns a string');
          }
        });
        if (named) return { type: 'text', ir: call(all ? 'replaceallwith' : 'replacewith', [input, re, named]) };
        const replacement = expression(args[1], locals);
        if (replacement.type !== 'text') fail(args[1], 'a replacement must be a string or a function');
        return { type: 'text', ir: call(all ? 'replaceall' : 'replace', [input, re, replacement.ir]) };
      }
      case 'split': {
        if (args.length > 2) break;
        const limit = args.length === 2 ? expression(args[1], locals) : undefined;
        if (limit && limit.type !== 'f64') fail(args[1], 'split limit must be a number');
        return { type: arrayOf('text'), ir: call('split', [input, re, ...limit ? [limit.ir] : []]) };
      }
      default:
    }
    fail(node, 'unsupported regular expression call: ' + name);
  }

  function regexCall(node, locals) {
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target) || q(target)) return undefined;
    const name = target.name.text;
    if (name === 'join' && node.arguments.length <= 1) {
      const items = expression(target.expression, locals);
      // `null` and `undefined` elements join as empty strings.
      if (['text', 'f64', 'bool', 'date', 'optionaltext', 'nullish<text>'].some(element => items.type === arrayOf(element))) {
        const separator = node.arguments.length ? expression(node.arguments[0], locals)
          : { type: 'text', ir: { kind: 'textliteral', units: [44] } };
        if (separator.type !== 'text') fail(node, 'join separator must be a string');
        // Field loads already evaluate their separator before locking and reading the items.
        if (items.type === arrayOf('date') && separator.ir.kind !== 'textliteral' && items.ir.kind !== 'load') {
          const join = (a, b) => ({ kind: 'arrayjoin', input: a.ir, separator: b.ir });
          if (items.ir.kind !== 'variable') return { type: 'text', ir: dateOperands(items, separator, join) };
          const name = '__tsr_separator' + chainCount++;
          return { type: 'text', ir: { kind: 'bind', name, value: separator.ir,
            then: join(items, { ir: { kind: 'variable', name } }) } };
        }
        return { type: 'text', ir: { kind: 'arrayjoin', input: items.ir, separator: separator.ir } };
      }
    }
    const text = (argument) => {
      const value = expression(argument, locals);
      if (value.type !== 'text') fail(argument, 'expected a string');
      return value.ir;
    };
    const stateful = (regex, what) => {
      if ((regex.program.global || regex.program.sticky) && !regex.fresh) {
        fail(node, `${what} on a shared global or sticky regex depends on its lastIndex state; unsupported`);
      }
    };
    const call = (op, regex, input, args = []) => ({ kind: 'regexcall', op, regex: regex.id, input, args });
    const receiverRegex = regexOf(target.expression);
    if (receiverRegex?.choice && (name === 'test' || name === 'exec') && node.arguments.length === 1) {
      // A choice among literals: its condition decides which program runs. The condition is
      // evaluated again here, so it may only read bindings that cannot have changed (const
      // locals, parameters nothing assigns) through operators without effects.
      const input = text(node.arguments[0]);
      const lower = regex => {
        if (!regex.choice) {
          stateful(regex, name);
          if (name === 'exec' && (regex.program.global || regex.program.sticky)) fail(node, 'exec on a global or sticky regex literal is unsupported');
          return call(name, regex, input);
        }
        const { condition } = regex.choice;
        (function stable(part) {
          if (ts.isIdentifier(part)) {
            const local = locals.get(checker.getSymbolAtLocation(part));
            if (!local || local.mutable || local.cell) fail(part, 'a regular expression chosen at run time must be chosen by const locals or unassigned parameters');
          } else if (!(ts.isStringLiteral(part) || ts.isNumericLiteral(part) || ts.isParenthesizedExpression(part)
              || ts.isBinaryExpression(part) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken,
                K.AmpersandAmpersandToken, K.BarBarToken].includes(part.operatorToken.kind)
              || ts.isPrefixUnaryExpression(part) && part.operator === K.ExclamationToken)) {
            fail(part, 'a regular expression chosen at run time must be chosen by comparisons without effects');
          }
          if (ts.isBinaryExpression(part)) [part.left, part.right].forEach(stable);
          else if (ts.isParenthesizedExpression(part) || ts.isPrefixUnaryExpression(part)) stable(part.expression ?? part.operand);
        })(condition);
        const test = expression(condition, locals);
        if (test.type !== 'bool') fail(condition, 'expected a boolean condition');
        return { kind: 'conditional', test: test.ir, yes: lower(regex.choice.yes), no: lower(regex.choice.no) };
      };
      // (The input is evaluated once: only one branch runs.)
      return name === 'test' ? { type: 'bool', ir: lower(receiverRegex) } : { type: optionalOf('match'), ir: lower(receiverRegex) };
    }
    if (receiverRegex?.choice || regexOf(node.arguments[0] ?? node)?.choice) {
      fail(node, 'a regular expression chosen at run time is supported only as the receiver of test and exec');
    }
    if (receiverRegex && (name === 'test' || name === 'exec') && node.arguments.length === 1) {
      stateful(receiverRegex, name);
      const input = text(node.arguments[0]);
      if (name === 'test') return { type: 'bool', ir: call('test', receiverRegex, input) };
      if (receiverRegex.program.global || receiverRegex.program.sticky) {
        fail(node, 'exec on a global or sticky regex literal is unsupported');
      }
      return { type: optionalOf('match'), ir: call('exec', receiverRegex, input) };
    }
    // `text.replace('literal', replacement)`: the literal string is matched as an escaped pattern
    // (global for replaceAll), which finds the same occurrences, including an empty pattern's;
    // a replacement string's `$` patterns mean the same for both (a pattern has no groups).
    const replacer = node.arguments.length === 2 && isFunctionNode(node.arguments[1]);
    const literalPattern = node.arguments.length === 2 && ['replace', 'replaceAll'].includes(name)
      && valueType(typeAt(target.expression)) === 'text'
      && (ts.isStringLiteral(stripParens(node.arguments[0])) || ts.isNoSubstitutionTemplateLiteral(stripParens(node.arguments[0])));
    const regex = literalPattern ? patternOfText(stripParens(node.arguments[0]).text, name === 'replaceAll')
      : node.arguments.length ? regexOf(node.arguments[0]) : undefined;
    if (!regex) {
      if (replacer && ['replace', 'replaceAll'].includes(name) && valueType(typeAt(target.expression)) === 'text') {
        fail(node.arguments[0], 'a replacement function needs a regular expression or string literal pattern');
      }
      return undefined;
    }
    const input = text(target.expression);
    const { program } = regex;
    switch (name) {
      case 'search':
        if (node.arguments.length !== 1) break;
        return { type: 'f64', ir: call('search', regex, input) };
      case 'replace':
      case 'replaceAll': {
        if (node.arguments.length !== 2) break;
        if (name === 'replaceAll' && !program.global) fail(node, 'replaceAll requires a global regex (a TypeError in JavaScript)');
        if (program.sticky && !program.global) stateful(regex, 'sticky replace');
        const replacer = stripParens(node.arguments[1]);
        if (isFunctionNode(replacer) || ts.isIdentifier(replacer) && (funcs.get(targetSymbol(replacer))
            || fnOf(valueType(typeAt(replacer)) ?? '') || funcOf(valueType(typeAt(replacer)) ?? ''))) {
          return { type: 'text', ir: call('replacewith', regex, input, [replacementFunction(node.arguments[1], program, locals)]) };
        }
        const replacement = expression(node.arguments[1], locals);
        if (replacement.type !== 'text') fail(node.arguments[1], 'only string replacements are supported, not functions');
        return { type: 'text', ir: call('replace', regex, input, [replacement.ir]) };
      }
      case 'split': {
        if (node.arguments.length > 2) break;
        const always = alwaysCaptured(program);
        for (let group = 1; group <= program.groups; group++) {
          if (!always.has(group)) fail(node, 'split with a capture group that may not take part (undefined elements) is unsupported');
        }
        const args = node.arguments.length === 2 ? [expression(node.arguments[1], locals)] : [];
        if (args.some(arg => arg.type !== 'f64')) fail(node, 'split limit must be a number');
        return { type: arrayOf('text'), ir: call('split', regex, input, args.map(arg => arg.ir)) };
      }
      case 'match':
        if (node.arguments.length !== 1) break;
        if (program.global) return { type: optionalOf(arrayOf('text')), ir: call('matchglobal', regex, input) };
        if (program.sticky) stateful(regex, 'sticky match');
        return { type: optionalOf('match'), ir: call('exec', regex, input) };
      case 'matchAll':
        if (node.arguments.length !== 1) break;
        if (!program.global) fail(node, 'matchAll requires a global regex (a TypeError in JavaScript)');
        return { type: arrayOf('match'), ir: call('matchall', regex, input) };
      default:
    }
    fail(node, 'unsupported regular expression call: ' + name);
  }

  // Whether the value of `node` is only read where it stands: a property or element of it, or
  // a comparison of it with undefined or null.
  function readOnlyUse(node) {
    let current = node;
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === current) {
      // Not a method call (which may change it) other than a few that read.
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      const name = ts.isPropertyAccessExpression(parent) ? parent.name.text : undefined;
      if (call) return ['includes', 'indexOf', 'lastIndexOf', 'join', 'at', 'has', 'get'].includes(name);
      return !isWriteTarget(parent);
    }
    if (ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
      K.ExclamationEqualsToken].includes(parent.operatorToken.kind)) {
      const other = parent.left === current ? parent.right : parent.left;
      return other.kind === K.NullKeyword || ts.isIdentifier(other) && other.text === 'undefined';
    }
    return false;
  }
  // Whether `node` is assigned, incremented or deleted.
  function isWriteTarget(node) {
    let current = node;
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    if (ts.isBinaryExpression(parent) && parent.left === current
        && parent.operatorToken.kind >= K.FirstAssignment && parent.operatorToken.kind <= K.LastAssignment) return true;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)) return true;
    return ts.isDeleteExpression(parent);
  }

  // Reads of a regex match: m[n], m.index, m.length, m.groups.name (with ?. or !).
  function matchRead(node, locals) {
    // A property that is always `undefined`, as the declared type (or the chain) has it.
    const undefinedRead = type => {
      const wanted = valueType(checker.getTypeAtLocation(node));
      const target = inChain(node) || !definedOf(wanted ?? '') ? type : wanted;
      return { type: target, ir: { kind: 'undefined', type: target, annotated: true } };
    };
    // A capture group or named group read is typed as defined after narrowing, or (with
    // noUncheckedIndexedAccess off) always: only the first is a proof that it matched.
    const typed = (type, ir, unchecked = false) => {
      const wanted = valueType(checker.getTypeAtLocation(node));
      if (wanted === definedOf(type) && (!unchecked || optionsAt(node).noUncheckedIndexedAccess)) {
        return { type: wanted, ir: { kind: 'unwrap', value: ir } };
      }
      if (wanted === definedOf(type)) return { type, ir };
      if (wanted && wanted !== type) return { type: wanted, ir: coerce({ type, ir }, wanted, node) };
      return { type, ir };
    };
    const isMatch = inner => valueType(typeAt(inner)) === 'match';
    if (ts.isElementAccessExpression(node) && !q(node) && isMatch(node.expression)
        && ts.isNumericLiteral(node.argumentExpression)) {
      const input = expression(node.expression, locals);
      // The strings of a global match of a static program are an array.
      if (elementOf(input.type) === 'text') return undefined;
      const index = Number(node.argumentExpression.text);
      return typed('optionaltext', { kind: 'matchget', input: input.ir, index }, index !== 0);
    }
    if (ts.isElementAccessExpression(node) && !q(node) && isMatch(node.expression)) {
      // A computed index: any number names an element or no property (`undefined`).
      const input = expression(node.expression, locals);
      // The strings of a global match of a static program are an array.
      if (elementOf(input.type) === 'text') return undefined;
      const index = expression(node.argumentExpression, locals);
      if (index.type !== 'f64') fail(node.argumentExpression, 'a match index must be a number');
      return typed('optionaltext', { kind: 'matchat', input: input.ir, index: index.ir }, true);
    }
    if (ts.isPropertyAccessExpression(node) && !q(node) && isMatch(node.expression)
        && (node.name.text === 'index' || node.name.text === 'length')) {
      const input = expression(node.expression, locals);
      const index = node.name.text === 'index';
      // `index` of a `RegExpMatchArray` is `undefined` for the list of a global match.
      const optional = index && Boolean(checker.getSymbolAtLocation(node.name)?.flags & ts.SymbolFlags.Optional);
      // The strings of a global match of a static program are an array: no index.
      if (elementOf(input.type) === 'text') {
        return optional && input.ir.kind === 'variable' ? undefinedRead('optionalnumber') : undefined;
      }
      const ir = index ? { kind: 'matchindex', input: input.ir, optional } : { kind: 'matchlength', input: input.ir };
      const type = optional ? 'optionalnumber' : 'f64';
      // Inside an optional chain the read is as typed; the chain adds `undefined`.
      if (inChain(node)) return { type, ir };
      return typed(type, ir);
    }
    if (ts.isPropertyAccessExpression(node) && !q(node) && isMatch(node.expression) && node.name.text === 'groups') {
      const input = expression(node.expression, locals);
      // The strings of a global match of a static program are an array: no groups.
      if (elementOf(input.type) === 'text') {
        return input.ir.kind === 'variable' ? undefinedRead(optionalOf('dict<optionaltext>')) : undefined;
      }
      return typed(optionalOf('dict<optionaltext>'), { kind: 'matchgroups', input: input.ir });
    }
    // `match.groups.name` or `match.groups['name']`.
    const groupName = ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text
        : undefined;
    if (groupName !== undefined) {
      let groups = node.expression;
      if (ts.isNonNullExpression(groups)) groups = groups.expression;
      if (ts.isPropertyAccessExpression(groups) && groups.name.text === 'groups' && !q(groups)
          && isMatch(groups.expression)) {
        const input = expression(groups.expression, locals);
        return typed('optionaltext', { kind: 'matchgroup', input: input.ir, name: groupName }, true);
      }
    }
    // `match.indices[i]`, `match.indices.groups.name` and `match.indices.length` (the d flag),
    // with `!` or `?.` after `indices` and `groups`.
    const indicesOf = inner => {
      if (ts.isNonNullExpression(inner)) inner = inner.expression;
      return ts.isPropertyAccessExpression(inner) && inner.name.text === 'indices' && isMatch(inner.expression)
        ? inner.expression : undefined;
    };
    // `match.indices` is `undefined` without the d flag: `?.` after it gives `undefined`,
    // `!` asserts it (failing like any non-null assertion).
    const indicesOptional = read => Boolean(read.questionDotToken);
    const pair = optionalOf(arrayOf('f64'));
    if (ts.isElementAccessExpression(node) && indicesOf(node.expression)) {
      const input = expression(indicesOf(node.expression), locals);
      const index = expression(node.argumentExpression, locals);
      if (index.type !== 'f64') fail(node.argumentExpression, 'an indices index must be a number');
      return typed(pair, { kind: 'matchrange', input: input.ir, index: index.ir, optional: indicesOptional(node) }, true);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && indicesOf(node.expression)) {
      const input = expression(indicesOf(node.expression), locals);
      const optional = indicesOptional(node);
      return typed(optional ? 'optionalnumber' : 'f64', { kind: 'matchrange', input: input.ir, optional });
    }
    if (ts.isPropertyAccessExpression(node)) {
      let groups = node.expression;
      if (ts.isNonNullExpression(groups)) groups = groups.expression;
      if (ts.isPropertyAccessExpression(groups) && groups.name.text === 'groups' && indicesOf(groups.expression)) {
        const input = expression(indicesOf(groups.expression), locals);
        return typed(pair, { kind: 'matchrange', input: input.ir, name: node.name.text, optional: indicesOptional(groups) }, true);
      }
    }
    return undefined;
  }

  // ECMAScript ToString for the values string concatenation and templates accept.
  function toText(value, node, empty = undefined) {
    if (value.type === 'text') return value.ir;
    if (value.type === 'date') return { kind: 'datecall', op: 'tostring', args: [value.ir] };
    if (value.type === 'host<buffer>') return host.bufferText(value);
    if (value.type === DYN) return dynamic.text(value);
    // A URL is its `href`, search parameters their serialization (their `toString`).
    if (value.type === 'host<url>') return { kind: 'host', op: 'url.get', args: [{ kind: 'literal', type: 'f64', value: '0' }, value.ir] };
    if (value.type === 'host<urlsearchparams>') return { kind: 'host', op: 'params.toString', args: [value.ir] };
    // `String(symbol)` is `symbol.toString()` (other conversions of a symbol throw, and the
    // checker rejects them).
    if (value.type === 'symbol') return { kind: 'symbolcall', op: 'text', args: [value.ir] };
    if (unionArray(value.type) || unionArray(definedOf(value.type))) {
      fail(node, 'converting a union with an array member to a string is unsupported');
    }
    if (unionObject(value.type) || unionObject(definedOf(value.type))) {
      fail(node, 'converting a union with an object member to a string is unsupported');
    }
    if (unionOf(value.type)) return { kind: 'union', op: 'text', value: value.ir, type: 'text' };
    if (unionOf(definedOf(value.type))) {
      // "undefined" (or "null") or the held value's text.
      const declared = checker.getTypeAtLocation(node);
      empty ??= (declared.isUnion() ? declared.types : [declared]).some(part => part.flags & ts.TypeFlags.Null)
        ? 'null' : 'undefined';
      const name = '__tsr_chain' + chainCount++;
      const then = { kind: 'union', op: 'text', value: { kind: 'variable', name }, type: 'text' };
      return { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name, then },
        right: { kind: 'textliteral', units: Array.from(empty, char => char.charCodeAt(0)) } };
    }
    if (nullishOf(value.type) && (['text', 'f64', 'bool', 'date'].includes(nullishOf(value.type))
        || unionOf(nullishOf(value.type))?.every(t => ['text', 'f64', 'bool'].includes(t)))) {
      // "undefined", "null" or the defined value's text.
      const name = '__tsr_chain' + chainCount++;
      const then = toText({ type: optionalOf(nullishOf(value.type)), ir: { kind: 'variable', name } }, node, 'null');
      const right = { kind: 'textliteral', units: Array.from('undefined', char => char.charCodeAt(0)) };
      return { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name, then }, right };
    }
    if (value.type === 'error' || value.type === 'caught' || value.ir?.kind === 'caughtobject') {
      if (errorRoot && classList.some(info => extendsClass(info, errorRoot) && info.members.has('toString'))) {
        fail(node, 'converting a caught error to a string with an overridden toString is unsupported');
      }
      const explicit = ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression)
        && node.parent.expression.text === 'String' && builtin(node.parent.expression);
      if (!explicit && (value.type === 'caught' || value.type === 'error')) {
        const reason = value.type === 'caught' ? { kind: 'caughterror', name: value.ir.name } : value.ir;
        const conversion = { kind: 'errorpart', value: reason, part: 'implicittext' };
        implicitReasons.push(conversion);
        return conversion;
      }
      const reason = value.type === 'error' ? value.ir : { kind: 'caughterror', name: value.ir.name };
      return { kind: 'errorpart', value: reason, part: dataReasons ? 'datatext' : 'text' };
    }
    if (value.type === 'f64') return { kind: 'numbertext', value: value.ir };
    if (value.type === 'regexp') return { kind: 'regexpcall', op: 'tostring', args: [value.ir] };
    if (value.type === 'bigint') return { kind: 'bigintcall', op: 'text', args: [value.ir, numberIr('f64', '10')] };
    if (value.type === 'bool') {
      const text = word => ({ kind: 'textliteral', units: Array.from(word, char => char.charCodeAt(0)) });
      return { kind: 'conditional', test: value.ir, yes: text('true'), no: text('false') };
    }
    const defined = definedOf(value.type);
    if (defined === 'text' || defined === 'f64' || defined === 'bool' || defined === 'date') {
      // An optional value: its defined value's text, else "undefined" or "null" (its type has
      // only one of them; see valueType).
      const declared = checker.getTypeAtLocation(node);
      empty ??= (declared.isUnion() ? declared.types : [declared]).some(part => part.flags & ts.TypeFlags.Null)
        ? 'null' : 'undefined';
      const right = { kind: 'textliteral', units: Array.from(empty, char => char.charCodeAt(0)) };
      if (defined === 'text') return { kind: 'bytefallback', left: value.ir, right };
      const name = '__tsr_chain' + chainCount++;
      const then = toText({ type: defined, ir: { kind: 'variable', name } }, node);
      return { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name, then }, right };
    }
    // A value that is always `undefined` or always `null` (nothing is stored).
    if (value.type === 'unit' || value.type === 'nullunit' || value.type === 'undefined' && value.ir === null) {
      const word = value.type === 'nullunit' || value.null ? 'null' : 'undefined';
      const literal = { kind: 'textliteral', units: Array.from(word, char => char.charCodeAt(0)) };
      // A plain field read can disappear, but its receiver may be a call.
      let base = value.ir;
      while (base?.kind === 'field' || base?.kind === 'unwrap') {
        base = base.kind === 'field' ? base.input : base.value;
      }
      if (!base || ['literal', 'variable', 'undefined'].includes(base.kind)) return literal;
      const name = '__tsr_empty' + chainCount++;
      return { kind: 'bind', name, value: literal, effects: [value.ir], then: { kind: 'variable', name } };
    }
    // A class instance: ToPrimitive with hint "string", or "default" as an operand of `+`.
    const hint = ts.isBinaryExpression(node.parent) && [K.PlusToken, K.PlusEqualsToken].includes(node.parent.operatorToken.kind)
      ? 'default' : 'string';
    const primitive = objectPrimitive(value, node, hint);
    if (primitive) return toText(primitive, node);
    fail(node, 'only strings, numbers and booleans convert to strings here');
  }

  // A tagged record uses Object.prototype.toString. ToPrimitive(object, hint)
  // of a class instance (not an Error): its `[Symbol.toPrimitive](hint)`,
  // else OrdinaryToPrimitive: `toString()` then `valueOf()` for "string", the other way round
  // otherwise, where Object.prototype's `valueOf` returns the object (so it is skipped) and its
  // `toString` gives `[object Tag]` (`Tag` from `[Symbol.toStringTag]`, else `Object`). Each path
  // makes one call the class decides statically; a member only a subclass defines fails.
  // Undefined for other values.
  function objectPrimitive(value, node, hint) {
    const text = words => ({ kind: 'textliteral', units: Array.from(words, char => char.charCodeAt(0)) });
    const tagged = tag => ({ type: 'text', ir: { kind: 'textconcat',
      left: { kind: 'textconcat', left: text('[object '), right: tag }, right: text(']') } });
    if (recordOf(value.type)) {
      const fields = recordFields(value.type);
      const tag = fields.find(field => field.name === symbolFields.get(Symbol.toStringTag));
      if (!tag) return undefined;
      if (hint !== 'tag' && fields.some(field => field.name === 'toString' || field.name === 'valueOf')) {
        fail(node, 'a tagged record with custom conversion methods needs Object.prototype.toString.call');
      }
      const shared = sharedRecords.get(recordOf(value.type));
      const read = shared ? { kind: 'load', target: { kind: 'field', object: value.ir, field: shared.members.get(tag.name).ir } }
        : recordRead(tag, value.ir);
      if (tag.type === 'text') return tagged(read);
      if (definedOf(tag.type) === 'text') return tagged({ kind: 'bytefallback', left: read, right: text('Object') });
      // Object.prototype.toString ignores a non-string tag. A union needs a
      // runtime test, and a call that produces the record must still run once.
      const name = '__tsr_tag_value' + chainCount++;
      const held = { kind: 'variable', name };
      const fallback = text('Object');
      const tagOf = (type, ir) => {
        if (type === 'text') return ir;
        if (nullishOf(type)) return { kind: 'conditional', test: { kind: 'nullish', op: 'isempty', value: ir },
          yes: fallback, no: tagOf(nullishOf(type), { kind: 'unwrap', value: { kind: 'unwrap', value: ir } }) };
        if (definedOf(type)) return { kind: 'conditional', test: { kind: 'isundefined', value: ir, negate: false },
          yes: fallback, no: tagOf(definedOf(type), { kind: 'unwrap', value: ir }) };
        if (!unionOf(type)?.includes('text')) return fallback;
        return { kind: 'conditional', test: { kind: 'union', op: 'is', type: 'text', value: ir },
          yes: { kind: 'union', op: 'get', type: 'text', value: ir }, no: fallback };
      };
      return tagged({ kind: 'bind', name, value: read, then: tagOf(tag.type, held) });
    }
    if (!classOf(value.type)) return undefined;
    const info = classInstance(checker.getNonNullableType(typeAt(node)));
    if (!info || errorRoot && extendsClass(info, errorRoot)) return undefined;
    const label = key => key.startsWith('@@') ? `[Symbol.${key.slice(2)}]` : key + '()';
    const member = key => {
      for (let current = info; current; current = current.base) {
        if (current.members.has(key)) return current.members.get(key);
      }
      if (classList.some(other => other !== info && extendsClass(other, info) && other.members.get(key)?.class === other)) {
        fail(node, `converting this ${info.name} to a primitive needs ${label(key)} on ${info.name} or a base class (a subclass defines it)`);
      }
      return undefined;
    };
    const call = (found, args) => {
      if (found.kind !== 'method') fail(node, `${label(found.key)} must be a method to convert an object`);
      const fn = dispatch(found, 'method');
      if (fn.params.length !== args.length) fail(found.decl, `${label(found.key)} must take ${args.length} parameter${args.length === 1 ? '' : 's'}`);
      if (!['text', 'f64', 'bool'].includes(fn.result) && !unionOf(fn.result)) {
        fail(found.decl, `${label(found.key)} must return a string, number or boolean to convert an object`);
      }
      return { type: fn.result, ir: { kind: 'call', name: fn.name, args: [value.ir, ...args] } };
    };
    const toPrimitive = hint !== 'tag' && member('@@toPrimitive');
    if (toPrimitive) {
      const fn = toPrimitive.kind === 'method' && dispatch(toPrimitive, 'method');
      if (fn && fn.params[0] !== 'text') fail(toPrimitive.decl, '[Symbol.toPrimitive] must take the hint as a string');
      return call(toPrimitive, [text(hint)]);
    }
    const order = hint === 'tag' ? [] : hint === 'string' ? ['toString', 'valueOf'] : ['valueOf', 'toString'];
    for (const key of order) {
      const found = member(key);
      if (found) return call(found, []);
      // Object.prototype.toString: a string, so `valueOf` is never reached after it.
      if (key === 'toString') break;
    }
    const tag = member('@@toStringTag');
    let tagText = text(info.items ? 'Array' : 'Object');
    if (tag?.kind === 'accessor') {
      if (!tag.get) fail(node, '[Symbol.toStringTag] needs a getter');
      const fn = dispatch(tag, 'get');
      if (fn.result !== 'text') fail(tag.get, '[Symbol.toStringTag] must be a string');
      tagText = { kind: 'call', name: fn.name, args: [value.ir] };
    } else if (tag?.kind === 'field') {
      if (tag.type !== 'text') fail(tag.decl, '[Symbol.toStringTag] must be a string');
      tagText = { kind: 'load', target: { kind: 'field', object: value.ir, field: tag.ir } };
    }
    return tagged(tagText);
  }

  // Object.prototype.toString.call reads Symbol.toStringTag directly. Even
  // a statically known tag must evaluate its receiver exactly once.
  function objectTag(node, locals) {
    const [arg] = node.arguments;
    if (node.arguments.length > 1 || arg && ts.isSpreadElement(arg)) fail(node, 'Object.prototype.toString.call takes one receiver');
    const value = arg ? expression(arg, locals) : { type: 'undefined' };
    const declared = arg && typeAt(arg);
    const parts = declared?.isUnion() ? declared.types : declared ? [declared] : [];
    const name = '__tsr_tag' + chainCount++;
    const word = tag => ({ kind: 'textliteral', units: Array.from('[object ' + tag + ']', c => c.charCodeAt(0)) });
    const tags = new Map([['text', 'String'], ['bool', 'Boolean'], ['f64', 'Number'], ['symbol', 'Symbol'],
      ['bigint', 'BigInt'], ['unit', 'Undefined'], ['nullunit', 'Null'], ['date', 'Date'], ['regexp', 'RegExp'],
      ['host<buffer>', 'Uint8Array'], ['bytes', 'Uint8Array'], ['dataview', 'DataView']]);
    function tagOf(type, ir) {
      type = unshared(type);
      if (type === 'undefined') return word(value.null ? 'Null' : 'Undefined');
      if (type === 'bytes' || type === 'typed<u8>') {
        const data = parts.filter(part => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
        if (data.some(isArrayBuffer)) {
          if (!data.every(isArrayBuffer)) fail(node, 'a union of ArrayBuffer and byte views loses its tag');
          return word('ArrayBuffer');
        }
      }
      if (tags.has(type)) return word(tags.get(type));
      if (nullishOf(type)) return { kind: 'conditional', test: { kind: 'isundefined', value: ir, negate: false },
        yes: word('Undefined'), no: { kind: 'conditional', test: { kind: 'nullish', op: 'isnull', value: ir },
          yes: word('Null'), no: tagOf(nullishOf(type), { kind: 'unwrap', value: { kind: 'unwrap', value: ir } }) } };
      if (definedOf(type)) return { kind: 'conditional', test: { kind: 'isundefined', value: ir, negate: false },
        yes: word(parts.some(part => part.flags & ts.TypeFlags.Null) ? 'Null' : 'Undefined'),
        no: tagOf(definedOf(type), { kind: 'unwrap', value: ir }) };
      const members = unionOf(type);
      if (members) {
        const tag = member => tagOf(member, { kind: 'union', op: 'get', value: ir, type: member });
        return members.slice(0, -1).reduceRight((rest, member) => ({ kind: 'conditional',
          test: { kind: 'union', op: 'is', value: ir, type: member }, yes: tag(member), no: rest }), tag(members.at(-1)));
      }
      if (classOf(type) || recordOf(type)) {
        const result = objectPrimitive({ type, ir }, arg, 'tag');
        if (result) return result.ir;
      }
      if (typedOf(type)) {
        if (typedOf(type) === 'view') return word('DataView');
        return word([...TYPED_ARRAYS].find(([, kind]) => kind === typedOf(type))[0]);
      }
      if (elementOf(type) || tupleOf(type)) return word('Array');
      if (fnOf(type) || funcOf(type)) return word('Function');
      if (keyOf(type)) return word(mapOf(type) ? 'Map' : 'Set');
      if (recordOf(type) || dictOf(type) || sharedRecordOf(type)) return word('Object');
      fail(node, 'unsupported Object.prototype.toString receiver: ' + type);
    }
    const result = tagOf(value.type, { kind: 'variable', name });
    if (result.kind === 'textliteral' && value.ir?.kind === 'variable') return { type: 'text', ir: result };
    return { type: 'text', ir: value.ir ? { kind: 'bind', name, value: value.ir, then: result } : result };
  }

  // Unary + and the global numeric tests use ToNumber. Only explicit Number()
  // accepts a bigint, handled before reaching this conversion.
  function toNumber(value, node, empty = undefined) {
    const { type, ir } = value;
    if (type === 'f64') return value;
    if (type === DYN) return { type: 'f64', ir: { kind: 'dyn', op: 'number', args: [ir] } };
    if (type === 'undefined' || type === 'unit' || type === 'nullunit') {
      const result = numberIr('f64', value.null || type === 'nullunit' ? '0' : 'NaN');
      return { type: 'f64', ir: ir ? { kind: 'bind', name: '__tsr_number' + chainCount++, value: ir, then: result } : result };
    }
    const inner = nullishOf(type);
    const defined = inner ? optionalOf(inner) : definedOf(type);
    if (defined) {
      // T | null | undefined has two layers. The outer empty value is undefined,
      // the inner one null. A single layer uses the declared type to tell them apart.
      const declared = typeAt(node);
      const nullable = empty === 'null' || (!inner && declared.isUnion() && declared.types.some(t => t.flags & ts.TypeFlags.Null));
      const name = '__tsr_number' + chainCount++;
      const then = toNumber({ type: defined, ir: { kind: 'variable', name } }, node, inner ? 'null' : undefined).ir;
      return { type: 'f64', ir: { kind: 'bytefallback', left: { kind: 'optionalchain', input: ir, name, then },
        right: numberIr('f64', nullable ? '0' : 'NaN') } };
    }
    if (type === 'date') return { type: 'f64', ir: { kind: 'datecall', op: 'gettime', args: [ir] } };
    if (['text', 'f64', 'bool', 'optionaltext', 'nullish<text>'].includes(elementOf(type))) {
      return primitiveNumber({ type: 'text', ir: { kind: 'arrayjoin', input: ir,
        separator: { kind: 'textliteral', units: [44] } } }, node);
    }
    return primitiveNumber(objectPrimitive(value, node, 'number') ?? value, node);
  }

  // ToNumber of a value converted to a primitive (a number, string or boolean).
  function primitiveNumber(primitive, node) {
    if (primitive.type === 'f64') return primitive;
    if (primitive.type === 'text') return { type: 'f64', ir: { kind: 'textop', op: 'tonumber', input: primitive.ir, args: [] } };
    if (primitive.type === 'bool') {
      return { type: 'f64', ir: { kind: 'conditional', test: primitive.ir, yes: numberIr('f64', '1'), no: numberIr('f64', '0') } };
    }
    if (unionOf(primitive.type)?.every(t => ['f64', 'text', 'bool', 'date'].includes(t))) {
      return { type: 'f64', ir: { kind: 'union', op: 'number', value: primitive.ir, type: 'f64' } };
    }
    fail(node, 'unsupported numeric conversion of ' + primitive.type);
  }

  // A value tested only for truthiness: ECMAScript ToBoolean of numbers, strings and optional
  // bytes. `&&`, `||` and `!` keep their short-circuit order; the operands' values never escape.
  const TRUE = { kind: 'literal', type: 'bool', value: 'true' };
  const FALSE = { kind: 'literal', type: 'bool', value: 'false' };
  const constantOf = ir => ir?.kind === 'literal' && ir.type === 'bool' ? ir.value === 'true' : undefined;
  // `typeof value === 'number'` and the like: decided by the value's Rust type, or a test of
  // whether an optional is empty.
  // The target assumption for host feature detection: `globalThis` holds the ECMAScript
  // built-ins and the APIs of the host platform layer (src/host.mjs), nothing else. `typeof
  // globalThis` is 'object'; `typeof globalThis.crypto.subtle` is 'object' (a host API);
  // `typeof globalThis.document` (any other global) is 'undefined', as is an optional chain from
  // it (`typeof globalThis.document?.body`).
  // Whether an expression holds a timer id: Node.js's `setTimeout` and `setInterval` return a
  // `Timeout` object (`typeof` is 'object'), where compiled code (and the DOM's typing) has a
  // number. A variable or property counts when any assignment in its file stores a timer in it.
  const timerHolders = new Map();
  function timerHandle(node) {
    node = stripParens(node);
    const isTimerCall = value => {
      value = value && stripAssertions(stripParens(value));
      return Boolean(value) && ts.isCallExpression(value) && ts.isIdentifier(value.expression)
        && ['setTimeout', 'setInterval', 'setImmediate'].includes(value.expression.text)
        && host.isGlobalFunction(value.expression);
    };
    if (isTimerCall(node)) return true;
    if (typeAt(node).getSymbol()?.name === 'Timeout' || typeAt(node).aliasSymbol?.name === 'Timeout') return true;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
    const symbol = checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name);
    if (!symbol?.declarations?.length) return false;
    if (timerHolders.has(symbol)) return timerHolders.get(symbol);
    let found = false;
    const files = new Set(symbol.declarations.map(declaration => declaration.getSourceFile()));
    const visit = child => {
      if (found) return;
      if ((ts.isVariableDeclaration(child) || ts.isPropertyDeclaration(child)) && isTimerCall(child.initializer)
          && checker.getSymbolAtLocation(child.name) === symbol) found = true;
      if (ts.isBinaryExpression(child) && child.operatorToken.kind === K.EqualsToken && isTimerCall(child.right)) {
        const target = stripParens(child.left);
        const named = ts.isPropertyAccessExpression(target) ? target.name : target;
        if (checker.getSymbolAtLocation(named) === symbol) found = true;
      }
      ts.forEachChild(child, visit);
    };
    for (const file of files) if (!file.isDeclarationFile) visit(file);
    timerHolders.set(symbol, found);
    return found;
  }

  function hostTypeof(subject) {
    subject = stripParens(subject);
    if (ts.isMetaProperty(subject) && subject.keywordToken === K.ImportKeyword || namespaceOf(subject)) return 'object';
    if (timerHandle(subject)) {
      const type = typeAt(subject);
      const nullable = type.isUnion() && type.types.some(member => member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void));
      if (nullable) fail(subject, 'typeof of a timer id that may be undefined is unsupported (a Timeout object in Node.js)');
      return 'object';
    }
    // `globalThis` itself has no declaration; a local of that name would have one.
    const isGlobal = node => ts.isIdentifier(node) && node.text === 'globalThis'
      && !checker.getSymbolAtLocation(node)?.declarations?.length;
    if (isGlobal(subject)) return 'object';
    // A host API by its own name (`typeof crypto`, `typeof atob`), or a member of a host object.
    if (ts.isIdentifier(subject) && (builtin(subject) || host.isGlobal(subject))) return host.typeofPath([subject.text]);
    const member = host.memberTypeof(subject);
    if (member) return member;
    const chain = [];
    let current = subject;
    while (ts.isPropertyAccessExpression(current) || ts.isNonNullExpression(current) || ts.isParenthesizedExpression(current)) {
      if (ts.isPropertyAccessExpression(current)) chain.unshift(current);
      current = current.expression;
    }
    // A member of a host global by its own name (`typeof process.cwd`).
    if (chain.length && host.isGlobal(current)) return host.typeofPath([current.text, ...chain.map(link => link.name.text)]);
    if (!chain.length || !isGlobal(current)) return undefined;
    const name = chain[0].name.text;
    if (ECMASCRIPT_GLOBALS.has(name)) return undefined;
    const known = host.typeofPath(chain.map(link => link.name.text));
    if (known || host.typeofPath([name])) return known;
    // Reading a property of the missing global throws unless every later link is optional.
    return chain.slice(1).every(link => link.questionDotToken) ? 'undefined' : undefined;
  }

  // Use the same discriminants for a typeof word and its direct comparison.
  // Bind effectful receivers once before testing nullish and union tags.
  function unionTypeof(value, union, subject, emit) {
    // Different union members can all have typeof "object". Reuse the
    // same literal so choose can collapse identical outcomes.
    const outcomes = new Map();
    const result = tag => {
      if (!outcomes.has(tag)) outcomes.set(tag, emit(tag));
      return outcomes.get(tag);
    };
    const kind = type => type === 'f64' ? 'number' : type === 'bool' ? 'boolean' : type === 'text' ? 'string' : 'object';
    const name = '__tsr_typeof' + chainCount++;
    const input = value.ir.kind === 'variable' ? value.ir : { kind: 'variable', name };
    const choose = (test, yes, no) => yes === no ? yes : yes === TRUE && no === FALSE ? test
      : yes === FALSE && no === TRUE ? { kind: 'unary', op: '!', value: test } : { kind: 'conditional', test, yes, no };
    const held = ir => union.members.slice(0, -1).reduceRight((rest, type) =>
      choose({ kind: 'union', op: 'is', value: ir, type }, result(kind(type)), rest), result(kind(union.members.at(-1))));
    const unwrap = value => ({ kind: 'unwrap', value });
    const absent = { kind: 'isundefined', value: input, negate: false };
    let ir;
    if (nullishOf(value.type)) {
      ir = choose(absent, result('undefined'), choose({ kind: 'nullish', op: 'isnull', value: input },
        result('object'), held(unwrap(unwrap(input)))));
    } else if (definedOf(value.type)) {
      const declared = typeAt(subject);
      const nullable = declared.isUnion() && declared.types.some(part => part.flags & ts.TypeFlags.Null);
      ir = choose(absent, result(nullable ? 'object' : 'undefined'), held(unwrap(input)));
    } else ir = held(input);
    return input === value.ir ? ir : { kind: 'bind', name, value: value.ir, then: ir };
  }

  function typeofTest(node, locals) {
    if (!ts.isBinaryExpression(node)) return undefined;
    const equality = new Map([[K.EqualsEqualsEqualsToken, true], [K.EqualsEqualsToken, true],
      [K.ExclamationEqualsEqualsToken, false], [K.ExclamationEqualsToken, false]]);
    if (!equality.has(node.operatorToken.kind)) return undefined;
    const [operand, literal] = ts.isTypeOfExpression(stripParens(node.left)) ? [stripParens(node.left), stripParens(node.right)]
      : ts.isTypeOfExpression(stripParens(node.right)) ? [stripParens(node.right), stripParens(node.left)] : [];
    if (!operand) return undefined;
    if (!ts.isStringLiteral(literal)) fail(literal, 'typeof must be compared with a string literal');
    const subject = operand.expression;
    const reason = rejectionReason(subject, locals);
    if (reason) return { type: 'bool', ir: { kind: 'binary', op: equality.get(node.operatorToken.kind) ? '===' : '!==',
      left: { kind: 'errorpart', value: reason, part: 'typeof' }, right: expression(literal, locals).ir } };
    const host = hostTypeof(subject);
    if (host) return { type: 'bool', ir: (host === literal.text) === equality.get(node.operatorToken.kind) ? TRUE : FALSE };
    const symbol = ts.isIdentifier(subject) && checker.getSymbolAtLocation(subject);
    const local = symbol && locals.get(symbol);
    const value = local ? { type: local.type, ir: { kind: 'variable', name: local.name } } : expression(subject, locals);
    if (value.thenTags) return { type: 'bool', ir: promises.getterTypeof(value, subject,
      kind => (kind === literal.text) === equality.get(node.operatorToken.kind) ? TRUE : FALSE) };
    if (value.type === DYN) return dynamic.typeofTest(value, literal.text, equality.get(node.operatorToken.kind));
    const union = unionAt(value.type);
    if (union) {
      const equal = equality.get(node.operatorToken.kind);
      return { type: 'bool', ir: unionTypeof(value, union, subject,
        kind => (kind === literal.text) === equal ? TRUE : FALSE) };
    }
    if (nullishOf(value.type)) {
      const kindOf = type => type === 'f64' ? 'number' : type === 'bool' ? 'boolean' : type === 'text' ? 'string'
        : type === 'symbol' ? 'symbol' : fnOf(type) || funcOf(type) ? 'function' : 'object';
      const inner = kindOf(nullishOf(value.type));
      let ir = literal.text === 'undefined' ? { kind: 'isundefined', value: value.ir, negate: false }
        : literal.text === 'object' && inner === 'object' ? { kind: 'isundefined', value: value.ir, negate: true }
          : literal.text === 'object' ? { kind: 'nullish', op: 'isnull', value: value.ir }
            : literal.text === inner ? nullishTest(value, defined => ({ kind: 'isundefined', value: defined.ir, negate: true }))
              : FALSE;
      if (!equality.get(node.operatorToken.kind)) ir = ir === FALSE ? TRUE : { kind: 'unary', op: '!', value: ir };
      return { type: 'bool', ir };
    }
    const defined = definedOf(value.type);
    const kind = type => type === 'unit' || type === 'undefined' && !value.null ? 'undefined'
      : type === 'f64' ? 'number' : type === 'bool' ? 'boolean' : type === 'text' ? 'string'
      : type === 'symbol' ? 'symbol' : fnOf(type) || funcOf(type) ? 'function' : 'object';
    const nullable = local?.nullable ?? Boolean(checker.getTypeAtLocation(subject).flags & ts.TypeFlags.Unknown
      ? false : (checker.getTypeAtLocation(subject).isUnion?.() && checker.getTypeAtLocation(subject).types
        .some(part => part.flags & ts.TypeFlags.Null)));
    const empty = nullable ? 'object' : 'undefined';
    let ir;
    if (!defined) {
      ir = kind(value.type) === literal.text ? TRUE : FALSE;
    } else if (literal.text === empty && kind(defined) === literal.text) {
      ir = TRUE;
    } else if (literal.text === empty) {
      ir = { kind: 'isundefined', value: value.ir, negate: false };
    } else if (kind(defined) === literal.text) {
      ir = { kind: 'isundefined', value: value.ir, negate: true };
    } else {
      ir = FALSE;
    }
    if (!equality.get(node.operatorToken.kind)) {
      ir = constantOf(ir) === undefined ? { kind: 'unary', op: '!', value: ir } : constantOf(ir) ? FALSE : TRUE;
    }
    return { type: 'bool', ir };
  }

  function condition(node, locals) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    // A global the target does not have (see `hostTypeof`) tests false; a host API, true.
    const hosted = hostTypeof(node);
    if (hosted === 'undefined') return { type: 'bool', ir: FALSE };
    if (hosted || host.truthy(node)) return { type: 'bool', ir: TRUE };
    const typeofIr = typeofTest(node, locals);
    if (typeofIr) return typeofIr;
    if (ts.isBinaryExpression(node) && logical.has(node.operatorToken.kind)) {
      const left = condition(node.left, locals);
      // A decided left side: the right side is not evaluated (nor lowered, as TypeScript's
      // narrowing there may describe a type this instance does not have).
      const and = node.operatorToken.kind === K.AmpersandAmpersandToken;
      if (constantOf(left.ir) !== undefined) {
        return constantOf(left.ir) === and ? condition(node.right, locals) : left;
      }
      const right = condition(node.right, locals);
      return { type: 'bool', ir: { kind: 'binary', op: logical.get(node.operatorToken.kind), left: left.ir, right: right.ir } };
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      const operand = condition(node.operand, locals).ir;
      if (constantOf(operand) !== undefined) return { type: 'bool', ir: constantOf(operand) ? FALSE : TRUE };
      return { type: 'bool', ir: { kind: 'unary', op: '!', value: operand } };
    }
    // A pure read of a function value (always truthy) or of a value only ever `undefined` or
    // `null` (always falsy) is a constant.
    if (isPure(node)) {
      // A method of a compiled class always exists (`impl.createDocumentType` as a test).
      if (ts.isPropertyAccessExpression(node) && !q(node) && node.expression.kind !== K.SuperKeyword
          && memberAt(node)?.kind === 'method') return { type: 'bool', ir: TRUE };
      const type = valueType(checker.getTypeAtLocation(node));
      if (type && hasFn(type) && !definedOf(type)) return { type: 'bool', ir: TRUE };
      // Objects (class instances, records and collections) are always truthy.
      if (type && (classOf(type) || recordOf(type) || elementOf(type) || dictOf(type))) return { type: 'bool', ir: TRUE };
      if (type === 'unit' || type === 'nullunit') return { type: 'bool', ir: FALSE };
    }
    const value = expression(node, locals);
    if (value.type === 'bool') return value;
    if (value.type === 'error') return dynamic.truthy({ type: DYN, ir: { kind: 'errorpart', value: value.ir, part: 'data' } });
    if (value.type === DYN) return dynamic.truthy(value);
    if (unionOf(value.type)) return { type: 'bool', ir: { kind: 'union', op: 'truthy', value: value.ir, type: 'bool' } };
    if (unionOf(definedOf(value.type))) {
      const name = '__tsr_chain' + chainCount++;
      return { type: 'bool', ir: { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name,
        then: { kind: 'union', op: 'truthy', value: { kind: 'variable', name }, type: 'bool' } }, right: FALSE } };
    }
    if (nullishOf(value.type)) return { type: 'bool', ir: nullishTest(value, inner => ({ kind: 'truthy', value: inner.ir })) };
    if (definedOf(value.type) === 'bigint') {
      // An optional bigint is truthy when set and not zero.
      const name = '__tsr_chain' + chainCount++;
      return { type: 'bool', ir: { kind: 'bytefallback', left: { kind: 'optionalchain', input: value.ir, name,
        then: { kind: 'truthy', value: { kind: 'variable', name } } }, right: FALSE } };
    }
    if (value.type === 'f64' || value.type === 'text' || value.type === 'bigint' || value.type === 'date' || definedOf(value.type)) {
      return { type: 'bool', ir: { kind: 'truthy', value: value.ir } };
    }
    fail(node, 'condition requires a boolean, number, bigint or string');
  }

  function builtin(identifier) {
    const declarations = checker.getSymbolAtLocation(identifier)?.declarations;
    return declarations?.length && declarations.every(decl => isDefaultLibrary(decl.getSourceFile()));
  }

  function isEncoder(node) {
    node = node && stripParens(node);
    return Boolean(node) && ts.isNewExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'TextEncoder' && builtin(node.expression) && !(node.arguments ?? []).length;
  }

  // `new Uint8Array(length | array | typedArray)`, and likewise Uint32Array and Int32Array.
  // `new DataView(x.buffer, x.byteOffset + offset, length?)` (also `x.byteOffset` alone with a
  // length other than `x.byteLength`, or a plain offset): the Uint8Array binding `x`, the
  // offset added to its byteOffset (`relative`), and the length.
  function dataViewWindow(node) {
    const args = (node.arguments ?? []).map(stripParens);
    if (node.typeArguments || args.length < 2 || args.length > 3 || args.some(ts.isSpreadElement)) return undefined;
    const [buffer, offset, length] = args;
    if (ts.isIdentifier(buffer) && isArrayBuffer(checker.getTypeAtLocation(buffer))) {
      return { bytes: buffer, buffer: true, offset, length };
    }
    if (!ts.isPropertyAccessExpression(buffer) || q(buffer) || buffer.name.text !== 'buffer' || !ts.isIdentifier(buffer.expression)) return undefined;
    const symbol = checker.getSymbolAtLocation(buffer.expression);
    const property = (arg, name) => ts.isPropertyAccessExpression(arg) && !q(arg) && arg.name.text === name
      && ts.isIdentifier(arg.expression) && checker.getSymbolAtLocation(arg.expression) === symbol;
    if (property(offset, 'byteOffset')) {
      if (length && property(length, 'byteLength')) return undefined;
      return { bytes: buffer.expression, relative: true, offset: undefined, length };
    }
    if (ts.isBinaryExpression(offset) && offset.operatorToken.kind === K.PlusToken && property(stripParens(offset.left), 'byteOffset')) {
      return { bytes: buffer.expression, relative: true, offset: offset.right, length };
    }
    return { bytes: buffer.expression, relative: false, offset, length };
  }

  // `x.buffer`: the buffer of a typed array, read only by the DataView idioms.
  function isBufferRead(node) {
    node = stripParens(node);
    return ts.isPropertyAccessExpression(node) && node.name.text === 'buffer';
  }

  // Whether a checked type is the built-in ArrayBuffer.
  function isArrayBuffer(type) {
    return type.symbol?.name === 'ArrayBuffer' && type.symbol.declarations?.every(decl => isDefaultLibrary(decl.getSourceFile()));
  }

  function newTyped(node, locals) {
    const type = `typed<${TYPED_ARRAYS.get(node.expression.text)}>`;
    const args = node.arguments ?? [];
    if (args.length > 1) fail(node, 'typed arrays over a shared buffer (offset and length arguments) are unsupported');
    if (!args.length) return { type, ir: { kind: 'typednew', type, length: { kind: 'literal', type: 'f64', value: '0' } } };
    if (ts.isSpreadElement(args[0])) fail(args[0], 'spread arguments are unsupported');
    if (!isBufferRead(args[0]) && isArrayBuffer(checker.getTypeAtLocation(args[0]))) {
      // A Uint8Array over a whole ArrayBuffer shares its bytes: a borrowed buffer is viewed in
      // place, an owned one is given to the array (a fresh buffer, or a local at its last use).
      if (type !== 'typed<u8>') fail(node, 'only a Uint8Array can view an ArrayBuffer');
      const buffer = expression(args[0], locals);
      if (buffer.type === 'bytes') return buffer;
      if (buffer.type !== 'typed<u8>') fail(args[0], 'expected an ArrayBuffer');
      return owned(buffer, args[0]);
    }
    if (checker.getTypeAtLocation(args[0]).flags & ts.TypeFlags.NumberLike) {
      const length = expression(args[0], locals);
      if (length.type !== 'f64') fail(args[0], 'a typed array length must be a number');
      return { type, ir: { kind: 'typednew', type, length: length.ir } };
    }
    const source = host.copyBuffer(expression(args[0], locals));
    if (source.type !== arrayOf('f64') && !numericTyped(source.type) && source.type !== 'bytes') {
      fail(args[0], 'a typed array is built from a length, a number array or another typed array (a buffer would share memory)');
    }
    return { type, ir: { kind: 'typednew', type, source: source.ir } };
  }

  // A `const view = new DataView(bytes.buffer)` local over an owned Uint8Array: the view has no
  // Rust value of its own; reads and writes go to the bytes it covers (the whole buffer).
  function viewValue(local) {
    return { type: 'dataview', ir: { kind: 'dataview', input: { kind: 'byteview', input: { kind: 'variable', name: local.viewOf.name } } } };
  }

  // The Uint8Array binding `node` is a `const` DataView over (`new DataView(x.buffer, ...)`).
  // A `new DataView(x.buffer, ...)` expression itself names its bytes too.
  function viewBacking(node) {
    node = stripParens(node);
    let init = node;
    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
          || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
      init = stripParens(declaration.initializer);
    }
    if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression) || init.expression.text !== 'DataView') return undefined;
    const first = init.arguments?.[0];
    // `new DataView(buffer)` of an ArrayBuffer binding names its bytes directly.
    const named = first && ts.isIdentifier(first) && init.arguments.length === 1 && isArrayBuffer(checker.getTypeAtLocation(first))
      ? first : first && ts.isPropertyAccessExpression(first) && first.name.text === 'buffer' && ts.isIdentifier(first.expression)
        ? first.expression : undefined;
    if (!named) return undefined;
    // The bytes must stay the same object for as long as the view is used.
    const bytes = checker.getSymbolAtLocation(named)?.valueDeclaration;
    return bytes && (ts.isParameter(bytes) || ts.isVariableDeclaration(bytes) && ts.getCombinedNodeFlags(bytes) & ts.NodeFlags.Const)
      ? named : undefined;
  }

  // A call that changes a typed array in place (`x.set(...)`, `x.fill(...)`): the receiver.
  function typedMutation(node) {
    const filled = host.randomFillTarget(node);
    if (filled) return filled;
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || !['set', 'fill', 'copyWithin', 'reverse', 'sort'].includes(node.expression.name.text)) return undefined;
    const receiver = stripParens(node.expression.expression);
    const name = checker.getTypeAtLocation(receiver).symbol?.name;
    return TYPED_ARRAYS.has(name) ? receiver : undefined;
  }

  // A DataView setter call (`view.setUint32(...)`): the view.
  function viewWrite(node) {
    return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && /^set(Big)?(Uint|Int|Float)(8|16|32|64)$/u.test(node.expression.name.text)
      && checker.getTypeAtLocation(node.expression.expression).symbol?.name === 'DataView'
      ? stripParens(node.expression.expression) : undefined;
  }

  // `await f(...)` of an async function: the call makes a new promise that only this `await`
  // reads, so its value is not shared with anything else.
  function awaitsNewPromise(node) {
    const call = stripAssertions(node.expression);
    if (!ts.isCallExpression(call) || q(call)) return false;
    const declaration = identity(checker.getResolvedSignature(call)?.declaration);
    return Boolean(declaration && ts.isFunctionLike(declaration) && declaration.body
      && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async);
  }

  // The local a statement changes in place (so it is `mut`): push, keyed writes, typed array
  // changes, writes through a DataView over it, and Map or Set changes.
  function changedLocals(node) {
    const found = [];
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['push', 'sort', 'reverse', 'pop', 'splice'].includes(node.expression.name.text) && ts.isIdentifier(node.expression.expression)) {
      found.push(node.expression.expression);
    }
    if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
        && (ts.isElementAccessExpression(node.left) || ts.isPropertyAccessExpression(node.left))
        && ts.isIdentifier(node.left.expression)) {
      found.push(node.left.expression);
    }
    if (ts.isDeleteExpression(node) && ts.isElementAccessExpression(stripParens(node.expression))
        && ts.isIdentifier(stripParens(node.expression).expression)) {
      found.push(stripParens(node.expression).expression);
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
      // `items[i]++`
      let operand = node.operand;
      while (ts.isParenthesizedExpression(operand) || ts.isNonNullExpression(operand)) operand = operand.expression;
      if (ts.isElementAccessExpression(operand) && ts.isIdentifier(stripParens(operand.expression))) {
        found.push(stripParens(operand.expression));
      }
    }
    const typed = typedMutation(node);
    if (typed && ts.isIdentifier(typed)) found.push(typed);
    const view = viewWrite(node);
    if (view) found.push(viewBacking(view) ?? view);
    if (changesMap(node)) found.push(changedMap(node));
    return found.map(item => checker.getSymbolAtLocation(byteAlias(item) ?? item)).filter(Boolean);
  }

  // `const bytes = new Uint8Array(buffer)` of an ArrayBuffer binding: the Uint8Array is the
  // buffer's bytes under another name (writes through either show through the other). The
  // buffer binding, or undefined.
  function byteAlias(node) {
    node = stripParens(node);
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
    const init = stripAssertions(declaration.initializer);
    if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression) || init.expression.text !== 'Uint8Array'
        || init.arguments?.length !== 1 || !ts.isIdentifier(init.arguments[0])
        || !isArrayBuffer(checker.getTypeAtLocation(init.arguments[0]))) return undefined;
    const buffer = checker.getSymbolAtLocation(init.arguments[0])?.valueDeclaration;
    return buffer && (ts.isParameter(buffer) || ts.isVariableDeclaration(buffer) && ts.getCombinedNodeFlags(buffer) & ts.NodeFlags.Const)
      ? init.arguments[0] : undefined;
  }

  // Whether `symbol` (an owned Uint8Array) may change after `position` in the current function.
  // Whether a local is assigned again after `node` runs: later in the function, or anywhere in a
  // loop that contains `node` (the next pass assigns it after `node`).
  function assignedAfter(symbol, node) {
    const loops = [];
    for (let parent = node.parent; parent && parent !== currentFunction; parent = parent.parent) {
      if (ts.isIterationStatement(parent, false)) loops.push(parent);
    }
    let found = false;
    (function scan(child) {
      if (found) return;
      if (ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
          && ts.isIdentifier(stripParens(child.left)) && checker.getSymbolAtLocation(stripParens(child.left)) === symbol
          && (child.pos >= node.end || loops.some(loop => child.pos >= loop.pos && child.end <= loop.end))) {
        found = true;
      }
      ts.forEachChild(child, scan);
    })(currentFunction);
    return found;
  }
  // `const w = o.subarray(a, b)` whose elements the function then changes (`w[i] = v`, `w` lent
  // to a function that changes it): in JavaScript the writes land in `o`. When `o` is an owned
  // typed array local of this function that nothing uses while `w` is live (every later use of
  // `o` comes after `w`'s last use, outside any loop that also uses `w`, and no closure uses
  // either), `w` is a mutable window borrowing `o` (`&mut o[a..b]`), so the writes land in `o`
  // too. `w` itself may only be indexed, measured, windowed or passed to calls. Undefined when
  // the declaration is not such a window; other uses fail at conversion.
  function typedWindow(decl, locals) {
    const init = decl.initializer && stripParens(decl.initializer);
    if (!init || !ts.isIdentifier(decl.name) || !ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression)
        || q(init.expression) || init.expression.name.text !== 'subarray' || !ts.isIdentifier(stripParens(init.expression.expression))) return undefined;
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol || !changedAfter(symbol, decl.end)) return undefined;
    const arrayNode = stripParens(init.expression.expression);
    const arraySymbol = checker.getSymbolAtLocation(arrayNode);
    const array = arraySymbol && locals.get(arraySymbol);
    if (!array || !(array.type === 'typed<u8>' || numericTyped(array.type))) return undefined;
    if (array.parameter || array.loopBorrow || array.viewOf || array.cell || array.lent || array.reassignable
        || symbols.get(canonical(arraySymbol))?.data) {
      fail(decl, 'a window written through must view a typed array local this function owns');
    }
    if (init.arguments.length > 2 || init.arguments.some(ts.isSpreadElement)) fail(init, 'subarray takes at most two numbers');
    const inClosure = node => {
      for (let parent = node.parent; parent && parent !== currentFunction; parent = parent.parent) {
        if (ts.isFunctionLike(parent)) return true;
      }
      return false;
    };
    const windowUses = [];
    const arrayUses = [];
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== decl.name) {
        const target = checker.getSymbolAtLocation(node);
        if (target === symbol) windowUses.push(node);
        else if (target === arraySymbol && node.pos >= decl.end) arrayUses.push(node);
      }
      ts.forEachChild(node, scan);
    })(currentFunction);
    for (const use of windowUses) {
      if (inClosure(use)) fail(use, 'a window written through cannot be used by a closure');
      if (windowUse(use) === 'escape') fail(use, 'a window written through can only be indexed, measured, read or passed to calls (JavaScript would share it)');
    }
    const last = Math.max(decl.end, ...windowUses.map(use => use.end));
    // A borrow cannot be held across a suspension of an async function or a generator.
    (function scan(node) {
      if ((ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isForOfStatement(node) && node.awaitModifier)
          && node.pos >= decl.end && node.pos < last) fail(node, 'a window written through cannot be in use across an await or a yield');
      if (!ts.isFunctionLike(node) || node === currentFunction) ts.forEachChild(node, scan);
    })(currentFunction);
    for (const use of arrayUses) {
      if (inClosure(use)) fail(use, 'a typed array viewed by a window written through cannot be used by a closure');
      if (use.pos < last) fail(use, 'a typed array cannot be used while a window written through it is in use');
      for (let parent = use.parent; parent && parent !== currentFunction; parent = parent.parent) {
        if (ts.isIterationStatement(parent, false) && windowUses.some(w => w.pos >= parent.pos && w.end <= parent.end)
            && !(decl.pos >= parent.pos && decl.end <= parent.end)) {
          fail(use, 'a typed array cannot be used in a loop that also uses a window written through it');
        }
      }
    }
    if (windowUses.some(use => use.pos < decl.end) ) fail(decl, 'a window cannot be used before its declaration');
    const args = init.arguments.map(arg => expression(arg, locals));
    if (args.some(arg => arg.type !== 'f64')) fail(init, 'subarray takes at most two numbers');
    const local = bindLocal(decl.name, { type: array.type, mutable: true, window: array }, locals);
    return [{ kind: 'let', name: local.name, type: array.type, mutable: true,
      value: { kind: 'typedwindow', name: array.name, args: args.map(arg => arg.ir) } }];
  }

  function changedAfter(symbol, position) {
    let found = false;
    (function scan(node) {
      if (found) return;
      if (node.pos >= position) {
        if (changedLocals(node).includes(symbol)) found = true;
        if (ts.isCallExpression(node)) {
          const mutated = changedArguments(node);
          node.arguments.forEach((argument, index) => {
            if (mutated.has(index) && ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument) === symbol) found = true;
          });
        }
      }
      ts.forEachChild(node, scan);
    })(currentFunction);
    return found;
  }

  // Streaming, escaping and aliased module decoders need one shared object. Keep
  // the smaller one-shot helpers for ordinary literal decoders.
  function decoderNeedsValue(declaration) {
    indexIdentifiers();
    const symbol = checker.getSymbolAtLocation(declaration.name);
    return (identifiersByName.get(declaration.name.text) ?? []).some(use => {
      const member = use.parent;
      // In { decoder } the identifier denotes the property, not its initializer.
      const value = ts.isShorthandPropertyAssignment(member)
        ? checker.getShorthandAssignmentValueSymbol(member) : checker.getSymbolAtLocation(use);
      if (use === declaration.name || value !== symbol) return false;
      if (!ts.isPropertyAccessExpression(member) || member.expression !== use) return true;
      if (['encoding', 'fatal', 'ignoreBOM'].includes(member.name.text)) return false;
      const call = member.parent;
      return member.name.text !== 'decode' || !ts.isCallExpression(call) || call.expression !== member
        || call.arguments.length !== 1 || isUndefined(stripAssertions(call.arguments[0]));
    });
  }

  // A decoder configured at compile time: a module binding of one, or `new TextDecoder(...)`
  // with a literal label and literal options.
  function staticDecoder(node) {
    node = stripParens(node);
    if (isDecoder(node)) return decoderConfig(node);
    return ts.isIdentifier(node) ? decoders.get(checker.getSymbolAtLocation(node)) : undefined;
  }

  function isDecoder(node) {
    return node && ts.isNewExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'TextDecoder';
  }

  function decoderConfig(ctor) {
    const decls = checker.getSymbolAtLocation(ctor.expression)?.declarations;
    if (!decls?.length || !decls.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
      fail(ctor, 'expected the built-in TextDecoder');
    }
    const args = ctor.arguments ?? [];
    if (ctor.typeArguments || args.length > 2) fail(ctor, 'unsupported TextDecoder constructor arguments');
    // Parentheses and type assertions do not affect literal constructor arguments.
    // Only the global undefined selects a default, never a shadowing binding.
    const argument = node => {
      if (!node) return undefined;
      const value = stripAssertions(node);
      return ts.isIdentifier(value) && isUndefined(value) ? undefined : value;
    };
    const label = argument(args[0]);
    // A label computed at run time makes a host decoder value (src/host.mjs).
    if (label !== undefined && !ts.isStringLiteralLike(label)) return undefined;
    const resolved = label === undefined ? { utf: 'utf-8' } : host.literalEncoding(label, label.text);
    const encoding = resolved.utf ? decoderLabels.get(resolved.utf) : 'single';
    const options = argument(args[1]);
    let keepBom = false;
    let fatal = false;
    if (options) {
      if (!ts.isObjectLiteralExpression(options)) return undefined;
      const seen = new Set();
      for (const option of options.properties) {
        if (!ts.isPropertyAssignment(option) || !(ts.isIdentifier(option.name) || ts.isStringLiteral(option.name))
            || ![K.TrueKeyword, K.FalseKeyword].includes(stripAssertions(option.initializer).kind)) {
          return undefined;
        }
        const key = option.name.text;
        if (!['fatal', 'ignoreBOM'].includes(key) || seen.has(key)) fail(option, 'unsupported or repeated TextDecoder option');
        seen.add(key);
        const enabled = stripAssertions(option.initializer).kind === K.TrueKeyword;
        if (key === 'fatal') fatal = enabled;
        if (key === 'ignoreBOM') keepBom = enabled;
      }
    }
    const config = encoding === 'single' ? { single: resolved.single, fatal } : { encoding, keep_bom: keepBom, fatal };
    decoderFacts.set(config, { encoding: resolved.utf ?? resolved.name, fatal, ignoreBOM: keepBom });
    return config;
  }

  // A destructuring pattern (object or array, nested) bound to a value: one local per name. A
  // non-local value is held in a hidden local first, so it is evaluated once.
  function destructure(pattern, expr, mutable, locals) {
    if (ts.isObjectBindingPattern(pattern)) {
      if (recordOf(expr.type) && !tupleOf(expr.type)) return objectPattern(pattern, expr, mutable, locals);
      fail(pattern, 'object destructuring requires a record value');
    }
    if (tupleOf(expr.type)) return tuplePattern(pattern, expr, mutable, locals);
    if (elementOf(expr.type)) return arrayPattern({ name: pattern }, expr, mutable, locals);
    if (expr.type === 'match' && !mutable) return matchPattern(pattern, expr, locals);
    fail(pattern, 'array destructuring requires an array or tuple value');
  }
  // One target of a pattern: a name (a local of its checked type) or a nested pattern.
  function bindTarget(target, value, mutable, locals) {
    if (!ts.isIdentifier(target)) {
      if (value.ir.kind !== 'variable') {
        const name = '__tsr_part' + forOfEntries++;
        locals.set(Symbol(name), { name, type: value.type, mutable: false });
        return [{ kind: 'let', name, type: value.type, mutable: false, value: value.ir },
          ...destructure(target, { type: value.type, ir: { kind: 'variable', name } }, mutable, locals)];
      }
      return destructure(target, value, mutable, locals);
    }
    let declared = valueType(checker.getTypeAtLocation(target));
    if (!declared) fail(target, 'unsupported destructured binding type: ' + typeName(checker.getTypeAtLocation(target)));
    // A defaulted parameter of a function type whose parameter is optional is declared
    // `T | undefined`, yet the default leaves it a `T`, as the body reads it.
    if (ts.isParameter(target.parent) && target.parent.initializer && definedOf(declared) === value.type) declared = value.type;
    // A destructured parameter is a local that the body may assign.
    const changes = mutable ?? assignedIn(checker.getSymbolAtLocation(target), currentFunction);
    const local = bindLocal(target, { type: declared, mutable: changes }, locals);
    return [{ kind: 'let', name: local.name, type: declared, mutable: changes, value: coerce(value, declared, target) }];
  }
  // Whether code under `root` assigns the local `symbol` (`x = v`, `x += v`, `x++`).
  function assignedIn(symbol, root) {
    let assigned = false;
    (function scan(node) {
      if (assigned) return;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && ts.isIdentifier(stripParens(node.left))
          && checker.getSymbolAtLocation(stripParens(node.left)) === symbol) assigned = true;
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) && ts.isIdentifier(stripParens(node.operand))
          && checker.getSymbolAtLocation(stripParens(node.operand)) === symbol) assigned = true;
      ts.forEachChild(node, scan);
    })(root);
    return assigned;
  }
  // A pattern element's default (`{ a = 1 }`, `[x = 0]`) applies when the value is undefined
  // (not when it is null), evaluated only then.
  function elementDefault(item, value, locals) {
    if (!item.initializer) return value;
    const inner = nullishOf(value.type) ? undefined : definedOf(value.type);
    if (nullishOf(value.type)) {
      // `T | null | undefined`: only undefined takes the default; null stays.
      const kept = optionalOf(nullishOf(value.type));
      const fallback = coerce(expression(item.initializer, locals), kept, item.initializer);
      return { type: kept, ir: { kind: 'bytefallback', left: value.ir, right: fallback } };
    }
    // A value that is never undefined never takes the default (JavaScript does not evaluate it).
    if (!inner) return value;
    const fallback = coerce(expression(item.initializer, locals), inner, item.initializer);
    return { type: inner, ir: { kind: 'bytefallback', left: value.ir, right: fallback } };
  }

  // `const [a, b] = pair` of a tuple record: each name reads its field (nested patterns and
  // defaults of optional elements too).
  function tuplePattern(pattern, expr, mutable, locals) {
    const fields = tupleOf(expr.type);
    const statements = [];
    let source = expr.ir;
    if (source.kind !== 'variable') {
      const name = '__tsr_tuple' + forOfEntries++;
      statements.push({ kind: 'let', name, type: expr.type, mutable: false, value: expr.ir });
      locals.set(Symbol(name), { name, type: expr.type, mutable: false });
      source = { kind: 'variable', name };
    }
    pattern.elements.forEach((item, position) => {
      if (ts.isOmittedExpression(item)) return;
      if (item.dotDotDotToken || !fields[position]) fail(item, 'tuple destructuring supports names, nested patterns and defaults, without rest');
      const read = { type: fields[position].type, ir: { kind: 'field', input: source, name: fields[position].name } };
      statements.push(...bindTarget(item.name, elementDefault(item, read, locals), mutable, locals));
    });
    return statements;
  }

  // `const { a, b: c, d = 1, e: { f } } = record`: one local per field, read from the record
  // (held in a temporary unless it is a local). Collection fields, which JavaScript shares, are
  // copied only where no one can change them.
  function objectPattern(pattern, expr, mutable, locals) {
    const fields = recordFields(expr.type);
    const statements = [];
    let source = expr.ir;
    if (source.kind !== 'variable') {
      const name = '__tsr_record' + forOfEntries++;
      statements.push({ kind: 'let', name, type: expr.type, mutable: false, value: expr.ir });
      locals.set(Symbol(name), { name, type: expr.type, mutable: false });
      source = { kind: 'variable', name };
    }
    for (const item of pattern.elements) {
      const key = item.propertyName ?? item.name;
      if (item.dotDotDotToken) {
        // `{ a, ...rest }`: a new record of the other fields (a shallow copy, as JavaScript's).
        if (!ts.isIdentifier(item.name)) fail(item, 'object rest must be a name');
        const restType = ownedType(checker.getTypeAtLocation(item.name));
        const restFields = restType && recordFields(restType);
        if (!restFields || tupleOf(restType)) fail(item, 'object rest needs a record type: ' + typeName(checker.getTypeAtLocation(item.name)));
        orderFacts(recordOf(restType)).includes.add(recordOf(expr.type));
        // Of an object whose fields change, the rest is a new object holding the fields' values
        // now; exact while those values are numbers, strings, booleans or bigints (JavaScript
        // would share an array, object or function field with it).
        const plain = type => ['f64', 'text', 'bool', 'bigint'].includes(definedOf(type) ?? nullishOf(type) ?? type);
        if ((sharedRecordOf(expr.type) || sharedRecordOf(restType)) && !restFields.every(field => plain(field.type))) {
          fail(item, 'object rest of an object whose fields change is unsupported where a rest field holds an array, object or function (JavaScript shares it)');
        }
        const values = restFields.map(target => {
          const field = fields.find(candidate => candidate.name === target.name) ?? fail(item, 'unknown record field ' + target.name);
          if (mayBeUndefined(target.type)) notePresence(presenceKey(restType, target.name),
            { facts: [], edges: [presenceKey(expr.type, field.name)] });
          return coerce({ type: field.type, ir: recordRead(field, source) }, target.type, item);
        });
        const changes = mutable ?? assignedIn(checker.getSymbolAtLocation(item.name), currentFunction);
        const local = bindLocal(item.name, { type: restType, mutable: changes }, locals);
        statements.push({ kind: 'let', name: local.name, type: restType, mutable: changes,
          value: recordLiteral(restType, values, key => ownField(expr.type, fields.find(field => field.name === key), source)) });
        continue;
      }
      const keyText = ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
      if (keyText === undefined) fail(item, 'record destructuring needs a plain property name');
      const field = fields.find(candidate => candidate.name === keyText);
      if (!field) fail(item, 'unknown record field ' + keyText);
      const read = recordRead(field, source);
      if (sharedRecordOf(expr.type) && (isCollection(definedOf(field.type) ?? field.type) || hasFn(field.type))) {
        const member = sharedRecords.get(sharedRecordOf(expr.type)).members.get(field.name);
        const symbol = checker.getSymbolAtLocation(item.name);
        if (mutable || hasFn(field.type) || !member || pushedArrays.has(symbol) || !stableFieldCopy(item, symbol, member)) {
          fail(item, 'destructuring a collection field of an object whose fields change is unsupported (JavaScript shares it); read the field');
        }
        // A const binding that nothing changes, read while nothing can change the field: a copy
        // reads what the shared collection holds. It cannot be stored or returned.
        fieldCopies.add(symbol);
        const local = bindLocal(item.name, { type: field.type, mutable: false, loopBorrow: true }, locals);
        statements.push({ kind: 'let', name: local.name, type: local.type, mutable: false,
          value: { kind: 'load', target: { kind: 'field', object: source, field: member.ir } } });
        continue;
      }
      if (!ts.isIdentifier(item.name) || item.initializer) {
        if (!ts.isIdentifier(item.name) && (elementOf(field.type) || numericTyped(field.type))) {
          // A nested pattern of an array field reads elements of a copy, which nothing can change.
          const copy = elementOf(field.type) ? { kind: 'arrayconcat', type: field.type, parts: [read] }
            : { kind: 'typednew', type: field.type, source: read };
          statements.push(...bindTarget(item.name, { type: field.type, ir: copy }, mutable, locals));
          continue;
        }
        if (isCollection(definedOf(field.type) ?? field.type) && ts.isIdentifier(item.name)) {
          fail(item, 'a default for a collection field is unsupported (JavaScript shares the collection with the record); read the field');
        }
        statements.push(...bindTarget(item.name, elementDefault(item, { type: field.type, ir: read }, locals), mutable, locals));
        continue;
      }
      const changes = mutable ?? assignedIn(checker.getSymbolAtLocation(item.name), currentFunction);
      const copy = !changes && !sharedRecordOf(expr.type) && (elementOf(field.type) ? { kind: 'arrayconcat', type: field.type, parts: [read] }
        : numericTyped(field.type) ? { kind: 'typednew', type: field.type, source: read } : undefined);
      if (copy) {
        // An array or typed array of the record: neither the record nor this const local can
        // change it, so a copy is indistinguishable from the shared value.
        const symbol = checker.getSymbolAtLocation(item.name);
        if (pushedArrays.has(symbol)) fail(item, 'an array read from a record cannot change (JavaScript would change the record\'s array); copy it explicitly');
        loopBorrowed.add(symbol);
        const local = bindLocal(item.name, { type: field.type, mutable: false, loopBorrow: true }, locals);
        statements.push({ kind: 'let', name: local.name, type: local.type, mutable: false, value: copy });
        continue;
      }
      if (isCollection(definedOf(field.type) ?? field.type) || hasFn(field.type)) {
        fail(item, 'destructuring a collection field is unsupported (JavaScript shares it with the record); read the field');
      }
      const local = bindLocal(item.name, { type: field.type, mutable: changes }, locals);
      statements.push({ kind: 'let', name: local.name, type: local.type, mutable: changes,
        value: read });
    }
    return statements;
  }

  // Whether a copy of an object's collection field bound to `symbol` (declared at `item`) reads
  // what the field holds for as long as the binding is in scope: nothing in its scope (the
  // `for...of` or the block declaring it, and whatever they call) changes that field in place,
  // and no closure there can read the binding later.
  function stableFieldCopy(item, symbol, member) {
    let scope = item;
    while (scope && !ts.isBlock(scope) && !ts.isSourceFile(scope)
      && !(ts.isForOfStatement(scope) || ts.isForStatement(scope) || ts.isForInStatement(scope))) scope = scope.parent;
    if (!scope || ts.isSourceFile(scope)) return false;
    // What runs while the binding exists: a loop's body (the iterated value is read before), or
    // the statements of the block after the declaration.
    let live = ts.isForOfStatement(scope) || ts.isForInStatement(scope) ? [scope.statement]
      : ts.isBlock(scope) ? scope.statements.filter(statement => statement.pos >= item.end) : [scope];
    if (ts.isBlock(scope)) {
      // Statements run in order: a change after the binding's last use cannot reach the copy.
      const uses = statement => {
        let found = false;
        (function scan(node) {
          if (found) return;
          if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) found = true;
          else ts.forEachChild(node, scan);
        })(statement);
        return found;
      };
      let last = -1;
      live.forEach((statement, index) => { if (uses(statement)) last = index; });
      live = live.slice(0, last + 1);
    }
    let captured = false;
    const into = { direct: new Set(), callees: new Set() };
    for (const root of live) {
      (function scan(node, nested) {
        if (nested && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) captured = true;
        ts.forEachChild(node, child => scan(child, nested || ts.isFunctionLike(node)));
      })(root, false);
      scanEffects(root, into);
    }
    if (captured) return false;
    const effects = effectsOf(into);
    return !effects.has(member) && !effects.has(ALL_FIELDS);
  }

  // `const [a, , b = x, ...rest] = items`: element reads (undefined past the end, as the
  // binding's type says), defaults, nested patterns and a sliced rest. A non-local array is held
  // in a hidden local first.
  function arrayPattern(decl, expr, mutable, locals) {
    const statements = [];
    let source = expr.ir;
    // A side-effect-free read (`pairs[i]!`, `a.b`) is read again for each element.
    const reread = node => {
      node = stripParens(node);
      if (ts.isNonNullExpression(node)) return reread(node.expression);
      if (ts.isElementAccessExpression(node) && !q(node)) return reread(node.expression) && isPure(node.argumentExpression);
      return isPure(node);
    };
    const local = source.kind === 'variable';
    if (!(local || decl.initializer && (ts.isIdentifier(decl.initializer)
        || reread(decl.initializer) && ['unwrap', 'field', 'variable'].includes(expr.ir.kind)))) {
      const name = '__tsr_items' + forOfEntries++;
      // The array is only read for its elements, at once (defaults that could run code aside): a
      // copy of an array another value holds (`d[k] ?? [0, 0]`) reads the same.
      const value = elementOf(expr.type) && decl.name.elements.every(item => ts.isOmittedExpression(item)
        || !item.initializer || isPure(item.initializer)) && !['arrayliteral', 'call', 'arraycallback', 'arrayslice', 'arrayconcat', 'move']
        .includes(expr.ir.kind) ? { kind: 'arrayconcat', type: expr.type, parts: [expr.ir] } : expr.ir;
      statements.push({ kind: 'let', name, type: expr.type, mutable: false, value });
      source = { kind: 'variable', name };
      locals.set(Symbol(name), { name, type: expr.type, mutable: false });
    }
    const index = value => ({ kind: 'literal', type: 'f64', value: String(value) });
    decl.name.elements.forEach((item, position) => {
      if (ts.isOmittedExpression(item)) return;
      if (item.propertyName) fail(item, 'unsupported array binding element');
      if (item.dotDotDotToken) {
        statements.push(...bindTarget(item.name, { type: expr.type, ir: { kind: 'arrayslice', input: source, start: index(position) } },
          mutable, locals));
        return;
      }
      let value = { kind: 'arrayat', input: source, index: index(position) };
      if (elementRead(expr.type) === elementOf(expr.type)) fail(item, 'destructuring optional elements is unsupported');
      const element = elementOf(expr.type);
      const optional = optionalOf(element);
      if (item.initializer) {
        // Past the end the element is undefined and takes the default.
        const fallback = coerce(expression(item.initializer, locals), element, item.initializer);
        statements.push(...bindTarget(item.name, { type: element, ir: { kind: 'bytefallback', left: value, right: fallback } }, mutable, locals));
        return;
      }
      const target = ts.isIdentifier(item.name) ? item.name : undefined;
      const declared = target ? valueType(checker.getTypeAtLocation(target)) : element;
      if (!declared) fail(item, 'unsupported destructured binding type');
      if (declared === element) {
        // Only a required tuple element is always there (with noUncheckedIndexedAccess on, the
        // checker types nothing else as defined). With it off the
        // checker types any array element as defined, but the array may be shorter, and then
        // JavaScript reads `undefined`.
        const whole = checker.getNonNullableType(checker.getTypeAtLocation(decl.name));
        if (!target) {
          // A nested pattern of a missing element would throw a TypeError in JavaScript.
          fail(item, 'a nested pattern of an array element needs a default value (the element may be missing)');
        }
        if (!optionsAt(item).noUncheckedIndexedAccess && !(checker.isTupleType(whole) && position < whole.target.minLength)) {
          fail(item, 'destructured array element may be missing (JavaScript then reads undefined), but its checked type '
            + typeName(checker.getTypeAtLocation(item.name)) + ' excludes undefined (noUncheckedIndexedAccess is off); give it a default value or check the length');
        }
        value = { kind: 'unwrap', value };
      } else if (declared !== optional) {
        fail(item, 'destructured binding type does not match the array element');
      }
      const changes = mutable ?? assignedIn(checker.getSymbolAtLocation(target), currentFunction);
      const bound = bindLocal(target, { type: declared, mutable: changes }, locals);
      statements.push({ kind: 'let', name: bound.name, type: bound.type, mutable: changes, value });
    });
    return statements;
  }

  // `const [all, first, second] = match` (also a `for...of` binding over `matchAll`): each name is
  // the read `match[i]`, from a match evaluated once. The whole match is always a string; a
  // capture is `undefined` when its group did not take part, so it needs a type that admits it.
  function matchPattern(pattern, expr, locals) {
    const statements = [];
    let source = expr.ir;
    if (source.kind !== 'variable') {
      const name = '__tsr_match' + locals.size;
      statements.push({ kind: 'let', name, type: expr.type, mutable: false, value: expr.ir });
      source = { kind: 'variable', name };
      locals.set(Symbol(name), { name, type: expr.type, mutable: false });
    }
    pattern.elements.forEach((item, index) => {
      if (ts.isOmittedExpression(item)) return;
      if (!ts.isIdentifier(item.name) || item.propertyName || item.dotDotDotToken || item.initializer) {
        fail(item, 'destructuring a regular expression match supports plain names only');
      }
      const declared = valueType(checker.getTypeAtLocation(item.name));
      const read = { kind: 'matchget', input: source, index };
      if (!(declared === 'optionaltext' || declared === 'text' && index === 0)) {
        fail(item, 'a destructured capture group may be undefined, but its checked type '
          + typeName(checker.getTypeAtLocation(item.name)) + ' excludes undefined (noUncheckedIndexedAccess is off)');
      }
      const local = bindLocal(item.name, { type: declared, mutable: false }, locals);
      statements.push({ kind: 'let', name: local.name, type: declared, mutable: false,
        value: declared === 'text' ? { kind: 'unwrap', value: read } : read });
    });
    return statements;
  }

  function declarationsIr(list, locals) {
    const scope = list.flags & ts.NodeFlags.BlockScoped;
    if (scope !== ts.NodeFlags.Const && scope !== ts.NodeFlags.Let) fail(list, 'only const or let local declarations are supported');
    const mutable = scope === ts.NodeFlags.Let;
    return list.declarations.flatMap(decl => {
      if (importGroups.has(decl)) {
        // Launch each import in source order. Promise.all registers a reaction on
        // every input, even if several positions reference the same promise.
        const items = decl.initializer.expression.arguments[0].elements.map(item => {
          const input = stripParens(item);
          if (!dynamicImports.has(input) && !storedImports.has(input)) fail(item, 'an import group needs only import promises');
          return expression(item, locals).ir;
        });
        const input = { kind: 'arrayliteral', type: 'array<promise<void>>', items };
        const value = { kind: 'promisecombine', op: 'all', type: 'promise<array<unit>>', input };
        return [{ kind: 'expr', value: { kind: 'await', value, fresh: true } }];
      }
      if (!mutable && namespaceAlias(decl)) return [];
      if (!mutable && promises.defineThenable(decl)) return [];
      const capability = !mutable && promises.withResolvers(decl, locals);
      if (capability) return capability;
      const imported = decl.initializer && awaitedImport(decl.initializer);
      const module = !mutable && decl.initializer && ts.isObjectBindingPattern(decl.name) && namespaceOf(decl.initializer);
      if (imported || module) {
        // `const m = await import('...')` or `const { a } = await import('...')`: the names
        // are the module's bindings (see `dynamicUse` in src/modules.mjs).
        const statements = imported ? [{ kind: 'expr', value: expression(decl.initializer, locals).ir }] : [];
        if (ts.isObjectBindingPattern(decl.name)) {
          for (const element of decl.name.elements) {
            const symbol = checker.getSymbolAtLocation(element.name);
            if (module) {
              const key = element.propertyName ?? element.name;
              if (!ts.isIdentifier(element.name) || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))
                  || element.initializer || element.dotDotDotToken) fail(element, 'namespace destructuring needs plain names');
              const target = canonical(checker.getExportsOfModule(module).find(item => item.name === key.text));
              if (!target) fail(element, 'unresolved namespace property ' + key.text);
              if (target.declarations?.some(ts.isSourceFile)) namespaceAliases.set(symbol, target);
              else dynamicAliases.set(symbol, symbols.get(target)?.state ? { snapshot: target } : target);
            }
            const alias = dynamicAliases.get(symbol);
            if (!alias?.snapshot) continue;
            const binding = symbols.get(alias.snapshot);
            if (!binding?.state || isCollection(binding.type)) fail(element, 'a mutable collection export must be read through the namespace');
            const value = stateRead(element.name, binding);
            const local = bindLocal(element.name, { type: value.type, mutable: false }, locals);
            statements.push({ kind: 'let', name: local.name, type: value.type, mutable: false, value: value.ir });
          }
        }
        return statements;
      }
      // `const b = (o.f ??= v)`: the assignment, then the declaration reading the field.
      const settled = decl.initializer ? settleLogical(decl.initializer, locals) : [];
      if (settled.length) return [...settled, ...declarationsIr({ ...list, flags: list.flags, declarations: [decl] }, locals)];
      if (!decl.initializer && mutable && ts.isIdentifier(decl.name)) {
        // `let x: T;`: TypeScript proves `x` is assigned before any read unless `T` admits
        // `undefined`, in which case it starts as `undefined` (also an optional collection, as
        // `let pair: [number, number] | undefined = undefined` would).
        const checked = checker.getTypeAtLocation(decl.name);
        const type = valueType(checked);
        // `let list: Uint16Array;` of an array, typed array, dictionary, Map or Set: TypeScript
        // proves an assignment comes before every read, and each assignment gives the local a new
        // value whole (see collectionAssignment).
        if (type && isCollection(type) && !definedOf(type) && type !== 'bytes' && !isCell(checker.getSymbolAtLocation(decl.name))) {
          const local = bindLocal(decl.name, { type, mutable: true, reassignable: true }, locals);
          return [{ kind: 'declare', name: local.name, type }];
        }
        if (!type || isCollection(type) || hasFn(type) || type === 'bytes' || type === 'dataview') {
          fail(decl, 'a local without an initializer must have a supported value type: ' + typeName(checked));
        }
        // `let x!: T` of a number, string or boolean in a lowered JavaScript package: assigned
        // before every read (the package lowering proved it), so it starts with a placeholder no
        // read observes. (Written in TypeScript, the assertion is not trusted.)
        const placeholder = decl.exclamationToken && originOf(decl.getSourceFile(), decl.getStart()) && { f64: { kind: 'literal', type: 'f64', value: '0' },
          text: { kind: 'textliteral', units: [] }, bool: { kind: 'literal', type: 'bool', value: 'false' } }[type];
        if (isCell(checker.getSymbolAtLocation(decl.name)) && placeholder && cellable(type)) {
          const local = bindLocal(decl.name, { type, mutable: false, cell: true }, locals);
          return [{ kind: 'let', name: local.name, type: `cell<${type}>`, mutable: false, value: { kind: 'cellnew', value: placeholder } }];
        }
        if (placeholder) {
          const local = bindLocal(decl.name, { type, mutable: true }, locals);
          return [{ kind: 'let', name: local.name, type, mutable: true, value: placeholder, placeholder: true }];
        }
        if (isCell(checker.getSymbolAtLocation(decl.name))) {
          if (!definedOf(type) || !cellable(type)) fail(decl, 'a local shared with a closure needs an initial value and a plain type');
          const local = bindLocal(decl.name, { type, mutable: false, cell: true }, locals);
          return [{ kind: 'let', name: local.name, type: `cell<${type}>`, mutable: false,
            value: { kind: 'cellnew', value: { kind: 'undefined', type } } }];
        }
        if (definedOf(type)) {
          const changes = reassigned(decl.name);
          const local = bindLocal(decl.name, { type, mutable: changes }, locals);
          return [{ kind: 'let', name: local.name, type, mutable: changes, value: { kind: 'undefined', type } }];
        }
        const local = bindLocal(decl.name, { type, mutable: true }, locals);
        if (mayBeEmpty(checked)) fail(decl, 'a local without an initializer must have a supported value type: ' + typeName(checked));
        return [{ kind: 'declare', name: local.name, type }];
      }
      if (!decl.initializer) fail(decl, 'local must have an initializer');
      const stored = stripParens(decl.initializer);
      if (ts.isIdentifier(decl.name) && ts.isBinaryExpression(stored) && stored.operatorToken.kind === K.EqualsToken
          && ts.isPropertyAccessExpression(stored.left) && !q(stored.left) && memberAt(stored.left, true)?.kind === 'field'
          && (ts.isIdentifier(stripParens(stored.left.expression)) || stripParens(stored.left.expression).kind === K.ThisKeyword)) {
        // `const a = (o.f = v)`: the value of an assignment is the value assigned. The receiver
        // is a name, so evaluating it after `v` changes nothing.
        const value = owned(expression(stored.right, locals), stored.right);
        const temp = '__tsr_assigned_' + (++assignedCount);
        locals.set(Symbol(temp), { name: temp, type: value.type, mutable: false });
        const read = { type: value.type, ir: { kind: 'variable', name: temp } };
        const declared = valueType(checker.getTypeAtLocation(decl.name));
        if (!declared) fail(decl, 'unsupported local type: ' + typeName(checker.getTypeAtLocation(decl.name)));
        const local = bindLocal(decl.name, { type: declared, mutable }, locals);
        return [{ kind: 'let', name: temp, type: value.type, mutable: false, value: value.ir },
          ...assignMember(stored.left, memberAt(stored.left), '=', read, stored.right, locals),
          { kind: 'let', name: local.name, type: declared, mutable, value: coerce(owned(read, stored.right), declared, decl) }];
      }
      if (!mutable && ts.isIdentifier(decl.name) && (isRegexLiteral(stripAssertions(decl.initializer))
          && !regexNeedsValue(decl) || isRegexChoice(decl.initializer))) {
        return [];
      }
      const initializer = stripParens(decl.initializer);
      if (ts.isIdentifier(decl.name) && (isFunctionValue(initializer))) {
        if (mutable) fail(decl, 'a local holding a function must be const');
        return localClosure(decl.name, initializer, locals);
      }
      if (!mutable && ts.isIdentifier(decl.name) && isEncoder(decl.initializer)) {
        encoders.add(checker.getSymbolAtLocation(decl.name));
        return [];
      }
      const backing = ts.isIdentifier(decl.name) && viewBacking(decl.name);
      if (backing && !mutable) {
        const backingLocal = locals.get(checker.getSymbolAtLocation(backing));
        if (backingLocal && (backingLocal.type === 'typed<u8>' || backingLocal.type === 'typed<view>') && !backingLocal.viewOf) {
          // Validate the constructor (it reads the whole buffer of the owned bytes).
          const view = expression(decl.initializer, locals);
          if (view.type !== 'dataview') fail(decl, 'unsupported DataView');
          // A window of the bytes is a borrowed view below (it cannot write).
          if (view.ir.input?.kind !== 'bytewindow') {
            bindLocal(decl.name, { type: 'dataview', mutable: false, viewOf: backingLocal }, locals);
            return [];
          }
        }
      }
      const aliased = !mutable && ts.isIdentifier(decl.name) && byteAlias(decl.name);
      if (aliased) {
        const target = locals.get(checker.getSymbolAtLocation(aliased));
        if (target && (target.type === 'typed<u8>' || target.type === 'bytes') && !target.viewOf) {
          // The buffer's bytes under another name: both names are the one Rust local.
          const symbol = checker.getSymbolAtLocation(decl.name);
          aliases.add(symbol);
          locals.set(symbol, target);
          return [];
        }
      }
      if (!mutable && ts.isIdentifier(decl.name) && ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression)
          && initializer.expression.text === 'DataView' && builtin(initializer.expression) && initializer.arguments?.length === 1
          && ts.isNewExpression(stripParens(initializer.arguments[0]))
          && isArrayBuffer(checker.getTypeAtLocation(initializer.arguments[0]))) {
        // `const view = new DataView(new ArrayBuffer(n))`: the view is the only reference to a
        // fresh buffer, so it owns the bytes.
        const buffer = expression(initializer.arguments[0], locals);
        if (buffer.type !== 'typed<u8>') fail(initializer.arguments[0], 'expected an ArrayBuffer');
        const written = pushedArrays.has(checker.getSymbolAtLocation(decl.name));
        const binding = bindLocal(decl.name, { type: 'typed<view>', mutable: written }, locals);
        return [{ kind: 'let', name: binding.name, type: 'typed<view>', mutable: written, value: { kind: 'bufferview', input: buffer.ir } }];
      }
      const window = typedWindow(decl, locals);
      if (window) return window;
      if (!reasonBindings.has(decl) && literalReason(decl)) {
        reasonBindings.add(decl);
        if (!dataReasons) throw DATA_REASONS;
      }
      let expr = reasonBindings.has(decl) ? dynamic.dataReason(stripParens(decl.initializer), locals) : expression(decl.initializer, locals);
      if (ts.isArrayBindingPattern(decl.name) && elementOf(expr.type)) return arrayPattern(decl, expr, mutable, locals);
      if (ts.isArrayBindingPattern(decl.name) && tupleOf(expr.type)) return tuplePattern(decl.name, expr, mutable, locals);
      if (ts.isArrayBindingPattern(decl.name) && expr.type === 'match' && !mutable) return matchPattern(decl.name, expr, locals);
      if (ts.isObjectBindingPattern(decl.name) && recordOf(expr.type) && !tupleOf(expr.type)) {
        return objectPattern(decl.name, expr, mutable, locals);
      }
      if (ts.isArrayBindingPattern(decl.name)) {
        if (mutable || decl.type || expr.type !== 'bytes' || !ts.isIdentifier(decl.initializer))
          fail(decl, 'only const destructuring of a Uint8Array binding is supported');
        return decl.name.elements.flatMap((item, index) => {
          if (ts.isOmittedExpression(item)) return [];
          if (item.dotDotDotToken || item.initializer || !ts.isIdentifier(item.name))
            fail(item, 'unsupported Uint8Array binding element');
          const local = bindLocal(item.name, { type: 'optionalnumber', mutable: false }, locals);
          return [{ kind: 'let', name: local.name, type: local.type, mutable: false,
            value: { kind: 'byteat', input: expr.ir, index: { kind: 'literal', type: 'f64', value: String(index) } } }];
        });
      }
      if (expr.type === 'bytes' && mutable) fail(decl, 'mutable Uint8Array bindings are not supported');
      if (expr.type === 'bytes' || expr.type === 'dataview') {
        // A view of owned bytes borrows them: JavaScript would show later changes through it.
        const viewed = new Set();
        (function scan(ir) {
          if (!ir || typeof ir !== 'object') return;
          if (ir.kind === 'byteview' && ir.input?.kind === 'variable') viewed.add(ir.input.name);
          Object.values(ir).forEach(scan);
        })(expr.ir);
        for (const [symbol, local] of locals) {
          if (typeof symbol !== 'symbol' && viewed.has(local.name) && (changedAfter(symbol, decl.end) || local.reassignable && assignedAfter(symbol, decl))) {
            fail(decl, 'a view of a typed array that changes later would show the change in JavaScript; copy it with slice()');
          }
        }
      }
      if (expr.type === 'dataview' && mutable) fail(decl, 'mutable DataView bindings are not supported');
      if (isCollection(expr.type)) {
        const init = stripAssertions(decl.initializer);
        const aliased = !mutable && ts.isIdentifier(init) && locals.get(checker.getSymbolAtLocation(init));
        if (aliased && aliased.type === expr.type && !aliased.viewOf && ts.isIdentifier(decl.name)) {
          // `const view = items`: the same array under another name, read only, so every use
          // reads the original as JavaScript does.
          const symbol = checker.getSymbolAtLocation(decl.name);
          (function scan(node) {
            if (ts.isIdentifier(node) && node !== decl.name && checker.getSymbolAtLocation(node) === symbol
                && isWriteSite(node, aliased)) {
              failShared(node, shareableKind(aliased.type), 'an alias of an array, dictionary, Map or Set cannot change it; change the original');
            }
            ts.forEachChild(node, scan);
          })(currentFunction);
          aliases.add(symbol);
          locals.set(symbol, aliased);
          return [];
        }
        if (dataRoot(init) && ts.isIdentifier(decl.name) && (!mutable && elementOf(expr.type) || dataReassigned(decl))) {
          // Module data never changes, and this local cannot change it either (a `let` is
          // only given other module data): a copy is indistinguishable from the shared value.
          if (!elementOf(expr.type) && !dictOf(expr.type)) fail(decl, 'only arrays and dictionaries read from module data can be bound to a local');
          const symbol = checker.getSymbolAtLocation(decl.name);
          if (pushedArrays.has(symbol)) failShared(decl, shareableKind(expr.type), 'an array read from module data cannot change (JavaScript would change the shared data)');
          loopBorrowed.add(symbol);
          const local = bindLocal(decl.name, { type: expr.type, mutable, loopBorrow: true }, locals);
          return { kind: 'let', name: local.name, type: local.type, mutable,
            value: elementOf(expr.type) ? { kind: 'arrayconcat', type: expr.type, parts: [expr.ir] } : expr.ir };
        }
        const copy = !mutable && ts.isIdentifier(decl.name) && recordFieldCopy(init, expr);
        if (copy) {
          // A collection held by a record: records never change, and neither can this local, so
          // a copy is indistinguishable from the shared value.
          const symbol = checker.getSymbolAtLocation(decl.name);
          if (pushedArrays.has(symbol)) fail(decl, 'an array read from a record cannot change (JavaScript would change the record\'s array); copy it explicitly');
          loopBorrowed.add(symbol);
          const local = bindLocal(decl.name, { type: expr.type, mutable: false, loopBorrow: true }, locals);
          return { kind: 'let', name: local.name, type: local.type, mutable: false, value: copy };
        }
        if (ts.isAwaitExpression(init) && expr.ir.kind === 'await' && pushedArrays.has(checker.getSymbolAtLocation(decl.name))
            && !awaitsNewPromise(init)) {
          fail(decl, 'an awaited array, dictionary, Map or Set cannot change (every await of the promise shares it in JavaScript); copy it');
        }
        // A fresh value: a literal, `new` collection or call result, also chosen by a
        // conditional or `??`/`||` whose every operand is fresh (`c ? group(a) : new Uint8Array()`).
        // Inside a choice, a call is fresh only when it calls a function by name (a method
        // such as `map.get(k)` may return a value another reference holds).
        const freshGroups = node => ts.isPropertyAccessExpression(node) && node.name.text === 'groups'
          && valueType(checker.getNonNullableType(typeAt(node.expression))) === 'match';
        const fresh = (node, top) => {
          node = stripAssertions(node);
          if (ts.isConditionalExpression(node)) return fresh(node.whenTrue) && fresh(node.whenFalse);
          if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken].includes(node.operatorToken.kind)) {
            return fresh(node.left) && fresh(node.right);
          }
          return ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isNewExpression(node)
            || ts.isCallExpression(node) && (top || ts.isIdentifier(stripParens(node.expression)))
            // A match's named groups are a new object at each read.
            || freshGroups(ts.isNonNullExpression(node) ? node.expression : node);
        };
        if ((expr.type === 'bytes' || expr.type === 'typed<u8>') && !fresh(init, true) && aliasesOf().copyExact(init)) {
          // Bytes nothing writes while both are in use (see src/aliases.mjs): a copy reads
          // the same as the shared bytes.
          const view = expr.type === 'bytes' ? expr.ir : coerce(expr, 'bytes', init);
          expr = { type: 'typed<u8>', ir: { kind: 'typednew', type: 'typed<u8>', source: view } };
        } else if (!fresh(init, true) && !(ts.isAwaitExpression(init) && expr.ir.kind === 'await')
            && !writtenBack(decl, init, locals) && exactCopy(expr, init) && !sharedCollections.has(expr.type)) {
          // An alias of collections nothing changes or compares: the local owns a copy.
          expr = copyOf(expr, init);
        } else if (!fresh(init, true) && !(ts.isAwaitExpression(init) && expr.ir.kind === 'await')
            && !writtenBack(decl, init, locals)) {
          failShared(decl, shareableKind(expr.type), 'an array, dictionary, Map or Set local must own a fresh literal, new collection or call result; aliasing is unsupported');
        }
        const sharing = sharedCollections.get(expr.type);
        if (sharing) {
          // A new collection of a kind the program shares: the local holds a handle to it.
          const local = bindLocal(decl.name, { type: classType(sharing), mutable: false }, locals);
          return { kind: 'let', name: local.name, type: local.type, mutable: false, value: coerce(expr, local.type, init) };
        }
        // A `let` assigned again later takes each new value whole (see `collectionAssignment`).
        const reassignable = Boolean(mutable && ts.isIdentifier(decl.name) && reassigned(decl.name));
        const local = bindLocal(decl.name, { type: expr.type, mutable: reassignable, reassignable }, locals);
        const pushed = pushedArrays.has(checker.getSymbolAtLocation(decl.name));
        return { kind: 'let', name: local.name, type: local.type, mutable: pushed || reassignable, value: expr.ir };
      }
      const declared = valueType(checker.getTypeAtLocation(decl.name));
      // A `const` (or a `let` nothing assigns again) annotated optional but given a defined value
      // is that value: TypeScript narrows every read of it to the defined type, and the optional
      // would only be unwrapped again.
      const narrowed = declared && definedOf(declared) === expr.type && ts.isIdentifier(decl.name)
        && (!mutable || !reassigned(decl.name));
      let type = !narrowed && (decl.type || expr.type === 'undefined' || mutable && declared && definedOf(declared) === expr.type)
        ? declared : expr.type;
      // A function read from a dictionary already owns its captured state.
      if (hasFn(type) && toFunc(type) === expr.type) type = expr.type;
      // A dynamic value declared as a record or array type stays dynamic (see `dynamic.view`).
      if (expr.type === DYN && (!type || dynamic.viewable(type))) type = DYN;
      if (!type) fail(decl, 'unsupported local type: ' + typeName(checker.getTypeAtLocation(decl.name)));
      if (hasFn(type)) {
        if (mutable || !fnOf(definedOf(type) ?? type)) fail(decl, 'a function value local must be a const holding one function');
        if (expr.ir.kind === 'variable') fail(decl, 'a function value cannot be copied into another local');
        const symbol = checker.getSymbolAtLocation(decl.name);
        let passed = false;
        (function scan(node) {
          if (ts.isIdentifier(node) && node !== decl.name && checker.getSymbolAtLocation(node) === symbol
              && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node)) passed = true;
          ts.forEachChild(node, scan);
        })(currentFunction);
        const local = bindLocal(decl.name, { type, mutable: false }, locals);
        return { kind: 'let', name: local.name, type, mutable: passed && !definedOf(type), value: coerce(expr, type, decl.initializer) };
      }
      if (ts.isIdentifier(decl.name) && isCell(checker.getSymbolAtLocation(decl.name))) {
        // Shared with closures that change it, or that read it while it changes: a cell.
        if (!cellable(type)) fail(decl, 'a local shared with a closure that changes it must hold a number, string, boolean, class instance or optional of one');
        const local = bindLocal(decl.name, { type, mutable: false, cell: true }, locals);
        return { kind: 'let', name: local.name, type: `cell<${type}>`, mutable: false,
          value: { kind: 'cellnew', value: coerce(expr, type, decl.initializer) } };
      }
      // A `let` that nothing assigns again (a hoisted `var` assigned once) is immutable.
      const changes = mutable && (!ts.isIdentifier(decl.name) || reassigned(decl.name));
      const local = bindLocal(decl.name, { type, mutable: changes }, locals);
      return { kind: 'let', name: local.name, type, mutable: changes, value: coerce(expr, type, decl.initializer) };
    });
  }

  // `x = value` of an array, typed array, dictionary, Map or Set `let`: the local takes the new
  // value whole (a fresh one, or a local at its last use). Nothing may still refer to the old
  // value: no alias or view of the local, no closure using it, no loop iterating it.
  function collectionAssignment(left, local, right, locals) {
    const symbol = checker.getSymbolAtLocation(left);
    for (const [other, binding] of locals) {
      if (binding === local && other !== symbol) fail(left, 'an array with an alias cannot be assigned again (the alias would keep the old value in JavaScript)');
    }
    if (iterating.has(symbol)) fail(left, 'an array cannot be assigned again while for...of iterates it');
    (function scan(node) {
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
        for (let parent = node.parent; parent && parent !== currentFunction; parent = parent.parent) {
          if (ts.isFunctionLike(parent) && !liftedCaptures(parent).has(symbol)) fail(node, 'an array assigned again cannot be used by a closure');
        }
      }
      ts.forEachChild(node, scan);
    })(currentFunction);
    const value = owned(expression(right, locals), right);
    return [{ kind: 'assign', name: local.name, op: '=', value: coerce(value, local.type, right) }];
  }

  // Whether a local is assigned after its declaration, anywhere in the current function
  // (closures included).
  function reassigned(name) {
    const symbol = checker.getSymbolAtLocation(name);
    let found = false;
    (function scan(node) {
      if (found) return;
      if (ts.isIdentifier(node) && node !== name && checker.getSymbolAtLocation(node) === symbol) {
        let use = node;
        for (let parent = use.parent; parent; use = parent, parent = parent.parent) {
          if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === use
              || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
                && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)
              || (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === use) {
            found = true;
            return;
          }
          // Only parentheses, assertions and destructuring patterns lead to a target.
          if (!ts.isParenthesizedExpression(parent) && !ts.isNonNullExpression(parent) && !ts.isAsExpression(parent)
              && !ts.isArrayLiteralExpression(parent) && !ts.isObjectLiteralExpression(parent) && !ts.isSpreadElement(parent)
              && !ts.isPropertyAssignment(parent) && !ts.isShorthandPropertyAssignment(parent)) break;
        }
      }
      ts.forEachChild(node, scan);
    })(currentFunction ?? name.getSourceFile());
    return found;
  }

  // Standalone updates: `x++`, `--x`, `x = v`, `x op= v`, and comma lists of them (as in a
  // `for` incrementor). None of them may supply a value to an enclosing expression.
  // Statements setting the boolean local `name` to a condition that may assign a local or field
  // as it is evaluated (`a !== b && (a = a.next)`): `&&` and `||` evaluate their right side only
  // when the left does not decide, and an assignment's value is its target, read back.
  function conditionStatements(node, locals, name) {
    node = stripParens(node);
    const set = value => ({ kind: 'assign', name, op: '=', value });
    const assigns = (function scan(child) {
      if (ts.isFunctionLike(child)) return false;
      if (ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)) return true;
      if ((ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
          && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken)) return true;
      return Boolean(ts.forEachChild(child, scan));
    })(node);
    if (!assigns) {
      const test = condition(node, locals);
      if (test.type !== 'bool') fail(node, 'a loop condition must be a boolean');
      return [set(test.ir)];
    }
    if (ts.isBinaryExpression(node) && logical.has(node.operatorToken.kind)) {
      const and = node.operatorToken.kind === K.AmpersandAmpersandToken;
      const variable = { kind: 'variable', name };
      return [...conditionStatements(node.left, locals, name),
        { kind: 'if', test: and ? variable : { kind: 'unary', op: '!', value: variable }, yes: conditionStatements(node.right, locals, name) }];
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      return [...conditionStatements(node.operand, locals, name), set({ kind: 'unary', op: '!', value: { kind: 'variable', name } })];
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && readsBack(node.left, locals)) {
      const test = condition(node.left, locals);
      return [...updateIr(node, locals), set(test.ir)];
    }
    fail(node, 'this condition changes state in a way that is unsupported');
  }

  // An assignment target whose evaluation has no effect: a local, or a property of a name or
  // `this` (with `!` asserting it).
  function simpleTarget(target, locals) {
    target = stripParens(target);
    if (ts.isIdentifier(target)) return Boolean(locals.get(checker.getSymbolAtLocation(target)));
    if (!ts.isPropertyAccessExpression(target) || q(target)) return false;
    let receiver = stripParens(target.expression);
    if (ts.isNonNullExpression(receiver)) receiver = stripParens(receiver.expression);
    return ts.isIdentifier(receiver) || receiver.kind === K.ThisKeyword;
  }

  // When writing several dictionaries in one chain, a key must still
  // designate the same slot after the inner write. Restrict both the keys
  // and the assigned value to reads that cannot run user code.
  function keyedChain(chain, locals) {
    const plain = node => {
      node = stripAssertions(node);
      return ts.isLiteralExpression(node) || ts.isIdentifier(node) && locals.has(referenced(node));
    };
    return plain(chain.at(-1).right) && chain.every(link => {
      const target = stripParens(link.left);
      if (!ts.isElementAccessExpression(target) || !plain(target.argumentExpression)) return false;
      const receiver = stripParens(target.expression);
      if (ts.isIdentifier(receiver)) return Boolean(dictOf(locals.get(referenced(receiver))?.type ?? ''));
      if (!ts.isPropertyAccessExpression(receiver) || !simpleTarget(receiver, locals)) return false;
      const field = memberAt(receiver, true);
      return field?.kind === 'field' && Boolean(dictOf(field.type));
    });
  }

  // Whether reading `target` right after assigning it gives the assigned value: a local, or a
  // plain field of a name or `this` (no accessor runs).
  function readsBack(target, locals) {
    return simpleTarget(target, locals) && (ts.isIdentifier(stripParens(target)) || memberAt(stripParens(target), true)?.kind === 'field');
  }

  function updateIr(update, locals, statement = update) {
    while (ts.isParenthesizedExpression(update)) update = update.expression;
    if (ts.isBinaryExpression(update) && update.operatorToken.kind === K.CommaToken) {
      return [...updateIr(update.left, locals, statement), ...updateIr(update.right, locals, statement)];
    }
    const promised = promises.statement(update, locals);
    if (promised) return promised;
    // A weak collection or registry changes through its handle, wherever it is held.
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression)
        && weakOf(safeValueType(typeAt(update.expression.expression)))) {
      return [{ kind: 'expr', value: expression(update, locals).ir }];
    }
    const yielded = generators.statement(update, locals);
    if (yielded) return yielded;
    const dynamicUpdate = dynamic.update(update, locals);
    if (dynamicUpdate) return dynamicUpdate;
    if ((ts.isPostfixUnaryExpression(update) || ts.isPrefixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken) && ts.isIdentifier(update.operand)) {
      // `n++` of a bigint local, as a statement: `n = n + 1n`.
      const local = locals.get(checker.getSymbolAtLocation(update.operand));
      if (local?.type === 'bigint' && local.mutable && !local.cell) {
        return [{ kind: 'assign', name: local.name, op: '=', value: { kind: 'binary', op: update.operator === K.PlusPlusToken ? '+' : '-',
          left: { kind: 'variable', name: local.name }, right: { kind: 'literal', type: 'bigint', value: '1' } } }];
      }
    }
    if (ts.isBinaryExpression(update) && update.operatorToken.kind === K.EqualsToken && !chainValues.has(update.right)
        && ts.isBinaryExpression(stripParens(update.right)) && stripParens(update.right).operatorToken.kind === K.EqualsToken) {
      // `a = b = value;`: the value is evaluated once and is the value of every assignment
      // (JavaScript does not read `b` back). The targets are locals or properties of names, so
      // evaluating their receivers after the value changes nothing.
      const chain = [update];
      for (let next = stripParens(update.right); ts.isBinaryExpression(next) && next.operatorToken.kind === K.EqualsToken;
        next = stripParens(next.right)) chain.push(next);
      if (chain.every(link => simpleTarget(link.left, locals)) || keyedChain(chain, locals)) {
        const valueNode = chain.at(-1).right;
        const value = owned(expression(valueNode, locals), valueNode);
        // `null` and `undefined` are used as they are; other values once, from a temporary.
        let read = value;
        const statements = [];
        if (value.type !== 'undefined') {
          const temp = '__tsr_assigned_' + (++assignedCount);
          locals.set(Symbol(temp), { name: temp, type: value.type, mutable: false });
          read = { type: value.type, ir: { kind: 'variable', name: temp } };
          statements.push({ kind: 'let', name: temp, type: value.type, mutable: false, value: value.ir });
        }
        for (const link of chain.reverse()) {
          chainValues.set(link.right, read);
          try {
            statements.push(...updateIr(link, locals, statement));
          } finally {
            chainValues.delete(link.right);
          }
        }
        return statements;
      }
    }
    if (ts.isBinaryExpression(update) && assignment.has(update.operatorToken.kind) && !chainValues.has(update.right)
        && ts.isExpressionStatement(statement)) {
      // `m += n += v;` as a statement (fflate's adler32): the inner compound assignment to a
      // local runs first, and its value is the local's new value. (Loop updates stay standalone.)
      const inner = stripParens(update.right);
      if (ts.isBinaryExpression(inner) && assignment.has(inner.operatorToken.kind) && inner.operatorToken.kind !== K.EqualsToken
          && ts.isIdentifier(stripParens(inner.left)) && simpleTarget(inner.left, locals)) {
        const statements = updateIr(inner, locals, statement);
        chainValues.set(update.right, expression(inner.left, locals));
        try {
          statements.push(...updateIr(update, locals, statement));
        } finally {
          chainValues.delete(update.right);
        }
        return statements;
      }
    }
    const changed = interop.update(update, locals) ?? symbolDictionaryUpdate(update, locals)
      ?? sharedUpdate(update, locals) ?? classUpdate(update, locals)
      ?? stateUpdate(update, locals);
    if (changed) return changed;
    if (ts.isDeleteExpression(update)) return deleteIr(update, locals);
    if ((ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken)) {
      let operand = update.operand;
      while (ts.isParenthesizedExpression(operand) || ts.isNonNullExpression(operand)) operand = operand.expression;
      if (ts.isElementAccessExpression(operand) && !q(operand)) {
        // `items[i]++` as a statement is `items[i] += 1` (a number element; a missing one is NaN).
        const changed = elementWrite(operand, update.operator === K.PlusPlusToken ? '+=' : '-=', undefined, locals);
        if (changed) return changed;
      }
      const local = ts.isIdentifier(operand) && locals.get(checker.getSymbolAtLocation(operand));
      if (local?.cell && local.type === 'f64') {
        const cell = { kind: 'variable', name: local.name };
        return [{ kind: 'expr', value: { kind: 'cellset', cell, value: { kind: 'binary', op: update.operator === K.PlusPlusToken ? '+' : '-',
          left: { kind: 'cellget', cell }, right: { kind: 'literal', type: 'f64', value: '1' } } } }];
      }
      if (!local?.mutable || local.type !== 'f64') fail(operand, 'update requires a mutable numeric let binding');
      return [{ kind: 'assign', name: local.name, op: update.operator === K.PlusPlusToken ? '+=' : '-=',
        value: { kind: 'literal', type: 'f64', value: '1' } }];
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression)
        && !q(update.expression) && !q(update) && update.expression.name.text === 'push') {
      const receiver = update.expression.expression;
      const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      if (elementOf(local?.type)) {
        if (local.parameter && !local.changes) fail(receiver, 'array parameters are borrowed read-only; copy into a local array first');
        if (iterating.has(symbol)) fail(update, 'an array cannot change while for...of iterates it');
        const element = elementOf(local.type);
        return update.arguments.map(arg => {
          if (ts.isSpreadElement(arg)) fail(arg, 'push spreads are unsupported');
          return { kind: 'push', name: local.name, value: coerce(owned(expression(arg, locals), arg), element, arg) };
        });
      }
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression)
        && !q(update) && (typedMutation(update) || viewWrite(update))) {
      return typedChange(update, locals);
    }
    if (ts.isCallExpression(update)) {
      const sorted = sortCall(update, locals, true);
      if (sorted) {
        if (sorted.ir.input.kind !== 'variable') fail(update, 'reordering a fresh array as a statement has no effect');
        return [{ kind: 'expr', value: sorted.ir }];
      }
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression)
        && !q(update) && ['set', 'add', 'delete', 'clear'].includes(update.expression.name.text)
        && collectionType(update.expression.expression)) {
      const { prefix, ir } = mapChange(update, locals);
      return [...prefix, ir].map(value => ({ kind: 'expr', value }));
    }
    if (ts.isCallExpression(update) && q(update) && (isPure(update.expression) || ts.isPropertyAccessExpression(update.expression)
          && stripParens(update.expression.expression).kind === K.ThisKeyword)
        && fnOf(definedOf(valueType(typeAt(update.expression)) ?? '') ?? '')) {
      // `f?.(x)` for its effect: call the function value when it is defined.
      const callee = expression(update.expression, locals);
      const owned = funcOf(definedOf(callee.type) ?? '');
      const signature = owned ?? fnOf(definedOf(callee.type) ?? '');
      if (!signature) fail(update.expression, 'expected an optional function value');
      if (update.arguments.length !== signature.params.length) fail(update, 'a function value must be called with exactly its declared parameters');
      const args = update.arguments.map((arg, index) => coerce(expression(arg, locals), signature.params[index], arg));
      return [{ kind: 'if', test: { kind: 'isundefined', value: callee.ir, negate: true },
        yes: [{ kind: 'expr', value: { kind: owned ? 'callfunc' : 'invoke', callee: { kind: 'unwrap', value: callee.ir }, args } }] }];
    }
    const output = ts.isCallExpression(update) && host.statement(update, locals);
    if (output) return output;
    if (ts.isCallExpression(update)) {
      // A call for its effect: a function returning nothing, or a result left unused.
      const call = expression(update, locals);
      if (call.ir.kind !== 'call' && call.ir.kind !== 'invoke' && call.ir.kind !== 'callfunc' && call.ir.kind !== 'mutate'
          && call.ir.kind !== 'arraypop' && call.ir.kind !== 'arraysplice' && call.ir.kind !== 'host' && !(call.ir.kind === 'datecall' && call.ir.op.startsWith('set'))
          && !(call.ir.kind === 'dyn' && ['push', 'pop', 'parse'].includes(call.ir.op))
          && call.ir.kind !== 'regexpcall' && call.ir.kind !== 'weakcall') {
        fail(update, 'only calls to module functions can be statements');
      }
      // A call that never returns (it always throws): control does not continue.
      if (call.type === 'never') return [{ kind: 'expr', value: { kind: 'diverge', value: call.ir, type: 'void' } }];
      return [{ kind: 'expr', value: call.ir }];
    }
    if (!ts.isBinaryExpression(update)) fail(statement, 'unsupported statement: ' + K[statement.kind]);
    const hostAssigned = host.assignment(update, locals);
    if (hostAssigned) return hostAssigned;
    const { left, right, operatorToken } = update;
    if (operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(left) && !q(left)
        && left.name.text === 'lastIndex' && valueType(typeAt(left.expression)) === 'regexp') {
      // `re.lastIndex = value`: the regex is evaluated first, then the value.
      const re = expression(left.expression, locals);
      const value = expression(right, locals);
      if (value.type !== 'f64') fail(right, 'lastIndex must be a number');
      return [{ kind: 'expr', value: { kind: 'regexpcall', op: 'setlastindex', args: [re.ir, value.ir] } }];
    }
    if (operatorToken.kind === K.EqualsToken && (ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left))
        && !q(left) && ts.isIdentifier(left.expression)) {
      const symbol = checker.getSymbolAtLocation(left.expression);
      const local = symbol && locals.get(symbol);
      if (dictOf(local?.type)) {
        if (local.parameter && !local.changes) fail(left, 'dictionary parameters are borrowed read-only; copy into a local first');
        const key = ts.isPropertyAccessExpression(left)
          ? { kind: 'textliteral', units: Array.from({ length: left.name.text.length }, (_, i) => left.name.text.charCodeAt(i)) }
          : expression(left.argumentExpression, locals);
        if (ts.isElementAccessExpression(left) && key.type !== 'text' && key.type !== 'f64') fail(left, 'dictionary keys must be strings or numbers');
        return [{ kind: 'dictset', name: local.name, key: key.type === 'f64' ? { kind: 'numbertext', value: key.ir } : key.ir ?? key,
          value: coerce(owned(expression(right, locals), right), dictOf(local.type), right) }];
      }
    }
    if (ts.isElementAccessExpression(left) && !q(left) && assignment.has(operatorToken.kind)) {
      const changed = elementWrite(left, assignment.get(operatorToken.kind), right, locals);
      if (changed) return changed;
    }
    const local = ts.isIdentifier(left) && locals.get(checker.getSymbolAtLocation(left));
    if (operatorToken.kind === K.AsteriskAsteriskEqualsToken && local?.mutable && local.type === 'bigint' && !local.cell) {
      const exponent = expression(right, locals);
      if (exponent.type !== 'bigint') fail(right, 'unsupported operand types for **=');
      return [{ kind: 'assign', name: local.name, op: '=',
        value: bigintOperation('**', { kind: 'variable', name: local.name }, exponent.ir) }];
    }
    if (operatorToken.kind === K.AsteriskAsteriskEqualsToken && local?.mutable && local.type === 'f64') {
      const exponent = expression(right, locals);
      if (exponent.type !== 'f64') fail(right, 'unsupported operand types for **=');
      return [{ kind: 'assign', name: local.name, op: '=',
        value: { kind: 'pow', left: { kind: 'variable', name: local.name }, right: exponent.ir } }];
    }
    if (local?.cell) return cellAssignment(local, assignment.get(operatorToken.kind), right, left, locals);
    if (local?.reassignable && operatorToken.kind === K.EqualsToken) return collectionAssignment(left, local, right, locals);
    // An optional array or typed array local takes a new value whole, as a collection `let` does.
    if (local?.mutable && operatorToken.kind === K.EqualsToken && isCollection(definedOf(local.type) ?? local.type)) {
      return collectionAssignment(left, local, right, locals);
    }
    const op = assignment.get(operatorToken.kind);
    if (!op || !local?.mutable) fail(left, 'assignment requires a mutable scalar let binding in this function');
    // `n = n * k` of a number and a pure `k` is `n *= k` (as Rust's lints want it).
    const operand = stripParens(right);
    const compound = op === '=' && local.type === 'f64' && ts.isBinaryExpression(operand)
      && { [K.PlusToken]: '+=', [K.MinusToken]: '-=', [K.AsteriskToken]: '*=', [K.SlashToken]: '/=' }[operand.operatorToken.kind];
    if (compound && ts.isIdentifier(stripParens(operand.left)) && checker.getSymbolAtLocation(stripParens(operand.left)) === checker.getSymbolAtLocation(left)
        && isPure(operand.right)) {
      const by = expression(operand.right, locals);
      if (by.type === 'f64') return [{ kind: 'assign', name: local.name, op: compound, value: by.ir }];
    }
    const expr = expression(right, locals);
    if (op === '=') return [{ kind: 'assign', name: local.name, op, value: coerce(expr, local.type, right) }];
    if (local.type === 'bigint' && expr.type === 'bigint' && op !== '>>>=') {
      // A compound assignment of a bigint local: the operator's result, stored.
      return [{ kind: 'assign', name: local.name, op: '=',
        value: bigintOperation(op.slice(0, -1), { kind: 'variable', name: local.name }, expr.ir) }];
    }
    if (expr.type !== local.type || local.type !== 'f64' && !(op === '+=' && local.type === 'text')) {
      fail(right, 'assignment requires a matching scalar type; arithmetic assignment requires numbers');
    }
    return [{ kind: 'assign', name: local.name, op, value: expr.ir }];
  }

  // The local (or changed parameter) an in-place change targets, checked for ownership.
  function changeableLocal(receiver, what, locals) {
    receiver = stripParens(receiver);
    // `list!` of an optional array or typed array local: the value it holds (a panic when it
    // holds `undefined`, where JavaScript throws a TypeError).
    const asserted = ts.isNonNullExpression(receiver);
    if (asserted) receiver = stripParens(receiver.expression);
    const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
    const found = symbol && locals.get(symbol);
    const local = asserted && found && definedOf(found.type) ? { ...found, type: definedOf(found.type) } : found;
    if (!local || local.viewOf) return undefined;
    if (symbols.get(canonical(symbol))?.data) fail(receiver, `module data cannot change (${what})`);
    if (local.loopBorrow) failShared(receiver, shareableKind(local.type), `${what}: a value read from another collection cannot change (JavaScript would share it)`);
    if (local.parameter && !local.changes) fail(receiver, `${what}: a borrowed parameter cannot change; copy it into a local first`);
    const target = byteAlias(receiver);
    if (iterating.has(symbol) || target && iterating.has(checker.getSymbolAtLocation(target))) {
      fail(receiver, `${what}: an array cannot change while for...of iterates it`);
    }
    return { local, symbol: target ? checker.getSymbolAtLocation(target) : symbol };
  }

  // `items[i] = value` and `items[i] op= value` on a local array or typed array; without `right`,
  // `items[i]++` or `items[i]--` (`op` is `+=` or `-=`).
  function elementWrite(left, op, right, locals) {
    let receiver = stripParens(left.expression);
    // `list![i] = v` of an optional array or typed array local (see changeableLocal).
    const asserted = ts.isNonNullExpression(receiver);
    if (asserted) receiver = stripParens(receiver.expression);
    const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
    const found = symbol && locals.get(symbol);
    const local = asserted && found && definedOf(found.type) ? { ...found, type: definedOf(found.type) } : found;
    if (!local || !(elementOf(local.type) || numericTyped(local.type))) return undefined;
    changeableLocal(left.expression, 'element write', locals);
    if (tupleOf(local.type)) fail(left, 'tuples cannot change');
    const index = expression(left.argumentExpression, locals);
    if (index.type !== 'f64') fail(left.argumentExpression, 'element writes need a numeric index');
    const typed = numericTyped(local.type);
    const element = typed ? 'f64' : elementOf(local.type);
    if (op !== '=' && element !== 'f64') fail(left, 'compound element assignment requires numbers');
    if (!typed && insideCaughtBlock(left)) {
      // An index that is neither inside the array nor at its end panics, which a catch clause
      // could otherwise observe.
      fail(left, 'an array element write inside a try block with a catch clause is unsupported');
    }
    if (checker.isTupleType(checker.getNonNullableType(typeAt(left.expression)))) fail(left, 'tuple elements cannot change');
    for (const part of [left.argumentExpression, right].filter(Boolean)) {
      (function scan(node) {
        if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol && isWriteSite(node, local)) {
          fail(node, 'the array an element write changes cannot also change in its index or value');
        }
        ts.forEachChild(node, scan);
      })(part);
    }
    // An increment or decrement (no right side) adds or subtracts one.
    const value = right ? coerce(owned(expression(right, locals), right), element, right) : { kind: 'literal', type: 'f64', value: '1' };
    return [{ kind: typed ? 'typedset' : 'arrayset', name: local.name, index: index.ir, op, value }];
  }

  // Whether `node` is the value a `return` gives (through parentheses, assertions and the
  // branches of conditionals).
  // The return statement whose value `node` is (also as a field of a returned object literal or
  // an element of a returned array literal), or undefined.
  function returnedValue(node) {
    for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (ts.isReturnStatement(parent)) return parent;
      if (!(ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)
          || ts.isConditionalExpression(parent) && parent.condition !== child
          || ts.isPropertyAssignment(parent) && parent.initializer === child || ts.isObjectLiteralExpression(parent)
          || ts.isArrayLiteralExpression(parent))) return undefined;
    }
    return undefined;
  }

  // `bytes.set(source, offset?)`, `bytes.fill(value, start?, end?)` and DataView setters.
  function typedChange(update, locals) {
    const hosted = host.update(update, locals, changeableLocal);
    if (hosted) return hosted;
    const method = update.expression.name.text;
    const receiver = stripParens(update.expression.expression);
    const args = update.arguments;
    if (args.some(ts.isSpreadElement)) fail(update, 'spread arguments are unsupported');
    let target;
    {
      const view = viewWrite(update);
      if (view) {
        const symbol = ts.isIdentifier(view) && checker.getSymbolAtLocation(view);
        const viewLocal = symbol && locals.get(symbol);
        const inline = ts.isNewExpression(view) && viewBacking(view);
        if (inline && dataViewWindow(view)) fail(view, 'DataView writes through a window of the bytes are unsupported');
        if (inline && expression(view, locals).type !== 'dataview') fail(view, 'unsupported DataView');
        const backing = viewLocal?.viewOf || inline ? viewBacking(view) : view;
        target = changeableLocal(backing, 'DataView write', locals);
        if (!target || !['typed<u8>', 'typed<view>'].includes(target.local.type)) {
          fail(view, 'DataView writes need a DataView over the whole buffer of a local Uint8Array');
        }
        const setter = /^set(?:(Big)?(Uint|Int)(8|16|32|64)|(Float)(16|32|64))$/u.exec(method);
        if (!setter) fail(update, `DataView.${method} is unsupported`);
        const bigint = Boolean(setter[1]);
        const float = Boolean(setter[4]);
        const width = Number(setter[3] ?? setter[5]) / 8;
        if (args.length < 2 || args.length > (width === 1 ? 2 : 3)) fail(update, `${method} takes an offset, a value and an optional endianness`);
        const index = expression(args[0], locals);
        const value = expression(args[1], locals);
        const little = args[2] ? expression(args[2], locals) : { type: 'bool', ir: FALSE };
        if (index.type !== 'f64' || value.type !== (bigint ? 'bigint' : 'f64') || little.type !== 'bool') {
          fail(update, `${method} takes a numeric offset, a ${bigint ? 'bigint' : 'number'} value and a boolean endianness`);
        }
        return [{ kind: 'dataviewwrite', name: target.local.name, index: index.ir, value: value.ir, little: little.ir, width, bigint,
          ...(float ? { float } : {}) }];
      }
      target = changeableLocal(receiver, method, locals);
    }
    if (!target || !numericTyped(target.local.type)) fail(receiver, `${method} changes a typed array in place: use a local typed array or a parameter the function changes`);
    for (const argument of args) {
      (function scan(node) {
        if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === target.symbol
            && !copyingRead(node)) {
          fail(node, `the typed array ${method} changes can only be read by copying in its arguments`);
        }
        ts.forEachChild(node, scan);
      })(argument);
    }
    if (method === 'set') {
      if (!args.length || args.length > 2) fail(update, 'set takes a source and an optional offset');
      const source = expression(args[0], locals);
      if (source.type !== arrayOf('f64') && !numericTyped(source.type) && source.type !== 'bytes') {
        fail(args[0], 'set copies from a number array or a typed array');
      }
      const ir = { kind: 'typedcopy', name: target.local.name, source: source.ir };
      if (args[1]) {
        const offset = expression(args[1], locals);
        if (offset.type !== 'f64') fail(args[1], 'set offset must be a number');
        ir.offset = offset.ir;
      }
      return [ir];
    }
    if (method === 'fill') {
      if (!args.length || args.length > 3) fail(update, 'fill takes a value and optional bounds');
      const values = args.map(arg => expression(arg, locals));
      if (values.some(value => value.type !== 'f64')) fail(update, 'fill takes numbers');
      const ir = { kind: 'typedfill', name: target.local.name, value: values[0].ir };
      if (values[1]) ir.start = values[1].ir;
      if (values[2]) ir.end = values[2].ir;
      return [ir];
    }
    if ((method === 'reverse' || method === 'sort') && !args.length) {
      // As a statement: the result (the same typed array) is not used.
      return [{ kind: 'typedreorder', name: target.local.name, sort: method === 'sort' }];
    }
    fail(update, `typed array ${method} is unsupported`);
  }

  // A read of a typed array that copies what it reads: `x.slice()`, `x.length`, `x[i]`.
  function copyingRead(node) {
    let use = node;
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
    const parent = use.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === use) {
      if (['length', 'byteLength'].includes(parent.name.text)) return true;
      return parent.name.text === 'slice' && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === use) {
      const grand = parent.parent;
      return !(ts.isBinaryExpression(grand) && ts.isAssignmentOperator(grand.operatorToken.kind) && grand.left === parent);
    }
    return false;
  }

  // Straight cases form an if/else chain. When a clause falls through, first
  // select its starting index, then execute the remaining clauses in order.
  function switchIr(node, locals, result, inLoop) {
    let subject = node.expression;
    while (ts.isParenthesizedExpression(subject)) subject = subject.expression;
    const pure = value => ts.isIdentifier(value) || value.kind === K.ThisKeyword
      || ts.isNonNullExpression(value) && pure(value.expression)
      || ts.isPropertyAccessExpression(value) && !q(value) && pure(value.expression);
    const clauses = node.caseBlock.clauses;
    // A case expression can change the discriminant before a later comparison.
    const snapshot = !pure(subject) || ts.isPropertyAccessExpression(subject)
      || clauses.some(clause => clause.expression && !isPure(clause.expression));
    if (snapshot && !chainValues.has(subject)) {
      const value = expression(subject, locals);
      if (!['f64', 'text', 'bool'].includes(definedOf(value.type) ?? value.type)) {
        fail(node.expression, 'switch cases compare numbers, strings or booleans');
      }
      const temp = '__tsr_switch' + chainCount++;
      chainValues.set(subject, { type: value.type, ir: { kind: 'variable', name: temp } });
      try {
        return [{ kind: 'let', name: temp, type: value.type, mutable: false, value: value.ir },
          ...switchIr(node, locals, result, inLoop)];
      } finally {
        chainValues.delete(subject);
      }
    }
    const nested = { label: '__tsr_switch_exit' + chainCount++, loop: inLoop === true || inLoop?.loop, used: false };
    const finish = body => nested.used ? [{ kind: 'labeled', label: nested.label, body }] : body;
    const scoped = body => lowerList(body, new Map(locals), result, nested);
    const testIr = expressions => expressions.map(test => {
      const left = expression(subject, locals);
      const right = expression(test, locals);
      if (['f64', 'text', 'bool'].includes(right.type) && left.type === optionalOf(right.type)) {
        // An optional discriminant: `undefined` matches no case of a defined value.
        return { kind: 'bytecompare', op: '===', left: left.ir, right: right.ir };
      }
      if (!['f64', 'text', 'bool'].includes(left.type)) fail(test, 'switch cases compare numbers, strings or booleans');
      if (right.type !== left.type) fail(test, 'switch case type differs from the discriminant');
      return { kind: 'binary', op: '===', left: left.ir, right: right.ir };
    }).reduce((left, right) => ({ kind: 'binary', op: '||', left, right }));
    const groups = [];
    let tests = [];
    let fallback;
    let fallsThrough = false;
    clauses.forEach((clause, index) => {
      if (ts.isDefaultClause(clause)) {
        fallback = [];
        if (tests.length || !clause.statements.length && index !== clauses.length - 1) fallsThrough = true;
      } else {
        tests.push(clause.expression);
      }
      if (!clause.statements.length && index !== clauses.length - 1) return;
      let body = [...clause.statements];
      if (body.length === 1 && ts.isBlock(body[0])) body = [...body[0].statements];
      const last = body.at(-1);
      if (last && ts.isBreakStatement(last) && !last.label) body.pop();
      else if (index !== clauses.length - 1 && !(last && (ts.isReturnStatement(last) || ts.isThrowStatement(last)
          || ts.isContinueStatement(last) || ts.isBreakStatement(last)))) fallsThrough = true;
      if (ts.isDefaultClause(clause)) fallback = body;
      else groups.push({ tests, body });
      tests = [];
    });
    if (fallsThrough) {
      // Default is selected only after every case expression misses, even
      // when the default clause precedes a matching case.
      const index = clauses.findIndex(ts.isDefaultClause);
      const position = i => numberIr('f64', String(i));
      const name = '__tsr_case' + chainCount++;
      let start = position(index < 0 ? clauses.length : index);
      for (let i = clauses.length - 1; i >= 0; i--) {
        const test = clauses[i].expression;
        if (test) start = { kind: 'conditional', test: testIr([test]), yes: position(i), no: start };
      }
      const body = [{ kind: 'let', name, type: 'f64', mutable: false, value: start }];
      clauses.forEach((clause, i) => {
        if (!clause.statements.length) return;
        const [first] = clause.statements;
        const yes = scoped(clause.statements.length === 1 && ts.isBlock(first) ? first.statements : clause.statements);
        if (index >= 0 && i === clauses.length - 1) body.push(...yes);
        else body.push({ kind: 'if', test: { kind: 'binary', op: '<=', left: { kind: 'variable', name }, right: position(i) }, yes });
      });
      return finish(body);
    }
    if (!fallback && groups.length) {
      const type = checker.getTypeAtLocation(subject);
      const values = (type.isUnion() ? type.types : [type]).map(part => part.isLiteral() ? part.value : undefined);
      const covered = new Set(groups.flatMap(group => group.tests).map(test => {
        const value = checker.getTypeAtLocation(test);
        return value.isLiteral() ? value.value : Symbol('unknown');
      }));
      if (values.every(value => value !== undefined && covered.has(value))) fallback = groups.pop().body;
    }
    let chain = fallback ? scoped(fallback) : undefined;
    for (const group of groups.reverse()) {
      const ir = { kind: 'if', test: testIr(group.tests), yes: scoped(group.body) };
      if (chain) ir.no = chain;
      chain = [ir];
    }
    return finish(chain ?? []);
  }

  // `try { } catch (e) { } finally { }`. The catch binding is not a general value: it supports
  // `e.message`, `e.name`, `String(e)` (and templates or concatenation), `e instanceof X`,
  // `throw e`, and reads narrowed by `instanceof` to a class extending Error.
  function tryIr(node, locals, result, inLoop) {
    const lower = (statements, scope) => lowerList(statements, scope, result, inLoop);
    const ir = { kind: 'try', body: lower(node.tryBlock.statements, new Map(locals)) };
    if (node.catchClause) {
      const scope = new Map(locals);
      const declaration = node.catchClause.variableDeclaration;
      const handler = {};
      if (declaration) {
        if (!ts.isIdentifier(declaration.name)) fail(declaration.name, 'destructuring a caught error is unsupported');
        handler.name = bindLocal(declaration.name, { type: 'caught', caught: true }, scope).name;
      }
      handler.body = lower(node.catchClause.block.statements, scope);
      ir.catch = handler;
    }
    if (node.finallyBlock) ir.finally = lower(node.finallyBlock.statements, new Map(locals));
    return ir;
  }

  // The catch binding a read of `node` names. Parentheses, `!` and assertions to `Error`, `any`
  // or `unknown` are looked through.
  function caughtBase(node, locals) {
    for (;;) {
      node = stripParens(node);
      if (ts.isNonNullExpression(node)) node = node.expression;
      else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        const target = checker.getTypeAtLocation(node);
        const builtinError = target.symbol?.name === 'Error' && target.symbol.declarations?.every(
          decl => isDefaultLibrary(decl.getSourceFile()));
        if (!(target.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) && !builtinError) return undefined;
        node = node.expression;
      } else break;
    }
    if (!ts.isIdentifier(node)) return undefined;
    const local = locals.get(checker.getSymbolAtLocation(node));
    return local?.caught ? local : undefined;
  }

  function reasonLocal(node, locals) {
    if (!ts.isIdentifier(node)) return undefined;
    const local = locals.get(checker.getSymbolAtLocation(node));
    return local?.type === 'error' && !local.caught ? local : undefined;
  }

  // A catch binding, promise rejection or abort reason, before narrowing.
  function rejectionReason(node, locals) {
    const caught = caughtBase(node, locals);
    if (caught) return { kind: 'caughterror', name: caught.name };
    node = stripParens(node);
    const local = reasonLocal(node, locals);
    if (local) return { kind: 'variable', name: local.name };
    if (host.isSignalReason(node)) return host.signalReason(node, locals);
    if (ts.isNewExpression(node)) {
      const dom = host.domException(node, locals);
      if (dom) return { kind: 'newerror', ...dom };
    }
    if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'reason' || q(node)
        || !libraryResult(typeAt(node.expression), 'PromiseRejectedResult')) return undefined;
    const input = expression(node.expression, locals);
    if (settledTypes.has(input.type)) return { kind: 'unwrap', value: { kind: 'field', name: 'reason', input: input.ir } };
  }

  function readReason(node, locals, value) {
    const primitive = primitivePart(node);
    if (primitive) return { type: primitive.type, ir: { kind: 'errorpart', value, part: primitive.part } };
    const type = valueType(checker.getTypeAtLocation(node));
    if (errorRoot && classOf(type) === errorRoot.name) {
      return { type, ir: withReason(value, name => ({ kind: 'caughtobject', name, type })) };
    }
    if (reasonView(node, locals)) return { type: DYN, ir: { kind: 'errorpart', value, part: 'data' } };
    return { type: 'error', ir: value };
  }

  // A stored reason needs a local for the same tests and downcast as catch.
  // Bind it once even when a generic class has several runtime variants.
  function withReason(value, read) {
    if (value.kind === 'caughterror') return read(value.name);
    const name = '__tsr_reason' + chainCount++;
    return { kind: 'bind', name, value, then: read(name) };
  }

  // Keep built-in Error operations and primitive narrowing on their typed paths.
  // A property, index or array guard projects the actual thrown data instead.
  function reasonView(node, locals) {
    if (!locals) return false;
    const bare = stripParens(node);
    if (ts.isAsExpression(bare) || ts.isTypeAssertionExpression(bare)) {
      const target = valueType(typeAt(bare));
      if (target && (recordOf(target) || elementOf(target))) return reasonView(bare.expression, locals);
    }
    if ((ts.isPropertyAccessExpression(bare) || ts.isElementAccessExpression(bare))
        && reasonView(bare.expression, locals)) return !primitivePart(bare);
    const stored = reasonLocal(bare, locals) || host.isSignalReason(bare)
      || ts.isPropertyAccessExpression(bare) && bare.name.text === 'reason' && libraryResult(typeAt(bare.expression), 'PromiseRejectedResult');
    if (!stored && !caughtBase(bare, locals)) return false;
    if (primitivePart(bare) || objectOf(valueType(typeAt(bare)))) return false;
    let child = node;
    while (ts.isParenthesizedExpression(child.parent) || ts.isAsExpression(child.parent) || ts.isTypeAssertionExpression(child.parent)
        || ts.isNonNullExpression(child.parent)) child = child.parent;
    const parent = child.parent;
    if (stored && ts.isBinaryExpression(parent) && [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken,
      K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(parent.operatorToken.kind)) return true;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === child) return true;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword && parent.right === child) return true;
    return ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
      && ts.isIdentifier(parent.expression.expression) && ['Array', 'Object', 'JSON'].includes(parent.expression.expression.text)
      && builtin(parent.expression.expression);
  }

  function primitivePart(node) {
    const type = valueType(checker.getTypeAtLocation(node));
    const part = { text: 'text', f64: 'number', bool: 'boolean', bigint: 'bigint', symbol: 'symbol' }[type];
    if (part) return { type, part };
  }

  // Prefer narrowed types, then project data reads or defer conversion to toText.
  function caughtValue(node, locals) {
    const local = locals.get(checker.getSymbolAtLocation(node));
    const primitive = primitivePart(node);
    if (primitive) return { type: primitive.type, ir: { kind: 'caught', name: local.name, part: primitive.part } };
    const type = valueType(checker.getTypeAtLocation(node));
    if (objectOf(type)) {
      if (!errorRoot || classOf(type) !== errorRoot.name) fail(node, 'a caught error can only be an object of a class extending Error');
      return { type, ir: { kind: 'caughtobject', name: local.name, type } };
    }
    let child = node;
    while (ts.isParenthesizedExpression(child.parent) || ts.isNonNullExpression(child.parent)
        || (ts.isAsExpression(child.parent) || ts.isTypeAssertionExpression(child.parent)) && caughtBase(child.parent, locals)) {
      child = child.parent;
    }
    const parent = child.parent;
    const converted = ts.isTemplateSpan(parent)
      || ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'String'
        && builtin(parent.expression) && parent.arguments[0] === child
      || ts.isBinaryExpression(parent) && (parent.operatorToken.kind === K.PlusToken
        || parent.operatorToken.kind === K.PlusEqualsToken && parent.right === child);
    if (!converted) {
      if (reasonView(node, locals)) {
        return { type: DYN, ir: { kind: 'caught', name: local.name, part: 'data' } };
      }
      fail(node, 'a caught error can only be used through message, name, String(error), instanceof or throw');
    }
    return { type: 'caught', ir: { kind: 'caughtvalue', name: local.name }, caught: local };
  }

  // `label: statement`. A loop carries its labels (`break label` leaves it, `continue label`
  // starts its next iteration, from any depth of nested loops); any other statement becomes a
  // labelled block that `break label` leaves.
  const LOOP_KINDS = new Set(['while', 'for', 'forof', 'forofmap']);
  function labeledIr(node, locals, result, inLoop) {
    const labels = [];
    let inner = node;
    while (ts.isLabeledStatement(inner)) {
      labels.push(inner.label.text);
      inner = inner.statement;
    }
    const lowered = ts.isBlock(inner) ? lowerList(inner.statements, new Map(locals), result, inLoop)
      : statementsIr(inner, locals, result, inLoop);
    if (!ts.isIterationStatement(inner, false)) {
      return labels.reduceRight((body, label) => [{ kind: 'labeled', label, body }], lowered);
    }
    // The loop is the lowered statement list's loop, or the loop inside the `try` statement
    // that closes an iterator (see generators.forOf).
    const find = list => {
      for (const item of list) {
        if (LOOP_KINDS.has(item.kind)) return item;
        if (item.kind === 'try') {
          const found = find(item.body);
          if (found) return found;
        }
      }
      return undefined;
    };
    const loop = find(lowered);
    if (!loop) fail(node, 'this labelled loop is unsupported');
    loop.labels = [...(loop.labels ?? []), ...labels];
    return lowered;
  }

  // Lower a statement list, stopping after a statement that always leaves it: what follows
  // is unreachable (a decided typeof test can make it so) and may be mistyped for this instance.
  // A nested function declaration used before it is declared only inside earlier function
  // declarations of the same block (JavaScript hoists them) is lowered first: moved before the
  // earliest of them when only function declarations lie between, or else those declarations
  // move after it when nothing between refers to them. `usedEarlier` maps it to them.
  const usedEarlier = new Map();
  // A user moved after the function it calls is lowered after the statements in between:
  // `movedAfter` maps it to the end of that function, where its calls can begin.
  const movedAfter = new Map();
  function hoistDeclarations(statements) {
    const order = [...statements];
    const declared = order.filter(statement => ts.isFunctionDeclaration(statement) && statement.name && statement.body);
    for (const fn of declared) {
      const symbol = checker.getSymbolAtLocation(fn.name);
      const users = new Set();
      let plain = false;
      (function scan(node) {
        if (ts.isIdentifier(node) && node !== fn.name && node.pos < fn.pos && referenced(node) === symbol) {
          const user = declared.find(other => other !== fn && node.pos >= other.pos && node.end <= other.end);
          if (user) users.add(user);
          else plain = true;
        }
        ts.forEachChild(node, scan);
      })(currentFunction);
      if (plain || !users.size) continue;
      const first = Math.min(...[...users].map(user => order.indexOf(user)));
      if (first < 0 || first > order.indexOf(fn)) continue;
      if (!order.slice(first, order.indexOf(fn)).some(statement => !ts.isFunctionDeclaration(statement))) {
        order.splice(order.indexOf(fn), 1);
        order.splice(first, 0, fn);
        usedEarlier.set(fn, users);
        continue;
      }
      // The users move after it: nothing before it may refer to them (besides themselves).
      const userSymbols = new Set([...users].map(user => checker.getSymbolAtLocation(user.name)));
      let blocked = false;
      (function scan(node) {
        if (blocked || [...users].some(user => node === user)) return;
        if (ts.isIdentifier(node) && node.pos < fn.pos && userSymbols.has(referenced(node))
            && ![...users].some(user => node === user.name)) blocked = true;
        ts.forEachChild(node, scan);
      })(currentFunction);
      if (blocked) continue;
      const moved = order.filter(statement => users.has(statement));
      for (const user of moved) {
        order.splice(order.indexOf(user), 1);
        movedAfter.set(user, Math.max(movedAfter.get(user) ?? 0, fn.end));
      }
      order.splice(order.indexOf(fn) + 1, 0, ...moved);
      usedEarlier.set(fn, users);
    }
    return order;
  }

  function dropEmptyReturn(body, result) {
    const last = body.at(-1);
    if (last?.kind === 'return' && (result === 'void' || last.value === UNIT)) body.pop();
  }

  function lowerList(statements, locals, result, inLoop) {
    const lowered = [];
    if (currentFunction && statements.some(ts.isFunctionDeclaration)) statements = hoistDeclarations(statements);
    for (const statement of statements) {
      const ir = statementsIr(statement, locals, result, inLoop);
      lowered.push(...ir);
      const exits = ir.some(item => ['return', 'throw', 'rethrow', 'break', 'continue', 'breakto', 'continueto']
        .includes(item.kind));
      if (exits) break;
    }
    return lowered;
  }

  // How a writable window's name is used.
  function windowUse(node) {
    let child = node;
    let parent = node.parent;
    while (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) {
      child = parent;
      parent = parent.parent;
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === child) {
      const outer = parent.parent;
      const assigned = ts.isBinaryExpression(outer) && outer.left === parent
        && outer.operatorToken.kind >= K.FirstAssignment && outer.operatorToken.kind <= K.LastAssignment;
      const stepped = (ts.isPrefixUnaryExpression(outer) || ts.isPostfixUnaryExpression(outer))
        && (outer.operator === K.PlusPlusToken || outer.operator === K.MinusMinusToken);
      return assigned || stepped ? 'write' : 'read';
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      const name = parent.name.text;
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (call && ['set', 'fill', 'copyWithin', 'sort', 'reverse'].includes(name)) return 'write';
      if (name === 'length' || name === 'byteLength') return 'read';
      if (call && ['slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at'].includes(name)) return 'read';
      return 'escape';
    }
    // An argument: a function that changes its parameter writes through the window; a built-in
    // reads it (except those that fill their argument).
    if (ts.isCallExpression(parent) && parent.arguments.includes(child)) {
      const position = parent.arguments.indexOf(child);
      const declaration = checker.getResolvedSignature(parent)?.declaration;
      if (declaration && isDefaultLibrary(declaration.getSourceFile())) {
        const name = ts.isPropertyAccessExpression(parent.expression) ? parent.expression.name.text : '';
        return ['getRandomValues', 'encodeInto'].includes(name) ? 'write' : 'read';
      }
      if (declaration && mutatedParams.has(declaration)) return mutatedParams.get(declaration).has(position) ? 'write' : 'read';
      const signature = fnOf(valueType(typeAt(parent.expression)) ?? '');
      if (signature) return signature.params[position]?.startsWith('mut<') ? 'write' : 'read';
      return 'escape';
    }
    if (ts.isForOfStatement(parent) && parent.expression === child || ts.isSpreadElement(parent)) return 'read';
    return 'escape';
  }

  function statementsIr(node, locals, result, inLoop = false) {
    const block = (child, nestedInLoop = inLoop) => {
      const nested = new Map(locals);
      const statements = ts.isBlock(child) ? child.statements : [child];
      return lowerList(statements, nested, result, nestedInLoop);
    };
    if (ts.isVariableStatement(node)) {
      ensureModifiers(node, []);
      if (host.moduleBinding(node)) return [];
      return declarationsIr(node.declarationList, locals);
    }
    if (ts.isExpressionStatement(node)) {
      const js = interop.update(node.expression, locals);
      if (js) return js;
      const call = stripParens(node.expression);
      // `a && f();` / `a || f();` as statements: `f()` runs when `a` is truthy (falsy).
      if (ts.isBinaryExpression(call) && (call.operatorToken.kind === K.AmpersandAmpersandToken || call.operatorToken.kind === K.BarBarToken)) {
        const test = condition(call.left, locals);
        const ir = call.operatorToken.kind === K.AmpersandAmpersandToken ? test.ir : { kind: 'unary', op: '!', value: test.ir };
        if (constantOf(ir) !== undefined) return constantOf(ir) ? updateIr(call.right, locals) : [];
        return [{ kind: 'if', test: ir, yes: updateIr(call.right, locals) }];
      }
      const fallback = fallbackCall(call, locals, true);
      if (fallback) return [fallback.statement];
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
          && call.expression.name.text === 'forEach' && !q(call.expression) && !q(call)
          && collectionType(call.expression.expression)) {
        return mapForEach(call, locals);
      }
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
          && call.expression.name.text === 'forEach') {
        const lowered = callbackCall(call, locals);
        if (lowered) return [lowered.ir];
      }
      return updateIr(node.expression, locals, node);
    }
    if (ts.isForStatement(node)) {
      const scope = new Map(locals);
      const init = !node.initializer ? []
        : ts.isVariableDeclarationList(node.initializer) ? declarationsIr(node.initializer, scope)
        : updateIr(node.initializer, scope);
      let test;
      if (node.condition && stripParens(node.condition).kind !== ts.SyntaxKind.TrueKeyword) {
        test = condition(node.condition, scope);
        if (test.type !== 'bool') fail(node.condition, 'for requires a boolean condition');
      }
      const update = node.incrementor ? updateIr(node.incrementor, scope) : [];
      const bodyScope = new Map(scope);
      const body = lowerList((ts.isBlock(node.statement) ? node.statement.statements : [node.statement]), bodyScope, result, true);
      return [{ kind: 'for', init, test: test?.ir ?? null, update, body }];
    }
    if (ts.isForInStatement(node)) {
      // `for (const key in dict)`: the keys present when the loop starts, in JavaScript's order,
      // skipping a key deleted before the loop reaches it (dictionaries have no inherited
      // enumerable keys).
      const list = node.initializer;
      const target = ts.isIdentifier(list) && locals.get(referenced(list));
      if (target && !(target.mutable || target.cell)) fail(list, 'for...in needs a writable local');
      if (!target && (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1 || !ts.isIdentifier(list.declarations[0].name)
          || list.declarations[0].type || !(list.flags & ts.NodeFlags.BlockScoped))) fail(list, 'for...in requires a local name or one const or let binding');
      if (!isPure(node.expression)) fail(node.expression, 'for...in requires a variable or property read');
      const input = expression(node.expression, locals);
      if (!dictOf(input.type)) fail(node.expression, 'for...in requires a dictionary');
      const again = expression(node.expression, locals);
      const bodyScope = new Map(locals);
      const mutable = !target && (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let;
      const local = target ? { name: '__tsr_key' + chainCount++ } : bindLocal(list.declarations[0].name, { type: 'text', mutable }, bodyScope);
      const body = lowerList((ts.isBlock(node.statement) ? node.statement.statements : [node.statement]), bodyScope, result, true);
      if (target) {
        // The original binding keeps its value for an empty enumeration
        // and is only written for keys that still exist when visited.
        const value = coerce({ type: 'text', ir: { kind: 'variable', name: local.name } }, target.type, list);
        body.unshift(target.cell
          ? { kind: 'expr', value: { kind: 'cellset', cell: { kind: 'variable', name: target.name }, value } }
          : { kind: 'assign', name: target.name, op: '=', value });
      }
      generators.checkSuspendedLoop(node, input.ir);
      const present = { kind: 'dicthas', input: again.ir, key: { kind: 'variable', name: local.name }, inherited: false };
      return [{ kind: 'forof', name: local.name, mutable, input: { kind: 'dictkeys', input: input.ir }, body: [{ kind: 'if', test: present, yes: body }] }];
    }
    if (ts.isForOfStatement(node)) {
      const overMap = !node.awaitModifier && mapLoop(node, locals, result);
      if (overMap) return overMap;
      const list = node.initializer;
      const pattern = ts.isVariableDeclarationList(list) && list.declarations.length === 1
        && ts.isArrayBindingPattern(list.declarations[0].name) ? list.declarations[0].name : undefined;
      const fields = ts.isVariableDeclarationList(list) && list.declarations.length === 1
        && ts.isObjectBindingPattern(list.declarations[0].name) ? list.declarations[0].name : undefined;
      if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1
          || !(ts.isIdentifier(list.declarations[0].name) || pattern || fields) || list.declarations[0].type) {
        fail(list, 'for...of requires one const or let binding');
      }
      const scope = list.flags & ts.NodeFlags.BlockScoped;
      if (scope !== ts.NodeFlags.Const && scope !== ts.NodeFlags.Let) fail(list, 'for...of requires const or let');
      // `array.entries()`, `array.keys()`, `array.values()`: the array, with the index counted.
      let iteratedNode = node.expression;
      let arrayMethod;
      if (!node.awaitModifier) {
        const call = stripParens(node.expression);
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && !q(call) && !q(call.expression)
            && !call.arguments.length && ['entries', 'keys', 'values'].includes(call.expression.name.text)
            && elementOf(unshared(valueType(typeAt(call.expression.expression))))) {
          arrayMethod = call.expression.name.text;
          iteratedNode = call.expression.expression;
        }
      }
      let input = expression(iteratedNode, locals);
      // `for await` over an async iterator written by hand: its own next() and return().
      const methods = node.awaitModifier && asyncClassIterator(input, node.expression);
      if (!methods) input = classIterator(input, node.expression) ?? input;
      // `for await`: an async iterator (an array or sync iterator through an async-from-sync
      // iterator), whose results the loop awaits.
      if (node.awaitModifier && !methods) input = generators.asyncIterable(input, node.expression);
      const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
      if (input.type === DYN && !node.awaitModifier) {
        if (fields || arrayMethod || pattern?.elements.some(item => !ts.isOmittedExpression(item)
            && (!ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer))) {
          fail(list, 'for...of over a dynamically typed array binds one name or [names]');
        }
        const bodyScope = new Map(locals);
        const mutable = scope === ts.NodeFlags.Let;
        const counter = { array: '__tsr_dyn_array' + forOfEntries++, index: '__tsr_dyn_index' + forOfEntries++ };
        const name = pattern ? '__tsr_entry' + forOfEntries++
          : bindLocal(list.declarations[0].name, { type: DYN, mutable }, bodyScope).name;
        const parts = pattern?.elements.map(item => ts.isOmittedExpression(item) ? undefined
          : bindLocal(item.name, { type: DYN, mutable }, bodyScope));
        return dynamic.forOf(input, { name, mutable, parts }, lowerList(statements, bodyScope, result, true), counter);
      }
      if (yieldedOf(input.type) || node.awaitModifier) {
        // An iterator: `next()` until it is done, `return()` when the body leaves early.
        const element = methods ? methods.yields : generatorParts(input.type).yields;
        const bodyScope = new Map(locals);
        const mutable = scope === ts.NodeFlags.Let;
        const unpacked = [];
        let name;
        if (pattern || fields) {
          if (mutable) fail(list, 'destructuring for...of bindings must be const');
          name = '__tsr_entry' + forOfEntries++;
          bodyScope.set(Symbol(name), { name, type: element, mutable: false, parameter: true });
          const entry = { type: element, ir: { kind: 'variable', name } };
          if (fields && recordOf(element)) unpacked.push(...objectPattern(fields, entry, false, bodyScope));
          else if (pattern && tupleOf(element)) unpacked.push(...tuplePattern(pattern, entry, false, bodyScope));
          else if (pattern && elementOf(element)) {
            unpacked.push(...arrayPattern({ name: pattern, initializer: ts.factory.createIdentifier(name) }, entry, false, bodyScope));
          } else fail(pattern ?? fields, 'for...of destructuring requires record or tuple values');
        } else {
          name = bindLocal(list.declarations[0].name, { type: element, mutable }, bodyScope).name;
        }
        const body = [...unpacked, ...lowerList(statements, bodyScope, result, true)];
        if (methods) return generators.forAwaitMethods(input, methods, { name, mutable }, body);
        return generators.forOf(input, { name, mutable }, body);
      }
      // A string iterates its code points, each a string (computed once: strings are values).
      if (input.type === 'text') input = { type: arrayOf('text'), ir: { kind: 'textop', op: 'codepoints', input: input.ir, args: [] } };
      const element = input.type === 'bytes' || numericTyped(input.type) ? 'f64' : elementOf(input.type);
      if (!element) fail(node.expression, 'for...of requires an array, a typed array or a string');
      const iterated = ts.isIdentifier(iteratedNode) && checker.getSymbolAtLocation(iteratedNode);
      if (arrayMethod === 'entries' || arrayMethod === 'keys') {
        // Each step binds the index (a number) and, for entries(), the element.
        if (scope !== ts.NodeFlags.Const) fail(list, `for...of over ${arrayMethod}() requires a const binding`);
        const declared = list.declarations[0].name;
        let indexName;
        let elementName;
        if (arrayMethod === 'keys') {
          if (!ts.isIdentifier(declared)) fail(declared, 'for...of over keys() binds one name');
          indexName = declared;
        } else {
          if (!pattern || pattern.elements.length > 2 || pattern.elements.some(item => !ts.isOmittedExpression(item)
              && (!ts.isIdentifier(item.name) || item.dotDotDotToken || item.initializer))) {
            fail(declared, 'for...of over entries() binds [index, element] names');
          }
          const [first, second] = pattern.elements;
          if (first && !ts.isOmittedExpression(first)) indexName = first.name;
          if (second && !ts.isOmittedExpression(second)) elementName = second.name;
        }
        const bodyScope = new Map(locals);
        const counter = '__tsr_index' + forOfEntries++;
        const prefix = [];
        if (indexName) {
          const index = bindLocal(indexName, { type: 'f64', mutable: false }, bodyScope);
          prefix.push({ kind: 'let', name: index.name, type: 'f64', mutable: false, value: { kind: 'variable', name: counter } });
        }
        prefix.push({ kind: 'assign', name: counter, op: '+=', value: { kind: 'literal', type: 'f64', value: '1' } });
        let name;
        if (elementName) {
          name = bindLocal(elementName, { type: element, mutable: false }, bodyScope).name;
        } else {
          name = '__tsr_entry' + forOfEntries++;
          bodyScope.set(Symbol(name), { name, type: element, mutable: false, parameter: true });
        }
        if (iterated) iterating.add(iterated);
        try {
          const body = [...prefix, ...lowerList(statements, bodyScope, result, true)];
          generators.checkSuspendedLoop(node, input.ir);
          const start = { kind: 'let', name: counter, type: 'f64', mutable: true, value: { kind: 'literal', type: 'f64', value: '0' } };
          if (!elementName) {
            // Only the indices: a counting loop (the body cannot change the array's length).
            if (!isPure(iteratedNode)) fail(iteratedNode, `for...of over ${arrayMethod}() needs a variable or property read`);
            body.splice(body.indexOf(prefix.at(-1)), 1);
            return [{ kind: 'for', init: [start], update: [prefix.at(-1)], body,
              test: { kind: 'binary', op: '<', left: { kind: 'variable', name: counter },
                right: { kind: 'arraylength', input: input.ir } } }];
          }
          return [start, { kind: 'forof', name, mutable: false, input: input.ir, body }];
        } finally {
          if (iterated) iterating.delete(iterated);
        }
      }
      const bodyScope = new Map(locals);
      const mutable = scope === ts.NodeFlags.Let;
      let local;
      const unpacked = [];
      if (fields) {
        // `for (const { a, b } of records)`: each element is destructured like a const declaration.
        if (mutable) fail(list, 'destructuring for...of bindings must be const');
        if (!recordOf(element)) fail(fields, 'for...of destructuring of fields requires record elements');
        const name = '__tsr_entry' + forOfEntries++;
        local = { name };
        bodyScope.set(Symbol(name), { name, type: element, mutable: false, parameter: true });
        unpacked.push(...objectPattern(fields, { type: element, ir: { kind: 'variable', name } }, false, bodyScope));
      } else if (pattern) {
        // `for (const [a, b] of pairs)`: each element is destructured like a const declaration.
        if (mutable) fail(list, 'destructuring for...of bindings must be const');
        const name = '__tsr_entry' + forOfEntries++;
        local = { name };
        bodyScope.set(Symbol(name), { name, type: element, mutable: false, parameter: true });
        const entry = { type: element, ir: { kind: 'variable', name } };
        if (tupleOf(element)) unpacked.push(...tuplePattern(pattern, entry, false, bodyScope));
        else if (element === 'match') unpacked.push(...matchPattern(pattern, entry, bodyScope));
        else if (!elementOf(element)) fail(pattern, 'for...of destructuring requires array or tuple elements');
        else unpacked.push(...arrayPattern({ name: pattern, initializer: ts.factory.createIdentifier(name) }, entry, false, bodyScope));
      } else {
        local = bindLocal(list.declarations[0].name, { type: element, mutable }, bodyScope);
      }
      if (iterated) iterating.add(iterated);
      try {
        const body = [...unpacked,
          ...lowerList((ts.isBlock(node.statement) ? node.statement.statements : [node.statement]), bodyScope, result, true)];
        generators.checkSuspendedLoop(node, input.ir);
        return [{ kind: 'forof', name: local.name, mutable, input: input.ir, body }];
      } finally {
        if (iterated) iterating.delete(iterated);
      }
    }
    if (ts.isReturnStatement(node)) {
      if (!node.expression && result === 'void') return [{ kind: 'return', value: { kind: 'void' } }];
      if (!node.expression && result === 'unit') return [{ kind: 'return', value: UNIT }];
      if (!node.expression) {
        if (!definedOf(result)) fail(node, 'expected a return value');
        return [{ kind: 'return', value: { kind: 'undefined', type: result } }];
      }
      const projected = promises.getterReturn(node, locals, result);
      if (projected) return projected;
      const awaited = generators.asyncReturn(node, locals, result);
      if (awaited) return [{ kind: 'return', value: awaited }];
      const adopted = promises.returnedThenable(node.expression, locals, result);
      if (adopted) return [{ kind: 'return', value: adopted }];
      if (truthyReturn) return [{ kind: 'return', value: callbackReturn(node.expression, locals, result) }];
      // `return (x ??= v)`: the assignment, then the value.
      const settled = settleLogical(node.expression, locals);
      const view = viewReturn(node.expression, locals, result);
      if (view) return [...settled, { kind: 'return', value: coerce(view, result, node.expression) }];
      const value = expression(node.expression, locals);
      // A void call still runs, even if the final bare return is removed.
      if (result === 'void' && value.type === 'void') {
        if (value.ir && value.ir.kind !== 'void') settled.push({ kind: 'expr', value: value.ir });
        return [...settled, { kind: 'return', value: { kind: 'void' } }];
      }
      // `return f()` of a call that never returns: the call alone (nothing is returned).
      if (value.type === 'never') return [...settled, { kind: 'expr', value: { kind: 'diverge', value: value.ir, type: 'void' } }];
      return [...settled, { kind: 'return', value: coerce(returned(value, node.expression), result, node.expression) }];
    }
    if (ts.isIfStatement(node)) {
      const test = condition(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'if requires a boolean condition');
      if (constantOf(test.ir) !== undefined) {
        // Only the branch this instance takes is compiled.
        const live = constantOf(test.ir) ? node.thenStatement : node.elseStatement;
        const statements = live ? block(live) : [];
        return statements.some(statement => statement.kind === 'let') ? [{ kind: 'if', test: TRUE, yes: statements }] : statements;
      }
      const ir = { kind: 'if', test: test.ir, yes: block(node.thenStatement) };
      if (node.elseStatement) ir.no = block(node.elseStatement);
      return [ir];
    }
    if (ts.isEmptyStatement(node)) return [];
    if (ts.isDoStatement(node)) {
      // `do body while (test)`: a loop whose test is a flag, true at first; the condition is
      // evaluated after the body and after every `continue`, and may assign (`(x = x.next)`).
      const name = '__tsr_again_' + (++assignedCount);
      const body = block(node.statement, true);
      const update = conditionStatements(node.expression, locals, name);
      return [{ kind: 'for', init: [{ kind: 'let', name, type: 'bool', mutable: true, value: TRUE }],
        test: { kind: 'variable', name }, update, body }];
    }
    if (ts.isWhileStatement(node)) {
      // `while (true)` is a loop without a test (Rust's `loop`, which never completes without a `break`).
      if (stripParens(node.expression).kind === ts.SyntaxKind.TrueKeyword) {
        return [{ kind: 'for', init: [], test: null, update: [], body: block(node.statement, true) }];
      }
      const test = condition(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'while requires a boolean condition');
      // `while (true)` is `for (;;)`: a loop that only a jump leaves.
      if (constantOf(test.ir) === true) return [{ kind: 'for', init: [], update: [], body: block(node.statement, true) }];
      return [{ kind: 'while', test: test.ir, body: block(node.statement, true) }];
    }
    if (ts.isSwitchStatement(node)) return switchIr(node, locals, result, inLoop);
    if (ts.isFunctionDeclaration(node) && node.name && node.body) return [localClosure(node.name, node, locals)];
    if (ts.isTryStatement(node)) return [tryIr(node, locals, result, inLoop)];
    if (ts.isThrowStatement(node)) {
      const thrown = stripParens(node.expression);
      const caught = ts.isIdentifier(thrown) && locals.get(checker.getSymbolAtLocation(thrown));
      if (caught?.caught) return [{ kind: 'rethrow', name: caught.name }];
      return [{ kind: 'throw', value: promises.errorValue(thrown, locals, 'throw') }];
    }
    if ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label) {
      // The checker resolved the label to an enclosing statement of this function.
      return [{ kind: ts.isBreakStatement(node) ? 'breakto' : 'continueto', label: node.label.text }];
    }
    if (ts.isLabeledStatement(node)) return labeledIr(node, locals, result, inLoop);
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      if (ts.isBreakStatement(node) && inLoop?.label) {
        inLoop.used = true;
        return [{ kind: 'breakto', label: inLoop.label }];
      }
      const target = inLoop === true || inLoop?.loop;
      if (!target || node.label) fail(node, 'only unlabelled break/continue inside a supported loop are allowed');
      return [{ kind: ts.isBreakStatement(node) ? 'break' : 'continue' }];
    }
    if (ts.isClassDeclaration(node)) fail(node, LOCAL_CLASS.replace('class expressions are', 'class declarations in functions are'));
    fail(node, 'unsupported statement: ' + K[node.kind]);
  }

  // Collection parameters each function changes (push, keyed set, or passing them on to a
  // parameter that changes): these are `&mut`, so caller and callee share the value as in
  // JavaScript. Computed to a fixpoint over the call graph before any body is lowered.
  {
    const implementations = [...callables.values()].map(({ binding, implementation }) => ({ binding, implementation }));
    const paramIndex = (implementation, node) => {
      node = byteAlias(node) ?? node;
      if (!ts.isIdentifier(node)) return -1;
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      return declaration && ts.isParameter(declaration) && declaration.parent === implementation
        ? implementation.parameters.indexOf(declaration) : -1;
    };
    const classImplementations = [...new Set([...classList.flatMap(info => [info.ctor,
      ...info.methods.flatMap(member => member.kind === 'method' ? [member.decl] : [member.get, member.set])]),
    ...genericTemplates.flatMap(template => template.node.members.filter(member => ts.isConstructorDeclaration(member)
      || ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)))])]
      .filter(decl => decl?.body);
    implementations.push(...classImplementations.map(implementation => ({ implementation })));
    // Nested function declarations: the parameters one changes are lent to it (`mut<T>` in its
    // function type, as for a function value), so calls to it change their arguments in place.
    const nested = [];
    for (const { implementation } of [...implementations]) {
      (function find(node) {
        if (node !== implementation && ts.isFunctionDeclaration(node) && node.name && node.body
            && !node.asteriskToken && !node.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) {
          nested.push({ implementation: node });
        }
        ts.forEachChild(node, find);
      })(implementation);
    }
    implementations.push(...nested);
    // Field initializers (`step: Step = push`): a module function given to a function type there
    // tells the type which parameters it changes, as anywhere else.
    const initializers = classList.flatMap(info => info.node.members)
      .filter(member => ts.isPropertyDeclaration(member) && member.initializer)
      .map(member => ({ implementation: { parameters: [], body: member.initializer } }));
    implementations.push(...initializers);
    for (const { implementation } of implementations) mutatedParams.set(implementation, new Set());
    for (const { implementation } of nested) mutSlots.set(implementation, mutatedParams.get(implementation));
    let changed = true;
    while (changed) {
      changed = false;
      for (const { implementation } of implementations) {
        const mutated = mutatedParams.get(implementation);
        const mark = index => {
          if (index >= 0 && !mutated.has(index)) {
            mutated.add(index);
            changed = true;
          }
        };
        (function scan(node) {
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
              && (node.expression.name.text === 'push' || node.expression.name.text === 'splice' || node.expression.name.text === 'pop' && !node.arguments.length
                && elementOf(unshared(valueType(checker.getTypeAtLocation(node.expression.expression))) ?? ''))) {
            mark(paramIndex(implementation, node.expression.expression));
          }
          if (changesMap(node)) mark(paramIndex(implementation, changedMap(node)));
          const typed = typedMutation(node);
          if (typed) mark(paramIndex(implementation, typed));
          const view = viewWrite(node);
          if (view) mark(paramIndex(implementation, viewBacking(view) ?? view));
          if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
              && (ts.isElementAccessExpression(node.left) || ts.isPropertyAccessExpression(node.left))) {
            mark(paramIndex(implementation, node.left.expression));
          }
          if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
            let operand = node.operand;
            while (ts.isParenthesizedExpression(operand) || ts.isNonNullExpression(operand)) operand = operand.expression;
            if (ts.isElementAccessExpression(operand) || ts.isPropertyAccessExpression(operand)) {
              mark(paramIndex(implementation, stripParens(operand.expression)));
            }
          }
          if (ts.isCallExpression(node)) {
            const calleeMutated = changedArguments(node);
            node.arguments.forEach((arg, index) => {
              if (calleeMutated.has(index)) mark(paramIndex(implementation, arg));
            });
          }
          if (ts.isIdentifier(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
            // A module function used as a value: the function type's changed parameters are
            // the ones the function changes.
            const fn = funcs.get(targetSymbol(node));
            const own = fn && !fn.generic && mutatedParams.get(fn.declaration);
            const declaration = own && signatureDeclaration(checker.getContextualType(node));
            if (declaration) {
              if (!mutSlots.has(declaration)) mutSlots.set(declaration, new Set());
              const slots = mutSlots.get(declaration);
              for (const index of own) {
                if (!slots.has(index)) {
                  slots.add(index);
                  changed = true;
                }
              }
              for (const index of slots) {
                if (!own.has(index)) {
                  own.add(index);
                  changed = true;
                }
              }
            }
          }
          ts.forEachChild(node, scan);
        })(implementation.body);
      }
    }
    // So do fields holding function values (`step: Step | undefined`).
    for (const info of classList) {
      for (const field of [...info.fields, ...info.statics.values()]) {
        if (!field.decl || field.kind !== 'field' && field.kind !== 'static' || !field.type.includes('func<')) continue;
        const symbol = field.paramProperty
          ? checker.getSymbolsOfParameterPropertyDeclaration(field.paramProperty, field.key)
            .find(candidate => candidate.flags & ts.SymbolFlags.Property)
          : checker.getSymbolAtLocation(field.decl.name);
        let type = symbol && ownedType(checker.getTypeOfSymbol(symbol));
        if (type && field.decl.questionToken && !definedOf(type)) type = optionalOf(type);
        type = type && toFunc(type);
        if (type && !hasFn(type) && type !== field.type) field.type = type;
      }
    }
    // Function-typed parameters spell the parameters they change, known only now.
    for (const { binding, implementation } of implementations) {
      if (!binding || binding.generic || !binding.params.some(hasFn)) continue;
      const params = signatureOf(implementation).params;
      binding.params.forEach((type, index) => {
        if (hasFn(type)) binding.params[index] = params[index];
      });
    }
    // A Uint8Array parameter the function changes is owned bytes the caller lends mutably.
    // An async function keeps its parameters past its first `await`: its Uint8Array
    // parameters are owned copies too (an async call copies its array arguments).
    for (const { binding, implementation } of implementations) {
      if (!binding || binding.generic) continue;
      for (const index of mutatedParams.get(implementation)) {
        if (binding.params[index] === 'bytes') binding.params[index] = 'typed<u8>';
      }
      if (promises.isAsync(implementation)) {
        binding.params.forEach((type, index) => {
          if (type === 'bytes') binding.params[index] = 'typed<u8>';
        });
      }
    }
    for (const implementation of classImplementations) {
      for (const index of mutatedParams.get(implementation)) {
        const parameter = implementation.parameters[index];
        if (isCollection(valueType(checker.getTypeAtLocation(parameter)) ?? '')) {
          fail(parameter, 'methods and constructors cannot change array, dictionary, Map or Set parameters in place yet');
        }
      }
      mutatedParams.set(implementation, new Set());
    }
  }

  // The declaration of the one call signature of a function type.
  function signatureDeclaration(type) {
    const signatures = type?.getCallSignatures?.() ?? [];
    return signatures.length === 1 ? signatures[0].declaration : undefined;
  }

  // The argument positions a call changes in place: a module function's changed parameters,
  // or the changed parameters of a function value's type.
  function changedArguments(call) {
    const callee = funcs.get(targetSymbol(call.expression));
    if (callee) return mutatedParams.get(callee.declaration) ?? NO_CHANGES;
    return mutSlots.get(signatureDeclaration(checker.getTypeAtLocation(call.expression))) ?? NO_CHANGES;
  }

  // `x.set(...)`, `x.add(...)`, `x.delete(...)` or `x.clear()` on a Map or Set `x`, possibly
  // chained (`x.set(a, 1).set(b, 2)`); `changedMap` finds `x`.
  function changedMap(node) {
    let receiver = stripParens(node.expression.expression);
    while (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression)
        && ['set', 'add'].includes(receiver.expression.name.text)) receiver = stripParens(receiver.expression.expression);
    return receiver;
  }
  function changesMap(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || !['set', 'add', 'delete', 'clear'].includes(node.expression.name.text)) return false;
    const receiver = changedMap(node);
    return ts.isIdentifier(receiver) && COLLECTIONS.has(checker.getTypeAtLocation(receiver).symbol?.name);
  }


  // ---- Classes ----
  // Class instances are objects with identity: every class of one hierarchy lowers to the
  // shared handle type of its root (`class<Root>`, an `Arc<RwLock<..>>` in Rust). Methods,
  // accessors and constructors become module functions taking the object as `this`; overridden
  // members dispatch through generated functions that test the object's class.
  function classOf(type) { return /^class<(.*)>$/u.exec(type ?? '')?.[1]; }
  function objectOf(type) { return classOf(definedOf(type) ?? type); }
  // An object handle compared and tested as a whole: a class instance or a Date.
  function handleOf(type) {
    const plain = definedOf(type) ?? type;
    return objectOf(type) || sharedRecordOf(type) || (plain === 'date' || plain === 'regexp' ? plain : undefined);
  }
  function classType(info) { return `class<${info.root.name}>`; }
  function snake(text) {
    return text.replace(/^#/u, '').replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
      .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1_$2').toLowerCase().replace(/[^a-z0-9_]/gu, '_');
  }

  function className(text) {
    let base = text.replace(/[^A-Za-z0-9]/gu, '');
    base = /^[A-Z]/u.test(base) ? base : /^[a-z]/u.test(base) ? base[0].toUpperCase() + base.slice(1) : 'Class' + base;
    if (base.endsWith('TsrObject')) base += 'Class';
    let name = base;
    for (let n = 2; recordNames.has(name); n++) name = base + n;
    recordNames.add(name);
    return name;
  }

  function memberFnName(base) {
    const taken = candidate => takenFnNames.has(candidate)
      || [...funcs.values(), ...symbols.values()].some(other => other.name === candidate || other.irName === candidate);
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base}_${n}`;
    takenFnNames.add(name);
    return name;
  }

  // A module-level `const Name = class { ... }` (or a `let` nothing assigns again): the class
  // named by its binding.
  function classExpressionOf(declaration) {
    const initializer = declaration.initializer && stripParens(declaration.initializer);
    if (!initializer || !ts.isClassExpression(initializer) || !ts.isIdentifier(declaration.name)
        || !ts.isVariableStatement(declaration.parent.parent) || !ts.isSourceFile(declaration.parent.parent.parent)) return undefined;
    const scoped = declaration.parent.flags & ts.NodeFlags.BlockScoped;
    if (scoped === ts.NodeFlags.Const) return initializer;
    return scoped === ts.NodeFlags.Let && !moduleLetReassigned(declaration) ? initializer : undefined;
  }
  // Whether any code of the compiled modules assigns a module-level `let` after its declaration.
  function moduleLetReassigned(declaration) {
    if (reassignedLets.has(declaration)) return reassignedLets.get(declaration);
    const symbol = checker.getSymbolAtLocation(declaration.name);
    let found = false;
    for (const module of modules.keys()) {
      (function scan(node) {
        if (found) return;
        if (ts.isIdentifier(node) && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol) {
          // Up through destructuring patterns (`[C] = ...`, `({ C } = ...)`) to what they assign.
          let target = node;
          while (ts.isParenthesizedExpression(target.parent) || ts.isArrayLiteralExpression(target.parent)
              || ts.isObjectLiteralExpression(target.parent) || ts.isShorthandPropertyAssignment(target.parent)
              || ts.isPropertyAssignment(target.parent) && target.parent.initializer === target || ts.isSpreadElement(target.parent)
              || ts.isSpreadAssignment(target.parent)) target = target.parent;
          const parent = target.parent;
          const written = ts.isBinaryExpression(parent) && parent.left === target && ts.isAssignmentOperator(parent.operatorToken.kind)
            || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
              && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
            || (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === target;
          if (written) found = true;
        }
        ts.forEachChild(node, scan);
      })(module);
    }
    reassignedLets.set(declaration, found);
    return found;
  }

  function declareClass(node, moduleIndex, exported, binding = undefined) {
    if (binding) {
      // The constant and the class expression (whose instances' type names it) are one class.
      const symbol = checker.getTypeAtLocation(node).symbol;
      const constant = checker.getSymbolAtLocation(binding.name);
      if (!symbol || !constant || classBySymbol.has(symbol)) fail(node, 'unresolved class expression');
      if (node.typeParameters?.length) fail(node, 'generic class expressions are unsupported');
      for (const modifier of node.modifiers ?? []) if (ts.isDecorator(modifier)) fail(modifier, 'decorators are unsupported');
      const info = { node, symbol, tsName: binding.name.text, name: className(binding.name.text), moduleIndex, exported,
        abstract: false, fields: [], members: new Map(), statics: new Map(), redeclared: [], methods: [] };
      classBySymbol.set(symbol, info);
      classBySymbol.set(constant, info);
      classByNode.set(node, info);
      classList.push(info);
      return;
    }
    const tsName = node.name?.text ?? 'default';
    for (const modifier of node.modifiers ?? []) {
      if (ts.isDecorator(modifier)) fail(modifier, 'decorators are unsupported');
      if (modifier.kind !== K.ExportKeyword && modifier.kind !== K.DefaultKeyword && modifier.kind !== K.AbstractKeyword) {
        fail(modifier, 'unsupported class modifier: ' + modifier.getText());
      }
    }
    const symbol = node.name ? checker.getSymbolAtLocation(node.name) : defaultExportOf(node.getSourceFile());
    if (!symbol || classBySymbol.has(symbol)) fail(node.name ?? node, 'duplicate or unresolved class: ' + tsName);
    if (node.typeParameters?.length) {
      // A template: compiled once per distinct list of type arguments, like a generic function.
      const template = { node, symbol, tsName, moduleIndex, exported, generic: true,
        typeParams: node.typeParameters.map(parameter => checker.getTypeAtLocation(parameter)), instances: new Map(),
        abstract: Boolean(node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword)) };
      classBySymbol.set(symbol, template);
      classByNode.set(node, template);
      genericTemplates.push(template);
      // Static members belong to the class, which every instantiation shares (their types cannot
      // name the type parameters): they are compiled once, as the members of a class of statics.
      if (node.members.some(isStaticMember)) {
        const name = className(tsName);
        template.statics = { node, tsName, name, moduleIndex, exported, abstract: true, fields: [],
          members: new Map(), statics: new Map(), redeclared: [], methods: [], staticsOf: template, based: true, depth: 0 };
        template.statics.root = template.statics;
      }
      for (const member of node.members) {
        if (isStaticMember(member)) continue;
        genericDecls.set(member, template);
        if (ts.isConstructorDeclaration(member)) {
          for (const param of member.parameters) if (ts.getModifiers(param)?.length) genericDecls.set(param, template);
        }
      }
      return;
    }
    const info = { node, symbol, tsName, name: className(tsName), moduleIndex, exported,
      abstract: Boolean(node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword)),
      fields: [], members: new Map(), statics: new Map(), redeclared: [], methods: [] };
    classBySymbol.set(symbol, info);
    classByNode.set(node, info);
    classList.push(info);
  }

  function isStaticMember(member) {
    return ts.isClassStaticBlockDeclaration(member) || Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
  }

  // The compiled class of a class instance type: the class, or the instance of a generic
  // class for the type's arguments (undefined when an argument has no compiler type).
  function classOfType(type, node) {
    const info = type?.symbol && classBySymbol.get(type.symbol);
    if (!info?.generic) return info;
    const references = type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [];
    if (references.length < info.typeParams.length) return undefined;
    const args = references.slice(0, info.typeParams.length).map(argument => valueType(argument));
    if (args.some(argument => !argument)) return undefined;
    return genericInstance(info, args, node);
  }

  // The class compiled from a generic class for value types `args`: its fields, members and
  // signatures are those of the template with each type parameter replaced by its argument.
  function genericInstance(template, args, node) {
    const key = JSON.stringify(args);
    const known = template.instances.get(key);
    if (known) return known;
    if (template.instances.size >= 32) fail(node ?? template.node, 'too many instantiations of a generic class');
    const extendsClause = template.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword);
    if (classesLowering && (extendsClause || template.extended)) {
      // Overriding dispatch is decided as calls are lowered, so the classes of a hierarchy
      // must all be known by then.
      fail(node ?? template.node, `${template.tsName} belongs to a class hierarchy, so it must be instantiated with concrete types outside generic code`);
    }
    const suffix = args.map(type => type.split(/[^A-Za-z0-9]+/u).filter(Boolean)
      .map(part => part[0].toUpperCase() + part.slice(1)).join('')).join('');
    const own = new Map(template.typeParams.map((parameter, index) => [parameter, args[index]]));
    const info = { node: template.node, symbol: template.symbol, tsName: template.tsName,
      name: className(template.tsName + 'Of' + suffix), moduleIndex: template.moduleIndex, exported: false,
      abstract: template.abstract, fields: [], members: new Map(), statics: new Map(), redeclared: [], methods: [],
      template, typeArgs: args, memberByDecl: new Map(), subst: own };
    template.instances.set(key, info);
    const saved = typeSubst;
    typeSubst = new Map([...saved, ...own]);
    try {
      resolveBase(info);
    } finally {
      typeSubst = saved;
    }
    info.subst = new Map([...(info.base?.subst ?? []), ...own]);
    classList.push(info);
    placeClass(info);
    if (membersReady) finishClass(info);
    pendingClasses.push(info);
    return info;
  }

  // The compiled class an `extends` names (a generic base instantiated for its arguments).
  function resolveBase(info) {
    if (info.based || info.synthetic) return;
    info.based = true;
    const extend = info.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword);
    if (!extend) return;
    const [heritage] = extend.types;
    const target = heritage.expression;
    if (ts.isIdentifier(target) && target.text === 'Array' && builtin(target)) {
      arrayClass(info, heritage);
      return;
    }
    if (ts.isIdentifier(target) && builtin(target)) {
      if (target.text !== 'Error') {
        fail(heritage, `subclassing the built-in ${target.text} is unsupported (only Error can be extended)`);
      }
      info.base = errorClass();
      return;
    }
    const named = ts.isIdentifier(target) ? target : ts.isPropertyAccessExpression(target) ? target.name : undefined;
    let base = named && classBySymbol.get(canonical(checker.getSymbolAtLocation(named)));
    if (base?.generic) {
      base = classOfType(checker.getTypeAtLocation(heritage), heritage);
      if (!base) fail(heritage, 'unsupported type arguments of a generic base class');
    } else if (heritage.typeArguments?.length) {
      fail(heritage, 'extending a generic class is unsupported');
    }
    if (!base) {
      fail(heritage, 'extends must name a class declared in the compiled modules (mixins, class expressions and other values are unsupported)');
    }
    info.base = base;
  }

  // `class List extends Array<T>`: an object (with identity, like other class instances) holding
  // its elements in an array field. Array's members read that array, as a field read (a copy,
  // exact while the surrounding statement does not change it); `push` appends to it in place.
  function arrayClass(info, heritage) {
    if (info.template || info.synthetic) fail(heritage, 'a generic class extending Array is unsupported');
    if (info.extended) fail(info.node, 'extending a class that extends Array is unsupported');
    if (heritage.typeArguments?.length !== 1) fail(heritage, 'extends Array needs its element type: Array<T>');
    for (const member of info.node.members) {
      if (ts.isIndexSignatureDeclaration(member)) fail(member, 'an index signature of a class extending Array is unsupported');
      // `map`, `filter`, `slice` and the other methods making a new array construct it with the
      // class's constructor (Symbol.species): observable when the class has its own constructor
      // or a field initializer with an effect.
      if (ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member) && member.initializer
          && !member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword) && !isPure(member.initializer)
          && !ts.isArrayLiteralExpression(member.initializer) && !ts.isObjectLiteralExpression(member.initializer)) {
        info.speciesEffects ??= member;
      }
    }
    const declared = checker.getTypeFromTypeNode(heritage.typeArguments[0]);
    const element = ownedType(declared);
    if (!element || hasFn(element)) fail(heritage.typeArguments[0], 'unsupported element type: ' + unsupportedType(declared));
    const type = arrayOf(element);
    info.items = { kind: 'field', key: '[items]', ir: undefined, type, class: info, decl: heritage,
      initial: { kind: 'arrayliteral', type, items: [] } };
  }
  // The class extending Array whose instances a node evaluates to.
  function arrayClassAt(node) {
    // Unlike sort and fill, lib.es5 types reverse() as T[] even though it
    // returns the same object. Preserve the subclass for a chained call.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['sort', 'reverse', 'fill', 'copyWithin'].includes(node.expression.name.text)
        && isLibrary(checker.getSymbolAtLocation(node.expression.name))) {
      return arrayClassAt(node.expression.expression);
    }
    let type = checker.getTypeAtLocation(node);
    if (ts.isIdentifier(node) && checker.isArrayType(type)) {
      const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
      const init = decl && ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const) && decl.initializer;
      if (init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)
          && init.expression.name.text === 'reverse' && decl.end <= node.pos) return arrayClassAt(init);
    }
    if (type.flags & ts.TypeFlags.TypeParameter && type.isThisType) type = checker.getBaseConstraintOfType(type) ?? type;
    const info = type?.symbol && type.flags & ts.TypeFlags.Object && classBySymbol.get(type.symbol);
    return info?.items ? info : undefined;
  }
  // An instance of a class extending Array is typed as its array (`Array<T>`) where Array's
  // members are used.
  function arrayView(type) {
    if (type && type.flags & ts.TypeFlags.TypeParameter && type.isThisType) {
      const constraint = checker.getBaseConstraintOfType(type);
      if (constraint?.symbol && classBySymbol.get(constraint.symbol)?.items) type = constraint;
    }
    const info = type?.symbol && type.flags & ts.TypeFlags.Object && classBySymbol.get(type.symbol);
    if (!info?.items) return type;
    return checker.getBaseTypes(type).find(base => checker.isArrayType(base)) ?? type;
  }
  const ARRAY_MUTATORS = new Set(['pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
  // Array methods whose result is made by ArraySpeciesCreate: an instance of a subclass.
  const SPECIES_METHODS = new Set(['map', 'filter', 'slice', 'splice', 'concat', 'flat', 'flatMap']);
  // The object (a class extending Array) a call's receiver is, evaluated as an object.
  function arrayObject(receiver, info, locals) {
    itemsNode = receiver;
    let object;
    try {
      object = expression(receiver, locals);
    } finally {
      itemsNode = undefined;
    }
    if (classOf(object.type) !== info.root.name) fail(receiver, `expected a ${info.tsName}`);
    return object;
  }
  // Mutating Array methods change the subclass's elements field in place.
  // `statement` is set for an expression statement.
  function arrayClassCall(node, locals, statement) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || q(node.expression) || q(node)) return undefined;
    const name = node.expression.name.text;
    if (!ARRAY_MUTATORS.has(name) && name !== 'push') return undefined;
    const receiver = node.expression.expression;
    const info = arrayClassAt(receiver);
    if (!info || !arrayView(checker.getTypeAtLocation(receiver))) return undefined;
    const declarations = checker.getSymbolAtLocation(node.expression.name)?.declarations ?? [];
    if (!declarations.length || !declarations.every(decl => isDefaultLibrary(decl.getSourceFile()))) return undefined;
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const object = arrayObject(receiver, info, locals);
    const target = { kind: 'field', object: object.ir, field: info.items.ir };
    const element = elementOf(info.items.type);
    const values = (list, type) => list.map(arg => coerce(owned(expression(arg, locals), arg), type, arg));
    const number = arg => coerce(expression(arg, locals), 'f64', arg);
    const change = (op, lowered, type) => ({ type, ir: { kind: 'mutate', target, op, args: lowered } });
    switch (name) {
      case 'push':
        if (statement && !args.length) return { type: 'void', ir: undefined };
        return statement ? change('push', values(args, element), 'void') : change('pushlength', values(args, element), 'f64');
      case 'pop': case 'shift':
        if (args.length) fail(node, `${name} takes no arguments`);
        return change(name, [], elementRead(info.items.type));
      case 'unshift':
        return change('unshift', values(args, element), 'f64');
      case 'splice': {
        if (!statement && info.speciesEffects && !info.plainArraySpecies) {
          fail(node, `splice of a ${info.tsName} makes its result with the class's constructor (Symbol.species), which here has effects`);
        }
        if (!args.length) fail(node, 'splice needs a start index');
        const [start, count, ...items] = args;
        return change('splice', [number(start), { kind: 'literal', type: 'bool', value: String(Boolean(count)) },
          count && !isUndefined(count) ? number(count) : numberIr('f64', '0'), ...values(items, element)], info.items.type);
      }
      default:
    }
    // Methods returning `this` can be chained. Keep the receiver through the
    // mutation, including both the snapshot and write-back of sort/reverse.
    const held = '__tsr_list' + chainCount++;
    target.object = { kind: 'variable', name: held };
    const self = (op, values) => {
      const mutation = change(op, values, 'void').ir;
      return { type: statement ? 'void' : object.type, ir: { kind: 'bind', name: held, value: object.ir,
        ...(statement ? { then: mutation } : { effects: [mutation], then: target.object }) } };
    };
    const limit = end => end && !isUndefined(end) ? number(end) : numberIr('f64', 'Infinity');
    switch (name) {
      case 'copyWithin': {
        if (args.length < 2 || args.length > 3) fail(node, 'copyWithin takes a target, start and optional end');
        const [to, start, end] = args;
        return self('copywithin', [number(to), number(start), limit(end)]);
      }
      case 'fill': {
        if (!args.length || args.length > 3) fail(node, 'fill takes a value and an optional start and end');
        const [value, start, end] = args;
        return self('fill', [...values([value], element), start && !isUndefined(start) ? number(start) : numberIr('f64', '0'), limit(end)]);
      }
      case 'sort': case 'reverse': {
        // V8 sorts a copy of the elements and writes them back: a comparator reading the list
        // sees it unchanged, as it does here.
        if (name === 'reverse' && args.length) fail(node, 'reverse takes no arguments');
        if (args.length > 1) fail(node, 'sort takes at most a comparator');
        const ir = { kind: 'arraysort', input: { kind: 'load', target } };
        if (name === 'reverse') ir.reverse = true;
        else if (args.length) ir.callback = lowerCallback(args[0], locals, { element, result: 'f64', owner: 'sort' });
        else if (!['text', 'f64', 'bool'].includes(element)) {
          fail(node, 'sort without a comparator compares strings; supported for string, number and boolean arrays');
        }
        return self('writeback', [ir]);
      }
      default:
        fail(node, `${name} of a ${info.tsName} is unsupported`);
    }
  }
  // `list[i] = value` and `list.length = n` statements of an instance of a class extending Array.
  function arrayClassWrite(update, locals) {
    if (!ts.isBinaryExpression(update) || !ts.isAssignmentOperator(update.operatorToken.kind)) return undefined;
    const left = stripParens(update.left);
    const index = ts.isElementAccessExpression(left) && !q(left);
    const length = ts.isPropertyAccessExpression(left) && !q(left) && left.name.text === 'length';
    if (!index && !length) return undefined;
    const info = arrayClassAt(left.expression);
    if (!info) return undefined;
    if (update.operatorToken.kind !== K.EqualsToken) {
      fail(update, `compound assignment of ${length ? 'the length' : 'an element'} of a ${info.tsName} is unsupported; assign it (list[i] = value, list.length = n)`);
    }
    const object = arrayObject(left.expression, info, locals);
    const target = { kind: 'field', object: object.ir, field: info.items.ir };
    if (length) {
      const value = coerce(expression(update.right, locals), 'f64', update.right);
      return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'setlength', args: [value] } }];
    }
    const key = coerce(expression(left.argumentExpression, locals), 'f64', left.argumentExpression);
    const value = coerce(owned(expression(update.right, locals), update.right), elementOf(info.items.type), update.right);
    return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'setindex', args: [key, value] } }];
  }
  // `list.length`, `list[i]`, `list.map(...)`, `for (x of list)`, `[...list]`, `Array.from(list)`
  // of an instance of a class extending Array: its elements, read from its array field.
  let itemsNode;
  function arrayItems(node, locals) {
    if (node === itemsNode) return undefined;
    const parent = node.parent;
    if (!parent) return undefined;
    const member = ts.isPropertyAccessExpression(parent) && parent.expression === node
      && checker.getSymbolAtLocation(parent.name)?.declarations;
    const viewed = member ? member.length && member.every(decl => isDefaultLibrary(decl.getSourceFile()))
      : ts.isElementAccessExpression(parent) && parent.expression === node
        || ts.isForOfStatement(parent) && parent.expression === node
        || ts.isSpreadElement(parent)
        || ts.isCallExpression(parent) && parent.arguments[0] === node && ts.isPropertyAccessExpression(parent.expression)
          && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Array'
          && builtin(parent.expression.expression) && parent.expression.name.text === 'from';
    if (!viewed) return undefined;
    const info = arrayClassAt(node);
    if (!info) return undefined;
    if (ts.isPropertyAccessExpression(parent) && (ARRAY_MUTATORS.has(parent.name.text) || parent.name.text === 'push')) {
      fail(parent, `${parent.name.text} of a ${info.tsName} must be called`);
    }
    if (SPECIES_METHODS.has(parent.name?.text) && info.speciesEffects && !info.plainArraySpecies) {
      fail(parent, `${parent.name.text} of a ${info.tsName} makes its result with the class's constructor (Symbol.species), which here has effects (its own constructor or a field initializer); copy the elements first ([...list].${parent.name.text}(...))`);
    }
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length' && ts.isBinaryExpression(parent.parent)
        && parent.parent.left === parent && ts.isAssignmentOperator(parent.parent.operatorToken.kind)) {
      fail(parent, `setting the length of a ${info.tsName} is only supported as a statement (list.length = n)`);
    }
    if (ts.isElementAccessExpression(parent) && (ts.isBinaryExpression(parent.parent) && parent.parent.left === parent
        && ts.isAssignmentOperator(parent.parent.operatorToken.kind) || ts.isDeleteExpression(parent.parent)
        || (ts.isPrefixUnaryExpression(parent.parent) || ts.isPostfixUnaryExpression(parent.parent))
          && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.parent.operator))) {
      fail(parent, `changing an element of a ${info.tsName} is only supported as an assignment statement (list[i] = value)`);
    }
    itemsNode = node;
    let object;
    try {
      object = expression(node, locals);
    } finally {
      itemsNode = undefined;
    }
    if (classOf(object.type) !== info.root.name) fail(node, `expected a ${info.tsName}`);
    staleCheck(node, info.items);
    return { type: info.items.type, ir: { kind: 'load', target: { kind: 'field', object: object.ir, field: info.items.ir } } };
  }

  // The depth and root of a class, from its bases.
  function placeClass(info) {
    if (info.root) return;
    resolveBase(info);
    if (info.base) placeClass(info.base);
    info.depth = info.base ? info.base.depth + 1 : 0;
    info.root = info.base ? info.base.root : info.unionBase ?? info;
  }

  // Members (`collectMembers`) and signatures (`bindMembers`) of a class, under the type
  // substitution of a generic class's instance.
  function classPhase(info, flag, work) {
    if (info[flag] || info.synthetic) return;
    info[flag] = true;
    const saved = typeSubst;
    if (info.subst) typeSubst = info.subst;
    try {
      work(info);
    } finally {
      typeSubst = saved;
    }
  }
  function finishClass(info) {
    if (info.base) finishClass(info.base);
    classPhase(info, 'collected', collectMembers);
    classPhase(info, 'bound', bindMembers);
  }

  // Records whose fields code changes. A JavaScript object is shared by every reference to it,
  // so once a field can change, copying the object (as immutable records are copied) would be
  // observable. Such a record is an object with identity instead: a synthetic class with the
  // record's fields, whose values are `Arc<RwLock<..>>` handles like class instances. Its
  // object literals create objects, and its fields are read, written and changed in place
  // under the object's lock, through the class member machinery.
  function findSharedRecords() {
    const fieldRead = node => {
      node = stripParens(node);
      while (ts.isNonNullExpression(node)) node = stripParens(node.expression);
      return ts.isPropertyAccessExpression(node) && !node.questionDotToken ? node : undefined;
    };
    // The object whose field a node changes: `o.f = v`, `o.f += v`, `o.f++`, `delete o.f`,
    // `o.f[i] = v`, `o.f.push(x)`, `o.f.set(k, v)`, ...
    const changedObject = node => {
      let target;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = node.left;
      else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = node.operand;
      else if (ts.isDeleteExpression(node)) target = node.expression;
      if (target) {
        const direct = fieldRead(target);
        if (direct) return direct.expression;
        let element = stripParens(target);
        while (ts.isNonNullExpression(element)) element = stripParens(element.expression);
        // `o['f'] = v` or `o[key] = v` with a key typed as a union of field names.
        if (ts.isElementAccessExpression(element) && !element.questionDotToken && fieldKeys(element)) return element.expression;
        const holder = ts.isElementAccessExpression(element) && fieldRead(element.expression);
        return holder ? holder.expression : undefined;
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && (FIELD_MUTATORS.has(node.expression.name.text) || node.expression.name.text === 'set')) {
        const holder = fieldRead(node.expression.expression);
        const type = holder && safeValueType(checker.getNonNullableType(checker.getTypeAtLocation(holder)));
        return type && isCollection(type) ? holder.expression : undefined;
      }
      return undefined;
    };
    for (const module of modules.keys()) {
      (function scan(node) {
        const object = changedObject(node);
        if (object) {
          const type = checker.getNonNullableType(checker.getTypeAtLocation(object));
          const name = !(type.flags & ts.TypeFlags.TypeParameter) && recordOf(safeValueType(type));
          if (name && !tupleRecords.has(name) && !unionRecordNames.has(name)) shareRecord(name);
        }
        // An object type used as a weak key or target has identity: `new WeakMap<Node, V>()`,
        // `WeakSet<Node>`, `new WeakRef(node)`, `registry.register(node, held, token)`.
        const weakKeys = [];
        if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && WEAK_TYPES.has(node.typeName.text)
            && node.typeName.text !== 'FinalizationRegistry' && node.typeArguments?.length) {
          weakKeys.push(checker.getTypeFromTypeNode(node.typeArguments[0]));
        }
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && WEAK_TYPES.has(node.expression.text)
            && node.expression.text !== 'FinalizationRegistry') {
          const made = checker.getTypeAtLocation(node);
          const [key] = made.symbol && WEAK_TYPES.has(made.symbol.name) ? checker.getTypeArguments(made) : [];
          if (key) weakKeys.push(key);
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && ['register', 'unregister'].includes(node.expression.name.text)
            && checker.getTypeAtLocation(node.expression.expression).symbol?.name === 'FinalizationRegistry') {
          const [target, , token] = node.arguments;
          for (const arg of node.expression.name.text === 'register' ? [target, token] : [target]) {
            if (arg) weakKeys.push(checker.getTypeAtLocation(arg));
          }
        }
        for (const key of weakKeys) {
          const name = !(key.flags & ts.TypeFlags.TypeParameter) && recordOf(safeValueType(checker.getNonNullableType(key)));
          if (name && !tupleRecords.has(name) && !unionRecordNames.has(name)) shareRecord(name);
        }
        ts.forEachChild(node, scan);
      })(module);
    }
  }

  // The possible record keys are either string literals or unique symbols.
  function fieldKeys(access) {
    const key = stripParens(access.argumentExpression);
    const record = safeValueType(checker.getNonNullableType(checker.getTypeAtLocation(access.expression)));
    if (!recordOf(record) || tupleOf(record)) return undefined;
    if (ts.isStringLiteralLike(key)) return [key.text];
    const symbol = symbolField(key);
    if (symbol) return [symbol];
    const type = checker.getTypeAtLocation(key);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.every(part => part.isStringLiteral())) return parts.map(part => part.value);
    if (!parts.every(part => part.flags & ts.TypeFlags.UniqueESSymbol)) return undefined;
    const names = parts.map(part => {
      const decl = part.symbol?.valueDeclaration;
      return decl && ts.isVariableDeclaration(decl) && symbolField(decl.name);
    });
    return names.every(Boolean) ? names : undefined;
  }

  // `o['f'] op= v`, `o[key] op= v` (a key typed as a union of field names), `o[key]++`, of an
  // object whose fields change (see `findSharedRecords`): the field the key names, through the
  // class member machinery. The key and value are evaluated once, before the field is chosen.
  // `o.f ??= v` of a field of an object (a class instance or a record whose fields change) held
  // by a name: `if (o.f === undefined) o.f = v` (`null` too for a field that may hold it). Its
  // value as an expression (`const b = (o.f ??= {})`, `(o.f ??= {})[k] = x`) is read after these
  // statements run: the caller emits them first and marks the node settled.
  const settledLogical = new Set();
  function logicalAssignment(node, locals) {
    node = stripParens(node);
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== K.QuestionQuestionEqualsToken
        || settledLogical.has(node)) return undefined;
    const left = stripParens(node.left);
    const state = ts.isIdentifier(left) && !locals.has(checker.getSymbolAtLocation(left)) && symbols.get(targetSymbol(left));
    if (state?.state) {
      // `x ??= v` of module state: `if (x === undefined) x = v` (`null` too where it may hold it).
      usedData.add(state);
      const target = { kind: 'static', name: state.irName };
      const read = { kind: 'load', target };
      let test;
      if (nullishOf(state.type)) test = { kind: 'nullish', op: 'isempty', value: read };
      else if (definedOf(state.type)) test = { kind: 'isundefined', value: read, negate: false };
      else return { statements: [], node };
      const value = owned(expression(node.right, locals), node.right);
      return { statements: [{ kind: 'if', test, yes: [{ kind: 'store', target, value: coerce(value, state.type, node.right) }] }], node };
    }
    if (!ts.isPropertyAccessExpression(left) || q(left) || !isPure(left.expression)) return undefined;
    const member = memberAt(left);
    if (!member || member.kind !== 'field') return undefined;
    // The field's declared type: the checker narrows the left of `??=` to its defined type.
    const read = { type: member.type, ir: { kind: 'load', target: fieldTarget(left, member, locals) } };
    let test;
    if (nullishOf(read.type)) test = { kind: 'nullish', op: 'isempty', value: read.ir };
    else if (definedOf(read.type)) test = { kind: 'isundefined', value: read.ir, negate: false };
    else return { statements: [], node };
    const value = owned(expression(node.right, locals), node.right);
    return { statements: [{ kind: 'if', test, yes: assignMember(left, member, '=', value, node.right, locals) }], node };
  }
  // The statements of every settled `??=` an expression starts from (`(o.f ??= v)[k]`).
  function settleLogical(node, locals) {
    const found = logicalAssignment(node, locals);
    if (!found) return [];
    settledLogical.add(found.node);
    return found.statements;
  }

  function sharedKeyedWrite(left, op, right, locals) {
    if (!ts.isElementAccessExpression(left) || q(left)) return undefined;
    const name = sharedRecordOf(safeValueType(checker.getNonNullableType(typeAt(left.expression))));
    const names = name && fieldKeys(left);
    if (!names) return undefined;
    const info = sharedRecords.get(name);
    const members = names.map(key => info.members.get(key) ?? fail(left, 'unknown record field ' + key));
    if (new Set(members.map(member => member.type)).size !== 1) fail(left, 'the fields a key names must have one type');
    const type = members[0].type;
    const statements = settleLogical(left.expression, locals);
    // JavaScript evaluates the object, then the key, then the value. The object is a handle, so
    // naming it once shares the same object.
    const object = definedReceiver(expression(left.expression, locals), left.expression);
    if (definedOf(object.type)) fail(left.expression, 'changing a field of an object that may be missing is unsupported here; test it first');
    let objectIr = object.ir;
    if (!isPure(left.expression)) {
      const temp = '__tsr_object_' + (++assignedCount);
      statements.push({ kind: 'let', name: temp, type: object.type, mutable: false, value: object.ir });
      objectIr = { kind: 'variable', name: temp };
    }
    let keyIr;
    if (names.length > 1 || symbolNames.has(names[0]) && !isPure(left.argumentExpression)) {
      const key = expression(left.argumentExpression, locals);
      if (!['text', 'symbol'].includes(key.type)) fail(left.argumentExpression, 'a record key must be a string or symbol');
      const keyName = '__tsr_key_' + (++assignedCount);
      statements.push({ kind: 'let', name: keyName, type: key.type, mutable: false, value: key.ir });
      keyIr = { kind: 'variable', name: keyName };
    }
    const valueNode = right.ir ? left : right;
    let value = right.ir ? right : owned(expression(right, locals), right);
    if (op === '=') value = { type, ir: coerce(value, type, valueNode) };
    else if (!(type === 'f64' && value.type === 'f64') && !(op === '+=' && type === 'text')) {
      fail(valueNode, 'arithmetic assignment requires numbers (or += on a string)');
    }
    if (names.length > 1 && op === '=') {
      const valueName = '__tsr_value_' + (++assignedCount);
      statements.push({ kind: 'let', name: valueName, type: value.type, mutable: false, value: value.ir });
      value = { type: value.type, ir: { kind: 'variable', name: valueName } };
    }
    const store = member => {
      const target = { kind: 'field', object: objectIr, field: member.ir };
      if (op === '=') return [{ kind: 'store', target, value: value.ir }];
      const read = { kind: 'load', target };
      const combined = type === 'text' ? { kind: 'textconcat', left: read, right: toText(value, valueNode) }
        : { kind: 'binary', op: op.slice(0, -1), left: read, right: value.ir };
      return [{ kind: 'store', target, value: combined }];
    };
    if (names.length === 1) return [...statements, ...store(members[0])];
    const chain = names.reduceRight((rest, field, index) => [{ kind: 'if',
      test: { kind: 'binary', op: '===', left: keyIr, right: recordKeyIr(field, locals) },
      yes: store(members[index]),
      ...(rest.length ? { no: rest } : {}) }], []);
    return [...statements, ...chain];
  }

  function safeValueType(type) {
    try {
      return valueType(type);
    } catch {
      return undefined;
    }
  }

  function shareRecord(name, unionBase) {
    if (sharedRecords.has(name)) return;
    const record = recordList.find(candidate => candidate.name === name);
    const info = { synthetic: true, sharedRecord: true, tsName: name, name, abstract: false, fields: [], members: new Map(),
      statics: new Map(), redeclared: [], methods: [], depth: 0, irNames: new Set() };
    info.root = unionBase ?? info;
    if (unionBase) info.unionBase = unionBase;
    for (const { name: key, type } of record.fields) {
      const field = { kind: 'field', key, ir: fieldIrName(info, key), type, class: info };
      info.fields.push(field);
      info.members.set(key, field);
    }
    sharedRecords.set(name, info);
  }

  // An optional object the checker proves present at `node` (`if (previous) previous.n++`).
  function definedReceiver(object, node) {
    if (!definedOf(object.type) || mayBeEmpty(checker.getTypeAtLocation(node))) return object;
    return { type: definedOf(object.type), ir: { kind: 'unwrap', value: object.ir } };
  }

  function sharedClassIr() {
    return [...sharedRecords.values(), ...sharedCollections.values()].map(info => ({ name: info.name,
      ...(info.unionBase ? { base: info.unionBase.name } : {}),
      abstract: false, error: false, fields: info.fields.map(field => ({ name: field.ir, type: field.type,
        ...(field.presence ? { presence: field.presence } : {}) })) }));
  }

  // The field of a shared record that a property access reads, if it is one.
  function sharedMember(node) {
    const name = sharedRecordOf(safeValueType(checker.getNonNullableType(typeAt(node.expression))));
    return name && sharedRecords.get(name).members.get(node.name?.text ?? symbolAccess(node));
  }

  // The synthetic root of every class extending Error: `name` ("Error" unless a class changes
  // it) and `message` ("" unless the constructor is given one).
  function errorClass() {
    if (errorRoot) return errorRoot;
    errorRoot = { synthetic: true, tsName: 'Error', name: className('JsError'), abstract: true, error: true,
      fields: [], members: new Map(), statics: new Map(), redeclared: [], methods: [], depth: 0 };
    errorRoot.root = errorRoot;
    errorRoot.irNames = new Set();
    for (const [key, value] of [['name', 'Error'], ['message', '']]) {
      const field = { kind: 'field', key, ir: key, type: 'text', class: errorRoot,
        initial: { kind: 'textliteral', units: Array.from({ length: value.length }, (_, i) => value.charCodeAt(i)) } };
      errorRoot.irNames.add(key);
      errorRoot.fields.push(field);
      errorRoot.members.set(key, field);
    }
    errorRoot.ctorSignature = { params: ['optionaltext'], defaults: [false], optional: [true] };
    return errorRoot;
  }

  function extendsClass(info, ancestor) {
    for (let current = info; current; current = current.base) if (current === ancestor) return true;
    return false;
  }

  function inheritedMember(info, key) {
    for (let current = info.base; current; current = current.base) {
      const member = current.members.get(key);
      if (member) return member;
    }
    return undefined;
  }

  function fieldIrName(info, key) {
    const names = info.root.irNames ??= new Set();
    let base = key.replace(/^#/u, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(base) || RESERVED.has(base)) base = 'field_' + base.replace(/[^A-Za-z0-9_]/gu, '');
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base}_${n}`;
    names.add(name);
    return name;
  }

  // Resolve bases, members and signatures once every module's classes are declared.
  function resolveClasses() {
    for (const info of [...classList, ...genericTemplates]) {
      const extend = info.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword);
      const target = extend?.types[0].expression;
      const named = target && (ts.isIdentifier(target) ? target : ts.isPropertyAccessExpression(target) ? target.name : undefined);
      const base = named && classBySymbol.get(canonical(checker.getSymbolAtLocation(named)));
      if (base) {
        base.extended = true;
        if (info.generic) info.baseUnit = base;
      }
    }
    for (const info of [...classList]) resolveBase(info);
    mergeClassUnions();
    for (const info of [...classList]) placeClass(info);
    // Members of every class before any signature; classes instantiated meanwhile join in.
    for (const [flag, work] of [['collected', collectMembers], ['bound', bindMembers]]) {
      for (;;) {
        const todo = classList.filter(info => !info[flag]).sort((a, b) => a.depth - b.depth);
        if (!todo.length) break;
        for (const info of todo) {
          if (flag === 'bound') classPhase(info, 'collected', collectMembers);
          classPhase(info, flag, work);
        }
      }
    }
    for (const template of genericTemplates) {
      if (!template.statics) continue;
      classPhase(template.statics, 'collected', collectMembers);
      classPhase(template.statics, 'bound', bindMembers);
    }
    membersReady = true;
    // Instantiations with concrete type arguments anywhere in the program.
    for (const module of modules.keys()) {
      (function scan(node) {
        if (ts.isNewExpression(node) || ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node)) {
          const type = ts.isTypeReferenceNode(node) ? checker.getTypeFromTypeNode(node) : checker.getTypeAtLocation(node);
          const template = type?.symbol && classBySymbol.get(type.symbol);
          if (template?.generic && !containsTypeParameter(type)) classOfType(type, node);
        }
        ts.forEachChild(node, scan);
      })(module);
    }
    shareUnionRecords();
  }

  function containsTypeParameter(type, seen = new Set()) {
    if (!type || seen.has(type)) return false;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) return true;
    if (type.isUnionOrIntersection()) return type.types.some(part => containsTypeParameter(part, seen));
    if (type.objectFlags & ts.ObjectFlags.Reference) {
      return checker.getTypeArguments(type).some(part => containsTypeParameter(part, seen));
    }
    return false;
  }

  // `A | B` of classes from different hierarchies: their top classes get one synthetic abstract
  // root, so a value of the union is one handle type whose `instanceof` tests and narrowing work
  // as within a hierarchy. Members both classes have are read and called by testing the class
  // (see `unionMember`). Unions found in type annotations, aliases and conditional values.
  function mergeClassUnions() {
    const top = info => {
      let current = info;
      while (current.base) current = current.base;
      return current;
    };
    const parent = new Map();
    const find = info => {
      while (parent.get(info) !== info) info = parent.get(info);
      return info;
    };
    const join = (a, b) => {
      for (const info of [a, b]) if (!parent.has(info)) parent.set(info, info);
      const [x, y] = [find(a), find(b)];
      if (x !== y) parent.set(y, x);
    };
    // A plain object type in a union with a class (`Shape | { kind: 'circle', ... }`): its
    // objects become shared objects of a synthetic class under the union's root (see
    // `shareUnionRecords`).
    const recordPart = part => {
      if (!(part.flags & ts.TypeFlags.Object) || !part.symbol || part.symbol.flags & ts.SymbolFlags.Class
          || checker.isArrayType(part) || checker.isTupleType(part) || part.getCallSignatures().length
          || part.getConstructSignatures().length || checker.getIndexInfosOfType(part).length
          || part.symbol.declarations?.every(declaration => isDefaultLibrary(declaration.getSourceFile()))) return undefined;
      let placeholder = unionRecordParts.get(part.symbol);
      if (!placeholder) {
        const name = (part.aliasSymbol?.name ?? part.symbol.name).replace(/[^A-Za-z0-9_]/gu, '');
        placeholder = { recordPart: true, type: part, name: /^[A-Za-z]/u.test(name) ? name : 'Object' };
        unionRecordParts.set(part.symbol, placeholder);
      }
      return placeholder;
    };
    const consider = type => {
      if (!type?.isUnion?.()) return;
      const parts = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))
        && !promises.isPromiseType(part));
      const classes = parts.map(part => part.flags & ts.TypeFlags.Object && part.symbol && part.symbol.flags & ts.SymbolFlags.Class
        && !part.getConstructSignatures().length ? classBySymbol.get(part.symbol) : undefined);
      if (!classes.some(Boolean)) return;
      const infos = parts.map((part, index) => classes[index] ?? recordPart(part));
      if (infos.length < 2 || !infos.every(Boolean)) return;
      const tops = [...new Set(infos.map(top))];
      if (tops.length < 2 || tops.some(info => info === errorRoot || info.synthetic)) return;
      for (const other of tops.slice(1)) join(tops[0], other);
    };
    for (const module of modules.keys()) {
      (function scan(node) {
        if (ts.isUnionTypeNode(node) || ts.isConditionalExpression(node)) consider(checker.getTypeAtLocation(node));
        ts.forEachChild(node, scan);
      })(module);
    }
    const groups = new Map();
    for (const info of parent.keys()) {
      const key = find(info);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(info);
    }
    for (const members of groups.values()) {
      const root = { unionRoot: true, tsName: members.map(info => info.tsName ?? info.name).join(' | '),
        name: className(members.map(info => info.name).join('Or')), abstract: true, fields: [], members: new Map(),
        statics: new Map(), redeclared: [], methods: [], depth: 0, irNames: new Set() };
      root.root = root;
      // Not a base class in TypeScript's sense (no `super`, no inherited members): only the
      // root its hierarchy's handle type and field names come from, and its emitted base.
      for (const info of members) info.unionBase = root;
      unionRoots.push(root);
    }
  }

  // The record members of unions with classes, once classes are resolved: each record is
  // shared (its objects have identity, as JavaScript objects do) by a synthetic class under the
  // union's root, so `instanceof` tells the members apart and narrowing works as for classes.
  function shareUnionRecords() {
    for (const placeholder of unionRecordParts.values()) {
      if (!placeholder.unionBase) continue;
      const declaration = placeholder.type.symbol.declarations?.[0];
      const record = recordOf(recordType(placeholder.type) ?? '');
      if (!record || unionRecordNames.has(record) || tupleRecords.has(record)) {
        fail(declaration, 'an object type in a union with a class must be a plain record type');
      }
      if (sharedRecords.has(record)) fail(declaration, 'an object type in a union with a class must belong to one union');
      shareRecord(record, placeholder.unionBase);
      unionRecordMembers.set(placeholder.type.symbol, sharedRecords.get(record));
    }
  }

  // A member that `node` (`x.m`, of a union of classes from merged hierarchies) names in each
  // class of the union: the classes, in the union's order, with the member each one has.
  function unionMember(node) {
    const type = checker.getNonNullableType(typeAt(node.expression));
    if (!type.isUnion()) return undefined;
    const parts = type.types.map(part => classInstance(part) ?? unionRecordMembers.get(part.symbol));
    if (parts.length < 2 || !parts.every(Boolean) || new Set(parts.map(info => info.root)).size !== 1
        || !parts[0].root.unionRoot) return undefined;
    const key = node.name?.text ?? symbolAccess(node);
    const members = parts.map(info => {
      for (let current = info; current; current = current.base) {
        const member = current.members.get(key);
        if (member) return member;
      }
      return undefined;
    });
    if (!members.every(Boolean)) return undefined;
    return parts.map((info, index) => ({ info, member: members[index] }));
  }

  // `x.m` or `x.m(...)` through a union of classes: one branch per class, each testing
  // `x instanceof C` (the last needs no test), lowered as if `x` were that class. Every branch
  // must give one type; the receiver is read once per test, so it must be pure.
  let forcedMember;
  function unionDispatch(node, access, locals, lower) {
    const choices = unionMember(access);
    if (!choices) return undefined;
    if (!isPure(access.expression)) fail(access.expression, 'a member of a union of classes needs the object held by a name');
    const object = expression(access.expression, locals);
    const branches = choices.map(({ member }) => {
      const saved = forcedMember;
      forcedMember = { node: access, member };
      try {
        return lower();
      } finally {
        forcedMember = saved;
      }
    });
    if (branches.every(Array.isArray)) {
      let statements = branches.at(-1);
      for (let index = choices.length - 2; index >= 0; index--) {
        statements = [{ kind: 'if', test: { kind: 'instanceof', value: object.ir, class: choices[index].info.name },
          yes: branches[index], no: statements }];
      }
      return statements;
    }
    if (branches.some(branch => !branch) || new Set(branches.map(branch => branch.type)).size !== 1) {
      fail(node, 'the classes of a union must give this member one type');
    }
    let ir = branches.at(-1).ir;
    for (let index = choices.length - 2; index >= 0; index--) {
      ir = { kind: 'conditional', test: { kind: 'instanceof', value: object.ir, class: choices[index].info.name },
        yes: branches[index].ir, no: ir };
    }
    return { type: branches[0].type, ir };
  }

  // `'key' in x` of an object of a union root (classes and shared records): whether its class has
  // the member, tested over every class of the root that has it. A missing optional field and one
  // holding undefined are the same compiled value, so an optional field fails.
  function memberIn(node, object) {
    const key = stripParens(node.left);
    const type = definedOf(object.type) ?? object.type;
    const root = [...classList, ...sharedRecords.values(), ...unionRoots].find(info => classType(info) === type && info.root.unionRoot)?.root;
    if (!root || !ts.isStringLiteral(key) || definedOf(object.type)) return undefined;
    const classes = [...classList, ...sharedRecords.values()].filter(info => info.root === root && !info.abstract);
    const having = [];
    for (const info of classes) {
      let member;
      for (let current = info; current && !member; current = current.base) member = current.members.get(key.text);
      if (!member) continue;
      if (member.kind === 'field' && (definedOf(member.type) || nullishOf(member.type))) {
        fail(node, `'${key.text}' in an object whose ${key.text} field is optional is unsupported (a missing field and undefined are one value)`);
      }
      having.push(info);
    }
    if (['toString', 'valueOf', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
      'toLocaleString', '__proto__'].includes(key.text)) fail(node, `'${key.text}' in an object finds Object.prototype's member`);
    if (!isPure(node.right)) fail(node.right, "'key' in an object needs the object held by a name");
    const tests = having.map(info => ({ kind: 'instanceof', value: object.ir, class: info.name }));
    return { type: 'bool', ir: tests.length ? tests.reduce((left, right) => ({ kind: 'binary', op: '||', left, right })) : FALSE };
  }

  // A class instance iterated (for...of, spread, an iterable argument): a call of its
  // `[Symbol.iterator]()` method, which must return an iterator: a generator, or an object
  // with its own `next()` method (often the instance itself). With `asIterator`, the instance
  // is used as an iterator itself (as `[Symbol.iterator]() { return this; }` returns it).
  // Undefined for other values.
  function classIterator(value, node, asIterator = false) {
    let type = checker.getNonNullableType(typeAt(node));
    if (type.flags & ts.TypeFlags.TypeParameter && type.isThisType) type = checker.getBaseConstraintOfType(type) ?? type;
    const info = classInstance(type);
    if (!info || !classOf(value.type)) return undefined;
    const find = (start, key) => {
      for (let current = start; current; current = current.base) if (current.members.has(key)) return current.members.get(key);
      return undefined;
    };
    const member = find(info, ITERATOR_KEY);
    const next = find(info, 'next');
    const returnsThis = member && member.decl.body?.statements.length === 1 && ts.isReturnStatement(member.decl.body.statements[0])
      && member.decl.body.statements[0].expression?.kind === K.ThisKeyword;
    if (asIterator && next && (!member || returnsThis)) return handWritten(value, info, find, node);
    if (!member) fail(node, 'iterating an object needs a [Symbol.iterator]() method');
    if (returnsThis && next) return handWritten(value, info, find, node);
    const fn = dispatch(member, 'method');
    const iterator = { type: fn.result, ir: { kind: 'call', name: fn.name, args: [value.ir] } };
    if (yieldedOf(fn.result)) return iterator;
    const returned = classOf(fn.result) && classInstance(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(member.decl)));
    if (returned && find(returned, 'next')) return handWritten(iterator, returned, find, member.decl);
    fail(member.decl, '[Symbol.iterator]() must return an iterator (a generator, or an object with a next() method)');
  }

  // `for await` over an instance of a class with `[Symbol.asyncIterator]() { return this; }`
  // and its own async `next()` (and `return()`): the methods and the values they give.
  function asyncClassIterator(value, node) {
    let type = checker.getNonNullableType(typeAt(node));
    if (type.flags & ts.TypeFlags.TypeParameter && type.isThisType) type = checker.getBaseConstraintOfType(type) ?? type;
    const info = classInstance(type);
    if (!info || !classOf(value.type)) return undefined;
    const find = key => {
      for (let current = info; current; current = current.base) if (current.members.has(key)) return current.members.get(key);
      return undefined;
    };
    const member = find(ASYNC_ITERATOR_KEY);
    if (!member) return undefined;
    const statements = member.decl.body?.statements;
    if (!(statements?.length === 1 && ts.isReturnStatement(statements[0]) && statements[0].expression?.kind === K.ThisKeyword)) {
      fail(member.decl, '[Symbol.asyncIterator]() of an iterated object must return this');
    }
    const method = key => {
      const found = find(key);
      if (!found) return undefined;
      if (!ts.isMethodDeclaration(found.decl) || found.decl.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)) {
        fail(found.decl, `an async iterator's ${key} must be an instance method`);
      }
      if (!found.decl.parameters.every(param => param.questionToken || param.initializer)) {
        fail(found.decl, `an async iterator's ${key}() is called without arguments: its parameters must be optional`);
      }
      const fn = dispatch(found, 'method');
      const args = fn.params.map((paramType, index) => coerce({ type: 'undefined', ir: null }, paramType, found.decl.parameters[index]));
      return { ...fn, args };
    };
    const next = method('next');
    if (!next) fail(member.decl, 'an async iterator needs a next() method');
    const resultOf = fn => {
      const awaited = promisedOf(fn.result) ?? fn.result;
      const yields = /^step</u.test(awaited) ? stepOf(awaited)?.yields : definedOf(awaited);
      if (!yields) fail(find(fn === next ? 'next' : 'return').decl, 'an async iterator\'s methods must return a promise of an IteratorResult');
      return { awaited, yields };
    };
    const close = method('return');
    if (close) resultOf(close);
    return { next, close, ...resultOf(next), node };
  }

  // An instance of a class with its own `next()` method (and `return()`, if any) as an
  // iterator: an adapter generator calling them (see generators.adapter).
  function handWritten(value, info, find, node) {
    const method = key => {
      const member = find(info, key);
      if (!member) return undefined;
      if (!ts.isMethodDeclaration(member.decl) || member.decl.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)) {
        fail(member.decl, `an iterator's ${key} must be an instance method`);
      }
      // The loop calls it without arguments: its parameters must be optional.
      const optional = member.decl.parameters.every(param => param.questionToken || param.initializer);
      if (!optional) fail(member.decl, `an iterator's ${key}() is called without arguments: its parameters must be optional`);
      const fn = dispatch(member, 'method');
      const args = fn.params.map((type, index) => coerce({ type: 'undefined', ir: null }, type, member.decl.parameters[index]));
      return { ...fn, args };
    };
    const next = method('next');
    if (!next.result || !(definedOf(next.result) || /^step</u.test(next.result))) {
      fail(find(info, 'next').decl, 'an iterator\'s next() must return an IteratorResult');
    }
    return generators.adapter(value, next, method('return'), node);
  }

  function collectMembers(info) {
    const memberByDecl = info.memberByDecl ?? memberByDeclaration;
    if (info.items) {
      info.items.ir = fieldIrName(info, '__tsr_items');
      info.fields.push(info.items);
    }
    const ctors = info.staticsOf ? [] : info.node.members.filter(ts.isConstructorDeclaration);
    if (ctors.length > 1 || ctors.some(ctor => !ctor.body)) fail(ctors[0], 'constructor overloads are unsupported');
    info.ctor = ctors[0];
    if (info.ctor && info.ctor.parameters.some(param => ts.getDecorators(param)?.length)) {
      fail(info.ctor, 'decorators are unsupported');
    }
    const kinds = new Map();
    for (const member of info.node.members) {
      if (ts.isSemicolonClassElement(member) || ts.isConstructorDeclaration(member)) continue;
      if (info.template && isStaticMember(member) || info.staticsOf && !isStaticMember(member)) continue;
      if (ts.isIndexSignatureDeclaration(member)) {
        indexStorage(info, member);
        continue;
      }
      if (ts.isClassStaticBlockDeclaration(member)) {
        // It runs as the class is defined, while the modules load: at compile time, like
        // top-level code filling module data, and the class's static fields take the values it
        // leaves (see `emitStatic`).
        if (!fillsModuleData(member.body, info.node)) {
          fail(member, 'a static initialization block may only use its class, module constants and functions, and change its own locals, module data and its class\'s static fields');
        }
        (info.staticBlocks ??= []).push(member);
        topLevelCode.push(member);
        continue;
      }
      for (const modifier of member.modifiers ?? []) {
        if (ts.isDecorator(modifier)) fail(modifier, 'decorators are unsupported');
        if (modifier.kind === K.AccessorKeyword) fail(modifier, 'auto-accessor fields are unsupported');
        if (modifier.kind === K.DeclareKeyword) fail(modifier, '`declare` fields are unsupported');
      }
      const name = member.name;
      // `[Symbol.iterator]()`: the method for...of, spread and iterable parameters call.
      // `[Symbol.asyncIterator]()`: the method for await calls.
      // `[Symbol.toPrimitive](hint)` and `[Symbol.toStringTag]` (a getter or readonly field): how
      // an instance converts to a primitive. `static [Symbol.hasInstance](value)`: instanceof.
      const wellKnown = name && ts.isComputedPropertyName(name) && ts.isPropertyAccessExpression(name.expression)
        && ts.isIdentifier(name.expression.expression) && name.expression.expression.text === 'Symbol'
        && builtin(name.expression.expression) && name.expression.name.text;
      const iteratorKey = ['iterator', 'asyncIterator'].includes(wellKnown) && wellKnown;
      const staticKeyword = Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
      if (wellKnown === 'species' && info.items && staticKeyword && ts.isGetAccessorDeclaration(member)) {
        // ArraySpeciesCreate reads this getter for every result. Only a
        // constant reference to the built-in Array has no observable work.
        const statements = member.body?.statements;
        const result = statements?.length === 1 && ts.isReturnStatement(statements[0]) && statements[0].expression;
        const target = result && stripParens(result);
        if (!target || !ts.isIdentifier(target) || target.text !== 'Array' || !builtin(target)) {
          fail(member, 'an Array subclass species getter must return the built-in Array without effects');
        }
        info.plainArraySpecies = true;
        continue;
      }
      if (STRING_PROTOCOLS.has(wellKnown) && !(ts.isMethodDeclaration(member) && !staticKeyword)) {
        fail(member, `[Symbol.${wellKnown}] must be an instance method`);
      }
      if (iteratorKey && !(ts.isMethodDeclaration(member) && !staticKeyword)) {
        fail(member, '[Symbol.iterator] must be an instance method');
      }
      if (wellKnown === 'toPrimitive' && !(ts.isMethodDeclaration(member) && !staticKeyword)) {
        fail(member, '[Symbol.toPrimitive] must be an instance method');
      }
      if (wellKnown === 'hasInstance' && !(ts.isMethodDeclaration(member) && staticKeyword)) {
        fail(member, '[Symbol.hasInstance] must be a static method');
      }
      if (wellKnown === 'toStringTag' && (staticKeyword || !(ts.isGetAccessorDeclaration(member) || ts.isPropertyDeclaration(member)
          && member.modifiers?.some(modifier => modifier.kind === K.ReadonlyKeyword)))) {
        fail(member, '[Symbol.toStringTag] must be an instance getter or readonly field');
      }
      const symbolKey = WELL_KNOWN_KEYS.get(wellKnown) ?? (name && ts.isComputedPropertyName(name) ? symbolField(name.expression) : undefined);
      if (wellKnown && !symbolKey) fail(member, `the well-known symbol Symbol.${wellKnown} is unsupported as a member name`);
      if (!name || ts.isComputedPropertyName(name) && !symbolKey) fail(member, 'computed member names are unsupported');
      if (!symbolKey && !ts.isIdentifier(name) && !ts.isPrivateIdentifier(name)) fail(name, 'member names must be identifiers or #private names');
      const key = symbolKey ?? name.text;
      const isStatic = Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
      const isAbstract = Boolean(member.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword));
      const slot = (isStatic ? 'static ' : '') + key;
      const kind = ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) ? 'accessor'
        : ts.isMethodDeclaration(member) ? 'method' : 'field';
      if (kinds.has(slot) && (kinds.get(slot) !== 'accessor' || kind !== 'accessor')) {
        fail(member, kind === 'method' ? 'overloaded methods are unsupported' : 'duplicate member: ' + key);
      }
      kinds.set(slot, kind);
      if (info.root === errorRoot && key === 'toString' && !isStatic) {
        fail(member, 'overriding toString on an Error subclass is unsupported');
      }
      if (ts.isPropertyDeclaration(member) && isAbstract) {
        // `abstract readonly kind: Kind`: an abstract getter, which each concrete subclass
        // implements with `get kind()` (a subclass field of that name fails as a redeclaration).
        const readonly = member.modifiers?.some(modifier => modifier.kind === K.ReadonlyKeyword);
        if (!readonly || isStatic || member.initializer || member.questionToken || ts.isPrivateIdentifier(name)) {
          fail(member, 'abstract properties must be readonly, without initializer, and implemented by getters');
        }
        if (inheritedMember(info, key)) fail(member, 'redeclaring or overriding an inherited field is unsupported: ' + key);
        const accessor = { kind: 'accessor', key, class: info, abstract: true, get: member };
        info.members.set(key, accessor);
        info.methods.push(accessor);
        memberByDecl.set(member, accessor);
        continue;
      }
      if (ts.isPropertyDeclaration(member)) {
        if (member.questionToken && member.exclamationToken) fail(member, 'unsupported field declaration');
        const symbol = ts.isComputedPropertyName(name) ? member.symbol : checker.getSymbolAtLocation(name);
        const declared = checker.getTypeOfSymbol(symbol);
        let type = ownedType(declared);
        if (type && member.questionToken && !definedOf(type)) type = optionalOf(type);
        if (!type) fail(member, 'unsupported field type: ' + unsupportedType(declared));
        type = toFunc(type);
        if (!type || hasFn(type)) fail(member, 'a function-valued field needs an owned signature');
        if (type === 'bytes' || type === 'dataview') fail(member, 'fields holding a Uint8Array or DataView are unsupported');
        if (isStatic) {
          const field = { kind: 'static', key, type, class: info, decl: member,
            irName: memberFnName(joinName(snake(info.name), snake(key))) };
          info.statics.set(key, field);
          memberByDecl.set(member, field);
          continue;
        }
        const previous = inheritedMember(info, key);
        if (previous) {
          if (previous.kind === 'field' && previous.class === errorRoot && !ts.isPrivateIdentifier(name) && type === 'text') {
            // `name = 'MyError'`: Error's own field, set when this class's fields initialize.
            info.redeclared.push({ field: previous, decl: member });
            memberByDecl.set(member, previous);
            continue;
          }
          fail(member, 'redeclaring or overriding an inherited field is unsupported: ' + key);
        }
        const field = { kind: 'field', key, ir: fieldIrName(info, key), type, class: info, decl: member,
          initializer: member.initializer, definite: Boolean(member.exclamationToken) };
        info.fields.push(field);
        info.members.set(key, field);
        memberByDecl.set(member, field);
        continue;
      }
      if (ts.isMethodDeclaration(member)) {
        if (member.questionToken) fail(member, 'optional methods are unsupported');
        if (member.typeParameters?.length && isAbstract) fail(member, 'abstract generic methods are unsupported');
        if (!member.body && !isAbstract) fail(member, 'overloaded methods are unsupported');
        const method = { kind: 'method', key, class: info, decl: member, static: isStatic, abstract: isAbstract };
        if (!isStatic && !ts.isPrivateIdentifier(name)) {
          const previous = inheritedMember(info, key);
          if (previous && previous.kind !== 'method') fail(member, 'a method cannot override an inherited field or accessor: ' + key);
          method.base = previous;
        }
        (isStatic ? info.statics : info.members).set(key, method);
        memberByDecl.set(member, method);
        info.methods.push(method);
        continue;
      }
      // Accessors: a get/set pair is one member.
      if (isStatic && isAbstract) fail(member, 'abstract static accessors are unsupported');
      let accessor = (isStatic ? info.statics : info.members).get(key);
      if (!accessor) {
        accessor = { kind: 'accessor', key, class: info, abstract: isAbstract, static: isStatic };
        if (isStatic) {
          info.statics.set(key, accessor);
          info.methods.push(accessor);
          const which = ts.isGetAccessorDeclaration(member) ? 'get' : 'set';
          if (!member.body) fail(member, 'an accessor needs a body');
          accessor[which] = member;
          memberByDecl.set(member, accessor);
          continue;
        }
        const previous = !ts.isPrivateIdentifier(name) && inheritedMember(info, key);
        if (previous && previous.kind !== 'accessor') fail(member, 'an accessor cannot override an inherited field or method: ' + key);
        accessor.base = previous || undefined;
        info.members.set(key, accessor);
        info.methods.push(accessor);
      }
      const which = ts.isGetAccessorDeclaration(member) ? 'get' : 'set';
      if (accessor[which]) fail(member, 'duplicate accessor: ' + key);
      if (!member.body && !isAbstract) fail(member, 'an accessor needs a body');
      accessor[which] = member;
      memberByDecl.set(member, accessor);
    }
    for (const accessor of info.members.values()) {
      if (accessor.kind !== 'accessor' || !accessor.base) continue;
      // Overriding one half of an accessor hides the inherited other half in JavaScript.
      if (Boolean(accessor.get) !== Boolean(accessor.base.get) || Boolean(accessor.set) !== Boolean(accessor.base.set)) {
        fail(accessor.get ?? accessor.set, 'an accessor override must define the same get and set halves as the accessor it overrides');
      }
    }
    // Parameter properties: `constructor(private readonly x: number)`.
    for (const param of info.ctor?.parameters ?? []) {
      const modifiers = ts.getModifiers(param) ?? [];
      if (!modifiers.length) continue;
      if (!ts.isIdentifier(param.name)) fail(param, 'parameter properties must be plain names');
      const key = param.name.text;
      if (info.members.has(key) || inheritedMember(info, key)) fail(param, 'redeclaring or overriding an inherited field is unsupported: ' + key);
      const symbols = checker.getSymbolsOfParameterPropertyDeclaration(param, key);
      const property = symbols.find(symbol => symbol.flags & ts.SymbolFlags.Property) ?? symbols[1];
      let type = property && ownedType(checker.getTypeOfSymbol(property));
      if (type && param.questionToken && !definedOf(type)) type = optionalOf(type);
      if (!type) fail(param, 'unsupported field type: ' + unsupportedType(checker.getTypeAtLocation(param)));
      type = toFunc(type);
      if (!type || hasFn(type)) fail(param, 'a function-valued field needs an owned signature');
      if (type === 'bytes' || type === 'dataview') fail(param, 'fields holding a Uint8Array or DataView are unsupported');
      const field = { kind: 'field', key, ir: fieldIrName(info, key), type, class: info, decl: param, paramProperty: param };
      info.fields.push(field);
      info.members.set(key, field);
      memberByDecl.set(param, field);
    }
  }

  // A numeric index signature (`[index: number]: T | undefined`, an array-like class): the
  // object's own index properties, a dictionary keyed by the index as JavaScript converts it to
  // a property name (an index never written reads `undefined`).
  function indexStorage(info, member) {
    const [parameter] = member.parameters;
    if (!parameter?.type || parameter.type.kind !== K.NumberKeyword) fail(member, 'only numeric index signatures are supported on classes');
    if (member.modifiers?.length) fail(member, 'index signature modifiers are unsupported');
    if (indexFieldOf(info.base)) fail(member, 'an index signature is declared once per class hierarchy');
    const declared = checker.getTypeFromTypeNode(member.type);
    const parts = declared.isUnion() ? declared.types : [declared];
    if (!parts.some(part => part.flags & ts.TypeFlags.Undefined)) fail(member, 'an index signature type must include undefined');
    const value = valueType(declared);
    if (!value || !(definedOf(value) || nullishOf(value)) || hasFn(value) || isCollection(definedOf(value) ?? nullishOf(value))) {
      fail(member, 'unsupported index signature type: ' + typeName(declared));
    }
    const type = `dict<${value}>`;
    const field = { kind: 'field', key: '[index]', ir: fieldIrName(info, '__tsr_index'), type, class: info, decl: member,
      initial: { kind: 'dictliteral', type, entries: [] } };
    info.fields.push(field);
    info.index = field;
  }
  function indexFieldOf(info) {
    for (let current = info; current; current = current.base) if (current.index) return current.index;
    return undefined;
  }
  // `object[i]` of an array-like class: the index storage and the key.
  function indexAccess(node, locals) {
    const info = classAtValue(node.expression);
    const field = info && indexFieldOf(info);
    if (!field) return undefined;
    const index = expression(node.argumentExpression, locals);
    if (index.type !== 'f64') fail(node.argumentExpression, 'an array-like object is indexed with numbers');
    return { field, key: { kind: 'numbertext', value: index.ir } };
  }

  // Function names and signatures of a class's constructor, methods and accessors.
  function bindMembers(info) {
    const prefix = snake(info.name);
    const owner = ctorOwnerOf(info);
    if (info.ctor) info.ctorSignature = signatureOf(info.ctor, [], true);
    if (!info.abstract) {
      const signature = owner?.ctorSignature ?? { params: [], defaults: [], optional: [] };
      info.ctorBinding = { name: memberFnName(prefix + '_new'), module: info.node.getSourceFile(), subst: info.subst,
        declaration: owner?.ctor ?? info.node, params: signature.params, defaults: signature.defaults,
        optional: signature.optional, rest: signature.rest, result: classType(info) };
    }
    const thisType = classType(info);
    for (const member of info.methods) {
      if (member.kind === 'method' && member.decl.typeParameters?.length) {
        if (member.base) fail(member.decl, 'a generic method cannot override a method');
        member.binding = { name: memberFnName(joinName(`${prefix}${member.static ? '_static' : ''}`, snake(member.key))),
          module: info.node.getSourceFile(), declaration: member.decl, subst: info.subst, generic: true, instances: new Map(),
          thisType: member.static ? undefined : thisType };
        continue;
      }
      if (member.kind === 'method') {
        const signature = signatureOf(member.decl);
        const key = member.key === ITERATOR_KEY ? 'symbol_iterator' : member.key === ASYNC_ITERATOR_KEY ? 'symbol_async_iterator'
          : snake(member.key);
        member.binding = { name: memberFnName(joinName(`${prefix}${member.static ? '_static' : ''}`, key)),
          module: info.node.getSourceFile(), declaration: member.decl, ...signature, subst: info.subst,
          thisType: member.static ? undefined : thisType };
        if (member.base?.binding?.generic) fail(member.decl, 'overriding a generic method is unsupported');
        if (member.base?.binding && JSON.stringify([member.base.binding.params, member.base.binding.defaults, member.base.binding.result])
            !== JSON.stringify([signature.params, signature.defaults, signature.result])) {
          fail(member.decl, 'an overriding method must keep the parameter and result types of the method it overrides');
        }
        continue;
      }
      for (const which of ['get', 'set']) {
        const decl = member[which];
        if (!decl) continue;
        // An abstract property reads like a getter of its type.
        const signature = ts.isPropertyDeclaration(decl)
          ? { params: [], defaults: [], optional: [], rest: false, result: ownedType(checker.getTypeAtLocation(decl)) }
          : signatureOf(decl);
        if (!signature.result || ['bytes', 'dataview'].includes(signature.result) || hasFn(signature.result)) {
          fail(decl, 'unsupported field type: ' + unsupportedType(checker.getTypeAtLocation(decl)));
        }
        member[which + 'Binding'] = { name: memberFnName(joinName(`${prefix}${member.static ? '_static' : ''}_${which}`, snake(member.key))),
          module: info.node.getSourceFile(), declaration: decl, ...signature, thisType: member.static ? undefined : thisType,
          subst: info.subst };
        const inherited = member.base?.[which + 'Binding'];
        // A getter may narrow the optional result of the getter it overrides (the dispatcher
        // wraps it).
        const narrows = which === 'get' && inherited
          && ((definedOf(inherited.result) ?? nullishOf(inherited.result)) === signature.result
            || nullishOf(inherited.result) && optionalOf(nullishOf(inherited.result)) === signature.result);
        if (inherited && !narrows && JSON.stringify([inherited.params, inherited.result]) !== JSON.stringify([signature.params, signature.result])) {
          fail(decl, 'an overriding accessor must keep the type of the accessor it overrides');
        }
      }
    }
  }

  // The class whose constructor parameters `new C(...)` takes: C's own, or the nearest base's.
  function ctorOwnerOf(info) {
    for (let current = info; current; current = current.base) {
      if (current.synthetic || current.ctor) return current;
    }
    return undefined;
  }

  // The class member a property access names: a field, static field, method or accessor.
  function memberAt(node, quiet = false) {
    if (forcedMember?.node === node) return forcedMember.member;
    const key = !node.name && symbolAccess(node);
    if (key && key.startsWith('@@')) {
      const info = classAtValue(node.expression);
      return info && (info.members.get(key) ?? inheritedMember(info, key));
    }
    const symbol = node.name ? checker.getSymbolAtLocation(node.name)
      : recordProperty(checker.getNonNullableType(typeAt(node.expression)), key);
    const declarations = symbol?.declarations ?? [];
    const found = new Set(declarations.map(decl => memberByDecl.get(decl)).filter(Boolean));
    const templateDecl = declarations.find(decl => genericDecls.has(decl));
    if (templateDecl) {
      // A member of a generic class: the one of the instance the receiver belongs to.
      const template = genericDecls.get(templateDecl);
      let owner = classAtValue(node.expression);
      while (owner && owner.template !== template) owner = owner.base;
      const member = owner?.memberByDecl.get(templateDecl);
      if (member) found.add(member);
      else if (quiet) return genericMember(templateDecl);
      else fail(node, `unsupported member ${node.name?.text ?? node.argumentExpression.getText()} of generic class ${template.tsName}`);
    }
    if (found.size > 1) {
      if (quiet) return [...found][0];
      fail(node, 'a member read through a union of classes is unsupported');
    }
    if (found.size) return [...found][0];
    const shared = sharedMember(node);
    if (shared) return shared;
    const owner = classAtValue(node.expression);
    if (!owner) return undefined;
    // Array's members of an instance of a class extending Array: its elements' (see `arrayItems`).
    if (owner.items && declarations.length && declarations.every(decl => isDefaultLibrary(decl.getSourceFile()))) return undefined;
    if (owner.root === errorRoot && declarations.length
        && declarations.every(decl => isDefaultLibrary(decl.getSourceFile()))) {
      const field = errorRoot.members.get(node.name?.text);
      if (field) return field;
    }
    if (quiet) return undefined;
    fail(node, `unsupported member ${node.name?.text ?? node.argumentExpression.getText()} of class ${owner.tsName}`);
  }

  // The compiled class of an expression's type, if it has one.
  function classAtValue(node) {
    if (node.kind === K.SuperKeyword || node.kind === K.ThisKeyword) {
      const type = checker.getTypeAtLocation(node);
      const constraint = type.flags & ts.TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(type) : type;
      return constraint?.symbol && classOfType(constraint, node);
    }
    const type = checker.getNonNullableType(typeAt(node));
    const resolved = type.flags & ts.TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(type) : type;
    if (!resolved?.symbol || !(resolved.symbol.flags & ts.SymbolFlags.Class)) return undefined;
    return classOfType(resolved, node);
  }

  // Effect analysis of a generic class's member where no instance is known: one stand-in per
  // declaration, which every instance's member of that declaration also counts as.
  const genericMembers = keyed();
  function genericMember(decl) {
    if (!genericMembers.has(decl)) {
      const template = genericDecls.get(decl);
      const kind = ts.isMethodDeclaration(decl) ? 'method' : ts.isGetAccessorDeclaration(decl) || ts.isSetAccessorDeclaration(decl) ? 'accessor' : 'field';
      genericMembers.set(decl, { kind, key: decl.name?.text ?? '', class: template, decl, generic: true });
    }
    return genericMembers.get(decl);
  }

  function thisValue(node) {
    if (currentThis) return currentThis;
    if (ctorState) {
      fail(node, 'here `this` can only read and assign fields: the object does not exist yet (a base class constructor, a field initializer, or a constructor statement before every field is set)');
    }
    fail(node, '`this` is only supported inside instance methods, accessors and constructors of compiled classes');
  }

  // Inside a constructor, before the object exists, `this.field` is a local.
  function ctorFieldLocal(receiver, member) {
    if (!ctorState || ctorState.allocated || stripParens(receiver).kind !== K.ThisKeyword) return undefined;
    return ctorState.fieldLocals.get(member);
  }

  function narrowRead(value, node) {
    if (nullishOf(value.type)) return narrowNullish(value, node);
    if (unionAt(value.type)) return narrowUnion(value, node);
    // A dynamic value holds `undefined` itself.
    if (definedOf(value.type) === DYN) return { type: DYN, ir: dynamic.fromOptional(value.ir) };
    const defined = definedOf(value.type);
    if (defined === 'unit') {
      // Both an absent field and an explicitly undefined field read as
      // undefined. Still evaluate the receiver and perform the read.
      return { type: 'unit', ir: { kind: 'bytefallback', left: value.ir, right: UNIT } };
    }
    // An owned function value narrows to itself: TypeScript's type of it is a plain function type.
    const narrowed = defined && ownedType(checker.getTypeAtLocation(node));
    if (defined && (narrowed === defined || funcOf(defined) && narrowed && toFunc(narrowed) === defined)) {
      return { type: defined, ir: { kind: 'unwrap', value: value.ir } };
    }
    return value;
  }

  // A field, static field or getter read.
  function memberRead(node, locals) {
    if (node.expression.kind === K.SuperKeyword) return superAccessor(node, 'get');
    if (forcedMember?.node !== node) {
      const union = unionDispatch(node, node, locals, () => memberRead(node, locals));
      if (union) return union;
    }
    const member = memberAt(node);
    if (!member) return undefined;
    if (member.kind === 'method') fail(node, 'a method cannot be used as a value; wrap the call in an arrow function');
    if (member.kind === 'accessor' && member.static) {
      if (!member.get) fail(node, 'reading a property that only has a setter is unsupported');
      staticReceiver(node.expression, member);
      return { type: member.getBinding.result, ir: { kind: 'call', name: member.getBinding.name, args: [] } };
    }
    if (member.kind === 'accessor') {
      if (!member.get) fail(node, 'reading a property that only has a setter is unsupported');
      const thenTags = promises.checkGetterRead(node, member.get);
      const object = expression(node.expression, locals);
      const fn = dispatch(member, 'get');
      return { type: fn.result, ir: { kind: 'call', name: fn.name, args: [object.ir] }, thenTags };
    }
    if (member.kind === 'static') {
      staticReceiver(node.expression, member);
      if (isCollection(member.type)) staleCheck(node, member);
      return narrowRead({ type: member.type, ir: { kind: 'load', target: { kind: 'static', name: member.irName } } }, node);
    }
    const local = ctorFieldLocal(node.expression, member);
    if (local) return narrowRead({ type: member.type, ir: { kind: 'variable', name: local } }, node);
    const object = definedReceiver(expression(node.expression, locals), node.expression);
    if (!classOf(object.type) && !sharedRecordOf(object.type)) fail(node.expression, 'expected an object of a compiled class');
    if (definedOf(object.type)) fail(node.expression, 'reading a field of an object that may be missing is unsupported here; test it first');
    if (isCollection(member.type)) staleCheck(node, member);
    return narrowRead({ type: member.type, ir: { kind: 'load', target: { kind: 'field', object: object.ir, field: member.ir } } }, node);
  }

  // `super.x` (`which` = 'get') or `super.x = v` ('set'): the accessor a base class defines,
  // called on this object without dispatch, as JavaScript looks it up from the base prototype.
  // A field is the object's own property, not the prototype's, so `super.field` would be
  // `undefined`: that, methods as values and static members fail.
  function superAccessor(node, which) {
    const member = memberAt(node, true);
    if (member?.kind !== 'accessor' || member.class?.static) {
      fail(node, member?.kind === 'method' ? 'a method cannot be used as a value; call super.method() instead'
        : 'super.property only reads and writes accessors of a base class (a field read through super is undefined in JavaScript)');
    }
    if (!member[which]?.body) fail(node, `the base class defines no ${which === 'get' ? 'getter' : 'setter'} ${member.key} with a body`);
    const receiver = thisValue(node.expression).ir;
    const fn = member[which + 'Binding'];
    if (which === 'set') return { ...fn, receiver };
    const thenTags = promises.checkGetterRead(node, member.get);
    return { type: fn.result, ir: { kind: 'call', name: fn.name, args: [receiver] }, thenTags };
  }

  // Calls of methods (with dynamic dispatch), static methods and `super.method()`.
  function classCall(node, locals) {
    const callee = stripParens(node.expression);
    if (callee.kind === K.SuperKeyword) {
      fail(node, 'super(...) is only supported as a top-level statement of a derived class constructor');
    }
    if (!namedAccess(callee) || q(callee) || q(node)) return undefined;
    const isSuper = callee.expression.kind === K.SuperKeyword;
    if (!isSuper && forcedMember?.node !== callee) {
      const union = unionDispatch(node, callee, locals, () => classCall(node, locals));
      if (union) return union;
    }
    const member = memberAt(callee);
    if (!member) return undefined;
    if ((member.kind === 'field' || member.kind === 'static') && funcOf(definedOf(member.type) ?? member.type)) return undefined;
    if (member.kind !== 'method') fail(node, 'calling a field or accessor value is unsupported; declare a method');
    // A generic method: the instance for this call's types (it is never overridden).
    const binding = member.binding.generic ? instantiate(member.binding, node) : member.binding;
    if (node.typeArguments && !member.binding.generic) fail(node, 'explicit type arguments are unsupported');
    const args = argumentValues(binding, node, locals);
    if (member.static) {
      staticReceiver(callee.expression, member);
      return { type: binding.result, ir: { kind: 'call', name: callName(binding, node.arguments.length),
        args: callArguments(binding, node, args, locals) } };
    }
    let fn;
    let receiver;
    if (isSuper) {
      if (!member.decl.body) fail(node, 'super.method() of an abstract method');
      fn = binding;
      receiver = thisValue(callee.expression).ir;
    } else {
      fn = member.binding.generic ? binding : dispatch(member, 'method');
      receiver = expression(callee.expression, locals).ir;
    }
    return { type: fn.result, ir: { kind: 'call', name: callName(fn, node.arguments.length), args: [receiver, ...callArguments(fn, node, args, locals)] } };
  }

  // Members that override `member` in subclasses, deepest class first.
  function overridersOf(member, which) {
    const found = [];
    for (const info of classList) {
      if (info === member.class || !extendsClass(info, member.class)) continue;
      const own = info.members.get(member.key);
      if (!own || own.class !== info) continue;
      let link = own;
      while (link && link !== member) link = link.base;
      if (!link) continue;
      if (which === 'method' ? own.decl?.body : own[which]?.body) found.push(own);
    }
    return found.sort((a, b) => b.class.depth - a.class.depth);
  }

  function implementationOf(member, which) {
    if (which === 'method') return member.decl.body ? member.binding : undefined;
    return member[which]?.body ? member[which + 'Binding'] : undefined;
  }

  // The function a call of `member` goes to: its implementation when nothing overrides it,
  // else a dispatcher testing the object's class, deepest override first.
  function dispatch(member, which) {
    const own = which === 'method' ? member.binding : member[which + 'Binding'];
    const overriders = overridersOf(member, which);
    const implementation = implementationOf(member, which);
    if (!overriders.length && implementation) return implementation;
    member.dispatchers ??= {};
    if (!member.dispatchers[which]) {
      const binding = { ...own, name: memberFnName(own.name + '_dyn'), defaults: own.params.map(() => false),
        exported: false };
      binding.forwardCount = overriders.some(other => readsCount(implementationOf(other, which)?.declaration));
      member.dispatchers[which] = binding;
      pendingDispatch.push({ binding, implementation,
        overriders: overriders.map(other => ({ class: other.class, fn: implementationOf(other, which) })) });
    }
    return member.dispatchers[which];
  }

  function emitDispatcher({ binding, implementation, overriders }, name = binding.name, count = binding.params.length) {
    const args = binding.params.map((type, index) => ({ name: '__tsr_a' + index, type }));
    const self = { kind: 'variable', name: 'this' };
    const call = fn => {
      const ir = { kind: 'call', name: callName(fn, count), args: [self, ...args.map(arg => ({ kind: 'variable', name: arg.name }))] };
      if (fn.result !== binding.result && nullishOf(binding.result) === fn.result) return { kind: 'some', value: { kind: 'some', value: ir } };
      // `T | null` into `T | null | undefined`: null stays null.
      if (fn.result !== binding.result && nullishOf(binding.result) && optionalOf(nullishOf(binding.result)) === fn.result) return { kind: 'some', value: ir };
      return fn.result !== binding.result && definedOf(binding.result) === fn.result ? { kind: 'some', value: ir } : ir;
    };
    const leave = fn => binding.result === 'void'
      ? [{ kind: 'expr', value: call(fn) }, { kind: 'return', value: { kind: 'void' } }]
      : [{ kind: 'return', value: call(fn) }];
    const body = overriders.map(({ class: info, fn }) => ({ kind: 'if',
      test: { kind: 'instanceof', value: self, class: info.name }, yes: leave(fn) }));
    if (implementation) body.push(...leave(implementation));
    else body.push({ kind: 'unreachable' });
    dropEmptyReturn(body, binding.result);
    emitted.push({ kind: 'function', name, params: [{ name: 'this', type: binding.thisType }, ...args],
      result: binding.result, body, exported: false });
  }

  // `new C(args)` of a compiled class.
  function newObject(node, locals) {
    const target = node.expression;
    if (ts.isClassExpression(stripParens(target))) fail(node, 'class expressions are unsupported');
    let info = (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) && classBySymbol.get(targetSymbol(target));
    if (!info) return undefined;
    if (info.abstract) fail(node, 'cannot create an instance of an abstract class');
    if (info.generic) {
      info = classOfType(checker.getTypeAtLocation(node), node);
      if (!info) fail(node, 'unsupported type arguments of a generic class: ' + typeName(checker.getTypeAtLocation(node)));
    } else if (node.typeArguments) fail(node, 'explicit type arguments are unsupported');
    if (info.items && node.arguments?.length && !info.ctor) {
      fail(node, `new ${info.tsName}(...) with arguments is unsupported (Array's constructor takes a length or the elements); push them`);
    }
    const args = argumentValues(info.ctorBinding, node, locals);
    return { type: classType(info), ir: { kind: 'call', name: callName(info.ctorBinding, node.arguments?.length ?? 0),
      args: callArguments(info.ctorBinding, node, args, locals) } };
  }

  // Array.isArray and the built-in array constructors test the runtime
  // alternative, including Buffer's Uint8Array prototype.
  function arrayTest(node, name, locals) {
    const value = expression(node, locals);
    if (value.type === DYN) fail(node, 'an array test needs a known value type');
    const type = unshared(value.type);
    const base = nullishOf(type) ?? definedOf(type) ?? type;
    const members = unionOf(base);
    const target = TYPED_ARRAYS.get(name);
    const matches = member => {
      if (name === 'Array') return elementOf(member) || member === 'match'
        || classOf(member) && classList.some(info => info.name === classOf(member) && info.items);
      if (member === 'host<buffer>') return name === 'Uint8Array';
      if (heldMember(member) === 'typed<u8>' && isArrayBuffer(checker.getNonNullableType(typeAt(node)))) {
        return name === 'ArrayBuffer';
      }
      return target && typedOf(heldMember(member)) === target;
    };
    const selected = (members ?? [base]).filter(matches);
    const test = ir => {
      if (!selected.length) return FALSE;
      if (!members || selected.length === members.length) return TRUE;
      return selected.map(type => ({ kind: 'union', op: 'is', value: ir, type }))
        .reduce((left, right) => ({ kind: 'binary', op: '||', left, right }));
    };
    return presentTest(value, type, test);
  }

  // Bind an effectful operand once, even if its type makes the test constant.
  function presentTest(value, type, test) {
    const present = ir => ({ kind: 'isundefined', value: ir, negate: true });
    const check = ir => {
      if (nullishOf(type)) {
        const inner = { kind: 'unwrap', value: ir };
        return { kind: 'binary', op: '&&', left: present(ir), right: { kind: 'binary', op: '&&',
          left: present(inner), right: test({ kind: 'unwrap', value: inner }) } };
      }
      if (definedOf(type)) return { kind: 'binary', op: '&&', left: present(ir), right: test({ kind: 'unwrap', value: ir }) };
      return test(ir);
    };
    if (!value.ir || value.ir.kind === 'variable') return { type: 'bool', ir: check(value.ir) };
    const local = '__tsr_type_test' + chainCount++;
    return { type: 'bool', ir: { kind: 'bind', name: local, value: value.ir, then: check({ kind: 'variable', name: local }) } };
  }

  function instanceOfIr(node, locals) {
    const right = stripParens(node.right);
    const reason = rejectionReason(node.left, locals);
    if (reason && ts.isIdentifier(right) && right.text === 'Error' && builtin(right)) {
      return { type: 'bool', ir: { kind: 'errorpart', value: reason, part: 'iserror' } };
    }
    if (reason) {
      const errors = ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'DOMException'];
      if (ts.isIdentifier(right) && errors.includes(right.text) && builtin(right)) {
        return { type: 'bool', ir: withReason(reason, name => ({ kind: 'caughtis', name, builtin: right.text })) };
      }
      const info = (ts.isIdentifier(right) || ts.isPropertyAccessExpression(right)) && classBySymbol.get(targetSymbol(right));
      if (!info) fail(node.right, 'instanceof on a caught error requires an error class');
      return { type: 'bool', ir: withReason(reason, name => {
        if (!info.generic) return { kind: 'caughtis', name, class: info.name };
        const tests = [...info.instances.values()].map(instance => ({ kind: 'caughtis', name, class: instance.name }));
        return tests.length ? tests.reduce((left, right) => ({ kind: 'binary', op: '||', left, right })) : FALSE;
      }) };
    }
    if (ts.isIdentifier(right) && (right.text === 'Array' || right.text === 'ArrayBuffer' || TYPED_ARRAYS.has(right.text))
        && builtin(right)) return arrayTest(node.left, right.text, locals);
    let info = (ts.isIdentifier(right) || ts.isPropertyAccessExpression(right)) && classBySymbol.get(targetSymbol(right));
    if (!info && ts.isIdentifier(right) && right.text === 'Error' && builtin(right) && errorRoot) info = errorRoot;
    if (!info) fail(node.right, 'instanceof requires a class declared in the compiled modules');
    // `static [Symbol.hasInstance](value)` of the class or a base class decides instanceof.
    let hasInstance;
    for (let current = info; current && !hasInstance; current = current.base) hasInstance = current.statics?.get('@@hasInstance');
    if (hasInstance) {
      const fn = hasInstance.binding;
      if (fn.params.length !== 1 || fn.result !== 'bool') fail(hasInstance.decl, '[Symbol.hasInstance] must take one value and return a boolean');
      const value = expression(node.left, locals);
      return { type: 'bool', ir: { kind: 'call', name: fn.name, args: [coerce(value, fn.params[0], node.left)] } };
    }
    const value = expression(node.left, locals);
    const unionHandle = unionObject(nullishOf(value.type) ?? definedOf(value.type) ?? value.type);
    if (unionHandle) {
      if (info.generic) fail(node.right, 'instanceof of a generic class on a union is unsupported');
      const test = ir => {
        const holds = { kind: 'union', op: 'is', value: ir, type: unionHandle };
        if (info.root.name !== objectOf(unionHandle)) return FALSE;
        if (!info.base && classList.every(other => other === info || other.root !== info.root)) return holds;
        return { kind: 'binary', op: '&&', left: holds,
          right: { kind: 'instanceof', value: { kind: 'union', op: 'get', value: ir, type: unionHandle }, class: info.name } };
      };
      return presentTest(value, value.type, test);
    }
    if (!objectOf(value.type)) fail(node.left, 'instanceof requires an object of a compiled class');
    if (info.generic) {
      // `x instanceof Box` holds for every instantiation of Box in x's hierarchy.
      const root = objectOf(value.type);
      const candidates = [...info.instances.values()].filter(instance => instance.root.name === root);
      if (candidates.length > 1 && !isPure(node.left)) fail(node.left, 'instanceof of a generic class needs a pure operand');
      if (!candidates.length) {
        if (!isPure(node.left)) fail(node.left, 'instanceof of a generic class needs a pure operand');
        return { type: 'bool', ir: FALSE };
      }
      return { type: 'bool', ir: candidates.map(instance => ({ kind: 'instanceof', value: value.ir, class: instance.name }))
        .reduce((left, right) => ({ kind: 'binary', op: '||', left, right })) };
    }
    return { type: 'bool', ir: { kind: 'instanceof', value: value.ir, class: info.name } };
  }

  // Statements that change objects: field assignment, `++`/`--` on fields, setters, and
  // in-place changes of collections held in fields.
  function classUpdate(update, locals) {
    const logical = logicalAssignment(update, locals);
    if (logical) return logical.statements;
    const changed = arrayClassCall(update, locals, true);
    if (changed) return changed.statements ?? (changed.ir ? [{ kind: 'expr', value: changed.ir }] : []);
    const written = arrayClassWrite(update, locals);
    if (written) return written;
    if ((ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken)) {
      let operand = stripParens(update.operand);
      // `o.count!++` of an optional number field the checker cannot prove defined.
      let asserted = ts.isNonNullExpression(operand);
      if (asserted) operand = stripParens(operand.expression);
      const keyed = sharedKeyedWrite(operand, update.operator === K.PlusPlusToken ? '+=' : '-=',
        { type: 'f64', ir: { kind: 'literal', type: 'f64', value: '1' } }, locals);
      if (keyed) return keyed;
      if (!namedAccess(operand) || q(operand)) return undefined;
      if (forcedMember?.node !== operand) {
        const union = unionDispatch(update, operand, locals, () => classUpdate(update, locals));
        if (union) return union;
      }
      const member = memberAt(operand);
      if (!member) return undefined;
      // A read the checker narrows to a number, as `memberRead` unwraps it.
      if (member.type === 'optionalnumber' && valueType(checker.getTypeAtLocation(operand)) === 'f64') asserted = true;
      if (asserted && insideCaughtBlock(update)) fail(update, 'a non-null assertion inside a try block with a catch clause is unsupported');
      return assignMember(operand, member, update.operator === K.PlusPlusToken ? '+=' : '-=',
        { type: 'f64', ir: { kind: 'literal', type: 'f64', value: '1' } }, update, locals, asserted);
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression) && !q(update)
        && update.expression.name.text === 'push' && arrayClassAt(update.expression.expression)) {
      const receiver = update.expression.expression;
      const info = arrayClassAt(receiver);
      const args = update.arguments;
      if (args.some(ts.isSpreadElement)) fail(update, 'spread arguments are unsupported');
      itemsNode = receiver;
      let object;
      try {
        object = expression(receiver, locals);
      } finally {
        itemsNode = undefined;
      }
      if (classOf(object.type) !== info.root.name) fail(receiver, `expected a ${info.tsName}`);
      if (!args.length) return [];
      const element = elementOf(info.items.type);
      const values = args.map(arg => coerce(owned(expression(arg, locals), arg), element, arg));
      return [{ kind: 'expr', value: { kind: 'mutate', target: { kind: 'field', object: object.ir, field: info.items.ir }, op: 'push', args: values } }];
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression) && !q(update)) {
      const receiver = stripParens(update.expression.expression);
      if (!ts.isPropertyAccessExpression(receiver) || q(receiver) || !FIELD_MUTATORS.has(update.expression.name.text)) return undefined;
      const member = memberAt(receiver, true);
      if (!member || (member.kind !== 'field' && member.kind !== 'static')) return undefined;
      // `this.cache.set(k, v)` of an object field is a method call.
      if (handleOf(member.type)) return undefined;
      return fieldMutation(update, receiver, member, locals);
    }
    if (!ts.isBinaryExpression(update) || !assignment.has(update.operatorToken.kind)) return undefined;
    const left = stripParens(update.left);
    const keyed = sharedKeyedWrite(left, assignment.get(update.operatorToken.kind), update.right, locals);
    if (keyed) return keyed;
    if ((ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) && !q(left)) {
      const inner = stripParens(left.expression);
      const member = ts.isPropertyAccessExpression(inner) && !q(inner) && memberAt(inner, true);
      if (member && member.kind === 'field' && numericTyped(member.type) && ts.isElementAccessExpression(left)
          && update.operatorToken.kind === K.EqualsToken && !ctorFieldLocal(inner.expression, member)) {
        // `o.words[i] = v` of a typed array field: written under the object's lock.
        const index = expression(left.argumentExpression, locals);
        const value = expression(update.right, locals);
        if (index.type !== 'f64' || value.type !== 'f64') fail(left, 'typed array writes need a numeric index and value');
        return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(inner, member, locals), op: 'typedset',
          args: [index.ir, value.ir] } }];
      }
      if (member && member.kind === 'field' && ['f64', 'bool', 'text'].includes(elementOf(member.type))
          && !tupleOf(member.type)
          && ts.isElementAccessExpression(left) && update.operatorToken.kind === K.EqualsToken
          && !ctorFieldLocal(inner.expression, member)) {
        if (insideCaughtBlock(left)) fail(left, 'an array element write inside a try block with a catch clause is unsupported');
        // The runtime locks the field after evaluating the operands. A call
        // or a getter could have replaced the array in the meantime.
        const effects = { direct: new Set(), callees: new Set() };
        scanEffects(left.argumentExpression, effects);
        scanEffects(update.right, effects);
        if (effects.callees.size || effects.direct.has(ALL_FIELDS)) {
          fail(left, 'array field writes need an index and value that cannot replace the array');
        }
        const index = expression(left.argumentExpression, locals);
        if (index.type !== 'f64') fail(left, 'array writes need a numeric index');
        const value = coerce(owned(expression(update.right, locals), update.right), elementOf(member.type), update.right);
        return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(inner, member, locals), op: 'setindex',
          args: [index.ir, value] } }];
      }
      if (member && (member.kind === 'field' || member.kind === 'static') && isCollection(member.type)) {
        if (!dictOf(member.type) || update.operatorToken.kind !== K.EqualsToken) {
          fail(left, 'changing an element of an array, Map or Set field this way is unsupported');
        }
        const key = ts.isPropertyAccessExpression(left)
          ? { type: 'text', ir: { kind: 'textliteral', units: Array.from({ length: left.name.text.length }, (_, i) => left.name.text.charCodeAt(i)) } }
          : expression(left.argumentExpression, locals);
        if (key.type !== 'text') fail(left, 'dictionary keys must be strings');
        const value = coerce(owned(expression(update.right, locals), update.right), dictOf(member.type), update.right);
        const local = ctorFieldLocal(inner.expression, member);
        if (local) return [{ kind: 'dictset', name: local, key: key.ir, value }];
        return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(inner, member, locals), op: 'dictset', args: [key.ir, value] } }];
      }
    }
    if (namedAccess(left) && !q(left)) {
      if (left.expression.kind === K.SuperKeyword) {
        if (update.operatorToken.kind !== K.EqualsToken) fail(left, 'compound assignment of super.property is unsupported');
        const set = superAccessor(left, 'set');
        return [{ kind: 'expr', value: { kind: 'call', name: set.name, args: [set.receiver,
          coerce(owned(expression(update.right, locals), update.right), set.params[0], update.right)] } }];
      }
      const op = assignment.get(update.operatorToken.kind);
      let value;
      const union = unionDispatch(update, left, locals, () => assignMember(left, memberAt(left), op,
        value ??= owned(expression(update.right, locals), update.right), update.right, locals));
      if (union) return union;
      const member = memberAt(left);
      if (!member) return undefined;
      return assignMember(left, member, op, owned(expression(update.right, locals), update.right), update.right, locals);
    }
    if (ts.isElementAccessExpression(left) && !q(left) && objectOf(valueType(typeAt(left.expression)))
        && !sharedCollectionAt(left.expression)) {
      if (update.operatorToken.kind !== K.EqualsToken) fail(left, 'compound assignment of an index property is unsupported');
      const object = expression(left.expression, locals);
      // `list[list.length++] = value`: the index is the property's old value, and the property
      // changes before the value is evaluated, as in JavaScript (the receivers are names).
      const position = stripParens(left.argumentExpression);
      const counter = ts.isPostfixUnaryExpression(position) && stripParens(position.operand);
      const before = [];
      let access;
      if (counter && ts.isPropertyAccessExpression(counter) && !q(counter) && isPure(counter)
          && (position.operator === K.PlusPlusToken || position.operator === K.MinusMinusToken)) {
        const member = memberAt(counter);
        const old = member && expression(counter, locals);
        const info = classAtValue(left.expression);
        const field = info && indexFieldOf(info);
        if (old?.type !== 'f64' || !field) fail(position, 'an array-like index counter must be a number property');
        const temp = '__tsr_assigned_' + (++assignedCount);
        locals.set(Symbol(temp), { name: temp, type: 'f64', mutable: false });
        const read = { kind: 'variable', name: temp };
        before.push({ kind: 'let', name: temp, type: 'f64', mutable: false, value: old.ir },
          ...assignMember(counter, member, '=', { type: 'f64', ir: { kind: 'binary', op: position.operator === K.PlusPlusToken ? '+' : '-',
            left: read, right: { kind: 'literal', type: 'f64', value: '1' } } }, position, locals));
        access = { field, key: { kind: 'numbertext', value: read } };
      } else {
        access = indexAccess(left, locals);
      }
      if (!access) fail(left, 'computed member access on objects is unsupported');
      const value = coerce(owned(expression(update.right, locals), update.right), dictOf(access.field.type), update.right);
      return [...before, { kind: 'expr', value: { kind: 'mutate', target: { kind: 'field', object: object.ir, field: access.field.ir },
        op: 'dictset', args: [access.key, value] } }];
    }
    return undefined;
  }

  // An in-place change of a shared collection (`list.push(x)`, `map.set(k, v)`, `d[k] = v`,
  // `delete d[k]`, `list.sort(compare)`), made on the collection its handle holds, so every
  // reference sees it.
  function sharedUpdate(update, locals) {
    if (!sharedCollections.size) return undefined;
    const handle = receiver => {
      const value = definedReceiver(expression(receiver, locals), receiver);
      if (definedOf(value.type)) fail(receiver, 'changing a collection that may be missing is unsupported here; test it first');
      return { kind: 'field', object: value.ir, field: 'items' };
    };
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression) && !q(update.expression) && !q(update)
        && CHANGING_METHODS.has(update.expression.name.text)) {
      const receiver = stripParens(update.expression.expression);
      const info = handleAt(receiver, locals);
      if (!info) return undefined;
      const op = update.expression.name.text;
      const type = info.sharedCollection;
      const args = update.arguments;
      if (args.some(ts.isSpreadElement)) fail(update, 'spread arguments are unsupported');
      if ((op === 'sort' || op === 'reverse') && elementOf(type)) {
        const sorted = sharedSort(update, receiver, info, locals);
        const { ir } = sorted;
        return [{ kind: 'let', name: ir.name, type: sorted.type, mutable: false, value: ir.value },
          ...ir.effects.map(value => ({ kind: 'expr', value }))];
      }
      if (numericTyped(type)) {
        // `set(source, offset?)` and `fill(v, start?, end?)` under the handle's lock (the source
        // is read first: it may be the same array). Reordering is not supported yet.
        if (op !== 'set' && op !== 'fill') fail(update, `typed array ${op} on a shared typed array is unsupported`);
        const lowered = args.map(arg => expression(arg, locals));
        if (op === 'set') {
          if (!args.length || args.length > 2) fail(update, 'set takes a source and an optional offset');
          if (lowered[0].type !== arrayOf('f64') && !numericTyped(lowered[0].type) && lowered[0].type !== 'bytes') {
            fail(args[0], 'set copies from a number array or a typed array');
          }
          if (lowered[1] && lowered[1].type !== 'f64') fail(args[1], 'set offset must be a number');
        } else if (!args.length || args.length > 3 || lowered.some(value => value.type !== 'f64')) {
          fail(update, 'fill takes a number and optional numeric bounds');
        }
        return [{ kind: 'expr', value: { kind: 'mutate', target: handle(receiver), op: op === 'set' ? 'typedcopy' : 'typedfill',
          args: lowered.map(value => value.ir) } }];
      }
      if (['pop', 'shift', 'unshift', 'splice', 'fill'].includes(op)) {
        return [{ kind: 'expr', value: sharedArrayChange(update, receiver, info, locals).ir }];
      }
      if (op === 'push') {
        const element = elementOf(type);
        if (!element) fail(update, 'push requires an array');
        if (!args.length) return [];
        const target = handle(receiver);
        const items = args.map(arg => coerce(owned(expression(arg, locals), arg), element, arg));
        return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'push', args: items } }];
      }
      const key = keyOf(type);
      const value = mapOf(type)?.[1];
      if (!['set', 'add', 'delete', 'clear'].includes(op) || !key) fail(update, `${op} on a shared collection is unsupported`);
      const arity = { set: 2, add: 1, delete: 1, clear: 0 }[op];
      if (args.length !== arity || op === 'set' && !value || op === 'add' && value) fail(update, `unsupported ${value ? 'Map' : 'Set'}.${op} call`);
      const target = handle(receiver);
      const lowered = op === 'set'
        ? [coerce(expression(args[0], locals), key, args[0]), coerce(owned(expression(args[1], locals), args[1]), value, args[1])]
        : args.map(arg => coerce(expression(arg, locals), key, arg));
      return [{ kind: 'expr', value: { kind: 'mutate', target, op, args: lowered } }];
    }
    if (ts.isBinaryExpression(update) && assignment.has(update.operatorToken.kind)) {
      let left = stripParens(update.left);
      // `xs[i]! += v`: the assertion is erased; a missing element reads as undefined (NaN).
      if (ts.isNonNullExpression(left) && update.operatorToken.kind !== K.EqualsToken) left = stripParens(left.expression);
      if (!(ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) || q(left)) return undefined;
      const receiver = stripParens(left.expression);
      const info = handleAt(receiver, locals);
      if (!info) return undefined;
      const type = info.sharedCollection;
      if (numericTyped(type) && ts.isElementAccessExpression(left) && update.operatorToken.kind === K.EqualsToken) {
        // `bytes[i] = v`: converted to the element type; an index outside writes nothing.
        const target = handle(receiver);
        const index = expression(left.argumentExpression, locals);
        const value = expression(update.right, locals);
        if (index.type !== 'f64' || value.type !== 'f64') fail(left, 'typed array writes need a numeric index and value');
        return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'typedset', args: [index.ir, value.ir] } }];
      }
      if (elementOf(type) && ts.isElementAccessExpression(left) && update.operatorToken.kind === K.EqualsToken && !tupleOf(type)) {
        // An index that is neither inside the array nor at its end panics, which a catch clause
        // could otherwise observe.
        if (insideCaughtBlock(left)) fail(left, 'an array element write inside a try block with a catch clause is unsupported');
        const target = handle(receiver);
        const index = expression(left.argumentExpression, locals);
        if (index.type !== 'f64') fail(left.argumentExpression, 'element writes need a numeric index');
        const value = coerce(owned(expression(update.right, locals), update.right), elementOf(type), update.right);
        return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'setindex', args: [index.ir, value] } }];
      }
      const compound = assignment.get(update.operatorToken.kind);
      if ((elementOf(type) === 'f64' || numericTyped(type)) && ts.isElementAccessExpression(left)
          && ['+=', '-=', '*=', '/=', '%='].includes(compound)) {
        // `xs[i] += v`: the handle and index are evaluated once, then the element is read (NaN
        // when missing), then the right side, and the result is written back.
        if (insideCaughtBlock(left) && !numericTyped(type)) fail(left, 'an array element write inside a try block with a catch clause is unsupported');
        const object = definedReceiver(expression(receiver, locals), receiver);
        if (definedOf(object.type)) fail(receiver, 'changing a collection that may be missing is unsupported here; test it first');
        const index = expression(left.argumentExpression, locals);
        if (index.type !== 'f64') fail(left.argumentExpression, 'element writes need a numeric index');
        const handleName = '__tsr_handle' + chainCount++;
        const indexName = '__tsr_index' + chainCount++;
        const target = { kind: 'field', object: { kind: 'variable', name: handleName }, field: 'items' };
        const read = { kind: 'bytefallback', left: { kind: 'arrayat', input: { kind: 'load', target }, index: { kind: 'variable', name: indexName } },
          right: { kind: 'nonfinite', value: 'nan' } };
        const right = expression(update.right, locals);
        if (right.type !== 'f64') fail(update.right, 'compound element assignment requires numbers');
        const value = { kind: 'binary', op: compound.slice(0, -1), left: read, right: right.ir };
        return [
          { kind: 'let', name: handleName, type: object.type, mutable: false, value: object.ir },
          { kind: 'let', name: indexName, type: 'f64', mutable: false, value: index.ir },
          { kind: 'expr', value: { kind: 'mutate', target, op: numericTyped(type) ? 'typedset' : 'setindex',
            args: [{ kind: 'variable', name: indexName }, value] } },
        ];
      }
      if (!dictOf(type) || update.operatorToken.kind !== K.EqualsToken) {
        fail(left, 'changing an element of a shared array, Map or Set this way is unsupported');
      }
      const target = handle(receiver);
      const key = ts.isPropertyAccessExpression(left)
        ? { type: 'text', ir: { kind: 'textliteral', units: Array.from({ length: left.name.text.length }, (_, i) => left.name.text.charCodeAt(i)) } }
        : expression(left.argumentExpression, locals);
      if (key.type !== 'text' && key.type !== 'f64') fail(left, 'dictionary keys must be strings or numbers');
      const value = coerce(owned(expression(update.right, locals), update.right), dictOf(type), update.right);
      return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'dictset',
        args: [key.type === 'f64' ? { kind: 'numbertext', value: key.ir } : key.ir, value] } }];
    }
    if (ts.isDeleteExpression(update) && ts.isElementAccessExpression(stripParens(update.expression))) {
      const access = stripParens(update.expression);
      const info = handleAt(stripParens(access.expression), locals);
      if (!info) return undefined;
      if (!dictOf(info.sharedCollection)) fail(update, 'delete is supported on dictionary keys');
      const target = handle(stripParens(access.expression));
      const key = expression(access.argumentExpression, locals);
      if (key.type !== 'text') fail(access.argumentExpression, 'dictionary keys must be strings');
      return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'dictdelete', args: [key.ir] } }];
    }
    return undefined;
  }

  // `xs.sort(compare?)` and `xs.reverse()` of a shared array, as V8 does them: the elements are
  // copied, the copy is sorted (the comparator sees, and may change, the array itself), and the
  // sorted elements are written back over the first positions. The value is the same array.
  function sharedSort(node, receiver, info, locals) {
    const op = node.expression.name.text;
    const element = elementOf(info.sharedCollection);
    if (!element) fail(node, `${op} requires an array`);
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    if (args.length > (op === 'sort' ? 1 : 0)) fail(node, `unsupported ${op} arguments`);
    if (op === 'sort' && !args.length && !['text', 'f64', 'bool'].includes(element)) {
      fail(node, 'sort without a comparator compares strings; supported for string, number and boolean arrays');
    }
    const value = definedReceiver(expression(receiver, locals), receiver);
    if (definedOf(value.type)) fail(receiver, 'changing a collection that may be missing is unsupported here; test it first');
    const name = '__tsr_sorted' + chainCount++;
    const target = { kind: 'field', object: { kind: 'variable', name }, field: 'items' };
    const sorted = { kind: 'arraysort', input: { kind: 'load', target } };
    if (op === 'reverse') sorted.reverse = true;
    else if (args.length) sorted.callback = lowerCallback(args[0], locals, { element, result: 'f64', owner: 'sort' });
    return { type: value.type, ir: { kind: 'bind', name, value: value.ir,
      effects: [{ kind: 'mutate', target, op: 'writeback', args: [sorted] }], then: { kind: 'variable', name } } };
  }

  // `pop()`, `shift()`, `unshift(...items)`, `splice(start?, count?, ...items)` and
  // `fill(value, start?, end?)` of a shared array: one change of the collection the handle
  // holds, under its lock, after every argument is evaluated. The value is the call's result.
  function sharedArrayChange(node, receiver, info, locals) {
    const op = node.expression.name.text;
    const element = elementOf(info.sharedCollection);
    if (!element) fail(node, `${op} requires an array`);
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const value = definedReceiver(expression(receiver, locals), receiver);
    if (definedOf(value.type)) fail(receiver, 'changing a collection that may be missing is unsupported here; test it first');
    const target = { kind: 'field', object: value.ir, field: 'items' };
    const number = arg => {
      const lowered = expression(arg, locals);
      if (lowered.type !== 'f64') fail(arg, `${op} takes numeric positions`);
      return lowered.ir;
    };
    const items = list => list.map(arg => coerce(owned(expression(arg, locals), arg), element, arg));
    const removed = definedOf(element) ? element : optionalOf(element);
    if (op === 'pop' || op === 'shift') {
      if (args.length) fail(node, `${op} takes no arguments`);
      return { type: removed, ir: { kind: 'mutate', target, op, args: [] } };
    }
    if (op === 'unshift') return { type: 'f64', ir: { kind: 'mutate', target, op, args: items(args) } };
    if (op === 'fill') {
      if (!args.length || args.length > 3) fail(node, 'fill takes a value and optional bounds');
      const [fill, ...bounds] = args;
      const filled = coerce(owned(expression(fill, locals), fill), element, fill);
      const positions = bounds.map(number);
      if (positions.length < 2) positions.push(...[{ kind: 'literal', type: 'f64', value: '0' },
        { kind: 'nonfinite', value: 'infinity' }].slice(positions.length));
      return { type: value.type, ir: { kind: 'mutate', target, op: 'fill', args: [filled, ...positions] } };
    }
    // splice: no arguments deletes nothing; a start alone deletes to the end.
    const start = args.length ? number(args[0]) : { kind: 'literal', type: 'f64', value: '0' };
    const counted = { kind: 'literal', type: 'bool', value: String(args.length !== 1) };
    const count = args.length >= 2 ? number(args[1]) : { kind: 'literal', type: 'f64', value: '0' };
    return { type: info.sharedCollection, ir: { kind: 'mutate', target, op, args: [start, counted, count, ...items(args.slice(2))] } };
  }

  // The shared collection class of a receiver that holds a handle: by its type, except that a
  // local holds what it was bound to (a copy of module data, say, is no handle).
  function handleAt(receiver, locals) {
    let bare = stripParens(receiver);
    while (ts.isNonNullExpression(bare)) bare = stripParens(bare.expression);
    const local = ts.isIdentifier(bare) && locals.get(checker.getSymbolAtLocation(bare));
    if (local) return local.cell ? undefined : sharedCollectionOf(definedOf(local.type) ?? local.type);
    return sharedCollectionAt(receiver);
  }

  // `delete d[k];` of a dictionary (a local or a field) or of an index of an array-like
  // object: the key is removed, so a later write adds it at the end of the property order.
  // (Deleting an own data property of a plain object always succeeds.)
  function deleteIr(node, locals) {
    const dynamicDelete = dynamic.deletion(node, locals);
    if (dynamicDelete) return dynamicDelete;
    const target = stripParens(node.expression);
    if (!ts.isElementAccessExpression(target) || q(target)) fail(node, 'delete is supported on dictionary keys and array-like indexes');
    const receiver = stripParens(target.expression);
    const receiverType = unshared(valueType(typeAt(receiver)));
    if (dictOf(receiverType)) {
      const key = expression(target.argumentExpression, locals);
      if (key.type !== 'text') fail(target.argumentExpression, 'dictionary keys must be strings');
      const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      if (local) {
        if (local.parameter && !local.changes) fail(receiver, 'dictionary parameters are borrowed read-only; copy into a local first');
        return [{ kind: 'dictdelete', name: local.name, key: key.ir }];
      }
      const state = !local && stateCollectionAt(receiver);
      if (state) {
        usedData.add(state);
        return [{ kind: 'expr', value: { kind: 'mutate', target: { kind: 'static', name: state.irName }, op: 'dictdelete', args: [key.ir] } }];
      }
      const member = ts.isPropertyAccessExpression(receiver) && !q(receiver) && memberAt(receiver, true);
      if (member && (member.kind === 'field' || member.kind === 'static')) {
        if (ctorFieldLocal(receiver.expression, member)) fail(node, 'delete of a field under construction is unsupported');
        return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(receiver, member, locals, true), op: 'dictdelete', args: [key.ir] } }];
      }
      fail(receiver, 'delete requires a dictionary local or field');
    }
    if (objectOf(receiverType)) {
      const object = expression(target.expression, locals);
      const access = indexAccess(target, locals);
      if (!access) fail(target, 'computed member access on objects is unsupported');
      return [{ kind: 'expr', value: { kind: 'mutate', target: { kind: 'field', object: object.ir, field: access.field.ir },
        op: 'dictdelete', args: [access.key] } }];
    }
    fail(node, 'delete is supported on dictionary keys and array-like indexes');
  }

  // A static member is named through a class: `this` in a static method is whichever class
  // the call went through, which is unsupported.
  function staticReceiver(receiver, member, assigning = false) {
    const named = stripParens(receiver);
    const info = (ts.isIdentifier(named) || ts.isPropertyAccessExpression(named)) && classBySymbol.get(targetSymbol(named));
    if (!info) fail(receiver, 'static members must be named through their class (`this` in static methods is unsupported)');
    if (assigning && info !== member.class && info.statics !== member.class) fail(receiver, 'assigning a static field through a subclass is unsupported');
  }

  function fieldTarget(access, member, locals, assigning = false) {
    if (member.kind === 'static') {
      staticReceiver(access.expression, member, assigning);
      return { kind: 'static', name: member.irName };
    }
    const object = definedReceiver(expression(access.expression, locals), access.expression);
    if (!classOf(object.type) && !sharedRecordOf(object.type)) fail(access.expression, 'expected an object of a compiled class');
    if (definedOf(object.type)) fail(access.expression, 'changing a field of an object that may be missing is unsupported here; test it first');
    return { kind: 'field', object: object.ir, field: member.ir };
  }

  function combineField(type, op, read, value, valueNode, asserted = false) {
    if (asserted && type === 'optionalnumber' && value.type === 'f64') {
      return coerce({ type: 'f64', ir: { kind: 'binary', op: op.slice(0, -1), left: { kind: 'unwrap', value: read }, right: value.ir } },
        type, valueNode);
    }
    if (op === '+=' && type === 'text') return { kind: 'textconcat', left: read, right: toText(value, valueNode) };
    if (type !== 'f64' || value.type !== 'f64') fail(valueNode, 'arithmetic assignment requires numbers (or += on a string)');
    return { kind: 'binary', op: op.slice(0, -1), left: read, right: value.ir };
  }

  function assignMember(left, member, op, value, valueNode, locals, asserted = false) {
    if (member.kind === 'method') fail(left, 'assigning to a method is unsupported');
    if (member.kind === 'accessor') {
      if (op !== '=') fail(left, 'compound assignment through an accessor is unsupported');
      if (!member.set) fail(left, 'assigning a property that only has a getter is unsupported');
      if (member.static) {
        staticReceiver(left.expression, member);
        const fn = member.setBinding;
        return [{ kind: 'expr', value: { kind: 'call', name: fn.name, args: [coerce(value, fn.params[0], valueNode)] } }];
      }
      const object = expression(left.expression, locals);
      const fn = dispatch(member, 'set');
      return [{ kind: 'expr', value: { kind: 'call', name: fn.name, args: [object.ir, coerce(value, fn.params[0], valueNode)] } }];
    }
    const type = member.type;
    const combine = read => combineField(type, op, read, value, valueNode, asserted);
    const local = ctorFieldLocal(left.expression, member);
    if (local) {
      if (op === '=') return [{ kind: 'assign', name: local, op, value: coerce(value, type, valueNode) }];
      if (type === 'f64' && value.type === 'f64') return [{ kind: 'assign', name: local, op, value: value.ir }];
      return [{ kind: 'assign', name: local, op: '=', value: combine({ kind: 'variable', name: local }) }];
    }
    if (op !== '=' && member.kind === 'field') {
      const receiver = stripParens(left.expression);
      if (receiver.kind !== K.ThisKeyword && !ts.isIdentifier(receiver)) {
        if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'reason'
            && libraryResult(typeAt(receiver.expression), 'PromiseRejectedResult')) {
          const object = expression(receiver, locals);
          const name = '__tsr_reason_object' + chainCount++;
          const target = { kind: 'field', object: { kind: 'variable', name }, field: member.ir };
          return [{ kind: 'let', name, type: object.type, mutable: false, value: object.ir },
            { kind: 'store', target, value: combine({ kind: 'load', target }) }];
        }
        fail(left, 'compound assignment to a field of a computed object is unsupported; store the object in a local first');
      }
    }
    const target = fieldTarget(left, member, locals, true);
    if (op === '=') return [{ kind: 'store', target, value: coerce(value, type, valueNode) }];
    return [{ kind: 'store', target, value: combine({ kind: 'load', target }) }];
  }

  // `this.items.push(x)`, `this.map.set(k, v)`, `this.set.add(v)`, `.delete(k)`, `.clear()`.
  function fieldMutation(update, receiver, member, locals) {
    const op = update.expression.name.text;
    const type = member.type;
    const key = keyOf(type);
    const value = mapOf(type)?.[1];
    const args = update.arguments;
    if (args.some(ts.isSpreadElement)) fail(update, 'spread arguments are unsupported');
    const local = ctorFieldLocal(receiver.expression, member);
    if (op === 'push') {
      if (!elementOf(type)) fail(update, 'push requires an array field');
      if (!args.length) return [];
      const target = local ? undefined : fieldTarget(receiver, member, locals);
      const items = args.map(arg => coerce(owned(expression(arg, locals), arg), elementOf(type), arg));
      if (local) {
        if (args.length > 1 && !args.every(arg => isPure(arg))) fail(update, 'push one computed value at a time in a constructor');
        return items.map(item => ({ kind: 'push', name: local, value: item }));
      }
      return [{ kind: 'expr', value: { kind: 'mutate', target, op: 'push', args: items } }];
    }
    if (numericTyped(type) && (op === 'set' || op === 'fill') && !local) {
      // `o.words.set(source, offset?)`, `o.words.fill(v, start?, end?)`: under the object's lock.
      const lowered = args.map(arg => expression(arg, locals));
      if (op === 'set') {
        if (!args.length || args.length > 2) fail(update, 'set takes a source and an optional offset');
        if (lowered[0].type !== arrayOf('f64') && !numericTyped(lowered[0].type) && lowered[0].type !== 'bytes') {
          fail(args[0], 'set copies from a number array or a typed array');
        }
        if (lowered[1] && lowered[1].type !== 'f64') fail(args[1], 'set offset must be a number');
      } else if (!args.length || args.length > 3 || lowered.some(value => value.type !== 'f64')) {
        fail(update, 'fill takes a number and optional numeric bounds');
      }
      return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(receiver, member, locals),
        op: op === 'set' ? 'typedcopy' : 'typedfill', args: lowered.map(value => value.ir) } }];
    }
    if (!['set', 'add', 'delete', 'clear'].includes(op) || !key) fail(update, `${op} on a field is unsupported`);
    const arity = { set: 2, add: 1, delete: 1, clear: 0 }[op];
    if (args.length !== arity || op === 'set' && !value || op === 'add' && value) fail(update, `unsupported ${value ? 'Map' : 'Set'}.${op} call`);
    const lowered = op === 'set'
      ? [coerce(expression(args[0], locals), key, args[0]), coerce(owned(expression(args[1], locals), args[1]), value, args[1])]
      : args.map(arg => coerce(expression(arg, locals), key, arg));
    if (local) return [{ kind: 'expr', value: { kind: 'mapchange', op, name: local, args: lowered } }];
    return [{ kind: 'expr', value: { kind: 'mutate', target: fieldTarget(receiver, member, locals), op, args: lowered } }];
  }

  // `this.map.delete(k)` used as a value.
  function fieldDelete(node, locals) {
    const receiver = stripParens(node.expression.expression);
    const state = ts.isIdentifier(receiver) && !locals.has(checker.getSymbolAtLocation(receiver)) && stateCollectionAt(receiver);
    if (state && keyOf(state.type)) {
      if (node.arguments.length !== 1) fail(node, 'delete takes one key');
      usedData.add(state);
      const k = coerce(expression(node.arguments[0], locals), keyOf(state.type), node.arguments[0]);
      return { type: 'bool', ir: { kind: 'mutate', target: { kind: 'static', name: state.irName }, op: 'delete', args: [k] } };
    }
    if (!ts.isPropertyAccessExpression(receiver) || q(receiver)) return undefined;
    const member = memberAt(receiver, true);
    if (!member || (member.kind !== 'field' && member.kind !== 'static')) return undefined;
    const key = keyOf(member.type);
    if (node.arguments.length !== 1) fail(node, 'delete takes one key');
    const k = coerce(expression(node.arguments[0], locals), key, node.arguments[0]);
    if (ctorFieldLocal(receiver.expression, member)) fail(node, 'use delete on a field as a statement in a constructor');
    return { type: 'bool', ir: { kind: 'mutate', target: fieldTarget(receiver, member, locals), op: 'delete', args: [k] } };
  }

  // A read of a collection held in a field is a copy. JavaScript shares it instead, so the copy
  // is only exact while nothing changes that field in place: the surrounding statement (a whole
  // for...of, or a condition) must not change it, directly or through any call it makes.
  function staleCheck(node, member) {
    let read = node;
    while (ts.isParenthesizedExpression(read.parent) || ts.isNonNullExpression(read.parent)) read = read.parent;
    const parent = read.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === read && !q(parent)
        && ['length', 'size'].includes(parent.name.text)) return;
    // A Map or Set lookup reads the field in place, after its key is evaluated: nothing is copied.
    if (keyOf(member.type) && ts.isPropertyAccessExpression(parent) && parent.expression === read && !q(parent)
        && ['get', 'has'].includes(parent.name.text)
        && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return;
    // A copy consumed at once by a reading method or an element read: only that method's
    // arguments (or the index) run while it is in use.
    const consumer = ts.isPropertyAccessExpression(parent) && parent.expression === read && !q(parent)
      && ['join', 'slice', 'indexOf', 'lastIndexOf', 'includes', 'at'].includes(parent.name.text)
      && ts.isCallExpression(parent.parent) && parent.parent.expression === parent ? parent.parent.arguments
      : ts.isElementAccessExpression(parent) && parent.expression === read && !(ts.isBinaryExpression(parent.parent)
        && ts.isAssignmentOperator(parent.parent.operatorToken.kind) && parent.parent.left === parent)
        && !ts.isDeleteExpression(parent.parent) && !ts.isPrefixUnaryExpression(parent.parent) && !ts.isPostfixUnaryExpression(parent.parent)
        ? [parent.argumentExpression]
        : undefined;
    if (consumer) {
      const used = { direct: new Set(), callees: new Set() };
      consumer.forEach(arg => scanEffects(arg, used));
      const effects = effectsOf(used);
      if (!effects.has(effectKey(member)) && !effects.has(ALL_FIELDS)) return;
    }
    const context = readContext(node);
    const into = { direct: new Set(), callees: new Set() };
    const top = ts.isExpressionStatement(context) ? stripParens(context.expression) : undefined;
    if (top && ownMutation(top, member)) {
      // The statement's own change happens after its operands are read.
      // (A module state receiver is a name: nothing to evaluate.)
      if (ts.isCallExpression(top)) {
        // A field's object is evaluated first; a shared handle's name evaluates nothing.
        const receiver = stripParens(top.expression.expression);
        if (!member.state && receiver.expression) scanEffects(receiver.expression, into);
        top.arguments.forEach(arg => scanEffects(arg, into));
      } else {
        const receiver = stripParens(top.left.expression);
        if (!member.state && receiver.expression) scanEffects(receiver.expression, into);
        if (ts.isElementAccessExpression(top.left)) scanEffects(top.left.argumentExpression, into);
        scanEffects(top.right, into);
      }
    } else {
      scanEffects(context, into);
    }
    const effects = effectsOf(into);
    if ((effects.has(effectKey(member)) || effects.has(ALL_FIELDS)) && member.class?.sharedCollection) {
      fail(node, 'reading a shared collection copies it, but the surrounding statement may change it in place while the copy '
        + 'is in use; read it in a separate statement, or copy it explicitly');
    }
    if (effects.has(effectKey(member)) || effects.has(ALL_FIELDS)) {
      fail(node, `reading ${member.state ? 'module state' : 'field'} ${member.key} copies its ${elementOf(member.type) ? 'array' : 'collection'}, but the surrounding `
        + 'statement may change that field in place while the copy is in use (JavaScript would share it); '
        + 'read it in a separate statement, or copy it explicitly');
    }
  }

  function ownMutation(top, member) {
    const changes = receiver => member.state ? stateCollectionAt(receiver) === member
      : member.class?.sharedCollection ? sharedCollectionAt(receiver) === member.class
      : ts.isPropertyAccessExpression(receiver) && memberAt(receiver, true) === member;
    if (ts.isCallExpression(top) && ts.isPropertyAccessExpression(top.expression)
        && FIELD_MUTATORS.has(top.expression.name.text)) {
      return changes(stripParens(top.expression.expression));
    }
    if (ts.isBinaryExpression(top) && top.operatorToken.kind === K.EqualsToken
        && (ts.isElementAccessExpression(top.left) || ts.isPropertyAccessExpression(top.left))) {
      return changes(stripParens(top.left.expression));
    }
    return false;
  }

  // The part of the program evaluated while a value read at `node` is in use.
  function readContext(node) {
    let current = node;
    for (let parent = node.parent; parent; current = parent, parent = parent.parent) {
      if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.expression === current) return parent;
      if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent) || ts.isSwitchStatement(parent))
          && parent.expression === current) return current;
      if (ts.isForStatement(parent) && current !== parent.statement) return current;
      if (ts.isExpressionStatement(parent) || ts.isVariableStatement(parent) || ts.isReturnStatement(parent)
          || ts.isThrowStatement(parent)) return parent;
      if ((ts.isArrowFunction(parent) && parent.body === current) || ts.isPropertyDeclaration(parent)
          || ts.isParameter(parent) || ts.isBlock(parent) || ts.isSourceFile(parent)) return current;
    }
    return current;
  }

  function isLibrary(symbol) {
    return Boolean(symbol?.declarations?.length)
      && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()));
  }

  // What a piece of code may change in place: fields it changes directly (`ALL_FIELDS` for a
  // call of an unknown function value) and the functions, methods, accessors and class
  // constructions it calls.
  function scanEffects(root, into) {
    // A callback that runs as a later job (`p.then(cb)`, `setTimeout(cb)`) runs after `root`
    // unless `root` awaits or yields in between.
    let suspends = false;
    (function find(node) {
      if (suspends || ts.isFunctionLike(node) && node !== root) return;
      if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isForOfStatement(node) && node.awaitModifier) suspends = true;
      else ts.forEachChild(node, find);
    })(root);
    const laterJob = node => {
      if (suspends || !(ts.isArrowFunction(node) || ts.isFunctionExpression(node)) || !ts.isCallExpression(node.parent)
          || !node.parent.arguments.includes(node)) return false;
      const callee = stripParens(node.parent.expression);
      const name = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : undefined;
      return Boolean(name) && isLibrary(checker.getSymbolAtLocation(name))
        && ['then', 'catch', 'finally', 'setTimeout', 'setInterval', 'queueMicrotask'].includes(name.text);
    };
    (function scan(node) {
      if (laterJob(node)) return;
      if (ts.isCallExpression(node)) {
        const callee = stripParens(node.expression);
        let known = false;
        if (callee.kind === K.SuperKeyword) {
          const owner = ts.findAncestor(node, ts.isClassLike);
          const info = owner && classByNode.get(owner);
          if (info?.base ?? info?.baseUnit) into.callees.add(info.base ?? info.baseUnit);
          known = true;
        } else if (namedAccess(callee)) {
          const receiver = stripParens(callee.expression);
          if (FIELD_MUTATORS.has(callee.name?.text) && namedAccess(receiver)) {
            const member = memberAt(receiver, true);
            if (member && (member.kind === 'field' || member.kind === 'static')) into.direct.add(effectKey(member));
          }
          if (callee.name?.text === 'push' && arrayClassAt(receiver)) into.direct.add(arrayClassAt(receiver).items);
          const state = FIELD_MUTATORS.has(callee.name?.text) && stateCollectionAt(receiver);
          if (state) into.direct.add(state);
          const shared = CHANGING_METHODS.has(callee.name?.text) && sharedCollectionAt(receiver);
          if (shared) into.direct.add(shared.items);
          const member = memberAt(callee, true);
          const protocol = stringProtocol(node.arguments[0], callee.name?.text);
          if (protocol?.kind === 'method') familyUnits(protocol, 'method').forEach(unit => into.callees.add(unit));
          if (member?.kind === 'method') {
            familyUnits(member, 'method').forEach(unit => into.callees.add(unit));
            known = true;
          }
        }
        const fn = funcs.get(targetSymbol(callee));
        if (fn) {
          into.callees.add(fn.declaration);
          known = true;
        }
        // A local `const f = (...) => ...` changes what its body changes.
        const local = !known && ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.valueDeclaration;
        if (local && ts.isVariableDeclaration(local) && local.initializer && ts.isVariableDeclarationList(local.parent)
            && local.parent.flags & ts.NodeFlags.Const) {
          const body = stripParens(local.initializer);
          if (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) {
            into.callees.add(body);
            known = true;
          }
        }
        if (!known) {
          const symbol = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee)
            : ts.isPropertyAccessExpression(callee) ? checker.getSymbolAtLocation(callee.name) : undefined;
          const type = valueType(typeAt(callee));
          if (!isLibrary(symbol) && fnOf(definedOf(type) ?? type ?? '')) into.direct.add(ALL_FIELDS);
        }
      }
      if (ts.isNewExpression(node)) {
        const info = (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))
          && classBySymbol.get(targetSymbol(node.expression));
        if (info) into.callees.add(info);
      }
      if (ts.isBinaryExpression(node) && assignment.has(node.operatorToken.kind)
          && (ts.isElementAccessExpression(node.left) || ts.isPropertyAccessExpression(node.left))) {
        const inner = stripParens(node.left.expression);
        const member = ts.isPropertyAccessExpression(inner) && memberAt(inner, true);
        if (member && (member.kind === 'field' || member.kind === 'static')) into.direct.add(effectKey(member));
        const state = stateCollectionAt(inner);
        if (state) into.direct.add(state);
        const shared = sharedCollectionAt(inner);
        if (shared) into.direct.add(shared.items);
      }
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
        let operand = stripParens(node.operand);
        while (ts.isNonNullExpression(operand)) operand = stripParens(operand.expression);
        const shared = ts.isElementAccessExpression(operand) && sharedCollectionAt(stripParens(operand.expression));
        if (shared) into.direct.add(shared.items);
      }
      if (ts.isDeleteExpression(node) && ts.isElementAccessExpression(stripParens(node.expression))) {
        const state = stateCollectionAt(stripParens(node.expression).expression);
        if (state) into.direct.add(state);
        const shared = sharedCollectionAt(stripParens(node.expression).expression);
        if (shared) into.direct.add(shared.items);
      }
      if (namedAccess(node)) {
        const member = memberAt(node, true);
        if (member?.kind === 'accessor') {
          for (const which of ['get', 'set']) familyUnits(member, which).forEach(unit => into.callees.add(unit));
        }
      }
      ts.forEachChild(node, scan);
    })(root);
    return into;
  }

  // The effect of changing a field: the field, or for a generic class's field its declaration.
  function effectKey(member) {
    return member.class?.template ? genericMember(member.decl) : member;
  }

  // The shared collection class of the value an expression evaluates to (also when optional).
  // A new collection (a literal or call result) is no handle yet: nothing else can hold it.
  function sharedCollectionAt(node) {
    if (!sharedCollections.size) return undefined;
    let bare = stripParens(node);
    while (ts.isNonNullExpression(bare)) bare = stripParens(bare.expression);
    if (ts.isArrayLiteralExpression(bare) || ts.isObjectLiteralExpression(bare) || ts.isNewExpression(bare)) return undefined;
    const type = safeValueType(checker.getNonNullableType(typeAt(stripParens(node))));
    return sharedCollectionOf(definedOf(type) ?? type);
  }

  function familyUnits(member, which) {
    if (member.generic) {
      const kind = which === 'method' ? ts.isMethodDeclaration : which === 'get' ? ts.isGetAccessorDeclaration : ts.isSetAccessorDeclaration;
      const units = member.class.node.members.filter(other => kind(other) && other.name?.text === member.key);
      for (const instance of member.class.instances.values()) {
        const own = instance.memberByDecl.get(member.decl);
        if (own) units.push(...familyUnits(own, which));
      }
      return units;
    }
    const units = [];
    const add = candidate => {
      const decl = which === 'method' ? candidate.decl : candidate[which];
      if (decl) units.push(decl);
    };
    add(member);
    for (const info of classList) {
      const own = info.members.get(member.key);
      if (own && own !== member && own.class === info && extendsClass(info, member.class)) add(own);
    }
    return units;
  }

  function unitScan(unit) {
    if (unitScans.has(unit)) return unitScans.get(unit);
    const into = { direct: new Set(), callees: new Set() };
    unitScans.set(unit, into);
    if (unit?.generic) {
      if (unit.baseUnit) into.callees.add(unit.baseUnit);
      for (const member of unit.node.members) {
        if (ts.isConstructorDeclaration(member)) scanEffects(member, into);
        else if (ts.isPropertyDeclaration(member) && member.initializer) scanEffects(member.initializer, into);
      }
    } else if (classList.includes(unit)) {
      if (unit.base) into.callees.add(unit.base);
      if (unit.ctor) scanEffects(unit.ctor, into);
      for (const field of unit.fields) if (field.initializer) scanEffects(field.initializer, into);
    } else if (unit && !unit.synthetic && typeof unit.kind === 'number') {
      scanEffects(unit, into);
    }
    return into;
  }

  function effectsOf(into) {
    const result = new Set(into.direct);
    const seen = new Set();
    const stack = [...into.callees];
    while (stack.length) {
      const unit = stack.pop();
      if (seen.has(unit)) continue;
      seen.add(unit);
      const scanned = unitScan(unit);
      scanned.direct.forEach(effect => result.add(effect));
      stack.push(...scanned.callees);
    }
    return result;
  }

  // A collection read from a field, about to be kept by another value or returned.
  // Whether `node` reads (through elements, properties and `!`) from module data.
  // The copy of an array or typed array read from a field of a record (records and the
  // collections they hold never change in place), or undefined for another initializer.
  function recordFieldCopy(init, expr) {
    let node = stripAssertions(init);
    while (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    // `r.items ?? []`: the record's array or a fresh one.
    if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken].includes(node.operatorToken.kind)
        && ts.isArrayLiteralExpression(stripAssertions(node.right))) {
      node = stripAssertions(node.left);
      while (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    }
    if (!ts.isPropertyAccessExpression(node) || q(node) || !recordOf(valueType(typeAt(node.expression)))
        || sharedRecordOf(valueType(typeAt(node.expression)))) return undefined;
    if (elementOf(expr.type)) return { kind: 'arrayconcat', type: expr.type, parts: [expr.ir] };
    if (numericTyped(expr.type)) return { kind: 'typednew', type: expr.type, source: expr.ir };
    return undefined;
  }

  function dataRoot(node) {
    node = stripAssertions(node);
    // `c ? DATA[a]! : DATA[b]!` reads module data either way.
    if (ts.isConditionalExpression(node)) return dataRoot(node.whenTrue) && dataRoot(node.whenFalse);
    for (;;) {
      // A name, or a member of a namespace import (`entities.XML_ENTITIES`).
      const symbol = (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && targetSymbol(node);
      const binding = symbol && symbols.get(symbol);
      // Module state changes: it is not data a copy can stand for.
      if (binding || ts.isIdentifier(node)) return Boolean(binding?.data && !binding.state);
      if (!(ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)
          || (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) && !q(node))) return false;
      node = node.expression;
    }
  }

  // A collection whose elements, keys and values hold no other collection, record or object, so
  // a copy of it is whole: copying it is exact when the alias analysis (src/aliases.mjs) proves
  // that nothing changes or compares by identity what it may be.
  function flatCollection(type) {
    type = definedOf(type) ?? type;
    if (type === 'typed<u8>') return true;
    if (!elementOf(type) && !mapOf(type) && !setOf(type)) return false;
    const inner = type.slice(type.indexOf('<') + 1, -1);
    return !/array<|map<|set<|dict<|typed<|bytes|dataview|record<|class<|fn<|func<|tuple|host<|js</u.test(inner);
  }
  function exactCopy(value, node) {
    return flatCollection(value.type) && node && aliasesOf().copyExact(stripAssertions(node));
  }
  // An owned copy of a flat collection value (see `flatCollection`).
  function copyOf(value, node) {
    const type = definedOf(value.type) ?? value.type;
    if (type === 'typed<u8>') return { type, ir: { kind: 'typednew', type, source: coerce(value, 'bytes', node) } };
    // A choice copies the value it chooses (`onA ? augA : augB`).
    const copy = ir => ir.kind === 'conditional' ? { ...ir, yes: copy(ir.yes), no: copy(ir.no) }
      : ir.kind === 'group' ? copy(ir.value)
      : elementOf(type) ? { kind: 'arrayslice', input: ir, start: { kind: 'literal', type: 'f64', value: '0' } }
      : { kind: 'mapcopy', input: ir };
    return { type, ir: copy(value.ir) };
  }

  function sharedRead(value) {
    let ir = value.ir;
    while (ir && (ir.kind === 'unwrap' || ir.kind === 'some' || ir.kind === 'group')) ir = ir.value;
    return ir?.kind === 'load' && isCollection(definedOf(value.type) ?? value.type);
  }

  // Constructors: `C_new(params)` builds every field of C's chain as a local, running each
  // class's constructor body inline (bases first, as `super(...)` does), and creates the
  // object at the end, or before the first statement of C's own constructor that uses `this`
  // other than to read and assign fields.
  function emitConstructor(info) {
    const saved = typeSubst;
    typeSubst = info.subst ?? new Map();
    try {
      emitConstructorBody(info);
    } finally {
      typeSubst = saved;
    }
  }
  function emitConstructorBody(info) {
    const binding = info.ctorBinding;
    const owner = ctorOwnerOf(info);
    const chain = [];
    for (let current = info; current; current = current.base) chain.unshift(current);
    const locals = new Map();
    const savedThis = currentThis;
    currentThis = undefined;
    currentFunction = owner?.ctor ?? info.node;
    pushedArrays = new Set();
    closureRegions = [];
    for (const link of chain) if (link.node) scanPushed(link.node);
    const body = [];
    const fieldLocals = new Map();
    const fields = chain.flatMap(link => link.fields);
    for (const field of fields) {
      const name = '__tsr_field_' + field.ir.replace(/_/gu, 'u_');
      fieldLocals.set(field, name);
      locals.set(Symbol(name), { name, type: field.type, mutable: true });
      body.push(definedOf(field.type)
        ? { kind: 'let', name, type: field.type, mutable: true, value: { kind: 'undefined', type: field.type } }
        : { kind: 'declare', name, type: field.type });
    }
    ctorState = { info, fieldLocals, fields, allocated: false, assigned: new Set() };
    let params = [];
    const unpackedCtor = [];
    try {
      let args;
      if (owner?.synthetic) {
        const name = '__tsr_message';
        locals.set(Symbol(name), { name, type: 'optionaltext', parameter: true });
        params = [{ name, type: 'optionaltext' }];
        args = [{ type: 'optionaltext', ir: { kind: 'variable', name } }];
      } else if (owner) {
        currentFunction = owner.ctor;
        params = owner.ctor.parameters.map((param, index) => {
          if (!ts.isIdentifier(param.name)) {
            // A destructured constructor parameter: a hidden parameter, unpacked first.
            const name = '__tsr_param' + forOfEntries++;
            const defaulted = owner.ctorSignature.defaults[index];
            const type = defaulted ? definedOf(owner.ctorSignature.params[index]) : owner.ctorSignature.params[index];
            const value = defaulted ? coerce(expression(param.initializer, locals), type, param.initializer) : undefined;
            locals.set(Symbol(name), { name, type, mutable: false, parameter: true });
            unpackedCtor.push({ pattern: param.name, entry: { type, ir: { kind: 'variable', name } } });
            return value ? { name, type, default: value } : { name, type };
          }
          if (owner.ctorSignature.defaults[index]) {
            const type = definedOf(owner.ctorSignature.params[index]);
            const value = coerce(expression(param.initializer, locals), type, param.initializer);
            const local = bindLocal(param.name, { type, parameter: true }, locals);
            bindParameterProperty(param, local, locals);
            return { name: local.name, type, default: value };
          }
          const local = bindLocal(param.name, { type: owner.ctorSignature.params[index], parameter: true }, locals);
          bindParameterProperty(param, local, locals);
          return { name: local.name, type: local.type };
        });
        // A parameter the constructor assigns (`options = options || {}`) is copied into a
        // mutable local of the same name, as in functions.
        owner.ctor.parameters.forEach((param, index) => {
          const symbol = ts.isIdentifier(param.name) && checker.getSymbolAtLocation(param.name);
          const local = symbol && locals.get(symbol);
          if (!local || !owner.ctor.body || param.modifiers?.length || owner.ctorSignature.defaults[index] || isCell(symbol)
              || isCollection(local.type) || hasFn(local.type) || !parameterAssigned(owner.ctor.body, symbol)) return;
          local.mutable = true;
          delete local.parameter;
          params[index].name = `__tsr_in_${local.name}`;
          body.push({ kind: 'let', name: local.name, type: local.type, mutable: true, value: { kind: 'variable', name: params[index].name } });
        });
        for (const { pattern, entry } of unpackedCtor) body.push(...destructure(pattern, entry, undefined, locals));
      }
      constructLevel(info, args, [], info.node, body, locals);
      if (!ctorState.allocated) allocate(body, info.ctor ?? info.node, true);
      body.push({ kind: 'return', value: { kind: 'variable', name: 'this' } });
    } finally {
      ctorState = undefined;
      currentThis = savedThis;
    }
    emitFunction(binding.name, params, binding.result, body, Boolean(info.exported));
  }

  // One class's part of a construction. `args` are the lowered `super(...)` arguments, or
  // undefined when this class's constructor parameters are the function's own.
  function constructLevel(cls, args, argNodes, callNode, body, locals) {
    if (cls.synthetic) {
      initializeFields(cls, body, locals);
      if (args && args.length > 1) fail(callNode, 'Error options such as `cause` are unsupported');
      const message = args?.[0];
      if (message && message.type !== 'undefined') {
        const name = ctorState.fieldLocals.get(errorRoot.members.get('message'));
        if (message.type === 'text') body.push({ kind: 'assign', name, op: '=', value: message.ir });
        else if (message.type === 'optionaltext') {
          body.push({ kind: 'assign', name, op: '=', value: { kind: 'bytefallback', left: message.ir,
            right: { kind: 'textliteral', units: [] } } });
        } else fail(argNodes[0] ?? callNode, 'an error message must be a string');
      }
      return;
    }
    if (!cls.ctor) {
      // The implicit constructor passes its arguments on to the base.
      if (cls.base) constructLevel(cls.base, args, argNodes, callNode, body, locals);
      initializeFields(cls, body, locals);
      return;
    }
    const ctor = cls.ctor;
    const scope = args ? new Map(locals) : locals;
    const savedCount = superArgumentCount;
    superArgumentCount = args?.length;
    const savedFunction = currentFunction;
    const savedSuffix = inlineSuffix;
    try {
      if (args) {
        const signature = cls.ctorSignature;
        if (args.length > signature.params.length || signature.params.some((_, index) => index >= args.length && !signature.optional[index])) {
          fail(callNode, 'super(...) arguments do not match the base constructor');
        }
        const values = signature.params.map((type, index) => index < args.length
          ? coerce(owned(args[index], argNodes[index]), type, argNodes[index]) : { kind: 'undefined', type });
        currentFunction = ctor;
        inlineSuffix = '_' + (++inlineCount);
        ctor.parameters.forEach((param, index) => {
          let type = signature.params[index];
          let value = values[index];
          if (signature.defaults[index]) {
            type = definedOf(type);
            // A missing argument is the default; one that cannot be `undefined` is itself.
            if (index >= args.length) value = coerce(expression(param.initializer, scope), type, param.initializer);
            else if (!mayBeEmpty(checker.getTypeAtLocation(argNodes[index]))) value = coerce(owned(args[index], argNodes[index]), type, argNodes[index]);
            else value = { kind: 'bytefallback', left: value, right: coerce(expression(param.initializer, scope), type, param.initializer) };
          }
          if (!ts.isIdentifier(param.name)) {
            const name = '__tsr_param' + forOfEntries++;
            scope.set(Symbol(name), { name, type, mutable: false });
            body.push({ kind: 'let', name, type, mutable: false, value });
            body.push(...destructure(param.name, { type, ir: { kind: 'variable', name } }, undefined, scope));
            return;
          }
          const symbol = checker.getSymbolAtLocation(param.name);
          inlinedParams.add(symbol);
          const local = bindLocal(param.name, { type, mutable: false }, scope);
          bindParameterProperty(param, local, scope);
          body.push({ kind: 'let', name: local.name, type, mutable: pushedArrays.has(symbol), value });
        });
      }
      currentFunction = ctor;
      const statements = [...ctor.body.statements];
      const isSuper = statement => ts.isExpressionStatement(statement) && ts.isCallExpression(stripParens(statement.expression))
        && stripParens(statement.expression).expression.kind === K.SuperKeyword;
      const superIndex = statements.findIndex(isSuper);
      (function scan(node) {
        if (ts.isFunctionLike(node)) return;
        if (ts.isReturnStatement(node)) fail(node, 'return in a constructor is unsupported');
        if (ts.isCallExpression(node) && node.expression.kind === K.SuperKeyword && node.parent !== statements[superIndex]) {
          fail(node, 'super(...) is only supported as a top-level statement of a derived class constructor');
        }
        ts.forEachChild(node, scan);
      })(ctor.body);
      // (nested functions are skipped: their returns are their own)
      if (cls.base && superIndex < 0) fail(ctor, 'a derived class constructor must call super(...) as a top-level statement');
      const leaf = cls === ctorState.info;
      if (cls.items && superIndex >= 0) {
        // `super()` makes the (empty) array this object is: its elements field starts empty.
        const call = stripParens(statements[superIndex].expression);
        if (call.arguments.length) fail(call, 'super(...) of a class extending Array with arguments is unsupported (Array\'s constructor takes a length or the elements); push them');
        statements.splice(superIndex, 1);
      }
      if (!cls.base) {
        initializeFields(cls, body, scope);
        constructorStatements(statements, scope, body, leaf);
        return;
      }
      constructorStatements(statements.slice(0, superIndex), scope, body, false);
      const call = stripParens(statements[superIndex].expression);
      if (call.arguments.some(ts.isSpreadElement)) fail(call, 'spread arguments are unsupported');
      const superArgs = call.arguments.map(arg => expression(arg, scope));
      // The base's part runs inline (its locals carry a suffix, so they cannot clash).
      constructLevel(cls.base, superArgs, call.arguments, call, body, scope);
      currentFunction = ctor;
      initializeFields(cls, body, scope);
      constructorStatements(statements.slice(superIndex + 1), scope, body, leaf);
    } finally {
      superArgumentCount = savedCount;
      currentFunction = savedFunction;
      inlineSuffix = savedSuffix;
    }
  }

  // A parameter property's name resolves to the property; uses in the body to the parameter.
  function bindParameterProperty(param, local, locals) {
    if (!ts.getModifiers(param)?.length || !ts.isIdentifier(param.name)) return;
    for (const symbol of checker.getSymbolsOfParameterPropertyDeclaration(param, param.name.text)) {
      locals.set(symbol, local);
      if (inlinedParams.has(checker.getSymbolAtLocation(param.name))) inlinedParams.add(symbol);
    }
  }

  function initializeFields(cls, body, locals) {
    const assign = (field, value) => {
      body.push({ kind: 'assign', name: ctorState.fieldLocals.get(field), op: '=', value });
      ctorState.assigned.add(field);
    };
    const savedFunction = currentFunction;
    currentFunction = cls.ctor ?? cls.node ?? currentFunction;
    try {
      for (const field of cls.fields) {
        if (field.initial) assign(field, field.initial);
        else if (field.initializer) {
          assign(field, coerce(owned(expression(field.initializer, locals), field.initializer), field.type, field.initializer));
        }
      }
      for (const { field, decl } of cls.redeclared) {
        if (decl.initializer) assign(field, coerce(expression(decl.initializer, locals), field.type, decl.initializer));
      }
      for (const field of cls.fields) {
        if (!field.paramProperty) continue;
        const symbol = checker.getSymbolAtLocation(field.paramProperty.name);
        const local = locals.get(symbol);
        if (!local) fail(field.paramProperty, 'unresolved parameter property');
        const value = owned({ type: local.type, ir: { kind: 'variable', name: local.name } }, field.paramProperty.name, symbol);
        assign(field, coerce(value, field.type, field.paramProperty));
      }
    } finally {
      currentFunction = savedFunction;
    }
  }

  // Whether a statement uses `this` (or `super`) other than to read or assign a plain field.
  function escapesThis(statement) {
    let escapes = false;
    (function scan(node) {
      if (escapes) return;
      if (node.kind === K.SuperKeyword) {
        if (!(ts.isCallExpression(node.parent) && node.parent.expression === node)) escapes = true;
        return;
      }
      if (node.kind === K.ThisKeyword) {
        let use = node;
        while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
        const access = use.parent;
        const member = namedAccess(access) && access.expression === use && !q(access) && memberAt(access, true);
        if (!member || member.kind !== 'field') escapes = true;
        return;
      }
      ts.forEachChild(node, scan);
    })(statement);
    return escapes;
  }

  function constructorStatements(statements, scope, body, leaf) {
    statements.forEach((statement, index) => {
      if (!ctorState.allocated && escapesThis(statement)) {
        if (!leaf) {
          fail(statement, 'here `this` can only read and assign fields: a base class constructor runs before the object exists');
        }
        allocate(body, statement, false, statements.slice(index));
      }
      body.push(...statementsIr(statement, scope, 'void'));
      if (!ctorState.allocated && ts.isExpressionStatement(statement)) {
        const expr = stripParens(statement.expression);
        if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === K.EqualsToken && namedAccess(expr.left)
            && stripParens(expr.left.expression).kind === K.ThisKeyword) {
          const member = memberAt(expr.left, true);
          if (member) ctorState.assigned.add(member);
        }
      }
    });
  }

  // The value a field holds from the object's creation until the constructor assigns it, when
  // `this` escapes first: JavaScript's object lacks the property then, which `pending` proves no
  // code observes. Only types with a plain zero value can hold one.
  function placeholder(field, node) {
    if (field.type === 'f64') return numberIr('f64', '0');
    if (field.type === 'bool') return { kind: 'literal', type: 'bool', value: 'false' };
    if (field.type === 'text') return { kind: 'textliteral', units: [] };
    if (elementOf(field.type)) return { kind: 'arrayliteral', type: field.type, items: [] };
    fail(node, `this statement uses \`this\` before field ${field.key} is assigned; assign every field first`);
  }

  // Proves that the constructor statements from where `this` first escapes assign every field
  // in `pending` before anything can read it. Until then `this` may only be stored in its own
  // fields (so no other code can reach the object), its fields assigned with \`=\` and read
  // once assigned; nested functions must not use \`this\`. A field counts as assigned after
  // a top-level \`this.f = value;\` statement (its value is evaluated first).
  function provePending(statements, pending, node) {
    const open = new Set(pending);
    // Fields holding the object itself: reading one reaches the unfinished object.
    const holders = new Set();
    const fieldOf = access => namedAccess(access) && !q(access)
      && stripParens(access.expression).kind === K.ThisKeyword ? memberAt(access, true) : undefined;
    for (const statement of statements) {
      if (!open.size) return;
      (function scan(node, nested) {
        if (node.kind === K.ThisKeyword) {
          let use = node;
          while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
          const access = use.parent;
          const member = !nested && fieldOf(access);
          if (member?.kind === 'field' && access.expression === use) {
            const written = ts.isBinaryExpression(access.parent) && access.parent.left === access
              && access.parent.operatorToken.kind === K.EqualsToken;
            if (!written && open.has(member)) fail(access, `field ${member.key} is read before this constructor assigns it`);
            if (!written && holders.has(member)) {
              fail(access, `this statement reads the object through field ${member.key} before every field is assigned`);
            }
            return;
          }
          // `this.f = this`: the object only reaches itself.
          const stored = !nested && ts.isBinaryExpression(access) && access.right === use
            && access.operatorToken.kind === K.EqualsToken && fieldOf(stripParens(access.left))?.kind === 'field';
          if (!stored) {
            const first = [...open][0];
            fail(statement, `this statement uses \`this\` before field ${first.key} is assigned; assign every field first`);
          }
          holders.add(fieldOf(stripParens(access.left)));
          return;
        }
        if (node.kind === K.SuperKeyword && !ts.isCallExpression(node.parent)) fail(node, '`super` is used before every field is assigned');
        ts.forEachChild(node, child => scan(child, nested || ts.isFunctionLike(node)));
      })(statement, false);
      if (ts.isExpressionStatement(statement)) {
        const expr = stripParens(statement.expression);
        if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === K.EqualsToken) open.delete(fieldOf(stripParens(expr.left)));
      }
    }
    if (open.size) fail(node, `this statement uses \`this\` before field ${[...open][0].key} is assigned; assign every field first`);
  }

  function allocate(body, node, atEnd = false, rest = []) {
    const pending = [];
    for (const field of ctorState.fields) {
      if (definedOf(field.type) || ctorState.assigned.has(field)) continue;
      if (field.definite) fail(field.decl, `field ${field.key} (declared with !) must be assigned by a top-level constructor statement`);
      if (!atEnd) pending.push(field);
    }
    if (pending.length) provePending(rest, pending, node);
    for (const field of pending) {
      body.push({ kind: 'assign', name: ctorState.fieldLocals.get(field), op: '=', value: placeholder(field, node) });
    }
    const info = ctorState.info;
    body.push({ kind: 'let', name: 'this', type: classType(info), mutable: false, value: { kind: 'objnew', class: info.name,
      fields: ctorState.fields.map(field => ({ kind: 'move', name: ctorState.fieldLocals.get(field) })) } });
    ctorState.allocated = true;
    currentThis = { type: classType(info), ir: { kind: 'variable', name: 'this' } };
  }

  function scanPushed(root) {
    const windows = [];
    (function scan(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && ['push', 'sort', 'reverse', 'pop', 'splice'].includes(node.expression.name.text) && ts.isIdentifier(node.expression.expression)
          // A sort used as a value moves the array out of its local (see `sortCall`).
          && (['push', 'pop', 'splice'].includes(node.expression.name.text) || ts.isExpressionStatement(node.parent))) {
        const symbol = checker.getSymbolAtLocation(node.expression.expression);
        if (symbol) pushedArrays.add(symbol);
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken
          && (ts.isElementAccessExpression(node.left) || ts.isPropertyAccessExpression(node.left))
          && ts.isIdentifier(node.left.expression)) {
        const symbol = checker.getSymbolAtLocation(node.left.expression);
        if (symbol) pushedArrays.add(symbol);
      }
      if (changesMap(node)) {
        const symbol = checker.getSymbolAtLocation(changedMap(node));
        if (symbol) pushedArrays.add(symbol);
      }
      const movedOut = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['sort', 'reverse'].includes(node.expression.name.text) && !ts.isExpressionStatement(node.parent);
      if (!movedOut) for (const symbol of changedLocals(node)) pushedArrays.add(symbol);
      if (ts.isCallExpression(node)) {
        const calleeMutated = changedArguments(node);
        node.arguments.forEach((arg, index) => {
          if (calleeMutated.has(index) && ts.isIdentifier(arg)) {
            const symbol = checker.getSymbolAtLocation(byteAlias(arg) ?? arg);
            if (symbol) pushedArrays.add(symbol);
          }
        });
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        // `const w = o.subarray(...)`: a window written through borrows `o` mutably (see typedWindow).
        const init = stripParens(node.initializer);
        if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'subarray'
            && ts.isIdentifier(stripParens(init.expression.expression))) {
          windows.push([checker.getSymbolAtLocation(node.name), checker.getSymbolAtLocation(stripParens(init.expression.expression))]);
        }
      }
      ts.forEachChild(node, scan);
    })(root);
    for (const [view, source] of windows) if (view && source && pushedArrays.has(view)) pushedArrays.add(source);
  }

  function emitStatic(field) {
    const initializer = field.decl.initializer;
    let value;
    const [block] = field.class.staticBlocks ?? [];
    if (block) {
      // The value the class's static blocks leave once the modules have loaded (a `static #x`
      // through the reader the evaluator adds to the class).
      evaluateModules ??= createModuleEvaluator(program, checker, source, new Set(modules.keys()));
      const result = evaluateModules(field.class.node.getSourceFile(), ts.isPrivateIdentifier(field.decl.name)
        ? `${field.class.tsName}.${PRIVATE_STATIC_READER}(${JSON.stringify(field.decl.name.text)})`
        : `${field.class.tsName}.${field.key}`);
      // A static field's `Map` or `Set` is rebuilt from its entries (module data keeps its own rules).
      staticCollections = true;
      try {
        value = !result.error && materialize(result.value, field.type, field.decl);
      } finally {
        staticCollections = false;
      }
      if (!value) {
        fail(block, `a static block runs when the modules load at compile time, and static field ${field.key} could not be computed from it`
          + (result.error ? ': ' + result.error : ''));
      }
    } else if (!initializer) {
      if (!definedOf(field.type)) fail(field.decl, 'a static field needs an initializer');
      value = { kind: 'undefined', type: field.type };
    } else {
      currentFunction = field.decl;
      const before = new Set(usedData);
      try {
        validateData(initializer);
        value = coerce(expression(initializer, new Map()), field.type, initializer);
      } catch (error) {
        // An initializer creating objects (`static registry = new Registry()`) runs as the class is
        // defined, while the modules load: the field holds what it leaves (see `materialize`).
        for (const item of [...usedData]) if (!before.has(item)) usedData.delete(item);
        if (ts.isPrivateIdentifier(field.decl.name) || !containsClassConstructor(initializer)) throw error;
        evaluateModules ??= createModuleEvaluator(program, checker, source, new Set(modules.keys()));
        const result = evaluateModules(field.class.node.getSourceFile(), `${field.class.tsName}.${field.key}`);
        value = !result.error && materialize(result.value, field.type, field.decl);
        if (!value) throw error;
      }
    }
    emitted.push({ kind: 'static', name: field.irName, type: field.type, exported: Boolean(field.class.exported), value });
  }

  function emitClass(info) {
    if (!info.abstract) emitConstructor(info);
    for (const member of info.methods) {
      const bindings = member.kind === 'method' ? [member.decl.body && member.binding]
        : [member.get?.body && member.getBinding, member.set?.body && member.setBinding];
      for (const binding of bindings) {
        if (!binding) continue;
        binding.exported = Boolean(info.exported);
        emitCallable({ binding, implementation: binding.declaration });
      }
    }
    for (const field of info.statics.values()) if (field.kind === 'static') emitStatic(field);
  }

  // `return view` of a DataView over a local Uint8Array's whole buffer: the result owns the bytes.
  function viewReturn(node, locals, result) {
    if (result !== 'typed<view>' && definedOf(result) !== 'typed<view>') return undefined;
    const id = stripParens(node);
    const local = ts.isIdentifier(id) && locals.get(checker.getSymbolAtLocation(id));
    if (!local?.viewOf) return undefined;
    const backing = viewBacking(id);
    const moved = owned({ type: local.viewOf.type, ir: { kind: 'variable', name: local.viewOf.name } }, node,
      checker.getSymbolAtLocation(backing));
    if (moved.ir.kind !== 'move') fail(node, 'a returned DataView must view a local Uint8Array the function owns');
    return local.viewOf.type === 'typed<view>' ? moved : { type: 'typed<view>', ir: { kind: 'bufferview', input: moved.ir } };
  }

  // `return this.items` (an array) in a method whose every caller is the last use of an object no one else
  // can reach: the copy and the shared array cannot be told apart, because neither the field nor
  // anything holding the object is used once the call returns. Proved per class (its instances
  // are never stored, returned or aliased, only used as receivers and call arguments)
  // and per call site (`const g = new C(); ...; use(g.m())` as g's last use, outside a loop
  // that does not also create g).
  const confinedClasses = new Map();
  function unsharedFieldReturn(node) {
    node = stripParens(node);
    if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== K.ThisKeyword) return false;
    let method = node.parent;
    while (method && !ts.isFunctionLike(method)) method = method.parent;
    if (!method || !(ts.isMethodDeclaration(method) || ts.isGetAccessorDeclaration(method)) || !ts.isClassDeclaration(method.parent)
        || method.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)) return false;
    const info = classBySymbol.get(checker.getSymbolAtLocation(method.parent.name));
    if (!info || info.generic || info.base || info.exported || classList.some(other => other.base === info) || !confinedClass(info)) return false;
    const references = [];
    for (const module of modules.keys()) {
      (function scan(child) {
        if (ts.isPropertyAccessExpression(child)
            && checker.getSymbolAtLocation(child.name)?.declarations?.some(declaration => identity(declaration) === method)) {
          references.push(child);
        }
        ts.forEachChild(child, scan);
      })(module);
    }
    return references.every(access => lastUseCall(access, info));
  }

  // Values of the class are only receivers, call arguments of compiled functions (parameters
  // are checked the same way), and `const` locals of functions holding a `new` object.
  function confinedClass(info) {
    if (confinedClasses.has(info)) return confinedClasses.get(info);
    const ofClass = node => {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
      return [type, ...(type.isUnion() ? type.types : [])].some(part => part.symbol && identity(part.symbol) === info.symbol);
    };
    let confined = true;
    for (const module of modules.keys()) {
      (function scan(node) {
        if (!confined) return;
        const value = Boolean(node.parent) && (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isNewExpression(node));
        const declarationName = value && ts.isIdentifier(node) && (ts.isParameter(node.parent) || ts.isVariableDeclaration(node.parent)
          || ts.isPropertyAccessExpression(node.parent) || ts.isPropertyDeclaration(node.parent) || ts.isClassLike(node.parent)
          || ts.isMethodDeclaration(node.parent) || ts.isImportSpecifier(node.parent) || ts.isNewExpression(node.parent))
          && node.parent.name === node || value && ts.isNewExpression(node.parent) && node.parent.expression === node;
        // The class name itself (a type reference, or the callee of `new`) is not a value.
        const className = ts.isIdentifier(node) && identity(checker.getSymbolAtLocation(node)) === info.symbol;
        if (value && !declarationName && !className && ofClass(node)) {
          let use = node;
          while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
          const parent = use.parent;
          let ok = ts.isPropertyAccessExpression(parent) && parent.expression === use;
          if (ts.isCallExpression(parent) && parent.arguments.includes(use)) {
            const declaration = identity(checker.getResolvedSignature(parent)?.declaration);
            ok = Boolean(declaration) && modules.has(declaration.getSourceFile());
          }
          if (ts.isNewExpression(use)) {
            ok = ts.isVariableDeclaration(parent) && parent.initializer === use
              && (parent.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const && !ts.isSourceFile(parent.parent.parent.parent);
          }
          if (!ok) confined = false;
        }
        ts.forEachChild(node, scan);
      })(module);
    }
    confinedClasses.set(info, confined);
    return confined;
  }

  // `receiver.m()` where the receiver is a `const` local holding a new object and this is its
  // last use, not repeated by a loop that does not also create it.
  function lastUseCall(access, info) {
    const call = access.parent;
    if (!ts.isCallExpression(call) || call.expression !== access) return false;
    const receiver = stripParens(access.expression);
    const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !ts.isNewExpression(stripParens(declaration.initializer))
        || classBySymbol.get(checker.getSymbolAtLocation(stripParens(declaration.initializer).expression)) !== info) return false;
    let statement = call;
    while (statement && !ts.isStatement(statement)) statement = statement.parent;
    let owner = declaration.parent;
    while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
    if (!owner || !statement) return false;
    for (let node = statement; node && node !== owner; node = node.parent) {
      if (ts.isIterationStatement(node, false) && !(declaration.pos >= node.pos && declaration.end <= node.end)) return false;
    }
    // A closure using the object could run after the call.
    let last = true;
    (function scan(node, nested) {
      if (ts.isIdentifier(node) && node !== receiver && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol
          && (nested || node.end > statement.pos)) last = false;
      ts.forEachChild(node, child => scan(child, nested || (node !== owner && ts.isFunctionLike(node))));
    })(owner, false);
    return last;
  }

  // A value about to be returned: a collection read from a field would be shared in JavaScript.
  function returned(value, node) {
    // A flatMap callback's array is read for its elements at once: a copy reads the same.
    if (sharedRead(value) && elementOf(value.type) && (spreadReturn || unsharedFieldReturn(node))) {
      return { type: value.type, ir: { kind: 'arrayslice', input: value.ir, start: { kind: 'literal', type: 'f64', value: '0' } } };
    }
    const bare = stripAssertions(node);
    if (sharedRead(value) && exactCopy(value, node)) return copyOf(value, node);
    if ((sharedRead(value) || ts.isIdentifier(bare) && fieldCopies.has(checker.getSymbolAtLocation(bare))) && !frozenStateReturn(node)) {
      failShared(node, shareableKind(value.type), 'returning an array, dictionary, Map or Set read from a field would share it in JavaScript; return a copy (for example [...x])');
    }
    return isCollection(definedOf(value.type) ?? value.type) ? { type: value.type, ir: returnedParameters(value.ir, node) } : value;
  }

  // A borrowed collection parameter returned (also as an arm of `c ? x : param`) is returned as
  // a copy: JavaScript returns the caller's own value, so the copy is exact only when every
  // caller passes a fresh value or module data, which `owned` has the call sites check.
  function returnedParameters(ir, node) {
    node = stripAssertions(node);
    if (ir?.kind === 'conditional' && ts.isConditionalExpression(node)) {
      return { ...ir, yes: returnedParameters(ir.yes, node.whenTrue), no: returnedParameters(ir.no, node.whenFalse) };
    }
    if (ir?.kind !== 'variable' || !ts.isIdentifier(node)) return ir;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isParameter(declaration) || declaration.parent !== currentFunction || closureStack.length) return ir;
    const type = valueType(checker.getTypeAtLocation(declaration));
    if (!isCollection(type)) return ir;
    // Callers outside the program cannot be made to pass fresh values: the result is the
    // caller's own collection, a shared handle.
    if (ts.getCombinedModifierFlags(currentFunction) & ts.ModifierFlags.Export) {
      const signature = checker.getSignatureFromDeclaration(currentFunction);
      const result = signature && shareableKind(valueType(checker.getNonNullableType(checker.getReturnTypeOfSignature(signature))));
      if (!result || result !== shareableKind(type)) return ir;
      failShared(node, shareableKind(type), 'an exported function returning its parameter shares it with the caller; return a copy');
    }
    const copy = owned({ type, ir }, node, symbol).ir;
    // The caller may change the result, which in JavaScript would change the argument: module
    // data does not stand for a fresh value here.
    if (!returnedParams.has(currentFunction)) returnedParams.set(currentFunction, new Set());
    returnedParams.get(currentFunction).add(currentFunction.parameters.indexOf(declaration));
    return copy;
  }

  // `return names` (or `return (names ??= new Set(...))`) of module state holding a whole
  // collection that nothing changes in place, returned as a read-only type: neither side can
  // change the collection, so a copy is the shared object.
  const frozenStates = new Map();
  function frozenStateReturn(node) {
    node = stripParens(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.QuestionQuestionEqualsToken) node = stripParens(node.left);
    if (!ts.isIdentifier(node)) return false;
    const binding = symbols.get(targetSymbol(node));
    if (!binding?.state || numericTyped(binding.type)) return false;
    const contextual = checker.getContextualType(node.parent && ts.isBinaryExpression(node.parent) ? node.parent : node);
    const readonly = type => {
      const parts = type?.isUnion() ? type.types : type ? [type] : [];
      return parts.length > 0 && parts.every(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)
        || ['ReadonlySet', 'ReadonlyMap', 'ReadonlyArray'].includes(part.getSymbol()?.name)
        || checker.isTupleType(part) && part.target.readonly);
    };
    if (!readonly(contextual)) return false;
    if (!frozenStates.has(binding)) {
      let changed = false;
      for (const module of modules.keys()) {
        (function scan(child) {
          if (changed) return;
          let target;
          if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
              && FIELD_MUTATORS.has(child.expression.name.text)) target = child.expression.expression;
          if ((ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind) || ts.isDeleteExpression(child))
              && (ts.isElementAccessExpression(stripParens(child.left ?? child.expression))
                || ts.isPropertyAccessExpression(stripParens(child.left ?? child.expression)))) {
            target = stripParens(child.left ?? child.expression).expression;
          }
          while (target && (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target))) target = target.expression;
          if (target && ts.isIdentifier(target) && symbols.get(targetSymbol(target)) === binding) changed = true;
          ts.forEachChild(child, scan);
        })(module);
      }
      frozenStates.set(binding, !changed);
    }
    return frozenStates.get(binding);
  }

  const emitted = [];
  const exposed = new Set();
  // Per function: arrays that `push` mutates (and so need `mut`), and arrays being iterated.
  let pushedArrays = new Set();
  let forOfEntries = 0;
  let currentFunction;
  // Parameters each function copies into values, and the call arguments that reach them.
  const escaping = new Map();
  // Of those, the parameters each function returns.
  const returnedParams = new Map();
  const escapingChecks = [];
  const usedData = new Set();
  const iterating = new Set();
  // Bindings of a Map's or Set's keys and values while it is iterated (borrowed in Rust).
  const loopBorrowed = new Set();
  // `const view = items` locals: other names of a collection local.
  const aliases = new Set();
  // Const locals holding a copy of a collection field of an object whose fields change (see
  // `stableFieldCopy`): JavaScript would share the field's collection, so they cannot be kept.
  const fieldCopies = new Set();
  // Symbols of locals proven (or not) to hold handles no other value reaches (`confinedHandle`).
  const confinedHandles = new Map();
  function emitConstant(name, binding, exported) {
    if (exported) exposed.add(name);
    emitted.push({ kind: 'constant', name, type: binding.type, exported: Boolean(exported),
      value: binding.type === 'text' ? { kind: 'textliteral', units: binding.units }
        : numberIr(binding.type, binding.value) });
  }
  function emitFunction(name, params, result, body, exported) {
    if (exported) exposed.add(name);
    const item = { kind: 'function', name, params, result, body, exported };
    emitted.push(item);
    if (readsCount(currentFunction)) countBodies.push(item);
  }
  function emitCallable({ binding: fn, implementation }) {
    if (fn.generic) return;
    const saved = typeSubst;
    typeSubst = fn.subst ?? new Map();
    try {
      emitCallableBody(fn, implementation);
    } finally {
      typeSubst = saved;
    }
  }
  function emitCallableBody(fn, implementation) {
    const savedThis = currentThis;
    currentThis = fn.thisType ? { type: fn.thisType, ir: { kind: 'variable', name: 'this' } } : undefined;
    try {
      lowerCallableBody(fn, implementation);
    } finally {
      currentThis = savedThis;
    }
  }
  function lowerCallableBody(fn, implementation) {
    const locals = new Map();
    currentFunction = implementation;
    pushedArrays = new Set();
    closureRegions = [];
    scanPushed(implementation);
    // A destructured parameter (`{ a, b = 1 }: Options`, `[x, y]: Pair`) binds a hidden
    // parameter and unpacks it at the start of the body.
    const unpacked = [];
    const params = implementation.parameters.map((param, index) => {
      if (!ts.isIdentifier(param.name)) {
        const name = '__tsr_param' + forOfEntries++;
        const type = fn.defaults[index] ? definedOf(fn.params[index]) : fn.params[index];
        if (isCollection(type) && mutatedParams.get(implementation)?.has(index)) fail(param, 'a destructured parameter cannot be changed in place');
        const value = fn.defaults[index] ? coerce(expression(param.initializer, locals), type, param.initializer) : undefined;
        locals.set(Symbol(name), { name, type, mutable: false, parameter: true });
        unpacked.push({ pattern: param.name, entry: { type, ir: { kind: 'variable', name } } });
        return value ? { name, type, default: value } : { name, type };
      }
      if (fn.defaults[index]) {
        const type = definedOf(fn.params[index]);
        const value = fnOf(type) ? functionDefault(param.initializer, type, locals)
          : coerce(expression(param.initializer, locals), type, param.initializer);
        const binding = bindLocal(param.name, { type, parameter: true }, locals);
        return { name: binding.name, type, default: value };
      }
      const changes = mutatedParams.get(implementation)?.has(index)
        && isCollection(fn.params[index]);
      const binding = bindLocal(param.name, { type: fn.params[index], parameter: true, changes }, locals);
      if (changes) changingParams.add(checker.getSymbolAtLocation(param.name));
      return changes ? { name: binding.name, type: binding.type, mutable: true } : { name: binding.name, type: binding.type };
    });
    if (fn.thisType) params.unshift({ name: 'this', type: fn.thisType });
    // A parameter the body assigns (JavaScript parameters are locals) is copied into a mutable
    // local of the same name.
    const rebound = [];
    implementation.parameters.forEach((param, index) => {
      const symbol = ts.isIdentifier(param.name) && checker.getSymbolAtLocation(param.name);
      const local = symbol && locals.get(symbol);
      if (local && isCell(symbol)) {
        // A parameter shared with closures that change it: a cell holding its value.
        if (!cellable(local.type)) {
          fail(param, 'a parameter shared with a closure that changes it must hold a number, string, boolean or optional of one');
        }
        const entry = params[index + (fn.thisType ? 1 : 0)];
        entry.name = `__tsr_in_${local.name}`;
        delete local.parameter;
        local.cell = true;
        local.mutable = false;
        rebound.push({ kind: 'let', name: local.name, type: `cell<${local.type}>`, mutable: false,
          value: { kind: 'cellnew', value: { kind: 'variable', name: entry.name } } });
        return;
      }
      // A Uint8Array parameter the function owns (an async function's copy) and assigns again
      // (`data = padded`): a mutable local that holds whichever bytes were assigned last. One
      // the caller lends (changed in place) is the caller's, so it cannot be assigned.
      const ownedBytes = local?.type === 'typed<u8>' && !local.changes;
      if (!local || isCollection(local.type) && !ownedBytes || hasFn(local.type)) return;
      if (!parameterAssigned(implementation.body, symbol)) return;
      local.mutable = true;
      if (ownedBytes) local.reassignable = true;
      delete local.parameter;
      const entry = params[index + (fn.thisType ? 1 : 0)];
      entry.name = `__tsr_in_${local.name}`;
      if (local.type === 'bytes') {
        // A borrowed Uint8Array parameter the body assigns (`dat = newDat`, fflate's dopt):
        // the local owns a copy of the bytes, so it can hold the arrays assigned to it.
        local.type = 'typed<u8>';
        rebound.push({ kind: 'let', name: local.name, type: local.type, mutable: true,
          value: { kind: 'typednew', type: 'typed<u8>', source: { kind: 'variable', name: entry.name } } });
        return;
      }
      rebound.push({ kind: 'let', name: local.name, type: local.type, mutable: true,
        value: ownedBytes ? { kind: 'typednew', type: 'typed<u8>', source: { kind: 'variable', name: entry.name } }
          : { kind: 'variable', name: entry.name } });
    });
    for (const { pattern, entry } of unpacked) rebound.push(...destructure(pattern, entry, undefined, locals));
    const body = implementation.body;
    if (implementation.asteriskToken) {
      emitFunction(fn.name, params, fn.result, [{ kind: 'return', value: generators.body(implementation, locals, fn.result, rebound) }],
        fn.exported);
    } else if (promises.isAsync(implementation)) {
      emitFunction(fn.name, params, fn.result, [{ kind: 'return', value: promises.asyncBody(implementation, locals, fn.result, rebound) }],
        fn.exported);
    } else if (ts.isBlock(body)) {
      const lowered = [...rebound, ...lowerList(body.statements, locals, fn.result)];
      // A final bare `return;` changes nothing.
      dropEmptyReturn(lowered, fn.result);
      emitFunction(fn.name, params, fn.result, lowered, fn.exported);
    } else if (fn.result === 'void') {
      emitFunction(fn.name, params, fn.result, [...rebound, ...updateIr(body, locals)], fn.exported);
    } else {
      const settled = settleLogical(body, locals);
      const value = coerce(returned(expression(body, locals), body), fn.result, body);
      emitFunction(fn.name, params, fn.result, [...rebound, ...settled, { kind: 'return', value }], fn.exported);
    }
  }
  {
    const entry = checker.getSymbolAtLocation(source);
    for (const element of entry ? checker.getExportsOfModule(entry) : []) {
      const info = classBySymbol.get(canonical(element));
      if (info) info.exported = true;
    }
  }
  classesLowering = true;
  for (const module of modules.keys()) {
    for (const statement of module.statements) {
      if (ts.isClassDeclaration(statement)) {
        const info = classByNode.get(statement);
        if (!info.generic) emitClass(info);
        else if (info.statics) emitClass(info.statics);
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const expression = classExpressionOf(declaration);
          if (expression) {
            emitClass(classByNode.get(expression));
            continue;
          }
          const callable = callables.get(declaration);
          if (callable) {
            emitCallable(callable);
          } else if (module === source && constants.has(declaration) && !constants.get(declaration).data
              && !constants.get(declaration).regex) {
            const binding = constants.get(declaration);
            emitConstant(binding.name, binding, binding.exported);
          } else if (constants.get(declaration)?.data && module === source && constants.get(declaration).exported) {
            usedData.add(constants.get(declaration));
          }
        }
      } else if (ts.isFunctionDeclaration(statement) && callables.has(statement)) {
        emitCallable(callables.get(statement));
      } else if (ts.isExportAssignment(statement) && callables.has(statement)) {
        emitCallable(callables.get(statement));
      }
    }
  }
  // Instances of generic functions, including those other instances call.
  while (pendingInstances.length || pendingDispatch.length || pendingClasses.length) {
    while (pendingClasses.length) emitClass(pendingClasses.shift());
    while (pendingInstances.length) emitCallable(pendingInstances.shift());
    while (pendingDispatch.length) {
      const dispatcher = pendingDispatch.shift();
      emitDispatcher(dispatcher);
      countDispatchers.push(dispatcher);
    }
  }
  const moduleSymbol = checker.getSymbolAtLocation(source);
  const valueNames = availableValueNames(source);
  if (moduleSymbol) {
    for (const element of checker.getExportsOfModule(moduleSymbol)) {
      const name = element.name;
      if (exposed.has(name) || !valueNames.has(name)) continue;
      const actual = canonical(element);
      if (!actual || !(actual.flags & ts.SymbolFlags.Value)) continue;
      if (classBySymbol.has(actual)) continue;
      if (!NAME.test(name) || RESERVED.has(name) || name.startsWith('__tsr_m')) {
        fail(source, 'export identifier cannot be emitted as Rust: ' + name);
      }
      const variable = symbols.get(actual);
      const fn = funcs.get(actual);
      // An exported `const` holding an object exports the object (see `stateBinding`).
      if (variable?.state && !variable.exported) {
        fail(element.declarations?.[0] ?? source, 'exporting mutable module state (a live binding) is unsupported: ' + name);
      } else if (variable?.regex) {
        // Re-exported regex constants have no Rust value to export.
      } else if (variable?.data) {
        usedData.add(variable);
        if (variable.irName !== name) {
          exposed.add(name);
          emitted.push({ kind: 'constant', name, type: variable.type, exported: true,
            value: { kind: 'variable', name: variable.irName } });
        }
      } else if (variable) {
        emitConstant(name, variable, true);
      } else if (fn?.generic) {
        // Compiled per use: an exported generic has no single Rust signature.
      } else if (fn) {
        const args = fn.params.map((_, index) => '__tsr_m_arg' + index);
        const signature = fn.params.map((type, index) => ({ name: args[index], type }));
        emitFunction(name, signature, fn.result, [{ kind: 'return', value: { kind: 'call', name: fn.name,
          args: args.map(arg => ({ kind: 'variable', name: arg })) } }], true);
      } else {
        fail(element.declarations?.[0] ?? source, 'value export does not resolve to a supported scalar declaration: ' + name);
      }
    }
  }
  const constantName = binding => binding.declaration.defaultExport ? 'default' : binding.declaration.name.text;
  // A data constant's value: lowered from its initializer, or else, when it is plain data, the
  // value Node computes for it when the modules load (see src/const-eval.mjs).
  function dataValue(binding) {
    const initializer = binding.declaration.initializer;
    if (binding.decoder) {
      const { encoding, fatal, ignoreBOM } = binding.decoder;
      return { kind: 'host', op: 'textDecoderKnown', args: [
        { kind: 'textliteral', units: Array.from(encoding, ch => ch.charCodeAt(0)) },
        fatal ? TRUE : FALSE, ignoreBOM ? TRUE : FALSE,
      ] };
    }
    if (topLevelCode.length) {
      // Top-level code may have changed any module data after its initializer ran.
      evaluateModules ??= createModuleEvaluator(program, checker, source, new Set(modules.keys()));
      const result = evaluateModules(binding.module, constantName(binding), binding.declaration.defaultExport);
      const literal = !result.error && materialize(result.value, binding.type, initializer);
      if (!literal) {
        fail(topLevelCode[0], 'top-level statements run when the modules load at compile time, and the data constant '
          + constantName(binding) + ' could not be computed from them' + (result.error ? ': ' + result.error : ''));
      }
      return literal;
    }
    const before = new Set(usedData);
    try {
      validateData(initializer);
      return coerce(expression(initializer, new Map()), binding.type, initializer);
    } catch (error) {
      for (const item of [...usedData]) if (!before.has(item)) usedData.delete(item);
      evaluateModules ??= createModuleEvaluator(program, checker, source, new Set(modules.keys()));
      const result = evaluateModules(binding.module, constantName(binding), binding.declaration.defaultExport);
      const literal = !result.error && materialize(result.value, binding.type, initializer);
      if (!literal) throw error;
      return literal;
    }
  }

  // Whether an initializer makes objects, or reads a module constant holding one (so the value
  // it leaves is found by evaluating the modules, which keeps the objects shared).
  function containsClassConstructor(node) {
    if (ts.isIdentifier(node)) {
      const binding = symbols.get(checker.getSymbolAtLocation(node));
      if (binding?.state && handleOf(binding.type) && (binding.declaration.parent.flags & ts.NodeFlags.Const)) return true;
    }
    return isClassConstructor(stripAssertions(node)) || Boolean(ts.forEachChild(node, child => containsClassConstructor(child) || undefined));
  }
  // The compiled class of an object the module evaluator made (by its constructor).
  function classOfEvaluated(value, type) {
    if (!classByConstructor) {
      classByConstructor = new Map();
      for (const info of [...classList.filter(info => !info.template && !info.synthetic), ...genericTemplates]) {
        const result = evaluateModules(info.node.getSourceFile(), info.tsName);
        if (!result.error && typeof result.value === 'function') classByConstructor.set(result.value, info);
      }
    }
    const prototype = Object.getPrototypeOf(value);
    const info = prototype && Object.hasOwn(prototype, 'constructor') && classByConstructor.get(prototype.constructor);
    if (!info?.generic) return info;
    // The one instantiation of the generic class compiled to `type`.
    const candidates = [...info.instances.values()].filter(instance => classType(instance) === type);
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  // Objects already rebuilt from the module evaluator's values: one object rebuilt twice would
  // be two objects, so a shared object fails.

  // The IR literal of a value computed at compile time, or undefined when it is not plain data
  // of `type` (functions, shared typed array views and other objects are not). An object of a
  // compiled class is rebuilt from its fields' values when no other value shares it.
  // The fields of an object made while the modules load, from its class's root down.
  function materializeObject(value, info, node, depth) {
    const chain = [];
    for (let current = info; current; current = current.base) chain.unshift(current);
    const fields = [];
    for (const owner of chain) {
      if (owner.index) return undefined;
      for (const field of owner.fields) {
        if (field.key.startsWith('#') || symbolNames.has(field.key)) return undefined;
        const item = field === owner.items
          ? materialize(Array.from(value), field.type, node, depth + 1)
          : materialize(value[field.key], field.type, node, depth + 1);
        if (!item) return undefined;
        fields.push(item);
      }
    }
    return { kind: 'objnew', class: info.name, fields };
  }

  function materialize(value, type, node, depth = 0) {
    if (depth > 64) return undefined;
    const handle = objectOf(type) === classOf(type) && classOf(type);
    if (handle) {
      if (value === null || typeof value !== 'object') return undefined;
      const info = classOfEvaluated(value, type);
      if (!info || classType(info) !== type || info.root === errorRoot || info.abstract) return undefined;
      // Each object is rebuilt once, as a hidden static every value holding it reads: values
      // holding one object share it, as in JavaScript.
      const known = materializedObjects.get(value);
      if (known) return { kind: 'load', target: { kind: 'static', name: known.name } };
      if (materializing.has(value)) {
        fail(node, 'an object made while the modules load that reaches itself (a cycle of objects) is unsupported');
      }
      materializing.add(value);
      let made;
      try {
        made = materializeObject(value, info, node, depth);
      } finally {
        materializing.delete(value);
      }
      if (!made) return undefined;
      const name = `__tsr_module_object_${materializedObjects.size}`;
      materializedObjects.set(value, { name, type, value: made });
      return { kind: 'load', target: { kind: 'static', name } };
    }
    const inner = definedOf(type);
    if (inner) {
      if (value === undefined) return { kind: 'undefined', type };
      const item = materialize(value, inner, node, depth + 1);
      return item && coerce({ type: inner, ir: item }, type, node);
    }
    const tag = Object.prototype.toString.call(value);
    if (type === 'f64') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
      return Object.is(value, -0) ? { kind: 'literal', type: 'f64', value: '-0' }
        : { kind: 'literal', type: 'f64', value: String(value).replace('e+', 'e') };
    }
    if (type === 'bool') return typeof value === 'boolean' ? { kind: 'literal', type: 'bool', value: String(value) } : undefined;
    if (type === 'bigint') return typeof value === 'bigint' ? { kind: 'literal', type: 'bigint', value: String(value) } : undefined;
    if (type === 'text') {
      return typeof value === 'string'
        ? { kind: 'textliteral', units: Array.from({ length: value.length }, (_, i) => value.charCodeAt(i)) } : undefined;
    }
    const fields = recordFields(type);
    if (fields) {
      if (tupleOf(type)) {
        if (tag !== '[object Array]' || value.length !== fields.length) return undefined;
      } else if (tag !== '[object Object]' || ![null, undefined].includes(Object.getPrototypeOf(Object.getPrototypeOf(value)))) {
        return undefined;
      }
      const values = [];
      if (!tupleOf(type)) {
        const name = recordOf(type);
        if (Object.keys(value).some(key => !fields.some(field => field.name === key))) orderFacts(name).unknown ??= node;
        noteChain(name, Object.keys(value));
      }
      for (const [index, field] of fields.entries()) {
        if (symbolNames.has(field.name)) return undefined;
        const item = materialize(tupleOf(type) ? value[index] : value[field.name], field.type, node, depth + 1);
        if (!item) return undefined;
        if (!tupleOf(type) && mayBeUndefined(field.type)) {
          notePresence(presenceKey(type, field.name), !Object.hasOwn(value, field.name) ? { facts: ['missing'], edges: [] }
            : value[field.name] === undefined ? { facts: ['undefined'], edges: [] } : { facts: [], edges: [] });
        }
        values.push(item);
      }
      return recordLiteral(type, values, key => Object.hasOwn(value, key) ? TRUE : FALSE);
    }
    const element = elementOf(type);
    if (element) {
      if (tag !== '[object Array]') return undefined;
      const items = [];
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) return undefined;
        const item = materialize(value[index], element, node, depth + 1);
        if (!item) return undefined;
        items.push(item);
      }
      return { kind: 'arrayliteral', type, items };
    }
    const pair = staticCollections && mapOf(type);
    if (pair) {
      if (tag !== '[object Map]') return undefined;
      const entries = [];
      for (const [key, item] of value) {
        const k = materialize(key, pair[0], node, depth + 1);
        const v = materialize(item, pair[1], node, depth + 1);
        if (!k || !v) return undefined;
        entries.push({ key: k, value: v });
      }
      return { kind: 'mapliteral', type, entries };
    }
    if (staticCollections && setOf(type)) {
      if (tag !== '[object Set]') return undefined;
      const items = materialize([...value], arrayOf(setOf(type)), node, depth + 1);
      return items && { kind: 'setfrom', type, input: items };
    }
    const entry = dictOf(type);
    if (entry) {
      if (tag !== '[object Object]' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))
          && Object.getPrototypeOf(Object.getPrototypeOf(value)) !== null || Object.getOwnPropertySymbols(value).length) {
        return undefined;
      }
      const entries = [];
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) return undefined;
        const item = materialize(value[key], entry, node, depth + 1);
        if (!item) return undefined;
        entries.push({ key: Array.from({ length: key.length }, (_, i) => key.charCodeAt(i)), value: item });
      }
      return { kind: 'dictliteral', type, entries };
    }
    const kind = numericTyped(type) && typedOf(type);
    if (kind) {
      const expected = { u8: '[object Uint8Array]', i8: '[object Int8Array]', u16: '[object Uint16Array]',
        i16: '[object Int16Array]', u32: '[object Uint32Array]', i32: '[object Int32Array]',
        f16: '[object Float16Array]', f32: '[object Float32Array]', f64: '[object Float64Array]' }[kind];
      if (tag !== expected || value.byteOffset !== 0 || value.byteLength !== value.buffer.byteLength) return undefined;
      const numbers = materialize(Array.from(value), arrayOf('f64'), node, depth + 1);
      return numbers && { kind: 'typednew', type, source: numbers };
    }
    return undefined;
  }

  // Data constants: those exported from the entry or read by emitted code, transitively.
  const emittedData = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const binding of [...usedData]) {
      if (emittedData.has(binding)) continue;
      emittedData.add(binding);
      changed = true;
      currentFunction = binding.declaration;
      if (binding.state) {
        const value = binding.declaration.initializer || topLevelCode.length ? dataValue(binding)
          : { kind: 'undefined', type: binding.type };
        if (binding.exported) exposed.add(binding.irName);
        emitted.push({ kind: 'static', name: binding.irName, type: binding.type, exported: Boolean(binding.exported), value });
        continue;
      }
      const value = dataValue(binding);
      if (binding.exported) exposed.add(binding.irName);
      emitted.push({ kind: 'constant', name: binding.irName, type: binding.type, exported: Boolean(binding.exported), value });
    }
  }
  // A module that only declares and exports types has no run-time part: TypeScript erases it,
  // so it compiles to an empty Rust module. Any other module must export something supported.
  if (!exposed.size && !typeOnlyModule(source, checker)) fail(source, 'input must contain at least one supported export; refusing empty output');
  for (let changed = true; changed;) {
    changed = false;
    for (const { declaration, index, forward } of escapingChecks) {
      if (!forward || !escaping.get(declaration)?.has(index) || escaping.get(forward.declaration)?.has(forward.index)) continue;
      if (!escaping.has(forward.declaration)) escaping.set(forward.declaration, new Set());
      escaping.get(forward.declaration).add(forward.index);
      changed = true;
    }
  }
  for (const check of escapingChecks) {
    if (!escaping.get(check.declaration)?.has(check.index) || check.forward) continue;
    let argument = stripAssertions(check.node);
    const binding = ts.isIdentifier(argument) && symbols.get(canonical(checker.getSymbolAtLocation(argument)));
    const data = binding?.data && !binding.state && !returnedParams.get(check.declaration)?.has(check.index);
    // A typed array method that returns a view of its receiver or the receiver itself is not fresh.
    const view = ts.isCallExpression(argument) && ts.isPropertyAccessExpression(argument.expression)
      && ['subarray', 'fill', 'set', 'sort', 'reverse', 'copyWithin'].includes(argument.expression.name.text)
      && /^(bytes|dataview|typed<)/u.test(valueType(checker.getTypeAtLocation(argument.expression.expression)) ?? '');
    const fresh = ts.isArrayLiteralExpression(argument) || ts.isObjectLiteralExpression(argument)
      || ts.isCallExpression(argument) && !view || ts.isNewExpression(argument);
    // An argument nothing changes or compares by identity: the callee's copy reads the same.
    const exact = flatCollection(safeValueType(checker.getTypeAtLocation(check.node)) ?? '') && aliasesOf().copyExact(argument);
    if (!fresh && !data && !check.last && !exact) {
      const kind = shareableKind(safeValueType(checker.getTypeAtLocation(check.node)));
      if (returnedParams.get(check.declaration)?.has(check.index)) {
        failShared(check.node, kind, 'the callee returns this array or dictionary, which JavaScript would share with the result; pass a fresh value');
      }
      failShared(check.node, kind, 'the callee keeps a copy of this array or dictionary, which JavaScript would share; pass a fresh value');
    }
  }

  // Package declarations describe the value when a field exists. Only
  // the JavaScript object at the boundary tells us whether it is present.
  const interopIr = interop.ir();
  const boundaryRecords = interopIr?.types.filter(type => type.t === 'record') ?? [];
  // An assignment through any alias can turn a missing field into an
  // explicitly undefined property. The synthetic class tracks each write.
  for (const [name, info] of sharedRecords) {
    for (const field of info.members.values()) {
      if (mayBeUndefined(field.type)) notePresence(name + '.' + field.key, { facts: ['missing', 'undefined'], edges: [] });
    }
  }
  for (const record of boundaryRecords) {
    for (const field of record.fields) {
      if (!field.optional) continue;
      const key = record.name + '.' + field.name;
      notePresence(key, { facts: ['missing', 'undefined'], edges: [] });
      presenceBit(record.name, field.name);
    }
  }
  decideSpreads();
  decideRecordOrders();
  decideBoxedFields();
  finalizePresence();
  for (const record of boundaryRecords) {
    for (const field of record.fields) {
      const flag = ownBits.get(record.name + '.' + field.name);
      if (flag) field.presence = flag.bit;
    }
  }
  // Only records the emitted code names, directly or through other records' fields.
  const named = text => [...text.matchAll(/record<([A-Za-z0-9]+)>/gu)].map(match => match[1]);
  finalizeProperties();
  const classIr = [...(errorRoot ? [errorRoot] : []), ...unionRoots, ...classList].map(info => ({ name: info.name,
    ...(info.base ?? info.unionBase ? { base: (info.base ?? info.unionBase).name } : {}), abstract: Boolean(info.abstract),
    error: Boolean(info.error),
    fields: info.fields.map(field => ({ name: field.ir, type: field.type })) }));
  // Only symbols throw during implicit primitive string conversion. Keep
  // infallible exports infallible when no such reason can enter the program.
  if (!interopIr && !promises.hasSymbolReason() && !dataReasons) {
    for (const conversion of implicitReasons) conversion.part = 'text';
  }
  const reachable = new Set(named(JSON.stringify(emitted) + JSON.stringify(classIr)
    + (interopIr ? interopIr.types.filter(type => type.t === 'record' || type.t === 'tuple')
      .map(type => `record<${type.name}>`).join() : '')));
  for (const name of reachable) {
    for (const field of recordList.find(record => record.name === name).fields) {
      for (const inner of named(field.type)) reachable.add(inner);
    }
  }
  const records = recordList.filter(record => reachable.has(record.name) && !sharedRecords.has(record.name))
    .map(({ name, fields }) => ({ name, fields }));
  // The hidden statics of objects made while the modules load that emitted code reads.
  for (let added = true; added;) {
    added = false;
    const text = JSON.stringify(emitted);
    for (const object of materializedObjects.values()) {
      if (object.emitted || !text.includes(`"name":"${object.name}"`)) continue;
      object.emitted = added = true;
      emitted.push({ kind: 'static', name: object.name, type: object.type, exported: false, value: object.value });
    }
  }
  // All calls are known now, including recursive and virtual calls. Lower
  // only the observed arities, leaving the public full-arity ABI intact.
  for (const dispatcher of countDispatchers) {
    for (const [count, name] of countVariants.get(dispatcher.binding.name) ?? []) emitDispatcher(dispatcher, name, count);
  }
  function substituteCount(value, count) {
    if (!value || typeof value !== 'object') return value;
    if (value.kind === 'argumentcount') return numberIr('f64', String(count ?? value.count));
    if (Array.isArray(value)) return value.map(item => substituteCount(item, count));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteCount(item, count)]));
  }
  for (const item of countBodies) {
    for (const [count, name] of countVariants.get(item.name) ?? []) {
      emitted.push({ ...substituteCount(item, count), name, exported: false });
    }
    Object.assign(item, substituteCount(item));
  }
  const ir = { version: 1, records, regexes: regexPrograms, classes: [...classIr, ...sharedClassIr()], items: emitted,
    ...(dataReasons ? { datareasons: true } : {}),
    ...(jsonTable.length ? { json: jsonTable } : {}),
    ...(interopIr ? { interop: interopIr } : {}), ...(!exposed.size ? { typeonly: true } : {}),
    ...(isCommonJsEntry(source, program.getCompilerOptions()) ? { commonjs: true } : {}),
    ...(environment.length ? { environment } : {}) };
  if (interopIr && sharedCollections.size && [...JSON.stringify(interopIr).matchAll(/class<([A-Za-z0-9]+)>/gu)]
    .some(match => sharedCollectionByName.has(match[1]))) {
    throw new Error(`${source.fileName}: a collection the program shares cannot cross into a package kept as JavaScript`);
  }
  if (!sharedRecords.size) return ir;
  // Values of shared records are objects of their synthetic classes.
  if (interopIr && sharedRecords.size && [...JSON.stringify(interopIr).matchAll(/record<([A-Za-z0-9]+)>|"name":"([A-Za-z0-9]+)"/gu)]
    .some(match => sharedRecords.has(match[1] ?? match[2]))) {
    throw new Error(`${source.fileName}: an object type whose fields change cannot cross into a package kept as JavaScript`);
  }
  for (const item of emitted) {
    // A weak collection or reference starts empty (or holds its target weakly).
    if (item.kind === 'constant' && !weakOf(item.type) && [...JSON.stringify(item.type ?? '').matchAll(/record<([A-Za-z0-9]+)>/gu)]
      .some(match => sharedRecords.has(match[1]))) {
      throw new Error(`${source.fileName}: module data ${item.name} holds an object whose fields change, which module data cannot be`);
    }
  }
  // An object literal of a record shared under a union root makes an object of the record's
  // own class (the type alone names the root).
  const literals = JSON.stringify(ir, (key, value) => {
    const name = value?.kind === 'recordliteral' && recordOf(value.type);
    return name && sharedRecords.get(name)?.unionBase ? { kind: 'objnew', class: name, fields: value.fields } : value;
  });
  return JSON.parse(literals.replace(/record<([A-Za-z0-9]+)>/gu,
    (match, name) => sharedRecords.has(name) ? `class<${sharedRecords.get(name).root.name}>` : match));
}
