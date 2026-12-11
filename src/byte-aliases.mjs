// Which byte values may share memory, and which of that memory the program writes.
//
// A Uint8Array view (`subarray`, `new Uint8Array(buffer, offset)`, `.buffer`, a DataView) shares
// its source's bytes in JavaScript. The compiled code keeps a borrowed view as a slice and owns
// its stored bytes, so storing a view (returning it, keeping it in a field or an array) copies
// it. The copy is exact when no code writes those bytes while both can be read: then reading
// the copy and reading the source see the same bytes, as sharing would.
//
// This is a whole-program, flow-insensitive points-to analysis over "memories": one per place
// bytes are made (`new Uint8Array(n)`, `slice`, a host result, ...) and one per parameter of a
// function called from outside the program. Every byte-valued expression gets the set of memories
// it may view. Values held in containers are summarized coarsely, which only adds sharing:
// - a record or class field is one node per field name, whatever the object;
// - array, Map and Set elements, values a generator yields, and every value passed to or
//   returned from a call the analysis cannot resolve, are one `heap` node, which also flows into
//   the parameters of every function that may be called that way (closures, functions used as
//   values, methods named by such calls).
// Writes (element writes, `set`/`fill`/`copyWithin`/`sort`/`reverse`, DataView setters, host
// calls that may fill their arguments) mark every memory their target may view.
import ts from 'typescript';

const K = ts.SyntaxKind;
const TYPED = new Set(['Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array',
  'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Float16Array']);
const BYTE_TYPES = new Set([...TYPED, 'ArrayBuffer', 'SharedArrayBuffer', 'ArrayBufferLike', 'DataView']);
// Typed array and DataView methods that write their receiver.
const WRITING_METHODS = new Set(['set', 'fill', 'copyWithin', 'sort', 'reverse']);
// Byte-valued results of built-ins over a byte receiver that view it (rather than copy it).
const VIEWING_METHODS = new Set(['subarray']);
// Built-ins that may keep an argument (in a container, a promise, an object): a byte argument
// of one escapes to the heap. Other built-ins only read their arguments.
const STORING = new Set(['push', 'unshift', 'splice', 'set', 'add', 'concat', 'of', 'fill', 'with', 'toSpliced',
  'resolve', 'reject', 'assign', 'defineProperty', 'setPrototypeOf', 'all', 'allSettled', 'race', 'any', 'then',
  'catch', 'finally', 'from', 'fromEntries', 'apply', 'call', 'bind', 'construct', 'freeze']);

