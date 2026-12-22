// The key type of a Map or Set a node names or makes: `Map<Point, string>`, `new Set([point])`,
// `Map.groupBy(items, keyOf)`. An object type used as a key is compared by identity, so its
// objects have identity (see findSharedRecords in src/transpile.mjs).
export function collectionKeyType(ts, checker, node, collections) {
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && collections.has(node.typeName.text)
      && node.typeArguments?.length) {
    return checker.getTypeFromTypeNode(node.typeArguments[0]);
  }
  const made = ts.isNewExpression(node) && ts.isIdentifier(node.expression) && collections.has(node.expression.text)
    || ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'groupBy'
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Map';
  if (!made) return undefined;
  const type = checker.getTypeAtLocation(node);
  return collections.has(type.symbol?.name) ? checker.getTypeArguments(type)[0] : undefined;
}
