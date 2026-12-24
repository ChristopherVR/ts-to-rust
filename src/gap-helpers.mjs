// The functions src/gap-arrays.mjs writes into a program whose arrays may have gaps.
//
// An array that may have gaps holds `undefined` in them (`(T | __TsrGap)[]`, with `T` never
// `undefined`). What a dense array of these cannot hold is kept beside it (src/gap-extras.mjs), only
// for arrays that need it: the plain properties a write at an index that is no array index sets
// (`a[-1]`, `a[1.5]`), and which of its `undefined` elements the program stored (by spreading an
// array with gaps, say), which the methods that skip gaps visit. A program that never reads the one
// or never tells the other apart does without it.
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
  __tsrMade: `function __tsrMade<T>(n: number): (T | __TsrGap)[] {
  if (!(Number.isInteger(n) && n >= 0 && n < 4294967296)) throw new RangeError('Invalid array length');
  const made: (T | __TsrGap)[] = [];
  while (made.length < n) made.push(undefined);
  return made;
}`,
  __tsrLength: `function __tsrLength<T>(a: (T | __TsrGap)[], n: number): void {
  if (!(Number.isInteger(n) && n >= 0 && n < 4294967296)) throw new RangeError('Invalid array length');
  while (a.length > n) a.pop();
  while (a.length < n) a.push(undefined);
}`,
};

