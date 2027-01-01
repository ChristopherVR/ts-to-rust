// Where a gap can appear in the types of a program (see src/gap-arrays.mjs).
//
// While src/gap-arrays.mjs rewrites a program, the element type of an array that may have gaps is
// written `T | __TsrGap`, where `__TsrGap` is `void`: TypeScript then tells it from an element type
// the program itself lets be `undefined`, and still narrows it with `=== undefined`, `??` and `?.`.
// This module compares the types two sides of an assignment have (`missing`), and writes the gap
// into the declaration, or the new array, that gives a place its type (`Widener`).
import ts from 'typescript';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
export const GAP = '__TsrGap';

// The program cannot be written with gaps: it stays refused.
export class GapProblem extends Error {}
export const stop = (node, reason) => {
  const file = node?.getSourceFile?.();
  const at = file ? `${file.fileName}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ` : '';
  throw new GapProblem(at + reason + (node?.getText ? ` (${node.getText().slice(0, 80)})` : ''));
};

// The name of the element type of an array, whether it admits `undefined` or not.
export const elementName = (checker, type) => parts(type).filter(part => !(part.flags & (F.Undefined | F.Void)))
  .map(part => checker.typeToString(part, undefined, ts.TypeFormatFlags.NoTruncation)).sort().join(' | ');

export const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
};
export const outermost = node => {
  while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent))) node = node.parent;
  return node;
};
export const parts = type => type.isUnion() ? type.types : [type];
// A value that may be a gap read out of an array (`T | void`).
export const hasGap = type => type.isUnion() && type.types.some(part => part.flags & F.Void);
const EMPTY = F.Undefined | F.Null | F.Void;

