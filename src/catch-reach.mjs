// Which reasons can reach a catch clause or a rejection handler.
//
// `(e as Error).message` claims a string, but JavaScript reads `undefined` from a thrown
// primitive and the property itself from thrown data. A program that throws or rejects with
// either anywhere lowers that read as a value that may be `undefined` (see `claimedErrorRead` in
// src/transpile.mjs). This analysis narrows that to the handlers such reasons can reach: a
// catch clause sees what its `try` block raises, a `.catch(h)` or `.then(f, h)` handler what its
// promise rejects with.
//
// What a region raises is the union of the kinds of the values its `throw` statements and
// `reject` calls give (a primitive, data, an object of a class not extending Error or a
// function, or an Error), of what the functions it calls raise (through the call graph, to a
// fixpoint) and of what the promises it awaits reject with. The analysis is conservative: a
// call it cannot resolve (a function value, a parameter, a package function), a promise it
// cannot follow (a field, a parameter), and a value whose type does not say what it is
// (`unknown`, `any`) count as "may raise anything", and a handler it does not recognize keeps
// the program-wide answer. Host APIs raise Errors, except `Promise.reject`, a generator's
// `throw`, and the reasons a program gives `abort`, `emit` and `destroy`.
//
// Functions also run implicitly: a getter on a property read, `toString`, `valueOf` and
// `Symbol.toPrimitive` in a conversion, `then` when a value is awaited, the iterator methods in
// a loop or spread. A region whose values may be objects of a program class depends on that
// class family's members of those names, and on every such member when a value's type does not
// say (`unknown`, `any`, an interface).
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { prototypeReset } from './error-constructors.mjs';

const K = ts.SyntaxKind;

export const PRIMITIVE = 1;
export const DATA = 2;
export const INSTANCE = 4;
export const ANYTHING = PRIMITIVE | DATA | INSTANCE;

const ERROR_NAMES = new Set(['Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
  'AggregateError', 'SuppressedError', 'DOMException', 'ErrnoException']);
// Members JavaScript calls without a call expression naming them.
const IMPLICIT = new Set(['toString', 'valueOf', 'toJSON', 'then', 'next', 'return', 'throw', '[Symbol.toPrimitive]',
  '[Symbol.iterator]', '[Symbol.asyncIterator]', '[Symbol.dispose]', '[Symbol.asyncDispose]', '[Symbol.hasInstance]']);
const PROMISES = new Set(['Promise', 'PromiseLike']);
const ITERATORS = new Set(['Generator', 'AsyncGenerator', 'Iterator', 'AsyncIterator', 'IterableIterator', 'AsyncIterableIterator',
  'IteratorObject', 'AsyncIteratorObject']);
// Names whose use makes property reads run code the analysis does not see.
const OPAQUE_NAMES = new Set(['Proxy', 'defineProperty', 'defineProperties', '__defineGetter__', '__defineSetter__',
  'setPrototypeOf', '__proto__']);
const SOURCE_DIR = fileURLToPath(new URL('./', import.meta.url)).replace(/\\/gu, '/').toLowerCase();

const isFunctionLike = node => (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
  || ts.isConstructorDeclaration(node)) && Boolean(node.body);

function strip(node) {
  for (;;) {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
        || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    else return node;
  }
}

function memberName(name) {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const key = name.expression;
    if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) return key.text;
    if (ts.isPropertyAccessExpression(key) && ts.isIdentifier(key.expression) && key.expression.text === 'Symbol') return `[Symbol.${key.name.text}]`;
  }
  return undefined;
}

