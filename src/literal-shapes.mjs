// What src/literal-classes.mjs needs to know of an object literal to write it as a class: the
// keys a spread copies, a computed key's name, and the locals a class declared apart from its
// generic function has to be given.
import ts from 'typescript';

const K = ts.SyntaxKind;

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

const resolved = (checker, symbol) => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
const symbolOf = (checker, node) => resolved(checker, ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
  ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node));

const plainName = name => (ts.isIdentifier(name) || ts.isStringLiteral(name)) && ts.isIdentifierText(name.text, ts.ScriptTarget.Latest)
  && name.text !== '__proto__' ? name.text : undefined;

// The name of a property: written, or computed from a constant of one string (`[KEY]: 0`),
// whose evaluation does nothing.
export function propertyName(checker, property) {
  const name = property.name;
  if (!name) return undefined;
  if (!ts.isComputedPropertyName(name)) return plainName(name);
  const key = strip(name.expression);
  if (!ts.isIdentifier(key)) return undefined;
  const declaration = resolved(checker, checker.getSymbolAtLocation(key))?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
  // (A constant declared after the literal would not be there yet.)
  if (declaration.getSourceFile() === property.getSourceFile() && declaration.pos > property.pos) return undefined;
  const type = checker.getTypeAtLocation(key);
  return type.isStringLiteral() && ts.isIdentifierText(type.value, ts.ScriptTarget.Latest) && type.value !== '__proto__'
    ? type.value : undefined;
}

// The properties of `literal` in the order its object gets their keys. V8 (and so Node.js)
// copies a spread that comes first and then defines the accessors written after it, up to the
// next spread or computed name, after the other properties there.
export function definitionOrder(literal) {
  const properties = [...literal.properties];
  if (!properties.length || !ts.isSpreadAssignment(properties[0])) return properties;
  let end = 1;
  while (end < properties.length && !ts.isSpreadAssignment(properties[end])
      && !(properties[end].name && ts.isComputedPropertyName(properties[end].name))) end++;
  const segment = properties.slice(1, end);
  return [properties[0], ...segment.filter(property => !ts.isAccessor(property)), ...segment.filter(ts.isAccessor),
    ...properties.slice(end)];
}

// Whether something assigns `symbol`, other than its declaration.
function assigned(checker, files, symbol) {
  let found = false;
  for (const file of files) {
    (function visit(node) {
      if (found) return;
      if (ts.isIdentifier(node) && node.text === symbol.name && symbolOf(checker, node) === symbol) {
        let use = node;
        while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)
            || ts.isArrayLiteralExpression(use.parent) || ts.isSpreadElement(use.parent)) use = use.parent;
        const parent = use.parent;
        if (ts.isBinaryExpression(parent) && parent.left === use && ts.isAssignmentOperator(parent.operatorToken.kind)
            || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
              && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)
            || (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === use
            || ts.isShorthandPropertyAssignment(parent) && ts.isBinaryExpression(parent.parent.parent)
              && parent.parent.parent.left === parent.parent) found = true;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return found;
}

// The keys, in order, of the object a spread copies, when every value it can have was made by
// object literals with those keys in that order: `...base` of a constant, or of a parameter
// that every call gives such an object. (A record of an interface keeps the order, and the
// further properties, of the object given to it, which only its makers tell.)
export function spreadKeys(checker, files, source) {
  source = strip(source);
  if (!ts.isIdentifier(source)) return undefined;
  const symbol = symbolOf(checker, source);
  const declaration = symbol?.valueDeclaration;
  if (!declaration) return undefined;
  let keys;
  if (ts.isVariableDeclaration(declaration)) keys = constantKeys(checker, files, symbol);
  else if (ts.isParameter(declaration)) keys = parameterKeys(checker, files, symbol);
  if (!keys) return undefined;
  // The type's properties are those, all of them there.
  const type = checker.getTypeAtLocation(source);
  if (type.isUnion() || !(type.flags & ts.TypeFlags.Object) || type.symbol?.declarations?.some(ts.isClassLike)
      || checker.getIndexInfosOfType(type).length || type.getCallSignatures().length) return undefined;
  const properties = checker.getPropertiesOfType(type);
  if (properties.length !== keys.length || !properties.every(property => keys.includes(property.name)
      && !(property.flags & ts.SymbolFlags.Optional))) return undefined;
  return usedPlainly(checker, files, symbol, keys) ? keys : undefined;
}

// The keys of a literal of data properties, in their order.
function literalKeys(checker, node) {
  node = strip(node);
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const keys = [];
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return undefined;
    const name = propertyName(checker, property);
    // (Keys that are array indexes come first, whatever their place.)
    if (!name || keys.includes(name) || /^\d/u.test(name)) return undefined;
    keys.push(name);
  }
  return keys.length ? keys : undefined;
}

function constantKeys(checker, files, symbol) {
  const declaration = symbol.valueDeclaration;
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  if (!(declaration.parent.flags & ts.NodeFlags.Const) && assigned(checker, files, symbol)) return undefined;
  return literalKeys(checker, declaration.initializer);
}

// The function a parameter's calls name: a module's function declaration or constant arrow
// that is not exported.
function calledName(fn) {
  if (ts.isFunctionDeclaration(fn)) {
    return fn.name && ts.isSourceFile(fn.parent) && !fn.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)
      ? fn.name : undefined;
  }
  const declaration = fn.parent;
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(declaration)
    && ts.isIdentifier(declaration.name) && declaration.parent.flags & ts.NodeFlags.Const
    && ts.isSourceFile(declaration.parent.parent.parent)
    && !declaration.parent.parent.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? declaration.name : undefined;
}

