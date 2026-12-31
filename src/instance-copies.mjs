// A copy of an object that keeps its prototype:
//
//   Object.assign(Object.create(Object.getPrototypeOf(item)), item, { name })
//
// The new object has the own properties of `item` and the methods of its class, and then the
// properties given. The compiler makes the copy (`copyInstance` in src/transpile.mjs) where only
// the instance is assigned; the properties given are ordinary assignments to it, in a function
// written after the module:
//
//   __tsr_renewed12(item, name)
//   function __tsr_renewed12(item: Item, v0: string): Item {
//     const made: Item = Object.assign(Object.create(Object.getPrototypeOf(item)), item);
//     made.name = v0; return made; }
import ts from 'typescript';

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
};

// The call `Object.name(...)` of JavaScript's own `Object`, its arguments, or undefined.
function objectCall(node, name, checker) {
  node = strip(node);
  if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken
      || node.expression.name.text !== name || !ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== 'Object'
      || node.arguments.some(ts.isSpreadElement)) return undefined;
  const declarations = checker.getSymbolAtLocation(node.expression.expression)?.declarations;
  return declarations?.length && declarations.every(declaration => declaration.getSourceFile().isDeclarationFile) ? node.arguments : undefined;
}

// The object `x` of `Object.assign(Object.create(Object.getPrototypeOf(x)), x, ...rest)`.
function copiedObject(node, checker) {
  const parts = ts.isCallExpression(node) ? objectCall(node, 'assign', checker) : undefined;
  if (!parts || parts.length < 2) return undefined;
  const made = objectCall(parts[0], 'create', checker);
  const proto = made?.length === 1 ? objectCall(made[0], 'getPrototypeOf', checker) : undefined;
  if (proto?.length !== 1) return undefined;
  const [from, source] = [strip(proto[0]), strip(parts[1])];
  const same = ts.isIdentifier(from) && ts.isIdentifier(source) ? checker.getSymbolAtLocation(from) === checker.getSymbolAtLocation(source)
    : from.kind === ts.SyntaxKind.ThisKeyword && source.kind === ts.SyntaxKind.ThisKeyword;
  return same ? { source: parts[1], rest: parts.slice(2) } : undefined;
}

// `x`, where the call only copies it.
export function instanceCopy(node, checker) {
  const found = copiedObject(node, checker);
  return found && !found.rest.length ? found.source : undefined;
}

// The form of src/everyday-forms.mjs that takes the given properties out of the call.
export function copiedInstances(node, list, { checker }) {
  const found = copiedObject(node, checker);
  if (found?.rest.length !== 1) return;
  const literal = strip(found.rest[0]);
  if (!ts.isObjectLiteralExpression(literal) || !literal.properties.every(property => ts.isShorthandPropertyAssignment(property)
      || ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text !== '__proto__')) return;
  const file = node.getSourceFile();
  const typeText = type => checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
  const seen = checker.getTypeAtLocation(found.source);
  // (`this`, of the class it is in.)
  const type = seen.isThisType ? checker.getBaseConstraintOfType(seen) : seen;
  const local = typeText(type);
  const name = `__tsr_renewed${node.getStart(file)}`;
  const values = literal.properties.map(property => ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
  const held = literal.properties.map((property, index) => {
    const own = checker.getPropertyOfType(type, property.name.text);
    return typeText(own ? checker.getTypeOfSymbolAtLocation(own, node) : checker.getTypeAtLocation(values[index]));
  });
  const parameters = [`item: ${local}`, ...held.map((text, index) => `v${index}: ${text}`)];
  list.push({ start: node.getStart(file), end: node.end, text: `${name}(${[found.source, ...values].map(value => value.getText(file)).join(', ')})` },
    { start: file.end, end: file.end, text: `\nfunction ${name}(${parameters.join(', ')}): ${local} {`
      + ` const made: ${local} = Object.assign(Object.create(Object.getPrototypeOf(item)), item);`
      + ` ${literal.properties.map((property, index) => `made.${property.name.text} = v${index};`).join(' ')} return made; }` });
}
