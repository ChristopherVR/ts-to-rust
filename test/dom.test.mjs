import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

// Conformance of the native xmldom port (native/src/dom.rs) with @xmldom/xmldom running in
// Node: parse + serialize + tree dumps of real OOXML parts, hand-written and generated edge
// cases (ordered onError reports, fatal messages), and generated DOM mutation scripts.

const require = createRequire(import.meta.url);
const { DOMParser, XMLSerializer, DOMImplementation } = require('@xmldom/xmldom');
const domSource = fileURLToPath(new URL('../native/src/dom.rs', import.meta.url));
const harnessSource = fileURLToPath(new URL('./support/dom_harness.rs', import.meta.url));
const fixtureDir = fileURLToPath(new URL('./fixtures/xml/', import.meta.url));

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const HTML_NS = 'http://www.w3.org/1999/xhtml';

function esc(s) {
  if (s === '') return '""';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x21 && c <= 0x7e && c !== 0x5c && c !== 0x7e && c !== 0x22 && c !== 0x40) out += s[i];
    else out += '\\u' + c.toString(16).padStart(4, '0');
  }
  return out;
}
const optEsc = value => (value == null ? '~' : esc(String(value)));
const desc = n => (n == null ? '~' : `${n.nodeType}:${esc(n.nodeName)}`);
const exLine = e => (e && e.name && e.constructor && e.constructor.name === 'DOMException'
  ? `EX ${e.name} ${esc(e.message)}` : `THROW ${esc(String(e))}`);

function dump(n, depth, out) {
  let line = `D ${depth} ${n.nodeType} ${esc(n.nodeName)} ${optEsc(n.namespaceURI)} ${optEsc(n.prefix)} `
    + `${optEsc(n.localName)} ${optEsc(n.nodeValue)} ${n.childNodes.length}`;
  if (n.nodeType === 1) {
    line += ` ${optEsc(n.lookupNamespaceURI(n.prefix || ''))} ${optEsc(n.lookupPrefix(n.namespaceURI))}`;
  } else if (n.nodeType === 10) {
    line += ` ${optEsc(n.publicId)} ${optEsc(n.systemId)}`;
  }
  out.push(line);
  if (n.nodeType === 1) {
    for (let i = 0; i < n.attributes.length; i++) {
      const a = n.attributes.item(i);
      out.push(`A ${depth} ${esc(a.nodeName)} ${optEsc(a.namespaceURI)} ${optEsc(a.prefix)} `
        + `${optEsc(a.localName)} ${optEsc(a.value)} ${optEsc(a.nodeValue)} ${a.ownerElement === n ? 1 : 0}`);
    }
  }
  for (let c = n.firstChild; c; c = c.nextSibling) dump(c, depth + 1, out);
}

function runParse(kind, src, out) {
  const reports = [];
  const options = { locator: false };
  options.onError = (level, message) => {
    reports.push(`R ${level} ${esc(message)}`);
    if ((kind === 'T' && level === 'error') || (kind === 'W' && level === 'warning')) throw 'stop';
  };
  if (kind === 'Q') options.normalizeLineEndings = s => s;
  let doc = null;
  let fatal = null;
  try {
    doc = new DOMParser(options).parseFromString(src, 'application/xml');
  } catch (e) {
    assert.equal(e.constructor.name, 'ParseError', String(e));
    fatal = e.message;
  }
  out.push(...reports);
  if (doc) {
    out.push(`S ${esc(new XMLSerializer().serializeToString(doc))}`);
    dump(doc, 0, out);
  } else {
    out.push(`F ${esc(fatal)}`);
  }
  return doc;
}

// ---------------------------------------------------------------------------------- scripts

const PUSHING = new Set(['parse', 'newdoc', 'elem', 'elemns', 'attr', 'attrns', 'text', 'comment', 'cdata',
  'pi', 'frag', 'clone', 'import', 'first', 'last', 'next', 'prev', 'parent', 'item', 'child', 'docel',
  'owner', 'ownerel', 'attrat', 'bytag', 'bytagns', 'getattrnode', 'getattrnodens']);

