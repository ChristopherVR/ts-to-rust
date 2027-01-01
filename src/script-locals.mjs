// Variables of a script, those only its top-level code uses, are written as locals of a block:
//
//   const names = load();                 function show(n: string) { ... }
//   function show(n: string) { ... }      const LIMIT = 3;
//   const LIMIT = 3;                      {
//   let count = 0;                          const names = load();
//   for (const n of names) {                let count = 0;
//     if (count++ < LIMIT) show(n);         for (const n of names) {
//   }                                         if (count++ < LIMIT) show(n);
//                                           }
//                                         }
//
// A module-level variable is a static in Rust, as any function may use it, and a static is read and
// changed through a lock. A local is a plain `let`, and takes every form a function's local does.
// Functions, constants and variables that something else uses stay where they are. What has no effect
// where it stands (a function, a constant of one value, a type) is written before the block.
import ts from 'typescript';
import { rebuild } from './binding-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { nodesNamed } from './node-index.mjs';

const K = ts.SyntaxKind;
const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const hasModifier = (node, kind) => Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(modifier => modifier.kind === kind));

// Whether evaluating an expression does nothing but make a function or one value.
function inert(node) {
  const value = strip(node);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return true;
  if (ts.isPrefixUnaryExpression(value) && value.operator === K.MinusToken) return ts.isNumericLiteral(value.operand) || ts.isBigIntLiteral(value.operand);
  return ts.isNumericLiteral(value) || ts.isStringLiteralLike(value) || ts.isBigIntLiteral(value) || value.kind === K.TrueKeyword || value.kind === K.FalseKeyword;
}

// Whether a statement can stand before the code around it.
function movable(statement, checker) {
  if (hasModifier(statement, K.ExportKeyword)) return false;
  if (ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
      || hasModifier(statement, K.DeclareKeyword)) return true;
  if (ts.isEnumDeclaration(statement)) return statement.members.every(member => checker.getConstantValue(member) !== undefined);
  if (ts.isClassDeclaration(statement)) {
    return !ts.getDecorators(statement)?.length && (statement.heritageClauses ?? []).every(clause => clause.token === K.ImplementsKeyword)
      && statement.members.every(member => !(member.name && ts.isComputedPropertyName(member.name)) && !ts.isClassStaticBlockDeclaration(member)
        && !(ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)
        && !(ts.isPropertyDeclaration(member) && hasModifier(member, K.StaticKeyword) && member.initializer && !inert(member.initializer)));
  }
  return ts.isVariableStatement(statement) && Boolean(statement.declarationList.flags & ts.NodeFlags.Const)
    && statement.declarationList.declarations.every(declaration => ts.isIdentifier(declaration.name) && declaration.initializer && inert(declaration.initializer));
}

const namesOf = name => ts.isIdentifier(name) ? [name]
  : name.elements.flatMap(element => ts.isBindingElement(element) ? namesOf(element.name) : []);

// The program with the variables of its entry that only top-level code uses in blocks, or undefined.
export function rewriteScriptLocals(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter(file => !file.isDeclarationFile);
  // (An object is collected once nothing names it: a variable of a block ends with the block.)
  if (sources.some(file => /\b(?:WeakRef|FinalizationRegistry)\b/u.test(file.text))) return undefined;
  const files = entry.externalModuleIndicator ? [entry] : sources;
  const statementOf = node => {
    while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
    return node;
  };
  // What each statement is: one of the block, one written before it, or one that stays (and ends it).
  const roles = new Map(), variables = new Map();
  for (const statement of entry.statements) {
    if (movable(statement, checker)) {
      roles.set(statement, 'before');
      continue;
    }
    const isDeclaration = ts.isVariableStatement(statement);
    const flags = isDeclaration ? statement.declarationList.flags & ts.NodeFlags.BlockScoped : 0;
    const isLocal = isDeclaration && !statement.modifiers?.length && (flags === ts.NodeFlags.Const || flags === ts.NodeFlags.Let);
    const runs = ts.isExpressionStatement(statement) && !ts.isStringLiteral(statement.expression) || ts.isIfStatement(statement)
      || ts.isIterationStatement(statement, false) || ts.isSwitchStatement(statement) || ts.isTryStatement(statement)
      || ts.isThrowStatement(statement) || ts.isBlock(statement) || ts.isLabeledStatement(statement);
    roles.set(statement, isLocal || runs ? 'block' : 'stays');
    if (!isLocal) continue;
    const uses = [];
    for (const { name } of statement.declarationList.declarations) {
      for (const own of namesOf(name)) {
        const symbol = checker.getSymbolAtLocation(own);
        for (const file of files) {
          for (const use of nodesNamed(file, [own.text])) {
            const named = ts.isShorthandPropertyAssignment(use.parent) ? checker.getShorthandAssignmentValueSymbol(use.parent)
              : ts.isExportSpecifier(use.parent) ? checker.getExportSpecifierLocalTargetSymbol(use.parent) : checker.getSymbolAtLocation(use);
            if (named === symbol) uses.push(file === entry ? statementOf(use) : undefined);
          }
        }
      }
    }
    variables.set(statement, uses);
  }
  if (![...roles].some(([statement, role]) => role === 'block' && !variables.has(statement))) return undefined;
  let groups;
  for (let changed = true; changed;) {
    changed = false;
    groups = new Map();
    let group = 0;
    for (const statement of entry.statements) {
      if (roles.get(statement) === 'stays') group++;
      else if (roles.get(statement) === 'block') groups.set(statement, group);
    }
    for (const [statement, uses] of variables) {
      if (roles.get(statement) === 'block' && uses.some(use => groups.get(use) !== groups.get(statement))) {
        roles.set(statement, 'stays');
        changed = true;
      }
    }
  }
  const edits = [];
  for (const group of new Set(groups.values())) {
    const inside = [...groups].filter(([, number]) => number === group).map(([statement]) => statement);
    if (!inside.some(statement => variables.has(statement))) continue;
    const [first] = inside, last = inside.at(-1);
    const start = first.getStart(entry);
    for (const statement of entry.statements) {
      if (roles.get(statement) !== 'before' || statement.pos < first.pos || statement.pos > last.pos) continue;
      const from = statement.getFullStart();
      edits.push({ start, end: start, text: '', parts: [{ text: entry.text.slice(from, statement.end), origin: from, verbatim: true }, { text: '\n', origin: from }] });
      edits.push({ start: from, end: statement.end, text: '' });
    }
    edits.push({ start, end: start, order: 1, text: '{\n' }, { start: last.end, end: last.end, text: '\n}' });
  }
  if (!edits.length) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  if (!evaluated.has(entry.fileName)) evaluated.set(entry.fileName, entry.text);
  const next = rebuild(program, host, new Map([[entry, edits]]), evaluated);
  const errors = errorsOf(next, [entry]);
  if (errors.length && process.env.TS_TO_RUST_TRACE_GAPS) console.error(`script locals: ${ts.flattenDiagnosticMessageText(errors[0].messageText, ' ')}`);
  return errors.length ? undefined : next;
}
