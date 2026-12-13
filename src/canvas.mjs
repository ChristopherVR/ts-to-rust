// Canvas 2D for the browser target (`--target browser`): `document.createElement('canvas')`,
// `OffscreenCanvas`, their 2D context, `CanvasGradient`, `Path2D` and `ImageData`, lowered to
// the host operations of native/src/host/canvas.rs (see docs/language/host-apis.md#canvas).
import ts from 'typescript';

// The canvas interfaces, the compiler type of each, and their members (`typeof` results).
const CONTEXT_MEMBERS = Object.fromEntries([
  ...['canvas'].map(name => [name, 'object']),
  ...['fillStyle', 'strokeStyle', 'lineCap', 'lineJoin', 'globalCompositeOperation', 'font', 'textAlign', 'textBaseline']
    .map(name => [name, 'string']),
  ...['lineWidth', 'globalAlpha', 'miterLimit', 'lineDashOffset'].map(name => [name, 'number']),
  ['imageSmoothingEnabled', 'boolean'],
  ...['save', 'restore', 'reset', 'scale', 'rotate', 'translate', 'transform', 'setTransform', 'resetTransform',
    'beginPath', 'closePath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'arc', 'ellipse', 'rect',
    'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'createLinearGradient', 'createRadialGradient',
    'createImageData', 'getImageData', 'putImageData', 'drawImage', 'fillText', 'strokeText', 'measureText',
    'setLineDash', 'getLineDash'].map(name => [name, 'function']),
]);
const PATH_METHODS = ['moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'rect', 'closePath', 'arc', 'ellipse',
  'addPath'];
export const CANVAS_TYPES = [
  ['HTMLCanvasElement', { type: 'host<canvas>', members: { width: 'number', height: 'number', getContext: 'function',
    toDataURL: 'function', toBlob: 'function' } }],
  ['OffscreenCanvas', { type: 'host<canvas>', members: { width: 'number', height: 'number', getContext: 'function',
    convertToBlob: 'function' } }],
  ['CanvasRenderingContext2D', { type: 'host<context2d>', members: CONTEXT_MEMBERS }],
  ['OffscreenCanvasRenderingContext2D', { type: 'host<context2d>', members: CONTEXT_MEMBERS }],
  ['CanvasGradient', { type: 'host<gradient>', members: { addColorStop: 'function' } }],
  ['Path2D', { type: 'host<path2d>', members: Object.fromEntries(PATH_METHODS.map(name => [name, 'function'])) }],
  ['ImageData', { type: 'host<imagedata>', members: { width: 'number', height: 'number', data: 'object' } }],
  // Only `document.createElement('canvas')`; the document is not a value.
  ['Document', { members: { createElement: 'function' } }],
  ['Window', { members: { document: 'object' } }],
];
// The globals of the browser target and their `typeof`.
export const BROWSER_GLOBALS = [
  ['document', { typeof: 'object', interface: 'Document' }],
  ['window', { typeof: 'object', interface: 'Window' }],
  ['OffscreenCanvas', { typeof: 'function' }],
  ['Path2D', { typeof: 'function' }],
  ['ImageData', { typeof: 'function' }],
];
export const CANVAS_GLOBALS = new Set(['OffscreenCanvas', 'Path2D', 'ImageData']);
const CANVAS_INTERFACES = new Set(['HTMLCanvasElement', 'OffscreenCanvas', 'CanvasRenderingContext2D',
  'OffscreenCanvasRenderingContext2D', 'CanvasGradient', 'Path2D', 'ImageData']);
const CONTEXTS = new Set(['CanvasRenderingContext2D', 'OffscreenCanvasRenderingContext2D']);
const CANVASES = new Set(['HTMLCanvasElement', 'OffscreenCanvas']);

