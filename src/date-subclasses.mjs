// Classes extending the built-in `Date` (`class Day extends Date`).
//
// The class extends a generated class instead, written in TypeScript next to it, that holds a
// real `Date` in a private field. The class is then an ordinary class: fields, methods, getters,
// overriding, `super`, `instanceof` and identity work as for any hierarchy, and `util.inspect`
// shows its objects as Node.js shows them (`Day 2024-01-02T00:00:00.000Z`, then the own
// fields). Around it this rewrite writes what the class takes from `Date`:
//
// - a member of `Date` used on an instance reads the held Date (`day.getTime()` becomes
//   `day.__tsrDate().getTime()`), unless a class of the family declares it, in which case the
//   generated class forwards it and calls dispatch;
// - `new Day(…)` and `super(…)` reaching `Date`'s constructor make the Date (`new Day(new Date(…))`);
// - arithmetic, comparisons, `+`, templates, `String` and `Number` convert the instance as
//   JavaScript does (`valueOf`, `toString`);
// - where a `Date` is expected, the instance gives its held Date, so changes through either
//   name are seen by both. That reference is no longer the instance: the program is refused when
//   something could tell (an override the Date reference would not call, printing it, testing it
//   with `instanceof` of the class).
import ts from 'typescript';
import { isDateDeclarationFile } from './host.mjs';
import { emitNode } from './source-edits.mjs';

const K = ts.SyntaxKind;
const ARITHMETIC = new Set([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken,
  K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken,
  K.MinusEqualsToken, K.AsteriskEqualsToken, K.SlashEqualsToken, K.PercentEqualsToken, K.AsteriskAsteriskEqualsToken]);
const CONCATENATION = new Set([K.PlusToken, K.PlusEqualsToken]);
const EQUALITY = new Set([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken]);
// The members a generated class can forward to its Date, for calls that must dispatch to an
// override: those without parameters.
const TEXT_MEMBERS = ['toString', 'toISOString', 'toDateString', 'toTimeString', 'toUTCString'];
const NUMBER_MEMBERS = ['valueOf', 'getTime', 'getTimezoneOffset', ...['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes',
  'Seconds', 'Milliseconds'].flatMap(part => [`get${part}`, `getUTC${part}`])];
const STATICS = new Set(['now', 'parse', 'UTC']);

export function hasDateSubclasses(text) {
  return /\bextends\s+Date\b/u.test(text);
}

