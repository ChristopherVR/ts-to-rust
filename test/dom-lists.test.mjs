// Programs that type xmldom's trees with lib.dom and rely on what its types promise: lists of
// attributes, elements found by name, members xmldom may leave missing (src/dom-types.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

const XMLDOM = [{ installed: '@xmldom/xmldom' }];
const FLAGS = ['--compile-package', '@xmldom/xmldom'];
const PARSE = `
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
const parse = (text: string): Document => new DOMParser().parseFromString(text, 'text/xml') as unknown as Document;
const write = (node: Node): string => new XMLSerializer().serializeToString(node as unknown as Parameters<InstanceType<typeof XMLSerializer>['serializeToString']>[0]);
`;

test('lists of nodes and values the DOM types promise match Node.js', async t => {
  await matchesNode(t, XMLDOM, `${PARSE}
const TEXT = '<r xmlns:a="urn:a" id="1" a:k="v"><a:i n="x"/>text<b/><a:i n="y"><a:i n="z"/></a:i><!--c--></r>';
const elements = (parent: ParentNode): Element[] => {
  const found: Element[] = [];
  for (const node of parent.childNodes) if (node.nodeType === 1) found.push(node as Element);
  return found;
};
const names = (items: readonly Attr[]): string => items.map(item => item.name).join();
const text = (value: string): string => '[' + value + ']';
const space = (value: string | null): string => value === null ? 'none' : value;

export function lists(): string {
  const root = parse(TEXT).documentElement;
  const out: string[] = [names(Array.from(root.attributes)), names([...root.attributes])];
  for (const { name, value } of Array.from(root.attributes)) out.push(text(name) + text(value));
  for (const attribute of root.attributes) out.push(text(attribute.localName) + space(attribute.namespaceURI));
  out.push(Array.from(root.childNodes, (node, index) => index + node.nodeName).join());
  out.push(Array.from(root.childNodes).filter(node => node.nodeType === 1).length.toString());
  out.push(elements(parse(TEXT).documentElement).map(item => item.localName).join());
  for (const item of root.getElementsByTagNameNS('urn:a', 'i')) out.push(item.getAttribute('n') ?? 'missing');
  out.push([...root.getElementsByTagName('b')].map(item => item.tagName).join());
  const named = root.getElementsByTagNameNS('urn:a', 'i')[1];
  if (named) out.push(text(named.getAttribute('n') ?? ''));
  return out.join('\\n');
}

// A list walked while it changes: xmldom's iterator reads the length and the next index each time.
export function changing(): string {
  const doc = parse('<r><a/><b/><c/><d/></r>');
  const root = doc.documentElement;
  const seen: string[] = [];
  for (const node of root.childNodes) {
    seen.push(node.nodeName);
    if (node.nodeName === 'a' || node.nodeName === 'c') root.removeChild(node);
  }
  const live = root.getElementsByTagName('*');
  outer: for (const node of live) {
    if (node.tagName === 'd') continue outer;
    seen.push('live ' + node.tagName);
    if (seen.length < 8) root.appendChild(doc.createElement('n' + seen.length));
    for (const child of root.childNodes) if (child.nodeName === 'n7') break outer;
  }
  const kept = Array.from(root.childNodes);
  for (const node of kept) root.removeChild(node);
  return seen.join() + ' ' + kept.length + write(doc);
}

export function shapes(): string {
  const root = parse(TEXT).documentElement;
  const first = root.attributes[1];
  const named = first ? { name: first.name, value: first.value } : undefined;
  const { localName, namespaceURI } = root;
  const both = [root.localName, root.getAttribute('id')] as const;
  const pick = (values: readonly (string | null)[]): string => values.map(space).join('/');
  const owner: Element = parse(TEXT).documentElement;
  const parts = { localName, namespaceURI };
  return [named?.name, named?.value, text(parts.localName), space(parts.namespaceURI), pick(both), write(owner).length].join();
}
`, FLAGS);
});

// Only a promise lib.dom makes is asserted: a mismatch in the program's own types stays an error.
test('mismatches the DOM types do not explain are still reported', t => {
  const { write, compile } = workspace(t, XMLDOM);
  write('entry.ts', `${PARSE}
const text = (value: string): string => value;
export function main(): string { return text(parse('<a/>').documentElement.getAttribute('b')); }
`);
  const result = compile(...FLAGS);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /entry\.ts:7:\d+: TS2345: Argument of type 'string \| null/u);
});

