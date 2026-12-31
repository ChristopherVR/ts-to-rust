// Whether a program can tell a hole of an array from an element that is `undefined`. Where
// nothing in it can, `new Array(n)` is `n` elements that are `undefined`: element reads, `length`,
// `join`, `for...of`, spreads and `JSON.stringify` see the same in both.
import ts from 'typescript';
import { instanceCopy } from './instance-copies.mjs';

const K = ts.SyntaxKind;
// The methods that skip holes (`sort` puts them after the `undefined` elements, which reads the same).
const SKIPPING = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap', 'flat', 'indexOf', 'lastIndexOf']);
// The functions that look at an object's own keys.
const KEYED = new Set(['keys', 'values', 'entries', 'assign', 'hasOwn', 'getOwnPropertyNames', 'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors', 'ownKeys', 'has', 'hasOwnProperty', 'propertyIsEnumerable', 'freeze', 'groupBy']);
// The functions that show a value, or compare its shape.
const SHOWING = new Set(['log', 'error', 'warn', 'info', 'debug', 'dir', 'table', 'trace', 'inspect', 'format', 'formatWithOptions',
  'deepEqual', 'deepStrictEqual', 'notDeepEqual', 'notDeepStrictEqual', 'partialDeepStrictEqual', 'isDeepStrictEqual', 'assert']);
const OPEN = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;
const parts = type => type.isUnion() ? type.types : [type];

export function createHoleReaders({ checker, sourceFiles }) {
  // Whether an array of this type may hold `undefined`, so holes too.
  const open = type => parts(type).some(part => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)
    || (checker.isArrayType(part) || checker.isTupleType(part))
      && checker.getTypeArguments(part).some(element => parts(element).some(item => item.flags & OPEN)));
  // Whether a value of this type may hold such an array somewhere.
  function reaches(type, seen = new Set()) {
    if (seen.has(type)) return false;
    seen.add(type);
    if (seen.size > 400) return true;
    if (open(type)) return true;
    return parts(type).some(part => {
      if (part.flags & (ts.TypeFlags.Primitive | ts.TypeFlags.Never)) return false;
      if ((checker.isArrayType(part) || checker.isTupleType(part)) || part.objectFlags & ts.ObjectFlags.Reference) {
        if (checker.getTypeArguments(part).some(item => reaches(item, seen))) return true;
      }
      if (checker.isArrayType(part)) return false;
      // (A built-in object shows its contents through its type arguments.)
      if (part.symbol?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile)) return false;
      const index = checker.getIndexInfosOfType(part).some(info => reaches(info.type, seen));
      return index || checker.getPropertiesOfType(part).some(property => reaches(checker.getTypeOfSymbol(property), seen));
    });
  }
  let found;
  // The first place that may see a hole, or `null`.
  return () => {
    if (found !== undefined) return found;
    found = null;
    const at = node => checker.getTypeAtLocation(node);
    for (const file of sourceFiles()) {
      if (file.isDeclarationFile) continue;
      (function scan(node) {
        if (found) return;
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InKeyword && open(at(node.right))
            || ts.isForInStatement(node) && open(at(node.expression))
            || ts.isDeleteExpression(node) && ts.isElementAccessExpression(node.expression) && open(at(node.expression.expression))) found = node;
        else if (ts.isPropertyAccessExpression(node) && SKIPPING.has(node.name.text) && open(at(node.expression))) found = node;
        else if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
          // (A function of the program is scanned itself.)
          const symbol = name && checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
          const own = symbol?.declarations?.some(declaration => !declaration.getSourceFile().isDeclarationFile
            && !ts.isImportSpecifier(declaration) && !ts.isImportClause(declaration));
          // (The copy of an object with its prototype reads that object's keys.)
          const copied = !own && name === 'assign' && instanceCopy(node, checker);
          if (!own && (KEYED.has(name) && [...copied ? [copied] : node.arguments, ...ts.isPropertyAccessExpression(callee) ? [callee.expression] : []].some(arg => open(at(arg)))
                || SHOWING.has(name) && node.arguments.some(arg => reaches(at(arg))))) found = node;
        }
        ts.forEachChild(node, scan);
      })(file);
    }
    return found;
  };
}
