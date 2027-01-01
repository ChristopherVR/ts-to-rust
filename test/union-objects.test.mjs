// Spreads and object rest of values that are unions of object types, held as objects of their members.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

test('spreads of a recursive union make an object of the member', t => compareStrings(t, `
interface Spec { fill?: string; w: number; children?: Child[] }
interface Pict { src: string; outline?: string }
type Child = { x: number; y: number; id?: { n: string } } & ({ shape: Spec; picture?: never; chart?: never; tb?: string } | { chart: { c: number }; uri: 'a' | 'b'; alt?: string; shape?: never; tb?: never; picture?: never } | { picture: Pict; shape?: never; chart?: never; tb?: never });
function moved(child: Child, box?: { x: number }, fill?: string): Child {
  let next: Child = { ...child };
  if (box) { next = { ...next, x: box.x, y: next.y + 1 }; }
  if (next.shape) {
    let spec: Spec = { ...next.shape };
    if (fill) spec = { ...spec, fill };
    return { ...next, shape: spec } as Child;
  }
  if (next.picture) {
    let picture = { ...next.picture };
    if (fill) picture = { ...picture, outline: fill };
    return { ...next, picture } as Child;
  }
  return next;
}
const show = (c: Child) => \`\${c.x},\${c.y},\${c.id?.n},\${c.shape?.fill},\${c.shape?.w},\${c.picture?.src},\${c.picture?.outline}\`;
export function main(): string {
  const a: Child = { x: 1, y: 2, shape: { w: 3 }, id: { n: 'q' } };
  const b: Child = { x: 3, y: 4, picture: { src: 's' } };
  return [a, b, moved(a), moved(b, { x: 9 }), moved(a, { x: 7 }, 'red'), moved(b, undefined, 'blue')].map(show).join('|');
}
`, ['main']));

test('object rest of a recursive union and of its parts keeps the member and the order of its keys', t => compareStrings(t, `
interface Spec { fill?: string; w: number; text?: string[]; children?: Child[] }
interface Pict { src: string; outline?: string; turn?: { rot?: number; flip?: boolean } }
type Child = { x: number; y: number; id?: { n: string } } & ({ shape: Spec; tbc?: { p: string[] }; picture?: never; chart?: never } | { chart: { c: number }; uri: 'a' | 'b'; alt?: string; shape?: never; tbc?: never; picture?: never } | { picture: Pict; shape?: never; chart?: never; tbc?: never });
function changed(child: Child, c: { fill?: string | null; text?: string[]; turn?: number; line?: string | null }): Child {
  let next: Child = { ...child };
  if (next.shape) {
    let spec: Spec = { ...next.shape };
    if (c.fill !== undefined) { const { fill: _old, ...rest } = spec; spec = c.fill ? { ...rest, fill: c.fill } : rest; }
    if (c.text) {
      const { text: _old, ...rest } = spec;
      spec = c.text.some(Boolean) ? { ...rest, text: c.text } : rest;
      const { tbc: _rich, ...plain } = next;
      next = plain as Child;
    }
    return { ...next, shape: spec } as Child;
  }
  if (next.picture) {
    let picture = { ...next.picture };
    if (c.turn) {
      const { rot: _r, ...rest } = picture.turn ?? {};
      const turn = { ...rest, rot: c.turn };
      const { turn: _old, ...plain } = picture;
      picture = Object.keys(turn).length ? { ...plain, turn } : plain;
    }
    if (c.line !== undefined) { const { outline: _old, ...rest } = picture; picture = c.line ? { ...rest, outline: c.line } : rest; }
    return { ...next, picture } as Child;
  }
  return next;
}
function edit(s: Spec, i: number, c: { fill?: string | null; text?: string[]; turn?: number; line?: string | null }): Spec {
  const children = [...s.children!]; children[i] = changed(children[i]!, c); return { ...s, children };
}
export function main(): string {
  const root: Spec = { w: 1, children: [
    { x: 1, y: 2, tbc: { p: ['r'] }, shape: { w: 3, fill: 'old', text: ['a'] }, id: { n: 'q' } },
    { x: 3, y: 4, picture: { src: 's', outline: 'o', turn: { flip: true } } },
    { chart: { c: 1 }, uri: 'a', x: 0, y: 0 } ] };
  const out: string[] = [];
  const say = (s: Spec) => out.push(JSON.stringify(s));
  say(edit(root, 0, { fill: 'red' })); say(edit(root, 0, { fill: null })); say(edit(root, 0, { text: ['', 'b'] })); say(edit(root, 0, { text: [''] }));
  say(edit(root, 1, { turn: 5 })); say(edit(root, 1, { line: null })); say(edit(root, 1, { line: 'n', turn: 2 })); say(edit(root, 2, { fill: 'x' }));
  const e = edit(root, 2, {}); out.push(String(e.children![0] === root.children![0]), String(e.children![2] === root.children![2]));
  say(root);
  return out.join('\\n');
}
`, ['main']));

