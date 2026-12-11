// Node driver: the same program the Rust host runs, with the real @xmldom/xmldom package.
import { contentTypes, documentPart, wordPackage } from './package-parts';

console.log(wordPackage('Quarterly report: Q3 & Q4'));
console.log();
console.log('[Content_Types].xml of a workbook');
console.log(contentTypes([
  { name: '/xl/workbook.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' },
  { name: '/xl/worksheets/sheet1.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml' },
]));
console.log();
console.log('word/document.xml with two paragraphs');
console.log(documentPart(2));

if (process.argv.includes('--bench')) {
  // 20,000 paragraphs (180,000 nodes) built and serialized; best of five.
  let fastest = Infinity;
  let xml = '';
  for (let round = 0; round < 5; round++) {
    const start = performance.now();
    xml = documentPart(20000);
    fastest = Math.min(fastest, performance.now() - start);
  }
  console.log(`${xml.length} characters, ending ${xml.slice(-60)}`);
  console.error(`document.xml 20,000 paragraphs ${fastest.toFixed(1).padStart(7)} ms`);
}
