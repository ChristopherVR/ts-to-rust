// Classes extending a built-in error type (`class InvalidArg extends TypeError`), and classes
// extending Error that override `toString`.
//
// Each built-in type a program extends is an abstract class below the root of the Error classes,
// which gives its objects `name` ("TypeError") and lets `instanceof` find them. An override of
// `toString` is reached through one function testing the object's class, which every Error made of
// such an object carries (native/src/emitter/classes.rs): `String(e)`, a template and `+` call it,
// while `stack`, console output and the report of an uncaught error keep `name: message`, as in
// Node.js.
import ts from 'typescript';

const K = ts.SyntaxKind;

// The members by which an object converts itself, which compiled errors follow only for
// `toString`.
export const ERROR_CONVERSIONS = new Set(['toString', 'valueOf', '@@toPrimitive']);

// `AggregateError` and `SuppressedError` take other constructor arguments.
export const ERROR_BASES = ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError'];

// The IR function giving the string of an object of a class extending Error.
const TEXT_FUNCTION = '__tsr_error_text';

const units = text => Array.from(text, char => char.charCodeAt(0));

// Methods of arrays, Maps and Sets that change their receiver.
const CHANGING = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
  'set', 'add', 'delete', 'clear']);

export function createErrorSubclasses({ errorRoot, className, classType, classList, dispatch, emitFunction, inheritedMember,
  checker, fail, classInstance, toText, callWithDefaults }) {
  const bases = new Map();
  let overridden = false;

  // The class standing for the built-in error type `name`.
  function base(name) {
    let info = bases.get(name);
    if (info) return info;
    const root = errorRoot();
    info = { synthetic: true, builtinError: name, tsName: name, name: className('Js' + name), abstract: true,
      base: root, root, depth: 1, based: true, fields: [], members: new Map(), statics: new Map(), redeclared: [],
      methods: [], ctorSignature: root.ctorSignature };
    bases.set(name, info);
    return info;
  }

  // What the constructor of the built-in type `name` adds to Error's: its objects' `name`, which
  // is on the prototype, so no own property until it is assigned.
  function construct(info, fieldLocals) {
    return { kind: 'assign', name: fieldLocals.get(errorRoot().members.get('name')), op: '=',
      value: { kind: 'textliteral', units: units(info.builtinError) } };
  }

  // A conversion is lowered as a read of the Error, which nothing orders against writes: the
  // override, and the program's functions it calls, may only change their own locals.
  function checkReads(body, seen) {
    const local = node => {
      while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isParenthesizedExpression(node)
          || ts.isNonNullExpression(node) || ts.isAsExpression(node)) node = node.expression;
      const declaration = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
      return Boolean(declaration) && declaration.pos >= body.pos && declaration.end <= body.end;
    };
    (function scan(node) {
      const assigned = ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment
        && node.operatorToken.kind <= K.LastAssignment ? node.left
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) ? node.operand
        : ts.isDeleteExpression(node) ? node.expression
        : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CHANGING.has(node.expression.name.text)
          ? node.expression.expression : undefined;
      if (assigned && !local(assigned)) fail(node, 'a toString of a class extending Error that changes state is unsupported');
      if (ts.isCallExpression(node)) {
        const called = checker.getResolvedSignature(node)?.declaration;
        if (called?.body && !called.getSourceFile().isDeclarationFile && !seen.has(called.body)) {
          seen.add(called.body);
          checkReads(called.body, seen);
        }
      }
      ts.forEachChild(node, scan);
    })(body);
  }

  // A declaration of `toString` on a class extending Error. `valueOf` and `[Symbol.toPrimitive]`
  // would decide some conversions instead, which compiled errors do not follow.
  function checkConversion(member, key) {
    if (key !== 'toString') {
      fail(member, `${key === 'valueOf' ? 'valueOf' : '[Symbol.toPrimitive]'} on a class extending Error is unsupported; override toString`);
    }
    // A conversion calls it with no arguments, so each parameter takes its default.
    if (!ts.isMethodDeclaration(member) || member.asteriskToken || member.typeParameters?.length
        || member.parameters.some(parameter => parameter.dotDotDotToken || !parameter.questionToken && !parameter.initializer)) {
      fail(member, 'toString of a class extending Error must be a method whose parameters are all optional');
    }
    for (const parameter of member.parameters) if (parameter.initializer) checkReads(parameter.initializer, new Set());
    if (member.body) checkReads(member.body, new Set([member.body]));
    overridden = true;
  }

  // Whether a class, or a base of it below Error, declares `toString`.
  // (`errorRoot()` would create the root: a program need not have one.)
  const overriddenBy = info => {
    if (!info?.root.error) return false;
    for (let current = info; current && current !== info.root; current = current.base) {
      if (current.members.has('toString')) return true;
    }
    return false;
  };

  // What `%s` shows for an argument whose class declares `toString`: Node.js converts such an
  // object with `String`. Undefined for any other value, which `%s` inspects.
  function formatted(node, value) {
    return overriddenBy(classInstance(checker.getTypeAtLocation(node))) ? toText(value, node) : undefined;
  }

  // `name: message` of an object of a class extending Error (`Error.prototype.toString`).
  const header = value => ({ kind: 'errorpart', value: { kind: 'errorobject', value }, part: 'header' });

  // Emits the function calling each object's `toString`, and returns its name, if any class
  // declares one. Runs once every body has been lowered.
  function finish() {
    if (!overridden) return undefined;
    const root = errorRoot();
    const value = { kind: 'variable', name: '__tsr_error_value' };
    // The classes declaring `toString` first: their subclasses' overrides are reached through
    // the method's own dispatch.
    const body = classList().filter(info => info.root === root && !info.generic
        && info.members.get('toString')?.class === info && !inheritedMember(info, 'toString'))
      .map(info => ({ kind: 'if', test: { kind: 'instanceof', value, class: info.name }, yes: [{ kind: 'return',
        value: callWithDefaults(dispatch(info.members.get('toString'), 'method'), value) }] }));
    body.push({ kind: 'return', value: header(value) });
    emitFunction(TEXT_FUNCTION, [{ name: value.name, type: classType(root) }], 'text', body);
    return TEXT_FUNCTION;
  }

  return { base, existing: name => bases.get(name), construct, checkConversion, header, finish, formatted,
    classes: () => [...bases.values()] };
}
