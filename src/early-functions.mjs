// Function declarations of a function body used before they are declared, which JavaScript makes
// when the body starts:
//
//   const arm = () => { start(); };     const late: { value?: typeof start } = {};
//   function start() { arm(); }         const arm = () => { late.value!(); };
//   arm();                              function start() { arm(); }  late.value = start;
//                                       arm();
//
//   const timer = set(done);            function done() { clear(timer); }
//   function done() { clear(timer); }   const timer = set(done);
//
// The first form is for functions named only in other functions, none of which can run before the
// declaration. Any other moves up to the statement that uses it first; what it reads of constants
// declared later is written by `lateLocals` (src/late-forms.mjs), which throws JavaScript's
// ReferenceError for one that has no value yet.
import ts from 'typescript';
import { rewriteEverydayForms } from './everyday-forms.mjs';

const K = ts.SyntaxKind;
const ROUNDS = 8;

export function rewriteEarlyFunctions(program, entry, host, errorsOf) {
  let current;
  for (let round = 0; round < ROUNDS; round++) {
    const next = rewriteEverydayForms(current ?? program, entry, host, errorsOf, [earlyFunctions]);
    if (!next) break;
    current = next;
  }
  return rewriteEverydayForms(current ?? program, entry, host, errorsOf, [functionVariables]) ?? current;
}

// `let wake: (() => void) | null = null;` that is assigned later is a field of a constant object,
// which holds the function: `const wake: { value: (() => void) | null } = { value: null };`.
function functionVariables(statement, list, { checker }) {
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent) || statement.declarationList.declarations.length !== 1
      || (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let) return;
  const [node] = statement.declarationList.declarations;
  if (!ts.isIdentifier(node.name)) return;
  const type = checker.getTypeAtLocation(node.name);
  if (!(type.isUnion() ? type.types : [type]).some(part => part.getCallSignatures().length)) return;
  const file = node.getSourceFile();
  const symbol = checker.getSymbolAtLocation(node.name);
  const uses = [];
  let written = !node.initializer;
  let named = false;
  (function visit(at) {
    if (ts.isIdentifier(at) && at !== node.name && at.text === node.name.text && read(checker, at) === symbol) {
      if (ts.isTypeQueryNode(at.parent)) named = true;
      if (ts.isBinaryExpression(at.parent) && at.parent.left === at && ts.isAssignmentOperator(at.parent.operatorToken.kind)) written = true;
      // (A target of a pattern or a loop.)
      if (ts.isShorthandPropertyAssignment(at.parent) && at.parent.objectAssignmentInitializer) named = true;
      uses.push(at);
    }
    ts.forEachChild(at, visit);
  })(statement.parent);
  if (named || !written) return;
  const text = node.type ? node.type.getText(file) : checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
  const name = freshName(file, `__tsr_held_${node.name.text}`);
  // Without an initializer the field has no function until it is assigned, which every read follows.
  const admits = flag => (type.isUnion() ? type.types : [type]).some(part => part.flags & flag);
  const initial = node.initializer?.getText(file) ?? (admits(ts.TypeFlags.Undefined) ? 'undefined' : admits(ts.TypeFlags.Null) ? 'null' : undefined);
  const later = initial === undefined;
  list.push({ start: statement.getStart(file), end: statement.end,
    text: `const ${name}: { value${later ? '?' : ''}: ${text} } = {${later ? '' : ` value: ${initial} `}};` });
  for (const use of uses) {
    const target = ts.isBinaryExpression(use.parent) && use.parent.left === use && use.parent.operatorToken.kind === K.EqualsToken;
    const value = `${name}.value${later && !target ? '!' : ''}`;
    list.push({ start: use.getStart(file), end: use.end, text: ts.isShorthandPropertyAssignment(use.parent) ? `${use.text}: ${value}` : value });
  }
}

const isFunctionValue = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
const read = (checker, node) => ts.isShorthandPropertyAssignment(node.parent)
  ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);