test('object rest of a union whose objects change copies the properties of each member', t => compareStrings(t, `
type Block = { type: 'text'; id: string; runs: string[]; note?: string } | { type: 'table'; rows: number[]; id: string; look?: string };
function strip(b: Block): string { const { id, ...rest } = b; b.id += '!'; return JSON.stringify(rest); }
function strip2(b: Block): Block { const { id, ...rest } = b; return { ...rest, id: id + '?' }; }
function tail(b: Block): string { const { type: _t, ...rest } = b; return Object.keys(rest).join() + ('look' in rest) + rest.id; }
export function main(): string {
  const bs: Block[] = [{ type: 'text', id: 'a', runs: ['x'], note: 'n' }, { rows: [1], type: 'table', id: 'b' }, { type: 'table', rows: [], id: 'c', look: 'l' }];
  const out: string[] = [];
  for (const b of bs) { b.id += '.'; if (b.type === 'text') b.runs.push('y'); out.push(tail(b)); const s = strip2(b); out.push(JSON.stringify(s)); if (s.type === 'table' && b.type === 'table') { s.rows.push(9); out.push(String(b.rows.length)); } out.push(strip(b)); }
  out.push(JSON.stringify(bs));
  return out.join('\\n');
}
`, ['main']));

test('object rest asserted to be a member is that object, with the properties it has', t => compareStrings(t, `
type Common = { id: string; at?: { x: number } | undefined };
type Item = Common & ({ shape: { w: number; kids?: Item[] }; text?: string; pic?: never } | { pic: { src: string }; shape?: never; text?: never });
const cut = ({ at, ...rest }: Item): string => { rest.id += at ? at.x : "z"; return JSON.stringify(rest) + Object.keys(rest).join(); };
function plainOf(a: Item): Item { const { text: _t, at: _a, ...rest } = a; return rest as Item; }
function show(i: Item): string {
  const own = 'pic' in i ? 'P' : '-';
  if (i.shape) return own + 'S' + i.shape.w + (i.text ?? '') + String(i.pic) + JSON.stringify(i);
  if (i.pic) return own + 'I' + i.pic.src + JSON.stringify(i);
  return own + '?' + JSON.stringify(i);
}
export function main(): string {
  const s: Item = { id: 's', shape: { w: 1 }, text: 't' }, p: Item = { pic: { src: 'q' }, id: 'pp', at: { x: 0 } }, u: Item = { id: 'u', at: undefined, shape: { w: 2, kids: [s, p] } };
  const out: string[] = [];
  for (const i of [s, p, u]) { out.push(cut(i), show(i), show(plainOf(i)), show(plainOf(plainOf(i)))); i.id += '!'; }
  const q = plainOf(p); q.id = 'changed'; out.push(p.id, String(q.pic === p.pic));
  return out.join('\\n');
}
`, ['main']));

