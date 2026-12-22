// Methods of object literals that use `this` (`{ n: 0, inc() { this.n++; } }`). JavaScript calls
// `obj.inc()` with `obj` as `this`; when the program only ever calls such a method on the object
// that has it, `this` is the literal's own object, and the literal can be written as
//
//   ((): T => {
//     const self: T = { n: 0, inc: (): never => { throw new Error(); } };
//     self.inc = () => { self.n++; };
//     return self;
//   })()
//
// which the lowering compiles as a record whose fields change (an object with identity) holding
// closures over itself. The rewrite is made only when nothing in the program could give such a
// method another `this`: it is never read except to call it (`const f = obj.inc`, `obj.inc.call(x)`,
// destructuring), and no object that has it is copied (a spread, object rest, `Object.assign`) or
// handed to a built-in that takes methods from it. Otherwise the lowering reports `this`.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

const K = ts.SyntaxKind;

// Names something other than a call by name may use: conversions, iteration and thenables,
// which other rewrites and lowerings handle.
const PROTOCOL = new Set(['then', 'next', 'return', 'throw', 'toString', 'valueOf', 'toJSON', 'toLocaleString']);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
};

export function rewriteObjectMethods(program, entry, host, errorsOf) {
  // An object literal holding another that is rewritten takes its turn after it.
  let rewritten;
  for (let round = 0; round < 8; round++) {
    const next = rewriteInnermost(rewritten ?? program, entry, host, errorsOf);
    if (!next) break;
    rewritten = next;
  }
  return rewritten;
}

function rewriteInnermost(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const found = [];
  for (const file of files) {
    if (!/\bthis\b/u.test(file.text)) continue;
    (function visit(node) {
      const methods = ts.isObjectLiteralExpression(node) && receiverMethods(node);
      if (methods?.length) found.push({ file, literal: node, methods });
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!found.length) return undefined;
  const names = new Set(found.flatMap(item => item.methods.map(method => method.name)));
  if (files.some(file => escapes(file, checker, program, names))) return undefined;
  const edits = new Map();
  let count = 0;
  for (const { file, literal, methods } of found) {
    // A literal holding another to rewrite waits for the next round.
    if (found.some(other => other.literal !== literal && other.file === file
        && literal.pos <= other.literal.pos && other.literal.end <= literal.end)) continue;
    const contextual = checker.getContextualType(literal);
    const type = checker.getNonNullableType(contextual ?? checker.getTypeAtLocation(literal));
    if (type.isUnion()) continue;
    let annotation = checker.typeToString(type, literal, ts.TypeFormatFlags.NoTruncation);
    const named = !contextual && selfReturning(checker, literal, type, `__tsrShape${count}`);
    if (named) {
      // The type has no name to refer to itself by: an interface before the statement gives it
      // one.
      const statement = ts.findAncestor(literal, node => ts.isStatement(node));
      if (!edits.has(file)) edits.set(file, []);
      edits.get(file).push({ start: statement.getStart(file), end: statement.getStart(file), text: named.text });
      annotation = named.name;
    }
    let self;
    do self = `__tsrSelf${count++}`; while (file.identifiers?.has(self));
    const text = written(file, methods, self);
    let body = file.text.slice(literal.getStart(file), literal.end);
    const offset = literal.getStart(file);
    for (const method of [...methods].reverse()) {
      body = body.slice(0, method.property.getStart(file) - offset) + `${method.name}: (): never => { throw new Error(); }`
        + body.slice(method.property.end - offset);
    }
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push({ start: literal.getStart(file), end: literal.end,
      text: `((): ${annotation} => { const ${self}: ${annotation} = ${body}; ${text.join(' ')} return ${self}; })()` });
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

// The nodes of `method` whose `this` is the method's own.
function ownThis(method) {
  const found = [];
  const scan = node => {
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword
        || ts.isIdentifier(node) && node.text === 'arguments') found.push(node);
    if (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node)
        || ts.isMethodDeclaration(node) || ts.isAccessor(node)) return;
    ts.forEachChild(node, scan);
  };
  for (const parameter of method.parameters) scan(parameter);
  if (method.body) scan(method.body);
  return found;
}

// An interface naming the type of a literal whose methods return the literal (`return this`).
function selfReturning(checker, literal, type, name) {
  const itself = member => member && type.symbol && member.symbol === type.symbol;
  let found = false;
  const members = [];
  for (const property of checker.getPropertiesOfType(type)) {
    if (!/^[A-Za-z_$][\w$]*$/u.test(property.name)) return undefined;
    const held = checker.getTypeOfSymbolAtLocation(property, literal);
    const signature = held.getCallSignatures()[0];
    const format = value => itself(value) ? name
      : checker.typeToString(value, literal, ts.TypeFormatFlags.NoTruncation);
    if (signature && !signature.typeParameters && itself(signature.getReturnType())) {
      found = true;
      const parameters = signature.parameters.map(parameter => {
        const declaration = parameter.valueDeclaration;
        if (!declaration || !ts.isIdentifier(declaration.name) || declaration.dotDotDotToken) return undefined;
        const optional = declaration.questionToken || declaration.initializer ? '?' : '';
        return `${declaration.name.text}${optional}: ${format(checker.getTypeOfSymbolAtLocation(parameter, literal))}`;
      });
      if (parameters.some(item => item === undefined)) return undefined;
      members.push(`${property.name}(${parameters.join(', ')}): ${name};`);
    } else {
      const text = format(held);
      // (A type too deep to write out, as one reaching the literal another way is.)
      if (/\bany\b/u.test(text)) return undefined;
      members.push(`${property.name}: ${text};`);
    }
  }
  return found ? { name, text: `interface ${name} { ${members.join(' ')} } ` } : undefined;
}

// The literal's methods that use `this`, when every member using it can be rewritten.
function receiverMethods(literal) {
  const methods = [];
  for (const property of literal.properties) {
    const value = ts.isPropertyAssignment(property) ? strip(property.initializer) : property;
    if (!(ts.isMethodDeclaration(value) || ts.isFunctionExpression(value) || ts.isAccessor(value))) continue;
    const uses = ownThis(value);
    if (!uses.length) continue;
    const name = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text;
    if (ts.isAccessor(value) || !name || !ts.isIdentifier(property.name) || PROTOCOL.has(name)
        || property.questionToken || value.asteriskToken || value.typeParameters || !value.body
        || ts.isFunctionExpression(value) && value.name
        || value.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === 'this')
        || uses.some(node => node.kind !== K.ThisKeyword)
        || literal.properties.filter(other => other.name && other.name.getText() === name).length > 1) return undefined;
    methods.push({ property, value, name, uses });
  }
  return methods;
}

// The assignments giving `self` its methods, as arrow functions over it.
function written(file, methods, self) {
  return methods.map(({ value, name, uses }) => {
    const start = value.parameters.pos - 1;
    const slice = (from, to) => {
      let text = file.text.slice(from, to);
      for (const node of [...uses].sort((a, b) => b.getStart(file) - a.getStart(file))) {
        const at = node.getStart(file);
        if (at >= from && node.end <= to) text = text.slice(0, at - from) + self + text.slice(node.end - from);
      }
      return text;
    };
    const async = value.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) ? 'async ' : '';
    const bodyStart = value.body.getStart(file);
    return `${self}.${name} = ${async}${slice(start, bodyStart)}=> ${slice(bodyStart, value.body.end)};`;
  });
}

