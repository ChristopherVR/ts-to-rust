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
import { blank, emitNode as emit } from './source-edits.mjs';
import { lowerLocalClasses } from './local-classes.mjs';
import { written } from './decorators.mjs';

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

// The function a decorator factory returns, when it is a mixin (`function tagged(tag: string) {
// return <T extends Constructor>(target: T, context: ClassDecoratorContext) => class extends target { ... }; }`).
function factoryMixin(fn) {
  const body = fn.body;
  if (!body || !ts.isBlock(body) || body.statements.length !== 1 || !ts.isReturnStatement(body.statements[0])) return undefined;
  const inner = body.statements[0].expression && stripParens(body.statements[0].expression);
  if (!inner || !(ts.isArrowFunction(inner) || ts.isFunctionExpression(inner))) return undefined;
  return inner;
}

// An expression evaluating to the same value whenever it runs, with no effects: literals, consts
// and object, array and template literals and arithmetic of them.
// Whether code in `scope` assigns the binding `symbol`.
function assigned(scope, symbol, checker) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
      const parent = node.parent;
      if (ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
            && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
          || ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isShorthandPropertyAssignment(parent)
            && ts.isObjectLiteralExpression(parent.parent)) found = true;
    }
    ts.forEachChild(node, visit);
  })(scope);
  return found;
}

// `local`: the code an argument of an application in a function is evaluated before (its
// statement, or for a call inside a larger expression the whole function). The argument may also
// read the function's `const`s, and its other locals and parameters that code does not assign.
function pureArgument(node, checker, local = undefined) {
  node = stripParens(node);
  if (literalArgument(node) !== undefined || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (local && declaration && (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) && ts.isIdentifier(declaration.name)
        && !(ts.isVariableDeclaration(declaration) && ts.isVariableStatement(declaration.parent.parent)
          && ts.isSourceFile(declaration.parent.parent.parent))) {
      return !assigned(local, symbol, checker);
    }
    return Boolean(declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const
      && (local || ts.isVariableStatement(declaration.parent.parent) && ts.isSourceFile(declaration.parent.parent.parent)));
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(property => ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)
      && pureArgument(property.initializer, checker, local) || ts.isShorthandPropertyAssignment(property) && pureArgument(property.name, checker, local));
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(element => pureArgument(element, checker, local));
  if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => pureArgument(span.expression, checker, local));
  if (ts.isBinaryExpression(node)) {
    return [K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken].includes(node.operatorToken.kind)
      && pureArgument(node.left, checker, local) && pureArgument(node.right, checker, local);
  }
  if (ts.isPrefixUnaryExpression(node)) return [K.MinusToken, K.PlusToken, K.ExclamationToken].includes(node.operator) && pureArgument(node.operand, checker, local);
  return false;
}

