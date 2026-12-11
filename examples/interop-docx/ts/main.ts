// Node driver: the same program the Rust host runs, with the real jszip and @xmldom/xmldom.
import { summarize } from './docx-summary';

summarize('chart.docx').then(text => console.log(text));
