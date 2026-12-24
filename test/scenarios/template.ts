type Data = { [key: string]: string | number | boolean | Data | Data[] | string[] };
function lookup(d: Data, path: string): unknown { return path.split('.').reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), d); }
function render(tpl: string, data: Data): string {
  return tpl.replace(/\{\{#each (\S+)\}\}([\s\S]*?)\{\{\/each\}\}/g, (_, p: string, body: string) => { const list = lookup(data, p); return Array.isArray(list) ? list.map((item, i) => render(body, typeof item === 'object' ? { ...data, ...item, index: i } : { ...data, this: item, index: i })).join('') : ''; })
    .replace(/\{\{#if (\S+)\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g, (_m, p, a, b = '') => lookup(data, p) ? a : b)
    .replace(/\{\{\s*([\w.]+)\s*(?:\|\s*(\w+))?\s*\}\}/g, (_m: string, p: string, f?: string) => { const v = String(lookup(data, p) ?? ''); return f === 'upper' ? v.toUpperCase() : v; });
}
export function main(): string { return render('Hi {{user.name | upper}}!{{#each items}} {{index}}:{{title}}{{/each}}{{#if admin}} [admin]{{else}} [guest]{{/if}} {{#each tags}}#{{this}}{{/each}} {{missing}}', { user: { name: 'ann' }, items: [{ title: 'a' }, { title: 'b' }], admin: false, tags: ['x', 'y'] }); }
