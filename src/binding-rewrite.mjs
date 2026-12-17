// Local code the lowering takes in another form, written that way first: `var` declarations in
// functions (hoisted to one function-scoped `let`, or a `let` in place where nothing could tell
// the difference), destructuring assignments to existing targets (`[a, b] = [b, a]`,
// `({ x, y } = point)`), `for...of` and `for...in` heads that assign an existing target
// (`for (x of xs)`, `for (this.cur of xs)`, `for ([k, v] of map)`), and symbol index entry
// updates used as values (`const old = row[key]!++`). Each rewrite keeps JavaScript's evaluation
// order. The compiler edits the sources, builds the program again from the edited text
// (TypeScript checks it) and compiles that program; diagnostics point at the source as written.
import { resolve } from 'node:path';
import ts from 'typescript';
import { evaluatedTextsOf, setEvaluatedTexts } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { mapPosition } from './js-emit.mjs';
import { setRewrittenOrigin } from './js-lane.mjs';
import { applyEdits } from './source-edits.mjs';

const K = ts.SyntaxKind;
const NOTE = ' (in the code as the compiler rewrote it for its var declarations, destructuring assignments or loop heads)';
const VALUE_PLACES = 'a destructuring assignment is supported as a statement, a for-loop update of names, a declaration\'s'
  + ' initializer, a returned value or an arrow function\'s body';

const strip = node => {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
};
// The expression a parenthesized `node` stands for, and the node it is used as.
const outermost = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};
const isFunctionLike = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node)
  || ts.isSetAccessorDeclaration(node);
const isDestructuring = node => ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken
  && (ts.isArrayLiteralExpression(strip(node.left)) || ts.isObjectLiteralExpression(strip(node.left)));
const statementPlace = node => ts.isBlock(node.parent) || ts.isSourceFile(node.parent) || ts.isCaseClause(node.parent)
  || ts.isDefaultClause(node.parent) || ts.isModuleBlock(node.parent);

// A reference whose evaluation has no effects: a name, `this`, a literal, or a property or
// element read of those.
function pureReference(node) {
  node = strip(node);
  if (ts.isNonNullExpression(node)) return pureReference(node.expression);
  if (ts.isIdentifier(node) || node.kind === K.ThisKeyword || ts.isStringLiteral(node) || ts.isNumericLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isPropertyAccessExpression(node)) return !node.questionDotToken && pureReference(node.expression);
  if (ts.isElementAccessExpression(node)) return !node.questionDotToken && pureReference(node.expression) && pureReference(node.argumentExpression);
  return false;
}

// The parts of a destructuring assignment's pattern: `{ target, initializer, rest, key }`, where
// `key` is the property name node of an object pattern entry.
function patternParts(pattern) {
  pattern = strip(pattern);
  if (ts.isArrayLiteralExpression(pattern)) {
    return pattern.elements.map(element => {
      if (ts.isOmittedExpression(element)) return { omitted: true };
      if (ts.isSpreadElement(element)) return { target: strip(element.expression), rest: true };
      if (ts.isBinaryExpression(element) && element.operatorToken.kind === K.EqualsToken) {
        return { target: strip(element.left), initializer: element.right };
      }
      return { target: strip(element) };
    });
  }
  return pattern.properties.map(property => {
    if (ts.isSpreadAssignment(property)) return { target: strip(property.expression), rest: true };
    if (ts.isShorthandPropertyAssignment(property)) {
      return { target: property.name, initializer: property.objectAssignmentInitializer, key: property.name };
    }
    if (ts.isPropertyAssignment(property)) {
      const value = property.initializer;
      if (ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken) {
        return { target: strip(value.left), initializer: value.right, key: property.name };
      }
      return { target: strip(value), key: property.name };
    }
    return { unsupported: property };
  });
}

const isPattern = node => ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);

// The names a pattern assigns (its leaves), or undefined when one is not a name.
function leafNames(pattern) {
  const names = [];
  for (const part of patternParts(pattern)) {
    if (part.omitted) continue;
    if (part.unsupported) return undefined;
    if (isPattern(part.target)) {
      const inner = leafNames(part.target);
      if (!inner) return undefined;
      names.push(...inner);
    } else if (ts.isIdentifier(part.target)) names.push(part.target.text);
    else return undefined;
  }
  return names;
}

// Every default and computed key of a pattern.
function patternExpressions(pattern) {
  const found = [];
  for (const part of patternParts(pattern)) {
    if (part.initializer) found.push(part.initializer);
    if (part.key && ts.isComputedPropertyName(part.key)) found.push(part.key.expression);
    if (part.target && isPattern(part.target)) found.push(...patternExpressions(part.target));
  }
  return found;
}

