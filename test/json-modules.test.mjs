// JSON modules: each import of a JSON file loads its value once, as the default export of a module,
// compared with esbuild's build of the same program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStrings, workspace } from './support/compare.mjs';

const OPTIONS = { resolveJsonModule: true };
const compare = (t, source, names, files) => compareStrings(t, source, names, files, false, OPTIONS);

test('a JSON module is its value', t => compare(t, `
  import data from './data.json' with { type: 'json' };
  import rows from './rows.json';
  import answer from './answer.json';
  import label from './label.json';
  import * as namespace from './data.json';
  export function object(): string {
    return data.name + data.list.length + data.nested.a + data.nested.b.join() + data.n + JSON.stringify(data);
  }
  export function order(): string { return Object.keys(data.order).join() + JSON.stringify(data.order); }
  export function others(): string {
    let total = 0;
    for (const row of rows) total += row.v;
    return [total, answer + 1, answer === 41, label.toUpperCase(), label.length, namespace.default.name].join();
  }
`, ['object', 'order', 'others'], {
  'data.json': JSON.stringify({ name: 'x', list: [1, 2, 3], nested: { a: true, b: [null, 'z'] }, n: -1.5e3 })
    .replace('{', '{"order":{"name":"x","b":2,"10":1,"2":0},'),
  'rows.json': '[{"v":1},{"v":2}]',
  'answer.json': '41',
  'label.json': '\uFEFF"h\\u00e9 \\ud83d\\ude00"',
}));

test('every importer of a JSON module shares one object', t => compare(t, `
  import data from './data.json' with { type: 'json' };
  import { add, view } from './other.js';
  export function shared(): string {
    add();
    data.list.push(10);
    return data.list.join() + view() + data.list.length;
  }
`, ['shared'], {
  'data.json': '{"list":[1]}',
  'other.ts': `import copy from './data.json' with { type: 'json' };
    export function add(): void { copy.list.push(copy.list.length + 1); }
    export function view(): string { return ':' + copy.list.join(); }`,
}));

test('JSON imports that cannot be compiled exactly fail at conversion', async t => {
  const cases = [
    // Node.js gives a JSON module no named exports.
    ['a named import', "import { a } from './d.json';\nexport function f(): number { return a; }", /TS2614|no exported member/u],
    ['a __proto__ key', "import d from './p.json';\nexport function f(): number { return d.a; }", /`__proto__` key is unsupported/u],
    ['another attribute type', "import d from './d.json' with { type: 'text' };\nexport function f(): number { return d.a; }",
      /module attributes are unsupported|TS\d+/u],
    ['import()', "export async function f(): Promise<number> { return (await import('./d.json')).default.a; }",
      /only a static import declaration loads a JSON module/u],
  ];
  for (const [label, source, expected] of cases) {
    await t.test(label, child => {
      const { write, read, compile } = workspace(child);
      const config = JSON.parse(read('tsconfig.json'));
      Object.assign(config.compilerOptions, OPTIONS);
      write('tsconfig.json', JSON.stringify(config));
      write('d.json', '{"a":1}');
      write('p.json', '{"a":1,"__proto__":{}}');
      write('entry.ts', source);
      write('generated.rs', 'previous output');
      const result = compile();
      assert.notEqual(result.status, 0, 'expected a conversion error');
      assert.match(result.stderr, expected);
      assert.equal(read('generated.rs'), 'previous output');
    });
  }
});
