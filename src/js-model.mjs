// The static object model of a CommonJS JavaScript package: modules, their `require()`
// imports and `exports`, plain functions, and constructor functions with their prototypes,
// which become classes. Nothing is evaluated; every recognized pattern has a fixed meaning,
// and any top-level statement outside these patterns fails with its source location.
import ts from 'typescript';

const K = ts.SyntaxKind;

export class JsError extends Error {}

// The checker can hand out a merged symbol for a JavaScript constructor function once it has
// checked the prototype assignments, so declarations are keyed by their declaration node.
export class SymbolMap {
  #map = new Map();
  static key(symbol) { return symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? symbol; }
  get(symbol) { return this.#map.get(SymbolMap.key(symbol)); }
  has(symbol) { return this.#map.has(SymbolMap.key(symbol)); }
  set(symbol, value) { this.#map.set(SymbolMap.key(symbol), value); return this; }
  values() { return this.#map.values(); }
  get size() { return this.#map.size; }
}

export function jsFail(node, message) {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  throw new JsError(`${source.fileName}:${line + 1}:${character + 1}: ${message}`);
}

export function strip(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node))) {
    node = node.expression;
  }
  return node;
}

const isFunctionLike = node => ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

// `X.prototype` where X is an identifier.
function prototypeOf(node) {
  node = strip(node);
  return node && ts.isPropertyAccessExpression(node) && node.name.text === 'prototype' && ts.isIdentifier(node.expression)
    ? node.expression : undefined;
}

// `exports.name` or `module.exports.name`.
function exportTarget(node) {
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const base = node.expression;
  if (ts.isIdentifier(base) && base.text === 'exports') return node.name.text;
  if (ts.isPropertyAccessExpression(base) && base.name.text === 'exports' && ts.isIdentifier(base.expression)
      && base.expression.text === 'module') return node.name.text;
  return undefined;
}

function isModuleExports(node) {
  return ts.isPropertyAccessExpression(node) && node.name.text === 'exports' && ts.isIdentifier(node.expression)
    && node.expression.text === 'module';
}

function requireOf(node) {
  node = strip(node);
  return node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require'
    && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) ? node.arguments[0].text : undefined;
}

// `Object.freeze(value)` returns its argument. Compiled records are immutable values, so the
// frozen object and the plain one cannot be told apart by compiled code.
function unfrozen(node) {
  node = strip(node);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object'
      && node.expression.name.text === 'freeze' && node.arguments.length === 1) return strip(node.arguments[0]);
  return node;
}

// The classic surrogate-constructor inheritance helper:
//   function inherit(Class, Super) { ... function t() {} t.prototype = Super.prototype; ...
//     Class.prototype = ... }
// It gives `Class.prototype` the prototype `Super.prototype` and keeps Class's own prototype
// members, which is exactly `class Class extends Super`.
export function isInheritanceHelper(fn) {
  if (!fn?.body || fn.parameters.length !== 2 || !fn.parameters.every(p => ts.isIdentifier(p.name))) return false;
  const [sub, sup] = fn.parameters.map(p => p.name.text);
  let surrogate = false;
  let assignsSub = false;
  let other = false;
  (function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken) {
      const left = prototypeOf(node.left);
      const right = prototypeOf(node.right);
      if (left && right?.text === sup && left.text !== sub) surrogate = true;
      if (left?.text === sub) assignsSub = true;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') other = true;
    ts.forEachChild(node, visit);
  })(fn.body);
  return surrogate && assignsSub && !other;
}

// `Object.create(Super.prototype)`.
function createdFrom(node) {
  node = strip(node);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object'
      && node.expression.name.text === 'create' && node.arguments.length === 1) return prototypeOf(node.arguments[0]);
  return undefined;
}

