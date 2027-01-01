// Classes the lowering needs written another way first: decorated classes (src/decorators.mjs),
// `accessor` fields, classes made by mixin functions or replaced by class decorators
// (src/mixins.mjs), classes declared in functions (src/local-classes.mjs), and classes extending
// Map or Set (src/builtin-subclasses.mjs). The compiler edits
// the sources, builds the program again from the edited text (TypeScript checks it), and
// compiles that program; diagnostics point at the source as written. Modules still load at
// compile time from the source as written (src/const-eval.mjs), so decorators run there.
import { resolve } from 'node:path';
import ts from 'typescript';
import { perConversion } from './conversion-state.mjs';
import { annotateLookalikes, lowerClassExpressions } from './class-expressions.mjs';
import { evaluatedTextsOf, setEvaluatedTexts } from './const-eval.mjs';
import { lowerDecorators, lowerLocalDecorators } from './decorators.mjs';
import { lowerMixins } from './mixins.mjs';
import { hasBuiltinSubclasses, lowerBuiltinSubclasses } from './builtin-subclasses.mjs';
import { hasPromiseSubclasses, lowerPromiseSubclasses } from './promise-subclasses.mjs';
import { hasDateSubclasses, lowerDateSubclasses } from './date-subclasses.mjs';
import { hasStreams, lowerStreams } from './streams.mjs';
import { hasNodeUtil, lowerNodeUtil } from './node-util.mjs';
import { hasNodeStreams, lowerNodeStreams } from './node-streams.mjs';
import { noteRewrite } from './rewrite-checks.mjs';
import { serveAddedModules, sourceFilesOf } from './node-streams-shared.mjs';
import { hasNodeModules, lowerNodeModules } from './node-modules-rewrite.mjs';
import { lowerConstructorValues } from './constructor-values.mjs';
import { setRewrittenOrigin } from './js-lane.mjs';
import { applyEdits, blank } from './source-edits.mjs';
import { annotateAggregateErrors, hasErrorsRead } from './aggregate-errors.mjs';
import { afterImports, createImporter } from './rewrite-imports.mjs';

const K = ts.SyntaxKind;

