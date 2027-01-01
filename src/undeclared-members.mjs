// What a program does with the objects of a JavaScript package compiled from source beyond the
// package's declarations:
//
//   (entry as unknown as { internalStream(type: string): Helper }).internalStream('text')
//       a member the declarations leave out: they get it, and the cast goes.
//
//   (entry as unknown as { _data?: { size?: number } })._data?.size
//       a property of a value of many kinds (an object of the package's class that has it, a
//       string, a promise): a method of the package's class reads it as JavaScript does,
//       `entry.tsrView0()?.size`.
//
//   const read = entry.load.bind(entry) as (kind: string) => Promise<unknown>;
//   (entry as unknown as { load: unknown }).load = async (kind: string) => { ... read(kind) ... };
//       a method of one object is replaced: `load` of the package's class runs the replacement
//       the object has, if any (`tsrOwn_load`), else its own code (`tsrBase_load`).
//
// Each is a rewrite of source text (of the program's modules, of the package's declarations and of
// its JavaScript) before the package is analyzed, so inference and the checker see ordinary code.
// Whatever is not rewritten keeps its cast, which the compiler refuses.
import { resolve } from 'node:path';
import ts from 'typescript';
import { applyEdits } from './source-edits.mjs';
import { createCompilerHost } from './lib-cache.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;
const bare = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const uncast = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
};
const outermost = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};
const inside = (outer, node) => node.pos >= outer.pos && node.end <= outer.end;

// The prototype of JavaScript's own values of a kind (as inference names them), whose properties
// a read finds.
const PROTOTYPES = { string: String, number: Number, boolean: Boolean, symbol: Symbol, bigint: BigInt, promise: Promise, array: Array };
const prototypeFor = (kind, name) => (Object.hasOwn(PROTOTYPES, kind) ? PROTOTYPES[kind]
  : kind === 'lib' && typeof globalThis[name] === 'function' ? globalThis[name] : undefined)?.prototype;

