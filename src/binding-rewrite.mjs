// Local code the lowering takes in another form, written that way first: `var` declarations in
// functions (hoisted to one function-scoped `let`, or a `let` in place where nothing could tell
// the difference) and in module code (a `let` or `const`), destructuring assignments to existing
// targets (`[a, b] = [b, a]`, `({ x, y } = point)`, also from iterators, one value at a time),
// also used as values (run as statements before their statement), `for...of` and `for...in`
// heads that assign an existing target (`for (x of xs)`, `for (this.cur of xs)`,
// `for ([k, v] of map)`), and symbol index entry updates used as values
// (`const old = row[key]!++`), and string literal keys of class instances (`p["x"]` is `p.x`). Each rewrite keeps JavaScript's evaluation order. The compiler edits the sources, builds the program again from the edited text
// (TypeScript checks it) and compiles that program; diagnostics point at the source as written.
import { resolve } from 'node:path';
import ts from 'typescript';
import { evaluatedTextsOf, setEvaluatedTexts } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { mapPosition } from './js-emit.mjs';
import { setRewrittenOrigin } from './js-lane.mjs';
import { readsBack } from './reads-back.mjs';
import { applyEdits } from './source-edits.mjs';

const K = ts.SyntaxKind;
const NOTE = ' (in the code as the compiler rewrote it for its var declarations, destructuring assignments or loop heads)';
const VALUE_PLACES = 'a destructuring assignment is supported as a statement, a for-loop update, a declaration\'s'
  + ' initializer, a returned value or an arrow function\'s body, and as a value that can run before its statement';

const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
// The expression a parenthesized `node` stands for, and the node it is used as.
const outermost = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};
// Whether the value of the expression `use` (its outermost parentheses) is read: not when it is
// an expression statement, the left of a comma, the operand of `void`, or the right operand of
// `&&`, `||` and `??` or a branch of `?:` whose own value is not read.
const valueRead = use => {
  const parent = use.parent;
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return false;
  if (ts.isForStatement(parent) && (parent.incrementor === use || parent.initializer === use)) return false;
  if (ts.isBinaryExpression(parent)) {
    const kind = parent.operatorToken.kind;
    if (kind === K.CommaToken) return parent.right === use && valueRead(outermost(parent));
    if ([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken].includes(kind)) {
      return parent.left === use || valueRead(outermost(parent));
    }
  }
  if (ts.isConditionalExpression(parent) && parent.condition !== use) return valueRead(outermost(parent));
  return true;
};
const isFunctionLike = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node)
  || ts.isSetAccessorDeclaration(node);
const isDestructuring = node => ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken
  && (ts.isArrayLiteralExpression(strip(node.left)) || ts.isObjectLiteralExpression(strip(node.left)));
const statementPlace = node => ts.isBlock(node.parent) || ts.isSourceFile(node.parent) || ts.isCaseClause(node.parent)
  || ts.isDefaultClause(node.parent) || ts.isModuleBlock(node.parent);

// A reference whose evaluation has no effects: a name, `this`, a literal, or a property or
// element read of those.
function pureReference(node) {
  node = strip(node);
  if (ts.isNonNullExpression(node)) return pureReference(node.expression);
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isStringLiteral(node) || ts.isNumericLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isPropertyAccessExpression(node)) return !node.questionDotToken && pureReference(node.expression);
  if (ts.isElementAccessExpression(node)) return !node.questionDotToken && pureReference(node.expression) && pureReference(node.argumentExpression);
  return false;
}

// The parts of a destructuring assignment's pattern: `{ target, initializer, rest, key }`, where
// `key` is the property name node of an object pattern entry.
function patternParts(pattern) {
  pattern = strip(pattern);
  if (ts.isArrayLiteralExpression(pattern)) {
    return pattern.elements.map(element => {
      if (ts.isOmittedExpression(element)) return { omitted: true };
      if (ts.isSpreadElement(element)) return { target: strip(element.expression), rest: true };
      if (ts.isBinaryExpression(element) && element.operatorToken.kind === K.EqualsToken) {
        return { target: strip(element.left), initializer: element.right };
      }
      return { target: strip(element) };
    });
  }
  return pattern.properties.map(property => {
    if (ts.isSpreadAssignment(property)) return { target: strip(property.expression), rest: true };
    if (ts.isShorthandPropertyAssignment(property)) {
      return { target: property.name, initializer: property.objectAssignmentInitializer, key: property.name };
    }
    if (ts.isPropertyAssignment(property)) {
      const value = property.initializer;
      if (ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken) {
        return { target: strip(value.left), initializer: value.right, key: property.name };
      }
      return { target: strip(value), key: property.name };
    }
    return { unsupported: property };
  });
}

const isPattern = node => ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);

// The names a pattern assigns (its leaves), or undefined when one is not a name.
function leafNames(pattern) {
  const names = [];
  for (const part of patternParts(pattern)) {
    if (part.omitted) continue;
    if (part.unsupported) return undefined;
    if (isPattern(part.target)) {
      const inner = leafNames(part.target);
      if (!inner) return undefined;
      names.push(...inner);
    } else if (ts.isIdentifier(part.target)) names.push(part.target.text);
    else return undefined;
  }
  return names;
}

// Every default and computed key of a pattern.
function patternExpressions(pattern) {
  const found = [];
  for (const part of patternParts(pattern)) {
    if (part.initializer) found.push(part.initializer);
    if (part.key && ts.isComputedPropertyName(part.key)) found.push(part.key.expression);
    if (part.target && isPattern(part.target)) found.push(...patternExpressions(part.target));
  }
  return found;
}

// Whether `node` runs no code of the program and reads none of `names`: literals, names, and
// operators and property reads of those (no calls, assignments or functions).
function inert(node, names) {
  let ok = true;
  (function visit(child) {
    if (!ok) return;
    if (ts.isIdentifier(child) && names.has(child.text)
        && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) ok = false;
    else if (ts.isCallExpression(child) || ts.isNewExpression(child) || ts.isTaggedTemplateExpression(child)
        || isFunctionLike(child) || ts.isClassExpression(child) || ts.isAwaitExpression(child) || ts.isYieldExpression(child)
        || ts.isDeleteExpression(child)
        || ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
        || (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
          && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken)) ok = false;
    else ts.forEachChild(child, visit);
  })(node);
  return ok;
}

function patternTargets(pattern) {
  const found = [];
  for (const part of patternParts(pattern)) {
    if (part.omitted || part.unsupported) continue;
    if (isPattern(part.target)) found.push(...patternTargets(part.target));
    else found.push(part.target);
  }
  return found;
}

export function rewriteBindings(program, entry, host, errorsOf, fail) {
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  let current = program;
  let changed = false;
  // Hoisted `var` symbols of the first program that may be read before they are assigned (their
  // `let` also accepts `undefined`), and those that cannot be a `let` in place.
  const unassigned = new Set();
  const hoisted = new Set();
  for (let round = 0; round < 12; round++) {
    const checker = current.getTypeChecker();
    const files = [...projectModules(current, checker, current.getSourceFile(entry.fileName))];
    for (;;) {
      const plan = collect(files, checker, fail, round === 0 ? { unassigned, hoisted } : undefined, current);
      if (!plan.edits.size) return changed ? current : undefined;
      for (const file of plan.edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
      const next = rebuild(current, host, plan.edits, evaluated);
      const errors = errorsOf(next);
      if (round === 0 && errors.length) {
        // A `let` read before it is assigned: its JavaScript `var` reads `undefined` there.
        let retry = false;
        for (const error of errors) {
          const symbol = plan.varAt(error);
          if (!symbol) continue;
          if (error.code === 2454 && !unassigned.has(symbol)) {
            unassigned.add(symbol);
            hoisted.add(symbol);
            retry = true;
          } else if ((error.code === 2448 || error.code === 2474 || error.code === 2454) && !hoisted.has(symbol)) {
            hoisted.add(symbol);
            retry = true;
          }
        }
        if (retry) continue;
      }
      if (errors.length) {
        throw new Error(errors.map(error => formatError(error) + NOTE).join('\n'));
      }
      current = next;
      changed = true;
      break;
    }
  }
  throw new Error('the compiler could not finish rewriting var declarations and destructuring assignments');
}

function formatError(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

export function rebuild(program, host, edits, evaluated) {
  const texts = new Map();
  for (const [file, list] of edits) {
    texts.set(resolve(file.fileName), { ...applyEdits(file.text, list), source: file, origin: file.fileName });
  }
  if (process.env.TS_TO_RUST_DUMP_REWRITE) for (const item of texts.values()) process.stderr.write(`--- ${item.origin}\n${item.text}\n`);
  const rewrittenHost = Object.create(host);
  rewrittenHost.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const rewritten = texts.get(resolve(fileName));
    if (!rewritten) return program.getSourceFile(fileName) ?? host.getSourceFile(fileName, languageVersion, onError, shouldCreate);
    rewritten.sourceFile ??= ts.createSourceFile(fileName, rewritten.text, languageVersion, true, ts.ScriptKind.TS);
    setRewrittenOrigin(rewritten.sourceFile, rewritten);
    return rewritten.sourceFile;
  };
  rewrittenHost.readFile = fileName => texts.get(resolve(fileName))?.text ?? program.getSourceFile(fileName)?.text ?? host.readFile(fileName);
  rewrittenHost.fileExists = fileName => texts.has(resolve(fileName)) || Boolean(program.getSourceFile(fileName)) || host.fileExists(fileName);
  const options = { ...program.getCompilerOptions(), noUnusedLocals: false, noUnusedParameters: false };
  const rewritten = ts.createProgram({ rootNames: program.getRootFileNames(), options, host: rewrittenHost, oldProgram: program });
  // Modules still run at compile time from their text as written.
  setEvaluatedTexts(rewritten, new Map([...evaluated].map(([fileName, text]) => [rewritten.getSourceFile(fileName)?.fileName ?? fileName, text])));
  return rewritten;
}

// The edits of one round: each file's list, and `varAt(diagnostic)`, the hoisted `var` symbol a
// diagnostic of the rebuilt program names (first round only).
function collect(files, checker, fail, vars, program) {
  const edits = new Map();
  const places = [];
  for (const file of files) {
    const list = [];
    let count = 0;
    const fresh = base => {
      let name;
      do name = `${base}${count++}`; while (file.identifiers?.has(name));
      return name;
    };
    const context = { file, checker, fail, fresh, list, text: node => node.getText(file), claimed: [], files,
      isLibrary: source => program.isSourceFileDefaultLibrary(source) };
    if (vars) {
      hoistVars(context, vars, places);
      moduleVars(context);
    }
    // Other rewrites of a module whose `var` declarations change wait for the next round.
    if (!list.length) (function visit(node) {
      if (rewriteNode(context, node)) return;
      ts.forEachChild(node, visit);
    })(file);
    if (!list.length) literalKeys(context, files);
    if (list.length) edits.set(file, list);
  }
  const varAt = diagnostic => {
    if (!diagnostic.file || diagnostic.start === undefined) return undefined;
    const item = places.find(place => resolve(place.file.fileName) === resolve(diagnostic.file.fileName));
    if (!item) return undefined;
    const map = applyEdits(item.file.text, edits.get(item.file) ?? []).map;
    const token = ts.getTokenAtPosition(item.file, mapPosition({ map }, diagnostic.start));
    if (!ts.isIdentifier(token)) return undefined;
    const symbol = checker.getSymbolAtLocation(token);
    return item.symbols.has(symbol) ? symbol : undefined;
  };
  return { edits, varAt };
}

// Rewrites `node` if it is one of the forms; true when its text is replaced (its children are
// rewritten in a later round).
function rewriteNode(context, node) {
  // Module code runs no statements but declarations (the lowering reports them).
  if (node.parent && ts.isSourceFile(node.parent) && !ts.isVariableStatement(node) && !isFunctionLike(node) && !ts.isClassDeclaration(node)
      && !ts.isModuleDeclaration(node) && !ts.isExportAssignment(node)) return true;
  if (isDestructuring(node)) return destructuringAssignment(context, node);
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
    loopHead(context, node);
    return false;
  }
  if (symbolUpdate(context, node)) return true;
  if (logicalValue(context, node)) return true;
  if (caughtPattern(context, node)) return true;
  if (constructorReturn(context, node)) return true;
  if (thisArgCallback(context, node)) return true;
  return false;
}

