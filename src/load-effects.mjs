// What code that runs while the modules load (module initializers, static initializers and
// top-level statements) may reach, over-approximated: the module declarations it names, followed
// through the functions, constructors, methods, getters and stored function values it may call,
// and whether it may write them.
//
// Module data and state are built lazily, or take their initial values from the initializers,
// while JavaScript runs all of this as the modules load. Anything a load may change therefore has
// to start with the value the compile-time evaluation leaves (src/const-eval.mjs).
import ts from 'typescript';

const K = ts.SyntaxKind;

// Array, Map, Set, DataView and typed array methods that change their receiver.
const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'set', 'add', 'delete',
  'clear', 'copyWithin', 'setInt8', 'setUint8', 'setInt16', 'setUint16', 'setInt32', 'setUint32', 'setFloat16', 'setFloat32',
  'setFloat64', 'setBigInt64', 'setBigUint64', 'getOrInsert', 'getOrInsertComputed']);
const F = ts.TypeFlags;
const FUNCTION_MEMBERS = new Set([...Object.getOwnPropertyNames(Function.prototype), ...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
// Methods the language itself calls (conversions, serialization).
const IMPLICIT = new Set(['toString', 'valueOf', 'toJSON']);

// How strongly code uses a declaration: `copy` only passes the value on (outside any call).
const RANK = { copy: 1, read: 2, call: 3, maybe: 4, write: 5 };

const isAsync = node => Boolean(node.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword));
const isStatic = node => Boolean(node.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
const isAccessor = node => ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);
const memberName = node => node.name && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)
  || ts.isPrivateIdentifier(node.name)) ? node.name.text : undefined;

// How code uses the value `reference` names: 'write' when it certainly changes it (or a part of
// it), 'maybe' when it hands the value on (another name for it, or an argument), 'call' when it
// calls a method of it (which may change it), else undefined.
export function writeKind(reference) {
  let node = reference;
  if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) node = node.parent;
  let last;
  for (;;) {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) last = parent.name.text;
    else if (ts.isElementAccessExpression(parent) && parent.expression === node) last = undefined;
    else if (!(ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)
        || ts.isSatisfiesExpression(parent))) break;
    node = parent;
  }
  // A destructuring assignment target: `[a, b] = ...`, `({ x: a.b } = ...)`.
  let target = node;
  for (;;) {
    const parent = target.parent;
    if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isSpreadElement(parent)
        || ts.isSpreadAssignment(parent) || ts.isShorthandPropertyAssignment(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === target) {
      target = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === target) return 'write';
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === target) return 'write';
    break;
  }
  const parent = node.parent;
  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return 'write';
  if (ts.isDeleteExpression(parent)) return 'write';
  if (ts.isCallExpression(parent) && parent.expression === node) {
    if (last !== undefined) return MUTATORS.has(last) ? 'write' : 'call';
    return undefined;
  }
  // Handed on, or another name for it.
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)
      || ts.isVariableDeclaration(parent) && parent.initializer === node
      || ts.isPropertyAssignment(parent) && parent.initializer === node || ts.isShorthandPropertyAssignment(parent)
      || ts.isArrayLiteralExpression(parent) || ts.isReturnStatement(parent)
      || ts.isArrowFunction(parent) && parent.body === node) return 'maybe';
  return undefined;
}

// Whether `node` runs as part of a call made between it and `root`.
function underCall(node, root) {
  for (let parent = node.parent; parent && node !== root; node = parent, parent = parent.parent) {
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isTaggedTemplateExpression(parent)) return true;
  }
  return false;
}

