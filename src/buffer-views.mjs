// ArrayBuffers shared by views of several kinds (docs/language/bytes.md#shared-arraybuffers).
//
// By default a typed array is its elements (`Vec<f32>` for a Float32Array) and an ArrayBuffer is
// its bytes. A program that needs more of JavaScript's buffer model, a typed array of another
// kind over a buffer (`new Float32Array(u8.buffer)`), a view over part of a buffer, `transfer`,
// makes the kinds it involves views: every value of such a kind is a handle to a view of a
// shared buffer (native/src/host/views.rs), and every ArrayBuffer is a handle to its bytes. Like
// sharing (docs/language/sharing.md), this is decided for the whole program, per kind: lowering
// asks for a kind where the owned model cannot follow (`requestView`), and the program is
// lowered again with that kind a view. A program that needs no views lowers exactly as before.

const KINDS = new Map([['Uint8Array', 'u8'], ['Uint8ClampedArray', 'u8c'], ['Int8Array', 'i8'], ['Uint16Array', 'u16'],
  ['Int16Array', 'i16'], ['Uint32Array', 'u32'], ['Int32Array', 'i32'], ['Float16Array', 'f16'], ['Float32Array', 'f32'],
  ['Float64Array', 'f64'], ['BigInt64Array', 'i64'], ['BigUint64Array', 'u64'], ['DataView', 'view']]);