export function createCatchReach({ checker, program, isDefaultLibrary }) {
  const isLibraryFile = file => isDefaultLibrary(file) || file.isDeclarationFile
    && (/[\\/]@types[\\/]node[\\/]/u.test(file.fileName) || file.fileName.replace(/\\/gu, '/').toLowerCase().startsWith(SOURCE_DIR));
  const inProgram = node => !node.getSourceFile().isDeclarationFile;
  const files = program.getSourceFiles().filter(file => !file.isDeclarationFile && !isDefaultLibrary(file));

  let scanned = false;
  // Function-like members of classes and object literals by name, and the accessors among them.
  const members = new Map();
  const accessors = new Map();
  // Member names whose values the analysis does not know (assigned, or not a function written there).
  const opaqueMembers = new Set();
  // Program classes by declaration -> the classes extending them.
  const subclasses = new Map();
  // Declared functions used as values: JavaScript or a host may call them with arguments the
  // program does not check, so an Error-typed parameter of one can hold anything (as can one of
  // any method or function expression).
  const valueReferenced = new Set();
  const isCallback = fn => ts.isFunctionDeclaration(fn) || isConstVariable(fn.parent) && fn.parent.initializer === fn
    ? valueReferenced.has(fn) : true;
  let opaque = false;
  // Whether a value typed as an Error may hold something else (a caught value asserted to Error
  // and stored, data typed as Error, ...). Then a thrown Error-typed value may be anything.
  let lying = false;
  // Synthetic keys: what a generator's `throw(x)` injects at a `yield`, what host APIs reject
  // with (`error` events, and abort reasons for one given a signal), and the implicitly called
  // members of every class.
  const INJECTED = { synthetic: 'injected' };
  const HOST = { synthetic: 'host' };
  const ABORTED = { synthetic: 'aborted' };
  const ALL_IMPLICIT = { synthetic: 'implicit' };
  const ALL_ACCESSORS = { synthetic: 'accessors' };
  const ALL_GENERATORS = { synthetic: 'generators' };
  const synthetic = new Map([INJECTED, HOST, ABORTED, ALL_IMPLICIT, ALL_ACCESSORS, ALL_GENERATORS]
    .map(key => [key, { local: 0, deps: new Set() }]));

  const infos = new Map();
  const promiseKeys = new Map();
  const resultKeys = new Map();
  const classKeys = new Map();
  const memo = new Map();
  const typeDeps = new Map();

  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };

  function symbolOf(node) {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  }

  function declarationsOf(node) {
    return symbolOf(node)?.declarations ?? [];
  }

  const isConstVariable = decl => ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent)
    && Boolean(decl.parent.flags & ts.NodeFlags.Const);

  // Where `node`, a value, goes: somewhere it can be kept or passed on, as opposed to read,
  // compared, converted or thrown.
  function flows(node) {
    let site = node;
    while (ts.isParenthesizedExpression(site.parent) || ts.isNonNullExpression(site.parent) || ts.isAsExpression(site.parent)
      || ts.isTypeAssertionExpression(site.parent) || ts.isSatisfiesExpression(site.parent)) site = site.parent;
    const parent = site.parent;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === site) return false;
    if (ts.isThrowStatement(parent) || ts.isExpressionStatement(parent) || ts.isTemplateSpan(parent)) return false;
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return false;
    if (ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent) || ts.isPrefixUnaryExpression(parent)) return false;
    if (ts.isConditionalExpression(parent) && parent.condition === site) return false;
    if (ts.isBinaryExpression(parent) && [K.InstanceOfKeyword, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken,
      K.EqualsEqualsToken, K.ExclamationEqualsToken, K.PlusToken].includes(parent.operatorToken.kind)) return false;
    if (ts.isCallExpression(parent) && parent.expression !== site) {
      const callee = strip(parent.expression);
      if (ts.isIdentifier(callee) && callee.text === 'String') return false;
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'console') return false;
    }
    return true;
  }

  function errorish(type) {
    if (type.isIntersection()) return type.types.some(errorish);
    const symbol = type.getSymbol();
    if (!symbol?.declarations?.length) return false;
    if (ERROR_NAMES.has(symbol.name) && symbol.declarations.every(decl => isLibraryFile(decl.getSourceFile()))) return true;
    if (!symbol.declarations.some(decl => ts.isClassLike(decl) && inProgram(decl))) return false;
    const target = type.objectFlags & ts.ObjectFlags.Reference ? type.target : type;
    return (target.isClassOrInterface?.() ? checker.getBaseTypes(target) : []).some(errorish);
  }

  const programClass = type => Boolean(type.getSymbol()?.declarations?.some(decl => ts.isClassLike(decl) && inProgram(decl)));

  // What a value of `type` may be. `fresh`: an Error made here (`new Error()`), which cannot be
  // anything else whatever the program asserts elsewhere.
  function typeKinds(type, fresh = false) {
    let bits = 0;
    for (const part of type.isUnion() ? type.types : [type]) {
      const flags = part.flags;
      if (flags & ts.TypeFlags.Never) continue;
      if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive
        | ts.TypeFlags.Index | ts.TypeFlags.IndexedAccess | ts.TypeFlags.Conditional | ts.TypeFlags.Substitution)) return ANYTHING;
      if (flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.EnumLike)) {
        bits |= PRIMITIVE;
      } else if (part.getCallSignatures().length || part.getConstructSignatures().length) bits |= INSTANCE;
      else if (errorish(part)) bits |= fresh || !lying ? 0 : ANYTHING;
      else if (part.isIntersection()) bits |= DATA | INSTANCE;
      else if (programClass(part)) bits |= INSTANCE;
      else bits |= DATA;
    }
    return bits;
  }

  // Loose kinds for the lying check: 1 primitive, 2 any other object, 4 Error, 8 any or unknown.
  function looseKinds(type) {
    let bits = 0;
    for (const part of type.isUnion() ? type.types : [type]) {
      const flags = part.flags;
      if (flags & ts.TypeFlags.Never) continue;
      if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) bits |= 8;
      else if (flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
        | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void | ts.TypeFlags.EnumLike)) bits |= 1;
      else if (part.flags & ts.TypeFlags.Object && errorish(part) || part.isIntersection() && errorish(part)) bits |= 4;
      else bits |= 2;
    }
    return bits;
  }

  // Whether a value of type `source` held where the type `target` is claimed hides what it is:
  // the target says Error where the value may be something the target does not admit.
  function hides(source, target) {
    if (!target) return false;
    const to = looseKinds(target);
    if (!(to & 4) || to & 8) return false;
    const from = looseKinds(source);
    return Boolean(from & 8 || from & 1 && !(to & 1) || from & 2 && !(to & 2));
  }

  function scan() {
    if (scanned) return;
    scanned = true;
    const assertions = [];
    const slots = [];
    const visit = node => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (ts.isIdentifier(node) && OPAQUE_NAMES.has(node.text)) opaque = true;
      // A constructor's `Object.setPrototypeOf(this, C.prototype)` keeps the object's members (a
      // call that would not fails at conversion).
      if (ts.isPropertyAccessExpression(node) && OPAQUE_NAMES.has(node.name.text)
          && !(ts.isCallExpression(node.parent) && prototypeReset(node.parent.parent))) opaque = true;
      if (ts.isClassLike(node)) {
        const base = node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
        const target = base && classDeclaration(base.expression);
        if (target) add(subclasses, target, node);
      }
      const owner = node.parent;
      if (owner && (ts.isClassLike(owner) || ts.isObjectLiteralExpression(owner)) && node.name) {
        const name = memberName(node.name);
        if (name === undefined) {
          // A function under a computed key can be called by any name.
          const value = (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer && strip(node.initializer);
          if (ts.isComputedPropertyName(node.name) && (isFunctionLike(node) || !value || isFunctionLike(value) || ts.isIdentifier(value))) {
            opaque = true;
          }
        } else if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
          if (node.body) add(members, name, node);
          if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) add(accessors, name, node);
        } else if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
          const value = node.initializer && strip(node.initializer);
          if (value && (ts.isFunctionExpression(value) || ts.isArrowFunction(value))) add(members, name, value);
          else if (value && ts.isIdentifier(value) && functionTargets(value)) for (const target of functionTargets(value)) add(members, name, target);
          else if (mayBeFunction(node)) opaqueMembers.add(name);
        } else if (ts.isShorthandPropertyAssignment(node)) {
          const value = checker.getShorthandAssignmentValueSymbol(node)?.valueDeclaration;
          const targets = value && declaredFunctions(value);
          if (targets) for (const target of targets) add(members, name, target);
          else if (mayBeFunction(node)) opaqueMembers.add(name);
        }
      }
      // A parameter property holds whatever the constructor is given.
      if (ts.isParameter(node) && ts.isConstructorDeclaration(node.parent) && ts.getModifiers(node)?.length && ts.isIdentifier(node.name)
          && mayBeFunction(node)) {
        opaqueMembers.add(node.name.text);
      }
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        const left = strip(node.left);
        if (ts.isPropertyAccessExpression(left)) {
          if (mayBeFunction(left)) opaqueMembers.add(left.name.text);
        } else if (ts.isElementAccessExpression(left)) {
          const key = strip(left.argumentExpression);
          if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) {
            if (mayBeFunction(left)) opaqueMembers.add(key.text);
          }
          else if (!checker.isArrayLikeType(checker.getTypeAtLocation(left.expression))) {
            const objectType = checker.getTypeAtLocation(left.expression);
            if (!(objectType.getNumberIndexType() || objectType.getStringIndexType())) opaque = true;
          }
        }
        slots.push([node.right, () => checker.getTypeAtLocation(node.left)]);
      }
      if (isFunctionLike(node) && node.asteriskToken) synthetic.get(ALL_GENERATORS).deps.add(node);
      // A declared function or method used as a value.
      if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && valueUse(node)) {
        const parent = node.parent;
        const called = (ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isTaggedTemplateExpression(parent))
          && (parent.expression ?? parent.tag) === node;
        if (!called && ts.isIdentifier(node)) for (const target of functionTargets(node) ?? []) valueReferenced.add(target);
      }
      if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) assertions.push(node);
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node))
          && node.initializer) slots.push([node.initializer]);
      if (ts.isReturnStatement(node) && node.expression) slots.push([node.expression]);
      if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) slots.push([node.body]);
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments) for (const arg of node.arguments) slots.push([arg]);
      if (ts.isArrayLiteralExpression(node)) for (const element of node.elements) slots.push([element]);
      if (ts.isShorthandPropertyAssignment(node)) slots.push([node.name]);
      if (ts.isYieldExpression(node) && node.expression && !node.asteriskToken) slots.push([node.expression]);
      ts.forEachChild(node, visit);
    };
    for (const file of files) visit(file);
    synthetic.get(ALL_IMPLICIT).deps.add(ALL_GENERATORS);
    for (const [name, list] of members) if (IMPLICIT.has(name)) for (const target of list) synthetic.get(ALL_IMPLICIT).deps.add(target);
    for (const list of accessors.values()) for (const target of list) {
      synthetic.get(ALL_ACCESSORS).deps.add(target);
      synthetic.get(ALL_IMPLICIT).deps.add(target);
    }
    // A value claimed to be an Error that may be something else, kept or passed on.
    for (const node of assertions) {
      if (lying) break;
      if (flows(node) && hides(checker.getTypeAtLocation(node.expression), checker.getTypeAtLocation(node))) lying = true;
    }
    for (const [value, target] of slots) {
      if (lying) break;
      const node = strip(value);
      if (node !== value && !ts.isParenthesizedExpression(value)) continue;
      const contextual = target ? target() : checker.getContextualType(value);
      if (contextual && hides(checker.getTypeAtLocation(node), contextual)) lying = true;
    }
    // A function passed as a value with a parameter typed Error: whatever calls it may pass
    // anything, and the parameter passes that on.
    // (A `throw` of one is classified as anything.)
    const gather = node => {
      if (lying) return;
      if (isFunctionLike(node) && isCallback(node)) {
        for (const param of node.parameters) {
          if (param.type && ts.isIdentifier(param.name) && looseKinds(checker.getTypeAtLocation(param)) & 4
              && references(param, node).some(flows)) lying = true;
        }
      }
      ts.forEachChild(node, gather);
    };
    for (const file of files) gather(file);
    // What a generator's `throw(x)` and host APIs that reject with a given reason can deliver.
    const hostVisit = node => {
      if (ts.isCallExpression(node)) {
        const callee = strip(node.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
        const target = name && ['throw', 'abort', 'emit', 'destroy'].includes(name) && calleeTargets(callee);
        if (target && (target.library || target.unknown)) {
          const [first, second] = node.arguments;
          const reason = name === 'emit' ? second : first;
          const into = synthetic.get(name === 'throw' ? INJECTED : name === 'abort' ? ABORTED : HOST);
          if (name === 'emit' && !(first && (ts.isStringLiteral(first) ? first.text === 'error' : true))) {
            // Another event: its listeners are callbacks.
          } else if (reason) classify(reason, into);
          else if (name === 'throw') into.local |= PRIMITIVE;
        }
      }
      ts.forEachChild(node, hostVisit);
    };
    for (const file of files) hostVisit(file);
  }

  // Whether the value at `node` (a property, a parameter property, an assignment target) may be
  // a function.
  function mayBeFunction(node) {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown
      | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive) || part.getCallSignatures().length > 0
      || part.isIntersection() && part.types.some(item => item.getCallSignatures().length > 0));
  }

  function references(param, fn) {
    const symbol = checker.getSymbolAtLocation(param.name);
    const found = [];
    const visit = node => {
      if (ts.isIdentifier(node) && node !== param.name && checker.getSymbolAtLocation(node) === symbol) found.push(node);
      ts.forEachChild(node, visit);
    };
    if (fn.body) visit(fn.body);
    return found;
  }

  function valueUse(node) {
    const parent = node.parent;
    if (!parent || ts.isTypeNode(parent)) return false;
    if (ts.isIdentifier(node)) {
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
      if (ts.isQualifiedName(parent)) return false;
      if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)
        || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isPropertySignature(parent)
        || ts.isMethodSignature(parent) || ts.isEnumMember(parent)) && parent.name === node) return false;
      if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)
        || ts.isClassLike(parent) || ts.isBindingElement(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent)
        || ts.isEnumDeclaration(parent) || ts.isModuleDeclaration(parent) || ts.isImportClause(parent) || ts.isImportSpecifier(parent)
        || ts.isExportSpecifier(parent) || ts.isNamespaceImport(parent) || ts.isLabeledStatement(parent)
        || ts.isBreakOrContinueStatement(parent) || ts.isTypeParameterDeclaration(parent)) && parent.name === node) return false;
      if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
      if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return false;
    }
    return true;
  }

  function classDeclaration(expression) {
    const node = strip(expression);
    if (ts.isClassExpression(node)) return node;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    for (const decl of declarationsOf(ts.isIdentifier(node) ? node : node.name)) {
      if (ts.isClassLike(decl) && inProgram(decl)) return decl;
      if (isConstVariable(decl) && decl.initializer && ts.isClassExpression(strip(decl.initializer))) return strip(decl.initializer);
    }
    return undefined;
  }

  // The functions a declaration names: a function declaration (each overload with a body) or a
  // `const` holding a function expression.
  function declaredFunctions(decl) {
    if (!inProgram(decl)) return undefined;
    if (ts.isFunctionDeclaration(decl)) return decl.body ? [decl] : undefined;
    if (isConstVariable(decl) && decl.initializer) {
      const value = strip(decl.initializer);
      if (ts.isFunctionExpression(value) || ts.isArrowFunction(value)) return [value];
    }
    return undefined;
  }

  function functionTargets(identifier) {
    const symbol = symbolOf(identifier);
    const decls = symbol?.declarations ?? [];
    if (!decls.length) return undefined;
    const found = [];
    for (const decl of decls) {
      if (ts.isFunctionDeclaration(decl) && !decl.body) continue;
      const targets = declaredFunctions(decl);
      if (!targets) return undefined;
      found.push(...targets);
    }
    return found.length ? found : undefined;
  }

  // The executor of `new Promise(executor)` that declares `param`, and its index there.
  function executorParam(decl) {
    if (!ts.isParameter(decl)) return undefined;
    const fn = decl.parent;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined;
    let site = fn;
    while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
    const call = site.parent;
    if (!call || !ts.isNewExpression(call) || call.arguments?.[0] !== site) return undefined;
    const callee = strip(call.expression);
    if (!ts.isIdentifier(callee) || callee.text !== 'Promise' || !libraryNode(callee)) return undefined;
    return fn.parameters.indexOf(decl);
  }

  function libraryNode(node) {
    const decls = declarationsOf(node);
    return decls.length > 0 && decls.every(decl => isLibraryFile(decl.getSourceFile()));
  }

  // The promise a `.catch(h)` or `.then(f, h)` handler `fn` is attached to, when `fn` is written
  // there and the method is the built-in one.
  function rejectionHandler(fn) {
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined;
    let site = fn;
    while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
    const call = site.parent;
    if (!call || !ts.isCallExpression(call)) return undefined;
    const callee = strip(call.expression);
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const index = call.arguments.indexOf(site);
    if (!(callee.name.text === 'catch' && index === 0 || callee.name.text === 'then' && index === 1)) return undefined;
    if (!libraryNode(callee.name)) return undefined;
    return callee.expression;
  }

  // What the callee of a call names: program functions (`targets`), a host API (`library`), or
  // neither (`unknown`).
  function calleeTargets(callee) {
    callee = strip(callee);
    if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) return { targets: [callee] };
    if (ts.isIdentifier(callee)) {
      const decls = declarationsOf(callee);
      if (!decls.length) return { unknown: true };
      if (decls.every(decl => isLibraryFile(decl.getSourceFile()))) return { library: true };
      const targets = functionTargets(callee);
      return targets ? { targets } : { unknown: true };
    }
    let name;
    let nameNode;
    if (ts.isPropertyAccessExpression(callee)) {
      name = callee.name.text;
      nameNode = callee.name;
    } else if (ts.isElementAccessExpression(callee)) {
      const key = strip(callee.argumentExpression);
      if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) name = key.text;
      else if (ts.isPropertyAccessExpression(key) && ts.isIdentifier(key.expression) && key.expression.text === 'Symbol') {
        name = `[Symbol.${key.name.text}]`;
      }
      nameNode = callee.argumentExpression;
    }
    if (name === undefined) return { unknown: true };
    const decls = declarationsOf(nameNode);
    if (!decls.length) return { unknown: true };
    const library = decls.every(decl => isLibraryFile(decl.getSourceFile()));
    if (library) return { library: true };
    // A method of a program class or object literal: any function the program writes under
    // that name (an override, or an object of another type in its place), unless the name
    // also holds functions the program does not write there.
    const written = decl => inProgram(decl) && (ts.isMethodDeclaration(decl)
      || (ts.isPropertyDeclaration(decl) || ts.isPropertyAssignment(decl)) && decl.initializer && isFunctionLike(strip(decl.initializer)));
    if (!decls.every(decl => isLibraryFile(decl.getSourceFile()) || written(decl)) || opaqueMembers.has(name)) return { unknown: true };
    return { targets: members.get(name) ?? [], library: decls.some(decl => isLibraryFile(decl.getSourceFile())) };
  }

  const promiseKey = expression => {
    if (!promiseKeys.has(expression)) promiseKeys.set(expression, { promise: expression });
    return promiseKeys.get(expression);
  };
  const classKey = decl => {
    if (!classKeys.has(decl)) classKeys.set(decl, { construct: decl });
    return classKeys.get(decl);
  };

  function info(key) {
    let found = infos.get(key) ?? synthetic.get(key);
    if (found) return found;
    found = { local: 0, deps: new Set() };
    infos.set(key, found);
    if (key.promise) provenance(key.promise, found);
    else if (key.result) result(key.result, found);
    else if (key.construct) construction(key.construct, found);
    else if (isFunctionLike(key)) unit(key, found);
    else region(key, found);
    return found;
  }

  // What calling `fn` may throw (or, for an async function, reject with from its own body).
  function unit(fn, acc) {
    for (const param of fn.parameters) if (param.initializer) region(param.initializer, acc);
    region(fn.body, acc);
  }

  // What the promise (or iterator) `fn` returns may reject (or throw) with, beyond what calling
  // it raises: the promises it returns.
  function result(fn, acc) {
    acc.deps.add(fn);
    if (!ts.isBlock(fn.body)) return provenance(fn.body, acc);
    const visit = node => {
      if (isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) provenance(node.expression, acc);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
  }

  // A function that may run, or whose result may be awaited.
  const resultKey = fn => {
    if (!resultKeys.has(fn)) resultKeys.set(fn, { result: fn });
    return resultKeys.get(fn);
  };

  function construction(decl, acc) {
    for (const member of decl.members) {
      if (ts.isConstructorDeclaration(member) && member.body) acc.deps.add(member);
      else if (ts.isPropertyDeclaration(member) && member.initializer && !member.modifiers?.some(m => m.kind === K.StaticKeyword)) {
        region(member.initializer, acc);
      }
    }
    const base = decl.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
    if (base) {
      const target = classDeclaration(base.expression);
      if (target) acc.deps.add(classKey(target));
      else if (!libraryNode(strip(base.expression))) acc.local |= ANYTHING;
    }
  }

  // The members of the class family of `decl` JavaScript calls implicitly.
  function familyImplicit(decl, acc) {
    let root = decl;
    for (;;) {
      const base = root.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      const target = base && classDeclaration(base.expression);
      if (!target) break;
      root = target;
    }
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
      const current = stack.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      for (const member of current.members) {
        const name = memberName(member.name);
        if (name !== undefined && IMPLICIT.has(name) && isFunctionLike(member)) acc.add(member);
        if (name !== undefined && IMPLICIT.has(name) && ts.isPropertyDeclaration(member) && member.initializer) {
          const value = strip(member.initializer);
          if (isFunctionLike(value)) acc.add(value);
        }
      }
      stack.push(...subclasses.get(current) ?? []);
    }
  }

  // The implicitly called members values of `type` may have.
  function implicitOf(type, depth = 0) {
    if (typeDeps.has(type)) return typeDeps.get(type);
    const found = new Set();
    typeDeps.set(type, found);
    const visit = (part, level) => {
      if (level > 3) {
        found.add(ALL_IMPLICIT);
        return;
      }
      if (part.isUnion() || part.isIntersection()) {
        for (const item of part.types) visit(item, level);
        return;
      }
      const flags = part.flags;
      if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive
        | ts.TypeFlags.Index | ts.TypeFlags.IndexedAccess | ts.TypeFlags.Conditional | ts.TypeFlags.Substitution)) {
        found.add(ALL_IMPLICIT);
        return;
      }
      if (!(flags & ts.TypeFlags.Object)) return;
      const symbol = part.getSymbol();
      const decls = symbol?.declarations ?? [];
      // A generator object runs its generator's body.
      if (symbol && ITERATORS.has(symbol.name) && decls.every(decl => isLibraryFile(decl.getSourceFile()))) found.add(ALL_GENERATORS);
      const programDecls = decls.filter(decl => inProgram(decl));
      if (programDecls.length) {
        const cls = programDecls.find(decl => ts.isClassLike(decl));
        if (cls) familyImplicit(cls, found);
        else if (programDecls.every(decl => ts.isObjectLiteralExpression(decl))) {
          for (const literal of programDecls) {
            for (const member of literal.properties) {
              const name = memberName(member.name);
              if (isFunctionLike(member) && (IMPLICIT.has(name) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member))) {
                found.add(member);
              }
            }
          }
        } else if (programDecls.some(decl => ts.isInterfaceDeclaration(decl) || ts.isTypeLiteralNode(decl) || ts.isTypeAliasDeclaration(decl))) {
          found.add(ALL_IMPLICIT);
          return;
        }
      } else if (decls.length && !decls.every(decl => isLibraryFile(decl.getSourceFile()))) {
        found.add(ALL_IMPLICIT);
        return;
      }
      if (part.objectFlags & ts.ObjectFlags.Reference) for (const arg of checker.getTypeArguments(part)) visit(arg, level + 1);
      // Members of object types (records): what they hold may be read and converted.
      if (programDecls.length && !programDecls.some(decl => ts.isClassLike(decl))) {
        for (const property of part.getProperties()) {
          const decl = property.valueDeclaration;
          if (decl) visit(checker.getTypeOfSymbolAtLocation(property, decl), level + 1);
        }
      }
    };
    visit(type, depth);
    return found;
  }

  // Whether values of `type` are (or hold) promises or iterators whose reasons come from
  // elsewhere.
  function carries(type, level = 0) {
    if (level > 3) return true;
    if (type.isUnion() || type.isIntersection()) return type.types.some(part => carries(part, level));
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive
      | ts.TypeFlags.IndexedAccess | ts.TypeFlags.Conditional | ts.TypeFlags.Substitution)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const symbol = type.getSymbol();
    if (symbol && (PROMISES.has(symbol.name) || ITERATORS.has(symbol.name))
      && symbol.declarations?.every(decl => isLibraryFile(decl.getSourceFile()))) return true;
    if (type.getProperty('then') && symbol?.declarations?.some(inProgram)) return true;
    if (type.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(type).some(arg => carries(arg, level + 1))) return true;
    if (symbol?.declarations?.some(decl => inProgram(decl) && !ts.isClassLike(decl))) {
      return type.getProperties().some(property => property.valueDeclaration
        && carries(checker.getTypeOfSymbolAtLocation(property, property.valueDeclaration), level + 1));
    }
    return false;
  }

  // What a thrown or rejected value may be.
  function classify(expression, acc, seen = new Set()) {
    const base = strip(expression);
    if (ts.isIdentifier(base)) {
      const decl = symbolOf(base)?.valueDeclaration;
      if (decl && ts.isVariableDeclaration(decl) && ts.isCatchClause(decl.parent)) {
        acc.deps.add(decl.parent.parent.tryBlock);
        return;
      }
      if (decl && ts.isParameter(decl)) {
        const receiver = decl.parent.parameters[0] === decl && rejectionHandler(decl.parent);
        if (receiver) {
          acc.deps.add(promiseKey(receiver));
          return;
        }
        if (isCallback(decl.parent)) {
          acc.local |= ANYTHING;
          return;
        }
      }
      if (decl && isConstVariable(decl) && decl.initializer && !seen.has(decl)) {
        seen.add(decl);
        classify(decl.initializer, acc, seen);
        return;
      }
    }
    if (ts.isConditionalExpression(base)) {
      classify(base.whenTrue, acc, seen);
      classify(base.whenFalse, acc, seen);
      return;
    }
    if (ts.isBinaryExpression(base) && [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken].includes(base.operatorToken.kind)) {
      classify(base.left, acc, seen);
      classify(base.right, acc, seen);
      return;
    }
    if (ts.isBinaryExpression(base) && base.operatorToken.kind === K.CommaToken) {
      classify(base.right, acc, seen);
      return;
    }
    acc.local |= typeKinds(checker.getTypeAtLocation(base), ts.isNewExpression(base));
  }

  // What the promise (or iterator) `expression` evaluates to may reject (or throw) with.
  function provenance(expression, acc) {
    const node = strip(expression);
    if (!carries(checker.getTypeAtLocation(node)) && !ts.isFunctionExpression(node) && !ts.isArrowFunction(node)) return;
    if (ts.isAwaitExpression(node)) return provenance(node.expression, acc);
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
      acc.deps.add(resultKey(node));
      return;
    }
    if (ts.isConditionalExpression(node)) {
      provenance(node.whenTrue, acc);
      provenance(node.whenFalse, acc);
      return;
    }
    if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.CommaToken]
      .includes(node.operatorToken.kind)) {
      if (node.operatorToken.kind !== K.CommaToken) provenance(node.left, acc);
      provenance(node.right, acc);
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) provenance(ts.isSpreadElement(element) ? element.expression : element, acc);
      return;
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) provenance(property.initializer, acc);
        else if (ts.isShorthandPropertyAssignment(property)) provenance(property.name, acc);
        else if (ts.isSpreadAssignment(property)) provenance(property.expression, acc);
        else if (isFunctionLike(property)) acc.deps.add(resultKey(property));
      }
      return;
    }
    if (ts.isIdentifier(node)) {
      const decl = symbolOf(node)?.valueDeclaration;
      if (decl && isConstVariable(decl) && decl.initializer) {
        acc.deps.add(promiseKey(decl.initializer));
        return;
      }
      const targets = functionTargets(node);
      if (targets) {
        for (const target of targets) acc.deps.add(resultKey(target));
        return;
      }
      acc.local |= ANYTHING;
      return;
    }
    if (ts.isCallExpression(node)) return callProvenance(node, acc);
    if (ts.isNewExpression(node)) {
      const callee = strip(node.expression);
      if (ts.isIdentifier(callee) && callee.text === 'Promise' && libraryNode(callee)) {
        const executor = node.arguments?.[0] && strip(node.arguments[0]);
        if (executor && (ts.isFunctionExpression(executor) || ts.isArrowFunction(executor))) acc.deps.add(executor);
        else acc.local |= ANYTHING;
        return;
      }
      const cls = classDeclaration(callee);
      if (cls) {
        acc.deps.add(classKey(cls));
        familyImplicit(cls, acc.deps);
        return;
      }
      if (libraryNode(callee)) {
        hostCall(node, acc);
        for (const arg of node.arguments ?? []) provenance(arg, acc);
        return;
      }
      acc.local |= ANYTHING;
      return;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const nameNode = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
      const decls = declarationsOf(nameNode);
      if (decls.length && decls.every(decl => isLibraryFile(decl.getSourceFile()))) {
        acc.deps.add(HOST);
        if (signalled(checker.getTypeAtLocation(node.expression))) acc.deps.add(ABORTED);
        return provenance(node.expression, acc);
      }
      acc.local |= ANYTHING;
      return;
    }
    acc.local |= ANYTHING;
  }

  function handlerTargets(handler, acc) {
    if (!handler) return;
    const node = strip(handler);
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) acc.deps.add(resultKey(node));
    else if (ts.isIdentifier(node) && functionTargets(node)) for (const target of functionTargets(node)) acc.deps.add(resultKey(target));
    else if (!(ts.isIdentifier(node) && node.text === 'undefined') && node.kind !== K.NullKeyword) acc.local |= ANYTHING;
  }

  function callProvenance(node, acc) {
    const callee = strip(node.expression);
    if (callee.kind === K.SuperKeyword || callee.kind === K.ImportKeyword) {
      acc.local |= ANYTHING;
      return;
    }
    const { targets, library, unknown } = calleeTargets(callee);
    if (unknown) {
      acc.local |= ANYTHING;
      return;
    }
    for (const target of targets ?? []) acc.deps.add(resultKey(target));
    if (!library) return;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
    const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
    const [first, second] = node.arguments;
    hostCall(node, acc);
    if (receiver && carries(checker.getTypeAtLocation(receiver))) {
      if (name === 'catch') return handlerTargets(first, acc);
      if (name === 'then' && node.arguments.length >= 2) {
        handlerTargets(first, acc);
        handlerTargets(second, acc);
        return;
      }
      if (name === 'then' || name === 'finally') {
        provenance(receiver, acc);
        handlerTargets(first, acc);
        return;
      }
      if (['next', 'return', 'throw'].includes(name)) {
        provenance(receiver, acc);
        if (name === 'throw') {
          if (first) classify(first, acc);
          else acc.local |= PRIMITIVE;
        } else if (first) provenance(first, acc);
        return;
      }
    }
    if (name === 'reject') {
      if (first) classify(first, acc);
      else acc.local |= PRIMITIVE;
      return;
    }
    if (receiver) provenance(receiver, acc);
    for (const arg of node.arguments) provenance(ts.isSpreadElement(arg) ? arg.expression : arg, acc);
  }

  // What running `root` (a body, block or expression) may raise, its nested functions included
  // (they may run while it does).
  function region(root, acc) {
    const visit = node => {
      if (node !== root && isFunctionLike(node)) {
        acc.deps.add(node);
        return;
      }
      // (A `return` adds to the function's result: see `result`.)
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)) return;
      if (ts.isThrowStatement(node)) classify(node.expression, acc);
      if (ts.isTryStatement(node) && node.catchClause) {
        visit(node.catchClause.block);
        if (node.finallyBlock) visit(node.finallyBlock);
        return;
      }
      if (ts.isCallExpression(node)) call(node, acc);
      if (ts.isNewExpression(node)) construct(node, acc);
      if (ts.isTaggedTemplateExpression(node)) {
        const { targets, unknown, library } = calleeTargets(node.tag);
        if (unknown) acc.local |= ANYTHING;
        for (const target of targets ?? []) acc.deps.add(target);
        if (library) acc.deps.add(HOST);
      }
      if (ts.isAwaitExpression(node)) provenance(node.expression, acc);
      // (Iterating a value runs its iterator: the implicit members of its type, below.)
      if (ts.isForOfStatement(node) && node.awaitModifier) provenance(node.expression, acc);
      if (ts.isYieldExpression(node)) {
        if (node.asteriskToken) provenance(node.expression, acc);
        else {
          acc.deps.add(INJECTED);
          // An async generator awaits what it yields.
          if (node.expression) provenance(node.expression, acc);
        }
      }
      if (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent)
          && node.parent.flags & (ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing) && node.initializer) {
        for (const dep of implicitOf(checker.getTypeAtLocation(node.initializer))) acc.deps.add(dep);
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = memberName(node.propertyName ?? node.name);
        for (const target of name === undefined ? [ALL_ACCESSORS] : accessors.get(name) ?? []) acc.deps.add(target);
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) access(node, acc);
      if (ts.isIdentifier(node) && valueUse(node)) identifier(node, acc);
      if (node.kind === K.ThisKeyword || ts.isIdentifier(node) && valueUse(node) || ts.isPropertyAccessExpression(node)
          || ts.isElementAccessExpression(node) || (ts.isCallExpression(node) || ts.isNewExpression(node))
            && !calleeTargets(node.expression).library) {
        for (const dep of implicitOf(checker.getTypeAtLocation(node))) acc.deps.add(dep);
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
  }

  function identifier(node, acc) {
    const parent = node.parent;
    const called = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && strip(parent.expression) === node
      || ts.isTaggedTemplateExpression(parent) && parent.tag === node;
    const decls = declarationsOf(node);
    const decl = decls[0];
    if (!decl || isLibraryFile(decl.getSourceFile())) return;
    if (called) return;
    // A function used as a value may run while the region does (a host calls it back).
    const targets = functionTargets(node);
    if (targets) for (const target of targets) acc.deps.add(target);
    // A promise executor's resolving function kept or passed on settles its promise from
    // wherever it is called. A host given `resolve` resolves with its own values (an event, a
    // timer's nothing), which are not promises; one given `reject` rejects with them.
    const index = executorParam(decl);
    if (index === undefined) return;
    if (index === 0 && (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)
        && (ts.isCallExpression(parent) ? calleeTargets(parent.expression).library : libraryNode(strip(parent.expression)))) return;
    acc.local |= ANYTHING;
  }

  function access(node, acc) {
    let name;
    if (ts.isPropertyAccessExpression(node)) name = node.name.text;
    else {
      const key = strip(node.argumentExpression);
      if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key) || ts.isNumericLiteral(key)) name = key.text;
      else if (ts.isPropertyAccessExpression(key) && ts.isIdentifier(key.expression) && key.expression.text === 'Symbol') {
        name = `[Symbol.${key.name.text}]`;
      } else {
        const object = checker.getTypeAtLocation(node.expression);
        if (!checker.isArrayLikeType(object) && !(object.flags & ts.TypeFlags.StringLike)) acc.deps.add(ALL_ACCESSORS);
        return;
      }
    }
    const list = accessors.get(name);
    if (!list) return;
    // A field or method of a program class, or a host property, is no getter.
    const decls = declarationsOf(ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
    if (decls.length && decls.every(decl => isLibraryFile(decl.getSourceFile()) || inProgram(decl)
      && (ts.isPropertyDeclaration(decl) || ts.isMethodDeclaration(decl) || ts.isParameter(decl)))) return;
    for (const target of list) acc.deps.add(target);
  }

  function call(node, acc) {
    const callee = strip(node.expression);
    if (callee.kind === K.SuperKeyword) {
      let cls = node.parent;
      while (cls && !ts.isClassLike(cls)) cls = cls.parent;
      const base = cls?.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      const target = base && classDeclaration(base.expression);
      if (target) acc.deps.add(classKey(target));
      return;
    }
    if (callee.kind === K.ImportKeyword) {
      acc.local |= ANYTHING;
      return;
    }
    // A promise executor's `resolve(x)` and `reject(x)`.
    if (ts.isIdentifier(callee)) {
      const decl = symbolOf(callee)?.valueDeclaration;
      const index = decl && executorParam(decl);
      if (index === 0) {
        if (node.arguments[0]) provenance(node.arguments[0], acc);
        return;
      }
      if (index === 1) {
        if (node.arguments[0]) classify(node.arguments[0], acc);
        else acc.local |= PRIMITIVE;
        return;
      }
    }
    const { targets, library, unknown } = calleeTargets(callee);
    if (unknown) {
      acc.local |= ANYTHING;
      return;
    }
    for (const target of targets ?? []) acc.deps.add(target);
    if (!library) return;
    // A host API raises Errors, and what the program gives it to reject with.
    hostCall(node, acc);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
    const [first] = node.arguments;
    // `Promise.reject(x)`, and a generator's `throw(x)` (thrown back when it has not started or
    // has finished).
    if (name === 'reject' || name === 'throw') {
      if (first) classify(first, acc);
      else acc.local |= PRIMITIVE;
    }
  }

  // A host call: it may reject with an abort reason when it is given an AbortSignal (or is a
  // method of one).
  function hostCall(node, acc) {
    acc.deps.add(HOST);
    const values = [...node.arguments ?? []];
    const callee = strip(node.expression);
    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) values.push(callee.expression);
    if (values.some(value => signalled(checker.getTypeAtLocation(value)))) acc.deps.add(ABORTED);
  }

  function signalled(type, level = 0) {
    if (type.isUnion() || type.isIntersection()) return type.types.some(part => signalled(part, level));
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    if (['AbortSignal', 'AbortController'].includes(type.getSymbol()?.name)) return true;
    if (level > 1 || type.getCallSignatures().length) return false;
    if (checker.isArrayLikeType(type)) return false;
    return type.getProperties().some(property => property.valueDeclaration
      && signalled(checker.getTypeOfSymbolAtLocation(property, property.valueDeclaration), level + 1));
  }

  function construct(node, acc) {
    const callee = strip(node.expression);
    const cls = classDeclaration(callee);
    if (cls) {
      acc.deps.add(classKey(cls));
      return;
    }
    if (libraryNode(callee)) {
      hostCall(node, acc);
      return;
    }
    acc.local |= ANYTHING;
  }

  function kinds(key) {
    if (memo.has(key)) return memo.get(key);
    const seen = new Set([key]);
    const stack = [key];
    let bits = 0;
    while (stack.length && bits !== ANYTHING) {
      const current = stack.pop();
      const found = info(current);
      bits |= found.local;
      for (const dep of found.deps) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        if (memo.has(dep)) bits |= memo.get(dep);
        else stack.push(dep);
      }
    }
    memo.set(key, bits);
    return bits;
  }

  // The kinds of reasons that can reach the binding declared by `decl`: a catch clause's
  // variable or a rejection handler's first parameter. ANYTHING for any other binding.
  function reaching(decl) {
    if (!decl) return ANYTHING;
    scan();
    if (opaque) return ANYTHING;
    if (ts.isVariableDeclaration(decl) && ts.isCatchClause(decl.parent)) return kinds(decl.parent.parent.tryBlock);
    if (ts.isParameter(decl) && decl.parent.parameters[0] === decl) {
      const receiver = rejectionHandler(decl.parent);
      if (receiver) return kinds(promiseKey(receiver));
    }
    return ANYTHING;
  }

  return { reaching };
}
