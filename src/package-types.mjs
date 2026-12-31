// Classes and interfaces of packages that a program only names as types.
//
// `import type { Doc } from 'yjs'` brings no code of the package into the program: every `Doc` it
// meets was made elsewhere, by its caller. Each such type is written as an interface of the
// program's own holding the members the program uses, with the types its uses have, so the caller
// gives an object with those members. A generic method (`doc.getMap<unknown>(name)`) is written as
// the one function the program calls it as.
//
// The same is done of the interfaces that modules without code in the program declare, as long as the
// program makes no object of them (`CollabSession` where only its type is imported).
//
// Only where the program cannot tell: a value of such a type that is printed, spread, enumerated or
// kept as a value of no known type would show the members left out, and fails.
import ts from 'typescript';
import { dirname, join, relative, resolve } from 'node:path';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { addedModule } from './node-streams-shared.mjs';
import { afterImports } from './rewrite-imports.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const MODULE = '__tsr_packages';
// The built-in types a member's type may name, whose arguments are written out.
const LIBRARY = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Promise', 'Date', 'Error', 'Uint8Array', 'ArrayBuffer']);
const LEAK = 'this value is of a type only named from a package, whose other members this use would show; '
  + 'pass on the members the program needs instead';

// (What this file cannot write: the program is left as it is.)
class Unwritten extends Error {}
const give = message => { throw new Unwritten(message); };

const packageFile = file => file.isDeclarationFile && file.fileName.split(/[\\/]/u).includes('node_modules')
  && !/[\\/]node_modules[\\/](?:@types[\\/]node|typescript|bun-types|undici-types)[\\/]/u.test(file.fileName);

const erasedImport = statement => {
  const clause = statement.importClause;
  return Boolean(clause) && (clause.isTypeOnly || !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
    && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(element => element.isTypeOnly));
};