const SIZES = { u8: 1, u8c: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f16: 2, f32: 4, f64: 8, i64: 8, u64: 8, view: 1 };
const BUFFER = 'host<arraybuffer>';
// Methods that change a typed array, DataView or ArrayBuffer in place.
const WRITES = new Set(['set', 'fill', 'copyWithin', 'reverse', 'sort', 'transfer', 'transferToFixedLength', 'resize',
  'setInt8', 'setUint8', 'setInt16', 'setUint16', 'setInt32', 'setUint32', 'setFloat16', 'setFloat32', 'setFloat64',
  'setBigInt64', 'setBigUint64']);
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
    // BigInt64Array and BigUint64Array views are not modeled: such a program keeps failing.
    const missing = kinds.some(kind => ['i64', 'u64'].includes(kind)) ? []
      : kinds.filter(kind => !viewKinds.has(viewKindName(kind)));
    try {
      fail(node, message);
    } catch (error) {
      if (missing.length) error.viewKinds = missing.map(viewKindName);
      throw error;
    }
  }

  const library = type => type?.symbol?.declarations?.every(decl => ctx.isDefaultLibrary(decl.getSourceFile()));
  // The typed array kind (`f32`, `view` for a DataView) of a checked type, or `buffer` for an
  // ArrayBuffer (or `ArrayBufferLike`).
  function kindOfType(type) {
    if (!type) return undefined;
    if (type.isUnion?.()) {
      const parts = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
      if (parts.length && parts.every(part => ['ArrayBuffer', 'SharedArrayBuffer'].includes(part.symbol?.name) && library(part))) {
        return parts.length === type.types.length ? 'buffer' : undefined;
      }
      return undefined;
    }
    const name = type.symbol?.name;
    if (!library(type)) return undefined;
    if (name === 'ArrayBuffer') return 'buffer';
    return KINDS.get(name);
  }
  const kindAt = node => kindOfType(checker.getTypeAtLocation(node));
  const isView = kind => kind && kind !== 'buffer' && viewKinds.has(viewKindName(kind));

  // The value type of a checked type in a program with views: an ArrayBuffer handle, or a view
  // of a kind that is one.
  function valueType(type) {
    if (!enabled) return undefined;
    const kind = kindOfType(type);
    if (kind === 'buffer') return BUFFER;
    return isView(kind) ? viewType(kind) : undefined;
  }

  const number = (node, locals, what) => {
    const value = ctx.expression(node, locals);
    if (value.type !== 'f64') fail(node, `${what} must be a number`);
    return value.ir;
  };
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
    if (value.type !== expected) fail(node, `${what} must be ${expected === BUFFER ? 'an ArrayBuffer' : 'a view'}, got ${value.type}`);
    return value.ir;
  };

  // A view of `kind` a typed array local can take: from another view, from an owned array.
  function fromValue(kind, value, node) {
    const source = viewKindOf(value.type);
    if (source) {
      if (source === 'view' || ['i64', 'u64'].includes(source)) fail(node, 'a typed array is built from numbers');
      return host('views.from:' + kind, [host('views.numbers', [value.ir], 'array<f64>').ir], viewType(kind));
    }
    if (value.type === 'array<f64>' || /^typed<(u8|u8c|i8|u16|i16|u32|i32|f16|f32|f64)>$/u.test(value.type)) {
      return host('views.from:' + kind, [value.ir], viewType(kind));
    }
    return undefined;
  }

  // `new XArray(...)` or `new DataView(...)` of a kind that is a view.
  function construct(node, kind, locals) {
    const args = node.arguments ?? [];
    if (args.some(arg => ts.isSpreadElement(arg))) fail(node, 'spread arguments are unsupported');
    const name = node.expression.text;
    if (['i64', 'u64'].includes(kind)) {
      fail(node, `a ${name} that shares its ArrayBuffer with other views is unsupported`);
    }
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
    if (first && first !== 'buffer') {
      const value = ctx.expression(args[0], locals);
      const made = fromValue(kind, value, args[0]);
      if (made) return made;
    }
    // An array, a Set or another iterable: the elements as the owned model converts them.
    const owned = ctx.ownedTyped(node, locals);
    return fromValue(kind, owned, node) ?? fail(node, `${name} is built from a length, a buffer, numbers or another typed array`);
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
      if (ts.isCallExpression(child) || ts.isNewExpression(child)) {
        const callee = strip(child.expression);
        if (ts.isPropertyAccessExpression(callee) && WRITES.has(callee.name.text) && kindAt(callee.expression)) found = true;
        else if (ts.isPropertyAccessExpression(callee) && ['getRandomValues', 'encodeInto'].includes(callee.name.text)) found = true;
        else {
          const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
          const declarations = symbol?.declarations ?? [];
          // Host functions that the compiler's runtimes declare (`__tsrInflaterWrite`) run no
          // program code.
          const hostFunction = decl => ts.isFunctionDeclaration(decl) && !decl.body && /^__tsr/u.test(decl.name?.text ?? '');
          if (!declarations.length || declarations.some(decl => !ctx.isDefaultLibrary(decl.getSourceFile()) && !hostFunction(decl))) found = true;
        }
      }
      // A closure's body counts too: a callback the statement passes may run in it.
      ts.forEachChild(child, visit);
    };
    visit(root);
    return found;
  }

  // A typed array view read whole (iterated, spread, logged, joined, ...) is a copy of its
  // elements when nothing can write them while the copy stands in for the view.
  function snapshot(value, node) {
    const kind = value.type === BUFFER ? 'buffer' : viewKindOf(value.type);
    if (!kind) return value;
    let at = node;
    while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent;
    const parent = at.parent;
    let scope;
    if (ts.isForOfStatement(parent) && parent.expression === at) scope = parent;
    else if (ts.isSpreadElement(parent) || ts.isTemplateSpan(parent)) scope = parent.parent;
    else if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(at)) scope = parent;
    else if (ts.isPropertyAccessExpression(parent) && parent.expression === at
        && (READS.has(parent.name.text) || CALLBACKS.has(parent.name.text)) && ts.isCallExpression(parent.parent)) {
      scope = parent.parent;
    }
    // The view constructors and methods lowered here take the handle itself.
    if (ts.isNewExpression(parent) && ts.isIdentifier(parent.expression)
        && (isView(KINDS.get(parent.expression.text)) || parent.expression.text === 'ArrayBuffer')) return value;
    if (!scope) return value;
    // A host function's byte argument (a `BufferSource`): the bytes the view covers.
    const bytes = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && takesBytes(at);
    if (!bytes && (kind === 'buffer' || kind === 'view' || ['i64', 'u64'].includes(kind))) return value;
    // `target.set(source, offset?)` reads all of its source before it writes: only the offset
    // runs while the copy stands in for it.
    const setSource = ts.isCallExpression(parent) && parent.arguments[0] === at && ts.isPropertyAccessExpression(strip(parent.expression))
      && strip(parent.expression).name.text === 'set' && kindAt(strip(parent.expression).expression);
    if (setSource ? parent.arguments.slice(1).some(mayWrite) : mayWrite(scope)) {
      fail(node, 'reading a typed array that shares its ArrayBuffer copies its elements, and this statement may write them'
        + ' (through a view, a changing method or the program\'s own functions); read the elements one at a time');
    }
    if (bytes) return host(kind === 'buffer' ? 'views.buffer_bytes' : 'views.bytes', [value.ir], 'typed<u8>');
    return host('views.copy:' + kind, [value.ir], `typed<${kind}>`);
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
  // held across the read and the write.
  function update(node, locals) {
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
    const bindings = [];
    const view = bind(bindings, handle(left.expression, locals, viewType(kind), 'the typed array'));
    const key = bind(bindings, number(left.argumentExpression, locals, 'a typed array index'));
    const right = binary ? number(node.right, locals, 'the element value') : literal(1);
    const write = value => host('views.set', [view, key, value], 'void').ir;
    if (op === '=') {
      const value = bind(bindings, right);
      bindings.at(-1).effects = [write(value)];
      return { type: 'f64', ir: wrap(bindings, value) };
    }
    const old = bind(bindings, { kind: 'bytefallback', left: host('views.get', [view, key], 'optionalnumber').ir,
      right: { kind: 'nonfinite', value: 'nan' } });
    const changed = bind(bindings, op === '**=' ? { kind: 'pow', left: old, right }
      : { kind: 'binary', op: op.slice(0, -1), left: old, right });
    bindings.at(-1).effects = [write(changed)];
    return { type: 'f64', ir: wrap(bindings, ts.isPostfixUnaryExpression(node) ? old : changed) };
  }

  // Before any kind is a view: an operation only the shared model has (`transfer`, `detached`)
  // asks for it.
  function trigger(node) {
    const member = ts.isCallExpression(node) ? strip(node.expression) : node;
    if (!ts.isPropertyAccessExpression(member) || kindAt(member.expression) !== 'buffer') return;
    const name = member.name.text;
    if (ts.isCallExpression(node) ? ['transfer', 'transferToFixedLength'].includes(name) : name === 'detached') {
      request(node, ['u8'], `ArrayBuffer.prototype.${name} needs ArrayBuffers shared by views`);
    }
  }

  function expression(node, locals) {
    if (!enabled) {
      trigger(node);
      return undefined;
    }
    const changed = update(node, locals);
    if (changed) return changed;
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ctx.builtin(node.expression)) {
      const name = node.expression.text;
      if (name === 'ArrayBuffer') {
        const args = node.arguments ?? [];
        if (args.length > 1) fail(node, 'resizable ArrayBuffers (maxByteLength) are unsupported');
        return host('views.buffer_new', [args.length ? number(args[0], locals, 'an ArrayBuffer length') : literal(0)], BUFFER);
      }
      const kind = KINDS.get(name);
      if (kind && isView(kind)) return construct(node, kind, locals);
      if (kind && (node.arguments ?? []).some(arg => kindAt(arg) === 'buffer')) {
        request(node, [kind], `${name} over an ArrayBuffer shared with views of other kinds needs ${name}s to be views`);
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const kind = kindAt(node.expression);
      if (!kind) return undefined;
      const member = node.name.text;
      if (kind === 'buffer') {
        if (member === 'byteLength' || member === 'maxByteLength') {
          return host('views.buffer_length', [handle(node.expression, locals, BUFFER, 'the ArrayBuffer')], 'f64');
        }
        if (member === 'detached') return host('views.detached', [handle(node.expression, locals, BUFFER, 'the ArrayBuffer')], 'bool');
        if (member === 'resizable') {
          ctx.expression(node.expression, locals);
          return { type: 'bool', ir: { kind: 'literal', type: 'bool', value: 'false' } };
        }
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
    if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
      const kind = kindAt(node.expression);
      if (!isView(kind) || kind === 'view') return undefined;
      const view = handle(node.expression, locals, viewType(kind), 'the typed array');
      return host('views.get', [view, number(node.argumentExpression, locals, 'a typed array index')], 'optionalnumber');
    }
    return call(node, locals);
  }

  // A method call on a view or an ArrayBuffer.
  function call(node, locals) {
    if (!enabled) return undefined;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression)) && !node.questionDotToken) {
      const callee = strip(node.expression);
      const kind = kindAt(callee.expression);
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
        fail(node, `ArrayBuffer.prototype.${method} is unsupported`);
      }
      const name = checker.getTypeAtLocation(callee.expression).symbol?.name;
      const view = () => handle(callee.expression, locals, viewType(kind), 'the view');
      if (kind === 'view') {
        const access = /^(get|set)(Int8|Uint8|Int16|Uint16|Float16|Int32|Uint32|Float32|Float64)$/u.exec(method);
        if (!access) fail(node, `DataView.prototype.${method} on a DataView that shares its ArrayBuffer is unsupported`);
        const target = view();
        const offset = number(args[0], locals, 'the byte offset');
        const littleArg = args[access[1] === 'get' ? 1 : 2];
        const value = access[1] === 'set' ? number(args[1], locals, 'the value') : undefined;
        const little = littleArg ? ctx.condition(littleArg, locals).ir : { kind: 'literal', type: 'bool', value: 'false' };
        if (access[1] === 'get') return host('views.data_get:' + method, [target, offset, little], 'f64');
        return host('views.data_set:' + method, [target, offset, value, little], 'void');
      }
      if (method === 'fill') {
        return host('views.fill', [view(), number(args[0], locals, 'the fill value'), optional(args[1], locals, 'the start'),
          optional(args[2], locals, 'the end')], viewType(kind));
      }
      if (method === 'subarray' || method === 'slice') {
        return host('views.' + method, [view(), optional(args[0], locals, 'the start'), optional(args[1], locals, 'the end')], viewType(kind));
      }
      if (method === 'set') {
        const target = view();
        const source = ctx.expression(args[0], locals);
        const values = viewKindOf(source.type) ? host('views.numbers', [source.ir], 'array<f64>').ir
          : source.type === 'array<f64>' ? source.ir
            : /^typed<(u8|u8c|i8|u16|i16|u32|i32|f16|f32|f64)>$/u.test(source.type) ? { kind: 'typedtoarray', input: source.ir } : undefined;
        if (!values) fail(args[0], `${name}.prototype.set takes numbers or another typed array`);
        return host('views.set_numbers', [target, values, optional(args[1], locals, 'the offset')], 'void');
      }
      if (READS.has(method) || CALLBACKS.has(method)) return undefined;
      fail(node, `${name}.prototype.${method} on a typed array that shares its ArrayBuffer is unsupported`);
    }
    return undefined;
  }

  // Conversions: a new owned typed array where a view is kept, and a view's bytes where a host
  // function reads bytes.
  function coerce(value, target, node) {
    if (!enabled) return undefined;
    const kind = viewKindOf(target);
    if (kind && value.type === `typed<${kind}>`) return fromValue(kind, value, node).ir;
    if ((target === 'bytes' || target === 'typed<u8>') && (value.type === BUFFER || viewKindOf(value.type))) {
      const call = node && ts.findAncestor(node, ancestor => ts.isCallExpression(ancestor) || ts.isNewExpression(ancestor));
      if (!call || mayWrite(call)) {
        fail(node ?? call, 'the bytes of a view or ArrayBuffer are read as a copy here, and the program may write them meanwhile');
      }
      const bytes = value.type === BUFFER ? host('views.buffer_bytes', [value.ir], 'typed<u8>')
        : host('views.bytes', [value.ir], 'typed<u8>');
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
    return update(node, locals) ?? call(node, locals)
      ?? (ts.isNewExpression(node) || ts.isPropertyAccessExpression(node) && kindAt(node.expression) ? expression(node, locals) : undefined);
  }

  return { valueType, expression, statement, coerce, snapshot, kindOfType, request };
}
