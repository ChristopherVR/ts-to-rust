interface Box<T> { value: T; label?: string | undefined; items: T[] }
const mk = <T>(value: T): Box<T> => ({ value, items: [value] });
const all: Box<unknown>[] = [];
function reg(b: Box<unknown>): void { all.push(b); }
export function a(): string { const n = mk(3); const s = mk('q'); reg(n); reg(s); n.value += 4; n.value++; s.value += '!'; n.items.push(n.value); s.label = 'L';
  return n.value * 2 + s.value.toUpperCase() + s.value.length + JSON.stringify(all) + n.items.map(i => i + 1).join() + (all[0] === n) + (n.value > 7 ? 'big' : 'small') + typeof n.value + (s.label ?? 'none') + (n.label ?? 'none'); }
export function b(): string { const o = mk<{ id: number }>({ id: 1 }); reg(o); o.value.id++; o.items[0]!.id++; const { value } = o; value.id += 10; return JSON.stringify(all[all.length - 1]!) + (o.value === o.items[0]) + value.id; }
export function c(): string { const f = mk<boolean>(false); reg(f); return (f.value ? 'y' : 'n') + String(!f.value) + Object.keys(f).join(); }
export function d(): string { const m = mk<number | undefined>(undefined); reg(m); const n = mk<string | null>(null); reg(n); return String(m.value) + String(n.value) + (m.value ?? 5) + (n.value ?? 'e') + JSON.stringify(m) + JSON.stringify(n) + (m.value === undefined) + (n.value === null); }
