// The program's comments, kept in the generated Rust. Lowering marks what it makes of a statement
// or declaration with the node it comes from (`markSource`); once the program is converted,
// `attachComments` finds each comment's place among them. Nothing reads the marks in between, so
// a comment never changes what a program converts to.
import ts from 'typescript';

const SOURCE = Symbol('source');
// Comments that speak to a JavaScript tool.
const DIRECTIVE = /^(?:eslint|@ts-|prettier-|biome-|istanbul |c8 |v8 |jshint|jslint|tslint|#?(?:end)?region\b|[#@] ?source(?:Mapping)?URL|webpack|@vite-|@__|#__|\/ *<)/u;

// Marks `ir` (a statement, or an item, record, class or field of the module) as made of `node`.
export function markSource(ir, node) {
  if (!ir || !node) return;
  // (Spreading an object copies the mark with it.)
  ir[SOURCE] = ir[SOURCE]?.includes(node) ? ir[SOURCE] : [node, ...ir[SOURCE] ?? []];
}

// `ir`, marked as what `object` is marked as.
export function sameSource(ir, object) {
  if (object?.[SOURCE]) ir[SOURCE] = object[SOURCE];
  return ir;
}

// The statement or declaration a comment for `node` stands before.
function anchorOf(node) {
  let anchor = node;
  while (anchor.parent && !ts.isStatement(anchor) && !ts.isClassElement(anchor) && !ts.isTypeElement(anchor)
    && !ts.isParameter(anchor) && !ts.isEnumMember(anchor)) anchor = anchor.parent;
  return ts.isSourceFile(anchor) || anchor.pos < 0 ? undefined : anchor;
}

// The comments of a file, in order: every `//` and `/*` outside its literals.
function commentsIn(file) {
  const { text } = file;
  const literals = [];
  const visit = node => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)
        || ts.isRegularExpressionLiteral(node) || ts.isJsxText(node)) {
      if (node.pos >= 0) literals.push([node.getStart(file), node.end]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  literals.sort((a, b) => a[0] - b[0]);
  const comments = [];
  const slash = /\/[/*]/gu;
  let next = 0;
  for (let match; (match = slash.exec(text));) {
    const start = match.index;
    while (next < literals.length && literals[next][1] <= start) next++;
    if (next < literals.length && literals[next][0] <= start) {
      slash.lastIndex = literals[next][1];
      continue;
    }
    const block = text[start + 1] === '*';
    const close = block ? text.indexOf('*/', start + 2) : text.slice(start).search(/[\r\n\u2028\u2029]/u);
    const end = close < 0 ? text.length : block ? close + 2 : start + close;
    slash.lastIndex = end;
    comments.push({ start, end, doc: block && text[start + 2] === '*' && end - start > 4 });
  }
  return comments;
}

// The lines of a comment without its marks.
function linesOf(text) {
  if (text.startsWith('//')) return [text.slice(2).replace(/^ /u, '').trimEnd()];
  const lines = text.replace(/^\/\*[*!]?/u, '').replace(/\*+\/$/u, '').split(/\r\n?|[\n\u2028\u2029]/u);
  const starred = lines.slice(1).every(line => /^\s*(?:\*|$)/u.test(line));
  const bare = lines.map((line, index) => starred && index ? line.replace(/^\s*\* ?/u, '') : line);
  const indents = starred ? [] : bare.slice(1).filter(line => line.trim()).map(line => /^\s*/u.exec(line)[0].length);
  const indent = indents.length ? Math.min(...indents) : 0;
  const result = bare.map((line, index) => (index ? line.slice(indent) : line.trimStart()).trimEnd());
  while (result.length && !result[0]) result.shift();
  while (result.length && !result.at(-1)) result.pop();
  return result;
}

// Where the comments of `file` go: a map from each of `anchors` (nodes of the file) to them.
function placed(file, anchors) {
  const { text } = file;
  const found = new Map();
  const sorted = [...anchors].map(node => ({ node, start: node.getStart(file), end: node.end }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const blank = (from, to) => !text.slice(from, to).trim();
  const comments = commentsIn(file);
  const top = opening(file, comments);
  comments.forEach((comment, index) => {
    const body = text.slice(comment.start, comment.end);
    const lines = linesOf(body);
    if (!lines.length || DIRECTIVE.test(lines[0].trim())) return;
    if (index < top) {
      found.set(file, [...found.get(file) ?? [], { lines, doc: false }]);
      return;
    }
    // Text from the comment to the code after it, past any other comments.
    let after = comment.end;
    for (let next = index + 1; next < comments.length && blank(after, comments[next].start); next++) after = comments[next].end;
    const before = sorted.filter(({ start, end }) => end <= comment.start && start < comment.start).reduce((best, item) =>
      !best || item.end > best.end || item.end === best.end && item.start < best.start ? item : best, undefined);
    const trailing = before && /^[\t ,;]*$/u.test(text.slice(before.end, comment.start)) && before;
    const leading = !trailing && sorted.find(({ start }) => start >= after);
    const around = sorted.findLast(({ start, end }) => start <= comment.start && comment.end <= end);
    // At the end of a block, a comment stays in it: with the statement before.
    let from = comment.start;
    for (let previous = index - 1; previous >= 0 && blank(comments[previous].end, from); previous--) from = comments[previous].start;
    const last = before && text.slice(after).trimStart().startsWith('}') && blank(before.end, from) && before;
    const owner = trailing || (leading && blank(after, leading.start) ? leading : last || around);
    if (!owner) return;
    const list = found.get(owner.node) ?? [];
    if (!list.length) found.set(owner.node, list);
    list.push({ lines, doc: comment.doc && owner === leading });
  });
  return found;
}

// How many of the comments opening `file` are about the file: those before a blank line or an import.
function opening(file, comments) {
  const { text } = file;
  const from = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0;
  let count = 0;
  for (const [index, comment] of comments.entries()) {
    if (text.slice(index ? comments[index - 1].end : from, comment.start).trim()) break;
    const rest = text.slice(comment.end);
    if (/^[\t ]*\r?\n[\t ]*\r?\n/u.test(rest) || /^\s*(?:import\b|$)/u.test(rest)) count = index + 1;
  }
  return count;
}

// Adds its comments to a finished module: `{ kind: 'comment', lines, of }` around a statement, and
// `docs` for its items, records, classes and their fields.
// `entry` is the module the Rust one is named after: a comment that opens it opens that.
export function attachComments(ir, entry) {
  const files = new Map([[entry, new Set()]]);
  const note = object => {
    for (const node of object[SOURCE] ?? []) {
      const anchor = anchorOf(node);
      if (!anchor) continue;
      const file = anchor.getSourceFile();
      if (!file?.text) continue;
      if (!files.has(file)) files.set(file, new Set());
      files.get(file).add(anchor);
    }
  };
  const statements = [];
  const seen = new Set();
  const visit = value => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (item?.[SOURCE]) {
          note(item);
          statements.push([value, index]);
        }
        visit(item);
      });
    } else for (const key of Object.keys(value)) visit(value[key]);
  };
  const named = [...ir.items, ...ir.records, ...ir.classes];
  for (const item of named) {
    note(item);
    for (const field of item.fields ?? []) note(field);
  }
  for (const item of ir.items) {
    visit(item.body);
    visit(item.value);
  }
  const places = new Map([...files].map(([file, anchors]) => [file, placed(file, anchors)]));
  const of = object => [...new Set((object[SOURCE] ?? []).map(anchorOf).filter(Boolean))]
    .flatMap(anchor => places.get(anchor.getSourceFile())?.get(anchor) ?? []);
  for (const [list, index] of statements) {
    const lines = of(list[index]).flatMap(comment => comment.lines);
    if (lines.length) list[index] = { kind: 'comment', lines, of: list[index] };
  }
  const docs = [];
  const header = places.get(entry).get(entry);
  if (header) docs.push({ name: '', notes: header.flatMap(comment => comment.lines), lines: [] });
  const add = (object, name, field) => {
    const comments = of(object);
    // The last `/** */` documents the declaration; other comments before it stand as they are.
    const last = comments.findLastIndex(comment => comment.doc);
    const notes = comments.filter((_, index) => index !== last).flatMap(comment => comment.lines);
    if (comments.length) docs.push({ name, ...field === undefined ? {} : { field }, notes, lines: last < 0 ? [] : comments[last].lines });
  };
  for (const item of named) {
    add(item, item.name);
    for (const field of item.fields ?? []) add(field, item.name, field.name);
  }
  if (docs.length) ir.docs = docs;
}
