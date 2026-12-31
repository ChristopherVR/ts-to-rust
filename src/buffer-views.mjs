// ArrayBuffers shared by views of several kinds (docs/language/bytes.md#shared-arraybuffers).
//
// By default a typed array is its elements (`Vec<f32>` for a Float32Array) and an ArrayBuffer is
// its bytes. A program that needs more of JavaScript's buffer model, a typed array of another
// kind over a buffer (`new Float32Array(u8.buffer)`), a view over part of a buffer, `transfer`,
// a resizable buffer, a SharedArrayBuffer or `Atomics`, makes the kinds it involves views: every
// value of such a kind is a handle to a view of a shared buffer (native/src/host/views.rs), and
// every ArrayBuffer is a handle to its bytes. Like sharing (docs/language/sharing.md), this is
// decided for the whole program, per kind: lowering asks for a kind where the owned model cannot
// follow (`requestView`), and the program is lowered again with that kind a view. A program that
// needs no views lowers exactly as before.

const KINDS = new Map([['Uint8Array', 'u8'], ['Uint8ClampedArray', 'u8c'], ['Int8Array', 'i8'], ['Uint16Array', 'u16'],
  ['Int16Array', 'i16'], ['Uint32Array', 'u32'], ['Int32Array', 'i32'], ['Float16Array', 'f16'], ['Float32Array', 'f32'],
  ['Float64Array', 'f64'], ['BigInt64Array', 'i64'], ['BigUint64Array', 'u64'], ['DataView', 'view']]);
