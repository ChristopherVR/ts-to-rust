// Function values the lowering takes in another form, written that way first:
//
// - A method passed as a callback without its object (`xs.map(fmt.format)`, `xs.forEach(log.add)`,
//   `xs.map(parseFloat)`). JavaScript reads the method once and calls it with `this` undefined.
//   A method that does not use `this` (or a bound built-in such as `Intl.NumberFormat`'s
//   `format`) behaves the same when called through its object, so the reference becomes an arrow
//   function passing the arguments on (`(a) => fmt.format(a)`). A class's method whose first step
//   reads a property of `this`, and a built-in method that checks its `this` first, throw a
//   TypeError when called: the reference becomes an arrow function throwing it. Other methods
//   that use `this` fail at conversion.
// - A function of the program passed by name to then, catch or finally (`p.then(show)`), which
//   becomes an arrow function calling it (`(a) => show(a)`).
// - A function expression called where it is written (`(async () => { ... })()`), which becomes a
//   const declared before its statement and called by name.
// - `f.name` and `f.length` of a function the program declares (`add.name`, `arrow.length`,
//   `obj.method.name`), which are constants.
// - `String(f)` of such a function: its source text as Node.js runs the TypeScript file, with
//   the TypeScript syntax blanked out by Node.js's own type stripping.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written. An edit the
// rebuilt program does not accept is dropped, and the lowering reports the original form.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { boundMethod } from './bound-methods.mjs';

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

// Rebuilt programs in which a method passed to a function of the program became an arrow
// function: each such value is a new function, where JavaScript passes the method itself, so
// comparing function values in them would not be exact.
export const remadeMethodValues = new WeakSet();

export function rewriteMethodValues(program, entry, host, errorsOf, fail, names = new Map()) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const assigned = assignedSymbols(files, checker);
  let edits = collect(files, checker, assigned, fail, names);
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  while (edits.size) {
    const next = rebuild(program, host, edits, evaluated);
    const errors = errorsOf(next);
    if (!errors.length) {
      if ([...edits.values()].some(list => list.some(edit => edit.remade))) remadeMethodValues.add(next);
      return next;
    }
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
  // Names some statement assigns other than an anonymous function (`f = () => 1` names it `f`).
  const other = new Set();
  const add = (target, anonymous = false) => {
    target = strip(target);
    if (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) {
      const symbol = checker.getSymbolAtLocation(target);
      if (symbol) symbols.add(symbol);
      if (symbol && !(anonymous && ts.isIdentifier(target))) other.add(symbol);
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
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) {
      add(node.left, node.operatorToken.kind === K.EqualsToken && anonymousFunction(node.right));
    }
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) add(node.operand);
    else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) add(node.initializer);
    ts.forEachChild(node, visit);
  })(file);
  symbols.other = other;
  return symbols;
}

// An anonymous function definition, which an assignment to a name or a binding names after it.
function anonymousFunction(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && !node.name;
}

function collect(files, checker, assigned, fail, names) {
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
            && !stringConversion(checker, node)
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
    const fresh = (prefix = '__tsr_arg') => {
      let name;
      do name = `${prefix}${count++}`; while (file.identifiers?.has(name));
      return name;
    };
    const context = { file, checker, assigned, fail, fresh, list, classes, used, usesThis, names };
    context.stable = node => stableReceiver(context, node);
    context.overridden = member => overrides(context, member).length > 0;
    const calls = [];
    (function visit(node) {
      if (methodArgument(context, node) || functionProperty(context, node) || functionText(context, node)
          || adaptedFunction(context, node) || boundMethod(context, node)) return;
      const call = immediateCall(node);
      if (call) calls.push(call);
      ts.forEachChild(node, visit);
    })(file);
    for (const call of calls.sort((a, b) => a.end - b.end)) nameImmediateCall(context, call);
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
  if (!isLibFile(source)) return { call, array: false, lib: false };
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(callee)) return undefined;
  const name = callee.name.text;
  if (!CALLERS.has(name)) return undefined;
  const thisArg = CALLERS.get(name);
  const index = call.arguments.indexOf(use);
  if (thisArg >= 0 && call.arguments.length > thisArg && index < thisArg) return undefined;
  const receiverType = context.checker.getTypeAtLocation(callee.expression);
  const array = context.checker.isArrayType?.(receiverType) || context.checker.isTupleType?.(receiverType)
    || /Array$/u.test(receiverType.getSymbol()?.name ?? '');
  return { call, array, lib: true };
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

