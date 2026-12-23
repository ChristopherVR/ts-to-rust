// `[{ type: 'add', v: 1 }, { type: 'set', i: 0, v: 3 }].reduce((s, a) => step(s, a as Action), s0)`:
// objects of several shapes in an array that nothing gives a type, each cast to one type where it
// is read. TypeScript widens their literal properties (`type: string`), so no record type fits
// both the literal and the cast. The literal is written with the cast's type where TypeScript
// accepts that (`[...] satisfies Action[] as Action[]`), which changes nothing at run time.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const ELEMENT = new Map([['reduce', 1], ['reduceRight', 1], ...['forEach', 'map', 'filter', 'flatMap', 'some', 'every', 'find',
  'findIndex', 'findLast', 'findLastIndex'].map(name => [name, 0])]);
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};

export function rewriteCastElements(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  for (const file of files) {
    const list = editsOf(file, checker);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function editsOf(file, checker) {
  const wanted = new Map();
  (function visit(node) {
    if (ts.isAsExpression(node) && ts.isIdentifier(node.expression) && ts.isTypeReferenceNode(node.type)
        && ts.isIdentifier(node.type.typeName) && !node.type.typeArguments) {
      const literal = literalOf(node.expression, checker);
      const name = node.type.typeName.text;
      if (literal && literal.getSourceFile() === file && shapes(literal) > 1
          && checker.resolveName(name, literal, ts.SymbolFlags.Type, false) === checker.getSymbolAtLocation(node.type.typeName)) {
        if (!wanted.has(literal)) wanted.set(literal, new Set());
        wanted.get(literal).add(name);
      }
    }
    ts.forEachChild(node, visit);
  })(file);
  return [...wanted].filter(([, names]) => names.size === 1).flatMap(([literal, [name]]) => [
    { start: literal.getStart(file), end: literal.getStart(file), text: '(' },
    { start: literal.end, end: literal.end, text: ` satisfies ${name}[] as ${name}[])` }]);
}

// How many sets of property names the objects of an array literal have (0 when it holds others).
function shapes(literal) {
  const found = new Set();
  for (const item of literal.elements) {
    if (!ts.isObjectLiteralExpression(item)) return 0;
    if (item.properties.some(property => !property.name || !ts.isIdentifier(property.name))) return 0;
    found.add(item.properties.map(property => property.name.text).sort().join());
  }
  return found.size;
}

// The array literal an identifier is an element of: the element parameter of a callback of its
// methods, or the variable of a `for...of` over it. Undefined where something types the literal.
function literalOf(name, checker) {
  const declaration = checker.getSymbolAtLocation(name)?.valueDeclaration;
  let source;
  if (declaration && ts.isParameter(declaration) && !declaration.type && ts.isIdentifier(declaration.name)) {
    const callback = declaration.parent;
    let outer = callback;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const call = outer.parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== outer || !ts.isPropertyAccessExpression(call.expression)
        || ELEMENT.get(call.expression.name.text) !== callback.parameters.indexOf(declaration)) return undefined;
    source = call.expression.expression;
  } else if (declaration && ts.isVariableDeclaration(declaration) && ts.isForOfStatement(declaration.parent.parent)) {
    source = declaration.parent.parent.expression;
  }
  if (!source) return undefined;
  source = strip(source);
  if (ts.isIdentifier(source)) {
    const variable = checker.getSymbolAtLocation(source)?.valueDeclaration;
    if (!variable || !ts.isVariableDeclaration(variable) || variable.type || !variable.initializer
        || !(ts.getCombinedNodeFlags(variable) & ts.NodeFlags.Const)) return undefined;
    source = strip(variable.initializer);
  }
  return ts.isArrayLiteralExpression(source) ? source : undefined;
}
