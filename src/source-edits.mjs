import ts from 'typescript';

// Text edits of TypeScript sources, with a map from the edited text back to the original for
// diagnostics (the format of src/js-emit.mjs's `mapPosition`).

// `edits`: { start, end, text, order?, origin?, parts? }, non-overlapping replacements and
// insertions (start === end). Insertions at one position apply in `order`, then in the order
// given. Diagnostics in an edit's text point at `origin` (default `start`); an edit made of
// `parts` ({ text, origin?, verbatim? }) maps each part on its own: a verbatim part is original
// text from `origin` on, so a position in it maps to the same position there.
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
    for (const part of edit.parts ?? [{ text: edit.text }]) {
      if (!part.text) continue;
      map.push({ at: out.length, origin: part.origin ?? edit.origin ?? edit.start, mapped: Boolean(part.verbatim) });
      out += part.text;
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
  return emitParts(node, override).map(part => part.text).join('');
}

// `emitNode` as parts for an edit (see `applyEdits`): the text kept from the source is
// verbatim, and a replaced node's text points at the node.
export function emitParts(node, override) {
  const source = node.getSourceFile();
  const start = node.getStart(source);
  const replaced = override(node);
  if (replaced !== undefined) return [{ text: replaced, origin: start }];
  const text = source.text;
  const parts = [];
  let at = start;
  ts.forEachChild(node, child => {
    const childStart = child.getStart(source);
    const emitted = emitParts(child, override);
    if (emitted.some(part => !part.verbatim) && emitted.map(part => part.text).join('') !== text.slice(childStart, child.end)) {
      parts.push({ text: text.slice(at, childStart), origin: at, verbatim: true }, ...emitted);
      at = child.end;
    }
  });
  parts.push({ text: text.slice(at, node.end), origin: at, verbatim: true });
  return parts.filter(part => part.text);
}
