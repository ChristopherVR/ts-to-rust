import ts from 'typescript';

// Methods of generic classes that name the class at a larger type:
//
//   class Parser<T> { list(): Parser<T[]> { ... } }
//
// Compiling every method of `Parser<number>` needs `Parser<number[]>`, whose own `list` needs
// `Parser<number[][]>`, without end. Such a method is compiled where a call uses it, as a generic
// method is, so the program has the instances its calls reach. (One whose own body calls it on the
// larger class still has no end, and is refused.)
export function createGrowingClasses({ checker, classOf, mentions }) {
  // The generic classes a type names, with their arguments.
  function named(type, found = [], depth = 0) {
    if (!type || depth > 4) return found;
    if (type.isUnionOrIntersection()) type.types.forEach(part => named(part, found, depth + 1));
    else if (type.objectFlags & ts.ObjectFlags.Reference) {
      const args = checker.getTypeArguments(type);
      const template = type.symbol?.flags & ts.SymbolFlags.Class && classOf(type.symbol);
      if (template?.generic) found.push({ template, args: args.slice(0, template.typeParams.length) });
      args.forEach(part => named(part, found, depth + 1));
    }
    return found;
  }
  // (`T | undefined` given again is the same type.)
  const larger = type => mentions(type) && !(type.isUnion() ? type.types : [type])
    .every(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.TypeParameter) || !mentions(part));

  const signatures = new Map();
  const signatureClasses = decl => {
    if (!signatures.has(decl)) {
      const signature = checker.getSignatureFromDeclaration(decl);
      signatures.set(decl, signature ? [signature.getReturnType(), ...signature.parameters.map(part => checker.getTypeOfSymbol(part))]
        .flatMap(type => named(type)) : []);
    }
    return signatures.get(decl);
  };
  function reaches(from, to, seen = new Set()) {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return from.node.members.filter(ts.isMethodDeclaration).some(decl => signatureClasses(decl).some(({ template }) => reaches(template, to, seen)));
  }
  // Whether a method of the generic class `template` is one of these.
  return (template, decl) => !decl.typeParameters?.length
    && signatureClasses(decl).some(entry => entry.args.some(larger) && reaches(entry.template, template));
}
