// Module code with load-time effects: `console.log`, the clock, `process.env`, `node:fs`, loops
// filling state, closures made by factories, errors thrown while loading. Compile-time evaluation
// (src/const-eval.mjs) cannot reproduce these, so such a program is lowered with its module code
// run by the compiled program instead: an `init()` function that runs the top-level code of every
// module once, in the order Node.js evaluates them, and assigns each module binding where its
// declaration stands. Every export runs it first (see docs/language/module-data.md).
import vm from 'node:vm';
import ts from 'typescript';

const K = ts.SyntaxKind;

/** The IR name of the function holding the load code (the emitter makes it run once). */
export const LOAD = '__tsr_load';
/** The IR function assigning the module binding `name` (the emitter provides it). */
export const loadSetter = name => '__tsr_set_' + name;

// The globals compile-time evaluation has: ECMAScript's own (and the encoders). Code naming any
// other global (`console`, `process`, `fetch`, `URL`, timers) does something compiled module data
// cannot; `Promise` needs the event loop, and `WebAssembly` is not there.
let ecmaNames;
function ecmaScript(name) {
  if (!ecmaNames) {
    ecmaNames = new Set(vm.runInNewContext('Object.getOwnPropertyNames(globalThis)'));
    for (const extra of ['TextEncoder', 'TextDecoder']) ecmaNames.add(extra);
    for (const missing of ['console', 'WebAssembly', 'Promise']) ecmaNames.delete(missing);
  }
  return ecmaNames.has(name);
}

// Whether `node` reads the clock or a random number: the values of compile time would differ.
function ambientCall(node, isGlobal) {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && isGlobal(node.expression)) {
    const owner = node.expression.text;
    return owner === 'Math' && node.name.text === 'random' || owner === 'Date' && node.name.text === 'now';
  }
  if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression)
      && node.expression.text === 'Date' && isGlobal(node.expression)) {
    return ts.isCallExpression(node) || !node.arguments?.length;
  }
  return false;
}

const isStatic = member => Boolean(member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword));
const declares = statement => Boolean(statement.modifiers?.some(modifier => modifier.kind === K.DeclareKeyword));

/** The top-level code of `module` that runs when it loads: statements, initializers and static members. */
export function loadCode(module) {
  const code = [];
  for (const statement of module.statements) {
    if (declares(statement) || ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement)
        || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
        || ts.isExportDeclaration(statement) || ts.isModuleDeclaration(statement) || ts.isEmptyStatement(statement)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.initializer && !ts.isArrowFunction(declaration.initializer)
            && !ts.isFunctionExpression(declaration.initializer)) code.push(declaration.initializer);
      }
    } else if (ts.isClassDeclaration(statement)) {
      for (const member of statement.members) {
        if (ts.isPropertyDeclaration(member) && isStatic(member) && member.initializer) code.push(member.initializer);
        else if (ts.isClassStaticBlockDeclaration(member)) code.push(member.body);
      }
    } else if (ts.isExportAssignment(statement)) code.push(statement.expression);
    else if (!ts.isEnumDeclaration(statement)) code.push(statement);
  }
  return code;
}

/**
 * The first place where code that runs while the modules load does something compile-time
 * evaluation cannot reproduce: uses a host API, reads the clock or a random number, starts
 * asynchronous work or throws. `effects`: src/load-effects.mjs.
 */
