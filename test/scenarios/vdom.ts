type Props = Record<string, string | number | boolean | (() => void)>;
interface VNode { tag: string; props: Props; children: Child[]; key?: string | undefined }
type Child = VNode | string;
function h(tag: string, props: (Props & { key?: string }) | null, ...children: (Child | Child[] | false | null | undefined)[]): VNode {
  const { key, ...rest } = props ?? {}; return { tag, props: rest as Props, children: children.flat().filter((c): c is Child => c !== null && c !== undefined && c !== false), key };
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const VOID = new Set(['br', 'img', 'input']);
function render(n: Child): string {
  if (typeof n === 'string') return esc(n);
  const attrs = Object.entries(n.props).filter(([, v]) => typeof v !== 'function' && v !== false).map(([k, v]) => v === true ? ` ${k}` : ` ${k}="${esc(String(v))}"`).join('');
  return VOID.has(n.tag) ? `<${n.tag}${attrs}>` : `<${n.tag}${attrs}>${n.children.map(render).join('')}</${n.tag}>`;
}
type Patch = { type: 'replace'; at: string; node: Child } | { type: 'props'; at: string; set: Props; unset: string[] } | { type: 'insert'; at: string; node: Child } | { type: 'remove'; at: string };
function diff(a: Child | undefined, b: Child | undefined, at = '0'): Patch[] {
  if (a === undefined) return b === undefined ? [] : [{ type: 'insert', at, node: b }];
  if (b === undefined) return [{ type: 'remove', at }];
  if (typeof a === 'string' || typeof b === 'string') return a === b ? [] : [{ type: 'replace', at, node: b }];
  if (a.tag !== b.tag || a.key !== b.key) return [{ type: 'replace', at, node: b }];
  const patches: Patch[] = []; const set: Props = {}; const unset: string[] = [];
  for (const k in b.props) if (a.props[k] !== b.props[k]) set[k] = b.props[k]!;
  for (const k in a.props) if (!(k in b.props)) unset.push(k);
  if (Object.keys(set).length || unset.length) patches.push({ type: 'props', at, set, unset });
  for (let i = 0; i < Math.max(a.children.length, b.children.length); i++) patches.push(...diff(a.children[i], b.children[i], `${at}.${i}`));
  return patches;
}
export function main(): string {
  const view = (items: string[], busy: boolean) => h('ul', { class: 'list', hidden: busy }, items.map(i => h('li', { key: i, title: `"${i}"` }, i)), busy && h('br', null), 'a < b');
  const a = view(['x', 'y'], false), b = view(['x', 'z', 'w'], true);
  return [render(a), render(b), JSON.stringify(diff(a, b))].join('\n');
}
