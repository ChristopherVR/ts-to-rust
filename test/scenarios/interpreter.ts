type TokenType = 'num' | 'ident' | 'op' | 'paren' | 'eof' | 'string';
interface Token { type: TokenType; value: string; pos: number }
type Expr =
  | { kind: 'Literal'; value: number | string }
  | { kind: 'Var'; name: string }
  | { kind: 'Binary'; op: string; left: Expr; right: Expr }
  | { kind: 'Call'; callee: string; args: Expr[] }
  | { kind: 'Assign'; name: string; value: Expr };
class SyntaxErr extends Error { constructor(msg: string, public readonly pos: number) { super(`${msg} at ${pos}`); } }
function* lex(src: string): Generator<Token> {
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|"([^"]*)"|([()])|([-+*\/=,<>]))/gy;
  let last = 0;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    const m = re.exec(src);
    if (!m) { if (src.slice(at).trim() === '') break; throw new SyntaxErr('unexpected ' + JSON.stringify(src.slice(at).trim()[0]), at); }
    last = re.lastIndex;
    if (m[1] !== undefined) yield { type: 'num', value: m[1], pos: at };
    else if (m[2] !== undefined) yield { type: 'ident', value: m[2], pos: at };
    else if (m[3] !== undefined) yield { type: 'string', value: m[3], pos: at };
    else if (m[4]) yield { type: 'paren', value: m[4], pos: at };
    else yield { type: 'op', value: m[5]!, pos: at };
  }
  yield { type: 'eof', value: '', pos: last };
}
const PREC: Record<string, number> = { '=': 1, '<': 2, '>': 2, '+': 3, '-': 3, '*': 4, '/': 4 };
class Parser {
  private i = 0; private readonly toks: Token[];
  constructor(src: string) { this.toks = [...lex(src)]; }
  private cur(): Token { return this.toks[this.i]!; }
  private next(): Token { return this.toks[this.i++]!; }
  private expect(v: string): void { if (this.next().value !== v) throw new SyntaxErr(`expected ${v}`, this.toks[this.i - 1]!.pos); }
  parse(min = 0): Expr {
    let left = this.atom();
    for (;;) {
      const op = this.cur(); const p = PREC[op.value];
      if (op.type !== 'op' || p === undefined || p < min) return left;
      this.next();
      if (op.value === '=') {
        if (left.kind !== 'Var') throw new SyntaxErr('bad assignment', op.pos);
        left = { kind: 'Assign', name: left.name, value: this.parse(p) };
      } else left = { kind: 'Binary', op: op.value, left, right: this.parse(p + 1) };
    }
  }
  private atom(): Expr {
    const t = this.next();
    switch (t.type) {
      case 'num': return { kind: 'Literal', value: parseFloat(t.value) };
      case 'string': return { kind: 'Literal', value: t.value };
      case 'ident':
        if (this.cur().value === '(') { this.next(); const args: Expr[] = []; while (this.cur().value !== ')') { args.push(this.parse()); if (this.cur().value === ',') this.next(); } this.expect(')'); return { kind: 'Call', callee: t.value, args }; }
        return { kind: 'Var', name: t.value };
      case 'paren': { const e = this.parse(); this.expect(')'); return e; }
      default: throw new SyntaxErr(`unexpected ${t.type}`, t.pos);
    }
  }
}
type Value = number | string;
class Interp {
  env = new Map<string, Value>();
  fns: Record<string, (...args: Value[]) => Value> = { max: (...a) => Math.max(...a.map(Number)), upper: s => String(s).toUpperCase(), len: s => String(s).length };
  run(e: Expr): Value {
    switch (e.kind) {
      case 'Literal': return e.value;
      case 'Var': { const v = this.env.get(e.name); if (v === undefined) throw new ReferenceError(`${e.name} is not defined`); return v; }
      case 'Assign': { const v = this.run(e.value); this.env.set(e.name, v); return v; }
      case 'Call': { const f = this.fns[e.callee]; if (!f) throw new TypeError(`${e.callee} is not a function`); return f(...e.args.map(a => this.run(a))); }
      case 'Binary': {
        const l = this.run(e.left), r = this.run(e.right);
        if (typeof l === 'string' || typeof r === 'string') { if (e.op === '+') return `${l}${r}`; throw new TypeError(`bad operands for ${e.op}`); }
        switch (e.op) { case '+': return l + r; case '-': return l - r; case '*': return l * r; case '/': return l / r; case '<': return l < r ? 1 : 0; case '>': return l > r ? 1 : 0; default: throw new Error('op'); }
      }
    }
  }
}
export function main(): string {
  const it = new Interp(); const out: string[] = [];
  for (const src of ['x = 1 + 2 * 3', 'y = (x - 1) / 4', 'max(x, y, 10) + len("abc")', 'upper("a" + x)', '1 +', 'z', '"a" * 2', '3 $ 4', 'nope(1)', 'a = b = 5', 'a + b', '1 = 2']) {
    try { out.push(`${src} => ${it.run(new Parser(src).parse())}`); } catch (e) { out.push(`${src} !! ${e instanceof SyntaxErr ? `syntax@${e.pos} ` : ''}${(e as Error).message}`); }
  }
  return out.join('\n');
}
