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
// A byte stream (`type: 'bytes'`) read by default readers runs the default controller's steps,
// which is what Node.js's byte controller does without BYOB readers or autoAllocateChunkSize.
// A program with BYOB readers (`getReader({ mode: 'byob' })`), BYOB requests
// (`controller.byobRequest`), `autoAllocateChunkSize` or tees of streams of Uint8Arrays gets the
// runtime's port of Node.js's ReadableByteStreamController as well (its BYOB part), and every
// byte stream of it runs that controller. The port transfers buffers, so such a program views
// shared ArrayBuffers (docs/language/bytes.md#shared-arraybuffers), and its byte streams take
// any Uint8Array chunk.
//
// Fails at conversion: BYOB reads into Buffers, byte stream chunks other than new Uint8Arrays
// (without the BYOB part), sources of the standard library's types (`UnderlyingDefaultSource`,
// which do not say which callbacks return promises), callbacks of object literals that use
// `this`, ReadableStream.from of iterables other than async generators, arrays, strings, Sets,
// Maps, sync generators, streams and objects of a class with an iterator method, and
// transferring streams.
//
// `response.body` in such a program is a byte stream of the runtime (its fetch part, made as
// undici makes the body), and the response's other body members (`bodyUsed`, `clone`, `text`,
// ...) go through the runtime first, so they see that stream's state. A program reading
// `request.body`, or reading `response.body` and making requests or responses, gets the runtime
// too; the requests and responses such a program makes get bodies of the runtime, made as
// undici's extractBody makes them (Blob and FormData bodies fail at conversion).
import { readFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { nodeZlibRuntime } from './node-streams.mjs';

const K = ts.SyntaxKind;
// The standard library's sync iterables that ReadableStream.from takes (see iterableKind): their
// iterators run no program code when they are made.
const SYNC_ITERABLES = new Set(['Generator', 'Set', 'ReadonlySet', 'Map', 'ReadonlyMap', 'ArrayIterator', 'MapIterator',
  'SetIterator']);
const FULL_RUNTIME = readFileSync(new URL('./streams-runtime.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '');
// The runtime's last part makes `response.body` a stream of its own (added to a program that
// reads it).
const FETCH_MARK = FULL_RUNTIME.indexOf('\n// @fetch-bodies');
const RUNTIME = FULL_RUNTIME.slice(0, FETCH_MARK + 1);
const FETCH_RUNTIME = FULL_RUNTIME.slice(FETCH_MARK + 1);
// The runtime without its BYOB part (the lines marked `// @byob` and the blocks between
// `// @byob-begin` and `// @byob-end`), for programs that do not use it.
// Lines marked `// @no-byob` are for programs without it.
const withoutByob = text => text.replace(/^[ \t]*\/\/ @byob-begin\n[\s\S]*?^[ \t]*\/\/ @byob-end\n/gmu, '')
  .replace(/^[^\n]*\/\/ @byob\n/gmu, '').replace(/ \/\/ @no-byob$/gmu, '');
// The runtime with it, without the marks.
const withByob = text => text.replace(/^[ \t]*\/\/ @byob-(?:begin|end)\n/gmu, '').replace(/ \/\/ @byob$/gmu, '')
  .replace(/^[^\n]*\/\/ @no-byob\n/gmu, '');
// Blob.stream: Node.js's createBlobReaderStream over the Blob's parts, a byte stream that reads
// on: each read of its reader takes a turn of the event loop.
const BLOB_STREAM = `
declare function __tsrBlobEntries(blob: Blob): number;
declare function __tsrBlobGap(blob: Blob, entry: number): boolean;
declare function __tsrBlobPart(blob: Blob, entry: number): Uint8Array;

class __TsrBlobPull {
  resolve: () => void;
  constructor(resolve: () => void) { this.resolve = resolve; }
}

function __tsrBlobStream(blob: Blob): __TsrReadableStream<Uint8Array> {
  const count = __tsrBlobEntries(blob);
  let entry = 0;
  // Between a part and the next, the reader takes a turn to leave the part.
  let leaving = false;
  let pending: __TsrBlobPull[] = [];
  return new __TsrReadableStream<Uint8Array>({ bytes: true,
    fromBytes: (view: Uint8Array): Uint8Array => view, // @byob
    toBytes: (chunk: Uint8Array): Uint8Array => chunk, // @byob
    pullAsync: (controller: __TsrReadableStreamDefaultController<Uint8Array>): Promise<void> =>
      new Promise<void>(resolve => {
        pending.push(new __TsrBlobPull(resolve));
        const readNext = (): void => {
          if (pending.length === 0) return;
          if (entry >= count) {
            controller.close();
            controller.byobRequest?.respond(0); // @byob
            pending.shift()!.resolve();
            return;
          }
          if (leaving) {
            leaving = false;
            entry++;
          } else if (__tsrBlobGap(blob, entry)) {
            entry++;
            if (entry >= count) {
              readNext();
              return;
            }
          } else {
            const chunk = __tsrBlobPart(blob, entry);
            if (chunk.byteLength !== 0) controller.enqueue(chunk);
            if (entry === count - 1) entry++;
            else leaving = true;
          }
          setImmediate((): void => {
            if (controller.desiredSize! < 0) {
              pending.shift()?.resolve();
              return;
            }
            readNext();
          });
        };
        readNext();
      }),
    cancelAsync: (_reason: unknown): Promise<void> => {
      for (const pull of pending) pull.resolve();
      pending = [];
      return Promise.resolve();
    } }, { highWaterMark: 0 });
}
`;
// The typed arrays a BYOB reader may read into besides Uint8Array, by element size.
const ELEMENT_SIZES = new Map([['Int8Array', 1], ['Uint8ClampedArray', 1], ['Int16Array', 2], ['Uint16Array', 2], ['Float16Array', 2],
  ['Int32Array', 4], ['Uint32Array', 4], ['Float32Array', 4], ['Float64Array', 8], ['BigInt64Array', 8], ['BigUint64Array', 8]]);
// The members of Response and Request the rewrite sends through the fetch body runtime: each
// becomes a call of the runtime's function (`__tsrResponseText(response)`).
const BODY_MEMBERS = new Map([
  ['body', 'Body'], ['bodyUsed', 'BodyUsed'], ['clone', 'Clone'], ['text', 'Text'], ['json', 'Json'],
  ['arrayBuffer', 'ArrayBuffer'], ['bytes', 'Bytes'], ['blob', 'Blob'],
]);

// The standard library's names and the runtime's.
const NAMES = new Map([
  ['ReadableStream', '__TsrReadableStream'],
  ['ReadableStreamDefaultReader', '__TsrReadableStreamDefaultReader'],
  ['ReadableStreamDefaultController', '__TsrReadableStreamDefaultController'],
  ['ReadableByteStreamController', '__TsrReadableByteStreamController'],
  ['ReadableStreamBYOBReader', '__TsrReadableStreamBYOBReader'],
  ['ReadableStreamBYOBRequest', '__TsrReadableStreamBYOBRequest'],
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
  ['CompressionStream', '__TsrCompressionStream'],
]);
// Stream types the runtime does not have.
const UNSUPPORTED = new Map([
  ['UnderlyingSource', 'the standard library\'s UnderlyingSource type does not say which callbacks return promises; give the source its own type (a class or an object type) or write it in the ReadableStream constructor call'],
  ['UnderlyingDefaultSource', 'the standard library\'s UnderlyingDefaultSource type does not say which callbacks return promises; give the source its own type (a class or an object type) or write it in the ReadableStream constructor call'],
  ['UnderlyingByteSource', 'the standard library\'s UnderlyingByteSource type does not say which callbacks return promises; write the byte source in the ReadableStream constructor call'],
  ['UnderlyingSink', 'the standard library\'s UnderlyingSink type does not say which callbacks return promises; give the sink its own type (a class or an object type) or write it in the WritableStream constructor call'],
  ['Transformer', 'the standard library\'s Transformer type does not say which callbacks return promises; give the transformer its own type (a class or an object type) or write it in the TransformStream constructor call'],
]);
// The members the runtime provides, by the standard library interface.
const MEMBERS = {
  ReadableStream: ['locked', 'cancel', 'getReader', 'pipeThrough', 'pipeTo', 'tee', 'values'],
  ReadableStreamDefaultReader: ['read', 'releaseLock', 'closed', 'cancel'],
  ReadableStreamDefaultController: ['desiredSize', 'close', 'enqueue', 'error'],
  ReadableByteStreamController: ['byobRequest', 'desiredSize', 'close', 'enqueue', 'error'],
  ReadableStreamBYOBReader: ['read', 'releaseLock', 'closed', 'cancel'],
  ReadableStreamBYOBRequest: ['view', 'respond', 'respondWithNewView'],
  WritableStream: ['locked', 'abort', 'close', 'getWriter'],
  WritableStreamDefaultWriter: ['closed', 'desiredSize', 'ready', 'abort', 'close', 'releaseLock', 'write'],
  WritableStreamDefaultController: ['error', 'signal'],
  TransformStream: ['readable', 'writable'],
  TransformStreamDefaultController: ['desiredSize', 'enqueue', 'error', 'terminate'],
  DecompressionStream: ['readable', 'writable'],
  CompressionStream: ['readable', 'writable'],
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

// The view kinds (src/buffer-views.mjs) a program needs from the start: one with the runtime's
// BYOB part transfers buffers between views, as Node.js's byte controller does.
export function streamViewKinds(program) {
  return program.getSourceFiles().some(file => !file.isDeclarationFile && file.text.includes('\nclass __TsrPullIntoDescriptor '))
    ? ['typed<u8>', 'typed<view>'] : [];
}

// Whether a file may use streams: name one, tee or BYOB-read `response.body` (which the
// runtime does, not the host layer), or read a body (`request.body` is the runtime's).
export function hasStreams(text) {
  return /\b(?:ReadableStream|WritableStream|TransformStream|DecompressionStream|CompressionStream)\b|\.tee\s*\(|\bmode\s*:\s*['"]byob['"]|\.body\b|\.stream\s*\(\s*\)/u.test(text);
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
  // A program the rewrite has made (its runtime added) is not rewritten again.
  if ([...files].some(file => /^(?:export )?class __TsrReadableStream</mu.test(file.text))) return false;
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
    return SYNC_ITERABLES.has(symbol.name) ? 'sync' : undefined;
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

  // A member of the library's Response or Request that reads its body (`response.body`,
  // `text`, ...); fails for one the rewrite cannot route through the runtime.
  const fetchOwner = node => {
    const owner = checker.getTypeAtLocation(node)?.getNonNullableType().symbol;
    return owner && ['Response', 'Request'].includes(owner.name) && libraryOnly(program, owner) ? owner.name : undefined;
  };
  const isResponse = node => fetchOwner(node) === 'Response';
  const responseMember = node => {
    const where = 'in a program that reads bodies as streams';
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        && BODY_MEMBERS.has(node.argumentExpression.text) && fetchOwner(node.expression)) {
      fail(node, `write ${fetchOwner(node.expression).toLowerCase()}.${node.argumentExpression.text} as a property access ${where}`);
    }
    if (ts.isObjectBindingPattern(node)) {
      const source = node.parent && (ts.isVariableDeclaration(node.parent) || ts.isParameter(node.parent)) ? node.parent : undefined;
      if (source && fetchOwner(source.name) && node.elements.some(element => BODY_MEMBERS.has((element.propertyName ?? element.name).getText()))) {
        fail(node, `destructuring a ${fetchOwner(source.name).toLowerCase()}'s body members is unsupported ${where}`);
      }
    }
    if (!ts.isPropertyAccessExpression(node) || !BODY_MEMBERS.has(node.name.text)) return undefined;
    const owner = fetchOwner(node.expression);
    if (!owner) return undefined;
    const name = owner.toLowerCase();
    if (node.questionDotToken) fail(node, `${name}?.${node.name.text} is unsupported ${where}; test the ${name} first`);
    if (!['body', 'bodyUsed'].includes(node.name.text) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      fail(node, `${name}.${node.name.text} must be called where it is read ${where}`);
    }
    return node;
  };
  // `new Request(...)`, `new Response(...)` or `Response.json(...)`: the class's name.
  const libraryClass = (node, name) => {
    if (!ts.isIdentifier(node) || node.text !== name) return false;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return libraryOnly(program, symbol);
  };
  // A response `fetch` gave: a const initialized by `await fetch(...)` (whose clone needs no tee).
  const fetched = node => {
    node = ts.skipOuterExpressions(node);
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return false;
    let init = ts.skipOuterExpressions(declaration.initializer);
    if (ts.isAwaitExpression(init)) init = ts.skipOuterExpressions(init.expression);
    return ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'fetch';
  };
  // `fetch(request, init?)`.
  const sentRequest = node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'fetch'
    && node.arguments[0] && !ts.isSpreadElement(node.arguments[0]) && fetchOwner(node.arguments[0]) === 'Request';
  const construction = node => {
    if (ts.isNewExpression(node) && (libraryClass(node.expression, 'Request') || libraryClass(node.expression, 'Response'))) {
      return node.expression.text;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'json'
        && libraryClass(node.expression.expression, 'Response')) return 'json';
    return undefined;
  };

  // `blob.stream()` of a Blob or File.
  const blobStreamCall = node => {
    if (!ts.isCallExpression(node) || node.arguments.length || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'stream') return false;
    const owner = checker.getTypeAtLocation(node.expression.expression)?.getNonNullableType().symbol;
    return Boolean(owner && ['Blob', 'File'].includes(owner.name) && libraryOnly(program, owner));
  };
  let blobStreams = false;

  // First the uses: does the program construct streams at all?
  const users = new Set();
  let constructs = false;
  let bodies;
  let requestBody;
  // Requests and responses the program makes (their bodies are the runtime's in such a program).
  const made = [];
  let sent;
  let apartInit;
  for (const file of files) {
    if (!hasStreams(file.text) && !/\b(?:Request|Response)\b/u.test(file.text)) continue;
    (function visit(node) {
      if (ts.isIdentifier(node) && libraryName(node)) users.add(file);
      if (blobStreamCall(node)) {
        if (node.questionDotToken || node.expression.questionDotToken) fail(node, 'optional Blob.stream is unsupported; test the Blob first');
        constructs = blobStreams = true;
        users.add(file);
      }
      if ((ts.isNewExpression(node) && libraryName(node.expression))
          || (ts.isPropertyAccessExpression(node) && libraryName(node.expression) === 'ReadableStream' && node.name.text === 'from')) {
        constructs = true;
      }
      // The host layer neither tees `response.body` nor reads it with a BYOB reader: the runtime does.
      if (ts.isPropertyAccessExpression(node) && interfaceOf(checker.getTypeAtLocation(node.expression)) === 'ReadableStream'
          && (node.name.text === 'tee' || (node.name.text === 'getReader' && ts.isCallExpression(node.parent) && node.parent.arguments.length))) {
        constructs = true;
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'body') {
        const owner = checker.getTypeAtLocation(node.expression)?.getNonNullableType().symbol;
        if (owner && owner.name === 'Request' && libraryOnly(program, owner)) requestBody ??= node;
        if (owner && owner.name === 'Response' && libraryOnly(program, owner)) bodies ??= node;
      }
      if (!file.isDeclarationFile && construction(node)) made.push(node);
      // `fetch(request)` sends the request's body (undici pipes it through a TransformStream).
      if (sentRequest(node)) sent ??= node.arguments[0];
      // A RequestInit made apart from the request it is given to: its body is not seen there.
      let user = node.parent;
      while (user && (ts.isParenthesizedExpression(user) || ts.isAsExpression(user) || ts.isSatisfiesExpression(user))) user = user.parent;
      if (ts.isObjectLiteralExpression(node) && !(user && (construction(user) === 'Request'
          || ts.isCallExpression(user) && ts.isIdentifier(user.expression) && user.expression.text === 'fetch'))) {
        const contextual = checker.getContextualType(node);
        const symbol = contextual?.getNonNullableType().symbol;
        const body = symbol?.name === 'RequestInit' ? node.properties.find(prop => prop.name?.getText() === 'body') : undefined;
        const value = body && (ts.isPropertyAssignment(body) ? body.initializer : ts.isShorthandPropertyAssignment(body) ? body.name : undefined);
        const bodySymbol = value && checker.getTypeAtLocation(value).getNonNullableType().symbol;
        if (bodySymbol && ['Blob', 'File', 'FormData'].includes(bodySymbol.name) && libraryOnly(program, bodySymbol)) apartInit ??= value;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // The runtime comes with a program that constructs streams, reads `request.body`, or reads
  // `response.body` and makes requests or responses; in such a program the bodies of those it
  // makes are the runtime's (its fetch part).
  if (!constructs && !requestBody && !(bodies && made.length)) return false;
  const fetchPart = Boolean(bodies || requestBody || made.length);
  // `fetch(request)`: the runtime checks and pipes the body as undici does, and the host sends
  // the bytes it keeps, which a stream body does not have.
  const streamRequest = made.find(node => {
    if (construction(node) !== 'Request') return false;
    const literal = node.arguments?.[1] && ts.skipOuterExpressions(node.arguments[1]);
    const body = literal && ts.isObjectLiteralExpression(literal) ? literal.properties.find(prop => prop.name?.getText() === 'body') : undefined;
    const value = body && (ts.isPropertyAssignment(body) ? body.initializer : ts.isShorthandPropertyAssignment(body) ? body.name : undefined);
    return Boolean(value && interfaceOf(checker.getTypeAtLocation(value).getNonNullableType()) === 'ReadableStream');
  });
  if (made.length && sent && streamRequest) {
    fail(sent, 'fetch(request) is unsupported in a program that makes a request with a stream body and reads bodies as streams: the host sends the bytes it keeps, which a stream body does not have; pass the URL and an init');
  }
  if (made.length && apartInit) {
    fail(apartInit, 'a Blob or FormData body in a RequestInit made apart from its request is unsupported in a program that reads bodies as streams');
  }
  // `response.body` and `request.body` are byte streams too.
  const byteStreams = fetchPart || [...files].some(file => /\btype\s*:\s*['"]bytes['"]/u.test(file.text));
  // Whether the program uses the runtime's BYOB part: BYOB readers or requests,
  // autoAllocateChunkSize, or a tee of a stream of Uint8Arrays beside byte streams.
  let byob = false;
  // The typed array kinds other than Uint8Array that BYOB readers read into, by element size.
  const readViews = new Map();
  for (const file of files) {
    if (byob || file.isDeclarationFile) continue;
    (function visit(node) {
      if (byob) return;
      if (ts.isIdentifier(node) && ['ReadableStreamBYOBReader', 'ReadableStreamBYOBRequest'].includes(libraryName(node))) byob = true;
      if (ts.isPropertyAccessExpression(node)) {
        const owner = interfaceOf(checker.getTypeAtLocation(node.expression));
        const member = node.name.text;
        if (owner === 'ReadableByteStreamController' && member === 'byobRequest') byob = true;
        if (owner === 'ReadableStream' && member === 'getReader' && ts.isCallExpression(node.parent) && node.parent.arguments.length) byob = true;
        // A clone of a body the program made tees its stream, as a byte stream.
        if (member === 'clone' && made.length && fetchOwner(node.expression) && ts.isCallExpression(node.parent)
            && !fetched(node.expression)) byob = true;
        if (owner === 'ReadableStream' && member === 'tee' && byteStreams) {
          const [chunk] = checker.getTypeArguments(checker.getTypeAtLocation(node.expression).getNonNullableType());
          if (chunk?.symbol?.name === 'Uint8Array' && libraryOnly(program, chunk.symbol)) byob = true;
        }
      }
      if (ts.isNewExpression(node) && libraryName(node.expression) === 'ReadableStream' && node.arguments?.[0]
          && ts.isObjectLiteralExpression(node.arguments[0])
          && node.arguments[0].properties.some(prop => prop.name?.getText() === 'autoAllocateChunkSize')) byob = true;
      ts.forEachChild(node, visit);
    })(file);
  }
  // The chunk type of byte streams, as the library gives it (`Uint8Array<ArrayBuffer>` in
  // TypeScript 5.7's), for the runtime's ReadableByteStreamController.
  let byteChunk = 'Uint8Array';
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
  // `response.body` and `request.body`: streams of the runtime's (the runtime's fetch part), and
  // every module reading a body or making a request or response goes through it.
  let bodyChunk = 'Uint8Array<ArrayBuffer>';
  if (fetchPart) {
    const read = bodies ?? requestBody;
    if (read) {
      const [chunk] = checker.getTypeArguments(checker.getTypeAtLocation(read).getNonNullableType());
      if (!chunk || anyIn(chunk)) fail(read, 'a body read as a stream needs the library\'s chunk type (ReadableStream<Uint8Array>)');
      bodyChunk = typeText(chunk, read);
    }
    for (const file of files) {
      if (file.isDeclarationFile || users.has(file)) continue;
      (function visit(node) {
        if (users.has(file)) return;
        if (responseMember(node) || construction(node) || sentRequest(node)) users.add(file);
        ts.forEachChild(node, visit);
      })(file);
    }
  }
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
  const fullRuntime = (byob ? withByob : withoutByob)(fetchPart ? RUNTIME + FETCH_RUNTIME : RUNTIME);
  const runtimeNames = new Set([...fullRuntime.matchAll(/^(?:class|interface|type|function) (__[Tt]sr\w+)/gmu)].map(match => match[1]));
  const exported = new Set();
  let brotliStreams = false;
  let brotliDecoderStreams = false;
  let compressionStreams = false;
  for (const file of users) lowerFile(file);
  let runtime = fullRuntime.replace('__TsrReadableStreamDefaultController<Uint8Array>;', `__TsrReadableStreamDefaultController<${byteChunk}>;`);
  if (fetchPart) runtime = runtime.replace('type __TsrBodyChunk = Uint8Array<ArrayBuffer>;\n', '').replaceAll('__TsrBodyChunk', bodyChunk);
  // BYOB reads into other typed arrays: the Uint8Array read with the kind's constructor and
  // element size.
  if (readViews.size) {
    const read = /^ {2}async read\(view: Uint8Array[\s\S]*?^ {4}return deferred\.promise;\n {2}\}\n/mu.exec(runtime)[0];
    const methods = [...readViews].map(([kind, size]) => read.replace('async read(', `async _read${kind}(`)
      .replaceAll('Uint8Array', kind).replace('viewByteLength, 1, min', `viewByteLength, ${size}, min`)).join('\n');
    runtime = runtime.replace(read, `${read}\n${methods}`);
  }
  // A BYOB read that is done gives the empty view (the library's ReadableStreamReadDoneResult).
  if (byob) {
    runtime = runtime.replace('type __TsrReadResult<T> = { value: T; done: false } | { value: undefined; done: true };',
      'type __TsrReadResult<T> = { value: T; done: false } | { value: T | undefined; done: true };');
  }
  // Without a Brotli CompressionStream or DecompressionStream, the Brotli coders (which are
  // large) are left out.
  for (const [kept, name] of [[brotliStreams, 'CompressionStream'], [brotliDecoderStreams, 'DecompressionStream']]) {
    if (kept) continue;
    const failure = `  if (name === '${name}') throw new Error("ts-to-rust: ${name}('brotli') reached through a cast is unsupported: the program's formats leave 'brotli' out, so its Brotli coder is not compiled");\n`;
    runtime = runtime.replace('  // @brotli-format\n', `  // @brotli-format\n${failure}`);
  }
  // CompressionStream and DecompressionStream are Node.js's zlib streams behind its webstreams
  // adapters: the zlib stream runtime (src/node-streams.mjs) comes with this one, unless the
  // node:zlib streams pass already added it to this module.
  compressionStreams ||= [...users].some(file => /\b(?:CompressionStream|DecompressionStream)\b/u.test(file.text));
  if (!compressionStreams) {
    runtime = runtime.replace(/^\/\/ @compression:[^]*?(?=^\/\/ @fetch-bodies|(?![^]))/mu, '');
  } else {
    const zlibHome = [...files].find(file => !file.isDeclarationFile && /^(?:export )?class __TsrNodeZlib\b/mu.test(file.text));
    if (zlibHome && zlibHome !== home) {
      fail(zlibHome, 'node:zlib streams and CompressionStream or DecompressionStream in different modules are unsupported; keep the code that makes them in one module');
    }
    if (!zlibHome) runtime += '\n' + nodeZlibRuntime({ zlib: true, brotli: brotliStreams || brotliDecoderStreams, zstd: false }, true);
  }
  if (blobStreams) runtime += '\n' + (byob ? withByob : withoutByob)(BLOB_STREAM);
  for (const name of exported) runtime = runtime.replace(new RegExp(`^((?:class|interface|type|function) ${name}\\b)`, 'mu'), 'export $1');
  const homeList = edits.get(home);
  homeList.push({ start: afterImports(home), end: afterImports(home), text: runtime + '\n', order: -1 });
  // The BYOB part transfers buffers (ES2024's ArrayBuffer.prototype.transfer).
  if (byob) homeList.push({ start: 0, end: 0, text: '/// <reference lib="es2024.arraybuffer" />\n', order: -2 });
  return true;

  function lowerFile(file) {
  const list = edits.get(file);
  const start = list.length;
  const replace = (node, text) => list.push({ start: node.getStart(file), end: node.end, text });
  const insert = (at, text, order = 0) => list.push({ start: at, end: at, text, order });
  let discarded = 0;

  let adapters = 0;
  const helpers = [];
  // `ReadableStream.from(iterable)` of another iterable: a class instance whose
  // `[Symbol.asyncIterator]` (or else `[Symbol.iterator]`) method gives an async generator, a
  // generator or an object of a class with `next` (and maybe `return`), or a stream (whose
  // iterator is its `values()`). As in Node.js (getIterator), a generated function gets the
  // iterator at once, by calling the method; the stream then pulls with its `next` and is
  // cancelled with its `return`, if it has one, given the reason (readableStreamFromIterable).
  const fromIterator = (node, arg, text) => {
    const unsupported = why => fail(arg, `ReadableStream.from of this iterable is unsupported: ${why}`);
    const argType = checker.getTypeAtLocation(arg);
    if (argType.isUnion() || argType.isIntersection()) unsupported('its type must be one class (a union may hold objects whose iterators differ)');
    const stream = interfaceOf(argType) === 'ReadableStream';
    const symbol = argType.symbol;
    if (!stream && !(symbol && symbol.flags & ts.SymbolFlags.Class && !libraryOnly(program, symbol))) {
      unsupported('it must be a stream or an object of a class with a [Symbol.asyncIterator] or [Symbol.iterator] method');
    }
    const member = key => argType.getProperties().find(property => property.escapedName.startsWith(`__@${key}@`));
    const async = member('asyncIterator');
    const method = async ?? member('iterator');
    if (!method) unsupported('its class has no [Symbol.asyncIterator] or [Symbol.iterator] method');
    if (method.flags & ts.SymbolFlags.Optional) unsupported('its iterator method is optional');
    const signatures = checker.getTypeOfSymbolAtLocation(method, arg).getCallSignatures();
    if (signatures.length !== 1) unsupported('its iterator method must have one signature');
    const iterator = signatures[0].getReturnType();
    const library = type => type.symbol && libraryOnly(program, type.aliasSymbol ?? type.symbol) ? (type.aliasSymbol ?? type.symbol).name : undefined;
    const key = async ? 'Symbol.asyncIterator' : 'Symbol.iterator';
    const helper = `__tsr_stream_from${adapters++}`;
    const streamChunk = stream && argType.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(argType)[0] : undefined;
    if (stream && !streamChunk) unsupported('give the stream its chunk type');
    const param = `iterable: ${stream ? `__TsrReadableStream<${typeText(streamChunk, node)}>` : runtimeText(typeText(argType, node))}`;
    const result = `__TsrReadableStream<${text}>`;
    // readableStreamFromIterable's stream over `iterator`: each pull calls its `next`, enqueuing
    // the value or closing at the end; `cancel` is the cancel algorithm.
    const steps = cancel => `function ${helper}(${param}): ${result} {
  const iterator = iterable[${key}]();
  const streams: ${result}[] = [];
  const stream = __tsrCreateReadableStream<${text}>(() => undefined,
    (): Promise<void> => __tsrPromiseCall(() => iterator.next().then((result) => {
      const controller = streams[0]!._controller;
      if (result.done) __tsrReadableStreamDefaultControllerClose<${text}>(controller);
      else __tsrReadableStreamDefaultControllerEnqueue<${text}>(controller, result.value);
    })),
    ${cancel}, 0, undefined);
  streams.push(stream);
  return stream;
}`;
    if (async && library(iterator) === 'AsyncGenerator') {
      helpers.push(`function ${helper}(${param}): ${result} {
  return __tsrReadableStreamFrom<${text}>(iterable[${key}]());
}`);
    } else if (!async && library(iterator) === 'Generator') {
      const returned = checker.getTypeArguments(iterator)[1];
      const parts = returned ? returned.isUnion() ? returned.types : [returned] : [];
      if (parts.some(part => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getPropertyOfType(part, 'then'))) {
        unsupported('its generator may return a promise or another thenable (the stream would wait for it)');
      }
      // Node.js's wrapper of a sync iterator: `(async function* () { return yield* syncIterable; }())`.
      helpers.push(`function ${helper}(${param}): ${result} {
  return __tsrReadableStreamFrom<${text}>(${helper}_wrap(iterable[${key}]()));
}
async function* ${helper}_wrap(iterator: ${runtimeText(typeText(iterator, node))}): AsyncGenerator<${text}, void, undefined> {
  yield* iterator;
  return undefined;
}`);
    } else if (async && (stream || iterator.symbol && iterator.symbol.flags & ts.SymbolFlags.Class && !libraryOnly(program, iterator.symbol))) {
      // The iterator's `next` and `return` methods (a stream's are the runtime's).
      if (stream) {
        helpers.push(steps('(reason: unknown): Promise<void> => __tsrPromiseCall(() => iterator.return(reason).then(() => {}))'));
        list.push({ start: node.expression.getStart(file), end: node.typeArguments ? node.typeArguments.end + 1 : node.expression.end, text: helper });
        return;
      }
      const next = checker.getPropertyOfType(iterator, 'next');
      const ret = checker.getPropertyOfType(iterator, 'return');
      if (!next || next.flags & ts.SymbolFlags.Optional || ret && ret.flags & ts.SymbolFlags.Optional) {
        unsupported('its iterator\'s class must have a next method, and a return method that is not optional if any');
      }
      const promised = signature => checker.getPromisedTypeOfPromise(signature.getReturnType());
      const nextSignatures = checker.getTypeOfSymbolAtLocation(next, arg).getCallSignatures();
      if (nextSignatures.length !== 1 || !promised(nextSignatures[0])) unsupported('its iterator\'s next method must return a promise');
      let cancel = '(): Promise<void> => __tsrPromiseCall(() => Promise.resolve())';
      if (ret) {
        const [signature, ...others] = checker.getTypeOfSymbolAtLocation(ret, arg).getCallSignatures();
        if (!signature || others.length || !promised(signature)) unsupported('its iterator\'s return method must return a promise');
        const [first] = signature.getParameters();
        const firstType = first && checker.getTypeOfSymbolAtLocation(first, arg);
        if (first && !(firstType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
          unsupported('its iterator\'s return method takes a value of a type other than unknown or any (Node.js passes the reason the stream is cancelled with)');
        }
        cancel = `(reason: unknown): Promise<void> => __tsrPromiseCall(() => iterator.return(${first ? 'reason' : ''}).then(() => {}))`;
      }
      helpers.push(steps(cancel));
    } else {
      unsupported(`its ${async ? '[Symbol.asyncIterator]' : '[Symbol.iterator]'} method must give ${async ? 'an async generator or an object of a class with next' : 'a generator'}`);
    }
    // `ReadableStream.from(x)` becomes `helper(x)`.
    list.push({ start: node.expression.getStart(file), end: node.typeArguments ? node.typeArguments.end + 1 : node.expression.end, text: helper });
  };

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
      if (name === 'type' && kind === 'ReadableStream') {
        // A byte stream: the runtime's flag.
        if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer) || prop.initializer.text !== 'bytes') {
          fail(prop, 'the type of an underlying source must be the literal \'bytes\'');
        }
        replace(prop, 'bytes: true');
        continue;
      }
      if (name === 'autoAllocateChunkSize' && kind === 'ReadableStream') {
        // The runtime's BYOB part takes it as it is (the prescan saw it).
        if (!ts.isPropertyAssignment(prop)) fail(prop, 'autoAllocateChunkSize must be a property assignment');
        continue;
      }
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

  // A source, sink or transformer not written in the call: its type's callbacks. A union of
  // classes goes through a function testing which class the object is.
  const adapted = (kind, node, inject, types) => {
    const type = checker.getTypeAtLocation(node);
    if (type.flags & ts.TypeFlags.Undefined) return;
    const classOf = part => part.symbol && part.symbol.flags & ts.SymbolFlags.Class && !libraryOnly(program, part.symbol)
      && !involvesTypeParameter(part) ? part.symbol : undefined;
    const result = { ReadableStream: '__TsrUnderlyingSource', WritableStream: '__TsrUnderlyingSink', TransformStream: '__TsrTransformer' }[kind];
    let helper;
    if (type.isUnion() && type.types.every(classOf)) {
      // Each class's own function, by `instanceof` (classes of one hierarchy would need their
      // order decided; they fail).
      const classes = type.types.map(classOf);
      const related = (a, b) => {
        for (let base = checker.getDeclaredTypeOfSymbol(a); base;) {
          const [next] = checker.getBaseTypes(base);
          if (!next) return false;
          const target = next.objectFlags & ts.ObjectFlags.Reference ? next.target : next;
          if (target.symbol === b) return true;
          base = target;
        }
        return false;
      };
      if (new Set(classes).size !== classes.length || classes.some(a => classes.some(b => a !== b && related(a, b)))) {
        fail(node, `the ${KINDS[kind]} of a ${kind} is a union of classes that extend one another, which is unsupported`);
      }
      const parts = type.types.map(part => ({ part, name: adaptedHelper(kind, node, part, inject, types, result) }));
      helper = `__tsr_stream_callbacks${adapters++}`;
      let body = `${parts.at(-1).name}(source)`;
      for (let index = parts.length - 2; index >= 0; index--) {
        body = `source instanceof ${parts[index].part.symbol.name} ? ${parts[index].name}(source) : ${body}`;
      }
      helpers.push(`function ${helper}(source: ${runtimeText(typeText(type, node))}): ${result}<${types.join(', ')}> {
  return ${body};
}`);
    } else {
      if (type.isUnion() || !(type.flags & ts.TypeFlags.Object) || involvesTypeParameter(type)) {
        fail(node, `the ${KINDS[kind]} of a ${kind} must be an object literal, an object of one class or object type, or a union of classes (not another union or a type parameter)`);
      }
      helper = adaptedHelper(kind, node, type, inject, types, result);
    }
    insert(node.getStart(file), `${helper}(`);
    insert(node.end, ')', 1);
  };

  // The generated function giving the runtime's shape for an object of `type`.
  const adaptedHelper = (kind, node, type, inject, types, result) => {
    const sourceType = libraryType(type);
    if (sourceType) {
      fail(node, `the ${KINDS[kind]} of a ${kind} has the standard library's type ${sourceType}, whose callbacks may or may not return promises; give it its own type (a class or an object type) or write it in the call`);
    }
    if (kind === 'ReadableStream' && checker.getPropertyOfType(type, 'type')) fail(node, 'the source of a byte stream (type: \'bytes\') must be an object literal written in the ReadableStream constructor call');
    const members = [];
    const reads = [];
    // Optional callbacks: each set when the object has it (Node.js uses its no-op otherwise).
    const optional = [];
    let optionalTransform = false;
    for (const name of CALLBACKS[kind]) {
      const prop = checker.getPropertyOfType(type, name);
      if (!prop) continue;
      const isOptional = Boolean(prop.flags & ts.SymbolFlags.Optional);
      if (prop.flags & ts.SymbolFlags.GetAccessor) fail(node, `the ${name} callback of a ${KINDS[kind]} cannot be a getter`);
      const propType = checker.getTypeOfSymbolAtLocation(prop, node);
      const signatures = (isOptional ? checker.getNonNullableType(propType) : propType).getCallSignatures();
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
      const method = prop.declarations?.length && prop.declarations.every(declaration => (ts.isMethodDeclaration(declaration)
        || ts.isMethodSignature(declaration)) && (ts.isClassLike(declaration.parent) || isOptional));
      if (isOptional && method) {
        fail(node, `the ${name} callback of a ${KINDS[kind]} not written in the call is an optional method, which is unsupported (make it a property holding a function)`);
      }
      if (!method) reads.push(`const ${name} = source.${name};`);
      const call = `${method ? 'source.' : ''}${name}(${params.slice(0, Math.min(declared.length, arity)).join(', ')})`;
      const callback = `(${params.join(', ')}) => ${mode === 'Async' ? call : `{ ${call}; }`}`;
      if (isOptional) {
        optional.push(`if (${name} !== undefined) __tsr_callbacks.${name}${mode} = ${callback};`);
        if (name === 'transform') optionalTransform = true;
      } else members.push(`${name}${mode}: ${callback}`);
    }
    const identity = 'transformSync: (chunk, controller) => controller.enqueue(chunk)';
    if (inject && !checker.getPropertyOfType(type, 'transform')) members.push(identity);
    if (optionalTransform && inject) {
      optional[optional.findIndex(line => line.startsWith('if (transform !== undefined)'))] += ` else __tsr_callbacks.${identity.replace(': ', ' = ')};`;
    }
    const helper = `__tsr_stream_callbacks${adapters++}`;
    const shape = `${result}<${types.join(', ')}>`;
    const body = optional.length
      ? `const __tsr_callbacks: ${shape} = { ${members.join(', ')} };\n  ${optional.join('\n  ')}\n  return __tsr_callbacks;`
      : `return { ${members.join(', ')} };`;
    helpers.push(`function ${helper}(source: ${runtimeText(typeText(type, node))}): ${shape} {
  ${reads.map(read => read + '\n  ').join('')}${body}
}`);
    return helper;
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

  // A byte stream's source: an object literal with `type: 'bytes'`.
  const isByteSource = node => ts.isObjectLiteralExpression(node) && node.properties.some(prop => prop.name
    && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === 'type');

  // A chunk a byte stream's enqueue takes. Node.js transfers its buffer, so the chunk the
  // program passed is detached (empty) afterwards and the reader gets a view of the whole buffer:
  // copying it is exact only for a new Uint8Array of a buffer of its own that nothing else can
  // see. That is a new array (`new Uint8Array(length | values)`, `Uint8Array.of`/`from`, a
  // Uint8Array's `slice`, `TextEncoder`'s `encode`, `fill` of one of these), or a `const` local
  // holding one that is
  // named nowhere else.
  const isUint8Array = type => {
    const symbol = type?.symbol;
    return symbol?.name === 'Uint8Array' && libraryOnly(program, symbol);
  };
  const freshBytes = node => {
    node = ts.skipOuterExpressions(node);
    if (!isUint8Array(checker.getTypeAtLocation(node))) return false;
    if (ts.isNewExpression(node)) {
      const [first] = node.arguments ?? [];
      const argType = first && checker.getTypeAtLocation(first);
      return ts.isIdentifier(node.expression) && node.expression.text === 'Uint8Array'
        && (!first || Boolean(argType.flags & ts.TypeFlags.NumberLike) || checker.isArrayType(argType) || checker.isTupleType(argType)
          || /^(Big)?(Uint|Int|Float)(8|16|32|64)(Clamped)?Array$/u.test(argType.symbol?.name ?? ''));
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: receiver, name } = node.expression;
      if (ts.isIdentifier(receiver) && receiver.text === 'Uint8Array' && ['of', 'from'].includes(name.text)) return true;
      const receiverType = checker.getTypeAtLocation(receiver);
      if (name.text === 'slice' && isUint8Array(receiverType)) return true;
      // `fill` gives back its receiver.
      if (name.text === 'fill' && freshBytes(receiver)) return true;
      const symbol = receiverType.symbol;
      if (name.text === 'encode' && symbol?.name === 'TextEncoder' && libraryOnly(program, symbol)) return true;
    }
    return false;
  };
  const enqueuedChunk = node => {
    // The BYOB part transfers the chunk's buffer as Node.js does.
    if (byob || freshBytes(node)) return;
    const message = 'a byte stream\'s enqueue transfers the chunk\'s buffer (Node.js detaches it, and the reader sees the whole buffer); enqueue a new Uint8Array (new Uint8Array(...), slice(), Uint8Array.from(...), TextEncoder\'s encode(...)) or a const local holding one that is used nowhere else';
    const target = ts.skipOuterExpressions(node);
    if (!ts.isIdentifier(target)) fail(node, message);
    const symbol = checker.getSymbolAtLocation(target);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer
        || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) || !freshBytes(declaration.initializer)) fail(node, message);
    let uses = 0;
    (function count(child) {
      if (ts.isIdentifier(child) && child !== declaration.name && checker.getSymbolAtLocation(child) === symbol) uses++;
      ts.forEachChild(child, count);
    })(declaration.getSourceFile());
    if (uses !== 1) fail(node, message);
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

  // A request or response the program makes: its body becomes the runtime's (see
  // src/streams-runtime.ts, after @fetch-bodies). The host still makes the object and keeps the
  // body's bytes; a stream body reaches the runtime through `__tsr_hold`, the host getting an
  // empty body in its place (`__tsrEmptyBody()`).
  const madeBody = (node, kind) => {
    const where = 'in a program that reads bodies as streams';
    const wrap = name => {
      insert(node.getStart(file), `${name}(`);
      insert(node.end, ')', 1);
    };
    if (kind === 'json') return wrap('__tsrResponseMade');
    const [first, init] = node.arguments ?? [];
    const literal = init && ts.skipOuterExpressions(init);
    if (kind === 'Request') {
      if (first && fetchOwner(first) === 'Request') {
        fail(first, `new Request(request) is unsupported ${where}: undici pipes the request's body through a TransformStream; pass the URL and an init`);
      }
      const property = literal && ts.isObjectLiteralExpression(literal) ? literal.properties.find(prop => prop.name
        && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === 'body') : undefined;
      const value = property && (ts.isShorthandPropertyAssignment(property) ? property.name : ts.isPropertyAssignment(property) ? property.initializer : undefined);
      if (!value || bodyKind(value) !== 'stream') return wrap('__tsrRequestMade');
      // undici checks a stream body after the request's other checks, then requires
      // `duplex: 'half'` (and the mode a stream needs, and no keepalive).
      let duplex = false;
      for (const prop of literal.properties) {
        const name = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
        if (name === 'duplex') {
          if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer) || prop.initializer.text !== 'half') {
            fail(prop, "RequestInit.duplex must be the literal 'half'");
          }
          duplex = true;
        }
        if (name === 'keepalive' || name === 'mode') fail(prop, `RequestInit.${name} with a stream body is unsupported`);
      }
      insert(node.getStart(file), '__tsrRequestStream((__tsr_hold) => ');
      if (ts.isShorthandPropertyAssignment(property)) replace(property, `body: (__tsr_hold(${property.name.text}), __tsrEmptyBody())`);
      else {
        insert(value.getStart(file), '(__tsr_hold(');
        insert(value.end, '), __tsrEmptyBody())', 1);
      }
      insert(node.end, `, ${duplex})`, 2);
      return;
    }
    if (!first || bodyKind(first) !== 'stream') return wrap('__tsrResponseMade');
    // undici checks a stream body before the init: an init that cannot run code keeps the order.
    if (literal) pureInit(literal, `the init of a Response with a stream body must not run code (literals and names only) ${where}: undici checks the stream before reading the init`);
    insert(node.getStart(file), '__tsrResponseStream((__tsr_hold) => ');
    insert(first.getStart(file), '(__tsr_hold(');
    insert(first.end, '), __tsrEmptyBody())', 1);
    insert(node.end, ')', 2);
  };
  // An init that cannot run code (literals and names only), so reading it later is not seen.
  const pureInit = (literal, message) => (function pure(part) {
    if (ts.isObjectLiteralExpression(part) || ts.isArrayLiteralExpression(part) || ts.isParenthesizedExpression(part)
        || ts.isAsExpression(part) || ts.isPropertyAssignment(part) || ts.isLiteralExpression(part)
        || ts.isIdentifier(part) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(part.kind)
        || ts.isPrefixUnaryExpression(part) && ts.isNumericLiteral(part.operand)) {
      part.forEachChild(child => {
        if (!ts.isTypeNode(child)) pure(child);
      });
      return;
    }
    if (ts.isShorthandPropertyAssignment(part)) return;
    fail(part, message);
  })(literal);
  // What a body is to the runtime: a stream, or bytes the host encodes (a string,
  // URLSearchParams, a BufferSource, or none).
  const bodyKind = value => {
    const type = checker.getTypeAtLocation(value);
    const parts = type.isUnion() ? type.types : [type];
    let stream = false;
    for (const part of parts) {
      if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) continue;
      const name = part.symbol && libraryOnly(program, part.symbol) ? part.symbol.name : undefined;
      if (name === 'Blob' || name === 'File' || name === 'FormData') {
        fail(value, `a ${name} body is unsupported in a program that reads bodies as streams: undici reads it through ${name === 'FormData' ? 'an async generator over its parts' : 'the Blob\'s own stream'}, which the runtime does not have`);
      }
      if (interfaceOf(part) === 'ReadableStream') stream = true;
    }
    if (!stream) return 'bytes';
    if (parts.length > 1) fail(value, 'a body that may be a stream or something else is unsupported in a program that reads bodies as streams; give it one type');
    const [chunk] = checker.getTypeArguments(type);
    if (!chunk || typeText(chunk, value) !== bodyChunk) {
      fail(value, `a stream body must be a stream of ${bodyChunk} in a program that reads bodies as streams (ReadableStream<${bodyChunk}>)`);
    }
    return 'stream';
  };

  (function visit(node) {
    if (blobStreamCall(node)) {
      insert(node.getStart(file), '__tsrBlobStream(', 1);
      list.push({ start: node.expression.expression.end, end: node.end, text: ')' });
      visit(node.expression.expression);
      return;
    }
    // A byte stream's controller is used through its members, or kept where its own type is
    // declared, so each enqueue is checked as a byte stream's (a default controller's type also
    // fits it).
    if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)
        && !(node.parent && 'name' in node.parent && node.parent.name === node && !ts.isPropertyAccessExpression(node.parent))
        && ts.isExpression(node) && interfaceOf(checker.getTypeAtLocation(node)) === 'ReadableByteStreamController') {
      const context = checker.getContextualType(node);
      if (context && interfaceOf(context) !== 'ReadableByteStreamController') {
        fail(node, 'a byte stream\'s controller can only be kept where its type is ReadableByteStreamController');
      }
    }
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
        if (constructed && !['ReadableStream', 'WritableStream', 'TransformStream', 'DecompressionStream', 'CompressionStream'].includes(name)) {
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
      if (name === 'ReadableStream' && args[0] && isByteSource(args[0])) {
        // A byte stream: its queue is measured in bytes, as Node.js's byte controller measures it.
        const types = typeArguments(node, 1);
        byteChunk = types[0];
        constructor(types);
        // The controller parameters of start and pull have the byte controller's type, so each
        // enqueue is checked as a byte stream's.
        for (const prop of args[0].properties) {
          const fn = ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) && ts.isFunctionLike(prop.initializer) ? prop.initializer : undefined;
          const [parameter] = fn?.parameters ?? [];
          if (parameter && ['start', 'pull'].includes(prop.name?.getText(file))
              && interfaceOf(checker.getTypeAtLocation(parameter)) !== 'ReadableByteStreamController') {
            fail(parameter, 'the controller of a byte stream must have the type ReadableByteStreamController');
          }
        }
        callbacks(name, args[0], false, types);
        if (byob) {
          // Node.js's byte controller: the chunks as bytes and back.
          const props = args[0].properties;
          const at = props.length ? props[props.length - 1].end : args[0].getStart(file) + 1;
          insert(at, `${props.length ? ',' : ''} fromBytes: (view: Uint8Array<ArrayBuffer>): ${types[0]} => view, toBytes: (chunk: ${types[0]}): Uint8Array => chunk`);
        }
        const size = `size: (chunk: ${types[0]}) => chunk.byteLength`;
        const [, given] = args;
        if (!given) insert(args[0].end, `, { ${size} }`);
        else {
          if (!ts.isObjectLiteralExpression(given) || given.properties.some(prop => !ts.isPropertyAssignment(prop)
              || prop.name.getText(file) !== 'highWaterMark')) {
            fail(given, 'the strategy of a byte stream must be an object literal with highWaterMark only, written in the call');
          }
          insert(given.getStart(file) + 1, `${size}${given.properties.length ? ',' : ''} `);
        }
        if (args.length > 2) fail(args[2], 'ReadableStream takes a source and a strategy');
        for (const arg of args) ts.forEachChild(arg, visit);
        return;
      }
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
      if (name === 'DecompressionStream' || name === 'CompressionStream') {
        const [format] = args;
        const message = `${name} takes a format that is 'gzip', 'deflate', 'deflate-raw' or 'brotli' (a literal, or a string of a union of them)`;
        if (!format || ts.isSpreadElement(format) || args.length > 1) fail(format ?? node, message);
        replace(node.expression, NAMES.get(name));
        compressionStreams = true;
        // The Brotli encoder and decoder (format 3), which the runtime keeps only for programs
        // that use them.
        const brotli = () => {
          if (name === 'CompressionStream') brotliStreams = true;
          else brotliDecoderStreams = true;
        };
        if (ts.isStringLiteralLike(format)) {
          if (format.text === 'brotli') {
            brotli();
            replace(format, '3');
            return;
          }
          if (!DECOMPRESSION_FORMATS.has(format.text)) fail(format, message);
          replace(format, String(DECOMPRESSION_FORMATS.get(format.text)));
          return;
        }
        // A format computed at run time, of a finite union of the formats.
        const type = checker.getTypeAtLocation(format);
        const parts = type.isUnion() ? type.types : [type];
        if (!parts.every(part => part.isStringLiteral() && (DECOMPRESSION_FORMATS.has(part.value) || part.value === 'brotli'))) fail(format, message);
        if (parts.some(part => part.value === 'brotli')) brotli();
        insert(format.getStart(file), '__tsrDecompressionFormat(');
        insert(format.end, `, '${name}')`, 1);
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
      const text = typeText(chunk, node);
      const kind = iterableKind(checker.getTypeAtLocation(arg));
      if (!kind) {
        fromIterator(node, arg, text);
        visit(arg);
        return;
      }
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
    if (fetchPart && responseMember(node)) {
      // `__tsrResponseBody(response)`, `__tsrRequestText(request)`, ...
      const name = node.name.text;
      // (`json()` gives a dynamic value, which the library types as `any`.)
      const json = name === 'json';
      insert(node.getStart(file), `${json ? '(' : ''}__tsr${fetchOwner(node.expression)}${BODY_MEMBERS.get(name)}(`, -1);
      const end = name === 'body' || name === 'bodyUsed' ? node.end : node.parent.end;
      list.push({ start: node.expression.end, end, text: json ? ') as Promise<any>)' : ')' });
      visit(node.expression);
      return;
    }
    if (fetchPart && made.length && sentRequest(node)) {
      // `__tsrFetchRequest(request, initBody, (__tsr_request) => fetch(__tsr_request, init))`:
      // undici's Request constructor, inside fetch, checks and pipes a body the init does not
      // replace; the init is read after that check, so it must not run code.
      const [request, init] = node.arguments;
      const literal = init && ts.skipOuterExpressions(init);
      let initBody = false;
      if (literal && !(ts.isIdentifier(literal) && literal.text === 'undefined')) {
        if (!ts.isObjectLiteralExpression(literal)) fail(init, 'fetch(request, init) takes an init written as an object literal in a program that reads bodies as streams');
        const body = literal.properties.find(prop => prop.name?.getText(file) === 'body');
        const value = body && (ts.isPropertyAssignment(body) ? ts.skipOuterExpressions(body.initializer) : body);
        initBody = Boolean(value && !(value.kind === K.NullKeyword || ts.isIdentifier(value) && value.text === 'undefined'));
        // (An init with a body replaces the request's, which undici then leaves alone.)
        if (!initBody) pureInit(literal, 'the init of fetch(request, init) must not run code (literals and names only) in a program that reads bodies as streams: undici checks the request\'s body before reading the init');
      }
      list.push({ start: node.getStart(file), end: request.getStart(file), text: '__tsrFetchRequest(' });
      const rest = init ? init.getStart(file) : node.end - 1;
      list.push({ start: request.end, end: rest, text: `, ${initBody}, (__tsr_request) => fetch(__tsr_request${init ? ', ' : ''}` });
      insert(node.end, ')', 2);
      ts.forEachChild(node, visit);
      return;
    }
    const madeKind = fetchPart ? construction(node) : undefined;
    if (madeKind) {
      madeBody(node, madeKind);
      ts.forEachChild(node, visit);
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
            // getReader({ mode: 'byob' }) (the prescan saw it).
            const [options] = call.arguments;
            const [mode] = ts.isObjectLiteralExpression(options) ? options.properties : [];
            if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) || options.properties.length !== 1
                || !ts.isPropertyAssignment(mode) || mode.name.getText(file) !== 'mode'
                || !ts.isStringLiteralLike(mode.initializer) || mode.initializer.text !== 'byob') {
              fail(call, "getReader takes no options or the object literal { mode: 'byob' }");
            }
            list.push({ start: node.name.getStart(file), end: call.end, text: '_getBYOBReader()' });
            visit(node.expression);
            return;
          }
          if ((owner === 'ReadableStreamBYOBReader' && member === 'read') || (owner === 'ReadableStreamBYOBRequest' && member === 'respondWithNewView')) {
            // The view's kind: a Uint8Array, or a DataView (the runtime's other method).
            const [view] = call.arguments;
            const viewType = view && checker.getTypeAtLocation(view);
            const kind = viewType?.symbol && libraryOnly(program, viewType.symbol) ? viewType.symbol.name : undefined;
            if (kind === 'DataView' && member === 'read') replace(node.name, '_readDataView');
            else if (member === 'read' && ELEMENT_SIZES.has(kind)) {
              // Node.js fills whole elements and gives a view of the reader's kind.
              readViews.set(kind, ELEMENT_SIZES.get(kind));
              replace(node.name, `_read${kind}`);
            } else if (kind === 'DataView') {
              fail(view, 'respondWithNewView takes a Uint8Array (a DataView, which Node.js\'s errors show with its buffer, is unsupported)');
            } else if (kind !== 'Uint8Array') {
              fail(view ?? call, `${member} takes a ${member === 'read' ? 'typed array (not a Buffer) or a DataView' : 'Uint8Array'}: views of other kinds (${kind ?? checker.typeToString(viewType)}) are unsupported in byte streams`);
            }
          }
          if (owner === 'ReadableByteStreamController' && member === 'enqueue' && call.arguments[0]) enqueuedChunk(call.arguments[0]);
          if (owner === 'ReadableStream' && member === 'tee' && byteStreams && !byob) {
            const [chunk] = checker.getTypeArguments(checker.getTypeAtLocation(node.expression).getNonNullableType());
            if (chunk && isUint8Array(chunk)) {
              fail(call, 'tee of a stream of Uint8Array in a program with byte streams is unsupported (Node.js tees a byte stream with its own algorithm, which clones chunks and reads with BYOB readers)');
            }
          }
          if (owner === 'ReadableStream' && (member === 'pipeTo' || member === 'pipeThrough')) pipeOptions(call.arguments[1]);
          // A transform stream (not a `{ readable, writable }` literal): its two sides.
          const pair = call.arguments[0];
          if (owner === 'ReadableStream' && member === 'pipeThrough' && pair
              && ['TransformStream', 'DecompressionStream', 'CompressionStream'].includes(interfaceOf(checker.getTypeAtLocation(pair)))) {
            // (CompressionStream and DecompressionStream: their `{ readable, writable }` pair.)
            if (interfaceOf(checker.getTypeAtLocation(pair)) !== 'TransformStream') insert(pair.end, '._transform');
            else replace(node.name, '_pipeThroughStream');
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