export function createByteAliases({ checker, files, isDefaultLibrary, identity }) {
  const allNodes = [];
  const nodes = new Map();
  const exprNodes = new Map();
  const writes = [];
  let memories = 0;
  const heap = makeNode();
  const memoryOf = new Map();

  function makeNode() {
    const node = { pts: new Set(), out: new Set() };
    allNodes.push(node);
    return node;
  }
  function named(key) {
    let node = nodes.get(key);
    if (!node) nodes.set(key, node = makeNode());
    return node;
  }
  const fieldNode = name => named('field:' + name);
  const symbolNode = symbol => named(identity(symbol));
  const returnNode = declaration => named('return:' + declarationId(declaration));
  const paramNode = declaration => named('param:' + declarationId(declaration));
  const declarationIds = new Map();
  function declarationId(declaration) {
    const key = identity(declaration);
    if (!declarationIds.has(key)) declarationIds.set(key, declarationIds.size);
    return declarationIds.get(key);
  }
  function flow(from, to) {
    if (from !== to) from.out.add(to);
  }
  // A memory made at `site`.
  function fresh(site) {
    let id = memoryOf.get(site);
    if (id === undefined) memoryOf.set(site, id = memories++);
    const node = makeNode();
    node.pts.add(id);
    return node;
  }

  const builtinDeclaration = declaration => !declaration || isDefaultLibrary(declaration.getSourceFile());
  function typeName(type) {
    const symbol = type.aliasSymbol ?? type.getSymbol();
    return symbol?.getName();
  }
  // A type that is (or may be, through a union or a Promise) a typed array, ArrayBuffer or DataView.
  function isBytes(type, depth = 0) {
    if (!type || depth > 3) return false;
    if (type.isUnion()) return type.types.some(part => isBytes(part, depth + 1));
    const name = typeName(type);
    if (name && BYTE_TYPES.has(name)) return type.getSymbol()?.declarations?.every(builtinDeclaration) ?? false;
    if (name === 'Promise' || name === 'PromiseLike') return isBytes(checker.getTypeArguments(type)?.[0], depth + 1);
    return false;
  }
  // A type whose values may hold bytes: bytes, or arrays, tuples, Maps, Sets, promises and
  // objects of them.
  const holding = new Map();
  function holdsBytes(type, depth = 0) {
    if (!type || depth > 4) return false;
    if (holding.has(type)) return holding.get(type);
    holding.set(type, false);
    let result = isBytes(type);
    if (!result && type.isUnionOrIntersection()) result = type.types.some(part => holdsBytes(part, depth + 1));
    if (!result && type.flags & ts.TypeFlags.Object) {
      const args = checker.getTypeArguments?.(type) ?? [];
      result = args.some(arg => holdsBytes(arg, depth + 1))
        || (ts.getObjectFlags(type) & ts.ObjectFlags.Anonymous || ts.getObjectFlags(type) & ts.ObjectFlags.Interface
          || ts.getObjectFlags(type) & ts.ObjectFlags.Class) && !builtinType(type)
          && checker.getPropertiesOfType(type).some(property => holdsBytes(checker.getTypeOfSymbol(property), depth + 1));
    }
    holding.set(type, result);
    return result;
  }
  const builtinType = type => type.getSymbol()?.declarations?.every(builtinDeclaration) ?? false;
  const holdsAt = node => {
    try {
      return holdsBytes(checker.getTypeAtLocation(node));
    } catch {
      return false;
    }
  };
  const bytesAt = node => {
    try {
      return isBytes(checker.getTypeAtLocation(node));
    } catch {
      return false;
    }
  };
  const strip = node => {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
        || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression?.(node)) node = node.expression;
    return node;
  };
  function symbolAt(node) {
    let symbol = node.parent && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  }

  // Functions by the name a property call uses, for calls the checker resolves to a signature
  // with no body (an interface member) or to a method subclasses may override.
  const byName = new Map();
  // Functions that may be called where the analysis cannot see the call.
  const indirect = new Set();
  const isFunction = node => ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node)
    || ts.isFunctionExpression(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node)
    || ts.isSetAccessorDeclaration(node);
  function memberName(fn) {
    if ((ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn) || ts.isSetAccessorDeclaration(fn)) && fn.name
        && (ts.isIdentifier(fn.name) || ts.isPrivateIdentifier(fn.name) || ts.isStringLiteral(fn.name))) return fn.name.text;
    const parent = fn.parent;
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && parent && (ts.isPropertyAssignment(parent)
        || ts.isPropertyDeclaration(parent)) && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name))) return parent.name.text;
    return undefined;
  }

  function params(fn) {
    return fn.parameters.map(param => ts.isIdentifier(param.name) ? symbolNode(checker.getSymbolAtLocation(param.name)) : paramNode(param));
  }
  // Arguments flowing into the parameters of `fn`.
  function passArguments(fn, args) {
    const targets = params(fn);
    args.forEach((arg, index) => {
      if (ts.isSpreadElement(arg)) {
        targets.slice(index).forEach(target => flow(heap, target));
        return;
      }
      const target = targets[Math.min(index, targets.length - 1)];
      if (target && bytesAt(arg)) flow(expr(arg), target);
    });
  }
  // A call the analysis cannot follow: byte arguments escape to the heap, the result may be any.
  function escape(args) {
    for (const arg of args) {
      if (ts.isSpreadElement(arg)) continue;
      if (bytesAt(arg)) flow(expr(arg), heap);
    }
  }

  // The node of a byte-valued expression's memories.
  function expr(node) {
    node = strip(node);
    let result = exprNodes.get(node);
    if (result) return result;
    result = makeNode();
    exprNodes.set(node, result);
    for (const source of sources(node)) flow(source, result);
    return result;
  }

  function sources(node) {
    if (ts.isIdentifier(node)) {
      const symbol = symbolAt(node);
      if (!symbol || symbol.declarations?.every(builtinDeclaration)) return [heap];
      return [symbolNode(symbol)];
    }
    if (ts.isConditionalExpression(node)) return [expr(node.whenTrue), expr(node.whenFalse)];
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if ([K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken].includes(op)) return [expr(node.left), expr(node.right)];
      if (op === K.CommaToken) return [expr(node.right)];
      if (op === K.EqualsToken || op === K.QuestionQuestionEqualsToken || op === K.BarBarEqualsToken) return [expr(node.right)];
      return [];
    }
    if (ts.isAwaitExpression(node)) return [expr(node.expression)];
    if (ts.isYieldExpression(node)) return [heap];
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (name === 'buffer' && bytesAt(node.expression)) return [expr(node.expression)];
      return [fieldNode(name)];
    }
    if (ts.isElementAccessExpression(node)) {
      const key = strip(node.argumentExpression);
      if (ts.isStringLiteral(key)) return [fieldNode(key.text)];
      return [heap];
    }
    if (ts.isCallExpression(node)) return callSources(node);
    if (ts.isNewExpression(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (declaration && !builtinDeclaration(declaration)) return [fresh(node)];
      const name = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      const [first] = node.arguments ?? [];
      // A view of an ArrayBuffer shares it; a typed array made from another copies it.
      if (first && (name === 'DataView' || TYPED.has(name)) && bytesAt(first)) {
        const type = checker.getTypeAtLocation(first);
        const parts = type.isUnion() ? type.types : [type];
        const buffer = name === 'DataView' || parts.some(part => /ArrayBuffer/u.test(typeName(part) ?? ''));
        if (buffer) return [expr(first), fresh(node)];
      }
      // Built-in constructors other than typed arrays may keep their arguments (`new Map`).
      if (!(name && (TYPED.has(name) || name === 'DataView'))) escape(node.arguments ?? []);
      return [fresh(node)];
    }
    return [heap, fresh(node)];
  }

  function callSources(node) {
    const callee = strip(node.expression);
    const signature = checker.getResolvedSignature(node);
    const declaration = signature?.declaration;
    const args = [...node.arguments];
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = callee.expression;
      const name = callee.name.text;
      if (bytesAt(receiver) && builtinDeclaration(declaration)) {
        // Typed array methods copy their arguments; `subarray` views the receiver.
        if (VIEWING_METHODS.has(name)) return [expr(receiver)];
        return [fresh(node)];
      }
    }
    if (declaration && !builtinDeclaration(declaration) && isFunction(declaration) && declaration.body) {
      // A method may be overridden: a call reaches every function of its name.
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const targets = name && (ts.isMethodDeclaration(declaration) || memberName(declaration)) ? byName.get(name) ?? [declaration] : [declaration];
      for (const fn of targets) passArguments(fn, args);
      return targets.map(fn => returnNode(fn));
    }
    if (ts.isPropertyAccessExpression(callee) && (!declaration || !builtinDeclaration(declaration))) {
      // An interface member or a function-valued property: every function of that name.
      const targets = byName.get(callee.name.text) ?? [];
      for (const fn of targets) passArguments(fn, args);
      escape(args);
      return [heap, ...targets.map(fn => returnNode(fn))];
    }
    const builtinName = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    if (!declaration || !builtinDeclaration(declaration)) {
      escape(args);
      return [heap, fresh(node)];
    }
    if (STORING.has(builtinName)) escape(args);
    // A built-in over containers (`items.at(0)`, `map.get(key)`) or passing a value on
    // (`Promise.resolve(bytes)`) returns what they hold; a built-in making bytes (`encode`,
    // `Uint8Array.of`, `crypto.subtle.digest`) returns new memory.
    const container = ts.isPropertyAccessExpression(callee) && holdsAt(callee.expression);
    const passes = STORING.has(builtinName) && args.some(arg => ts.isSpreadElement(arg) || holdsAt(arg));
    return container || passes ? [heap, fresh(node)] : [fresh(node)];
  }

  // Record where `node` stores `value` (a byte-valued expression).
  function store(target, value) {
    target = strip(target);
    const from = expr(value);
    if (ts.isIdentifier(target)) {
      const symbol = symbolAt(target);
      if (symbol) flow(from, symbolNode(symbol));
    } else if (ts.isPropertyAccessExpression(target)) {
      flow(from, fieldNode(target.name.text));
    } else if (ts.isElementAccessExpression(target)) {
      const key = strip(target.argumentExpression);
      flow(from, ts.isStringLiteral(key) ? fieldNode(key.text) : heap);
    } else {
      flow(from, heap);
    }
  }
  // A binding pattern receiving what `source` (a node) holds.
  function bind(name, source) {
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol) flow(source, symbolNode(symbol));
      return;
    }
    if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements) {
        const key = element.propertyName ?? element.name;
        const field = ts.isIdentifier(key) || ts.isStringLiteral(key) ? fieldNode(key.text) : heap;
        bind(element.name, element.dotDotDotToken ? heap : field);
        if (element.initializer && bytesAt(element.initializer)) bind(element.name, expr(element.initializer));
      }
      return;
    }
    if (ts.isArrayBindingPattern(name)) {
      for (const element of name.elements) {
        if (ts.isOmittedExpression(element)) continue;
        bind(element.name, heap);
        if (element.initializer && bytesAt(element.initializer)) bind(element.name, expr(element.initializer));
      }
    }
  }
  function write(target) {
    if (initializing(strip(target))) return;
    writes.push(expr(target));
  }

  // A write that fills a fresh typed array before anything else can see it: `out` is a local
  // made by `new Uint8Array(n)` (or another fresh typed array) and never reassigned, the write is
  // in the function that makes it, and every use of `out` that could let another value see its
  // bytes (passing, returning, storing it, a view, a closure) comes after every write and in no
  // loop with one. Nothing can observe such a write differently in a copy and a view.
  const initializers = new Map();
  function initializing(target) {
    if (!ts.isIdentifier(target)) return false;
    const symbol = checker.getSymbolAtLocation(target);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
    if (!initializers.has(declaration)) initializers.set(declaration, initializesOnly(declaration, symbol));
    const writesOf = initializers.get(declaration);
    return Boolean(writesOf?.has(target));
  }
  // The identifiers of `declaration`'s initialization writes, or undefined.
  function initializesOnly(declaration, symbol) {
    const init = declaration.initializer && strip(declaration.initializer);
    if (!init || !ts.isNewExpression(init) || !ts.isIdentifier(init.expression) || !TYPED.has(init.expression.text)) return undefined;
    const [first] = init.arguments ?? [];
    if (first && bytesAt(first) && /ArrayBuffer/u.test(typeName(checker.getTypeAtLocation(first)) ?? '')) return undefined;
    const owner = enclosingFunction(declaration) ?? declaration.getSourceFile();
    const written = [];
    const escaping = [];
    let ok = true;
    (function walk(node) {
      if (!ok) return;
      if (ts.isIdentifier(node) && node !== declaration.name && checker.getSymbolAtLocation(node) === symbol) {
        if ((enclosingFunction(node) ?? node.getSourceFile()) !== owner) ok = false;
        const use = useOf(node);
        if (use === 'write') written.push(node);
        else if (use === 'escape') escaping.push(node);
        else if (use === 'assign') ok = false;
      }
      ts.forEachChild(node, walk);
    })(owner);
    if (!ok) return undefined;
    const loopOf = node => {
      for (let at = node.parent; at && at !== owner; at = at.parent) {
        if (ts.isIterationStatement(at, false)) return at;
      }
      return undefined;
    };
    const within = (node, loop) => node.pos >= loop.pos && node.end <= loop.end;
    for (const w of written) {
      for (const e of escaping) {
        if (e.pos < w.pos) return undefined;
        for (let loop = loopOf(w); loop; loop = loopOf(loop)) if (within(e, loop)) return undefined;
      }
    }
    return new Set(written);
  }
  // How an identifier naming a typed array is used: a write of its elements, a read that lets
  // nothing else see the bytes, an assignment to the name, or an escape.
  function useOf(node) {
    let parent = node.parent;
    let child = node;
    while (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)) {
      child = parent;
      parent = parent.parent;
    }
    if (ts.isBinaryExpression(parent) && parent.left === child && parent.operatorToken.kind >= K.FirstAssignment
        && parent.operatorToken.kind <= K.LastAssignment) return 'assign';
    if (ts.isElementAccessExpression(parent) && parent.expression === child) {
      const outer = parent.parent;
      const assigned = ts.isBinaryExpression(outer) && outer.left === parent && outer.operatorToken.kind >= K.FirstAssignment
        && outer.operatorToken.kind <= K.LastAssignment;
      const stepped = (ts.isPrefixUnaryExpression(outer) || ts.isPostfixUnaryExpression(outer))
        && (outer.operator === K.PlusPlusToken || outer.operator === K.MinusMinusToken);
      return assigned || stepped ? 'write' : 'read';
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      const name = parent.name.text;
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (call && WRITING_METHODS.has(name)) return 'write';
      if (name === 'length' || name === 'byteLength' || name === 'byteOffset') return 'read';
      if (call && ['slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at', 'every', 'some', 'find', 'findIndex',
        'reduce', 'forEach', 'map', 'filter', 'toString'].includes(name)) return 'read';
      return 'escape';
    }
    if (ts.isSpreadElement(parent) || ts.isForOfStatement(parent) && parent.expression === child) return 'read';
    return 'escape';
  }

  function enclosingFunction(node) {
    for (let at = node.parent; at; at = at.parent) if (isFunction(at)) return at;
    return undefined;
  }

  // Collect functions by name, and the ones called out of sight.
  function collect(node) {
    if (isFunction(node)) {
      const name = memberName(node);
      if (name) {
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(node);
      }
      // A function expression is a value; a declaration may be used as one (checked at its uses).
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        const call = node.parent && ts.isCallExpression(strip(node.parent)) && strip(node.parent.expression) === node;
        if (!call) indirect.add(node);
      }
    }
    if (ts.isIdentifier(node) && !isCallee(node) && !isDeclarationName(node)) {
      const symbol = symbolAt(node);
      for (const declaration of symbol?.declarations ?? []) {
        if (isFunction(declaration) && !builtinDeclaration(declaration)) indirect.add(declaration);
      }
    }
    if (ts.isPropertyAccessExpression(node) && !isCallee(node)) {
      for (const fn of byNamePending(node.name.text)) indirect.add(fn);
    }
    ts.forEachChild(node, collect);
  }
  // Property reads of methods are resolved after all functions are collected.
  const pendingNames = new Set();
  function byNamePending(name) {
    pendingNames.add(name);
    return [];
  }
  function isCallee(node) {
    const parent = node.parent;
    return parent && (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && strip(parent.expression) === node;
  }
  function isDeclarationName(node) {
    const parent = node.parent;
    return parent && 'name' in parent && parent.name === node;
  }

  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name) ? bytesAt(node.initializer) : true) bind(node.name, bytesAt(node.initializer) ? expr(node.initializer) : heap);
    } else if (ts.isParameter(node)) {
      if (node.initializer && bytesAt(node.initializer)) bind(node.name, expr(node.initializer));
      if (!ts.isIdentifier(node.name)) bind(node.name, heap);
      if (ts.isParameterPropertyDeclaration?.(node, node.parent) && ts.isIdentifier(node.name)) {
        flow(symbolNode(checker.getSymbolAtLocation(node.name)), fieldNode(node.name.text));
      }
    } else if (ts.isPropertyDeclaration(node) && node.initializer && bytesAt(node.initializer)) {
      if (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)) flow(expr(node.initializer), fieldNode(node.name.text));
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const assign = op === K.EqualsToken || op === K.QuestionQuestionEqualsToken || op === K.BarBarEqualsToken
        || op === K.AmpersandAmpersandEqualsToken;
      if (assign && ts.isArrayLiteralExpression(strip(node.left))) {
        for (const element of strip(node.left).elements) if (bytesAt(element)) flow(heap, expr(element));
        for (const element of strip(node.left).elements) if (ts.isIdentifier(strip(element))) store(element, node.left);
      } else if (assign && bytesAt(node.right)) {
        store(node.left, node.right);
      }
      if (op >= K.FirstCompoundAssignment && op <= K.LastCompoundAssignment || op === K.EqualsToken) {
        elementWrite(node.left);
      }
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) elementWrite(node.operand);
    } else if (ts.isReturnStatement(node) && node.expression && bytesAt(node.expression)) {
      const fn = enclosingFunction(node);
      if (fn) flow(expr(node.expression), returnNode(fn));
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && bytesAt(node.body)) {
      flow(expr(node.body), returnNode(node));
    } else if (ts.isYieldExpression(node) && node.expression && bytesAt(node.expression)) {
      flow(expr(node.expression), heap);
    } else if (ts.isPropertyAssignment(node) && bytesAt(node.initializer)) {
      if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) flow(expr(node.initializer), fieldNode(node.name.text));
      else flow(expr(node.initializer), heap);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      if (symbol && bytesAt(node.name)) flow(symbolNode(symbol), fieldNode(node.name.text));
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) if (!ts.isSpreadElement(element) && bytesAt(element)) flow(expr(element), heap);
    } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const initializer = node.initializer;
      if (ts.isVariableDeclarationList(initializer)) for (const declaration of initializer.declarations) bind(declaration.name, heap);
      else if (bytesAt(initializer)) flow(heap, expr(initializer));
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      bind(node.variableDeclaration.name, heap);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      callWrites(node);
      if (bytesAt(node)) expr(node);
      else if (ts.isCallExpression(node)) callSources(node);
      else if (node.arguments) escapeUnresolved(node);
    }
    if (isFunction(node) && indirect.has(node)) {
      for (const param of params(node)) flow(heap, param);
      flow(returnNode(node), heap);
    }
    if (ts.isExpression(node) && bytesAt(node) && !ts.isTypeNode?.(node)) expr(node);
    ts.forEachChild(node, visit);
  }

  function escapeUnresolved(node) {
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (declaration && !builtinDeclaration(declaration)) passArguments(declaration, [...node.arguments]);
    else escape([...node.arguments]);
  }

  // `bytes[i] = v` and `bytes[i]++` write the bytes.
  function elementWrite(target) {
    target = strip(target);
    if (ts.isElementAccessExpression(target) && bytesAt(target.expression)) write(target.expression);
  }
  // Calls that write bytes: their methods, DataView setters, and host functions given bytes.
  function callWrites(node) {
    const callee = strip(node.expression);
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const args = [...(node.arguments ?? [])];
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(callee) && bytesAt(callee.expression)
        && builtinDeclaration(declaration)) {
      const name = callee.name.text;
      if (WRITING_METHODS.has(name) || /^set(?:U?Int|Float|BigU?Int)\d+$/u.test(name)) write(callee.expression);
    }
    const builtin = builtinDeclaration(declaration);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    const writer = builtin ? ['getRandomValues', 'encodeInto'].includes(name) || /^Atomics$/u.test(
      ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : '')
      : !declaration || !isFunction(declaration) || !declaration.body;
    // A host function (declared, not compiled) may fill the bytes it is given.
    const host = declaration && !builtin && !declaration.body && !files.has(declaration.getSourceFile());
    if (builtin ? writer : host) for (const arg of args) if (!ts.isSpreadElement(arg) && bytesAt(arg)) write(arg);
  }

  // Exported functions are called from outside with bytes of their own.
  function exported(fn) {
    for (const param of params(fn)) {
      const node = makeNode();
      node.pts.add(memories++);
      flow(node, param);
    }
  }

  for (const file of files) collect(file);
  for (const name of pendingNames) for (const fn of byName.get(name) ?? []) indirect.add(fn);
  for (const file of files) {
    for (const statement of file.statements) {
      const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
      if (modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
        if (ts.isFunctionDeclaration(statement)) exported(statement);
        if (ts.isClassDeclaration(statement)) for (const member of statement.members) if (isFunction(member) && member.body) exported(member);
      }
    }
  }
  for (const file of files) visit(file);

  // Propagate memories along flows.
  function solve() {
    const work = allNodes.filter(node => node.pts.size);
    const queued = new Set(work);
    while (work.length) {
      const node = work.pop();
      queued.delete(node);
      for (const next of node.out) {
        let grew = false;
        for (const id of node.pts) if (!next.pts.has(id)) {
          next.pts.add(id);
          grew = true;
        }
        if (grew && !queued.has(next)) {
          queued.add(next);
          work.push(next);
        }
      }
    }
  }
  solve();
  const written = new Set();
  for (const node of writes) for (const id of node.pts) written.add(id);

  return {
    // Whether copying the bytes `node` views is exact: no code writes any memory it may view.
    copyExact(node) {
      const known = exprNodes.get(strip(node));
      if (!known) return false;
      for (const id of known.pts) if (written.has(id)) return false;
      return true;
    },
    // Why copying is not exact, for diagnostics: the places that made the written memories it views.
    describe(node) {
      const known = exprNodes.get(strip(node));
      if (!known) return 'not analyzed';
      const sites = new Map([...memoryOf].map(([site, id]) => [id, site]));
      return [...known.pts].filter(id => written.has(id))
        .map(id => sites.get(id)?.getText?.().slice(0, 60) ?? 'a parameter of an exported function').join('; ');
    },
  };
}
