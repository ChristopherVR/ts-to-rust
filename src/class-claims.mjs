// Whether a program claims a class TypeScript cannot check: `animal as Dog`, `animals as Dog[]`, or
// a type predicate naming one. Classes of a hierarchy share one compiled type, so a method of `Dog`
// would run for any animal; it then starts by testing its object, and stops the program where
// JavaScript finds no such method.
import ts from 'typescript';

export function claimsClasses(files, checker) {
  // Whether a type names a class that extends another, itself or in its parts, elements or properties.
  const names = (type, seen = new Set()) => {
    if (!type || seen.has(type)) return false;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(type);
      return !constraint || constraint !== type && (Boolean(constraint.flags & ts.TypeFlags.Unknown) || names(constraint, seen));
    }
    if (type.isUnionOrIntersection()) return type.types.some(part => names(part, seen));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const declarations = type.symbol?.declarations ?? [];
    if (declarations.some(node => ts.isClassLike(node) && node.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ExtendsKeyword))) return true;
    if (type.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(type).some(part => names(part, seen))) return true;
    if (declarations.some(node => node.getSourceFile().isDeclarationFile)) return false;
    return checker.getPropertiesOfType(type).some(property => names(checker.getTypeOfSymbol(property), seen));
  };
  const claims = node => {
    if (ts.isTypePredicateNode(node)) return Boolean(node.type) && names(checker.getTypeFromTypeNode(node.type));
    if (!(ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) || ts.isConstTypeReference(node.type)) return false;
    const target = checker.getTypeFromTypeNode(node.type), source = checker.getTypeAtLocation(node.expression);
    return (Boolean(source.flags & ts.TypeFlags.Any) || !checker.isTypeAssignableTo(source, target)) && names(target);
  };
  const visit = node => claims(node) || Boolean(ts.forEachChild(node, visit));
  return files.some(visit);
}