test('a member and a wider object type are one value where either may be given', t => compareStrings(t, `
interface Turn { rotation?: number; flipH?: boolean }
interface Spec extends Turn { w: number; text?: string[]; kids?: Child[] }
interface Pic { src: string; transform?: Turn }
type Child = { x: number } & ({ shape: Spec; picture?: never } | { picture: Pic; shape?: never } | { chart: string; shape?: never; picture?: never });
export function turnOf(child: Child): Turn {
  const source = child.shape ?? child.picture?.transform ?? {};
  return { ...(source.rotation ? { rotation: source.rotation } : {}), ...(source.flipH ? { flipH: true } : {}) };
}
function changed(child: Child, text: string[]): Child {
  let next: Child = { ...child };
  if (next.shape) {
    let spec: Spec = { ...next.shape };
    const { text: _o, ...rest } = spec;
    spec = text.length ? { ...rest, text } : rest;
    return { ...next, shape: spec } as Child;
  }
  return next;
}
export function main(): string {
  const cs: Child[] = [{ x: 1, shape: { w: 1, rotation: 5, text: ['q'] } }, { x: 2, picture: { src: 's', transform: { flipH: true } } }, { x: 3, picture: { src: 't' } }, { x: 4, chart: 'c' }, { x: 5, shape: { w: 0, flipH: true } }];
  return cs.map(c => JSON.stringify(turnOf(c)) + JSON.stringify(changed(c, ['n'])) + JSON.stringify(changed(c, []))).join('\\n');
}
`, ['main']));

test('object rest without properties left, spread with conditional ones', t => compareStrings(t, `
interface Turn { rotation?: number; flipH?: boolean; flipV?: boolean }
interface Spec extends Turn { w: number; text?: string[]; kids?: Child[] }
interface Pic { src: string; transform?: Turn }
type Child = { x: number } & ({ shape: Spec; picture?: never } | { picture: Pic; shape?: never } | { chart: string; shape?: never; picture?: never });
interface Change { transform?: Turn; text?: string[] }
function changed(child: Child, change: Change): Child {
  let next: Child = { ...child };
  const turn = change.transform && {
    ...(change.transform.rotation && ((change.transform.rotation % 360) + 360) % 360 ? { rotation: ((change.transform.rotation % 360) + 360) % 360 } : {}),
    ...(change.transform.flipH ? { flipH: true } : {}),
    ...(change.transform.flipV ? { flipV: true } : {}),
  };
  if (next.shape) {
    let spec: Spec = { ...next.shape };
    if (turn) { const { rotation: _r, flipH: _h, flipV: _v, ...rest } = spec; spec = { ...rest, ...turn }; }
    if (change.text) { const { text: _o, ...rest } = spec; spec = change.text.length ? { ...rest, text: change.text } : rest; }
    return { ...next, shape: spec } as Child;
  }
  if (next.picture) {
    let picture = { ...next.picture };
    if (turn) {
      const { rotation: _r, flipH: _h, flipV: _v, ...rest } = picture.transform ?? {};
      const transform = { ...rest, ...turn };
      const { transform: _old, ...plain } = picture;
      picture = Object.keys(transform).length ? { ...plain, transform } : plain;
    }
    return { ...next, picture } as Child;
  }
  return next;
}
export function main(): string {
  const cs: Child[] = [{ x: 1, shape: { w: 1, rotation: 5, text: ['q'] } }, { x: 2, picture: { src: 's', transform: { flipH: true } } }, { x: 3, picture: { src: 't' } }, { x: 4, chart: 'c' }, { x: 5, shape: { flipV: true, w: 0, flipH: true, kids: [{ x: 9, chart: 'z' }] } }];
  const changes: Change[] = [{}, { transform: {} }, { transform: { flipV: true, rotation: -30 } }, { transform: { flipH: true, rotation: 720 }, text: [] }, { text: ['n'] }];
  return cs.flatMap(c => changes.map(d => JSON.stringify(changed(c, d)))).join('\\n') + JSON.stringify(cs);
}
`, ['main']));

