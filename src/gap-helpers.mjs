// The functions src/gap-arrays.mjs writes into a program whose arrays may have gaps.
//
// An array that may have gaps holds `undefined` in them (`(T | __TsrGap)[]`, with `T` never
// `undefined`). What a dense array of these cannot hold is kept beside it, in a WeakMap that has an
// entry only for arrays that need one: the plain properties a write at an index that is no array
// index sets (`a[-1]`, `a[1.5]`), and which of its `undefined` elements the program stored (by
// spreading an array with gaps, say), which the methods that skip gaps visit. A program that never
// reads the one or never tells the other apart does without it.
const INDEX = 'Number.isInteger(i) && i >= 0 && i < 4294967295';

// Helpers for any element type (or for numbers).
export const GENERIC = {
  __tsrDefined: `function __tsrDefined<T>(v: T | __TsrGap, what: string): T {
  if (v === undefined) throw new TypeError('Cannot ' + what);
  return v;
}`,
  __tsrMax: `function __tsrMax(a: readonly (number | __TsrGap)[]): number {
  let most = -Infinity;
  for (const v of a) most = Math.max(most, v ?? NaN);
  return most;
}`,
  __tsrMin: `function __tsrMin(a: readonly (number | __TsrGap)[]): number {
  let least = Infinity;
  for (const v of a) least = Math.min(least, v ?? NaN);
  return least;
}`,
  __tsrNumbers: `function __tsrNumbers(a: readonly (number | __TsrGap)[]): number[] {
  const made: number[] = [];
  for (const v of a) made.push(v ?? NaN);
  return made;
}`,
  __tsrWidenG: `function __tsrWidenG<T>(a: readonly T[]): (T | __TsrGap)[] {
  const made: (T | __TsrGap)[] = [];
  for (const v of a) made.push(v);
  return made;
}`,
  __tsrSetG: `function __tsrSetG<T>(a: (T | __TsrGap)[], i: number, v: T): void {
  if (${INDEX}) {
    while (a.length < i) a.push(undefined);
    a[i] = v;
  }
}`,
  __tsrLength: `function __tsrLength<T>(a: (T | __TsrGap)[], n: number): void {
  if (!(Number.isInteger(n) && n >= 0 && n < 4294967296)) throw new RangeError('Invalid array length');
  while (a.length > n) a.pop();
  while (a.length < n) a.push(undefined);
}`,
};

