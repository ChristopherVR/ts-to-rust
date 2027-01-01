// Which members of a union of object types held as objects can be taken for another member
// (docs/language/records.md#unions-whose-objects-change). Each object is of the class of the member
// it was made as. TypeScript may type it as another one all the same:
//
//   - the other member's type takes it (`{ id: string }` where `{ id: string; note?: string }` is
//     expected);
//   - a user-defined type guard says so. `(o: More | Limits): o is Limits => 'max' in o` is true for
//     `Limits` objects only, but false for one without `max`, which TypeScript then types `More`;
//   - a type assertion says so;
//   - the property that tells the members apart is written through the union;
//   - a container or a function takes it: `const all: (A | B)[] = onlyBs; all.push(a)` puts an `A`
//     where `onlyBs[0]` is a `B`, and `(b: B) => void` may be called with an `A` as a method.
//
// A value typed as such a member is read as the union of the members its object may be of.
import ts from 'typescript';

const K = ts.SyntaxKind;

// The names of the properties that the object rest `item` leaves out (undefined for a computed one).
export function restNames(item) {
  return item.parent.elements.filter(other => other !== item).map(other => {
    const key = other.propertyName ?? other.name;
    return ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
  });
}

// Whether an object of `type` can be one of the same type without the properties `names`.
export function restKeepsMember(checker, type, names) {
  return names.every(name => {
    const property = name !== undefined && checker.getPropertyOfType(type, name);
    return property === undefined || property && Boolean(property.flags & ts.SymbolFlags.Optional);
  });
}

