// TypeScript enums, as the JavaScript TypeScript emits for them.
//
// A constant member (`Color.Red`, `Flags.All`) is its value wherever it is read; the program
// cannot change an enum's members. Where the enum itself is a value (`Color[n]`, `Object.keys`,
// passed to a function) it is the object TypeScript builds: each member by name, and for a
// numeric member its name by number (`Color[0] === 'Red'`), in JavaScript's property order.
// The object is module data: a dictionary of numbers, strings or both.
//
// Members whose value TypeScript cannot compute (`Size = 'ab'.length`) are computed when the
// modules load, at compile time (src/const-eval.mjs), like the other module data. A `const enum`
// has no object; a `declare enum` has none either, and Node.js throws a ReferenceError where one
// is read.
import ts from 'typescript';

const K = ts.SyntaxKind;

const has = (node, kind) => Boolean(node.modifiers?.some(modifier => modifier.kind === kind));

// Declared without code (`declare enum`, or in a declaration file or `declare` block).
export function isAmbientEnum(declaration) {
  if (declaration.getSourceFile().isDeclarationFile) return true;
  for (let node = declaration; node && !ts.isSourceFile(node); node = node.parent) {
    if (has(node, K.DeclareKeyword)) return true;
  }
  return false;
}

const inPackage = declaration => declaration.getSourceFile().isDeclarationFile
  && /[\\/]node_modules[\\/]/u.test(declaration.getSourceFile().fileName);

export const isEnumSymbol = symbol => Boolean(symbol && symbol.flags & ts.SymbolFlags.Enum);

export const isConstEnum = declaration => has(declaration, K.ConstKeyword);

// The declarations of an enum (merged declarations share one object), in source order.
export function enumDeclarations(symbol) {
  return (symbol.declarations ?? []).filter(ts.isEnumDeclaration).sort((a, b) => a.pos - b.pos);
}

// The type of one member or of a whole computed enum: a number or a string.
export function enumLiteralType(type) {
  const F = ts.TypeFlags;
  if (!(type.flags & F.EnumLike) || type.flags & F.Union) return undefined;
  return type.flags & F.StringLike ? 'text' : 'f64';
}

// Statements that run no code of their own: an enum's merged declarations may have only these
// between them, so no code can see the object half built.
function inert(statement) {
  return ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
    || ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isEnumDeclaration(statement)
    || ts.isEmptyStatement(statement) || has(statement, K.DeclareKeyword);
}

