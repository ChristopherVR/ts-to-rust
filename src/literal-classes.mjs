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
// (src/interface-classes.mjs); a type alias of an object type, and an object type written for a
// parameter, variable or result, is declared as an interface first. A literal in a generic function whose class
// names its type parameters is a generic class outside the function, given the locals it reads,
// and a generic interface naming it is that class (src/literal-shapes.mjs).
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';
import { capturedLocals, definitionOrder, namedTypeParameters, propertyName, spreadKeys } from './literal-shapes.mjs';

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
  const enumerated = keyLoops(rewritten, entry, host, chosen);
  return enumerated && !errorsOf(enumerated).length ? enumerated : rewritten;
}

// `for (const key in object)` of an object written as a class visits the keys `Object.keys`
// lists: its own properties, which nothing adds or removes.
function keyLoops(program, entry, host, chosen) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const literal = type => (type.isUnion() ? type.types : [type]).every(part => part.symbol?.declarations?.some(declaration =>
    ts.isClassDeclaration(declaration) && declaration.name?.text.startsWith(LITERAL_CLASS)
      || ts.isInterfaceDeclaration(declaration) && chosen.has(keyOf(declaration))));
  const edits = new Map();
  for (const file of files) {
    (function visit(node) {
      if (ts.isForInStatement(node) && ts.isVariableDeclarationList(node.initializer)
          && literal(checker.getTypeAtLocation(node.expression))) {
        const list = edits.get(file) ?? [];
        edits.set(file, list);
        const object = node.expression.getText(file);
        const head = `for (${node.initializer.getText(file)} of Object.keys(${object}))`;
        list.push({ start: node.getStart(file), end: node.expression.end + file.text.slice(node.expression.end).indexOf(')') + 1, text: head });
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) evaluated.delete(file.fileName);
  return rebuild(program, host, edits, evaluated);
}

// An interface or type alias by its name and module; an object type written in place by where
// it is.
const keyOf = declaration => (declaration.name?.text ?? `@${declaration.pos}`) + '\0' + declaration.getSourceFile().fileName;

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

// Whether every property of `literal` has a form a class member takes.
function convertible(checker, files, literal) {
  const seen = new Map();
  // `then` makes a thenable and `constructor` would name the class's constructor.
  const reserved = name => ['__proto__', 'constructor', 'then', 'prototype'].includes(name);
  for (const property of literal.properties) {
    if (ts.isSpreadAssignment(property)) {
      const keys = spreadKeys(checker, files, property.expression);
      if (!keys || keys.some(key => reserved(key) || seen.has(key) && !seen.get(key).has('spread'))) return false;
      for (const key of keys) seen.set(key, new Set(['spread']));
      continue;
    }
    const name = propertyName(checker, property);
    if (!name || reserved(name)) return false;
    const kind = ts.isGetAccessorDeclaration(property) ? 'get' : ts.isSetAccessorDeclaration(property) ? 'set' : 'value';
    const before = seen.get(name);
    // (A property can give a key a spread copied another value, but not another kind.)
    const replaces = before?.has('spread') && kind === 'value' && !functionOf(property)
      && !(ts.isPropertyAssignment(property) && ts.isArrowFunction(strip(property.initializer)));
    if (before && !replaces && (kind === 'value' || before.has(kind) || before.has('value') || before.has('spread'))) return false;
    seen.set(name, (before && !replaces ? before : new Set()).add(kind));
    if (property.questionToken || property.asteriskToken) return false;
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

// What the type `type` expects of a literal: an interface, object type alias or object type
// written in place (`declaration`), nothing named, or a type whose values a class cannot
// stand for.
function namedTarget(program, type) {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
  if (type.isUnion()) return { unsupported: true };
  const declarations = (type.aliasSymbol ?? type.symbol)?.declarations ?? [];
  // A literal whose own type is expected (a generic parameter's argument) names nothing.
  if (declarations.some(declaration => ts.isObjectLiteralExpression(declaration))) return {};
  if (declarations.some(declaration => declaration.getSourceFile().isDeclarationFile
      || program.isSourceFileDefaultLibrary(declaration.getSourceFile()))) return { unsupported: true };
  const declaration = declarations.length === 1 ? declarations[0] : undefined;
  // An object type written for a parameter, variable or result.
  const owner = declaration && ts.isTypeLiteralNode(declaration) && declaration.parent;
  if (owner && owner.type === declaration && (ts.isParameter(owner) || ts.isVariableDeclaration(owner)
      || ts.isFunctionDeclaration(owner) || ts.isArrowFunction(owner) || ts.isMethodDeclaration(owner))) {
    return { type, declaration };
  }
  if (!declaration?.parent || !ts.isSourceFile(declaration.parent)) return { unsupported: true };
  if (ts.isInterfaceDeclaration(declaration) && extendsInterfaces(program, declaration)
      || ts.isTypeAliasDeclaration(declaration) && !declaration.typeParameters && ts.isTypeLiteralNode(declaration.type)) {
    return { type, declaration };
  }
  return { unsupported: true };
}

// Whether every type the interface extends is an interface of the program.
function extendsInterfaces(program, declaration) {
  const checker = program.getTypeChecker();
  return (declaration.heritageClauses ?? []).every(clause => clause.types.every(base => {
    const symbol = checker.getTypeAtLocation(base).symbol;
    return symbol?.declarations?.every(item => ts.isInterfaceDeclaration(item) && !item.getSourceFile().isDeclarationFile);
  }));
}

// The interfaces the values of each literal are given to after they are made (a variable, a
// call's result or an array of them passed where an interface is expected).
function flowTargets(checker, program, files) {
  const targets = new Map();
  // The interfaces whose values are given to others: an object of one is one of the other.
  const widened = new Map();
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
      const named = namedTarget(program, part).declaration;
      if (named && named !== wanted.declaration) {
        if (!widened.has(named)) widened.set(named, new Map());
        widened.get(named).set(wanted.declaration, wanted.type);
      }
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
  return { targets, widened };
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
  const literalTargets = new Map();
  const usesThis = property => Boolean(functionOf(property)) && ownThis(functionOf(property)).length > 0;
  // The closures of src/object-methods.mjs cannot stand for a conversion method using `this`
  // (the language calls it, not the program by name), nor be printed or serialized as the
  // methods of an object with data.
  let shown;
  // In a generic function they cannot stand for an object whose members name its type
  // parameters either: the closures' record would be one type for every instance.
  const generic = literal => {
    const expected = checker.getContextualType(literal) ?? checker.getTypeAtLocation(literal);
    return namedTypeParameters(literal, `${literal.getText()} ${checker.typeToString(expected, literal)}`).length > 0;
  };
  const needed = literal => literal.properties.some(property => ts.isAccessor(property)
    || usesThis(property) && CONVERSIONS.has(propertyName(checker, property))) || literal.properties.some(usesThis)
    && (generic(literal) || (shown ??= shownValues(checker, program, files)) && (shown.has(literal)
      || Boolean(literalTargets.get(literal)?.some(declaration => shown.has(declaration)))));
  if (!chosen.size && !literals.some(item => item.literal.properties.some(property => ts.isAccessor(property) || usesThis(property)))) {
    return undefined;
  }
  const { targets: flows, widened } = flowTargets(checker, program, files);
  for (const item of literals) {
    const contextual = checker.getContextualType(item.literal);
    const direct = contextual ? namedTarget(program, checker.getNonNullableType(contextual)) : {};
    item.unsupported = direct.unsupported;
    item.targets = new Map(flows.get(item.literal) ?? []);
    if (direct.declaration) item.targets.set(direct.declaration, direct.type);
    // (A map visits what is added to it while it is walked.)
    for (const declaration of item.targets.keys()) {
      for (const [wider, type] of widened.get(declaration) ?? []) if (!item.targets.has(wider)) item.targets.set(wider, type);
    }
    literalTargets.set(item.literal, [...item.targets.keys()]);
  }
  const converts = item => convertible(checker, files, item.literal);
  const needs = item => !item.unsupported && needed(item.literal) && converts(item);
  for (const item of literals) if (needs(item)) for (const declaration of item.targets.keys()) chosen.add(keyOf(declaration));
  const found = literals.filter(item => needs(item)
    || !item.unsupported && [...item.targets.keys()].some(declaration => chosen.has(keyOf(declaration))) && converts(item));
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
  // The classes standing for each generic interface, and the interfaces declared for object
  // types written for parameters.
  const generics = new Map();
  const shapes = new Map();
  const interfaceName = declaration => {
    if (!ts.isTypeLiteralNode(declaration)) return declaration.name.text;
    if (!shapes.has(declaration)) {
      const source = declaration.getSourceFile();
      const name = `__tsrShape${counter.next++}`;
      shapes.set(declaration, name);
      let top = declaration;
      while (!ts.isSourceFile(top.parent)) top = top.parent;
      edit(source, declaration.getStart(source), declaration.end, name);
      edit(source, top.getStart(source), top.getStart(source), `interface ${name} ${declaration.getText(source)} `, -2);
      chosen.add(name + '\0' + source.fileName);
    }
    return shapes.get(declaration);
  };
  for (const item of ready) {
    const { file, literal } = item;
    let name;
    do name = `${LITERAL_CLASS}${counter.next++}`; while (files.some(other => other.identifiers?.has(name)));
    const written = classText(checker, files, item, name, assigned, interfaceName);
    if (!written) continue;
    edit(file, literal.getStart(file), literal.end, `new ${name}${written.arguments}(${written.values.join(', ')})`);
    // (A generic class cannot be declared in a function. It goes first, where nothing can make
    // one before it is declared.)
    if (written.arguments) {
      const first = file.statements.find(statement => !ts.isImportDeclaration(statement));
      edit(file, first.getStart(file), first.getStart(file), written.text, -3);
    } else declareBefore(file, literal, written.text, edit, wrapped);
    if (written.generic) {
      const { declaration, parameters } = written.generic;
      if (!generics.has(declaration)) generics.set(declaration, []);
      generics.get(declaration).push(`${name}<${parameters}>`);
    }
    // A type alias becomes an interface, which `implements` and the union of classes take.
    for (const alias of item.targets.keys()) {
      if (!ts.isTypeAliasDeclaration(alias) || aliases.has(alias)) continue;
      aliases.add(alias);
      const source = alias.getSourceFile();
      const exported = has(alias, K.ExportKeyword) ? 'export ' : '';
      edit(source, alias.getStart(source), alias.end, `${exported}interface ${alias.name.text} ${alias.type.getText(source)}`);
    }
  }
  for (const [declaration, classes] of generics) {
    const source = declaration.getSourceFile();
    const exported = has(declaration, K.ExportKeyword) ? 'export ' : '';
    const parameters = declaration.typeParameters.map(parameter => parameter.getText(source)).join(', ');
    edit(source, declaration.getStart(source), declaration.end,
      `${exported}type ${declaration.name.text}<${parameters}> = ${classes.join(' | ')};`);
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
    for (const property of definitionOrder(item.literal)) {
      if (ts.isSpreadAssignment(property)) {
        for (const key of spreadKeys(checker, files, property.expression) ?? []) if (!keys.includes(key)) keys.push(key);
        continue;
      }
      const name = propertyName(checker, property);
      if (ts.isMethodDeclaration(property) || ts.isSetAccessorDeclaration(property) && !item.literal.properties.some(other =>
        ts.isGetAccessorDeclaration(other) && propertyName(checker, other) === name)) plain = false;
      const value = ts.isPropertyAssignment(property) && strip(property.initializer);
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) plain = false;
      if (!keys.includes(name)) keys.push(name);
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

// The class of one literal, the values its constructor takes and the type arguments to make it
// with, or nothing when a type has no text or a generic one cannot be declared apart.
function classText(checker, files, item, name, assigned, interfaceName) {
  const built = classMembers(checker, files, item, name, assigned, []);
  if (!built) return undefined;
  let generic = namedTypeParameters(item.literal, built.typed);
  const declared = [...item.targets.keys()].find(target => ts.isInterfaceDeclaration(target) && target.typeParameters);
  let result = built;
  let parameters = '';
  if (generic.length) {
    const captures = capturedLocals(checker, files, item.literal, built.bodies);
    if (!captures) return undefined;
    result = captures.length ? classMembers(checker, files, item, name, assigned, captures) : built;
    if (!result) return undefined;
    generic = namedTypeParameters(item.literal, result.typed);
    if (declared) {
      // The interface's type arguments are the class's type parameters, one each.
      const contextual = checker.getNonNullableType(checker.getContextualType(item.literal) ?? checker.getTypeAtLocation(item.literal));
      const given = contextual.symbol?.declarations?.[0] === declared ? checker.getTypeArguments(contextual) : [];
      const ordered = given.map(type => generic.find(parameter => type.symbol?.declarations?.[0] === parameter.declaration));
      if (ordered.length !== generic.length || ordered.length !== declared.typeParameters.length
          || ordered.some(parameter => !parameter) || new Set(ordered).size !== ordered.length) return undefined;
      generic = ordered;
    }
    parameters = `<${generic.map(parameter => parameter.name).join(', ')}>`;
  } else if (declared) return undefined;
  const header = generic.length ? `<${generic.map(parameter => parameter.text).join(', ')}>` : '';
  const implemented = [...item.targets.keys()].filter(target => target !== declared).map(interfaceName);
  const heritage = implemented.length ? ` implements ${implemented.join(', ')}` : '';
  return { values: result.values, arguments: parameters,
    generic: declared && { declaration: declared, parameters: declared.typeParameters.map(parameter => parameter.name.text).join(', ') },
    text: `class ${name}${header}${heritage} { ${result.members.join(' ')} } ` };
}

// The members of the class, `captures` among them as private fields the bodies read.
function classMembers(checker, files, { file, literal, targets }, name, assigned, captures) {
  const [target] = targets.values();
  const format = type => {
    const text = checker.typeToString(type, literal, ts.TypeFormatFlags.NoTruncation);
    return /\bany\b|__object|__type|\{\s*\.\.\./u.test(text) ? undefined : text;
  };
  const own = checker.getTypeAtLocation(literal);
  const expected = key => target && checker.getPropertyOfType(target, key);
  const reads = new Map();
  captures.forEach((capture, index) => {
    for (const node of capture.nodes) reads.set(node, `this.#__tsrCapture${index}`);
  });
  const slice = node => {
    let text = file.text.slice(node.getStart(file), node.end);
    const inside = [...reads.keys()].filter(read => read.getStart(file) >= node.getStart(file) && read.end <= node.end)
      .sort((a, b) => b.getStart(file) - a.getStart(file));
    for (const read of inside) {
      const at = read.getStart(file) - node.getStart(file);
      const shorthand = ts.isShorthandPropertyAssignment(read.parent) && read.parent.name === read;
      text = text.slice(0, at) + (shorthand ? `${read.text}: ` : '') + reads.get(read) + text.slice(read.end - node.getStart(file));
    }
    return text;
  };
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
  const bodies = [];
  // The text naming types: what a generic class has to declare.
  const typed = [];
  const method = (fn, key) => {
    bodies.push(fn);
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
  const fields = new Set();
  // Each property's members, put in the order the object defines them (the values are
  // evaluated in the literal's).
  const spans = new Map();
  // A data property, and the value the constructor gives it.
  const field = (member, key, declared, value) => {
    const parameter = `__tsrValue${values.length}`;
    if (!fields.has(key)) members.push(`${member}: ${declared};`);
    fields.add(key);
    parameters.push(`${parameter}: ${declared}`);
    assignments.push(`this.${member} = ${parameter};`);
    values.push(value);
    typed.push(declared);
  };
  let current;
  let start = 0;
  const close = () => {
    if (current) spans.set(current, members.slice(start));
    start = members.length;
  };
  for (const property of literal.properties) {
    close();
    current = property;
    if (ts.isSpreadAssignment(property)) {
      const source = strip(property.expression).getText(file);
      for (const key of spreadKeys(checker, files, property.expression)) field(key, key, propertyType(key), `${source}.${key}`);
      continue;
    }
    const key = propertyName(checker, property);
    if (ts.isGetAccessorDeclaration(property)) {
      bodies.push(property);
      const result = property.type ? slice(property.type) : propertyType(key);
      members.push(`get ${key}(): ${result} ${slice(property.body)}`);
      typed.push(members.at(-1));
      continue;
    }
    if (ts.isSetAccessorDeclaration(property)) {
      bodies.push(property);
      const taken = property.parameters.map(parameterText).join(', ');
      members.push(`set ${key}(${taken}) ${slice(property.body)}`);
      typed.push(members.at(-1));
      continue;
    }
    if (ts.isMethodDeclaration(property)) {
      members.push(method(property, key));
      typed.push(members.at(-1));
      continue;
    }
    const value = ts.isShorthandPropertyAssignment(property) ? undefined : strip(property.initializer);
    // A function that reads no `this` of the literal's is one method, unless the program gives
    // the property another value.
    if (value && (ts.isFunctionExpression(value) && !value.name || ts.isArrowFunction(value) && !usesOuterThis(value))
        && !value.asteriskToken && !value.typeParameters && !assigned.has(key)) {
      members.push(method(value, key));
      typed.push(members.at(-1));
      continue;
    }
    if (value && ts.isFunctionExpression(value) && ownThis(value).length) return undefined;
    const declared = propertyType(key, ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer);
    field(key, key, declared, ts.isShorthandPropertyAssignment(property) ? property.name.text : file.text.slice(property.initializer.getStart(file), property.initializer.end));
  }
  close();
  members.length = 0;
  for (const property of definitionOrder(literal)) members.push(...spans.get(property) ?? []);
  captures.forEach((capture, index) => {
    const declared = typeText(checker.getTypeAtLocation(capture.nodes[0]));
    field(`#__tsrCapture${index}`, `#${index}`, declared, capture.name);
  });
  if (failed) return undefined;
  if (parameters.length) members.push(`constructor(${parameters.join(', ')}) { ${assignments.join(' ')} }`);
  return { members, values, bodies, typed: typed.join(' ') };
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