// Whether `node` reads a property initialized with an arrow function whose parameter and result
// types are those of the function type expected of it.
function passedAsIs(checker, node) {
  const declaration = checker.getSymbolAtLocation(node.name)?.valueDeclaration;
  const value = declaration && ts.isPropertyDeclaration(declaration) && declaration.initializer;
  const expected = checker.getContextualType(node);
  if (!value || !ts.isArrowFunction(value) || !expected) return false;
  const [own, ...others] = checker.getTypeAtLocation(node).getCallSignatures();
  const [wanted, ...more] = checker.getNonNullableType(expected).getCallSignatures();
  if (!own || !wanted || others.length || more.length || own.parameters.length !== wanted.parameters.length) return false;
  const text = type => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
  const parameter = item => text(checker.getTypeOfSymbolAtLocation(item, node));
  return text(own.getReturnType()) === text(wanted.getReturnType())
    && own.parameters.every((item, index) => parameter(item) === parameter(wanted.parameters[index]));
}

// The method `name` as written in the literal of `const object = ...`, where the literal's
// methods using `this` were made closures over their object (src/object-methods.mjs): the
// object's type then only declares the others.
function heldMethod(context, receiver, name) {
  const symbol = ts.isIdentifier(receiver) && context.checker.getSymbolAtLocation(receiver);
  const declaration = symbol?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
  const call = declaration.initializer && strip(declaration.initializer);
  if (!call || !ts.isCallExpression(call) || call.arguments.length) return undefined;
  const made = strip(call.expression);
  const first = ts.isArrowFunction(made) && ts.isBlock(made.body) && made.body.statements[0];
  const held = first && ts.isVariableStatement(first) && first.declarationList.declarations[0];
  if (!held || !ts.isIdentifier(held.name) || !held.name.text.startsWith('__tsrSelf')) return undefined;
  const literal = held.initializer && strip(held.initializer);
  if (!literal || !ts.isObjectLiteralExpression(literal)) return undefined;
  return literal.properties.find(property => ts.isMethodDeclaration(property) && property.name.getText(context.file) === name);
}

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
  if (ts.isIdentifier(node) && !fromLib) return promiseCallback(context, node, symbol, declarations);
  const place = callbackCall(context, node);
  if (!place) return false;
  const label = node.getText(context.file);
  let parameters;
  let once;
  let consoleMethod = false;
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
        if (ts.isPropertyDeclaration(declared) && throwingReference(context, node, place, declared, property, symbol)) return true;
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
      // Node.js binds the console's methods: the callback takes what the caller passes.
      consoleMethod = ownerName === 'Console' && receiverSymbol !== undefined && receiver.text === 'console'
        && isLibFile(receiverSymbol.declarations?.[0]?.getSourceFile() ?? context.file);
      if (consoleMethod) {
        parameters = Infinity;
      } else if (staticReceiver) {
        if (place.array && (receiver.text === 'Math' || receiver.text === 'Number' && /^is/u.test(node.name.text))) return false;
      } else if (BOUND.get(ownerName) !== node.name.text) {
        const message = place.lib && builtinMessage(ownerName, node.name.text);
        if (message && stableReceiver(context, receiver) && !context.assigned.has(symbol)) {
          const type = checker.getTypeAtLocation(node);
          const signatures = type.getCallSignatures();
          if (signatures.length === 1) {
            pushThrow(context, node, checker.getReturnTypeOfSignature(signatures[0]), message);
            return true;
          }
        }
        fail(node, `${label} is a built-in method passed without its object: JavaScript calls it with \`this\` undefined,`
          + ' and most built-in methods then throw a TypeError; pass an arrow function that calls it on its object');
      }
      if (!consoleMethod) {
        if (methods.some(item => item.parameters.some(parameter => parameter.dotDotDotToken))) return false;
        parameters = Math.max(...methods.map(item => ownParameters(item).length));
      }
    } else {
      const implementation = methods.find(item => item.body) ?? heldMethod(context, receiver, node.name.text) ?? methods[0];
      if (!implementation.body) return false;
      if (usesThis(implementation) || overrides(context, implementation).some(member => !member.parameters || usesThis(member))) {
        if (throwingReference(context, node, place, implementation, implementation, symbol)) return true;
        fail(node, `${label} is a method passed without its object, and it uses \`this\` (or \`super\` or \`arguments\`):`
          + ' JavaScript calls it with `this` undefined, so reading `this` throws a TypeError in Node.js;'
          + ` pass an arrow function that calls it on its object (\`(x) => ${label}(x)\`)`);
      }
      if (ownParameters(implementation).some(parameter => parameter.dotDotDotToken)) return false;
      // An override in a subclass may take other parameters.
      if (overrides(context, implementation).length) return false;
      parameters = ownParameters(implementation).length;
    }
    // The method is read once, where the callback is passed: its object must give the same one,
    // or is evaluated there once (`report(new Intl.Collator(locale).compare)`).
    if (context.assigned.has(symbol)) return false;
    if (!stableReceiver(context, receiver)) once = receiver;
  }
  const supplied = contextualCount(context, node);
  if (supplied === undefined) return false;
  // A field's arrow function of the very type a function of the program takes is passed as it
  // is, the same function each time (so `off(handler)` finds the one `on(handler)` kept).
  if (ts.isPropertyAccessExpression(node) && !place.lib && !once && passedAsIs(checker, node)) return false;
  const names = Array.from({ length: Math.min(parameters, supplied) }, () => context.fresh());
  if (once) {
    // A function declared at the end of the module takes the object and makes the arrow function.
    const typeText = type => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
    const receiverType = checker.getTypeAtLocation(once);
    // The function type the argument takes (a built-in method may be overloaded).
    const methodType = checker.getNonNullableType(checker.getContextualType(node));
    const local = type => (type.getSymbol()?.declarations ?? []).some(item => {
      for (let parent = item.parent; parent; parent = parent.parent) if (ts.isFunctionLike(parent)) return true;
      return false;
    });
    const texts = [typeText(receiverType), typeText(methodType)];
    if (local(receiverType) || texts.some(text => /\bimport\(|\bany\b/u.test(text))) return false;
    const bind = context.fresh('__tsr_bind');
    context.list.push({ start: node.getStart(context.file), end: node.end, text: `${bind}(${once.getText(context.file)})`,
      remade: !place.lib });
    context.list.push({ start: context.file.end, end: context.file.end,
      text: `\nfunction ${bind}(object: ${texts[0]}): ${texts[1]} { return (${names.join(', ')}) => object.${node.name.text}(${names.join(', ')}); }\n` });
    return true;
  }
  context.list.push({ start: node.getStart(context.file), end: node.end,
    text: `(${names.join(', ')}) => ${label}(${names.join(', ')})`, remade: !place.lib });
  return true;
}

