// The position of each key of an object made by a literal whose spreads bring keys the types do not
// fix: `{ ...item, ...(test ? { a } : {}), ...patch, b }`. JavaScript puts a key where it is first
// written, so its position is counted from the steps before the first one that wrote it.

const number = value => ({ kind: 'literal', type: 'f64', value: String(value) });
const plus = (left, right) => left.kind === 'literal' ? number(Number(left.value) + right) : { kind: 'binary', op: '+', left, right: number(right) };

/**
 * The steps of one literal, noted while its properties are lowered in order: `key` writes one
 * (`test`: only where it holds), and `spread` copies the keys an object has (`there`: only where it
 * is one). `mark` puts a place in the literal's bindings at which what a step reads can be kept.
 */
export function keySteps(mark) {
  const steps = [];
  return {
    steps,
    key: (key, test) => { steps.push({ key, test }); },
    spread: (source, there) => { steps.push({ source, there, place: mark() }); },
  };
}

/**
 * The rank of a key (below zero: the object lacks it). `keysOf(source)` lists the keys of `group` a
 * source can have, `rankIn(source, key)` reads the position one has there.
 */
export function createStepRanks({ keysOf, rankIn, nameLocal }) {
  const absent = number(-1);
  const moved = new Map();
  // Keeps `value` in a local at `place`, after what is kept there already.
  function keep(place, value) {
    if (value.kind === 'literal') return value;
    let holder = place.holder;
    while (moved.has(holder)) holder = moved.get(holder);
    const name = nameLocal(), then = { ...holder };
    for (const part of Object.keys(holder)) delete holder[part];
    Object.assign(holder, { kind: 'bind', name, value, then });
    moved.set(holder, then);
    return { kind: 'variable', name };
  }
  const zero = number(0);
  const where = (test, yes, no) => test ? { kind: 'conditional', test, yes, no } : yes;
  const isThere = rank => ({ kind: 'binary', op: '>=', left: rank, right: zero });
  // The rank `key` has in the source of a step, kept as it was when the spread ran.
  function sourceRank(step, key) {
    step.ranks ??= new Map();
    if (!step.ranks.has(key)) {
      step.ranks.set(key, keep(step.place, where(step.there, rankIn(step.source, key), absent)));
    }
    return step.ranks.get(key);
  }
  // The highest position before step `index`.
  function start(steps, index) {
    if (index === 0) return zero;
    const step = steps[index - 1];
    if (step.next) return step.next;
    const from = start(steps, index - 1);
    if (step.key !== undefined) return step.next = plus(from, 1);
    const ranks = keysOf(step.source).map(key => sourceRank(step, key));
    if (!ranks.length) return step.next = from;
    const last = { kind: 'extremum', op: 'max', args: [zero, ...ranks] };
    const sum = from.kind === 'literal' ? plus(last, Number(from.value) + 1) : plus({ kind: 'binary', op: '+', left: from, right: last }, 1);
    return step.next = keep(step.place, sum);
  }
  return function rank(steps, key) {
    let result = absent;
    for (let index = steps.length - 1; index >= 0; index--) {
      const step = steps[index];
      if (step.key === key) result = where(step.test, plus(start(steps, index), 1), result);
      else if (step.key === undefined && keysOf(step.source).includes(key)) {
        const from = start(steps, index), own = sourceRank(step, key);
        const position = from.kind === 'literal' ? plus(own, Number(from.value) + 1) : plus({ kind: 'binary', op: '+', left: from, right: own }, 1);
        result = where(isThere(own), position, result);
      }
    }
    return result;
  };
}
