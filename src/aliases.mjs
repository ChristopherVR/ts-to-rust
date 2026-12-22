// Which collection values may share memory, which of that memory the program changes, and which
// it compares by identity.
//
// JavaScript shares a collection (an array, Map, Set, dictionary object, typed array, ArrayBuffer
// or DataView) with every reference to it, and a Uint8Array view (`subarray`,
// `new Uint8Array(buffer, offset)`, `.buffer`, a DataView) shares its source's bytes. The compiled
// code owns a collection in one place and copies it where JavaScript would share it, or, where a
// copy could be told apart, shares the collection's whole kind through handles (src/transpile.mjs,
// `failShared`). A copy is exact when no code changes the memory either side reads while both can
// be read, and no code compares it by identity: reading the copy and reading the original then see
// the same values, as sharing would. This analysis proves that per value, so values it proves
// unaliased keep the owned representation.
//
// It is a whole-program, flow-insensitive points-to analysis over "memories": one per place a
// collection is made (a literal, `new Map()`, `slice`, a host result, ...) and one per parameter
// of a function called from outside the program. Every collection-valued expression gets the set
// of memories it may be (or view). Values held in containers are summarized coarsely, which only
// adds sharing:
// - a record or class field is one node per field name, whatever the object;
// - array, Map and Set elements, values a generator yields, and every value passed to or
//   returned from a call the analysis cannot resolve, are one `heap` node, which also flows into
//   the parameters of every function that may be called that way (closures, functions used as
//   values, methods named by such calls).
// Changes (element and keyed writes, `delete`, `push`/`set`/`add`/`sort`/`fill`/..., DataView
// setters, `Object.assign` targets, host calls that may fill their arguments) mark every memory
// their target may be. Identity uses (`===`, `!==`, `Object.is`, Map keys and Set elements,
// `includes`/`indexOf` arguments) mark every memory their operand may be as observed.
import ts from 'typescript';
import { isEnumSymbol } from './enums.mjs';
import { isNodeDeclarationFile } from './host.mjs';
import { parameterSymbol } from './parameter-stores.mjs';

const K = ts.SyntaxKind;
const TYPED = new Set(['Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array',
  'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Float16Array']);
const BYTE_TYPES = new Set([...TYPED, 'ArrayBuffer', 'SharedArrayBuffer', 'ArrayBufferLike', 'DataView']);
const COLLECTIONS = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet']);
// Built-in methods that change their receiver (a typed array, array, Map or Set).
const CHANGING_METHODS = new Set(['set', 'fill', 'copyWithin', 'sort', 'reverse', 'push', 'pop', 'shift', 'unshift',
  'splice', 'delete', 'clear', 'add']);
// Built-in methods that return their receiver itself (`out.fill(0)`, `map.set(k, v)`), and
// `subarray`, which views it.
const SELF_METHODS = new Set(['fill', 'copyWithin', 'sort', 'reverse', 'set', 'add', 'subarray']);
// Array methods which allocate a result container. Its elements may alias
// another collection, but the container itself never aliases an element.
const FRESH_ARRAY_METHODS = new Set(['map', 'flatMap', 'flat', 'concat', 'slice', 'filter', 'splice',
  'toReversed', 'toSorted', 'toSpliced', 'with']);
// Built-in methods that read their receiver without changing it or letting anything else see it.
const READING_METHODS = new Set(['slice', 'indexOf', 'lastIndexOf', 'includes', 'join', 'at', 'every', 'some', 'find',
  'findIndex', 'findLast', 'findLastIndex', 'reduce', 'reduceRight', 'forEach', 'map', 'filter', 'flatMap', 'toString',
  'get', 'has', 'keys', 'values', 'entries', 'toSorted', 'toReversed']);
// Built-ins that may keep an argument (in a container, a promise, an object): a collection
// argument of one escapes to the heap. Other built-ins only read their arguments.
const STORING = new Set(['push', 'unshift', 'splice', 'set', 'add', 'concat', 'of', 'fill', 'with', 'toSpliced',
  'resolve', 'reject', 'assign', 'defineProperty', 'setPrototypeOf', 'all', 'allSettled', 'race', 'any', 'then',
  'catch', 'finally', 'fromEntries', 'apply', 'call', 'bind', 'construct', 'freeze']);
// Built-ins that read the elements of their arguments into a new collection (`Array.from(xs)`,
// `xs.concat(ys)`): the result holds what the arguments' elements hold.
const SPREADING = new Set(['from', 'concat']);
// Built-in methods whose first argument is compared by identity (as a key, element or search value).
const IDENTITY_METHODS = new Set(['includes', 'indexOf', 'lastIndexOf', 'has', 'get', 'set', 'add', 'delete']);

