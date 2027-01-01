// lib.dom node types for trees @xmldom/xmldom builds (docs/modules/javascript-packages.md, "lib.dom
// types for xmldom trees").
//
// A program may type the trees xmldom builds with the DOM's own interfaces (`Element`,
// `Document`, `Node`, ...), casting what `DOMParser` returns (`as unknown as Document`). Node.js
// has no DOM: at run time every such value is an xmldom object. When xmldom is compiled from
// source, each reference to one of these lib.dom types in the program's modules names the
// compiled xmldom class instead, so the checker verifies every member the program uses against
// the class that runs, and the values are xmldom's classes in the generated code. Nothing else
// can hold such a type: a cast of another value to it is a cast through `unknown` to another
// type, which fails at conversion.
//
// lib.dom sometimes promises more than xmldom's classes declare: a member present that xmldom may
// leave `null` or `undefined` (an `Element`'s `childNodes` is the `Node` prototype's `null` until
// the parser sets it), or a more precise class (`attributes[0]` is an `Attr`; xmldom keeps the
// nodes of every list as `Node`). Where the program relies on that promise and the checker
// finds the class does not make it, the expression gets the assertion the program's own types
// already made: `!`, `as Attr`, or a test that stops the program (`domAssertions`). Lists of
// nodes are walked by index, as xmldom's iterators walk them (`listEdits`). Any other difference
// is a conversion error.
import ts from 'typescript';
import { mapPosition } from './js-emit.mjs';

export const XMLDOM = '@xmldom/xmldom';

// lib.dom interface -> the @xmldom/xmldom class its objects are.
const CLASSES = new Map([
  ['Node', 'Node'],
  ['ParentNode', 'Node'],
  ['ChildNode', 'Node'],
  ['Element', 'Element'],
  ['Document', 'Document'],
  ['XMLDocument', 'Document'],
  ['Attr', 'Attr'],
  ['CharacterData', 'CharacterData'],
  ['Text', 'Text'],
  ['Comment', 'Comment'],
  ['CDATASection', 'CDATASection'],
  ['ProcessingInstruction', 'ProcessingInstruction'],
  ['DocumentFragment', 'DocumentFragment'],
  ['DocumentType', 'DocumentType'],
  ['NamedNodeMap', 'NamedNodeMap'],
  ['NodeList', 'NodeList'],
  ['NodeListOf', 'NodeList'],
  ['HTMLCollection', 'NodeList'],
  ['HTMLCollectionOf', 'NodeList'],
]);
const LISTS = new Set(['NodeList', 'NodeListOf', 'HTMLCollection', 'HTMLCollectionOf', 'NamedNodeMap']);

const PREFIX = '__tsr_dom_';
const isDomLib = file => /(^|[\\/])lib\.dom(\.iterable)?\.d\.ts$/iu.test(file.fileName);

// Whether a declaration is lib.dom's of a type xmldom's classes stand for.
export const isDomNode = node => (ts.isInterfaceDeclaration(node) || ts.isVariableDeclaration(node)) && ts.isIdentifier(node.name)
  && CLASSES.has(node.name.text) && isDomLib(node.getSourceFile());

// The lib.dom interface a type reference names, or undefined.
function domName(checker, name) {
  let symbol = checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (!symbol || !CLASSES.has(symbol.escapedName.toString())) return undefined;
  const declarations = symbol.declarations ?? [];
  return declarations.length && declarations.every(declaration => isDomLib(declaration.getSourceFile()))
    ? symbol.escapedName.toString() : undefined;
}

const isDomSymbol = symbol => Boolean(symbol?.declarations?.length)
  && symbol.declarations.every(declaration => isDomLib(declaration.getSourceFile()));

// The xmldom class the objects of a lib.dom type are, going up from an interface xmldom has no
// class of its own for (`HTMLElement` is an `Element`), or undefined.
function domClass(checker, type) {
  const symbol = type.symbol;
  if (!isDomSymbol(symbol)) return undefined;
  const name = CLASSES.get(symbol.escapedName.toString());
  if (name) return name;
  if (!type.isClassOrInterface()) return undefined;
  for (const base of checker.getBaseTypes(type)) {
    const inherited = domClass(checker, base);
    if (inherited) return inherited;
  }
  return undefined;
}