// ---- Logical assignments used as values ----------------------------------------------------------

// `(groups[key] ??= []).push(x)`, `const list = (cache.list ||= [])` and
// `return (memo[n] ??= []);`: the assignment as a statement of its own, then what reads it. The
// target must be read without running code, and the value must not make it name another place.
function logicalValue(context, node) {
  const { checker, file, text, list } = context;
  const logical = expression => {
    const inner = strip(expression);
    return ts.isBinaryExpression(inner) && (inner.operatorToken.kind === K.QuestionQuestionEqualsToken
      || inner.operatorToken.kind === K.BarBarEqualsToken) && runsNoCode(strip(inner.left), checker)
      && readsBack(context, strip(inner.left), inner.right) ? inner : undefined;
  };
  let value;
  let found;
  let block = false;
  if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
      && ts.isPropertyAccessExpression(node.expression.expression) && !node.expression.expression.questionDotToken) {
    value = node.expression.expression.expression;
    found = ts.isParenthesizedExpression(value) && logical(value);
    block = true;
  } else if (ts.isReturnStatement(node) && node.expression) {
    value = node.expression;
    found = logical(value);
    block = true;
  } else if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1
      && ts.isIdentifier(node.declarationList.declarations[0].name) && node.declarationList.declarations[0].initializer
      && (ts.isBlock(node.parent) || ts.isSourceFile(node.parent) === false && ts.isCaseOrDefaultClause(node.parent))) {
    value = node.declarationList.declarations[0].initializer;
    found = logical(value);
  }
  if (!found) return false;
  // (The added statement declares nothing, so a list of statements takes it as it is.)
  if (statementPlace(node)) block = false;
  const start = node.getStart(file);
  const target = text(strip(found.left));
  list.push({ start, end: start, text: `${block ? '{ ' : ''}${target} ${ts.tokenToString(found.operatorToken.kind)} ${text(found.right)}; ` });
  list.push({ start: value.getStart(file), end: value.end, text: `${target}!` });
  if (block) list.push({ start: node.end, end: node.end, text: ' }' });
  return true;
}

// Whether reading a name, a property or an element runs no code: no accessor on the way, and
// an index that is itself such a read or a literal.
function runsNoCode(node, checker) {
  node = strip(node);
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return true;
  if (ts.isNonNullExpression(node)) return runsNoCode(node.expression, checker);
  if (ts.isElementAccessExpression(node)) {
    return !node.questionDotToken && runsNoCode(node.expression, checker) && runsNoCode(node.argumentExpression, checker);
  }
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  const property = checker.getSymbolAtLocation(node.name);
  return !(property?.flags & ts.SymbolFlags.Accessor) && runsNoCode(node.expression, checker);
}

// ---- Returns in constructors ---------------------------------------------------------------------

// `return;` in a constructor leaves it with the object as it is: the statements after the
// `super(...)` call (all of them in a base class) become a labeled block that a `break` leaves.
function constructorReturn(context, node) {
  const { file, fresh, list } = context;
  if (!ts.isConstructorDeclaration(node) || !node.body) return false;
  const returns = [];
  let other = false;
  (function scan(child) {
    if (ts.isReturnStatement(child)) (child.expression ? other = true : returns.push(child));
    if (isFunctionLike(child) || ts.isClassLike(child)) return;
    ts.forEachChild(child, scan);
  })(node.body);
  if (!returns.length || other) return false;
  const statements = node.body.statements;
  const superAt = statements.findIndex(statement => ts.isExpressionStatement(statement)
    && ts.isCallExpression(strip(statement.expression)) && strip(statement.expression).expression.kind === K.SuperKeyword);
  const rest = statements.slice(superAt + 1);
  // A return before the super call, or with the call nested, stays unsupported.
  if (!rest.length || returns.some(ret => ret.pos < rest[0].pos)) return false;
  const label = fresh('__tsr_constructor');
  list.push({ start: rest[0].getStart(file), end: rest[0].getStart(file), text: `${label}: { ` });
  list.push({ start: rest.at(-1).end, end: rest.at(-1).end, text: ' }' });
  for (const ret of returns) list.push({ start: ret.getStart(file), end: ret.end, text: `break ${label};` });
  return true;
}

// ---- Destructured catch bindings ----------------------------------------------------------------

// The `{ key: target, ... }` entries of a flat object pattern without defaults, rest or computed
// keys (undefined for any other pattern).
function flatEntries(pattern) {
  if (!ts.isObjectBindingPattern(pattern)) return undefined;
  const entries = [];
  for (const element of pattern.elements) {
    if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) return undefined;
    const key = element.propertyName ?? element.name;
    if (!ts.isIdentifier(key) && !(ts.isStringLiteral(key) && /^[A-Za-z_$][\w$]*$/u.test(key.text))) return undefined;
    entries.push({ key: key.text, name: element.name.text });
  }
  return entries.length ? entries : undefined;
}

// `catch ({ message, name: kind })`: a catch binding (`__tsr_caught_pattern0`) whose properties
// the block reads first, one at a time and in order, into `let`s (the lowering fails where a
// primitive may reach it: destructuring `null` or `undefined` throws its own TypeError). And
// `const { message } = e as Error` of a catch binding `e`: a `const` holding the assertion, read
// one property at a time (the lowering's rules for `(e as Error).message` then apply).
function caughtPattern(context, node) {
  const { file, fresh, list, text } = context;
  if (ts.isCatchClause(node) && node.variableDeclaration && !ts.isIdentifier(node.variableDeclaration.name)) {
    const entries = flatEntries(node.variableDeclaration.name);
    if (!entries) return false;
    const name = fresh('__tsr_caught_pattern');
    const declaration = node.variableDeclaration;
    list.push({ start: declaration.getStart(file), end: declaration.end, text: `${name}: any` });
    list.push({ start: node.block.getStart(file) + 1, end: node.block.getStart(file) + 1,
      text: ` let ${entries.map(entry => `${entry.name} = ${name}.${entry.key}`).join(', ')};` });
    return true;
  }
  if (!ts.isVariableDeclaration(node) || !node.initializer || node.type || !ts.isVariableDeclarationList(node.parent)
      || !(node.parent.flags & ts.NodeFlags.Const) || node.parent.declarations.length !== 1) return false;
  const entries = flatEntries(node.name);
  const value = strip(node.initializer);
  if (!entries || !ts.isAsExpression(value)) return false;
  const caught = strip(value.expression);
  const symbol = ts.isIdentifier(caught) && context.checker.getSymbolAtLocation(caught);
  const asserted = context.checker.getTypeAtLocation(value).symbol?.name;
  if (!symbol?.valueDeclaration || !ts.isCatchClause(symbol.valueDeclaration.parent) || !['Error', 'ErrnoException'].includes(asserted)) {
    return false;
  }
  const name = fresh('__tsr_caught_pattern');
  list.push({ start: node.getStart(file), end: node.end,
    text: `${name} = ${text(value)}, ${entries.map(entry => `${entry.name} = ${name}.${entry.key}`).join(', ')}` });
  return true;
}

// ---- Callbacks given a `this` --------------------------------------------------------------------

// `xs.map(callback, thisArg)` (and the other built-in methods with a `thisArg` parameter):
// - an arrow function, or a function expression or declaration that does not use `this`, ignores
//   the thisArg, which is dropped when reading it has no effects;
// - a function expression given the `this` it is written in, or a const, is that function as an
//   arrow, reading the const where it read `this`;
// - `obj.method` given `obj` (`this` or a const) is an arrow calling the method on it with the
//   arguments the method declares.
function thisArgCallback(context, node) {
  const { checker, file, list, text } = context;
  if (!ts.isCallExpression(node) || node.arguments.length < 2) return false;
  const signature = checker.getResolvedSignature(node);
  const declaration = signature?.declaration;
  const index = node.arguments.length - 1;
  const parameter = declaration?.parameters?.[index];
  if (!parameter || !context.isLibrary(declaration.getSourceFile()) || !ts.isIdentifier(parameter.name)
      || parameter.name.text !== 'thisArg' || parameter.dotDotDotToken) return false;
  const thisArg = strip(node.arguments[index]);
  const callback = strip(node.arguments[index - 1]);
  const pure = thisArg.kind === K.ThisKeyword || thisArg.kind === K.NullKeyword || ts.isLiteralExpression(thisArg)
    || ts.isIdentifier(thisArg) && stableName(checker, thisArg);
  if (!pure) return false;
  const drop = () => {
    list.push({ start: node.arguments[index - 1].end, end: node.arguments[index].end, text: '' });
    return true;
  };
  if (ts.isArrowFunction(callback)) return drop();
  if (ts.isFunctionExpression(callback) || ts.isIdentifier(callback)) {
    let fn = callback;
    if (ts.isIdentifier(callback)) {
      const symbol = checker.getSymbolAtLocation(callback);
      fn = symbol?.valueDeclaration;
      if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.getSourceFile().isDeclarationFile) return false;
    }
    const uses = functionUses(fn);
    if (!uses.this) return drop();
    const named = ts.isIdentifier(thisArg) ? thisArg.text : undefined;
    if (fn !== callback || uses.arguments || callback.name || callback.asteriskToken
        || thisArg.kind !== K.ThisKeyword && (!named || declaresName(callback, named))) return false;
    // The function, written as an arrow: `this` in it is the `this` it is given.
    const keyword = callback.getChildren(file).find(child => child.kind === K.FunctionKeyword);
    list.push({ start: keyword.getStart(file), end: keyword.end, text: '' });
    // (Without its `this` parameter: `function (this: Scaler, x: number)`.)
    const [first, second] = callback.parameters;
    if (first && ts.isIdentifier(first.name) && first.name.text === 'this') {
      list.push({ start: first.getStart(file), end: second ? second.getStart(file) : first.end, text: '' });
    }
    list.push({ start: callback.body.getStart(file), end: callback.body.getStart(file), text: '=> ' });
    if (named) {
      for (const use of ownThisNodes(callback)) list.push({ start: use.getStart(file), end: use.end, text: named });
    }
    return drop();
  }
  if (ts.isPropertyAccessExpression(callback) && !callback.questionDotToken && ts.isIdentifier(callback.name)) {
    const object = strip(callback.expression);
    const same = object.kind === K.ThisKeyword && thisArg.kind === K.ThisKeyword
      || ts.isIdentifier(object) && ts.isIdentifier(thisArg) && object.text === thisArg.text && stableName(checker, object)
        && checker.getSymbolAtLocation(object) === checker.getSymbolAtLocation(thisArg);
    const method = checker.getSymbolAtLocation(callback.name)?.valueDeclaration;
    if (!same || !method || !ts.isMethodDeclaration(method) || method.getSourceFile().isDeclarationFile
        || method.parameters.some(param => param.dotDotDotToken)) return false;
    // As many as the method declares, up to what the caller passes.
    const expected = checker.getTypeOfSymbolAtLocation(signature.parameters[index - 1], node).getCallSignatures();
    if (expected.length !== 1) return false;
    const count = Math.min(method.parameters.length, expected[0].parameters.length);
    const params = Array.from({ length: count }, (_, at) => `__tsr_argument${at}`).join(', ');
    list.push({ start: node.arguments[index - 1].getStart(file), end: node.arguments[index].end,
      text: `(${params}) => ${text(callback)}(${params})` });
    return true;
  }
  return false;
}

