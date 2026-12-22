// A constructor returning an object of its class (the singleton pattern): `new` gives that
// object, compared with Node.js.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
const log: string[] = [];
class Single {
  static instance: Single | undefined;
  value = 0;
  tag = 't' + log.push('init');
  constructor(v: number) {
    if (Single.instance) {
      log.push('reuse');
      return Single.instance;
    }
    this.value = v;
    Single.instance = this;
  }
}
class Cached {
  static all: Cached[] = [];
  constructor(readonly key: string) {
    const found = Cached.all.find(item => item.key === key);
    if (found) return found;
    Cached.all.push(this);
    return this;
  }
}

export function singleton(): string {
  const x = new Single(1);
  x.value = 5;
  const y = new Single(2);
  return String(y.value) + (y === x) + log.join();
}
export function cached(): string {
  const a = new Cached('a');
  const b = new Cached('b');
  return String(new Cached('a') === a) + (new Cached('b') === b) + (a === b) + Cached.all.length;
}
`;

test('a constructor may return an object of its class', async t => {
  await compareStrings(t, SOURCE, ['singleton', 'cached']);
});

test('other constructor results still fail', async t => {
  await rejects(t, [
    ['an object of a class that is extended', 'class A { static one: A | undefined; constructor() { if (A.one) return A.one; A.one = this; } }\nclass B extends A {}\nexport function f(): number { new B(); return 1; }', /return in a constructor is unsupported/u],
    ['a literal', 'class A { x = 1; constructor() { return { x: 2 }; } }\nexport function f(): number { return new A().x; }', /return in a constructor is unsupported/u],
  ]);
});