// The helpers of one element type `T`: `props` keeps plain properties, `marks` tells the
// `undefined` elements the program stored from gaps. Elements of a type no module can name (`infers`)
// have generic helpers.
export function kindHelpers(n, T, { props, marks, infers }) {
  const P = infers ? '<T>' : '';
  const V = `${T} | __TsrGap`;
  const A = `(${V})[]`;
  const helpers = {};
  // (Every key is an index where nothing writes a plain property that something reads.)
  const read = key => props ? `__tsrGet${n}(a, ${key})` : `a[${key}]`;
  helpers[`__tsrWiden${n}`] = `function __tsrWiden${n}${P}(a: readonly (${T})[]): ${A} {
  const made: ${A} = [];
  for (const v of a) made.push(v);
  return made;
}`;
  helpers[`__tsrSet${n}`] = `function __tsrSet${n}${P}(a: ${A}, i: number, v: ${V}): void {
  if (${INDEX}) {
    while (a.length < i) a.push(undefined);
    a[i] = v;${marks ? `
    if (v === undefined) __tsrGapMark(a, i);
    else __tsrGapUnmark(a, i);` : ''}
  }${props ? ` else __tsrGapPut(a, i, v);` : ''}
}`;
  helpers[`__tsrGet${n}`] = `function __tsrGet${n}${P}(a: readonly ${A} | null | undefined, i: number): ${T} | undefined {
  if (a === undefined || a === null) return undefined;
  if (${INDEX}) {
    const v = a[i];
    return v === undefined ? undefined : v;
  }
  ${props ? 'return __tsrGapRead(a, i);' : 'return undefined;'}
}`;
  helpers[`__tsrDelete${n}`] = `function __tsrDelete${n}${P}(a: ${A}, i: number): void {
  if (${INDEX}) {
    if (i < a.length) a[i] = undefined;${marks ? `
    __tsrGapUnmark(a, i);` : ''}
  }${props ? ` else __tsrGapDrop(a, i);` : ''}
}`;
  helpers[`__tsrSort${n}`] = `function __tsrSort${n}${P}(a: ${A}, compare: (x: ${T}, y: ${T}) => number): void {
  const held: (${T})[] = [];
  for (const v of a) if (v !== undefined) held.push(v);
  held.sort(compare);
  const size = a.length;${marks ? `
  const kept = __tsrGapMarks(a);
  for (const i of kept) __tsrGapUnmark(a, i);` : ''}
  while (a.length > 0) a.pop();
  for (const v of held) a.push(v);
  while (a.length < size) a.push(undefined);${marks ? `
  for (let i = 0; i < kept.length; i++) __tsrGapMark(a, held.length + i);` : ''}
}`;
  helpers[`__tsrSortOf${n}`] = `function __tsrSortOf${n}${P}(a: ${A}, compare: (x: ${T}, y: ${T}) => number): ${A} {
  __tsrSort${n}(a, compare);
  return a;
}`;
  helpers[`__tsrSorted${n}`] = `function __tsrSorted${n}${P}(a: readonly ${A}, compare: (x: ${T}, y: ${T}) => number): ${A} {
  const held: (${T})[] = [];
  for (const v of a) if (v !== undefined) held.push(v);
  held.sort(compare);
  const made: ${A} = [];
  for (const v of held) made.push(v);
  while (made.length < a.length) made.push(undefined);${marks ? `
  const kept = __tsrGapMarks(a).length;
  for (let i = 0; i < kept; i++) __tsrGapMark(made, held.length + i);` : ''}
  return made;
}`;
  helpers[`__tsrOptional${n}`] = `function __tsrOptional${n}${P}(v: ${V}): ${T} | undefined {
  return v === undefined ? undefined : v;
}`;
  helpers[`__tsrResize${n}`] = `function __tsrResize${n}${P}(a: ${A}, n: number): void {
  if (!(Number.isInteger(n) && n >= 0 && n < 4294967296)) throw new RangeError('Invalid array length');
  while (a.length > n) ${marks ? `__tsrPop${n}(a)` : 'a.pop()'};
  while (a.length < n) a.push(undefined);
}`;
  // A write used as a value.
  helpers[`__tsrPut${n}`] = `function __tsrPut${n}${P}(a: ${A}, i: number, v: ${T}): ${T} {
  __tsrSet${n}(a, i, v);
  return v;
}`;
  // `a[i]++` used as a value.
  helpers[`__tsrStep${n}`] = `function __tsrStep${n}(a: (number | __TsrGap)[], i: number, by: number): number {
  const v = ${read('i')} ?? NaN;
  __tsrSet${n}(a, i, v + by);
  return v;
}`;
  const isGap = at => marks ? `a[${at}] === undefined && !__tsrGapMarked(a, ${at})` : `a[${at}] === undefined`;
  helpers[`__tsrConcat${n}`] = `function __tsrConcat${n}${P}(a: readonly ${A}, b: readonly ${A}): ${A} {
  const made: ${A} = [];
  for (const v of a) made.push(v);
  for (const v of b) made.push(v);${marks ? `
  for (const i of __tsrGapMarks(a)) __tsrGapMark(made, i);
  for (const i of __tsrGapMarks(b)) __tsrGapMark(made, a.length + i);` : ''}
  return made;
}`;
  helpers[`__tsrHas${n}`] = `function __tsrHas${n}${P}(a: readonly ${A}, i: number): boolean {
  if (${INDEX}) return i < a.length && !(${isGap('i')});
  ${props ? 'return __tsrGapKeys(a).some(key => key === i || Number.isNaN(key) && Number.isNaN(i));' : 'return false;'}
}`;
  helpers[`__tsrKeys${n}`] = `function __tsrKeys${n}${P}(a: readonly ${A}): string[] {
  const made: string[] = [];
  for (let i = 0; i < a.length; i++) if (!(${isGap('i')})) made.push(String(i));${props ? `
  for (const key of __tsrGapKeys(a)) made.push(String(key));` : ''}
  return made;
}`;
  helpers[`__tsrValues${n}`] = `function __tsrValues${n}${P}(a: readonly ${A}): ${marks ? A : `(${T})[]`} {
  const made: ${marks ? A : `(${T})[]`} = [];
  for (const key of __tsrKeys${n}(a)) {
    const v = ${read('Number(key)')};
    ${marks ? `if (v === undefined) __tsrGapMark(made, made.length);
    made.push(v);` : 'if (v !== undefined) made.push(v);'}
  }
  return made;
}`;
  // Its elements, without the gaps and the plain properties.
  helpers[`__tsrDense${n}`] = `function __tsrDense${n}${P}(a: readonly ${A}): ${marks ? A : `(${T})[]`} {
  const made: ${marks ? A : `(${T})[]`} = [];
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    ${marks ? `if (v !== undefined) made.push(v);
    else if (__tsrGapMarked(a, i)) {
      __tsrGapMark(made, made.length);
      made.push(undefined);
    }` : 'if (v !== undefined) made.push(v);'}
  }
  return made;
}`;
  helpers[`__tsrEntries${n}`] = `function __tsrEntries${n}${P}(a: readonly ${A}): [string, ${marks ? `${T} | undefined` : T}][] {
  const made: [string, ${marks ? `${T} | undefined` : T}][] = [];
  for (const key of __tsrKeys${n}(a)) {
    const v = ${read('Number(key)')};
    ${marks ? 'made.push([key, v === undefined ? undefined : v]);' : 'if (v !== undefined) made.push([key, v]);'}
  }
  return made;
}`;
  helpers[`__tsrReversed${n}`] = `function __tsrReversed${n}${P}(a: readonly ${A}): ${A} {
  const made: ${A} = [];
  for (let i = a.length - 1; i >= 0; i--) {${marks ? `
    if (a[i] === undefined) __tsrGapMark(made, made.length);` : ''}
    made.push(a[i]);
  }
  return made;
}`;
  helpers[`__tsrWith${n}`] = `function __tsrWith${n}${P}(a: readonly ${A}, i: number, v: ${T}): ${A} {
  const from = Number.isNaN(i) ? 0 : Math.trunc(i);
  const at = from < 0 ? a.length + from : from;
  if (at < 0 || at >= a.length) throw new RangeError('Invalid index : ' + String(i));
  const made: ${A} = [];
  for (const [j, held] of a.entries()) {${marks ? `
    if (j !== at && held === undefined) __tsrGapMark(made, j);` : ''}
    made.push(j === at ? v : held);
  }
  return made;
}`;
  helpers[`__tsrCopyWithin${n}`] = `function __tsrCopyWithin${n}${P}(a: ${A}, target: number, start: number, end: number): ${A} {
  const size = a.length;
  const place = (at: number): number => {
    const whole = Number.isNaN(at) ? 0 : Math.trunc(at);
    return whole < 0 ? Math.max(size + whole, 0) : Math.min(whole, size);
  };
  const to = place(target);
  const from = place(start);
  const count = Math.min(place(end) - from, size - to);
  const moved: ${A} = [];
  for (let i = 0; i < count; i++) moved.push(a[from + i]);${marks ? `
  const stored: boolean[] = [];
  for (let i = 0; i < count; i++) stored.push(__tsrGapMarked(a, from + i));` : ''}
  for (const [i, v] of moved.entries()) {
    __tsrSet${n}(a, to + i, v);${marks ? `
    if (stored[i]) __tsrGapMark(a, to + i);
    else __tsrGapUnmark(a, to + i);` : ''}
  }
  return a;
}`;
  if (marks) {
    helpers[`__tsrReverse${n}`] = `function __tsrReverse${n}${P}(a: ${A}): ${A} {
  const marks = __tsrGapMarks(a);
  a.reverse();
  for (const i of marks) __tsrGapUnmark(a, i);
  for (const i of marks) __tsrGapMark(a, a.length - 1 - i);
  return a;
}`;
    helpers[`__tsrFill${n}`] = `function __tsrFill${n}${P}(a: ${A}, v: ${T}, start: number, end: number): ${A} {
  const size = a.length;
  const place = (at: number): number => {
    const whole = Number.isNaN(at) ? 0 : Math.trunc(at);
    return whole < 0 ? Math.max(size + whole, 0) : Math.min(whole, size);
  };
  for (let i = place(start); i < place(end); i++) __tsrSet${n}(a, i, v);
  return a;
}`;
    helpers[`__tsrMark${n}`] = `function __tsrMark${n}${P}(a: ${A}): ${A} {
  for (let i = 0; i < a.length; i++) if (a[i] === undefined) __tsrGapMark(a, i);
  return a;
}`;
    helpers[`__tsrStored${n}`] = `function __tsrStored${n}${P}(a: readonly ${A}, i: number): boolean {
  return __tsrGapMarked(a, i);
}`;
    helpers[`__tsrPush${n}`] = `function __tsrPush${n}${P}(a: ${A}, v: ${V}): number {
  if (v === undefined) __tsrGapMark(a, a.length);
  return a.push(v);
}`;
    // Which elements are stored ones, moved as a change moves the elements.
    helpers[`__tsrMoved${n}`] = `function __tsrMoved${n}${P}(a: ${A}, start: number, removed: number, added: number): void {
  const before = __tsrGapMarks(a);
  for (const i of before) __tsrGapUnmark(a, i);
  for (const i of before) {
    if (i < start) __tsrGapMark(a, i);
    else if (i >= start + removed) __tsrGapMark(a, i - removed + added);
  }
}`;
    helpers[`__tsrPop${n}`] = `function __tsrPop${n}${P}(a: ${A}): ${T} | undefined {
  const v = a.pop();
  __tsrGapUnmark(a, a.length);
  return v === undefined ? undefined : v;
}`;
    helpers[`__tsrShift${n}`] = `function __tsrShift${n}${P}(a: ${A}): ${T} | undefined {
  const v = a.shift();
  __tsrMoved${n}(a, 0, 1, 0);
  return v === undefined ? undefined : v;
}`;
    helpers[`__tsrUnshift${n}`] = `function __tsrUnshift${n}${P}(a: ${A}, v: ${T}): number {
  __tsrMoved${n}(a, 0, 0, 1);
  return a.unshift(v);
}`;
    helpers[`__tsrSlice${n}`] = `function __tsrSlice${n}${P}(a: readonly ${A}, start: number, end: number): ${A} {
  const made = a.slice(start, end);
  const from = Number.isNaN(start) ? 0 : start < 0 ? Math.max(0, a.length + Math.trunc(start)) : Math.trunc(start);
  for (const i of __tsrGapMarks(a)) if (i >= from && i - from < made.length) __tsrGapMark(made, i - from);
  return made;
}`;
    helpers[`__tsrSplice${n}`] = `function __tsrSplice${n}${P}(a: ${A}, start: number, count: number, items: readonly (${T})[]): ${A} {
  const size = a.length;
  const from = Number.isNaN(start) ? 0 : start < 0 ? Math.max(0, size + Math.trunc(start)) : Math.min(size, Math.trunc(start));
  const removed = a.splice(start, count, ...__tsrWiden${n}(items));
  for (const i of __tsrGapMarks(a)) if (i >= from && i < from + removed.length) __tsrGapMark(removed, i - from);
  __tsrMoved${n}(a, from, removed.length, items.length);
  return removed;
}`;
  }
  return helpers;
}
