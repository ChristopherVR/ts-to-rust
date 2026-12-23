// The functions module code only makes while it loads: methods of an object a factory returns
// (`const queue = createQueue()`), function values assigned to properties or returned, and
// functions declared in a function that runs. Such a function starts nothing until something
// calls it, so src/load-init.mjs does not count what it would leave pending unless the code
// that runs while the modules load may call it: by its name, or by calling a function value
// whose code the call does not tell.
import ts from 'typescript';

const K = ts.SyntaxKind;

// Members the language calls on its own.
const IMPLICIT = new Set(['toString', 'valueOf', 'toJSON', 'then', 'next', 'return', 'throw']);
// Functions of the language that call other members of an object they get, or keep it to.
const CALLS_MEMBERS = new Set(['Proxy', 'defineProperty', 'defineProperties', 'create']);
// Functions of the language that only store the values they get.
const STORES = new Set(['push', 'unshift', 'set', 'add']);
const INDIRECT = new Set(['call', 'apply', 'bind']);

const skip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};
const functionValue = node => Boolean(node) && (ts.isArrowFunction(skip(node)) || ts.isFunctionExpression(skip(node)));
const plainName = name => (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && !IMPLICIT.has(name.text) ? name.text : undefined;

export function madeFunctions({ checker, modules, canonical }) {
  // Functions kept under a property's name (or without one), and those already followed.
  const kept = [];
  const followed = new Set();
  const read = new Set();
  let unknown = false;

  const inProgram = declaration => modules.has(declaration.getSourceFile());
  const hostCall = call => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    return !declaration || !inProgram(declaration);
  };
  // Whether `call` is of a function outside the program that may call members of an object it
  // gets: the rest of the language only passes objects on (`list.push(item)`, `Object.freeze`).
  const mayCallMembers = call => {
    if (!hostCall(call)) return false;
    const callee = skip(call.expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
    const declaration = checker.getResolvedSignature(call)?.declaration;
    return CALLS_MEMBERS.has(name) || !declaration || !/(?:^|[\\/])lib\.es[^\\/]*\.d\.ts$/u.test(declaration.getSourceFile().fileName);
  };
  // Whether the object literal `node` is (part of) an argument of a function outside the
  // program, which may call its members.
  const handedOut = node => {
    for (let value = node, parent = node.parent; parent; value = parent, parent = parent.parent) {
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(value)) return mayCallMembers(parent);
      if (!(ts.isObjectLiteralExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isPropertyAssignment(parent)
          || ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent) || ts.isConditionalExpression(parent)
          || skip(parent) !== parent)) return false;
    }
    return false;
  };
  const keep = (name, fn) => {
    kept.push({ name, fn: skip(fn) });
    return true;
  };

  // Whether a call may run a function value the program made elsewhere: its callee is neither a
  // declared function or method nor a function outside the program.
  function callsValue(callee) {
    const node = skip(callee);
    if (node.kind === K.SuperKeyword || node.kind === K.ImportKeyword || functionValue(node)) return false;
    if (ts.isPropertyAccessExpression(node) && INDIRECT.has(node.name.text)
        && checker.getTypeAtLocation(node.expression).getCallSignatures().length) return callsValue(node.expression);
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    const declarations = name && canonical(checker.getSymbolAtLocation(name))?.declarations;
    return !declarations?.length || declarations.some(declaration => inProgram(declaration)
      && !(ts.isFunctionLike(declaration) && !ts.isFunctionTypeNode(declaration) || ts.isClassLike(declaration)
        || (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration) || ts.isPropertyDeclaration(declaration))
          && functionValue(declaration.initializer)));
  }

  return {
    // Whether `child`, met in code that runs, only makes a function: it is kept rather than
    // followed. `visit` sees what runs all the same (the object a property is assigned on).
    keep(child, visit) {
      // A declaration is followed where its name is used.
      if (ts.isFunctionDeclaration(child)) return true;
      if (ts.isPropertyDeclaration(child)) {
        const name = functionValue(child.initializer) ? plainName(child.name) : undefined;
        return name !== undefined && keep(name, child.initializer);
      }
      if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && functionValue(child.initializer)) return true;
      if (ts.isMethodDeclaration(child) && ts.isObjectLiteralExpression(child.parent)
          || ts.isPropertyAssignment(child) && functionValue(child.initializer)) {
        const name = plainName(child.name);
        return name !== undefined && !handedOut(child.parent) && keep(name, ts.isMethodDeclaration(child) ? child : child.initializer);
      }
      if (ts.isBinaryExpression(child) && child.operatorToken.kind === K.EqualsToken && functionValue(child.right)
          && ts.isPropertyAccessExpression(child.left)) {
        const name = plainName(child.left.name);
        if (name === undefined || !(canonical(checker.getSymbolAtLocation(child.left.name))?.declarations ?? []).every(inProgram)) return false;
        visit(child.left.expression);
        return keep(name, child.right);
      }
      // A listener given to an emitter (src/node-events.mjs), which only emitting its event calls.
      const added = ts.isCallExpression(child.parent) && child.parent.arguments.includes(child)
        && ts.isPropertyAccessExpression(child.parent.expression) && /^__tsrOn(\d+)$/u.exec(child.parent.expression.name.text);
      if (added) {
        const emit = `__tsrEmit${added[1]}`;
        if (functionValue(child)) return keep(emit, child);
        const [declaration, ...others] = ts.isIdentifier(child) && canonical(checker.getSymbolAtLocation(child))?.declarations || [];
        if (declaration && !others.length && ts.isFunctionDeclaration(declaration) && declaration.body) return keep(emit, declaration);
      }
      // A function stored in a list, a Map or a Set.
      if (functionValue(child) && ts.isCallExpression(child.parent) && child.parent.arguments.includes(child)
          && ts.isPropertyAccessExpression(child.parent.expression) && STORES.has(child.parent.expression.name.text)
          && !mayCallMembers(child.parent) && hostCall(child.parent)) return keep(undefined, child);
      if (ts.isReturnStatement(child) && functionValue(child.expression)) return keep(undefined, child.expression);
      if (ts.isArrowFunction(child.parent) && child.parent.body === child && functionValue(child)) return keep(undefined, child);
      return false;
    },
    // Notes the functions `node`, which runs, may call.
    call(node) {
      if (ts.isPropertyAccessExpression(node)) read.add(node.name.text);
      else if (ts.isBindingElement(node)) {
        const name = node.propertyName ?? node.name;
        if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) read.add(name.text);
      } else if (ts.isElementAccessExpression(node)) {
        if (ts.isStringLiteralLike(node.argumentExpression)) read.add(node.argumentExpression.text);
      } else if (ts.isTaggedTemplateExpression(node)) unknown ||= callsValue(node.tag);
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
      if (ts.isCallExpression(node)) unknown ||= callsValue(node.expression);
      // A function value handed to a function outside the program, which may call it.
      const calls = argument => !functionValue(argument) && checker.getTypeAtLocation(argument).getCallSignatures().length > 0;
      if ((node.arguments ?? []).some(calls) && hostCall(node)) unknown ||= (node.arguments ?? []).some(argument => calls(argument) && callsValue(argument));
      // An object of the program with functions, handed to one that may call them.
      const holds = argument => checker.getTypeAtLocation(argument).getProperties().some(property => property.declarations?.some(inProgram)
        && checker.getTypeOfSymbolAtLocation(property, argument).getCallSignatures().length > 0);
      if (!unknown && (node.arguments ?? []).some(holds)) unknown = mayCallMembers(node);
    },
    // The kept functions that code met so far may call, each once.
    called() {
      const found = kept.filter(({ name, fn }) => !followed.has(fn) && (unknown || name !== undefined && read.has(name))).map(({ fn }) => fn);
      for (const fn of found) followed.add(fn);
      return found;
    },
    runs: node => followed.has(node),
  };
}
