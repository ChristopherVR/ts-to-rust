// Node driver: the same program the Rust host runs.
import { readFileSync } from 'node:fs';
import { analyze } from './text-stats';

const text = readFileSync(process.argv[2]!, 'utf8');
console.log(analyze(text, 10));

if (process.argv.includes('--bench')) {
  // The sample repeated to about 4.4 MB; best of ten analyses.
  const big = Array.from({ length: 3000 }, () => text).join('\n');
  let fastest = Infinity;
  let report = '';
  for (let round = 0; round < 10; round++) {
    const start = performance.now();
    report = analyze(big, 10);
    fastest = Math.min(fastest, performance.now() - start);
  }
  console.log(report);
  console.error(`analyze ${(big.length / 1e6).toFixed(1)} MB ${fastest.toFixed(1).padStart(7)} ms`);
}
