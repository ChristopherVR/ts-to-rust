// Object literals with getters and setters (and those with methods using `this` that are
// printed, serialized or converted) are written as classes of one object each:
//
//   const cart: Cart = { items: [], get size() { return this.items.length; }, add(n) { ... } };
//
// becomes
//
//   class __tsrObject0 implements Cart {
//     items: number[];
//     get size(): number { return this.items.length; }
//     add(n: number): void { ... }
//     constructor(__tsrValue0: number[]) { this.items = __tsrValue0; }
//   }
//   const cart: Cart = new __tsrObject0([]);
//
// The class compiles like any other (identity, `this`, accessors, captured variables), and the
// property values are evaluated where the literal stood, in its order. The lowering knows these
// classes by their names and treats their objects as plain objects: every property of the
// literal, in order, is an own enumerable property (src/literal-properties.mjs). An interface
// whose literals are written this way becomes the union of their classes
// (src/interface-classes.mjs); a type alias of an object type is declared as an interface first.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';

const K = ts.SyntaxKind;
const CONVERSIONS = new Set(['toString', 'toJSON', 'valueOf']);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};
const has = (node, kind) => Boolean(node.modifiers?.some(modifier => modifier.kind === kind));

export function rewriteLiteralClasses(program, entry, host, errorsOf) {
  if (!program.getSourceFiles().some(file => !file.isDeclarationFile && /\b(?:get|set)\s+[\w$'"]|\bthis\b/u.test(file.text))) return undefined;
  // A literal holding another that is rewritten takes its turn after it. The interfaces chosen
  // in the first round stay chosen.
  let rewritten;
  const chosen = new Set();
  const counter = { next: 0 };
  for (let round = 0; round < 8; round++) {
    const next = rewriteInnermost(rewritten ?? program, entry, host, chosen, counter);
    if (!next) break;
    rewritten = next;
  }
  if (!rewritten || errorsOf(rewritten).length) return undefined;
  return rewritten;
}

// The nodes of `fn` (a method, accessor or function expression) whose `this` is its own.
function ownThis(fn) {
  const found = [];
  const scan = node => {
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword
        || ts.isIdentifier(node) && node.text === 'arguments') found.push(node);
    if (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node)
        || ts.isMethodDeclaration(node) || ts.isAccessor(node)) return;
    ts.forEachChild(node, scan);
  };
  for (const parameter of fn.parameters) scan(parameter);
  if (fn.body) scan(fn.body);
  return found;
}

const propertyName = property => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
  && ts.isIdentifierText(property.name.text, ts.ScriptTarget.Latest) ? property.name.text : undefined;

// Whether every property of `literal` has a form a class member takes.
function convertible(literal) {
  const seen = new Map();
  for (const property of literal.properties) {
    const name = propertyName(property);
    // (`then` makes a thenable and `constructor` would name the class's constructor.)
    if (!name || ['__proto__', 'constructor', 'then', 'prototype'].includes(name)) return false;
    const kind = ts.isGetAccessorDeclaration(property) ? 'get' : ts.isSetAccessorDeclaration(property) ? 'set' : 'value';
    const before = seen.get(name);
    if (before && (kind === 'value' || before.has(kind) || before.has('value'))) return false;
    seen.set(name, (before ?? new Set()).add(kind));
    if (ts.isSpreadAssignment(property) || property.questionToken || property.asteriskToken) return false;
    const fn = functionOf(property);
    if (fn) {
      if (!fn.body || fn.asteriskToken || fn.typeParameters
          || fn.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === 'this')) return false;
      if (ownThis(fn).some(node => node.kind === K.SuperKeyword || ts.isIdentifier(node))) return false;
    }
  }
  return literal.properties.length > 0;
}

// The function a property is written as: a method, an accessor or a function expression.
function functionOf(property) {
  if (ts.isMethodDeclaration(property) || ts.isAccessor(property)) return property;
  if (!ts.isPropertyAssignment(property)) return undefined;
  const value = strip(property.initializer);
  return ts.isFunctionExpression(value) && !value.name ? value : undefined;
}