// `a | b` at the top level of a printed type.
export function splitUnion(text) {
  const found = [];
  let depth = 0;
  let from = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{<'.includes(c)) depth++;
    else if (')]}'.includes(c) || c === '>' && text[i - 1] !== '=') depth--;
    else if (depth === 0 && c === '|' && text[i - 1] === ' ') {
      found.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  found.push(text.slice(from).trim());
  return found.filter(Boolean);
}

export function createTypes(checker, isLibrary) {
  const isArray = type => checker.isArrayType(type);
  const elementOf = type => isArray(type) ? checker.getTypeArguments(type)[0] : undefined;
  const isReference = type => Boolean(type.flags & F.Object && type.objectFlags & ts.ObjectFlags.Reference);
  const isLibraryType = type => Boolean(type.symbol?.declarations?.length && type.symbol.declarations.every(d => isLibrary(d.getSourceFile())));
  const members = type => parts(type).filter(part => !(part.flags & EMPTY));

  // The gapped array type an expression's type is (its elements may be gaps), or undefined.
  const gapped = type => members(type).map(elementOf).find(element => element && hasGap(element));

  // Whether a type holds an array that may have gaps, at any depth.
  const held = new Map();
  function holdsGaps(type) {
    if (held.has(type)) return held.get(type);
    held.set(type, false);
    const found = members(type).some(part => {
      if (!(part.flags & F.Object)) return false;
      const element = elementOf(part);
      if (element) return hasGap(element) || holdsGaps(element);
      if (isReference(part) && checker.getTypeArguments(part).some(holdsGaps)) return true;
      if (isLibraryType(part)) return false;
      return part.getProperties().some(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) && holdsGaps(checker.getTypeOfSymbol(property)))
        || checker.getIndexInfosOfType(part).some(info => holdsGaps(info.type));
    });
    held.set(type, found);
    return found;
  }

  // The types a type holds: its type arguments, properties and indexed values.
  function inner(part) {
    if (!(part.flags & F.Object)) return [];
    if (isReference(part) && checker.getTypeArguments(part).length) return [...checker.getTypeArguments(part), ...isLibraryType(part) ? [] : fields(part)];
    return isLibraryType(part) ? [] : fields(part);
  }
  const fields = part => [...part.getProperties().filter(property => !(property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))).map(property => checker.getTypeOfSymbol(property)),
    ...checker.getIndexInfosOfType(part).map(info => info.type)];

  // The places where `have` admits a gap and `lack` does not: each a path of steps (`0` the element
  // of an array or the first type argument, `index` the value of a dictionary, `{ tuple }`) from
  // the declaration `base` of a property on the way, or from the root where there is none.
  function missing(have, lack) {
    const found = [];
    const seen = new Set();
    (function walk(have, lack, base, path) {
      if (have === lack || !hasGap(have) && !holdsGaps(have)) return;
      const key = have.id + ':' + lack.id;
      if (seen.has(key)) return;
      seen.add(key);
      if (lack.flags & (F.Any | F.Unknown | F.NonPrimitive)) {
        if (holdsGaps(have) || path.length) found.push({ base, path, dynamic: true });
        return;
      }
      if (hasGap(have) && !hasGap(lack) && !(lack.flags & F.Void)
          && !(lack.flags & F.TypeParameter && !path.length)) {
        found.push({ base, path, optional: parts(lack).some(part => part.flags & F.Undefined) });
      }
      for (const from of members(have)) {
        if (!(from.flags & F.Object)) continue;
        const element = elementOf(from);
        for (const to of members(lack)) {
          if (!(to.flags & F.Object)) continue;
          if (checker.isTupleType(from) && checker.isTupleType(to)) {
            const [left, right] = [checker.getTypeArguments(from), checker.getTypeArguments(to)];
            left.forEach((part, i) => right[i] && walk(part, right[i], base, [...path, { tuple: i }]));
          } else if (element && elementOf(to)) walk(element, elementOf(to), base, [...path, 0]);
          else if (isReference(from) && isReference(to) && (from.target === to.target || isLibraryType(from) && isLibraryType(to))) {
            const [left, right] = [checker.getTypeArguments(from), checker.getTypeArguments(to)];
            left.forEach((part, i) => right[i] && walk(part, right[i], base, [...path, i]));
          } else if (!element && !elementOf(to) && !isLibraryType(from)) {
            for (const property of to.getProperties()) {
              const other = from.getProperty(property.name);
              if (!other || property.flags & ts.SymbolFlags.Method) continue;
              // (`{ ...table, rows: made }`: declared by the type spread, which may have the gap, and here.)
              const written = item => item.type?.getText().includes(GAP);
              const declaration = property.declarations?.length > 1 && property.declarations.some(written) && property.declarations.find(item => !written(item))
                || (property.valueDeclaration ?? property.declarations?.[0]);
              if (!declaration) continue;
              walk(checker.getTypeOfSymbol(other), checker.getTypeOfSymbol(property), declaration, []);
            }
            for (const info of checker.getIndexInfosOfType(to)) {
              const other = checker.getIndexInfosOfType(from).find(item => item.keyType === info.keyType);
              if (other) walk(other.type, info.type, base, [...path, 'index']);
            }
          }
        }
      }
    })(have, lack, undefined, []);
    return found;
  }

  // The text of a type as a declaration at `at` can write it, without the gap of its own.
  function text(type, at, withGap = false) {
    const printed = checker.typeToString(type, at, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
    if (/import\(|\.\.\.|typeof |\bany\b|unique symbol/u.test(printed)) stop(at, `the type ${printed} cannot be written here`);
    const written = splitUnion(printed.replace(/(?<!=> )(?<!: )\bvoid\b/gu, GAP));
    const own = written.filter(part => withGap || part !== GAP).map(part => /=>|^readonly |\? /u.test(part) ? `(${part})` : part);
    // (The order TypeScript lists members in depends on what it saw first.)
    return own.length > 1 ? own.sort().join(' | ') : own[0];
  }
  // The type with the gap in place of `undefined`. (An alias of a union with `undefined` is written
  // out: its name would bring the `undefined` back.)
  function withGap(type, at) {
    return parts(type).some(part => part.flags & F.Undefined) ? `${dense(type, at)} | ${GAP}` : `${text(type, at, true)} | ${GAP}`;
  }
  // The type without `undefined` or the gap.
  function dense(type, at) {
    if (!parts(type).some(part => part.flags & F.Undefined)) return text(type, at);
    const own = parts(type).filter(part => !(part.flags & (F.Undefined | F.Void)));
    // (`boolean` is `false | true` here.)
    const both = own.filter(part => part.flags & F.BooleanLiteral).length === 2;
    const names = own.filter(part => !(both && part.flags & F.BooleanLiteral)).map(part => text(part, at));
    return [...new Set(both ? [...names, 'boolean'] : names)].sort().join(' | ');
  }
  // The type with a gap added at a path.
  function textAt(type, path, at) {
    if (!path.length) return withGap(type, at);
    const [step, ...rest] = path;
    const empty = parts(type).filter(part => part.flags & EMPTY);
    const [inner, more] = members(type);
    if (!inner || more) stop(at, 'a union of arrays may have gaps');
    const suffix = empty.map(part => ' | ' + (part.flags & F.Null ? 'null' : part.flags & F.Void ? GAP : 'undefined')).join('');
    const element = elementOf(inner);
    if (element && step === 0) {
      const readonly = inner.target?.symbol?.name === 'ReadonlyArray' || inner.symbol?.name === 'ReadonlyArray';
      const written = `${readonly ? 'readonly ' : ''}(${textAt(element, rest, at)})[]`;
      return suffix ? `(${written})${suffix}` : written;
    }
    if (typeof step === 'number' && isReference(inner) && isLibraryType(inner)) {
      const args = checker.getTypeArguments(inner);
      return `${inner.symbol.name}<${args.map((arg, i) => i === step ? textAt(arg, rest, at) : text(arg, at, true)).join(', ')}>${suffix}`;
    }
    if (step === 'index') {
      const [info] = checker.getIndexInfosOfType(inner);
      if (info && !inner.getProperties().length) return `Record<${text(info.keyType, at)}, ${textAt(info.type, rest, at)}>${suffix}`;
    }
    return stop(at, 'a type that may have gaps cannot be written here');
  }
  return { isArray, elementOf, gapped, holdsGaps, inner, missing, text, textAt, withGap, dense, members, isLibraryType };
}

// Writes the gap into the source: `changes` receives `{ start, end, edits, file }`.
export function createWidener({ checker, types, isLibrary, change, copy }) {
  const symbolOf = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const libraryName = (node, name) => ts.isIdentifier(node) && (!name || node.text === name)
    && Boolean(symbolOf(node)?.declarations?.some(d => isLibrary(d.getSourceFile())));
  const insert = (node, before, after) => change(node, [
    { start: node.getStart(), end: node.getStart(), text: before }, { start: node.end, end: node.end, text: after }]);
  const isFunction = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isGetAccessorDeclaration(node) || ts.isFunctionTypeNode(node)
    || ts.isCallSignatureDeclaration(node);

  // The declaration a type name refers to, where it takes no type arguments.
  function named(node) {
    const name = ts.isTypeReferenceNode(node) ? node.typeName : undefined;
    const symbol = name && symbolOf(name);
    const declaration = symbol?.declarations?.[0];
    if (!declaration || isLibrary(declaration.getSourceFile()) || declaration.getSourceFile().isDeclarationFile) return undefined;
    return declaration;
  }

  // Adds the gap at `path` of a written type.
  function node(type, path) {
    if (ts.isParenthesizedTypeNode(type) || ts.isTypeOperatorNode(type) && type.operator === K.ReadonlyKeyword && path.length) return node(type.type, path);
    const target = path.length ? named(type) : undefined;
    if (target && ts.isTypeAliasDeclaration(target)) {
      if (target.typeParameters?.length) stop(type, 'a generic type alias of an array that may have gaps');
      return node(target.type, path);
    }
    if (!path.length) {
      if (type.getText().includes(GAP) && ts.isUnionTypeNode(type)) stop(type, 'the gap is written already');
      const wrap = ts.isFunctionTypeNode(type) || ts.isConditionalTypeNode(type) || ts.isInferTypeNode?.(type) || ts.isTypeOperatorNode(type);
      return insert(type, wrap ? '((' : '(', `${wrap ? ')' : ''} | ${GAP})`);
    }
    const [step, ...rest] = path;
    if (ts.isUnionTypeNode(type)) {
      const inner = type.types.filter(part => !(checker.getTypeFromTypeNode(part).flags & EMPTY));
      if (inner.length !== 1) stop(type, 'a union of arrays may have gaps');
      return node(inner[0], path);
    }
    // `Paragraph['runs']` is what the property declares, `Rows[number]` an element.
    if (ts.isIndexedAccessTypeNode(type)) {
      if (type.indexType.kind === K.NumberKeyword) return node(type.objectType, [0, ...path]);
      const key = ts.isLiteralTypeNode(type.indexType) && ts.isStringLiteral(type.indexType.literal) ? type.indexType.literal.text : undefined;
      const property = key !== undefined && checker.getTypeFromTypeNode(type.objectType).getProperty(key);
      if (property?.declarations?.length) return property.declarations.forEach(item => declaration(item, path));
    }
    if (step === 0 && ts.isArrayTypeNode(type)) return node(type.elementType, rest);
    if (step?.tuple !== undefined && ts.isTupleTypeNode(type)) {
      let item = type.elements[step.tuple];
      if (item && ts.isNamedTupleMember(item)) item = item.type;
      if (item && !ts.isRestTypeNode(item) && !ts.isOptionalTypeNode(item)) return node(item, rest);
    }
    if (ts.isTypeReferenceNode(type) && type.typeArguments?.length) {
      const name = type.typeName.getText();
      if (['Readonly', 'Partial', 'Required', 'NonNullable'].includes(name) && libraryName(type.typeName)) return node(type.typeArguments[0], path);
      if (step === 'index' && name === 'Record' && libraryName(type.typeName)) return node(type.typeArguments[1], rest);
      if (typeof step === 'number' && type.typeArguments[step]) return node(type.typeArguments[step], rest);
    }
    if (step === 'index') {
      const literal = ts.isTypeLiteralNode(type) ? type : target && ts.isInterfaceDeclaration(target) ? target : undefined;
      const signature = literal?.members.find(ts.isIndexSignatureDeclaration);
      if (signature) return node(signature.type, rest);
    }
    return stop(type, 'the type of an array that may have gaps cannot be written');
  }

  // Adds the gap to what a declaration declares.
  function declaration(decl, path) {
    if (isLibrary(decl.getSourceFile()) || decl.getSourceFile().isDeclarationFile) stop(decl, 'a declaration outside the program');
    if (ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl)) {
      if (decl.type) return node(decl.type, path);
      if (decl.initializer && ts.isIdentifier(decl.name) || decl.initializer && ts.isPrivateIdentifier(decl.name)) {
        const type = checker.getTypeOfSymbol(checker.getSymbolAtLocation(decl.name));
        const written = types.textAt(checker.getBaseTypeOfLiteralType(type), path, decl);
        return change(decl.name, [{ start: decl.name.end, end: decl.name.end, text: `: ${written}` }]);
      }
      if (ts.isVariableDeclaration(decl) && ts.isForOfStatement(decl.parent.parent)) return expression(decl.parent.parent.expression, [0, ...path]);
      if (ts.isParameter(decl) && ts.isIdentifier(decl.name)) {
        // The element parameter of an array method's callback.
        const callback = decl.parent;
        const call = outermost(callback).parent;
        if (ts.isCallExpression(call) && call.arguments[0] === outermost(callback) && ts.isPropertyAccessExpression(call.expression)
            && callback.parameters.indexOf(decl) === 0 && types.members(checker.getTypeAtLocation(call.expression.expression)).some(types.isArray)
            && !['reduce', 'reduceRight', 'sort'].includes(call.expression.name.text)) return expression(call.expression.expression, [0, ...path]);
        // A parameter that takes its type from a function type of the program, `visit: (rows: Row[]) => void`.
        const contextual = (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && checker.getContextualType(callback);
        const signatures = contextual ? checker.getSignaturesOfType(checker.getNonNullableType(contextual), ts.SignatureKind.Call) : [];
        const given = signatures.length === 1 && !signatures[0].declaration?.typeParameters
          ? signatures[0].parameters[callback.parameters.indexOf(decl)]?.valueDeclaration : undefined;
        if (given && given !== decl && ts.isParameter(given) && given.type && !given.dotDotDotToken) return declaration(given, path);
      }
      stop(decl, 'a declaration whose type is taken from elsewhere');
    }
    if (ts.isBindingElement(decl)) {
      if (decl.dotDotDotToken) stop(decl, 'a rest binding of an array that may have gaps');
      const pattern = decl.parent;
      if (ts.isObjectBindingPattern(pattern)) {
        const key = decl.propertyName ?? decl.name;
        const property = ts.isIdentifier(key) && checker.getTypeAtLocation(pattern).getProperty(key.text);
        if (property?.declarations?.length) return property.declarations.forEach(d => declaration(d, path));
      }
      const owner = pattern.parent;
      const index = pattern.elements.indexOf(decl);
      if (ts.isArrayBindingPattern(pattern) && ts.isVariableDeclaration(owner)) {
        const source = owner.initializer ?? (ts.isForOfStatement(owner.parent.parent) ? owner.parent.parent.expression : undefined);
        const call = source && strip(source);
        // `for (const [i, row] of rows.entries())`
        if (!owner.initializer && call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'entries'
            && index === 1) return expression(call.expression.expression, [0, ...path]);
        if (owner.initializer && types.members(checker.getTypeAtLocation(owner.initializer)).some(types.isArray)) return expression(owner.initializer, [0, ...path]);
      }
      stop(decl, 'a destructured array that may have gaps');
    }
    if (ts.isPropertyAssignment(decl)) return initializer(decl.initializer, path);
    if (ts.isShorthandPropertyAssignment(decl)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(decl);
      if (symbol?.valueDeclaration) return declaration(symbol.valueDeclaration, path);
    }
    if (ts.isIndexSignatureDeclaration(decl)) return node(decl.type, path);
    return stop(decl, 'a declaration of an array that may have gaps');
  }

  // The value of an object literal's property, whose type no declaration writes.
  function initializer(value, path) {
    const inner = strip(value);
    if (ts.isAsExpression(inner)) return node(inner.type, path);
    if (ts.isArrayLiteralExpression(inner) && path.length === 1 && path[0] === 0) {
      const contextual = checker.getContextualType(value);
      // `runs.length ? runs : [{ ...base, text }]`: the literal has a type of its own beside the other
      // arm's, whose objects are of the type of the place: written as that.
      const arm = outermost(value);
      const beside = ts.isConditionalExpression(arm.parent) && arm.parent.condition !== arm
        || ts.isBinaryExpression(arm.parent) && [K.QuestionQuestionToken, K.BarBarToken].includes(arm.parent.operatorToken.kind);
      const place = beside && contextual && types.members(contextual).map(types.elementOf).find(Boolean);
      const own = place && types.elementOf(checker.getTypeAtLocation(inner));
      if (own && !(own.flags & F.Never) && !parts(own).some(part => part.flags & F.Undefined) && own !== place && inner.elements.every(ts.isObjectLiteralExpression)
          && parts(place).every(part => part.flags & (F.Object | F.Void))) {
        return insert(value, '(', ` as (${types.withGap(place, value)})[])`);
      }
      return contextual && types.gapped(contextual) ? undefined : copy(value);
    }
    if (!path.length) return insert(value, '((', `) as ${types.textAt(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(value)), path, value)})`);
    return expression(value, path);
  }

  // What a function gives back.
  function result(fn, path) {
    if (fn.type) return node(fn.type, path);
    if (!fn.body || fn.asteriskToken) stop(fn, 'the result of a function that may have gaps');
    if (fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword)) path = path.slice(1);
    if (!ts.isBlock(fn.body)) return expression(fn.body, path);
    let any = false;
    (function visit(at) {
      if (ts.isReturnStatement(at) && at.expression) {
        any = true;
        expression(at.expression, path);
      }
      if (at === fn.body || !isFunction(at) && !ts.isClassLike(at)) ts.forEachChild(at, visit);
    })(fn.body);
    if (!any) stop(fn, 'the result of a function that may have gaps');
  }

  // Adds the gap to what gives an expression its type. A new array of defined elements is given
  // the wider element type where it is made, or copied into one (`copy`).
  function expression(value, path, have) {
    if (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value)) return expression(value.expression, path, have);
    if (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) {
      if (ts.isAsExpression(value) && ts.isConstTypeReference?.(value.type)) return expression(value.expression, path, have);
      return node(value.type, path);
    }
    const symbolDeclarations = symbol => {
      const list = symbol?.declarations ?? [];
      if (!list.length) stop(value, 'an array that may have gaps from outside the program');
      list.forEach(decl => declaration(decl, path));
    };
    if (ts.isIdentifier(value)) {
      if (value.text === 'undefined') return undefined;
      return symbolDeclarations(symbolOf(value));
    }
    if (ts.isPropertyAccessExpression(value)) return symbolDeclarations(symbolOf(value.name));
    if (ts.isElementAccessExpression(value)) {
      const type = checker.getNonNullableType(checker.getTypeAtLocation(value.expression));
      if (types.members(type).every(types.isArray)) return expression(value.expression, [0, ...path]);
      if (checker.isTupleType(type) && ts.isNumericLiteral(value.argumentExpression)) return expression(value.expression, [{ tuple: Number(value.argumentExpression.text) }, ...path]);
      if (checker.getIndexInfosOfType(type).length) return expression(value.expression, ['index', ...path]);
      return stop(value, 'an element that may have gaps');
    }
    if (ts.isConditionalExpression(value)) return [value.whenTrue, value.whenFalse].forEach(arm => expression(arm, path, have));
    if (ts.isBinaryExpression(value) && [K.QuestionQuestionToken, K.BarBarToken].includes(value.operatorToken.kind)) {
      return [value.left, value.right].forEach(arm => expression(arm, path, have));
    }
    // (`on && items()`: what it gives of the left is no array.)
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === K.AmpersandAmpersandToken) return expression(value.right, path, have);
    if (ts.isBinaryExpression(value) && (value.operatorToken.kind === K.EqualsToken
        || [K.QuestionQuestionEqualsToken, K.BarBarEqualsToken].includes(value.operatorToken.kind))) {
      return [value.left, value.right].forEach(arm => expression(arm, path, have ?? checker.getTypeAtLocation(value.left)));
    }
    if (ts.isAwaitExpression(value)) return expression(value.expression, [0, ...path]);
    if (value.kind === K.NullKeyword) return undefined;
    if (!path.length) return stop(value, 'a value that may be a gap');
    if (ts.isArrayLiteralExpression(value) && path[0] === 0) {
      if (path.length === 1 || !value.elements.length) return initializer(value, path.slice(0, 1));
      for (const element of value.elements) {
        if (ts.isSpreadElement(element)) expression(element.expression, path);
        else if (!ts.isOmittedExpression(element)) expression(element, path.slice(1));
      }
      return undefined;
    }
    if (ts.isNewExpression(value) && value.typeArguments?.length && typeof path[0] === 'number' && value.typeArguments[path[0]]) {
      return node(value.typeArguments[path[0]], path.slice(1));
    }
    if ((ts.isNewExpression(value) || ts.isCallExpression(value)) && libraryName(value.expression, 'Array') && path[0] === 0) {
      if (value.typeArguments?.length) return node(value.typeArguments[0], path.slice(1));
      const element = types.elementOf(checker.getTypeAtLocation(value));
      const target = have && types.members(have).map(types.elementOf).find(Boolean);
      if (path.length === 1 && element && (element.flags & F.Any) && target) {
        const written = types.text(target, value, true);
        return change(value.expression, [{ start: value.expression.end, end: value.expression.end, text: `<${written}>` }]);
      }
    }
    if (ts.isCallExpression(value)) {
      const callee = strip(value.expression);
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const receiver = method && callee.expression;
      const signature = checker.getResolvedSignature(value);
      const target = signature?.declaration;
      const library = target && isLibrary(target.getSourceFile());
      if (library && receiver) {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
        const array = types.members(type).some(types.isArray);
        const wide = path.length > 1;
        if (array && ['fill', 'reverse', 'sort', 'copyWithin'].includes(method)) return expression(receiver, path, have);
        if (array && ['at', 'find', 'findLast', 'pop', 'shift'].includes(method)) return expression(receiver, [0, ...path]);
        if (array && wide && ['slice', 'filter', 'concat', 'toSorted', 'toReversed', 'toSpliced', 'with', 'splice'].includes(method)) return expression(receiver, path);
        if (method === 'get' && ['Map', 'ReadonlyMap', 'WeakMap'].includes(type.symbol?.name)) return expression(receiver, [1, ...path]);
        const callback = wide && (method === 'map' && array ? value.arguments[0]
          : method === 'from' && libraryName(receiver, 'Array') ? value.arguments[1] : undefined);
        if (callback && isFunction(strip(callback))) return result(strip(callback), path.slice(1));
        if (wide && method === 'from' && libraryName(receiver, 'Array') && !value.arguments[1]) return expression(value.arguments[0], path);
      }
      if (target && !library && isFunction(target)) return result(target, path);
      // A new array of a library method.
      if (library && path.length === 1 && path[0] === 0) return copy(value);
    }
    return stop(value, 'an array that may have gaps');
  }
  return { node, declaration, expression, result, symbolOf, libraryName, isFunction, insert };
}