export function createLoadEffects({ checker, modules, canonical }) {
  // Whether the value `node` names may be a function to the code naming it. (`root.end` of a
  // number is no use of a method called `end`.)
  function mayBeCalled(node) {
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).some(part => {
      if (part.flags & (F.StringLike | F.NumberLike | F.BooleanLike | F.BigIntLike | F.ESSymbolLike | F.Undefined | F.Null | F.Void)) return false;
      if (!(part.flags & F.Object) || part.getCallSignatures().length || part.getConstructSignatures().length) return true;
      // (Any function is an object without properties, or one with a name and a length.)
      return part.symbol?.name === 'Function' || !checker.isArrayLikeType(part)
        && part.getProperties().every(property => FUNCTION_MEMBERS.has(property.name));
    });
  }

  // Every class member and object literal member of the modules, by name: a call through an
  // interface, a base class or a structural type may run any of them.
  let members;
  function membersNamed(name) {
    if (!members) {
      members = new Map();
      const add = node => {
        const key = memberName(node);
        if (key === undefined) return;
        if (!members.has(key)) members.set(key, []);
        members.get(key).push(node);
      };
      for (const module of modules.keys()) {
        (function scan(node) {
          if (ts.isClassLike(node)) node.members.forEach(add);
          if (ts.isObjectLiteralExpression(node)) node.properties.forEach(add);
          ts.forEachChild(node, scan);
        })(module);
      }
    }
    return members.get(name) ?? [];
  }

  // The classes whose objects a member declared by a class can be read from, where only that class and
  // those extending it can be meant: TypeScript takes no other object for one of a class with a private or
  // protected member, and `this` is one of its own. Undefined where any object may be.
  let extending;
  const holders = new Map();
  function holdersOf(declaration, node) {
    const owner = declaration.parent;
    if (!ts.isClassLike(owner) || isStatic(declaration)) return undefined;
    const own = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && node.parent.expression.kind === K.ThisKeyword;
    if (!own && !nominal(owner)) return undefined;
    if (!extending) {
      extending = new Map();
      for (const module of modules.keys()) {
        (function scan(at) {
          if (ts.isClassLike(at)) for (const base of basesOf(at)) extending.set(base, [...extending.get(base) ?? [], at]);
          ts.forEachChild(at, scan);
        })(module);
      }
    }
    // (A class extending what an expression gives may extend any.)
    if (extending.has(undefined)) return undefined;
    if (!holders.has(owner)) {
      const found = new Set([owner]);
      for (const one of found) for (const next of extending.get(one) ?? []) found.add(next);
      holders.set(owner, found);
    }
    return holders.get(owner);
  }
  function basesOf(node) {
    const clause = node.heritageClauses?.find(({ token }) => token === K.ExtendsKeyword);
    if (!clause) return [];
    const symbol = canonical(checker.getSymbolAtLocation(clause.types[0].expression));
    const classes = symbol?.declarations?.filter(ts.isClassLike) ?? [];
    // (One of the language or of a package's declarations has no code here.)
    return classes.length ? classes : symbol?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile) ? [] : [undefined];
  }
  const nominal = (node, seen = new Set()) => !seen.has(node) && Boolean(seen.add(node)) && (node.members.some(member =>
    !isStatic(member) && (member.name && ts.isPrivateIdentifier(member.name)
      || ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))
    || ts.isConstructorDeclaration(member) && member.parameters.some(parameter => ts.getCombinedModifierFlags(parameter) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)))
    || basesOf(node).some(base => base && nominal(base, seen)));

  // What running `root` may reach: `references` (declaration -> 'write', 'maybe', 'call',
  // 'read' or 'copy') and `asynchronous`, the first async function it may run.
  // `inspect`, if given, sees every node the walk visits. `made`, if given (`madeFunctions()`),
  // collects the functions the code only makes (src/made-functions.mjs), which are not followed.
  // `seen`, if given, holds what earlier walks with the same `inspect` followed, which this one
  // leaves out.
  function reach(root, inspect, made, seen) {
    if (!inspect && !made) return reachOf(root);
    const found = { references: new Map() };
    seen ??= new Set();
    walk(root, inspect, made, found, (key, body) => {
      if (seen.has(key)) return;
      seen.add(key);
      body(found);
    });
    return { references: found.references, asynchronous: found.asynchronous };
  }

  // What a function reaches is the same whoever calls it: each is walked once, for what it refers
  // to itself and the functions it may run, and a root follows those.
  const parts = new Map();
  function reachOf(root) {
    const partOf = fill => {
      const part = { references: new Map(), next: new Map() };
      fill(part, (key, body, from) => from.next.set(key, body));
      return part;
    };
    const first = partOf((part, enter) => walk(root, undefined, undefined, part, enter));
    const references = new Map(first.references);
    let { asynchronous } = first;
    const seen = new Set();
    const pending = [first];
    while (pending.length) {
      for (const [key, body] of pending.pop().next) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (!parts.has(key)) parts.set(key, partOf(part => body(part)));
        const part = parts.get(key);
        for (const [declaration, kind] of part.references) noteIn(references, declaration, kind);
        asynchronous ??= part.asynchronous;
        pending.push(part);
      }
    }
    return { references, asynchronous };
  }

  const numbers = new Map();
  const classNumber = node => numbers.get(node) ?? numbers.set(node, numbers.size).get(node);

  function noteIn(references, declaration, kind) {
    if (RANK[kind] > (RANK[references.get(declaration)] ?? 0)) references.set(declaration, kind);
  }

  // Walks `root`, adding what it refers to to `into`. The bodies it may run are given to
  // `enter(key, body, into)`: `body(into)` walks one, adding to the `into` it is given.
  const constructions = new Map();
  function walk(root, inspect, made, into, enter) {
    const within = (part, action) => {
      const outer = into;
      into = part;
      try {
        action();
      } finally {
        into = outer;
      }
    };
    function run(node) {
      if (!node || !modules.has(node.getSourceFile())) return;
      enter(node, part => within(part, () => {
        if (isAsync(node)) into.asynchronous ??= node;
        visit(node, false);
      }), into);
    }
    // Constructing a class runs its constructor, field initializers and base classes, and the
    // methods the language calls on its own.
    function construct(node) {
      if (!modules.has(node.getSourceFile())) return;
      // (A class expression is also run as the value it is.)
      if (!constructions.has(node)) constructions.set(node, { constructs: node });
      enter(constructions.get(node), part => within(part, () => constructed(node)), into);
    }
    function constructed(node) {
      for (const clause of node.heritageClauses ?? []) {
        if (clause.token !== K.ExtendsKeyword) continue;
        for (const type of clause.types) {
          visit(type.expression, false);
          const symbol = canonical(checker.getSymbolAtLocation(type.expression));
          for (const declaration of symbol?.declarations ?? []) if (ts.isClassLike(declaration)) construct(declaration);
        }
      }
      for (const member of node.members) {
        if (ts.isConstructorDeclaration(member)) run(member);
        else if (ts.isPropertyDeclaration(member) && !isStatic(member) && member.initializer) {
          if (!made?.keep(member)) visit(member.initializer, false);
        }
        else if (!isStatic(member) && (isAccessor(member) || ts.isMethodDeclaration(member)
            && (ts.isComputedPropertyName(member.name) || IMPLICIT.has(memberName(member))))) run(member);
      }
    }
    // A declaration that code may call, or read a function or an object from.
    function call(declaration) {
      if (ts.isClassLike(declaration)) return construct(declaration);
      if (ts.isFunctionLike(declaration)) {
        if (declaration.body) run(declaration);
        return;
      }
      if ((ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)
          || ts.isPropertyAssignment(declaration)) && declaration.initializer) {
        run(declaration.initializer);
      } else if (ts.isShorthandPropertyAssignment(declaration)) {
        const symbol = canonical(checker.getShorthandAssignmentValueSymbol(declaration));
        for (const value of symbol?.declarations ?? []) if (modules.has(value.getSourceFile())) call(value);
      } else if (ts.isBindingElement(declaration)) {
        let holder = declaration;
        while (holder && !ts.isVariableDeclaration(holder) && !ts.isParameter(holder)) holder = holder.parent;
        if (holder?.initializer) run(holder.initializer);
      }
    }
    function refer(node, symbol, top) {
      const declarations = symbol?.declarations ?? [];
      const called = (!top || underCall(node, root)) && !made?.sets(node);
      for (const declaration of declarations) {
        if (!modules.has(declaration.getSourceFile())) continue;
        const state = ts.isVariableDeclaration(declaration)
          || ts.isPropertyDeclaration(declaration) && isStatic(declaration);
        if (state) {
          const parent = node.parent;
          const held = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
          noteIn(into.references, declaration, !called && !held ? 'copy' : writeKind(node) ?? 'read');
        }
        if (ts.isGetAccessorDeclaration(declaration) || ts.isSetAccessorDeclaration(declaration)) run(declaration);
        else if (called) call(declaration);
        // A member read through an interface or a base class may be an override elsewhere.
        const name = (ts.isClassElement(declaration) || ts.isTypeElement(declaration) || ts.isObjectLiteralElementLike(declaration))
          && memberName(declaration);
        if (name !== undefined && name !== false) {
          // (A table of data names the same few properties in every row.)
          const calls = called && mayBeCalled(node);
          const among = holdersOf(declaration, node);
          enter(`${calls ? 'call' : 'read'} ${name}${among ? ' of ' + classNumber(declaration.parent) : ''}`, part => within(part, () => {
            for (const member of membersNamed(name)) {
              if (among && !among.has(member.parent)) continue;
              if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) run(member);
              else if (calls) call(member);
            }
          }), into);
        }
      }
    }
    function visit(node, top) {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (top && node !== root && ts.isFunctionLike(node) && !underCall(node, root)) return;
      if (!top && ts.isFunctionLike(node) && isAsync(node)) into.asynchronous ??= node;
      inspect?.(node);
      if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
        const parent = node.parent;
        const symbol = parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
        // A declaration's own name is not a use of it.
        if (!(parent && (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)
            || ts.isFunctionDeclaration(parent) || ts.isPropertyAssignment(parent) || isAccessor(parent)) && parent.name === node)) {
          refer(node, canonical(symbol), top);
        }
      } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        refer(node.argumentExpression, checker.getSymbolAtLocation(node.argumentExpression), top);
      }
      made?.call(node);
      ts.forEachChild(node, child => {
        if (!made || top && !underCall(child, root) || !made.keep(child)) visit(child, top);
      });
    }
    if (made?.runs(root)) run(root);
    else visit(root, true);
  }
  return { reach };
}
