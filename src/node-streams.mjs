// node:stream's Readable, Writable, Duplex, Transform and PassThrough the program constructs or
// extends, node:zlib's stream classes (`createGzip()`, `createGunzip()`, `createDeflate()`,
// `createInflate()`, `createDeflateRaw()`, `createInflateRaw()`, `createUnzip()`,
// `createBrotliCompress()`, `createBrotliDecompress()`, `createZstdCompress()`,
// `createZstdDecompress()`) and node:stream's `pipeline` and `finished` of them, rewritten to
// plain TypeScript before the program is lowered.
//
// The program is compiled with a runtime written in TypeScript next to it
// (src/node-streams-runtime.ts), a port of Node.js's Readable, Writable, Duplex, Transform,
// destroy, end-of-stream and pipeline code and of node:zlib's `ZlibBase`, so events, callbacks
// and ticks come in Node.js's order. Every stream is a `__TsrNodeStream<R, W>`: R is the type of
// the chunks its readable side gives and W of those its writable side takes. The chunk type is
// the class's type argument (`Readable<number>`, `Transform<string, Buffer>`), which the
// compiler's declarations of node:stream (src/host-node.d.ts) add: a side whose chunks are
// Buffers is in byte mode, any other type needs `objectMode: true` (or `readableObjectMode`,
// `writableObjectMode`). This pass adds the runtime to the module that uses these streams and
// rewrites:
//
// - `new Readable<T>(options)` and the others to the runtime's stream, with the options as a
//   `__TsrNodeOptions` the constructor reads and the functions of the options object
//   (`read`, `write`, `transform`, ...) as closures taking the stream (`this` in them);
// - a class extending one of them to a class extending the runtime's stream, its `super(...)`
//   call to the same options, and its hooks (`_read`, `_write`, `_final`, `_destroy`,
//   `_construct`, `_transform`, `_flush`) to methods with the runtime's parameter types;
// - each call of a hook's callback (`callback()`, `callback(error)`, `callback(null, data)`) to
//   the runtime callback's method for those arguments;
// - `createGzip(options)` and the others to the runtime's zlib stream, whose handle the host
//   layer opens with the options packed as the synchronous forms pack them (src/host.mjs);
// - `stream.on('data', listener)` (and `once`, `addListener`) to the runtime's method for the
//   event, which must be a string literal;
// - `write`, `end`, `push` and `unshift` of strings and Uint8Arrays in byte mode to the
//   runtime's functions that make the Buffer Node.js makes;
// - `pipeline(a, b, ..., callback)` of node:stream, and of node:stream/promises without the
//   callback, to the runtime's pipeline, and `finished(stream, callback)` (or
//   node:stream/promises's `finished(stream)`) to its end-of-stream;
// - the types `Readable<T>`, `Gzip`, ... to the runtime's class.
//
// Everything else of these streams and of node:stream fails at conversion.
//
// process.stdin is a stream of the same runtime (src/node-streams-stdin.ts).
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { emitNode } from './source-edits.mjs';
import { checkSetEncoding, isStdin, STDIN_MEMBERS, stdinRuntime, USES_STDIN } from './node-streams-stdin.mjs';
import { lowerConsumers, mergedFamilies, shareRuntime } from './node-streams-shared.mjs';