// With `errors`, a top-level statement outside the supported patterns is recorded there and
// skipped (for coverage reports) instead of failing.
export function buildModel(program, pkg, { errors } = {}) {
  const checker = program.getTypeChecker();
  const modules = new Map();
  const classes = new SymbolMap();
  const functions = new SymbolMap();
  const variables = new SymbolMap();
  const namedImports = new Set();

  // Follow import aliases, `exports.x = y` and `var a = ns.a` to the declaration they name.
  function resolve(symbol, seen = new Set()) {
    while (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      if (symbol.flags & ts.SymbolFlags.Alias) {
        const next = checker.getAliasedSymbol(symbol);
        if (!next || next === symbol || next.flags & ts.SymbolFlags.ValueModule && !(next.flags & ts.SymbolFlags.Function)) {
          return next;
        }
        symbol = next;
        continue;
      }
      const decl = symbol.valueDeclaration;
      if (decl && namedImports.has(decl)) {
        symbol = checker.getSymbolAtLocation(strip(decl.initializer).name);
        continue;
      }
      if (decl && ts.isBinaryExpression(decl) && ts.isIdentifier(strip(decl.right))) {
        symbol = checker.getSymbolAtLocation(strip(decl.right));
        continue;
      }
      if (decl && ts.isBinaryExpression(decl) && ts.isPropertyAccessExpression(strip(decl.right))) {
        symbol = checker.getSymbolAtLocation(strip(decl.right).name);
        continue;
      }
      return symbol;
    }
    return symbol;
  }

  function valueAt(node) {
    const symbol = ts.isPropertyAccessExpression(node) ? checker.getSymbolAtLocation(node.name) : checker.getSymbolAtLocation(node);
    return resolve(symbol);
  }

  function classOfIdentifier(node) {
    if (!node) return undefined;
    const symbol = valueAt(node);
    return symbol && classes.get(symbol);
  }

  // Pass 1: modules and their top-level declarations; constructor functions are functions
  // whose prototype is used, that are constructed with `new`, or that an inheritance helper
  // links.
  const fileOf = new Map();
  const sources = [...pkg.modules.keys()].map(file => {
    const source = program.getSourceFile(file);
    if (!source) throw new JsError(`${file}: package module was not loaded`);
    fileOf.set(source, file);
    return source;
  });
  const used = new SymbolMap();
  for (const source of sources) {
    (function visit(node) {
      const proto = prototypeOf(node);
      if (proto) used.set(checker.getSymbolAtLocation(proto), true);
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) used.set(checker.getSymbolAtLocation(node.expression), true);
      ts.forEachChild(node, visit);
    })(source);
  }
  for (const source of sources) {
    const module = { file: fileOf.get(source), source, namespaces: new SymbolMap(), named: new SymbolMap(), exports: new Map(),
      declarations: [], removed: new Set(), strict: false };
    modules.set(module.file, module);
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (used.has(symbol)) {
          const info = { name: statement.name.text, symbol, decl: statement, module, members: new Map(),
            statics: new Map(), base: undefined, superCall: undefined, order: classes.size };
          classes.set(symbol, info);
          module.declarations.push({ kind: 'class', info, node: statement });
        } else {
          const info = { name: statement.name.text, symbol, decl: statement, module };
          functions.set(symbol, info);
          module.declarations.push({ kind: 'function', info, node: statement });
        }
      }
    }
  }

  function writesTo(symbol, except) {
    let found = false;
    for (const source of sources) {
      (function visit(node) {
        if (found) return;
        if ((ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && node.left !== except
            && ts.isIdentifier(strip(node.left)) && checker.getSymbolAtLocation(strip(node.left)) === symbol)
            || ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
              && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)
              && ts.isIdentifier(strip(node.operand)) && checker.getSymbolAtLocation(strip(node.operand)) === symbol)) {
          found = true;
          return;
        }
        ts.forEachChild(node, visit);
      })(source);
    }
    return found;
  }

  // Pass 2: the remaining top-level statements.
  for (const module of modules.values()) {
    const { source } = module;
    for (const statement of source.statements) {
      try {
        if (ts.isFunctionDeclaration(statement)) {
          if (!statement.name || !statement.body) jsFail(statement, 'expected a named function declaration with a body');
          continue;
        }
        if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
          if (statement.expression.text === 'use strict') module.strict = true;
          module.removed.add(statement);
          continue;
        }
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name)) jsFail(declaration, 'module bindings must be plain names');
            const symbol = checker.getSymbolAtLocation(declaration.name);
            const required = declaration.initializer && requireOf(declaration.initializer);
            if (required !== undefined) {
              if (writesTo(symbol)) jsFail(declaration, 'a module binding holding require() must not be reassigned');
              module.namespaces.set(symbol, { symbol, name: declaration.name.text, target: pkg.modules.get(module.file).requires.get(required), declaration });
              continue;
            }
            const init = declaration.initializer && strip(declaration.initializer);
            if (init && ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression)) {
              const namespace = module.namespaces.get(checker.getSymbolAtLocation(init.expression));
              const viaRequire = requireOf(init.expression);
              if (namespace || viaRequire !== undefined) {
                if (writesTo(symbol)) jsFail(declaration, 'a module binding imported from another module must not be reassigned');
                module.named.set(symbol, { symbol, name: declaration.name.text, imported: init.name.text, namespace, declaration });
                namedImports.add(declaration);
                continue;
              }
            }
            if (init && ts.isPropertyAccessExpression(init) && requireOf(init.expression) !== undefined) {
              if (writesTo(symbol)) jsFail(declaration, 'a module binding imported from another module must not be reassigned');
              const target = pkg.modules.get(module.file).requires.get(requireOf(init.expression));
              module.named.set(symbol, { symbol, name: declaration.name.text, imported: init.name.text, target, declaration });
              namedImports.add(declaration);
              continue;
            }
            if (!declaration.initializer) jsFail(declaration, 'module variables need an initializer');
            if (writesTo(symbol, undefined)) jsFail(declaration, 'mutable module state is unsupported: ' + declaration.name.text);
            const info = { name: declaration.name.text, symbol, declaration, init: unfrozen(declaration.initializer), module };
            variables.set(symbol, info);
            module.declarations.push({ kind: 'variable', info, node: declaration });
          }
          module.removed.add(statement);
          continue;
        }
        if (!ts.isExpressionStatement(statement)) jsFail(statement, 'unsupported top-level statement in a JavaScript module: ' + K[statement.kind]);
        module.removed.add(statement);
        const expression = strip(statement.expression);
        if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === K.EqualsToken) {
          const left = strip(expression.left);
          const right = strip(expression.right);
          const exported = exportTarget(left);
          if (exported !== undefined) {
            if (module.exports.has(exported)) jsFail(left, 'duplicate export: ' + exported);
            module.exports.set(exported, { name: exported, value: right, node: expression });
            continue;
          }
          if (isModuleExports(left)) {
            if (!ts.isObjectLiteralExpression(right)) jsFail(right, 'module.exports must be an object literal of named exports');
            for (const property of right.properties) {
              if (ts.isShorthandPropertyAssignment(property)) {
                module.exports.set(property.name.text, { name: property.name.text, value: property.name, node: property });
              } else if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
                module.exports.set(property.name.text, { name: property.name.text, value: strip(property.initializer), node: property });
              } else jsFail(property, 'module.exports properties must be plain named values');
            }
            continue;
          }
          // F.prototype = { ... } / Object.create(G.prototype)
          const whole = prototypeOf(left);
          if (whole) {
            const info = classOfIdentifier(whole);
            if (!info || info.module !== module) jsFail(left, 'prototype of a constructor function declared elsewhere');
            const base = createdFrom(right);
            if (base) {
              setBase(info, classOfIdentifier(base), left);
              continue;
            }
            if (!ts.isObjectLiteralExpression(right)) jsFail(right, 'a prototype must be an object literal or Object.create(Base.prototype)');
            if (info.members.size) jsFail(left, 'the prototype is replaced after members were added to it');
            for (const property of right.properties) {
              if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
                addMember(info, property.name.text, strip(property.initializer), property);
              } else if (ts.isMethodDeclaration(property) && ts.isIdentifier(property.name)) {
                addMember(info, property.name.text, property, property);
              } else if ((ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property)) && ts.isIdentifier(property.name)) {
                addAccessor(info, property.name.text, ts.isGetAccessorDeclaration(property) ? 'get' : 'set', property, property);
              } else jsFail(property, 'unsupported prototype member');
            }
            continue;
          }
          // F.prototype.name = value
          if (ts.isPropertyAccessExpression(left)) {
            const owner = prototypeOf(left.expression);
            if (owner) {
              const info = classOfIdentifier(owner);
              if (!info || info.module !== module) jsFail(left, 'prototype of a constructor function declared elsewhere');
              if (left.name.text === 'constructor') {
                if (!ts.isIdentifier(right) || classOfIdentifier(right) !== info) jsFail(right, 'prototype.constructor must name its own constructor');
                continue;
              }
              // F.prototype.m = G.prototype.m shares one function between two classes.
              if (ts.isPropertyAccessExpression(right) && prototypeOf(right.expression)) {
                const from = classOfIdentifier(prototypeOf(right.expression));
                const member = from && findMember(from, right.name.text);
                if (!member || member.kind !== 'method') jsFail(right, 'can only share a method of another constructor function');
                addMember(info, left.name.text, member.fn, expression);
                continue;
              }
              addMember(info, left.name.text, right, expression);
              continue;
            }
            // F.name = value: a static member.
            if (ts.isIdentifier(left.expression)) {
              const info = classOfIdentifier(left.expression);
              if (info && info.module === module) {
                if (info.statics.has(left.name.text)) jsFail(left, 'duplicate static member: ' + left.name.text);
                info.statics.set(left.name.text, isFunctionLike(right)
                  ? { kind: 'method', key: left.name.text, fn: right, node: expression }
                  : { kind: 'data', key: left.name.text, init: right, node: expression });
                continue;
              }
            }
          }
          jsFail(statement, 'unsupported top-level assignment in a JavaScript module');
        }
        if (ts.isCallExpression(expression)) {
          const callee = strip(expression.expression);
          // Object.defineProperty(F.prototype, 'name', { get, set, enumerable, configurable })
          if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object'
              && callee.name.text === 'defineProperty' && expression.arguments.length === 3) {
            const [target, key, descriptor] = expression.arguments.map(strip);
            const owner = prototypeOf(target);
            const info = owner && classOfIdentifier(owner);
            if (!info || info.module !== module || !ts.isStringLiteral(key) || !ts.isObjectLiteralExpression(descriptor)) {
              jsFail(expression, 'Object.defineProperty is supported for accessors on a constructor prototype with a literal name');
            }
            for (const property of descriptor.properties) {
              const name = property.name && ts.isIdentifier(property.name) ? property.name.text : undefined;
              if ((name === 'get' || name === 'set') && ts.isPropertyAssignment(property) && isFunctionLike(strip(property.initializer))) {
                addAccessor(info, key.text, name, strip(property.initializer), expression);
              } else if ((name === 'get' || name === 'set') && (ts.isMethodDeclaration(property))) {
                addAccessor(info, key.text, name, property, expression);
              } else if (name === 'enumerable' || name === 'configurable') {
                // Property attributes are not observable without reflection, which compiled code cannot do.
              } else jsFail(property, 'unsupported property descriptor field');
            }
            continue;
          }
          // inherit(Sub, Super) through a recognized inheritance helper.
          const helper = valueAt(callee);
          const helperDecl = helper?.valueDeclaration;
          if (helperDecl && ts.isFunctionDeclaration(helperDecl) && isInheritanceHelper(helperDecl) && expression.arguments.length === 2) {
            const [sub, sup] = expression.arguments.map(strip);
            const info = ts.isIdentifier(sub) && classOfIdentifier(sub);
            if (!info || info.module !== module) jsFail(sub, 'the inheritance helper must name a constructor function of this module');
            setBase(info, ts.isIdentifier(sup) || ts.isPropertyAccessExpression(sup) ? classOfIdentifier(sup) : undefined, expression);
            continue;
          }
        }
        jsFail(statement, 'unsupported top-level statement in a JavaScript module');
      } catch (error) {
        if (!errors || !(error instanceof JsError)) throw error;
        errors.push(error.message);
      }
    }
  }

  function setBase(info, base, node) {
    if (!base) jsFail(node, 'the base of a constructor function must be another constructor function of the package');
    if (info.base && info.base !== base) jsFail(node, 'a constructor function cannot change its base');
    for (let current = base; current; current = current.base) if (current === info) jsFail(node, 'cyclic inheritance');
    info.base = base;
  }

  function addMember(info, key, value, node) {
    if (info.members.has(key)) jsFail(node, 'duplicate prototype member: ' + key);
    info.members.set(key, isFunctionLike(value) ? { kind: 'method', key, fn: value, node } : { kind: 'data', key, init: value, node });
  }

  function addAccessor(info, key, which, fn, node) {
    let member = info.members.get(key);
    if (!member) info.members.set(key, member = { kind: 'accessor', key, node });
    if (member.kind !== 'accessor' || member[which]) jsFail(node, 'duplicate prototype member: ' + key);
    member[which] = fn;
  }

  function findMember(info, key) {
    for (let current = info; current; current = current.base) {
      const member = current.members.get(key);
      if (member) return { ...member, owner: current };
    }
    return undefined;
  }

  // Constructors: `Base.call(this, ...)` as a top-level statement of a derived constructor is
  // the super call. A constructor function returning a value is not a class.
  for (const info of classes.values()) {
    const body = info.decl.body;
    for (const statement of body.statements) {
      const expression = ts.isExpressionStatement(statement) && strip(statement.expression);
      if (expression && ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
          && expression.expression.name.text === 'call' && expression.arguments[0]?.kind === K.ThisKeyword) {
        const called = classOfIdentifier(strip(expression.expression.expression));
        if (called) {
          if (called !== info.base) jsFail(expression, 'a constructor can only call its own base constructor');
          if (info.superCall) jsFail(expression, 'the base constructor is called twice');
          info.superCall = { statement, call: expression };
        }
      }
    }
    (function visit(node) {
      if (node !== info.decl && isFunctionLike(node) && !ts.isArrowFunction(node)) return;
      if (ts.isReturnStatement(node) && node.expression) jsFail(node, 'a constructor function that returns a value is unsupported');
      ts.forEachChild(node, visit);
    })(body);
  }

  const model = { program, checker, pkg, modules, classes, functions, variables, resolve, valueAt, classOfIdentifier, findMember };
  model.inBounds = boundsProver(model);
  return model;
}