// A generic function, or one with a rest parameter, used as a value of a function type that
// fixes its parameters (`xs.map(identity)`, `apply(sum)` for `(a: number, b: number) => number`):
// the lowering compiles a generic function for the argument types of a call, and gathers a rest
// parameter's arguments at a call, so the value becomes an arrow function calling it. JavaScript
// passes it every argument the caller supplies: the type fixes their number, or the parameters
// it may leave out are ones the function can leave out too.
function adaptedFunction(context, node) {
  const { checker } = context;
  if (!ts.isIdentifier(node)) return false;
  const parent = node.parent;
  const argument = (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node);
  const value = argument || ts.isVariableDeclaration(parent) && parent.initializer === node
    || ts.isPropertyAssignment(parent) && parent.initializer === node
    || ts.isArrayLiteralExpression(parent) || ts.isReturnStatement(parent)
    || ts.isArrowFunction(parent) && parent.body === node
    || ts.isBinaryExpression(parent) && parent.right === node && parent.operatorToken.kind === K.EqualsToken;
  if (!value) return false;
  const symbol = resolveAlias(checker, checker.getSymbolAtLocation(node));
  const declarations = symbol?.declarations ?? [];
  if (!declarations.length || context.assigned.has(symbol) || !declarations.every(ts.isFunctionDeclaration)
      || declarations.some(item => isLibFile(item.getSourceFile()))) return false;
  const fn = declarations.find(item => item.body);
  if (!fn || fn.asteriskToken || usesThis(fn)) return false;
  const rest = ownParameters(fn).some(parameter => parameter.dotDotDotToken);
  if (!fn.typeParameters?.length && !rest) return false;
  const contextual = checker.getContextualType(node);
  const signatures = contextual && checker.getNonNullableType(contextual).getCallSignatures();
  if (signatures?.length !== 1) return false;
  const declared = signatures[0].getDeclaration?.()?.parameters;
  if (!declared || declared.some(parameter => parameter.dotDotDotToken || parameter.initializer)) return false;
  // An argument the type may leave out arrives as `undefined`, which a parameter with a `?`
  // or a default takes as it takes its absence (a function reading `arguments` is excluded).
  const own = ownParameters(fn);
  if (declared.some((parameter, index) => parameter.questionToken
      && (rest || own[index] && !own[index].questionToken && !own[index].initializer))) return false;
  const supplied = signatures[0].parameters.length;
  // A generic function declaring no rest parameter ignores the arguments past its own.
  const count = rest ? supplied : Math.min(ownParameters(fn).length, supplied);
  const names = Array.from({ length: count }, () => context.fresh());
  context.list.push({ start: node.getStart(context.file), end: node.end,
    text: `((${names.join(', ')}) => ${node.text}(${names.join(', ')}))`, remade: true });
  return true;
}

