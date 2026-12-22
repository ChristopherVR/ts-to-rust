// Class instances passed to `unknown` (or `any`, `object`) parameters, such as
// `equals(other: unknown)`: the dynamic value holds the object itself, so `instanceof` tests its
// class, `===` compares its identity, and a use TypeScript narrows to a class reads the object.
//
// The dynamic value holds no property, prototype or conversion of the object, so an object
// becomes one only for a parameter whose every use needs none of them: `instanceof`, `typeof`,
// equality, truthiness, uses narrowed to a class (or to `Error`, for its `name` and `message`),
// and passing on to another such parameter. Such a parameter never keeps or returns the value.
import ts from 'typescript';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const CONVERSION_MEMBERS = new Set(['toString', 'valueOf', 'toJSON']);
const BUILTIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError',
  'URIError', 'AggregateError']);
const STRICT = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken];
const LOOSE = [K.EqualsEqualsToken, K.ExclamationEqualsToken];

// `classes`: the lowered classes, `classOf(identifier)` the class an identifier names, and
// `classOfType(type)` the root's name of a `class<Root>` type.
export function createUnknownInstances({ checker, sourceFiles, builtin, isDynamicType, classes, classNamed, classOfType,
  definedOf, interop, fail, fresh }) {
  const known = new Map();
  let functions;
  let converts;

  const parts = type => type.isUnion() ? type.types : [type];
  const nullish = part => part.flags & (F.Undefined | F.Null | F.Void);
  // A type all of whose values are objects of the program's classes (or nothing).
  function classType(type) {
    const present = parts(type).filter(part => !nullish(part));
    return present.length > 0 && present.every(part => part.symbol?.declarations?.some(declaration =>
      ts.isClassLike(declaration) && !declaration.getSourceFile().isDeclarationFile));
  }
  const errorType = type => parts(type).every(part => nullish(part)
    || BUILTIN_ERRORS.has(part.symbol?.name) && part.symbol.declarations?.every(d => d.getSourceFile().isDeclarationFile));

  // Every function of the program by the name it is a property under.
  function named(name) {
    if (!functions) {
      functions = new Map();
      const add = (key, node) => {
        if (!key || !node?.body) return;
        const list = functions.get(key);
        if (list) list.push(node);
        else functions.set(key, [node]);
      };
      const keyOf = node => node && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined;
      const value = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ? node : undefined;
      for (const file of sourceFiles()) {
        (function visit(node) {
          if (ts.isMethodDeclaration(node)) add(keyOf(node.name), node);
          else if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) add(keyOf(node.name), value(node.initializer));
          ts.forEachChild(node, visit);
        })(file);
      }
    }
    return functions.get(name) ?? [];
  }

  // Whether objects of some class of the program convert to strings through their own members.
  function anyConverts() {
    if (converts === undefined) {
      converts = sourceFiles().some(function visit(node) {
        if (ts.isClassElement(node) && node.name && (ts.isComputedPropertyName(node.name)
          || CONVERSION_MEMBERS.has(node.name.text))) return true;
        return ts.forEachChild(node, visit) === true;
      });
    }
    return converts;
  }

  // The functions a call may run, or an empty list where they are not all known.
  function targets(call) {
    const callee = call.expression;
    const declaration = checker.getResolvedSignature(call)?.declaration;
    if (ts.isNewExpression(call) || ts.isIdentifier(callee)) {
      if (declaration?.body) return [declaration];
      let symbol = checker.getSymbolAtLocation(callee);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      if (ts.isNewExpression(call)) {
        const made = symbol?.valueDeclaration;
        const constructor = made && ts.isClassLike(made) && made.members.find(member => ts.isConstructorDeclaration(member) && member.body);
        return constructor ? [constructor] : [];
      }
      // The implementation of an overloaded function.
      const implementation = symbol?.declarations?.find(each => ts.isFunctionDeclaration(each) && each.body);
      return implementation ? [implementation] : [];
    }
    if (!ts.isPropertyAccessExpression(callee)) return [];
    const found = named(callee.name.text);
    return declaration?.body && !found.includes(declaration) ? [declaration, ...found] : found;
  }

  // Whether every function `call` may run takes its argument `argument` as such a parameter.
  function tolerantArgument(call, argument) {
    const index = call.arguments?.indexOf(argument) ?? -1;
    if (index < 0 || call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return false;
    let taken = false;
    for (const target of targets(call)) {
      const parameter = target.parameters[index];
      if (!parameter || !isDynamicType(checker.getTypeAtLocation(parameter))) continue;
    if (!tolerant(parameter)) return false;
      taken = true;
    }
    return taken;
  }

  function tolerant(parameter) {
    let result = known.get(parameter);
    if (result !== undefined) return result;
    // A cycle of such parameters passes the value on without keeping it.
    known.set(parameter, true);
    result = scanParameter(parameter);
    known.set(parameter, result);
    return result;
  }

  function scanParameter(parameter) {
    const scope = parameter.parent;
    if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.modifiers?.length || !scope.body) return false;
    if (!isDynamicType(checker.getTypeAtLocation(parameter))) return false;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (!symbol) return false;
    let all = true;
    (function scan(node) {
      // (A type predicate's `o is C` and `typeof o` in a type name the parameter without using it.)
      if (!all || ts.isTypeNode(node)) return;
      if (ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol) all = false;
      else if (ts.isIdentifier(node) && node !== parameter.name && checker.getSymbolAtLocation(node) === symbol) all = safeUse(node);
      ts.forEachChild(node, scan);
    })(scope);
    return all;
  }

  // Whether `node` only decides a branch: its value goes no further.
  function decides(node) {
    const parent = node.parent;
    if (ts.isParenthesizedExpression(parent)) return decides(parent);
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return parent.expression === node;
    if (ts.isForStatement(parent) || ts.isConditionalExpression(parent)) return parent.condition === node;
    return ts.isPrefixUnaryExpression(parent) && parent.operator === K.ExclamationToken || ts.isExpressionStatement(parent);
  }

  function safeUse(node) {
    const declared = checker.getTypeAtLocation(node);
    if (!(declared.flags & (F.Any | F.Unknown))) {
      if (classType(declared)) return true;
      if (errorType(declared)) return errorUse(node);
    }
    let current = node;
    while (ts.isParenthesizedExpression(current.parent) || ts.isNonNullExpression(current.parent)
        || ts.isSatisfiesExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isTypeAssertionExpression(current.parent)) {
      current = current.parent;
      if ((ts.isAsExpression(current) || ts.isTypeAssertionExpression(current)) && classType(checker.getTypeAtLocation(current))) return true;
    }
    return safeValue(current);
  }

  // A value narrowed to `Error`: read for its name or message, or converted to a string.
  function errorUse(node) {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      return ['name', 'message'].includes(parent.name.text) && !ts.isAssignmentTarget(parent);
    }
    if (ts.isTemplateSpan(parent)) return true;
    return safeValue(node);
  }

  function safeValue(node) {
    const parent = node.parent;
    if (ts.isTypeOfExpression(parent) || decides(node)) return true;
    if (ts.isTemplateSpan(parent)) return !anyConverts();
    if (ts.isConditionalExpression(parent)) return safeValue(parent);
    if (ts.isBinaryExpression(parent)) {
      const operator = parent.operatorToken.kind;
      const left = parent.left === node;
      const other = left ? parent.right : parent.left;
      if (operator === K.InstanceOfKeyword) return left;
      if (STRICT.includes(operator)) return true;
      if (LOOSE.includes(operator)) return other.kind === K.NullKeyword || ts.isIdentifier(other) && other.text === 'undefined';
      // The value only where it is falsy, so never an object.
      if (operator === K.AmpersandAmpersandToken) return left || safeValue(parent);
      if (operator === K.BarBarToken || operator === K.QuestionQuestionToken) return left ? decides(parent) : safeValue(parent);
      if (operator === K.CommaToken) return left || safeValue(parent);
      return false;
    }
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      const callee = parent.expression;
      if (ts.isIdentifier(callee) && builtin(callee)) {
        return callee.text === 'Boolean' || callee.text === 'String' && !anyConverts();
      }
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && builtin(callee.expression)) {
        return callee.expression.text === 'Array' && callee.name.text === 'isArray';
      }
      return tolerantArgument(parent, node);
    }
    return false;
  }

  // Whether the static object `node` may become a dynamic value: an argument for such a
  // parameter, or a side of an equality, which only compares identity.
  function mayBox(node) {
    for (;;) {
      const parent = node.parent;
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)
          || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) node = parent;
      else if (ts.isConditionalExpression(parent) && parent.condition !== node) node = parent;
      else break;
    }
    const parent = node.parent;
    if (ts.isBinaryExpression(parent)) return STRICT.includes(parent.operatorToken.kind);
    return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && tolerantArgument(parent, node);
  }

  // Whether the dynamic value `node` names may hold an object, read where it is narrowed to it.
  function mayRead(node) {
    while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
        || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return Boolean(declaration && ts.isParameter(declaration) && tolerant(declaration));
  }

  const dyn = (op, args, extra = {}) => ({ kind: 'dyn', op, args, ...extra });
  const variable = name => ({ kind: 'variable', name });
  // An object of a class (or nothing) where a dynamic value is expected: the reason a `throw` of
  // it would hold, as a dynamic value.
  const boxed = value => ({ kind: 'errorpart', value: { kind: 'errorobject', value }, part: 'data' });
  // (`class<Root>` of a module class's hierarchy, not an object type with identity.)
  // Not an object standing for a class (src/constructor-values.mjs), which is a function.
  const compiled = type => classes().some(info => info.root.name === classOfType(type)
    && !/^__tsr_Ctor/u.test(info.root.tsName ?? info.root.name));

  function box(value, node) {
    const inner = definedOf(value.type);
    if (!node || !compiled(inner ?? value.type) || !mayBox(node)) return undefined;
    if (!inner) return { type: 'dyn', ir: boxed(value.ir) };
    const name = fresh();
    return { type: 'dyn', ir: { kind: 'bind', name, value: value.ir, then: { kind: 'conditional',
      test: { kind: 'isundefined', value: variable(name), negate: false }, yes: dyn('undefined', []),
      no: boxed({ kind: 'unwrap', value: variable(name) }) } } };
  }

  // The object a dynamic value holds, where TypeScript narrowed it to the class type `target`.
  function read(value, target, node) {
    if (!node || !compiled(target) || !mayRead(node)) return undefined;
    return { type: target, ir: dyn('asinstance', [value.ir], { type: target }) };
  }

  // `value instanceof right` of a dynamic value: the class of the object it holds.
  function test(value, right) {
    if (!ts.isIdentifier(right)) return undefined;
    if (builtin(right) && BUILTIN_ERRORS.has(right.text)) {
      if (interop()) fail(right, `instanceof ${right.text} of a dynamically typed value is unsupported in a program with interop packages`);
      return { type: 'bool', ir: dyn('iserror', [value], { name: right.text }) };
    }
    const found = classNamed(right);
    if (!found.length) return undefined;
    const name = found.length > 1 ? fresh() : undefined;
    const tests = found.map(info => dyn('isinstance', [name ? variable(name) : value], { name: info.name }));
    const any = tests.reduce((left, next) => ({ kind: 'binary', op: '||', left, right: next }));
    return { type: 'bool', ir: name ? { kind: 'bind', name, value, then: any } : any };
  }

  // Whether a function called with arguments of several types takes `parameter` as the dynamic
  // value rather than being compiled for each of them: it tests the class of what it is given,
  // and the argument (a class instance, a primitive, a literal or a dynamic value) can become one.
  function takesDynamic(parameter, type, argument) {
    const primitive = ['f64', 'text', 'bool', 'undefined', 'unit', 'nullunit', 'dyn'].includes(definedOf(type) ?? type);
    while (ts.isParenthesizedExpression(argument)) argument = argument.expression;
    if (!primitive && !compiled(definedOf(type) ?? type) && !ts.isObjectLiteralExpression(argument)) return false;
    if (!tolerant(parameter)) return false;
    let tests = false;
    (function scan(node) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.InstanceOfKeyword
          && checker.getSymbolAtLocation(node.left) === checker.getSymbolAtLocation(parameter.name)) tests = true;
      else if (ts.isCallExpression(node) && node.arguments.some(argument => ts.isIdentifier(argument)
          && checker.getSymbolAtLocation(argument) === checker.getSymbolAtLocation(parameter.name))
          && checker.getTypePredicateOfSignature(checker.getResolvedSignature(node))) tests = true;
      if (!tests) ts.forEachChild(node, scan);
    })(parameter.parent);
    return tests;
  }

  return { box, read, test, takesDynamic };
}
