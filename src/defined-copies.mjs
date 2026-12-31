// Calls of a function that copies an object without the properties that are `undefined`, passed
// an object literal:
//
//   function defined<T extends object>(source: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
//     const result: Record<string, unknown> = {};
//     for (const key in source) if (source[key] !== undefined) result[key] = source[key];
//     return result as ...;
//   }
//   defined({ size, name: a?.name })
//
// Such a function works on objects of every type, so compiled as written it holds each value as a
// dynamic one, and a value that is shared with the rest of the program cannot become one. The
// literal says which properties there are, so the call is written as one of a function for them:
//
//   function defined0<A, B>(source: { size?: A | undefined; name?: B | undefined }): { size?: A; name?: B } {
//     return { ...(source.size !== undefined && { size: source.size }), ... };
//   }
//
// The function is known by its statements (`copiesDefined`), not by its name. Calls the edited
// program does not check with stay as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { mapPosition } from './js-emit.mjs';

const K = ts.SyntaxKind;

export function rewriteDefinedCopies(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const known = new Map();
  const calls = new Map();
  for (const file of files) {
    const found = callsOf(file, checker, known);
    if (found.length) calls.set(file, found);
  }
  while (calls.size) {
    const edits = new Map([...calls].map(([file, list]) => [file, editsOf(file, list)]));
    const evaluated = new Map(evaluatedTextsOf(program) ?? []);
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    const next = rebuild(program, host, edits, evaluated);
    const errors = errorsOf(next);
    if (!errors.length) return next;
    let dropped = false;
    for (const [file, list] of calls) {
      const places = errors.filter(error => error.file && error.file.fileName === next.getSourceFile(file.fileName)?.fileName)
        .map(error => mapPosition(applyEdits(file.text, edits.get(file)), error.start));
      const kept = list.filter(call => !places.some(at => at >= call.statement.getStart(file) && at <= call.statement.end));
      if (kept.length === list.length) continue;
      dropped = true;
      if (kept.length) calls.set(file, kept);
      else calls.delete(file);
    }
    if (!dropped) return undefined;
  }
  return undefined;
}

function callsOf(file, checker, known) {
  const found = [];
  (function visit(node) {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.typeArguments
        || node.arguments.length !== 1) return;
    const literal = bare(node.arguments[0]);
    const names = ts.isObjectLiteralExpression(literal) && namesOf(literal);
    if (!names || !names.length) return;
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (!symbol) return;
    if (!known.has(symbol)) known.set(symbol, copiesDefined(symbol, checker));
    if (!known.get(symbol)) return;
    let statement = node;
    while (statement.parent && !ts.isStatement(statement)) statement = statement.parent;
    found.push({ node, names, statement });
  })(file);
  return found;
}

