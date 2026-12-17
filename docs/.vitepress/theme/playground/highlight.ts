// A small highlighter for the playground's TypeScript editor and the generated Rust: comments,
// strings, keywords, numbers, and in Rust macros, lifetimes and attributes. It keeps Shiki out
// of the page and is fast enough for the largest output (tens of thousands of lines), which
// it returns line by line so the views can number and fold them.

const TS_KEYWORDS =
  'abstract|any|as|async|await|bigint|boolean|break|case|catch|class|const|constructor|continue|declare|default|delete|do|else|enum|export|extends|false|finally|for|from|function|get|if|implements|import|in|instanceof|interface|keyof|let|namespace|never|new|null|number|object|of|private|protected|public|readonly|return|satisfies|set|static|string|super|switch|symbol|this|throw|true|try|type|typeof|undefined|unknown|var|void|while|yield'

const RUST_KEYWORDS =
  'as|async|await|break|const|continue|crate|dyn|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|true|type|unsafe|use|where|while|macro_rules'

const TS = new RegExp(
  [
    String.raw`(?<comment>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))`,
    String.raw`(?<string>"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|\x60(?:[^\x60\\]|\\[\s\S])*\x60?)`,
    String.raw`(?<number>\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)n?\b)`,
    String.raw`(?<keyword>\b(?:${TS_KEYWORDS})\b)`,
    String.raw`(?<type>\b[A-Z][A-Za-z0-9_]*\b)`,
  ].join('|'),
  'g',
)

const RUST = new RegExp(
  [
    String.raw`(?<comment>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))`,
    String.raw`(?<attribute>#!?\[[^\]\n]*\]?)`,
    String.raw`(?<string>b?r(?<hashes>#*)"[\s\S]*?"\k<hashes>|b?"(?:[^"\\]|\\[\s\S])*"?|b?'(?:[^'\\\n]|\\.[^'\n]*)')`,
    String.raw`(?<lifetime>'[A-Za-z_]\w*)`,
    String.raw`(?<number>\b\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?(?:_?[iuf](?:8|16|32|64|128|size))?\b|\b0x[\da-fA-F_]+(?:_?[iu](?:8|16|32|64|128|size))?\b)`,
    String.raw`(?<macro>\b[a-z_]\w*!)`,
    String.raw`(?<keyword>\b(?:${RUST_KEYWORDS})\b)`,
    String.raw`(?<type>\b[A-Z][A-Za-z0-9_]*\b)`,
  ].join('|'),
  'g',
)

const KINDS = new Set(['comment', 'attribute', 'string', 'lifetime', 'number', 'macro', 'keyword', 'type'])

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The source as HTML lines (one string per line of `source`), with `hl-<kind>` spans. */
function highlightLines(source: string, pattern: RegExp): string[] {
  const lines: string[] = ['']
  const add = (text: string, kind?: string) => {
    const parts = text.split('\n')
    parts.forEach((part, index) => {
      if (index > 0) lines.push('')
      if (part) lines[lines.length - 1] += kind ? `<span class="hl-${kind}">${escapeHtml(part)}</span>` : escapeHtml(part)
    })
  }
  let at = 0
  pattern.lastIndex = 0
  for (const match of source.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > at) add(source.slice(at, start))
    const kind = Object.entries(match.groups ?? {}).find(([name, value]) => value !== undefined && KINDS.has(name))?.[0]
    add(match[0], kind)
    at = start + match[0].length
  }
  add(source.slice(at))
  return lines
}

export const highlightTypeScript = (source: string): string[] => highlightLines(source, TS)
export const highlightRust = (source: string): string[] => highlightLines(source, RUST)
export { escapeHtml }
