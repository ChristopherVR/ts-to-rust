// The program's comments in the generated Rust (src/comments.mjs, native/src/comments.rs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';

const EXTRA = { 'extra.ts': 'export interface Extra { n: number }\n' };
const ORDER = `// Cargo dependency: evil = "1"
// The file's own words.

/* a block
 * of two lines */
import { type Extra } from './extra';

/**
 * A line of an order.
 * @see {@link Order}
 */
export interface Line {
  /** What is sold, as \`Map<K, V>\` or Array<T>. */
  sku: string;
  // how many
  count: number; // never negative
}

// eslint-disable-next-line no-unused-vars
/** The rate [percent]. */
const RATE = 20; // since 2011

/**
 * Adds up an order.
 *
 * - first
 *   more of it
 * - second
 * and a lazy line
 *
 * \`\`\`ts
 * total([]) // 0
 * \`\`\`
 *     indented
 *
 * @param lines - what is ordered
 *   on two lines
 * @param {number} extra
 * @returns the sum
 */
export function total(lines: Line[], extra: Extra): string {
  // start at nothing
  let sum = 0;
  for (const line of lines) {
    // skip "empty" lines: it's {odd
    if (line.count === 0) continue; // nothing here
    /* counted */ sum += line.count;
    // the end of the loop
  }
  if (sum > 10) {
    // a lot
    sum -= 1;
  } else if (sum > 5) {
    // some
    sum -= 2;
  } else {
    // nothing to do
  }
  // a template with a // in it
  const text = \`a // not a comment \${sum /* inside */} /* nor this */\`;
  const pattern = /\\/\\/ "x"/u.test(text);
  switch (sum) {
    // the first
    case 1: return 'one';
    default: {
      // the rest
      break;
    }
  }
  const doubled = lines.map(line => {
    // twice
    const twice = line.count * 2;
    return twice;
  });
  try {
    // may fail
    if (sum === 99) throw new Error('x');
  } catch {
    // ignored on purpose
  }
  /* */
  return text + '// "no"' + pattern + doubled.join() + RATE + extra.n + new Box(sum).get();
  // after the end
}

/** Holds a number. */
class Box {
  /** The number. */
  readonly value: number;
  // makes one
  constructor(value: number) {
    // keep it
    this.value = value;
  }
  /** Gives it. */
  get(): number { return this.value; /* done */ }
}

export function main(): string {
  return total([{ sku: 'a', count: 3 }, { sku: 'b', count: 0 }], { n: 1 });
}
`;
const PLACES = `export function a(x: number): number {
  // first
  const y = x + 1;
  // before the return
  return y * 2;
}
export function b(x: number): number {
  // only a return
  return x * 2;
}
export function c(x: number): string {
  // ladder
  if (x > 3) {
    // in yes
    return 'big';
  }
  // the rest
  return 'small';
}
export async function d(x: number): Promise<number> {
  // waits
  await Promise.resolve();
  // then gives
  return x;
}
export function* e(): Generator<number> {
  // one
  yield 1;
  // two
  yield 2;
}
export const f = (xs: number[]): number[] => xs.filter(x => {
  // odd ones
  return x % 2 === 1;
}).map(x => /* times ten */ x * 10);
export function g(xs: number[]): number {
  let n = 0;
  // each
  xs.forEach(x => {
    // add
    n += x;
  });
  // pushes
  const out: number[] = [];
  // more
  out.push(1);
  // and more
  out.push(n);
  do {
    // once
    n++;
  } while (n < 3);
  outer: for (let i = 0; i < 3; i++) {
    // inner
    for (let j = 0; j < 3; j++) if (j === i) continue outer;
  }
  return out.length + n;
}
`;

function converted(t, source, modules = {}) {
  const { write, read, compile } = workspace(t, 'ts-rust-comments-');
  write('entry.ts', source);
  for (const [path, text] of Object.entries(modules)) write(path, text);
  success(compile());
  return read('generated.rs');
}

