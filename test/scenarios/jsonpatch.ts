type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Op = { op: 'add' | 'replace'; path: string; value: Json } | { op: 'remove'; path: string };
const isObj = (v: Json): v is { [k: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
function diff(a: Json, b: Json, path = ''): Op[] {
  if (a === b) return [];
  if (isObj(a) && isObj(b)) { const ops: Op[] = []; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const p = `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`; if (!(k in b)) ops.push({ op: 'remove', path: p }); else if (!(k in a)) ops.push({ op: 'add', path: p, value: b[k]! }); else ops.push(...diff(a[k]!, b[k]!, p)); } return ops; }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.flatMap((v, i) => diff(v, b[i]!, `${path}/${i}`));
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  return [{ op: 'replace', path, value: b }];
}
function apply(doc: Json, op: Op): Json {
  const parts = op.path.split('/').slice(1).map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  const go = (node: Json, i: number): Json => {
    if (i === parts.length) return op.op === 'remove' ? null : op.value;
    const k = parts[i]!;
    if (Array.isArray(node)) return node.map((v, j) => j === Number(k) ? go(v, i + 1) : v);
    if (!isObj(node)) throw new Error('bad path');
    const copy = { ...node }; if (op.op === 'remove' && i === parts.length - 1) { delete copy[k]; return copy; }
    copy[k] = go(node[k] ?? null, i + 1); return copy;
  };
  return go(doc, 0);
}
export function main(): string {
  const a: Json = { name: 'x', tags: ['a', 'b'], nested: { n: 1, gone: true }, 'a/b': 1 }; const b: Json = { name: 'y', tags: ['a', 'c'], nested: { n: 1, more: [1, { z: null }] }, 'a/b': 2 };
  const ops = diff(a, b); const res = ops.reduce(apply, a as Json);
  return JSON.stringify(ops, null, 1) + '\n' + JSON.stringify(res) + diff(res, b).length;
}
