// Narrowing that other code can invalidate. TypeScript keeps the narrowing of a field (or of a
// variable a closure assigns) across a call, but the call may assign it again:
// `p.next = q; p.clear(); p.next === undefined` is `true` in JavaScript although TypeScript types
// `p.next` there as `Node`. Where a program observes such a value (compares it, tests it for
// truthiness or with `typeof`, falls back from it with `??` or `?.`, or passes it where its whole
// declared type is expected), the lowering takes its declared type, so it reads what is stored.
// A use that needs the narrowed type still trusts the narrowing.
import ts from 'typescript';

const K = ts.SyntaxKind;

const EQUALITY = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken,
  K.EqualsEqualsToken, K.ExclamationEqualsToken]);
const LOGICAL = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
const EMPTY = ts.TypeFlags.Undefined | ts.TypeFlags.Null;
const PRIMITIVE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike
  | ts.TypeFlags.BigIntLike | ts.TypeFlags.ESSymbolLike | EMPTY;
// A declared type the lowering represents another way: narrowing it converts the value.
const OPAQUE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.Void;

// An ArrayBuffer, a typed array or a DataView, which `instanceof` tells apart.
const BUFFERS = /^(?:Shared)?ArrayBuffer$|^DataView$|^(?:Big)?(?:Int|Uint|Float)\d+(?:Clamped)?Array$/u;
const buffers = declared => declared?.isUnion() && declared.types.some(part => BUFFERS.test(part.symbol?.name))
  && declared.types.every(part => part.flags & PRIMITIVE || BUFFERS.test(part.symbol?.name)
    && part.symbol.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile));

const skipUp = node => {
  while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};

// Whether `??`, `||` or `&&` as a value can give the declared value of its left operand: its
// other operand has a type the result can hold beside the left one's.
function fallsBack(checker, binary, declared) {
  if (!declared) return true;
  const present = checker.getNonNullableType(declared);
  return Boolean(checker.isTypeAssignableTo?.(checker.getTypeAtLocation(binary.right), present));
}

// Whether the program observes the value of `node` as it is, rather than as a narrowed type.
function observed(checker, node, declared) {
  const use = skipUp(node);
  const parent = use.parent;
  if (!parent) return false;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    if (EQUALITY.has(operator)) return true;
    if (operator === K.InstanceOfKeyword) return parent.left === use && buffers(declared);
    // A condition tests each operand; a value keeps one of them.
    if (LOGICAL.has(operator)) return observed(checker, parent) || parent.left === use && fallsBack(checker, parent, declared);
    return false;
  }
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === K.ExclamationToken;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return parent.expression === use;
  if (ts.isForStatement(parent)) return parent.condition === use;
  if (ts.isConditionalExpression(parent)) return parent.condition === use || observed(checker, parent, declared);
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent))
      && parent.expression === use) return Boolean(parent.questionDotToken);
  if (ts.isCallExpression(parent) && parent.arguments[0] === use && buffers(declared)
      && ['Object.prototype.toString.call', 'ArrayBuffer.isView'].includes(parent.expression.getText())) return true;
  return ts.isTemplateSpan(parent) && !ts.isTaggedTemplateExpression(parent.parent.parent)
    || ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
      && ['String', 'Boolean'].includes(parent.expression.text) && parent.arguments[0] === use;
}

// Whether a place of the contextual type takes every value of `declared` (`return p.next` from a
// function returning `Node | undefined`).
function takesDeclared(checker, node, declared) {
  if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) return false;
  const contextual = checker.getContextualType(node);
  if (!contextual || contextual.flags & OPAQUE) return false;
  const parts = contextual.isUnion() ? contextual.types : [contextual];
  if (parts.some(part => part.flags & OPAQUE)) return false;
  return Boolean(checker.isTypeAssignableTo?.(declared, contextual));
}

// The assignments of the program that a narrowing cannot see: properties assigned anywhere
// (other than on `this` in a constructor), and variables assigned by another function than the
// one declaring them.
function assignments(checker, files) {
  const properties = new Set();
  const variables = new Set();
  const functionOf = node => ts.findAncestor(node.parent, ts.isFunctionLike);
  const target = node => {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
        || ts.isSatisfiesExpression(node)) node = node.expression;
    if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration;
      if (declaration && functionOf(node) !== functionOf(declaration)) variables.add(declaration);
    } else if (ts.isPropertyAccessExpression(node)) {
      const inConstructor = node.expression.kind === K.ThisKeyword && ts.isConstructorDeclaration(functionOf(node) ?? node);
      if (!inConstructor) {
        for (const declaration of checker.getSymbolAtLocation(node.name)?.declarations ?? []) properties.add(declaration);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) target(element.expression);
        else if (ts.isBinaryExpression(element) && element.operatorToken.kind === K.EqualsToken) target(element.left);
        else if (!ts.isOmittedExpression(element)) target(element);
      }
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isShorthandPropertyAssignment(property)) target(property.name);
        else if (ts.isPropertyAssignment(property)) {
          const value = property.initializer;
          target(ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken ? value.left : value);
        } else if (ts.isSpreadAssignment(property)) target(property.expression);
      }
    }
  };
  for (const file of files) (function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment
        && node.operatorToken.kind <= K.LastAssignment) target(node.left);
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) target(node.operand);
    else if (ts.isDeleteExpression(node)) target(node.expression);
    else if ((ts.isForOfStatement(node) || ts.isForInStatement(node))
        && !ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
    ts.forEachChild(node, visit);
  })(file);
  return { properties, variables };
}

// The type the lowering takes for `node` when its narrowing may be stale and its value is
// observed: the declared type of the field or variable. Undefined keeps the checker's type.
export function staleNarrowing(checker, program) {
  let written;
  return node => {
    const property = ts.isPropertyAccessExpression(node);
    if (!property && !ts.isIdentifier(node) || !node.parent || node.pos < 0) return undefined;
    const name = property ? node.name : node;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || !(symbol.flags & (property ? ts.SymbolFlags.Property : ts.SymbolFlags.Variable))) return undefined;
    if (!property && (symbol.valueDeclaration === node.parent && node.parent.name === node)) return undefined;
    written ??= assignments(checker, program.getSourceFiles().filter(file => !file.isDeclarationFile));
    if (property ? !symbol.declarations?.some(declaration => written.properties.has(declaration))
      : !written.variables.has(symbol.valueDeclaration)) return undefined;
    const declared = checker.getTypeOfSymbol(symbol);
    if (!declared.isUnion() || declared.flags & OPAQUE || declared.types.some(part => part.flags & OPAQUE)) return undefined;
    // Only unions whose members are told apart at run time: ones that may be empty, and unions
    // of primitives, ArrayBuffers and views. Another union of objects stays as TypeScript narrows it.
    if (!declared.types.some(part => part.flags & EMPTY) && !buffers(declared) && !declared.types.every(part => part.flags & PRIMITIVE)) return undefined;
    return observed(checker, node, declared) || takesDeclared(checker, node, declared) ? declared : undefined;
  };
}
