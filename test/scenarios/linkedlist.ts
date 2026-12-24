class ListNode<T> { next: ListNode<T> | null = null; prev: ListNode<T> | null = null; constructor(public value: T) {} }
export class LinkedList<T> implements Iterable<T> { private head: ListNode<T> | null = null; private tail: ListNode<T> | null = null; length = 0;
  static from<U>(xs: Iterable<U>): LinkedList<U> { const l = new LinkedList<U>(); for (const x of xs) l.push(x); return l; }
  push(v: T): this { const n = new ListNode(v); if (this.tail) { this.tail.next = n; n.prev = this.tail; this.tail = n; } else this.head = this.tail = n; this.length++; return this; }
  remove(pred: (v: T) => boolean): number { let c = 0; for (let n = this.head; n; n = n.next) if (pred(n.value)) { if (n.prev) n.prev.next = n.next; else this.head = n.next; if (n.next) n.next.prev = n.prev; else this.tail = n.prev; this.length--; c++; } return c; }
  reverse(): this { let n = this.head; [this.head, this.tail] = [this.tail, this.head]; while (n) { const next = n.next; [n.next, n.prev] = [n.prev, n.next]; n = next; } return this; }
  map<U>(f: (v: T, i: number) => U): LinkedList<U> { const out = new LinkedList<U>(); let i = 0; for (const v of this) out.push(f(v, i++)); return out; }
  *[Symbol.iterator](): Iterator<T> { for (let n = this.head; n; n = n.next) yield n.value; } }
export function main(): string { const l = LinkedList.from([1, 2, 3, 4, 5]); const o = [[...l].join()]; o.push(String(l.remove(x => x % 2 === 1)), [...l].join()); l.push(9).reverse(); o.push([...l].join(), [...l.map((x, i) => `${i}:${x}`)].join(), String(l.length)); const [a, ...rest] = l; o.push(`${a}|${rest}`); return o.join('\n'); }