export function createMemberViews({ checker, sourceFiles, partOf, stripAssertions, checked = new Set() }) {
  const F = ts.TypeFlags;
  const partsOf = type => !type ? [] : type.isUnion() ? type.types : [type];
  const membersOf = type => [...new Set(partsOf(type).map(partOf).filter(Boolean))];
  // What a type parameter, or a type computed from one, can be.
  const bounded = type => type.flags & (F.Instantiable & ~F.StringLike & ~F.Index) ? checker.getBaseConstraintOfType(type) ?? type : type;
  const READS = new Set(['ReadonlyArray', 'ReadonlyMap', 'ReadonlySet', 'Promise', 'PromiseLike', 'Iterable', 'IterableIterator',
    'Iterator', 'Generator', 'ArrayIterator', 'MapIterator', 'SetIterator', 'AsyncIterable', 'AsyncGenerator']);
  const COPIES = new Set(['map', 'filter', 'slice', 'concat', 'flatMap', 'flat', 'toSorted', 'toReversed', 'toSpliced', 'with', 'from', 'of']);
  // Whether `node` makes the container it gives, which nothing else holds.
  const fresh = node => {
    node = stripAssertions(node);
    if (ts.isConditionalExpression(node)) return fresh(node.whenTrue) && fresh(node.whenFalse);
    return ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node) || ts.isNewExpression(node)
      || ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && COPIES.has(node.expression.name.text);
  };
  const WRITERS = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add', 'with']);

  const empty = part => part.flags & (F.Undefined | F.Null | F.Void | F.Never);
  const object = part => part.flags & (F.Object | F.NonPrimitive) || part.isIntersection() && part.types.some(object);
  // `{ yes, no }`: the members among `all` for whose objects `test` may be true, and may be false.
  // With `mayWrite` (src/member-tests.mjs), the ones it cannot rule out: an object can have a property
  // that its type does not declare, and one of a name the program writes can be anything.
  function outcomes(test, symbol, all, mayWrite) {
    const any = { yes: all, no: all };
    const node = stripAssertions(test);
    const again = part => outcomes(part, symbol, all, mayWrite);
    const isSubject = part => ts.isIdentifier(part) && checker.getSymbolAtLocation(part) === symbol;
    // The property of each member that `part` reads from the tested object.
    const property = part => {
      part = stripAssertions(part);
      return ts.isPropertyAccessExpression(part) && isSubject(stripAssertions(part.expression)) && !mayWrite?.(part.name.text)
        ? info => checker.getPropertyOfType(info.unionType, part.name.text) : undefined;
    };
    const required = found => found && !(found.flags & ts.SymbolFlags.Optional);
    const typeOf = found => checker.getTypeOfSymbol(found);
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      const { yes, no } = again(node.operand);
      return { yes: no, no: yes };
    }
    if (ts.isPropertyAccessExpression(node)) {
      const read = property(node);
      if (read && mayWrite) {
        const found = all.map(info => ({ info, symbol: read(info) }));
        const parts = symbol => partsOf(typeOf(symbol));
        return { yes: found.filter(({ symbol }) => !symbol || !parts(symbol).every(empty)).map(({ info }) => info),
          no: found.filter(({ symbol }) => !required(symbol) || !parts(symbol).every(object)).map(({ info }) => info) };
      }
      return read ? { yes: all.filter(read), no: all } : any;
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
        && node.expression.getText() === 'Array.isArray') {
      const read = property(node.arguments[0]);
      return read && !mayWrite ? { yes: all.filter(read), no: all } : any;
    }
    if (!ts.isBinaryExpression(node)) return any;
    const op = node.operatorToken.kind;
    if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
      const [left, right] = [again(node.left), again(node.right)];
      const both = key => left[key].filter(info => right[key].includes(info));
      const either = key => all.filter(info => left[key].includes(info) || right[key].includes(info));
      return op === K.AmpersandAmpersandToken ? { yes: both('yes'), no: either('no') } : { yes: either('yes'), no: both('no') };
    }
    if (op === K.InKeyword) {
      const key = stripAssertions(node.left);
      if (!ts.isStringLiteral(key) || !isSubject(stripAssertions(node.right)) || mayWrite?.(key.text)) return any;
      const found = info => checker.getPropertyOfType(info.unionType, key.text);
      return { yes: mayWrite ? all : all.filter(found), no: all.filter(info => !required(found(info))) };
    }
    const equal = [K.EqualsEqualsEqualsToken, K.EqualsEqualsToken].includes(op);
    if (!equal && ![K.ExclamationEqualsEqualsToken, K.ExclamationEqualsToken].includes(op)) return any;
    for (const [side, other] of [[node.left, node.right], [node.right, node.left]]) {
      let read = property(side);
      const operand = stripAssertions(side);
      const kind = !read && ts.isTypeOfExpression(operand) && ts.isStringLiteral(stripAssertions(other)) && stripAssertions(other).text;
      if (kind) read = property(operand.expression);
      if (!read) continue;
      const value = kind ? undefined : checker.getTypeAtLocation(other);
      if (!kind && !(value.flags & F.Unit)) return any;
      const tags = { string: F.StringLike, number: F.NumberLike, boolean: F.BooleanLike, bigint: F.BigIntLike };
      const matches = part => kind ? !tags[kind] || Boolean(part.flags & (tags[kind] | F.Any | F.Unknown | F.TypeParameter))
        : checker.isTypeAssignableTo(value, part) || op !== K.EqualsEqualsEqualsToken && op !== K.ExclamationEqualsEqualsToken && Boolean(value.flags & (F.Undefined | F.Null));
      const absent = kind ? kind === 'undefined' : Boolean(value.flags & (F.Undefined | F.Null));
      const same = all.filter(info => {
        const found = read(info);
        return !found && mayWrite || !required(found) && absent || found && partsOf(typeOf(found)).some(matches);
      });
      const only = info => {
        const found = read(info);
        const parts = found ? partsOf(typeOf(found)) : [];
        return required(found) && parts.every(part => kind ? tags[kind] && part.flags & tags[kind]
          : part.flags & F.Unit && checker.isTypeAssignableTo(part, value) && checker.isTypeAssignableTo(value, part));
      };
      const differ = all.filter(info => !only(info));
      return equal ? { yes: same, no: differ } : { yes: differ, no: same };
    }
    return any;
  }

  // The members among `targets` that an object of `source` can be typed as where a value of any of them
  // is expected. TypeScript's tests keep a member the object fits for it: only a property the object has
  // and that member does not declare can make it look like another one.
  function taking(source, targets) {
    const fitting = targets.filter(target => checker.isTypeAssignableTo(source.unionType, target.unionType));
    if (!fitting.length) return targets;
    const names = checker.getPropertiesOfType(source.unionType).map(property => property.name);
    return targets.filter(target => fitting.includes(target) || !fitting.some(own => names.every(name =>
      !checker.getPropertyOfType(target.unionType, name) || checker.getPropertyOfType(own.unionType, name))));
  }

  // Calls `taken(from, to, node)` for each two members of one root where an object of `from` may be
  // typed `to`. Gives the object rests of members (`const { id, ...rest } = block`), as the members
  // of the object, those of `rest`, and the names left out: an object that TypeScript takes for another
  // member gives a rest of its own properties.
  function find(members, taken) {
    const under = root => members.filter(info => info.root === root);
    const say = (froms, tos, node) => {
      for (const from of froms) for (const to of tos) if (from !== to && from.root === to.root) taken(from, to, node);
    };
    for (const from of members) {
      for (const to of under(from.root)) {
        if (from !== to && checker.isTypeAssignableTo(from.unionType, to.unionType)) taken(from, to, undefined);
      }
    }
    const guard = (declaration, target) => {
      const claimed = membersOf(target);
      if (!claimed.length) return;
      const parameter = declaration.parameters.find(item => ts.isIdentifier(item.name)
        && item.name.text === declaration.type.parameterName.text);
      const given = parameter && membersOf(checker.getTypeAtLocation(parameter));
      const all = given?.length > 1 ? [...new Set([...given, ...claimed])] : [...new Set(claimed.flatMap(info => under(info.root)))];
      let body = declaration.body;
      if (body && ts.isBlock(body)) {
        body = body.statements.length === 1 && ts.isReturnStatement(body.statements[0]) ? body.statements[0].expression : undefined;
      }
      const { yes, no } = body && parameter && !declaration.type.assertsModifier
        ? outcomes(body, checker.getSymbolAtLocation(parameter.name), all) : { yes: all, no: all };
      say(yes.filter(info => !claimed.includes(info)), claimed, declaration);
      say(claimed.filter(info => no.includes(info)), all.filter(info => !claimed.includes(info)), declaration);
    };
    // The members of objects that code puts into containers it did not make itself.
    const stored = new Set();
    const store = (value, element) => {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(value));
      const item = element && type.symbol?.name.endsWith('Array') ? checker.getTypeArguments(type)[0] ?? type : type;
      const open = item.flags & F.Instantiable;
      for (const info of membersOf(item)) stored.add(info);
      if (open) {
        const bound = membersOf(bounded(item));
        for (const info of bound.length || item !== bounded(item) ? bound : members) stored.add(info);
      }
    };
    const ownContainer = node => {
      node = stripAssertions(node);
      const declaration = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
      return Boolean(declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
        && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const && fresh(declaration.initializer));
    };
    // An object literal or an array of its own in a `const` is only seen as what its declaration says.
    const collect = node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && WRITERS.has(node.expression.name.text)
          && !ownContainer(node.expression.expression)) {
        for (const argument of node.arguments) store(ts.isSpreadElement(argument) ? argument.expression : argument, ts.isSpreadElement(argument));
      } else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        const target = stripAssertions(node.left);
        if ((ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) && !ownContainer(target.expression)) store(node.right);
      }
      ts.forEachChild(node, collect);
    };
    // A value of type `from` is held as one of type `to`; `alias`: what holds it as `from` still does.
    const flows = new Map();
    const flow = (from, to, node, alias, claim, depth = 0) => {
      if (!from || !to || from === to || depth > 5 || (from.flags | to.flags) & (F.Any | F.Unknown | F.Never)) return;
      const key = `${from.id}:${to.id}:${Number(alias)}:${Number(Boolean(claim))}`;
      if (flows.has(key)) return;
      flows.set(key, true);
      const [given, wanted] = [bounded(from), bounded(to)];
      const generic = claim && to.flags & F.Instantiable;
      const targets = membersOf(wanted);
      const sources = membersOf(given);
      if (targets.length) {
        for (const source of generic ? sources : sources.filter(info => !targets.includes(info))) say([source], generic ? targets : taking(source, targets), node);
      }
      for (const one of partsOf(given)) {
        if (partsOf(wanted).includes(one) || partOf(one) || one.flags & F.Primitive) continue;
        for (const other of partsOf(wanted)) {
          if (partOf(other) || other.flags & F.Primitive) continue;
          if (!checker.isTypeAssignableTo(one, other) && !(claim && checker.isTypeAssignableTo(other, one))) continue;
          inside(one, other, node, alias, claim, depth + 1);
        }
      }
    };
    // What `wide` lets code store is found in what `narrow` names.
    const written = (narrow, wide, node, depth) => {
      const targets = membersOf(bounded(narrow));
      const wider = membersOf(bounded(wide));
      if (targets.length) say(wider.filter(info => !targets.includes(info) && stored.has(info)), targets, node);
      else flow(wide, narrow, node, false, false, depth);
    };
    const inside = (from, to, node, alias, claim, depth) => {
      const [args, others] = [from, to].map(type => ts.getObjectFlags(type) & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : []);
      const library = type => type.symbol?.declarations?.some(item => item.getSourceFile().isDeclarationFile && ts.isInterfaceDeclaration(item));
      if (args.length && others.length && (library(from) || checker.isTupleType(from)) && (library(to) || checker.isTupleType(to))) {
        const reads = READS.has(to.symbol?.name) || READS.has(from.symbol?.name);
        others.forEach((other, index) => {
          const one = args[index] ?? args.at(-1);
          flow(one, other, node, alias, claim, depth);
          if (!reads && alias && one !== other) written(one, other, node, depth);
        });
        return;
      }
      if (library(from) && library(to)) return;
      for (const property of checker.getPropertiesOfType(to)) {
        const own = checker.getPropertyOfType(from, property.name);
        if (!own) continue;
        const [one, other] = [checker.getTypeOfSymbol(own), checker.getTypeOfSymbol(property)];
        if (one === other) continue;
        flow(one, other, node, alias, claim, depth);
        const readonly = ts.getCheckFlags?.(property) & ts.CheckFlags?.Readonly
          || property.declarations?.some(item => ts.getCombinedModifierFlags(item) & ts.ModifierFlags.Readonly);
        if (alias && !readonly && !(property.flags & ts.SymbolFlags.Method)) written(one, other, node, depth);
      }
      const [call] = to.getCallSignatures(), [mine] = from.getCallSignatures();
      if (!call || !mine) return;
      mine.parameters.forEach((parameter, index) => {
        const given = call.parameters[index];
        if (given) flow(checker.getTypeOfSymbol(given), checker.getTypeOfSymbol(parameter), node, false, false, depth);
      });
      flow(mine.getReturnType(), call.getReturnType(), node, alias, claim, depth);
    };
    const defined = type => checker.getNonNullableType(type);
    const rests = [];
    for (const file of sourceFiles()) collect(file);
    for (const file of sourceFiles()) {
      (function scan(node) {
        if (ts.isFunctionLike(node) && node.type && ts.isTypePredicateNode(node.type) && node.type.type) {
          guard(node, checker.getTypeFromTypeNode(node.type.type));
        } else if (ts.isCallExpression(node)) {
          // A generic guard claims what its call makes of it (`isKind(block, 'table')`).
          const signature = checker.getResolvedSignature(node);
          const declaration = signature?.declaration;
          const predicate = declaration?.typeParameters && declaration.type && ts.isTypePredicateNode(declaration.type)
            && checker.getTypePredicateOfSignature?.(signature);
          if (predicate?.type) guard(declaration, predicate.type);
        } else if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && !ts.isConstTypeReference(node.type)) {
          // (One the program tests when it runs gives objects of its own member only.)
          if (!checked.has(node)) flow(defined(checker.getTypeAtLocation(node.expression)), defined(checker.getTypeAtLocation(node)), node, !fresh(node.expression), true);
        } else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
            && ts.isPropertyAccessExpression(stripAssertions(node.left))) {
          const target = stripAssertions(node.left);
          const type = checker.getNonNullableType(checker.getTypeAtLocation(target.expression));
          const written = partsOf(type).filter(partOf);
          const literal = part => {
            const found = checker.getPropertyOfType(part, target.name.text);
            return found && partsOf(checker.getTypeOfSymbol(found)).some(item => item.flags & F.Unit) ? checker.getTypeOfSymbol(found) : undefined;
          };
          if (written.length > 1 && written.some(part => literal(part) !== literal(written[0]))) say(membersOf(type), membersOf(type), node);
        }
        if (ts.isBindingElement(node) && node.dotDotDotToken && ts.isObjectBindingPattern(node.parent) && ts.isIdentifier(node.name)) {
          const [from, to] = [node.parent, node.name].map(part => membersOf(defined(checker.getTypeAtLocation(part))));
          const left = restNames(node);
          for (const source of from) {
            // The rest of an object of this member: the one of its other properties, where there is one.
            const names = checker.getPropertiesOfType(source.unionType).map(property => property.name).filter(name => !left.includes(name)).sort().join();
            const own = to.filter(info => checker.getPropertiesOfType(info.unionType).map(property => property.name).sort().join() === names
              && checker.getPropertiesOfType(info.unionType).every(property => checker.isTypeAssignableTo(
                checker.getTypeOfSymbol(checker.getPropertyOfType(source.unionType, property.name)), checker.getTypeOfSymbol(property))));
            if (to.length) rests.push({ from: [source], to: own.length ? own : to, node, left });
          }
        }
        if (ts.isShorthandPropertyAssignment(node)) {
          const wanted = checker.getContextualType(node.parent);
          const property = wanted && checker.getPropertyOfType(defined(wanted), node.name.text);
          const value = property && checker.getShorthandAssignmentValueSymbol(node);
          if (value) flow(defined(checker.getTypeOfSymbolAtLocation(value, node.name)), defined(checker.getTypeOfSymbol(property)), node, true, false);
        } else if (ts.isExpression(node)) {
          const wanted = given(node);
          if (wanted) flow(defined(checker.getTypeAtLocation(node)), defined(wanted), node, !fresh(node), false);
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    return rests;
  }
  // The type of the place the expression `node` gives its value to.
  function given(node) {
    const { parent } = node;
    if (!parent) return undefined;
    const holds = (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isParameter(parent)
        || ts.isPropertyAssignment(parent)) && parent.initializer === node
      || (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)
      || ts.isReturnStatement(parent) || ts.isYieldExpression(parent) || ts.isArrayLiteralExpression(parent)
      || ts.isArrowFunction(parent) && parent.body === node
      || ts.isBinaryExpression(parent) && parent.right === node && ts.isAssignmentOperator(parent.operatorToken.kind);
    if (!holds) return undefined;
    if (ts.isBinaryExpression(parent)) return checker.getTypeAtLocation(parent.left);
    return checker.getContextualType(node);
  }

  return { find, outcomes };

}
