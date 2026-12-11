// Node driver: renders every row on Node's single JavaScript thread.
import { asciiArt, renderRow, type View } from './mandelbrot';

const bench = process.argv.includes('--bench');
const preview: View = { centerX: -0.75, centerY: 0, span: 3, width: 76, height: 26, maxIterations: 60 };
const image: View = bench
  ? { centerX: -0.6, centerY: 0, span: 3.2, width: 1920, height: 1080, maxIterations: 2000 }
  : { centerX: -0.6, centerY: 0, span: 3.2, width: 320, height: 180, maxIterations: 300 };

console.log(asciiArt(preview));

// Best of three runs when benchmarking.
let rows: Uint8Array[] = [];
let elapsed = Infinity;
for (let run = 0; run < (bench ? 3 : 1); run++) {
  const start = performance.now();
  rows = [];
  for (let row = 0; row < image.height; row++) rows.push(renderRow(image, row));
  elapsed = Math.min(elapsed, performance.now() - start);
}

// FNV-1a over every pixel, row by row: equal hashes mean identical images.
let hash = 0x811c9dc5;
for (const pixels of rows) {
  for (const value of pixels) hash = Math.imul(hash ^ value, 0x01000193) >>> 0;
}
console.log(`${image.width}x${image.height}, ${image.maxIterations} iterations: fnv1a=${hash.toString(16).padStart(8, '0')}`);
console.error(`node, 1 thread: ${elapsed.toFixed(0)} ms`);