// `(() => { ... })()` and `(async () => { ... })()`: a function expression called where it is
// written. Making a function has no effects, so the function is declared as a const just before
// the statement and called by that name (`const __tsr_call0 = async () => { ... }; ... __tsr_call0()`).
// Only where that statement sees the same names: no function, class or loop header between them.
function immediateCall(node) {
  if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isParenthesizedExpression(node.expression)) return undefined;
  const fn = strip(node.expression);
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.asteriskToken || fn.typeParameters?.length) return undefined;
  let statement = node.parent;
  for (; statement && !ts.isStatement(statement); statement = statement.parent) {
    if (ts.isFunctionLike(statement) || ts.isClassLike(statement) || ts.isClassStaticBlockDeclaration(statement)) return undefined;
  }
  if (!statement || ts.isIterationStatement(statement, true) || ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return undefined;
  const parent = statement.parent;
  if (!(ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isModuleBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent))) return undefined;
  return { statement, callee: node.expression, fn, end: node.expression.end };
}

// The parts of the text from `start` to `end` with the edits inside it applied (and taken out of
// the list), or undefined when an edit crosses either end.
function editedParts(context, start, end, taken) {
  const parts = [];
  let at = start;
  const inside = context.list.filter(edit => !taken.has(edit) && edit.end > start && edit.start < end);
  if (inside.some(edit => edit.start < start || edit.end > end)) return undefined;
  for (const edit of inside.sort((a, b) => a.start - b.start || (a.start === a.end ? 0 : 1) - (b.start === b.end ? 0 : 1))) {
    if (edit.start < at) return undefined;
    if (edit.start > at) parts.push({ text: context.file.text.slice(at, edit.start), origin: at, verbatim: true });
    for (const part of edit.parts ?? [{ text: edit.text }]) parts.push({ ...part, origin: part.origin ?? edit.origin ?? edit.start });
    at = edit.end;
    taken.add(edit);
  }
  if (at < end) parts.push({ text: context.file.text.slice(at, end), origin: at, verbatim: true });
  return parts;
}

function nameImmediateCall(context, { statement, callee, fn }) {
  const { file } = context;
  const start = statement.getStart(file);
  const taken = new Set();
  const before = editedParts(context, start, callee.getStart(file), taken);
  const body = before && editedParts(context, fn.getStart(file), fn.end, taken);
  if (!body) return;
  // Edits in the parentheses around the function (none are made there) would be lost.
  if (context.list.some(edit => !taken.has(edit) && edit.start < callee.end && edit.end > callee.getStart(file))) return;
  context.list.splice(0, context.list.length, ...context.list.filter(edit => !taken.has(edit)));
  const name = context.fresh('__tsr_call');
  const line = file.text.lastIndexOf('\n', start - 1) + 1;
  const indent = /^[ \t]*$/u.test(file.text.slice(line, start)) ? file.text.slice(line, start) : ' ';
  const parts = [{ text: `const ${name} = ` }, ...body, { text: `;\n${indent}` }, ...before, { text: name }];
  context.list.push({ start, end: callee.end, origin: start, parts, text: parts.map(part => part.text).join('') });
}

// The scheduling functions, by the arguments before the ones the callback receives.
const SCHEDULERS = new Map([['setTimeout', 2], ['setInterval', 2], ['setImmediate', 1], ['queueMicrotask', 1], ['nextTick', 1]]);

