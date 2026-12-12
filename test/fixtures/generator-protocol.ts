// The full iteration protocol of generators: values sent by next(value), return values,
// throw() and return() with their finally behaviour (event-order traces).

class Log {
  lines: string[] = [];
  add(line: string): void {
    this.lines.push(line);
  }
}

function* accumulate(log: Log): Generator<number, string, number> {
  let total = 0;
  try {
    for (;;) {
      const sent = yield total;
      log.add('sent ' + sent);
      if (sent < 0) return 'stopped at ' + total;
      total += sent;
    }
  } finally {
    log.add('finally ' + total);
  }
}

export function sentValues(): string {
  const log = new Log();
  const it = accumulate(log);
  const first = it.next();
  log.add(first.done ? 'done' : 'first ' + first.value);
  for (const value of [3, 4, -1]) {
    const step = it.next(value);
    if (step.done) log.add('done ' + step.value);
    else log.add('value ' + step.value);
  }
  return log.lines.join('|');
}

function* counted(log: Log, n: number): Generator<number, number> {
  let i = 0;
  try {
    for (; i < n; i++) {
      try {
        yield i;
      } catch (e) {
        log.add('caught ' + (e as Error).message + ' at ' + i);
        yield -i;
      }
    }
    return i * 10;
  } finally {
    log.add('cleanup ' + i);
  }
}

export function returnValues(): string {
  const log = new Log();
  const it = counted(log, 2);
  for (;;) {
    const step = it.next();
    if (step.done) {
      log.add('returned ' + step.value);
      break;
    }
    log.add('yielded ' + step.value);
  }
  const again = it.next();
  log.add('again ' + again.done);
  return log.lines.join('|');
}

export function throwIn(): string {
  const log = new Log();
  const it = counted(log, 5);
  log.add('a ' + it.next().value);
  log.add('b ' + it.next().value);
  const thrown = it.throw(new Error('boom'));
  log.add('after throw ' + thrown.value + ' ' + thrown.done);
  log.add('c ' + it.next().value);
  try {
    // Not caught at this yield (the catch clause's yield is outside the try block).
    it.throw(new Error('again'));
  } catch (e) {
    log.add('escaped ' + (e as Error).message);
  }
  const done = it.next();
  log.add('done ' + done.done);
  return log.lines.join('|');
}

export function throwBeforeStart(): string {
  const log = new Log();
  const it = counted(log, 3);
  try {
    it.throw(new Error('early'));
  } catch (e) {
    log.add('early ' + (e as Error).message);
  }
  log.add('next done ' + it.next().done);
  return log.lines.join('|');
}

export function explicitReturn(): string {
  const log = new Log();
  const it = counted(log, 5);
  log.add('a ' + it.next().value);
  const ret = it.return(42);
  log.add('return ' + ret.value + ' ' + ret.done);
  const after = it.return(7);
  log.add('after ' + after.value + ' ' + after.done);
  const fresh = counted(log, 5);
  const early = fresh.return(9);
  log.add('fresh ' + early.value + ' ' + early.done + ' ' + fresh.next().done);
  return log.lines.join('|');
}

function* stubborn(log: Log): Generator<string, string> {
  try {
    yield 'a';
    yield 'b';
  } finally {
    log.add('finally yields');
    yield 'from finally';
    log.add('finally resumed');
  }
  return 'end';
}

export function returnIntoFinally(): string {
  const log = new Log();
  const it = stubborn(log);
  log.add(String(it.next().value));
  const ret = it.return('forced');
  log.add('return gave ' + ret.value + ' ' + ret.done);
  const next = it.next();
  log.add('next gave ' + next.value + ' ' + next.done);
  return log.lines.join('|');
}

function* overriding(): Generator<number, number> {
  try {
    yield 1;
  } finally {
    // eslint-disable-next-line no-unsafe-finally
    return 99;
  }
}

export function finallyOverrides(): string {
  const it = overriding();
  it.next();
  const ret = it.return(5);
  return ret.value + ' ' + ret.done;
}

function* inner(log: Log): Generator<number, string, number> {
  try {
    const a = yield 1;
    log.add('inner got ' + a);
    const b = yield 2;
    log.add('inner got ' + b);
    return 'inner result';
  } finally {
    log.add('inner finally');
  }
}

function* outer(log: Log): Generator<number, string, number> {
  const result = yield* inner(log);
  log.add('delegate returned ' + result);
  const c = yield 3;
  log.add('outer got ' + c);
  return 'outer result';
}

function show(step: IteratorResult<number, string>): string {
  return step.done ? 'returned ' + step.value : 'yielded ' + step.value;
}

