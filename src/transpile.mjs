import { dirname } from 'node:path';
import ts from 'typescript';

const K = ts.SyntaxKind;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED = new Set(('_ as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn abstract become box do final gen macro override priv try typeof unsized virtual yield').split(' '));
const arithmetic = new Map([[K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%']]);
const comparison = new Map([[K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>=']]);
const assignment = new Map([[K.EqualsToken, '='], [K.PlusEqualsToken, '+='], [K.MinusEqualsToken, '-='],
  [K.AsteriskEqualsToken, '*='], [K.SlashEqualsToken, '/='], [K.PercentEqualsToken, '%=']]);
const strictEquality = new Map([[K.EqualsEqualsEqualsToken, '=='], [K.ExclamationEqualsEqualsToken, '!=']]);
const logical = new Map([[K.AmpersandAmpersandToken, '&&'], [K.BarBarToken, '||']]);
const mathMethods = new Set(['floor', 'ceil', 'abs', 'sqrt', 'trunc']);

function fail(node, message) {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  throw new Error(`${source.fileName}:${line + 1}:${character + 1}: ${message}`);
}

function nameOf(node) {
  if (!node || !ts.isIdentifier(node)) fail(node?.parent ?? node, 'expected a named scalar binding');
  if (!NAME.test(node.text) || RESERVED.has(node.text)) fail(node, 'identifier cannot be emitted as Rust: ' + node.text);
  return node.text;
}

function numeric(text, node) {
  const value = Number(text.replaceAll('_', ''));
  if (!Number.isFinite(value)) fail(node, 'numeric literal is not finite or cannot be represented');
  return value.toString() + '_f64';
}

function scalarAnnotation(node, owner) {
  if (node?.kind === K.NumberKeyword) return 'f64';
  if (node?.kind === K.BooleanKeyword) return 'bool';
  fail(node ?? owner, 'expected an explicit number or boolean type');
}

function ensureModifiers(node, allowed) {
  if (node.modifiers?.some(modifier => !allowed.includes(modifier.kind))) {
    fail(node, 'unsupported modifier');
  }
  return node.modifiers?.some(modifier => modifier.kind === K.ExportKeyword) ?? false;
}

function declarations(list) {
  if ((list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) fail(list, 'only const declarations are supported');
  return list.declarations;
}

function leafLiteral(node) {
  if (ts.isNumericLiteral(node)) return { type: 'f64', value: numeric(node.getText(), node) };
  if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return { type: 'bool', value: node.getText() };
  if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && ts.isNumericLiteral(node.operand)) {
    return { type: 'f64', value: '-' + numeric(node.operand.getText(), node.operand) };
  }
  fail(node, 'module constants must be scalar literals');
}

function checkedLiteral(declaration) {
  nameOf(declaration.name);
  if (!declaration.initializer) fail(declaration, 'const must have an initializer');
  const literal = leafLiteral(declaration.initializer);
  if (declaration.type && scalarAnnotation(declaration.type, declaration) !== literal.type) {
    fail(declaration, 'constant annotation does not match the scalar literal');
  }
  return literal;
}

function checkConstantModule(source) {
  // Importing a TypeScript module runs its top-level code. Only allow modules
  // whose entire runtime body is literal const declarations before inlining one.
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) fail(statement, 'imported module must contain only scalar literal constants');
    ensureModifiers(statement, [K.ExportKeyword]);
    for (const declaration of declarations(statement.declarationList)) checkedLiteral(declaration);
  }
}

function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

export function transpileFile(input, project) {
  const defaults = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  let configured = {};
  if (project) {
    const config = ts.readConfigFile(project, ts.sys.readFile);
    if (config.error) throw new Error(formatDiagnostic(config.error));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(project), {}, project);
    if (parsed.errors.length) throw new Error(parsed.errors.map(formatDiagnostic).join('\n'));
    configured = parsed.options;
  }
  // Never load project plugins or emit JavaScript. Ignore unrelated program roots.
  const program = ts.createProgram([input], {
    ...defaults, ...configured,
    types: [], strict: true, strictNullChecks: true, noImplicitAny: true,
    noCheck: false, noImplicitReturns: true, noUnusedLocals: false, noUnusedParameters: false,
    allowJs: false, noEmit: true,
  });
  const source = program.getSourceFile(input);
  if (!source) throw new Error('Input TypeScript file could not be loaded: ' + input);
  const diagnostics = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
  if (diagnostics.length) throw new Error(diagnostics.map(formatDiagnostic).join('\n'));

  const checker = program.getTypeChecker();
  const symbols = new Map();
  const funcs = new Map();
  const constants = new Map();

  function bind(node, value, map = symbols) {
    const symbol = checker.getSymbolAtLocation(node);
    const name = nameOf(node);
    if (!symbol || map.has(symbol)) fail(node, 'duplicate or unresolved binding: ' + name);
    // Separate lexical symbols can have identical spellings; reject shadowing
    // before Rust resolves a reference differently from TypeScript.
    const all = new Set([...symbols.values(), ...funcs.values(), ...map.values()]);
    if ([...all].some(candidate => candidate.name === name)) fail(node, 'shadowed binding: ' + name);
    const binding = { name, ...value };
    map.set(symbol, binding);
    return binding;
  }

  function bindImport(node) {
    const path = node.moduleSpecifier;
    if (!ts.isStringLiteral(path) || !path.text.startsWith('.')
        || !/^\.\.?\/[A-Za-z0-9_.\/-]+$/u.test(path.text)
        || node.attributes
        || node.importClause?.isTypeOnly !== false
        || node.importClause.name
        || !node.importClause.namedBindings
        || !ts.isNamedImports(node.importClause.namedBindings)
        || node.importClause.namedBindings.elements.length === 0) {
      fail(node, 'only named relative imports of scalar literal constants are supported');
    }
    for (const alias of node.importClause.namedBindings.elements) {
      const symbol = checker.getSymbolAtLocation(alias.name);
      const actual = symbol && checker.getAliasedSymbol(symbol);
      const declaration = actual?.valueDeclaration;
      if (alias.isTypeOnly || !declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) {
        fail(alias, 'import must resolve to an exported scalar literal constant');
      }
      const imported = declaration.getSourceFile();
      if (imported === source || imported.isDeclarationFile || !imported.fileName.endsWith('.ts')
          || !ts.isExternalModule(imported)) {
        fail(alias, 'import must resolve to a different TypeScript source module');
      }
      checkConstantModule(imported);
      const literal = checkedLiteral(declaration);
      bind(alias.name, { ...literal, expression: '(' + literal.value + ')' });
    }
  }

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      bindImport(statement);
    } else if (ts.isVariableStatement(statement)) {
      const exported = ensureModifiers(statement, [K.ExportKeyword]);
      for (const declaration of declarations(statement.declarationList)) {
        const literal = checkedLiteral(declaration);
        const binding = bind(declaration.name, literal);
        constants.set(declaration, { ...binding, exported });
      }
    } else if (ts.isFunctionDeclaration(statement)) {
      const exported = ensureModifiers(statement, [K.ExportKeyword]);
      if (!statement.name || !statement.body || statement.typeParameters || statement.asteriskToken) {
        fail(statement, 'expected a named, non-generic function implementation');
      }
      const params = statement.parameters.map(parameter => {
        if (parameter.modifiers?.length || parameter.dotDotDotToken || parameter.initializer
            || parameter.questionToken || !ts.isIdentifier(parameter.name) || parameter.name.text === 'this') {
          fail(parameter, 'only required named scalar parameters are supported');
        }
        return scalarAnnotation(parameter.type, parameter);
      });
      bind(statement.name, { exported, params, result: scalarAnnotation(statement.type, statement) }, funcs);
    } else {
      fail(statement, 'unsupported top-level syntax: ' + K[statement.kind]);
    }
  }

  function expression(node, locals) {
    function pair(left, right, type, operator, result = type) {
      if (left.type !== type || right.type !== type) fail(node, 'unsupported operand types for ' + operator);
      return { type: result, rust: '(' + left.rust + ' ' + operator + ' ' + right.rust + ')' };
    }
    if (ts.isNumericLiteral(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) {
      const literal = leafLiteral(node);
      return { type: literal.type, rust: literal.value };
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const binding = locals.get(symbol) ?? symbols.get(symbol);
      if (!binding) fail(node, 'only initialized scalar bindings may appear here');
      return { type: binding.type, rust: binding.expression ?? binding.name };
    }
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, locals);
    if (ts.isPrefixUnaryExpression(node)) {
      const arg = expression(node.operand, locals);
      if (node.operator === K.MinusToken && arg.type === 'f64') return { type: arg.type, rust: '(-' + arg.rust + ')' };
      if (node.operator === K.ExclamationToken && arg.type === 'bool') return { type: arg.type, rust: '(!' + arg.rust + ')' };
      fail(node, 'unsupported unary operator or coercion');
    }
    if (ts.isBinaryExpression(node)) {
      const left = expression(node.left, locals);
      const right = expression(node.right, locals);
      const operator = node.operatorToken.kind;
      if (arithmetic.has(operator)) return pair(left, right, 'f64', arithmetic.get(operator));
      if (comparison.has(operator)) return pair(left, right, 'f64', comparison.get(operator), 'bool');
      if (strictEquality.has(operator)) return pair(left, right, left.type, strictEquality.get(operator), 'bool');
      if (logical.has(operator)) return pair(left, right, 'bool', logical.get(operator));
      fail(node, 'unsupported binary operator: ' + node.operatorToken.getText());
    }
    if (ts.isConditionalExpression(node)) {
      const test = expression(node.condition, locals);
      const yes = expression(node.whenTrue, locals);
      const no = expression(node.whenFalse, locals);
      if (test.type !== 'bool' || yes.type !== no.type) fail(node, 'conditional requires a boolean and matching scalar branches');
      return { type: yes.type, rust: '(if ' + test.rust + ' { ' + yes.rust + ' } else { ' + no.rust + ' })' };
    }
    if (ts.isCallExpression(node)) {
      if (node.questionDotToken || node.typeArguments) fail(node, 'optional and generic calls are not supported');
      const args = node.arguments.map(arg => expression(arg, locals));
      const target = node.expression;
      if (ts.isIdentifier(target)) {
        const fn = funcs.get(checker.getSymbolAtLocation(target));
        if (fn && fn.params.length === args.length && args.every((arg, index) => arg.type === fn.params[index])) {
          return { type: fn.result, rust: fn.name + '(' + args.map(arg => arg.rust).join(', ') + ')' };
        }
      }
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken
          && ts.isIdentifier(target.expression) && target.expression.text === 'Math' && mathMethods.has(target.name.text)
          && args.length === 1 && args[0].type === 'f64') {
        const decls = checker.getSymbolAtLocation(target.expression)?.declarations;
        if (decls?.length && decls.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()))) {
          return { type: 'f64', rust: '(' + args[0].rust + ').' + target.name.text + '()' };
        }
      }
      fail(node, 'unsupported call; only same-module scalar functions and selected built-in Math operations are allowed');
    }
    fail(node, 'unsupported expression: ' + K[node.kind]);
  }

  function statementRust(node, locals, result, depth, inLoop = false) {
    const indent = '    '.repeat(depth);
    const block = (child, nestedInLoop = inLoop) => {
      const nested = new Map(locals);
      const statements = ts.isBlock(child) ? child.statements : [child];
      return statements.map(stmt => statementRust(stmt, nested, result, depth + 1, nestedInLoop)).join('\n');
    };
    if (ts.isVariableStatement(node)) {
      ensureModifiers(node, []);
      const scope = node.declarationList.flags & ts.NodeFlags.BlockScoped;
      if (scope !== ts.NodeFlags.Const && scope !== ts.NodeFlags.Let) fail(node, 'only const or let local declarations are supported');
      const mutable = scope === ts.NodeFlags.Let;
      return node.declarationList.declarations.map(decl => {
        if (!decl.initializer) fail(decl, 'local must have an initializer');
        const expr = expression(decl.initializer, locals);
        if (decl.type && scalarAnnotation(decl.type, decl) !== expr.type) fail(decl, 'local has the wrong scalar type');
        const local = bind(decl.name, { type: expr.type, mutable }, locals);
        return indent + (mutable ? 'let mut ' : 'let ') + local.name + ': ' + local.type + ' = ' + expr.rust + ';';
      }).join('\n');
    }
    if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression)) {
      const { left, right, operatorToken } = node.expression;
      const op = assignment.get(operatorToken.kind);
      const local = ts.isIdentifier(left) && locals.get(checker.getSymbolAtLocation(left));
      if (!op || !local?.mutable) fail(left, 'assignment requires a mutable scalar let binding in this function');
      const expr = expression(right, locals);
      if (expr.type !== local.type || op !== '=' && local.type !== 'f64') {
        fail(right, 'assignment requires a matching scalar type; arithmetic assignment requires numbers');
      }
      return indent + local.name + ' ' + op + ' ' + expr.rust + ';';
    }
    if (ts.isReturnStatement(node)) {
      if (!node.expression) fail(node, 'expected a scalar return value');
      const expr = expression(node.expression, locals);
      if (expr.type !== result) fail(node, 'return value does not match function type');
      return indent + 'return ' + expr.rust + ';';
    }
    if (ts.isIfStatement(node)) {
      const test = expression(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'if requires a boolean condition');
      let rust = indent + 'if ' + test.rust + ' {\n' + block(node.thenStatement) + '\n' + indent + '}';
      if (node.elseStatement) rust += ' else {\n' + block(node.elseStatement) + '\n' + indent + '}';
      return rust;
    }
    if (ts.isWhileStatement(node)) {
      const test = expression(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'while requires a boolean condition');
      return indent + 'while ' + test.rust + ' {\n' + block(node.statement, true) + '\n' + indent + '}';
    }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      if (!inLoop || node.label) fail(node, 'only unlabelled break/continue inside a supported loop are allowed');
      return indent + (ts.isBreakStatement(node) ? 'break;' : 'continue;');
    }
    fail(node, 'unsupported statement: ' + K[node.kind]);
  }

  const emitted = [];
  let exports = 0;
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const binding = constants.get(declaration);
        if (binding.exported) exports++;
        emitted.push('#[allow(non_upper_case_globals)]\n'
          + (binding.exported ? 'pub ' : '') + 'const ' + binding.name + ': ' + binding.type + ' = ' + binding.value + ';');
      }
    } else if (ts.isFunctionDeclaration(statement)) {
      const fn = funcs.get(checker.getSymbolAtLocation(statement.name));
      if (fn.exported) exports++;
      const locals = new Map();
      const params = statement.parameters.map((param, index) => {
        const binding = bind(param.name, { type: fn.params[index] }, locals);
        return binding.name + ': ' + binding.type;
      });
      const body = statement.body.statements.map(node => statementRust(node, locals, fn.result, 1)).join('\n');
      emitted.push('#[allow(non_snake_case, unused_parens)]\n' + (fn.exported ? 'pub ' : '')
        + 'fn ' + fn.name + '(' + params.join(', ') + ') -> ' + fn.result + ' {\n' + body + '\n}');
    }
  }
  if (!exports) fail(source, 'input must contain at least one supported export; refusing empty output');
  return '// @generated by ts-to-rust. Do not edit.\n\n' + emitted.join('\n\n') + '\n';
}