// Rewrites what `program` (with the packages' own declarations) does so. The result has the program
// that is analyzed in its place, and the source files made for it (see `sourceOrigins`), or is
// undefined where there is nothing to rewrite. Changes the text of the packages' modules.
export function rewriteUndeclaredMembers(program, files, packages, makeHost = createCompilerHost) {
  const checker = program.getTypeChecker();
  const packageOf = new Map(packages.filter(pkg => pkg.types).map(pkg => [resolve(pkg.types), pkg]));
  // The interface or class of a package's declarations an expression has, with its package.
  const declaredBy = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    if (!(type.flags & F.Object) || !type.symbol) return undefined;
    const declaration = type.symbol.declarations?.find(item => ts.isInterfaceDeclaration(item) || ts.isClassDeclaration(item));
    const pkg = declaration && packageOf.get(resolve(declaration.getSourceFile().fileName));
    return pkg && { type, declaration, pkg };
  };
  const consumerEdits = new Map();
  const declarationEdits = new Map();
  const moduleEdits = new Map();
  const push = (map, key, ...edits) => map.set(key, [...map.get(key) ?? [], ...edits]);
  const views = [];
  const stripped = new Set();

  // `X as unknown as T` (parenthesized): the expression it leaves, without its cast.
  function castOf(node) {
    const cast = bare(node);
    if (!ts.isAsExpression(cast)) return undefined;
    const middle = bare(cast.expression);
    if (!ts.isAsExpression(middle) || ![K.UnknownKeyword, K.AnyKeyword].includes(middle.type.kind)) return undefined;
    const found = declaredBy(middle.expression);
    return found && { ...found, cast, value: middle.expression };
  }
  function strip({ cast, value }) {
    if (stripped.has(cast)) return;
    stripped.add(cast);
    const file = cast.getSourceFile();
    push(consumerEdits, file, { start: value.end, end: cast.end, text: '' });
  }
  const known = new Map();
  function declare({ declaration, pkg }, name, text) {
    if (!known.has(declaration)) known.set(declaration, new Map());
    const members = known.get(declaration);
    if (members.has(name)) return members.get(name) === text;
    members.set(name, text);
    push(declarationEdits, resolve(pkg.types), { start: declaration.end - 1, end: declaration.end - 1, text: ` ${text} ` });
    return true;
  }

  // ---- The package's own code ----
  const sources = new Map();
  function moduleSource(pkg, file) {
    if (!sources.has(file)) {
      sources.set(file, ts.createSourceFile(file, pkg.modules.get(file).text ?? ts.sys.readFile(file) ?? '', ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));
    }
    return sources.get(file);
  }
  // The constructor functions of a package with their prototypes' methods, and the properties
  // their constructors set.
  const classesOf = new Map();
  function packageClasses(pkg) {
    if (classesOf.has(pkg)) return classesOf.get(pkg);
    const found = [];
    for (const file of pkg.modules.keys()) {
      if (file.endsWith('.json')) continue;
      const source = moduleSource(pkg, file);
      const own = new Map();
      const classOf = name => {
        if (!own.has(name)) own.set(name, { pkg, file, name, methods: new Map(), fields: new Set(), exported: false });
        return own.get(name);
      };
      const prototypeOf = node => ts.isPropertyAccessExpression(node) && node.name.text === 'prototype' && ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      const functions = new Map();
      for (const statement of source.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name) functions.set(statement.name.text, statement);
        if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) {
          if (ts.isIdentifier(item.name) && item.initializer && ts.isFunctionExpression(bare(item.initializer))) functions.set(item.name.text, bare(item.initializer));
        }
        const assigned = ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
          && statement.expression.operatorToken.kind === K.EqualsToken ? statement.expression : undefined;
        if (!assigned) continue;
        const whole = prototypeOf(assigned.left), value = bare(assigned.right);
        if (whole && ts.isObjectLiteralExpression(value)) {
          for (const property of value.properties) {
            if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && ts.isFunctionExpression(bare(property.initializer))) {
              classOf(whole).methods.set(property.name.text, { name: property.name, fn: bare(property.initializer) });
            }
          }
        }
        const owner = ts.isPropertyAccessExpression(assigned.left) ? prototypeOf(assigned.left.expression) : undefined;
        if (owner && ts.isFunctionExpression(value)) classOf(owner).methods.set(assigned.left.name.text, { name: assigned.left.name, fn: value });
        if (assigned.left.getText(source) === 'module.exports' && ts.isIdentifier(value)) classOf(value.text).exported = true;
      }
      for (const [name, info] of own) {
        const fn = functions.get(name);
        if (!fn) continue;
        info.fn = fn;
        for (const statement of fn.body.statements) (function visit(node) {
          if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return;
          if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(node.left)
              && node.left.expression.kind === K.ThisKeyword) info.fields.add(node.left.name.text);
          ts.forEachChild(node, visit);
        })(statement);
        found.push(info);
      }
    }
    classesOf.set(pkg, found);
    return found;
  }
  // The one class whose prototype has every method the declarations give an interface.
  function classFor({ type, pkg }) {
    const methods = checker.getPropertiesOfType(type).filter(property => property.flags & ts.SymbolFlags.Method).map(property => property.name);
    const having = methods.length ? packageClasses(pkg).filter(info => methods.every(name => info.methods.has(name))) : [];
    return having.length === 1 ? having[0] : undefined;
  }
  const append = (info, text) => {
    const end = moduleSource(info.pkg, info.file).end;
    push(moduleEdits, info.file, { start: end, end, text: `\n${text}` });
  };
  // What the module of one class calls another class, or undefined.
  function nameIn(info, other) {
    if (other.file === info.file) return other.name;
    if (!other.exported) return undefined;
    for (const statement of moduleSource(info.pkg, info.file).statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const item of statement.declarationList.declarations) {
        const call = item.initializer && bare(item.initializer);
        if (ts.isIdentifier(item.name) && call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === 'require'
            && call.arguments.length === 1 && ts.isStringLiteral(call.arguments[0])
            && info.pkg.modules.get(info.file).requires.get(call.arguments[0].text) === other.file) return item.name.text;
      }
    }
    return undefined;
  }

  // ---- Reads of a property of a member that is an object in some cases ----
  // The names read of the member at once: `x._data?.size`, or a `const` read only in the statement
  // after it, before anything else runs.
  function readNames(access) {
    const names = new Set();
    const reads = use => {
      const at = outermost(use), { parent } = at;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== at || writes(parent) || ts.isCallExpression(outermost(parent).parent)
          && outermost(parent).parent.expression === outermost(parent)) return false;
      names.add(parent.name.text);
      return true;
    };
    if (reads(access)) return names;
    const at = outermost(access), declaration = at.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== at || !ts.isIdentifier(declaration.name) || declaration.type
        || !(declaration.parent.flags & ts.NodeFlags.Const) || declaration.parent.declarations.at(-1) !== declaration) return undefined;
    const statement = declaration.parent.parent;
    const next = ts.isVariableStatement(statement) && statement.parent.statements?.[statement.parent.statements.indexOf(statement) + 1];
    if (!next || !(ts.isVariableStatement(next) || ts.isExpressionStatement(next) || ts.isReturnStatement(next) || ts.isIfStatement(next))) return undefined;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const uses = [];
    (function visit(node) {
      if (ts.isIdentifier(node) && node !== declaration.name && node.text === declaration.name.text && (ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)) === symbol) uses.push(node);
      ts.forEachChild(node, visit);
    })(statement.parent);
    if (!uses.length || !uses.every(use => inside(ts.isIfStatement(next) ? next.expression : next, use) && reads(use))) return undefined;
    const last = uses.at(-1);
    let runs = false;
    (function visit(node) {
      if (node.pos >= last.end) return;
      if (ts.isFunctionLike(node)) {
        if (uses.some(use => inside(node, use))) runs = true;
        return;
      }
      const effect = ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)
        || ts.isTaggedTemplateExpression(node) || ts.isDeleteExpression(node) || ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind);
      // (What the read is an argument of runs after it.)
      if (effect && !inside(node, last)) runs = true;
      ts.forEachChild(node, visit);
    })(next);
    return runs ? undefined : names;
  }
  function writes(node) {
    const at = outermost(node), { parent } = at;
    return ts.isBinaryExpression(parent) && parent.left === at && ts.isAssignmentOperator(parent.operatorToken.kind)
      || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
      || ts.isDeleteExpression(parent);
  }
  function viewRead(found, access, name) {
    const info = classFor(found);
    const names = info?.fields.has(name) && readNames(access);
    if (!names?.size || [...names].some(key => key in Object.prototype)) return;
    const method = `tsrView${views.length}`;
    const read = [...names].map(key => {
      const having = packageClasses(found.pkg).filter(other => other.fields.has(key) || other.methods.has(key));
      return { key, classes: having.map(other => ({ other, local: nameIn(info, other) })).filter(item => item.local && !item.other.methods.has(key)) };
    });
    views.push({ pkg: found.pkg, file: info.file, method, name, read: read.map(({ key, classes }) => ({ key, classes: classes.map(({ other }) => other) })), node: access });
    append(info, `${info.name}.prototype.${method} = function () { var tsrHeld = this.${name}; if (tsrHeld === undefined || tsrHeld === null) return null;`
      + ` return { ${read.map(({ key, classes }) => `${key}: ${classes.map(({ local }) => `tsrHeld instanceof ${local} ? tsrHeld.${key} : `).join('')}undefined`).join(', ')} }; };`);
    strip(found);
    push(consumerEdits, access.getSourceFile(), { start: access.name.getStart(), end: access.name.end, text: `${method}()` });
  }

  // ---- Methods replaced on one object ----
  const replacements = [];
  const isAssigned = node => {
    const at = outermost(node), { parent } = at;
    return ts.isBinaryExpression(parent) && parent.left === at && parent.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(parent.parent) ? parent : undefined;
  };
  const usesReceiver = fn => {
    let found = false;
    (function visit(node) {
      if (node.kind === K.ThisKeyword || ts.isIdentifier(node) && node.text === 'arguments' || node.kind === K.SuperKeyword) found = true;
      if (!found && (node === fn || !ts.isFunctionExpression(node) && !ts.isFunctionDeclaration(node))) ts.forEachChild(node, visit);
    })(fn);
    return found;
  };
  // The values a function returns.
  const returnedValues = fn => {
    if (!ts.isBlock(fn.body)) return [fn.body];
    const found = [];
    (function visit(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
      ts.forEachChild(node, visit);
    })(fn.body);
    return found;
  };
  function replaceMethod(found, access, assignment) {
    const name = access.name.text;
    const property = checker.getPropertyOfType(found.type, name);
    const declared = property?.declarations?.length === 1 && ts.isMethodSignature(property.declarations[0]) ? property.declarations[0] : undefined;
    const fn = uncast(assignment.right);
    const info = classFor(found);
    if (!declared || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) && !fn.asteriskToken && !usesReceiver(fn)) || !info) return;
    const method = info.methods.get(name);
    if (packageClasses(found.pkg).some(other => other !== info && other.methods.has(name)) || method.fn.parameters.some(item => !ts.isIdentifier(item.name) || item.dotDotDotToken)
        || declared.parameters.length < fn.parameters.length || declared.parameters.some(item => item.dotDotDotToken || !ts.isIdentifier(item.name))) return;
    let counts = false;
    (function visit(node) {
      if (ts.isIdentifier(node) && node.text === 'arguments') counts = true;
      ts.forEachChild(node, visit);
    })(method.fn);
    if (counts) return;
    replacements.push({ found, access, assignment, fn, info, name, declared, method });
  }

  const own = files.map(file => program.getSourceFile(file)).filter(Boolean);
  for (const file of own) (function visit(node) {
    if (ts.isPropertyAccessExpression(node)) {
      const cast = castOf(node.expression);
      const assignment = isAssigned(node);
      const plain = !cast && assignment && declaredBy(node.expression);
      const found = cast ?? plain;
      const name = node.name.text;
      const property = found && checker.getPropertyOfType(found.type, name);
      if (assignment && property?.flags & ts.SymbolFlags.Method) replaceMethod(found, node, assignment);
      else if (cast && property) strip(cast);
      else if (cast) {
        const member = checker.getPropertyOfType(checker.getTypeAtLocation(cast.cast), name);
        const type = member && checker.getTypeOfSymbol(member);
        const signatures = type?.getCallSignatures() ?? [];
        const present = type && checker.getNonNullableType(type);
        if (signatures.length) {
          if (classFor(cast)?.methods.has(name)
              && declare(cast, name, signatures.map(signature => `${name}${checker.signatureToString(signature, cast.declaration, FORMAT)};`).join(' '))) strip(cast);
        } else if (present && present.flags & F.Object && !writes(node)) viewRead(cast, node, name);
        else if (type && declare(cast, name, `${name}${member.flags & ts.SymbolFlags.Optional ? '?' : ''}: ${checker.typeToString(type, cast.declaration, FORMAT)};`)) strip(cast);
      }
    }
    ts.forEachChild(node, visit);
  })(file);

  const replaced = new Map();
  for (const item of replacements) {
    const key = item.declared;
    if (!replaced.has(key)) replaced.set(key, []);
    replaced.get(key).push(item);
  }
  for (const [declared, items] of replaced) {
    const [{ info, name, method, found }] = items;
    // The strings the program's calls give the first parameter: the ones a replacement gets.
    const parameter = declared.typeParameters?.length === 1 ? declared.typeParameters[0] : undefined;
    const first = declared.parameters[0];
    const texts = new Set();
    let open = !parameter || first?.type?.getText() !== parameter.name.text;
    const bound = [];
    for (const file of own) (function visit(node) {
      if (ts.isCallExpression(node) && checker.getResolvedSignature(node)?.declaration === declared && node.arguments[0]) {
        const type = checker.getTypeAtLocation(node.arguments[0]);
        for (const part of type.isUnion() ? type.types : [type]) {
          if (part.isStringLiteral()) texts.add(part.value);
          else open = true;
        }
      }
      // `x.m.bind(x)`: what the object runs now, with it as `this`.
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind') {
        const target = bare(node.expression.expression);
        const receiver = bare(node.arguments[0]);
        if (ts.isPropertyAccessExpression(target) && target.name.text === name && checker.getSymbolAtLocation(target.name)?.declarations?.includes(declared)
            && ts.isIdentifier(receiver) && ts.isIdentifier(bare(target.expression))
            && checker.getSymbolAtLocation(receiver) === checker.getSymbolAtLocation(bare(target.expression))) bound.push({ node, receiver });
      }
      ts.forEachChild(node, visit);
    })(file);
    // The package's own calls run the replacement too.
    const constraint = parameter?.constraint && checker.getTypeFromTypeNode(parameter.constraint);
    const accepted = new Set((constraint?.isUnion() ? constraint.types : [constraint]).filter(type => type?.isStringLiteral()).map(type => type.value));
    for (const file of found.pkg.modules.keys()) if (!file.endsWith('.json')) (function visit(node) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === name && !isAssigned(node)) {
        const use = outermost(node), given = ts.isCallExpression(use.parent) && use.parent.expression === use ? use.parent.arguments[0] : undefined;
        if (given && ts.isStringLiteralLike(bare(given)) && accepted.has(bare(given).text)) texts.add(bare(given).text);
        else open = true;
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === name) open = true;
      ts.forEachChild(node, visit);
    })(moduleSource(found.pkg, file));
    // What a bound method is given: the string a replacement got, or one known here.
    const kinds = new Set(items.map(({ fn }) => fn.parameters[0]).filter(item => item && ts.isIdentifier(item.name)).map(item => checker.getSymbolAtLocation(item.name)));
    const casted = node => {
      let at = outermost(node);
      while (ts.isAsExpression(at.parent)) at = outermost(at.parent);
      return at;
    };
    for (const { node } of bound) {
      const { parent } = casted(node);
      const holder = ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && !parent.type && parent.parent.flags & ts.NodeFlags.Const
        ? checker.getSymbolAtLocation(parent.name) : undefined;
      if (!holder) open = true;
      else (function visit(at) {
        if (ts.isIdentifier(at) && at !== parent.name && at.text === parent.name.text && checker.getSymbolAtLocation(at) === holder) {
          const call = outermost(at).parent;
          const given = ts.isCallExpression(call) && bare(call.expression) === at && call.arguments[0] && bare(call.arguments[0]);
          // (The arguments a call leaves out are `undefined`, which the method's type asks for.)
          const missing = given && !call.arguments.some(ts.isSpreadElement) ? method.fn.parameters.length - call.arguments.length : 0;
          if (missing > 0) {
            const { end } = call.arguments.at(-1);
            push(consumerEdits, node.getSourceFile(), { start: end, end, text: ', undefined'.repeat(missing) });
          }
          if (given && ts.isStringLiteralLike(given)) texts.add(given.text);
          else if (!given || !ts.isIdentifier(given) || !kinds.has(checker.getSymbolAtLocation(given))) open = true;
        }
        ts.forEachChild(at, visit);
      })(node.getSourceFile());
    }
    for (const { fn } of items) (function visit(node) {
      if (ts.isIdentifier(node) && writes(node) && kinds.has(checker.getSymbolAtLocation(node))) open = true;
      ts.forEachChild(node, visit);
    })(fn);
    // What a replacement gives may be what the method gives for a string no call has: the type of
    // the replacement names that string too. (`return` of a value a cast of the assignment let
    // pass, such as an ArrayBufferLike for an ArrayBuffer, is asserted to be what is declared.)
    const given = new Set(texts);
    const result = declared.type && checker.getTypeFromTypeNode(declared.type);
    const awaited = result?.symbol?.name === 'Promise' ? checker.getTypeArguments(result)[0] : result;
    if (!open && awaited && awaited.flags & F.IndexedAccess) {
      const results = [...accepted].map(text => [text, checker.getPropertyOfType(awaited.objectType, text)])
        .filter(([, property]) => property).map(([text, property]) => [text, checker.getTypeOfSymbol(property)]);
      for (const { fn } of items) for (const value of returnedValues(fn)) {
        const type = checker.getAwaitedType(checker.getTypeAtLocation(value)) ?? checker.getTypeAtLocation(value);
        if (type.flags & (F.Any | F.Unknown | F.Never)) continue;
        for (const part of type.isUnion() ? type.types : [type]) {
          if (results.some(([text, kind]) => given.has(text) && checker.isTypeAssignableTo(part, kind))) continue;
          const match = results.find(([, kind]) => checker.isTypeAssignableTo(part, kind));
          if (match) given.add(match[0]);
          else {
            const asserted = results.find(([, kind]) => checker.isTypeAssignableTo(kind, type));
            if (!asserted) continue;
            given.add(asserted[0]);
            push(consumerEdits, fn.getSourceFile(), { start: value.getStart(), end: value.getStart(), text: '(', order: -1 },
              { start: value.end, end: value.end, text: `) as ${checker.typeToString(asserted[1], fn, FORMAT)}`, order: 1 });
            break;
          }
        }
      }
    }
    const listed = set => `(${[...set].map(text => `'${text.replace(/[\\']/gu, '\\$&')}'`).join(' | ')})`;
    const chosen = !open && texts.size ? listed(texts) : undefined;
    const declaration = declared.getSourceFile();
    // The method's type, for the strings it is called with.
    const written = (from, to, wide) => {
      const start = from.getStart(declaration);
      const edits = [];
      if (parameter) (function visit(node) {
        if (ts.isIdentifier(node) && node.text === parameter.name.text && ts.isTypeReferenceNode(node.parent)) {
          const text = wide && ts.isParameter(node.parent.parent) ? 'string' : (chosen && wide ? listed(given) : chosen) ?? `(${parameter.constraint?.getText(declaration) ?? 'unknown'})`;
          edits.push({ start: node.getStart(declaration) - start, end: node.end - start, text });
        }
        ts.forEachChild(node, visit);
      })(from);
      return applyEdits(declaration.text.slice(start, to.end), edits).text;
    };
    const signature = wide => `(${declared.parameters.map(item => written(item, item, wide)).join(', ')}) => ${declared.type ? written(declared.type, declared.type, wide) : 'unknown'}`;
    if (!declare(found, `tsrReplace_${name}`, `tsrReplace_${name}(method: ${signature(Boolean(chosen))}): void;`)
        || !declare(found, `tsrBound_${name}`, `tsrBound_${name}(): ${signature(false)};`)) continue;
    const parameters = method.fn.parameters.map(item => item.name.text).join(', ');
    push(moduleEdits, info.file, { start: method.name.getStart(), end: method.name.end, text: `tsrBase_${name}` });
    append(info, `${info.name}.prototype.${name} = function (${parameters}) { var tsrOwn = this.tsrOwn_${name}; if (tsrOwn) return tsrOwn(${parameters}); return this.tsrBase_${name}(${parameters}); };`
      + ` ${info.name}.prototype.tsrReplace_${name} = function (tsrMethod) { this.tsrOwn_${name} = tsrMethod; };`
      + ` ${info.name}.prototype.tsrBound_${name} = function () { var tsrSelf = this, tsrOwn = this.tsrOwn_${name}; if (tsrOwn) return tsrOwn;`
      + ` return function (${parameters}) { ${chosen ? [...texts].map(text => {
        const [kind, ...others] = method.fn.parameters.map(item => item.name.text);
        return `if (${kind} === ${JSON.stringify(text)}) return tsrSelf.tsrBase_${name}(${[JSON.stringify(text), ...others].join(', ')}); `;
      }).join('') + `throw new TypeError("${name} was not given a string its calls have");` : `return tsrSelf.tsrBase_${name}(${parameters});`} }; };`);
    for (const { node, receiver } of bound) {
      const at = casted(node);
      push(consumerEdits, node.getSourceFile(), { start: at.getStart(), end: at.end, text: `${receiver.text}.tsrBound_${name}()` });
    }
    for (const { found: target, access, assignment, fn } of items) {
      const file = access.getSourceFile();
      if (target.cast) strip(target);
      push(consumerEdits, file, { start: access.name.getStart(file), end: fn.getStart(file), text: `tsrReplace_${name}(` },
        { start: fn.end, end: assignment.end, text: ')' });
      // (The parameters have the types the method declares.)
      for (const item of fn.parameters) {
        if (item.type?.kind === K.UnknownKeyword) push(consumerEdits, file, { start: item.name.end, end: item.type.end, text: '' });
      }
    }
  }
  // `for (const { name } of Object.values(zip.files))` and `({ name }) => name` take apart an object of
  // a package, which its own code may type as one that can be missing: the object gets a name, whose
  // uses the compiler can assert (see src/dom-types.mjs).
  const ofPackage = type => {
    const present = type && checker.getNonNullableType(type);
    return Boolean(present && present.flags & F.Object && present.symbol?.declarations?.some(item => packageOf.has(resolve(item.getSourceFile().fileName))));
  };
  let taken = 0;
  // The declarations taking `value` of `type` apart by `pattern`, or undefined where nothing of a
  // package is taken apart.
  function takenApart(pattern, type, value, text) {
    if (ts.isObjectBindingPattern(pattern)) return ofPackage(type) ? `const ${text(pattern)} = ${value};` : undefined;
    if (!checker.isTupleType(type) && !checker.isArrayType(type)) return undefined;
    const items = checker.getTypeArguments(type);
    const nested = [];
    const names = pattern.elements.map((item, index) => {
      if (ts.isOmittedExpression(item)) return '';
      const inner = !item.dotDotDotToken && !item.initializer && ts.isObjectBindingPattern(item.name)
        && ofPackage(items[checker.isTupleType(type) ? index : 0]);
      if (!inner) return text(item);
      const name = `tsrTaken${taken++}`;
      nested.push(`const ${text(item.name)} = ${name};`);
      return name;
    });
    return nested.length ? `const [${names.join(', ')}] = ${value}; ${nested.join(' ')}` : undefined;
  }
  function takeApart(pattern, type, body, file, asExpression) {
    const edits = consumerEdits.get(file) ?? [];
    if (!type || edits.some(edit => edit.start < pattern.end && edit.end > pattern.pos)) return;
    const name = `tsrItem${taken++}`;
    const text = part => file.text.slice(part.getStart(file), part.end);
    const declarations = takenApart(pattern, type, name, text);
    if (!declarations) return;
    const start = body.getStart(file);
    push(consumerEdits, file, { start: pattern.getStart(file), end: pattern.end, text: name });
    // (A function's own block cannot declare its parameters again, as a loop's can.)
    if (ts.isArrowFunction(body.parent) && ts.isBlock(body)) return void push(consumerEdits, file, { start: start + 1, end: start + 1, text: ` ${declarations}` });
    push(consumerEdits, file,
      { start, end: start, text: `{ ${declarations} ${asExpression ? 'return ' : ''}` }, { start: body.end, end: body.end, text: asExpression ? '; }' : ' }' });
  }
  for (const path of files) {
    const file = program.getSourceFile(path);
    if (!file || file.isDeclarationFile || /\btsr(?:Item|Taken)\d/u.test(file.text)) continue;
    (function visit(node) {
      if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer) && node.initializer.flags & ts.NodeFlags.Const
          && !ts.isIdentifier(node.initializer.declarations[0].name)) {
        const items = checker.getTypeAtLocation(node.expression);
        takeApart(node.initializer.declarations[0].name, checker.isArrayType(items) ? checker.getTypeArguments(items)[0] : undefined, node.statement, file);
      } else if (ts.isArrowFunction(node) && node.parameters.length && !ts.isIdentifier(node.parameters[0].name)) {
        const [first] = node.parameters;
        // (The default of another parameter may read what the first one names.)
        if (!first.type && !first.initializer && !first.dotDotDotToken && node.parameters.slice(1).every(item => !item.initializer && ts.isIdentifier(item.name))) {
          takeApart(first.name, checker.getTypeAtLocation(first), node.body, file, !ts.isBlock(node.body));
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!consumerEdits.size) return undefined;

  for (const [file, edits] of moduleEdits) {
    const pkg = packages.find(item => item.modules.has(file));
    const module = pkg.modules.get(file);
    const text = moduleSource(pkg, file).text;
    // (Names are replaced by longer ones: what is kept by position moves.)
    if (module.functionVars) {
      module.functionVars = new Set([...module.functionVars].map(position => position
        + edits.reduce((sum, edit) => edit.end <= position && edit.start < text.length ? sum + edit.text.length - (edit.end - edit.start) : sum, 0)));
    }
    module.text = applyEdits(text, edits).text;
    (pkg.edited ??= []).push([file, module.text]);
  }
  const declarations = new Map([...declarationEdits].map(([file, edits]) => [file, applyEdits(program.getSourceFile(file)?.text
    ?? ts.sys.readFile(file), edits).text]));
  for (const pkg of packages) {
    if (pkg.types && declarations.has(resolve(pkg.types))) pkg.typesText = declarations.get(resolve(pkg.types));
  }
  // The program as rewritten.
  const options = program.getCompilerOptions();
  const host = makeHost(options);
  const consumers = new Map([...consumerEdits].map(([source, edits]) => [resolve(source.fileName), { ...applyEdits(source.text, edits), origin: source.fileName, source }]));
  const getSourceFile = host.getSourceFile.bind(host);
  const made = new Map();
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const path = resolve(fileName);
    const text = consumers.get(path)?.text ?? declarations.get(path);
    if (text === undefined) return getSourceFile(fileName, languageVersion, ...rest);
    if (!made.has(path)) made.set(path, ts.createSourceFile(fileName, text, languageVersion, true));
    return made.get(path);
  };
  const rewritten = ts.createProgram({ rootNames: program.getRootFileNames(), options, host });
  return { program: rewritten, origins: new Map([...consumers].map(([path, file]) => [rewritten.getSourceFile(file.origin) ?? made.get(path), file])),
    views };
}

// The parts of a view whose value is not what JavaScript reads: `facts` are the kinds of value the
// member can hold (`{ class }` of a package's class, or a kind by name).
export function unreadableView(view, facts) {
  if (!facts?.length) return `what ${view.name} holds is not known`;
  for (const fact of facts) {
    if (['undefined', 'null'].includes(fact.kind)) continue;
    if (!fact.class) {
      const prototype = prototypeFor(fact.kind, fact.name);
      if (!prototype) return `${view.name} can hold an object of no class`;
      const found = view.read.find(({ key }) => key in prototype);
      if (found) return `${view.name} can hold a ${fact.name ?? fact.kind}, which has a ${found.key} of its own`;
      continue;
    }
    for (const { key, classes } of view.read) {
      if (fact.has(key) && !classes.some(item => item.name === fact.class.name && resolve(item.file) === resolve(fact.class.file))) {
        return `${key} of the ${fact.class.name} that ${view.name} can hold is out of reach`;
      }
    }
  }
  return undefined;
}