export function delegation(): string {
  const log = new Log();
  const it = outer(log);
  log.add(show(it.next()));
  log.add(show(it.next(10)));
  log.add(show(it.next(20)));
  log.add(show(it.next(30)));
  const it2 = outer(log);
  it2.next();
  log.add(show(it2.return('cut')));
  const it3 = outer(log);
  it3.next();
  try {
    it3.throw(new Error('into delegate'));
  } catch (e) {
    log.add('thrown ' + (e as Error).message);
  }
  return log.lines.join('|');
}

function* overArray(): Generator<number, number> {
  yield* [1, 2, 3];
  return 4;
}

export function arrayDelegation(): string {
  const parts: string[] = [];
  const it = overArray();
  parts.push(String(it.next().value));
  const ret = it.return(8);
  parts.push(ret.value + ' ' + ret.done);
  const it2 = overArray();
  it2.next();
  try {
    it2.throw(new Error('x'));
  } catch (e) {
    parts.push((e as Error).name + ': ' + (e as Error).message);
  }
  const all: number[] = [];
  const it3 = overArray();
  for (let step = it3.next(); !step.done; step = it3.next()) all.push(step.value);
  parts.push(all.join(','));
  return parts.join('|');
}

function* sameType(): Generator<number, number> {
  yield 1;
  return 2;
}

export function valueOfEither(): string {
  const it = sameType();
  const a = it.next();
  const b = it.next();
  const c = it.next();
  return a.value + ',' + a.done + ',' + b.value + ',' + b.done + ',' + c.done;
}

export function spreadIgnoresReturn(): string {
  return [...sameType()].join(',') + ' ' + Array.from(counted(new Log(), 3)).join(',');
}

function* maybe(): Generator<number | undefined> {
  yield 1;
  yield undefined;
  yield 3;
}

export function optionalValues(): string {
  const it = maybe();
  const parts: string[] = [];
  for (let step = it.next(); !step.done; step = it.next()) parts.push(step.value === undefined ? 'undefined' : String(step.value));
  return parts.join(',');
}

// Generator functions written inside functions: declarations, expressions and immediately called
// ones, owning copies of what they capture (a local they or later code change is shared).

class Picture {
  constructor(readonly name: string) {}
}

function* pagePictures(page: Picture[]): Generator<Picture> {
  yield* page;
}

export function localGenerator(): string {
  const pages: Picture[][] = [[new Picture('a'), new Picture('b')], [new Picture('c')]];
  const extra = new Picture('x');
  const indices = [1, 0];
  function* selectedPictures() {
    for (const index of indices) {
      yield* pagePictures([...pages[index]!]);
      if (index === 0) yield extra;
    }
  }
  const names: string[] = [];
  for (const picture of selectedPictures()) names.push(picture.name);
  return names.join(',');
}

export function generatorExpression(): string {
  const base = 10;
  const counter = function* (n: number): Generator<number> {
    for (let i = 0; i < n; i++) yield base + i;
  };
  return [...counter(3)].join(',') + ' ' + [...counter(2)].join(',');
}

export function immediatelyCalled(): string {
  const words = ['a', 'b'];
  const it = (function* () {
    for (const word of words) yield word.toUpperCase();
    yield 'end';
  })();
  return [...it].join(',');
}

export function sharedCounter(): string {
  let count = 0;
  function* ticks(): Generator<number> {
    while (count < 3) {
      count++;
      yield count;
    }
  }
  const it = ticks();
  const first = it.next();
  count = 1;
  const rest = [...it];
  const head = first.done ? -1 : first.value;
  return head + ' ' + rest.join(',') + ' ' + count;
}

function* voidInner(log: Log, mode: number): Generator<number, void> {
  try { yield 1; }
  finally {
    log.add('inner');
    if (mode === 1) return;
    if (mode === 2) yield 2;
  }
}

function* voidMiddle(log: Log, mode: number): Generator<number, void> {
  yield* voidInner(log, mode);
}

function* valuedOuter(log: Log, mode: number): Generator<number, string | undefined> {
  try {
    yield* voidMiddle(log, mode);
    return 'end';
  } finally { log.add('outer'); }
}

export function delegateVoid(): string {
  const log = new Log();
  for (const mode of [0, 1, 2, 3]) {
    const it = valuedOuter(log, mode);
    it.next();
    const r = mode === 3 ? it.next() : it.return('stop');
    log.add(r.done ? 'done ' + r.value : 'yield ' + r.value);
    if (!r.done) {
      const next = it.next();
      if (next.done) log.add('after ' + next.value);
    }
  }
  const thrown = valuedOuter(log, 0);
  thrown.next();
  try { thrown.throw(new Error('boom')); } catch (e) { log.add((e as Error).message); }
  return log.lines.join('|');
}
