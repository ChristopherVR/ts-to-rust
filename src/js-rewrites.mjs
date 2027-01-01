// Source forms the JavaScript lane does not read, written as forms it does:
//
// - object patterns, in declarations and parameters, as reads of the value's properties into
//   names, in the pattern's order, each default applied to the value just read;
// - functions written inline in `module.exports = { ... }`, as function declarations the object
//   names;
// - calls of functions a constant table holds under two keys, as a choice between the functions
//   (src/js-tables.mjs);
// - calls of a helper that merges objects, as object spreads (src/js-merges.mjs).
//
// Anything whose rewrite could behave differently is left as it is, for the lane to refuse.
// Every replacement keeps the number of lines, so diagnostics name the original line.
import ts from 'typescript';
import { keyedMethodEdits } from './js-keys.mjs';
import { mergeEdits } from './js-merges.mjs';
import { tableEdits } from './js-tables.mjs';

const K = ts.SyntaxKind;

// The rewritten text of a module, or undefined when nothing changes.
export function lowerSource(file, text) {
  let current = text;
  let counter = 0;
  // Each round rewrites the outermost forms; forms nested in them are found by the next.
  for (let round = 0; round < 8; round++) {
    const source = ts.createSourceFile(file, current, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const edits = [...patternEdits(source, () => counter++), ...round ? [] : exportedFunctionEdits(source),
      ...round ? [] : tableEdits(source, { readsCall }), ...round ? [] : keyedMethodEdits(source),
      ...mergeEdits(source)];
    if (!edits.length) break;
    edits.sort((a, b) => a.pos - b.pos || a.end - b.end);
    let result = '';
    let cursor = 0;
    for (const edit of edits) {
      if (edit.pos < cursor) continue;
      const lines = string => string.split('\n').length - 1;
      result += current.slice(cursor, edit.pos) + edit.text
        + '\n'.repeat(Math.max(0, lines(current.slice(edit.pos, edit.end)) - lines(edit.text))) + (edit.then ?? '');
      cursor = edit.end;
    }
    current = result + current.slice(cursor);
  }
  return current === text ? undefined : current;
}

// Destructuring `undefined` or `null` throws a TypeError whose message names the pattern,
// which property reads do not reproduce; an array pattern iterates its value, which index reads
// reproduce for an array only (not a string, a Map or a generator). The position and reason of a
// value a pattern takes apart whose inferred type in the emitted module `text` does not allow
// the reads, or undefined.
export function refusedDestructured(file, text) {
  if (!text.includes('__tsr_s') && !text.includes('__tsr_a')) return undefined;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const empty = type => type.kind === K.UndefinedKeyword || ts.isLiteralTypeNode(type) && type.literal.kind === K.NullKeyword
    || ts.isUnionTypeNode(type) && type.types.some(empty);
  const array = type => ts.isArrayTypeNode(type) || ts.isTupleTypeNode(type)
    || ts.isParenthesizedTypeNode(type) && array(type.type)
    || ts.isTypeOperatorNode(type) && type.operator === K.ReadonlyKeyword && array(type.type)
    || ts.isUnionTypeNode(type) && type.types.every(array);
  let found;
  let reason = 'destructuring a value that may be undefined or null is unsupported';
  (function visit(node) {
    if (found) return;
    const name = (ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)
      ? node.name.text : '';
    if (/^__tsr_[sa]\d+$/u.test(name) && (node.questionToken || node.type && empty(node.type))) found = node;
    else if (/^__tsr_a\d+$/u.test(name) && !(node.type && array(node.type))) {
      found = node;
      reason = 'an array pattern of a value not proved to be an array is unsupported';
    } else ts.forEachChild(node, visit);
  })(source);
  return found && { ...source.getLineAndCharacterOfPosition(found.getStart(source)), reason };
}

// A pattern this rewrite reproduces: names and nested patterns, with plain keys in an object
// pattern, and in an array pattern (whose value must prove to be an array, see
// `refusedDestructured`) a rest element that is a name.
function plainPattern(pattern) {
  if (ts.isArrayBindingPattern(pattern)) {
    return pattern.elements.every(element => ts.isOmittedExpression(element)
      || (!element.dotDotDotToken || ts.isIdentifier(element.name))
        && (ts.isIdentifier(element.name) || plainPattern(element.name)));
  }
  return ts.isObjectBindingPattern(pattern) && pattern.elements.every(element => !element.dotDotDotToken
    && (!element.propertyName || ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName)
      || ts.isNumericLiteral(element.propertyName))
    && (ts.isIdentifier(element.name) || element.propertyName && plainPattern(element.name)));
}

