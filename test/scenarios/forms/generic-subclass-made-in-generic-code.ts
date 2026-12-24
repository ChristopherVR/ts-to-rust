class Base { k = 1; }
class G<T> extends Base { constructor(readonly v: T) { super(); } }
function make<T>(v: T): G<T> { return new G(v); }
export function f(): string { const g = make(1); return g.k + g.constructor.name + g.v + JSON.stringify(g); }