// Executes one script op in JS exactly as the Rust harness does. `args` mixes register
// references ({ reg: i }), strings/null, and numbers/booleans.
function execOp(op, args, regs, out) {
  const nodes = [];
  for (const a of args) {
    if (a && typeof a === 'object' && 'reg' in a) {
      const n = regs[a.reg];
      if (n == null) {
        out.push('skip');
        if (PUSHING.has(op)) regs.push(null);
        return;
      }
      nodes.push(n);
    }
  }
  const str = i => args[i];
  const push = fn => {
    try {
      const n = fn();
      out.push(`= ${desc(n)}`);
      regs.push(n ?? null);
    } catch (e) {
      out.push(exLine(e));
      regs.push(null);
    }
  };
  const line = fn => {
    try {
      out.push(fn());
    } catch (e) {
      out.push(exLine(e));
    }
  };
  const [a, b, c] = nodes;
  switch (op) {
    case 'parse': {
      const lines = [];
      const doc = runParse('P', str(0), lines);
      out.push(...lines.filter(l => l[0] === 'R' || l[0] === 'F'));
      out.push(`= ${desc(doc)}`);
      regs.push(doc);
      return;
    }
    case 'newdoc': return push(() => new DOMImplementation().createDocument(str(0), str(1)));
    case 'elem': return push(() => a.createElement(str(1)));
    case 'elemns': return push(() => a.createElementNS(str(1), str(2)));
    case 'attr': return push(() => a.createAttribute(str(1)));
    case 'attrns': return push(() => a.createAttributeNS(str(1), str(2)));
    case 'text': return push(() => a.createTextNode(str(1)));
    case 'comment': return push(() => a.createComment(str(1)));
    case 'cdata': return push(() => a.createCDATASection(str(1)));
    case 'pi': return push(() => a.createProcessingInstruction(str(1), str(2)));
    case 'frag': return push(() => a.createDocumentFragment());
    case 'append': return line(() => `= ${desc(a.appendChild(b))}`);
    case 'insert': return line(() => `= ${desc(a.insertBefore(b, args[2] === null ? null : c))}`);
    case 'remove': return line(() => `= ${desc(a.removeChild(b))}`);
    case 'replace': return line(() => (a.replaceChild(b, c), 'ok'));
    case 'setattr': return line(() => (a.setAttribute(str(1), str(2)), 'ok'));
    case 'setattrns': return line(() => (a.setAttributeNS(str(1), str(2), str(3)), 'ok'));
    case 'rmattr': return line(() => (a.removeAttribute(str(1)), 'ok'));
    case 'rmattrns': return line(() => (a.removeAttributeNS(str(1), str(2)), 'ok'));
    case 'setattrnode': return line(() => `= ${desc(a.setAttributeNode(b))}`);
    case 'rmattrnode': return line(() => `= ${desc(a.removeAttributeNode(b))}`);
    case 'settext': return line(() => ((a.textContent = str(1)), 'ok'));
    case 'setnv': return line(() => ((a.nodeValue = str(1)), 'ok'));
    case 'setval': return line(() => ((a.value = str(1)), 'ok'));
    case 'clone': return push(() => a.cloneNode(args[1]));
    case 'import': return push(() => a.importNode(b, args[2]));
    case 'normalize': return line(() => (a.normalize(), 'ok'));
    case 'first': return push(() => a.firstChild);
    case 'last': return push(() => a.lastChild);
    case 'next': return push(() => a.nextSibling);
    case 'prev': return push(() => a.previousSibling);
    case 'parent': return push(() => a.parentNode);
    case 'item': return push(() => a.childNodes.item(args[1]));
    case 'child': return push(() => a.children.item(args[1]));
    case 'docel': return push(() => a.documentElement);
    case 'owner': return push(() => a.ownerDocument);
    case 'ownerel': return push(() => a.ownerElement);
    case 'attrat': return push(() => a.attributes.item(args[1]));
    case 'bytag': return push(() => a.getElementsByTagName(str(1)).item(args[2]));
    case 'bytagns': return push(() => a.getElementsByTagNameNS(str(1), str(2)).item(args[3]));
    case 'getattrnode': return push(() => a.getAttributeNode(str(1)));
    case 'getattrnodens': return push(() => a.getAttributeNodeNS(str(1), str(2)));
    case 'ser': return line(() => `V ${esc(new XMLSerializer().serializeToString(a))}`);
    case 'get': return line(() => `V ${optEsc(a.getAttribute(str(1)))}`);
    case 'getns': return line(() => `V ${optEsc(a.getAttributeNS(str(1), str(2)))}`);
    case 'has': return line(() => `B ${+a.hasAttribute(str(1))}`);
    case 'hasns': return line(() => `B ${+a.hasAttributeNS(str(1), str(2))}`);
    case 'tc': return line(() => `V ${optEsc(a.textContent)}`);
    case 'nv': return line(() => `V ${optEsc(a.nodeValue)}`);
    case 'data': return line(() => `V ${optEsc(a.data)}`);
    case 'val': return line(() => `V ${optEsc(a.value)}`);
    case 'lookupns': return line(() => `V ${optEsc(a.lookupNamespaceURI(str(1)))}`);
    case 'lookupprefix': return line(() => `V ${optEsc(a.lookupPrefix(str(1)))}`);
    case 'len': return line(() => `N ${a.childNodes.length}`);
    case 'nattrs': return line(() => `N ${a.attributes ? a.attributes.length : 0}`);
    case 'kids': return line(() => `N ${a.children.length}`);
    case 'count': return line(() => `N ${a.getElementsByTagName(str(1)).length}`);
    case 'countns': return line(() => `N ${a.getElementsByTagNameNS(str(1), str(2)).length}`);
    case 'contains': return line(() => `B ${+a.contains(b)}`);
    case 'same': return line(() => `B ${+(a === b)}`);
    case 'hasch': return line(() => `B ${+a.hasChildNodes()}`);
    case 'dump': {
      const lines = [];
      dump(a, 0, lines);
      out.push(...lines);
      return;
    }
    default: throw new Error(`unknown op ${op}`);
  }
}

function encodeOp(op, args) {
  return [op, ...args.map(a => {
    if (a === null || a === undefined) return '~';
    if (typeof a === 'object') return `@${a.reg}`;
    if (typeof a === 'boolean') return a ? '1' : '0';
    if (typeof a === 'number') return String(a);
    return esc(a);
  })].join(' ');
}

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const NAMES = ['a', 'b', 'p:c', 'q:b', 'xmlns', 'xmlns:q', 'xml:lang', '1bad', 'a b', '', 'root', 'html', 'br',
  'p:a', 'w:t', '*', 'x'];
const NAMESPACES = [null, '', 'urn:a', 'urn:b', 'urn:p', XML_NS, XMLNS_NS, HTML_NS, '*'];
const VALUES = ['v', '', 'a<b&c"d\te\nf\rg>', 'x]]>y', '\u{1F600}', 'urn:a', 'urn:p', ' two  words '];
const SCRIPT_DOCS = [
  '<root xmlns="urn:a" xmlns:p="urn:p"><p:a x="1" p:y="2">t1<b/>t2</p:a><!--c--><?pi d?><c><![CDATA[x]]></c></root>',
  '<r><a/><b>text</b><a xml:lang="en"/><p:c xmlns:p="urn:p"><p:a/></p:c></r>',
  '<?xml version="1.0"?>\n<!DOCTYPE r SYSTEM "r.dtd">\n<r xmlns:q="urn:q"><q:x q:a="v"/>tail</r>',
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r>'
    + '<w:t xml:space="preserve"> hi </w:t></w:r></w:p></w:body></w:document>',
  '<html xmlns="http://www.w3.org/1999/xhtml"><br/><p>x</p></html>',
];

