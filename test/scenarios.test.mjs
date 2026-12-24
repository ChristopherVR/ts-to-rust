// Programs written the way applications are: a store with middleware, a router, a cron parser, a
// template engine, ... Each of `test/scenarios/*.ts` runs as it does in Node.js, or is one of
// `REFUSED`, which names what conversion still stops at (docs/limitations.md). Those of
// `test/scenarios/forms` are small programs of one form each, found while the others were made
// to work.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { matchesNode, workspace } from './support/host.mjs';

const directory = fileURLToPath(new URL('./scenarios/', import.meta.url));

const REFUSED = {
  argparse: /unsupported result type: Parsed<T>/u,
  deep: /unsupported parameter type: DeepPartial<T>/u,
  di: /expected class<TokenOfDyn>, got class</u,
  ecs: /unsupported parameter type: Components\[K\]/u,
  emitter: /unsupported field type: \{ \[K in keyof M\]\?/u,
  graph: /unsupported parameter type: Graph<N>/u,
  'option-pipe': /unsupported parameter type: Fn<any, any>\[\]/u,
  querybuilder: /unsupported parameter type: keyof T & string/u,
  result: /unsupported parameter type: \(t: never\) => unknown/u,
  router: /a record read from another value cannot become a dynamically typed value/u,
  signals: /unsupported module state type: Subscriber \| null/u,
  validator: /unsupported result type: Schema<T \| undefined>/u,
  vdom: /unsupported parameter type: \(Props & \{ key\?: string; \}\) \| null/u,
  zodlike: /cannot infer a supported type for T/u,
};

const programs = path => readdirSync(join(directory, path)).filter(name => name.endsWith('.ts')).map(name => name.slice(0, -3)).sort();

for (const name of programs('.')) {
  const source = readFileSync(join(directory, name + '.ts'), 'utf8');
  if (REFUSED[name]) {
    test(`scenario ${name} is refused at conversion`, t => {
      const space = workspace(t);
      space.write('entry.ts', source);
      const result = space.compile();
      assert.notEqual(result.status, 0, 'the scenario converts: compare it with Node.js instead');
      assert.match(result.stderr, REFUSED[name]);
    });
  } else test(`scenario ${name} matches Node.js`, t => matchesNode(t, source));
}

for (const name of programs('forms')) {
  test(`form ${name} matches Node.js`, t => matchesNode(t, readFileSync(join(directory, 'forms', name + '.ts'), 'utf8')));
}
