// Function values the lowering takes in another form, written that way first:
//
// - A method passed as a callback without its object (`xs.map(fmt.format)`, `xs.forEach(log.add)`,
//   `xs.map(parseFloat)`). JavaScript reads the method once and calls it with `this` undefined.
//   A method that does not use `this` (or a bound built-in such as `Intl.NumberFormat`'s
//   `format`) behaves the same when called through its object, so the reference becomes an arrow
//   function passing the arguments on (`(a) => fmt.format(a)`). A method that uses `this` would
//   throw a TypeError in Node.js, so it fails at conversion.
// - `f.name` and `f.length` of a function the program declares (`add.name`, `arrow.length`,
//   `obj.method.name`), which are constants.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written. An edit the
// rebuilt program does not accept is dropped, and the lowering reports the original form.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;

// Callers that call their callback with `this` undefined, and read it once (a built-in method
// with this name; `thisArg` is the position of an argument that would supply `this`).
const CALLERS = new Map([
  ['map', 1], ['forEach', 1], ['filter', 1], ['some', 1], ['every', 1], ['find', 1], ['findIndex', 1], ['findLast', 1],
  ['findLastIndex', 1], ['flatMap', 1], ['reduce', -1], ['reduceRight', -1], ['sort', -1], ['toSorted', -1],
  ['then', -1], ['catch', -1], ['finally', -1], ['replace', -1], ['replaceAll', -1], ['from', 2], ['fromAsync', 2],
  ['groupBy', -1],
]);
// Array callbacks the lowering takes as they are (see the callback lowering in transpile.mjs).
const ARRAY_NATIVE = new Set(['String', 'Number', 'Boolean', 'isNaN', 'isFinite']);
// Built-in namespaces and constructors whose static methods do not use `this`.
const STATIC = new Set(['Math', 'JSON', 'Number', 'Object', 'Array', 'String', 'Date', 'Reflect', 'BigInt', 'Symbol']);
// Built-in methods that are bound getters: they work without their object.
const BOUND = new Map([['NumberFormat', 'format'], ['DateTimeFormat', 'format'], ['Collator', 'compare']]);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

const isLibFile = file => file.isDeclarationFile;

export function rewriteMethodValues(program, entry, host, errorsOf, fail) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const assigned = assignedSymbols(files, checker);
  let edits = collect(files, checker, assigned, fail);
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  while (edits.size) {
    const next = rebuild(program, host, edits, evaluated);
    const errors = errorsOf(next);
    if (!errors.length) return next;
    // Drop the edits the errors fall in (or every edit of a file with an error outside them).
    let dropped = false;
    for (const error of errors) {
      const file = [...edits.keys()].find(item => error.file && sameFile(item.fileName, error.file.fileName));
      if (!file) continue;
      const list = edits.get(file);
      const hit = editAt(list, error.start);
      const keep = hit ? list.filter(edit => edit !== hit) : [];
      if (keep.length !== list.length) dropped = true;
      if (keep.length) edits.set(file, keep);
      else edits.delete(file);
    }
    if (!dropped) return undefined;
  }
  return undefined;
}

const sameFile = (a, b) => a.replace(/\\/gu, '/').toLowerCase() === b.replace(/\\/gu, '/').toLowerCase();

// The edit whose replacement text covers `position` of the edited text.
function editAt(list, position) {
  let shift = 0;
  for (const edit of [...list].sort((a, b) => a.start - b.start)) {
    const start = edit.start + shift;
    const end = start + edit.text.length;
    if (position !== undefined && position >= start && position <= end) return edit;
    shift += edit.text.length - (edit.end - edit.start);
  }
  return undefined;
}

