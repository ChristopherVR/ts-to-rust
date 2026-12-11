// Node driver: the same program the Rust host runs.
import { adler32, base64, crc32, hex32 } from './checksums';

const SAMPLES = ['', 'a', 'abc', 'Wikipedia', 'The quick brown fox jumps over the lazy dog', 'naïve café ☕'];

function pattern(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = Math.imul(i, 0x9e3779b1) >>> 24;
  return bytes;
}

function line(label: string, bytes: Uint8Array): string {
  const encoded = base64(bytes);
  const shown = encoded.length > 24 ? `${encoded.slice(0, 24)}... (${encoded.length} chars)` : encoded;
  return `${label.padEnd(46)} crc32=${hex32(crc32(bytes))} adler32=${hex32(adler32(bytes))} base64=${shown}`;
}

function best(run: () => number): [number, number] {
  let fastest = Infinity;
  let result = 0;
  for (let round = 0; round < 5; round++) {
    const start = performance.now();
    result = run();
    fastest = Math.min(fastest, performance.now() - start);
  }
  return [result, fastest];
}

for (const sample of SAMPLES) console.log(line(JSON.stringify(sample), new TextEncoder().encode(sample)));
console.log(line('1 MiB pattern', pattern(1 << 20)));

if (process.argv.includes('--bench')) {
  const big = pattern(64 << 20);
  const [crc, crcMs] = best(() => crc32(big));
  const [adler, adlerMs] = best(() => adler32(big));
  const [length, base64Ms] = best(() => base64(big.subarray(0, 16 << 20)).length);
  console.log(`64 MiB: crc32=${hex32(crc)} adler32=${hex32(adler)}; base64 of 16 MiB: ${length} chars`);
  const mbps = (mib: number, ms: number) => `${ms.toFixed(1).padStart(7)} ms  ${((mib / ms) * 1000).toFixed(0).padStart(5)} MiB/s`;
  console.error(`crc32   64 MiB ${mbps(64, crcMs)}`);
  console.error(`adler32 64 MiB ${mbps(64, adlerMs)}`);
  console.error(`base64  16 MiB ${mbps(16, base64Ms)}`);
}
