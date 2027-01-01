// Code running while the modules load that may use a class, a `let` or a `const` before its
// declaration has run, or a static field before its initializer has.
//
// JavaScript throws a ReferenceError for the binding and reads `undefined` from the field, and
// the program may go on (`try { new M() } catch { ... }` in a function a static initializer of
// `M` calls). Compiled module data is built on first use, when everything is declared, so an
// initializer that does so must take the value the modules' loading leaves
// (src/const-eval.mjs). This finds the initializers that may, following the functions, classes
// and constants they mention; the evaluator then tells whether they do.
import ts from 'typescript';

const K = ts.SyntaxKind;

// `modules`: the program's source files; `position`: when each module runs (undefined: not
// known). Returns the variable and static member declarations and the statements that may, with
// the first early use each reaches (`direct`: from its own code, not through functions that
// earlier code could have kept).
export function findEarlyUses({ modules, checker, position }) {
  const files = new Set(modules);
  const order = position ? [...files].sort((a, b) => (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity) || 0) : [...files];
  const found = new Map();
  const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
  const isStaticField = node => ts.isPropertyDeclaration(node) && isStatic(node);
  const topLevel = node => {
    while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
    return node;
  };
  // A module-level class, variable or enum, whose declaration initializes it as it runs.
  const isLexical = declaration => {
    if (ts.isClassDeclaration(declaration) || ts.isEnumDeclaration(declaration)) return ts.isSourceFile(declaration.parent);
    let node = declaration;
    while (ts.isBindingElement(node) || ts.isBindingPattern(node)) node = node.parent;
    return ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && ts.isVariableStatement(node.parent.parent)
      && ts.isSourceFile(node.parent.parent.parent) && Boolean(node.parent.flags & ts.NodeFlags.BlockScoped);
  };
  const imports = new Map();
  const reaches = (from, target) => {
    const seen = new Set();
    const pending = [from];
    while (pending.length) {
      const file = pending.pop();
      if (file === target) return true;
      if (seen.has(file)) continue;
      seen.add(file);
      if (!imports.has(file)) {
        imports.set(file, file.statements.filter(statement => (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier)
          .map(statement => checker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration).filter(next => files.has(next)));
      }
      pending.push(...imports.get(file));
    }
    return false;
  };
  // Whether `declaration` has run when `running` (a variable declaration, a static member or a
  // statement) does.
  const ranBefore = (declaration, running) => {
    const file = declaration.getSourceFile();
    const own = running.getSourceFile();
    if (file === own) return declaration.end <= running.pos;
    // (A module the program only takes types from has no position: it runs where a caller loads it,
    // after those it imports.)
    if (position?.has(file) && position.has(own)) return position.get(file) < position.get(own);
    return reaches(own, file) && !reaches(file, own);
  };

  // `(await import('./other.js')).N`, `m.N` of a `const m = await import(...)` or in `import(...).then(m => m.N)`:
  // the import gives the module once all its code has run.
  const isImport = node => ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword;
  const isLoaded = node => {
    node = ts.skipOuterExpressions(node);
    if (ts.isAwaitExpression(node)) return isImport(ts.skipOuterExpressions(node.expression));
    const holder = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!holder || !ts.isIdentifier(holder.name ?? holder)) return false;
    if (ts.isVariableDeclaration(holder)) {
      return Boolean(holder.parent.flags & ts.NodeFlags.Const && holder.initializer) && !ts.isIdentifier(ts.skipOuterExpressions(holder.initializer))
        && isLoaded(holder.initializer);
    }
    const call = ts.isParameter(holder) && holder.parent.parameters[0] === holder && holder.parent.parent;
    return Boolean(call) && ts.isCallExpression(call) && call.arguments[0] === holder.parent && ts.isPropertyAccessExpression(call.expression)
      && call.expression.name.text === 'then' && isImport(ts.skipOuterExpressions(call.expression.expression));
  };

  // What the code of a node mentions: early uses are looked for among these.
  const mentions = new Map();
  const mentionsOf = node => {
    let list = mentions.get(node);
    if (!list) mentions.set(node, list = mentioned([node]));
    return list;
  };
  const mentioned = nodes => {
    const list = [];
    const visit = child => {
      if (ts.isTypeNode(child) && !ts.isExpressionWithTypeArguments(child) || ts.isInterfaceDeclaration(child) || ts.isTypeAliasDeclaration(child)
          || ts.isHeritageClause(child) && child.token === K.ImplementsKeyword) return;
      if (ts.isPropertyAccessExpression(child) && isLoaded(child.expression)) return void visit(child.expression);
      if (ts.isIdentifier(child) || ts.isPrivateIdentifier(child)) {
        let symbol = ts.isShorthandPropertyAssignment(child.parent) && child.parent.name === child
          ? checker.getShorthandAssignmentValueSymbol(child.parent) : checker.getSymbolAtLocation(child);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        for (const declaration of symbol?.declarations ?? []) {
          if (files.has(declaration.getSourceFile()) && declaration.name !== child
              && (ts.isFunctionDeclaration(declaration) || isStaticField(declaration) || isLexical(declaration))) {
            list.push({ declaration, node: child });
          }
        }
      }
      ts.forEachChild(child, visit);
    };
    nodes.forEach(visit);
    return list;
  };
  // The parts of an initializer that run: a function it puts in a literal, or in the library's Map or
  // Set made of one, is only held there (`new Map([['gif', gifHeight]])`). Code that takes it out
  // mentions what holds it, and is followed into all of it.
  const isLibrary = name => Boolean(checker.getSymbolAtLocation(name)?.declarations?.every(item => item.getSourceFile().isDeclarationFile));
  const partsRun = (node, parts = []) => {
    node = ts.skipOuterExpressions(node);
    if (ts.isArrayLiteralExpression(node)) node.elements.forEach(element => partsRun(element, parts));
    else if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (property.name && ts.isComputedPropertyName(property.name)) parts.push(property.name.expression);
        if (ts.isPropertyAssignment(property)) partsRun(property.initializer, parts);
        else if (ts.isSpreadAssignment(property)) parts.push(property);
        else if (ts.isShorthandPropertyAssignment(property) && !isFunction(checker.getShorthandAssignmentValueSymbol(property))) parts.push(property);
      }
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Map', 'Set'].includes(node.expression.text) && isLibrary(node.expression)
        && node.arguments?.length === 1 && ts.isArrayLiteralExpression(ts.skipOuterExpressions(node.arguments[0]))) partsRun(node.arguments[0], parts);
    else if (!(ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isIdentifier(node) && isFunction(checker.getSymbolAtLocation(node)))) parts.push(node);
    return parts;
  };
  const isFunction = symbol => {
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return Boolean(symbol?.declarations?.length) && symbol.declarations.every(ts.isFunctionDeclaration);
  };

  // `const id = setInterval(() => clearInterval(id), 5)`: the callback a timer or a promise
  // is given never runs during the call, so by then the binding it names holds the result.
  const runsLater = (use, declaration) => {
    const call = declaration.initializer && ts.skipOuterExpressions(declaration.initializer);
    if (!call || !ts.isCallExpression(call)) return false;
    const callee = call.expression;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    const library = checker.getSymbolAtLocation(name)?.declarations?.every(d => d.getSourceFile().isDeclarationFile);
    if (!library || !(ts.isPropertyAccessExpression(callee) ? ['then', 'catch', 'finally']
      : ['setTimeout', 'setInterval', 'setImmediate']).includes(name.text)) return false;
    return Boolean(ts.findAncestor(use, node => ts.isFunctionLike(node) && node.parent === call && call.arguments.includes(node)));
  };

  // Bindings that code running earlier mentions (functions it registered may run later).
  let pending = new Map();
  const run = (running, code) => {
    if (!code) return;
    const seen = new Set();
    const held = ts.skipOuterExpressions(code);
    const literal = ts.isArrayLiteralExpression(held) || ts.isObjectLiteralExpression(held) || ts.isNewExpression(held);
    const todo = [code];
    const early = new Map();
    while (todo.length) {
      const next = todo.pop();
      for (const { declaration, node } of next === code && literal ? mentioned(partsRun(code)) : mentionsOf(next)) {
        // The class's own code has its name from the start.
        const within = ts.isClassDeclaration(declaration) && ts.findAncestor(node, ancestor => ancestor === declaration);
        if (!within && !ts.isFunctionDeclaration(declaration) && !early.has(declaration) && !ranBefore(declaration, running)
            && !(declaration === running && runsLater(node, declaration))
            && !(isStaticField(declaration) && !declaration.initializer)) early.set(declaration, node);
        if (seen.has(declaration)) continue;
        seen.add(declaration);
        todo.push(declaration);
      }
    }
    pending = new Map([...pending].filter(([declaration]) => !ranBefore(declaration, running)));
    const [first] = early.size ? early : pending;
    for (const [declaration, node] of early) if (!pending.has(declaration)) pending.set(declaration, node);
    if (first && isActive(code)) found.set(running, { declaration: first[0], node: first[1], direct: early.size > 0 });
  };
  for (const file of order) {
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isExportDeclaration(statement)
          || ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
          || statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword)) continue;
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const init = declaration.initializer && ts.skipOuterExpressions(declaration.initializer);
          if (init && ts.isClassExpression(init)) runClass(init);
          else run(declaration, init);
        }
      } else if (ts.isClassDeclaration(statement)) runClass(statement);
      else if (ts.isExportAssignment(statement)) run(statement, statement.expression);
      else run(statement, statement);
    }
  }
  return found;

  function runClass(node) {
    for (const member of node.members) {
      if (ts.isClassStaticBlockDeclaration(member)) run(member, member.body);
      else if (isStaticField(member)) run(member, member.initializer);
    }
  }
}

// Whether evaluating an expression may run code of the program: it calls, or reads a property.
function isActive(node) {
  if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return false;
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isPropertyAccessExpression(node)
      || ts.isElementAccessExpression(node) || ts.isIdentifier(node) || ts.isSpreadElement(node) || ts.isSpreadAssignment(node)
      || ts.isAwaitExpression(node)) return true;
  return Boolean(ts.forEachChild(node, isActive));
}