export function createAliases({ checker, files, isDefaultLibrary, identity, skipped }) {
  const allNodes = [];
  const nodes = new Map();
  const exprNodes = new Map();
  const writes = [];
  const observes = [];
  const backingReads = [];
  let memories = 0;
  const heap = makeNode();
  const memoryOf = new Map();

  function makeNode() {
    const node = { pts: new Set(), out: new Set() };
    allNodes.push(node);
    return node;
  }
  // What the program did not make itself (host values, elements of unknown collections): one
  // memory, which a change through any of them changes.
  heap.pts.add(memories++);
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

  // The view made at `site`, from `start` of its source's bytes (`mayBeWindow`).
  const windows = new Set();
  function windowAt(site, start) {
    const node = fresh(site);
    // `new Uint8Array(v.buffer, v.byteOffset)` starts where `v`, which the view may also be, does.
    const own = strip(start);
    const buffer = site.arguments[0] && strip(site.arguments[0]);
    if (ts.isPropertyAccessExpression(own) && own.name.text === 'byteOffset' && ts.isPropertyAccessExpression(buffer)
        && buffer.name.text === 'buffer' && buffer.expression.getText() === own.expression.getText()) return node;
    if (!(ts.isNumericLiteral(strip(start)) && Number(strip(start).text) === 0)) for (const id of node.pts) windows.add(id);
    return node;
  }

  const builtinDeclaration = declaration => !declaration || isDefaultLibrary(declaration.getSourceFile());
  const builtinType = type => type.getSymbol()?.declarations?.every(builtinDeclaration) ?? false;
  function typeName(type) {
    const symbol = type.aliasSymbol ?? type.getSymbol();
    return symbol?.getName();
  }
  // A dictionary: an object type of an index signature and no named properties (`Record<string, T>`).
  // (An enum object is one too: src/enums.mjs.)
  const dictionary = type => type.flags & ts.TypeFlags.Object && !checker.isArrayType(type) && !checker.isTupleType(type)
    && (isEnumSymbol(type.symbol) || checker.getIndexInfosOfType(type).length > 0 && !checker.getPropertiesOfType(type).length
    && !type.getCallSignatures().length);
  // A type that is (or may be, through a union or a Promise) a collection the analysis follows.
  function isTracked(type, depth = 0) {
    if (!type || depth > 3) return false;
    if (type.isUnion()) return type.types.some(part => isTracked(part, depth + 1));
    if (checker.isArrayType(type) || checker.isTupleType(type)) return true;
    const name = typeName(type);
    if (name && (BYTE_TYPES.has(name) || COLLECTIONS.has(name))) return builtinType(type);
    if (name === 'Promise' || name === 'PromiseLike') return isTracked(checker.getTypeArguments(type)?.[0], depth + 1);
    return dictionary(type);
  }
  // The types a container's elements, values or properties have: what reading from it gives.
  function partsOf(type) {
    const parts = [...(checker.getTypeArguments?.(type) ?? [])];
    for (const info of checker.getIndexInfosOfType(type)) parts.push(info.type);
    return parts;
  }
  // A type whose values may be or hold collections: collections, and arrays, tuples, Maps,
  // Sets, promises and objects of them.
  const holding = new Map();
  function holds(type, depth = 0) {
    if (!type || depth > 4) return false;
    if (holding.has(type)) return holding.get(type);
    holding.set(type, false);
    let result = isTracked(type);
    if (!result && type.isUnionOrIntersection()) result = type.types.some(part => holds(part, depth + 1));
    if (!result && type.flags & ts.TypeFlags.Object) {
      result = partsOf(type).some(arg => holds(arg, depth + 1))
        || (ts.getObjectFlags(type) & ts.ObjectFlags.Anonymous || ts.getObjectFlags(type) & ts.ObjectFlags.Interface
          || ts.getObjectFlags(type) & ts.ObjectFlags.Class) && !builtinType(type)
          && checker.getPropertiesOfType(type).some(property => holds(checker.getTypeOfSymbol(property), depth + 1));
    }
    holding.set(type, result);
    return result;
  }
  // Whether reading an element, value or property of a value of `type` may give a collection.
  function elementsHold(type, depth = 0) {
    if (!type || depth > 3) return false;
    if (type.isUnionOrIntersection()) return type.types.some(part => elementsHold(part, depth + 1));
    if (BYTE_TYPES.has(typeName(type) ?? '')) return false;
    return partsOf(type).some(part => holds(part))
      || !builtinType(type) && checker.getPropertiesOfType(type).some(property => holds(checker.getTypeOfSymbol(property)));
  }
  const typeAt = node => {
    try {
      return checker.getTypeAtLocation(node);
    } catch {
      return undefined;
    }
  };
  const holdsAt = node => holds(typeAt(node));
  const elementsHoldAt = node => elementsHold(typeAt(node));
  const trackedAt = node => isTracked(typeAt(node)) || entryLiteral(node);
  // An object literal that makes a dictionary (`put({ a: 1 })` of a `Record<string, number>`).
  function entryLiteral(node) {
    const bare = ts.isExpression(node) ? strip(node) : node;
    if (ts.isConditionalExpression(bare)) return entryLiteral(bare.whenTrue) || entryLiteral(bare.whenFalse);
    return ts.isObjectLiteralExpression(bare) && entryOf(bare);
  }
  // A null check observes absence, never the identity of a live collection.
  const nullish = node => {
    const type = typeAt(node);
    return type && (type.isUnion() ? type.types : [type]).every(part =>
      part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
  };
  const bytesAt = node => {
    const type = typeAt(node);
    const parts = type?.isUnion() ? type.types : [type];
    return parts.some(part => part && BYTE_TYPES.has(typeName(part) ?? '') && builtinType(part));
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
    return fn.parameters.map(param => ts.isIdentifier(param.name) ? symbolNode(parameterSymbol(checker, param)) : paramNode(param));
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
      if (!target || !trackedAt(arg)) return;
      flow(expr(arg), target);
      // An argument a rest parameter gathers is an element of its array.
      if (fn.parameters[Math.min(index, targets.length - 1)].dotDotDotToken) flow(expr(arg), heap);
    });
  }
  // A call the analysis cannot follow: collection arguments escape to the heap.
  function escape(args) {
    for (const arg of args) {
      if (ts.isSpreadElement(arg)) continue;
      if (trackedAt(arg)) flow(expr(arg), heap);
    }
  }

  const resolved = symbol => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  // The exports a member read of a module namespace may be (`ns.list`, `ns[key]`, where `ns` is
  // one module or a union of several), or nothing for a read of any other object.
  function namespaceMembers(node) {
    const type = typeAt(node.expression);
    const parts = type?.isUnion() ? type.types : type ? [type] : [];
    if (!parts.length || !parts.every(part => part.symbol?.flags & ts.SymbolFlags.ValueModule)) return undefined;
    const key = ts.isPropertyAccessExpression(node) ? undefined : typeAt(node.argumentExpression);
    const keys = !key ? [node.name.text] : (key.isUnion() ? key.types : [key]).map(part => part.isStringLiteral() ? part.value : undefined);
    return parts.flatMap(part => checker.getExportsOfModule(part.symbol))
      .filter(item => keys.includes(undefined) || keys.includes(item.name)).map(resolved);
  }
  // A namespace object may also be read through a structural type or a binding pattern, so its
  // exports are fields of their names as well.
  const namespaces = new Set();
  function namespaceFields(specifier) {
    const module = specifier && checker.getSymbolAtLocation(specifier);
    if (!module || namespaces.has(module)) return;
    namespaces.add(module);
    for (const item of checker.getExportsOfModule(module)) {
      const declaration = resolved(item).valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
          && trackedAt(declaration.name)) flow(symbolNode(resolved(item)), fieldNode(item.name));
    }
  }

  // The node of a collection-valued expression's memories.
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
    // A nullable collection can start with no storage. Do not let an absent
    // initializer alias every collection an unrelated call may have retained.
    if (nullish(node)) return [];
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
    const members = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && namespaceMembers(node);
    if (members) return members.map(symbolNode);
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (name === 'buffer' && bytesAt(node.expression)) return [expr(node.expression)];
      // A dictionary's property is one of its values.
      if (trackedAt(node.expression) && !bytesAt(node.expression)) return [heap];
      const field = fieldNode(name);
      // A library's or host's field holds what it made (an AggregateError's `errors`).
      if (!field.pts.size && checker.getSymbolAtLocation(node.name)?.declarations?.some(declaration => declaration.getSourceFile().isDeclarationFile)) {
        field.pts.add(memories++);
      }
      return [field];
    }
    if (ts.isElementAccessExpression(node)) {
      const key = strip(node.argumentExpression);
      if (ts.isStringLiteral(key) && !trackedAt(node.expression)) return [fieldNode(key.text)];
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
        if (buffer) return [expr(first), node.arguments[1] ? windowAt(node, node.arguments[1]) : fresh(node)];
      }
      if (name && (TYPED.has(name) || name === 'DataView')) return [fresh(node)];
      // Map/Set consume the iterable and keep its entries, never the
      // iterable itself. Collections inside it already flow through heap.
      if ((name === 'Map' || name === 'Set') && builtinDeclaration(declaration)) return [fresh(node)];
      // Other built-in constructors may keep their arguments (`new Response(bytes)`).
      escape(node.arguments ?? []);
      return (node.arguments ?? []).some(arg => elementsHoldAt(arg) || holdsAt(arg) && name === 'Array') ? [heap, fresh(node)] : [fresh(node)];
    }
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return [fresh(node)];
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
      if (name === 'freeze' && ts.isIdentifier(receiver) && receiver.text === 'Object'
          && builtinDeclaration(declaration) && args.length === 1 && !ts.isSpreadElement(args[0])) return [expr(args[0])];
      if (trackedAt(receiver) && builtinDeclaration(declaration)) {
        // `sort`, `fill`, `set` and `add` return the receiver; `subarray` views it. Other
        // methods make a new collection, holding the receiver's elements when they are
        // collections (`items.at(0)`, `map.get(key)`).
        if (name === 'subarray' && args.length) return [expr(receiver), windowAt(node, args[0])];
        if (SELF_METHODS.has(name)) return [expr(receiver)];
        if (FRESH_ARRAY_METHODS.has(name) && checker.isArrayType(typeAt(receiver))) return [fresh(node)];
        return elementsHoldAt(receiver) ? [heap, fresh(node)] : [fresh(node)];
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
    // A built-in over containers or passing a value on (`Promise.resolve(bytes)`,
    // `Array.from(groups)`) returns what they hold; one making a collection (`encode`,
    // `Uint8Array.of`, `Object.keys`) returns new memory.
    const container = ts.isPropertyAccessExpression(callee) && elementsHoldAt(callee.expression);
    const passes = args.some(arg => ts.isSpreadElement(arg) ? elementsHoldAt(arg.expression)
      : SPREADING.has(builtinName) ? elementsHoldAt(arg) : STORING.has(builtinName) && holdsAt(arg));
    return container || passes ? [heap, fresh(node)] : [fresh(node)];
  }

  // Record where `node` stores `value` (a collection-valued expression).
  function store(target, value) {
    target = strip(target);
    const from = expr(value);
    if (ts.isIdentifier(target)) {
      const symbol = symbolAt(target);
      if (symbol) flow(from, symbolNode(symbol));
    } else if (ts.isPropertyAccessExpression(target)) {
      flow(from, trackedAt(target.expression) ? heap : fieldNode(target.name.text));
    } else if (ts.isElementAccessExpression(target)) {
      const key = strip(target.argumentExpression);
      flow(from, ts.isStringLiteral(key) && !trackedAt(target.expression) ? fieldNode(key.text) : heap);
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
        // A dictionary's values are in the heap.
        bind(element.name, heap);
        if (element.initializer && trackedAt(element.initializer)) bind(element.name, expr(element.initializer));
      }
      return;
    }
    if (ts.isArrayBindingPattern(name)) {
      for (const element of name.elements) {
        if (ts.isOmittedExpression(element)) continue;
        // A rest binding copies the tail into a newly allocated array.
        bind(element.name, element.dotDotDotToken ? fresh(element) : heap);
        if (element.initializer && trackedAt(element.initializer)) bind(element.name, expr(element.initializer));
      }
    }
  }
  function write(target) {
    if (initializing(strip(target))) return;
    const node = expr(target);
    node.site = target;
    writes.push(node);
  }
  function observe(target) {
    observes.push(expr(target));
  }

  // A write that fills a fresh collection before anything else can see it: `out` is a local
  // made by `new Uint8Array(n)`, an array, Map, Set or object literal or `new Map()` and the like,
  // never reassigned, the write is in the function that makes it, and every use of `out` that
  // could let another value see it (passing, returning, storing it, a view, a closure) comes after
  // every write and in no loop with one. Nothing can observe such a write differently in a copy
  // and in a shared value.
  // The same holds for the writes of an `ArrayBuffer`'s views (`new DataView(out).setUint8`,
  // or through a `const` view of it).
  const initializers = new Map();
  function initializing(target) {
    const buffer = viewedBuffer(target) ?? (ts.isIdentifier(target) && constDeclaration(target)?.initializer
      ? viewedBuffer(strip(constDeclaration(target).initializer)) : undefined);
    const root = buffer ?? target;
    if (!ts.isIdentifier(root)) return false;
    const symbol = checker.getSymbolAtLocation(root);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
    if (!initializers.has(declaration)) initializers.set(declaration, initializesOnly(declaration, symbol));
    const writesOf = initializers.get(declaration);
    return Boolean(writesOf?.has(target));
  }
  function constDeclaration(node) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
      && declaration.parent.flags & ts.NodeFlags.Const ? declaration : undefined;
  }
  // `buffer` of `new DataView(buffer)` or `new Uint8Array(buffer)`, a view of a local ArrayBuffer.
  function viewedBuffer(node) {
    if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression)
        || node.expression.text !== 'DataView' && !TYPED.has(node.expression.text)) return undefined;
    const [first] = node.arguments ?? [];
    return first && ts.isIdentifier(first) && /ArrayBuffer/u.test(typeName(checker.getTypeAtLocation(first)) ?? '')
      && constDeclaration(first) ? first : undefined;
  }
  const freshCollection = init => ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init)
    || ts.isNewExpression(init) && ts.isIdentifier(init.expression)
      && (TYPED.has(init.expression.text) || ['Map', 'Set', 'Array', 'ArrayBuffer'].includes(init.expression.text))
      && builtinDeclaration(checker.getResolvedSignature(init)?.declaration);
  // The identifiers of `declaration`'s initialization writes, or undefined.
  function initializesOnly(declaration, symbol) {
    const init = declaration.initializer && strip(declaration.initializer);
    if (!init || !freshCollection(init)) return undefined;
    const [first] = ts.isNewExpression(init) ? init.arguments ?? [] : [];
    if (first && bytesAt(first) && /ArrayBuffer/u.test(typeName(checker.getTypeAtLocation(first)) ?? '')) return undefined;
    const owner = enclosingFunction(declaration) ?? declaration.getSourceFile();
    const written = [];
    const escaping = [];
    let ok = true;
    // The name and, for an ArrayBuffer, the `const` views of it.
    const names = new Set([symbol]);
    const declared = new Set([declaration.name]);
    (function walk(node) {
      if (!ok) return;
      if (ts.isIdentifier(node) && !declared.has(node) && names.has(checker.getSymbolAtLocation(node))) {
        if ((enclosingFunction(node) ?? node.getSourceFile()) !== owner) ok = false;
        const view = node.parent && ts.isNewExpression(node.parent) && viewedBuffer(node.parent) === node
          ? node.parent : undefined;
        if (view && ts.isVariableDeclaration(view.parent) && constDeclaration(view.parent.name)) {
          names.add(checker.getSymbolAtLocation(view.parent.name));
          declared.add(view.parent.name);
          return;
        }
        // A view made for one call stands where it is made.
        const use = useOf(view ?? node);
        if (view && use === 'write') {
          written.push(view);
          return;
        }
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
  // How an identifier naming a collection is used: a change, a read that lets nothing else see
  // the collection, an assignment to the name, or an escape.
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
      if (assigned || stepped) return 'write';
      // An element that is itself a collection could be changed through the element.
      return elementsHoldAt(child) ? 'escape' : 'read';
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      const name = parent.name.text;
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (call && CHANGING_METHODS.has(name)) {
        // Storing a collection argument lets the argument be reached through this one.
        return parent.parent.arguments.some(arg => holdsAt(arg)) && elementsHoldAt(child) ? 'escape' : 'write';
      }
      if (name === 'length' || name === 'byteLength' || name === 'byteOffset' || name === 'size') return 'read';
      if (call && /^set(?:Big)?(?:Uint|Int|Float)\d+$/u.test(name)) return 'write';
      if (call && /^get(?:Big)?(?:Uint|Int|Float)\d+$/u.test(name)) return 'read';
      if (call && READING_METHODS.has(name) && !elementsHoldAt(child)) return 'read';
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
    if (skipped?.has(node)) return;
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

  const IDENTITY = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken]);
  function visit(node) {
    if (skipped?.has(node)) return;
    if (ts.isEnumDeclaration(node)) flow(fresh(node), symbolNode(checker.getSymbolAtLocation(node.name)));
    if (ts.isNamespaceImport(node)) namespaceFields(node.parent.parent.moduleSpecifier);
    else if (ts.isNamespaceExport(node)) namespaceFields(node.parent.moduleSpecifier);
    if (ts.isPropertyAccessExpression(node) && (node.name.text === 'byteOffset' || node.name.text === 'buffer')
        && bytesAt(node.expression)) backingReads.push(expr(node.expression));
    if (ts.isVariableDeclaration(node) && node.initializer) {
      // `const d: Record<string, number> = { a: 1 }`: only the name has the dictionary type.
      const tracked = trackedAt(node.initializer) || ts.isIdentifier(node.name) && trackedAt(node.name);
      if (ts.isIdentifier(node.name) ? tracked : true) bind(node.name, tracked ? expr(node.initializer) : heap);
    } else if (ts.isParameter(node)) {
      if (node.initializer && trackedAt(node.initializer)) bind(node.name, expr(node.initializer));
      if (!ts.isIdentifier(node.name)) bind(node.name, heap);
      // (`copyExact` of a parameter's own name asks what it may hold.)
      if (ts.isIdentifier(node.name)) exprNodes.set(node.name, symbolNode(parameterSymbol(checker, node)));
      // A rest parameter is a new array each time.
      if (node.dotDotDotToken) bind(node.name, fresh(node));
      if (ts.isParameterPropertyDeclaration(node, node.parent) && ts.isIdentifier(node.name)) {
        flow(symbolNode(parameterSymbol(checker, node)), fieldNode(node.name.text));
      }
    } else if (ts.isPropertyDeclaration(node) && node.initializer && trackedAt(node.initializer)) {
      if (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)) flow(expr(node.initializer), fieldNode(node.name.text));
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const assign = op === K.EqualsToken || op === K.QuestionQuestionEqualsToken || op === K.BarBarEqualsToken
        || op === K.AmpersandAmpersandEqualsToken;
      if (assign && ts.isArrayLiteralExpression(strip(node.left))) {
        for (const element of strip(node.left).elements) if (trackedAt(element)) flow(heap, expr(element));
        for (const element of strip(node.left).elements) if (ts.isIdentifier(strip(element))) store(element, node.left);
      } else if (assign && trackedAt(node.right)) {
        store(node.left, node.right);
      }
      if (op >= K.FirstCompoundAssignment && op <= K.LastCompoundAssignment || op === K.EqualsToken) {
        elementWrite(node.left);
      }
      if (IDENTITY.has(op) && !nullish(node.left) && !nullish(node.right)) {
        if (trackedAt(node.left)) observe(node.left);
        if (trackedAt(node.right)) observe(node.right);
      }
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) elementWrite(node.operand);
    } else if (ts.isDeleteExpression(node)) {
      elementWrite(node.expression);
    } else if (ts.isReturnStatement(node) && node.expression && trackedAt(node.expression)) {
      const fn = enclosingFunction(node);
      if (fn) flow(expr(node.expression), returnNode(fn));
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && trackedAt(node.body)) {
      flow(expr(node.body), returnNode(node));
    } else if (ts.isYieldExpression(node) && node.expression && trackedAt(node.expression)) {
      flow(expr(node.expression), heap);
    } else if (ts.isPropertyAssignment(node) && trackedAt(node.initializer)) {
      const dict = node.parent && trackedAt(node.parent);
      if (entryOf(node.parent)) flow(expr(node.initializer), heap);
      if (!dict && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) flow(expr(node.initializer), fieldNode(node.name.text));
      else flow(expr(node.initializer), heap);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      if (symbol && trackedAt(node.name) && entryOf(node.parent)) flow(symbolNode(symbol), heap);
      if (symbol && trackedAt(node.name)) flow(symbolNode(symbol), node.parent && trackedAt(node.parent) ? heap : fieldNode(node.name.text));
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) if (!ts.isSpreadElement(element) && trackedAt(element)) flow(expr(element), heap);
    } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const initializer = node.initializer;
      if (ts.isVariableDeclarationList(initializer)) for (const declaration of initializer.declarations) bind(declaration.name, heap);
      else if (trackedAt(initializer)) flow(heap, expr(initializer));
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      bind(node.variableDeclaration.name, heap);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      callWrites(node);
      if (trackedAt(node)) expr(node);
      else if (ts.isCallExpression(node)) callSources(node);
      else if (node.arguments) escapeUnresolved(node);
    }
    if (isFunction(node) && indirect.has(node)) {
      for (const param of params(node)) flow(heap, param);
      flow(returnNode(node), heap);
    }
    if (ts.isExpression(node) && trackedAt(node) && !ts.isTypeNode?.(node)) expr(node);
    ts.forEachChild(node, visit);
  }

  // Whether an object literal makes a dictionary (`const d: Record<string, number[]> = { a: [1] }`):
  // only its context has that type.
  function entryOf(literal) {
    const type = checker.getContextualType(literal);
    return Boolean(type) && (type.isUnion() ? type.types : [type]).some(dictionary);
  }

  function escapeUnresolved(node) {
    const declaration = checker.getResolvedSignature(node)?.declaration;
    if (declaration && !builtinDeclaration(declaration)) passArguments(declaration, [...node.arguments]);
    else escape([...node.arguments]);
  }

  // `xs[i] = v`, `xs[i]++`, `dict.k = v` and `delete dict[k]` change the collection.
  function elementWrite(target) {
    target = strip(target);
    if ((ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) && trackedAt(target.expression)) {
      write(target.expression);
    }
  }
  // Calls that change collections (their methods, DataView setters, `Object.assign`, host
  // functions given bytes) or compare them by identity.
  function callWrites(node) {
    const callee = strip(node.expression);
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const args = [...(node.arguments ?? [])];
    const builtin = builtinDeclaration(declaration);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(callee) && trackedAt(callee.expression) && builtin) {
      const name = callee.name.text;
      if (CHANGING_METHODS.has(name) || /^set(?:Big)?(?:Uint|Int|Float)\d+$/u.test(name)) write(callee.expression);
      // Typed arrays compare numbers; arrays, Maps and Sets compare their argument's identity.
      if (IDENTITY_METHODS.has(name) && !bytesAt(callee.expression) && args[0] && !ts.isSpreadElement(args[0])
          && trackedAt(args[0])) observe(args[0]);
    }
    const owner = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : '';
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    if (builtin && owner === 'Object' && name === 'is' && !args.some(nullish)) {
      for (const arg of args) if (!ts.isSpreadElement(arg) && trackedAt(arg)) observe(arg);
    }
    if (builtin && owner === 'Object' && name === 'assign' && args[0] && trackedAt(args[0])) write(args[0]);
    const writer = builtin ? ['getRandomValues', 'encodeInto'].includes(name) || owner === 'Atomics'
      : !declaration || !isFunction(declaration) || !declaration.body;
    // A host function (declared, not compiled) may change the collections it is given.
    const host = declaration && !builtin && !declaration.body && !files.has(declaration.getSourceFile());
    // Node's brand check does not modify or retain the tested view.
    if (host && name === 'isBuffer' && isNodeDeclarationFile(declaration.getSourceFile())) return;
    if (builtin ? writer : host) for (const arg of args) if (!ts.isSpreadElement(arg) && trackedAt(arg)) write(arg);
  }

  // Exported functions are called from outside with collections of their own.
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
        if (ts.isFunctionDeclaration(statement) && !skipped?.has(statement)) exported(statement);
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
  // An instance field initializer runs at each construction, like a local
  // declaration in the constructor. It is not a static allocation. Keep the
  // conservative answer for classes constructed at module level or whose
  // constructor itself escapes. Direct module aliases are added below too.
  const instanceOnly = new Map();
  function moduleAllocation(site) {
    for (let parent = site.parent; parent; parent = parent.parent) {
      if (isFunction(parent)) return false;
      if (ts.isPropertyDeclaration(parent) && !parent.modifiers?.some(m => m.kind === K.StaticKeyword)) {
        const cls = parent.parent;
        if (!ts.isClassDeclaration(cls) || !cls.name || cls.modifiers?.some(m => m.kind === K.ExportKeyword)) return true;
        if (!instanceOnly.has(cls)) {
          const symbol = checker.getSymbolAtLocation(cls.name);
          const uses = usesOf().get(symbol) ?? [];
          instanceOnly.set(cls, uses.length > 0 && uses.every(use => ts.isTypeNode(use.parent)
            || ts.isNewExpression(use.parent) && use.parent.expression === use && enclosingFunction(use)));
        }
        return !instanceOnly.get(cls);
      }
    }
    return true;
  }
  // The memories module-level code makes or names.
  let moduleOwned;
  function moduleMemories() {
    if (moduleOwned) return moduleOwned;
    moduleOwned = new Set([...memoryOf].filter(([site]) => moduleAllocation(site)).map(([, id]) => id));
    for (const file of files) for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name } of statement.declarationList.declarations) {
        const symbol = ts.isIdentifier(name) && checker.getSymbolAtLocation(name);
        for (const id of symbol && nodes.get(identity(symbol))?.pts || []) moduleOwned.add(id);
      }
    }
    return moduleOwned;
  }
  // Whether a change is made only while the modules load: by a module-level initializer, or by a
  // module function that only initializers, or functions only they call, name.
  function loadOnly(site, seen = new Set()) {
    const fn = enclosingFunction(site);
    if (!fn) return true;
    if (seen.has(fn)) return true;
    seen.add(fn);
    if (!ts.isFunctionDeclaration(fn) || !fn.name || fn.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) return false;
    const symbol = checker.getSymbolAtLocation(fn.name);
    return (usesOf().get(symbol) ?? []).every(use => loadOnly(use, seen));
  }
  let sites;
  function siteOf(id) {
    sites ??= new Map([...memoryOf].map(([site, made]) => [made, site]));
    return sites.get(id);
  }
  function within(node, root) {
    for (let at = node; at; at = at.parent) if (at === root) return true;
    return false;
  }
  let uses;
  function usesOf() {
    if (uses) return uses;
    uses = new Map();
    for (const file of files) (function scan(node) {
      if (ts.isIdentifier(node) && !isDeclarationName(node)) {
        const symbol = symbolAt(node);
        if (symbol?.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Class)) {
          if (!uses.has(symbol)) uses.set(symbol, []);
          uses.get(symbol).push(node);
        }
      }
      ts.forEachChild(node, scan);
    })(file);
    return uses;
  }
  const written = new Set();
  for (const node of writes) for (const id of node.pts) written.add(id);
  const later = writes.filter(node => !loadOnly(node.site));
  const writtenLater = new Set();
  for (const node of later) for (const id of node.pts) writtenLater.add(id);
  const observed = new Set();
  for (const node of observes) for (const id of node.pts) observed.add(id);
  const backingObserved = new Set();
  for (const node of backingReads) for (const id of node.pts) backingObserved.add(id);

  // Which collection every value of a type is: a write of one is never a write of another.
  function kindOf(type) {
    const parts = !type ? [] : (type.isUnion() ? type.types : [type]).filter(part => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
    const kinds = new Set(parts.map(part => {
      if (checker.isArrayType(part) || checker.isTupleType(part)) return 'array';
      const name = typeName(part);
      if (!name || !builtinType(part)) return undefined;
      return BYTE_TYPES.has(name) ? 'bytes' : /Map$/u.test(name) ? 'map' : /Set$/u.test(name) ? 'set' : undefined;
    }));
    return kinds.size === 1 ? [...kinds][0] : undefined;
  }
  // The heap merges *all* container elements. When reading a number tuple
  // through it, writes to a Map or an array of strings, for example, cannot
  // change that tuple. Keep the conservative answer for wide or mixed types.
  function mayWriteArray(value, target) {
    const read = typeAt(value);
    const kinds = [kindOf(read), kindOf(typeAt(target))];
    if (kinds[0] && kinds[1] && kinds[0] !== kinds[1]) return false;
    if (!read || !checker.isTupleType(read)) return true;
    const elements = checker.getTypeArguments(read);
    if (!elements.length || elements.some(t => !(t.flags & ts.TypeFlags.NumberLike))) return true;
    const write = typeAt(target);
    if (!write) return true;
    if (COLLECTIONS.has(typeName(write)) && builtinType(write) && !checker.isArrayType(write)) return false;
    if (!checker.isArrayType(write)) return true;
    const [element] = checker.getTypeArguments(write);
    return !element || checker.isTypeAssignableTo(element, checker.getNumberType())
      || checker.isTypeAssignableTo(checker.getNumberType(), element);
  }

  return {
    // Whether the analysis saw nothing `node` may be (code it does not follow, or never run).
    unknown(node) {
      return !exprNodes.get(strip(node))?.pts.size;
    },
    // Whether a typed array may be a view that starts after its buffer does.
    mayBeWindow(node) {
      return [...exprNodes.get(strip(node))?.pts ?? []].some(id => windows.has(id));
    },
    // Whether copying the collection (or the bytes) `node` is or views is exact: no code changes
    // any memory it may be, and none compares one by identity. Copying a window also
    // resets its offset and changes the backing buffer size.
    copyExact(node, { window = false } = {}) {
      const bare = strip(node);
      if (ts.isConditionalExpression(bare)) return this.copyExact(bare.whenTrue, { window }) && this.copyExact(bare.whenFalse, { window });
      if (ts.isBinaryExpression(bare) && [K.QuestionQuestionToken, K.BarBarToken].includes(bare.operatorToken.kind)) {
        return this.copyExact(bare.left, { window }) && this.copyExact(bare.right, { window });
      }
      const known = exprNodes.get(bare);
      if (!known?.pts.size) return false;
      for (const id of known.pts) {
        if (observed.has(id) || window && backingObserved.has(id)) return false;
        if (written.has(id) && writes.some(write => write.pts.has(id) && mayWriteArray(bare, write.site))) return false;
      }
      return true;
    },
    // Whether no code changes or compares by identity the collection a module constant holds, under
    // any name: each read of it may then borrow or copy the constant.
    constant(symbol) {
      const known = nodes.get(identity(symbol));
      return Boolean(known?.pts.size) && [...known.pts].every(id => !written.has(id) && !observed.has(id));
    },
    // Whether `node` may be a collection of module data that code running after the modules load
    // changes: one made outside every function, or held by a module-level variable. (One the module
    // initializer `start` makes cannot change before that initializer has read it.)
    changedData(node, start) {
      const known = exprNodes.get(strip(node));
      if (!known) return true;
      return [...known.pts].some(id => writtenLater.has(id) && moduleMemories().has(id)
        && !(siteOf(id) && within(siteOf(id), start))
        && later.some(write => write.pts.has(id) && mayWriteArray(node, write.site)));
    },
    // The place where the module initializer `start`, or one of the functions `bodies` it runs,
    // changes a collection of module data that this run does not make itself.
    changesOtherData(start, bodies) {
      const made = site => within(site, start) || [...bodies].some(body => within(site, body));
      return writes.find(node => made(node.site)
        && [...node.pts].some(id => moduleMemories().has(id) && siteOf(id) && !made(siteOf(id))))?.site;
    },
    // Whether the collections module constant `symbol` is or holds may be ones other module-level
    // code makes, which code running after the modules load changes.
    namesOtherData(symbol, initializer) {
      const ids = new Set([...nodes.get(identity(symbol))?.pts ?? [], ...holdsAt(initializer) && !trackedAt(initializer)
        || elementsHoldAt(initializer) ? heap.pts : []]);
      return [...ids].some(id => writtenLater.has(id) && siteOf(id) && moduleAllocation(siteOf(id)) && !within(siteOf(id), initializer));
    },
    // The same for the collections fields of a name hold, whatever the object.
    fieldConstant(name) {
      return [...nodes.get('field:' + name)?.pts ?? []].every(id => !written.has(id) && !observed.has(id));
    },
    // The same for every collection held inside another one, a summary of the whole program.
    heldConstant: () => [...heap.pts].every(id => !written.has(id) && !observed.has(id)),
    // Why copying is not exact, for diagnostics: the places that made the changed or compared memories.
    describe(node) {
      const known = exprNodes.get(strip(node));
      if (!known) return 'not analyzed';
      const sites = new Map([...memoryOf].map(([site, id]) => [id, site]));
      return [...known.pts].filter(id => written.has(id) || observed.has(id))
        .map(id => (written.has(id) ? 'changed: ' : 'compared: ')
          + (sites.get(id)?.getText?.().slice(0, 60) ?? 'a parameter of an exported function')).join('; ');
    },
  };
}
