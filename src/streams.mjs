// WHATWG streams the program constructs (`new ReadableStream(...)`, `WritableStream`,
// `TransformStream`, `DecompressionStream`).
//
// The program is compiled with a streams runtime written in TypeScript next to it
// (src/streams-runtime.ts), which follows Node.js's implementation promise for promise, so the
// job ordering is Node.js's. This pass adds the runtime to one module that uses streams (one
// importing no other such module; the others import the runtime's classes from it) and renames
// the standard library's stream types and constructors to the runtime's classes. The underlying
// source, sink or transformer written in a constructor call becomes the runtime's canonical
// shape: each callback is marked synchronous or asynchronous (`startSync`, `pullAsync`, ...) by
// its return type, since Node.js resolves a promise with a callback's result, which takes two
// more jobs when the result is a promise. One built elsewhere (a class instance, a variable, a
// function's result) goes through a generated function giving the same shape by its type, whose
// callbacks call its methods (so `this` is the object, as in Node.js).
//
// Fails at conversion: byte streams and BYOB readers, sources of the standard library's types
// (`UnderlyingDefaultSource`, which do not say which callbacks return promises), callbacks of
// object literals that use `this`, ReadableStream.from of iterables other than async
// generators, arrays, strings, Sets, Maps and sync generators, transferring streams,
// `CompressionStream`, and a program that also reads fetch bodies as streams (`response.body`
// is the host's own stream).
import { readFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';

const K = ts.SyntaxKind;
const RUNTIME = readFileSync(new URL('./streams-runtime.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '');

// The standard library's names and the runtime's.
const NAMES = new Map([
  ['ReadableStream', '__TsrReadableStream'],
  ['ReadableStreamDefaultReader', '__TsrReadableStreamDefaultReader'],
  ['ReadableStreamDefaultController', '__TsrReadableStreamDefaultController'],
  ['ReadableStreamReadResult', '__TsrReadResult'],
  ['WritableStream', '__TsrWritableStream'],
  ['WritableStreamDefaultWriter', '__TsrWritableStreamDefaultWriter'],
  ['WritableStreamDefaultController', '__TsrWritableStreamDefaultController'],
  ['TransformStream', '__TsrTransformStream'],
  ['TransformStreamDefaultController', '__TsrTransformStreamDefaultController'],
  ['QueuingStrategy', '__TsrQueuingStrategy'],
  ['StreamPipeOptions', '__TsrPipeOptions'],
  ['ReadableWritablePair', '__TsrReadableWritablePair'],
  ['DecompressionStream', '__TsrDecompressionStream'],
]);
// Stream types the runtime does not have.
const UNSUPPORTED = new Map([
  ['ReadableStreamBYOBReader', 'BYOB readers are unsupported'],
  ['ReadableStreamBYOBRequest', 'byte streams are unsupported'],
  ['ReadableByteStreamController', 'byte streams are unsupported'],
  ['UnderlyingSource', 'the standard library\'s UnderlyingSource type does not say which callbacks return promises; give the source its own type (a class or an object type) or write it in the ReadableStream constructor call'],
  ['UnderlyingDefaultSource', 'the standard library\'s UnderlyingDefaultSource type does not say which callbacks return promises; give the source its own type (a class or an object type) or write it in the ReadableStream constructor call'],
  ['UnderlyingByteSource', 'byte streams are unsupported'],
  ['UnderlyingSink', 'the standard library\'s UnderlyingSink type does not say which callbacks return promises; give the sink its own type (a class or an object type) or write it in the WritableStream constructor call'],
  ['Transformer', 'the standard library\'s Transformer type does not say which callbacks return promises; give the transformer its own type (a class or an object type) or write it in the TransformStream constructor call'],
  ['CompressionStream', 'CompressionStream is unsupported: Node.js compresses with its own zlib build, whose output no Rust crate reproduces (see the Compression section of docs/language/host-apis.md)'],
]);
// The members the runtime provides, by the standard library interface.
const MEMBERS = {
  ReadableStream: ['locked', 'cancel', 'getReader', 'pipeThrough', 'pipeTo', 'tee', 'values'],
  ReadableStreamDefaultReader: ['read', 'releaseLock', 'closed', 'cancel'],
  ReadableStreamDefaultController: ['desiredSize', 'close', 'enqueue', 'error'],
  WritableStream: ['locked', 'abort', 'close', 'getWriter'],
  WritableStreamDefaultWriter: ['closed', 'desiredSize', 'ready', 'abort', 'close', 'releaseLock', 'write'],
  WritableStreamDefaultController: ['error', 'signal'],
  TransformStream: ['readable', 'writable'],
  TransformStreamDefaultController: ['desiredSize', 'enqueue', 'error', 'terminate'],
  DecompressionStream: ['readable', 'writable'],
};
// The callbacks of each kind of underlying object.
const CALLBACKS = {
  ReadableStream: ['start', 'pull', 'cancel'],
  WritableStream: ['start', 'write', 'close', 'abort'],
  TransformStream: ['start', 'transform', 'flush', 'cancel'],
};
// The parameters of each callback.
const ARITY = { start: 1, pull: 1, cancel: 1, write: 2, close: 0, abort: 1, transform: 2, flush: 1 };
const KINDS = { ReadableStream: 'underlying source', WritableStream: 'underlying sink', TransformStream: 'transformer' };
const DECOMPRESSION_FORMATS = new Map([['deflate', 0], ['deflate-raw', 1], ['gzip', 2]]);

export function hasStreams(text) {
  return /\b(?:ReadableStream|WritableStream|TransformStream|DecompressionStream|CompressionStream)\b/u.test(text);
}

// Whether `symbol` is the standard library's (or Node.js's declarations of the same globals).
function libraryOnly(program, symbol) {
  const declarations = symbol?.declarations;
  if (!declarations?.length) return false;
  return declarations.every(decl => {
    const file = decl.getSourceFile();
    return program.isSourceFileDefaultLibrary(file) || /[\\/]@types[\\/]node[\\/]/u.test(file.fileName)
      || /[\\/]src[\\/]host-[a-z]+\.d\.ts$/u.test(file.fileName);
  });
}

export function lowerStreams({ program, checker, files, fail, edits }) {
  const libraryName = node => {
    if (!ts.isIdentifier(node) || !(NAMES.has(node.text) || UNSUPPORTED.has(node.text)
        || node.text === 'CountQueuingStrategy' || node.text === 'ByteLengthQueuingStrategy')) return undefined;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return libraryOnly(program, symbol) ? node.text : undefined;
  };
  // The library interface of a value's type, if it is a stream type.
  const interfaceOf = type => {
    const symbol = type?.getNonNullableType?.().symbol ?? type?.symbol;
    return symbol && MEMBERS[symbol.name] && libraryOnly(program, symbol) ? symbol.name : undefined;
  };
  const typeText = (type, node) => checker.typeToString(type, node,
    ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
  // A type's text with the standard library's stream names replaced by the runtime's.
  const runtimeText = text => text.replace(new RegExp(`(?<![\\w$.])(${[...NAMES.keys()].join('|')})(?![\\w$])`, 'gu'),
    name => NAMES.get(name));
  const involvesTypeParameter = (type, seen = new Set()) => {
    if (seen.has(type)) return false;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) return true;
    if (type.isUnion() || type.isIntersection()) return type.types.some(part => involvesTypeParameter(part, seen));
    return Boolean(type.objectFlags & ts.ObjectFlags.Reference) && checker.getTypeArguments(type).some(arg => involvesTypeParameter(arg, seen));
  };
  // The standard library interface a value's type is (`UnderlyingDefaultSource`), if it is one.
  const libraryType = type => {
    const symbol = type.aliasSymbol ?? type.symbol;
    return symbol && /^(Underlying\w*(Source|Sink)|Transformer|QueuingStrategy)$/u.test(symbol.name) && libraryOnly(program, symbol)
      ? symbol.name : undefined;
  };
  // Whether ReadableStream.from takes an iterable: an async generator, or an array, a string, a
  // Set, a Map or a sync generator, which Node.js wraps in an async generator returning
  // `yield* iterable` (createAsyncFromSyncIterator in lib/internal/webstreams/util.js). Their
  // iterators are made without running program code, so making the wrapper's iterator on its
  // first pull rather than at once (as Node.js does) cannot be seen.
  const iterableKind = type => {
    if (type.flags & ts.TypeFlags.StringLike) return 'sync';
    if (type.isUnion()) return undefined;
    if (checker.isArrayType(type) || checker.isTupleType(type)) return 'sync';
    const symbol = type.aliasSymbol ?? type.symbol;
    if (!symbol || !libraryOnly(program, symbol)) return undefined;
    if (symbol.name === 'AsyncGenerator') return 'async';
    return ['Generator', 'Set', 'ReadonlySet', 'Map', 'ReadonlyMap'].includes(symbol.name) ? 'sync' : undefined;
  };
  // Synchronous or returning a promise, by a callback's return type.
  const modeOf = (type, node, name) => {
    const parts = type.isUnion() ? type.types : [type];
    if (parts.every(part => checker.getPromisedTypeOfPromise(part) || part.symbol?.name === 'PromiseLike')) return 'Async';
    if (parts.some(part => checker.getPromisedTypeOfPromise(part))) {
      fail(node, `the ${name} callback must always return a promise or never return one`);
    }
    return 'Sync';
  };
  const anyIn = (type, seen = new Set()) => {
    if (seen.has(type)) return false;
    seen.add(type);
    if (type.flags & ts.TypeFlags.Any) return true;
    if (type.isUnion() || type.isIntersection()) return type.types.some(part => anyIn(part, seen));
    return Boolean(type.objectFlags & ts.ObjectFlags.Reference) && checker.getTypeArguments(type).some(arg => anyIn(arg, seen));
  };

  // First the uses: does the program construct streams at all?
  const users = new Set();
  let constructs = false;
  let bodies;
  for (const file of files) {
    if (!hasStreams(file.text) && !/\.body\b/u.test(file.text)) continue;
    (function visit(node) {
      if (ts.isIdentifier(node) && libraryName(node)) users.add(file);
      if ((ts.isNewExpression(node) && libraryName(node.expression))
          || (ts.isPropertyAccessExpression(node) && libraryName(node.expression) === 'ReadableStream' && node.name.text === 'from')) {
        constructs = true;
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'body') {
        const owner = checker.getTypeAtLocation(node.expression)?.getNonNullableType().symbol;
        if (owner && (owner.name === 'Response' || owner.name === 'Request') && libraryOnly(program, owner)) bodies ??= node;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!constructs) return false;
  // A module that only reads members of streams made elsewhere (`stream.pipeThrough(...)`) is
  // rewritten too.
  for (const file of files) {
    if (users.has(file) || file.isDeclarationFile) continue;
    (function visit(node) {
      if (users.has(file)) return;
      if (ts.isPropertyAccessExpression(node) && interfaceOf(checker.getTypeAtLocation(node.expression))) users.add(file);
      ts.forEachChild(node, visit);
    })(file);
  }
  if (bodies) fail(bodies, 'a program that constructs streams cannot also read a fetch body as a stream (response.body is the host\'s own stream)');
  // The runtime goes into one module the others import it from: one that imports no other
  // module using streams (directly or not), so the runtime is evaluated before any of them.
  const dependencies = new Map();
  const imported = file => {
    if (!dependencies.has(file)) {
      const found = new Set();
      dependencies.set(file, found);
      for (const statement of file.statements) {
        const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && !statement.isTypeOnly
          ? statement.moduleSpecifier : undefined;
        const target = specifier && checker.getSymbolAtLocation(specifier)?.valueDeclaration;
        if (target && ts.isSourceFile(target) && !target.isDeclarationFile) found.add(target);
      }
    }
    return dependencies.get(file);
  };
  const reaches = (from, to) => {
    const seen = new Set();
    const stack = [...imported(from)];
    while (stack.length) {
      const next = stack.pop();
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...imported(next));
    }
    return false;
  };
  const home = [...users].find(file => ![...users].some(other => other !== file && reaches(file, other)));
  if (!home) {
    const [, second] = users;
    fail(second, 'streams used in modules that import one another in a cycle are unsupported; keep the code that uses streams out of the cycle');
  }
  const runtimeNames = new Set([...RUNTIME.matchAll(/^(?:class|interface|type|function) (__[Tt]sr\w+)/gmu)].map(match => match[1]));
  const exported = new Set();
  for (const file of users) lowerFile(file);
  let runtime = RUNTIME;
  for (const name of exported) runtime = runtime.replace(new RegExp(`^((?:class|interface|type|function) ${name}\\b)`, 'mu'), 'export $1');
  const homeList = edits.get(home);
  homeList.push({ start: afterImports(home), end: afterImports(home), text: runtime + '\n', order: -1 });
  return true;

  function lowerFile(file) {
  const list = edits.get(file);
  const start = list.length;
  const replace = (node, text) => list.push({ start: node.getStart(file), end: node.end, text });
  const insert = (at, text, order = 0) => list.push({ start: at, end: at, text, order });
  let discarded = 0;

  let adapters = 0;
  const helpers = [];
  // An underlying source, sink or transformer: its callbacks in the canonical shape. One written
  // as an object literal in the call is rewritten in place; another (a variable, a class
  // instance, a function's result) is passed through a generated function whose callbacks call
  // its methods, so `this` is the object, as in Node.js.
  const callbacks = (kind, literal, inject, types) => {
    if (!literal || !ts.isObjectLiteralExpression(literal)) return adapted(kind, literal, inject, types);
    const names = CALLBACKS[kind];
    const seen = new Set();
    for (const prop of literal.properties) {
      const name = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
      if (name === 'type' && kind === 'ReadableStream') fail(prop, 'byte streams (type: \'bytes\') are unsupported');
      if (!name || !names.includes(name) || ts.isSpreadAssignment(prop) || ts.isGetAccessor(prop) || ts.isSetAccessor(prop)) {
        fail(prop, `${kind} ${KINDS[kind]} members other than ${names.join(', ')} are unsupported`);
      }
      seen.add(name);
      let fn = prop;
      if (ts.isPropertyAssignment(prop)) fn = prop.initializer;
      if (ts.isMethodDeclaration(prop) && prop.asteriskToken) fail(prop, `a generator ${name} callback is unsupported`);
      let usesThis;
      (function visit(node) {
        if (node.kind === K.ThisKeyword || ts.isIdentifier(node) && node.text === 'arguments') usesThis = node;
        if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isClassLike(node)
            && !(ts.isMethodDeclaration(node) && node !== prop)) ts.forEachChild(node, visit);
      })(ts.isMethodDeclaration(prop) ? prop.body ?? prop : ts.isFunctionExpression(fn) ? fn.body : fn);
      if (usesThis) {
        fail(usesThis, `the ${name} callback of a ${KINDS[kind]} written as an object literal cannot use ${usesThis.getText(file)} (compiled object literals have no this); make the ${KINDS[kind]} an instance of a class, whose methods are called on it`);
      }
      // Synchronous or returning a promise, by its return type.
      const type = ts.isMethodDeclaration(prop)
        ? checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(prop))
        : (() => {
            const signatures = checker.getTypeAtLocation(ts.isShorthandPropertyAssignment(prop) ? prop.name : fn).getCallSignatures();
            if (signatures.length !== 1) fail(prop, `the ${name} callback must be a function`);
            return checker.getReturnTypeOfSignature(signatures[0]);
          })();
      const mode = modeOf(type, prop, name);
      // The runtime's function type has every parameter: a function written with fewer takes
      // unused ones.
      const arity = ARITY[name];
      const extra = count => Array.from({ length: arity - count }, (_, index) => `__tsr_unused${count + index}`);
      const pad = fn => {
        const { parameters } = fn;
        if (parameters.length >= arity) return;
        if (parameters.some(param => param.dotDotDotToken)) return;
        const names = extra(parameters.length);
        const parenthesized = fn.getChildren(file).some(child => child.kind === K.OpenParenToken);
        if (!parenthesized) {
          list.push({ start: parameters[0].getStart(file), end: parameters[0].getStart(file), text: '(' });
          insert(parameters.end, `, ${names.join(', ')})`);
        } else insert(parameters.end, (parameters.length ? ', ' : '') + names.join(', '));
      };
      if (ts.isMethodDeclaration(prop)) {
        const async = prop.modifiers?.find(modifier => modifier.kind === K.AsyncKeyword);
        if (async) list.push({ start: async.getStart(file), end: prop.name.getStart(file), text: '' });
        replace(prop.name, `${name}${mode}: ${async ? 'async ' : ''}`);
        pad(prop);
        insert(prop.body.getStart(file), '=> ');
      } else if (ts.isShorthandPropertyAssignment(prop) || ts.isIdentifier(fn) || ts.isPropertyAccessExpression(fn)) {
        // A function named here: called with the arguments it declares.
        const signature = checker.getTypeAtLocation(ts.isShorthandPropertyAssignment(prop) ? prop.name : fn).getCallSignatures()[0];
        const count = Math.min(signature.parameters.length, arity);
        const args = Array.from({ length: arity }, (_, index) => `__tsr_argument${index}`);
        const target = ts.isShorthandPropertyAssignment(prop) ? name : fn.getText(file);
        if (ts.isPropertyAccessExpression(fn)) fail(fn, `write the ${name} callback as a function or a name`);
        if (ts.isShorthandPropertyAssignment(prop)) replace(prop.name, `${name}${mode}: (${args.join(', ')}) => ${target}(${args.slice(0, count).join(', ')})`);
        else {
          replace(prop.name, `${name}${mode}`);
          list.push({ start: fn.getStart(file), end: fn.getStart(file), text: `(${args.join(', ')}) => ` });
          insert(fn.end, `(${args.slice(0, count).join(', ')})`);
        }
      } else if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        if (ts.isFunctionExpression(fn) && fn.name) fail(fn, `the ${name} callback cannot be a named function expression`);
        replace(prop.name, `${name}${mode}`);
        pad(fn);
      } else {
        fail(fn, `write the ${name} callback as a method, a function or a name`);
      }
    }
    if (inject && !seen.has('transform')) {
      const at = literal.properties.length ? literal.properties[literal.properties.length - 1].end : literal.getStart(file) + 1;
      insert(at, `${literal.properties.length ? ',' : ''} transformSync: (chunk, controller) => controller.enqueue(chunk)`);
    }
  };

  // A source, sink or transformer not written in the call: its type's callbacks.
  const adapted = (kind, node, inject, types) => {
    const type = checker.getTypeAtLocation(node);
    if (type.flags & ts.TypeFlags.Undefined) return;
    if (type.isUnion() || !(type.flags & ts.TypeFlags.Object) || involvesTypeParameter(type)) {
      fail(node, `the ${KINDS[kind]} of a ${kind} must be an object literal, or an object of one class or object type (not a union or a type parameter)`);
    }
    const sourceType = libraryType(type);
    if (sourceType) {
      fail(node, `the ${KINDS[kind]} of a ${kind} has the standard library's type ${sourceType}, whose callbacks may or may not return promises; give it its own type (a class or an object type) or write it in the call`);
    }
    if (kind === 'ReadableStream' && checker.getPropertyOfType(type, 'type')) fail(node, 'byte streams (type: \'bytes\') are unsupported');
    const members = [];
    const reads = [];
    for (const name of CALLBACKS[kind]) {
      const prop = checker.getPropertyOfType(type, name);
      if (!prop) continue;
      if (prop.flags & ts.SymbolFlags.Optional) {
        fail(node, `the ${name} callback of a ${KINDS[kind]} not written in the call must not be optional`);
      }
      if (prop.flags & ts.SymbolFlags.GetAccessor) fail(node, `the ${name} callback of a ${KINDS[kind]} cannot be a getter`);
      const signatures = checker.getTypeOfSymbolAtLocation(prop, node).getCallSignatures();
      if (signatures.length !== 1) fail(node, `the ${name} member of a ${KINDS[kind]} must be a function of one signature`);
      const [signature] = signatures;
      const mode = modeOf(checker.getReturnTypeOfSignature(signature), node, name);
      const arity = ARITY[name];
      const declared = signature.getParameters();
      if (declared.slice(arity).some(param => {
        const declaration = param.valueDeclaration;
        return !declaration || !ts.isParameter(declaration) || !(declaration.questionToken || declaration.initializer || declaration.dotDotDotToken);
      })) fail(node, `the ${name} callback takes at most ${arity} arguments`);
      const params = Array.from({ length: arity }, (_, index) => `__tsr_argument${index}`);
      // A method is called on the object (its `this`); a function-valued property is read once,
      // when the stream is constructed, as Node.js reads each callback.
      const method = prop.declarations?.length && prop.declarations.every(declaration => ts.isMethodDeclaration(declaration)
        && ts.isClassLike(declaration.parent));
      if (!method) reads.push(`const ${name} = source.${name};`);
      const call = `${method ? 'source.' : ''}${name}(${params.slice(0, Math.min(declared.length, arity)).join(', ')})`;
      members.push(`${name}${mode}: (${params.join(', ')}) => ${mode === 'Async' ? call : `{ ${call}; }`}`);
    }
    if (inject && !checker.getPropertyOfType(type, 'transform')) members.push('transformSync: (chunk, controller) => controller.enqueue(chunk)');
    const result = { ReadableStream: '__TsrUnderlyingSource', WritableStream: '__TsrUnderlyingSink', TransformStream: '__TsrTransformer' }[kind];
    const helper = `__tsr_stream_callbacks${adapters++}`;
    helpers.push(`function ${helper}(source: ${runtimeText(typeText(type, node))}): ${result}<${types.join(', ')}> {
  ${reads.map(read => read + '\n  ').join('')}return { ${members.join(', ')} };
}`);
    insert(node.getStart(file), `${helper}(`);
    insert(node.end, ')', 1);
  };

  // A queuing strategy: an object literal, or `new CountQueuingStrategy(...)` written in place.
  const strategy = (node, chunk) => {
    if (!node) return;
    if (ts.isNewExpression(node) && ['CountQueuingStrategy', 'ByteLengthQueuingStrategy'].includes(libraryName(node.expression))) {
      const [init] = node.arguments ?? [];
      if (!init || !ts.isObjectLiteralExpression(init) || init.properties.length !== 1
          || !ts.isPropertyAssignment(init.properties[0]) || init.properties[0].name.getText(file) !== 'highWaterMark') {
        fail(node, `${node.expression.text} takes an object literal with highWaterMark only`);
      }
      const value = init.properties[0].initializer;
      list.push({ start: node.getStart(file), end: value.getStart(file), text: '{ highWaterMark: +(' });
      const size = node.expression.text === 'ByteLengthQueuingStrategy' ? `, size: (chunk: ${chunk}) => chunk.byteLength` : '';
      list.push({ start: value.end, end: node.end, text: `)${size} }` });
      return;
    }
    if (!ts.isObjectLiteralExpression(node)) {
      // Another object with highWaterMark and size only (its type names the runtime's).
      const type = checker.getTypeAtLocation(node);
      if (type.flags & ts.TypeFlags.Undefined) return;
      if (type.isUnion() || !(type.flags & ts.TypeFlags.Object) || involvesTypeParameter(type)
          || type.getProperties().some(prop => !['highWaterMark', 'size'].includes(prop.name))
          || type.getProperties().some(prop => prop.flags & ts.SymbolFlags.GetAccessor)) {
        fail(node, 'a queuing strategy must be an object literal written in the call, or an object with highWaterMark and size only');
      }
      return;
    }
    for (const prop of node.properties) {
      const name = prop.name?.getText(file);
      if (name !== 'highWaterMark' && name !== 'size') fail(prop, 'a queuing strategy has highWaterMark and size only');
    }
  };

  const pipeOptions = node => {
    if (!node) return;
    if (!ts.isObjectLiteralExpression(node)) fail(node, 'pipe options must be an object literal written in the call');
    for (const prop of node.properties) {
      const name = prop.name?.getText(file);
      if (!['preventClose', 'preventAbort', 'preventCancel', 'signal'].includes(name)) fail(prop, `the pipe option ${name ?? '...'} is unsupported`);
    }
  };

  // The type arguments of a constructed stream, as written or inferred.
  // An `any` chunk type is taken from how the callbacks written in the call use it: the type of
  // what they enqueue (a readable stream's or a transform's output), or of the chunk parameter
  // they declare (a sink's or a transform's input).
  const typeArguments = (node, count) => {
    const type = checker.getTypeAtLocation(node);
    const args = checker.getTypeArguments(type).slice(0, count);
    const name = node.expression.getText(file);
    const unsupported = () => fail(node, `give ${name} its chunk type (new ${name}<T>(...)); a stream of any is unsupported unless the callbacks written in the call show it`);
    if (args.length !== count) unsupported();
    return args.map((arg, index) => {
      if (!anyIn(arg)) return typeText(arg, node);
      const literal = node.arguments?.[0];
      if (!literal || !ts.isObjectLiteralExpression(literal)) unsupported();
      const output = name === 'ReadableStream' || name === 'TransformStream' && index === 1;
      const found = output ? enqueued(literal) : declaredChunk(literal, name === 'WritableStream' ? 'write' : 'transform');
      if (!found || anyIn(found) || involvesTypeParameter(found)) unsupported();
      return typeText(found, node);
    });
  };
  // The one (widened) type of the chunks the callbacks of `literal` enqueue.
  const enqueued = literal => {
    const types = new Set();
    (function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'enqueue'
          && ['ReadableStreamDefaultController', 'TransformStreamDefaultController'].includes(interfaceOf(checker.getTypeAtLocation(node.expression.expression)))
          && node.arguments.length === 1) {
        types.add(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(node.arguments[0])));
      }
      ts.forEachChild(node, visit);
    })(literal);
    return types.size === 1 ? [...types][0] : undefined;
  };
  // The declared type of the chunk parameter of the `name` callback of `literal`.
  const declaredChunk = (literal, name) => {
    const prop = literal.properties.find(item => item.name?.getText(file) === name);
    const fn = prop && (ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) ? prop.initializer : undefined);
    const parameter = fn && (ts.isMethodDeclaration(fn) || ts.isFunctionLike(fn)) ? fn.parameters?.[0] : undefined;
    return parameter?.type ? checker.getTypeFromTypeNode(parameter.type) : undefined;
  };

  (function visit(node) {
    if (ts.isIdentifier(node)) {
      const name = libraryName(node);
      // `class Source implements UnderlyingDefaultSource<T>`: the class's own type is what counts.
      const heritage = node.parent;
      if (['UnderlyingSource', 'UnderlyingDefaultSource', 'UnderlyingSink', 'Transformer'].includes(name)
          && ts.isExpressionWithTypeArguments(heritage) && heritage.expression === node && ts.isHeritageClause(heritage.parent)
          && heritage.parent.token === K.ImplementsKeyword) {
        const clause = heritage.parent;
        const index = clause.types.indexOf(heritage);
        if (clause.types.length === 1) list.push({ start: clause.getStart(file), end: clause.end, text: '' });
        else if (index > 0) list.push({ start: clause.types[index - 1].end, end: heritage.end, text: '' });
        else list.push({ start: heritage.getStart(file), end: clause.types[1].getStart(file), text: '' });
        return;
      }
      if (name && UNSUPPORTED.has(name)) fail(node, UNSUPPORTED.get(name));
      if (name === 'CountQueuingStrategy' || name === 'ByteLengthQueuingStrategy') {
        const call = node.parent;
        if (!(ts.isNewExpression(call) && call.expression === node && ts.isNewExpression(call.parent)
            && call.parent.arguments?.includes(call))) {
          fail(node, `${name} is supported only as the strategy argument of a stream constructor`);
        }
        return;
      }
      if (name) {
        const parent = node.parent;
        const constructed = ts.isNewExpression(parent) && parent.expression === node;
        const from = ts.isPropertyAccessExpression(parent) && parent.expression === node;
        const typePosition = ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent)
          || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InstanceOfKeyword && parent.right === node);
        if (!constructed && !from && !typePosition) fail(node, `${name} as a value is unsupported`);
        if (from && !(name === 'ReadableStream' && parent.name.text === 'from' && ts.isCallExpression(parent.parent))) {
          fail(parent, `${name}.${parent.name.text} is unsupported`);
        }
        if (constructed && !['ReadableStream', 'WritableStream', 'TransformStream', 'DecompressionStream'].includes(name)) {
          fail(parent, `new ${name}(...) is unsupported`);
        }
        if (!constructed && !from) replace(node, NAMES.get(name));
        return;
      }
    }
    if (ts.isNewExpression(node)) {
      const name = libraryName(node.expression);
      const args = node.arguments ?? [];
      // A stream constructed only for its effects (`new ReadableStream({ start() { ... } });`).
      if (name && ts.isExpressionStatement(node.parent)) insert(node.getStart(file), `const __tsr_unused_stream${discarded++} = `);
      // The class with its type arguments, as the checker resolved them.
      const constructor = types => list.push({ start: node.expression.getStart(file),
        end: node.typeArguments ? node.typeArguments.end + 1 : node.expression.end, text: `${NAMES.get(name)}<${types.join(', ')}>` });
      if (name === 'ReadableStream' || name === 'WritableStream') {
        const types = typeArguments(node, 1);
        constructor(types);
        if (args[0]) callbacks(name, args[0], false, types);
        strategy(args[1], types[0]);
        if (args.length > 2) fail(args[2], `${name} takes a source and a strategy`);
        for (const arg of args) ts.forEachChild(arg, visit);
        return;
      }
      if (name === 'TransformStream') {
        const types = typeArguments(node, 2);
        constructor(types);
        if (args[0]) callbacks(name, args[0], true, types);
        else insert(node.end - 1, '{ transformSync: (chunk, controller) => controller.enqueue(chunk) }');
        strategy(args[1], types[0]);
        strategy(args[2], types[1]);
        if (args.length > 3) fail(args[3], 'TransformStream takes a transformer and two strategies');
        for (const arg of args) ts.forEachChild(arg, visit);
        return;
      }
      if (name === 'DecompressionStream') {
        const [format] = args;
        const message = 'DecompressionStream takes a format that is \'gzip\', \'deflate\' or \'deflate-raw\' (a literal, or a string of a union of them)';
        if (!format || ts.isSpreadElement(format) || args.length > 1) fail(format ?? node, message);
        replace(node.expression, NAMES.get(name));
        if (ts.isStringLiteralLike(format)) {
          if (!DECOMPRESSION_FORMATS.has(format.text)) fail(format, message);
          replace(format, String(DECOMPRESSION_FORMATS.get(format.text)));
          return;
        }
        // A format computed at run time, of a finite union of the formats.
        const type = checker.getTypeAtLocation(format);
        const parts = type.isUnion() ? type.types : [type];
        if (!parts.every(part => part.isStringLiteral() && DECOMPRESSION_FORMATS.has(part.value))) fail(format, message);
        insert(format.getStart(file), '__tsrDecompressionFormat(');
        insert(format.end, ')', 1);
        ts.forEachChild(format, visit);
        return;
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && libraryName(node.expression.expression) === 'ReadableStream' && node.expression.name.text === 'from') {
      // `ReadableStream.from(asyncGenerator)` (declared by `@types/node`; TypeScript's DOM
      // library does not declare it).
      const [arg] = node.arguments;
      if (node.arguments.length !== 1 || ts.isSpreadElement(arg)) fail(node, 'ReadableStream.from takes an iterable');
      const [chunk] = checker.getTypeArguments(checker.getTypeAtLocation(node));
      if (!chunk || anyIn(chunk)) fail(node, 'give ReadableStream.from its chunk type (ReadableStream.from<T>(...)); a stream of any is unsupported');
      const kind = iterableKind(checker.getTypeAtLocation(arg));
      if (!kind) {
        fail(arg, 'ReadableStream.from takes an async generator, an array, a string, a Set, a Map or a sync generator (other iterables may run program code when Node.js gets their iterator)');
      }
      const text = typeText(chunk, node);
      list.push({ start: node.expression.getStart(file), end: node.typeArguments ? node.typeArguments.end + 1 : node.expression.end,
        text: `__tsrReadableStreamFrom<${text}>` });
      if (kind === 'sync') {
        // Node.js's wrapper: `(async function* () { return yield* syncIterable; }())`.
        const helper = `__tsr_stream_from${adapters++}`;
        const argType = checker.getTypeAtLocation(arg);
        // What `yield*` gives back (a generator's return value) is awaited by the wrapper's
        // `return`, which takes as many jobs for any value but a thenable as for `undefined`.
        const returnType = (argType.aliasSymbol ?? argType.symbol)?.name === 'Generator'
          ? checker.getTypeArguments(argType)[1] : undefined;
        const parts = returnType ? returnType.isUnion() ? returnType.types : [returnType] : [];
        if (parts.some(part => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getPropertyOfType(part, 'then'))) {
          fail(arg, 'ReadableStream.from of a generator that may return a promise or another thenable is unsupported (the stream would wait for it)');
        }
        helpers.push(`async function* ${helper}(iterable: ${runtimeText(typeText(argType, node))}): AsyncGenerator<${text}, void, undefined> {
  yield* iterable;
  return undefined;
}`);
        insert(arg.getStart(file), `${helper}(`);
        insert(arg.end, ')', 1);
      }
      visit(arg);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const owner = interfaceOf(checker.getTypeAtLocation(node.expression));
      if (owner) {
        const member = node.name.text;
        if (!MEMBERS[owner].includes(member)) fail(node.name, `${owner}.${member} is unsupported`);
        const call = node.parent;
        if (ts.isCallExpression(call) && call.expression === node) {
          if (owner === 'ReadableStream' && member === 'getReader' && call.arguments.length) {
            fail(call, 'BYOB readers (getReader({ mode: \'byob\' })) are unsupported');
          }
          if (owner === 'ReadableStream' && (member === 'pipeTo' || member === 'pipeThrough')) pipeOptions(call.arguments[1]);
          // A transform stream (not a `{ readable, writable }` literal): its two sides.
          const pair = call.arguments[0];
          if (owner === 'ReadableStream' && member === 'pipeThrough' && pair
              && ['TransformStream', 'DecompressionStream'].includes(interfaceOf(checker.getTypeAtLocation(pair)))) {
            replace(node.name, '_pipeThroughStream');
            if (interfaceOf(checker.getTypeAtLocation(pair)) === 'DecompressionStream') insert(pair.end, '._transform');
          }
          if (owner === 'ReadableStream' && member === 'values' && call.arguments[0]) {
            const options = call.arguments[0];
            if (!ts.isObjectLiteralExpression(options) || options.properties.some(prop => prop.name?.getText(file) !== 'preventCancel')) {
              fail(options, 'values() takes an object literal with preventCancel only');
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  })(file);

  if (helpers.length) insert(file.end, '\n' + helpers.join('\n') + '\n');
  if (file === home) return;
  // The runtime's names this module's rewritten code uses, imported from the module with it.
  const names = new Set();
  for (const edit of list.slice(start)) {
    for (const [name] of (edit.text ?? '').matchAll(/__[Tt]sr\w+/gu)) if (runtimeNames.has(name)) names.add(name);
  }
  if (!names.size) return;
  for (const name of names) exported.add(name);
  let specifier = relative(dirname(file.fileName), home.fileName).replace(/\\/gu, '/')
    .replace(/\.(m|c)?tsx?$/u, (_, kind) => `.${kind ?? ''}js`);
  if (!specifier.startsWith('.')) specifier = './' + specifier;
  insert(afterImports(file), `import { ${[...names].join(', ')} } from ${JSON.stringify(specifier)};\n`, -1);
  }
}
