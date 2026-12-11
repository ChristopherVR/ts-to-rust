// The host platform layer, front end (see docs/language/host-apis.md).
//
// Host APIs that are not ECMAScript (`atob`, `structuredClone`, Web Crypto) lower to `host` IR
// operations, implemented by runtime modules under native/src/host/ on vetted crates (see
// native/src/emitter/host.rs for the operations and the crates). Only the forms listed here
// are recognized, by the standard library declarations the checker resolves them to; anything
// else about a host object fails at conversion.
//
// The target is a host with these APIs (as Node.js is): feature detection of them
// (`typeof globalThis.crypto`, `crypto?.getRandomValues`) folds to present, while other
// non-ECMAScript globals stay absent (see `hostTypeof` in transpile.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;

// Host objects by their standard library interface, and their members (`typeof` results).
const HOST_TYPES = new Map([
  ['Crypto', { type: 'host<crypto>', members: { subtle: 'object', getRandomValues: 'function', randomUUID: 'function' } }],
  ['SubtleCrypto', { type: 'host<subtle>', members: { digest: 'function', importKey: 'function', encrypt: 'function',
    decrypt: 'function', sign: 'function', verify: 'function' } }],
  ['CryptoKey', { type: 'host<cryptokey>', members: {} }],
]);
// Host globals and their `typeof`; objects name their interface in HOST_TYPES.
const HOST_GLOBALS = new Map([
  ['crypto', { typeof: 'object', interface: 'Crypto' }],
  ['atob', { typeof: 'function' }],
  ['btoa', { typeof: 'function' }],
  ['structuredClone', { typeof: 'function' }],
]);
const USAGES = { encrypt: 1, decrypt: 2, sign: 4, verify: 8, deriveKey: 16, deriveBits: 32, wrapKey: 64, unwrapKey: 128 };
const TYPED = new Map([['Uint8Array', 'typed<u8>'], ['Uint32Array', 'typed<u32>'], ['Int32Array', 'typed<i32>']]);

