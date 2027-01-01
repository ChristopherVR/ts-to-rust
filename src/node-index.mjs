// The nodes of a source file by kind and by name, in the order they are written in.
//
// Many questions about a program are about a few of its nodes ("where is this field used?", "which
// classes are there?"). Walking every file for each of them takes longer than everything else once a
// program has a few hundred thousand lines, and a program is lowered many times. A file is walked once
// here, for as long as TypeScript keeps it: a rewrite leaves most files as they were.
import ts from 'typescript';

const indexes = new WeakMap();

function indexOf(file) {
  let index = indexes.get(file);
  if (index) return index;
  const nodes = [], kinds = new Map(), names = new Map();
  const add = (map, key) => {
    const list = map.get(key);
    if (list) list.push(nodes.length);
    else map.set(key, [nodes.length]);
  };
  (function visit(node) {
    add(kinds, node.kind);
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node) && namesMember(node)) add(names, node.text);
    nodes.push(node);
    ts.forEachChild(node, visit);
  })(file);
  indexes.set(file, index = { nodes, kinds, names, asked: new Map() });
  return index;
}

// Whether a string is the name of a member: `box['items']`, `const { 'items': list } = box`.
const namesMember = node => ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node
  || ts.isBindingElement(node.parent) && node.parent.propertyName === node;

// The nodes whose places the lists of `keys` hold, in order.
function select({ nodes }, map, keys) {
  const lists = keys.map(key => map.get(key)).filter(Boolean);
  const places = lists.length > 1 ? lists.flat().sort((a, b) => a - b) : lists[0] ?? [];
  return places.map(place => nodes[place]);
}

// The nodes of the given kinds.
export function nodesOfKinds(file, ...kinds) {
  const index = indexOf(file);
  const key = kinds.join();
  if (!index.asked.has(key)) index.asked.set(key, select(index, index.kinds, kinds));
  return index.asked.get(key);
}

// The identifiers, and the strings naming a member, with one of the given texts.
export function nodesNamed(file, texts) {
  const index = indexOf(file);
  return select(index, index.names, [...new Set(texts)]);
}

// The other names a program's declarations have in its modules, by symbol: `import { a as b }`,
// `export { a as b }`, `import b from`, `import b = a`. Every reference of a symbol has the name it is
// declared with, one of these, or `default`.
const renamings = new WeakMap();
export function namesOf(symbol, declared, checker, files) {
  if (!renamings.has(checker)) {
    const names = new Map();
    for (const file of files) {
      for (const node of nodesOfKinds(file, ts.SyntaxKind.ImportClause, ts.SyntaxKind.ImportSpecifier, ts.SyntaxKind.ExportSpecifier, ts.SyntaxKind.ImportEqualsDeclaration)) {
        if (!node.name || (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) && !node.propertyName) continue;
        let target = checker.getSymbolAtLocation(node.name);
        if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
        if (!target) continue;
        if (!names.has(target)) names.set(target, []);
        names.get(target).push(node.name.text);
      }
    }
    renamings.set(checker, names);
  }
  return [declared, 'default', ...renamings.get(checker).get(symbol) ?? []];
}
