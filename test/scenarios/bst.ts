type Comparator<T> = (a: T, b: T) => number;
interface TreeNode<K, V> { key: K; value: V; left?: TreeNode<K, V> | undefined; right?: TreeNode<K, V> | undefined }
class SortedMap<K, V> { private root?: TreeNode<K, V> | undefined; size = 0; constructor(private readonly cmp: Comparator<K>) {}
  set(key: K, value: V): void { const node: TreeNode<K, V> = { key, value }; if (!this.root) { this.root = node; this.size++; return; } let cur = this.root; for (;;) { const c = this.cmp(key, cur.key); if (c === 0) { cur.value = value; return; } if (c < 0) { if (!cur.left) { cur.left = node; break; } cur = cur.left; } else { if (!cur.right) { cur.right = node; break; } cur = cur.right; } } this.size++; }
  get(key: K): V | undefined { let cur = this.root; while (cur) { const c = this.cmp(key, cur.key); if (c === 0) return cur.value; cur = c < 0 ? cur.left : cur.right; } return undefined; }
  *entries(): Generator<[K, V]> { yield* this.walk(this.root); }
  private *walk(node: TreeNode<K, V> | undefined): Generator<[K, V]> { if (!node) return; yield* this.walk(node.left); yield [node.key, node.value]; yield* this.walk(node.right); }
  height(n: TreeNode<K, V> | null = this.root ?? null): number { return n ? 1 + Math.max(this.height(n.left ?? null), this.height(n.right ?? null)) : 0; } }
export function main(): string { const m = new SortedMap<string, number>((a, b) => a < b ? -1 : a > b ? 1 : 0); for (const w of 'the quick brown fox jumps over the lazy dog'.split(' ')) m.set(w, (m.get(w) ?? 0) + 1); return [[...m.entries()].map(([k, v]) => `${k}=${v}`).join(' '), m.size, m.height()].join('\n'); }
