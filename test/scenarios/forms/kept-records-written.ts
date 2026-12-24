const kept: unknown[] = []; function f(x: unknown): void { kept.push(x); }
export function a(): string { const user = { id: 1, inner: { n: 2 } }; f(user); user.id = 9; user.inner.n++; const again = user; f(again);
  (kept[0] as { id: number }).id += 1; return user.id + JSON.stringify(kept) + (kept[0] === kept[1]) + (kept[0] === user); }