// Whether `node` runs no code of the program and reads none of `names`: literals, names, and
// operators and property reads of those (no calls, assignments or functions).
function inert(node, names) {
  let ok = true;
  (function visit(child) {
    if (!ok) return;
    if (ts.isIdentifier(child) && names.has(child.text)
        && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) ok = false;
    else if (ts.isCallExpression(child) || ts.isNewExpression(child) || ts.isTaggedTemplateExpression(child)
        || isFunctionLike(child) || ts.isClassExpression(child) || ts.isAwaitExpression(child) || ts.isYieldExpression(child)
        || ts.isDeleteExpression(child)
        || ts.isBinaryExpression(child) && ts.isAssignmentOperator(child.operatorToken.kind)
        || (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child))
          && (child.operator === K.PlusPlusToken || child.operator === K.MinusMinusToken)) ok = false;
    else ts.forEachChild(child, visit);
  })(node);
  return ok;
}

function patternTargets(pattern) {
  const found = [];
  for (const part of patternParts(pattern)) {
    if (part.omitted || part.unsupported) continue;
    if (isPattern(part.target)) found.push(...patternTargets(part.target));
    else found.push(part.target);
  }
  return found;
}

export function rewriteBindings(program, entry, host, errorsOf, fail) {
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  let current = program;
  let changed = false;
  // Hoisted `var` symbols of the first program that may be read before they are assigned (their
  // `let` also accepts `undefined`), and those that cannot be a `let` in place.
  const unassigned = new Set();
  const hoisted = new Set();
  for (let round = 0; round < 12; round++) {
    const checker = current.getTypeChecker();
    const files = [...projectModules(current, checker, current.getSourceFile(entry.fileName))];
    for (;;) {
      const plan = collect(files, checker, fail, round === 0 ? { unassigned, hoisted } : undefined);
      if (!plan.edits.size) return changed ? current : undefined;
      for (const file of plan.edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
      const next = rebuild(current, host, plan.edits, evaluated);
      const errors = errorsOf(next);
      if (round === 0 && errors.length) {
        // A `let` read before it is assigned: its JavaScript `var` reads `undefined` there.
        let retry = false;
        for (const error of errors) {
          const symbol = plan.varAt(error);
          if (!symbol) continue;
          if (error.code === 2454 && !unassigned.has(symbol)) {
            unassigned.add(symbol);
            hoisted.add(symbol);
            retry = true;
          } else if ((error.code === 2448 || error.code === 2474 || error.code === 2454) && !hoisted.has(symbol)) {
            hoisted.add(symbol);
            retry = true;
          }
        }
        if (retry) continue;
      }
      if (errors.length) {
        throw new Error(errors.map(error => formatError(error) + NOTE).join('\n'));
      }
      current = next;
      changed = true;
      break;
    }
  }
  throw new Error('the compiler could not finish rewriting var declarations and destructuring assignments');
}

function formatError(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return 'TS' + diagnostic.code + ': ' + message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1}: TS${diagnostic.code}: ${message}`;
}

export function rebuild(program, host, edits, evaluated) {
  const texts = new Map();
  for (const [file, list] of edits) {
    texts.set(resolve(file.fileName), { ...applyEdits(file.text, list), source: file, origin: file.fileName });
  }
  if (process.env.TS_TO_RUST_DUMP_REWRITE) for (const item of texts.values()) process.stderr.write(`--- ${item.origin}\n${item.text}\n`);
  const rewrittenHost = Object.create(host);
  rewrittenHost.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const rewritten = texts.get(resolve(fileName));
    if (!rewritten) return program.getSourceFile(fileName) ?? host.getSourceFile(fileName, languageVersion, onError, shouldCreate);
    rewritten.sourceFile ??= ts.createSourceFile(fileName, rewritten.text, languageVersion, true, ts.ScriptKind.TS);
    setRewrittenOrigin(rewritten.sourceFile, rewritten);
    return rewritten.sourceFile;
  };
  rewrittenHost.readFile = fileName => texts.get(resolve(fileName))?.text ?? program.getSourceFile(fileName)?.text ?? host.readFile(fileName);
  rewrittenHost.fileExists = fileName => texts.has(resolve(fileName)) || Boolean(program.getSourceFile(fileName)) || host.fileExists(fileName);
  const options = { ...program.getCompilerOptions(), noUnusedLocals: false, noUnusedParameters: false };
  const rewritten = ts.createProgram({ rootNames: program.getRootFileNames(), options, host: rewrittenHost, oldProgram: program });
  // Modules still run at compile time from their text as written.
  setEvaluatedTexts(rewritten, new Map([...evaluated].map(([fileName, text]) => [rewritten.getSourceFile(fileName)?.fileName ?? fileName, text])));
  return rewritten;
}

// The edits of one round: each file's list, and `varAt(diagnostic)`, the hoisted `var` symbol a
// diagnostic of the rebuilt program names (first round only).
function collect(files, checker, fail, vars) {
  const edits = new Map();
  const places = [];
  for (const file of files) {
    const list = [];
    let count = 0;
    const fresh = base => {
      let name;
      do name = `${base}${count++}`; while (file.identifiers?.has(name));
      return name;
    };
    const context = { file, checker, fail, fresh, list, text: node => node.getText(file) };
    if (vars) hoistVars(context, vars, places);
    // Other rewrites of a module whose `var` declarations change wait for the next round.
    if (!list.length) (function visit(node) {
      if (rewriteNode(context, node)) return;
      ts.forEachChild(node, visit);
    })(file);
    if (list.length) edits.set(file, list);
  }
  const varAt = diagnostic => {
    if (!diagnostic.file || diagnostic.start === undefined) return undefined;
    const item = places.find(place => resolve(place.file.fileName) === resolve(diagnostic.file.fileName));
    if (!item) return undefined;
    const map = applyEdits(item.file.text, edits.get(item.file) ?? []).map;
    const token = ts.getTokenAtPosition(item.file, mapPosition({ map }, diagnostic.start));
    if (!ts.isIdentifier(token)) return undefined;
    const symbol = checker.getSymbolAtLocation(token);
    return item.symbols.has(symbol) ? symbol : undefined;
  };
  return { edits, varAt };
}

// Rewrites `node` if it is one of the forms; true when its text is replaced (its children are
// rewritten in a later round).
function rewriteNode(context, node) {
  // Module code runs no statements but declarations (the lowering reports them).
  if (node.parent && ts.isSourceFile(node.parent) && !ts.isVariableStatement(node) && !isFunctionLike(node) && !ts.isClassDeclaration(node)
      && !ts.isModuleDeclaration(node) && !ts.isExportAssignment(node)) return true;
  if (isDestructuring(node)) return destructuringAssignment(context, node);
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
    loopHead(context, node);
    return false;
  }
  if (symbolUpdate(context, node)) return true;
  return false;
}

// ---- Destructuring assignments ------------------------------------------------------------------

function destructuringAssignment(context, node) {
  const { fail, text, list } = context;
  const use = outermost(node);
  const parent = use.parent;
  const replace = (target, replacement) => list.push({ start: target.getStart(context.file), end: target.end, text: replacement });
  if (ts.isExpressionStatement(parent)) {
    const { statements } = lowerDestructuring(context, node, false);
    replace(parent, `{ ${statements.join(' ')} }`);
    return true;
  }
  if (ts.isReturnStatement(parent)) {
    const { statements, value } = lowerDestructuring(context, node, true);
    const body = `${statements.join(' ')} return ${value};`;
    replace(parent, statementPlace(parent) ? body : `{ ${body} }`);
    return true;
  }
  if (ts.isArrowFunction(parent) && parent.body === use) {
    const { statements, value } = lowerDestructuring(context, node, true);
    replace(use, `{ ${statements.join(' ')} return ${value}; }`);
    return true;
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isVariableStatement(parent.parent.parent)
      && statementPlace(parent.parent.parent) && !ts.isSourceFile(parent.parent.parent.parent)) {
    const statement = parent.parent.parent;
    const declarations = parent.parent.declarations;
    const index = declarations.indexOf(parent);
    const keyword = parent.parent.flags & ts.NodeFlags.Const ? 'const' : 'let';
    const { statements, value } = lowerDestructuring(context, node, true);
    const before = declarations.slice(0, index).map(item => text(item));
    const own = `${text(parent.name)}${parent.type ? ': ' + text(parent.type) : ''} = ${value}`;
    const after = declarations.slice(index + 1).map(item => text(item));
    replace(statement, [before.length ? `${keyword} ${before.join(', ')};` : '', ...statements,
      `${keyword} ${[own, ...after].join(', ')};`].filter(Boolean).join(' '));
    return true;
  }
  // In a for-loop head, also as one operand of a comma expression there.
  let head = use;
  while (ts.isBinaryExpression(head.parent) && head.parent.operatorToken.kind === K.CommaToken) head = outermost(head.parent);
  if (ts.isForStatement(head.parent) && (head.parent.incrementor === head || head.parent.initializer === head)) {
    loopAssignment(context, node, head.parent, head);
    return true;
  }
  fail(node, VALUE_PLACES);
}

// `[a, b] = [b, a + b]` as a for-loop update or initializer: a comma expression through
// temporaries typed as their targets, declared before the loop.
function loopAssignment(context, node, loop, head) {
  const { fail, text, fresh, list, file } = context;
  const source = strip(node.right);
  const pattern = strip(node.left);
  const parts = ts.isArrayLiteralExpression(pattern) ? patternParts(pattern) : [];
  if (!ts.isArrayLiteralExpression(source) || source.elements.some(ts.isSpreadElement)
      || !parts.length || parts.some(part => part.omitted || part.rest || part.initializer || !part.target || !ts.isIdentifier(part.target))) {
    fail(node, 'a destructuring assignment in a for-loop head assigns names from an array literal ([a, b] = [b, a + b])');
  }
  let outer = loop;
  while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
  if (!statementPlace(outer)) fail(node, 'a destructuring assignment in a for-loop head needs the loop in a block');
  // Every element runs first, in order (also those past the pattern), then each name takes its own.
  const temps = source.elements.map(element => ts.isOmittedExpression(element) ? undefined : fresh('element'));
  // Typed as their targets (`typeof a`, or the declared type of a name the loop declares).
  const typeOf = target => {
    const symbol = context.checker.getSymbolAtLocation(target);
    const declaration = symbol?.valueDeclaration;
    if (declaration && loop.initializer && declaration.pos >= loop.initializer.pos && declaration.end <= loop.initializer.end) {
      return context.checker.typeToString(context.checker.getTypeOfSymbol(symbol), outer, ts.TypeFormatFlags.NoTruncation);
    }
    return `typeof ${text(target)}`;
  };
  const declarations = temps.map((temp, index) => temp && (parts[index]
    ? `let ${temp}: ${typeOf(parts[index].target)};` : `let ${temp}: unknown;`)).filter(Boolean);
  const steps = temps.map((temp, index) => temp && `${temp} = ${text(source.elements[index])}`).filter(Boolean);
  parts.forEach((part, index) => steps.push(`${text(part.target)} = ${temps[index] ?? 'undefined'}`));
  list.push({ start: outer.getStart(file), end: outer.getStart(file), text: declarations.join(' ') + ' ' });
  const use = outermost(node);
  list.push({ start: use.getStart(file), end: use.end, text: use === head ? steps.join(', ') : `(${steps.join(', ')})` });
}

// The statements that perform `pattern = source` and, when `needValue`, the expression for the
// assignment's value (the source).
function lowerDestructuring(context, node, needValue) {
  const statements = [];
  const value = assignPattern(context, strip(node.left), { node: strip(node.right), text: context.text(node.right) }, statements, needValue);
  return { statements, value };
}

// `source`: { node, text, temp? }. Appends the statements for `pattern = source` and returns the
// text of the source's value (when `needValue`).
function assignPattern(context, pattern, source, statements, needValue) {
  const { fail, fresh, text, checker } = context;
  const parts = patternParts(pattern);
  const unsupported = parts.find(part => part.unsupported);
  if (unsupported) fail(unsupported.unsupported, 'a destructuring assignment pattern takes names, fields, elements and defaults');
  const array = ts.isArrayLiteralExpression(pattern);
  // `[a, b] = [b, a]`: the literal's elements run first, then each target takes its element.
  if (array && ts.isArrayLiteralExpression(source.node) && !source.node.elements.some(ts.isSpreadElement)) {
    const elements = literalSources(context, pattern, source.node, statements);
    assignElements(context, parts, elements, statements);
    return needValue ? `[${flatten(elements)}]` : undefined;
  }
  const names = leafNames(pattern);
  const leaves = new Set(names ?? []);
  // Names only, with defaults that run no code: one binding pattern of fresh names, then each
  // name in order (nothing can observe the order).
  if (names && patternExpressions(pattern).every(item => inert(item, leaves))) {
    let from = source.text;
    if (needValue && !source.temp) {
      from = fresh('value');
      statements.push(`const ${from} = ${source.text};`);
    }
    const assigned = [];
    const binding = bindingPattern(context, pattern, assigned);
    statements.push(`const ${binding} = ${from};`);
    for (const [target, temp] of assigned) statements.push(`${target} = ${temp};`);
    return needValue ? from : undefined;
  }
  // Otherwise, one element or field at a time, as JavaScript does.
  for (const target of patternTargets(pattern)) {
    if (!pureReference(target)) fail(target, 'a destructuring assignment target must be a name, or a field or element of a name or this');
  }
  const type = source.type ?? checker.getNonNullableType(checker.getTypeAtLocation(source.node));
  if (array && !(checker.isArrayType(type) || checker.isTupleType(type))) {
    fail(source.node, 'destructuring an iterable other than an array into fields, elements or defaults that run code is unsupported');
  }
  let from = source.text;
  if (!source.temp) {
    from = fresh('value');
    statements.push(`const ${from} = ${source.text};`);
  }
  // The type of an element or field, for a nested pattern.
  const partType = (index, key) => {
    let found;
    if (!array) found = key && checker.getTypeOfPropertyOfType(type, key);
    else if (checker.isTupleType(type)) found = checker.getTypeArguments(type)[index];
    else found = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    return found && checker.getNonNullableType(found);
  };
  const step = (part, read, index, key) => {
    if (part.initializer || isPattern(part.target)) {
      const temp = fresh('element');
      statements.push(`const ${temp} = ${read};`);
      let held = temp;
      if (part.initializer) {
        held = fresh('element');
        statements.push(`const ${held} = ${temp} === undefined ? (${text(part.initializer)}) : ${temp};`);
      }
      if (isPattern(part.target)) {
        const inner = partType(index, key);
        if (!inner) fail(part.target, 'the type of this destructured part is unknown');
        assignPattern(context, part.target, { text: held, temp: true, type: inner }, statements, false);
      } else statements.push(`${text(part.target)} = ${held};`);
    } else statements.push(`${text(part.target)} = ${read};`);
  };
  parts.forEach((part, index) => {
    if (part.omitted) return;
    if (array) {
      if (part.rest) {
        if (isPattern(part.target)) {
          const temp = fresh('rest');
          statements.push(`const ${temp} = ${from}.slice(${index});`);
          assignPattern(context, part.target, { text: temp, temp: true, type: checker.getNonNullableType(checker.isTupleType(type)
            ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? type : type) }, statements, false);
        } else statements.push(`${text(part.target)} = ${from}.slice(${index});`);
        return;
      }
      step(part, `${from}[${index}]`, index);
      return;
    }
    if (part.rest) fail(part.target, 'object rest in a destructuring assignment to fields or elements is unsupported');
    let read;
    const key = ts.isComputedPropertyName(part.key) ? undefined : ts.isIdentifier(part.key) ? part.key.text : part.key.text;
    if (ts.isIdentifier(part.key)) read = `${from}.${part.key.text}`;
    else if (ts.isComputedPropertyName(part.key)) {
      const computed = fresh('key');
      statements.push(`const ${computed} = ${text(part.key.expression)};`);
      read = `${from}[${computed}]`;
    } else read = `${from}[${text(part.key)}]`;
    step(part, read, undefined, key);
  });
  return needValue ? from : undefined;
}

// The sources of an array pattern's elements from an array literal: each element in a const (a
// nested literal under a nested array pattern expands in place), in the literal's order.
function literalSources(context, pattern, literal, statements) {
  const { fresh, text } = context;
  const parts = patternParts(pattern);
  return literal.elements.map((element, index) => {
    if (ts.isOmittedExpression(element)) return { undefined: true };
    const part = parts[index];
    const inner = strip(element);
    if (part && !part.rest && !part.initializer && part.target && ts.isArrayLiteralExpression(part.target)
        && ts.isArrayLiteralExpression(inner) && !inner.elements.some(ts.isSpreadElement)) {
      return { elements: literalSources(context, part.target, inner, statements), node: inner };
    }
    const temp = fresh('element');
    statements.push(`const ${temp} = ${text(element)};`);
    return { temp, node: element };
  });
}

const flatten = elements => elements.map(item => item.undefined ? 'undefined' : item.elements ? `[${flatten(item.elements)}]` : item.temp).join(', ');
const sourceText = item => item === undefined || item.undefined ? 'undefined' : item.elements ? `[${flatten(item.elements)}]` : item.temp;

function assignElements(context, parts, elements, statements) {
  const { fresh, text } = context;
  parts.forEach((part, index) => {
    if (part.omitted) return;
    if (part.rest) {
      const rest = `[${flatten(elements.slice(index))}]`;
      if (isPattern(part.target)) {
        const temp = fresh('rest');
        statements.push(`const ${temp} = ${rest};`);
        assignPattern(context, part.target, { node: part.target, text: temp, temp: true,
          type: context.checker.getTypeAtLocation(part.target) }, statements, false);
      } else statements.push(`${text(part.target)} = ${rest};`);
      return;
    }
    const item = elements[index];
    if (item?.elements && isPattern(part.target) && ts.isArrayLiteralExpression(part.target)) {
      assignElements(context, patternParts(part.target), item.elements, statements);
      return;
    }
    let value = sourceText(item);
    if (part.initializer) {
      if (item === undefined || item.undefined) value = `(${text(part.initializer)})`;
      else if (item.temp) value = `${item.temp} === undefined ? (${text(part.initializer)}) : ${item.temp}`;
    }
    if (isPattern(part.target)) {
      let temp = item?.temp;
      if (!temp || part.initializer) {
        temp = fresh('element');
        statements.push(`const ${temp} = ${value};`);
      }
      assignPattern(context, part.target, { node: item?.node ?? part.initializer, text: temp, temp: true }, statements, false);
    } else statements.push(`${text(part.target)} = ${value};`);
  });
}

// The binding pattern of fresh names mirroring an assignment pattern of names; `assigned`
// collects [name, fresh name] in the pattern's order.
function bindingPattern(context, pattern, assigned) {
  const { fresh, text } = context;
  const leaf = target => {
    if (isPattern(target)) return bindingPattern(context, target, assigned);
    const temp = fresh('part');
    assigned.push([text(target), temp]);
    return temp;
  };
  const parts = patternParts(pattern);
  if (ts.isArrayLiteralExpression(pattern)) {
    return `[${parts.map(part => part.omitted ? '' : part.rest ? `...${leaf(part.target)}`
      : leaf(part.target) + (part.initializer ? ` = ${text(part.initializer)}` : '')).join(', ')}${parts.at(-1)?.omitted ? ',' : ''}]`;
  }
  return `{ ${parts.map(part => part.rest ? `...${leaf(part.target)}`
    : `${text(part.key)}: ${leaf(part.target)}${part.initializer ? ` = ${text(part.initializer)}` : ''}`).join(', ')} }`;
}

// ---- Loop heads -----------------------------------------------------------------------------

// `for (x of xs)`, `for (this.cur of xs)`, `for ([k, v] of map)`, `for (o.key in dict)`: a fresh
// const binding, assigned to the target at the start of each step.
function loopHead(context, loop) {
  const { fresh, text, list, file } = context;
  const head = strip(loop.initializer);
  // `for (key in dict)` assigns a local name itself.
  if (ts.isForInStatement(loop) && ts.isIdentifier(head)) return;
  let binding;
  let assignment;
  const names = isPattern(head) ? leafNames(head) : undefined;
  if (isPattern(head) && names && patternExpressions(head).every(item => inert(item, new Set(names)))) {
    const assigned = [];
    binding = bindingPattern(context, head, assigned);
    assignment = assigned.map(([target, temp]) => `${target} = ${temp};`).join(' ');
  } else {
    binding = fresh('entry');
    assignment = isPattern(head) ? `(${text(head)} = ${binding});` : `${text(head)} = ${binding};`;
  }
  list.push({ start: loop.initializer.getStart(file), end: loop.initializer.end, text: `const ${binding}` });
  if (ts.isBlock(loop.statement)) {
    const open = loop.statement.getStart(file) + 1;
    list.push({ start: open, end: open, text: ` ${assignment}` });
  } else {
    list.push({ start: loop.statement.getStart(file), end: loop.statement.getStart(file), text: `{ ${assignment} ` });
    list.push({ start: loop.statement.end, end: loop.statement.end, text: ' }' });
  }
}

// ---- Symbol index entry updates used as values ----------------------------------------------

// `const old = row[key]!++`, `x = (row[key] += 2)`, `return ++row[key]!`: the update as a
// statement (which the lowering takes) and the value read from the entry (a prefix or compound
// update's value is the entry it stores) or, for a postfix update, its old numeric value.
function symbolUpdate(context, node) {
  const { checker, text, fresh, list, file } = context;
  let access;
  let postfix = false;
  if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
    if (node.operator !== K.PlusPlusToken && node.operator !== K.MinusMinusToken) return false;
    access = node.operand;
    postfix = ts.isPostfixUnaryExpression(node);
  } else if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.EqualsToken) {
    access = node.left;
  } else return false;
  access = strip(access);
  while (ts.isNonNullExpression(access) || ts.isParenthesizedExpression(access)) access = access.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken) return false;
  const key = checker.getTypeAtLocation(access.argumentExpression);
  if (!(key.flags & ts.TypeFlags.ESSymbolLike)) return false;
  const receiver = checker.getNonNullableType(checker.getTypeAtLocation(access.expression));
  if (checker.isArrayType(receiver) || checker.isTupleType(receiver)) return false;
  const use = outermost(node);
  const parent = use.parent;
  if (ts.isExpressionStatement(parent)) return false;
  // Where the update's statement can run first: the whole initializer, returned value or
  // assigned value of a statement whose other parts are names.
  let statement;
  if (ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isVariableStatement(parent.parent.parent)
      && parent.parent.declarations.length === 1 && statementPlace(parent.parent.parent) && !ts.isSourceFile(parent.parent.parent.parent)) {
    statement = parent.parent.parent;
  } else if (ts.isReturnStatement(parent) || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken
      && parent.right === use && ts.isIdentifier(strip(parent.left)) && ts.isExpressionStatement(outermost(parent).parent)) {
    statement = ts.isReturnStatement(parent) ? parent : outermost(parent).parent;
  } else return false;
  if (!pureReference(access.expression) || !pureReference(access.argumentExpression)) return false;
  const before = [];
  let value;
  if (postfix) {
    value = fresh('old');
    before.push(`const ${value} = Number(${text(access)});`);
  }
  const updated = ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)
    ? `${text(node.operand)}${node.operator === K.PlusPlusToken ? '++' : '--'}`
    : text(node);
  before.push(`${updated};`);
  if (!postfix) {
    const type = checker.getTypeAtLocation(node);
    value = type.flags & ts.TypeFlags.Undefined || type.isUnion() && type.types.some(item => item.flags & ts.TypeFlags.Undefined)
      ? text(access) : `${text(access)}!`;
  }
  const block = !statementPlace(statement);
  list.push({ start: statement.getStart(file), end: statement.getStart(file), text: `${block ? '{ ' : ''}${before.join(' ')} ` });
  list.push({ start: use.getStart(file), end: use.end, text: value });
  if (block) list.push({ start: statement.end, end: statement.end, text: ' }' });
  return true;
}

// ---- var declarations -------------------------------------------------------------------------

// `var` in a function: a `let` in place when nothing could tell (one declaration, every use after
// it in its block, no closure capturing a loop's binding), else one `let` at the top of the
// function (`let x: T;`, also accepting `undefined` where it may be read before it is assigned)
// and assignments where the declarations were.
function hoistVars(context, { unassigned, hoisted }, places) {
  const { file, checker, text, list } = context;
  const symbols = new Set();
  const functions = [];
  (function visit(node) {
    if (isFunctionLike(node) && node.body && ts.isBlock(node.body)) functions.push(node);
    ts.forEachChild(node, visit);
  })(file);
  for (const fn of functions) {
    // The var declaration lists of the function itself (not of nested functions).
    const lists = [];
    (function visit(node) {
      if (node !== fn.body && (isFunctionLike(node) || ts.isClassLike(node))) return;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) lists.push(node);
      ts.forEachChild(node, visit);
    })(fn.body);
    if (!lists.length) continue;
    const declared = new Map();
    for (const declarationList of lists) {
      for (const declaration of declarationList.declarations) {
        for (const name of bindingNames(declaration.name)) {
          const symbol = checker.getSymbolAtLocation(name);
          if (!declared.has(symbol)) declared.set(symbol, { names: [], declarations: [] });
          declared.get(symbol).names.push(name);
        }
      }
    }
    const references = new Map([...declared.keys()].map(symbol => [symbol, []]));
    (function visit(node) {
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        references.get(symbol)?.push(node);
      }
      ts.forEachChild(node, visit);
    })(fn);
    // symbol -> 'here' (a `let` in place) or 'before' (a `let` declared before its for loop).
    const inPlace = new Map();
    for (const [symbol, { names }] of declared) {
      symbols.add(symbol);
      if (symbol.declarations.some(declaration => ts.isParameter(declaration))) continue;
      const mode = !hoisted.has(symbol) && names.length === 1 && symbol.declarations.length === 1
        && inPlaceLet(names[0], references.get(symbol), fn);
      if (mode) inPlace.set(symbol, mode);
    }
    // A list stays in place only as a whole.
    for (const declarationList of lists) {
      const symbols = declarationList.declarations.flatMap(declaration => bindingNames(declaration.name))
        .map(name => checker.getSymbolAtLocation(name));
      if (!symbols.every(symbol => inPlace.has(symbol))) symbols.forEach(symbol => inPlace.delete(symbol));
      else if (symbols.some(symbol => inPlace.get(symbol) === 'before')) symbols.forEach(symbol => inPlace.set(symbol, 'before'));
    }
    const hoistedHere = [];
    for (const [symbol, { names }] of declared) {
      if (inPlace.has(symbol) || symbol.declarations.some(declaration => ts.isParameter(declaration))) continue;
      const declaration = symbol.declarations.find(item => ts.isVariableDeclaration(item) && item.type)
        ?? symbol.declarations.find(item => ts.isBindingElement(item) || ts.isVariableDeclaration(item));
      let type = declaration && ts.isVariableDeclaration(declaration) && declaration.type ? text(declaration.type)
        : checker.typeToString(checker.getTypeOfSymbol(symbol), fn.body, ts.TypeFormatFlags.NoTruncation);
      const early = unassigned.has(symbol) || closureBefore(references.get(symbol), names, fn);
      if (early) type = `${/=>/u.test(type) ? `(${type})` : type} | undefined`;
      hoistedHere.push(`let ${names[0].text}: ${type};`);
    }
    for (const declarationList of lists) {
      const all = declarationList.declarations.flatMap(declaration => bindingNames(declaration.name));
      if (all.every(name => inPlace.has(checker.getSymbolAtLocation(name)))) {
        // Lists whose every name stays in place become `let` lists, or `const` ones when nothing
        // assigns them again.
        const owner = declarationList.parent;
        const constant = all.every(name => !references.get(checker.getSymbolAtLocation(name)).some(use => use !== name && isWrite(use)))
          && (ts.isForInStatement(owner) || ts.isForOfStatement(owner) || declarationList.declarations.every(item => item.initializer));
        if (inPlace.get(checker.getSymbolAtLocation(all[0])) === 'before') {
          // `for (var i = 0; ...)` read after the loop: `let i = 0; for (; ...)`.
          let outer = owner;
          while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
          list.push({ start: outer.getStart(file), end: outer.getStart(file),
            text: `let ${declarationList.declarations.map(item => text(item)).join(', ')}; ` });
          list.push({ start: declarationList.getStart(file), end: declarationList.end, text: '' });
          continue;
        }
        const keyword = declarationList.getFirstToken(file);
        list.push({ start: keyword.getStart(file), end: keyword.end, text: constant ? 'const' : 'let' });
        continue;
      }
      varAssignments(context, declarationList);
    }
    if (hoistedHere.length) {
      let at = fn.body.getStart(file) + 1;
      // A derived constructor declares after its `super(...)` call.
      const first = fn.body.statements[0];
      if (ts.isConstructorDeclaration(fn) && first && ts.isExpressionStatement(first) && ts.isCallExpression(first.expression)
          && first.expression.expression.kind === K.SuperKeyword) at = first.end;
      list.push({ start: at, end: at, text: ` ${hoistedHere.join(' ')}`, order: -1 });
    }
  }
  places.push({ file, symbols });
}

// Whether a name is assigned or updated there (also as a destructuring target or loop head).
function isWrite(use) {
  let node = use;
  for (;;) {
    const parent = node.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isSpreadElement(parent)
        || ts.isSpreadAssignment(parent) || ts.isArrayLiteralExpression(parent)
        || ts.isPropertyAssignment(parent) && parent.initializer === node
        || ts.isShorthandPropertyAssignment(parent) && parent.name === node || ts.isObjectLiteralExpression(parent)
        || ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.left === node
          && (ts.isArrayLiteralExpression(parent.parent) || ts.isPropertyAssignment(parent.parent))) {
      node = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind) && parent.left === node) {
      return node === use || isDestructuring(parent);
    }
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)) return node === use;
    if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === node) return true;
    return false;
  }
}

function bindingNames(name) {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : bindingNames(element.name));
}

// Whether a `let` where the `var` is declared behaves the same: every use is inside the
// declaration's block (or loop) and after the declaration, and, when the declaration is inside a
// loop of the function, it has an initializer (a `let` starts each step as `undefined`) and no
// nested function uses it (a `let` gives each step its own binding).
function inPlaceLet(name, uses, fn) {
  const declarationList = ts.findAncestor(name, ts.isVariableDeclarationList);
  const declaration = ts.findAncestor(name, ts.isVariableDeclaration);
  const owner = declarationList.parent;
  const loopHead = ts.isForStatement(owner) || ts.isForInStatement(owner) || ts.isForOfStatement(owner);
  let scope;
  if (loopHead) scope = owner;
  else if (ts.isVariableStatement(owner) && ts.isBlock(owner.parent)) scope = owner.parent;
  else return false;
  let inLoop = loopHead;
  for (let node = owner.parent; node && node !== fn; node = node.parent) {
    if (ts.isIterationStatement(node, false)) inLoop = true;
  }
  if (inLoop && !declaration.initializer && !ts.isForInStatement(owner) && !ts.isForOfStatement(owner)) return false;
  const fits = (region, looped) => uses.every(use => use === name
    || use.pos >= region.pos && use.end <= region.end && use.pos >= declarationList.end && !(looped && enclosingFunction(use) !== fn));
  if (fits(scope, inLoop)) return 'here';
  // A for loop's `var` also read after the loop: declared just before it, in its block, when no
  // loop around that block repeats the declaration for a closure to tell apart.
  if (!ts.isForStatement(owner)) return false;
  let outer = owner;
  while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
  if (!ts.isBlock(outer.parent)) return false;
  let outerLoop = false;
  for (let node = outer.parent; node && node !== fn; node = node.parent) {
    if (ts.isIterationStatement(node, false)) outerLoop = true;
  }
  return fits(outer.parent, outerLoop) ? 'before' : false;
}

const enclosingFunction = node => ts.findAncestor(node.parent, isFunctionLike);

// Whether a nested function uses the variable before (in the source) its first assignment: it
// may read `undefined`, which TypeScript does not report.
function closureBefore(uses, names, fn) {
  const assigned = names.filter(name => {
    const declaration = ts.findAncestor(name, ts.isVariableDeclaration);
    const owner = declaration?.parent?.parent;
    return declaration?.initializer || owner && (ts.isForInStatement(owner) || ts.isForOfStatement(owner));
  }).map(name => name.pos);
  for (const use of uses) {
    let node = use;
    while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
    if (ts.isBinaryExpression(node.parent) && node.parent.left === node && ts.isAssignmentOperator(node.parent.operatorToken.kind)) {
      assigned.push(use.pos);
    }
  }
  const first = Math.min(...assigned);
  return uses.some(use => use.pos < first && !names.includes(use) && enclosingFunction(use) !== fn);
}

// The declarations of a hoisted `var` list as assignments where they were.
function varAssignments(context, declarationList) {
  const { text, list, file } = context;
  const assignments = declarationList.declarations.filter(declaration => declaration.initializer)
    .map(declaration => ts.isIdentifier(declaration.name) ? `${text(declaration.name)} = ${text(declaration.initializer)}`
      : `(${patternText(text, declaration.name)} = ${text(declaration.initializer)})`);
  const owner = declarationList.parent;
  if (ts.isForStatement(owner)) {
    list.push({ start: declarationList.getStart(file), end: declarationList.end, text: assignments.join(', ') });
    return;
  }
  if (ts.isForInStatement(owner) || ts.isForOfStatement(owner)) {
    const [declaration] = declarationList.declarations;
    list.push({ start: declarationList.getStart(file), end: declarationList.end,
      text: ts.isIdentifier(declaration.name) ? text(declaration.name) : patternText(text, declaration.name) });
    return;
  }
  const statement = owner;
  list.push({ start: statement.getStart(file), end: statement.end,
    text: statementPlace(statement) ? assignments.map(item => `${item};`).join(' ')
      : `{ ${assignments.map(item => `${item};`).join(' ')} }` });
}

// A binding pattern as the assignment pattern of the same names.
function patternText(text, name) {
  if (ts.isIdentifier(name)) return text(name);
  if (ts.isArrayBindingPattern(name)) {
    return `[${name.elements.map(element => ts.isOmittedExpression(element) ? ''
      : `${element.dotDotDotToken ? '...' : ''}${patternText(text, element.name)}${element.initializer ? ` = ${text(element.initializer)}` : ''}`).join(', ')}]`;
  }
  return `{ ${name.elements.map(element => {
    if (element.dotDotDotToken) return `...${patternText(text, element.name)}`;
    const value = patternText(text, element.name) + (element.initializer ? ` = ${text(element.initializer)}` : '');
    return element.propertyName ? `${text(element.propertyName)}: ${value}` : value;
  }).join(', ')} }`;
}