// A list of nodes: { list, element }, the xmldom classes of the list and of what it holds.
function domList(checker, type) {
  if (!isDomSymbol(type.symbol) || !LISTS.has(type.symbol.escapedName.toString())) return undefined;
  const held = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  const element = held && domClass(checker, held);
  return element && { list: CLASSES.get(type.symbol.escapedName.toString()), element };
}

// xmldom's lists are walked with their own iterator, which compiled classes do not have: it reads
// `length` and the element at the next index each time. The uses that walk one are written so.
function listEdits(checker, file, used) {
  const edits = [];
  const helpers = new Map();
  const listOf = node => domList(checker, checker.getNonNullableType(checker.getTypeAtLocation(node)));
  const strictList = node => domList(checker, checker.getTypeAtLocation(node)) ?? castConstant(node)?.list;
  // `const items = list as Iterable<Element>`, whose uses walk the list.
  const castConstant = node => {
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && !declaration.type && declaration.initializer
      && declaration.parent.flags & ts.NodeFlags.Const && declaration.getSourceFile() === file ? uncast(declaration.initializer) : undefined;
  };
  // `list as Iterable<Element>`: the list, whose cast its walk leaves out.
  const uncast = node => {
    let value = node;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (!ts.isAsExpression(value) || !ts.isTypeReferenceNode(value.type) || !ts.isIdentifier(value.type.typeName)
        || !['Iterable', 'ArrayLike'].includes(value.type.typeName.text) || value.type.typeArguments?.length !== 1) return undefined;
    let held = value.expression;
    while (ts.isAsExpression(held) && held.type.kind === ts.SyntaxKind.UnknownKeyword || ts.isParenthesizedExpression(held)) held = held.expression;
    const list = strictList(held);
    const element = list && domClass(checker, checker.getTypeFromTypeNode(value.type.typeArguments[0]));
    return element && list.element === element ? { list, start: held.end, end: value.end } : undefined;
  };
  // `element?.childNodes ?? []`: the list, or no nodes.
  const optionalList = node => {
    let value = node;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (!ts.isBinaryExpression(value) || value.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken
        || !ts.isArrayLiteralExpression(value.right) || value.right.elements.length) return undefined;
    const list = listOf(value.left);
    return list && { list, value };
  };
  const helper = ({ list, element }, mapped, optional) => {
    used.add(list);
    used.add(element);
    const name = `${PREFIX}${optional ? 'optional_' : ''}${mapped ? 'map' : 'items'}_${list}_${element}`;
    const [from, to] = [PREFIX + list, PREFIX + element];
    const none = optional ? ' if (list === null || list === undefined) return [];' : '';
    helpers.set(name, mapped
      ? `function ${name}<R>(list: ${from} | null | undefined, make: (node: ${to}, index: number) => R): R[] {${none}`
        + ` const made: R[] = []; for (let i = 0; i < list!.length; i++) made.push(make(list![i]! as ${to}, i)); return made; }`
      : `function ${name}(list: ${from} | null | undefined): ${to}[] {${none}`
        + ` const items: ${to}[] = []; for (let i = 0; i < list!.length; i++) items.push(list![i]! as ${to}); return items; }`);
    return name;
  };
  const around = (node, before, after) => {
    edits.push({ start: node.getStart(file), end: node.getStart(file), text: before, order: -1 });
    edits.push({ start: node.end, end: node.end, text: after, order: 1 });
  };
  let loops = 0;
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && !node.type && node.initializer && node.parent.flags & ts.NodeFlags.Const) {
      const cast = uncast(node.initializer);
      if (cast) edits.push({ start: cast.start, end: cast.end, text: '' });
    }
    if (ts.isSpreadElement(node)) {
      const optional = optionalList(node.expression);
      const cast = uncast(node.expression);
      const list = optional?.list ?? cast?.list ?? strictList(node.expression);
      if (cast) edits.push({ start: cast.start, end: cast.end, text: '' });
      if (list) around(node.expression, helper(list, false, Boolean(optional)) + '(', ')');
      if (optional) edits.push({ start: optional.value.left.end, end: optional.value.end, text: '' });
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'from'
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Array'
        && checker.getSymbolAtLocation(node.expression.expression)?.declarations?.every(declaration => declaration.getSourceFile().isDeclarationFile)
        && (node.arguments.length === 1 || node.arguments.length === 2) && !node.arguments.some(ts.isSpreadElement)) {
      const optional = optionalList(node.arguments[0]);
      const cast = uncast(node.arguments[0]);
      const list = optional?.list ?? cast?.list ?? strictList(node.arguments[0]);
      if (cast) edits.push({ start: cast.start, end: cast.end, text: '' });
      if (list) edits.push({ start: node.expression.getStart(file), end: node.expression.end, text: helper(list, node.arguments.length === 2, Boolean(optional)) });
      if (optional) edits.push({ start: optional.value.left.end, end: optional.value.end, text: '' });
    } else if (ts.isForOfStatement(node) && !node.awaitModifier && ts.isVariableDeclarationList(node.initializer)) {
      const list = strictList(node.expression);
      if (list) {
        used.add(list.element);
        const [held, at] = [`${PREFIX}list${++loops}`, `${PREFIX}at${loops}`];
        const head = node.initializer.getText(file);
        edits.push({ start: node.initializer.getStart(file), end: node.expression.getStart(file), text: `let ${held} = ` });
        edits.push({ start: node.expression.end, end: node.statement.getStart(file), order: 1,
          text: `, ${at} = 0; ${at} < ${held}!.length; ) { ${head} = ${held}![${at}++]! as ${PREFIX}${list.element}; ` });
        edits.push({ start: node.end, end: node.end, text: ' }', order: 2 });
        // (The declaration was copied: a type it names is not rewritten there.)
        visit(node.expression);
        visit(node.statement);
        return;
      }
    }
    ts.forEachChild(node, visit);
  })(file);
  if (helpers.size) edits.push({ start: file.text.length, end: file.text.length, text: '\n' + [...helpers.values()].join('\n') + '\n' });
  return edits;
}