// The names a pattern this rewrite reproduces binds.
function patternNames(pattern) {
  return pattern.elements.flatMap(element => ts.isOmittedExpression(element) ? []
    : ts.isIdentifier(element.name) ? [element.name.text] : patternNames(element.name));
}

function patternEdits(source, next) {
  const text = source.text;
  const edits = [];
  // `__tsr_s` names hold the values patterns take apart, `__tsr_h` ones a read a default tests.
  const fresh = (prefix = '__tsr_s') => {
    let name = prefix + next();
    while (source.identifiers.has(name)) name = prefix + next();
    return name;
  };
  const written = node => text.slice(node.getStart(source), node.end);
  // `[name, value]` declarators reading `pattern` out of the value `from` names.
  const reads = (pattern, from, declarators) => {
    const array = ts.isArrayBindingPattern(pattern);
    for (const [index, element] of pattern.elements.entries()) {
      if (ts.isOmittedExpression(element)) continue;
      if (array && element.dotDotDotToken) {
        declarators.push([element.name.text, `${from}.slice(${index})`]);
        continue;
      }
      const key = element.propertyName ?? element.name;
      const read = array ? `${from}[${index}]` : ts.isIdentifier(key) ? `${from}.${key.text}` : `${from}[${written(key)}]`;
      let value = read;
      if (element.initializer) {
        const held = fresh('__tsr_h');
        declarators.push([held, read]);
        value = `${held} === undefined ? ${written(element.initializer)} : ${held}`;
      }
      if (ts.isIdentifier(element.name)) declarators.push([element.name.text, value]);
      else {
        const held = fresh(holds(element.name));
        declarators.push([held, value]);
        reads(element.name, held, declarators);
      }
    }
  };
  // The prefix of the name holding a value a pattern takes apart.
  const holds = pattern => ts.isArrayBindingPattern(pattern) ? '__tsr_a' : '__tsr_s';
  const declare = (keyword, pattern, initializer) => {
    const declarators = [];
    const value = written(initializer);
    let from = value;
    // A `require` returns its module's one exports object each time, so it can be read once
    // per property. Other values are held, so that `refusedSource` can check their type.
    const direct = ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression) && initializer.expression.text === 'require';
    if (!direct || ts.isArrayBindingPattern(pattern)) {
      from = fresh(holds(pattern));
      declarators.push([from, value]);
    }
    reads(pattern, from, declarators);
    return declarators.map(([name, read]) => `${keyword} ${name} = ${read};`).join(' ');
  };
  (function visit(node) {
    if (ts.isVariableStatement(node) && !node.modifiers?.length
        && (ts.isBlock(node.parent) || ts.isSourceFile(node.parent) || ts.isCaseOrDefaultClause(node.parent))) {
      const list = node.declarationList;
      const patterns = list.declarations.filter(declaration => !ts.isIdentifier(declaration.name));
      if (patterns.length && patterns.every(declaration => declaration.initializer && plainPattern(declaration.name))) {
        const keyword = list.flags & ts.NodeFlags.Const ? 'const' : list.flags & ts.NodeFlags.Let ? 'let' : 'var';
        const statements = list.declarations.map(declaration => ts.isIdentifier(declaration.name) ? `${keyword} ${written(declaration)};`
          : declare(keyword, declaration.name, declaration.initializer));
        edits.push({ pos: node.getStart(source), end: node.end, text: statements.join(' ') });
        return;
      }
    }
    if (ts.isFunctionLike(node) && node.body && parameterPatterns(node)) {
      const bound = [];
      const statements = node.parameters.flatMap(parameter => {
        if (ts.isIdentifier(parameter.name)) return [];
        const name = fresh(holds(parameter.name));
        bound.push({ parameter, name });
        const declarators = [];
        reads(parameter.name, name, declarators);
        return declarators.map(([item, read]) => `var ${item} = ${read};`);
      });
      for (const { parameter, name } of bound) {
        edits.push({ pos: parameter.name.getStart(source), end: parameter.name.end, text: name });
      }
      if (ts.isArrowFunction(node) && node.parameters.length === 1 && !node.getChildren(source).some(child => child.kind === K.OpenParenToken)) {
        return;
      }
      if (ts.isBlock(node.body)) {
        const open = node.body.getStart(source) + 1;
        edits.push({ pos: open, end: open, text: ' ' + statements.join(' ') });
      } else {
        const start = node.body.getStart(source);
        edits.push({ pos: start, end: start, text: `{ ${statements.join(' ')} return ` });
        edits.push({ pos: node.body.end, end: node.body.end, text: '; }' });
      }
      return;
    }
    ts.forEachChild(node, visit);
  })(source);
  return edits;
}