// The symbols of names and properties some statement assigns (`x = ...`, `obj.m = ...`, `x++`).
function assignedSymbols(files, checker) {
  const symbols = new Set();
  const add = target => {
    target = strip(target);
    if (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) {
      const symbol = checker.getSymbolAtLocation(target);
      if (symbol) symbols.add(symbol);
    } else if (ts.isArrayLiteralExpression(target)) {
      for (const element of target.elements) add(ts.isSpreadElement(element) ? element.expression
        : ts.isBinaryExpression(element) && element.operatorToken.kind === K.EqualsToken ? element.left : element);
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        if (ts.isShorthandPropertyAssignment(property)) add(property.name);
        else if (ts.isPropertyAssignment(property)) {
          const value = property.initializer;
          add(ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken ? value.left : value);
        } else if (ts.isSpreadAssignment(property)) add(property.expression);
      }
    }
  };
  for (const file of files) (function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) add(node.left);
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) add(node.operand);
    else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) add(node.initializer);
    ts.forEachChild(node, visit);
  })(file);
  return symbols;
}

function collect(files, checker, assigned, fail) {
  const edits = new Map();
  const classes = [];
  for (const file of files) (function visit(node) {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) classes.push(node);
    ts.forEachChild(node, visit);
  })(file);
  // Whether a symbol is read other than for `name` or `length` (a local only read for those
  // would be unused once they are constants), found when first asked.
  let usedSymbols;
  const used = symbol => {
    if (!usedSymbols) {
      usedSymbols = new Set();
      for (const file of files) (function visit(node) {
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
            && !(ts.isPropertyAccessExpression(node.parent) && ['name', 'length'].includes(node.parent.name.text))
            && !((ts.isVariableDeclaration(node.parent) || ts.isFunctionDeclaration(node.parent)) && node.parent.name === node)) {
          const read = checker.getSymbolAtLocation(node);
          if (read) usedSymbols.add(read);
        }
        ts.forEachChild(node, visit);
      })(file);
    }
    return usedSymbols.has(symbol);
  };
  for (const file of files) {
    const list = [];
    let count = 0;
    const fresh = () => {
      let name;
      do name = `__tsr_arg${count++}`; while (file.identifiers?.has(name));
      return name;
    };
    const context = { file, checker, assigned, fail, fresh, list, classes, used };
    (function visit(node) {
      if (methodArgument(context, node) || functionProperty(context, node)) return;
      ts.forEachChild(node, visit);
    })(file);
    if (list.length) edits.set(file, list);
  }
  return edits;
}

const resolveAlias = (checker, symbol) => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

// A receiver that every read gives the same object: `this`, a class, namespace or function, an
// import, or a binding the program never assigns after its initializer.
function stableReceiver(context, node) {
  node = strip(node);
  if (node.kind === K.ThisKeyword) return true;
  if (literalIntl(context, node)) return true;
  if (!ts.isIdentifier(node)) return false;
  const symbol = context.checker.getSymbolAtLocation(node);
  if (!symbol || context.assigned.has(symbol)) return false;
  const target = resolveAlias(context.checker, symbol);
  if (!target || context.assigned.has(target)) return false;
  const declaration = target.valueDeclaration;
  if (!declaration) return false;
  if (isLibFile(declaration.getSourceFile())) return true;
  if (ts.isVariableDeclaration(declaration)) return Boolean(declaration.initializer) || Boolean(declaration.parent.flags & ts.NodeFlags.Const);
  return ts.isParameter(declaration) || ts.isClassDeclaration(declaration) || ts.isFunctionDeclaration(declaration)
    || ts.isModuleDeclaration(declaration) || ts.isEnumDeclaration(declaration) || ts.isSourceFile(declaration);
}

// `new Intl.Collator('de')` and other constructions of an Intl object with a bound method (see
// BOUND) from literals: making it again for each call is not observable.
function literalIntl(context, node) {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return false;
  const callee = strip(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || !BOUND.has(callee.name.text)) return false;
  const owner = strip(callee.expression);
  const symbol = ts.isIdentifier(owner) && owner.text === 'Intl' && context.checker.getSymbolAtLocation(owner);
  if (!symbol?.declarations?.length || !symbol.declarations.every(item => isLibFile(item.getSourceFile()))) return false;
  const literal = value => {
    value = strip(value);
    if (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value) || value.kind === K.TrueKeyword
      || value.kind === K.FalseKeyword) return true;
    if (ts.isIdentifier(value) && value.text === 'undefined') return true;
    if (ts.isArrayLiteralExpression(value)) return value.elements.every(literal);
    if (ts.isObjectLiteralExpression(value)) {
      return value.properties.every(property => ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)
        && literal(property.initializer));
    }
    return false;
  };
  return (node.arguments ?? []).every(literal);
}