// Edits naming the xmldom classes in place of the lib.dom types, for the program's modules
// (`files`, checked by `program` with the DOM library). Returns { edits: Map<SourceFile, edit[]>,
// classes: Set<string>, named: Map<SourceFile, Set<string>> }, empty when no module names one.
export function domTypeEdits(program, files) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  const classes = new Set();
  const named = new Map();
  for (const file of files) {
    const own = [];
    const used = new Set();
    (function visit(node) {
      if (ts.isTypeReferenceNode(node) || ts.isExpressionWithTypeArguments(node)) {
        const name = ts.isTypeReferenceNode(node) ? node.typeName : node.expression;
        const dom = ts.isIdentifier(name) && domName(checker, name);
        if (dom) {
          const target = CLASSES.get(dom);
          used.add(target);
          // `NodeListOf<ChildNode>`: xmldom's NodeList takes no type argument.
          const whole = Boolean(node.typeArguments) && ts.isTypeReferenceNode(node);
          own.push({ start: name.getStart(file), end: whole ? node.end : name.end, text: PREFIX + target });
          if (whole) return;
        }
      }
      ts.forEachChild(node, visit);
    })(file);
    const lists = listEdits(checker, file, used);
    // (A type named in a cast that is left out is not renamed there.)
    const kept = own.filter(edit => !lists.some(cut => !cut.text && cut.start <= edit.start && edit.end <= cut.end));
    own.splice(0, own.length, ...kept, ...lists);
    if (!own.length) continue;
    own.push(...importEdit(used));
    for (const name of used) classes.add(name);
    edits.set(file, own);
    named.set(file, used);
  }
  return { edits, classes, named };
}

