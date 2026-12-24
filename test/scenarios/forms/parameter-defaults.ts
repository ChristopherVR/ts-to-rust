interface N { v: number; next?: N | undefined }
class L { root?: N | undefined; add(v: number) { this.root = { v, next: this.root }; return this; }
  len(n = this.root): number { let c = 0; while (n) { c++; n = n.next; } return c; }
  *it(n = this.root): Generator<number> { let c = n; while (c) { yield c.v; c = c.next; } } }
let base: string | undefined; if ([1].length > 5) base = "x";
function g(s = base): string { return s ?? 'none'; }
export function main(): string { const l = new L().add(1).add(2).add(3); return l.len() + [...l.it()].join() + new L().len() + [...new L().it()].length + g() + g('q'); }
