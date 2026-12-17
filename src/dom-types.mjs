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
// Where lib.dom declares a member that xmldom's class may leave `null` or `undefined` (an
// `Element`'s `childNodes` is the `Node` prototype's `null` until the parser sets it), a
// property read or call through it gets a non-null assertion: JavaScript throws a TypeError
// there, and the generated code panics. Any other difference is a conversion error.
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
]);

const PREFIX = '__tsr_dom_';
const isDomLib = file => /(^|[\\/])lib\.dom(\.iterable)?\.d\.ts$/iu.test(file.fileName);

// The lib.dom interface a type reference names, or undefined.
function domName(checker, name) {
  let symbol = checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (!symbol || !CLASSES.has(symbol.escapedName.toString())) return undefined;
  const declarations = symbol.declarations ?? [];
  return declarations.length && declarations.every(declaration => isDomLib(declaration.getSourceFile()))
    ? symbol.escapedName.toString() : undefined;
}

// Edits naming the xmldom classes in place of the lib.dom types, for the program's modules
// (`files`, checked by `program` with the DOM library). Returns { edits: Map<SourceFile, edit[]>,
// classes: Set<string> }, empty when no module names one.
export function domTypeEdits(program, files) {
  const checker = program.getTypeChecker();
  const edits = new Map();
  const classes = new Set();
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
          const whole = dom === 'NodeListOf' && ts.isTypeReferenceNode(node);
          own.push({ start: name.getStart(file), end: whole ? node.end : name.end, text: PREFIX + target });
          if (whole) return;
        }
      }
      ts.forEachChild(node, visit);
    })(file);
    if (!own.length) continue;
    const names = [...used].sort().map(name => `${name} as ${PREFIX}${name}`).join(', ');
    own.push({ start: 0, end: 0, text: `import type { ${names} } from '${XMLDOM}';\n`, order: -1 });
    for (const name of used) classes.add(name);
    edits.set(file, own);
  }
  return { edits, classes };
}

// Diagnostics a receiver lib.dom declares present but xmldom's class may leave `null` or
// `undefined` gets: `possibly 'null'`, `possibly 'undefined'`, `possibly 'null' or 'undefined'`
// and `Object is possibly ...`.
const POSSIBLY = new Set([18047, 18048, 18049, 2531, 2532, 2533]);

// The receivers of property reads and calls the checker reports possibly missing in rewritten
// program modules: each one's end, in the module's original text (the `!` goes there). Other
// diagnostics are left for the caller to report.
export function receiverAssertions(diagnostics, rewrittenFile) {
  const positions = [];
  for (const diagnostic of diagnostics) {
    const file = diagnostic.file;
    if (!file || !POSSIBLY.has(diagnostic.code)) continue;
    const original = rewrittenFile(file);
    if (!original) continue;
    let node = ts.getTokenAtPosition(file, diagnostic.start);
    while (node.parent && node.parent.getStart(file) >= diagnostic.start
        && node.parent.end <= diagnostic.start + diagnostic.length) node = node.parent;
    const parent = node.parent;
    const receiver = parent && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
      && parent.expression === node && !parent.questionDotToken;
    if (receiver) positions.push({ file: original, position: mapPosition(original, node.end - 1) + 1 });
  }
  return positions;
}

// Why a lib.dom node type (`Element`, `Document | null`, ...) has no compiled type, or undefined
// for other types: the program does not compile xmldom, whose objects such types would name.
export function domTypeNote(type) {
  const parts = type.isUnion() ? type.types : [type];
  const dom = parts.map(part => part.aliasSymbol ?? part.symbol).find(symbol => symbol && CLASSES.has(symbol.escapedName.toString())
    && symbol.declarations?.length && symbol.declarations.every(declaration => isDomLib(declaration.getSourceFile())));
  return dom && ` (lib.dom's ${dom.escapedName.toString()}: Node.js has no DOM, so its objects are those of ${XMLDOM}, which needs --compile-package ${XMLDOM})`;
}