// A function of the program passed by name to then, catch or finally (`p.then(show)`): the
// promise calls it once with `this` undefined and one argument (none for finally), as the arrow
// function `(a) => show(a)` does. Likewise a scheduled callback passed no arguments
// (`setTimeout(tick, 10)`), as `() => { tick(); }`. A function declaration, or a const holding
// an arrow or function expression declared before the call; never one the program assigns.
function promiseCallback(context, node, symbol, declarations) {
  const call = node.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(node)) return false;
  const callee = strip(call.expression);
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
  const scheduled = SCHEDULERS.has(name) && call.arguments[0] === node && call.arguments.length <= SCHEDULERS.get(name)
    && (name === 'nextTick' ? ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'process'
      : ts.isIdentifier(callee));
  if (!scheduled && (!ts.isPropertyAccessExpression(callee) || !['then', 'catch', 'finally'].includes(name))) return false;
  if (context.assigned.has(symbol)) return false;
  // (A scheduling function of the program is not the global one.)
  const place = scheduled ? { lib: context.checker.getSymbolAtLocation(ts.isIdentifier(callee) ? callee : callee.name)
    ?.declarations?.every(item => item.getSourceFile().isDeclarationFile) } : callbackCall(context, node);
  if (!place?.lib || place.array) return false;
  let fn;
  if (declarations.every(ts.isFunctionDeclaration)) fn = declarations.find(item => item.body);
  else if (declarations.length === 1 && ts.isVariableDeclaration(declarations[0]) && declarations[0].parent.flags & ts.NodeFlags.Const
      && declarations[0].initializer && declarations[0].getSourceFile() === context.file && declarations[0].end < node.getStart(context.file)) {
    const value = strip(declarations[0].initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) fn = value;
  }
  // Or a function value the program holds in a parameter or a const (`then(task)`): the same
  // value is read when the callback runs, as nothing assigns the name again.
  if (!fn && scheduled && declarations.length === 1 && heldFunction(context, node, declarations[0])) {
    // (`setTimeout(task, 0)`: not a promise's `resolve`, which takes a value.)
    const signatures = context.checker.getTypeAtLocation(node).getCallSignatures();
    if (signatures.length !== 1 || signatures[0].typeParameters?.length || signatures[0].parameters.length) return false;
    context.list.push({ start: node.getStart(context.file), end: node.end, text: `() => { ${node.text}(); }` });
    return true;
  }
  if (!fn && !scheduled && declarations.length === 1 && heldFunction(context, node, declarations[0])) {
    const signatures = context.checker.getTypeAtLocation(node).getCallSignatures();
    const supplied = contextualCount(context, node);
    if (signatures.length !== 1 || signatures[0].typeParameters?.length || supplied === undefined
        || signatures[0].getDeclaration?.()?.parameters.some(parameter => parameter.dotDotDotToken)) return false;
    const names = signatures[0].parameters.slice(0, supplied).map(() => context.fresh());
    context.list.push({ start: node.getStart(context.file), end: node.end,
      text: `(${names.join(', ')}) => ${node.text}(${names.join(', ')})` });
    return true;
  }
  if (!fn || fn.asteriskToken || fn.typeParameters?.length || ownParameters(fn).some(parameter => parameter.dotDotDotToken)) return false;
  const supplied = scheduled ? 0 : contextualCount(context, node);
  if (supplied === undefined) return false;
  const parameters = ownParameters(fn).slice(0, supplied);
  const names = parameters.map(() => context.fresh());
  // Each parameter typed as the function declares it (catch passes `any`).
  const typed = parameters.map((parameter, index) => {
    let text = parameter.type && parameter.getSourceFile() === context.file ? parameter.type.getText(context.file)
      : context.checker.typeToString(context.checker.getTypeAtLocation(parameter), undefined, ts.TypeFormatFlags.NoTruncation);
    if (/\bimport\(/u.test(text)) return names[index];
    if (parameter.questionToken) text += ' | undefined';
    return `${names[index]}: ${text}`;
  });
  context.list.push({ start: node.getStart(context.file), end: node.end,
    text: scheduled ? `() => { ${node.text}(); }` : `(${typed.join(', ')}) => ${node.text}(${names.join(', ')})` });
  return true;
}

// A parameter, or a const declared before `node`, of the file being rewritten.
function heldFunction(context, node, declaration) {
  if (declaration.getSourceFile() !== context.file) return false;
  if (ts.isParameter(declaration)) return ts.isIdentifier(declaration.name) && !declaration.questionToken && !declaration.initializer;
  return ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
    && Boolean(declaration.parent.flags & ts.NodeFlags.Const) && declaration.end < node.getStart(context.file);
}