export function lowerMixins({ program, checker, files, fail, edits, fresh, erased, importer, evaluationExtras, replacements, instanceHooks, classNames = new Map() }) {
  // Whether a function is used as a decorator (`@f` or `@f(...)`) anywhere.
  let decorators;
  const decorates = symbol => {
    if (!decorators) {
      decorators = new Set();
      for (const file of files) {
        if (!file.text.includes('@')) continue;
        (function visit(node) {
          if (ts.isDecorator(node)) {
            let callee = stripParens(node.expression);
            if (ts.isCallExpression(callee)) callee = stripParens(callee.expression);
            let target = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee) : undefined;
            if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
            if (target) decorators.add(target);
          }
          ts.forEachChild(node, visit);
        })(file);
      }
    }
    return decorators.has(symbol);
  };
  // ---- Mixin functions: module-level functions returning a class expression extending a parameter.
  const mixins = new Map();
  const factories = new Map();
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
      const inner = factoryMixin(fn);
      if (inner) {
        const classNode = mixinClass(inner);
        const heritage = classNode?.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
        const extending = heritage && ts.isIdentifier(heritage.expression) && inner.parameters[0] && ts.isIdentifier(inner.parameters[0].name)
          && inner.parameters[0].name.text === heritage.expression.text;
        // A class not extending the decorated one (`return class { ... }`) replaces it too.
        if (classNode && inner.parameters[0] && (extending || !classNode.heritageClauses)) {
          factories.set(checker.getSymbolAtLocation(nameNode), { fn: inner, outer: fn, statement, name: nameNode.text, classNode, baseIndex: 0, file,
            plain: !extending });
        }
        continue;
      }
      const classNode = mixinClass(fn);
      const heritage = classNode?.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      if (classNode && !classNode.heritageClauses && fn.parameters[0]) {
        // Otherwise it is a class in a function (src/local-classes.mjs), which may be its result.
        if (!decorates(checker.getSymbolAtLocation(nameNode))) continue;
        // `return class { ... }`: only a class decorator replacing the class with it is lowered.
        mixins.set(checker.getSymbolAtLocation(nameNode), { fn, statement, name: nameNode.text, classNode, baseIndex: 0, file, plain: true });
        continue;
      }
      if (!heritage || !ts.isIdentifier(heritage.expression)) continue;
      const baseIndex = fn.parameters.findIndex(parameter => ts.isIdentifier(parameter.name)
        && parameter.name.text === heritage.expression.text);
      const symbol = checker.getSymbolAtLocation(nameNode);
      if (baseIndex < 0) {
        // A factory returning a class that extends a module-level class (`function make(s) {
        // return class extends Animal { ... }; }`), used only as the base of module-level classes
        // (`class Loud extends make('!')`): each application is a class of its own, as for mixins.
        const base = checker.getSymbolAtLocation(heritage.expression)?.valueDeclaration;
        if (!base || !ts.isClassDeclaration(base) || !ts.isSourceFile(base.parent) || base.getSourceFile() !== file) continue;
        let onlyBases = true;
        let applications = 0;
        (function visit(node) {
          if (ts.isIdentifier(node) && node !== nameNode && checker.getSymbolAtLocation(node) === symbol) {
            const call = node.parent;
            const clause = call.parent;
            if (ts.isCallExpression(call) && call.expression === node && ts.isExpressionWithTypeArguments(clause)
                && ts.isHeritageClause(clause.parent) && ts.isClassDeclaration(clause.parent.parent) && ts.isSourceFile(clause.parent.parent.parent)) applications++;
            else onlyBases = false;
          }
          ts.forEachChild(node, visit);
        })(file);
        if (!onlyBases || !applications) continue;
        mixins.set(symbol, { fn, statement, name: nameNode.text, classNode, baseIndex: -1, fixedBase: heritage.expression.text, file });
        continue;
      }
      mixins.set(symbol, { fn, statement, name: nameNode.text, classNode, baseIndex, file });
    }
  }
  // A class decorator applying a mixin to its target (`function dec(t, c) { return wrap(t); }`,
  // `wrap` a mixin of one parameter) replaces the class as the mixin would.
  const delegating = new Set();
  for (const file of files) {
    for (const statement of file.statements) {
      if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body || statement.body.statements.length !== 1) continue;
      const symbol = checker.getSymbolAtLocation(statement.name);
      const only = statement.body.statements[0];
      const call = ts.isReturnStatement(only) && only.expression && stripParens(only.expression);
      const target = statement.parameters[0];
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.arguments.length !== 1
          || !target || !ts.isIdentifier(target.name) || !decorates(symbol)) continue;
      const argument = stripParens(call.arguments[0]);
      if (!ts.isIdentifier(argument) || checker.getSymbolAtLocation(argument) !== checker.getSymbolAtLocation(target.name)) continue;
      let callee = checker.getSymbolAtLocation(call.expression);
      if (callee && callee.flags & ts.SymbolFlags.Alias) callee = checker.getAliasedSymbol(callee);
      const mixin = callee && mixins.get(callee);
      if (!mixin || mixin.plain || mixin.baseIndex !== 0 || mixin.fn.parameters.length !== 1 || mixin.delegate) continue;
      mixins.set(symbol, { ...mixin, statement, name: statement.name.text, file, delegate: mixin });
      delegating.add(statement);
    }
  }
  const options = program.getCompilerOptions();
  const nativeFields = options.target >= ts.ScriptTarget.ES2022 && options.useDefineForClassFields !== false;
  lowerLocalClasses({ checker, files, fail, edits, fresh, instanceHooks, nativeFields, classNames,
    mixinClasses: new Set([...mixins.values(), ...factories.values()].map(mixin => mixin.classNode)) });
  if (!mixins.size && !factories.size) return;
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
  const decoratorUses = new Set();
  for (const file of files) {
    (function visit(node) {
      if (delegating.has(node)) return;
      if (ts.isIdentifier(node) && mixinOf(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
        const mixin = mixinOf(node);
        const declaration = ts.isFunctionDeclaration(mixin.statement) ? mixin.statement.name : mixin.statement.declarationList.declarations[0].name;
        if (node !== declaration && !(ts.isTypeQueryNode(node.parent))) {
          const call = node.parent;
          if (ts.isDecorator(call) && mixin.baseIndex === 0) decoratorUses.add(node);
          else if (!ts.isCallExpression(call) || call.expression !== node || mixin.plain) notMixins.add(mixin);
          else if (!applied.has(call)) applied.set(call, { call, mixin, file });
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  for (const [symbol, mixin] of mixins) if (notMixins.has(mixin) || notMixins.has(mixin.delegate)) mixins.delete(symbol);
  for (const [call, application] of applied) if (notMixins.has(application.mixin)) applied.delete(call);
  lowerReplacingDecorators();
  if (!mixins.size) return;
  // A function-local application makes a fresh constructor every time it runs.
  // Only construction may observe the binding; comparing or passing the constructor
  // would expose the difference between calls.
  function constructionSite(call) {
    let site = call;
    while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
    const parent = site.parent;
    const owner = ts.findAncestor(site, node => ts.isFunctionLike(node) || ts.isClassLike(node));
    if (!owner || !ts.isFunctionLike(owner) || ts.findAncestor(owner, ts.isClassLike)) return undefined;
    // Arguments other than literals are evaluated where the call is: the class is made there.
    const { mixin } = applied.get(call);
    const literal = call.arguments.every((argument, index) => index === mixin.baseIndex || literalArgument(argument) !== undefined);
    const statement = ts.findAncestor(site, node => ts.isStatement(node) && ts.isBlock(node.parent));
    if (ts.isNewExpression(parent) && parent.expression === site) {
      if (literal) return { kind: 'construct', site };
      return statement && ts.findAncestor(statement, ts.isFunctionLike) === owner ? { kind: 'local', statement, site } : undefined;
    }
    // `return M(User)`: a class made each time the function runs, returned.
    if (ts.isReturnStatement(parent) && parent.expression === site && ts.isBlock(parent.parent)) return { kind: 'local', statement: parent, site };
    if (!ts.isVariableDeclaration(parent) || parent.initializer !== site || !ts.isIdentifier(parent.name)
        || !ts.isVariableStatement(parent.parent.parent) || !ts.isBlock(parent.parent.parent.parent)
        || parent.parent.declarations.length !== 1 || !(parent.parent.flags & ts.NodeFlags.Const)) return undefined;
    const symbol = checker.getSymbolAtLocation(parent.name);
    const uses = [];
    let value = false;
    (function visit(node) {
      if (ts.isIdentifier(node) && node !== parent.name && node.text === parent.name.text
          && (ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node)) === symbol) {
        if (!ts.isNewExpression(node.parent) || node.parent.expression !== node || node.pos < parent.end
            || ts.findAncestor(node, ts.isFunctionLike) !== owner) value = true;
        uses.push(node);
      }
      ts.forEachChild(node, visit);
    })(owner);
    // Used as a value (passed, returned, tested with instanceof): a class declared where the call
    // is, which src/local-classes.mjs makes anew each time the function runs, as the call does.
    if (value || !literal) return { kind: 'local', statement: parent.parent.parent, name: parent.name.text };
    return { kind: 'construct', statement: parent.parent.parent, uses };
  }

  // The class itself cannot have definition-time effects or expose its own identity.
  function checkConstruction(mixin) {
    const node = mixin.classNode;
    const self = node.name && checker.getSymbolAtLocation(node.name);
    for (const member of node.members) {
      if (ts.isClassStaticBlockDeclaration(member) || member.modifiers?.some(m => m.kind === K.StaticKeyword)
          || member.name && ts.isComputedPropertyName(member.name)) {
        fail(member, 'a function-local mixin cannot have static members or computed member names');
      }
      (function visit(child) {
        if (ts.isDecorator(child) || ts.isPrivateIdentifier(child)
            || self && ts.isIdentifier(child) && checker.getSymbolAtLocation(child) === self) {
          fail(child, 'a function-local mixin cannot use decorators, private names or its own class identity');
        }
        ts.forEachChild(child, visit);
      })(member);
    }
  }

  // Each outer application determines where to emit its whole inheritance chain.
  const top = new Map();
  for (const application of applied.values()) {
    const { call, mixin } = application;
    const parent = call.parent;
    const base = mixin.baseIndex < 0 || call.arguments[mixin.baseIndex];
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
      const place = constructionSite(call);
      if (!place) fail(call, `apply mixin ${mixin.name} in a class's extends clause or a module-level const, or construct it directly`);
      top.set(call, place);
    }
  }

  // ---- Generation.
  for (const [call, place] of top) {
    const file = call.getSourceFile();
    const at = place.kind === 'construct' ? file.end : place.statement.getStart(file);
    const classes = [];
    const names = [];
    const exported = place.statement?.modifiers?.some(modifier => modifier.kind === K.ExportKeyword);
    const name = generate(call, place.kind === 'const' ? place.name : undefined);
    if (place.kind === 'local') {
      if (place.site) {
        edits.get(file).push({ start: at, end: at, text: `${classes.join('\n')}\n` });
        edits.get(file).push({ start: place.site.getStart(file), end: place.site.end, text: name });
      } else {
        edits.get(file).push({ start: at, end: place.statement.end, text: `${classes.join('\n')}\nconst ${place.name} = ${name};` });
      }
      // The classes in the function are lowered in another pass (src/class-rewrite.mjs).
      classNames.set('\0deferred class values', true);
      continue;
    }
    if (place.kind === 'construct') {
      edits.get(file).push({ start: at, end: at, text: '\n' + classes.join('\n') + '\n' });
      if (place.statement) edits.get(file).push(blank(file.text, place.statement.getStart(file), place.statement.end));
      for (const use of place.uses ?? [place.site]) {
        const start = use.getStart(file);
        if (edits.get(file).some(edit => edit.start < use.end && edit.end > start)) {
          fail(use, 'construct the mixin separately from another local class construction');
        }
        edits.get(file).push({ start, end: use.end, text: name });
      }
      continue;
    }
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
      const local = place.kind === 'construct' || place.kind === 'local';
      if (local) checkConstruction(mixin);
      const baseArgument = application.arguments[mixin.baseIndex];
      const innerBase = baseArgument && stripParens(baseArgument);
      let baseText;
      if (mixin.baseIndex < 0) {
        baseText = mixin.fixedBase;
      } else if (ts.isCallExpression(innerBase) && applied.has(innerBase)) {
        baseText = generate(innerBase);
      } else if (ts.isIdentifier(innerBase) || ts.isPropertyAccessExpression(innerBase)) {
        if (local) {
          const symbol = ts.isIdentifier(innerBase) && checker.getSymbolAtLocation(innerBase);
          const declaration = symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).valueDeclaration;
          if (!declaration || !ts.isClassDeclaration(declaration) || !ts.isSourceFile(declaration.parent)) {
            fail(innerBase, 'a function-local mixin needs a module-level base class');
          }
        }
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
        let text = argument ? literalArgument(argument) : parameter.initializer ? literalArgument(parameter.initializer) : 'undefined';
        if (text === undefined && argument && place.kind === 'local') {
          // Evaluated once, where the call is, into a local const the class (made there) reads.
          const scope = place.site ? ts.findAncestor(place.site, ts.isFunctionLike) : place.statement;
          if (!pureArgument(argument, checker, scope)) {
            fail(argument, 'arguments of a mixin applied in a function, other than its base, must be literals, consts, or locals and parameters that its statement (inside a larger expression, its function) does not assign, or object and array literals and arithmetic of them');
          }
          text = fresh(`__tsr_${mixin.name}_${parameter.name.text}`);
          classes.push(`const ${text} = ${argument.getText(file)};`);
        } else if (text === undefined && argument) {
          if (local) fail(argument, 'a function-local mixin needs literal arguments besides the base class');
          if (!pureArgument(argument, checker)) {
            fail(argument, 'arguments of a mixin other than its base must be literals, consts, or object and array literals and arithmetic of them');
          }
          // Evaluated once, where the call is, into a module-level const the class reads.
          text = fresh(`__tsr_${mixin.name}_${parameter.name.text}`);
          // Typed as the parameter is, where that type means the same in the calling module.
          const typeNames = [];
          (function names(node) { if (ts.isTypeReferenceNode(node)) typeNames.push(node.typeName); ts.forEachChild(node, names); })(parameter.type ?? argument);
          const sameMeaning = parameter.type && typeNames.every(typeName => {
            const symbol = checker.getSymbolAtLocation(ts.isQualifiedName(typeName) ? typeName.left : typeName);
            const declaration = symbol?.declarations?.[0];
            return declaration && !ts.isTypeParameterDeclaration(declaration)
              && (declaration.getSourceFile() === file || declaration.getSourceFile().isDeclarationFile || mixin.file === file);
          });
          classes.push(`const ${text}${sameMeaning ? ': ' + parameter.type.getText(mixin.file) : ''} = ${argument.getText(file)};`);
          // The modules as loaded at compile time compute it again (it has no effects).
          extra(file, `var ${text} = ${argument.getText(file)};`);
        }
        if (text === undefined) fail(parameter, 'the default value of a mixin parameter must be a literal');
        substitutions.set(checker.getSymbolAtLocation(parameter.name), text);
      });
      const className = given ?? fresh(`${mixin.name}${baseText.replace(/[^A-Za-z0-9]/gu, '')}`);
      if (local && place.kind === 'local') classNames.set(`\0local\0${className}`, mixin.classNode.name?.text ?? '');
      else named(file, className, mixin);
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

  // ---- Class decorators returning `class extends target { ... }`: the class is replaced by a
  // subclass of itself. The class as written takes a fresh name; each replacing decorator, in the
  // order they apply (the last written first), makes a class extending the one before, written as
  // a mixin application; the last takes the class's name, which the class's own body and every
  // other reference see, as in JavaScript.
  function lowerReplacingDecorators() {
    const factoryOf = callee => {
      if (!ts.isIdentifier(callee)) return undefined;
      let symbol = checker.getSymbolAtLocation(callee);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      return symbol && factories.get(symbol);
    };
    const usedFactories = new Set();
    const badFactories = new Set();
    const classes = [];
    for (const file of files) {
      (function visit(node) {
        if (ts.isIdentifier(node) && factoryOf(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
          const factory = factoryOf(node);
          const declaration = ts.isFunctionDeclaration(factory.statement) ? factory.statement.name : factory.statement.declarationList.declarations[0].name;
          if (node !== declaration && !ts.isTypeQueryNode(node.parent)) {
            if (ts.isCallExpression(node.parent) && node.parent.expression === node && ts.isDecorator(node.parent.parent)) usedFactories.add(factory);
            else badFactories.add(factory);
          }
        }
        if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && ts.getDecorators(node)?.length) classes.push(node);
        ts.forEachChild(node, visit);
      })(file);
    }
    for (const node of classes) {
      const replacing = [];
      for (const decorator of ts.getDecorators(node)) {
        const expression = decorator.expression;
        if (ts.isIdentifier(expression) && decoratorUses.has(expression) && mixinOf(expression)) {
          replacing.push({ decorator, mixin: mixinOf(expression), args: [] });
        } else if (ts.isCallExpression(expression) && factoryOf(expression.expression) && !badFactories.has(factoryOf(expression.expression))) {
          replacing.push({ decorator, mixin: factoryOf(expression.expression), args: expression.arguments });
        }
      }
      if (!replacing.length) continue;
      const file = node.getSourceFile();
      const statement = ts.isClassDeclaration(node) ? node : node.parent?.parent?.parent;
      const modifiers = statement?.modifiers ?? [];
      const defaulted = modifiers.find(modifier => modifier.kind === K.DefaultKeyword);
      const isAnonymousDefault = ts.isClassDeclaration(node) && !node.name && Boolean(defaulted);
      const name = ts.isClassDeclaration(node)
        ? (node.name?.text ?? (isAnonymousDefault ? fresh('__tsr_default') : undefined))
        : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) && !node.name ? node.parent.name.text : undefined;
      if (!name || !ts.isSourceFile(statement.parent) || ts.isVariableStatement(statement) && !(statement.declarationList.flags & ts.NodeFlags.Const)) {
        fail(replacing[0].decorator, 'a class decorator replacing the class needs a class declared at module level (or the value of a module-level const)');
      }
      if (node.typeParameters?.length) fail(replacing[0].decorator, 'a class decorator replacing a generic class is unsupported');
      const exported = modifiers.find(modifier => modifier.kind === K.ExportKeyword);
      const baseName = fresh(`${name}_decorated`);
      const edits_ = edits.get(file);
      if (exported) edits_.push(blank(file.text, exported.getStart(file), exported.end));
      if (defaulted) edits_.push(blank(file.text, defaulted.getStart(file), defaulted.end));
      if (ts.isClassDeclaration(node)) {
        if (node.name) edits_.push({ start: node.name.getStart(file), end: node.name.end, text: baseName });
        else {
          const classKw = node.getChildren(file).find(token => token.kind === K.ClassKeyword);
          edits_.push({ start: classKw.end, end: classKw.end, text: ' ' + baseName });
        }
      } else {
        // `const C = class { ... };` becomes `const C_decorated = class { ... };`.
        const declarationName = node.parent.name;
        edits_.push({ start: declarationName.getStart(file), end: declarationName.end, text: baseName });
      }
      const defaultSymbol = isAnonymousDefault
        ? checker.getSymbolAtLocation(file)?.exports?.get(ts.escapeLeadingUnderscores('default'))
        : undefined;
      const baseType = ts.isClassDeclaration(node)
        ? (node.name ? checker.getTypeAtLocation(node.name) : checker.getTypeOfSymbolAtLocation(defaultSymbol, node))
        : checker.getTypeAtLocation(node.parent.name);
      const exportPrefix = exported ? (defaulted ? 'export default ' : 'export ') : '';
      const texts = [];
      const names = [];
      let base = baseName;
      // Decorators apply from the last written to the first.
      const order = [...replacing].reverse();
      order.forEach((item, index) => {
        const substitutions = new Map();
        if (item.mixin.outer) {
          item.mixin.outer.parameters.forEach((parameter, position) => {
            if (!ts.isIdentifier(parameter.name)) fail(parameter, 'parameters of a decorator factory must be plain names');
            const argument = item.args[position];
            const text = argument ? literalArgument(argument) : parameter.initializer ? literalArgument(parameter.initializer) : 'undefined';
            if (text === undefined) fail(argument ?? parameter, 'arguments of a decorator factory replacing the class must be literals');
            substitutions.set(checker.getSymbolAtLocation(parameter.name), text);
          });
          usedFactories.add(item.mixin);
        }
        const last = index === order.length - 1;
        const className = last ? name : fresh(`${name}_${item.mixin.name}`);
        named(file, className, item.mixin);
        let text = classText(item.mixin, item.decorator, base, substitutions, className, baseType);
        if (last) text = text.slice(0, -1) + shadowedStatics(node, baseName, replacing.map(entry => entry.mixin.classNode)) + '}';
        texts.push((last ? exportPrefix : '') + text);
        names.push(className);
        base = className;
      });
      edits_.push({ start: statement.end, end: statement.end, text: '\n' + texts.join('\n'), order: 0 });
      // At compile time the modules as written define only the final class: each class it
      // extends is read from it.
      // A class replaced by one not extending it is not reachable there: it may have no static
      // fields, whose values would come from there.
      if (isAnonymousDefault) extra(file, `var ${name} = exports.default;`);
      let anchor = name;
      const links = [...names.slice(0, -1)].reverse().concat(baseName);
      for (const [index, generated] of links.entries()) {
        if (order[order.length - 1 - index].mixin.plain) {
          const statics = node.members.find(member => ts.isPropertyDeclaration(member) && member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
          if (statics) fail(statics, 'a class a decorator replaces with a class not extending it cannot have static fields');
          break;
        }
        extra(file, `var ${generated} = Object.getPrototypeOf(${anchor});`);
        anchor = generated;
      }
      for (const item of replacing) replacements.decorators.add(item.decorator);
      replacements.names.set(node, baseName);
      classNames.set(`${file.fileName}\0${baseName}`, isAnonymousDefault ? 'default' : name);
    }
    for (const factory of usedFactories) {
      if (badFactories.has(factory)) continue;
      const statement = factory.statement;
      const exportedFactory = statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ? 'export ' : '';
      edits.get(factory.file).push({ start: statement.getStart(factory.file), end: statement.end,
        text: `${exportedFactory}declare function ${factory.name}(...__tsr_args: any[]): any;` });
      erased.add(statement);
    }
  }

  // Static fields of a replaced class that code writes through its name (`C.count += 1`): in
  // JavaScript the write defines the field on the replacement, which reads it from then on.
  // Nothing can write the field of the class as written once it is defined (its name is the
  // replacement's, and `this` in static methods is unsupported), so the replacement's own copy,
  // made as it is defined, reads as JavaScript reads.
  function shadowedStatics(node, baseName, replacementClasses) {
    const classSymbol = ts.isClassDeclaration(node)
      ? (node.name ? checker.getSymbolAtLocation(node.name)
        : checker.getSymbolAtLocation(node.getSourceFile())?.exports?.get(ts.escapeLeadingUnderscores('default')))
      : checker.getSymbolAtLocation(node.parent.name);
    const writtenNames = new Set();
    if (classSymbol) {
      for (const file of files) {
        (function visit(child) {
          if (ts.isPropertyAccessExpression(child) && ts.isIdentifier(child.expression) && written(child)) {
            let symbol = checker.getSymbolAtLocation(child.expression);
            if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
            if (symbol === classSymbol) writtenNames.add(child.name.text);
          }
          ts.forEachChild(child, visit);
        })(file);
      }
    }
    const own = new Set(replacementClasses.flatMap(classNode => classNode.members
      .filter(member => member.name && ts.isIdentifier(member.name)).map(member => member.name.text)));
    return node.members.filter(member => ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)
      && member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword)
      && !member.modifiers.some(modifier => modifier.kind === K.AccessorKeyword || modifier.kind === K.ReadonlyKeyword)
      && writtenNames.has(member.name.text) && !own.has(member.name.text))
      .map(member => {
        const type = member.type ? member.type.getText(member.getSourceFile())
          : checker.typeToString(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(member)), member, ts.TypeFormatFlags.NoTruncation);
        return `  static ${member.name.text}: ${type} = ${baseName}.${member.name.text};\n`;
      }).join('');
  }

  // A class written for a mixin's class has the name JavaScript gives that class: its own name,
  // or '' for an anonymous class expression (a call result names no class).
  function named(file, className, mixin) {
    classNames.set(`${file.fileName}\0${className}`, mixin.classNode.name?.text ?? '');
  }

  function extra(file, text) {
    if (!evaluationExtras.has(file)) evaluationExtras.set(file, []);
    evaluationExtras.get(file).push(text);
  }

  // The declaration of the class `application` of `mixin` makes.
  function classText(mixin, application, baseText, substitutions, className, baseType) {
    const classNode = mixin.classNode;
    const file = application.getSourceFile();
    const scope = mixin.outer ?? mixin.fn;
    const mixinFile = classNode.getSourceFile();
    if (classNode.typeParameters?.length) fail(classNode, 'generic mixin classes are unsupported');
    if (ts.canHaveDecorators(classNode) && ts.getDecorators(classNode)?.length) fail(classNode, 'decorators on mixin classes are unsupported');
    const baseParameter = mixin.fn.parameters[mixin.baseIndex];
    const baseSymbol = baseParameter && checker.getSymbolAtLocation(baseParameter.name);
    const typeParameters = new Set((mixin.fn.typeParameters ?? []).map(parameter => checker.getSymbolAtLocation(parameter.name)));
    const innerName = ts.isClassDeclaration(classNode) || classNode.name ? classNode.name : undefined;
    const innerSymbol = innerName && checker.getSymbolAtLocation(innerName);
    // The constructor's `...args: any[]` forwarded with `super(...args)`: the base class's
    // parameters, each typed by position.
    const ctor = mixin.plain ? undefined : classNode.members.find(ts.isConstructorDeclaration);
    let restSymbol;
    let ctorParameters;
    if (ctor) {
      const [rest, ...others] = ctor.parameters;
      if (!rest || others.length || !rest.dotDotDotToken || !ts.isIdentifier(rest.name)) {
        fail(ctor, 'a mixin class constructor must take `...args: any[]` and pass them to super(...args)');
      }
      restSymbol = checker.getSymbolAtLocation(rest.name);
      baseType ??= checker.getTypeAtLocation(mixin.baseIndex < 0 ? classNode.heritageClauses[0].types[0].expression
        : stripParens(application.arguments[mixin.baseIndex]));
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
        if (declaration.getSourceFile() === mixinFile && declaration.pos >= scope.pos && declaration.end <= scope.end) {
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
    const heritage = (classNode.heritageClauses ?? []).map(clause => emit(clause, override)).join(' ');
    const members = classNode.members.map(member => emit(member, override)).join('\n  ');
    return `class ${className} ${heritage} {\n  ${members}\n}`;
  }
}


// Classes declared inside functions (`class Point { ... }` or `const Point = class { ... }` in
// a function body). JavaScript makes a new class each time the declaration runs; that is
// unobservable when the class captures nothing from the function, has no static state, and is
// only constructed (never tested with `instanceof` or used as a value), so such a class is
// declared once at module level instead. Others fail at conversion as before.
