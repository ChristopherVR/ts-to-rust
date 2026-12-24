import * as ts from 'typescript';

// What the types of generic code are computed to in one instance of it.
//
// Instances of a function or class are shared by the compiled types of their type arguments, which
// say less than the types: `'num'` and `'txt'` are both strings, two records can both be dynamic,
// `string | null` and `string | undefined` are both optional. A type computed from the argument
// (`T extends 'num' ? number : string`, `T[K]`, a mapped type) can still differ between them, so
// what each of them is belongs to what tells the instances apart.

const COMPUTED = ts.TypeFlags.IndexedAccess | ts.TypeFlags.Conditional;

export function createComputedTypes({ checker, valueType }) {
  const found = new WeakMap();
  const isMapped = type => Boolean(type.objectFlags & ts.ObjectFlags.Mapped) && Boolean(type.declaration);

  // The computed types the code of `node` names or has values of, in order.
  function typesOf(node) {
    if (found.has(node)) return found.get(node);
    const types = new Set();
    found.set(node, types);
    const seen = new Set();
    const add = (type, depth) => {
      if (!type || seen.has(type) || depth > 4) return;
      seen.add(type);
      if (type.flags & COMPUTED || isMapped(type)) types.add(type);
      else if (type.isUnionOrIntersection()) type.types.forEach(part => add(part, depth + 1));
      else if (type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(part => add(part, depth + 1));
    };
    (function scan(child) {
      if (ts.isExpression(child) || ts.isTypeNode(child) || ts.isParameter(child) || ts.isVariableDeclaration(child)) {
        add(checker.getTypeAtLocation(child), 0);
      }
      ts.forEachChild(child, scan);
    })(node);
    return types;
  }

  const within = new Set();
  return {
    // Whether the code of `node` has computed types at all.
    within: node => typesOf(node).size > 0,
    // What tells an instance of `node` apart beyond its compiled type arguments, or '' for nothing:
    // `sources` are the TypeScript types of the arguments, `run` calls with the instance's types.
    of(node, sources, run) {
      const nulls = sources.map(source => source && (source.isUnion() ? source.types : [source])
        .some(part => part.flags & ts.TypeFlags.Null) ? 'n' : '').join('|').replace(/\|+$/u, '');
      if (within.has(node)) return nulls;
      const types = [...typesOf(node)];
      if (!types.length) return nulls;
      within.add(node);
      try {
        const values = run(() => types.map(type => valueType(type) ?? '').join('|'));
        return nulls || values.replaceAll('|', '') ? nulls + ';' + values : '';
      } finally {
        within.delete(node);
      }
    },
  };
}
