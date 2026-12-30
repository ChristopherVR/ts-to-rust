// Places declared with a built-in `Map`, `Set`, `WeakMap` or `WeakSet` type that hold instances of
// a class extending it (`overrides: Map<string, string>` given an instance of `class Index extends
// Map<string, string>`).
//
// An instance is an object of a generated class (src/builtin-subclasses.mjs), not a built-in Map.
// A place that may hold one is therefore typed with that generated class, and so is every place its
// values come from or go to: what is read from it, the parameters it is passed for, the variables
// and properties it is stored in, and the `new Map()` calls that make its other values, which make
// objects of the generated class itself. All of them are then one hierarchy: calls through the place
// run the overrides, `instanceof` tells the classes apart, and identity is an object's.
//
// `createSlots` groups the places by following each value of the program to where it is stored
// (union-find over declarations). A group holding an instance is rewritten; a group that also
// reaches a place that cannot be typed so (an element of an array, a parameter of a built-in
// function, a type parameter) fails at conversion. TypeScript checks the rewritten program, so a flow this
// analysis does not follow is a type error there, never a wrong program.
import ts from 'typescript';

const K = ts.SyntaxKind;
const EQUALITY = new Set([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken]);
const ASSIGNMENT = new Set([K.EqualsToken, K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken]);
const READONLY = { ReadonlyMap: 'Map', ReadonlySet: 'Set' };

