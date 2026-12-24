// The parts of src/specialize.mjs for code written over the keys of an object type: a class whose
// type parameters are such keys, methods with a key parameter of their own, and code that reads a
// member by a key naming several. They run only for a program refused with the types written in as
// that module writes them. Each rewrite leaves what JavaScript runs the same: types are erased,
// a method's copies differ in their types alone, and a branch per key runs one copy of the code.
//
//   class Query<T, S extends keyof T> {...}       a parameter standing for literal strings is
//   Query<Row, 'id'>, Query<Row, 'name'>          written as all of them, and one nothing in the
//                                                 class uses is left out: the class stays one
//
//   get<K extends keyof C>(k: K): C[K] {...}      get_tsrv0(k: 'a'): C['a'] {...}
//   o.get('a'), o.get('b')                        get_tsrv1(k: 'b'): C['b'] {...}
//
//   this.stores[k].has(e)                         (k === 'a' ? this.stores[k].has(e)
//                                                  : this.stores[k].has(e))
//
//   { [K in keyof M]: (...args: M[K]) => void }   { a: (...args: M['a']) => void; b: ... }
//
//   (...args: [a: string, b: number]) => void     (a: string, b: number) => void
//
//   const off = on(() => off());                  const held: { off?: () => void } = {};
//                                                 const off = on(() => (held.off ?? early())());
//                                                 held.off = off;
import ts from 'typescript';
import { claimsKeys } from './key-claims.mjs';
import { applyEdits } from './source-edits.mjs';

const K = ts.SyntaxKind;
const COPIES = 16;
const CLASSES = 8;
// The most text one branch-per-key rewrite may write.
const TEXT = 40_000;
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;

const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const walk = (node, visit) => { if (visit(node) !== false) ts.forEachChild(node, child => walk(child, visit)); };

