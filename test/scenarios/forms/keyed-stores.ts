interface Parts { pos: { x: number; y: number }; tags: string[]; hp: number; label: string }
class Store { private data: { [K in keyof Parts]: Map<string, Parts[K]> } = { pos: new Map(), tags: new Map(), hp: new Map(), label: new Map() };
  put<K extends keyof Parts>(id: string, k: K, v: Parts[K]): this { this.data[k].set(id, v); return this; }
  take<K extends keyof Parts>(id: string, k: K): Parts[K] | undefined { return this.data[k].get(id); }
  drop<K extends keyof Parts>(id: string, k: K): boolean { return this.data[k].delete(id); }
  count(k: keyof Parts): number { return this.data[k].size; }
  all(): string { const out: string[] = []; for (const k of ['pos', 'tags', 'hp', 'label'] as const) out.push(`${k}=${this.count(k)}`); return out.join(); } }
export function shared(): string { const s = new Store(); const p = { x: 1, y: 2 }; const t = ['a']; s.put('e', 'pos', p).put('e', 'tags', t).put('e', 'hp', 3); p.x = 9; s.take('e', 'pos')!.y++; s.take('e', 'tags')!.push('b'); t.push('c'); const out: string[] = []; out.push(JSON.stringify(p)); out.push(JSON.stringify(t)); const q = s.take('e', 'pos')!; out.push(JSON.stringify(q)); const u = s.take('e', 'tags')!; out.push(JSON.stringify(u)); out.push(String(s.take('e', 'hp')) + String(s.take('z', 'hp'))); out.push(String(q === p) + s.all()); return out.join(); }
export function kinds(): string { const st = new Store(); const s: unknown = st; return String(s instanceof Store) + st.constructor.name + st.drop('q', 'label'); }
