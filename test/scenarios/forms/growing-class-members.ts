class Tree<T> { constructor(readonly v: T, readonly kids: Tree<T>[] = []) {}
  wrap(): Tree<{ inner: T }> { return new Tree<{ inner: T }>({ inner: this.v }); }
  pair(o: Tree<T>): Tree<[T, T]> { return new Tree<[T, T]>([this.v, o.v]); }
  size(): number { return 1 + this.kids.reduce((n, k) => n + k.size(), 0); } }
export function a(): string { const t = new Tree(1, [new Tree(2)]); return JSON.stringify(t.wrap().wrap().v) + t.size() + JSON.stringify(t.pair(new Tree(5)).pair(new Tree<[number, number]>([7, 8])).v) + t.wrap().size(); }
