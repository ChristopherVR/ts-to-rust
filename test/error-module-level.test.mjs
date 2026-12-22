import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('toString, in and hasOwnProperty.call of Errors in module code', t => matchesNode(t, `
const e = new Error('plain');
console.log(e.toString(), \`\${e}\`, String(e), e + '', e.toString().toUpperCase());
console.log(Object.prototype.hasOwnProperty.call(e, 'stack'), Object.prototype.hasOwnProperty.call(e, 'name'));
console.log('message' in e, 'name' in e, 'foo' in e);
export function done(): string { return 'yes'; }
`));

test('hasOwnProperty.call of class instances and Errors', t => matchesNode(t, `
class Item extends Error { sku = 'x'; }
class Box { size = 1; label?: string; }
export function run(): string {
  const e = new Error('m');
  return [Object.prototype.hasOwnProperty.call(e, 'message'), Object.prototype.hasOwnProperty.call(e, 'stack'),
    Object.prototype.hasOwnProperty.call(new Item('q'), 'sku'), Object.prototype.hasOwnProperty.call(new Box(), 'label'),
    Object.prototype.hasOwnProperty.call(new Box(), 'toString')].join();
}
`));
