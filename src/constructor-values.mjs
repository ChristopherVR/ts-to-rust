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
//   - a union of constructor types (`typeof Dog | typeof Cat`) becomes `__tsr_Ctor_N<Dog | Cat>`,
//     with the construct signature TypeScript gives the union; overloaded construct signatures
//     give `__new`, `__new_1`...; `new (...args: any[]) => T` takes what its `new`s pass;
//   - each class passed as such a value has one object per constructor type (a module constant),
//     of a generated class whose methods construct and test that class;
//   - where TypeScript infers the type from the classes (`const list = [Dog, Cat]`), the holder
//     is declared with that type, written with the generated classes.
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
const HOLDERS = new Set(['Array', 'ReadonlyArray', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'WeakMap', 'WeakSet', 'Record', 'Promise', 'Partial', 'Readonly']);

export function lowerConstructorValues({ program, checker, files, entry, fail, edits, fresh, classNames, moduleTexts }) {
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
  // The name JavaScript gives the class: a class src/mixins.mjs wrote for a mixin application
  // has the class expression's own name.
  const jsNameOf = info => {
    const declared = info.node.name?.text ?? info.name;
    return classNames?.get(`${info.file.fileName}\0${declared}`) ?? declared;
  };
  const classNamed = node => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(ts.isIdentifier(node) ? node : node.name);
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
  // The type a program gives the global object (`globalThis as { Name?: new () => T }`): its
  // constructors are the host's (src/global-casts.mjs), not classes of the program.
  for (const file of files) {
    if (!file.text.includes('globalThis')) continue;
    (function visit(node) {
      if (ts.isAsExpression(node)) {
        let inner = node.expression;
        while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner)) inner = inner.expression;
        if (ts.isIdentifier(inner) && inner.text === 'globalThis') excluded.add(node.type);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  const isExcluded = node => Boolean(ts.findAncestor(node, ancestor => excluded.has(ancestor)));

  // ---- Families: what a constructor type becomes.
  const bases = new Map();
  const statics = new Map();
  // The construct signatures of `type`, which must all make one instance type.
  const signaturesOf = (type, node) => {
    const signatures = type.getConstructSignatures();
    const results = new Set(signatures.map(signature => checker.typeToString(signature.getReturnType())));
    if (results.size !== 1) fail(node, 'overloaded construct signatures making different instance types are unsupported');
    return signatures;
  };
  const typeText = (type, node) => {
    const text = checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
    if (/\bimport\(|typeof |=>/u.test(text)) fail(node, `unsupported type in a constructor type: ${text}`);
    return text;
  };
  // The generic class for construct signatures `signatures` (abstract constructor types share it:
  // an abstract class's object throws if constructed, which TypeScript rules out). It has a
  // method constructing the class for each signature: `__new`, then `__new_1`... for overloads.
  // `new (...args: any[]) => T` is open: its one method takes the arguments every `new` of such
  // a value passes, which must agree (see `openSite`).
  const baseFor = (signatures, node) => {
    if (signatures.length === 1 && isAnyRest(signatures[0])) {
      let base = bases.get('...any');
      if (!base) {
        base = { name: fresh('__tsr_Ctor'), open: true, overloads: [{ method: '__new', parameters: undefined }] };
        bases.set('...any', base);
      }
      return base;
    }
    // Signatures no arguments fit (a parameter of type never) are left out.
    // `...args: never[]` (a type used only for instanceof) constructs nothing.
    const overloads = signatures.map((signature, index) => neverRest(signature)
      ? { method: index ? `__new_${index}` : '__new', parameters: [], inert: true }
      : { method: index ? `__new_${index}` : '__new', parameters: parametersOf(signature, node) })
      .filter(overload => overload.parameters.every(Boolean));
    const key = overloads.length + ':' + overloads.map(overload => (overload.inert ? '!' : '')
      + overload.parameters.map(p => (p.rest ? '...' : '') + (p.optional ? '?' : '') + p.type).join(', ')).join(' | ');
    let base = bases.get(key);
    if (!base) {
      base = { name: fresh('__tsr_Ctor'), overloads };
      bases.set(key, base);
    }
    return base;
  };
  const neverRest = signature => {
    const parameters = signature.getParameters();
    const declaration = parameters.length === 1 ? parameters[0].valueDeclaration : undefined;
    if (!declaration || !ts.isParameter(declaration) || !declaration.dotDotDotToken) return false;
    const type = checker.getTypeOfSymbolAtLocation(parameters[0], declaration);
    return Boolean(checker.isArrayType(type) && checker.getTypeArguments(type)[0]?.flags & ts.TypeFlags.Never);
  };
  const isAnyRest = signature => {
    const parameters = signature.getParameters();
    const declaration = parameters.length === 1 ? parameters[0].valueDeclaration : undefined;
    if (!declaration || !ts.isParameter(declaration) || !declaration.dotDotDotToken) return false;
    const type = checker.getTypeOfSymbolAtLocation(parameters[0], declaration);
    return Boolean(type.flags & ts.TypeFlags.Any || checker.isArrayType(type) && checker.getTypeArguments(type)[0]?.flags & ts.TypeFlags.Any);
  };
  const parametersOf = (signature, node) => {
    const all = signature.getParameters();
    return all.map((parameter, index) => {
      const declaration = parameter.valueDeclaration;
      if (!declaration || !ts.isParameter(declaration)) {
        // The signature TypeScript makes for a union of constructor types whose parameters differ:
        // each parameter takes what every class takes (`never` if nothing).
        const type = checker.getTypeOfSymbol(parameter);
        if (type.flags & ts.TypeFlags.Never) return undefined;
        const rest = index === all.length - 1 && Boolean(signature.flags & 1);
        const optional = !rest && index >= (signature.minArgumentCount ?? all.length);
        return { rest, optional, type: typeText(type, node), held: type, name: `p${index}` };
      }
      const type = checker.getTypeOfSymbolAtLocation(parameter, declaration);
      if (typeUsesParameters(type)) fail(declaration, 'a constructor type whose parameters use type parameters is unsupported');
      const rest = Boolean(declaration.dotDotDotToken);
      if (rest && type.flags & ts.TypeFlags.Any || rest && checker.isArrayType(type) && checker.getTypeArguments(type)[0]?.flags & ts.TypeFlags.Any) {
        fail(declaration, 'a constructor type with `...args: any[]` after other parameters is unsupported (declare the constructor parameters)');
      }
      const optional = !rest && Boolean(declaration.questionToken || declaration.initializer);
      return { rest, optional, type: typeText(type, declaration), held: type, name: `p${index}` };
    });
  };
  // `new c(...)` of a value whose base is open: the arguments' types fix its parameters.
  const openSite = (base, node) => {
    const parameters = (node.arguments ?? []).map((argument, index) => {
      if (ts.isSpreadElement(argument)) fail(argument, 'spreading arguments into a class value of type new (...args: any[]) => T is unsupported');
      const type = checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(argument));
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) fail(argument, 'an argument of type any to a class value of type new (...args: any[]) => T is unsupported');
      return { rest: false, optional: false, type: typeText(type, argument), name: `p${index}`, value: type };
    });
    const text = list => list.map(p => p.type).join(', ');
    const overload = base.overloads[0];
    if (!overload.parameters) {
      overload.parameters = parameters;
      overload.site = node;
    } else if (text(overload.parameters) !== text(parameters)) {
      fail(node, `class values of type new (...args: any[]) => T are constructed with (${text(parameters)}) here and with (${text(overload.parameters)}) elsewhere, which is unsupported (declare the constructor parameters)`);
    }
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
    if (info.node.typeParameters?.length) fail(node, `a generic class as a value of its own type (typeof ${info.name}) is unsupported: declare a constructor type that names its type arguments (new (...) => ${info.name}<...>)`);
    const type = checker.getTypeOfSymbol(info.symbol);
    family = { name: fresh(`__tsr_${info.name}_class`), info, base: baseFor(signaturesOf(type, node), node), instance: info.name,
      members: new Map(), static: true };
    statics.set(info, family);
    return family;
  };
  // The family of a value of type `type` (undefined: not a constructor value this rewrite owns).
  const familyOf = (type, node, probe = false) => {
    if (!type) return undefined;
    if (type.isUnion()) {
      const parts = type.types.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));
      if (parts.length === 1) return familyOf(parts[0], node);
      const families = parts.map(part => familyOf(part, node, true));
      if (families.every(family => !family)) return undefined;
      if (parts.some(isFunctionClass)) fail(node, 'a union of classes including a class declared in a function is unsupported (declare a constructor type)');
      if (families.some(family => !family)) fail(node, 'a union of a class value and other values is unsupported');
      return unionFamily(parts.length === type.types.length ? type : checker.getNonNullableType(type), node);
    }
    if (!(type.flags & ts.TypeFlags.Object) || !type.getConstructSignatures().length || type.getCallSignatures().length) return undefined;
    const info = type.symbol && byStatic.get(type.symbol);
    if (info) return probe || staticFor(info, node);
    if (isFunctionClass(type)) return undefined;
    const declarations = type.symbol?.declarations ?? [];
    if (!declarations.length || declarations.some(isLibrary) || declarations.some(isExcluded)) return undefined;
    if (!declarations.every(declaration => ts.isConstructorTypeNode(declaration) || ts.isTypeLiteralNode(declaration))) return undefined;
    if (probe) return true;
    if (checker.getPropertiesOfType(type).length) fail(node, 'a constructor type with properties is unsupported (use typeof of a class)');
    const signatures = signaturesOf(type, node);
    return { base: baseFor(signatures, node), instanceType: signatures[0].getReturnType() };
  };
  // A union of constructor types (`typeof Dog | typeof Cat`, as TypeScript infers for `[Dog, Cat]`)
  // is one family whose construct signature is the one TypeScript gives the union and whose
  // instance type is the union of the instance types: each class in it is an object of that
  // family, so the values can be mixed in one array and compared.
  const unionFamily = (type, node) => {
    const signatures = type.getConstructSignatures();
    if (!signatures.length) {
      fail(node, `the classes of ${checker.typeToString(type)} take different constructor parameters, so a value of the union cannot be one constructor type (declare one constructor type)`);
    }
    return { base: baseFor(signaturesOf(type, node), node), instanceType: signatures[0].getReturnType() };
  };
  const familyText = (family, node, inScope) => {
    if (family.static) return family.name;
    const instance = family.instanceType;
    const text = inScope ?? instanceText(instance, node);
    return `${family.base.name}<${text}>`;
  };
  const sameFamily = (a, b) => a === b || Boolean(a && b && !a.static && !b.static && a.base === b.base
    && instanceText(a.instanceType) === instanceText(b.instanceType));
  // Whether a value of family `from` can be used as one of family `to`.
  const fits = (from, to) => sameFamily(from, to) || Boolean(from?.static && !to.static && from.base === to.base
    && instanceText(to.instanceType) === from.instance);

  // ---- The objects standing for classes: one per class and family.
  const objects = new Map();
  const objectFor = (info, family, site) => {
    const instance = family.static ? family.instance : instanceText(family.instanceType);
    // An interface as the instance type (`new () => Shape`) takes any class TypeScript checks
    // against it; a class named there takes that class and the ones extending it.
    const implemented = !family.static && instanceParts(family.instanceType).every(part => part.symbol?.declarations?.length
      && part.symbol.declarations.every(ts.isInterfaceDeclaration) && !info.node.typeParameters?.length
      && checker.isTypeAssignableTo(checker.getDeclaredTypeOfSymbol(info.symbol), part));
    if (!family.static && !implemented && !classInstanceText(family.instanceType)) {
      fail(site, `the instance type of a constructor type must be a class or an interface the class implements (here ${instance})`);
    }
    const expected = family.static ? [family.info] : instanceParts(family.instanceType).map(part => classes.get(part.symbol) ?? byStatic.get(part.symbol));
    if (!implemented && !chainOf(info).some(item => expected.includes(item))) {
      fail(site, `${info.name} is not ${expected.map(item => item.name).join(' or ')} or a class extending ${expected.length > 1 ? 'one of them' : 'it'}`
        + ' (TypeScript can type classes that look alike as one another: declare the constructor type)');
    }
    // A generic class constructs the instantiation the constructor type names (`new () => Box<number>`).
    let typeArguments = '';
    if (info.node.typeParameters?.length && !family.generic) {
      const part = !family.static && !family.instanceType.isUnion() && family.instanceType;
      if (!part || classes.get(part.symbol) !== info && byStatic.get(part.symbol) !== info) {
        fail(site, family.static ? `a generic class as a value of its own type (typeof ${info.name}) is unsupported (declare a constructor type that names its type arguments)`
          : `the generic class ${info.name} as a value needs a constructor type whose instance type is ${info.name} with its type arguments`);
      }
      typeArguments = `<${checker.getTypeArguments(part).map(argument => typeText(argument, site)).join(', ')}>`;
    }
    if (!family.static && typeUsesParameters(family.instanceType)) fail(site, 'a class passed for a constructor type whose instance type uses type parameters of the enclosing code is unsupported');
    if (info.node.members.some(member => member.name && ts.isIdentifier(member.name) && member.name.text === 'name'
        && member.modifiers?.some(m => m.kind === K.StaticKeyword))) fail(site, `${info.name} as a value: a static member named name is unsupported`);
    const key = `${family.static ? family.name : family.base.name + '<' + instance + '>'}\0${info.name}\0${info.file.fileName}\0${info.node.pos}`;
    let object = objects.get(key);
    if (!object) {
      object = { info, family, instance, typeArguments, className: fresh(info.ref ?? info.name), name: fresh(`__tsr_${info.ref ?? info.name}`) };
      objects.set(key, object);
    }
    if (ts.findAncestor(site, ancestor => ancestor === info.node)) object.usedInside = true;
    return object;
  };
  const instanceParts = type => type.isUnion() ? type.types : [type];
  const interfaceFamily = family => !family.static && instanceParts(family.instanceType)
    .every(part => Boolean(part.symbol?.declarations?.length && part.symbol.declarations.every(ts.isInterfaceDeclaration)));
  // Module-level class expressions bound to constants (`const Named = class Foo {}`) whose
  // instance type the generated text names: as `Named`, declared as a type below.
  const expressionAliases = new Set();
  const instanceText = (type, node = undefined) => {
    const parts = type.isUnion() ? type.types : [type];
    const infoOf = part => {
      const info = part.symbol && byStatic.get(part.symbol);
      return info && !info.local && ts.isClassExpression(info.node) ? info : undefined;
    };
    if (!parts.some(infoOf)) return checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
    return parts.map(part => {
      const info = infoOf(part);
      if (!info) return checker.typeToString(part, node, ts.TypeFormatFlags.NoTruncation);
      expressionAliases.add(info);
      return info.name;
    }).join(' | ');
  };
  const classInstanceText = type => instanceParts(type).every(part => Boolean(part.symbol && (classes.get(part.symbol) || byStatic.get(part.symbol))));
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
    // Where any value fits (`console.log([kennel(), Dog])`), the type TypeScript infers counts.
    if (contextual && !(contextual.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) return familyOf(contextual, site) ?? 'none';
    const inferred = inferredType(outer);
    return inferred ? familyOf(inferred, site) ?? 'none' : 'none';
  };
  // Holders whose type TypeScript infers from the classes in them (`const list = [Dog, Cat]`,
  // `const C = flag ? Dog : Cat`, `for (const c of [Dog, Cat])`): the type each class value
  // gets there. The holder is then declared with that type, written with the generated classes.
  const inferredHolders = new Map();
  const keyedNews = new Map();
  const inferredType = (expression, nested = false, register = true) => {
    let outer = expression;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    if (ts.isVariableDeclaration(parent) && parent.initializer === outer && !parent.type && ts.isIdentifier(parent.name)
        && nested) {
      const type = checker.getTypeAtLocation(parent.name);
      if (register) inferredHolders.set(parent, type);
      return type;
    }
    if (ts.isForOfStatement(parent) && parent.expression === outer && nested) {
      const type = checker.getTypeAtLocation(outer);
      if (register) inferredHolders.set(outer, type);
      return type;
    }
    if (ts.isArrayLiteralExpression(parent)) {
      const type = inferredType(parent, true, register);
      return type && checker.isArrayType(type) ? checker.getTypeArguments(type)[0] : undefined;
    }
    if (ts.isConditionalExpression(parent) && parent.condition !== outer
        || ts.isBinaryExpression(parent) && [K.QuestionQuestionToken, K.BarBarToken].includes(parent.operatorToken.kind) && parent.right === outer) {
      return inferredType(parent, true, register);
    }
    // An array literal or a choice of classes used in place (`[Dog, Cat].map(...)`, or where any
    // value fits, as `console.log([Dog, Cat])`): written with the type TypeScript infers for it.
    const contextual = checker.getContextualType(outer);
    if (nested && !ts.isAsExpression(parent) && !ts.isSatisfiesExpression(parent)
        && (!contextual || contextual.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
      const type = checker.getTypeAtLocation(outer);
      if (register) inferredHolders.set(outer, type);
      return type;
    }
    return undefined;
  };
  // The type `type` of an inferred holder, with its constructor types written as generated classes.
  const holderTypeText = (type, file, node) => {
    const parts = type.isUnion() ? type.types : [type];
    const nullish = parts.filter(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
    const rest = nullish.length ? (parts.length - nullish.length === 1 ? parts.find(part => !nullish.includes(part)) : checker.getNonNullableType(type)) : type;
    let text;
    const family = familyOf(rest, node);
    if (family) {
      use(file, family.static ? family : family.base);
      text = familyText(family, node);
    } else if (checker.isArrayType(rest)) {
      text = `(${holderTypeText(checker.getTypeArguments(rest)[0], file, node)})[]`;
    } else {
      fail(node, `class values in a holder TypeScript types as ${checker.typeToString(type)} are unsupported (declare its type)`);
    }
    return [text, ...nullish.map(part => checker.typeToString(part))].join(' | ');
  };

  // ---- Class registries: object literals whose properties hold classes and whose type
  // TypeScript infers, constructed through a property (`const registry = { M }`,
  // `new registry.M()`). Every class in such a literal is a value of its own `typeof` type.
  const registries = new Set();
  const outerLiteral = property => {
    let literal = property.parent;
    for (;;) {
      let outer = literal;
      while (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent) && ts.isConstTypeReference(outer.parent.type)) outer = outer.parent;
      if (!ts.isPropertyAssignment(outer.parent) || outer.parent.initializer !== outer) return literal;
      literal = outer.parent.parent;
    }
  };
  // The property of an object literal holding the class `node` directly.
  const registryProperty = node => {
    let outer = node;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    return ts.isShorthandPropertyAssignment(parent) && parent.name === outer
      || ts.isPropertyAssignment(parent) && parent.initializer === outer ? parent : undefined;
  };
  // The property of a class registry `node` reads (`registry.M`, `registry['M']`): its declaration
  // in the object literal.
  const literalProperty = symbol => {
    const [declaration, ...more] = symbol?.declarations ?? [];
    return declaration && !more.length && (ts.isPropertyAssignment(declaration) || ts.isShorthandPropertyAssignment(declaration))
      && ts.isObjectLiteralExpression(declaration.parent) ? declaration : undefined;
  };
  const propertyRead = node => {
    node = ts.skipParentheses(node);
    return literalProperty(ts.isPropertyAccessExpression(node) ? checker.getSymbolAtLocation(node.name)
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? checker.getPropertyOfType(checker.getTypeAtLocation(node.expression), node.argumentExpression.text) : undefined);
  };
  // `new registry[key]()`, where the key varies among names of the literal's properties: the
  // properties it may construct.
  const keyedRegistryNews = new Map();
  const keyedProperties = callee => {
    if (!ts.isElementAccessExpression(callee) || ts.isStringLiteralLike(callee.argumentExpression)) return undefined;
    const type = checker.getTypeAtLocation(callee.argumentExpression);
    const keys = checker.getBaseConstraintOfType(type) ?? type;
    const parts = keys.isUnion() ? keys.types : [keys];
    const object = checker.getTypeAtLocation(callee.expression);
    const properties = parts.map(part => part.isStringLiteral() ? { key: part.value,
      declaration: literalProperty(checker.getPropertyOfType(object, part.value)) } : undefined);
    return properties.length && properties.every(property => property?.declaration) ? properties : undefined;
  };
  const assigned = new Set();
  for (const file of files) {
    (function visit(node) {
      if (ts.isNewExpression(node)) {
        const callee = ts.skipParentheses(node.expression);
        const property = propertyRead(callee);
        if (property) registries.add(outerLiteral(property));
        const keyed = !property && keyedProperties(callee);
        if (keyed) {
          keyedRegistryNews.set(node, keyed);
          for (const { declaration } of keyed) registries.add(outerLiteral(declaration));
        }
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const property = isWritten(node) || ts.isDeleteExpression(node.parent) ? propertyRead(node) : undefined;
        if (property) assigned.add(property);
        const held = property && classNamed(ts.isPropertyAssignment(property) ? property.initializer : property.name);
        if (held && !held.node.typeParameters?.length) registries.add(outerLiteral(property));
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // The variable a registry literal initializes directly, when the program uses the variable only
  // to reach its properties: nothing else can then read or change the object.
  const referencesOf = new Map();
  const privateHolder = literal => {
    let holder = literal;
    while (ts.isParenthesizedExpression(holder.parent) || ts.isAsExpression(holder.parent) && ts.isConstTypeReference(holder.parent.type)) holder = holder.parent;
    const declaration = holder.parent;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== holder || declaration.type || !ts.isIdentifier(declaration.name)
        || !(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent)
        || !ts.isSourceFile(declaration.parent.parent.parent)) return undefined;
    if (!referencesOf.size) {
      for (const file of files) {
        (function visit(node) {
          if (ts.isIdentifier(node)) {
            const symbol = aliased(ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
              ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node));
            if (symbol) referencesOf.set(symbol, [...referencesOf.get(symbol) ?? [], node]);
          }
          ts.forEachChild(node, visit);
        })(file);
      }
    }
    const uses = referencesOf.get(checker.getSymbolAtLocation(declaration.name)) ?? [];
    return uses.every(use => {
      if (isDeclarationName(use) && !ts.isPropertyAccessExpression(use.parent) || isTypeName(use) || ts.isImportSpecifier(use.parent) || ts.isExportSpecifier(use.parent)) return true;
      const reference = ts.isPropertyAccessExpression(use.parent) && use.parent.name === use ? use.parent : use;
      const member = reference.parent;
      if (!(ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member)) || member.expression !== reference) return false;
      // An inner literal read as an object of its own could be changed through it.
      const property = propertyRead(member);
      return property ? !ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(ts.skipParentheses(property.initializer)) || isMemberPath(member)
        : keyedRegistryNews.has(newOf(member));
    }) ? declaration : undefined;
  };
  const newOf = callee => {
    let outer = callee;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    return ts.isNewExpression(outer.parent) && outer.parent.expression === outer ? outer.parent : undefined;
  };
  const isMemberPath = node => (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node
    && (Boolean(keyedRegistryNews.get(newOf(node.parent))) || Boolean(propertyRead(node.parent))
      && (!ts.isObjectLiteralExpression(ts.skipParentheses(propertyRead(node.parent).initializer ?? node)) || isMemberPath(node.parent)));
  // A module-level registry whose properties the program assigns becomes an object of a class of
  // its own, whose fields change as any object's do: the fields of its literals, or undefined.
  const registryClasses = new Map();
  const registryFields = literal => {
    const fields = literal.properties.map(property => {
      if (!ts.isShorthandPropertyAssignment(property) && !ts.isPropertyAssignment(property)
          || !ts.isIdentifier(property.name) || property.name.text === 'constructor') return undefined;
      const value = ts.isPropertyAssignment(property) ? ts.skipParentheses(property.initializer) : property.name;
      const inner = ts.isObjectLiteralExpression(value) && value.properties.length ? registryFields(value) : undefined;
      const info = inner ? undefined : classNamed(value);
      if (info) return info.local || info.node.typeParameters?.length ? undefined : { property, value, info };
      if (inner) return { property, value, inner };
      const type = checker.getTypeOfSymbol(checker.getSymbolAtLocation(property.name));
      const text = checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
      return /^(?:string|number|boolean)$/u.test(text) ? { property, value, type: text } : undefined;
    });
    return fields.every(Boolean) ? fields : undefined;
  };
  for (const literal of registries) {
    if (![...assigned].some(property => outerLiteral(property) === literal) || !privateHolder(literal)) continue;
    const fields = registryFields(literal);
    if (fields) {
      (function add(node, list) {
        registryClasses.set(node, { name: fresh('__tsr_Registry'), fields: list });
        for (const field of list) if (field.inner) add(field.value, field.inner);
      })(literal, fields);
    }
  }
  // Generic classes in a registry: the object standing for one cannot construct it (it has no one
  // instance type), so the program names the class itself where it constructs it through a
  // property that always holds it.
  const generics = new Map();
  const genericFor = info => {
    let family = generics.get(info);
    if (!family) {
      const base = { name: fresh('__tsr_Ctor'), overloads: [], generic: true };
      bases.set(`generic ${bases.size}`, base);
      family = { name: fresh(`__tsr_${info.name}_class`), info, base, instance: 'boolean', members: new Map(), static: true, generic: true };
      generics.set(info, family);
    }
    return family;
  };
  // The generic class the registry property `node` reads always holds.
  const genericRead = node => {
    const property = propertyRead(node);
    if (!property || !registries.has(outerLiteral(property))) return undefined;
    const info = classNamed(ts.isPropertyAssignment(property) ? property.initializer : property.name);
    if (!info || info.local || !info.node.typeParameters?.length) return undefined;
    return info;
  };
  const genericName = (node, info) => {
    const property = propertyRead(node);
    const literal = outerLiteral(property);
    let outer = literal;
    while (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent) || ts.isSatisfiesExpression(outer.parent)) outer = outer.parent;
    const frozen = ts.isCallExpression(outer.parent) && outer.parent.arguments[0] === outer && ts.isPropertyAccessExpression(outer.parent.expression)
      && isGlobal(outer.parent.expression.expression, 'Object') && outer.parent.expression.name.text === 'freeze' && property.parent === literal;
    if (assigned.has(property) || !frozen && !privateHolder(literal)) {
      fail(node, `constructing the generic class ${info.name} through a property needs a module-level const object literal, which the program uses only to read its properties: ${info.name} could be another class there`);
    }
    const file = node.getSourceFile();
    if (info.file === file) {
      if (checker.resolveName(info.name, node, ts.SymbolFlags.Value, false) !== info.symbol) fail(node, `another ${info.name} hides the class here`);
      return info.name;
    }
    info.exportedAs ??= { name: fresh(`__tsr_${info.name}_made`), home: info.file, of: info.name };
    use(file, info.exportedAs);
    return info.exportedAs.name;
  };
  // Expressions read again without a difference: names, properties without accessors, literals.
  const isPure = node => {
    node = ts.skipOuterExpressions(node);
    if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isLiteralExpression(node)
        || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const symbol = checker.getSymbolAtLocation(node.name);
      return Boolean(symbol) && !(symbol.flags & ts.SymbolFlags.Accessor) && isPure(node.expression);
    }
    if (ts.isPrefixUnaryExpression(node)) return [K.MinusToken, K.PlusToken, K.ExclamationToken].includes(node.operator) && isPure(node.operand);
    return ts.isElementAccessExpression(node) && checker.isArrayLikeType(checker.getTypeAtLocation(node.expression))
      && isPure(node.expression) && isPure(node.argumentExpression);
  };
  // How V8 writes a callee in `... is not a constructor`.
  const calleeText = node => {
    node = ts.skipOuterExpressions(node);
    if (ts.isPropertyAccessExpression(node)) return `${calleeText(node.expression)}.${node.name.text}`;
    if (ts.isElementAccessExpression(node)) return `${calleeText(node.expression)}[${calleeText(node.argumentExpression)}]`;
    return ts.isStringLiteralLike(node) ? JSON.stringify(node.text) : node.getText();
  };
  const noConstructors = new Map();
  const noConstructor = (file, count) => {
    const key = `${file.fileName}\0${count}`;
    if (!noConstructors.has(key)) noConstructors.set(key, { file, count, name: fresh('__tsr_not_constructor') });
    return noConstructors.get(key).name;
  };
  // `registry.Box` or `registry['Box']`, its object rewritten by `emit`.
  const memberText = (node, emit) => emit(node.expression)
    + (ts.isPropertyAccessExpression(node) ? `.${node.name.text}` : `[${node.argumentExpression.getText()}]`);

  // ---- Scan: constructor type nodes and class values.
  const typeNodes = new Map();
  const valueSites = new Map();
  const printedSites = new Map();
  const isGlobal = (node, name) => {
    if (!ts.isIdentifier(node) || node.text !== name) return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    return declarations.length > 0 && declarations.every(isLibrary);
  };
  // A class converted to a string is its source text, which depends on how TypeScript became
  // JavaScript (tsc, esbuild and Node.js's type stripping each print it differently).
  const sourceTextUse = site => {
    let outer = site;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    const name = site.getText();
    if (ts.isCallExpression(parent) && parent.arguments[0] === outer && isGlobal(parent.expression, 'String')
        || ts.isTemplateSpan(parent) || ts.isBinaryExpression(parent) && [K.PlusToken, K.PlusEqualsToken].includes(parent.operatorToken.kind)) {
      return `converting the class ${name} to a string gives its source text, which depends on how TypeScript is compiled to JavaScript, so it is unsupported (use ${name}.name)`;
    }
    return undefined;
  };
  // How Node.js's util.inspect shows class `info` (`getClassBase`): `[class Dog]`, or
  // `[class Dog extends Animal]` (its prototype's name), `[class (anonymous)]` for an anonymous
  // class; or why it cannot be shown so (static fields are listed after the name).
  const classLabel = info => {
    if (info.node.members.some(member => ts.isClassStaticBlockDeclaration(member)
        || ts.isPropertyDeclaration(member) && member.modifiers?.some(m => m.kind === K.StaticKeyword))) {
      return { reason: 'which has static fields' };
    }
    const jsName = jsNameOf(info);
    const heritage = info.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0]?.expression;
    let base = '';
    if (heritage) {
      const named = classNamed(heritage);
      const symbol = ts.isIdentifier(heritage) ? aliased(checker.getSymbolAtLocation(heritage)) : undefined;
      if (named) base = jsNameOf(named);
      else if (symbol?.declarations?.length && symbol.declarations.every(isLibrary)) base = heritage.text;
      else return { reason: 'whose base is not a named class' };
      // A base whose name is empty (an anonymous mixin class) is not shown.
    }
    return { label: `[class ${jsName || '(anonymous)'}${base ? ' extends ' + base : ''}]` };
  };
  // `console.log(Dog)` prints `[class Dog]` or `[class Dog extends Animal]`: a direct argument of
  // a console method, when no format string comes before it and the class has no static fields
  // (Node.js prints them after the name).
  const printedClass = (site, info) => {
    let outer = site;
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
    const call = outer.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(outer) || !ts.isPropertyAccessExpression(call.expression)
        || !isGlobal(call.expression.expression, 'console') || !['log', 'info', 'warn', 'error', 'debug'].includes(call.expression.name.text)) return undefined;
    const name = site.getText();
    const first = call.arguments[0];
    if (first !== outer && !(ts.isStringLiteralLike(first) && !first.text.includes('%'))
        && checker.getTypeAtLocation(first).flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      fail(site, `printing the class ${name} after a string that may be a format string is unsupported`);
    }
    const printed = classLabel(info);
    if (printed.reason) fail(site, `printing the class ${name}, ${printed.reason}, is unsupported`);
    return printed.label;
  };
  const returnedClasses = new Map();
  const deferred = [];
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
      // A union of classes written out (`typeof Dog | typeof Cat`) is one type, as an inferred one is.
      const classUnion = ts.isUnionTypeNode(node) && node.types.every(ts.isTypeQueryNode);
      if ((ts.isConstructorTypeNode(node) || ts.isTypeQueryNode(node) || ts.isTypeReferenceNode(node) || ts.isTypeLiteralNode(node) || classUnion)
          && isValueTypePosition(node)) {
        const family = familyOf(checker.getTypeFromTypeNode(node), node);
        if (family) {
          typeNodes.set(node, family);
          any = true;
          return;
        }
      }
      // `new Set([Dog, Cat])`: the type arguments TypeScript infers, written with the generated
      // classes (inferred from the objects standing for the classes, they would be their union).
      if (ts.isNewExpression(node) && !node.typeArguments && (isGlobal(node.expression, 'Map') || isGlobal(node.expression, 'Set'))) {
        const type = checker.getTypeAtLocation(node);
        const parts = type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : [];
        if (parts.some(part => familyOf(part, node, true))) {
          keyedNews.set(node, parts);
          any = true;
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
        // A class with a class decorator, which may replace it with another class
        // (src/decorators.mjs): this rewrite waits until the decorators are lowered.
        if (info && ts.canHaveDecorators(info.node) && ts.getDecorators(info.node)?.length && classNames
            && !classNames.get('\0decorated class values')) {
          deferred.push(node);
          return;
        }
        if (info) {
          const property = registries.size ? registryProperty(node) : undefined;
          let family = property && registries.has(outerLiteral(property)) ? 'registry' : contextFamily(node);
          // A class in a function as its own value (`typeof Dog`) stays with src/local-classes.mjs.
          if (info.node.typeParameters?.length && family === 'registry' && !info.local) genericFor(info);
          if (info.local && (family === 'own' || family === 'registry' || family?.static)) family = 'skip';
          // Where no constructor type is expected (`'abx'.search(Pattern)`, a species getter), the
          // class stays as written: the lowering compiles or rejects that use as before.
          if (family === 'none') {
            const reason = sourceTextUse(node);
            if (reason) fail(node, reason);
            const printed = printedClass(node, info);
            if (printed !== undefined) {
              printedSites.set(node, printed);
              any = true;
              return;
            }
            family = 'skip';
          }
          if (family !== 'skip') {
            valueSites.set(node, { info, family });
            any = true;
          }
          return;
        }
        // A module-level const holding the class a call made (a mixin application) is a class
        // once src/mixins.mjs has written it, after this rewrite: it cannot be a class value.
        const declaration = ts.isIdentifier(node) && aliased(checker.getSymbolAtLocation(node))?.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
            && ts.isCallExpression(declaration.initializer) && ts.isSourceFile(declaration.parent?.parent?.parent)
            && checker.getTypeAtLocation(node).getConstructSignatures().length) {
          const family = contextFamily(node);
          if (family && typeof family === 'object') deferred.push(node);
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  // Values of a constructor type held in variables, parameters, elements...
  const valueFamily = node => {
    // `this.x` and `super.x` in a static member name a class (src/static-this.mjs writes it so).
    if (classNamed(node) || (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword)
        && (ts.isPropertyAccessExpression(node.parent) || ts.isNewExpression(node.parent))) return undefined;
    return familyOf(checker.getTypeAtLocation(node), node);
  };
  // Mixin applications as class values: this rewrite waits until src/mixins.mjs has written
  // their classes, then runs (src/class-rewrite.mjs).
  if (deferred.length && classNames) {
    classNames.set('\0deferred class values', true);
    classNames.set('\0decorated class values', true);
    return false;
  }
  if (deferred.length) fail(deferred[0], `${deferred[0].text} holds the class a mixin call made, and passing or storing it as a class value is unsupported here`);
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
  const instanceTextOf = family => family.static ? family.instance : instanceText(family.instanceType);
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
    if (keyedNews.has(node)) {
      const parts = keyedNews.get(node).map(part => familyOf(part, node, true) ? holderTypeText(part, file, node)
        : checker.typeToString(part, node, ts.TypeFormatFlags.NoTruncation));
      return `new ${node.expression.getText(file)}<${parts.join(', ')}>(${(node.arguments ?? []).map(emit).join(', ')})`;
    }
    if (inferredHolders.has(node)) {
      const type = holderTypeText(inferredHolders.get(node), file, node);
      if (ts.isVariableDeclaration(node)) return `${node.name.getText(file)}: ${type} = ${emit(node.initializer)}`;
      return `(${emitNode(node, child => child === node ? undefined : rewrite(file, child))} as ${type})`;
    }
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
      if (family.base.open) fail(node, 'returning a class expression for a constructor type with `...args: any[]` is unsupported (declare the constructor parameters)');
      const object = objectFor(info, family, info.node);
      object.inline = true;
      let text = emitNode(info.node, child => child === info.node ? undefined : rewrite(file, child));
      if (!info.node.name) text = `class ${info.ref}` + text.slice('class'.length);
      const statements = `${text}\n${objectText(object)}\nreturn ${object.name};`;
      return ts.isReturnStatement(node) && ts.isBlock(node.parent) ? statements : `{ ${statements} }`;
    }
    if (printedSites.has(node)) return JSON.stringify(printedSites.get(node));
    if (valueSites.has(node)) {
      const { info, family } = valueSites.get(node);
      let target = family;
      if (target === 'own' || target === 'registry') target = target === 'registry' && generics.has(info) ? genericFor(info) : staticFor(info, node);
      if (target === 'none' || !target) {
        fail(node, `a class used as a value needs a constructor type where it goes (new (...) => T or typeof ${info.name}): annotate the parameter, variable or field`);
      }
      const object = objectFor(info, target, node);
      use(file, object);
      let name = object.name;
      if (family === 'registry') {
        use(file, target);
        name += ` as ${target.name}`;
      }
      return ts.isShorthandPropertyAssignment(node.parent) ? `${node.getText(file)}: ${name}` : name;
    }
    if (registryClasses.has(node)) {
      const { name, fields } = registryClasses.get(node);
      return `new ${name}(${fields.map(({ property, value }) => {
        const text = rewrite(file, value) ?? value.getText(file);
        return ts.isShorthandPropertyAssignment(property) && text.startsWith(`${value.text}: `) ? text.slice(value.text.length + 2) : text;
      }).join(', ')})`;
    }
    if (keyedRegistryNews.has(node)) {
      const { expression: receiver, argumentExpression: key } = ts.skipParentheses(node.expression);
      // A key a call makes is read once, before the arguments: the parameter of a function.
      const once = !isPure(key);
      const suspends = child => ts.isAwaitExpression(child) || ts.isYieldExpression(child)
        || !ts.isFunctionLike(child) && Boolean(ts.forEachChild(child, suspends));
      // (The object is then read after that call, so no assignment may replace it.)
      let holder = ts.skipParentheses(receiver);
      while (ts.isPropertyAccessExpression(holder)) holder = ts.skipParentheses(holder.expression);
      const fixed = ts.isIdentifier(holder)
        && Boolean(checker.getSymbolAtLocation(holder)?.valueDeclaration?.parent?.flags & ts.NodeFlags.Const);
      if (!isPure(receiver) || once && (!fixed || (node.arguments ?? []).some(suspends))) {
        fail(node, 'constructing the class a varying key chooses needs a variable or a property of one for the object and the key (hold the key in a const)');
      }
      const given = node.arguments ?? [];
      const args = given.map(emit);
      const object = emit(receiver);
      const branches = keyedRegistryNews.get(node).map(({ key: name, declaration }) => {
        const held = classNamed(ts.isPropertyAssignment(declaration) ? declaration.initializer : declaration.name);
        if (!held || held.local) fail(node, `constructing the class a varying key chooses needs a module-level class for each key (here ${name})`);
        if (held.node.typeParameters?.length) fail(node, `constructing the class a varying key chooses is unsupported where it may be the generic class ${held.name}`);
        const family = staticFor(held, node);
        if (family.base.overloads.length !== 1) fail(node, `constructing the class a varying key chooses is unsupported where it may be ${held.name}, whose constructor is overloaded`);
        const { parameters } = family.base.overloads[0];
        const count = parameters.some(parameter => parameter.rest) ? given.length : parameters.length;
        if (given.slice(count).some(argument => !isPure(argument))) {
          fail(node, `${held.name}, which the key may choose, takes fewer arguments than this new passes (pass variables)`);
        }
        return { name, text: `${object}${/^[A-Za-z_$][\w$]*$/u.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`}.__new(${args.slice(0, count).join(', ')})` };
      });
      // A key TypeScript was told is a name of the object (`key as keyof typeof registry`) may
      // not be one: JavaScript evaluates the arguments, then finds no constructor.
      const effects = given.map((argument, index) => isPure(argument) ? undefined : args[index]).filter(Boolean);
      if (given.some(ts.isSpreadElement)) fail(node, 'spreading arguments into the class a varying key chooses is unsupported');
      const tested = once ? '__tsrKey' : emit(key);
      const chosen = `(${branches.map(({ name, text }) => `${tested} === ${JSON.stringify(name)} ? ${text} : `).join('')}${noConstructor(file, effects.length)}(${
        [JSON.stringify(calleeText(node.expression)), ...effects].join(', ')}))`;
      return once ? `((__tsrKey: string) => ${chosen})(${emit(key)})` : chosen;
    }
    if (ts.isNewExpression(node)) {
      const generic = genericRead(node.expression);
      if (generic) {
        const callee = ts.skipParentheses(node.expression);
        const name = genericName(callee, generic);
        const typeArguments = node.typeArguments ? `<${node.typeArguments.map(emit).join(', ')}>` : '';
        return `${memberText(callee, emit)}.__made(new ${name}${typeArguments}(${(node.arguments ?? []).map(emit).join(', ')}))`;
      }
      const family = valueFamily(node.expression);
      if (family) {
        const base = family.base;
        let method = '__new';
        if (base.open) {
          openSite(base, node);
        } else if (base.overloads.length > 1) {
          const resolved = checker.getResolvedSignature(node);
          const signatures = checker.getTypeAtLocation(node.expression).getConstructSignatures();
          const index = signatures.findIndex(signature => signature === resolved || signature.getDeclaration() === resolved?.getDeclaration());
          if (index < 0) fail(node, 'the construct signature of this new is unknown');
          method = index ? `__new_${index}` : '__new';
          if (!base.overloads.some(overload => overload.method === method)) fail(node, 'the construct signature of this new is unknown');
        }
        if (base.overloads.find(overload => overload.method === method)?.inert) {
          fail(node, 'constructing through a constructor type with `...args: never[]` is unsupported (declare its parameters)');
        }
        return `${emit(node.expression)}.${method}(${(node.arguments ?? []).map(emit).join(', ')})`;
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword) {
      const generic = genericRead(node.right);
      if (generic) {
        if (!isPure(node.left)) fail(node.left, 'instanceof of a generic class in an object needs a variable on the left');
        const right = ts.skipParentheses(node.right);
        return `${memberText(right, emit)}.__made(${emit(node.left)} instanceof ${genericName(right, generic)})`;
      }
      const family = valueFamily(node.right);
      if (family) {
        if (!stableText(node.right)) fail(node.right, 'instanceof of a class value needs a variable, `this` or a property of them on the right');
        if (!stableText(node.left) && !ts.isNewExpression(node.left) && !ts.isCallExpression(node.left)) fail(node.left, 'unsupported instanceof operand');
        if (interfaceFamily(family)) fail(node, 'instanceof of a class value whose instance type is an interface is unsupported');
        const operand = checker.getTypeAtLocation(node.left);
        const operandClass = instanceParts(operand).every(part => part.symbol && classes.get(part.symbol));
        if (!operandClass && !(operand.flags & ts.TypeFlags.TypeParameter)) {
          fail(node.left, 'instanceof of a class value needs an object of a class on the left');
        }
        return `${emit(node.right)}.__test(${emit(node.left)} as ${family.static ? family.instance : instanceText(family.instanceType, node)})`;
      }
    }
    if (ts.isTypeOfExpression(node) && valueFamily(node.expression)) {
      if (!stableText(node.expression)) fail(node, 'typeof of a class value needs a variable, `this` or a property of them');
      return "'function'";
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'name' && genericRead(node.expression)) {
      genericName(ts.skipParentheses(node.expression), genericRead(node.expression));
      const read = ts.skipParentheses(node.expression);
      return `${memberText(read, emit)}.name`;
    }
    if (ts.isPropertyAccessExpression(node) && !classNamed(node)) {
      const family = valueFamily(node.expression);
      if (family) {
        const key = node.name.text;
        if (key === 'name') {
          if (isWritten(node)) fail(node, 'a class value\'s name cannot be assigned');
          return `${emit(node.expression)}${node.questionDotToken ? '?.' : '.'}name`;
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
        return `${receiver}${node.questionDotToken ? '?.' : '.'}__get_${key}()`;
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && !classNamed(node.expression)) {
      const family = valueFamily(node.expression.expression);
      if (family?.static) {
        const member = memberOf(family, node.expression.name.text, node.expression.name);
        if (member.method) {
          return `${emit(node.expression.expression)}${node.expression.questionDotToken ? '?.' : '.'}__call_${member.key}(${node.arguments.map(emit).join(', ')})`;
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
      // Console output shows the class as Node.js does (`[class Dog]`; src/transpile.mjs).
      const shown = ts.isPropertyAccessExpression(parent.expression) && isGlobal(parent.expression.expression, 'console')
          && ['log', 'info', 'warn', 'error', 'debug', 'dir'].includes(parent.expression.name.text)
        || ts.isIdentifier(parent.expression) && ['__tsrUtilInspect', '__tsrUtilFormat'].includes(parent.expression.text);
      if ((!declaration || isLibrary(declaration)) && !shown) {
        if (!(ts.isPropertyAccessExpression(parent.expression) && ['push', 'unshift', 'set', 'add', 'includes', 'indexOf', 'has', 'delete', 'get']
          .includes(parent.expression.name.text))) fail(node, 'a class value cannot be passed to a built-in function');
      }
    }
    const contextual = checker.getContextualType(outer) ?? inferredType(outer, false, false);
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
  // module declaring that class, and the generic classes in the module of those whose body runs
  // first as the modules load, so the others can extend them (also when the modules import each
  // other).
  const placed = new Map();
  // `source`: the class the text is made for, where its diagnostics point (in its own module).
  const put = (file, text, at, order = 0, source = undefined) => {
    if (!placed.has(file)) placed.set(file, []);
    placed.get(file).push({ text, at, order, origin: source?.getSourceFile() === file ? source.getStart(file) : undefined });
  };
  const hosts = new Set([...objects.values()].filter(object => !object.info.local).map(object => object.info.file));
  for (const object of objects.values()) if (object.info.local) hosts.add(object.info.file);
  for (const family of generics.values()) statics.set(family, family);
  for (const family of statics.values()) hosts.add(family.info.file);
  const usedFiles = new Set([...typeNodes.keys(), ...valueSites.keys()].map(node => node.getSourceFile()));
  let home = [...hosts][0] ?? [...usedFiles][0];
  if (hosts.size > 1) {
    const order = loadOrder();
    home = order.find(file => hosts.has(file)) ?? home;
  }
  for (const base of bases.values()) base.home = home;
  for (const family of statics.values()) family.home = family.info.file;
  for (const object of objects.values()) object.home = object.info.file;
  const exported = item => item.home && [...uses].some(([file, set]) => file !== item.home && set.has(item)) ? 'export ' : '';
  // What each module's generated classes extend.
  for (const family of statics.values()) use(family.home, family.base);
  for (const object of objects.values()) use(object.home, object.family.static ? object.family : object.family.base);
  for (const base of bases.values()) {
    put(home, `${exported(base)}abstract class ${base.name}<T> { constructor(readonly name: string) {}`
      + base.overloads.map(overload => ` abstract ${overload.method}(${parameterList(overload, home)}): T;`).join('')
      + (base.generic ? ' __made<V>(value: V): V { return value; } }' : ' abstract __test(value: T): boolean; }'));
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
    put(family.home, `${exported(family)}abstract class ${family.name} extends ${family.base.name}<${family.instance}> { ${members.join(' ')} }`,
      undefined, 0, family.info?.node);
    if (ts.isClassExpression(family.info.node) && !family.info.local) expressionAliases.add(family.info);
  }
  for (const [literal, { name, fields }] of registryClasses) {
    const file = literal.getSourceFile();
    const typeOf = field => {
      if (field.inner) return registryClasses.get(field.value).name;
      if (!field.info) return field.type;
      const family = staticFor(field.info, field.property);
      use(file, family);
      return family.name;
    };
    put(file, `class ${name} { constructor(${fields.map(field => `public ${field.property.name.getText(file)}: ${typeOf(field)}`).join(', ')}) {} }`,
      undefined, 0, literal);
  }
  for (const { file, count, name } of noConstructors.values()) {
    const given = Array.from({ length: count }, (_, index) => index);
    put(file, `function ${name}${count ? `<${given.map(index => `T${index}`).join(', ')}>` : ''}(${
      ['callee: string', ...given.map(index => `_p${index}: T${index}`)].join(', ')}): never { throw new TypeError(callee + ' is not a constructor'); }`);
  }
  // Generic classes constructed through an object of another module.
  for (const item of new Set([...uses.values()].flatMap(set => [...set]).filter(entry => entry.of))) put(item.home, `export { ${item.of} as ${item.name} };`);
  // A class expression bound to a constant names no type: its name becomes one too.
  for (const { node, name, file } of expressionAliases) {
    if (file.statements.some(statement => (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)
      || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name?.text === name)) continue;
    let statement = node;
    while (statement && !ts.isVariableStatement(statement)) statement = statement.parent;
    const exportText = statement?.modifiers?.some(m => m.kind === K.ExportKeyword) ? 'export ' : '';
    put(file, `${exportText}type ${name} = InstanceType<typeof ${name}>;`, undefined, 0, node);
  }
  const made = new Map();
  for (const object of objects.values()) {
    if (object.inline) continue;
    const text = objectText(object, object.info.local ? '' : exported(object));
    if (object.info.local) put(object.info.file, '\n' + text, object.info.statement.end, 0, object.info.node);
    else {
      const { name, node, file } = object.info;
      const early = object.usedInside && runsStaticCode(node);
      if (early) {
        // The class's own static code uses the object. Code outside the class that uses it before
        // the class is declared finds the class uninitialized (src/const-eval.mjs, src/early-uses.mjs).
        put(object.home, text, undefined, 0, node);
        continue;
      }
      // The object is made once the class declaration has run, so code running before it (a
      // function called earlier in the module) finds neither, as in JavaScript. Exported by a
      // list, it stays a local of the module the compile-time load runs, with its TDZ.
      const split = text.lastIndexOf('\n');
      const constant = text.slice(split).replace('\nexport const', '\nconst') + (exported(object) && ` export { ${object.name} };`);
      put(object.home, text.slice(0, split), undefined, 0, node);
      put(object.home, constant, moduleStatement(node).end, 0, node);
      made.set(object.home, (made.get(object.home) ?? '') + constant);
    }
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
    // Imports first: code before an import leaves the order the modules load in unknown.
    const top = list.filter(item => item.at === undefined).sort((a, b) => a.order - b.order)
      .map(item => ({ text: item.text + '\n', origin: item.origin }));
    if (top.length) {
      moduleTexts?.set(file, made.has(file) ? [...top, { text: made.get(file) }] : top);
      const at = afterImports(file);
      // Module-level declarations, which the modules loading at compile time define too.
      edits.get(file).push({ start: at, end: at, text: top.map(part => part.text).join(''), parts: top, order: -1, declarations: true });
    }
    for (const item of list.filter(entry => entry.at !== undefined)) {
      edits.get(file).push({ start: item.at, end: item.at, text: item.text, origin: item.origin, order: 1 });
    }
  }
  return true;

  // The modules in the order their bodies run, from the entry: each after the modules it imports
  // for their values (imports TypeScript erases, of types or of names only used as types, do not
  // load a module), in the order of its imports, a module already loading not again.
  function loadOrder() {
    const order = [];
    const seen = new Set();
    const visit = file => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const target of runtimeImports(file)) visit(target);
      order.push(file);
    };
    visit(entry && files.has(entry) ? entry : [...files][0]);
    for (const file of files) visit(file);
    return order;
  }
  function runtimeImports(file) {
    const values = new Set();
    (function visit(node) {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node) || ts.isImportDeclaration(node) || ts.isTypeAliasDeclaration(node)
          || ts.isInterfaceDeclaration(node) || ts.isHeritageClause(node) && node.token === K.ImplementsKeyword) return;
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (symbol) values.add(symbol);
      }
      ts.forEachChild(node, visit);
    })(file);
    const out = [];
    for (const statement of file.statements) {
      const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier;
      const target = specifier && ts.isStringLiteral(specifier) && checker.getSymbolAtLocation(specifier)?.valueDeclaration;
      if (!target || !files.has(target)) continue;
      if (ts.isExportDeclaration(statement)) {
        if (!statement.isTypeOnly) out.push(target);
        continue;
      }
      const clause = statement.importClause;
      if (!clause) {
        out.push(target);
        continue;
      }
      if (clause.isTypeOnly) continue;
      const names = [];
      if (clause.name) names.push(clause.name);
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) names.push(clause.namedBindings.name);
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        names.push(...clause.namedBindings.elements.filter(element => !element.isTypeOnly).map(element => element.name));
      }
      if (names.some(name => values.has(checker.getSymbolAtLocation(name)))) out.push(target);
    }
    return out;
  }

  // The class of the object standing for class `object.info` as a value of `object.family`, and
  // the object.
  function objectText(object, exportText = '') {
    const { info, family, instance } = object;
    const base = family.base;
    const ref = info.ref ?? info.name;
    const heritage = family.static ? family.name : `${base.name}<${instance}>`;
    const members = [`constructor() { super(${JSON.stringify(jsNameOf(info))}); }`];
    // The class's constructor takes as many arguments as its longest signature declares.
    const owns = (info.returned ? checker.getTypeAtLocation(info.node) : checker.getTypeOfSymbol(info.symbol)).getConstructSignatures();
    const accepted = Math.max(0, ...owns.map(own => own.getParameters().length));
    const restOwn = owns.some(own => own.getDeclaration()?.parameters?.some(p => p.dotDotDotToken));
    for (const overload of base.overloads) {
      const parameters = overload.parameters ?? [];
      const args = parameters.filter((p, index) => restOwn || index < accepted).map(p => (p.rest ? '...' : '') + p.name);
      if (info.node.modifiers?.some(m => m.kind === K.AbstractKeyword)) {
        members.push(`${overload.method}(${parameterList(overload, info.file)}): ${instance} { throw new TypeError('Cannot construct an abstract class'); }`);
        continue;
      }
      if (base.open && !overload.site || overload.inert) {
        // Nothing constructs a value of this type.
        members.push(`${overload.method}(): ${instance} { throw new TypeError('unreachable'); }`);
        continue;
      }
      if (base.open) checkOpen(info, owns, parameters, overload.site);
      members.push(`${overload.method}(${parameterList(overload, info.file)}): ${instance} { return new ${ref}${object.typeArguments ?? ''}(${args.join(', ')}); }`);
    }
    // An object of an interface type is a record, which holds no class to test.
    if (!family.generic) members.push(interfaceFamily(family) ? `__test(value: ${instance}): boolean { throw new TypeError('unreachable'); }`
      : !family.static && family.instanceType.isUnion()
      ? `__test(value: ${instance}): boolean { return value instanceof ${ref}; }`
      : `__test(value: ${instance}): boolean { const object: ${rootOf(info).name}${object.typeArguments && rootOf(info) === info ? object.typeArguments : ''} = value; return object instanceof ${ref}; }`);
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
    // How console output shows the object inside another value (src/transpile.mjs reads it).
    classNames?.set(`\0print\0${object.className}`, classLabel(info));
    return `class ${object.className} extends ${heritage} { ${members.join(' ')} }\n${exportText}const ${object.name} = new ${object.className}();`;
  }

  // A class constructed through an open constructor type must take the arguments given.
  function checkOpen(info, owns, parameters, site) {
    if (!site) return;
    const fits = owns.some(own => {
      const declared = own.getParameters();
      const required = own.getDeclaration()?.parameters?.filter(p => !p.questionToken && !p.initializer && !p.dotDotDotToken).length ?? 0;
      const rest = own.getDeclaration()?.parameters?.some(p => p.dotDotDotToken);
      if (parameters.length < required || !rest && parameters.length > declared.length) return false;
      return parameters.every((p, index) => {
        const parameter = declared[Math.min(index, declared.length - 1)];
        let type = checker.getTypeOfSymbol(parameter);
        if (rest && index >= declared.length - 1 && checker.isArrayType(type)) type = checker.getTypeArguments(type)[0];
        return checker.isTypeAssignableTo(p.value, type);
      });
    });
    if (!fits) fail(site, `${info.name || 'the class'} does not take the arguments (${parameters.map(p => p.type).join(', ')}) this new passes through a class value of type new (...args: any[]) => T`);
  }
  // A parameter's type as `file` names it: `Y.Doc` where the module imports the namespace `Y`.
  function typeIn(parameter, file) {
    if (!parameter.held) return parameter.type;
    const text = checker.typeToString(parameter.held, file, ts.TypeFormatFlags.NoTruncation);
    return /\bimport\(/u.test(text) ? parameter.type : text;
  }

  function parameterList(base, file) {
    return (base.parameters ?? []).map(p => `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}: ${typeIn(p, file)}`).join(', ');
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

function moduleStatement(node) {
  while (!ts.isSourceFile(node.parent)) node = node.parent;
  return node;
}

// Whether declaring class `node` runs code that may use the class itself (static initializers
// other than literals, static blocks, decorators). Code outside the class sees the class only
// after that, as in JavaScript, where the outer binding is initialized last.
function runsStaticCode(node) {
  const plain = value => ts.isLiteralExpression(value) || ts.isArrayLiteralExpression(value) && value.elements.every(plain)
    || ts.isNewExpression(value) && ts.isIdentifier(value.expression) && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(value.expression.text) && !value.arguments?.length
    || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(value.kind)
    || ts.isPrefixUnaryExpression(value) && plain(value.operand);
  return Boolean(ts.getDecorators(node)?.length) || node.members.some(member => ts.isClassStaticBlockDeclaration(member)
    || ts.canHaveDecorators(member) && ts.getDecorators(member)?.length
    || ts.isPropertyDeclaration(member) && member.modifiers?.some(m => m.kind === K.StaticKeyword) && member.initializer && !plain(member.initializer));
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
