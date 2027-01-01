// Module namespace objects passed to functions (`function show(m: typeof lib)`, `show(lib)`).
//
// A namespace is a live view of its module's bindings with its own identity, so it is never
// copied: a parameter that receives one holds the module's number, as a runtime choice of
// `import(path)` does, and each member read selects the export of the module passed. That needs
// every module that can reach the parameter, so the function may only be called directly, and
// every call must pass a namespace the compiler can follow (see docs/modules/resolution.md).
import ts from 'typescript';
import { nodesOfKinds } from './node-index.mjs';

const K = ts.SyntaxKind;
// What a name of an import or export, or of a type of a namespace, stands in.
const LINKS = new Set([K.ImportClause, K.ImportSpecifier, K.NamespaceImport, K.ExportSpecifier, K.NamespaceExport, K.ImportEqualsDeclaration,
  K.ExternalModuleReference, K.ImportAttribute, K.QualifiedName]);

export function findNamespaceParameters({ checker, modules, source, namespaceImports, dynamicExportUses, canonical, fail }) {
  // The function declarations of the program, by symbol.
  const functions = new Map();
  const calls = [];
  for (const module of modules.keys()) {
    for (const node of nodesOfKinds(module, K.FunctionDeclaration)) {
      const symbol = node.name && node.body && checker.getSymbolAtLocation(node.name);
      if (symbol) functions.set(symbol, node);
    }
    for (const node of nodesOfKinds(module, K.CallExpression)) calls.push(node);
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
  // Where this analysis does not apply, the parameters of a function hold runtime namespace values
  // (findRuntimeNamespaces), and every member read selects among the modules TypeScript allows; those of a
  // structural type (`m: { label: string }`) hold an object of the exports that type names.
  const runtime = new Set();
  const refuse = fn => runtime.add(fn);
  for (const fn of owners) {
    const symbol = checker.getSymbolAtLocation(fn.name);
    if (fn.typeParameters?.length) refuse(fn);
    if (symbol.declarations.length !== 1) fail(fn, 'an overloaded function cannot take a module namespace');
    // An entry-point function whose parameters are typed as namespaces takes them from Rust
    // callers as runtime values (the generated `Namespace` enum); a structural one has none.
    if (entryExports.has(symbol)) {
      refuse(fn);
    }
    // Every reference is a direct call (or names it in an import or export of the program).
    for (const module of modules.keys()) {
      (function scan(node) {
        if (ts.isIdentifier(node) && node !== fn.name && canonical(checker.getSymbolAtLocation(node)) === symbol) {
          let use = node;
          while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
          const named = ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent);
          if (!named && !(ts.isCallExpression(use.parent) && use.parent.expression === use)) {
            refuse(fn);
          }
        }
        ts.forEachChild(node, scan);
      })(module);
    }
  }
  for (const parameter of parameters.keys()) {
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || parameter.questionToken) {
      refuse(parameter.parent);
    }
    const symbol = checker.getSymbolAtLocation(parameter.name);
    (function scan(node) {
      if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) {
        const parent = node.parent;
        const written = ts.isBinaryExpression(parent) && parent.left === node && ts.isAssignmentOperator(parent.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && parent.operand === node
            && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
        if (written) refuse(parameter.parent);
      }
      ts.forEachChild(node, scan);
    })(parameter.parent.body);
  }
  const drop = () => {
    for (const fn of runtime) {
      owners.delete(fn);
      for (const parameter of fn.parameters) parameters.delete(parameter);
    }
  };
  drop();

  // Every call passes a namespace the compiler follows; parameters passed on from other
  // namespace parameters take their modules too (repeat until nothing changes). A function
  // given a namespace this cannot follow holds runtime values instead, which starts over.
  let argumentsGiven;
  restart: for (;;) {
    argumentsGiven = new Set();
    for (const held of parameters.values()) held.clear();
    for (let changed = true; changed;) {
      changed = false;
      for (const call of calls) {
        const fn = calleeOf(call);
        if (!fn || !owners.has(fn)) continue;
        for (const [index, parameter] of fn.parameters.entries()) {
          if (!parameters.has(parameter)) continue;
          const argument = call.arguments[index];
          if (!argument || call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) {
            refuse(fn);
          }
          const found = argument && modulesOf(argument);
          if (!found) {
            refuse(fn);
          }
          if (runtime.has(fn)) {
            drop();
            continue restart;
          }
          argumentsGiven.add(argument);
          const held = parameters.get(parameter);
          for (const choice of found) {
            if (held.has(choice.target)) continue;
            held.set(choice.target, choice);
            changed = true;
          }
        }
      }
    }
    break;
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

// The modules a type is the namespace object of (`typeof lib`, `typeof lib | typeof other`):
// `modules` when every part but null and undefined is one, `mixed` when only some are.
export function namespaceTypeModules(checker, modules, type) {
  const parts = type.isUnion() ? type.types : [type];
  const defined = parts.filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));
  const found = defined.map(part => part.flags & ts.TypeFlags.Object
    && part.symbol?.declarations?.find(decl => ts.isSourceFile(decl) && modules.has(decl)));
  if (!found.length || !found.some(Boolean)) return undefined;
  if (!found.every(Boolean)) return { mixed: true };
  return { modules: found, nullable: found.length !== parts.length };
}