// A class's method (or a field holding a function expression) passed without its object to a
// built-in caller, which calls it with `this` undefined: when the method's first step reads a
// property of `this`, the call throws Node.js's TypeError before anything else happens, so the
// reference becomes an arrow function throwing it. Classes are strict code, so `this` stays
// undefined. A caller of the program could call it with a `this` of its own (`f.call(obj)`).
function throwingReference(context, node, place, member, fn, symbol) {
  if (!place.lib || !ts.isClassLike(member.parent)) return false;
  if (fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) return false;
  if (overrides(context, member).length || context.assigned.has(symbol)) return false;
  if (!stableReceiver(context, strip(node.expression))) return false;
  const key = firstThisRead(context.checker, fn);
  if (key === undefined) return false;
  const signature = context.checker.getSignatureFromDeclaration(fn);
  if (!signature) return false;
  pushThrow(context, node, context.checker.getReturnTypeOfSignature(signature),
    `Cannot read properties of undefined (reading '${key}')`);
  return true;
}

// Replace the function reference `node` with an arrow function that throws a TypeError with
// `message`, declaring the method's result type so that the caller's types stay the same.
// The throw is a function declared at the end of the module, so that a caller inlining the arrow
// function calls it rather than writing code after a throw.
function pushThrow(context, node, result, message) {
  const type = context.checker.typeToString(result, node, ts.TypeFormatFlags.NoTruncation);
  const name = context.fresh('__tsr_unbound');
  context.list.push({ start: node.getStart(context.file), end: node.end, text: `((): ${type} => ${name}())` });
  context.list.push({ start: context.file.end, end: context.file.end,
    text: `\nconst ${name} = (): ${type} => { throw new TypeError(${JSON.stringify(message)}); };\n` });
}

// The message of the TypeError a built-in method throws when called with `this` undefined, as
// the compiler's own Node.js gives it (these methods check `this` before their arguments), or
// undefined when it does not throw one.
const RECEIVER_CHECKED = new Set(['String', 'Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Number',
  'Boolean', 'BigInt', 'Symbol', 'Date', 'RegExp', 'Promise', 'WeakMap', 'WeakSet', 'ArrayBuffer', 'DataView',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']);
function builtinMessage(owner, name) {
  if (!RECEIVER_CHECKED.has(owner)) return undefined;
  const constructor = globalThis[owner.replace(/^Readonly/u, '')];
  const method = Object.hasOwn(constructor.prototype, name) ? constructor.prototype[name]
    : Object.hasOwn(Object.getPrototypeOf(constructor.prototype), name) && Object.getPrototypeOf(constructor.prototype) !== Object.prototype
      ? Object.getPrototypeOf(constructor.prototype)[name] : undefined;
  if (typeof method !== 'function') return undefined;
  try {
    method.call(undefined);
  } catch (error) {
    if (error instanceof TypeError) return error.message;
  }
  return undefined;
}

// The property key of the read of `this` that a function's body evaluates before anything else
// (`return this.items.length`, `this.log(x)`), or undefined. Parameters must be plain names.
function firstThisRead(checker, fn) {
  if (!fn.body || !ts.isBlock(fn.body)) return undefined;
  if (fn.parameters.some(parameter => parameter.initializer || !ts.isIdentifier(parameter.name)
    || parameter.dotDotDotToken)) return undefined;
  const first = fn.body.statements[0];
  if (!first) return undefined;
  let start;
  if (ts.isExpressionStatement(first) || ts.isIfStatement(first) || ts.isSwitchStatement(first)) start = first.expression;
  else if (ts.isReturnStatement(first) || ts.isThrowStatement(first)) start = first.expression;
  else if (ts.isVariableStatement(first)) start = first.declarationList.declarations[0]?.initializer;
  return start && leadingThisRead(checker, start);
}

function leadingThisRead(checker, node) {
  for (;;) {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
        || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
    else if (ts.isPropertyAccessExpression(node)) {
      if (node.expression.kind !== K.ThisKeyword) {
        node = node.expression;
        continue;
      }
      if (node.questionDotToken) return undefined;
      // A write evaluates its right side before it fails.
      let use = node;
      while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const parent = use.parent;
      if (ts.isBinaryExpression(parent) && parent.left === use && parent.operatorToken.kind >= K.FirstAssignment
          && parent.operatorToken.kind <= K.LastAssignment) return undefined;
      if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && parent.operand === use
          && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return undefined;
      if (ts.isDeleteExpression(parent)) return undefined;
      // V8 names a private field in the message, but the class for a private method or accessor.
      if (ts.isPrivateIdentifier(node.name)
          && !checker.getSymbolAtLocation(node.name)?.declarations?.every(ts.isPropertyDeclaration)) return undefined;
      return node.name.text;
    } else if (ts.isElementAccessExpression(node)) {
      if (node.expression.kind === K.ThisKeyword) return undefined;
      node = node.expression;
    } else if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) node = ts.isCallExpression(node) ? node.expression : node.tag;
    else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator >= K.FirstAssignment && operator <= K.LastAssignment) {
        if (operator !== K.EqualsToken || !ts.isIdentifier(node.left)) return undefined;
        node = node.right;
      } else node = node.left;
    } else if (ts.isConditionalExpression(node)) node = node.condition;
    else if (ts.isTemplateExpression(node)) {
      if (!node.templateSpans.length) return undefined;
      node = node.templateSpans[0].expression;
    } else if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) return undefined;
      node = node.operand;
    } else if (ts.isTypeOfExpression(node) || ts.isVoidExpression(node)) node = node.expression;
    else return undefined;
  }
}

