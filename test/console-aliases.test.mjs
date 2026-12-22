import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('names given to console methods write as the methods do', t => matchesNode(t, `
const log = console.log;
function helper(): void {
  const { warn, info: tell } = console;
  warn('w');
  tell('%s-%d', 't', 2);
}
export async function run(): Promise<string> {
  const print = console.log.bind(console);
  print('a', 1);
  helper();
  ['p', 'q'].forEach(x => log(x));
  ['r'].forEach(log);
  await Promise.resolve(3).then(log);
  const show = console.error, count = console.count;
  show([1, 2], { a: 'b' });
  count('c');
  count('c');
  return 'x';
}
log('m');
`));
