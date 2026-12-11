// Node driver: the same program the Rust host runs.
import { readFileSync } from 'node:fs';
import { analyze } from './text-stats';

const text = readFileSync(process.argv[2]!, 'utf8');
console.log(analyze(text, 10));