// The strings a type names, or undefined.
function literals(type) {
  const parts = type.isUnion() ? type.types : [type];
  return parts.every(part => part.isStringLiteral()) ? parts.map(part => part.value) : undefined;
}
const quoted = value => `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
const named = values => values.map(quoted).join(' | ');

// The plans for one program: `{ id, edits: [{ file, start, end, text }] }`, those to try first.
// `closed(type)` tells whether a type is free of type parameters.
export function keyPlans(program, files, entry, closed, classNames) {
  const checker = program.getTypeChecker();
  const context = { program, checker, files, entry, closed, classNames, textOf: (type, at) => checker.typeToString(type, at, FORMAT) };
  return [...classPlans(context), ...casePlans(context), ...mappedPlans(context), ...tuplePlans(context), ...selfReads(context), ...methodPlans(context)];
}

function symbolOf(node, checker) {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}
const isExported = node => Boolean(node.modifiers?.some(modifier => modifier.kind === K.ExportKeyword));

// Edits leaving out what another edit replaces.
function outermost(edits) {
  return edits.filter((edit, index) => !edits.some((other, at) => other !== edit && other.file === edit.file && other.end > other.start
    && other.start <= edit.start && edit.end <= other.end && (edit.end > edit.start || other.start < edit.start && edit.end < other.end)
    && (other.end - other.start > edit.end - edit.start || at < index)));
}

// `list` (type arguments or parameters) without the items `dropped` has the index of.
function without(list, dropped, text) {
  const kept = [...list.keys()].filter(index => !dropped.has(index));
  if (!kept.length) return [{ start: list.pos - 1, end: text.indexOf('>', list.end) + 1, text: '' }];
  const last = kept.at(-1);
  const edits = [];
  for (const index of list.keys()) {
    if (dropped.has(index) && index < last) edits.push({ start: list[index].getFullStart(), end: list[index + 1].getFullStart(), text: '' });
  }
  if (last < list.length - 1) edits.push({ start: list[last].end, end: list.at(-1).end, text: '' });
  return edits;
}

// Classes: each parameter on its own. One the class never uses is left out; one with a single
// type in the program is written as it; one always given literal strings is written as all of them.
function* classPlans(context) {
  const { checker, files, entry, closed, textOf, program } = context;
  const found = new Map();
  for (const file of files) {
    walk(file, node => {
      if (!ts.isClassDeclaration(node) || !node.typeParameters?.length || !node.name || isExported(node) && file === entry) return;
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol?.declarations?.length === 1) found.set(symbol, { node, file, uses: [], broken: false });
    });
  }
  if (!found.size) return;
  for (const file of files) {
    walk(file, node => {
      const item = ts.isIdentifier(node) && found.get(symbolOf(node, checker));
      if (!item || item.node.name === node) return;
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return;
      if (ts.isExportSpecifier(parent) || ts.isTypeQueryNode(parent)) item.broken = true;
      else if (ts.isNewExpression(parent) && parent.expression === node) {
        item.uses.push({ types: checker.getTypeArguments(checker.getTypeAtLocation(parent)), written: parent.typeArguments, file, name: node });
      } else if (ts.isTypeReferenceNode(parent)) {
        item.uses.push({ types: checker.getTypeArguments(checker.getTypeFromTypeNode(parent)), written: parent.typeArguments, file, name: node });
      } else if (ts.isExpressionWithTypeArguments(parent)) {
        if (!parent.typeArguments) item.broken = true;
        else item.uses.push({ types: parent.typeArguments.map(arg => checker.getTypeFromTypeNode(arg)), written: parent.typeArguments, file, name: node });
      } else item.valued = true;
    });
  }
  const loose = program.getCompilerOptions().exactOptionalPropertyTypes;
  for (const [, { node, file, uses, broken, valued }] of found) {
    if (broken || !uses.length) continue;
    const parameters = [...node.typeParameters];
    const symbols = parameters.map(parameter => checker.getSymbolAtLocation(parameter.name));
    const references = parameters.map(() => []), handed = parameters.map(() => []);
    walk(node, child => {
      if (!ts.isTypeReferenceNode(child) || !ts.isIdentifier(child.typeName)) return;
      const index = symbols.indexOf(checker.getSymbolAtLocation(child.typeName));
      // (`S` as the argument for itself of the class, `clone(): Query<T, S>`, is no use.)
      if (index >= 0) (uses.some(use => use.written?.[index] === child) ? handed : references)[index].push(child);
    });
    const written = new Map();
    parameters.forEach((parameter, index) => {
      const own = checker.getTypeAtLocation(parameter);
      if (!references[index].length) return written.set(index, undefined);
      const given = uses.map(use => use.types[index]).filter(type => type !== own);
      if (!given.length || given.some(type => !type)) return undefined;
      const texts = new Set(given.map(type => closed(type) ? textOf(type, node) : undefined));
      if (texts.size === 1 && !texts.has(undefined)) return written.set(index, [...texts][0]);
      // (`Query<T, K>` in a method of its own `K extends keyof T`: any of the names K stands for.)
      const names = given.map(type => {
        const bound = type.flags & ts.TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(type) : type;
        return bound && closed(bound) ? literals(bound) : undefined;
      });
      if (names.every(Boolean)) written.set(index, named([...new Set(names.flat())]));
      return undefined;
    });
    // `{ [P in keyof T]?: V }` a member of which is written with a value that may be `undefined`
    // (`o[k] = o[k]?.filter(f)`): TypeScript takes the write for a type parameter's key, and for a
    // name only where the member's type has `undefined`.
    const optional = [];
    if (loose) {
      walk(node, child => {
        if (ts.isMappedTypeNode(child) && child.questionToken && child.type) {
          optional.push({ file, start: child.type.getStart(), end: child.type.getStart(), text: '(' },
            { file, start: child.type.end, end: child.type.end, text: ') | undefined', order: 1 });
        }
      });
    }
    if (!written.size) {
      if (!valued && !isExported(node)) yield* splitClass(context, { node, file, uses, parameters, references: references.map((list, index) => [...list, ...handed[index]]), optional });
      continue;
    }
    const dropped = new Set(written.keys());
    const edits = without(node.typeParameters, dropped, file.text).map(edit => ({ file, ...edit }));
    references.forEach((list, index) => {
      if (written.has(index)) for (const at of list) edits.push({ file, start: at.getStart(), end: at.end, text: `(${written.get(index)})` });
    });
    for (const use of uses) {
      if (!use.written) continue;
      const some = new Set([...dropped].filter(index => index < use.written.length));
      if (some.size) edits.push(...without(use.written, some, use.file.text).map(edit => ({ file: use.file, ...edit })));
    }
    const id = `${file.fileName}\0${node.name.text}\0keys`;
    if (optional.length) yield { id: id + '\0optional', tentative: true, edits: outermost([...edits, ...optional]) };
    yield { id, tentative: true, edits: outermost(edits) };
  }
}

// A class used with several lists of types, written once per list: only where nothing tells its
// copies from one class. The program names it in types, `new` and `extends` alone, it has no static
// members, and `constructor` is read for its name (which the copies keep; `classNames`).
function* splitClass({ checker, files, closed, textOf, classNames }, { node, file, uses, parameters, references, optional }) {
  if (!ts.isSourceFile(node.parent) || uses.some(use => use.file !== file) || ts.getDecorators(node)?.length
      || node.members.some(member => ts.isClassStaticBlockDeclaration(member) || ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static)) return;
  for (const other of files) {
    let told = false;
    walk(other, child => {
      if (ts.isPropertyAccessExpression(child) && child.name.text === 'constructor'
          && !(ts.isPropertyAccessExpression(child.parent) && child.parent.expression === child && child.parent.name.text === 'name')) told = true;
      if (ts.isStringLiteralLike(child) && child.text === 'constructor' || ts.isIdentifier(child) && ['getPrototypeOf', 'isPrototypeOf', '__proto__'].includes(child.text)
          || ts.isPrivateIdentifier(child) && ts.isBinaryExpression(child.parent)) told = true;
    });
    if (told) return;
  }
  const own = parameters.map(parameter => checker.getTypeAtLocation(parameter));
  const lists = new Map();
  const inside = use => use.name.pos >= node.pos && use.name.end <= node.end;
  for (const use of uses) {
    const types = use.types.slice(0, own.length);
    if (inside(use) && types.every((type, index) => type === own[index])) { use.own = true; continue; }
    if (types.length !== own.length || !types.every(closed)) return;
    use.key = types.map(type => textOf(type, node)).join('\0');
    lists.set(use.key, types);
  }
  if (lists.size < 2 || lists.size > CLASSES) return;
  const text = file.text, start = node.getStart(), end = node.end;
  const names = new Map([...lists.keys()].map((key, index) => {
    let name = `${node.name.text}_tsrv${index}`;
    while (files.some(other => other.identifiers?.has(name))) name += '_';
    return [key, name];
  }));
  const written = classNames?.get(`${file.fileName}\0${node.name.text}`) ?? node.name.text;
  for (const name of names.values()) classNames?.set(`${file.fileName}\0${name}`, written);
  const angle = list => ({ start: list.pos - 1, end: text.indexOf('>', list.end) + 1, text: '' });
  const plan = extra => {
    const copies = [...lists].map(([key, types]) => {
      const edits = [angle(node.typeParameters), { start: node.name.getStart(), end: node.name.end, text: names.get(key) }, ...extra];
      references.forEach((list, index) => {
        for (const at of list) edits.push({ start: at.getStart(), end: at.end, text: `(${textOf(types[index], node)})` });
      });
      for (const use of uses.filter(inside)) {
        edits.push({ start: use.name.getStart(), end: use.name.end, text: names.get(use.own ? key : use.key) }, ...use.written ? [angle(use.written)] : []);
      }
      return applyEdits(text.slice(start, end), outermost(edits).map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).text;
    });
    return [{ file, start, end, text: copies.join('\n') }, ...uses.filter(use => !inside(use)).flatMap(use => [
      { file, start: use.name.getStart(), end: use.name.end, text: names.get(use.key) }, ...use.written ? [{ file, ...angle(use.written) }] : []])];
  };
  const id = `${file.fileName}\0${node.name.text}\0split`;
  if (optional.length) yield { id: id + '\0optional', tentative: true, edits: plan(optional) };
  yield { id, tentative: true, edits: plan([]) };
}

// Methods with a type parameter standing for literal strings at every call: one copy per list.
function* methodPlans(context) {
  const { checker, files, entry, closed, textOf } = context;
  const items = new Map();
  for (const file of files) {
    walk(file, node => {
      if (!ts.isMethodDeclaration(node) || !node.body || !node.typeParameters?.length || !(ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))
          || node.questionToken || ts.getDecorators(node)?.length || !ts.isClassDeclaration(node.parent) || node.parent.typeParameters?.length
          || isExported(node.parent) && file === entry) return;
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol?.declarations?.length === 1) items.set(node, { node, file, symbol, uses: [], broken: false });
    });
  }
  if (!items.size) return;
  const byName = new Map();
  for (const item of items.values()) byName.set(item.node.name.text, [...byName.get(item.node.name.text) ?? [], item]);
  const instanceOf = item => checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(item.node.parent.name));
  const ancestors = type => (type.isClassOrInterface() ? checker.getBaseTypes(type) : []).flatMap(base => [base.symbol, ...ancestors(base)]);
  const breaks = named => { for (const item of named) item.broken = true; };
  for (const file of files) {
    walk(file, node => {
      // Code that sees the members an object has by name.
      if (ts.isIdentifier(node) && ['getOwnPropertyNames', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getPrototypeOf', 'ownKeys', 'prototype', '__proto__'].includes(node.text)) {
        breaks(items.values());
      }
      if (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression)) {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
        for (const item of items.values()) {
          if (checker.getPropertyOfType(type, item.node.name.text)?.declarations?.includes(item.node)) item.broken = true;
        }
      }
      const named = (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) && byName.get(node.text);
      if (!named) return;
      const parent = node.parent;
      if (ts.isStringLiteralLike(node)) {
        if (ts.isElementAccessExpression(parent) || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword
            || ts.isComputedPropertyName(parent)) breaks(named);
        return;
      }
      const member = parent.name === node && (ts.isClassElement(parent) || ts.isTypeElement(parent) || ts.isObjectLiteralElement(parent));
      if (member) {
        for (const item of named) {
          if (parent === item.node) continue;
          const holder = parent.parent;
          if (ts.isClassLike(holder)) {
            // Another method of the name in a class of the hierarchy, or one beside it.
            const other = checker.getTypeAtLocation(holder), own = instanceOf(item);
            if (holder === item.node.parent || ancestors(own).includes(other.symbol) || ancestors(other).includes(own.symbol)) item.broken = true;
          } else if (!ts.isObjectLiteralExpression(holder)) {
            // A type an instance may be used as.
            if (holder.typeParameters?.length || checker.isTypeAssignableTo(instanceOf(item), checker.getTypeAtLocation(holder))) item.broken = true;
          }
        }
        return;
      }
      if (ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node && ts.isObjectBindingPattern(parent.parent)) {
        breaks(named);
        return;
      }
      if (!ts.isPropertyAccessExpression(parent) || parent.name !== node) return;
      const symbol = checker.getSymbolAtLocation(node);
      // (A member of a value of type `any`.)
      if (!symbol?.declarations?.length) {
        breaks(named);
        return;
      }
      for (const item of named) {
        if (!symbol.declarations.includes(item.node)) continue;
        const call = parent.parent;
        const signature = symbol.declarations.length === 1 && ts.isCallExpression(call) && call.expression === parent
          && checker.getResolvedSignature(call);
        const types = signature && checker.getTypeArgumentsForResolvedSignature?.(signature);
        if (!types) item.broken = true;
        else item.uses.push({ at: call, name: node, file, types: [...types], written: call.typeArguments });
      }
    });
  }
  const fixed = fixedNames(checker);
  for (const { node, file, uses, broken } of items.values()) {
    if (broken || !uses.length) continue;
    const parameters = [...node.typeParameters];
    const own = parameters.map(parameter => checker.getTypeAtLocation(parameter));
    const lists = new Map();
    let open = false;
    for (const use of uses) {
      const types = use.types.slice(0, parameters.length);
      const inside = use.file === file && use.at.pos >= node.pos && use.at.end <= node.end;
      if (inside && types.length === own.length && types.every((type, index) => type === own[index])) { use.own = true; continue; }
      if (types.length !== parameters.length || !types.every(closed)) { open = true; break; }
      use.key = types.map(type => textOf(type, node)).join('\0');
      lists.set(use.key, types);
    }
    if (open || !lists.size || lists.size > COPIES
        || !parameters.some((_, index) => [...lists.values()].every(types => literals(types[index])))) continue;
    const text = file.text;
    const names = new Map([...lists.keys()].map((key, index) => {
      let name = `${node.name.text}_tsrv${index}`;
      while (files.some(other => other.identifiers?.has(name))) name += '_';
      return [key, name];
    }));
    const symbols = parameters.map(parameter => checker.getSymbolAtLocation(parameter.name));
    const start = node.getStart(), end = node.end;
    const copies = [...lists].map(([key, types]) => {
      const edits = [{ start: node.typeParameters.pos - 1, end: text.indexOf('>', node.typeParameters.end) + 1, text: '' },
        { start: node.name.getStart(), end: node.name.end, text: names.get(key) }];
      walk(node, child => {
        // (The compiled copy starts by testing its key where the program claims keys.)
        const key = ts.isElementAccessExpression(child) && strip(child.argumentExpression);
        const parameter = key && fixed(key) ? checker.getSymbolAtLocation(key).valueDeclaration : undefined;
        const given = parameter?.parent === node && !parameter.questionToken && !parameter.initializer ? own.indexOf(checker.getTypeAtLocation(parameter.name)) : -1;
        const value = given >= 0 && literals(types[given]);
        if (value && value.length === 1) edits.push(memberEdit(child, value[0]));
        const index = ts.isTypeReferenceNode(child) && ts.isIdentifier(child.typeName) ? symbols.indexOf(checker.getSymbolAtLocation(child.typeName)) : -1;
        if (index >= 0) {
          const values = literals(types[index]);
          edits.push({ start: child.getStart(), end: child.end, text: `(${values ? named(values) : textOf(types[index], node)})` });
        }
      });
      for (const use of uses) {
        if (use.file !== file || use.at.pos < node.pos || use.at.end > node.end) continue;
        edits.push({ start: use.name.getStart(), end: use.name.end, text: names.get(use.own ? key : use.key) }, ...unwritten(use, text));
      }
      return applyEdits(text.slice(start, end), outermost(edits).map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).text;
    });
    yield { id: `${file.fileName}\0${node.parent.name?.text}.${node.name.text}`, edits: [{ file, start, end, text: copies.join('\n  ') },
      ...uses.filter(use => use.file !== file || use.at.pos < node.pos || use.at.end > node.end).flatMap(use => [
        { file: use.file, start: use.name.getStart(), end: use.name.end, text: names.get(use.key) },
        ...unwritten(use, use.file.text).map(edit => ({ file: use.file, ...edit }))])] };
  }
}
const unwritten = (use, text) => use.written ? [{ start: use.written.pos - 1, end: text.indexOf('>', use.written.end) + 1, text: '' }] : [];

// Whether a name is a constant, or a parameter nothing assigns.
function fixedNames(checker) {
  const assigned = new Map();
  return node => {
    const symbol = ts.isIdentifier(node) && checker.getSymbolAtLocation(node);
    let declaration = symbol && symbol.valueDeclaration;
    while (declaration && ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
    if (!declaration) return false;
    if (ts.isVariableDeclaration(declaration)) return Boolean(declaration.parent.flags & ts.NodeFlags.Const);
    if (!ts.isParameter(declaration)) return false;
    if (!assigned.has(symbol)) {
      let found = false;
      walk(declaration.parent, child => {
        if (!ts.isIdentifier(child) || checker.getSymbolAtLocation(child) !== symbol || child.parent === declaration) return;
        let at = child;
        while (ts.isParenthesizedExpression(at.parent) || ts.isArrayLiteralExpression(at.parent) || ts.isObjectLiteralExpression(at.parent)
          || ts.isPropertyAssignment(at.parent) || ts.isShorthandPropertyAssignment(at.parent) || ts.isSpreadElement(at.parent)) at = at.parent;
        const parent = at.parent;
        if (ts.isBinaryExpression(parent) && parent.left === at && ts.isAssignmentOperator(parent.operatorToken.kind)
            || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
            || (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === at) found = true;
      });
      assigned.set(symbol, found);
    }
    return !assigned.get(symbol);
  };
}

// `o[k]` where `k` is known to be `name`: the edit writing `o.name`.
function memberEdit(node, name) {
  const start = node.expression.end;
  const dot = node.questionDotToken ? '?.' : '';
  return { start, end: node.end, text: /^[A-Za-z_$][\w$]*$/u.test(name) ? (dot || '.') + name : `${dot}[${quoted(name)}]` };
}

// Code reading a member by a key that names several members of different types, or calling a
// function with a type parameter for such a key: a branch per name, in each of which the key has
// one. The key is a constant or a parameter nothing assigns, so testing it runs no code.
function* casePlans({ checker, files }) {
  const fixed = fixedNames(checker);
  let claimed;
  const keysOf = node => {
    const key = strip(node);
    if (!ts.isIdentifier(key)) return undefined;
    const names = literals(checker.getTypeAtLocation(key));
    return names?.length > 1 && names.length <= COPIES && fixed(key) ? { key, names } : undefined;
  };
  // The key by which a node reads members of different types.
  const splits = node => {
    if (ts.isElementAccessExpression(node)) {
      const found = keysOf(node.argumentExpression);
      if (!found) return undefined;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
      const members = found.names.map(name => checker.getPropertyOfType(type, name)).map(member => member && checker.getNonNullableType(checker.getTypeOfSymbol(member)));
      return members.every(Boolean) && new Set(members).size > 1 && members.some(member => member.flags & ts.TypeFlags.Object) ? found : undefined;
    }
    if (!ts.isCallExpression(node)) return undefined;
    const signature = checker.getResolvedSignature(node);
    const declaration = signature?.declaration;
    if (!declaration?.typeParameters?.length || !declaration.parameters) return undefined;
    const types = checker.getTypeArgumentsForResolvedSignature?.(signature) ?? [];
    for (const [index, parameter] of declaration.typeParameters.entries()) {
      if (!types[index] || !(literals(types[index])?.length > 1)) continue;
      const symbol = checker.getSymbolAtLocation(parameter.name);
      const isKey = type => type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && checker.getSymbolAtLocation(type.typeName) === symbol;
      let indexed = false;
      walk(declaration, child => { if (ts.isIndexedAccessTypeNode(child) && isKey(child.indexType)) indexed = true; });
      const at = declaration.parameters.findIndex(item => isKey(item.type));
      const found = indexed && at >= 0 && node.arguments[at] && keysOf(node.arguments[at]);
      if (found) return found;
    }
    return undefined;
  };
  // Whether what an expression gives has one type whichever member it reads.
  const settled = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return !type.isUnionOrIntersection() || Boolean(type.flags & ts.TypeFlags.Boolean);
  };
  for (const file of files) {
    const found = [];
    walk(file, node => {
      const split = splits(node);
      if (!split) return;
      let at = node;
      const declaration = checker.getSymbolAtLocation(split.key).valueDeclaration;
      for (;;) {
        const parent = at.parent;
        const receiver = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)
          || ts.isNonNullExpression(parent) || ts.isParenthesizedExpression(parent)) && parent.expression === at;
        const target = ts.isBinaryExpression(parent) && parent.left === at && ts.isAssignmentOperator(parent.operatorToken.kind)
          || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent) || ts.isDeleteExpression(parent);
        const called = ts.isPropertyAccessExpression(at) && ts.isCallExpression(parent) && parent.expression === at;
        if (at !== node && !called && !target && !ts.isPropertyAccessExpression(at) && settled(at)) break;
        if (at === node && ts.isCallExpression(node) && settled(at)) break;
        // (Not past the key's own declaration, nor out of a function or a statement.)
        if (!(receiver || target || ts.isExpression(parent) || ts.isTemplateSpan(parent) || ts.isSpreadElement(parent) || ts.isPropertyAssignment(parent))
            || ts.isFunctionLike(parent) || declaration.pos >= parent.pos && declaration.end <= parent.end) break;
        at = parent;
      }
      while (!ts.isExpression(at) || ts.isSpreadElement(at)) at = ts.isTemplateSpan(at) ? at.expression : at.expression ?? at.initializer;
      found.push({ at, ...split });
    });
    for (const { at, key, names } of found) {
      const statement = ts.isExpressionStatement(at.parent) ? at.parent : undefined;
      const node = statement ?? at;
      const text = node.getText();
      if (text.length * names.length > TEXT) continue;
      const tests = names.slice(0, -1).map(name => `${key.text} === ${quoted(name)}`);
      // In each branch the key's member is written by its name. (In the last only where every key is
      // one of its type's: elsewhere the compiled read tests it.)
      claimed ??= claimsKeys(files, checker);
      const symbol = checker.getSymbolAtLocation(key), start = node.getStart();
      const reads = [];
      walk(node, child => {
        if (ts.isElementAccessExpression(child) && ts.isIdentifier(strip(child.argumentExpression)) && checker.getSymbolAtLocation(strip(child.argumentExpression)) === symbol) reads.push(child);
      });
      const branch = index => index === names.length - 1 && claimed ? text : applyEdits(text, reads.map(read => memberEdit(read, names[index]))
        .map(edit => ({ ...edit, start: edit.start - start, end: edit.end - start }))).text;
      const written = statement ? `{ ${tests.map((test, index) => `if (${test}) { ${branch(index)} } else `).join('')}{ ${branch(names.length - 1)} } }`
        : `(${tests.map((test, index) => `${test} ? ${branch(index)} : `).join('')}${branch(names.length - 1)})`;
      yield { id: `${file.fileName}\0case ${node.getStart()} ${text}`, edits: [{ file, start: node.getStart(), end: node.end, text: written }] };
    }
  }
}

// `{ [K in keyof M]?: ((...args: M[K]) => void)[] }` of known names: its members written out, whose
// rest parameters are then those of one tuple each.
function* mappedPlans({ checker, files, closed }) {
  for (const file of files) {
    const plans = [];
    walk(file, node => {
      if (!ts.isMappedTypeNode(node) || !node.type || node.nameType) return;
      const symbol = checker.getSymbolAtLocation(node.typeParameter.name);
      const constraint = checker.getTypeFromTypeNode(node.typeParameter.constraint);
      const names = closed(constraint) && literals(constraint);
      if (!names || names.length > COPIES) return;
      const uses = [];
      let rest = false;
      walk(node.type, child => {
        if (ts.isTypeReferenceNode(child) && ts.isIdentifier(child.typeName) && checker.getSymbolAtLocation(child.typeName) === symbol) uses.push(child);
        if (ts.isParameter(child) && child.dotDotDotToken && child.type) {
          walk(child.type, part => { if (ts.isTypeReferenceNode(part) && checker.getSymbolAtLocation(part.typeName) === symbol) rest = true; });
        }
      });
      // (A type parameter other than its own would be open where the members are written.)
      const type = checker.getTypeFromTypeNode(node);
      if (!rest || !checker.getPropertiesOfType(type).every(member => closed(checker.getTypeOfSymbol(member)))) return;
      const start = node.type.getStart();
      const members = names.map(name => {
        const member = checker.getPropertyOfType(type, name);
        const text = applyEdits(node.type.getText(), uses.map(use => ({ start: use.getStart() - start, end: use.end - start, text: `(${quoted(name)})` }))).text;
        return `${quoted(name)}${member.flags & ts.SymbolFlags.Optional ? '?' : ''}: ${text}`;
      });
      plans.push({ id: `${file.fileName}\0mapped ${node.getText()}`, edits: [{ file, start: node.getStart(), end: node.end, text: `{ ${members.join('; ')} }` }] });
    });
    yield* plans;
  }
}

// Rest parameters of a fixed tuple type, in function types and functions: its elements as
// parameters. Refused where a function with one is used as a function of more parameters, which
// could pass it more arguments than the tuple has, or a function's `length` is read.
function* tuplePlans({ checker, files, closed, textOf }) {
  const tupleOf = node => {
    const rest = node.parameters?.at(-1);
    if (!rest?.dotDotDotToken || !ts.isIdentifier(rest.name)) return undefined;
    const type = checker.getTypeAtLocation(rest.name);
    if (!checker.isTupleType(type) || !closed(type) || type.target.elementFlags.some(flag => flag & ts.ElementFlags.Variable)) return undefined;
    const items = checker.getTypeArguments(type);
    return { rest, type, items: items.map((item, index) => ({ type: item, optional: Boolean(type.target.elementFlags[index] & ts.ElementFlags.Optional),
      label: type.target.labeledElementDeclarations?.[index]?.name.getText() })) };
  };
  const edits = [];
  let widened = false;
  for (const file of files) {
    walk(file, node => {
      if (ts.isExpression(node) && !widened) {
        // (What a tuple's function is used as.)
        const given = checker.getTypeAtLocation(node).getCallSignatures?.() ?? [];
        const target = given.length === 1 && restCount(given[0], checker) !== undefined ? checker.getContextualType(node) : undefined;
        for (const signature of target ? checker.getNonNullableType(target).getCallSignatures() : []) {
          if (signature.parameters.length && parameterCount(signature, checker) > restCount(given[0], checker)) widened = true;
        }
      }
      // (A function's `length` leaves its rest parameter out.)
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'length'
          && checker.getNonNullableType(checker.getTypeAtLocation(node.expression)).getCallSignatures().length) widened = true;
      if (!ts.isFunctionLike(node)) return;
      const found = tupleOf(node);
      if (!found) return;
      const { rest, items } = found;
      const used = new Set([...node.parameters].filter(parameter => parameter !== rest).map(parameter => parameter.name.getText()));
      const names = items.map(({ label }, index) => {
        let name = label && !node.body ? label : `${rest.name.text}_${index}`;
        while (used.has(name) || node.body && file.identifiers?.has(name)) name += '_';
        used.add(name);
        return name;
      });
      const typed = Boolean(rest.type);
      const parameters = items.map(({ type, optional }, index) => names[index] + (optional && typed ? '?' : '')
        + (typed ? `: ${textOf(type, node)}` : ''));
      const list = [];
      if (node.body) {
        const symbol = checker.getSymbolAtLocation(rest.name);
        const spreads = [];
        let other = false;
        walk(node.body, child => {
          if (!ts.isIdentifier(child) || checker.getSymbolAtLocation(child) !== symbol && !(ts.isShorthandPropertyAssignment(child.parent))) return;
          if (ts.isShorthandPropertyAssignment(child.parent) && checker.getShorthandAssignmentValueSymbol(child.parent) !== symbol) return;
          const at = child.parent;
          const read = (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) && at.expression === child && !isWritten(at) ? at : undefined;
          if (ts.isSpreadElement(at) && ts.isCallExpression(at.parent)) spreads.push(at);
          // `args.length` and `args[0]`.
          else if (read && !items.some(item => item.optional) && (read.name?.text === 'length'
            || read.argumentExpression && ts.isNumericLiteral(read.argumentExpression) && names[read.argumentExpression.text])) {
            list.push({ start: read.getStart(), end: read.end, text: read.name ? String(names.length) : names[read.argumentExpression.text] });
          } else other = true;
        });
        if (other) {
          if (items.some(item => item.optional)) return;
          list.length = 0;
          const local = `const ${rest.name.text}: [${items.map(item => textOf(item.type, node)).join(', ')}] = [${names.join(', ')}];`;
          if (ts.isBlock(node.body)) list.push({ start: node.body.getStart() + 1, end: node.body.getStart() + 1, text: ` ${local}` });
          else list.push({ start: node.body.getStart(), end: node.body.getStart(), text: `{ ${local} return ` },
            { start: node.body.end, end: node.body.end, text: '; }' });
        } else {
          for (const spread of spreads) {
            const call = spread.parent, index = call.arguments.indexOf(spread);
            if (names.length) list.push({ start: spread.getStart(), end: spread.end, text: names.join(', ') });
            // (No arguments: the comma beside it goes too.)
            else list.push(index > 0 ? { start: call.arguments[index - 1].end, end: spread.end, text: '' }
              : { start: spread.getStart(), end: call.arguments[1]?.getStart() ?? spread.end, text: '' });
          }
        }
      }
      const before = node.parameters.at(-2);
      list.push(parameters.length || !before ? { start: rest.getStart(), end: rest.end, text: parameters.join(', ') }
        : { start: before.end, end: rest.end, text: '' });
      edits.push(...list.map(edit => ({ file, ...edit })));
    });
  }
  // (All at once: the types of functions in one place and another must agree. Those within a
  // rewritten one wait for the next round.)
  if (!edits.length || widened) return;
  const chosen = outermost(edits);
  yield { id: `tuples ${chosen.map(edit => edit.text).join('|')}`, edits: chosen };
}
const isWritten = node => ts.isBinaryExpression(node.parent) && node.parent.left === node && ts.isAssignmentOperator(node.parent.operatorToken.kind)
  || ts.isPrefixUnaryExpression(node.parent) || ts.isPostfixUnaryExpression(node.parent) || ts.isDeleteExpression(node.parent)
  || ts.isCallExpression(node.parent) && node.parent.expression === node;
// The number of elements of the tuple a signature's rest parameter has, with those before it.
function restCount(signature, checker) {
  const last = signature.parameters.at(-1);
  const declaration = last?.valueDeclaration;
  if (!declaration || !ts.isParameter(declaration) || !declaration.dotDotDotToken) return undefined;
  const type = checker.getTypeOfSymbol(last);
  return checker.isTupleType(type) ? signature.parameters.length - 1 + type.target.elementFlags.length : undefined;
}
function parameterCount(signature, checker) {
  const last = signature.parameters.at(-1)?.valueDeclaration;
  if (last && ts.isParameter(last) && last.dotDotDotToken) return restCount(signature, checker) ?? Infinity;
  return signature.parameters.length;
}

// A constant that functions within its own initializer read (`const off = on(() => off())`): they
// read it from an object given the value once it is there, and throw as JavaScript does before.
function* selfReads({ checker, files, closed, textOf }) {
  for (const file of files) {
    const plans = [];
    walk(file, node => {
      if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const) || node.declarationList.flags & ts.NodeFlags.Using
          || node.declarationList.declarations.length !== 1 || !ts.isBlock(node.parent)) return;
      const [declaration] = node.declarationList.declarations;
      const { name, initializer } = declaration;
      if (!ts.isIdentifier(name) || !initializer || ts.isFunctionLike(strip(initializer))) return;
      const symbol = checker.getSymbolAtLocation(name);
      const type = checker.getTypeOfSymbol(symbol);
      const reads = [];
      let direct = false;
      walk(initializer, child => {
        if (ts.isTypeNode(child)) return false;
        if (!ts.isIdentifier(child) || checker.getSymbolAtLocation(child) !== symbol && !(ts.isShorthandPropertyAssignment(child.parent) && child.text === name.text)) return undefined;
        let at = child.parent;
        while (at !== initializer.parent && !ts.isFunctionLike(at)) at = at.parent;
        if (at === initializer.parent || ts.isShorthandPropertyAssignment(child.parent)) direct = true;
        reads.push(child);
        return undefined;
      });
      if (!reads.length || direct || !closed(type) || checker.getNonNullableType(type) !== type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Void)) return;
      const fresh = base => {
        while (file.identifiers?.has(base)) base += '_';
        return base;
      };
      const held = fresh(`${name.text}_held`), early = fresh(`${name.text}_early`);
      const text = declaration.type ? declaration.type.getText() : textOf(type, node);
      plans.push({ id: `${file.fileName}\0self ${name.text} ${node.getStart()}`, edits: [
        { file, start: node.getStart(), end: node.getStart(), text: `const ${held}: { value?: ${text} } = {}; ` },
        ...reads.map(read => ({ file, start: read.getStart(), end: read.end, text: `(${held}.value ?? ${early}())` })),
        { file, start: node.end, end: node.end, text: ` ${held}.value = ${name.text};` },
        { file, start: file.end, end: file.end, text: `\nfunction ${early}(): never { throw new ReferenceError("Cannot access '${name.text}' before initialization"); }\n` }] });
    });
    yield* plans;
  }
}

// The lists of a function's calls in which an argument has more keys than the list names:
// TypeScript infers `N` of `f<N extends string>(g: Record<N, X>, from: N)` from `from` alone, and
// `f(g, 'a')` passes a `g` that has other keys, which `f` may come upon. Those are given all of
// the argument's: a map from the call to the texts of the types that change, or undefined.
export function widerKeys(calls, holder, checker) {
  const parameters = holder.typeParameters.map(parameter => checker.getTypeAtLocation(parameter));
  // The keys arguments give for each type parameter.
  const collect = (declared, given, add, depth = 0) => {
    if (!declared || !given || depth > 4) return;
    given = checker.getNonNullableType(given);
    const args = type => type.aliasSymbol ? type.aliasTypeArguments : type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : undefined;
    const same = declared.aliasSymbol ? declared.aliasSymbol === given.aliasSymbol : declared.target && declared.target === given.target;
    for (const [index, part] of (args(declared) ?? []).entries()) {
      const at = parameters.indexOf(part);
      const other = same ? args(given)?.[index] : undefined;
      if (at >= 0 && other) add(at, literals(other));
      // (`Record<N, X>` given an object type of another name.)
      else if (at >= 0 && declared.aliasSymbol?.name === 'Record' && index === 0) add(at, checker.getPropertiesOfType(given).map(property => property.name));
      else if (at < 0 && other) collect(part, other, add, depth + 1);
    }
  };
  const wide = new Map();
  for (const call of calls) {
    if (!ts.isCallExpression(call)) continue;
    const signature = checker.getResolvedSignature(call);
    const types = signature && checker.getTypeArgumentsForResolvedSignature?.(signature);
    if (!types) continue;
    const found = new Map();
    holder.parameters.forEach((parameter, index) => {
      if (parameter.dotDotDotToken || !call.arguments[index] || ts.isSpreadElement(call.arguments[index])) return;
      collect(checker.getTypeAtLocation(parameter), checker.getTypeAtLocation(call.arguments[index]), (at, names) => {
        if (names) found.set(at, new Set([...found.get(at) ?? [], ...names]));
      });
    });
    const texts = [];
    for (const [at, names] of found) {
      const inferred = literals(types[at]);
      if (inferred && [...names].some(name => !inferred.includes(name))) texts[at] = named([...new Set([...inferred, ...names])].sort());
    }
    if (texts.length) wide.set(call, texts);
  }
  return wide.size ? wide : undefined;
}