function earlyFunctions(block, list, { checker }) {
  if (!ts.isBlock(block)) return;
  const file = block.getSourceFile();
  const statements = [...block.statements];
  const declared = statements.filter(statement => ts.isFunctionDeclaration(statement) && statement.name && statement.body
    && !statement.asteriskToken && checker.getSymbolAtLocation(statement.name)?.declarations.length === 1);
  if (!declared.length) return;
  // The names of the block's functions and constants: symbol -> { statement, fn }.
  const locals = new Map();
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) locals.set(checker.getSymbolAtLocation(statement.name), statement);
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) locals.set(checker.getSymbolAtLocation(declaration.name), statement);
    }
  }
  // Every use of them: the identifier, the statement it is in and the innermost local function's.
  const uses = [];
  for (const statement of statements) {
    (function visit(node, inside) {
      if (ts.isIdentifier(node) && node.parent.name !== node || ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent)) {
        const symbol = read(checker, node);
        if (locals.has(symbol) && !(ts.isTypeQueryNode(node.parent) && node.parent.exprName === node)) uses.push({ node, symbol, statement, inside });
      }
      ts.forEachChild(node, child => visit(child, inside || ts.isFunctionLike(node) || ts.isPropertyDeclaration(node)));
    })(statement, false);
  }
  const usesOf = fn => uses.filter(use => use.symbol === checker.getSymbolAtLocation(fn.name));
  // The statements naming a function can only be asked for by name, and only declare functions and
  // plain values.
  const only = statement => ts.isFunctionDeclaration(statement) || ts.isVariableStatement(statement)
    && statement.declarationList.declarations.every(declaration => ts.isIdentifier(declaration.name) && declaration.initializer && idle(declaration.initializer));
  const moved = [];
  for (const fn of declared) {
    const early = usesOf(fn).filter(use => use.node.pos < fn.pos);
    if (!early.length) continue;
    const between = statements.slice(statements.indexOf(early[0].statement), statements.indexOf(fn));
    if (between.every(ts.isFunctionDeclaration) && !reaches(fn, early.map(use => use.statement))) continue;
    // What may run the function once it runs itself: the functions naming it, those naming these...
    const holders = new Set(early.map(use => use.statement));
    for (let size = 0; size !== holders.size;) {
      size = holders.size;
      for (const use of uses) if (holders.has(locals.get(use.symbol))) holders.add(use.statement);
    }
    const idleUntil = early.every(use => use.inside && only(use.statement)) && between.every(statement => only(statement)
      || !uses.some(use => use.statement === statement && holders.has(locals.get(use.symbol))));
    if (idleUntil && !fn.typeParameters) {
      const name = freshName(file, `__tsr_hoisted_${fn.name.text}`);
      list.push({ start: block.getStart(file) + 1, end: block.getStart(file) + 1, text: ` const ${name}: { value?: typeof ${fn.name.text} } = {};` },
        { start: fn.end, end: fn.end, text: ` ${name}.value = ${fn.name.text};` });
      for (const { node } of early) {
        list.push({ start: node.getStart(file), end: node.end,
          text: `${ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: ` : ''}${name}.value!` });
      }
    } else moved.push({ fn, before: early[0].statement });
  }
  if (list.length || !moved.length) return;
  // One at a time: where it goes may be in front of another.
  const [{ fn, before }] = moved;
  list.push({ start: before.getStart(file), end: before.getStart(file), text: `${fn.getText(file)}\n` },
    { start: fn.getStart(file), end: fn.end, text: ';' });

  // Whether `fn` uses a function of `users`, directly or through others of the block.
  function reaches(fn, users) {
    const seen = new Set();
    const pending = [fn];
    while (pending.length) {
      const at = pending.pop();
      if (seen.has(at)) continue;
      seen.add(at);
      for (const use of uses) if (use.statement === at && use.symbol) pending.push(locals.get(use.symbol));
    }
    return users.some(user => user !== fn && seen.has(user));
  }
}

const freshName = (file, name) => {
  while (file.identifiers?.has(name)) name += '_';
  return name;
};

// Whether evaluating an expression calls nothing (the functions in it do not run).
function idle(node) {
  if (ts.isFunctionLike(node)) return true;
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isAwaitExpression(node)
      || ts.isYieldExpression(node) || ts.isClassLike(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      || ts.isTemplateSpan(node) || ts.isSpreadElement(node) || ts.isSpreadAssignment(node)
      || ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
      || ts.isDeleteExpression(node) || node.kind === K.SuperKeyword) return false;
  return !ts.forEachChild(node, child => !idle(child));
}