// Whether every pattern parameter of `fn` can be bound by statements at the start of its body:
// no later default could read one of its names first, and no function of the body is declared
// with one of them.
function parameterPatterns(fn) {
  const patterns = fn.parameters.filter(parameter => !ts.isIdentifier(parameter.name));
  if (!patterns.length) return false;
  const first = fn.parameters.indexOf(patterns[0]);
  if (patterns.some(parameter => parameter.dotDotDotToken || !plainPattern(parameter.name))) return false;
  if (fn.parameters.slice(first + 1).some(parameter => parameter.initializer)) return false;
  const names = new Set(patterns.flatMap(parameter => patternNames(parameter.name)));
  return !(ts.isBlock(fn.body) && fn.body.statements.some(statement => ts.isFunctionDeclaration(statement) && names.has(statement.name?.text)));
}

// Whether a function reads the `this`, `super` or `arguments` of the call.
function readsCall(fn) {
  let found = false;
  (function visit(node) {
    if (found || node !== fn && ts.isFunctionLike(node) && !ts.isArrowFunction(node) || ts.isClassLike(node)) return;
    if (node.kind === K.ThisKeyword || node.kind === K.SuperKeyword || ts.isMetaProperty(node)
        || ts.isIdentifier(node) && node.text === 'arguments') found = true;
    else ts.forEachChild(node, visit);
  })(fn);
  return found;
}

// `module.exports = { f(x) {...}, g: x => x }` as `function f(x) {...}` declarations (which
// are hoisted, as nothing can tell) and `module.exports = { f: f, g: g }`.
function exportedFunctionEdits(source) {
  const text = source.text;
  const edits = [];
  for (const statement of source.statements) {
    const assignment = ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
      && statement.expression.operatorToken.kind === K.EqualsToken && statement.expression;
    if (!assignment || assignment.left.getText(source) !== 'module.exports' || !ts.isObjectLiteralExpression(assignment.right)) continue;
    for (const property of assignment.right.properties) {
      const name = property.name && ts.isIdentifier(property.name) ? property.name.text : undefined;
      const method = ts.isMethodDeclaration(property) && !property.modifiers?.length && !property.asteriskToken ? property : undefined;
      // (A `function` expression the lane reads where it is.)
      const value = ts.isPropertyAssignment(property) && ts.isArrowFunction(property.initializer)
        && !property.initializer.modifiers?.length ? property.initializer : undefined;
      const fn = method ?? value;
      // The name must be free: a declaration of it would capture the module's other uses.
      if (!name || !fn || readsCall(fn) || used(source, name, property.name)) continue;
      const parameters = fn.parameters.length ? text.slice(fn.parameters[0].getStart(source), fn.parameters.at(-1).end) : '';
      const body = text.slice(fn.body.getStart(source), fn.body.end);
      const declaration = `function ${name}(${parameters}) ${ts.isBlock(fn.body) ? body : `{ return ${body}; }`}`;
      const lines = body.split('\n').length - 1;
      edits.push({ pos: property.getStart(source), end: property.end, text: `${name}: ${name}` + '\n'.repeat(lines) });
      edits.push({ pos: source.end, end: source.end, text: `\n${declaration}` });
    }
  }
  return edits;
}

// Whether a module-level function called `name` would be seen by code already there: a
// module-level declaration of the name, or a use of it that no function or block around binds.
function used(source, name, except) {
  let found = false;
  (function visit(node) {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === name && node !== except) {
      const parent = node.parent;
      const key = ts.isPropertyAccessExpression(parent) && parent.name === node
        || (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent)
          || ts.isSetAccessorDeclaration(parent)) && parent.name === node
        || ts.isBindingElement(parent) && parent.propertyName === node;
      if (!key && !boundAround(node, name)) found = true;
    }
    ts.forEachChild(node, visit);
  })(source);
  return found;
}

// Whether a function, block or catch clause around `node` declares `name`.
function boundAround(node, name) {
  const binds = pattern => ts.isIdentifier(pattern) ? pattern.text === name
    : pattern.elements.some(element => !ts.isOmittedExpression(element) && binds(element.name));
  for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      if (scope.parameters.some(parameter => binds(parameter.name))) return true;
    } else if (ts.isCatchClause(scope)) {
      if (scope.variableDeclaration && binds(scope.variableDeclaration.name)) return true;
    }
    if (ts.isBlock(scope) && scope.statements.some(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name
        || ts.isVariableStatement(statement) && statement.declarationList.declarations.some(item => binds(item.name)))) return true;
  }
  return false;
}
