// TypeScript keeps the narrowing of a field, or of a variable a closure assigns, across a call
// that assigns it again. Where the value is observed, the compiled program reads what is stored.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
class Node {
  next: Node | undefined;
  value: string | number = 1;
  label: string | null = null;
  state: 'idle' | 'busy' = 'idle';
  clear(): void { this.next = undefined; }
  change(): void { this.value = 2; this.label = null; }
  start(): void { this.state = 'busy'; }
}
function detach(node: Node): Node | undefined { node.next = new Node(); node.clear(); return node.next; }
function show(value: string | number): string { return typeof value + ':' + value; }

export function compared(): string {
  const node = new Node();
  node.next = new Node();
  node.clear();
  let result = '';
  result += node.next === undefined;
  result += node.next !== undefined;
  result += node.next == null;
  result += node.next ? 'y' : 'n';
  result += !node.next;
  return result;
}

export function looped(): string {
  const node = new Node();
  node.next = new Node();
  let count = 0;
  while (node.next !== undefined) {
    count++;
    if (count > 2) node.clear();
  }
  return String(count) + String(!node.next) + String(detach(node) === undefined);
}

export function unions(): string {
  const node = new Node();
  node.value = 's';
  node.change();
  const shown = show(node.value) + \`\${node.value}\` + String(node.value);
  return shown + typeof node.value + String(node.value === 's');
}

export function guarded(): string {
  const node = new Node();
  if (typeof node.value !== 'string') node.value = 's';
  if (typeof node.value === 'string') {
    node.change();
    return String(typeof node.value === 'string') + (node.value === 's' ? 'y' : 'n');
  }
  return 'no';
}

export function fallbacks(): string {
  const node = new Node();
  node.label = 'a';
  node.change();
  let result = '';
  if (node.label) result += 'set';
  else result += 'unset';
  result += node.label === null;
  result += node.label ?? 'missing';
  result += node.label || 'empty';
  return result + \`\${node.label}\` + !node.label;
}

export function literals(): string {
  const node = new Node();
  if (node.state === 'idle') {
    node.start();
    return String(node.state === 'idle') + node.state;
  }
  return 'no';
}

export function captured(): string {
  let current: string | undefined = 'q';
  const reset = () => { current = undefined; };
  reset();
  const first = String(current === undefined) + (current ? 'y' : 'n');
  current = 'r';
  if (current !== undefined) {
    reset();
    return first + String(current !== undefined) + (current ?? 'fallback');
  }
  return first;
}

let shared: number | null = null;
function drop(): void { shared = null; }
export function moduleState(): string {
  shared = 5;
  drop();
  return String(shared === null) + String(shared === 5) + !shared;
}
`;

test('a narrowing that a call invalidates is not trusted where the value is observed', async t => {
  await compareStrings(t, SOURCE, ['compared', 'looped', 'unions', 'guarded', 'fallbacks', 'literals', 'captured', 'moduleState']);
});