test('properties made from what a member or its optional part holds', t => compareStrings(t, `
interface Turn { rotation?: number; flipH?: boolean; flipV?: boolean }
interface Spec extends Turn { w: number; text?: string[]; kids?: Child[] }
interface Pic { src: string; transform?: Turn }
type Child = { x: number } & ({ shape: Spec; picture?: never } | { picture: Pic; shape?: never } | { chart: string; shape?: never; picture?: never });
interface Change { transform?: Turn; text?: string[] }
export function turnOf(child: Child): Turn {
  const source = child.shape ?? child.picture?.transform ?? {};
  return { ...(source.rotation ? { rotation: source.rotation } : {}), ...(source.flipH ? { flipH: true } : {}) };
}
function changed(child: Child, change: Change): Child {
  let next: Child = { ...child };
  const turn = change.transform && {
    ...(change.transform.rotation && ((change.transform.rotation % 360) + 360) % 360 ? { rotation: ((change.transform.rotation % 360) + 360) % 360 } : {}),
    ...(change.transform.flipH ? { flipH: true } : {}),
    ...(change.transform.flipV ? { flipV: true } : {}),
  };
  if (next.shape) {
    let spec: Spec = { ...next.shape };
    if (turn) { const { rotation: _r, flipH: _h, flipV: _v, ...rest } = spec; spec = { ...rest, ...turn }; }
    if (change.text) { const { text: _o, ...rest } = spec; spec = change.text.length ? { ...rest, text: change.text } : rest; }
    return { ...next, shape: spec } as Child;
  }
  if (next.picture) {
    let picture = { ...next.picture };
    if (turn) {
      const { rotation: _r, flipH: _h, flipV: _v, ...rest } = picture.transform ?? {};
      const transform = { ...rest, ...turn };
      const { transform: _old, ...plain } = picture;
      picture = Object.keys(transform).length ? { ...plain, transform } : plain;
    }
    return { ...next, picture } as Child;
  }
  return next;
}
export function main(): string {
  const cs: Child[] = [{ x: 1, shape: { w: 1, rotation: 5, text: ['q'] } }, { x: 2, picture: { src: 's', transform: { flipH: true } } }, { x: 3, picture: { src: 't' } }, { x: 4, chart: 'c' }, { x: 5, shape: { flipV: true, w: 0, flipH: true, kids: [{ x: 9, chart: 'z' }] } }];
  const changes: Change[] = [{}, { transform: {} }, { transform: { flipV: true, rotation: -30 } }, { transform: { flipH: true, rotation: 720 }, text: [] }, { text: ['n'] }];
  return cs.map(c => JSON.stringify(turnOf(c))).join() + cs.flatMap(c => changes.map(d => JSON.stringify(changed(c, d)))).join('\\n') + JSON.stringify(cs);
}
`, ['main']));