// Context properties by kind, with the name of their getter op (`ctx.<name>`) and setter op.
const NUMBER_PROPERTIES = new Set(['lineWidth', 'globalAlpha', 'miterLimit', 'lineDashOffset']);
const TEXT_PROPERTIES = new Set(['lineCap', 'lineJoin', 'globalCompositeOperation', 'font', 'textAlign', 'textBaseline']);
const setter = name => `ctx.set${name[0].toUpperCase()}${name.slice(1)}`;
// Path methods shared by a context and a Path2D: their number of number arguments.
const PATH_NUMBERS = { moveTo: 2, lineTo: 2, quadraticCurveTo: 4, bezierCurveTo: 6, rect: 4 };
const CONTEXT_NUMBERS = { ...PATH_NUMBERS, scale: 2, translate: 2, rotate: 1, transform: 6, setTransform: 6,
  fillRect: 4, strokeRect: 4, clearRect: 4 };
const CONTEXT_BARE = new Set(['save', 'restore', 'reset', 'resetTransform', 'beginPath', 'closePath']);

export function createCanvas(env) {
  const { checker, fail, strip, lower, host, hostInterface, globalName, ctx } = env;
  const none = type => ({ kind: 'undefined', type });
  const someText = (ir, node) => ctx.coerce({ type: 'text', ir }, 'optionaltext', node);
  const literal = value => ({ kind: 'literal', type: 'f64', value: String(value) });
  const ownerOf = node => {
    const name = hostInterface(checker.getNonNullableType(checker.getTypeAtLocation(node)));
    return CANVAS_INTERFACES.has(name) ? name : undefined;
  };
  const isPath = node => ownerOf(node) === 'Path2D';
  const typeOf = owner => owner === 'Path2D' ? 'host<path2d>' : owner === 'CanvasGradient' ? 'host<gradient>'
    : owner === 'ImageData' ? 'host<imagedata>' : CONTEXTS.has(owner) ? 'host<context2d>' : 'host<canvas>';
  // `imageData.data`, which compiled code reads only through `set` and `new Uint8Array(...)`.
  const isImageBytes = node => ts.isPropertyAccessExpression(node) && node.name.text === 'data'
    && ownerOf(node.expression) === 'ImageData';
  const isMeasure = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression))
    && strip(node.expression).name.text === 'measureText' && CONTEXTS.has(ownerOf(strip(node.expression).expression));

  function arguments_(node, owner, method, counts) {
    const args = node.arguments ?? [];
    if (args.some(ts.isSpreadElement)) fail(node, 'spread arguments are unsupported');
    if (!counts.includes(args.length)) {
      fail(node, `${owner}.${method} takes ${counts.join(' or ')} argument${counts.length === 1 && counts[0] === 1 ? '' : 's'} in compiled code`);
    }
    return args;
  }
  const numbers = (args, from, count, locals, what) => Array.from({ length: count },
    (_, index) => lower(args[from + index], locals, 'f64', `${what} argument ${from + index + 1}`));
  const optionalText = (arg, locals, what) => arg === undefined || ctx.isUndefined(strip(arg)) ? none('optionaltext')
    : someText(lower(arg, locals, 'text', what), arg);
  // `true` or `false` for an omitted `counterclockwise`.
  const flag = (arg, locals) => arg === undefined ? { kind: 'literal', type: 'bool', value: 'false' }
    : lower(arg, locals, 'bool', 'counterclockwise');

  // `new OffscreenCanvas(w, h)`, `new Path2D(...)`, `new ImageData(w, h)` and
  // `document.createElement('canvas')`.
  function construct(node, locals) {
    if (ts.isNewExpression(node) && CANVAS_GLOBALS.has(globalName(node.expression))) {
      const kind = globalName(node.expression);
      if (kind === 'OffscreenCanvas') {
        const args = arguments_(node, 'OffscreenCanvas', 'constructor', [2]);
        return host('canvas.new', numbers(args, 0, 2, locals, 'OffscreenCanvas'), 'host<canvas>');
      }
      if (kind === 'ImageData') {
        const args = arguments_(node, 'ImageData', 'constructor', [2]);
        return host('imageData.new', numbers(args, 0, 2, locals, 'ImageData'), 'host<imagedata>');
      }
      const args = arguments_(node, 'Path2D', 'constructor', [0, 1]);
      if (!args.length) return host('path.new', [], 'host<path2d>');
      if (isPath(args[0])) return host('path.copy', [lower(args[0], locals, 'host<path2d>', 'the path')], 'host<path2d>');
      return host('path.svg', [lower(args[0], locals, 'text', 'the SVG path data')], 'host<path2d>');
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = strip(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || globalName(callee.expression) !== 'document') return undefined;
    if (callee.name.text !== 'createElement') fail(node, `document.${callee.name.text} is not provided by the host layer`);
    const args = arguments_(node, 'document', 'createElement', [1]);
    const tag = strip(args[0]);
    if (!ts.isStringLiteralLike(tag) || tag.text.toLowerCase() !== 'canvas') {
      fail(node, "document.createElement makes only 'canvas' elements in compiled code");
    }
    return host('canvas.new', [literal(300), literal(150)], 'host<canvas>');
  }

  // A property read.
  function read(node, locals) {
    const name = node.name.text;
    if (isMeasure(strip(node.expression))) {
      if (name !== 'width') fail(node, `TextMetrics.${name} is not supported by the host layer`);
      const call = strip(node.expression);
      const target = strip(call.expression);
      const args = arguments_(call, 'CanvasRenderingContext2D', 'measureText', [1]);
      return host('ctx.measureText', [lower(target.expression, locals, 'host<context2d>', 'the context'),
        lower(args[0], locals, 'text', 'the text')], 'f64');
    }
    const owner = ownerOf(node.expression);
    if (!owner) return undefined;
    const receiver = () => lower(node.expression, locals, typeOf(owner), `the ${owner}`);
    if (CANVASES.has(owner) && (name === 'width' || name === 'height')) return host(`canvas.${name}`, [receiver()], 'f64');
    if (owner === 'ImageData' && (name === 'width' || name === 'height')) return host(`imageData.${name}`, [receiver()], 'f64');
    if (owner === 'ImageData' && name === 'data') {
      fail(node, 'ImageData.data is supported as imageData.data.set(bytes) and new Uint8Array(imageData.data)');
    }
    if (CONTEXTS.has(owner)) {
      if (name === 'canvas') {
        if (owner !== 'CanvasRenderingContext2D') fail(node, 'OffscreenCanvasRenderingContext2D.canvas is not supported by the host layer');
        return host('ctx.canvas', [receiver()], 'host<canvas>');
      }
      if (name === 'fillStyle' || name === 'strokeStyle') return host(`ctx.${name}`, [receiver()], 'text');
      if (NUMBER_PROPERTIES.has(name)) return host(`ctx.${name}`, [receiver()], 'f64');
      if (TEXT_PROPERTIES.has(name)) return host(`ctx.${name}`, [receiver()], 'text');
      if (name === 'imageSmoothingEnabled') return host('ctx.imageSmoothingEnabled', [receiver()], 'bool');
    }
    fail(node, `${owner}.prototype.${name} is not supported as a value by the host layer`);
  }

  // `canvas.toBlob(callback, type?)`: the callback an owned function value.
  function blobCallback(arg, locals) {
    const bare = strip(arg);
    const type = 'fn<void;optional<host<blob>>>';
    const value = ts.isArrowFunction(bare) || ts.isFunctionExpression(bare) ? ctx.closure(bare, locals, type)
      : ctx.expression(bare, locals);
    if (value.type !== type) fail(arg, `the toBlob callback must take a Blob | null and return nothing, got ${value.type}`);
    return ctx.ownedFunction(value, 'func<void;optional<host<blob>>>', arg);
  }

  function call(node, locals) {
    const target = strip(node.expression);
    if (!ts.isPropertyAccessExpression(target)) return undefined;
    const method = target.name.text;
    // `imageData.data.set(bytes, offset?)`.
    if (isImageBytes(strip(target.expression))) {
      if (method !== 'set') fail(node, `ImageData.data.${method} is not supported by the host layer`);
      const args = arguments_(node, 'ImageData.data', 'set', [1, 2]);
      const image = lower(strip(target.expression).expression, locals, 'host<imagedata>', 'the ImageData');
      let source = strip(args[0]);
      // A clamped copy of bytes is the bytes.
      if (ts.isNewExpression(source) && ts.isIdentifier(source.expression) && source.expression.text === 'Uint8ClampedArray'
          && source.arguments?.length === 1) source = source.arguments[0];
      // A Uint8ClampedArray's bytes are the pixels as they are.
      const clamped = ctx.expression(strip(source), locals);
      const bytes = clamped.type === 'typed<u8c>' ? { kind: 'byteview', input: clamped.ir }
        : lower(source, locals, 'bytes', 'the pixels');
      const offset = args[1] ? lower(args[1], locals, 'f64', 'the offset') : literal(0);
      return host('imageData.set', [image, bytes, offset], 'void');
    }
    const owner = ownerOf(target.expression);
    if (!owner) return undefined;
    if (ctx.optionalLink(node) || ctx.optionalLink(target)) return undefined;
    const receiver = lower(target.expression, locals, typeOf(owner), `the ${owner}`);
    const unsupported = () => fail(node, `${owner}.${method} is not supported by the host layer`);
    if (CANVASES.has(owner)) {
      if (method === 'getContext') {
        const args = arguments_(node, owner, method, [1]);
        const kind = strip(args[0]);
        if (!ts.isStringLiteralLike(kind) || kind.text !== '2d') fail(node, "only getContext('2d') is supported in compiled code");
        return host('canvas.getContext', [receiver, lower(args[0], locals, 'text', 'the context type')], 'optional<host<context2d>>');
      }
      if (method === 'toDataURL' && owner === 'HTMLCanvasElement') {
        const args = arguments_(node, owner, method, [0, 1]);
        return host('canvas.toDataURL', [receiver, optionalText(args[0], locals, 'the image type')], 'text');
      }
      if (method === 'toBlob' && owner === 'HTMLCanvasElement') {
        const args = arguments_(node, owner, method, [1, 2]);
        return host('canvas.toBlob', [receiver, blobCallback(args[0], locals), optionalText(args[1], locals, 'the image type')], 'void');
      }
      if (method === 'convertToBlob' && owner === 'OffscreenCanvas') {
        const args = arguments_(node, owner, method, [0, 1]);
        let type = none('optionaltext');
        if (args[0] && !ctx.isUndefined(strip(args[0]))) {
          const options = env.literalProperties(args[0], 'ImageEncodeOptions', ['type']);
          if (!options) fail(args[0], 'convertToBlob options must be an object literal');
          if (options.has('type')) type = optionalText(options.get('type'), locals, 'the image type');
        }
        return host('canvas.convertToBlob', [receiver, type], 'promise<host<blob>>');
      }
      unsupported();
    }
    if (owner === 'CanvasGradient') {
      if (method !== 'addColorStop') unsupported();
      const args = arguments_(node, owner, method, [2]);
      return host('gradient.addColorStop', [receiver, lower(args[0], locals, 'f64', 'the offset'),
        lower(args[1], locals, 'text', 'the color')], 'void');
    }
    const prefix = owner === 'Path2D' ? 'path' : 'ctx';
    if (Object.hasOwn(owner === 'Path2D' ? PATH_NUMBERS : CONTEXT_NUMBERS, method)) {
      const count = (owner === 'Path2D' ? PATH_NUMBERS : CONTEXT_NUMBERS)[method];
      const args = arguments_(node, owner, method, [count]);
      return host(`${prefix}.${method}`, [receiver, ...numbers(args, 0, count, locals, `${owner}.${method}`)], 'void');
    }
    if (method === 'closePath' || owner !== 'Path2D' && CONTEXT_BARE.has(method)) {
      arguments_(node, owner, method, [0]);
      return host(`${prefix}.${method}`, [receiver], 'void');
    }
    if (method === 'arc' || method === 'ellipse') {
      const count = method === 'arc' ? 5 : 7;
      const args = arguments_(node, owner, method, [count, count + 1]);
      return host(`${prefix}.${method}`, [receiver, ...numbers(args, 0, count, locals, `${owner}.${method}`),
        flag(args[count], locals)], 'void');
    }
    if (owner === 'Path2D') {
      if (method !== 'addPath') unsupported();
      const args = arguments_(node, owner, method, [1]);
      return host('path.addPath', [receiver, lower(args[0], locals, 'host<path2d>', 'the path')], 'void');
    }
    // The context's own methods.
    switch (method) {
      case 'fill':
      case 'clip': {
        const args = arguments_(node, owner, method, [0, 1, 2]);
        if (args[0] && isPath(args[0])) {
          return host(`ctx.${method}Path`, [receiver, lower(args[0], locals, 'host<path2d>', 'the path'),
            optionalText(args[1], locals, 'the fill rule')], 'void');
        }
        if (args.length > 1) fail(node, `${owner}.${method} takes a path and a fill rule`);
        return host(`ctx.${method}`, [receiver, optionalText(args[0], locals, 'the fill rule')], 'void');
      }
      case 'stroke': {
        const args = arguments_(node, owner, method, [0, 1]);
        if (!args.length) return host('ctx.stroke', [receiver], 'void');
        return host('ctx.strokePath', [receiver, lower(args[0], locals, 'host<path2d>', 'the path')], 'void');
      }
      case 'createLinearGradient': {
        const args = arguments_(node, owner, method, [4]);
        return host('ctx.createLinearGradient', [receiver, ...numbers(args, 0, 4, locals, method)], 'host<gradient>');
      }
      case 'createRadialGradient': {
        const args = arguments_(node, owner, method, [6]);
        return host('ctx.createRadialGradient', [receiver, ...numbers(args, 0, 6, locals, method)], 'host<gradient>');
      }
      case 'createImageData': {
        const args = arguments_(node, owner, method, [2]);
        return host('ctx.createImageData', [receiver, ...numbers(args, 0, 2, locals, method)], 'host<imagedata>');
      }
      case 'getImageData': {
        const args = arguments_(node, owner, method, [4]);
        return host('ctx.getImageData', [receiver, ...numbers(args, 0, 4, locals, method)], 'host<imagedata>');
      }
      case 'putImageData': {
        const args = arguments_(node, owner, method, [3]);
        return host('ctx.putImageData', [receiver, lower(args[0], locals, 'host<imagedata>', 'the ImageData'),
          ...numbers(args, 1, 2, locals, method)], 'void');
      }
      case 'drawImage': {
        const args = arguments_(node, owner, method, [3, 5, 9]);
        if (!CANVASES.has(ownerOf(args[0]))) fail(args[0], 'drawImage draws a canvas in compiled code');
        const image = lower(args[0], locals, 'host<canvas>', 'the image');
        const op = args.length === 3 ? 'ctx.drawCanvasAt' : args.length === 5 ? 'ctx.drawCanvasSized' : 'ctx.drawCanvas';
        return host(op, [receiver, image, ...numbers(args, 1, args.length - 1, locals, method)], 'void');
      }
      case 'fillText':
      case 'strokeText': {
        const args = arguments_(node, owner, method, [3, 4]);
        const max = args[3] ? ctx.coerce(ctx.expression(strip(args[3]), locals), 'optionalnumber', args[3]) : none('optionalnumber');
        return host(`ctx.${method}`, [receiver, lower(args[0], locals, 'text', 'the text'),
          ...numbers(args, 1, 2, locals, method), max], 'void');
      }
      case 'setLineDash': {
        const args = arguments_(node, owner, method, [1]);
        return host('ctx.setLineDash', [receiver, lower(args[0], locals, 'array<f64>', 'the dash segments')], 'void');
      }
      case 'getLineDash':
        arguments_(node, owner, method, [0]);
        return host('ctx.getLineDash', [receiver], 'array<f64>');
      case 'measureText':
        fail(node, 'measureText is supported as ctx.measureText(text).width');
      // falls through (fail throws)
      default:
        unsupported();
    }
  }

  // `new Uint8Array(imageData.data)`: a copy of the pixels.
  function pixels(node, locals) {
    if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'Uint8Array'
        || node.arguments?.length !== 1 || !isImageBytes(strip(node.arguments[0]))) return undefined;
    const image = strip(node.arguments[0]).expression;
    return host('imageData.data', [lower(image, locals, 'host<imagedata>', 'the ImageData')], 'typed<u8>');
  }

  function expression(node, locals) {
    const made = construct(node, locals) ?? pixels(node, locals);
    if (made) return made;
    if (ts.isPropertyAccessExpression(node) && !(ts.isCallExpression(node.parent) && strip(node.parent.expression) === node)
        && !(isImageBytes(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'set')) {
      if (ctx.optionalLink(node)) return undefined;
      return read(node, locals);
    }
    if (ts.isCallExpression(node)) return call(node, locals);
    return undefined;
  }

  // `canvas.width = ...`, `ctx.fillStyle = ...` and the other settable properties.
  function assignment(node, locals) {
    const left = node.left;
    const owner = ownerOf(left.expression);
    if (!owner) return undefined;
    const name = left.name.text;
    if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) fail(node, `only = assigns ${owner}.${name}`);
    const receiver = lower(left.expression, locals, typeOf(owner), `the ${owner}`);
    const statement = ir => [{ kind: 'expr', value: ir.ir }];
    if (CANVASES.has(owner) && (name === 'width' || name === 'height')) {
      return statement(host(name === 'width' ? 'canvas.setWidth' : 'canvas.setHeight',
        [receiver, lower(node.right, locals, 'f64', `the ${name}`)], 'void'));
    }
    if (!CONTEXTS.has(owner)) fail(left, `${owner}.${name} cannot be set in compiled code`);
    if (name === 'fillStyle' || name === 'strokeStyle') {
      const kind = name === 'fillStyle' ? 'Fill' : 'Stroke';
      if (ownerOf(node.right) === 'CanvasGradient') {
        return statement(host(`ctx.set${kind}Gradient`, [receiver, lower(node.right, locals, 'host<gradient>', 'the gradient')], 'void'));
      }
      return statement(host(`ctx.set${kind}Color`, [receiver, lower(node.right, locals, 'text', `the ${name}`)], 'void'));
    }
    if (NUMBER_PROPERTIES.has(name)) return statement(host(setter(name), [receiver, lower(node.right, locals, 'f64', `the ${name}`)], 'void'));
    if (TEXT_PROPERTIES.has(name)) return statement(host(setter(name), [receiver, lower(node.right, locals, 'text', `the ${name}`)], 'void'));
    if (name === 'imageSmoothingEnabled') {
      return statement(host(setter(name), [receiver, lower(node.right, locals, 'bool', 'imageSmoothingEnabled')], 'void'));
    }
    fail(left, `${owner}.${name} cannot be set in compiled code`);
  }

  // `imageData.data.set(...)`, which changes the ImageData rather than a typed array local.
  const isPixelWrite = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(strip(node.expression))
    && isImageBytes(strip(strip(node.expression).expression));

  return { expression, assignment, isPixelWrite };
}
