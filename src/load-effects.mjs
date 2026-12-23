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

  // What running `root` may reach: `references` (declaration -> 'write', 'maybe', 'call',
  // 'read' or 'copy') and `asynchronous`, the first async function it may run.
  // `inspect`, if given, sees every node the walk visits. `made`, if given (`madeFunctions()`),
  // collects the functions the code only makes (src/made-functions.mjs), which are not followed.
  function reach(root, inspect, made) {
    const references = new Map();
    const seen = new Set();
    let asynchronous;
    const note = (declaration, kind) => {
      if (RANK[kind] > (RANK[references.get(declaration)] ?? 0)) references.set(declaration, kind);
    };
    function run(node) {
      if (!node || seen.has(node) || !modules.has(node.getSourceFile())) return;
      seen.add(node);
      if (isAsync(node)) asynchronous ??= node;
      visit(node, false);
    }
    // Constructing a class runs its constructor, field initializers and base classes, and the
    // methods the language calls on its own.
    function construct(node) {
      if (seen.has(node) || !modules.has(node.getSourceFile())) return;
      seen.add(node);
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
        for (const value of symbol?.declarations ?? []) if (!seen.has(value) && modules.has(value.getSourceFile())) call(value);
      } else if (ts.isBindingElement(declaration)) {
        let holder = declaration;
        while (holder && !ts.isVariableDeclaration(holder) && !ts.isParameter(holder)) holder = holder.parent;
        if (holder?.initializer) run(holder.initializer);
      }
    }
    function refer(node, symbol, top) {
      const declarations = symbol?.declarations ?? [];
      const called = !top || underCall(node, root);
      for (const declaration of declarations) {
        if (!modules.has(declaration.getSourceFile())) continue;
        const state = ts.isVariableDeclaration(declaration)
          || ts.isPropertyDeclaration(declaration) && isStatic(declaration);
        if (state) {
          const parent = node.parent;
          const into = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
          note(declaration, !called && !into ? 'copy' : writeKind(node) ?? 'read');
        }
        if (ts.isGetAccessorDeclaration(declaration) || ts.isSetAccessorDeclaration(declaration)) run(declaration);
        else if (called) call(declaration);
        // A member read through an interface or a base class may be an override elsewhere.
        const name = (ts.isClassElement(declaration) || ts.isTypeElement(declaration) || ts.isObjectLiteralElementLike(declaration))
          && memberName(declaration);
        if (name !== undefined && name !== false) {
          for (const member of membersNamed(name)) {
            if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) run(member);
            else if (called) call(member);
          }
        }
      }
    }
    function visit(node, top) {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (top && node !== root && ts.isFunctionLike(node) && !underCall(node, root)) return;
      if (!top && ts.isFunctionLike(node) && isAsync(node)) asynchronous ??= node;
      inspect?.(node);
      if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
        const parent = node.parent;
        const symbol = parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
        // A declaration's own name is not a use of it.
        if (!(parent && (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)) {
          refer(node, canonical(symbol), top);
        }
      } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        refer(node.argumentExpression, checker.getSymbolAtLocation(node.argumentExpression), top);
      }
      made?.call(node);
      ts.forEachChild(node, child => {
        if (!made || top && !underCall(child, root) || !made.keep(child, rest => visit(rest, top))) visit(child, top);
      });
    }
    if (made?.runs(root)) run(root);
    else visit(root, true);
    return { references, asynchronous };
  }
  return { reach };
}
