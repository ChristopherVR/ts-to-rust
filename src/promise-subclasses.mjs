// Classes extending the built-in `Promise` (`class Tracked<T> extends Promise<T>`).
//
// Node.js constructs the subclass for every `then`, `catch` and `finally` on its objects (the
// species constructor, through NewPromiseCapability), and treats an object of it as a thenable
// wherever a promise is resolved with it: `await`, an async function's `return`,
// `Promise.resolve`, the combinators and a resolving function call its `then` in a
// NewPromiseResolveThenableJob, which constructs the subclass again. That takes two jobs more
// than for a built-in promise.
//
// The class is written as a class of its own around a compiled promise (`#tsr_p`), which the
// compiler's support for class thenables then treats as JavaScript treats the subclass:
//
// - `then(onfulfilled, onrejected)` constructs the class (with an executor, as
//   NewPromiseCapability does) and forwards both callbacks to the inner promise: `await`,
//   returns, resolving functions and combinators call it in a job, as Node.js does.
// - A call `p.then(f)`, `p.catch(r)` or `p.finally(f)` constructs the class first, then
//   registers the callbacks on the inner promise, and the constructed object takes the promise
//   that registration made (`__tsr_adopt`). So each callback runs in the job it runs in Node.js,
//   and a callback returning a thenable is adopted through its `then`. `finally` follows the
//   spec's thenFinally and catchFinally, which construct the class twice more per settlement.
// - `Tracked.resolve(v)` and `Tracked.reject(r)` construct the class and settle it; the
//   combinators, `withResolvers` and `try` construct it as NewPromiseCapability does.
// - `static get [Symbol.species]() { return Promise; }` makes `then`, `catch` and `finally`
//   make built-in promises, as in JavaScript.
// - A class extending such a class is written as a class of its own with the members, the
//   constructor statements and the field initializers of the classes above it (generic methods
//   cannot be overridden in a compiled class hierarchy, and then constructs the class for any
//   value type), so `then` constructs it, as its species.
//
// The constructor must pass its executor straight to `super(executor)`: the executor the class
// is constructed with for `then` then only records the resolving functions, which nothing else
// sees. What cannot be exact fails at conversion: an object of the class where a built-in
// `Promise` (or an object of a class above it) is expected, and a constructor or field
// initializer that could see the object before it is a promise.
import ts from 'typescript';
import { emitNode, emitParts } from './source-edits.mjs';

const K = ts.SyntaxKind;
const INNER = '#tsr_p';
const NOOP = '() => {}';
const PROMISE_STATICS = new Set(['all', 'allSettled', 'any', 'race', 'withResolvers', 'try']);
const COMBINATORS = new Set(['all', 'allSettled', 'any', 'race']);

export function hasPromiseSubclasses(text) {
  return /\bextends\s+Promise\b|\b__tsr_derive\b/u.test(text);
}

