// Mixins: functions returning a class expression that extends their parameter
// (`function Timestamped<T extends Constructor>(Base: T) { return class extends Base { ... }; }`).
//
// Each call makes a new class in JavaScript, so each application of a mixin in the program
// (`class Admin extends Timestamped(User)`, `const Stamped = Timestamped(User)`, or one mixin
// applied to another's result) becomes a class declaration of its own, written where the call
// is: the class expression's members, with the base parameter replaced by the class passed,
// the mixin's other parameters by the literal arguments, and its type parameter by the base's
// type. The mixin function itself has no run-time use left and is erased. `instanceof`,
// overriding and `super` calls then work as for any class hierarchy.
import ts from 'typescript';
import { blank, emitNode, emitNode as emit } from './source-edits.mjs';

const K = ts.SyntaxKind;

function stripParens(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}

// The class expression a mixin function returns, or undefined when `fn` is not a mixin.
function mixinClass(fn) {
  const body = fn.body;
  if (!body) return undefined;
  if (!ts.isBlock(body)) {
    const value = stripParens(body);
    return ts.isClassExpression(value) ? value : undefined;
  }
  const statements = body.statements;
  const last = statements[statements.length - 1];
  if (!last || !ts.isReturnStatement(last) || !last.expression) return undefined;
  const value = stripParens(last.expression);
  if (ts.isClassExpression(value)) return statements.length === 1 ? value : undefined;
  // `class Mixed extends Base { ... } return Mixed;`
  if (ts.isIdentifier(value) && statements.length === 2 && ts.isClassDeclaration(statements[0])
      && statements[0].name?.text === value.text) return statements[0];
  return undefined;
}

function literalArgument(node) {
  const value = stripParens(node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) || ts.isNumericLiteral(value)
      || ts.isBigIntLiteral(value) || value.kind === K.TrueKeyword || value.kind === K.FalseKeyword || value.kind === K.NullKeyword) {
    return value.getText();
  }
  if (ts.isPrefixUnaryExpression(value) && value.operator === K.MinusToken && ts.isNumericLiteral(value.operand)) {
    return `(${value.getText()})`;
  }
  if (ts.isIdentifier(value) && value.text === 'undefined') return 'undefined';
  return undefined;
}