// Whether `fn` declares `name` (as a parameter, variable or function) somewhere inside it.
function declaresName(fn, name) {
  let found = false;
  (function scan(node) {
    if (found) return;
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node)
        || ts.isClassDeclaration(node)) && node.name && ts.isIdentifier(node.name) && node.name.text === name) found = true;
    ts.forEachChild(node, scan);
  })(fn);
  return found;
}

// The `this` expressions of `fn` itself (not those of functions nested in it, other than arrows).
function ownThisNodes(fn) {
  const found = [];
  (function scan(node) {
    if (node.kind === K.ThisKeyword) found.push(node);
    if (node !== fn && isFunctionLike(node) && !ts.isArrowFunction(node) || ts.isClassLike(node)) return;
    ts.forEachChild(node, scan);
  })(fn.body);
  return found;
}

// Whether a function's body uses `this` or `arguments` (not counting nested functions other than arrows).
function functionUses(fn) {
  const uses = { this: false, arguments: false };
  (function scan(node) {
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword) uses.this = true;
    if (ts.isIdentifier(node) && node.text === 'arguments') uses.arguments = true;
    if (ts.isMetaProperty(node)) uses.arguments = true;
    if (node !== fn && isFunctionLike(node) && !ts.isArrowFunction(node) || ts.isClassLike(node)) return;
    ts.forEachChild(node, scan);
  })(fn);
  return uses;
}

// ---- Literal keys of class instances -----------------------------------------------------------

// `p["x"]` of an instance of a class the program declares, with a member `x`, is `p.x` (also
// written, updated and called), as JavaScript reads a string key that is a name: `p?.["x"]` is
// `p?.x`.
function literalKeys({ file, checker, list }, files) {
  const own = new Set(files);
  (function visit(node) {
    if (ts.isElementAccessExpression(node)) {
      const key = strip(node.argumentExpression);
      const receiver = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
      const member = ts.isStringLiteralLike(key) && /^[A-Za-z_$][\w$]*$/u.test(key.text)
        && receiver.symbol?.flags & ts.SymbolFlags.Class && !(receiver.flags & ts.TypeFlags.Union)
        && receiver.symbol.declarations?.every(declaration => own.has(declaration.getSourceFile()))
        && checker.getPropertyOfType(receiver, key.text);
      if (member && !checker.getIndexInfosOfType(receiver).length) {
        list.push({ start: node.expression.end, end: node.end, text: `${node.questionDotToken ? '?.' : '.'}${key.text}` });
      }
    }
    ts.forEachChild(node, visit);
  })(file);
}

// ---- Destructuring assignments ------------------------------------------------------------------

function destructuringAssignment(context, node) {
  const { fail, text, list } = context;
  const use = outermost(node);
  const parent = use.parent;
  const replace = (target, replacement) => list.push({ start: target.getStart(context.file), end: target.end, text: replacement });
  const whole = ts.isExpressionStatement(parent) || ts.isReturnStatement(parent) ? parent
    : ts.isArrowFunction(parent) && parent.body === use ? use
    : ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isVariableStatement(parent.parent.parent)
      && statementPlace(parent.parent.parent) && !ts.isSourceFile(parent.parent.parent.parent) ? parent.parent.parent
    : undefined;
  if (whole && !claim(context, whole)) return true;
  if (ts.isExpressionStatement(parent)) {
    const { statements } = lowerDestructuring(context, node, false);
    replace(parent, `{ ${statements.join(' ')} }`);
    return true;
  }
  if (ts.isReturnStatement(parent)) {
    const { statements, value } = lowerDestructuring(context, node, true);
    const body = `${statements.join(' ')} return ${value};`;
    replace(parent, statementPlace(parent) ? body : `{ ${body} }`);
    return true;
  }
  if (ts.isArrowFunction(parent) && parent.body === use) {
    const { statements, value } = lowerDestructuring(context, node, true);
    replace(use, `{ ${statements.join(' ')} return ${value}; }`);
    return true;
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isVariableStatement(parent.parent.parent)
      && statementPlace(parent.parent.parent) && !ts.isSourceFile(parent.parent.parent.parent)) {
    const statement = parent.parent.parent;
    const declarations = parent.parent.declarations;
    const index = declarations.indexOf(parent);
    const keyword = parent.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
    const { statements, value } = lowerDestructuring(context, node, true);
    const before = declarations.slice(0, index).map(item => text(item));
    const own = `${text(parent.name)}${parent.type ? ': ' + text(parent.type) : ''} = ${value}`;
    const after = declarations.slice(index + 1).map(item => text(item));
    replace(statement, [before.length ? `${keyword} ${before.join(', ')};` : '', ...statements,
      `${keyword} ${[own, ...after].join(', ')};`].filter(Boolean).join(' '));
    return true;
  }
  // In a for-loop head, also as one operand of a comma expression there.
  let head = use;
  while (ts.isBinaryExpression(head.parent) && head.parent.operatorToken.kind === K.CommaToken) head = outermost(head.parent);
  if (ts.isForStatement(head.parent) && (head.parent.incrementor === head || head.parent.initializer === head)) {
    loopAssignment(context, node, head.parent, head);
    return true;
  }
  // Anywhere else (a call argument, a condition, a template): the assignment runs as statements
  // before its statement, when nothing the statement evaluates before it can tell.
  const place = hoistPlace(context, use, destructuringEffects(context, node));
  if (place === CLAIMED) return true;
  if (typeof place === 'string') {
    // Where it runs conditionally or repeatedly, or after code that could tell (`ok && ([a, b] =
    // [b, a])`, a branch of `?:`, a loop condition, after a call): one comma expression in place,
    // through temporaries declared before its statement.
    const outer = CONDITIONAL_PLACES.some(prefix => place.startsWith(prefix)) && enclosingStatement(use);
    if (!outer) fail(node, VALUE_PLACES + ': this one is ' + place);
    if (!claim(context, outer)) return true;
    let loop = outer;
    while (ts.isLabeledStatement(loop)) loop = loop.statement;
    commaAssignment(context, node, outer, { loop: ts.isForStatement(loop) ? loop : undefined, where: 'used as a value here',
      needValue: valueRead(use) });
    return true;
  }
  const { statements, value } = lowerDestructuring(context, node, true);
  hoist(context, place, use, statements, value);
  return true;
}

// The reasons of `hoistPlace` for an assignment inside a statement of a function body that runs
// conditionally, repeatedly or after code that could tell.
const CONDITIONAL_PLACES = ['in the right operand of', 'in a branch of', 'after ?.', 'in a loop condition', 'in a case expression',
  'after '];

// The statement of a function body holding `node` (a labelled statement whole), or undefined
// outside one (module code, a parameter default, a class member).
function enclosingStatement(node) {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent;
    if (isFunctionLike(parent) || ts.isClassLike(parent) || ts.isSourceFile(parent)) return undefined;
    if ((ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) && parent.statements.includes(current)) {
      return current;
    }
  }
  return undefined;
}

// ---- Effects moved before their statement -----------------------------------------------------

const CLAIMED = Symbol('claimed');

// Claims the source range of `node` for this round's edits: false when an edit of the round
// already touches it (the other rewrite waits for the next round).
function claim(context, node) {
  const start = node.getStart(context.file);
  if (context.claimed.some(range => range.start < node.end && start < range.end)) return false;
  context.claimed.push({ start, end: node.end });
  return true;
}

// What a destructuring assignment touches: the names (and `this`) its targets start from, whether
// it writes fields or elements, and whether it runs code of the program (calls, getters of an
// iterator, defaults that call).
function destructuringEffects(context, node) {
  const pattern = strip(node.left);
  const roots = new Set();
  let fields = false;
  let runsCode = !inert(node.right, new Set()) || !patternExpressions(pattern).every(item => inert(item, new Set()));
  (function walk(pattern, type) {
    if (ts.isArrayLiteralExpression(pattern) && type && !(context.checker.isArrayType(type) || context.checker.isTupleType(type))) runsCode = true;
    for (const part of patternParts(pattern)) {
      if (part.omitted || part.unsupported) continue;
      if (isPattern(part.target)) {
        walk(part.target, undefined);
        continue;
      }
      let root = strip(part.target);
      if (!ts.isIdentifier(root)) fields = true;
      if (!pureReference(root)) runsCode = true;
      while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isNonNullExpression(root)
          || ts.isParenthesizedExpression(root)) root = root.expression;
      if (ts.isIdentifier(root)) roots.add(root.text);
      else if (root.kind === K.ThisKeyword) roots.add('this');
      else runsCode = true;
    }
  })(pattern, context.checker.getNonNullableType(context.checker.getTypeAtLocation(node.right)));
  // A nested pattern reads its part of an iterable or object whose type decides.
  if (patternParts(pattern).some(part => part.target && isPattern(part.target))) runsCode ||= !ts.isArrayLiteralExpression(strip(node.right));
  return { roots, fields, runsCode };
}