// The class that owns a function node: a constructor, method or accessor of a class.
export function ownersOf(model) {
  const owners = new Map();
  const add = (fn, info, role) => {
    if (!owners.has(fn)) owners.set(fn, []);
    owners.get(fn).push({ info, role });
  };
  for (const info of model.classes.values()) {
    add(info.decl, info, 'constructor');
    for (const member of info.members.values()) {
      if (member.kind === 'method') add(member.fn, info, 'method');
      if (member.kind === 'accessor') {
        if (member.get) add(member.get, info, 'get');
        if (member.set) add(member.set, info, 'set');
      }
    }
    for (const member of info.statics.values()) if (member.kind === 'method') add(member.fn, info, 'static');
  }
  return owners;
}

const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

// Proves that an element read `a[i]` is inside the array, so it reads an element and never
// `undefined`: the read sits in the body of
//   for (i = <non-negative integer>; i < a.length; i++) { ... }
// where `a` is a local, a parameter or `this.p`, and the body changes neither `i` nor `a`:
// no assignment, no in-place array method, and no call of a package function that may
// change a property named `p` (directly or through its own calls). Without that proof a read
// keeps JavaScript's `T | undefined`.
function boundsProver(model) {
  const { checker } = model;
  const changes = new Map();
  const functionsByName = new Map();
  for (const info of model.classes.values()) {
    for (const [key, member] of [...info.members, ...info.statics]) {
      for (const fn of [member.fn, member.get, member.set]) {
        if (!fn) continue;
        if (!functionsByName.has(key)) functionsByName.set(key, []);
        functionsByName.get(key).push(fn);
      }
    }
  }
  // Calls whose targets may run: methods by name, functions and constructors by symbol.
  function targetsOf(node) {
    const targets = [];
    const callee = strip(node.expression);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(callee)) {
      targets.push(...(functionsByName.get(callee.name.text) ?? []));
    }
    const decl = model.valueAt(callee)?.valueDeclaration;
    if (decl && (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl)) && decl.body) targets.push(decl);
    const cls = ts.isNewExpression(node) && model.classOfIdentifier(callee);
    if (cls) targets.push(cls.decl);
    return targets;
  }
  // Property names a function may change, found over the calls it makes.
  function changedBy(fn, stack = new Set()) {
    if (changes.has(fn)) return changes.get(fn);
    if (stack.has(fn)) return new Set();
    stack.add(fn);
    const names = new Set();
    (function visit(node) {
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        const left = strip(node.left);
        if (ts.isPropertyAccessExpression(left)) names.add(left.name.text);
        if (ts.isElementAccessExpression(left) && ts.isPropertyAccessExpression(strip(left.expression))) {
          names.add(strip(left.expression).name.text);
        }
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = strip(node.expression);
        if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text)
            && ts.isPropertyAccessExpression(strip(callee.expression))) names.add(strip(callee.expression).name.text);
        for (const target of targetsOf(node)) for (const name of changedBy(target, stack)) names.add(name);
      }
      ts.forEachChild(node, visit);
    })(fn);
    stack.delete(fn);
    if (!stack.size) changes.set(fn, names);
    return names;
  }

  const same = (a, b) => {
    a = strip(a);
    b = strip(b);
    if (ts.isIdentifier(a) && ts.isIdentifier(b)) return checker.getSymbolAtLocation(a) === checker.getSymbolAtLocation(b);
    if (ts.isPropertyAccessExpression(a) && ts.isPropertyAccessExpression(b)) {
      return a.name.text === b.name.text && a.expression.kind === K.ThisKeyword && b.expression.kind === K.ThisKeyword;
    }
    return false;
  };
  const isIndex = (node, symbol) => ts.isIdentifier(strip(node)) && checker.getSymbolAtLocation(strip(node)) === symbol;
  function loopOf(access, symbol) {
    for (let loop = access.parent; loop; loop = loop.parent) {
      if (ts.isFunctionLike(loop)) return undefined;
      if (!ts.isForStatement(loop) || !(loop.statement.pos <= access.pos && access.end <= loop.statement.end)) continue;
      const init = loop.initializer;
      const start = !init ? undefined : ts.isVariableDeclarationList(init)
        ? init.declarations.length === 1 && checker.getSymbolAtLocation(init.declarations[0].name) === symbol
          && init.declarations[0].initializer
        : ts.isBinaryExpression(init) && init.operatorToken.kind === K.EqualsToken && isIndex(init.left, symbol) && init.right;
      if (start) return { loop, start: strip(start) };
    }
    return undefined;
  }

  return function inBounds(access) {
    const array = strip(access.expression);
    const index = strip(access.argumentExpression);
    if (!ts.isIdentifier(index)) return false;
    if (!(ts.isIdentifier(array) || ts.isPropertyAccessExpression(array) && array.expression.kind === K.ThisKeyword)) return false;
    const symbol = checker.getSymbolAtLocation(index);
    const found = loopOf(access, symbol);
    if (!found) return false;
    const { loop, start } = found;
    if (!ts.isNumericLiteral(start) || !Number.isInteger(Number(start.text))) return false;
    const condition = loop.condition && strip(loop.condition);
    if (!condition || !ts.isBinaryExpression(condition) || condition.operatorToken.kind !== K.LessThanToken
        || !isIndex(condition.left, symbol)) return false;
    const bound = strip(condition.right);
    if (!ts.isPropertyAccessExpression(bound) || bound.name.text !== 'length' || !same(bound.expression, array)) return false;
    const step = loop.incrementor && strip(loop.incrementor);
    const increments = step && ((ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step))
      && step.operator === K.PlusPlusToken && isIndex(step.operand, symbol)
      || ts.isBinaryExpression(step) && step.operatorToken.kind === K.PlusEqualsToken && isIndex(step.left, symbol)
        && ts.isNumericLiteral(strip(step.right)) && strip(step.right).text === '1');
    if (!increments) return false;
    // The body must not change the index or the array.
    const property = ts.isPropertyAccessExpression(array) ? array.name.text : undefined;
    let safe = true;
    (function visit(node) {
      if (!safe) return;
      if (ts.isFunctionLike(node)) {
        safe = false;
        return;
      }
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        const left = strip(node.left);
        if (isIndex(left, symbol) || same(left, array)) safe = false;
        if (property && ts.isPropertyAccessExpression(left) && left.name.text === property) safe = false;
        if (ts.isPropertyAccessExpression(left) && left.name.text === 'length' && same(left.expression, array)) safe = false;
      }
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && isIndex(node.operand, symbol)
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) safe = false;
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = strip(node.expression);
        if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text) && same(callee.expression, array)) safe = false;
        // A local array passed to a call may be changed there.
        if (!property && (node.arguments ?? []).some(argument => same(argument, array))) safe = false;
        if (property) {
          for (const target of targetsOf(node)) if (changedBy(target).has(property)) safe = false;
        }
      }
      ts.forEachChild(node, visit);
    })(loop.statement);
    return safe;
  };
}