export function lowerMixins({ checker, files, fail, edits, fresh, erased, importer, evaluationExtras }) {
  // ---- Mixin functions: module-level functions returning a class expression extending a parameter.
  const mixins = new Map();
  for (const file of files) {
    for (const statement of file.statements) {
      let fn;
      let nameNode;
      if (ts.isFunctionDeclaration(statement) && statement.body) {
        fn = statement;
        nameNode = statement.name;
      } else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
        const declaration = statement.declarationList.declarations[0];
        const init = declaration.initializer && stripParens(declaration.initializer);
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isIdentifier(declaration.name)) {
          fn = init;
          nameNode = declaration.name;
        }
      }
      if (!fn || !nameNode) continue;
      const classNode = mixinClass(fn);
      const heritage = classNode?.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      if (!heritage || !ts.isIdentifier(heritage.expression)) continue;
      const baseIndex = fn.parameters.findIndex(parameter => ts.isIdentifier(parameter.name)
        && parameter.name.text === heritage.expression.text);
      if (baseIndex < 0) continue;
      const symbol = checker.getSymbolAtLocation(nameNode);
      mixins.set(symbol, { fn, statement, name: nameNode.text, classNode, baseIndex, file });
    }
  }
  lowerLocalClasses({ checker, files, fail, edits, fresh, mixinClasses: new Set([...mixins.values()].map(mixin => mixin.classNode)) });
  if (!mixins.size) return;
  const mixinOf = callee => {
    if (!ts.isIdentifier(callee)) return undefined;
    let symbol = checker.getSymbolAtLocation(callee);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol && mixins.get(symbol);
  };

  // ---- Applications. A function also used otherwise (as a decorator, or as a value) is not
  // treated as a mixin: it stays, and compiles or fails as any function.
  const applied = new Map();
  const notMixins = new Set();
  for (const file of files) {
    (function visit(node) {
      if (ts.isIdentifier(node) && mixinOf(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
        const mixin = mixinOf(node);
        const declaration = ts.isFunctionDeclaration(mixin.statement) ? mixin.statement.name : mixin.statement.declarationList.declarations[0].name;
        if (node !== declaration && !(ts.isTypeQueryNode(node.parent))) {
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node) notMixins.add(mixin);
          else if (!applied.has(call)) applied.set(call, { call, mixin, file });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  for (const [symbol, mixin] of mixins) if (notMixins.has(mixin)) mixins.delete(symbol);
  for (const [call, application] of applied) if (notMixins.has(application.mixin)) applied.delete(call);
  if (!mixins.size) return;
  // Each application must be in a class's extends clause, a module-level const, or the base
  // argument of another application.
  const top = new Map();
  for (const application of applied.values()) {
    const { call, mixin } = application;
    const parent = call.parent;
    const base = call.arguments[mixin.baseIndex];
    if (!base) fail(call, `pass the base class to mixin ${mixin.name}`);
    const outer = ts.isCallExpression(parent) && applied.get(parent);
    if (outer && parent.arguments[outer.mixin.baseIndex] === call) continue;
    if (ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent) && ts.isClassDeclaration(parent.parent.parent)
        && ts.isSourceFile(parent.parent.parent.parent)) {
      top.set(call, { kind: 'heritage', statement: parent.parent.parent });
    } else if (ts.isVariableDeclaration(parent) && parent.initializer === call && ts.isIdentifier(parent.name)
        && ts.isVariableStatement(parent.parent.parent) && ts.isSourceFile(parent.parent.parent.parent)
        && parent.parent.declarations.length === 1 && (parent.parent.flags & ts.NodeFlags.Const)) {
      top.set(call, { kind: 'const', statement: parent.parent.parent, name: parent.name.text });
    } else {
      fail(call, `apply mixin ${mixin.name} in a class's extends clause or a module-level const (each call makes a new class)`);
    }
  }

  // ---- Generation.
  for (const [call, place] of top) {
    const file = call.getSourceFile();
    const at = place.statement.getStart(file);
    const classes = [];
    const names = [];
    const exported = place.statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword);
    const name = generate(call, place.kind === 'const' ? place.name : undefined);
    if (place.kind === 'const') {
      edits.get(file).push({ start: at, end: at, text: classes.slice(0, -1).join('\n') + '\n', order: 0 });
      const last = classes[classes.length - 1];
      edits.get(file).push({ start: at, end: place.statement.end, text: (exported ? 'export ' : '') + last });
    } else {
      edits.get(file).push({ start: at, end: at, text: classes.join('\n') + '\n', order: 0 });
      edits.get(file).push({ start: call.getStart(file), end: call.end, text: name });
    }
    // The modules as written name these classes nowhere: the evaluation at compile time reads
    // each as the base of the class extending it.
    let anchor = place.kind === 'const' ? place.name : place.statement.name.text;
    for (const generated of names.reverse()) {
      if (generated === anchor) continue;
      extra(file, `var ${generated} = Object.getPrototypeOf(${anchor});`);
      anchor = generated;
    }

    // The class an application makes, named `given` or a fresh name; inner applications first.
    function generate(application, given) {
      const { mixin } = applied.get(application);
      const baseArgument = application.arguments[mixin.baseIndex];
      const innerBase = stripParens(baseArgument);
      let baseText;
      if (ts.isCallExpression(innerBase) && applied.has(innerBase)) {
        baseText = generate(innerBase);
      } else if (ts.isIdentifier(innerBase) || ts.isPropertyAccessExpression(innerBase)) {
        baseText = innerBase.getText(file);
        const type = checker.getTypeAtLocation(innerBase);
        if (!type.getConstructSignatures().length) fail(innerBase, 'the base of a mixin must be a class');
      } else {
        fail(baseArgument, 'the base of a mixin must name a class or be another mixin\'s application');
      }
      const substitutions = new Map();
      mixin.fn.parameters.forEach((parameter, index) => {
        if (index === mixin.baseIndex) return;
        if (!ts.isIdentifier(parameter.name)) fail(parameter, 'parameters of a mixin must be plain names');
        const argument = application.arguments[index];
        const text = argument ? literalArgument(argument) : parameter.initializer ? literalArgument(parameter.initializer) : 'undefined';
        if (text === undefined) fail(argument ?? parameter, 'arguments of a mixin other than its base must be literals');
        substitutions.set(checker.getSymbolAtLocation(parameter.name), text);
      });
      const className = given ?? fresh(`${mixin.name}${baseText.replace(/[^A-Za-z0-9]/gu, '')}`);
      classes.push(classText(mixin, application, baseText, substitutions, className));
      names.push(className);
      return className;
    }
  }
  for (const mixin of mixins.values()) {
    const file = mixin.file;
    const statement = mixin.statement;
    const exported = statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
    edits.get(file).push({ start: statement.getStart(file), end: statement.end,
      text: `${exported}declare function ${mixin.name}(...__tsr_args: any[]): any;` });
    erased.add(statement);
  }

  function extra(file, text) {
    if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
    evaluationExtras.get(file).push(text);
  }

  // The declaration of the class `application` of `mixin` makes.
  function classText(mixin, application, baseText, substitutions, className) {
    const classNode = mixin.classNode;
    const file = application.getSourceFile();
    const mixinFile = classNode.getSourceFile();
    if (classNode.typeParameters?.length) fail(classNode, 'generic mixin classes are unsupported');
    if (ts.canHaveDecorators(classNode) && ts.getDecorators(classNode)?.length) fail(classNode, 'decorators on mixin classes are unsupported');
    const baseParameter = mixin.fn.parameters[mixin.baseIndex];
    const baseSymbol = checker.getSymbolAtLocation(baseParameter.name);
    const typeParameters = new Set((mixin.fn.typeParameters ?? []).map(parameter => checker.getSymbolAtLocation(parameter.name)));
    const innerName = ts.isClassDeclaration(classNode) || classNode.name ? classNode.name : undefined;
    const innerSymbol = innerName && checker.getSymbolAtLocation(innerName);
    // The constructor's `...args: any[]` forwarded with `super(...args)`: the base class's
    // parameters, each typed by position.
    const ctor = classNode.members.find(ts.isConstructorDeclaration);
    let restSymbol;
    let ctorParameters;
    if (ctor) {
      const [rest, ...others] = ctor.parameters;
      if (!rest || others.length || !rest.dotDotDotToken || !ts.isIdentifier(rest.name)) {
        fail(ctor, 'a mixin class constructor must take `...args: any[]` and pass them to super(...args)');
      }
      restSymbol = checker.getSymbolAtLocation(rest.name);
      const baseType = checker.getTypeAtLocation(stripParens(application.arguments[mixin.baseIndex]));
      const signatures = baseType.getConstructSignatures();
      if (signatures.length !== 1) fail(application, 'the base of a mixin with a constructor must have exactly one constructor signature');
      const signature = signatures[0];
      const declared = signature.getDeclaration();
      if (signature.hasRestParameter?.() || declared && declared.parameters.some(parameter => parameter.dotDotDotToken)) {
        fail(application, 'the base of a mixin with a constructor cannot take rest parameters');
      }
      const count = signature.getParameters().length;
      const required = signature.minArgumentCount;
      ctorParameters = Array.from({ length: count }, (_, index) =>
        `__tsr_c${index}${index >= required ? '?' : ''}: ConstructorParameters<typeof ${baseText}>[${index}]`);
    }
    const forwarded = () => ctorParameters.map((_, index) => `__tsr_c${index}`).join(', ');
    const override = node => {
      if (node === ctor?.parameters[0]) return ctorParameters.join(', ');
      if (ts.isSpreadElement(node) && ts.isIdentifier(node.expression) && restSymbol
          && checker.getSymbolAtLocation(node.expression) === restSymbol) {
        if (!ts.isCallExpression(node.parent) || node.parent.expression.kind !== K.SuperKeyword) {
          fail(node, 'a mixin constructor may only pass its arguments to super(...args)');
        }
        return forwarded();
      }
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) return undefined;
        if ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isPropertySignature(parent)
          || ts.isMethodSignature(parent)) && parent.name === node) return undefined;
        let symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
        if (!symbol) return undefined;
        if (restSymbol && symbol === restSymbol) fail(node, 'a mixin constructor may only pass its arguments to super(...args)');
        if (symbol === baseSymbol) return baseText;
        if (innerSymbol && symbol === innerSymbol) return className;
        if (typeParameters.has(symbol)) return `(typeof ${baseText})`;
        if (substitutions.has(symbol)) {
          if (ts.isShorthandPropertyAssignment(parent)) return `${node.text}: ${substitutions.get(symbol)}`;
          return substitutions.get(symbol);
        }
        const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
        if (!declaration) return undefined;
        const inside = declaration.getSourceFile() === mixinFile && declaration.pos >= classNode.pos && declaration.end <= classNode.end;
        if (inside) return undefined;
        if (declaration.getSourceFile() === mixinFile && declaration.pos >= mixin.fn.pos && declaration.end <= mixin.fn.end) {
          fail(node, `a mixin class can only use its base, literal parameters and module-level names (${node.text})`);
        }
        if (mixinFile !== file && (files.has(declaration.getSourceFile()) || symbol.flags & ts.SymbolFlags.Alias)) {
          const isModuleLevel = ts.isSourceFile(declaration.parent) || ts.isSourceFile(declaration.parent?.parent?.parent)
            || symbol.flags & ts.SymbolFlags.Alias;
          if (isModuleLevel) {
            const name = importer.nameIn(file, symbol, node, `mixin ${mixin.name}`);
            return ts.isShorthandPropertyAssignment(parent) ? `${node.text}: ${name}` : name;
          }
        }
        if (mixinFile !== file && !(declaration.getSourceFile().isDeclarationFile) && file.locals?.has(node.escapedText)) {
          fail(node, `${node.text} names something else in the module applying mixin ${mixin.name}`);
        }
      }
      return undefined;
    };
    const heritage = classNode.heritageClauses.map(clause => emit(clause, override)).join(' ');
    const members = classNode.members.map(member => emit(member, override)).join('\n  ');
    return `class ${className} ${heritage} {\n  ${members}\n}`;
  }
}