// Whether a function body reads `this`, `super` or `arguments` (its own, not a nested function's).
function usesThis(declaration) {
  let found = false;
  const visit = node => {
    if (found) return;
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword
        || ts.isIdentifier(node) && node.text === 'arguments'
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      found = true;
      return;
    }
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)
        || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node)
        || ts.isClassDeclaration(node) || ts.isClassExpression(node)) return;
    ts.forEachChild(node, visit);
  };
  for (const parameter of declaration.parameters) visit(parameter);
  if (declaration.body) visit(declaration.body);
  return found;
}

// The call `node` is a callback argument of whose callee calls it with `this` undefined, or
// undefined.
function callbackCall(context, node) {
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  const call = use.parent;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call)) || !call.arguments?.includes(use)) return undefined;
  const callee = strip(call.expression);
  const signature = context.checker.getResolvedSignature(call);
  const declaration = signature?.declaration;
  if (!declaration) return undefined;
  const source = declaration.getSourceFile();
  if (!isLibFile(source)) return { call, array: false };
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(callee)) return undefined;
  const name = callee.name.text;
  if (!CALLERS.has(name)) return undefined;
  const thisArg = CALLERS.get(name);
  const index = call.arguments.indexOf(use);
  if (thisArg >= 0 && call.arguments.length > thisArg && index < thisArg) return undefined;
  const receiverType = context.checker.getTypeAtLocation(callee.expression);
  const array = context.checker.isArrayType?.(receiverType) || context.checker.isTupleType?.(receiverType)
    || /Array$/u.test(receiverType.getSymbol()?.name ?? '');
  return { call, array };
}

// The contextual signature's parameter count for the function value at `node`, or undefined when
// it is not one fixed list.
function contextualCount(context, node) {
  const contextual = context.checker.getContextualType(node);
  if (!contextual) return undefined;
  const type = context.checker.getNonNullableType(contextual);
  const signatures = type.getCallSignatures();
  if (signatures.length !== 1) return undefined;
  const parameters = signatures[0].getDeclaration?.()?.parameters;
  if (parameters?.some(parameter => parameter.dotDotDotToken)) return undefined;
  return signatures[0].parameters.length;
}

// Declared parameters of a function declaration, without a `this` parameter.
const ownParameters = declaration => declaration.parameters.filter(parameter => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));

