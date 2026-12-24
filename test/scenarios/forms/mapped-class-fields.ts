interface S { a: number; b: string }
class Store<T extends object> {
  private vals: { [K in keyof T]?: T[K] } = {};
  private seen: { [K in keyof T]?: { v: T[K] } } = {};
  set<K extends keyof T>(k: K, v: T[K]): void { const all = this.vals; all[k] = v; this.seen[k] = { v }; }
  alias(): { [K in keyof T]?: T[K] } { return this.vals; }
  get<K extends keyof T>(k: K): T[K] | undefined { return this.vals[k]; }
  dump(): string { return JSON.stringify(this.vals) + JSON.stringify(this.seen); }
}
export function a(): string { const s = new Store<S>(); const held = s.alias(); s.set('a', 1); s.set('b', 'x'); held.a = 5; return s.dump() + JSON.stringify(held) + String(s.get('a')) + (held === s.alias()); }
