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
// `undefined`: NaN in arithmetic, `undefined` in text, a TypeError for a property of it. (The gap is
// `void` there, which the lowering reads as `undefined`, and output as an empty item.) Every use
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
import { declareGapOperation, GAP_OPERATIONS } from './gap-extras.mjs';
import { GENERIC, kindHelpers } from './gap-helpers.mjs';
import { LITERAL_CLASS } from './literal-properties.mjs';
import { createTypes, createWidener, elementName, GAP, GapProblem, hasGap, outermost, parts, stop, strip } from './gap-types.mjs';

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
const SAME = new Set(['join', 'includes', 'at', 'find', 'findIndex', 'findLast', 'findLastIndex', 'entries', 'values', 'keys', 'length']);
const SKIPPING = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap']);
// Methods whose result keeps the gaps of the array, or is an array the program holds.
const KEEPING = new Set(['slice', 'map', 'filter', 'splice', 'concat', 'sort', 'toSorted', 'fill', 'reverse', 'toReversed', 'with', 'copyWithin',
  'get', 'at', 'find', 'findLast', 'pop', 'shift', 'reduce', 'reduceRight']);
// The functions of `Object` that have a helper.
const LISTS = new Map([['keys', 'Keys'], ['values', 'Values'], ['entries', 'Entries'], ['hasOwn', 'Has']]);
const FINDS = new Set(['find', 'findIndex', 'findLast', 'findLastIndex']);

// The program written with arrays that may have gaps, or undefined where it cannot be. With `only`, a
// set of element types (see `elementName`), a write gives no other array gaps. `learned` keeps what
// was learned for the next way the program is written (`{ flags, problems }`): it starts with that, and
// from nothing where it then meets a problem that is new.
export function rewriteGapArrays(program, entry, host, errorsOf, only, learned = { flags: new Map(), problems: new Set() }) {
  let problem;
  // `flags`: what the last attempt learned about each element type (see `kindOf`).
  const write = flags => {
    problem = undefined;
    for (let attempt = 0; attempt < 16; attempt++) {
      try {
        const result = rewrite(program, entry, host, errorsOf, flags, only);
        if (result !== RESTART) return result;
      } catch (error) {
        if (process.env.TS_TO_RUST_TRACE_GAPS) console.error('gaps: ' + (error instanceof GapProblem ? error.message : error.stack));
        if (!(error instanceof GapProblem)) throw error;
        problem = error.message;
        break;
      }
    }
    return undefined;
  };
  const before = learned.flags;
  let flags = new Map(before);
  let result = write(flags);
  if (problem !== undefined && before.size && !learned.problems.has(problem)) result = write(flags = new Map());
  // (A problem met again is met at once with what led to it.)
  learned.flags = flags;
  if (problem !== undefined) learned.problems.add(problem);
  return result;
}
const RESTART = Symbol('restart');
// The kind of the arrays whose elements have a type parameter's type.
const GENERIC_KIND = 'generic';