export function createHost(ctx) {
  const { checker, fail, isDefaultLibrary } = ctx;
  const strip = node => ctx.stripAssertions(node);

  const libraryDeclared = symbol => Boolean(symbol?.declarations?.length)
    && symbol.declarations.every(decl => isDefaultLibrary(decl.getSourceFile()));
  // The host interface a checked type is (by its standard library declaration), if any.
  function hostInterface(type) {
    const symbol = type?.aliasSymbol ?? type?.getSymbol?.() ?? type?.symbol;
    return symbol && HOST_TYPES.has(symbol.name) && libraryDeclared(symbol) ? symbol.name : undefined;
  }
  const isArrayBuffer = type => {
    const symbol = type?.getSymbol?.() ?? type?.symbol;
    return symbol?.name === 'ArrayBuffer' && libraryDeclared(symbol) && !type.isUnion?.();
  };
  const interfaceAt = node => hostInterface(checker.getNonNullableType(checker.getTypeAtLocation(node)));
  // The host interface of a value that cannot be null or undefined.
  const definedInterfaceAt = node => hostInterface(checker.getTypeAtLocation(node));
  // `globalThis` itself (a local of that name would have a declaration).
  const isGlobalThis = node => ts.isIdentifier(node) && node.text === 'globalThis'
    && !checker.getSymbolAtLocation(node)?.declarations?.length;

  // The host global a node reads (`crypto`, `globalThis.crypto`), if any.
  function globalName(node) {
    node = strip(node);
    while (ts.isNonNullExpression(node)) node = strip(node.expression);
    if (ts.isIdentifier(node)) {
      return HOST_GLOBALS.has(node.text) && libraryDeclared(checker.getSymbolAtLocation(node)) ? node.text : undefined;
    }
    if (ts.isPropertyAccessExpression(node) && isGlobalThis(strip(node.expression)) && HOST_GLOBALS.has(node.name.text)) {
      return node.name.text;
    }
    return undefined;
  }

  // `typeof` of a chain of names from the global object (`['crypto', 'subtle']`): 'object' or
  // 'function' for host APIs, undefined when the layer does not know the path.
  function typeofPath(names) {
    const global = HOST_GLOBALS.get(names[0]);
    if (!global) return undefined;
    let result = global.typeof;
    let current = global.interface;
    for (const name of names.slice(1)) {
      const member = current && HOST_TYPES.get(current).members[name];
      if (!member) return undefined;
      result = member;
      current = name === 'subtle' ? 'SubtleCrypto' : undefined;
    }
    return result;
  }

  // Whether a pure read is a host object or a method of one (always truthy), for conditions
  // such as `crypto?.getRandomValues` or `globalThis.crypto && ...`.
  function truthy(node) {
    node = strip(node);
    if (!ctx.isPure(node)) return undefined;
    if (globalName(node)) return true;
    if (definedInterfaceAt(node)) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const owner = definedInterfaceAt(node.expression);
      if (owner && HOST_TYPES.get(owner).members[node.name.text]) return true;
    }
    return undefined;
  }

  // `typeof` of a member of a host object read through a pure expression
  // (`typeof crypto.subtle`, `typeof crypto?.getRandomValues`).
  function memberTypeof(node) {
    node = strip(node);
    if (!ts.isPropertyAccessExpression(node) || !ctx.isPure(node)) return undefined;
    const owner = definedInterfaceAt(node.expression);
    return owner ? HOST_TYPES.get(owner).members[node.name.text] : undefined;
  }

  // The compiler type of a checked type the host layer represents.
  function valueType(type) {
    const name = hostInterface(type);
    if (name) return HOST_TYPES.get(name).type;
    // An `ArrayBuffer` is only ever made by a host operation in compiled code, and only read
    // through one view (see `bufferView`): its bytes.
    if (isArrayBuffer(type)) return 'typed<u8>';
    return undefined;
  }

  const host = (op, args, type) => ({ type, ir: { kind: 'host', op, args } });

  function lower(node, locals, expected, what) {
    // A shorthand property (`{ name: 'AES-CBC', iv }`) names a local.
    const value = ts.isShorthandPropertyAssignment(node) ? ctx.shorthandValue(node, locals) : ctx.expression(strip(node), locals);
    if (expected === 'bytes') {
      if (value.type === 'typed<u8>') return ctx.coerce(value, 'bytes', node);
      if (value.type === 'bytes') return value.ir;
      fail(node, `${what} must be a Uint8Array`);
    }
    if (value.type !== expected) fail(node, `${what} must be ${expected === 'text' ? 'a string' : expected}, got ${value.type}`);
    return value.ir;
  }

  // An object literal's properties by name (no spreads, methods or computed names).
  function literalProperties(node, what, allowed) {
    node = strip(node);
    if (!ts.isObjectLiteralExpression(node)) return undefined;
    const properties = new Map();
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
        fail(property, `${what}: only plain named properties are supported`);
      }
      if (!allowed.includes(property.name.text)) fail(property, `${what}: the ${property.name.text} parameter is unsupported`);
      properties.set(property.name.text, ts.isPropertyAssignment(property) ? property.initializer : property);
    }
    return properties;
  }

  // An algorithm name given as a string literal or `{ name: '...' }` (normalized as Web
  // Crypto's case-insensitive matching does), with the object's other properties.
  function literalAlgorithm(node, what, allowed) {
    const literal = strip(node);
    let nameNode = literal;
    let properties = new Map();
    if (ts.isObjectLiteralExpression(literal)) {
      properties = literalProperties(literal, what, ['name', ...allowed]);
      nameNode = properties.get('name') && !ts.isShorthandPropertyAssignment(properties.get('name')) && strip(properties.get('name'));
    }
    if (!nameNode || !ts.isStringLiteralLike(nameNode)) fail(node, `${what}: the algorithm name must be a string literal`);
    return { name: nameNode.text.toUpperCase(), properties };
  }

  function usageBits(node) {
    const list = strip(node);
    if (!ts.isArrayLiteralExpression(list)) fail(node, 'importKey: key usages must be an array literal of strings');
    let bits = 0;
    for (const element of list.elements) {
      const usage = strip(element);
      if (!ts.isStringLiteralLike(usage) || !(usage.text in USAGES)) fail(element, 'importKey: unknown key usage');
      bits |= USAGES[usage.text];
    }
    return { kind: 'literal', type: 'f64', value: String(bits) };
  }

  // `crypto.subtle.method(...)` on a lowered `subtle` receiver.
  function subtleCall(node, method, receiver, locals) {
    const args = node.arguments;
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    const promise = inner => `promise<${inner}>`;
    if (method === 'digest') {
      if (args.length !== 2) fail(node, 'digest takes an algorithm and data');
      const algorithm = strip(args[0]);
      const properties = literalProperties(algorithm, 'digest', ['name']);
      const name = properties ? properties.get('name') : algorithm;
      if (!name) fail(algorithm, 'digest: the algorithm needs a name');
      return host('digest', [receiver, lower(name, locals, 'text', 'the digest algorithm'),
        lower(args[1], locals, 'bytes', 'digest data')], promise('typed<u8>'));
    }
    if (method === 'importKey') {
      if (args.length !== 5) fail(node, 'importKey takes a format, key data, an algorithm, extractable and usages');
      const format = strip(args[0]);
      if (!ts.isStringLiteralLike(format) || format.text !== 'raw') fail(args[0], "importKey: only the 'raw' format is supported");
      const keyData = lower(args[1], locals, 'bytes', 'importKey key data');
      const { name, properties } = literalAlgorithm(args[2], 'importKey', ['hash']);
      if (name === 'AES-CBC') {
        if (properties.has('hash')) fail(args[2], 'importKey: AES-CBC takes no hash');
        return host('importAesCbc', [receiver, keyData, lower(args[3], locals, 'bool', 'extractable'), usageBits(args[4])],
          promise('host<cryptokey>'));
      }
      if (name === 'HMAC') {
        const hashNode = properties.get('hash');
        if (!hashNode) fail(args[2], 'importKey: HMAC needs a hash');
        const hashProperties = literalProperties(hashNode, 'importKey hash', ['name']);
        const hash = hashProperties ? hashProperties.get('name') : hashNode;
        if (!hash) fail(hashNode, 'importKey: the hash needs a name');
        return host('importHmac', [receiver, keyData, lower(hash, locals, 'text', 'the HMAC hash'),
          lower(args[3], locals, 'bool', 'extractable'), usageBits(args[4])], promise('host<cryptokey>'));
      }
      fail(args[2], `importKey: the ${name} algorithm is not supported by the host layer`);
    }
    if (method === 'encrypt' || method === 'decrypt') {
      if (args.length !== 3) fail(node, `${method} takes an algorithm, a key and data`);
      const { name, properties } = literalAlgorithm(args[0], method, ['iv']);
      if (name !== 'AES-CBC') fail(args[0], `${method}: the ${name} algorithm is not supported by the host layer`);
      if (!properties.has('iv')) fail(args[0], `${method}: AES-CBC needs an iv`);
      const iv = lower(properties.get('iv'), locals, 'bytes', 'the iv');
      return host(method === 'encrypt' ? 'encryptAesCbc' : 'decryptAesCbc', [receiver, iv,
        lower(args[1], locals, 'host<cryptokey>', 'the key'), lower(args[2], locals, 'bytes', `${method} data`)], promise('typed<u8>'));
    }
    if (method === 'sign' || method === 'verify') {
      if (args.length !== (method === 'sign' ? 3 : 4)) fail(node, `${method} takes an algorithm, a key${method === 'verify' ? ', a signature' : ''} and data`);
      const { name } = literalAlgorithm(args[0], method, []);
      if (name !== 'HMAC') fail(args[0], `${method}: the ${name} algorithm is not supported by the host layer`);
      const key = lower(args[1], locals, 'host<cryptokey>', 'the key');
      if (method === 'sign') {
        return host('signHmac', [receiver, key, lower(args[2], locals, 'bytes', 'sign data')], promise('typed<u8>'));
      }
      return host('verifyHmac', [receiver, key, lower(args[2], locals, 'bytes', 'the signature'),
        lower(args[3], locals, 'bytes', 'verify data')], promise('bool'));
    }
    fail(node, `crypto.subtle.${method} is not supported by the host layer`);
  }

  // `new Uint8Array(buffer, offset?, length?)` of an ArrayBuffer: the buffer's bytes (a copy is
  // exact because the buffer has no other reference that could make a second view).
  function bufferView(node, locals) {
    const args = node.arguments ?? [];
    const source = strip(args[0]);
    if (ts.isIdentifier(source)) {
      const symbol = checker.getSymbolAtLocation(source);
      const declaration = symbol?.valueDeclaration;
      const scope = declaration && ts.findAncestor(declaration, ancestor => ts.isFunctionLike(ancestor) && ancestor !== declaration
        || ts.isSourceFile(ancestor));
      let uses = 0;
      (function scan(child) {
        if (ts.isIdentifier(child) && child !== declaration?.name && checker.getSymbolAtLocation(child) === symbol) {
          const parent = child.parent;
          if (!(ts.isPropertyAccessExpression(parent) && parent.expression === child && parent.name.text === 'byteLength')) uses++;
        }
        ts.forEachChild(child, scan);
      })(scope ?? source.getSourceFile());
      if (uses !== 1) fail(source, 'a view of an ArrayBuffer read more than once would share its memory; view it once');
      // Each binding of the buffer is viewed once: no loop or closure between the view and the
      // declaration (a declaration inside the loop is a fresh binding each time).
      const contains = at => at.pos <= declaration.pos && declaration.end <= at.end;
      for (let at = node.parent; at && !contains(at); at = at.parent) {
        if (ts.isIterationStatement(at, false) || ts.isFunctionLike(at)) {
          fail(source, 'a view of an ArrayBuffer made in a loop or closure would share its memory; view it once');
        }
      }
    } else if (!ts.isCallExpression(source) && !ts.isAwaitExpression(source)) {
      fail(source, 'a view of an ArrayBuffer needs a fresh buffer or a local read once');
    }
    const bytes = lower(source, locals, 'typed<u8>', 'the buffer');
    if (args.length === 1) return bytes.kind === 'variable' ? host('bufferAll', [bytes], 'typed<u8>') : { type: 'typed<u8>', ir: bytes };
    if (ctx.insideCaughtBlock(node)) fail(node, 'a view of an ArrayBuffer with an offset (a RangeError out of bounds) inside a try block with a catch clause is unsupported');
    const offset = lower(args[1], locals, 'f64', 'the offset');
    if (args.length === 2) return host('bufferFrom', [bytes, offset], 'typed<u8>');
    return host('bufferRange', [bytes, offset, lower(args[2], locals, 'f64', 'the length')], 'typed<u8>');
  }

  // The typed array `crypto.getRandomValues(x)` changes in place, if a node is that call.
  function randomFillTarget(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
        || node.expression.name.text !== 'getRandomValues' || node.arguments.length !== 1) return undefined;
    return interfaceAt(node.expression.expression) === 'Crypto' ? strip(node.arguments[0]) : undefined;
  }

  function expression(node, locals) {
    const name = globalName(node);
    if (name === 'crypto') return host('crypto', [], 'host<crypto>');
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'subtle' && interfaceAt(node.expression) === 'Crypto') {
      return host('subtle', [lower(node.expression, locals, 'host<crypto>', 'the crypto object')], 'host<subtle>');
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Uint8Array'
        && libraryDeclared(checker.getSymbolAtLocation(node.expression)) && node.arguments?.length
        && isArrayBuffer(checker.getTypeAtLocation(node.arguments[0]))) {
      return bufferView(node, locals);
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = globalName(node.expression);
    if (callee === 'atob' || callee === 'btoa') {
      if (node.arguments.length !== 1) fail(node, `${callee} takes one string`);
      return host(callee, [lower(node.arguments[0], locals, 'text', `the ${callee} argument`)], 'text');
    }
    if (callee === 'structuredClone') {
      if (node.arguments.length !== 1) fail(node, 'structuredClone options are unsupported');
      const value = ctx.expression(strip(node.arguments[0]), locals);
      return { type: value.type, ir: { kind: 'host', op: 'structuredClone', args: [value.ir] } };
    }
    const target = node.expression;
    if (!ts.isPropertyAccessExpression(target)) return undefined;
    const owner = interfaceAt(target.expression);
    if (!owner) return undefined;
    if (node.questionDotToken || target.questionDotToken) fail(node, 'optional calls of host methods are unsupported');
    const method = target.name.text;
    if (owner === 'Crypto') {
      const crypto = lower(target.expression, locals, 'host<crypto>', 'the crypto object');
      if (method === 'randomUUID' && !node.arguments.length) return host('randomUUID', [crypto], 'text');
      if (method === 'getRandomValues' && node.arguments.length === 1) {
        // As a value: of a fresh typed array (a local changes in place as a statement).
        const array = strip(node.arguments[0]);
        if (!ts.isNewExpression(array) || !ts.isIdentifier(array.expression) || !TYPED.has(array.expression.text)) {
          fail(node, 'crypto.getRandomValues as a value needs a fresh typed array (new Uint8Array(n)); fill a local as a statement');
        }
        const value = ctx.expression(array, locals);
        return host('getRandomValues', [crypto, value.ir], value.type);
      }
      fail(node, `crypto.${method} is not supported by the host layer`);
    }
    if (owner === 'SubtleCrypto') {
      return subtleCall(node, method, lower(target.expression, locals, 'host<subtle>', 'crypto.subtle'), locals);
    }
    fail(node, `${owner}.${method} is not supported by the host layer`);
  }

  // `crypto.getRandomValues(local)` as a statement: fills the local typed array in place.
  function update(node, locals, changeableLocal) {
    const array = randomFillTarget(node);
    if (!array) return undefined;
    const target = changeableLocal(array, 'getRandomValues', locals);
    if (!target || !['typed<u8>', 'typed<u32>', 'typed<i32>'].includes(target.local.type)) {
      fail(array, 'getRandomValues fills a local Uint8Array, Uint32Array or Int32Array (or a parameter the function changes)');
    }
    const crypto = lower(node.expression.expression, locals, 'host<crypto>', 'the crypto object');
    return [{ kind: 'hostupdate', op: 'getRandomValues', name: target.local.name, args: [crypto] }];
  }

  return { typeofPath, memberTypeof, truthy, valueType, expression, update, randomFillTarget };
}
