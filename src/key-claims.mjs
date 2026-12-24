// Whether a program claims keys TypeScript cannot check: `Object.keys(o) as (keyof O)[]`, `s as
// 'a' | 'b'`, or a type predicate naming keys. A property read or written by a key whose type
// names the properties then tests the key against the last of them too, and stops the program for
// any other: the object may have a property its type leaves out, which the compiled one lacks.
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
  const visit = node => claims(node) || Boolean(ts.forEachChild(node, visit));
  return files.some(visit);
}
