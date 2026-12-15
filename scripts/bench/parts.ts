// Patterns used when loading XML and searching for records in a document package.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const utf16le = new TextDecoder('utf-16le');
const strict = new TextDecoder('utf-8', { fatal: true });

export function asciiXml(data: Uint8Array): string {
  return utf8.decode(data);
}

export function mixedXml(data: Uint8Array): string {
  return utf8.decode(data);
}

export function wideXml(data: Uint8Array): string {
  return utf16le.decode(data);
}

export function entryName(data: Uint8Array): string {
  return strict.decode(data.subarray(0, 128));
}

export function findRecord(data: Uint8Array): number {
  for (let i = data.length - 4; i >= 0; i--) {
    if (data[i] === 80 && data[i + 1] === 75 && data[i + 2] === 5 && data[i + 3] === 6) return i;
  }
  return -1;
}

export function foldAscii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : text.charAt(i);
  }
  return out;
}