// Where the effects of `use` (an expression in a function) can run first, as statements: the
// statement (or arrow function body) they go before, `CLAIMED` when another edit of the round
// touches that statement, or a string saying why they cannot. Everything the statement evaluates
// before `use` must run no code, read none of `effects.roots` (nor fields or elements, when `use`
// writes some), and, when `use` runs code, read only bindings nothing can change.
function hoistPlace(context, use, effects) {
  let node = use;
  const before = [];
  for (;;) {
    const parent = node.parent;
    if (!parent || ts.isSourceFile(parent)) return 'outside a function';
    if (ts.isArrowFunction(parent) && parent.body === node) {
      if (!claim(context, node)) return CLAIMED;
      return checkBefore(context, before, effects) ?? { body: node };
    }
    if (isFunctionLike(parent) || ts.isClassLike(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent)
        || ts.isDecorator(parent)) return 'outside a statement of a function body';
    let statement;
    if (ts.isExpressionStatement(parent) || ts.isReturnStatement(parent) || ts.isThrowStatement(parent)) statement = parent;
    else if ((ts.isIfStatement(parent) || ts.isSwitchStatement(parent)) && parent.expression === node) statement = parent;
    else if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.expression === node) statement = parent;
    else if (ts.isForStatement(parent) && parent.initializer === node) statement = parent;
    else if (ts.isVariableDeclarationList(parent)) {
      const owner = parent.parent;
      if (ts.isVariableStatement(owner)) {
        if (ts.isSourceFile(owner.parent)) return 'outside a function';
        statement = owner;
      } else if (ts.isForStatement(owner) && owner.initializer === parent) statement = owner;
      else return 'in a loop head';
      for (const declaration of parent.declarations) if (declaration.end <= node.getStart(context.file)) before.push(declaration);
    }
    if (statement) {
      let outer = statement;
      while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
      const problem = checkBefore(context, before, effects);
      if (problem) return problem;
      if (!claim(context, outer)) return CLAIMED;
      return { statement: outer };
    }
    if (ts.isWhileStatement(parent) || ts.isDoStatement(parent) || ts.isForStatement(parent)) return 'in a loop condition or update, which runs each step';
    if (ts.isCaseClause(parent)) return 'in a case expression, which runs only when no earlier case matches';
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      if (parent.right === node && (kind === K.AmpersandAmpersandToken || kind === K.BarBarToken || kind === K.QuestionQuestionToken
          || kind === K.AmpersandAmpersandEqualsToken || kind === K.BarBarEqualsToken || kind === K.QuestionQuestionEqualsToken)) {
        return 'in the right operand of &&, || or ??, which runs only when the left operand decides';
      }
    } else if (ts.isConditionalExpression(parent)) {
      if (parent.condition !== node) return 'in a branch of ?:, which runs only when the condition chooses it';
    } else if (ts.isOptionalChain(parent) && parent.expression !== node) {
      return 'after ?., which runs only when the base is present';
    } else if (!(ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isPropertyAccessExpression(parent)
        || ts.isElementAccessExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isPrefixUnaryExpression(parent)
        || ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent) || ts.isTaggedTemplateExpression(parent)
        || ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isPropertyAssignment(parent)
        || ts.isComputedPropertyName(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)
        || ts.isAsExpression(parent) || ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent)
        || ts.isTypeAssertionExpression(parent) || ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent)
        || ts.isAwaitExpression(parent) || ts.isYieldExpression(parent) || ts.isVariableDeclaration(parent) && parent.initializer === node)) {
      return 'in this position';
    }
    // `x = <use>` resolves the name `x` first, which reads nothing.
    const assignedName = ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === node
      && ts.isIdentifier(strip(parent.left));
    ts.forEachChild(parent, child => {
      if (child.end <= node.getStart(context.file) && !ts.isTypeNode(child) && !(assignedName && child === parent.left)) before.push(child);
    });
    node = parent;
  }
}

// Why the expressions `before` cannot run after the hoisted effects, or undefined when they can.
function checkBefore(context, before, effects) {
  const { checker } = context;
  for (const item of before) {
    let problem;
    (function visit(node) {
      if (problem || ts.isTypeNode(node)) return;
      if (pureCall(checker, node)) {
        node.arguments.forEach(visit);
        return;
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)
          || isFunctionLike(node) || ts.isClassExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)
          || ts.isDeleteExpression(node) || ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
            && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
        problem = 'after code that runs before it in its statement';
        return;
      }
      if (ts.isIdentifier(node)) {
        if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
            || ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
        if (effects.roots.has(node.text)) problem = `after a read of ${node.text} in its statement`;
        else if (effects.runsCode && !stableName(checker, node)) problem = `after a read of ${node.text} in its statement, which the code it runs could change`;
        return;
      }
      if (node.kind === K.ThisKeyword) {
        if (effects.roots.has('this')) problem = 'after a read of this in its statement';
        return;
      }
      if (ts.isPropertyAccessExpression(node) && (effects.fields || effects.runsCode)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        const method = symbol?.declarations?.length && symbol.declarations.every(declaration => ts.isMethodDeclaration(declaration)
          || ts.isMethodSignature(declaration));
        const fixed = symbol?.declarations?.length && symbol.declarations.every(declaration => declaration.getSourceFile().isDeclarationFile)
          && (ts.getCombinedModifierFlags(symbol.declarations[0]) & ts.ModifierFlags.Readonly);
        if (!method && !fixed) {
          problem = 'after a property read in its statement';
          return;
        }
        visit(node.expression);
        return;
      }
      if (ts.isElementAccessExpression(node) && (effects.fields || effects.runsCode)) {
        problem = 'after an element read in its statement';
        return;
      }
      ts.forEachChild(node, visit);
    })(item);
    if (problem) return problem;
  }
  return undefined;
}

const PURE_FUNCTIONS = new Set(['String', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite']);
// A call of a built-in conversion or \`Math\` function with primitive arguments: it runs no code of
// the program.
function pureCall(checker, node) {
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  const callee = strip(node.expression);
  const global = ts.isIdentifier(callee) ? PURE_FUNCTIONS.has(callee.text) && callee
    : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Math' && callee.expression;
  if (!global || !stableName(checker, global) || !checker.getSymbolAtLocation(global)?.declarations?.every(item => item.getSourceFile().isDeclarationFile)) return false;
  return node.arguments.every(argument => !ts.isSpreadElement(argument) && primitive(checker.getTypeAtLocation(argument)));
}
const primitive = type => (type.isUnion() ? type.types : [type]).every(item => item.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike
  | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null));

// Whether a name reads a binding nothing can change: a const, a function, class, enum or import,
// or a global of the declaration files.
function stableName(checker, node) {
  if (node.text === 'undefined') return true;
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!declaration) return false;
  if (declaration.getSourceFile().isDeclarationFile) return true;
  if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration) || ts.isEnumDeclaration(declaration)
      || ts.isModuleDeclaration(declaration)) return true;
  let binding = declaration;
  while (ts.isBindingElement(binding)) binding = binding.parent.parent;
  return ts.isVariableDeclaration(binding) && (binding.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
}

// Moves `statements` before `place` and replaces `use` with `value`.
function hoist(context, place, use, statements, value) {
  const { list, file } = context;
  if (place.body) {
    list.push({ start: place.body.getStart(file), end: place.body.getStart(file), text: `{ ${statements.join(' ')} return ` });
    list.push({ start: use.getStart(file), end: use.end, text: value });
    list.push({ start: place.body.end, end: place.body.end, text: '; }' });
    return;
  }
  const statement = place.statement;
  const block = !statementPlace(statement);
  list.push({ start: statement.getStart(file), end: statement.getStart(file), text: `${block ? '{ ' : ''}${statements.join(' ')} ` });
  list.push({ start: use.getStart(file), end: use.end, text: value });
  if (block) list.push({ start: statement.end, end: statement.end, text: ' }' });
}

// `[a, b] = [b, a + b]` as a for-loop update or initializer, also with defaults, rest elements and
// nested patterns over arrays, tuples and objects: a comma expression of assignments through
// temporaries declared (and typed) before the loop.
function loopAssignment(context, node, loop, head) {
  let outer = loop;
  while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
  if (!statementPlace(outer)) context.fail(node, 'a destructuring assignment in a for-loop head needs the loop in a block');
  commaAssignment(context, node, outer, { loop, head, where: 'in a for-loop head' });
}

