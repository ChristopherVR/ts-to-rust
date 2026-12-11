type Failure = 'too-big' | 'missing';
type Result =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; bytes: Uint8Array; reason: Failure };
type Shape = { kind: 1; side: number } | { kind: 2; radius: number };

function resize(input: Uint8Array, size: number): Result {
  if (size > 4) return { ok: false, bytes: input, reason: 'too-big' };
  if (size < 0) return { ok: false, bytes: input, reason: 'missing' };
  return { ok: true, bytes: input.slice(0, size) };
}

function area(shape: Shape): number {
  return shape.kind === 1 ? shape.side * shape.side : Math.round(shape.radius * shape.radius * 3);
}

export function discriminants(): string {
  const out: string[] = [];
  for (const size of [2, 9, -1]) {
    const result = resize(new Uint8Array([1, 2, 3]), size);
    out.push(result.ok ? 'ok ' + result.bytes.length : 'fail ' + result.reason + ' ' + result.bytes.length);
    if (!result.ok) out.push(result.reason);
  }
  return out.join(',') + ' ' + area({ kind: 1, side: 3 }) + ' ' + area({ kind: 2, radius: 2 });
}
