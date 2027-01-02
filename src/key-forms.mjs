// Calls of a program's own `pick` and `omit` with the keys written in the call, as what they make
// (see src/everyday-forms.mjs). TypeScript types them over `keyof T`, for which a compiled record,
// whose fields are fixed, has no loop:
//
//   pick(user, ['id', 'name'])              { id: user.id, name: user.name }
//   omit(user, 'password')                  omit_password(user), a function that leaves it out
//   const { [key]: gone, ...rest } = user   const { password: gone, ...rest } = user, of a constant key
import ts from 'typescript';

const K = ts.SyntaxKind;
const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const isName = value => /^[A-Za-z_$][\w$]*$/u.test(value) && value !== '__proto__';
const isEmptyObject = node => ts.isObjectLiteralExpression(strip(node)) && !strip(node).properties.length;
const only = node => ts.isBlock(node) ? node.statements.length === 1 ? node.statements[0] : undefined : node;
const expressionOf = node => node && ts.isExpressionStatement(node) ? strip(node.expression) : undefined;

// What a function of an object and keys of it does: `{ makes: 'pick' | 'omit', present }`, where
// `present` tells that it asks whether the object has each key first.
function keyFunction(declaration) {
  const [object, keys] = declaration.parameters;
  if (declaration.parameters.length !== 2 || object.dotDotDotToken || !declaration.body || declaration.asteriskToken
      || declaration.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)
      || ![object, keys].every(parameter => ts.isIdentifier(parameter.name) && !parameter.initializer && !parameter.questionToken)) return undefined;
  const is = (node, name) => ts.isIdentifier(strip(node)) && strip(node).text === name;
  const from = object.name.text, list = keys.name.text;
  if (from === list) return undefined;
  const reads = (node, holder, key) => ts.isElementAccessExpression(strip(node)) && !strip(node).questionDotToken
    && is(strip(node).expression, holder) && is(strip(node).argumentExpression, key);
  // `made[key] = from[key]`, and whether only `if (key in from)`.
  const copies = (statement, made, key) => {
    let present = false;
    statement = only(statement);
    if (statement && ts.isIfStatement(statement) && !statement.elseStatement) {
      const test = strip(statement.expression);
      if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== K.InKeyword || !is(test.left, key) || !is(test.right, from)) return undefined;
      present = true;
      statement = only(statement.thenStatement);
    }
    const set = expressionOf(statement);
    return set && ts.isBinaryExpression(set) && set.operatorToken.kind === K.EqualsToken && reads(set.left, made, key) && reads(set.right, from, key)
      ? { makes: 'pick', present } : undefined;
  };
  const distinct = names => new Set(names).size === names.length;
  const statements = ts.isBlock(declaration.body) ? declaration.body.statements : undefined;
  const result = !statements ? declaration.body : statements.length === 1 && ts.isReturnStatement(statements[0]) ? statements[0].expression : undefined;
  if (result) return madeBy(strip(result));
  if (!statements || !ts.isVariableStatement(statements[0]) || statements[0].declarationList.declarations.length !== 1) return undefined;
  const { name, initializer } = statements[0].declarationList.declarations[0];
  const last = statements.at(-1);
  if (!initializer || !ts.isReturnStatement(last) || !last.expression) return undefined;
  if (statements.length === 2) {
    // `const { [key]: _, ...rest } = from; return rest;`
    if (keys.dotDotDotToken || !ts.isObjectBindingPattern(name) || name.elements.length !== 2 || !is(initializer, from)) return undefined;
    const [gone, rest] = name.elements;
    return gone.propertyName && ts.isComputedPropertyName(gone.propertyName) && is(gone.propertyName.expression, list) && ts.isIdentifier(gone.name)
      && !gone.initializer && rest.dotDotDotToken && ts.isIdentifier(rest.name) && is(last.expression, rest.name.text) && distinct([from, list, gone.name.text, rest.name.text])
      ? { makes: 'omit' } : undefined;
  }
  const loop = statements[1];
  if (statements.length !== 3 || !ts.isIdentifier(name) || !is(last.expression, name.text) || !ts.isForOfStatement(loop) || loop.awaitModifier
      || !is(loop.expression, list) || !ts.isVariableDeclarationList(loop.initializer) || !ts.isIdentifier(loop.initializer.declarations[0].name)) return undefined;
  const key = loop.initializer.declarations[0].name.text;
  if (!distinct([from, list, name.text, key])) return undefined;
  if (isEmptyObject(initializer)) return copies(loop.statement, name.text, key);
  // `const made = { ...from }; for (const key of list) delete made[key]; return made;`
  const copy = strip(initializer), removed = expressionOf(only(loop.statement));
  return ts.isObjectLiteralExpression(copy) && copy.properties.length === 1 && ts.isSpreadAssignment(copy.properties[0]) && is(copy.properties[0].expression, from)
    && removed && ts.isDeleteExpression(removed) && reads(removed.expression, name.text, key) ? { makes: 'omit' } : undefined;

  function madeBy(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
    const method = node.expression.name.text, [callback] = node.arguments;
    // `Object.fromEntries(list.map(key => [key, from[key]]))`
    if (method === 'fromEntries' && is(node.expression.expression, 'Object') && node.arguments.length === 1) {
      const pairs = strip(callback);
      if (!ts.isCallExpression(pairs) || !ts.isPropertyAccessExpression(pairs.expression) || pairs.expression.name.text !== 'map'
          || !is(pairs.expression.expression, list) || pairs.arguments.length !== 1) return undefined;
      const [each] = pairs.arguments;
      if (!ts.isArrowFunction(each) || each.parameters.length !== 1 || !ts.isIdentifier(each.parameters[0].name) || ts.isBlock(each.body)) return undefined;
      const key = each.parameters[0].name.text, pair = strip(each.body);
      return distinct([from, list, key]) && ts.isArrayLiteralExpression(pair) && pair.elements.length === 2 && is(pair.elements[0], key) && reads(pair.elements[1], from, key)
        ? { makes: 'pick' } : undefined;
    }
    // `list.reduce((made, key) => { made[key] = from[key]; return made; }, {})`
    if (method !== 'reduce' || !is(node.expression.expression, list) || node.arguments.length !== 2 || !isEmptyObject(node.arguments[1])
        || !ts.isArrowFunction(callback) || callback.parameters.length !== 2 || !callback.parameters.every(parameter => ts.isIdentifier(parameter.name))) return undefined;
    const [made, key] = callback.parameters.map(parameter => parameter.name.text);
    if (!distinct([from, list, made, key])) return undefined;
    if (ts.isBlock(callback.body)) {
      const [step, back] = callback.body.statements;
      return callback.body.statements.length === 2 && ts.isReturnStatement(back) && back.expression && is(back.expression, made) ? copies(step, made, key) : undefined;
    }
    const literal = strip(callback.body);
    return ts.isObjectLiteralExpression(literal) && literal.properties.length === 2 && ts.isSpreadAssignment(literal.properties[0]) && is(literal.properties[0].expression, made)
      && ts.isPropertyAssignment(literal.properties[1]) && ts.isComputedPropertyName(literal.properties[1].name) && is(literal.properties[1].name.expression, key)
      && reads(literal.properties[1].initializer, from, key) ? { makes: 'pick' } : undefined;
  }
}

