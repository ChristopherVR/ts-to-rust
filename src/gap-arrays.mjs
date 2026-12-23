// Arrays written at any index, wherever they are held (see docs/language/arrays.md#any-index).
//
// `board.scores[i] = v` with `i` known only at run time replaces an element, appends one, leaves
// gaps before it, or (for `-1`, `1.5`, `NaN`) sets a plain property. A dense array holds only the
// first two. src/holes.mjs and src/index-writes.mjs give the rest to arrays confined to a local, a
// class field or module data; a program still refused for such a write is written here with arrays
// that may have gaps, held in records, passed, returned and copied:
//
//   interface Board { scores: number[] }          interface Board { scores: (number | undefined)[] }
//   b.scores[i] = v;                              set(b.scores, i, v);
//   b.scores[i]                                   get(b.scores, i)
//   b.scores.reduce((a, x) => a + x, 0)           b.scores.reduce((a, x) => { if (x === undefined) return a; ... }, 0)
//   for (const s of b.scores) sum += s;           for (const s of b.scores) sum += s ?? NaN;
//
// `set` and `get` (src/gap-helpers.mjs) are JavaScript's own semantics written out. The gap is part
// of the element type of every declaration such an array reaches (src/gap-types.mjs), so
// TypeScript shows each place that reads one; there the program does what JavaScript does with
// `undefined`: NaN in arithmetic, `undefined` in text, a TypeError for a property of it. Every use
// of such an array must be one this module knows (`use`), and the program written must check;
// otherwise the program stays refused.
//
// The rewrite goes in rounds, each on the program the last one gave: first the arrays, until no
// declaration such an array reaches lacks the gap, then their uses, then the declarations that
// take one of their elements, and what is done with the values read. An array that
// is never written past its end behaves in the program written as it did before.
import { dirname, relative } from 'node:path';
import ts from 'typescript';
import { createBounds } from './array-bounds.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';
import { GENERIC, kindHelpers } from './gap-helpers.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';
import { createTypes, createWidener, GAP, GapProblem, hasGap, outermost, parts, stop, strip } from './gap-types.mjs';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const MARK = '/*__tsr*/';
const ROUNDS = 60;
const ARITHMETIC = new Set([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken, K.AmpersandToken, K.BarToken,
  K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken]);
const ORDER = new Set([K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken]);
const COMPOUND = new Map([[K.PlusEqualsToken, '+'], [K.MinusEqualsToken, '-'], [K.AsteriskEqualsToken, '*'], [K.SlashEqualsToken, '/'],
  [K.PercentEqualsToken, '%'], [K.AsteriskAsteriskEqualsToken, '**'], [K.AmpersandEqualsToken, '&'], [K.BarEqualsToken, '|'], [K.CaretEqualsToken, '^'],
  [K.LessThanLessThanEqualsToken, '<<'], [K.GreaterThanGreaterThanEqualsToken, '>>'], [K.GreaterThanGreaterThanGreaterThanEqualsToken, '>>>']]);
const EQUALITY = new Set([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken]);
const LOGICAL = new Set([K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken]);
// Methods that do the same with a gap as with a stored `undefined`, and give back no array.
const SAME = new Set(['join', 'includes', 'at', 'find', 'findIndex', 'findLast', 'findLastIndex', 'entries', 'values', 'keys', 'length', 'toString']);
const SKIPPING = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap']);
// Methods whose result keeps the gaps of the array, or is an array the program holds.
const KEEPING = new Set(['slice', 'map', 'filter', 'splice', 'concat', 'sort', 'toSorted', 'fill', 'reverse', 'toReversed', 'with', 'copyWithin',
  'get', 'at', 'find', 'findLast', 'pop', 'shift', 'reduce', 'reduceRight']);
const FINDS = new Set(['find', 'findIndex', 'findLast', 'findLastIndex']);

// The program written with arrays that may have gaps, or undefined where it cannot be.
export function rewriteGapArrays(program, entry, host, errorsOf) {
  // What the last attempt learned about each element type: see `kindOf`.
  const flags = new Map();
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const result = rewrite(program, entry, host, errorsOf, flags);
      if (result !== RESTART) return result;
    } catch (error) {
      if (process.env.TS_TO_RUST_TRACE_GAPS) console.error('gaps: ' + (error instanceof GapProblem ? error.message : error.stack));
      if (error instanceof GapProblem) return undefined;
      throw error;
    }
  }
  return undefined;
}
const RESTART = Symbol('restart');

function rewrite(program, entry, host, errorsOf, flags) {
  let current = program;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  const kinds = new Map();
  // The helpers each file has been given.
  const present = new Map();
  let wrote = false;
  const step = pass => {
    const checker = current.getTypeChecker();
    const files = [...projectModules(current, checker, current.getSourceFile(entry.fileName))];
    const round = createRound({ program: current, checker, files, entry, kinds, flags, present });
    const edits = round[pass]();
    for (const kind of kinds.values()) {
      const known = flags.get(kind.key) ?? { props: false, marks: false };
      const props = known.props || kind.oddWrite && kind.oddRead;
      const marks = known.marks || kind.stores && kind.tells;
      flags.set(kind.key, { props, marks });
      if (props !== known.props || marks !== known.marks) return RESTART;
    }
    if (!edits.size) return false;
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    current = rebuild(current, host, edits, evaluated);
    return true;
  };
  const seeded = step('seeds');
  if (seeded === RESTART) return RESTART;
  if (!seeded) return undefined;
  for (let count = 0; ; count++) {
    if (count > ROUNDS) throw new GapProblem('the program could not be written with gaps in ' + ROUNDS + ' rounds');
    let changed = false;
    for (const pass of ['arrays', 'uses', 'types', 'values']) {
      changed = step(pass);
      if (changed === RESTART) return RESTART;
      if (changed) break;
    }
    if (changed) continue;
    if (wrote) break;
    // Everything is written: a gap is `undefined` from here on.
    wrote = true;
    const errors = errorsOf(current);
    if (errors.length) {
      const [error] = errors;
      throw new GapProblem('the program written does not check: ' + (error.file ? error.file.text.slice(error.start - 60, error.start + 60) + ': ' : '')
        + ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    }
    const edits = new Map();
    for (const file of current.getSourceFiles()) {
      const alias = present.has(file.fileName) && file.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === GAP);
      if (!alias) continue;
      const list = [{ start: alias.type.getStart(), end: alias.type.end, text: 'undefined' }];
      (function visit(node) {
        if (ts.isAsExpression(node) && node.type.getText() === GAP && node.expression.getText() === 'undefined') {
          list.push({ start: node.expression.end, end: node.end, text: '', origin: node.getStart() });
        } else ts.forEachChild(node, visit);
      })(file);
      edits.set(file, list);
    }
    current = rebuild(current, host, edits, evaluated);
    return errorsOf(current).length ? undefined : current;
  }
  return undefined;
}

