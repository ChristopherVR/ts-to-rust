// Four small parts of sample-deck.pptx (docProps/core.xml, ppt/presProps.xml,
// ppt/slides/_rels/slide1.xml.rels, ppt/viewProps.xml), parsed with xmldom's DOMParser,
// navigated and serialized again.
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const PARTS: string[] = ["<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\">\n  <dc:title>Project Atlas — Product Overview</dc:title>\n  <dc:creator>pptx-viewer</dc:creator>\n  <cp:lastModifiedBy>pptx-viewer</cp:lastModifiedBy>\n  <cp:revision>2</cp:revision>\n  <dcterms:created xsi:type=\"dcterms:W3CDTF\">2026-06-14T09:54:26Z</dcterms:created>\n  <dcterms:modified xsi:type=\"dcterms:W3CDTF\">2026-06-14T09:54:27Z</dcterms:modified>\n</cp:coreProperties>\n","<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<p:presentationPr xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"\n  xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"\n  xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"/>","<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n  <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout\" Target=\"../slideLayouts/slideLayout1.xml\"></Relationship>\n</Relationships>\n","<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<p:viewPr xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"\n  xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"\n  xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\">\n  <p:normalViewPr horzBarState=\"maximized\"><p:restoredLeft sz=\"15611\"/><p:restoredTop sz=\"94610\"/></p:normalViewPr>\n  <p:slideViewPr><p:cSldViewPr snapToGrid=\"0\"><p:cViewPr varScale=\"1\"><p:scale><a:sx n=\"100\" d=\"100\"/><a:sy n=\"100\" d=\"100\"/></p:scale><p:origin x=\"0\" y=\"0\"/></p:cViewPr></p:cSldViewPr></p:slideViewPr>\n</p:viewPr>"];

export function main(): string {
  const out: string[] = [];
  PARTS.forEach((text, index) => {
    const doc = new DOMParser().parseFromString(text, index % 2 === 0 ? 'text/xml' : 'application/xml');
    const root = doc.documentElement!;
    out.push(root.tagName + ' ' + String(root.namespaceURI) + ' ' + String(root.childNodes!.length) + ' ' + String(root.attributes!.length));
    const first = root.attributes!.item(0);
    if (first) out.push(first.name + '=' + root.getAttribute(String(first.name)));
    out.push(new XMLSerializer().serializeToString(doc));
  });
  return out.join('\n');
}

export function malformed(): string {
  try {
    const doc = new DOMParser().parseFromString('<a></b>', 'text/xml');
    return doc.documentElement?.nodeName ?? 'no root';
  } catch (error) {
    return error instanceof Error ? error.name + ': ' + error.message : 'not an Error';
  }
}