// Whether something in `file` could call one of the methods `names` with another `this`.
function escapes(file, checker, program, names) {
  const library = type => {
    const declarations = type?.getSymbol()?.declarations;
    return Boolean(declarations?.length) && declarations.every(decl => program.isSourceFileDefaultLibrary(decl.getSourceFile()));
  };
  const holds = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const types = type.isUnion() ? type.types : [type];
    return types.some(part => !library(part) && checker.getPropertiesOfType(part).some(property => names.has(property.name)));
  };
  const called = node => {
    let use = node;
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
    return ts.isCallExpression(use.parent) && use.parent.expression === use;
  };
  const written = node => ts.isBinaryExpression(node.parent) && node.parent.left === node
    && node.parent.operatorToken.kind === K.EqualsToken;
  let found = false;
  (function visit(node) {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && names.has(node.name.text) && !called(node) && !written(node)
        && !library(checker.getNonNullableType(checker.getTypeAtLocation(node.expression)))) found = true;
    if (ts.isElementAccessExpression(node) && !called(node) && !written(node)) {
      const key = node.argumentExpression;
      if (ts.isStringLiteralLike(key) ? names.has(key.text) : holds(node.expression)) found = true;
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (node.dotDotDotToken ? holds(node.parent) : ts.isIdentifier(name) && names.has(name.text)) found = true;
    }
    // A destructuring assignment's pattern.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken && ts.isObjectLiteralExpression(node.left)
        && holds(node.right)) found = true;
    if ((ts.isSpreadAssignment(node) || ts.isSpreadElement(node)) && holds(node.expression)) found = true;
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments) {
      const callee = strip(node.expression);
      const copies = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        && ['Object', 'Reflect'].includes(callee.expression.text)
        && !['keys', 'freeze', 'is', 'seal', 'isFrozen', 'hasOwn'].includes(callee.name.text);
      const signature = checker.getResolvedSignature(node)?.getDeclaration();
      const lib = signature && program.isSourceFileDefaultLibrary(signature.getSourceFile()) || signature?.getSourceFile().isDeclarationFile;
      node.arguments.forEach((argument, index) => {
        if (copies && holds(argument)) found = true;
        // A built-in taking an object of methods (`new TransformStream({ ... })`).
        const parameter = lib && signature.parameters?.[Math.min(index, signature.parameters.length - 1)];
        if (parameter && holds(argument)
            && checker.getPropertiesOfType(checker.getNonNullableType(checker.getTypeAtLocation(parameter)))
              .some(property => names.has(property.name))) found = true;
      });
    }
    ts.forEachChild(node, visit);
  })(file);
  return found;
}