// Namespaces as runtime values: a namespace stored in a variable, a field or an array, returned
// or passed where the compiler cannot follow it is its module's number, and a member read of
// such a value selects among the modules whose namespace the program uses as a value and that
// TypeScript lets the value be. The modules are those named as namespaces anywhere but as the
// object of a member read, and the targets of import().
export function findRuntimeNamespaces({ checker, modules, source, namespaceImports, dynamicImports, dynamicExportUses, canonical }) {
  const moduleOf = symbol => symbol?.declarations?.find(decl => ts.isSourceFile(decl) && modules.has(decl));
  const commonJs = file => file.fileName.endsWith('.cts') || file.symbol?.exports?.has('export=');
  const escaping = new Set();
  const add = file => { if (file && !commonJs(file)) escaping.add(file); };
  // A namespace an entry-point function takes or returns is a value Rust callers pass or receive.
  const entryModule = source && (checker.getSymbolAtLocation(source) ?? source.symbol);
  const signatureNamespaces = (type, seen = new Set()) => {
    if (!type || seen.has(type)) return;
    seen.add(type);
    const held = namespaceTypeModules(checker, modules, type);
    if (held?.modules) held.modules.forEach(add);
    if (type.isUnion()) type.types.forEach(part => signatureNamespaces(part, seen));
    else if (type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference) {
      checker.getTypeArguments(type).forEach(part => signatureNamespaces(part, seen));
    }
  };
  for (const symbol of entryModule ? checker.getExportsOfModule(entryModule) : []) {
    const declaration = canonical(symbol)?.valueDeclaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.getSourceFile() !== source) continue;
    const signature = checker.getSignatureFromDeclaration(declaration);
    if (!signature) continue;
    signature.parameters.forEach(parameter => signatureNamespaces(checker.getTypeOfSymbol(parameter)));
    signatureNamespaces(checker.getReturnTypeOfSignature(signature));
  }
  for (const entry of dynamicImports.values()) {
    for (const choice of entry.choices ?? [entry]) add(choice.target);
  }
  const isType = node => {
    for (let current = node; current; current = current.parent) {
      if (ts.isTypeNode(current) && !ts.isExpressionWithTypeArguments(current)) return true;
      if (ts.isStatement(current) || ts.isSourceFile(current)) return false;
    }
    return false;
  };
  const read = node => (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node;
  for (const module of modules.keys()) {
    for (const node of nodesOfKinds(module, K.Identifier, K.PropertyAccessExpression)) {
      if (LINKS.has(node.parent.kind)) continue;
      let named;
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol && namespaceImports.has(symbol)) {
          const entry = namespaceImports.get(symbol);
          named = entry?.choices?.map(choice => choice.target) ?? [moduleOf(entry) ?? moduleOf(canonical(symbol))];
        } else if (symbol?.flags & ts.SymbolFlags.Alias) {
          named = [moduleOf(canonical(symbol))];
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        if (symbol?.flags & ts.SymbolFlags.Alias) named = [moduleOf(canonical(symbol))];
      }
      if (named?.some(Boolean)) {
        let outer = node;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        if (!read(outer) && !isType(node)) named.forEach(add);
      }
    }
  }
  if (!escaping.size) return [];
  const list = [...escaping].sort((a, b) => modules.get(a) - modules.get(b));
  // The functions of a module that the object type expected of its namespace names.
  const heldExports = node => {
    const [file, ...others] = namespaceTypeModules(checker, modules, checker.getTypeAtLocation(node))?.modules ?? [];
    const expected = file && !others.length && checker.getContextualType(node);
    return (!expected ? [] : expected.isUnion() ? expected.types : [expected])
      .filter(type => type.flags & ts.TypeFlags.Object && !namespaceTypeModules(checker, modules, type))
      .flatMap(type => checker.getPropertiesOfType(type).map(({ name }) => canonical(checker.getExportsOfModule(file.symbol).find(item => item.name === name))))
      .filter(entry => entry?.valueDeclaration && ts.isFunctionDeclaration(entry.valueDeclaration));
  };
  // Keep the functions a runtime read may call, and those an object made of a module's exports holds.
  const keep = (node, targets) => {
    if (targets.length) dynamicExportUses.set(node, [...dynamicExportUses.get(node) ?? [], ...targets]);
  };
  for (const module of modules.keys()) {
    for (const node of nodesOfKinds(module, K.PropertyAccessExpression, K.ElementAccessExpression, K.AwaitExpression, K.Identifier)) {
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && !isType(node)) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
        if (key !== undefined && namespaceTypeModules(checker, modules, checker.getTypeAtLocation(node.expression))?.modules) {
          const targets = [];
          for (const file of list) {
            const entry = canonical(checker.getExportsOfModule(file.symbol).find(item => item.name === key));
            if (entry?.valueDeclaration && ts.isFunctionDeclaration(entry.valueDeclaration)) targets.push(entry);
          }
          keep(node, targets);
        }
      }
      if ((ts.isAwaitExpression(node) || ts.isIdentifier(node)) && ts.isExpression(node) && !read(node) && !isType(node)) keep(node, heldExports(node));
    }
  }
  return list;
}
