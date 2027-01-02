// Whether a program claims keys TypeScript cannot check: `Object.keys(o) as (keyof O)[]`, `s as
// 'a' | 'b'`, or a type predicate naming keys. A property read or written by a key whose type
// names the properties then tests the key against the last of them too, and stops the program for
// any other: the object may have a property its type leaves out, which the compiled one lacks.
// (`'lists'` where a list of keys that is read-only may be changed as well.)
import ts from 'typescript';

export function claimsKeys(files, checker) {
  // Whether a type names string literals, itself or in its elements, parts or properties.
  const names = (type, seen = new Set()) => {
    if (!type || seen.has(type)) return false;
    seen.add(type);
    if (type.flags & ts.TypeFlags.StringLiteral) return true;
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Index | ts.TypeFlags.IndexedAccess)) {
      if (type.flags & ts.TypeFlags.Index) return true;
      const constraint = checker.getBaseConstraintOfType(type);
      // (`N extends string` stands for the names an instance gives it.)
      if (constraint?.flags & ts.TypeFlags.String) return true;
      return constraint !== type && names(constraint, seen);
    }
    if (type.isUnionOrIntersection()) return type.types.some(part => names(part, seen));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    if (type.objectFlags & ts.ObjectFlags.Reference) return checker.getTypeArguments(type).some(part => names(part, seen));
    if (type.symbol?.declarations?.some(declaration => declaration.getSourceFile().isDeclarationFile)) return false;
    return checker.getPropertiesOfType(type).some(property => names(checker.getTypeOfSymbol(property), seen));
  };
  const claims = node => {
    if (ts.isTypePredicateNode(node)) return Boolean(node.type) && names(checker.getTypeFromTypeNode(node.type));
    if (!(ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) || ts.isConstTypeReference?.(node.type)) return false;
    const target = checker.getTypeFromTypeNode(node.type), source = checker.getTypeAtLocation(node.expression);
    return names(target) && (Boolean(source.flags & ts.TypeFlags.Any) || !checker.isTypeAssignableTo(source, target));
  };
  // `(KEYS as unknown as string[]).push(s)`: a list of names that may hold others after it.
  const unlocks = node => {
    if (!(ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))) return false;
    let held = node.expression;
    while (ts.isParenthesizedExpression(held) || ts.isAsExpression(held) || ts.isTypeAssertionExpression(held)) held = held.expression;
    const source = checker.getTypeAtLocation(held), target = checker.getTypeFromTypeNode(node.type);
    const fixed = type => Boolean(type.target?.readonly) || type.symbol?.name === 'ReadonlyArray';
    const list = type => checker.isArrayType(type) || checker.isTupleType(type);
    return list(source) && fixed(source) && names(source) && !ts.isConstTypeReference(node.type)
      && (Boolean(target.flags & ts.TypeFlags.Any) || list(target) && !fixed(target));
  };
  const some = test => {
    const visit = node => test(node) || Boolean(ts.forEachChild(node, visit));
    return files.some(visit);
  };
  return some(unlocks) ? 'lists' : some(claims);
}

const EACH = new Set(['forEach', 'map', 'flatMap', 'filter', 'some', 'every', 'find', 'findIndex']);

// Whether a key can only be one of the strings written in a list that stays as it is: what a loop
// over `['a', 'b'] as const` names, or the parameter of a callback for each of them. Whatever the
// rest of the program claims, such a key needs no test.
export function keyOfWrittenList(key, checker) {
  const plain = node => {
    while (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    return node;
  };
  key = plain(key);
  const symbol = ts.isIdentifier(key) && checker.getSymbolAtLocation(key), declaration = symbol && symbol.valueDeclaration;
  if (!declaration || !ts.isIdentifier(declaration.name ?? declaration)) return false;
  let list;
  if (ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && ts.isForOfStatement(declaration.parent.parent)) {
    list = declaration.parent.parent.expression;
  } else if (ts.isParameter(declaration) && !declaration.dotDotDotToken && !declaration.initializer) {
    const callback = declaration.parent, call = callback.parent;
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters[0] !== declaration || !ts.isCallExpression(call)
        || call.arguments[0] !== callback || !ts.isPropertyAccessExpression(call.expression) || !EACH.has(call.expression.name.text)) return false;
    const assigned = node => ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol && ts.isBinaryExpression(node.parent)
      && node.parent.left === node && node.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      || Boolean(ts.forEachChild(node, assigned));
    if (assigned(callback.body)) return false;
    list = call.expression.expression;
  }
  if (!list) return false;
  list = plain(list);
  if (ts.isIdentifier(list)) {
    let named = checker.getSymbolAtLocation(list);
    if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
    const made = named?.valueDeclaration;
    if (!made || !ts.isVariableDeclaration(made) || !(made.parent.flags & ts.NodeFlags.Const) || made.type || !made.initializer) return false;
    list = plain(made.initializer);
    if (!ts.isAsExpression(list)) return false;
  }
  if (ts.isAsExpression(list)) {
    if (!ts.isConstTypeReference(list.type)) return false;
    list = plain(list.expression);
  }
  return ts.isArrayLiteralExpression(list) && list.elements.length > 0 && list.elements.every(ts.isStringLiteralLike);
}
