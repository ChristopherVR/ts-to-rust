// Forms of everyday-forms' kind (src/everyday-forms.mjs) that write a type, or a variable, the
// program leaves to TypeScript:
//
//   heap?: Pick<Budget, 'used' | 'refuse'>     heap?: Budget, where every value it is given is one
//
//   function xml(): XmlObject[] {              (text): XmlObject => ({ 'a:t': text })
//     return texts.map(text => ({ 'a:t': text })); }
//
//   const sub = isXml(found) ? found : {};     const sub = isXml(found) ? found : ({} as XmlObject);
//
//   return views.get(sheet) ?? [];             return views.get(sheet) ?? new Set<View>();
//
//   function build(next: Next = ids()) { ... } function build(given: Next | undefined = undefined) {
//                                                const next: Next = given ?? ids(); ... }
//
// TypeScript checks the program so written, and a form it does not accept stays as it was.
import ts from 'typescript';
import { importedFrom } from './everyday-forms.mjs';
import { nodesNamed } from './node-index.mjs';

const K = ts.SyntaxKind;
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};

// (TypeScript's own `lib.es5.d.ts` and the like.)
const isLibrary = file => /(?:^|[\\/])lib\.[\w.]+\.d\.ts$/u.test(file.fileName);

// The type of objects with no fixed shape (`{ [key: string]: unknown }`, which may name some keys
// an object can have: `{ '#text'?: string; [tag: string]: unknown }`).
const open = (checker, type) => Boolean(type.flags & ts.TypeFlags.Object && !checker.isArrayType(type) && type.getStringIndexType()
  && checker.getPropertiesOfType(type).every(property => property.flags & ts.SymbolFlags.Optional));

// `isXml(sub) ? sub : {}` and `found ?? {}`, where nothing else says what the empty object is: one
// of those it is chosen beside.
export function emptyArms(node, list, { checker }) {
  if (!ts.isObjectLiteralExpression(node) || node.properties.length) return;
  let at = node;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const { parent } = at;
  const other = ts.isConditionalExpression(parent) && parent.condition !== at ? (parent.whenTrue === at ? parent.whenFalse : parent.whenTrue)
    : ts.isBinaryExpression(parent) && parent.right === at && [K.QuestionQuestionToken, K.BarBarToken].includes(parent.operatorToken.kind) ? parent.left : undefined;
  if (!other || ts.isObjectLiteralExpression(strip(other))) return;
  const expected = checker.getContextualType(parent);
  const type = checker.getNonNullableType(checker.getTypeAtLocation(other));
  if (expected && !(expected.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) || !open(checker, type)) return;
  const text = importedFrom(node.getSourceFile(), checker.typeToString(type, node, FORMAT));
  if (text) list.push({ start: node.getStart(), end: node.end, text: `({} as ${text})` });
}

// `views.get(sheet) ?? []` where anything to iterate is expected: an empty one of the same kind.
export function emptyIterables(node, list, { checker }) {
  if (!ts.isArrayLiteralExpression(node) || node.elements.length) return;
  let at = node;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const { parent } = at;
  if (!ts.isBinaryExpression(parent) || parent.right !== at || parent.operatorToken.kind !== K.QuestionQuestionToken) return;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(parent.left));
  const kind = { Set: 'Set', ReadonlySet: 'Set', Map: 'Map', ReadonlyMap: 'Map' }[type.symbol?.name];
  if (!kind || !type.symbol.declarations.every(declaration => isLibrary(declaration.getSourceFile()))
      || checker.getContextualType(parent)?.symbol?.name !== 'Iterable') return;
  const args = checker.getTypeArguments(type).map(arg => checker.typeToString(arg, node, FORMAT));
  list.push({ start: node.getStart(), end: node.end, text: importedFrom(node.getSourceFile(), `new ${kind}<${args.join(', ')}>()`) });
}

