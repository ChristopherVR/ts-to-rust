interface Entry<V> { value: V; expires: number }
class LruCache<K, V> implements Iterable<[K, V]> {
  #map = new Map<K, Entry<V>>(); hits = 0; misses = 0;
  constructor(private readonly capacity: number, private readonly ttl = Infinity, private readonly now: () => number = Date.now, private readonly onEvict?: (key: K, value: V) => void) { if (capacity < 1) throw new RangeError('capacity must be positive'); }
  get size(): number { return this.#map.size; }
  get(key: K): V | undefined { const e = this.#map.get(key); if (!e || e.expires <= this.now()) { this.misses++; if (e) this.#evict(key, e); return undefined; } this.hits++; this.#map.delete(key); this.#map.set(key, e); return e.value; }
  set(key: K, value: V): this { this.#map.delete(key); this.#map.set(key, { value, expires: this.now() + this.ttl }); while (this.#map.size > this.capacity) { const first = this.#map.entries().next().value; if (first) this.#evict(first[0], first[1]); } return this; }
  #evict(k: K, e: Entry<V>): void { this.#map.delete(k); this.onEvict?.(k, e.value); }
  *[Symbol.iterator](): IterableIterator<[K, V]> { for (const [k, e] of this.#map) yield [k, e.value]; }
  getOrCompute(key: K, make: (k: K) => V): V { return this.get(key) ?? (this.set(key, make(key)), this.get(key)!); }
}
export function main(): string {
  let t = 0; const out: string[] = []; const c = new LruCache<string, number>(2, 10, () => t, (k, v) => out.push(`evict ${k}=${v}`));
  c.set('a', 1).set('b', 2); c.get('a'); c.set('c', 3); out.push([...c].map(([k, v]) => k + v).join()); t = 10; out.push(String(c.get('a')), String(c.getOrCompute('d', k => k.charCodeAt(0))), `${c.hits}/${c.misses}/${c.size}`);
  try { new LruCache<string, number>(0); } catch (e) { out.push(String(e)); } return out.join('\n');
}