const RUNTIME = readFileSync(new URL('./node-streams-runtime.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '');
// `Readable.from` and streams' async iterators, for the programs that use them.
const ITERATE = readFileSync(new URL('./node-streams-iterate.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '');
// process.stdout and process.stderr as pipe destinations: a Writable that writes as
// Node.js's do when redirected to a file (synchronously), and that keeps working once a
// pipeline has ended it.
const STDIO = `const __tsrNodeStdioStreams = new Map<number, __TsrNodeStream<Buffer, Buffer>>();
function __tsrNodeStdio(descriptor: number): __TsrNodeStream<Buffer, Buffer> {
  const found = __tsrNodeStdioStreams.get(descriptor);
  if (found && !found.destroyed && !found.writableFinished) return found;
  // In Node.js a second pipeline() into a standard stream that one has ended never completes,
  // and leaves the stream ended: writing to it, as console.log does, then fails.
  if (found) throw new Error('ts-to-rust: a second pipeline() into process.stdout or process.stderr is unsupported: it never completes in Node.js, and breaks the stream');
  const options = new __TsrNodeOptions<Buffer, Buffer>(2, __tsrNodeByteOps(), __tsrNodeByteOps())._emitClose(false).writeFn(
    (_self: __TsrNodeStream<Buffer, Buffer>, chunk: Buffer, _encoding: string, callback: __TsrNodeCb<Buffer, Buffer>): void => {
      if (descriptor === 1) process.stdout.write(chunk);
      else process.stderr.write(chunk);
      callback.ok();
    });
  const stream = new __TsrNodeStream<Buffer, Buffer>(options);
  __tsrNodeStdioStreams.set(descriptor, stream);
  return stream;
}
`;

const ZLIB_MODULES = new Set(['node:zlib', 'zlib']);
const STREAM_MODULES = new Set(['node:stream', 'stream']);
const STREAM_PROMISES_MODULES = new Set(['node:stream/promises', 'stream/promises']);
// node:fs's stream constructors, and their runtime (src/node-streams-fs.ts), in parts.
const FS_MODULES = new Set(['node:fs', 'fs']);
const FILE_STREAMS = new Set(['createReadStream', 'createWriteStream']);
const FILE_RUNTIME = readFileSync(new URL('./node-streams-fs.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '').split(/^\/\/ @part (\w+)\n/mu);
const fileRuntime = parts => FILE_RUNTIME[0] + FILE_RUNTIME.slice(1).reduce((text, piece, index, pieces) =>
  index % 2 === 0 && parts.has(piece) ? text + pieces[index + 1] : text, '');
// node:readline's Interface over a stream (src/node-streams-readline.ts), in parts.
const READLINE_MODULES = new Set(['node:readline', 'readline', 'node:readline/promises', 'readline/promises']);
const READLINE_RUNTIME = readFileSync(new URL('./node-streams-readline.ts', import.meta.url), 'utf8')
  .replace(/^(?:\/\/[^\n]*\n)+/u, '').split(/^\/\/ @part (\w+)\n/mu);
const readlineRuntime = parts => READLINE_RUNTIME[0] + READLINE_RUNTIME.slice(1).reduce((text, piece, index, pieces) =>
  index % 2 === 0 && parts.has(piece) ? text + pieces[index + 1] : text, '');
// events.once of a stream (src/node-events.mjs leaves it): the listeners events.once adds, each
// removing the other.
const STREAM_ONCE = `function __tsrNodeStreamOnce<R, W>(stream: __TsrNodeStream<R, W>, event: string): Promise<void[]> {
  const list = event === 'finish' ? stream._onFinish : event === 'close' ? stream._onClose
    : event === 'drain' ? stream._onDrain : stream._onEnd;
  return new Promise<void[]>((resolve, reject) => {
    let failed = -1;
    const done = list.add((): void => {
      stream._onError.remove(failed);
      resolve([]);
    }, true, false);
    failed = stream._onError.add((error: Error): void => {
      list.remove(done);
      reject(error);
    }, true, false);
  });
}
`;
// node:zlib's stream constructors, by Node.js's mode.
const CREATORS = new Map([
  ['createDeflate', 1], ['createInflate', 2], ['createGzip', 3], ['createGunzip', 4], ['createDeflateRaw', 5],
  ['createInflateRaw', 6], ['createUnzip', 7], ['createBrotliDecompress', 8], ['createBrotliCompress', 9],
  ['createZstdCompress', 10], ['createZstdDecompress', 11],
]);
// node:zlib's stream types.
const STREAM_TYPES = new Set(['Deflate', 'Inflate', 'Gzip', 'Gunzip', 'DeflateRaw', 'InflateRaw', 'Unzip',
  'BrotliCompress', 'BrotliDecompress', 'ZstdCompress', 'ZstdDecompress', 'Zlib', 'ZlibBase', 'ZlibStream']);
// node:stream's classes, by the runtime's kind (src/node-streams-runtime.ts).
const CLASSES = new Map([['Readable', 1], ['Writable', 2], ['Duplex', 3], ['Transform', 4], ['PassThrough', 4]]);
// node:stream's types the program may name in a hook's parameters.
const CALLBACK_TYPES = new Set(['TransformCallback', 'StreamCallback']);
// The events of a readable side, a writable side and both.
const READABLE_EVENTS = ['data', 'readable', 'end', 'pause', 'resume'];
const WRITABLE_EVENTS = ['finish', 'drain', 'prefinish'];
const LISTENS = new Map([['on', false], ['addListener', false], ['once', true]]);
// The members the runtime provides (calls, then properties).
const CALLED = new Set(['write', 'end', 'push', 'unshift', 'read', 'pipe', 'unpipe', 'pause', 'resume', 'isPaused',
  'destroy', 'close', 'cork', 'uncork']);
const PROPERTIES = new Set(['destroyed', 'closed', 'errored', 'readable', 'writable', 'readableEnded', 'readableFlowing',
  'readableLength', 'readableHighWaterMark', 'readableObjectMode', 'readableDidRead', 'readableAborted', 'writableEnded',
  'writableFinished', 'writableLength', 'writableHighWaterMark', 'writableObjectMode', 'writableCorked', 'writableNeedDrain',
  'bytesWritten', 'allowHalfOpen']);
// The hooks of each class, with their options' names and parameters.
const HOOKS = new Map([
  ['_read', { option: 'read', params: ['size'] }],
  ['_write', { option: 'write', params: ['chunk', 'encoding', 'callback'] }],
  ['_final', { option: 'final', params: ['callback'] }],
  ['_destroy', { option: 'destroy', params: ['error', 'callback'] }],
  ['_construct', { option: 'construct', params: ['callback'] }],
  ['_transform', { option: 'transform', params: ['chunk', 'encoding', 'callback'] }],
  ['_flush', { option: 'flush', params: ['callback'] }],
]);
const OPTION_HOOKS = new Map([...HOOKS].map(([hook, { option }]) => [option, hook]));
const CLASS_HOOKS = new Map([
  ['Readable', ['_read', '_destroy', '_construct']],
  ['Writable', ['_write', '_final', '_destroy', '_construct']],
  ['Duplex', ['_read', '_write', '_final', '_destroy', '_construct']],
  ['Transform', ['_transform', '_flush', '_final', '_destroy', '_construct']],
  ['PassThrough', ['_transform', '_flush', '_final', '_destroy', '_construct']],
]);
// The options each class takes besides its hooks (numbers and booleans).
const NUMBER_OPTIONS = new Map([['highWaterMark', '_hwm'], ['readableHighWaterMark', '_rhwm'], ['writableHighWaterMark', '_whwm']]);
const BOOLEAN_OPTIONS = new Map([['emitClose', '_emitClose'], ['autoDestroy', '_autoDestroy'], ['allowHalfOpen', '_allowHalfOpen'],
  ['readable', '_readableSide'], ['writable', '_writableSide'], ['decodeStrings', '_decodeStrings']]);
const DUPLEX_ONLY = new Set(['readableObjectMode', 'writableObjectMode', 'readableHighWaterMark', 'writableHighWaterMark',
  'allowHalfOpen', 'readable', 'writable']);
const NOT_COMPILED = 'see docs/language/host-apis.md#node-js-streams-nodestream';

export const hasNodeStreams = text => /\bcreate(?:Deflate|Inflate|Gzip|Gunzip|DeflateRaw|InflateRaw|Unzip|BrotliCompress|BrotliDecompress|ZstdCompress|ZstdDecompress)\b/u.test(text)
  || /['"](?:node:)?stream(?:\/promises)?['"]/u.test(text) || /\bcreate(?:Read|Write)Stream\b|\bcreateInterface\b/u.test(text)
  || USES_STDIN.test(text);

const WEB_COMPRESSION = /\b(?:CompressionStream|DecompressionStream)\b/u;

// The runtime with only the handle families `families` names (`zlib`, `brotli`, `zstd`): the
// others are left out (the Brotli coders are large, and Zstandard is a C library that needs a C
// compiler). Without any, the zlib stream class goes too. With `web`, it keeps its part for
// Node.js's webstreams adapters, which src/streams.mjs builds CompressionStream and
// DecompressionStream with.
export function nodeZlibRuntime(families, web) {
  let runtime = web ? RUNTIME : RUNTIME.slice(0, RUNTIME.indexOf('// @web-adapters:'));
  if (!web && !families.zlib && !families.brotli && !families.zstd) runtime = runtime.slice(0, runtime.indexOf('// @zlib:'));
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
const typesNode = decl => /[\\/]@types[\\/]node[\\/]/u.test(decl.getSourceFile().fileName);

export function lowerNodeStreams({ program, checker, files, entry, fail, edits }) {
  const users = [];
  for (const file of files) {
    if (program.isSourceFileDefaultLibrary(file) || file.isDeclarationFile || !hasNodeStreams(file.text)) continue;
    const result = lowerFile(file);
    if (result) users.push([file, result]);
  }
  if (!users.length) return false;
  lowerConsumers({ checker, files, users, edits, lowerFile });
  // A module that sets the encoding of process.stdin makes its chunks strings everywhere.
  const modes = users.filter(([, families]) => families.stdin);
  const bytesModule = modes.find(([, families]) => families.stdin === 'bytes');
  if (bytesModule && modes.some(([, families]) => families.stdin === 'text')) {
    fail(bytesModule[0], "call process.stdin.setEncoding('utf8') in every module that uses process.stdin, or in none: the compiled chunks are of one type");
  }
  const [[file]] = users;
  const families = users.length === 1 ? users[0][1] : mergedFamilies(users.map(([, found]) => found));
  // CompressionStream and DecompressionStream (src/streams.mjs) are built on this runtime too:
  // with them, it keeps the zlib and Brotli handles.
  const web = [...files].some(other => !other.isDeclarationFile && !program.isSourceFileDefaultLibrary(other) && WEB_COMPRESSION.test(other.text));
  if (web) {
    families.zlib = true;
    families.brotli = true;
  }
  const iterate = (families.iterate ? ITERATE + '\n' : '') + (families.stdio ? STDIO : '')
    + (families.files.size ? fileRuntime(families.files) : '')
    + (families.stdin ? stdinRuntime(families.stdin) : '')
    + (families.readline.size ? readlineRuntime(families.readline) : '') + (families.once ? STREAM_ONCE : '');
  const runtime = nodeZlibRuntime(families, web) + '\n' + iterate;
  if (users.length > 1) {
    shareRuntime({ entry, users: users.map(([user]) => user), runtime, edits });
  } else {
    const at = afterImports(file);
    edits.get(file).push({ start: at, end: at, text: runtime, order: -1 });
  }
  return true;

  // `consumer`: lowered though it names no stream module, as it may use another's streams.
  function lowerFile(file, consumer) {
    // The bindings: a create function's mode, `pipeline` ('callback' or 'promise'), a zlib stream
    // type, a node:stream class, or a module namespace ('zlib', 'stream', 'promises').
    const bindings = new Map();
    const zlibImports = [];
    const streamImports = [];
    // node:fs's imports of createReadStream and createWriteStream.
    const fsImports = [];
    // node:readline's imports.
    const readlineImports = [];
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
      if (FS_MODULES.has(specifier) && !statement.importClause?.isTypeOnly) {
        const named = statement.importClause?.namedBindings;
        if (statement.importClause?.name) bindings.set(checker.getSymbolAtLocation(statement.importClause.name), { namespace: 'fs' });
        if (named && ts.isNamespaceImport(named)) bindings.set(checker.getSymbolAtLocation(named.name), { namespace: 'fs' });
        else if (named) {
          for (const element of named.elements) {
            const name = (element.propertyName ?? element.name).text;
            if (!FILE_STREAMS.has(name)) continue;
            bindings.set(checker.getSymbolAtLocation(element.name), { file: name, element });
            fsImports.push(statement);
          }
        }
        continue;
      }
      if (READLINE_MODULES.has(specifier)) {
        const clause = statement.importClause;
        if (!clause) fail(statement, `importing ${specifier} for its effects is unsupported`);
        readlineImports.push(statement);
        const named = clause.namedBindings;
        if (clause.name) bindings.set(checker.getSymbolAtLocation(clause.name), { namespace: 'readline' });
        if (named && ts.isNamespaceImport(named)) bindings.set(checker.getSymbolAtLocation(named.name), { namespace: 'readline' });
        else if (named) {
          for (const element of named.elements) {
            const name = (element.propertyName ?? element.name).text;
            if (name !== 'createInterface' && name !== 'Interface') fail(element, `node:readline's ${name} is not supported`);
            bindings.set(checker.getSymbolAtLocation(element.name), { readline: name });
          }
        }
        continue;
      }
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
          } else if (CLASSES.has(name) && !promises) {
            bindings.set(symbol, { cls: name });
          } else if ((CALLBACK_TYPES.has(name) || /Options$/u.test(name)) && !promises) {
            bindings.set(symbol, { typeOnly: name });
          } else {
            fail(element, `${specifier}'s ${name} is not supported (${NOT_COMPILED})`);
          }
        }
      }
    }
    const usesFiles = fsImports.length > 0 || /\bcreate(?:Read|Write)Stream\b/u.test(file.text);
    const usesStdin = USES_STDIN.test(file.text);
    if (!consumer && !streamImports.length && !usesFiles && !readlineImports.length && !usesStdin
        && !zlibImports.some(statement => usesStreams(statement))) return undefined;

    const overrides = new Map();
    const textOf = node => emitNode(node, inner => overrides.has(inner) ? overrides.get(inner)() : undefined);
    let brotli = false;
    let zlib = false;
    let zstd = false;
    // `Readable.from` or an async iterator of a stream (src/node-streams-iterate.ts).
    let iterate = false;
    // process.stdout or process.stderr as a pipe destination.
    let stdio = false;
    // events.once of a stream (STREAM_ONCE).
    let once = false;
    // The parts of the file stream and readline runtimes used.
    const fileParts = new Set();
    const readlineParts = new Set();
    // process.stdin: whether it is used, and whether its chunks are strings (setEncoding).
    let stdin;
    const textMode = usesStdin && checkSetEncoding({ file, checker, fail });
    // The callback parameters of hooks: symbol → { info, data } (data: `_transform` or `_flush`'s
    // callback, which takes a chunk too).
    const callbacks = new Map();
    // `this` in a function of an options object: the function → the name of its stream parameter.
    const selves = new Map();
    // The encoding parameters of hooks in object mode, which may not be read.
    const objectEncodings = new Set();
    // Insertions (a constructor a subclass did not declare).
    const insertions = [];
    // Nodes another rewrite emits itself (the parameters of hooks, rewritten calls).
    const skipped = new Set();

    // What a reference names: { create }, { pipeline }, { finished }, { type }, { cls },
    // { namespace }, or undefined.
    const meaning = node => {
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        return symbol && bindings.get(symbol);
      }
      if ((ts.isPropertyAccessExpression(node) && !node.questionDotToken) || ts.isQualifiedName(node)) {
        const left = ts.isQualifiedName(node) ? node.left : node.expression;
        const name = ts.isQualifiedName(node) ? node.right.text : node.name.text;
        const base = meaning(left);
        if (base?.namespace === 'fs') return FILE_STREAMS.has(name) ? { file: name } : undefined;
        if (base?.namespace === 'readline') {
          if (name !== 'createInterface' && name !== 'Interface') fail(node, `node:readline's ${name} is not supported`);
          return { readline: name };
        }
        if (!base?.namespace) {
          if (base?.cls === 'Readable' && name === 'from') return { from: true };
          if (base?.cls) fail(node, `${base.cls}.${name} is not supported (${NOT_COMPILED})`);
          return undefined;
        }
        if (base.namespace === 'zlib') {
          if (CREATORS.has(name)) return { create: name };
          if (STREAM_TYPES.has(name)) return { type: name };
          return undefined;
        }
        if (name === 'pipeline') return { pipeline: base.namespace === 'promises' ? 'promise' : 'callback' };
        if (name === 'finished') return { finished: base.namespace === 'promises' ? 'promise' : 'callback' };
        if (name === 'promises' && base.namespace === 'stream') return { namespace: 'promises' };
        if (CLASSES.has(name) && base.namespace === 'stream') return { cls: name };
        if ((CALLBACK_TYPES.has(name) || /Options$/u.test(name)) && base.namespace === 'stream') return { typeOnly: name };
        fail(node, `node:stream's ${name} is not supported (${NOT_COMPILED})`);
      }
      return undefined;
    };

    // ---- types ----

    const typeName = type => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
    const isBuffer = type => {
      const symbol = type?.symbol ?? type?.aliasSymbol;
      return Boolean(symbol && symbol.name === 'Buffer' && symbol.declarations?.some(nodeDeclaration));
    };
    // A stream type: { cls, R, W, zlib } (R, W: ts.Type), or undefined.
    const stdinInfo = () => {
      const chunk = textMode ? checker.getStringType() : undefined;
      return { cls: 'Readable', stdin: true, text: textMode, R: chunk, W: chunk };
    };
    const streamOf = (input, seen = new Set()) => {
      let type = input;
      if (!type || seen.has(type)) return undefined;
      seen.add(type);
      if (type.flags & ts.TypeFlags.TypeParameter) {
        const constraint = checker.getBaseConstraintOfType(type);
        if (!constraint || constraint === type) return undefined;
        return streamOf(constraint, seen);
      }
      if (type.isUnion?.()) {
        const nonNull = type.getNonNullableType();
        if (nonNull === type) return undefined;
        type = nonNull;
      }
      const symbol = type.symbol;
      if (!symbol) return undefined;
      if (symbol.declarations?.some(nodeDeclaration)) {
        if (symbol.name === 'NodeStdinStream') return stdinInfo();
        if (STREAM_TYPES.has(symbol.name)) return { cls: 'Zlib', zlib: true };
        if (CLASSES.has(symbol.name)) {
          if (symbol.declarations.some(typesNode)) {
            return { cls: symbol.name, typesNode: true };
          }
          const args = checker.getTypeArguments(type);
          const cls = symbol.name;
          if (cls === 'Transform') return { cls, R: args[1], W: args[0] };
          if (cls === 'Duplex') return { cls, R: args[0], W: args[1] };
          return { cls, R: args[0], W: args[0] };
        }
        return undefined;
      }
      if (symbol.flags & ts.SymbolFlags.Class) {
        const target = type.target ?? type;
        for (const base of checker.getBaseTypes(target) ?? []) {
          const found = streamOf(base, seen);
          if (found) return { ...found, program: true };
        }
      }
      return undefined;
    };
    const streamAt = node => {
      const info = streamOf(checker.getTypeAtLocation(node));
      if (info?.typesNode) fail(node, `streams the program builds need the compiler's node:stream declarations, which take the chunk type as a type argument; @types/node types chunks as any (remove @types/node from the program, ${NOT_COMPILED})`);
      return info;
    };
    const bytes = info => info.zlib || info.stdio || info.stdin && !info.text;
    const byteR = info => bytes(info) || isBuffer(info.R);
    const byteW = info => bytes(info) || isBuffer(info.W);
    const rText = info => bytes(info) ? 'Buffer' : typeName(info.R);
    const wText = info => bytes(info) ? 'Buffer' : typeName(info.W);
    const streamText = info => `__TsrNodeStream<${rText(info)}, ${wText(info)}>`;
    const cbText = info => `__TsrNodeCb<${rText(info)}, ${wText(info)}>`;
    const hasR = info => info.zlib || info.cls !== 'Writable';
    const hasW = info => info.zlib || info.cls !== 'Readable';

    (function visit(node) {
      if (streamImports.includes(node) || skipped.has(node)) return;
      if (ts.isImportDeclaration(node)) return;
      if (ts.isTypeReferenceNode(node)) {
        typeReference(node);
        return;
      }
      if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)) {
        const target = meaning(node.expression);
        if (target?.cls) {
          if (node.parent.token !== ts.SyntaxKind.ExtendsKeyword) fail(node, `implementing node:stream's ${target.cls} is unsupported`);
          subclass(node.parent.parent, node, target.cls);
          return;
        }
        if (node.parent.token === ts.SyntaxKind.ExtendsKeyword && streamOf(checker.getTypeAtLocation(node))?.program) {
          fail(node, 'a class extending a class that extends a node:stream class is unsupported; extend the node:stream class directly');
        }
      }
      if (ts.isForOfStatement(node) && node.awaitModifier && streamAt(node.expression)) {
        visit(node.initializer);
        visit(node.expression);
        iterated(node.expression, streamAt(node.expression));
        visit(node.statement);
        return;
      }
      if (ts.isCallExpression(node) && isAsyncIteratorAccess(node.expression) && streamAt(node.expression.expression)) {
        if (node.arguments.length) fail(node, 'a stream\'s async iterator takes no arguments');
        const stream = node.expression.expression;
        visit(stream);
        const inner = overrides.get(stream);
        const info = streamAt(stream);
        readChunks(stream, info);
        overrides.set(node, () => `__tsrNodeIterator(${inner ? inner() : textOf(stream)})`);
        return;
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && meaning(node.expression)?.from) {
        fromCall(node);
        return;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && meaning(node.right)?.cls) {
        fail(node, `instanceof node:stream's ${meaning(node.right).cls} is unsupported`);
      }
      if (ts.isNewExpression(node)) {
        const target = meaning(node.expression);
        if (target?.cls) {
          constructed(node, target.cls);
          return;
        }
      }
      if (ts.isFunctionDeclaration(node) && node.name?.text === '__tsrNodeStreamOnce' && !node.body) {
        once = true;
        overrides.set(node, () => '');
        return;
      }
      if (ts.isFunctionDeclaration(node) && node.name?.text === '__tsrNodeReadlineOnce' && !node.body) {
        readlineParts.add('once');
        overrides.set(node, () => '');
        return;
      }
      if (ts.isThisTypeNode?.(node)) return;
      if (ts.isPropertyAccessExpression(node) && isStdin(node, checker)) {
        standardInput(node);
        return;
      }
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const self = selfOf(node);
        if (self) overrides.set(node, () => self);
        return;
      }
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && callbacks.has(symbol)) {
          callbackUse(node, callbacks.get(symbol));
          return;
        }
        if (symbol && objectEncodings.has(symbol) && !ts.isParameter(node.parent)) {
          fail(node, 'in object mode Node.js passes the encoding of a write as the program gave it (undefined), which compiled streams do not keep: leave the encoding parameter unused');
        }
      }
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const target = meaning(node);
        if (target?.readline) {
          const call = node.parent;
          if (target.readline !== 'createInterface' || !ts.isCallExpression(call) || call.expression !== node || call.questionDotToken) {
            fail(node, `node:readline's ${target.readline} must be called directly`);
          }
          lineReader(call);
          for (const arg of call.arguments) visit(arg);
          return;
        }
        if (target?.file) {
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node || call.questionDotToken) fail(node, `${target.file} must be called directly`);
          fileStream(call, target.file);
          for (const arg of call.arguments) visit(arg);
          return;
        }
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
        if (target?.cls) {
          fail(node, `node:stream's ${target.cls} is supported only as a class to construct or extend (${NOT_COMPILED})`);
        }
        if (target?.namespace && target.namespace !== 'fs' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
          if (target.namespace !== 'zlib') fail(node, `node:stream is not a value in compiled code; use its classes, pipeline and finished`);
        }
      }
      if (ts.isPropertyAccessExpression(node) && isLineReader(checker.getTypeAtLocation(node.expression))) {
        const name = node.name.text;
        // node:readline/promises's question returns a promise.
        if (name === 'question' && lineReaderModule(checker.getTypeAtLocation(node.expression)).endsWith('/promises')) {
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.length !== 1) {
            fail(node, 'question of a node:readline/promises Interface takes the query (its options are unsupported)');
          }
          const [query] = call.arguments;
          visit(node.expression);
          visit(query);
          overrides.set(call, () => `${textOf(node.expression)}._ask(${textOf(query)})`);
          return;
        }
        if (LISTENS.has(name)) {
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.length !== 2 || !ts.isStringLiteralLike(call.arguments[0])) {
            fail(node, `${name} of a readline Interface takes an event name (a string literal) and a listener`);
          }
          const [event, fn] = call.arguments;
          if (!['line', 'close', 'error'].includes(event.text)) {
            fail(event, `the '${event.text}' event of a readline Interface is unsupported (line, close and error are compiled)`);
          }
          listener(fn);
          visit(node.expression);
          visit(fn);
          overrides.set(call, () => `${textOf(node.expression)}._on_${event.text}(${textOf(fn)}, ${LISTENS.get(name)})`);
          return;
        }
      }
      if (ts.isPropertyAccessExpression(node) && !ts.isTypeNode(node.parent)) {
        const declaration = checker.getSymbolAtLocation(node.name)?.declarations?.[0];
        if (declaration && nodeDeclaration(declaration) && streamAt(node.expression)) {
          member(node, streamAt(node.expression));
          if (overrides.has(node.parent)) {
            // A rewritten call: its parts were visited by the rewrite's own text.
            visit(node.expression);
            for (const arg of node.parent.arguments) visit(arg);
            return;
          }
        }
      }
      if (ts.isElementAccessExpression(node) && streamAt(node.expression)) {
        fail(node, 'a stream\'s members must be read by name');
      }
      ts.forEachChild(node, visit);
    })(file);

    if (!overrides.size && !insertions.length) return undefined;

    // The imports: node:stream's go, node:zlib's lose the names rewritten away.
    for (const statement of streamImports) overrides.set(statement, () => '');
    for (const statement of readlineImports) overrides.set(statement, () => '');
    for (const statement of new Set(fsImports)) {
      const clause = statement.importClause;
      const named = clause.namedBindings;
      const kept = named.elements.filter(element => !bindings.get(checker.getSymbolAtLocation(element.name))?.file);
      if (!kept.length && !clause.name) overrides.set(statement, () => '');
      else overrides.set(named, () => `{ ${kept.map(element => element.getText(file)).join(', ')} }`);
    }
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
    const applied = [];
    (function apply(node) {
      if (overrides.has(node)) {
        const start = node.getStart(file);
        list.push({ start, end: node.end, text: overrides.get(node)() });
        applied.push([start, node.end]);
        return;
      }
      ts.forEachChild(node, apply);
    })(file);
    for (const insertion of insertions) {
      if (applied.some(([start, end]) => insertion.at > start && insertion.at < end)) {
        fail(insertion.node, 'a class extending a node:stream class must be declared at the module level or in a function, not in an expression');
      }
      list.push({ start: insertion.at, end: insertion.at, text: insertion.text });
    }
    return { brotli, zlib, zstd, iterate, stdio, once, stdin, files: fileParts, readline: readlineParts };

    function isAsyncIteratorAccess(access) {
      return ts.isElementAccessExpression(access) && ts.isPropertyAccessExpression(access.argumentExpression)
        && access.argumentExpression.getText(file) === 'Symbol.asyncIterator';
    }

    // A stream whose chunks an async iterator reads.
    function readChunks(node, info) {
      if (!hasR(info)) fail(node, 'a Writable has no chunks to iterate');
      if (!byteR(info) && info.R.getProperty('then')) {
        fail(node, 'iterating a stream of promises is unsupported: the iterator would await each chunk');
      }
      iterate = true;
    }

    // `process.stdin`: the program's one stream of it; `isTTY` alone needs none.
    function standardInput(node) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        if (parent.name.text === 'isTTY' || parent.name.text === 'fd') return;
      }
      if (!streamOf(checker.getTypeAtLocation(node))?.stdin) {
        fail(node, 'process.stdin needs the compiler\'s declarations of Node.js, which do not fit this program with @types/node');
      }
      stdin = textMode ? 'text' : 'bytes';
      overrides.set(node, () => '__tsrNodeStdin()');
    }

    // `for await (... of stream)`: the stream's async iterator.
    function iterated(node, info) {
      readChunks(node, info);
      const inner = overrides.get(node);
      const own = () => emitNode(node, at => at !== node && overrides.has(at) ? overrides.get(at)() : undefined);
      overrides.set(node, () => `__tsrNodeIterator(${inner ? inner() : own()})`);
    }

    // `Readable.from(iterable, options?)`.
    function fromCall(call) {
      if (call.questionDotToken || call.arguments.length < 1 || call.arguments.length > 2
          || call.arguments.some(ts.isSpreadElement)) {
        fail(call, 'Readable.from takes an iterable and optional options');
      }
      const info = streamAt(call);
      if (!info || info.cls !== 'Readable') fail(call, 'Readable.from: the compiler could not tell the chunk type');
      const [source, options] = call.arguments;
      const chunk = info.R;
      const parts = chunk.isUnion?.() ? chunk.types : [chunk];
      if (parts.some(part => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
        fail(source, `Readable.from of ${typeName(chunk)} chunks is unsupported: Node.js refuses null, and compiled streams need one type`);
      }
      if (parts.some(part => part.getProperty('then'))) {
        fail(source, 'Readable.from of promises is unsupported (await them into an array first)');
      }
      const setters = [];
      let objectMode = true;
      let highWaterMark;
      if (options) {
        const literal = ts.skipParentheses(options);
        if (!ts.isObjectLiteralExpression(literal)) fail(options, 'the options of Readable.from must be an object literal');
        for (const prop of literal.properties) {
          const name = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
          if (!name || !(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))) {
            fail(prop, 'this option of Readable.from is unsupported');
          }
          const value = ts.isPropertyAssignment(prop) ? ts.skipParentheses(prop.initializer) : prop.name;
          if (name === 'objectMode') {
            if (value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.FalseKeyword) fail(value, 'objectMode must be true or false');
            objectMode = value.kind === ts.SyntaxKind.TrueKeyword;
            if (!objectMode && !isBuffer(chunk)) fail(value, 'objectMode: false of Readable.from is supported for Buffer chunks');
          } else if (name === 'highWaterMark' || name === 'emitClose' || name === 'autoDestroy') {
            const flags = name === 'highWaterMark' ? ts.TypeFlags.NumberLike : ts.TypeFlags.BooleanLike;
            if (!(checker.getTypeAtLocation(value).flags & flags)) fail(value, `${name} must be a ${name === 'highWaterMark' ? 'number' : 'boolean'} here`);
            visitAny(value);
            if (name === 'highWaterMark') highWaterMark = value;
            else setters.push([BOOLEAN_OPTIONS.get(name), value]);
          } else {
            fail(prop, `the ${name} option of Readable.from is unsupported`);
          }
        }
      }
      visitAny(source);
      iterate = true;
      const type = typeName(chunk);
      const ops = objectMode ? `__tsrNodeObjectOps<${type}>()` : '__tsrNodeByteOps()';
      const made = () => `new __TsrNodeOptions<${type}, ${type}>(1, ${ops}, ${ops})`
        + (highWaterMark ? `._hwm(${textOf(highWaterMark)})` : '')
        + setters.map(([setter, value]) => `.${setter}(${textOf(value)})`).join('');
      const sourceType = checker.getTypeAtLocation(source);
      // (The rewrite of the source itself, then what wraps it.)
      const text = () => textOf(source);
      if (sourceType.flags & ts.TypeFlags.StringLike || isBuffer(sourceType)) {
        overrides.set(call, () => `__tsrNodeFromValue<${type}>(${made()}, ${text()})`);
        return;
      }
      const defaultHwm = highWaterMark ? '' : '._hwm(1)';
      const symbol = sourceType.getSymbol();
      const library = symbol?.declarations?.some(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
      if (library && symbol.name === 'AsyncGenerator') {
        overrides.set(call, () => `__tsrNodeFromAsync<${type}>(${made()}${defaultHwm}, ${text()})`);
        return;
      }
      if (library && symbol.name === 'Generator') {
        overrides.set(call, () => `__tsrNodeFromSync<${type}>(${made()}${defaultHwm}, ${text()}, true)`);
        return;
      }
      const array = checker.isArrayType(sourceType) || checker.isTupleType(sourceType);
      if (array || library && ['Set', 'ReadonlySet', 'Map', 'ReadonlyMap', 'ArrayIterator', 'MapIterator', 'SetIterator'].includes(symbol.name)) {
        const wrap = array ? '__tsrNodeWrapArray' : '__tsrNodeWrap';
        overrides.set(call, () => `__tsrNodeFromSync<${type}>(${made()}${defaultHwm}, ${wrap}<${type}>(${text()}), false)`);
        return;
      }
      fail(source, `Readable.from of ${checker.typeToString(sourceType)} is unsupported: pass an array, a Set, a Map, a generator, an async generator, a string or a Buffer`);
    }

    function usesStreams(statement) {
      const named = statement.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        if (named.elements.some(element => CREATORS.has((element.propertyName ?? element.name).text)
            || STREAM_TYPES.has((element.propertyName ?? element.name).text))) return true;
      }
      return Boolean(statement.importClause?.name || named && ts.isNamespaceImport(named));
    }

    // `this` in a function of an options object (or an arrow in it): its stream parameter.
    function selfOf(node) {
      let at = node.parent;
      while (at) {
        if (selves.has(at)) return selves.get(at);
        if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isMethodDeclaration(at)
          || ts.isClassDeclaration(at) || ts.isClassExpression(at) || ts.isConstructorDeclaration(at)
          || ts.isGetAccessor(at) || ts.isSetAccessor(at)) return undefined;
        at = at.parent;
      }
      return undefined;
    }

    // `Readable<T>`, `Gzip` and the others as types.
    function typeReference(node) {
      const target = meaning(node.typeName);
      if (target?.readline === 'Interface') {
        overrides.set(node, () => '__TsrReadline');
        return;
      }
      if (target?.type) {
        if (node.typeArguments?.length) fail(node, `${target.type} takes no type arguments`);
        overrides.set(node, () => '__TsrNodeStream<Buffer, Buffer>');
        return;
      }
      if (target?.cls) {
        const info = streamOf(checker.getTypeFromTypeNode(node));
        if (!info || info.typesNode) streamAt(node);
        for (const arg of node.typeArguments ?? []) visitInner(arg);
        overrides.set(node, () => streamText(info));
        return;
      }
      if (target?.typeOnly) {
        fail(node, `node:stream's ${target.typeOnly} is a type of a hook's parameter or of a constructor's options; it cannot be named elsewhere`);
      }
      const symbol = checker.getSymbolAtLocation(ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName);
      const resolved = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      if (resolved && (CLASSES.has(resolved.name) || resolved.name === 'Stream') && resolved.declarations?.some(nodeDeclaration)) {
        fail(node, `node:stream's ${resolved.name} must be imported by name from node:stream (${NOT_COMPILED})`);
      }
      ts.forEachChild(node, visitInner);
    }

    function visitInner(node) {
      if (ts.isTypeReferenceNode(node)) typeReference(node);
      else ts.forEachChild(node, visitInner);
    }

    // The options for a class: `{ R, W }` from the type of the construction, and the object
    // literal (or nothing). Returns the text of the `__TsrNodeOptions`.
    function optionsText(at, cls, info, arg, overriddenHooks) {
      const kind = CLASSES.get(cls);
      const duplex = cls !== 'Readable' && cls !== 'Writable';
      const props = [];
      let objectMode;
      let readableObjectMode;
      let writableObjectMode;
      if (arg) {
        const literal = ts.skipParentheses(arg);
        if (!ts.isObjectLiteralExpression(literal)) {
          fail(arg, `the options of ${cls} must be an object literal (the compiler reads its object modes and hooks)`);
        }
        for (const prop of literal.properties) {
          if (!prop.name || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
            fail(prop, `the options of ${cls} must be named properties`);
          }
          const name = prop.name.text;
          if (OPTION_HOOKS.has(name)) {
            const hook = OPTION_HOOKS.get(name);
            if (!CLASS_HOOKS.get(cls).includes(hook)) fail(prop, `the ${name} option of ${cls} is unsupported`);
            props.push(prop);
            continue;
          }
          if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) fail(prop, `the ${name} option of ${cls} is unsupported`);
          const value = ts.isPropertyAssignment(prop) ? ts.skipParentheses(prop.initializer) : prop.name;
          if (name === 'objectMode' || name === 'readableObjectMode' || name === 'writableObjectMode') {
            if (!duplex && name !== 'objectMode') fail(prop, `${name} is an option of Duplex and Transform`);
            if (value.kind !== ts.SyntaxKind.TrueKeyword && value.kind !== ts.SyntaxKind.FalseKeyword) {
              fail(value, `${name} must be true or false: it decides the chunk type`);
            }
            const flag = value.kind === ts.SyntaxKind.TrueKeyword;
            if (name === 'objectMode') objectMode = flag;
            else if (name === 'readableObjectMode') readableObjectMode = flag;
            else writableObjectMode = flag;
            continue;
          }
          if (NUMBER_OPTIONS.has(name) || BOOLEAN_OPTIONS.has(name)) {
            if (DUPLEX_ONLY.has(name) && !duplex) fail(prop, `${name} is an option of Duplex and Transform`);
            if (name === 'decodeStrings' && !hasW(info)) fail(prop, `decodeStrings is an option of a writable stream`);
            const type = checker.getTypeAtLocation(value);
            const expected = NUMBER_OPTIONS.has(name) ? ts.TypeFlags.NumberLike : ts.TypeFlags.BooleanLike;
            if (!(type.flags & expected)) fail(value, `${name} must be a ${NUMBER_OPTIONS.has(name) ? 'number' : 'boolean'} here`);
            if (name === 'decodeStrings' && value.kind !== ts.SyntaxKind.TrueKeyword) {
              fail(value, 'decodeStrings: false gives _write strings as they were written, which compiled streams do not keep apart from Buffers');
            }
            props.push(prop);
            continue;
          }
          fail(prop, `the ${name} option of ${cls} is not supported (${NOT_COMPILED})`);
        }
      }
      // The object modes: a side whose chunks are Buffers is in byte mode.
      const rObject = readableObjectMode ?? objectMode ?? false;
      const wObject = writableObjectMode ?? objectMode ?? false;
      const side = (object, type, name) => {
        if (!object && !isBuffer(type)) {
          fail(arg ?? at, `a ${cls} of ${typeName(type)} chunks needs ${name}: true (chunks other than Buffers are objects)`);
        }
        if (object && isBuffer(type)) {
          fail(arg ?? at, `a ${cls} in object mode must name the type of its chunks (Buffers in object mode are unsupported: leave ${name} out for byte mode)`);
        }
        return object ? `__tsrNodeObjectOps<${typeName(type)}>()` : '__tsrNodeByteOps()';
      };
      const rOps = hasR(info) ? side(rObject, info.R, duplex ? 'readableObjectMode or objectMode' : 'objectMode') : undefined;
      const wOps = hasW(info) ? side(wObject, info.W, duplex ? 'writableObjectMode or objectMode' : 'objectMode') : undefined;
      if (!hasW(info) && wObject !== rObject) fail(arg ?? at, 'a Readable has no writable side');
      const hooks = new Set(overriddenHooks);
      const parts = [`new __TsrNodeOptions<${rText(info)}, ${wText(info)}>(${kind}, ${rOps ?? wOps}, ${wOps ?? rOps})`];
      if (cls === 'PassThrough' && !props.some(prop => prop.name.text === 'transform') && !hooks.has('_transform')) {
        parts.push(`.transformFn((__self: ${streamText(info)}, chunk: ${wText(info)}, encoding: string, callback: ${cbText(info)}): void => callback.okData(chunk))`);
      }
      for (const prop of props) {
        const name = prop.name.text;
        if (OPTION_HOOKS.has(name)) {
          parts.push(`.${name}Fn(${hookFunction(prop, OPTION_HOOKS.get(name), info)})`);
          if (name === 'construct') parts.push('._hasConstruct()');
          continue;
        }
        const setter = NUMBER_OPTIONS.get(name) ?? BOOLEAN_OPTIONS.get(name);
        const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
        parts.push(`.${setter}(${textOf(value)})`);
      }
      if (hooks.has('_final')) parts.push('._overridesFinal()');
      if (hooks.has('_flush')) parts.push('._overridesFlush()');
      if (hooks.has('_construct')) parts.push('._hasConstruct()');
      return parts.join('');
    }

    // A function of an options object as the closure the runtime keeps: the stream comes first
    // (`this` in a function or method).
    function hookFunction(prop, hook, info) {
      const fn = ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) ? ts.skipParentheses(prop.initializer) : undefined;
      if (!fn || !(ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) {
        fail(prop, `the ${prop.name.text} option must be a method or a function written in the options (the compiler gives it the stream as this)`);
      }
      if (fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)) {
        fail(fn, `the ${prop.name.text} option cannot be an async function or a generator: Node.js does not wait for it`);
      }
      const self = '__self';
      const params = hookParams(fn, hook, info);
      const body = ts.isBlock(fn.body) ? textOf(fn.body) : `{ ${textOf(fn.body)}; }`;
      return `(${self}: ${streamText(info)}, ${params}): void => ${body}`;
    }

    // The parameters of a hook, with the runtime's types; the callback's uses become the
    // runtime callback's methods.
    function hookParams(fn, hook, info) {
      const { params } = HOOKS.get(hook);
      if (fn.parameters.length > params.length) fail(fn.parameters[params.length], `${hook} takes ${params.length} parameters`);
      return params.map((role, index) => {
        const param = fn.parameters[index];
        let name = `__${role}`;
        if (param) {
          if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken || param.questionToken && role !== 'size') {
            fail(param, `the parameters of ${hook} must be plain names`);
          }
          name = param.name.text;
          const symbol = checker.getSymbolAtLocation(param.name);
          if (role === 'callback') {
            callbacks.set(symbol, { info, data: hook === '_transform' || hook === '_flush' });
          }
          if (role === 'encoding' && !byteW(info)) objectEncodings.add(symbol);
          skipped.add(param);
        }
        const type = role === 'size' ? 'number' : role === 'chunk' ? wText(info) : role === 'encoding' ? 'string'
          : role === 'error' ? 'Error | null' : cbText(info);
        return `${name}: ${type}`;
      }).join(', ');
    }

    // `new Readable<T>(options)` and the others.
    function constructed(node, cls) {
      const info = streamAt(node);
      if (!info || info.program) fail(node, `new ${cls}: the compiler could not tell the chunk types`);
      const args = node.arguments ?? [];
      if (args.length > 1) fail(node, `${cls} takes optional options`);
      if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
      if (args[0]) visitOptions(args[0], info);
      skipped.add(node);
      const made = () => `new ${streamText(info)}(${optionsText(node, cls, info, args[0], [])})`;
      overrides.set(node, hasOption(args[0], 'construct') ? () => `__tsrNodeStarted(${made()})` : made);
    }

    function hasOption(arg, name) {
      const literal = arg && ts.skipParentheses(arg);
      return Boolean(literal && ts.isObjectLiteralExpression(literal)
        && literal.properties.some(prop => prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === name));
    }

    // The values of an options object: their own rewrites (the hooks' bodies).
    function visitOptions(arg, info) {
      const literal = ts.skipParentheses(arg);
      if (!ts.isObjectLiteralExpression(literal)) return;
      for (const prop of literal.properties) {
        if (prop.name && OPTION_HOOKS.has(prop.name.text)) {
          const fn = ts.isMethodDeclaration(prop) ? prop : ts.isPropertyAssignment(prop) ? ts.skipParentheses(prop.initializer) : undefined;
          if (fn && (ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) {
            if (!ts.isArrowFunction(fn)) selves.set(fn, '__self');
            // Register the callback parameters before the body is visited.
            hookParams(fn, OPTION_HOOKS.get(prop.name.text), info);
            visitAny(fn.body);
          }
          continue;
        }
        if (ts.isPropertyAssignment(prop)) visitAny(prop.initializer);
      }
    }

    function visitAny(node) {
      // The main visit, for a node below one this pass rewrites.
      (function again(inner) {
        if (skipped.has(inner)) return;
        if (ts.isTypeReferenceNode(inner)) {
          typeReference(inner);
          return;
        }
        if (inner.kind === ts.SyntaxKind.ThisKeyword) {
          const self = selfOf(inner);
          if (self) overrides.set(inner, () => self);
          return;
        }
        if (ts.isNewExpression(inner) && meaning(inner.expression)?.cls) {
          constructed(inner, meaning(inner.expression).cls);
          return;
        }
        if (ts.isIdentifier(inner)) {
          const symbol = checker.getSymbolAtLocation(inner);
          if (symbol && callbacks.has(symbol)) {
            callbackUse(inner, callbacks.get(symbol));
            return;
          }
          if (symbol && objectEncodings.has(symbol) && !ts.isParameter(inner.parent)) {
            fail(inner, 'in object mode Node.js passes the encoding of a write as the program gave it (undefined), which compiled streams do not keep: leave the encoding parameter unused');
          }
        }
        if (ts.isIdentifier(inner) || ts.isPropertyAccessExpression(inner)) {
          const target = meaning(inner);
          if (target?.create || target?.pipeline || target?.finished) {
            const call = inner.parent;
            if (!ts.isCallExpression(call) || call.expression !== inner) fail(inner, 'must be called directly');
            if (target.create) created(call, target.create);
            else if (target.pipeline) pipelined(call, target.pipeline);
            else finishedCall(call, target.finished);
            for (const arg of call.arguments) again(arg);
            return;
          }
          if (target?.cls) fail(inner, `node:stream's ${target.cls} is supported only as a class to construct or extend (${NOT_COMPILED})`);
        }
        if (ts.isPropertyAccessExpression(inner) && !ts.isTypeNode(inner.parent)) {
          const declaration = checker.getSymbolAtLocation(inner.name)?.declarations?.[0];
          if (declaration && nodeDeclaration(declaration) && streamAt(inner.expression)) {
            member(inner, streamAt(inner.expression));
            if (overrides.has(inner.parent)) {
              again(inner.expression);
              for (const arg of inner.parent.arguments) again(arg);
              return;
            }
          }
        }
        ts.forEachChild(inner, again);
      })(node);
    }

    // A class extending a node:stream class.
    function subclass(cls, heritage, base) {
      if (!cls.name) fail(cls, 'a class extending a node:stream class must have a name');
      const info = streamOf(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(cls.name)));
      if (!info || info.typesNode) {
        streamAt(heritage);
        fail(heritage, `the compiler could not tell the chunk types of ${cls.name?.text ?? 'this class'}`);
      }
      if (heritage.typeArguments) for (const arg of heritage.typeArguments) visitInner(arg);
      overrides.set(heritage, () => streamText(info));
      // The hooks it overrides.
      const hooks = [];
      for (const memberNode of cls.members) {
        const name = memberNode.name && (ts.isIdentifier(memberNode.name) || ts.isPrivateIdentifier(memberNode.name)) ? memberNode.name.text : undefined;
        if (name === '_writev') fail(memberNode, `_writev is not supported (${NOT_COMPILED})`);
        if (!name || !HOOKS.has(name)) continue;
        if (!CLASS_HOOKS.get(base).includes(name) && !(base === 'Transform' || base === 'PassThrough')) {
          fail(memberNode, `${name} is not a hook of ${base}`);
        }
        if (!ts.isMethodDeclaration(memberNode) || !memberNode.body) fail(memberNode, `${name} must be a method`);
        if (memberNode.asteriskToken || memberNode.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)) {
          fail(memberNode, `${name} cannot be async or a generator: Node.js does not wait for it`);
        }
        if (['_read', '_write'].includes(name) && (base === 'Transform' || base === 'PassThrough')) {
          fail(memberNode, `overriding ${name} of a Transform is unsupported`);
        }
        hooks.push(name);
        const params = hookParams(memberNode, name, info);
        const method = memberNode;
        overrides.set(method, () => {
          const modifiers = (method.modifiers ?? []).map(modifier => modifier.getText(file)).join(' ');
          return `${modifiers ? modifiers + ' ' : ''}${name}(${params}): void ${textOf(method.body)}`;
        });
      }
      // The constructor's `super(options)`, or a constructor calling it.
      const constructor = cls.members.find(memberNode => ts.isConstructorDeclaration(memberNode) && memberNode.body);
      const text = arg => optionsText(cls, base, info, arg, hooks);
      const superCall = constructor && constructor.body.statements.find(statement => ts.isExpressionStatement(statement)
        && ts.isCallExpression(statement.expression) && statement.expression.expression.kind === ts.SyntaxKind.SuperKeyword);
      if (hooks.includes('_construct') || hasOption(superCall?.expression.arguments[0], 'construct')) {
        // Node.js schedules the construct hook in the base constructor: the compiled stream
        // schedules it once the object exists, so the rest of the construction may not call
        // anything.
        const late = [
          ...(constructor ? constructor.body.statements.filter(statement => statement !== superCall) : []),
          ...cls.members.filter(memberNode => ts.isPropertyDeclaration(memberNode) && memberNode.initializer
            && !memberNode.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)),
        ];
        for (const part of late) {
          (function look(node) {
            if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
              fail(node, 'a stream with a construct hook may not call anything in its constructor besides super(options), nor in its fields\' initializers: Node.js schedules the hook in the base constructor');
            }
            if (ts.isFunctionLike(node)) return;
            ts.forEachChild(node, look);
          })(part);
        }
        for (const ref of findReferences(checker.getSymbolAtLocation(cls.name))) {
          const parent = ref.parent;
          if (ts.isNewExpression(parent) && parent.expression === ref) {
            const inner = () => emitNode(parent, at => at !== parent && overrides.has(at) ? overrides.get(at)() : undefined);
            overrides.set(parent, () => `__tsrNodeStarted(${inner()})`);
          }
        }
      }
      if (constructor) {
        let calls = 0;
        (function find(node) {
          if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
            calls++;
            if (node.arguments.length > 1) fail(node, `${base} takes optional options`);
            if (node.arguments[0]) visitOptions(node.arguments[0], info);
            skipped.add(node);
            overrides.set(node, () => `super(${text(node.arguments[0])})`);
            return;
          }
          if (ts.isFunctionLike(node) && node !== constructor) return;
          ts.forEachChild(node, find);
        })(constructor.body);
        if (calls !== 1) fail(constructor, 'the constructor must call super once');
      } else {
        // `new Sub(options)` would pass them on: a class without a constructor is constructed
        // without arguments.
        const symbol = cls.name && checker.getSymbolAtLocation(cls.name);
        if (symbol) {
          for (const ref of findReferences(symbol)) {
            const parent = ref.parent;
            if (ts.isNewExpression(parent) && parent.expression === ref && parent.arguments?.length) {
              fail(parent, `${cls.name.text} has no constructor of its own: construct it without arguments, or give it a constructor calling super(options)`);
            }
          }
        }
        const open = cls.members.pos;
        insertions.push({ at: open, node: cls, text: `\n  constructor() { super(${text(undefined)}); }` });
      }
    }

    function findReferences(symbol) {
      const found = [];
      (function look(node) {
        if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) found.push(node);
        ts.forEachChild(node, look);
      })(file);
      return found;
    }

    // A use of a hook's callback: a call becomes the runtime callback's method for its
    // arguments, a value given where a function without parameters is expected a closure.
    function callbackUse(node, { info, data }) {
      const parent = node.parent;
      if (ts.isParameter(parent) && parent.name === node) return;
      if (ts.isCallExpression(parent) && parent.expression === node) {
        const args = parent.arguments;
        if (args.some(ts.isSpreadElement)) fail(parent, 'spread arguments are unsupported');
        if (args.length > (data ? 2 : 1)) fail(parent, `this callback takes ${data ? 'an error and a chunk' : 'an error'}`);
        const empty = arg => arg && (arg.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(arg) && arg.text === 'undefined'
          || ts.isVoidExpression(arg));
        const [error, chunk] = args.map(arg => ts.skipParentheses(arg));
        const errorKind = () => {
          if (!error || empty(error)) return 'none';
          const type = checker.getTypeAtLocation(error);
          const parts = type.isUnion() ? type.types : [type];
          const hasNull = parts.some(part => part.flags & ts.TypeFlags.Null);
          const hasUndefined = parts.some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
          const rest = parts.filter(part => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
          if (!rest.length || !rest.every(part => isErrorType(part))) {
            fail(error, `the error given to a stream's callback must be an Error (not ${checker.typeToString(type)})`);
          }
          if (hasNull && hasUndefined) fail(error, 'the error given to a stream\'s callback may be null or undefined, not both');
          return hasNull ? 'null' : hasUndefined ? 'undefined' : 'error';
        };
        const kind = errorKind();
        const cb = textOf(node);
        if (!chunk || empty(chunk)) {
          const method = kind === 'none' ? 'ok()' : kind === 'error' ? `fail(${textOf(error)})`
            : kind === 'null' ? `failMaybe(${textOf(error)})` : `failUndef(${textOf(error)})`;
          overrides.set(parent, () => `${cb}.${method}`);
          return;
        }
        if (kind === 'error' || kind === 'undefined') fail(error, 'with a chunk, the error given to a stream\'s callback must be null or an Error | null');
        const type = checker.getTypeAtLocation(chunk);
        let call;
        if (byteR(info)) {
          if (type.flags & ts.TypeFlags.StringLike) call = c => `__tsrNodeCbText(${cb}, ${c})`;
          else if (isBuffer(type)) call = c => `${cb}.okData(${c})`;
          else if (type.symbol?.name === 'Uint8Array') {
            freshBytes(chunk);
            call = c => `__tsrNodeCbBytes(${cb}, ${c})`;
          }
          else fail(chunk, `a chunk given to a byte stream's callback must be a string, a Buffer or a Uint8Array (not ${checker.typeToString(type)})`);
          if (kind === 'null') fail(error, 'an error that may be null with a chunk is supported in object mode only');
        } else {
          call = kind === 'null' ? c => `${cb}.failMaybeData(${textOf(error)}, ${c})` : c => `${cb}.okData(${c})`;
        }
        overrides.set(parent, () => call(textOf(chunk)));
        return;
      }
      // A value: given where a function without parameters is expected.
      const contextual = ts.isExpression(node) && checker.getContextualType(node);
      const signatures = contextual ? contextual.getCallSignatures() : [];
      if (signatures.length && signatures.every(signature => signature.getParameters().length === 0
          || signature.getParameters().every(param => (param.valueDeclaration && ts.isParameter(param.valueDeclaration)
            && param.valueDeclaration.dotDotDotToken)))) {
        overrides.set(node, () => `(): void => ${node.text}.ok()`);
        return;
      }
      if (signatures.length === 1 && signatures[0].getParameters().length === 1) {
        const [param] = signatures[0].getParameters();
        const type = checker.getTypeOfSymbolAtLocation(param, node);
        const parts = type.isUnion() ? type.types : [type];
        if (parts.every(part => part.flags & ts.TypeFlags.Null || isErrorType(part)) && parts.some(part => part.flags & ts.TypeFlags.Null)) {
          overrides.set(node, () => `(error: Error | null): void => ${node.text}.failMaybe(error)`);
          return;
        }
        if (parts.every(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void) || isErrorType(part))) {
          overrides.set(node, () => `(error: Error | undefined): void => ${node.text}.failUndef(error)`);
          return;
        }
      }
      fail(node, 'a stream\'s callback can be called, or given where a function without parameters or one taking an Error | null is expected; it cannot be kept or passed on otherwise');
    }

    // Node.js makes a Buffer over a Uint8Array chunk's memory; the compiled stream copies it,
    // which is the same only for an array nothing else holds.
    function freshBytes(chunk) {
      const node = ts.skipParentheses(chunk);
      const fresh = ts.isNewExpression(node)
        || ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && ['encode', 'slice', 'from'].includes(node.expression.name.text);
      if (!fresh) {
        fail(chunk, 'a Uint8Array chunk must be made where it is written (new Uint8Array(...), Uint8Array.from, slice or TextEncoder.encode): Node.js keeps a view of its memory, which compiled streams copy; write a Buffer (Buffer.from(bytes)) to keep a copy');
      }
    }

    function isErrorType(type) {
      const symbol = type.symbol;
      if (!symbol) return false;
      if (symbol.name === 'Error' || symbol.name.endsWith('Error')) return true;
      return (checker.getBaseTypes?.(type.target ?? type) ?? []).some(isErrorType);
    }

    // `process.stdout` or `process.stderr` as a pipe destination: a Writable of its own
    // (`__tsrNodeStdio`), and its stream info.
    function stdioDestination(node) {
      const bare = ts.skipParentheses(node);
      if (!ts.isPropertyAccessExpression(bare) || bare.questionDotToken || !ts.isIdentifier(bare.expression)
          || bare.expression.text !== 'process' || (bare.name.text !== 'stdout' && bare.name.text !== 'stderr')) return undefined;
      const declarations = checker.getSymbolAtLocation(bare.expression)?.declarations;
      if (!declarations?.every(decl => decl.getSourceFile().isDeclarationFile)) return undefined;
      stdio = true;
      overrides.set(node, () => `__tsrNodeStdio(${bare.name.text === 'stdout' ? 1 : 2})`);
      skipped.add(node);
      return { cls: 'Writable', stdio: true };
    }

    function isLineReader(type) {
      return lineReaderModule(type) !== undefined;
    }

    // The module of a readline Interface's type, or undefined for another type.
    function lineReaderModule(type) {
      const symbol = type?.getNonNullableType().symbol;
      if (symbol?.name !== 'Interface') return undefined;
      const found = symbol.declarations?.find(declaration => nodeDeclaration(declaration)
        && ts.isModuleBlock(declaration.parent) && READLINE_MODULES.has(declaration.parent.parent.name.text));
      return found?.parent.parent.name.text;
    }

    // `createInterface({ input, crlfDelay? })` over a stream.
    function lineReader(call) {
      const [options] = call.arguments;
      if (call.arguments.length !== 1 || !ts.isObjectLiteralExpression(options)) {
        fail(call, 'createInterface takes an object literal with input and crlfDelay');
      }
      const found = new Map();
      let output;
      let prompt;
      // `terminal: false` leaves Ctrl+C to the process.
      let cooked = false;
      for (const property of options.properties) {
        const key = property.name && ts.isIdentifier(property.name) ? property.name.text : undefined;
        if (!['input', 'crlfDelay', 'output', 'prompt', 'terminal'].includes(key)
            || !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))) {
          fail(property, 'the options of createInterface supported are input, output, prompt, crlfDelay and terminal: false');
        }
        const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (key === 'output') {
          output = stdioName(value);
          if (!output) fail(value, 'the output of createInterface must be process.stdout or process.stderr, written so');
        } else if (key === 'terminal') {
          if (value.kind !== ts.SyntaxKind.FalseKeyword) fail(value, 'terminal: true is not compiled (a terminal edits the lines itself)');
          cooked = true;
        } else if (key === 'prompt') {
          if (!ts.isStringLiteralLike(value)) fail(value, 'the prompt option of createInterface must be a string literal; use setPrompt for another');
          prompt = value.getText(file);
        } else {
          found.set(key, value);
        }
      }
      const input = found.get('input');
      if (!input) fail(options, 'createInterface needs an input stream');
      // A shorthand name's type is the variable's.
      const info = streamAt(input);
      if (!info || !hasR(info)) fail(input, 'the input of createInterface must be process.stdin or a readable stream the program builds');
      const inBytes = byteR(info);
      if (!inBytes && !(info.R.flags & ts.TypeFlags.StringLike)) fail(input, 'createInterface reads a stream of Buffers or strings');
      readlineParts.add(inBytes ? 'bytes' : 'text');
      if (output) {
        readlineParts.add('output');
        if (info.stdin && !cooked) readlineParts.add('terminal');
      }
      // crlfDelay is 100 by default; its order of evaluation is that of the literal.
      const texts = [...found].map(([key, value]) => [key, () => textOf(value)]);
      overrides.set(call, () => {
        const values = Object.fromEntries(texts.map(([key, text]) => [key, text()]));
        const reader = `__tsrNodeReadline${inBytes ? 'Bytes' : 'Text'}`;
        if (texts.length === 2 && texts[0][0] === 'crlfDelay' && !ts.isLiteralExpression(found.get('crlfDelay'))
            && !ts.isIdentifier(found.get('crlfDelay'))) {
          fail(options, 'put input before crlfDelay in createInterface\'s options');
        }
        let made = `${reader}(${values.input}, ${values.crlfDelay ?? '100'})`;
        if (prompt !== undefined) made = `${made}._withPrompt(${prompt})`;
        if (!output) return made;
        made = `__tsrNodeReadlineOutput(${made}, (__tsrText: string): void => { process.${output}.write(__tsrText); })`;
        // With a terminal on both sides Node.js reads keys, so Ctrl+C closes the interface.
        if (!info.stdin || cooked) return made;
        return `__tsrNodeReadlineTerminal(${made}, process.stdin.isTTY === true && process.${output}.isTTY === true)`;
      });
    }

    // `process.stdout` or `process.stderr`, by its name.
    function stdioName(node) {
      const bare = ts.skipParentheses(node);
      if (!ts.isPropertyAccessExpression(bare) || bare.questionDotToken || !ts.isIdentifier(bare.expression)
          || bare.expression.text !== 'process' || (bare.name.text !== 'stdout' && bare.name.text !== 'stderr')) return undefined;
      const declarations = checker.getSymbolAtLocation(bare.expression)?.declarations;
      return declarations?.every(decl => decl.getSourceFile().isDeclarationFile) ? bare.name.text : undefined;
    }

    // `createReadStream(path, options)` and `createWriteStream(path, options)`.
    function fileStream(call, name) {
      const [path, options] = call.arguments;
      if (!path || call.arguments.length > 2 || call.arguments.some(ts.isSpreadElement)) fail(call, `${name} takes a path and options`);
      if (!(checker.getTypeAtLocation(path).flags & ts.TypeFlags.StringLike)) fail(path, `${name} takes a path string`);
      const reading = name === 'createReadStream';
      let encoding;
      const found = new Map();
      const encodingOf = node => {
        if (!ts.isStringLiteralLike(node) || !/^utf-?8$/u.test(node.text)) fail(node, `${name} takes the utf8 encoding, or none`);
        encoding = 'utf8';
      };
      if (options) {
        if (ts.isStringLiteralLike(options)) encodingOf(options);
        else if (!ts.isObjectLiteralExpression(options)) fail(options, `the options of ${name} must be an object literal or an encoding`);
        else {
          const allowed = reading ? ['flags', 'encoding', 'start', 'end', 'highWaterMark'] : ['flags', 'encoding', 'start', 'highWaterMark'];
          for (const property of options.properties) {
            const key = property.name && ts.isIdentifier(property.name) ? property.name.text : undefined;
            if (!allowed.includes(key) || !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))) {
              fail(property, `the options of ${name} supported are ${allowed.join(', ')}`);
            }
            const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
            if (key === 'encoding') encodingOf(value);
            else found.set(key, value);
          }
        }
      }
      const option = (key, fallback) => found.has(key) ? textOf(found.get(key)) : fallback;
      const flags = option('flags', reading ? "'r'" : "'w'");
      const hwm = option('highWaterMark', reading ? '65536' : 'NaN');
      if (reading) {
        const text = encoding !== undefined;
        fileParts.add('read');
        if (text) fileParts.add('text');
        overrides.set(call, () => `__tsrNode${text ? 'Text' : ''}ReadStream(${textOf(path)}, ${flags}, ${option('start', '0')}, ${option('end', '-1')}, ${hwm})`);
      } else {
        fileParts.add('write');
        overrides.set(call, () => `__tsrNodeWriteStream(${textOf(path)}, ${flags}, ${option('start', found.has('start') ? '0' : '0')}, ${hwm})`);
      }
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
      const last = args.at(-1);
      const output = stdioDestination(last);
      const infoOf = arg => arg === last && output ? output : streamAt(arg);
      for (const arg of args) {
        if (!infoOf(arg)) {
          fail(arg, `pipeline of ${checker.typeToString(checker.getTypeAtLocation(arg))} is unsupported: pipeline takes node:stream and node:zlib streams (${NOT_COMPILED})`);
        }
      }
      // Whether each stream after the first takes strings converted to Buffers.
      const texts = [];
      for (let i = 0; i + 1 < args.length; i++) {
        if (!hasR(infoOf(args[i]))) fail(args[i], 'a Writable cannot be piped from: it can only be the last stream of a pipeline');
        if (!hasW(infoOf(args[i + 1]))) fail(args[i + 1], 'a Readable cannot be piped to: it can only be the first stream of a pipeline');
        texts.push(pipedText(infoOf(args[i]), infoOf(args[i + 1]), args[i + 1]));
      }
      if (callback && checker.getTypeAtLocation(callback).getCallSignatures().length === 0) {
        fail(callback, 'the last argument of pipeline must be its callback (options are unsupported)');
      }
      if (callback) undefinedError(callback, 'pipeline');
      const chain = () => args.slice(1).reduce((made, arg, index) => texts[index]
        ? `__tsrNodePipelineText(${made}, ${textOf(arg)})` : `${made}.add(${textOf(arg)})`, `__tsrNodePipelineStart(${textOf(args[0])})`);
      if (callback) overrides.set(call, () => `${chain()}.run(${textOf(callback)})`);
      else overrides.set(call, () => `${chain()}.runPromise()`);
    }

    // Whether piping `from` into `to` converts string chunks to Buffers (an object stream of
    // strings into a byte stream, whose writable side decodes strings); other differences of
    // chunk types are refused.
    function pipedText(from, to, at) {
      if (byteW(to)) {
        if (byteR(from)) return false;
        if (from.R.flags & ts.TypeFlags.String) return true;
      } else if (!byteR(from) && checker.isTypeAssignableTo(from.R, to.W)) {
        return false;
      }
      fail(at, `piping ${rText(from)} chunks into a stream of ${wText(to)} chunks is unsupported (the chunk types must match, or strings or Buffers go into a byte stream)`);
    }

    // `finished(stream, callback)`, or node:stream/promises's `finished(stream)`.
    function finishedCall(call, flavor) {
      const args = call.arguments;
      const callback = flavor === 'callback' ? args[1] : undefined;
      if (args.length !== (callback ? 2 : 1)) {
        fail(call, `finished takes a stream${flavor === 'callback' ? ' and a callback' : ''} (options are unsupported)`);
      }
      if (!streamAt(args[0])) {
        fail(args[0], `finished of ${checker.typeToString(checker.getTypeAtLocation(args[0]))} is unsupported: finished takes node:stream and node:zlib streams (${NOT_COMPILED})`);
      }
      if (callback && checker.getTypeAtLocation(callback).getCallSignatures().length === 0) {
        fail(callback, 'the second argument of finished must be its callback (options are unsupported)');
      }
      if (callback) {
        undefinedError(callback, 'finished');
        overrides.set(call, () => `__tsrNodeFinished(${textOf(args[0])}, ${textOf(callback)})`);
      } else {
        overrides.set(call, () => `__tsrNodeFinishedPromise(${textOf(args[0])})`);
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

    // A listener of the program (`function` listeners may not use `this`: it is the stream).
    function listener(arg) {
      const fn = ts.skipParentheses(arg);
      if (ts.isFunctionExpression(fn)) {
        let usesThis = false;
        (function look(node) {
          if (node.kind === ts.SyntaxKind.ThisKeyword) usesThis = true;
          if (ts.isFunctionLike(node) && !ts.isArrowFunction(node) && node !== fn) return;
          ts.forEachChild(node, look);
        })(fn.body);
        if (usesThis) fail(fn, 'a function listener of a stream may not use this (it is the stream in Node.js); use an arrow function and the stream\'s name');
      }
    }

    // A member of a stream.
    function member(access, info) {
      const name = access.name.text;
      const call = ts.isCallExpression(access.parent) && access.parent.expression === access ? access.parent : undefined;
      const recv = () => textOf(access.expression);
      const what = info.zlib ? 'a node:zlib stream' : `a ${info.cls}`;
      if (LISTENS.has(name)) {
        if (!call) fail(access, `${name} of ${what} must be called`);
        const [event, fn] = call.arguments;
        if (call.arguments.length !== 2 || !ts.isStringLiteralLike(event)) {
          fail(call, `${name} of ${what} takes an event name (a string literal) and a listener`);
        }
        const events = ['error', ...(info.stdin ? [] : ['close']), ...(hasR(info) ? READABLE_EVENTS : []), ...(hasW(info) ? WRITABLE_EVENTS : [])];
        if (!events.includes(event.text)) {
          fail(event, `the '${event.text}' event of ${what} is unsupported (the compiled events are ${events.join(', ')})`);
        }
        listener(fn);
        overrides.set(call, () => `${recv()}._on_${event.text}(${textOf(fn)}, ${LISTENS.get(name)})`);
        return;
      }
      // Lowered by src/stdio.mjs.
      if (info.stdin && name === 'isTTY') return;
      // Checked already (src/node-streams-stdin.mjs): the stream's chunks are strings.
      if (info.stdin && name === 'setEncoding' && call) {
        if (!isStdin(access.expression, checker)) fail(access, 'call setEncoding on process.stdin itself: the compiler reads from that call that the chunks are strings');
        overrides.set(call, () => '__tsrNodeStdin()');
        return;
      }
      if (info.stdin && !STDIN_MEMBERS.has(name)) {
        fail(access, `process.stdin.${name} is not supported (the compiled members are ${[...STDIN_MEMBERS].join(', ')}, on, once, addListener, setEncoding and isTTY)`);
      }
      if (!CALLED.has(name) && !PROPERTIES.has(name) && !HOOKS.has(name)) {
        fail(access, `${name} of ${what} is not supported (the compiled members are on, once, addListener, ${[...CALLED, ...PROPERTIES].join(', ')}; ${NOT_COMPILED})`);
      }
      if (HOOKS.has(name)) return;
      if (CALLED.has(name) && !call) fail(access, `${name} of ${what} must be called`);
      if (!call) return;
      const args = call.arguments;
      if (args.some(ts.isSpreadElement)) fail(call, 'spread arguments are unsupported');
      const isFunction = arg => checker.getTypeAtLocation(arg).getCallSignatures().length > 0;
      const empty = arg => arg.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(arg) && arg.text === 'undefined';
      // end's callback gets Node.js's error or null: a `resolve` of a `Promise<void>`, whose
      // parameter cannot take it, is called without one.
      const endCallback = node => {
        const [signature] = checker.getTypeAtLocation(node).getCallSignatures();
        const [parameter] = signature?.getParameters() ?? [];
        const type = parameter && checker.getTypeOfSymbolAtLocation(parameter, node);
        const plain = type && (type.isUnion() ? type.types : [type]).some(part => part.flags & ts.TypeFlags.Void);
        return plain ? `__tsrNodePlainCallback(${textOf(node)})` : textOf(node);
      };
      if (name === 'write' || name === 'end' || name === 'push' || name === 'unshift') {
        const byte = name === 'push' || name === 'unshift' ? byteR(info) : byteW(info);
        let [chunk, encoding, callback] = args;
        if (encoding && isFunction(encoding)) {
          callback = encoding;
          encoding = undefined;
        }
        if (name === 'end' && chunk && isFunction(chunk)) {
          if (args.length > 1) fail(call, 'end takes a chunk and a callback');
          overrides.set(call, () => `${recv()}._endWith(${endCallback(chunk)})`);
          return;
        }
        if ((name === 'push' || name === 'unshift') && callback) fail(call, `${name} takes a chunk and an optional encoding`);
        if (name === 'write' && !chunk) fail(call, 'write takes a chunk');
        if (callback && name === 'write') {
          const fn = ts.skipParentheses(callback);
          if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) {
            fail(callback, 'the callback of write must be a function written in the call: Node.js counts the writes that share one callback function together');
          }
        }
        if (encoding) {
          if (!ts.isStringLiteralLike(encoding)) fail(encoding, 'the encoding must be a string literal');
          if (!byte) fail(encoding, 'an encoding is for strings written to a byte stream');
        }
        if (chunk && empty(chunk)) {
          if (name === 'end') {
            overrides.set(call, () => `${recv()}._endWith(${callback ? endCallback(callback) : ''})`);
            return;
          }
          if (name === 'write') fail(chunk, 'write of null throws in Node.js (ERR_STREAM_NULL_VALUES); write a chunk');
          if (chunk.kind !== ts.SyntaxKind.NullKeyword) fail(chunk, `${name}(undefined) is unsupported`);
          overrides.set(call, () => `${recv()}.${name}(null)`);
          return;
        }
        const rest = callback ? `, ${name === 'end' ? endCallback(callback) : textOf(callback)}` : '';
        if (!chunk) {
          overrides.set(call, () => `${recv()}._endWith(${callback ? endCallback(callback) : ''})`);
          return;
        }
        let type = checker.getTypeAtLocation(chunk);
        const Name = name[0].toUpperCase() + name.slice(1);
        // `push(c)` with `c: string | null` ends the stream for null.
        const orEnd = byte && name === 'push' && type.isUnion() && type.types.some(part => part.flags & ts.TypeFlags.Null)
          && !type.types.some(part => part.flags & ts.TypeFlags.Undefined);
        if (orEnd) type = checker.getNonNullableType(type);
        const text = (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.StringLike);
        if (byte) {
          if (text) {
            if (orEnd) {
              if (encoding && !['utf8', 'utf-8'].includes(encoding.text.toLowerCase())) {
                fail(encoding, 'push of a string or null takes the utf8 encoding');
              }
              overrides.set(call, () => `__tsrNodePushTextOrEnd(${recv()}, ${textOf(chunk)})`);
            } else if (encoding && !['utf8', 'utf-8'].includes(encoding.text.toLowerCase())) {
              overrides.set(call, () => `${recv()}.${name}(Buffer.from(${textOf(chunk)}, ${textOf(encoding)})${rest})`);
            } else {
              overrides.set(call, () => `__tsrNode${Name}Text(${recv()}, ${textOf(chunk)}${rest})`);
            }
          } else if (isBuffer(type)) {
            if (encoding || callback) overrides.set(call, () => `${recv()}.${name}(${textOf(chunk)}${rest})`);
          } else if (type.symbol?.name === 'Uint8Array' && !orEnd) {
            if (!info.zlib) freshBytes(chunk);
            overrides.set(call, () => `__tsrNode${Name}Bytes(${recv()}, ${textOf(chunk)}${rest})`);
          } else {
            fail(chunk, `a chunk of ${what} in byte mode must be a string, a Buffer or a Uint8Array (not ${checker.typeToString(type)})`);
          }
        } else if (encoding) {
          fail(encoding, 'an object-mode stream takes no encoding');
        }
        return;
      }
      if (name === 'pipe') {
        if (args.length < 1 || args.length > 2) fail(call, `pipe of ${what} takes the destination and optional options`);
        const output = stdioDestination(args[0]);
        const dest = output ?? streamAt(args[0]);
        if (!dest) {
          fail(args[0], `piping ${what} to ${checker.typeToString(checker.getTypeAtLocation(args[0]))} is unsupported: the destination must be a node:stream or node:zlib stream (${NOT_COMPILED})`);
        }
        if (!hasW(dest)) fail(args[0], 'a Readable cannot be piped to');
        const text = pipedText(info, dest, args[0]);
        let end = true;
        if (args[1]) {
          const options = ts.skipParentheses(args[1]);
          if (!ts.isObjectLiteralExpression(options) || options.properties.some(prop => !ts.isPropertyAssignment(prop)
              || prop.name.getText(file) !== 'end' || ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(prop.initializer.kind))) {
            fail(args[1], 'the options of pipe must be { end: true } or { end: false }');
          }
          end = !options.properties.some(prop => prop.initializer.kind === ts.SyntaxKind.FalseKeyword);
        }
        // Node.js never ends process.stdout and process.stderr from pipe(), and gives them
        // back, to listen to for instance.
        if (output) {
          if (!ts.isExpressionStatement(call.parent)) fail(call, 'the process stream pipe() returns cannot be used; call pipe as a statement');
          end = false;
        }
        if (text) overrides.set(call, () => `__tsrNodePipeText(${recv()}, ${textOf(args[0])}, ${end})`);
        else if (!end || args[1]) overrides.set(call, () => `${recv()}.${end ? 'pipe' : '_pipeNoEnd'}(${textOf(args[0])})`);
        return;
      }
      if (name === 'unpipe') {
        if (args.length > 1) fail(call, 'unpipe takes an optional destination');
        if (args[0]) {
          if (!streamAt(args[0])) fail(args[0], 'unpipe takes a stream');
          overrides.set(call, () => `${recv()}._unpipeOne(${textOf(args[0])})`);
        }
        return;
      }
      if (name === 'destroy' && args.length > 1) fail(call, `destroy of ${what} takes an optional error (the callback is unsupported)`);
      if (name === 'close' && args.length) undefinedError(args[0], 'close');
    }
  }
}