const SIZES = { u8: 1, u8c: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f16: 2, f32: 4, f64: 8, i64: 8, u64: 8, view: 1 };
const BUFFER = 'host<arraybuffer>';
// BigInt64Array and BigUint64Array: their elements are bigints.
const BIG = new Set(['i64', 'u64']);
// The kinds `Atomics` works on.
const INTEGER = new Set(['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'i64', 'u64']);
const ATOMICS = new Set(['load', 'store', 'add', 'sub', 'and', 'or', 'xor', 'exchange', 'compareExchange', 'notify', 'wait', 'isLockFree']);
// Methods that change a typed array, DataView or ArrayBuffer in place.
const WRITES = new Set(['set', 'fill', 'copyWithin', 'reverse', 'sort', 'transfer', 'transferToFixedLength', 'resize', 'grow',
  'setInt8', 'setUint8', 'setInt16', 'setUint16', 'setInt32', 'setUint32', 'setFloat16', 'setFloat32', 'setFloat64',
  'setBigInt64', 'setBigUint64']);
// Operations that detach or shrink a buffer, after which a view can be out of bounds.
const SHRINKS = new Set(['transfer', 'transferToFixedLength', 'resize']);
// Methods that only read a typed array, without calling back into the program.
const READS = new Set(['join', 'indexOf', 'lastIndexOf', 'includes', 'toString', 'toLocaleString', 'at', 'toReversed', 'toSorted',
  'with', 'keys', 'values', 'entries']);
// Methods that read a typed array and call a callback for its elements.
const CALLBACKS = new Set(['forEach', 'map', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex',
  'findLast', 'findLastIndex']);

// The compiler kind of a typed array or DataView kind (as sharing names it): `typed<f32>`.
export const viewKindName = kind => `typed<${kind}>`;
// The host type of a view of `kind`.
const viewType = kind => `host<view_${kind === 'view' ? 'data' : kind}>`;
// The kind a view's host type holds (`f32`, `view` for a DataView), if it is one.
export const viewKindOf = type => {
  const match = /^host<view_([a-z0-9]+)>$/u.exec(type ?? '');
  return match && (match[1] === 'data' ? 'view' : match[1]);
};

// The handles a union may hold (`Uint8Array | ArrayBuffer`), in the order of its members (the same
// as VIEW_HANDLES in native/src/types.rs).
export const VIEW_HANDLES = [BUFFER, ...['u8', 'u8c', 'i8', 'u16', 'i16', 'u32', 'i32', 'f16', 'f32', 'f64', 'i64', 'u64', 'view'].map(viewType)];

export function createBufferViews(ctx) {
  const { ts, checker, fail, viewKinds } = ctx;
  const K = ts.SyntaxKind;
  const enabled = viewKinds.size > 0;
  const host = (op, args, type) => ({ type, ir: { kind: 'host', op, args } });
  const none = () => ({ kind: 'undefined', type: 'optionalnumber' });
  const literal = value => ({ kind: 'literal', type: 'f64', value: String(value) });
  const strip = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
      || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression?.(node)) node = node.expression;
    return node;
  };
  let bindCount = 0;

  // A kind the owned model cannot follow here: lower the program again with it a view.
  function request(node, kinds, message) {
    const missing = kinds.filter(kind => !viewKinds.has(viewKindName(kind)));
    try {
      fail(node, message);
    } catch (error) {
      if (missing.length) error.viewKinds = missing.map(viewKindName);
      throw error;
    }
  }

  // Runs an owned-model lowering that may find JavaScript's sharing of bytes it cannot follow. If
  // it fails and sharing cannot help, the program is tried again with `kinds` as views, and keeps
  // this failure if that fails too.
  function otherwise(kinds, lower) {
    try {
      return lower();
    } catch (error) {
      const missing = kinds.filter(kind => kind && kind !== 'buffer' && !viewKinds.has(viewKindName(kind)));
      if (missing.length && error instanceof Error && !error.viewKinds) {
        error.viewFallback = [...error.viewFallback ?? [], ...missing.map(viewKindName)];
      }
      throw error;
    }
  }
  const unsupported = (node, kinds, message) => otherwise(kinds, () => fail(node, message));

  const library = type => type?.symbol?.declarations?.every(decl => ctx.isDefaultLibrary(decl.getSourceFile()));
  const isBufferName = name => name === 'ArrayBuffer' || name === 'SharedArrayBuffer';
  // The typed array kind (`f32`, `view` for a DataView) of a checked type, or `buffer` for an
  // ArrayBuffer or SharedArrayBuffer (or `ArrayBufferLike`).
  function kindOfType(type) {
    if (!type) return undefined;
    if (type.isUnion?.()) {
      const parts = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
      if (parts.length && parts.every(part => isBufferName(part.symbol?.name) && library(part))) {
        return parts.length === type.types.length ? 'buffer' : undefined;
      }
      // (`Uint8Array<ArrayBuffer> | Uint8Array<ArrayBufferLike>`: one kind.)
      const [kind, ...others] = new Set(type.types.map(part => kindOfType(part)));
      return others.length ? undefined : kind;
    }
    const name = type.symbol?.name;
    if (!library(type)) return undefined;
    if (isBufferName(name)) return 'buffer';
    return KINDS.get(name);
  }
  const kindAt = node => kindOfType(checker.getTypeAtLocation(node));
  const isView = kind => kind && kind !== 'buffer' && viewKinds.has(viewKindName(kind));
  const elementType = kind => BIG.has(kind) ? 'bigint' : 'f64';

  // The value type of a checked type in a program with views: an ArrayBuffer handle, or a view
  // of a kind that is one.
  function valueType(type) {
    if (!enabled) return undefined;
    const kind = kindOfType(type);
    if (kind === 'buffer') return BUFFER;
    return isView(kind) ? viewType(kind) : undefined;
  }

  // The kinds to make views for a union of several of ArrayBuffer, typed arrays and DataView,
  // as sharing names them.
  function unionKinds(type) {
    const kinds = type?.isUnion?.() ? type.types.map(part => kindOfType(part)).filter(Boolean) : [];
    return kinds.length > 1 && kinds.some(kind => kind === 'buffer' || kind === 'view') ? kinds.map(kind => viewKindName(kind === 'buffer' ? 'u8' : kind)) : [];
  }
  // The members of a union that holds buffers or views, as its value type names them.
  const handles = type => {
    const members = ctx.unionOf(type);
    return members?.some(member => VIEW_HANDLES.includes(member)) ? members : undefined;
  };
  // A value of a union, read by the member it holds: one of `members`, where a guard left only those.
  const byMember = (value, type, read, members = handles(value.type)) => ({ type, ir: ctx.read(value, members, read) });
  // The value of a union of `members` that an expression has where TypeScript narrowed it to them.
  function unionValue(node, locals, members) {
    const value = ctx.expression(node, locals);
    const inner = ctx.definedOf(value.type);
    const held = inner && handles(inner) ? { type: inner, ir: { kind: 'unwrap', value: value.ir } } : value;
    if (!members.every(member => handles(held.type)?.includes(member))) {
      fail(node, `a union of ArrayBuffers and views of them is read as ${held.type} here, which is unsupported`);
    }
    return held;
  }

  // `u.byteLength`, `u.byteOffset`, `u.buffer`, `u.length` and `u[i]` of a union of buffers and
  // views (`Uint8Array | ArrayBuffer`), where every member has the property.
  function unionRead(node, locals) {
    const link = node.questionDotToken && ctx.plainLink?.(node);
    if (node.questionDotToken && !link) return undefined;
    const type = checker.getTypeAtLocation(node.expression);
    const members = handles(ctx.heldType(link ? checker.getNonNullableType(type) : type));
    if (!members) return undefined;
    // (A typed array beside a view: a view too.)
    const owned = members.map(member => ctx.typedOf(member)).filter(Boolean);
    if (owned.length) request(node, owned, 'a union of views of shared ArrayBuffers and other typed arrays needs those to be views');
    const every = test => members.every(test);
    if (ts.isElementAccessExpression(node)) {
      if (!every(member => viewKindOf(member) && viewKindOf(member) !== 'view' && !BIG.has(viewKindOf(member)))) return undefined;
      const bindings = [];
      const value = unionValue(node.expression, locals, members);
      const view = { type: value.type, ir: bind(bindings, value.ir) };
      const key = bind(bindings, number(node.argumentExpression, locals, 'a typed array index'));
      const read = byMember(view, 'optionalnumber', member => host('views.get', [member.ir, key], 'optionalnumber').ir, members);
      return { type: read.type, ir: wrap(bindings, read.ir) };
    }
    const member = node.name.text;
    const views = every(viewKindOf);
    const read = member === 'byteLength' && every(part => VIEW_HANDLES.includes(part))
      ? ['f64', part => host(part.type === BUFFER ? 'views.buffer_length' : 'views.byte_length', [part.ir], 'f64').ir]
      : member === 'byteOffset' && views ? ['f64', part => host('views.byte_offset', [part.ir], 'f64').ir]
        : member === 'buffer' && views ? [BUFFER, part => host('views.buffer', [part.ir], BUFFER).ir]
          : member === 'length' && every(part => viewKindOf(part) ? viewKindOf(part) !== 'view'
            : part !== BUFFER && ctx.lengthOf({ type: part })) ? ['f64', part => viewKindOf(part.type)
              ? host('views.length', [part.ir], 'f64').ir : ctx.lengthOf(part)] : undefined;
    if (!read) return undefined;
    return byMember(unionValue(node.expression, locals, members), ...read, members);
  }

  const number = (node, locals, what) => {
    const value = ctx.expression(node, locals);
    if (value.type !== 'f64') fail(node, `${what} must be a number`);
    return value.ir;
  };
  const bigint = (node, locals, what) => {
    const value = ctx.expression(node, locals);
    if (value.type !== 'bigint') fail(node, `${what} must be a bigint`);
    return value.ir;
  };
  // An element value: a bigint for a BigInt64Array or BigUint64Array, else a number.
  const elementValue = (kind, node, locals, what) => BIG.has(kind) ? bigint(node, locals, what) : number(node, locals, what);
  // An optional numeric argument: `undefined` when absent or `undefined`.
  const optional = (node, locals, what) => {
    if (!node) return none();
    const value = ctx.expression(node, locals);
    if (value.type === 'undefined') return none();
    if (value.type === 'optionalnumber') return value.ir;
    if (value.type !== 'f64') fail(node, `${what} must be a number`);
    return { kind: 'some', value: value.ir };
  };
  const handle = (node, locals, expected, what) => {
    const value = ctx.expression(node, locals);
    // A new typed array the owned model made (`view.map(...)`) becomes a view.
    if (value.type.startsWith('typed<')) awaitedOnce(value, node);
    const made = viewKindOf(expected) && value.type === `typed<${viewKindOf(expected)}>` && fromValue(viewKindOf(expected), value, node);
    if (made) return made.ir;
    if (value.type !== expected) fail(node, `${what} must be ${expected === BUFFER ? 'an ArrayBuffer' : 'a view'}, got ${value.type}`);
    return value.ir;
  };

  // A promise of bytes a host function made (`blob.bytes()`) holds them as an owned array, which
  // each `await` would turn into another view, where JavaScript gives every `await` one object.
  // Only awaiting a new promise is exact: nothing else can await it.
  function awaitedOnce(value, node) {
    let ir = value.ir;
    while (ir && ['unwrap', 'some', 'group'].includes(ir.kind)) ir = ir.value;
    if (ir?.kind === 'await' && ir.value?.kind !== 'host') {
      fail(node, 'every await of a promise shares its bytes in JavaScript; await the call that makes the promise, or keep the bytes it gives');
    }
  }

  // A view of `kind` a typed array local can take: from another view, from an owned array.
  function fromValue(kind, value, node) {
    const source = viewKindOf(value.type);
    if (source) {
      if (source === 'view') fail(node, 'a typed array is built from numbers');
      if (BIG.has(source) !== BIG.has(kind)) fail(node, 'a BigInt64Array or BigUint64Array is built from bigints only');
      const elements = BIG.has(kind) ? host('views.bigints:Construct', [value.ir], 'array<bigint>')
        : host('views.numbers:Construct', [value.ir], 'array<f64>');
      return host('views.from:' + kind, [elements.ir], viewType(kind));
    }
    if (BIG.has(kind)) {
      return value.type === 'array<bigint>' || /^typed<(i64|u64)>$/u.test(value.type)
        ? host('views.from:' + kind, [value.ir], viewType(kind)) : undefined;
    }
    if (value.type === 'array<f64>' || /^typed<(u8|u8c|i8|u16|i16|u32|i32|f16|f32|f64)>$/u.test(value.type)) {
      return host('views.from:' + kind, [value.ir], viewType(kind));
    }
    return undefined;
  }

  // `{ maxByteLength }`, the options of a resizable ArrayBuffer or growable SharedArrayBuffer:
  // the maximum, or `undefined` for a fixed-length one.
  function maxOption(node, locals) {
    if (!node) return none();
    const options = strip(node);
    if (!ts.isObjectLiteralExpression(options) || options.properties.some(property => !ts.isPropertyAssignment(property)
        || !ts.isIdentifier(property.name) || property.name.text !== 'maxByteLength')) {
      fail(node, 'the options of an ArrayBuffer must be an object literal with only maxByteLength');
    }
    const max = options.properties[0];
    return max ? optional(max.initializer, locals, 'maxByteLength') : none();
  }

  // `new XArray(...)` or `new DataView(...)` of a kind that is a view.
  function construct(node, kind, locals) {
    const args = node.arguments ?? [];
    if (args.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments are unsupported');
    const name = node.expression.text;
    if (kind === 'view') {
      const buffer = handle(args[0], locals, BUFFER, 'the DataView buffer');
      return host('views.over:data', [buffer, optional(args[1], locals, 'the byte offset'), optional(args[2], locals, 'the byte length')],
        viewType(kind));
    }
    if (!args.length) return host('views.alloc:' + kind, [literal(0)], viewType(kind));
    const first = kindAt(args[0]);
    if (first === 'buffer') {
      const buffer = handle(args[0], locals, BUFFER, 'the buffer');
      return host('views.over:' + kind, [buffer, optional(args[1], locals, 'the byte offset'), optional(args[2], locals, 'the length')],
        viewType(kind));
    }
    if (args.length > 1) fail(node, `${name} takes a buffer when it has an offset`);
    if (checker.getTypeAtLocation(args[0]).flags & ts.TypeFlags.NumberLike) {
      return host('views.alloc:' + kind, [number(args[0], locals, 'a typed array length')], viewType(kind));
    }
    // A union of a buffer and views or arrays (`Uint8Array | ArrayBuffer`): the buffer is viewed,
    // the elements of the others copied.
    const members = handles(ctx.heldType(checker.getTypeAtLocation(args[0])));
    if (members) {
      const read = member => member.type === BUFFER ? host('views.over:' + kind, [member.ir, none(), none()], viewType(kind))
        : fromValue(kind, member, args[0]);
      if (members.every(type => read({ type, ir: none() }))) {
        return byMember(unionValue(args[0], locals, members), viewType(kind), member => read(member).ir, members);
      }
      // (Views, Buffers and arrays without a buffer among them: the numbers of the member held.)
      if (members.includes(BUFFER)) fail(args[0], `${name} of a union takes numbers, typed arrays and ArrayBuffers`);
    }
    if (first && first !== 'buffer') {
      const value = ctx.expression(args[0], locals);
      const made = fromValue(kind, value, args[0]);
      if (made) return made;
    }
    // An array, a Set or another iterable: the elements as the owned model converts them.
    const owned = ctx.ownedTyped(node, locals);
    return fromValue(kind, owned, node) ?? fail(node, `${name} is built from a length, a buffer, numbers or another typed array`);
  }

  // Whether a call runs code that may write a view: a method that changes one, a host function
  // that writes bytes, or the program's own code.
  function callWrites(call) {
    const callee = strip(call.expression);
    if (ts.isPropertyAccessExpression(callee) && WRITES.has(callee.name.text) && kindAt(callee.expression)) return true;
    if (ts.isPropertyAccessExpression(callee) && ['getRandomValues', 'encodeInto'].includes(callee.name.text)) return true;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Atomics'
        && !['load', 'isLockFree', 'notify', 'wait'].includes(callee.name.text)) return true;
    const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    const declarations = symbol?.declarations ?? [];
    // Host functions that the compiler's runtimes declare (`__tsrInflaterWrite`) run no program code.
    const hostFunction = decl => ts.isFunctionDeclaration(decl) && !decl.body && /^__tsr/u.test(decl.name?.text ?? '');
    return !declarations.length || declarations.some(decl => !ctx.isDefaultLibrary(decl.getSourceFile()) && !hostFunction(decl));
  }

  // Whether running `root` may write the elements of a view or the bytes of a buffer: a write
  // through one, a method that changes one, or a call of the program's own code.
  function mayWrite(root) {
    let found = false;
    const visit = child => {
      if (found) return;
      if ((ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
          || ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))) {
        const target = strip(ts.isBinaryExpression(child) ? child.left : child.operand);
        if (ts.isElementAccessExpression(target) && kindAt(target.expression)) found = true;
      }
      if ((ts.isCallExpression(child) || ts.isNewExpression(child)) && callWrites(child)) found = true;
      // A closure's body counts too: a callback the statement passes may run in it.
      ts.forEachChild(child, visit);
    };
    visit(root);
    return found;
  }

  // Whether the program can detach or shrink a buffer (`transfer`, `resize`,
  // `structuredClone(x, { transfer })`), after which a view can lose elements.
  let shrinks;
  function canShrink() {
    if (shrinks !== undefined) return shrinks;
    shrinks = false;
    const visit = child => {
      if (shrinks) return;
      if (ts.isPropertyAccessExpression(child) && SHRINKS.has(child.name.text) && kindAt(child.expression) === 'buffer') shrinks = true;
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)
          && ['structuredClone', 'postMessage'].includes(child.expression.text) && child.arguments.length > 1) shrinks = true;
      ts.forEachChild(child, visit);
    };
    for (const file of ctx.sourceFiles()) visit(file);
    return shrinks;
  }

  // A typed array view read whole (iterated, spread, logged, joined, ...) is a copy of its
  // elements when nothing can write them between the copy and the read. A callback method
  // whose callback may write reads each element when its turn comes instead.
  function snapshot(value, node) {
    // (A union of them is read only as bytes, by a host function.)
    const kind = value.type === BUFFER ? 'buffer' : viewKindOf(value.type) ?? (handles(value.type) && 'union');
    if (!kind) return value;
    let at = node;
    while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
    const parent = at.parent;
    // The view constructors and methods lowered here take the handle itself.
    if (ts.isNewExpression(parent) && ts.isIdentifier(parent.expression)
        && (isView(KINDS.get(parent.expression.text)) || isBufferName(parent.expression.text))) return value;
    const call = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(at) ? parent : undefined;
    const callee = call && strip(call.expression);
    // `Object.prototype.toString.call(x)` reads the handle's tag.
    if (callee && ts.isPropertyAccessExpression(callee) && callee.name.text === 'call') return value;
    if (callee && ts.isPropertyAccessExpression(callee)
        && (callee.name.text === 'set' && isView(kindAt(callee.expression)) || ctx.randomFillTarget(call)
          || ts.isIdentifier(callee.expression) && callee.expression.text === 'Atomics' && ATOMICS.has(callee.name.text))) return value;
    // What runs between the copy and the read: nothing for a spread or a template (read where
    // they stand); the later arguments of a call; a method's arguments.
    let later;
    let operation = 'values';
    let method;
    // `for (const x of view)` reads the view live (see `forOf`).
    if (ts.isForOfStatement(parent) && parent.expression === at && !parent.awaitModifier && !['buffer', 'view', 'union'].includes(kind)
        && ts.isVariableDeclarationList(parent.initializer) && parent.initializer.declarations.length === 1
        && ts.isIdentifier(parent.initializer.declarations[0].name)) return value;
    if (ts.isForOfStatement(parent) && parent.expression === at) later = [parent.statement];
    else if (ts.isSpreadElement(parent)) later = [];
    else if (ts.isTemplateSpan(parent)) {
      later = [];
      operation = 'join';
    } else if (call) {
      later = call.arguments.slice(call.arguments.indexOf(at) + 1);
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? `${callee.expression.text}.${callee.name.text}` : '';
      // console output shows an out-of-bounds view as empty; JSON shows `{}`.
      if (name.startsWith('console.') || name === 'JSON.stringify') operation = undefined;
      if (name === 'String') operation = 'join';
      if (ts.isNewExpression(call) && KINDS.has(name)) operation = 'Construct';
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === at
        && (READS.has(parent.name.text) || CALLBACKS.has(parent.name.text)) && ts.isCallExpression(parent.parent)) {
      method = parent.name.text;
      later = [...parent.parent.arguments];
      operation = method === 'toString' ? 'join' : method;
    }
    if (!later) return value;
    // A host function's byte argument (a `BufferSource`): the bytes the view covers.
    const bytes = call && takesBytes(at);
    if (kind === 'union' && !bytes && operation === 'values' && !method && !call) return numbersOf(value, node, later);
    if (!bytes && ['buffer', 'view', 'union'].includes(kind)) return value;
    if (later.some(mayWrite) || call && callWrites(call)) {
      if (method && CALLBACKS.has(method) && !bytes) {
        if (canShrink()) {
          fail(node, `${method} over a typed array that shares its ArrayBuffer reads each element when its turn comes, and this`
            + ' program can detach or shrink buffers (transfer, resize), after which JavaScript passes undefined for the elements'
            + ' it no longer has; read the elements one at a time');
        }
        return host(`views.live:${kind}|${method}`, [value.ir], `typed<${kind}>`);
      }
      fail(node, 'reading a typed array that shares its ArrayBuffer copies its elements, and this statement may write them'
        + ' (through a view, a changing method or the program\'s own functions); read the elements one at a time');
    }
    if (bytes) return viewBytes(value) ?? value;
    const check = !operation ? '' : operation === 'Construct' ? '|Construct' : `|%TypedArray%.prototype.${operation}`;
    return host(`views.copy:${kind}${check}`, [value.ir], `typed<${kind}>`);
  }

  // Whether running `root` may change an array of numbers: an element or its length assigned, or a
  // method that changes one.
  function mayChangeArray(root) {
    if (ts.isDeleteExpression(root) || ts.isBinaryExpression(root) && ts.isAssignmentOperator(root.operatorToken.kind) && !ts.isIdentifier(strip(root.left))
        || (ts.isPrefixUnaryExpression(root) || ts.isPostfixUnaryExpression(root)) && !ts.isIdentifier(strip(root.operand))
          && (root.operator === K.PlusPlusToken || root.operator === K.MinusMinusToken)
        || ts.isCallExpression(root) && ts.isPropertyAccessExpression(strip(root.expression))
          && ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin'].includes(strip(root.expression).name.text)) return true;
    return Boolean(ts.forEachChild(root, mayChangeArray));
  }

  // Whether `root` waits, and other code runs meanwhile.
  function suspends(root) {
    return ts.isAwaitExpression(root) || ts.isYieldExpression(root) || ts.isForOfStatement(root) && Boolean(root.awaitModifier)
      || Boolean(ts.forEachChild(root, suspends));
  }

  // The numbers of a union of views and arrays of numbers (`Uint8Array | number[]`), iterated or
  // spread: a copy, where nothing can write them meanwhile.
  function numbersOf(value, node, later) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const members = handles(ctx.heldType(type));
    if (!members?.every(member => viewKindOf(member) && viewKindOf(member) !== 'view' && !BIG.has(viewKindOf(member))
        || member === 'array<f64>')) return value;
    if (later.some(root => mayWrite(root) || suspends(root) || members.includes('array<f64>') && mayChangeArray(root))) {
      fail(node, 'iterating a union of typed arrays that share their ArrayBuffers copies the elements, and this statement may write them'
        + '; narrow it first, or read the elements one at a time');
    }
    return byMember(value, 'array<f64>', member => member.type === 'array<f64>' ? member.ir
      : host('views.numbers:%TypedArray%.prototype.values', [member.ir], 'array<f64>').ir, members);
  }

  // Whether a call argument is declared as bytes of any view (`BufferSource`,
  // `ArrayBufferView`), rather than as elements.
  function takesBytes(argument) {
    const expected = checker.getContextualType(argument);
    const parts = expected?.isUnion?.() ? expected.types : expected ? [expected] : [];
    return parts.some(part => ['ArrayBuffer', 'SharedArrayBuffer', 'ArrayBufferView'].includes(part.symbol?.name)
      || part.aliasSymbol?.name === 'BufferSource' || part.aliasSymbol?.name === 'AllowSharedBufferSource');
  }

  function bind(bindings, value) {
    const name = '__tsr_view' + bindCount++;
    bindings.push({ kind: 'bind', name, value });
    return { kind: 'variable', name };
  }
  const wrap = (bindings, ir) => bindings.reduceRight((then, binding) => ({ ...binding, then }), ir);

  // `view[i] = v`, `view[i] += v`, `view[i]++` of a typed array view: the key and the view are
  // held across the read and the write. As a statement, the write ends it.
  function update(node, locals, asStatement = false) {
    if (!enabled) return undefined;
    const binary = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind);
    const increment = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
    if (!binary && !increment) return undefined;
    const left = strip(binary ? node.left : node.operand);
    if (!ts.isElementAccessExpression(left) || left.questionDotToken) return undefined;
    const kind = kindAt(left.expression);
    if (!isView(kind)) return undefined;
    if (kind === 'view') fail(left, 'a DataView has no elements; use its set methods');
    const op = binary ? ts.tokenToString(node.operatorToken.kind) : node.operator === K.PlusPlusToken ? '+=' : '-=';
    if (['&&=', '||=', '??='].includes(op)) fail(node, `${op} on an element of a typed array that shares its ArrayBuffer is unsupported`);
    const big = BIG.has(kind);
    const type = elementType(kind);
    const bindings = [];
    const view = bind(bindings, handle(left.expression, locals, viewType(kind), 'the typed array'));
    const key = bind(bindings, number(left.argumentExpression, locals, 'a typed array index'));
    const one = big ? { kind: 'literal', type: 'bigint', value: '1' } : literal(1);
    const write = value => host('views.set', [view, key, value], 'void').ir;
    const finish = (stored, result) => {
      if (asStatement) return { type: 'void', ir: wrap(bindings, write(stored)) };
      bindings.at(-1).effects = [write(stored)];
      return { type, ir: wrap(bindings, result) };
    };
    if (op === '=') {
      const value = bind(bindings, elementValue(kind, node.right, locals, 'the element value'));
      return finish(value, value);
    }
    if (big) {
      // A missing element reads as `undefined`, which a bigint operator rejects once the right
      // side has run.
      if (ctx.insideCaughtBlock(node)) {
        fail(node, 'a compound write of a BigInt64Array or BigUint64Array element inside a try block with a catch clause is unsupported'
          + ' (outside the array, JavaScript throws a TypeError the catch clause would see)');
      }
      if (op === '>>>=') fail(node, 'BigInts have no unsigned right shift');
      const old = bind(bindings, host('views.get', [view, key], 'optional<bigint>').ir);
      const right = binary ? bind(bindings, bigint(node.right, locals, 'the element value')) : one;
      const operand = bind(bindings, host('views.operand', [old], 'bigint').ir);
      const changed = bind(bindings, ctx.bigintOperation(op.slice(0, -1), operand, right));
      return finish(changed, ts.isPostfixUnaryExpression(node) ? operand : changed);
    }
    const right = binary ? number(node.right, locals, 'the element value') : one;
    const old = bind(bindings, { kind: 'bytefallback', left: host('views.get', [view, key], 'optionalnumber').ir,
      right: { kind: 'nonfinite', value: 'nan' } });
    const changed = bind(bindings, op === '**=' ? { kind: 'pow', left: old, right }
      : { kind: 'binary', op: op.slice(0, -1), left: old, right });
    return finish(changed, ts.isPostfixUnaryExpression(node) ? old : changed);
  }

  // The kind of the typed array an element update changes, if it is one.
  function updatedKind(node) {
    const target = ts.isBinaryExpression(node) ? node.left : ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node) ? node.operand : undefined;
    const left = target && strip(target);
    return left && ts.isElementAccessExpression(left) ? kindAt(left.expression) : undefined;
  }

  // Before any kind is a view: an operation only the shared model has (`transfer`, `detached`,
  // resizable buffers, SharedArrayBuffers, `Atomics`) asks for it.
  function trigger(node) {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ctx.builtin(node.expression)) {
      const name = node.expression.text;
      if (name === 'SharedArrayBuffer') request(node, ['u8'], 'a SharedArrayBuffer needs ArrayBuffers shared by views');
      if (name === 'ArrayBuffer' && (node.arguments ?? []).length > 1) {
        request(node, ['u8'], 'a resizable ArrayBuffer needs ArrayBuffers shared by views');
      }
      return;
    }
    const member = ts.isCallExpression(node) ? strip(node.expression) : node;
    if (!ts.isPropertyAccessExpression(member)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(member.expression) && member.expression.text === 'Atomics'
        && ctx.builtin(member.expression)) {
      const kind = node.arguments[0] && kindAt(node.arguments[0]);
      if (kind && kind !== 'buffer') request(node, [kind], `Atomics.${member.name.text} needs its typed array to be a view`);
      return;
    }
    if (kindAt(member.expression) !== 'buffer') return;
    const name = member.name.text;
    if (ts.isCallExpression(node) ? ['transfer', 'transferToFixedLength', 'resize', 'grow'].includes(name)
      : ['detached', 'resizable', 'maxByteLength', 'growable'].includes(name)) {
      request(node, ['u8'], `ArrayBuffer.prototype.${name} needs ArrayBuffers shared by views`);
    }
  }

  // `structuredClone(sab)` gives a SharedArrayBuffer over the same memory, which the copy a
  // buffer clones to would not be.
  function cloneShared(node) {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'structuredClone'
        || !ctx.builtin(node.expression) || !node.arguments[0]) return;
    const type = checker.getTypeAtLocation(node.arguments[0]);
    if ((type.isUnion?.() ? type.types : [type]).some(part => part.symbol?.name === 'SharedArrayBuffer')) {
      fail(node, 'structuredClone of a SharedArrayBuffer shares its memory, which is unsupported');
    }
  }

  // `Atomics.op(view, index, ...)`.
  function atomics(node, locals) {
    const callee = strip(node.expression);
    const name = callee.name.text;
    const args = node.arguments;
    if (args.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments are unsupported');
    if (name === 'isLockFree') return host('views.lock_free', [number(args[0], locals, 'the size')], 'bool');
    if (name === 'waitAsync') {
      // Measured with Node.js 24: with no other thread, the promise settles through
      // `Atomics.notify` on this thread, from a V8 platform task that Node.js runs in the loop's
      // poll phase (after due timers, before immediates; a deterministic order not implemented
      // here), or through its timeout, a platform task whose libuv timer starts when the poll
      // phase first runs, so its order among timers of the same delay depends on how long Node.js
      // took to start. A pending wait does not keep Node.js running.
      fail(node, 'Atomics.waitAsync is unsupported: Node.js settles its promise from V8 platform tasks; a timeout\'s order'
        + ' among timers depends on how long Node.js took to start, and settling through Atomics.notify is not implemented');
    }
    if (!ATOMICS.has(name)) fail(node, `Atomics.${name} is unsupported`);
    const kind = kindAt(args[0]);
    if (!INTEGER.has(kind)) fail(args[0], `Atomics.${name} works on an integer typed array`);
    if (!isView(kind)) request(node, [kind], `Atomics.${name} needs its typed array to be a view`);
    const view = handle(args[0], locals, viewType(kind), 'the typed array');
    const index = number(args[1], locals, 'the index');
    // `Atomics.wait(view, index, value, timeout?)`: with no other thread, "not-equal", or
    // "timed-out" after the timeout (none, or NaN, waits for ever).
    if (name === 'wait') {
      if (kind !== 'i32' && kind !== 'i64') fail(args[0], 'Atomics.wait works on an Int32Array or BigInt64Array');
      const timeout = args[3] && !(ts.isIdentifier(strip(args[3])) && strip(args[3]).text === 'undefined')
        ? number(args[3], locals, 'the timeout') : { kind: 'nonfinite', value: 'infinity' };
      return host('views.wait', [view, index, elementValue(kind, args[2], locals, 'the value'), timeout], 'text');
    }
    if (name === 'notify') {
      if (kind !== 'i32' && kind !== 'i64') fail(args[0], 'Atomics.notify works on an Int32Array or BigInt64Array');
      return host('views.notify', [view, index, args[2] ? number(args[2], locals, 'the count') : { kind: 'nonfinite', value: 'infinity' }], 'f64');
    }
    const zero = BIG.has(kind) ? { kind: 'literal', type: 'bigint', value: '0' } : literal(0);
    const value = name === 'load' ? zero : elementValue(kind, args[2], locals, 'the value');
    const replacement = name === 'compareExchange' ? elementValue(kind, args[3], locals, 'the replacement') : zero;
    return host('views.atomic:' + name, [view, index, value, replacement], elementType(kind));
  }

  function expression(node, locals) {
    cloneShared(node);
    // `Atomics.isLockFree(size)` reads no view, so it needs none in the program.
    if (!enabled && ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression)) && !node.questionDotToken) {
      const callee = strip(node.expression);
      if (callee.name.text === 'isLockFree' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Atomics'
          && ctx.builtin(callee.expression)) return atomics(node, locals);
    }
    if (!enabled) {
      trigger(node);
      return undefined;
    }
    const changed = update(node, locals);
    if (changed) return changed;
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ctx.builtin(node.expression)) {
      const name = node.expression.text;
      if (isBufferName(name)) {
        const args = node.arguments ?? [];
        if (args.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments are unsupported');
        const length = args.length ? number(args[0], locals, 'an ArrayBuffer length') : literal(0);
        return host(name === 'ArrayBuffer' ? 'views.buffer_new' : 'views.shared_new', [length, maxOption(args[1], locals)], BUFFER);
      }
      const kind = KINDS.get(name);
      if (kind && isView(kind)) return construct(node, kind, locals);
      if (kind && (node.arguments ?? []).some(arg => kindAt(arg) === 'buffer')) {
        request(node, [kind], `${name} over an ArrayBuffer shared with views of other kinds needs ${name}s to be views`);
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const read = unionRead(node, locals);
      if (read) return read;
    }
    // A link of an optional chain whose base the chain has proved defined (`v?.byteLength`).
    const chained = ts.isPropertyAccessExpression(node) && node.questionDotToken && ctx.plainLink?.(node);
    if (ts.isPropertyAccessExpression(node) && (!node.questionDotToken || chained)) {
      const kind = chained ? kindOfType(checker.getNonNullableType(checker.getTypeAtLocation(node.expression))) : kindAt(node.expression);
      if (!kind) return undefined;
      const member = node.name.text;
      if (kind === 'buffer') {
        const buffer = () => handle(node.expression, locals, BUFFER, 'the ArrayBuffer');
        if (member === 'byteLength') return host('views.buffer_length', [buffer()], 'f64');
        if (member === 'maxByteLength') return host('views.max_byte_length', [buffer()], 'f64');
        if (member === 'detached') return host('views.detached', [buffer()], 'bool');
        if (member === 'resizable' || member === 'growable') return host('views.resizable', [buffer()], 'bool');
        return undefined;
      }
      if (member === 'buffer' && !isView(kind)) {
        request(node, [kind], `the ArrayBuffer of a ${checker.getTypeAtLocation(node.expression).symbol?.name}`
          + ' in a program that shares ArrayBuffers between views needs that kind to be a view');
      }
      if (!isView(kind)) return undefined;
      const view = () => handle(node.expression, locals, viewType(kind), 'the view');
      if (member === 'buffer') return host('views.buffer', [view()], BUFFER);
      if (member === 'length' && kind !== 'view') return host('views.length', [view()], 'f64');
      if (member === 'byteLength') return host('views.byte_length', [view()], 'f64');
      if (member === 'byteOffset') return host('views.byte_offset', [view()], 'f64');
      if (member === 'BYTES_PER_ELEMENT') {
        ctx.expression(node.expression, locals);
        return { type: 'f64', ir: literal(SIZES[kind]) };
      }
      return undefined;
    }
    const link = ts.isElementAccessExpression(node) && node.questionDotToken && ctx.plainLink?.(node);
    if (ts.isElementAccessExpression(node) && (!node.questionDotToken || link)) {
      const kind = link ? kindOfType(checker.getNonNullableType(checker.getTypeAtLocation(node.expression))) : kindAt(node.expression);
      if (!isView(kind) || kind === 'view') return undefined;
      const view = handle(node.expression, locals, viewType(kind), 'the typed array');
      return host('views.get', [view, number(node.argumentExpression, locals, 'a typed array index')],
        BIG.has(kind) ? 'optional<bigint>' : 'optionalnumber');
    }
    return call(node, locals);
  }

  // A method call on a view or an ArrayBuffer, or an `Atomics` function.
  function call(node, locals) {
    if (!enabled) return undefined;
    const filled = ctx.randomFillTarget(node);
    if (filled && isView(kindAt(filled))) return randomFill(node, kindAt(filled), locals);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression)) && !node.questionDotToken) {
      const callee = strip(node.expression);
      if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Atomics' && ctx.builtin(callee.expression)) {
        return atomics(node, locals);
      }
      // (`view?.getUint8(at)`: the chain has proved the view defined.)
      const linked = callee.questionDotToken && ctx.plainLink?.(callee);
      const kind = linked ? kindOfType(checker.getNonNullableType(checker.getTypeAtLocation(callee.expression))) : kindAt(callee.expression);
      if (!kind || kind !== 'buffer' && !isView(kind)) return undefined;
      const method = callee.name.text;
      const args = node.arguments;
      if (args.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments are unsupported');
      if (kind === 'buffer') {
        const buffer = () => handle(callee.expression, locals, BUFFER, 'the ArrayBuffer');
        if (method === 'slice') {
          return host('views.buffer_slice', [buffer(), optional(args[0], locals, 'the start'), optional(args[1], locals, 'the end')], BUFFER);
        }
        if (method === 'transfer' || method === 'transferToFixedLength') {
          return host(method === 'transfer' ? 'views.transfer' : 'views.transfer_fixed',
            [buffer(), optional(args[0], locals, 'the new length')], BUFFER);
        }
        if (method === 'resize' || method === 'grow') {
          return host('views.resize', [buffer(), args[0] ? number(args[0], locals, 'the new length') : literal(0)], 'void');
        }
        fail(node, `ArrayBuffer.prototype.${method} is unsupported`);
      }
      const name = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression)).symbol?.name;
      const view = () => handle(callee.expression, locals, viewType(kind), 'the view');
      if (kind === 'view') {
        const access = /^(get|set)(Int8|Uint8|Int16|Uint16|Float16|Int32|Uint32|Float32|Float64|BigInt64|BigUint64)$/u.exec(method);
        if (!access) fail(node, `DataView.prototype.${method} on a DataView that shares its ArrayBuffer is unsupported`);
        const target = view();
        const offset = number(args[0], locals, 'the byte offset');
        const littleArg = args[access[1] === 'get' ? 1 : 2];
        const big = access[2].startsWith('Big');
        const value = access[1] === 'set' ? (big ? bigint : number)(args[1], locals, 'the value') : undefined;
        const little = littleArg ? ctx.condition(littleArg, locals).ir : { kind: 'literal', type: 'bool', value: 'false' };
        if (access[1] === 'get') return host('views.data_get:' + method, [target, offset, little], big ? 'bigint' : 'f64');
        return host('views.data_set:' + method, [target, offset, value, little], 'void');
      }
      if (method === 'fill') {
        return host('views.fill', [view(), elementValue(kind, args[0], locals, 'the fill value'), optional(args[1], locals, 'the start'),
          optional(args[2], locals, 'the end')], viewType(kind));
      }
      if (method === 'subarray' || method === 'slice') {
        return host('views.' + method, [view(), optional(args[0], locals, 'the start'), optional(args[1], locals, 'the end')], viewType(kind));
      }
      if (method === 'copyWithin') {
        return host('views.copy_within', [view(), number(args[0], locals, 'the target'),
          args[1] ? number(args[1], locals, 'the start') : literal(0), optional(args[2], locals, 'the end')], viewType(kind));
      }
      if (method === 'sort' && args.length === 1 && !(ts.isIdentifier(strip(args[0])) && strip(args[0]).text === 'undefined')) {
        // V8 reads every element, merge-sorts them with the comparator, then writes them back
        // over the elements the view still has.
        const bindings = [];
        const target = bind(bindings, view());
        const big = BIG.has(kind);
        const values = host(`views.${big ? 'bigints' : 'numbers'}:%TypedArray%.prototype.sort`, [target],
          `array<${elementType(kind)}>`).ir;
        const sorted = { kind: 'arraysort', input: values, typed: true,
          callback: ctx.comparator(args[0], locals, elementType(kind)) };
        return { type: viewType(kind), ir: wrap(bindings, host('views.write_back', [target, sorted], viewType(kind)).ir) };
      }
      if (method === 'reverse' || method === 'sort') {
        if (method === 'reverse' && args.length) fail(node, 'reverse takes no arguments');
        return host('views.' + method, [view()], viewType(kind));
      }
      if (method === 'set') {
        const target = view();
        const source = ctx.copySource(ctx.expression(args[0], locals), args[0], args[1]);
        const offset = () => optional(args[1], locals, 'the offset');
        if (viewKindOf(source.type)) {
          if (viewKindOf(source.type) === 'view' || BIG.has(viewKindOf(source.type)) !== BIG.has(kind)) {
            fail(args[0], `${name}.prototype.set takes ${BIG.has(kind) ? 'bigints' : 'numbers'} or another typed array of them`);
          }
          return host('views.set_view', [target, source.ir, offset()], 'void');
        }
        if (BIG.has(kind)) {
          const values = source.type === 'array<bigint>' ? source.ir
            : /^typed<(i64|u64)>$/u.test(source.type) ? { kind: 'typedtoarray', input: source.ir } : undefined;
          if (!values) fail(args[0], `${name}.prototype.set takes bigints or another BigInt64Array or BigUint64Array`);
          return host('views.set_bigints', [target, values, offset()], 'void');
        }
        const values = source.type === 'array<f64>' ? source.ir
          : /^typed<(u8|u8c|i8|u16|i16|u32|i32|f16|f32|f64)>$/u.test(source.type) ? { kind: 'typedtoarray', input: source.ir } : undefined;
        if (!values) fail(args[0], `${name}.prototype.set takes numbers or another typed array`);
        return host('views.set_numbers', [target, values, offset()], 'void');
      }
      if (READS.has(method) || CALLBACKS.has(method)) return undefined;
      fail(node, `${name}.prototype.${method} on a typed array that shares its ArrayBuffer is unsupported`);
    }
    return undefined;
  }

  // `crypto.getRandomValues(view)`: as many random bytes as the view covers, written into it.
  function randomFill(node, kind, locals) {
    if (kind === 'view' || /^f/u.test(kind)) {
      fail(node, 'getRandomValues fills an integer typed array (Node.js throws a TypeMismatchError)');
    }
    const bindings = [];
    const crypto = ctx.expression(strip(node.expression).expression, locals);
    if (crypto.type !== 'host<crypto>') fail(node, 'expected the crypto object');
    const view = bind(bindings, handle(node.arguments[0], locals, viewType(kind), 'the typed array'));
    const length = host('views.byte_length', [view], 'f64').ir;
    const bytes = host('getRandomValues', [crypto.ir, { kind: 'typednew', type: 'typed<u8>', length }], 'typed<u8>').ir;
    return { type: viewType(kind), ir: wrap(bindings, host('views.write_bytes', [view, bytes], viewType(kind)).ir) };
  }

  // Conversions: a new owned typed array where a view is kept, and a view's bytes where a host
  // function reads bytes.
  function coerce(value, target, node) {
    if (!enabled) return undefined;
    const kind = viewKindOf(target);
    if (value.type?.startsWith('typed<') && (kind || target === BUFFER)) awaitedOnce(value, node);
    if (kind && value.type === `typed<${kind}>`) return fromValue(kind, value, node).ir;
    // An ArrayBuffer a host function returned (Web Crypto's) is its bytes: a new buffer of them.
    if (target === BUFFER && value.type === 'typed<u8>') return host('views.buffer_from', [value.ir], BUFFER).ir;
    if ((target === 'bytes' || target === 'typed<u8>') && viewBytes(value)) {
      const call = node && ts.findAncestor(node, ancestor => ts.isCallExpression(ancestor) || ts.isNewExpression(ancestor));
      if (!call || mayWrite(call)) {
        fail(node ?? call, 'the bytes of a view or ArrayBuffer are read as a copy here, and the program may write them meanwhile');
      }
      const bytes = viewBytes(value);
      return target === 'bytes' ? ctx.coerce(bytes, 'bytes', node) : bytes.ir;
    }
    return undefined;
  }

  // A statement that changes a view: an element write or a method call.
  function statement(node, locals) {
    if (!enabled) {
      trigger(node);
      // A constructor run only for its checks (`new Float32Array(buffer, 1);`).
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && KINDS.has(node.expression.text)
          && (node.arguments ?? []).some(arg => kindAt(arg) === 'buffer')) {
        request(node, [KINDS.get(node.expression.text)], `${node.expression.text} over an ArrayBuffer as a statement needs views`);
      }
      return undefined;
    }
    return update(node, locals, BIG.has(updatedKind(node))) ?? call(node, locals)
      ?? (ts.isNewExpression(node) || ts.isPropertyAccessExpression(node) && kindAt(node.expression) ? expression(node, locals) : undefined);
  }

  // `for (const x of view)`: a loop that reads the view live, as JavaScript's array iterator
  // does: the length when each step starts (throwing once the view is out of bounds), then the
  // element at the index. `lower` lowers the body with the element bound.
  function forOf(node, input) {
    const kind = viewKindOf(input.type);
    if (!kind || kind === 'view') return undefined;
    return {
      element: elementType(kind),
      start: host('views.iterate', [input.ir], input.type).ir,
      length: handleIr => host('views.iter_length', [handleIr], 'f64').ir,
      at: (handleIr, index) => host('views.iter_at', [handleIr, index], elementType(kind)).ir,
    };
  }

  // The element of a typed array (`const [first, second] = bytes`), `undefined` past its end.
  function elementAt(value, index) {
    const kind = viewKindOf(value.type);
    if (!kind || kind === 'view' || BIG.has(kind)) return undefined;
    return host('views.get', [value.ir, { kind: 'literal', type: 'f64', value: String(index) }], 'optionalnumber');
  }

  // A copy of the bytes of a view or ArrayBuffer handle, or nothing for another value.
  function viewBytes(value) {
    if (handles(value.type)?.every(member => VIEW_HANDLES.includes(member))) return byMember(value, 'typed<u8>', member => viewBytes(member).ir);
    const kind = value.type === BUFFER ? 'buffer' : viewKindOf(value.type);
    return kind && host(kind === 'buffer' ? 'views.buffer_bytes' : 'views.bytes', [value.ir], 'typed<u8>');
  }

  return { valueType, unionKinds, elementAt, expression, statement, coerce, snapshot, viewBytes, kindOfType, kindAt, request, otherwise, unsupported, forOf };
}