// The function `node` refers to, with the name JavaScript gives it, if it is one the program
// declares and nothing replaces.
// `nameOnly`: only its name is asked, which stays the same when every assignment to a binding
// is an anonymous function (each is named after the binding).
function knownFunction(context, node, nameOnly = false) {
  const { checker } = context;
  // (A member of a namespace is declared under another name: src/namespaces.mjs.)
  const declaredName = declaration => context.names.get(`${declaration.getSourceFile().fileName}\0${declaration.name.text}`) ?? declaration.name.text;
  node = strip(node);
  const symbol = resolveAlias(checker, checker.getSymbolAtLocation(node));
  const renamed = item => context.assigned.has(item)
    && !(nameOnly && ts.isIdentifier(node) && !context.assigned.other.has(item));
  if (!symbol || renamed(symbol)) return undefined;
  const declarations = symbol.declarations ?? [];
  if (!declarations.length || declarations.some(item => isLibFile(item.getSourceFile()))) return undefined;
  if (ts.isIdentifier(node)) {
    const own = checker.getSymbolAtLocation(node);
    if (own && renamed(own)) return undefined;
    // A local only read for its `name` or `length` would be unused.
    const local = declarations[0].parent && !ts.isSourceFile(ts.isVariableDeclaration(declarations[0])
      ? declarations[0].parent.parent.parent : declarations[0].parent);
    if (local && !context.used(symbol)) return undefined;
    if (declarations.every(ts.isFunctionDeclaration)) {
      const implementation = declarations.find(item => item.body) ?? declarations[0];
      // An anonymous default export takes a name the bundler chooses.
      if (!implementation.name) return undefined;
      return { name: declaredName(implementation), declaration: implementation };
    }
    const declaration = declarations[0];
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
        || !declaration.initializer) return undefined;
    // A use before the declaration could read it before it is initialized.
    if (node.getSourceFile() === declaration.getSourceFile() && node.pos < declaration.end) return undefined;
    const value = strip(declaration.initializer);
    if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return undefined;
    if (context.assigned.has(symbol) && (value.name || !anonymousFunction(declaration.initializer))) return undefined;
    return { name: value.name?.text ?? declaredName(declaration), declaration: value };
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || !stableReceiver(context, node.expression)) return undefined;
  if (declarations.length !== 1 && !declarations.every(ts.isMethodDeclaration)) return undefined;
  const declaration = declarations.find(item => item.body) ?? declarations[0];
  let fn;
  if (ts.isMethodDeclaration(declaration)) fn = declaration;
  else if (ts.isPropertyAssignment(declaration) && ts.isObjectLiteralExpression(declaration.parent)) {
    const value = strip(declaration.initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) fn = value;
  } else if (ts.isPropertyDeclaration(declaration) && ts.isClassLike(declaration.parent) && declaration.initializer
      && !ts.isPrivateIdentifier(declaration.name) && !overrides(context, declaration).length) {
    // A class field holding a function is named after the field, like a binding.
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
  const fn = knownFunction(context, node.expression, node.name.text === 'name');
  if (!fn) return false;
  // An override in a subclass may take other parameters.
  if (node.name.text === 'length' && ts.isMethodDeclaration(fn.declaration) && overrides(context, fn.declaration).length) return false;
  const text = node.name.text === 'name' ? JSON.stringify(fn.name) : String(functionLength(fn.declaration));
  context.list.push({ start: node.getStart(context.file), end: node.end, text });
  return true;
}

