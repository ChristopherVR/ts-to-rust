interface Row { [column: string]: string }
function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c; continue; }
    if (c === '"') quoted = true; else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function toObjects(rows: string[][]): Row[] { const [header, ...body] = rows; if (!header) return []; return body.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? '']))); }
const numeric = (v: string) => /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
function summarize(rows: Row[], by: string, col: string): Record<string, { count: number; total: number; max: number }> {
  const out: Record<string, { count: number; total: number; max: number }> = {};
  for (const r of rows) { const k = r[by] ?? '?'; const n = Number(r[col]); const s = (out[k] ??= { count: 0, total: 0, max: -Infinity }); s.count++; s.total += n; s.max = Math.max(s.max, n); }
  return out;
}
function escape(v: unknown): string { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
export function main(): string {
  const rows = toObjects(parseCsv('region, product,amount\r\nEU,"Widget, large",10.5\r\nUS,"6"" nail",3\nEU,Bolt,7\n'));
  const typed = rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, numeric(v)] as const)));
  const lines = typed.map(r => Object.values(r).map(escape).join(','));
  return [JSON.stringify(typed), JSON.stringify(summarize(rows, 'region', 'amount')), ...lines].join('\n');
}
