import { dirname } from 'node:path';
import ts from 'typescript';
import { discoverModules, typeOnlyStatement } from './modules.mjs';

const K = ts.SyntaxKind;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED = new Set(('_ as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn abstract become box do final gen macro override priv try typeof unsized virtual yield').split(' '));
const arithmetic = new Map([[K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%']]);
const comparison = new Map([[K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>=']]);
const assignment = new Map([[K.EqualsToken, '='], [K.PlusEqualsToken, '+='], [K.MinusEqualsToken, '-='],
  [K.AsteriskEqualsToken, '*='], [K.SlashEqualsToken, '/='], [K.PercentEqualsToken, '%='],
  [K.AmpersandEqualsToken, '&='], [K.BarEqualsToken, '|='], [K.CaretEqualsToken, '^='],
  [K.LessThanLessThanEqualsToken, '<<='], [K.GreaterThanGreaterThanEqualsToken, '>>='],
  [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>=']]);
// JavaScript integer operators: ToInt32/ToUint32 operands, number result.
const bitwise = new Map([[K.AmpersandToken, '&'], [K.BarToken, '|'], [K.CaretToken, '^'],
  [K.LessThanLessThanToken, '<<'], [K.GreaterThanGreaterThanToken, '>>'],
  [K.GreaterThanGreaterThanGreaterThanToken, '>>>']]);
const strictEquality = new Map([[K.EqualsEqualsEqualsToken, '==='], [K.ExclamationEqualsEqualsToken, '!==']]);
const logical = new Map([[K.AmpersandAmpersandToken, '&&'], [K.BarBarToken, '||']]);
const mathMethods = new Set(['floor', 'ceil', 'abs', 'sqrt', 'trunc', 'round']);
const decoderLabels = new Map([['utf-8', 'utf8'], ['utf-16le', 'utf16le'], ['utf-16be', 'utf16be']]);
const extrema = new Set(['min', 'max']);
const commonJsWrapperBindings = new Set(['exports', 'module', 'require', '__filename', '__dirname', 'Object']);

function fail(node, message) {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  throw new Error(`${source.fileName}:${line + 1}:${character + 1}: ${message}`);
}

function nameOf(node) {
  if (!node || !ts.isIdentifier(node)) fail(node?.parent ?? node, 'expected a named scalar binding');
  if (!NAME.test(node.text) || RESERVED.has(node.text) || node.text.startsWith("__tsr_m")) fail(node, 'identifier cannot be emitted as Rust: ' + node.text);
  return node.text;
}

function numeric(text, node) {
  const value = Number(text.replaceAll('_', ''));
  if (!Number.isFinite(value)) fail(node, 'numeric literal is not finite or cannot be represented');
  return value.toString();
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
  fail(node, 'module initializer only supports scalar literals, references, and finite numeric arithmetic');
}

function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

export function analyzeFile(input, project, { allowPackages = [] } = {}) {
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

  return analyzeSource(source, program, project, { allowPackages });
}

export function analyzeSource(source, program, project, { allowPackages = [] } = {}) {
  const checker = program.getTypeChecker();
  const { numbers: modules, namespaceImports, dependencies } = discoverModules(source, program, project, allowPackages, fail);
  const symbols = new Map();
  const funcs = new Map();
  const constants = new Map();
  const callables = new Map();
  const decoders = new Map();

  function canonical(symbol) {
    const visited = new Set();
    while (symbol && (symbol.flags & ts.SymbolFlags.Alias)) {
      if (visited.has(symbol)) return undefined;
      visited.add(symbol);
      if (symbol.declarations?.some(decl => decl.isTypeOnly
          || ts.isImportSpecifier(decl) && decl.parent.parent.isTypeOnly
          || ts.isExportSpecifier(decl) && decl.parent.parent.isTypeOnly)) return undefined;
      symbol = checker.getImmediateAliasedSymbol(symbol);
    }
    return symbol;
  }

  const exportNames = new Map();
  function availableValueNames(module) {
    if (exportNames.has(module)) return exportNames.get(module);
    const names = new Set();
    exportNames.set(module, names);
    for (const statement of module.statements) {
      if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            if (!element.isTypeOnly) names.add(element.name.text);
          }
        } else if (statement.moduleSpecifier) {
          const target = dependencies.get(statement.moduleSpecifier);
          for (const name of availableValueNames(target)) if (name !== 'default') names.add(name);
        }
      } else if (statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword)) {
        if (ts.isFunctionDeclaration(statement) && statement.name) names.add(statement.name.text);
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
          }
        }
      }
    }
    return names;
  }

  function bindLocal(node, value, locals) {
    const symbol = checker.getSymbolAtLocation(node);
    const name = nameOf(node);
    if (!symbol || locals.has(symbol)) fail(node, 'duplicate or unresolved binding: ' + name);
    // Rust can interpret a local binding as a same-named module constant pattern.
    if ([...symbols.values(), ...funcs.values(), ...locals.values()].some(candidate => candidate.name === name)) {
      fail(node, 'shadowed binding: ' + name);
    }
    const binding = { name, ...value };
    locals.set(symbol, binding);
    return binding;
  }

  function declare(node, binding, map) {
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol || map.has(symbol)) fail(node, 'duplicate or unresolved binding: ' + node.getText());
    map.set(symbol, binding);
  }

  const commonJsExports = new Map();
  const commonJsReservedExports = new Set(['__esModule', '__proto__']);
  function moduleBindingName(node) {
    const name = nameOf(node);
    if (node.getSourceFile().fileName.endsWith('.cts') && commonJsWrapperBindings.has(name)) {
      fail(node, 'binding conflicts with the CommonJS module wrapper: ' + name);
    }
    return name;
  }

  // `T[]`, `readonly T[]`, `Array<T>` and `ReadonlyArray<T>` of numbers, booleans or strings.
  function arrayAnnotation(annotation) {
    if (!annotation) return undefined;
    const syntactic = ts.isArrayTypeNode(annotation)
      || ts.isTypeOperatorNode(annotation) && annotation.operator === K.ReadonlyKeyword && ts.isArrayTypeNode(annotation.type)
      || ts.isTypeReferenceNode(annotation) && ts.isIdentifier(annotation.typeName)
        && ['Array', 'ReadonlyArray'].includes(annotation.typeName.text);
    if (!syntactic) return undefined;
    const type = valueType(checker.getTypeFromTypeNode(annotation));
    if (!type?.startsWith('array:')) fail(annotation, 'arrays must hold numbers, booleans or strings');
    return type;
  }

  // The compiler type of a checked TypeScript type, or undefined when it has none.
  function valueType(type) {
    const F = ts.TypeFlags;
    if (type.flags & (F.Number | F.NumberLiteral) && !(type.flags & F.EnumLiteral)) return 'f64';
    if (type.flags & (F.Boolean | F.BooleanLiteral)) return 'bool';
    if (type.flags & (F.String | F.StringLiteral)) return 'text';
    if (checker.isArrayType(type)) {
      const element = valueType(checker.getTypeArguments(type)[0]);
      return ['f64', 'bool', 'text'].includes(element) ? 'array:' + element : undefined;
    }
    if (type.isUnion()) {
      const defined = type.types.filter(part => !(part.flags & F.Undefined));
      const types = new Set(defined.map(valueType));
      if (types.size !== 1) return undefined;
      const [only] = types;
      if (defined.length === type.types.length) return only;
      return only === 'f64' ? 'optionalnumber' : only === 'text' ? 'optionaltext' : undefined;
    }
    return undefined;
  }

  function isUndefined(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isIdentifier(node) || node.text !== 'undefined') return false;
    // The checker's global `undefined` has no declarations; a user binding of that name does.
    const symbol = checker.getSymbolAtLocation(node);
    return Boolean(symbol) && !symbol.declarations?.length;
  }

  function declareCallable(owner, nameNode, implementation, moduleIndex, exported) {
    if (!nameNode || !implementation.body || implementation.typeParameters
        || implementation.asteriskToken || implementation.modifiers?.some(modifier => modifier.kind !== K.ExportKeyword)) {
      fail(implementation, 'expected a named, synchronous, non-generic function implementation');
    }
    const params = implementation.parameters.map(parameter => {
      if (parameter.modifiers?.length || parameter.dotDotDotToken || parameter.initializer
          || parameter.questionToken || !ts.isIdentifier(parameter.name) || parameter.name.text === 'this') {
        fail(parameter, 'only required named scalar parameters are supported');
      }
      const annotation = parameter.type;
      if (annotation && ts.isTypeReferenceNode(annotation) && ts.isIdentifier(annotation.typeName)
          && ['Uint8Array', 'DataView'].includes(annotation.typeName.text) && !annotation.typeArguments?.length
          && checker.getSymbolAtLocation(annotation.typeName)?.declarations?.every(
            decl => program.isSourceFileDefaultLibrary(decl.getSourceFile())
          )) return annotation.typeName.text === 'DataView' ? 'dataview' : 'bytes';
      const array = arrayAnnotation(annotation);
      if (array) return array;
      return annotation?.kind === K.StringKeyword ? 'text' : scalarAnnotation(annotation, parameter);
    });
    const module = owner.getSourceFile();
    const name = moduleBindingName(nameNode);
    const binding = {
      name: module === source ? name : '__tsr_m' + moduleIndex + '_' + name,
      module, params, exported, result: implementation.type?.kind === K.StringKeyword
        ? 'text' : arrayAnnotation(implementation.type) ?? scalarAnnotation(implementation.type, implementation),
    };
    declare(nameNode, binding, funcs);
    callables.set(owner, { binding, implementation });
  }

  for (const [module, index] of modules) {
    if (module.fileName.endsWith('.cts')) {
      for (const name of availableValueNames(module)) {
        if (commonJsReservedExports.has(name)) fail(module, 'reserved CommonJS export name: ' + name);
      }
    }
    const assignments = module.statements.filter(ts.isExportAssignment);
    let exportedBinding;
    if (assignments.length) {
      const item = assignments[0];
      if (!item.isExportEquals) fail(item, 'default exports are unsupported');
      if (!module.fileName.endsWith('.cts') || assignments.length !== 1 || !ts.isIdentifier(item.expression)) {
        fail(item, 'only static CommonJS export = of a local scalar binding is supported');
      }
      exportedBinding = checker.getSymbolAtLocation(item.expression);
      if (!exportedBinding || exportedBinding.flags & ts.SymbolFlags.Alias) {
        fail(item, 'CommonJS export = requires a local scalar binding');
      }
      commonJsExports.set(module, exportedBinding);
    }
    const root = module === source;
    for (const statement of module.statements) {
      if (ts.isImportEqualsDeclaration(statement)) {
        if (!statement.isTypeOnly && module.fileName.endsWith('.cts')) moduleBindingName(statement.name);
        continue;
      }
      if (ts.isImportDeclaration(statement) || ts.isExportAssignment(statement)
          || ts.isExportDeclaration(statement) || typeOnlyStatement(statement)) continue;
      if (ts.isVariableStatement(statement)) {
        const hasExport = ensureModifiers(statement, [K.ExportKeyword]);
        const exported = hasExport && root;
        for (const declaration of declarations(statement.declarationList)) {
          const publicBinding = exported || root && exportedBinding === checker.getSymbolAtLocation(declaration.name);
          if (declaration.initializer && ts.isArrowFunction(declaration.initializer)) {
            if (declaration.type) fail(declaration, 'annotate the arrow parameters and return type directly');
            declareCallable(declaration, declaration.name, declaration.initializer, index, publicBinding);
            continue;
          }
          if (isDecoder(declaration.initializer)) {
            if (hasExport || exportedBinding === checker.getSymbolAtLocation(declaration.name)) {
              fail(declaration, 'TextDecoder objects must remain private');
            }
            if (declaration.type) fail(declaration, 'TextDecoder bindings must use the inferred type');
            declare(declaration.name, decoderConfig(declaration.initializer), decoders);
            continue;
          }
          const name = moduleBindingName(declaration.name);
          const binding = { declaration, name, module, exported: publicBinding };
          declare(declaration.name, binding, symbols);
          constants.set(declaration, binding);
        }
      } else if (ts.isFunctionDeclaration(statement)) {
        const exported = ensureModifiers(statement, [K.ExportKeyword]) && root;
        declareCallable(statement, statement.name, statement, index,
          exported || root && exportedBinding === checker.getSymbolAtLocation(statement.name));
      } else {
        fail(statement, 'unsupported top-level syntax or module side effect: ' + K[statement.kind]);
      }
    }
    if (exportedBinding && !symbols.has(exportedBinding) && !funcs.has(exportedBinding)) {
      fail(assignments[0], 'CommonJS export = does not resolve to a supported scalar binding');
    }
  }

  function checkedConstant(binding) {
    if (binding.type !== undefined) return binding;
    const owner = binding.declaration;
    function read(node) {
      if (ts.isParenthesizedExpression(node)) return read(node.expression);
      if (ts.isIdentifier(node)) {
        const referenced = symbols.get(canonical(checker.getSymbolAtLocation(node)));
        if (!referenced) fail(node, 'module initializer requires another checked scalar constant');
        if (referenced.module === binding.module && referenced.declaration.pos >= owner.pos) {
          fail(node, 'module initializer reads a constant before its declaration');
        }
        const value = checkedConstant(referenced);
        return { type: value.type, value: value.value };
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken) {
        return foldNumber(node, -numberValue(node.operand));
      }
      if (ts.isBinaryExpression(node) && arithmetic.has(node.operatorToken.kind)) {
        const lhs = numberValue(node.left);
        const rhs = numberValue(node.right);
        switch (node.operatorToken.kind) {
          case K.PlusToken: return foldNumber(node, lhs + rhs);
          case K.MinusToken: return foldNumber(node, lhs - rhs);
          case K.AsteriskToken: return foldNumber(node, lhs * rhs);
          case K.SlashToken: return foldNumber(node, lhs / rhs);
          case K.PercentToken: return foldNumber(node, lhs % rhs);
          default: fail(node, 'unsupported module arithmetic operator');
        }
      }
      return leafLiteral(node);
    }
    function numberValue(node) {
      const value = read(node);
      if (value.type !== 'f64') fail(node, 'module arithmetic requires numbers, not coercion');
      return Number(value.value);
    }
    function foldNumber(node, value) {
      if (!Number.isFinite(value)) fail(node, 'module arithmetic must produce a finite number');
      return { type: 'f64', value: Object.is(value, -0) ? '-0' : value.toString() };
    }
    if (!owner.initializer) fail(owner, 'const must have an initializer');
    const literal = read(owner.initializer);
    if (owner.type && scalarAnnotation(owner.type, owner) !== literal.type) {
      fail(owner, 'constant annotation does not match the scalar initializer');
    }
    Object.assign(binding, literal);
    return binding;
  }
  for (const binding of constants.values()) checkedConstant(binding);

  function targetSymbol(node) {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const declaration = symbol?.declarations?.find(ts.isImportEqualsDeclaration);
      if (declaration && ts.isExternalModuleReference(declaration.moduleReference)) {
        return commonJsExports.get(dependencies.get(declaration.moduleReference.expression));
      }
      return canonical(symbol);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression)
        && namespaceImports.has(checker.getSymbolAtLocation(node.expression))) {
      return canonical(checker.getSymbolAtLocation(node.name));
    }
  }

  function expression(node, locals) {
    function pair(left, right, type, operator, result = type) {
      if (left.type !== type || right.type !== type) fail(node, 'unsupported operand types for ' + operator);
      return { type: result, ir: { kind: 'binary', op: operator, left: left.ir, right: right.ir } };
    }
    if (ts.isNumericLiteral(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) {
      const literal = leafLiteral(node);
      return { type: literal.type, ir: { kind: 'literal', ...literal } };
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const units = Array.from({ length: node.text.length }, (_, index) => node.text.charCodeAt(index));
      return { type: 'text', ir: { kind: 'textliteral', units } };
    }
    if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
      const input = expression(node.expression, locals);
      const index = expression(node.argumentExpression, locals);
      if (index.type === 'f64' && (input.type === 'array:f64' || input.type === 'array:text')) {
        return { type: input.type === 'array:f64' ? 'optionalnumber' : 'optionaltext',
          ir: { kind: 'arrayat', input: input.ir, index: index.ir } };
      }
      if (input.type !== 'bytes' || index.type !== 'f64') fail(node, 'expected a Uint8Array and a numeric index');
      return { type: 'optionalnumber', ir: { kind: 'byteat', input: input.ir, index: index.ir } };
    }
    if (ts.isArrayLiteralExpression(node)) {
      const type = valueType(checker.getContextualType(node) ?? checker.getTypeAtLocation(node));
      if (!type?.startsWith('array:')) fail(node, 'array literal needs a number, boolean or string element type; annotate it');
      const element = type.slice('array:'.length);
      const items = node.elements.map(item => {
        if (ts.isSpreadElement(item) || ts.isOmittedExpression(item)) fail(item, 'array spreads and holes are unsupported');
        const value = expression(item, locals);
        if (value.type !== element) fail(item, 'array element must be ' + element);
        return value.ir;
      });
      return { type, ir: { kind: 'arrayliteral', type, items } };
    }
    if (ts.isNonNullExpression(node)) {
      const value = expression(node.expression, locals);
      if (value.type === 'optionalnumber' || value.type === 'optionaltext') {
        return { type: value.type === 'optionalnumber' ? 'f64' : 'text', ir: { kind: 'unwrap', value: value.ir } };
      }
      return value;
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length' && !node.questionDotToken
        && !symbols.has(targetSymbol(node))) {
      const input = expression(node.expression, locals);
      if (input.type === 'bytes' || input.type === 'text') {
        return { type: 'f64', ir: { kind: input.type === 'bytes' ? 'bytelength' : 'textlength', input: input.ir } };
      }
      if (input.type.startsWith('array:')) return { type: 'f64', ir: { kind: 'arraylength', input: input.ir } };
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const symbol = targetSymbol(node);
      const local = locals.get(symbol);
      if (local) {
        const read = { type: local.type, ir: { kind: 'variable', name: local.name } };
        // TypeScript proved this read of an optional local is defined (for example after an
        // `=== undefined` early return). Trust only narrowing of a declared `T | undefined`.
        if ((local.type === 'optionalnumber' || local.type === 'optionaltext') && ts.isIdentifier(node)
            && valueType(checker.getTypeOfSymbol(symbol)) === local.type) {
          const narrowed = valueType(checker.getTypeAtLocation(node));
          if (narrowed === 'f64' || narrowed === 'text') return { type: narrowed, ir: { kind: 'unwrap', value: read.ir } };
        }
        return read;
      }
      const binding = symbols.get(symbol);
      if (!binding) fail(node, 'unsupported expression; expected an initialized scalar binding or namespace constant');
      const useLocalConstant = binding.module === source && node.getSourceFile() === source
        && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
            const literal = { kind: 'literal', type: binding.type, value: binding.value };
      return { type: binding.type, ir: useLocalConstant ? { kind: 'variable', name: binding.name }
        : { kind: 'group', value: literal } };
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === 'DataView' && builtin(node.expression)) {
      const args = node.arguments ?? [];
      const properties = ['buffer', 'byteOffset', 'byteLength'];
      if (node.typeArguments || args.length !== properties.length ||
          args.some((arg, index) => !ts.isPropertyAccessExpression(arg) || arg.questionDotToken ||
             arg.name.text !== properties[index] || !ts.isIdentifier(arg.expression))) {
        fail(node, 'DataView requires a Uint8Array backing buffer and its exact byteOffset and byteLength');
      }
      const inputNode = args[0].expression;
      const symbol = checker.getSymbolAtLocation(inputNode);
      if (!symbol || args.some(arg => checker.getSymbolAtLocation(arg.expression) !== symbol))
        fail(node, 'DataView requires properties from the same Uint8Array');
      const input = expression(inputNode, locals);
      if (input.type !== 'bytes') fail(inputNode, 'DataView requires a Uint8Array');
      return { type: 'dataview', ir: { kind: 'dataview', input: input.ir } };
    }
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, locals);
    if (ts.isPrefixUnaryExpression(node)) {
      const arg = expression(node.operand, locals);
      if (node.operator === K.MinusToken && arg.type === 'f64') return { type: arg.type, ir: { kind: 'unary', op: '-', value: arg.ir } };
      if (node.operator === K.ExclamationToken) return condition(node, locals);
      if (node.operator === K.TildeToken && arg.type === 'f64') return { type: arg.type, ir: { kind: 'unary', op: '~', value: arg.ir } };
      fail(node, 'unsupported unary operator or coercion');
    }
    if (ts.isBinaryExpression(node) && strictEquality.has(node.operatorToken.kind)
        && (isUndefined(node.left) || isUndefined(node.right))) {
      const value = expression(isUndefined(node.left) ? node.right : node.left, locals);
      if (value.type !== 'optionalnumber' && value.type !== 'optionaltext') {
        fail(node, 'only an optional value can be compared with undefined');
      }
      return { type: 'bool', ir: { kind: 'isundefined', value: value.ir,
        negate: node.operatorToken.kind === K.ExclamationEqualsEqualsToken } };
    }
    if (ts.isBinaryExpression(node)) {
      const left = expression(node.left, locals);
      const right = expression(node.right, locals);
      const operator = node.operatorToken.kind;
      if (operator === K.PlusToken && left.type === 'text' && right.type === 'text') {
        return { type: 'text', ir: { kind: 'textconcat', left: left.ir, right: right.ir } };
      }
      if (arithmetic.has(operator)) return pair(left, right, 'f64', arithmetic.get(operator));
      if (bitwise.has(operator)) return pair(left, right, 'f64', bitwise.get(operator));
      if (comparison.has(operator)) return pair(left, right, 'f64', comparison.get(operator), 'bool');
      if (operator === K.QuestionQuestionToken && (left.type === 'optionalnumber' && right.type === 'f64'
          || left.type === 'optionaltext' && right.type === 'text')) {
        return { type: right.type, ir: { kind: 'bytefallback', left: left.ir, right: right.ir } };
      }
      if (strictEquality.has(operator)) {
        if ([left.type, right.type].includes('dataview')) fail(node, 'DataView identity is not supported');
        if (left.type === 'bytes' || right.type === 'bytes') fail(node, 'Uint8Array identity is not supported');
        if (left.type !== right.type && [left.type, right.type].every(type => type === 'optionalnumber' || type === 'f64')) {
          return { type: 'bool', ir: { kind: 'bytecompare', op: strictEquality.get(operator), left: left.ir, right: right.ir } };
        }
        return pair(left, right, left.type, strictEquality.get(operator), 'bool');
      }
      if (logical.has(operator)) return pair(left, right, 'bool', logical.get(operator));
      fail(node, 'unsupported binary operator: ' + node.operatorToken.getText());
    }
    if (ts.isConditionalExpression(node)) {
      const test = condition(node.condition, locals);
      const yes = expression(node.whenTrue, locals);
      const no = expression(node.whenFalse, locals);
      if (test.type !== 'bool' || yes.type !== no.type) fail(node, 'conditional requires a boolean and matching scalar branches');
      return { type: yes.type, ir: { kind: 'conditional', test: test.ir, yes: yes.ir, no: no.ir } };
    }
    if (ts.isCallExpression(node)) {
      if (node.questionDotToken || node.typeArguments) fail(node, 'optional and generic calls are not supported');
      const target = node.expression;
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken && target.name.text === 'decode') {
        const receiver = target.expression;
        const decoder = isDecoder(receiver) ? decoderConfig(receiver)
          : ts.isIdentifier(receiver) ? decoders.get(checker.getSymbolAtLocation(receiver)) : undefined;
        if (decoder) {
          if (node.arguments.length !== 1) fail(node, 'only one-shot TextDecoder.decode with one byte input is supported');
          const input = expression(node.arguments[0], locals);
          if (input.type !== 'bytes') fail(node, 'TextDecoder input must be a Uint8Array');
          return { type: 'text', ir: { kind: 'decodetext', ...decoder, input: input.ir } };
        }
      }
      const args = node.arguments.map(arg => expression(arg, locals));
      const fn = funcs.get(targetSymbol(target));
      if (fn && fn.params.length === args.length && args.every((arg, index) => arg.type === fn.params[index])) {
        return { type: fn.result, ir: { kind: 'call', name: fn.name, args: args.map(arg => arg.ir) } };
      }
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken) {
        const name = target.name.text;
        const receiver = target.expression;
        const getter = /^get(Uint|Int)(8|16|32)$/u.exec(name);
        if (getter) {
          const input = expression(receiver, locals);
          const width = Number(getter[2]) / 8;
          if (input.type !== 'dataview' || args.length > (width === 1 ? 1 : 2) ||
              (args[0] && args[0].type !== 'f64') || (args[1] && args[1].type !== 'bool'))
            fail(node, 'DataView integer reads require a numeric offset and optional boolean endianness');
          return { type: 'f64', ir: { kind: 'dataviewread', input: input.ir,
            index: args[0]?.ir ?? { kind: 'literal', type: 'f64', value: '0' },
            little: args[1]?.ir ?? { kind: 'literal', type: 'bool', value: 'false' },
            width, signed: getter[1] === 'Int' } };
        }
        if (name === 'fromCharCode' && ts.isIdentifier(receiver) && receiver.text === 'String'
            && builtin(receiver) && args.every(arg => arg.type === 'f64')) {
          return { type: 'text', ir: { kind: 'textfromcodes', args: args.map(arg => arg.ir) } };
        }
        if (name === 'subarray') {
          const input = expression(receiver, locals);
          if (input.type !== 'bytes' || args.length > 2 || args.some(arg => arg.type !== 'f64'))
            fail(node, 'Uint8Array.subarray requires up to two numeric arguments');
          return { type: 'bytes', ir: { kind: 'bytesubarray', input: input.ir, args: args.map(arg => arg.ir) } };
        }
        if (['charCodeAt', 'charAt', 'slice'].includes(name)) {
          const input = expression(receiver, locals);
          if (input.type !== 'text' || args.some(arg => arg.type !== 'f64') || args.length > (name === 'slice' ? 2 : 1)) {
            fail(node, 'expected a string and supported numeric arguments');
          }
          return { type: name === 'charCodeAt' ? 'f64' : 'text',
            ir: { kind: 'text' + name.toLowerCase(),
              input: input.ir, args: args.map(arg => arg.ir) } };
        }
      }
      if (ts.isPropertyAccessExpression(target) && !target.questionDotToken
          && ts.isIdentifier(target.expression) && target.expression.text === 'Math') {
        const decls = checker.getSymbolAtLocation(target.expression)?.declarations;
        const name = target.name.text;
        if (decls?.length && decls.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()))) {
          if (mathMethods.has(name) && args.length === 1 && args[0].type === 'f64') {
            return { type: 'f64', ir: { kind: 'math', name, value: args[0].ir } };
          }
          if (extrema.has(name) && args.every(arg => arg.type === 'f64')) {
            return { type: 'f64', ir: { kind: 'extremum', op: name, args: args.map(arg => arg.ir) } };
          }
        }
      }
      fail(node, 'unsupported call; only supported scalar functions and selected built-in Math operations are allowed');
    }
    fail(node, 'unsupported expression: ' + K[node.kind]);
  }

  // A value tested only for truthiness: ECMAScript ToBoolean of numbers, strings and optional
  // bytes. `&&`, `||` and `!` keep their short-circuit order; the operands' values never escape.
  function condition(node, locals) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isBinaryExpression(node) && logical.has(node.operatorToken.kind)) {
      const left = condition(node.left, locals);
      const right = condition(node.right, locals);
      return { type: 'bool', ir: { kind: 'binary', op: logical.get(node.operatorToken.kind), left: left.ir, right: right.ir } };
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
      return { type: 'bool', ir: { kind: 'unary', op: '!', value: condition(node.operand, locals).ir } };
    }
    const value = expression(node, locals);
    if (value.type === 'bool') return value;
    if (['f64', 'text', 'optionalnumber', 'optionaltext'].includes(value.type)) {
      return { type: 'bool', ir: { kind: 'truthy', value: value.ir } };
    }
    fail(node, 'condition requires a boolean, number or string');
  }

  function builtin(identifier) {
    const declarations = checker.getSymbolAtLocation(identifier)?.declarations;
    return declarations?.length && declarations.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
  }

  function isDecoder(node) {
    return node && ts.isNewExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'TextDecoder';
  }

  function decoderConfig(ctor) {
    const decls = checker.getSymbolAtLocation(ctor.expression)?.declarations;
    if (!decls?.length || !decls.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()))) {
      fail(ctor, 'expected the built-in TextDecoder');
    }
    const args = ctor.arguments ?? [];
    if (ctor.typeArguments || args.length > 2) fail(ctor, 'unsupported TextDecoder constructor arguments');
    const label = args[0];
    const encoding = label === undefined ? 'utf8' : ts.isStringLiteral(label) ? decoderLabels.get(label.text) : undefined;
    if (!encoding) fail(label, 'TextDecoder requires a supported literal encoding');
    const options = args[1];
    let keepBom = false;
    let fatal = false;
    if (options) {
      if (!ts.isObjectLiteralExpression(options)) fail(options, 'TextDecoder options must be a literal object');
      const seen = new Set();
      for (const option of options.properties) {
        if (!ts.isPropertyAssignment(option) || !(ts.isIdentifier(option.name) || ts.isStringLiteral(option.name))
            || ![K.TrueKeyword, K.FalseKeyword].includes(option.initializer.kind)) {
          fail(option, 'TextDecoder options must be literal boolean properties');
        }
        const key = option.name.text;
        if (!['fatal', 'ignoreBOM'].includes(key) || seen.has(key)) fail(option, 'unsupported or repeated TextDecoder option');
        seen.add(key);
        const enabled = option.initializer.kind === K.TrueKeyword;
        if (key === 'fatal') fatal = enabled;
        if (key === 'ignoreBOM') keepBom = enabled;
      }
    }
    return { encoding, keep_bom: keepBom, fatal };
  }

  function declarationsIr(list, locals) {
    const scope = list.flags & ts.NodeFlags.BlockScoped;
    if (scope !== ts.NodeFlags.Const && scope !== ts.NodeFlags.Let) fail(list, 'only const or let local declarations are supported');
    const mutable = scope === ts.NodeFlags.Let;
    return list.declarations.flatMap(decl => {
      if (!decl.initializer) fail(decl, 'local must have an initializer');
      const expr = expression(decl.initializer, locals);
      if (ts.isArrayBindingPattern(decl.name)) {
        if (mutable || decl.type || expr.type !== 'bytes' || !ts.isIdentifier(decl.initializer))
          fail(decl, 'only const destructuring of a Uint8Array binding is supported');
        return decl.name.elements.flatMap((item, index) => {
          if (ts.isOmittedExpression(item)) return [];
          if (item.dotDotDotToken || item.initializer || !ts.isIdentifier(item.name))
            fail(item, 'unsupported Uint8Array binding element');
          const local = bindLocal(item.name, { type: 'optionalnumber', mutable: false }, locals);
          return [{ kind: 'let', name: local.name, type: local.type, mutable: false,
            value: { kind: 'byteat', input: expr.ir, index: { kind: 'literal', type: 'f64', value: String(index) } } }];
        });
      }
      if (expr.type === 'bytes' && mutable) fail(decl, 'mutable Uint8Array bindings are not supported');
      if (expr.type === 'dataview' && mutable) fail(decl, 'mutable DataView bindings are not supported');
      if (expr.type.startsWith('array:')) {
        if (!ts.isArrayLiteralExpression(decl.initializer) && !ts.isCallExpression(decl.initializer)) {
          fail(decl, 'an array local must own a fresh array literal or call result; aliasing is unsupported');
        }
        const local = bindLocal(decl.name, { type: expr.type, mutable: false }, locals);
        const pushed = pushedArrays.has(checker.getSymbolAtLocation(decl.name));
        return { kind: 'let', name: local.name, type: local.type, mutable: pushed, value: expr.ir };
      }
      const explicit = decl.type?.kind === K.StringKeyword ? 'text'
        : decl.type && (valueType(checker.getTypeFromTypeNode(decl.type)) ?? scalarAnnotation(decl.type, decl));
      if (explicit && explicit !== expr.type) fail(decl, 'local has the wrong scalar type');
      const local = bindLocal(decl.name, { type: expr.type, mutable }, locals);
      return { kind: 'let', name: local.name, type: local.type, mutable, value: expr.ir };
    });
  }

  // Standalone updates: `x++`, `--x`, `x = v`, `x op= v`, and comma lists of them (as in a
  // `for` incrementor). None of them may supply a value to an enclosing expression.
  function updateIr(update, locals, statement = update) {
    while (ts.isParenthesizedExpression(update)) update = update.expression;
    if (ts.isBinaryExpression(update) && update.operatorToken.kind === K.CommaToken) {
      return [...updateIr(update.left, locals, statement), ...updateIr(update.right, locals, statement)];
    }
    if ((ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken)) {
      let operand = update.operand;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      const local = ts.isIdentifier(operand) && locals.get(checker.getSymbolAtLocation(operand));
      if (!local?.mutable || local.type !== 'f64') fail(operand, 'update requires a mutable numeric let binding');
      return [{ kind: 'assign', name: local.name, op: update.operator === K.PlusPlusToken ? '+=' : '-=',
        value: { kind: 'literal', type: 'f64', value: '1' } }];
    }
    if (ts.isCallExpression(update) && ts.isPropertyAccessExpression(update.expression)
        && !update.expression.questionDotToken && !update.questionDotToken && update.expression.name.text === 'push') {
      const receiver = update.expression.expression;
      const symbol = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver);
      const local = symbol && locals.get(symbol);
      if (local?.type.startsWith('array:')) {
        if (local.parameter) fail(receiver, 'array parameters are borrowed read-only; copy into a local array first');
        if (iterating.has(symbol)) fail(update, 'an array cannot change while for...of iterates it');
        const element = local.type.slice('array:'.length);
        return update.arguments.map(arg => {
          if (ts.isSpreadElement(arg)) fail(arg, 'push spreads are unsupported');
          const value = expression(arg, locals);
          if (value.type !== element) fail(arg, 'pushed value must be ' + element);
          return { kind: 'push', name: local.name, value: value.ir };
        });
      }
    }
    if (!ts.isBinaryExpression(update)) fail(statement, 'unsupported statement: ' + K[statement.kind]);
    const { left, right, operatorToken } = update;
    const op = assignment.get(operatorToken.kind);
    const local = ts.isIdentifier(left) && locals.get(checker.getSymbolAtLocation(left));
    if (!op || !local?.mutable) fail(left, 'assignment requires a mutable scalar let binding in this function');
    const expr = expression(right, locals);
    if (expr.type !== local.type || op !== '=' && local.type !== 'f64' && !(op === '+=' && local.type === 'text')) {
      fail(right, 'assignment requires a matching scalar type; arithmetic assignment requires numbers');
    }
    return [{ kind: 'assign', name: local.name, op, value: expr.ir }];
  }

  function statementsIr(node, locals, result, inLoop = false) {
    const block = (child, nestedInLoop = inLoop) => {
      const nested = new Map(locals);
      const statements = ts.isBlock(child) ? child.statements : [child];
      return statements.flatMap(stmt => statementsIr(stmt, nested, result, nestedInLoop));
    };
    if (ts.isVariableStatement(node)) {
      ensureModifiers(node, []);
      return declarationsIr(node.declarationList, locals);
    }
    if (ts.isExpressionStatement(node)) return updateIr(node.expression, locals, node);
    if (ts.isForStatement(node)) {
      const scope = new Map(locals);
      const init = !node.initializer ? []
        : ts.isVariableDeclarationList(node.initializer) ? declarationsIr(node.initializer, scope)
        : updateIr(node.initializer, scope);
      let test;
      if (node.condition) {
        test = condition(node.condition, scope);
        if (test.type !== 'bool') fail(node.condition, 'for requires a boolean condition');
      }
      const update = node.incrementor ? updateIr(node.incrementor, scope) : [];
      const bodyScope = new Map(scope);
      const body = (ts.isBlock(node.statement) ? node.statement.statements : [node.statement])
        .flatMap(stmt => statementsIr(stmt, bodyScope, result, true));
      return [{ kind: 'for', init, test: test?.ir ?? null, update, body }];
    }
    if (ts.isForOfStatement(node)) {
      if (node.awaitModifier) fail(node, 'for await is unsupported');
      const list = node.initializer;
      if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1
          || !ts.isIdentifier(list.declarations[0].name) || list.declarations[0].type) {
        fail(list, 'for...of requires one const or let binding');
      }
      const scope = list.flags & ts.NodeFlags.BlockScoped;
      if (scope !== ts.NodeFlags.Const && scope !== ts.NodeFlags.Let) fail(list, 'for...of requires const or let');
      const input = expression(node.expression, locals);
      const element = input.type === 'bytes' ? 'f64' : input.type.startsWith('array:') ? input.type.slice('array:'.length) : undefined;
      if (!element) fail(node.expression, 'for...of requires an array or a Uint8Array');
      const iterated = ts.isIdentifier(node.expression) && checker.getSymbolAtLocation(node.expression);
      const bodyScope = new Map(locals);
      const mutable = scope === ts.NodeFlags.Let;
      const local = bindLocal(list.declarations[0].name, { type: element, mutable }, bodyScope);
      if (iterated) iterating.add(iterated);
      try {
        const body = (ts.isBlock(node.statement) ? node.statement.statements : [node.statement])
          .flatMap(stmt => statementsIr(stmt, bodyScope, result, true));
        return [{ kind: 'forof', name: local.name, mutable, input: input.ir, body }];
      } finally {
        if (iterated) iterating.delete(iterated);
      }
    }
    if (ts.isReturnStatement(node)) {
      if (!node.expression) fail(node, 'expected a scalar return value');
      const expr = expression(node.expression, locals);
      if (expr.type !== result) fail(node, 'return value does not match function type');
      return [{ kind: 'return', value: expr.ir }];
    }
    if (ts.isIfStatement(node)) {
      const test = condition(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'if requires a boolean condition');
      const ir = { kind: 'if', test: test.ir, yes: block(node.thenStatement) };
      if (node.elseStatement) ir.no = block(node.elseStatement);
      return [ir];
    }
    if (ts.isWhileStatement(node)) {
      const test = condition(node.expression, locals);
      if (test.type !== 'bool') fail(node.expression, 'while requires a boolean condition');
      return [{ kind: 'while', test: test.ir, body: block(node.statement, true) }];
    }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      if (!inLoop || node.label) fail(node, 'only unlabelled break/continue inside a supported loop are allowed');
      return [{ kind: ts.isBreakStatement(node) ? 'break' : 'continue' }];
    }
    fail(node, 'unsupported statement: ' + K[node.kind]);
  }

  const emitted = [];
  const exposed = new Set();
  // Per function: arrays that `push` mutates (and so need `mut`), and arrays being iterated.
  let pushedArrays = new Set();
  const iterating = new Set();
  function emitConstant(name, binding, exported) {
    if (exported) exposed.add(name);
    emitted.push({ kind: 'constant', name, type: binding.type, exported: Boolean(exported),
      value: { kind: 'literal', type: binding.type, value: binding.value } });
  }
  function emitFunction(name, params, result, body, exported) {
    if (exported) exposed.add(name);
    emitted.push({ kind: 'function', name, params, result, body, exported });
  }
  function emitCallable({ binding: fn, implementation }) {
    const locals = new Map();
    pushedArrays = new Set();
    (function scan(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'push' && ts.isIdentifier(node.expression.expression)) {
        const symbol = checker.getSymbolAtLocation(node.expression.expression);
        if (symbol) pushedArrays.add(symbol);
      }
      ts.forEachChild(node, scan);
    })(implementation);
    const params = implementation.parameters.map((param, index) => {
      const binding = bindLocal(param.name, { type: fn.params[index], parameter: true }, locals);
      return { name: binding.name, type: binding.type };
    });
    const body = implementation.body;
    if (ts.isBlock(body)) {
      emitFunction(fn.name, params, fn.result,
        body.statements.flatMap(node => statementsIr(node, locals, fn.result)), fn.exported);
    } else {
      const result = expression(body, locals);
      if (result.type !== fn.result) fail(body, 'return value does not match function type');
      emitFunction(fn.name, params, fn.result, [{ kind: 'return', value: result.ir }], fn.exported);
    }
  }
  for (const module of modules.keys()) {
    for (const statement of module.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const callable = callables.get(declaration);
          if (callable) {
            emitCallable(callable);
          } else if (module === source && constants.has(declaration)) {
            const binding = constants.get(declaration);
            emitConstant(binding.name, binding, binding.exported);
          }
        }
      } else if (ts.isFunctionDeclaration(statement)) {
        emitCallable(callables.get(statement));
      }
    }
  }
  const moduleSymbol = checker.getSymbolAtLocation(source);
  const valueNames = availableValueNames(source);
  if (moduleSymbol) {
    for (const element of checker.getExportsOfModule(moduleSymbol)) {
      const name = element.name;
      if (exposed.has(name) || !valueNames.has(name)) continue;
      const actual = canonical(element);
      if (!actual || !(actual.flags & ts.SymbolFlags.Value)) continue;
      if (!NAME.test(name) || RESERVED.has(name) || name.startsWith('__tsr_m')) {
        fail(source, 'export identifier cannot be emitted as Rust: ' + name);
      }
      const variable = symbols.get(actual);
      const fn = funcs.get(actual);
      if (variable) {
        emitConstant(name, variable, true);
      } else if (fn) {
        const args = fn.params.map((_, index) => '__tsr_m_arg' + index);
        const signature = fn.params.map((type, index) => ({ name: args[index], type }));
        emitFunction(name, signature, fn.result, [{ kind: 'return', value: { kind: 'call', name: fn.name,
          args: args.map(arg => ({ kind: 'variable', name: arg })) } }], true);
      } else {
        fail(element.declarations?.[0] ?? source, 'value export does not resolve to a supported scalar declaration: ' + name);
      }
    }
  }
  if (!exposed.size) fail(source, 'input must contain at least one supported export; refusing empty output');
  return { version: 1, items: emitted };
}
