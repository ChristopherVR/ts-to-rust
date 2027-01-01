// Module constants whose value nothing in the program changes after its initializer made it:
//
//   export const KINDS: ReadonlyMap<string, string> = new Map([['a', 'x']]);
//   export const LIMITS = { depth: 10, items: 500 };
//   export const isKind = (name: string): boolean => KINDS.has(name);
//
// Code that reads one reads the same value whenever it runs, so a module that only an `import()`
// loads may use one of a module another `import()` loads too (`closedImports` in
// src/load-init.mjs). It is decided from every use of the constant in the program: each reads a
// primitive, reads a collection of primitives without handing it to anything that could change it,
// or hands on a value whose type is a read-only collection. The last holds where the program
// asserts no such type to one that can be changed.
import ts from 'typescript';
import { writeKind } from './load-effects.mjs';

const F = ts.TypeFlags;
const PRIMITIVE = F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Undefined | F.Null | F.Void | F.Never;
const READONLY = new Set(['ReadonlyMap', 'ReadonlySet', 'ReadonlyArray']);
const TYPED_ARRAY = /^(?:Int8|Uint8|Uint8Clamped|Int16|Uint16|Int32|Uint32|Float16|Float32|Float64|BigInt64|BigUint64)Array$/u;
const COLLECTIONS = new Set([...READONLY, 'Map', 'Set', 'Array']);
// What JavaScript's own functions only read from.
const READ_PARAMETERS = new Set([...READONLY, 'Iterable', 'ArrayLike']);
// Methods that change nothing, and give back primitives, values of the collection or new collections.
const READS = new Set(['get', 'has', 'keys', 'values', 'entries', 'forEach', 'includes', 'indexOf', 'lastIndexOf', 'join', 'at', 'slice',
  'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'reduce', 'reduceRight', 'concat',
  'toSorted', 'toReversed', 'with', 'toString']);