// Classes declared inside functions (`class Point { ... }` or `const Point = class { ... }` in
// a function body). JavaScript makes a new class each time the declaration runs; that is
// unobservable when the class captures nothing from the function, has no static state, and is
// only constructed (never tested with `instanceof` or used as a value), so such a class is
// declared once at module level instead. Others fail at conversion as before.
function lowerLocalClasses({ checker, files, fail, edits, fresh, mixinClasses }) {
  for (const file of files) {
    const found = [];
    (function visit(node, inFunction) {
      if (inFunction && (ts.isClassDeclaration(node) || ts.isClassExpression(node)) && !mixinClasses.has(node)) found.push(node);
      ts.forEachChild(node, child => visit(child, inFunction || ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)));
    })(file, false);
    const hoisted = new Map();
    for (const node of found) {
      let binding;
      let statement;
      if (ts.isClassDeclaration(node)) {
        if (!node.name) continue;
        binding = node.name;
        statement = node;
      } else {
        const declaration = node.parent;
        if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== node || !ts.isIdentifier(declaration.name)
            || !ts.isVariableStatement(declaration.parent.parent) || declaration.parent.declarations.length !== 1
            || !(declaration.parent.flags & ts.NodeFlags.Const)) continue;
        binding = declaration.name;
        statement = declaration.parent.parent;
      }
      const symbol = checker.getSymbolAtLocation(binding);
      const classSymbol = ts.isClassExpression(node) && node.name ? checker.getSymbolAtLocation(node.name) : undefined;
      hoisted.set(node, { node, binding, statement, symbol, classSymbol });
    }
    const reasons = new Map();
    for (const item of hoisted.values()) reasons.set(item, whyNot(item));
    // A class extending another local class moves only with it.
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of hoisted.values()) {
        if (reasons.get(item)) continue;
        const base = baseOf(item);
        if (base && reasons.get(base)) {
          reasons.set(item, 'it extends a class that stays in the function');
          changed = true;
        }
      }
    }
    for (const item of hoisted.values()) {
      // Others stay (code that runs only at compile time, such as a decorator, may hold any class);
      // compiling them fails.
      if (reasons.get(item)) continue;
      item.name = fresh(item.binding.text);
    }
    for (const item of hoisted.values()) {
      if (reasons.get(item)) continue;
      const own = new Set([item.symbol, item.classSymbol].filter(Boolean));
      const renamed = node => {
        if (!ts.isIdentifier(node)) return undefined;
        const symbol = checker.getSymbolAtLocation(node);
        for (const other of hoisted.values()) {
          if (other.name && (symbol === other.symbol || other.classSymbol && symbol === other.classSymbol)) return other.name;
        }
        return undefined;
      };
      const heritage = (item.node.heritageClauses ?? []).map(clause => emitNode(clause, renamed)).join(' ');
      const members = item.node.members.map(member => emitNode(member, renamed)).join('\n  ');
      let topLevel = item.node;
      while (!ts.isSourceFile(topLevel.parent)) topLevel = topLevel.parent;
      const at = topLevel.getStart(file);
      edits.get(file).push({ start: at, end: at, text: `class ${item.name} ${heritage} {\n  ${members}\n}\n`, order: 0 });
      edits.get(file).push(blank(file.text, item.statement.getStart(file), item.statement.end));
      // Uses of the class in the function, outside itself.
      const moved = new Set([...hoisted.values()].filter(other => other.name).map(other => other.statement));
      (function visit(node) {
        if (moved.has(node)) return;
        if (ts.isIdentifier(node) && own.has(checker.getSymbolAtLocation(node))) {
          edits.get(file).push({ start: node.getStart(file), end: node.end, text: item.name });
        }
        ts.forEachChild(node, visit);
      })(scopeOf(item.statement));
    }

    function baseOf(item) {
      const heritage = item.node.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      if (!heritage || !ts.isIdentifier(heritage.expression)) return undefined;
      const symbol = checker.getSymbolAtLocation(heritage.expression);
      return [...hoisted.values()].find(other => other.symbol === symbol);
    }

    function whyNot(item) {
      const { node } = item;
      if (node.typeParameters?.length) return 'it is generic';
      if (ts.canHaveDecorators(node) && ts.getDecorators(node)?.length) return 'it is decorated';
      for (const member of node.members) {
        const isStatic = ts.isClassStaticBlockDeclaration(member) || member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword);
        if (isStatic && !ts.isMethodDeclaration(member)) return 'it has static state';
        if (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length) return 'it is decorated';
        if (member.name && ts.isComputedPropertyName(member.name)) return 'it has computed member names';
      }
      // Captures: names declared in the enclosing functions.
      let capture;
      (function visit(node) {
        if (capture) return;
        if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
            && !(ts.isQualifiedName(node.parent) && node.parent.right === node)) {
          const symbol = checker.getSymbolAtLocation(node);
          const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
          const inHoisted = declaration && [...hoisted.keys()].some(other => declaration.pos >= other.pos && declaration.end <= other.end
            && declaration.getSourceFile() === other.getSourceFile());
          if (declaration && !inHoisted && declaration.getSourceFile() === file && !(declaration.pos >= item.node.pos && declaration.end <= item.node.end)
              && symbol !== item.symbol && !ts.isSourceFile(scopeOf(declaration)) && !hoisted.has(declaration)
              && ![...hoisted.values()].some(other => other.symbol === symbol)) capture = node.text;
        }
        ts.forEachChild(node, visit);
      })(node);
      if (capture) return `it uses ${capture} from the function`;
      // Uses of the class: constructed, extended by another local class, or named as a type.
      let misuse;
      (function visit(node) {
        if (misuse || node === item.statement) return;
        if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === item.symbol) {
          const parent = node.parent;
          const typePosition = ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent);
          const constructed = ts.isNewExpression(parent) && parent.expression === node;
          const extended = ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent);
          const staticCall = ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent)
            && parent.parent.expression === parent;
          if (!typePosition && !constructed && !extended && !staticCall) misuse = node;
        }
        ts.forEachChild(node, visit);
      })(scopeOf(item.statement));
      if (misuse) return ts.isBinaryExpression(misuse.parent) && misuse.parent.operatorToken.kind === K.InstanceOfKeyword
        ? 'instanceof tests it (each call makes a new class)' : 'it is used as a value';
      return undefined;
    }
  }
}

function scopeOf(node) {
  let current = node.parent;
  while (current && !ts.isFunctionLike(current) && !ts.isSourceFile(current) && !ts.isClassStaticBlockDeclaration(current)) {
    current = current.parent;
  }
  return current;
}
