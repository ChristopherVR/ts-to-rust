class Leaf<T> { constructor(readonly v: T) {} size(): number { return 1; } }
class Node2<T> { constructor(readonly l: Tree<T>, readonly r: Tree<T>) {} size(): number { return this.l.size() + this.r.size(); } }
type Tree<T> = Leaf<T> | Node2<T>;
function count(t: Tree<unknown>): number { return t instanceof Leaf ? 1 : count(t.l) + count(t.r); }
export function a(): string { const t: Tree<number> = new Node2(new Leaf(1), new Node2(new Leaf(2), new Leaf(3))); return String(count(t)) + t.size(); }
