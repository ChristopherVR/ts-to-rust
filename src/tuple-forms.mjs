// Forms of tuple and loop code the lowering takes written another way:
//
// - A compound assignment or `++`/`--` of an element of a tuple held as an array of a union
//   (`e[1] += 2`, `e[0]++`) as the assignment it is (`e[1] = e[1] + 2`), where the value is not
//   used and reading `e` again gives the same array.
// - `for (let [a, b] of pairs)` as `for (const item of pairs) { let [a, b] = item; ... }`: each
//   turn has bindings of its own either way.
// - A tuple with a rest element spread into parameters before a rest parameter
//   (`emit(...entry)` for `emit(level, message, ...tags)`) as the elements and the rest
//   (`emit(entry[0], entry[1], ...entry.slice(2))`), nothing running between the reads.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;
const COMPOUND = new Map([
  [K.PlusEqualsToken, '+'], [K.MinusEqualsToken, '-'], [K.AsteriskEqualsToken, '*'], [K.SlashEqualsToken, '/'],
  [K.PercentEqualsToken, '%'], [K.AsteriskAsteriskEqualsToken, '**'], [K.AmpersandEqualsToken, '&'],
  [K.BarEqualsToken, '|'], [K.CaretEqualsToken, '^'], [K.LessThanLessThanEqualsToken, '<<'],
  [K.GreaterThanGreaterThanEqualsToken, '>>'], [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>'],
]);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

export function rewriteTupleForms(program, entry, host, errorsOf) {
  const sources = program.getSourceFiles().filter(file => !file.isDeclarationFile);
  if (!sources.some(file => /\+\+|--|[-+*/%&|^>]=|\bfor\b[^)]*\blet\s*[[{]|\.\.\./u.test(file.text))) return undefined;
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  let count = 0;
  for (const file of files) {
    const list = [];
    const fresh = () => {
      let name;
      do name = `__tsrItem${count++}`; while (file.identifiers?.has(name));
      return name;
    };
    const overlaps = (start, end) => list.some(edit => edit.start < end && start < edit.end);
    const replace = (node, text) => {
      const start = node.getStart(file);
      if (overlaps(start, node.end)) return;
      list.push({ start, end: node.end, text });
    };
    (function visit(node) {
      const written = compoundOfElement(checker, file, node);
      if (written) replace(node, written);
      if (ts.isForOfStatement(node)) letLoop(file, node, fresh, list, overlaps);
      if (ts.isCallExpression(node)) spreadBeforeRest(checker, file, node, replace);
      ts.forEachChild(node, visit);
    })(file);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

// An expression whose second evaluation, right after the first, gives the same value and does
// nothing else: a name, a literal, or a data property or element of one by such a key.
function again(checker, node) {
  node = strip(node);
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isNumericLiteral(node)
      || ts.isStringLiteralLike(node)) return true;
  if (ts.isPropertyAccessExpression(node)) {
    const symbol = checker.getSymbolAtLocation(node.name);
    return !symbol?.declarations?.some(ts.isAccessor) && again(checker, node.expression);
  }
  if (ts.isElementAccessExpression(node)) {
    return again(checker, node.expression) && again(checker, node.argumentExpression);
  }
  return false;
}

// Whether a tuple has elements of different types, or ones it may lack: its compound
// assignments need the type of the position.
function unionHeld(checker, type) {
  if (type.isUnion()) return type.types.every(part => checker.isTupleType(part));
  if (!checker.isTupleType(type)) return false;
  if (type.target.elementFlags.some(flag => !(flag & ts.ElementFlags.Required))) return true;
  return new Set(checker.getTypeArguments(type).map(item => checker.typeToString(
    checker.getNonNullableType(checker.getBaseTypeOfLiteralType(item))))).size > 1;
}

function compoundOfElement(checker, file, node) {
  let target;
  let operator;
  let value;
  if (ts.isBinaryExpression(node) && COMPOUND.has(node.operatorToken.kind)) {
    target = node.left;
    operator = COMPOUND.get(node.operatorToken.kind);
    value = `(${node.right.getText(file)})`;
  } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) {
    target = node.operand;
    operator = node.operator === K.PlusPlusToken ? '+' : '-';
    value = '1';
  } else return undefined;
  // Only where the value of the expression is not used.
  let use = node;
  while (ts.isParenthesizedExpression(use.parent)) use = use.parent;
  if (!(ts.isExpressionStatement(use.parent) || ts.isForStatement(use.parent) && use.parent.incrementor === use)) return undefined;
  const element = strip(target);
  if (!ts.isElementAccessExpression(element) || element.questionDotToken || !ts.isNumericLiteral(strip(element.argumentExpression))) {
    return undefined;
  }
  const type = checker.getNonNullableType(checker.getTypeAtLocation(element.expression));
  if (!unionHeld(checker, type) || !again(checker, element.expression)) return undefined;
  // (`++` is of numbers: a string would be converted, not joined.)
  if (value === '1' && !ts.isBinaryExpression(node)
      && !(checker.getTypeAtLocation(element).flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike))) return undefined;
  if (value === '1' && checker.getTypeAtLocation(element).flags & ts.TypeFlags.BigIntLike) value = '1n';
  const text = target.getText(file);
  return `${text} = ${text} ${operator} ${value}`;
}

function letLoop(file, loop, fresh, list, overlaps) {
  const head = loop.initializer;
  if (!ts.isVariableDeclarationList(head) || !(head.flags & ts.NodeFlags.Let) || head.declarations.length !== 1) return;
  const [declaration] = head.declarations;
  if (ts.isIdentifier(declaration.name)) return;
  const name = fresh();
  const start = head.getStart(file);
  const bodyStart = loop.statement.getStart(file);
  if (overlaps(start, head.end) || overlaps(bodyStart, loop.statement.end)) return;
  const bound = `let ${declaration.name.getText(file)}${declaration.type ? `: ${declaration.type.getText(file)}` : ''} = ${name};`;
  list.push({ start, end: head.end, text: `const ${name}` });
  list.push({ start: bodyStart, end: bodyStart, text: `{ ${bound} `, order: -1 });
  list.push({ start: loop.statement.end, end: loop.statement.end, text: ' }', order: 1 });
}

function spreadBeforeRest(checker, file, call, replace) {
  const spread = call.arguments.at(-1);
  if (!spread || !ts.isSpreadElement(spread) || call.arguments.filter(ts.isSpreadElement).length !== 1) return;
  const declaration = checker.getResolvedSignature(call)?.getDeclaration();
  if (!declaration?.parameters || declaration.getSourceFile().isDeclarationFile) return;
  const parameters = declaration.parameters.filter(parameter => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));
  if (!parameters.at(-1)?.dotDotDotToken) return;
  const before = call.arguments.length - 1;
  const fixed = parameters.length - 1;
  if (before >= fixed) return;
  const source = strip(spread.expression);
  const type = checker.getNonNullableType(checker.getTypeAtLocation(source));
  if (!checker.isTupleType(type) || !again(checker, source)) return;
  const taken = fixed - before;
  // The positions the fixed parameters take are there in every value.
  if (type.target.minLength < taken) return;
  // A function reading `arguments` would see the same number of them either way.
  const text = spread.expression.getText(file);
  const parts = Array.from({ length: taken }, (_, index) => `${text}[${index}]`);
  if (type.target.hasRestElement || type.target.fixedLength > taken) {
    const rest = sliced(checker, type, taken, spread);
    if (rest === undefined) return;
    parts.push(`...${text}.slice(${taken})${rest}`);
  }
  replace(spread, parts.join(', '));
}

// `.slice` of a tuple has elements of any of its types: the positions from `from` on are told
// apart from the others by a cast of each, as TypeScript types them in the spread.
function sliced(checker, type, from, node) {
  const elements = checker.getTypeArguments(type);
  const text = item => checker.typeToString(checker.getBaseTypeOfLiteralType(item), node, ts.TypeFormatFlags.NoTruncation);
  const all = new Set(elements.map(text));
  const kept = new Set(elements.slice(from).map(text));
  if (kept.size === all.size) return '';
  if (kept.size !== 1) return undefined;
  const [only] = kept;
  return `.map(__tsrElement => __tsrElement as ${only})`;
}
