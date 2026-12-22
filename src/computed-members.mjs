// Computed member names and computed member access of the program's classes, written with the
// names they stand for:
//
//   - `[KEY]: string` or `['run']() {}`, where the expression is a literal, a `const` or an enum
//     member of one string, becomes `key: string` / `run() {}`;
//   - `object[KEY]` of such a key becomes `object.key`;
//   - `this[k]`, where `k` is one of several names (`'x' | 'y'`), becomes
//     `k === 'x' ? this.x : this.y` for reads and calls, and an `if` chain for an assignment or
//     update that is a statement. The object and the key must be names (or property chains of
//     `readonly` properties), so reading them again changes nothing.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;

export function rewriteComputedMembers(program, entry, host, errorsOf) {
  if (!program.getSourceFiles().some(file => !file.isDeclarationFile && /\bclass\b/u.test(file.text) && /\]/u.test(file.text))) {
    return undefined;
  }
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  for (const file of files) {
    const list = collect(file, checker, files);
    if (list.length) edits.set(file, list);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

const usable = name => ts.isIdentifierText(name, ts.ScriptTarget.Latest) && !['constructor', '__proto__', 'prototype'].includes(name);

// An expression evaluating it has no effects and gives the same value: a literal, a `const` or
// `let` or parameter name, `this`, or a `readonly` property of one (an enum member included).
function steady(node, checker) {
  node = ts.skipParentheses(node);
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === K.ThisKeyword || ts.isIdentifier(node)) return true;
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  // A field or enum member (not a getter): reading it has no effects. Where the access is
  // written out per name, its literal type fixes the value.
  const symbol = checker.getSymbolAtLocation(node.name);
  return Boolean(symbol) && !(symbol.flags & ts.SymbolFlags.Accessor) && steady(node.expression, checker);
}

// The names `node`'s type can be, when it is a finite set of strings.
function names(node, checker) {
  const type = checker.getTypeAtLocation(node);
  const parts = type.isUnion() ? type.types : [type];
  if (!parts.every(part => part.flags & ts.TypeFlags.StringLiteral)) return undefined;
  return parts.map(part => part.value);
}

// A class the program declares, as the type of an instance.
function compiledClass(node, checker, files) {
  if (ts.isIdentifier(node)) {
    let named = checker.getSymbolAtLocation(node);
    if (named?.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
    const declaration = named?.valueDeclaration;
    if (declaration && ts.isClassDeclaration(declaration)) return files.includes(declaration.getSourceFile());
  }
  let type = checker.getNonNullableType(checker.getTypeAtLocation(node));
  if (type.flags & ts.TypeFlags.TypeParameter) type = checker.getBaseConstraintOfType(type) ?? type;
  const declaration = type.symbol && type.symbol.flags & ts.SymbolFlags.Class ? type.symbol.valueDeclaration : undefined;
  return Boolean(declaration && files.includes(declaration.getSourceFile()) && !type.getConstructSignatures().length
    && !checker.getIndexInfosOfType(type).length);
}

function collect(file, checker, files) {
  const edits = [];
  const replace = (node, text) => edits.push({ start: node.getStart(file), end: node.end, text });
  const visit = node => {
    if (ts.isComputedPropertyName(node) && ts.isClassElement(node.parent) && ts.isClassLike(node.parent.parent)) {
      const expression = ts.skipParentheses(node.expression);
      const found = steady(expression, checker) && expression.kind !== K.ThisKeyword ? names(expression, checker) : undefined;
      if (found?.length === 1 && usable(found[0])) replace(node, found[0]);
    }
    if (ts.isElementAccessExpression(node) && !node.questionDotToken && node.expression.kind !== K.SuperKeyword
        && rewriteAccess(node)) return;
    ts.forEachChild(node, visit);
  };
  const rewriteAccess = node => {
    const key = ts.skipParentheses(node.argumentExpression);
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return false;
    if (!steady(key, checker) || !compiledClass(node.expression, checker, files)) return false;
    const found = names(key, checker);
    if (!found?.length || found.length > 16 || !found.every(usable)) return false;
    const object = node.expression.getText(file);
    if (found.length === 1) {
      replace(node, `${object}.${found[0]}`);
      return true;
    }
    if (!steady(node.expression, checker)) return false;
    const keyText = key.getText(file);
    const choose = make => found.slice(0, -1).reduceRight((rest, name) =>
      `(${keyText} === ${JSON.stringify(name)} ? ${make(`${object}.${name}`)} : ${rest})`, make(`${object}.${found.at(-1)}`));
    const parent = node.parent;
    // `this[k] = v;`, `this[k] += v;` and `this[k]++;`: the access written out for each name.
    const assignment = ts.isBinaryExpression(parent) && parent.left === node
      && parent.operatorToken.kind >= K.FirstAssignment && parent.operatorToken.kind <= K.LastAssignment;
    const update = (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken);
    if (assignment || update) {
      const statement = parent.parent;
      if (!ts.isExpressionStatement(statement) || nested(assignment ? parent.right : undefined)) return false;
      const start = statement.getStart(file);
      const text = make => found.slice(0, -1).map(name => `if (${keyText} === ${JSON.stringify(name)}) { ${make(`${object}.${name}`)}; }\nelse `).join('')
        + `{ ${make(`${object}.${found.at(-1)}`)}; }`;
      const written = assignment ? access => `${access} ${parent.operatorToken.getText(file)} ${parent.right.getText(file)}`
        : ts.isPrefixUnaryExpression(parent) ? access => `${ts.tokenToString(parent.operator)}${access}`
          : access => `${access}${ts.tokenToString(parent.operator)}`;
      edits.push({ start, end: statement.end, text: `{ ${text(written)} }` });
      return true;
    }
    if (ts.isDeleteExpression(parent)) return false;
    if (ts.isCallExpression(parent) && parent.expression === node) {
      if (parent.questionDotToken || parent.typeArguments || nested(...parent.arguments)) return false;
      const args = parent.arguments.map(argument => argument.getText(file)).join(', ');
      replace(parent, choose(access => `${access}(${args})`));
      return true;
    }
    replace(node, choose(access => access));
    return true;
  };
  // Operands written out once per name must not themselves be rewritten, or make functions.
  const nested = (...operands) => operands.some(operand => operand && (function found(node) {
    return ts.isElementAccessExpression(node) || ts.isFunctionLike(node) || ts.isClassLike(node)
      || Boolean(ts.forEachChild(node, found));
  })(operand));
  visit(file);
  return edits;
}
