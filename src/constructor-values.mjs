// Classes as constructor values (`function make<T>(ctor: new () => T): T`, `typeof Animal`
// parameters, arrays and maps of classes).
//
// A class used as a value becomes an object of a generated class standing for it, so it can be
// passed, stored and compared like any object:
//   - a constructor type `new (name: string) => T` becomes the generated generic class
//     `__tsr_Ctor_N<T>`, whose objects have the class's `name`, `__new(name)` (constructing it)
//     and `__test(value)` (`value instanceof` it);
//   - `typeof Animal` becomes a generated class extending `__tsr_Ctor_N<Animal>`, with a method
//     for each static member read, written or called through such a value;
//   - each class passed as such a value has one object per constructor type (a module constant),
//     of a generated class whose methods construct and test that class.
// Then `new ctor(...)` is `ctor.__new(...)`, `x instanceof ctor` is `ctor.__test(x)`, `ctor.name`
// reads the name and `ctor === Dog` compares the objects, which are made once, as JavaScript's
// classes are. The rewrite is plain TypeScript with the same behavior, so the modules loading at
// compile time run it too.
import ts from 'typescript';
import { afterImports } from './rewrite-imports.mjs';
import { emitNode } from './source-edits.mjs';
import { dirname, relative } from 'node:path';

const K = ts.SyntaxKind;
// Generic types whose type arguments hold values (a constructor type there is rewritten).
const HOLDERS = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Record', 'Promise', 'Partial', 'Readonly']);