function createRound({ program, checker, files, entry, kinds, flags, present }) {
  const isLibrary = file => program.isSourceFileDefaultLibrary(file);
  const outside = file => isLibrary(file) || file.isDeclarationFile;
  const types = createTypes(checker, isLibrary);
  const bounds = createBounds({ checker, isLibrary, sourceFiles: () => files });
  const edits = new Map();
  const claims = new Map();
  const wanted = new Map();
  // Records the edits of one change, unless another change of this round is in the way.
  function change(node, list) {
    const file = node.getSourceFile();
    const start = Math.min(node.getStart(), ...list.map(edit => edit.start));
    const end = Math.max(node.end, ...list.map(edit => edit.end));
    const taken = claims.get(file) ?? claims.set(file, []).get(file);
    if (taken.some(claim => claim.start < end && start < claim.end)) return false;
    taken.push({ start, end });
    const target = edits.get(file) ?? edits.set(file, []).get(file);
    target.push(...list.map(edit => ({ origin: node.getStart(), ...edit })));
    if (list.some(edit => edit.text.includes(GAP))) want(file, GAP);
    return true;
  }
  const replace = (node, text) => change(node, [{ start: node.getStart(), end: node.end, text }]);
  const widener = createWidener({ checker, types, isLibrary: outside, change, copy: node => {
    const element = types.members(typeAt(node)).map(types.elementOf).find(Boolean);
    if (!element) return stop(node, 'an array that may have gaps');
    return replace(node, call(kindOf(element, node), 'Widen', node, node.getText()));
  } });
  const { symbolOf, libraryName } = widener;
  const typeAt = node => checker.getTypeAtLocation(node);
  const isFunction = node => ts.isFunctionLike(node) && !ts.isFunctionTypeNode(node);

  // Helpers: written once at the top of the file that can name their types, and imported by others.
  const want = (file, name) => (wanted.get(file) ?? wanted.set(file, new Set()).get(file)).add(name);
  const hasFile = file => present.get(file.fileName) ?? present.set(file.fileName, new Set()).get(file.fileName);

  // The element type of an array that may have gaps: `T`, never `undefined` itself. Types the
  // program does not name (a type parameter) have helpers of their own, without extras.
  function kindOf(element, node) {
    const own = parts(element).filter(part => !(part.flags & F.Void));
    if (own.some(part => part.flags & (F.Undefined | F.Any | F.Unknown))) return stop(node, 'elements that may be undefined themselves');
    const files_ = new Set();
    let generic = false;
    (function scan(type, depth) {
      if (depth > 6) return;
      if (type.flags & F.TypeParameter) generic = true;
      for (const symbol of [type.aliasSymbol, type.symbol]) {
        const declaration = symbol?.declarations?.[0];
        if (!declaration || outside(declaration.getSourceFile()) || !(ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)
          || ts.isTypeAliasDeclaration(declaration) || ts.isEnumDeclaration(declaration))) continue;
        if (!ts.isSourceFile(declaration.parent)) stop(node, 'elements of a type declared in a function');
        files_.add(declaration.getSourceFile());
        if (symbol === type.symbol || symbol === type.aliasSymbol) return;
      }
      if (type.isUnionOrIntersection()) type.types.forEach(part => scan(part, depth + 1));
      else if (type.flags & F.Object && type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(part => scan(part, depth + 1));
    })(element, 0);
    if (generic) return { key: 'generic', n: 'G', generic: true, props: false, marks: false };
    if (files_.size > 1) stop(node, 'elements of types from several modules');
    const [declared] = files_;
    const text = types.text(element, declared ?? node, false);
    const key = text + '@' + (declared?.fileName ?? '');
    if (!kinds.has(key)) {
      const hostFile = declared ?? (files.length === 1 ? files[0] : files.findLast(file => file.fileName !== entry.fileName));
      kinds.set(key, { key, text, n: kinds.size + 1, host: hostFile.fileName, ...flags.get(key) ?? { props: false, marks: false } });
    }
    return kinds.get(key);
  }
  // Calls the helper `name` of a kind from `node`'s file.
  function call(kind, name, node, ...args) {
    const full = `__tsr${name}${kind.n}`;
    if (kind.generic && !['Set', 'Widen'].includes(name)) stop(node, 'an array of a type parameter that may have gaps');
    want(node.getSourceFile(), full);
    return `${full}(${args.join(', ')})`;
  }
  const generic = (name, node, ...args) => {
    want(node.getSourceFile(), name);
    return `${name}(${args.join(', ')})`;
  };

  // The edits with the helpers they call added.
  function finish() {
    const added = new Map();
    const place = (file, name) => {
      const has = hasFile(file);
      if (has.has(name)) return;
      has.add(name);
      const list = added.get(file) ?? added.set(file, []).get(file);
      if (name === GAP) return void list.unshift(`type ${GAP} = void;`);
      place(file, GAP);
      if (GENERIC[name]) return void list.push(GENERIC[name]);
      const kind = [...kinds.values()].find(kind => name.endsWith(kind.n) && new RegExp(`^__tsr[A-Za-z]+${kind.n}$`, 'u').test(name));
      const home = files.find(item => item.fileName === kind.host);
      if (file !== home) {
        if (home === undefined || home.fileName === entry.fileName) stop(file, 'the entry module would have to export a helper');
        place(home, name);
        const named = files.flatMap(item => item.statements).find(item => ts.isImportDeclaration(item) && ts.isStringLiteral(item.moduleSpecifier)
          && item.moduleSpecifier.text.startsWith('.'))?.moduleSpecifier.text;
        const extension = named?.endsWith('.js') ? '.js' : named?.endsWith('.ts') ? '.ts' : '';
        const path = relative(dirname(file.fileName), home.fileName).replaceAll('\\', '/').replace(/\.ts$/u, extension);
        return void list.push(`import { ${name} } from '${path.startsWith('.') ? path : './' + path}';`);
      }
      const helpers = kindHelpers(kind.n, kind.text, kind);
      const body = helpers[name];
      for (const other of Object.keys(helpers)) if (other !== name && body.includes(other + '(')) place(file, other);
      if (body.includes(`__tsrExtras${kind.n}`)) place(file, `__tsrExtra${kind.n}`);
      list.push(files.length === 1 ? body : body.replace(/^function (\w+)/u, 'export function $1'));
    };
    for (const [file, names] of wanted) for (const name of names) place(file, name);
    for (const [file, list] of added) {
      const last = file.statements.findLast(ts.isImportDeclaration);
      const at = last ? last.end : file.statements[0]?.getStart() ?? 0;
      const sorted = [...list].sort((a, b) => (b.startsWith('import') ? 1 : 0) - (a.startsWith('import') ? 1 : 0));
      const target = edits.get(file) ?? edits.set(file, []).get(file);
      target.push({ start: at, end: at, text: (last ? '\n' : '') + sorted.join('\n') + '\n', order: -1 });
    }
    return edits;
  }

  // Every node of the program as written (with the classes of its object literals), without the helpers.
  function visitAll(found) {
    for (const file of files) {
      (function visit(node) {
        if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text.toLowerCase().startsWith('__tsr')
          && !node.name.text.startsWith(LITERAL_CLASS)) return;
        if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
        found(node);
        ts.forEachChild(node, visit);
      })(file);
    }
  }
  const functionOf = node => {
    for (let at = node.parent; at; at = at.parent) if (ts.isFunctionLike(at)) return at;
    return undefined;
  };

  // The element writes whose index may be past the end of an array of defined elements.
  function seeds() {
    visitAll(node => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return lengthened(node);
      const target = writtenElement(node);
      if (!target || bounds.within(target) || bounds.selfAsserted(target)) return;
      if (defined(target.expression) && typeAt(target.argumentExpression).flags & F.NumberLike) widener.expression(target.expression, [0]);
    });
    return finish();
  }
  // A length change that may grow an array.
  function lengthened(node) {
    const site = outermost(node);
    const update = site.parent;
    const changes = ts.isBinaryExpression(update) && update.left === site && ts.isAssignmentOperator(update.operatorToken.kind)
      || (ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update)) && [K.PlusPlusToken, K.MinusMinusToken].includes(update.operator);
    if (changes && defined(node.expression) && !bounds.shortens(update)) widener.expression(node.expression, [0]);
  }
  // Whether an expression is an array whose elements are never undefined.
  function defined(array) {
    const element = types.members(typeAt(array)).map(types.elementOf).find(Boolean);
    return Boolean(element) && !parts(element).some(part => part.flags & (F.Any | F.Unknown | F.Undefined | F.Void));
  }
  // The element access a node writes: `a[i] = v`, `a[i]!++`, `a[i]` in `[a[i], a[j]] = ...`.
  function writtenElement(node) {
    if (!ts.isElementAccessExpression(node) || node.questionDotToken) return undefined;
    const site = outermost(node);
    const parent = site.parent;
    if (ts.isBinaryExpression(parent) && parent.left === site && ts.isAssignmentOperator(parent.operatorToken.kind)) return node;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)) return node;
    return patternOf(site) ? node : undefined;
  }
  // The destructuring assignment whose target a node is.
  function patternOf(site) {
    let at = site.parent;
    if (!ts.isArrayLiteralExpression(at)) return undefined;
    const pattern = at;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    return ts.isBinaryExpression(at.parent) && at.parent.left === at && at.parent.operatorToken.kind === K.EqualsToken
      ? { pattern, assignment: at.parent } : undefined;
  }

  // The types: every place a value flows to and from.
  let arraysOnly = false;
  function flows(only) {
    arraysOnly = only;
    visitAll(node => {
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node)) && node.initializer && node.type) {
        flow(node.initializer, typeAt(node.name), path => widener.node(node.type, path));
      } else if (ts.isReturnStatement(node) && node.expression) returned(node.expression, functionOf(node));
      else if (ts.isArrowFunction(node)) {
        annotated(node);
        if (!ts.isBlock(node.body)) returned(node.body, node);
      } else if (ts.isFunctionExpression(node)) annotated(node);
      else if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) {
        flow(node.expression, typeAt(node), path => widener.node(node.type, path));
      } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === K.EqualsToken || LOGICAL.has(node.operatorToken.kind))
          && !ts.isArrayLiteralExpression(strip(node.left)) && !ts.isObjectLiteralExpression(strip(node.left))) {
        const left = strip(node.left);
        const name = ts.isPropertyAccessExpression(left) ? left.name : left;
        const symbol = !ts.isElementAccessExpression(left) && symbolOf(name);
        const type = symbol ? checker.getTypeOfSymbol(symbol) : typeAt(left);
        flow(node.right, type, path => widener.expression(left, path));
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) passed(node);
      else if (ts.isYieldExpression(node) && node.expression && !node.asteriskToken) {
        const type = checker.getContextualType(node.expression);
        if (type && !(type.flags & (F.Any | F.Unknown))) flow(node.expression, type, () => stop(node, 'a yielded value or array that may have gaps'));
        else if (types.holdsGaps(typeAt(node.expression))) stop(node, 'a yielded array that may have gaps');
      }
    });
    return finish();
  }
  // `from` flowing to a place of type `type`, whose declaration `widen` adds a gap to.
  function flow(from, type, widen) {
    const have = typeAt(from);
    for (const place of types.missing(have, type)) {
      if (place.dynamic) stop(from, 'an array that may have gaps used as a dynamic value');
      // (An element read: narrowed yet by what is written for the uses.)
      if (arraysOnly && !place.base && !place.path.length) continue;
      if (place.optional) {
        if (place.base || place.path.length) stop(from, 'an array that may have gaps among arrays that store undefined');
        // (The value itself: `undefined` is what the place takes.)
        if (ts.isIdentifier(strip(from))) replace(from, `(${from.getText()} === undefined ? undefined : ${from.getText()})`);
        else if (!parts(have).some(part => part.flags & F.Null)) replace(from, `(${from.getText()} ?? undefined)`);
        else {
          const text = types.text(have, from).split(' | ').filter(part => part !== 'undefined').join(' | ');
          const kind = [...kinds.values()].find(item => item.text === text) ?? stop(from, 'a value that may be a gap');
          replace(from, call(kind, 'Optional', from, from.getText()));
        }
        continue;
      }
      if (place.base) widener.declaration(place.base, place.path);
      else widen(place.path);
    }
    for (const place of types.missing(type, have)) {
      if (place.dynamic || place.optional && !place.base && !place.path.length) continue;
      if (place.base) widener.declaration(place.base, place.path);
      else if (place.path.length) widener.expression(from, place.path, type);
    }
  }
  function returned(value, fn) {
    if (!fn || fn.asteriskToken) return;
    if (fn.type && ts.isTypePredicateNode(fn.type)) return;
    const async = fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword);
    let type;
    if (fn.type) type = checker.getTypeFromTypeNode(fn.type);
    else if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
      const contextual = checker.getContextualType(fn);
      const signature = contextual && checker.getSignaturesOfType(checker.getNonNullableType(contextual), ts.SignatureKind.Call)[0];
      type = signature && checker.getReturnTypeOfSignature(signature);
    }
    if (!type || type.flags & (F.Void | F.Any | F.Unknown)) return;
    let steps = [];
    if (async) {
      type = types.members(type).find(part => part.symbol?.name === 'Promise' || part.symbol?.name === 'PromiseLike');
      type = type && checker.getTypeArguments(type)[0];
      if (!type) return;
      steps = [0];
      if (typeAt(value).symbol?.name === 'Promise') return;
    }
    flow(value, type, path => fn.type ? widener.node(fn.type, [...steps, ...path]) : contextualResult(fn, path));
  }
  // The result a callback must give is part of a type written elsewhere (or inferred: nothing to do).
  function contextualResult(fn, path) {
    if (path.length) stop(fn, 'a callback giving an array that may have gaps');
    stop(fn, 'a callback giving a value that may be a gap');
  }
  // The parameters a callback declares, for the arguments it is given.
  function annotated(fn) {
    if (!fn.parameters.some(parameter => parameter.type)) return;
    const contextual = checker.getContextualType(fn);
    const signature = contextual && checker.getSignaturesOfType(checker.getNonNullableType(contextual), ts.SignatureKind.Call)[0];
    signature?.parameters.forEach((given, i) => {
      const parameter = fn.parameters[i];
      if (!parameter?.type || parameter.dotDotDotToken) return;
      const type = checker.getTypeOfSymbolAtLocation(given, fn);
      for (const place of types.missing(type, checker.getTypeFromTypeNode(parameter.type))) {
        if (place.dynamic || place.optional) continue;
        if (place.base) widener.declaration(place.base, place.path);
        else widener.node(parameter.type, place.path);
      }
    });
  }
  // The arguments of a call.
  function passed(node) {
    const signature = checker.getResolvedSignature(node);
    const target = signature?.declaration;
    if (!target || !node.arguments) return;
    const own = !outside(target.getSourceFile());
    const callee = strip(node.expression);
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
    if (!own && /^__tsr/u.test(callee.getText())) return;
    node.arguments.forEach((argument, i) => {
      const spread = ts.isSpreadElement(argument);
      const value = spread ? argument.expression : argument;
      const parameters = own ? target.parameters : signature.parameters;
      const index = Math.min(i, parameters.length - 1);
      const parameter = parameters[index];
      if (!parameter) return;
      if (own) {
        if (ts.isIdentifier(parameter.name) && parameter.name.text === 'this') return;
        const rest = Boolean(parameter.dotDotDotToken);
        const type = parameter.type ? checker.getTypeFromTypeNode(parameter.type) : typeAt(parameter);
        if (rest && !spread) {
          const element = types.elementOf(type);
          if (element) flow(value, element, path => widener.declaration(parameter, [0, ...path]));
          return;
        }
        if (spread && !rest) { if (types.gapped(typeAt(value)) || types.holdsGaps(typeAt(value))) stop(argument, 'spread arguments'); return; }
        // (A helper takes any array that may have gaps.)
        if (ts.isFunctionDeclaration(target) && target.name?.text.startsWith('__tsr')) return;
        flow(value, type, path => widener.declaration(parameter, path));
        return;
      }
      let type = checker.getTypeOfSymbolAtLocation(parameter, node);
      const rest = parameter.valueDeclaration && ts.isParameter(parameter.valueDeclaration) && parameter.valueDeclaration.dotDotDotToken;
      if (rest && !spread) type = types.elementOf(checker.getNonNullableType(type)) ?? type;
      if (libraryReads(node)) return;
      if (ts.isArrowFunction(strip(value)) || ts.isFunctionExpression(strip(value))) return;
      const have = typeAt(value);
      const places = [...types.missing(have, type), ...types.missing(type, have)];
      if (!places.length) return;
      const receiver = method && callee.expression;
      const holder = receiver && types.members(typeAt(receiver))[0];
      const name = holder && (types.isArray(holder) ? 'Array' : holder.symbol?.name);
      const steps = name === 'Array' && ['push', 'unshift', 'fill', 'concat'].includes(method) ? spread || method === 'concat' ? [] : [0]
        : name === 'Array' && method === 'splice' && i >= 2 ? spread ? [] : [0]
          : name === 'Set' && method === 'add' ? [0]
            : (name === 'Map' || name === 'WeakMap') && method === 'set' ? [i] : undefined;
      if (steps) flow(value, type, path => widener.expression(receiver, [...steps, ...path]));
      else if (places.some(place => place.dynamic)) stop(argument, 'an array that may have gaps used as a dynamic value');
      else if (types.missing(have, type).some(place => place.base || place.path.length)) {
        if (!(spread && method && libraryName(callee.expression, 'Math'))) stop(argument, 'an array that may have gaps given to a library function');
      }
    });
  }
  // A library call that reads its arguments as JavaScript does whatever they hold.
  function libraryReads(node) {
    const callee = strip(node.expression);
    if (ts.isIdentifier(callee)) return ['String', 'Boolean'].includes(callee.text) && libraryName(callee);
    return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
      && (callee.expression.text === 'JSON' && callee.name.text === 'stringify' && node.arguments.length !== 2
        && !(node.arguments[1] && isFunction(strip(node.arguments[1]))) || callee.expression.text === 'Array' && callee.name.text === 'isArray')
      && libraryName(callee.expression);
  }

  // An expression that reads the same value however often it runs, running no code of the program.
  function pure(node) {
    node = strip(node);
    if (ts.isIdentifier(node) || ts.isNumericLiteral(node) || ts.isStringLiteral(node) || node.kind === K.ThisKeyword) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const symbol = symbolOf(node.name);
      return !node.questionDotToken && !(symbol && symbol.flags & ts.SymbolFlags.Accessor && !symbol.declarations?.every(d => outside(d.getSourceFile())))
        && pure(node.expression);
    }
    if (ts.isElementAccessExpression(node)) return !node.questionDotToken && pure(node.expression) && pure(node.argumentExpression);
    if (ts.isPrefixUnaryExpression(node)) return ![K.PlusPlusToken, K.MinusMinusToken].includes(node.operator) && pure(node.operand);
    if (ts.isBinaryExpression(node)) return !ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.CommaToken
      && pure(node.left) && pure(node.right);
    return false;
  }
  // An expression that makes a new array nothing else holds.
  function fresh(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node) || ts.isNewExpression(node)) return true;
    if (!ts.isCallExpression(node)) return false;
    const callee = strip(node.expression);
    if (ts.isPropertyAccessExpression(callee) && ['sort', 'reverse', 'fill'].includes(callee.name.text) && types.gapped(typeAt(callee.expression))) return fresh(callee.expression);
    if (ts.isIdentifier(callee)) return /^__tsr(Slice|Splice|Mark|Sorted|Widen)/u.test(callee.text);
    return ts.isPropertyAccessExpression(callee) && Boolean(types.gapped(typeAt(node)))
      && ['slice', 'map', 'concat', 'filter', 'toSorted', 'toReversed', 'from', 'splice', 'with', 'toSpliced'].includes(callee.name.text);
  }
  // An expression that makes a new array without gaps, whatever `undefined` it stores: `[...a]`, and
  // what a method makes of one.
  function solid(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node)) return !node.elements.some(ts.isOmittedExpression);
    if (!ts.isCallExpression(node)) return false;
    const callee = strip(node.expression);
    if (ts.isIdentifier(callee)) return /^__tsrMark/u.test(callee.text) || /^__tsr(Slice|Sorted|SortOf)/u.test(callee.text) && solid(node.arguments[0]);
    return ts.isPropertyAccessExpression(callee) && (callee.name.text === 'from' && libraryName(callee.expression, 'Array')
      || ['slice', 'map', 'filter', 'sort', 'toSorted'].includes(callee.name.text) && types.members(typeAt(callee.expression)).every(types.isArray) && solid(callee.expression));
  }
  const isStatement = node => ts.isExpressionStatement(outermost(node).parent);
  // Whether the value of an expression is not read: a statement, or the body of an arrow function
  // whose result nothing takes.
  const unread = node => {
    const site = outermost(node);
    if (ts.isExpressionStatement(site.parent) || ts.isVoidExpression(site.parent)) return true;
    if (ts.isForStatement(site.parent) && site.parent.incrementor === site) return true;
    if (!ts.isArrowFunction(site.parent) || site.parent.type) return false;
    const contextual = checker.getContextualType(site.parent);
    const signature = contextual && checker.getSignaturesOfType(contextual, ts.SignatureKind.Call)[0];
    return Boolean(signature && checker.getReturnTypeOfSignature(signature).flags & F.Void);
  };
  let counter = 0;
  const temporary = () => `__tsr_${(files[0].text.match(/__tsr_\d/gu)?.length ?? 0) + files.reduce((n, file) => n + file.text.length, 0)}_${counter++}`;

  // The uses of the arrays that may have gaps.
  function uses() {
    visitAll(node => {
      if (ts.isDeleteExpression(node)) return;
      if (ts.isBindingElement(node) && node.dotDotDotToken && ts.isArrayBindingPattern(node.parent)) {
        const element = types.gapped(typeAt(node.name));
        const kind = element && kindOf(element, node);
        if (kind) kind.stores = true;
        if (kind?.marks) stop(node, 'a rest binding of an array that stores undefined and may have gaps');
        return;
      }
      if (!ts.isExpressionNode(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSpreadElement(node)) return;
      const type = typeAt(node);
      const element = types.gapped(type);
      if (ts.isCallExpression(node)) {
        flattened(node);
        const callee = strip(node.expression);
        if (types.holdsGaps(type) && ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Promise')) stop(node, `Promise.${callee.name.text} of arrays or values that may have gaps`);
      }
      if ((element || types.holdsGaps(type)) && unguarded(node)) return;
      if (element) use(node, element);
      else if (types.holdsGaps(type)) holder(node);
    });
    return finish();
  }
  // Whether a node is in a callback that has yet to skip the gaps: until then its element may be one.
  function unguarded(node) {
    for (let at = node.parent; at; at = at.parent) {
      if (!ts.isArrowFunction(at) && !ts.isFunctionExpression(at)) continue;
      const site = outermost(at);
      const callee = ts.isCallExpression(site.parent) && site.parent.arguments[0] === site && strip(site.parent.expression);
      if (callee && ts.isPropertyAccessExpression(callee) && SKIPPING.has(callee.name.text) && types.gapped(typeAt(callee.expression)) && !guarded(at) && !solid(callee.expression)) return true;
    }
    return false;
  }
  // A value that holds such an array further in.
  function holder(node) {
    const site = outermost(node);
    const parent = site.parent;
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(site)) seen(parent, site, true);
    if (ts.isSpreadElement(parent) && ts.isCallExpression(parent.parent)) seen(parent.parent, parent, true);
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site && parent.name.text === 'flat') {
      const outer = types.elementOf(checker.getNonNullableType(typeAt(node)));
      const element = outer && types.gapped(outer);
      const access = outermost(parent).parent;
      if (!element || !ts.isCallExpression(access) || access.arguments.length) stop(node, 'flat');
      const kind = kindOf(element, node);
      kind.tells = true;
      if (kind.marks) stop(node, 'flat');
      replace(access, `${site.getText()}.flatMap(__tsr_row => __tsr_row.filter((__tsr_v): __tsr_v is Exclude<typeof __tsr_v, ${GAP}> => __tsr_v !== undefined${MARK}))`);
    }
  }
  // The rows a `flatMap` callback gives: their gaps are left out.
  function flattened(node) {
    const callee = strip(node.expression);
    const fn = ts.isPropertyAccessExpression(callee) && callee.name.text === 'flatMap' && inline(node.arguments[0]);
    if (!fn) return;
    const leave = value => {
      const row = types.gapped(typeAt(value));
      if (!row) return;
      const kind = kindOf(row, value);
      kind.tells = true;
      if (kind.marks) stop(value, 'flatMap to arrays that store undefined and may have gaps');
      replace(value, `(${value.getText()}).filter((__tsr_v): __tsr_v is Exclude<typeof __tsr_v, ${GAP}> => { ${guard('__tsr_v')} return false; return true; })`);
    };
    if (!ts.isBlock(fn.body)) return leave(fn.body);
    (function visit(at) {
      if (ts.isReturnStatement(at) && at.expression) leave(at.expression);
      else if (!isFunction(at)) ts.forEachChild(at, visit);
    })(fn.body);
  }
  // Output and comparisons that would show the gaps or the properties.
  function seen(node, argument, held = false) {
    if (libraryReads(node)) return;
    const callee = strip(node.expression);
    const target = checker.getResolvedSignature(node)?.declaration;
    if (target && !outside(target.getSourceFile())) return;
    if (!target && ts.isIdentifier(callee) && callee.text.startsWith('__tsr')) return;
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
    const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
    if (receiver && ts.isIdentifier(receiver) && libraryName(receiver) && ['Object', 'console', 'Reflect'].includes(receiver.text)
        && !(receiver.text === 'Object' && ['is', 'freeze', ...held ? ['keys', 'values', 'entries', 'hasOwn'] : []].includes(method))
      || ['structuredClone', 'inspect', 'format', '__tsrUtilInspect'].includes(method)) stop(argument, `${method} may show the gaps of an array`);
    const parameter = checker.getContextualType(argument);
    if (held && receiver?.getText() === 'Object') return;
    if (parameter && parameter.flags & (F.Any | F.Unknown | F.NonPrimitive)) stop(argument, `${method} may show the gaps of an array`);
  }

  function use(node, element) {
    const site = outermost(node);
    const parent = site.parent;
    // (A copy made for an array that turned out to have gaps itself.)
    if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text.startsWith('__tsrWiden')) {
      return replace(parent, node.getText());
    }
    // An array literal or `Array.from` stores `undefined` where it reads a gap.
    if (ts.isArrayLiteralExpression(node)) {
      const reads = node.elements.some(item => ts.isSpreadElement(item) ? types.gapped(typeAt(item.expression)) || !types.members(typeAt(item.expression)).every(types.isArray)
        : !ts.isOmittedExpression(item) && hasGap(typeAt(item)));
      if (reads && !marked(site)) stored(node, element);
    } else if (ts.isCallExpression(node) && !marked(site) && collects(node)) stored(node, element);
    if (ts.isElementAccessExpression(parent) && parent.expression === site) return elementUse(parent, node, element);
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) return member(parent, node, element);
    if (ts.isSpreadElement(parent)) return spread(parent, node, element);
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword) return stop(parent, 'a membership test of an array that may have gaps');
    if (ts.isForInStatement(parent)) return stop(parent, 'for...in of an array that may have gaps');
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(site)) return seen(parent, site);
    if (ts.isVariableDeclaration(parent) && ts.isArrayBindingPattern(parent.name)) return undefined;
    return undefined;
  }
  // Whether a library call gives a new array whose `undefined` elements it stored: every one but
  // those that keep the gaps of their array, or give an array the program holds.
  function collects(node) {
    const target = checker.getResolvedSignature(node)?.declaration;
    if (!target || !outside(target.getSourceFile())) return false;
    const callee = strip(node.expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
    if (name === 'flatMap' || name === 'flat') return false;
    if (['map', 'filter'].includes(name) && solid(callee.expression)) return true;
    return !name || ts.isIdentifier(callee.expression) && libraryName(callee.expression) && !(callee.expression.text === 'Object' && name === 'freeze')
      || !KEEPING.has(name);
  }
  const marked = site => ts.isCallExpression(site.parent) && ts.isIdentifier(site.parent.expression) && /^__tsr(Mark|Sorted)/u.test(site.parent.expression.text);
  // A new array whose `undefined` elements are stored ones.
  function stored(node, element) {
    const kind = kindOf(element, node);
    kind.stores = true;
    if (kind.generic) return;
    if (kind.marks) replace(node, call(kind, 'Mark', node, node.getText()));
  }

  const indexed = access => bounds.isIndex(access) || bounds.reads(access);
  function elementUse(access, array, element) {
    if (!(typeAt(access.argumentExpression).flags & F.NumberLike)) return stop(access, 'a key that is not a number');
    const kind = () => kindOf(element, array);
    const target = access.expression.getText();
    const index = access.argumentExpression.getText();
    const site = outermost(access);
    const parent = site.parent;
    if (ts.isDeleteExpression(parent)) {
      if (!isStatement(parent)) return stop(parent, 'delete of an element used as a value');
      return replace(parent, call(kind(), 'Delete', array, target, index));
    }
    const pattern = patternOf(site);
    if (pattern) return swap(pattern);
    if (writtenElement(access) === access) return write(access, parent, kind(), target, index);
    if (indexed(access)) return undefined;
    // (Elements that may be undefined themselves are read where they are: nothing wrote a property.)
    if (parts(element).some(part => part.flags & F.Undefined)) return undefined;
    const held = kind();
    if (held.generic) { held.oddRead = true; return undefined; }
    held.oddRead = true;
    if (!held.props) return undefined;
    if (access.questionDotToken && ts.isPropertyAccessExpression(parent) && !parent.questionDotToken) return stop(access, 'an optional chain through an element');
    return replace(access, call(held, 'Get', array, target, index));
  }
  function write(access, parent, kind, target, index) {
    const odd = !bounds.isIndex(access);
    if (kind.generic) {
      if (odd) genericOdd.add(kind);
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && unread(parent)) {
        if (bounds.within(access)) return undefined;
        return replace(parent, call(kind, 'Set', access, target, index, parent.right.getText()));
      }
      return bounds.within(access) ? undefined : stop(parent, 'a write to an array of a type parameter');
    }
    if (odd) kind.oddWrite = true;
    const read = (a, i) => odd ? call(kind, 'Get', access, a, i) : `${a}[${i}]`;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken) {
      if (hasGap(typeAt(parent.right))) kind.stores = true;
      if (bounds.within(access) && !kind.marks) return undefined;
      if (unread(parent)) return replace(parent, call(kind, 'Set', access, target, index, parent.right.getText()));
      return stop(parent, 'a write used as a value');
    }
    if (!unread(parent)) return stop(parent, 'a write used as a value');
    // The array and the index are read twice.
    const once = pure(access.expression) && pure(access.argumentExpression);
    let [array, at] = [target, index];
    let before = '';
    if (!once) {
      if (!isStatement(parent)) return stop(parent, 'a compound write that is not a statement');
      if (!pure(access.expression)) { array = temporary(); before += `const ${array} = ${target}; `; }
      at = temporary();
      before += `const ${at} = ${index}; `;
    }
    const wrap = text => once ? replace(parent, text) : replace(outermost(parent).parent, `{ ${before}${text}; }`);
    const own = types.members(checker.getNonNullableType(typeAt(access)));
    const number = own.every(part => part.flags & F.NumberLike);
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      if (!number) return stop(parent, 'an increment of an element that is not a number');
      return wrap(call(kind, 'Set', access, array, at, `(${read(array, at)} ?? NaN) ${parent.operator === K.PlusPlusToken ? '+' : '-'} 1`));
    }
    const operator = COMPOUND.get(parent.operatorToken.kind);
    if (operator) {
      const text = !number && own.every(part => part.flags & F.StringLike) && operator === '+';
      if (!number && !text) return stop(parent, 'a compound write of an element that is neither a number nor a string');
      return wrap(call(kind, 'Set', access, array, at, `(${read(array, at)} ?? ${text ? "'undefined'" : 'NaN'}) ${operator} (${parent.right.getText()})`));
    }
    if (parent.operatorToken.kind === K.QuestionQuestionEqualsToken && isStatement(parent)) {
      const set = call(kind, 'Set', access, array, at, parent.right.getText());
      const missing = parts(typeAt(access)).some(part => part.flags & F.Null) ? '==' : '===';
      return replace(outermost(parent).parent, `{ ${before}if (${read(array, at)} ${missing} ${missing === '==' ? 'null' : 'undefined'}) ${set}; }`);
    }
    return stop(parent, 'a logical assignment of an element that may be a gap');
  }
  const genericOdd = new Set();
  // `[a[i], a[j]] = [a[j]!, a[i]!]`: the values, then each write.
  function swap({ pattern, assignment }) {
    const right = strip(assignment.right);
    if (!isStatement(assignment) || !ts.isArrayLiteralExpression(right) || right.elements.length !== pattern.elements.length
        || [...right.elements, ...pattern.elements].some(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item) || ts.isBinaryExpression(item) && item.operatorToken.kind === K.EqualsToken)
        || pattern.elements.some(item => ts.isArrayLiteralExpression(item) || ts.isObjectLiteralExpression(item))) return stop(assignment, 'a destructuring assignment of elements');
    const names = right.elements.map(() => temporary());
    return replace(outermost(assignment).parent, `{ ${right.elements.map((item, i) => `const ${names[i]} = ${item.getText()};`).join(' ')} `
      + `${pattern.elements.map((item, i) => `${item.getText()} = ${names[i]};`).join(' ')} }`);
  }

  function spread(node, array, element) {
    const parent = node.parent;
    if (ts.isArrayLiteralExpression(parent)) return undefined;
    if (!ts.isCallExpression(parent)) return stop(node, 'spread arguments of an array that may have gaps');
    const callee = strip(parent.expression);
    if (ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Math')) {
      if (!parts(element).every(part => part.flags & (F.NumberLike | F.Void))) return stop(node, 'spread arguments');
      const extreme = { max: '__tsrMax', min: '__tsrMin' }[callee.name.text];
      if (extreme) return replace(node, generic(extreme, array, node.expression.getText()));
      return replace(node.expression, generic('__tsrNumbers', array, node.expression.getText()));
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'push' && types.gapped(typeAt(callee.expression))) {
      const kind = kindOf(element, array);
      kind.stores = true;
      if (!kind.marks) return undefined;
      if (parent.arguments.length !== 1 || !isStatement(parent) || !pure(callee.expression)) return stop(parent, 'push of an array that may have gaps');
      const name = temporary();
      return replace(outermost(parent).parent, `for (const ${name} of [...${node.expression.getText()}]) ${call(kind, 'Push', array, callee.expression.getText(), name)};`);
    }
    return stop(node, 'spread arguments of an array that may have gaps');
  }

  // `a.length`, `a.map(...)`.
  function member(access, array, element) {
    const name = access.name.text;
    const target = access.expression.getText();
    const site = outermost(access);
    const callNode = site.parent;
    if (name === 'length') {
      const change = ts.isBinaryExpression(callNode) && callNode.left === site && ts.isAssignmentOperator(callNode.operatorToken.kind);
      if (!change && !ts.isPrefixUnaryExpression(callNode) && !ts.isPostfixUnaryExpression(callNode)) return undefined;
      if (!change && ![K.PlusPlusToken, K.MinusMinusToken].includes(callNode.operator)) return undefined;
      const operator = change ? COMPOUND.get(callNode.operatorToken.kind) : callNode.operator === K.PlusPlusToken ? '+' : '-';
      if (!isStatement(callNode) || !(operator ? pure(access.expression) : callNode.operatorToken.kind === K.EqualsToken)) return stop(callNode, 'a length change used as a value');
      const length = operator ? `${target}.length ${operator} ${change ? `(${callNode.right.getText()})` : '1'}` : callNode.right.getText();
      const kind = parts(element).some(part => part.flags & F.Undefined) ? undefined : kindOf(element, array);
      return replace(callNode, kind && !kind.generic ? call(kind, 'Resize', array, target, length) : generic('__tsrLength', array, target, length));
    }
    if (!ts.isCallExpression(callNode) || callNode.expression !== site || access.questionDotToken && SKIPPING.has(name)) {
      return stop(access, `${name} of an array that may have gaps`);
    }
    if (SAME.has(name)) {
      if (FINDS.has(name)) finds(callNode);
      return undefined;
    }
    const mixed = parts(element).some(part => part.flags & F.Undefined);
    if (SKIPPING.has(name)) return skipping(name, callNode, access, array, element, mixed);
    if (mixed) return stop(callNode, `${name} of an array that stores undefined and may have gaps`);
    const kind = kindOf(element, array);
    const args = callNode.arguments.map(argument => argument.getText());
    switch (name) {
      case 'push': {
        const gap = callNode.arguments.some(argument => !ts.isSpreadElement(argument) && hasGap(typeAt(argument)));
        if (!gap) return undefined;
        kind.stores = true;
        if (!kind.marks) return undefined;
        if (args.length !== 1) return stop(callNode, 'push of several values that may be gaps');
        return replace(callNode, call(kind, 'Push', array, target, args[0]));
      }
      case 'pop': return kind.marks ? replace(callNode, call(kind, 'Pop', array, target)) : undefined;
      case 'shift': return kind.marks ? replace(callNode, call(kind, 'Shift', array, target)) : undefined;
      case 'unshift':
        if (callNode.arguments.some(argument => ts.isSpreadElement(argument) || hasGap(typeAt(argument)))) return stop(callNode, 'unshift of values that may be gaps');
        if (!kind.marks) return undefined;
        return args.length === 1 ? replace(callNode, call(kind, 'Unshift', array, target, args[0])) : stop(callNode, 'unshift of several values');
      case 'slice': return kind.marks ? replace(callNode, call(kind, 'Slice', array, target, args[0] ?? '0', args[1] ?? 'Infinity')) : undefined;
      case 'splice':
        if (callNode.arguments.some(argument => ts.isSpreadElement(argument) || hasGap(typeAt(argument)))) return stop(callNode, 'splice of values that may be gaps');
        if (!kind.marks) return undefined;
        return args.length >= 2 ? replace(callNode, call(kind, 'Splice', array, target, args[0], args[1], `[${args.slice(2).join(', ')}]`)) : stop(callNode, 'splice to the end');
      case 'indexOf': case 'lastIndexOf': {
        kind.tells = true;
        return hasGap(typeAt(callNode.arguments[0])) || parts(typeAt(callNode.arguments[0])).some(part => part.flags & F.Undefined)
          ? stop(callNode, `${name} of a value that may be undefined`) : undefined;
      }
      case 'sort': case 'toSorted': {
        kind.tells = true;
        const own = types.members(element);
        const primitive = own.every(part => part.flags & (F.NumberLike | F.StringLike | F.BooleanLike)) && !parts(element).some(part => part.flags & F.Null);
        if (!args.length && !primitive) return stop(callNode, 'sort without a comparator');
        const compare = args[0] ?? '(__tsr_x, __tsr_y) => String(__tsr_x) < String(__tsr_y) ? -1 : String(__tsr_x) > String(__tsr_y) ? 1 : 0';
        if (name === 'toSorted') {
          kind.stores = true;
          return replace(callNode, call(kind, 'Sorted', array, `[...${target}]`, compare));
        }
        if (isStatement(callNode)) return replace(callNode, call(kind, 'Sort', array, target, compare));
        return fresh(array) ? replace(callNode, call(kind, 'Sorted', array, target, compare)) : replace(callNode, call(kind, 'SortOf', array, target, compare));
      }
      case 'reverse': case 'fill': case 'concat': case 'toReversed': case 'with':
        // (A fill of the whole of a new array stores what it is given.)
        if (name === 'fill' && args.length === 1 && ts.isNewExpression(strip(access.expression)) && !hasGap(typeAt(callNode.arguments[0]))) return undefined;
        if (kind.marks || ['toReversed', 'with'].includes(name)) return stop(callNode, `${name} of an array that stores undefined and may have gaps`);
        if (callNode.arguments.some(argument => hasGap(typeAt(argument)))) return stop(callNode, `${name} of a value that may be a gap`);
        return undefined;
      default: return stop(callNode, `${name} of an array that may have gaps`);
    }
  }

  const inline = node => {
    node = node && strip(node);
    return node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && !node.asteriskToken ? node : undefined;
  };
  const guard = (name, more = '') => `if (${name} === undefined${MARK}${more})`;
  const guarded = fn => {
    const first = ts.isBlock(fn.body) && fn.body.statements[0];
    return Boolean(first && ts.isIfStatement(first) && first.getText().includes(MARK));
  };
  // Writes `text` as the first statement of a callback, its element parameter named `name`.
  function atStart(fn, at, text, names) {
    const list = [];
    const parameter = fn.parameters[at];
    let more = '';
    if (parameter && !ts.isIdentifier(parameter.name)) {
      if (parameter.initializer) stop(parameter, 'a default of a callback parameter');
      list.push({ start: parameter.name.getStart(), end: parameter.name.end, text: names[at] });
      more = ` const ${parameter.name.getText()} = ${names[at]};`;
    }
    // Parameters the callback does not name but the guard reads.
    const missing = names.slice(fn.parameters.length);
    if (missing.length) {
      const open = fn.getChildren().find(child => child.kind === K.OpenParenToken);
      if (open) {
        const close = fn.getChildren().find(child => child.kind === K.CloseParenToken);
        list.push({ start: close.getStart(), end: close.getStart(), text: (fn.parameters.length && !fn.parameters.hasTrailingComma ? ', ' : '') + missing.join(', ') });
      } else {
        list.push({ start: parameter.getStart(), end: parameter.end, text: `(${[parameter.getText(), ...missing].join(', ')})` });
      }
    }
    if (ts.isBlock(fn.body)) {
      const from = fn.body.getStart() + 1;
      list.push({ start: from, end: from, text: ` ${text}${more}` });
    } else {
      const contextual = checker.getContextualType(fn);
      const signature = contextual && checker.getSignaturesOfType(contextual, ts.SignatureKind.Call)[0];
      const plain = signature && checker.getReturnTypeOfSignature(signature).flags & F.Void;
      list.push({ start: fn.body.getStart(), end: fn.body.getStart(), text: `{ ${text}${more} ${plain ? '' : 'return '}` },
        { start: fn.body.end, end: fn.body.end, text: '; }' });
    }
    change(fn, list);
  }
  // Callback methods that skip gaps.
  function skipping(name, node, access, array, element, mixed) {
    const reduces = name === 'reduce' || name === 'reduceRight';
    const at = reduces ? 1 : 0;
    const callback = node.arguments[0];
    let fn = inline(callback);
    if (fn && guarded(fn)) {
      // The result keeps the gaps: elements it stores as undefined would be told from them no more.
      if (name === 'map' && gives(fn) && !readAtOnce(node)) return stop(node, 'map to values that may be undefined');
      return undefined;
    }
    if (mixed) return stop(node, `${name} of an array that stores undefined and may have gaps`);
    const kind = kindOf(element, array);
    // (Nothing to skip: each `undefined` is an element.)
    const all = solid(array);
    if (!all) kind.tells = true;
    if (kind.generic) return stop(node, `${name} of an array of a type parameter`);
    if (!callback) return stop(node, name);
    if (reduces && node.arguments.length >= 2 && fn && (all || !kind.marks) && !node.typeArguments && fn.parameters.length && !fn.parameters[0].type) {
      // (`reduce` would take the accumulator for an element: a gap too.)
      const [first] = fn.parameters;
      const start = checker.getBaseTypeOfLiteralType(typeAt(node.arguments[1]));
      if (ts.isIdentifier(first.name) && !hasGap(start) && fn.getChildren().some(child => child.kind === K.OpenParenToken)) {
        return change(first, [{ start: first.end, end: first.end, text: `: ${types.text(start, node, true)}` }]);
      }
    }
    if (all && fn && (!reduces || node.arguments.length >= 2)) return undefined;
    if (reduces && node.arguments.length < 2) {
      if (all || kind.marks || !fn || fn.parameters.length > 2 || runsCode(fn.body)) return stop(node, `${name} without an initial value`);
      return replace(access.expression, `${access.expression.getText()}.filter((__tsr_v): __tsr_v is Exclude<typeof __tsr_v, ${GAP}> => { ${guard('__tsr_v')} return false; return true; })`);
    }
    if (!fn) {
      // A function given by name: called with the arguments it takes.
      const signature = checker.getSignaturesOfType(typeAt(callback), ts.SignatureKind.Call);
      if (!pure(callback) || signature.length !== 1 || signature[0].parameters.some(parameter => parameter.valueDeclaration?.dotDotDotToken)) return stop(node, `${name} of a function value`);
      const names = ['__tsr_a', '__tsr_b', '__tsr_c', '__tsr_d'].slice(0, Math.min(signature[0].parameters.length, reduces ? 3 : 2) || 1);
      return replace(callback, `(${names.join(', ')}) => ${callback.getText()}(${names.slice(0, signature[0].parameters.length).join(', ')})`);
    }
    if (fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) && name !== 'forEach') return stop(node, 'an async callback over an array that may have gaps');
    const names = fn.parameters.map(parameter => ts.isIdentifier(parameter.name) ? parameter.name.text : '__tsr_item');
    if (fn.parameters.some(parameter => parameter.dotDotDotToken)) return stop(node, 'a rest parameter of a callback');
    while (names.length <= at) names.push(['__tsr_acc', '__tsr_item'][reduces ? names.length : 1]);
    let more = '';
    if (kind.marks) {
      if (names.length <= at + 1) names.push('__tsr_at');
      let all = access.expression.getText();
      if (fresh(array)) {
        if (names.length <= at + 2) names.push('__tsr_all');
        all = names[at + 2];
      } else if (!settled(access.expression, fn)) return stop(node, `${name} of an array the callback may replace`);
      more = ` && !${call(kind, 'Stored', array, all, names[at + 1])}`;
    }
    const skip = { forEach: 'return', map: `return (undefined as ${GAP})`, filter: 'return false', some: 'return false', every: 'return true',
      flatMap: 'return []' }[name] ?? `return ${names[0]}`;
    if (name === 'map') {
      if (fn.type) return stop(fn, 'a callback with a written result');
    }
    if (name === 'filter' && !kind.marks) {
      // What it keeps is an array of elements.
      const item = names[0];
      const written = fn.type;
      if (written) {
        if (!ts.isTypePredicateNode(written) && written.kind !== K.BooleanKeyword) return stop(fn, 'a callback with a written result');
      }
      const signature = checker.getSignatureFromDeclaration(fn);
      const result = checker.getReturnTypeOfSignature(signature);
      const boolean = parts(result).every(part => part.flags & F.BooleanLike);
      if (!boolean && ts.isBlock(fn.body)) return stop(fn, 'a filter whose callback gives other values than booleans');
      const params = names.map((text, i) => fn.parameters[i]?.type ? `${text}: ${fn.parameters[i].type.getText()}` : text).join(', ');
      const pattern = fn.parameters[0] && !ts.isIdentifier(fn.parameters[0].name) ? ` const ${fn.parameters[0].name.getText()} = ${item};` : '';
      const type = written && ts.isTypePredicateNode(written) && written.type ? written.type.getText() : `Exclude<typeof ${item}, ${GAP}>`;
      const body = ts.isBlock(fn.body) ? fn.body.getText().slice(1, -1) : ` return ${boolean ? '' : 'Boolean('}${fn.body.getText()}${boolean ? '' : ')'}; `;
      return replace(fn, `(${params}): ${item} is ${type} => { ${guard(item)} return false;${pattern}${body}}`);
    }
    if (name === 'filter') {
      // (What it keeps may be a stored undefined.)
      if (!marked(outermost(node))) return replace(node, call(kind, 'Mark', array, node.getText()));
      if (fn.type) return stop(fn, 'a callback with a written result');
    }
    return atStart(fn, at, `${guard(names[at], more)} ${skip};`, names);
  }
  // Whether a callback given an element may give undefined back.
  function gives(fn) {
    let found = false;
    (function visit(at) {
      if (ts.isReturnStatement(at) && at !== fn.body.statements[0].thenStatement) {
        const type = at.expression ? typeAt(at.expression) : undefined;
        if (!type || hasGap(type) || parts(type).some(part => part.flags & (F.Undefined | F.Void))) found = true;
      }
      if (!found && !(at !== fn && isFunction(at))) ts.forEachChild(at, visit);
    })(fn.body);
    return found;
  }
  // Every assignment of the program to a name or property: `{ target, fn }`.
  let assignments;
  function assignmentsOf() {
    if (assignments) return assignments;
    assignments = [];
    const add = (target, at) => {
      target = strip(target);
      if (ts.isPropertyAccessExpression(target)) assignments.push({ name: target.name.text, fn: functionOf(at), at });
      else if (ts.isIdentifier(target)) assignments.push({ symbol: symbolOf(target), fn: functionOf(at), at });
      else if (ts.isArrayLiteralExpression(target)) target.elements.forEach(item => add(item, at));
      else if (ts.isSpreadElement(target)) add(target.expression, at);
      else if (ts.isObjectLiteralExpression(target)) assignments.push({ any: true, fn: functionOf(at), at });
    };
    visitAll(at => {
      if (ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind)) add(at.left, at);
      else if (ts.isForOfStatement(at) && !ts.isVariableDeclarationList(at.initializer)) add(at.initializer, at);
    });
    return assignments;
  }
  // Whether `node`, read in the callback `fn` of a method of it, names the array the method was
  // called on: nothing the callback runs assigns a name or property on the way.
  function settled(node, fn) {
    if (!pure(node)) return false;
    const steps = [];
    for (let at = strip(node); ; at = strip(at.expression)) {
      if (ts.isPropertyAccessExpression(at)) steps.push(at.name.text);
      else if (ts.isIdentifier(at) || at.kind === K.ThisKeyword) { if (ts.isIdentifier(at)) steps.push(symbolOf(at)); break; } else return false;
    }
    const outer = functionOf(fn);
    const quiet = !runsCode(fn.body);
    return !assignmentsOf().some(item => {
      if (!item.any && !steps.includes(item.name ?? item.symbol)) return false;
      if (item.at.pos >= fn.pos && item.at.end <= fn.end && item.at.getSourceFile() === fn.getSourceFile()) return true;
      // (A name the calling function alone assigns stays while the callback runs.)
      return !quiet && !(item.symbol && item.fn === outer && outer);
    });
  }
  // Whether the array a call gives is only read where a gap is read as a stored undefined.
  function readAtOnce(node) {
    const site = outermost(node);
    const parent = site.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) return ['join', 'length', 'at', 'includes'].includes(parent.name.text);
    if (ts.isForOfStatement(parent) && parent.expression === site) return true;
    return ts.isCallExpression(parent) && libraryReads(parent);
  }
  const runsCode = node => {
    let found = false;
    (function visit(at) {
      if (ts.isCallExpression(at) || ts.isNewExpression(at)) {
        const target = checker.getResolvedSignature(at)?.declaration;
        if (!target || !outside(target.getSourceFile()) || ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill'].includes(strip(at.expression).name?.text)) found = true;
      } else if (ts.isElementAccessExpression(at) && writtenElement(at)) found = true;
      if (!found) ts.forEachChild(at, visit);
    })(node);
    return found;
  };
  // `find` and the like pass `undefined` for a gap: what a destructured parameter does with it.
  function finds(node) {
    const fn = inline(node.arguments[0]);
    const parameter = fn?.parameters[0];
    if (!parameter || ts.isIdentifier(parameter.name)) return;
    atStart(fn, 0, `if (__tsr_item === undefined) throw new TypeError(${JSON.stringify(unpacked(parameter.name, "'undefined'"))});`, ['__tsr_item']);
  }
  // V8's message for destructuring undefined.
  function unpacked(pattern, what) {
    if (ts.isArrayBindingPattern(pattern)) return what.startsWith("'.") ? `${what.slice(1, -1)} is not iterable` : 'undefined is not iterable (cannot read property Symbol(Symbol.iterator))';
    const [first] = pattern.elements;
    const key = first && !first.dotDotDotToken && (first.propertyName ?? first.name);
    if (!key || !ts.isIdentifier(key)) return stop(pattern, 'a pattern over an array that may have gaps');
    return `Cannot destructure property '${key.text}' of ${what} as it is undefined.`;
  }

  // The values read out of such arrays, where TypeScript would refuse an undefined one.
  function values() {
    visitAll(node => {
      if (ts.isForOfStatement(node)) return iterated(node);
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return narrowed(node);
      if (ts.isVariableDeclaration(node)) return void unasserted(node);
      if (!ts.isExpressionNode(node) || ts.isParenthesizedExpression(node) || ts.isSpreadElement(node)) return undefined;
      const type = typeAt(node);
      return hasGap(type) ? value(node, type) : undefined;
    });
    return finish();
  }
  // `const v = a[i]!;` of a primitive that is only computed with, compared and turned into text:
  // `v` is undefined where the assertion fails, as in JavaScript.
  function unasserted(node) {
    const value = node.initializer && strip(node.initializer);
    if (!value || node.type || !ts.isIdentifier(node.name) || !(node.parent.flags & ts.NodeFlags.Const) || !ts.isNonNullExpression(node.initializer)) return;
    const type = typeAt(value);
    if (!hasGap(type) || !parts(type).every(part => part.flags & (F.NumberLike | F.StringLike | F.BooleanLike | F.Void | F.Undefined))) return;
    const numbers = parts(type).every(part => part.flags & (F.NumberLike | F.Void | F.Undefined));
    const symbol = symbolOf(node.name);
    let exact = true;
    (function visit(at) {
      if (ts.isIdentifier(at) && at !== node.name && symbolOf(at) === symbol) {
        const site = outermost(at);
        const parent = site.parent;
        const other = ts.isBinaryExpression(parent) && typeAt(parent.left === site ? parent.right : parent.left);
        exact &&= !ts.isNonNullExpression(at.parent) && (numbers && computes(parent, site) || ts.isTemplateSpan(parent) || ts.isTypeOfExpression(parent)
          || Boolean(other) && (EQUALITY.has(parent.operatorToken.kind) || parent.operatorToken.kind === K.PlusToken && parts(other).every(part => part.flags & F.StringLike))
          || ts.isCallExpression(parent) && parent.expression.getText() === 'String' && libraryReads(parent)
          || (ts.isIfStatement(parent) || ts.isConditionalExpression(parent) && parent.condition === site));
      } else if (ts.isShorthandPropertyAssignment(at) && checker.getShorthandAssignmentValueSymbol(at) === symbol) exact = false;
      if (exact) ts.forEachChild(at, visit);
    })(functionOf(node)?.body ?? node.getSourceFile());
    if (exact) replace(node.initializer, value.getText());
  }
  function iterated(node) {
    if (!ts.isVariableDeclarationList(node.initializer) || node.awaitModifier) return;
    const [declaration] = node.initializer.declarations;
    const element = typeAt(declaration.name);
    if (ts.isIdentifier(declaration.name)) {
      if (!hasGap(element) || !(node.initializer.flags & ts.NodeFlags.Const)) return;
      const property = firstRead(node.statement, declaration.name);
      if (property !== undefined) before(node.statement, thrown(declaration.name.text, `read properties of undefined (reading '${property}')`));
      return;
    }
    const iterable = types.gapped(typeAt(node.expression));
    if (!iterable) return;
    const text = `if (__tsr_item === undefined) throw new TypeError(${JSON.stringify(unpacked(declaration.name, "'.for'"))}); `
      + `${node.initializer.flags & ts.NodeFlags.Const ? 'const' : 'let'} ${declaration.name.getText()} = __tsr_item;`;
    const start = node.statement.getStart();
    const block = ts.isBlock(node.statement);
    change(node, [{ start: declaration.name.getStart(), end: declaration.name.end, text: '__tsr_item' },
      ...block ? [{ start: start + 1, end: start + 1, text: ' ' + text }] : [{ start, end: start, text: `{ ${text} ` }, { start: node.statement.end, end: node.statement.end, text: ' }' }]]);
  }
  const thrown = (name, what) => `if (${name} === undefined) throw new TypeError(${JSON.stringify('Cannot ' + what)});`;
  function before(statement, text) {
    const start = statement.getStart();
    if (ts.isBlock(statement)) change(statement, [{ start: start + 1, end: start + 1, text: ' ' + text }]);
    else change(statement, [{ start, end: start, text: `{ ${text} ` }, { start: statement.end, end: statement.end, text: ' }' }]);
  }
  // A callback given a gap whose first act is to read a property of it throws there.
  function narrowed(fn) {
    for (const [i, parameter] of fn.parameters.entries()) {
      if (!ts.isIdentifier(parameter.name) || !hasGap(typeAt(parameter.name)) || assigned(parameter.name, fn.body)) continue;
      const skips = guarded(fn);
      const body = skips ? { statements: fn.body.statements.slice(1) } : fn.body;
      const property = firstRead(body, parameter.name);
      if (property === undefined) continue;
      const text = thrown(parameter.name.text, `read properties of undefined (reading '${property}')`);
      if (skips) return void change(fn.body, [{ start: fn.body.statements[0].end, end: fn.body.statements[0].end, text: ' ' + text }]);
      return void atStart(fn, i, text, fn.parameters.map(item => item.name.getText()));
    }
  }
  function assigned(name, body) {
    const symbol = symbolOf(name);
    let found = false;
    (function visit(at) {
      if (ts.isIdentifier(at) && symbolOf(at) === symbol) {
        const parent = at.parent;
        if (ts.isBinaryExpression(parent) && parent.left === at && ts.isAssignmentOperator(parent.operatorToken.kind)
          || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)) found = true;
      }
      if (!found) ts.forEachChild(at, visit);
    })(body);
    return found;
  }
  // The property of `name` that is read before anything else runs, or undefined.
  function firstRead(node, name) {
    const symbol = symbolOf(name);
    if (!node) return undefined;
    if (node.statements) return node.statements.length ? firstRead(node.statements[0], name) : undefined;
    const isName = at => ts.isIdentifier(strip(at)) && symbolOf(strip(at)) === symbol;
    const read = at => {
      if (!at) return undefined;
      at = strip(at);
      if (ts.isPropertyAccessExpression(at)) {
        if (at.questionDotToken) return undefined;
        return isName(at.expression) ? at.name.text : read(at.expression);
      }
      if (ts.isElementAccessExpression(at) && !at.questionDotToken) {
        if (!isName(at.expression)) return read(at.expression);
        return ts.isNumericLiteral(at.argumentExpression) || ts.isStringLiteral(at.argumentExpression) ? at.argumentExpression.text : undefined;
      }
      if (ts.isPrefixUnaryExpression(at) && ![K.PlusPlusToken, K.MinusMinusToken].includes(at.operator)) return read(at.operand);
      if (ts.isBinaryExpression(at)) {
        const kind = at.operatorToken.kind;
        if (ts.isAssignmentOperator(kind)) return ts.isIdentifier(strip(at.left)) && kind !== K.EqualsToken && !LOGICAL.has(kind) || ts.isIdentifier(strip(at.left)) && kind === K.EqualsToken ? read(at.right) : undefined;
        const left = read(at.left);
        if (left !== undefined || !inert(at.left)) return left;
        return [K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken].includes(kind) ? undefined : read(at.right);
      }
      if (ts.isConditionalExpression(at)) return read(at.condition);
      if (ts.isTemplateExpression(at)) return read(at.templateSpans[0].expression);
      if (ts.isArrayLiteralExpression(at)) return at.elements.length && !ts.isSpreadElement(at.elements[0]) ? read(at.elements[0]) : undefined;
      if (ts.isObjectLiteralExpression(at)) {
        const [first] = at.properties;
        return first && ts.isPropertyAssignment(first) && !ts.isComputedPropertyName(first.name) ? read(first.initializer) : undefined;
      }
      if (ts.isCallExpression(at) || ts.isNewExpression(at)) {
        const callee = strip(at.expression);
        const own = ts.isCallExpression(at) ? read(callee) : undefined;
        if (own !== undefined) return own;
        const plain = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) && inert(callee.expression) && !isName(callee.expression);
        return plain && at.arguments?.length && !ts.isSpreadElement(at.arguments[0]) ? read(at.arguments[0]) : undefined;
      }
      return undefined;
    };
    if (ts.isExpressionStatement(node)) return read(node.expression);
    if (ts.isReturnStatement(node)) return read(node.expression);
    if (ts.isIfStatement(node)) return read(node.expression);
    if (ts.isVariableStatement(node)) return ts.isIdentifier(node.declarationList.declarations[0].name) ? read(node.declarationList.declarations[0].initializer) : undefined;
    if (ts.isBlock(node)) return firstRead(node.statements[0], name);
    return ts.isExpression(node) ? read(node) : undefined;
  }
  // A local, a literal: nothing it does can be seen.
  const inert = node => {
    node = strip(node);
    return ts.isIdentifier(node) || ts.isLiteralExpression(node) || node.kind === K.ThisKeyword;
  };

  const asserted = (node, site) => {
    for (let at = node; at !== site; at = at.parent) if (ts.isNonNullExpression(at.parent)) return true;
    return false;
  };
  // Whether an expression is only computed with, or ordered, as a number.
  function computes(parent, site) {
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      const other = typeAt(parent.left === site ? parent.right : parent.left);
      if (ARITHMETIC.has(kind) || ORDER.has(kind)) return true;
      if (kind === K.PlusToken) return parts(other).every(part => part.flags & (F.NumberLike | F.Void));
      return COMPOUND.has(kind) && parent.right === site && parts(other).every(part => part.flags & (F.NumberLike | F.Void));
    }
    if (ts.isPrefixUnaryExpression(parent)) return [K.PlusToken, K.MinusToken, K.TildeToken].includes(parent.operator);
    const callee = ts.isCallExpression(parent) && parent.arguments.includes(site) && strip(parent.expression);
    return Boolean(callee && ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Math'));
  }

  const numeric = type => parts(type).every(part => part.flags & (F.NumberLike | F.Void));
  function value(node, type) {
    const site = outermost(node);
    const parent = site.parent;
    if (asserted(node, site)) {
      // `a[i]! * 2`: JavaScript goes on with undefined, which computes as NaN. (Elsewhere a failed
      // assertion does what it does in every compiled program.)
      return parts(type).every(part => part.flags & (F.NumberLike | F.Void | F.Undefined)) && computes(parent, site) ? replace(site, `(${strip(site).getText()} ?? NaN)`) : undefined;
    }
    const orNaN = () => numeric(type) ? replace(node, `(${node.getText()} ?? NaN)`) : stop(node, 'a value that may be a gap');
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site || ts.isElementAccessExpression(parent) && parent.expression === site) {
      if (parent.questionDotToken) return undefined;
      const key = ts.isPropertyAccessExpression(parent) ? parent.name.text
        : ts.isNumericLiteral(parent.argumentExpression) || ts.isStringLiteral(parent.argumentExpression) ? parent.argumentExpression.text : stop(parent, 'an element of a value that may be a gap');
      const above = outermost(parent);
      const assigns = ts.isBinaryExpression(above.parent) && above.parent.left === above && above.parent.operatorToken.kind === K.EqualsToken;
      // (The value is evaluated before the assignment fails.)
      if (assigns && !pure(above.parent.right)) return stop(parent, 'a property set on a value that may be a gap');
      return replace(node, generic('__tsrDefined', node, node.getText(), JSON.stringify(assigns ? `set properties of undefined (setting '${key}')` : `read properties of undefined (reading '${key}')`)));
    }
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      const other = parent.left === site ? parent.right : parent.left;
      if (ARITHMETIC.has(kind)) return orNaN();
      if (kind === K.PlusToken) return parts(typeAt(other)).every(part => part.flags & F.StringLike) ? undefined : orNaN();
      if (ORDER.has(kind)) {
        // Neither order holds of undefined.
        if (pure(node) && pure(other) && ts.isIdentifier(strip(node))) return replace(parent, `(${node.getText()} !== undefined && ${parent.getText()})`);
        return orNaN();
      }
      if (COMPOUND.has(kind)) {
        if (parent.right === site) {
          if (kind === K.PlusEqualsToken && parts(typeAt(parent.left)).every(part => part.flags & F.StringLike)) return undefined;
          return orNaN();
        }
        if (!ts.isIdentifier(strip(node)) || !unread(parent)) return stop(parent, 'a compound assignment of a value that may be a gap');
        return replace(parent, `${node.getText()} = (${node.getText()} ?? ${numeric(type) ? 'NaN' : stop(parent, 'a compound assignment')}) ${COMPOUND.get(kind)} (${parent.right.getText()})`);
      }
      return undefined;
    }
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      if (parent.operator === K.ExclamationToken) return undefined;
      if ([K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)) {
        if (!ts.isIdentifier(strip(node)) || !unread(parent) || !numeric(type)) return stop(parent, 'an increment of a value that may be a gap');
        return replace(parent, `${node.getText()} = (${node.getText()} ?? NaN) ${parent.operator === K.PlusPlusToken ? '+' : '-'} 1`);
      }
      return orNaN();
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(site)) {
      const callee = strip(parent.expression);
      if (ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Math')) return orNaN();
      return undefined;
    }
    if (ts.isSpreadElement(parent) || ts.isForOfStatement(parent) && parent.expression === site) return stop(node, 'iterating a value that may be a gap');
    if (ts.isCallExpression(parent) && parent.expression === site) return stop(node, 'calling a value that may be a gap');
    return undefined;
  }
  return { seeds, arrays: () => flows(true), types: () => flows(false), uses, values };
}