// The names of a literal's properties, or undefined where it has others than plain ones, or names
// that are not listed in the order they are written in.
function namesOf(literal) {
  const names = [];
  for (const property of literal.properties) {
    if (!(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
        || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return undefined;
    const name = property.name.text;
    if (name === '__proto__' || String(Number(name)) === name || names.includes(name)) return undefined;
    names.push(name);
  }
  return names;
}

function editsOf(file, calls) {
  const edits = [], helpers = new Map();
  let count = 0;
  const fresh = () => {
    let name;
    do name = `__tsr_defined${count++}`; while (file.identifiers?.has(name));
    return name;
  };
  for (const { node, names } of calls) {
    const key = JSON.stringify(names);
    if (!helpers.has(key)) helpers.set(key, { name: fresh(), names });
    edits.push({ start: node.expression.getStart(file), end: node.expression.end, text: helpers.get(key).name });
  }
  const text = [...helpers.values()].map(({ name, names }) => {
    const quoted = names.map(name => /^[A-Za-z_$][\w$]*$/u.test(name) ? name : JSON.stringify(name));
    const read = index => quoted[index] === names[index] ? `source.${names[index]}` : `source[${quoted[index]}]`;
    return `\nfunction ${name}<${names.map((_, index) => `T${index} = never`).join(', ')}>(source: { ${
      quoted.map((name, index) => `${name}?: T${index} | undefined`).join('; ')} }): { ${
      quoted.map((name, index) => `${name}?: T${index}`).join('; ')} } { return { ${
      quoted.map((name, index) => `...(${read(index)} !== undefined && { ${name}: ${read(index)} })`).join(', ')} }; }`;
  });
  edits.push({ start: file.text.length, end: file.text.length, text: text.join('') + '\n' });
  return edits;
}

const bare = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
    || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const statementsOf = node => ts.isBlock(node) ? [...node.statements] : [node];

// Whether the function `symbol` gives a new object with its argument's own properties that are not
// `undefined`, in their order, and does nothing else.
function copiesDefined(symbol, checker) {
  const bodies = symbol.declarations?.filter(node => ts.isFunctionDeclaration(node) && node.body) ?? [];
  const variable = symbol.declarations?.length === 1 && ts.isVariableDeclaration(symbol.declarations[0])
    && ts.getCombinedNodeFlags(symbol.declarations[0]) & ts.NodeFlags.Const && symbol.declarations[0].initializer;
  const fn = bodies.length === 1 && symbol.declarations.every(ts.isFunctionDeclaration) ? bodies[0]
    : variable && (ts.isArrowFunction(variable) || ts.isFunctionExpression(variable)) ? variable : undefined;
  if (!fn || fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) || fn.parameters.length !== 1) return false;
  const [parameter] = fn.parameters;
  if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) return false;
  const symbolAt = node => ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
  const sources = new Set([symbolAt(parameter.name)]);
  const isSource = node => sources.has(symbolAt(bare(node)));
  const isUndefined = node => ts.isIdentifier(node) && node.text === 'undefined' || ts.isVoidExpression(node) && ts.isNumericLiteral(node.expression);
  const global = (node, name) => ts.isIdentifier(node) && node.text === name
    && (symbolAt(node)?.declarations ?? []).every(declaration => declaration.getSourceFile().isDeclarationFile);
  // `Object.<name>(source)`
  const listed = (node, name) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name
    && global(node.expression.expression, 'Object') && node.arguments.length === 1 && isSource(node.arguments[0]);
  // `value !== undefined`, or with `equal` `value === undefined`
  const tests = (node, isValue, equal = false) => {
    node = bare(node);
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== (equal ? K.EqualsEqualsEqualsToken : K.ExclamationEqualsEqualsToken)) return false;
    return isValue(bare(node.left)) && isUndefined(bare(node.right)) || isUndefined(bare(node.left)) && isValue(bare(node.right));
  };

  const statements = ts.isBlock(fn.body) ? [...fn.body.statements] : [];
  const last = ts.isBlock(fn.body) ? statements.pop() : undefined;
  const given = ts.isBlock(fn.body) ? last && ts.isReturnStatement(last) && last.expression && bare(last.expression) : bare(fn.body);
  if (!given) return false;
  let result;
  while (statements.length && ts.isVariableStatement(statements[0])) {
    const list = statements.shift().declarationList;
    if (!(list.flags & ts.NodeFlags.Const)) return false;
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return false;
      const value = bare(declaration.initializer);
      if (isSource(value)) sources.add(symbolAt(declaration.name));
      else if (!result && ts.isObjectLiteralExpression(value) && !value.properties.length) result = symbolAt(declaration.name);
      else return false;
    }
  }
  // `Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined))`
  if (!result) {
    if (statements.length || !ts.isCallExpression(given) || !ts.isPropertyAccessExpression(given.expression) || given.expression.name.text !== 'fromEntries'
        || !global(given.expression.expression, 'Object') || given.arguments.length !== 1) return false;
    const filter = bare(given.arguments[0]);
    if (!ts.isCallExpression(filter) || !ts.isPropertyAccessExpression(filter.expression) || filter.expression.name.text !== 'filter'
        || filter.arguments.length !== 1 || !listed(bare(filter.expression.expression), 'entries')) return false;
    const test = bare(filter.arguments[0]);
    if (!ts.isArrowFunction(test) || test.modifiers || test.parameters.length !== 1 || ts.isBlock(test.body)) return false;
    const { name } = test.parameters[0];
    const value = ts.isArrayBindingPattern(name) && name.elements.length === 2 && ts.isBindingElement(name.elements[1])
      && !name.elements[1].initializer && !name.elements[1].dotDotDotToken && symbolAt(name.elements[1].name);
    return Boolean(value) && tests(test.body, node => symbolAt(node) === value);
  }
  if (symbolAt(given) !== result || statements.length !== 1) return false;
  const [loop] = statements;
  if (!(ts.isForInStatement(loop) || ts.isForOfStatement(loop) && !loop.awaitModifier) || !ts.isVariableDeclarationList(loop.initializer)
      || !(loop.initializer.flags & ts.NodeFlags.Const)) return false;
  const { name } = loop.initializer.declarations[0];
  const over = bare(loop.expression);
  let key;
  const values = new Set();
  if (ts.isIdentifier(name)) {
    if (!(ts.isForInStatement(loop) ? isSource(over) : listed(over, 'keys'))) return false;
    key = symbolAt(name);
  } else {
    if (!ts.isForOfStatement(loop) || !listed(over, 'entries') || !ts.isArrayBindingPattern(name) || name.elements.length !== 2
        || name.elements.some(element => !ts.isBindingElement(element) || element.initializer || element.dotDotDotToken || !ts.isIdentifier(element.name))) return false;
    key = symbolAt(name.elements[0].name);
    values.add(symbolAt(name.elements[1].name));
  }
  const isKey = node => symbolAt(bare(node)) === key;
  const isValue = node => {
    node = bare(node);
    return values.has(symbolAt(node)) || ts.isElementAccessExpression(node) && !node.questionDotToken && isSource(node.expression) && isKey(node.argumentExpression);
  };
  // `Object.hasOwn(source, key)`, `Object.prototype.hasOwnProperty.call(source, key)`, `source.hasOwnProperty(key)`
  const owns = node => {
    node = bare(node);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
    const { expression: callee, arguments: args } = node;
    const text = callee.getText().replace(/\s/gu, '');
    if (args.length === 2) return (text === 'Object.hasOwn' || text === 'Object.prototype.hasOwnProperty.call') && isSource(args[0]) && isKey(args[1]);
    return false;
  };
  const writes = list => {
    if (list.length !== 1 || !ts.isExpressionStatement(list[0]) || !ts.isBinaryExpression(list[0].expression)) return false;
    const { left, operatorToken, right } = list[0].expression;
    return operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(left) && symbolAt(bare(left.expression)) === result
      && isKey(left.argumentExpression) && isValue(right);
  };
  // The statements left once a property is known to be there.
  const body = (list, tested) => {
    const [first, ...rest] = list;
    if (!first) return false;
    if (ts.isVariableStatement(first)) {
      const [declaration, more] = first.declarationList.declarations;
      if (more || !(first.declarationList.flags & ts.NodeFlags.Const) || !declaration.initializer || !isValue(declaration.initializer)
          || !ts.isIdentifier(declaration.name)) return false;
      values.add(symbolAt(declaration.name));
      return body(rest, tested);
    }
    if (ts.isIfStatement(first) && !first.elseStatement) {
      const inner = statementsOf(first.thenStatement);
      if (tests(first.expression, isValue, true) && inner.length === 1 && ts.isContinueStatement(inner[0]) && !inner[0].label) return body(rest, true);
      if (rest.length) return false;
      if (owns(first.expression)) return body(inner, tested);
      const test = bare(first.expression);
      if (ts.isBinaryExpression(test) && test.operatorToken.kind === K.AmpersandAmpersandToken) {
        return owns(test.left) && tests(test.right, isValue) && body(inner, true);
      }
      return tests(test, isValue) && body(inner, true);
    }
    return tested && writes(list);
  };
  return body(statementsOf(loop.statement), false);
}