// The tree edits, attribute changes, copies and walks xmldom compiles from its own source.
test('DOM edits over xmldom match Node.js', async t => {
  await matchesNode(t, XMLDOM, `${PARSE.replace('DOMParser,', 'DOMImplementation, DOMParser,')}
const TEXT = '<r xmlns="urn:r" xmlns:a="urn:a" id="1" a:k="v"><a:i n="x"/>text<b><c/></b><!--c--><?p d?><![CDATA[raw]]></r>';

export function edits(): string {
  const doc = parse(TEXT);
  const root = doc.documentElement;
  const out: string[] = [];
  const made = doc.createElementNS('urn:a', 'a:new');
  made.setAttribute('plain', '1');
  made.setAttributeNS('urn:a', 'a:q', 'two');
  made.appendChild(doc.createTextNode('t<&'));
  const first = root.firstChild;
  root.insertBefore(made, first);
  out.push(write(root));
  const b = root.getElementsByTagName('b')[0];
  if (b) {
    const parent = b.parentNode;
    if (parent) parent.replaceChild(doc.createElementNS('urn:r', 'swapped'), b);
    out.push(String(b.parentNode === null));
  }
  const last = root.lastChild;
  if (last) root.removeChild(last);
  out.push(write(doc));
  return out.join('\\n');
}
export function attributes(): string {
  const root = parse(TEXT).documentElement;
  const out: string[] = [];
  out.push(String(root.hasAttribute('id')), String(root.hasAttributeNS('urn:a', 'k')), String(root.getAttributeNS('urn:a', 'k')), String(root.getAttribute('none')));
  const node = root.getAttributeNodeNS('urn:a', 'k');
  if (node) { out.push(node.name, node.value, String(node.namespaceURI), String(node.prefix)); node.value = 'w'; }
  const id = root.getAttributeNode('id');
  if (id) root.removeAttributeNode(id);
  root.removeAttributeNS('urn:a', 'k');
  root.setAttribute('z', 'last');
  root.removeAttribute('missing');
  out.push(write(root), String(root.attributes.length));
  return out.join('|');
}
export function copies(): string {
  const doc = parse(TEXT);
  const root = doc.documentElement;
  const deep = root.cloneNode(true) as Element;
  const shallow = root.cloneNode(false) as Element;
  deep.setAttribute('id', '2');
  const other = new DOMImplementation().createDocument('urn:o', 'o', null) as unknown as Document;
  const moved = other.importNode(deep, true);
  other.documentElement.appendChild(moved);
  return [write(root), write(deep), write(shallow), write(other), String(moved.ownerDocument === other)].join('\\n');
}
export function documents(): string {
  const doc = parse('<a/>');
  const root = doc.documentElement;
  const next = doc.createElementNS('urn:n', 'n');
  doc.replaceChild(next, root);
  const comment = doc.createComment('note');
  doc.insertBefore(comment, next);
  const fragment = doc.createDocumentFragment();
  fragment.appendChild(doc.createElementNS(null, 'x'));
  fragment.appendChild(doc.createElementNS(null, 'y'));
  next.appendChild(fragment);
  return [write(doc), doc.documentElement.nodeName, String(root.parentNode === null), String(fragment.childNodes.length)].join('|');
}
export function walks(): string {
  const root = parse(TEXT).documentElement;
  const out: string[] = [];
  for (let node: ChildNode | null = root.firstChild; node; node = node.nextSibling) out.push(node.nodeType + ':' + node.nodeName + '=' + String(node.nodeValue) + '/' + String(node.textContent));
  const c = root.getElementsByTagNameNS('urn:r', 'c')[0];
  if (c) out.push(String(root.contains(c)), String(c.lookupNamespaceURI('a')), String(c.lookupPrefix('urn:a')));
  for (const child of Array.from(root.children)) out.push(child.localName);
  out.push(root.textContent ?? 'null');
  root.textContent = 'all';
  out.push(write(root));
  return out.join('\\n');
}
`, FLAGS);
});

// xmldom's `documentElement` is `null` once the root is removed, which lib.dom does not say. A place
// that takes `null` gets it, in a try block too.
test('a missing value goes where the program accepts one', async t => {
  await matchesNode(t, XMLDOM, `${PARSE}
const nameOf = (element: Element | null): string => element ? element.nodeName : 'nothing';
function root(text: string, remove: boolean): string {
  try {
    const doc = parse(text);
    if (remove) doc.removeChild(doc.firstChild as ChildNode);
    const found: Element | null = doc.documentElement;
    return nameOf(doc.documentElement) + (found ? found.nodeName : ' none');
  } catch (error) {
    return error instanceof Error ? error.name : 'other';
  }
}
export function roots(): string {
  return [root('<a/>', false), root('<a/>', true), root('<a>', false)].join('|');
}
`, FLAGS);
});

