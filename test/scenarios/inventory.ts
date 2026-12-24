interface Product { sku: string; name: string; price: number; qty: number; category?: string }
class OutOfStockError extends Error { constructor(public sku: string, public wanted: number, public have: number) { super(`Out of stock: ${sku} (wanted ${wanted}, have ${have})`); this.name = 'OutOfStockError'; } }
class Inventory {
  private items: Map<string, Product> = new Map();
  add(p: Product): void { const cur = this.items.get(p.sku); if (cur) cur.qty += p.qty; else this.items.set(p.sku, { ...p }); }
  take(sku: string, n = 1): number { const p = this.items.get(sku); if (!p) throw new Error(`Unknown ${sku}`); if (p.qty < n) throw new OutOfStockError(sku, n, p.qty); p.qty -= n; if (p.qty === 0) this.items.delete(sku); return p.price * n; }
  byCategory(): Record<string, Product[]> { return [...this.items.values()].reduce<Record<string, Product[]>>((acc, p) => { (acc[p.category ?? 'misc'] ||= []).push(p); return acc; }, {}); }
  total(): number { let t = 0; for (const { price, qty } of this.items.values()) t += price * qty; return t; }
}
export function main(): string {
  const inv = new Inventory(); const p: Product = { sku: 'A1', name: 'Bolt', price: 0.25, qty: 100, category: 'hw' };
  inv.add(p); inv.add({ sku: 'B2', name: 'Tape', price: 3.5, qty: 4 }); inv.add(p);
  const out = [String(p.qty), inv.total().toFixed(2), String(inv.take('A1', 10))];
  for (const s of ['B2', 'Z9']) try { inv.take(s, 5); } catch (e) { out.push(e instanceof OutOfStockError ? `${e.name} ${e.have}` : String(e)); }
  out.push(JSON.stringify(inv.byCategory())); return out.join('\n');
}