export function lowerConstructorValues({ program, checker, files, fail, edits, fresh }) {
  if (![...files].some(file => /\bclass\b/u.test(file.text))) return false;
  const isLibrary = node => program.isSourceFileDefaultLibrary(node.getSourceFile()) || node.getSourceFile().isDeclarationFile;
  const aliased = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  // ---- Module-level classes: by the symbol naming them and by the symbol of their static side.
  const classes = new Map();
  const byStatic = new Map();
  for (const file of files) {
    for (const statement of file.statements) {
      let node;
      let name;
      if (ts.isClassDeclaration(statement) && statement.name && !statement.modifiers?.some(m => m.kind === K.DeclareKeyword)) {
        node = statement;
        name = statement.name;
      } else if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const
          && statement.declarationList.declarations.length === 1) {
        const declaration = statement.declarationList.declarations[0];
        let init = declaration.initializer;
        while (init && ts.isParenthesizedExpression(init)) init = init.expression;
        if (init && ts.isClassExpression(init) && ts.isIdentifier(declaration.name)) {
          node = init;
          name = declaration.name;
        }
      }
      if (!node) continue;
      const info = { node, name: name.text, file, symbol: checker.getSymbolAtLocation(name) };
      classes.set(info.symbol, info);
      byStatic.set(node.symbol ?? info.symbol, info);
    }
  }
  // Classes declared in functions (src/local-classes.mjs): each run of the declaration makes a
  // new class, so the object standing for one is made next to it, by each run.
  for (const file of files) {
    (function visit(node, inFunction) {
      if (inFunction && (ts.isClassDeclaration(node) && node.name || ts.isClassExpression(node)) && !classes.has(node.symbol)) {
        let statement = node;
        let name = node.name;
        if (ts.isClassExpression(node)) {
          let outer = node;
          while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
          const declaration = outer.parent;
          if (ts.isVariableDeclaration(declaration) && declaration.initializer === outer && ts.isIdentifier(declaration.name)
              && declaration.parent.flags & ts.NodeFlags.Const && declaration.parent.declarations.length === 1
              && ts.isVariableStatement(declaration.parent.parent)) {
            statement = declaration.parent.parent;
            name = declaration.name;
          } else {
            name = undefined;
          }
        }
        if (name && (ts.isBlock(statement.parent) || ts.isCaseClause(statement.parent) || ts.isDefaultClause(statement.parent))) {
          const symbol = checker.getSymbolAtLocation(name);
          classes.set(symbol, { node, name: name.text, file, symbol, local: true, statement });
        }
      }
      ts.forEachChild(node, child => visit(child, inFunction || ts.isFunctionLike(node)));
    })(file, false);
  }
  if (!classes.size) return false;
  const classOfSymbol = symbol => classes.get(aliased(symbol));
  const classNamed = node => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    const symbol = checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name);
    return classOfSymbol(symbol);
  };
  const isFunctionClass = type => {
    const declaration = type?.symbol?.valueDeclaration;
    return Boolean(declaration && ts.isClassLike(declaration) && ts.findAncestor(declaration.parent, ts.isFunctionLike));
  };

  // ---- Code that other rewrites own: decorators (and functions used as decorators), mixins
  // (functions declaring a class that extends one of their parameters) and `this` parameters.
  const excluded = new Set();
  const decoratorSymbols = new Set();
  for (const file of files) {
    if (!file.text.includes('@')) continue;
    (function visit(node) {
      if (ts.isDecorator(node)) {
        excluded.add(node);
        let callee = node.expression;
        while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
        if (ts.isCallExpression(callee)) callee = callee.expression;
        const symbol = ts.isIdentifier(callee) ? aliased(checker.getSymbolAtLocation(callee)) : undefined;
        if (symbol) decoratorSymbols.add(symbol);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  for (const symbol of decoratorSymbols) {
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isVariableDeclaration(declaration) && declaration.initializer) excluded.add(declaration.initializer);
      else excluded.add(declaration);
    }
  }
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassLike(node)) {
        const heritage = node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
        const base = heritage && ts.isIdentifier(heritage.expression) ? checker.getSymbolAtLocation(heritage.expression) : undefined;
        const declaration = base?.valueDeclaration;
        if (declaration && ts.isParameter(declaration)) excluded.add(declaration.parent);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  const isExcluded = node => Boolean(ts.findAncestor(node, ancestor => excluded.has(ancestor)));

  // ---- Families: what a constructor type becomes.
  const bases = new Map();
  const statics = new Map();
  const signatureOf = (type, node) => {
    const signatures = type.getConstructSignatures();
    if (signatures.length !== 1) fail(node, 'a constructor type with overloaded construct signatures is unsupported');
    return signatures[0];
  };
  const typeText = (type, node) => {
    const text = checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
    if (/\bimport\(|typeof |\{|=>/u.test(text)) fail(node, `unsupported type in a constructor type: ${text}`);
    return text;
  };
  // The generic class for construct signature `signature` (abstract constructor types share it:
  // an abstract class's object throws if constructed, which TypeScript rules out).
  const baseFor = (signature, node) => {
    const parameters = signature.getParameters().map((parameter, index) => {
      const declaration = parameter.valueDeclaration;
      if (!declaration || !ts.isParameter(declaration)) fail(node, 'unsupported constructor type parameters');
      const type = checker.getTypeOfSymbolAtLocation(parameter, declaration);
      if (typeUsesParameters(type)) fail(declaration, 'a constructor type whose parameters use type parameters is unsupported');
      const rest = Boolean(declaration.dotDotDotToken);
      if (rest && type.flags & ts.TypeFlags.Any || rest && checker.isArrayType(type) && checker.getTypeArguments(type)[0]?.flags & ts.TypeFlags.Any) {
        fail(declaration, 'a constructor type with `...args: any[]` is unsupported (declare the constructor parameters)');
      }
      const optional = !rest && Boolean(declaration.questionToken || declaration.initializer);
      return { rest, optional, type: typeText(type, declaration), name: `p${index}` };
    });
    const key = parameters.map(p => (p.rest ? '...' : '') + (p.optional ? '?' : '') + p.type).join(', ');
    let base = bases.get(key);
    if (!base) {
      base = { name: fresh('__tsr_Ctor'), parameters };
      bases.set(key, base);
    }
    return base;
  };
  const typeUsesParameters = type => {
    if (type.flags & ts.TypeFlags.TypeParameter) return true;
    if (type.isUnionOrIntersection()) return type.types.some(typeUsesParameters);
    if (type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference) return checker.getTypeArguments(type).some(typeUsesParameters);
    return false;
  };
  const staticFor = (info, node) => {
    let family = statics.get(info);
    if (family) return family;
    if (info.node.typeParameters?.length) fail(node, `a generic class as a value (typeof ${info.name}) is unsupported`);
    const type = checker.getTypeOfSymbol(info.symbol);
    family = { name: fresh(`__tsr_${info.name}_class`), info, base: baseFor(signatureOf(type, node), node), instance: info.name,
      members: new Map(), static: true };
    statics.set(info, family);
    return family;
  };
  // The family of a value of type `type` (undefined: not a constructor value this rewrite owns).
  const familyOf = (type, node) => {
    if (!type) return undefined;
    if (type.isUnion()) {
      const parts = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));
      if (parts.length === type.types.length) {
        const families = parts.map(part => familyOf(part, node));
        if (families.every(family => !family)) return undefined;
        fail(node, 'a union of constructor types is unsupported (declare one constructor type)');
      }
      if (parts.length !== 1) return undefined;
      type = parts[0];
    }
    if (!(type.flags & ts.TypeFlags.Object) || !type.getConstructSignatures().length || type.getCallSignatures().length) return undefined;
    const info = type.symbol && byStatic.get(type.symbol);
    if (info) return staticFor(info, node);
    if (isFunctionClass(type)) return undefined;
    const declarations = type.symbol?.declarations ?? [];
    if (!declarations.length || declarations.some(isLibrary)) return undefined;
    if (!declarations.every(declaration => ts.isConstructorTypeNode(declaration) || ts.isTypeLiteralNode(declaration))) return undefined;
    if (checker.getPropertiesOfType(type).length) fail(node, 'a constructor type with properties is unsupported (use typeof of a class)');
    const signature = signatureOf(type, node);
    const instance = signature.getReturnType();
    return { base: baseFor(signature, node), instanceType: instance };
  };
  const familyText = (family, node, inScope) => {
    if (family.static) return family.name;
    const instance = family.instanceType;
    const text = inScope ?? checker.typeToString(instance, node, ts.TypeFormatFlags.NoTruncation);
    return `${family.base.name}<${text}>`;
  };
  const sameFamily = (a, b) => a === b || Boolean(a && b && !a.static && !b.static && a.base === b.base
    && checker.typeToString(a.instanceType) === checker.typeToString(b.instanceType));
  // Whether a value of family `from` can be used as one of family `to`.
  const fits = (from, to) => sameFamily(from, to) || Boolean(from?.static && !to.static && from.base === to.base
    && checker.typeToString(to.instanceType) === from.instance);

  // ---- The objects standing for classes: one per class and family.
  const objects = new Map();
  const objectFor = (info, family, site) => {
    if (info.node.typeParameters?.length) fail(site, `a generic class as a value (${info.name}) is unsupported`);
    const instance = family.static ? family.instance : checker.typeToString(family.instanceType, undefined, ts.TypeFormatFlags.NoTruncation);
    if (!family.static && !classInstanceText(family.instanceType)) {
      fail(site, `the instance type of a constructor type must be a class (here ${instance})`);
    }
    const expected = family.static ? family.info : classes.get(family.instanceType.symbol) ?? byStatic.get(family.instanceType.symbol);
    if (expected && !chainOf(info).includes(expected)) fail(site, `${info.name} is not ${expected.name} or a class extending it`);
    if (!family.static && typeUsesParameters(family.instanceType)) fail(site, 'a class passed for a constructor type whose instance type uses type parameters of the enclosing code is unsupported');
    if (info.node.members.some(member => member.name && ts.isIdentifier(member.name) && member.name.text === 'name'
        && member.modifiers?.some(m => m.kind === K.StaticKeyword))) fail(site, `${info.name} as a value: a static member named name is unsupported`);
    const key = `${family.static ? family.name : family.base.name + '<' + instance + '>'}\0${info.name}\0${info.file.fileName}\0${info.node.pos}`;
    let object = objects.get(key);
    if (!object) {
      object = { info, family, instance, className: fresh(info.ref ?? info.name), name: fresh(`__tsr_${info.ref ?? info.name}`) };
      objects.set(key, object);
    }
    return object;
  };
  const classInstanceText = type => Boolean(type.symbol && classes.get(type.symbol) || byStatic.get(type.symbol));
  const chainOf = info => {
    const chain = [];
    for (let current = info; current && !chain.includes(current);) {
      chain.push(current);
      const heritage = current.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      current = heritage && classNamed(heritage.expression);
    }
    return chain;
  };
  const rootOf = info => {
    const seen = new Set();
    for (let current = info; ;) {
      seen.add(current);
      const heritage = current.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      const base = heritage && classNamed(heritage.expression);
      if (!base || seen.has(base)) return current;
      current = base;
    }
  };

  // ---- Where a class value goes: the family its context expects.
  const contextFamily = site => {
    let outer = site;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken,
      K.ExclamationEqualsToken].includes(parent.operatorToken.kind)) {
      const other = parent.left === outer ? parent.right : parent.left;
      return familyOf(checker.getTypeAtLocation(other), other) ?? 'none';
    }
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(outer)) {
      const signature = checker.getResolvedSignature(parent);
      const declaration = signature?.getDeclaration();
      const index = parent.arguments.indexOf(outer);
      const parameter = declaration?.parameters?.[Math.min(index, declaration.parameters.length - 1)];
      if (parameter?.type && ts.isTypeReferenceNode(parameter.type) && !isLibrary(declaration)) {
        const declared = checker.getTypeFromTypeNode(parameter.type);
        // A parameter typed by a type parameter (`Base: TBase`) takes the class itself (mixins).
        if (declared.flags & ts.TypeFlags.TypeParameter) return 'skip';
      }
      if (!parameter) return 'none';
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === outer && !parent.type) return 'own';
    const contextual = checker.getContextualType(outer);
    return contextual ? familyOf(contextual, site) ?? 'none' : 'none';
  };

  // ---- Scan: constructor type nodes and class values.
  const typeNodes = new Map();
  const valueSites = new Map();
  const returnedClasses = new Map();
  let any = false;
  const isValueTypePosition = node => {
    let current = node;
    for (;;) {
      const parent = current.parent;
      if (ts.isParenthesizedTypeNode(parent) || ts.isUnionTypeNode(parent) || ts.isArrayTypeNode(parent)
          || ts.isTypeOperatorNode(parent) && parent.operator === K.ReadonlyKeyword || ts.isTupleTypeNode(parent)
          || ts.isNamedTupleMember(parent) || ts.isOptionalTypeNode(parent)) {
        current = parent;
        continue;
      }
      if (ts.isTypeReferenceNode(parent) && parent.typeArguments?.includes(current)) {
        const symbol = aliased(checker.getSymbolAtLocation(parent.typeName));
        const declarations = symbol?.declarations ?? [];
        if (declarations.length && declarations.every(isLibrary) ? HOLDERS.has(symbol.name)
          : declarations.some(d => ts.isClassDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d))) {
          current = parent;
          continue;
        }
        return false;
      }
      if (ts.isParameter(parent)) return parent.type === current && !(ts.isIdentifier(parent.name) && parent.name.text === 'this');
      if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent)) return parent.type === current;
      if (ts.isFunctionLike(parent)) return parent.type === current && !ts.isConstructorTypeNode(parent);
      if ((ts.isNewExpression(parent) || ts.isCallExpression(parent)) && parent.typeArguments?.includes(current)) return true;
      if (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isTypeAssertionExpression(parent)) return true;
      if (ts.isTypeAliasDeclaration(parent) && parent.type === current) return false;
      return false;
    }
  };
  for (const file of files) {
    (function visit(node) {
      if (excluded.has(node)) return;
      if (ts.isTypeParameterDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)
          || ts.isExportDeclaration(node) || ts.isHeritageClause(node)) return;
      if ((ts.isConstructorTypeNode(node) || ts.isTypeQueryNode(node) || ts.isTypeReferenceNode(node) || ts.isTypeLiteralNode(node))
          && isValueTypePosition(node)) {
        const family = familyOf(checker.getTypeFromTypeNode(node), node);
        if (family) {
          typeNodes.set(node, family);
          any = true;
          return;
        }
      }
      if (ts.isClassExpression(node) && !isExcluded(node) && ts.findAncestor(node.parent, ts.isFunctionLike)) {
        // `return class { ... }` from a function declared to return a constructor type.
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const holder = outer.parent;
        const returned = ts.isReturnStatement(holder) ? holder : ts.isArrowFunction(holder) && holder.body === outer ? outer : undefined;
        const contextual = returned && checker.getContextualType(outer);
        const family = contextual && familyOf(contextual, node);
        if (family && !family.static) {
          const info = { node, name: node.name?.text ?? '', ref: node.name?.text ?? fresh('Class'), file, symbol: node.symbol, local: true,
            statement: returned, returned: true };
          returnedClasses.set(returned, { info, family });
          any = true;
        }
      }
      if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && isValueSite(node)) {
        const info = classNamed(node);
        if (info) {
          let family = contextFamily(node);
          // A class in a function as its own value (`typeof Dog`) stays with src/local-classes.mjs.
          if (info.local && (family === 'own' || family?.static)) family = 'skip';
          // Where no constructor type is expected (`'abx'.search(Pattern)`, a species getter), the
          // class stays as written: the lowering compiles or rejects that use as before.
          if (family === 'none') family = 'skip';
          if (family !== 'skip') {
            valueSites.set(node, { info, family });
            any = true;
          }
          return;
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // Values of a constructor type held in variables, parameters, elements...
  const valueFamily = node => {
    if (classNamed(node)) return undefined;
    return familyOf(checker.getTypeAtLocation(node), node);
  };
  if (!any) return false;

  // ---- Rewrite. `uses`: the generated names each module's rewritten text uses.
  const uses = new Map();
  const use = (file, item) => {
    if (!uses.has(file)) uses.set(file, new Set());
    uses.get(file).add(item);
  };
  const stableText = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    return ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isPropertyAccessExpression(node) && stableText(node.expression);
  };
  const instanceTextOf = family => family.static ? family.instance : checker.typeToString(family.instanceType, undefined, ts.TypeFormatFlags.NoTruncation);
  const memberOf = (family, key, node) => {
    const info = family.info;
    const symbol = checker.getPropertyOfType(checker.getTypeOfSymbol(info.symbol), key);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || key === 'prototype') fail(node, `${info.name} has no static member ${key} to read through a class value`);
    let member = family.members.get(key);
    if (!member) {
      const method = ts.isMethodDeclaration(declaration);
      const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      member = { key, method, read: false, write: false, declaration, symbol };
      if (method) {
        const signatures = type.getCallSignatures();
        if (signatures.length !== 1 || declaration.typeParameters?.length) fail(node, `the static method ${key} must have one non-generic signature to be called through a class value`);
        member.signature = signatures[0];
      } else {
        member.type = typeText(type, node);
      }
      family.members.set(key, member);
    }
    return member;
  };
  const rewrite = (file, node) => {
    const emit = child => emitNode(child, grand => rewrite(file, grand));
    if (typeNodes.has(node)) {
      const family = typeNodes.get(node);
      use(file, family.static ? family : family.base);
      if (family.static) return family.name;
      // The instance type as written, where the node is (its names are in scope there).
      let written;
      if (ts.isConstructorTypeNode(node)) written = emit(node.type);
      return familyText(family, node, written);
    }
    if (returnedClasses.has(node)) {
      const { info, family } = returnedClasses.get(node);
      const object = objectFor(info, family, info.node);
      object.inline = true;
      let text = emitNode(info.node, child => child === info.node ? undefined : rewrite(file, child));
      if (!info.node.name) text = `class ${info.ref}` + text.slice('class'.length);
      const statements = `${text}\n${objectText(object)}\nreturn ${object.name};`;
      return ts.isReturnStatement(node) && ts.isBlock(node.parent) ? statements : `{ ${statements} }`;
    }
    if (valueSites.has(node)) {
      const { info, family } = valueSites.get(node);
      let target = family;
      if (target === 'own') target = staticFor(info, node);
      if (target === 'none' || !target) {
        fail(node, `a class used as a value needs a constructor type where it goes (new (...) => T or typeof ${info.name}): annotate the parameter, variable or field`);
      }
      const object = objectFor(info, target, node);
      use(file, object);
      const name = object.name;
      return ts.isShorthandPropertyAssignment(node.parent) ? `${node.getText(file)}: ${name}` : name;
    }
    if (ts.isNewExpression(node)) {
      const family = valueFamily(node.expression);
      if (family) {
        return `${emit(node.expression)}.__new(${(node.arguments ?? []).map(emit).join(', ')})`;
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword) {
      const family = valueFamily(node.right);
      if (family) {
        if (!stableText(node.right)) fail(node.right, 'instanceof of a class value needs a variable, `this` or a property of them on the right');
        if (!stableText(node.left) && !ts.isNewExpression(node.left) && !ts.isCallExpression(node.left)) fail(node.left, 'unsupported instanceof operand');
        const operand = checker.getTypeAtLocation(node.left);
        const operandClass = operand.symbol && classes.get(operand.symbol);
        if (!operandClass && !(operand.flags & ts.TypeFlags.TypeParameter)) {
          fail(node.left, 'instanceof of a class value needs an object of a class on the left');
        }
        return `${emit(node.right)}.__test(${emit(node.left)} as ${family.static ? family.instance : checker.typeToString(family.instanceType, node, ts.TypeFormatFlags.NoTruncation)})`;
      }
    }
    if (ts.isTypeOfExpression(node) && valueFamily(node.expression)) {
      if (!stableText(node.expression)) fail(node, 'typeof of a class value needs a variable, `this` or a property of them');
      return "'function'";
    }
    if (ts.isPropertyAccessExpression(node) && !classNamed(node)) {
      const family = valueFamily(node.expression);
      if (family) {
        const key = node.name.text;
        if (key === 'name') {
          if (isWritten(node)) fail(node, 'a class value\'s name cannot be assigned');
          return `${emit(node.expression)}.name`;
        }
        if (!family.static) fail(node.name, `a class value of a constructor type has no member ${key} (only name, new and instanceof)`);
        const member = memberOf(family, key, node.name);
        const receiver = emit(node.expression);
        const parent = node.parent;
        if (member.method) {
          if (!ts.isCallExpression(parent) || parent.expression !== node) fail(node, 'a static method of a class value must be called directly');
          return undefined;
        }
        if (ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)) {
          return undefined;
        }
        if (isWritten(node)) fail(node, `unsupported update of the static ${key} through a class value (assign it with =)`);
        member.read = true;
        return `${receiver}.__get_${key}()`;
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !classNamed(node.expression)) {
      const family = valueFamily(node.expression.expression);
      if (family?.static) {
        const member = memberOf(family, node.expression.name.text, node.expression.name);
        if (member.method) {
          return `${emit(node.expression.expression)}.__call_${member.key}(${node.arguments.map(emit).join(', ')})`;
        }
      }
    }
    if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && ts.isAssignmentOperator(node.operatorToken.kind)
        && !classNamed(node.left)) {
      const family = valueFamily(node.left.expression);
      if (family?.static && node.left.name.text !== 'name') {
        const member = memberOf(family, node.left.name.text, node.left.name);
        if (member.method) fail(node, 'assigning a static method through a class value is unsupported');
        if (node.operatorToken.kind !== K.EqualsToken) {
          if (!stableText(node.left.expression)) fail(node, 'a compound assignment of a static through a class value needs a variable receiver');
          member.read = true;
        }
        member.write = true;
        member.writeSite ??= node;
        const receiver = emit(node.left.expression);
        const value = node.operatorToken.kind === K.EqualsToken ? emit(node.right)
          : `${receiver}.__get_${member.key}() ${node.operatorToken.getText(file).slice(0, -1)} (${emit(node.right)})`;
        return `${receiver}.__set_${member.key}(${value})`;
      }
    }
    // Any other use of a constructor value: passed on, kept, returned or compared.
    if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node))
        && !isTypeName(node) && !isDeclarationName(node)) {
      const family = valueFamily(node);
      if (family) {
        checkFlow(node, family);
        return undefined;
      }
    }
    return undefined;
  };
  const checkFlow = (node, family) => {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent) || ts.isNonNullExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isCallExpression(parent) && parent.expression === outer) fail(node, 'a class value cannot be called without new');
    if (ts.isTemplateSpan(parent) || ts.isSpreadElement(parent) || ts.isElementAccessExpression(parent) && parent.expression === outer) {
      fail(node, 'unsupported use of a class value');
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === outer) return;
    if (ts.isBinaryExpression(parent) && ![K.EqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.QuestionQuestionToken,
      K.BarBarToken, K.AmpersandAmpersandToken, K.InstanceOfKeyword, K.QuestionQuestionEqualsToken].includes(parent.operatorToken.kind)) {
      fail(node, 'unsupported operator on a class value');
    }
    if (ts.isVariableDeclaration(parent) && !parent.type) return;
    if (ts.isBinaryExpression(parent) && [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind)) {
      const other = parent.left === outer ? parent.right : parent.left;
      const otherFamily = valueFamily(other);
      if (otherFamily && !fits(family, otherFamily) && !fits(otherFamily, family)) fail(parent, 'comparing class values of different constructor types is unsupported');
      return;
    }
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(outer)) {
      const declaration = checker.getResolvedSignature(parent)?.getDeclaration();
      if (!declaration || isLibrary(declaration)) {
        if (!(ts.isPropertyAccessExpression(parent.expression) && ['push', 'unshift', 'set', 'add', 'includes', 'indexOf', 'has', 'delete', 'get']
          .includes(parent.expression.name.text))) fail(node, 'a class value cannot be passed to a built-in function');
      }
    }
    const contextual = checker.getContextualType(outer);
    const target = contextual && familyOf(contextual, node);
    if (target && !fits(family, target)) fail(node, 'converting a class value between different constructor types is unsupported');
  };
  for (const file of files) {
    (function visit(node) {
      if (excluded.has(node)) return;
      if (ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      const replaced = rewrite(file, node);
      if (replaced !== undefined) {
        if (replaced !== node.getText(file)) edits.get(file).push({ start: node.getStart(file), end: node.end, text: replaced });
        return;
      }
      ts.forEachChild(node, visit);
    })(file);
  }

  // ---- The generated classes. An object standing for a class is made in the module declaring
  // the class (or next to the declaration of a class in a function), a `typeof` class in the
  // module declaring that class, and the generic classes in a module that the others can import
  // without a cycle while the modules load.
  const placed = new Map();
  const put = (file, text, at) => {
    if (!placed.has(file)) placed.set(file, []);
    placed.get(file).push({ text, at });
  };
  const hosts = new Set([...objects.values()].filter(object => !object.info.local).map(object => object.info.file));
  for (const object of objects.values()) if (object.info.local) hosts.add(object.info.file);
  for (const family of statics.values()) hosts.add(family.info.file);
  const imports = file => {
    const out = new Set();
    for (const statement of file.statements) {
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier;
      const target = specifier && ts.isStringLiteral(specifier) && checker.getSymbolAtLocation(specifier)?.valueDeclaration;
      if (target && files.has(target)) out.add(target);
    }
    return out;
  };
  const reaches = (from, to) => {
    const seen = new Set();
    const stack = [...imports(from)];
    while (stack.length) {
      const file = stack.pop();
      if (file === to) return true;
      if (seen.has(file)) continue;
      seen.add(file);
      stack.push(...imports(file));
    }
    return false;
  };
  const usedFiles = new Set([...typeNodes.keys(), ...valueSites.keys()].map(node => node.getSourceFile()));
  const home = hosts.size <= 1 ? [...hosts][0] ?? [...usedFiles][0]
    : [...hosts].find(file => [...hosts].every(other => other === file || !reaches(file, other)));
  if (!home) {
    fail([...valueSites.keys()][0] ?? [...typeNodes.keys()][0], 'the modules declaring classes used as constructor values import each other (a cycle), which is unsupported');
  }
  for (const base of bases.values()) base.home = home;
  for (const family of statics.values()) family.home = family.info.file;
  for (const object of objects.values()) object.home = object.info.file;
  const exported = item => item.home && [...uses].some(([file, set]) => file !== item.home && set.has(item)) ? 'export ' : '';
  for (const base of bases.values()) {
    put(home, `${exported(base)}abstract class ${base.name}<T> { constructor(readonly name: string) {}`
      + ` abstract __new(${parameterList(base)}): T;`
      + ' abstract __test(value: T): boolean; }');
  }
  for (const family of statics.values()) {
    const members = [];
    for (const member of family.members.values()) {
      if (member.method) {
        members.push(`abstract __call_${member.key}(${signatureParameters(member.signature, member.declaration)}): ${returnText(member.signature, member.declaration)};`);
      } else {
        if (member.read || member.write) members.push(`abstract __get_${member.key}(): ${member.type};`);
        if (member.write) members.push(`abstract __set_${member.key}(value: ${member.type}): ${member.type};`);
      }
    }
    use(family.home, family.base);
    put(family.home, `${exported(family)}abstract class ${family.name} extends ${family.base.name}<${family.instance}> { ${members.join(' ')} }`);
  }
  for (const object of objects.values()) {
    use(object.home, object.family.static ? object.family : object.family.base);
    if (object.inline) continue;
    const text = objectText(object, object.info.local ? '' : exported(object));
    if (object.info.local) put(object.info.file, '\n' + text, object.info.statement.end);
    else put(object.home, text);
  }
  // Imports of the generated names other modules use.
  for (const [file, set] of uses) {
    const names = [...set].filter(item => item.home && item.home !== file);
    const byHome = new Map();
    for (const item of names) {
      if (!byHome.has(item.home)) byHome.set(item.home, []);
      byHome.get(item.home).push(item.name);
    }
    for (const [target, list] of byHome) {
      let specifier = relative(dirname(file.fileName), target.fileName).replace(/\\/gu, '/').replace(/\.(m|c)?tsx?$/u, '');
      if (!specifier.startsWith('.')) specifier = './' + specifier;
      put(file, `import { ${[...new Set(list)].join(', ')} } from ${JSON.stringify(specifier)};`, undefined, -3);
    }
  }
  for (const [file, list] of placed) {
    const top = list.filter(item => item.at === undefined).map(item => item.text);
    if (top.length) {
      const at = afterImports(file);
      edits.get(file).push({ start: at, end: at, text: top.join('\n') + '\n', order: -1 });
    }
    for (const item of list.filter(entry => entry.at !== undefined)) {
      edits.get(file).push({ start: item.at, end: item.at, text: item.text, order: 1 });
    }
  }
  return true;

  // The class of the object standing for class `object.info` as a value of `object.family`, and
  // the object.
  function objectText(object, exportText = '') {
    const { info, family, instance } = object;
    const base = family.base;
    const ref = info.ref ?? info.name;
    const heritage = family.static ? family.name : `${base.name}<${instance}>`;
    const members = [`constructor() { super(${JSON.stringify(info.name)}); }`];
    const own = (info.returned ? checker.getTypeAtLocation(info.node) : checker.getTypeOfSymbol(info.symbol)).getConstructSignatures()[0];
    const accepted = own ? own.getParameters().length : 0;
    const restOwn = own?.getDeclaration()?.parameters?.some(p => p.dotDotDotToken);
    const args = base.parameters.filter((p, index) => restOwn || index < accepted).map(p => (p.rest ? '...' : '') + p.name);
    if (info.node.modifiers?.some(m => m.kind === K.AbstractKeyword)) {
      members.push(`__new(${parameterList(base)}): ${instance} { throw new TypeError('Cannot construct an abstract class'); }`);
    } else {
      members.push(`__new(${parameterList(base)}): ${instance} { return new ${ref}(${args.join(', ')}); }`);
    }
    members.push(`__test(value: ${instance}): boolean { const object: ${rootOf(info).name} = value; return object instanceof ${ref}; }`);
    if (family.static) {
      for (const member of family.members.values()) {
        if (member.method) {
          const parameters = member.declaration.parameters.map((p, index) => `${p.dotDotDotToken ? '...' : ''}a${index}`);
          members.push(`__call_${member.key}(${signatureParameters(member.signature, member.declaration)}): ${returnText(member.signature, member.declaration)} { return ${ref}.${member.key}(${parameters.join(', ')}); }`);
        } else {
          if (member.read || member.write) members.push(`__get_${member.key}(): ${member.type} { return ${ref}.${member.key}; }`);
          if (member.write) {
            // JavaScript gives the subclass a property of its own, which compiled classes do not have.
            if (!info.node.members.some(m => m.name?.getText() === member.key && m.modifiers?.some(x => x.kind === K.StaticKeyword))) {
              fail(member.writeSite, `assigning the static ${member.key} through a class value that may be ${info.name}, which inherits it, is unsupported`);
            }
            members.push(`__set_${member.key}(value: ${member.type}): ${member.type} { ${ref}.${member.key} = value; return value; }`);
          }
        }
      }
    }
    return `class ${object.className} extends ${heritage} { ${members.join(' ')} }\n${exportText}const ${object.name} = new ${object.className}();`;
  }

  function parameterList(base) {
    return base.parameters.map(p => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
  }
  function signatureParameters(signature, declaration) {
    return declaration.parameters.map((p, index) => {
      const type = checker.getTypeAtLocation(p);
      return `${p.dotDotDotToken ? '...' : ''}a${index}${p.questionToken || p.initializer ? '?' : ''}: ${typeText(type, p)}`;
    }).join(', ');
  }
  function returnText(signature, declaration) {
    return typeText(signature.getReturnType(), declaration);
  }
  function isValueSite(node) {
    const parent = node.parent;
    if (!parent || isExcluded(node)) return false;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(parent) && parent.expression === node && !classNamed(parent)) return false;
    if (ts.isPropertyAccessExpression(node) && !ts.isIdentifier(node.expression)) return false;
    if (isTypeName(node)) return false;
    if (isDeclarationName(node)) return false;
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
        || ts.isExportAssignment(parent)) return false;
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const holder = outer.parent;
    if (ts.isNewExpression(holder) && holder.expression === outer) return false;
    if (ts.isPropertyAccessExpression(holder) && holder.expression === outer) return false;
    if (ts.isElementAccessExpression(holder) && holder.expression === outer) return false;
    if (ts.isExpressionWithTypeArguments(holder)) return false;
    if (ts.isBinaryExpression(holder) && holder.operatorToken.kind === K.InstanceOfKeyword && holder.right === outer) return false;
    if (ts.isTypeOfExpression(holder) || ts.isDecorator(holder)) return false;
    if (ts.isCallExpression(holder) && holder.expression === outer) return false;
    return true;
  }
}

function isTypeName(node) {
  const parent = node.parent;
  return ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)
    || ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent);
}

function isDeclarationName(node) {
  const parent = node.parent;
  if (!parent || parent.name !== node || ts.isShorthandPropertyAssignment(parent)) {
    return Boolean(parent && ts.isPropertyAccessExpression(parent) && parent.name === node);
  }
  return ts.isDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isBindingElement(parent);
}

function isWritten(node) {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)) return true;
  return (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
}