function generateScript(seed) {
  const random = rng(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const regs = [];
  const out = [];
  const ops = [];
  const run = (op, args) => {
    ops.push(encodeOp(op, args));
    execOp(op, args, regs, out);
  };
  const choose = predicate => {
    const candidates = [];
    regs.forEach((n, i) => {
      if (n != null && predicate(n)) candidates.push(i);
    });
    return candidates.length ? { reg: pick(candidates) } : null;
  };
  const any = () => choose(() => true);
  const docs = () => choose(n => n.nodeType === 9);
  const elements = () => choose(n => n.nodeType === 1);
  const attrs = () => choose(n => n.nodeType === 2);
  const parents = () => choose(n => n.nodeType === 1 || n.nodeType === 9);

  run('parse', [pick(SCRIPT_DOCS)]);
  run('parse', [pick(SCRIPT_DOCS)]);
  run('newdoc', [pick([null, 'urn:a', HTML_NS]), pick(['', 'root', 'p:root'])]);
  run('docel', [{ reg: 0 }]);
  const steps = 30 + Math.floor(random() * 30);
  for (let step = 0; step < steps; step++) {
    const r = random();
    const d = docs();
    const e = elements();
    const n = any();
    if (r < 0.2 && d) {
      const kind = pick(['elem', 'elemns', 'attr', 'attrns', 'text', 'comment', 'cdata', 'pi', 'frag', 'elemns', 'text']);
      if (kind === 'elemns' || kind === 'attrns') run(kind, [d, pick(NAMESPACES), pick(NAMES)]);
      else if (kind === 'pi') run(kind, [d, pick(['t', 'xml', 'p']), pick(VALUES)]);
      else if (kind === 'frag') run(kind, [d]);
      else if (kind === 'elem' || kind === 'attr') run(kind, [d, pick(NAMES)]);
      else run(kind, [d, pick(VALUES)]);
    } else if (r < 0.42 && n) {
      const parent = pick([any(), parents(), parents(), e]);
      const child = any();
      if (!parent || !child) continue;
      const p = regs[parent.reg];
      const c = regs[child.reg];
      // Inserting an ancestor into its descendant (or a node before itself) makes xmldom loop.
      if (c.contains && c.contains(p)) continue;
      const kind = pick(['append', 'append', 'insert', 'remove', 'replace']);
      if (kind === 'append') run('append', [parent, child]);
      else if (kind === 'remove') run('remove', [parent, pick([child, choose(x => x.parentNode === p) || child])]);
      else {
        const ref = pick([choose(x => x.parentNode === p), any(), null]);
        if (ref && regs[ref.reg] === c) continue;
        if (kind === 'insert') run('insert', [parent, child, ref]);
        else if (ref) run('replace', [parent, child, ref]);
      }
    } else if (r < 0.55 && e) {
      const kind = pick(['setattr', 'setattrns', 'rmattr', 'rmattrns', 'setattrnode', 'rmattrnode', 'setattrns']);
      if (kind === 'setattr') run(kind, [e, pick(NAMES), pick(VALUES)]);
      else if (kind === 'setattrns') run(kind, [e, pick(NAMESPACES), pick(NAMES), pick(VALUES)]);
      else if (kind === 'rmattr') run(kind, [e, pick(NAMES)]);
      else if (kind === 'rmattrns') run(kind, [e, pick(NAMESPACES), pick(NAMES)]);
      else {
        const at = attrs();
        if (at) run(kind, [e, at]);
      }
    } else if (r < 0.62 && n) {
      const kind = pick(['settext', 'setnv', 'setval', 'normalize', 'settext']);
      if (kind === 'setval') {
        const at = attrs();
        if (at) run(kind, [at, pick(VALUES)]);
      } else if (kind === 'normalize') run(kind, [n]);
      else run(kind, [n, pick(VALUES)]);
    } else if (r < 0.7 && n) {
      if (random() < 0.5 || !d) run('clone', [n, random() < 0.7]);
      else run('import', [d, n, random() < 0.7]);
    } else if (r < 0.85 && n) {
      const kind = pick(['first', 'last', 'next', 'prev', 'parent', 'item', 'child', 'docel', 'owner', 'ownerel',
        'attrat', 'bytag', 'bytagns', 'getattrnode', 'getattrnodens']);
      if (kind === 'item') run(kind, [n, Math.floor(random() * 4)]);
      else if (kind === 'child') {
        const p = choose(x => x.nodeType === 1 || x.nodeType === 9 || x.nodeType === 11);
        if (p) run(kind, [p, Math.floor(random() * 3)]);
      } else if (kind === 'attrat' && e) run(kind, [e, Math.floor(random() * 3)]);
      else if (kind === 'bytag') {
        const p = parents();
        if (p) run(kind, [p, pick(NAMES), Math.floor(random() * 3)]);
      } else if (kind === 'bytagns') {
        const p = parents();
        if (p) run(kind, [p, pick(NAMESPACES), pick(['a', 'b', 'c', '*', 'x', 't']), Math.floor(random() * 3)]);
      } else if ((kind === 'getattrnode' || kind === 'getattrnodens') && e) {
        if (kind === 'getattrnode') run(kind, [e, pick(NAMES)]);
        else run(kind, [e, pick(NAMESPACES), pick(['a', 'b', 'c', 'x', 'y', 'lang', 'q'])]);
      } else if (!['attrat', 'getattrnode', 'getattrnodens', 'item', 'child', 'bytag', 'bytagns'].includes(kind)) {
        run(kind, [n]);
      }
    } else if (n) {
      const kind = pick(['ser', 'ser', 'ser', 'get', 'getns', 'has', 'hasns', 'tc', 'nv', 'data', 'val', 'lookupns',
        'lookupprefix', 'len', 'nattrs', 'kids', 'count', 'countns', 'contains', 'same', 'hasch', 'dump']);
      if (['get', 'has'].includes(kind) && e) run(kind, [e, pick(NAMES)]);
      else if (['getns', 'hasns'].includes(kind) && e) run(kind, [e, pick(NAMESPACES), pick(['a', 'b', 'x', 'y', 'lang', 'q'])]);
      else if (kind === 'val') {
        const at = attrs();
        if (at) run(kind, [at]);
      } else if (kind === 'lookupns') run(kind, [n, pick([null, '', 'p', 'q', 'xml', 'xmlns', 'null'])]);
      else if (kind === 'lookupprefix') run(kind, [n, pick(NAMESPACES)]);
      else if (kind === 'nattrs' && e) run(kind, [e]);
      else if (kind === 'kids') {
        const p = choose(x => x.nodeType === 1 || x.nodeType === 9 || x.nodeType === 11);
        if (p) run(kind, [p]);
      } else if (kind === 'count' || kind === 'countns') {
        const p = parents();
        if (p && kind === 'count') run(kind, [p, pick(NAMES)]);
        else if (p) run(kind, [p, pick(NAMESPACES), pick(['a', 'b', '*', 'x'])]);
      } else if (kind === 'contains' || kind === 'same') run(kind, [n, any()]);
      else if (['ser', 'tc', 'nv', 'data', 'len', 'hasch', 'dump'].includes(kind)) run(kind, [n]);
    }
  }
  for (const i of [0, 1, 2]) if (regs[i]) run('ser', [{ reg: i }]);
  return { ops, out };
}

// Hand-written scripts for specific behaviours (DOMException names/messages, quirks).
function handScripts() {
  const scripts = [];
  const add = list => scripts.push(list);
  const r = reg => ({ reg });
  // 0 doc, 1 root
  const base = [['parse', ['<r xmlns:p="urn:p"><a/><b/></r>']], ['docel', [r(0)]]];
  add([...base, ['elem', [r(0), 'x']], ['append', [r(0), r(2)]], ['text', [r(0), 't']], ['append', [r(0), r(3)]], ['ser', [r(0)]], ['len', [r(0)]]]);
  add([...base, ['frag', [r(0)]], ['elem', [r(0), 'x']], ['elem', [r(0), 'y']], ['append', [r(2), r(3)]],
    ['append', [r(2), r(4)]], ['append', [r(1), r(2)]], ['len', [r(1)]], ['item', [r(1), 2]], ['ser', [r(0)]],
    ['len', [r(2)]], ['first', [r(2)]]]);
  add([...base, ['frag', [r(0)]], ['elem', [r(0), 'x']], ['elem', [r(0), 'y']], ['append', [r(2), r(3)]],
    ['append', [r(2), r(4)]], ['first', [r(1)]], ['replace', [r(0), r(2), r(1)]], ['ser', [r(0)]],
    ['docel', [r(0)]], ['len', [r(0)]]]);
  add([...base, ['attrns', [r(0), 'urn:p', 'p:x']], ['setattrnode', [r(1), r(2)]], ['ser', [r(1)]]]);
  add([...base, ['attr', [r(0), 'k']], ['setattrnode', [r(1), r(2)]], ['first', [r(1)]],
    ['setattrnode', [r(3), r(2)]], ['get', [r(1), 'k']], ['val', [r(2)]], ['nv', [r(2)]]]);
  add([...base, ['setattrns', [r(1), XMLNS_NS, 'xmlns:z', 'urn:z']], ['lookupns', [r(1), 'z']],
    ['lookupprefix', [r(1), 'urn:z']], ['setattr', [r(1), 'xmlns:z', 'urn:changed']], ['lookupns', [r(1), 'z']],
    ['rmattrns', [r(1), XMLNS_NS, 'z']], ['lookupns', [r(1), 'z']], ['lookupns', [r(1), 'p']],
    ['lookupns', [r(1), null]], ['lookupns', [r(1), 'null']]]);
  add([...base, ['elemns', [r(0), 'urn:x', 'x:y']], ['setattrns', [r(2), 'urn:y', 'y:z', '1']],
    ['setattrns', [r(2), 'urn:y', 'q:z', '2']], ['dump', [r(2)]], ['append', [r(1), r(2)]], ['ser', [r(0)]],
    ['ser', [r(2)]]]);
  add([...base, ['elemns', [r(0), 'urn:p', 'p:y']], ['append', [r(1), r(2)]], ['elemns', [r(0), 'urn:d', 'd']],
    ['append', [r(2), r(3)]], ['elemns', [r(0), 'urn:d', 'e']], ['append', [r(3), r(4)]], ['ser', [r(0)]],
    ['ser', [r(3)]], ['ser', [r(4)]]]);
  add([...base, ['parse', ['<other><o1>x</o1></other>']], ['docel', [r(2)]], ['append', [r(1), r(3)]],
    ['ser', [r(0)]], ['ser', [r(2)]], ['owner', [r(3)]], ['same', [r(4), r(2)]], ['contains', [r(1), r(3)]],
    ['remove', [r(1), r(3)]], ['append', [r(2), r(3)]], ['ser', [r(2)]]]);
  add([...base, ['parse', ['<other a="1"><o1>x</o1></other>']], ['docel', [r(2)]], ['import', [r(0), r(3), true]],
    ['import', [r(0), r(3), false]], ['append', [r(1), r(4)]], ['ser', [r(0)]], ['owner', [r(4)]],
    ['attrat', [r(4), 0]], ['owner', [r(8)]], ['same', [r(9), r(2)]]]);
  add([...base, ['clone', [r(0), true]], ['docel', [r(2)]], ['ser', [r(2)]], ['first', [r(3)]], ['owner', [r(4)]],
    ['same', [r(5), r(0)]], ['owner', [r(3)]], ['same', [r(6), r(2)]]]);
  add([...base, ['text', [r(0), 'a']], ['text', [r(0), 'b']], ['text', [r(0), '']], ['append', [r(1), r(2)]],
    ['append', [r(1), r(3)]], ['append', [r(1), r(4)]], ['len', [r(1)]], ['normalize', [r(0)]], ['len', [r(1)]],
    ['dump', [r(1)]], ['settext', [r(1), '']], ['len', [r(1)]], ['settext', [r(1), 'z']], ['ser', [r(1)]]]);
  add([...base, ['elem', [r(0), 'x']], ['insert', [r(1), r(2), r(0)]], ['remove', [r(1), r(0)]],
    ['remove', [r(0), r(2)]], ['text', [r(0), 't']], ['append', [r(3), r(2)]], ['attr', [r(0), 'k']],
    ['append', [r(1), r(4)]], ['append', [r(4), r(2)]], ['append', [r(1), r(0)]]]);
  add([['newdoc', [null, '']], ['elem', [r(0), 'a']], ['elem', [r(0), 'b']], ['append', [r(0), r(1)]],
    ['append', [r(0), r(2)]], ['text', [r(0), 'x']], ['append', [r(0), r(3)]], ['comment', [r(0), 'c']],
    ['append', [r(0), r(4)]], ['ser', [r(0)]], ['docel', [r(0)]]]);
  add([['newdoc', [null, 'x:y']], ['newdoc', ['urn:a', 'x:y']], ['ser', [r(1)]], ['newdoc', [HTML_NS, 'html']],
    ['elem', [r(2), 'br']], ['elem', [r(2), 'p']], ['docel', [r(2)]], ['append', [r(5), r(3)]],
    ['append', [r(5), r(4)]], ['ser', [r(2)]], ['dump', [r(2)]]]);
  add([['newdoc', [null, '']], ['cdata', [r(0), 'a]]>b']], ['cdata', [r(0), 'ok]]']], ['elem', [r(0), 'r']],
    ['append', [r(0), r(3)]], ['append', [r(3), r(2)]], ['ser', [r(0)]], ['elemns', [r(0), null, 'p:x']],
    ['elemns', [r(0), 'urn', 'xml:x']], ['elemns', [r(0), 'urn', 'xmlns']], ['elemns', [r(0), XMLNS_NS, 'x']],
    ['elemns', [r(0), '', 'a b']], ['attr', [r(0), '1x']], ['attrns', [r(0), XMLNS_NS, 'xmlns']]]);
  add([['parse', ['<!DOCTYPE r><r/>']], ['first', [r(0)]], ['newdoc', [null, '']], ['import', [r(2), r(1), true]],
    ['append', [r(2), r(3)]], ['elem', [r(2), 'a']], ['insert', [r(2), r(5), r(3)]], ['append', [r(2), r(5)]],
    ['ser', [r(2)]], ['docel', [r(0)]], ['first', [r(0)]], ['insert', [r(0), r(1), r(7)]]]);
  add([...base, ['attr', [r(0), 'k']], ['ser', [r(2)]], ['setattrnode', [r(1), r(2)]], ['ser', [r(1)]],
    ['ser', [r(0)]], ['setval', [r(2), 'v']], ['ser', [r(1)]], ['nv', [r(2)]]]);
  add([...base, ['pi', [r(0), 't', '']], ['append', [r(1), r(2)]], ['ser', [r(0)]], ['tc', [r(1)]],
    ['settext', [r(0), 'doc text']], ['tc', [r(0)]], ['nv', [r(0)]], ['data', [r(0)]]]);
  add([...base, ['bytag', [r(0), '*', 0]], ['bytag', [r(0), '*', 1]], ['bytagns', [r(0), '*', '*', 2]],
    ['count', [r(0), '*']], ['countns', [r(0), null, 'a']], ['countns', [r(0), '', 'a']], ['kids', [r(1)]],
    ['child', [r(1), 1]], ['child', [r(0), 0]]]);
  // Replacing an attribute with the same namespace/localName keeps the old one's ownerElement.
  add([['parse', ['<r xmlns:p="urn:p" xmlns:q="urn:p" p:x="1"/>']], ['docel', [r(0)]], ['attrat', [r(1), 2]],
    ['attrns', [r(0), 'urn:p', 'q:x']], ['setattrnode', [r(1), r(3)]], ['ownerel', [r(2)]], ['ser', [r(1)]],
    ['elem', [r(0), 'o']], ['setattrnode', [r(5), r(2)]], ['rmattrnode', [r(1), r(2)]], ['dump', [r(1)]]]);
  // Removing the document element, re-adding another, doctype ordering rules.
  add([['parse', ['<!DOCTYPE r><r/>']], ['docel', [r(0)]], ['remove', [r(0), r(1)]], ['docel', [r(0)]],
    ['elem', [r(0), 'n']], ['append', [r(0), r(3)]], ['docel', [r(0)]], ['first', [r(0)]],
    ['remove', [r(0), r(5)]], ['append', [r(0), r(5)]], ['insert', [r(0), r(5), r(3)]], ['ser', [r(0)]],
    ['comment', [r(0), 'c']], ['replace', [r(0), r(6), r(3)]], ['docel', [r(0)]], ['ser', [r(0)]]]);
  // textContent / nodeValue on every node type, then cloning and serialization.
  add([['parse', ['<?xml version="1.0"?><!DOCTYPE r><r a="1"><!--c--><?p d?><![CDATA[x]]>t</r>']],
    ['docel', [r(0)]], ['first', [r(1)]], ['next', [r(2)]], ['next', [r(3)]], ['next', [r(4)]], ['attrat', [r(1), 0]],
    ['settext', [r(2), 'C']], ['settext', [r(3), 'D']], ['settext', [r(4), 'X']], ['settext', [r(5), 'T']],
    ['settext', [r(6), 'V']], ['setnv', [r(6), 'NV']], ['val', [r(6)]], ['nv', [r(6)]], ['data', [r(6)]],
    ['ser', [r(0)]], ['first', [r(0)]], ['next', [r(7)]], ['settext', [r(8), 'dt']], ['tc', [r(8)]],
    ['clone', [r(0), true]], ['ser', [r(9)]], ['clone', [r(6), false]], ['val', [r(10)]], ['nv', [r(10)]],
    ['data', [r(10)]], ['lookupns', [r(6), 'xml']], ['setnv', [r(1), 'elementValue']], ['nv', [r(1)]],
    ['clone', [r(1), false]], ['nv', [r(11)]], ['tc', [r(1)]]]);
  // Moving nodes inside one parent and replacing with an existing sibling.
  add([['parse', ['<r><a/><b/><c/><d/></r>']], ['docel', [r(0)]], ['item', [r(1), 0]], ['item', [r(1), 1]],
    ['item', [r(1), 2]], ['item', [r(1), 3]], ['insert', [r(1), r(5), r(2)]], ['ser', [r(1)]],
    ['replace', [r(1), r(3), r(4)]], ['ser', [r(1)]], ['len', [r(1)]], ['item', [r(1), 2]],
    ['insert', [r(1), r(2), null]], ['ser', [r(1)]], ['remove', [r(1), r(4)]]]);
  // Default-namespace serialization fix-ups for created nodes.
  add([['newdoc', ['urn:d', 'root']], ['docel', [r(0)]], ['elemns', [r(0), 'urn:d', 'child']],
    ['append', [r(1), r(2)]], ['elemns', [r(0), 'urn:o', 'o:x']], ['append', [r(2), r(3)]],
    ['elemns', [r(0), 'urn:o', 'y']], ['append', [r(3), r(4)]], ['elemns', [r(0), null, 'plain']],
    ['append', [r(4), r(5)]], ['setattrns', [r(5), 'urn:o', 'o:at', '1']], ['setattrns', [r(5), 'urn:z', 'z:at', '2']],
    ['ser', [r(0)]], ['ser', [r(3)]], ['ser', [r(4)]], ['ser', [r(5)]], ['setattr', [r(1), 'xmlns', 'urn:d']],
    ['ser', [r(0)]], ['lookupprefix', [r(4), 'urn:o']], ['lookupns', [r(5), '']]]);
  return scripts.map(list => {
    const regs = [];
    const out = [];
    const ops = [];
    for (const [op, args] of list) {
      ops.push(encodeOp(op, args));
      execOp(op, args, regs, out);
    }
    return { ops, out };
  });
}

// ---------------------------------------------------------------------------------- parse cases

const HAND_CASES = [
  '', ' ', 'abc', '<a/>', '<a></a>', '<a>', '<a', '<', '</a>', '<a></b>', '<a></a >', '<a></a\n>', '<a></a\nx>',
  '<a></a\tx\ny>', '<a></ a>', '<a></a:>', '<a/></a>', '<a></a></a></a><b/>', '<a/></a></a>', '<a></A>',
  '<a><b></a></b>', '<a><b/></a></a>', '<a></>', '<a></a', '<a><', '<a>x<</a>', '<a>a<b</a>', '<>', '< a>', '<a<b>',
  '<a b="1" b="2"/>', '<a b=1/>', '<a b=1 c=2/>', '<a b/>', '<a b c/>', '<a b= "1"/>', '<a b ="1"/>',
  '<a b="1"c="2"/>', '<a b="<"/>', '<a b="&lt;"/>', '<a b="x\ty\nz\rw"/>', "<a b='1'/>", '<a b="1/>', '<a b"1"/>',
  '<a =1/>', '<a b=/>', '<a b=>', '<a/ >', '<a / >', '<a/x>', '<a b="1"/ c>', '<a b=1"/>', "<a b=1'/>",
  '<a b c="1"/>', '<a b\n=\n"1"/>', '<a b="1" b:c="2"/>', '<a\u0080b="1"/>', '<a b=\u0080"1"/>',
  '<a>&amp;&lt;&gt;&quot;&apos;</a>', '<a>&nbsp;</a>', '<a>&amp</a>', '<a>& b</a>', '<a>&#65;&#x42;&#X43;</a>',
  '<a>&#x1F600;&#128512;</a>', '<a>&#0;</a>', '<a>&#xD800;</a>', '<a>&#99999999999;</a>', '<a>&#x110000;</a>',
  '<a>&#;</a>', '<a>&#x;</a>', '<a>&1a;</a>', '<a>&a1;</a>', '<a>&_;</a>', '<a b="&foo;"/>', '<a b="&#38;"/>',
  '<a>&&amp;</a>', '<a>&#12a;</a>', '<a>&#xG;</a>', '<a>&amp;amp;</a>', '<a b="&amp"/>',
  '<a>&#99999999999999999999999;</a>', `<a>&#x${'F'.repeat(40)};</a>`, `<a>&#${'9'.repeat(400)};</a>`,
  `<a>&#${'0'.repeat(30)}65;</a>`, `<a>&#x${'0'.repeat(40)}1F600;</a>`, '<a>&#18446744073709551616;</a>',
  '<a>&#4294967296;</a>', '<a>&#4294967295;</a>', '<a>&#2147483648;</a>', '<a>&#x100000000;</a>',
  '<a>&#x10FFFF;</a>', '<a>&#xFFFF;</a>', '<a>&#x10000;</a>', '<a>&#65536;</a>', '<a>&#65535;</a>',
  '<a>&#x7FFFFFFFFFFFFFFF;</a>', '<a>&#x1FFFFFFFFFFFFF;</a>', '<a>&#x20000000000001;</a>', '<a>&#x20000000000003;</a>',
  '<a><![CDATA[x]]></a>', '<a><![CDATA[]]></a>', '<a><![CDATA[a]]]]><![CDATA[>b]]></a>',
  '<a><![CDATA[unterminated</a>', '<![CDATA[x]]><a/>', '<a/><![CDATA[x]]>', '<a><![cdata[x]]></a>',
  '<a><![CDATA[\u0001]]></a>', '<a><![CDATA[<b>&amp;</b>]]></a>', '<a><![CDATA[x]]>y<![CDATA[z]]></a>',
  '<a><!-- c --></a>', '<a><!----></a>', '<a><!-- a--b --></a>', '<a><!-- a- --></a>', '<a><!---></a>',
  '<!--x--><a/>', '<a/><!--x-->', '<a><!x></a>', '<a><!-x--></a>', '<a><!--\u0001--></a>', '<a><!--', '<a><!',
  '<?xml version="1.0"?><a/>', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<a/>',
  '<?xml version="1.1"?><a/>', "<?xml version='1.0'?><a/>", '<?xml?><a/>', '<?xml version="2.0"?><a/>',
  '<?XML version="1.0"?><a/>', ' <?xml version="1.0"?><a/>', '<a/><?xml version="1.0"?>',
  '<?xml version="1.0" encoding="utf-8" ?><a/>', '<?xml version = "1.0"?><a/>',
  '<?xml  version="1.0"standalone="no"?><a/>', '<?xml version="1.0" encoding="1"?><a/>',
  '<?xml version="1.0" standalone="maybe"?><a/>', '<?xml version="1.0\'?><a/>', '<?xml version="1."?><a/>',
  '<?pi?><a/>', '<?pi data?><a/>', '<?pi   data with ?> more?><a/>', '<?pi\u0001?><a/>', '<?pi \u0001?><a/>',
  '<?1pi?><a/>', '<? pi?><a/>', '<a><?t d?></a>', '<?xml-stylesheet href="a"?><a/>', '<?xmlfoo?><a/>',
  '<?a:b c?><a/>', '<?pi ?><a/>', '<?pi', '<a><?pi</a>',
  '<a xmlns="urn:x"><b/></a>', '<p:a xmlns:p="urn:p"/>', '<p:a/>', '<a p:b="1"/>',
  '<a xmlns:p="urn:p" p:b="1" xmlns:q="urn:p" q:b="2"/>', '<a xmlns:p=""><p:b/></a>', '<a xmlns=""><b/></a>',
  '<a xmlns="urn:x"><b xmlns=""/></a>', '<a xmlns:p="urn:1"><p:b xmlns:p="urn:2"><p:c/></p:b><p:d/></a>',
  '<xml:a/>', '<xmlns:a/>', '<a xmlns:xml="urn:bad"/>', '<a xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="x"/>',
  '<a xmlns="http://www.w3.org/2000/xmlns/"/>', '<a xmlns:xmlns="urn:x"/>', '<a:b:c/>', '<a xmlns:a="urn:a"><a:b:c/></a>',
  '<a b:c:d="1"/>', '<a xmlns:p="urn:p"><b p:x="1"/></a>', '<html xmlns="http://www.w3.org/1999/xhtml"><br/><p/></html>',
  '<a xmlns="urn:a"><b xmlns="urn:b"/><c/></a>', '<a xmlns:p="urn:p"><p:b/></a><p:c/>', '<a xml:space="preserve"/>',
  '<a xmlns:p="urn:p" xmlns:q="urn:p"><p:b/><q:b/></a>', '<p:a xmlns:p="urn:p" xmlns="urn:p"><b/></p:a>',
  '<a xmlns="urn:a" xmlns:a="urn:a"><a:b xmlns="urn:b"><c/></a:b></a>', '<a xmlns:p="urn:p" p:x="1" p:x="2"/>',
  ' <a/> ', '\n\n<a/>\n\n', '\t<a/>', '\u00a0<a/>', '\ufeff<a/>', 'x<a/>', '<a/>x', '<a/>  x  ', '<a/>x<b/>',
  '<a/><b/>', '<a/>\n<!--c-->\n<?p?>\n', '<a/>\u00a0', '\u00a0', '<a/>]]>', 'x <!--c--> y',
  '<a>\r\n\r\u0085\u2028\u2029</a>', '<a b="x\r\ny"/>', '<a>\r</a>',
  '<é/>', '<日本/>', '<a\u{10000}/>', '<\u{10000}/>', '<a\ud800/>', '<·a/>', '<a·/>', '<a-b.c_d/>', '<_a/>', '<:a/>',
  '<a:/>', '<-a/>', '<1a/>', '<a\u0300/>', '<a\u037e/>', '<a\u2028/>', '<a\udc00/>', '<\ud800\udc00:\ud800\udc00/>',
  '<a>\ufffd</a>', '<a>]]></a>', '<a>a > b</a>', '<a>\u0000</a>', '<a>\ud800</a>',
  '<!DOCTYPE a><a/>', '<!DOCTYPE a SYSTEM "a.dtd"><a/>', '<!DOCTYPE a PUBLIC "-//X//Y" "a.dtd"><a/>',
  "<!DOCTYPE a PUBLIC 'p' 's'><a/>", '<!DOCTYPEa><a/>', '<!DOCTYPE><a/>', '<!DOCTYPE a SYSTEM><a/>',
  '<!DOCTYPE a PUBLIC "x"><a/>', '<!DOCTYPE a b><a/>', '<a/><!DOCTYPE a>', '<!DOCTYPE a:b:c><a/>',
  '<!DOCTYPE a><!DOCTYPE b><a/>', '<!doctype a><a/>', '<!DOCTYPE a', '<!DOCTYPE a SYSTEM "x" >  <a/>',
  '<!DOCTYPE 1a><a/>', '<!DOCTYPE a PUBLIC "a\'b" \'c"d\'><a/>', "<!DOCTYPE a PUBLIC 'a\"b' 's'><a/>",
  '<!DOCTYPE a PUBLIC "a{b" "s"><a/>', '<!DOCTYPE a SYSTEM "."><a/>', '<!DOCTYPE a SYSTEM \'x\'\n><a/>',
  '<!DOCTYPE\n a\n><a/>', '<!DOCTYPE a SYSTEM "x"y><a/>',
  '<a><b><c><d/></c></b></a>', '<a>' + '<b>'.repeat(300) + 'x' + '</b>'.repeat(300) + '</a>',
  '<a>' + '<b/>'.repeat(500) + '</a>', '<a ' + Array.from({ length: 40 }, (_, i) => `k${i}="${i}"`).join(' ') + '/>',
  '<a ' + Array.from({ length: 40 }, (_, i) => `k${i}="${i}"`).join(' ') + ' k7="dup"/>',
  '<a>text<!--c-->more<![CDATA[cd]]>end</a>', '<a>t1<b/>t2</a>', '<a>&lt;b&gt;</a>',
];

const FUZZ_TOKENS = ['<', '>', '/', '</', '/>', 'a', 'b', 'p:', ':', 'xmlns', 'xmlns:p', '="urn:p"', '=', '"', "'", ' ',
  '\n', '\t', '&amp;', '&', '#', ';', '&#x41;', '&#128512;', 'x', '<!--', '-->', '-', '<![CDATA[', ']]>', '<?', '?>',
  'xml', '<!DOCTYPE a>', '\u00e9', '\ud83d\ude00', '\ud800', '\u0000', '\ufffd', '<a>', '</a>', '<b/>',
  '<p:c xmlns:p="u">', '</p:c>', 'version="1.0"', '<p:d>', 'q="1"', '\r\n', '\u0085', '\u00a0'];

function fuzzCases(count, seed, wrap) {
  const random = rng(seed);
  const cases = [];
  while (cases.length < count) {
    const n = 1 + Math.floor(random() * 12);
    let s = '';
    for (let i = 0; i < n; i++) s += FUZZ_TOKENS[Math.floor(random() * FUZZ_TOKENS.length)];
    if (wrap) s = `<r>${s}</r>`;
    // The runtime rejects DOCTYPE internal subsets (documented deviation); keep them out.
    if (/<!DOCTYPE[^>]*\[/.test(s)) continue;
    cases.push(s);
  }
  return cases;
}

function buildCases() {
  const cases = [];
  for (const file of readdirSync(fixtureDir).sort()) {
    cases.push({ kind: 'P', src: readFileSync(join(fixtureDir, file), 'utf8'), label: `fixture ${file}` });
  }
  HAND_CASES.forEach((src, i) => cases.push({ kind: 'P', src, label: `hand ${i}` }));
  for (const src of ['<a>\r\n\r\u0085\u2028\u2029</a>', '<a b="x\r\ny"/>', '<a></a\r\n>', '<a></a\u2028x>']) {
    cases.push({ kind: 'Q', src, label: 'identity normalize' });
  }
  for (const src of ['<a>&nbsp;</a>', '<a/>x<a/>', '<a b/>', '<a></b>', 'x', '<a>\ufffd</a>']) {
    cases.push({ kind: 'T', src, label: 'throwing onError' });
    cases.push({ kind: 'W', src, label: 'throwing onWarning' });
  }
  fuzzCases(500, 0x5eed, false).forEach((src, i) => cases.push({ kind: 'P', src, label: `fuzz ${i}` }));
  fuzzCases(400, 0xbeef, true).forEach((src, i) => cases.push({ kind: 'P', src, label: `wrapped fuzz ${i}` }));
  for (const c of cases) {
    c.expected = [];
    runParse(c.kind, c.src, c.expected);
    c.input = `${c.kind} ${esc(c.src)}`;
  }
  // Documented deviation: DOCTYPE internal subsets are rejected instead of parsed.
  const dtd = esc('doctype internal subset is not supported by this runtime at position 12');
  cases.push({
    kind: 'P', src: '<!DOCTYPE a [<!ENTITY x "y">]><a/>', label: 'internal subset (deviation)',
    input: `P ${esc('<!DOCTYPE a [<!ENTITY x "y">]><a/>')}`, expected: [`R fatalError ${dtd}`, `F ${dtd}`],
  });
  const scripts = [...handScripts()];
  for (let seed = 1; seed <= 250; seed++) scripts.push(generateScript(seed * 7919));
  scripts.forEach((s, i) => cases.push({
    kind: 'S', label: `script ${i}`, expected: s.out, input: ['S', ...s.ops, 'E'].join('\n'), ops: s.ops,
  }));
  return cases;
}

test('native xmldom port matches @xmldom/xmldom 0.9.12', t => {
  const root = mkdtempSync(join(tmpdir(), 'ts-rust-dom-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cases = buildCases();
  const fixtures = cases.filter(c => c.label.startsWith('fixture')).length;
  assert.ok(fixtures >= 30, `expected OOXML fixtures in ${fixtureDir}`);
  writeFileSync(join(root, 'cases.txt'), cases.map(c => c.input).join('\n') + '\n');
  writeFileSync(join(root, 'main.rs'), `include!(${JSON.stringify(domSource)});\n${readFileSync(harnessSource, 'utf8')}`);
  const run = (command, args) => {
    const result = spawnSync(command, args, {
      cwd: root, encoding: 'utf8', timeout: 240_000, windowsHide: true, maxBuffer: 1 << 30,
    });
    assert.ifError(result.error);
    return result;
  };
  const exe = join(root, process.platform === 'win32' ? 'dom-harness.exe' : 'dom-harness');
  const build = run('clippy-driver', ['--edition=2024', '-Dwarnings', '-Copt-level=1', 'main.rs', '-o', exe]);
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const result = run(exe, [join(root, 'cases.txt')]);
  assert.equal(result.status, 0, result.stderr);
  const actual = new Map();
  let current = null;
  for (const line of result.stdout.split('\n')) {
    const marker = /^=== (\d+)$/.exec(line);
    if (marker) {
      current = [];
      actual.set(Number(marker[1]), current);
    } else if (current && line !== '') {
      current.push(line);
    }
  }
  const failures = [];
  cases.forEach((c, i) => {
    const got = actual.get(i) ?? [];
    if (got.length !== c.expected.length || got.some((l, j) => l !== c.expected[j])) failures.push({ i, c, got });
  });
  const detail = failures.slice(0, 5).map(({ i, c, got }) => {
    const j = got.findIndex((l, k) => l !== c.expected[k]);
    const at = j < 0 ? Math.min(got.length, c.expected.length) : j;
    return `case ${i} (${c.label}) ${c.kind === 'S' ? c.ops.join(' | ') : JSON.stringify(c.src.slice(0, 300))}\n`
      + `  line ${at}: expected ${JSON.stringify(c.expected[at])}\n  line ${at}: actual   ${JSON.stringify(got[at])}`;
  }).join('\n');
  assert.equal(failures.length, 0, `${failures.length}/${cases.length} cases differ\n${detail}`);
  t.diagnostic(`${cases.length} cases (${fixtures} OOXML parts) match`);
});
