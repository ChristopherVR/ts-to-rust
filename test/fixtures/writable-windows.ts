function wbits(out: Uint8Array, pos: number, value: number): void {
  out[pos] = value;
  out[pos + 1] = value >> 8;
}
function fill(out: Uint8Array, value: number): number {
  out.fill(value, 1);
  return out.length;
}
// fflate's deflate: a window of the output past a header and before a trailer.
function deflateLike(size: number, pre: number, post: number): Uint8Array {
  const o = new Uint8Array(pre + size + post);
  const w = o.subarray(pre, o.length - post);
  w[0] = 7;
  wbits(w, 1, 0x1234);
  w[w.length - 1]!++;
  const n = w.length;
  o[0] = n;
  return o.slice(0, pre + n + post);
}
function negative(): Uint8Array {
  const o = Uint8Array.of(1, 2, 3, 4, 5, 6);
  const w = o.subarray(-4, -1);
  const length = fill(w, 9);
  w[length] = 77;
  return o;
}
function perRow(rows: number): Uint8Array {
  const o = new Uint8Array(rows * 3);
  for (let row = 0; row < rows; row++) {
    const w = o.subarray(row * 3, row * 3 + 3);
    w.set([row, row + 1], 1);
    if (row % 2) w[0] = 100;
  }
  return o;
}
function clamped(): Uint8Array {
  const o = new Uint8Array(4);
  const w = o.subarray(2, 99);
  w[0] = 1;
  w[1] = 2;
  w[5] = 3;
  return o;
}
export function main(): string {
  return [deflateLike(5, 2, 1), negative(), perRow(3), clamped()].map(bytes => Array.from(bytes).join(',')).join(' | ');
}