export function lowerDateSubclasses({ program, checker, files, fail, edits, fresh }) {
  // The compiler's own declarations add members to Date.
  const isLibrary = node => program.isSourceFileDefaultLibrary(node.getSourceFile()) || isDateDeclarationFile(node.getSourceFile())
    || /[\\/]node_modules[\\/]@types[\\/]node[\\/]/u.test(node.getSourceFile().fileName);
  const libraryOnly = symbol => Boolean(symbol?.declarations?.length) && symbol.declarations.every(isLibrary);
  const extendsClause = node => node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
  const nameOf = member => member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
    || ts.isPrivateIdentifier(member.name)) ? member.name.text : undefined;
  const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));

  const classes = [];
  const roots = [];
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        classes.push(node);
        const target = extendsClause(node)?.expression;
        if (target && ts.isIdentifier(target) && target.text === 'Date' && libraryOnly(checker.getSymbolAtLocation(target))) {
          roots.push({ node, target });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!roots.length) return false;
  const classSymbol = node => node.name ? checker.getSymbolAtLocation(node.name)
    : ts.isVariableDeclaration(node.parent) ? checker.getSymbolAtLocation(node.parent.name) : undefined;
  const declarationOf = new Map();
  for (const node of classes) {
    if (node.symbol) declarationOf.set(node.symbol, node);
    const binding = classSymbol(node);
    if (binding) declarationOf.set(binding, node);
  }
  const resolved = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const classAt = expression => {
    const symbol = resolved(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expression) ? expression.name : expression));
    return symbol && (declarationOf.get(symbol) ?? symbol.declarations?.find(decl => ts.isClassLike(decl)));
  };
  // The class extending Date a class descends from, if any, and each class's base.
  const familyOf = new Map(roots.map(root => [root.node, root]));
  const baseOfClass = new Map();
  const rootOf = node => {
    if (familyOf.has(node)) return familyOf.get(node);
    familyOf.set(node, undefined);
    const heritage = extendsClause(node);
    const base = heritage && classAt(heritage.expression);
    let root;
    if (base && ts.isClassLike(base)) {
      root = rootOf(base);
      baseOfClass.set(node, base);
    }
    familyOf.set(node, root);
    return root;
  };
  for (const node of classes) rootOf(node);
  for (const root of roots) {
    const heritage = extendsClause(root.node);
    const base = baseOfClass.get(root.node);
    if (base || heritage.typeArguments?.length) fail(heritage, 'unsupported extends clause of a class extending Date');
  }
  const family = classes.filter(node => familyOf.get(node));
  const chain = node => {
    const list = [];
    for (let current = node; current; current = baseOfClass.get(current)) list.push(current);
    return list;
  };
  const labelOf = node => node?.name?.text ?? (node && ts.isVariableDeclaration(node.parent) ? node.parent.name.getText() : 'a class');

  const dateSymbol = checker.resolveName('Date', undefined, ts.SymbolFlags.Type, false);
  const dateMembers = new Set([...dateSymbol.members?.keys() ?? []].map(String).filter(name => !name.startsWith('__')));
  for (const declaration of dateSymbol.declarations) {
    for (const member of declaration.members ?? []) if (nameOf(member)) dateMembers.add(nameOf(member));
  }
  dateMembers.add('valueOf');
  dateMembers.add('toString');

  // The `Date` members classes of the family declare.
  const overridden = new Map();
  const fieldful = [];
  for (const node of family) {
    for (const member of node.members) {
      if (member.name && ts.isComputedPropertyName(member.name)) {
        const text = member.name.expression.getText();
        if (/^Symbol\.(toPrimitive|toStringTag)$/u.test(text)) fail(member, `[${text}] of a class extending Date is unsupported`);
        continue;
      }
      if (isStatic(member)) continue;
      if (ts.isPropertyDeclaration(member) && !(member.name && ts.isPrivateIdentifier(member.name))) fieldful.push(node);
      if (ts.isConstructorDeclaration(member)) {
        if (member.parameters.some(parameter => parameter.modifiers?.length)) fieldful.push(node);
        continue;
      }
      const name = nameOf(member);
      if (!name || !dateMembers.has(name)) continue;
      if (ts.isPropertyDeclaration(member)) fail(member, `a field named ${name} in a class extending Date is unsupported`);
      if (!overridden.has(name)) overridden.set(name, node);
    }
  }
  const declaresInChain = (node, name) => chain(node).some(current => current.members.some(member => !isStatic(member) && nameOf(member) === name));
  const declaresStatic = (node, name) => chain(node).some(current => current.members.some(member => isStatic(member) && nameOf(member) === name));

  // Whether Date.prototype.toJSON would call a member the program declares (it takes the
  // number `valueOf` gives, then calls `toISOString`).
  const ownToJson = () => overridden.has('toISOString') || overridden.has('valueOf');
  // The forwarding members the generated classes need.
  const needed = new Set();
  const forward = (name, node) => {
    if (name === 'toJSON') {
      if (ownToJson()) { needed.add('toISOString'); needed.add('valueOf'); }
    } else if (!TEXT_MEMBERS.includes(name) && !NUMBER_MEMBERS.includes(name)) {
      fail(node, `${name} of a class extending Date is overridden in one class and used through a class that inherits Date's, which is unsupported`);
    }
    needed.add(name);
  };

  // The class extending Date whose instances a type describes (not the class itself).
  const instanceOf = type => {
    const symbol = type.symbol;
    if (!symbol || type.objectFlags & ts.ObjectFlags.Anonymous) return undefined;
    const declaration = declarationOf.get(symbol) ?? symbol.declarations?.find(decl => ts.isClassLike(decl));
    return declaration && familyOf.get(declaration) ? declaration : undefined;
  };
  // What a type's values may be.
  const classify = (type, out = { family: new Set(), date: false, null: false, undefined: false, unknown: false, other: [] }, seen = new Set()) => {
    if (!type || seen.has(type)) return out;
    seen.add(type);
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) out.unknown = true;
    else if (type.flags & ts.TypeFlags.Null) out.null = true;
    else if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) out.undefined = true;
    else if (type.isUnion()) for (const part of type.types) classify(part, out, seen);
    else if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(type);
      if (constraint && constraint !== type) classify(constraint, out, seen);
      else out.other.push(type);
    } else {
      const declaration = instanceOf(type);
      if (declaration) out.family.add(declaration);
      else if (type.symbol === dateSymbol) out.date = true;
      else if (type.isIntersection()) for (const part of type.types) classify(part, out, seen);
      else out.other.push(type);
    }
    return out;
  };
  const typeOf = node => checker.getTypeAtLocation(node);
  const classified = node => classify(typeOf(node));
  // Whether a value of `type` may hold a value `test` accepts, in its elements, type arguments
  // or properties.
  const holds = (type, test, depth = 0, seen = new Set()) => {
    if (!type || seen.has(type) || depth > 4) return false;
    seen.add(type);
    if (type.isUnion() || type.isIntersection()) return type.types.some(part => holds(part, test, depth, seen));
    if (test(type)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    if (type.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(type).some(part => holds(part, test, depth + 1, seen))) return true;
    if ([ts.IndexKind.String, ts.IndexKind.Number].some(kind => holds(checker.getIndexTypeOfType(type, kind), test, depth + 1, seen))) return true;
    if (type.symbol && libraryOnly(type.symbol)) return false;
    return checker.getPropertiesOfType(type).some(property => !(property.valueDeclaration && isLibrary(property.valueDeclaration))
      && !(property.flags & ts.SymbolFlags.Method) && holds(checker.getTypeOfSymbol(property), test, depth + 1, seen));
  };
  const holdsFamily = type => holds(type, part => Boolean(instanceOf(part)));
  const holdsDate = type => holds(type, part => part.symbol === dateSymbol);
  // A printed value of a type parameter may be a Date.
  const mayShowDate = type => holds(type, part => part.symbol === dateSymbol || Boolean(part.flags & ts.TypeFlags.TypeParameter));

  // Uses of Date references (not instances of the family) that an instance given as one would
  // answer differently.
  const uses = new Set();
  const upcasts = [];
  const printed = [];
  const reflected = [];
  const tested = [];
  const constructorReads = [];
  let consoleValue = false;
  let dateAsUnknown = false;
  const use = name => {
    uses.add(name);
    if (name === 'toJSON') { uses.add('toISOString'); uses.add('valueOf'); }
  };

  const replacements = new Map();
  const wraps = new Map();
  const wrap = (node, fn) => {
    if (!wraps.has(node)) wraps.set(node, []);
    wraps.get(node).push(fn);
  };
  const override = node => {
    const custom = replacements.get(node);
    const list = wraps.get(node);
    if (!custom && !list) return undefined;
    let text = custom ? custom() : emitNode(node, child => child === node ? undefined : override(child));
    for (const fn of list ?? []) text = fn(text);
    return text;
  };
  const inner = node => override(node) ?? emitNode(node, override);
  const primary = node => ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isCallExpression(node)
    || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isParenthesizedExpression(node)
    || ts.isNewExpression(node) || ts.isNonNullExpression(node);
  // `.__tsrDate()` (or a conversion) of the value `node` gives.
  const call = (node, name, optional = false) => wrap(node, text => `${primary(node) ? text : `(${text})`}${optional ? '?.' : '.'}${name}()`);
  // The held Date of `node`, whose value may be `null` or `undefined`.
  const giveDate = (node, found, name = '__tsrDate') => {
    if (found.null) {
      const stable = expression => ts.isIdentifier(expression) || expression.kind === K.ThisKeyword
        || ts.isPropertyAccessExpression(expression) && stable(expression.expression);
      if (!stable(node) || found.undefined) fail(node, 'give an instance of a class extending Date that may be null to a Date through a variable of type `T | null`');
      wrap(node, text => `(${text} === null ? null : ${text}.${name}())`);
    } else call(node, name, found.undefined);
  };

  // A numeric conversion (`valueOf`) or a string one (`toString`) of an operand. `beside` is the
  // other operand of a comparison, which compares two Dates as it is.
  const convert = (node, string, beside) => {
    const found = classified(node);
    if (!found.family.size) {
      if (found.date) use(string ? 'toString' : 'valueOf');
      else if (holdsFamily(typeOf(node))) { if (string) forward('toString', node); }
      else if (string && holdsDate(typeOf(node))) use('toString');
      return;
    }
    if (found.other.length || found.null || found.undefined || found.unknown) {
      // The compiled conversion of the whole value calls the class's members.
      forward(string ? 'toString' : 'valueOf', node);
      return;
    }
    const member = string ? 'toString' : 'valueOf';
    const other = beside && classified(beside);
    if (overridden.has(member)) {
      forward(member, node);
      call(node, member);
    } else if (other?.date && !other.family.size) call(node, '__tsrDate');
    else call(node, string ? '__tsrDate().toString' : '__tsrDate().getTime');
  };

  const consoleLike = expression => ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
    && (expression.expression.text === 'console' && libraryOnly(checker.getSymbolAtLocation(expression.expression)));
  const isUtil = expression => ['inspect', 'format'].includes((ts.isPropertyAccessExpression(expression) ? expression.name : expression).text)
    && Boolean(checker.getResolvedSignature(expression.parent)?.declaration?.getSourceFile().fileName.includes('util'));
  const isJsonStringify = expression => ts.isPropertyAccessExpression(expression) && expression.name.text === 'stringify'
    && ts.isIdentifier(expression.expression) && expression.expression.text === 'JSON';
  // Object's functions reading own properties, which an instance has as any object of its class.
  const listsProperties = callee => ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    && callee.expression.text === 'Object' && ['keys', 'values', 'entries', 'hasOwn', 'getOwnPropertyNames'].includes(callee.name.text);
  // The call printing, serializing or listing the value `node` is part of.
  const sinkOf = node => {
    let current = node;
    for (;;) {
      const parent = current.parent;
      if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isSpreadElement(parent)
          || ts.isSpreadAssignment(parent) || ts.isParenthesizedExpression(parent) || ts.isShorthandPropertyAssignment(parent)
          || ts.isPropertyAssignment(parent) && parent.initializer === current
          || ts.isConditionalExpression(parent) && parent.condition !== current) {
        current = parent;
        continue;
      }
      if (ts.isCallExpression(parent) && parent.arguments.includes(current)) {
        const callee = parent.expression;
        if (consoleLike(callee) || isJsonStringify(callee) || listsProperties(callee)
            || (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && isUtil(callee)
            || ts.isIdentifier(callee) && ['String', 'Number', 'isNaN', 'isFinite'].includes(callee.text)) return parent;
      }
      return undefined;
    }
  };
  // Library functions that only read the time of the Date they are given.
  const copiesTime = node => {
    let current = node;
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    if (ts.isNewExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'Date'
        && libraryOnly(checker.getSymbolAtLocation(parent.expression))) return 'copy';
    if (ts.isCallExpression(parent) && parent.arguments.includes(current) && ts.isPropertyAccessExpression(parent.expression)
        && ['format', 'formatToParts', 'formatRange', 'formatRangeToParts'].includes(parent.expression.name.text)
        && libraryOnly(checker.getSymbolAtLocation(parent.expression.name))) return 'format';
    return undefined;
  };

  // A value reaching a place of another type.
  const flow = (node, contextual, replace) => {
    const type = typeOf(node);
    const found = classify(type);
    const expected = classify(contextual);
    if (!found.family.size) {
      if (found.date && !found.unknown && expected.family.size && !expected.date && !expected.other.length) {
        fail(node, `a Date cannot be used where ${labelOf([...expected.family][0])} is expected; make one: new ${labelOf([...expected.family][0])}(date)`);
      }
      if (found.date && expected.unknown && !sinkOf(node)) dateAsUnknown = true;
      if (!holdsFamily(type)) return;
      // Arrays, Maps, records: every position holding an instance must take one.
      if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return;
      if (expected.unknown) {
        if (!sinkOf(node)) fail(node, 'storing instances of a class extending Date as unknown or any is unsupported');
        return;
      }
      if (upcastsInside(type, contextual)) {
        fail(node, 'instances of a class extending Date inside an array, a Map or another object cannot be used as Dates; convert each one (days.map(day => new Date(day)) copies them)');
      }
      return;
    }
    if (expected.family.size) return;
    if (expected.unknown || expected.other.some(part => part.flags & ts.TypeFlags.Object && !part.getProperties().length
        || part.flags & ts.TypeFlags.NonPrimitive)) {
      if (!expected.date && !sinkOf(node)) fail(node, 'storing an instance of a class extending Date as unknown, any or object is unsupported');
      return;
    }
    if (!expected.date) return;
    // Code outside the compiled modules (a package) could tell the Date from the instance.
    let argument = node;
    while (ts.isParenthesizedExpression(argument.parent)) argument = argument.parent;
    if (ts.isCallExpression(argument.parent) || ts.isNewExpression(argument.parent)) {
      const declaration = checker.getResolvedSignature(argument.parent)?.declaration;
      if (declaration?.getSourceFile().isDeclarationFile && !isLibrary(declaration)) {
        fail(node, 'an instance of a class extending Date cannot be given to a package as a Date; copy it with new Date(x)');
      }
    }
    const consumed = copiesTime(node);
    const name = consumed === 'format' && overridden.has('valueOf') ? 'valueOf' : '__tsrDate';
    if (name === 'valueOf') forward('valueOf', node);
    if (!consumed) upcasts.push({ node, class: [...found.family][0] });
    if (replace) replace(name);
    else giveDate(node, found, name);
  };
  const upcastsInside = (type, contextual, depth = 0) => {
    if (!contextual || depth > 3 || type === contextual) return false;
    const found = classify(type);
    const expected = classify(contextual);
    if (found.family.size) return expected.date && !expected.family.size;
    const parts = found.other;
    return parts.some(part => expected.other.some(target => {
      if (part === target) return false;
      if (part.objectFlags & ts.ObjectFlags.Reference && target.objectFlags & ts.ObjectFlags.Reference) {
        const own = checker.getTypeArguments(part);
        const wanted = checker.getTypeArguments(target);
        if (wanted.length && own.some((argument, at) => upcastsInside(argument, wanted[at], depth + 1))) return true;
      }
      return checker.getPropertiesOfType(target).some(property => {
        const mine = property.valueDeclaration && !isLibrary(property.valueDeclaration) && checker.getPropertyOfType(part, property.name);
        return mine && upcastsInside(checker.getTypeOfSymbol(mine), checker.getTypeOfSymbol(property), depth + 1);
      });
    }));
  };
  const contextualOf = node => {
    let current = node;
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    if ((ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent) || ts.isSatisfiesExpression(parent))
        && !(ts.isTypeReferenceNode(parent.type) && parent.type.typeName.getText() === 'const')) {
      return checker.getTypeFromTypeNode(parent.type);
    }
    return checker.getContextualType(node) ?? mixedWith(current);
  };
  // An element or branch beside a Date, with no type written: the whole holds Dates.
  const mixedWith = node => {
    const parent = node.parent;
    let siblings;
    if (ts.isArrayLiteralExpression(parent)) siblings = parent.elements.filter(element => !ts.isSpreadElement(element));
    else if (ts.isConditionalExpression(parent) && parent.condition !== node) siblings = [parent.whenTrue, parent.whenFalse];
    else if (ts.isBinaryExpression(parent)
        && [K.BarBarToken, K.QuestionQuestionToken].includes(parent.operatorToken.kind)) siblings = [parent.left, parent.right];
    const date = siblings?.find(sibling => {
      const found = classified(sibling);
      return sibling !== node && found.date && !found.family.size;
    });
    if (!date || !classified(node).family.size) return undefined;
    // TypeScript may type the whole as the class, which a plain Date is structurally.
    let whole = typeOf(parent);
    if (ts.isArrayLiteralExpression(parent)) whole = checker.isArrayType(whole) ? checker.getTypeArguments(whole)[0] : undefined;
    if (whole && classify(whole).family.size) {
      fail(node, 'Dates beside instances of a class extending Date need a declared type: write const all: Date[] = [...], or convert each to the class');
    }
    return checker.getNonNullableType(typeOf(date));
  };
  for (const file of files) {
    (function visit(node) {
      // Members of Date on instances of the family (and uses of Date references).
      if (ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name)) {
        const name = node.name.text;
        const receiver = node.expression;
        const superCall = receiver.kind === K.SuperKeyword;
        const found = superCall ? undefined : classified(receiver);
        const enclosing = superCall ? ts.findAncestor(node, ts.isClassLike) : undefined;
        const targets = superCall ? (familyOf.get(enclosing) ? [baseOfClass.get(enclosing)] : []) : [...found.family];
        if (targets.length && found?.date) {
          fail(receiver, 'a value that may be a Date or an instance of a class extending Date: declare it as Date (const all: Date[] = [...])');
        }
        if (targets.length && dateMembers.has(name)) {
          const declaring = targets.filter(target => target && declaresInChain(target, name));
          if (declaring.length === targets.length) {
            // The class's own member.
          } else if (superCall && name === 'toJSON' && ownToJson()) {
            // (As below: Date's toJSON calls the class's own members.)
            if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) fail(node, 'toJSON of a class extending Date is only called here');
            forward('toJSON', node.name);
            replacements.set(node.parent, () => '(Number.isFinite(this.valueOf()) ? this.toISOString() : null)');
          } else if (!superCall && (overridden.has(name) || name === 'toJSON' && ownToJson())) {
            forward(name, node.name);
          } else if (superCall && declaring.length) {
            // Unreachable for a single base class.
          } else {
            const dot = node.questionDotToken ? '?.' : '.';
            replacements.set(node, () => superCall ? `this.__tsrDate().${name}`
              : `${primary(receiver) ? inner(receiver) : `(${inner(receiver)})`}${dot}__tsrDate().${name}`);
          }
        } else if (!targets.length && found?.date && dateMembers.has(name)) use(name);
        else if (!targets.length && found?.date && name === 'constructor') constructorReads.push(node);
        if (consoleLike(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) consoleValue = true;
        if ((name === 'join' || name === 'toString') && found && !found.family.size && checker.isArrayType(typeOf(receiver))) {
          if (holdsFamily(typeOf(receiver))) forward('toString', node);
          else if (holdsDate(typeOf(receiver))) use('toString');
        }
        // Date.now and Date's other static methods through a class of the family.
        if (STATICS.has(name) && (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver))) {
          const declared = classAt(receiver);
          if (declared && familyOf.get(declared) && !found.family.size && !declaresStatic(declared, name)) {
            replacements.set(node, () => `Date.${name}`);
          }
        }
      }
      // `days.map(String)`: the function converts each instance it is given.
      if (ts.isIdentifier(node) && (node.text === 'String' || node.text === 'Number')
          && !(ts.isCallExpression(node.parent) && node.parent.expression === node) && libraryOnly(checker.getSymbolAtLocation(node))) {
        const [parameter] = checker.getContextualType(node)?.getCallSignatures()[0]?.parameters ?? [];
        if (parameter && holdsFamily(checker.getTypeOfSymbolAtLocation(parameter, node))) forward(node.text === 'String' ? 'toString' : 'valueOf', node);
      }
      if (ts.isElementAccessExpression(node) && classified(node.expression).family.size) {
        fail(node, 'element access on an instance of a class extending Date is unsupported; use its members by name');
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (ARITHMETIC.has(operator)) { convert(node.left, false, node.right); convert(node.right, false, node.left); }
        else if (CONCATENATION.has(operator)) {
          const left = classified(node.left);
          const right = classified(node.right);
          // Only `+` of an object converts it; numbers and strings stay.
          if (left.family.size || left.date || holdsFamily(typeOf(node.left))) convert(node.left, true);
          if (right.family.size || right.date || holdsFamily(typeOf(node.right))) convert(node.right, true);
        } else if (EQUALITY.has(operator)) {
          const left = classified(node.left);
          const right = classified(node.right);
          if (left.family.size && right.date && !right.family.size) giveDate(node.left, left);
          if (right.family.size && left.date && !left.family.size) giveDate(node.right, right);
        } else if (operator === K.InstanceOfKeyword && ts.isIdentifier(node.right)) {
          const left = classified(node.left);
          if (node.right.text === 'Date' && libraryOnly(checker.getSymbolAtLocation(node.right))) {
            if (left.family.size) {
              // Every instance is a Date; `null` and `undefined` are not.
              if (left.other.length || left.date) fail(node, 'instanceof Date of a value that may be an instance of a class extending Date or something else is unsupported');
              const dot = left.null || left.undefined ? '?.' : '.';
              replacements.set(node, () => `${primary(node.left) ? inner(node.left) : `(${inner(node.left)})`}${dot}__tsrDate() instanceof Date`);
            }
          } else {
            const declared = classAt(node.right);
            if (declared && familyOf.get(declared) && left.date) tested.push(node);
          }
        }
      }
      if (ts.isPrefixUnaryExpression(node) && [K.PlusToken, K.MinusToken, K.TildeToken].includes(node.operator)) convert(node.operand, false);
      if (ts.isTemplateSpan(node) && !ts.isTaggedTemplateExpression(node.parent.parent)) convert(node.expression, true);
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = node.expression;
        const global = ts.isIdentifier(callee) && libraryOnly(checker.getSymbolAtLocation(callee)) ? callee.text : undefined;
        const [first] = node.arguments ?? [];
        if (first && ts.isCallExpression(node)) {
          if (global === 'String') convert(first, true);
          if (global === 'Number' || global === 'isNaN' || global === 'isFinite') convert(first, false);
        }
        if (isJsonStringify(callee)) {
          if (first && holdsDate(typeOf(first))) use('toJSON');
        }
        const printing = consoleLike(callee) || (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) && ts.isCallExpression(node) && isUtil(callee);
        if (printing) for (const argument of node.arguments) printed.push(argument);
        const compared = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
        if (['isDeepStrictEqual', 'deepStrictEqual', 'notDeepStrictEqual', 'deepEqual', 'notDeepEqual'].includes(compared)
            && node.arguments?.some(argument => holdsDate(typeOf(argument)))) tested.push(node);
        if (consoleLike(callee) && callee.name.text === 'table' && first && holdsFamily(typeOf(first))) {
          fail(node, 'console.table of instances of a class extending Date is unsupported');
        }
        if (global === 'structuredClone' && first && holdsFamily(typeOf(first))) {
          fail(node, 'structuredClone of an instance of a class extending Date is unsupported');
        }
        const method = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object'
          && libraryOnly(checker.getSymbolAtLocation(callee.expression)) ? callee.name.text : undefined;
        if (method && ['keys', 'values', 'entries', 'assign', 'getOwnPropertyNames', 'hasOwn'].includes(method)) {
          for (const argument of node.arguments) if (classified(argument).date) reflected.push(argument);
        }
        // `new Day(…)` and `super(…)` reaching Date's constructor.
        const superCall = callee.kind === K.SuperKeyword;
        if (ts.isNewExpression(node) || superCall) {
          const declaration = checker.getResolvedSignature(node)?.declaration;
          const enclosing = superCall ? ts.findAncestor(node, ts.isClassLike) : undefined;
          const constructed = superCall ? enclosing : [...classify(typeOf(node)).family][0];
          if (constructed && familyOf.get(constructed) && (!declaration || isLibrary(declaration))) {
            const args = [...node.arguments ?? []];
            if (args.some(ts.isSpreadElement)) fail(node, "spread arguments to Date's constructor through a class extending Date are unsupported");
            if (!superCall && callee.kind === K.ThisKeyword
                && family.some(cls => cls.members.some(ts.isConstructorDeclaration))) {
              fail(node, 'new this(...) in a class extending Date, where a class of the hierarchy has a constructor, is unsupported');
            }
            replacements.set(node, () => {
              const date = `new Date(${args.map(inner).join(', ')})`;
              if (superCall) return `super(${date})`;
              const typeArguments = node.typeArguments ? `<${node.typeArguments.map(type => type.getText()).join(', ')}>` : '';
              return `new ${inner(callee)}${typeArguments}(${date})`;
            });
          }
        }
      }
      if (ts.isThrowStatement(node) && node.expression && holdsFamily(typeOf(node.expression))) {
        fail(node, 'throwing an instance of a class extending Date is unsupported');
      }
      if (ts.isForInStatement(node) && classified(node.expression).date) reflected.push(node.expression);
      if (ts.isSpreadAssignment(node) && classified(node.expression).date) reflected.push(node.expression);
      if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && classify(checker.getTypeFromTypeNode(node.type)).family.size
          && classified(node.expression).date) tested.push(node);
      // Values reaching places of other types.
      if (ts.isShorthandPropertyAssignment(node)) {
        const object = checker.getContextualType(node.parent);
        const property = object && checker.getPropertyOfType(checker.getNonNullableType(object), node.name.text);
        if (property) {
          flow(node.name, checker.getTypeOfSymbol(property), name => {
            const found = classified(node.name);
            replacements.set(node, () => `${node.name.text}: ${node.name.text}${found.undefined ? '?.' : '.'}${name}()`);
          });
        }
      }
      const value = ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isNewExpression(node) || ts.isCallExpression(node)
        || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isAwaitExpression(node);
      if (value && ts.isExpressionNode?.(node) !== false && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !ts.isTypeNode(node.parent) && !ts.isHeritageClause(node.parent.parent ?? node.parent)
          && !ts.isShorthandPropertyAssignment(node.parent) && !(ts.isDeclaration(node.parent) && node.parent.name === node)) {
        // `x!` and `(x)` are the value the surrounding code takes.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent) || ts.isNonNullExpression(outer.parent)) outer = outer.parent;
        const contextual = contextualOf(outer);
        // An operand converted above is no longer the instance.
        if (contextual && !wraps.has(node)) flow(outer, contextual);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // JSON.stringify, `%j` and Response.json serialize an instance as its Date.
  forward('toJSON', roots[0].node);

  if (upcasts.length) {
    const [{ node, class: declared }] = upcasts;
    const label = labelOf(declared);
    const refuse = reason => fail(node, `${label} is used here as a Date, which would no longer be the ${label}: ${reason}`);
    for (const [name] of overridden) {
      if (uses.has(name)) refuse(`the program uses ${name} of a Date, which would not call the ${name} ${labelOf(overridden.get(name))} declares`);
    }
    if (consoleValue || printed.some(argument => mayShowDate(typeOf(argument)) || dateAsUnknown && classified(argument).unknown)) {
      refuse('the program prints Date values, which Node.js would show with the class name and fields');
    }
    if (tested.length) refuse('the program tests or compares Date values for the class');
    if (constructorReads.length) refuse('the program reads the constructor of a Date');
    if (reflected.length && fieldful.length) refuse('the program lists the properties of Date values');
  }

  // The forwarding members of each generated class. A `toJSON` every concrete class declares
  // needs none; otherwise the declared ones give a string or `null`, as Date's does.
  const forwarders = new Map(roots.map(root => [root.node, new Set(needed)]));
  for (const [root, members] of forwarders) {
    if (!members.has('toJSON')) continue;
    const own = family.filter(node => familyOf.get(node).node === root);
    const concrete = own.filter(node => !node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword));
    if (concrete.every(node => declaresInChain(node, 'toJSON'))) {
      members.delete('toJSON');
      continue;
    }
    for (const node of own) {
      for (const member of node.members) {
        if (isStatic(member) || nameOf(member) !== 'toJSON') continue;
        const signature = ts.isMethodDeclaration(member) && checker.getSignatureFromDeclaration(member);
        const returned = signature && checker.getReturnTypeOfSignature(signature);
        const text = returned && (returned.isUnion() ? returned.types : [returned])
          .every(part => part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Null));
        if (!text || member.parameters.length) {
          fail(member, 'toJSON of a class extending Date, where another class of the hierarchy inherits Date\'s, must take no parameters and return a string or null');
        }
        if (member.type) replacements.set(member.type, () => 'string | null');
        else edits.get(member.getSourceFile()).push({ start: member.parameters.end + 1, end: member.parameters.end + 1, text: ': string | null' });
      }
    }
  }
  // `override` on a member only Date declares has no base member left, unless one forwards it.
  for (const node of family) {
    for (const member of node.members) {
      const modifier = member.modifiers?.find(item => item.kind === K.OverrideKeyword);
      const name = nameOf(member);
      if (modifier && name && dateMembers.has(name) && !forwarders.get(familyOf.get(node).node).has(name)
          && !declaresInChain(baseOfClass.get(node), name)) {
        replacements.set(modifier, () => '');
      }
    }
  }
  for (const root of roots) {
    const { node, target } = root;
    const file = node.getSourceFile();
    root.helper = fresh('__TsrDate');
    replacements.set(target, () => root.helper);
    let statement = node;
    while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
    const at = statement.getStart(file);
    edits.get(file).push({ start: at, end: at, text: dateClass(root.helper, forwarders.get(node), ownToJson()) + '\n', order: -1 });
  }
  for (const file of files) {
    (function visit(node) {
      if (replacements.has(node) || wraps.has(node)) {
        edits.get(file).push({ start: node.getStart(file), end: node.end, text: override(node) });
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return true;
}

function dateClass(name, needed, ownToJson) {
  const members = [...needed].sort().map(member => {
    if (member === 'toJSON') {
      return ownToJson
        ? '  toJSON(): string | null { return Number.isFinite(this.valueOf()) ? this.toISOString() : null; }'
        : '  toJSON(): string | null { return this.#date.toJSON(); }';
    }
    return `  ${member}(): ${TEXT_MEMBERS.includes(member) ? 'string' : 'number'} { return this.#date.${member}(); }`;
  });
  return `abstract class ${name} {
  #date: Date;
  constructor(date: Date) { this.#date = date; }
  __tsrDate(): Date { return this.#date; }
${members.join('\n')}
}`;
}
