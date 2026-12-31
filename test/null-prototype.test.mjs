// `Object.create(null)` as a tree of objects: names from outside, `__proto__` and `constructor`
// among them, are ordinary keys, and the object inherits nothing.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('trees of objects without a prototype take any name as a key', t => compareStrings(t, `
interface Tree { [name: string]: Tree | Tree[] | string | undefined }
const record = (): Tree => Object.create(null) as Tree;
function build(names: string[]): Tree {
  const top = record();
  for (const name of names) {
    const child = record();
    child['@_id'] = name;
    const existing = Object.hasOwn(top, name) ? top[name] : undefined;
    if (existing === undefined) top[name] = child;
    else if (Array.isArray(existing)) existing.push(child);
    else top[name] = [existing as Tree, child];
  }
  return top;
}
export function main(): string {
  const t = build(['a', '__proto__', 'constructor', 'a', 'a', '2', '1']);
  const missing = record();
  return JSON.stringify(t) + Object.keys(t).join() + (missing['toString'] === undefined) + ('constructor' in missing) + Object.entries(missing).length;
}
`, ['main']));

test('objects without a prototype print, convert and copy as in Node.js', t => compareStrings(t, `
import { inspect } from 'node:util';
interface Tree { [name: string]: Tree | Tree[] | string | number | undefined }
const record = (): Tree => Object.create(null) as Tree;
function attempt(run: () => string): string { try { return run(); } catch (error) { return error instanceof TypeError ? error.name + ': ' + error.message : 'other'; } }
export function main(): string {
  const out: string[] = [];
  const empty = record();
  const full = record();
  full['a'] = 1; full['child'] = record(); full['list'] = [record(), { plain: 'x' }];
  const deep: Tree = { one: { two: { three: record() } } };
  out.push(inspect(empty), inspect(full), inspect(deep), inspect([full, {}] as unknown));
  const copy: Tree = { ...full };
  copy['b'] = 2;
  out.push(inspect(copy), String(copy));
  out.push(attempt(() => String(empty)), attempt(() => '' + String(full)), attempt(() => \`\${String([empty])}\`));
  const loose: any = empty;
  out.push(String(loose.toString), String(loose.constructor), attempt(() => String(loose.constructor.name)), attempt(() => loose.toString()), attempt(() => '' + loose));
  const plain: any = {};
  out.push(typeof plain.toString, plain.constructor.name, plain.toString());
  out.push(String('toString' in empty), String('__proto__' in empty), String('toString' in copy), typeof empty, String(Object.hasOwn(full, 'a')));
  empty['toString'] = 'own';
  out.push(JSON.stringify(empty), attempt(() => String(empty)), String(empty === loose));
  delete empty['toString'];
  out.push(Object.keys(empty).length + inspect(empty));
  return out.join('\\n');
}
`, ['main']));