// `recv.method` (or a built-in function name) as a callback argument.
function methodArgument(context, node) {
  const { checker, fail } = context;
  if (!ts.isPropertyAccessExpression(node) && !ts.isIdentifier(node)) return false;
  if (ts.isPropertyAccessExpression(node) && (node.questionDotToken || ts.isPrivateIdentifier(node.name))) return false;
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  if (!(ts.isCallExpression(use.parent) || ts.isNewExpression(use.parent)) || !use.parent.arguments?.includes(use)) return false;
  const symbol = resolveAlias(checker, checker.getSymbolAtLocation(node));
  const declarations = symbol?.declarations ?? [];
  if (!declarations.length) return false;
  const declared = declarations[0];
  const fromLib = isLibFile(declared.getSourceFile());
  if (ts.isIdentifier(node) && !fromLib) return false;
  const place = callbackCall(context, node);
  if (!place) return false;
  const label = node.getText(context.file);
  let parameters;
  if (ts.isIdentifier(node)) {
    // A global built-in function (`parseFloat`).
    if (!fromLib || !declarations.every(ts.isFunctionDeclaration)) return false;
    if (place.array && ARRAY_NATIVE.has(node.text)) return false;
    parameters = Math.max(...declarations.map(item => ownParameters(item).length));
    if (declarations.some(item => item.parameters.some(parameter => parameter.dotDotDotToken))) return false;
  } else {
    const receiver = strip(node.expression);
    const methods = declarations.filter(item => ts.isMethodDeclaration(item) || ts.isMethodSignature(item));
    const property = declarations.length === 1 && (ts.isPropertyAssignment(declared) || ts.isPropertyDeclaration(declared))
      && declared.initializer && strip(declared.initializer);
    if (property && !fromLib && (ts.isArrowFunction(property) || ts.isFunctionExpression(property))) {
      // A property holding a function: an arrow keeps the `this` it was made with.
      if (ts.isFunctionExpression(property) && usesThis(property)) {
        fail(node, `${label} is a function passed without its object, and it uses \`this\` (or \`arguments\`):`
          + ' JavaScript calls it with `this` undefined, so reading `this` throws a TypeError in Node.js;'
          + ` pass an arrow function that calls it on its object (\`(x) => ${label}(x)\`)`);
      }
      if (ownParameters(property).some(parameter => parameter.dotDotDotToken)) return false;
      if (ts.isPropertyDeclaration(declared) && overrides(context, declared).length) return false;
      parameters = ownParameters(property).length;
    } else if (methods.length !== declarations.length) return false;
    else if (fromLib) {
      const owner = declared.parent;
      const ownerName = owner && (ts.isInterfaceDeclaration(owner) || ts.isClassDeclaration(owner)) ? owner.name?.text : undefined;
      const receiverSymbol = ts.isIdentifier(receiver) ? resolveAlias(checker, checker.getSymbolAtLocation(receiver)) : undefined;
      const staticReceiver = receiverSymbol && isLibFile(receiverSymbol.declarations?.[0]?.getSourceFile() ?? context.file)
        && STATIC.has(receiver.text);
      if (staticReceiver) {
        if (place.array && (receiver.text === 'Math' || receiver.text === 'Number' && /^is/u.test(node.name.text))) return false;
      } else if (BOUND.get(ownerName) !== node.name.text) {
        fail(node, `${label} is a built-in method passed without its object: JavaScript calls it with \`this\` undefined,`
          + ' and most built-in methods then throw a TypeError; pass an arrow function that calls it on its object');
      }
      if (methods.some(item => item.parameters.some(parameter => parameter.dotDotDotToken))) return false;
      parameters = Math.max(...methods.map(item => ownParameters(item).length));
    } else {
      const implementation = methods.find(item => item.body) ?? methods[0];
      if (!implementation.body) return false;
      if (usesThis(implementation) || overrides(context, implementation).some(member => !member.parameters || usesThis(member))) {
        fail(node, `${label} is a method passed without its object, and it uses \`this\` (or \`super\` or \`arguments\`):`
          + ' JavaScript calls it with `this` undefined, so reading `this` throws a TypeError in Node.js;'
          + ` pass an arrow function that calls it on its object (\`(x) => ${label}(x)\`)`);
      }
      if (ownParameters(implementation).some(parameter => parameter.dotDotDotToken)) return false;
      // An override in a subclass may take other parameters.
      if (overrides(context, implementation).length) return false;
      parameters = ownParameters(implementation).length;
    }
    // The method is read once, where the callback is passed: its object must give the same one.
    if (!stableReceiver(context, receiver) || context.assigned.has(symbol)) return false;
  }
  const supplied = contextualCount(context, node);
  if (supplied === undefined) return false;
  const names = Array.from({ length: Math.min(parameters, supplied) }, () => context.fresh());
  context.list.push({ start: node.getStart(context.file), end: node.end,
    text: `(${names.join(', ')}) => ${label}(${names.join(', ')})` });
  return true;
}

