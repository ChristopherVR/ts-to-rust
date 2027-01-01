// Helpers of a package that merge two objects into a new one (src/js-merges.mjs).
import { test } from 'node:test';
import { matchesNode, refuses } from './support/packages.mjs';

const MERGE = `var mrg = function (a, b) { var o = {}; for (var k in a) o[k] = a[k]; for (var k in b) o[k] = b[k]; return o; };`;
const merges = {
  merges: {
    'package.json': JSON.stringify({ name: 'merges', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': `
      export function level(given?: { level?: number; name?: string }): string;
      export function order(): string;
    `,
    'index.js': `
      ${MERGE}
      function level(given) { var all = mrg({ level: 6, name: 'none' }, given || {}); return all.level + ':' + all.name; }
      function order() { var one = { b: 1, a: 2 }; var two = mrg(one, { a: 3, c: 4 }); one.b = 9; return JSON.stringify(two) + JSON.stringify(one); }
      exports.level = level;
      exports.order = order;
    `,
  },
};

test('a merging helper gives each call the type of its objects', t => matchesNode(t, [merges], `
  import { level, order } from 'merges';
  export function given(): string { return level({ level: 2 }); }
  export function missing(): string { return level(); }
  export function named(): string { return level({ name: 'x' }); }
  export function ordered(): string { return order(); }
`, ['--compile-package', 'merges']));

const INSTANCES = {
  instances: {
    'package.json': JSON.stringify({ name: 'instances', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function keys(): string;',
    'index.js': `
      ${MERGE}
      function Box(size) { this.size = size; } Box.prototype.area = function () { return this.size * this.size; };
      function keys() { var made = mrg(new Box(3), { extra: 1 }); return Object.keys(made).join(); }
      exports.keys = keys;
    `,
  },
};

// (The loop copies `area` too, which a spread would not.)
test('a merge of an object with a prototype is refused', t => refuses(t, [INSTANCES], ['--compile-package', 'instances'], [
  [`import { keys } from 'instances';\nexport function all(): string { return keys(); }\n`, /index\.js:4:\d+: cannot infer the type of variable made/u],
]));
