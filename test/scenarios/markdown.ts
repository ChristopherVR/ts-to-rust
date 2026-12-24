type Block = { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | { type: 'para'; text: string } | { type: 'list'; ordered: boolean; items: string[] } | { type: 'code'; lang: string; lines: string[] };
function parse(md: string): Block[] { const blocks: Block[] = []; const lines = md.split('\n'); let i = 0;
  while (i < lines.length) { const line = lines[i]!; let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { blocks.push({ type: 'heading', level: m[1]!.length as 1, text: m[2]! }); i++; }
    else if (line.startsWith('```')) { const code: string[] = []; i++; while (i < lines.length && !lines[i]!.startsWith('```')) code.push(lines[i++]!); i++; blocks.push({ type: 'code', lang: line.slice(3).trim(), lines: code }); }
    else if (/^(\d+\.|[-*])\s/.test(line)) { const ordered = /^\d/.test(line); const items: string[] = []; while (i < lines.length && /^(\d+\.|[-*])\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^(\d+\.|[-*])\s+/, '')); blocks.push({ type: 'list', ordered, items }); }
    else if (!line.trim()) i++; else { const p: string[] = []; while (i < lines.length && lines[i]!.trim() && !/^#|^```/.test(lines[i]!)) p.push(lines[i++]!.trim()); blocks.push({ type: 'para', text: p.join(' ') }); } }
  return blocks; }
const inline = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
const html = (b: Block): string => { switch (b.type) { case 'heading': return `<h${b.level}>${inline(b.text)}</h${b.level}>`; case 'para': return `<p>${inline(b.text)}</p>`; case 'list': { const t = b.ordered ? 'ol' : 'ul'; return `<${t}>${b.items.map(i => `<li>${inline(i)}</li>`).join('')}</${t}>`; } case 'code': return `<pre${b.lang ? ` class="${b.lang}"` : ''}>${b.lines.join('\n')}</pre>`; } };
export function main(): string { return parse('# Title & co\n\nSome **bold** text\nand `code` [x](http://y.z).\n\n- one\n- two\n\n1. a\n2. b\n\n```ts\nlet x = 1 < 2;\n```\n### End').map(html).join('\n'); }