// `pattern = source` as one comma expression of assignments through temporaries declared before
// the statement `outer`, in place of the assignment `node` (`head`, the outermost operand
// holding it, takes no parentheses). Its value (`needValue`) is the source: the temporary
// holding it, or a new array of an array literal's elements. Used where the assignment runs
// conditionally or repeatedly, so it cannot run before its statement. `where` names the place
// in messages.
function commaAssignment(context, node, outer, { loop, head, where, needValue = false }) {
  const { fail, text, fresh, list, file, checker } = context;
  const declarations = [];
  const steps = [];
  const typeText = type => checker.typeToString(type, outer, ts.TypeFormatFlags.NoTruncation);
  const temp = type => {
    const name = fresh('element');
    declarations.push(`let ${name}: ${type};`);
    return name;
  };
  // Typed as its target (`typeof a`, or the declared type of a name the loop declares or of a field).
  const typeOf = target => {
    if (ts.isIdentifier(target)) {
      const symbol = checker.getSymbolAtLocation(target);
      const declaration = symbol?.valueDeclaration;
      if (declaration && loop?.initializer && declaration.pos >= loop.initializer.pos && declaration.end <= loop.initializer.end) {
        return typeText(checker.getTypeOfSymbol(symbol));
      }
      return `typeof ${text(target)}`;
    }
    return typeText(declaredType(checker, target));
  };
  const orUndefined = type => /=>/u.test(type) ? `(${type}) | undefined` : `${type} | undefined`;
  const leaf = target => {
    if (!pureReference(target)) fail(target, `a destructuring assignment ${where} assigns names, or fields or elements of a name or this`);
    return text(target);
  };
  // The write of `part` from `read` (an expression without effects) of type `type`.
  const put = (part, read, type) => {
    if (isPattern(part.target)) {
      if (!type) fail(part.target, 'the type of this destructured part is unknown');
      let held = read;
      if (part.initializer) {
        const raw = temp(orUndefined(typeText(type)));
        held = temp(typeText(checker.getNonNullableType(type)));
        steps.push(`${raw} = ${read}`, `${held} = ${raw} === undefined ? (${text(part.initializer)}) : ${raw}`);
      }
      lower(part.target, { temp: held, type: checker.getNonNullableType(type) });
      return;
    }
    if (part.initializer) {
      const raw = temp(orUndefined(typeOf(part.target)));
      steps.push(`${raw} = ${read}`, `${leaf(part.target)} = ${raw} === undefined ? (${text(part.initializer)}) : ${raw}`);
    } else steps.push(`${leaf(part.target)} = ${read}`);
  };
  // `pattern = source`, where source is { node } (an expression) or { temp, type }.
  function lower(pattern, source) {
    const parts = patternParts(pattern);
    const unsupported = parts.find(part => part.unsupported);
    if (unsupported) fail(unsupported.unsupported, 'a destructuring assignment pattern takes names, fields, elements and defaults');
    const array = ts.isArrayLiteralExpression(pattern);
    const literal = source.node && strip(source.node);
    if (array && literal && ts.isArrayLiteralExpression(literal) && !literal.elements.some(ts.isSpreadElement)) {
      // Every element runs first, in order (also those past the pattern), then each part takes its own.
      const items = literal.elements.map((element, index) => {
        if (ts.isOmittedExpression(element)) return undefined;
        const part = parts[index];
        const simple = part && !part.omitted && !part.rest && !part.initializer && !isPattern(part.target);
        const restIndex = parts.findIndex(item => item.rest);
        const kept = needValue || part && !part.omitted || restIndex >= 0 && index >= restIndex;
        const held = temp(simple ? typeOf(part.target) : kept ? typeText(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(element))) : 'unknown');
        steps.push(`${held} = ${text(element)}`);
        return { temp: held, node: element };
      });
      parts.forEach((part, index) => {
        if (part.omitted) return;
        if (part.rest) {
          if (isPattern(part.target)) fail(part.target, `a rest pattern ${where} is unsupported`);
          steps.push(`${leaf(part.target)} = [${items.slice(index).map(item => item ? item.temp : 'undefined').join(', ')}]`);
          return;
        }
        const item = items[index];
        if (!item) {
          if (isPattern(part.target) && !part.initializer) fail(part.target, 'destructuring a missing element throws a TypeError, which is unsupported here');
          if (part.initializer) steps.push(`${leaf(part.target)} = (${text(part.initializer)})`);
          else steps.push(`${leaf(part.target)} = undefined`);
          return;
        }
        put(part, item.temp, checker.getTypeAtLocation(item.node));
      });
      // A new array of the elements, of the type the assignment has (a tuple, as it is checked).
      return needValue ? `[${items.map(item => item.temp).join(', ')}] as ${typeText(checker.getTypeAtLocation(node))}` : undefined;
    }
    const type = source.type ?? checker.getNonNullableType(checker.getTypeAtLocation(source.node));
    const made = source.node && strip(source.node);
    if (needValue && array && made && !(ts.isCallExpression(made) || ts.isNewExpression(made))) {
      fail(made, `a destructuring assignment ${where} takes an array made there (an array literal or a call's result): its value is the array itself, which JavaScript shares`);
    }
    if (array && !(checker.isArrayType(type) || checker.isTupleType(type))) {
      fail(source.node ?? pattern, `a destructuring assignment ${where} takes arrays, tuples and objects (an iterator would run code between its parts)`);
    }
    let from = source.temp;
    // An array a name holds, when the value is not read and no target assigns the name: read in
    // place, as JavaScript's array iterator reads it (a temporary would hold the array too).
    if (!from && !needValue && array && made && ts.isIdentifier(made)) {
      const symbol = checker.getSymbolAtLocation(made);
      const assigned = parts.some(part => !part.omitted && ts.isIdentifier(part.target) && checker.getSymbolAtLocation(part.target) === symbol);
      if (symbol && !assigned) from = text(made);
    }
    if (!from) {
      from = temp(typeText(type));
      steps.push(`${from} = ${text(source.node)}`);
    }
    parts.forEach((part, index) => {
      if (part.omitted) return;
      if (array) {
        if (part.rest) {
          if (isPattern(part.target)) fail(part.target, `a rest pattern ${where} is unsupported`);
          steps.push(`${leaf(part.target)} = ${from}.slice(${index})`);
          return;
        }
        const found = checker.isTupleType(type) ? checker.getTypeArguments(type)[index] : checker.getIndexTypeOfType(type, ts.IndexKind.Number);
        put(part, `${from}[${index}]`, found);
        return;
      }
      if (part.rest) fail(part.target, `object rest ${where} is unsupported`);
      let read;
      let found;
      if (ts.isComputedPropertyName(part.key)) {
        const key = temp(typeText(checker.getTypeAtLocation(part.key.expression)));
        steps.push(`${key} = ${text(part.key.expression)}`);
        read = `${from}[${key}]`;
      } else {
        read = ts.isIdentifier(part.key) ? `${from}.${part.key.text}` : `${from}[${text(part.key)}]`;
        found = checker.getTypeOfPropertyOfType(type, part.key.text);
      }
      put(part, read, found);
    });
    if (!array || source.temp) return from;
    // The source is new (a call's result or a literal), so a new array of its elements is the
    // same value: nothing else holds the array.
    if (checker.isTupleType(type)) {
      const count = checker.getTypeArguments(type).length;
      return `[${Array.from({ length: count }, (_, index) => `${from}[${index}]`).join(', ')}] as ${typeText(type)}`;
    }
    return `${from}.slice()`;
  }
  const value = lower(strip(node.left), { node: node.right });
  if (needValue) steps.push(value);
  list.push({ start: outer.getStart(file), end: outer.getStart(file), text: declarations.join(' ') + ' ' });
  const use = outermost(node);
  list.push({ start: use.getStart(file), end: use.end, text: use === head ? steps.join(', ') : `(${steps.join(', ')})` });
}

// The statements that perform `pattern = source` and, when `needValue`, the expression for the
// assignment's value (the source).
function lowerDestructuring(context, node, needValue) {
  const statements = [];
  const value = assignPattern(context, strip(node.left), { node: strip(node.right), text: context.text(node.right) }, statements, needValue);
  return { statements, value };
}

// `source`: { node, text, temp? }. Appends the statements for `pattern = source` and returns the
// text of the source's value (when `needValue`).
function assignPattern(context, pattern, source, statements, needValue) {
  const { fail, fresh, text, checker } = context;
  const parts = patternParts(pattern);
  const unsupported = parts.find(part => part.unsupported);
  if (unsupported) fail(unsupported.unsupported, 'a destructuring assignment pattern takes names, fields, elements and defaults');
  const array = ts.isArrayLiteralExpression(pattern);
  // `[a, b] = [b, a]`: the literal's elements run first, then each target takes its element.
  if (array && ts.isArrayLiteralExpression(source.node) && !source.node.elements.some(ts.isSpreadElement)) {
    const elements = literalSources(context, pattern, source.node, statements);
    assignElements(context, parts, elements, statements);
    return needValue ? `[${flatten(elements)}]` : undefined;
  }
  const names = leafNames(pattern);
  const leaves = new Set(names ?? []);
  const type = source.type ?? checker.getNonNullableType(checker.getTypeAtLocation(source.node));
  const iterable = array && !(checker.isArrayType(type) || checker.isTupleType(type));
  if (iterable && !parts.length) fail(pattern, 'an empty pattern closes the iterator without a step, which is unsupported');
  // TypeScript checks a destructuring assignment from an array as if each element were there
  // (without noUncheckedIndexedAccess), but a shorter array leaves the target undefined.
  let missing = false;
  if (array && !iterable) {
    parts.forEach((part, index) => {
      if (part.omitted || part.rest || part.initializer || isPattern(part.target)) return;
      if (checker.isTupleType(type) && index < type.target.minLength) return;
      missing = true;
      if (admitsUndefined(declaredType(checker, part.target))) return;
      fail(part.target, `the array may have no element ${index}, which JavaScript then assigns as undefined, but this target's type `
        + `${checker.typeToString(declaredType(checker, part.target))} excludes undefined: give the part a default or check the length first`);
    });
  }
  // Names only from an array, with defaults that run no code: one binding pattern of fresh names,
  // then each name in order (nothing can observe the order). An element that may be missing is
  // read by index instead (`u = value[0]`): with noUncheckedIndexedAccess off, a fresh name of
  // the pattern would be typed as the element, which cannot hold the `undefined` it may read.
  if (names && !iterable && !missing && patternExpressions(pattern).every(item => inert(item, leaves))) {
    let from = source.text;
    if (needValue && !source.temp) {
      from = fresh('value');
      statements.push(`const ${from} = ${source.text};`);
    }
    const assigned = [];
    const binding = bindingPattern(context, pattern, assigned);
    statements.push(`const ${binding} = ${from};`);
    for (const [target, temp] of assigned) statements.push(`${target} = ${temp};`);
    return needValue ? from : undefined;
  }
  // Otherwise, one element or field at a time, as JavaScript does.
  let from = source.text;
  if (!source.temp) {
    from = fresh('value');
    statements.push(`const ${from} = ${source.text};`);
  }
  if (iterable) {
    iteratePattern(context, pattern, from, statements);
    return needValue ? from : undefined;
  }
  // The type of an element or field, for a nested pattern.
  const partType = (index, key) => {
    let found;
    if (!array) found = key && checker.getTypeOfPropertyOfType(type, key);
    else if (checker.isTupleType(type)) found = checker.getTypeArguments(type)[index];
    else found = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    return found && checker.getNonNullableType(found);
  };
  // A part: its target's reference first (a field or element of an expression that runs code is
  // evaluated into temporaries before the read), then the read, the default and the write, which
  // evaluates a name, field or element of a name or `this` before the default runs.
  const step = (part, read, index, key) => {
    if (isPattern(part.target)) {
      let held = fresh('element');
      statements.push(`const ${held} = ${read};`);
      if (part.initializer) {
        const temp = held;
        held = fresh('element');
        statements.push(`const ${held} = ${temp} === undefined ? (${text(part.initializer)}) : ${temp};`);
      }
      const inner = partType(index, key);
      if (!inner) fail(part.target, 'the type of this destructured part is unknown');
      assignPattern(context, part.target, { text: held, temp: true, type: inner }, statements, false);
      return;
    }
    const target = targetReference(context, part.target, statements);
    if (part.initializer) {
      const temp = fresh('element');
      statements.push(`const ${temp} = ${read};`);
      statements.push(`${target} = ${temp} === undefined ? (${text(part.initializer)}) : ${temp};`);
    } else statements.push(`${target} = ${read};`);
  };
  const keys = [];
  parts.forEach((part, index) => {
    if (part.omitted) return;
    if (array) {
      if (part.rest) {
        if (isPattern(part.target)) {
          const temp = fresh('rest');
          statements.push(`const ${temp} = ${from}.slice(${index});`);
          assignPattern(context, part.target, { text: temp, temp: true, type: checker.getNonNullableType(checker.isTupleType(type)
            ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? type : type) }, statements, false);
        } else statements.push(`${targetReference(context, part.target, statements)} = ${from}.slice(${index});`);
        return;
      }
      // An element past the end is undefined (with noUncheckedIndexedAccess off, the checker
      // types the read as the element, so the length decides it).
      const there = isPattern(part.target) || checker.isTupleType(type) && index < type.target.minLength;
      step(part, there ? `${from}[${index}]` : `(${from}.length > ${index} ? ${from}[${index}] : undefined)`, index);
      return;
    }
    if (part.rest) {
      // The other own properties: a binding pattern that leaves out the keys taken before.
      if (isPattern(part.target)) fail(part.target, 'object rest into a nested pattern is unsupported');
      const accessor = checker.getPropertiesOfType(type).find(property => property.declarations?.some(declaration =>
        ts.isGetAccessorDeclaration(declaration) || ts.isSetAccessorDeclaration(declaration)));
      if (accessor) fail(part.target, `object rest from a value with the accessor ${accessor.name} into a field or element is unsupported (the rest would read it again)`);
      const target = targetReference(context, part.target, statements);
      const rest = fresh('rest');
      const skipped = keys.map(key => `${key}: ${fresh('taken')}`);
      statements.push(`const { ${[...skipped, `...${rest}`].join(', ')} } = ${from};`);
      statements.push(`${target} = ${rest};`);
      return;
    }
    let read;
    const key = ts.isComputedPropertyName(part.key) ? undefined : ts.isIdentifier(part.key) ? part.key.text : part.key.text;
    if (ts.isIdentifier(part.key) || ts.isPrivateIdentifier(part.key)) {
      read = `${from}.${part.key.text}`;
      keys.push(part.key.text);
    } else if (ts.isComputedPropertyName(part.key)) {
      const computed = fresh('key');
      statements.push(`const ${computed} = ${text(part.key.expression)};`);
      read = `${from}[${computed}]`;
      keys.push(`[${computed}]`);
    } else {
      read = `${from}[${text(part.key)}]`;
      keys.push(text(part.key));
    }
    step(part, read, undefined, key);
  });
  return needValue ? from : undefined;
}

