// Reads a .docx with jszip and its chart part with @xmldom/xmldom. Both packages stay
// JavaScript (--interop-package): they run inside QuickJS, embedded in the Rust program, and the
// program calls them through the types of their .d.ts files.
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { Element } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';

const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';

// The text of every element `local` in namespace `ns` below `parent`.
function texts(parent: Element, ns: string, local: string): string[] {
  const found = parent.getElementsByTagNameNS(ns, local);
  const out: string[] = [];
  for (let i = 0; i < found.length; i++) out.push(found.item(i)!.textContent ?? '');
  return out;
}

export async function summarize(path: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const lines: string[] = [];
  const parts: string[] = [];
  zip.forEach((name: string, entry) => {
    if (!entry.dir) parts.push(name);
  });
  lines.push(`${parts.length} parts`);
  for (const name of parts) {
    const text = await zip.file(name)!.async('string');
    lines.push(`  ${name} (${text.length} characters)`);
  }

  const xml = await zip.file('word/charts/chart1.xml')!.async('string');
  const chart = new DOMParser().parseFromString(xml, 'application/xml').documentElement!;
  lines.push(`chart title: ${texts(chart, DRAWING, 't').join('')}`);
  const direction = chart.getElementsByTagNameNS(CHART, 'barDir').item(0)?.getAttribute('val') ?? 'none';
  lines.push(`bar direction: ${direction}`);
  const series = chart.getElementsByTagNameNS(CHART, 'ser');
  for (let i = 0; i < series.length; i++) {
    const ser = series.item(i)!;
    const name = texts(ser.getElementsByTagNameNS(CHART, 'tx').item(0)!, CHART, 'v').join('');
    const cat = ser.getElementsByTagNameNS(CHART, 'cat').item(0)!;
    const val = ser.getElementsByTagNameNS(CHART, 'val').item(0)!;
    const categories = texts(cat, CHART, 'v');
    const values = texts(val, CHART, 'v').map(text => Number(text));
    const total = values.reduce((sum, value) => sum + value, 0);
    lines.push(`series ${name}: ${categories.map((c, k) => `${c}=${values[k]}`).join(', ')} (total ${total})`);
  }

  // The document part, re-serialized: xmldom keeps the XML as it was read.
  const documentXml = await zip.file('word/document.xml')!.async('string');
  const document = new DOMParser().parseFromString(documentXml, 'application/xml');
  const again = new XMLSerializer().serializeToString(document);
  lines.push(`document.xml round trip: ${again === documentXml ? 'identical' : 'changed'}`);

  // Write the package again and read it back.
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const reread = await JSZip.loadAsync(bytes);
  let count = 0;
  reread.forEach(() => {
    count += 1;
  });
  lines.push(`rewritten: ${bytes.length} bytes, ${count} entries`);
  return lines.join('\n');
}
