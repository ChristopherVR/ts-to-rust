// WHATWG streams the program constructs (`new ReadableStream(...)`, `WritableStream`,
// `TransformStream`, `DecompressionStream`).
//
// The program is compiled with a streams runtime written in TypeScript next to it
// (src/streams-runtime.ts), which follows Node.js's implementation promise for promise, so the
// job ordering is Node.js's. This pass adds the runtime to the module that uses streams and
// renames the standard library's stream types and constructors to the runtime's classes. The
// underlying source, sink or transformer written in a constructor call becomes the runtime's
// canonical shape: each callback is marked synchronous or asynchronous (`startSync`,
// `pullAsync`, ...) by its return type, since Node.js resolves a promise with a callback's
// result, which takes two more jobs when the result is a promise.
//
// Fails at conversion: byte streams and BYOB readers, sources and strategies other than object
// literals in the call, `signal` options and the writable controller's `signal`, transferring
// streams, `CompressionStream`, streams in more than one module, and a program that also reads
// fetch bodies as streams (`response.body` is the host's own stream).
import { readFileSync } from 'node:fs';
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
  ['UnderlyingSource', 'write the underlying source as an object literal in the ReadableStream constructor call'],
  ['UnderlyingDefaultSource', 'write the underlying source as an object literal in the ReadableStream constructor call'],
  ['UnderlyingByteSource', 'byte streams are unsupported'],
  ['UnderlyingSink', 'write the underlying sink as an object literal in the WritableStream constructor call'],
  ['Transformer', 'write the transformer as an object literal in the TransformStream constructor call'],
  ['CompressionStream', 'CompressionStream is unsupported: Node.js compresses with its own zlib build, whose output no Rust crate reproduces (see the Compression section of docs/language/host-apis.md)'],
]);
// The members the runtime provides, by the standard library interface.
const MEMBERS = {
  ReadableStream: ['locked', 'cancel', 'getReader', 'pipeThrough', 'pipeTo', 'tee', 'values'],
  ReadableStreamDefaultReader: ['read', 'releaseLock', 'closed', 'cancel'],
  ReadableStreamDefaultController: ['desiredSize', 'close', 'enqueue', 'error'],
  WritableStream: ['locked', 'abort', 'close', 'getWriter'],
  WritableStreamDefaultWriter: ['closed', 'desiredSize', 'ready', 'abort', 'close', 'releaseLock', 'write'],
  WritableStreamDefaultController: ['error'],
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
  if (bodies) fail(bodies, 'a program that constructs streams cannot also read a fetch body as a stream (response.body is the host\'s own stream)');
  if (users.size > 1) {
    const [, second] = users;
    fail(second, 'streams used in more than one module are unsupported; keep the code that uses streams in one module');
  }
  const [file] = users;
  const list = edits.get(file);
  const replace = (node, text) => list.push({ start: node.getStart(file), end: node.end, text });
  const insert = (at, text, order = 0) => list.push({ start: at, end: at, text, order });
  let discarded = 0;

  // An underlying source, sink or transformer: its callbacks in the canonical shape.
  const callbacks = (kind, literal, inject) => {
    if (!literal || !ts.isObjectLiteralExpression(literal)) {
      fail(literal, `the ${KINDS[kind]} of a ${kind} must be an object literal written in the constructor call`);
    }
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
      if (usesThis) fail(usesThis, `the ${name} callback of a ${KINDS[kind]} cannot use ${usesThis.getText(file)}`);
      // Synchronous or returning a promise, by its return type.
      const type = ts.isMethodDeclaration(prop)
        ? checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(prop))
        : (() => {
            const signatures = checker.getTypeAtLocation(ts.isShorthandPropertyAssignment(prop) ? prop.name : fn).getCallSignatures();
            if (signatures.length !== 1) fail(prop, `the ${name} callback must be a function`);
            return checker.getReturnTypeOfSignature(signatures[0]);
          })();
      const promised = parts => parts.every(part => checker.getPromisedTypeOfPromise(part)
        || part.symbol?.name === 'PromiseLike');
      const parts = type.isUnion() ? type.types : [type];
      let mode;
      if (promised(parts)) mode = 'Async';
      else if (parts.every(part => part.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined))) mode = 'Sync';
      else if (parts.some(part => checker.getPromisedTypeOfPromise(part))) {
        fail(prop, `the ${name} callback must always return a promise or never return one`);
      } else mode = 'Sync';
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
      const type = checker.getTypeAtLocation(node);
      if (!(type.flags & ts.TypeFlags.Undefined)) fail(node, 'a queuing strategy must be an object literal written in the call');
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
      if (name === 'signal') fail(prop, 'the signal option of pipeTo and pipeThrough is unsupported');
      if (!['preventClose', 'preventAbort', 'preventCancel'].includes(name)) fail(prop, `the pipe option ${name ?? '...'} is unsupported`);
    }
  };

  // The type arguments of a constructed stream, as written or inferred.
  const typeArguments = (node, count) => {
    const type = checker.getTypeAtLocation(node);
    const args = checker.getTypeArguments(type).slice(0, count);
    if (args.length !== count || args.some(arg => anyIn(arg))) {
      fail(node, `give ${node.expression.getText(file)} its chunk type (new ${node.expression.getText(file)}<T>(...)); a stream of any is unsupported`);
    }
    return args.map(arg => typeText(arg, node));
  };

  (function visit(node) {
    if (ts.isIdentifier(node)) {
      const name = libraryName(node);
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
        if (args[0]) callbacks(name, args[0], false);
        strategy(args[1], types[0]);
        if (args.length > 2) fail(args[2], `${name} takes a source and a strategy`);
        for (const arg of args) ts.forEachChild(arg, visit);
        return;
      }
      if (name === 'TransformStream') {
        const types = typeArguments(node, 2);
        constructor(types);
        if (args[0]) callbacks(name, args[0], true);
        else insert(node.end - 1, '{ transformSync: (chunk, controller) => controller.enqueue(chunk) }');
        strategy(args[1], types[0]);
        strategy(args[2], types[1]);
        if (args.length > 3) fail(args[3], 'TransformStream takes a transformer and two strategies');
        for (const arg of args) ts.forEachChild(arg, visit);
        return;
      }
      if (name === 'DecompressionStream') {
        const [format] = args;
        if (!format || !ts.isStringLiteralLike(format) || !DECOMPRESSION_FORMATS.has(format.text)) {
          fail(format ?? node, 'DecompressionStream takes a literal format: \'gzip\', \'deflate\' or \'deflate-raw\'');
        }
        replace(node.expression, NAMES.get(name));
        replace(format, String(DECOMPRESSION_FORMATS.get(format.text)));
        return;
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && libraryName(node.expression.expression) === 'ReadableStream' && node.expression.name.text === 'from') {
      // TypeScript's DOM library does not declare it, and Node.js's own types are not the
      // library's, so no checked program reaches it: it is not provided.
      fail(node, 'ReadableStream.from is unsupported');
    }
    if (ts.isPropertyAccessExpression(node)) {
      const owner = interfaceOf(checker.getTypeAtLocation(node.expression));
      if (owner) {
        const member = node.name.text;
        if (owner === 'WritableStreamDefaultController' && member === 'signal') {
          fail(node.name, 'the signal of a WritableStreamDefaultController is unsupported');
        }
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

  const at = afterImports(file);
  insert(at, RUNTIME + '\n', -1);
  return true;
}