test('members of a drawing changed one property at a time, through conditionals that keep or drop it', t => compareStrings(t, `
interface DrawingTransform { rotation?: number; flipH?: boolean; flipV?: boolean }
type DrawingColor = { kind: 'scheme' | 'rgb'; value: string; transforms: { name: string; value?: number }[] };
type DrawingFill = { kind: 'none' } | { kind: 'solid'; color: DrawingColor } | { kind: 'gradient'; stops: { at: number; color: DrawingColor }[]; angle?: number };
interface DrawingLine { widthEmu?: number; fill?: DrawingFill; dash?: string }
interface DrawingPath { d: string; fill?: boolean }
interface TextBoxContent { paragraphs: Para[]; vertical?: boolean }
interface Para { runs: { text: string }[]; image?: InlineImage; shapes?: ShapeSpec[] }
interface InlineImage { relId: string; partName?: string; altText?: string; transform?: DrawingTransform; outline?: DrawingLine; widthPx: number }
type GroupPicture = Pick<InlineImage, 'relId' | 'partName' | 'transform' | 'outline' | 'altText'> & { fillPaths?: DrawingPath[] };
interface ShapeSpec {
  preset: string; legacyVml?: true; vmlPaths?: DrawingPath[]; groupChildren?: GroupShapeChild[]; lockedCanvas?: true;
  groupExtent?: { xPx: number; yPx: number; widthPx: number; heightPx: number }; adjustments?: Record<string, number>;
  fill?: DrawingFill; fillRef?: { index: number; color?: DrawingColor }; line?: DrawingLine; text?: string[]; rotation?: number; flipH?: boolean; flipV?: boolean;
}
type GroupShapeChild = { xPx: number; yPx: number; widthPx: number; heightPx: number; identity?: { id: string; name: string }; sourceIndex?: number } & (
  | { shape: ShapeSpec; textBoxContent?: TextBoxContent; chart?: never; picture?: never }
  | { chart: { title: string; series: number[] }; graphicUri: 'a' | 'b'; altText?: string; shape?: never; textBoxContent?: never; picture?: never }
  | { picture: GroupPicture; shape?: never; chart?: never; textBoxContent?: never });
/** The size the group is drawn at, in pixels. */
export interface GroupSize {
  widthPx: number;
  heightPx: number;
}

/** A box in the group's drawn pixels, from its top-left corner. */
export interface GroupMemberBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupMemberChange {
  box?: GroupMemberBox;
  /** The member's rotation (degrees clockwise) and flips. */
  transform?: DrawingTransform;
  /** A fill, or null for the shape style's. Shapes only. */
  fill?: DrawingFill | null;
  /** An outline, or null for none set (the style's for a shape, no border for a picture). */
  line?: DrawingLine | null;
  /** New plain text lines; they replace the text read from the file. Shapes only. */
  text?: string[];
}

/**
 * Whether a group's members can be selected one at a time: a group or drawing canvas read from
 * the file, not turned or flipped as a whole, and not a locked canvas.
 */
export function hasEditableMembers(shape: ShapeSpec | undefined): boolean {
  return Boolean(
    shape?.groupChildren?.some((child) => child.sourceIndex !== undefined) &&
    shape.groupExtent &&
    !shape.legacyVml &&
    !shape.lockedCanvas &&
    !shape.rotation &&
    !shape.flipH &&
    !shape.flipV,
  );
}

/** Whether the member at \`index\` can be selected on its own. */
export function isEditableMember(shape: ShapeSpec | undefined, index: number): boolean {
  const child = shape?.groupChildren?.[index];
  return Boolean(child && child.sourceIndex !== undefined && hasEditableMembers(shape));
}

function scale(shape: ShapeSpec, { widthPx, heightPx }: GroupSize) {
  const extent = shape.groupExtent!;
  return { extent, sx: widthPx / extent.widthPx, sy: heightPx / extent.heightPx };
}

/** The member's box in the group's drawn pixels. */
export function groupMemberBox(
  shape: ShapeSpec,
  index: number,
  size: GroupSize,
): GroupMemberBox | undefined {
  const child = shape.groupChildren?.[index];
  if (!child || !shape.groupExtent) return undefined;
  const { extent, sx, sy } = scale(shape, size);
  return {
    x: (child.xPx - extent.xPx) * sx,
    y: (child.yPx - extent.yPx) * sy,
    width: child.widthPx * sx,
    height: child.heightPx * sy,
  };
}

/** The member's rotation and flips. */
export function groupMemberTransform(child: GroupShapeChild): DrawingTransform {
  const source = child.shape ?? child.picture?.transform ?? {};
  return {
    ...(source.rotation ? { rotation: source.rotation } : {}),
    ...(source.flipH ? { flipH: true } : {}),
    ...(source.flipV ? { flipV: true } : {}),
  };
}

/** The topmost editable member under a point in the group's drawn pixels. */
export function groupMemberAt(
  shape: ShapeSpec,
  point: { x: number; y: number },
  size: GroupSize,
): number | undefined {
  const children = shape.groupChildren ?? [];
  for (let index = children.length - 1; index >= 0; index--) {
    if (!isEditableMember(shape, index)) continue;
    const box = groupMemberBox(shape, index, size)!;
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // The point turned back by the member's rotation, so a turned member is hit where it shows.
    const angle = (-(groupMemberTransform(children[index]!).rotation ?? 0) * Math.PI) / 180;
    const dx = point.x - centre.x;
    const dy = point.y - centre.y;
    const x = centre.x + dx * Math.cos(angle) - dy * Math.sin(angle);
    const y = centre.y + dx * Math.sin(angle) + dy * Math.cos(angle);
    if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) return index;
  }
  return undefined;
}

function changedChild(
  shape: ShapeSpec,
  child: GroupShapeChild,
  change: GroupMemberChange,
  size: GroupSize,
): GroupShapeChild {
  let next: GroupShapeChild = { ...child };
  if (change.box) {
    const { extent, sx, sy } = scale(shape, size);
    next = {
      ...next,
      xPx: extent.xPx + change.box.x / sx,
      yPx: extent.yPx + change.box.y / sy,
      widthPx: Math.max(1, change.box.width / sx),
      heightPx: Math.max(1, change.box.height / sy),
    };
  }
  const turn = change.transform && {
    ...(change.transform.rotation && ((change.transform.rotation % 360) + 360) % 360
      ? { rotation: ((change.transform.rotation % 360) + 360) % 360 }
      : {}),
    ...(change.transform.flipH ? { flipH: true } : {}),
    ...(change.transform.flipV ? { flipV: true } : {}),
  };
  if (next.shape) {
    let spec: ShapeSpec = { ...next.shape };
    if (turn) {
      const { rotation: _r, flipH: _h, flipV: _v, ...rest } = spec;
      spec = { ...rest, ...turn };
    }
    if (change.fill !== undefined) {
      const { fill: _old, ...rest } = spec;
      spec = change.fill ? { ...rest, fill: change.fill } : rest;
    }
    if (change.line !== undefined) {
      const { line: _old, ...rest } = spec;
      spec = change.line ? { ...rest, line: change.line } : rest;
    }
    if (change.text) {
      const { text: _old, ...rest } = spec;
      spec = change.text.some(Boolean) ? { ...rest, text: change.text } : rest;
      const { textBoxContent: _rich, ...plain } = next;
      next = plain as GroupShapeChild;
    }
    return { ...next, shape: spec } as GroupShapeChild;
  }
  if (next.picture) {
    let picture = { ...next.picture };
    if (turn) {
      const { rotation: _r, flipH: _h, flipV: _v, ...rest } = picture.transform ?? {};
      const transform = { ...rest, ...turn };
      const { transform: _old, ...plain } = picture;
      picture = Object.keys(transform).length ? { ...plain, transform } : plain;
    }
    if (change.line !== undefined) {
      const { outline: _old, ...rest } = picture;
      picture = change.line ? { ...rest, outline: change.line } : rest;
    }
    return { ...next, picture } as GroupShapeChild;
  }
  return next;
}

/** The group \`shape\`, drawn at \`size\`, with the member at \`index\` changed. */
export function editGroupMember(
  shape: ShapeSpec,
  size: GroupSize,
  index: number,
  change: GroupMemberChange,
): ShapeSpec {
  if (!isEditableMember(shape, index))
    throw new Error('This member of the group cannot be edited on its own.');
  const children = [...shape.groupChildren!];
  children[index] = changedChild(shape, children[index]!, change, size);
  return { ...shape, groupChildren: children };
}

/** The group \`shape\` without the member at \`index\`; undefined when no member would remain. */
export function deleteGroupMember(shape: ShapeSpec, index: number): ShapeSpec | undefined {
  if (!isEditableMember(shape, index))
    throw new Error('This member of the group cannot be edited on its own.');
  const children = shape.groupChildren!.filter((_, at) => at !== index);
  if (!children.some((child) => child.sourceIndex !== undefined)) return undefined;
  return { ...shape, groupChildren: children };
}

export function main(): string {
  const at = { xPx: 1, yPx: 2, widthPx: 30, heightPx: 40 };
  const inner: GroupShapeChild = { ...at, shape: { preset: 'rect', rotation: 90, text: ['a'], fill: { kind: 'none' }, adjustments: { adj: 5 } }, textBoxContent: { paragraphs: [{ runs: [{ text: 'rich' }] }] }, sourceIndex: 0 };
  const group: ShapeSpec = { preset: 'group', groupExtent: { xPx: 0, yPx: 0, widthPx: 200, heightPx: 100 }, groupChildren: [inner,
    { ...at, picture: { relId: 'r1', transform: { flipH: true }, outline: { widthEmu: 3 } }, sourceIndex: 1, xPx: 60 }, { ...at, chart: { title: 't', series: [1, 2] }, graphicUri: 'a' },
    { sourceIndex: 3, ...at, picture: { relId: 'r2' } }] };
  const size = { widthPx: 400, heightPx: 100 };
  const changes: GroupMemberChange[] = [{}, { box: { x: 4, y: 5, width: 0, height: 6 } }, { transform: { rotation: -30, flipV: true } }, { transform: {} }, { fill: null }, { line: null, fill: { kind: 'solid', color: { kind: 'rgb', value: 'f00', transforms: [] } } },
    { line: { dash: 'dot' }, text: ['x', 'y'] }, { text: [''] }, { transform: { flipH: true, rotation: 360 }, line: null }];
  const out: string[] = [];
  for (let i = 0; i < 4; i++) for (const change of changes) out.push(JSON.stringify(changedChild(group, group.groupChildren![i]!, change, size)));
  out.push(JSON.stringify(group), JSON.stringify(groupMemberBox(group, 0, size)), String(groupMemberAt(group, { x: 20, y: 20 }, size)), String(groupMemberAt(group, { x: 399, y: 99 }, size)));
  return out.join('\\n');
}
`, ['main']));

