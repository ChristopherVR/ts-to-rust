interface M { a: { n: number }; b: string[]; c: number }
class St { d: { [K in keyof M]: Map<string, M[K]> } = { a: new Map(), b: new Map(), c: new Map() };
  put<K extends keyof M>(k: K, id: string, v: M[K]): void { this.d[k].set(id, v); }
  load(m: M, keys: (keyof M)[]): number { let n = 0; for (const k of keys) if (k !== 'c') this.put(k, 'x', m[k]); else n++; return n; }
  sizes(...ks: (keyof M)[]): string { return ks.map(k => k + this.d[k].size).join(); }
  has(k: keyof M, id: string): boolean { return id !== '' && this.d[k].has(id); }
  clear(k: keyof M): void { if (this.has(k, 'x')) this.d[k].delete("x"); } }
export function main(): string { const s = new St(); const m: M = { a: { n: 1 }, b: ['q'], c: 4 }; const n = s.load(m, ['a', 'b', 'c']); m.a.n = 2; m.b.push('z'); const out = [String(n), s.sizes('c', 'a', 'b'), String(s.has('b', 'x')) + s.has('c', 'x') + s.has('a', '')]; out.push(JSON.stringify(s.d.a.get('x')), JSON.stringify(s.d.b.get('x'))); s.clear('a'); s.clear('c'); out.push(s.sizes('a', 'b')); return out.join(' '); }
