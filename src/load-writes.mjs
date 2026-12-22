// The static fields and module data that code running while the modules load certainly changes,
// followed through locals, parameters and `this` that name them (`const all = R.all; all.push(x)`).
// src/load-effects.mjs over-approximates what a load may reach; this finds the changes that must
// not be lost: the values are then the ones the loading leaves, or the conversion fails.
import ts from 'typescript';

const K = ts.SyntaxKind;
const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
  'set', 'add', 'delete', 'clear']);

const isStatic = node => Boolean(node.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));

function strip(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
}

/**
 * `changed`: the declarations (static fields, module variables) that loading changes, each with
 * the code that does. `initializers`: the declarations whose initializers change or read one.
 */
export function findLoadWrites({ modules, checker }) {
  const changed = new Map();
  const inModules = node => modules.has(node.getSourceFile());
  const symbolOf = node => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  };
  const moduleVariable = declaration => ts.isVariableDeclaration(declaration) && inModules(declaration)
    && ts.isVariableStatement(declaration.parent.parent) && ts.isSourceFile(declaration.parent.parent.parent);
  const staticField = node => {
    const declaration = symbolOf(node)?.valueDeclaration;
    return declaration && ts.isPropertyDeclaration(declaration) && isStatic(declaration) && inModules(declaration)
      ? declaration : undefined;
  };
  // Whether a value of `node` can be changed through another name of it.
  const holdsObject = node => Boolean(checker.getTypeAtLocation(node).flags
    & (ts.TypeFlags.Object | ts.TypeFlags.Union | ts.TypeFlags.Intersection));

  // The functions held by each member name: a call through a base class, an interface or an
  // object may run any of them.
  let named;
  const implementations = name => {
    if (!named) {
      named = new Map();
      const add = (member, body) => {
        if (body && ts.isFunctionLike(body) && body.body) named.set(member, [...named.get(member) ?? [], body]);
      };
      const held = value => {
        value = strip(value);
        if (!ts.isIdentifier(value)) return value;
        const declaration = symbolOf(value)?.valueDeclaration;
        return declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
          ? strip(declaration.initializer) : declaration;
      };
      for (const module of modules.keys()) {
        (function scan(node) {
          if (node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
            if (ts.isMethodDeclaration(node)) add(node.name.text, node);
            else if ((ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
              add(node.name.text, held(node.initializer));
            } else if (ts.isShorthandPropertyAssignment(node)) add(node.name.text, held(node.name));
          }
          ts.forEachChild(node, scan);
        })(module);
      }
    }
    return named.get(name) ?? [];
  };

  // The functions the program holds as values: what a call through an element, a parameter or a
  // `let` may run.
  let held;
  const heldFunctions = () => {
    if (!held) {
      held = new Set();
      const isCallee = node => {
        while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
        return ts.isCallExpression(node.parent) && node.parent.expression === node;
      };
      for (const module of modules.keys()) {
        (function scan(node) {
          if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && !isCallee(node)) held.add(node);
          if (ts.isIdentifier(node) && !isCallee(node) && !ts.isFunctionDeclaration(node.parent) && node.parent) {
            const declaration = symbolOf(node)?.valueDeclaration;
            if (declaration && ts.isFunctionDeclaration(declaration) && declaration.body && inModules(declaration)) held.add(declaration);
          }
          ts.forEachChild(node, scan);
        })(module);
      }
    }
    return held;
  };

  // The static field or module variable whose value `node` reads or writes into. `env` maps
  // locals and parameters (and `this`) to the ones they hold.
  function rootOf(node, env) {
    node = strip(node);
    if (node.kind === K.ThisKeyword) return env.get('this');
    if (ts.isIdentifier(node)) {
      const declaration = symbolOf(node)?.valueDeclaration;
      if (!declaration) return undefined;
      return moduleVariable(declaration) ? declaration : env.get(declaration);
    }
    if (ts.isPropertyAccessExpression(node)) return staticField(node.name) ?? rootOf(node.expression, env);
    if (ts.isElementAccessExpression(node)) return rootOf(node.expression, env);
    return undefined;
  }

  const underCall = node => {
    for (let parent = node.parent; parent && !ts.isStatement(parent); parent = parent.parent) {
      if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return true;
    }
    return false;
  };

  // Walks what `start` runs, collecting the writes (`writes`) and the roots read (`reads`).
  function run(start, writes, reads) {
    const seen = new Map();
    const enter = (body, env) => {
      const key = [...env.values()].map(value => value.pos).join();
      const known = seen.get(body) ?? seen.set(body, new Set()).get(body);
      if (known.has(key)) return;
      known.add(key);
      visit(body, env, false);
    };
    const bind = (parameters, args, env) => {
      const inner = new Map();
      parameters.forEach((parameter, index) => {
        const argument = args?.[index];
        const root = argument && holdsObject(argument) && rootOf(argument, env);
        if (root) inner.set(parameter, root);
      });
      return inner;
    };
    const construct = (declaration, args, env) => {
      for (const member of declaration.members) {
        if (ts.isPropertyDeclaration(member) && !isStatic(member) && member.initializer) enter(member.initializer, new Map());
        if (ts.isConstructorDeclaration(member) && member.body) enter(member.body, bind(member.parameters, args, env));
      }
      const base = declaration.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      const found = base && ts.isIdentifier(base.expression) && symbolOf(base.expression)?.valueDeclaration;
      if (found && ts.isClassLike(found) && inModules(found)) construct(found, args, env);
    };
    // Every body a call of `name` may run.
    const call = (name, args, env, receiver) => {
      const symbol = symbolOf(name);
      const member = ts.isPropertyAccessExpression(name.parent) && name.parent.name === name
        && symbol?.declarations?.some(inModules);
      const bodies = member ? [...implementations(name.text)] : [];
      for (const declaration of member ? [] : symbol?.declarations ?? []) {
        if (!inModules(declaration)) continue;
        if ((ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) && declaration.body) bodies.push(declaration);
        else if ((ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) && declaration.initializer
            && ts.isFunctionLike(strip(declaration.initializer))) bodies.push(strip(declaration.initializer));
      }
      // `f(x)`, `this.op(x)`, `push.call(null, x)`: the name is not the function itself.
      const itself = declaration => ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)
        || ts.isClassLike(declaration) || (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration))
          && declaration.initializer && ts.isFunctionLike(strip(declaration.initializer))
          && !(ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Let);
      if (args && (symbol?.declarations?.some(declaration => inModules(declaration) && !itself(declaration))
          || member === false && ['call', 'apply'].includes(name.text))) indirect(args, env);
      for (const body of bodies) {
        const inner = bind(body.parameters, args, env);
        const root = receiver && rootOf(receiver, env);
        if (root) inner.set('this', root);
        enter(body.body, inner);
      }
    };
    // A call of a function value, handed an object it may change.
    const indirect = (args, env) => {
      if (!args.some(argument => holdsObject(argument) && rootOf(argument, env))) return;
      for (const body of heldFunctions()) enter(body.body, bind(body.parameters, args, env));
    };
    const write = (target, env, node) => {
      target = strip(target);
      if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) {
        // `count = 1`: the variable itself.
        const declaration = ts.isIdentifier(target) && symbolOf(target)?.valueDeclaration;
        if (declaration && moduleVariable(declaration)) writes.set(declaration, node);
        return;
      }
      const root = rootOf(target, env);
      if (root) writes.set(root, node);
    };
    const visit = (node, env, top) => {
      if (ts.isTypeNode(node)) return;
      // A function the initializer only stores does not run while it is built.
      if (top && ts.isFunctionLike(node) && !(ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)
        || ts.isParenthesizedExpression(node.parent))) return;
      if (ts.isClassLike(node)) return;
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment
          && node.operatorToken.kind <= K.LastAssignment) write(node.left, env, node);
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) write(node.operand, env, node);
      if (ts.isDeleteExpression(node)) write(node.expression, env, node);
      // `const all = Registry.all;`
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name) && holdsObject(node.name)) {
        const root = rootOf(node.initializer, env);
        if (root && !moduleVariable(node)) env.set(node, root);
      }
      if (ts.isCallExpression(node)) {
        const callee = strip(node.expression);
        if (ts.isPropertyAccessExpression(callee)) {
          const root = rootOf(callee.expression, env);
          if (root && MUTATORS.has(callee.name.text)) writes.set(root, node);
          call(callee.name, node.arguments, env, callee.expression.kind === K.SuperKeyword ? undefined : callee.expression);
        } else if (ts.isIdentifier(callee)) call(callee, node.arguments, env);
        else if (callee.kind !== K.SuperKeyword && callee.kind !== K.ImportKeyword) indirect(node.arguments, env);
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(strip(node.expression))) {
        const declaration = symbolOf(strip(node.expression))?.valueDeclaration;
        if (declaration && ts.isClassLike(declaration) && inModules(declaration)) construct(declaration, node.arguments, env);
      }
      if (ts.isPropertyAccessExpression(node)) {
        const field = staticField(node.name);
        if (field) reads.add(field);
        for (const accessor of symbolOf(node.name)?.declarations ?? []) {
          if ((ts.isGetAccessorDeclaration(accessor) || ts.isSetAccessorDeclaration(accessor)) && accessor.body
              && inModules(accessor)) enter(accessor.body, new Map());
        }
      }
      if (ts.isIdentifier(node)) {
        const declaration = symbolOf(node)?.valueDeclaration;
        if (declaration && moduleVariable(declaration)) reads.add(declaration);
        // A function passed on (`run(bump)`) may be called by what it is passed to.
        const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
        if (!called && underCall(node)) call(node, undefined, env);
      }
      ts.forEachChild(node, child => visit(child, env, top));
    };
    visit(start, new Map(), true);
  }

  const roots = [];
  for (const module of modules.keys()) {
    for (const statement of module.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (declaration.initializer) roots.push({ declaration, code: declaration.initializer });
        }
      } else if (ts.isExportAssignment(statement)) roots.push({ code: statement.expression });
      else if (ts.isClassDeclaration(statement)) {
        for (const member of statement.members) {
          if (ts.isPropertyDeclaration(member) && isStatic(member) && member.initializer) {
            roots.push({ declaration: member, code: member.initializer });
          } else if (ts.isClassStaticBlockDeclaration(member)) roots.push({ code: member.body });
        }
      } else if (!ts.isFunctionDeclaration(statement) && !ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)
          && !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
        roots.push({ code: statement });
      }
    }
  }
  for (const root of roots) {
    const writes = new Map();
    root.reads = new Set();
    run(root.code, writes, root.reads);
    root.writes = writes;
    // A static field's own initializer building it is not a change.
    for (const [target, node] of writes) if (target !== root.declaration) changed.set(target, node);
  }
  const initializers = new Map();
  for (const { declaration, writes, reads } of roots) {
    if (!declaration) continue;
    const effect = [...writes].find(([target]) => target !== declaration)?.[1]
      ?? [...reads].filter(target => target !== declaration).map(target => changed.get(target)).find(Boolean);
    if (effect) initializers.set(declaration, effect);
  }
  return { changed, initializers };
}
