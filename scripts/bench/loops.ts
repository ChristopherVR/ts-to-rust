// Ordinary numeric and text loops, complemented by the existing digest and checksum fixtures.
export function byteSum(data: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < data.length; i++) total += data[i]!;
  return total;
}

export function squareSum(data: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i]!;
    total += x * x;
  }
  return total;
}

export function highBytes(data: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i]! >= 128) count++;
  }
  return count;
}

export function differences(data: Uint8Array): number {
  let total = 0;
  for (let i = 1; i < data.length; i++) total += Math.abs(data[i]! - data[i - 1]!);
  return total;
}

export function histogram(data: Uint8Array): number {
  const counts = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) {
    const key = data[i]!;
    counts[key] = counts[key]! + 1;
  }
  let sum = 0;
  for (let i = 0; i < counts.length; i++) sum += counts[i]! * (i + 1);
  return sum;
}

export function hash(data: Uint8Array): number {
  let result = 2166136261;
  for (let i = 0; i < data.length; i++) {
    result = Math.imul(result ^ data[i]!, 16777619);
  }
  return result >>> 0;
}

export function rolling(data: Uint8Array): number {
  let result = 0;
  for (let i = 0; i < data.length; i++) result = ((result << 5) - result + (data[i] ?? 0)) | 0;
  return result;
}

export function lineCount(text: string): number {
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

export function textHash(text: string): number {
  let value = 0;
  for (let i = 0; i < text.length; i++) value = (value * 31 + text.charCodeAt(i)) | 0;
  return value;
}

export function lineStarts(text: string): number {
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('<')) count++;
  }
  return count;
}
