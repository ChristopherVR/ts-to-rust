// Module namespace objects passed to functions (`function show(m: typeof lib)`, `show(lib)`).
//
// A namespace is a live view of its module's bindings with its own identity, so it is never
// copied: a parameter that receives one holds the module's number, as a runtime choice of
// `import(path)` does, and each member read selects the export of the module passed. That needs
// every module that can reach the parameter, so the function may only be called directly, and
// every call must pass a namespace the compiler can follow (see docs/modules/resolution.md).
import ts from 'typescript';

const K = ts.SyntaxKind;

export function findNamespaceParameters({ checker, modules, source, namespaceImports, dynamicExportUses, canonical, fail }) {
  // The function declarations of the program, by symbol.
  const functions = new Map();
  const calls = [];
  for (const module of modules.keys()) {
    (function scan(node) {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        const symbol = checker.getSymbolAtLocation(node.name);
        if (symbol) functions.set(symbol, node);
      }
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, scan);
    })(module);
  }
  const calleeOf = call => {
    const callee = ts.skipParentheses(call.expression);
    if (!ts.isIdentifier(callee)) return undefined;
    return functions.get(canonical(checker.getSymbolAtLocation(callee)));
  };
  const moduleOf = symbol => symbol?.declarations?.find(decl => ts.isSourceFile(decl) && modules.has(decl));
  const isNamespaceType = node => Boolean(moduleOf(checker.getTypeAtLocation(node).symbol));

  // The parameters given a namespace somewhere, and the modules each can hold.
  const parameters = new Map();
  for (const call of calls) {
    const fn = calleeOf(call);
    if (!fn) continue;
    call.arguments.forEach((argument, index) => {
      const parameter = fn.parameters[index];
      if (!parameter || ts.isSpreadElement(argument) || !isNamespaceType(argument) || parameters.has(parameter)) return;
      parameters.set(parameter, new Map());
    });
  }
  if (!parameters.size) return { parameters: new Set(), arguments: new Set() };

  // The modules a namespace expression can be, or undefined when it is not one the compiler
  // follows. Constant aliases are followed through their initializers.
  function modulesOf(node, seen = new Set()) {
    node = ts.skipParentheses(node);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (!symbol || seen.has(symbol)) return undefined;
      seen.add(symbol);
      const declaration = symbol.valueDeclaration;
      if (declaration && parameters.has(declaration)) return [...parameters.get(declaration).values()];
      if (namespaceImports.has(symbol)) {
        const entry = namespaceImports.get(symbol);
        if (entry?.choices) return entry.choices;
        const module = entry ?? checker.getTypeAtLocation(node).symbol;
        const target = moduleOf(module);
        if (!target || module.exports?.has('export=')) return undefined;
        return [{ target, symbol: module }];
      }
      if (symbol.flags & ts.SymbolFlags.Alias) {
        const module = canonical(symbol);
        const target = moduleOf(module);
        return target ? [{ target, symbol: module }] : undefined;
      }
      if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer
          && declaration.parent.flags & ts.NodeFlags.Const) {
        return modulesOf(declaration.initializer, seen);
      }
      return undefined;
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !node.questionDotToken) {
      const base = modulesOf(node.expression, seen);
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
      if (base?.length !== 1 || key === undefined) return undefined;
      const module = canonical(checker.getExportsOfModule(base[0].symbol).find(item => item.name === key));
      const target = moduleOf(module);
      return target ? [{ target, symbol: module }] : undefined;
    }
    return undefined;
  }

  const entryExports = new Set(checker.getExportsOfModule(checker.getSymbolAtLocation(source) ?? source.symbol)
    .map(symbol => canonical(symbol)));
  const owners = new Set([...parameters.keys()].map(parameter => parameter.parent));
  for (const fn of owners) {
    const symbol = checker.getSymbolAtLocation(fn.name);
    if (fn.typeParameters?.length) fail(fn, 'a generic function cannot take a module namespace; give the parameter a concrete type');
    if (symbol.declarations.length !== 1) fail(fn, 'an overloaded function cannot take a module namespace');
    if (entryExports.has(symbol)) {
      fail(fn, 'an entry-point function cannot take a module namespace: Rust callers have no namespace to pass');
    }
    // Every reference is a direct call (or names it in an import or export of the program).
    for (const module of modules.keys()) {
      (function scan(node) {
        if (ts.isIdentifier(node) && node !== fn.name && canonical(checker.getSymbolAtLocation(node)) === symbol) {
          let use = node;
          while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
          const named = ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent);
          if (!named && !(ts.isCallExpression(use.parent) && use.parent.expression === use)) {
            fail(node, 'a function that takes a module namespace must be called directly, not used as a value');
          }
        }
        ts.forEachChild(node, scan);
      })(module);
    }
  }
  for (const parameter of parameters.keys()) {
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || parameter.questionToken) {
      fail(parameter, 'a parameter that takes a module namespace must be a plain required name');
    }
    const symbol = checker.getSymbolAtLocation(parameter.name);
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) {
        const parent = node.parent;
        const written = ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && parent.operand === node
            && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
        if (written) fail(node, 'a parameter that takes a module namespace cannot be reassigned');
      }
      ts.forEachChild(node, scan);
    })(parameter.parent.body);
  }

  // Every call passes a namespace the compiler follows; parameters passed on from other
  // namespace parameters take their modules too (repeat until nothing changes).
  const argumentsGiven = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const call of calls) {
      const fn = calleeOf(call);
      if (!fn || !owners.has(fn)) continue;
      fn.parameters.forEach((parameter, index) => {
        if (!parameters.has(parameter)) return;
        const argument = call.arguments[index];
        if (!argument || call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) {
          fail(call, 'pass the module namespace parameter ' + parameter.name.getText() + ' directly');
        }
        const found = modulesOf(argument);
        if (!found) {
          fail(argument, 'this parameter takes a module namespace at another call: pass a namespace import, a constant alias of one or a namespace parameter here');
        }
        argumentsGiven.add(argument);
        const held = parameters.get(parameter);
        for (const choice of found) {
          if (held.has(choice.target)) continue;
          held.set(choice.target, choice);
          changed = true;
        }
      });
    }
  }

  const order = target => modules.get(target);
  for (const [parameter, held] of parameters) {
    const choices = [...held.values()].sort((a, b) => order(a.target) - order(b.target))
      .map(({ target, symbol }) => ({ target, symbol, specifier: { text: target.fileName.split(/[\\/]/u).pop() } }));
    namespaceImports.set(checker.getSymbolAtLocation(parameter.name), { choices });
    // Keep the functions the body reads through the namespace (in modules that might otherwise
    // drop unreferenced functions).
    const symbol = checker.getSymbolAtLocation(parameter.name);
    (function scan(node) {
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
          && ts.isIdentifier(ts.skipParentheses(node.expression)) && checker.getSymbolAtLocation(ts.skipParentheses(node.expression)) === symbol) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
        const targets = [];
        for (const choice of choices) {
          const entry = canonical(checker.getExportsOfModule(choice.symbol).find(item => item.name === key));
          if (entry?.valueDeclaration && ts.isFunctionDeclaration(entry.valueDeclaration)) targets.push(entry);
        }
        if (targets.length) dynamicExportUses.set(node, [...dynamicExportUses.get(node) ?? [], ...targets]);
      }
      ts.forEachChild(node, scan);
    })(parameter.parent.body);
  }
  return { parameters: new Set(parameters.keys()), arguments: argumentsGiven };
}
