import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { namesOf, nodesNamed, nodesOfKinds } from '../src/node-index.mjs';

const K = ts.SyntaxKind;
const parse = (name, text) => ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true);

test('the nodes of some kinds come in the order they are written in', () => {
  const file = parse('a.ts', 'class A { m() { return class B {}; } }\nconst o = { a: class C {} };\nclass D {}');
  assert.deepEqual(nodesOfKinds(file, K.ClassExpression, K.ClassDeclaration).map(node => node.name.text), ['A', 'B', 'C', 'D']);
  assert.deepEqual(nodesOfKinds(file, K.InterfaceDeclaration), []);
});

test('a name is found as an identifier, a private name and a string that names a member', () => {
  const file = parse('a.ts', 'box.items; box["items"]; const { items, "items": other, items: third } = box; f("items"); this.#items;');
  assert.deepEqual(nodesNamed(file, ['items']).map(node => node.parent.getText()),
    ['box.items', 'box["items"]', 'items', '"items": other', 'items: third']);
  assert.deepEqual(nodesNamed(file, ['#items']).map(node => node.parent.getText()), ['this.#items']);
  assert.deepEqual(nodesNamed(file, ['box', 'f', 'f']).map(node => node.text), ['box', 'box', 'box', 'f']);
});

test('every reference of a symbol has one of its names', () => {
  const texts = {
    '/a.ts': 'const list = [1]; export { list, list as first }; export default list;',
    '/b.ts': 'export { first as second } from "./a"; import * as a from "./a"; a.default; a.first;',
    '/c.ts': 'import own, { list as renamed } from "./a"; import { second } from "./b"; own; renamed; second;',
  };
  const files = new Map(Object.entries(texts).map(([name, text]) => [name, parse(name, text)]));
  const host = { getSourceFile: name => files.get(name), fileExists: name => files.has(name), readFile: name => texts[name], writeFile() {},
    getDefaultLibFileName: () => '/lib.d.ts', getCurrentDirectory: () => '/', getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n' };
  const checker = ts.createProgram([...files.keys()], { noLib: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }, host).getTypeChecker();
  const all = [...files.values()];
  const aliased = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const list = checker.getSymbolAtLocation(all[0].statements[0].declarationList.declarations[0].name);
  const walked = [];
  for (const file of all) (function visit(node) {
    if (ts.isIdentifier(node) && aliased(checker.getSymbolAtLocation(node)) === list) walked.push(node);
    ts.forEachChild(node, visit);
  })(file);
  const found = all.flatMap(file => nodesNamed(file, namesOf(list, 'list', checker, all))).filter(node => aliased(checker.getSymbolAtLocation(node)) === list);
  assert.ok(walked.length >= 12, String(walked.length));
  assert.deepEqual(found, walked);
});