// The import of the xmldom classes `names` a module needs beside those it already imports.
export function importEdit(names, imported = new Set()) {
  const added = [...names].filter(name => !imported.has(name)).sort().map(name => `${name} as ${PREFIX}${name}`);
  return added.length ? [{ start: 0, end: 0, text: `import type { ${added.join(', ')} } from '${XMLDOM}';\n`, order: -1e9 }] : [];
}

// Diagnostics where a value may be missing, or is not of the class or type needed.
const RECEIVER = new Set([18047, 18048, 18049, 2531, 2532, 2533]);
const MEMBER = new Set([2339, 2551, 2550]);
const VALUE = new Set([2345, 2322, 2769, 2740, 2739, 2741, 2412, 2375, 2379, 2464, 2538, 7053]);

// The innermost node whose text is exactly start..end (the outermost of nodes sharing it).
function nodeAt(file, start, end) {
  let node = ts.getTokenAtPosition(file, start);
  while (node.parent && !ts.isSourceFile(node.parent) && node.parent.getStart(file) >= start && node.parent.end <= end) node = node.parent;
  if (node.getStart(file) === start && node.end === end) return node;
  // (An arrow function with a block body is reported up to the end of its first line.)
  for (let made = node; made && made.getStart(file) === start; made = made.parent) if (ts.isArrowFunction(made)) return made;
  return undefined;
}

// The expressions whose value a diagnostic at `node` finds unfit.
function subjects(node, code) {
  const { parent } = node;
  const accessed = part => ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part);
  // `{ [node.localName]: value }`: the key.
  if (ts.isComputedPropertyName(node)) return [node.expression];
  if (RECEIVER.has(code)) return accessed(parent) && parent.expression === node && parent.questionDotToken || !ts.isExpression(node) ? [] : [node];
  // `const { localName } = node`: the value taken apart.
  const taken = ts.isBindingElement(node) ? node : parent;
  if (ts.isBindingElement(taken) && ts.isObjectBindingPattern(taken.parent) && ts.isVariableDeclaration(taken.parent.parent)) {
    const { initializer } = taken.parent.parent;
    return initializer ? [initializer] : [];
  }
  if (MEMBER.has(code)) return ts.isPropertyAccessExpression(parent) && parent.name === node ? [parent.expression] : [];
  // A whole call no overload takes: any of its arguments.
  if (ts.isCallExpression(node) && code === 2769) return [...node.arguments];
  // (`new Map<string, Element>([[name, root]])` is reported at `Map`.)
  if (code === 2769 && (accessed(node) && ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) return [...parent.arguments ?? []];
  if (code === 2769 && ts.isIdentifier(node) && ts.isPropertyAccessExpression(parent) && parent.name === node
      && ts.isCallExpression(parent.parent)) return [...parent.parent.arguments];
  if ((ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) {
    return parent.initializer ? [parent.initializer] : [];
  }
  if (ts.isShorthandPropertyAssignment(node)) return [node.name];
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node) return [parent.right];
  // (TypeScript reports a returned value at the `return` keyword.)
  const returned = ts.isReturnStatement(node) ? node : node.kind === ts.SyntaxKind.ReturnKeyword ? parent : undefined;
  if (returned) return returned.expression ? [returned.expression] : [];
  // `table[node.localName]`: the key.
  if (code === 7053 && ts.isElementAccessExpression(node)) return [node.argumentExpression];
  return ts.isExpression(node) ? [node] : [];
}