// The literals, and the interfaces naming them, whose whole shape the program reads: what it
// gives `JSON.stringify` or a console method, directly or in an array.
function shownValues(checker, program, files) {
  const shown = new Set();
  const note = (type, depth) => {
    if (depth > 3) return;
    for (const part of type.isUnion() ? type.types : [type]) {
      if (checker.isArrayType(part)) note(checker.getTypeArguments(part)[0], depth + 1);
      else for (const declaration of (part.aliasSymbol ?? part.symbol)?.declarations ?? []) shown.add(declaration);
    }
  };
  for (const file of files) {
    (function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
        const owner = node.expression.expression.text;
        if (owner === 'console' || owner === 'JSON' && node.expression.name.text === 'stringify') {
          for (const argument of node.arguments) note(checker.getTypeAtLocation(argument), 0);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return shown;
}

// What the type `type` expects of a literal: an interface or object type alias (`declaration`),
// nothing named, or a type whose values a class cannot stand for.
function namedTarget(program, type) {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
  if (type.isUnion()) return { unsupported: true };
  const declarations = (type.aliasSymbol ?? type.symbol)?.declarations ?? [];
  // A literal whose own type is expected (a generic parameter's argument) names nothing.
  if (declarations.some(declaration => ts.isObjectLiteralExpression(declaration))) return {};
  if (declarations.some(declaration => declaration.getSourceFile().isDeclarationFile
      || program.isSourceFileDefaultLibrary(declaration.getSourceFile()))) return { unsupported: true };
  const declaration = declarations.length === 1 ? declarations[0] : undefined;
  if (!declaration || declaration.typeParameters || !ts.isSourceFile(declaration.parent)) return { unsupported: true };
  if (ts.isInterfaceDeclaration(declaration) && !declaration.heritageClauses
      || ts.isTypeAliasDeclaration(declaration) && ts.isTypeLiteralNode(declaration.type)) return { type, declaration };
  return { unsupported: true };
}

// The interfaces the values of each literal are given to after they are made (a variable, a
// call's result or an array of them passed where an interface is expected).
function flowTargets(checker, program, files) {
  const targets = new Map();
  const link = (expected, actual, depth) => {
    expected = checker.getNonNullableType(expected);
    actual = checker.getNonNullableType(actual);
    if (expected === actual || depth > 3) return;
    if (checker.isArrayType(expected) && checker.isArrayType(actual)) {
      link(checker.getTypeArguments(expected)[0], checker.getTypeArguments(actual)[0], depth + 1);
      return;
    }
    const wanted = namedTarget(program, expected);
    if (!wanted.declaration) return;
    for (const part of actual.isUnion() ? actual.types : [actual]) {
      for (const literal of part.symbol?.declarations ?? []) {
        if (!ts.isObjectLiteralExpression(literal)) continue;
        if (!targets.has(literal)) targets.set(literal, new Map());
        targets.get(literal).set(wanted.declaration, wanted.type);
      }
    }
  };
  for (const file of files) {
    (function visit(node) {
      if (ts.isIdentifier(node) || ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)
          || ts.isElementAccessExpression(node)) {
        const expected = checker.getContextualType(node);
        if (expected) link(expected, checker.getTypeAtLocation(node), 0);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return targets;
}

function rewriteInnermost(program, entry, host, chosen, counter) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const literals = [];
  const assigned = new Set();
  for (const file of files) {
    (function visit(node) {
      if (ts.isObjectLiteralExpression(node) && !(ts.isBinaryExpression(node.parent) && node.parent.left === node)) {
        literals.push({ file, literal: node });
      }
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
          && ts.isPropertyAccessExpression(node.left)) assigned.add(node.left.name.text);
      ts.forEachChild(node, visit);
    })(file);
  }
  // The properties of the literals a spread may be rewritten from, by the literal or the
  // interface naming its type.
  // The closures of src/object-methods.mjs cannot stand for a conversion method using `this`
  // (the language calls it, not the program by name), nor be printed or serialized as the
  // methods of an object with data.
  let shown;
  const needed = literal => literal.properties.some(property => ts.isAccessor(property)
    || CONVERSIONS.has(propertyName(property)) && usesThis(property)) || literal.properties.some(usesThis)
    && (shown ??= shownValues(checker, program, files)) && (shown.has(literal)
      || Boolean(literalTargets.get(literal)?.some(declaration => shown.has(declaration))));
  const literalTargets = new Map();
  const usesThis = property => Boolean(functionOf(property)) && ownThis(functionOf(property)).length > 0;
  if (!chosen.size && !literals.some(item => item.literal.properties.some(property => ts.isAccessor(property) || usesThis(property)))) {
    return undefined;
  }
  const flows = flowTargets(checker, program, files);
  for (const item of literals) {
    const contextual = checker.getContextualType(item.literal);
    const direct = contextual ? namedTarget(program, checker.getNonNullableType(contextual)) : {};
    item.unsupported = direct.unsupported;
    item.targets = new Map(flows.get(item.literal) ?? []);
    if (direct.declaration) item.targets.set(direct.declaration, direct.type);
    literalTargets.set(item.literal, [...item.targets.keys()]);
  }
  const key = declaration => declaration.name.text + '\0' + declaration.getSourceFile().fileName;
  const needs = item => !item.unsupported && needed(item.literal) && convertible(item.literal);
  for (const item of literals) if (needs(item)) for (const declaration of item.targets.keys()) chosen.add(key(declaration));
  const found = literals.filter(item => needs(item)
    || !item.unsupported && [...item.targets.keys()].some(declaration => chosen.has(key(declaration))) && convertible(item.literal));
  // A literal holding another to rewrite waits for the next round.
  const ready = found.filter(item => !found.some(other => other !== item && other.file === item.file
    && item.literal.pos <= other.literal.pos && other.literal.end <= item.literal.end));
  if (!ready.length) return undefined;
  const edits = new Map();
  const edit = (file, start, end, text, order) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push({ start, end, text, ...order === undefined ? {} : { order } });
  };
  // (Only spreads outside what this round writes anew.)
  spreadCopies(checker, files, found, edit, ready);
  const aliases = new Set();
  const wrapped = new Map();
  for (const item of ready) {
    const { file, literal } = item;
    let name;
    do name = `${LITERAL_CLASS}${counter.next++}`; while (files.some(other => other.identifiers?.has(name)));
    const written = classText(checker, item, name, assigned);
    if (!written) continue;
    edit(file, literal.getStart(file), literal.end, `new ${name}(${written.values.join(', ')})`);
    declareBefore(file, literal, written.text, edit, wrapped);
    // A type alias becomes an interface, which `implements` and the union of classes take.
    for (const alias of item.targets.keys()) {
      if (!ts.isTypeAliasDeclaration(alias) || aliases.has(alias)) continue;
      aliases.add(alias);
      const source = alias.getSourceFile();
      const exported = has(alias, K.ExportKeyword) ? 'export ' : '';
      edit(source, alias.getStart(source), alias.end, `${exported}interface ${alias.name.text} ${alias.type.getText(source)}`);
    }
  }
  if (!edits.size) return undefined;
  // (Modules loading at compile time run the rewritten text, where these are classes.)
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) evaluated.delete(file.fileName);
  return rebuild(program, host, edits, evaluated);
}

// TypeScript leaves a class's accessors out of the type of a spread, which a literal's copies:
// `...cart` of such an object with only data and getters is written as the properties it
// copies, `...{ items: cart.items, total: cart.total }`, reading them in order as the spread does.
function spreadCopies(checker, files, found, edit, ready) {
  const shapes = new Map();
  for (const item of found) {
    const keys = [];
    let plain = true;
    for (const property of item.literal.properties) {
      if (ts.isMethodDeclaration(property) || ts.isSetAccessorDeclaration(property)
          && !item.literal.properties.some(other => ts.isGetAccessorDeclaration(other) && propertyName(other) === propertyName(property))) plain = false;
      const value = ts.isPropertyAssignment(property) && strip(property.initializer);
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) plain = false;
      if (!keys.includes(propertyName(property))) keys.push(propertyName(property));
    }
    const shape = plain && item.literal.properties.some(ts.isAccessor) ? keys : undefined;
    for (const owner of [item.literal, ...item.targets.keys()]) {
      // Objects of one interface copy the same properties only when its literals agree.
      shapes.set(owner, shapes.has(owner) && String(shapes.get(owner)) !== String(shape) ? undefined : shape);
    }
  }
  const copied = source => {
    const type = checker.getTypeAtLocation(source);
    const symbol = type.aliasSymbol ?? type.symbol;
    return symbol?.declarations?.length === 1 ? shapes.get(symbol.declarations[0]) : undefined;
  };
  const object = (name, keys) => `{ ${keys.map(key => `${key}: ${name}.${key}`).join(', ')} }`;
  for (const file of files) {
    (function visit(node) {
      const rewritten = ready.some(item => item.file === file && item.literal.pos <= node.pos && node.end <= item.literal.end);
      if (ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression) && !rewritten) {
        const keys = copied(node.expression);
        if (keys) edit(file, node.getStart(file), node.end, `...${object(node.expression.text, keys)}`);
      }
      // `const { a, ...others } = object` reads `a`, then copies the rest in order.
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer
          && ts.isIdentifier(node.initializer) && !node.type && !rewritten) {
        const elements = [...node.name.elements];
        const rest = elements.find(element => element.dotDotDotToken);
        const taken = elements.filter(element => element !== rest);
        const keys = rest && ts.isIdentifier(rest.name) && copied(node.initializer);
        if (keys && taken.every(element => !element.propertyName || ts.isIdentifier(element.propertyName))) {
          const names = new Set(taken.map(element => (element.propertyName ?? element.name).getText(file)));
          const others = `${rest.name.text} = ${object(node.initializer.text, keys.filter(key => !names.has(key)))}`;
          const first = taken.length ? `{ ${taken.map(element => element.getText(file)).join(', ')} } = ${node.initializer.text}, ` : '';
          edit(file, node.getStart(file), node.end, first + others);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
}

// The class goes before the statement holding the literal, or into the body of the arrow
// function it is the result of.
function declareBefore(file, literal, text, edit, wrapped) {
  let node = literal;
  for (;;) {
    const parent = node.parent;
    if (ts.isArrowFunction(parent) && parent.body === node) {
      if (!wrapped.has(node)) {
        wrapped.set(node, true);
        edit(file, node.getStart(file), node.getStart(file), '{ ', -2);
        edit(file, node.getStart(file), node.getStart(file), 'return ', 1);
        edit(file, node.end, node.end, '; }', 1);
      }
      edit(file, node.getStart(file), node.getStart(file), text, -1);
      return;
    }
    if (ts.isStatement(node) && !ts.isBlock(node)) {
      if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)
          || ts.isModuleBlock(parent)) {
        edit(file, node.getStart(file), node.getStart(file), text, -1);
      } else {
        if (!wrapped.has(node)) {
          wrapped.set(node, true);
          edit(file, node.getStart(file), node.getStart(file), '{ ', -2);
          edit(file, node.end, node.end, ' }', 1);
        }
        edit(file, node.getStart(file), node.getStart(file), text, -1);
      }
      return;
    }
    node = parent;
  }
}

// The class of one literal and the values its constructor takes, or nothing when a type has no
// text.
function classText(checker, { file, literal, targets }, name, assigned) {
  const [target] = targets.values();
  // Names a class can implement from where the literal is.
  const implemented = [...targets.keys()].map(declaration => declaration.name.text);
  const format = type => {
    const text = checker.typeToString(type, literal, ts.TypeFormatFlags.NoTruncation);
    return /\bany\b|__object|__type|\{\s*\.\.\./u.test(text) ? undefined : text;
  };
  const own = checker.getTypeAtLocation(literal);
  const expected = key => target && checker.getPropertyOfType(target, key);
  const slice = node => file.text.slice(node.getStart(file), node.end);
  let failed = false;
  const typeText = type => {
    const text = format(type);
    if (text === undefined) failed = true;
    return text;
  };
  const propertyType = (key, value) => {
    const wanted = expected(key);
    if (wanted) {
      let type = checker.getTypeOfSymbolAtLocation(wanted, literal);
      // A property the literal gives is there, so an optional one is not missing.
      if (wanted.flags & ts.SymbolFlags.Optional && value
          && !(checker.getTypeAtLocation(value).flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Union))) {
        type = checker.getNonNullableType(type);
      }
      return typeText(type);
    }
    const symbol = checker.getPropertyOfType(own, key);
    if (!symbol) { failed = true; return undefined; }
    return typeText(checker.getTypeOfSymbolAtLocation(symbol, literal));
  };
  const signatureOf = key => {
    const wanted = expected(key);
    return wanted && checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(wanted, literal)).getCallSignatures()[0];
  };
  const parameterText = parameter => {
    if (parameter.type) return slice(parameter);
    const rest = parameter.dotDotDotToken ? '...' : '';
    const optional = parameter.questionToken ? '?' : '';
    const initial = parameter.initializer ? ` = ${slice(parameter.initializer)}` : '';
    return `${rest}${slice(parameter.name)}${optional}: ${typeText(checker.getTypeAtLocation(parameter.name))}${initial}`;
  };
  // A method's declared result: its own annotation, else the interface's, which the body of a
  // literal gets from its context and a class method does not.
  const resultText = (fn, key) => {
    if (fn.type) return `: ${slice(fn.type)}`;
    const signature = signatureOf(key);
    if (!signature || signature.typeParameters) return '';
    const result = signature.getReturnType();
    if (result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return '';
    return `: ${typeText(result)}`;
  };
  const method = (fn, key) => {
    const async = has(fn, K.AsyncKeyword) ? 'async ' : '';
    const body = ts.isBlock(fn.body) ? slice(fn.body)
      // (An arrow's expression body.)
      : signatureOf(key)?.getReturnType().flags & ts.TypeFlags.Void ? `{ ${slice(fn.body)}; }` : `{ return ${slice(fn.body)}; }`;
    return `${async}${key}(${fn.parameters.map(parameterText).join(', ')})${resultText(fn, key)} ${body}`;
  };
  const members = [];
  const values = [];
  const parameters = [];
  const assignments = [];
  for (const property of literal.properties) {
    const key = propertyName(property);
    if (ts.isGetAccessorDeclaration(property)) {
      const result = property.type ? slice(property.type) : propertyType(key);
      members.push(`get ${key}(): ${result} ${slice(property.body)}`);
      continue;
    }
    if (ts.isSetAccessorDeclaration(property)) {
      members.push(`set ${key}(${property.parameters.map(parameterText).join(', ')}) ${slice(property.body)}`);
      continue;
    }
    if (ts.isMethodDeclaration(property)) {
      members.push(method(property, key));
      continue;
    }
    const value = ts.isShorthandPropertyAssignment(property) ? undefined : strip(property.initializer);
    // A function that reads no `this` of the literal's is one method, unless the program gives
    // the property another value.
    if (value && (ts.isFunctionExpression(value) && !value.name || ts.isArrowFunction(value) && !usesOuterThis(value))
        && !value.asteriskToken && !value.typeParameters && !assigned.has(key)) {
      members.push(method(value, key));
      continue;
    }
    if (value && ts.isFunctionExpression(value) && ownThis(value).length) return undefined;
    const declared = propertyType(key, ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
    const parameter = `__tsrValue${values.length}`;
    members.push(`${key}: ${declared};`);
    parameters.push(`${parameter}: ${declared}`);
    assignments.push(`this.${key} = ${parameter};`);
    values.push(ts.isShorthandPropertyAssignment(property) ? key : slice(property.initializer));
  }
  if (failed || namesTypeParameter(literal, [...members, ...parameters].join(' '))) return undefined;
  if (parameters.length) members.push(`constructor(${parameters.join(', ')}) { ${assignments.join(' ')} }`);
  const heritage = implemented.length ? ` implements ${implemented.join(', ')}` : '';
  return { values, text: `class ${name}${heritage} { ${members.join(' ')} } ` };
}

// Whether the class, declared apart from the generic function holding the literal, would name
// one of its type parameters.
function namesTypeParameter(literal, text) {
  for (let node = literal.parent; node; node = node.parent) {
    if (node.typeParameters?.some(parameter => new RegExp(`(?<![\\w$.])${parameter.name.text}(?![\\w$])`, 'u').test(text))) return true;
  }
  return false;
}

function usesOuterThis(arrow) {
  let found = false;
  (function scan(node) {
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword || ts.isIdentifier(node) && node.text === 'arguments') found = true;
    if (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node)) return;
    ts.forEachChild(node, scan);
  })(arrow);
  return found;
}
