// node:zlib's stream classes (`createGzip()`, `createGunzip()`, `createDeflate()`,
// `createInflate()`, `createDeflateRaw()`, `createInflateRaw()`, `createUnzip()`,
// `createBrotliCompress()`, `createBrotliDecompress()`, `createZstdCompress()`,
// `createZstdDecompress()`) and node:stream's `pipeline` of them,
// rewritten to plain TypeScript before the program is lowered.
//
// The program is compiled with a runtime written in TypeScript next to it
// (src/node-streams-runtime.ts), a port of Node.js's Readable, Writable, Transform, destroy,
// end-of-stream and pipeline code and of node:zlib's `ZlibBase`, so events, callbacks and ticks
// come in Node.js's order. This pass adds the runtime to the module that uses these streams and
// rewrites:
//
// - `createGzip(options)` and the others to the runtime's stream, whose handle the host layer
//   opens with the options packed as the synchronous forms pack them (src/host.mjs);
// - `stream.on('data', listener)` (and `once`, `addListener`) to the runtime's method for the
//   event, which must be a string literal: `data`, `error`, `end`, `finish`, `close`, `drain`,
//   `pause` or `resume`;
// - `stream.end(callback)` to `stream.end(null, callback)`;
// - `pipeline(a, b, ..., callback)` of node:stream, and of node:stream/promises without the
//   callback, to the runtime's pipeline, and `finished(stream, callback)` (or
//   node:stream/promises's `finished(stream)`) to its end-of-stream;
// - the types `Gzip`, `Gunzip`, ... to the runtime's class.
//
// `write`, `end`, `pipe` (to another such stream), `unpipe`, `pause`, `resume`, `isPaused`,
// `destroy`, `close` and the state properties are the runtime's own. Everything else of these
// streams and of node:stream fails at conversion.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { emitNode } from './source-edits.mjs';

