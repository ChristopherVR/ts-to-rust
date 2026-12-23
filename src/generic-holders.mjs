// Generic functions held in a plain object (`const ops = { identity, first: <T>(xs: T[]) => xs[0] }`).
// A generic function has no single compiled value, so the object cannot hold one. Where every use
// of the constant reads a member by name or destructures it, each use of a generic member is
// written as the function itself (which the lowering instantiates where it is called or passed),
// and the member leaves the object. Other members stay. A constant used any other way (printed,
// passed on, enumerated) is left for the lowering to refuse.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { genericFunctions } from './generic-aliases.mjs';

const K = ts.SyntaxKind;

// `names` records, per declaring file, the property each written-out function was, which is its
// `name` in JavaScript.
export function rewriteGenericHolders(program, entry, host, errorsOf, names) {
  const checker = program.getTypeChecker();
  const root = program.getSourceFile(entry.fileName);
  const files = [...projectModules(program, checker, root)];
  const { walk, resolve, generic, reachedEarly } = genericFunctions(checker);

  const unwrap = node => {
    while (node && (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)
        || ts.isAsExpression(node) && ts.isTypeReferenceNode(node.type) && node.type.typeName.getText() === 'const')) {
      node = node.expression;
    }
    return node;
  };
  const isFunction = node => Boolean(node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)));
  const memberName = property => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ? property.name.text : undefined;

  // Names no source uses, for the functions written out of an object.
  let taken;
  const fresh = base => {
    if (!taken) {
      taken = new Set();
      for (const file of files) walk(file, node => { if (ts.isIdentifier(node)) taken.add(node.text); });
    }
    let name = base.replace(/[^A-Za-z0-9_]/gu, '_');
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
    taken.add(name);
    return name;
  };

  // The generic members of an object literal, by name; none where the literal cannot be read
  // member by member.
  function genericMembers(literal, symbol, statement) {
    const members = new Map();
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property) || property.name && ts.isComputedPropertyName(property.name)
          || ts.isAccessor(property)) return new Map();
      const name = memberName(property);
      if (name === undefined || name === '__proto__') continue;
      let found;
      if (ts.isShorthandPropertyAssignment(property)) {
        const value = checker.getShorthandAssignmentValueSymbol(property);
        if (generic(resolve(property.name))) found = { ref: property.name, symbol: value };
      } else if (ts.isPropertyAssignment(property)) {
        const value = unwrap(property.initializer);
        if (ts.isIdentifier(value) && generic(resolve(value))) found = { ref: value, symbol: checker.getSymbolAtLocation(value) };
        else if (isFunction(value) && value.typeParameters?.length && !value.name) found = { body: value };
      } else if (ts.isMethodDeclaration(property) && property.typeParameters?.length && property.body) {
        found = { body: property };
      }
      if (!found) continue;
      // A function written out of the object cannot use `this`, `super` or the object itself.
      let bound = false;
      if (found.body) {
        walk(found.body, node => {
          bound ||= node.kind === K.ThisKeyword || node.kind === K.SuperKeyword
            || ts.isIdentifier(node) && (node.text === 'arguments' || resolve(node) === symbol);
        });
        if (bound) return new Map();
      }
      members.set(name, { ...found, property, name: found.ref ? found.ref.text : fresh(`${statement.declarationList.declarations[0].name.text}_${name}`) });
    }
    // A method kept on the object could list or pass on `this`, without the members that left.
    return members.size && literal.properties.some(property => !members.has(memberName(property)) && seesMembers(property, members))
      ? new Map() : members;
  }

  // Whether a method or function expression of the object uses `this` other than to read a
  // member that stays.
  function seesMembers(property, members) {
    const own = ts.isMethodDeclaration(property) ? property
      : ts.isPropertyAssignment(property) && ts.isFunctionExpression(unwrap(property.initializer)) ? unwrap(property.initializer) : undefined;
    let seen = false;
    const visit = node => {
      if (node !== own && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node))) return;
      if (node.kind === K.ThisKeyword
          && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && !members.has(node.parent.name.text))) seen = true;
      ts.forEachChild(node, visit);
    };
    if (own) visit(own);
    return seen;
  }

  // The uses of the constant `symbol`: member reads and destructurings, or undefined where it is
  // used another way.
  function usesOf(symbol, declaration) {
    const reads = [], destructured = [];
    let usable = true, exported = false, fromEntry = false;
    for (const file of files) {
      walk(file, node => {
        if (!usable || !ts.isIdentifier(node) || node === declaration.name || resolve(node) !== symbol) return;
        const parent = node.parent;
        if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return;
        if (ts.isExportSpecifier(parent)) {
          exported = true;
          if (file === root) fromEntry = true;
          return;
        }
        if (ts.isTypeQueryNode(parent)) {
          usable = false;
          return;
        }
        // (`ns.ops` of `import * as ns`: the import to follow is `ns`'s.)
        let use = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
        const base = use === node ? node : use.expression;
        while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)) use = use.parent;
        const above = use.parent;
        const access = ts.isPropertyAccessExpression(above) && above.expression === use && !above.questionDotToken
          ? above.name.text
          : ts.isElementAccessExpression(above) && above.expression === use && !above.questionDotToken
              && ts.isStringLiteralLike(above.argumentExpression) ? above.argumentExpression.text : undefined;
        if (access !== undefined) {
          const outer = above.parent;
          const written = ts.isBinaryExpression(outer) && outer.left === above && ts.isAssignmentOperator(outer.operatorToken.kind)
            || ts.isDeleteExpression(outer)
            || (ts.isPrefixUnaryExpression(outer) || ts.isPostfixUnaryExpression(outer))
              && (outer.operator === K.PlusPlusToken || outer.operator === K.MinusMinusToken);
          if (written) usable = false;
          else reads.push({ node: above, name: access, base, file });
          return;
        }
        if (ts.isVariableDeclaration(above) && above.initializer === use && ts.isObjectBindingPattern(above.name) && !above.type
            && above.parent.flags & ts.NodeFlags.Const && above.parent.declarations.length === 1
            && ts.isVariableStatement(above.parent.parent) && !above.parent.parent.modifiers?.length
            && above.name.elements.every(element => !element.dotDotDotToken && !element.initializer && ts.isIdentifier(element.name)
              && (!element.propertyName || ts.isIdentifier(element.propertyName)))) {
          destructured.push({ declaration: above, base, file });
          return;
        }
        usable = false;
      });
    }
    return usable ? { reads, destructured, exported, fromEntry } : undefined;
  }

  // How `file` names the generic member written as `member`, noting the export and import that
  // takes where the object is another module's.
  function nameIn(member, use, base, file, home, pending) {
    if (file === home) {
      if (member.ref && checker.resolveName(member.name, use, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false) !== member.symbol) {
        return undefined;
      }
      return member.name;
    }
    // The import that brought the object here must be of its own module.
    const declaration = checker.getSymbolAtLocation(base)?.declarations?.[0];
    let statement = declaration;
    while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
    const specifier = statement?.moduleSpecifier;
    if (!specifier || checker.getSymbolAtLocation(specifier)?.valueDeclaration !== home) return undefined;
    member.alias ??= member.ref ? fresh(`shared_${member.name}`) : member.name;
    if (!pending.imports.has(file)) pending.imports.set(file, { statement, names: new Set() });
    pending.imports.get(file).names.add(member.alias);
    pending.exports.add(member.ref ? `${member.name} as ${member.alias}` : member.name);
    return member.alias;
  }

  const edits = new Map();
  const push = (file, edit) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push(edit);
  };
  // Rewrites one constant, or nothing where a use cannot be followed.
  function rewrite(home, statement) {
    const [declaration] = statement.declarationList.declarations;
    const literal = declaration.initializer && unwrap(declaration.initializer);
    if (declaration.type || !literal || !ts.isObjectLiteralExpression(literal) || !ts.isIdentifier(declaration.name)) return;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const members = genericMembers(literal, symbol, statement);
    if (!members.size) return;
    const uses = usesOf(symbol, declaration);
    if (!uses) return;
    const exported = uses.exported || Boolean(statement.modifiers?.some(modifier => modifier.kind === K.ExportKeyword));
    const empty = literal.properties.every(property => members.has(memberName(property)));
    // (The entry's `export { ops }` would have nothing left to export.)
    if (empty && uses.fromEntry) return;
    const inFile = [...uses.reads.filter(read => read.file === home).map(read => read.node),
      ...uses.destructured.filter(item => item.file === home).map(item => item.declaration)];
    // (A read before the constant would throw a ReferenceError.)
    const early = node => {
      if (node.pos >= statement.end) return false;
      for (let current = node.parent; current && current !== statement.parent; current = current.parent) {
        if (ts.isFunctionLike(current)) return false;
      }
      return true;
    };
    if (inFile.some(early) || reachedEarly(statement, inFile)) return;
    const pending = { imports: new Map(), exports: new Set() };
    const local = [];
    for (const read of uses.reads) {
      const member = members.get(read.name);
      if (!member) continue;
      const name = nameIn(member, read.node, read.base, read.file, home, pending);
      if (name === undefined) return;
      const shorthand = ts.isShorthandPropertyAssignment(read.node.parent);
      local.push([read.file, { start: read.node.getStart(read.file), end: read.node.end,
        text: shorthand ? `${read.name}: ${name}` : name }]);
    }
    for (const { declaration: pattern, base, file } of uses.destructured) {
      const elements = pattern.name.elements;
      const keyed = element => (element.propertyName ?? element.name).text;
      if (!elements.some(element => members.has(keyed(element)))) continue;
      const lines = [];
      const kept = elements.filter(element => !members.has(keyed(element)));
      if (kept.length) lines.push(`const { ${kept.map(element => element.getText(file)).join(', ')} } = ${pattern.initializer.getText(file)};`);
      for (const element of elements) {
        const member = members.get(keyed(element));
        if (!member) continue;
        const name = nameIn(member, pattern, base, file, home, pending);
        if (name === undefined) return;
        // `const { identity } = ops` where `ops.identity` is the function `identity` around it:
        // the name then means that function without a declaration.
        if (name === element.name.text) {
          const outer = pattern.parent.parent.parent.parent ?? file;
          if (!member.ref || file !== home
              || checker.resolveName(name, outer, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false) !== member.symbol) return;
          continue;
        }
        lines.push(`const ${element.name.text} = ${name};`);
      }
      const whole = pattern.parent.parent;
      local.push([file, { start: whole.getStart(file), end: whole.end, text: lines.join(' ') }]);
    }
    for (const [file, edit] of local) push(file, edit);
    const written = [];
    for (const [key, member] of members) {
      if (!member.body) continue;
      const source = member.body;
      if (!source.name || ts.isMethodDeclaration(source)) names.set(`${home.fileName}\0${member.name}`, key);
      if (ts.isMethodDeclaration(source)) {
        const async = source.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) ? 'async ' : '';
        const rest = home.text.slice(home.text.lastIndexOf('<', source.typeParameters.pos), source.end);
        written.push(`${async}function ${source.asteriskToken ? '*' : ''}${member.name}${rest}\n`);
      } else {
        written.push(`const ${member.name} = ${source.getText(home)};\n`);
      }
    }
    const start = statement.getStart(home);
    if (written.length) push(home, { start, end: start, text: written.join('') });
    if (empty && !exported) {
      push(home, { start, end: statement.end, text: '' });
    } else if (empty && home === root && !uses.exported && !pending.imports.size) {
      push(home, { start, end: statement.end, text: '' });
    } else if (empty) {
      // Something still names the constant: it holds nothing a use can read.
      push(home, { start: declaration.initializer.getStart(home), end: declaration.initializer.end, text: '0' });
    } else {
      for (const member of members.values()) {
        const { property } = member;
        const comma = /^\s*,/u.exec(home.text.slice(property.end));
        push(home, { start: property.getStart(home), end: property.end + (comma?.[0].length ?? 0), text: '' });
      }
    }
    if (pending.exports.size) push(home, { start: statement.end, end: statement.end, text: `\nexport { ${[...pending.exports].join(', ')} };` });
    for (const [file, { statement: from, names }] of pending.imports) {
      push(file, { start: from.end, end: from.end, text: ` import { ${[...names].join(', ')} } from ${from.moduleSpecifier.getText(file)};` });
    }
  }

  for (const file of files) {
    walk(file, node => {
      if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const
          && node.declarationList.declarations.length === 1 && (ts.isBlock(node.parent) || ts.isSourceFile(node.parent))) {
        rewrite(file, node);
      }
    });
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  let next;
  try {
    next = rebuild(program, host, edits, evaluated);
  } catch {
    return undefined;
  }
  return errorsOf(next).length ? undefined : next;
}