// The parts of an expression its value can be, and what an array, an object, a collection or a
// function it makes holds or returns, where the program leaves the type to be inferred (also
// through a constant's initializer and a function's results: `const pair = [a.value, b.value]`).
// `inferred` collects those whose own type gave the type of the place they are in.
function results(node, checker, inferred, seen = new Set()) {
  if (seen.has(node)) return [];
  seen.add(node);
  const inner = part => results(part, checker, inferred, seen);
  const infers = part => {
    const found = inner(part);
    for (const value of found) inferred.add(value);
    return found;
  };
  if (ts.isParenthesizedExpression(node) || ts.isSpreadElement(node)) return inner(node.expression);
  if (ts.isAsExpression(node) && ts.isConstTypeReference(node.type)) return inner(node.expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(element => inner(ts.isSpreadElement(element) ? element.expression : element));
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap(property => ts.isPropertyAssignment(property) ? inner(property.initializer)
      : ts.isShorthandPropertyAssignment(property) ? [property.name] : ts.isSpreadAssignment(property) ? inner(property.expression) : []);
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node.type ? [] : returns(node).flatMap(inner);
  if (ts.isIdentifier(node)) {
    // (A constant of one node or string is asserted where it is read: one that is missing stops
    // JavaScript only there, where a catch clause may see it.)
    const made = !plainValue(checker.getTypeAtLocation(node)) && inferredConstant(node, checker);
    return made ? [node, ...infers(made)] : [node];
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Set', 'Map'].includes(node.expression.text)
      && !node.typeArguments && node.arguments?.length === 1) return infers(node.arguments[0]);
  if (ts.isCallExpression(node)) return [node, ...(node.typeArguments ? [] : made(node, checker).flatMap(infers))];
  if (ts.isConditionalExpression(node)) return [...inner(node.whenTrue), ...inner(node.whenFalse)];
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
    return [...inner(node.right), ...inner(node.left)];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return inner(node.right);
  return [node];
}

const isLibrary = symbol => Boolean(symbol?.declarations?.length)
  && symbol.declarations.every(declaration => declaration.getSourceFile().isDeclarationFile);

// What the result of a call is made of: the values an array method's callback gives or its array
// holds, or those a function of the program without a written result type returns.
function made(call, checker) {
  const { expression } = call;
  if (ts.isPropertyAccessExpression(expression)) {
    const name = expression.name.text;
    const [first, second] = call.arguments;
    if (name === 'map' || name === 'flatMap' || name === 'from' || ['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse', 'concat', 'at', 'find'].includes(name)) {
      if (isLibrary(checker.getSymbolAtLocation(expression.name))) {
        if (name === 'map' || name === 'flatMap') return first ? [first] : [];
        if (name === 'from') return second ? [second] : first ? [first] : [];
        return name === 'concat' ? [expression.expression, ...call.arguments] : [expression.expression];
      }
    }
  }
  const declaration = checker.getResolvedSignature(call)?.declaration;
  return declaration && !declaration.type && !declaration.getSourceFile().isDeclarationFile && declaration.body && !declaration.asteriskToken
    && !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async)
    && (ts.isFunctionDeclaration(declaration) || ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration) || ts.isMethodDeclaration(declaration))
    ? returns(declaration) : [];
}

// The expressions a function returns.
function returns(made) {
  if (!ts.isBlock(made.body)) return [made.body];
  const found = [];
  (function visit(node) {
    if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  })(made.body);
  return found;
}

// The initializer of the constant a name reads, where its type is inferred.
function inferredConstant(name, checker) {
  let symbol = ts.isShorthandPropertyAssignment(name.parent) ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  return declaration && ts.isVariableDeclaration(declaration) && !declaration.type && ts.isVariableDeclarationList(declaration.parent)
    && declaration.parent.flags & ts.NodeFlags.Const && !declaration.getSourceFile().isDeclarationFile ? declaration.initializer : undefined;
}

const members = type => type.isUnion() ? type.types : [type];
const EMPTY = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
// Whether a type is of nodes or strings (or missing ones), not of something that holds them.
const plainValue = type => members(type).every(part => part.flags & (EMPTY | ts.TypeFlags.StringLike)
  || [...CLASSES.values()].includes(part.symbol?.escapedName.toString())) && members(type).some(part => !(part.flags & EMPTY));
const allows = (type, flag) => members(type).some(part => part.flags & (flag | ts.TypeFlags.Any | ts.TypeFlags.Unknown));

// The type of an expression where it is used (a shorthand property's name: of the property).
function typeAt(checker, node) {
  return checker.getTypeAtLocation(ts.isShorthandPropertyAssignment(node.parent) ? node.parent : node);
}