export function createEnums({ checker, fail, evaluate }) {
  const infos = new Map();

  // The symbol an expression names, through imports.
  const symbolOf = node => {
    let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  };

  // The enum an expression names as an object (`Color`, `lib.Color`), or undefined.
  function objectOf(node) {
    node = ts.skipParentheses(node);
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    const symbol = symbolOf(node);
    return isEnumSymbol(symbol) && enumDeclarations(symbol).length ? symbol : undefined;
  }

  // What an enum is: its members with the values TypeScript computes (undefined: computed when
  // the module loads).
  function info(symbol, node) {
    let found = infos.get(symbol);
    if (found) return found;
    const declarations = enumDeclarations(symbol);
    const [first] = declarations;
    if (symbol.flags & ts.SymbolFlags.ValueModule) {
      fail(node ?? first.name, `an enum merged with a namespace that holds values is unsupported: ${symbol.name}`);
    }
    if (declarations.some(declaration => declaration.getSourceFile() !== first.getSourceFile() || declaration.parent !== first.parent)) {
      fail(node ?? first.name, `an enum declared in several files or blocks is unsupported: ${symbol.name}`);
    }
    if (declarations.length > 1) {
      const statements = first.parent.statements;
      const between = statements.slice(statements.indexOf(first) + 1, statements.indexOf(declarations.at(-1)));
      const running = between.find(statement => !inert(statement));
      if (running) {
        fail(running, `code between the declarations of the merged enum ${symbol.name} is unsupported (it would see the object half built); declare the enum's parts together`);
      }
    }
    const members = declarations.flatMap(declaration => declaration.members.map(member => {
      if (!ts.isIdentifier(member.name) && !ts.isStringLiteralLike(member.name)) {
        fail(member.name, 'unsupported enum member name');
      }
      return { name: member.name.text, value: checker.getConstantValue(member), member };
    }));
    found = { name: symbol.name, declarations, members, constant: isConstEnum(first), ambient: declarations.every(isAmbientEnum),
      module: first.getSourceFile(), topLevel: ts.isSourceFile(first.parent) };
    infos.set(symbol, found);
    return found;
  }

  // The object's properties in JavaScript's order, as [key, number or string] pairs: array
  // indexes first, ascending, then the other keys in the order they were first set.
  function entries(symbol, node) {
    const found = info(symbol, node);
    if (found.entries) return found.entries;
    const object = Object.create(null);
    if (found.members.every(member => member.value !== undefined)) {
      // As TypeScript's code sets them: the name, then for a number its name by value.
      for (const { name, value } of found.members) {
        object[name] = value;
        if (typeof value === 'number') object[String(value)] = name;
      }
    } else {
      if (!found.topLevel) fail(node ?? found.declarations[0].name, `an enum with computed members declared inside a function is unsupported: ${found.name}`);
      const result = evaluate(found.module, found.name);
      if (result.error || !result.value || typeof result.value !== 'object') {
        fail(node ?? found.declarations[0].name, `the computed members of enum ${found.name} could not be computed at compile time`
          + (result.error ? ': ' + result.error : ''));
      }
      for (const key of Object.keys(result.value)) {
        const value = result.value[key];
        if (typeof value !== 'number' && typeof value !== 'string') {
          fail(node ?? found.declarations[0].name, `enum ${found.name} holds a value that is not a number or a string`);
        }
        object[key] = value;
      }
    }
    found.entries = Object.keys(object).map(key => [key, object[key]]);
    return found.entries;
  }

  // The value of member `name`.
  function memberValue(symbol, name, node) {
    const found = info(symbol, node);
    const member = found.members.find(item => item.name === name);
    if (!member) return undefined;
    if (member.value !== undefined) return member.value;
    return entries(symbol, node).find(([key]) => key === name)?.[1];
  }

  // `Color.Red` or `Color['Red']` (also of `const enum` and `declare const enum`): the member
  // read, or undefined when the expression is something else.
  function member(node) {
    let name;
    if (ts.isPropertyAccessExpression(node)) name = node.name.text;
    else if (ts.isElementAccessExpression(node)) {
      const key = ts.skipParentheses(node.argumentExpression);
      if (!ts.isStringLiteralLike(key)) return undefined;
      name = key.text;
    } else return undefined;
    const symbol = objectOf(node.expression);
    if (!symbol) return undefined;
    const found = info(symbol, node);
    // A package's declaration file describes an object its JavaScript defines: an ordinary
    // property read of it (--interop-package, --compile-package).
    if (found.ambient && !found.constant && inPackage(found.declarations[0])) return undefined;
    if (!found.members.some(item => item.name === name)) return undefined;
    if (found.ambient && !found.constant) absent(found, node);
    return { symbol, name, value: memberValue(symbol, name, node) };
  }

  function absent(found, node) {
    fail(node, `enum ${found.name} is declared without code (declare enum or a declaration file), so it has no value at run time:`
      + ' Node.js throws a ReferenceError here; declare it as an enum or a const enum');
  }

  // The type of an enum object (`typeof Color`): a dictionary of its values. `dictType(kinds)`
  // names it from the value types it holds. Undefined when `type` is not an enum object.
  function objectType(type, dictType) {
    const symbol = type.symbol;
    if (!(type.flags & ts.TypeFlags.Object) || !isEnumSymbol(symbol) || !enumDeclarations(symbol).length) return undefined;
    const found = info(symbol);
    if (found.constant || found.ambient) return undefined;
    const text = found.members.some(item => typeof item.value === 'string');
    const number = found.members.some(item => typeof item.value !== 'string');
    // A numeric member's name by number is a string.
    return dictType([...number ? ['f64'] : [], ...text || number ? ['text'] : []]);
  }

  return { objectOf, info, entries, member, absent, objectType };
}