// The names of the modules the `import()` calls of a file load: a string each, or those of the
// type src/modules.mjs links the alternatives of a computed one with.
const dynamicSpecifiers = perConversion(WeakMap);
function dynamicImportsOf(file) {
  if (!dynamicSpecifiers.has(file)) {
    const found = [];
    if (/\bimport\s*(?:\(|\/[/*])/u.test(file.text)) {
      (function visit(node, linked) {
        if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword && node.arguments[0]
            && ts.isStringLiteralLike(node.arguments[0])) found.push(node.arguments[0]);
        if (linked && ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) found.push(node.argument.literal);
        const links = linked || ts.isTypeAliasDeclaration(node) && node.name.text.startsWith('__tsr_import_paths');
        ts.forEachChild(node, child => visit(child, links));
      })(file, false);
    }
    dynamicSpecifiers.set(file, found);
  }
  return dynamicSpecifiers.get(file);
}

// The project modules `entry` imports, directly or not (no declaration files or packages): those
// it imports statically, then those only an `import()` loads.
export function projectModules(program, checker, entry) {
  const files = new Set();
  const follow = specifier => {
    const target = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
    if (target && ts.isSourceFile(target) && !target.isDeclarationFile && !program.isSourceFileFromExternalLibrary(target)
        && !target.fileName.split(/[\\/]/u).includes('node_modules')) visit(target);
  };
  function visit(file) {
    if (files.has(file)) return;
    files.add(file);
    for (const statement of file.statements) {
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier;
      if (specifier && ts.isStringLiteral(specifier)) follow(specifier);
    }
  }
  visit(entry);
  // (A Set's iteration also reaches the files added while it runs.)
  for (const file of files) dynamicImportsOf(file).forEach(follow);
  return files;
}

function receiverKey(prop, checker) {
  if (!prop.name) return;
  if (!ts.isComputedPropertyName(prop.name)) return prop.name.text;
  const key = checker.getTypeAtLocation(prop.name.expression);
  if (key.isStringLiteral()) return key.value;
}

const validReceiverKey = key => key && ts.isIdentifierText(key, ts.ScriptTarget.Latest) && !['constructor', '__proto__'].includes(key);

// An inline spread creates an unobserved temporary. Its methods are copied
// unbound, so they receive the final object as `this`. Accessors instead run
// on the temporary during the copy and cannot be moved to the receiver.
function receiverProperties(node, checker) {
  return node.properties.flatMap(prop => {
    if (!ts.isSpreadAssignment(prop)) return [prop];
    const source = ts.skipParentheses(prop.expression);
    if (!ts.isObjectLiteralExpression(source)) return [prop];
    const properties = receiverProperties(source, checker);
    if (properties.some(p => ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)
        || receiverKey(p, checker) === '__proto__')) return [prop];
    if (properties.some(p => ts.isMethodDeclaration(p) || receiverKey(p, checker) === 'then'
        && ts.isPropertyAssignment(p) && (ts.isFunctionExpression(p.initializer) || ts.isArrowFunction(p.initializer)))) return properties;
    return [prop];
  });
}

// A copied method body moves to the spread site. Every name it uses from
// outside itself must resolve there to the same binding: an inner block,
// loop or nested function may spread a source from an enclosing block, but
// not where a nearer declaration shadows a captured name (returned).
function shadowedName(methods, site, checker) {
  const members = ts.SymbolFlags.Property | ts.SymbolFlags.Method | ts.SymbolFlags.Accessor | ts.SymbolFlags.EnumMember;
  const visit = (node, method) => {
    const member = (ts.isPropertyAccessExpression(node.parent) || ts.isQualifiedName(node.parent)) && node.parent.name === node
      || ts.isQualifiedName(node.parent) && node.parent.right === node;
    if (ts.isIdentifier(node) && !member) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      if (symbol && !(symbol.flags & members) && symbol.declarations?.length
          && !symbol.declarations.every(decl => decl.pos >= method.pos && decl.end <= method.end)) {
        const meaning = symbol.flags & ts.SymbolFlags.Value ? ts.SymbolFlags.Value
          : symbol.flags & ts.SymbolFlags.Type ? ts.SymbolFlags.Type : ts.SymbolFlags.Namespace;
        if (checker.resolveName(node.text, site, meaning, false) !== symbol) return node;
      }
    }
    return ts.forEachChild(node, child => visit(child, method));
  };
  for (const method of methods) {
    const shadowed = visit(method, method);
    if (shadowed) return shadowed;
  }
}

// Reuse method bodies only where references to captured locals resolve to
// the original bindings. Snapshot data separately
// at each spread, without rerunning the source's initializers.
function receiverSource(spread, checker, fail) {
  const name = ts.skipParentheses(spread.expression);
  let literal = name;
  // A const holding what a call of a function returning a new literal made: `const s = make(1)`.
  let made;
  if (ts.isIdentifier(name)) {
    const decl = checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const)
        || !decl.initializer || decl.type || decl.end > spread.pos) return;
    const block = decl.parent.parent.parent;
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return;
    literal = ts.skipParentheses(decl.initializer);
    made = ts.isCallExpression(literal) ? returnedLiteral(literal, checker) : undefined;
    if (made) literal = made.literal;
  }
  // A call of a function returning a new literal: `{ ...make(1) }`.
  const maker = ts.isCallExpression(name) ? returnedLiteral(name, checker) : undefined;
  if (maker) literal = maker.literal;
  if (!ts.isObjectLiteralExpression(literal)) return;
  const accessors = literal.properties.some(p => ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p));
  if (!accessors && literal === name) return;
  if ((maker || made) && accessors) fail(spread, 'spreading accessors from a call result is unsupported');
  const methods = [];
  const fields = new Map();
  const source = checker.getTypeAtLocation(literal);
  for (const prop of literal.properties) {
    const key = receiverKey(prop, checker);
    if ((ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) && !validReceiverKey(key)) {
      fail(prop.name, 'a spread accessor key must resolve to one supported identifier');
    }
    if (!validReceiverKey(key)) return;
    if (ts.isMethodDeclaration(prop) || key === 'then' && ts.isPropertyAssignment(prop)
        && (ts.isFunctionExpression(prop.initializer) || ts.isArrowFunction(prop.initializer))) {
      methods.push(prop);
      continue;
    }
    const member = source.getProperty(key);
    // A call returning a literal string can name an accessor without adding
    // a symbol to TS's inferred object type. The accessor still runs.
    const type = member ? checker.getTypeOfSymbolAtLocation(member, prop)
      : ts.isGetAccessorDeclaration(prop) ? checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(prop))
      : ts.isSetAccessorDeclaration(prop) ? checker.getTypeAtLocation(prop.parameters[0])
      : undefined;
    if (!type) return;
    if (!ts.isGetAccessorDeclaration(prop) && !ts.isSetAccessorDeclaration(prop)
        && (key === 'then' || type.getCallSignatures().length)) return;
    // A pair of accessors contributes one key at its first declaration.
    // Reading a setter without a getter produces undefined, even if the
    // setter parameter's TypeScript type excludes it.
    if (!ts.isSetAccessorDeclaration(prop) || !fields.has(key)) {
      fields.set(key, { type, setterOnly: ts.isSetAccessorDeclaration(prop) });
    }
  }
  const shadowed = methods.length && literal !== name && shadowedName(methods, spread, checker);
  const origin = maker ?? made;
  if (shadowed && origin && checker.getSymbolAtLocation(shadowed)?.declarations?.some(decl => decl.pos >= origin.fn.pos && decl.end <= origin.fn.end)) {
    fail(spread, `a method spread from a call result uses ${shadowed.text}, a name of the function that made it`);
  }
  if (shadowed) fail(spread, `a spread method uses ${shadowed.text}, which a nearer declaration shadows at the spread`);
  if (!methods.length && !accessors) return;
  return { literal, methods, name, fields, maker };
}

// The object literal a module function or const arrow returns as its only statement or concise
// body, so each call makes a new object nothing else holds.
function returnedLiteral(call, checker) {
  if (!ts.isIdentifier(call.expression) || call.questionDotToken || call.typeArguments) return;
  let fn = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  if (fn && ts.isVariableDeclaration(fn) && fn.parent.flags & ts.NodeFlags.Const && fn.initializer && !fn.type) {
    fn = ts.skipParentheses(fn.initializer);
  }
  if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body
      || fn.asteriskToken || fn.typeParameters || fn.type || fn.modifiers?.some(mod => mod.kind === K.AsyncKeyword)) return;
  const body = ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0])
    && fn.body.statements[0].expression : fn.body;
  const literal = body && ts.skipParentheses(body);
  if (literal && ts.isObjectLiteralExpression(literal)) return { fn, literal };
}

// A thenable with state needs one shared receiver per evaluation. Put the
// declaration in the enclosing block so local-class lowering handles captures.
// Field initializers stay at the expression site, in source order.
function receiverLiteral(node, checker, fresh, sources, asSource, fail) {
  const copied = new Set();
  const all = receiverProperties(node, checker).flatMap(prop => {
    const named = sources.get(prop);
    if (!named) return [prop];
    for (const method of named.methods) copied.add(method);
    return [prop, ...named.methods];
  });
  // A later method replaces a copied method with the same name. Its
  // definition has no side effects at the spread site.
  const supplies = (prop, key) => receiverKey(prop, checker) === key || sources.get(prop)?.fields.has(key);
  const properties = all.filter((prop, index) => !copied.has(prop)
    || all.findLastIndex(other => supplies(other, receiverKey(prop, checker))) === index);
  const then = properties.find(p => !ts.isSetAccessorDeclaration(p) && receiverKey(p, checker) === 'then');
  if (!asSource && !properties.some(prop => supplies(prop, 'then'))) return;
  const method = then && ts.isPropertyAssignment(then) ? then.initializer : then;
  const getter = method && ts.isGetAccessorDeclaration(method);
  if (method && !getter && (!(ts.isMethodDeclaration(method) || ts.isFunctionExpression(method) || ts.isArrowFunction(method))
      || !method.parameters.length || method.asteriskToken || method.typeParameters || ts.isFunctionExpression(method) && method.name)) return;
  const usesReceiver = child => child.kind === K.ThisKeyword || ts.forEachChild(child, usesReceiver);
  // An arrow's lexical this is not the new class's receiver: the class reads
  // it from a local saved where the literal is evaluated. A literal with only
  // that arrow stays a plain function.
  const lexical = method && ts.isArrowFunction(method) && usesReceiver(method);
  // A literal initializing an instance field: a lexical this is the object being built.
  let holder = node.parent;
  while (ts.isParenthesizedExpression(holder)) holder = holder.parent;
  const field = ts.isPropertyDeclaration(holder) && holder.initializer && ts.skipParentheses(holder.initializer) === node
    && !holder.modifiers?.some(mod => mod.kind === K.StaticKeyword) && ts.isClassDeclaration(holder.parent)
    && (ts.isIdentifier(holder.name) || ts.isPrivateIdentifier(holder.name)) ? holder : undefined;
  if (lexical && node.properties.length === 1 && !asSource && !field) return;
  if (then && !asSource && !getter && node.properties.length === 1 && node.properties[0] === then && ts.isIdentifier(then.name) && !usesReceiver(method)
      && !method.modifiers?.some(mod => mod.kind === K.AsyncKeyword)) return;
  const type = checker.getTypeAtLocation(node);
  const awaited = checker.getAwaitedType(type);
  if (!asSource && (!awaited || awaited === type)) return;
  let statement = node;
  let inField = false;
  while (!ts.isBlock(statement.parent) && !ts.isSourceFile(statement.parent)) {
    // A concise arrow body becomes a block declaring the class and returning
    // the expression, which still evaluates once per call.
    if (ts.isArrowFunction(statement.parent) && statement.parent.body === statement) break;
    if (ts.isFunctionLike(statement.parent)) return;
    statement = statement.parent;
    if (ts.isPropertyDeclaration(statement)) inField = true;
  }
  // A module-level literal declares its class at module level. Its lexical this is undefined.
  if (ts.isSourceFile(statement.parent) && lexical && !field) return;
  // The class keeps a field holding the object, which its constructor sets once every field
  // exists (a field initializer cannot pass this on). The then function runs in a later job.
  let backReference;
  if (lexical) {
    if (!field) {
      if (inField) return;
    } else {
      const owner = field.parent;
      const constructor = owner.members.find(member => ts.isConstructorDeclaration(member) && member.body);
      const derived = owner.heritageClauses?.some(clause => clause.token === K.ExtendsKeyword);
      const early = constructor && (function returns(child) {
        return ts.isReturnStatement(child) || !ts.isFunctionLike(child) && !ts.isClassLike(child) && ts.forEachChild(child, returns);
      })(constructor.body);
      if (early) return;
      // A derived class without a constructor gets one passing its arguments on, as the
      // implicit one does: the base's single construct signature gives the parameters.
      let implicit;
      if (!constructor && derived) {
        const extendsClause = owner.heritageClauses.find(clause => clause.token === K.ExtendsKeyword).types[0];
        const signatures = checker.getTypeAtLocation(extendsClause.expression).getConstructSignatures();
        if (signatures.length !== 1) return;
        const parameters = signatures[0].getParameters().map((parameter, index) => {
          const declaration = parameter.valueDeclaration;
          const rest = declaration && ts.isParameter(declaration) && declaration.dotDotDotToken;
          const optional = declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer);
          const name = '__tsr_base' + index;
          const typeText = checker.typeToString(checker.getTypeOfSymbolAtLocation(parameter, extendsClause), owner, ts.TypeFormatFlags.NoTruncation);
          return { text: `${rest ? '...' : ''}${name}${optional && !rest ? '?' : ''}: ${typeText}`, arg: (rest ? '...' : '') + name };
        });
        implicit = parameters;
      }
      const name = field.name.getText();
      (function direct(child) {
        if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) && child.expression.name.text === 'then') {
          const target = ts.skipParentheses(child.expression.expression);
          if (ts.isPropertyAccessExpression(target) && target.expression.kind === K.ThisKeyword && target.name.getText() === name) {
            fail(child, 'a thenable field initializer using this cannot be called directly in its class');
          }
        }
        ts.forEachChild(child, direct);
      })(owner);
      backReference = { owner, constructor, name, implicit };
    }
  }
  const concise = ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent) ? undefined : statement;
  let outer, outerType;
  const fields = new Map();
  const spreadTypes = new Map();
  const snapshots = [];
  const params = [];
  const args = [];
  const methods = [];
  const render = t => checker.typeToString(t, statement, ts.TypeFormatFlags.NoTruncation);
  // A method naming the const the literal initializes means the receiver itself: alias it to
  // this, so the class captures nothing declared after it. Copies keep the original binding.
  const declaration = ts.isVariableDeclaration(holder) && holder.initializer && ts.skipParentheses(holder.initializer) === node
    && ts.isIdentifier(holder.name) && holder.parent.flags & ts.NodeFlags.Const ? holder : undefined;
  const self = declaration && checker.getSymbolAtLocation(declaration.name);
  const selfAlias = body => self && (function refers(child) {
    return ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === self || ts.forEachChild(child, refers);
  })(body) ? ` const ${declaration.name.text} = this;` : '';
  function argument(text, annotation) {
    const name = fresh('thenInput');
    params.push(`${name}: ${annotation}`);
    args.push(text);
    return name;
  }
  for (const prop of properties) {
    if (ts.isSpreadAssignment(prop)) {
      const named = sources.get(prop);
      if (named) {
        // Build an inline source once, including all its initializers, before
        // reading the first getter. A named source already has its receiver.
        let receiver = named.name.getText();
        const inline = named.literal === named.name;
        if (named.maker) {
          // The new object's fields are read once in the constructor, in property order.
          receiver = argument(receiver, `ReturnType<typeof ${named.name.expression.text}>`);
        } else if (inline) {
          const source = receiverLiteral(named.literal, checker, fresh, sources, true, fail);
          if (!source) return;
          snapshots.push(source.declaration);
          const snapshot = fresh('ThenSpread');
          receiver = argument(`new ${snapshot}(${source.expression})`, snapshot);
          const copy = [], declarations = [];
          for (const [key, field] of named.fields) {
            if (field.setterOnly) continue;
            declarations.push(`${key}: ${render(field.type)};`);
            copy.push(`this.${key} = source.${key};`);
          }
          snapshots.push(`class ${snapshot} { ${declarations.join(' ')} constructor(source: ${source.name}) { ${copy.join(' ')} } }`);
        }
        for (const [key, field] of named.fields) {
          const read = `${receiver}.${key}`;
          const value = field.setterOnly ? 'undefined' : inline || named.maker ? read : argument(read, render(checker.getBaseTypeOfLiteralType(field.type)));
          spreadTypes.set(key, field.setterOnly ? 'undefined' : render(field.type));
          if (key !== 'then' || !then) fields.set(key, value);
        }
        continue;
      }
      // Snapshot at the argument site. A later initializer may mutate the
      // source, and even a field overwritten later must be read now.
      const source = checker.getTypeAtLocation(prop.expression);
      if (source.isUnion() || source.isClass() || source.getStringIndexType() || source.getNumberIndexType()) return;
      const members = source.getProperties();
      if (!members.length || members.some(member => !validReceiverKey(member.name) || member.name === 'then' && (!then || prop.pos > then.pos)
          || member.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)
          || checker.getTypeOfSymbolAtLocation(member, prop).getCallSignatures().length)) return;
      const snapshot = fresh('ThenSpread');
      const declarations = members.map(m => `${m.name}: ${render(checker.getTypeOfSymbolAtLocation(m, prop))};`);
      const copy = members.map(m => `this.${m.name} = source.${m.name};`);
      const input = argument(`new ${snapshot}(${prop.expression.getText()})`, snapshot);
      for (const m of members) {
        // Read a non-callable then now, before the later method replaces it.
        if (m.name === 'then') continue;
        const previous = fields.get(m.name);
        const read = `${input}.${m.name}`;
        if (previous && m.flags & ts.SymbolFlags.Optional) {
          const bit = fresh('hasField');
          declarations.push(`${bit}: boolean;`);
          copy.push(`this.${bit} = Object.prototype.hasOwnProperty.call(source, ${JSON.stringify(m.name)});`);
          const target = type.getProperty(m.name);
          const optional = target && checker.getTypeOfSymbolAtLocation(target, node).isUnion()
            && checker.getTypeOfSymbolAtLocation(target, node).types.some(t => t.flags & ts.TypeFlags.Undefined);
          fields.set(m.name, `(${input}.${bit} ? ${read}${optional ? '' : '!'} : ${previous})`);
        } else fields.set(m.name, read);
      }
      snapshots.push(`class ${snapshot} { ${declarations.join(' ')} constructor(source: ${render(source)}) { ${copy.join(' ')} } }`);
      continue;
    }
    const key = receiverKey(prop, checker);
    if (!validReceiverKey(key)) return;
    if (!copied.has(prop) && ts.isComputedPropertyName(prop.name) && !ts.isStringLiteralLike(prop.name.expression)) {
      argument(prop.name.expression.getText(), 'string');
    }
    const namedMethod = () => {
      const text = prop.getText();
      const head = text.slice(0, prop.name.getStart() - prop.getStart()) + key;
      const alias = !copied.has(prop) && prop.body && selfAlias(prop.body);
      if (!alias) return head + text.slice(prop.name.end - prop.getStart());
      const open = prop.body.getStart() - prop.getStart() + 1;
      return head + text.slice(prop.name.end - prop.getStart(), open) + alias + text.slice(open);
    };
    if (prop === then) {
      if (getter || ts.isMethodDeclaration(prop)) methods.push(namedMethod());
      else {
        const prefix = method.modifiers?.some(mod => mod.kind === K.AsyncKeyword) ? 'async ' : '';
        const result = method.type ? ': ' + method.type.getText() : '';
        let text = method.body.getText();
        if (lexical) {
          outer = fresh('outerThis');
          const replacement = backReference ? `this.#${outer}!` : outer;
          const start = method.body.getStart();
          const uses = [];
          (function scan(child) {
            if (child.kind === K.ThisKeyword) {
              uses.push(child.getStart() - start);
              const type = checker.getTypeAtLocation(child);
              outerType ??= render(type.isTypeParameter() ? checker.getBaseConstraintOfType(type) ?? type : type);
            }
            else if (!ts.isFunctionLike(child) || ts.isArrowFunction(child)) {
              if (!ts.isClassLike(child)) ts.forEachChild(child, scan);
            }
          })(method.body);
          for (const at of uses.reverse()) text = text.slice(0, at) + replacement + text.slice(at + 4);
        }
        const alias = selfAlias(method.body);
        const body = ts.isBlock(method.body) ? `{${alias}${text.slice(1)}` : `{${alias} return ${text}; }`;
        methods.push(`${prefix}then(${method.parameters.map(p => p.getText()).join(', ')})${result} ${body}`);
      }
      continue;
    }
    if (ts.isMethodDeclaration(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
      fields.delete(key);
      if (ts.isSetAccessorDeclaration(prop)
          && !properties.some(other => ts.isGetAccessorDeclaration(other) && receiverKey(other, checker) === key)) {
        methods.push(`get ${key}(): undefined { return undefined; }`);
      }
      methods.push(namedMethod());
      continue;
    }
    if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) || key === 'then') return;
    const value = prop.initializer ?? prop.name;
    fields.set(key, argument(value.getText(), render(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(value)))));
  }
  const declarations = [], assignments = [];
  // A private field keeps the object out of the receiver's own enumerable properties.
  if (backReference) {
    declarations.push(`#${outer}: ${outerType} | undefined = undefined;`);
    methods.push(`${outer}(value: ${outerType}): void { this.#${outer} = value; }`);
  }
  for (const [key, value] of fields) {
    const field = type.getProperty(key);
    const annotation = field ? render(checker.getTypeOfSymbolAtLocation(field, node)) : spreadTypes.get(key);
    if (!annotation) return;
    declarations.push(`${key}: ${annotation};`);
    assignments.push(`this.${key} = ${value};`);
  }
  const name = fresh('ThenReceiver');
  const start = statement.getStart();
  const constructor = `constructor(${params.join(', ')}) { ${assignments.join(' ')} }`;
  let extra;
  if (backReference) {
    const { owner, constructor, name: key, implicit } = backReference;
    const set = `this.${key}.${outer}(this);`;
    extra = constructor ? { at: constructor.body.end - 1, text: ` ${set} ` }
      : implicit ? { at: owner.members.pos, text: ` constructor(${implicit.map(p => p.text).join(', ')}) { super(${implicit.map(p => p.arg).join(', ')}); ${set} }` }
      : { at: owner.members.pos, text: ` constructor() { ${set} }` };
  }
  // A generic class's receiver takes the class's type parameters.
  const generic = backReference?.owner.typeParameters?.length ? backReference.owner.typeParameters : undefined;
  return { name, start, concise, extra, moduleLevel: ts.isSourceFile(statement.parent), declaration: `${outer && !backReference ? `const ${outer}: ${outerType} = this;\n` : ''}${snapshots.join('\n')}class ${name}${generic ? `<${generic.map(p => p.getText()).join(', ')}>` : ''} { ${declarations.join(' ')} ${constructor} ${methods.join('\n')} }\n`,
    expression: `new ${name}${generic ? `<${generic.map(p => p.name.text).join(', ')}>` : ''}(${args.join(', ')})` };
}

// The method a promise-forwarding class `then` becomes (see `forwardingThen`). The compiler
// finds it by this name (src/transpile.mjs, thenBinding).
export const THEN_PROMISE = '__tsr_thenPromise';

// A query builder's `then(onfulfilled?, onrejected?)` (usually generic) whose body ends by
// forwarding both parameters to a promise: `{ ...; return promise.then(onfulfilled, onrejected); }`,
// or to `super.then` when the base class's then forwards. Returns `{ access, inspected }`: the
// promise expression's access and the parameters the body otherwise only inspects (tests
// whether they are functions, null or undefined), or undefined.
// `superForwards(member)` tells whether `super.then` in the member's class is itself forwarding.
function forwardingThen(member, checker, program, superForwards = () => false) {
  if (!ts.isMethodDeclaration(member) || member.name?.getText() !== 'then'
      || !member.body || member.asteriskToken || member.modifiers?.some(mod => mod.kind === K.StaticKeyword
        || mod.kind === K.AsyncKeyword || mod.kind === K.AbstractKeyword)
      || !member.parameters.length || member.parameters.length > 2
      || member.parameters.some(param => !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken)) return;
  const last = member.body.statements.at(-1);
  const call = last && ts.isReturnStatement(last) && last.expression && ts.skipParentheses(last.expression);
  if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.questionDotToken
      || call.expression.questionDotToken || call.expression.name.text !== 'then') return;
  const toSuper = call.expression.expression.kind === K.SuperKeyword;
  const symbol = checker.getTypeAtLocation(call.expression.expression).getSymbol();
  if (toSuper ? !superForwards(member) : symbol?.name !== 'Promise' || !symbol.declarations?.length
      || !symbol.declarations.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()))) return;
  const params = member.parameters.map(param => checker.getSymbolAtLocation(param.name));
  if (call.arguments.length !== params.length || call.arguments.some((arg, i) =>
    !ts.isIdentifier(arg) || checker.getSymbolAtLocation(arg) !== params[i])) return;
  // No other use of the parameters but tests, no earlier return and no arguments object.
  let plain = true;
  const inspected = [];
  (function scan(node, inFunction, inPlainFunction) {
    if (!plain || call.arguments.includes(node)) return;
    if (ts.isIdentifier(node) && params.includes(checker.getSymbolAtLocation(node))) {
      const found = inspection(node, params.indexOf(checker.getSymbolAtLocation(node)) ? '__tsr_r' : '__tsr_f');
      if (found) inspected.push(found);
      else plain = false;
    }
    if (ts.isIdentifier(node) && node.text === 'arguments' && !inPlainFunction) plain = false;
    if (ts.isReturnStatement(node) && node !== last && !inFunction) plain = false;
    ts.forEachChild(node, child => scan(child, inFunction || ts.isFunctionLike(child),
      inPlainFunction || ts.isFunctionLike(child) && !ts.isArrowFunction(child)));
  })(member.body, false, false);
  return plain ? { access: call.expression, inspected } : undefined;
}

// A use of a callback parameter that only tells whether it is a function, null or undefined
// (a condition, `typeof cb` or a comparison with null or undefined), as the replacement that
// reads the callback's tag instead.
function inspection(node, tag) {
  const outer = node => {
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    return node;
  };
  // Where only the truth of a value counts.
  const condition = node => {
    const use = outer(node);
    const parent = use.parent;
    return ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken
      || (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === use
      || ts.isConditionalExpression(parent) && parent.condition === use || ts.isForStatement(parent) && parent.condition === use
      || ts.isBinaryExpression(parent) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(parent.operatorToken.kind) && condition(parent);
  };
  const at = (node, text) => ({ start: node.getStart(), end: node.end, text });
  if (condition(node)) return at(node, `(${tag} === 2)`);
  const use = outer(node);
  const parent = use.parent;
  if (ts.isTypeOfExpression(parent)) return at(parent, `(${tag} === 2 ? 'function' : ${tag} === 1 ? 'object' : 'undefined')`);
  if (!ts.isBinaryExpression(parent)) return;
  const other = ts.skipParentheses(parent.left === use ? parent.right : parent.left);
  const empty = other.kind === K.NullKeyword ? 1 : ts.isIdentifier(other) && other.text === 'undefined'
    || ts.isVoidExpression(other) && ts.isLiteralExpression(other.expression) ? 0 : undefined;
  if (empty === undefined) return;
  const op = parent.operatorToken.kind;
  if (op === K.EqualsEqualsToken) return at(parent, `(${tag} !== 2)`);
  if (op === K.ExclamationEqualsToken) return at(parent, `(${tag} === 2)`);
  if (op === K.EqualsEqualsEqualsToken) return at(parent, `(${tag} === ${empty})`);
  if (op === K.ExclamationEqualsEqualsToken) return at(parent, `(${tag} !== ${empty})`);
}

// The text from start to end with the replacements made.
function spliced(text, start, end, replacements) {
  let out = '';
  for (const item of [...replacements].sort((a, b) => a.start - b.start)) {
    out += text.slice(start, item.start) + item.text;
    start = item.end;
  }
  return out + text.slice(start, end);
}

// What a promise-forwarding then is passed, as the number its promise method takes: 0 for
// undefined, 1 for null, 2 for a function (await and promise resolution pass functions).
function callbackTag(arg) {
  if (!arg) return '0';
  const bare = ts.skipParentheses(arg);
  if (bare.kind === K.NullKeyword) return '1';
  if (ts.isArrowFunction(bare) || ts.isFunctionExpression(bare)) return '2';
  const name = bare.getText();
  return `(${name} === undefined ? 0 : ${name} === null ? 1 : 2)`;
}

// A call `receiver.then(a, b)` on such a class runs the body up to the promise and forwards the
// callbacks: `receiver.__tsr_thenPromise().then(a, b)`. Evaluating the body before the arguments
// is unobservable only for arguments without effects.
const effectFree = arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) || ts.isIdentifier(arg)
  || arg.kind === K.NullKeyword || ts.isParenthesizedExpression(arg) && effectFree(arg.expression);

function forwardingThens(program, files, checker, edits, fail) {
  const classes = new Map();
  const forwarding = type => {
    for (let base = type; base; base = checker.getBaseTypes(base)[0]) {
      const info = classes.get(base.getSymbol());
      if (info) return info;
      if (!(base.flags & ts.TypeFlags.Object) || !(base.objectFlags & ts.ObjectFlags.ClassOrInterface)) return;
    }
  };
  // A subclass's then that ends with `super.then(onfulfilled, onrejected)` forwards to the
  // promise its base forwards to, so classes are found until no more are.
  const superForwards = member => {
    const base = checker.getBaseTypes(checker.getTypeAtLocation(member.parent))[0];
    return Boolean(base && forwarding(base));
  };
  for (let found = true; found;) {
    found = false;
    for (const file of files) {
      (function visit(node) {
        if (ts.isClassLike(node) && !classes.has(checker.getTypeAtLocation(node).getSymbol())) {
          const then = node.members.find(member => member.name?.getText() === 'then');
          // A local class's then that is not generic stays an ordinary thenable method.
          const info = then && !node.members.some(member => member.name?.getText() === THEN_PROMISE)
            && (ts.isSourceFile(node.parent) || then.typeParameters?.length) && forwardingThen(then, checker, program, superForwards);
          if (info) {
            if (!ts.isSourceFile(node.parent)) fail(then, 'a promise-forwarding then method must belong to a module-level class');
            classes.set(checker.getTypeAtLocation(node).getSymbol(), { then, ...info });
            found = true;
          }
        }
        ts.forEachChild(node, visit);
      })(file);
    }
  }
  if (!classes.size) return false;
  // Every class of the program with a then, for PromiseLike receivers.
  const thenClasses = [];
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassLike(node)) {
        const instance = checker.getTypeAtLocation(node);
        if (checker.getPropertyOfType(instance, 'then')) thenClasses.push(instance);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // The root of the classes a `PromiseLike<T>` receiver may hold, when they all forward and
  // descend from it (as src/transpile.mjs requires to hold the value at all).
  const likeRoot = type => {
    const symbol = type.getSymbol();
    if (symbol?.name !== 'PromiseLike' || !symbol.declarations?.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()))) return;
    const candidates = thenClasses.filter(instance => checker.isTypeAssignableTo(instance, type));
    if (!candidates.length || !candidates.every(instance => forwarding(instance))) return;
    const descends = (instance, ancestor) => {
      for (let current = instance; current; current = checker.getBaseTypes(current)[0]) {
        if (current.getSymbol() === ancestor.getSymbol()) return true;
        if (!(current.objectFlags & ts.ObjectFlags.ClassOrInterface)) return false;
      }
      return false;
    };
    return candidates.filter(top => !candidates.some(other => other !== top && descends(top, other)));
  };
  for (const file of files) {
    (function visit(node) {
      // A subclass replacing then would need its own forwarding body.
      if (ts.isClassLike(node) && !classes.has(checker.getTypeAtLocation(node).getSymbol())
          && node.members.some(member => member.name?.getText() === 'then')) {
        const base = checker.getBaseTypes(checker.getTypeAtLocation(node))[0];
        if (base && forwarding(base)) {
          fail(node, 'a subclass can override a promise-forwarding then method only with another one (ending with super.then(onfulfilled, onrejected) or a promise\'s then)');
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'then'
          && !node.questionDotToken && !node.expression.questionDotToken && node.expression.expression.kind !== K.SuperKeyword) {
        const receiver = checker.getTypeAtLocation(node.expression.expression);
        let type = checker.getNonNullableType(receiver);
        if (type.isTypeParameter()) type = checker.getBaseConstraintOfType(type) ?? type;
        const info = !type.isUnion() && forwarding(checker.getApparentType(type));
        const roots = !info && !receiver.isUnion() && likeRoot(receiver);
        if (roots) {
          // A PromiseLike receiver holds a promise or an instance of the root's family: an
          // instance runs its body up to the promise now, as the call would; a promise is
          // called itself. Both give the promise the method returns.
          const target = ts.skipParentheses(node.expression.expression);
          if (!ts.isIdentifier(target)) fail(node.expression.expression, 'name the PromiseLike receiver of a then call first');
          if (!node.arguments.every(effectFree)) fail(node, 'a promise-forwarding then call needs function, name or null arguments');
          const name = target.text;
          const call = `.then(${node.arguments.map(arg => arg.getText()).join(', ')})`;
          const awaited = checker.typeToString(checker.getAwaitedType(receiver) ?? checker.getAnyType());
          if (roots.some(root => !root.getSymbol()?.valueDeclaration || root.getSymbol().valueDeclaration.getSourceFile() !== file
              || !ts.isSourceFile(root.getSymbol().valueDeclaration.parent))) {
            fail(node, 'a then call on a PromiseLike value needs the classes it may hold declared at the top level of its module');
          }
          const forwarded = `.${THEN_PROMISE}(${callbackTag(node.arguments[0])}, ${callbackTag(node.arguments[1])})${call}`;
          const branches = roots.map(root => `${name} instanceof ${root.getSymbol().name} ? ${name}${forwarded} : `).join('');
          edits.get(file).push({ start: node.getStart(), end: node.end, text: `(${branches}(${name} as Promise<${awaited}>)${call})` });
          return;
        }
        if (info) {
          if (!node.arguments.every(effectFree)) fail(node, 'a promise-forwarding then call needs function, name or null arguments');
          if (receiver.isUnion()) fail(node.expression.expression, 'narrow the receiver of a promise-forwarding then call first');
          const at = node.expression.expression.end;
          edits.get(file).push({ start: at, end: at, text: `.${THEN_PROMISE}(${callbackTag(node.arguments[0])}, ${callbackTag(node.arguments[1])})` });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  let overrides = 0;
  for (const { then, access, inspected } of classes.values()) {
    const file = then.getSourceFile();
    const at = then.getStart();
    // The method returns the promise the body forwards to; TypeScript infers its type.
    edits.get(file).push({ start: at, end: at,
      text: `${THEN_PROMISE}(__tsr_f: number, __tsr_r: number) { void __tsr_f; void __tsr_r; ${
        spliced(file.text, then.body.getStart() + 1, access.expression.end, inspected)}${access.expression.kind === K.SuperKeyword ? `.${THEN_PROMISE}(__tsr_f, __tsr_r)` : ''}; }\n  `, order: -1 });
    // A then that is not generic becomes one (its promise method is what runs), as the
    // compiler instantiates generic methods only where they are called.
    if (!then.typeParameters?.length) {
      const at = then.name.end;
      edits.get(file).push({ start: at, end: at, text: '<__TSR_T = never>' });
    }
    // An overriding then is only reached through its promise method, which overrides the
    // base's: the method itself steps aside (the class still inherits a then for TypeScript).
    const base = checker.getBaseTypes(checker.getTypeAtLocation(then.parent))[0];
    if (base && forwarding(base)) {
      edits.get(file).push({ start: then.name.getStart(), end: then.name.end, text: '__tsr_thenOverride' + overrides++ });
      for (const modifier of then.modifiers ?? []) {
        if (modifier.kind === K.OverrideKeyword) edits.get(file).push({ start: modifier.getStart(), end: modifier.end, text: '' });
      }
    }
  }
  return true;
}

export function rewriteClasses(program, entry, host, fail, originals, instanceHooks = new Map(), classNames = new Map()) {
  const checker = program.getTypeChecker();
  const files = projectModules(program, checker, entry);
  const found = { decorators: false, mixins: false };
  const receivers = new Set();
  const spreadSources = new Map();
  const methodSources = new Set();
  for (const file of files) {
    if (!/@|\baccessor\b|\bclass\b|then/u.test(file.text)) continue;
    (function visit(node) {
      if (ts.isObjectLiteralExpression(node) && (node.properties.some(p => receiverKey(p, checker) === 'then')
          || node.properties.some(ts.isSpreadAssignment) && checker.getTypeAtLocation(node).getProperty('then'))) {
        receivers.add(node);
        for (const prop of node.properties) {
          if (!ts.isSpreadAssignment(prop)) continue;
          const type = checker.getTypeAtLocation(node);
          const awaited = checker.getAwaitedType(type);
          if (!awaited || awaited === type) continue;
          const source = receiverSource(prop, checker, fail);
          if (!source) {
            // Methods the spread would copy from an object the compiler cannot trace to the
            // literal that made it: their receiver and captures are unknown here.
            const from = ts.skipParentheses(prop.expression);
            const spread = checker.getTypeAtLocation(from);
            if (!ts.isObjectLiteralExpression(from) && !spread.isUnion() && spread.getProperties().some(member => member.flags & ts.SymbolFlags.Method
                || member.flags & ts.SymbolFlags.Property && checker.getTypeOfSymbolAtLocation(member, prop).getCallSignatures().length)) {
              fail(prop, `spreading methods from ${from.getText()} into a thenable literal is unsupported: the methods must come from an object literal, a const it initializes, or a call (or a const holding one) of a function returning one, declared at module level or in this function`);
            }
            continue;
          }
          spreadSources.set(prop, source);
          methodSources.add(source.literal);
          receivers.add(source.literal);
        }
      }
      if (ts.isDecorator(node) || node.kind === K.AccessorKeyword) found.decorators = true;
      const moduleConstant = node.parent && ts.isVariableDeclaration(node.parent) && ts.isVariableStatement(node.parent.parent?.parent)
        && ts.isSourceFile(node.parent.parent.parent.parent);
      if (ts.isClassExpression(node) && !moduleConstant
        || ts.isClassDeclaration(node) && !ts.isSourceFile(node.parent)) found.mixins = true;
      if (ts.isHeritageClause(node) && node.types.some(type => !ts.isIdentifier(type.expression)
        && !ts.isPropertyAccessExpression(type.expression))) found.mixins = true;
      ts.forEachChild(node, visit);
    })(file);
  }
  const builtins = [...files].some(file => hasBuiltinSubclasses(file.text));
  const dates = [...files].some(file => hasDateSubclasses(file.text));
  const thens = [...files].some(file => /\bthen\b/u.test(file.text));
  const streams = [...files].some(file => hasStreams(file.text));
  const util = [...files].some(file => hasNodeUtil(file.text));
  const nodeStreams = [...files].some(file => hasNodeStreams(file.text));
  const classValues = [...files].some(file => /\bclass\b/u.test(file.text));
  const errorsReads = [...files].some(file => hasErrorsRead(file.text));
  const nodeModules = [...files].some(file => hasNodeModules(file.text));
  if (!nodeModules && !errorsReads && !found.decorators && !found.mixins && !receivers.size && !builtins && !dates && !thens && !streams && !util && !nodeStreams && !classValues) return undefined;
  const edits = new Map([...files].map(file => [file, []]));
  const runtimeNodes = [];
  const decoratorNodes = [];
  const generatedNames = new Set();
  const erased = new Set();
  // Declarations the rewrite adds (module state for captured variables), which the modules
  // loading at compile time define too.
  const evaluationExtras = new Map();
  let count = 0;
  const fresh = base => {
    let name;
    // Generated classes can also be referenced inside functions. A local with
    // the generated name would shadow the module binding there.
    do name = `${base}_${count++}`; while (generatedNames.has(name) || [...files].some(file => file.identifiers?.has(name)));
    generatedNames.add(name);
    return name;
  };
  // node:util's functions become plain TypeScript (src/node-util.mjs).
  if (util && lowerNodeUtil({ program, checker, files, fail, edits })) {
    // The modules loading at compile time cannot load node:util: they run the rewritten text.
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // node:timers/promises and other Node.js APIs become plain TypeScript (src/node-modules-rewrite.mjs).
  if (nodeModules && lowerNodeModules({ program, checker, files, fail, edits })) {
    // The modules loading at compile time run the rewritten text, as for node:util.
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // The elements of a caught AggregateError's errors are typed (src/aggregate-errors.mjs).
  if (errorsReads && annotateAggregateErrors({ checker, files, edits })) {
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // node:zlib's stream classes become a runtime compiled with the program (src/node-streams.mjs).
  if (nodeStreams && lowerNodeStreams({ program, checker, files, entry, fail, edits })) {
    const sources = originals ?? new Map([...files].map(file => [file.fileName, file.text]));
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Classes extending Promise become classes around a compiled promise
  // (src/promise-subclasses.mjs), whose objects the rest of the rewrite sees as class thenables.
  if ([...files].some(file => hasPromiseSubclasses(file.text)) && lowerPromiseSubclasses({ program, checker, files, fail, edits })) {
    const sources = originals ?? new Map([...files].map(file => [file.fileName, file.text]));
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Class expressions used where they stand are declared before their statements
  // (src/class-expressions.mjs).
  if (classValues && (lowerClassExpressions({ checker, files, edits, fresh, classNames }) || annotateLookalikes({ checker, files, edits }))) {
    // The modules loading at compile time build the same classes by the same names.
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Classes used as constructor values become objects of generated classes (src/constructor-values.mjs).
  // The rewrite is plain TypeScript with the same behavior, which the modules loading at compile
  // time run too.
  const moduleTexts = new Map();
  if (classValues && lowerConstructorValues({ program, checker, files, entry, fail, edits, fresh, classNames, moduleTexts })) {
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
      else if (list.length && moduleTexts.has(file)) {
        // The modules loading at compile time run an earlier text of this module (another rewrite
        // changed it): the generated classes and the objects standing for classes run after it.
        if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
        evaluationExtras.get(file).push(...moduleTexts.get(file).map(part => part.text));
      }
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Classes extending Date extend a generated class holding a Date (src/date-subclasses.mjs).
  if (dates && lowerDateSubclasses({ program, checker, files, fail, edits, fresh })) {
    // The modules loading at compile time run the rewritten text, so their objects have the
    // generated class's private Date.
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  if (!found.decorators && !found.mixins && !receivers.size && !builtins && !thens && !streams && !util) return undefined;
  // Streams the program constructs are classes of a runtime compiled with it (src/streams.mjs).
  if (streams && lowerStreams({ program, checker, files, fail, edits })) {
    const sources = originals ?? new Map([...files].map(file => [file.fileName, file.text]));
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Classes extending Map or Set extend a generated class instead; the rest of the rewrite sees
  // ordinary classes.
  if (builtins && lowerBuiltinSubclasses({ program, checker, files, entry, fail, edits, fresh })) {
    const sources = originals ?? new Map([...files].map(file => [file.fileName, file.text]));
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  const replaced = new Set();
  const wrapped = new Set();
  for (const literal of receivers) {
    if (ts.findAncestor(literal.parent, parent => replaced.has(parent))) continue;
    const result = receiverLiteral(literal, checker, fresh, spreadSources, methodSources.has(literal), fail);
    if (!result) continue;
    const list = edits.get(literal.getSourceFile());
    if (result.concise && !wrapped.has(result.concise)) {
      wrapped.add(result.concise);
      list.push({ start: result.start, end: result.start, text: '{ ', order: -1 });
      list.push({ start: result.start, end: result.start, text: 'return ', order: 1 });
      list.push({ start: result.concise.end, end: result.concise.end, text: '; }', order: 1 });
    }
    list.push({ start: result.start, end: result.start, text: result.declaration });
    if (result.extra) list.push({ start: result.extra.at, end: result.extra.at, text: result.extra.text });
    list.push({ start: literal.getStart(), end: literal.end, text: result.expression });
    replaced.add(literal);
    if (result.moduleLevel && originals && originals.get(literal.getSourceFile().fileName) !== literal.getSourceFile().text) {
      fail(literal, 'a module-level stateful thenable literal is unsupported in a module the compiler also rewrites another way');
    }
  }
  if (replaced.size || thens && forwardingThens(program, files, checker, edits, fail)) {
    // These rewrites are plain TypeScript with the same behavior. The modules loading at
    // compile time run them too, so a module-level receiver is made as a class instance.
    const sources = new Map(originals ?? [...files].map(file => [file.fileName, file.text]));
    for (const [file, list] of edits) {
      if (list.length && sources.get(file.fileName) === file.text) sources.set(file.fileName, applyEdits(file.text, list).text);
    }
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  if (!found.decorators && !found.mixins) return undefined;
  const importer = createImporter({ checker, files, entry, edits, fresh, fail });
  const addImports = () => {
    for (const file of importer.files()) {
      const at = afterImports(file);
      edits.get(file).push({ start: at, end: at, text: importer.importsOf(file).join('\n') + '\n', order: -2 });
    }
  };
  // Local decorators run on each execution of a declaration. Expose those
  // calls to the local-class pass before it moves the class to module scope.
  if (found.decorators && found.mixins && !program.getCompilerOptions().experimentalDecorators
      && lowerLocalDecorators({ checker, files, edits, runtimeNodes, decoratorNodes, importer, fresh, fail, instanceHooks,
        scriptTarget: program.getCompilerOptions().target })) {
    addImports();
    eraseCompileTimeOnly({ checker, entry, files, edits, runtimeNodes, decoratorNodes, erased });
    const sources = originals ?? new Map([...files].map(file => [file.fileName, file.text]));
    const first = rebuild(program, host, edits, evaluationExtras, sources);
    return rewriteClasses(first.program, first.program.getSourceFile(entry.fileName), first.host, fail, sources, instanceHooks, classNames) ?? first.program;
  }
  // Class decorators the mixin lowering replaces by subclasses, and the new names of the classes
  // they decorate.
  const replacements = { decorators: new Set(), names: new Map() };
  lowerMixins({ program, checker, entry, files, fail, edits, fresh, erased, importer, evaluationExtras, replacements, instanceHooks, classNames });
  if (found.decorators) {
    lowerDecorators({ program, checker, entry, files, fail, edits, runtimeNodes, decoratorNodes, generatedNames, evaluationExtras, importer, fresh,
      replacements });
  }
  addImports();
  if (![...edits.values()].some(list => list.length)) return undefined;
  eraseCompileTimeOnly({ checker, entry, files, edits, runtimeNodes, decoratorNodes, erased });
  const last = rebuild(program, host, edits, evaluationExtras, originals);
  // Mixin applications passed or stored as class values (src/constructor-values.mjs left them for
  // now): the classes the mixin lowering wrote are classes like any other.
  if (classNames.get('\0deferred class values')) {
    classNames.delete('\0deferred class values');
    return rewriteClasses(last.program, last.program.getSourceFile(entry.fileName), last.host, fail,
      originals ?? new Map([...files].map(file => [file.fileName, file.text])), instanceHooks, classNames) ?? last.program;
  }
  return last.program;
}

// The declarations each program's modules load with at compile time beyond their text, by file.
const extrasCarried = new WeakMap();

function rebuild(program, host, edits, evaluationExtras, originals) {
  const texts = new Map();
  for (const [file, list] of edits) {
    if (list.length) texts.set(resolve(file.fileName), { ...applyEdits(file.text, list), source: file, origin: file.fileName });
  }
  if (process.env.TS_TO_RUST_DUMP_REWRITE) for (const item of texts.values()) process.stderr.write(`--- ${item.origin}\n${item.text}\n`);
  const sourceFile = sourceFilesOf(program);
  const rewrittenHost = Object.create(host);
  rewrittenHost.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const rewritten = texts.get(resolve(fileName));
    // (An earlier rewrite may have changed the file: the program has it, not the disk.)
    if (!rewritten) return sourceFile(fileName) ?? host.getSourceFile(fileName, languageVersion, onError, shouldCreate);
    rewritten.sourceFile ??= ts.createSourceFile(fileName, rewritten.text, languageVersion, true, ts.ScriptKind.TS);
    setRewrittenOrigin(rewritten.sourceFile, rewritten);
    return rewritten.sourceFile;
  };
  rewrittenHost.readFile = fileName => texts.get(resolve(fileName))?.text ?? sourceFile(fileName)?.text ?? host.readFile(fileName);
  // A rewrite may add a module (src/node-streams-shared.mjs).
  rewrittenHost.fileExists = fileName => texts.has(resolve(fileName)) || Boolean(sourceFile(fileName)) || host.fileExists(fileName);
  serveAddedModules(rewrittenHost, host, texts, program);
  const options = { ...program.getCompilerOptions(), noUnusedLocals: false, noUnusedParameters: false };
  const rewritten = ts.createProgram({ rootNames: program.getRootFileNames(), options, host: rewrittenHost, oldProgram: program });
  noteRewrite(program, rewritten, [...texts.values()].map(item => item.origin));
  // Declarations an earlier pass added for the compile-time load stay.
  const carried = new Map(extrasCarried.get(program) ?? []);
  for (const item of texts.values()) {
    const added = evaluationExtras.get(item.source) ?? [];
    if (added.length) carried.set(item.source.fileName, [...carried.get(item.source.fileName) ?? [], ...added]);
  }
  extrasCarried.set(rewritten, carried);
  setEvaluatedTexts(rewritten, new Map([...evaluatedTextsOf(program) ?? [], ...[...texts.values()].filter(item => item.sourceFile)
    .map(item => [item.sourceFile.fileName, (originals?.get(item.source.fileName) ?? item.source.text)
      + '\n' + (carried.get(item.source.fileName) ?? []).join('\n')])]));
  return { program: rewritten, host: rewrittenHost };
}

// Module-level functions and constants only decorators use run at compile time only: they are
// erased from the compiled program (an ambient declaration remains, for the imports naming
// them). A function or constant run-time code uses (including the functions decorators return,
// which become members) stays.
function eraseCompileTimeOnly({ checker, entry, files, edits, runtimeNodes, decoratorNodes, erased }) {
  const candidates = new Map();
  for (const file of files) {
    for (const statement of file.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
        candidates.set(checker.getSymbolAtLocation(statement.name), statement);
      } else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
          && ts.isIdentifier(statement.declarationList.declarations[0].name)
          && !statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword)) {
        candidates.set(checker.getSymbolAtLocation(statement.declarationList.declarations[0].name), statement);
      }
    }
  }
  const owners = new Map([...candidates].map(([symbol, statement]) => [statement, symbol]));
  const runtime = new Set(runtimeNodes);
  const decorators = new Set(decoratorNodes);
  const edges = new Map();
  const roots = new Set();
  const decorated = new Set();
  for (const file of files) {
    (function visit(node, owner) {
      if (runtime.has(node)) owner = 'runtime';
      else if (decorators.has(node)) owner = 'decorator';
      else if (owners.has(node) && owner === 'runtime') owner = owners.get(node);
      if (erased.has(node)) return;
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)
          && !ts.isImportClause(node.parent) && !ts.isNamespaceImport(node.parent)) {
        let symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        if (symbol && candidates.has(symbol) && !(owners.get(candidates.get(symbol)) === symbol && inName(node, candidates.get(symbol)))) {
          if (owner === 'runtime') roots.add(symbol);
          else if (owner === 'decorator') decorated.add(symbol);
          else {
            if (!edges.has(owner)) edges.set(owner, new Set());
            edges.get(owner).add(symbol);
          }
        }
      }
      ts.forEachChild(node, child => visit(child, owner));
    })(file, 'runtime');
  }
  // The entry's exports are the program's interface: they stay.
  const entrySymbol = checker.getSymbolAtLocation(entry);
  for (const item of entrySymbol ? checker.getExportsOfModule(entrySymbol) : []) {
    roots.add(item.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item);
  }
  const closure = start => {
    const seen = new Set();
    const stack = [...start];
    while (stack.length) {
      const symbol = stack.pop();
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      for (const next of edges.get(symbol) ?? []) stack.push(next);
    }
    return seen;
  };
  const live = closure(roots);
  for (const symbol of closure(decorated)) {
    if (live.has(symbol) || !candidates.has(symbol)) continue;
    const statement = candidates.get(symbol);
    if (erased.has(statement)) continue;
    const file = statement.getSourceFile();
    const exported = statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
    const text = ts.isFunctionDeclaration(statement)
      ? `${exported}declare function ${statement.name.text}(...__tsr_args: any[]): any;`
      : `${exported}declare const ${statement.declarationList.declarations[0].name.text}: any;`;
    // Overload signatures go with the implementation.
    for (const declaration of symbol.declarations ?? []) {
      if (declaration !== statement && ts.isFunctionDeclaration(declaration) && !declaration.body) {
        edits.get(file).push(blank(file.text, declaration.getStart(file), declaration.end));
      }
    }
    // Edits inside the statement (a reference to a class a decorator replaced) go with it.
    const start = statement.getStart(file);
    const list = edits.get(file);
    for (let index = list.length - 1; index >= 0; index--) {
      const edit = list[index];
      if (edit.start >= start && edit.end <= statement.end && edit.start < edit.end) list.splice(index, 1);
    }
    list.push({ start, end: statement.end, text });
  }
}

function inName(node, statement) {
  const name = ts.isFunctionDeclaration(statement) ? statement.name : statement.declarationList.declarations[0].name;
  return node === name;
}
