// Whole-program static type inference for untyped JavaScript packages.
//
// Every binding, parameter, property and function result of the package is a slot holding a
// set of facts: `number`, `string`, `boolean`, `null`, `undefined`, an instance of one of the
// package's constructor functions (`class:N`), or an array whose elements are another slot
// (`array:S`). Facts come from literals, operators, `new`, the checker's own types where they
// are not `any` (including JSDoc), and the package's declaration file, matched to the JavaScript
// by export name. They flow along assignments, initializers, call arguments, returns, property
// writes and reads, and method calls resolved through the receiver's facts, until nothing
// changes. Slots that must agree (an array's elements, the parameters of a method and its
// overrides) are unified. A slot then has a type when its facts have one TypeScript type the
// compiler supports; otherwise it has a precise failure kind.
import { resolve as resolvePath } from 'node:path';
import ts from 'typescript';
import { argumentReader } from './arguments.mjs';
import { isNodeDeclarationFile } from './host.mjs';
import { isTypedArray, JsFunction, JsObject, TYPED_ARRAY_NAMES } from './js-eval.mjs';
import { jsFail, ownersOf, shuffledBinding, shuffledPrologue, splitVarDeclaration, strip, SymbolMap, usesThis } from './js-model.mjs';

// Inference runs to a fixpoint; a package it cannot settle in this time fails closed, naming the
// function it was walking and where the time went (TSR_INFER_BUDGET_MS overrides the budget;
// TSR_INFER_PROGRESS=1 prints each round to standard error).
const DEFAULT_BUDGET_MS = 300_000;

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
// `false` is the boolean known to be false (the falsy side of `test && value`); a slot holding
// both is `boolean`.
// `false` and `''` are the falsy values of booleans and strings that `a && b` keeps as they are.
const PRIMITIVES = ['number', 'string', 'boolean', 'false', "''"];
const isEmpty = fact => fact === 'null' || fact === 'undefined';
const textFact = fact => fact === 'string' || fact === "''";
// The strings a list of facts can hold, where all of them are known: `texts` on the list, a set.
// A list with a string and no `texts` can hold any string, so whatever builds a list without
// carrying them over (a filter, a spread, an operator) only loses precision.
const TEXT_LIMIT = 64;
const NO_TEXTS = new Set();
const textsOf = list => list.texts ?? (list.some(textFact) ? undefined : NO_TEXTS);
const withTexts = (list, texts) => {
  if (texts && list.some(textFact)) list.texts = texts;
  return list;
};
// The facts of an annotation the package's own code gives (JSDoc `{String}`): the kinds of value,
// not which strings, which are those the values that reach it bring.
const annotated = list => list.some(textFact) ? withTexts([...list], NO_TEXTS) : list;
// The strings of a value that is one of `lists`.
const joinTexts = (...lists) => {
  const sets = lists.map(textsOf);
  return sets.includes(undefined) ? undefined : new Set(sets.flatMap(set => [...set]));
};
// Built-in objects that are values of their declared library type (`lib:Uint8Array`): typed
// arrays and text codecs. Their members' results come from the library declarations.
const INDEXED_LIBRARIES = new Set([...TYPED_ARRAY_NAMES, 'Buffer']);
// Constructors with ordinary instanceof behavior on primitive values.
const INSTANCE_BUILTINS = new Set([...TYPED_ARRAY_NAMES, 'Array', 'ArrayBuffer', 'DataView', 'Blob',
  'Object', 'String', 'Number', 'Boolean', 'Date', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise']);
const LIBRARY_OBJECTS = new Set([...INDEXED_LIBRARIES, 'TextEncoder', 'TextDecoder', 'Date', 'Blob']);
const nodeBufferDeclaration = decl => isNodeDeclarationFile(decl.getSourceFile());
const BUFFER_RESULTS = new Map([
  ['alloc', 'lib:Buffer'], ['from', 'lib:Buffer'], ['concat', 'lib:Buffer'],
  ['byteLength', 'number'], ['isBuffer', 'boolean'], ['isEncoding', 'boolean'],
]);
function libraryObject(program, type) {
  const name = type.symbol?.name;
  if (LIBRARY_OBJECTS.has(name) && !type.getConstructSignatures().length && type.symbol.declarations?.some(
    decl => name === 'Buffer' ? nodeBufferDeclaration(decl) : program.isSourceFileDefaultLibrary(decl.getSourceFile()))) return name;
}

// The consumer and the JavaScript package have different checkers: never match a declaration
// by checker-private ids. Outside packages, a declaration is its file position; in a package, a
// declared signature is keyed by its package, the names of its enclosing declarations and its place
// among same-named overloads, not its file position: a TypeScript caller may resolve another of
// the package's declaration files (`esm/browser.d.ts` under bundler conditions) than the one the
// package is typed from (`lib/node.d.cts`).
export const signatureKey = decl => {
  const file = decl.getSourceFile().fileName.replaceAll('\\', '/');
  const pkg = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(file)?.[1];
  if (!pkg) return file + ':' + decl.pos;
  const names = [];
  for (let node = decl; node && !ts.isSourceFile(node); node = node.parent) {
    const name = ts.isConstructorDeclaration(node) || ts.isConstructSignatureDeclaration(node) ? 'new'
      : ts.isCallSignatureDeclaration(node) ? 'call' : node.name && ts.isIdentifier(node.name) ? node.name.text
      : node.name && ts.isStringLiteral(node.name) ? JSON.stringify(node.name.text) : undefined;
    if (name !== undefined) names.unshift(name);
  }
  const siblings = decl.parent?.members ?? decl.parent?.statements ?? [];
  const same = siblings.filter(other => other.kind === decl.kind && (other.name?.getText?.() ?? '') === (decl.name?.getText?.() ?? ''));
  return pkg + ':' + names.join('.') + '#' + Math.max(0, same.indexOf(decl)) + '/' + (decl.parameters?.length ?? 0);
};

// The names a selected result may use (see `callerArguments`): they mean the same in every module.
const RESULT_NAMES = new Set(['Promise', 'string', 'number', 'boolean', 'null', 'undefined', 'Uint8Array', 'ArrayBuffer', 'ArrayBufferLike', 'Buffer', 'Blob']);

// What nothing was called with yet.
function noCalls() {
  return Object.assign(new Map(), {
    // The names the program uses other than to call them: a method among them may be called with
    // any arguments.
    valueNames: new Set(),
    // Those among them that may name a member of a class of a package: not the program's own
    // members, optional ones included.
    memberNames: new Set(),
    // The calls whose declared result an argument selects (`load<K extends keyof Results>(kind: K):
    // Promise<Results[K]>`), with the type it has there. Inference joins what the calls return.
    selected: [],
    // Functions passed for a callback whose parameters a type parameter types (`on(event: 'data',
    // callback: (chunk: T) => void)` of a `Stream<Uint8Array>`): the parameters, with the type each has.
    selectedParameters: [],
  });
}
const callsOfOne = () => ({ params: new Map(), sites: [], props: new Map(), fns: new Set(), texts: new Map(), propTexts: new Map(), given: new Map(), held: new Map() });
const addTexts = (map, key, texts) => {
  if (texts === undefined) return;
  if (texts === null || map.get(key) === null) map.set(key, null);
  else map.set(key, new Set([...map.get(key) ?? [], ...texts]));
};

// Adds what one module calls (`calls`, left as it is) to what those before it do.
function addCalls(all, calls) {
  for (const list of ['valueNames', 'memberNames']) for (const name of calls[list]) all[list].add(name);
  all.selected.push(...calls.selected);
  all.selectedParameters.push(...calls.selectedParameters);
  for (const [key, one] of calls) {
    if (!all.has(key)) all.set(key, callsOfOne());
    const into = all.get(key);
    into.sites.push(...one.sites);
    for (const [index, fact] of one.params) into.params.set(index, !into.params.has(index) || into.params.get(index) === fact ? fact : undefined);
    for (const [index, names] of one.props) into.props.set(index, new Set([...into.props.get(index) ?? [], ...names]));
    for (const index of one.fns) into.fns.add(index);
    for (const [index, texts] of one.texts) addTexts(into.texts, index, texts);
    for (const [index, properties] of one.propTexts) {
      if (!into.propTexts.has(index)) into.propTexts.set(index, new Map());
      for (const [name, texts] of properties) addTexts(into.propTexts.get(index), name, texts);
    }
    for (const [index, kinds] of one.held) addTexts(into.held, index, kinds);
    for (const [index, given] of one.given) {
      const before = into.given.get(index);
      into.given.set(index, given === null || before === null ? null : Object.fromEntries(Object.entries(given)
        .map(([list, kinds]) => [list, new Set([...before?.[list] ?? [], ...kinds])])));
    }
  }
}

// Whether `calls` lists nothing in the order a checker met the members of a union in, which depends on
// what else it checked.
function inNoOrder(calls) {
  const one = texts => !texts || texts.size < 2;
  return ![...calls.selected, ...calls.selectedParameters].some(({ text }) => text.includes('|'))
    && [...calls.values()].every(({ texts, propTexts, given, held }) => [...texts.values(), ...held.values()].every(one)
      && [...propTexts.values()].every(properties => [...properties.values()].every(one))
      && [...given.values()].every(kinds => !kinds || Object.values(kinds).every(list => [...list].filter(kind => kind.startsWith('lib:')).length < 2)));
}

// `remembered`, if given, keeps what each module calls for the next program it is part of.
export function callerArguments(program, sources, remembered) {
  const checker = program.getTypeChecker();
  let calls;
  const kind = type => {
    if (type.flags & F.NumberLike) return 'number';
    if (type.flags & F.StringLike) return 'string';
    if (type.flags & F.BooleanLike) return 'boolean';
    if (checker.isArrayType(type)) return 'array';
    const library = libraryObject(program, type);
    if (library) return 'lib:' + library;
  };
  function argumentKind(param, arg) {
    const declared = checker.getTypeAtLocation(param);
    if (!declared.isUnion()) return;
    const argument = checker.getTypeAtLocation(arg);
    if (argument.flags & (F.Any | F.Unknown | F.Never)) return;
    // Match against the declaration in the consumer's checker. This also
    // handles a subtype such as Node's Buffer passed for a Uint8Array.
    const matches = declared.types.filter(part => checker.isTypeAssignableTo(argument, part));
    if (matches.length === 1) return kind(matches[0]);
  }
  // What the program's calls pass for a parameter declared with a type parameter, by the types of
  // the arguments: kinds, `[kind]` of array elements and promised kinds. null: not known.
  function givenKinds(type, into = { kinds: new Set(), elements: new Set(), promised: new Set() }, list = into.kinds) {
    for (const part of type.isUnion() ? type.types : [type]) {
      if (part.flags & F.Undefined) list.add('undefined');
      else if (part.flags & F.Null) list.add('null');
      else if (list === into.kinds && checker.isArrayType(part)) {
        into.kinds.add('array');
        if (!givenKinds(checker.getTypeArguments(part)[0], into, into.elements)) return null;
      } else if (list === into.kinds && part.symbol?.name === 'Promise' && checker.getTypeArguments(part).length === 1) {
        into.kinds.add('promise');
        if (!givenKinds(checker.getTypeArguments(part)[0], into, into.promised)) return null;
      } else {
        const known = kind(part);
        if (!known || known === 'array') return null;
        list.add(known);
      }
    }
    return into;
  }
  // An object type of a string index signature and no other members.
  const valuesOf = type => checker.getIndexInfosOfType(type).find(info => info.keyType.flags & F.String)?.type;
  const isDictionary = type => Boolean(valuesOf(type)) && !checker.getPropertiesOfType(type).length;
  // The kinds of the values an object passed for a dictionary holds, null where they are not known.
  function heldKinds(type) {
    const index = valuesOf(type);
    const values = [...index ? [index] : [], ...checker.getPropertiesOfType(type).map(property => checker.getTypeOfSymbol(property))];
    const kinds = values.flatMap(value => value.isUnion() ? value.types : [value]).map(kind);
    return kinds.every(item => item && item !== 'array') ? new Set(kinds) : null;
  }
  // The strings an argument (or its property `key`) can be, by its type: a set, null for any
  // string, undefined for no string.
  function argumentTexts(node, key) {
    let type = checker.getTypeAtLocation(node);
    if (key !== undefined) {
      const property = checker.getPropertyOfType(type, key);
      if (!property) return undefined;
      type = checker.getTypeOfSymbolAtLocation(property, node);
    }
    const parts = (type.isUnion() ? type.types : [type]).filter(part => part.flags & (F.StringLike | F.Any | F.Unknown | F.TypeParameter));
    if (!parts.length) return undefined;
    return parts.every(part => part.isStringLiteral()) ? new Set(parts.map(part => part.value)) : null;
  }
  function selectedResult(node, decl) {
    if (!decl.typeParameters?.length || !decl.type || !ts.isCallExpression(node)) return;
    let indexed = false;
    (function scan(type) {
      if (ts.isIndexedAccessTypeNode(type) || ts.isConditionalTypeNode(type)) indexed = true;
      else ts.forEachChild(type, scan);
    })(decl.type);
    if (!indexed) return;
    const text = checker.typeToString(ts.isOptionalChain(node) ? checker.getNonNullableType(checker.getTypeAtLocation(node)) : checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
    if (/^Promise<.*>$/u.test(text) && text.match(/[\w$]+/gu).every(word => RESULT_NAMES.has(word))) calls.selected.push({ node, decl, text });
  }
  function selectedParameters(node, decl) {
    const signature = checker.getResolvedSignature(node);
    if (!ts.isCallExpression(node) || !signature || node.arguments.some(ts.isSpreadElement)) return;
    decl.parameters.forEach((parameter, index) => {
      const arg = node.arguments[index];
      if (!arg || !parameter.type || parameter.dotDotDotToken || !signature.parameters[index]) return;
      const callback = type => checker.getNonNullableType(type).getCallSignatures();
      const [generic, ...more] = callback(checker.getTypeAtLocation(parameter));
      const [given] = callback(checker.getTypeOfSymbolAtLocation(signature.parameters[index], node));
      if (!generic || more.length || !given) return;
      generic.parameters.forEach((item, at) => {
        const declared = checker.getTypeOfSymbol(item);
        // (What a package's code catches and passes on is `unknown` there.)
        const error = declared.symbol?.name === 'Error' && declared.symbol.declarations?.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
        if (!error && !(declared.flags & F.TypeParameter) || !given.parameters[at]) return;
        const text = checker.typeToString(checker.getTypeOfSymbolAtLocation(given.parameters[at], node), node, ts.TypeFormatFlags.NoTruncation);
        if (error || text.match(/[\w$]+/gu)?.every(word => RESULT_NAMES.has(word))) {
          calls.selectedParameters.push({ arg, index: at, count: given.parameters.length, text, error, decl, void: Boolean(given.getReturnType().flags & F.Void) });
        }
      });
    });
  }
  // A variable, parameter or function that happens to share a method's name.
  function namesVariable(node) {
    const { parent } = node;
    if (!ts.isIdentifier(node)) return false;
    if ((ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name === node) return true;
    if (!ts.isExpression(node) || ts.isPropertyAccessExpression(parent) && parent.name === node
        || ts.isObjectLiteralElement(parent) && parent.name === node || ts.isBindingElement(parent) && parent.initializer !== node) return false;
    return Boolean(checker.getSymbolAtLocation(node)?.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Function));
  }
  // The name of a member the program declares, or a read of a member that is not a package's. (An
  // object of the package given where such a member is required is checked against its own type
  // again; an optional member may be missing there without an error.)
  function namesOwnMember(node, optional = false) {
    const { parent } = node;
    if (ts.isLiteralTypeNode(parent)) return true;
    if ((ts.isPropertySignature(parent) || ts.isMethodSignature(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)
        || ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isEnumMember(parent)) && parent.name === node) return optional || !parent.questionToken;
    // `const { name } = row`: the member it reads.
    if (ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node && ts.isObjectBindingPattern(parent.parent) && !parent.dotDotDotToken) {
      return ownMember(checker.getPropertyOfType(checker.getTypeAtLocation(parent.parent), node.text), optional);
    }
    if (!ts.isPropertyAccessExpression(parent) || parent.name !== node) return false;
    return ownMember(checker.getSymbolAtLocation(node), optional);
  }
  function ownMember(symbol, optional) {
    const declarations = symbol?.declarations;
    return Boolean(declarations?.length) && declarations.every(decl => (!decl.getSourceFile().isDeclarationFile
      || program.isSourceFileDefaultLibrary(decl.getSourceFile())) && (optional || !decl.questionToken));
  }
  // A name no method can be called through: the declaration of an optional member (its reads are
  // looked at themselves), what `typeof x.name` tests, and a key read from a dictionary of data.
  function neverCalls(node) {
    const { parent } = node;
    if ((ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) return true;
    let read = ts.isPropertyAccessExpression(parent) && parent.name === node || ts.isElementAccessExpression(parent) && parent.argumentExpression === node
      ? parent : undefined;
    if (!read) return false;
    if (ts.isElementAccessExpression(read) && !checker.getSymbolAtLocation(node)) {
      const type = checker.getTypeAtLocation(read);
      const parts = type.isUnion() ? type.types : [type];
      if (parts.every(part => part.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.Undefined | F.Null))) return true;
    }
    while (ts.isParenthesizedExpression(read.parent)) read = read.parent;
    return ts.isTypeOfExpression(read.parent);
  }
  const packageDeclares = decl => Boolean(decl?.getSourceFile().isDeclarationFile) && !program.isSourceFileDefaultLibrary(decl.getSourceFile());
  // (A method of JavaScript's own types, such as `Map` and `Array`, which no such object is.)
  const builtinDeclares = decl => Boolean(decl) && program.isSourceFileDefaultLibrary(decl.getSourceFile())
    && !/^lib\.(?:dom|webworker)/u.test(decl.getSourceFile().fileName.split(/[\\/]/u).pop());
  // Whether `name` is a member of an object of the program's own type, `REASONS[reason]` with
  // `const REASONS: Record<Reason, string>` included (whose members have no declaration).
  function keyOfOwn(object, name) {
    const type = checker.getTypeAtLocation(object);
    if (!(type.flags & F.Object) || type.getConstructSignatures().length) return false;
    const symbol = checker.getPropertyOfType(type, name);
    return Boolean(symbol) && (ownMember(symbol, true) || !symbol.declarations?.length && !checker.getIndexInfosOfType(type).length);
  }
  // The expressions a node reads a member by the name of: `x[key]`, `key in x`, `{ [key]: x }`, and what
  // is given to a function of `Object` or `Reflect` or beside a class (`pick(Store, key)`).
  function keysAt(node) {
    if (ts.isElementAccessExpression(node)) return [node.argumentExpression];
    if (ts.isComputedPropertyName(node)) return [node.expression];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InKeyword) return [node.left];
    if (!ts.isCallExpression(node)) return [];
    const callee = strip(node.expression);
    const asks = ts.isPropertyAccessExpression(callee) && (ts.isIdentifier(callee.expression) && ['Object', 'Reflect'].includes(callee.expression.text)
      || ['hasOwnProperty', 'propertyIsEnumerable', 'call', 'apply'].includes(callee.name.text));
    return asks || node.arguments.some(argument => checker.getTypeAtLocation(argument).getConstructSignatures().length) ? node.arguments : [];
  }
  function visit(node) {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
        && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent) && !namesVariable(node)) {
      if (ts.isIdentifier(node) && !namesOwnMember(node) && !neverCalls(node)) calls.valueNames.add(node.text);
      if (ts.isIdentifier(node) && !namesOwnMember(node, true)) calls.memberNames.add(node.text);
    }
    // (A string names a member where it is a key, not in a list or a comparison of the program's.)
    for (const key of keysAt(node)) {
      const type = checker.getTypeAtLocation(key);
      for (const part of type.isUnion() ? type.types : [type]) {
        if (part.isStringLiteral() && !(ts.isElementAccessExpression(node) && keyOfOwn(node.expression, part.value))) calls.memberNames.add(part.value);
      }
    }
    // (`x[key]`: the names its type lists. Lowering refuses to call a method by a key that is only
    // known when the program runs, so another string the program has names no method.)
    if (ts.isElementAccessExpression(node) && !(ts.isStringLiteralLike(node.argumentExpression) && neverCalls(node.argumentExpression))) {
      const key = checker.getTypeAtLocation(node.argumentExpression);
      for (const part of key.isUnion() ? key.types : [key]) if (part.isStringLiteral()) calls.valueNames.add(part.value);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const decl = checker.getResolvedSignature(node)?.declaration;
      // A method called through another type than the package's (lib.dom's `Element` for xmldom's,
      // an interface of the program): an object of the package may be behind it.
      const callee = strip(node.expression);
      if (ts.isPropertyAccessExpression(callee) && !packageDeclares(decl) && !builtinDeclares(decl)) calls.valueNames.add(callee.name.text);
      if (decl?.getSourceFile().isDeclarationFile && !program.isSourceFileDefaultLibrary(decl.getSourceFile())) {
        const key = signatureKey(decl);
        if (!calls.has(key)) calls.set(key, callsOfOne());
        const { params, sites, props, fns, texts, propTexts, given, held } = calls.get(key);
        selectedResult(node, decl);
        selectedParameters(node, decl);
        const args = node.arguments ?? [];
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && !args.some(ts.isSpreadElement)) sites.push({ name: node.expression.name, count: args.length });
        let spread = false;
        decl.parameters.filter(param => !ts.isIdentifier(param.name) || param.name.text !== 'this').forEach((param, index) => {
          const arg = args[index];
          if (arg && ts.isSpreadElement(arg)) spread = true;
          if (spread || param.dotDotDotToken) {
            texts.set(index, null);
            given.set(index, null);
          } else if (arg) {
            if (given.get(index) !== null) given.set(index, givenKinds(checker.getTypeAtLocation(arg), given.get(index)));
            addTexts(texts, index, argumentTexts(arg));
            if (isDictionary(checker.getTypeAtLocation(param))) addTexts(held, index, heldKinds(checker.getTypeAtLocation(arg)));
            // Its string properties, by the name and the type the argument gives them.
            const type = checker.getNonNullableType(checker.getTypeAtLocation(arg));
            if (type.flags & F.Object && !checker.isArrayType(type)) {
              if (!propTexts.has(index)) propTexts.set(index, new Map());
              for (const property of checker.getPropertiesOfType(type)) addTexts(propTexts.get(index), property.name, argumentTexts(arg, property.name));
            }
          }
          if (arg && !spread && ts.isObjectLiteralExpression(strip(arg))) {
            if (!props.has(index)) props.set(index, new Set());
            const names = props.get(index);
            for (const prop of strip(arg).properties) {
              if ((ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop))
                  && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
                names.add(prop.name.text);
              }
            }
          }
          // A function passed for a parameter: its declared callback type seeds the parameter.
          if (arg && !spread && !param.dotDotDotToken && checker.getTypeAtLocation(arg).getCallSignatures().length) fns.add(index);
          const fact = arg && !spread && !param.dotDotDotToken ? argumentKind(param, arg) : undefined;
          if (!params.has(index)) params.set(index, fact);
          else if (params.get(index) !== fact) params.set(index, undefined);
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  const all = noCalls();
  for (const file of sources) {
    const source = program.getSourceFile(file);
    if (!source) return undefined;
    // (Calls are given by their nodes, which are those of one parse of the file.)
    const kept = remembered?.get(source);
    calls = kept?.source === source ? kept.calls : undefined;
    if (!calls) {
      calls = noCalls();
      visit(source);
      if (inNoOrder(calls)) remembered?.set(source, { source, calls });
    }
    addCalls(all, calls);
  }
  return all;
}

class SlotError extends Error {}


// `Object.create(null)` with the global `Object`.
export function isObjectCreateNull(node) {
  return isObjectCreate(node) && strip(node.arguments[0]).kind === ts.SyntaxKind.NullKeyword;
}
// `Object.create(proto)` with the global `Object` and one argument.
export function isObjectCreate(node) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || ts.isSpreadElement(node.arguments[0])) return false;
  const callee = strip(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'create') return false;
  const base = strip(callee.expression);
  if (!ts.isIdentifier(base) || base.text !== 'Object') return false;
  // Not a local named Object.
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (scope.locals?.has('Object')) return false;
  }
  return true;
}

// The method name of `Array.prototype.m.call(list, ...)` with the global `Array`.
export function arrayPrototypeCall(node, alias) {
  if (!ts.isCallExpression(node) || !node.arguments.length) return undefined;
  const callee = strip(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'call') return undefined;
  const method = strip(callee.expression);
  if (!ts.isPropertyAccessExpression(method)) return undefined;
  // `alias` maps a reference standing for a built-in path (a defaulted parameter) to the path.
  const proto = (alias && alias(method.expression)) ?? strip(method.expression);
  if (!ts.isPropertyAccessExpression(proto) || proto.name.text !== 'prototype') return undefined;
  const base = strip(proto.expression);
  if (!ts.isIdentifier(base) || base.text !== 'Array') return undefined;
  for (let scope = node.parent; scope; scope = scope.parent) if (scope.locals?.has('Array')) return undefined;
  return method.name.text;
}

const isFunctionNode = node => ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

// The package model is complete by the time inference starts. Reuse answers
// about its syntax and bindings across passes, never inferred facts or call
// targets, which can change on every pass and across specializations.
function byNode(lookup) {
  const cache = new WeakMap();
  return node => {
    if (!cache.has(node)) cache.set(node, lookup(node));
    return cache.get(node);
  };
}

export function inferTypes(model, { seeds, imported, recordClasses = new Map(), assignedVars = new Set(), neverReturning = new Set(), taggedMethods,
  inferredResults = new Set(), annotatedResults = new Set(), emptied = new Set() } = {}) {
  const { checker, classes } = model;
  // Methods nothing can call (see js-liveness): their code and declarations are no evidence.
  const unused = seeds?.unused ?? new Set();
  const symbolAt = byNode(node => checker.getSymbolAtLocation(node));
  const valueAt = byNode(model.valueAt);
  const owners = ownersOf(model);
  const classByOrder = new Map([...classes.values()].map(info => [info.order, info]));

  // ---- Slots with union-find ----
  let nextSlot = 0;
  const parent = [];
  const facts = [];
  const labels = [];
  const slotOf = new Map();
  // The slots of each declaration, in every copy of its function (`sym:<node>` and `sym:<node>@<copy>`).
  const symbolSlots = new Map();
  function slot(key, label) {
    let id = slotOf.get(key);
    if (id === undefined) {
      id = nextSlot++;
      parent[id] = id;
      facts[id] = new Set();
      labels[id] = label;
      slotOf.set(key, id);
      const symbol = /^sym:\d+(?=@|$)/u.exec(key)?.[0];
      if (symbol) symbolSlots.set(symbol, [...symbolSlots.get(symbol) ?? [], id]);
    }
    return id;
  }
  function find(id) {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  }
  let changed = false;
  function unify(a, b) {
    a = find(a);
    b = find(b);
    if (a === b) return;
    const stored = storesUndefined.has(a) || storesUndefined.has(b);
    parent[b] = a;
    changed = true;
    mergeRecords(a, b);
    mergeTuples(a, b);
    addAbsent(a, withTexts([...facts[b]], slotTexts.get(b)));
    if (stored) storesUndefined.add(find(a));
  }
  // Slots that may hold a stored `undefined`, as opposed to only the `undefined` of a record
  // field some records lack (`addAbsent`): a dictionary made of records of different shapes
  // stores no `undefined` for the keys a record lacks, they are absent.
  const storesUndefined = new Set();
  let absentOnly = false;
  function addAbsent(id, list) {
    const before = absentOnly;
    absentOnly = true;
    try {
      add(id, list);
    } finally {
      absentOnly = before;
    }
  }
  // ---- Tuples: arrays read by position ----
  // The element slot of arrays made by literals without spreads has a slot per position. While
  // every use reads a constant index inside the literals (or `length`), the arrays are tuples:
  // each position keeps its own facts. Any other use (a computed index, a write, a method,
  // iteration, an array of another origin flowing in) makes them plain arrays.
  const tuples = new Map();
  const brokenTuples = new Set();
  const tupleLiterals = new Set();
  function breakTuple(element) {
    element = find(element);
    if (tuples.has(element) && !brokenTuples.has(element)) {
      brokenTuples.add(element);
      changed = true;
    }
  }
  function mergeTuples(a, b) {
    const into = tuples.get(a);
    const from = tuples.get(b);
    tuples.delete(b);
    if (brokenTuples.has(b)) brokenTuples.add(a);
    if (!into && !from) return;
    if (!into || !from || into.length !== from.length) {
      if (from && !into) tuples.set(a, from);
      brokenTuples.add(a);
      return;
    }
    into.forEach((position, index) => unify(position, from[index]));
  }
  // A tuple's position slots, or undefined.
  const tupleOf = element => {
    element = find(element);
    return tuples.has(element) && !brokenTuples.has(element) ? tuples.get(element) : undefined;
  };
  // Fact kinds whose payload is a slot: an array's elements, a record's root.
  const SLOTTED = ['array:', 'record:', 'promise:'];
  function canonicalFact(fact) {
    const prefix = SLOTTED.find(kind => fact.startsWith(kind));
    return prefix ? prefix + find(Number(fact.slice(prefix.length))) : fact;
  }
  // The strings each slot can hold: a set, or null for any string.
  const slotTexts = new Map();
  function addTexts(target, texts) {
    if (TRACE && !texts && slotTexts.get(target) !== null && TRACE.test(labels[target] ?? '')) {
      console.error(`trace ${labels[target]}#${target} holds any string at ${tracing ? where(tracing) : '?'}`);
    }
    const known = slotTexts.get(target);
    if (known === null) return;
    if (!texts || known && known.size + texts.size > TEXT_LIMIT && new Set([...known, ...texts]).size > TEXT_LIMIT) {
      slotTexts.set(target, null);
      changed = true;
      return;
    }
    if (!known) {
      slotTexts.set(target, new Set(texts));
      changed = true;
      return;
    }
    for (const text of texts) {
      if (known.has(text)) continue;
      known.add(text);
      changed = true;
    }
  }
  function add(id, list) {
    const target = find(id);
    const set = facts[target];
    if (list.some(textFact)) addTexts(target, textsOf(list));
    if (!absentOnly && list.includes('undefined')) storesUndefined.add(target);
    for (let fact of list) {
      fact = canonicalFact(fact);
      if (set.has(fact) || fact === 'false' && set.has('boolean') || fact === "''" && set.has('string')) continue;
      if (fact === 'boolean') set.delete('false');
      if (fact === 'string') set.delete("''");
      // A slot holds one array type and one record type: two flowing arrays share their
      // elements, two flowing records share their fields.
      // A slot holds one function type: two flowing functions share parameters and result. The
      // one with more parameters stands for both (a function may ignore trailing arguments).
      if (fact.startsWith('fn:')) {
        const other = [...facts[find(id)]].find(existing => existing.startsWith('fn:'));
        if (other) {
          const [a, b] = [fnRef(other), fnRef(fact)];
          unifyFunctions(a, b);
          if (b.node.parameters.length > a.node.parameters.length) {
            facts[find(id)].delete(other);
            facts[find(id)].add(fact);
            changed = true;
          }
          continue;
        }
      }
      const prefix = SLOTTED.find(kind => fact.startsWith(kind));
      if (prefix) {
        const other = [...facts[find(id)]].map(canonicalFact).find(existing => existing.startsWith(prefix));
        if (other && other !== fact) {
          unify(Number(other.slice(prefix.length)), Number(fact.slice(prefix.length)));
          continue;
        }
      }
      facts[find(id)].add(fact);
      changed = true;
      if (TRACE && TRACE.test(labels[find(id)] ?? '')) {
        console.error(`trace ${labels[find(id)]}#${find(id)} += ${fact} at ${tracing ? where(tracing) : "?"}` + (process.env.TSR_STACK ? new Error().stack.split("\n").slice(2, 7).join(" ") : ""));
      }
    }
  }
  // Debugging: TSR_TRACE=<regexp of slot labels> prints where facts enter matching slots.
  const TRACE = process.env.TSR_TRACE ? new RegExp(process.env.TSR_TRACE, 'u') : undefined;
  let tracing;

  // ---- Function values ----
  // A function value is `fn:<node>` plus the variant suffix of the copy it was created in.
  const fnNodes = new Map();
  function fnFact(node, s = '') {
    const id = nodeId(node);
    fnNodes.set(id, node);
    return 'fn:' + id + s;
  }
  const fnRef = fact => {
    const [id, ...rest] = fact.slice(3).split('@');
    return { node: fnNodes.get(Number(id)), s: rest.length ? '@' + rest.join('@') : '' };
  };
  const unifiedFunctions = new Set();
  // A shared signature keeps one representative, but the shorter functions
  // can still observe every supplied position through their arguments object.
  const callbackGroups = new Map();
  function callbackGroup(fn, s) {
    const key = nodeId(fn) + s;
    if (!callbackGroups.has(key)) callbackGroups.set(key, {
      keys: new Set([key]), counts: new Set(), positions: [], reads: false,
      needsReceiver: ts.isFunctionExpression(fn) && usesThis(fn),
      // (A callback the declarations type without `this` cannot use it: TypeScript gives it none.)
      explicitReceiver: ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)
        || ts.isFunctionTypeNode(fn) && !fn.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === 'this'),
    });
    return callbackGroups.get(key);
  }
  function mergeCallbacks(a, b) {
    const left = callbackGroup(a.node, a.s), right = callbackGroup(b.node, b.s);
    if (left === right) return;
    for (const key of right.keys) {
      left.keys.add(key);
      callbackGroups.set(key, left);
    }
    for (const count of right.counts) left.counts.add(count);
    left.reads ||= right.reads;
    left.needsReceiver ||= right.needsReceiver;
    left.explicitReceiver &&= right.explicitReceiver;
    if (right.receiver !== undefined) {
      if (left.receiver === undefined) left.receiver = right.receiver;
      else unify(left.receiver, right.receiver);
    }
    right.positions.forEach((id, i) => {
      if (left.positions[i] === undefined) left.positions[i] = id;
      else unify(left.positions[i], id);
    });
    changed = true;
  }
  // All alternatives sharing a callback signature use the same receiver
  // position. It never contributes to arguments.length or indexed arguments.
  const callbackCalls = new Map();
  const callbackReceiver = (fn, s) => callbackGroups.get(nodeId(fn) + s)?.receiver;
  function callbackPosition(fn, s, index) {
    const group = callbackGroup(fn, s);
    return group.positions[index] ??= slot('callback:' + nodeId(fn) + s + ':' + index, 'callback argument');
  }
  function callbackWidth(fn, s) {
    const group = callbackGroups.get(nodeId(fn) + s);
    if (!group?.reads || group.counts.size !== 1) return;
    const [count] = group.counts;
    if (count >= fn.parameters.length) return count;
  }
  function readOnlyPosition(access) {
    let target = access;
    while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
    const use = target.parent;
    return !ts.isAssignmentTarget(target) && !ts.isDeleteExpression(use)
      && !(ts.isCallExpression(use) && use.expression === target)
      && !(ts.isTaggedTemplateExpression(use) && use.tag === target);
  }
  function unnamedPosition(node) {
    if (!ts.isElementAccessExpression(node) || !ts.isIdentifier(node.expression)
        || node.expression.text !== 'arguments' || checker.getSymbolAtLocation(node.expression)?.valueDeclaration
        || !ts.isNumericLiteral(node.argumentExpression)) return;
    const fn = ts.findAncestor(node, n => isFunctionNode(n) && !ts.isArrowFunction(n));
    const index = Number(node.argumentExpression.text);
    if (!fn || !ts.isFunctionExpression(fn) || !Number.isSafeInteger(index) || index < fn.parameters.length
        || fn.parameters.some(p => p.dotDotDotToken || p.initializer) || !readOnlyPosition(node)) return;
    return { fn, index };
  }
  // Passing arguments to a helper that only reads length, fixed positions or
  // applies it cannot expose its identity, prototype or parameter aliasing.
  const argumentLists = new WeakMap();
  function readsArguments(fn) {
    function visit(node) {
      if (ts.isIdentifier(node) && node.text === 'arguments') return true;
      if (node === fn || !isFunctionNode(node) || ts.isArrowFunction(node)) return ts.forEachChild(node, visit);
    }
    return !!visit(fn);
  }
  function listSource(node) {
    node = strip(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.BarBarToken
        && ts.isArrayLiteralExpression(node.right) && !node.right.elements.length) return strip(node.left);
    return node;
  }
  function listConsumer(parameter) {
    if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || !parameter.parent.body) return false;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    function escapes(child) {
      if (ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === symbol) {
        const parent = child.parent;
        if (parent.expression === child && (ts.isPropertyAccessExpression(parent) && parent.name.text === 'length'
            || ts.isElementAccessExpression(parent) && ts.isNumericLiteral(parent.argumentExpression))) {
          return !readOnlyPosition(parent);
        }
        const call = ts.isBinaryExpression(parent) ? parent.parent : parent;
        return !(ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
          && call.expression.name.text === 'apply' && call.arguments.length === 2 && listSource(call.arguments[1]) === child);
      }
      return ts.forEachChild(child, escapes);
    }
    return !escapes(parameter.parent.body);
  }
  function argumentList(node) {
    if (node.text !== 'arguments' || !ts.isCallExpression(node.parent)) return;
    if (argumentLists.has(node)) return argumentLists.get(node);
    const fn = ts.findAncestor(node, n => isFunctionNode(n) && !ts.isArrowFunction(n));
    const call = node.parent;
    const callee = strip(call.expression);
    const target = (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && functionAt(callee);
    const index = call.arguments.indexOf(node);
    const match = fn && ts.isFunctionExpression(fn) && !fn.parameters.length && !symbolAt(node)?.valueDeclaration
      && target && !call.arguments.some(ts.isSpreadElement) && listConsumer(target.parameters[index]) ? fn : undefined;
    argumentLists.set(node, match);
    return match;
  }
  function listFacts(node, fn, s) {
    const group = callbackGroup(fn, s);
    group.reads = true;
    const width = callbackWidth(fn, s);
    if (!width) return [];
    const id = elementSlot(node, s);
    if (!tuples.has(find(id))) tuples.set(find(id), group.positions.slice(0, width));
    for (const position of group.positions.slice(0, width)) add(id, read(position));
    return ['array:' + find(id)];
  }
  function unifyFunctions(a, b) {
    const ka = nodeId(a.node) + a.s;
    const kb = nodeId(b.node) + b.s;
    if (ka === kb) return;
    const key = ka < kb ? `${ka}:${kb}` : `${kb}:${ka}`;
    if (unifiedFunctions.has(key)) return;
    unifiedFunctions.add(key);
    mergeCallbacks(a, b);
    unify(returnSlot(a.node, a.s), returnSlot(b.node, b.s));
    a.node.parameters.forEach((parameter, index) => {
      if (b.node.parameters[index]) unify(paramSlot(parameter, a.s), paramSlot(b.node.parameters[index], b.s));
    });
  }
  const functionsOf = list => list.filter(fact => fact.startsWith('fn:')).map(fnRef);

  // ---- Records: plain objects ----
  // A record root slot has a table of field slots. Records flowing into one slot merge: a field
  // missing from one of them is optional and may read `undefined`. A record read or written
  // with computed string keys is a dictionary: one value slot for every key.
  const records = new Map();
  function recordInfo(root) {
    root = find(root);
    if (!records.has(root)) records.set(root, { fields: new Map(), optional: new Set(), dict: undefined, origins: new Set() });
    return records.get(root);
  }
  function mergeRecords(a, b) {
    const from = records.get(b);
    if (!from) return;
    records.delete(b);
    const into = records.get(a);
    if (!into) {
      records.set(a, from);
      return;
    }
    for (const [key, field] of from.fields) {
      if (into.fields.has(key)) unify(into.fields.get(key), field);
      else {
        into.fields.set(key, field);
        into.optional.add(key);
        addAbsent(field, ['undefined']);
      }
    }
    for (const [key, field] of into.fields) {
      if (!from.fields.has(key)) {
        into.optional.add(key);
        addAbsent(field, ['undefined']);
      }
    }
    for (const key of from.optional) into.optional.add(key);
    for (const origin of from.origins) into.origins.add(origin);
    for (const node of from.errors ?? []) (into.errors ??= new Set()).add(node);
    if (from.dict !== undefined) makeDictionary(a, from.dict);
    if (into.dict !== undefined) makeDictionary(a);
  }
  function makeDictionary(root, other) {
    const info = recordInfo(root);
    if (info.dict === undefined) {
      info.dict = slot('dict:' + find(root), 'value');
      changed = true;
    }
    if (other !== undefined) unify(info.dict, other);
    for (const field of info.fields.values()) unify(info.dict, field);
    return info.dict;
  }
  // `{ ...(value || {}) }`, whose value can be a plain object: the default adds no property.
  const needlessDefaults = new Map();
  function spreadFacts(property, context) {
    const facts = typeOf(property.expression, context);
    const choice = strip(property.expression);
    if (!ts.isBinaryExpression(choice) || ![K.BarBarToken, K.QuestionQuestionToken].includes(choice.operatorToken.kind)) return facts;
    const other = strip(choice.right);
    if (!ts.isObjectLiteralExpression(other) || other.properties.length) return facts;
    const value = typeOf(choice.left, context);
    const needless = recordsOf(value).length > 0 && value.every(fact => fact.startsWith('record:') || isEmpty(fact));
    needlessDefaults.set(nodeId(property) + sfx(property, context), needless);
    return needless ? value : facts;
  }
  // `{ ...value }`: the literal `root` gets the properties of the plain objects that the value may be.
  // Whether it is only such objects (or nothing at all).
  function spreadRecord(root, property, facts, s) {
    if (facts.some(fact => !/^(?:record:|undefined$|null$)/u.test(fact))) return false;
    const missing = facts.some(fact => !fact.startsWith('record:'));
    for (const source of recordsOf(facts)) {
      if (find(source) === find(root)) continue;
      const from = recordInfo(source);
      if (from.dict !== undefined) {
        makeDictionary(root, from.dict);
        continue;
      }
      for (const [key, field] of from.fields) {
        const into = recordInfo(root);
        if (into.dict === undefined && !into.fields.has(key)) {
          const made = slot(`field:${nodeId(property)}:${key}${s}`, key);
          into.fields.set(key, made);
          changed = true;
          if (missing || from.optional.has(key)) {
            into.optional.add(key);
            addAbsent(made, ['undefined']);
          }
        }
        // (The spread copies references to what the properties hold.)
        if (collectionFacts(read(field)).length) sharing.aliased.push(collectionFacts(read(field)));
        add(into.dict ?? into.fields.get(key), read(field));
      }
    }
    return true;
  }
  // A field of a record; one the record's literals lack is optional (absent until written).
  function recordField(root, key) {
    const info = recordInfo(root);
    if (info.dict !== undefined) return info.dict;
    if (!info.fields.has(key)) {
      const field = slot(`field:${find(root)}:${key}`, key);
      info.fields.set(key, field);
      info.optional.add(key);
      addAbsent(field, ['undefined']);
      changed = true;
    }
    return info.fields.get(key);
  }
  const recordsOf = list => list.filter(fact => fact.startsWith('record:')).map(fact => Number(fact.slice(7)));
  // Records whose identity as plain objects is observable: tested with `instanceof` or `in`,
  // enumerated by `for...in`, or given to a built-in function (`Object.keys`, `JSON.stringify`).
  const observedRecords = new Set();
  const observe = list => { for (const root of recordsOf(list)) observedRecords.add(root); };
  // The object literals of the package: [node, record root slot].
  const recordLiterals = new Map();
  // (`caught`, a value of any kind that was thrown, is a kind of its own only where no other is known.)
  function read(id) {
    let list = [...new Set([...facts[find(id)]].map(canonicalFact))];
    if (list.includes('caught') && list.some(fact => fact !== 'caught' && !isEmpty(fact))) list = list.filter(fact => fact !== 'caught');
    return withTexts(list, slotTexts.get(find(id)) ?? undefined);
  }

  const ids = new WeakMap();
  let nextNode = 0;
  const nodeId = node => {
    if (!ids.has(node)) ids.set(node, nextNode++);
    return ids.get(node);
  };
  const where = node => {
    const source = node.getSourceFile();
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${source.fileName}:${line + 1}:${character + 1}`;
  };
  // `s` is a variant suffix: '' for the shared (monomorphic) copy of a function, '@N' for the
  // copy specialized for one call string (see Specialization below).
  // A `var` declared in several blocks that each become its own `let` is one slot per declaration.
  // A parameter an argument-shuffling prologue retypes is a second binding from the prologue's
  // write on, keyed by the prologue statement (see shuffledParameters).
  const symbolSlot = (symbol, node, s = '') => slot('sym:' + nodeId((node && (splitVarDeclaration(checker, symbol, node)
    ?? shuffledBinding(checker, symbol, node))) ?? symbol.valueDeclaration ?? node) + s, symbol.name);
  const shuffledSlot = (prologue, s = '') => slot('sym:' + nodeId(prologue.statement) + s, prologue.parameter.name.text);
  const slotParameter = new Map();
  const paramSlot = (parameter, s = '') => {
    const id = slot('sym:' + nodeId(parameter) + s, ts.isIdentifier(parameter.name) ? parameter.name.text : '?');
    slotParameter.set(id, parameter);
    return id;
  };
  // Parameters lowered as the key of the constant regular expression each call passes (see
  // js-emit's keyedParameters): typed `string`.
  const keyedParameters = new Set();
  const returnSlot = (fn, s = '') => slot('ret:' + nodeId(fn) + s, 'result');
  const elementSlot = (node, s = '') => slot('elem:' + nodeId(node) + s, 'element');
  // Where the values of parameters come from: [slot, argument node] for call arguments,
  // [slot, 'missing'] for an argument a call leaves out, [slot, undefined] for anything else
  // (a callback called by a built-in, a declared type, a default).
  const argumentSources = [];
  // Caches of the class discriminants (see impliedClass), used while inference runs.
  const constantValues = new Map();
  let runtimeKeyWrites, runtimeSymbols;
  // (`uncalled`: a declared parameter of a method the program does not call.)
  const fromArgument = (id, node, annotation = false, uncalled = false) => argumentSources.push([id, node, annotation, uncalled]);

  // ---- Specialization ----
  // Every top-level function of the package is analyzed once per tuple of argument kinds it
  // is called with, like a TypeScript generic instantiated per use: a helper called with
  // arrays at one site and class instances at another gets one copy for each. A kind is a
  // primitive type, an instance of one class hierarchy, an array of a kind, a record (with the
  // functions it holds; a load-time constant table by identity) or one function value.
  // Only a parameter given arguments of different kinds across the package splits copies;
  // `null` and `undefined` never do (the parameter takes them as `T | null`). Nodes inside the
  // function (its parameters, locals, closures, literals) have one slot per copy.
  // The shared copy ('') stands for the function where it is used as a value or exported to
  // the program (calls through function values reach it).
  const specializable = fn => model.functionNames.has(fn);
  // A top-level function reading `this` that no class holds (`function reg() { var self = this;
  // ... }`): its receiver is whatever each call passes, as in JavaScript. `f(...)` passes
  // `undefined` (the global object in sloppy mode: the fact `global`), `ns.f(...)` through a
  // `require()` binding the module's exports object (the fact `module:FILE`), and
  // `f.call(x, ...)` the value `x`. The receiver is part of the copy's kind, so each copy sees
  // one kind of receiver; a copy used as a value has no receiver facts.
  const freeThis = fn => specializable(fn) && usesThis(fn) && !owners.get(fn)?.length;
  const receiverSlot = (fn, s = '') => slot('this:' + nodeId(fn) + s, 'this');
  const moduleOfNode = node => [...model.modules.values()].find(item => item.source === node.getSourceFile());
  function receiverOf(expression, context) {
    expression = strip(expression);
    const namespace = ts.isIdentifier(expression) && moduleOfNode(expression)?.namespaces.get(checker.getSymbolAtLocation(expression));
    return namespace ? ['module:' + namespace.target] : typeOf(expression, context);
  }
  const contains = (outer, node) => outer.getSourceFile() === node.getSourceFile() && node.pos >= outer.pos && node.end <= outer.end;
  // The variant suffix of a node read or declared in `context`.
  const sfx = (node, context) => context?.spec && contains(context.spec.fn, node) ? context.spec.suffix : '';
  // Top-level functions used as values (or declared for the program): their shared copy runs.
  // Only exported (no declared types, no other use as a value): the shared copy has no
  // evidence of its own, and matters only if the program imports the function.
  const valueUses = new Set();
  const exportUses = new Set();
  function useAsValue(fn, context) {
    const set = context?.exported ? exportUses : valueUses;
    if (set.has(fn)) return;
    set.add(fn);
    changed = true;
  }
  const variantIds = new Map();
  const variants = new Map();
  const callVariants = new Map();
  // An array's kind includes the kinds of its elements (two levels deep).
  function kindOf(fact, depth = 0) {
    if (fact === 'null' || fact === 'undefined') return undefined;
    if (fact.startsWith('class:')) return 'class:' + chain(classByOrder.get(Number(fact.slice(6))))[0].order;
    if ((fact.startsWith('array:') || fact.startsWith('promise:')) && depth < 2) {
      const [container, id] = fact.split(':');
      const element = read(Number(id)).map(part => kindOf(part, depth + 1)).filter(Boolean);
      return `${container}<${[...new Set(element)].sort().join('|')}>`;
    }
    // A function value is its own kind (each callback gets its own copy, as Rust
    // monomorphizes closures). A record is kinded by the functions it holds
    // (`{ enter: function ... }`), so options objects with different optional fields share a
    // copy; a load-time constant table is its own kind, so two tables never merge their values.
    if (fact.startsWith('fn:') || fact.startsWith('module:')) return fact;
    if (fact === 'false') return 'boolean';
    if (fact === "''") return 'string';
    if (fact.startsWith('record:')) {
      const root = find(Number(fact.slice(7)));
      if ([...constantRecords].some(id => find(id) === root)) return 'record:' + root;
      const info = recordInfo(root);
      const held = [...info.fields].map(([key, field]) => [key, read(field).filter(part => part.startsWith('fn:')).sort()])
        .filter(([, list]) => list.length).map(([key, list]) => `${key}=${list.join('|')}`);
      // A prototype-less object (`Object.create(null)`) is kinded by where it was created, so two
      // unrelated dictionaries passed to one helper never merge their values.
      const origins = info.origins.size ? `@${[...info.origins].sort((a, b) => a - b).join('+')}` : '';
      return `record{${held.join(',')}}${origins}`;
    }
    const colon = fact.indexOf(':');
    return colon < 0 ? fact : fact.slice(0, colon);
  }
  // The copy of `fn` that a call with these argument facts runs, from code running in `context`.
  const kindsSeen = new Map();
  const constantRecords = new Set();
  // Parameters a function copies with `for (k in p) o[k] = p[k]` (fflate's `mrg`): each record
  // passed is its own kind, so the copy made for one call does not merge the records of others.
  const copiedParams = new Map();
  function copiedParam(fn, index) {
    if (!copiedParams.has(fn)) {
      const found = new Set();
      (function visit(node) {
        if (node !== fn && isFunctionNode(node)) return;
        const copy = ts.isForInStatement(node) && copyLoop(node);
        if (copy) {
          const symbol = checker.getSymbolAtLocation(copy.source);
          const at = fn.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && checker.getSymbolAtLocation(parameter.name) === symbol);
          if (at >= 0) found.add(at);
        }
        ts.forEachChild(node, visit);
      })(fn);
      copiedParams.set(fn, found);
    }
    return copiedParams.get(fn).has(index);
  }
  const privateLists = new Map();
  // A helper can carry a method and its receiver separately until a later
  // apply. For a stable receiver and a fixed prototype method, the receiver
  // alone carries everything needed for virtual dispatch.
  const methodRelays = new Map();
  function methodRelay(fn, call, facts) {
    if (call.arguments.length !== 3 || facts.length !== 3 || fn.parameters.length !== 3 || !fn.body
        || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return;
    const [method, args, receiver] = call.arguments;
    if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || !ts.isArrayLiteralExpression(args)
        || args.elements.length || !facts[0]?.length || !facts[0].every(f => f.startsWith('method:'))
        || !facts[2]?.some(f => f.startsWith('class:')) || !facts[2].every(f => isEmpty(f) || f.startsWith('class:'))) return;
    function stable(node) {
      return ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isPropertyAccessExpression(node)
        && !node.questionDotToken && !accessorNamed(node.name.text) && stable(node.expression);
    }
    const key = method.name.text;
    if (!stable(receiver) || method.expression.getText() !== receiver.getText()
        || !classesOf(facts[2]).every(info => model.findMember(info, key)?.kind === 'method'
          && methodsOf(info, key).every(m => m.kind === 'method' && !m.fn.parameters.length))) return;
    const symbols = fn.parameters.map(p => checker.getSymbolAtLocation(p.name));
    const refers = (node, i) => ts.isIdentifier(node) && symbolAt(node) === symbols[i];
    const applications = new Set();
    function unsafe(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'apply' && refers(node.expression.expression, 0)
          && node.arguments.length === 2 && refers(listSource(node.arguments[1]), 1)) {
        const target = strip(node.arguments[0]);
        if (refers(target, 2) || ts.isBinaryExpression(target) && target.operatorToken.kind === K.BarBarToken
            && target.right.kind === K.NullKeyword && refers(target.left, 2)) {
          applications.add(node);
          return false;
        }
      }
      if (ts.isIdentifier(node) && (node.text === 'arguments' || refers(node, 0) || refers(node, 1)
          || refers(node, 2) && ts.isAssignmentTarget(node))) return true;
      return ts.forEachChild(node, unsafe);
    }
    if (ts.isBlock(fn.body) && !unsafe(fn.body) && applications.size) {
      return { fn, applications, key, receiver: fn.parameters[2] };
    }
  }
  // The kinds of the arguments of a call, by position: what picks the copy it runs.
  function argumentKinds(fn, argumentFacts) {
    return fn.parameters.map((parameter, index) => {
      const kind = copiedParam(fn, index)
        ? fact => fact.startsWith('record:') ? 'record:' + find(Number(fact.slice(7))) : kindOf(fact)
        // What a function gives back is what it was given: bytes of one library, or nothing.
        : givesBack(fn, index) ? fact => isEmpty(fact) || fact.startsWith('lib:') ? fact : kindOf(fact) : kindOf;
      const list = [...new Set((argumentFacts[index] ?? []).map(kind).filter(Boolean))].sort();
      const seen = kindsSeen.get(`${nodeId(fn)}:${index}`) ?? new Set();
      kindsSeen.set(`${nodeId(fn)}:${index}`, seen);
      for (const kind of list) seen.add(kind);
      // One string a function chooses by is a kind of its own.
      const texts = argumentFacts[index]?.some(textFact) && textsOf(argumentFacts[index]);
      const chosen = texts?.size === 1 && choosesBy(fn, index) ? '=' + JSON.stringify([...texts][0]) : '';
      return (seen.size > 1 ? list.join('|') : '*') + chosen;
    });
  }
  // Whether a function returns a parameter it never assigns.
  const returners = new Map();
  function givesBack(fn, index) {
    const key = nodeId(fn) + ':' + index;
    if (returners.has(key)) return returners.get(key);
    const { name } = fn.parameters[index];
    const symbol = fn.body && ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
    let returned = false;
    let assigned = false;
    (function visit(node) {
      if (ts.isReturnStatement(node) && node.expression && isSymbolAt(strip(node.expression), symbol)
          && ts.findAncestor(node, isFunctionNode) === fn) returned = true;
      if (isSymbolAt(node, symbol) && (writes(node) || ts.isAssignmentTarget(node))) assigned = true;
      ts.forEachChild(node, visit);
    })(symbol ? fn.body : fn.parameters[index]);
    returners.set(key, returned && !assigned);
    return returners.get(key);
  }
  // Whether a function chooses what to do by the string a parameter holds: it compares the
  // parameter with string literals and never assigns it.
  const choosers = new Map();
  function choosesBy(fn, index) {
    const key = nodeId(fn) + ':' + index;
    if (choosers.has(key)) return choosers.get(key);
    const { name } = fn.parameters[index];
    const symbol = fn.body && ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
    let compared = false;
    let assigned = false;
    const visit = node => {
      if (literalComparison(node, symbol) !== undefined
          || ts.isSwitchStatement(node) && isSymbolAt(strip(node.expression), symbol)
            && node.caseBlock.clauses.some(clause => ts.isCaseClause(clause) && ts.isStringLiteralLike(strip(clause.expression)))) compared = true;
      if (isSymbolAt(node, symbol) && (writes(node) || ts.isAssignmentTarget(node))) assigned = true;
      ts.forEachChild(node, visit);
    };
    if (symbol) visit(fn.body);
    choosers.set(key, compared && !assigned);
    return choosers.get(key);
  }
  function variantNamed(fn, variant) {
    const key = nodeId(fn) + '(' + variant + ')';
    if (!variantIds.has(key)) {
      const suffix = '@' + variantIds.size;
      variantIds.set(key, suffix);
      variants.set(suffix, fn);
    }
    return variantIds.get(key);
  }
  function variantFor(fn, call, argumentFacts, context, receiver = undefined) {
    const kinds = argumentKinds(fn, argumentFacts);
    // The receiver of a function no class holds: `undefined` and `null` are kinds of their own.
    const receiverKind = receiver && [...new Set(receiver.map(fact => isEmpty(fact) ? fact : kindOf(fact)))].sort().join('|');
    const privatePositions = call.arguments.flatMap((arg, i) => ts.isIdentifier(arg) && argumentList(arg) ? [i] : []);
    const relay = methodRelay(fn, call, argumentFacts);
    const variant = relay ? 'method:' + relay.key + ':' + kinds.join(',')
      : defaultsHelper(fn) ? 'defaults:' + nodeId(call) + sfx(call, context)
      : kinds.join(',') + (privatePositions.length ? ':arguments:' + nodeId(call) + sfx(call, context) : '');
    const suffix = variantNamed(fn, variant + (receiver ? `)this=${receiverKind}` : ''));
    if (relay) methodRelays.set(suffix, relay);
    if (privatePositions.length) privateLists.set(suffix, privatePositions.map(i => fn.parameters[i]));
    callVariants.set(nodeId(call) + sfx(call, context), suffix);
    return suffix;
  }

  // ---- Properties: the class that declares each instance property ----
  const own = new Map();
  for (const info of classes.values()) {
    const names = new Set();
    for (const [key, member] of info.members) if (member.kind !== 'method') names.add(key);
    const functions = [info.decl, ...[...info.members.values()].flatMap(member => [member.fn, member.get, member.set].filter(Boolean))];
    for (const fn of functions) {
      (function visit(node) {
        if (node !== fn && isFunctionNode(node) && !ts.isArrowFunction(node)) return;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
          const left = strip(node.left);
          if (ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword
              && info.members.get(left.name.text)?.kind !== 'method') names.add(left.name.text);
        }
        ts.forEachChild(node, visit);
      })(fn);
    }
    own.set(info, names);
  }
  const chains = new Map();
  function chain(info) {
    if (!chains.has(info)) {
      const list = [];
      for (let current = info; current; current = current.base) list.unshift(current);
      chains.set(info, list);
    }
    return chains.get(info);
  }
  // Fields declared only by subclasses but read or written through a base-typed handle are
  // hoisted onto the lowest base class that needs them, with an `undefined` default: reading a
  // property an object lacks gives `undefined` in JavaScript, so instances of classes that never
  // assign it read the same value. Key: `${root order}:${key}` -> the class that declares it.
  const hoisted = new Map();
  const hoistKey = (info, key) => `${chain(info)[0].order}:${key}`;
  function declaringClass(info, key) {
    const found = chain(info).find(current => own.get(current).has(key) || current.members.get(key)?.kind === 'method');
    const target = hoisted.get(hoistKey(info, key));
    if (target && chain(info).includes(target) && (!found || chain(found).includes(target))) return target;
    return found;
  }
  const isHoisted = (info, key) => hoisted.get(hoistKey(info, key)) === info;
  const propertySlot = (info, key) => slot(`prop:${info.order}:${key}`, `${info.name}.${key}`);
  // The numeric index storage of an array-like class hierarchy (`this[i] = node`), by root.
  const indexed = new Set();
  const indexSlot = info => {
    const root = chain(info)[0];
    if (!indexed.has(root)) {
      indexed.add(root);
      changed = true;
    }
    return slot(`index:${root.order}`, `${root.name}[index]`);
  };
  const staticSlot = (info, key) => slot(`static:${info.order}:${key}`, `${info.name}.${key}`);
  const subclassesOf = info => [...classes.values()].filter(other => other !== info && chain(other).includes(info));
  // Hoist `key` so that `info` declares it (or an ancestor already chosen). Only data fields
  // move: subclasses with a method or accessor of that name keep the read unresolved.
  // A write through a handle to a property no class declares (an expando, `node._owner = x`
  // outside the class's own code) declares it the same way.
  function hoist(info, key, write = false) {
    const declares = sub => own.get(sub).has(key) || sub.members.get(key)?.kind === 'accessor';
    const declarers = subclassesOf(info).filter(sub => declares(sub) && !chain(sub.base).some(declares));
    if (!declarers.length && !(write || hoisted.has(hoistKey(info, key)))) return false;
    if (subclassesOf(info).some(sub => sub.members.get(key)?.kind === 'method')) return false;
    let target = info;
    const previous = hoisted.get(hoistKey(info, key));
    if (previous) {
      const common = chain(previous).filter(up => chain(info).includes(up)).at(-1);
      if (!common) return false;
      target = common;
    }
    if (previous === target) return false;
    hoisted.set(hoistKey(info, key), target);
    own.get(target).add(key);
    for (const declarer of [...declarers, ...(previous ? [previous] : [])]) unify(propertySlot(target, key), propertySlot(declarer, key));
    changed = true;
    return true;
  }
  // A property used through a handle that may be instances of several classes is declared by
  // their lowest common class (the handle's type), unless that class already has it.
  function hoistToCommon(list, key, write = false) {
    if (list.length < 2) return;
    const chains = list.map(chain);
    let common;
    for (let depth = 0; chains.every(c => c[depth] && c[depth] === chains[0][depth]); depth++) common = chains[0][depth];
    if (!common || declaringClass(common, key) || model.findMember(common, key)) return;
    hoist(common, key, write);
  }
  // The base class whose field an accessor of `info` overrides.
  function overriddenField(info, key) {
    const owner = info.base && declaringClass(info.base, key);
    return owner && own.get(owner).has(key) ? owner : undefined;
  }
  // Whether every instance a receiver of these classes can be has assigned `key` by the end of
  // its constructor chain.
  const alwaysAssigned = (list, key) => list.length > 0
    && list.every(info => [info, ...subclassesOf(info)].every(sub => definitelyAssigned(sub).has(key)));
  const definiteReads = new Map();

  // Properties assigned by every run of the constructor chain before it returns: unconditional
  // top-level statements of each constructor. Others may be read before they are written, as
  // `undefined`.
  const definite = new Map();
  function skipsBase(info) {
    if (!info.base || info.superCall) return false;
    for (let current = info.base; current; current = current.base) {
      if (current.decl.parameters.length || current.decl.body.statements.length) return true;
    }
    return false;
  }
  function definitelyAssigned(info) {
    if (definite.has(info)) return definite.get(info);
    // A derived constructor that never calls its base constructor does not run its assignments.
    const names = new Set(info.base && !skipsBase(info) ? definitelyAssigned(info.base) : []);
    for (const [key, member] of info.members) if (member.kind === 'data') names.add(key);
    for (const statement of info.decl.body.statements) for (const name of assignedBy(statement)) names.add(name);
    definite.set(info, names);
    return names;
  }
  // The properties of `this` a statement always assigns: a chain `this.a = this.b = value`, and
  // those both branches of an `if` assign.
  function assignedBy(statement) {
    const names = new Set();
    if (ts.isIfStatement(statement) && statement.elseStatement) {
      const other = assignedBy(statement.elseStatement);
      for (const name of assignedBy(statement.thenStatement)) if (other.has(name)) names.add(name);
    } else if (ts.isBlock(statement)) {
      for (const inner of statement.statements) {
        let returns = false;
        (function visit(node) {
          if (ts.isReturnStatement(node)) returns = true;
          else if (!isFunctionNode(node)) ts.forEachChild(node, visit);
        })(inner);
        if (returns) break;
        for (const name of assignedBy(inner)) names.add(name);
      }
    }
    let target = ts.isExpressionStatement(statement) && strip(statement.expression);
    while (target && ts.isBinaryExpression(target) && target.operatorToken.kind === K.EqualsToken) {
      const left = strip(target.left);
      if (ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword) names.add(left.name.text);
      target = strip(target.right);
    }
    return names;
  }
  for (const info of classes.values()) {
    // The base constructor a subclass skips runs with no arguments (and skips its body).
    if (skipsBase(info)) for (const parameter of info.base.decl.parameters) add(paramSlot(parameter), ['undefined']);
    if (skipsBase(info)) for (const parameter of info.base.decl.parameters) fromArgument(paramSlot(parameter), 'missing');
  }
  for (const info of classes.values()) {
    const assigned = definitelyAssigned(info);
    for (const key of own.get(info)) {
      if (declaringClass(info, key) === info && !assigned.has(key) && info.members.get(key)?.kind !== 'accessor') {
        add(propertySlot(info, key), ['undefined']);
      }
    }
  }

  // Overrides can omit unused trailing parameters. Keep a representative
  // for every position, including ones introduced only by sibling classes.
  const virtualParameters = new Map();
  function methodParameters(fn) {
    const positions = virtualParameters.get(fn);
    return positions && positions.length > fn.parameters.length
      ? [...fn.parameters, ...positions.slice(fn.parameters.length)] : fn.parameters;
  }
  // Overriding methods share parameter and result slots with the method they override, so a
  // call through a base-typed handle and a direct call agree.
  for (const info of classes.values()) {
    for (const [key, member] of info.members) {
      if (member.kind !== 'method' || !info.base) continue;
      const base = model.findMember(info.base, key);
      if (!base || base.kind !== 'method') continue;
      unify(returnSlot(base.fn), returnSlot(member.fn));
      let root = base;
      while (root.owner.base) {
        const parent = model.findMember(root.owner.base, key);
        if (parent?.kind !== 'method') break;
        root = parent;
      }
      const positions = virtualParameters.get(root.fn) ?? [...root.fn.parameters];
      virtualParameters.set(root.fn, positions);
      virtualParameters.set(member.fn, positions);
      member.fn.parameters.forEach((parameter, index) => {
        if (positions[index]) unify(paramSlot(parameter), paramSlot(positions[index]));
        else positions.push(parameter);
      });
    }
  }

  // ---- Errors ----
  // The built-in error class a constructor expression names (`Error`, `TypeError`, `RangeError`).
  const ERROR_CLASSES = ['Error', 'TypeError', 'RangeError'];
  function defaultLibraryName(node) {
    // Node's ambient declarations augment globals such as Blob from lib.dom.
    const declarations = symbolAt(node)?.declarations;
    return declarations?.every(decl => decl.getSourceFile().isDeclarationFile)
      && declarations.some(decl => model.program.isSourceFileDefaultLibrary(decl.getSourceFile()));
  }
  function builtinError(node) {
    node = strip(node);
    if (!ts.isIdentifier(node) || !ERROR_CLASSES.includes(node.text)) return undefined;
    return defaultLibraryName(node) ? node.text : undefined;
  }
  // Error allocations (node id and copy suffix) -> record root.
  const errorAllocations = new Map();

  // ---- Checker types as facts ----
  const dtsClasses = new SymbolMap();
  // The library object a type is an instance of (see LIBRARY_OBJECTS), or undefined.
  function libraryName(type) {
    return libraryObject(model.program, type);
  }
  const libraryTypes = new Map();
  function libraryType(name) {
    if (!libraryTypes.has(name)) {
      const symbol = checker.resolveName(name, undefined, ts.SymbolFlags.Type, false);
      libraryTypes.set(name, symbol && checker.getDeclaredTypeOfSymbol(symbol));
    }
    return libraryTypes.get(name);
  }
  const librariesOf = list => list.filter(fact => fact.startsWith('lib:')).map(fact => fact.slice(4));
  // A member of library receivers: its type, or its call's result.
  function libraryMember(list, key) {
    return [...new Set(librariesOf(list))].flatMap(name => libraryType(name) ? builtinResult(libraryType(name), key) : []);
  }
  const constructorAliases = new Map();
  const contextualCallbacks = new Set();
  const settlers = new Map();
  const emptyResolutions = new Map();
  const copyInputs = new Map();
  // The bytes of one of several kinds copied from an element (`out.set(chunks[i])`), which may be missing.
  const copied = (node, facts) => new Set(facts).size > 1 && !facts.includes('undefined') && ts.isElementAccessExpression(strip(node))
    ? withTexts([...facts, 'undefined'], facts.texts) : facts;
  const concatInputs = new Map();
  const flattenInputs = new Map();
  const fulfillmentSlot = (node, context) => slot('fulfill:' + nodeId(node) + sfx(node, context), 'fulfillment');
  const isAsync = fn => fn.modifiers?.some(m => m.kind === K.AsyncKeyword);
  const arraySlots = new Map();
  function isPromiseType(type) {
    return type.symbol?.name === 'Promise' && type.symbol.declarations?.some(decl =>
      model.program.isSourceFileDefaultLibrary(decl.getSourceFile()));
  }
  function declaredPromise(type, key, info) {
    if (!isPromiseType(type)) return;
    const [inner] = checker.getTypeArguments(type);
    if (!inner) return;
    const id = slot('declared-promise:' + key, 'fulfillment');
    add(id, fromType(inner, info));
    return ['promise:' + find(id)];
  }
  function fromType(type, thisClass, passedProps, allowFn = false, passedTexts = undefined) {
    if (!type) return [];
    if (type.flags & (F.Any | F.Unknown)) return [];
    if (type.isUnion()) {
      const lists = type.types.map(part => fromType(part, thisClass, passedProps, allowFn, passedTexts));
      const parts = withTexts(lists.flat(), joinTexts(...lists));
      if (parts.some(f => f.startsWith('fn:')) && parts.some(f => !f.startsWith('fn:') && f !== 'undefined' && f !== 'null')) {
        return withTexts(parts.filter(f => !f.startsWith('fn:')), parts.texts);
      }
      return parts;
    }
    if (type.flags & F.NumberLike) return ['number'];
    if (type.isStringLiteral()) return withTexts(['string'], new Set([type.value]));
    if (type.flags & F.StringLike) return ['string'];
    if (type.flags & F.BooleanLike) return ['boolean'];
    if (type.flags & F.ESSymbolLike) return ['symbol'];
    if (type.flags & F.Null) return ['null'];
    if (type.flags & (F.Undefined | F.Void)) return ['undefined'];
    if (type.flags & F.TypeParameter && type.isThisType) return thisClass ? ['class:' + thisClass.order] : [];
    const library = libraryName(type);
    if (library) return ['lib:' + library];
    if (checker.isArrayType(type)) {
      const element = checker.getTypeArguments(type)[0];
      const parts = fromType(element, thisClass);
      if (!parts.length) return [];
      const key = 'tarray:' + checker.typeToString(type);
      if (!arraySlots.has(key)) arraySlots.set(key, slot(key, 'element'));
      add(arraySlots.get(key), parts);
      return ['array:' + arraySlots.get(key)];
    }
    const symbol = type.symbol;
    // The result of `re.exec(s)` or `s.match(re)`: a match.
    if (['RegExpExecArray', 'RegExpMatchArray'].includes(symbol?.name ?? type.aliasSymbol?.name)) return ['match'];
    if (symbol) {
      const info = classes.get(symbol) ?? dtsClasses.get(symbol);
      // The checker merges all allocations of a record. Infer these from the resolved import instead.
      if (info?.recordOrigin) return [];
      if (info && type.flags & F.Object && !type.getCallSignatures().length && !type.getConstructSignatures().length) {
        return ['class:' + info.order];
      }
    }
    // Only types a declaration file declares: a JSDoc type of the JavaScript (`@typedef`,
    // `@param {T}`) is the code's to prove, so its own reads and writes are the evidence.
    const declared = (type.aliasSymbol ?? type.symbol)?.declarations?.length
      && (type.aliasSymbol ?? type.symbol).declarations.every(decl => decl.getSourceFile().isDeclarationFile);
    // A declared object type of a string index signature and no other members
    // (`interface Zippable { [path: string]: ... }`, `Record<string, T>`): a dictionary, its
    // values seeded when they are of one kind (the code that writes them is otherwise the
    // evidence). One dictionary per declared type, so a recursive one refers to itself.
    const stringIndex = type.flags & F.Object && checker.getIndexInfosOfType(type).find(info => info.keyType.flags & F.String);
    if (declared && stringIndex && !checker.getPropertiesOfType(type).length && !type.getCallSignatures().length
        && !type.getConstructSignatures().length && !checker.isArrayType(type) && !checker.isTupleType(type)) {
      const key = 'tdict:' + checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
      if (declaredRecords.has(key)) return ['record:' + find(declaredRecords.get(key))];
      const root = slot(key, 'record');
      declaredRecords.set(key, root);
      const dict = makeDictionary(root);
      // A structural interface with methods can describe an instance whose
      // constructor isn't exported. Its data fields alone don't prove that
      // the dictionary stores plain records. Let actual writes identify it.
      const facts = checker.getPropertiesOfType(stringIndex.type).some(property => property.flags & ts.SymbolFlags.Method)
        && stringIndex.type.flags & F.Object && !dtsClasses.has(stringIndex.type.symbol) && !libraryName(stringIndex.type)
        && !checker.isArrayType(stringIndex.type) ? [] : fromType(stringIndex.type, thisClass);
      const kinds = new Set(facts.filter(fact => fact !== 'undefined' && fact !== 'null').map(fact => fact.replace(/:.*/u, '')));
      if (kinds.size <= 1 || facts.every(fact => PRIMITIVES.includes(fact) || fact === 'null' || fact === 'undefined')) add(dict, facts);
      return ['record:' + find(root)];
    }
    // A declared object type of data properties (`interface DeflateOptions { level?: ... }`): a
    // record of those fields; an optional one may be missing. One record per declared type.
    const inLibrary = decl => /(^|[\\/])lib\.[\w.]*\.d\.ts$/u.test(decl.getSourceFile().fileName);
    if (declared && type.flags & F.Object && !type.getCallSignatures().length && !type.getConstructSignatures().length
        && !checker.getIndexInfosOfType(type).length && checker.getPropertiesOfType(type).length
        && !(type.symbol?.declarations ?? []).some(inLibrary)) {
      const key = 'trec:' + checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
      const existing = declaredRecords.has(key);
      const root = existing ? declaredRecords.get(key) : slot(key, 'record');
      if (!existing) declaredRecords.set(key, root);
      const info = recordInfo(root);
      for (const property of checker.getPropertiesOfType(type)) {
        if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) continue;
        const seedFn = Boolean(passedProps?.has(property.name));
        if (existing && !seedFn) {
          // Another function takes the same options: the strings its calls pass are theirs too.
          const known = passedTexts && recordInfo(root).fields.get(property.name);
          if (known !== undefined) add(known, boundFacts(checker.getTypeOfSymbol(property), passedTexts(property.name)));
          continue;
        }
        // A field declared with values of several kinds (`mtime?: Date | string | number`), or of
        // a type with no facts (`any`, an unpassed function), is a field without seeded values:
        // the code that writes it is the evidence.
        let facts = fromType(checker.getTypeOfSymbol(property), thisClass, undefined, seedFn);
        // `type?: T` of a generic whose bound is a set of strings: those the calls pass.
        if (facts.every(fact => fact === 'undefined')) facts = withBound(facts, boundFacts(checker.getTypeOfSymbol(property), passedTexts?.(property.name)));
        const kinds = new Set(facts.filter(fact => fact !== 'undefined' && fact !== 'null').map(fact => fact.replace(/:.*/u, '')));
        const seeded = kinds.size <= 1 || facts.every(fact => PRIMITIVES.includes(fact) || fact === 'null' || fact === 'undefined' || fact === 'lib:Date');
        const field = recordInfo(root).fields.get(property.name) ?? slot(`${key}:${property.name}`, property.name);
        recordInfo(root).fields.set(property.name, field);
        if (property.flags & ts.SymbolFlags.Optional) {
          recordInfo(root).optional.add(property.name);
          add(field, ['undefined']);
        }
        if (seeded) add(field, facts);
      }
      void info;
      return ['record:' + find(root)];
    }
    // A declared single-signature function type (`(source: string) => string`,
    // `interface ErrorHandlerFunction { (level: ..., msg: string, context: any): void }`),
    // seeded only for option properties the consumer actually passes.
    const calls = allowFn && (type.flags & F.Object) ? type.getCallSignatures() : [];
    if (calls.length === 1 && !type.getConstructSignatures().length && !checker.getPropertiesOfType(type).length) {
      const sig = calls[0];
      const decl = sig.declaration;
      if (decl?.getSourceFile().isDeclarationFile && !inLibrary(decl) && !sig.typeParameters?.length
          && decl.parameters && decl.parameters.every(p => ts.isIdentifier(p.name) && !p.dotDotDotToken)) {
        const fact = fnFact(decl);
        if (!declaredFunctions.has(decl)) {
          declaredFunctions.add(decl);
          sig.getParameters().forEach((param, index) => {
            const pNode = decl.parameters[index];
            if (!pNode) return;
            let pFacts = fromType(checker.getTypeOfSymbol(param), thisClass);
            // A callback the program passes as an argument is called by the package with the
            // package's own values: a declared interface there (`item: Entry`) may describe one of
            // its classes, so only primitive kinds are seeded and its code decides the rest.
            if (allowFn === 'argument' && !pFacts.every(fact => PRIMITIVES.includes(fact) || fact === 'null' || fact === 'undefined')) pFacts = [];
            if (pFacts.length) add(paramSlot(pNode), pFacts);
            if (pNode.questionToken) add(paramSlot(pNode), ['undefined']);
          });
          // (What a method the program gives an object returns: src/undeclared-members.mjs.)
          const replaces = ts.isParameter(decl.parent) && decl.parent.parent.name?.text?.startsWith('tsrReplace_');
          const promise = replaces && declaredPromise(sig.getReturnType(), returnSlot(decl), thisClass);
          if (promise) {
            const [fulfilled] = checker.getTypeArguments(sig.getReturnType());
            for (const part of fulfilled.isUnion() ? fulfilled.types : [fulfilled]) {
              if (part.symbol?.name === 'ArrayBuffer' && part.symbol.declarations.some(item => model.program.isSourceFileDefaultLibrary(item.getSourceFile()))) {
                add(Number(promise[0].slice('promise:'.length)), ['lib:ArrayBuffer']);
              }
            }
          }
          const rFacts = promise || fromType(sig.getReturnType(), thisClass);
          if (rFacts.length) add(returnSlot(decl), rFacts);
        }
        return [fact];
      }
    }
    return [];
  }
  const declaredRecords = new Map();
  const declaredFunctions = new Set();
  // The facts of a type parameter whose bound is one primitive kind (`T extends 'text' | 'bytes'`),
  // as a parameter, or a property some records lack. `texts`: the strings passed, where known.
  const withBound = (facts, bound) => bound.length ? withTexts([...bound, ...facts], bound.texts) : facts;
  function boundFacts(declared, texts) {
    const parts = declared.isUnion() ? declared.types.filter(part => !(part.flags & F.Undefined)) : [declared];
    if (parts.length !== 1 || !(parts[0].flags & F.TypeParameter)) return [];
    const bound = checker.getBaseConstraintOfType(parts[0]);
    const bounds = bound?.isUnion() ? bound.types : bound ? [bound] : [];
    for (const [flag, kind] of [[F.StringLike, 'string'], [F.NumberLike, 'number'], [F.BooleanLike, 'boolean']]) {
      if (bounds.length && bounds.every(part => part.flags & flag)) return withTexts([kind], texts ?? undefined);
    }
    return [];
  }
  function hasAny(type, depth = 0) {
    if (!type || depth > 4) return false;
    if (type.flags & F.Any) return true;
    if (type.isUnion()) return type.types.some(part => hasAny(part, depth + 1));
    if (checker.isArrayType(type)) return hasAny(checker.getTypeArguments(type)[0], depth + 1);
    return false;
  }
  // Facts of a value computed at load time (src/js-eval.mjs).
  const valueSlots = new WeakMap();
  const tableSlots = new Map();
  const tableHandlers = new Set();
  const defaultsHelpers = new WeakMap();
  model.tables ??= model.lookupTables(call => {
    const callee = strip(call.expression);
    const fn = (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && functionAt(callee);
    return fn && defaultsHelper(fn);
  });
  for (const table of new Set(model.tables.values())) {
    for (const { fn } of table.handlers) tableHandlers.add(fn);
  }
  let nextValue = 0;
  function fromValue(value) {
    if (value instanceof JsFunction && tableHandlers.has(value.node)) return [fnFact(value.node)];
    if (value === null) return ['null'];
    if (value === undefined) return ['undefined'];
    if (typeof value === 'string') return withTexts(['string'], new Set([value]));
    if (['number', 'boolean', 'symbol'].includes(typeof value)) return [typeof value];
    if (value instanceof RegExp) return ['regexp'];
    if (isTypedArray(value)) return ['lib:' + value.host.constructor.name];
    if (value instanceof JsObject && value.codec) return ['lib:' + value.codec.constructor.name];
    if (Array.isArray(value)) {
      if (!valueSlots.has(value)) {
        const id = slot('value:' + nextValue++, 'element');
        valueSlots.set(value, id);
        for (const item of value) add(id, fromValue(item));
      }
      return ['array:' + valueSlots.get(value)];
    }
    // A plain data object (a materialized constant): a record of its own properties.
    if (value instanceof JsObject && !(value instanceof JsFunction) && !value.builtin
        && [...value.props].every(([key, prop]) => typeof key === 'string' && 'value' in prop)) {
      if (!valueSlots.has(value)) {
        const root = slot('value:' + nextValue++, 'record');
        valueSlots.set(value, root);
        constantRecords.add(root);
        const info = recordInfo(root);
        for (const [key, prop] of value.props) {
          info.fields.set(key, slot(`value:${nextValue++}`, key));
          add(info.fields.get(key), fromValue(prop.value));
        }
      }
      return ['record:' + find(valueSlots.get(value))];
    }
    return [];
  }
  for (const table of new Set(model.tables.values())) {
    if (table.record) {
      // In a defaults loop each export keeps its own type. A computed
      // lookup of the same namespace still uses a dictionary.
      const binding = slot('table-binding:' + table.name, table.name);
      add(binding, fromValue(table.object));
      tableSlots.set(table, binding);
      continue;
    }
    const root = slot('table:' + table.name, 'exports');
    const values = makeDictionary(root);
    for (const prop of table.object.props.values()) add(values, fromValue(prop.value));
    const binding = slot('table-binding:' + table.name, table.name);
    add(binding, ['record:' + root]);
    tableSlots.set(table, binding);
  }
  // The initial facts of a module variable, data member or static: its load-time constant, or
  // its initializer.
  function initialFacts(holder) {
    if (holder.constant) return fromValue(holder.constant.value);
    if (!holder.init) return [];
    return typeOf(holder.init, { fn: undefined, thisClasses: [] });
  }
  const checkerFacts = node => {
    const type = checker.getTypeAtLocation(node);
    return hasAny(type) ? [] : fromType(type);
  };

  // Overloads selected by arguments.length need separate return and
  // parameter slots, even when the receiver is shared between calls.
  const methodCopies = new Map(taggedMethods);
  const unsplittable = new Set();
  const methodCalls = new Map();
  const consumerMethods = new Map();
  const consumerCopies = new Map();

  function literalComparison(node, symbol) {
    node = strip(node);
    if (!ts.isBinaryExpression(node) || ![K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) return;
    const left = strip(node.left), right = strip(node.right);
    if (isSymbolAt(left, symbol) && ts.isStringLiteralLike(right)) return right.text;
    if (isSymbolAt(right, symbol) && ts.isStringLiteralLike(left)) return left.text;
  }

  function selectsLiteral(fn, tags) {
    const symbol = checker.getSymbolAtLocation(fn.parameters[0].name);
    const compares = node => {
      const condition = ts.isIfStatement(node) ? node.expression : ts.isConditionalExpression(node) ? node.condition : undefined;
      const literal = condition && literalComparison(condition, symbol);
      return literal !== undefined && (!tags || tags.has(literal)) || !isFunctionNode(node) && ts.forEachChild(node, compares);
    };
    const changesTag = node => isSymbolAt(node, symbol) && (writes(node) || ts.isAssignmentTarget(node)
      || ts.isVariableDeclaration(node.parent) && node.parent.name === node) || ts.forEachChild(node, changesTag);
    return symbol && fn.body.statements.some(compares) && !changesTag(fn.body);
  }
  function countRead(node, fn) {
    return ts.isPropertyAccessExpression(node) && node.name.text === 'length'
      && ts.isIdentifier(node.expression) && node.expression.text === 'arguments'
      && !checker.getSymbolAtLocation(node.expression)?.valueDeclaration
      && ts.findAncestor(node, n => isFunctionNode(n) && !ts.isArrowFunction(n)) === fn;
  }
  const argumentParameter = argumentReader(checker);
  // The string a first argument is: a literal, or the tag of the copy of the method around it
  // that takes it as its own first parameter (which that method never changes).
  function knownTag(node, s) {
    const first = node.arguments[0] && strip(node.arguments[0]);
    if (!first) return undefined;
    if (ts.isStringLiteralLike(first)) return first.text;
    const parameter = ts.isIdentifier(first) && checker.getSymbolAtLocation(first)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter) || parameter.parent.parameters[0] !== parameter) return undefined;
    return [...taggedMethods?.get(parameter.parent)?.values() ?? []].find(copy => copy.suffix === s)?.tag;
  }
  function methodSuffix(fn, node, context) {
    const copies = methodCopies.get(fn);
    if (!copies) return '';
    const byTag = taggedMethods?.has(fn);
    const tag = byTag ? knownTag(node, sfx(node, context)) : undefined;
    if (byTag && (tag === undefined || node.arguments.length > fn.parameters.length
        || !copies.has(tag))) jsFail(node, 'a specialized method requires a known literal first argument');
    let copy = copies.get(byTag ? tag : node.arguments.length);
    // (Overloads with as many arguments told apart by the object the first one takes.)
    const byObject = byTag ? [] : [...copies.values()].filter(other => other.object && other.count === node.arguments.length);
    if (byObject.length && node.arguments[0] && !ts.isSpreadElement(node.arguments[0])) {
      const given = typeOf(node.arguments[0], context);
      const picked = byObject.find(other => given.length && given.every(fact => fact === (other.object === 'RegExp' ? 'regexp' : 'lib:' + other.object)));
      if (picked) copy = picked;
      else if (given.some(fact => !primitiveTags.has(fact) && !textFact(fact) && !['undefined', 'null'].includes(fact))) {
        jsFail(node, 'an overloaded method called with an object or another value here');
      }
    }
    if (!copy || node.arguments.some(ts.isSpreadElement)) jsFail(node, 'no matching method arity');
    const id = nodeId(node) + sfx(node, context);
    if (methodCalls.has(id) && methodCalls.get(id) !== copy.key) jsFail(node, 'ambiguous overloaded method call');
    methodCalls.set(id, copy.key);
    copy.uncalled = false;
    if (copy.internal) {
      copy.internal = false;
      changed = true;
    }
    return copy.suffix;
  }

  // ---- Seeds from the package's declaration file, by export name ----
  // A declared class, or an interface with a same-named constructor variable (`interface Node`
  // plus `var Node: { new(): Node }`), describes the runtime export of that name.
  let seedReturnedMethods;
  // The strings the program gives a method by which its overloads are told apart.
  const programTags = new Map();
  const dtsExports = new Map();
  // Interfaces of the declaration file that methods return, and what those methods give.
  const interfaceResults = [];
  // What a slot holds, or what the arrays (`listed` 'array') or dictionaries ('dictionary') it holds do.
  const heldBy = (slot, listed) => {
    if (listed === 'dictionary') {
      return read(slot).filter(fact => fact.startsWith('record:')).flatMap(fact => {
        const { dict } = recordInfo(Number(fact.slice(7)));
        return dict === undefined ? [] : read(dict);
      });
    }
    return listed ? read(slot).filter(fact => fact.startsWith('array:')).flatMap(fact => read(Number(fact.slice(6)))) : read(slot);
  };
  if (seeds) {
    const { declarations, exports: runtimeExports, packageName } = seeds;
    const returnedInterfaces = [];
    let moduleSymbol = declarations && checker.getSymbolAtLocation(declarations);
    if (!moduleSymbol && packageName) {
      moduleSymbol = checker.getAmbientModules().find(symbol => symbol.name === JSON.stringify(packageName));
    }
    const declared = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
    // `export = Counter` describes the module itself: the runtime's default export.
    const exportEquals = moduleSymbol && checker.resolveExternalModuleSymbol(moduleSymbol);
    const named = exportEquals && exportEquals !== moduleSymbol ? [[exportEquals, 'default']] : declared.map(symbol => [symbol, symbol.name]);
    const pairs = [];
    for (const [symbol, name] of named) {
      const runtime = runtimeExports(name);
      if (!runtime) continue;
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      pairs.push({ runtime, target });
      if (target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface) && runtime.kind === 'class') {
        dtsClasses.set(target, runtime.info);
        dtsExports.set(target, runtime.info);
      }
    }
    // The built-in class of the first parameter, null for a primitive one, undefined for others.
    const firstObject = signature => {
      const first = signature.getParameters()[0];
      if (!first) return undefined;
      const type = checker.getTypeOfSymbol(first);
      const primitive = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;
      if ((type.isUnion() ? type.types : [type]).every(part => part.flags & primitive)) return null;
      return type.symbol && /^(?:RegExp|Date)$/u.test(type.symbol.name)
        && type.symbol.declarations?.every(decl => model.program.isSourceFileDefaultLibrary(decl.getSourceFile())) ? type.symbol.name : undefined;
    };
    const seedSignature = (signature, fn, info, suffix = '', count = fn.parameters.length) => {
      signature.getParameters().forEach((parameter, index) => {
        const js = fn.parameters[index];
        if (!js || index >= count) return;
        const declared = checker.getTypeOfSymbol(parameter);
        const passedProps = signature.declaration && seeds.argumentsAt?.get(signatureKey(signature.declaration))?.props?.get(index);
        const caller = signature.declaration && seeds.argumentsAt?.get(signatureKey(signature.declaration));
        // The strings the program's calls pass for it (or its property): undefined for any.
        const method = signature.declaration?.name && ts.isIdentifier(signature.declaration.name) ? signature.declaration.name.text : undefined;
        const passed = find => {
          const texts = caller && find(caller);
          if (texts || texts === null) return texts ?? undefined;
          return seeds.argumentsAt && (caller || method && !seeds.argumentsAt.valueNames.has(method)) ? NO_TEXTS : undefined;
        };
        const passedFn = signature.declaration && seeds.argumentsAt?.get(signatureKey(signature.declaration))?.fns?.has(index) ? 'argument' : false;
        let facts = declaredPromise(declared, paramSlot(js, suffix), info) ?? fromType(declared, info, passedProps, passedFn, name => passed(caller => caller.propTexts.get(index)?.get(name)));
        // (A dictionary declared with values of several kinds: those the program's calls pass in one.)
        const held = caller?.held.get(index);
        for (const root of held ? recordsOf(facts) : []) {
          const { dict } = recordInfo(root);
          if (dict !== undefined && !read(dict).length) add(dict, [...held]);
        }
        // (Not from an annotation of the package's own code, which may name what nothing passes.)
        if (!facts.length && index === 0 && firstObject(signature) === 'RegExp') facts = ['regexp'];
        // A constrained generic such as T extends 'text' | 'bytes' still
        // identifies one runtime primitive kind.
        if (facts.every(fact => fact === 'undefined')) facts = withBound(facts, boundFacts(declared, passed(caller => caller.texts.get(index))));
        // The program's calls pass these strings only.
        else if (facts.some(textFact)) facts = withTexts([...facts], passed(caller => caller.texts.get(index)) ?? facts.texts);
        // `data: Inputs[T]`: what the program's calls pass.
        const given = !facts.length && caller?.given.get(index);
        if (given) {
          const named = list => {
            const kinds = [...list].filter(item => item !== 'array' && item !== 'promise');
            return kinds.includes('string') ? withTexts(kinds, passed(caller => caller.texts.get(index))) : kinds;
          };
          facts = named(given.kinds);
          const holder = (prefix, list) => {
            const id = slot(`given-${prefix}:` + paramSlot(js, suffix), 'argument');
            add(id, [...list]);
            facts.push(prefix + ':' + find(id));
          };
          if (given.kinds.has('array')) holder('array', given.elements);
          if (given.kinds.has('promise')) holder('promise', given.promised);
        }
        // `data: string | Promise<string>`: a promise the program's calls pass.
        const later = !given && declared.isUnion() && caller && declared.types.find(isPromiseType);
        const passes = later && caller.given.get(index);
        if (later && (passes === null || passes?.kinds.has('promise'))) facts = withTexts([...facts, ...declaredPromise(later, paramSlot(js, suffix), info) ?? []], facts.texts);
        const actual = signature.declaration && seeds.argumentsAt?.get(signatureKey(signature.declaration))?.params.get(index);
        // Only specialize mixed declarations that conflict in this lane.
        // Package-internal calls still contribute their own argument facts,
        // and the consumer is checked again against the emitted signature.
        if (actual && declared.isUnion() && (facts.some(f => /^(?:record|array):/u.test(f))
            || new Set(facts.filter(f => f.startsWith('lib:'))).size > 1)) {
          const selected = facts.filter(f => actual === 'array' ? f.startsWith('array:') : f === actual);
          if (selected.length === 1) facts = [...selected, ...facts.filter(isEmpty)];
        }
        add(paramSlot(js, suffix), facts);
        fromArgument(paramSlot(js, suffix), undefined, false, Boolean(seeds.argumentsAt && !caller && method && !seeds.argumentsAt.valueNames.has(method)));
        // An optional parameter (`opts?: Options`) may be left out.
        const declaration = parameter.valueDeclaration;
        if (declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer)) add(paramSlot(js, suffix), ['undefined']);
      });
    };
    // An interface with methods the declarations give to what a slot holds: whether it is one.
    const noteInterface = (item, slot, listed) => {
      if (!(item.flags & F.Object) || dtsClasses.has(item.symbol) || checker.isArrayType(item) || libraryName(item)) return false;
      const methods = checker.getPropertiesOfType(item).filter(prop => prop.flags & ts.SymbolFlags.Method);
      if (!methods.length) return false;
      const called = methods.flatMap(prop => checker.getTypeOfSymbol(prop).getCallSignatures()
        .filter(sig => sig.declaration && seeds.argumentsAt?.get(signatureKey(sig.declaration))?.sites.length)
        .map(signature => ({ key: prop.name, signature })));
      if (called.length) returnedInterfaces.push({ slot, listed, methods, called, seen: new Set() });
      if (item.symbol?.parent) interfaceResults.push({ symbol: item.symbol, slot, listed });
      return true;
    };
    // A private class can implement an exported interface. A record
    // inferred from the interface alone would lose the receiver identity.
    const seedResult = (signature, fn, info, suffix = '') => {
      const result = signature.getReturnType();
      const parts = result.isUnion() ? result.types : [result];
      for (const part of parts) {
        // `Promise<Results[K]>`: any of the results, of which the package's code tells what it
        // gives (and each call selects its own, see `selectedResult`).
        if (isPromiseType(part) && checker.getTypeArguments(part)[0]?.flags & (F.IndexedAccess | F.Conditional)
            && seeds.argumentsAt?.selected.some(item => signatureKey(item.decl) === signatureKey(signature.declaration))) continue;
        const promise = declaredPromise(part, returnSlot(fn, suffix), info);
        if (promise) {
          add(returnSlot(fn, suffix), promise);
          continue;
        }
        // (Also of the elements of an array: `filter(...): Entry[]`.)
        const listed = checker.isArrayType(part) && checker.getTypeArguments(part)[0];
        const item = listed || part;
        if (noteInterface(item, returnSlot(fn, suffix), listed ? 'array' : undefined)) continue;
        add(returnSlot(fn, suffix), fromType(part, info));
      }
    };
    // A generic format parameter may select unrelated return types. Keep
    // the original method for calls through values and nonliteral callers.
    // For a direct literal call, infer a copy from the selected body. No
    // assertion on its result and no extra promise reaction are needed.
    function seedLiteralCalls(signature, fn, info, key) {
      if (!signature.declaration?.typeParameters?.length || !ts.isFunctionExpression(fn)
          || !fn.parameters.length || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
          || info.base || subclassesOf(info).length || owners.get(fn)?.length !== 1 || readsArguments(fn)) return;
      const sites = seeds.argumentsAt?.get(signatureKey(signature.declaration))?.sites ?? [];
      const groups = new Map();
      for (const { name, count } of sites) {
        const call = name.parent.parent;
        if (!ts.isCallExpression(call) || name.text !== key || !count || count > fn.parameters.length) continue;
        const arg = strip(call.arguments[0]);
        if (!ts.isStringLiteralLike(arg)) continue;
        if (!groups.has(arg.text)) groups.set(arg.text, new Map());
        const counts = groups.get(arg.text);
        if (!counts.has(count)) counts.set(count, []);
        counts.get(count).push(name);
      }
      if (!groups.size || !selectsLiteral(fn)) return;
      if (!consumerCopies.has(fn)) consumerCopies.set(fn, { key, copies: new Map() });
      const { copies } = consumerCopies.get(fn);
      for (const [tag, counts] of groups) {
        for (const [count, calls] of counts) {
          const id = JSON.stringify([tag, count]);
          if (!copies.has(id)) {
            const index = copies.size;
            let name = key + 'AtTag' + index;
            while (info.members.has(name) || info.statics.has(name) || own.get(info).has(name)) name += 'X';
            copies.set(id, { key: name, count, suffix: '@format' + index, tag, index });
          }
          const copy = copies.get(id);
          for (const name of calls) consumerMethods.set(name, copy.key);
          seedSignature(signature, fn, info, copy.suffix, count);
          add(paramSlot(fn.parameters[0], copy.suffix), withTexts(['string'], new Set([tag])));
          for (const param of fn.parameters.slice(count)) add(paramSlot(param, copy.suffix), ['undefined']);
        }
      }
    }
    // Whether the package's own code uses a name only to call methods of it.
    const namesCalled = new Map();
    const onlyCalled = key => {
      if (!namesCalled.has(key)) {
        const used = node => ts.isStringLiteralLike(node) && node.text === key && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
          || ts.isPropertyAccessExpression(node) && node.name.text === key && !(ts.isCallExpression(node.parent) && node.parent.expression === node)
            && !(ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === K.EqualsToken)
          || ts.forEachChild(node, used);
        namesCalled.set(key, ![...model.modules.values()].some(({ source }) => used(source)));
      }
      return namesCalled.get(key);
    };
    const seedMethod = (signatures, fn, info, key) => {
      if (unused.has(fn)) return;
      if (signatures.length === 1) seedLiteralCalls(signatures[0], fn, info, key);
      const sites = signature => seeds.argumentsAt?.get(signatureKey(signature.declaration))?.sites ?? [];
      // Overloads the program calls with as many arguments, where the first is a string (or another
      // primitive) in some and an object of a built-in class in others (`file(/x/)`, `file('x')`).
      const callsWith = (signature, count) => sites(signature).some(site => site.count === count);
      const objects = count => {
        const kinds = signatures.filter(signature => callsWith(signature, count)).map(signature => firstObject(signature));
        return count && kinds.some(Boolean) && !kinds.includes(undefined)
          && signatures.some(signature => signature.getParameters().length >= count && firstObject(signature) === null);
      };
      const selectsCount = node => countRead(node, fn) || ts.forEachChild(node, selectsCount);
      // (`find(name: string)` and `find(name: RegExp)`, which the program never names: what the two
      // take and give is no evidence.)
      const unnamed = seeds.argumentsAt && !seeds.argumentsAt.valueNames.has(key) && signatures.every(signature => !sites(signature).length)
        && signatures.some(firstObject) && signatures.some(signature => firstObject(signature) === null);
      if (!seeds.argumentsAt || signatures.length < 2 || !ts.isFunctionExpression(fn)
          || fn.parameters.some(p => p.initializer || p.dotDotDotToken || !ts.isIdentifier(p.name))
          || signatures.some(sig => !sig.declaration || sig.getParameters().length > fn.parameters.length
            || sig.declaration.parameters.some(p => p.dotDotDotToken))
          || info.base || [...classes.values()].some(other => other.base === info)
          || !selectsCount(fn.body) && !signatures.some(signature => objects(signature.getParameters().length)) && !unnamed) return seedOverloads(signatures, fn, info);
      const copies = new Map();
      const supplied = new Set(signatures.flatMap(signature => sites(signature).map(site => site.count)));
      // A number of arguments the program never passes, of a method it only calls (or never names): the overloads
      // for it may give unrelated results, and are no evidence.
      const called = onlyCalled(key);
      const internal = count => !supplied.has(count) && !seeds.argumentsAt.valueNames.has(key);
      // (The primitive one the program does not call is there for the package's own calls.)
      const packageOnly = (signature, count) => supplied.has(count) && objects(count) && firstObject(signature) === null
        && !signatures.some(other => firstObject(other) === null && callsWith(other, count)) && !seeds.argumentsAt.valueNames.has(key);
      for (const signature of signatures) {
        const params = signature.getParameters();
        let min = params.length;
        while (min && params[min - 1].valueDeclaration?.questionToken) min--;
        for (let count = min; count <= params.length; count++) {
          // Calls in JavaScript contribute their argument types through
          // flowArguments. Only the signatures called from TypeScript
          // supply external evidence when the arity has known callers.
          const inside = internal(count) || packageOnly(signature, count);
          if (supplied.has(count) && !callsWith(signature, count) && !packageOnly(signature, count)
              || inside && copies.has(count)) continue;
          const object = supplied.has(count) && objects(count) ? firstObject(signature) : null;
          const suffix = '@argc' + count + (object ?? '');
          let name = key;
          if (count !== fn.parameters.length || object) {
            name = key + 'AtArity' + count + (object ?? '');
            while (info.members.has(name) || info.statics.has(name)) name += 'X';
          }
          // (Of one only the package calls, its calls and the code tell everything: it is left out
          // until one is found.)
          copies.set(object ? count + object : count, { key: name, count, suffix, object, internal: Boolean(inside) && (called || name !== key), uncalled: Boolean(inside) });
          if (inside) {
            for (const parameter of fn.parameters.slice(count)) add(paramSlot(parameter, suffix), ['undefined']);
            continue;
          }
          seedSignature(signature, fn, info, suffix, count);
          for (const parameter of fn.parameters.slice(count)) add(paramSlot(parameter, suffix), ['undefined']);
          seedResult(signature, fn, info, suffix);
        }
        for (const { name, count } of sites(signature)) {
          const copy = copies.get(objects(count) && firstObject(signature) ? count + firstObject(signature) : count);
          if (name.text === key && copy && copy.key !== key) consumerMethods.set(name, copy.key);
        }
      }
      methodCopies.set(fn, copies);
    };
    // A shorter signature supplies undefined for trailing parameters.
    const seedOverloads = (signatures, fn, info, constructor = false) => {
      unsplittable.add(fn);
      // The program's calls resolve to particular overloads: when they resolve to some only, the
      // others are no evidence (the package's own calls still contribute through its code).
      const called = signatures.filter(signature => signature.declaration && seeds.argumentsAt?.has(signatureKey(signature.declaration)));
      if (called.length) signatures = called;
      for (const signature of signatures) {
        seedSignature(signature, fn, info);
        for (const parameter of fn.parameters.slice(signature.getParameters().length)) add(paramSlot(parameter), ['undefined']);
        if (!constructor) seedResult(signature, fn, info);
      }
    };
    // A factory can return a private implementation through a public
    // interface. Follow the actual return slot, including its arity copy,
    // without assigning one global implementation to the interface.
    const seeded = new Map();
    // Overloads that each name the string of the first argument (`on('data', ...)`, `on('end', ...)`):
    // evidence for the copy of the method for that string (see `taggedMethods`), which the
    // program's calls name. Whether they are such overloads.
    const taggedSeeds = new Set();
    const seedTagged = (signature, signatures, fn, info, key) => {
      if (seeds.untagged?.has(fn)) return false;
      const tagOf = item => {
        const [first] = item.getParameters();
        const type = first && checker.getTypeOfSymbol(first);
        return type?.isStringLiteral() ? type.value : undefined;
      };
      if (signatures.length < 2 || signatures.some(item => tagOf(item) === undefined)
          || seeds.argumentsAt.valueNames.has(key)) return false;
      const copies = taggedMethods?.get(fn);
      if (!copies) {
        if (!programTags.has(fn)) programTags.set(fn, new Set());
        programTags.get(fn).add(tagOf(signature));
        return true;
      }
      const copy = copies.get(tagOf(signature));
      if (!copy || taggedSeeds.has(signature)) return Boolean(copy);
      taggedSeeds.add(signature);
      seedSignature(signature, fn, info, copy.suffix);
      for (const { name } of seeds.argumentsAt.get(signatureKey(signature.declaration))?.sites ?? []) {
        if (name.text === key && copy.key !== key) consumerMethods.set(name, copy.key);
      }
      return true;
    };
    seedReturnedMethods = () => {
      for (const { slot, listed, methods, called, seen } of returnedInterfaces) {
        const held = heldBy(slot, listed);
        for (const info of classesOf(held)) {
          if (seen.has(info)) continue;
          seen.add(info);
          if (!methods.every(prop => model.findMember(info, prop.name)?.kind === 'method')) continue;
          for (const { key, signature } of called) {
            const { fn } = model.findMember(info, key);
            if (seedTagged(signature, called.filter(item => item.key === key).map(item => item.signature), fn, info, key)) continue;
            // A method may return its own interface or another factory.
            if (!seeded.has(fn)) seeded.set(fn, new Set());
            const done = seeded.get(fn);
            if (done.has(signature)) continue;
            done.add(signature);
            seedLiteralCalls(signature, fn, info, key);
            seedOverloads([signature], fn, info);
          }
        }
      }
    };
    for (const { runtime, target } of pairs) {
      if (runtime.kind === 'class' && target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) {
        const info = runtime.info;
        if (target.flags & ts.SymbolFlags.Value) {
          seedOverloads(checker.getTypeOfSymbol(target).getConstructSignatures(), info.decl, info, true);
          // Static methods on a class or its declared constructor value.
          for (const property of checker.getPropertiesOfType(checker.getTypeOfSymbol(target))) {
            const member = info.statics.get(property.name);
            if (member?.kind === 'method') seedMethod(checker.getTypeOfSymbol(property).getCallSignatures(), member.fn, info, property.name);
          }
        }
        const instance = checker.getDeclaredTypeOfSymbol(target);
        for (const property of checker.getPropertiesOfType(instance)) {
          const type = checker.getTypeOfSymbol(property);
          const member = model.findMember(info, property.name);
          if (member?.kind === 'method') {
            seedMethod(type.getCallSignatures(), member.fn, info, property.name);
          } else if (member?.kind === 'accessor') {
            if (member.get) add(returnSlot(member.get), fromType(type, info));
            if (member.set?.parameters[0]) add(paramSlot(member.set.parameters[0]), fromType(type, info));
            if (member.set?.parameters[0]) fromArgument(paramSlot(member.set.parameters[0]), undefined);
          } else {
            const owner = declaringClass(info, property.name);
            if (owner) {
              add(propertySlot(owner, property.name), fromType(type, info, undefined, true));
              // (The values of a dictionary: `entries: { [name: string]: Entry }`.)
              const values = checker.getIndexInfosOfType(type).find(item => item.keyType.flags & F.String)?.type;
              if (values && !checker.getPropertiesOfType(type).length) noteInterface(values, propertySlot(owner, property.name), 'dictionary');
            }
          }
        }
      // A function declared as such, or as a constant of a function type (`declare const f: (x) => y`).
      } else if (runtime.kind === 'function' && target.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable)) {
        const signatures = checker.getTypeOfSymbol(target).getCallSignatures();
        if (!signatures.length) continue;
        seedOverloads(signatures, runtime.decl);
        useAsValue(runtime.decl);
      }
    }
  }

  // ---- Seeds from the checker: JSDoc annotations and types it infers without `any` ----
  const functionNodes = [];
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (isFunctionNode(node) && node.body) functionNodes.push(node);
      ts.forEachChild(node, visit);
    })(module.source);
  }
  const ownerOf = fn => owners.get(fn)?.[0]?.info;
  // The functions some walked `return` of which gives a value of known kinds, or an unknown one.
  const knownReturns = new Set();
  const unknownReturns = new Set();
  // Every copy of a function starts from these facts, except the parameters of a specialized
  // copy: they take the facts of its own call (a JSDoc `{string | number}` would undo it).
  function mixedValues(facts) {
    return new Set(facts.filter(fact => PRIMITIVES.includes(fact) || fact.startsWith('lib:'))).size > 1;
  }
  const checkerSeeds = new Map();
  function seedFunction(fn, s) {
    if (methodCopies.has(fn) || s && consumerCopies.has(fn)) return;
    const seeds = checkerSeeds.get(fn);
    if (!seeds) return;
    if (!s || !specializable(fn)) {
      fn.parameters.forEach((parameter, index) => {
        add(paramSlot(parameter, s), annotated(seeds.params[index]));
        if (seeds.params[index]?.length) fromArgument(paramSlot(parameter, s), undefined, true);
      });
    }
    if (!inferredResults.has(fn)) add(returnSlot(fn, s), annotated(seeds.result));
  }
  for (const fn of functionNodes) {
    const params = fn.parameters.map(parameter => {
      const type = checker.getTypeAtLocation(parameter);
      const owner = ownerOf(fn);
      // A private constructor receives only package arguments. Its JSDoc
      // union may describe the public inputs before a factory converts them.
      const facts = hasAny(type) ? [] : fromType(type, owner);
      if (owner?.decl === fn && type.isUnion() && mixedValues(facts) && !programCallable(owner.symbol)) return [];
      return facts;
    });
    const signature = checker.getSignatureFromDeclaration(fn);
    const returned = signature && checker.getReturnTypeOfSignature(signature);
    // `void` (a result the checker takes from a callee without a value, such as one that only
    // throws) is no evidence, alone or in a union: inference follows the callee itself.
    const members = !returned || hasAny(returned) ? [] : returned.isUnion() ? returned.types : [returned];
    // The checker may identify a feature-test fallback as the constructor
    // of a required module. A return of the actual built-in Promise has
    // stronger evidence from the evaluated module and executor below.
    const result = isAsync(fn) || members.some(isPromiseType)
      ? [] : members.filter(member => !(member.flags & F.Void)).flatMap(member => fromType(member, ownerOf(fn)));
    checkerSeeds.set(fn, { params, result });
    seedFunction(fn, '');
  }
  // A property declared only by `this.key = value` assignments without a JSDoc type, which the
  // checker types as the union of the assigned values: inference follows those values itself,
  // flow-sensitively, so a union of primitives or library values there (`this.message = messageOrCode` of a
  // `{number | string}` parameter in a branch that only sees strings) is no evidence.
  function expandoUnion(property, type) {
    return mixedValues(fromType(type)) && property.declarations?.length > 0 && property.declarations.every(decl => {
      const assignment = ts.isBinaryExpression(decl) ? decl : ts.isPropertyAccessExpression(decl) && ts.isBinaryExpression(decl.parent)
        && decl.parent.left === decl ? decl.parent : undefined;
      return assignment && assignment.operatorToken.kind === K.EqualsToken && strip(assignment.left).kind === K.PropertyAccessExpression
        && strip(assignment.left).expression.kind === K.ThisKeyword && !ts.getJSDocTypeTag(assignment.parent);
    });
  }
  for (const info of classes.values()) {
    const instance = checker.getDeclaredTypeOfSymbol(info.recordOrigin ?? info.symbol);
    for (const key of own.get(info)) {
      const property = checker.getPropertyOfType(instance, key);
      const type = property && checker.getTypeOfSymbol(property);
      if (type && !hasAny(type) && declaringClass(info, key) === info && !expandoUnion(property, type)) {
        add(propertySlot(info, key), annotated(fromType(type, info)));
      }
    }
  }
  // ---- Resolution ----
  const failures = new Map();
  // The facts of the receiver of each property access, from the last round.
  const receivers = new Map();
  const constructorArgs = new Map();
  // Every copy of the code contributes.
  const noteReceiver = (node, list) => receivers.set(node, [...new Set([...(receivers.get(node) ?? []), ...list])]);
  function note(node, kind) {
    const key = where(node) + ' ' + kind;
    if (!failures.has(key)) failures.set(key, { node, kind });
  }

  function functionConstant(node) {
    const base = strip(node.expression);
    return ts.isIdentifier(base) ? model.functions.get(valueAt(base))?.constants?.get(node.name.text) : undefined;
  }

  // The function declarations an identifier or property names, through imports.
  function functionAt(node) {
    const symbol = valueAt(node);
    if (model.functions.has(symbol)) return model.functions.get(symbol).decl;
    const decl = symbol?.valueDeclaration;
    if (!decl) return undefined;
    if (ts.isFunctionDeclaration(decl) && !classes.has(symbol)) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer && isFunctionNode(strip(decl.initializer))) return strip(decl.initializer);
    return undefined;
  }

  // The class a property read always yields as a constructor value (every class the receiver
  // may be stores only that one constructor there), or undefined.
  function constructorRead(node, context) {
    const facts = typeOf(node, context);
    return facts.length === 1 && facts[0].startsWith('ctor:') ? classByOrder.get(Number(facts[0].slice(5))) : undefined;
  }
  function constructorProperty(node) {
    const key = node.name.text;
    const instances = classesOf(receivers.get(node) ?? []);
    if (!instances.length || instances.length !== (receivers.get(node) ?? []).length) return undefined;
    const found = new Set(instances.map(info => {
      const owner = declaringClass(info, key);
      const facts = owner && !isHoisted(owner, key) ? read(propertySlot(owner, key)) : [];
      return facts.length === 1 && facts[0].startsWith('ctor:') ? facts[0] : undefined;
    }));
    const [fact] = found;
    return found.size === 1 && fact ? classByOrder.get(Number(fact.slice(5))) : undefined;
  }

  const forwardedCalls = new WeakMap();
  // Argument counts each function is called with (-1: a spread), in every copy.
  const argumentCounts = new Map();
  const uncalledHandlers = new Map();
  // `f.apply(this, arguments)` in a strict-mode function whose parameters are plain names: the
  // enclosing function, when no parameter is assigned before the call. (`arguments` is then
  // exactly the parameters when every call passes one argument per parameter; see
  // `forwardsExactly`.) `f` must not use `this`.
  function forwardedArguments(node) {
    const callee = strip(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'apply' || node.arguments.length !== 2
        || strip(node.arguments[0]).kind !== K.ThisKeyword || !ts.isIdentifier(strip(node.arguments[1]))
        || strip(node.arguments[1]).text !== 'arguments') return undefined;
    const enclosing = ts.findAncestor(node.parent, parent => isFunctionNode(parent) && !ts.isArrowFunction(parent));
    const module = enclosing && [...model.modules.values()].find(item => item.source === enclosing.getSourceFile());
    if (!enclosing || !module?.strict || enclosing.parameters.some(p => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer)) return undefined;
    const target = strip(callee.expression);
    const fn = ts.isIdentifier(target) ? functionAt(target) : undefined;
    if (!fn || usesThis(fn)) return undefined;
    const names = new Set(enclosing.parameters.map(p => checker.getSymbolAtLocation(p.name)));
    let written = false;
    (function visit(child) {
      if (written || child.pos >= node.pos) return;
      if (ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind) && ts.isIdentifier(strip(child.left))
          && names.has(checker.getSymbolAtLocation(strip(child.left))) && child.end <= node.pos) written = true;
      if ((ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) && ts.isIdentifier(strip(child.operand))
          && names.has(checker.getSymbolAtLocation(strip(child.operand)))) written = true;
      ts.forEachChild(child, visit);
    })(enclosing.body);
    if (written || ts.findAncestor(node, parent => parent !== enclosing && ts.isIterationStatement(parent, false)
        && parent.pos >= enclosing.pos)) return undefined;
    return enclosing;
  }

  function classesOf(list) {
    return list.filter(fact => fact.startsWith('class:')).map(fact => classByOrder.get(Number(fact.slice(6))));
  }

  // Methods a call on an instance of `info` may run: its own (or inherited) and overrides.
  function methodsOf(info, key) {
    const found = [];
    const member = model.findMember(info, key);
    if (member) found.push(member);
    for (const sub of subclassesOf(info)) {
      const override = sub.members.get(key);
      if (override) found.push({ ...override, owner: sub });
    }
    return found;
  }

  // `suffixes`: the copies of `fn` that receive the arguments.
  const paramLiterals = new Map();
  function noteParamLiteral(id, lit) {
    const cur = paramLiterals.get(id);
    if (cur === null) return;
    if (lit === undefined) {
      if (cur !== null) {
        paramLiterals.set(id, null);
        changed = true;
      }
      return;
    }
    if (!cur) {
      paramLiterals.set(id, new Set([lit]));
      changed = true;
    } else if (!cur.has(lit)) {
      cur.add(lit);
      changed = true;
    }
  }
  function constantStringKey(node, context) {
    if (!node) return undefined;
    node = strip(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) {
      const sym = symbolAt(node);
      const decl = sym?.valueDeclaration;
      if (decl && ts.isParameter(decl) && !assignedVars.has(sym)) {
        const lits = paramLiterals.get(paramSlot(decl, sfx(node, context)));
        if (lits && lits.size === 1) return [...lits][0];
      }
      return undefined;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
      const left = constantStringKey(node.left, context);
      const right = constantStringKey(node.right, context);
      if (left !== undefined && right !== undefined) return left + right;
    }
    return undefined;
  }
  // What a value that was thrown brings to a parameter or property it is given to: a catch
  // binding, or the parameter of a rejection handler written in place, which any value may reach.
  const rejectionParameters = new Set();
  function orCaught(node, list) {
    if (list.length) return list;
    const bare = strip(node);
    const declaration = ts.isIdentifier(bare) && symbolAt(bare)?.valueDeclaration;
    return declaration && (ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent)
      || rejectionParameters.has(declaration)) ? ['caught'] : list;
  }
  function flowArguments(fn, args, context, suffixes = [''], callback = false) {
    if (!argumentCounts.has(fn)) argumentCounts.set(fn, new Set());
    argumentCounts.get(fn).add(args.some(ts.isSpreadElement) ? -1 : args.length);
    if (callback) {
      const { counts } = callbackGroup(fn, suffixes[0]);
      const count = args.some(ts.isSpreadElement) ? -1 : args.length;
      if (!counts.has(count)) {
        counts.add(count);
        changed = true;
      }
    }
    const parameters = methodParameters(fn);
    args.forEach((argument, index) => {
      const value = orCaught(argument, typeOf(argument, context));
      const parameter = parameters[index];
      if (callback) add(callbackPosition(fn, suffixes[0], index), value);
      if (TRACE) tracing = argument;
      if (parameter && !parameter.dotDotDotToken) {
        const lit = constantStringKey(argument, context);
        let argValue = value;
        const bare = strip(argument);
        if (ts.isBinaryExpression(bare) && bare.operatorToken.kind === K.BarBarToken) {
          const seeded = checkerSeeds.get(fn)?.params[index];
          const seededClasses = seeded && classesOf(seeded);
          if (seededClasses?.length === 1) {
            const sub = seededClasses[0];
            const leftClasses = classesOf(typeOf(bare.left, context));
            const rightClasses = classesOf(typeOf(bare.right, context));
            if (leftClasses.length === 1 && leftClasses[0] === sub
                && rightClasses.length === 1 && rightClasses[0] !== sub && chain(sub).includes(rightClasses[0])) {
              argValue = ['class:' + sub.order];
              narrowedOrs.set(nodeId(bare) + sfx(bare, context), { sub, base: rightClasses[0] });
            }
          }
        }
        for (const s of suffixes) {
          add(paramSlot(parameter, s), argValue);
          fromArgument(paramSlot(parameter, s), argument);
          noteParamLiteral(paramSlot(parameter, s), lit);
        }
      }
    });
    // A parameter without an argument is `undefined`.
    parameters.forEach((parameter, index) => {
      if (index >= args.length && !parameter.initializer && !parameter.dotDotDotToken) {
        for (const s of suffixes) {
          add(paramSlot(parameter, s), ['undefined']);
          fromArgument(paramSlot(parameter, s), 'missing');
        }
      }
    });
  }

  const stringType = () => checker.getApparentType(checker.getStringType());
  function builtinResult(base, name) {
    const property = checker.getPropertyOfType(base, name);
    if (!property) return [];
    const type = checker.getTypeOfSymbol(property);
    const signature = type.getCallSignatures()[0];
    const result = signature ? signature.getReturnType() : type;
    if (libraryName(base) === 'Blob' && isPromiseType(result)) {
      const id = slot('blob-result:' + name, 'fulfillment');
      const [inner] = checker.getTypeArguments(result);
      add(id, name === 'arrayBuffer' ? ['lib:ArrayBuffer'] : fromType(inner));
      return ['promise:' + find(id)];
    }
    return fromType(result);
  }

  // The element slot of an array: a use other than a positional read or `length` (`positional`)
  // makes a tuple a plain array.
  function arrayElement(list, positional = false) {
    const array = list.find(fact => fact.startsWith('array:'));
    if (array === undefined) return undefined;
    if (!positional) breakTuple(Number(array.slice(6)));
    return Number(array.slice(6));
  }

  // `secondFacts`: the facts of the callback's second parameter (an index; for `sort`, the other
  // element: pass 'element').
  function callbackFlow(callback, element, context, extra = [], secondFacts = ['number']) {
    const secondFlow = (parameter, s) => {
      if (secondFacts !== 'element') add(paramSlot(parameter, s), secondFacts);
      else if (element !== undefined) unify(paramSlot(parameter, s), element);
    };
    callback = callback && strip(callback);
    if (callback && !ts.isFunctionExpression(callback) && !ts.isArrowFunction(callback)) {
      // A function value (a parameter, a variable): each function it may hold is called.
      const held = functionsOf(typeOf(callback, context));
      for (const { node: fn, s } of held) {
        for (const parameter of fn.parameters) fromArgument(paramSlot(parameter, s), undefined);
        const [first, second] = fn.parameters;
        if (first && element !== undefined) unify(paramSlot(first, s), element);
        if (second) secondFlow(second, s);
        extra.forEach((facts, index) => {
          const parameter = fn.parameters[index + 2];
          if (parameter) add(paramSlot(parameter, s), facts);
        });
      }
      for (const other of held.slice(1)) unify(returnSlot(held[0].node, held[0].s), returnSlot(other.node, other.s));
      return held.length ? returnSlot(held[0].node, held[0].s) : undefined;
    }
    if (!callback || !(ts.isFunctionExpression(callback) || ts.isArrowFunction(callback))) return undefined;
    const s = sfx(callback, context);
    for (const parameter of callback.parameters) fromArgument(paramSlot(parameter, s), undefined);
    const [first, second] = callback.parameters;
    if (first && element !== undefined) unify(paramSlot(first, s), element);
    if (second) secondFlow(second, s);
    extra.forEach((facts, index) => {
      const parameter = callback.parameters[index + 2];
      if (parameter) add(paramSlot(parameter, s), facts);
    });
    walkFunction(callback, ts.isArrowFunction(callback) ? context.thisClasses : [], context.spec, ts.isArrowFunction(callback) ? context.receiver : undefined);
    return returnSlot(callback, s);
  }

  // `a.indexOf(x)` (`lastIndexOf`, `includes`) with an `x` that may be null or undefined:
  // the array element and the argument's facts.
  const searches = new Map();
  function arrayMethod(receiver, name, node, context) {
    const element = arrayElement(receiver);
    const args = node.arguments;
    if (['push', 'unshift', 'pop', 'shift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin'].includes(name)) mutates(receiver);
    switch (name) {
      case 'fill': {
        const inputs = args.map(argument => typeOf(argument, context));
        if (element !== undefined && inputs.length) add(element, inputs[0]);
        return receiver.filter(fact => fact.startsWith('array:'));
      }
      case 'push': case 'unshift':
        for (const argument of args) {
          const value = typeOf(argument, context);
          flowsFrom(argument, value, node);
          if (element !== undefined) add(element, value);
        }
        return ['number'];
      case 'pop': case 'shift':
        return element === undefined ? [] : [...read(element), 'undefined'];
      case 'indexOf': case 'lastIndexOf': case 'includes': {
        const facts = args.map(argument => typeOf(argument, context));
        if (args.length === 1 && element !== undefined && facts[0].some(isEmpty)) searches.set(nodeId(node) + sfx(node, context), { element, facts: facts[0] });
        return [name === 'includes' ? 'boolean' : 'number'];
      }
      case 'join':
        for (const argument of args) typeOf(argument, context);
        return ['string'];
      case 'slice': case 'concat': case 'reverse': case 'splice':
        for (const argument of args) {
          const value = typeOf(argument, context);
          if (name === 'concat' && arrayElement(value) !== undefined && element !== undefined) unify(element, arrayElement(value));
        }
        return receiver.filter(fact => fact.startsWith('array:'));
      case 'sort': case 'filter': case 'forEach': case 'some': case 'every': case 'find': case 'findIndex': {
        callbackFlow(args[0], element, context, [], name === 'sort' ? 'element' : undefined);
        if (name === 'filter' || name === 'sort') return receiver.filter(fact => fact.startsWith('array:'));
        if (name === 'find') return element === undefined ? [] : [...read(element), 'undefined'];
        if (name === 'findIndex') return ['number'];
        if (name === 'forEach') return ['undefined'];
        return ['boolean'];
      }
      case 'map': {
        const result = callbackFlow(args[0], element, context);
        if (result === undefined) return [];
        const out = elementSlot(node, sfx(node, context));
        unify(out, result);
        return ['array:' + out];
      }
      default:
        for (const argument of args) typeOf(argument, context);
        note(node, 'unsupported array method: ' + name);
        return [];
    }
  }

  // The facts of a name: a parameter, local, module variable, function or constructor.
  function bindingFacts(symbol, node, context) {
    const resolved = model.resolve(symbol);
    const decl = resolved?.valueDeclaration;
    if (resolved && classes.has(resolved)) return ['ctor:' + classes.get(resolved).order];
    if (decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl))) return read(symbolSlot(resolved, node ?? decl, sfx(decl, context)));
    if (decl && isFunctionNode(decl)) {
      useAsValue(decl, context);
      return [fnFact(decl, sfx(decl, context))];
    }
    return checkerFacts(node);
  }

  // ---- Flow narrowing ----
  // A read of a local, parameter or one-level property path (`x`, `this.x`, `o.x`) sees only
  // the facts its enclosing guards allow, as TypeScript's narrowing does: `typeof`, `==`/`===`
  // against `null` and `undefined`, truthiness, `instanceof`, `!`, `&&`, `||`, conditionals,
  // loop conditions and an earlier `if (guard) return/throw/break/continue;` in the same block.
  // A guard counts only while nothing in its region assigns the reference. The emitted
  // TypeScript is checked with the checker's own narrowing, so a guard missed here only loses
  // precision.
  const refOf = byNode(expression => {
    expression = strip(expression);
    if (ts.isIdentifier(expression)) {
      if (expression.text === 'undefined') return undefined;
      const symbol = model.resolve(symbolAt(expression));
      const decl = symbol?.valueDeclaration;
      return decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl)) ? { symbol } : undefined;
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const base = strip(expression.expression);
      if (base.kind === K.ThisKeyword) return { base: 'this', key: expression.name.text };
      const inner = (ts.isIdentifier(base) || ts.isPropertyAccessExpression(base) && !base.questionDotToken) && refOf(base);
      // (`state.head.extra`: a property of what another reference holds.)
      return inner ? { base: inner.symbol ?? inner, deep: !inner.symbol, key: expression.name.text } : undefined;
    }
    return undefined;
  });
  const sameRef = (a, b) => a && b && (a.symbol ? a.symbol === b.symbol : a.key === b.key && (a.deep && b.deep ? sameRef(a.base, b.base) : a.base === b.base));
  // Whether `region` may change the reference before `use` reads it: an assignment that ends
  // before the read, or one in a loop inside `region` that also contains the read (a later
  // iteration reaches the read again). Without `use`, any assignment in `region`.
  // Whether evaluating `region` (up to `use`, when given) may run code other than its own
  // operators: a call, `new`, a tagged template, `delete`, `await`, `yield`, or a property
  // access by a name some class declares an accessor for (nested functions are only created).
  function runsCode(region, use) {
    let found = false;
    (function visit(node) {
      if (found || use && node.pos >= use.pos) return;
      if (node !== region && isFunctionNode(node)) return;
      // An expression containing the read (`f(a.k)`) runs only after it.
      const around = use && node.pos <= use.pos && node.end >= use.end;
      if (!around && (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)
          || ts.isDeleteExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)
          || (ts.isPropertyAccessExpression(node) && accessorNamed(node.name.text))
          || ts.isElementAccessExpression(node))) {
        found = true;
        return;
      }
      ts.forEachChild(node, visit);
    })(region);
    return found;
  }
  // The part of a statement evaluated on paths that continue past it: only the condition of an
  // `if` without `else` whose branch never completes.
  function reaching(statement) {
    return ts.isIfStatement(statement) && !statement.elseStatement && neverCompletes(statement.thenStatement) ? statement.expression : statement;
  }
  function accessorNamed(key) {
    return [...classes.values()].some(info => info.members.get(key)?.kind === 'accessor');
  }
  // Narrowing asks about the same blocks on every inference pass. The
  // writes are syntactic, while whether they reach a particular use is not.
  const regionWrites = new WeakMap();
  const computedWrite = Symbol('computed property');
  function writesIn(region) {
    if (regionWrites.has(region)) return regionWrites.get(region);
    const sites = new Map();
    (function visit(node) {
      let target;
      const loop = ts.isForInStatement(node) || ts.isForOfStatement(node);
      const assignment = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind);
      if (assignment) target = strip(node.left);
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) target = node.name;
      else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
      else if (loop && !ts.isVariableDeclarationList(node.initializer)) target = strip(node.initializer);
      if (target) {
        const key = ts.isIdentifier(target) ? model.resolve(checker.getSymbolAtLocation(target))
          : ts.isPropertyAccessExpression(target) ? target.name.text
            : assignment && ts.isElementAccessExpression(target) ? computedWrite : undefined;
        if (key !== undefined) {
          if (!sites.has(key)) sites.set(key, []);
          sites.get(key).push(node);
        }
      }
      ts.forEachChild(node, visit);
    })(region);
    regionWrites.set(region, sites);
    return sites;
  }
  // Whether `node` is in the branch of an `if` (or conditional expression) that runs instead of
  // the one a later `use` is in.
  function otherArm(node, use) {
    for (let child = use; child.parent && !isFunctionNode(child); child = child.parent) {
      const { parent } = child;
      const arm = ts.isIfStatement(parent) && child === parent.elseStatement ? parent.thenStatement
        : ts.isConditionalExpression(parent) && child === parent.whenFalse ? parent.whenTrue : undefined;
      if (arm && node.pos >= arm.pos && node.end <= arm.end) return true;
    }
    return false;
  }
  function assigns(region, ref, use) {
    const loops = [];
    if (use) {
      for (let node = use.parent; node; node = node.parent) {
        if (ts.isIterationStatement(node, false)) loops.push(node);
        if (node === region) break;
      }
    }
    const sites = writesIn(region);
    const reaches = node => !(ts.isVariableDeclaration(node) && !node.initializer)
      && (!use || node.end <= use.pos && !otherArm(node, use) || ts.isForInStatement(node) || ts.isForOfStatement(node)
        || loops.some(loop => node.pos >= loop.pos && node.end <= loop.end));
    const hits = key => sites.get(key)?.some(reaches) ?? false;
    if (ref.symbol) return hits(ref.symbol);
    for (let held = ref; ; held = held.base) {
      if (hits(held.key)) return true;
      if (!held.deep) return hits(computedWrite) || held.base !== 'this' && hits(held.base);
    }
  }
  // Operators that convert both operands to numbers (`+` only when neither is a string).
  const NUMERIC_OPERATORS = new Set([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken,
    K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.AmpersandToken, K.BarToken,
    K.CaretToken, K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken]);
  const optionalNumeric = facts => facts.includes('undefined')
    && facts.every(fact => fact === 'number' || fact === 'undefined');
  const nanOperands = new Set();
  const mixedIndexKeys = new Set();
  // Arrays can also have an ordinary property named "undefined". Track it
  // separately from indexed storage when a fresh local never escapes and
  // its only uses are numeric lookups, updates and length reads.
  const localIndexUses = new Map();
  const fieldIndexUses = new Map();
  const indexFields = new Map();
  const numericKeys = new Set();
  const nonNumericKeys = new Set();

  // An initialized field can keep its named property on the owning object
  // as long as the field always names that allocation. A callee may borrow
  // the bytes for numeric lookups, but cannot retain or inspect the object.
  function borrowsElements(call, argument) {
    const index = call.arguments.indexOf(argument);
    if (index < 0 || call.arguments.some(ts.isSpreadElement)) return false;
    const targets = [...callTargets.values()].filter(site => site.call === call);
    if (!targets.length) return false;
    return targets.every(site => site.complete && site.fns.size && [...site.fns].every(fn => {
      const parameter = fn.parameters[index];
      if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || !fn.body || readsArguments(fn)) return false;
      const symbol = checker.getSymbolAtLocation(parameter.name);
      const escapes = node => {
        if (ts.isIdentifier(node) && node.text === parameter.name.text) {
          const parent = node.parent;
          if (ts.isShorthandPropertyAssignment(parent)) return true;
          if (symbolAt(node) === symbol) {
            if (parent.expression !== node || enclosingFunction(node) !== fn) return true;
            if (ts.isElementAccessExpression(parent)) return !numericKeys.has(parent) || nonNumericKeys.has(parent);
            return !ts.isPropertyAccessExpression(parent) || parent.name.text !== 'length';
          }
        }
        return ts.forEachChild(node, escapes);
      };
      return !escapes(fn.body);
    }));
  }

  function fixedField(info, key) {
    if (info.base || subclassesOf(info).length || info.members.has(key) || !definitelyAssigned(info).has(key)) return false;
    if ([...instanceCopies.values()].some(copy => copy.info === info && copy.fields.includes(key))) return false;
    let initialized = false;
    for (const [node, facts] of receivers) {
      if (!ts.isPropertyAccessExpression(node) || node.name.text !== key || !classesOf(facts).includes(info)) continue;
      if (facts.length !== 1 || node.questionDotToken) return false;
      const use = node.parent;
      if (ts.isBinaryExpression(use) && use.left === node && use.operatorToken.kind === K.EqualsToken
          && node.expression.kind === K.ThisKeyword && enclosingFunction(node) === info.decl
          && ts.isExpressionStatement(use.parent) && use.parent.parent === info.decl.body
          && ts.isNewExpression(strip(use.right)) && !initialized) {
        initialized = true;
      } else if (ts.isElementAccessExpression(use) && use.expression === node && !use.questionDotToken) {
        if (nonNumericKeys.has(use) && !fieldIndexUses.has(use)) return false;
      } else if (ts.isPropertyAccessExpression(use) && use.expression === node && use.name.text === 'length') {
        continue;
      } else if (!ts.isCallExpression(use) || !borrowsElements(use, node)) return false;
    }
    return initialized;
  }
  function noteIndex(access, object, index, context, write) {
    if (!object.length) return;
    if (model.inBounds(access)) {
      numericKeys.add(access);
      return;
    }
    const numeric = index.length > 0 && index.every(f => f === 'number' || f === 'undefined');
    const missing = index.includes('undefined') || isUnchecked(access.argumentExpression, context);
    if (!numeric || missing) nonNumericKeys.add(access);
    else numericKeys.add(access);
    if (object.length !== 1) return;
    const field = access.expression;
    if (ts.isPropertyAccessExpression(field) && numeric && missing && object[0].startsWith('lib:')
        && INDEXED_LIBRARIES.has(object[0].slice(4))) {
      if (!fieldIndexUses.has(access)) fieldIndexUses.set(access, new Map());
      fieldIndexUses.get(access).set(sfx(access, context), write);
    }
    if (!ts.isIdentifier(field)) return;
    const fact = object[0];
    if (!(fact.startsWith('array:') || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) return;
    const symbol = checker.getSymbolAtLocation(access.expression);
    const decl = symbol?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer
        || !ts.isVariableStatement(decl.parent.parent) || !ts.isBlock(decl.parent.parent.parent)) return;
    const fresh = strip(decl.initializer);
    if (!ts.isNewExpression(fresh) && !ts.isArrayLiteralExpression(fresh)) return;
    const suffix = sfx(access, context);
    const key = nodeId(decl) + suffix;
    if (!localIndexUses.has(key)) localIndexUses.set(key, { decl, symbol, fact, suffix, accesses: new Set() });
    const local = localIndexUses.get(key);
    if (!index.every(f => f === 'number' || f === 'undefined')) local.invalid = true;
    const update = access.parent;
    const numericStep = fact.startsWith('array:') && (ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
      && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken);
    if (numericStep || missing) {
      local.accesses.add(access);
      if (write) local.written = true;
    }
  }
  function canLower(use) {
    if (!writes(use)) return true;
    const parent = use.parent;
    return ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken
      || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent);
  }
  function indexStorage() {
    const storage = new Map();
    const remember = (access, suffix, spec) => {
      storage.set(nodeId(access) + suffix, spec);
      nanOperands.delete(nodeId(access.argumentExpression) + suffix);
      const key = strip(access.argumentExpression);
      if (ts.isElementAccessExpression(key)) storedElements.add(nodeId(key) + suffix);
    };
    const candidates = new Map();
    for (const [access, uses] of fieldIndexUses) {
      const field = access.expression;
      const [info] = classesOf(receivers.get(field) ?? []);
      if (!info) continue;
      const key = field.name.text;
      const id = propertySlot(info, key);
      if (!candidates.has(id)) candidates.set(id, { info, key, uses: [], written: false });
      const entry = candidates.get(id);
      for (const [suffix, write] of uses) {
        entry.uses.push({ access, suffix });
        entry.written ||= write;
      }
    }
    for (const { info, key, uses, written } of candidates.values()) {
      if (!written || !fixedField(info, key) || uses.some(({ access }) => !canLower(access))) continue;
      const names = [...own.get(info), ...info.members.keys()];
      let name = 'tsrIndex_' + key;
      while (names.some(n => n.startsWith(name))) name += '_';
      const spec = { name, field: key };
      if (!indexFields.has(info)) indexFields.set(info, []);
      indexFields.get(info).push(spec);
      for (const { access, suffix } of uses) remember(access, suffix, spec);
    }
    for (const local of localIndexUses.values()) {
      if (!local.written || local.invalid) continue;
      const { decl, symbol, suffix, fact, accesses } = local;
      const fn = enclosingFunction(decl);
      if (!fn || symbol.declarations?.length !== 1) continue;
      const sparse = fact.startsWith('array:');
      if (sparse && !read(Number(fact.slice(6))).every(f => f === 'number')) continue;
      const fresh = strip(decl.initializer);
      const sized = sparse && ts.isNewExpression(fresh);
      if (sized && (fresh.arguments?.length !== 1 || ts.isSpreadElement(fresh.arguments[0]))) continue;
      const unsafe = node => {
        if (ts.isIdentifier(node) && node !== decl.name && node.text === decl.name.text) {
          const use = node.parent;
          const binding = ts.isShorthandPropertyAssignment(use)
            ? checker.getShorthandAssignmentValueSymbol(use) : symbolAt(node);
          if (binding !== symbol) return false;
          if (enclosingFunction(node) !== fn || node.pos < decl.end || use.expression !== node) return true;
          if (ts.isPropertyAccessExpression(use)) return use.name.text !== 'length' || writes(use);
          if (!ts.isElementAccessExpression(use) || use.questionDotToken || ts.isDeleteExpression(use.parent)) return true;
          if (sparse) accesses.add(use);
          if (accesses.has(use)) return !canLower(use);
        }
        return ts.forEachChild(node, unsafe);
      };
      if (unsafe(fn.body)) continue;
      const spec = { decl, sparse, sized, kind: fact.slice(4) };
      storage.set(nodeId(decl) + suffix, spec);
      for (const access of accesses) remember(access, suffix, spec);
    }
    return storage;
  }

  // `if` statements without `else` whose condition is always true.
  const alwaysTaken = new Set();
  // The facts an argument-shuffling prologue's argument has when its test fails.
  const shuffledElse = new Map();
  // Element reads of `undefined` or `null` (see the ElementAccessExpression case): which one.
  const nothingReads = new Map();
  // `a || b` whose `a` is an object or nothing (see binary): lowered as `a ?? b`.
  const nullishOrs = new Set();
  // `for (var k in a) o[k] = a[k];` (fflate's `mrg`, "Walmart object spread"): the source
  // and target identifiers, or undefined. Over records it is `o = { ...o, ...a }`: for...in
  // visits a plain object's own keys in the order a spread copies them.
  // In a method, copying this[k] into a second instance of the same
  // closed class needs correlated keys. TypeScript's keyof this can also
  // name fields of derived classes, so emit the proven data fields directly.
  const instanceCopies = new Map();
  const scalarCopies = new Map();
  const constructorClones = new Map();
  const narrowedOrs = new Map();
  function scalarInstanceCopy(loop, context) {
    if (!ts.isIdentifier(strip(loop.expression)) || !ts.isVariableDeclarationList(loop.initializer)
        || loop.initializer.declarations.length !== 1) return;
    const [{ name, initializer }] = loop.initializer.declarations;
    if (!ts.isIdentifier(name) || initializer) return;
    const keySym = checker.getSymbolAtLocation(name);
    const srcId = strip(loop.expression);
    const srcSym = checker.getSymbolAtLocation(srcId);
    if (!keySym || !srcSym) return;
    const single = body => ts.isBlock(body) ? body.statements.length === 1 && body.statements[0] : body;
    const outerIf = single(loop.statement);
    if (!outerIf || !ts.isIfStatement(outerIf) || outerIf.elseStatement) return;
    const hasOwnCall = strip(outerIf.expression);
    if (!ts.isCallExpression(hasOwnCall) || hasOwnCall.arguments.length !== 2
        || !isSymbolAt(strip(hasOwnCall.arguments[0]), srcSym)
        || !isSymbolAt(strip(hasOwnCall.arguments[1]), keySym)) return;
    const stmts = ts.isBlock(outerIf.thenStatement) ? outerIf.thenStatement.statements : [outerIf.thenStatement];
    if (stmts.length !== 2 || !ts.isVariableStatement(stmts[0]) || stmts[0].declarationList.declarations.length !== 1) return;
    const vDecl = stmts[0].declarationList.declarations[0];
    if (!ts.isIdentifier(vDecl.name) || !vDecl.initializer) return;
    const vSym = checker.getSymbolAtLocation(vDecl.name);
    const keyed = (expr, objSym) => ts.isElementAccessExpression(expr) && !expr.questionDotToken
      && isSymbolAt(strip(expr.expression), objSym) && isSymbolAt(strip(expr.argumentExpression), keySym);
    if (!keyed(strip(vDecl.initializer), srcSym)) return;
    const typeIf = stmts[1];
    if (!ts.isIfStatement(typeIf) || typeIf.elseStatement) return;
    const typeTest = strip(typeIf.expression);
    if (!ts.isBinaryExpression(typeTest) || ![K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken].includes(typeTest.operatorToken.kind)
        || !ts.isTypeOfExpression(typeTest.left) || !isSymbolAt(strip(typeTest.left.expression), vSym)
        || !ts.isStringLiteral(typeTest.right) || typeTest.right.text !== 'object') return;
    let assignStmt = single(typeIf.thenStatement);
    if (assignStmt && ts.isIfStatement(assignStmt) && !assignStmt.elseStatement) {
      assignStmt = single(assignStmt.thenStatement);
    }
    if (!assignStmt || !ts.isExpressionStatement(assignStmt)) return;
    const assign = strip(assignStmt.expression);
    if (!ts.isBinaryExpression(assign) || assign.operatorToken.kind !== K.EqualsToken
        || !ts.isElementAccessExpression(assign.left) || !ts.isIdentifier(strip(assign.left.expression))
        || !isSymbolAt(strip(assign.left.argumentExpression), keySym)
        || !isSymbolAt(strip(assign.right), vSym)) return;
    const target = strip(assign.left.expression);
    const from = typeOf(srcId, context);
    const into = typeOf(target, context);
    if (!from.length || !into.length) return 'pending';
    const fromClasses = classesOf(from);
    const intoClasses = classesOf(into);
    if (!fromClasses.length || !intoClasses.length) return;
    const base = fromClasses.length === 1 ? fromClasses[0] : fromClasses.find(c => fromClasses.every(o => chain(o).includes(c)));
    if (!base || !intoClasses.every(o => chain(o).includes(base))) return;
    const depthOf = info => { let d = 0; for (let u = info.base; u; u = u.base) d++; return d; };
    const classes = [base, ...subclassesOf(base)].sort((a, b) => depthOf(a) - depthOf(b) || a.order - b.order);
    return { source: srcId, target, base, classes, nullable: from.some(isEmpty) };
  }
  function instanceCopy(loop, context) {
    if (loop.expression.kind !== K.ThisKeyword || !ts.isVariableDeclarationList(loop.initializer)
        || loop.initializer.declarations.length !== 1) return;
    const [{ name, initializer }] = loop.initializer.declarations;
    if (!ts.isIdentifier(name) || initializer) return;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || symbol.declarations?.length !== 1) return;
    const single = body => ts.isBlock(body) ? body.statements.length === 1 && body.statements[0] : body;
    const guard = single(loop.statement);
    if (!guard || !ts.isIfStatement(guard) || guard.elseStatement) return;
    const test = strip(guard.expression);
    if (!ts.isBinaryExpression(test) || ![K.ExclamationEqualsEqualsToken, K.ExclamationEqualsToken].includes(test.operatorToken.kind)
        || !ts.isTypeOfExpression(test.left) || !ts.isStringLiteral(test.right) || test.right.text !== 'function') return;
    const keyed = value => ts.isElementAccessExpression(value) && !value.questionDotToken
      && isSymbolAt(strip(value.argumentExpression), symbol);
    const source = value => keyed(value) && value.expression.kind === K.ThisKeyword;
    if (!source(strip(test.left.expression))) return;
    const body = single(guard.thenStatement);
    if (!body || !ts.isExpressionStatement(body)) return;
    const assignment = strip(body.expression);
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken
        || !keyed(assignment.left) || !source(strip(assignment.right))) return;
    const target = assignment.left.expression;
    if (!ts.isIdentifier(target) || isSymbolAt(target, symbol)) return;
    const decl = checker.getSymbolAtLocation(target)?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || !ts.isNewExpression(strip(decl.initializer))
        || decl.end > loop.pos || decl.parent.parent.parent !== loop.parent) return;
    const fn = ts.findAncestor(loop, isFunctionNode);
    if (!fn || ts.forEachChild(fn, function outside(child) {
      if (child === loop) return;
      return isSymbolAt(child, symbol) || ts.forEachChild(child, outside);
    })) return;
    const from = typeOf(loop.expression, context);
    const into = typeOf(target, context);
    if (from.length !== 1 || into.length !== 1 || from[0] !== into[0]) return;
    const [info] = classesOf(from);
    if (!info || info.base || subclassesOf(info).length || [...info.members.values()].some(m => m.kind !== 'method')) return;
    const fields = [];
    for (const key of own.get(info)) {
      if (info.members.has(key)) continue;
      if (!definitelyAssigned(info).has(key)) return;
      const values = read(propertySlot(info, key));
      const callable = f => f.startsWith('fn:') || f.startsWith('ctor:') || f.startsWith('method:');
      if (values.some(callable)) {
        if (!values.every(callable)) return;
      } else {
        // The two fields now hold the same collection. Writes through
        // either instance must remain visible through the other one.
        if (collectionFacts(values).length) sharing.aliased.push(collectionFacts(values));
        fields.push(key);
      }
    }
    return { target, fields, info };
  }
  const copyLoops = new Map();
  const emptyAnds = new Map();
  function copyLoop(statement) {
    if (!ts.isForInStatement(statement) || !ts.isVariableDeclarationList(statement.initializer)
        || statement.initializer.declarations.length !== 1 || !ts.isIdentifier(statement.initializer.declarations[0].name)) return undefined;
    const key = statement.initializer.declarations[0].name;
    const source = strip(statement.expression);
    let body = statement.statement;
    if (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0];
    if (!ts.isIdentifier(source) || !ts.isExpressionStatement(body)) return undefined;
    const assignment = strip(body.expression);
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken) return undefined;
    const left = strip(assignment.left);
    const right = strip(assignment.right);
    const keyed = (access, object) => ts.isElementAccessExpression(access) && ts.isIdentifier(strip(access.argumentExpression))
      && strip(access.argumentExpression).text === key.text && ts.isIdentifier(strip(access.expression))
      && (!object || strip(access.expression).text === object);
    if (!keyed(left) || !keyed(right, source.text)) return undefined;
    return { target: strip(left.expression), source, key };
  }
  // `for (var k in a) if (hasOwn(a, k)) o[k] = a[k];` of an array into an array-like instance
  // (xmldom's `copy`, filling a live list): the array's indexes in order, as a counting loop.
  // An array has no other enumerable keys, and the guard holds for each of them.
  const indexCopies = new Set();
  function indexCopy(statement) {
    if (!ts.isForInStatement(statement) || !ts.isVariableDeclarationList(statement.initializer)
        || statement.initializer.declarations.length !== 1) return undefined;
    const [{ name, initializer }] = statement.initializer.declarations;
    const source = strip(statement.expression);
    if (!ts.isIdentifier(name) || initializer || !ts.isIdentifier(source)) return undefined;
    const key = checker.getSymbolAtLocation(name);
    const from = checker.getSymbolAtLocation(source);
    const single = body => ts.isBlock(body) ? body.statements.length === 1 ? body.statements[0] : undefined : body;
    let body = single(statement.statement);
    if (body && ts.isIfStatement(body)) {
      const tested = !body.elseStatement && ownKeyTest(strip(body.expression));
      if (!tested || !isSymbolAt(strip(tested[0]), from) || !isSymbolAt(strip(tested[1]), key)) return undefined;
      body = single(body.thenStatement);
    }
    if (!key || !from || !body || !ts.isExpressionStatement(body)) return undefined;
    const assignment = strip(body.expression);
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken) return undefined;
    const keyed = access => ts.isElementAccessExpression(access) && !access.questionDotToken
      && ts.isIdentifier(strip(access.expression)) && isSymbolAt(strip(access.argumentExpression), key);
    const [left, right] = [strip(assignment.left), strip(assignment.right)];
    if (!keyed(left) || !keyed(right) || !isSymbolAt(strip(right.expression), from) || isSymbolAt(strip(left.expression), from)) return undefined;
    // (The key is read nowhere else: after the loop a `var` holds the last one, a string.)
    const scope = ts.findAncestor(statement, isFunctionNode) ?? statement.getSourceFile();
    if (ts.forEachChild(scope, function outside(child) {
      return child !== statement && (isSymbolAt(child, key) || ts.forEachChild(child, outside));
    })) return undefined;
    const guard = single(statement.statement);
    return { source, guard: ts.isIfStatement(guard) ? guard.expression : undefined, key: name, declaration: statement.initializer.declarations[0], target: strip(left.expression), body, assignment };
  }
  // Keep a missing typed element as undefined when the consumer observes that value.
  const storedElements = new Set();
  function storedRead(node) {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isCallExpression(parent) && parent.arguments[0] === outer) {
      const callee = strip(parent.expression);
      return ts.isIdentifier(callee) && callee.text === 'String' && builtinPath(callee);
    }
    return ts.isReturnStatement(parent) || ts.isArrowFunction(parent) && parent.body === outer
      || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === outer
        && ts.isIdentifier(strip(parent.left));
  }
  // Whether only the truthiness of `node`'s value is used: a test of `if`, a loop or `?:`, the
  // operand of `!`, or an operand of `&&`/`||` that is itself a test.
  function testPosition(node) {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === outer
        || (ts.isConditionalExpression(parent) || ts.isForStatement(parent)) && parent.condition === outer) return true;
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return true;
    return ts.isBinaryExpression(parent) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(parent.operatorToken.kind)
      && testPosition(parent);
  }
  // Typed array element reads not proved inside the array (outside it they read `undefined`).
  const uncheckedElements = new Set();
  // Typed array element accesses: the typed array kinds of their receiver.
  const typedElements = new Map();
  const typedStores = new Map();
  const tagCalls = new Set();
  const viewStores = new Map();
  const viewReads = new Map();
  const readerCalls = new Map();
  const blobCalls = new Map();
  const isUnchecked = (node, context) => {
    node = strip(node);
    return ts.isElementAccessExpression(node) && uncheckedElements.has(nodeId(node) + sfx(node, context));
  };
  const listArguments = new Map();
  const numberOperands = new Set();
  const recordOperands = new Map();
  // Arguments a built-in method rejects with a TypeError when they are `undefined` or `null`
  // (`bytes.set(source)`): the lowering asserts them, as it asserts a receiver.
  const assertedArguments = new Set();

  // ---- Assignment narrowing ----
  // A read of a local that a plain assignment (or initialized declaration) gave a value earlier
  // in the same straight-line code, with no other write between, has the facts of that value,
  // as TypeScript narrows a declared union on assignment. Code is followed back through enclosing
  // blocks and `if` statements; loops, `catch`, `case` and function boundaries end the search.
  const assignmentFacts = new Map();
  function isSymbolAt(node, symbol) {
    return ts.isIdentifier(node) && model.resolve(symbolAt(node)) === symbol;
  }
  function writesLocal(node, symbol) {
    return writesIn(node).has(symbol);
  }
  // The assignment a statement ends by giving the local its value, 'write' when it changes it
  // otherwise, or undefined.
  function lastAssignment(statement, symbol) {
    if (ts.isVariableStatement(statement)) {
      const declarations = statement.declarationList.declarations.filter(declaration => isSymbolAt(declaration.name, symbol));
      if (!declarations.length) return writesLocal(statement, symbol) ? 'write' : undefined;
      const last = declarations.at(-1);
      return last.initializer && !writesLocal(last.initializer, symbol) ? last : 'write';
    }
    if (!ts.isExpressionStatement(statement)) return writesLocal(statement, symbol) ? 'write' : undefined;
    const list = [];
    (function flatten(expression) {
      expression = strip(expression);
      if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.CommaToken) {
        flatten(expression.left);
        flatten(expression.right);
      } else list.push(expression);
    })(statement.expression);
    for (const expression of list.reverse()) {
      if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.EqualsToken && isSymbolAt(strip(expression.left), symbol)
          && !writesLocal(expression.right, symbol)) return expression;
      if (writesLocal(expression, symbol)) return 'write';
    }
    return undefined;
  }
  const assignmentSource = byNode(node => {
    const symbol = model.resolve(symbolAt(node));
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration)) return undefined;
    const fn = enclosingFunction(node);
    if (!fn || enclosingFunction(declaration) !== fn || changedByClosure(symbol)) return undefined;
    for (let current = node; current.parent && current.parent !== fn;) {
      const parent = current.parent;
      if (ts.isBlock(parent)) {
        for (let index = parent.statements.indexOf(current) - 1; index >= 0; index--) {
          const found = lastAssignment(parent.statements[index], symbol);
          if (found === 'write') return undefined;
          if (found) return found;
        }
      } else if (ts.isIterationStatement(parent, false) || ts.isCatchClause(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)
          || ts.isCaseBlock(parent) || isFunctionNode(parent) || ts.isLabeledStatement(parent)
          || ts.isTryStatement(parent) && current !== parent.tryBlock) return undefined;
      else if (parent.getChildren().some(child => child !== current && writesLocal(child, symbol))) return undefined;
      current = parent;
    }
    return undefined;
  });
  function assignedFacts(node, context) {
    const source = assignmentSource(node);
    return source && assignmentFacts.get(nodeId(source) + sfx(source, context));
  }
  // A local changed by a closure cannot be narrowed.
  const closureAssigned = new Map();
  function changedByClosure(symbol) {
    if (closureAssigned.has(symbol)) return closureAssigned.get(symbol);
    const decl = symbol.valueDeclaration;
    const scope = ts.findAncestor(decl.parent, isFunctionNode) ?? decl.getSourceFile();
    let found = false;
    (function visit(node, inner) {
      if (found) return;
      if (inner && ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        const left = strip(node.left);
        if (ts.isIdentifier(left) && model.resolve(checker.getSymbolAtLocation(left)) === symbol) found = true;
      }
      if (inner && (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(strip(node.operand))
          && model.resolve(checker.getSymbolAtLocation(strip(node.operand))) === symbol) found = true;
      ts.forEachChild(node, child => visit(child, inner || (child !== scope && isFunctionNode(child))));
    })(scope, false);
    closureAssigned.set(symbol, found);
    return found;
  }
  const TYPEOF = {
    number: fact => fact === 'number', string: textFact, boolean: fact => fact === 'boolean' || fact === 'false',
    undefined: fact => fact === 'undefined', bigint: () => false, symbol: fact => fact === 'symbol',
    function: fact => /^(fn|ctor|method):/u.test(fact),
    object: fact => fact === 'null' || fact === 'regexp' || fact === 'match' || /^(class|array|record|lib|promise):/u.test(fact),
  };

  // Facts that are always truthy.
  const truthyOnly = fact => fact === 'regexp' || fact === 'match' || fact === 'symbol' || /^(class|array|record|fn|ctor|method|lib|promise):/u.test(fact);
  // ---- Guard calls and constant-argument evidence ----
  // `if (isCode(x))` where `isCode` is a top-level function whose body is `return <test>;` and
  // the test never assigns its parameter: a fact of `x` survives when the test, narrowed as a
  // condition of that parameter, still allows it (`typeof value === 'number' && ...` is false
  // for every string). When `x` is a parameter that is never assigned and every argument of
  // every call is a known constant or a value of a known primitive kind (see
  // argumentEvidence), a kind no argument has is dropped, and a number survives only when the
  // test, evaluated at compile time on one of the constant numbers, comes out `truth`. The test
  // is evaluated only when it is free of calls, property reads and names other than its
  // parameter, so evaluating it changes nothing.
  const GUARD_GLOBALS = new Set(['undefined', 'NaN', 'Infinity']);
  function guardOf(call, ref) {
    const callee = strip(call.expression);
    const fn = ts.isIdentifier(callee) ? functionAt(callee) : undefined;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.name || !fn.body || fn.body.statements.length !== 1) return undefined;
    const [statement] = fn.body.statements;
    if (!ts.isReturnStatement(statement) || !statement.expression) return undefined;
    if (call.arguments.some(argument => ts.isSpreadElement(argument))) return undefined;
    const indexes = call.arguments.map((argument, index) => sameRef(refOf(argument), ref) ? index : -1).filter(index => index >= 0);
    if (indexes.length !== 1) return undefined;
    const parameter = fn.parameters[indexes[0]];
    if (!parameter || parameter.dotDotDotToken || parameter.initializer || !ts.isIdentifier(parameter.name)) return undefined;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let pure = true;
    let assigned = false;
    (function visit(node) {
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
        assigned = true;
      }
      if (ts.isIdentifier(node)) {
        if (symbolAt(node) !== symbol && !GUARD_GLOBALS.has(node.text)) pure = false;
        return;
      }
      if (!(ts.isBinaryExpression(node) || ts.isPrefixUnaryExpression(node) || ts.isParenthesizedExpression(node)
          || ts.isTypeOfExpression(node) || ts.isConditionalExpression(node) || ts.isLiteralExpression(node)
          || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)
          || node.kind >= K.FirstPunctuation && node.kind <= K.LastPunctuation
          || node.kind === K.InstanceOfKeyword || node.kind === K.InKeyword)) pure = false;
      ts.forEachChild(node, visit);
    })(statement.expression);
    // A call in the test could change a property path passed to it.
    if (assigned || !pure && !ref.symbol) return undefined;
    return { fn, test: statement.expression, parameter: { symbol: model.resolve(symbol) }, pure };
  }
  let extraNarrowings = 0;
  // Keep unknown objects on both paths. For instance, a class can extend
  // Array, and a match result is an array even though its fact is 'match'.
  function arrayTestFacts(list, name, truth) {
    return list.filter(fact => {
      if (fact.startsWith('array:') || fact === 'match') return (name === 'Array') === truth;
      if (PRIMITIVES.includes(fact) || isEmpty(fact)) return !truth;
      if (!fact.startsWith('lib:') || !INDEXED_LIBRARIES.has(fact.slice(4))) return true;
      return (fact === 'lib:' + name || name === 'Uint8Array' && fact === 'lib:Buffer') === truth;
    });
  }
  // `Array.isArray(x)` and `ArrayBuffer.isView(x)` of JavaScript's own.
  function builtinTest(call, owner, name) {
    const method = strip(call.expression);
    return ts.isPropertyAccessExpression(method) && method.name.text === name && ts.isIdentifier(method.expression)
      && method.expression.text === owner && call.arguments.length === 1 && builtinPath(method);
  }
  function narrowByCall(call, truth, ref, list) {
    if (builtinTest(call, 'Array', 'isArray') && sameRef(refOf(call.arguments[0]), ref)) {
      return arrayTestFacts(list, 'Array', truth);
    }
    // (An instance of a class may be a view too, where the class extends one.)
    if (builtinTest(call, 'ArrayBuffer', 'isView') && sameRef(refOf(call.arguments[0]), ref)) {
      return list.filter(fact => fact.startsWith('class:')
        || (fact.startsWith('lib:') && (INDEXED_LIBRARIES.has(fact.slice(4)) || fact === 'lib:DataView')) === truth);
    }
    if (bufferMethod(strip(call.expression)) === 'isBuffer' && call.arguments.length === 1
        && sameRef(refOf(call.arguments[0]), ref)) {
      // A Uint8Array parameter can also receive a Buffer from a caller.
      return list.filter(fact => fact === 'lib:Uint8Array' || (fact === 'lib:Buffer') === truth);
    }
    const guard = guardOf(call, ref);
    if (!guard) return list;
    const evidence = parameterEvidence(ref);
    // A class fact may narrow to a subclass (see impliedClass).
    const kept = [...new Set(list.flatMap(fact => {
      const narrowed = narrowBy(guard.test, truth, guard.parameter, [fact]);
      if (!narrowed.length) return [];
      if (fact.startsWith('class:')) return narrowed;
      if (!evidence || !(PRIMITIVES.includes(fact) || isEmpty(fact))) return [fact];
      if (!evidence.kinds.has(fact)) return [];
      if (fact !== 'number' || !guard.pure) return [fact];
      return [...evidence.numbers].some(value => {
        const result = model.evaluateCall(guard.fn, [value]);
        return 'error' in result || Boolean(result.value) === truth;
      }) ? [fact] : [];
    }))];
    if (kept.length < list.length || kept.some(fact => !list.includes(fact))) extraNarrowings++;
    return kept;
  }
  // The evidence of the arguments a parameter `ref` names receives, or undefined.
  function parameterEvidence(ref) {
    const decl = ref.symbol?.valueDeclaration;
    if (!decl || !ts.isParameter(decl) || decl.dotDotDotToken || decl.initializer || !ts.isIdentifier(decl.name)) return undefined;
    const fn = decl.parent;
    if (!fn.body || assigns(fn.body, ref) || changedByClosure(ref.symbol)) return undefined;
    return argumentEvidence(fn, fn.parameters.indexOf(decl));
  }
  // Look up aliases in every module once, even when several parameters or
  // constant arrays need a closed-world check of all their uses.
  let packageIdentifiers;
  function identifiersFor(symbol) {
    if (!packageIdentifiers) {
      packageIdentifiers = new Map();
      function visit(node) {
        if (ts.isIdentifier(node)) {
          const binding = model.resolve(symbolAt(node));
          if (!binding) return;
          if (!packageIdentifiers.has(binding)) packageIdentifiers.set(binding, []);
          packageIdentifiers.get(binding).push(node);
        }
        ts.forEachChild(node, visit);
      }
      for (const module of model.modules.values()) visit(module.source);
    }
    return packageIdentifiers.get(symbol) ?? [];
  }
  const evidenceCache = new Map();
  function argumentEvidence(fn, index) {
    const key = nodeId(fn) + ':' + index;
    if (!evidenceCache.has(key)) evidenceCache.set(key, collectArgumentEvidence(fn, index));
    return evidenceCache.get(key);
  }
  // Every place the function or constructor can be called from must be a direct call (`f(...)`,
  // `new F(...)`, `F.call(self, ...)`) in the package; other references may only read its
  // properties, test `instanceof`, export it (then the program must not import it), or pass it
  // to a helper that only reads its properties.
  // `{ kinds, numbers }`: the primitive kinds (and empty values) of every argument, and every
  // number among them, which must all be constants.
  function collectArgumentEvidence(fn, index) {
    const info = [...classes.values()].find(candidate => candidate.decl === fn);
    const symbol = info ? info.symbol : ts.isFunctionDeclaration(fn) && fn.name && model.resolve(checker.getSymbolAtLocation(fn.name));
    if (!symbol || !info && !specializable(fn) || programCallable(symbol)) return undefined;
    const kinds = new Set();
    const numbers = new Set();
    let known = true;
    const take = argument => {
      if (!known) return;
      const value = argumentValue(argument);
      if (value === undefined) known = false;
      else {
        kinds.add(value.kind);
        if (value.kind === 'number') numbers.add(value.number);
      }
    };
    for (const node of identifiersFor(symbol)) {
      if (!known) break;
      if (node === fn.name) continue;
      let use = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === use) {
        take(parent.arguments?.[index]);
      } else if (ts.isElementAccessExpression(parent) && parent.expression === use) {
        // A property read or write (`F[key] = value` at load time).
        if (ts.isCallExpression(parent.parent) && parent.parent.expression === parent) known = false;
      } else if (ts.isPropertyAccessExpression(parent) && parent.expression === use) {
        const name = parent.name.text;
        if (name === 'apply' || name === 'bind') known = false;
        else if (name === 'call') {
          const outer = parent.parent;
          if (ts.isCallExpression(outer) && outer.expression === parent) take(outer.arguments[index + 1]);
          else known = false;
        }
      } else if (ts.isVariableDeclaration(parent) && (parent.name === use
          || parent.initializer === use && model.resolve(checker.getSymbolAtLocation(parent.name)) === symbol)) {
        // An alias (`var DOMException = errors.DOMException`): its uses resolve here too.
      } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken
          && (parent.left === use && isExportTarget(use) || parent.right === use && isExportTarget(strip(parent.left)))) {
        // Exported: calls by the program were excluded above.
      } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.right === use) {
        // `x instanceof F`
      } else if (!(ts.isCallExpression(parent) && parent.arguments.includes(use)
          && readsPropertiesOnly(parent, parent.arguments.indexOf(use)))) {
        known = false;
      }
    }
    return known ? { kinds, numbers } : undefined;
  }
  const isExportTarget = node => ts.isPropertyAccessExpression(node) && (ts.isIdentifier(node.expression) && node.expression.text === 'exports'
    || ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'exports'
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'module');
  // `Error.captureStackTrace(this, F)` of the built-in `Error`, or a package function whose
  // parameter at `index` is only a receiver of property reads and writes (`constructor.prototype
  // = ...`, `constructor.name`).
  function readsPropertiesOnly(call, index) {
    const callee = strip(call.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'captureStackTrace' && ts.isIdentifier(callee.expression)
        && callee.expression.text === 'Error' && checker.getSymbolAtLocation(callee.expression)?.declarations
          ?.every(decl => model.program.isSourceFileDefaultLibrary(decl.getSourceFile()))) {
      return true;
    }
    const target = ts.isIdentifier(callee) ? functionAt(callee) : undefined;
    const parameter = target?.parameters[index];
    if (!target?.body || !parameter || !ts.isIdentifier(parameter.name)) return false;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    let only = true;
    (function visit(node) {
      if (!only) return;
      if (ts.isIdentifier(node) && node !== parameter.name && symbolAt(node) === symbol) {
        const parent = node.parent;
        // The `constructor` of a property descriptor (`{ constructor: { value: F } }`): reached
        // only by a `.constructor` read, which compiled code can neither call nor construct.
        const descriptor = ts.isPropertyAssignment(parent) && parent.initializer === node && parent.name.getText() === 'value'
          && ts.isObjectLiteralExpression(parent.parent) && ts.isPropertyAssignment(parent.parent.parent)
          && parent.parent.parent.name.getText() === 'constructor';
        if (descriptor) return;
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node
            || ['call', 'apply', 'bind', 'constructor'].includes(parent.name.text)
            || ts.isCallExpression(parent.parent) && parent.parent.expression === parent) only = false;
      }
      ts.forEachChild(node, visit);
    })(target.body);
    return only;
  }
  // Whether the program can call a package function or construct a class: the package entry
  // exports it under a name the program imports (any name when the imports are unknown).
  function programCallable(symbol) {
    const entry = [...model.modules.values()].find(module => module.file === model.pkg.entry);
    if (!entry) return true;
    for (const exported of entry.exports.values()) {
      if (imported && !imported.has(exported.name)) continue;
      const value = strip(exported.value);
      const target = model.resolve(ts.isPropertyAccessExpression(value) ? checker.getSymbolAtLocation(value.name)
        : checker.getSymbolAtLocation(value));
      if (target === symbol) return true;
    }
    return false;
  }
  // The kind of an argument, with its value when it is a number: `{ kind, number }`, or
  // undefined when a number could be anything or the kind is unknown. A missing argument is
  // `undefined`.
  function argumentValue(argument) {
    if (!argument) return { kind: 'undefined' };
    const node = strip(argument);
    if (ts.isNumericLiteral(node)) return { kind: 'number', number: Number(node.text) };
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(strip(node.operand))) {
      return { kind: 'number', number: -Number(strip(node.operand).text) };
    }
    if (isText(node)) return { kind: 'string' };
    if (node.kind === K.NullKeyword) return { kind: 'null' };
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return { kind: 'boolean' };
    if (ts.isIdentifier(node) && node.text === 'undefined') return { kind: 'undefined' };
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(strip(node.expression))) {
      let constant = functionConstant(node);
      if (!constant) {
        const member = model.classOfIdentifier(strip(node.expression))?.statics.get(node.name.text);
        if (member?.kind === 'data' && !writtenAtRunTime(node.name.text)) {
          // A static assigned once at load time: its evaluated value, or a literal initializer.
          if (member.constant) constant = member.constant;
          else if (member.init && (ts.isNumericLiteral(strip(member.init)) || isText(member.init))) return argumentValue(member.init);
        }
      }
      const value = constant?.value;
      if (typeof value === 'number') return { kind: 'number', number: value };
      if (typeof value === 'string' || typeof value === 'boolean') return { kind: typeof value };
      if (constant && (value === null || value === undefined)) return { kind: String(value) };
    }
    return undefined;
  }
  // `names[code]` where `names` is a module constant array that nothing changes after load time
  // and `code` a parameter whose every argument is a constant number inside it (see
  // argumentEvidence): the read is never `undefined`.
  const evidenceIndexes = new Set();
  // In-bounds reads whose elements may themselves be `null` or `undefined`: no `!` for them.
  const emptyElements = new Set();
  function constantIndexInBounds(node) {
    const ref = refOf(node.argumentExpression);
    const evidence = ref && parameterEvidence(ref);
    if (!evidence) return false;
    const receiver = strip(node.expression);
    const symbol = ts.isIdentifier(receiver) && model.resolve(checker.getSymbolAtLocation(receiver));
    const array = symbol && unchangedArray(symbol);
    return Boolean(array) && [...evidence.numbers].every(value => Number.isInteger(value) && value >= 0 && value < array.length);
  }
  const READ_ONLY_METHODS = new Set(['indexOf', 'lastIndexOf', 'includes', 'join', 'slice', 'concat', 'at', 'map', 'filter',
    'forEach', 'some', 'every', 'find', 'findIndex', 'reduce']);
  const unchangedArrays = new Map();
  // The load-time value of a module variable holding an array that is only ever read (element
  // reads, `length`, methods that do not change it), or undefined.
  function unchangedArray(symbol) {
    if (unchangedArrays.has(symbol)) return unchangedArrays.get(symbol);
    const info = model.variables.get(symbol);
    const init = info?.init && strip(info.init);
    let value = !info || info.loadTime ? undefined : info.constant ? Array.isArray(info.constant.value) && info.constant.value
      : init && ts.isArrayLiteralExpression(init) && init.elements.every(element => !ts.isSpreadElement(element) && !ts.isOmittedExpression(element))
        && init.elements;
    for (const node of value ? identifiersFor(symbol) : []) {
      if (!value) break;
      if (node === info.declaration.name) continue;
      let use = node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      const read = (ts.isElementAccessExpression(parent) || ts.isPropertyAccessExpression(parent) && parent.name.text === 'length')
        && parent.expression === use && !writes(parent);
      const method = ts.isPropertyAccessExpression(parent) && parent.expression === use && READ_ONLY_METHODS.has(parent.name.text)
        && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (!read && !method) value = undefined;
    }
    unchangedArrays.set(symbol, value);
    return value;
  }
  function writes(node) {
    let current = node;
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    return ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === current
      || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)
      || ts.isDeleteExpression(parent);
  }

  // ---- Parameters no call passes, defaulted to a built-in object ----
  // `function find(list, predicate, ac) { if (ac === undefined) { ac = Array.prototype; } ... }`
  // where every call leaves `ac` out (see argumentEvidence) and nothing else assigns it: `ac`
  // is always that ECMAScript built-in. The opening `if` is dropped and `ac` reads as the path.
  const defaults = new Map();
  function defaultedParameter(symbol) {
    if (!symbol) return undefined;
    if (defaults.has(symbol)) return defaults.get(symbol);
    defaults.set(symbol, undefined);
    const decl = symbol.valueDeclaration;
    let result;
    if (decl && ts.isParameter(decl) && ts.isIdentifier(decl.name) && !decl.initializer && !decl.dotDotDotToken
        && ts.isFunctionDeclaration(decl.parent) && decl.parent.body) {
      const fn = decl.parent;
      const first = fn.body.statements[0];
      let then = first && ts.isIfStatement(first) && !first.elseStatement && undefinedTest(first.expression, symbol) && first.thenStatement;
      if (then && ts.isBlock(then)) then = then.statements.length === 1 && then.statements[0];
      const set = then && ts.isExpressionStatement(then) && strip(then.expression);
      if (set && ts.isBinaryExpression(set) && set.operatorToken.kind === K.EqualsToken && isSymbol(set.left, symbol)
          && builtinPath(set.right) && onlyWrite(fn.body, symbol, strip(set.left))) {
        const evidence = argumentEvidence(fn, fn.parameters.indexOf(decl));
        if (evidence?.kinds.size === 1 && evidence.kinds.has('undefined')) result = { statement: first, path: strip(set.right) };
      }
    }
    defaults.set(symbol, result);
    return result;
  }
  const isSymbol = (node, symbol) => ts.isIdentifier(strip(node)) && checker.getSymbolAtLocation(strip(node)) === symbol;
  function undefinedTest(condition, symbol) {
    condition = strip(condition);
    if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== K.EqualsEqualsEqualsToken) return false;
    const isUndefined = node => ts.isIdentifier(strip(node)) && strip(node).text === 'undefined'
      && checker.getSymbolAtLocation(strip(node))?.declarations?.every(ecmascript) !== false;
    return isSymbol(condition.left, symbol) && isUndefined(condition.right) || isSymbol(condition.right, symbol) && isUndefined(condition.left);
  }
  // `Array.prototype`: a property path from an ECMAScript global whose every step ECMAScript has.
  function builtinPath(node) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const declarations = symbolAt(node)?.declarations;
      return Boolean(declarations?.length && declarations.every(ecmascript));
    }
    if (!ts.isPropertyAccessExpression(node) || !builtinPath(node.expression)) return false;
    return Boolean(checker.getTypeAtLocation(node.expression).getProperty(node.name.text)?.declarations?.some(ecmascript));
  }
  function onlyWrite(region, symbol, allowed) {
    let other = false;
    (function visit(node) {
      if (other) return;
      if (ts.isIdentifier(node) && node !== allowed && symbolAt(node) === symbol && writes(node)) other = true;
      ts.forEachChild(node, visit);
    })(region);
    return !other;
  }
  // The built-in path a defaulted parameter's reference stands for, or undefined.
  const builtinAlias = node => {
    node = strip(node);
    return ts.isIdentifier(node) ? defaultedParameter(symbolAt(node))?.path : undefined;
  };
  // Only the Node global or an alias resolved at module initialization. A
  // parameter or package constructor named Buffer has its own semantics.
  function nodeBuffer(node) {
    node = strip(node);
    if (!ts.isIdentifier(node)) return false;
    const symbol = symbolAt(node);
    if (model.variables.get(model.resolve(symbol))?.builtinAlias === 'Buffer') return true;
    return node.text === 'Buffer' && symbol?.declarations?.length && symbol.declarations.every(nodeBufferDeclaration);
  }
  function bufferMethod(node) {
    return model.pkg.usesBuffer && ts.isPropertyAccessExpression(node) && !node.questionDotToken
      && BUFFER_RESULTS.has(node.name.text) && nodeBuffer(node.expression)
      ? node.name.text : undefined;
  }
  // Modern Node provides its own Buffer.from, distinct from Uint8Array.from.
  // Fold only boolean results and truthiness tests, never a method value.
  function bufferFeature(node) {
    if (!model.pkg.usesBuffer) return;
    node = strip(node);
    if (ts.isPropertyAccessExpression(node) && testPosition(node) && bufferMethod(node)) return true;
    if (!ts.isBinaryExpression(node)) return undefined;
    const op = node.operatorToken.kind;
    const left = strip(node.left), right = strip(node.right);
    if (op === K.AmpersandAmpersandToken && bufferMethod(left)) return bufferFeature(right);
    if (op !== K.EqualsEqualsEqualsToken && op !== K.ExclamationEqualsEqualsToken) return undefined;
    for (const [a, b] of [[left, right], [right, left]]) {
      if (ts.isTypeOfExpression(a) && ts.isStringLiteralLike(b)
          && (nodeBuffer(a.expression) || bufferMethod(strip(a.expression)))) {
        return (b.text === 'function') === (op === K.EqualsEqualsEqualsToken);
      }
      if (bufferMethod(a) === 'from' && ts.isPropertyAccessExpression(b) && b.name.text === 'from'
          && ts.isIdentifier(b.expression) && b.expression.text === 'Uint8Array' && builtinPath(b.expression)) {
        return op === K.ExclamationEqualsEqualsToken;
      }
    }
  }
  // `typeof ac.find === 'function'` where `ac` is a built-in path or stands for one: constant.
  function builtinTypeof(condition) {
    condition = strip(condition);
    if (!ts.isBinaryExpression(condition)) return undefined;
    const operator = condition.operatorToken.kind;
    if (operator !== K.EqualsEqualsEqualsToken && operator !== K.ExclamationEqualsEqualsToken) return undefined;
    for (const [a, b] of [[condition.left, condition.right], [condition.right, condition.left]]) {
      const test = strip(a);
      const word = strip(b);
      if (!ts.isTypeOfExpression(test) || !ts.isStringLiteralLike(word)) continue;
      const read = strip(test.expression);
      if (missingHostGlobal(read)) return (word.text === 'undefined') === (operator === K.EqualsEqualsEqualsToken);
      if (!ts.isPropertyAccessExpression(read)) continue;
      const path = builtinAlias(read.expression) ?? (builtinPath(read.expression) ? strip(read.expression) : undefined);
      if (!path) continue;
      const member = checker.getTypeAtLocation(path).getProperty(read.name.text);
      let kind;
      if (!member?.declarations?.some(ecmascript)) kind = 'undefined';
      else if (checker.getTypeOfSymbolAtLocation(member, path).getCallSignatures().length) kind = 'function';
      else return undefined;
      return (kind === word.text) === (operator === K.EqualsEqualsEqualsToken);
    }
    return undefined;
  }
  // The opening `if` of a defaulted parameter.
  function isBuiltinDefault(statement) {
    const condition = ts.isIfStatement(statement) && strip(statement.expression);
    if (!condition || !ts.isBinaryExpression(condition)) return false;
    return [condition.left, condition.right].some(side => ts.isIdentifier(strip(side))
      && defaultedParameter(checker.getSymbolAtLocation(strip(side)))?.statement === statement);
  }

  // ---- Empty array-likes for empty arrays ----
  // `var list = node.childNodes || [];` where `childNodes` holds instances of one array-like
  // class whose constructor does nothing (`function NodeList() {}`, `length: 0` on its
  // prototype): `[]` becomes a fresh empty instance when every use of `list` behaves alike on an
  // empty array and an empty instance: `length`, truthiness, a method of the class that is
  // `Array.prototype.m.call(this, ...)` for a method that does not change its receiver, and
  // passing it to a function whose parameter is only used that way, by
  // `Array.prototype.m.call(p, ...)`, or inside `for (var i = 0; i < p.length; ...)`, whose body
  // never runs for an empty list. Nothing compares, stores or changes the value.
  const READING_ARRAY_METHODS = new Set(['find', 'findIndex', 'findLast', 'findLastIndex', 'filter', 'indexOf',
    'lastIndexOf', 'includes', 'some', 'every', 'forEach', 'map', 'join', 'slice', 'at']);
  const emptyFallbacks = new Map();
  // Statements walked in some copy: a dead statement never walked is dead in every copy.
  const walkedStatements = new Set();
  const voidReturns = new Set();
  const voidCalls = new Set();
  const fixedPropertyKeys = new Map();
  const deadStatements = new Set();
  function markDead(statement, suffix) {
    deadCode.add(nodeId(statement) + suffix);
    deadStatements.add(nodeId(statement));
  }
  function emptyInstanceClass(node, left) {
    const right = strip(node.right);
    if (!ts.isArrayLiteralExpression(right) || right.elements.length) return undefined;
    const instances = left.filter(fact => !isEmpty(fact));
    if (!instances.length || !instances.every(fact => fact === instances[0]) || !instances[0].startsWith('class:')) return undefined;
    const info = classByOrder.get(Number(instances[0].slice(6)));
    if (!info || info.base || !ts.isFunctionDeclaration(info.decl) || info.decl.parameters.length
        || info.decl.body?.statements.length !== 0) return undefined;
    if ([...info.members.keys()].some(key => /^\d+$/u.test(String(key)))) return undefined;
    const length = model.findMember(info, 'length');
    if (length?.kind !== 'data' || !(length.constant?.value === 0 || length.init && strip(length.init).getText() === '0')) return undefined;
    let declaration = node;
    while (ts.isParenthesizedExpression(declaration.parent)) declaration = declaration.parent;
    declaration = declaration.parent;
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || strip(declaration.initializer) !== node) return undefined;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const scope = ts.findAncestor(declaration, isFunctionNode);
    if (!symbol || !scope || symbol.declarations.length !== 1) return undefined;
    return symbolReferences(scope, symbol, declaration.name).every(reference => emptyUse(reference, info, new Set())) ? info : undefined;
  }
  function symbolReferences(region, symbol, except) {
    const found = [];
    (function visit(child) {
      if (ts.isIdentifier(child) && child !== except && checker.getSymbolAtLocation(child) === symbol) found.push(child);
      ts.forEachChild(child, visit);
    })(region);
    return found;
  }
  function emptyUse(reference, info, seen) {
    let node = reference;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (writes(node)) return false;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      if (parent.name.text === 'length') return !writes(parent);
      const call = parent.parent;
      if (info && ts.isCallExpression(call) && call.expression === parent) {
        const member = model.findMember(info, parent.name.text);
        const body = member?.kind === 'method' && member.fn.body;
        const only = body && ts.isBlock(body) && body.statements.length === 1 && body.statements[0];
        const forwarded = only && ts.isReturnStatement(only) && only.expression && strip(only.expression);
        return Boolean(forwarded && arrayPrototypeCall(forwarded) === parent.name.text && READING_ARRAY_METHODS.has(parent.name.text)
          && strip(forwarded.arguments[0]).kind === K.ThisKeyword);
      }
      return false;
    }
    // Truthiness: both are objects.
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return true;
    if (ts.isBinaryExpression(parent) && parent.left === node
        && (parent.operatorToken.kind === K.AmpersandAmpersandToken || parent.operatorToken.kind === K.BarBarToken)
        && (ts.isIfStatement(parent.parent) || ts.isBinaryExpression(parent.parent) && parent.parent.left === parent
          && parent.parent.operatorToken.kind === K.AmpersandAmpersandToken && ts.isIfStatement(parent.parent.parent))) return true;
    if (ts.isIfStatement(parent) && parent.expression === node) return true;
    if (ts.isCallExpression(parent) && parent.expression !== node) {
      const index = parent.arguments.indexOf(node);
      const method = arrayPrototypeCall(parent, builtinAlias);
      if (method) return index === 0 && READING_ARRAY_METHODS.has(method);
      const callee = strip(parent.expression);
      const symbol = ts.isIdentifier(callee) && model.resolve(checker.getSymbolAtLocation(callee));
      const fn = symbol?.valueDeclaration;
      if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || seen.has(fn)) return false;
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken || parameter.initializer || !ts.isIdentifier(parameter.name)) return false;
      seen.add(fn);
      const own = checker.getSymbolAtLocation(parameter.name);
      return symbolReferences(fn.body, own).every(use => insideEmptyLoop(use, own) || emptyUse(use, undefined, seen));
    }
    return false;
  }
  // Inside the body of `for (var i = 0; i < p.length; ...)`: never runs when `p` is empty.
  function insideEmptyLoop(node, symbol) {
    for (let current = node; current.parent; current = current.parent) {
      const loop = current.parent;
      if (isFunctionNode(loop)) return false;
      if (!ts.isForStatement(loop) || loop.statement !== current) continue;
      const init = loop.initializer;
      const declared = init && ts.isVariableDeclarationList(init) && init.declarations.length === 1 && init.declarations[0];
      const index = declared && ts.isIdentifier(declared.name) && declared.initializer
        && ts.isNumericLiteral(strip(declared.initializer)) && strip(declared.initializer).text === '0' && declared.name;
      const test = loop.condition && strip(loop.condition);
      if (index && test && ts.isBinaryExpression(test) && test.operatorToken.kind === K.LessThanToken
          && ts.isIdentifier(strip(test.left)) && strip(test.left).text === index.text
          && ts.isPropertyAccessExpression(strip(test.right)) && strip(test.right).name.text === 'length'
          && isSymbol(strip(test.right).expression, symbol)) return true;
    }
    return false;
  }
  // A string literal, template or concatenation with a string: never a number.
  function isText(node) {
    node = strip(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return true;
    return ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken && (isText(node.left) || isText(node.right));
  }
  // A receiver that names a constructor: a reference to a class, or `this` in a static method.
  function constructorReceiver(node) {
    if (node.kind !== K.ThisKeyword) return Boolean(model.classOfIdentifier(node));
    const fn = ts.findAncestor(node.parent, isFunctionNode);
    return Boolean(fn && owners.get(fn)?.some(owner => owner.role === 'static'));
  }
  // Whether package code may change a property of this name after load time: an assignment,
  // update or `delete` inside a function, or a computed-key write there.
  const runtimeWrites = new Map();
  function writtenAtRunTime(key) {
    if (runtimeWrites.has(key)) return runtimeWrites.get(key);
    let found = false;
    for (const module of model.modules.values()) {
      (function visit(node, inside) {
        if (found) return;
        let target;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = strip(node.left);
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
        if (ts.isDeleteExpression(node)) target = strip(node.expression);
        if (inside && target && (ts.isPropertyAccessExpression(target) && target.name.text === key
          || ts.isElementAccessExpression(target) && constructorReceiver(strip(target.expression)))) found = true;
        ts.forEachChild(node, child => visit(child, inside || isFunctionNode(child)));
      })(module.source, false);
    }
    runtimeWrites.set(key, found);
    return found;
  }
  // Recognize a tag returned exclusively for one primitive type. Keep
  // the helper call in the program, including effects on the other paths.
  const tagGuards = new WeakMap();
  function returnedTag(fn) {
    if (tagGuards.has(fn)) return tagGuards.get(fn);
    tagGuards.set(fn, undefined);
    if (isAsync(fn) || fn.asteriskToken || fn.parameters.length !== 1 || !fn.body?.statements) return;
    const [param] = fn.parameters;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return;
    const [first, ...rest] = fn.body.statements;
    if (!first || !ts.isIfStatement(first) || first.elseStatement) return;
    const test = strip(first.expression);
    if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== K.EqualsEqualsEqualsToken
        || !ts.isTypeOfExpression(test.left) || !ts.isStringLiteralLike(test.right)
        || !sameRef(refOf(test.left.expression), refOf(param.name))) return;
    const branch = first.thenStatement;
    const result = ts.isBlock(branch) ? branch.statements[0] : branch;
    if (!result || !ts.isReturnStatement(result) || !result.expression || !ts.isStringLiteralLike(result.expression)) return;
    const tag = result.expression.text;
    const otherReturn = node => {
      if (isFunctionNode(node)) return false;
      if (ts.isReturnStatement(node)) return node.expression
        && (!ts.isStringLiteralLike(node.expression) || node.expression.text === tag);
      return ts.forEachChild(node, otherReturn);
    };
    if (rest.some(otherReturn)) return;
    const guard = { tag, kind: test.right.text };
    tagGuards.set(fn, guard);
    return guard;
  }
  // Restrict helper analysis to stable bindings. A property on a
  // runtime receiver may be a getter or an overridden method.
  function stableHelper(callee) {
    if (ts.isIdentifier(callee)) return !runtimeAssigned(valueAt(callee));
    return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
      && (moduleOfNode(callee)?.namespaces.has(checker.getSymbolAtLocation(callee.expression))
        || callee.expression.text === 'exports' && !refOf(callee.expression)
          && moduleOfNode(callee)?.exports.get(callee.name.text)?.value === functionAt(callee))
      && !runtimeAssigned(valueAt(callee.expression)) && !writtenKeys().has(callee.name.text);
  }
  function tagComparison(condition, ref) {
    if (!ref.symbol || !ts.isBinaryExpression(condition)
        || ![K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(condition.operatorToken.kind)) return;
    const left = strip(condition.left), right = strip(condition.right);
    const [operand, literal] = ts.isStringLiteralLike(left) ? [right, left] : [left, right];
    if (!ts.isStringLiteralLike(literal)) return;
    const value = ts.isIdentifier(operand) ? guardAlias(operand, ref) : operand;
    if (!value) return;
    if (ts.isTypeOfExpression(value) && sameRef(refOf(value.expression), ref)) return literal.text;
    if (!ts.isCallExpression(value) || value.arguments.length !== 1 || !sameRef(refOf(value.arguments[0]), ref)) return;
    const callee = strip(value.expression);
    if (!stableHelper(callee)) return;
    const fn = functionAt(callee);
    const guard = fn && specializable(fn) && returnedTag(fn);
    if (guard && guard.tag === literal.text) return guard.kind;
  }
  // The facts of `ref` left by a comparison of `tag(ref)` with a string, where `tag` is a
  // function of the package that names the kind of its argument: those its copy for such an
  // argument can return the string for (or another value than it). Undefined for another test.
  const tagCopies = new Set();
  function tagNarrowing(condition, positive, ref, list) {
    if (!ref.symbol || !ts.isBinaryExpression(condition)
        || ![K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(condition.operatorToken.kind)) return undefined;
    const left = strip(condition.left), right = strip(condition.right);
    const [operand, literal] = ts.isStringLiteralLike(left) ? [right, left] : [left, right];
    if (!ts.isStringLiteralLike(literal)) return undefined;
    const value = ts.isIdentifier(operand) ? guardAlias(operand, ref) : operand;
    if (!value || !ts.isCallExpression(value) || value.arguments.length !== 1 || !sameRef(refOf(value.arguments[0]), ref)) return undefined;
    const callee = strip(value.expression);
    const fn = (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && stableHelper(callee) && functionAt(callee);
    if (!fn || !specializable(fn) || freeThis(fn) || isAsync(fn) || fn.asteriskToken || fn.parameters.length !== 1
        || !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].dotDotDotToken || fn.parameters[0].initializer || readsArguments(fn)) return undefined;
    const equal = (condition.operatorToken.kind === K.EqualsEqualsEqualsToken) === positive;
    return list.filter(fact => {
      // (Asked of a copy of its own, never emitted: the copy calls run may also take null.)
      const suffix = variantNamed(fn, 'tag:' + (isEmpty(fact) ? fact : kindOf(fact)));
      tagCopies.add(suffix);
      add(paramSlot(fn.parameters[0], suffix), [fact]);
      walkVariant(fn, suffix);
      const result = read(returnSlot(fn, suffix));
      if (!equal) return result.some(tag => !textFact(tag)) || textsOf(result) === undefined || [...textsOf(result)].some(text => text !== literal.text);
      return result.some(textFact) && textsOf(result)?.has(literal.text) !== false;
    });
  }
  // The value a variable is about: `x` of `var flag = tag(x) === 'text'` and `var kind = tag(x)`.
  function testedInput(node) {
    const decl = symbolAt(node)?.valueDeclaration;
    const test = decl && ts.isVariableDeclaration(decl) && decl.initializer && strip(decl.initializer);
    if (!test) return undefined;
    const call = (ts.isBinaryExpression(test) ? [test.left, test.right] : [test]).map(strip).find(side => ts.isCallExpression(side) && side.arguments.length === 1);
    const input = call && strip(call.arguments[0]);
    return input && ts.isIdentifier(input) ? input : undefined;
  }
  // A flag initialized before the test in an enclosing block. A write
  // to either the flag or the input would invalidate the relation.
  function guardAlias(node, ref) {
    const symbol = symbolAt(node);
    const decl = symbol?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || decl.end > node.pos
        || !ts.isVariableStatement(decl.parent.parent)) return;
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block) || !ts.findAncestor(node, parent => parent === block)) return;
    const fn = enclosingFunction(decl);
    if (!fn || fn !== enclosingFunction(node) || fn !== enclosingFunction(ref.symbol.valueDeclaration)) return;
    const input = ref.symbol.valueDeclaration;
    if (!ts.isParameter(input) && (!ts.isVariableDeclaration(input) || input.end > decl.pos)) return;
    const writes = writesIn(fn.body);
    if (writes.get(symbol)?.some(site => site !== decl)) return;
    const changes = writes.get(ref.symbol)?.filter(site => site !== input);
    if (changes?.length) {
      // Ignore writes after the test and inside mutually exclusive arms.
      // Later loop iterations can see a write from an earlier one.
      const skipped = [];
      for (let child = node; child !== block; child = child.parent) {
        const parent = child.parent;
        if (ts.isIterationStatement(parent, false) || ts.isIfStatement(parent)
            && child === parent.expression && assigns(child, ref)) return;
        if (ts.isIfStatement(parent) && child === parent.elseStatement) skipped.push(parent.thenStatement);
      }
      if (changes.some(site => site.end > decl.pos && site.pos < node.pos
          && !skipped.some(arm => site.pos >= arm.pos && site.end <= arm.end))) return;
    }
    return strip(decl.initializer);
  }
  // The facts left when `condition` evaluates to `truth`.
  function narrowBy(condition, truth, ref, list) {
    condition = strip(condition);
    if (ts.isPrefixUnaryExpression(condition) && condition.operator === K.ExclamationToken) {
      return narrowBy(condition.operand, !truth, ref, list);
    }
    if (sameRef(refOf(condition), ref)) {
      return truth ? list.filter(fact => !isEmpty(fact) && fact !== 'false' && fact !== "''") : list.filter(fact => !truthyOnly(fact));
    }
    if (ref.symbol && (ts.isIdentifier(condition) || ts.isBinaryExpression(condition)
        && (ts.isStringLiteralLike(strip(condition.left)) || ts.isStringLiteralLike(strip(condition.right))))) {
      const comparison = ts.isIdentifier(condition) ? guardAlias(condition, ref) : condition;
      const kind = comparison && tagComparison(comparison, ref);
      if (kind && primitiveTags.has(kind)) {
        const positive = (comparison.operatorToken.kind === K.EqualsEqualsEqualsToken) === truth;
        extraNarrowings++;
        return list.filter(fact => TYPEOF[kind](fact) === positive);
      }
      const kept = comparison && list.length && tagNarrowing(comparison, truth, ref, list);
      if (kept) {
        if (kept.length < list.length) extraNarrowings++;
        return kept;
      }
    }
    if (ts.isPropertyAccessExpression(condition) && sameRef(refOf(condition.expression), ref)
        && viewTest(condition, list) !== undefined) {
      return list.filter(fact => isEmpty(fact) || fact.startsWith('lib:') === truth);
    }
    // `!x.length`: reading the member of a missing `x` throws, whatever the test gives.
    if (ts.isPropertyAccessExpression(condition) && !condition.questionDotToken && sameRef(refOf(strip(condition.expression)), ref)
        && list.some(isEmpty) && !list.every(isEmpty)) {
      dereferenceNarrowings++;
      return withTexts(list.filter(fact => !isEmpty(fact)), list.texts);
    }
    if (ts.isCallExpression(condition)) return narrowByCall(condition, truth, ref, list);
    if (!ts.isBinaryExpression(condition)) return list;
    const constant = builtinTypeof(condition);
    if (constant !== undefined) return constant === truth ? list : [];
    const operator = condition.operatorToken.kind;
    if (operator === K.AmpersandAmpersandToken) {
      if (truth) return narrowBy(condition.right, true, ref, narrowBy(condition.left, true, ref, list));
      // False: the left side is false, or it is true and the right side false.
      const failed = narrowBy(condition.left, false, ref, list);
      const second = narrowBy(condition.right, false, ref, narrowBy(condition.left, true, ref, list));
      return list.filter(fact => failed.includes(fact) || second.includes(fact));
    }
    if (operator === K.BarBarToken) {
      const leftFalse = narrowBy(condition.left, false, ref, list);
      if (!truth) return narrowBy(condition.right, false, ref, leftFalse);
      // Only evaluate the second test on the path where the first failed.
      const first = narrowBy(condition.left, true, ref, list);
      const second = narrowBy(condition.right, true, ref, leftFalse);
      return [...new Set([...first, ...second])];
    }
    if (operator === K.InstanceOfKeyword && sameRef(refOf(condition.left), ref)) {
      const target = strip(condition.right);
      if (ts.isIdentifier(target) && (target.text === 'Array' || TYPED_ARRAY_NAMES.includes(target.text))
          && builtinPath(target)) return arrayTestFacts(list, target.text, truth);
      const info = model.requiredInstanceClass(condition) ?? model.classOfIdentifier(target);
      if (!info) return list;
      if (!truth) return list.filter(fact => !(fact.startsWith('class:') && chain(classByOrder.get(Number(fact.slice(6)))).includes(info)));
      // A catch binding (any thrown value) that is an instance of the class.
      if (ref.symbol?.valueDeclaration && ts.isCatchClause(ref.symbol.valueDeclaration.parent)) return ['class:' + info.order];
      const kept = [];
      for (const fact of list) {
        if (!fact.startsWith('class:')) continue;
        const of = classByOrder.get(Number(fact.slice(6)));
        if (chain(of).includes(info)) kept.push(fact);
        else if (chain(info).includes(of)) kept.push('class:' + info.order);
      }
      return kept;
    }
    // Relational comparisons with undefined are always false. A successful
    // comparison rules it out on either side, including in loop bodies.
    if (truth && ref.symbol && [K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken].includes(operator)
        && list.includes('undefined') && list.every(fact => fact === 'number' || fact === 'undefined')
        && (sameRef(refOf(condition.left), ref) || sameRef(refOf(condition.right), ref)) && !assigns(condition, ref)) {
      extraNarrowings++;
      return list.filter(fact => fact !== 'undefined');
    }
    const equal = operator === K.EqualsEqualsEqualsToken || operator === K.EqualsEqualsToken;
    const strict = operator === K.EqualsEqualsEqualsToken || operator === K.ExclamationEqualsEqualsToken;
    if (!equal && operator !== K.ExclamationEqualsEqualsToken && operator !== K.ExclamationEqualsToken) return list;
    const positive = equal === truth;
    for (const [a, b] of [[condition.left, condition.right], [condition.right, condition.left]]) {
      const side = strip(a);
      const other = strip(b);
      // typeof ref === 'kind'
      if (ts.isTypeOfExpression(side) && sameRef(refOf(side.expression), ref) && ts.isStringLiteralLike(other)) {
        const test = TYPEOF[other.text];
        if (!test) return list;
        return list.filter(fact => test(fact) === positive);
      }
      // `ref.nodeType === TEXT_NODE`: an instance of the classes whose constant matches (see
      // impliedClass).
      if (positive && ts.isPropertyAccessExpression(side) && !side.questionDotToken && sameRef(refOf(strip(side.expression)), ref)) {
        const value = constantValue(other);
        const kept = value && classNarrowing(list, side.name.text, value.value, strict);
        if (kept) return kept;
      }
      if (!sameRef(refOf(side), ref)) continue;
      // `ref !== false` leaves out the known-false boolean (and `=== false` keeps only booleans).
      if (strict && other.kind === K.FalseKeyword) return list.filter(fact => positive ? fact === 'boolean' || fact === 'false' : fact !== 'false');
      // `ref === 'text'`: that string, or any of the others.
      if (ts.isStringLiteralLike(other) && list.some(textFact)) {
        const texts = textsOf(list);
        if (positive) return strict ? withTexts(list.filter(textFact), new Set(!texts || texts.has(other.text) ? [other.text] : [])) : list;
        return texts?.has(other.text) ? withTexts([...list], new Set([...texts].filter(text => text !== other.text))) : list;
      }
      const empty = other.kind === K.NullKeyword ? 'null' : ts.isIdentifier(other) && other.text === 'undefined' ? 'undefined' : undefined;
      if (!empty) return list;
      // `== null` and `== undefined` test both empty values.
      const matches = strict ? fact => fact === empty : isEmpty;
      return list.filter(fact => matches(fact) === positive);
    }
    return list;
  }
  // Whether a statement always leaves the statements after it.
  function exits(statement) {
    if (!statement) return false;
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement) || ts.isBreakStatement(statement)
        || ts.isContinueStatement(statement)) return true;
    if (ts.isBlock(statement)) return statement.statements.some(exits);
    if (ts.isIfStatement(statement)) return exits(statement.thenStatement) && exits(statement.elseStatement);
    return false;
  }
  // Whether evaluating a statement always reads a member of `ref` (outside branches, closures
  // and optional chains): an expression statement, a declaration's initializers, a `return`,
  // `throw` or `if` condition.
  let dereferenceNarrowings = 0;
  function dereferences(statement, ref) {
    const roots = ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) || ts.isThrowStatement(statement)
      || ts.isIfStatement(statement) || ts.isSwitchStatement(statement) ? [statement.expression]
      : ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(declaration => declaration.initializer) : [];
    let found = false;
    const visit = node => {
      if (!node || found || isFunctionNode(node)) return;
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !node.questionDotToken
          && sameRef(refOf(strip(node.expression)), ref)) {
        found = true;
        return;
      }
      if (ts.isBinaryExpression(node) && [K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken].includes(node.operatorToken.kind)) {
        visit(node.left);
        return;
      }
      if (ts.isConditionalExpression(node)) {
        visit(node.condition);
        return;
      }
      if (ts.isCallExpression(node) && node.questionDotToken) return;
      ts.forEachChild(node, visit);
    };
    roots.forEach(visit);
    return found;
  }
  // Each read has the same enclosing guards and intervening writes on every
  // pass. Keep those checks in source order and apply them to the current
  // facts. Whether a call can return still depends on this pass's targets.
  const guardsOf = byNode(node => {
    const ref = refOf(node);
    const steps = [];
    const paths = [];
    let dereferenced = false;
    const guard = (condition, truth, region) => {
      if (!assigns(region, ref, node)) steps.push(list => narrowBy(condition, truth, ref, list));
    };
    for (let child = node, parent = node.parent; parent && !isFunctionNode(child); child = parent, parent = parent.parent) {
      if (ts.isIfStatement(parent) && child !== parent.expression) {
        guard(parent.expression, child === parent.thenStatement, child);
      } else if (ts.isCaseClause(parent) && child !== parent.expression
          && parent.statements.length > 0 && ts.isBreakStatement(parent.statements.at(-1))
          && ts.isCaseBlock(parent.parent) && ts.isSwitchStatement(parent.parent.parent)) {
        const clauses = parent.parent.clauses;
        const prev = clauses[clauses.indexOf(parent) - 1];
        const fallsThrough = prev && (!prev.statements.length
          || ![K.BreakStatement, K.ReturnStatement, K.ThrowStatement].includes(prev.statements.at(-1).kind));
        const disc = !fallsThrough && strip(parent.parent.parent.expression);
        if (disc && ts.isPropertyAccessExpression(disc) && !disc.questionDotToken && sameRef(refOf(disc.expression), ref)
            && !assigns(parent, ref, node)) {
          const constant = constantValue(strip(parent.expression));
          if (constant) steps.push(list => {
            const kept = classNarrowing(list, disc.name.text, constant.value, true);
            return kept?.length ? kept : list;
          });
        }
      } else if (ts.isConditionalExpression(parent) && child !== parent.condition) {
        guard(parent.condition, child === parent.whenTrue, child);
      } else if (ts.isBinaryExpression(parent) && child === parent.right
          && (parent.operatorToken.kind === K.AmpersandAmpersandToken || parent.operatorToken.kind === K.BarBarToken)) {
        guard(parent.left, parent.operatorToken.kind === K.AmpersandAmpersandToken, child);
      } else if (ts.isForInStatement(parent) && child === parent.statement && ref.symbol
          && sameRef(refOf(strip(parent.expression)), ref) && !assigns(parent.statement, ref, node)) {
        // `for (k in x)` runs its body only for keys of an object: `x` is neither null nor
        // undefined there, while the body leaves it alone.
        steps.push(list => {
          if (!list.some(isEmpty)) return list;
          forInReads.add(nodeId(node));
          return list.filter(fact => !isEmpty(fact));
        });
      } else if ((ts.isWhileStatement(parent) || ts.isForStatement(parent)) && child === parent.statement) {
        // The loop runs its body again after the body and the incrementor.
        const condition = ts.isWhileStatement(parent) ? parent.expression : parent.condition;
        // A read in the body sees the condition's narrowing unless the body may change the
        // reference before the read (the incrementor runs before the condition again).
        if (condition && !assigns(condition, ref)) guard(condition, true, parent.statement);
      } else if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
        const statements = parent.statements;
        const index = statements.indexOf(child);
        let needDeref = !dereferenced;
        for (let i = index - 1; i >= 0; i--) {
          // Stop at the first intervening write. Earlier guards and reads
          // cannot tell us anything about the value after that write.
          if (assigns(statements[i + 1], ref, i + 1 === index ? node : undefined)) break;
          const statement = statements[i];
          // A statement that always reads a member of the reference (`ref.x`) has thrown a
          // TypeError unless the reference held an object. Nothing in between may change it:
          // no assignment to it, and for a property (`a.k`, `this.k`) no code that could run
          // anything else (a call, `new`, a tagged template, `delete`, an accessor).
          // (Applied last, where nothing else narrows the read.)
          if (needDeref && dereferences(statement, ref)) {
            // Every earlier read would have to cross this same region.
            needDeref = false;
            if (ref.symbol) dereferenced = true;
            else if (!runsCode(statements[index], node)) paths.push({ statements, from: i, to: index });
          }
          if (!ts.isIfStatement(statement)) continue;
          if (exits(statement.thenStatement) && !statement.elseStatement) steps.push(list => narrowBy(statement.expression, false, ref, list));
          else if (statement.elseStatement && exits(statement.elseStatement) && !exits(statement.thenStatement)
            && !assigns(statement.thenStatement, ref)) steps.push(list => narrowBy(statement.expression, true, ref, list));
          else {
            // `if (!x) x = value;`: what the test lets by, or the value.
            // (A property keeps it while nothing in between runs code that may write it.)
            const value = !statement.elseStatement && (ref.symbol || !runsCode(statements[index], node))
              && assignedValue(statement.thenStatement, ref);
            if (value) {
              const between = { statements, from: i + 1, to: index };
              steps.push(list => {
                if (!ref.symbol && !noCallsBetween(between)) return list;
                const passed = narrowBy(statement.expression, false, ref, list);
                const stored = typeOf(value, narrowContext);
                return list.filter(fact => passed.includes(fact) || stored.includes(fact)
                  || textFact(fact) && stored.some(textFact) || fact === 'boolean' && stored.includes('false'));
              });
            }
          }
        }
      }
    }
    return { steps, dereferenced, paths };
  });
  // The value of a statement that only assigns it to `ref`.
  function assignedValue(statement, ref) {
    if (ts.isBlock(statement)) return statement.statements.length === 1 ? assignedValue(statement.statements[0], ref) : undefined;
    const expression = ts.isExpressionStatement(statement) && strip(statement.expression);
    return expression && ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.EqualsToken
      && sameRef(refOf(strip(expression.left)), ref) && !assigns(expression.right, ref) ? expression.right : undefined;
  }
  let narrowContext;
  function noCallsBetween({ statements, from, to }) {
    for (let i = from; i < to; i++) if (runsCode(reaching(statements[i]))) return false;
    return true;
  }
  function narrow(node, list) {
    const ref = refOf(node);
    // A catch binding has no facts of its own. Only `instanceof` tells what it holds.
    if (!list.length && !(ref?.symbol?.valueDeclaration && ts.isCatchClause(ref.symbol.valueDeclaration.parent))) return list;
    if (!ref || ref.symbol && changedByClosure(ref.symbol)) return list;
    const { steps, dereferenced, paths } = guardsOf(node);
    for (const step of steps) list = step(list);
    if (list.some(isEmpty) && (dereferenced || paths.some(noCallsBetween))) {
      list = list.filter(fact => !isEmpty(fact));
      dereferenceNarrowings++;
    }
    return list;
  }

  // A read narrowed to one primitive type (and perhaps empty values) where its binding holds a
  // primitive union, or that a guard call narrowed: the lowered read asserts the narrower type,
  // which TypeScript's own narrowing does not see (a guard call, constant-argument evidence).
  const narrowedReads = new Map();
  const narrowedArrays = new Set();
  const readFacts = new Map();
  // The facts an update (`x++`, `--x`) reads.
  const updateReads = new Map();
  // Guards such as x < limit rule out undefined on entry, but the
  // target of a write still has its declared storage type.
  function updateFacts(node, facts, context) {
    const target = strip(node);
    if (!ts.isIdentifier(target)) return facts;
    const symbol = checker.getSymbolAtLocation(target);
    const decl = symbol?.valueDeclaration;
    if (!decl || !(ts.isParameter(decl) || ts.isVariableDeclaration(decl))) return facts;
    const stored = bindingFacts(symbol, target, context);
    return optionalNumeric(stored) ? stored : facts;
  }
  const forInReads = new Set();
  const emptyReads = new Set();
  const dereferencedReads = new Set();
  function narrowedRead(node, list, context) {
    const before = extraNarrowings;
    const dereferencedBefore = dereferenceNarrowings;
    const outer = narrowContext;
    narrowContext = context;
    const narrowed = narrow(node, list);
    narrowContext = outer;
    // (Narrowing leaves some of the values held.)
    const facts = narrowed === list || narrowed.texts ? narrowed : withTexts([...narrowed], textsOf(list));
    const key = nodeId(node) + sfx(node, context);
    if (dereferenceNarrowings !== dereferencedBefore) dereferencedReads.add(key);
    else dereferencedReads.delete(key);
    readFacts.set(key, facts);
    if (facts.some(isEmpty)) emptyReads.add(key);
    const primitives = list => [...new Set(list.filter(fact => PRIMITIVES.includes(fact)))];
    const kept = primitives(facts);
    let text;
    if ((primitives(list).length > 1 || extraNarrowings !== before) && kept.length === 1
        && facts.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact))) {
      text = [kept[0], ...new Set(facts.filter(isEmpty).sort())].join(' | ');
    } else if (extraNarrowings !== before && !facts.every(isEmpty) && facts.every(fact => isEmpty(fact)
        || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) {
      text = [...new Set(librariesOf(facts)), ...new Set(facts.filter(isEmpty))].sort().join(' | ');
    }
    if (extraNarrowings !== before && list.some(textFact) && facts.some(fact => fact.startsWith('array:'))
        && facts.every(fact => isEmpty(fact) || fact.startsWith('array:')
          || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) narrowedArrays.add(key);
    else narrowedArrays.delete(key);
    if (narrowedReads.has(key) && narrowedReads.get(key) !== text) narrowedReads.set(key, undefined);
    else narrowedReads.set(key, text);
    return facts;
  }

  // ---- Sharing: arrays and dictionaries whose identity is observable ----
  // Arrays, records and dictionaries are values in the compiled code unless JavaScript's
  // sharing of them can be observed. A collection kind (the canonical element slot of an array
  // kind, the root of a dictionary) is shared when one of its values is changed in place
  // somewhere (`push`, an element or key write, `delete`) and one of its values can be held by
  // two live references: a value read through a reference (a property or element read, a
  // parameter, `this`, an assignment's value, or a local used again later) that is stored,
  // returned or bound again; a local captured by two closures, or by a closure that is not
  // passed straight to a call; a module variable read by a function. A shared kind lowers to a
  // handle (a generated class holding the collection), so every reference sees every change.
  // The analysis is flow-insensitive and per kind, so it may make a kind shared whose sharing
  // a finer analysis would prove invisible: that keeps exact semantics, only with a handle.
  const sharing = { mutated: [], aliased: [], uses: new Map(), allocations: new Map() };
  // Dictionary kinds some `Object.create(proto)` creates (reads walk the prototype chain), and
  // the calls of it whose argument may be `undefined`.
  const inheriting = new Set();
  const createsFromUndefined = new Set();
  // The dictionaries some code of the package reads by a computed key.
  const readDictionaries = new Set();
  const inherits = root => [...inheriting].some(id => find(id) === find(root));
  const collectionFacts = list => list.filter(fact => fact.startsWith('array:') || fact.startsWith('record:'));
  const mutates = list => { if (collectionFacts(list).length) sharing.mutated.push(collectionFacts(list)); };
  // A use of a collection through its reference: lowered through the handle of a shared kind.
  function collectionUse(node, list, context) {
    const kinds = collectionFacts(list);
    if (!kinds.length) return;
    const key = nodeId(strip(node)) + sfx(node, context);
    sharing.uses.set(key, [...new Set([...(sharing.uses.get(key) ?? []), ...list])]);
  }
  const enclosingFunction = node => ts.findAncestor(node.parent, isFunctionNode);
  const referencesOf = new Map();
  function references(symbol) {
    if (referencesOf.has(symbol)) return referencesOf.get(symbol);
    const decl = symbol.valueDeclaration;
    const scope = enclosingFunction(decl) ?? decl.getSourceFile();
    const found = [];
    (function visit(node) {
      const named = ts.isIdentifier(node) && node !== decl.name && (ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : symbolAt(node));
      if (named && model.resolve(named) === symbol) found.push(node);
      ts.forEachChild(node, visit);
    })(scope);
    referencesOf.set(symbol, found);
    return found;
  }
  // The closures (other than the declaring function) that reference a local.
  const closuresOf = symbol => {
    const own = enclosingFunction(symbol.valueDeclaration);
    return [...new Set(references(symbol).map(enclosingFunction).filter(fn => fn && fn !== own))];
  };
  // A closure passed straight to a call (`list.forEach(function (x) { ... })`) lives only for it.
  const passedToCall = fn => {
    let node = fn;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    return ts.isCallExpression(node.parent) && node.parent.arguments.includes(node);
  };
  // Whether reading this local makes a second live reference to its value.
  function capturedShared(symbol) {
    const closures = closuresOf(symbol);
    return closures.length > 1 || closures.some(fn => !passedToCall(fn));
  }
  // Whether `expression`, flowing into a new holder at `sink`, leaves its old holder live.
  function keepsReference(expression, sink, named = undefined) {
    expression = strip(expression);
    if (ts.isIdentifier(expression)) {
      if (expression.text === 'undefined' && !named) return false;
      const symbol = named ?? model.resolve(checker.getSymbolAtLocation(expression));
      const decl = symbol?.valueDeclaration;
      if (!decl) return false;
      if (ts.isParameter(decl)) return true;
      if (!ts.isVariableDeclaration(decl)) return false;
      const own = enclosingFunction(decl);
      if (!own || enclosingFunction(expression) !== own || closuresOf(symbol).length) return true;
      // A local not used again after it is stored moves its value.
      // After a `return` only the rest of its own expression runs, and `finally` blocks around it.
      const exit = ts.findAncestor(sink, node => node === own || ts.isReturnStatement(node));
      if (exit !== own && enclosingFunction(exit) === own) {
        const after = [exit];
        for (let node = exit; node !== own; node = node.parent) {
          if (ts.isTryStatement(node.parent) && node.parent.finallyBlock && node.parent.finallyBlock !== node) after.push(node.parent.finallyBlock);
        }
        return references(symbol).some(use => use !== expression && use.pos >= sink.end
          && after.some(node => use.pos >= node.pos && use.end <= node.end));
      }
      const loops = [];
      for (let node = sink.parent; node && node !== own; node = node.parent) if (ts.isIterationStatement(node, false)) loops.push(node);
      return references(symbol).some(use => use !== expression
        && (use.pos >= sink.end || loops.some(loop => use.pos >= loop.pos && use.end <= loop.end)));
    }
    if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression) || expression.kind === K.ThisKeyword) return true;
    if (ts.isBinaryExpression(expression)) {
      const operator = expression.operatorToken.kind;
      if (ts.isAssignmentOperator(operator)) return true;
      if (operator === K.BarBarToken || operator === K.AmpersandAmpersandToken || operator === K.QuestionQuestionToken) {
        return keepsReference(expression.left, sink) || keepsReference(expression.right, sink);
      }
      if (operator === K.CommaToken) return keepsReference(expression.right, sink);
      return false;
    }
    if (ts.isConditionalExpression(expression)) return keepsReference(expression.whenTrue, sink) || keepsReference(expression.whenFalse, sink);
    return false;
  }
  // A value stored, returned or bound at `sink`.
  function flowsFrom(expression, list, sink = expression, named = undefined) {
    if (collectionFacts(list).length && keepsReference(expression, sink, named)) sharing.aliased.push(collectionFacts(list));
  }
  // A local captured by closures, or module state read by a function: a second reference.
  function capturedRead(node, symbol, facts) {
    const decl = symbol?.valueDeclaration;
    if (!decl || !(ts.isParameter(decl) || ts.isVariableDeclaration(decl)) || !collectionFacts(facts).length) return;
    const own = enclosingFunction(decl);
    if (own ? enclosingFunction(node) !== own && capturedShared(symbol) : enclosingFunction(node)) {
      sharing.aliased.push(collectionFacts(facts));
    }
  }
  const sharedKindsCache = { value: undefined };
  function sharedKinds() {
    if (sharedKindsCache.value) return sharedKindsCache.value;
    const kinds = lists => new Set(lists.flat().map(canonicalFact));
    const mutated = kinds(sharing.mutated);
    const shared = new Set([...kinds(sharing.aliased)].filter(kind => mutated.has(kind)
      && (kind.startsWith('array:') || recordInfo(Number(kind.slice(7))).dict !== undefined)));
    // A dictionary with a prototype is a handle holding it.
    for (const root of inheriting) shared.add('record:' + find(root));
    sharedKindsCache.value = shared;
    return shared;
  }
  // The shared kind of a list of facts, if any.
  const sharedKindOf = list => list && list.map(canonicalFact).find(fact => sharedKinds().has(fact));

  // ---- Expressions ----
  let steps = 0;
  function typeOf(node, context) {
    if (++steps % 4096 === 0 && Date.now() > deadline) overBudget(context.fn ?? node);
    if (!TRACE) return converting(node, typeOfNode(node, context));
    const outer = tracing;
    tracing = node;
    try {
      return converting(node, typeOfNode(node, context));
    } finally {
      tracing = outer;
    }
  }
  // The classes whose instances the package converts to a primitive (`worker + ''`,
  // `String(worker)`, `workers.join()`), which calls toString() or valueOf() without naming them.
  const convertedClasses = new Set();
  const derives = (info, base) => {
    for (let current = info; current; current = current.base) if (current === base) return true;
    return false;
  };
  function converting(node, facts) {
    const { parent } = node;
    const held = ts.isBinaryExpression(parent) && [K.PlusToken, K.PlusEqualsToken].includes(parent.operatorToken.kind) || ts.isTemplateSpan(parent)
      || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node) && ts.isIdentifier(parent.expression)
        && /^(?:String|(?:[A-Z]\w*)?Error)$/u.test(parent.expression.text) ? facts
      : ts.isPropertyAccessExpression(parent) && parent.expression === node && ['join', 'toString'].includes(parent.name.text)
        ? facts.filter(fact => fact.startsWith('array:')).flatMap(fact => read(Number(fact.slice(6)))) : [];
    for (const info of classesOf(held)) convertedClasses.add(info);
    return facts;
  }
  function typeOfNode(node, context) {
    node = strip(node);
    switch (node.kind) {
      case K.NumericLiteral: return ['number'];
      case K.StringLiteral: case K.NoSubstitutionTemplateLiteral: return withTexts(['string'], new Set([node.text]));
      case K.TemplateExpression:
        for (const span of node.templateSpans) typeOf(span.expression, context);
        return ['string'];
      case K.TrueKeyword: case K.FalseKeyword: return ['boolean'];
      case K.NullKeyword: return ['null'];
      case K.RegularExpressionLiteral: return ['regexp'];
      case K.ThisKeyword:
        // A function no class holds: the receivers its calls pass (see receiverSlot).
        if (context.receiver !== undefined) return read(context.receiver);
        if (!context.thisClasses.length) {
          note(node, '`this` outside a constructor, method or accessor');
          return [];
        }
        return context.thisClasses.map(info => 'class:' + info.order);
      case K.Identifier: {
        const listOwner = argumentList(node);
        if (listOwner) return listFacts(node, listOwner, sfx(listOwner, context));
        const table = model.tables.get(node);
        if (table) return read(tableSlots.get(table));
        if (node.text === 'undefined') return ['undefined'];
        const assigned = assignedFacts(node, context);
        const facts = narrowedRead(node, assigned ?? bindingFacts(symbolAt(node), node, context), context);
        capturedRead(node, model.resolve(symbolAt(node)), facts);
        return facts;
      }
      case K.ArrayLiteralExpression: {
        if (emptied.has(node)) {
          const s = sfx(node, context);
          const root = slot('rec:' + nodeId(node) + s, 'record');
          recordLiterals.set(nodeId(node) + s, [node, root]);
          recordInfo(root);
          sharing.allocations.set(nodeId(node) + s, { node, facts: ['record:' + find(root)] });
          return ['record:' + find(root)];
        }
        const element = elementSlot(node, sfx(node, context));
        // Its positions, made when the literal is first seen (before anything joins its elements).
        const literalKey = nodeId(node) + sfx(node, context);
        if (!tupleLiterals.has(literalKey)) {
          tupleLiterals.add(literalKey);
          if (find(element) === element && !tuples.has(element) && node.elements.every(item => !ts.isSpreadElement(item) && !ts.isOmittedExpression(item))) {
            tuples.set(element, node.elements.map((_, index) => slot(`position:${literalKey}:${index}`, 'position')));
          } else {
            tuples.set(find(element), tuples.get(find(element)) ?? []);
            breakTuple(element);
          }
        }
        const positions = tuples.get(find(element));
        for (const [index, item] of node.elements.entries()) {
          if (ts.isSpreadElement(item)) {
            const spreadFacts = typeOf(item.expression, context);
            collectionUse(item.expression, spreadFacts, context);
            const spread = arrayElement(spreadFacts);
            if (spread !== undefined) {
              unify(element, spread);
              // The spread copies references to the elements.
              if (collectionFacts(read(spread)).length) sharing.aliased.push(collectionFacts(read(spread)));
            }
          } else {
            const value = typeOf(item, context);
            flowsFrom(item, value);
            add(element, value);
            if (positions?.length === node.elements.length) add(positions[index], value);
          }
        }
        sharing.allocations.set(nodeId(node) + sfx(node, context), { node, facts: ['array:' + element] });
        return ['array:' + element];
      }
      case K.ObjectLiteralExpression: {
        const s = sfx(node, context);
        // A literal that is an instance of a class (see recordAsClass): its fields are the
        // instance's properties.
        const asClass = recordClasses.get(node);
        if (asClass) {
          for (const property of node.properties) {
            const key = property.name.text;
            const value = ts.isShorthandPropertyAssignment(property)
              ? bindingFacts(checker.getShorthandAssignmentValueSymbol(property), property.name, context) : typeOf(property.initializer, context);
            if (ts.isShorthandPropertyAssignment(property)) capturedRead(property.name, model.resolve(checker.getShorthandAssignmentValueSymbol(property)), value);
            flowsFrom(ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer, value);
            const owner = declaringClass(asClass, key);
            if (owner) add(propertySlot(owner, key), value);
            else if (hoist(asClass, key, true)) add(propertySlot(declaringClass(asClass, key), key), value);
            else note(property, `property ${key} is not declared by class ${asClass.name}`);
          }
          return ['class:' + asClass.order];
        }
        const root = slot('rec:' + nodeId(node) + s, 'record');
        recordLiterals.set(nodeId(node) + s, [node, root]);
        recordInfo(root);
        for (const property of node.properties) {
          if (ts.isSpreadAssignment(property)) {
            if (spreadRecord(root, property, spreadFacts(property, context), s)) continue;
            note(property, 'an object spread of something other than plain objects');
            return [];
          }
          const name = property.name;
          const key = name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) ? name.text : undefined;
          let value;
          if (ts.isPropertyAssignment(property) && key !== undefined) {
            value = typeOf(property.initializer, context);
            flowsFrom(property.initializer, value);
          } else if (ts.isShorthandPropertyAssignment(property)) {
            value = bindingFacts(checker.getShorthandAssignmentValueSymbol(property), property.name, context);
            capturedRead(property.name, model.resolve(checker.getShorthandAssignmentValueSymbol(property)), value);
            flowsFrom(property.name, value, property, model.resolve(checker.getShorthandAssignmentValueSymbol(property)));
          } else if (ts.isMethodDeclaration(property) && key !== undefined) {
            walkFunction(property, [], context.spec);
            value = [fnFact(property, s)];
          } else {
            if (ts.isPropertyAssignment(property)) typeOf(property.initializer, context);
            note(property, 'object literal member with a computed name, spread or accessor');
            return [];
          }
          const info = recordInfo(root);
          if (info.dict === undefined && !info.fields.has(key)) {
            info.fields.set(key, slot(`field:${nodeId(property)}${s}`, key));
            changed = true;
          }
          add(info.dict ?? info.fields.get(key), value);
        }
        sharing.allocations.set(nodeId(node) + s, { node, facts: ['record:' + find(root)] });
        return ['record:' + find(root)];
      }
      case K.FunctionExpression: case K.ArrowFunction:
        walkFunction(node, ts.isArrowFunction(node) ? context.thisClasses : [], context.spec,
          ts.isArrowFunction(node) ? context.receiver : callbackReceiver(node, sfx(node, context)));
        return [fnFact(node, sfx(node, context))];
      case K.PrefixUnaryExpression: {
        const operand = typeOf(node.operand, context);
        if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) {
          updateReads.set(nodeId(node) + sfx(node, context), updateFacts(node.operand, operand, context));
        }
        if (node.operator === K.ExclamationToken) return ['boolean'];
        if ([K.MinusToken, K.PlusToken, K.TildeToken].includes(node.operator)
            && (isUnchecked(node.operand, context) || optionalNumeric(operand))) {
          nanOperands.add(nodeId(node.operand) + sfx(node, context));
        }
        if ((node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) assignTo(node.operand, ['number'], context);
        return operand.length || node.operator !== K.PlusToken ? ['number'] : ['number'];
      }
      case K.PostfixUnaryExpression:
        updateReads.set(nodeId(node) + sfx(node, context), updateFacts(node.operand, typeOf(node.operand, context), context));
        assignTo(node.operand, ['number'], context);
        return ['number'];
      case K.TypeOfExpression:
        // `typeof ac.find` of a defaulted parameter standing for a built-in (see builtinTypeof).
        if (!(ts.isPropertyAccessExpression(strip(node.expression)) && builtinAlias(strip(node.expression).expression))) {
          typeOf(node.expression, context);
        }
        return ['string'];
      case K.VoidExpression: typeOf(node.expression, context); return ['undefined'];
      case K.DeleteExpression: {
        typeOf(node.expression, context);
        const target = strip(node.expression);
        if (ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) mutates(typeOf(target.expression, context));
        return ['boolean'];
      }
      case K.ConditionalExpression: {
        typeOf(node.condition, context);
        // An arm a pure condition proves unreachable: the expression is the other arm.
        const dead = pureCondition(node.condition) ? deadBranch(node.condition, context) : undefined;
        if (dead !== undefined) {
          deadCode.add(nodeId(dead ? node.whenTrue : node.whenFalse) + sfx(node, context));
          return typeOf(dead ? node.whenFalse : node.whenTrue, context);
        }
        const arms = [typeOf(node.whenTrue, context), typeOf(node.whenFalse, context)];
        return withTexts(arms.flat(), joinTexts(...arms));
      }
      case K.BinaryExpression: return binary(node, context);
      case K.AwaitExpression: return fulfilled(typeOf(node.expression, context));
      case K.CallExpression: {
        const result = call(node, context);
        if (!result.length || result.every(fact => fact === 'undefined')) {
          voidCalls.add(nodeId(node) + sfx(node, context));
        }
        return result;
      }
      case K.NewExpression: {
        const exported = model.exportedGlobal(strip(node.expression));
        const target = strip(node.expression);
        const typed = exported?.name ?? (ts.isIdentifier(target) && defaultLibraryName(target) && target.text);
        if (typed === 'Blob' || typed === 'ArrayBuffer') {
          const args = node.arguments ?? [];
          const parts = args.length && strip(args[0]);
          if (typed === 'Blob' && parts && ts.isArrayLiteralExpression(parts)
              && args.length <= 2 && !parts.elements.some(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item))) {
            // Blob parts need not have the same type. Track each expression
            // separately so a string next to bytes does not widen the bytes.
            const inputs = parts.elements.map(part => {
              const facts = typeOf(part, context);
              collectionUse(part, facts, context);
              return facts;
            });
            if (args[1]) typeOf(args[1], context);
            blobCalls.set(nodeId(node) + sfx(node, context), inputs);
          } else for (const arg of args) typeOf(arg, context);
          return ['lib:' + typed];
        }
        if (TYPED_ARRAY_NAMES.includes(typed)) {
          if (exported) constructorAliases.set(target, exported);
          const args = node.arguments ?? [];
          const inputs = args.map(argument => typeOf(argument, context));
          if (args.length === 1 && !ts.isSpreadElement(args[0])) {
            collectionUse(args[0], inputs[0], context);
            copyInputs.set(nodeId(node) + sfx(node, context), { facts: copied(args[0], inputs[0]), typed });
          }
          return ['lib:' + typed];
        }
        if (ts.isIdentifier(node.expression) && node.expression.text === 'Array' && builtinPath(node.expression)
            && node.arguments?.length === 1) {
          const length = typeOf(node.arguments[0], context);
          if (length.length && length.every(fact => fact === 'number' || fact === 'undefined')) {
            const element = elementSlot(node, sfx(node, context));
            // The single non-numeric argument is an element, even for undefined.
            if (length.includes('undefined')) add(element, ['undefined']);
            const facts = ['array:' + element];
            sharing.allocations.set(nodeId(node) + sfx(node, context), { node, facts });
            return facts;
          }
        }
        if (isPromiseConstructor(node.expression)) {
          const executor = node.arguments?.length === 1 && strip(node.arguments[0]);
          if (!executor || !(ts.isFunctionExpression(executor) || ts.isArrowFunction(executor))
              || executor.parameters.length > 2 || executor.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) {
            note(node, 'new Promise needs an inline executor with plain resolve and reject parameters');
            return [];
          }
          const id = fulfillmentSlot(node, context);
          const s = sfx(executor, context);
          contextualCallbacks.add(executor);
          executor.parameters.forEach((param, index) => {
            settlers.set(paramSlot(param, s), { id, reject: index === 1 });
          });
          typeOf(executor, context);
          return ['promise:' + find(id)];
        }
        const table = ts.isElementAccessExpression(node.expression) && model.constructorTables.get(node.expression.expression);
        if (table) {
          typeOf(node.expression.argumentExpression, context);
          const args = node.arguments ?? [];
          const ids = args.map((arg, index) => {
            const id = slot('constructor:' + nodeId(node) + sfx(node, context) + ':' + index, 'constructor argument');
            add(id, typeOf(arg, context));
            return id;
          });
          constructorArgs.set(nodeId(node) + sfx(node, context), ids);
          const targets = [...new Set(table.choices.values())];
          for (const target of targets) flowArguments(target.decl, args, context);
          return targets.map(target => 'class:' + target.order);
        }
        if (ts.isPropertyAccessExpression(target) && !target.questionDotToken && target.name.text === 'constructor') {
          const receiver = typeOf(target.expression, context);
          const bases = classesOf(receiver);
          if (bases.length) {
            const args = node.arguments ?? [];
            const depthOf = info => { let d = 0; for (let u = info.base; u; u = u.base) d++; return d; };
            const all = [...new Set(bases.flatMap(b => [b, ...subclassesOf(b)]))]
              .sort((a, b) => depthOf(b) - depthOf(a) || a.order - b.order);
            const ids = args.map((arg, index) => {
              const id = slot('ctorclone:' + nodeId(node) + sfx(node, context) + ':' + index, 'constructor argument');
              add(id, typeOf(arg, context));
              return id;
            });
            for (const cls of all) flowArguments(cls.decl, args, context);
            const root = bases.length === 1 ? bases[0] : all.at(-1);
            constructorClones.set(nodeId(node) + sfx(node, context), { base: root, classes: all, args: ids, nullable: receiver.some(isEmpty) });
            return all.map(cls => 'class:' + cls.order);
          }
        }
        let info = ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)
          ? model.classOfIdentifier(node.expression) : undefined;
        // `new this.domHandler(...)`: a property that only ever holds one constructor.
        if (!info && ts.isPropertyAccessExpression(strip(node.expression))) info = constructorRead(strip(node.expression), context);
        if (info) {
          flowArguments(info.decl, node.arguments ?? [], context);
          return ['class:' + info.order];
        }
        // `new Error(message)` of a built-in error class: a record of its own properties
        // (`message`, and those given later), lowered as an instance of a subclass declaring them.
        const errorClass = builtinError(node.expression);
        if (errorClass) {
          const args = (node.arguments ?? []).map(argument => typeOf(argument, context));
          const root = slot('err:' + nodeId(node) + sfx(node, context), 'record');
          const info = recordInfo(root);
          (info.errors ??= new Set()).add(node);
          if (!info.fields.has('message')) {
            info.fields.set('message', slot(`field:${find(root)}:message`, 'message'));
            changed = true;
          }
          add(info.fields.get('message'), ['string']);
          if (args[1]?.length) note(node.arguments[1], 'error options (a cause) are unsupported');
          errorAllocations.set(nodeId(node) + sfx(node, context), root);
          return ['record:' + find(root)];
        }
        for (const argument of node.arguments ?? []) typeOf(argument, context);
        const facts = checkerFacts(node);
        if (!facts.length && !(ts.isIdentifier(node.expression) && node.expression.text === 'RegExp')) {
          note(node, 'construction of an unknown constructor');
        }
        return ts.isIdentifier(node.expression) && node.expression.text === 'RegExp' ? ['regexp'] : facts;
      }
      case K.PropertyAccessExpression: return narrowedRead(node, property(node, context), context);
      case K.ElementAccessExpression: {
        const parameter = argumentParameter(node);
        if (parameter) return read(paramSlot(parameter, sfx(parameter, context)));
        const unnamed = unnamedPosition(node);
        if (unnamed) {
          const s = sfx(unnamed.fn, context);
          callbackGroup(unnamed.fn, s).reads = true;
          const id = callbackGroup(unnamed.fn, s).positions[unnamed.index];
          return id === undefined ? [] : read(id);
        }
        const object = typeOf(node.expression, context);
        noteReceiver(node, object);
        collectionUse(node.expression, object, context);
        // A hoisted `var i` is initially undefined. The loop proof
        // includes its numeric initializer, increment and lack of writes.
        const inferredIndex = typeOf(node.argumentExpression, context);
        noteIndex(node, object, inferredIndex, context, false);
        // By default a missing key reads absent. indexStorage replaces this
        // conversion when a write creates the named property "undefined".
        // The receiver may be `undefined` or `null` too (a field only some constructions set).
        const mixedKey = inferredIndex.includes('number') && inferredIndex.some(textFact);
        const missingIndex = (mixedKey || inferredIndex.includes('undefined')) && !model.inBounds(node)
          && inferredIndex.every(fact => fact === 'number' || fact === 'undefined' || mixedKey && textFact(fact))
          && object.some(fact => !isEmpty(fact)) && object.every(fact => fact.startsWith('array:') || textFact(fact)
            || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)) || isEmpty(fact)) && !writes(node);
        if (missingIndex) (mixedKey ? mixedIndexKeys : nanOperands).add(nodeId(node.argumentExpression) + sfx(node, context));
        const index = missingIndex || inferredIndex.includes('undefined') && model.inBounds(node)
          ? ['number'] : inferredIndex;
        // A read of an element of `undefined` (or `null`) always throws a TypeError: it gives no
        // value (the lowering throws it).
        if (object.length && (object.every(fact => fact === 'undefined') || object.every(fact => fact === 'null'))
            && !node.questionDotToken && !(ts.isBinaryExpression(node.parent) && ts.isAssignmentOperator(node.parent.operatorToken.kind)
              && node.parent.left === node) && !((ts.isPrefixUnaryExpression(node.parent) || ts.isPostfixUnaryExpression(node.parent))
              && (node.parent.operator === K.PlusPlusToken || node.parent.operator === K.MinusMinusToken))) {
          nothingReads.set(nodeId(node) + sfx(node, context), object[0]);
          return [];
        }
        // A constant position of a tuple.
        const position = strip(node.argumentExpression);
        const constantIndex = ts.isNumericLiteral(position) ? Number(position.text) : undefined;
        const element = arrayElement(object, constantIndex !== undefined);
        const positions = element !== undefined && tupleOf(element);
        if (positions && Number.isInteger(constantIndex) && constantIndex < positions.length) return read(positions[constantIndex]);
        if (element !== undefined) breakTuple(element);
        // Outside the array a read gives `undefined`, unless the loop proves it in bounds.
        if (element !== undefined && index.every(fact => fact === 'number')) {
          if (!model.inBounds(node) && constantIndexInBounds(node)) evidenceIndexes.add(nodeId(node) + sfx(node, context));
          const facts = [...read(element)];
          if (object.some(textFact) && !facts.includes('string')) facts.push('string');
          if (librariesOf(object).some(name => INDEXED_LIBRARIES.has(name)) && !facts.includes('number')) facts.push('number');
          if (facts.some(fact => fact === 'undefined' || fact === 'null')) emptyElements.add(nodeId(node) + sfx(node, context));
          return model.inBounds(node) || constantIndexInBounds(node) ? facts : [...facts, 'undefined'];
        }
        // An instance of a class used as an array-like (`this[i]`): its index storage.
        if (classesOf(object).length && index.every(fact => fact === 'number')) {
          return classesOf(object).flatMap(info => model.inBounds(node) ? read(indexSlot(info)) : [...read(indexSlot(info)), 'undefined']);
        }
        if (object.some(textFact)) return ['string', 'undefined'];
        // A match: its captures (index 0, the whole match, is always a string; a group may not
        // take part).
        if (object.includes('match') && index.every(fact => fact === 'number')) {
          const literal = strip(node.argumentExpression);
          return ts.isNumericLiteral(literal) && literal.text === '0' ? ['string'] : ['string', 'undefined'];
        }
        // A typed array element (the lowering compares one read outside the array as `undefined`).
        if (librariesOf(object).length && librariesOf(object).every(name => INDEXED_LIBRARIES.has(name)) && index.every(fact => fact === 'number')) {
          if (!model.inBounds(node)) uncheckedElements.add(nodeId(node) + sfx(node, context));
          typedElements.set(nodeId(node) + sfx(node, context), [...new Set(librariesOf(object))]);
          if (new Set(librariesOf(object)).size > 1 && librariesOf(object).includes('Buffer')) viewReads.set(nodeId(node) + sfx(node, context), object);
          else viewReads.delete(nodeId(node) + sfx(node, context));
          // Assigned to a local (`x = list[i]`, as fflate's `cln = c[i]` one past the end): the
          // `undefined` it is in JavaScript.
          if (!model.inBounds(node) && (missingIndex || storedRead(node))) {
            storedElements.add(nodeId(node) + sfx(node, context));
            return ['number', 'undefined'];
          }
          return ['number'];
        }
        // A record read with a computed key is a dictionary; a missing key reads `undefined`.
        if (recordsOf(object).length && dictionaryKey(node, index, context)) {
          const present = ownKeyGuarded(node, index.every(fact => fact === 'string'));
          if (present) presentReads.set(nodeId(node) + sfx(node, context), recordsOf(object));
          // (A present key reads a stored value: `undefined` only if one is stored.)
          return recordsOf(object).flatMap(root => {
            const dict = makeDictionary(root);
            readDictionaries.add(root);
            if (!present) return [...read(dict), 'undefined'];
            return storesUndefined.has(find(dict)) ? read(dict) : read(dict).filter(fact => fact !== 'undefined');
          });
        }
        note(node, 'element access on a value that is not an array');
        return [];
      }
      default:
        ts.forEachChild(node, child => { if (ts.isExpression(child)) typeOf(child, context); });
        return checkerFacts(node);
    }
  }

  // The facts a value can have when it is truthy: `x && y` is then a truthy `y`, `x || y` a
  // truthy `x` or a truthy `y`, and a comparison `true`.
  // Reuse the facts just computed for both operands. Rewalking the left
  // subtree at every || grows exponentially for long chains of guards.
  const logicalOperands = new WeakMap();
  function truthyFacts(node, facts) {
    node = strip(node);
    const operands = logicalOperands.get(node);
    if (operands) {
      const right = truthyFacts(node.right, operands.right);
      if (node.operatorToken.kind === K.AmpersandAmpersandToken) return right;
      return [...truthyFacts(node.left, operands.left), ...right];
    }
    return facts.filter(fact => !isEmpty(fact) && fact !== "''");
  }

  // The string alternatives of + and the relational operators have
  // different dispatch rules. Delay the choice until both operands ran.
  const primitiveOperations = new Map();
  const primitiveTypes = facts => [...new Set(facts.map(f => textFact(f) ? 'string' : f === 'false' ? 'boolean' : f))].sort();
  function primitiveOperation(node, context, left, right) {
    const addition = [K.PlusToken, K.PlusEqualsToken].includes(node.operatorToken.kind);
    const scalar = facts => facts.length && facts.every(f => PRIMITIVES.includes(f) || isEmpty(f));
    if (!scalar(left) || !scalar(right) || !left.some(textFact) && !right.some(textFact)) return;
    if (addition && (left.every(textFact) || right.every(textFact))) return;
    if (!addition && left.every(textFact) && right.every(textFact)) return;
    primitiveOperations.set(nodeId(node) + sfx(node, context), {
      left: primitiveTypes(left), right: primitiveTypes(right), operator: addition ? '+' : node.operatorToken.getText(),
    });
    return addition ? ['number', 'string'] : ['boolean'];
  }

  function binary(node, context) {
    const operator = node.operatorToken.kind;
    if (operator === K.EqualsToken) {
      let value = typeOf(node.right, context);
      assignTo(node.left, ts.isPropertyAccessExpression(strip(node.left)) ? orCaught(node.right, value) : value, context);
      const target = strip(node.left);
      const store = ts.isElementAccessExpression(target) && typedStores.get(nodeId(target) + sfx(node, context));
      if (store) {
        // Conversion belongs to the write. The expression still evaluates to
        // the original value, even when an out-of-range read gave undefined.
        if (isUnchecked(node.right, context)) {
          storedElements.add(nodeId(strip(node.right)) + sfx(node, context));
          if (!value.includes('undefined')) value = [...value, 'undefined'];
        }
        if (value.length && value.every(fact => isEmpty(fact) || PRIMITIVES.includes(fact))) {
          store.type = primitiveTypes(value).join(' | ');
        }
      }
      flowsFrom(node.right, value, node);
      assignmentFacts.set(nodeId(node) + sfx(node, context), value);
      return value;
    }
    if (ts.isAssignmentOperator(operator)) {
      const left = typeOf(node.left, context);
      const right = typeOf(node.right, context);
      let value = ['number'];
      if (operator === K.PlusEqualsToken && (left.some(textFact) || right.some(textFact))) {
        value = primitiveOperation(node, context, left, right) ?? ['string'];
      }
      // An element read outside a typed array is `undefined`, which the operator makes NaN.
      if (!value.includes('string') && operator >= K.FirstCompoundAssignment && operator <= K.LastCompoundAssignment
          && ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.AmpersandAmpersandEqualsToken].includes(operator)) {
        updateReads.set(nodeId(node) + sfx(node, context), updateFacts(node.left, left, context));
      }
      if (operator !== K.EqualsToken && !value.includes('string') && (isUnchecked(node.right, context) || optionalNumeric(right))
          && !right.every(fact => fact === 'boolean' || fact === 'false' || fact === 'lib:Date')
          && ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.AmpersandAmpersandEqualsToken].includes(operator)) {
        nanOperands.add(nodeId(node.right) + sfx(node, context));
      }
      // `zs -= !d[i]`: a boolean (or Date) operand of a compound arithmetic assignment is its
      // number, `Number(x)`.
      if (operator !== K.EqualsToken && !value.includes('string') && right.length
          && ![K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.AmpersandAmpersandEqualsToken].includes(operator)
          && (right.every(fact => fact === 'boolean' || fact === 'false' || fact === 'lib:Date')
            || right.some(fact => textFact(fact) || fact === 'null' || fact === 'boolean' || fact === 'false')
              && right.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact)))) {
        numberOperands.add(nodeId(node.right) + sfx(node, context));
      }
      if (operator === K.BarBarEqualsToken || operator === K.QuestionQuestionEqualsToken || operator === K.AmpersandAmpersandEqualsToken) {
        value = [...left, ...right];
        flowsFrom(node.right, right, node);
      }
      assignTo(node.left, value, context);
      return value;
    }
    const left = operand(node.left);
    const right = operand(node.right);
    function operand(side) {
      const list = typeOf(side, context);
      if (operator !== K.PlusToken && !NUMERIC_OPERATORS.has(operator)) return list;
      if (!recordsOf(list).length || !list.every(fact => {
        if (!fact.startsWith('record:')) return isEmpty(fact) || PRIMITIVES.includes(fact);
        const info = recordInfo(Number(fact.slice(7)));
        return info.dict === undefined && !info.errors && !info.origins.size
          && !['toString', 'valueOf', '__proto__'].some(key => info.fields.has(key));
      })) return list;
      // Ordinary records without conversion hooks produce "[object Object]".
      // Preserve that text for addition and comparison, and use NaN for math.
      const number = ![K.PlusToken, K.LessThanToken, K.GreaterThanToken,
        K.LessThanEqualsToken, K.GreaterThanEqualsToken].includes(operator);
      recordOperands.set(nodeId(side) + sfx(node, context), { list, number });
      return number ? ['number'] : list.map(fact => fact.startsWith('record:') ? 'string' : fact);
    }
    if (operator === K.BarBarToken || operator === K.AmpersandAmpersandToken) logicalOperands.set(node, { left, right });
    // A numeric operand that may be `undefined` converts it to NaN, as JavaScript's ToNumber does:
    // the lowering reads `(x ?? NaN)`.
    // A boolean operand is converted with `Number(x)` (also exact).
    // Addition may concatenate, and two strings compare lexicographically.
    // Other arithmetic operations always convert string operands to numbers.
    if ([K.PlusToken, K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken].includes(operator)) {
      const result = primitiveOperation(node, context, left, right);
      if (result) return result;
    }
    const coerceText = NUMERIC_OPERATORS.has(operator) && ![K.LessThanToken, K.GreaterThanToken,
      K.LessThanEqualsToken, K.GreaterThanEqualsToken].includes(operator);
    const numeric = facts => facts.length && facts.every(fact => ['number', 'undefined', 'boolean', 'false', 'null'].includes(fact)
      || coerceText && textFact(fact));
    if ((NUMERIC_OPERATORS.has(operator) || operator === K.PlusToken) && numeric(left) && numeric(right)) {
      for (const [side, facts] of [[node.left, left], [node.right, right]]) {
        if (recordOperands.has(nodeId(side) + sfx(node, context))) continue;
        if (facts.includes('boolean') || facts.includes('false') || facts.includes('null') || facts.some(textFact)) numberOperands.add(nodeId(side) + sfx(node, context));
        else if (facts.includes('undefined') || isUnchecked(side, context)) nanOperands.add(nodeId(side) + sfx(node, context));
      }
    }
    // A Date operand of arithmetic (`new Date(t) / 1000`) is its time value (valueOf): the
    // lowering reads `Number(d)`.
    if (NUMERIC_OPERATORS.has(operator)) {
      for (const [side, facts] of [[node.left, left], [node.right, right]]) {
        if (facts.length && facts.every(fact => fact === 'lib:Date')) numberOperands.add(nodeId(side) + sfx(node, context));
      }
    }
    if (operator === K.ExclamationEqualsEqualsToken || operator === K.EqualsEqualsEqualsToken) recordTagMembership(node, context);
    if (operator === K.InKeyword) collectionUse(node.right, right, context);
    if (operator === K.InKeyword) observe(right);
    if (operator === K.InstanceOfKeyword) {
      observe(left);
      // A previous branch can leave only primitives on the right side of
      // an OR chain of class tests. Built-in byte views also cannot be Blobs.
      // Nor are they, promises, or instances of other classes, instances of a class of the package.
      const tested = ts.isIdentifier(node.right) && model.classOfIdentifier(node.right);
      const unrelated = fact => fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)) || fact.startsWith('promise:')
        || fact.startsWith('class:') && !derives(classByOrder.get(Number(fact.slice(6))), tested) && !derives(tested, classByOrder.get(Number(fact.slice(6))));
      if (ts.isIdentifier(node.left) && ts.isIdentifier(node.right)
          && left.length && left.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact) || tested && unrelated(fact)
            || node.right.text === 'Blob' && defaultLibraryName(node.right) && fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))
          && (model.classOfIdentifier(node.right)
            || (INSTANCE_BUILTINS.has(node.right.text) || ERROR_CLASSES.includes(node.right.text)) && defaultLibraryName(node.right))) {
        impossibleInstances.add(nodeId(node) + sfx(node, context));
      }
    }
    switch (operator) {
      case K.PlusToken:
        if (left.some(textFact) || right.some(textFact)) return ['string'];
        if (left.length && right.length && left.every(f => f === 'number') && right.every(f => f === 'number')) return ['number'];
        return left.length && right.length ? ['number'] : [];
      case K.MinusToken: case K.AsteriskToken: case K.SlashToken: case K.PercentToken: case K.AsteriskAsteriskToken:
      case K.AmpersandToken: case K.BarToken: case K.CaretToken: case K.LessThanLessThanToken:
      case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanToken:
        return ['number'];
      // `a && b` is `b` or a falsy `a`: an empty value, `false`, `0`/`NaN` or `''`.
      case K.AmpersandAmpersandToken:
        // An `a` that is always falsy (`undefined`, `null`, `false`) is the result; `b` never runs.
        if (left.length && left.every(fact => isEmpty(fact) || fact === 'false')
            || left.length && pureCondition(node.left) && conditionConstant(node.left, context)?.value === false) {
          deadCode.add(nodeId(node.right) + sfx(node, context));
          return left;
        }
        // A pure `a` that is always an object: the value is `b`.
        if (left.length && left.every(truthyOnly) && pureCondition(node.left)) {
          deadCode.add(nodeId(node.left) + sfx(node, context));
          return right;
        }
        // `a && b` of an object-or-empty `a`: its number (an operand of `|`) is `a ? +b : +a`,
        // with `+undefined` NaN and `+null` 0.
        if (left.length && left.every(fact => truthyOnly(fact) || isEmpty(fact))) {
          const empty = new Set(left.filter(isEmpty));
          emptyAnds.set(nodeId(node) + sfx(node, context), empty.size === 2 ? 'both' : [...empty][0] ?? 'none');
        }
        return right.length ? withTexts([...right, ...left.filter(f => isEmpty(f) || PRIMITIVES.includes(f)).map(f => f === 'boolean' ? 'false' : f === 'string' ? "''" : f)],
          joinTexts(right, left.some(textFact) ? withTexts(["''"], new Set([''])) : [])) : [];
      // `a || b` is a truthy `a` or `b`.
      // `a || b` is a truthy `a` or `b`; `b` is never evaluated when `a` is always truthy.
      case K.BarBarToken: {
        if (left.length && left.every(truthyOnly)) return left;
        // A pure `a` that is always truthy (`!x` of an `x` always `undefined`): `b` never runs.
        const dead = pureCondition(node.left) ? deadBranch(node.left, context, left) : undefined;
        if (dead === false) {
          deadCode.add(nodeId(node.right) + sfx(node, context));
          return left;
        }
        // A pure `a` that is always falsy (`undefined`): the value is always `b`.
        if (dead === true) {
          deadCode.add(nodeId(node.left) + sfx(node, context));
          return right;
        }
        // An object or `undefined`/`null`: objects are truthy, so `a || b` is `a ?? b`.
        // (Only where its value is used: as a test, `||` already only asks for truthiness.)
        if (left.some(isEmpty) && left.every(fact => isEmpty(fact) || truthyOnly(fact)) && !testPosition(node)) {
          nullishOrs.add(nodeId(node) + sfx(node, context));
        }
        const empty = emptyInstanceClass(node, left);
        if (empty) {
          emptyFallbacks.set(nodeId(node) + sfx(node, context), empty);
          return [...truthyFacts(node.left, left), 'class:' + empty.order];
        }
        return withTexts([...truthyFacts(node.left, left), ...right], joinTexts(left, right));
      }
      case K.QuestionQuestionToken: return withTexts([...left.filter(f => f !== 'null' && f !== 'undefined'), ...right], joinTexts(left, right));
      case K.CommaToken: return right;
      case K.EqualsEqualsEqualsToken: case K.ExclamationEqualsEqualsToken: {
        // Strict equality of pure operands whose values never share a type is constant.
        const kind = fact => fact === 'false' ? 'boolean' : fact === "''" ? 'string' : fact === 'null' || fact === 'undefined' || PRIMITIVES.includes(fact) || fact === 'symbol' ? fact
          : /^(fn|ctor|method):/u.test(fact) ? 'function' : 'object';
        const a = new Set(left.map(kind));
        // A numeric unary chain on a primitive local (e.g. mode === ~~mode)
        // cannot run a conversion hook. Symbol and bigint coercions can throw.
        const pureOperand = operand => {
          if (pureCondition(operand)) return true;
          let base = strip(operand);
          while (ts.isPrefixUnaryExpression(base) && [K.TildeToken, K.PlusToken, K.MinusToken].includes(base.operator)) {
            base = strip(base.operand);
          }
          if (!ts.isIdentifier(base)) return false;
          const facts = readFacts.get(nodeId(base) + sfx(base, context));
          return facts?.length && facts.every(fact => isEmpty(fact) || PRIMITIVES.includes(fact));
        };
        if (left.length && right.length && pureOperand(node.left) && pureOperand(node.right)
            && !right.some(fact => a.has(kind(fact)))) {
          foldedComparisons.add(nodeId(node) + sfx(node, context));
        }
        return ['boolean'];
      }
      default: return ['boolean'];
    }
  }

  // A key of a dictionary read or write: a string, or `null`/`undefined`, which JavaScript
  // converts to the key `"null"`/`"undefined"` (the lowering writes the conversion).
  const convertedKeys = new Set();
  // `Array.prototype.m.call(list, ...)` whose receiver is only instances of array-like classes:
  // the roots of their hierarchies.
  const arrayLikeCalls = new Map();
  // Dictionary reads of a key an own-key test just proved present.
  const presentReads = new Map();
  // Whether the element read `d[k]` (plain names) is the whole value of the first statement
  // under `if (<own-key test of d and k>)` (a `return`, an expression statement, a declaration's
  // initializer or the right side of an assignment to a name): nothing runs between the test
  // and the read, so the key is still present. Own-key tests are
  // `Object.prototype.hasOwnProperty.call(d, k)`, `Object.hasOwn(d, k)` and calls of a function
  // whose body only returns one of them over its parameters. (`in` also sees inherited keys.)
  function ownKeyGuarded(node, stringKey) {
    const object = strip(node.expression);
    const key = strip(node.argumentExpression);
    if (!ts.isIdentifier(key)) return false;
    const tests = condition => {
      if (!stringKey || !ts.isIdentifier(object)) return false;
      const tested = ownKeyTest(strip(condition));
      return Boolean(tested) && ts.isIdentifier(strip(tested[0])) && ts.isIdentifier(strip(tested[1]))
        && checker.getSymbolAtLocation(strip(tested[0])) === checker.getSymbolAtLocation(object)
        && checker.getSymbolAtLocation(strip(tested[1])) === checker.getSymbolAtLocation(key);
    };
    // `hasOwn(d, k) && d[k]` and `hasOwn(d, k) ? d[k] : x`: nothing runs between the test and
    // the read.
    let operand = node;
    while (ts.isParenthesizedExpression(operand.parent)) operand = operand.parent;
    const around = operand.parent;
    if (ts.isBinaryExpression(around) && around.operatorToken.kind === K.AmpersandAmpersandToken && around.right === operand
        && tests(around.left)) return true;
    if (ts.isConditionalExpression(around) && around.whenTrue === operand && tests(around.condition)) return true;
    let statement = node;
    for (let parent = node.parent; ; parent = parent.parent) {
      if (ts.isParenthesizedExpression(parent)) { statement = parent; continue; }
      if (ts.isReturnStatement(parent) || ts.isExpressionStatement(parent)) { statement = parent; break; }
      if (ts.isVariableDeclaration(parent) && parent.initializer === statement && ts.isIdentifier(parent.name)
          && ts.isVariableDeclarationList(parent.parent) && parent.parent.declarations[0] === parent && ts.isVariableStatement(parent.parent.parent)) {
        statement = parent.parent.parent;
        break;
      }
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === statement
          && ts.isIdentifier(strip(parent.left)) && ts.isExpressionStatement(parent.parent)) {
        statement = parent.parent;
        break;
      }
      return false;
    }
    const block = statement.parent;
    const branch = ts.isBlock(block) && block.statements[0] === statement ? block : statement;
    const test = branch.parent;
    // A for-in iteration checks that the key still exists immediately
    // before entering the body. Only consume this fact at its first read.
    if (ts.isForInStatement(test) && test.statement === branch) {
      const binding = ts.isVariableDeclarationList(test.initializer)
        ? test.initializer.declarations[0].name : strip(test.initializer);
      if (!ts.isIdentifier(binding) || checker.getSymbolAtLocation(binding) !== checker.getSymbolAtLocation(key)) return false;
      const ref = refOf(object);
      if (!sameRef(ref, refOf(test.expression)) || assigns(branch, ref)
          || ref.symbol === checker.getSymbolAtLocation(key)) return false;
      if (ref.symbol) return !changedByClosure(ref.symbol);
      if (ref.base !== 'this') return false;
      const owner = ownerOf(enclosingFunction(test));
      if (!owner || model.findMember(owner, ref.key) || !declaringClass(owner, ref.key)) return false;
      // A callback on a previous iteration could replace the dictionary.
      // Limit field receivers to properties only initialized in constructors.
      for (const { source } of model.modules.values()) {
        for (const site of writesIn(source).get(ref.key) ?? []) {
          if (!ts.isBinaryExpression(site) || strip(site.left).expression?.kind !== K.ThisKeyword
              || ![...classes.values()].some(info => info.decl === enclosingFunction(site))) return false;
        }
      }
      return true;
    }
    if (!stringKey || !ts.isIdentifier(object) || !ts.isIfStatement(test) || test.thenStatement !== branch) return false;
    const same = (a, b) => ts.isIdentifier(strip(a)) && checker.getSymbolAtLocation(strip(a)) === checker.getSymbolAtLocation(b);
    const conjuncts = condition => {
      condition = strip(condition);
      return ts.isBinaryExpression(condition) && condition.operatorToken.kind === K.AmpersandAmpersandToken
        ? [...conjuncts(condition.left), ...conjuncts(condition.right)] : [condition];
    };
    return conjuncts(test.expression).some(condition => {
      const tested = ownKeyTest(condition);
      return tested && same(tested[0], object) && same(tested[1], key);
    });
  }
  // The [object, key] arguments of an own-key test call, if it is one.
  function ownKeyTest(call, depth = 0) {
    if (!ts.isCallExpression(call) || call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement)) return undefined;
    const callee = strip(call.expression);
    const text = callee.getText().replace(/\s+/gu, '');
    if (text === 'Object.prototype.hasOwnProperty.call' || text === 'Object.hasOwn') {
      // With the global `Object` (no local of that name).
      for (let scope = call.parent; scope; scope = scope.parent) {
        if (scope.locals?.has('Object')) return undefined;
      }
      return [call.arguments[0], call.arguments[1]];
    }
    if (depth || !ts.isIdentifier(callee)) return undefined;
    const declaration = valueAt(callee)?.valueDeclaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.parameters.length !== 2 || !declaration.body
        || declaration.asteriskToken || isAsync(declaration) || declaration.parameters.some(p => p.initializer || p.dotDotDotToken)
        || declaration.body.statements.length !== 1 || !ts.isReturnStatement(declaration.body.statements[0])) return undefined;
    const name = declaration.name && checker.getSymbolAtLocation(declaration.name);
    if (!name || runtimeAssigned(name)) return undefined;
    const inner = declaration.body.statements[0].expression && ownKeyTest(strip(declaration.body.statements[0].expression), 1);
    if (!inner) return undefined;
    const position = node => declaration.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && ts.isIdentifier(strip(node))
      && checker.getSymbolAtLocation(parameter.name) === checker.getSymbolAtLocation(strip(node)));
    const [object, key] = inner.map(position);
    return object >= 0 && key >= 0 && object !== key ? [call.arguments[object], call.arguments[key]] : undefined;
  }
  // A variadic defaults loop reads each argument's own data properties
  // and writes the first defined value for each key to a fresh object.
  // Recognize the complete loop, including the guard and traversal order.
  const defaultsCopies = new Map();
  const emptyCopyArguments = new WeakSet();
  // `options || {}` where this copy never has options, by the slot of the argument's facts.
  const emptyDefaults = new Map();
  const fieldless = id => {
    const facts = read(id);
    return facts.length === 1 && facts[0].startsWith('record:') && !recordInfo(recordsOf(facts)[0]).fields.size
      && recordInfo(recordsOf(facts)[0]).dict === undefined;
  };
  const defaultedEmpty = node => {
    node = strip(node);
    if (!ts.isBinaryExpression(node) || ![K.BarBarToken, K.QuestionQuestionToken].includes(node.operatorToken.kind) || !ts.isIdentifier(strip(node.left))) return false;
    const right = strip(node.right);
    return ts.isObjectLiteralExpression(right) && !right.properties.length;
  };
  function defaultsHelper(fn) {
    if (!defaultsHelpers.has(fn)) defaultsHelpers.set(fn, matchDefaults(fn) || (matchAssign(fn) && 'assign'));
    return defaultsHelpers.get(fn);
  }
  // A second form copies own properties in order onto argument zero.
  // Its return value can be built as a fresh record only at calls whose
  // destination is itself a fresh literal. Sources must be plain records.
  function matchAssign(fn) {
    if (fn.parameters.length !== 1 || !fn.body || !ts.isBlock(fn.body) || fn.body.statements.length !== 3
        || fn.asteriskToken || isAsync(fn) || ts.isArrowFunction(fn)) return false;
    const [param] = fn.parameters;
    if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
    const same = (a, b) => ts.isIdentifier(a) && checker.getSymbolAtLocation(a) === checker.getSymbolAtLocation(b);
    const single = statement => ts.isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
    const variable = statement => {
      const list = ts.isVariableStatement(statement) && statement.declarationList;
      const decl = list && list.declarations.length === 1 && list.declarations[0];
      return decl && ts.isIdentifier(decl.name) && decl.initializer && decl;
    };
    const [start, loop, end] = fn.body.statements;
    const list = variable(start);
    if (!list || !ts.isReturnStatement(end) || !end.expression || !same(end.expression, param.name)
        || !ts.isWhileStatement(loop) || !ts.isBlock(loop.statement)) return false;
    const slice = list.initializer;
    if (!ts.isCallExpression(slice) || slice.questionDotToken || slice.arguments.length !== 2
        || slice.expression.getText().replace(/\s+/gu, '') !== 'Array.prototype.slice.call'
        || !builtinPath(slice.expression) || !ts.isIdentifier(slice.arguments[0]) || slice.arguments[0].text !== 'arguments'
        || checker.getSymbolAtLocation(slice.arguments[0])?.valueDeclaration
        || !ts.isNumericLiteral(slice.arguments[1]) || Number(slice.arguments[1].text) !== 1) return false;
    const listMember = (node, key) => ts.isPropertyAccessExpression(node) && !node.questionDotToken
      && node.name.text === key && same(node.expression, list.name);
    if (!listMember(loop.expression, 'length')) return false;
    const body = loop.statement.statements;
    const source = body.length >= 2 && variable(body[0]);
    if (!source || !ts.isCallExpression(source.initializer) || source.initializer.questionDotToken
        || !listMember(source.initializer.expression, 'shift') || source.initializer.arguments.length) return false;
    let i = 1;
    const skip = body[i];
    if (ts.isIfStatement(skip) && !skip.elseStatement && ts.isPrefixUnaryExpression(skip.expression)
        && skip.expression.operator === K.ExclamationToken && same(skip.expression.operand, source.name)
        && ts.isContinueStatement(single(skip.thenStatement)) && !single(skip.thenStatement).label) i++;
    const check = body[i];
    // The error branch cannot run for a plain record.
    if (check && ts.isIfStatement(check) && !check.elseStatement && ts.isBinaryExpression(check.expression)
        && check.expression.operatorToken.kind === K.ExclamationEqualsEqualsToken
        && ts.isTypeOfExpression(check.expression.left) && same(check.expression.left.expression, source.name)
        && ts.isStringLiteral(check.expression.right) && check.expression.right.text === 'object'
        && ts.isThrowStatement(single(check.thenStatement))) i++;
    const each = body[i];
    if (i !== body.length - 1 || !ts.isForInStatement(each) || !same(each.expression, source.name)
        || !ts.isVariableDeclarationList(each.initializer) || each.initializer.declarations.length !== 1) return false;
    const [key] = each.initializer.declarations;
    if (!ts.isIdentifier(key.name) || key.initializer
        || new Set([param, list, source, key].map(d => d.name.text)).size !== 4) return false;
    const guard = single(each.statement);
    if (!ts.isIfStatement(guard) || guard.elseStatement) return false;
    const own = ownKeyTest(guard.expression);
    const store = single(guard.thenStatement);
    const indexed = (node, base) => ts.isElementAccessExpression(node) && !node.questionDotToken
      && same(node.expression, base) && same(node.argumentExpression, key.name);
    return Boolean(own && same(own[0], source.name) && same(own[1], key.name)
      && ts.isExpressionStatement(store) && ts.isBinaryExpression(store.expression)
      && store.expression.operatorToken.kind === K.EqualsToken && indexed(store.expression.left, param.name)
      && indexed(store.expression.right, source.name));
  }
  function matchDefaults(fn) {
    if (fn.parameters.length || !fn.body || !ts.isBlock(fn.body) || fn.body.statements.length !== 3
        || fn.asteriskToken || isAsync(fn) || ts.isArrowFunction(fn)) return false;
    const [start, loop, end] = fn.body.statements;
    if (!ts.isVariableStatement(start) || !ts.isForStatement(loop) || !ts.isReturnStatement(end)
        || !end.expression || !ts.isIdentifier(end.expression)) return false;
    const locals = start.declarationList.declarations;
    const same = (a, b) => ts.isIdentifier(a) && ts.isIdentifier(b) && checker.getSymbolAtLocation(a) === checker.getSymbolAtLocation(b);
    const binary = (expr, kind) => expr && ts.isBinaryExpression(expr) && expr.operatorToken.kind === kind;
    const one = body => ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body;
    const init = loop.initializer;
    if (!binary(init, K.EqualsToken) || !ts.isNumericLiteral(init.right) || Number(init.right.text) !== 0
        || !binary(loop.condition, K.LessThanToken) || !same(loop.condition.left, init.left)
        || !countRead(loop.condition.right, fn) || !loop.incrementor
        || !(ts.isPostfixUnaryExpression(loop.incrementor) || ts.isPrefixUnaryExpression(loop.incrementor))
        || loop.incrementor.operator !== K.PlusPlusToken || !same(loop.incrementor.operand, init.left)) return false;
    const each = one(loop.statement);
    if (!ts.isForInStatement(each) || !ts.isIdentifier(each.initializer)) return false;
    const key = each.initializer;
    const result = end.expression;
    if (locals.length !== 3 || !locals.every(d => same(d.name, result)
      ? d.initializer && ts.isObjectLiteralExpression(d.initializer) && !d.initializer.properties.length
      : !d.initializer && (same(d.name, init.left) || same(d.name, key)))
      || ![key, result, init.left].every(name => locals.some(d => same(name, d.name)))
      || new Set([key.text, result.text, init.left.text]).size !== 3) return false;
    const indexed = (expr, at) => ts.isElementAccessExpression(expr) && !expr.questionDotToken && same(expr.argumentExpression, at);
    const argument = expr => indexed(expr, init.left) && ts.isIdentifier(expr.expression)
      && expr.expression.text === 'arguments' && !checker.getSymbolAtLocation(expr.expression)?.valueDeclaration;
    const target = expr => indexed(expr, key) && same(expr.expression, result);
    const guard = one(each.statement);
    if (!argument(each.expression) || !ts.isIfStatement(guard) || guard.elseStatement
        || !binary(guard.expression, K.AmpersandAmpersandToken)) return false;
    const own = ownKeyTest(strip(guard.expression.left), 1);
    const test = strip(guard.expression.right);
    if (!own || !argument(own[0]) || !same(own[1], key) || !binary(test, K.EqualsEqualsEqualsToken)
        || !ts.isTypeOfExpression(test.left) || !target(test.left.expression)
        || !ts.isStringLiteral(test.right) || test.right.text !== 'undefined') return false;
    const store = one(guard.thenStatement);
    return ts.isExpressionStatement(store) && binary(store.expression, K.EqualsToken) && target(store.expression.left)
      && indexed(store.expression.right, key) && argument(store.expression.right.expression);
  }

  function defaultsCall(fn, suffix, node, args, context) {
    const inputs = args.map((facts, i) => {
      const id = slot('defaults-input:' + suffix + ':' + i, 'defaults input');
      add(id, facts);
      return id;
    });
    const root = slot('defaults-result:' + suffix, 'defaults result');
    const assign = defaultsHelper(fn) === 'assign';
    defaultsCopies.set(suffix, { inputs, fn, node, assign });
    node.arguments.forEach((argument, index) => {
      const value = strip(argument);
      if (ts.isObjectLiteralExpression(value) && !value.properties.length) emptyCopyArguments.add(value);
      else if (defaultedEmpty(value)) emptyDefaults.set(nodeId(value) + sfx(node, context), inputs[index]);
    });
    const output = recordInfo(root);
    const supplied = new Set();
    for (const id of assign ? [...inputs].reverse() : inputs) {
      const facts = read(id);
      for (const source of recordsOf(facts)) {
        const record = recordInfo(source);
        for (const [key, field] of record.fields) {
          if (supplied.has(key) || !assign && Object.hasOwn(Object.prototype, key)) continue;
          if (!output.fields.has(key)) {
            output.fields.set(key, slot('defaults-field:' + suffix + ':' + key, key));
            changed = true;
          }
          const values = read(field);
          add(output.fields.get(key), assign ? values : withTexts(values.filter(value => value !== 'undefined'), values.texts));
          if (values.length && (assign || !values.includes('undefined')) && !record.optional.has(key) && !facts.some(isEmpty)) supplied.add(key);
        }
      }
    }
    for (const [key, field] of output.fields) {
      if (!supplied.has(key)) {
        output.optional.add(key);
        addAbsent(field, ['undefined']);
      }
    }
    addResult(fn, suffix, ['record:' + find(root)]);
    return read(returnSlot(fn, suffix));
  }

  function dictionaryKey(node, index, context) {
    if (!index.length || !index.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact))) return false;
    if (!index.every(textFact)) convertedKeys.add(nodeId(node) + sfx(node, context));
    return true;
  }

  // Element writes whose receiver is always a dictionary.
  const dictionaryWrites = new Set();
  // Element writes to an array-like whose index may be `undefined`: the lowering asserts it.
  const assertedIndexes = new Set();

  // Unreachable branches: when a condition's guards leave a reference it tests no facts for
  // one outcome, that outcome never happens. The result is the dead outcome (true or false).
  const deadCode = new Set();
  const tagTests = new Map();
  const primitiveTags = new Map([['string', 'String'], ['number', 'Number'], ['boolean', 'Boolean'], ['symbol', 'Symbol']]);
  // A one-argument tag predicate on a primitive local has no observable
  // property access. Objects may have a custom Symbol.toStringTag.
  function primitiveTagTest(node, context) {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.arguments.length !== 1) return;
    const arg = strip(node.arguments[0]);
    if (!ts.isIdentifier(arg) || checker.getSymbolAtLocation(arg)?.valueDeclaration?.kind !== K.Parameter) return;
    const fn = functionAt(node.expression);
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name)
        || fn.parameters[0].initializer || fn.parameters[0].dotDotDotToken || fn.asteriskToken || fn.modifiers?.some(m => m.kind === K.AsyncKeyword)
        || fn.body?.statements.length !== 1) return;
    const statement = fn.body.statements[0];
    if (!ts.isReturnStatement(statement) || !statement.expression) return;
    const test = strip(statement.expression);
    if (!ts.isBinaryExpression(test) || ![K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(test.operatorToken.kind)
        || !ts.isStringLiteral(test.right)) return;
    const call = strip(test.left);
    if (!ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0])
        || checker.getSymbolAtLocation(call.arguments[0]) !== checker.getSymbolAtLocation(fn.parameters[0].name)) return;
    let base = call.expression;
    for (const key of ['call', 'toString', 'prototype']) {
      if (!ts.isPropertyAccessExpression(base) || base.name.text !== key) return;
      base = base.expression;
    }
    if (!ts.isIdentifier(base) || base.text !== 'Object'
        || !checker.getSymbolAtLocation(base)?.declarations?.every(decl => model.program.isSourceFileDefaultLibrary(decl.getSourceFile()))) return;
    const facts = typeOf(arg, context);
    const tagged = fact => primitiveTags.get(fact) ?? { regexp: 'RegExp', 'lib:Date': 'Date' }[fact];
    if (!facts.length || !facts.every(tagged)) return;
    const results = new Set(facts.map(fact => (test.right.text === '[object ' + tagged(fact) + ']')
      === (test.operatorToken.kind === K.EqualsEqualsEqualsToken)));
    if (results.size === 1) return [...results][0];
  }
  // A duck-typing helper can reject an input at the first missing method.
  // Only fold the call in a test position: x && ... returns x for falsy x.
  const absentMethodTests = new Set();
  const viewTests = new Map();
  const throwingViewTests = new WeakSet();
  // In a boolean context the built-in subarray method distinguishes
  // typed views (including Buffer) from arrays and strings.
  function viewTest(node, receiver) {
    if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'subarray' || node.questionDotToken
        || !ts.isIdentifier(node.expression) || !testPosition(node) || !receiver.length) return;
    if (receiver.some(isEmpty)) {
      const present = viewTest(node, receiver.filter(fact => !isEmpty(fact)));
      if (present !== undefined) return { present, missing: [...new Set(receiver.filter(isEmpty))] };
      return;
    }
    if (!receiver.every(fact => fact.startsWith('array:') || textFact(fact)
        || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) return;
    const views = librariesOf(receiver);
    if (!views.length) return false;
    if (receiver.every(fact => fact.startsWith('lib:'))) return true;
    if (views.every(name => name === 'Uint8Array' || name === 'Buffer')) return 'mixed';
  }
  function rejectsMissingMethod(fn, call, context) {
    if (fn.parameters.length !== 1 || call.arguments.length !== 1 || !testPosition(call)
        || fn.asteriskToken || isAsync(fn) || fn.body?.statements?.length !== 1) return false;
    const arg = strip(call.arguments[0]);
    const param = fn.parameters[0];
    if (!ts.isIdentifier(arg) || checker.getSymbolAtLocation(arg)?.valueDeclaration?.kind !== K.Parameter
        || !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return false;
    const returned = fn.body.statements[0];
    if (!ts.isReturnStatement(returned) || !returned.expression) return false;
    const callee = strip(call.expression);
    if (!stableHelper(callee)) return false;
    const inputs = [];
    function flatten(node) {
      node = strip(node);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken) {
        flatten(node.left);
        flatten(node.right);
      } else inputs.push(node);
    }
    flatten(returned.expression);
    const parameter = node => ts.isIdentifier(node) && symbolAt(node) === checker.getSymbolAtLocation(param.name);
    const [guard, test] = inputs;
    if (!parameter(guard) || !test || !ts.isBinaryExpression(test) || test.operatorToken.kind !== K.EqualsEqualsEqualsToken
        || !ts.isStringLiteral(test.right) || test.right.text !== 'function' || !ts.isTypeOfExpression(test.left)) return false;
    const access = strip(test.left.expression);
    if (!ts.isPropertyAccessExpression(access) || !parameter(access.expression)) return false;
    const facts = typeOf(arg, context);
    return facts.length && facts.every(fact => {
      if (isEmpty(fact)) return true;
      const name = primitiveTags.get(fact) ?? (fact === 'lib:Uint8Array' ? 'Uint8Array' : fact.startsWith('promise:') ? 'Promise' : undefined);
      const receiver = name && libraryType(name);
      const key = access.name.text;
      if (fact === 'lib:Uint8Array') {
        // Buffer is also a Uint8Array, with additional methods.
        const buffer = libraryType('Buffer');
        if (buffer && checker.getPropertyOfType(buffer, key)) return false;
      }
      return receiver && !checker.getPropertyOfType(receiver, key) && !checker.getPropertyOfType(libraryType('Object'), key)
        && !key.startsWith('__') && !writtenKeys().has(key);
    });
  }
  // Reads of properties built-in globals lack (see absentBuiltin).
  const absentReads = new Set();
  // Strict comparisons whose operands never share a type (always unequal).
  const foldedComparisons = new Set();
  const impossibleInstances = new Set();
  // An immutable local may cache a tag test. Keep evaluating its initializer
  // and only skip the branch if all incoming values agree on membership.
  const fixedTags = new Map([...primitiveTags, ['null', 'Null'], ['undefined', 'Undefined'],
    ['lib:Uint8Array', 'Uint8Array'], ['lib:Buffer', 'Uint8Array']]);
  const tagMembership = new Map();
  function recordTagMembership(node, context) {
    const call = strip(node.left), minusOne = strip(node.right);
    if (!ts.isPrefixUnaryExpression(minusOne) || minusOne.operator !== K.MinusToken
        || !ts.isNumericLiteral(minusOne.operand) || minusOne.operand.text !== '1'
        || !ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isPropertyAccessExpression(call.expression)
        || call.expression.name.text !== 'indexOf' || !ts.isArrayLiteralExpression(call.expression.expression)) return;
    const values = call.expression.expression.elements;
    if (!values.every(v => ts.isStringLiteral(v))) return;
    const tag = strip(call.arguments[0]);
    if (!ts.isCallExpression(tag) || tag.arguments.length !== 1 || !ts.isIdentifier(tag.arguments[0])) return;
    let base = tag.expression;
    for (const key of ['call', 'toString', 'prototype']) {
      if (!ts.isPropertyAccessExpression(base) || base.name.text !== key) return;
      base = base.expression;
    }
    if (!ts.isIdentifier(base) || base.text !== 'Object' || !defaultLibraryName(base)) return;
    const facts = typeOf(tag.arguments[0], context);
    if (!facts.length) return;
    const results = new Set();
    for (const fact of facts) {
      const name = fixedTags.get(fact);
      if (!name) return;
      results.add(values.some(v => v.text === '[object ' + name + ']') === (node.operatorToken.kind === K.ExclamationEqualsEqualsToken));
    }
    if (results.size === 1) tagMembership.set(nodeId(node) + sfx(node, context), [...results][0]);
  }
  const textLengths = new Map();
  const viewBuffers = new Set();
  const mixedFields = new Map();
  function pureCondition(node) {
    node = strip(node);
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isIdentifier(strip(node.arguments[0]))
        && (bufferMethod(strip(node.expression)) === 'isBuffer' || builtinTest(node, 'Array', 'isArray') || builtinTest(node, 'ArrayBuffer', 'isView'))) return true;
    if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || node.kind === K.NullKeyword || ts.isLiteralExpression(node)
        || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return true;
    if (ts.isPropertyAccessExpression(node)) return !throwingViewTests.has(node) && pureCondition(node.expression);
    if (ts.isTypeOfExpression(node)) return pureCondition(node.expression);
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) return pureCondition(node.operand);
    if (ts.isBinaryExpression(node) && !ts.isAssignmentOperator(node.operatorToken.kind)) return pureCondition(node.left) && pureCondition(node.right);
    return false;
  }
  // The value of `x === 'text'` (or `!==`) where the strings `x` can hold are known and leave
  // one answer: none of them is that text, or `x` is always that string. The strings only grow
  // while inference runs, so a branch left out now is walked as soon as one selects it.
  // `held`: the answer was kept in a variable, so leaving out a test of that drops no call.
  function comparedText(node, context, held = false) {
    if (!ts.isBinaryExpression(node)
        || ![K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) return undefined;
    const [left, right] = [strip(node.left), strip(node.right)];
    const [value, literal] = ts.isStringLiteralLike(right) ? [left, right] : [right, left];
    if (!ts.isStringLiteralLike(literal) || ts.isStringLiteralLike(value) || !held && !pureCondition(value)) return undefined;
    const equal = selectsText(typeOf(value, context), literal.text);
    return equal === undefined ? undefined : equal === (node.operatorToken.kind === K.EqualsEqualsEqualsToken);
  }
  // Whether a value of these facts is always (true) or never (false) the string `text`.
  function selectsText(list, text) {
    const texts = list.some(textFact) && textsOf(list);
    if (!texts) return undefined;
    if (!texts.has(text)) return false;
    return texts.size === 1 && list.every(textFact) ? true : undefined;
  }
  // The clauses of a `switch` that can run: those a value may select, and those a clause that
  // can run falls through to.
  function liveClauses(statement, context) {
    const { clauses } = statement.caseBlock;
    if (!pureCondition(statement.expression)
        || !clauses.every(clause => !ts.isCaseClause(clause) || ts.isStringLiteralLike(strip(clause.expression)))) return new Set(clauses);
    const list = typeOf(statement.expression, context);
    const live = new Set();
    let falls = false;
    for (const clause of clauses) {
      const selected = !ts.isCaseClause(clause) || selectsText(list, strip(clause.expression).text) !== false;
      if (selected || falls) live.add(clause);
      const last = clause.statements.at(-1);
      falls = (selected || falls) && !(last && (ts.isBreakStatement(last) || endsAbruptly(last)));
    }
    return live;
  }
  // Record fields some reachable code assigns (`o.k = v`), as `root:key` (see constantOf).
  const assignedFields = new Set();
  // The number a pure expression always has, as `{ value }`: a numeric literal; `!x`; a `var`
  // or `let` never assigned after its initializer; a field of records whose every object
  // literal gives it the same numeric literal and that no reachable code assigns (fflate's
  // `st = { l: 1 }`). Undefined otherwise.
  function conditionConstant(node, context, seen = new Set()) {
    node = strip(node);
    const feature = bufferFeature(node);
    if (feature !== undefined) return { value: feature };
    if (ts.isBinaryExpression(node)) {
      const key = nodeId(node) + sfx(node, context);
      if (impossibleInstances.has(key)) return { value: false };
      if (tagMembership.has(key)) return { value: tagMembership.get(key) };
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'subarray') {
      const test = viewTests.get(nodeId(node) + sfx(node, context));
      if (typeof test === 'boolean') return { value: test };
    }
    if (ts.isBinaryExpression(node) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(node.operatorToken.kind)) {
      const left = conditionConstant(node.left, context, seen);
      if (!left) return;
      if (Boolean(left.value) === (node.operatorToken.kind === K.BarBarToken)) return left;
      return conditionConstant(node.right, context, seen);
    }
    // A required module's immutable boolean export was evaluated during
    // initialization. Only the selected allocation can reach later reads.
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
        && moduleOfNode(node)?.namespaces.has(checker.getSymbolAtLocation(node.expression))) {
      const info = model.variables.get(valueAt(node));
      if (typeof info?.constant?.value === 'boolean' && !info.mutableState && stableHelper(node)) {
        return { value: info.constant.value };
      }
    }
    if (context?.spec?.tag !== undefined && ts.isBinaryExpression(node)) {
      const literal = literalComparison(node, checker.getSymbolAtLocation(context.spec.fn.parameters[0].name));
      if (literal !== undefined) return { value: (context.spec.tag === literal) === (node.operatorToken.kind === K.EqualsEqualsEqualsToken) };
    }
    if (context?.spec?.count !== undefined) {
      if (countRead(node, context.spec.fn)) return { value: context.spec.count };
      if (ts.isBinaryExpression(node) && (countRead(strip(node.left), context.spec.fn) || countRead(strip(node.right), context.spec.fn))) {
        const left = conditionConstant(node.left, context, seen)?.value;
        const right = conditionConstant(node.right, context, seen)?.value;
        if (typeof left === 'number' && typeof right === 'number') {
          switch (node.operatorToken.kind) {
            case K.EqualsEqualsEqualsToken: case K.EqualsEqualsToken: return { value: left === right };
            case K.ExclamationEqualsEqualsToken: case K.ExclamationEqualsToken: return { value: left !== right };
            case K.LessThanToken: return { value: left < right };
            case K.LessThanEqualsToken: return { value: left <= right };
            case K.GreaterThanToken: return { value: left > right };
            case K.GreaterThanEqualsToken: return { value: left >= right };
          }
        }
      }
    }
    const compared = comparedText(node, context, seen.size > 0);
    if (compared !== undefined) return { value: compared };
    // A name that is always one string (`if (!outputType)` in the copy for `f("text", x)`).
    if (ts.isIdentifier(node) && node.text !== 'undefined') {
      const list = typeOf(node, context);
      const texts = list.length && list.every(textFact) && textsOf(list);
      if (texts?.size === 1) return { value: [...texts][0] };
    }
    if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      const operand = conditionConstant(node.operand, context, seen);
      return operand && { value: !operand.value };
    }
    if (ts.isIdentifier(node)) {
      const symbol = model.resolve(symbolAt(node));
      const decl = symbol?.valueDeclaration;
      if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer || seen.has(decl)) return undefined;
      let scope = decl.parent;
      while (scope && !isFunctionNode(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      let assigned = false;
      (function visit(child) {
        if (assigned) return;
        if (ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind) && isSymbolAt(strip(child.left), symbol)
            || (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
              && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken) && isSymbolAt(strip(child.operand), symbol)
            || ts.isVariableDeclaration(child) && child !== decl && isSymbolAt(child.name, symbol)
            || (ts.isForInStatement(child) || ts.isForOfStatement(child)) && isSymbolAt(strip(child.initializer), symbol)) assigned = true;
        else ts.forEachChild(child, visit);
      })(scope ?? decl.getSourceFile());
      if (assigned || usedOutsideItsBlock(symbol)) return undefined;
      seen.add(decl);
      return conditionConstant(decl.initializer, context, seen);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      // (Reading from `undefined` or `null` throws before the value matters.)
      const receiver = typeOf(node.expression, context).filter(fact => fact !== 'undefined' && fact !== 'null');
      if (!receiver.length || !receiver.every(fact => fact.startsWith('record:'))) return undefined;
      const key = node.name.text;
      let value;
      for (const root of recordsOf(receiver).map(find)) {
        if (assignedFields.has(root + ':' + key)) return undefined;
        const literals = [...recordLiterals.values()].filter(([, id]) => find(id) === root).map(([literal]) => literal);
        if (!literals.length) return undefined;
        for (const literal of literals) {
          if (literal.properties.some(property => !ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))) return undefined;
          const property = literal.properties.find(item => item.name && ts.isIdentifier(item.name) && item.name.text === key);
          const initializer = property && ts.isPropertyAssignment(property) && strip(property.initializer);
          if (!initializer || !ts.isNumericLiteral(initializer)) return undefined;
          if (value !== undefined && value !== Number(initializer.text)) return undefined;
          value = Number(initializer.text);
        }
      }
      return value === undefined ? undefined : { value };
    }
    return undefined;
  }
  function deadBranch(condition, context, knownFacts) {
    if (viewTests.size || absentMethodTests.size) {
      let tail = strip(condition);
      while (ts.isBinaryExpression(tail) && tail.operatorToken.kind === K.AmpersandAmpersandToken) tail = strip(tail.right);
      const key = nodeId(tail) + sfx(tail, context);
      if (absentMethodTests.has(key) || viewTests.get(key) === false || viewTests.get(key)?.present === false) return true;
    }
    const builtin = builtinTypeof(condition);
    if (builtin !== undefined) return !builtin;
    const tag = tagTests.size ? tagTests.get(nodeId(condition) + sfx(condition, context)) : undefined;
    if (tag !== undefined) return !tag;
    // A pure condition whose value is a known constant.
    if (pureCondition(condition)) {
      const constant = conditionConstant(condition, context);
      if (constant) return !constant.value;
    }
    // A pure condition that is always `undefined` or `null` is always false.
    if (pureCondition(condition)) {
      const facts = knownFacts ?? typeOf(condition, context);
      if (facts.length && facts.every(fact => fact === 'undefined' || fact === 'null')) return true;
    }
    // `a === b` (or `!==`) of pure operands each always `undefined`, or always `null` (`this` of
    // a copy every call of which passes `undefined`): constant.
    const compared = strip(condition);
    if (ts.isBinaryExpression(compared) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(compared.operatorToken.kind)
        && pureCondition(compared.left) && pureCondition(compared.right)) {
      const single = list => list.length && list.every(fact => fact === list[0]) && isEmpty(list[0]) ? list[0] : undefined;
      const left = single(typeOf(compared.left, context));
      const right = single(typeOf(compared.right, context));
      if (left && right) return (left === right) !== (compared.operatorToken.kind === K.EqualsEqualsEqualsToken);
    }
    const refs = [];
    (function visit(node) {
      node = strip(node);
      const ref = refOf(node);
      if (ref) {
        // A repeated read on the right of && or || already assumes the
        // left result. Only the first read can speak for the whole test.
        if (!refs.some(([, seen]) => sameRef(seen, ref))) refs.push([node, ref]);
        // `var isArray = typeOf(x) !== 'string'; if (isArray)`: what `x` was then.
        const input = ts.isIdentifier(node) && testedInput(node);
        const tested = input && refOf(input);
        if (tested?.symbol && guardAlias(node, tested) && !refs.some(([, seen]) => sameRef(seen, tested))) refs.push([input, tested]);
      } else if (!isFunctionNode(node)) ts.forEachChild(node, visit);
    })(condition);
    for (const truth of [true, false]) {
      for (const [node, ref] of refs) {
        const facts = typeOf(node, context);
        if (facts.length && !narrowBy(condition, truth, ref, facts).length) return truth;
      }
    }
    return undefined;
  }

  function assignTo(target, value, context) {
    target = strip(target);
    if (ts.isIdentifier(target)) {
      const symbol = model.resolve(checker.getSymbolAtLocation(target));
      const decl = symbol?.valueDeclaration;
      if (decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl))) add(symbolSlot(symbol, target, sfx(decl, context)), value);
      else note(target, 'assignment to an unknown binding');
      return;
    }
    if (ts.isPropertyAccessExpression(target)) {
      const receiver = typeOf(target.expression, context);
      noteReceiver(target, receiver);
      const key = target.name.text;
      let matched = false;
      hoistToCommon(classesOf(receiver), key, true);
      for (const info of classesOf(receiver)) {
        matched = true;
        const member = model.findMember(info, key);
        if (member?.kind === 'accessor') {
          if (member.set?.parameters[0]) add(paramSlot(member.set.parameters[0]), value);
          if (member.set?.parameters[0]) fromArgument(paramSlot(member.set.parameters[0]), undefined);
          continue;
        }
        const owner = declaringClass(info, key);
        if (!owner) {
          if (!hoist(info, key, true)) note(target, `property ${key} is not declared by class ${info.name}`);
          continue;
        }
        add(propertySlot(owner, key), value);
      }
      for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
        matched = true;
        const info = classByOrder.get(Number(fact.slice(5)));
        add(staticSlot(info, key), value);
      }
      for (const root of recordsOf(receiver)) {
        matched = true;
        add(recordField(root, key), value);
        assignedFields.add(find(root) + ':' + key);
      }
      if (recordsOf(receiver).length || key === 'length') mutates(receiver);
      collectionUse(target.expression, receiver, context);
      if (!matched) note(target, `assignment to property ${key} of an untyped value`);
      return;
    }
    if (ts.isElementAccessExpression(target)) {
      const object = typeOf(target.expression, context);
      const index = typeOf(target.argumentExpression, context);
      noteIndex(target, object, index, context, true);
      const element = arrayElement(object);
      noteReceiver(target, object);
      mutates(object);
      collectionUse(target.expression, object, context);
      if (element === undefined && recordsOf(object).length && dictionaryKey(target, index, context)) {
        if (object.every(fact => fact.startsWith('record:'))) dictionaryWrites.add(nodeId(target) + sfx(target, context));
        for (const root of recordsOf(object)) add(makeDictionary(root), value);
      } else if (element === undefined && classesOf(object).length && constantStringKey(target.argumentExpression, context)
          && /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(constantStringKey(target.argumentExpression, context))) {
        const fixedKey = constantStringKey(target.argumentExpression, context);
        fixedPropertyKeys.set(nodeId(target) + sfx(target, context), fixedKey);
        hoistToCommon(classesOf(object), fixedKey, true);
        for (const info of classesOf(object)) {
          let owner = declaringClass(info, fixedKey);
          if (!owner) {
            own.get(info).add(fixedKey);
            changed = true;
            owner = info;
          }
          add(propertySlot(owner, fixedKey), value);
        }
      } else if (element === undefined && classesOf(object).length && index.length && index.every(fact => fact === 'number' || fact === 'undefined')) {
        // An element write may run with an index that inference cannot prove defined; the
        // lowering asserts it.
        for (const info of classesOf(object)) add(indexSlot(info), value);
        if (index.includes('undefined')) assertedIndexes.add(nodeId(target) + sfx(target, context));
      } else if (element !== undefined) add(element, value);
      else if (librariesOf(object).length && librariesOf(object).every(name => INDEXED_LIBRARIES.has(name))) {
        // A typed array element write (the kind names the array for the lowering).
        const id = nodeId(target) + sfx(target, context);
        const kinds = [...new Set(librariesOf(object))];
        typedElements.set(id, kinds);
        if (kinds.length === 1 && object.every(fact => isEmpty(fact) || fact === 'lib:' + kinds[0])) {
          typedStores.set(id, { kind: kinds[0], missing: [...new Set(object.filter(isEmpty))].sort() });
        }
        if (kinds.length > 1 && kinds.includes('Buffer')) viewStores.set(id, object);
        else viewStores.delete(id);
      } else note(target, 'element assignment to a value that is not an array');
      return;
    }
    note(target, 'unsupported assignment target');
  }

  // A property that a built-in global lacks in ECMAScript (`Error.captureStackTrace`, a V8
  // extension): compiled code runs without a JavaScript host, so reading it gives `undefined`.
  // ECMAScript is what TypeScript's lib.es*.d.ts files declare; host typings (@types/node)
  // and undeclared names are not.
  function ecmascript(decl) {
    return /(^|[\\/])lib\.es[\w.]*\.d\.ts$/u.test(decl.getSourceFile().fileName);
  }
  const absentBuiltin = byNode(node => {
    const global = node.expression;
    if (!ts.isIdentifier(global) || node.questionDotToken) return false;
    const declarations = symbolAt(global)?.declarations;
    if (!declarations?.length || !declarations.every(ecmascript)) return false;
    const member = checker.getTypeAtLocation(global).getProperty(node.name.text);
    return !member?.declarations?.some(ecmascript);
  });

  // The generic library declaration permits SharedArrayBuffer even when a
  // constructor copied elements into its own whole ArrayBuffer.
  function ownsByteBuffer(input, s) {
    if (!ts.isNewExpression(input) || !ts.isIdentifier(input.expression)
        || input.expression.text !== 'Uint8Array' || !builtinPath(input.expression)) return false;
    const facts = copyInputs.get(nodeId(input) + s)?.facts;
    return !input.arguments?.length || facts?.length && facts.every(f => f === 'number'
      || f.startsWith('array:') || f === 'lib:Uint8Array' || f === 'lib:Buffer');
  }

  function property(node, context) {
    const key = node.name.text;
    if (key === 'length' && ts.isIdentifier(node.expression) && node.expression.text === 'arguments') {
      const fn = ts.findAncestor(node, n => isFunctionNode(n) && !ts.isArrowFunction(n));
      if (fn && ts.isFunctionExpression(fn) && countRead(node, fn)) {
        callbackGroup(fn, sfx(fn, context)).reads = true;
        return ['number'];
      }
    }
    if (absentBuiltin(node)) {
      absentReads.add(nodeId(node));
      return ['undefined'];
    }
    // A constant property of a function (`walkDOM.STOP`): a module constant.
    const constant = functionConstant(node);
    if (constant) return fromValue(constant.value);
    // A directly exported CommonJS function can have an assignment as
    // its declaration. Use the same function body as a direct call.
    const symbol = valueAt(node);
    const decl = model.functions.get(symbol)?.decl ?? symbol?.valueDeclaration;
    if (symbol && classes.has(symbol)) return ['ctor:' + classes.get(symbol).order];
    if (decl && isFunctionNode(decl)) {
      useAsValue(decl, context);
      return [fnFact(decl)];
    }
    if (decl && model.variables.has(symbol)) return read(symbolSlot(symbol, decl));
    const receiver = typeOf(node.expression, context);
    if (key === 'buffer' && receiver.length === 1 && receiver[0] === 'lib:Uint8Array') {
      let input = strip(node.expression);
      if (ts.isIdentifier(input)) {
        const decl = checker.getSymbolAtLocation(input)?.valueDeclaration;
        if (decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)
            && decl.parent.flags & ts.NodeFlags.Const && decl.initializer) input = strip(decl.initializer);
      }
      if (ownsByteBuffer(input, sfx(input, context))) return ['lib:ArrayBuffer'];
    }
    // The buffer a view may share with others (its declaration also allows a SharedArrayBuffer).
    if (key === 'buffer' && !node.questionDotToken && librariesOf(receiver).length
        && receiver.every(fact => isEmpty(fact) || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) {
      viewBuffers.add(nodeId(node) + sfx(node, context));
      noteReceiver(node, receiver);
      return ['lib:ArrayBuffer'];
    }
    if (key === 'subarray') {
      const test = viewTest(node, receiver);
      if (test !== undefined) {
        if (typeof test === 'object') throwingViewTests.add(node);
        viewTests.set(nodeId(node) + sfx(node, context), test);
        return ['boolean'];
      }
    }
    noteReceiver(node, receiver);
    const result = [];
    // The lists the result is made of, for the strings it can hold.
    const parts = [];
    const include = list => {
      parts.push(list);
      result.push(...list);
    };
    let matched = false;
    // A plain package instance with no length member, and a promise, read undefined.
    // Keep the length of a string or of bytes distinct from the absent class property.
    const viewFact = fact => fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4));
    if (key === 'length' && ts.isIdentifier(node.expression) && !writes(node) && !node.questionDotToken
        && receiver.some(fact => textFact(fact) || viewFact(fact)) && receiver.every(fact => textFact(fact) || viewFact(fact) || fact.startsWith('class:') || fact.startsWith('promise:'))) {
      const classes = classesOf(receiver);
      if ((classes.length || receiver.some(fact => fact.startsWith('promise:'))) && classes.every(info => [info, ...subclassesOf(info)].every(candidate =>
        !model.findMember(candidate, key) && !declaringClass(candidate, key)))) {
        const views = librariesOf(receiver).filter(name => name !== 'Buffer' || !librariesOf(receiver).includes('Uint8Array'));
        textLengths.set(nodeId(node) + sfx(node, context), { text: receiver.some(textFact), views: [...new Set(views)].sort() });
        return ['number', 'undefined'];
      }
    }
    hoistToCommon(classesOf(receiver), key);
    for (const info of classesOf(receiver)) {
      matched = true;
      const member = model.findMember(info, key);
      if (member?.kind === 'method') {
        unsplittable.add(member.fn);
        result.push('method:' + nodeId(member.fn));
        continue;
      }
      if (member?.kind === 'accessor') {
        if (member.get) include(read(returnSlot(member.get)));
        continue;
      }
      const owner = declaringClass(info, key);
      if (owner && hoisted.get(hoistKey(owner, key)) === owner) {
        // A hoisted field: `undefined` unless every instance the receiver can be assigns it.
        const facts = read(propertySlot(owner, key));
        include(facts);
        if (!alwaysAssigned(classesOf(receiver), key)) result.push('undefined');
        else if (!facts.includes('undefined')) definiteReads.set(nodeId(node) + sfx(node, context), { owner, key });
        else definiteReads.delete(nodeId(node) + sfx(node, context));
      } else if (owner) include(read(propertySlot(owner, key)));
      else if (!hoist(info, key)) note(node, `property ${key} is not declared by class ${info.name}`);
    }
    for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
      matched = true;
      const info = classByOrder.get(Number(fact.slice(5)));
      if (info.statics.has(key)) include(read(staticSlot(info, key)));
    }
    // A named group of a match (`m.groups.name`): `undefined` when it did not take part (the
    // checker types the groups' index signature as `string`).
    const groupsOf = strip(node.expression);
    if (ts.isPropertyAccessExpression(groupsOf) && groupsOf.name.text === 'groups'
        && (factsAt(strip(groupsOf.expression)) ?? []).includes('match')) return ['string', 'undefined'];
    // Boxing a primitive exposes its prototype and (for strings) length.
    // Other named fields exist only on the record arm of a metadata union.
    const roots = recordsOf(receiver);
    if (roots.length && !writes(node) && !node.questionDotToken
        && !(ts.isCallExpression(node.parent) && node.parent.expression === node)
        && receiver.some(fact => PRIMITIVES.includes(fact))
        && receiver.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact) || fact.startsWith('record:'))
        && roots.every(root => recordInfo(root).dict === undefined)
        && !(key in String.prototype || key in Number.prototype || key in Boolean.prototype)) {
      mixedFields.set(nodeId(node) + sfx(node, context), receiver);
      result.push('undefined');
    }
    for (const root of roots) {
      matched = true;
      include(read(recordField(root, key)));
      if (recordInfo(root).dict !== undefined) {
        readDictionaries.add(root);
        result.push('undefined');
      }
    }
    collectionUse(node.expression, receiver, context);
    if (librariesOf(receiver).length) {
      matched = true;
      include(libraryMember(receiver, key));
    }
    if (key === 'byteLength' && receiver.some(f => f.startsWith('array:'))
        && receiver.every(f => f.startsWith('array:') || textFact(f) || isEmpty(f)
          || f.startsWith('lib:') && INDEXED_LIBRARIES.has(f.slice(4)))) {
      return librariesOf(receiver).length ? ['number', 'undefined'] : ['undefined'];
    }
    if (key === 'length' && (receiver.some(textFact) || arrayElement(receiver, true) !== undefined)) return ['number'];
    if (receiver.includes('match') && !matched) {
      if (key === 'index' || key === 'length') return ['number'];
      if (key === 'input') return ['string'];
    }
    if (receiver.some(textFact) && !matched) return builtinResult(stringType(), key);
    if (!matched) {
      const facts = checkerFacts(node);
      if (!facts.length && receiver.length === 0) note(node, `property ${key} of an untyped value`);
      return facts;
    }
    return withTexts(result, joinTexts(...parts));
  }

  // A promise has a slot for its fulfillment, independent of its rejection
  // reason. The typed frontend performs the actual adoption and job scheduling.
  function isPromiseConstructor(node) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const symbol = symbolAt(node);
      return node.text === 'Promise' && symbol?.declarations?.every(decl => model.program.isSourceFileDefaultLibrary(decl.getSourceFile()))
        || model.variables.get(symbol)?.builtinAlias === 'Promise';
    }
    const exported = model.exportedGlobal(node);
    if (exported?.name !== 'Promise') return false;
    constructorAliases.set(node, exported);
    return true;
  }
  function fulfilled(list) {
    return list.flatMap(fact => fact.startsWith('promise:') ? read(Number(fact.slice(8))) : [fact]);
  }
  function promiseCall(node, callee, context) {
    if (ts.isIdentifier(callee)) {
      const decl = checker.getSymbolAtLocation(callee)?.valueDeclaration;
      if (!decl || !ts.isParameter(decl)) return;
      const settle = settlers.get(paramSlot(decl, sfx(decl, context)));
      if (!settle) return;
      const args = node.arguments.map(arg => typeOf(arg, context));
      if (!settle.reject) {
        if (!args.length) emptyResolutions.set(nodeId(node) + sfx(node, context), settle.id);
        add(settle.id, args.length ? fulfilled(args[0]) : ['undefined']);
      }
      return ['undefined'];
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const key = callee.name.text;
    if (!['resolve', 'reject', 'all', 'race', 'any'].includes(key) || !isPromiseConstructor(callee.expression)) return;
    const args = node.arguments.map(arg => typeOf(arg, context));
    const id = fulfillmentSlot(node, context);
    if (key === 'resolve') add(id, args.length ? fulfilled(args[0]) : ['undefined']);
    if (key === 'all' || key === 'race' || key === 'any') {
      const element = arrayElement(args[0] ?? []);
      if (element !== undefined) {
        const target = key === 'all' ? elementSlot(node, sfx(node, context)) : id;
        add(target, fulfilled(read(element)));
        if (key === 'all') add(id, ['array:' + target]);
      }
    }
    return ['promise:' + find(id)];
  }
  // The method `Base.prototype.m.call(this, ...)` runs in a method (or accessor) of a class
  // extending `Base`, where it is the one `super.m` finds there. Its `this` is the method's own.
  const inheritedCall = byNode(node => {
    const callee = strip(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'call' || callee.questionDotToken || node.questionDotToken
        || !node.arguments.length || strip(node.arguments[0]).kind !== K.ThisKeyword || node.arguments.some(ts.isSpreadElement)) return undefined;
    const method = strip(callee.expression);
    const proto = ts.isPropertyAccessExpression(method) && !method.questionDotToken ? strip(method.expression) : undefined;
    if (!proto || !ts.isPropertyAccessExpression(proto) || proto.questionDotToken || proto.name.text !== 'prototype') return undefined;
    const base = model.classOfIdentifier(strip(proto.expression));
    let user = node.parent;
    while (user && (!isFunctionNode(user) || ts.isArrowFunction(user))) user = user.parent;
    const owned = user && owners.get(user);
    if (!base || owned?.length !== 1 || !['method', 'get', 'set'].includes(owned[0].role)) return undefined;
    const above = owned[0].info.base;
    if (!above || !chain(above).includes(base)) return undefined;
    const member = model.findMember(base, method.name.text);
    if (member?.kind !== 'method' || model.findMember(above, method.name.text)?.fn !== member.fn) return undefined;
    if (methodCopies.has(member.fn)) return undefined;
    return member.fn;
  });
  const tupleApplications = new Map();
  function call(node, context) {
    const callee = strip(node.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'call') {
      const fn = strip(callee.expression);
      if (ts.isIdentifier(fn) && model.variables.get(valueAt(fn))?.builtinAlias === 'Object.prototype.toString'
          || ts.isPropertyAccessExpression(fn) && fn.getText() === 'Object.prototype.toString' && builtinPath(fn)) {
        for (const arg of node.arguments) collectionUse(arg, typeOf(arg, context), context);
        tagCalls.add(node);
        return ['string'];
      }
    }
    const buffer = bufferMethod(callee);
    if (buffer) {
      for (const argument of node.arguments) {
        const facts = typeOf(argument, context);
        if (buffer !== 'isBuffer' || !facts.includes('lib:Buffer')) collectionUse(argument, facts, context);
        if (buffer === 'concat' && argument === node.arguments[0] && node.arguments.length <= 2
            && !node.arguments.some(ts.isSpreadElement) && facts.length && facts.every(fact => fact.startsWith('array:'))) {
          const element = arrayElement(facts);
          // The first argument retains the list while totalLength runs.
          // Reading the list's storage before that call would snapshot too early.
          const limit = node.arguments[1] && strip(node.arguments[1]);
          if (limit && !ts.isIdentifier(limit) && !ts.isNumericLiteral(limit)) sharing.aliased.push(collectionFacts(facts));
          if (element !== undefined) concatInputs.set(nodeId(node) + sfx(node, context), element);
        }
        if (buffer === 'from' && argument === node.arguments[0] && node.arguments.length <= 2
            && !node.arguments.some(ts.isSpreadElement)) {
          copyInputs.set(nodeId(node) + sfx(node, context), { facts: copied(argument, facts) });
        }
      }
      return [BUFFER_RESULTS.get(buffer)];
    }
    const promise = promiseCall(node, callee, context);
    if (promise) return promise;
    const relay = methodRelays.get(sfx(node, context));
    if (relay?.applications.has(node)) {
      const receivers = read(paramSlot(relay.receiver, sfx(node, context)));
      const targets = classesOf(receivers).flatMap(info => methodsOf(info, relay.key).map(m => m.fn));
      noteTargets(node, context, targets, true);
      return targets.flatMap(fn => {
        flowArguments(fn, [], context);
        return read(returnSlot(fn));
      });
    }
    // A callback that ignores its receiver can consume a fixed list by
    // position. Keep the individual types even for a heterogeneous tuple.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'apply' && ts.isIdentifier(callee.expression)
        && node.arguments.length === 2 && !node.questionDotToken && !callee.questionDotToken) {
      const source = listSource(node.arguments[1]);
      const receiver = strip(node.arguments[0]);
      const base = ts.isBinaryExpression(receiver) && receiver.operatorToken.kind === K.BarBarToken
        && receiver.right.kind === K.NullKeyword ? strip(receiver.left) : receiver;
      const parameter = expr => {
        const decl = ts.isIdentifier(expr) && checker.getSymbolAtLocation(expr)?.valueDeclaration;
        return decl && ts.isParameter(decl) ? decl : undefined;
      };
      const id = nodeId(node) + sfx(node, context);
      tupleApplications.delete(id);
      if (listConsumer(parameter(source)) && (base.kind === K.NullKeyword || parameter(base))) {
        const values = typeOf(source, context);
        const element = arrayElement(values, true);
        const positions = element !== undefined && tupleOf(element);
        const targets = typeOf(callee.expression, context);
        const held = functionsOf(targets);
        if (positions && values.length === 1 && held.length && held.length === targets.length
            && held.every(({ node: fn }) => !usesThis(fn) && fn.parameters.length === held[0].node.parameters.length
              && fn.parameters.length <= positions.length
              && fn.parameters.every(p => !p.dotDotDotToken))) {
          const declared = held[0].node.parameters.length;
          // Unnamed arguments and arguments.length still see the full list.
          // Only omit a trailing position if no callback can observe it.
          const observes = held.some(({ node: fn, s }) => readsArguments(fn) || callbackGroup(fn, s).reads);
          tupleApplications.set(id, { source, width: observes ? positions.length : declared });
          return held.flatMap(({ node: fn, s }) => {
            const group = callbackGroup(fn, s);
            if (!group.counts.has(positions.length)) {
              group.counts.add(positions.length);
              changed = true;
            }
            positions.forEach((position, i) => {
              add(callbackPosition(fn, s, i), read(position));
              if (i < declared) add(paramSlot(fn.parameters[i], s), read(position));
            });
            return read(returnSlot(fn, s));
          });
        }
      }
    }
    // Character constructors convert each primitive input to a number.
    // Missing elements become NaN (a zero code unit or an invalid code point).
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        && callee.expression.text === 'String' && ['fromCharCode', 'fromCodePoint'].includes(callee.name.text)
        && builtinPath(callee) && !node.arguments.some(ts.isSpreadElement)) {
      for (const arg of node.arguments) {
        const values = typeOf(arg, context);
        if (isUnchecked(arg, context)) nanOperands.add(nodeId(arg) + sfx(arg, context));
        else if (values.some(fact => fact !== 'number') && values.every(fact => isEmpty(fact) || PRIMITIVES.includes(fact))) {
          numberOperands.add(nodeId(arg) + sfx(arg, context));
        }
      }
      return ['string'];
    }
    // concat.apply([], rows) spreads the ordinary arrays exactly one level.
    // Built-in numeric views, including Buffer, pass through as individual
    // elements. Custom objects can have observable Symbol.isConcatSpreadable.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'apply' && node.arguments.length === 2
        && strip(callee.expression).getText().replace(/\s+/gu, '') === 'Array.prototype.concat'
        && builtinPath(callee.expression) && ts.isArrayLiteralExpression(strip(node.arguments[0]))
        && !strip(node.arguments[0]).elements.length && !ts.isSpreadElement(node.arguments[1])) {
      const list = typeOf(node.arguments[1], context);
      const element = arrayElement(list);
      if (element !== undefined && list.every(f => f.startsWith('array:'))
          && read(element).every(f => f.startsWith('array:') || PRIMITIVES.includes(f) || isEmpty(f)
            || f.startsWith('lib:') && INDEXED_LIBRARIES.has(f.slice(4)))) {
        const s = sfx(node, context);
        const out = elementSlot(node, s);
        for (const fact of read(element)) {
          const row = arrayElement([fact]);
          add(out, row === undefined ? [fact] : read(row));
        }
        const facts = ['array:' + out];
        collectionUse(node.arguments[1], list, context);
        sharing.allocations.set(nodeId(node) + s, { node, facts });
        flattenInputs.set(nodeId(node) + s, { element, out });
        return facts;
      }
    }
    // `String.fromCharCode.apply(null, list)` over an array or typed array: the lowering spreads
    // the list (`String.fromCharCode(...list)`), and the call returns what the built-in does.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'apply' && node.arguments.length === 2
        && strip(node.arguments[0]).kind === K.NullKeyword
        && ['String.fromCharCode', 'String.fromCodePoint', 'Math.max', 'Math.min'].includes(strip(callee.expression).getText())) {
      const list = typeOf(node.arguments[1], context);
      if (strip(callee.expression).getText() === 'String.fromCharCode' && builtinPath(strip(callee.expression))
          && list.length && list.every(fact => isEmpty(fact) || textFact(fact) || fact.startsWith('array:')
            || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) {
        collectionUse(node.arguments[1], list, context);
        copyInputs.set(nodeId(node) + sfx(node, context), { facts: list, codes: true });
        return ['string'];
      }
      if (list.length && list.every(fact => fact.startsWith('array:') || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) {
        const kinds = [...new Set(list.map(fact => fact.startsWith('lib:') ? fact.slice(4) : 'array'))];
        listArguments.set(nodeId(node.arguments[1]) + sfx(node, context), kinds.length === 1 ? kinds[0] : 'array');
        return strip(callee.expression).getText().startsWith('String') ? ['string'] : ['number'];
      }
    }
    // `f.apply(this, arguments)` forwarding exactly the enclosing function's parameters: the
    // call `f(a, b, c)` (see forwardedArguments).
    const forwarded = forwardedArguments(node);
    if (forwarded) {
      const target = strip(callee.expression);
      if (!forwardedCalls.has(node)) {
        // The same call, as `f(a, b, c)`: it shares the node's identity (its copies and variants).
        const direct = Object.create(node, { expression: { value: target }, arguments: { value: forwarded.parameters.map(p => p.name) } });
        ids.set(direct, nodeId(node));
        forwardedCalls.set(node, direct);
      }
      return call(forwardedCalls.get(node), context);
    }
    // Base.call(this, ...) inside a constructor: the base constructor.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'call' && node.arguments[0]?.kind === K.ThisKeyword) {
      const info = model.classOfIdentifier(strip(callee.expression));
      if (info) {
        flowArguments(info.decl, node.arguments.slice(1), context);
        return ['undefined'];
      }
    }
    // `Base.prototype.m.call(this, ...)` in a method overriding or beside it: `super.m(...)`.
    const inherited = inheritedCall(node);
    if (inherited) {
      flowArguments(inherited, node.arguments.slice(1), context);
      noteTargets(node, context, [inherited], true);
      return read(returnSlot(inherited));
    }
    // `Object.create(null)`: a fresh object without a prototype, a record (a dictionary once
    // read or written with computed keys). It inherits no keys, so no key reads a built-in.
    if (isObjectCreateNull(node)) {
      const root = slot('rec:' + nodeId(node) + sfx(node, context), 'record');
      recordInfo(root).origins.add(nodeId(node));
      sharing.allocations.set(nodeId(node) + sfx(node, context), { node, facts: ['record:' + find(root)] });
      return ['record:' + find(root)];
    }
    // `f.call(x, ...args)` of a top-level function no class holds: `f(...args)` with receiver `x`.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'call' && node.arguments.length
        && !node.arguments.some(ts.isSpreadElement)) {
      const target = strip(callee.expression);
      const fn = ts.isIdentifier(target) || ts.isPropertyAccessExpression(target) ? functionAt(target) : undefined;
      if (fn && freeThis(fn)) {
        const receiver = receiverOf(node.arguments[0], context);
        const args = node.arguments.slice(1);
        const s = variantFor(fn, node, args.map(argument => typeOf(argument, context)), context, receiver);
        add(receiverSlot(fn, s), receiver);
        flowArguments(fn, args, context, [s]);
        walkVariant(fn, s);
        return read(returnSlot(fn, s));
      }
    }
    // `Object.create(proto)` of a dictionary: a fresh dictionary of the same kind whose reads
    // fall back to `proto`'s entries (and its prototype's). The kind inherits: its handle holds
    // the prototype, and reads walk the chain. (`undefined` throws a TypeError.)
    const proto = isObjectCreate(node) ? typeOf(node.arguments[0], context) : [];
    if (recordsOf(proto).length) {
      const roots = recordsOf(proto);
      if (proto.some(fact => !fact.startsWith('record:') && !isEmpty(fact))) {
        note(node, 'Object.create of a value other than a dictionary, null or undefined');
        return [];
      }
      for (const other of roots.slice(1)) unify(roots[0], other);
      const root = find(roots[0]);
      inheriting.add(root);
      makeDictionary(root);
      const facts = ['record:' + find(root)];
      sharing.allocations.set(nodeId(node) + sfx(node, context), { node, facts });
      if (proto.includes('undefined')) createsFromUndefined.add(nodeId(node) + sfx(node, context));
      return facts;
    }
    const direct = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) ? functionAt(callee) : undefined;
    if (direct) {
      if (specializable(direct) && rejectsMissingMethod(direct, node, context)) {
        absentMethodTests.add(nodeId(node) + sfx(node, context));
        return ['false'];
      }
      if (!specializable(direct)) {
        // A nested function of the copy the call runs in.
        const s = sfx(direct, context);
        noteTargets(node, context, [direct], true);
        flowArguments(direct, node.arguments, context, [s]);
        return read(returnSlot(direct, s));
      }
      // A call of a top-level function runs its copy for the kinds of its arguments.
      const receiver = !freeThis(direct) ? undefined : ts.isIdentifier(callee)
        ? [moduleOfNode(direct)?.strict ? 'undefined' : 'global'] : receiverOf(callee.expression, context);
      const args = node.arguments.map(argument => typeOf(argument, context));
      const s = variantFor(direct, node, args, context, receiver);
      if (defaultsHelper(direct) && !node.arguments.some(ts.isSpreadElement)) {
        noteTargets(node, context, [direct], true);
        return defaultsCall(direct, s, node, args, context);
      }
      if (receiver) add(receiverSlot(direct, s), receiver);
      flowArguments(direct, node.arguments, context, [s]);
      if (s) walkVariant(direct, s);
      noteTargets(node, context, [direct], true);
      return read(returnSlot(direct, s));
    }
    // `Array.prototype.m.call(list, ...args)`: an array method on an array or array-like.
    const arrayCall = arrayPrototypeCall(node, builtinAlias);
    if (arrayCall) {
      const list = typeOf(node.arguments[0], context);
      noteReceiver(callee, list);
      collectionUse(node.arguments[0], list, context);
      const storage = classesOf(list).map(info => 'array:' + indexSlot(info));
      if (storage.length && storage.length === list.length) {
        arrayLikeCalls.set(nodeId(node) + sfx(node, context), [...new Set(classesOf(list).map(info => chain(info)[0]))]);
      } else {
        arrayLikeCalls.delete(nodeId(node) + sfx(node, context));
      }
      const receiver = storage.length ? [storage[0]] : list.filter(fact => fact.startsWith('array:'));
      for (const extra of storage.slice(1)) unify(Number(storage[0].slice(6)), Number(extra.slice(6)));
      if (!receiver.length) {
        note(node, 'Array.prototype method called on a value that is not an array or array-like');
        return [];
      }
      return arrayMethod(receiver, arrayCall, shiftedCall(node), context);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = typeOf(callee.expression, context);
      noteReceiver(callee, receiver);
      const key = callee.name.text;
      // A reader can store several kinds of input in the same field. Only
      // the receivers that implement a method contribute to its result.
      const stringMethod = key === 'charCodeAt' || key === 'substring';
      const stringify = key === 'toString';
      const window = key === 'slice' || key === 'subarray';
      const view = fact => fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4));
      const needle = ['indexOf', 'lastIndexOf', 'includes'].includes(key) && node.arguments.length === 1
        && receiver.some(textFact) && receiver.some(f => view(f) || f.startsWith('array:'))
        && !ts.isSpreadElement(node.arguments[0]) && typeOf(node.arguments[0], context);
      const search = needle && needle.length > 0 && needle.every(textFact);
      if ((window || stringMethod || search || stringify) && !node.questionDotToken && !callee.questionDotToken
          && node.arguments.length <= (stringify ? 3 : key === 'charCodeAt' ? 1 : 2) && !node.arguments.some(ts.isSpreadElement)
          && new Set(receiver).size > 1
          && receiver.every(fact => view(fact) || fact.startsWith('array:') || textFact(fact) || isEmpty(fact))
          && (search || stringMethod ? receiver.some(textFact) : key === 'slice' || stringify ? receiver.some(f => !isEmpty(f)) : receiver.some(view))) {
        const id = nodeId(node) + sfx(node, context);
        const input = slot('reader-input:' + id, 'reader receiver');
        add(input, receiver.filter(fact => !isEmpty(fact)));
        const bounds = search ? [needle] : node.arguments.map(arg => typeOf(arg, context));
        readerCalls.set(id, { input, receiver, key, bounds, search });
        if (stringify) return ['string'];
        if (search) return [key === 'includes' ? 'boolean' : 'number'];
        if (stringMethod) return [key === 'charCodeAt' ? 'number' : 'string'];
        if (key === 'subarray') return receiver.filter(view);
        // slice creates a fresh ordinary array, distinct from its source.
        const result = receiver.filter(fact => !isEmpty(fact));
        if (arrayElement(result) !== undefined) sharing.allocations.set(id, { node, facts: result });
        return result;
      }
      if (['then', 'catch', 'finally'].includes(key) && receiver.length && receiver.every(f => f.startsWith('promise:'))) {
        const id = fulfillmentSlot(node, context);
        const previous = fulfilled(receiver);
        const absent = arg => !arg || arg.kind === K.NullKeyword || ts.isIdentifier(arg) && arg.text === 'undefined';
        if (key !== 'then' || absent(node.arguments[0])) add(id, previous);
        node.arguments.forEach((arg, index) => {
          const callback = strip(arg);
          if (absent(callback)) return;
          if (ts.isFunctionExpression(callback) || ts.isArrowFunction(callback)) {
            contextualCallbacks.add(callback);
            const [reason] = callback.parameters;
            if (reason && !reason.initializer && !reason.dotDotDotToken && (key === 'catch' && index === 0 || key === 'then' && index === 1)) rejectionParameters.add(reason);
          }
          const result = callbackFlow(callback, key === 'then' && index === 0 ? Number(receiver[0].slice(8)) : undefined, context);
          if (result !== undefined && key !== 'finally') add(id, fulfilled(read(result)));
        });
        return ['promise:' + find(id)];
      }
      const instances = classesOf(receiver);
      if (instances.length) {
        const result = [];
        const parts = [];
        const include = list => {
          parts.push(list);
          result.push(...list);
        };
        // Complete when every value is an instance (or null or undefined, which throw) and each
        // class has the method.
        noteTargets(node, context, instances.flatMap(info => methodsOf(info, key).filter(member => member.kind === 'method').map(member => member.fn)),
          receiver.every(fact => fact.startsWith('class:') || isEmpty(fact))
            && instances.every(info => methodsOf(info, key).some(member => member.kind === 'method')));
        for (const info of instances) {
          const methods = methodsOf(info, key).filter(member => member.kind === 'method');
          // A function value held by a property (`this.assign = options.assign || assign`).
          const owner = declaringClass(info, key);
          const propValues = owner ? read(propertySlot(owner, key)) : [];
          const held = functionsOf(propValues);
          if (held.length) {
            include(callFunctions(held, node.arguments, context, methods.length ? undefined : node, propValues));
            if (!methods.length) continue;
          }
          if (!methods.length) note(callee, `class ${info.name} has no method ${key}`);
          for (const method of methods) {
            const s = methodSuffix(method.fn, node, context);
            flowArguments(method.fn, node.arguments, context, [s]);
            include(read(returnSlot(method.fn, s)));
          }
        }
        return withTexts(result, joinTexts(...parts));
      }
      for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
        const info = classByOrder.get(Number(fact.slice(5)));
        const member = info.statics.get(key);
        if (member?.kind === 'method') {
          const s = methodSuffix(member.fn, node, context);
          flowArguments(member.fn, node.arguments, context, [s]);
          return read(returnSlot(member.fn, s));
        }
      }
      if (arrayElement(receiver) !== undefined) {
        collectionUse(callee.expression, receiver, context);
        const result = arrayMethod(receiver, key, node, context);
        // A fresh array: created here (wrapped when its kind is shared).
        if (['slice', 'concat', 'filter', 'map', 'splice'].includes(key)) sharing.allocations.set(nodeId(node) + sfx(node, context), { node, facts: result });
        return result;
      }
      // `re.test(x)` and `re.exec(x)` convert their argument with ToString: `undefined` and
      // `null` are tested as the strings "undefined" and "null" (the lowering writes String(x)).
      if (receiver.length && receiver.every(fact => fact === 'regexp') && (key === 'test' || key === 'exec') && node.arguments[0]) {
        const argument = typeOf(node.arguments[0], context);
        for (const rest of node.arguments.slice(1)) typeOf(rest, context);
        if (argument.some(isEmpty)) convertedKeys.add(nodeId(node.arguments[0]) + sfx(node, context));
        return key === 'test' ? ['boolean'] : ['match', 'null'];
      }
      const nullableSet = key === 'set' && ts.isIdentifier(callee.expression) && ts.isExpressionStatement(node.parent)
        && !node.questionDotToken && !callee.questionDotToken
        && receiver.some(isEmpty) && receiver.every(fact => isEmpty(fact) || fact.startsWith('lib:') && TYPED_ARRAY_NAMES.includes(fact.slice(4)));
      if (librariesOf(receiver).length && (nullableSet || receiver.every(fact => fact.startsWith('lib:')))) {
        const argumentFacts = node.arguments.map(argument => typeOf(argument, context));
        if (key === 'set' && librariesOf(receiver).every(name => TYPED_ARRAY_NAMES.includes(name)) && argumentFacts[0]) {
          const facts = argumentFacts[0];
          const targets = [...new Set(librariesOf(receiver))];
          if (targets.length === 1 && node.arguments.length <= 2 && !node.arguments.some(ts.isSpreadElement)
              && (!node.arguments[1] || argumentFacts[1].every(fact => fact === 'number'))
              && (facts.some(textFact) || facts.some(isEmpty) || facts.some(fact => fact.startsWith('array:')) && librariesOf(facts).length)
              && facts.every(fact => textFact(fact) || isEmpty(fact) || fact.startsWith('array:')
                || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) {
            copyInputs.set(nodeId(node) + sfx(node, context), { facts: copied(node.arguments[0], facts), typed: targets[0], set: true, missing: receiver.filter(isEmpty) });
          } else if (facts.some(isEmpty)) assertedArguments.add(nodeId(node.arguments[0]) + sfx(node, context));
        }
        node.arguments.forEach((argument, index) => collectionUse(argument, argumentFacts[index], context));
        return libraryMember(receiver, key);
      }
      if (receiver.some(textFact)) {
        const argumentFacts = node.arguments.map(argument => typeOf(argument, context));
        // `s.replace(pattern, fn)`: `fn` is called with the matched text (a callback declaring
        // more parameters would see the groups, offset and input).
        if ((key === 'replace' || key === 'replaceAll') && argumentFacts[1]) {
          for (const { node: fn, s } of functionsOf(argumentFacts[1])) {
            if (fn.parameters.length > 1) note(node.arguments[1], 'replace callback with more than one parameter');
            if (fn.parameters[0]) add(paramSlot(fn.parameters[0], s), ['string']);
            for (const parameter of fn.parameters) fromArgument(paramSlot(parameter, s), undefined);
          }
        }
        // The case methods of known strings give known strings.
        const texts = (key === 'toLowerCase' || key === 'toUpperCase') && !node.arguments.length && textsOf(receiver);
        const result = builtinResult(stringType(), key);
        return texts ? withTexts([...result], new Set([...texts].map(text => text[key]()))) : result;
      }
      // A function held by a record field, and `f.call(thisArg, ...args)` of a function value.
      const values = recordsOf(receiver).flatMap(root => read(recordField(root, key)));
      const held = functionsOf(values);
      if (held.length) return callFunctions(held, node.arguments, context, node, values);
      if (key === 'call' && functionsOf(receiver).length) {
        const targets = functionsOf(receiver);
        const first = targets[0];
        for (const ref of targets.slice(1)) unifyFunctions(first, ref);
        const group = callbackGroup(first.node, first.s);
        if (node.arguments.length && !node.arguments.some(ts.isSpreadElement) && !node.questionDotToken
            && !callee.questionDotToken && group.explicitReceiver) {
          if (group.receiver === undefined && group.needsReceiver) {
            group.receiver = receiverSlot(first.node, first.s);
            changed = true;
          }
          const self = strip(node.arguments[0]);
          const binding = ts.isIdentifier(self) && checker.getSymbolAtLocation(self)?.valueDeclaration;
          const indexed = ts.isElementAccessExpression(strip(callee.expression));
          if (group.receiver === undefined && receiver.every(f => f.startsWith('fn:') || isEmpty(f)) && (self.kind === K.ThisKeyword || self.kind === K.NullKeyword
                || binding && (ts.isParameter(binding) || ts.isVariableDeclaration(binding) && binding.end <= self.pos))) {
            typeOf(self, context);
            // (A missing function is reported where `.call` is read.)
            const missing = new Set([...receiver.filter(isEmpty), ...indexed ? ['undefined'] : []]);
            callbackCalls.set(nodeId(node) + sfx(node, context), { missing: [...missing], ignoresReceiver: true, targets,
              facts: receiver.filter(f => f.startsWith('fn:')) });
          }
          if (group.receiver !== undefined) {
            add(group.receiver, typeOf(node.arguments[0], context));
            const missing = new Set(receiver.filter(isEmpty));
            if (indexed) missing.add('undefined');
            callbackCalls.set(nodeId(node) + sfx(node, context), { missing: [...missing], facts: receiver.filter(f => f.startsWith('fn:')) });
          }
        }
        return callFunctions(targets, node.arguments.slice(1), context);
      }
    } else {
      // A parameter, local or expression (`(f || g)(x)`) holding a function value.
      const values = typeOf(callee, context);
      const held = functionsOf(values);
      if (held.length) return callFunctions(held, node.arguments, context, node, values);
    }
    // A built-in function sees the collection itself.
    const argumentFacts = node.arguments.map(argument => typeOf(argument, context));
    node.arguments.forEach((argument, index) => collectionUse(argument, argumentFacts[index], context));
    for (const list of argumentFacts) observe(list);
    // Keep own-key tests and indexed reads on the same property name.
    if (argumentFacts[1]?.every(f => PRIMITIVES.includes(f) || isEmpty(f))
        && (argumentFacts[1].some(isEmpty) || recordsOf(argumentFacts[0]).length && !argumentFacts[1].every(textFact))
        && ownKeyTest(node, 1)) {
      convertedKeys.add(nodeId(node.arguments[1]) + sfx(node, context));
    }
    const facts = checkerFacts(node);
    if (!facts.length) note(node, 'call of an unresolved function');
    return facts;
  }

  // The call node seen as `list.m(...args)`: its arguments without the receiver.
  const shifted = new WeakMap();
  function shiftedCall(node) {
    if (!shifted.has(node)) shifted.set(node, Object.create(node, { arguments: { value: node.arguments.slice(1) } }));
    return shifted.get(node);
  }

  // The functions a call may run (`complete`: no other code), from its latest evaluation.
  const callTargets = new Map();
  function noteTargets(call, context, fns, complete) {
    const key = nodeId(call) + sfx(call, context);
    callTargets.set(key, { call, fns: new Set([...(callTargets.get(key)?.fns ?? []), ...fns]), complete });
  }
  // Whether a call never returns: everything it may run always throws (ends abruptly without
  // a `return`).
  function neverReturns(call) {
    if (neverReturning.has(call)) return true;
    const id = String(nodeId(call));
    const entries = [...callTargets].filter(([key]) => key === id || key.startsWith(id + '@')).map(([, entry]) => entry);
    return entries.length > 0 && entries.every(entry => entry.complete && entry.fns.size > 0 && [...entry.fns].every(alwaysThrows));
  }
  function alwaysThrows(fn) {
    if (!fn.body || !ts.isBlock(fn.body) || !endsAbruptly(fn.body)) return false;
    let returns = false;
    (function visit(node) {
      if (returns || node !== fn && isFunctionNode(node)) return;
      if (ts.isReturnStatement(node)) returns = true;
      ts.forEachChild(node, visit);
    })(fn);
    return !returns;
  }
  // Whether a statement never completes normally: it ends abruptly, or its last statement
  // calls something that never returns.
  function neverCompletes(statement) {
    if (endsAbruptly(statement)) return true;
    const last = ts.isBlock(statement) ? statement.statements.at(-1) : statement;
    return Boolean(last && ts.isExpressionStatement(last) && ts.isCallExpression(strip(last.expression)) && neverReturns(strip(last.expression)));
  }
  // Calls of function values: the functions each may call.
  const valueCalls = new Map();
  const nullableCalls = new Map();
  function callFunctions(list, args, context, call, values) {
    const parts = [];
    if (call) {
      const key = nodeId(call) + sfx(call, context);
      if (values?.some(isEmpty) && values.every(fact => isEmpty(fact) || fact.startsWith('fn:'))) {
        nullableCalls.set(key, { ...list[0], missing: [...new Set(values.filter(isEmpty))] });
      }
      if (!valueCalls.has(key)) valueCalls.set(key, new Map());
      for (const ref of list) valueCalls.get(key).set(nodeId(ref.node) + ref.s, ref);
    }
    for (const { node: fn, s } of list) {
      flowArguments(fn, args, context, [s], true);
      parts.push(read(returnSlot(fn, s)));
    }
    return withTexts(parts.flat(), joinTexts(...parts));
  }

  // ---- Statements ----
  const walked = new Set();
  // `spec`: the specialized copy of a top-level function the code belongs to, if any.
  // `receiver`: the slot of `this` in a copy of a function no class holds (arrow functions
  // inside it share it).
  function walkFunction(fn, thisClasses, spec, receiver) {
    const started = Date.now();
    if (started > deadline) overBudget(fn);
    walking.push(fn);
    try {
      walkFunctionBody(fn, thisClasses, spec, receiver);
    } finally {
      walking.pop();
      const spent = Date.now() - started;
      const cost = costs.get(fn) ?? { walks: 0, ms: 0 };
      cost.walks++;
      cost.ms += spent;
      costs.set(fn, cost);
    }
  }
  // Time and walks per function (inclusive of the walks it starts), for the budget's report.
  const costs = new Map();
  const walking = [];
  let rounds = 0;
  const budget = Number(process.env.TSR_INFER_BUDGET_MS) || DEFAULT_BUDGET_MS;
  const deadline = Date.now() + budget;
  const functionName = fn => {
    const name = fn.name && ts.isIdentifier(fn.name) ? fn.name.text
      : ts.isBinaryExpression(fn.parent) ? fn.parent.left.getText(fn.getSourceFile())
        : ts.isPropertyAssignment(fn.parent) || ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText(fn.getSourceFile()) : '(anonymous)';
    const source = fn.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(fn.getStart(source));
    return `${name} (${source.fileName.split(/[\\/]/u).slice(-2).join('/')}:${line + 1})`;
  };
  function overBudget(fn) {
    const top = [...costs].sort((a, b) => b[1].walks - a[1].walks).slice(0, 5)
      .map(([f, cost]) => `${functionName(f)}: ${cost.walks} walks`).join(', ');
    const stack = walking.slice(-4).map(functionName).join(' < ');
    jsFail(fn, `type inference exceeds its time budget (${budget} ms, round ${rounds}) in ${fn.parameters ? functionName(fn) : 'top-level code'}`
      + `${stack ? ` (walking ${stack})` : ''}; most walked: ${top || 'none finished'}`);
  }
  function addResult(fn, s, value) {
    if (isAsync(fn) && !fn.asteriskToken) {
      const id = slot('async:' + nodeId(fn) + s, 'fulfillment');
      add(id, fulfilled(value));
      add(returnSlot(fn, s), ['promise:' + find(id)]);
    } else add(returnSlot(fn, s), value);
  }
  function walkFunctionBody(fn, thisClasses, spec, receiver) {
    const context = { fn, thisClasses, spec, receiver };
    const s = sfx(fn, context);
    if (!fn.body) return;
    if (s) seedFunction(fn, s);
    if (ts.isBlock(fn.body)) {
      walkStatements(fn.body.statements, context);
      if (!endsAbruptly(fn.body)) addResult(fn, s, ['undefined']);
      else if (isAsync(fn)) addResult(fn, s, []);
    } else {
      const value = typeOf(fn.body, context);
      flowsFrom(fn.body, value, fn.body);
      addResult(fn, s, value);
    }
    for (const parameter of fn.parameters) {
      if (parameter.initializer) add(paramSlot(parameter, s), typeOf(parameter.initializer, context));
      if (parameter.initializer) fromArgument(paramSlot(parameter, s), undefined);
    }
    walked.add(fn);
  }
  // Each copy is walked once per round.
  const walkedVariants = new Set();
  function walkVariant(fn, s) {
    if (walkedVariants.has(s)) return;
    walkedVariants.add(s);
    walkFunction(fn, shared.get(fn) ?? [], { fn, suffix: s }, freeThis(fn) ? receiverSlot(fn, s) : undefined);
  }
  function endsAbruptly(statement) {
    if (!statement) return false;
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
    if (ts.isBlock(statement)) return endsAbruptly(statement.statements.at(-1));
    if (ts.isIfStatement(statement)) return endsAbruptly(statement.thenStatement) && endsAbruptly(statement.elseStatement);
    // A `try` whose `finally` ends abruptly, or whose block and `catch` block both do.
    if (ts.isTryStatement(statement)) {
      return endsAbruptly(statement.finallyBlock)
        || endsAbruptly(statement.tryBlock) && (!statement.catchClause || endsAbruptly(statement.catchClause.block));
    }
    // A loop whose condition is `true` (or missing) and that no `break` leaves never completes.
    if (ts.isWhileStatement(statement) || ts.isDoStatement(statement) || ts.isForStatement(statement)) {
      const condition = ts.isForStatement(statement) ? statement.condition : statement.expression;
      return (!condition || condition.kind === K.TrueKeyword) && !breaksOut(statement);
    }
    // A `switch` with a `default` clause whose last clause ends abruptly (the others end
    // abruptly or fall through to it) and that no `break` leaves.
    if (ts.isSwitchStatement(statement)) {
      const clauses = statement.caseBlock.clauses;
      return clauses.some(ts.isDefaultClause) && endsAbruptly(clauses.at(-1).statements.at(-1)) && !breaksOut(statement);
    }
    return false;
  }
  // Whether a `break` inside `loop` (a loop or `switch`, not in a nested function) leaves it:
  // an unlabeled one outside nested loops and switches, or any labeled one (conservatively).
  function breaksOut(loop) {
    let found = false;
    (function visit(node, nested) {
      if (found || isFunctionNode(node) || ts.isClassLike(node)) return;
      if (ts.isBreakStatement(node) && (node.label || !nested)) {
        found = true;
        return;
      }
      const inner = nested || (node !== loop && (ts.isIterationStatement(node, false) || ts.isSwitchStatement(node)));
      ts.forEachChild(node, child => visit(child, inner));
    })(loop, false);
    return found;
  }
  // The checker includes DOM declarations when inferring JavaScript. Node
  // only supplies some of those globals. Local declarations always win.
  function missingHostGlobal(node) {
    if (!ts.isIdentifier(node) || node.text in globalThis) return false;
    const declarations = symbolAt(node)?.declarations;
    return declarations?.length && declarations.every(decl => /(^|[\\/])lib\.dom\.d\.ts$/u.test(decl.getSourceFile().fileName));
  }
  // Follow only the first evaluation of a statement. An absent global
  // throws before computed keys, arguments or fallback expressions run.
  // If the first property lookup in a condition necessarily throws,
  // neither branch contributes values. Only follow unconditional operands.
  const failedConditions = new Map();
  function failedLookup(statement, context) {
    let test = strip(statement.expression);
    while (ts.isBinaryExpression(test) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(test.operatorToken.kind)
        || ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken) {
      test = strip(ts.isBinaryExpression(test) ? test.left : test.operand);
    }
    if (!ts.isPropertyAccessExpression(test) || ts.isOptionalChain(test)) return;
    const receiver = typeOf(test.expression, context);
    if (!receiver.length || !receiver.every(isEmpty)) return;
    const branches = [statement.thenStatement, statement.elseStatement].filter(Boolean);
    if (!branches.every(branch => droppable(branch, branches))) return;
    for (const branch of branches) markDead(branch, sfx(statement, context));
    failedConditions.set(nodeId(statement) + sfx(statement, context), test);
    return true;
  }
  const referenceErrors = new WeakMap();
  function firstUnbound(statement) {
    let expr;
    if (ts.isVariableStatement(statement)) expr = statement.declarationList.declarations[0].initializer;
    else if (ts.isReturnStatement(statement) || ts.isExpressionStatement(statement) || ts.isThrowStatement(statement)) expr = statement.expression;
    else return;
    while (expr) {
      expr = strip(expr);
      if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)
          || ts.isCallExpression(expr) || ts.isNewExpression(expr)) expr = expr.expression;
      else if (ts.isBinaryExpression(expr) && !ts.isAssignmentOperator(expr.operatorToken.kind)) expr = expr.left;
      else if (ts.isConditionalExpression(expr)) expr = expr.condition;
      else if (ts.isTypeOfExpression(expr) && !ts.isIdentifier(strip(expr.expression))) expr = expr.expression;
      else return missingHostGlobal(expr) ? expr.text : undefined;
    }
  }
  function walkStatements(statements, context) {
    for (const [index, statement] of statements.entries()) {
      const missing = ts.isBlock(statement.parent) && firstUnbound(statement);
      if (missing) {
        const tail = statements.slice(index);
        if (tail.every(dropped => droppable(dropped, tail))) {
          referenceErrors.set(statement, missing);
          for (const dropped of tail.slice(1)) markDead(dropped, sfx(statement, context));
          return;
        }
      }
      walkStatement(statement, context);
      // After an `if` that is always taken and always leaves, the rest of the block never runs.
      if (ts.isIfStatement(statement) && (!statement.elseStatement || context.spec?.count !== undefined) && exits(statement.thenStatement)
          && !foldedComparisons.has(nodeId(strip(statement.expression)) + sfx(statement, context))
          && deadBranch(statement.expression, context) === false) {
        const rest = statements.slice(index + 1);
        if (rest.length && rest.every(dropped => droppable(dropped, rest))) {
          for (const dropped of rest) markDead(dropped, sfx(statement, context));
          return;
        }
      }
    }
  }
  // A statement left out with the rest of its block: no function declaration, and no `var` it
  // declares is used outside the rest.
  function droppable(statement, rest) {
    let ok = true;
    (function visit(node) {
      if (!ok) return;
      if (ts.isFunctionDeclaration(node)) ok = false;
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const scope = ts.findAncestor(node, isFunctionNode) ?? node.getSourceFile();
        if (symbolReferences(scope, symbol).some(use => !rest.some(kept => kept.pos <= use.pos && use.end <= kept.end))) ok = false;
      }
      if (!isFunctionNode(node) || node === statement) ts.forEachChild(node, visit);
    })(statement);
    return ok;
  }
  // An uninitialized local need not seed undefined into a cycle such as
  // bits = state.bits; bits += 1; state.bits = bits. A plain assignment
  // in the function body dominates later reads, except inside closures.
  const initialWrites = new Map();
  function assignedBeforeUse(decl, symbol) {
    if (initialWrites.has(symbol)) return initialWrites.get(symbol);
    initialWrites.set(symbol, false);
    if (!ts.isVariableStatement(decl.parent.parent)) return false;
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block) || !isFunctionNode(block.parent) || symbol.declarations.length !== 1) return false;
    const statement = block.statements.find(st => ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression)
      && st.expression.operatorToken.kind === K.EqualsToken && ts.isIdentifier(st.expression.left)
      && checker.getSymbolAtLocation(st.expression.left) === symbol && st.pos >= decl.end);
    if (!statement) return false;
    let safe = true;
    (function visit(node, nested = false) {
      if (!safe) return;
      if (ts.isIdentifier(node) && node !== decl.name && node !== statement.expression.left && (nested || node.pos < statement.end)) {
        const ref = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : symbolAt(node);
        if (ref === symbol) safe = false;
      }
      ts.forEachChild(node, child => visit(child, nested || isFunctionNode(node)));
    })(block);
    initialWrites.set(symbol, safe);
    return safe;
  }
  // `var kind = type; switch (type) { case 'blob': kind = 'bytes'; break; ... }`, where nothing
  // reads `kind` before the switch ends: what each string of `type` leaves in `kind`.
  const switched = new Map();
  function switchedFacts(decl, symbol, facts) {
    const texts = textsOf(facts);
    if (!texts?.size) return facts;
    if (!switched.has(symbol)) switched.set(symbol, switchOver(decl, symbol));
    const outcome = switched.get(symbol);
    return outcome ? withTexts([...facts], new Set([...texts].map(outcome))) : facts;
  }
  function switchOver(decl, symbol) {
    const source = strip(decl.initializer);
    const list = decl.parent.parent;
    if (!ts.isIdentifier(source) || !ts.isVariableStatement(list) || !list.parent.statements || symbol.declarations.length !== 1) return undefined;
    const scope = ts.findAncestor(decl, isFunctionNode);
    const input = symbolAt(source);
    if (!scope || !input || input === symbol) return undefined;
    const { statements } = list.parent;
    const choice = statements.slice(statements.indexOf(list) + 1).find(statement => ts.isSwitchStatement(statement)
      && ts.isIdentifier(strip(statement.expression)) && symbolAt(strip(statement.expression)) === input);
    if (!choice) return undefined;
    const { clauses } = choice.caseBlock;
    // The strings each clause assigns, and whether it ends the switch.
    const steps = [];
    const assigned = new Set();
    for (const clause of clauses) {
      if (ts.isCaseClause(clause) && !ts.isStringLiteralLike(strip(clause.expression))) return undefined;
      const step = { text: undefined, ends: false };
      for (const statement of clause.statements) {
        if (ts.isBreakStatement(statement) && !statement.label) {
          step.ends = true;
          break;
        }
        const write = ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
          && statement.expression.operatorToken.kind === K.EqualsToken ? statement.expression : undefined;
        if (!write || !ts.isIdentifier(write.left) || symbolAt(write.left) !== symbol || !ts.isStringLiteralLike(strip(write.right))) return undefined;
        step.text = strip(write.right).text;
        assigned.add(write.left);
      }
      steps.push(step);
    }
    const early = node => node.pos < choice.end || ts.findAncestor(node, parent => parent === scope || ts.isFunctionDeclaration(parent)) !== scope;
    if (symbolReferences(scope, symbol).some(use => use !== decl.name && !assigned.has(use) && (early(use) || writes(use)))) return undefined;
    if (symbolReferences(scope, input).some(writes)) return undefined;
    let held = false;
    (function visit(node) {
      if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol && early(node)) held = true;
      if (!held) ts.forEachChild(node, visit);
    })(scope);
    if (held) return undefined;
    return text => {
      let at = clauses.findIndex(clause => ts.isCaseClause(clause) && strip(clause.expression).text === text);
      if (at < 0) at = clauses.findIndex(clause => ts.isDefaultClause(clause));
      let result = text;
      for (; at >= 0 && at < steps.length; at++) {
        result = steps[at].text ?? result;
        if (steps[at].ends) break;
      }
      return result;
    };
  }
  function declareList(list, context) {
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        note(declaration, 'destructuring declaration');
        continue;
      }
      const symbol = checker.getSymbolAtLocation(declaration.name);
      const target = symbolSlot(symbol, declaration, sfx(declaration, context));
      if (declaration.initializer) {
        const value = typeOf(declaration.initializer, context);
        flowsFrom(declaration.initializer, value, declaration);
        assignmentFacts.set(nodeId(declaration) + sfx(declaration, context), value);
        add(target, switchedFacts(declaration, symbol, value));
      } else if (!assignedBeforeUse(declaration, symbol)) add(target, ['undefined']);
      if (usedOutsideItsBlock(symbol)) add(target, ['undefined']);
    }
  }
  // A `var` read outside the blocks that declare it may still be `undefined` there, unless an
  // initialized declaration runs before the read in straight-line code (a statement earlier in
  // a block enclosing the read, outside any closure).
  const outsideBlock = new Map();
  function usedOutsideItsBlock(symbol) {
    if (outsideBlock.has(symbol)) return outsideBlock.get(symbol);
    if (assignedVars.has(symbol)) return false;
    const declarations = symbol.declarations.filter(ts.isVariableDeclaration);
    let found = false;
    if (declarations.length && declarations.every(decl => !(decl.parent.flags & ts.NodeFlags.BlockScoped))) {
      const scopeOf = list => {
        const parent = list.parent;
        if (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent;
        if (ts.isCaseClause(parent.parent) || ts.isDefaultClause(parent.parent)) return parent.parent.parent;
        return parent.parent;
      };
      // A read inside a nested function declaration runs after the declaration when every
      // reference to that function does (calls and other uses alike: the function cannot run
      // before a reference to it is evaluated).
      const dominates = (decl, use, seen = new Set()) => {
        if (!decl.initializer) return false;
        const statement = ts.isForStatement(decl.parent.parent) ? decl.parent.parent
          : ts.isVariableStatement(decl.parent.parent) ? decl.parent.parent : undefined;
        if (!statement) return false;
        for (let node = use.parent; node; node = node.parent) {
          if (node === statement.parent) return use.pos >= statement.end;
          if (isFunctionNode(node)) {
            if (!ts.isFunctionDeclaration(node) || !node.name || seen.has(node)) return seen.has(node);
            seen.add(node);
            const target = checker.getSymbolAtLocation(node.name);
            const references = [];
            (function find(child) {
              if (ts.isIdentifier(child) && child !== node.name && checker.getSymbolAtLocation(child) === target) references.push(child);
              ts.forEachChild(child, find);
            })(fn);
            return references.length > 0 && references.every(reference => contains(node, reference) || dominates(decl, reference, seen));
          }
        }
        return false;
      };
      const fn = ts.findAncestor(declarations[0].parent, isFunctionNode) ?? declarations[0].getSourceFile();
      (function visit(node) {
        if (found) return;
        if (ts.isIdentifier(node) && !declarations.some(decl => decl.name === node)
            && symbolAt(node) === symbol
            && !declarations.some(decl => node.pos >= decl.pos && node.end <= scopeOf(decl.parent).end)
            && !declarations.some(decl => dominates(decl, node))) found = true;
        ts.forEachChild(node, visit);
      })(fn);
    }
    outsideBlock.set(symbol, found);
    return found;
  }
  function walkStatement(statement, context) {
    if (!statement) return;
    if (model.methodInitializers.has(statement)) return;
    walkedStatements.add(nodeId(statement) + '|' + sfx(statement, context));
    switch (statement.kind) {
      case K.VariableStatement: declareList(statement.declarationList, context); return;
      case K.ExpressionStatement: typeOf(statement.expression, context); return;
      case K.ReturnStatement: {
        const value = statement.expression ? typeOf(statement.expression, context) : ['undefined'];
        if (statement.expression) flowsFrom(statement.expression, value, statement);
        if (value.length) knownReturns.add(context.fn);
        else unknownReturns.add(context.fn);
        if (statement.expression && ts.isCallExpression(strip(statement.expression)) && value.length
            && value.every(fact => fact === 'undefined')) {
          voidReturns.add(nodeId(statement) + sfx(statement, context));
        }
        addResult(context.fn, sfx(context.fn, context), value);
        return;
      }
      case K.IfStatement: {
        if (isBuiltinDefault(statement) || failedLookup(statement, context)) return;
        const tag = primitiveTagTest(statement.expression, context);
        if (tag !== undefined) tagTests.set(nodeId(statement.expression) + sfx(statement, context), tag);
        else typeOf(statement.expression, context);
        // A branch the condition's guards prove unreachable is not walked (its facts never
        // happen) and lowers to an empty block.
        const condition = strip(statement.expression);
        const folded = foldedComparisons.has(nodeId(condition) + sfx(condition, context))
          ? condition.operatorToken.kind === K.EqualsEqualsEqualsToken : undefined;
        const dead = folded ?? deadBranch(statement.expression, context);
        if (dead !== true) walkStatement(statement.thenStatement, context);
        else if (folded === undefined) markDead(statement.thenStatement, sfx(statement, context));
        if (dead === false && folded === undefined && !statement.elseStatement) alwaysTaken.add(nodeId(statement) + sfx(statement, context));
        if (dead !== false) walkStatement(statement.elseStatement, context);
        else if (statement.elseStatement && folded === undefined) markDead(statement.elseStatement, sfx(statement, context));
        // An argument-shuffling prologue that does not run leaves the argument in the local.
        const prologue = shuffledPrologue(checker, statement);
        if (prologue && dead !== false) {
          const s = sfx(prologue.parameter, context);
          const incoming = read(paramSlot(prologue.parameter, s));
          const left = dead === true ? incoming : narrowBy(statement.expression, false, refOf(prologue.parameter.name), incoming);
          shuffledElse.set(nodeId(statement) + s, left);
          add(shuffledSlot(prologue, s), left);
        }
        return;
      }
      case K.WhileStatement: case K.DoStatement:
        typeOf(statement.expression, context);
        walkStatement(statement.statement, context);
        return;
      case K.ForStatement:
        if (statement.initializer) {
          if (ts.isVariableDeclarationList(statement.initializer)) declareList(statement.initializer, context);
          else typeOf(statement.initializer, context);
        }
        if (statement.condition) typeOf(statement.condition, context);
        if (statement.incrementor) typeOf(statement.incrementor, context);
        walkStatement(statement.statement, context);
        return;
      case K.ForInStatement: case K.ForOfStatement: {
        const instance = ts.isForInStatement(statement) && instanceCopy(statement, context);
        if (instance) {
          instanceCopies.set(nodeId(statement) + sfx(statement, context), instance);
          return;
        }
        const scalar = ts.isForInStatement(statement) && scalarInstanceCopy(statement, context);
        if (scalar === 'pending') return;
        if (scalar) {
          scalarCopies.set(nodeId(statement) + sfx(statement, context), scalar);
          return;
        }
        // `for (k in a) o[k] = a[k]` of records: a spread of `a` into `o` (see copyLoop).
        const copy = copyLoop(statement);
        if (copy) {
          const source = typeOf(copy.source, context);
          const target = typeOf(copy.target, context);
          // (Not known yet: nothing to copy this round, and no dictionary use either.)
          const records = facts => facts.every(fact => fact.startsWith('record:') || isEmpty(fact));
          if (records(source) && records(target)) {
            // (A source that may be `undefined` or `null` copies nothing then.)
            copyLoops.set(nodeId(statement) + sfx(statement, context), source.some(isEmpty));
            for (const from of recordsOf(source)) {
              const info = recordInfo(from);
              if (info.dict !== undefined) note(statement, 'a for...in copy of a dictionary');
              for (const [key, field] of [...info.fields]) {
                for (const into of recordsOf(target)) add(recordField(into, key), read(field));
              }
            }
            return;
          }
        }
        const collection = typeOf(statement.expression, context);
        const indexed = indexCopy(statement);
        if (indexed) {
          const target = typeOf(indexed.target, context);
          const id = nodeId(statement) + sfx(statement, context);
          // (Not known yet: no string keys this round.)
          if (!collection.length || !target.length) return;
          if (collection.every(fact => fact.startsWith('array:')) && target.every(fact => fact.startsWith('class:'))) {
            indexCopies.add(id);
            collectionUse(statement.expression, collection, context);
            add(symbolSlot(checker.getSymbolAtLocation(indexed.key), indexed.declaration, sfx(indexed.declaration, context)), ['number']);
            if (indexed.guard) typeOf(indexed.guard, context);
            typeOf(indexed.assignment, context);
            return;
          }
          indexCopies.delete(id);
        }
        collectionUse(statement.expression, collection, context);
        if (statement.kind === K.ForInStatement) observe(collection);
        const facts = statement.kind === K.ForInStatement ? ['string'] : (() => {
          const element = arrayElement(collection);
          return element === undefined ? [] : read(element);
        })();
        const initializer = statement.initializer;
        if (ts.isVariableDeclarationList(initializer)) {
          for (const declaration of initializer.declarations) {
            if (ts.isIdentifier(declaration.name)) add(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration, sfx(declaration, context)), facts);
          }
        } else assignTo(initializer, facts, context);
        walkStatement(statement.statement, context);
        return;
      }
      case K.Block: walkStatements(statement.statements, context); return;
      case K.ThrowStatement: typeOf(statement.expression, context); return;
      case K.SwitchStatement: {
        typeOf(statement.expression, context);
        const live = liveClauses(statement, context);
        for (const clause of statement.caseBlock.clauses) {
          if (ts.isCaseClause(clause)) typeOf(clause.expression, context);
          if (live.has(clause) || !clause.statements.every(dropped => droppable(dropped, clause.statements))) walkStatements(clause.statements, context);
          else {
            // (The clause goes with its statements: it selects nothing.)
            deadCode.add(nodeId(clause) + sfx(statement, context));
            for (const dropped of clause.statements) markDead(dropped, sfx(statement, context));
          }
        }
        return;
      }
      case K.TryStatement:
        walkStatement(statement.tryBlock, context);
        if (statement.catchClause) walkStatement(statement.catchClause.block, context);
        walkStatement(statement.finallyBlock, context);
        return;
      case K.LabeledStatement: walkStatement(statement.statement, context); return;
      case K.FunctionDeclaration: walkFunction(statement, [], context.spec); return;
      default: return;
    }
  }

  // ---- Reachability ----
  // When the program's imports are known, only declarations they reach by reference are walked:
  // code the program can never run (a package's worker-based API next to its synchronous one)
  // gives no evidence about the values the program's calls pass. A class is reached whole.
  const reachableDeclarations = (() => {
    if (!imported) return undefined;
    const declarationOf = new SymbolMap();
    for (const module of model.modules.values()) {
      for (const declaration of module.declarations) declarationOf.set(declaration.info.symbol, declaration);
    }
    const reached = new Set();
    const queue = [];
    const mark = symbol => {
      const declaration = symbol && declarationOf.get(symbol);
      if (!declaration || reached.has(declaration)) return;
      reached.add(declaration);
      queue.push(declaration);
    };
    const scan = node => {
      if (!node) return;
      (function visit(child) {
        if (ts.isIdentifier(child)) {
          const symbol = valueAt(child);
          if (symbol) mark(symbol);
          for (const info of model.constructorTables.get(child)?.choices.values() ?? []) mark(info.symbol);
        } else if (ts.isBinaryExpression(child)) {
          const info = model.requiredInstanceClass(child);
          if (info) mark(info.symbol);
        }
        ts.forEachChild(child, visit);
      })(node);
    };
    const entry = [...model.modules.values()].find(module => module.file === model.pkg.entry);
    for (const fn of tableHandlers) scan(fn);
    for (const exported of entry?.exports.values() ?? []) {
      if (!imported.has(exported.name)) continue;
      if (exported.symbol) mark(exported.symbol);
      scan(exported.value);
    }
    while (queue.length) {
      const { kind, info } = queue.pop();
      if (kind === 'class') {
        if (info.base) mark(info.base.symbol);
        scan(info.decl);
        for (const member of [...info.members.values(), ...info.statics.values()]) {
          for (const part of [member.fn, member.init, member.get, member.set]) scan(part);
        }
      } else if (kind === 'function') scan(info.decl);
      else scan(info.init);
    }
    // An export of another module is walked when its value is a reached declaration (or no
    // declaration: a value computed at load time).
    reached.exportReached = exported => {
      const value = strip(exported.value);
      const symbol = model.resolve(ts.isPropertyAccessExpression(value) ? checker.getSymbolAtLocation(value.name) : checker.getSymbolAtLocation(value));
      const declaration = symbol && declarationOf.get(symbol);
      return !declaration || reached.has(declaration);
    };
    return reached;
  })();

  // ---- Fixpoint ----
  const roots = [];
  for (const fn of tableHandlers) {
    if (specializable(fn)) useAsValue(fn);
    else roots.push([fn, []]);
  }
  for (const module of model.modules.values()) {
    for (const declaration of module.declarations) {
      if (reachableDeclarations && !reachableDeclarations.has(declaration)) continue;
      if (declaration.kind === 'function') roots.push([declaration.info.decl, []]);
      if (declaration.kind === 'variable') roots.push([declaration.info, null]);
      if (declaration.kind === 'class') {
        const info = declaration.info;
        const self = [info];
        roots.push([info.decl, self]);
        for (const member of info.members.values()) {
          if (member.kind === 'method') roots.push([member.fn, self]);
          if (member.kind === 'accessor') for (const fn of [member.get, member.set]) if (fn) roots.push([fn, self]);
          if (member.kind === 'data') roots.push([{ member, info }, 'data']);
        }
        for (const member of info.statics.values()) {
          if (member.kind === 'method') roots.push([member.fn, []]);
          else roots.push([{ member, info }, 'static']);
        }
      }
    }
    for (const exported of module.exports.values()) {
      if (reachableDeclarations && (module.file === model.pkg.entry ? !imported.has(exported.name) : !reachableDeclarations.exportReached(exported))) continue;
      roots.push([exported, 'export']);
    }
  }
  // A function shared by several classes sees `this` as any of them.
  const shared = new Map();
  for (const [fn, list] of owners) shared.set(fn, list.map(owner => owner.info));
  for (changed = true; changed && rounds < 200; rounds++) {
    if (process.env.TSR_INFER_PROGRESS) {
      process.stderr.write(`inference round ${rounds}: ${Date.now() - (deadline - budget)} ms, ${costs.size} functions, ${[...costs.values()].reduce((sum, cost) => sum + cost.walks, 0)} walks\n`);
    }
    changed = false;
    knownReturns.clear();
    unknownReturns.clear();
    failures.clear();
    emptyResolutions.clear();
    copyInputs.clear();
    concatInputs.clear();
    flattenInputs.clear();
    receivers.clear();
    definiteReads.clear();
    deadCode.clear();
    tagTests.clear();
    absentMethodTests.clear();
    viewTests.clear();
    primitiveOperations.clear();
    methodCalls.clear();
    dictionaryWrites.clear();
    foldedComparisons.clear();
    impossibleInstances.clear();
    tagMembership.clear();
    textLengths.clear();
    viewBuffers.clear();
    mixedFields.clear();
    narrowedReads.clear();
    narrowedArrays.clear();
    nanOperands.clear();
    mixedIndexKeys.clear();
    localIndexUses.clear();
    numericKeys.clear();
    nonNumericKeys.clear();
    fieldIndexUses.clear();
    alwaysTaken.clear();
    nothingReads.clear();
    failedConditions.clear();
    nullableCalls.clear();
    nullishOrs.clear();
    storedElements.clear();
    instanceCopies.clear();
    scalarCopies.clear();
    constructorClones.clear();
    narrowedOrs.clear();
    copyLoops.clear();
    emptyAnds.clear();
    uncheckedElements.clear();
    typedElements.clear();
    typedStores.clear();
    viewStores.clear();
    viewReads.clear();
    readerCalls.clear();
    blobCalls.clear();
    listArguments.clear();
    numberOperands.clear();
    recordOperands.clear();
    assertedArguments.clear();
    evidenceIndexes.clear();
    emptyFallbacks.clear();
    emptyElements.clear();
    walkedStatements.clear();
    voidReturns.clear();
    voidCalls.clear();
    fixedPropertyKeys.clear();
    callbackCalls.clear();
    deadStatements.clear();
    walkedVariants.clear();
    sharing.mutated.length = 0;
    sharing.aliased.length = 0;
    sharing.uses.clear();
    sharing.allocations.clear();
    createsFromUndefined.clear();
    for (const [root, kind] of roots) {
      if (unused.has(root)) continue;
      if (kind === 'data') {
        add(propertySlot(declaringClass(root.info, root.member.key), root.member.key), initialFacts(root.member));
      } else if (kind === 'static') {
        add(staticSlot(root.info, root.member.key), initialFacts(root.member));
      } else if (kind === 'export') {
        typeOf(root.value, { fn: undefined, thisClasses: [], exported: true });
      } else if (kind === null) {
        const facts = initialFacts(root);
        add(symbolSlot(root.symbol, root.declaration), facts);
        // A folded array is allocated by the module binding, even when
        // its original initializer no longer appears in the emitted code.
        if (Array.isArray(root.constant?.value)) {
          sharing.allocations.set(String(nodeId(root.declaration)), { node: root.declaration, facts });
        }
      } else if (methodCopies.has(root)) {
        for (const copy of methodCopies.get(root).values()) if (!copy.internal) walkFunction(root, shared.get(root) ?? kind, { fn: root, ...copy });
      } else if (!specializable(root) || valueUses.has(root) || exportUses.has(root)) {
        // A top-level function runs as its copies; its shared copy only where it is a value.
        walkFunction(root, shared.get(root) ?? kind);
        for (const copy of consumerCopies.get(root)?.copies.values() ?? []) {
          walkFunction(root, shared.get(root) ?? kind, { fn: root, ...copy });
        }
      }
    }
    seedReturnedMethods?.();
    // An accessor overriding a base class's field (`Object.defineProperty(Sub.prototype, 'data',
    // { get, set })` under a field of the base) reads and writes the same property.
    for (const info of classes.values()) {
      for (const [key, member] of info.members) {
        if (member.kind !== 'accessor') continue;
        const owner = overriddenField(info, key);
        if (!owner) continue;
        if (member.get) add(propertySlot(owner, key), read(returnSlot(member.get)));
        if (member.set?.parameters[0]) unify(propertySlot(owner, key), paramSlot(member.set.parameters[0]));
      }
    }
  }

  // A JSDoc result such as `{String|Uint8Array|Blob}` lists what a function may give in any
  // environment. Where the values its `return`s give are all known, they say what it does here.
  // (An annotation other results depend on is kept.)
  const without = [...inferredResults].filter(fn => unknownReturns.has(fn) || !knownReturns.has(fn));
  const inferred = [...checkerSeeds].filter(([fn, { result }]) => mixedValues(result) && !annotatedResults.has(fn) && !inferredResults.has(fn)
    && knownReturns.has(fn) && !unknownReturns.has(fn)).map(([fn]) => fn);
  if (without.length || inferred.length) {
    return inferTypes(model, { seeds, imported, recordClasses, assignedVars, neverReturning, taggedMethods,
      inferredResults: new Set([...inferredResults, ...inferred].filter(fn => !without.includes(fn))),
      annotatedResults: new Set([...annotatedResults, ...without]), emptied });
  }

  // ---- Records that are class instances ----
  // A slot holding instances of a class and plain records (a parse stack seeded with
  // `{ currentNSMap }` and then given `ElementAttributes` instances) has no single type. The
  // records become instances of the class with only their own fields set, when nothing can tell
  // the difference: the class's constructor chain only stores constants in fresh properties, the
  // record's fields are plain data properties of the class, every property read or written
  // through a value that may be one of the records is one of the record's fields or a property a
  // fresh instance lacks (it reads `undefined` either way), and nothing tests, enumerates or gives
  // the records to built-in functions (`instanceof`, `in`, `for...in`, `Object.keys`). Inference
  // then runs again with those literals as constructions.
  const converted = new Map(recordClasses);
  for (let id = 0; id < nextSlot; id++) {
    if (find(id) !== id) continue;
    const list = read(id);
    const instances = classesOf(list);
    const roots = recordsOf(list);
    if (!instances.length || !roots.length || list.some(fact => !/^(class|record):/u.test(fact) && !isEmpty(fact))) continue;
    const target = lowestCommonClass(instances);
    if (!target || !pureConstruction(target)) continue;
    for (const root of roots) {
      const literals = [...recordLiterals.values()].filter(([, slotId]) => find(slotId) === root).map(([node]) => node);
      if (literals.length && recordAsClass(root, target, literals)) for (const node of literals) converted.set(node, target);
    }
  }
  // A property holding a record of fixed names that is later given `[]` (an event table put away
  // in a `cleanUp`): the empty array is a record without any of them where the property is only
  // read for those names, which no array has.
  function emptiedLists(info, key) {
    const values = read(propertySlot(info, key));
    if (values.length !== 2 || !values.some(fact => fact.startsWith('array:'))) return [];
    const [root] = recordsOf(values);
    if (root === undefined || recordInfo(root).dict !== undefined || programCallable(info.symbol) || info.members.has(key)) return [];
    const { fields } = recordInfo(root);
    const lists = [];
    for (const [node, owners] of receivers) {
      if (!ts.isPropertyAccessExpression(node) || node.name.text !== key) continue;
      const targets = classesOf(owners).map(owner => declaringClass(owner, key));
      if (!targets.includes(info)) continue;
      if (targets.length !== owners.length || targets.some(target => target !== info) || node.questionDotToken) return [];
      const use = node.parent;
      if (ts.isBinaryExpression(use) && use.left === node && use.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(use.parent)) {
        const value = strip(use.right);
        if (ts.isArrayLiteralExpression(value) && !value.elements.length) lists.push(value);
        else if (!ts.isObjectLiteralExpression(value)) return [];
      } else if (!ts.isPropertyAccessExpression(use) || use.expression !== node || !readOnlyPosition(use)
          || !fields.has(use.name.text) || use.name.text in Array.prototype) return [];
    }
    return lists;
  }
  const lists = [...own].flatMap(([info, keys]) => [...keys].flatMap(key => emptiedLists(info, key))).filter(node => !emptied.has(node));
  if (lists.length) {
    return inferTypes(model, { seeds, imported, recordClasses, assignedVars, neverReturning, taggedMethods, inferredResults, annotatedResults,
      emptied: new Set([...emptied, ...lists]) });
  }

  // ---- Hoisted vars assigned before every read ----
  // A `var` read outside the block that declares it (`tagStart`, assigned at the top of a
  // `try` block and read after its `catch`) is `undefined` there only if no assignment ran
  // first. A definite-assignment analysis of its function proves every such read assigned:
  // each path from the function's start to the read assigns it. A `catch` clause starts in
  // the state of the first point of its `try` block that may throw (a call, a member read, an
  // operator on a value that may be an object, ...); evaluating names, literals, operators on
  // primitives, and `length` or the non-throwing string methods of a string with primitive
  // arguments cannot throw. Reads inside closures, labels and `finally` are not analyzed.
  // Inference then runs again without the `undefined` of those vars.
  const PRIMITIVE_FACTS = new Set(['string', 'number', 'boolean', 'false', 'undefined', 'null']);
  const primitiveValue = node => {
    node = strip(node);
    if (ts.isLiteralExpression(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)) return true;
    if (ts.isIdentifier(node)) {
      const facts = node.text === 'undefined' ? ['undefined'] : factsAt(node);
      return Boolean(facts?.length) && facts.every(fact => PRIMITIVE_FACTS.has(fact));
    }
    if (ts.isBinaryExpression(node) && ARITHMETIC.has(node.operatorToken.kind)) return primitiveValue(node.left) && primitiveValue(node.right);
    if (ts.isPrefixUnaryExpression(node)) return primitiveValue(node.operand);
    return false;
  };
  const ARITHMETIC = new Set([K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.LessThanToken,
    K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken,
    K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken]);
  const SAFE_STRING_METHODS = new Set(['indexOf', 'lastIndexOf', 'charAt', 'charCodeAt', 'substring', 'slice', 'substr',
    'toLowerCase', 'toUpperCase', 'trim', 'startsWith', 'endsWith', 'includes']);
  const proved = new Set(assignedVars);
  for (const [symbol, outside] of outsideBlock) {
    if (outside && !proved.has(symbol) && provesAssigned(symbol)) proved.add(symbol);
  }
  // Calls proved never to return: known from the start of a fresh run, so that narrowing past
  // them holds in every pass (facts that entered before the proof would stay).
  const never = new Set(neverReturning);
  for (const { call } of callTargets.values()) {
    if (neverReturns(call)) never.add(call);
  }
  // (What this run proved holds whatever the next one starts with: it starts with all of it.)
  if (converted.size > recordClasses.size || proved.size > assignedVars.size || never.size > neverReturning.size) {
    return inferTypes(model, { seeds, imported, recordClasses: converted, assignedVars: proved, neverReturning: never, taggedMethods,
      inferredResults, annotatedResults, emptied });
  }
  // Separate private methods selected by a literal argument. Discover all
  // receivers first: a call shared by two classes cannot be renamed for
  // just one of them. Start with fresh slots so each copy sees only its
  // own callback signatures, including inside deferred listener closures.
  // A copied method that passes its tag on makes the tag of the next call known, so this runs
  // until it finds no other method.
  {
    const sites = new Map();
    for (const [site, { call, fns, complete }] of callTargets) {
      for (const fn of fns) {
        if (!owners.has(fn) || unsplittable.has(fn) || taggedMethods?.has(fn)) continue;
        const target = strip(call.expression);
        const tag = knownTag(call, site.slice(String(nodeId(call)).length));
        if (!complete || fns.size !== 1 || !ts.isPropertyAccessExpression(target)
            || tag === undefined || call.arguments.length > fn.parameters.length
            || call.arguments.some(ts.isSpreadElement)) {
          unsplittable.add(fn);
          continue;
        }
        if (!sites.has(fn)) sites.set(fn, new Set());
        sites.get(fn).add(tag);
      }
    }
    for (const [fn, tags] of programTags) sites.set(fn, new Set([...sites.get(fn) ?? [], ...tags]));
    const tagged = new Map(taggedMethods);
    const before = tagged.size;
    for (const [fn, tags] of sites) {
      if (tags.size < 2 || unsplittable.has(fn) || methodCopies.has(fn) || owners.get(fn).length !== 1
          || !ts.isFunctionExpression(fn) || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer)
          || readsArguments(fn)) continue;
      const info = ownerOf(fn);
      if (programCallable(info.symbol)) continue;
      const key = [...info.members].find(([, member]) => member.fn === fn)?.[0];
      if (!key) continue;
      // (Methods of the same name in the classes around it would each need the same copies.)
      const family = [...new Set([...chain(info), ...subclassesOf(info)])];
      if (family.some(other => other !== info && (other.members.has(key) || own.get(other).has(key)))) continue;
      if (!selectsLiteral(fn, tags)) continue;
      const copies = new Map();
      for (const tag of tags) {
        const index = copies.size;
        let name = key;
        if (index) {
          name += 'AtTag' + index;
          while (family.some(other => other.members.has(name) || other.statics.has(name) || own.get(other).has(name))) name += 'X';
        }
        copies.set(tag, { key: name, count: fn.parameters.length, suffix: '@tag' + index, tag, index });
      }
      tagged.set(fn, copies);
    }
    // (Overloads of the program's calls that cannot be told apart so are evidence for one method.)
    const untagged = [...programTags.keys()].filter(fn => !tagged.has(fn));
    if (untagged.length) {
      seeds.untagged = new Set([...seeds.untagged ?? [], ...untagged]);
      return inferTypes(model, { seeds, imported, recordClasses, assignedVars, neverReturning, taggedMethods, inferredResults, annotatedResults, emptied });
    }
    if (tagged.size > before) return inferTypes(model, { seeds, imported, recordClasses, assignedVars, neverReturning, taggedMethods: tagged, inferredResults, annotatedResults, emptied });
  }
  function factsAt(node) {
    const id = String(nodeId(node));
    const lists = [...readFacts].filter(([key]) => key === id || key.startsWith(id + '@')).map(([, facts]) => facts);
    return lists.length ? lists.flat() : undefined;
  }
  // Whether evaluating `node` itself (its operands evaluated) may throw.
  function mayThrow(node) {
    if (ts.isLiteralExpression(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)) return false;
    if (ts.isParenthesizedExpression(node) || ts.isTypeOfExpression(node)) return false;
    if (ts.isIdentifier(node)) {
      const declaration = symbolAt(node)?.valueDeclaration;
      return !(node.text === 'undefined' || declaration && (ts.isParameter(declaration) || ts.isFunctionDeclaration(declaration)
        || ts.isVariableDeclaration(declaration) && !(declaration.parent.flags & ts.NodeFlags.BlockScoped)));
    }
    if (ts.isPrefixUnaryExpression(node)) return node.operator !== K.ExclamationToken && !primitiveValue(node.operand);
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if ([K.AmpersandAmpersandToken, K.BarBarToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.CommaToken].includes(kind)) return false;
      if (kind === K.EqualsToken) return !ts.isIdentifier(strip(node.left));
      return !(ARITHMETIC.has(kind) && primitiveValue(node.left) && primitiveValue(node.right));
    }
    if (ts.isConditionalExpression(node)) return false;
    // A property of a string (`length`, a method about to be called).
    if (ts.isPropertyAccessExpression(node) && (node.name.text === 'length' || SAFE_STRING_METHODS.has(node.name.text))) {
      const facts = ts.isIdentifier(strip(node.expression)) ? factsAt(strip(node.expression)) : undefined;
      return !(facts?.length && facts.every(fact => fact === 'string'));
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && SAFE_STRING_METHODS.has(node.expression.name.text)) {
      const receiver = strip(node.expression.expression);
      const facts = ts.isIdentifier(receiver) ? factsAt(receiver) : undefined;
      return !(facts?.length && facts.every(fact => fact === 'string') && node.arguments.every(primitiveValue));
    }
    return true;
  }
  function provesAssigned(symbol) {
    const declarations = symbol.declarations.filter(ts.isVariableDeclaration);
    const fn = declarations.length && ts.findAncestor(declarations[0].parent, isFunctionNode);
    if (!fn || !fn.body || !ts.isBlock(fn.body)) return false;
    const isRef = node => ts.isIdentifier(node) && symbolAt(node) === symbol;
    const unassigned = [];
    let unsupported = false;
    const frames = [];
    const throwPoint = a => {
      if (frames.length) frames.at(-1).state &&= a;
    };
    // The state after evaluating an expression.
    function ex(node, a) {
      if (!node || unsupported) return a;
      if (isFunctionNode(node) || ts.isClassLike(node)) return a;
      if (isRef(node)) {
        if (!a) unassigned.push(node);
        return a;
      }
      if (ts.isBinaryExpression(node)) {
        const kind = node.operatorToken.kind;
        if (kind === K.EqualsToken && isRef(strip(node.left))) return ex(node.right, a) || true;
        if ([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken].includes(kind)) {
          const left = ex(node.left, a);
          ex(node.right, left);
          return left;
        }
      }
      if (ts.isConditionalExpression(node)) {
        const condition = ex(node.condition, a);
        return ex(node.whenTrue, condition) && ex(node.whenFalse, condition);
      }
      ts.forEachChild(node, child => {
        // Names of properties are not evaluated.
        if ((ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node)) && child === node.name) return;
        if (ts.isExpression(child) || ts.isSpreadElement(child) || ts.isObjectLiteralElement(child) || ts.isTemplateSpan(child)) a = ex(child, a);
      });
      if (mayThrow(node)) {
        throwPoint(a);
      }
      return a;
    }
    // { out: state at normal completion (null: none), breaks: states at unlabeled breaks }
    function st(node, a) {
      if (unsupported || !node) return { out: a, breaks: [] };
      const and = states => states.filter(state => state !== null).reduce((x, y) => x && y, true);
      const anyOut = states => states.some(state => state !== null);
      if (ts.isBlock(node)) return list(node.statements, a);
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (!declaration.initializer) continue;
          a = ex(declaration.initializer, a);
          if (isRef(declaration.name)) a = true;
        }
        return { out: a, breaks: [] };
      }
      if (ts.isExpressionStatement(node)) return { out: ex(node.expression, a), breaks: [] };
      if (ts.isEmptyStatement(node) || ts.isFunctionDeclaration(node)) return { out: a, breaks: [] };
      if (ts.isReturnStatement(node)) {
        ex(node.expression, a);
        return { out: null, breaks: [] };
      }
      if (ts.isThrowStatement(node)) {
        throwPoint(ex(node.expression, a));
        return { out: null, breaks: [] };
      }
      if (ts.isBreakStatement(node) && !node.label) return { out: null, breaks: [a] };
      if (ts.isContinueStatement(node) && !node.label) return { out: null, breaks: [] };
      if (ts.isIfStatement(node)) {
        const condition = ex(node.expression, a);
        const then = st(node.thenStatement, condition);
        const otherwise = node.elseStatement ? st(node.elseStatement, condition) : { out: condition, breaks: [] };
        const outs = [then.out, otherwise.out];
        return { out: anyOut(outs) ? and(outs) : null, breaks: [...then.breaks, ...otherwise.breaks] };
      }
      if (ts.isWhileStatement(node) || ts.isForStatement(node) || ts.isDoStatement(node)) {
        if (ts.isForStatement(node) && node.initializer) {
          if (ts.isVariableDeclarationList(node.initializer)) {
            for (const declaration of node.initializer.declarations) {
              if (!declaration.initializer) continue;
              a = ex(declaration.initializer, a);
              if (isRef(declaration.name)) a = true;
            }
          } else a = ex(node.initializer, a);
        }
        const condition = ts.isDoStatement(node) ? undefined : node.condition ?? (ts.isWhileStatement(node) ? node.expression : undefined);
        const forever = !condition || condition.kind === K.TrueKeyword;
        let entry = ts.isDoStatement(node) ? a : ex(condition, a);
        const body = st(node.statement, entry);
        if (ts.isForStatement(node) && body.out !== null) ex(node.incrementor, body.out);
        const exits = [...body.breaks];
        if (ts.isDoStatement(node)) {
          if (body.out !== null) exits.push(ex(node.expression, body.out));
        } else if (!forever) exits.push(entry);
        return { out: exits.length ? and(exits) : null, breaks: [] };
      }
      if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
        a = ex(node.expression, a);
        const body = st(node.statement, a);
        return { out: and([a, ...body.breaks]), breaks: [] };
      }
      if (ts.isSwitchStatement(node)) {
        const subject = ex(node.expression, a);
        const breaks = [];
        let previous = null;
        let hasDefault = false;
        for (const clause of node.caseBlock.clauses) {
          let entry = subject;
          if (ts.isCaseClause(clause)) entry = ex(clause.expression, subject);
          else hasDefault = true;
          if (previous !== null) entry = entry && previous;
          const result = list(clause.statements, entry);
          breaks.push(...result.breaks);
          previous = result.out;
        }
        const exits = [...breaks, previous];
        if (!hasDefault) exits.push(subject);
        return { out: anyOut(exits) ? and(exits) : null, breaks: [] };
      }
      if (ts.isTryStatement(node) && node.catchClause && !node.finallyBlock) {
        frames.push({ state: true });
        const body = st(node.tryBlock, a);
        const frame = frames.pop();
        const handler = st(node.catchClause.block, frame.state);
        const outs = [body.out, handler.out];
        return { out: anyOut(outs) ? and(outs) : null, breaks: [...body.breaks, ...handler.breaks] };
      }
      unsupported = true;
      return { out: a, breaks: [] };
    }
    function list(statements, a) {
      const breaks = [];
      for (const statement of statements) {
        const result = st(statement, a);
        breaks.push(...result.breaks);
        if (result.out === null) return { out: null, breaks };
        a = result.out;
      }
      return { out: a, breaks };
    }
    list(fn.body.statements, false);
    if (unsupported) return false;
    // Every read outside the declaring blocks: in this function (not a closure), assigned.
    const scopeOf = list => {
      const parent = list.parent;
      if (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent;
      if (ts.isCaseClause(parent.parent) || ts.isDefaultClause(parent.parent)) return parent.parent.parent;
      return parent.parent;
    };
    let ok = true;
    (function visit(node) {
      if (!ok) return;
      if (ts.isIdentifier(node) && isRef(node) && !declarations.some(decl => decl.name === node)
          && !declarations.some(decl => node.pos >= decl.pos && node.end <= scopeOf(decl.parent).end)) {
        if (ts.findAncestor(node.parent, isFunctionNode) !== fn || unassigned.includes(node)) ok = false;
      }
      ts.forEachChild(node, visit);
    })(fn.body);
    return ok;
  }
  // Whether constructing an instance of `info` (and its bases) only stores constants or fresh
  // objects in properties of `this`, so that no code can observe whether it ran.
  function pureConstruction(info) {
    const pureValue = node => {
      node = strip(node);
      return ts.isLiteralExpression(node) || node.kind === K.NullKeyword || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword
        || isObjectCreateNull(node) || ts.isArrayLiteralExpression(node) && !node.elements.length
        || ts.isObjectLiteralExpression(node) && !node.properties.length || ts.isIdentifier(node) && node.text === 'undefined';
    };
    return chain(info).every(current => !current.superCall && !current.decl.parameters.length && current.decl.body.statements.every(statement => {
      const expression = ts.isExpressionStatement(statement) && strip(statement.expression);
      if (!expression || !ts.isBinaryExpression(expression) || expression.operatorToken.kind !== K.EqualsToken) return false;
      const left = strip(expression.left);
      return ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword
        && !model.findMember(current, left.name.text) && pureValue(expression.right);
    }));
  }
  function recordAsClass(root, info, literals) {
    const record = recordInfo(root);
    if (record.dict !== undefined || record.origins.size || observedRecords.has(root) || [...observedRecords].some(other => find(other) === root)) return false;
    if ([...constantRecords].some(other => find(other) === root)) return false;
    // Plain `key: value` fields that are data properties of the class.
    const dataProperty = key => !model.findMember(info, key) || model.findMember(info, key).kind === 'data';
    if (!literals.every(node => node.properties.every(property => (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)
        || ts.isShorthandPropertyAssignment(property)) && dataProperty(property.name.text)))) return false;
    const fields = new Set(literals.flatMap(node => node.properties.map(property => property.name.text)));
    // A property a fresh instance lacks: no member, and no constructor assigns it.
    const absent = key => !model.findMember(info, key) && !definitelyAssigned(info).has(key);
    for (const [node, list] of receivers) {
      if (!recordsOf(list).some(other => find(other) === root)) continue;
      if (!ts.isPropertyAccessExpression(node) || arrayPrototypeCall(node.parent, builtinAlias)) return false;
      const key = node.name.text;
      if (!(fields.has(key) || absent(key))) return false;
    }
    return true;
  }

  // ---- Known-false values that are null ----
  // A local holding `false` or an object (`end > 0 && re.exec(text)`: false, a match or null)
  // is a nullable object when nothing tells `false` from `null`: every read tests only its
  // truth (`!m`, a condition, an operand of `&&` / `||` in one), flows into another such local,
  // or is narrowed past `false`; and every `false` it holds comes from a `false` literal or
  // the left operand of `&&`. Those lower to `null`.
  const falseAsNull = new Set();
  function truthTested(node) {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken) return true;
    if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === node) return true;
    if (ts.isForStatement(parent) && parent.condition === node) return true;
    if (ts.isConditionalExpression(parent) && parent.condition === node) return true;
    if (ts.isBinaryExpression(parent) && (parent.operatorToken.kind === K.AmpersandAmpersandToken || parent.operatorToken.kind === K.BarBarToken)) {
      return truthTested(parent);
    }
    return false;
  }
  // `a && b` is `false` exactly when `a` is falsy only when `a` is a boolean (the lowering
  // writes `a ? b : null`).
  const booleanOnly = node => {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.BooleanLike);
  };
  const falseSource = node => {
    node = strip(node);
    return node.kind === K.FalseKeyword
      || ts.isBinaryExpression(node) && node.operatorToken.kind === K.AmpersandAmpersandToken && booleanOnly(node.left);
  };
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && enclosingFunction(node)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const ids = (symbolSlots.get('sym:' + nodeId(node)) ?? []).map(find);
        const lists = ids.map(id => read(id));
        if (symbol && ids.length && lists.every(list => list.includes('false') && list.some(truthyOnly)
            && list.every(fact => fact === 'false' || isEmpty(fact) || truthyOnly(fact)))) {
          const sources = [node.initializer].filter(Boolean);
          let ok = true;
          for (const use of references(symbol)) {
            let target = use;
            while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
            if (ts.isBinaryExpression(target.parent) && ts.isAssignmentOperator(target.parent.operatorToken.kind) && target.parent.left === target
                || (ts.isPrefixUnaryExpression(target.parent) || ts.isPostfixUnaryExpression(target.parent))
                  && (target.parent.operator === K.PlusPlusToken || target.parent.operator === K.MinusMinusToken)) {
              const assignment = target.parent;
              if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken) ok = false;
              else sources.push(assignment.right);
              continue;
            }
            if (truthTested(use)) continue;
            const seen = [...readFacts].filter(([key]) => key === nodeId(use) || key.startsWith(nodeId(use) + '@')).map(([, facts]) => facts);
            if (seen.length && seen.every(facts => !facts.includes('false'))) continue;
            // TypeScript's control flow narrows the read past every falsy value (a local no
            // closure sees, so only this function's statements change it).
            if (!closuresOf(symbol).length) {
              const type = checker.getTypeAtLocation(use);
              const parts = type.isUnion() ? type.types : [type];
              if (!parts.some(part => part.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.Nullable | ts.TypeFlags.Any | ts.TypeFlags.Unknown))) continue;
            }
            // Into another local of the same slot.
            let outer = use;
            while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
            const into = ts.isBinaryExpression(outer.parent) && outer.parent.operatorToken.kind === K.EqualsToken && outer.parent.right === outer
              && ts.isIdentifier(strip(outer.parent.left)) ? checker.getSymbolAtLocation(strip(outer.parent.left))?.valueDeclaration : undefined;
            if (into && ts.isVariableDeclaration(into) && into !== node) {
              const target = (symbolSlots.get('sym:' + nodeId(into)) ?? []).map(find);
              if (target.length && target.every(id => ids.includes(id))) continue;
            }
            ok = false;
          }
          for (const source of sources) {
            if (falseSource(source)) continue;
            // A value TypeScript proves is never false.
            const type = checker.getTypeAtLocation(source);
            if (!(type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown))) continue;
            if (ts.isIdentifier(strip(source)) && model.resolve(checker.getSymbolAtLocation(strip(source)))?.valueDeclaration) {
              const decl = model.resolve(checker.getSymbolAtLocation(strip(source))).valueDeclaration;
              const other = (symbolSlots.get('sym:' + nodeId(decl)) ?? []).map(find);
              if (other.length && other.every(id => ids.includes(id))) continue;
            }
            ok = false;
          }
          if (ok) for (const id of ids) falseAsNull.add(id);
        }
      }
      ts.forEachChild(node, visit);
    })(module.source);
  }

  // ---- Properties that tell classes apart ----
  // `x.nodeType === TEXT_NODE` where every class `x` may hold has a constant `nodeType` (a
  // primitive prototype data member, or none: `undefined`) that no run-time code writes: the
  // comparison holds exactly for instances of the classes whose constant matches. The class
  // of them all, when narrower than what `x` holds, is what the comparison implies.
  // A value stored or passed on (not called, tested or read through).
  function escapes(node) {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isCallExpression(parent)) return parent.expression !== outer;
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      if (kind === K.EqualsToken) return parent.right === outer;
      if (kind === K.AmpersandAmpersandToken || kind === K.BarBarToken || kind === K.QuestionQuestionToken) return parent.right === outer && escapes(parent);
      return false;
    }
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isTypeOfExpression(parent) || ts.isPrefixUnaryExpression(parent)
      || ts.isPropertyAccessExpression(parent) && parent.expression === outer) return false;
    if (ts.isConditionalExpression(parent)) return parent.condition !== outer && escapes(parent);
    return true;
  }
  function runtimeAssigned(symbol) {
    if (!runtimeSymbols) {
      runtimeSymbols = new Set();
      for (const module of model.modules.values()) {
        (function visit(node, inside) {
          let target;
          if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = strip(node.left);
          if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
          if (inside && target && ts.isIdentifier(target)) runtimeSymbols.add(model.resolve(checker.getSymbolAtLocation(target)));
          ts.forEachChild(node, child => visit(child, inside || isFunctionNode(child)));
        })(module.source, false);
      }
    }
    return runtimeSymbols.has(symbol);
  }
  function writtenKeys() {
    if (runtimeKeyWrites) return runtimeKeyWrites;
    runtimeKeyWrites = new Set();
    for (const module of model.modules.values()) {
      (function visit(node, inside) {
        let target;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = strip(node.left);
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
        if (ts.isDeleteExpression(node)) target = strip(node.expression);
        if (inside && target && ts.isPropertyAccessExpression(target)) runtimeKeyWrites.add(target.name.text);
        // `Object.defineProperty` and friends, and `Reflect`, called at run time or held as a
        // value (which run-time code may call).
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === 'Reflect'
            || node.expression.text === 'Object' && /^define(Property|Properties)$|^assign$|^setPrototypeOf$/u.test(node.name.text))
            && !checker.getSymbolAtLocation(node.expression)?.declarations?.some(decl => !decl.getSourceFile().isDeclarationFile)
            && (inside || escapes(node))) runtimeKeyWrites.add('*');
        ts.forEachChild(node, child => visit(child, inside || isFunctionNode(child)));
      })(module.source, false);
    }
    return runtimeKeyWrites;
  }
  function constantOf(info, key) {
    for (let current = info; current; current = current.base) {
      const member = current.members.get(key);
      if (!member) continue;
      if (member.kind !== 'data' || !member.constant && !member.init) return { unknown: true };
      let value;
      if (member.constant) value = member.constant.value;
      else {
        // A prototype data initializer: a literal, or a module binding no function assigns.
        const init = strip(member.init);
        const symbol = ts.isIdentifier(init) ? model.resolve(symbolAt(init)) : undefined;
        if (!(ts.isLiteralExpression(init) || symbol && !runtimeAssigned(symbol))) return { unknown: true };
        const folded = model.fold(init);
        if (folded.error) return { unknown: true };
        value = folded.value;
      }
      return value !== null && (typeof value === 'object' || typeof value === 'function') ? { unknown: true } : { value };
    }
    return { value: undefined };
  }
  // The value of a literal or of a module binding no function assigns: { value } or undefined.
  function constantBinding(node) {
    const symbol = ts.isIdentifier(node) ? model.resolve(symbolAt(node)) : undefined;
    const declaration = symbol?.valueDeclaration;
    return Boolean(declaration && (ts.isVariableDeclaration(declaration) || ts.isFunctionDeclaration(declaration))
      && !enclosingFunction(declaration) && !runtimeAssigned(symbol));
  }
  function constantValue(node) {
    node = strip(node);
    if (constantValues.has(node)) return constantValues.get(node);
    let result;
    // A property (`Node.ELEMENT_NODE`) of such a binding that no run-time code writes.
    const property = ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && !writtenKeys().has(node.name.text)
      && !writtenKeys().has('*') && constantBinding(node.expression);
    if (ts.isLiteralExpression(node) || property || constantBinding(node)) {
      const folded = model.fold(node);
      if (!folded.error && (folded.value === null || typeof folded.value !== 'object' && typeof folded.value !== 'function')) result = { value: folded.value };
    }
    constantValues.set(node, result);
    return result;
  }
  function impliedClass(access, value, strict, s) {
    return impliedClassOf(readFacts.get(nodeId(access.expression) + s), access.name.text, value, strict);
  }
  // The facts `x` keeps where `x.key === value` holds: each class fact becomes the lowest
  // class of its instances whose constant matches (none: dropped), and empty values are
  // dropped (reading their property throws). Undefined when some fact has no known constant.
  function classNarrowing(facts, key, value, strict) {
    if (!facts.length || facts.some(fact => !fact.startsWith('class:') && !isEmpty(fact))) return undefined;
    if (writtenKeys().has(key) || writtenKeys().has('*')) return undefined;
    const kept = [];
    for (const root of classesOf(facts)) {
      const matching = [];
      for (const info of classes.values()) {
        if (!chain(info).includes(root)) continue;
        const constant = constantOf(info, key);
        if (constant.unknown) return undefined;
        // eslint-disable-next-line eqeqeq
        if (strict ? constant.value === value : constant.value == value) matching.push(info);
      }
      if (matching.length) kept.push('class:' + lowestCommonClass(matching).order);
    }
    return [...new Set(kept)];
  }
  function impliedClassOf(facts, key, value, strict) {
    if (!facts || !facts.length || facts.some(fact => !fact.startsWith('class:') && !isEmpty(fact))) return undefined;
    const roots = classesOf(facts);
    if (!roots.length || writtenKeys().has(key) || writtenKeys().has('*')) return undefined;
    const all = [...classes.values()].filter(info => roots.some(root => chain(info).includes(root)));
    const matching = [];
    for (const info of all) {
      const constant = constantOf(info, key);
      if (constant.unknown) return undefined;
      // eslint-disable-next-line eqeqeq
      if (strict ? constant.value === value : constant.value == value) matching.push(info);
    }
    if (!matching.length) return undefined;
    const target = lowestCommonClass(matching);
    return target && all.some(info => !chain(info).includes(target)) ? target : undefined;
  }

  // ---- Results ----
  function lowestCommonClass(list) {
    const chains = list.map(chain);
    let common;
    for (let depth = 0; chains.every(c => c[depth] && c[depth] === chains[0][depth]); depth++) common = chains[0][depth];
    return common;
  }
  // The handle class of each shared kind, declared by the module that creates its values.
  const moduleOfFile = new Map([...model.modules.values()].map(module => [module.source, module]));
  const wrappers = new Map();
  for (const { node, facts: list } of [...sharing.allocations.values()].sort(({ node: na }, { node: nb }) => {
    return na.getSourceFile().fileName < nb.getSourceFile().fileName ? -1 : na.getSourceFile().fileName > nb.getSourceFile().fileName ? 1
      : na.pos - nb.pos;
  })) {
    const kind = sharedKindOf(list);
    if (!kind) continue;
    const module = moduleOfFile.get(node.getSourceFile());
    if (!wrappers.has(kind)) {
      const array = kind.startsWith('array:');
      const count = [...wrappers.values()].filter(wrapper => wrapper.array === array).length + 1;
      // Other modules creating the same kind import the class, so no module may use the name.
      const taken = new Set([...model.modules.values()].flatMap(other => other.source.statements.flatMap(statement => statement.name ? [statement.name.text]
        : ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(item => item.name.getText()) : [])));
      let name = `${array ? 'SharedArray' : 'SharedDict'}${count}`;
      while (taken.has(name) || [...classes.values()].some(info => info.name === name)) name += '_';
      wrappers.set(kind, { name, kind, array, module, wrapper: true, modules: new Set(),
        inherits: !array && inherits(Number(kind.slice(7))) });
    }
    wrappers.get(kind).modules.add(module);
  }
  // Of those modules, the one that runs first declares the class: the others may use it while
  // they load, also where modules require each other.
  const evaluated = [];
  if (wrappers.size) {
    const seen = new Set();
    (function visit(file) {
      if (seen.has(file)) return;
      seen.add(file);
      for (const target of model.pkg.modules.get(file)?.requires.values() ?? []) visit(target);
      evaluated.push(file);
    })(model.pkg.entry);
  }
  const position = module => evaluated.includes(module.file) ? evaluated.indexOf(module.file) : Infinity;
  for (const wrapper of wrappers.values()) {
    for (const module of wrapper.modules) if (position(module) < position(wrapper.module)) wrapper.module = module;
  }
  // The class of an error record: the built-in class when it has no other own properties, or a
  // subclass declaring them (`class Error1 extends Error { code: number | undefined = undefined; }`).
  // Its properties are created when written in JavaScript and at construction in the subclass:
  // nothing may tell the difference (`in`, enumeration, built-in functions given the object).
  const errorClasses = new Map();
  function errorClassOf(root, classRef) {
    root = find(root);
    const info = recordInfo(root);
    const bases = new Set([...info.errors].map(node => strip(node.expression).text));
    if (bases.size > 1) return { error: 'errors of different built-in classes' };
    const [base] = bases;
    if (info.dict !== undefined) return { error: 'an error read or written with computed keys' };
    if ([...recordLiterals.values()].some(([, id]) => find(id) === root)) return { error: 'an error merged with a plain object' };
    const keys = [...info.fields.keys()].filter(key => key !== 'message');
    if (keys.some(key => key === 'name' || key === 'stack' || key === 'cause')) return { error: `an error given its own ${keys.find(key => ['name', 'stack', 'cause'].includes(key))}` };
    if (!keys.length) return { text: base };
    if (observedRecords.has(root) || [...observedRecords].some(other => find(other) === root)) return { error: 'an error with own properties that is enumerated or tested' };
    if (!errorClasses.has(root)) {
      const first = [...info.errors].sort((a, b) => a.getSourceFile().fileName < b.getSourceFile().fileName ? -1 : a.pos - b.pos)[0];
      const module = moduleOfFile.get(first.getSourceFile());
      const taken = new Set([...model.modules.values()].flatMap(other => [...other.source.locals?.keys() ?? []].map(String)));
      let name = `${base}${errorClasses.size + 1}`;
      while (taken.has(name) || [...classes.values()].some(other => other.name === name)) name += '_';
      errorClasses.set(root, { name, base, module, wrapper: true, error: true, root });
    }
    return { text: classRef(errorClasses.get(root)) };
  }
  // Records whose fields hold records of their own kind (a tree's `{ l: node, r: node }`): a
  // type cannot spell itself inline, so each is a named interface (root -> its declaration),
  // declared by the module creating the first of its objects.
  const recursiveRecords = new Map();
  const recordStack = new Set();
  function recursiveRecord(root) {
    if (!recursiveRecords.has(root)) {
      const literal = [...recordLiterals.values()].filter(([, id]) => find(id) === root).map(([node]) => node)
        .sort((a, b) => a.getSourceFile().fileName < b.getSourceFile().fileName ? -1 : a.getSourceFile().fileName > b.getSourceFile().fileName ? 1 : a.pos - b.pos)[0];
      const module = literal && moduleOfFile.get(literal.getSourceFile());
      if (!module) return undefined;
      const taken = new Set([...model.modules.values()].flatMap(other => [...other.source.locals?.keys() ?? []].map(String)));
      let name = `Record${recursiveRecords.size + 1}`;
      while (taken.has(name) || [...classes.values()].some(other => other.name === name)) name += '_';
      recursiveRecords.set(root, { name, module, wrapper: true, recursive: true, root });
    }
    return recursiveRecords.get(root);
  }
  // The `{ a: T; b?: U }` text of a record's fields (`part` types a field slot).
  function recordText(info, part) {
    const fields = [...info.fields].map(([key, field]) => {
      const name = /^[A-Za-z_$][\w$]*$/u.test(key) ? key : JSON.stringify(key);
      const type = part(field, `field ${key}`);
      const optType = /(?:^|\| )undefined(?:$| \|)/u.test(type) ? type : `${type} | undefined`;
      return info.optional.has(key) ? `${name}?: ${optType}` : `${name}: ${type}`;
    });
    return `{ ${fields.join('; ')} }`;
  }
  function argumentExpressions(parameter, callsOnly = false) {
    const prefix = 'sym:' + nodeId(parameter);
    const ids = new Set((symbolSlots.get(prefix) ?? []).map(find));
    const list = argumentSources.filter(([slotId, , annotation]) => ids.has(find(slotId)) && !(callsOnly && annotation))
      .map(([, node]) => node);
    return list.length && list.every(node => node !== undefined) ? [...new Set(list)] : undefined;
  }

  // An assignment to an instance can shadow a prototype method. Keep the original
  // method for explicit prototype calls and look up the current callback before
  // evaluating a normal call's arguments.
  const methodOverrides = new Map();
  const overrideAccess = new Map();
  function instanceOverride(info, key, member) {
    const values = read(propertySlot(info, key));
    if (!values.length || !values.every(f => f.startsWith('fn:')) || info.base || subclassesOf(info).length
        || methodCopies.has(member.fn) || programCallable(info.symbol) || own.get(info).has(key)) return;
    const params = member.fn.parameters;
    if (params.some(p => p.initializer || p.dotDotDotToken) || functionsOf(values).some(({ node }) =>
      usesThis(node) || node.parameters.length !== params.length)) return;
    const writes = [], calls = [];
    for (const [node, facts] of receivers) {
      if (!ts.isPropertyAccessExpression(node) || node.name.text !== key || !classesOf(facts).includes(info)) continue;
      const assigned = ts.isBinaryExpression(node.parent) && node.parent.left === node;
      if (classesOf(facts).length !== (assigned ? facts.filter(fact => !isEmpty(fact)) : facts).length || node.questionDotToken) return;
      const use = node.parent;
      if (ts.isBinaryExpression(use) && use.left === node && use.operatorToken.kind === K.EqualsToken) writes.push(node);
      else if (ts.isCallExpression(use) && use.expression === node && use.arguments.length === params.length) calls.push(node);
      else return;
    }
    if (!writes.length || !calls.length) return;
    const field = '__tsr_callback_' + key, lookup = '__tsr_lookup_' + key;
    if ([field, lookup].some(name => info.members.has(name) || own.get(info).has(name))) return;
    if (!methodOverrides.has(info)) methodOverrides.set(info, []);
    methodOverrides.get(info).push({ key, field, lookup, params });
    for (const node of writes) overrideAccess.set(node, field);
    for (const node of calls) overrideAccess.set(node, lookup + '()');
  }
  for (const info of classes.values()) {
    for (const [key, member] of info.members) if (member.kind === 'method') instanceOverride(info, key, member);
  }
  // A shared call or assignment must use the same representation on every branch.
  for (const node of overrideAccess.keys()) {
    if (classesOf(receivers.get(node)).some(info => !methodOverrides.get(info)?.some(m => m.key === node.name.text))) {
      overrideAccess.delete(node);
    }
  }
  // A fresh empty array and an event dictionary can use the same entry
  // storage when every lookup is a data key. Preserve the Array.isArray
  // distinction separately. No alias may observe the representation.
  const resetFields = new Set();
  const resetValues = new Set();
  const resetReads = new Set();
  const resetTests = new Set();
  function knownKey(node, choices, seen = new Set()) {
    if (node === 'missing') return !choices;
    node = strip(node);
    if (ts.isStringLiteralLike(node)) return choices ? choices.has(node.text) : node.text !== 'length' && !(node.text in Array.prototype);
    if (choices && ts.isPropertyAccessExpression(node) && node.expression.kind === K.ThisKeyword) {
      const facts = receivers.get(node) ?? [];
      const [info] = classesOf(facts);
      const key = node.name.text;
      if (!info || facts.length !== 1 || subclassesOf(info).length || programCallable(info.symbol)
          || declaringClass(info, key) !== info || !definitelyAssigned(info).has(key)
          || info.members.has(key) || seen.has(node)) return false;
      let written = false;
      for (const [access, owners] of receivers) {
        if (!ts.isPropertyAccessExpression(access) || access.name.text !== key || !classesOf(owners).includes(info)
            || readOnlyPosition(access)) continue;
        const use = access.parent;
        if (!ts.isBinaryExpression(use) || use.left !== access || use.operatorToken.kind !== K.EqualsToken
            || !knownKey(use.right, choices, new Set(seen).add(node))) return false;
        written = true;
      }
      return written;
    }
    if (!ts.isIdentifier(node)) return false;
    const symbol = symbolAt(node);
    const decl = symbol?.valueDeclaration;
    if (!decl || !ts.isParameter(decl) || seen.has(decl) || decl.initializer || decl.dotDotDotToken
        || !decl.parent.body || assigns(decl.parent.body, { symbol }) || changedByClosure(symbol)) return false;
    const sources = argumentExpressions(decl, true);
    return sources?.every(arg => knownKey(arg, choices, new Set(seen).add(decl))) ?? false;
  }
  function checkResetField(info, key, id) {
    const values = read(id);
    if (values.length !== 2 || !values.some(f => f.startsWith('array:')) || sharedKindOf(values)) return;
    const [root] = recordsOf(values);
    if (root === undefined || recordInfo(root).dict === undefined || !definitelyAssigned(info).has(key)
        || programCallable(info.symbol)
        || info.members.has(key) || isHoisted(info, key)) return;
    const writes = [], reads = [], tests = [];
    for (const [node, receiversHere] of receivers) {
      if (!ts.isPropertyAccessExpression(node) || node.name.text !== key) continue;
      const targets = classesOf(receiversHere).map(owner => declaringClass(owner, key));
      if (!targets.includes(info)) continue;
      if (targets.length !== receiversHere.length || targets.some(target => target !== info) || node.questionDotToken) return;
      const use = node.parent;
      if (ts.isBinaryExpression(use) && use.left === node && use.operatorToken.kind === K.EqualsToken
          && ts.isExpressionStatement(use.parent)) {
        const value = strip(use.right);
        if (!ts.isObjectLiteralExpression(value) && !(ts.isArrayLiteralExpression(value) && !value.elements.length)) return;
        writes.push(value);
      } else if (ts.isElementAccessExpression(use) && use.expression === node && readOnlyPosition(use)
          && knownKey(use.argumentExpression)) {
        reads.push(node);
      } else if (ts.isCallExpression(use) && use.arguments.length === 1 && use.arguments[0] === node
          && ts.isPropertyAccessExpression(use.expression) && use.expression.name.text === 'isArray'
          && ts.isIdentifier(use.expression.expression) && use.expression.expression.text === 'Array'
          && checker.getSymbolAtLocation(use.expression.expression)?.declarations?.every(ecmascript)) {
        tests.push(use);
      } else return;
    }
    if (!writes.some(ts.isArrayLiteralExpression) || !writes.some(ts.isObjectLiteralExpression) || !reads.length) return;
    resetFields.add(find(id));
    for (const value of writes) resetValues.add(value);
    for (const read of reads) resetReads.add(read);
    for (const test of tests) resetTests.add(test);
  }
  for (const [info, keys] of own) {
    for (const key of keys) checkResetField(info, key, propertySlot(info, key));
  }
  const typeCache = new Map();
  function typeOfSlot(id, classRef, stack = new Set(), extra = [], items = false, settled = false) {
    id = find(id);
    if (stack.has(id)) return { error: 'recursive array type' };
    const reset = resetFields.has(id);
    const stored = (reset ? read(id).filter(fact => !fact.startsWith('array:')) : read(id)).filter(fact => !settled || !fact.startsWith('promise:'));
    const list = [...new Set([...stored, ...extra].map(fact => fact === 'false' && falseAsNull.has(id) ? 'null' : fact))];
    const has = fact => list.includes(fact);
    const empty = list.filter(fact => fact === 'null' || fact === 'undefined');
    const rest = list.filter(fact => fact !== 'null' && fact !== 'undefined');
    if (!list.length) return { error: 'no evidence' };
    if (rest.length === 1 && rest[0] === 'caught') return { text: 'unknown' };
    // Both empty values: JavaScript tells them apart (`=== null`, String()), so the type keeps both.
    const both = has('null') && has('undefined');
    const kinds = new Set(rest.map(fact => fact.replace(/:.*/u, '')));
    const isUnionPrimitive = fact => PRIMITIVES.includes(fact) || fact === 'symbol';
    const record = rest.find(fact => fact.startsWith('record:'));
    const mixedRecord = record && rest.length > 1 && rest.every(fact => fact === record || isUnionPrimitive(fact))
      && recordInfo(Number(record.slice(7))).dict === undefined;
    if (kinds.has('method')) return { error: 'method value' };
    if (kinds.has('ctor')) return { error: 'constructor function value' };
    // Numbers, strings, booleans and symbols together are a primitive union (`number | string`).
    // Also with a Date (`Date | string | number`, a declared option), or with
    // distinct typed array kinds, each of which keeps its own runtime tag.
    const typedFacts = [...new Set(rest.filter(fact => fact === 'lib:Blob' || fact === 'lib:ArrayBuffer'
      || INDEXED_LIBRARIES.has(fact.slice(4)) && fact.startsWith('lib:')))];
    // An ordinary array, Buffer and Uint8Array are three different runtime
    // alternatives (Array.isArray and Buffer.isBuffer can distinguish them).
    const arrays = [...new Set(rest.filter(fact => fact.startsWith('array:')).map(canonicalFact))];
    // A class hierarchy has one identity-bearing handle in a value union.
    // A plain array would need the same slot, while byte views have their own.
    const handle = kinds.has('class') && !arrays.length && lowestCommonClass(classesOf(rest));
    const objects = typedFacts.length + arrays.length + (handle ? 1 : 0);
    if (rest.length > 1 && arrays.length <= 1
        && (objects > 1 || rest.some(isUnionPrimitive))
        && rest.every(fact => isUnionPrimitive(fact) || fact === 'lib:Date' || typedFacts.includes(fact)
          || fact.startsWith('array:') || handle && fact.startsWith('class:'))
        && !(objects && has('lib:Date'))) {
      const parts = [...(has('lib:Date') ? ['Date'] : []), ...typedFacts.map(fact => fact.slice(4)),
        ...PRIMITIVES.filter(has), ...(has('symbol') ? ['symbol'] : [])];
      if (handle) parts.push(classRef(handle));
      if (arrays.length && sharedKinds().has(arrays[0])) {
        const wrapper = wrappers.get(arrays[0]);
        if (!wrapper) return { error: 'shared array without an allocation in the package' };
        parts.push(classRef(wrapper));
      } else if (arrays.length) {
        stack.add(id);
        const element = typeOfSlot(Number(arrays[0].slice(6)), classRef, stack);
        stack.delete(id);
        if (element.error) return { error: 'array element: ' + element.error };
        parts.push('Array<' + element.text + '>');
      }
      const union = parts.join(' | ');
      if (both) return { text: union + ' | null | undefined', nullable: 'both' };
      return { text: empty.length ? `${union} | ${empty[0]}` : union, nullable: empty[0] };
    }
    // A value or a promise of one (`data: string | Uint8Array | Promise<Uint8Array>`).
    if (kinds.has('promise') && kinds.size > 1 && [...kinds].every(kind => ['promise', 'lib', 'class', ...PRIMITIVES].includes(kind))
        && !(kinds.size === 2 && kinds.has('class')) && !reset) {
      const now = typeOfSlot(id, classRef, stack, extra, items, true);
      if (now.error) return now;
      stack.add(id);
      const later = typeOfSlot(Number(rest.find(fact => fact.startsWith('promise:')).slice(8)), classRef, stack);
      stack.delete(id);
      if (later.error) return { error: 'promise fulfillment: ' + later.error };
      return { text: `Promise<${later.text === 'undefined' ? 'void' : later.text}> | ${now.text}`, nullable: now.nullable };
    }
    const promisedClass = kinds.size === 2 && kinds.has('promise') && kinds.has('class');
    if (!mixedRecord && !promisedClass && (kinds.size > 1 || rest.filter(fact => PRIMITIVES.includes(fact)).length > 1)) {
      return { error: 'conflicting types: ' + [...kinds].sort().join(' | ') };
    }
    let text;
    // A shared kind is its handle class (`items`: the collection it holds).
    const sharedFact = !items && rest.map(canonicalFact).find(fact => sharedKinds().has(fact));
    if (sharedFact) {
      const wrapper = wrappers.get(sharedFact);
      if (!wrapper) return { error: 'shared collection without an allocation in the package' };
      text = classRef(wrapper);
      if (both) text += ' | null | undefined';
      else if (empty.length) text += ' | ' + empty[0];
      return { text, nullable: both ? 'both' : empty[0] };
    }
    const part = (slotId, what) => {
      const result = typeOfSlot(slotId, classRef, stack);
      if (result.error) throw new SlotError(`${what}: ${result.error}`);
      return result.text;
    };
    stack.add(id);
    try {
      if (!rest.length) {
        text = empty[0];
      } else if (kinds.has('promise')) {
        const id = Number(rest.find(fact => fact.startsWith('promise:')).slice(8));
        const inner = read(id).length ? part(id, 'promise fulfillment') : 'never';
        text = `Promise<${inner === 'undefined' ? 'void' : inner}>`;
      } else if (kinds.has('fn')) {
        // A function value: its (unified) parameters and result.
        const { node: fn, s } = functionsOf(rest)[0];
        const receiver = callbackReceiver(fn, s);
        if (ts.isMethodDeclaration(fn) || usesThis(fn) && receiver === undefined) return { error: 'function value using `this`' };
        const params = fn.parameters.map(parameter => {
          if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) throw new SlotError('function value with a pattern or rest parameter');
          const type = keyedParameters.has(parameter) ? 'string' : uncalledHandler(fn) ? 'undefined' : part(paramSlot(parameter, s), 'function parameter');
          return `${parameter.name.text}: ${type}`;
        });
        const width = callbackWidth(fn, s);
        for (let i = params.length; i < width; i++) {
          params.push(`__arg${i}: ${part(callbackPosition(fn, s, i), 'callback argument')}`);
        }
        if (receiver !== undefined) params.unshift(`__receiver: ${part(receiver, 'callback receiver')}`);
        const result = find(returnSlot(fn, s)) === id ? { error: 'recursive' } : typeOfSlot(returnSlot(fn, s), classRef, stack);
        if (result.error && result.error !== 'no evidence') throw new SlotError('function result: ' + result.error);
        const returns = result.error || result.text === 'undefined' ? 'void' : result.text;
        text = `((${params.join(', ')}) => ${returns})`;
      } else if (record && recordInfo(Number(record.slice(7))).errors) {
        const found = errorClassOf(Number(record.slice(7)), classRef);
        if (found.error) return found;
        text = found.text;
      } else if (record) {
        const info = recordInfo(Number(record.slice(7)));
        // A missing key reads `undefined`, so the value type of a dictionary the package reads by key
        // includes it. One it only writes, lists or returns has the values written.
        const root = find(Number(record.slice(7)));
        if (info.dict !== undefined) {
          const value = part(info.dict, 'dictionary value');
          text = `Record<string, ${[...readDictionaries].some(other => find(other) === root) ? value.replace(/(?: \| undefined)?$/u, ' | undefined') : value}>`;
        }
        else if (!info.fields.size) return { error: 'empty object' };
        else if (recordStack.has(root)) {
          // A record inside itself: its named interface.
          const named = recursiveRecord(root);
          if (!named) return { error: 'recursive record type' };
          text = classRef(named);
        } else {
          recordStack.add(root);
          try {
            text = recordText(info, part);
          } finally {
            recordStack.delete(root);
          }
          if (recursiveRecords.has(root)) text = classRef(recursiveRecords.get(root));
        }
      }
    } catch (error) {
      if (error instanceof SlotError) return { error: error.message };
      throw error;
    } finally {
      stack.delete(id);
    }
    if (kinds.has('class') && (text === undefined || promisedClass)) {
      const instances = classesOf(rest);
      const common = lowestCommonClass(instances);
      // Keep unrelated alternatives explicit. The typed lane merges their
      // handles and validates every member read, call and write on the union.
      const classes = common ? classRef(common) : instances.map(classRef).join(' | ');
      text = promisedClass ? classes + ' | ' + text : classes;
    } else if (text !== undefined) {
      // already typed
    } else if (kinds.has('array')) {
      stack.add(id);
      const element = typeOfSlot(Number(rest[0].slice(6)), classRef, stack);
      // An array only read at constant positions is a tuple (`[number, string]`): its reads are
      // inside it.
      const positions = tupleOf(Number(rest[0].slice(6)));
      const parts = positions?.map(position => typeOfSlot(position, classRef, stack));
      stack.delete(id);
      if (parts?.length && parts.every(part => !part.error)) {
        text = `[${parts.map(part => part.text).join(', ')}]`;
      } else {
        if (element.error) return { error: 'array element: ' + element.error };
        text = /[|]/u.test(element.text) ? `(${element.text})[]` : element.text + '[]';
      }
    } else if (kinds.has('lib')) {
      if (new Set(rest).size > 1) return { error: 'conflicting types: ' + [...new Set(rest)].sort().join(' | ') };
      text = rest[0].slice(4);
    } else text = rest[0] === 'regexp' ? 'RegExp' : rest[0] === 'match' ? 'RegExpExecArray' : rest[0];
    if (mixedRecord) text = [...PRIMITIVES.filter(has), ...(has('symbol') ? ['symbol'] : []), text].join(' | ');
    if (reset) text = `{ array: boolean; entries: ${text} }`;
    if (both) text = rest.length ? text + ' | null | undefined' : 'null | undefined';
    else if (rest.length && empty.length) text += ' | ' + empty[0];
    return { text, nullable: both ? 'both' : empty[0] };
  }

  function resultFor(id, classRef) {
    const key = find(id);
    if (!typeCache.has(classRef)) typeCache.set(classRef, new Map());
    const cache = typeCache.get(classRef);
    if (!cache.has(key)) cache.set(key, typeOfSlot(key, classRef));
    return cache.get(key);
  }
  // Aliases of a row share its inferred collection slot. A write through an
  // alias would mutate module state even when the table name is only read.
  let mutatedCollections;
  function tableMutated(table) {
    mutatedCollections ??= new Set(sharing.mutated.flat().map(canonicalFact));
    function modified(value) {
      if (!valueSlots.has(value)) return false;
      const id = find(valueSlots.get(value));
      if (Array.isArray(value)) return mutatedCollections.has('array:' + id) || value.some(modified);
      return mutatedCollections.has('record:' + id) || [...value.props.values()].some(prop => modified(prop.value));
    }
    if (table.ns.rows) return modified(table.object);
    return read(tableSlots.get(table)).some(fact => mutatedCollections.has(canonicalFact(fact)))
      || [...table.object.props.values()].some(prop => modified(prop.value));
  }

  for (const [fn, copies] of methodCopies) {
    for (const [count, copy] of copies) {
      // (No call found passes this many arguments, and none tells what they would be.)
      if (copy.internal || copy.uncalled && fn.parameters.some(parameter => !read(paramSlot(parameter, copy.suffix)).length)) copies.delete(count);
    }
  }
  // A call with an argument that never gives a value (`show(convert('none'))`, where that copy of
  // `convert` always throws) picked a copy with nothing in it. The call never runs, so it names
  // another copy, and the empty one is left out.
  const emptyCopies = new Set();
  for (const [key, suffix] of callVariants) {
    const fn = variants.get(suffix);
    if (!fn || defaultsCopies.has(suffix) || methodRelays.has(suffix)) continue;
    const empty = fn.parameters.filter(parameter => !read(paramSlot(parameter, suffix)).length);
    if (!empty.length) continue;
    const other = [...variants].find(([own, owner]) => owner === fn && own !== suffix && walkedVariants.has(own) && !tagCopies.has(own)
      && !defaultsCopies.has(own) && fn.parameters.every(parameter => read(paramSlot(parameter, own)).length))?.[0];
    if (other === undefined) continue;
    callVariants.set(key, other);
    emptyCopies.add(suffix);
  }
  function copiesOf(fn) {
    const list = [...variants].filter(([suffix, owner]) => owner === fn && walkedVariants.has(suffix) && !emptyCopies.has(suffix) && !tagCopies.has(suffix)).map(([suffix]) => suffix);
    return valueUses.has(fn) || !list.length ? ['', ...list] : list;
  }
  const indexedLocals = indexStorage();
  function neverCalled(fn) {
    return fn.parameters.length > 0 && fn.parameters.every(parameter => {
      const prefix = 'sym:' + nodeId(parameter);
      const ids = new Set((symbolSlots.get(prefix) ?? []).map(find));
      return [...ids].every(id => !read(id).length) && !argumentSources.some(([id, , , uncalled]) => !uncalled && ids.has(find(id)));
    });
  }
  // A function of an export table that nothing calls (the compressor of a program that only
  // reads archives): the table still holds a function there, whose body never runs.
  function uncalledHandler(fn) {
    if (!tableHandlers.has(fn)) return false;
    if (!uncalledHandlers.has(fn)) uncalledHandlers.set(fn, !argumentCounts.has(fn) && neverCalled(fn)
      && fn.parameters.every(parameter => ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken));
    return uncalledHandlers.get(fn);
  }

  return {
    rounds,
    indexStorage: (node, s = '') => indexedLocals.get(nodeId(node) + s),
    indexFields: info => indexFields.get(info) ?? [],
    failures: [...failures.values()],
    argumentParameter,
    argumentList,
    methodRelay: s => methodRelays.get(s),
    privateList: (parameter, s) => privateLists.get(s)?.includes(parameter),
    tupleApplication: (node, s) => tupleApplications.get(nodeId(node) + s),
    unnamedPosition,
    callbackWidth,
    callbackReceiver(fn, s, classRef) {
      const receiver = callbackReceiver(fn, s);
      return receiver === undefined ? undefined : resultFor(receiver, classRef);
    },
    callsWithReceiver(node, s, classRef) {
      let call = callbackCalls.get(nodeId(node) + s);
      // (The arguments the functions take.)
      if (call?.targets) call = { ...call, takes: Math.max(...call.targets.map(({ node: fn, s: own }) => callbackWidth(fn, own) ?? fn.parameters.length)) };
      if (!call?.missing.length) return call;
      return { ...call, signature: typeOfSlot(slot('listener-signature'), classRef, new Set(), call.facts) };
    },
    callbackArgument: (fn, s, i, classRef) => resultFor(callbackPosition(fn, s, i), classRef),
    emptyCopyArgument: (node, s = '') => emptyCopyArguments.has(node) || emptyDefaults.has(nodeId(node) + s) && fieldless(emptyDefaults.get(nodeId(node) + s)),
    defaultsBody: (fn, s) => defaultsCopies.get(s)?.fn === fn,
    defaultsCopy(fn, suffix, classRef) {
      const copy = defaultsCopies.get(suffix);
      if (copy?.fn !== fn) return;
      if (copy.assign && (!copy.node.arguments.length || !ts.isObjectLiteralExpression(strip(copy.node.arguments[0])))) {
        jsFail(copy.node, 'a variadic assignment needs a fresh object literal destination');
      }
      const fields = new Map();
      const params = copy.inputs.map((id, index) => {
        const facts = read(id);
        const sources = recordsOf(facts);
        if (sources.length !== 1 || facts.length !== 1 || recordInfo(sources[0]).dict !== undefined) {
          jsFail(copy.node.arguments[index], 'a variadic defaults argument needs a plain record');
        }
        const record = recordInfo(sources[0]);
        for (const [key, field] of record.fields) {
          if (copy.assign && key === '__proto__') jsFail(copy.node, 'assignment to __proto__ is unsupported');
          if (!copy.assign && Object.hasOwn(Object.prototype, key)) continue;
          if (!/^[A-Za-z_$][\w$]*$/u.test(key)) jsFail(copy.node, 'defaults need identifier keys');
          if (!fields.has(key)) fields.set(key, []);
          const optional = record.optional.has(key);
          fields.get(key).push({ index, optional, maybe: optional || read(field).includes('undefined') });
        }
        const argument = strip(copy.node.arguments[index]);
        if (emptyCopyArguments.has(argument) || defaultedEmpty(argument) && fieldless(id)) return undefined;
        return resultFor(id, classRef);
      });
      return { fields, params, assign: copy.assign };
    },
    // The argument expressions a parameter of a nested function receives, when calls of the
    // package are the only way it gets values ('missing' for a left-out argument), or undefined.
    argumentsOf: parameter => argumentExpressions(parameter),
    resetValues, resetReads, resetTests, emptied, methodOverrides, overrideAccess,
    constructorArguments(node, table, classRef, s) {
      if (!knownKey(node.expression.argumentExpression, table.choices)) return;
      return constructorArgs.get(nodeId(node) + s)?.map(id => resultFor(id, classRef));
    },
    // The class an object literal is an instance of (see recordAsClass), or undefined.
    recordClass: node => recordClasses.get(node),
    // `s`: the variant suffix of the copy being lowered ('' for the shared copy).
    parameter: (parameter, classRef, s = '') => keyedParameters.has(parameter) ? { text: 'string' }
      : resultFor(paramSlot(parameter, s), classRef),
    // The local an argument-shuffling prologue gives its parameter (see shuffledParameters).
    shuffled: (prologue, classRef, s = '') => resultFor(shuffledSlot(prologue, s), classRef),
    // The empty value (`undefined` or `null`) the argument always is when the prologue's test
    // fails, if it is one.
    shuffledEmpty: (prologue, s = '') => {
      const left = shuffledElse.get(nodeId(prologue.statement) + s) ?? [];
      return left.length === 1 && isEmpty(left[0]) ? left[0] : undefined;
    },
    // Whether no call of the package or the program passes `fn` anything, not even a missing
    // argument: its parameters have no source and no evidence in any copy.
    neverRuns: fn => unused.has(fn),
    neverCalled,
    uncalledHandler,
    // The types a declaration file's namespace names (`Zip.Entry`) for private classes of the
    // package: name -> class, for the export the namespace describes.
    namespaceTypes: info => {
      const found = new Map();
      for (const { symbol, slot, listed } of interfaceResults) {
        if (dtsExports.get(symbol.parent) !== info) continue;
        if (!found.has(symbol.name)) found.set(symbol.name, new Set());
        for (const cls of classesOf(heldBy(slot, listed))) found.get(symbol.name).add(cls);
      }
      const parameters = new Map(interfaceResults.map(({ symbol }) => [symbol.name,
        Math.max(0, ...(symbol.declarations ?? []).map(item => item.typeParameters?.length ?? 0))]));
      return [...found].filter(([, list]) => list.size === 1).map(([name, [cls]]) => [name, cls, parameters.get(name)]);
    },
    // The parameters an argument node flows into (in any copy).
    argumentTargets: node => [...new Set(argumentSources.filter(([, source]) => source === node)
      .map(([id]) => slotParameter.get(id)).filter(Boolean))],
    keyParameter: parameter => {
      keyedParameters.add(parameter);
      typeCache.clear();
    },
    // The kinds of value the first variable of a method written for a read of the program holds
    // (src/undeclared-members.mjs), or undefined.
    heldValues(file, method) {
      const info = [...classes.values()].find(item => resolvePath(item.module.file) === resolvePath(file) && item.members.has(method));
      const statement = info?.members.get(method).fn?.body.statements[0];
      const declaration = statement && ts.isVariableStatement(statement) ? statement.declarationList.declarations[0] : undefined;
      if (!declaration) return undefined;
      return read(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration)).flatMap(fact => {
        if (!fact.startsWith('class:')) return [{ kind: fact.replace(/:.*/u, ''), ...(fact.startsWith('lib:') ? { name: fact.slice(4) } : {}) }];
        return classesOf([fact]).flatMap(cls => [cls, ...subclassesOf(cls)]).map(cls => ({ kind: 'class', class: { name: cls.name, file: cls.module.file },
          has: key => Boolean(model.findMember(cls, key) || declaringClass(cls, key)) }));
      });
    },
    variable(declaration, classRef, s = '') {
      const type = resultFor(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration, s), classRef);
      if (type.text === 'Uint8Array' && declaration.initializer && declaration.parent.flags & ts.NodeFlags.Const
          && ownsByteBuffer(strip(declaration.initializer), s)) return { ...type, text: 'Uint8Array<ArrayBuffer>' };
      return type;
    },
    // Whether a local's `false` values lower to `null` (see falseAsNull).
    falseIsNull: (declaration, s = '') => falseAsNull.has(find(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration, s))),
    binding: (info, classRef) => resultFor(symbolSlot(info.symbol, info.declaration), classRef),
    result: (fn, classRef, s = '') => resultFor(returnSlot(fn, s), classRef),
    specializable,
    // A top-level function reading `this` that no class holds, and the receiver facts of its
    // copy `s` (see freeThis): `undefined`, `global`, `module:FILE` or values.
    freeThis,
    receiverFacts: (fn, s = '') => read(receiverSlot(fn, s)),
    receiverType: (fn, classRef, s = '') => resultFor(receiverSlot(fn, s), classRef),
    moduleOfFunction: fn => moduleOfNode(fn),
    // The copies of a top-level function that matter: one per call string, and the shared copy
    // when the function is used as a value or has no direct calls.
    copiesOf,
    // Every possible callee, when the argument list is passed directly.
    directTargets: (call, s = '') => {
      const targets = callTargets.get(nodeId(call) + s);
      if (!targets?.complete || !targets.fns.size) return;
      const callee = strip(call.expression);
      if (ts.isPropertyAccessExpression(callee) && ['call', 'apply'].includes(callee.name.text)) return;
      return [...targets.fns];
    },
    // The copy of a top-level function a call made by the copy `s` runs.
    calleeVariant: (call, s = '') => {
      const key = nodeId(call) + s;
      return callVariants.has(key) ? callVariants.get(key) : undefined;
    },
    // The class a property access reads when the property only ever holds that one
    // constructor (it is then not stored: reads name the class).
    constructorProperty,
    isConstructorProperty: (info, key) => {
      const owner = declaringClass(info, key);
      const facts = owner && !isHoisted(owner, key) ? read(propertySlot(owner, key)) : [];
      return facts.length === 1 && facts[0].startsWith('ctor:');
    },
    // `f.apply(this, arguments)` that is exactly `f(p1, ..., pn)`: the enclosing function, when
    // every call of it the program can make passes one argument per parameter (calls from the
    // typed program follow the lowered signature, whose parameters are all required).
    forwardedArguments: node => {
      const enclosing = forwardedArguments(node);
      const counts = enclosing && argumentCounts.get(enclosing);
      return counts && [...counts].every(count => count === enclosing.parameters.length) ? enclosing : undefined;
    },
    // A hoisted field holds `undefined` until a subclass assigns it.
    property: (info, key, classRef) => isHoisted(info, key) ? typeOfSlot(propertySlot(info, key), classRef, new Set(), ['undefined'])
      : resultFor(propertySlot(info, key), classRef),
    // The values written to a property (without the `undefined` of a hoisted field).
    stored: (info, key, classRef) => resultFor(propertySlot(info, key), classRef),
    declaringClass,
    isHoisted,
    // An update (`o.f++`) of a value that is a number or `undefined` (both possible).
    updatesOptionalNumber: (node, s = '') => {
      const list = updateReads.get(nodeId(node) + s) ?? [];
      return list.includes('undefined') && list.includes('number') && list.every(fact => fact === 'number' || fact === 'undefined');
    },
    convertsUpdate: (node, s = '') => {
      const list = updateReads.get(nodeId(node) + s) ?? [];
      return list.some(fact => fact !== 'number' && fact !== 'undefined')
        && list.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact));
    },
    // A local or parameter some nested function assigns.
    changedByClosure: symbol => changedByClosure(model.resolve(symbol)),
    // A hoisted `var` proved assigned before every read outside its block (see provesAssigned).
    assignedBeforeUse,
    isProvedAssigned: declaration => ts.isIdentifier(declaration.name) && assignedVars.has(checker.getSymbolAtLocation(declaration.name)),
    isDefiniteRead: (node, s = '') => definiteReads.has(nodeId(node) + s),
    // The type a definite read has: what its field stores.
    definiteReadType: (node, classRef, s = '') => {
      const read = definiteReads.get(nodeId(node) + s);
      return read && resultFor(propertySlot(read.owner, read.key), classRef);
    },
    // A read of the object a `for...in` iterates, inside its body: never null or undefined.
    isIteratedObjectRead: node => forInReads.has(nodeId(node)),
    // A read narrowed past null and undefined by an earlier member read (see dereferences).
    isDereferencedRead: (node, s = '') => dereferencedReads.has(nodeId(node) + s),
    // Whether a read may see `null` or `undefined` (in any copy).
    mayBeEmptyRead: (node, s = '') => emptyReads.has(nodeId(node) + s),
    // A dictionary read of a key an own-key test proved present (see ownKeyGuarded).
    // (Only where no value the dictionary stores is `undefined`: the read then asserts it.)
    isPresentRead: (node, s = '') => presentReads.get(nodeId(node) + s)?.every(root => !storesUndefined.has(find(makeDictionary(root)))) ?? false,
    // Whether a property access may reach a member of a package class (or its static): false
    // only when its receiver is known to be something else.
    // (A conversion of a base class's instance may run a derived class's method.)
    converts: info => [...convertedClasses].some(other => derives(info, other) || derives(other, info)),
    mayReachMember: node => {
      const facts = receivers.get(node);
      return !facts || !facts.length || facts.some(fact => /^(class|ctor):/u.test(fact));
    },
    // Whether the receiver of a property or element access may be `null` or `undefined` (in
    // some copy): JavaScript throws a TypeError there.
    mayBeEmpty: node => (receivers.get(node) ?? []).some(isEmpty),
    isVoidReturn: (node, s = '') => voidReturns.has(nodeId(node) + s),
    isVoidCall: (node, s = '') => voidCalls.has(nodeId(node) + s),
    fixedPropertyKey: (node, s = '') => fixedPropertyKeys.get(nodeId(node) + s),
    isMixedIndexKey: (node, s = '') => mixedIndexKeys.has(nodeId(node) + s),
    isNanOperand: (node, s = '') => nanOperands.has(nodeId(node) + s),
    isAlwaysTaken: (node, s = '') => alwaysTaken.has(nodeId(node) + s),
    needlessDefault: (node, s = '') => needlessDefaults.get(nodeId(node) + s) ?? false,
    nothingRead: (node, s = '') => nothingReads.get(nodeId(node) + s),
    isNullishOr: (node, s = '') => nullishOrs.has(nodeId(node) + s),
    isStoredElement: (node, s = '') => storedElements.has(nodeId(node) + s),
    instanceCopy: (node, s = '') => instanceCopies.get(nodeId(node) + s),
    scalarCopy: (node, s = '') => {
      const copy = scalarCopies.get(nodeId(node) + s);
      if (!copy) return undefined;
      const fieldsOf = cls => {
        const list = [];
        for (const key of own.get(cls)) {
          if (declaringClass(cls, key) !== cls) continue;
          const member = cls.members.get(key);
          if (member?.kind === 'method' || member?.kind === 'accessor') continue;
          const values = read(propertySlot(cls, key));
          if (!values.length || !values.some(f => PRIMITIVES.includes(f) || f === 'undefined')) continue;
          if (!values.every(f => PRIMITIVES.includes(f) || f === 'undefined' || f === 'null')) continue;
          list.push({ key, nullable: values.includes('null') });
        }
        return list;
      };
      return { ...copy, entries: copy.classes.map(cls => ({ cls, fields: fieldsOf(cls) })).filter(e => e.fields.length) };
    },
    constructorClone: (node, classRef, s = '') => {
      const clone = constructorClones.get(nodeId(node) + s);
      if (!clone) return undefined;
      return { ...clone, args: clone.args.map(id => resultFor(id, classRef)) };
    },
    narrowedOr: (node, s = '') => narrowedOrs.get(nodeId(node) + s),
    indexCopy: (node, s = '') => indexCopies.has(nodeId(node) + s) ? indexCopy(node) : undefined,
    isCopyLoop: (node, s = '') => copyLoops.has(nodeId(node) + s),
    copyLoopMayBeEmpty: (node, s = '') => copyLoops.get(nodeId(node) + s) === true,
    emptyAnd: (node, s = '') => emptyAnds.get(nodeId(node) + s),
    copyLoop,
    isUncheckedElement: (node, s = '') => uncheckedElements.has(nodeId(node) + s),
    // All possible receiver kinds for a reader method and the bounds it receives.
    readerCall(node, s, classRef) {
      const call = readerCalls.get(nodeId(node) + s);
      if (!call) return;
      const { input, receiver, key } = call;
      const bounds = call.bounds.map(facts => {
        if (!facts.length || !facts.every(f => isEmpty(f) || PRIMITIVES.includes(f))) return ['number'];
        return [...new Set(facts.map(f => textFact(f) ? 'string' : f === 'false' ? 'boolean' : f))].sort();
      });
      const element = call.search ? arrayElement(receiver, true) : undefined;
      const stringElements = element !== undefined && read(element).some(textFact);
      return { key, bounds, search: call.search, stringElements, input: resultFor(input, classRef), views: [...new Set(librariesOf(receiver))],
        empty: [...new Set(receiver.filter(isEmpty))], text: receiver.some(textFact),
        array: receiver.some(f => f.startsWith('array:')), wrapper: wrappers.get(sharedKindOf(receiver)) };
    },
    typedStore: (node, s = '') => typedStores.get(nodeId(node) + s),
    // The one typed array kind an element access reads (`Uint16Array`), or undefined.
    typedElementKind: (node, s = '') => {
      const kinds = typedElements.get(nodeId(node) + s);
      return kinds?.length === 1 ? kinds[0] : undefined;
    },
    isListArgument: (node, s = '') => listArguments.has(nodeId(node) + s),
    // The typed array kind of a list argument (`Uint8Array`), or `array`.
    listArgumentKind: (node, s = '') => listArguments.get(nodeId(node) + s),
    isNumberOperand: (node, s = '') => numberOperands.has(nodeId(node) + s),
    recordOperand(node, s, classRef) {
      const spec = recordOperands.get(nodeId(node) + s);
      if (!spec) return;
      const facts = spec.list.map(canonicalFact);
      const input = typeOfSlot(slot('mixed-field-input'), classRef, new Set(), facts);
      return { input, number: spec.number, empty: facts.filter(isEmpty), primitives: primitiveTypes(facts.filter(fact => PRIMITIVES.includes(fact))) };
    },
    primitiveOperation: (node, s) => primitiveOperations.get(nodeId(node) + s),
    viewTest: (node, s) => viewTests.get(nodeId(node) + s),
    isAbsentMethodTest: (node, s = '') => ts.isCallExpression(node) && absentMethodTests.has(nodeId(node) + s),
    isTagTest: (node, s = '') => ts.isCallExpression(node) && tagTests.has(nodeId(node) + s),
    isPureCondition: (node, s = '') => pureCondition(node) || tagTests.has(nodeId(node) + s)
      || absentMethodTests.has(nodeId(strip(node)) + s),
    assertsArgument: (node, s = '') => assertedArguments.has(nodeId(node) + s),
    // The element type of an array-like hierarchy root's index storage, or undefined.
    isStringReceiver: node => {
      const facts = receivers.get(node);
      return Boolean(facts?.length) && facts.every(fact => fact === 'string');
    },
    consumerMethods,
    consumerCopies: fn => consumerCopies.get(fn),
    tableMutated,
    tableType: (table, classRef) => resultFor(tableSlots.get(table), classRef),
    constructorAliases,
    contextualCallbacks,
    arrayElementType(node, classRef, s = '') {
      if (!ts.isIdentifier(node.expression) || node.expression.text !== 'Array' || !builtinPath(node.expression)) return;
      const id = slotOf.get('elem:' + nodeId(node) + s);
      return id === undefined ? undefined : resultFor(id, classRef);
    },
    needsExplicitUndefined(node, s = '') {
      const id = emptyResolutions.get(nodeId(node) + s);
      return id !== undefined && read(id).some(fact => fact !== 'undefined');
    },
    promiseValue(node, classRef, s = '') {
      const id = slotOf.get('fulfill:' + nodeId(node) + s);
      if (id === undefined) return;
      return read(id).length ? resultFor(id, classRef) : { text: 'never' };
    },
    methodParameters,
    methodCopies: fn => methodCopies.get(fn),
    methodCall: (node, s = '') => methodCalls.get(nodeId(node) + s),
    impossibleInstance: (node, s = '') => impossibleInstances.has(nodeId(node) + s),
    viewBuffer: (node, s = '') => viewBuffers.has(nodeId(node) + s),
    textLength: (node, s = '') => textLengths.get(nodeId(node) + s),
    mixedField(node, s, classRef) {
      const facts = mixedFields.get(nodeId(node) + s)?.map(canonicalFact);
      if (!facts) return;
      const roots = [...new Set(recordsOf(facts))];
      if (roots.length !== 1) return;
      const info = recordInfo(roots[0]);
      const field = info.fields.get(node.name.text);
      if (info.dict !== undefined || field === undefined) return;
      const input = typeOfSlot(slot('mixed-field-input'), classRef, new Set(), facts);
      const output = typeOfSlot(field, classRef, new Set(), ['undefined']);
      return { input, output, empty: facts.filter(isEmpty).sort() };
    },
    isFoldedComparison: (node, s = '') => foldedComparisons.has(nodeId(node) + s),
    // The type a read of a primitive union is narrowed to (`string`), or undefined.
    narrowedType(node, s, classRef) {
      const key = nodeId(node) + s;
      if (narrowedArrays.has(key)) {
        const facts = readFacts.get(key);
        const wrapper = wrappers.get(sharedKindOf(facts));
        if (wrapper?.array) return [classRef(wrapper), ...librariesOf(facts), ...facts.filter(isEmpty)].join(' | ');
      }
      return narrowedReads.get(key);
    },
    // Whether no code that runs calls a top-level function or uses it as a value.
    isUnreached: fn => !valueUses.has(fn) && fn.parameters.length > 0
      && ['', ...copiesOf(fn)].every(s => fn.parameters.every(parameter => !read(paramSlot(parameter, s)).length)),
    isDead: (node, s = '') => deadCode.has(nodeId(node) + s),
    referenceError: node => referenceErrors.get(node),
    failedCondition: (node, s) => failedConditions.get(nodeId(node) + s),
    missingHostGlobal,
    isAbsentBuiltin: node => absentReads.has(nodeId(node)),
    assertsIndex: (node, s = '') => assertedIndexes.has(nodeId(node) + s),
    // An element read that constant-argument evidence proves inside a constant array.
    isEvidenceInBounds: (node, s = '') => evidenceIndexes.has(nodeId(node) + s),
    holdsEmptyElements: (node, s = '') => emptyElements.has(nodeId(node) + s),
    emptyFallback: (node, s = '') => emptyFallbacks.get(nodeId(node) + s),
    isDeadEverywhere: node => {
      if (!deadStatements.has(nodeId(node))) return false;
      // Walked in none of the copies that are lowered.
      // Arity-specialized methods and module functions assigned to variables
      // also walk statements under copy suffixes, including nested callbacks.
      const fn = ts.findAncestor(node, ancestor => isFunctionNode(ancestor)
        && (methodCopies.has(ancestor) || specializable(ancestor)));
      const copies = methodCopies.has(fn) ? [...methodCopies.get(fn).values()].map(copy => copy.suffix)
        : fn ? copiesOf(fn) : [''];
      return !copies.some(suffix => walkedStatements.has(nodeId(node) + '|' + suffix));
    },
    builtinAlias,
    builtinTypeof,
    bufferFeature,
    isBuiltinDefault,
    convertsKey: (node, s = '') => convertedKeys.has(nodeId(node) + s),
    // How many arguments the functions a call of a function value may call can see: the most
    // parameters any declares (undefined when unknown, or when one reads `arguments`).
    nullableCall: (call, s = '') => nullableCalls.get(nodeId(call) + s),
    valueCallArity: (call, s = '') => {
      const refs = valueCalls.get(nodeId(call) + s);
      if (!refs?.size) return undefined;
      const list = [];
      for (const [key, { node: fn }] of refs) {
        if (callbackGroups.get(key)?.reads) return undefined;
        if (readsArguments(fn)) return undefined;
        list.push(fn);
      }
      return list.some(fn => fn.parameters.some(parameter => parameter.dotDotDotToken)) ? undefined
        : Math.max(...list.map(fn => fn.parameters.length));
    },
    // The class `x.key === value` (`==` unless strict) implies `x` is an instance of (see
    // impliedClass), or undefined.
    impliedClass: (access, value, strict, s = '') => impliedClass(access, value, strict, s),
    // The value of a literal, a module binding no function assigns, or a property of one no
    // run-time code writes: { value } (a primitive) or undefined.
    constantValue: node => constantValue(node),
    // `function isElement(node) { return node && node.nodeType === ELEMENT_NODE; }`: when its
    // test holds, the parameter holds an instance of a class narrower than its type:
    // { parameter, info } (a type predicate), or undefined.
    guardClass: (fn, s = '') => {
      if (!ts.isFunctionDeclaration(fn) || !fn.body || fn.body.statements.length !== 1) return undefined;
      const [statement] = fn.body.statements;
      if (!ts.isReturnStatement(statement) || !statement.expression) return undefined;
      for (const parameter of fn.parameters) {
        if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer) continue;
        const ref = { symbol: model.resolve(checker.getSymbolAtLocation(parameter.name)) };
        if (assigns(fn.body, ref)) continue;
        const facts = read(paramSlot(parameter, s));
        const narrowed = narrowBy(statement.expression, true, ref, facts);
        if (!narrowed.length || narrowed.some(fact => !fact.startsWith('class:'))) continue;
        const info = lowestCommonClass(classesOf(narrowed));
        const all = [...classes.values()].filter(other => classesOf(facts).some(root => chain(other).includes(root)));
        if (info && all.some(other => !chain(other).includes(info))) return { parameter, info };
      }
      return undefined;
    },
    // The local `isElement(x)` tests and the class narrower than its own it then holds an instance
    // of: { name, info }, or undefined.
    guardedArgument: (call, s = '') => {
      for (const argument of call.arguments) {
        const name = strip(argument);
        const facts = ts.isIdentifier(name) && readFacts.get(nodeId(name) + s);
        if (!facts || !facts.length || facts.some(fact => !fact.startsWith('class:') && !isEmpty(fact))) continue;
        const ref = refOf(name);
        if (!ref || !guardOf(call, ref)) continue;
        const narrowed = narrowByCall(call, true, ref, facts);
        if (!narrowed.length || narrowed.some(fact => !fact.startsWith('class:'))) continue;
        const info = lowestCommonClass(classesOf(narrowed));
        const all = [...classes.values()].filter(other => classesOf(facts).some(root => chain(other).includes(root)));
        if (info && all.some(other => !chain(other).includes(info))) return { name, info };
      }
      return undefined;
    },
    // Whether `a.indexOf(x)` searches for a null or undefined `x` that no element can be
    // (the search then finds nothing).
    searchesAbsent: (node, s = '') => {
      const search = searches.get(nodeId(node) + s);
      return Boolean(search) && read(search.element).length > 0 && !read(search.element).some(isEmpty);
    },
    arrayLikeCall: (node, s = '') => arrayLikeCalls.get(nodeId(node) + s),
    writesDictionary: (node, s = '') => dictionaryWrites.has(nodeId(node) + s),
    // A function used as a value (its shared copy runs), or one the program may import.
    usedAsValue: fn => valueUses.has(fn),
    exported: fn => exportUses.has(fn),
    // The fields of a parameter holding one plain record of function values (the callbacks of
    // `walkDOM(node, context, { enter: ..., exit: ... })`): [{ key, type }], or undefined.
    functionRecord: (parameter, classRef, s = '') => {
      const list = read(paramSlot(parameter, s));
      if (!list.length || !list.every(fact => fact.startsWith('record:'))) return undefined;
      const info = recordInfo(Number(list[0].slice(7)));
      if (info.dict !== undefined || !info.fields.size) return undefined;
      const fields = [];
      for (const [key, field] of info.fields) {
        const facts = read(field);
        if (!facts.length || !facts.every(fact => fact.startsWith('fn:') || fact === 'undefined')) return undefined;
        const type = resultFor(field, classRef);
        if (type.error) return undefined;
        fields.push({ key, type: type.text });
      }
      return fields;
    },
    indexType: (info, classRef) => indexed.has(info) ? resultFor(slot(`index:${info.order}`), classRef) : undefined,
    staticProperty: (info, key, classRef) => resultFor(staticSlot(info, key), classRef),
    // Handle classes of shared collection kinds, and the collection type each holds.
    wrappers: () => [...wrappers.values()],
    wrapperItems: (wrapper, classRef) => {
      const id = Number(wrapper.kind.slice(wrapper.array ? 6 : 7));
      if (wrapper.array) {
        const element = typeOfSlot(id, classRef);
        if (element.error) return { error: 'array element: ' + element.error };
        return { text: /[|]/u.test(element.text) ? `(${element.text})[]` : element.text + '[]' };
      }
      const value = typeOfSlot(recordInfo(id).dict, classRef);
      if (value.error) return { error: 'dictionary value: ' + value.error };
      const entry = value.text.replace(/(?: \| undefined)?$/u, ' | undefined');
      return { text: `Record<string, ${entry}>`, entry };
    },
    // The fields an error subclass declares: [{ key, type }] or { error }.
    // The `{ ... }` body of a recursive record's interface (see recursiveRecord).
    recordBody: (wrapper, classRef) => {
      recordStack.add(wrapper.root);
      try {
        return { text: recordText(recordInfo(wrapper.root), (slot, what) => {
          const result = typeOfSlot(slot, classRef);
          if (result.error) throw new SlotError(`${what}: ${result.error}`);
          return result.text;
        }) };
      } catch (error) {
        if (error instanceof SlotError) return { error: error.message };
        throw error;
      } finally {
        recordStack.delete(wrapper.root);
      }
    },
    errorFields: (wrapper, classRef) => {
      const info = recordInfo(wrapper.root);
      const fields = [];
      for (const [key, field] of info.fields) {
        if (key === 'message') continue;
        const type = typeOfSlot(field, classRef);
        if (type.error) return { error: `field ${key}: ${type.error}` };
        fields.push({ key, type: /(^|\| )undefined( \||$)/u.test(type.text) ? type.text : type.text + ' | undefined' });
      }
      return fields;
    },
    // The error subclass a `new Error(...)` allocation creates, if any.
    errorAllocation: (node, classRef, s = '') => {
      const root = errorAllocations.get(nodeId(node) + s);
      if (root === undefined) return undefined;
      const found = errorClassOf(root, classRef);
      return found.error ? found : { text: found.text };
    },
    // The handle class a collection literal creates, or a collection use goes through.
    sharedAllocation: (node, s = '') => wrappers.get(sharedKindOf(sharing.allocations.get(nodeId(node) + s)?.facts)),
    // A tag read (`Object.prototype.toString.call(x)`) or `Array.isArray(x)` of a value that may be
    // a shared array or dictionary or something else: the handle's class, and whether it is an array.
    kindTest(node, s = '') {
      const [arg] = node.arguments;
      const callee = strip(node.expression);
      const listTest = ts.isPropertyAccessExpression(callee) && callee.name.text === 'isArray' && ts.isIdentifier(callee.expression)
        && callee.expression.text === 'Array' && builtinPath(callee.expression);
      if (node.arguments.length !== 1 || node.questionDotToken || !listTest && !tagCalls.has(node)) return undefined;
      const facts = sharing.uses.get(nodeId(strip(arg)) + s);
      const kind = facts && sharedKindOf(facts);
      const wrapper = kind && wrappers.get(kind);
      if (!wrapper || facts.every(fact => canonicalFact(fact) === kind)) return undefined;
      return { wrapper, listTest, array: kind.startsWith('array:') };
    },
    sharedUse: (node, s = '') => wrappers.get(sharedKindOf(sharing.uses.get(nodeId(strip(node)) + s))),
    flattenInput(node, s, classRef) {
      const input = flattenInputs.get(nodeId(node) + s);
      if (!input) return;
      const { element, out } = input;
      const facts = read(element);
      const arrays = facts.filter(f => f.startsWith('array:'));
      const row = wrappers.get(sharedKindOf(arrays));
      return { item: resultFor(element, classRef), result: resultFor(out, classRef),
        row, array: arrays.length > 0, scalar: arrays.length !== facts.length };
    },
    concatInput(node, s, classRef) {
      const element = concatInputs.get(nodeId(node) + s);
      if (element === undefined) return;
      const facts = read(element);
      const views = [...new Set(librariesOf(facts))].sort();
      const wrapper = wrappers.get(sharedKindOf(sharing.uses.get(nodeId(strip(node.arguments[0])) + s)));
      const bytesOnly = facts.length === views.length;
      if (!views.length || bytesOnly && (!wrapper || node.arguments.length !== 2)
          || !views.every(v => v === 'Buffer' || v === 'Uint8Array')
          || !facts.every(f => f.startsWith('lib:') || f.startsWith('array:') || isEmpty(f) || textFact(f)
            || f === 'number' || f === 'boolean' || f === 'false')) return;
      return { item: resultFor(element, classRef), bytesOnly, length: node.arguments.length === 2, views, wrapper: wrapper && classRef(wrapper),
        empty: facts.filter(isEmpty), text: facts.some(textFact), array: facts.some(f => f.startsWith('array:')),
        number: facts.includes('number'), boolean: facts.includes('boolean') || facts.includes('false') };
    },
    // The name of the method `Base.prototype.m.call(this, ...)` calls as `super.m(...)`.
    inheritedCall: node => inheritedCall(node) && strip(strip(node.expression).expression).name.text,
    copyInput(node, s, classRef) {
      const { facts, typed, set, codes, missing } = copyInputs.get(nodeId(node) + s) ?? {};
      if (!facts?.length) return;
      const empty = facts.filter(isEmpty).sort();
      const text = facts.some(textFact);
      const views = [...new Set(librariesOf(facts))].sort();
      const arrays = facts.filter(fact => fact.startsWith('array:'));
      const number = typed && facts.includes('number');
      const boolean = typed && facts.some(fact => fact === 'boolean' || fact === 'false');
      if (!facts.every(fact => textFact(fact) || isEmpty(fact) || fact.startsWith('array:')
          || typed && PRIMITIVES.includes(fact)
          || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) return;
      const elements = arrays.flatMap(fact => read(Number(fact.slice(6))));
      if (!elements.every(item => PRIMITIVES.includes(item) || isEmpty(item))) return;
      const convert = elements.some(item => item !== 'number');
      if (!empty.length && !convert && node.arguments.length === 1 && !(typed && (text || boolean))
          && views.length + Number(text) + Number(!!arrays.length) + Number(!!number) < 2) return;
      const wrapper = wrappers.get(sharedKindOf(facts));
      const item = !wrapper && arrays.length && resultFor(Number(arrays[0].slice(6)), classRef);
      if (item?.error) return;
      const array = arrays.length ? wrapper ? classRef(wrapper) : 'Array<' + item.text + '>' : undefined;
      return { typed, set, codes, empty, text, number, boolean, views, array, convert, shared: !!wrapper, missing,
        passTarget: set && node.arguments.length === 2 && ts.isIdentifier(strip(node.expression).expression),
        offset: set && empty.length > 0 && node.arguments.length === 2, encoding: !typed && node.arguments.length === 2 };
    },
    blobParts(node, s, classRef) {
      const parts = blobCalls.get(nodeId(node) + s);
      if (!parts?.length || !parts.some(facts => facts.some(f => f.startsWith('array:') || isEmpty(f)
          || PRIMITIVES.includes(f) && !textFact(f)) || facts.some(textFact) && librariesOf(facts).length)) return;
      if (parts.some(facts => !facts.length || !facts.every(f => f.startsWith('array:') || isEmpty(f) || PRIMITIVES.includes(f)
          || ['lib:Buffer', 'lib:Uint8Array', 'lib:Blob', 'lib:ArrayBuffer'].includes(f)))) return;
      return parts.map(facts => ({
        type: typeOfSlot(slot('blob-part'), classRef, new Set(), facts),
        empty: [...new Set(facts.filter(isEmpty))],
        primitives: primitiveTypes(facts.filter(f => PRIMITIVES.includes(f))),
        views: [...new Set(librariesOf(facts))].sort(),
        array: facts.some(f => f.startsWith('array:')),
        shared: !!wrappers.get(sharedKindOf(facts)),
      }));
    },
    mixedArrayAccess(node, s, classRef, assignment) {
      if (assignment) {
        const rhs = assignmentFacts.get(nodeId(assignment) + s);
        if (!rhs?.length || !rhs.every(fact => fact === 'number')) return;
      }
      const facts = sharing.uses.get(nodeId(strip(node.expression)) + s);
      // (An element of one of several typed array kinds, a Buffer among them.)
      const mixed = !facts && (assignment ? viewStores : viewReads).get(nodeId(node) + s);
      if (mixed) {
        return { views: [...new Set(librariesOf(mixed))].sort(), text: false, indexed: true, empty: [...new Set(mixed.filter(isEmpty))].sort(),
          ...!assignment && { result: 'number | undefined' } };
      }
      if (!facts) return;
      const wrapper = wrappers.get(sharedKindOf(facts));
      const array = facts.find(fact => fact.startsWith('array:'));
      if (!array) return;
      const kind = canonicalFact(array);
      const indexed = ts.isElementAccessExpression(node);
      const views = [...new Set(librariesOf(facts))].sort();
      const text = facts.some(textFact);
      // (TypeScript reads an element that may be null as one that may be missing too: `!` would
      // drop both.)
      const missing = ts.isElementAccessExpression(strip(node.expression)) && facts.includes('null') ? ['undefined'] : [];
      const empty = [...new Set([...facts.filter(isEmpty), ...missing])].sort();
      if (!views.length && !text) return;
      if (!facts.every(fact => canonicalFact(fact) === kind || textFact(fact) || isEmpty(fact)
          || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) return;
      const element = Number(kind.slice(6));
      const elements = indexed ? read(element) : [];
      if (!elements.every(fact => PRIMITIVES.includes(fact) || isEmpty(fact)
          || fact.startsWith('lib:') && INDEXED_LIBRARIES.has(fact.slice(4)))) return;
      // A typed view contributes numbers even when the ordinary array only
      // contains other views. The string receiver contributes code units.
      const alternatives = ['undefined', ...(views.length ? ['number'] : []), ...(text ? ['string'] : [])];
      const result = indexed && !assignment && typeOfSlot(element, classRef, new Set(), alternatives);
      if (result?.error) return;
      const item = wrapper ? undefined : resultFor(element, classRef);
      if (item?.error) return;
      return { array: wrapper ? classRef(wrapper) : 'Array<' + item.text + '>', shared: !!wrapper,
        views, text, indexed, empty, byteLength: !indexed && node.name.text === 'byteLength', result: result?.text };
    },
    // Whether an `Object.create(proto)` call's argument may be `undefined` (a TypeError).
    createsFromUndefined: (node, s = '') => createsFromUndefined.has(nodeId(node) + s),
    ownProperties: info => [...own.get(info)].filter(key => declaringClass(info, key) === info
      && info.members.get(key)?.kind !== 'accessor' && info.members.get(key)?.kind !== 'method'),
    definitelyAssigned,
    walked,
    hasAny,
  };
}

// Coverage over every binding, parameter, property and result in the package: which the
// checker types without `any`, which inference resolves, and why the rest fail.
export function coverage(model, types) {
  const { checker } = model;
  // `any`: slots the checker leaves `any`; `typed`: slots it types. Each is resolved by
  // inference or fails with a kind.
  const counts = { total: 0, any: 0, anyResolved: 0, typed: 0, typedResolved: 0 };
  const kinds = { any: new Map(), typed: new Map() };
  const classRef = info => info.name;
  function count(node, checkerType, result) {
    counts.total++;
    const group = !checkerType || types.hasAny(checkerType) || checkerType.flags & ts.TypeFlags.Unknown ? 'any' : 'typed';
    counts[group]++;
    if (!result.error) counts[group + 'Resolved']++;
    else kinds[group].set(result.error, (kinds[group].get(result.error) ?? 0) + 1);
  }
  const functions = new Set();
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (isFunctionNode(node) && node.body) functions.add(node);
      ts.forEachChild(node, visit);
    })(module.source);
  }
  // A slot of a specialized function resolves when every copy that matters resolves it.
  const topLevel = fn => {
    let outer = fn;
    for (let node = fn; node; node = node.parent) if (isFunctionNode(node)) outer = node;
    return types.specializable(outer) ? outer : undefined;
  };
  const allCopies = (fn, resolve) => {
    const outer = topLevel(fn);
    const results = (outer ? types.copiesOf(outer) : ['']).map(resolve);
    return results.find(result => result.error) ?? results[0];
  };
  for (const fn of functions) {
    for (const parameter of fn.parameters) {
      if (!ts.isIdentifier(parameter.name)) continue;
      count(parameter, checker.getTypeAtLocation(parameter), allCopies(fn, s => types.parameter(parameter, classRef, s)));
    }
    const signature = checker.getSignatureFromDeclaration(fn);
    const isCtor = [...model.classes.values()].some(info => info.decl === fn);
    if (!isCtor) count(fn, signature && checker.getReturnTypeOfSignature(signature), allCopies(fn, s => types.result(fn, classRef, s)));
    (function visit(node) {
      if (node !== fn && isFunctionNode(node)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        count(node, checker.getTypeAtLocation(node.name), allCopies(fn, s => types.variable(node, classRef, s)));
      }
      ts.forEachChild(node, visit);
    })(fn.body);
  }
  for (const info of model.classes.values()) {
    for (const key of types.ownProperties(info)) {
      const symbol = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(info.recordOrigin ?? info.symbol), key);
      count(info.decl, symbol && checker.getTypeOfSymbol(symbol), types.property(info, key, classRef));
    }
  }
  const sorted = map => Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  return { ...counts, anyFailures: sorted(kinds.any), typedFailures: sorted(kinds.typed) };
}