export function findLoadEffect({ modules, checker, effects, canonical }) {
  const isGlobal = identifier => {
    let symbol = checker.getSymbolAtLocation(identifier);
    if (ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier) {
      symbol = checker.getShorthandAssignmentValueSymbol(identifier.parent);
    }
    symbol = canonical(symbol);
    return Boolean(symbol?.declarations?.length) && symbol.declarations.every(declaration => {
      const file = declaration.getSourceFile();
      return !modules.has(file) && file.isDeclarationFile;
    });
  };
  const namesValue = node => {
    const parent = node.parent;
    return !(ts.isPropertyAccessExpression(parent) && parent.name === node
      || ts.isPropertyAssignment(parent) && parent.name === node
      || ts.isBindingElement(parent) && parent.propertyName === node
      || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)
      || ts.isQualifiedName(parent) || ts.isLabeledStatement(parent)
      || ts.isBreakOrContinueStatement(parent)
      || (ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent)
        || ts.isSetAccessorDeclaration(parent)) && parent.name === node);
  };
  let found;
  const visit = node => {
    if (found) return;
    if (ts.isIdentifier(node)) {
      if (node.parent && namesValue(node) && node.text !== 'undefined' && isGlobal(node) && !ecmaScript(node.text)) found = node;
    } else if (ambientCall(node, isGlobal) || ts.isThrowStatement(node) && ts.isSourceFile(node.parent)) found = node;
  };
  for (const module of modules.keys()) {
    for (const code of loadCode(module)) {
      const { asynchronous } = effects.reach(code, visit);
      if (asynchronous) found ??= asynchronous;
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Whether an initializer is made of literals alone (and constants made of them, `staticName`):
 * building it when first used cannot be told from building it as the module loads.
 */
export function literalInitializer(node, staticName) {
  if (!node) return true;
  const literal = value => literalInitializer(value, staticName);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) return literal(node.expression);
  if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node)
      || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword || node.kind === K.NullKeyword) return true;
  if (ts.isIdentifier(node)) return ['undefined', 'NaN', 'Infinity'].includes(node.text) || staticName(node);
  if (ts.isPrefixUnaryExpression(node)) {
    return [K.MinusToken, K.PlusToken, K.ExclamationToken, K.TildeToken].includes(node.operator) && literal(node.operand);
  }
  if (ts.isBinaryExpression(node)) {
    return !ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.InstanceOfKeyword
      && node.operatorToken.kind !== K.InKeyword && literal(node.left) && literal(node.right);
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => literal(span.expression));
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(element => !ts.isSpreadElement(element) && literal(element));
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(property => ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)
      && literal(property.initializer));
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Map', 'Set'].includes(node.expression.text)) {
    return (node.arguments ?? []).every(literal);
  }
  return false;
}

/**
 * The load code of a program lowered with `init()`: module bindings the load assigns, and the
 * statements of each module in the order Node.js runs them.
 */
export function createLoadPlan({ modules, order, imports, waiting, fail }) {
  // Bindings (module constants, state and static fields) the load assigns, by declaration.
  const deferred = new Map();
  // Node.js evaluates a module that does not import a module still awaiting while that one waits,
  // and the load runs them one after another: refused where the order would show.
  const awaits = new Set([...waiting].map(statement => statement.getSourceFile()));
  for (const [index, module] of order.entries()) {
    if (!awaits.has(module)) continue;
    const dependsOn = (from, seen = new Set()) => from === module
      || !seen.has(from) && seen.add(from) && imports(from).some(next => dependsOn(next, seen));
    const unrelated = order.slice(index + 1).find(later => loadCode(later).length && !dependsOn(later));
    if (unrelated) {
      fail(unrelated, 'this module does not import a module with a top-level await that is evaluated before it, so Node.js '
        + 'runs it while that one waits, which is unsupported in a program whose modules run in init()');
    }
  }
  return {
    deferred,
    /** `binding`'s value comes from the load. */
    defer(declaration, binding) {
      deferred.set(declaration, binding);
    },
    /**
     * The body of `__tsr_load`. `lower` holds the lowering's functions: `statement(node)` for a
     * top-level statement, `assign(declaration, binding)` for a binding's declaration and
     * `member(node)` for a static member.
     */
    body(lower) {
      const body = [];
      for (const module of order) {
        for (const statement of module.statements) {
          if (declares(statement) || ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement)
              || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
              || ts.isExportDeclaration(statement) || ts.isModuleDeclaration(statement) || ts.isEmptyStatement(statement)
              || ts.isEnumDeclaration(statement)) continue;
          const lowered = [];
          if (ts.isVariableStatement(statement)) {
            if (statement.declarationList.flags & ts.NodeFlags.Using) {
              fail(statement, 'a module-level using declaration in a program whose modules run in init() is unsupported');
            }
            for (const declaration of statement.declarationList.declarations) lowered.push(...lower.declaration(declaration));
          } else if (ts.isClassDeclaration(statement)) {
            for (const member of statement.members) {
              if (ts.isClassStaticBlockDeclaration(member) || isStatic(member) && ts.isPropertyDeclaration(member)) {
                lowered.push(...lower.member(statement, member));
              }
            }
          } else if (ts.isExportAssignment(statement)) {
            lowered.push(...lower.exportDefault(statement));
          } else lowered.push(...lower.statement(statement));
          body.push(...lowered);
          // Nothing runs after a top-level `throw`.
          if (lower.diverges(lowered)) return finish(body);
        }
      }
      return finish(body);
    },
  };
  function finish(body) {
    for (const module of modules.keys()) {
      if (!order.includes(module) && loadCode(module).length) {
        fail(module, 'module code of a module that only import() loads is unsupported in a program whose modules run in init()');
      }
    }
    return body;
  }
}
