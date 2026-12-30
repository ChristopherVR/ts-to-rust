// Classes extending the built-in `Map`, `Set`, `WeakMap` or `WeakSet` (`class Registry extends
// Map<string, number>`).
//
// The class extends a generated class instead, written in TypeScript next to it, that behaves as
// the built-in does: insertion order, SameValueZero keys (through a compiled Map from each key to
// its position), and live iteration. JavaScript's Map and Set iterators and `forEach` see entries
// added while they run and skip entries deleted before they reach them, so the generated class
// keeps its entries in arrays where a deletion leaves a hole; the holes are compacted only while
// no iteration is running. Since the generated class is an ordinary class, overriding, `super`
// calls, fields, accessors and `instanceof` of the subclass work as for any hierarchy.
import { forwardedCallback } from './binding-rewrite.mjs';
//
// A generic class extends a generic generated class. `WeakMap` and `WeakSet` are written the same
// way, without iteration.
//
// What the generated class cannot be is a `Map` or `Set` itself. An instance given for a `Map` or
// `Set` parameter of a module function is passed to a copy of the function typed with its class
// (see `passedOn`), and a place declared with a `Map` or `Set` type that an instance is stored in
// is typed with the generated class, with every place its values come from and go to
// (src/builtin-slots.mjs). Other uses that need a built-in fail at conversion: storing an instance
// where a place cannot be typed so, built-in members other than the ones written here
// (`Map.groupBy` through the subclass), and `instanceof Map` of a value whose type does not tell
// whether it is an instance of such a class.
import ts from 'typescript';
import { createSlots } from './builtin-slots.mjs';
import { afterImports, createImporter } from './rewrite-imports.mjs';
import { emitNode } from './source-edits.mjs';

const K = ts.SyntaxKind;

