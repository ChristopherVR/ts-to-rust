// The object model of a CommonJS JavaScript package: modules, their `require()` imports and
// `exports`, plain functions, and constructor functions with their prototypes, which become
// classes. Common declaration patterns are read statically, keeping their source text; the
// module initialization as a whole is also evaluated at compile time (src/js-eval.mjs), and
// the final heap decides what the static patterns cannot: members and statics added by
// load-time code, inheritance set up by helpers, and the values of module bindings computed at
// load time. A top-level statement the evaluator cannot run fails with its source location.
import ts from 'typescript';
import { evaluatePackage, JsFunction, JsObject, materialize, ownKeys } from './js-eval.mjs';

const K = ts.SyntaxKind;

// Whether a non-arrow function reads its own `this`.
export function usesThis(fn, includeLexical = false) {
  if (!includeLexical && ts.isArrowFunction(fn)) return false;
  let found = false;
  (function visit(node) {
    if (found) return;
    if (node.kind === ts.SyntaxKind.ThisKeyword) found = true;
    else if (node === fn || ts.isArrowFunction(node) || !ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  })(fn);
  return found;
}

export class JsError extends Error {}

// The checker can hand out a merged symbol for a JavaScript constructor function once it has
// checked the prototype assignments, so declarations are keyed by their declaration node.
export class SymbolMap {
  #map = new Map();
  static key(symbol) { return symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? symbol; }
  get(symbol) { return this.#map.get(SymbolMap.key(symbol)); }
  has(symbol) { return this.#map.has(SymbolMap.key(symbol)); }
  set(symbol, value) { this.#map.set(SymbolMap.key(symbol), value); return this; }
  delete(symbol) { return this.#map.delete(SymbolMap.key(symbol)); }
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
  const loadedValues = new Map();
  const variables = new SymbolMap();
  const namedImports = new Set();
  const callableImports = new SymbolMap();

  // Follow import aliases, `exports.x = y` and `var a = ns.a` to the declaration they name.
  function resolve(symbol, seen = new Set()) {
    while (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      if (callableImports.has(symbol)) return callableImports.get(symbol);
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
    if (ts.isIdentifier(node) && node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) node = node.parent;
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const ns = modules.get(fileOf.get(node.getSourceFile()))?.namespaces.get(checker.getSymbolAtLocation(node.expression));
      const item = modules.get(ns?.target)?.exports.get(node.name.text);
      if (item?.derived && item.symbol && (functions.has(item.symbol) || variables.has(item.symbol))) return item.symbol;
    }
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
  // Module initialization, evaluated at compile time.
  const heap = evaluatePackage(pkg, file => program.getSourceFile(file));
  const where = node => {
    const source = node.getSourceFile();
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${source.fileName}:${line + 1}:${character + 1}`;
  };
  // Whether a top-level statement ran at load time; otherwise why it could not.
  function evaluated(module, statement) {
    const state = heap.modules.get(module.file);
    const index = module.source.statements.indexOf(statement);
    if (state && index < state.completed) return { ok: true };
    const failure = state?.failure;
    if (!failure) return { ok: false, reason: 'module initialization was not evaluated' };
    const inside = failure.node.getSourceFile() === module.source && failure.node.pos >= statement.pos && failure.node.end <= statement.end;
    if (inside) return { ok: false, reason: failure.message, at: failure.node };
    if (index === state.completed) return { ok: false, reason: failure.message };
    return { ok: false, reason: `not evaluated: module initialization stops at ${where(failure.node)}: ${failure.message}` };
  }

  const used = new SymbolMap();
  for (const source of sources) {
    (function visit(node) {
      const proto = prototypeOf(node);
      if (proto) used.set(checker.getSymbolAtLocation(proto), true);
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const symbol = checker.getSymbolAtLocation(node.expression);
        used.set(symbol, true);
        // `var ParseError = errors.ParseError; ... new ParseError(...)` constructs the export.
        const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
        if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isPropertyAccessExpression(strip(decl.initializer))) {
          const target = resolve(checker.getSymbolAtLocation(strip(decl.initializer).name));
          if (target) used.set(target, true);
        }
        // A constructor with only instance fields has no prototype writes
        // to identify it in the exporting module.
        if (decl && ts.isVariableDeclaration(decl) && decl.initializer && decl.parent.parent.parent === source) {
          const required = requireOf(decl.initializer);
          const file = required && pkg.modules.get(fileOf.get(source)).requires.get(required);
          const value = file && heap.exportsOf(file);
          if (value instanceof JsFunction && ts.isFunctionDeclaration(value.node) && value.node.name) {
            used.set(checker.getSymbolAtLocation(value.node.name), true);
          }
        }
      }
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

  // Index writes once. Module initialization is evaluated at load time, so
  // only writes in function bodies require mutable storage in the program.
  const allWrites = new Set();
  const runtimeWrites = new Set();
  for (const source of sources) {
    (function visit(node, inside) {
      let target;
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) target = strip(node.left);
      else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target = strip(node.operand);
      if (target && ts.isIdentifier(target)) {
        const symbol = checker.getSymbolAtLocation(target);
        allWrites.add(symbol);
        if (inside) runtimeWrites.add(symbol);
      }
      const nested = inside || isFunctionLike(node);
      ts.forEachChild(node, child => visit(child, nested));
    })(source, false);
  }
  // A top-level function declaration replaced at load time (e.g. feature-detected `__set__ = ...`)
  // uses the live function from module initialization when no function body reassigns it.
  for (const info of functions.values()) {
    if (runtimeWrites.has(info.symbol)) continue;
    const state = heap.modules.get(info.module.file);
    const live = state?.status === 'done' ? state.scope.vars.get(info.name)?.value : undefined;
    let env = live instanceof JsFunction ? live.scope : undefined;
    while (env && env !== state?.scope && !env.vars?.size) env = env.parent;
    if (live instanceof JsFunction && live.node !== info.decl
        && (ts.isFunctionExpression(live.node) || ts.isArrowFunction(live.node))
        && live.node.body && env === state.scope) {
      const prev = info.decl;
      info.decl = live.node;
      const entry = info.module.declarations.find(d => d.kind === 'function' && d.info === info && d.node === prev);
      if (entry) entry.node = live.node;
    }
  }

  // Pass 2: the remaining top-level statements.
  for (const module of modules.values()) {
    const { source } = module;
    const state = heap.modules.get(module.file);
    for (const statement of source.statements) {
      try {
        // The statement where initialization stops (it throws, or the evaluator cannot run it):
        // the module cannot load as the static patterns would describe it.
        if (state?.status === 'failed' && source.statements.indexOf(statement) === state.completed) {
          const run = evaluated(module, statement);
          throw new JsError(`${where(run.at ?? statement)}: unsupported top-level statement in a JavaScript module: ${run.reason}`);
        }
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
              if (allWrites.has(symbol)) jsFail(declaration, 'a module binding holding require() must not be reassigned');
              module.namespaces.set(symbol, { symbol, name: declaration.name.text, target: pkg.modules.get(module.file).requires.get(required),
                builtin: pkg.modules.get(module.file).builtins?.get(required), declaration });
              continue;
            }
            const init = declaration.initializer && strip(declaration.initializer);
            if (init && ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression)) {
              const namespace = module.namespaces.get(checker.getSymbolAtLocation(init.expression));
              const viaRequire = requireOf(init.expression);
              if (namespace || viaRequire !== undefined) {
                if (allWrites.has(symbol)) jsFail(declaration, 'a module binding imported from another module must not be reassigned');
                module.named.set(symbol, { symbol, name: declaration.name.text, imported: init.name.text, namespace, declaration });
                namedImports.add(declaration);
                continue;
              }
            }
            if (init && ts.isPropertyAccessExpression(init) && requireOf(init.expression) !== undefined) {
              if (allWrites.has(symbol)) jsFail(declaration, 'a module binding imported from another module must not be reassigned');
              const target = pkg.modules.get(module.file).requires.get(requireOf(init.expression));
              module.named.set(symbol, { symbol, name: declaration.name.text, imported: init.name.text, target, declaration });
              namedImports.add(declaration);
              continue;
            }
            // Runtime writes need private storage initialized from the evaluated module.
            const mutable = runtimeWrites.has(symbol);
            const loadTime = allWrites.has(symbol);
            if ((!declaration.initializer || loadTime) && !evaluated(module, statement).ok) {
              jsFail(declaration, 'a module variable without an initializer or assigned at load time needs evaluation: '
                + evaluated(module, statement).reason);
            }
            // `const f = x => ...` that is never reassigned is a function of the module: its
            // declared and caller types reach its parameters as a declaration's would.
            if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init) && !init.name) && !loadTime && !usesThis(init, true)) {
              const info = { name: declaration.name.text, symbol, decl: init, module };
              functions.set(symbol, info);
              module.declarations.push({ kind: 'function', info, node: init });
              continue;
            }
            const info = { name: declaration.name.text, symbol, declaration, init: declaration.initializer && unfrozen(declaration.initializer),
              module, loadTime: loadTime || !declaration.initializer,
              ...(mutable ? { mutableState: true, failure: 'mutable module state is unsupported: ' + declaration.name.text } : {}) };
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
                // A shorthand name's own symbol is the property; the export is the binding it reads.
                const symbol = resolve(checker.getShorthandAssignmentValueSymbol(property));
                module.exports.set(property.name.text, { name: property.name.text, value: property.name, symbol, node: property });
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
        if (!(error instanceof JsError)) throw error;
        // A statement outside the static patterns: its effects come from the evaluated heap.
        const declares = ts.isVariableStatement(statement) || ts.isFunctionDeclaration(statement);
        const run = declares ? undefined : evaluated(module, statement);
        if (run?.ok) {
          module.removed.add(statement);
          continue;
        }
        const message = declares ? error
          : new JsError(`${where(run.at ?? statement)}: unsupported top-level statement in a JavaScript module: ${run.reason}`);
        if (!errors) throw message;
        errors.push(message.message);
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

  importHeap();

  // ---- The evaluated heap ----
  // A function value written by load-time code keeps its source text in the compiled class, so
  // every name it uses must mean the same thing there: it must not capture a local of the
  // load-time code that created it.
  function capturedLocal(fn) {
    let found;
    (function visit(node) {
      if (found) return;
      if (ts.isIdentifier(node)
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
        if (decl && !(decl.pos >= fn.pos && decl.end <= fn.end)) {
          const owner = ts.findAncestor(decl.parent, isFunctionLike);
          if (owner && owner.pos <= fn.pos && fn.end <= owner.end) found = node.text;
        }
      }
      if (ts.isArrowFunction(fn) && node.kind === K.ThisKeyword && ts.findAncestor(fn.parent, isFunctionLike)) found = 'this';
      ts.forEachChild(node, visit);
    })(fn.body ?? fn);
    return found;
  }
  // A heap value as a member: a function (method), an accessor pair, or a constant.
  function heapMember(key, prop, owner, prototype = false) {
    const name = typeof key === 'symbol' ? `[${key.description}]` : key;
    const functionNode = (value, what) => {
      if (!(value instanceof JsFunction)) return { error: `${what} ${name} is not a function of the package` };
      const fn = value.node;
      if (fn.getSourceFile() !== owner.getSourceFile()
          && !(prototype && what === 'member' && fileOf.has(fn.getSourceFile()))) {
        return { error: `${what} ${name} is a function of another module` };
      }
      const local = capturedLocal(fn);
      if (local) return { error: `${what} ${name} captures ${local}, a local of load-time code` };
      return { fn };
    };
    if (!('value' in prop)) {
      const member = { kind: 'accessor', key, node: prop.site ?? owner };
      for (const which of ['get', 'set']) {
        if (prop[which] === undefined) continue;
        const found = functionNode(prop[which], 'accessor');
        if (found.error) return found;
        member[which] = found.fn;
      }
      return { member };
    }
    if (prop.value instanceof JsFunction) {
      const found = functionNode(prop.value, 'member');
      if (found.error) return found;
      return { member: { kind: 'method', key, fn: found.fn, node: prop.site ?? found.fn } };
    }
    const constant = materialize(prop.value, heap);
    if (constant.error) return { error: `member ${name} holds ${constant.error}` };
    return { member: { kind: 'data', key, constant: { value: prop.value, text: constant.text }, readonly: !prop.writable, node: prop.site ?? owner } };
  }
  function sameMember(a, b) {
    if (!a || a.kind !== b.kind) return false;
    if (a.kind === 'method') return a.fn === b.fn;
    if (a.kind === 'accessor') return a.get === b.get && a.set === b.set;
    // A statically read data member keeps its source initializer.
    return a.init !== undefined ? !b.readonly : a.readonly === b.readonly && a.constant?.text === b.constant.text;
  }
  function importHeap() {
    // TypeScript-downleveled ES5 classes (`var C = (function () { function C() {} C.prototype.m = ...; return C; }())`):
    // promote a module variable whose load-time value is a constructor with prototype members to a class.
    for (const info of [...variables.values()]) {
      if (info.mutableState || info.loadTime) continue;
      const state = heap.modules.get(info.module.file);
      if (state?.status !== 'done') continue;
      const value = state.scope.vars.get(info.name)?.value;
      if (!(value instanceof JsFunction) || value.node.getSourceFile() !== info.module.source
          || value.node.parent === info.module.source) continue;
      const prototype = value.props.get('prototype')?.value;
      if (!(prototype instanceof JsObject) || !ownKeys(prototype).some(key => key !== 'constructor')) continue;
      if (capturedLocal(value.node)) continue;
      variables.delete(info.symbol);
      const classInfo = { name: info.name, symbol: info.symbol, decl: value.node, module: info.module,
        members: new Map(), statics: new Map(), base: undefined, superCall: undefined, order: classes.size };
      classes.set(info.symbol, classInfo);
      const entry = info.module.declarations.find(d => d.kind === 'variable' && d.info === info);
      if (entry) {
        entry.kind = 'class';
        entry.info = classInfo;
      }
    }
    const functionValue = info => {
      const state = heap.modules.get(info.module.file);
      if (state?.status !== 'done') return undefined;
      const value = state.scope.vars.get(info.name)?.value;
      return value instanceof JsFunction && value.node === info.decl ? value : undefined;
    };
    const byPrototype = new Map();
    for (const info of classes.values()) {
      const fn = functionValue(info);
      const prototype = fn?.props.get('prototype').value;
      if (prototype instanceof JsObject) byPrototype.set(prototype, info);
    }
    for (const info of classes.values()) {
      info.failures = [];
      info.omitted = [];
      const fn = functionValue(info);
      if (!fn) continue;
      const prototype = fn.props.get('prototype').value;
      if (!(prototype instanceof JsObject)) {
        info.failures.push({ node: info.decl, message: 'the prototype is not an object' });
        continue;
      }
      // Inheritance: the prototype's own prototype.
      if (prototype.proto === heap.ErrorPrototype) info.extendsError = true;
      else if (prototype.proto !== heap.ObjectPrototype) {
        const base = byPrototype.get(prototype.proto);
        if (!base) info.failures.push({ node: info.decl, message: 'the prototype inherits from an object that is not a constructor prototype' });
        else if (info.base !== base) {
          try {
            setBase(info, base, info.decl);
          } catch (error) {
            if (!(error instanceof JsError)) throw error;
            info.failures.push({ node: info.decl, message: error.message.replace(/^.*?:\d+:\d+: /u, '') });
          }
        }
      } else if (info.base) info.failures.push({ node: info.decl, message: 'the evaluated prototype has no base' });
      // Members: the final prototype's own properties.
      const keys = ownKeys(prototype);
      for (const key of [...info.members.keys()]) if (!keys.includes(key)) info.members.delete(key);
      for (const key of keys) {
        const prop = prototype.props.get(key);
        if (key === 'constructor') {
          if (!('value' in prop) || prop.value !== fn) info.failures.push({ node: prop.site ?? info.decl, message: 'prototype.constructor is not its own constructor' });
          continue;
        }
        if (key === Symbol.iterator) {
          // Compiled code cannot iterate an instance (no `for...of` over class instances), so the
          // member is unreachable; a program that iterates one fails to type-check.
          info.omitted.push('[Symbol.iterator]');
          info.members.delete(key);
          continue;
        }
        const found = heapMember(key, prop, info.decl, true);
        if (found.error) {
          info.failures.push({ node: prop.site ?? info.decl, message: found.error });
          info.members.delete(key);
          continue;
        }
        if (typeof key === 'symbol') {
          info.failures.push({ node: prop.site ?? info.decl, message: 'symbol-keyed members are unsupported' });
          continue;
        }
        if (!sameMember(info.members.get(key), found.member)) info.members.set(key, found.member);
      }
      // Statics: the constructor's own properties.
      const statics = ownKeys(fn).filter(key => key !== 'prototype' && key !== 'name' && key !== 'length');
      for (const key of [...info.statics.keys()]) if (!statics.includes(key)) info.statics.delete(key);
      for (const key of statics) {
        const found = typeof key === 'symbol' ? { error: 'symbol-keyed statics are unsupported' } : heapMember(key, fn.props.get(key), info.decl);
        if (found.error) {
          info.failures.push({ node: fn.props.get(key).site ?? info.decl, message: found.error,
            staticKey: typeof key === 'string' ? key : undefined });
          info.statics.delete(key);
          continue;
        }
        if (!sameMember(info.statics.get(key), found.member)) info.statics.set(key, found.member);
      }
    }
    // Plain functions given properties at load time.
    for (const info of functions.values()) {
      const state = heap.modules.get(info.module.file);
      const fn = state?.status === 'done' ? state.scope.vars.get(info.name)?.value : undefined;
      if (!(fn instanceof JsFunction) || fn.node !== info.decl) continue;
      const own = ownKeys(fn).filter(key => key !== 'prototype' && key !== 'name' && key !== 'length');
      if (!own.length) continue;
      info.properties = own.map(String);
      // Constant data properties become module constants (`walkDOM.STOP` -> `walkDOM_STOP`): a
      // load-time value as a literal, or a symbol made by the assignment `F.key = Symbol('...')`
      // (evaluated once, as at load time).
      info.constants = new Map();
      for (const key of own) {
        const prop = fn.props.get(key);
        if (typeof key === 'symbol' || !('value' in prop)) {
          info.constantFailure = `property ${String(key)} of function ${info.name} is not a data property`;
          continue;
        }
        let text = materialize(prop.value, heap).text;
        if (typeof prop.value === 'symbol') {
          const site = info.module.source.statements.map(statement => ts.isExpressionStatement(statement) && strip(statement.expression))
            .find(expression => expression && ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
              && ts.isPropertyAccessExpression(expression.left) && ts.isIdentifier(expression.left.expression)
              && expression.left.expression.text === info.name && expression.left.name.text === key);
          const init = site && strip(site.right);
          if (init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'Symbol'
              && init.arguments.length <= 1 && init.arguments.every(ts.isStringLiteral)) text = init.getText(info.module.source);
        }
        if (text === undefined) info.constantFailure = `property ${key} of function ${info.name} holds a value computed at load time`;
        else info.constants.set(key, { value: prop.value, text });
      }
    }
    // `{ can: (function() { ... })() }` in an object written out as its literal (it holds
    // functions): the primitive that call gave when the module loaded.
    const loadedFields = (literal, value) => {
      for (const property of literal.properties) {
        const key = ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ? property.name.text : undefined;
        const held = key !== undefined ? value.props.get(key) : undefined;
        if (!held || !('value' in held)) continue;
        const init = strip(property.initializer);
        if (ts.isObjectLiteralExpression(init) && held.value instanceof JsObject && held.value.origin === init) loadedFields(init, held.value);
        else if (ts.isCallExpression(init) && !init.arguments.length && ts.isFunctionLike(strip(init.expression))
            && (held.value === null || ['undefined', 'string', 'number', 'boolean'].includes(typeof held.value))) {
          const constant = materialize(held.value, heap);
          if (!constant.error) loadedValues.set(init, constant.text);
        }
      }
    };
    // Module variables: the binding's value at the end of initialization.
    for (const info of variables.values()) {
      const state = heap.modules.get(info.module.file);
      if (state?.status !== 'done') continue;
      const value = state.scope.vars.get(info.name)?.value;
      if (info.mutableState) {
        // An exported CommonJS property is a snapshot, not a live binding.
        // Keep those separate from the private scalar state supported here.
        if (value !== null && !['undefined', 'string', 'number', 'boolean'].includes(typeof value)) continue;
        if ([...info.module.exports.values()].some(exp => valueAt(strip(exp.value)) === info.symbol)) continue;
        const initial = materialize(value, heap);
        if (!initial.error) {
          info.constant = { value, text: initial.text };
          delete info.failure;
        }
        continue;
      }
      const init = info.init && strip(info.init);
      if (heap.isObjectToString(value)) {
        info.builtinAlias = 'Object.prototype.toString';
        continue;
      }
      const fresh = init && !info.loadTime && (
        (ts.isObjectLiteralExpression(init) && value instanceof JsObject && value.origin === init && !value.mutated)
        || (ts.isArrayLiteralExpression(init) && heap.arrayOrigin(value) === init && !heap.isMutatedArray(value))
        || ts.isRegularExpressionLiteral(init) || ts.isFunctionExpression(init) || ts.isArrowFunction(init)
        || ts.isNumericLiteral(init) || ts.isStringLiteral(init));
      if (fresh) {
        if (value instanceof JsObject) loadedFields(init, value);
        continue;
      }
      // An alias of a built-in global constructor (`var u8 = Uint8Array`): uses name the global.
      const global = heap.globalName(value);
      if (global && ts.isIdentifier(strip(info.init ?? info.declaration)) && strip(info.init).text === global) {
        info.builtinAlias = global;
        continue;
      }
      const constant = materialize(value, heap);
      if (value?.nodeBuiltin) {
        // A Node.js built-in module or function, read at load time (a feature test): code
        // that uses it fails when it is compiled, code that does not compiles.
        info.failure = `${info.name} holds the Node.js built-in ${value.nodeBuiltin}, which compiled code does not provide`;
        info.nodeBuiltin = value.nodeBuiltin;
      } else if (!constant.error) info.constant = { value, text: constant.text };
      else if (info.loadTime || value instanceof JsObject && value.origin && value.mutated || heap.arrayOrigin(value) && heap.isMutatedArray(value)) {
        info.failure = `the value of ${info.name} is computed at load time and holds ${constant.error}`;
      }
    }
    // Exports the evaluated heap holds that no static pattern names (`assign(pako, deflate,
    // inflate)` then `module.exports = pako`): the own enumerable properties of the final
    // exports object, when no static pattern describes the module's exports (it has none, or
    // replaces `module.exports` with an object built at load time). A top-level function
    // declaration is exported by name; other values are constants computed at load time (below).
    for (const module of modules.values()) {
      const state = heap.modules.get(module.file);
      if (state?.status !== 'done') continue;
      const exportsObject = state.module.props.get('exports')?.value;
      const site = module.source.statements.find(statement => ts.isExpressionStatement(statement)
        && ts.isBinaryExpression(strip(statement.expression)) && isModuleExports(strip(strip(statement.expression).left)))
        ?? module.source.statements[0];
      const declaredFunction = value => value instanceof JsFunction && ts.isFunctionDeclaration(value.node) && value.node.name
        && value.node.parent === value.node.getSourceFile() && fileOf.has(value.node.getSourceFile());
      // `module.exports = F`: the module is the function (TypeScript's `export =`), which an ES
      // module sees as its default export (`import F from '...'`); F's own properties are its
      // statics.
      if (exportsObject instanceof JsFunction) {
        if (declaredFunction(exportsObject) && !module.exports.size) {
          module.exports.set('default', { name: 'default', value: exportsObject.node.name, node: site, derived: true });
        } else if (!module.exports.size && ts.isExpressionStatement(site)
            && ts.isBinaryExpression(strip(site.expression)) && strip(strip(site.expression).right) === exportsObject.node
            && (ts.isFunctionExpression(exportsObject.node) || ts.isArrowFunction(exportsObject.node))
            && !usesThis(exportsObject.node, true)) {
          // Keep a directly assigned callable in its defining module. Its
          // require() callers supply evidence just like named function calls.
          const fn = exportsObject.node;
          let name = 'tsrDefault';
          while (module.source.identifiers.has(name)) name += 'X';
          const symbol = fn.name && checker.getSymbolAtLocation(fn.name) || { name, valueDeclaration: fn };
          const info = { name, symbol, decl: fn, module };
          functions.set(symbol, info);
          module.declarations.push({ kind: 'function', info, node: fn });
          module.exports.set('default', { name: 'default', symbol, value: fn, node: site, derived: true });
        }
        continue;
      }
      if (!(exportsObject instanceof JsObject) || exportsObject.builtin) continue;
      const extend = module.exports.size && exportsObject === state.exports;
      for (const key of ownKeys(exportsObject)) {
        if (typeof key === 'symbol' || module.exports.has(key)) continue;
        const prop = exportsObject.props.get(key);
        if (!prop.enumerable) continue;
        const value = prop.value;
        // A module can install helpers from a table during initialization.
        // Keep the selected body in its lexical module and let each call
        // contribute argument types as for a direct exports.f assignment.
        if (value instanceof JsFunction && value.node.getSourceFile() === module.source
            && (ts.isFunctionExpression(value.node) || ts.isArrowFunction(value.node))
            && ts.isPropertyAssignment(value.node.parent)
            && !ts.findAncestor(value.node.parent, isFunctionLike) && !usesThis(value.node, true)
            && ts.isIdentifierText(key, ts.ScriptTarget.Latest)) {
          module.exports.set(key, { name: key, value: value.node, node: value.node.parent, derived: true });
          continue;
        }
        // Feature tests and computed keys can add primitives alongside
        // ordinary exports. Use the final own data property, never a getter.
        if ('value' in prop && ts.isIdentifierText(key, ts.ScriptTarget.Latest)
            && (value === null || ['boolean', 'number', 'string', 'undefined'].includes(typeof value))) {
          // Several keys can come from one loop or feature test. Give each
          // binding a distinct declaration for SymbolMap and inference.
          const declaration = ts.setTextRange(ts.factory.createIdentifier(key), site);
          declaration.parent = module.source;
          module.exports.set(key, { name: key, value: site, node: declaration, derived: true });
          continue;
        }
        if (extend) continue;
        module.exports.set(key, { name: key, value: declaredFunction(value) ? value.node.name : site, node: site, derived: true });
      }
    }
    // Exports of values that are not declarations: constants computed at load time.
    for (const module of modules.values()) {
      const state = heap.modules.get(module.file);
      if (state?.status !== 'done') continue;
      const exportsObject = state.module.props.get('exports')?.value;
      // A call through exports.f becomes a direct call in the typed
      // module. Its local name must be visible at each such call site.
      const shadowed = new Set();
      (function visit(node) {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
            && node.expression.text === 'exports' && module.exports.has(node.name.text)
            && checker.resolveName(node.name.text, node, ts.SymbolFlags.Value, false)) shadowed.add(node.name.text);
        ts.forEachChild(node, visit);
      })(module.source);
      for (const exported of module.exports.values()) {
        const value = exported.value;
        const prop = exportsObject instanceof JsObject && exportsObject.props.get(exported.name);
        // `exports.a = a` keeps the value `a` had then; the export names the variable instead.
        if (ts.isIdentifier(value) && value.getSourceFile() === module.source && prop && 'value' in prop) {
          const held = state.scope.vars.get(value.text);
          if (held && 'value' in held && !Object.is(held.value, prop.value)) {
            jsFail(exported.node, `the export ${exported.name} keeps the value ${value.text} had before the module changed it, which is unsupported`);
          }
        }
        if (exported.symbol || ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) continue;
        if (!prop || !('value' in prop)) continue;
        const left = ts.isBinaryExpression(exported.node) ? strip(exported.node.left) : undefined;
        const symbol = (left && ts.isPropertyAccessExpression(left) ? checker.getSymbolAtLocation(left.name) : undefined)
          ?? (ts.isPropertyAssignment(exported.node) ? checker.getSymbolAtLocation(exported.node.name) : undefined)
          ?? { name: exported.name, valueDeclaration: exported.node };
        exported.symbol = symbol;
        // A directly exported function has its module's lexical scope. Register
        // the actual function body so callers can supply argument evidence.
        if ((ts.isFunctionExpression(value) || ts.isArrowFunction(value))
            && prop.value instanceof JsFunction && prop.value.node === value && !usesThis(value, true)
            && ts.isIdentifierText(exported.name, ts.ScriptTarget.Latest)) {
          let name = exported.name;
          if (shadowed.has(name) || checker.resolveName(name, module.source, ts.SymbolFlags.Value, false)
              || ts.stringToToken(name) !== undefined) {
            name = 'tsrExport_' + name;
            while (module.source.identifiers.has(name)) name += 'X';
          }
          const info = { name, symbol, decl: value, module };
          functions.set(symbol, info);
          module.declarations.push({ kind: 'function', info, node: value });
          continue;
        }
        const constant = materialize(prop.value, heap);
        let name = exported.name;
        if (ts.stringToToken(name) !== undefined
            || exported.derived && (shadowed.has(name) || checker.resolveName(name, module.source, ts.SymbolFlags.Value, false))) {
          name = 'tsrExport_' + name;
          while (module.source.identifiers.has(name) || module.exports.has(name)) name += 'X';
        }
        const info = { name, symbol, declaration: exported.node, init: undefined, module, synthetic: true,
          ...(constant.error ? { failure: `the exported value ${exported.name} holds ${constant.error}` } : { constant: { value: prop.value, text: constant.text } }) };
        variables.set(symbol, info);
        module.declarations.push({ kind: 'variable', info, node: exported.node });
      }
    }
  }

  for (const module of modules.values()) {
    for (const ns of module.namespaces.values()) {
      const target = modules.get(ns.target);
      const exported = target?.exports.get('default');
      if (!exported?.derived) continue;
      const symbol = exported.symbol ?? resolve(checker.getSymbolAtLocation(exported.value));
      const info = functions.get(symbol) ?? classes.get(symbol);
      if (!info || info.module !== target) continue;
      callableImports.set(ns.symbol, symbol);
      ns.callable = true;
      module.named.set(ns.symbol, { ...ns, imported: info.name });
    }
  }

  // A plain constructor may install a method as an own field. A class
  // method can serve its calls if the receiver cannot observe it before
  // installation, it does not close over constructor locals, and there is
  // no inheritance or prototype member to shadow.
  const methodInitializers = new Set();
  const bases = new Set([...classes.values()].map(info => info.base));
  function installedMethods(info) {
    if (info.base || info.extendsError || bases.has(info)) return;
    const fields = new Set();
    const candidates = [];
    for (const statement of info.decl.body.statements) {
      if (statement === info.factoryGuard) continue;
      const assignment = ts.isExpressionStatement(statement) && strip(statement.expression);
      if (!assignment || !ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken
          || !ts.isPropertyAccessExpression(assignment.left) || assignment.left.expression.kind !== K.ThisKeyword) {
        // Guards and local declarations are harmless until the receiver is used.
        if (ts.isFunctionDeclaration(statement)
            || contains(statement, node => node.kind === K.ThisKeyword || ts.isReturnStatement(node))) return;
        continue;
      }
      const key = assignment.left.name.text;
      if (fields.has(key) || info.members.has(key) || key === '__proto__' || key === 'constructor') return;
      fields.add(key);
      const fn = strip(assignment.right);
      if (!ts.isFunctionExpression(fn) || fn.name || fn.asteriskToken || fn.modifiers?.length) {
        if (contains(fn, node => node.kind === K.ThisKeyword)) return;
        continue;
      }
      if (!usesThis(fn)) continue;
      // Moving a function out of the constructor would lose its environment.
      if (contains(fn, node => {
        if (!ts.isIdentifier(node)) return false;
        if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return false;
        const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
        return decl && decl.getSourceFile() === info.decl.getSourceFile()
          && info.decl.pos < decl.pos && decl.end <= info.decl.end
          && !(fn.pos <= decl.pos && decl.end <= fn.end);
      })) continue;
      candidates.push({ key, statement, fn });
    }
    for (const { key, statement, fn } of candidates) {
      info.members.set(key, { kind: 'method', fn, node: statement });
      methodInitializers.add(statement);
    }
  }

  function contains(node, test) {
    return test(node) || ts.forEachChild(node, child => contains(child, test));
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
          // A constructor calling another class's constructor (a mixin such as readable-stream's
          // Duplex, which runs both Readable and Writable) fails where the program reaches it.
          if (called !== info.base) info.failures.push({ node: expression, message: 'a constructor can only call its own base constructor' });
          else if (info.superCall) info.failures.push({ node: expression, message: 'the base constructor is called twice' });
          else info.superCall = { statement, call: expression };
        }
      }
    }
    // `if (!(this instanceof F)) return new F(a, b);` first in F (the guard that lets F be called
    // without `new`): a construction of F or of a subclass never takes it, so it is left out.
    const [first] = body.statements;
    if (first && factoryGuard(first, info)) info.factoryGuard = first;
    installedMethods(info);
    (function visit(node) {
      if (node === info.factoryGuard) return;
      if (node !== info.decl && isFunctionLike(node) && !ts.isArrowFunction(node)) return;
      if (ts.isReturnStatement(node) && node.expression) {
        info.failures.push({ node, message: 'a constructor function that returns a value is unsupported' });
        return;
      }
      ts.forEachChild(node, visit);
    })(body);
  }

  // Environment variables read while loading, as unset: the program checks them at start.
  const environment = [...new Map(heap.environment.map(({ name, node }) => {
    const origin = node ? where(node) : pkg.entry;
    return [name + '\0' + origin, { name, origin }];
  })).values()];
  const model = { loadedValues, methodInitializers, program, checker, pkg, modules, classes, functions, variables, resolve, valueAt, classOfIdentifier, findMember,
    environment };
  model.requiredInstanceClass = node => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword) return;
    const call = strip(node.right);
    const specifier = requireOf(call);
    if (specifier === undefined || checker.getSymbolAtLocation(call.expression)?.valueDeclaration) return;
    const file = fileOf.get(node.getSourceFile());
    const target = modules.get(pkg.modules.get(file)?.requires.get(specifier));
    const exported = target?.exports.get('default');
    if (!exported?.derived) return;
    const info = classes.get(exported.symbol ?? resolve(checker.getSymbolAtLocation(exported.value)));
    if (info?.module === target) return info;
  };
  model.inBounds = boundsProver(model);
  // A load-time call of a top-level function declaration (see heap.callFunction).
  model.evaluateCall = (fn, args) => heap.callFunction(fileOf.get(fn.getSourceFile()), fn.name.text, args);
  // A compile-time evaluation of an expression of run-time code (see heap.fold).
  model.fold = (node, bindings) => heap.fold(fileOf.get(node.getSourceFile()), node, bindings);
  model.exportsOf = file => heap.exportsOf(file);
  // A constructor selected from a required module may have been re-exported
  // through an object assembled by the package's initialization code.
  model.constructorTables = new Map();
  const constructors = new Map([...classes.values()].map(info => [info.decl, info]));
  for (const module of modules.values()) {
    if (!module.namespaces.size) continue;
    (function visit(node) {
      if (ts.isNewExpression(node) && ts.isElementAccessExpression(node.expression)
          && ts.isIdentifier(node.expression.expression) && !node.arguments?.some(ts.isSpreadElement)) {
        const base = node.expression.expression;
        const ns = module.namespaces.get(checker.getSymbolAtLocation(base));
        const object = ns?.target && heap.exportsOf(ns.target);
        if (object instanceof JsObject && !(object instanceof JsFunction)) {
          const choices = new Map();
          for (const [key, desc] of object.props) {
            const info = desc.value instanceof JsFunction && constructors.get(desc.value.node);
            if (info) choices.set(key, info);
          }
          if (choices.size) model.constructorTables.set(base, { ns, choices });
        }
      }
      ts.forEachChild(node, visit);
    })(module.source);
  }
  model.functionNames = new Map([...functions.values()].map(info => [info.decl, info.name]));
  model.lookupTables = isDefaultsCall => lookupTables(model, heap, fileOf, isDefaultsCall);
  // A data property of a required module may be the original host
  // constructor, even when initialization chose it using a feature test.
  model.exportedGlobal = node => {
    if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return;
    const module = modules.get(fileOf.get(node.getSourceFile()));
    const target = module?.namespaces.get(checker.getSymbolAtLocation(node.expression))?.target;
    if (!target) return;
    const object = heap.exportsOf(target);
    if (!(object instanceof JsObject)) return;
    const prop = object.props.get(node.name.text);
    const name = prop && 'value' in prop && heap.globalName(prop.value);
    if (name) return { name, target };
  };
  specializeRecordImports(model, callableImports);
  model.isBuiltin = object => heap.isBuiltin(object);
  return model;
}

// A private record constructor can have a different payload type in each
// consumer. Only specialize when every import is used solely to allocate
// records. An escaping binding or instanceof test needs one shared class.
function specializeRecordImports({ classes, modules, checker, pkg }, callableImports) {
  const groups = new Map();
  const direct = new Set();
  for (const module of modules.values()) for (const ns of module.namespaces.values()) {
    const info = classes.get(callableImports.get(ns.symbol));
    if (!info || info.module.file !== ns.target || ns.target === pkg.entry || !isRecordConstructor(info)) continue;
    if (!groups.has(ns.target)) groups.set(ns.target, { info, imports: [] });
    groups.get(ns.target).imports.push({ module, ns });
    direct.add(strip(ns.declaration.initializer));
  }
  for (const [file, group] of groups) if (group.imports.length < 2) groups.delete(file);
  for (const module of modules.values()) {
    if (!groups.size) return;
    const aliases = new Set([...module.namespaces.values()].filter(ns => groups.has(ns.target)).map(ns => ns.name));
    const requires = pkg.modules.get(module.file).requires;
    function visit(node) {
      if (ts.isCallExpression(node) && !direct.has(node)) {
        const specifier = requireOf(node);
        if (specifier !== undefined) groups.delete(requires.get(specifier));
      }
      if (ts.isIdentifier(node) && aliases.has(node.text)) {
        const parent = node.parent;
        const symbol = ts.isShorthandPropertyAssignment(parent)
          ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
        const ns = module.namespaces.get(symbol);
        if (ns && node !== ns.declaration.name &&
            !(ts.isNewExpression(parent) && parent.expression === node && !parent.arguments?.length)) {
          groups.delete(ns.target);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(module.source);
  }
  for (const { info, imports } of groups.values()) {
    info.recordOrigin = info.symbol;
    let index = 1;
    for (const { module, ns } of imports.slice(1)) {
      let name;
      do { name = info.name + 'Record' + ++index; }
      while (info.module.source.identifiers.has(name) || info.module.exports.has(name));
      const symbol = { name };
      const copy = { ...info, name, symbol, order: classes.size };
      classes.set(symbol, copy);
      info.module.declarations.push({ kind: 'class', info: copy, node: info.decl });
      callableImports.set(ns.symbol, symbol);
      module.named.get(ns.symbol).imported = name;
    }
  }
}

function isRecordConstructor({ decl, module, base, members, statics, failures }) {
  if (base || members.size || statics.size || failures?.length || !ts.isFunctionDeclaration(decl)
      || decl.parameters.length || !decl.body || module.exports.size !== 1) return false;
  for (const statement of module.source.statements) {
    if (statement === decl) continue;
    if (!ts.isExpressionStatement(statement)) return false;
    const expr = statement.expression;
    if (ts.isStringLiteral(expr)) continue;
    if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken
        || !isModuleExports(expr.left) || !ts.isIdentifier(expr.right) || expr.right.text !== decl.name.text) return false;
  }
  let nullable = false;
  for (const statement of decl.body.statements) {
    if (!ts.isExpressionStatement(statement)) return false;
    const expr = statement.expression;
    if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken
        || !ts.isPropertyAccessExpression(expr.left) || expr.left.expression.kind !== ts.SyntaxKind.ThisKeyword
        || expr.left.name.text === '__proto__') return false;
    if (expr.right.kind === ts.SyntaxKind.NullKeyword) nullable = true;
    else if (!ts.isNumericLiteral(expr.right) && !ts.isStringLiteral(expr.right)
        && expr.right.kind !== ts.SyntaxKind.TrueKeyword && expr.right.kind !== ts.SyntaxKind.FalseKeyword) return false;
  }
  return nullable;
}

// A computed read of require('./handlers') sees the final CommonJS
// exports object. Preserve its own key order, including integer keys.
// Keep handler bodies in their original modules so imports stay lexical.
function lookupTables(model, heap, fileOf, isDefaultsCall) {
  const { modules, checker } = model;
  const tables = new Map();
  const handlers = new Map();
  const names = new Set();
  function fresh(prefix) {
    let name = prefix + names.size;
    while (names.has(name) || [...modules.values()].some(unit => unit.source.identifiers.has(name))) name += 'X';
    names.add(name);
    return name;
  }
  // Rebuild only dense constructor tables whose rows cannot escape from
  // their constructor. Each assignment stores one argument as an own field.
  function rowConstructor(entry) {
    if (!ts.isNewExpression(entry) || !ts.isIdentifier(entry.expression)) return false;
    const fn = model.valueAt(entry.expression)?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body
        || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false;
    return fn.body.statements.every(statement => {
      if (!ts.isExpressionStatement(statement)) return false;
      const expr = statement.expression;
      return ts.isBinaryExpression(expr) && expr.operatorToken.kind === K.EqualsToken
        && ts.isPropertyAccessExpression(expr.left) && expr.left.expression.kind === K.ThisKeyword
        && ts.isIdentifier(expr.right) && fn.parameters.some(p => p.name.text === expr.right.text);
    });
  }
  function literal(value, table, seen, row = false) {
    if (value instanceof JsFunction) {
      const fn = value.node;
      if (usesThis(fn, true) || fn.asteriskToken || ts.findAncestor(fn.parent, ts.isFunctionLike)
          || !(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) return;
      const module = modules.get(fileOf.get(fn.getSourceFile()));
      if (!module) return;
      if (!handlers.has(fn)) handlers.set(fn, { fn, module, name: fresh('tsrExportHandler') });
      const handler = handlers.get(fn);
      table.handlers.add(handler);
      return handler.name;
    }
    if (!(value instanceof JsObject)) return materialize(value, heap).text;
    if (seen.has(value) || value.builtin || !row && value.proto !== null && value.proto !== heap.ObjectPrototype) return;
    seen.add(value);
    const parts = [];
    for (const key of ownKeys(value)) {
      const prop = value.props.get(key);
      if (typeof key !== 'string' || key === '__proto__' || !prop.enumerable || !('value' in prop)) return;
      if (row && (Array.isArray(prop.value) || prop.value instanceof JsObject && !(prop.value instanceof JsFunction))) return;
      const part = literal(prop.value, table, seen);
      if (part === undefined) return;
      parts.push(JSON.stringify(key) + ': ' + part);
    }
    seen.delete(value);
    return '{ ' + parts.join(', ') + ' }';
  }
  for (const module of modules.values()) {
    // A local dispatch table can also acquire its entries during module
    // initialization. Only replace it when no runtime reference can rebind
    // the table, write through it, or expose the table itself.
    const locals = new SymbolMap();
    for (const { kind, info } of module.declarations) {
      if (kind !== 'variable' || !info.failure || info.mutableState) continue;
      const state = heap.modules.get(module.file);
      const object = state?.scope.vars.get(info.name)?.value;
      const origin = Array.isArray(object) && heap.arrayOrigin(object);
      if (origin && object.length && object.length === origin.elements.length && !heap.isMutatedArray(object)
          && origin.elements.every(rowConstructor)
          && object.every(row => row instanceof JsObject && !(row instanceof JsFunction) && !row.builtin)) {
        locals.set(info.symbol, { object, declaration: info.declaration, rows: true, origin });
        continue;
      }
      if (!info.init || !ts.isObjectLiteralExpression(strip(info.init))) continue;
      if (object instanceof JsObject && object.origin === strip(info.init) && object.mutated) {
        locals.set(info.symbol, { object, declaration: info.declaration });
      }
    }
    if (!module.namespaces.size && !locals.size) continue;
    const uses = new Map();
    const defaults = new Map();
    const escaped = new Set();
    (function visit(node) {
      if (ts.isIdentifier(node)
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
          && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const ns = module.namespaces.get(symbol) ?? locals.get(symbol);
        if (!ns || !ns.target && !ns.object || node === ns.declaration.name) return;
        const parent = node.parent;
        const index = ts.isElementAccessExpression(parent) && parent.expression === node;
        if (ns.rows) {
          if (ts.isBinaryExpression(parent) && parent.left === node && parent.right === ns.origin
              && parent.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(parent.parent)
              && ts.isSourceFile(parent.parent.parent)) return;
          // Project only immediate reads of own fields. The prototype,
          // object identity and any inherited members must be unobservable.
          const access = parent.parent;
          if (!index || !ts.findAncestor(parent, ts.isFunctionLike)
              || !ts.isPropertyAccessExpression(access) || access.expression !== parent
              || ts.isAssignmentTarget(access) || ts.isDeleteExpression(access.parent)
              || !ns.object.every(row => row.props.has(access.name.text))) {
            escaped.add(ns);
            return;
          }
        }
        const enumerate = ts.isForInStatement(parent) && parent.expression === node;
        const builtin = ts.isCallExpression(parent) && parent.arguments[0] === node
          && ['Object.keys', 'Object.values', 'Object.entries', 'Object.hasOwn', 'Object.prototype.hasOwnProperty.call']
            .includes(parent.expression.getText());
        if (ns.object && !index && !enumerate && !builtin) escaped.add(ns);
        const record = ns.target && ts.isCallExpression(parent) && parent.arguments.includes(node) && isDefaultsCall(parent);
        if ((index || enumerate || builtin || record) && ts.findAncestor(parent, ts.isFunctionLike)) {
          const group = record ? defaults : uses;
          if (!group.has(ns)) group.set(ns, []);
          group.get(ns).push(node);
        }
      } else ts.forEachChild(node, visit);
    })(module.source);
    for (const [ns, reads] of [...uses, ...defaults]) {
      if (escaped.has(ns)) continue;
      const object = ns.object ?? heap.exportsOf(ns.target);
      if (ns.rows) {
        const table = { ns, module, object, record: true, name: fresh('tsrRows'), handlers: new Set() };
        const rows = object.map(row => literal(row, table, new Set(), true));
        if (rows.every(text => text !== undefined)) {
          table.text = '[' + rows.join(', ') + ']';
          for (const read of reads) tables.set(read, table);
        }
        continue;
      }
      if (!(object instanceof JsObject) || object instanceof JsFunction || !object.props.size) continue;
      const record = defaults.get(ns) === reads;
      const table = { ns, module, object, record, name: fresh('tsrExportTable'), handlers: new Set() };
      table.text = literal(object, table, new Set());
      if (table.text !== undefined) for (const read of reads) tables.set(read, table);
    }
  }
  return tables;
}

// `if (!(this instanceof F)) return new F(<F's parameters>);` (or the return in a block).
function factoryGuard(statement, info) {
  if (!ts.isIfStatement(statement) || statement.elseStatement) return false;
  const test = strip(statement.expression);
  if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken) return false;
  const check = strip(test.operand);
  if (!ts.isBinaryExpression(check) || check.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword
      || check.left.kind !== ts.SyntaxKind.ThisKeyword || !ts.isIdentifier(check.right) || check.right.text !== info.name) return false;
  let then = statement.thenStatement;
  if (ts.isBlock(then)) {
    if (then.statements.length !== 1) return false;
    [then] = then.statements;
  }
  const made = ts.isReturnStatement(then) && then.expression && strip(then.expression);
  if (!made || !ts.isNewExpression(made) || !ts.isIdentifier(made.expression) || made.expression.text !== info.name) return false;
  const params = info.decl.parameters;
  const args = made.arguments ?? [];
  return args.length === params.length && args.every((arg, index) => ts.isIdentifier(arg) && ts.isIdentifier(params[index].name)
    && arg.text === params[index].name.text);
}

// The block a `var` declaration list would be scoped to as a `let`.
function varScope(declarationList) {
  const parent = declarationList.parent;
  if (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent;
  const statement = parent;
  if (ts.isCaseClause(statement.parent) || ts.isDefaultClause(statement.parent)) return statement.parent.parent;
  return statement.parent;
}

// Inspect a function (including nested closures) once for all of its vars.
// Resolve each matching identifier with the checker to exclude shadowed uses.
const identifiers = new WeakMap();
function identifiersNamed(fn, name) {
  let byName = identifiers.get(fn);
  if (!byName) {
    byName = new Map();
    (function visit(node) {
      if (ts.isIdentifier(node)) {
        const key = node.escapedText;
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(node);
      }
      ts.forEachChild(node, visit);
    })(fn);
    identifiers.set(fn, byName);
  }
  return byName.get(name) ?? [];
}

// Why the `var` `symbol` of `fn` (a function, or a source file) cannot become a block-scoped
// `let` per declaration: a use outside every block that declares it, or a loop variable
// captured by a closure. Undefined when it can.
export function varProblem(checker, symbol, fn) {
  const declarations = symbol.declarations.filter(ts.isVariableDeclaration);
  const scopes = declarations.map(decl => varScope(decl.parent));
  for (const node of identifiersNamed(fn, symbol.escapedName)) {
    if (declarations.some(decl => decl.name === node) || checker.getSymbolAtLocation(node) !== symbol) continue;
    if (!declarations.some((decl, i) => node.pos >= decl.pos && node.end <= scopes[i].end)) {
      return { node, message: `var ${symbol.name} is used outside the block that declares it` };
    }
    const loop = scopes.find(scope => ts.isIterationStatement(scope, false) && node.pos >= scope.pos && node.end <= scope.end);
    const closure = loop && ts.findAncestor(node, isFunctionLike);
    if (closure && closure !== fn && closure.pos > loop.pos) {
      return { node, message: `loop variable ${symbol.name} is captured by a closure` };
    }
  }
}

// Whether two declarations of a `var` would be block-scoped to the same or nested blocks
// (one `let` would shadow or redeclare the other).
function overlappingVar(symbol) {
  const scopes = symbol.declarations.filter(ts.isVariableDeclaration).map(decl => varScope(decl.parent));
  return scopes.some((scope, index) => scopes.some((other, at) => at !== index
    && other.pos <= scope.pos && scope.end <= other.end));
}

// The `var`s of the function `fn` that cannot become block-scoped (see varProblem and
// overlappingVar), with every `var` of a declaration list naming one of them: each is declared
// at the top of the function, as JavaScript hoists it. The other `var`s stay in place as
// block-scoped `let`s. (A `var` redeclaring a parameter is the parameter.)
const hoistedCache = new WeakMap();
export function hoistedVarSymbols(checker, fn) {
  if (hoistedCache.has(fn)) return hoistedCache.get(fn);
  const symbols = new Set();
  const lists = [];
  (function visit(node) {
    if (node !== fn && isFunctionLike(node)) return;
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
      const list = [];
      for (const declaration of node.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const symbol = checker.getSymbolAtLocation(declaration.name);
        if (!symbol || symbol.declarations?.some(ts.isParameter)) continue;
        symbols.add(symbol);
        list.push(symbol);
      }
      lists.push(list);
    }
    ts.forEachChild(node, visit);
  })(fn);
  const hoisted = new Set([...symbols].filter(symbol => varProblem(checker, symbol, fn) || overlappingVar(symbol)));
  for (let changed = hoisted.size > 0; changed;) {
    changed = false;
    for (const list of lists) {
      if (!list.some(symbol => hoisted.has(symbol))) continue;
      for (const symbol of list) {
        if (!hoisted.has(symbol)) {
          hoisted.add(symbol);
          changed = true;
        }
      }
    }
  }
  hoistedCache.set(fn, hoisted);
  return hoisted;
}

// Parameters an argument-shuffling prologue retypes (fflate's overloaded constructors):
//   function Inflate(opts, cb) { if (typeof opts == 'function') cb = opts, opts = {}; ... }
// The opening `if` (no `else`) tests `typeof p` against a string and only assigns parameters,
// writing `p` once and reading it no more after that write. The parameter is then two
// bindings: the argument (read by the test and the assignments before the write) and, from
// the write on, a local that the rest of the function uses (the argument when the test fails,
// the written value when it passes). Each is typed on its own (see shuffledBinding).
// Not when the function reads `arguments` (a sloppy-mode function's `arguments` aliases its
// parameters), when anything before the `if` mentions `p`, or when a closure in the `if` does.
// Map of parameter -> { statement, writes: the identifiers the prologue writes `p` through }.
const shuffleCache = new WeakMap();
export function shuffledParameters(checker, fn) {
  if (shuffleCache.has(fn)) return shuffleCache.get(fn);
  const found = new Map();
  shuffleCache.set(fn, found);
  if (!fn?.body || !ts.isBlock(fn.body) || !fn.parameters.length
      || fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return found;
  let readsArguments = false;
  (function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'arguments') readsArguments = true;
    else if (node === fn || ts.isArrowFunction(node) || !isFunctionLike(node)) ts.forEachChild(node, visit);
  })(fn);
  if (readsArguments) return found;
  const parameterOf = node => {
    node = strip(node);
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isParameter(declaration) && declaration.parent === fn ? declaration : undefined;
  };
  const mentions = (node, parameter) => {
    let hit = false;
    (function visit(child) {
      if (hit) return;
      if (ts.isIdentifier(child) && parameterOf(child) === parameter && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) hit = true;
      else ts.forEachChild(child, visit);
    })(node);
    return hit;
  };
  const closureMentions = (node, parameter) => {
    let hit = false;
    (function visit(child) {
      if (hit) return;
      if (isFunctionLike(child) || ts.isClassLike(child)) hit = mentions(child, parameter);
      else ts.forEachChild(child, visit);
    })(node);
    return hit;
  };
  const statements = fn.body.statements;
  for (const parameter of fn.parameters) {
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (!symbol || symbol.declarations?.length !== 1) continue;
    const index = statements.findIndex(statement => mentions(statement, parameter));
    const statement = statements[index];
    if (!statement || !ts.isIfStatement(statement) || statement.elseStatement) continue;
    const test = strip(statement.expression);
    if (!ts.isBinaryExpression(test) || ![K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken,
      K.ExclamationEqualsEqualsToken].includes(test.operatorToken.kind)) continue;
    const [typeTest, word] = ts.isTypeOfExpression(strip(test.left)) ? [strip(test.left), strip(test.right)] : [strip(test.right), strip(test.left)];
    if (!ts.isTypeOfExpression(typeTest) || !ts.isStringLiteralLike(word) || parameterOf(typeTest.expression) !== parameter) continue;
    const branch = statement.thenStatement;
    const list = ts.isBlock(branch) ? branch.statements : [branch];
    if (!list.length || !list.every(ts.isExpressionStatement)) continue;
    const assignments = [];
    const flatten = node => {
      node = strip(node);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.CommaToken) {
        flatten(node.left);
        flatten(node.right);
      } else assignments.push(node);
    };
    for (const item of list) flatten(item.expression);
    let written;
    let valid = true;
    for (const assignment of assignments) {
      if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken
          || !ts.isIdentifier(strip(assignment.left)) || !parameterOf(assignment.left)) { valid = false; break; }
      // Only reads of the argument before its one write; no other write of it, and no closure over it.
      if (written || closureMentions(assignment.right, parameter)) { valid = false; break; }
      const writesParameter = node => ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
          && parameterOf(node.left) === parameter
        || (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && parameterOf(node.operand) === parameter
        || ts.forEachChild(node, writesParameter);
      if (writesParameter(assignment.right)) { valid = false; break; }
      if (parameterOf(assignment.left) === parameter) written = strip(assignment.left);
    }
    if (!valid || !written || closureMentions(test, parameter)) continue;
    // Nothing after the write in the branch mentions the parameter.
    const after = assignments.slice(assignments.findIndex(a => strip(a.left) === written) + 1);
    if (after.some(assignment => mentions(assignment, parameter))) continue;
    found.set(parameter, { statement, writes: new Set([written]) });
  }
  return found;
}