// The keys a call writes: `['a', 'b']`, `'a', 'b'` for a rest parameter, or `'a'`.
function writtenKeys(call, parameter) {
  const given = call.arguments.slice(1).map(strip);
  const keys = parameter.dotDotDotToken || given.length === 1 && ts.isStringLiteralLike(given[0]) ? given
    : given.length === 1 && ts.isArrayLiteralExpression(given[0]) ? given[0].elements.map(strip) : [];
  const names = keys.map(key => ts.isStringLiteralLike(key) ? key.text : undefined);
  return names.length && names.every(name => name !== undefined && isName(name)) && new Set(names).size === names.length ? names : undefined;
}

// A name or a path of names, which may be read more than once.
function isPath(node, checker) {
  node = strip(node);
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !isPath(node.expression, checker)) return false;
  return Boolean(checker.getSymbolAtLocation(node.name)?.declarations?.every(at => ts.isPropertySignature(at) || ts.isPropertyAssignment(at) || ts.isPropertyDeclaration(at)));
}

export function writtenKeyCalls(node, list, context) {
  const { checker } = context;
  if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isIdentifier(node.expression) || node.arguments.length < 2 || node.arguments.some(ts.isSpreadElement)) return;
  let symbol = checker.getSymbolAtLocation(node.expression);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const at = symbol?.declarations?.length === 1 ? symbol.valueDeclaration : undefined;
  const declaration = at && ts.isVariableDeclaration(at) && at.parent.flags & ts.NodeFlags.Const && at.initializer ? strip(at.initializer) : at;
  if (!declaration || !(ts.isFunctionDeclaration(declaration) || ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) || !declaration.typeParameters?.length) return;
  const made = keyFunction(declaration);
  const names = made && writtenKeys(node, declaration.parameters[1]);
  if (!names) return;
  const object = node.arguments[0], type = checker.getTypeAtLocation(object);
  // (Of objects with these properties, whose type is known here.)
  if (!(type.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(type).length) return;
  const properties = names.map(name => checker.getPropertyOfType(type, name));
  if (properties.some(property => !property || made.present && property.flags & ts.SymbolFlags.Optional)) return;
  const given = ts.isIdentifier(strip(object)) || isPath(object, checker);
  const text = object.getText(), start = node.getStart(), end = node.end;
  if (made.makes === 'pick' && given) {
    list.push({ start, end, text: `({ ${names.map(name => `${name}: ${ts.isAsExpression(object) ? `(${text})` : text}.${name}`).join(', ')} })` });
    return;
  }
  const typed = checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType);
  if (made.makes === 'pick') {
    list.push({ start, end, text: `((from: ${typed}) => ({ ${names.map(name => `${name}: from.${name}`).join(', ')} }))(${text})` });
    return;
  }
  // A function of its own, at the end of the module.
  const file = node.getSourceFile();
  const body = `(from: ${typed}) { const { ${names.map((name, index) => `${name}: _${index}`).join(', ')}, ...rest } = from; return rest; }\n`;
  const base = [node.expression.text, ...names].join('_');
  context.added ??= new Map();
  const added = context.added.get(file) ?? new Map();
  context.added.set(file, added);
  for (let count = 1; ; count++) {
    const name = count === 1 ? base : `${base}_${count}`;
    if (added.has(name) ? added.get(name) !== body : new RegExp(`\\b${name.replaceAll('$', '\\$')}\\b`, 'u').test(file.text)) continue;
    if (!added.has(name)) list.push({ start: file.end, end: file.end, text: `\nfunction ${name}${body}` });
    added.set(name, body);
    list.push({ start, end, text: `${name}(${text})` });
    return;
  }
}

// `const { [key]: gone, ...rest } = user;`, where `key` is a name of one string.
export function constantBindings(node, list, { checker }) {
  if (!ts.isBindingElement(node) || !node.propertyName || !ts.isComputedPropertyName(node.propertyName)) return;
  const key = strip(node.propertyName.expression);
  if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return;
  const type = checker.getTypeAtLocation(key);
  if (!type.isStringLiteral() || !isName(type.value)) return;
  // (What a module chosen at run time exports is read by the keys written there.)
  const holder = node.parent.parent, source = ts.isVariableDeclaration(holder) && holder.initializer && strip(holder.initializer);
  if (source && ts.isAwaitExpression(source) && ts.isCallExpression(strip(source.expression)) && strip(source.expression).expression.kind === ts.SyntaxKind.ImportKeyword) return;
  list.push({ start: node.propertyName.getStart(), end: node.propertyName.end, text: type.value });
}