// The helpers of one element type `T`: `props` keeps plain properties, `marks` tells the
// `undefined` elements the program stored from gaps.
export function kindHelpers(n, T, { props, marks }) {
  const V = `${T} | __TsrGap`;
  const A = `(${V})[]`;
  const extras = props || marks;
  const own = `__tsrExtra${n}`;
  const found = `__tsrExtras${n}.get(a)`;
  const helpers = {};
  helpers[`__tsrWiden${n}`] = `function __tsrWiden${n}(a: readonly (${T})[]): ${A} {
  const made: ${A} = [];
  for (const v of a) made.push(v);
  return made;
}`;
  if (extras) {
    helpers[own] = `class __TsrExtra${n} { readonly props = new Map<number, ${V}>(); readonly stored = new Set<number>(); }
const __tsrExtras${n} = new WeakMap<readonly ${A}, __TsrExtra${n}>();
function ${own}(a: readonly ${A}): __TsrExtra${n} {
  const found = ${found};
  if (found !== undefined) return found;
  const made = new __TsrExtra${n}();
  __tsrExtras${n}.set(a, made);
  return made;
}`;
  }
  helpers[`__tsrSet${n}`] = `function __tsrSet${n}(a: ${A}, i: number, v: ${V}): void {
  if (${INDEX}) {
    while (a.length < i) a.push(undefined);
    a[i] = v;${marks ? `
    if (v === undefined) ${own}(a).stored.add(i);
    else ${found}?.stored.delete(i);` : ''}
  }${props ? ` else ${own}(a).props.set(i, v);` : ''}
}`;
  helpers[`__tsrGet${n}`] = `function __tsrGet${n}(a: readonly ${A} | null | undefined, i: number): ${T} | undefined {
  if (a === undefined || a === null) return undefined;
  if (${INDEX}) {
    const v = a[i];
    return v === undefined ? undefined : v;
  }
  ${props ? `const p = ${found}?.props.get(i);
  return p === undefined ? undefined : p;` : 'return undefined;'}
}`;
  helpers[`__tsrDelete${n}`] = `function __tsrDelete${n}(a: ${A}, i: number): void {
  if (${INDEX}) {
    if (i < a.length) a[i] = undefined;${marks ? `
    ${found}?.stored.delete(i);` : ''}
  }${props ? ` else ${found}?.props.delete(i);` : ''}
}`;
  helpers[`__tsrSort${n}`] = `function __tsrSort${n}(a: ${A}, compare: (x: ${T}, y: ${T}) => number): void {
  const held: (${T})[] = [];
  for (const v of a) if (v !== undefined) held.push(v);
  held.sort(compare);
  const size = a.length;${marks ? `
  const stored = ${found}?.stored;
  const kept = stored?.size ?? 0;` : ''}
  while (a.length > 0) a.pop();
  for (const v of held) a.push(v);
  while (a.length < size) a.push(undefined);${marks ? `
  if (stored !== undefined && kept > 0) {
    stored.clear();
    for (let i = 0; i < kept; i++) stored.add(held.length + i);
  }` : ''}
}`;
  helpers[`__tsrSortOf${n}`] = `function __tsrSortOf${n}(a: ${A}, compare: (x: ${T}, y: ${T}) => number): ${A} {
  __tsrSort${n}(a, compare);
  return a;
}`;
  helpers[`__tsrSorted${n}`] = `function __tsrSorted${n}(a: readonly ${A}, compare: (x: ${T}, y: ${T}) => number): ${A} {
  const held: (${T})[] = [];
  for (const v of a) if (v !== undefined) held.push(v);
  held.sort(compare);
  const made: ${A} = [];
  for (const v of held) made.push(v);
  while (made.length < a.length) made.push(undefined);${marks ? `
  const kept = ${found}?.stored.size ?? 0;
  for (let i = 0; i < kept; i++) ${own}(made).stored.add(held.length + i);` : ''}
  return made;
}`;
  helpers[`__tsrOptional${n}`] = `function __tsrOptional${n}(v: ${V}): ${T} | undefined {
  return v === undefined ? undefined : v;
}`;
  helpers[`__tsrResize${n}`] = `function __tsrResize${n}(a: ${A}, n: number): void {
  if (!(Number.isInteger(n) && n >= 0 && n < 4294967296)) throw new RangeError('Invalid array length');
  while (a.length > n) ${marks ? `__tsrPop${n}(a)` : 'a.pop()'};
  while (a.length < n) a.push(undefined);
}`;
  if (marks) {
    helpers[`__tsrMark${n}`] = `function __tsrMark${n}(a: ${A}): ${A} {
  a.forEach((v, i) => { if (v === undefined) ${own}(a).stored.add(i); });
  return a;
}`;
    helpers[`__tsrStored${n}`] = `function __tsrStored${n}(a: readonly ${A}, i: number): boolean {
  return ${found}?.stored.has(i) ?? false;
}`;
    helpers[`__tsrPush${n}`] = `function __tsrPush${n}(a: ${A}, v: ${V}): number {
  if (v === undefined) ${own}(a).stored.add(a.length);
  return a.push(v);
}`;
    // Which elements are stored ones, moved as a change moves the elements.
    helpers[`__tsrMoved${n}`] = `function __tsrMoved${n}(a: ${A}, start: number, removed: number, added: number): void {
  const stored = ${found}?.stored;
  if (stored === undefined || stored.size === 0) return;
  const before: number[] = [];
  for (const i of stored) before.push(i);
  stored.clear();
  for (const i of before) {
    if (i < start) stored.add(i);
    else if (i >= start + removed) stored.add(i - removed + added);
  }
}`;
    helpers[`__tsrPop${n}`] = `function __tsrPop${n}(a: ${A}): ${T} | undefined {
  const v = a.pop();
  ${found}?.stored.delete(a.length);
  return v === undefined ? undefined : v;
}`;
    helpers[`__tsrShift${n}`] = `function __tsrShift${n}(a: ${A}): ${T} | undefined {
  const v = a.shift();
  __tsrMoved${n}(a, 0, 1, 0);
  return v === undefined ? undefined : v;
}`;
    helpers[`__tsrUnshift${n}`] = `function __tsrUnshift${n}(a: ${A}, v: ${T}): number {
  __tsrMoved${n}(a, 0, 0, 1);
  return a.unshift(v);
}`;
    helpers[`__tsrSlice${n}`] = `function __tsrSlice${n}(a: readonly ${A}, start: number, end: number): ${A} {
  const made = a.slice(start, end);
  const stored = ${found}?.stored;
  if (stored !== undefined && stored.size > 0) {
    const from = Number.isNaN(start) ? 0 : start < 0 ? Math.max(0, a.length + Math.trunc(start)) : Math.trunc(start);
    for (const i of stored) if (i >= from && i - from < made.length) ${own}(made).stored.add(i - from);
  }
  return made;
}`;
    helpers[`__tsrSplice${n}`] = `function __tsrSplice${n}(a: ${A}, start: number, count: number, items: readonly (${T})[]): ${A} {
  const size = a.length;
  const from = Number.isNaN(start) ? 0 : start < 0 ? Math.max(0, size + Math.trunc(start)) : Math.min(size, Math.trunc(start));
  const removed = a.splice(start, count, ...__tsrWiden${n}(items));
  const stored = ${found}?.stored;
  if (stored !== undefined && stored.size > 0) {
    for (const i of stored) if (i >= from && i < from + removed.length) ${own}(removed).stored.add(i - from);
    __tsrMoved${n}(a, from, removed.length, items.length);
  }
  return removed;
}`;
  }
  return helpers;
}