// A destructuring target as text to assign: a name, or a field or element whose receiver (and key)
// are evaluated into temporaries first when evaluating them runs code (`[f().x] = ...`).
function targetReference(context, target, statements) {
  const { text, fresh, fail } = context;
  target = strip(target);
  if (pureReference(target)) return text(target);
  let access = target;
  while (ts.isNonNullExpression(access) || ts.isParenthesizedExpression(access)) access = access.expression;
  if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) {
    fail(target, 'a destructuring assignment target must be a name, a field or an element');
  }
  const held = node => {
    if (pureReference(node)) return text(node);
    const temp = fresh('target');
    statements.push(`const ${temp} = ${text(node)};`);
    return temp;
  };
  const receiver = held(access.expression);
  if (ts.isPropertyAccessExpression(access)) return `${receiver}.${access.name.text}`;
  return `${receiver}[${held(access.argumentExpression)}]`;
}

// `[a, o.b = f(), ...rest] = iterable`: a `for...of` loop over the iterable takes one value a
// step and assigns the step's part, as JavaScript's iteration does: the loop leaves after the
// last part (closing the iterator, as JavaScript does when the pattern takes fewer values than
// the iterator has, and when a default or write throws); parts the iterator did not reach take
// `undefined` after it. A nested pattern is a destructuring assignment of its own.
function iteratePattern(context, pattern, from, statements) {
  const { fail, fresh, text, checker } = context;
  const parts = patternParts(pattern);
  if (!parts.length) fail(pattern, 'an empty pattern closes the iterator without a step, which is unsupported');
  for (const target of patternTargets(pattern)) {
    if (!fixedReference(context, target, pattern)) {
      fail(target, 'a destructuring target of an iterable other than an array must be a name, or a field or element of a name or this whose reference nothing else changes (the iterator runs code between)');
    }
  }
  const step = fresh('step');
  const item = fresh('item');
  const restIndex = parts.findIndex(part => part.rest);
  const last = restIndex < 0 ? parts.length - 1 : restIndex;
  statements.push(`let ${step} = 0;`);
  let rest;
  if (restIndex >= 0) {
    rest = fresh('rest');
    const restType = checker.typeToString(checker.getTypeAtLocation(parts[restIndex].target), undefined, ts.TypeFormatFlags.NoTruncation);
    if (isPattern(parts[restIndex].target)) fail(parts[restIndex].target, 'a rest pattern of an iterable other than an array is unsupported');
    statements.push(`const ${rest}: ${restType} = [];`);
  }
  // The write of part `index` from `value` (a temporary or `undefined`).
  const assign = (part, value) => {
    if (part.omitted) return '';
    if (value === 'undefined' && !part.initializer && isPattern(part.target)) {
      fail(part.target, 'the iterator may end before this nested pattern, which JavaScript then fails to destructure (a TypeError): give it a default');
    }
    if (value === 'undefined' && !part.initializer && !admitsUndefined(declaredType(checker, part.target))) {
      fail(part.target, 'the iterator may end before this part, which JavaScript then sets to undefined: its type must admit undefined, or the part needs a default');
    }
    const held = !part.initializer ? value : value === 'undefined' ? `(${text(part.initializer)})`
      : `(${value} === undefined ? (${text(part.initializer)}) : ${value})`;
    if (isPattern(part.target)) {
      // A default typed as the iterated values, as the pattern gives it its type in the source.
      if (part.initializer && value !== 'undefined') {
        const typed = fresh('element');
        return `const ${typed}: typeof ${value} = ${held}; (${text(part.target)} = ${typed});`;
      }
      return `(${text(part.target)} = ${held});`;
    }
    return `${text(part.target)} = ${held};`;
  };
  const branches = [];
  parts.forEach((part, index) => {
    if (part.rest) return;
    const done = index === last ? ` ${step}++; break;` : ` ${step}++;`;
    branches.push(`if (${step} === ${index}) { ${assign(part, item)}${done} }`);
  });
  if (rest) branches.push(`{ ${rest}.push(${item}); }`);
  statements.push(`for (const ${item} of ${from}) { ${branches.join(' else ')} }`);
  parts.forEach((part, index) => {
    if (part.rest || part.omitted) return;
    statements.push(`if (${step} <= ${index}) { ${assign(part, 'undefined')} }`);
  });
  if (rest) statements.push(`${text(parts[restIndex].target)} = ${rest};`);
}

// The declared type of an assignment target (not the type narrowed by the assignment).
function declaredType(checker, target) {
  target = strip(target);
  while (ts.isNonNullExpression(target)) target = strip(target.expression);
  if (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) {
    const symbol = checker.getSymbolAtLocation(ts.isIdentifier(target) ? target : target.name);
    if (symbol) return checker.getTypeOfSymbol(symbol);
  }
  if (ts.isElementAccessExpression(target)) {
    const receiver = checker.getTypeAtLocation(target.expression);
    const index = checker.getIndexTypeOfType(receiver, ts.IndexKind.Number) ?? checker.getIndexTypeOfType(receiver, ts.IndexKind.String);
    if (index) return index;
  }
  return checker.getTypeAtLocation(target);
}

const admitsUndefined = type => Boolean(type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Void)
  || type.isUnion() && type.types.some(admitsUndefined));

// Whether evaluating a target's reference gives the same reference at any time during the
// destructuring `within`: a name, or a field or element of `this` or of a name nothing but this
// function assigns (and not the destructuring itself), with a literal key or such a name.
function fixedReference(context, target, within) {
  target = strip(target);
  if (ts.isIdentifier(target)) return true;
  while (ts.isNonNullExpression(target)) target = strip(target.expression);
  const fixed = node => {
    node = strip(node);
    while (ts.isNonNullExpression(node)) node = strip(node.expression);
    if (node.kind === K.ThisKeyword || ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return true;
    return ts.isIdentifier(node) && fixedName(context, node, within);
  };
  if (ts.isPropertyAccessExpression(target)) return fixed(target.expression);
  if (ts.isElementAccessExpression(target)) return fixed(target.expression) && fixed(target.argumentExpression);
  return false;
}

function fixedName(context, node, within) {
  const { checker, file } = context;
  if (stableName(checker, node)) return true;
  const symbol = checker.getSymbolAtLocation(node);
  const declaration = symbol?.valueDeclaration;
  if (!declaration || declaration.getSourceFile() !== file) return false;
  const owner = enclosingFunction(declaration);
  let fixed = true;
  (function visit(child) {
    if (!fixed) return;
    if (ts.isIdentifier(child) && child.text === node.text && isWrite(child) && checker.getSymbolAtLocation(child) === symbol
        && (enclosingFunction(child) !== owner || child.pos >= within.pos && child.end <= within.end)) fixed = false;
    ts.forEachChild(child, visit);
  })(file);
  return fixed;
}

// The sources of an array pattern's elements from an array literal: each element in a const (a
// nested literal under a nested array pattern expands in place), in the literal's order.
function literalSources(context, pattern, literal, statements) {
  const { fresh, text } = context;
  const parts = patternParts(pattern);
  return literal.elements.map((element, index) => {
    if (ts.isOmittedExpression(element)) return { undefined: true };
    const part = parts[index];
    const inner = strip(element);
    if (part && !part.rest && !part.initializer && part.target && ts.isArrayLiteralExpression(part.target)
        && ts.isArrayLiteralExpression(inner) && !inner.elements.some(ts.isSpreadElement)) {
      return { elements: literalSources(context, part.target, inner, statements), node: inner };
    }
    const temp = fresh('element');
    statements.push(`const ${temp} = ${text(element)};`);
    return { temp, node: element };
  });
}

const flatten = elements => elements.map(item => item.undefined ? 'undefined' : item.elements ? `[${flatten(item.elements)}]` : item.temp).join(', ');
const sourceText = item => item === undefined || item.undefined ? 'undefined' : item.elements ? `[${flatten(item.elements)}]` : item.temp;

function assignElements(context, parts, elements, statements) {
  const { fresh, text } = context;
  parts.forEach((part, index) => {
    if (part.omitted) return;
    if (part.rest) {
      const rest = `[${flatten(elements.slice(index))}]`;
      if (isPattern(part.target)) {
        const temp = fresh('rest');
        statements.push(`const ${temp} = ${rest};`);
        assignPattern(context, part.target, { node: part.target, text: temp, temp: true,
          type: context.checker.getTypeAtLocation(part.target) }, statements, false);
      } else statements.push(`${text(part.target)} = ${rest};`);
      return;
    }
    const item = elements[index];
    if (item?.elements && isPattern(part.target) && ts.isArrayLiteralExpression(part.target)) {
      assignElements(context, patternParts(part.target), item.elements, statements);
      return;
    }
    let value = sourceText(item);
    if (part.initializer) {
      if (item === undefined || item.undefined) value = `(${text(part.initializer)})`;
      else if (item.temp) value = `${item.temp} === undefined ? (${text(part.initializer)}) : ${item.temp}`;
    }
    if (isPattern(part.target)) {
      let temp = item?.temp;
      if (!temp || part.initializer) {
        temp = fresh('element');
        statements.push(`const ${temp} = ${value};`);
      }
      assignPattern(context, part.target, { node: item?.node ?? part.initializer, text: temp, temp: true }, statements, false);
    } else statements.push(`${text(part.target)} = ${value};`);
  });
}

// The binding pattern of fresh names mirroring an assignment pattern of names; `assigned`
// collects [name, fresh name] in the pattern's order.
function bindingPattern(context, pattern, assigned) {
  const { fresh, text } = context;
  const leaf = target => {
    if (isPattern(target)) return bindingPattern(context, target, assigned);
    const temp = fresh('part');
    assigned.push([text(target), temp]);
    return temp;
  };
  const parts = patternParts(pattern);
  if (ts.isArrayLiteralExpression(pattern)) {
    return `[${parts.map(part => part.omitted ? '' : part.rest ? `...${leaf(part.target)}`
      : leaf(part.target) + (part.initializer ? ` = ${text(part.initializer)}` : '')).join(', ')}${parts.at(-1)?.omitted ? ',' : ''}]`;
  }
  return `{ ${parts.map(part => part.rest ? `...${leaf(part.target)}`
    : `${text(part.key)}: ${leaf(part.target)}${part.initializer ? ` = ${text(part.initializer)}` : ''}`).join(', ')} }`;
}

// ---- Loop heads -----------------------------------------------------------------------------

// `for (x of xs)`, `for (this.cur of xs)`, `for ([k, v] of map)`, `for (o.key in dict)`: a fresh
// const binding, assigned to the target at the start of each step.
function loopHead(context, loop) {
  const { fresh, text, list, file } = context;
  const head = strip(loop.initializer);
  // `for (key in dict)` assigns a local name itself.
  if (ts.isForInStatement(loop) && ts.isIdentifier(head)) return;
  let binding;
  let assignment;
  const names = isPattern(head) ? leafNames(head) : undefined;
  if (isPattern(head) && names && patternExpressions(head).every(item => inert(item, new Set(names)))) {
    const assigned = [];
    binding = bindingPattern(context, head, assigned);
    assignment = assigned.map(([target, temp]) => `${target} = ${temp};`).join(' ');
  } else {
    binding = fresh('entry');
    assignment = isPattern(head) ? `(${text(head)} = ${binding});` : `${text(head)} = ${binding};`;
  }
  list.push({ start: loop.initializer.getStart(file), end: loop.initializer.end, text: `const ${binding}` });
  if (ts.isBlock(loop.statement)) {
    const open = loop.statement.getStart(file) + 1;
    list.push({ start: open, end: open, text: ` ${assignment}` });
  } else {
    list.push({ start: loop.statement.getStart(file), end: loop.statement.getStart(file), text: `{ ${assignment} ` });
    list.push({ start: loop.statement.end, end: loop.statement.end, text: ' }' });
  }
}

// ---- Symbol index entry updates used as values ----------------------------------------------

// `const old = row[key]!++`, `x = (row[key] += 2)`, `return ++row[key]!`: the update as a
// statement (which the lowering takes) and the value read from the entry (a prefix or compound
// update's value is the entry it stores) or, for a postfix update, its old numeric value.
function symbolUpdate(context, node) {
  const { checker, text, fresh } = context;
  let access;
  let postfix = false;
  if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
    if (node.operator !== K.PlusPlusToken && node.operator !== K.MinusMinusToken) return false;
    access = node.operand;
    postfix = ts.isPostfixUnaryExpression(node);
  } else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.EqualsToken) {
    access = node.left;
  } else return false;
  access = strip(access);
  while (ts.isNonNullExpression(access) || ts.isParenthesizedExpression(access)) access = access.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken) return false;
  const key = checker.getTypeAtLocation(access.argumentExpression);
  if (!(key.flags & ts.TypeFlags.ESSymbolLike)) return false;
  const receiver = checker.getNonNullableType(checker.getTypeAtLocation(access.expression));
  if (checker.isArrayType(receiver) || checker.isTupleType(receiver)) return false;
  const use = outermost(node);
  const parent = use.parent;
  if (ts.isExpressionStatement(parent)) return false;
  if (!pureReference(access.expression) || !pureReference(access.argumentExpression)) return false;
  // The update runs as a statement before its statement, when nothing evaluated before it there
  // can tell.
  let root = strip(access.expression);
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isNonNullExpression(root)
      || ts.isParenthesizedExpression(root)) root = strip(root.expression);
  const roots = new Set([ts.isIdentifier(root) ? root.text : 'this']);
  const place = hoistPlace(context, use, { roots, fields: true, runsCode: ts.isBinaryExpression(node) && !inert(node.right, new Set()) });
  if (place === CLAIMED) return true;
  if (typeof place === 'string') return false;
  const before = [];
  let value;
  if (postfix) {
    value = fresh('old');
    before.push(`const ${value} = Number(${text(access)});`);
  }
  const updated = ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)
    ? `${text(node.operand)}${node.operator === K.PlusPlusToken ? '++' : '--'}`
    : text(node);
  before.push(`${updated};`);
  if (!postfix) {
    const type = checker.getTypeAtLocation(node);
    value = type.flags & ts.TypeFlags.Undefined || type.isUnion() && type.types.some(item => item.flags & ts.TypeFlags.Undefined)
      ? text(access) : `${text(access)}!`;
  }
  hoist(context, place, use, before, value);
  return true;
}