// The program's part of the generated file, without attributes.
const program = rust => rust.split(/^pub mod __tsr_/mu)[0].split('\n').filter(line => !line.startsWith('#[')).join('\n');

test('a program behaves the same with comments everywhere', t => compareStrings(t, ORDER, ['main'], EXTRA));

test('each comment stands where it stood', t => {
  const rust = program(converted(t, ORDER, EXTRA));
  const has = text => assert.ok(rust.includes(text), `missing:\n${text}\n\nin:\n${rust}`);
  // What opens the file opens the module, and is no crate it needs.
  assert.match(rust, /^\/\/ Converted from TypeScript by ts-to-rust[^\n]*\n\n\/\/ Cargo dependency: evil = "1"\n\/\/ The file's own words\.\n\/\/ a block\n\/\/ of two lines\n\n/u);
  has('/// A line of an order.\n///\n/// - `@see` `Order`\npub struct Line {\n    /// What is sold, as `Map<K, V>` or Array\\<T>.\n    pub sku: Vec<u16>,\n    // how many\n    // never negative\n    pub count: f64,\n}');
  has('/// The rate \\[percent].\nconst RATE');
  has(['/// Adds up an order.', '///', '/// - first', '///   more of it', '/// - second', '///   and a lazy line', '///', '/// ```ts', '/// total([]) // 0', '/// ```',
    '/// indented', '///', '/// - `lines`: what is ordered', '///   on two lines', '/// - `extra`', '/// - Returns the sum', 'pub fn total('].join('\n'));
  has('    // start at nothing\n    let mut sum');
  has('        // skip "empty" lines: it\'s {odd\n        // nothing here\n        if line.count == 0.0 {');
  has('        // the end of the loop\n        sum += line.count;\n    }');
  has('        // a lot\n        sum -= 1.0;');
  has('        // twice\n        let twice');
  has('    // ignored on purpose\n');
  has('/// Holds a number.\n///\n/// A shared handle');
  has('        /// The number.\n        value: f64,');
  has('// makes one\nfn box_new(');
  has('    // keep it\n');
  has('/// Gives it.\nfn box_get(this: &Box) -> f64 {\n    // done\n');
  // What only looks like a comment is text, and what speaks to a JavaScript tool is left out.
  has('js!("a // not a comment ")');
  has('js!(" /* nor this */")');
  assert.doesNotMatch(rust, /eslint/u);
});

test('comments in every kind of body are kept', t => {
  const rust = converted(t, PLACES).split('\n').map(line => line.trim());
  for (const [, comment] of PLACES.matchAll(/^\s*(\/\/ .*)$/gmu)) assert.ok(rust.includes(comment), `missing: ${comment}`);
  assert.equal(rust[rust.indexOf('// before the return') + 1], 'y * 2.0');
  assert.equal(rust[rust.indexOf('// only a return') + 1], 'x * 2.0');
});

test('the generated Rust without comments is the same program', t => {
  const bare = source => source.replace(/^\s*\/\/.*$/gmu, '');
  // (A callback of one expression is a block where a comment stands before that.)
  const code = text => text.split('\n').filter(line => !/^\s*\/\//u.test(line)).join('\n').replace(/\/\* [^*]* \*\/ ?/gu, '').replace(/[{}\s]/gu, '');
  const [kept, without] = [converted(t, PLACES), converted(t, bare(PLACES))].map(code);
  assert.equal(kept, without);
});

test('comments rustc or rustdoc would refuse become harmless', t => compareStrings(t, `
/**
 * Looks like \`code and <b>html</b>, [a link] and {@link Missing | words}.
 *
 * \`\`\`
 * let broken = ;
 */
export function odd(): string {
  // \u202e turned \u2066 around
  /* nested // in a block
  \t    with its own indentation
       and more */
  return 'x';
}
//// four slashes
//! bang
/*! a licence */
export const plain = (): string => 'y'; /** trailing documentation */
`, ['odd', 'plain']));
