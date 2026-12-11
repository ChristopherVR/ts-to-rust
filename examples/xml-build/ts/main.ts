// Node driver: the same program the Rust host runs, with the real @xmldom/xmldom package.
import { contentTypes, wordPackage } from './package-parts';

console.log(wordPackage('Quarterly report: Q3 & Q4'));
console.log();
console.log('[Content_Types].xml of a workbook');
console.log(contentTypes([
  { name: '/xl/workbook.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' },
  { name: '/xl/worksheets/sheet1.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml' },
]));