test('reading a property that the member never has from an object that may have it fails', t => rejects(t, [
  ['after the test that rules it out', `
type Item = { id: string } & ({ shape: { w: number; kids?: Item[] }; pic?: never } | { pic: { src: string }; shape?: never });
export function over(a: Item, w: number): Item { return { ...a, shape: { w } } as Item; }
export function show(i: Item): string { i.id += '!'; return i.shape ? String(i.pic) : i.pic.src; }`, /pic is undefined for TypeScript here/u],
]));

// An optional field of an object type in a union with others, tested before it is read.
test('a tested field holding an object of a union matches Node.js', t => compareStrings(t, `
interface Model { body: string[]; note?: string }
interface Options { template?: Model; keep?: boolean }
class Box { n = 1 }
function size(o: Model | Options | Box): number { return o instanceof Box ? o.n : 'body' in o ? o.body.length : o.keep ? 7 : 8; }
function reconcile(a: Model, b: Model): Model { return a === b ? a : { ...b, note: a.body.join() }; }
function fill(model: Model, options: Options = {}): string {
  const source = options.template ? reconcile(model, options.template) : model;
  return JSON.stringify(source) + (source === options.template) + size(source) + size(options);
}
export function main(): string {
  const m: Model = { body: ['a'] };
  return fill(m) + fill(m, { keep: true, template: m }) + fill(m, { template: { body: [] } }) + size(new Box());
}
`, ['main']));