// The prologue statement (see shuffledParameters) standing for the local binding a use of the
// parameter `symbol` reads or writes, when the use is that binding's. Undefined otherwise (the
// argument itself).
export function shuffledBinding(checker, symbol, use) {
  const parameter = symbol?.valueDeclaration;
  if (!parameter || !ts.isParameter(parameter) || !use || use === parameter) return undefined;
  const entry = shuffledParameters(checker, parameter.parent).get(parameter);
  if (!entry || use.getSourceFile() !== parameter.getSourceFile()) return undefined;
  return use.pos >= entry.statement.end || entry.writes.has(use) ? entry.statement : undefined;
}

// The shuffled parameter whose prologue is `statement`, with its entry, or undefined.
export function shuffledPrologue(checker, statement) {
  const fn = ts.isIfStatement(statement) && ts.isBlock(statement.parent) && statement.parent.parent;
  if (!fn || !isFunctionLike(fn) || fn.body !== statement.parent) return undefined;
  for (const [parameter, entry] of shuffledParameters(checker, fn)) if (entry.statement === statement) return { parameter, ...entry };
  return undefined;
}

// The declaration of a `var` declared more than once in separate blocks of a function, when
// it stays block-scoped (see hoistedVarSymbols): each declaration is then its own binding, and
// a use belongs to the nearest declaration before it whose block contains it. Undefined
// otherwise.
export function splitVarDeclaration(checker, symbol, use) {
  const declarations = symbol?.declarations?.filter(ts.isVariableDeclaration) ?? [];
  if (declarations.length < 2 || declarations.some(decl => decl.parent.flags & ts.NodeFlags.BlockScoped)) return undefined;
  const fn = ts.findAncestor(declarations[0].parent, isFunctionLike);
  if (!fn || hoistedVarSymbols(checker, fn).has(symbol)) return undefined;
  if (ts.isVariableDeclaration(use) && declarations.includes(use)) return use;
  return declarations.filter(decl => use.pos >= decl.pos && use.end <= varScope(decl.parent).end).sort((a, b) => b.pos - a.pos)[0];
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
  // Property names a function may change, found over the calls it makes: the names its own
  // body assigns, joined over every function it may reach (the call graph has cycles, so this
  // walks the reachable set once per function rather than recursing call by call).
  const direct = new Map();
  function directOf(fn) {
    if (direct.has(fn)) return direct.get(fn);
    const names = new Set();
    const callees = new Set();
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
        for (const target of targetsOf(node)) callees.add(target);
      }
      ts.forEachChild(node, visit);
    })(fn);
    const entry = { names, callees };
    direct.set(fn, entry);
    return entry;
  }
  function changedBy(fn) {
    if (changes.has(fn)) return changes.get(fn);
    const names = new Set();
    const seen = new Set([fn]);
    const pending = [fn];
    while (pending.length) {
      const { names: own, callees } = directOf(pending.pop());
      for (const name of own) names.add(name);
      for (const callee of callees) {
        if (seen.has(callee)) continue;
        seen.add(callee);
        pending.push(callee);
      }
    }
    changes.set(fn, names);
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