// The function `node` refers to, with the name JavaScript gives it, if it is one the program
// declares and nothing replaces.
function knownFunction(context, node) {
  const { checker } = context;
  node = strip(node);
  const symbol = resolveAlias(checker, checker.getSymbolAtLocation(node));
  if (!symbol || context.assigned.has(symbol)) return undefined;
  const declarations = symbol.declarations ?? [];
  if (!declarations.length || declarations.some(item => isLibFile(item.getSourceFile()))) return undefined;
  if (ts.isIdentifier(node)) {
    const own = checker.getSymbolAtLocation(node);
    if (own && context.assigned.has(own)) return undefined;
    // A local only read for its `name` or `length` would be unused.
    const local = declarations[0].parent && !ts.isSourceFile(ts.isVariableDeclaration(declarations[0])
      ? declarations[0].parent.parent.parent : declarations[0].parent);
    if (local && !context.used(symbol)) return undefined;
    if (declarations.every(ts.isFunctionDeclaration)) {
      const implementation = declarations.find(item => item.body) ?? declarations[0];
      // An anonymous default export takes a name the bundler chooses.
      if (!implementation.name) return undefined;
      return { name: implementation.name.text, declaration: implementation };
    }
    const declaration = declarations[0];
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
        || !declaration.initializer) return undefined;
    // A use before the declaration could read it before it is initialized.
    if (node.getSourceFile() === declaration.getSourceFile() && node.pos < declaration.end) return undefined;
    const value = strip(declaration.initializer);
    if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return undefined;
    return { name: value.name?.text ?? declaration.name.text, declaration: value };
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !stableReceiver(context, node.expression)) return undefined;
  if (declarations.length !== 1 && !declarations.every(ts.isMethodDeclaration)) return undefined;
  const declaration = declarations.find(item => item.body) ?? declarations[0];
  let fn;
  if (ts.isMethodDeclaration(declaration)) fn = declaration;
  else if (ts.isPropertyAssignment(declaration) && ts.isObjectLiteralExpression(declaration.parent)) {
    const value = strip(declaration.initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) fn = value;
  }
  if (!fn || !declaration.name || !(ts.isIdentifier(declaration.name) || ts.isStringLiteral(declaration.name)
      || ts.isPrivateIdentifier(declaration.name))) return undefined;
  return { name: ts.isFunctionExpression(fn) && fn.name ? fn.name.text : declaration.name.text, declaration: fn };
}

// The methods of the same name in classes extending the class that declares `method`.
function overrides(context, method) {
  const owner = method.parent;
  if (!owner || !(ts.isClassDeclaration(owner) || ts.isClassExpression(owner)) || !method.name) return [];
  const { checker } = context;
  const key = method.name.getText();
  const isStatic = method.modifiers?.some(modifier => modifier.kind === K.StaticKeyword) ?? false;
  const ownerSymbol = owner.name ? checker.getSymbolAtLocation(owner.name) : owner.symbol;
  const derives = (cls, seen = new Set()) => {
    if (seen.has(cls)) return false;
    seen.add(cls);
    const clause = cls.heritageClauses?.find(item => item.token === K.ExtendsKeyword);
    const base = clause?.types[0]?.expression;
    if (!base) return false;
    const symbol = resolveAlias(checker, checker.getSymbolAtLocation(base));
    if (!symbol) return true; // A computed base (a mixin) may be anything.
    if (symbol === ownerSymbol) return true;
    const next = symbol.valueDeclaration;
    return Boolean(next && (ts.isClassDeclaration(next) || ts.isClassExpression(next)) && derives(next, seen));
  };
  const found = [];
  for (const cls of context.classes) {
    if (cls === owner || !derives(cls)) continue;
    for (const member of cls.members) {
      const memberStatic = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword) ?? false;
      if (member.name && member.name.getText() === key && memberStatic === isStatic) found.push(member);
    }
  }
  return found;
}

// JavaScript's `length`: the parameters before the first with a default or the rest parameter.
function functionLength(declaration) {
  let count = 0;
  for (const parameter of ownParameters(declaration)) {
    if (parameter.initializer || parameter.dotDotDotToken) break;
    count++;
  }
  return count;
}

// `f.name` or `f.length` of a function the program declares.
function functionProperty(context, node) {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !['name', 'length'].includes(node.name.text)) return false;
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  const parent = use.parent;
  if (ts.isBinaryExpression(parent) && parent.left === use && parent.operatorToken.kind >= K.FirstAssignment
      && parent.operatorToken.kind <= K.LastAssignment) return false;
  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && parent.operand === use) return false;
  if (ts.isDeleteExpression(parent)) return false;
  const fn = knownFunction(context, node.expression);
  if (!fn) return false;
  // An override in a subclass may take other parameters.
  if (node.name.text === 'length' && ts.isMethodDeclaration(fn.declaration) && overrides(context, fn.declaration).length) return false;
  const text = node.name.text === 'name' ? JSON.stringify(fn.name) : String(functionLength(fn.declaration));
  context.list.push({ start: node.getStart(context.file), end: node.end, text });
  return true;
}
