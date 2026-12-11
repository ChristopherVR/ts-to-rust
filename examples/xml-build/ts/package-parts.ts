// Builds the two XML parts every Office Open XML package (.docx, .xlsx, .pptx) starts with,
// [Content_Types].xml and _rels/.rels, with @xmldom/xmldom's DOM and XMLSerializer.
import { DOMImplementation, XMLSerializer } from '@xmldom/xmldom';

const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOCUMENT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const CORE_PROPERTIES = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export interface Part {
  name: string;
  contentType: string;
}

export function contentTypes(parts: readonly Part[]): string {
  const doc = new DOMImplementation().createDocument(CONTENT_TYPES_NS, 'Types', null);
  const types = doc.documentElement!;
  const defaults: [string, string][] = [
    ['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
    ['xml', 'application/xml'],
  ];
  for (const [extension, contentType] of defaults) {
    const entry = doc.createElementNS(CONTENT_TYPES_NS, 'Default');
    entry.setAttribute('Extension', extension);
    entry.setAttribute('ContentType', contentType);
    types.appendChild(entry);
  }
  for (const part of parts) {
    const entry = doc.createElementNS(CONTENT_TYPES_NS, 'Override');
    entry.setAttribute('PartName', part.name);
    entry.setAttribute('ContentType', part.contentType);
    types.appendChild(entry);
  }
  return DECLARATION + new XMLSerializer().serializeToString(doc);
}

export function packageRelationships(mainPart: string, title: string): string {
  const doc = new DOMImplementation().createDocument(RELATIONSHIPS_NS, 'Relationships', null);
  const root = doc.documentElement!;
  root.appendChild(doc.createComment(` ${title} `));
  const targets: [string, string][] = [[OFFICE_DOCUMENT, mainPart], [CORE_PROPERTIES, '/docProps/core.xml']];
  targets.forEach((entry, index) => {
    const [type, target] = entry;
    const relationship = doc.createElementNS(RELATIONSHIPS_NS, 'Relationship');
    relationship.setAttribute('Id', `rId${index + 1}`);
    relationship.setAttribute('Type', type);
    relationship.setAttribute('Target', target.slice(1));
    root.appendChild(relationship);
  });
  return DECLARATION + new XMLSerializer().serializeToString(doc);
}

export function wordPackage(title: string): string {
  const parts: Part[] = [
    { name: '/word/document.xml', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' },
    { name: '/word/styles.xml', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml' },
    { name: '/docProps/core.xml', contentType: 'application/vnd.openxmlformats-package.core-properties+xml' },
  ];
  return `[Content_Types].xml\n${contentTypes(parts)}\n\n_rels/.rels\n${packageRelationships('/word/document.xml', title)}`;
}

const WORDPROCESSING_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// A word/document.xml-like part with `paragraphs` paragraphs of runs and text: the benchmark.
export function documentPart(paragraphs: number): string {
  const doc = new DOMImplementation().createDocument(WORDPROCESSING_NS, 'w:document', null);
  const body = doc.createElementNS(WORDPROCESSING_NS, 'w:body');
  doc.documentElement!.appendChild(body);
  for (let i = 0; i < paragraphs; i++) {
    const paragraph = doc.createElementNS(WORDPROCESSING_NS, 'w:p');
    paragraph.setAttribute('w:rsidR', `00${(i * 7919) % 1000000}`);
    for (let r = 0; r < 3; r++) {
      const run = doc.createElementNS(WORDPROCESSING_NS, 'w:r');
      const text = doc.createElementNS(WORDPROCESSING_NS, 'w:t');
      if (r === 1) text.setAttribute('xml:space', 'preserve');
      text.appendChild(doc.createTextNode(`Paragraph ${i}, run ${r}: <tags> & "quotes" `));
      run.appendChild(text);
      paragraph.appendChild(run);
    }
    body.appendChild(paragraph);
  }
  return DECLARATION + new XMLSerializer().serializeToString(doc);
}