// `Pick<Budget, ...>` of a class of the program, methods included: an object with a class's
// methods is one of the class, unless the program makes another.
export function pickedClasses(node, list, { checker }) {
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName) || !['Pick', 'Omit'].includes(node.typeName.text)
      || node.typeArguments?.length !== 2) return;
  const alias = checker.getSymbolAtLocation(node.typeName);
  if (!alias?.declarations?.every(declaration => isLibrary(declaration.getSourceFile()))) return;
  const [picked] = node.typeArguments;
  const type = checker.getTypeFromTypeNode(picked);
  if (!type.isClass() && !(type.symbol?.flags & ts.SymbolFlags.Class) || type.isTypeParameter()
      || type.symbol.declarations.some(declaration => declaration.getSourceFile().isDeclarationFile)) return;
  if (!checker.getPropertiesOfType(checker.getTypeFromTypeNode(node))
    .some(property => type.getProperty(property.name)?.flags & ts.SymbolFlags.Method)) return;
  list.push({ start: node.getStart(), end: node.end, text: picked.getText() });
}

// `texts.map(text => ({ 'a:t': text }))` where objects of no fixed shape are expected: the
// function is one that gives those, rather than objects of a type of their own.
export function mappedObjects(node, list, { checker }) {
  if (!ts.isCallExpression(node) || node.typeArguments || node.arguments.length !== 1 || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== 'map') return;
  const fn = strip(node.arguments[0]);
  if (!ts.isArrowFunction(fn) || fn.type || fn.modifiers?.length || ts.isBlock(fn.body) || !ts.isObjectLiteralExpression(strip(fn.body))) return;
  if (!checker.isArrayType(checker.getTypeAtLocation(node.expression.expression))) return;
  const expected = checker.getContextualType(node);
  if (!expected) return;
  const elements = (expected.isUnion() ? expected.types : [expected]).filter(type => checker.isArrayType(type))
    .map(type => checker.getTypeArguments(type)[0]);
  if (elements.length !== 1 || !open(checker, elements[0])) return;
  const file = node.getSourceFile();
  const text = importedFrom(file, checker.typeToString(elements[0], node, FORMAT));
  if (!text) return;
  const arrow = fn.equalsGreaterThanToken.getStart(file);
  const bare = fn.parameters.length === 1 && file.text[fn.getStart(file)] !== '(';
  if (bare) list.push({ start: fn.getStart(file), end: fn.getStart(file), text: '(' });
  list.push({ start: arrow, end: arrow, text: `${bare ? ')' : ''}: ${text} ` });
}

// A parameter that takes a function, whose default a call makes: the call is made where the
// function starts, when nothing (or `undefined`) was passed.
export function calledDefaults(node, list, { checker }) {
  if (!ts.isParameter(node) || !node.initializer || !node.type || !ts.isIdentifier(node.name) || node.modifiers?.length) return;
  const made = strip(node.initializer), fn = node.parent;
  if (!ts.isCallExpression(made) || !fn.body || !ts.isBlock(fn.body) || fn.asteriskToken || ts.isConstructorDeclaration(fn)) return;
  // (Defaults are worked out in order, before the function's own code.)
  if (fn.parameters.slice(fn.parameters.indexOf(node) + 1).some(parameter => parameter.initializer || !ts.isIdentifier(parameter.name))) return;
  const type = checker.getNonNullableType(checker.getTypeFromTypeNode(node.type));
  if (!type.getCallSignatures().length) return;
  const file = node.getSourceFile();
  let given = `${node.name.text}Given`;
  while (file.identifiers?.has(given)) given += '_';
  const symbol = checker.getSymbolAtLocation(node.name);
  const assigned = nodesNamed(file, [node.name.text]).some(use => use !== node.name && ts.isBinaryExpression(use.parent) && use.parent.left === use
    && ts.isAssignmentOperator(use.parent.operatorToken.kind) && checker.getSymbolAtLocation(use) === symbol);
  const text = node.type.getText(file);
  const start = fn.body.getStart(file) + 1;
  list.push({ start: node.getStart(file), end: node.end, text: `${given}: (${text}) | undefined = undefined` },
    { start, end: start, text: ` ${assigned ? 'let' : 'const'} ${node.name.text}: ${text} = ${given} ?? ${node.initializer.getText(file)};` });
}