// The type-only imports of packages in the program's files, or none where a file also runs one.
// (`erased`: files kept as declarations only, whose imports all are of types.)
function packageImports(program, checker, files, given, erased) {
  const imports = [];
  for (const file of files) {
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const name = statement.moduleSpecifier.text;
      if (/^[./#]|^node:/u.test(name) || given.some(prefix => name === prefix || name.startsWith(`${prefix}/`))) continue;
      const target = checker.getSymbolAtLocation(statement.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
      if (!target || !packageFile(target)) continue;
      if (!erasedImport(statement) && !erased?.has(resolve(file.fileName))) return [];
      imports.push({ file, statement });
    }
  }
  return imports;
}

export function namesPackageTypes(program, entry, given) {
  const checker = program.getTypeChecker();
  return packageImports(program, checker, projectModules(program, checker, program.getSourceFile(entry.fileName)), given).length > 0;
}

export function rewritePackageTypes(program, entry, host, errorsOf, given, erased, fail) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const imports = packageImports(program, checker, files, given, erased);
  if (!imports.length && !erased?.size) return undefined;
  try {
    const next = write(program, checker, entry, host, files, imports, erased, fail);
    const errors = errorsOf(next);
    if (!errors.length) return next;
    if (process.env.TS_TO_RUST_TRACE_GAPS) for (const error of errors) console.error('package types: ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  } catch (error) {
    if (!(error instanceof Unwritten)) throw error;
    if (process.env.TS_TO_RUST_TRACE_GAPS) console.error('package types: ' + error.message);
  }
  return undefined;
}

function write(program, checker, entry, host, files, imports, erased, fail) {
  const shapes = new Map();
  const names = new Set();
  const ofPackage = type => {
    const declarations = (type?.aliasSymbol && !type.symbol ? type.aliasSymbol : type?.symbol)?.declarations;
    return Boolean(declarations?.length) && Boolean(type.flags & F.Object) && declarations.every(declaration =>
      packageFile(declaration.getSourceFile()) && (ts.isClassLike(declaration) || ts.isInterfaceDeclaration(declaration)));
  };
  // An interface of a module without code: one the program does not make (see `keep`).
  const kept = new Set();
  // (An intersection, `Identity & { id: number }`, by the alias it is given.)
  const keyOf = type => (type?.flags & F.Object ? type.symbol : type?.flags & F.Intersection ? type.aliasSymbol : undefined);
  const declared = type => {
    const symbol = keyOf(type);
    if (symbol && type.flags & F.Intersection) {
      return symbol.declarations?.length === 1 && erased?.has(resolve(symbol.declarations[0].getSourceFile().fileName))
        && type.types.every(part => part.flags & (F.Object | F.NonPrimitive)) ? symbol : undefined;
    }
    return symbol?.declarations?.length === 1 && ts.isInterfaceDeclaration(symbol.declarations[0])
      && erased?.has(resolve(symbol.declarations[0].getSourceFile().fileName)) ? symbol : undefined;
  };
  const shaped = type => ofPackage(type) || Boolean(declared(type)) && !kept.has(keyOf(type));
  const shapeOf = type => {
    let shape = shapes.get(type);
    if (!shape) {
      const label = `${keyOf(type).name.replace(/[^\w$]/gu, '') || 'Type'}`;
      // (`UsedDoc`: what is used of `Doc`.)
      const taken = name => names.has(name) || files.some(file => file.identifiers?.has(name));
      let name = `Used${label}`;
      for (let index = 2; taken(name); index++) name = `Used${label}${index}`;
      names.add(name);
      shapes.set(type, shape = { name, type, members: new Map() });
    }
    return shape;
  };

  // What a `Set<any>` of a package holds as far as the program can tell: it only looks up strings
  // in it, or only numbers.
  function lookups(type) {
    const kinds = new Set();
    for (const file of files) (function visit(node) {
      if (valued(node) && checker.getTypeAtLocation(node) === type) {
        const at = outer(node);
        const call = ts.isPropertyAccessExpression(at.parent) && at.parent.name.text === 'has' && at.parent.parent;
        const argument = call && ts.isCallExpression(call) && call.expression === at.parent && call.arguments.length === 1 && checker.getTypeAtLocation(call.arguments[0]);
        kinds.add(!argument ? 'other' : argument.flags & F.StringLike ? 'string' : argument.flags & F.NumberLike ? 'number' : 'other');
      }
      ts.forEachChild(node, visit);
    })(file);
    return kinds.size === 1 && !kinds.has('other') ? [...kinds][0] : undefined;
  }

  // The text of a type in the added module.
  function textOf(type, depth = 0) {
    if (depth > 12) give('a type that nests too deeply');
    if (type.flags & F.TypeParameter) give('a type parameter');
    if (type.flags & F.UniqueESSymbol) return 'symbol';
    if (type.flags & F.Any) return 'unknown';
    if (type.flags & F.Boolean) return 'boolean';
    if (type.isUnion()) {
      const parts = type.types.filter(part => !(part.flags & F.BooleanLiteral));
      const booleans = type.types.filter(part => part.flags & F.BooleanLiteral);
      const texts = parts.map(part => (part.getCallSignatures?.().length ? `(${textOf(part, depth + 1)})` : textOf(part, depth + 1)));
      if (booleans.length === 2) texts.push('boolean');
      else if (booleans.length) texts.push(checker.typeToString(booleans[0]));
      return [...new Set(texts)].join(' | ');
    }
    if (!(type.flags & (F.Object | F.Intersection | F.IndexedAccess | F.Conditional | F.Index))) return checker.typeToString(type);
    if (shaped(type)) return shapeOf(type).name;
    if (checker.isTupleType(type)) give('a tuple');
    const symbol = type.symbol;
    if (symbol && LIBRARY.has(symbol.name) && symbol.declarations.some(declaration => program.isSourceFileDefaultLibrary(declaration.getSourceFile()))) {
      if (['Date', 'Error', 'Uint8Array', 'ArrayBuffer'].includes(symbol.name)) return symbol.name;
      const looked = ['Set', 'ReadonlySet'].includes(symbol.name) && checker.getTypeArguments(type)[0].flags & F.Any ? lookups(type) : undefined;
      if (looked) return `${symbol.name}<${looked}>`;
      return `${symbol.name}<${checker.getTypeArguments(type).map(part => textOf(part, depth + 1)).join(', ')}>`;
    }
    const signatures = type.flags & F.Object ? type.getCallSignatures() : [];
    if (signatures.length === 1 && !type.getConstructSignatures().length && !checker.getPropertiesOfType(type).length) return signatureText(signatures[0], undefined, depth, ' => ');
    // A type of the program's: named from its module.
    const { aliasSymbol } = type;
    for (const [owner, args] of [[aliasSymbol, type.aliasTypeArguments ?? []],
      [symbol, type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : []]]) {
      const declaration = owner?.declarations?.[0];
      if (!declaration || !files.includes(declaration.getSourceFile()) || !(ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)
          || ts.isTypeAliasDeclaration(declaration)) || checker.getSymbolAtLocation(declaration.getSourceFile())?.exports?.get(owner.escapedName) !== owner) continue;
      const given = args.slice(0, declaration.typeParameters?.length ?? 0);
      return `import('${specifierOf(dirname(entry.fileName), declaration.getSourceFile().fileName)}').${owner.name}`
        + (given.length ? `<${given.map(part => textOf(part, depth + 1)).join(', ')}>` : '');
    }
    // (`object & { id: number }` is no more than its second part.)
    if (type.isIntersection() && type.types.every(part => part.flags & (F.Object | F.NonPrimitive))) {
      const parts = type.types.filter(part => !(part.flags & F.NonPrimitive));
      return parts.map(part => textOf(part, depth + 1)).join(' & ');
    }
    if (type.flags & F.Object && symbol?.flags & ts.SymbolFlags.TypeLiteral && !signatures.length && !checker.getIndexInfosOfType(type).length
        && !type.getConstructSignatures().length && symbol.declarations.every(ts.isTypeLiteralNode)) {
      return `{ ${checker.getPropertiesOfType(type).map(property => {
        if (!ts.isIdentifierText(property.name, ts.ScriptTarget.Latest)) give(`the member ${property.name}`);
        const optional = Boolean(property.flags & ts.SymbolFlags.Optional);
        const held = checker.getTypeOfSymbol(property);
        return `${property.name}${optional ? '?' : ''}: ${textOf(optional ? checker.getNonNullableType(held) : held, depth + 1)};`;
      }).join(' ')} }`;
    }
    return give(`the type ${checker.typeToString(type)}`);
  }
  // A signature with its first `count` parameters.
  function signatureText(signature, count, depth, arrow, result) {
    if (signature.typeParameters?.length) give('a generic function');
    const parameters = signature.parameters.slice(0, count).map((parameter, index) => {
      const declaration = parameter.valueDeclaration;
      if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) give('rest parameters');
      const optional = count === undefined && declaration && ts.isParameter(declaration) && checker.isOptionalParameter(declaration);
      const type = checker.getTypeOfSymbol(parameter);
      const name = ts.isIdentifierText(parameter.name, ts.ScriptTarget.Latest) ? parameter.name : `a${index}`;
      return `${name}${optional ? '?' : ''}: ${textOf(optional ? checker.getNonNullableType(type) : type, depth + 1)}`;
    });
    return `(${parameters.join(', ')})${arrow}${result ?? textOf(signature.getReturnType(), depth + 1)}`;
  }

  const same = texts => (new Set(texts).size === 1 ? texts[0] : undefined);
  // The parameters of a function called as each of `signatures`: of what any of them takes.
  function joined(signatures, count, depth) {
    if (signatures.some(signature => signature.typeParameters?.length)) give('a generic function');
    return Array.from({ length: count }, (_, index) => {
      const given = signatures.map(signature => {
        const parameter = signature.parameters[index] ?? give('rest parameters');
        const declaration = parameter.valueDeclaration;
        if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) give('rest parameters');
        const type = checker.getTypeOfSymbol(parameter);
        return declaration && ts.isParameter(declaration) && checker.isOptionalParameter(declaration) ? checker.getNonNullableType(type) : type;
      });
      const { name } = signatures[0].parameters[index];
      return `${ts.isIdentifierText(name, ts.ScriptTarget.Latest) ? name : `a${index}`}: ${together(given, depth + 1)}`;
    }).join(', ');
  }
  function together(types, depth) {
    const texts = types.map(type => textOf(type, depth));
    if (same(texts)) return texts[0];
    // (A callback that any of the calls could be given takes what each of them passes it.)
    const callbacks = types.map(type => (type.flags & F.Object ? type.getCallSignatures() : []));
    if (callbacks.every(list => list.length === 1)) {
      const signatures = callbacks.map(([signature]) => signature);
      const count = Math.max(...signatures.map(signature => signature.parameters.length));
      if (signatures.some(signature => signature.parameters.length !== count)) give('callbacks with different numbers of parameters');
      return `(${joined(signatures, count, depth)}) => ${same(signatures.map(signature => textOf(signature.getReturnType(), depth))) ?? give('callbacks with different results')}`;
    }
    if (callbacks.some(list => list.length)) give('arguments of different kinds');
    return [...new Set(texts)].join(' | ');
  }

  // ---- What the program uses of each.
  const partsOf = type => (type.isUnion() ? type.types : [type]).filter(shaped);
  const uses = (type, name) => {
    const { members } = shapeOf(type);
    if (!members.has(name)) members.set(name, { calls: [], reads: false });
    return members.get(name);
  };
  const outer = node => {
    while (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)) node = node.parent;
    return node;
  };
  const edits = new Map(files.map(file => [file, []]));
  const edit = (node, text) => edits.get(node.getSourceFile()).push({ start: node.getStart(), end: node.end, text });
  const used = new Map();
  const named = (node, type) => {
    const { name } = shapeOf(type);
    const file = node.getSourceFile();
    if (!used.has(file)) used.set(file, new Set());
    used.get(file).add(name);
    edit(node, name);
  };
  const imported = new Set(imports.map(item => item.statement));

  // Whether what is done with an expression needs more than members of its type by name.
  function shows(node, at, parent) {
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isTemplateSpan(parent) || ts.isForInStatement(parent)
        || ts.isBinaryExpression(parent) && [K.PlusToken, K.InKeyword, K.InstanceOfKeyword].includes(parent.operatorToken.kind)) return true;
    const wanted = !ts.isBinaryExpression(parent) && !ts.isAsExpression(parent) ? checker.getContextualType(at) : undefined;
    if (wanted && wanted.flags & (F.Any | F.Unknown | F.NonPrimitive)) return true;
    return ts.isAsExpression(parent) && Boolean(checker.getTypeAtLocation(parent).flags & (F.Any | F.Unknown));
  }
  const taken = (at, parent) => ts.isElementAccessExpression(parent) && parent.expression === at
    || ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name) && parent.initializer === at;

  // Interfaces of modules without code that the program makes objects of, or uses as a whole.
  function keep(node) {
    const type = checker.getTypeAtLocation(node);
    const at = outer(node);
    const wanted = ts.isAsExpression(node) ? type : checker.getContextualType(node);
    const own = ts.isAsExpression(node) ? checker.getTypeAtLocation(node.expression) : type;
    const held = new Set(own.isUnion() ? own.types : [own]);
    for (const part of wanted ? wanted.isUnion() ? wanted.types : [wanted] : []) {
      if (declared(part) && !held.has(part) && [...held].some(one => one.flags & (F.Object | F.Intersection))) kept.add(keyOf(part));
    }
    for (const part of type.isUnion() ? type.types : [type]) {
      if (declared(part) && (taken(at, at.parent) || shows(node, at, at.parent))) kept.add(keyOf(part));
    }
  }

  function expression(node) {
    const type = checker.getTypeAtLocation(node);
    const parts = partsOf(type);
    if (!parts.length) return;
    const at = outer(node);
    const { parent } = at;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === at) {
      const access = outer(parent);
      const call = ts.isCallExpression(access.parent) && access.parent.expression === access ? access.parent : undefined;
      for (const part of parts) {
        const use = uses(part, parent.name.text);
        if (call) {
          use.calls.push(call);
          if (call.typeArguments) edits.get(node.getSourceFile()).push({ start: call.typeArguments.pos - 1, end: call.typeArguments.end + 1, text: '' });
        } else use.reads = true;
      }
      return;
    }
    if (taken(at, parent)) give('an object of a package taken apart');
    if (shows(node, at, parent)) fail(node, LEAK);
  }
  const valued = node => ts.isExpression(node) && !ts.isParenthesizedExpression(node) && !ts.isNonNullExpression(node)
    && !(ts.isIdentifier(node) && node.parent.name === node);

  const derives = node => {
    const { parent } = node;
    return ts.isIntersectionTypeNode(parent) || ts.isTypeOperatorNode(parent) || ts.isIndexedAccessTypeNode(parent) || ts.isMappedTypeNode(parent)
      || ts.isConditionalTypeNode(parent) || ts.isTypeReferenceNode(parent) && !LIBRARY.has(parent.typeName.getText())
        && !(checker.getTypeFromTypeNode(parent).symbol?.flags & ts.SymbolFlags.Interface);
  };
  if (erased?.size) {
    for (const file of files) (function visit(node) {
      if (ts.isImportDeclaration(node)) return;
      // (Named in a type that is made from its members.)
      if (ts.isTypeReferenceNode(node) && derives(node)) {
        const type = checker.getTypeFromTypeNode(node);
        if (declared(type)) kept.add(keyOf(type));
      }
      if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)) {
        const type = checker.getTypeAtLocation(node);
        if (declared(type)) kept.add(keyOf(type));
      }
      if (!ts.isTypeNode(node) && valued(node)) keep(node);
      ts.forEachChild(node, visit);
    })(file);
  }
  for (const file of files) {
    (function visit(node) {
      if (imported.has(node)) return;
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const target = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
        if (target && packageFile(target)) give('types of a package exported again');
      }
      if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
        const type = checker.getTypeFromTypeNode(node);
        // (Of a type parameter's: left as it is, in declarations that then are not converted.)
        if (declared(type) && shaped(type) && !((type.flags & F.Object && type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : type.aliasTypeArguments) ?? []).some(part => part.flags & F.TypeParameter)
            || ofPackage(type)) {
          named(node, type);
          return;
        }
        let symbol = checker.getSymbolAtLocation(ts.isImportTypeNode(node) ? node.qualifier ?? node : node.typeName);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        if (symbol?.declarations?.some(declaration => packageFile(declaration.getSourceFile()))) give(`the type ${node.getText()}`);
      }
      if (ts.isTypeQueryNode(node) || ts.isExpressionWithTypeArguments(node)) {
        let symbol = checker.getSymbolAtLocation(ts.isTypeQueryNode(node) ? node.exprName : node.expression);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        if (symbol?.declarations?.some(declaration => packageFile(declaration.getSourceFile()))) give(`the type ${node.getText()}`);
      }
      // (`mock as unknown as Doc`: checked to have the members the program uses.)
      if (ts.isAsExpression(node) && partsOf(checker.getTypeAtLocation(node)).length) {
        let inner = node.expression;
        while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        if (ts.isAsExpression(inner) && inner.type.kind === K.UnknownKeyword) {
          edits.get(file).push({ start: inner.expression.end, end: inner.type.end, text: '' });
        }
      }
      if (valued(node)) expression(node);
      ts.forEachChild(node, visit);
    })(file);
  }

  // ---- The interfaces. (Writing one's members can name another.)
  const written = new Map();
  for (let more = true; more;) {
    more = false;
    for (const shape of [...shapes.values()]) {
      if (written.has(shape)) continue;
      more = true;
      written.set(shape, [...shape.members].map(([name, { calls, reads }]) => {
        const key = ts.isIdentifierText(name, ts.ScriptTarget.Latest) ? name : JSON.stringify(name);
        const property = checker.getPropertyOfType(shape.type, name) ?? give(`the member ${name}`);
        const optional = property.flags & ts.SymbolFlags.Optional ? '?' : '';
        if (reads || !calls.length) {
          const type = checker.getTypeOfSymbol(property);
          return `  ${key}${optional}: ${textOf(optional ? checker.getNonNullableType(type) : type)};`;
        }
        const count = Math.max(...calls.map(call => call.arguments.length));
        if (calls.some(call => call.arguments.length !== count)) give(`the member ${name}, called with different numbers of arguments`);
        const signatures = calls.map(call => {
          if (call.arguments.some(ts.isSpreadElement)) give('a spread argument');
          return checker.getResolvedSignature(call);
        });
        const result = calls.every(call => ts.isExpressionStatement(outer(call).parent)) ? 'void'
          : same(signatures.map(signature => textOf(signature.getReturnType()))) ?? give(`the member ${name}, whose calls give different types`);
        // (A property: a method's functions would be borrowed, and the object may keep them.)
        return `  ${key}${optional}: (${joined(signatures, count, 0)}) => ${result};`;
      }));
    }
  }
  const text = [...written].map(([{ name }, members]) => `export interface ${name} {\n${(members.length ? members
    // (Nothing reads it: an object with no members the program knows of.)
    : ['  readonly unread?: boolean;']).join('\n')}\n}\n`).join('');

  const directory = dirname(entry.fileName);
  for (const { file, statement } of imports) edits.get(file).push({ start: statement.getStart(), end: statement.end, text: '' });
  for (const [file, list] of used) {
    const at = afterImports(file);
    edits.get(file).push({ start: at, end: at, order: -1,
      text: `import type { ${[...list].sort().join(', ')} } from '${specifierOf(dirname(file.fileName), join(directory, MODULE))}';\n` });
  }
  for (const [file, list] of edits) if (!list.length) edits.delete(file);
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  edits.set(addedModule(join(directory, `${MODULE}.ts`)), [{ start: 0, end: 0, text }]);
  return rebuild(program, host, edits, evaluated);
}

function specifierOf(directory, target) {
  const path = relative(directory, target.replace(/(?:\.d)?\.[cm]?ts$/u, '')).replaceAll('\\', '/');
  return path.startsWith('.') ? path : `./${path}`;
}