// The type of a link of an optional chain that goes on (`a?.b` in `a?.b.c`) when the chain gets
// there: without the `undefined` of one that stopped before.
function chained(checker, node) {
  if (!ts.isOptionalChain(node)) return undefined;
  if (ts.isCallExpression(node)) {
    const signature = checker.getResolvedSignature(node);
    return signature && checker.getReturnTypeOfSignature(signature);
  }
  const symbol = ts.isPropertyAccessExpression(node) && checker.getSymbolAtLocation(node.name);
  return symbol ? checker.getTypeOfSymbolAtLocation(symbol, node) : undefined;
}

// The assertions the diagnostics of rewritten program modules ask for, where the program's own
// types (`original`, its checker with lib.dom) promise what the xmldom class does not (`checker`,
// the rewritten program's). `rewrittenFile(file)` gives a rewritten file's { source, map }.
// `made` (source -> Map of key -> assertion) holds those of earlier rounds and gains the new
// ones. Returns whether it changed; other diagnostics are left for the caller to report.
export function domAssertions(diagnostics, { original, checker, rewrittenFile, made, files = [] }) {
  let changed = false;
  const assert = (source, node, assertion) => {
    if (!made.has(source)) made.set(source, new Map());
    const own = made.get(source);
    const key = `${node.getStart(source)}:${node.end}`;
    const before = own.get(key);
    if (before && Object.keys(assertion).every(name => before[name] === assertion[name])) return;
    own.set(key, { node, ...before, ...assertion });
    changed = true;
  };
  // The values cast through `unknown` (`node.ownerDocument as unknown as Node`), which no
  // diagnostic names: the cast keeps the value, so its type must be the one the program sees.
  const erased = files.flatMap(file => {
    const found = [];
    (function visit(node) {
      if (ts.isAsExpression(node) && node.type.kind === ts.SyntaxKind.UnknownKeyword && ts.isAsExpression(node.parent)) found.push(node.expression);
      ts.forEachChild(node, visit);
    })(file);
    return found.map(node => ({ file, node }));
  });
  for (const { file, node: cast, code, start, length } of [...diagnostics, ...erased]) {
    if (!file || !cast && !(RECEIVER.has(code) || MEMBER.has(code) || VALUE.has(code))) continue;
    if (!rewrittenFile(file)) continue;
    const node = cast ?? nodeAt(file, start, start + length);
    if (!node) continue;
    // The program's own node a rewritten one came from; an assertion made earlier is looked through.
    const own = part => {
      const file = part.getSourceFile();
      const rewritten = rewrittenFile(file);
      if (!rewritten) return undefined;
      const { source } = rewritten;
      const from = mapPosition(rewritten, part.getStart(file));
      const end = mapPosition(rewritten, part.end - 1) + 1;
      let found = nodeAt(source, from, end);
      if (found && ts.isShorthandPropertyAssignment(found)) found = found.name;
      if (found?.kind === part.kind && found.getText(source).length === end - from) return [found, part];
      return ts.isParenthesizedExpression(part) || ts.isAsExpression(part) || ts.isNonNullExpression(part)
        || ts.isCallExpression(part) && part.arguments.length === 1 && part.expression.getText(file).startsWith(PREFIX + 'defined_')
        ? own(ts.isCallExpression(part) ? part.arguments[0] : part.expression) : undefined;
    };
    const inferred = new Set();
    for (const part of cast ? [cast] : subjects(node, code).flatMap(subject => results(subject, checker, inferred))) {
      const pair = own(part);
      if (!pair) continue;
      const [mine, theirs] = pair;
      const source = mine.getSourceFile();
      const promised = !cast && RECEIVER.has(code) && chained(original, mine) || typeAt(original, mine);
      const given = typeAt(checker, theirs);
      if (promised.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) continue;
      const classes = [...new Set(members(promised).map(item => domClass(original, item)).filter(Boolean))];
      if (cast && !classes.length) continue;
      // What the place the value goes to takes stays (`const root: Element | null = document.documentElement`):
      // the program tests for it there.
      const place = cast || inferred.has(part) ? undefined : checker.getContextualType(theirs);
      const expects = flag => allows(promised, flag) || Boolean(place && allows(place, flag));
      const present = members(given).filter(item => !(item.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
      if (classes.length === 1 && present.length === 1 && present[0].symbol?.escapedName.toString() !== classes[0]
          && [...CLASSES.values()].includes(present[0].symbol?.escapedName.toString())) {
        const missing = [[ts.TypeFlags.Null, ' | null'], [ts.TypeFlags.Undefined, ' | undefined']]
          .filter(([flag]) => allows(given, flag) && expects(flag)).map(([, text]) => text).join('');
        assert(source, mine, { as: classes[0], missing });
      }
      const lost = [ts.TypeFlags.Null, ts.TypeFlags.Undefined].map(flag => allows(given, flag) && !expects(flag));
      const kept = [ts.TypeFlags.Null, ts.TypeFlags.Undefined].map(flag => allows(given, flag) && expects(flag));
      if ((lost[0] || lost[1]) && !kept[0] && !kept[1]) assert(source, mine, { present: true });
      // Only one of the two was promised: the other stops the program.
      else if (lost[1] && kept[0] || lost[0] && kept[1]) {
        const text = classes.length === 1 ? PREFIX + classes[0] : present.length === 1 && present[0].flags & ts.TypeFlags.String ? 'string' : undefined;
        if (text) assert(source, mine, { defined: text, promised: lost[1] ? 'null' : 'undefined' });
      }
    }
  }
  return changed;
}

// The edits making the assertions, for one module: those of inner expressions inside those of the
// expressions around them.
export function assertionEdits(source, own) {
  const edits = [];
  const helpers = new Map();
  const sorted = [...own.values()].sort((a, b) => (a.node.end - a.node.getStart(source)) - (b.node.end - b.node.getStart(source)));
  const classes = new Set();
  sorted.forEach(({ node, as, missing, present, defined, promised }, depth) => {
    let [before, after] = ['', ''];
    if (as) {
      classes.add(as);
      // (`null` and `undefined` stay in the type of a value that may be missing.)
      [before, after] = ['(', `${present ? '!' : ''} as ${PREFIX}${as}${present ? '' : defined ? ' | null | undefined' : missing})`];
    } else if (present) after = '!';
    if (defined) {
      const name = `${PREFIX}defined_${promised}_${defined.replace(PREFIX, '')}`;
      const other = promised === 'null' ? 'undefined' : 'null';
      if (defined !== 'string') classes.add(defined.replace(PREFIX, ''));
      helpers.set(name, `function ${name}(value: ${defined} | null | undefined): ${defined} | ${promised} {`
        + ` if (value === ${other}) throw new TypeError('a value the DOM types declare never ${other} is ${other}'); return value; }`);
      [before, after] = [`${name}(${before}`, `${after})`];
    }
    const start = node.getStart(source);
    if (ts.isShorthandPropertyAssignment(node.parent)) edits.push({ start, end: node.end, text: `${node.text}: ${before}${node.text}` });
    else if (before) edits.push({ start, end: start, text: before, order: -2 - depth });
    if (after) edits.push({ start: node.end, end: node.end, text: after, order: -1e6 + depth });
  });
  if (helpers.size) edits.push({ start: source.text.length, end: source.text.length, text: '\n' + [...helpers.values()].join('\n') + '\n', order: 1 });
  return { edits, classes };
}

// Why a lib.dom node type (`Element`, `Document | null`, ...) has no compiled type, or undefined
// for other types: the program does not compile xmldom, whose objects such types would name.
export function domTypeNote(type) {
  const parts = type.isUnion() ? type.types : [type];
  const dom = parts.map(part => part.aliasSymbol ?? part.symbol).find(symbol => symbol && CLASSES.has(symbol.escapedName.toString())
    && symbol.declarations?.length && symbol.declarations.every(declaration => isDomLib(declaration.getSourceFile())));
  return dom && ` (lib.dom's ${dom.escapedName.toString()}: Node.js has no DOM, so its objects are those of ${XMLDOM}, which needs --compile-package ${XMLDOM})`;
}
