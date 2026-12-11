function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += (byte < 16 ? '0' : '') + byte.toString(16);
  return out;
}

function encode(values: readonly number[], little: boolean): Uint8Array {
  const out = new Uint8Array(values.length * 12);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) {
    view.setFloat64(i * 12, values[i] ?? 0, little);
    view.setFloat32(i * 12 + 8, values[i] ?? 0, little);
  }
  return out;
}

function decode(bytes: Uint8Array, little: boolean): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let at = 0; at + 12 <= bytes.length; at += 12) {
    out.push(String(view.getFloat64(at, little)) + '/' + String(view.getFloat32(at + 8, little)));
  }
  return out.join(' ');
}

function floatsRun(): string {
  const values = [0, -0, 1.5, -2.75, 0.1, 1e300, -1e-300, 3.4028235677973366e38, 1.401298464324817e-45, 7e-46,
    Infinity, -Infinity, 16777217, 2 ** 53 + 2, Math.PI];
  const big = encode(values, false);
  const little = encode(values, true);
  return hex(big) + '\n' + hex(little) + '\n' + decode(big, false) + '\n' + decode(little, true)
    + '\n' + String(1 / new DataView(big.buffer).getFloat64(12));
}

function nanRun(): string {
  const bytes = new Uint8Array([0x7f, 0xf8, 0, 0, 0, 0, 0, 1, 0xff, 0xc0, 0, 1]);
  const view = new DataView(bytes.buffer);
  return String(view.getFloat64(0)) + ' ' + String(view.getFloat32(8)) + ' ' + String(view.getFloat32(1, true));
}

export function floats(): string {
  try {
    return floatsRun();
  } catch {
    return 'range';
  }
}

export function nanReads(): string {
  try {
    const four = new Uint8Array(4);
    return nanRun() + ' ' + new DataView(four.buffer).getFloat64(0);
  } catch (error) {
    return 'range ' + String(error instanceof RangeError);
  }
}