function rewrite(program, entry, host, errorsOf, flags, only) {
  let current = program;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  const kinds = new Map();
  // The helpers each file has been given.
  const present = new Map();
  const step = pass => {
    const checker = current.getTypeChecker();
    const files = [...projectModules(current, checker, current.getSourceFile(entry.fileName))];
    const round = createRound({ program: current, checker, files, entry, kinds, flags, present, only });
    const edits = round[pass]();
    // (An array of any kind may be passed to generic code.)
    const all = kinds.has(GENERIC_KIND) ? [...kinds.values()] : undefined;
    for (const kind of kinds.values()) {
      const known = flags.get(kind.key) ?? { props: false, marks: false };
      const may = flag => all ? all.some(item => item[flag]) : kind[flag];
      const props = known.props || may('oddWrite') && may('oddRead');
      const marks = known.marks || may('stores') && may('tells');
      if (props !== known.props || marks !== known.marks) {
        for (const item of all ?? [kind]) flags.set(item.key, { props, marks });
        return RESTART;
      }
    }
    if (!edits.size) return false;
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    current = rebuild(current, host, edits, evaluated);
    return true;
  };
  // Arrays whose elements may be undefined themselves: the gap takes the place of `undefined`.
  const admitted = step('admitted');
  const seeded = step('seeds');
  if (seeded === RESTART) return RESTART;
  if (!seeded && !admitted) return undefined;
  for (let count = 0; ; count++) {
    if (count > ROUNDS) throw new GapProblem('the program could not be written with gaps in ' + ROUNDS + ' rounds');
    let changed = false;
    for (const pass of ['arrays', 'uses', 'types', 'values']) {
      changed = step(pass);
      if (changed === RESTART) return RESTART;
      if (changed) break;
    }
    if (changed) continue;
    const errors = errorsOf(current);
    if (errors.length) {
      const [error] = errors;
      throw new GapProblem('the program written does not check: ' + (error.file ? error.file.text.slice(error.start - 60, error.start + 60) + ': ' : '')
        + ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    }
    return current;
  }
}

function createRound({ program, checker, files, entry, kinds, flags, present, only }) {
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
    // (`[]` takes the type of its place.)
    if (element.flags & F.Never) return undefined;
    // (One that stores `undefined` holds gaps as it is: `placed` marks what it stores.)
    if (parts(element).some(part => part.flags & F.Undefined)) {
      const wanted = checker.getContextualType(node);
      return wanted && types.gapped(wanted) && (ts.isArrayLiteralExpression(node) || collected(node)) ? undefined : stop(node, 'an array that stores undefined among arrays that may have gaps');
    }
    // (A map over an array with gaps leaves them in what it makes, once its callback skips them.)
    const callee = ts.isCallExpression(strip(node)) && strip(strip(node).expression);
    if (arraysOnly && callee && ts.isPropertyAccessExpression(callee) && callee.name.text === 'map' && types.gapped(typeAt(callee.expression))) return undefined;
    let kind;
    try {
      kind = kindOf(element, node);
    } catch (error) {
      // (`item.runs = runs.map(run => ({ ...run, id }))`: objects whose type has no text, new in an
      // array nothing else holds, are of the type of their place.)
      const place = error instanceof GapProblem && checker.getContextualType(node);
      const given = place && types.members(place).map(types.elementOf).find(Boolean);
      if (!given || !fresh(node) && !collected(node) && !mapped(node)) throw error;
      kind = kindOf(given, node);
    }
    return replace(node, call(kind, 'Widen', node, node.getText()));
  } });
  const { symbolOf, libraryName } = widener;
  const typeAt = node => checker.getTypeAtLocation(node);
  const isFunction = node => ts.isFunctionLike(node) && !ts.isFunctionTypeNode(node);

  // Helpers: written once at the top of the file that can name their types, and imported by others.
  const want = (file, name) => (wanted.get(file) ?? wanted.set(file, new Set()).get(file)).add(name);
  const hasFile = file => present.get(file.fileName) ?? present.set(file.fileName, new Set()).get(file.fileName);

  // The element type of an array that may have gaps: `T`, never `undefined` itself. A type that no
  // module can name for the helpers (a type parameter, a type declared in a function, types of
  // several modules) has generic ones (`infers`).
  // `made`: a new array whose `undefined` elements are marked as stored, so the kind is that of the rest.
  function kindOf(element, node, made = false) {
    const own = parts(element).filter(part => !(part.flags & F.Void) && !(made && part.flags & F.Undefined));
    if (!own.length || own.some(part => part.flags & (F.Undefined | F.Any | F.Unknown))) return stop(node, 'elements that may be undefined themselves');
    const files_ = new Set();
    let generic = false;
    let local = false;
    (function scan(type, depth) {
      if (depth > 6) return;
      if (type.flags & F.Instantiable) generic = true;
      for (const symbol of [type.aliasSymbol, type.symbol]) {
        const declaration = symbol?.declarations?.[0];
        if (!declaration || outside(declaration.getSourceFile()) || !(ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)
          || ts.isTypeAliasDeclaration(declaration) || ts.isEnumDeclaration(declaration))) continue;
        if (!ts.isSourceFile(declaration.parent)) local = true;
        files_.add(declaration.getSourceFile());
        if (symbol === type.symbol || symbol === type.aliasSymbol) return;
      }
      if (type.isUnionOrIntersection()) type.types.forEach(part => scan(part, depth + 1));
      else if (type.flags & F.Object && type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(part => scan(part, depth + 1));
    })(element, 0);
    if (generic || local || files_.size > 1) {
      const written = made ? types.dense(element, node) : types.text(element, node, false);
      const key = generic ? GENERIC_KIND : 'infers:' + written;
      if (!kinds.has(key)) {
        kinds.set(key, { key, text: 'T', written: generic ? undefined : written, n: generic ? 'G' : kinds.size + 1, infers: true, ...flags.get(key) ?? { props: false, marks: false } });
      }
      return kinds.get(key);
    }
    const [declared] = files_;
    const text = made ? types.dense(element, declared ?? node) : types.text(element, declared ?? node, false);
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
      if (GAP_OPERATIONS.includes(name)) return void list.push(declareGapOperation(name));
      const kind = [...kinds.values()].find(kind => name.endsWith(kind.n) && new RegExp(`^__tsr[A-Za-z]+${kind.n}$`, 'u').test(name));
      // (A generic helper takes the arrays of any module: each has its own.)
      const home = kind.infers ? file : files.find(item => item.fileName === kind.host);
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
      for (const other of [...Object.keys(helpers), ...GAP_OPERATIONS]) if (other !== name && body.includes(other + '(')) place(file, other);
      list.push(files.length === 1 || kind.infers ? body : body.replace(/^function (\w+)/u, 'export function $1'));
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

  // Arrays of elements that may be undefined themselves (`(Cell | undefined)[]`) with a write that may
  // leave gaps: every array type of the program with such elements is written with the gap in place of
  // `undefined`, and an `undefined` the program puts in one is a stored element (`stores`).
  function admitted() {
    const own = type => parts(type).filter(part => !(part.flags & (F.Undefined | F.Void)));
    const name = type => elementName(checker, type);
    const admits = type => parts(type).some(part => part.flags & F.Undefined) && !parts(type).some(part => part.flags & (F.Any | F.Unknown | F.Void)) && own(type).length > 0;
    const written = new Set();
    visitAll(node => {
      const target = writtenElement(node);
      if (!target || bounds.within(target) || bounds.selfAsserted(target) || !(typeAt(target.argumentExpression).flags & F.NumberLike)) return;
      const element = types.members(typeAt(target.expression)).map(types.elementOf).find(Boolean);
      if (element && admits(element) && chosen(element)) written.add(name(element));
    });
    if (!written.size) return edits;
    for (const file of files) {
      (function visit(node) {
        const element = ts.isArrayTypeNode(node) ? node.elementType
          : (ts.isTypeReferenceNode(node) && ['Array', 'ReadonlyArray'].includes(node.typeName.getText()) && libraryName(node.typeName)
            || (ts.isNewExpression(node) || ts.isCallExpression(node)) && libraryName(node.expression, 'Array')) ? node.typeArguments?.[0] : undefined;
        const type = element && checker.getTypeFromTypeNode(element);
        if (type && admits(type) && written.has(name(type))) {
          let union = element;
          while (ts.isParenthesizedTypeNode(union)) union = union.type;
          const empty = ts.isUnionTypeNode(union) ? union.types.filter(part => part.kind === K.UndefinedKeyword) : [];
          if (empty.length) empty.forEach(part => replace(part, GAP));
          else replace(element, `(${types.withGap(type, element)})`);
        }
        ts.forEachChild(node, visit);
      })(file);
    }
    return finish();
  }
  // Whether a write may give arrays of these elements gaps.
  const chosen = element => !only || only.has(elementName(checker, element));
  // Whether a value may be undefined, or a gap.
  const mayMiss = type => parts(type).some(part => part.flags & (F.Undefined | F.Void));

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
    return Boolean(element) && !parts(element).some(part => part.flags & (F.Any | F.Unknown | F.Undefined | F.Void)) && chosen(element);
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
      // An array without gaps where another arm, or another element, may have them.
      else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(arm => alike(arm, typeAt(node)));
      else if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken].includes(node.operatorToken.kind)) [node.left, node.right].forEach(arm => alike(arm, typeAt(node)));
      else if (ts.isArrayLiteralExpression(node) && types.elementOf(typeAt(node))) {
        node.elements.forEach(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item) || alike(item, types.elementOf(typeAt(node))));
      }
      else if (ts.isYieldExpression(node) && node.expression && !node.asteriskToken) {
        const type = checker.getContextualType(node.expression);
        if (type && !(type.flags & (F.Any | F.Unknown))) flow(node.expression, type, () => stop(node, 'a yielded value or array that may have gaps'));
        else if (types.holdsGaps(typeAt(node.expression))) stop(node, 'a yielded array that may have gaps');
      }
    });
    return finish();
  }
  // An expression that is one of several giving values of `type`.
  function alike(value, type) {
    if (!types.holdsGaps(type)) return;
    // (An assignment is the value it stores.)
    for (let inner = strip(value); ts.isBinaryExpression(inner) && inner.operatorToken.kind === K.EqualsToken; inner = strip(inner.right)) value = inner.right;
    const literal = strip(value);
    if (ts.isArrayLiteralExpression(literal) && !literal.elements.length) return;
    // (`empty ? [{ ...base }] : runs`: new objects beside objects of a type with a name take that type.)
    if (ts.isArrayLiteralExpression(literal) && literal.elements.every(ts.isObjectLiteralExpression)) {
      const own = types.elementOf(typeAt(literal));
      const others = types.members(type).map(types.elementOf).filter(element => element && element !== own && parts(element).some(part => part.flags & F.Void)
        && parts(element).every(part => part.flags & (F.Object | F.Void)));
      if (own && others.length === 1 && !(own.symbol?.flags & ts.SymbolFlags.Interface) && checker.isTypeAssignableTo(own, others[0])) {
        return void replace(value, `(${value.getText()} as (${types.withGap(others[0], value)})[])`);
      }
    }
    for (const place of types.missing(type, typeAt(value))) {
      if (place.dynamic || place.optional) continue;
      if (place.base) widener.declaration(place.base, place.path);
      else if (place.path.length) widener.expression(value, place.path, type);
    }
  }
  // `from` flowing to a place of type `type`, whose declaration `widen` adds a gap to.
  function flow(from, type, widen) {
    if (!arraysOnly && readsUndefined(from, type)) return;
    const have = typeAt(from);
    for (const place of types.missing(have, type)) {
      // (Before the element reads are written, what is read off one, `runs.map(run => run.image)`, has no
      // type yet: `types` decides.)
      if (place.dynamic && arraysOnly) continue;
      if (place.dynamic) stop(from, 'an array that may have gaps used as a dynamic value');
      // (An element read: narrowed yet by what is written for the uses.)
      if (arraysOnly && !place.base && !place.path.length) continue;
      if (place.optional) {
        // (`rows.map((_, i) => notes[i])`: what it reads of a gap is an `undefined` it stores.)
        if (arraysOnly && (place.base || place.path.length)) {
          if (readsUndefined(from, type)) return;
          continue;
        }
        if (place.base || place.path.length) stop(from, 'an array that may have gaps among arrays that store undefined');
        // (The value itself: `undefined` is what the place takes.)
        if (ts.isIdentifier(strip(from))) replace(from, `(${from.getText()} === undefined ? undefined : ${from.getText()})`);
        else if (!parts(have).some(part => part.flags & F.Null)) replace(from, `(${from.getText()} ?? undefined)`);
        else {
          const text = types.text(have, from).split(' | ').filter(part => part !== 'undefined').join(' | ');
          const kind = [...kinds.values()].find(item => (item.written ?? item.text) === text) ?? stop(from, 'a value that may be a gap');
          replace(from, call(kind, 'Optional', from, from.getText()));
        }
        continue;
      }
      if (place.base) widener.declaration(place.base, place.path);
      else widen(place.path);
    }
    for (const place of types.missing(type, have)) {
      if (place.dynamic || place.optional && !place.base && !place.path.length) continue;
      // An array made with `undefined` elements where one that may have gaps goes: they are stored ones.
      // (`placed` marks them.)
      if (place.optional && !place.base && place.path.length === 1 && place.path[0] === 0 && (ts.isArrayLiteralExpression(strip(from)) || collected(from))) continue;
      if (place.base) widener.declaration(place.base, place.path);
      else if (place.path.length) widener.expression(from, place.path, type);
    }
  }
  // Writes the reads of gaps in what `node` makes (`rows.map((_, i) => ({ note: notes[i] }))`) as the
  // `undefined` they give, where its type takes `undefined` and no gap. Whether there was one.
  function readsUndefined(node, type) {
    const held = ts.isIdentifier(strip(node)) ? symbolOf(strip(node))?.valueDeclaration : undefined;
    if (held) {
      if (!ts.isVariableDeclaration(held) || held.type || !held.initializer || !(held.parent.flags & ts.NodeFlags.Const)) return false;
      node = held.initializer;
    }
    const list = [];
    const at = (start, end, text) => list.push({ start, end, text });
    (function write(node, type) {
      if (!type || type.flags & (F.Any | F.Unknown)) return;
      node = strip(node);
      const before = list.length;
      const element = types.members(type).map(types.elementOf).find(Boolean);
      const marks = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text.startsWith('__tsrMark');
      const made = marks ? strip(node.arguments[0]) : node;
      if (ts.isConditionalExpression(made)) [made.whenTrue, made.whenFalse].forEach(arm => write(arm, type));
      else if (ts.isObjectLiteralExpression(made)) {
        for (const property of made.properties) {
          if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name)) continue;
          const wanted = types.members(type).map(part => part.getProperty(property.name.text)).filter(Boolean).map(symbol => checker.getTypeOfSymbol(symbol));
          if (wanted.length === 1) write(property.initializer, wanted[0]);
        }
      } else if (ts.isArrayLiteralExpression(made)) made.elements.forEach(item => ts.isSpreadElement(item) || ts.isOmittedExpression(item) || write(item, element));
      else if (element && ts.isCallExpression(made) && !made.typeArguments) {
        const callee = strip(made.expression);
        const fn = ts.isPropertyAccessExpression(callee) && callee.name.text === 'map'
          && types.members(typeAt(callee.expression)).every(part => types.isArray(part) && !types.gapped(part)) && inline(made.arguments[0]);
        if (!fn || fn.type || fn.modifiers?.length) return;
        if (!ts.isBlock(fn.body)) write(fn.body, element);
        else (function visit(inner) {
          if (ts.isReturnStatement(inner) && inner.expression) write(inner.expression, element);
          else if (!ts.isFunctionLike(inner) && !ts.isClassLike(inner)) ts.forEachChild(inner, visit);
        })(fn.body);
      } else {
        const have = parts(typeAt(made));
        if (!have.some(part => part.flags & F.Void) || have.every(part => part.flags & F.Void)) return;
        if (!parts(type).some(part => part.flags & F.Undefined) || parts(type).some(part => part.flags & F.Void)) return;
        const text = made.getText();
        if (ts.isIdentifier(made)) at(made.getStart(), made.end, `(${text} === undefined ? undefined : ${text})`);
        else if (!have.some(part => part.flags & F.Null)) at(made.getStart(), made.end, `(${text} ?? undefined)`);
      }
      // (An array without gaps, in a place that has none: no mark tells its `undefined` apart.)
      if (marks && list.length > before && element && !types.gapped(type)) {
        at(node.getStart(), node.arguments[0].getStart(), '');
        at(node.arguments[0].end, node.end, '');
      }
    })(node, type);
    return list.length > 0 && (change(node, list) || true);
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
    flow(value, type, path => fn.type ? widener.node(fn.type, [...steps, ...path]) : contextualResult(fn, [...steps, ...path]));
  }
  // The result a callback must give is part of a type written elsewhere: of the program's own, where
  // `(rows: Row[]) => Row[]` writes the array, or not to be changed.
  function contextualResult(fn, path) {
    const contextual = checker.getContextualType(fn);
    const signatures = contextual ? checker.getSignaturesOfType(checker.getNonNullableType(contextual), ts.SignatureKind.Call) : [];
    const declared = signatures.length === 1 ? signatures[0].declaration : undefined;
    if (path.length && declared?.type && !declared.typeParameters && !outside(declared.getSourceFile())) return widener.node(declared.type, path);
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
  // Whether the elements of a tuple, `run(...args)` with `args: Parameters<typeof run>`, have the types
  // of the parameters they are given to, gaps included.
  function given(type, parameters) {
    if (!checker.isTupleType(type) || type.target.hasRestElement) return false;
    return checker.getTypeArguments(type).every((have, i) => {
      const parameter = parameters[i];
      if (!parameter || parameter.dotDotDotToken) return false;
      const wanted = parameter.type ? checker.getTypeFromTypeNode(parameter.type) : typeAt(parameter);
      return !types.missing(have, wanted).length && !types.missing(wanted, have).length;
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
    if (!own && /^__tsr/u.test(callee.getText()) || shows(callee)) return;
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
        if (spread && !rest && i === node.arguments.length - 1 && given(typeAt(value), target.parameters.slice(i))) return;
        if (spread && !rest) { if (types.gapped(typeAt(value)) || types.holdsGaps(typeAt(value))) stop(argument, 'spread arguments'); return; }
        // (A helper takes any array that may have gaps.)
        if (ts.isFunctionDeclaration(target) && target.name?.text.startsWith('__tsr')) return;
        if (parameter.type?.kind === K.UnknownKeyword && !spread && onlyShown(parameter)) return types.holdsGaps(typeAt(value)) || types.gapped(typeAt(value)) ? shown(typeAt(value), argument) : undefined;
        flow(value, type, path => widener.declaration(parameter, path));
        return;
      }
      let type = checker.getTypeOfSymbolAtLocation(parameter, node);
      const rest = parameter.valueDeclaration && ts.isParameter(parameter.valueDeclaration) && parameter.valueDeclaration.dotDotDotToken;
      if (rest && !spread) type = types.elementOf(checker.getNonNullableType(type)) ?? type;
      if (libraryReads(node) || shows(callee)) return;
      // (Written as calls of helpers: see `use`.)
      if (method && libraryName(callee.expression, 'Object') && LISTS.has(method) && types.gapped(typeAt(value))) return;
      if (ts.isArrowFunction(strip(value)) || ts.isFunctionExpression(strip(value))) return;
      if (ts.isNewExpression(node) && entries(node, strip(value))) return;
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
      if (name === 'Array' && method === 'concat' && !types.gapped(typeAt(receiver)) && types.gapped(typeAt(value))) {
        // (A new array: the one it starts with has no gaps.)
        const kind = kindOf(types.gapped(typeAt(value)), node);
        return void change(node, [{ start: receiver.getStart(), end: receiver.end, text: call(kind, 'Widen', node, receiver.getText()) }]);
      }
      if (steps) flow(value, type, path => widener.expression(receiver, [...steps, ...path]));
      else if (places.some(place => place.dynamic)) arraysOnly || stop(argument, 'an array that may have gaps used as a dynamic value');
      else if (types.missing(have, type).some(place => place.base || place.path.length)) {
        if (!(spread && method && libraryName(callee.expression, 'Math'))) stop(argument, 'an array that may have gaps given to a library function');
      }
    });
  }
  // `new Map<string, number[]>([['a', xs]])`, `new Set<number[]>([xs])`: the type arguments written.
  // Whether they took a gap.
  function entries(node, list) {
    const at = { Map: 1, Set: 0 }[node.expression.getText()];
    const written = at !== undefined && node.typeArguments?.[at];
    if (!written || !ts.isArrayLiteralExpression(list) || !libraryName(node.expression)) return false;
    let found = false;
    for (const item of list.elements) {
      const value = at === 0 ? item : ts.isArrayLiteralExpression(strip(item)) ? strip(item).elements[1] : undefined;
      if (!value || ts.isSpreadElement(value)) continue;
      for (const place of types.missing(typeAt(value), checker.getTypeFromTypeNode(written))) {
        if (place.dynamic || place.optional) continue;
        found = true;
        if (place.base) widener.declaration(place.base, place.path);
        else widener.node(written, place.path);
      }
    }
    return found;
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
  // A new array a library call makes, whose `undefined` elements it stored.
  const collected = node => ts.isCallExpression(strip(node)) && collects(strip(node));
  // `new Array(n)`, `Array(n)`.
  const makes = node => ts.isNewExpression(node) || ts.isCallExpression(node) && ts.isIdentifier(node.expression)
    && node.expression.text === 'Array' && libraryName(node.expression);
  // `xs.map(x => ({ ... }))`: a new array of new objects.
  const mapped = node => {
    const callee = ts.isCallExpression(strip(node)) && strip(strip(node).expression);
    const fn = callee && ts.isPropertyAccessExpression(callee) && callee.name.text === 'map' && types.members(typeAt(callee.expression)).every(types.isArray)
      && inline(strip(node).arguments[0]);
    return Boolean(fn) && !ts.isBlock(fn.body) && ts.isObjectLiteralExpression(strip(fn.body));
  };
  // An expression that makes a new array nothing else holds.
  function fresh(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node) || makes(node)) return true;
    if (!ts.isCallExpression(node)) return false;
    const callee = strip(node.expression);
    if (ts.isPropertyAccessExpression(callee) && ['sort', 'reverse', 'fill'].includes(callee.name.text) && types.gapped(typeAt(callee.expression))) return fresh(callee.expression);
    if (ts.isIdentifier(callee)) return /^__tsr(Made|Slice|Splice|Mark|Sorted|Widen|Concat|Reversed|With\d|WithG|Values|Dense)/u.test(callee.text);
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
    if (ts.isIdentifier(callee)) return /^__tsrMark/u.test(callee.text) || /^__tsr(Made|Slice|Sorted|SortOf)/u.test(callee.text) && solid(node.arguments[0]);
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
      if (ts.isParameter(node) && node.dotDotDotToken) gathered(node);
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && kinds.has(GENERIC_KIND)) defines(node);
      if (ts.isArrayBindingPattern(node)) return lift(node);
      if (ts.isBindingElement(node) && node.dotDotDotToken && ts.isArrayBindingPattern(node.parent)) {
        const element = types.gapped(typeAt(node.name));
        const kind = element && kindOf(element, node);
        if (kind) kind.stores = true;
        // (Written as reads of the elements: see `unpack`.)
        const from = sourceOf(node.parent);
        if (from && types.gapped(from)) return;
        if (kind?.marks) stop(node, 'a rest binding of an array that stores undefined and may have gaps');
        return;
      }
      if (!ts.isExpressionNode(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSpreadElement(node)) return;
      // `new Array(n)` where an array that may have gaps goes: all gaps. (`new Array(n).fill(0)` has none.)
      if (makes(node) && libraryName(node.expression, 'Array') && node.arguments?.length === 1 && typeAt(node.arguments[0]).flags & F.NumberLike
          && !ts.isPropertyAccessExpression(ts.walkUpParenthesizedExpressions(node.parent)) && pure(node.arguments[0]) && types.gapped(checker.getContextualType(node) ?? typeAt(node))) {
        return replace(node, generic('__tsrMade', node, node.arguments[0].getText()));
      }
      const type = typeAt(node);
      const element = types.gapped(type);
      if (ts.isCallExpression(node)) {
        flattened(node);
        const callee = strip(node.expression);
        if (types.holdsGaps(type) && ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Promise')) stop(node, `Promise.${callee.name.text} of arrays or values that may have gaps`);
      }
      if ((element || types.holdsGaps(type)) && unguarded(node)) return;
      if (element) use(node, element);
      else {
        placed(node, type);
        if (types.holdsGaps(type)) holder(node);
      }
    });
    return finish();
  }
  // A new array made with `undefined` elements where one that may have gaps goes (`{ notes: ['a', undefined] }`):
  // they are stored ones.
  function placed(node, type) {
    if (!ts.isArrayLiteralExpression(node) && !collected(node) || marked(outermost(node))) return;
    const own = types.members(type).map(types.elementOf).find(Boolean);
    const wanted = own && mayMiss(own) && checker.getContextualType(node);
    const element = wanted && types.gapped(wanted);
    if (element) stored(node, element);
  }
  // The array of a rest parameter: the `undefined` arguments of a call are stored ones.
  function gathered(parameter) {
    const element = ts.isIdentifier(parameter.name) && types.gapped(typeAt(parameter.name));
    const { body } = parameter.parent;
    if (!element || !body) return;
    const kind = kindOf(element, parameter);
    kind.stores = true;
    if (!kind.marks) return;
    if (!ts.isBlock(body)) stop(parameter, 'a rest parameter of an expression body whose array may have gaps');
    if (/^__tsrMark/u.test(body.statements[0]?.getText() ?? '')) return;
    const from = body.getStart() + 1;
    change(body, [{ start: from, end: from, text: ` ${call(kind, 'Mark', parameter, parameter.name.text)};` }]);
  }
  // Generic code takes each `undefined` element for a gap: no element may be one the program stored.
  function defines(node) {
    const signature = checker.getResolvedSignature(node);
    if (!signature?.declaration || outside(signature.declaration.getSourceFile()) || signature.declaration.name?.getText().startsWith('__tsr')) return;
    const given = [...checker.getTypeArgumentsForResolvedSignature(signature) ?? [], ...ts.isNewExpression(node) && typeAt(node).objectFlags & ts.ObjectFlags.Reference
      ? checker.getTypeArguments(typeAt(node)) : []];
    if (given.some(type => parts(type).some(part => part.flags & (F.Undefined | F.Any | F.Unknown)))) stop(node, 'generic code with arrays that may have gaps, given a type that may be undefined');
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
      if (!ts.isCallExpression(access) || access.arguments.length) stop(node, 'flat');
      // (The gaps are in what the elements of its rows hold: they stay as they are.)
      if (!element) return;
      const kind = kindOf(element, node);
      kind.tells = true;
      if (kind.marks) {
        kind.stores = true;
        return void replace(access, call(kind, 'Mark', node, `${site.getText()}.flatMap(__tsr_row => ${call(kind, 'Dense', node, '__tsr_row')})`));
      }
      replace(access, `${site.getText()}.flatMap(__tsr_row => __tsr_row.filter((__tsr_v): __tsr_v is ${kept(element, node, '__tsr_v')} => __tsr_v !== undefined${MARK}))`);
    }
  }
  // The type of the elements that are no gaps, for the element `name`. (The lowering reads a
  // conditional type of a type parameter as no type.)
  const kept = (element, node, name) => parts(element).some(part => part.flags & F.Instantiable)
    ? types.text(element, node) : `Exclude<typeof ${name}, ${GAP}>`;
  // The rows a `flatMap` callback gives: their gaps are left out.
  function flattened(node) {
    const callee = strip(node.expression);
    const fn = ts.isPropertyAccessExpression(callee) && callee.name.text === 'flatMap' && inline(node.arguments[0]);
    if (!fn) return;
    // (Where stored `undefined` elements are told apart: what is left of the rows is, and marked so.)
    const rows = [];
    const leave = value => {
      const row = types.gapped(typeAt(value));
      if (!row || /^__tsrDense/u.test(value.getText())) return;
      const kind = kindOf(row, value);
      kind.tells = true;
      if (kind.marks) {
        if (rows.some(other => other.kind !== kind)) stop(value, 'flatMap to arrays that store undefined and may have gaps');
        return void rows.push({ kind, value });
      }
      replace(value, `(${value.getText()}).filter((__tsr_v): __tsr_v is ${kept(row, value, '__tsr_v')} => { ${guard('__tsr_v')} return false; return true; })`);
    };
    if (!ts.isBlock(fn.body)) leave(fn.body);
    else (function visit(at) {
      if (ts.isReturnStatement(at) && at.expression) leave(at.expression);
      else if (!isFunction(at)) ts.forEachChild(at, visit);
    })(fn.body);
    if (!rows.length) return;
    const [{ kind }] = rows;
    kind.stores = true;
    const edits = rows.map(({ value }) => ({ start: value.getStart(), end: value.end, text: call(kind, 'Dense', value, value.getText()) }));
    if (!marked(outermost(node))) {
      const [before, after] = call(kind, 'Mark', node, '\0').split('\0');
      edits.push({ start: node.getStart(), end: node.getStart(), text: before }, { start: node.end, end: node.end, text: after });
    }
    change(node, edits);
  }
  // The names of `node:util` as the front end writes them, and the console.
  const shows = callee => ts.isIdentifier(callee) ? ['__tsrUtilInspect', '__tsrUtilFormat'].includes(callee.text)
    : ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'console');
  // Output shows the gaps as empty items, and the plain properties.
  function shown(type, node) {
    const seen = new Set();
    (function walk(type) {
      if (seen.has(type) || !types.holdsGaps(type) && !types.gapped(type)) return;
      seen.add(type);
      for (const part of types.members(type)) {
        const element = types.elementOf(part);
        if (element) {
          if (hasGap(element)) {
            if (parts(element).some(item => item.flags & F.Undefined)) stop(node, 'output of an array that stores undefined and may have gaps');
            const kind = kindOf(element, node);
            kind.tells = kind.oddRead = true;
          }
          walk(element);
        } else types.inner(part).forEach(walk);
      }
    })(type);
  }
  // Output and comparisons that would show the gaps or the properties.
  function seen(node, argument, held = false) {
    if (libraryReads(node)) return;
    const callee = strip(node.expression);
    const value = ts.isSpreadElement(argument) ? argument.expression : argument;
    if (shows(callee)) {
      if (ts.isSpreadElement(argument)) stop(argument, 'spread arguments of an array that may have gaps');
      return void shown(typeAt(value), argument);
    }
    const target = checker.getResolvedSignature(node)?.declaration;
    if (target && !outside(target.getSourceFile()) && !target.getText().startsWith('declare')) return;
    if (!target && ts.isIdentifier(callee) && callee.text.startsWith('__tsr')) return;
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
    const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
    if (receiver && ts.isIdentifier(receiver) && libraryName(receiver) && ['Object', 'Reflect'].includes(receiver.text)
        && !(receiver.text === 'Object' && ['is', 'freeze', ...held ? ['keys', 'values', 'entries', 'hasOwn'] : []].includes(method))) stop(argument, `${method} may show the gaps of an array`);
    const parameter = checker.getContextualType(argument);
    if (held && receiver?.getText() === 'Object') return;
    if (parameter && parameter.flags & (F.Any | F.Unknown | F.NonPrimitive)) stop(argument, `${method} may show the gaps of an array`);
  }
  // Whether a parameter typed `unknown` is only shown, serialized or tested: the function is
  // compiled for the type of each argument, which output then reads.
  const showing = new Map();
  function onlyShown(parameter) {
    if (showing.has(parameter)) return showing.get(parameter);
    showing.set(parameter, true);
    const fn = parameter.parent;
    const symbol = ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken && symbolOf(parameter.name);
    let only = Boolean(symbol && ts.isFunctionDeclaration(fn) && fn.body);
    if (only) (function visit(at) {
      if (ts.isIdentifier(at) && symbolOf(at) === symbol) {
        const site = outermost(at);
        const parent = site.parent;
        const call = ts.isCallExpression(parent) && parent.arguments.includes(site) && parent;
        const target = call && checker.getResolvedSignature(call)?.declaration;
        const inner = target && !outside(target.getSourceFile()) && target.parameters?.[call.arguments.indexOf(site)];
        only &&= Boolean(call && (libraryReads(call) || shows(strip(call.expression)) || inner && inner.type?.kind === K.UnknownKeyword && onlyShown(inner))
          || ts.isPropertyAccessExpression(parent) && parent.expression === site && parent.name.text === 'length'
          || ts.isTypeOfExpression(parent) || ts.isBinaryExpression(parent) && EQUALITY.has(parent.operatorToken.kind));
      } else if (ts.isShorthandPropertyAssignment(at) && checker.getShorthandAssignmentValueSymbol(at) === symbol) only = false;
      if (only) ts.forEachChild(at, visit);
    })(fn.body);
    showing.set(parameter, only);
    return only;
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
        : !ts.isOmittedExpression(item) && mayMiss(typeAt(item)));
      if (reads && !marked(site)) stored(node, element);
    } else if (ts.isCallExpression(node) && !marked(site) && collects(node)) stored(node, element);
    if (ts.isElementAccessExpression(parent) && parent.expression === site) return elementUse(parent, node, element);
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) return member(parent, node, element);
    if (ts.isSpreadElement(parent)) return spread(parent, node, element);
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.InKeyword) return parent.right === site ? member_(parent, node, element, parent.left) : undefined;
    if (ts.isForInStatement(parent)) return parent.expression === site ? keyed(parent, node, element) : undefined;
    if (ts.isTemplateSpan(parent)) return textOf(node, element);
    if (ts.isBinaryExpression(parent) && [K.PlusToken, K.PlusEqualsToken].includes(parent.operatorToken.kind)) return textOf(node, element);
    if (ts.isCallExpression(parent) && parent.arguments.includes(site)) {
      const callee = strip(parent.expression);
      if (ts.isIdentifier(callee) && callee.text === 'String' && libraryName(callee)) return textOf(node, element);
      if (ts.isPropertyAccessExpression(callee) && libraryName(callee.expression, 'Object') && parent.arguments[0] === site) {
        const helper = LISTS.get(callee.name.text);
        if (helper && helper !== 'Has') {
          const kind = kindOf(element, node);
          kind.tells = kind.oddRead = true;
          if (helper === 'Values') kind.stores = true;
          return replace(parent, call(kind, helper, node, node.getText()));
        }
        if (callee.name.text === 'hasOwn' && parent.arguments.length === 2) return member_(parent, node, element, parent.arguments[1]);
      }
    }
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(site)) return seen(parent, site);
    if (ts.isVariableDeclaration(parent) && parent.initializer === site && ts.isArrayBindingPattern(parent.name)) return unpack(parent, node);
    return undefined;
  }
  // `i in a`, `Object.hasOwn(a, i)`.
  function member_(test, array, element, key) {
    const type = typeAt(key);
    const written = ts.isStringLiteralLike(strip(key)) && String(Number(strip(key).text)) === strip(key).text ? strip(key).text : undefined;
    if (!(type.flags & F.NumberLike) && written === undefined) return stop(test, 'a membership test by a key that is not a number');
    const kind = kindOf(element, array);
    kind.tells = kind.oddRead = true;
    // (The key of `in` is evaluated first.)
    if (ts.isBinaryExpression(test) && !pure(key)) return stop(test, 'a membership test by a key that runs code');
    return replace(test, call(kind, 'Has', array, array.getText(), written ?? key.getText()));
  }
  // `for (const k in a)`: the keys as the loop starts, but for those deleted since.
  function keyed(loop, array, element) {
    if (!ts.isVariableDeclarationList(loop.initializer) || !pure(array)) return stop(loop, 'for...in of an array that may have gaps');
    const [declaration] = loop.initializer.declarations;
    if (!ts.isIdentifier(declaration.name) || !(loop.initializer.flags & ts.NodeFlags.BlockScoped)) return stop(loop, 'for...in of an array that may have gaps');
    const kind = kindOf(element, array);
    kind.tells = kind.oddRead = true;
    const start = loop.statement.getStart();
    const block = ts.isBlock(loop.statement);
    // (The array the loop is over, where the body may name another by then.)
    const steady = !shrinks(loop.statement);
    const test = steady ? '' : ` if (!${call(kind, 'Has', array, array.getText(), `Number(${declaration.name.text})`)}) continue;`;
    const of = loop.getChildren().find(child => child.kind === K.InKeyword);
    return change(loop, [{ start: of.getStart(), end: of.end, text: 'of' },
      { start: loop.expression.getStart(), end: loop.expression.end, text: call(kind, 'Keys', array, array.getText()) },
      ...!test ? [] : block ? [{ start: start + 1, end: start + 1, text: test }]
        : [{ start, end: start, text: `{${test} ` }, { start: loop.statement.end, end: loop.statement.end, text: ' }' }]]);
  }
  // Whether code may take elements out of an array, or replace one.
  function shrinks(body) {
    let found = false;
    (function visit(at) {
      if (ts.isDeleteExpression(at) || ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind)
          && !ts.isIdentifier(strip(at.left)) && !ts.isElementAccessExpression(strip(at.left))) found = true;
      if (ts.isCallExpression(at)) {
        const target = checker.getResolvedSignature(at)?.declaration;
        const name = strip(at.expression).name?.text;
        if (!target || !outside(target.getSourceFile()) && !target.name?.getText().startsWith('__tsr') || ['pop', 'shift', 'splice'].includes(name)) found = true;
      }
      if (!found) ts.forEachChild(at, visit);
    })(body);
    if (found) stop(body, 'for...in over an array whose elements the loop may take out');
    return found;
  }
  // The text of an array: its elements joined, a gap and `null` as nothing.
  function textOf(node, element) {
    const site = outermost(node);
    if (parts(typeAt(node)).some(part => part.flags & (F.Undefined | F.Null | F.Void))) return stop(node, 'the text of an array that may be missing');
    if (types.members(element).some(part => !(part.flags & (F.NumberLike | F.StringLike | F.BooleanLike)))) return stop(node, 'the text of an array whose elements are objects');
    const parent = site.parent;
    return replace(ts.isCallExpression(parent) ? parent : site, `${node.getText()}.join()`);
  }
  // `const [a, b = 1, ...rest] = xs`: the elements one by one, a gap as `undefined`.
  function unpack(declaration, array) {
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1 || !ts.isVariableStatement(list.parent)) return stop(declaration, 'a destructured array that may have gaps');
    const held = temporary();
    const word = list.flags & ts.NodeFlags.Const ? 'const' : list.flags & ts.NodeFlags.Let ? 'let' : 'var';
    const from = strip(declaration.initializer);
    const made = [`const ${held} = ${from.getText()};`];
    if (hasGap(typeAt(from))) made.push(missingRow(held, ts.isIdentifier(from) ? `${from.text} is not iterable` : undefined));
    declaration.name.elements.forEach((item, i) => {
      if (ts.isOmittedExpression(item)) return;
      if (item.dotDotDotToken) return void made.push(`${word} ${item.name.getText()} = [...${held}].slice(${i});`);
      if (!item.initializer) return void made.push(`${word} ${item.name.getText()} = ${held}[${i}];`);
      const value = temporary();
      made.push(`const ${value} = ${held}[${i}];`, `${word} ${item.name.getText()} = ${value} === undefined ? ${item.initializer.getText()} : ${value};`);
    });
    return replace(list.parent, made.join(' '));
  }
  // The type of the value a destructuring pattern takes apart, where a declaration gives it.
  function sourceOf(pattern) {
    const holder = pattern.parent;
    if (ts.isParameter(holder)) return typeAt(holder);
    if (ts.isVariableDeclaration(holder)) {
      if (holder.initializer) return typeAt(holder.initializer);
      const loop = holder.parent.parent;
      return ts.isForOfStatement(loop) && !loop.awaitModifier ? types.elementOf(checker.getNonNullableType(typeAt(loop.expression))) : undefined;
    }
    const outer = sourceOf(holder.parent);
    if (!outer || holder.dotDotDotToken) return undefined;
    if (ts.isArrayBindingPattern(holder.parent)) {
      return checker.isTupleType(outer) ? checker.getTypeArguments(outer)[holder.parent.elements.indexOf(holder)] : types.elementOf(outer);
    }
    const key = holder.propertyName;
    const property = key && ts.isIdentifier(key) && checker.getPropertyOfType(checker.getNonNullableType(outer), key.text);
    return property ? checker.getTypeOfSymbol(property) : undefined;
  }
  const missingRow = (name, what = 'undefined is not iterable (cannot read property Symbol(Symbol.iterator))') => `if (${name} === undefined) throw new TypeError(${JSON.stringify(what)}); `;
  // A pattern inside a parameter, a loop variable or another pattern: named, then taken apart by a
  // declaration of its own (see `unpack`).
  function lift(pattern) {
    const type = sourceOf(pattern);
    if (!type || !types.gapped(type)) return undefined;
    let root = pattern.parent;
    while (ts.isBindingElement(root)) root = root.parent.parent;
    if (root === pattern.parent && ts.isVariableDeclaration(root) && root.initializer) return undefined;
    // (The elements are read a little later: nothing may run in between.)
    const quiet = node => ts.isBindingElement(node) && (node.initializer && !pure(node.initializer) || node.propertyName && ts.isComputedPropertyName(node.propertyName))
      ? false : !ts.forEachChild(node, child => (ts.isBindingElement(child) || ts.isObjectBindingPattern(child) || ts.isArrayBindingPattern(child)) && !quiet(child));
    const later = ts.isParameter(root) ? root.parent.parameters.slice(root.parent.parameters.indexOf(root) + 1) : [];
    const outside_ = root.name === pattern || quiet(root.name);
    if (!outside_ || later.some(parameter => parameter.initializer && !pure(parameter.initializer) || !quiet(parameter.name))) return stop(pattern, 'a destructured array that may have gaps, with a default that runs code');
    const name = temporary();
    const named = { start: pattern.getStart(), end: pattern.end, text: name };
    // (`for (const [a] of rows)`: see `iterated`.)
    if (hasGap(type) && root === pattern.parent && ts.isVariableDeclaration(root)) return undefined;
    if (ts.isParameter(root) && root.parent.asteriskToken) return stop(pattern, 'a destructured parameter of a generator');
    const text = word => ` ${hasGap(type) ? missingRow(name) : ''}${word} ${pattern.getText()} = ${name};`;
    if (ts.isParameter(root)) {
      const { body } = root.parent;
      if (!body) return undefined;
      if (ts.isBlock(body)) {
        const at = body.getStart() + 1;
        return change(root.parent, [named, { start: at, end: at, text: text('let') }]);
      }
      return change(root.parent, [named, { start: body.getStart(), end: body.getStart(), text: `{${text('let')} return ` }, { start: body.end, end: body.end, text: '; }' }]);
    }
    const list = root.parent;
    const word = list.flags & ts.NodeFlags.Const ? 'const' : list.flags & ts.NodeFlags.Let ? 'let' : 'var';
    if (ts.isForOfStatement(list.parent)) {
      const { statement } = list.parent;
      if (!ts.isBlock(statement)) return change(list.parent, [named, { start: statement.getStart(), end: statement.getStart(), text: `{${text(word)} ` }, { start: statement.end, end: statement.end, text: ' }' }]);
      const at = statement.getStart() + 1;
      return change(list.parent, [named, { start: at, end: at, text: text(word) }]);
    }
    if (!ts.isVariableStatement(list.parent) || list.declarations.length !== 1) return stop(pattern, 'a destructured array that may have gaps');
    return change(list.parent, [named, { start: list.parent.end, end: list.parent.end, text: text(word) }]);
  }
  // Whether a library call gives a new array whose `undefined` elements it stored: every one but
  // those that keep the gaps of their array, or give an array the program holds.
  function collects(node) {
    const target = checker.getResolvedSignature(node)?.declaration;
    if (!target || !outside(target.getSourceFile()) || makes(node)) return false;
    const callee = strip(node.expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
    if (name === 'flatMap' || name === 'flat' || ts.isIdentifier(callee) && callee.text === 'structuredClone') return false;
    if (['map', 'filter'].includes(name) && solid(callee.expression) || name === 'map' && fills(node, callee)) return true;
    return !name || ts.isIdentifier(callee.expression) && libraryName(callee.expression) && !(callee.expression.text === 'Object' && name === 'freeze')
      || !KEEPING.has(name);
  }
  // Whether `xs.map(f)` stores an element for each of an array without gaps: a callback that runs no
  // other code leaves none in it. (Where the result is read at once, `join` or a loop, either reads the same.)
  function fills(node, callee) {
    const fn = inline(node.arguments[0]) ?? namedFunction(node.arguments[0]);
    if (!fn || readAtOnce(node) || !types.members(typeAt(callee.expression)).every(part => types.isArray(part) && !types.gapped(part))) return false;
    let shrinks = false;
    (function visit(at) {
      if (ts.isDeleteExpression(at) || ts.isBinaryExpression(at) && ts.isAssignmentOperator(at.operatorToken.kind)
        || ts.isPrefixUnaryExpression(at) && [K.PlusPlusToken, K.MinusMinusToken].includes(at.operator) || ts.isPostfixUnaryExpression(at)) {
        shrinks ||= !ts.isIdentifier(strip(at.left ?? at.operand ?? at.expression));
      }
      // Code of the program a library function, a getter or an iteration runs.
      if (ts.isCallExpression(at) || ts.isNewExpression(at)) {
        shrinks ||= (at.arguments ?? []).some(argument => !inline(argument) && checker.getSignaturesOfType(checker.getNonNullableType(typeAt(argument)), ts.SignatureKind.Call).length);
      } else if (ts.isPropertyAccessExpression(at)) {
        shrinks ||= Boolean(symbolOf(at.name)?.declarations?.some(d => ts.isAccessor(d) && !outside(d.getSourceFile())));
      } else if (ts.isForOfStatement(at) || ts.isSpreadElement(at)) {
        shrinks ||= !types.members(typeAt(at.expression)).every(part => part.flags & F.StringLike || part.symbol?.declarations?.every(d => outside(d.getSourceFile())));
      }
      ts.forEachChild(at, visit);
    })(fn.body);
    return !shrinks && !runsCode(fn.body);
  }
  // The function a name that is never assigned stands for.
  function namedFunction(node) {
    const declaration = node && ts.isIdentifier(strip(node)) ? symbolOf(strip(node))?.valueDeclaration : undefined;
    if (declaration && ts.isFunctionDeclaration(declaration)) return declaration.body && !declaration.asteriskToken ? declaration : undefined;
    return declaration && ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && declaration.initializer
      ? inline(declaration.initializer) : undefined;
  }
  const marked = site => ts.isCallExpression(site.parent) && ts.isIdentifier(site.parent.expression) && /^__tsr(Mark|Sorted)/u.test(site.parent.expression.text);
  // A new array whose `undefined` elements are stored ones.
  function stored(node, element) {
    const kind = kindOf(element, node, true);
    kind.stores = true;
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
    held.oddRead = true;
    if (!held.props) return undefined;
    if (access.questionDotToken && ts.isPropertyAccessExpression(parent) && !parent.questionDotToken) return stop(access, 'an optional chain through an element');
    return replace(access, call(held, 'Get', array, target, index));
  }
  function write(access, parent, kind, target, index) {
    const odd = !bounds.isIndex(access);
    if (odd) kind.oddWrite = true;
    const read = (a, i) => odd ? call(kind, 'Get', access, a, i) : `${a}[${i}]`;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken) {
      if (mayMiss(typeAt(parent.right))) kind.stores = true;
      if (bounds.within(access) && !kind.marks && unread(parent)) return undefined;
      if (unread(parent)) return replace(parent, call(kind, 'Set', access, target, index, parent.right.getText()));
      if (hasGap(typeAt(parent.right))) return stop(parent, 'a write of a value that may be a gap used as a value');
      return replace(parent, call(kind, 'Put', access, target, index, parent.right.getText()));
    }
    const valued = !unread(parent);
    if (valued && odd) kind.oddRead = true;
    // The array and the index are read twice.
    const once = pure(access.expression) && pure(access.argumentExpression);
    let [array, at] = [target, index];
    let before = '';
    // (`a[i]++` as a value is the element before.)
    if (valued && ts.isPostfixUnaryExpression(parent)) {
      if (!types.members(typeAt(access)).every(part => part.flags & F.NumberLike)) return stop(parent, 'an increment of an element that is not a number');
      return replace(parent, call(kind, 'Step', access, target, index, parent.operator === K.PlusPlusToken ? '1' : '-1'));
    }
    const set = valued ? 'Put' : 'Set';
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
      return wrap(call(kind, set, access, array, at, `(${read(array, at)} ?? NaN) ${parent.operator === K.PlusPlusToken ? '+' : '-'} 1`));
    }
    const operator = COMPOUND.get(parent.operatorToken.kind);
    if (operator) {
      const text = !number && own.every(part => part.flags & F.StringLike) && operator === '+';
      if (!number && !text) return stop(parent, 'a compound write of an element that is neither a number nor a string');
      return wrap(call(kind, set, access, array, at, `(${read(array, at)} ?? ${text ? "'undefined'" : 'NaN'}) ${operator} (${parent.right.getText()})`));
    }
    // `a[i] ??= v`, `a[i] ||= v`, `a[i] &&= v`: the value is only evaluated where it is stored.
    const nullish = parent.operatorToken.kind === K.QuestionQuestionEqualsToken;
    const either = parent.operatorToken.kind === K.BarBarEqualsToken;
    if (hasGap(typeAt(parent.right))) return stop(parent, 'a logical assignment of a value that may be a gap');
    if (odd) kind.oddRead = true;
    const written = call(kind, set, access, array, at, parent.right.getText());
    if (valued) return wrap(`(${read(array, at)} ${nullish ? '??' : either ? '||' : '&&'} ${written})`);
    const site = outermost(parent);
    if (!isStatement(parent)) return stop(parent, 'a logical assignment that is not a statement');
    const missing = parts(typeAt(access)).some(part => part.flags & F.Null) ? '== null' : '=== undefined';
    const test = nullish ? `${read(array, at)} ${missing}` : either ? `!${read(array, at)}` : read(array, at);
    return replace(site.parent, `{ ${before}if (${test}) ${written}; }`);
  }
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
      return replace(callNode, kind ? call(kind, 'Resize', array, target, length) : generic('__tsrLength', array, target, length));
    }
    if (name === 'toString' && ts.isCallExpression(callNode) && callNode.expression === site && !access.questionDotToken) return textOfCall(callNode, access, element);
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
        const gap = callNode.arguments.some(argument => !ts.isSpreadElement(argument) && mayMiss(typeAt(argument)));
        if (!gap) return undefined;
        kind.stores = true;
        if (!kind.marks) return undefined;
        if (args.length !== 1) return stop(callNode, 'push of several values that may be gaps');
        return replace(callNode, call(kind, 'Push', array, target, args[0]));
      }
      case 'pop': return kind.marks ? replace(callNode, call(kind, 'Pop', array, target)) : undefined;
      case 'shift': return kind.marks ? replace(callNode, call(kind, 'Shift', array, target)) : undefined;
      case 'unshift':
        if (callNode.arguments.some(argument => ts.isSpreadElement(argument) || mayMiss(typeAt(argument)))) return stop(callNode, 'unshift of values that may be gaps');
        if (!kind.marks) return undefined;
        return args.length === 1 ? replace(callNode, call(kind, 'Unshift', array, target, args[0])) : stop(callNode, 'unshift of several values');
      case 'slice': return kind.marks ? replace(callNode, call(kind, 'Slice', array, target, args[0] ?? '0', args[1] ?? 'Infinity')) : undefined;
      case 'splice':
        if (callNode.arguments.some((argument, i) => ts.isSpreadElement(argument) || i > 1 && mayMiss(typeAt(argument)))) return stop(callNode, 'splice of values that may be gaps');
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
          return replace(callNode, call(kind, 'Sorted', array, kind.marks ? call(kind, 'Mark', array, `[...${target}]`) : `[...${target}]`, compare));
        }
        if (isStatement(callNode)) return replace(callNode, call(kind, 'Sort', array, target, compare));
        return fresh(array) ? replace(callNode, call(kind, 'Sorted', array, target, compare)) : replace(callNode, call(kind, 'SortOf', array, target, compare));
      }
      case 'reverse': return kind.marks ? replace(callNode, call(kind, 'Reverse', array, target)) : undefined;
      case 'fill':
        // (A fill of the whole of a new array stores what it is given.)
        if (args.length === 1 && makes(strip(access.expression)) && !mayMiss(typeAt(callNode.arguments[0]))) return undefined;
        if (mayMiss(typeAt(callNode.arguments[0]))) return stop(callNode, 'fill of a value that may be a gap');
        return kind.marks ? replace(callNode, call(kind, 'Fill', array, target, args[0], args[1] ?? '0', args[2] ?? 'Infinity')) : undefined;
      case 'concat': return joined(callNode, target, kind, element);
      case 'toReversed':
        kind.stores = true;
        return replace(callNode, call(kind, 'Reversed', array, target));
      case 'with':
        if (args.length !== 2 || mayMiss(typeAt(callNode.arguments[1]))) return stop(callNode, 'with of a value that may be a gap');
        kind.stores = true;
        return replace(callNode, call(kind, 'With', array, target, ...args));
      case 'copyWithin':
        kind.tells = true;
        return replace(callNode, call(kind, 'CopyWithin', array, target, args[0] ?? '0', args[1] ?? '0', args[2] ?? 'Infinity'));
      case 'flat': {
        if (args.length || types.members(element).some(types.isArray) && !types.members(element).every(types.isArray)) return stop(callNode, 'flat');
        kind.tells = true;
        if (types.members(element).every(types.isArray)) return replace(callNode, `${target}.flatMap(__tsr_row => __tsr_row)`);
        return replace(callNode, call(kind, 'Dense', array, target));
      }
      default: return stop(callNode, `${name} of an array that may have gaps`);
    }
  }

  function textOfCall(node, access, element) {
    if (types.members(element).some(part => !(part.flags & (F.NumberLike | F.StringLike | F.BooleanLike)))) return stop(node, 'the text of an array whose elements are objects');
    return replace(node, `${access.expression.getText()}.join()`);
  }
  // `a.concat(b, 1)`: the gaps of the array and of each argument stay gaps.
  function joined(node, target, kind, element) {
    let made = target;
    if (!node.arguments.length) made = call(kind, 'Concat', node, made, call(kind, 'Widen', node, '[]'));
    for (const argument of node.arguments) {
      if (ts.isSpreadElement(argument)) return stop(node, 'concat of spread arguments');
      const type = typeAt(argument);
      const arrays = types.members(type).filter(part => types.isArray(part) || checker.isTupleType(part));
      if (parts(type).some(part => part.flags & (F.Any | F.Unknown | F.TypeParameter)) || arrays.length && (arrays.length > 1 || parts(type).length > 1)) return stop(argument, 'concat of a value that may be an array');
      if (!arrays.length && hasGap(type)) return stop(argument, 'concat of a value that may be a gap');
      if (types.members(element).some(types.isArray) && arrays.length && !types.members(types.elementOf(arrays[0]) ?? type).some(types.isArray)) {
        // (An array of rows takes the elements of a row.)
        return stop(argument, 'concat of a row');
      }
      if (arrays.length && !types.gapped(type) && mayMiss(types.elementOf(arrays[0]) ?? type)) {
        // (Its `undefined` elements are stored ones.)
        if (!ts.isArrayLiteralExpression(strip(argument)) && !collected(argument)) return stop(argument, 'concat of an array that stores undefined');
        kind.stores = true;
        made = call(kind, 'Concat', node, made, kind.marks ? call(kind, 'Mark', node, argument.getText()) : argument.getText());
        continue;
      }
      const given = !arrays.length ? call(kind, 'Widen', node, `[${argument.getText()}]`)
        : types.gapped(type) ? argument.getText() : call(kind, 'Widen', node, argument.getText());
      made = call(kind, 'Concat', node, made, given);
    }
    return replace(node, made);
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
    // (Marked while the array had no gaps: see `fills`.)
    if (name === 'map' && !all && marked(outermost(node))) return stop(node, 'map to values that may be undefined');
    if (!all) kind.tells = true;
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
      return replace(access.expression, `${access.expression.getText()}.filter((__tsr_v): __tsr_v is ${kept(element, node, '__tsr_v')} => { ${guard('__tsr_v')} return false; return true; })`);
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
      } else if (fn.parameters.length > at + 2 && !ts.isIdentifier(strip(access.expression)) || !settled(access.expression, fn)) {
        return namedFirst(access.expression, node) || stop(node, `${name} of an array the callback may replace`);
      }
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
      const type = written && ts.isTypePredicateNode(written) && written.type ? written.type.getText() : kept(element, node, item);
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
  // `if (rows[at]!.some(...))` as `const list = rows[at]!; if (list.some(...))`: the array a method goes
  // through, named before a statement that evaluates nothing ahead of it.
  const listNames = new Set();
  function namedFirst(array, call) {
    let at = call;
    for (let parent = at.parent; ; at = parent, parent = at.parent) {
      if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)
        || ts.isPrefixUnaryExpression(parent) || ts.isConditionalExpression(parent) && parent.condition === at
        || ts.isBinaryExpression(parent) && parent.left === at && !ts.isAssignmentOperator(parent.operatorToken.kind)
        || (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) && parent.expression === at) continue;
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && parent.parent.declarations[0] === parent && ts.isVariableStatement(parent.parent.parent)) at = parent.parent.parent;
      else if (ts.isReturnStatement(parent) || ts.isExpressionStatement(parent) || ts.isIfStatement(parent) && parent.expression === at) at = parent;
      else return false;
      break;
    }
    if (!ts.isBlock(at.parent) && !ts.isSourceFile(at.parent)) return false;
    const text = at.getSourceFile().text;
    let name = '__tsr_list';
    for (let i = 1; text.includes(name) || listNames.has(name); i++) name = '__tsr_list' + i;
    listNames.add(name);
    return change(at, [{ start: at.getStart(), end: at.getStart(), text: `const ${name} = ${array.getText()};\n` },
      { start: array.getStart(), end: array.end, text: name }]) || true;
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
  return { admitted, seeds, arrays: () => flows(true), types: () => flows(false), uses, values };
}
