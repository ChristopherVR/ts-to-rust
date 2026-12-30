import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Object types with a string index beside named properties or indexes of a key pattern are dynamic
// values: parsed XML, JSON documents with known and unknown keys.

const SOURCE = `
interface XmlObject {
  [attr: \`@_\${string}\`]: string | undefined;
  '#text'?: string;
  [child: string]: XmlObject | XmlObject[] | string | undefined;
}
interface Info { level: number; colorXml?: XmlObject | undefined }
interface Open { name: string; count?: number; [key: string]: unknown }
function attr(node: XmlObject | undefined, name: string): string | undefined {
  const v = node?.[\`@_\${name}\`];
  return v;
}
function child(node: XmlObject | undefined, name: string): XmlObject | undefined {
  const v = node?.[name];
  if (Array.isArray(v)) return v[0];
  return typeof v === 'object' ? v : undefined;
}
function children(node: XmlObject, name: string): XmlObject[] {
  const v = node[name];
  if (v === undefined || typeof v === 'string') return [];
  return Array.isArray(v) ? v : [v];
}
export function t1(): string {
  const doc: XmlObject = { '@_id': '7', '#text': 'hello', 'a:p': [{ '@_v': '1' }, { '@_v': '2', 'a:r': 'text' }], 'a:q': { '#text': 'in' } };
  const info: Info = { level: 1, colorXml: doc };
  doc['@_id'] = '8';
  const p = children(doc, 'a:p');
  p[0]!['@_v'] = 'changed';
  return [attr(info.colorXml, 'id'), info.colorXml?.['#text'], attr(child(doc, 'a:p'), 'v'), child(doc, 'a:q')?.['#text'], attr(child(doc, 'zz'), 'v'),
    Object.keys(doc).join(), JSON.stringify(info), String(info.colorXml === doc)].join('|');
}
export function t2(): string {
  const o: Open = { name: 'n', extra: [1, 2], count: 3 };
  o.count = (o.count ?? 0) + 1;
  o.name += '!';
  o['more'] = { deep: true };
  const copy: Open = { ...o, name: 'c' };
  delete o['extra'];
  return o.name.toUpperCase() + o.count + JSON.stringify(o) + JSON.stringify(copy) + ('extra' in o) + Object.entries(o).length;
}
`;

test('objects with an open string index and named properties match Node.js', t => compareStrings(t, SOURCE, ['t1', 't2']));
