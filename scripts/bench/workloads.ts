// Include copying, allocations and lookups used by real converters.
export function byteIteration(data: Uint8Array): number {
  let sum = 0;
  for (const byte of data) sum += byte;
  return sum;
}

export function pixels(data: Uint8Array): number {
  let luma = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    luma += (77 * data[i]! + 150 * data[i + 1]! + 29 * data[i + 2]!) >>> 8;
  }
  return luma;
}

export function partialWords(data: Uint8Array): number {
  const copy = data.slice();
  const view = new DataView(copy.buffer);
  let value = 0;
  for (let i = 0; i + 4 <= copy.length; i += 4) value ^= view.getUint32(i, true);
  return value;
}

export function pipeline(data: Uint8Array): number {
  const numbers: number[] = [];
  for (const x of data) numbers.push(x);
  return numbers.filter(x => x % 2 === 0).map(x => x * x).reduce((sum, x) => sum + x, 0);
}

export function latin1(data: Uint8Array): string {
  let out = '';
  for (const byte of data) out += String.fromCharCode(byte);
  return out;
}

export function trimmedLines(text: string): number {
  let total = 0;
  for (const line of text.split(/\r?\n/)) total += line.trim().length;
  return total;
}

export function words(text: string): number {
  let total = 0;
  for (const match of text.toLowerCase().matchAll(/[a-z]+/g)) total += match[0].length;
  return total;
}

export function tags(text: string): number {
  let count = 0;
  let index = text.indexOf('<w:');
  while (index >= 0) {
    count++;
    index = text.indexOf('<w:', index + 3);
  }
  return count;
}

export function escaped(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function frequencies(text: string): number {
  const counts = new Map<string, number>();
  for (const line of text.split('\n')) counts.set(line, (counts.get(line) ?? 0) + 1);
  let total = 0;
  for (const [key, count] of counts) total += key.length * count;
  return total;
}