export function lowerPromiseSubclasses({ program, checker, files, fail, edits }) {
  const isLibrary = node => program.isSourceFileDefaultLibrary(node.getSourceFile());
  const libraryOnly = symbol => Boolean(symbol?.declarations?.length) && symbol.declarations.every(isLibrary);
  const aliased = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const extendsClause = node => node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
  const isPromise = expression => ts.isIdentifier(expression) && expression.text === 'Promise'
    && libraryOnly(checker.getSymbolAtLocation(expression));

  // ---- The classes.
  const classes = new Map();
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassLike(node)) {
        const heritage = extendsClause(node);
        if (heritage && isPromise(heritage.expression)) {
          if (!ts.isClassDeclaration(node) || !node.name || !ts.isSourceFile(node.parent)) {
            fail(heritage, 'a class extending Promise must be a named class declared at module level');
          }
          classes.set(checker.getSymbolAtLocation(node.name), { node, heritage, file });
        } else if (ts.isClassDeclaration(node) && node.name && node.members.some(member => ts.isMethodDeclaration(member)
            && member.name && ts.isIdentifier(member.name) && member.name.text === '__tsr_derive')) {
          // A class this rewrite wrote: TypeScript typed the results of then, catch and finally
          // as built-in promises, so a call on one of them is found once they have the class's type.
          const speciesPromise = node.members.some(member => member.name && ts.isIdentifier(member.name) && member.name.text === '__tsr_species');
          classes.set(checker.getSymbolAtLocation(node.name), { node, file, written: true, speciesPromise,
            typeParameter: node.typeParameters[0].name.text, statics: new Set() });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!classes.size) return false;
  // Classes extending those classes, parents before children.
  for (let grew = true; grew;) {
    grew = false;
    for (const file of files) {
      (function visit(node) {
        if (ts.isClassLike(node)) {
          const heritage = extendsClause(node);
          const parent = heritage && classes.get(aliased(checker.getSymbolAtLocation(heritage.expression)));
          const symbol = node.name && checker.getSymbolAtLocation(node.name);
          if (parent && !parent.written && !(symbol && classes.has(symbol))) {
            const name = parent.node.name.text;
            if (!ts.isClassDeclaration(node) || !node.name || !ts.isSourceFile(node.parent)) {
              fail(heritage, `a class extending ${name}, a class extending Promise, must be a named class declared at module level`);
            }
            if (file !== parent.file) {
              fail(heritage, `a class extending ${name}, a class extending Promise, must be declared in the module that declares ${name}`);
            }
            classes.set(symbol, { node, heritage, file, parent });
            grew = true;
          }
        }
        ts.forEachChild(node, visit);
      })(file);
    }
  }
  const classOfType = type => {
    if (!type) return undefined;
    const symbol = type.symbol ?? type.aliasSymbol;
    return symbol && classes.get(symbol);
  };
  const mentions = type => {
    if (classOfType(type)) return true;
    if (type.isUnion() || type.isIntersection()) return type.types.some(mentions);
    return false;
  };
  // The class and the classes it extends, from the one extending Promise down.
  const chainOf = info => info.parent ? [...chainOf(info.parent), info] : [info];
  const extendsInfo = (info, ancestor) => Boolean(info) && (info === ancestor || extendsInfo(info.parent, ancestor));

  for (const info of classes.values()) {
    if (info.written) continue;
    const { node, heritage, parent: parentInfo } = info;
    const name = node.name.text;
    const parameter = node.typeParameters?.length === 1 ? node.typeParameters[0] : undefined;
    const argument = heritage.typeArguments?.length === 1 ? heritage.typeArguments[0] : undefined;
    const base = parentInfo ? parentInfo.node.name.text : 'Promise';
    if (!node.typeParameters && argument) {
      // `class N extends Promise<number>`: then constructs N for whatever value its callbacks
      // return, so the class is written generic in its value, `N<__TSR_T = number>`, and `N`
      // still names the objects holding numbers.
      info.valueDefault = argument.getText(info.file);
    } else if (!node.typeParameters && !heritage.typeArguments && parentInfo?.valueDefault) {
      // `class M extends N` of a class N naming its value type holds the same type.
      info.valueDefault = parentInfo.valueDefault;
    } else if (!parameter || parameter.default || !argument || !ts.isTypeReferenceNode(argument) || argument.typeArguments
        || !ts.isIdentifier(argument.typeName) || argument.typeName.text !== parameter.name.text) {
      fail(heritage, `${name} must be generic in its value, as class ${name}<T> extends ${base}<T>, or name one value type, as class ${name} extends ${base}<number>: its then constructs ${name} for the value its callbacks return`);
    }
    if (node.modifiers?.some(modifier => modifier.kind === K.AbstractKeyword || ts.isDecorator(modifier))) {
      fail(node.name, `an abstract or decorated class extending Promise is unsupported`);
    }
    info.typeParameter = info.valueDefault ? '__TSR_T' : parameter.name.text;
    info.statics = new Set();
    // The species: the class itself unless a getter (or one the class inherits) names another.
    info.speciesPromise = parentInfo ? parentInfo.speciesPromise : false;
    info.speciesClass = parentInfo && parentInfo.speciesClass !== parentInfo ? parentInfo.speciesClass : info;
    for (const member of node.members) {
      const key = member.name && (ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name) ? member.name.text : undefined);
      const isStatic = member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
      if (member.name && ts.isComputedPropertyName(member.name)) {
        const expression = member.name.expression;
        const species = ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
          && expression.expression.text === 'Symbol' && expression.name.text === 'species';
        if (species && isStatic && ts.isGetAccessorDeclaration(member)) {
          const statements = member.body?.statements ?? [];
          const returned = statements.length === 1 && ts.isReturnStatement(statements[0]) && statements[0].expression;
          const named = returned && ts.isIdentifier(returned) && classes.get(aliased(checker.getSymbolAtLocation(returned)));
          if (returned && isPromise(returned)) {
            info.speciesPromise = true;
            info.speciesClass = info;
            info.species = member;
            continue;
          }
          if (named && extendsInfo(info, named)) {
            info.speciesPromise = false;
            info.speciesClass = named;
            info.species = member;
            continue;
          }
        }
        fail(member.name, `${name}: computed members other than static get [Symbol.species]() { return Promise; } (or a class ${name} is or extends) are unsupported in a class extending Promise`);
      }
      if (key && (['then', 'catch', 'finally'].includes(key) && !isStatic || /^#?__tsr/u.test(key) || key === INNER)) {
        fail(member.name, `${name}: overriding ${key} of Promise is unsupported`);
      }
      if (key && isStatic && (['resolve', 'reject'].includes(key) || PROMISE_STATICS.has(key))) {
        fail(member.name, `${name}: redefining the static ${key} of Promise is unsupported`);
      }
      if (ts.isPropertyDeclaration(member) && !isStatic && member.initializer) {
        // A field initializer runs after super(executor), once the object is a promise.
        (function visit(child) {
          if (child.kind === K.ThisKeyword) fail(child, `${name}: a field initializer of a class extending Promise cannot use this`);
          if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) ts.forEachChild(child, visit);
        })(member.initializer);
        if (!ts.isIdentifier(member.name)) fail(member.name, `${name}: fields of a class extending Promise need plain names`);
      }
      if (parentInfo) {
        // The class is written with the members of the classes it extends (see classText).
        if (key && key.startsWith('#') && chainOf(parentInfo).some(ancestor => ancestor.node.members.some(other => other.name?.getText() === key))) {
          fail(member.name, `${name}: a private name of a class it extends (${key}) is unsupported`);
        }
        (function visit(child) {
          if (child.kind === K.SuperKeyword && !(ts.isCallExpression(child.parent) && child.parent.expression === child)) {
            fail(child, `${name}: super members in a class extending ${base}, a class extending Promise, are unsupported`);
          }
          ts.forEachChild(child, visit);
        })(member);
      }
    }
    if (parentInfo && info.speciesPromise !== parentInfo.speciesPromise) {
      fail(info.species ?? node.name, `${name}: a species that is Promise in one of ${name} and ${base} but not the other is unsupported`);
    }
    const ctor = node.members.find(ts.isConstructorDeclaration);
    if (ctor) {
      const [executor, ...others] = ctor.parameters;
      if (!executor || others.length || !ts.isIdentifier(executor.name) || executor.dotDotDotToken || executor.initializer
          || ts.getModifiers(executor)?.length) {
        fail(ctor, `${name}: the constructor of a class extending Promise must take its executor alone and pass it to super(executor)`);
      }
      const statements = ctor.body?.statements ?? [];
      const at = statements.findIndex(statement => ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
        && statement.expression.expression.kind === K.SuperKeyword);
      const call = at >= 0 && statements[at].expression;
      const executorSymbol = checker.getSymbolAtLocation(executor.name);
      if (!call || call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0])
          || checker.getSymbolAtLocation(call.arguments[0]) !== executorSymbol) {
        fail(ctor, `${name}: the constructor of a class extending Promise must pass its executor unchanged to super(executor) (its then constructs ${name} with an executor that records the resolving functions)`);
      }
      // The object the constructor makes for then is never settled through its executor: it
      // takes the promise then made instead, so the constructor must not let it escape.
      statements.forEach((statement, index) => (function visit(child) {
        if (ts.isIdentifier(child) && child !== executor.name && checker.getSymbolAtLocation(child) === executorSymbol
            && child !== call.arguments[0]) {
          fail(child, `${name}: the constructor may only pass its executor to super(executor)`);
        }
        if (child.kind === K.ThisKeyword) {
          if (index < at) fail(child, `${name}: this before super(executor)`);
          const parent = child.parent;
          if (!ts.isPropertyAccessExpression(parent) || parent.expression !== child || ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
            fail(child, `${name}: the constructor of a class extending Promise may only read and write fields of this (the objects then makes must not escape before they hold their promise)`);
          }
        }
        if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) ts.forEachChild(child, visit);
      })(statement));
      info.ctor = { ctor, executor: executor.name.text, at };
    }
    if (parentInfo) {
      // The constructors and field initializers of the classes it extends run in this class's
      // constructor body: a declaration in one could hide a name another uses.
      const declaring = chainOf(info).find(level => level.ctor?.ctor.body.statements.some(statement => ts.isVariableStatement(statement)
        || ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)));
      if (declaring) {
        fail(declaring.ctor.ctor, `${name}: declarations in the constructor of ${declaring.node.name.text}, which ${name} is or extends, are unsupported (the constructors of a class extending a class that extends Promise run in one body)`);
      }
    }
    // The field initializers run inside the constructor body, after super(executor): a name the
    // constructor declares (or its executor) would hide the one an initializer reads.
    const ctorNames = new Set();
    for (const level of chainOf(info)) {
      if (!level.ctor) continue;
      ctorNames.add(level.ctor.executor);
      for (const statement of level.ctor.ctor.body.statements) {
        if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) ctorNames.add(statement.name.text);
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) (function names(binding) {
            if (ts.isIdentifier(binding)) ctorNames.add(binding.text);
            else for (const element of binding.elements) if (!ts.isOmittedExpression(element)) names(element.name);
          })(declaration.name);
        }
      }
    }
    for (const level of chainOf(info)) {
      for (const member of level.node.members) {
        if (!ts.isPropertyDeclaration(member) || !member.initializer || member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)) continue;
        const initializer = member.initializer;
        (function visit(child) {
          if (ts.isIdentifier(child) && ctorNames.has(child.text)
              && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)
              && !((ts.isPropertyAssignment(child.parent) || ts.isMethodDeclaration(child.parent) || ts.isPropertyDeclaration(child.parent)) && child.parent.name === child)) {
            const symbol = ts.isShorthandPropertyAssignment(child.parent) ? checker.getShorthandAssignmentValueSymbol(child.parent)
              : checker.getSymbolAtLocation(child);
            const inside = symbol?.declarations?.length && symbol.declarations.every(decl => decl.pos >= initializer.pos && decl.end <= initializer.end
              && decl.getSourceFile() === initializer.getSourceFile());
            if (!inside) {
              fail(child, `${name}: the field initializer reads ${child.text}, a name the constructor of ${level === info ? name : level.node.name.text} also declares (the initializers run in the constructor body, where that declaration would hide it); rename one of them`);
            }
          }
          ts.forEachChild(child, visit);
        })(initializer);
      }
    }
  }

  // ---- Uses of the classes and their objects.
  const stableReceiver = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    if (ts.isIdentifier(node) || node.kind === K.ThisKeyword) return true;
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
    // A field (no getter runs): reading it twice reads the same object.
    const symbol = checker.getSymbolAtLocation(node.name);
    return Boolean(symbol && symbol.flags & ts.SymbolFlags.Property && !(symbol.flags & ts.SymbolFlags.Accessor)
      && symbol.declarations?.every(decl => ts.isPropertyDeclaration(decl) || ts.isParameter(decl)))
      && stableReceiver(node.expression);
  };
  const thenable = type => Boolean(type && (checker.getPromisedTypeOfPromise?.(type) || type.getProperty?.('then')
    || (type.isUnion() && type.types.some(thenable))));
  const promisedText = (call, node) => {
    const type = checker.getTypeAtLocation(call);
    const value = ['Promise', 'PromiseLike'].includes(type.symbol?.name) && libraryOnly(type.symbol) ? checker.getTypeArguments(type)[0]
      : classOfType(type) ? checker.getTypeArguments(type)[0] : undefined;
    if (!value) fail(node, 'the value type of this promise is unknown');
    return checker.typeToString(value, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
  };
  // `C.all(values)` and the other combinators, called with `this` the class: what the array holds
  // decides how each value becomes an object of the class (PromiseResolve(C, value)): an object of
  // the class itself is used as it is ('own'); a built-in promise ('promises') or a value that is
  // no thenable ('values') is resolved into a new object. Their results are arrays (`V[]`).
  const combinatorCall = (call, info, key) => {
    const name = info.node.name.text;
    const argument = call.arguments[0];
    const type = checker.getTypeAtLocation(argument);
    if (!checker.isArrayType(type) && !checker.isTupleType(type)) fail(argument, `${name}.${key} takes an array`);
    const elements = checker.isTupleType(type) ? checker.getTypeArguments(type) : [checker.getTypeArguments(type)[0]];
    const parts = elements.flatMap(element => element.isUnion() ? element.types : [element]);
    const format = value => checker.typeToString(value, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
    const valueOf = (is, kind) => {
      if (!parts.length || !parts.every(is)) return undefined;
      const values = new Set(parts.map(part => format(checker.getTypeArguments(part)[0])));
      if (values.size !== 1) fail(argument, `${name}.${key} of ${kind} with different value types is unsupported`);
      return [...values][0];
    };
    const own = valueOf(part => classOfType(part) === info, `objects of ${name}`);
    if (own) return { kind: 'own', value: own };
    if (parts.some(mentions)) fail(argument, `${name}.${key} of an array mixing objects of ${name} with other values is unsupported`);
    const promises = valueOf(part => part.symbol?.name === 'Promise' && libraryOnly(part.symbol) && part.objectFlags & ts.ObjectFlags.Reference, 'promises');
    if (promises) return { kind: 'promises', value: promises };
    if (parts.some(thenable)) fail(argument, `${name}.${key} of an array mixing promises or thenables with other values is unsupported`);
    if (elements.length !== 1) fail(argument, `${name}.${key} of a tuple of values is unsupported (pass an array)`);
    return { kind: 'values', value: format(elements[0]) };
  };
  const helpers = [];
  const callRewrites = [];
  // `Sub.member` of a static `member` that `declaredIn`, a class above `Sub`, declares: the name
  // of `declaredIn` to read it through, when the access only reads a field (or calls a method)
  // whose body uses neither `this` nor `super`, and that name means the class where it is read.
  function inheritedStaticRead(node, declaration, declaredIn) {
    if (!declaration.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)) return undefined;
    let use = node;
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
    const parent = use.parent;
    // A destructuring target: inside array and object literals that are the left of `=` or the
    // head of a for...of or for...in loop.
    let pattern = use;
    while (ts.isArrayLiteralExpression(pattern.parent) || ts.isPropertyAssignment(pattern.parent) && pattern.parent.initializer === pattern
        || ts.isObjectLiteralExpression(pattern.parent) || ts.isSpreadElement(pattern.parent) || ts.isParenthesizedExpression(pattern.parent)) {
      pattern = pattern.parent;
    }
    const target = pattern !== use && (ts.isBinaryExpression(pattern.parent) && pattern.parent.left === pattern
      || (ts.isForOfStatement(pattern.parent) || ts.isForInStatement(pattern.parent)) && pattern.parent.initializer === pattern);
    const written = target || ts.isBinaryExpression(parent) && parent.left === use && ts.isAssignmentOperator(parent.operatorToken.kind)
      || ts.isPrefixUnaryExpression(parent) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
      || ts.isPostfixUnaryExpression(parent) || ts.isDeleteExpression(parent)
      || (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === use;
    if (written) return undefined;
    if (ts.isMethodDeclaration(declaration)) {
      if (!ts.isCallExpression(parent) || parent.expression !== use) return undefined;
    } else if (!ts.isPropertyDeclaration(declaration) || ts.isPrivateIdentifier(declaration.name)) return undefined;
    let usesThis = false;
    (function scan(child) {
      if (child.kind === K.ThisKeyword || child.kind === K.SuperKeyword) usesThis = true;
      else if (!usesThis && !(ts.isFunctionLike(child) && !ts.isArrowFunction(child) && child !== declaration)
        && !ts.isClassLike(child)) ts.forEachChild(child, scan);
    })(declaration);
    if (usesThis) return undefined;
    const name = declaredIn.node.name.text;
    const here = checker.resolveName(name, node, ts.SymbolFlags.Value, false);
    return aliased(here) === checker.getSymbolAtLocation(declaredIn.node.name) ? name : undefined;
  }
  for (const file of files) {
    (function visit(node) {
      if (ts.isHeritageClause(node) && node.token === K.ImplementsKeyword) {
        const symbol = node.types.map(type => aliased(checker.getSymbolAtLocation(type.expression))).find(symbol => classes.has(symbol));
        if (symbol) fail(node, `implementing ${symbol.name}, a class extending Promise, is unsupported`);
      }
      if (ts.isNewExpression(node)) {
        const symbol = aliased(checker.getSymbolAtLocation(node.expression));
        if (symbol && classes.has(symbol) && !ts.findAncestor(node, ts.isFunctionLike)) {
          fail(node, `an object of ${symbol.name}, a class extending Promise, made while the modules load is unsupported (make it in a function)`);
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && isPromise(node.right)
          && mentions(checker.getTypeAtLocation(node.left))) {
        // Every object of the class is a promise: the test is true. A value that may also be
        // something else would need the test at run time.
        if (!classOfType(checker.getTypeAtLocation(node.left))) {
          fail(node, 'instanceof Promise of a value that may be an object of a class extending Promise is unsupported (narrow it first)');
        }
        const left = node.left;
        callRewrites.push({ node, text: emit => stableReceiver(left) ? 'true' : `(${emit(left)}, true)` });
      }
      if (ts.isExpression(node) && !ts.isTypeNode(node) && classOfType(checker.getTypeAtLocation(node))) {
        // Where a built-in Promise is expected, an object of the class cannot go.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const contextual = !ts.isPropertyAccessExpression(outer.parent) && checker.getContextualType(outer);
        const parts = contextual ? (contextual.isUnion() ? contextual.types : [contextual]) : [];
        const own = classOfType(checker.getTypeAtLocation(node));
        if (parts.some(part => part.symbol?.name === 'Promise' && libraryOnly(part.symbol))
            && !parts.some(part => classOfType(part))) {
          fail(node, `an object of ${own.node.name.text}, a class extending Promise, cannot be given where a Promise is expected: it is not a compiled promise (type it as the class or as PromiseLike)`);
        }
        // A class extending another is written with that class's members, not as its subclass.
        const ancestor = parts.map(classOfType).find(other => other && other !== own && extendsInfo(own, other));
        if (ancestor && !parts.some(part => classOfType(part) === own)) {
          fail(node, `an object of ${own.node.name.text} cannot be given where a ${ancestor.node.name.text} is expected (both extend Promise; type it as ${own.node.name.text} or as PromiseLike)`);
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword) {
        // `sub instanceof Task` of an object of a class extending Task: true.
        const own = classOfType(checker.getTypeAtLocation(node.left));
        const right = classes.get(aliased(checker.getSymbolAtLocation(node.right)));
        if (own && right && own !== right && extendsInfo(own, right)) {
          const left = node.left;
          callRewrites.push({ node, text: emit => stableReceiver(left) ? 'true' : `(${emit(left)}, true)` });
        }
      }
      if (ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name)) {
        const key = node.name.text;
        // Static members of Promise read through the class.
        const owner = aliased(checker.getSymbolAtLocation(node.expression));
        const info = owner && classes.get(owner);
        if (info && ts.isIdentifier(node.expression) && info.parent) {
          const declaration = checker.getSymbolAtLocation(node.name)?.declarations?.[0];
          const declaredIn = declaration && classes.get(declaration.parent?.name && checker.getSymbolAtLocation(declaration.parent.name));
          if (declaredIn && declaredIn !== info && !info.written) {
            // A read of a static field, or a call of a static method, that does not use `this` or
            // `super`: the same through the class that declares it, when its name means that class
            // here. (A write through the subclass would make a property of its own.)
            const read = inheritedStaticRead(node, declaration, declaredIn);
            if (read) {
              callRewrites.push({ node: node.expression, text: () => read });
              ts.forEachChild(node, visit);
              return;
            }
            fail(node,`${owner.name}.${key}: static members of ${declaredIn.node.name.text} read through ${owner.name} are unsupported (use ${declaredIn.node.name.text}.${key})`);
          }
        }
        if (info && ts.isIdentifier(node.expression)) {
          if (PROMISE_STATICS.has(key) || ['resolve', 'reject'].includes(key)) {
            const call = node.parent;
            if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.some(ts.isSpreadElement)
                || (key === 'try' ? !call.arguments.length : key === 'withResolvers' ? call.arguments.length : call.arguments.length > 1)
                || COMBINATORS.has(key) && call.arguments.length !== 1) {
              fail(node, `${owner.name}.${key} is unsupported (only calls are: ${owner.name}.resolve(value), ${owner.name}.reject(reason), ${owner.name}.withResolvers(), ${owner.name}.try(callback, ...args), and all, allSettled, any and race of an array)`);
            }
            if (key === 'withResolvers') {
              if (!info.written) callRewrites.push(withResolversRewrite(call, info));
            } else if (key === 'try') {
              if (!info.written) callRewrites.push(tryRewrite(call, info));
            } else if (COMBINATORS.has(key) && !info.written) {
              // Before this rewrite TypeScript types the objects then, catch, finally, resolve and
              // reject make as built-in promises: the call is written once they have the class's type.
            } else if (COMBINATORS.has(key)) {
              const combinator = combinatorCall(call, info, key);
              const helper = `__tsr_${info.node.name.text}_${key}_${helpers.length}`;
              helpers.push({ file, text: combinatorText(info, key, combinator, helper) });
              callRewrites.push({ node: call, text: emit => `${helper}(${emit(call.arguments[0])})` });
            } else if (key === 'resolve' && call.arguments[0] && classOfType(checker.getTypeAtLocation(call.arguments[0])) === info) {
              // PromiseResolve returns an object of the class itself.
              callRewrites.push({ node: call, text: emit => emit(call.arguments[0]) });
            } else {
              if (call.arguments[0] && mentions(checker.getTypeAtLocation(call.arguments[0]))) {
                fail(call.arguments[0], `${owner.name}.${key} of an object of another class extending Promise is unsupported`);
              }
              const value = promisedText(call, node);
              info.statics.add(key);
              callRewrites.push({ node: call, text: emit => `__tsr_${info.node.name.text}_${key}<${value}>(${call.arguments.map(emit).join(', ')})` });
            }
          }
        }
        // then, catch and finally of an object of the class.
        const receiverType = checker.getTypeAtLocation(node.expression);
        const receiver = classOfType(receiverType);
        if (['then', 'catch', 'finally'].includes(key) && (receiver || mentions(receiverType))) {
          if (!receiver) fail(node, `${key} of a value that may be an object of a class extending Promise is unsupported (narrow it first)`);
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node) {
            fail(node, `${key} of an object of ${receiver.node.name.text} must be called`);
          }
          if (node.questionDotToken || call.questionDotToken) fail(node, `optional calls of ${key} are unsupported`);
          if (call.arguments.some(ts.isSpreadElement)) fail(call, `spread arguments to ${key} are unsupported`);
          callRewrites.push({ node: call, receiver, key, access: node });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  // `const { promise, resolve, reject } = C.withResolvers<V>()`: NewPromiseCapability(C)
  // constructs the class, whose object holds the promise the resolving functions settle. The
  // declaration takes the functions of a built-in capability and gives the promise to a new
  // object of the class, constructed (as the call constructs it) before anything else runs.
  function withResolversRewrite(call, info) {
    const name = info.node.name.text;
    const declaration = call.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== call || !ts.isObjectBindingPattern(declaration.name)
        || declaration.type) {
      fail(call, `${name}.withResolvers() must initialize a destructuring declaration without a type (const { promise, resolve, reject } = ${name}.withResolvers<T>())`);
    }
    const type = checker.getTypeOfPropertyOfType(checker.getTypeAtLocation(call), 'promise');
    const value = type && checker.getTypeArguments(type)?.[0];
    if (!value) fail(call, 'the value type of this promise is unknown');
    const valueText = checker.typeToString(value, call, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
    const inner = `__tsr_capability_${helpers.length + callRewrites.length}`;
    let promiseName;
    const elements = declaration.name.elements.map(element => {
      const key = element.propertyName ?? element.name;
      const text = ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
      if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name) || !['promise', 'resolve', 'reject'].includes(text)) {
        fail(element, `${name}.withResolvers(): bind only promise, resolve and reject, each to a name`);
      }
      if (text !== 'promise') return element.getText();
      if (promiseName) fail(element, `${name}.withResolvers(): bind promise once`);
      promiseName = element.name.text;
      return `promise: ${inner}`;
    });
    if (!promiseName) elements.push(`promise: ${inner}`);
    const made = `new ${name}<${valueText}>(${NOOP}).__tsr_adopt(${inner})`;
    return { node: declaration, text: () => `{ ${elements.join(', ')} } = Promise.withResolvers<${valueText}>(), `
      + `${promiseName ?? `__tsr_made_${inner}`} = ${made}` };
  }

  // `C.try(callback, ...args)`: NewPromiseCapability(C) constructs the class, then the callback
  // runs and its result (or throw) settles the object's promise, as Promise.try settles its own.
  // The arguments are evaluated before the class is constructed, so they must be values whose
  // evaluation nothing can change: functions written there, literals and consts.
  function tryRewrite(call, info) {
    const name = info.node.name.text;
    for (const argument of call.arguments) {
      let bare = argument;
      while (ts.isParenthesizedExpression(bare) || ts.isAsExpression(bare) || ts.isNonNullExpression(bare)) bare = bare.expression;
      const symbol = ts.isIdentifier(bare) && checker.getSymbolAtLocation(bare);
      const declaration = symbol && aliased(symbol)?.valueDeclaration;
      const constant = declaration && (ts.isFunctionDeclaration(declaration)
        || ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
        || ts.isParameter(declaration) && !isAssigned(symbol, declaration));
      if (!(ts.isArrowFunction(bare) || ts.isFunctionExpression(bare) || ts.isLiteralExpression(bare)
          || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(bare.kind) || constant)) {
        fail(argument, `the arguments of ${name}.try must be functions, literals or consts (the call constructs ${name} before the callback runs; keep the value in a const first)`);
      }
    }
    const value = promisedText(call, call.expression);
    return { node: call, text: emit => `new ${name}<${value}>(${NOOP}).__tsr_adopt(Promise.try(${call.arguments.map(emit).join(', ')}))` };
  }

  function isAssigned(symbol, declaration) {
    const body = ts.findAncestor(declaration, ts.isFunctionLike);
    let assigned = false;
    (function visit(child) {
      if (assigned) return;
      if ((ts.isBinaryExpression(child) && child.operatorToken.kind >= K.FirstAssignment && child.operatorToken.kind <= K.LastAssignment
          && ts.isIdentifier(child.left) && checker.getSymbolAtLocation(child.left) === symbol)
          || ((ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) && ts.isIdentifier(child.operand)
            && checker.getSymbolAtLocation(child.operand) === symbol)) assigned = true;
      ts.forEachChild(child, visit);
    })(body ?? declaration.getSourceFile());
    return assigned;
  }

  // ---- Rewrite.
  const rewritten = new Map(callRewrites.map(item => [item.node, item]));
  function rewrite(node) {
    const item = rewritten.get(node);
    if (!item) return undefined;
    if (item.text) return item.text(child => emitNode(child, rewrite));
    const { receiver, key, access } = item;
    const call = node;
    const target = access.expression;
    const recv = emitNode(target, rewrite);
    const args = call.arguments.map(argument => emitNode(argument, rewrite));
    const name = receiver.node.name.text;
    if (receiver.speciesPromise) {
      // The species is Promise: then, catch and finally make built-in promises.
      return `${recv}.__tsr_inner().${key}(${args.join(', ')})`;
    }
    const value = promisedText(call, access.name);
    if (!stableReceiver(target)) {
      if (key !== 'then' || args.length !== 1) {
        fail(access.name, `${key} of an object of ${name}, a class extending Promise, needs the object in a variable or field (const p = ...; p.${key}(...))`);
      }
      const callback = call.arguments[0];
      const signature = checker.getSignaturesOfType(checker.getTypeAtLocation(callback), ts.SignatureKind.Call)[0];
      if (!signature || thenable(signature.getReturnType())) {
        fail(callback, `a then callback returning a promise, on an object of ${name} not held by a variable or field, is unsupported (keep the object in a const first)`);
      }
      return `${recv}.__tsr_then<${value}>(${args[0]})`;
    }
    if (key === 'finally') {
      if (args.length !== 1) fail(call, 'finally takes one callback');
      const callback = call.arguments[0];
      const stripped = ts.isParenthesizedExpression(callback) ? callback.expression : callback;
      if (!ts.isArrowFunction(stripped) && !ts.isFunctionExpression(stripped) && !ts.isIdentifier(stripped)) {
        fail(callback, `the finally callback of an object of ${name} must be a function or a name`);
      }
      const signature = checker.getSignaturesOfType(checker.getTypeAtLocation(callback), ts.SignatureKind.Call)[0];
      if (!signature || thenable(signature.getReturnType())) {
        fail(callback, `a finally callback returning a promise, on an object of ${name}, is unsupported`);
      }
      // thenFinally and catchFinally: PromiseResolve(C, onFinally()) constructs the class, and its
      // then (constructing it again) returns the value, or throws the reason.
      const callbackText = `const onFinally = ${args[0]}; onFinally`;
      return `${recv}.__tsr_derive<${value}>().__tsr_adopt(${recv}.__tsr_inner().then(`
        + `(value) => { ${callbackText}(); return ${recv}.__tsr_resolved<boolean>().__tsr_then<${value}>(() => value); }, `
        + `(reason: unknown) => { ${callbackText}(); return ${recv}.__tsr_resolved<boolean>().__tsr_then<${value}>(() => { throw reason; }); }))`;
    }
    return `${recv}.__tsr_derive<${value}>().__tsr_adopt(${recv}.__tsr_inner().${key}(${args.join(', ')}))`;
  }

  for (const file of files) {
    const list = edits.get(file);
    // Calls outside the classes (the classes' own bodies are written whole below).
    const inside = node => [...classes.values()].some(info => !info.written && info.file === file && node.pos >= info.node.pos && node.end <= info.node.end);
    for (const item of callRewrites) {
      if (item.node.getSourceFile() !== file || inside(item.node)) continue;
      if (callRewrites.some(other => other !== item && other.node.getSourceFile() === file
        && other.node.pos <= item.node.pos && other.node.end >= item.node.end && other.node !== item.node && !inside(other.node))) continue;
      list.push({ start: item.node.getStart(file), end: item.node.end, text: rewrite(item.node) });
    }
  }
  let changed = callRewrites.length > 0;
  for (const { file, text } of helpers) {
    changed = true;
    edits.get(file).push({ start: file.end, end: file.end, text });
  }
  for (const info of classes.values()) {
    if (info.written) continue;
    changed = true;
    const { node, file } = info;
    // Each member written from the class's own keeps its position, for diagnostics.
    const parts = [...classText(info), { text: staticsText(info) }];
    edits.get(file).push({ start: node.getStart(file), end: node.end, text: parts.map(part => part.text).join(''), parts });
  }
  return changed;

  // `C.resolve(value)` and `C.reject(reason)`: NewPromiseCapability(C), then settle it. Module
  // functions, so the argument is evaluated before the class is constructed.
  function staticsText(info) {
    const name = info.node.name.text;
    const exported = info.node.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
    return [...info.statics].sort().map(key => key === 'resolve'
      ? `\n${exported}function __tsr_${name}_resolve<__TSR_U>(value: __TSR_U): ${name}<__TSR_U> {\n  const made = new ${name}<__TSR_U>(${NOOP});\n  return made.__tsr_adopt(new Promise<__TSR_U>(resolve => resolve(value)));\n}`
      : `\n${exported}function __tsr_${name}_reject<__TSR_U>(reason: unknown): ${name}<__TSR_U> {\n  const made = new ${name}<__TSR_U>(${NOOP});\n  return made.__tsr_adopt(new Promise<__TSR_U>((_, reject) => reject(reason)));\n}`).join('');
  }

  // `C.all(items)` and the other combinators with `this` the class C, as the spec runs them: the
  // capability is constructed first (NewPromiseCapability(C)); then for each item in order,
  // PromiseResolve(C, item) (an object of the class as it is, else a new object resolved with the
  // item, which for a promise takes a job to call its then) and its then, which constructs the
  // class again and registers on the object's promise, as the built-in combinator registers on
  // the same promises.
  function combinatorText(info, key, { kind, value }, helper) {
    const name = info.node.name.text;
    const result = { all: `${value}[]`, allSettled: `PromiseSettledResult<${value}>[]`, any: value, race: value }[key];
    const input = kind === 'own' ? `readonly ${name}<${value}>[]` : kind === 'promises' ? `readonly Promise<${value}>[]` : `readonly ${value}[]`;
    // With Promise as the species, each item's then makes a built-in promise (nothing to see).
    const derive = info.speciesPromise ? [] : [kind === 'own' ? 'const derived = item.__tsr_derive<V>();' : `const derived = new ${name}<V>(${NOOP});`, 'void derived;'];
    const resolved = [`const resolved = new ${name}<V>(${NOOP});`, 'void resolved;'];
    const each = {
      own: [...derive, 'inners.push(item.__tsr_inner());'],
      promises: [...resolved, 'const wrapped = new Promise<V>(resolve => resolve(item));', ...derive, 'inners.push(wrapped);'],
      values: [...resolved, ...derive, 'inners.push(item);'],
    }[kind].join('\n    ').replaceAll('<V>', `<${value}>`);
    return `\nfunction ${helper}(items: ${input}): ${name}<${result}> {\n  const made = new ${name}<${result}>(${NOOP});\n`
      + `  const inners: ${kind === 'values' ? value : `Promise<${value}>`}[] = [];\n  for (const item of items) {\n    ${each}\n  }\n`
      + `  return made.__tsr_adopt(Promise.${key}(inners));\n}\n`;
  }

  function classText(info) {
    const { node, file } = info;
    const name = node.name.text;
    const T = info.typeParameter;
    const species = info.speciesClass.node.name.text;
    const executorType = `(resolve: (value: ${T}) => void, reject: (reason: unknown) => void) => void`;
    const modifiers = (node.modifiers ?? []).map(modifier => modifier.getText(file)).join(' ');
    const implemented = (node.heritageClauses ?? []).filter(clause => clause.token === K.ImplementsKeyword)
      .map(clause => emitNode(clause, rewrite)).join(' ');
    // A class extending another class extending Promise is written with the members of the
    // classes it extends (generic members cannot be overridden in a class hierarchy, and then
    // constructs the class for any value type): a member hides the ancestors' members of its name,
    // as in JavaScript, and each class's field initializers run after its constructor's super call.
    const chain = chainOf(info);
    const memberKey = member => member.name && !ts.isComputedPropertyName(member.name) ? member.name.getText() : undefined;
    const isStatic = member => member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
    const members = [];
    const fieldInits = chain.map(() => []);
    const declared = new Set();
    chain.forEach((level, depth) => {
      for (const member of level.node.members) {
        if (member === level.species || ts.isConstructorDeclaration(member) || ts.isClassStaticBlockDeclaration(member) && level !== info) continue;
        if (level !== info && isStatic(member)) continue;
        const key = memberKey(member);
        // Hidden by a member of a class below.
        const hidden = key && chain.slice(depth + 1).some(lower => lower.node.members.some(other => memberKey(other) === key && !isStatic(other)
          && !ts.isConstructorDeclaration(other)));
        if (ts.isPropertyDeclaration(member) && !isStatic(member) && member.initializer) {
          // Initialized after the promise is made, as after super(executor).
          fieldInits[depth].push(`this.${member.name.text} = ${emitNode(member.initializer, rewrite)};`);
          if (hidden || declared.has(key)) continue;
          declared.add(key);
          const type = member.type ? member.type.getText(level.file)
            : checker.typeToString(checker.getTypeAtLocation(member.name), member, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType);
          const prefix = (member.modifiers ?? []).filter(modifier => modifier.kind !== K.OverrideKeyword).map(modifier => modifier.getText(level.file)).join(' ');
          const optional = member.questionToken ? '?' : member.exclamationToken ? '!' : '';
          members.push([{ text: `${prefix ? prefix + ' ' : ''}${member.name.text}${optional}: ${type};`, origin: member.getStart(level.file) }]);
          continue;
        }
        if (hidden) continue;
        if (ts.isPropertyDeclaration(member) && !isStatic(member)) {
          if (declared.has(key)) continue;
          declared.add(key);
        }
        // `override` names a member of a class the written class no longer extends.
        members.push(emitParts(member, child => child === member ? undefined
          : child.kind === K.OverrideKeyword && child.parent === member ? '' : rewrite(child)));
      }
    });
    const executorName = info.ctor?.executor ?? '__tsr_executor';
    const make = `this.${INNER} = new Promise<${T}>((resolve, reject) => { ${executorName}(value => resolve(value), reason => reject(reason)); });`;
    // The constructors, nested from the class extending Promise down: each one's statements
    // before super(executor) run before the one it extends, the rest once that has returned (in
    // one body: the checks above keep their declarations apart).
    let text = [make];
    for (let depth = 0; depth < chain.length; depth++) {
      const ctor = chain[depth].ctor;
      const statements = ctor ? ctor.ctor.body.statements.map(statement => emitNode(statement, rewrite)) : [];
      const before = ctor ? statements.slice(0, ctor.at) : [];
      const after = ctor ? statements.slice(ctor.at + 1) : [];
      const level = [...before, ...text, ...fieldInits[depth], ...after];
      text = level;
    }
    const ctorText = `constructor(${executorName}: ${executorType}) {\n    ${text.join('\n    ')}\n  }`;
    const made = info.speciesPromise ? '' : `const made = new ${species}<${T}>(${NOOP}); void made;\n    `;
    // Generic members are compiled only where they are called.
    const generated = [
      `${INNER}: Promise<${T}>;`,
      ctorText,
      // await, async returns, resolving functions and combinators call this in a job.
      `then<__TSR_R1 = ${T}, __TSR_R2 = never>(onfulfilled?: ((value: ${T}) => __TSR_R1 | PromiseLike<__TSR_R1>) | null, onrejected?: ((reason: any) => __TSR_R2 | PromiseLike<__TSR_R2>) | null): PromiseLike<__TSR_R1 | __TSR_R2> {\n    ${made}return this.${INNER}.then(onfulfilled, onrejected);\n  }`,
      `get [Symbol.toStringTag](): string { return 'Promise'; }`,
      `__tsr_inner(): Promise<${T}> { return this.${INNER}; }`,
      `__tsr_derive<__TSR_U>(): ${species}<__TSR_U> { return new ${species}<__TSR_U>(${NOOP}); }`,
      `__tsr_adopt(promise: Promise<${T}>): ${name}<${T}> { this.${INNER} = promise; return this; }`,
    ];
    if (info.speciesPromise) {
      // Marks the class for the rewrite of the written program: then, catch and finally make
      // built-in promises.
      generated.push('__tsr_species(): void {}');
    } else {
      generated.push(
        // Typed as Promise's, for the calls the rewrite finds once results have the class's type.
        `catch<__TSR_R = never>(onrejected?: ((reason: any) => __TSR_R | PromiseLike<__TSR_R>) | null): Promise<${T} | __TSR_R> { return this.${INNER}.catch(onrejected); }`,
        `finally<__TSR_X = never>(onfinally?: (() => void) | null): Promise<${T}> { return this.${INNER}.finally(onfinally); }`,
        `__tsr_then<__TSR_U>(onfulfilled: (value: ${T}) => __TSR_U): ${species}<__TSR_U> {\n    return new ${species}<__TSR_U>(${NOOP}).__tsr_adopt(this.${INNER}.then(value => onfulfilled(value)));\n  }`,
        // PromiseResolve(C, undefined) in thenFinally and catchFinally (its value, which only the
        // object's then sees, is never read).
        `__tsr_resolved<__TSR_X>(): ${species}<boolean> {\n    return new ${species}<boolean>(${NOOP}).__tsr_adopt(Promise.resolve(true));\n  }`);
    }
    const parameters = info.valueDefault ? `__TSR_T = ${info.valueDefault}` : node.typeParameters[0].getText(file);
    const head = `${modifiers ? modifiers + ' ' : ''}class ${name}<${parameters}>${implemented ? ' ' + implemented : ''} {\n  ${generated.join('\n  ')}`;
    return [{ text: head }, ...members.flatMap(member => [{ text: '\n  ' }, ...member]), { text: '\n}' }];
  }
}