// Whether the function reference `node` is converted to a string where it stands: `String(f)`,
// `${f}`, an operand of `+` or the receiver of `f.toString()`.
function stringConversion(checker, node) {
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  const parent = use.parent;
  if (!parent) return undefined;
  if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === use
      && ts.isIdentifier(parent.expression) && parent.expression.text === 'String') {
    const declaration = checker.getSymbolAtLocation(parent.expression)?.declarations?.[0];
    return declaration && isLibFile(declaration.getSourceFile()) ? { start: parent, end: parent } : undefined;
  }
  if (ts.isTemplateSpan(parent) && parent.expression === use) return { start: use, end: use };
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.PlusToken) return { start: use, end: use };
  if (ts.isPropertyAccessExpression(parent) && parent.expression === use && parent.name.text === 'toString'
      && !parent.questionDotToken && ts.isCallExpression(parent.parent) && parent.parent.expression === parent
      && !parent.parent.arguments.length) return { start: parent.parent, end: parent.parent };
  return undefined;
}

// Files as Node.js runs them: the original text with its TypeScript syntax blanked out.
const strippedTexts = new Map();
function strippedText(fileName) {
  if (strippedTexts.has(fileName)) return strippedTexts.get(fileName);
  let entry;
  try {
    const original = readFileSync(fileName, 'utf8');
    // `stripTypeScriptTypes` warns once that it is experimental.
    const warn = process.emitWarning;
    process.emitWarning = () => {};
    let stripped;
    try {
      stripped = stripTypeScriptTypes(original, { mode: 'strip' });
    } finally {
      process.emitWarning = warn;
    }
    // Type stripping replaces syntax with spaces and keeps every other character in place.
    if (stripped.length === original.length) entry = { original, stripped };
  } catch {
    entry = undefined;
  }
  strippedTexts.set(fileName, entry);
  return entry;
}

// Where V8's source text of a function starts: at `async`, a generator's `*`, `get` or `set`,
// or the name of a method (not at `static` or other modifiers), at `function` or `async` of a
// declaration, and at the start of an arrow function or function expression.
function sourceStart(fn, file) {
  const async = fn.modifiers?.find(modifier => modifier.kind === K.AsyncKeyword);
  if (fn.modifiers?.some(ts.isDecorator)) return undefined;
  if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) return fn.getStart(file);
  if (async) return async.getStart(file);
  if (ts.isFunctionDeclaration(fn)) return fn.getChildren(file).find(child => child.kind === K.FunctionKeyword)?.getStart(file);
  if (ts.isMethodDeclaration(fn)) return (fn.asteriskToken ?? fn.name).getStart(file);
  return undefined;
}

// `String(f)` of a function the program declares: the function's source text as Node.js runs the
// TypeScript file. Node.js strips the types (replacing them with spaces), so the text is the
// original's with its TypeScript syntax blanked out. esbuild and tsc reprint the code instead.
function functionText(context, node) {
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
  if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return false;
  const place = stringConversion(context.checker, node);
  if (!place) return false;
  const type = context.checker.getTypeAtLocation(node);
  if (!type.getCallSignatures().length || type.getConstructSignatures().length) return false;
  const fn = knownFunction(context, node);
  if (!fn || !fn.declaration.body) return false;
  const file = fn.declaration.getSourceFile();
  const start = sourceStart(fn.declaration, file);
  if (start === undefined) return false;
  const texts = strippedText(file.fileName);
  if (!texts) return false;
  // An earlier rewrite may have edited the file: find the function's text in the original.
  const written = file.text.slice(start, fn.declaration.end);
  const at = texts.original.indexOf(written);
  if (at < 0 || texts.original.indexOf(written, at + 1) >= 0) return false;
  const text = texts.stripped.slice(at, at + written.length).trimStart();
  context.list.push({ start: place.start.getStart(context.file), end: place.end.end, text: JSON.stringify(text) });
  return true;
}
