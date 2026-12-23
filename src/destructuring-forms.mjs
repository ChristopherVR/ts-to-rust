// Object destructuring of a class instance (`const { name, total = 0 } = order`,
// `items.map(({ name }) => name)`, `for (const { x, y } of points)`). JavaScript reads each
// property in the pattern's order (running getters) and evaluates a default right after the read
// that gave `undefined`, so the pattern is written as those reads:
//
//   const __tsrObject0 = order, name = __tsrObject0.name,
//     __tsrPart0 = __tsrObject0.total, total = __tsrPart0 === undefined ? 0 : __tsrPart0;
//
// which the lowering compiles as any other member reads (a method read this way follows the
// rules for methods read without their object). Object rest and computed keys are left as
// written, and the lowering reports them.
//
// The compiler edits the sources, builds the program again from the edited text (TypeScript
// checks it) and compiles that program; diagnostics point at the source as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';

export function rewriteDestructuring(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  let count = 0;

  const isInstance = type => Boolean(type) && !type.isUnion()
    && Boolean(type.symbol?.declarations?.some(declaration => (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration))
      && !declaration.getSourceFile().isDeclarationFile));

  const isMapEntries = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'entries') {
      node = node.expression.expression;
    }
    return ['Map', 'ReadonlyMap'].includes(checker.getNonNullableType(checker.getTypeAtLocation(node)).symbol?.name);
  };

  // The declarators reading `pattern`'s names from the local `source`, or undefined when the
  // pattern has a part that is not a plain property read.
  function reads(pattern, source, file) {
    const out = [];
    for (const element of pattern.elements) {
      const key = element.propertyName ?? element.name;
      if (element.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteral(key))) return undefined;
      const read = ts.isIdentifier(key) ? `${source}.${key.text}` : `${source}[${JSON.stringify(key.text)}]`;
      const nested = !ts.isIdentifier(element.name);
      const initializer = element.initializer?.getText(file);
      // A name takes the read itself; a default or a nested pattern holds it first.
      let value = read;
      if (initializer !== undefined) {
        const part = `__tsrPart${count++}`;
        out.push(`${part} = ${read}`);
        value = `${part} === undefined ? ${initializer} : ${part}`;
      }
      if (!nested) {
        out.push(`${element.name.text} = ${value}`);
        continue;
      }
      if (ts.isObjectBindingPattern(element.name) && isInstance(checker.getTypeAtLocation(element.name))) {
        const holder = `__tsrObject${count++}`;
        const inner = reads(element.name, holder, file);
        if (!inner) return undefined;
        out.push(`${holder} = ${value}`, ...inner);
        continue;
      }
      out.push(`${element.name.getText(file)} = ${value}`);
    }
    return out;
  }

  // Whether a parameter's reads may move to the start of the body: a generator's body runs only at
  // the first `next()`, and the defaults of later parameters come after the reads.
  const movable = parameter => {
    const fn = parameter.parent;
    const effects = node => Boolean(node.initializer && !ts.isLiteralExpression(node.initializer)
      && ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.initializer.kind))
      || !ts.isIdentifier(node.name) && node.name.elements.some(element => ts.isOmittedExpression(element) ? false
        : effects(element) || Boolean(element.propertyName && ts.isComputedPropertyName(element.propertyName)));
    return !fn.asteriskToken && !fn.parameters.slice(fn.parameters.indexOf(parameter) + 1).some(effects);
  };

  const add = (file, ...list) => {
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push(...list);
  };
  const insert = (at, text) => ({ start: at, end: at, text });
  const replace = (node, file, text) => ({ start: node.getStart(file), end: node.end, text });

  for (const file of files) {
    (function visit(node) {
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer
          && ts.isVariableDeclarationList(node.parent) && ts.isVariableStatement(node.parent.parent)
          && !node.parent.parent.modifiers?.length && !ts.isSourceFile(node.parent.parent.parent)
          && isInstance(checker.getTypeAtLocation(node.name))) {
        const holder = `__tsrObject${count++}`;
        const list = reads(node.name, holder, file);
        if (list?.length) add(file, replace(node.name, file, holder), insert(node.end, ', ' + list.join(', ')));
      } else if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)
          && node.initializer.declarations.length === 1 && ts.isObjectBindingPattern(node.initializer.declarations[0].name)
          && isInstance(checker.getTypeAtLocation(node.initializer.declarations[0].name))) {
        const pattern = node.initializer.declarations[0].name;
        const holder = `__tsrObject${count++}`;
        const list = reads(pattern, holder, file);
        const keyword = node.initializer.flags & ts.NodeFlags.Const ? 'const' : 'let';
        const body = node.statement;
        if (list?.length) {
          add(file, replace(pattern, file, holder));
          if (ts.isBlock(body)) add(file, insert(body.getStart(file) + 1, ` ${keyword} ${list.join(', ')};`));
          else add(file, insert(body.getStart(file), `{ ${keyword} ${list.join(', ')}; `), insert(body.end, ' }'));
        }
      } else if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)
          && node.initializer.declarations.length === 1 && ts.isArrayBindingPattern(node.initializer.declarations[0].name)
          && isMapEntries(node.expression)) {
        // `for (const [key, { v }] of map)`: the entry binds plain names, then the pattern.
        const rest = [];
        for (const element of node.initializer.declarations[0].name.elements) {
          if (ts.isOmittedExpression(element) || element.dotDotDotToken || element.propertyName
              || ts.isIdentifier(element.name) && !element.initializer) continue;
          const holder = `__tsrEntry${count++}`;
          const value = element.initializer ? `${holder} === undefined ? ${element.initializer.getText(file)} : ${holder}` : holder;
          add(file, replace(element, file, holder));
          rest.push(`${element.name.getText(file)} = ${value}`);
        }
        const keyword = node.initializer.flags & ts.NodeFlags.Const ? 'const' : 'let';
        const body = node.statement;
        if (rest.length) {
          if (ts.isBlock(body)) add(file, insert(body.getStart(file) + 1, ` ${keyword} ${rest.join(', ')};`));
          else add(file, insert(body.getStart(file), `{ ${keyword} ${rest.join(', ')}; `), insert(body.end, ' }'));
        }
      } else if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name) && !node.dotDotDotToken && !node.initializer
          && (ts.isArrowFunction(node.parent) || ts.isFunctionExpression(node.parent) || ts.isFunctionDeclaration(node.parent)
            || ts.isMethodDeclaration(node.parent))
          && node.parent.body && movable(node) && isInstance(checker.getTypeAtLocation(node.name))) {
        const holder = `__tsrObject${count++}`;
        const list = reads(node.name, holder, file);
        const body = node.parent.body;
        if (list?.length) {
          const bare = ts.isArrowFunction(node.parent) && node.parent.parameters.length === 1
            && file.text.slice(node.parent.getStart(file), node.name.getStart(file)).indexOf('(') < 0;
          add(file, replace(node.name, file, bare ? `(${holder})` : holder));
          if (ts.isBlock(body)) add(file, insert(body.getStart(file) + 1, ` let ${list.join(', ')};`));
          else add(file, insert(body.getStart(file), `{ let ${list.join(', ')}; return `), insert(body.end, '; }'));
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}