test('returned nodes, keys and values made in callbacks keep what the DOM types promise', async t => {
  await matchesNode(t, XMLDOM, `${PARSE}
const KINDS: Record<string, string> = { a: 'first', b: 'second' };
interface Named { name: string; node: Element }
function root(text: string): Element { return parse(text).documentElement; }
const elements = (parent: Element): Element[] => Array.from(parent.childNodes).filter(node => node.nodeType === 1) as unknown as Element[];
function append(parent: Element, name: string): Element {
  const node = parent.ownerDocument.createElement(name);
  return parent.appendChild(node);
}
const named = (parent: Element) => elements(parent).map(node => ({ name: node.localName, node }));
const attributes = (node: Element): { prefix: string; uri: string }[] => Array.from(node.attributes)
  .filter(item => item.prefix === 'xmlns').map(item => ({ prefix: item.localName, uri: item.value }));
const reader = (node: Element): ((name: string) => string | undefined) => name => {
  for (const attribute of Array.from(node.attributes)) if (attribute.localName === name) return attribute.value;
  return undefined;
};
function show(items: readonly Named[]): string { return items.map(item => item.name + item.node.childNodes.length).join(); }

export function results(): string {
  const top = root('<r xmlns:k="urn:k" k:id="7"><a><x/></a><b/><c/></r>');
  const added = append(top, 'd');
  const counts: Record<string, number> = {};
  for (const node of elements(top)) counts[node.nodeName] = (counts[node.nodeName] ?? 0) + 1;
  const set = new Set(elements(top).flatMap(node => Array.from(node.childNodes).map(child => child.nodeName)));
  const missing = top.getElementsByTagName('zz')[0];
  const read = reader(top);
  return [added.tagName, show(named(top)), elements(top).map(node => KINDS[node.localName] ?? 'other').join(), JSON.stringify(attributes(top)),
    read('id') ?? 'none', read('no') ?? 'none', JSON.stringify(counts), [...set].join(),
    Array.from(missing?.attributes ?? []).length, Array.from(top?.attributes ?? []).map(item => item.name).join(),
    [...(missing?.childNodes ?? [])].length, [...(top?.childNodes ?? [])].length].join('|');
}`, FLAGS);
});

test('casts of lists, optional chains and computed keys keep what the DOM types promise', async t => {
  await matchesNode(t, XMLDOM, `${PARSE}
type XmlElement = Element;
export function forms(): string {
  const root = parse('<r><a id="x">one</a><b/><a/></r>').documentElement;
  const list = root.getElementsByTagNameNS('*', 'a') as Iterable<XmlElement>;
  const out: string[] = [];
  for (const [index, node] of Array.from(list).entries()) out.push(index + node.localName);
  out.push(Array.from(root.getElementsByTagName('a') as Iterable<XmlElement>, node => node.textContent ?? '').join('+'));
  out.push(String([...(root.childNodes as Iterable<Node>)].length));
  const first = root.getElementsByTagName('a')[0];
  const missing = root.getElementsByTagName('z')[0];
  out.push(first?.childNodes.length ? 'full' : 'empty', missing?.childNodes.length ? 'full' : 'empty');
  out.push(first?.localName.toUpperCase() ?? 'none', missing?.localName.toUpperCase() ?? 'none');
  const name = root.nodeName;
  out.push(JSON.stringify({ [name]: 1 }), JSON.stringify({ [root.localName]: { [name]: 'x' } }));
  return out.join('|');
}`, FLAGS);
});

test('a module naming xmldom classes through the alias of another module compiles', t => {
  const { write, compile } = workspace(t, XMLDOM);
  write('xml.ts', `${PARSE}\nexport type XmlElement = Element;\nexport { parse, write };\n`);
  write('entry.ts', "import type { XmlElement } from './xml';\nexport const count = (root: XmlElement): number => root.getElementsByTagNameNS('*', 'a').length;\n");
  const { status, stdout, stderr } = compile(...FLAGS);
  assert.equal(status, 0, stderr || stdout);
});

// A module that only names DOM types makes no parser: xmldom's own code that nothing calls says
// what the parser's properties hold.
test('a module naming DOM types and making no parser compiles', t => {
  const { write, compile } = workspace(t, XMLDOM);
  write('entry.ts', `export const seen = new WeakSet<Node>();
export const forget = (root: Element): Element => { seen.delete(root.ownerDocument as unknown as Node); return root; };
`);
  const { status, stdout, stderr } = compile(...FLAGS);
  assert.equal(status, 0, stderr || stdout);
});

// JavaScript throws where a missing root is read, not where a constant takes it.
test('a missing node held in a constant throws where it is read', async t => {
  await matchesNode(t, XMLDOM, `${PARSE.replace('DOMParser,', 'DOMImplementation, DOMParser,')}
const none = (): Document => new DOMImplementation().createDocument(null, '', null) as unknown as Document;
const attempt = (make: () => Document): string => {
  try {
    const document = make();
    const root = document.documentElement;
    return \`\${root.nodeName} \${root.childNodes.length} \${root.getAttribute('k') ?? 'none'}\`;
  } catch (error) {
    return error instanceof Error ? error.name + ': ' + error.message : 'other';
  }
};
const unread = (read: boolean): string => {
  const root = none().documentElement;
  return read ? root.nodeName : 'not read';
};
export function roots(): string {
  return [attempt(() => parse('<a k="1">x<b/></a>')), attempt(none), unread(false)].join('\\n');
}
`, FLAGS);
});
