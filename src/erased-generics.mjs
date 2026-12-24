import ts from 'typescript';

// Generic interfaces and object type aliases whose instances are one compiled type.
//
//   interface Validator<T> { parse(x: unknown): T }
//   type Shape = Record<string, Validator<unknown>>;  const shape: Shape = { name: text(), age: count() };
//
// To JavaScript a `Validator<string>` is any object with a `parse`, so it is also a
// `Validator<unknown>`. Compiled, they would be two record types, and one could not stand for the
// other. Where a program needs that, the lowering starts again with every instance of the interface
// compiled as its instance at `unknown`: what the type parameter stands for is then a dynamic value
// inside such objects, read as the type TypeScript gives where it comes out (a value of another
// type stops the program there).

// The generics a program names an instance of at `any` or `never` (`Codec<any>`, which every
// `Codec` is): those are no type of their own, so all instances are compiled as one.
export function anyInstances(program) {
  const checker = program.getTypeChecker();
  const found = new Set();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    (function scan(node) {
      if (ts.isTypeReferenceNode(node) && node.typeArguments?.some(argument => argument.kind === ts.SyntaxKind.AnyKeyword
          || argument.kind === ts.SyntaxKind.NeverKeyword)) {
        let symbol = checker.getSymbolAtLocation(ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName);
        if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        const declared = symbol?.declarations?.every(declaration => !declaration.getSourceFile().isDeclarationFile);
        const type = declared && checker.getTypeFromTypeNode(node);
        if (type && type.flags & ts.TypeFlags.Object && (symbol.flags & ts.SymbolFlags.TypeAlias || symbol.flags & ts.SymbolFlags.Interface)
            && !(symbol.flags & ts.SymbolFlags.Class)) found.add(symbol);
      }
      ts.forEachChild(node, scan);
    })(file);
  }
  return found;
}

export function createErasedGenerics({ checker, erased, instantiate, isLibrary }) {
  const unknown = checker.getUnknownType?.();
  const general = new Map();

  // The generic interface or alias a type is an instance of.
  function genericOf(type) {
    // (A mapped type has the properties its argument names.)
    if (!type || !(type.flags & ts.TypeFlags.Object) || type.objectFlags & ts.ObjectFlags.Mapped || checker.isArrayType(type) || checker.isTupleType(type)) return undefined;
    if (type.aliasSymbol && type.aliasTypeArguments?.length && !isLibrary(type.aliasSymbol)) return type.aliasSymbol;
    return type.objectFlags & ts.ObjectFlags.Reference && type.target?.typeParameters?.length
      && type.symbol?.flags & ts.SymbolFlags.Interface && !(type.symbol.flags & ts.SymbolFlags.Class) && !isLibrary(type.symbol)
      ? type.symbol : undefined;
  }

  function atUnknown(symbol, type) {
    if (!general.has(symbol)) {
      const declared = checker.getDeclaredTypeOfSymbol(symbol);
      const parameters = symbol.flags & ts.SymbolFlags.TypeAlias ? declared.aliasTypeArguments : declared.typeParameters;
      const map = new Map((parameters ?? []).filter(parameter => parameter.flags & ts.TypeFlags.TypeParameter).map(parameter => [parameter, unknown]));
      general.set(symbol, map.size ? instantiate(declared, map) : undefined);
    }
    return general.get(symbol) ?? type;
  }

  return {
    // The type a checked type is compiled as.
    of(type) {
      if (!erased.size) return type;
      const symbol = genericOf(type);
      return symbol && erased.has(symbol) ? atUnknown(symbol, type) : type;
    },
    // The type of a function written as a property of an object literal: of the property the object is
    // given to (at `unknown`, in such an interface). TypeScript has no contextual type for a method.
    propertyOf(fnNode) {
      const property = ts.isMethodDeclaration(fnNode) ? fnNode : fnNode.parent;
      if (!ts.isObjectLiteralExpression(property.parent) || !ts.isMethodDeclaration(property) && !(ts.isPropertyAssignment(property) && property.initializer === fnNode)) return undefined;
      let context = checker.getContextualType(property.parent);
      if (context) context = checker.getNonNullableType(context);
      const type = context && this.of(context);
      if (!type || type === context && !ts.isMethodDeclaration(property) || !ts.isIdentifier(property.name)) return undefined;
      const member = checker.getPropertyOfType(type, property.name.text);
      return member && checker.getNonNullableType(checker.getTypeOfSymbol(member));
    },
    // Of the types a failure names, the generics two different instances of which meet in it.
    meeting(types) {
      if (!unknown) return [];
      const instances = new Map();
      for (const type of types) {
        const symbol = genericOf(type);
        if (symbol && !erased.has(symbol)) instances.set(symbol, (instances.get(symbol) ?? new Set()).add(type));
      }
      return [...instances].filter(([, found]) => found.size > 1).map(([symbol]) => symbol);
    },
  };
}
