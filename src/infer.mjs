// Whole-program static type inference for untyped JavaScript packages.
//
// Every binding, parameter, property and function result of the package is a slot holding a
// set of facts: `number`, `string`, `boolean`, `null`, `undefined`, an instance of one of the
// package's constructor functions (`class:N`), or an array whose elements are another slot
// (`array:S`). Facts come from literals, operators, `new`, the checker's own types where they
// are not `any` (including JSDoc), and the package's declaration file, matched to the JavaScript
// by export name. They flow along assignments, initializers, call arguments, returns, property
// writes and reads, and method calls resolved through the receiver's facts, until nothing
// changes. Slots that must agree (an array's elements, the parameters of a method and its
// overrides) are unified. A slot then has a type when its facts have one TypeScript type the
// compiler supports; otherwise it has a precise failure kind.
import ts from 'typescript';
import { ownersOf, strip, SymbolMap } from './js-model.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const PRIMITIVES = ['number', 'string', 'boolean'];

const isFunctionNode = node => ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);

export function inferTypes(model, { seeds } = {}) {
  const { checker, classes } = model;
  const owners = ownersOf(model);
  const classByOrder = new Map([...classes.values()].map(info => [info.order, info]));

  // ---- Slots with union-find ----
  let nextSlot = 0;
  const parent = [];
  const facts = [];
  const labels = [];
  const slotOf = new Map();
  function slot(key, label) {
    let id = slotOf.get(key);
    if (id === undefined) {
      id = nextSlot++;
      parent[id] = id;
      facts[id] = new Set();
      labels[id] = label;
      slotOf.set(key, id);
    }
    return id;
  }
  function find(id) {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  }
  let changed = false;
  function unify(a, b) {
    a = find(a);
    b = find(b);
    if (a === b) return;
    parent[b] = a;
    for (const fact of facts[b]) facts[a].add(fact);
    changed = true;
  }
  function canonicalFact(fact) {
    return fact.startsWith('array:') ? 'array:' + find(Number(fact.slice(6))) : fact;
  }
  function add(id, list) {
    const target = find(id);
    const set = facts[target];
    for (let fact of list) {
      fact = canonicalFact(fact);
      if (set.has(fact)) continue;
      // An array slot holds one array type: two flowing arrays share their elements.
      if (fact.startsWith('array:')) {
        const other = [...set].find(existing => existing.startsWith('array:'));
        if (other) {
          unify(Number(other.slice(6)), Number(fact.slice(6)));
          continue;
        }
      }
      set.add(fact);
      changed = true;
    }
  }
  function read(id) {
    return [...new Set([...facts[find(id)]].map(canonicalFact))];
  }

  const ids = new WeakMap();
  let nextNode = 0;
  const nodeId = node => {
    if (!ids.has(node)) ids.set(node, nextNode++);
    return ids.get(node);
  };
  const where = node => {
    const source = node.getSourceFile();
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${source.fileName}:${line + 1}:${character + 1}`;
  };
  const symbolSlot = (symbol, node) => slot('sym:' + nodeId(symbol.valueDeclaration ?? node), symbol.name);
  const paramSlot = parameter => slot('sym:' + nodeId(parameter), ts.isIdentifier(parameter.name) ? parameter.name.text : '?');
  const returnSlot = fn => slot('ret:' + nodeId(fn), 'result');
  const elementSlot = node => slot('elem:' + nodeId(node), 'element');

  // ---- Properties: the class that declares each instance property ----
  const own = new Map();
  for (const info of classes.values()) {
    const names = new Set();
    for (const [key, member] of info.members) if (member.kind !== 'method') names.add(key);
    const functions = [info.decl, ...[...info.members.values()].flatMap(member => [member.fn, member.get, member.set].filter(Boolean))];
    for (const fn of functions) {
      (function visit(node) {
        if (node !== fn && isFunctionNode(node) && !ts.isArrowFunction(node)) return;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
          const left = strip(node.left);
          if (ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword) names.add(left.name.text);
        }
        ts.forEachChild(node, visit);
      })(fn);
    }
    own.set(info, names);
  }
  function chain(info) {
    const list = [];
    for (let current = info; current; current = current.base) list.unshift(current);
    return list;
  }
  function declaringClass(info, key) {
    return chain(info).find(current => own.get(current).has(key) || current.members.get(key)?.kind === 'method');
  }
  const propertySlot = (info, key) => slot(`prop:${info.order}:${key}`, `${info.name}.${key}`);
  const staticSlot = (info, key) => slot(`static:${info.order}:${key}`, `${info.name}.${key}`);
  const subclassesOf = info => [...classes.values()].filter(other => other !== info && chain(other).includes(info));

  // Properties assigned by every run of the constructor chain before it returns: unconditional
  // top-level statements of each constructor. Others may be read before they are written, as
  // `undefined`.
  const definite = new Map();
  function definitelyAssigned(info) {
    if (definite.has(info)) return definite.get(info);
    const names = new Set(info.base ? definitelyAssigned(info.base) : []);
    for (const [key, member] of info.members) if (member.kind === 'data') names.add(key);
    for (const statement of info.decl.body.statements) {
      const expression = ts.isExpressionStatement(statement) && strip(statement.expression);
      let target = expression;
      while (target && ts.isBinaryExpression(target) && target.operatorToken.kind === K.EqualsToken) {
        const left = strip(target.left);
        if (ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword) names.add(left.name.text);
        target = strip(target.right);
      }
    }
    definite.set(info, names);
    return names;
  }
  for (const info of classes.values()) {
    const assigned = definitelyAssigned(info);
    for (const key of own.get(info)) {
      if (declaringClass(info, key) === info && !assigned.has(key) && info.members.get(key)?.kind !== 'accessor') {
        add(propertySlot(info, key), ['undefined']);
      }
    }
  }

  // Overriding methods share parameter and result slots with the method they override, so a
  // call through a base-typed handle and a direct call agree.
  for (const info of classes.values()) {
    for (const [key, member] of info.members) {
      if (member.kind !== 'method' || !info.base) continue;
      const base = model.findMember(info.base, key);
      if (!base || base.kind !== 'method') continue;
      unify(returnSlot(base.fn), returnSlot(member.fn));
      base.fn.parameters.forEach((parameter, index) => {
        if (member.fn.parameters[index]) unify(paramSlot(parameter), paramSlot(member.fn.parameters[index]));
      });
    }
  }

  // ---- Checker types as facts ----
  const dtsClasses = new SymbolMap();
  const arraySlots = new Map();
  function fromType(type, thisClass) {
    if (!type) return [];
    if (type.flags & (F.Any | F.Unknown)) return [];
    if (type.isUnion()) return type.types.flatMap(part => fromType(part, thisClass));
    if (type.flags & F.NumberLike) return ['number'];
    if (type.flags & F.StringLike) return ['string'];
    if (type.flags & F.BooleanLike) return ['boolean'];
    if (type.flags & F.Null) return ['null'];
    if (type.flags & (F.Undefined | F.Void)) return ['undefined'];
    if (type.flags & F.TypeParameter && type.isThisType) return thisClass ? ['class:' + thisClass.order] : [];
    if (checker.isArrayType(type)) {
      const element = checker.getTypeArguments(type)[0];
      const parts = fromType(element, thisClass);
      if (!parts.length) return [];
      const key = 'tarray:' + checker.typeToString(type);
      if (!arraySlots.has(key)) arraySlots.set(key, slot(key, 'element'));
      add(arraySlots.get(key), parts);
      return ['array:' + arraySlots.get(key)];
    }
    const symbol = type.symbol;
    if (symbol) {
      const info = classes.get(symbol) ?? dtsClasses.get(symbol);
      if (info && type.flags & F.Object && !type.getCallSignatures().length && !type.getConstructSignatures().length) {
        return ['class:' + info.order];
      }
    }
    return [];
  }
  function hasAny(type, depth = 0) {
    if (!type || depth > 4) return false;
    if (type.flags & F.Any) return true;
    if (type.isUnion()) return type.types.some(part => hasAny(part, depth + 1));
    if (checker.isArrayType(type)) return hasAny(checker.getTypeArguments(type)[0], depth + 1);
    return false;
  }
  // Facts of a value computed at load time (src/js-eval.mjs).
  const valueSlots = new WeakMap();
  let nextValue = 0;
  function fromValue(value) {
    if (value === null) return ['null'];
    if (value === undefined) return ['undefined'];
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return [typeof value];
    if (value instanceof RegExp) return ['regexp'];
    if (Array.isArray(value)) {
      if (!valueSlots.has(value)) {
        const id = slot('value:' + nextValue++, 'element');
        valueSlots.set(value, id);
        for (const item of value) add(id, fromValue(item));
      }
      return ['array:' + valueSlots.get(value)];
    }
    return [];
  }
  // The initial facts of a module variable, data member or static: its load-time constant, or
  // its initializer.
  function initialFacts(holder) {
    if (holder.constant) return fromValue(holder.constant.value);
    if (!holder.init) return [];
    return typeOf(holder.init, { fn: undefined, thisClasses: [] });
  }
  const checkerFacts = node => {
    const type = checker.getTypeAtLocation(node);
    return hasAny(type) ? [] : fromType(type);
  };

  // ---- Seeds from the package's declaration file, by export name ----
  // A declared class, or an interface with a same-named constructor variable (`interface Node`
  // plus `var Node: { new(): Node }`), describes the runtime export of that name.
  if (seeds) {
    const { declarations, exports: runtimeExports, packageName } = seeds;
    let moduleSymbol = declarations && checker.getSymbolAtLocation(declarations);
    if (!moduleSymbol && packageName) {
      moduleSymbol = checker.getAmbientModules().find(symbol => symbol.name === JSON.stringify(packageName));
    }
    const declared = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
    const pairs = [];
    for (const symbol of declared) {
      const runtime = runtimeExports(symbol.name);
      if (!runtime) continue;
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      pairs.push({ runtime, target });
      if (target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface) && runtime.kind === 'class') {
        dtsClasses.set(target, runtime.info);
      }
    }
    const seedSignature = (signature, fn, info) => {
      signature.getParameters().forEach((parameter, index) => {
        const js = fn.parameters[index];
        if (js) add(paramSlot(js), fromType(checker.getTypeOfSymbol(parameter), info));
      });
    };
    for (const { runtime, target } of pairs) {
      if (runtime.kind === 'class' && target.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) {
        const info = runtime.info;
        if (target.flags & ts.SymbolFlags.Value) {
          for (const signature of checker.getTypeOfSymbol(target).getConstructSignatures()) seedSignature(signature, info.decl, info);
        }
        const instance = checker.getDeclaredTypeOfSymbol(target);
        for (const property of checker.getPropertiesOfType(instance)) {
          const type = checker.getTypeOfSymbol(property);
          const member = model.findMember(info, property.name);
          if (member?.kind === 'method') {
            const signature = type.getCallSignatures()[0];
            if (!signature) continue;
            seedSignature(signature, member.fn, info);
            add(returnSlot(member.fn), fromType(signature.getReturnType(), info));
          } else if (member?.kind === 'accessor') {
            if (member.get) add(returnSlot(member.get), fromType(type, info));
            if (member.set?.parameters[0]) add(paramSlot(member.set.parameters[0]), fromType(type, info));
          } else {
            const owner = declaringClass(info, property.name);
            if (owner) add(propertySlot(owner, property.name), fromType(type, info));
          }
        }
      } else if (runtime.kind === 'function' && target.flags & ts.SymbolFlags.Function) {
        const signature = checker.getTypeOfSymbol(target).getCallSignatures()[0];
        if (!signature) continue;
        seedSignature(signature, runtime.decl);
        add(returnSlot(runtime.decl), fromType(signature.getReturnType()));
      }
    }
  }

  // ---- Seeds from the checker: JSDoc annotations and types it infers without `any` ----
  const functionNodes = [];
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (isFunctionNode(node) && node.body) functionNodes.push(node);
      ts.forEachChild(node, visit);
    })(module.source);
  }
  const ownerOf = fn => owners.get(fn)?.[0]?.info;
  for (const fn of functionNodes) {
    for (const parameter of fn.parameters) {
      const type = checker.getTypeAtLocation(parameter);
      if (!hasAny(type)) add(paramSlot(parameter), fromType(type, ownerOf(fn)));
    }
    const signature = checker.getSignatureFromDeclaration(fn);
    const returned = signature && checker.getReturnTypeOfSignature(signature);
    if (returned && !hasAny(returned) && !(returned.flags & F.Void)) add(returnSlot(fn), fromType(returned, ownerOf(fn)));
  }
  for (const info of classes.values()) {
    const instance = checker.getDeclaredTypeOfSymbol(info.symbol);
    for (const key of own.get(info)) {
      const property = checker.getPropertyOfType(instance, key);
      const type = property && checker.getTypeOfSymbol(property);
      if (type && !hasAny(type) && declaringClass(info, key) === info) add(propertySlot(info, key), fromType(type, info));
    }
  }
  // ---- Resolution ----
  const failures = new Map();
  function note(node, kind) {
    const key = where(node) + ' ' + kind;
    if (!failures.has(key)) failures.set(key, { node, kind });
  }

  // The function declarations an identifier or property names, through imports.
  function functionAt(node) {
    const symbol = model.valueAt(node);
    const decl = symbol?.valueDeclaration;
    if (!decl) return undefined;
    if (ts.isFunctionDeclaration(decl) && !classes.has(symbol)) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer && isFunctionNode(strip(decl.initializer))) return strip(decl.initializer);
    return undefined;
  }

  function classesOf(list) {
    return list.filter(fact => fact.startsWith('class:')).map(fact => classByOrder.get(Number(fact.slice(6))));
  }

  // Methods a call on an instance of `info` may run: its own (or inherited) and overrides.
  function methodsOf(info, key) {
    const found = [];
    const member = model.findMember(info, key);
    if (member) found.push(member);
    for (const sub of subclassesOf(info)) {
      const override = sub.members.get(key);
      if (override) found.push({ ...override, owner: sub });
    }
    return found;
  }

  function flowArguments(fn, args, context) {
    args.forEach((argument, index) => {
      const value = typeOf(argument, context);
      const parameter = fn.parameters[index];
        if (parameter && !parameter.dotDotDotToken) add(paramSlot(parameter), value);
    });
    // A parameter without an argument is `undefined`.
    fn.parameters.forEach((parameter, index) => {
      if (index >= args.length && !parameter.initializer && !parameter.dotDotDotToken) add(paramSlot(parameter), ['undefined']);
    });
  }

  const stringType = () => checker.getApparentType(checker.getStringType());
  function builtinResult(base, name) {
    const property = checker.getPropertyOfType(base, name);
    if (!property) return [];
    const type = checker.getTypeOfSymbol(property);
    const signature = type.getCallSignatures()[0];
    return signature ? fromType(signature.getReturnType()) : fromType(type);
  }

  function arrayElement(list) {
    const array = list.find(fact => fact.startsWith('array:'));
    return array === undefined ? undefined : Number(array.slice(6));
  }

  function callbackFlow(callback, element, context, extra = []) {
    callback = callback && strip(callback);
    if (!callback || !(ts.isFunctionExpression(callback) || ts.isArrowFunction(callback))) return undefined;
    const [first, second] = callback.parameters;
    if (first && element !== undefined) unify(paramSlot(first), element);
    if (second) add(paramSlot(second), ['number']);
    extra.forEach((facts, index) => {
      const parameter = callback.parameters[index + 2];
      if (parameter) add(paramSlot(parameter), facts);
    });
    walkFunction(callback, ts.isArrowFunction(callback) ? context.thisClasses : []);
    return returnSlot(callback);
  }

  function arrayMethod(receiver, name, node, context) {
    const element = arrayElement(receiver);
    const args = node.arguments;
    switch (name) {
      case 'push': case 'unshift':
        for (const argument of args) if (element !== undefined) add(element, typeOf(argument, context));
        return ['number'];
      case 'pop': case 'shift':
        return element === undefined ? [] : [...read(element), 'undefined'];
      case 'indexOf': case 'lastIndexOf':
        for (const argument of args) typeOf(argument, context);
        return ['number'];
      case 'includes':
        for (const argument of args) typeOf(argument, context);
        return ['boolean'];
      case 'join':
        for (const argument of args) typeOf(argument, context);
        return ['string'];
      case 'slice': case 'concat': case 'reverse': case 'splice':
        for (const argument of args) {
          const value = typeOf(argument, context);
          if (name === 'concat' && arrayElement(value) !== undefined && element !== undefined) unify(element, arrayElement(value));
        }
        return receiver.filter(fact => fact.startsWith('array:'));
      case 'sort': case 'filter': case 'forEach': case 'some': case 'every': case 'find': case 'findIndex': {
        callbackFlow(args[0], element, context);
        if (name === 'filter' || name === 'sort') return receiver.filter(fact => fact.startsWith('array:'));
        if (name === 'find') return element === undefined ? [] : [...read(element), 'undefined'];
        if (name === 'findIndex') return ['number'];
        if (name === 'forEach') return ['undefined'];
        return ['boolean'];
      }
      case 'map': {
        const result = callbackFlow(args[0], element, context);
        if (result === undefined) return [];
        const out = elementSlot(node);
        unify(out, result);
        return ['array:' + out];
      }
      default:
        for (const argument of args) typeOf(argument, context);
        note(node, 'unsupported array method: ' + name);
        return [];
    }
  }

  // ---- Expressions ----
  function typeOf(node, context) {
    node = strip(node);
    switch (node.kind) {
      case K.NumericLiteral: return ['number'];
      case K.StringLiteral: case K.NoSubstitutionTemplateLiteral: return ['string'];
      case K.TemplateExpression:
        for (const span of node.templateSpans) typeOf(span.expression, context);
        return ['string'];
      case K.TrueKeyword: case K.FalseKeyword: return ['boolean'];
      case K.NullKeyword: return ['null'];
      case K.RegularExpressionLiteral: return ['regexp'];
      case K.ThisKeyword:
        if (!context.thisClasses.length) {
          note(node, '`this` outside a constructor, method or accessor');
          return [];
        }
        return context.thisClasses.map(info => 'class:' + info.order);
      case K.Identifier: {
        if (node.text === 'undefined') return ['undefined'];
        const symbol = checker.getSymbolAtLocation(node);
        const resolved = model.resolve(symbol);
        const decl = resolved?.valueDeclaration;
        if (resolved && classes.has(resolved)) return ['ctor:' + classes.get(resolved).order];
        if (decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl) && !model.variables.has(resolved))) {
          return read(symbolSlot(resolved, decl));
        }
        if (decl && ts.isVariableDeclaration(decl) && model.variables.has(resolved)) {
          return read(symbolSlot(resolved, decl));
        }
        if (decl && isFunctionNode(decl)) return ['fn:' + nodeId(decl)];
        return checkerFacts(node);
      }
      case K.ArrayLiteralExpression: {
        const element = elementSlot(node);
        for (const item of node.elements) {
          if (ts.isSpreadElement(item)) {
            const spread = arrayElement(typeOf(item.expression, context));
            if (spread !== undefined) unify(element, spread);
          } else add(element, typeOf(item, context));
        }
        return ['array:' + element];
      }
      case K.ObjectLiteralExpression: {
        for (const property of node.properties) {
          if (ts.isPropertyAssignment(property)) typeOf(property.initializer, context);
        }
        const facts = checkerFacts(node);
        if (!facts.length) note(node, 'object literal value');
        return facts;
      }
      case K.FunctionExpression: case K.ArrowFunction:
        walkFunction(node, ts.isArrowFunction(node) ? context.thisClasses : []);
        return ['fn:' + nodeId(node)];
      case K.PrefixUnaryExpression: {
        const operand = typeOf(node.operand, context);
        if (node.operator === K.ExclamationToken) return ['boolean'];
        if ((node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) assignTo(node.operand, ['number'], context);
        return operand.length || node.operator !== K.PlusToken ? ['number'] : ['number'];
      }
      case K.PostfixUnaryExpression:
        typeOf(node.operand, context);
        assignTo(node.operand, ['number'], context);
        return ['number'];
      case K.TypeOfExpression: typeOf(node.expression, context); return ['string'];
      case K.VoidExpression: typeOf(node.expression, context); return ['undefined'];
      case K.DeleteExpression: typeOf(node.expression, context); return ['boolean'];
      case K.ConditionalExpression:
        typeOf(node.condition, context);
        return [...typeOf(node.whenTrue, context), ...typeOf(node.whenFalse, context)];
      case K.BinaryExpression: return binary(node, context);
      case K.CallExpression: return call(node, context);
      case K.NewExpression: {
        const info = ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)
          ? model.classOfIdentifier(node.expression) : undefined;
        if (info) {
          flowArguments(info.decl, node.arguments ?? [], context);
          return ['class:' + info.order];
        }
        for (const argument of node.arguments ?? []) typeOf(argument, context);
        const facts = checkerFacts(node);
        if (!facts.length && !(ts.isIdentifier(node.expression) && node.expression.text === 'RegExp')) {
          note(node, 'construction of an unknown constructor');
        }
        return ts.isIdentifier(node.expression) && node.expression.text === 'RegExp' ? ['regexp'] : facts;
      }
      case K.PropertyAccessExpression: return property(node, context);
      case K.ElementAccessExpression: {
        const object = typeOf(node.expression, context);
        const index = typeOf(node.argumentExpression, context);
        const element = arrayElement(object);
        // Outside the array a read gives `undefined`, unless the loop proves it in bounds.
        if (element !== undefined && index.every(fact => fact === 'number')) {
          return model.inBounds(node) ? read(element) : [...read(element), 'undefined'];
        }
        if (object.includes('string')) return ['string', 'undefined'];
        note(node, 'element access on a value that is not an array');
        return [];
      }
      default:
        ts.forEachChild(node, child => { if (ts.isExpression(child)) typeOf(child, context); });
        return checkerFacts(node);
    }
  }

  function binary(node, context) {
    const operator = node.operatorToken.kind;
    if (operator === K.EqualsToken) {
      const value = typeOf(node.right, context);
      assignTo(node.left, value, context);
      return value;
    }
    if (ts.isAssignmentOperator(operator)) {
      const left = typeOf(node.left, context);
      const right = typeOf(node.right, context);
      let value = ['number'];
      if (operator === K.PlusEqualsToken && (left.includes('string') || right.includes('string'))) value = ['string'];
      if (operator === K.BarBarEqualsToken || operator === K.QuestionQuestionEqualsToken || operator === K.AmpersandAmpersandEqualsToken) {
        value = [...left, ...right];
      }
      assignTo(node.left, value, context);
      return value;
    }
    const left = typeOf(node.left, context);
    const right = typeOf(node.right, context);
    switch (operator) {
      case K.PlusToken:
        if (left.includes('string') || right.includes('string')) return ['string'];
        if (left.length && right.length && left.every(f => f === 'number') && right.every(f => f === 'number')) return ['number'];
        return left.length && right.length ? ['number'] : [];
      case K.MinusToken: case K.AsteriskToken: case K.SlashToken: case K.PercentToken: case K.AsteriskAsteriskToken:
      case K.AmpersandToken: case K.BarToken: case K.CaretToken: case K.LessThanLessThanToken:
      case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanToken:
        return ['number'];
      case K.AmpersandAmpersandToken: return right.length ? [...right, ...left.filter(f => f === 'null' || f === 'undefined' || f === 'boolean')] : [];
      case K.BarBarToken: return [...left.filter(f => f !== 'null' && f !== 'undefined'), ...right];
      case K.QuestionQuestionToken: return [...left.filter(f => f !== 'null' && f !== 'undefined'), ...right];
      case K.CommaToken: return right;
      default: return ['boolean'];
    }
  }

  function assignTo(target, value, context) {
    target = strip(target);
    if (ts.isIdentifier(target)) {
      const symbol = model.resolve(checker.getSymbolAtLocation(target));
      const decl = symbol?.valueDeclaration;
      if (decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl))) add(symbolSlot(symbol, decl), value);
      else note(target, 'assignment to an unknown binding');
      return;
    }
    if (ts.isPropertyAccessExpression(target)) {
      const receiver = typeOf(target.expression, context);
      const key = target.name.text;
      let matched = false;
      for (const info of classesOf(receiver)) {
        matched = true;
        const member = model.findMember(info, key);
        if (member?.kind === 'accessor') {
          if (member.set?.parameters[0]) add(paramSlot(member.set.parameters[0]), value);
          continue;
        }
        const owner = declaringClass(info, key);
        if (!owner) {
          note(target, `property ${key} is not declared by class ${info.name}`);
          continue;
        }
        add(propertySlot(owner, key), value);
      }
      for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
        matched = true;
        const info = classByOrder.get(Number(fact.slice(5)));
        add(staticSlot(info, key), value);
      }
      if (!matched) note(target, `assignment to property ${key} of an untyped value`);
      return;
    }
    if (ts.isElementAccessExpression(target)) {
      const object = typeOf(target.expression, context);
      typeOf(target.argumentExpression, context);
      const element = arrayElement(object);
      if (element !== undefined) add(element, value);
      else note(target, 'element assignment to a value that is not an array');
      return;
    }
    note(target, 'unsupported assignment target');
  }

  function property(node, context) {
    const key = node.name.text;
    // Namespace and imported module members resolve through the checker.
    const symbol = model.valueAt(node);
    const decl = symbol?.valueDeclaration;
    if (symbol && classes.has(symbol)) return ['ctor:' + classes.get(symbol).order];
    if (decl && isFunctionNode(decl)) return ['fn:' + nodeId(decl)];
    if (decl && model.variables.has(symbol)) return read(symbolSlot(symbol, decl));
    const receiver = typeOf(node.expression, context);
    const result = [];
    let matched = false;
    for (const info of classesOf(receiver)) {
      matched = true;
      const member = model.findMember(info, key);
      if (member?.kind === 'method') {
        result.push('method:' + nodeId(member.fn));
        continue;
      }
      if (member?.kind === 'accessor') {
        if (member.get) result.push(...read(returnSlot(member.get)));
        continue;
      }
      const owner = declaringClass(info, key);
      if (owner) result.push(...read(propertySlot(owner, key)));
      else note(node, `property ${key} is not declared by class ${info.name}`);
    }
    for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
      matched = true;
      const info = classByOrder.get(Number(fact.slice(5)));
      if (info.statics.has(key)) result.push(...read(staticSlot(info, key)));
    }
    if (key === 'length' && (receiver.includes('string') || arrayElement(receiver) !== undefined)) return ['number'];
    if (receiver.includes('string') && !matched) return builtinResult(stringType(), key);
    if (!matched) {
      const facts = checkerFacts(node);
      if (!facts.length && receiver.length === 0) note(node, `property ${key} of an untyped value`);
      return facts;
    }
    return result;
  }

  function call(node, context) {
    const callee = strip(node.expression);
    // Base.call(this, ...) inside a constructor: the base constructor.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'call' && node.arguments[0]?.kind === K.ThisKeyword) {
      const info = model.classOfIdentifier(strip(callee.expression));
      if (info) {
        flowArguments(info.decl, node.arguments.slice(1), context);
        return ['undefined'];
      }
    }
    const direct = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) ? functionAt(callee) : undefined;
    if (direct) {
      flowArguments(direct, node.arguments, context);
      return read(returnSlot(direct));
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = typeOf(callee.expression, context);
      const key = callee.name.text;
      const instances = classesOf(receiver);
      if (instances.length) {
        const result = [];
        for (const info of instances) {
          const methods = methodsOf(info, key).filter(member => member.kind === 'method');
          if (!methods.length) note(callee, `class ${info.name} has no method ${key}`);
          for (const method of methods) {
            flowArguments(method.fn, node.arguments, context);
            result.push(...read(returnSlot(method.fn)));
          }
        }
        return result;
      }
      for (const fact of receiver.filter(f => f.startsWith('ctor:'))) {
        const info = classByOrder.get(Number(fact.slice(5)));
        const member = info.statics.get(key);
        if (member?.kind === 'method') {
          flowArguments(member.fn, node.arguments, context);
          return read(returnSlot(member.fn));
        }
      }
      if (arrayElement(receiver) !== undefined) return arrayMethod(receiver, key, node, context);
      if (receiver.includes('string')) {
        for (const argument of node.arguments) typeOf(argument, context);
        return builtinResult(stringType(), key);
      }
    }
    for (const argument of node.arguments) typeOf(argument, context);
    const facts = checkerFacts(node);
    if (!facts.length) note(node, 'call of an unresolved function');
    return facts;
  }

  // ---- Statements ----
  const walked = new Set();
  function walkFunction(fn, thisClasses) {
    const context = { fn, thisClasses };
    if (!fn.body) return;
    if (ts.isBlock(fn.body)) {
      walkStatements(fn.body.statements, context);
      if (!endsAbruptly(fn.body)) add(returnSlot(fn), ['undefined']);
    } else add(returnSlot(fn), typeOf(fn.body, context));
    for (const parameter of fn.parameters) {
      if (parameter.initializer) add(paramSlot(parameter), typeOf(parameter.initializer, context));
    }
    walked.add(fn);
  }
  function endsAbruptly(statement) {
    if (!statement) return false;
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
    if (ts.isBlock(statement)) return endsAbruptly(statement.statements.at(-1));
    if (ts.isIfStatement(statement)) return endsAbruptly(statement.thenStatement) && endsAbruptly(statement.elseStatement);
    return false;
  }
  function walkStatements(statements, context) {
    for (const statement of statements) walkStatement(statement, context);
  }
  function declareList(list, context) {
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        note(declaration, 'destructuring declaration');
        continue;
      }
      const symbol = checker.getSymbolAtLocation(declaration.name);
      const target = symbolSlot(symbol, declaration);
      if (declaration.initializer) add(target, typeOf(declaration.initializer, context));
      else add(target, ['undefined']);
    }
  }
  function walkStatement(statement, context) {
    if (!statement) return;
    switch (statement.kind) {
      case K.VariableStatement: declareList(statement.declarationList, context); return;
      case K.ExpressionStatement: typeOf(statement.expression, context); return;
      case K.ReturnStatement:
        add(returnSlot(context.fn), statement.expression ? typeOf(statement.expression, context) : ['undefined']);
        return;
      case K.IfStatement:
        typeOf(statement.expression, context);
        walkStatement(statement.thenStatement, context);
        walkStatement(statement.elseStatement, context);
        return;
      case K.WhileStatement: case K.DoStatement:
        typeOf(statement.expression, context);
        walkStatement(statement.statement, context);
        return;
      case K.ForStatement:
        if (statement.initializer) {
          if (ts.isVariableDeclarationList(statement.initializer)) declareList(statement.initializer, context);
          else typeOf(statement.initializer, context);
        }
        if (statement.condition) typeOf(statement.condition, context);
        if (statement.incrementor) typeOf(statement.incrementor, context);
        walkStatement(statement.statement, context);
        return;
      case K.ForInStatement: case K.ForOfStatement: {
        const collection = typeOf(statement.expression, context);
        const facts = statement.kind === K.ForInStatement ? ['string'] : (() => {
          const element = arrayElement(collection);
          return element === undefined ? [] : read(element);
        })();
        const initializer = statement.initializer;
        if (ts.isVariableDeclarationList(initializer)) {
          for (const declaration of initializer.declarations) {
            if (ts.isIdentifier(declaration.name)) add(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration), facts);
          }
        } else assignTo(initializer, facts, context);
        walkStatement(statement.statement, context);
        return;
      }
      case K.Block: walkStatements(statement.statements, context); return;
      case K.ThrowStatement: typeOf(statement.expression, context); return;
      case K.SwitchStatement:
        typeOf(statement.expression, context);
        for (const clause of statement.caseBlock.clauses) {
          if (ts.isCaseClause(clause)) typeOf(clause.expression, context);
          walkStatements(clause.statements, context);
        }
        return;
      case K.TryStatement:
        walkStatement(statement.tryBlock, context);
        if (statement.catchClause) walkStatement(statement.catchClause.block, context);
        walkStatement(statement.finallyBlock, context);
        return;
      case K.LabeledStatement: walkStatement(statement.statement, context); return;
      case K.FunctionDeclaration: walkFunction(statement, []); return;
      default: return;
    }
  }

  // ---- Fixpoint ----
  const roots = [];
  for (const module of model.modules.values()) {
    for (const declaration of module.declarations) {
      if (declaration.kind === 'function') roots.push([declaration.info.decl, []]);
      if (declaration.kind === 'variable') roots.push([declaration.info, null]);
      if (declaration.kind === 'class') {
        const info = declaration.info;
        const self = [info];
        roots.push([info.decl, self]);
        for (const member of info.members.values()) {
          if (member.kind === 'method') roots.push([member.fn, self]);
          if (member.kind === 'accessor') for (const fn of [member.get, member.set]) if (fn) roots.push([fn, self]);
          if (member.kind === 'data') roots.push([{ member, info }, 'data']);
        }
        for (const member of info.statics.values()) {
          if (member.kind === 'method') roots.push([member.fn, []]);
          else roots.push([{ member, info }, 'static']);
        }
      }
    }
    for (const exported of module.exports.values()) roots.push([exported, 'export']);
  }
  // A function shared by several classes sees `this` as any of them.
  const shared = new Map();
  for (const [fn, list] of owners) shared.set(fn, list.map(owner => owner.info));
  let rounds = 0;
  for (changed = true; changed && rounds < 200; rounds++) {
    changed = false;
    failures.clear();
    for (const [root, kind] of roots) {
      if (kind === 'data') {
        add(propertySlot(declaringClass(root.info, root.member.key), root.member.key), initialFacts(root.member));
      } else if (kind === 'static') {
        add(staticSlot(root.info, root.member.key), initialFacts(root.member));
      } else if (kind === 'export') {
        typeOf(root.value, { fn: undefined, thisClasses: [] });
      } else if (kind === null) {
        add(symbolSlot(root.symbol, root.declaration), initialFacts(root));
      } else {
        walkFunction(root, shared.get(root) ?? kind);
      }
    }
  }

  // ---- Results ----
  function lowestCommonClass(list) {
    const chains = list.map(chain);
    let common;
    for (let depth = 0; chains.every(c => c[depth] && c[depth] === chains[0][depth]); depth++) common = chains[0][depth];
    return common;
  }
  const typeCache = new Map();
  function typeOfSlot(id, classRef, stack = new Set()) {
    id = find(id);
    if (stack.has(id)) return { error: 'recursive array type' };
    const list = read(id);
    const has = fact => list.includes(fact);
    const empty = list.filter(fact => fact === 'null' || fact === 'undefined');
    const rest = list.filter(fact => fact !== 'null' && fact !== 'undefined');
    if (!list.length) return { error: 'no evidence' };
    if (has('null') && has('undefined')) return { error: 'both null and undefined' };
    const kinds = new Set(rest.map(fact => fact.replace(/:.*/u, '')));
    if (kinds.has('fn') || kinds.has('method')) return { error: 'function value' };
    if (kinds.has('ctor')) return { error: 'constructor function value' };
    if (kinds.size > 1 || rest.filter(fact => PRIMITIVES.includes(fact)).length > 1) {
      return { error: 'conflicting types: ' + [...kinds].sort().join(' | ') };
    }
    let text;
    if (!rest.length) {
      text = empty[0];
    } else if (kinds.has('class')) {
      const common = lowestCommonClass(classesOf(rest));
      if (!common) return { error: 'unrelated classes' };
      text = classRef(common);
    } else if (kinds.has('array')) {
      stack.add(id);
      const element = typeOfSlot(Number(rest[0].slice(6)), classRef, stack);
      stack.delete(id);
      if (element.error) return { error: 'array element: ' + element.error };
      text = /[|]/u.test(element.text) ? `(${element.text})[]` : element.text + '[]';
    } else text = rest[0] === 'regexp' ? 'RegExp' : rest[0];
    if (rest.length && empty.length) text += ' | ' + empty[0];
    return { text, nullable: empty[0] };
  }

  function resultFor(id, classRef) {
    const key = find(id);
    if (!typeCache.has(classRef)) typeCache.set(classRef, new Map());
    const cache = typeCache.get(classRef);
    if (!cache.has(key)) cache.set(key, typeOfSlot(key, classRef));
    return cache.get(key);
  }

  return {
    rounds,
    failures: [...failures.values()],
    parameter: (parameter, classRef) => resultFor(paramSlot(parameter), classRef),
    variable: (declaration, classRef) => resultFor(symbolSlot(checker.getSymbolAtLocation(declaration.name), declaration), classRef),
    binding: (info, classRef) => resultFor(symbolSlot(info.symbol, info.declaration), classRef),
    result: (fn, classRef) => resultFor(returnSlot(fn), classRef),
    property: (info, key, classRef) => resultFor(propertySlot(info, key), classRef),
    staticProperty: (info, key, classRef) => resultFor(staticSlot(info, key), classRef),
    ownProperties: info => [...own.get(info)].filter(key => declaringClass(info, key) === info
      && info.members.get(key)?.kind !== 'accessor' && info.members.get(key)?.kind !== 'method'),
    definitelyAssigned,
    walked,
    hasAny,
  };
}

// Coverage over every binding, parameter, property and result in the package: which the
// checker types without `any`, which inference resolves, and why the rest fail.
export function coverage(model, types) {
  const { checker } = model;
  // `any`: slots the checker leaves `any`; `typed`: slots it types. Each is resolved by
  // inference or fails with a kind.
  const counts = { total: 0, any: 0, anyResolved: 0, typed: 0, typedResolved: 0 };
  const kinds = { any: new Map(), typed: new Map() };
  const classRef = info => info.name;
  function count(node, checkerType, result) {
    counts.total++;
    const group = !checkerType || types.hasAny(checkerType) || checkerType.flags & ts.TypeFlags.Unknown ? 'any' : 'typed';
    counts[group]++;
    if (!result.error) counts[group + 'Resolved']++;
    else kinds[group].set(result.error, (kinds[group].get(result.error) ?? 0) + 1);
  }
  const functions = new Set();
  for (const module of model.modules.values()) {
    (function visit(node) {
      if (isFunctionNode(node) && node.body) functions.add(node);
      ts.forEachChild(node, visit);
    })(module.source);
  }
  for (const fn of functions) {
    for (const parameter of fn.parameters) {
      if (!ts.isIdentifier(parameter.name)) continue;
      count(parameter, checker.getTypeAtLocation(parameter), types.parameter(parameter, classRef));
    }
    const signature = checker.getSignatureFromDeclaration(fn);
    const isCtor = [...model.classes.values()].some(info => info.decl === fn);
    if (!isCtor) count(fn, signature && checker.getReturnTypeOfSignature(signature), types.result(fn, classRef));
    (function visit(node) {
      if (node !== fn && isFunctionNode(node)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        count(node, checker.getTypeAtLocation(node.name), types.variable(node, classRef));
      }
      ts.forEachChild(node, visit);
    })(fn.body);
  }
  for (const info of model.classes.values()) {
    for (const key of types.ownProperties(info)) {
      const symbol = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(info.symbol), key);
      count(info.decl, symbol && checker.getTypeOfSymbol(symbol), types.property(info, key, classRef));
    }
  }
  const sorted = map => Object.fromEntries([...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  return { ...counts, anyFailures: sorted(kinds.any), typedFailures: sorted(kinds.typed) };
}