export function createSlots({ checker, files, libraryOnly, collectionTypes, rootOfType, passable, share, reject }) {
  const isLibraryDeclaration = declaration => libraryOnly(declaration.symbol ?? checker.getSymbolAtLocation(declaration.name ?? declaration));
  const members = type => type.isUnion() ? type.types : [type];

  // --- Groups of places.
  const slots = new Map();
  const made = [];
  const make = node => {
    const slot = { parent: undefined, node, roots: new Map(), opaque: undefined, typeNodes: new Set(), creations: new Set() };
    made.push(slot);
    return slot;
  };
  const find = slot => { while (slot.parent) slot = slot.parent; return slot; };
  const union = (a, b) => {
    a = find(a);
    b = find(b);
    if (a === b) return;
    b.parent = a;
    for (const [root, node] of b.roots) if (!a.roots.has(root)) a.roots.set(root, node);
    a.opaque ??= b.opaque;
    for (const node of b.typeNodes) a.typeNodes.add(node);
    for (const node of b.creations) a.creations.add(node);
  };
  const opaque = (node, why) => {
    const slot = make(node);
    slot.opaque = { node, why };
    return slot;
  };

  // The kind ('Map', ...) of the built-in collection a value of `type` may be, if any.
  const collectionOf = type => {
    for (const member of members(type)) {
      const symbol = member.symbol;
      if (symbol && collectionTypes.has(symbol.name) && libraryOnly(symbol)) return READONLY[symbol.name] ?? symbol.name;
    }
    return undefined;
  };
  const isCollection = type => Boolean(type && collectionOf(type));
  const typeAt = node => checker.getTypeAtLocation(node);

  // The built-in types written in `node`, the annotation of a place (or what they are written as).
  function annotate(slot, node) {
    if (ts.isParenthesizedTypeNode(node)) return annotate(slot, node.type);
    if (!isCollection(checker.getTypeFromTypeNode(node))) return undefined;
    if (ts.isUnionTypeNode(node)) {
      for (const member of node.types) {
        annotate(slot, member);
        // `Map<K, V> | Registry` holds either: both are objects of the generated class.
        const root = rootOfType(checker.getTypeFromTypeNode(member));
        if (root) find(slot).roots.set(root, member);
      }
      return undefined;
    }
    if (ts.isTypeReferenceNode(node)) {
      let symbol = checker.getSymbolAtLocation(node.typeName);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      if (symbol && collectionTypes.has(symbol.name) && libraryOnly(symbol)) {
        find(slot).typeNodes.add(node);
        return undefined;
      }
      const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
      if (alias && !alias.typeParameters && !isLibraryDeclaration(alias)) return union(slot, slotOf(alias));
    }
    if (ts.isIndexedAccessTypeNode(node) && ts.isLiteralTypeNode(node.indexType) && ts.isStringLiteral(node.indexType.literal)) {
      const property = checker.getPropertyOfType(checker.getTypeFromTypeNode(node.objectType), node.indexType.literal.text);
      if (property) return union(slot, slotOfSymbol(property, node));
    }
    if (ts.isTypeQueryNode(node)) {
      const symbol = checker.getSymbolAtLocation(node.exprName);
      if (symbol) return union(slot, slotOfSymbol(symbol, node));
    }
    return union(slot, opaque(node, `the type ${node.getText()}`));
  }

  // The annotation of a place that holds a built-in: a type parameter instantiated with one is not one.
  function annotated(slot, node) {
    if (isCollection(checker.getTypeFromTypeNode(node))) annotate(slot, node);
    else union(slot, opaque(node, `a place of type ${node.getText()}`));
  }

  const isAsync = declaration => Boolean(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async);
  // The type argument of `Promise<...>` an async function (or one returning a promise) is annotated with.
  const promised = node => {
    if (ts.isTypeReferenceNode(node) && node.typeArguments?.length === 1 && ts.isIdentifier(node.typeName)
        && (node.typeName.text === 'Promise' || node.typeName.text === 'PromiseLike')) return node.typeArguments[0];
    return node;
  };

  // The place of a declaration: a variable, parameter, property, type alias, or what a function
  // returns (or what the promise it returns gives).
  function slotOf(declaration) {
    const known = slots.get(declaration);
    if (known) return known;
    const slot = make(declaration);
    slots.set(declaration, slot);
    if (isLibraryDeclaration(declaration)) {
      union(slot, opaque(declaration, `the built-in ${declaration.name?.getText?.() ?? 'declaration'}`));
    } else if (ts.isSetAccessorDeclaration(declaration)) {
      if (declaration.parameters[0]) union(slot, slotOf(declaration.parameters[0]));
    } else if (ts.isFunctionLike(declaration)) {
      if (declaration.type) annotated(slot, promised(declaration.type));
      else if (declaration.asteriskToken) union(slot, opaque(declaration, 'a generator'));
    } else if (ts.isTypeAliasDeclaration(declaration)) {
      annotate(slot, declaration.type);
    } else if (ts.isBindingElement(declaration)) {
      const pattern = declaration.parent;
      const name = declaration.propertyName ?? declaration.name;
      const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
      const property = ts.isObjectBindingPattern(pattern) && !declaration.dotDotDotToken && key !== undefined
        ? checker.getPropertyOfType(checker.getNonNullableType(typeAt(pattern.parent)), key) : undefined;
      union(slot, property ? slotOfSymbol(property, declaration) : opaque(declaration, declaration.getText()));
    } else if (declaration.type) {
      if (declaration.dotDotDotToken) union(slot, opaque(declaration, declaration.getText()));
      else annotated(slot, declaration.type);
    } else if (ts.isVariableDeclaration(declaration) && !declaration.initializer) {
      union(slot, opaque(declaration, `the variable ${declaration.name.getText()}`));
    }
    return slot;
  }

  function slotOfSymbol(symbol, node) {
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol.declarations ?? [];
    if (!declarations.length) return opaque(node, node.getText());
    const [first, ...others] = declarations.map(slotOf);
    for (const other of others) union(first, other);
    return first;
  }

  const strip = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    return node;
  };
  // Whether an annotation is a type parameter of `declaration` itself (or optional of it): the
  // rewritten argument gives it its type.
  const ownTypeParameter = (node, declaration) => {
    if (!node) return undefined;
    const parts = ts.isUnionTypeNode(node) ? node.types : [node];
    for (const part of parts) {
      const symbol = ts.isTypeReferenceNode(part) && checker.getSymbolAtLocation(part.typeName);
      const parameter = symbol && symbol.declarations?.find(ts.isTypeParameterDeclaration);
      if (parameter && parameter.parent === declaration) return symbol;
    }
    return undefined;
  };

  // The places a value of `node` comes from. An instance is its own source: a place marked with
  // the class it belongs to.
  const accepted = new Set();
  function sources(node, seeds) {
    const type = typeAt(node);
    const root = rootOfType(type);
    if (!root && !isCollection(type)) return [];
    if (seeds) seeds.push(node);
    const at = strip(node);
    if (at !== node) return sources(at, seeds);
    if (ts.isConditionalExpression(node)) return [...sources(node.whenTrue, seeds), ...sources(node.whenFalse, seeds)];
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === K.CommaToken || operator === K.EqualsToken) return sources(node.right, seeds);
      return [...sources(node.left, seeds), ...sources(node.right, seeds)];
    }
    if (root && !isCollection(type)) {
      const slot = make(node);
      slot.roots.set(root, node);
      return [slot];
    }
    if (ts.isAwaitExpression(node)) return sources2(node.expression, seeds) ?? [opaque(node, node.getText())];
    return sources2(node, seeds) ?? [opaque(node, node.getText())];
  }
  function sources2(node, seeds) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      return symbol && [slotOfSymbol(symbol, node)];
    }
    if (ts.isPropertyAccessExpression(node)) {
      const symbol = checker.getSymbolAtLocation(node.name);
      return symbol && [slotOfSymbol(symbol, node)];
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      const property = checker.getPropertyOfType(checker.getNonNullableType(typeAt(node.expression)), node.argumentExpression.text);
      return property && [slotOfSymbol(property, node)];
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      if (!slots.has(node)) {
        slots.set(node, make(node));
        annotate(slots.get(node), node.type);
      }
      return [slots.get(node)];
    }
    if (ts.isNewExpression(node)) {
      if (!slots.has(node)) {
        const slot = make(node);
        slots.set(node, slot);
        slot.creations.add(node);
      }
      return [slots.get(node)];
    }
    if (ts.isCallExpression(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (!declaration) return undefined;
      const callee = node.expression;
      if (isLibraryDeclaration(declaration)) {
        // `set` and `add` return their Map or Set, and `Object.freeze` its argument.
        if (ts.isPropertyAccessExpression(callee)) {
          if ((callee.name.text === 'set' || callee.name.text === 'add') && isCollection(typeAt(callee.expression))) return sources(callee.expression, seeds);
          if (callee.name.text === 'freeze' && callee.expression.getText() === 'Object' && node.arguments.length === 1) return sources(node.arguments[0], seeds);
        }
        return undefined;
      }
      // `must(x)` for `function must<T>(x: T | undefined): T`.
      const parameter = ownTypeParameter(declaration.type && promised(declaration.type), declaration);
      if (parameter) {
        const given = node.arguments.filter((_, index) => ownTypeParameter(declaration.parameters[index]?.type, declaration) === parameter);
        return given.length ? given.flatMap(arg => sources(arg, seeds)) : undefined;
      }
      return [slotOf(declaration)];
    }
    return undefined;
  }

  // A value of `node` is stored in `slot`, a place of `type`.
  function flow(slot, node, type) {
    if (!isCollection(type)) return;
    const seeds = [];
    for (const source of sources(node, seeds)) union(slot, source);
    for (const seed of seeds) accepted.add(seed);
  }

  // --- Objects and functions stored where a type with other declarations is expected.
  const related = new Map();
  function relateSlots(from, to, fromType, toType, depth) {
    // `from` and `to` make the places when they are needed.
    if (!fromType || !toType) return;
    if (isCollection(toType)) {
      const root = rootOfType(fromType);
      if (root && !isCollection(fromType)) {
        // (A property of a literal holding the instance is where it is stored.)
        const own = from().node;
        find(to()).roots.set(root, own);
        const value = ts.isPropertyAssignment(own) ? own.initializer : ts.isShorthandPropertyAssignment(own) ? own.name : undefined;
        if (value) {
          const seeds = [value, own.name];
          if (ts.isPropertyAssignment(own)) for (const source of sources(value, seeds)) union(to(), source);
          for (const seed of seeds) accepted.add(seed);
        }
      } else if (isCollection(fromType)) union(to(), from());
      return;
    }
    relate(fromType, toType, depth);
  }
  function relate(from, to, depth = 0) {
    from = checker.getNonNullableType(from);
    to = checker.getNonNullableType(to);
    if (from === to || depth > 8) return;
    const skipped = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never | ts.TypeFlags.Primitive | ts.TypeFlags.TypeParameter;
    if ((from.flags | to.flags) & skipped) return;
    const known = related.get(from) ?? new Set();
    if (known.has(to)) return;
    known.add(to);
    related.set(from, known);
    if (from.isUnion() || to.isUnion()) {
      if (members(from).length * members(to).length > 64) return;
      for (const a of members(from)) for (const b of members(to)) relate(a, b, depth + 1);
      return;
    }
    const reference = type => type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [];
    if (from.target && from.target === to.target) {
      const own = reference(from), other = reference(to);
      own.forEach((type, index) => { if (other[index]) relate(type, other[index], depth + 1); });
      return;
    }
    if (to.symbol && libraryOnly(to.symbol)) return;
    for (const property of checker.getPropertiesOfType(to)) {
      const own = checker.getPropertyOfType(from, property.name);
      if (!own || own === property || !own.declarations?.length || !property.declarations?.length
          || own.declarations[0] === property.declarations[0]) continue;
      const node = property.declarations[0];
      relateSlots(() => slotOfSymbol(own, node), () => slotOfSymbol(property, node),
        checker.getTypeOfSymbol(own), checker.getTypeOfSymbol(property), depth + 1);
    }
    const [call, ...more] = to.getCallSignatures();
    const [given, ...others] = from.getCallSignatures();
    if (!call || !given || more.length || others.length || !call.declaration || !given.declaration || call.declaration === given.declaration) return;
    call.parameters.forEach((parameter, index) => {
      const own = given.parameters[index];
      if (!own?.valueDeclaration || !parameter.valueDeclaration) return;
      relateSlots(() => slotOfSymbol(parameter, parameter.valueDeclaration), () => slotOfSymbol(own, own.valueDeclaration),
        checker.getTypeOfSymbol(parameter), checker.getTypeOfSymbol(own), depth + 1);
    });
    const result = signature => checker.getAwaitedType(signature.getReturnType()) ?? signature.getReturnType();
    relateSlots(() => slotOf(given.declaration), () => slotOf(call.declaration), result(given), result(call), depth + 1);
  }

  const functionOf = node => ts.findAncestor(node.parent, ts.isFunctionLike);
  const deferred = [];
  // A returned value: the function's own place, unwrapped of its promise.
  const returned = (node, declaration) => {
    if (!declaration) return;
    const signature = checker.getSignatureFromDeclaration(declaration);
    const type = signature && signature.getReturnType();
    if (!type || declaration.asteriskToken) return;
    const given = isAsync(declaration) || isCollection(type) ? node : ts.isCallExpression(strip(node)) ? node : undefined;
    const awaited = checker.getAwaitedType(type) ?? type;
    if (!isCollection(awaited) || !given) return;
    const promise = checker.getAwaitedType(typeAt(node));
    if (promise && promise !== typeAt(node)) {
      // `return load();`: the promise's value is what that function's promise gives.
      if (isCollection(promise)) for (const source of sources2(node) ?? [opaque(node, node.getText())]) union(slotOf(declaration), source);
      return;
    }
    flow(slotOf(declaration), node, awaited);
  };
  const argument = (call, node, index) => {
    const contextual = checker.getContextualType(node);
    if (!isCollection(contextual)) return;
    const declaration = checker.getResolvedSignature(call)?.declaration;
    const parameter = declaration?.parameters?.filter(item => item.name?.getText() !== 'this')[index];
    if (!declaration || isLibraryDeclaration(declaration) || !parameter || parameter.dotDotDotToken) {
      // (`Object.freeze(x)` and the like take what they are given.)
      const free = declaration?.parameters?.[index]?.type && ownTypeParameter(declaration.parameters[index].type, declaration);
      if (!free) flow(opaque(node, `the argument ${node.getText()}`), node, contextual);
      return;
    }
    if (ownTypeParameter(parameter.type, declaration)) return;
    if (rootOfType(typeAt(node)) && passable(node)) deferred.push({ node, parameter, contextual });
    else flow(slotOf(parameter), node, contextual);
  };

  // `map.forEach((value, key, all) => ...)`: the callback's last parameter holds the collection.
  function iterated(call) {
    const callee = strip(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'forEach' || !call.arguments?.length
        || !libraryOnly(checker.getSymbolAtLocation(callee.name))) return;
    const receiver = callee.expression;
    const held = receiver.kind === K.SuperKeyword ? ts.findAncestor(call, ts.isClassLike) : receiver;
    const root = held && rootOfType(typeAt(held));
    if (!root && !isCollection(typeAt(held))) return;
    for (const signature of checker.getNonNullableType(typeAt(call.arguments[0])).getCallSignatures()) {
      const parameter = signature.parameters[2]?.valueDeclaration;
      if (!parameter || !ts.isParameter(parameter) || parameter.dotDotDotToken || !isCollection(typeAt(parameter))) continue;
      if (root) find(slotOf(parameter)).roots.set(root, parameter);
      else for (const source of sources(held)) union(slotOf(parameter), source);
    }
  }

  for (const file of files) {
    (function visit(node) {
      if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)
          || ts.isPropertyAssignment(node)) {
        if (node.initializer && !ts.isObjectBindingPattern(node.name) && !ts.isArrayBindingPattern(node.name)) {
          const type = typeAt(node.name);
          if (isCollection(type)) flow(slotOf(node), node.initializer, type);
        }
      } else if (ts.isShorthandPropertyAssignment(node)) {
        const symbol = checker.getShorthandAssignmentValueSymbol(node);
        const type = typeAt(node.name);
        if (symbol && isCollection(type)) union(slotOf(node), slotOfSymbol(symbol, node));
      } else if (ts.isBinaryExpression(node) && (ASSIGNMENT.has(node.operatorToken.kind) || EQUALITY.has(node.operatorToken.kind))) {
        const left = ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left) ? undefined : typeAt(node.left);
        const target = left && ASSIGNMENT.has(node.operatorToken.kind) ? declaredType(node.left) ?? left : left;
        if (isCollection(target)) {
          const places = isCollection(left) ? sources(node.left) : sources2(node.left) ?? [];
          for (const slot of places) flow(slot, node.right, target);
        } else if (left && EQUALITY.has(node.operatorToken.kind) && isCollection(typeAt(node.right))) {
          for (const slot of sources(node.right)) flow(slot, node.left, typeAt(node.right));
        }
      } else if (ts.isReturnStatement(node) && node.expression) {
        returned(node.expression, functionOf(node));
      } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
        returned(node.body, node);
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        node.arguments?.forEach((arg, index) => { if (!ts.isSpreadElement(arg)) argument(node, arg, index); });
        iterated(node);
      } else if (ts.isArrayLiteralExpression(node)) {
        for (const element of node.elements) {
          const contextual = ts.isSpreadElement(element) ? undefined : checker.getContextualType(element);
          if (isCollection(contextual)) flow(opaque(element, `an element of ${node.getText()}`), element, contextual);
        }
      } else if (ts.isYieldExpression(node) && node.expression) {
        const contextual = checker.getContextualType(node.expression);
        if (isCollection(contextual)) flow(opaque(node, node.getText()), node.expression, contextual);
      } else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        const type = checker.getTypeFromTypeNode(node.type);
        if (isCollection(type)) flow(sources2(node)[0], node.expression, type);
      } else if (ts.isSatisfiesExpression(node)) {
        const type = checker.getTypeFromTypeNode(node.type);
        if (isCollection(type)) {
          const slot = make(node);
          annotate(slot, node.type);
          flow(slot, node.expression, type);
        }
      } else if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
        const own = typeAt(node);
        for (const clause of node.heritageClauses ?? []) {
          for (const base of clause.types) if (!rootOfType(typeAt(base))) relate(own, typeAt(base));
        }
      }
      if (ts.isExpression(node) && !ts.isParenthesizedExpression(node.parent) && !ts.isTypeNode(node.parent) && isStored(node)) {
        const contextual = checker.getContextualType(node);
        if (contextual) relate(typeAt(node), contextual);
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  // The declared type of an assignment's target (its type there is narrowed by what it held).
  function declaredType(node) {
    node = strip(node);
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)
      : ts.isPropertyAccessExpression(node) ? checker.getSymbolAtLocation(node.name) : undefined;
    return symbol && checker.getTypeOfSymbol(symbol);
  }
  function isStored(node) {
    const parent = node.parent;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return Boolean(parent.arguments?.includes(node));
    if (ts.isBinaryExpression(parent)) return parent.right === node && ASSIGNMENT.has(parent.operatorToken.kind);
    return ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isParameter(parent)
      || ts.isReturnStatement(parent) || ts.isArrowFunction(parent) || ts.isArrayLiteralExpression(parent)
      || ts.isAsExpression(parent) || ts.isConditionalExpression(parent);
  }

  // An instance passed to a function that could be compiled in a copy for its class is passed as
  // it is when the function's own parameter becomes the class.
  for (let changed = true; changed;) {
    changed = false;
    for (const item of deferred) {
      if (item.done || !find(slotOf(item.parameter)).roots.size) continue;
      item.done = changed = true;
      flow(slotOf(item.parameter), item.node, item.contextual);
    }
  }

  // --- The groups holding instances.
  const groups = new Set();
  for (const slot of made) {
    const group = find(slot);
    if (group.roots.size) groups.add(group);
  }
  const typeNodes = new Map();
  const creations = new Map();
  for (const group of groups) {
    // Instances of several classes extending the built-in share a generated class.
    const [[root, seed], ...others] = group.roots;
    for (const [other] of others) {
      if (!share(root, other)) reject(seed, root, `it is stored where an instance of ${other.label}, a class of another module or other types, also is`);
    }
    if (group.opaque) {
      const { node, why } = group.opaque;
      const file = node.getSourceFile();
      const at = file === seed.getSourceFile() ? `line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`
        : `${file.fileName}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
      reject(seed, root, `it may reach ${why.length > 60 ? why.slice(0, 60) + '...' : why}, ${at}`);
    }
    let first;
    const same = (node, args) => {
      first ??= args;
      const equal = args.length === first.length && args.every((type, index) => type === first[index]
        || checker.isTypeAssignableTo(type, first[index]) && checker.isTypeAssignableTo(first[index], type));
      if (!equal) reject(seed, root, `it may be stored as ${node.getText()}, a ${root.kind} of other types`);
    };
    if (!root.generic) {
      // (An instance's own class names the types the generated class is written for.)
      first = root.heritage.typeArguments.map(arg => checker.getTypeFromTypeNode(arg));
    }
    for (const node of group.typeNodes) {
      const type = checker.getTypeFromTypeNode(node);
      same(node, checker.getTypeArguments(type));
      typeNodes.set(node, root);
    }
    for (const node of group.creations) {
      const member = members(typeAt(node)).find(part => isCollection(part));
      same(node, checker.getTypeArguments(member));
      creations.set(node, root);
    }
  }

  return {
    // The classes whose instances are stored so.
    adopted: new Set([...groups].flatMap(group => [...group.roots.keys()])),
    typeNodes,
    creations,
    // Whether checking the flow of the instance `node` was left to its place's group.
    accepts: node => accepted.has(node),
    // The class a value of `node` typed as a built-in belongs to, if its place holds instances.
    rootAt(node) {
      if (!groups.size) return undefined;
      if (!isCollection(typeAt(node))) return undefined;
      for (const slot of sources(node)) {
        const [root] = find(slot).roots.keys();
        if (root) return root;
      }
      return undefined;
    },
  };
}
