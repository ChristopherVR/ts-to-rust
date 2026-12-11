import ts from 'typescript';

// Text edits of TypeScript sources, with a map from the edited text back to the original for
// diagnostics (the format of src/js-emit.mjs's `mapPosition`).

// `edits`: { start, end, text, order? }, non-overlapping replacements and insertions
// (start === end). Insertions at one position apply in `order`, then in the order given.
export function applyEdits(text, edits) {
  const sorted = edits.map((edit, index) => ({ order: 0, ...edit, index }))
    .sort((a, b) => a.start - b.start || (a.start === a.end ? 0 : 1) - (b.start === b.end ? 0 : 1)
      || a.order - b.order || a.index - b.index);
  let out = '';
  const map = [];
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at) throw new Error(`overlapping source edits at ${edit.start}`);
    if (edit.start > at) {
      map.push({ at: out.length, origin: at, mapped: true });
      out += text.slice(at, edit.start);
    }
    if (edit.text) {
      map.push({ at: out.length, origin: edit.start, mapped: false });
      out += edit.text;
    }
    at = edit.end;
  }
  if (at < text.length || !map.length) {
    map.push({ at: out.length, origin: at, mapped: true });
    out += text.slice(at);
  }
  return { text: out, map };
}

// Blanks `start..end` of `text`, keeping line breaks so positions after it stay on their line.
export function blank(text, start, end) {
  return { start, end, text: text.slice(start, end).replace(/[^\r\n]/gu, ' ') };
}

// The text of `node` with `override(node)` (a string, or undefined to keep it) applied at every
// node below it.
export function emitNode(node, override) {
  const replaced = override(node);
  if (replaced !== undefined) return replaced;
  const source = node.getSourceFile();
  const text = source.text;
  const start = node.getStart(source);
  let out = '';
  let at = start;
  ts.forEachChild(node, child => {
    const childStart = child.getStart(source);
    const emitted = emitNode(child, override);
    if (emitted !== text.slice(childStart, child.end)) {
      out += text.slice(at, childStart) + emitted;
      at = child.end;
    }
  });
  return out + text.slice(at, node.end);
}