function parameterKeys(checker, files, symbol) {
  const parameter = symbol.valueDeclaration;
  const fn = parameter.parent;
  if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.questionToken || parameter.dotDotDotToken
      || assigned(checker, files, symbol)) return undefined;
  const name = calledName(fn);
  if (!name) return undefined;
  const called = resolved(checker, checker.getSymbolAtLocation(name));
  const index = fn.parameters.indexOf(parameter);
  let keys;
  let fails = false;
  for (const file of files) {
    (function visit(node) {
      if (fails) return;
      // (An export list gives the function to the host.)
      if (ts.isIdentifier(node) && node !== name && node.text === name.text && symbolOf(checker, node) === called
          && !ts.isImportSpecifier(node.parent)) {
        const call = node.parent;
        const argument = ts.isCallExpression(call) && call.expression === node && !call.arguments.some(ts.isSpreadElement)
          && call.arguments[index];
        const value = argument && strip(argument);
        let given;
        if (value && ts.isIdentifier(value)) {
          const held = symbolOf(checker, value);
          if (held?.valueDeclaration && ts.isVariableDeclaration(held.valueDeclaration)) {
            const found = constantKeys(checker, files, held);
            if (found && usedPlainly(checker, files, held, found)) given = found;
          }
        } else if (value) given = literalKeys(checker, value);
        if (!given || keys && String(keys) !== String(given)) fails = true;
        else keys = given;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return fails ? undefined : keys;
}

// Whether no use of the object `symbol` holds could give it a further property.
function usedPlainly(checker, files, symbol, keys) {
  let plain = true;
  const narrow = type => !type || (type.isUnion() ? type.types : [type]).every(part => part.flags & ts.TypeFlags.Object
    ? checker.getPropertiesOfType(part).every(property => keys.includes(property.name)) && !checker.getIndexInfosOfType(part).length
    : !(part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)));
  for (const file of files) {
    (function visit(node) {
      if (!plain) return;
      if (ts.isIdentifier(node) && node.text === symbol.name && symbolOf(checker, node) === symbol
          && node !== symbol.valueDeclaration.name) {
        let use = node;
        while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
        // (A list written for `JSON.stringify` or the console is only read.)
        let listed = use;
        while (ts.isArrayLiteralExpression(listed.parent)) listed = listed.parent;
        if (listed !== use && ts.isCallExpression(listed.parent) && ts.isPropertyAccessExpression(listed.parent.expression)
            && ['JSON', 'console'].includes(listed.parent.expression.expression.getText())) return;
        const parent = use.parent;
        const read = ts.isPropertyAccessExpression(parent) && parent.expression === use
          || ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent) || ts.isTypeQueryNode(parent)
          || ts.isExportSpecifier(parent) || ts.isImportSpecifier(parent);
        if (!read) {
          const call = ts.isCallExpression(parent) && parent.arguments.includes(use) ? parent.expression : undefined;
          const owner = call && ts.isPropertyAccessExpression(call) && ts.isIdentifier(call.expression) ? call.expression.text : '';
          const reads = owner === 'console' || owner === 'JSON' || owner === 'Object' && ['keys', 'values', 'entries'].includes(call.name.text);
          // (`Object.assign` and `Reflect` take any object and add to it.)
          const context = !reads && checker.getContextualType(use);
          if (!reads && (owner === 'Object' || owner === 'Reflect' || !context || !narrow(context))) plain = false;
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return plain;
}

// The type parameters of the functions and classes around `literal` that `text` names,
// outermost first, with their declarations' text.
export function namedTypeParameters(literal, text) {
  const found = [];
  for (let node = literal.parent; node; node = node.parent) {
    const named = (node.typeParameters ?? []).filter(parameter =>
      new RegExp(`(?<![\\w$.])${parameter.name.text}(?![\\w$])`, 'u').test(text));
    found.unshift(...named.map(parameter => ({ name: parameter.name.text, text: parameter.getText(), declaration: parameter })));
  }
  return found;
}

// Whether only the literal's own code uses `declaration`, made once for each object: a field
// of the object then holds it as well, changes included.
function ownedBy(checker, files, literal, declaration, symbol) {
  // (A loop or function between them would make several objects of one local.)
  let block = declaration.parent;
  while (!ts.isFunctionLike(block) && !ts.isSourceFile(block)) block = block.parent;
  for (let node = literal.parent; node !== block; node = node.parent) {
    if (!node || ts.isFunctionLike(node) || ts.isIterationStatement(node, false)) return false;
  }
  let owned = true;
  for (const file of files) {
    (function visit(node) {
      if (!owned) return;
      if (ts.isIdentifier(node) && node.text === symbol.name && node !== declaration.name && symbolOf(checker, node) === symbol
          && !(node.getSourceFile() === literal.getSourceFile() && node.pos >= literal.pos && node.end <= literal.end)) {
        owned = false;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return owned;
}

// The locals around `literal` that the functions `bodies` of its class read, for a class
// declared outside the function that declares them: each is given to the constructor, which
// keeps it in a field, so only the literal may change it. Returns `undefined` when one is not so.
export function capturedLocals(checker, files, literal, bodies) {
  let top = literal;
  while (!ts.isSourceFile(top.parent)) top = top.parent;
  const file = literal.getSourceFile();
  const captures = new Map();
  let possible = true;
  for (const body of bodies) {
    (function visit(node, ownThis) {
      if (ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !((ts.isPropertyAssignment(node.parent) || ts.isMethodDeclaration(node.parent)) && node.parent.name === node)) {
        const symbol = symbolOf(checker, node);
        const declaration = symbol?.valueDeclaration;
        if (declaration && declaration.getSourceFile() === file && declaration.pos >= top.pos && declaration.end <= top.end
            && !(declaration.pos >= literal.pos && declaration.end <= literal.end)) {
          const fixed = (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)
              || ts.isBindingElement(declaration)) && ts.isIdentifier(declaration.name) && declaration.end <= literal.pos
            && (!assigned(checker, files, symbol) || ownedBy(checker, files, literal, declaration, symbol));
          if (!fixed || !ownThis) possible = false;
          else {
            if (!captures.has(symbol)) captures.set(symbol, { name: node.text, nodes: [] });
            captures.get(symbol).nodes.push(node);
          }
        }
      }
      // (In a `function` inside a member, `this` is another object.)
      const keeps = ownThis && !(ts.isFunctionExpression(node) && node !== body || ts.isFunctionDeclaration(node)
        || ts.isClassLike(node));
      ts.forEachChild(node, child => visit(child, keeps));
    })(body, true);
  }
  return possible ? [...captures.values()] : undefined;
}