// ---- var declarations -------------------------------------------------------------------------

// `var` in a function: a `let` in place when nothing could tell (one declaration, every use after
// it in its block, no closure capturing a loop's binding), else one `let` at the top of the
// function (`let x: T;`, also accepting `undefined` where it may be read before it is assigned)
// and assignments where the declarations were.
function hoistVars(context, { unassigned, hoisted }, places) {
  const { file, checker, text, list } = context;
  const symbols = new Set();
  const functions = [];
  (function visit(node) {
    if (isFunctionLike(node) && node.body && ts.isBlock(node.body)) functions.push(node);
    ts.forEachChild(node, visit);
  })(file);
  for (const fn of functions) {
    // The var declaration lists of the function itself (not of nested functions).
    const lists = [];
    (function visit(node) {
      if (node !== fn.body && (isFunctionLike(node) || ts.isClassLike(node))) return;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) lists.push(node);
      ts.forEachChild(node, visit);
    })(fn.body);
    if (!lists.length) continue;
    const declared = new Map();
    for (const declarationList of lists) {
      for (const declaration of declarationList.declarations) {
        for (const name of bindingNames(declaration.name)) {
          const symbol = checker.getSymbolAtLocation(name);
          if (!declared.has(symbol)) declared.set(symbol, { names: [], declarations: [] });
          declared.get(symbol).names.push(name);
        }
      }
    }
    const references = new Map([...declared.keys()].map(symbol => [symbol, []]));
    (function visit(node) {
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        references.get(symbol)?.push(node);
      }
      ts.forEachChild(node, visit);
    })(fn);
    // symbol -> 'here' (a `let` in place) or 'before' (a `let` declared before its for loop).
    const inPlace = new Map();
    for (const [symbol, { names }] of declared) {
      symbols.add(symbol);
      if (symbol.declarations.some(declaration => ts.isParameter(declaration))) continue;
      const mode = !hoisted.has(symbol) && names.length === 1 && symbol.declarations.length === 1
        && !closureAssigned(checker, symbol, names, references.get(symbol), fn)
        && inPlaceLet(names[0], references.get(symbol), fn);
      if (mode) inPlace.set(symbol, mode);
    }
    // A list stays in place only as a whole.
    for (const declarationList of lists) {
      const symbols = declarationList.declarations.flatMap(declaration => bindingNames(declaration.name))
        .map(name => checker.getSymbolAtLocation(name));
      if (!symbols.every(symbol => inPlace.has(symbol))) symbols.forEach(symbol => inPlace.delete(symbol));
      else if (symbols.some(symbol => inPlace.get(symbol) === 'before')) symbols.forEach(symbol => inPlace.set(symbol, 'before'));
    }
    const hoistedHere = [];
    for (const [symbol, { names }] of declared) {
      if (inPlace.has(symbol) || symbol.declarations.some(declaration => ts.isParameter(declaration))) continue;
      const declaration = symbol.declarations.find(item => ts.isVariableDeclaration(item) && item.type)
        ?? symbol.declarations.find(item => ts.isBindingElement(item) || ts.isVariableDeclaration(item));
      let type = declaration && ts.isVariableDeclaration(declaration) && declaration.type ? text(declaration.type)
        : checker.typeToString(checker.getTypeOfSymbol(symbol), fn.body, ts.TypeFormatFlags.NoTruncation);
      const early = unassigned.has(symbol) || closureBefore(references.get(symbol), names, fn);
      // A closure that reads it only after an assignment that runs before the closure is made:
      // the binding starts as `undefined` (a closure shares a binding with an initial value) and
      // the closure's reads assert it is set, which it is.
      const assigned = !early && closureAssigned(checker, symbol, names, references.get(symbol), fn);
      if (early || assigned) type = `${/=>/u.test(type) ? `(${type})` : type} | undefined`;
      hoistedHere.push(`let ${names[0].text}: ${type}${assigned ? ' = undefined' : ''};`);
      if (assigned) {
        for (const use of references.get(symbol)) {
          if (enclosingFunction(use) === fn || isWrite(use)) continue;
          if (ts.isShorthandPropertyAssignment(use.parent) && use.parent.name === use) {
            list.push({ start: use.end, end: use.end, text: `: ${use.text}!` });
          } else list.push({ start: use.end, end: use.end, text: '!' });
        }
      }
    }
    for (const declarationList of lists) {
      const all = declarationList.declarations.flatMap(declaration => bindingNames(declaration.name));
      if (all.every(name => inPlace.has(checker.getSymbolAtLocation(name)))) {
        // Lists whose every name stays in place become `let` lists, or `const` ones when nothing
        // assigns them again.
        const owner = declarationList.parent;
        const constant = all.every(name => !references.get(checker.getSymbolAtLocation(name)).some(use => use !== name && isWrite(use)))
          && (ts.isForInStatement(owner) || ts.isForOfStatement(owner) || declarationList.declarations.every(item => item.initializer));
        if (inPlace.get(checker.getSymbolAtLocation(all[0])) === 'before') {
          // `for (var i = 0; ...)` read after the loop: `let i = 0; for (; ...)`.
          let outer = owner;
          while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
          list.push({ start: outer.getStart(file), end: outer.getStart(file),
            text: `let ${declarationList.declarations.map(item => text(item)).join(', ')}; ` });
          list.push({ start: declarationList.getStart(file), end: declarationList.end, text: '' });
          continue;
        }
        const keyword = declarationList.getFirstToken(file);
        list.push({ start: keyword.getStart(file), end: keyword.end, text: constant ? 'const' : 'let' });
        continue;
      }
      varAssignments(context, declarationList);
    }
    if (hoistedHere.length) {
      let at = fn.body.getStart(file) + 1;
      // A derived constructor declares after its `super(...)` call.
      const first = fn.body.statements[0];
      if (ts.isConstructorDeclaration(fn) && first && ts.isExpressionStatement(first) && ts.isCallExpression(first.expression)
          && first.expression.expression.kind === K.SuperKeyword) at = first.end;
      list.push({ start: at, end: at, text: ` ${hoistedHere.join(' ')}`, order: -1 });
    }
  }
  places.push({ file, symbols });
}