/** `unchanged(declaration)`: whether nothing in `modules` changes the constant it declares. */
export function createUnchangedConstants({ checker, modules, canonical, isLibrary }) {
  const parts = type => type.isUnion() ? type.types : [type];
  const primitive = type => parts(type).every(part => part.flags & PRIMITIVE);
  const libraryName = type => {
    const declarations = type.symbol?.declarations;
    return declarations?.length && declarations.every(declaration => isLibrary(declaration.getSourceFile())) ? type.symbol.name : undefined;
  };
  const collection = type => {
    if (checker.isTupleType(type)) return type.target.readonly ? 'ReadonlyArray' : 'Array';
    const name = libraryName(type);
    return name && (COLLECTIONS.has(name) || TYPED_ARRAY.test(name)) ? name : undefined;
  };
  // (The type arguments of a typed array name its buffer.)
  const items = type => TYPED_ARRAY.test(collection(type)) ? [] : checker.getTypeArguments(type);
  // Whether a value of `type` cannot be changed through it, nor what it holds.
  const frozen = type => parts(type).every(part => part.flags & PRIMITIVE || READONLY.has(collection(part)) && items(part).every(frozen));
  const all = (type, holds) => parts(type).every(part => part.flags & PRIMITIVE || collection(part) && items(part).every(holds));

  // Every use of a module's constants, and whether the program asserts away that something is read-only.
  let uses;
  let asserted = false;
  const constantOf = node => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    return symbol && canonical(symbol)?.valueDeclaration;
  };
  function usesOf(declaration) {
    if (!uses) {
      uses = new Map();
      for (const module of modules) (function scan(node) {
        if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
        if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && !ts.isConstTypeReference(node.type)) {
          const from = checker.getTypeAtLocation(node.expression);
          if (parts(from).some(part => READONLY.has(collection(part))) && !frozen(checker.getTypeAtLocation(node))) asserted = true;
        }
        if (ts.isIdentifier(node)) {
          const found = constantOf(node);
          if (found && found.name !== node && (ts.isVariableDeclaration(found) || ts.isPropertyDeclaration(found))) {
            if (!uses.has(found)) uses.set(found, []);
            uses.get(found).push(node);
          }
        }
        ts.forEachChild(node, scan);
      })(module);
    }
    return uses.get(declaration) ?? [];
  }

  // Whether what the program reads there is out of its reach: primitives, or what only read-only
  // types name (where nothing asserts those away).
  const kept = (type, holds = all) => holds(type, primitive) || !asserted && holds(type, frozen);
  function reads(use) {
    if (ts.isImportSpecifier(use.parent) || ts.isExportSpecifier(use.parent) || ts.isImportClause(use.parent)) return true;
    if (writeKind(use) === 'write') return false;
    let node = ts.isPropertyAccessExpression(use.parent) && use.parent.name === use ? use.parent : use;
    for (;;) {
      while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) || ts.isSatisfiesExpression(node.parent)) node = node.parent;
      const type = checker.getTypeAtLocation(node);
      if (primitive(type)) return true;
      const { parent } = node;
      if (ts.isTypeOfExpression(parent)) return true;
      // (`(CODES as readonly string[]).includes(text)`: what is done with it under that type counts.)
      if (ts.isAsExpression(parent) && !ts.isConstTypeReference(parent.type) && all(type, primitive)
          && all(checker.getTypeAtLocation(parent), primitive) && !primitive(checker.getTypeAtLocation(parent))) {
        node = parent;
        continue;
      }
      if (ts.isSpreadElement(parent) || ts.isForOfStatement(parent) && parent.expression === node) return kept(type);
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
        const call = parent.parent;
        if (ts.isPropertyAccessExpression(parent) && ts.isCallExpression(call) && call.expression === parent) {
          // (A callback may also be given the collection.)
          return READS.has(parent.name.text) && kept(type) && call.arguments.every(argument =>
            !checker.getTypeAtLocation(argument).getCallSignatures().length || ts.isArrowFunction(argument) && argument.parameters.length < 3
              && !argument.parameters.some(parameter => parameter.dotDotDotToken));
        }
        node = parent;
        continue;
      }
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)
          && isLibrary(checker.getResolvedSignature(parent)?.declaration?.getSourceFile())) {
        const wanted = checker.getContextualType(node);
        if (wanted && parts(wanted).some(part => READ_PARAMETERS.has(libraryName(part))) && kept(type)) return true;
      }
      // Handed on as what it is: a read-only collection.
      const wanted = checker.getContextualType(node);
      return !asserted && frozen(type) && Boolean(wanted) && frozen(wanted);
    }
  }

  const known = new Map();
  return declaration => {
    if (!known.has(declaration)) known.set(declaration, decide(declaration));
    return known.get(declaration);
  };
  function decide(declaration) {
    if (!declaration.initializer || !ts.isIdentifier(declaration.name)) return false;
    let made = declaration.initializer;
    while (ts.isParenthesizedExpression(made) || ts.isAsExpression(made) || ts.isSatisfiesExpression(made)) made = made.expression;
    const list = usesOf(declaration);
    const written = list.some(use => writeKind(use) === 'write');
    // A function, or a pattern that keeps no position: only a property given to it would change it.
    if (ts.isArrowFunction(made) || ts.isFunctionExpression(made)
        || ts.isRegularExpressionLiteral(made) && !/[gy][a-z]*$/u.test(made.text)) return !written;
    // (A value made elsewhere may be held there too.)
    if (!(ts.isObjectLiteralExpression(made) || ts.isArrayLiteralExpression(made) || primitive(checker.getTypeAtLocation(made))
        || ts.isNewExpression(made) && ts.isIdentifier(made.expression) && (['Map', 'Set', 'TextDecoder', 'TextEncoder'].includes(made.expression.text)
          || TYPED_ARRAY.test(made.expression.text)) && isLibrary(canonical(checker.getSymbolAtLocation(made.expression))?.declarations?.[0]?.getSourceFile()))) return false;
    // `utf8.decode(bytes)` keeps nothing (as `utf8.decode(bytes, { stream: true })` does).
    if (ts.isNewExpression(made) && /^Text/u.test(made.expression.text)) {
      return list.every(use => ts.isImportSpecifier(use.parent) || ts.isExportSpecifier(use.parent)
        || ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use && ts.isCallExpression(use.parent.parent)
          && use.parent.parent.expression === use.parent && use.parent.parent.arguments.length < 2);
    }
    return !written && list.every(reads);
  }
}