const RUNTIME = readFileSync(new URL('./node-streams-runtime.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '');
const ZLIB_MODULES = new Set(['node:zlib', 'zlib']);
const STREAM_MODULES = new Set(['node:stream', 'stream']);
const STREAM_PROMISES_MODULES = new Set(['node:stream/promises', 'stream/promises']);
// node:zlib's stream constructors, by Node.js's mode.
const CREATORS = new Map([
  ['createDeflate', 1], ['createInflate', 2], ['createGzip', 3], ['createGunzip', 4], ['createDeflateRaw', 5],
  ['createInflateRaw', 6], ['createUnzip', 7], ['createBrotliDecompress', 8], ['createBrotliCompress', 9],
  ['createZstdCompress', 10], ['createZstdDecompress', 11],
]);
// node:zlib's stream types.
const STREAM_TYPES = new Set(['Deflate', 'Inflate', 'Gzip', 'Gunzip', 'DeflateRaw', 'InflateRaw', 'Unzip',
  'BrotliCompress', 'BrotliDecompress', 'ZstdCompress', 'ZstdDecompress', 'Zlib', 'ZlibBase', 'ZlibStream']);
const EVENTS = new Set(['data', 'error', 'end', 'finish', 'close', 'drain', 'pause', 'resume']);
const LISTENS = new Map([['on', false], ['addListener', false], ['once', true]]);
// The members the runtime provides.
const MEMBERS = new Set(['write', 'end', 'pipe', 'unpipe', 'pause', 'resume', 'isPaused', 'destroy', 'close',
  'destroyed', 'closed', 'readable', 'writable', 'readableEnded', 'readableFlowing', 'readableLength',
  'writableEnded', 'writableFinished', 'writableLength', 'writableNeedDrain', 'bytesWritten']);
const NOT_COMPILED = 'Node.js streams other than node:zlib\'s are not compiled (see docs/language/host-apis.md#node-js-zlib-nodezlib)';

export const hasNodeStreams = text => /\bcreate(?:Deflate|Inflate|Gzip|Gunzip|DeflateRaw|InflateRaw|Unzip|BrotliCompress|BrotliDecompress|ZstdCompress|ZstdDecompress)\b/u.test(text)
  || /['"](?:node:)?stream(?:\/promises)?['"]/u.test(text);

const WEB_COMPRESSION = /\b(?:CompressionStream|DecompressionStream)\b/u;

// The runtime with only the handle families `families` names (`zlib`, `brotli`, `zstd`): the
// others are left out (the Brotli coders are large, and Zstandard is a C library that needs a C
// compiler). With `web`, it keeps its part for Node.js's webstreams adapters, which
// src/streams.mjs builds CompressionStream and DecompressionStream with.
export function nodeZlibRuntime(families, web) {
  let runtime = web ? RUNTIME : RUNTIME.slice(0, RUNTIME.indexOf('// @web-adapters:'));
  for (const [family, name] of [['zlib', 'Zlib'], ['brotli', 'Brotli'], ['zstd', 'Zstd']]) {
    if (families[family]) continue;
    runtime = runtime.replace(new RegExp(`^[^\\n]*// family ${family}\\n`, 'gmu'), '');
    // Only the declarations of the family left out may name it.
    if (new RegExp(`(?<!declare function )__tsr${name}Handle(?!Turn)\\w+\\(`, 'u').test(runtime)) {
      throw new Error('src/node-streams-runtime.ts no longer chooses its handle family as src/node-streams.mjs expects');
    }
  }
  return runtime;
}

// Whether a declaration is Node.js's (src/host-node.d.ts or `@types/node`).
const nodeDeclaration = decl => /[\\/]@types[\\/]node[\\/]|[\\/]host-node\.d\.ts$/u.test(decl.getSourceFile().fileName);

export function lowerNodeStreams({ program, checker, files, fail, edits }) {
  const users = [];
  for (const file of files) {
    if (program.isSourceFileDefaultLibrary(file) || file.isDeclarationFile || !hasNodeStreams(file.text)) continue;
    const result = lowerFile(file);
    if (result) users.push([file, result]);
  }
  if (!users.length) return false;
  if (users.length > 1) {
    fail(users[1][0], 'node:zlib streams in more than one module are unsupported; keep the code that makes and uses them in one module');
  }
  const [[file, families]] = users;
  // CompressionStream and DecompressionStream (src/streams.mjs) are built on this runtime too:
  // with them, it keeps the zlib and Brotli handles.
  const web = [...files].some(other => !other.isDeclarationFile && !program.isSourceFileDefaultLibrary(other) && WEB_COMPRESSION.test(other.text));
  if (web) {
    families.zlib = true;
    families.brotli = true;
  }
  const at = afterImports(file);
  edits.get(file).push({ start: at, end: at, text: nodeZlibRuntime(families, web) + '\n', order: -1 });
  return true;

  function lowerFile(file) {
    // The bindings: a create function's mode, `pipeline` ('callback' or 'promise'), a zlib stream
    // type, or a module namespace ('zlib', 'stream', 'promises').
    const bindings = new Map();
    const zlibImports = [];
    const streamImports = [];
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
        if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)
            && ts.isStringLiteral(statement.moduleReference.expression)
            && [...STREAM_MODULES, ...STREAM_PROMISES_MODULES].includes(statement.moduleReference.expression.text)) {
          fail(statement, 'import node:stream with an import declaration');
        }
        if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
            && [...STREAM_MODULES, ...STREAM_PROMISES_MODULES].includes(statement.moduleSpecifier.text)) {
          fail(statement, 're-exporting node:stream is unsupported');
        }
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      const zlibModule = ZLIB_MODULES.has(specifier);
      const promises = STREAM_PROMISES_MODULES.has(specifier);
      if (!zlibModule && !promises && !STREAM_MODULES.has(specifier)) continue;
      const clause = statement.importClause;
      if (zlibModule) zlibImports.push(statement);
      else streamImports.push(statement);
      if (!clause) {
        if (!zlibModule) fail(statement, `importing ${specifier} for its effects is unsupported`);
        continue;
      }
      const namespace = zlibModule ? 'zlib' : promises ? 'promises' : 'stream';
      if (clause.name) bindings.set(checker.getSymbolAtLocation(clause.name), { namespace });
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) bindings.set(checker.getSymbolAtLocation(named.name), { namespace });
      else if (named) {
        for (const element of named.elements) {
          const name = (element.propertyName ?? element.name).text;
          const symbol = checker.getSymbolAtLocation(element.name);
          if (zlibModule) {
            if (CREATORS.has(name)) bindings.set(symbol, { create: name, element });
            else if (STREAM_TYPES.has(name)) bindings.set(symbol, { type: name, element });
          } else if (name === 'pipeline') {
            bindings.set(symbol, { pipeline: promises ? 'promise' : 'callback' });
          } else if (name === 'finished') {
            bindings.set(symbol, { finished: promises ? 'promise' : 'callback' });
          } else if (name === 'promises' && !promises) {
            bindings.set(symbol, { namespace: 'promises' });
          } else {
            fail(element, `${specifier}'s ${name} is not supported: ${NOT_COMPILED}; pipeline and finished of node:zlib streams are`);
          }
        }
      }
    }
    if (!streamImports.length && !zlibImports.some(statement => usesStreams(statement))) return undefined;

    const overrides = new Map();
    const textOf = node => emitNode(node, inner => overrides.has(inner) ? overrides.get(inner)() : undefined);
    let brotli = false;
    let zlib = false;
    let zstd = false;
    const removed = new Set();

    // What a reference names: { create }, { pipeline }, { type }, { namespace }, or undefined.
    const meaning = node => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        return symbol && bindings.get(symbol);
      }
      if ((ts.isPropertyAccessExpression(node) && !node.questionDotToken) || ts.isQualifiedName(node)) {
        const left = ts.isQualifiedName(node) ? node.left : node.expression;
        const name = ts.isQualifiedName(node) ? node.right.text : node.name.text;
        const base = meaning(left);
        if (!base?.namespace) return undefined;
        if (base.namespace === 'zlib') {
          if (CREATORS.has(name)) return { create: name };
          if (STREAM_TYPES.has(name)) return { type: name };
          return undefined;
        }
        if (name === 'pipeline') return { pipeline: base.namespace === 'promises' ? 'promise' : 'callback' };
        if (name === 'finished') return { finished: base.namespace === 'promises' ? 'promise' : 'callback' };
        if (name === 'promises' && base.namespace === 'stream') return { namespace: 'promises' };
        fail(node, `node:stream's ${name} is not supported: ${NOT_COMPILED}; pipeline and finished of node:zlib streams are`);
      }
      return undefined;
    };
    // Whether a value of this type is a node:zlib stream.
    const isStream = type => {
      const symbol = type?.getNonNullableType?.().symbol ?? type?.symbol;
      return Boolean(symbol && STREAM_TYPES.has(symbol.name) && symbol.declarations?.some(nodeDeclaration));
    };
    const streamTypeName = type => {
      const symbol = type?.getNonNullableType?.().symbol ?? type?.symbol;
      return symbol && symbol.declarations?.some(nodeDeclaration) ? symbol.name : undefined;
    };

    (function visit(node) {
      if (streamImports.includes(node)) return;
      if (ts.isImportDeclaration(node)) return;
      if (ts.isTypeReferenceNode(node)) {
        const target = meaning(node.typeName);
        if (target?.type) {
          if (node.typeArguments?.length) fail(node, `${target.type} takes no type arguments`);
          overrides.set(node, () => '__TsrNodeZlib');
          return;
        }
        const symbol = checker.getSymbolAtLocation(ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName);
        const resolved = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        if (resolved && ['Readable', 'Writable', 'Duplex', 'Transform', 'PassThrough', 'Stream'].includes(resolved.name)
            && resolved.declarations?.some(nodeDeclaration)) {
          fail(node, `node:stream's ${resolved.name} is not supported: ${NOT_COMPILED}`);
        }
      }
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const target = meaning(node);
        if (target?.create || target?.pipeline || target?.finished) {
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node || call.questionDotToken) {
            fail(node, `${target.create ?? (target.pipeline ? 'pipeline' : 'finished')} must be called directly`);
          }
          if (call.arguments.some(ts.isSpreadElement)) fail(call, 'spread arguments are unsupported');
          if (target.create) created(call, target.create);
          else if (target.pipeline) pipelined(call, target.pipeline);
          else finishedCall(call, target.finished);
          for (const arg of call.arguments) visit(arg);
          return;
        }
        if (target?.namespace && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
          if (target.namespace !== 'zlib') fail(node, `node:stream is not a value in compiled code; call its pipeline`);
        }
      }
      if (ts.isPropertyAccessExpression(node) && isStream(checker.getTypeAtLocation(node.expression))) {
        member(node);
        if (overrides.has(node.parent)) {
          // A rewritten call: its parts were visited by the rewrite's own text.
          visit(node.expression);
          for (const arg of node.parent.arguments) visit(arg);
          return;
        }
      }
      if (ts.isElementAccessExpression(node) && isStream(checker.getTypeAtLocation(node.expression))) {
        fail(node, 'a node:zlib stream\'s members must be read by name');
      }
      ts.forEachChild(node, visit);
    })(file);

    if (!overrides.size) return undefined;

    // The imports: node:stream's go, node:zlib's lose the names rewritten away.
    for (const statement of streamImports) overrides.set(statement, () => '');
    for (const statement of zlibImports) {
      const named = statement.importClause?.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      const kept = named.elements.filter(element => {
        const binding = bindings.get(checker.getSymbolAtLocation(element.name));
        return !(binding?.create || binding?.type);
      });
      if (kept.length === named.elements.length) continue;
      if (!kept.length && !statement.importClause.name) {
        overrides.set(statement, () => '');
      } else if (!kept.length) {
        overrides.set(named, () => '{}');
      } else {
        overrides.set(named, () => `{ ${kept.map(element => element.getText(file)).join(', ')} }`);
      }
    }
    const list = edits.get(file);
    (function apply(node) {
      if (overrides.has(node)) {
        list.push({ start: node.getStart(file), end: node.end, text: overrides.get(node)() });
        return;
      }
      ts.forEachChild(node, apply);
    })(file);
    return { brotli, zlib, zstd };

    function usesStreams(statement) {
      const named = statement.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        if (named.elements.some(element => CREATORS.has((element.propertyName ?? element.name).text)
            || STREAM_TYPES.has((element.propertyName ?? element.name).text))) return true;
      }
      return Boolean(statement.importClause?.name || named && ts.isNamespaceImport(named));
    }

    // `createGzip(options)`.
    function created(call, name) {
      const mode = CREATORS.get(name);
      if (call.arguments.length > 1) fail(call, `${name} takes optional options`);
      if (mode >= 10) zstd = true;
      else if (mode >= 8) brotli = true;
      else zlib = true;
      const options = call.arguments[0];
      overrides.set(call, () => `new __TsrNodeZlib(${mode}, __tsrZlibStreamOpen(${mode}, ${options ? textOf(options) : 'undefined'}, '${name}'))`);
    }

    // `pipeline(a, b, ..., callback)`, or node:stream/promises's `pipeline(a, b, ...)`.
    function pipelined(call, flavor) {
      const args = [...call.arguments];
      const callback = flavor === 'callback' ? args.pop() : undefined;
      if (args.length < 2) fail(call, 'pipeline takes at least two streams' + (callback ? ' and a callback' : ''));
      for (const arg of args) {
        if (!isStream(checker.getTypeAtLocation(arg))) {
          fail(arg, `pipeline of ${checker.typeToString(checker.getTypeAtLocation(arg))} is unsupported: ${NOT_COMPILED}`);
        }
      }
      if (callback && checker.getTypeAtLocation(callback).getCallSignatures().length === 0) {
        fail(callback, 'the last argument of pipeline must be its callback (options are unsupported)');
      }
      if (callback) undefinedError(callback, 'pipeline');
      const streams = () => `[${args.map(textOf).join(', ')}]`;
      if (callback) {
        overrides.set(call, () => `__tsrNodePipeline(${streams()}, ${textOf(callback)})`);
      } else {
        overrides.set(call, () => `new Promise<void>((resolve, reject) => { __tsrNodePipeline(${streams()}, (error: Error | undefined): void => { if (error !== undefined) reject(error); else resolve(); }); })`);
      }
    }

    // `finished(stream, callback)`, or node:stream/promises's `finished(stream)`.
    function finishedCall(call, flavor) {
      const args = call.arguments;
      const callback = flavor === 'callback' ? args[1] : undefined;
      if (args.length !== (callback ? 2 : 1)) {
        fail(call, `finished takes a stream${flavor === 'callback' ? ' and a callback' : ''} (options are unsupported)`);
      }
      if (!isStream(checker.getTypeAtLocation(args[0]))) {
        fail(args[0], `finished of ${checker.typeToString(checker.getTypeAtLocation(args[0]))} is unsupported: ${NOT_COMPILED}`);
      }
      if (callback && checker.getTypeAtLocation(callback).getCallSignatures().length === 0) {
        fail(callback, 'the second argument of finished must be its callback (options are unsupported)');
      }
      if (callback) {
        undefinedError(callback, 'finished');
        overrides.set(call, () => `__tsrNodeFinished(${textOf(args[0])}, ${textOf(callback)})`);
      } else {
        overrides.set(call, () => `new Promise<void>((resolve, reject) => { __tsrNodeFinished(${textOf(args[0])}, (error: Error | undefined): void => { if (error !== undefined) reject(error); else resolve(); }); })`);
      }
    }

    // Node.js calls back without an error (undefined) once the streams finish: a callback whose
    // parameter cannot be undefined (`(error: Error | null) => ...`, as `@types/node` declares
    // it) would see a value Node.js never gives it.
    function undefinedError(callback, name) {
      const [signature] = checker.getTypeAtLocation(callback).getCallSignatures();
      const [param] = signature.getParameters();
      if (!param) return;
      const type = checker.getTypeOfSymbolAtLocation(param, callback);
      const parts = type.isUnion() ? type.types : [type];
      if (!parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Void))) {
        fail(callback, `Node.js calls ${name}'s callback with undefined when the streams finish; declare its parameter so it can be undefined (error: Error | undefined)`);
      }
    }

    // A member of a stream.
    function member(access) {
      const name = access.name.text;
      const call = ts.isCallExpression(access.parent) && access.parent.expression === access ? access.parent : undefined;
      if (LISTENS.has(name)) {
        if (!call) fail(access, `${name} of a node:zlib stream must be called`);
        const [event, listener] = call.arguments;
        if (call.arguments.length !== 2 || !ts.isStringLiteralLike(event)) {
          fail(call, `${name} of a node:zlib stream takes an event name (a string literal) and a listener`);
        }
        if (!EVENTS.has(event.text)) {
          fail(event, `the '${event.text}' event of a node:zlib stream is unsupported (the compiled events are ${[...EVENTS].join(', ')})`);
        }
        overrides.set(call, () => `${textOf(access.expression)}._on_${event.text}(${textOf(listener)}, ${LISTENS.get(name)})`);
        return;
      }
      if (!MEMBERS.has(name)) {
        fail(access, `${name} of a node:zlib stream is not supported (the compiled members are on, once, addListener, ${[...MEMBERS].join(', ')})`);
      }
      if (['write', 'end', 'pipe', 'unpipe', 'pause', 'resume', 'isPaused', 'destroy', 'close'].includes(name) && !call) {
        fail(access, `${name} of a node:zlib stream must be called`);
      }
      if (!call) return;
      const args = call.arguments;
      if (args.some(ts.isSpreadElement)) fail(call, 'spread arguments are unsupported');
      const isFunction = arg => checker.getTypeAtLocation(arg).getCallSignatures().length > 0;
      if (name === 'write' && (args.length < 1 || args.length > 2 || args.length === 2 && !isFunction(args[1]))) {
        fail(call, 'write of a node:zlib stream takes a chunk and an optional callback (encodings are unsupported)');
      }
      if (name === 'end' && (args.length > 2 || args.length === 2 && !isFunction(args[1]))) {
        fail(call, 'end of a node:zlib stream takes an optional chunk and an optional callback (encodings are unsupported)');
      }
      if (name === 'write' || name === 'end') {
        // The runtime's method for the chunk's type: a string's UTF-8 bytes, a Buffer, or bytes.
        const [chunk, ...rest] = args;
        if (name === 'end' && chunk && isFunction(chunk)) {
          overrides.set(call, () => `${textOf(access.expression)}.end(undefined, ${textOf(chunk)})`);
          return;
        }
        if (!chunk) return;
        const type = checker.getTypeAtLocation(chunk);
        const nullish = ts.isStringLiteralLike(chunk) ? false : chunk.kind === ts.SyntaxKind.NullKeyword;
        let method = name;
        if (nullish && name === 'end') {
          overrides.set(call, () => `${textOf(access.expression)}.end(${['undefined', ...rest.map(textOf)].join(', ')})`);
          return;
        }
        if (type.flags & ts.TypeFlags.StringLike) method = name === 'write' ? '_writeText' : '_endText';
        else if (streamTypeName(type) === 'Buffer' || type.symbol?.name === 'Buffer') method = name === 'write' ? '_writeBuffer' : '_endBuffer';
        else if (type.symbol?.name !== 'Uint8Array') {
          fail(chunk, `a chunk written to a node:zlib stream must be a string, a Buffer or a Uint8Array (not ${checker.typeToString(type)})`);
        }
        if (method !== name) {
          overrides.set(call, () => `${textOf(access.expression)}.${method}(${args.map(textOf).join(', ')})`);
        }
      }
      if (name === 'pipe') {
        if (args.length !== 1) fail(call, 'pipe of a node:zlib stream takes the destination (options are unsupported)');
        if (!isStream(checker.getTypeAtLocation(args[0]))) {
          const type = streamTypeName(checker.getTypeAtLocation(args[0])) ?? checker.typeToString(checker.getTypeAtLocation(args[0]));
          fail(args[0], `piping a node:zlib stream to ${type} is unsupported: ${NOT_COMPILED}`);
        }
      }
      if (name === 'unpipe' && args.length) fail(call, 'unpipe of a node:zlib stream takes no destination');
      if (name === 'destroy' && args.length > 1) fail(call, 'destroy of a node:zlib stream takes an optional error');
      if (name === 'close' && args.length) undefinedError(args[0], 'close');
    }
  }
}