// `var` in module code: a `let` (a `const` when nothing assigns it again), which module code
// cannot tell apart from the `var` (the modules load at compile time from the code as written,
// see src/const-eval.mjs). A `var` declared more than once, or inside a top-level statement and
// used outside it, fails at conversion.
function moduleVars(context) {
  const { file, checker, fail, list } = context;
  const lists = [];
  (function visit(node) {
    if (isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)
        && !(ts.isVariableStatement(node.parent) && node.parent.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword))) lists.push(node);
    ts.forEachChild(node, visit);
  })(file);
  for (const declarationList of lists) {
    const names = declarationList.declarations.flatMap(declaration => bindingNames(declaration.name));
    let top = declarationList;
    while (!ts.isSourceFile(top.parent)) top = top.parent;
    const direct = ts.isVariableStatement(declarationList.parent) && declarationList.parent === top;
    let written = false;
    let again = false;
    for (const name of names) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol.declarations.length !== 1) {
        if (!direct || names.length !== 1 || !redeclaredModuleVar(symbol, file)) {
          fail(name, `a module-level var declared more than once is unsupported (${name.text})`);
        }
        written = true;
        again = symbol.declarations[0] !== name.parent;
      }
      (function visit(node) {
        if (ts.isIdentifier(node) && node !== name && node.text === name.text && checker.getSymbolAtLocation(node) === symbol) {
          if (!direct && !(node.pos >= top.pos && node.end <= top.end)) {
            fail(node, `a module-level var declared inside a top-level statement and used outside it is unsupported (${name.text})`);
          }
          if (isWrite(node)) written = true;
        }
        ts.forEachChild(node, visit);
      })(file);
    }
    // A later `var x = e` of the same module variable assigns it (`var x;` does nothing).
    if (again) {
      const [declaration] = declarationList.declarations;
      list.push({ start: declarationList.parent.getStart(file), end: declaration.name.getStart(file), text: '' });
      if (declaration.initializer) {
        if (declaration.type) list.push({ start: declaration.name.end, end: declaration.type.end, text: '' });
      } else list.push({ start: declaration.name.getStart(file), end: declaration.end, text: '' });
      continue;
    }
    const constant = direct && !written && declarationList.declarations.every(declaration => declaration.initializer);
    if (!constant && direct && declarationList.declarations.some(declaration => !ts.isIdentifier(declaration.name))) {
      moduleLetPatterns(context, declarationList.parent);
      continue;
    }
    const keyword = declarationList.getFirstToken(file);
    list.push({ start: keyword.getStart(file), end: keyword.end, text: constant ? 'const' : 'let' });
  }
  // A module-level `let` pattern (`let [a, b] = pair;`), which module state takes as names.
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let
        && statement.declarationList.declarations.some(declaration => !ts.isIdentifier(declaration.name))) {
      moduleLetPatterns(context, statement);
    }
  }
}

// Whether every declaration of a module `var` is a plain name in a top-level `var` statement of
// its own.
function redeclaredModuleVar(symbol, file) {
  return symbol.declarations.every(declaration => ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
    && declaration.parent.declarations.length === 1 && !(declaration.parent.flags & ts.NodeFlags.BlockScoped)
    && ts.isVariableStatement(declaration.parent.parent) && declaration.parent.parent.parent === file
    && !declaration.parent.parent.modifiers?.length);
}

// `let [a, b] = pair, c = 1;` in module code: `let a: A; let b: B; ([a, b] = pair); let c = 1;`,
// the pattern a destructuring assignment of top-level code (which runs at compile time).
function moduleLetPatterns(context, statement) {
  const { checker, text, list, file, fail } = context;
  if (statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
    fail(statement, 'exporting mutable module state (a live binding) is unsupported');
  }
  const parts = [];
  for (const declaration of statement.declarationList.declarations) {
    if (ts.isIdentifier(declaration.name)) {
      parts.push(`let ${text(declaration)};`);
      continue;
    }
    if (!declaration.initializer) fail(declaration, 'a destructuring declaration needs an initializer');
    for (const name of bindingNames(declaration.name)) {
      const type = checker.typeToString(checker.getTypeOfSymbol(checker.getSymbolAtLocation(name)), statement, ts.TypeFormatFlags.NoTruncation);
      parts.push(`let ${name.text}: ${type};`);
    }
    parts.push(`(${patternText(text, declaration.name)} = ${text(declaration.initializer)});`);
  }
  list.push({ start: statement.getStart(file), end: statement.end, text: parts.join(' ') });
}

// Whether a name is assigned or updated there (also as a destructuring target or loop head).
function isWrite(use) {
  let node = use;
  for (;;) {
    const parent = node.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isSpreadElement(parent)
        || ts.isSpreadAssignment(parent) || ts.isArrayLiteralExpression(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === node
        || ts.isShorthandPropertyAssignment(parent) && parent.name === node || ts.isObjectLiteralExpression(parent)
        || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === node
          && (ts.isArrayLiteralExpression(parent.parent) || ts.isPropertyAssignment(parent.parent))) {
      node = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === node) {
      return node === use || isDestructuring(parent);
    }
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return node === use;
    if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === node) return true;
    return false;
  }
}

function bindingNames(name) {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : bindingNames(element.name));
}

// Whether a `let` where the `var` is declared behaves the same: every use is inside the
// declaration's block (or loop) and after the declaration, and, when the declaration is inside a
// loop of the function, it has an initializer (a `let` starts each step as `undefined`) and no
// nested function uses it (a `let` gives each step its own binding).
function inPlaceLet(name, uses, fn) {
  const declarationList = ts.findAncestor(name, ts.isVariableDeclarationList);
  const declaration = ts.findAncestor(name, ts.isVariableDeclaration);
  const owner = declarationList.parent;
  const loopHead = ts.isForStatement(owner) || ts.isForInStatement(owner) || ts.isForOfStatement(owner);
  let scope;
  if (loopHead) scope = owner;
  else if (ts.isVariableStatement(owner) && ts.isBlock(owner.parent)) scope = owner.parent;
  else return false;
  let inLoop = loopHead;
  for (let node = owner.parent; node && node !== fn; node = node.parent) {
    if (ts.isIterationStatement(node, false)) inLoop = true;
  }
  if (inLoop && !declaration.initializer && !ts.isForInStatement(owner) && !ts.isForOfStatement(owner)) return false;
  const fits = (region, looped) => uses.every(use => use === name
    || use.pos >= region.pos && use.end <= region.end && use.pos >= declarationList.end && !(looped && enclosingFunction(use) !== fn));
  if (fits(scope, inLoop)) return 'here';
  // A for loop's `var` also read after the loop: declared just before it, in its block, when no
  // loop around that block repeats the declaration for a closure to tell apart.
  if (!ts.isForStatement(owner)) return false;
  let outer = owner;
  while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
  if (!ts.isBlock(outer.parent)) return false;
  let outerLoop = false;
  for (let node = outer.parent; node && node !== fn; node = node.parent) {
    if (ts.isIterationStatement(node, false)) outerLoop = true;
  }
  return fits(outer.parent, outerLoop) ? 'before' : false;
}

const enclosingFunction = node => ts.findAncestor(node.parent, isFunctionLike);

// Whether a nested function uses the variable before (in the source) its first assignment: it
// may read `undefined`, which TypeScript does not report.
function closureBefore(uses, names, fn) {
  const assigned = names.filter(name => {
    const declaration = ts.findAncestor(name, ts.isVariableDeclaration);
    const owner = declaration?.parent?.parent;
    return declaration?.initializer || owner && (ts.isForInStatement(owner) || ts.isForOfStatement(owner));
  }).map(name => name.pos);
  for (const use of uses) {
    let node = use;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    if (ts.isBinaryExpression(node.parent) && node.parent.left === node && ts.isAssignmentOperator(node.parent.operatorToken.kind)) {
      assigned.push(use.pos);
    }
  }
  const first = Math.min(...assigned);
  return uses.some(use => use.pos < first && !names.includes(use) && enclosingFunction(use) !== fn);
}

// Whether a `var` without an initializer whose type has no `undefined` is used by a closure, and
// every closure that uses it is made after an assignment to it (in a later statement of a block
// whose earlier statement assigns it, outside any closure), so no closure reads `undefined`.
function closureAssigned(checker, symbol, names, uses, fn) {
  if (names.some(name => ts.findAncestor(name, ts.isVariableDeclaration)?.initializer)) return false;
  const declared = checker.getTypeOfSymbol(symbol);
  if (admitsUndefined(declared)) return false;
  const closures = new Set();
  for (const use of uses) {
    if (enclosingFunction(use) === fn) continue;
    let closure = enclosingFunction(use);
    while (enclosingFunction(closure) !== fn) closure = enclosingFunction(closure);
    closures.add(closure);
  }
  if (!closures.size) return false;
  // The statements that assign it in `fn` itself.
  const assignments = uses.filter(use => enclosingFunction(use) === fn && !names.includes(use) && isWrite(use)).map(use => {
    let node = use;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const assignment = node.parent;
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== K.EqualsToken || assignment.left !== node) return undefined;
    return ts.isExpressionStatement(outermost(assignment).parent) ? outermost(assignment).parent : undefined;
  }).filter(Boolean);
  return [...closures].every(closure => assignments.some(statement => {
    const block = statement.parent;
    if (!(ts.isBlock(block) || ts.isSourceFile(block) || ts.isCaseClause(block) || ts.isDefaultClause(block))) return false;
    const index = block.statements.indexOf(statement);
    return block.statements.slice(index + 1).some(later => closure.pos >= later.pos && closure.end <= later.end);
  }));
}

// The declarations of a hoisted `var` list as assignments where they were.
function varAssignments(context, declarationList) {
  const { text, list, file } = context;
  const assignments = declarationList.declarations.filter(declaration => declaration.initializer)
    .map(declaration => ts.isIdentifier(declaration.name) ? `${text(declaration.name)} = ${text(declaration.initializer)}`
      : `(${patternText(text, declaration.name)} = ${text(declaration.initializer)})`);
  const owner = declarationList.parent;
  if (ts.isForStatement(owner)) {
    list.push({ start: declarationList.getStart(file), end: declarationList.end, text: assignments.join(', ') });
    return;
  }
  if (ts.isForInStatement(owner) || ts.isForOfStatement(owner)) {
    const [declaration] = declarationList.declarations;
    list.push({ start: declarationList.getStart(file), end: declarationList.end,
      text: ts.isIdentifier(declaration.name) ? text(declaration.name) : patternText(text, declaration.name) });
    return;
  }
  const statement = owner;
  list.push({ start: statement.getStart(file), end: statement.end,
    text: statementPlace(statement) ? assignments.map(item => `${item};`).join(' ')
      : `{ ${assignments.map(item => `${item};`).join(' ')} }` });
}

// A binding pattern as the assignment pattern of the same names.
function patternText(text, name) {
  if (ts.isIdentifier(name)) return text(name);
  if (ts.isArrayBindingPattern(name)) {
    return `[${name.elements.map(element => ts.isOmittedExpression(element) ? ''
      : `${element.dotDotDotToken ? '...' : ''}${patternText(text, element.name)}${element.initializer ? ` = ${text(element.initializer)}` : ''}`).join(', ')}]`;
  }
  return `{ ${name.elements.map(element => {
    if (element.dotDotDotToken) return `...${patternText(text, element.name)}`;
    const value = patternText(text, element.name) + (element.initializer ? ` = ${text(element.initializer)}` : '');
    return element.propertyName ? `${text(element.propertyName)}: ${value}` : value;
  }).join(', ')} }`;
}
