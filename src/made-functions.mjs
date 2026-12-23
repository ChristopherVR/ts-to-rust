// The functions module code only makes while it loads: methods of an object a factory returns
// (`const queue = createQueue()`), function values assigned to properties or returned, and
// functions declared in a function that runs. Such a function starts nothing until something
// calls it, so src/load-init.mjs does not count what it would leave pending unless the code
// that runs while the modules load may call it: by its name, or by calling a function value
// whose code the call does not tell. The same holds for a function given to a function of the
// program (`store.subscribe(listener)`), whose parameter is such a value.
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
  // Properties given a function value some other code made: calling one calls an unknown value.
  const assigned = new Set();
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
  const stores = call => ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
    && STORES.has(call.expression.name.text) && !mayCallMembers(call);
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

  // The function `node` is, or the one it names (`{ start }`, `return start`), or nothing.
  const functionOf = node => {
    if (functionValue(node)) return skip(node);
    const shorthand = node && ts.isShorthandPropertyAssignment(node);
    if (!shorthand && !(node && ts.isIdentifier(skip(node)))) return undefined;
    const symbol = shorthand ? checker.getShorthandAssignmentValueSymbol(node) : checker.getSymbolAtLocation(skip(node));
    const [declaration, ...others] = canonical(symbol)?.declarations ?? [];
    if (!declaration || others.length || !inProgram(declaration)) return undefined;
    if (ts.isFunctionDeclaration(declaration)) return declaration.body && declaration;
    return ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && functionValue(declaration.initializer)
      ? skip(declaration.initializer) : undefined;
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
        || (ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const || ts.isPropertyDeclaration(declaration))
          && functionValue(declaration.initializer)
        || ts.isPropertyAssignment(declaration) && functionOf(declaration.initializer)
        || ts.isShorthandPropertyAssignment(declaration) && functionOf(declaration)));
  }

  const assignment = node => ts.isBinaryExpression(node) && [K.EqualsToken, K.QuestionQuestionEqualsToken, K.BarBarEqualsToken,
    K.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind);
  const setTarget = access => ts.isBinaryExpression(access.parent) && access.parent.left === access
    && access.parent.operatorToken.kind === K.EqualsToken;
  // The name of the property of the program `access` names.
  const ownName = access => (canonical(checker.getSymbolAtLocation(access.name))?.declarations ?? []).every(inProgram)
    ? plainName(access.name) : undefined;
  const callable = node => checker.getTypeAtLocation(node).getCallSignatures().length > 0;

  return {
    // Whether `child`, met in code that runs, only makes a function: it is kept rather than
    // followed.
    keep(child) {
      // A declaration is followed where its name is used.
      if (ts.isFunctionDeclaration(child)) return true;
      if (ts.isPropertyDeclaration(child)) {
        const name = functionValue(child.initializer) ? plainName(child.name) : undefined;
        return name !== undefined && keep(name, child.initializer);
      }
      if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && functionValue(child.initializer)) return true;
      if (ts.isObjectLiteralElementLike(child) && ts.isObjectLiteralExpression(child.parent)) {
        const fn = ts.isMethodDeclaration(child) ? child
          : ts.isPropertyAssignment(child) ? functionOf(child.initializer) : ts.isShorthandPropertyAssignment(child) && functionOf(child);
        const name = fn && plainName(child.name);
        return Boolean(name) && !handedOut(child.parent) && keep(name, fn);
      }
      // (`api.start = () => ...`: noted by `call`, which also sees top-level statements.)
      if (ts.isBinaryExpression(child.parent) && child.parent.right === child && assignment(child.parent) && functionOf(child)) {
        return ts.isPropertyAccessExpression(child.parent.left) && ownName(child.parent.left) !== undefined;
      }
      // A function (or the name of one) given to a function of the program, or stored in a list, a
      // Map or a Set. The code that gets it calls it as a value, or an emitter by its event.
      if ((ts.isCallExpression(child.parent) || ts.isNewExpression(child.parent)) && child.parent.arguments?.includes(child)) {
        const call = child.parent;
        const method = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '';
        if (hostCall(call) && !stores(call)) return false;
        const given = functionOf(child);
        // (src/node-events.mjs)
        const added = /^__tsrOn(\d+)$/u.exec(method);
        return given !== undefined && keep(added ? `__tsrEmit${added[1]}` : undefined, given);
      }
      if (ts.isReturnStatement(child) && functionOf(child.expression)) return keep(undefined, functionOf(child.expression));
      if (ts.isArrowFunction(child.parent) && child.parent.body === child && functionOf(child)) return keep(undefined, functionOf(child));
      return false;
    },
    // Whether the name `node` is of a property being set (`api.start = ...`).
    sets: node => ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && setTarget(node.parent),
    // Notes the functions `node`, which runs, may call.
    call(node) {
      // What applies a decorator calls the function it gives.
      if (ts.isDecorator(node)) unknown = true;
      if (ts.isPropertyAccessExpression(node)) {
        // (Setting a property calls nothing, and `list.push` of an array is no function of the
        // program.)
        const own = !setTarget(node) && !(ts.isCallExpression(node.parent) && node.parent.expression === node && hostCall(node.parent) && stores(node.parent));
        if (own) read.add(node.name.text);
      } else if (ts.isBindingElement(node)) {
        const name = node.propertyName ?? node.name;
        if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) read.add(name.text);
      } else if (ts.isElementAccessExpression(node)) {
        if (ts.isStringLiteralLike(node.argumentExpression)) read.add(node.argumentExpression.text);
      } else if (ts.isTaggedTemplateExpression(node)) unknown ||= callsValue(node.tag);
      if (assignment(node)) {
        const name = ts.isPropertyAccessExpression(node.left) ? node.left.name.text
          : ts.isElementAccessExpression(node.left) && ts.isStringLiteralLike(node.left.argumentExpression) ? node.left.argumentExpression.text : undefined;
        const fn = functionOf(node.right);
        if (fn) keep(name, fn);
        else if (callable(node.right) && name !== undefined) assigned.add(name);
        else if (callable(node.right) && !ts.isIdentifier(node.left)) unknown = true;
      } else if (ts.isPropertyAssignment(node) && !functionOf(node.initializer) && callable(node.initializer)
          || ts.isShorthandPropertyAssignment(node) && !functionOf(node) && callable(node.name)) {
        if (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) assigned.add(node.name.text);
        else unknown = true;
      }
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
      if (ts.isCallExpression(node)) unknown ||= callsValue(node.expression);
      if (hostCall(node) && stores(node)) return;
      // A function value handed to a function outside the program, which may call it.
      const calls = argument => !functionValue(argument) && callable(argument);
      if ((node.arguments ?? []).some(calls) && hostCall(node)) unknown ||= (node.arguments ?? []).some(argument => calls(argument) && callsValue(argument));
      // An object of the program with functions, handed to one that may call them.
      const holds = argument => checker.getTypeAtLocation(argument).getProperties().some(property => property.declarations?.some(inProgram)
        && checker.getTypeOfSymbolAtLocation(property, argument).getCallSignatures().length > 0);
      if (!unknown && (node.arguments ?? []).some(holds)) unknown = mayCallMembers(node);
    },
    // The kept functions that code met so far may call, each once.
    called() {
      unknown ||= [...assigned].some(name => read.has(name));
      const found = kept.filter(({ name, fn }) => !followed.has(fn) && (unknown || name !== undefined && read.has(name))).map(({ fn }) => fn);
      for (const fn of found) followed.add(fn);
      return found;
    },
    runs: node => followed.has(node),
  };
}