// The ES2025 Set methods, which make a plain Set (or test) from the instance's own entries and
// the other Set's `size`, `has` and `keys`.
const SET_OPERATIONS = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];
const MEMBERS = {
  Map: new Set(['size', 'get', 'set', 'has', 'delete', 'clear', 'forEach', 'keys', 'values', 'entries', 'toString']),
  Set: new Set(['size', 'add', 'has', 'delete', 'clear', 'forEach', 'keys', 'values', 'entries', 'toString', ...SET_OPERATIONS]),
  WeakMap: new Set(['get', 'set', 'has', 'delete', 'toString']),
  WeakSet: new Set(['add', 'has', 'delete', 'toString']),
};
const COLLECTION_TYPES = new Set(['Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'WeakMap', 'WeakSet']);

// The values of a generated class's private fields for an instance the modules made while they
// loaded (from the source as written, where it is a real Map or Set), or undefined for another
// class.
export function builtinFieldValues(className, value) {
  // The modules load in another realm: test the tag, not `instanceof`.
  const tag = Object.prototype.toString.call(value);
  const map = /^__TsrMap_\d+$/u.test(className) && tag === '[object Map]';
  if (!map && !(/^__TsrSet_\d+$/u.test(className) && tag === '[object Set]')) return undefined;
  const keys = [...value.keys()];
  const fields = { '#live': keys.map(() => true), '#index': new Map(keys.map((key, at) => [key, at])), '#active': 0 };
  if (map) return { ...fields, '#keys': keys, '#data': new Map(value) };
  return { ...fields, '#values': keys };
}

export function hasBuiltinSubclasses(text) {
  return /\bextends\s+(?:Weak)?(?:Map|Set)\b/u.test(text);
}

export function lowerBuiltinSubclasses({ program, checker, files, entry, fail, edits, fresh }) {
  const isLibrary = node => program.isSourceFileDefaultLibrary(node.getSourceFile());
  const libraryOnly = symbol => Boolean(symbol?.declarations?.length) && symbol.declarations.every(isLibrary);
  // The built-in Map or Set an `extends` clause names.
  const builtinOf = heritage => {
    const target = heritage.expression;
    if (!ts.isIdentifier(target) || !Object.hasOwn(MEMBERS, target.text)) return undefined;
    return libraryOnly(checker.getSymbolAtLocation(target)) ? target.text : undefined;
  };
  const extendsClause = node => node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];

  // Roots (classes extending Map or Set directly) and every class below them.
  const roots = [];
  const classes = [];
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        classes.push(node);
        const heritage = extendsClause(node);
        const kind = heritage && builtinOf(heritage);
        if (kind) roots.push({ node, heritage, kind });
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!roots.length) return false;
  const classSymbol = node => node.name ? checker.getSymbolAtLocation(node.name)
    : ts.isVariableDeclaration(node.parent) ? checker.getSymbolAtLocation(node.parent.name) : undefined;
  const rootOfClass = new Map(roots.map(root => [root.node, root]));
  const declarationOf = new Map();
  for (const node of classes) {
    const symbol = node.symbol ?? (node.name && checker.getSymbolAtLocation(node.name));
    if (symbol) declarationOf.set(symbol, node);
    const binding = classSymbol(node);
    if (binding) declarationOf.set(binding, node);
  }
  // The root a class descends from, if any.
  const familyOf = new Map();
  const baseOfClass = new Map();
  const rootOf = node => {
    if (familyOf.has(node)) return familyOf.get(node);
    familyOf.set(node, undefined);
    let root = rootOfClass.get(node);
    const heritage = !root && extendsClause(node);
    if (heritage) {
      let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(heritage.expression) ? heritage.expression.name : heritage.expression);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const base = symbol && (declarationOf.get(symbol) ?? symbol.declarations?.find(decl => ts.isClassLike(decl)));
      if (base && ts.isClassLike(base)) {
        root = rootOf(base);
        baseOfClass.set(node, base);
      }
    }
    familyOf.set(node, root);
    return root;
  };
  for (const node of classes) rootOf(node);
  const familyNodes = new Set(classes.filter(node => familyOf.get(node)));

  for (const root of roots) {
    const { node, heritage, kind } = root;
    const label = node.name?.text ?? 'class';
    const keyed = kind === 'Map' || kind === 'WeakMap';
    if (heritage.typeArguments?.length !== (keyed ? 2 : 1)) {
      fail(heritage, `a class extending ${kind} needs its type arguments: ${keyed ? `${kind}<K, V>` : `${kind}<T>`}`);
    }
    const generic = arg => {
      let found = false;
      (function visit(child) {
        if (found) return;
        if (ts.isTypeReferenceNode(child) && checker.getTypeAtLocation(child).flags & ts.TypeFlags.TypeParameter) found = true;
        else ts.forEachChild(child, visit);
      })(arg);
      return found;
    };
    // A generic class extends a generic generated class, compiled per instantiation as other
    // generic classes are.
    root.generic = Boolean(node.typeParameters?.length || heritage.typeArguments?.some(generic));
    root.label = label;
    root.helper = fresh(`__Tsr${kind}`);
    root.fill = fresh('__tsr_addAll');
    // A class overriding `get` often narrows its result (`get(key: K): V` of a default map),
    // which an override cannot do here: the generated class names its `get` otherwise, so the
    // class's `get` is a method of its own, and its `super.get(...)` calls are renamed.
    if (keyed && node.members.some(m => ts.isMethodDeclaration(m) && m.name && !ts.isComputedPropertyName(m.name)
        && m.name.text === 'get' && !m.modifiers?.some(modifier => modifier.kind === K.StaticKeyword))) {
      root.getName = fresh('__tsr_get');
    }
  }

  // The roots a type's values may belong to; `unknown: true` when the type does not tell.
  const rootsOfType = (type, seen = new Set()) => {
    const out = { roots: new Set(), unknown: false, collection: false };
    const add = t => {
      if (seen.has(t)) return;
      seen.add(t);
      if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) { out.unknown = true; return; }
      if (t.isUnion() || t.isIntersection()) { for (const member of t.types) add(member); return; }
      if (t.flags & ts.TypeFlags.TypeParameter) {
        const constraint = checker.getBaseConstraintOfType(t);
        if (!constraint || constraint === t) { out.unknown = true; return; }
        add(constraint);
        return;
      }
      const symbol = t.symbol;
      const declaration = symbol && (declarationOf.get(symbol) ?? symbol.declarations?.find(decl => ts.isClassLike(decl)));
      const family = declaration && familyOf.get(declaration);
      if (family) { out.roots.add(family); return; }
      if (symbol && COLLECTION_TYPES.has(symbol.name) && libraryOnly(symbol)) { out.collection = true; return; }
      // An object type that is not a class may be satisfied by any object.
      if (t.flags & ts.TypeFlags.Object && !(symbol && declaration) && !(symbol && libraryOnly(symbol))
          && !checker.isArrayType(t) && !checker.isTupleType(t) && !t.getCallSignatures().length) {
        if (t.getProperties().length === 0) out.unknown = true;
      }
    };
    add(type);
    return out;
  };
  const familyType = type => rootsOfType(type).roots.size > 0;

  const replacements = new Map();
  // Copies of functions given instances for a Map or Set parameter (see `passedOn`).
  const copies = new Map();
  let importer;
  const statementOf = node => {
    let statement = node;
    while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
    return statement;
  };
  const stable = node => node.kind === K.ThisKeyword || ts.isIdentifier(node)
    || ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name) && stable(node.expression)
    || ts.isParenthesizedExpression(node) && stable(node.expression);
  const entriesText = (arg, root) => {
    // The generated constructor takes an array of entries (or nothing): another iterable is
    // spread into one first, which JavaScript's constructor would iterate as it adds them.
    const type = checker.getTypeAtLocation(arg);
    const nonNull = checker.getNonNullableType(type);
    const nullish = nonNull !== type;
    const parts = nonNull.isUnion() ? nonNull.types : [nonNull];
    const arrays = parts.every(part => checker.isArrayType(part) || checker.isTupleType(part));
    // `null` is no entries, as `undefined` is.
    const withNull = (type.isUnion() ? type.types : [type]).some(part => part.flags & ts.TypeFlags.Null);
    if (nonNull.flags & ts.TypeFlags.Never) return withNull ? 'undefined' : undefined;
    if (arrays) return withNull ? `(${inner(arg)}) ?? undefined` : undefined;
    if (nullish) fail(arg, `a possibly null iterable for a class extending ${root.kind} is unsupported; pass an array`);
    return `[...${inner(arg)}]`;
  };
  const effectFree = node => node.kind === K.ThisKeyword || node.kind === K.NullKeyword || node.kind === K.TrueKeyword
    || node.kind === K.FalseKeyword || ts.isIdentifier(node) || ts.isLiteralExpression(node)
    || ts.isObjectLiteralExpression(node) && node.properties.every(p => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && effectFree(p.initializer))
    || ts.isParenthesizedExpression(node) && effectFree(node.expression);
  const copyHint = root => root.kind.startsWith('Weak') ? '' : ` (copy it: new ${root.kind}(x))`;
  // The text of `node` with the replacements below it (not its own).
  const inner = node => emitNode(node, child => child === node ? undefined : override(child));
  function override(node) {
    const replace = replacements.get(node);
    return replace ? replace() : undefined;
  }
  // Places typed with a built-in that hold instances (src/builtin-slots.mjs).
  // (A module only types are imported from is checked too, though not compiled.)
  const checked = [...new Set([...files, ...program.getSourceFiles().filter(file => !file.isDeclarationFile && !ts.isJsonSourceFile(file)
    && !program.isSourceFileFromExternalLibrary(file) && !isLibrary(file))])];
  for (const file of checked) if (!edits.has(file)) edits.set(file, []);
  const slots = createSlots({ checker, files: checked, libraryOnly, collectionTypes: COLLECTION_TYPES,
    rootOfType: type => [...rootsOfType(checker.getNonNullableType(type)).roots][0],
    passable: node => Boolean(passable(node, [...rootsOfType(checker.getTypeAtLocation(node)).roots][0])),
    // Classes of one module extending the same `Map<K, V>` can extend one generated class.
    share: (root, other) => {
      const typeArguments = item => item.heritage.typeArguments.map(arg => checker.getTypeFromTypeNode(arg));
      const base = item => item.shares ?? item;
      if (base(root) === base(other)) return true;
      if (root.kind !== other.kind || root.node.getSourceFile() !== other.node.getSourceFile()) return false;
      if (root.generic || other.generic) {
        // (Each then names the generic generated class with its own type arguments.)
        for (const item of [base(root), base(other)]) item.generic = true;
      } else if (typeArguments(root).some((type, index) => type !== typeArguments(other)[index])) return false;
      base(other).shares = base(root);
      return true;
    },
    reject: (node, root, why) => fail(node, `an instance of a class extending ${root.kind} cannot be used as a built-in ${root.kind} here: ${why}${copyHint(root)}`) });
  for (const root of roots) {
    let first = root;
    while (first.shares) first = first.shares;
    if (first === root) continue;
    Object.assign(root, { helper: first.helper, fill: first.fill, generic: first.generic });
    root.shares = first;
  }
  // A `get` narrowing its result is a method of another name here (see `getName`), which the
  // built-in's `get`, called where the instance is stored as a Map, runs.
  for (const root of slots.adopted) {
    if (!root.getName) continue;
    root.getName = undefined;
    const [key, value] = root.heritage.typeArguments;
    const optional = type => (type.isUnion() ? type.types : [type]).some(t => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
    const own = root.node.members.find(m => ts.isMethodDeclaration(m) && m.name?.getText() === 'get' && !m.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
    const result = checker.getSignatureFromDeclaration(own).getReturnType();
    if (optional(result)) continue;
    root.narrowGet = fresh('__tsr_get');
    edits.get(root.node.getSourceFile()).push({ start: root.node.end - 1, end: root.node.end - 1,
      text: `\n  override get(key: ${key.getText()}): (${value.getText()}) | undefined { return this.${root.narrowGet}(key); }\n` });
  }
  // Such a `get` overrides nothing.
  for (const root of roots) {
    if (!root.getName && !root.narrowGet) continue;
    const own = root.node.members.find(m => ts.isMethodDeclaration(m) && m.name?.getText() === 'get');
    for (const modifier of own?.modifiers ?? []) if (modifier.kind === K.OverrideKeyword) replacements.set(modifier, () => '');
  }
  const narrowGet = node => {
    const symbol = checker.getSymbolAtLocation(node);
    const names = (symbol?.declarations ?? []).map(declaration => ts.isClassLike(declaration.parent) && familyOf.get(declaration.parent)?.narrowGet);
    return names.length && names.every(Boolean) ? names[0] : undefined;
  };
  // The class an expression's value belongs to, by its type or by the place it comes from.
  const rootAt = node => [...rootsOfType(checker.getNonNullableType(checker.getTypeAtLocation(node))).roots][0] ?? slots.rootAt(node);
  // The generated class of `root` in `file`, imported where it is another module's.
  const helperIn = (file, root) => {
    if (root.node.getSourceFile() === file) return root.helper;
    importer ??= createImporter({ checker, files, entry, edits, fresh, fail });
    root.exported = true;
    return importer.generatedIn(file, root.node.getSourceFile(), root.helper);
  };
  for (const [node, root] of slots.typeNodes) {
    const name = helperIn(node.getSourceFile(), root);
    replacements.set(node, () => root.generic ? `${name}<${node.typeArguments.map(arg => emitNode(arg, override)).join(', ')}>` : name);
  }
  for (const [node, root] of slots.creations) {
    const name = helperIn(node.getSourceFile(), root);
    const args = node.arguments ?? [];
    if (args.length > 1 || args.some(ts.isSpreadElement)) fail(node, `a ${root.kind} made of more than one argument is unsupported where instances of ${root.label} are stored`);
    replacements.set(node, () => {
      const typeArguments = root.generic && node.typeArguments ? `<${node.typeArguments.map(type => emitNode(type, override)).join(', ')}>` : '';
      return `new ${name}${typeArguments}(${args.map(arg => entriesText(arg, root) ?? emitNode(arg, override)).join('')})`;
    });
  }
  // JavaScript's constructor adds the entries with `this.set` (`this.add`): an override of it
  // would run before the object's fields are initialized.
  const adderOf = root => root.kind === 'Map' || root.kind === 'WeakMap' ? 'set' : 'add';
  const ownAdder = (node, root) => node.members.some(m => ts.isMethodDeclaration(m) && m.name && !ts.isComputedPropertyName(m.name)
    && m.name.text === adderOf(root) && !m.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
  const chain = node => {
    const list = [];
    for (let current = node; current; current = baseOfClass.get(current)) list.push(current);
    return list;
  };
  const constructs = (node, root, args, constructed) => {
    if (!args?.length) return;
    if (args.some(ts.isSpreadElement)) fail(node, `spread arguments to the constructor of a class extending ${root.kind} are unsupported`);
    const [arg] = args;
    const empty = arg.kind === K.NullKeyword || ts.isIdentifier(arg) && arg.text === 'undefined';
    const overriding = constructed ? chain(constructed).find(cls => ownAdder(cls, root))
      : [...familyNodes].find(cls => familyOf.get(cls) === root && ownAdder(cls, root));
    // With no constructor or instance field in the way, nothing runs between making the object
    // and adding the entries, so they can be added through the override right after.
    const plain = constructed && chain(constructed).every(cls => !cls.members.some(m => ts.isConstructorDeclaration(m)
      || (ts.isPropertyDeclaration(m) || ts.isAutoAccessorPropertyDeclaration?.(m)) && !m.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)));
    if (overriding && !empty && plain && ts.isNewExpression(node)) {
      replacements.set(node, () => {
        const typeArguments = node.typeArguments ? `<${node.typeArguments.map(type => type.getText()).join(', ')}>` : '';
        const values = entriesText(arg, root) ?? emitNode(arg, override);
        return `new ${emitNode(node.expression, override)}${typeArguments}().${root.fill}(${values})`;
      });
      return;
    }
    if (overriding && !empty) {
      fail(node, `the ${root.kind} constructor would add these entries through the overridden ${adderOf(root)} of ${overriding.name?.text ?? 'a subclass'}; add them after construction`);
    }
    if (entriesText(arg, root) !== undefined) replacements.set(arg, () => entriesText(arg, root));
  };

  for (const file of files) {
    (function visit(node) {
      // Built-in members used on instances (also through `super`).
      if (ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const receiver = node.expression;
        if (symbol && libraryOnly(symbol)) {
          const type = receiver.kind === K.SuperKeyword ? undefined : checker.getTypeAtLocation(receiver);
          const enclosing = receiver.kind === K.SuperKeyword ? ts.findAncestor(node, ts.isClassLike) : undefined;
          const root = enclosing ? rootOfClass.get(enclosing) : type && rootAt(receiver);
          if (root && !MEMBERS[root.kind].has(node.name.text)) {
            fail(node.name, `${node.name.text} of a class extending ${root.kind} is unsupported`);
          }
          // The generated class has the Set methods only when the program uses them.
          if (root && SET_OPERATIONS.includes(node.name.text)) (root.shares ?? root).operations = true;
          if (root && node.name.text === 'forEach' && ts.isCallExpression(node.parent) && node.parent.expression === node
              && node.parent.arguments.length > 1) {
            // The thisArg is the callback's `this`: no arrow function has one (nor does a callback
            // passed on), so a thisArg without effects can be left out.
            const call = node.parent;
            const [callback, thisArg] = call.arguments;
            if (call.arguments.length > 2 || !(ts.isArrowFunction(callback) || forwardedCallback(checker, callback)) || !effectFree(thisArg)) {
              fail(call, `forEach of a class extending ${root.kind} takes a thisArg only for an arrow function or a callback parameter, as a variable, \`this\` or a literal`);
            }
            replacements.set(call, () => `${emitNode(call.expression, override)}(${emitNode(callback, override)})`);
          }
          // Static members inherited from MapConstructor or SetConstructor.
          const staticOf = ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver) ? checker.getSymbolAtLocation(receiver) : undefined;
          const declared = staticOf && (declarationOf.get(staticOf.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(staticOf) : staticOf));
          if (declared && familyOf.get(declared) && !root && node.name.text !== 'prototype') {
            fail(node.name, `the static ${node.name.text} of a class extending ${familyOf.get(declared).kind} is unsupported`);
          }
        }
      }
      if (ts.isIdentifier(node) && node.text === 'get' && (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
          || ts.isMethodDeclaration(node.parent) && node.parent.name === node)) {
        const name = narrowGet(node);
        if (name) replacements.set(node, () => name);
      }
      // `super.get(...)` in a class whose generated class names its `get` otherwise.
      if (ts.isPropertyAccessExpression(node) && node.expression.kind === K.SuperKeyword && node.name.text === 'get') {
        const root = rootOfClass.get(ts.findAncestor(node, ts.isClassLike));
        if (root?.getName) replacements.set(node, () => `super.${root.getName}`);
      }
      // `x instanceof Map`: true for instances of the classes extending it.
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword && ts.isIdentifier(node.right)
          && Object.hasOwn(MEMBERS, node.right.text) && libraryOnly(checker.getSymbolAtLocation(node.right))) {
        const kind = node.right.text;
        const kindRoots = roots.filter(root => root.kind === kind);
        const found = rootsOfType(checker.getTypeAtLocation(node.left));
        const placed = slots.rootAt(node.left);
        if (placed) {
          found.roots.add(placed);
          found.collection = false;
        }
        const matching = [...found.roots].filter(root => root.kind === kind);
        const dynamic = checker.getTypeAtLocation(node.left).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive);
        if (dynamic && !kind.startsWith('Weak')) {
          // A dynamically typed value is never an object of a generated class: the lowering does not
          // take one as `unknown`, for its `[Symbol.iterator]`.
        } else if (kindRoots.length && found.unknown) {
          // The value may be a built-in Map or an object of one of the generated classes.
          if (!stable(node.left)) fail(node.left, `test a variable, \`this\` or a property of them with instanceof ${kind}`);
          const names = [...new Set([kind, ...kindRoots.map(root => helperIn(node.getSourceFile(), root))])];
          replacements.set(node, () => `(${names.map(name => `${emitNode(node.left, override)} instanceof ${name}`).join(' || ')})`);
        } else
        if (matching.length) {
          if (!stable(node.left)) fail(node.left, `test a variable, \`this\` or a property of them with instanceof ${kind}`);
          // The generated class is extended only by the class extending the built-in, so
          // testing that class is the same; in another module it is imported by name.
          const file = node.getSourceFile();
          const classes = matching.map(root => {
            if (root.node.getSourceFile() === file || root === placed) return helperIn(file, root);
            const name = root.node.name ?? (ts.isVariableDeclaration(root.node.parent) ? root.node.parent.name : undefined);
            const symbol = classSymbol(root.node);
            if (!name || !symbol || !ts.isSourceFile(statementOf(root.node).parent)
                || !(ts.isClassDeclaration(root.node) || ts.isVariableStatement(statementOf(root.node)))) {
              fail(node, `instanceof ${kind} of an instance of ${root.label}, declared in a function of another module, is unsupported`);
            }
            importer ??= createImporter({ checker, files, entry, edits, fresh, fail });
            return importer.nameIn(file, symbol, name, `instanceof ${kind}`);
          });
          replacements.set(node, () => {
            const left = emitNode(node.left, override);
            const tests = classes.map(name => `${left} instanceof ${name}`);
            if (found.collection) tests.unshift(`${left} instanceof ${kind}`);
            return `(${tests.join(' || ')})`;
          });
        }
      }
      if (ts.isExpression(node) && !ts.isTypeNode(node.parent) && node.kind !== K.SuperKeyword && !ts.isHeritageClause(node.parent?.parent)) {
        const type = ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isNewExpression(node) || ts.isCallExpression(node)
          || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isConditionalExpression(node)
          || ts.isBinaryExpression(node) || ts.isParenthesizedExpression(node) ? checker.getTypeAtLocation(node) : undefined;
        if (type && familyType(type) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
          checkFlow(node, type);
        }
      }
      // Construction through the generated constructor: `new Registry(entries)`, `super(entries)`.
      if (ts.isNewExpression(node) || ts.isCallExpression(node) && node.expression.kind === K.SuperKeyword) {
        const signature = checker.getResolvedSignature(node);
        const declaration = signature?.declaration;
        if (declaration && isLibrary(declaration)) {
          const type = ts.isNewExpression(node) ? checker.getTypeAtLocation(node) : undefined;
          const enclosing = !type && ts.findAncestor(node, ts.isClassLike);
          const root = type ? [...rootsOfType(type).roots][0] : enclosing && rootOfClass.get(enclosing);
          const symbol = type?.symbol;
          const constructed = symbol && (declarationOf.get(symbol) ?? symbol.declarations?.find(decl => ts.isClassLike(decl)));
          if (root) constructs(node, root, node.arguments, constructed);
          // `new Map(registry)`: the built-in constructor takes the entries as an array.
          const [arg] = node.arguments ?? [];
          if (!root && !slots.creations.has(node) && arg && !ts.isSpreadElement(arg) && rootAt(arg)) {
            replacements.set(arg, () => `[...${inner(arg)}]`);
          }
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  // An instance where a Map or Set (not one of these classes) is expected.
  function checkFlow(node, type) {
    let contextual = checker.getContextualType(node);
    if (ts.isAsExpression(node.parent) || ts.isTypeAssertionExpression(node.parent) || ts.isSatisfiesExpression(node.parent)) {
      contextual = checker.getTypeFromTypeNode(node.parent.type);
    }
    if (!contextual) return;
    const expected = rootsOfType(contextual);
    if (!expected.collection) return;
    const root = [...rootsOfType(type).roots].find(own => !expected.roots.has(own));
    if (!root || slots.accepts(node)) return;
    if (passedOn(node, type, root)) return;
    fail(node, `an instance of a class extending ${root.kind} cannot be used as a built-in ${root.kind}${copyHint(root)}`);
  }

  // A function taking the instance for a `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` parameter
  // (`fill(registry)` for `function fill(m: Map<string, number>)`) is called in a copy of the
  // function whose parameter has the instance's class: its member calls are then the class's
  // (overrides included) on the same object, which the caller keeps seeing, as in JavaScript.
  function passable(node, root) {
    if (!root || root.kind.startsWith('Weak')) return undefined;
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const call = outer.parent;
    if (!(ts.isCallExpression(call) && call.arguments.includes(outer) && ts.isIdentifier(call.expression))) return undefined;
    const declaration = checker.getResolvedSignature(call)?.getDeclaration();
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.body || !declaration.name
        || declaration.getSourceFile() !== node.getSourceFile() || !ts.isSourceFile(declaration.parent)) return undefined;
    const index = call.arguments.indexOf(outer);
    const parameter = declaration.parameters[index];
    if (!parameter || parameter.dotDotDotToken || !ts.isIdentifier(parameter.name)) return undefined;
    const reference = parameter.type && ts.isTypeReferenceNode(parameter.type) ? parameter.type : undefined;
    const symbol = reference && checker.getSymbolAtLocation(reference.typeName);
    const kinds = root.kind === 'Map' ? ['Map', 'ReadonlyMap'] : ['Set', 'ReadonlySet'];
    if (!symbol || !kinds.includes(symbol.name) || !libraryOnly(symbol)) return undefined;
    const builtinParameter = other => {
      const type = declaration.parameters[other]?.type;
      const named = type && ts.isTypeReferenceNode(type) && checker.getSymbolAtLocation(type.typeName);
      return Boolean(named && COLLECTION_TYPES.has(named.name) && libraryOnly(named));
    };
    if (call.arguments.some((argument, other) => other !== index && builtinParameter(other) && familyType(checker.getTypeAtLocation(argument)))) return undefined;
    // The copy uses the parameter only as the instance can be used: its members, its entries.
    const parameterSymbol = checker.getSymbolAtLocation(parameter.name);
    const members = (function only(child) {
      if (ts.isIdentifier(child) && child !== parameter.name && checker.getSymbolAtLocation(child) === parameterSymbol) {
        let use = child;
        while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
        const parent = use.parent;
        return ts.isPropertyAccessExpression(parent) && parent.expression === use
            && !(ts.isBinaryExpression(parent.parent) && parent.parent.left === parent && ts.isAssignmentOperator(parent.parent.operatorToken.kind))
          || ts.isForOfStatement(parent) && parent.expression === use
          || ts.isSpreadElement(parent);
      }
      return !ts.forEachChild(child, inner => !only(inner));
    })(declaration.body);
    return members ? { call, declaration, index, parameter } : undefined;
  }
  function passedOn(node, type, root) {
    const passed = passable(node, root);
    if (!passed) return false;
    const { call, declaration, index, parameter } = passed;
    const classText = checker.typeToString(type, declaration, ts.TypeFormatFlags.NoTruncation);
    const key = `${index}\0${classText}`;
    if (!copies.has(declaration)) copies.set(declaration, new Map());
    let copy = copies.get(declaration).get(key);
    if (!copy) {
      copy = { name: fresh(`${declaration.name.text}_${classText.replace(/[^A-Za-z0-9]+/gu, '')}`), parameter, classText };
      copies.get(declaration).set(key, copy);
    }
    replacements.set(call.expression, () => copy.name);
    return true;
  }
  // An override declaring forEach's thisArg (`forEach(callback, thisArg?: unknown)`) overrides a
  // method that has one.
  for (const cls of familyNodes) {
    const root = familyOf.get(cls);
    if (cls.members.some(member => ts.isMethodDeclaration(member) && member.name.getText() === 'forEach' && member.parameters.length > 1)) {
      (root.shares ?? root).thisArg = true;
    }
  }
  for (const root of roots) {
    const { node, heritage, kind } = root;
    const file = node.getSourceFile();
    replacements.set(heritage, () => root.generic
      ? `${root.helper}<${heritage.typeArguments.map(arg => arg.getText(file)).join(', ')}>` : root.helper);
    if (root.shares) continue;
    // The generated class goes at module level, right before the statement holding the class
    // (which may be a function declaring it), so its type arguments must be module-level types.
    let statement = node;
    while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
    for (const arg of heritage.typeArguments) {
      (function visit(child) {
        if (ts.isIdentifier(child)) {
          const declaration = checker.getSymbolAtLocation(child)?.declarations?.[0];
          if (declaration && declaration.getSourceFile() === file && !ts.isTypeParameterDeclaration(declaration)
              && ts.findAncestor(declaration.parent, parent => ts.isFunctionLike(parent) || ts.isBlock(parent))) {
            fail(child, `the type arguments of a class extending ${kind} must name module-level types`);
          }
        }
        ts.forEachChild(child, visit);
      })(arg);
    }
    const at = statement.getStart(file);
    const [first, second] = heritage.typeArguments.map(arg => arg.getText(file));
    const keyType = checker.getTypeFromTypeNode(heritage.typeArguments[0]);
    const numeric = (keyType.isUnion() ? keyType.types : [keyType]).some(t => t.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
    const valueType = kind === 'Map' && checker.getTypeFromTypeNode(heritage.typeArguments[1]);
    const optionalValue = valueType && (valueType.isUnion() ? valueType.types : [valueType])
      .some(t => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
    const optionalKey = (keyType.isUnion() ? keyType.types : [keyType]).some(t => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
    // The generic class tests for a numeric key at run time and reads its keys and values with
    // casts, since its type arguments may be numbers or include undefined.
    const text = kind === 'WeakMap' ? weakMapClass(root.generic ? `${root.helper}<K extends WeakKey, V>` : root.helper,
      root.generic ? 'K' : first, root.generic ? 'V' : second, root.fill, root.getName)
      : kind === 'WeakSet' ? weakSetClass(root.generic ? `${root.helper}<T extends WeakKey>` : root.helper, root.generic ? 'T' : first, root.fill)
      : root.generic
      ? kind === 'Map' ? mapClass(`${root.helper}<K, V>`, 'K', 'V', 'generic', root.fill, true, true, root.getName, root.thisArg)
        : setClass(`${root.helper}<T>`, 'T', 'generic', root.fill, true, root.operations, root.thisArg)
      : kind === 'Map' ? mapClass(root.helper, first, second, numeric, root.fill, optionalValue, optionalKey, root.getName, root.thisArg)
        : setClass(root.helper, first, numeric, root.fill, optionalKey, root.operations, root.thisArg);
    edits.get(file).push({ start: at, end: at, text: `${root.exported ? 'export ' : ''}${text}\n`, order: -1 });
  }

  for (const [declaration, list] of copies) {
    const file = declaration.getSourceFile();
    for (const copy of list.values()) {
      const text = emitNode(declaration, child => child === declaration ? undefined
        : child === declaration.name ? copy.name
          : child === copy.parameter.type ? copy.classText
            : ts.isModifier(child) && (child.kind === K.ExportKeyword || child.kind === K.DefaultKeyword) ? ''
              : override(child));
      edits.get(file).push({ start: declaration.end, end: declaration.end, text: '\n' + text, order: 2 });
    }
  }
  if (importer) {
    for (const file of importer.files()) {
      const at = afterImports(file);
      edits.get(file).push({ start: at, end: at, text: importer.importsOf(file).join('\n') + '\n', order: -2 });
    }
  }
  for (const file of checked) {
    (function visit(node) {
      if (replacements.has(node)) {
        const text = replacements.get(node)();
        edits.get(file).push({ start: node.getStart(file), end: node.end, text });
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return true;
}

// The keys are in `keys` in insertion order, at the positions `index` maps them to; `live[i]` is
// false for a deleted entry. The values are in the compiled Map `data`. Iterations (`active`)
// keep positions stable: compaction waits for them.
function mapClass(name, key, value, numeric, fill, optionalValue, optionalKey, getName = 'get', thisArg = false) {
  const key_at = optionalKey ? `(this.#keys[i] as ${key})` : 'this.#keys[i]!';
  const stored = numeric === 'generic' ? `(typeof key === 'number' && key === 0 ? 0 : key) as ${key}`
    : numeric ? `(key === 0 ? 0 : key)` : 'key';
  const read = k => optionalValue ? `this.#data.get(${k}) as ${value}` : `this.#data.get(${k})!`;
  return `class ${name} {
  #keys: (${key})[];
  #live: boolean[];
  #index: Map<${key}, number>;
  #data: Map<${key}, ${value}>;
  #active = 0;
  constructor(entries?: readonly (readonly [${key}, ${value}])[]) {
    const keys: (${key})[] = [];
    const live: boolean[] = [];
    const index = new Map<${key}, number>();
    const data = new Map<${key}, ${value}>();
    if (entries !== undefined) {
      for (const [key, value] of entries) {
        if (!index.has(key)) {
          index.set(key, keys.length);
          keys.push(${stored});
          live.push(true);
        }
        data.set(key, value);
      }
    }
    this.#keys = keys;
    this.#live = live;
    this.#index = index;
    this.#data = data;
  }
  get size(): number { return this.#data.size; }
  ${getName}(key: ${key}): (${value}) | undefined { return this.#data.get(key); }
  has(key: ${key}): boolean { return this.#data.has(key); }
  set(key: ${key}, value: ${value}): this {
    if (!this.#index.has(key)) {
      this.#index.set(key, this.#keys.length);
      this.#keys.push(${stored});
      this.#live.push(true);
    }
    this.#data.set(key, value);
    return this;
  }
  delete(key: ${key}): boolean {
    const at = this.#index.get(key);
    if (at === undefined) return false;
    this.#index.delete(key);
    this.#data.delete(key);
    // (at is always inside the array; the test shows that to the bounds check.)
    const slot = at >>> 0;
    if (slot < this.#live.length) this.#live[slot] = false;
    this.#compact();
    return true;
  }
  clear(): void {
    this.#index.clear();
    this.#data.clear();
    if (this.#active === 0) {
      this.#keys = [];
      this.#live = [];
    } else for (let i = 0; i < this.#live.length; i++) this.#live[i] = false;
  }
  #compact(): void {
    const total = this.#live.length;
    if (this.#active !== 0 || total < 16 || this.#data.size * 2 > total) return;
    const keys: (${key})[] = [];
    const live: boolean[] = [];
    for (let i = 0; i < total; i++) {
      if (!this.#live[i]) continue;
      this.#index.set(${key_at}, keys.length);
      keys.push(${key_at});
      live.push(true);
    }
    this.#keys = keys;
    this.#live = live;
  }
  forEach(callbackfn: (value: ${value}, key: ${key}, map: ${name}) => void${thisArg ? ', _thisArg?: unknown' : ''}): void {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (!this.#live[i]) continue;
        const key = ${key_at};
        callbackfn(${read('key')}, key, this);
      }
    } finally {
      this.#active--;
    }
  }
  *#entries(): Generator<[${key}, ${value}], undefined, unknown> {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (!this.#live[i]) continue;
        const key = ${key_at};
        yield [key, ${read('key')}];
      }
    } finally {
      this.#active--;
    }
    return undefined;
  }
  entries(): MapIterator<[${key}, ${value}]> { return this.#entries(); }
  *keys(): MapIterator<${key}> {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (this.#live[i]) yield ${key_at};
      }
    } finally {
      this.#active--;
    }
    return undefined;
  }
  *values(): MapIterator<${value}> {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (!this.#live[i]) continue;
        const key = ${key_at};
        yield ${read('key')};
      }
    } finally {
      this.#active--;
    }
    return undefined;
  }
  [Symbol.iterator](): MapIterator<[${key}, ${value}]> { return this.#entries(); }
  toString(): string { return '[object Map]'; }
  ${fill}(entries: readonly (readonly [${key}, ${value}])[] | undefined): this {
    if (entries !== undefined) {
      for (let i = 0; i < entries.length; i++) {
        const [key, value] = entries[i]!;
        this.set(key, value);
      }
    }
    return this;
  }
}`;
}

function setClass(name, element, numeric, fill, optionalElement, operations, thisArg = false) {
  const value_at = optionalElement ? `(this.#values[i] as ${element})` : 'this.#values[i]!';
  const stored = numeric === 'generic' ? `(typeof value === 'number' && value === 0 ? 0 : value) as ${element}`
    : numeric ? `(value === 0 ? 0 : value)` : 'value';
  return `class ${name} {
  #values: (${element})[];
  #live: boolean[];
  #index: Map<${element}, number>;
  #size: number;
  #active = 0;
  constructor(values?: readonly (${element})[]) {
    const items: (${element})[] = [];
    const live: boolean[] = [];
    const index = new Map<${element}, number>();
    if (values !== undefined) {
      for (const value of values) {
        if (!index.has(value)) {
          index.set(value, items.length);
          items.push(${stored});
          live.push(true);
        }
      }
    }
    this.#size = index.size;
    this.#values = items;
    this.#live = live;
    this.#index = index;
  }
  get size(): number { return this.#size; }
  has(value: ${element}): boolean { return this.#index.has(value); }
  add(value: ${element}): this {
    if (!this.#index.has(value)) {
      this.#index.set(value, this.#values.length);
      this.#values.push(${stored});
      this.#live.push(true);
      this.#size++;
    }
    return this;
  }
  delete(value: ${element}): boolean {
    const at = this.#index.get(value);
    if (at === undefined) return false;
    this.#index.delete(value);
    // (at is always inside the array; the test shows that to the bounds check.)
    const slot = at >>> 0;
    if (slot < this.#live.length) this.#live[slot] = false;
    this.#size--;
    this.#compact();
    return true;
  }
  clear(): void {
    this.#index.clear();
    this.#size = 0;
    if (this.#active === 0) {
      this.#values = [];
      this.#live = [];
    } else for (let i = 0; i < this.#live.length; i++) this.#live[i] = false;
  }
  #compact(): void {
    const total = this.#live.length;
    if (this.#active !== 0 || total < 16 || this.#size * 2 > total) return;
    const items: (${element})[] = [];
    const live: boolean[] = [];
    for (let i = 0; i < total; i++) {
      if (!this.#live[i]) continue;
      this.#index.set(${value_at}, items.length);
      items.push(${value_at});
      live.push(true);
    }
    this.#values = items;
    this.#live = live;
  }
  forEach(callbackfn: (value: ${element}, value2: ${element}, set: ${name}) => void${thisArg ? ', _thisArg?: unknown' : ''}): void {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (this.#live[i]) callbackfn(${value_at}, ${value_at}, this);
      }
    } finally {
      this.#active--;
    }
  }
  *#items(): Generator<${element}, undefined, unknown> {
    this.#active++;
    try {
      for (let i = 0; i < this.#live.length; i++) {
        if (this.#live[i]) yield ${value_at};
      }
    } finally {
      this.#active--;
    }
    return undefined;
  }
  values(): SetIterator<${element}> { return this.#items(); }
  keys(): SetIterator<${element}> { return this.#items(); }
  *entries(): SetIterator<[${element}, ${element}]> {
    for (const value of this.#items()) yield [value, value];
    return undefined;
  }
  [Symbol.iterator](): SetIterator<${element}> { return this.#items(); }
  toString(): string { return '[object Set]'; }
${operations ? setOperations(element, value_at) : ''}  ${fill}(values: readonly (${element})[] | undefined): this {
    if (values !== undefined) for (let i = 0; i < values.length; i++) this.add(values[i] as ${element});
    return this;
  }
}`;
}

// The ES2025 Set methods: JavaScript reads the instance's own entries and the other Set's
// `size`, `has` and `keys`. Which side `intersection` iterates decides the order of its result.
function setOperations(element, value_at) {
  return `  #copy(): Set<${element}> {
    const out = new Set<${element}>();
    for (let i = 0; i < this.#live.length; i++) {
      const value = ${value_at};
      if (this.#live[i]) out.add(value);
    }
    return out;
  }
  union(other: ReadonlySet<${element}>): Set<${element}> {
    const out = this.#copy();
    for (const value of other.keys()) out.add(value);
    return out;
  }
  intersection(other: ReadonlySet<${element}>): Set<${element}> {
    const out = new Set<${element}>();
    if (this.#size <= other.size) {
      for (let i = 0; i < this.#live.length; i++) {
      const value = ${value_at};
      if (this.#live[i]) { if (other.has(value)) out.add(value); }
    }
    } else {
      for (const value of other.keys()) if (this.#index.has(value)) out.add(value);
    }
    return out;
  }
  difference(other: ReadonlySet<${element}>): Set<${element}> {
    const out = new Set<${element}>();
    for (let i = 0; i < this.#live.length; i++) {
      const value = ${value_at};
      if (this.#live[i]) { if (!other.has(value)) out.add(value); }
    }
    return out;
  }
  symmetricDifference(other: ReadonlySet<${element}>): Set<${element}> {
    const out = this.#copy();
    for (const value of other.keys()) {
      if (this.#index.has(value)) out.delete(value);
      else out.add(value);
    }
    return out;
  }
  isSubsetOf(other: ReadonlySet<${element}>): boolean {
    if (this.#size > other.size) return false;
    for (let i = 0; i < this.#live.length; i++) {
      const value = ${value_at};
      if (this.#live[i]) { if (!other.has(value)) return false; }
    }
    return true;
  }
  isSupersetOf(other: ReadonlySet<${element}>): boolean {
    if (this.#size < other.size) return false;
    for (const value of other.keys()) if (!this.#index.has(value)) return false;
    return true;
  }
  isDisjointFrom(other: ReadonlySet<${element}>): boolean {
    for (let i = 0; i < this.#live.length; i++) {
      const value = ${value_at};
      if (this.#live[i]) { if (other.has(value)) return false; }
    }
    return true;
  }
`;
}

// WeakMap and WeakSet have no iteration or size: the generated class keeps a compiled one.
function weakMapClass(name, key, value, fill, getName = 'get') {
  return `class ${name} {
  #data: WeakMap<${key}, ${value}>;
  constructor(entries?: readonly (readonly [${key}, ${value}])[]) {
    const data = new WeakMap<${key}, ${value}>();
    if (entries !== undefined) for (const [key, value] of entries) data.set(key, value);
    this.#data = data;
  }
  ${getName}(key: ${key}): (${value}) | undefined { return this.#data.get(key); }
  has(key: ${key}): boolean { return this.#data.has(key); }
  set(key: ${key}, value: ${value}): this {
    this.#data.set(key, value);
    return this;
  }
  delete(key: ${key}): boolean { return this.#data.delete(key); }
  toString(): string { return '[object WeakMap]'; }
  ${fill}(entries: readonly (readonly [${key}, ${value}])[] | undefined): this {
    if (entries !== undefined) {
      for (let i = 0; i < entries.length; i++) {
        const [key, value] = entries[i]!;
        this.set(key, value);
      }
    }
    return this;
  }
}`;
}

function weakSetClass(name, element, fill) {
  return `class ${name} {
  #data: WeakSet<${element}>;
  constructor(values?: readonly (${element})[]) {
    const data = new WeakSet<${element}>();
    if (values !== undefined) for (const value of values) data.add(value);
    this.#data = data;
  }
  has(value: ${element}): boolean { return this.#data.has(value); }
  add(value: ${element}): this {
    this.#data.add(value);
    return this;
  }
  delete(value: ${element}): boolean { return this.#data.delete(value); }
  toString(): string { return '[object WeakSet]'; }
  ${fill}(values: readonly (${element})[] | undefined): this {
    if (values !== undefined) for (let i = 0; i < values.length; i++) this.add(values[i]!);
    return this;
  }
}`;
}
